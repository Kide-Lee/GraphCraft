/**
 * CLI 文件模式：旁路锁 + 读取最新内容 + 共享命令层 + 原子写回。
 *
 * 应用没有打开该工程（或不可达）时使用；多个 CLI 进程通过 `<file>.graphcraft.lock`
 * 串行化「读-改-写」，任何失败都不改原文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseProjectText, serializeProject, createBlankProject } from '../loom/serialize';
import type { EditorSnapshot, ViewState } from '../loom/types';
import { projectRev } from '../application/commands/rev';
import { getCommandDef, runCommands, validateSnapshot } from '../application/commands/registry';
import { validateRawProjectText } from '../application/commands/rawValidate';
import type { CommandRequest } from '../application/commands/types';
import { CliError, cliErrorFromUnknown } from './errors';

export const MAX_PROJECT_BYTES = 8 * 1024 * 1024;
const LOCK_SUFFIX = '.graphcraft.lock';
const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_LOCK_STALE_MS = 30000;

export interface FileRunOptions {
  ifRev?: string;
  mode: 'single' | 'batch';
  mutates: boolean;
}

export interface CommandExecution {
  rev: string;
  results: unknown[];
  data: unknown;
  changed: boolean;
  forceSave: boolean;
}

export function lockPathFor(filePath: string): string {
  return `${filePath}${LOCK_SUFFIX}`;
}

export function resolveProjectPath(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new CliError('USAGE_ERROR', '缺少工程路径（--project <path> 或 GRAPHCRAFT_PROJECT）', 2);
  return path.resolve(process.cwd(), trimmed);
}

/** 比较用真实路径：存在的文件用 realpath，不存在时退回 resolve。 */
export function canonicalProjectPath(filePath: string): string {
  try {
    return fs.realpathSync.native(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

export function readProjectFile(filePath: string): string {
  return readProjectFileWithHash(filePath).text;
}

export function readProjectFileWithHash(filePath: string): { text: string; hash: string } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    throw cliErrorFromUnknown(error);
  }
  if (!stat.isFile()) throw new CliError('IO_ERROR', `不是文件：${filePath}`, 5);
  if (stat.size > MAX_PROJECT_BYTES) throw new CliError('IO_ERROR', `工程文件超过 8 MB，无法读取：${filePath}`, 5);
  try {
    const buffer = fs.readFileSync(filePath);
    return { text: buffer.toString('utf8'), hash: crypto.createHash('sha256').update(buffer).digest('hex') };
  } catch (error) {
    throw cliErrorFromUnknown(error);
  }
}

/** 读取并解析校验工程；空文件按空白工程处理（与 parseProjectText 一致）。 */
export function parseProjectFile(text: string): { snapshot: EditorSnapshot; view: ViewState } {
  const imported = parseProjectText(text);
  validateSnapshot(imported.snapshot, imported.view);
  return { snapshot: imported.snapshot, view: imported.view };
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

interface LockRecord {
  pid: number;
  createdAt: number;
  nonce: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLockRecord(filePath: string): { record: LockRecord | null; ageMs: number } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { record: null, ageMs: 0 };
  }
  const ageMs = Date.now() - stat.mtimeMs;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LockRecord>;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof parsed.pid === 'number' &&
      typeof parsed.createdAt === 'number' &&
      typeof parsed.nonce === 'string'
    ) {
      return { record: { pid: parsed.pid, createdAt: parsed.createdAt, nonce: parsed.nonce }, ageMs };
    }
  } catch {
    // 可能是另一进程刚创建还没写完；按 malformed 处理。
  }
  return { record: null, ageMs };
}

function isLockStale(filePath: string, staleMs: number): boolean {
  const { record, ageMs } = readLockRecord(filePath);
  if (!record) {
    // 半写入 / 损坏的锁：超过 2 秒才视为过期，避免和刚创建锁的进程竞态。
    return ageMs > 2000;
  }
  if (!isPidAlive(record.pid)) return true;
  if (Date.now() - record.createdAt > staleMs) return true;
  return ageMs > staleMs;
}

function sleepSync(ms: number): void {
  // CLI 是单进程命令；用 Atomics.wait 做无忙等短睡眠。
  const buffer = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buffer, 0, 0, ms);
}

export interface LockHandle {
  release(): void;
}

/** 获取工程旁路锁；识别 dead pid / 超时 / 损坏的过期锁并清理。 */
export function acquireProjectLock(filePath: string): LockHandle {
  const lockPath = lockPathFor(filePath);
  const timeoutMs = envNumber('GRAPHCRAFT_LOCK_TIMEOUT_MS', DEFAULT_LOCK_TIMEOUT_MS);
  const staleMs = envNumber('GRAPHCRAFT_LOCK_STALE_MS', DEFAULT_LOCK_STALE_MS);
  const nonce = crypto.randomBytes(12).toString('hex');
  const record: LockRecord = { pid: process.pid, createdAt: Date.now(), nonce };
  const payload = JSON.stringify(record);
  const deadline = Date.now() + timeoutMs;
  let released = false;
  let heartbeat: NodeJS.Timeout | null = null;

  const release = (): void => {
    if (released) return;
    released = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    try {
      const current = readLockRecord(lockPath).record;
      if (current && current.nonce === nonce) fs.unlinkSync(lockPath);
    } catch {
      // 锁已不存在或被清理，忽略。
    }
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    release();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  } catch (error) {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    throw cliErrorFromUnknown(error);
  }

  let attempt = 0;
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, payload, 'utf8');
        try { fs.fsyncSync(fd); } catch { /* 某些文件系统不支持 fsync 锁文件，忽略 */ }
      } finally {
        fs.closeSync(fd);
      }
      // 长事务续租：定期刷新锁文件的 createdAt / mtime，避免被其他进程按过期锁抢占。
      const heartbeatMs = Math.max(1000, Math.min(Math.floor(staleMs / 3), 10000));
      heartbeat = setInterval(() => {
        try {
          const current = readLockRecord(lockPath).record;
          if (!current || current.nonce !== nonce) {
            if (heartbeat) clearInterval(heartbeat);
            heartbeat = null;
            return;
          }
          const refreshed: LockRecord = { pid: process.pid, createdAt: Date.now(), nonce };
          fs.writeFileSync(lockPath, JSON.stringify(refreshed), { mode: 0o600 });
        } catch {
          // 锁文件暂时不可写时忽略；过期清理仍由其他进程按 stale 判断。
        }
      }, heartbeatMs);
      if (typeof heartbeat.unref === 'function') heartbeat.unref();
      return { release };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
        throw cliErrorFromUnknown(error);
      }
    }
    if (isLockStale(lockPath, staleMs)) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // 另一个进程可能已清理并重新创建；继续重试。
      }
      continue;
    }
    if (Date.now() >= deadline) {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      throw new CliError(
        'LOCKED',
        `工程文件正被其他进程编辑（锁文件 ${lockPath}），请稍后重试`,
        5,
        { lockPath },
      );
    }
    attempt += 1;
    sleepSync(15 + (attempt % 5) * 10);
  }
}

function renameWithRetry(from: string, to: string): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error;
      sleepSync(20 + attempt * 25);
    }
  }
  throw lastError;
}

/**
 * 原子写：同目录临时文件 + fsync + rename；失败清理临时文件、不动原文件。
 * 传入 expectedHash 时在 rename 前校验磁盘内容仍是读取时的版本（非协作外部替换 → CONFLICT，不覆盖）。
 */
export function atomicWriteFile(target: string, text: string, options: { expectedHash?: string } = {}): void {
  const dir = path.dirname(target);
  const base = path.basename(target);
  let mode = 0o666;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {
    // 新文件使用默认权限（受 umask 影响）。
  }
  let tmp = '';
  let fd: number | null = null;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
      try {
        fd = fs.openSync(tmp, 'wx', mode);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt === 7) throw error;
      }
    }
    if (fd === null) throw new Error('无法创建临时文件');
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (options.expectedHash !== undefined) {
      let currentHash: string | null = null;
      try {
        currentHash = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        currentHash = null;
      }
      if (currentHash !== options.expectedHash) {
        throw new CliError(
          'CONFLICT',
          '工程文件在写入前被外部修改，未写入；请重新读取后再改',
          4,
          { expected: options.expectedHash, actual: currentHash },
        );
      }
    }
    renameWithRetry(tmp, target);
    tmp = '';
    // 目录 fsync：POSIX 上保证 rename 持久化；Windows 不支持目录 fsync，忽略。
    try {
      const dirFd = fs.openSync(dir, 'r');
      try { fs.fsyncSync(dirFd); } catch { /* 忽略 */ } finally { fs.closeSync(dirFd); }
    } catch {
      // 忽略
    }
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* 忽略 */ }
    }
    if (tmp) {
      try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
    }
    if (error instanceof CliError) throw error;
    const mapped = cliErrorFromUnknown(error);
    throw new CliError('IO_ERROR', `写入工程文件失败：${mapped.message}`, 5, { path: target });
  }
}

function ensureArgsOrThrow(ops: CommandRequest[]): void {
  for (const op of ops) {
    if (!getCommandDef(op.command)) throw new CliError('USAGE_ERROR', `命令「${op.command}」不存在`, 2);
  }
}

function requireIfRevMatch(currentRev: string, ifRev: string | undefined): void {
  if (ifRev === undefined) return;
  if (ifRev !== currentRev) {
    throw new CliError(
      'CONFLICT',
      `工程内容已变化（当前 rev ${currentRev}，--if-rev ${ifRev}），未写入；请重新读取后再改`,
      4,
      { expected: ifRev, actual: currentRev },
    );
  }
}

/**
 * 文件模式执行一组命令：锁内读取最新内容 → 校验 --if-rev → 执行 → 校验 → 原子写回。
 */
export function executeInFileMode(
  projectPath: string,
  ops: CommandRequest[],
  options: FileRunOptions,
): CommandExecution {
  ensureArgsOrThrow(ops);
  const lock = options.mutates ? acquireProjectLock(projectPath) : null;
  try {
    const { text, hash: baselineHash } = readProjectFileWithHash(projectPath);
    // validate 面向原始 JSON 严格校验，不把 parseProject 的容错修复当作 valid。
    if (ops.some((op) => op.command === 'project.validate')) {
      const problems = validateRawProjectText(text);
      if (problems.length > 0) {
        throw new CliError('VALIDATION_ERROR', `工程校验失败：${problems[0]}`, 3, { errors: problems });
      }
    }
    let parsed: { snapshot: EditorSnapshot; view: ViewState };
    try {
      parsed = parseProjectFile(text);
    } catch (error) {
      throw cliErrorFromUnknown(error);
    }
    const currentRev = projectRev(parsed.snapshot, parsed.view);
    requireIfRevMatch(currentRev, options.ifRev);

    let outcome;
    try {
      outcome = runCommands(ops, parsed.snapshot, parsed.view);
    } catch (error) {
      throw cliErrorFromUnknown(error);
    }
    let newRev = currentRev;
    // 只读命令或 no-op 写入不落盘（避免无意义地改 mtime）；normalize 通过 forceSave 强制写回。
    const writeNeeded = outcome.changed || outcome.forceSave;
    if (writeNeeded) {
      let serialized: string;
      let verifiedRev: string;
      try {
        validateSnapshot(outcome.snapshot, outcome.view);
        serialized = serializeProject(outcome.snapshot, outcome.view, true);
        const reparsed = parseProjectText(serialized);
        verifiedRev = projectRev(reparsed.snapshot, reparsed.view);
      } catch (error) {
        throw cliErrorFromUnknown(error);
      }
      newRev = verifiedRev;
      atomicWriteFile(projectPath, serialized, { expectedHash: baselineHash });
    }
    const results = outcome.results;
    const data = options.mode === 'batch' ? results : results[0];
    return { rev: newRev, results, data, changed: outcome.changed, forceSave: outcome.forceSave };
  } finally {
    lock?.release();
  }
}

/** 新建空白工程：默认不覆盖已有文件；--force 才原子覆盖。 */
export function initProjectFile(projectPath: string, options: { force?: boolean } = {}): { rev: string; name: string } {
  const exists = fs.existsSync(projectPath);
  if (exists && !options.force) {
    throw new CliError('FILE_EXISTS', `文件已存在：${projectPath}（默认不覆盖已有文件；确需覆盖请加 --force）`, 5, { path: projectPath });
  }
  try {
    fs.mkdirSync(path.dirname(projectPath), { recursive: true });
  } catch (error) {
    throw cliErrorFromUnknown(error);
  }
  const lock = acquireProjectLock(projectPath);
  try {
    if (fs.existsSync(projectPath) && !options.force) {
      throw new CliError('FILE_EXISTS', `文件已存在：${projectPath}（默认不覆盖已有文件）`, 5, { path: projectPath });
    }
    const blank = createBlankProject();
    const text = serializeProject(blank.snapshot, blank.view, true);
    atomicWriteFile(projectPath, text);
    return { rev: projectRev(blank.snapshot, blank.view), name: blank.snapshot.doc.name };
  } finally {
    lock.release();
  }
}
