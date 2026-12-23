import type { EditorSnapshot, ElementRef } from '../loom/types';
import { getType } from '../loom/schema';

export interface EditorState {
  readonly snapshot: EditorSnapshot;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface EditorControllerOptions {
  maxHistory?: number;
  coalesceMs?: number;
  now?: () => number;
}

export interface CommitOptions {
  historyKey?: string;
}

export type SnapshotListener = () => void;
export type EditorMutation = (previous: EditorSnapshot) =>
  EditorSnapshot | { state: EditorSnapshot; created?: ElementRef[] };

/**
 * 应用层编辑器状态控制器。
 *
 * EditorSnapshot 是唯一可写真相；React 只通过 subscribe/getSnapshot 观察它。
 * 文档变异仍由外部纯函数完成，本类只负责事务、历史和手势生命周期。
 */
export class EditorController {
  static readonly DEFAULT_MAX_HISTORY = 100;
  static readonly DEFAULT_COALESCE_MS = 900;

  private snapshot: EditorSnapshot;
  private state: EditorState;
  private undoStack: EditorSnapshot[] = [];
  private redoStack: EditorSnapshot[] = [];
  private lastCoalesce: { key: string; at: number } | null = null;
  private gestureStart: EditorSnapshot | null = null;
  private readonly listeners = new Set<SnapshotListener>();
  private readonly maxHistory: number;
  private readonly coalesceMs: number;
  private readonly now: () => number;

  constructor(initial: EditorSnapshot, options: EditorControllerOptions = {}) {
    this.snapshot = initial;
    this.state = { snapshot: initial, canUndo: false, canRedo: false };
    this.maxHistory = Math.max(1, options.maxHistory ?? EditorController.DEFAULT_MAX_HISTORY);
    this.coalesceMs = Math.max(0, options.coalesceMs ?? EditorController.DEFAULT_COALESCE_MS);
    this.now = options.now ?? Date.now;
  }

  getSnapshot = (): EditorSnapshot => this.snapshot;
  getState = (): EditorState => this.state;

  subscribe = (listener: SnapshotListener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get historyLength(): number {
    return this.undoStack.length;
  }

  get redoLength(): number {
    return this.redoStack.length;
  }

  get hasTransient(): boolean { return this.gestureStart !== null; }

  private notify(): void {
    this.state = { snapshot: this.snapshot, canUndo: this.canUndo, canRedo: this.canRedo };
    for (const listener of [...this.listeners]) listener();
  }

  /** 异常交由 UI 翻译；变异和可选布局适配成功前不发布任何快照。 */
  runMutation(factory: EditorMutation, options: CommitOptions & {
    prepare?: (state: EditorSnapshot, created: ElementRef[]) => EditorSnapshot;
  } = {}): boolean {
    const raw = factory(this.snapshot);
    const result = 'state' in raw ? raw : { state: raw };
    const next = options.prepare
      ? options.prepare(result.state, result.created ?? []) : result.state;
    return this.commitSnapshot(next, options);
  }

  breakCoalescing(): void { this.lastCoalesce = null; }

  /** 保留当前预览，但放弃手势标记（与切换画布的现有语义一致）。 */
  clearTransient(): void { this.gestureStart = null; }

  /** 仅替换当前快照，不产生历史；用于导入、重定位等非编辑器事务。 */
  replaceSnapshot(next: EditorSnapshot): boolean {
    if (next === this.snapshot) return false;
    this.snapshot = next;
    this.notify();
    return true;
  }

  private pushUndo(previous: EditorSnapshot): void {
    this.undoStack.push(previous);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  commitSnapshot(next: EditorSnapshot, options: CommitOptions = {}): boolean {
    if (next === this.snapshot) return false;
    const key = options.historyKey ?? null;
    const at = this.now();
    const coalesced =
      key !== null &&
      this.lastCoalesce !== null &&
      this.lastCoalesce.key === key &&
      at - this.lastCoalesce.at < this.coalesceMs;
    if (!coalesced) this.pushUndo(this.snapshot);
    this.lastCoalesce = key === null ? null : { key, at };
    this.snapshot = next;
    this.notify();
    return true;
  }

  setTransient(next: EditorSnapshot): boolean {
    if (next === this.snapshot) return false;
    this.snapshot = next;
    this.notify();
    return true;
  }

  beginTransient(): void {
    if (!this.gestureStart) this.gestureStart = this.snapshot;
    this.lastCoalesce = null;
  }

  endTransient(): boolean {
    const before = this.gestureStart;
    this.gestureStart = null;
    this.lastCoalesce = null;
    if (!before || before === this.snapshot) return false;
    this.pushUndo(before);
    this.notify();
    return true;
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (!previous) return false;
    const current = this.snapshot;
    this.redoStack.push(current);
    this.snapshot = this.preserveUi(previous, current);
    this.lastCoalesce = null;
    this.gestureStart = null;
    this.notify();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    const current = this.snapshot;
    this.undoStack.push(current);
    this.snapshot = this.preserveUi(next, current);
    this.lastCoalesce = null;
    this.gestureStart = null;
    this.notify();
    return true;
  }

  reset(next: EditorSnapshot): void {
    this.undoStack = [];
    this.redoStack = [];
    this.lastCoalesce = null;
    this.gestureStart = null;
    this.snapshot = next;
    this.notify();
  }

  mapHistory(mapper: (snapshot: EditorSnapshot) => EditorSnapshot): void {
    this.undoStack = this.undoStack.map(mapper);
    this.redoStack = this.redoStack.map(mapper);
  }

  private preserveUi(restored: EditorSnapshot, current: EditorSnapshot): EditorSnapshot {
    const ui = current.layout.ui;
    const activeType =
      ui.activeType && getType(restored.doc, ui.activeType)
        ? ui.activeType
        : (restored.doc.types[0]?.name ?? null);
    return { ...restored, layout: { ...restored.layout, ui: { ...ui, activeType } } };
  }
}

export function createEditorController(
  initial: EditorSnapshot,
  options?: EditorControllerOptions,
): EditorController {
  return new EditorController(initial, options);
}
