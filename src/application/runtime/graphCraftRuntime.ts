/** GraphCraft 应用层的最小 Cordis 装配层。领域核心仍保持纯函数。 */
import { Context, Service, type Fiber, type Plugin } from '@deepseek-ai/cordis';
import { createBlankEditorSnapshot } from '../../loom/document';
import { createProjectStore } from '../../loom/storage';
import type { LoadedStoredProject, SaveStoredProjectResult } from '../../loom/storage';
import type { ProjectStorageArea } from '../ports/projectStore';
import {
  EditorController,
  type EditorControllerOptions,
  type EditorState,
} from '../editorController';
import type {
  DecorationRef,
  EditorSnapshot,
  ElementRef,
  ViewState,
  LoomDoc,
  SheetMeta,
} from '../../loom/types';

export interface EditorSessionConfig extends EditorControllerOptions {
  initial: EditorSnapshot;
  initialView?: ViewState;
  projectPath?: string | null;
}

export interface EditorSessionState extends EditorState {
  readonly view: ViewState;
  readonly selection: readonly ElementRef[];
  readonly selectedTableIds: readonly string[];
  readonly selectedDecoration: DecorationRef | null;
  readonly projectPath: string | null;
}

export class EditorSessionService extends Service {
  readonly controller: EditorController;
  private view: ViewState;
  private projectPath: string | null;
  private selection: ElementRef[] = [];
  private selectedTableIds: string[] = [];
  private selectedDecoration: DecorationRef | null = null;
  private readonly listeners = new Set<() => void>();
  private cachedState: EditorSessionState;
  private suppressControllerNotify = false;
  private readonly stopControllerSubscription: () => void;

  constructor(ctx: Context, config: EditorSessionConfig) {
    super(ctx, 'graphcraftEditorSession');
    this.controller = new EditorController(config.initial, config);
    this.view = config.initialView ?? { activeSheetId: config.initial.layout.sheets[0]?.id ?? '', views: {} };
    this.projectPath = config.projectPath ?? null;
    this.cachedState = this.buildState();
    this.stopControllerSubscription = this.controller.subscribe(() => {
      if (!this.suppressControllerNotify) this.notify();
    });
    this.ctx.effect(() => () => this.close());
  }

  getSnapshot = (): EditorSnapshot => this.controller.getSnapshot();
  getState = (): EditorSessionState => this.cachedState;
  private buildState = (): EditorSessionState => ({
    ...this.controller.getState(),
    view: this.view,
    selection: this.selection,
    selectedTableIds: this.selectedTableIds,
    selectedDecoration: this.selectedDecoration,
    projectPath: this.projectPath,
  });
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private notify(): void {
    this.cachedState = this.buildState();
    for (const listener of [...this.listeners]) listener();
  }
  setView(view: ViewState): void { if (Object.is(view, this.view)) return; this.view = view; this.notify(); }
  setProjectPath(path: string | null): void { if (path === this.projectPath) return; this.projectPath = path; this.notify(); }
  setSelection(
    refs: readonly ElementRef[],
    tableIds: readonly string[] = [],
    decoration: DecorationRef | null = null,
  ): void {
    this.selection = [...refs];
    this.selectedTableIds = [...new Set(tableIds)];
    this.selectedDecoration = decoration;
    this.notify();
  }
  commitMutation(mutation: Parameters<EditorController['runMutation']>[0], options?: Parameters<EditorController['runMutation']>[1]): boolean {
    return this.controller.runMutation(mutation, options);
  }
  undo(): boolean { return this.controller.undo(); }
  redo(): boolean { return this.controller.redo(); }
  beginTransient(): void { this.controller.beginTransient(); }
  setTransient(next: EditorSnapshot): boolean { return this.controller.setTransient(next); }
  endTransient(): boolean { return this.controller.endTransient(); }
  get hasTransient(): boolean { return this.controller.hasTransient; }
  commitSnapshot(next: EditorSnapshot, options: Parameters<EditorController['commitSnapshot']>[1] = {}): boolean {
    return this.controller.commitSnapshot(next, options);
  }
  runMutation(mutation: Parameters<EditorController['runMutation']>[0], options?: Parameters<EditorController['runMutation']>[1]): boolean {
    return this.controller.runMutation(mutation, options);
  }
  replaceSnapshot(next: EditorSnapshot): boolean { return this.controller.replaceSnapshot(next); }
  mapHistory(mapper: (snapshot: EditorSnapshot) => EditorSnapshot): void { this.controller.mapHistory(mapper); }
  breakCoalescing(): void { this.controller.breakCoalescing(); }
  clearTransient(): void { this.controller.clearTransient(); }
  reset(initial: EditorSnapshot, view?: ViewState, projectPath?: string | null): void {
    this.suppressControllerNotify = true;
    try { this.controller.reset(initial); } finally { this.suppressControllerNotify = false; }
    this.view = view ?? { activeSheetId: initial.layout.sheets[0]?.id ?? '', views: {} };
    this.projectPath = projectPath ?? null;
    this.selection = [];
    this.selectedTableIds = [];
    this.selectedDecoration = null;
    this.notify();
  }

  /** Used by the synchronous bootstrap helper when no Cordis Fiber is awaited. */
  close(): void {
    this.stopControllerSubscription();
    this.listeners.clear();
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    graphcraftEditorSession: EditorSessionService;
  }
}

export interface GraphCraftCommand {
  readonly id: string;
  readonly execute: (session: EditorSessionService) => void | Promise<void>;
}

export interface GraphCraftProjectStore {
  load(): LoadedStoredProject | null;
  save(state: EditorSessionState): SaveStoredProjectResult;
}

export class HistoryService extends Service {
  static inject = ['graphcraftEditorSession'];
  readonly session: EditorSessionService;

  constructor(ctx: Context) {
    super(ctx, 'graphcraftHistory');
    this.session = ctx.graphcraftEditorSession;
  }

  get canUndo(): boolean { return this.session.controller.canUndo; }
  get canRedo(): boolean { return this.session.controller.canRedo; }
  undo(): boolean { return this.session.controller.undo(); }
  redo(): boolean { return this.session.controller.redo(); }
  beginTransient(): void { this.session.controller.beginTransient(); }
  setTransient(next: Parameters<EditorSessionService['controller']['setTransient']>[0]): boolean {
    return this.session.controller.setTransient(next);
  }
  endTransient(): boolean { return this.session.controller.endTransient(); }
}

export class ProjectStoreService extends Service {
  private implementation: GraphCraftProjectStore | null = null;

  constructor(ctx: Context) {
    super(ctx, 'graphcraftProjectStore');
  }

  provideImplementation(store: GraphCraftProjectStore): () => void {
    const previous = this.implementation;
    this.implementation = store;
    return () => {
      if (this.implementation === store) this.implementation = previous;
    };
  }

  load(): LoadedStoredProject | null { return this.implementation?.load() ?? null; }
  save(state: EditorSessionState): SaveStoredProjectResult {
    return this.implementation?.save(state) ?? { ok: false, reason: 'unavailable' };
  }
}

export interface AutosaveState {
  readonly status: 'idle' | 'saving' | 'saved' | 'error';
  readonly at: number | null;
  readonly reason?: string;
}

export interface AutosaveResult {
  readonly ok: boolean;
  readonly savedAt?: number;
  readonly reason?: string;
  /** 本次保存实际落盘 / 写入 localStorage 的快照（CLI 稳定性校验用）。 */
  readonly snapshot?: EditorSnapshot;
  readonly view?: ViewState;
  readonly projectPath?: string | null;
  readonly fileWritten?: boolean;
}

/** 绑定工程文件后的落盘端口（由桌面渲染入口注入；无文件绑定时不调用）。 */
export type ProjectFileWriter = (
  snapshot: EditorSnapshot,
  view: ViewState,
  projectPath: string,
) => Promise<{ ok: boolean; reason?: string }>;

/**
 * 会话级自动保存服务。它只订阅 EditorSession 的提交通知，不修改快照，
 * 并通过 effect 统一清理订阅与 debounce 定时器。
 */
export class AutosaveService extends Service {
  static inject = ['graphcraftEditorSession', 'graphcraftProjectStore'];
  private readonly session: EditorSessionService;
  private readonly store: ProjectStoreService;
  private readonly delay: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private state: AutosaveState = { status: 'idle', at: null };
  private readonly listeners = new Set<() => void>();
  private lastSnapshot: EditorSnapshot;
  private lastView: ViewState;
  private lastProjectPath: string | null;
  private observedSnapshot: EditorSnapshot;
  private observedView: ViewState;
  private observedProjectPath: string | null;
  private fileWriter: ProjectFileWriter | null = null;
  private saveChain: Promise<unknown> = Promise.resolve();
  private paused = false;

  constructor(ctx: Context, config: { delay?: number } = {}) {
    super(ctx, 'graphcraftAutosave');
    this.session = ctx.graphcraftEditorSession;
    this.store = ctx.graphcraftProjectStore;
    this.delay = Math.max(0, config.delay ?? 420);
    const initial = this.session.getState();
    this.lastSnapshot = initial.snapshot;
    this.lastView = initial.view;
    this.lastProjectPath = initial.projectPath;
    this.observedSnapshot = initial.snapshot;
    this.observedView = initial.view;
    this.observedProjectPath = initial.projectPath;
    const unsubscribe = this.session.subscribe(() => {
      const next = this.session.getState();
      const previous = {
        snapshot: this.observedSnapshot,
        view: this.observedView,
        projectPath: this.observedProjectPath,
      };
      this.observedSnapshot = next.snapshot;
      this.observedView = next.view;
      this.observedProjectPath = next.projectPath;
      // 工程切换时，若上一个工程还有未落盘的修改，先把它保存回原工程（不阻塞新状态通知）。
      if (
        previous.projectPath &&
        previous.projectPath !== next.projectPath &&
        (previous.snapshot !== this.lastSnapshot ||
          previous.view !== this.lastView ||
          previous.projectPath !== this.lastProjectPath)
      ) {
        this.persistPreviousProject(previous);
      }
      this.schedule();
    });
    this.ctx.effect(() => () => {
      unsubscribe();
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.listeners.clear();
    });
  }

  getState = (): AutosaveState => this.state;

  private persistPreviousProject(previous: {
    snapshot: EditorSnapshot;
    view: ViewState;
    projectPath: string | null;
  }): void {
    const writer = this.fileWriter;
    if (!writer || !previous.projectPath) return;
    const targetPath = previous.projectPath;
    const task = async (): Promise<void> => {
      try {
        await writer(previous.snapshot, previous.view, targetPath);
      } catch (error) {
        console.warn('[graphcraft] 切换工程前保存上一个工程失败', error);
      }
    };
    const next = this.saveChain.then(task, task);
    this.saveChain = next.catch(() => undefined);
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** 注入绑定文件的原子写实现（应用入口）；传 null 可停用文件落盘。 */
  setFileWriter(writer: ProjectFileWriter | null): void {
    this.fileWriter = writer;
  }
  /** 是否还有等待 debounce 的未落盘修改。 */
  hasPendingTimer(): boolean {
    return this.timer !== null;
  }
  /** 当前快照 / 视图 / 绑定路径是否与最后一次成功保存（或 markClean）不同。 */
  hasUnsavedChanges(): boolean {
    const current = this.session.getState();
    return (
      current.snapshot !== this.lastSnapshot ||
      current.view !== this.lastView ||
      current.projectPath !== this.lastProjectPath
    );
  }
  /**
   * 暂停防抖自动保存（外部文件冲突等待处理期间用）；显式 saveNow 不受暂停影响。
   */
  pause(): void {
    this.paused = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  resume(options: { markClean?: boolean } = {}): void {
    this.paused = false;
    if (options.markClean) {
      const current = this.session.getState();
      this.lastSnapshot = current.snapshot;
      this.lastView = current.view;
      this.lastProjectPath = current.projectPath;
      return;
    }
    this.schedule();
  }
  /**
   * 载入 / 导出 / 外部同步后标记为已保存：清除防抖、更新基线、按需写 localStorage，
   * 但不触发绑定文件写回（避免刚打开/导出就无意义改写文件）。
   */
  markClean(options: { persistLocal?: boolean } = {}): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.paused = false;
    const current = this.session.getState();
    let localOk = true;
    if (options.persistLocal !== false) {
      try {
        localOk = this.store.save(current).ok;
      } catch {
        localOk = false;
      }
    }
    this.lastSnapshot = current.snapshot;
    this.lastView = current.view;
    this.lastProjectPath = current.projectPath;
    if (localOk) this.publish({ status: 'saved', at: this.state.at ?? Date.now() });
    else this.publish({ status: 'error', at: Date.now(), reason: 'write-failed' });
  }
  private publish(next: AutosaveState): void {
    this.state = Object.freeze(next);
    for (const listener of [...this.listeners]) listener();
  }
  private schedule(): void {
    if (this.paused) return;
    const current = this.session.getState();
    if (
      current.snapshot === this.lastSnapshot &&
      current.view === this.lastView &&
      current.projectPath === this.lastProjectPath
    ) return;
    if (this.timer) clearTimeout(this.timer);
    this.publish({ status: 'saving', at: this.state.at });
    this.timer = setTimeout(() => {
      this.timer = null;
      this.saveNow();
    }, this.delay);
  }
  /**
   * 立即保存当前状态：先写 localStorage（同步），再等待绑定文件原子写完成（若有）。
   * 多次调用串行执行；保存期间若又有新提交，会在结束后重新防抖保存。
   */
  saveNow(): Promise<AutosaveResult> {
    // 外部冲突等待处理期间暂停写盘：saveNow 不解除 pause，返回明确原因由调用方提示（不得用旧基线覆盖外部内容）。
    if (this.paused) {
      return Promise.resolve({ ok: false, reason: 'paused-external-conflict' });
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const run = (): Promise<AutosaveResult> => this.performSave();
    const next = this.saveChain.then(run, run);
    this.saveChain = next.catch(() => undefined);
    return next;
  }

  private async performSave(): Promise<AutosaveResult> {
    const current = this.session.getState();
    let localResult: SaveStoredProjectResult;
    try {
      localResult = this.store.save(current);
    } catch (error) {
      localResult = { ok: false, reason: 'write-failed', error };
    }
    let fileOk = true;
    let fileReason: string | undefined;
    const needsFile = Boolean(current.projectPath && this.fileWriter);
    if (needsFile && current.projectPath && this.fileWriter) {
      try {
        const saved = await this.fileWriter(current.snapshot, current.view, current.projectPath);
        fileOk = saved.ok === true;
        if (!fileOk) fileReason = saved.reason || 'file-write-failed';
      } catch (error) {
        fileOk = false;
        fileReason = error instanceof Error ? error.message : String(error);
      }
    }
    const latest = this.session.getState();
    const meta = {
      snapshot: current.snapshot,
      view: current.view,
      projectPath: current.projectPath,
      fileWritten: needsFile && fileOk,
    };
    if (!localResult.ok || !fileOk) {
      const reason = !localResult.ok ? localResult.reason : fileReason || 'file-write-failed';
      this.publish({ status: 'error', at: Date.now(), reason });
      return { ok: false, reason, ...meta };
    }
    const at = Date.now();
    this.lastSnapshot = current.snapshot;
    this.lastView = current.view;
    this.lastProjectPath = current.projectPath;
    this.publish({ status: 'saved', at });
    if (
      latest.snapshot !== current.snapshot ||
      latest.view !== current.view ||
      latest.projectPath !== current.projectPath
    ) {
      this.schedule();
    }
    return { ok: true, savedAt: at, ...meta };
  }
}

export class CommandRegistryService extends Service {
  private readonly commands = new Map<string, GraphCraftCommand>();

  constructor(ctx: Context) { super(ctx, 'graphcraftCommands'); }

  register(command: GraphCraftCommand): () => void {
    if (this.commands.has(command.id)) throw new Error(`命令已注册: ${command.id}`);
    this.commands.set(command.id, command);
    return () => { if (this.commands.get(command.id) === command) this.commands.delete(command.id); };
  }

  get(id: string): GraphCraftCommand | undefined { return this.commands.get(id); }
  list(): readonly GraphCraftCommand[] { return [...this.commands.values()]; }
  async execute(id: string, session: EditorSessionService): Promise<boolean> {
    const command = this.commands.get(id);
    if (!command) return false;
    await command.execute(session);
    return true;
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    graphcraftHistory: HistoryService;
    graphcraftProjectStore: ProjectStoreService;
    graphcraftCommands: CommandRegistryService;
  }
}

function defaultStorageArea(): ProjectStorageArea | null {
  try {
    const area = (globalThis as { localStorage?: ProjectStorageArea }).localStorage;
    return area ?? null;
  } catch {
    return null;
  }
}

function defaultProjectStore(): GraphCraftProjectStore {
  const store = createProjectStore(defaultStorageArea());
  return {
    load: store.load,
    save: (state) => {
      if (!state.snapshot || !state.view) return { ok: false, reason: 'unavailable' };
      return store.save(state.snapshot, state.view, state.projectPath);
    },
  };
}

function effectiveConfig(config: Partial<EditorSessionConfig>): EditorSessionConfig {
  return {
    initial: config.initial ?? createBlankEditorSnapshot(),
    initialView: config.initialView,
    projectPath: config.projectPath,
    maxHistory: config.maxHistory,
    coalesceMs: config.coalesceMs,
    now: config.now,
  };
}

export class PngExportService extends Service {
  constructor(ctx: Context) { super(ctx, 'graphcraftPngExport'); }
  async exportSheet(doc: LoomDoc, sheet: SheetMeta, theme: 'light' | 'dark'): Promise<Blob> {
    const { exportSheetToPng } = await import('../../loom/png');
    return exportSheetToPng(doc, sheet, theme);
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    graphcraftPngExport: PngExportService;
    graphcraftAutosave: AutosaveService;
  }
}

export interface PluginView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly status: 'loading' | 'active' | 'disabled' | 'unloading' | 'failed';
  readonly core: boolean;
  readonly services: readonly string[];
  readonly error?: string;
}

interface PluginEntry {
  view: PluginView;
  plugin: Plugin;
  config?: unknown;
  fiber?: Fiber;
}

/** 仅管理受信任的内置插件，不提供任意代码安装或执行入口。 */
export class RuntimePluginHost {
  private readonly entries = new Map<string, PluginEntry>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly PluginView[] = Object.freeze([]);
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly ctx: Context, config: EditorSessionConfig) {
    const add = (id: string, name: string, description: string, services: string[], plugin: Plugin, core = true, pluginConfig?: unknown) => {
      this.entries.set(id, { plugin, config: pluginConfig, view: Object.freeze({ id, name, description, services: Object.freeze(services), core, enabled: false, status: 'disabled' }) });
    };
    add('graphcraft.editor-session', '编辑会话', '文档、选择与视图的唯一状态源', ['graphcraftEditorSession'], EditorSessionService, true, config);
    add('graphcraft.history', '撤销历史', '统一事务、撤销、重做与拖拽历史', ['graphcraftHistory'], HistoryService);
    add('graphcraft.project-store', '工程存储', '本地工程持久化与失败反馈', ['graphcraftProjectStore'], ProjectStoreService);
    add('graphcraft.autosave', '自动保存', '在编辑提交后延迟保存当前工程', ['graphcraftAutosave'], AutosaveService, true, { delay: 420 });
    add('graphcraft.commands', '命令注册表', '管理应用命令与注册清理', ['graphcraftCommands'], CommandRegistryService);
    add('graphcraft.png-export', 'PNG 导出', '将当前画布导出为高清 PNG 图片', ['graphcraftPngExport'], PngExportService, false);
    this.publish();
    ctx.effect(() => () => { this.closed = true; this.listeners.clear(); });
  }

  list = (): readonly PluginView[] => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    if (this.closed) throw new Error('插件宿主已关闭');
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(): void {
    this.snapshot = Object.freeze([...this.entries.values()].map((entry) => entry.view));
    for (const listener of [...this.listeners]) listener();
  }
  private update(entry: PluginEntry, change: Partial<PluginView>): void {
    entry.view = Object.freeze({ ...entry.view, ...change });
    this.publish();
  }
  private async mount(entry: PluginEntry): Promise<void> {
    this.update(entry, { enabled: true, status: 'loading', error: undefined });
    const pending = this.ctx.plugin(entry.plugin, entry.config);
    entry.fiber = pending;
    try {
      const fiber = await pending;
      if (entry.view.id === 'graphcraft.project-store') {
        fiber.ctx.effect(() => fiber.ctx.graphcraftProjectStore.provideImplementation(defaultProjectStore()));
      }
      this.update(entry, { status: 'active' });
    } catch (error) {
      await pending.dispose();
      entry.fiber = undefined;
      this.update(entry, { status: 'failed', error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }
  private async unmount(entry: PluginEntry): Promise<void> {
    this.update(entry, { status: 'unloading' });
    await entry.fiber?.dispose();
    entry.fiber = undefined;
    this.update(entry, { enabled: false, status: 'disabled', error: undefined });
  }
  async start(): Promise<void> {
    for (const entry of this.entries.values()) await this.mount(entry);
  }
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.queue.then(() => {
      if (this.closed) throw new Error('插件宿主已关闭');
      return operation();
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.enqueue(async () => {
      const entry = this.entries.get(id);
      if (!entry) throw new Error(`未知插件: ${id}`);
      if (entry.view.core && !enabled) throw new Error('核心插件不可禁用');
      if (enabled && entry.view.status !== 'active') await this.mount(entry);
      else if (!enabled && entry.view.enabled) await this.unmount(entry);
    });
  }
  reload(id: string): Promise<void> {
    return this.enqueue(async () => {
      const entry = this.entries.get(id);
      if (!entry) throw new Error(`未知插件: ${id}`);
      if (entry.view.core) throw new Error('核心插件不可重载');
      await this.unmount(entry);
      await this.mount(entry);
    });
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    await this.queue;
    for (const entry of [...this.entries.values()].reverse()) await this.unmount(entry);
    this.listeners.clear();
  }
}

export interface GraphCraftRuntime {
  readonly ctx: Context;
  readonly fiber: Fiber;
  readonly plugins: RuntimePluginHost;
  dispose(): Promise<void>;
}

/** 异步启动完成后才向 UI 暴露完整的 Cordis 服务组合。 */
export async function createGraphCraftRuntime(config: Partial<EditorSessionConfig> = {}): Promise<GraphCraftRuntime> {
  const ctx = new Context();
  let host: RuntimePluginHost | undefined;
  const pending = ctx.plugin(async (owner) => {
    host = new RuntimePluginHost(owner, effectiveConfig(config));
    await host.start();
  });
  let fiber: Fiber;
  try { fiber = await pending; } catch (error) { await pending.dispose(); throw error; }
  const plugins = host!;
  let disposal: Promise<void> | undefined;
  return { ctx, fiber, plugins, dispose: () => disposal ??= (async () => {
    await plugins.shutdown();
    await fiber.dispose();
  })() };
}
