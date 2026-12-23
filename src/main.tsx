import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './loom/App';
import { createGraphCraftRuntime } from './application/runtime/graphCraftRuntime';
import type { GraphCraftRuntime } from './application/runtime/graphCraftRuntime';
import { optionalDesktopGateway } from './application/ports/desktopGateway';
import { parseProjectText, serializeProject, createBlankProject } from './loom/serialize';
import type { ImportedProject } from './loom/types';
import { applyTheme, resolveInitialTheme } from './loom/theme';
// 设计变量必须最先加载：@layer 的声明顺序只认第一次出现。
import './styles/tokens.css';
import './styles.css';
import './workspace.css';

interface InitialState {
  project: ImportedProject;
  projectPath: string | null;
  notice?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 启动恢复：localStorage 有 projectPath 时优先加载绑定文件（应用关闭期间 CLI 的修改会在此生效）；
 * 文件不可读 / 不合法时回退 localStorage 快照并提示，不覆盖原文件。
 */
async function restoreInitialProject(runtime: GraphCraftRuntime): Promise<InitialState> {
  const stored = runtime.ctx.graphcraftProjectStore.load();
  if (!stored) return { project: createBlankProject(), projectPath: null };
  const fallback: ImportedProject = { snapshot: stored.snapshot, view: stored.view };
  const api = optionalDesktopGateway()?.project;
  if (!stored.projectPath || !api) return { project: fallback, projectPath: null };
  try {
    // restore 只允许上次绑定路径；升级迁移 / 授权缺失时主进程会先弹用户确认再授权该路径。
    const bound = await api.restore(stored.projectPath);
    if (!bound || bound.ok !== true) {
      return {
        project: fallback,
        projectPath: null,
        notice: `无法打开工程文件（${stored.projectPath}），已回退到本机存档${bound?.error ? `：${bound.error}` : ''}`,
      };
    }
    if (typeof bound.text !== 'string') {
      await api.unbind().catch(() => undefined);
      return { project: fallback, projectPath: null, notice: '工程文件不可读，已回退到本机存档' };
    }
    try {
      const imported = parseProjectText(bound.text);
      return { project: imported, projectPath: bound.path ?? stored.projectPath };
    } catch (error) {
      await api.unbind().catch(() => undefined);
      return {
        project: fallback,
        projectPath: null,
        notice: `工程文件内容无效，已回退到本机存档：${errorText(error)}`,
      };
    }
  } catch (error) {
    return {
      project: fallback,
      projectPath: null,
      notice: `读取工程文件失败，已回退到本机存档：${errorText(error)}`,
    };
  }
}

/** 自动保存的绑定文件落盘端口：序列化后交给主进程原子写当前绑定路径。 */
function configureProjectFileWriter(runtime: GraphCraftRuntime): void {
  runtime.ctx.graphcraftAutosave.setFileWriter(async (snapshot, view, projectPath) => {
    const api = optionalDesktopGateway()?.project;
    if (!api) return { ok: false, reason: 'desktop-unavailable' };
    try {
      const text = serializeProject(snapshot, view, true);
      const result = await api.save(new TextEncoder().encode(text), projectPath);
      if (result && result.ok === true) return { ok: true };
      const code = result && result.error;
      if (code === 'READ_ONLY') return { ok: false, reason: '工程所在目录只读，无法保存' };
      if (code === 'EXTERNAL_CONFLICT') return { ok: false, reason: '外部文件已变化，等待冲突处理' };
      if (code === 'PROJECT_MISMATCH') return { ok: false, reason: '工程已切换，放弃旧工程保存' };
      return { ok: false, reason: code || 'write-failed' };
    } catch (error) {
      return { ok: false, reason: errorText(error) };
    }
  });
}

async function bootstrap(): Promise<void> {
  applyTheme(resolveInitialTheme());
  const runtime = await createGraphCraftRuntime();
  configureProjectFileWriter(runtime);
  const initial = await restoreInitialProject(runtime);
  runtime.ctx.graphcraftEditorSession.reset(initial.project.snapshot, initial.project.view, initial.projectPath);
  // 初始加载不是用户编辑：写 localStorage 备份但不触发绑定文件重写。
  runtime.ctx.graphcraftAutosave.markClean({ persistLocal: true });
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App runtime={runtime} initialNotice={initial.notice ?? null} />
    </StrictMode>,
  );
}

void bootstrap();
