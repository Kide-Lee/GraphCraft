/**
 * 本地自动保存（core-data）。
 *
 * 本地存档按格式版本隔离：新格式只读写 `recipe-loom:project:v3`，
 * 不读取、不迁移、也不删除旧版 v1 / v2 存档（旧存档原样保留在各自 key 下）。
 * 存档里保存 exportProject 的完整结果以及最后打开的工程路径，便于重启恢复。
 */

import type { EditorSnapshot, ImportedProject, ViewState } from './types';
import { exportProject, parseProject } from './serialize';
import { normalizePath, toForwardSlashes } from './paths';
import type {
  LoadedStoredProject,
  ProjectStorageArea,
  ProjectStore,
  SaveStoredProjectResult,
} from '../application/ports/projectStore';

export type { LoadedStoredProject, SaveStoredProjectResult } from '../application/ports/projectStore';

export const STORAGE_KEY = 'recipe-loom:project:v3';

export interface StoredProjectRecord {
  savedAt: number;
  projectPath: string | null;
  /** `exportProject` 的结果。 */
  file: unknown;
}

function storageArea(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
  } catch {
    // 某些嵌入环境访问 localStorage 会抛异常，按无存档处理。
  }
  return null;
}

function normalizeStoredPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return normalizePath(toForwardSlashes(value.trim()));
}

/**
 * 读取自动保存工程；没有存档或存档损坏时返回 null（调用方回退到空白工程）。
 */
export function loadStoredProject(): LoadedStoredProject | null {
  return createProjectStore(storageArea()).load();
}

function loadFrom(area: ProjectStorageArea | null): LoadedStoredProject | null {
  if (!area) return null;
  let raw: string | null;
  try {
    raw = area.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    console.warn('[graphcraft] 本地存档不是有效 JSON，已忽略');
    return null;
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const payload = record as Record<string, unknown>;
  if (!('file' in payload)) return null;

  let imported: ImportedProject;
  try {
    imported = parseProject(payload.file);
  } catch (error) {
    console.warn('[graphcraft] 本地存档无法解析，已忽略', error);
    return null;
  }
  const savedAt =
    typeof payload.savedAt === 'number' && Number.isFinite(payload.savedAt) ? payload.savedAt : Date.now();
  return {
    snapshot: imported.snapshot,
    view: imported.view,
    savedAt,
    projectPath: normalizeStoredPath(payload.projectPath),
  };
}

/** 写入自动保存；明确报告存储不可用、序列化或写入失败，不影响编辑。 */
export function saveStoredProject(
  snapshot: EditorSnapshot,
  view: ViewState,
  projectPath: string | null,
): SaveStoredProjectResult {
  return createProjectStore(storageArea()).save(snapshot, view, projectPath);
}

function saveTo(
  area: ProjectStorageArea | null,
  snapshot: EditorSnapshot,
  view: ViewState,
  projectPath: string | null,
): SaveStoredProjectResult {
  if (!area) return { ok: false, reason: 'unavailable' };
  const savedAt = Date.now();
  try {
    const record: StoredProjectRecord = {
      savedAt,
      projectPath: normalizeStoredPath(projectPath),
      file: exportProject(snapshot, view),
    };
    area.setItem(STORAGE_KEY, JSON.stringify(record));
    return { ok: true, savedAt };
  } catch (error) {
    console.warn('[graphcraft] 写入本地存档失败', error);
    return { ok: false, reason: 'write-failed', error };
  }
}

/** 清除当前版本（v3）的自动保存；旧版本存档不在此处清理。 */
export function clearStoredProject(): void {
  createProjectStore(storageArea()).clear();
}

function clearFrom(area: ProjectStorageArea | null): void {
  if (!area) return;
  try {
    area.removeItem(STORAGE_KEY);
  } catch {
    // 忽略
  }
}

/** 参数注入的存档适配器；显式传入 null 表示存储不可用，不访问全局对象。 */
export function createProjectStore(area: ProjectStorageArea | null): ProjectStore {
  return {
    load: () => loadFrom(area),
    save: (snapshot, view, projectPath) => saveTo(area, snapshot, view, projectPath),
    clear: () => clearFrom(area),
  };
}
