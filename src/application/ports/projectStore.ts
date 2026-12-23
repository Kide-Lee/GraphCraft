import type { EditorSnapshot, ImportedProject, ViewState } from '../../loom/types';

export type LoadedStoredProject = ImportedProject & {
  savedAt: number;
  projectPath: string | null;
};

export type SaveStoredProjectResult =
  | { ok: true; savedAt: number }
  | { ok: false; reason: 'unavailable' | 'write-failed'; error?: unknown };

/** 工程存档端口；实现不需要浏览器或 Electron。 */
export interface ProjectStore {
  load(): LoadedStoredProject | null;
  save(snapshot: EditorSnapshot, view: ViewState, projectPath: string | null): SaveStoredProjectResult;
  clear(): void;
}

/** 默认适配器所需的最小键值存储接口，可直接传入内存实现。 */
export interface ProjectStorageArea {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
