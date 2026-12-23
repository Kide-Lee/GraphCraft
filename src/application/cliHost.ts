/**
 * 应用内 CLI 桥的宿主执行器（渲染进程）：
 * 在同一个 EditorController 会话上执行 CLI 命令，复用共享命令层，
 * 处理 transient 手势等待、rev 冲突、工程切换防护、撤销历史与「稳定落盘后再返回新 rev」。
 */
import { projectRev } from './commands/rev';
import { runCommands } from './commands/registry';
import { CommandInputError } from './commands/types';
import type { EditorSnapshot, ViewState } from '../loom/types';
import { LoomError } from '../loom/types';

export interface CliHostFlushResult {
  ok: boolean;
  reason?: string;
  /** 本次 flush 实际保存 / 落盘到的快照（未写盘时也返回当前基线快照）。 */
  snapshot?: EditorSnapshot;
  view?: ViewState;
  projectPath?: string | null;
  fileWritten?: boolean;
}

export interface CliHostDeps {
  getSnapshot(): EditorSnapshot;
  getView(): ViewState;
  getProjectPath(): string | null;
  getProjectEpoch?(): number;
  hasTransient(): boolean;
  /** 通过 EditorController.runMutation 提交（产生撤销历史）。 */
  applySnapshot(next: EditorSnapshot): void;
  /** 立刻撤销上一次提交（保存失败回滚用；调用前必须确认当前快照仍是本次提交）。 */
  undoLast(): boolean;
  /** 等待自动保存把当前快照（含绑定文件）写入磁盘；force 时即使无改动也写。 */
  flush(options?: { force?: boolean }): Promise<CliHostFlushResult>;
  sleep(ms: number): Promise<void>;
  now(): number;
  gestureWaitMs?: number;
}

export interface CliHostError {
  code: string;
  message: string;
  details?: unknown;
}

export type CliHostResponse =
  | { ok: true; rev: string; data: unknown; results: unknown[]; changed: boolean }
  | { ok: false; error: CliHostError };

const MAX_STABLE_SAVE_ATTEMPTS = 8;
const MAX_RECOVERY_ATTEMPTS = 3;

function failure(code: string, message: string, details?: unknown): CliHostResponse {
  return { ok: false, error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

function errorFromUnknown(error: unknown): CliHostResponse {
  if (error instanceof CommandInputError) return failure('USAGE_ERROR', error.message);
  if (error instanceof LoomError) return failure('VALIDATION_ERROR', error.message);
  if (error instanceof Error) return failure('INTERNAL', error.message || '命令执行失败');
  return failure('INTERNAL', String(error ?? '命令执行失败'));
}

export interface CliHostRequestContext {
  requestId?: number;
  isCancelled?: () => boolean;
  /** 绝对截止时间（毫秒时间戳）；超过即视为取消，避免主进程超时后仍提交。 */
  deadline?: number;
}

export interface CliHost {
  handle(action: string, payload: unknown, context?: CliHostRequestContext): Promise<CliHostResponse>;
}

export function createCliHost(deps: CliHostDeps): CliHost {
  const gestureWaitMs = deps.gestureWaitMs ?? 2500;
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * 校验工程未在请求执行期间被切换：路径必须与请求开始时一致，且（若提供）绑定 epoch 一致。
   */
  function makeGuard(expectedProjectPath: string | undefined, expectedEpoch: number | undefined) {
    const startPath = deps.getProjectPath();
    const startEpoch = deps.getProjectEpoch ? deps.getProjectEpoch() : undefined;
    return function stillSameProject(): boolean {
      const currentPath = deps.getProjectPath();
      if (currentPath !== startPath) return false;
      if (expectedProjectPath !== undefined && currentPath !== expectedProjectPath) return false;
      if (expectedEpoch !== undefined) {
        if (startEpoch !== expectedEpoch) return false;
        if (deps.getProjectEpoch && deps.getProjectEpoch() !== expectedEpoch) return false;
      }
      return true;
    };
  }

  /**
   * 稳定落盘：循环 flush 直到「写入的快照 === 当前快照」且工程未切换。
   * 返回当前稳定快照 / rev；无法稳定或工程切换时返回错误。
   */
  async function flushUntilStable(
    stillSameProject: () => boolean,
    options: { force?: boolean; isCancelled?: () => boolean } = {},
  ): Promise<{ ok: true; snapshot: EditorSnapshot; view: ViewState; rev: string } | { ok: false; response: CliHostResponse }> {
    for (let attempt = 0; attempt < MAX_STABLE_SAVE_ATTEMPTS; attempt += 1) {
      if (options.isCancelled && options.isCancelled()) {
        return { ok: false, response: failure('CANCELLED', '请求已超时取消，未确认写入', { cancelled: true, applied: true }) };
      }
      if (!stillSameProject()) {
        return { ok: false, response: failure('NOT_OWNER', '工程已切换，命令未写入当前工程', { projectPath: deps.getProjectPath() }) };
      }
      const before = deps.getSnapshot();
      const beforeView = deps.getView();
      const saved = await deps.flush(options);
      if (!stillSameProject()) {
        return { ok: false, response: failure('NOT_OWNER', '工程已切换，命令未写入当前工程', { projectPath: deps.getProjectPath() }) };
      }
      if (!saved || !saved.ok) {
        return { ok: false, response: failure('IO_ERROR', `保存工程文件失败：${saved?.reason ?? '未知原因'}`, { reason: saved?.reason ?? 'write-failed' }) };
      }
      const after = deps.getSnapshot();
      const afterView = deps.getView();
      const savedSnapshot = saved.snapshot ?? before;
      const savedView = saved.view ?? beforeView;
      if (savedSnapshot === after && savedView === afterView) {
        return { ok: true, snapshot: after, view: afterView, rev: projectRev(after, afterView) };
      }
      // 保存期间 UI 又有新的提交：继续 flush 最新状态。
    }
    return {
      ok: false,
      response: failure('SAVE_UNSTABLE', '工程在保存期间持续变化，未能确认落盘快照；请重新读取当前状态后再试', {
        attempts: MAX_STABLE_SAVE_ATTEMPTS,
      }),
    };
  }

  async function flushForClose(isCancelled?: () => boolean): Promise<CliHostResponse> {
    const guard = makeGuard(undefined, undefined);
    // 关闭前：不强制写盘（无改动时保持文件不动，避免无意义改写）；有改动则稳定落盘。
    const result = await flushUntilStable(guard, { force: false, isCancelled });
    if (!result.ok) return result.response;
    return { ok: true, rev: result.rev, data: { rev: result.rev }, results: [], changed: false };
  }

  async function execute(payload: unknown, context: CliHostRequestContext = {}): Promise<CliHostResponse> {
    const isCancelled = (): boolean =>
      Boolean(context.isCancelled && context.isCancelled()) ||
      (typeof context.deadline === 'number' && Date.now() > context.deadline);
    const input = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const ops = input.ops;
    const ifRev = typeof input.ifRev === 'string' ? input.ifRev : undefined;
    const mode = input.mode === 'batch' ? 'batch' : 'single';
    const expectedProjectPath = typeof input.expectedProjectPath === 'string' ? input.expectedProjectPath : undefined;
    const expectedEpoch = typeof input.expectedEpoch === 'number' ? input.expectedEpoch : undefined;
    const stillSameProject = makeGuard(expectedProjectPath, expectedEpoch);

    if (isCancelled()) return failure('CANCELLED', '请求已超时取消，未写入', { cancelled: true });
    if (!stillSameProject()) {
      return failure('NOT_OWNER', '工程已切换，命令未写入当前工程', { projectPath: deps.getProjectPath() });
    }

    // 不在 transient 手势的临时快照上提交：有界等待手势结束，超时返回 BUSY（CLI 会有限重试）。
    const started = deps.now();
    while (deps.hasTransient()) {
      if (isCancelled()) return failure('CANCELLED', '请求已超时取消，未写入', { cancelled: true });
      if (deps.now() - started >= gestureWaitMs) {
        return failure('BUSY', '应用正在拖拽/编辑手势中，请稍后重试');
      }
      await deps.sleep(40);
    }
    if (isCancelled()) return failure('CANCELLED', '请求已超时取消，未写入', { cancelled: true });
    if (!stillSameProject()) {
      return failure('NOT_OWNER', '工程已切换，命令未写入当前工程', { projectPath: deps.getProjectPath() });
    }

    const snapshot = deps.getSnapshot();
    const view = deps.getView();
    const currentRev = projectRev(snapshot, view);
    if (ifRev !== undefined && ifRev !== currentRev) {
      return failure(
        'CONFLICT',
        `工程内容已变化（当前 rev ${currentRev}，--if-rev ${ifRev}），未写入；请重新读取后再改`,
        { expected: ifRev, actual: currentRev },
      );
    }

    let outcome;
    try {
      outcome = runCommands(ops, snapshot, view);
    } catch (error) {
      return errorFromUnknown(error);
    }
    if (isCancelled()) return failure('CANCELLED', '请求已超时取消，未写入', { cancelled: true });
    if (!stillSameProject()) {
      return failure('NOT_OWNER', '工程已切换，命令未写入当前工程', { projectPath: deps.getProjectPath() });
    }

    if (outcome.changed && outcome.snapshot !== snapshot) {
      try {
        deps.applySnapshot(outcome.snapshot);
      } catch (error) {
        return errorFromUnknown(error);
      }
      const committed = deps.getSnapshot();
      const stable = await flushUntilStable(stillSameProject, { isCancelled });
      if (stable.ok) {
        return {
          ok: true,
          rev: stable.rev,
          data: mode === 'batch' ? outcome.results : outcome.results[0],
          results: outcome.results,
          changed: outcome.changed,
        };
      }
      // 保存失败：先判断当前快照是否仍是本次提交（用户是否已并发编辑 / 切换工程）。
      if (!stillSameProject()) {
        return failure('NOT_OWNER', '工程在保存期间切换，未确认写入当前工程；CLI 修改可能已保留在原工程', {
          applied: true,
          projectPath: deps.getProjectPath(),
        });
      }
      const currentAfterFailure = deps.getSnapshot();
      const failureResponse = stable.response.ok === false ? stable.response : failure('IO_ERROR', '保存工程文件失败');
      const failureDetails =
        failureResponse.ok === false &&
        failureResponse.error.details &&
        typeof failureResponse.error.details === 'object' &&
        !Array.isArray(failureResponse.error.details)
          ? (failureResponse.error.details as Record<string, unknown>)
          : {};
      if (currentAfterFailure !== committed) {
        // 用户在保存期间又改了：绝不盲调 undo（否则会撤销用户改动）；尝试恢复保存，失败则明确告知。
        for (let attempt = 0; attempt < MAX_RECOVERY_ATTEMPTS; attempt += 1) {
          const recovered = await flushUntilStable(stillSameProject, { isCancelled });
          if (recovered.ok) {
            return {
              ok: true,
              rev: recovered.rev,
              data: mode === 'batch' ? outcome.results : outcome.results[0],
              results: outcome.results,
              changed: outcome.changed,
            };
          }
          if (!stillSameProject()) break;
          if (deps.getSnapshot() === committed) break;
        }
        return failure(
          'IO_ERROR',
          '保存工程文件失败；检测到并发编辑，未回滚 CLI 修改（修改仍保留在应用中，请检查磁盘后重试）',
          {
            ...failureDetails,
            applied: true,
            rollbackSkipped: true,
            concurrentEdit: true,
          },
        );
      }
      // 当前仍是本次提交：安全回滚，避免内存与磁盘不一致。
      let rolledBack = false;
      try {
        rolledBack = deps.undoLast();
        if (rolledBack) await deps.flush();
      } catch {
        rolledBack = false;
      }
      return failure(
        'IO_ERROR',
        rolledBack
          ? '保存工程文件失败，已回滚本次 CLI 修改'
          : '保存工程文件失败，且未能回滚本次 CLI 修改，请重新读取当前状态',
        {
          ...failureDetails,
          applied: !rolledBack,
          ...(rolledBack ? { rolledBack: true } : {}),
        },
      );
    }

    if (outcome.forceSave) {
      const stable = await flushUntilStable(stillSameProject, { force: true, isCancelled });
      if (!stable.ok) return stable.response;
      return {
        ok: true,
        rev: stable.rev,
        data: mode === 'batch' ? outcome.results : outcome.results[0],
        results: outcome.results,
        changed: outcome.changed,
      };
    }

    const finalRev = projectRev(deps.getSnapshot(), deps.getView());
    return {
      ok: true,
      rev: finalRev,
      data: mode === 'batch' ? outcome.results : outcome.results[0],
      results: outcome.results,
      changed: outcome.changed,
    };
  }

  return {
    async handle(action: string, payload: unknown, context: CliHostRequestContext = {}): Promise<CliHostResponse> {
      const isCancelled = (): boolean =>
        Boolean(context.isCancelled && context.isCancelled()) ||
        (typeof context.deadline === 'number' && Date.now() > context.deadline);
      if (action === 'describe') {
        const snapshot = deps.getSnapshot();
        const view = deps.getView();
        const rev = projectRev(snapshot, view);
        const hasTransient = deps.hasTransient();
        return {
          ok: true,
          rev,
          data: {
            projectPath: deps.getProjectPath(),
            rev,
            hasTransient,
            busy: hasTransient,
            ...(deps.getProjectEpoch ? { epoch: deps.getProjectEpoch() } : {}),
          },
          results: [],
          changed: false,
        };
      }
      if (action === 'flush') {
        // 关闭窗口前置保存：与普通命令共用串行队列，确保在途 CLI 请求先完成。
        const run = (): Promise<CliHostResponse> => flushForClose(isCancelled);
        const next = queue.then(run, run);
        queue = next.catch(() => undefined);
        return next;
      }
      if (action !== 'exec') return failure('BAD_REQUEST', '未知的桥操作');
      const run = (): Promise<CliHostResponse> => execute(payload, context);
      const next = queue.then(run, run);
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
