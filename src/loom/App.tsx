import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type {
  CommitResult,
  EditorSnapshot,
  ElementPositionUpdate,
  ElementRef,
  EnumTypeMeta,
  IconRef,
  LocalizationConfig,
  FieldValue,
  ImportedProject,
  LoomDoc,
  Point,
  Rect,
  ReferenceWrite,
  SheetMeta,
  TablePatch,
  UIState,
  Viewport,
  ViewState,
} from './types';
import { LoomError, elementRefKey } from './types';
import { getElement, getType, orderedElementNames } from './schema';
import {
  addElement,
  addSheet,
  applyReferenceWrite,
  countReferences,
  createEnumType,
  createTable,
  deleteElement,
  deleteEnumType,
  deleteTable,
  duplicateElements,
  isVisibleOnSheet,
  moveElements,
  moveTable,
  rebaseProjectFilePaths,
  reorderElementsInType,
  reorderTypes,
  removeSheet,
  renameElement,
  renameSheet,
  reorderSheets,
  setElementVisible,
  setElementIcon,
  setFieldValue,
  suggestElementName,
  updateLocalization,
  updateEnumType,
  updateTable,
} from './document';
import { createBlankProject, parseProjectText, serializeProject } from './serialize';
import { loadStoredProject, saveStoredProject } from './storage';
import { commitInspectorFieldValue } from './inspectorWrite';
import {
  autoLayoutSheet,
  cardSize,
  clampZoom,
  elementRect,
  findFreePosition,
  fitViewport,
  sheetBounds,
  tableRect,
  tableSize,
  viewportCenterWorld,
  visibleElementRefs,
} from './geometry';
import { dirnamePath, normalizePath } from './paths';
import {
  RESOURCE_ALL_KEY,
  isResourceBigType,
  resourceClassifierFor,
  resourceSubcategories,
} from './resource';
import { applyTheme, resolveInitialTheme, saveTheme, type Theme } from './theme';
import { TopBar } from './components/TopBar';
import { Canvas } from './components/Canvas';
import { Rail, type RailMode } from './components/Rail';
import { Sidebar } from './components/Sidebar';
import { BottomBar } from './components/BottomBar';
import { EmptyState } from './components/EmptyState';
import { Toast, type ToastData } from './Toast';
import { Icon } from './Icon';
import { Button } from './ui';
import { I18nProvider, translate, type TranslateParams } from './i18n';

/**
 * 非首屏的大模块按需加载：检查器（8 种字段控件）、左栏设置面板（字段配置）、
 * 帮助弹窗走动态 import；PNG 渲染器与示例工程在对应操作时再加载。
 * Electron 从本地磁盘取 chunk，打开时只多一次很短的异步读取。
 */
const Inspector = lazy(() =>
  import('./components/Inspector').then((module) => ({ default: module.Inspector })),
);
const EnumSettingsPanel = lazy(() =>
  import('./components/EnumSettingsPanel').then((module) => ({ default: module.EnumSettingsPanel })),
);
const HelpDialog = lazy(() =>
  import('./components/HelpDialog').then((module) => ({ default: module.HelpDialog })),
);
const LanguageSettingsDialog = lazy(() =>
  import('./components/LanguageSettingsDialog').then((module) => ({
    default: module.LanguageSettingsDialog,
  })),
);

interface ToastOptions {
  tone?: ToastData['tone'];
  actionLabel?: string;
  onAction?: () => void;
}

interface SettingsState {
  mode: 'create' | 'edit';
  typeName?: string;
  fieldName?: string;
  defaultPrimary?: boolean;
  tab?: 'fields' | 'type';
}

const MAX_HISTORY = 100;
const COALESCE_MS = 900;
const EMPTY_VIEW: Viewport = { x: 0, y: 0, zoom: 1 };

function defaultViewport(): Viewport {
  return {
    x: Math.round(window.innerWidth / 2),
    y: Math.round(window.innerHeight / 2),
    zoom: 1,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof LoomError || error instanceof Error) return error.message || '操作失败';
  return typeof error === 'string' ? error : '操作失败';
}

function sheetFor(snapshot: EditorSnapshot, activeSheetId: string): SheetMeta {
  const sheets = snapshot.layout.sheets;
  return sheets.find((sheet) => sheet.id === activeSheetId) ?? sheets[0];
}

function viewportOf(view: ViewState, sheetId: string): Viewport {
  return view.views[sheetId] ?? EMPTY_VIEW;
}

function sameRefList(a: ElementRef[], b: ElementRef[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].type !== b[i].type || a[i].name !== b[i].name) return false;
  }
  return true;
}

function sanitizeFileName(raw: string): string {
  const cleaned = (raw || '未命名工程').replace(/[\\/:*?"<>|]+/g, '_').trim();
  return cleaned || '未命名工程';
}

/** 一个页面里所有可见卡片与表格的矩形，用于寻找空位。 */
function occupiedRects(doc: LoomDoc, sheet: SheetMeta): Rect[] {
  const rects: Rect[] = [];
  for (const ref of visibleElementRefs(doc, sheet)) {
    const type = getType(doc, ref.type);
    if (!type) continue;
    const rect = elementRect(sheet, type, ref.name);
    if (rect) rects.push(rect);
  }
  for (const table of sheet.tables) {
    rects.push(tableRect(table, getType(doc, table.enumType)));
  }
  return rects;
}

/**
 * 画布实际可放内容的屏幕区域：避开顶栏、底栏、左栏与检查器。
 * 窄窗口（<=920px）的检查器是底部整宽抽屉、且底栏会隐藏，不能用宽屏的
 * 「左侧 286 + 右侧 352」常量，否则 F / 定位会把卡片放进抽屉后面。
 */
function canvasArea(sidebarOpen: boolean, panelVisible: boolean): Rect {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const topbar = typeof document !== 'undefined' ? document.querySelector('.topbar')?.getBoundingClientRect() : null;
  const bottombar =
    typeof document !== 'undefined' ? document.querySelector('.bottom-bar')?.getBoundingClientRect() : null;
  const rail = typeof document !== 'undefined' ? document.querySelector('.library-rail')?.getBoundingClientRect() : null;
  const sidebar =
    sidebarOpen && typeof document !== 'undefined'
      ? document.querySelector('.recipe-sidebar')?.getBoundingClientRect()
      : null;
  const panel =
    panelVisible && typeof document !== 'undefined'
      ? (document.querySelector('[data-testid="inspector-dock"]') ??
          document.querySelector('[data-testid="inspector"]'))?.getBoundingClientRect()
      : null;

  const top = (topbar && topbar.height > 0 ? topbar.bottom : 56) + 12;
  const wide = width > 920;
  let left: number;
  if (sidebarOpen) {
    if (sidebar && sidebar.width > 0) {
      left = sidebar.right + 12;
    } else {
      const railEdge = wide ? 12 : 8;
      const railWidth = wide ? 68 : 56;
      const railGap = wide ? 10 : 6;
      const estimate = wide ? 286 : Math.min(300, width - railEdge - railWidth - railGap - 8);
      left = railEdge + railWidth + railGap + Math.max(120, estimate) + 12;
    }
  } else if (rail && rail.width > 0) {
    left = rail.right + 12;
  } else {
    left = (wide ? 68 : 56) + (wide ? 12 : 8) + 12;
  }

  let right = 16;
  let bottom = 16;
  if (bottombar && bottombar.height > 0) {
    bottom = Math.max(bottom, height - bottombar.top + 12);
  }
  if (panel && panel.width > 0 && panel.height > 0) {
    const bottomSheet = !wide || panel.width > width * 0.6 || panel.top > height * 0.45;
    if (bottomSheet) {
      bottom = Math.max(bottom, height - panel.top + 12);
    } else {
      right = Math.max(right, width - panel.left + 12);
    }
  } else if (panelVisible) {
    if (!wide) bottom = Math.max(bottom, Math.min(height * 0.62, 560) + 22);
    else right = Math.max(right, 352 + 16 + 12);
  }

  return {
    x: left,
    y: top,
    w: Math.max(140, width - left - right),
    h: Math.max(120, height - top - bottom),
  };
}

function newElementRef(before: EditorSnapshot, after: EditorSnapshot, typeName: string): ElementRef | null {
  const prevType = getType(before.doc, typeName);
  const nextType = getType(after.doc, typeName);
  if (!nextType) return null;
  const prevNames = new Set(Object.keys(prevType?.elements ?? {}));
  for (const name of orderedElementNames(nextType)) {
    if (!prevNames.has(name)) return { type: typeName, name };
  }
  return null;
}

function typeOfSelection(snapshot: EditorSnapshot, refs: ElementRef[]): ElementRef[] {
  return refs.filter((ref) => Boolean(getElement(snapshot.doc, ref)));
}

function initialBoot(): { snapshot: EditorSnapshot; view: ViewState; projectPath: string | null } {
  try {
    const stored = loadStoredProject();
    if (stored) {
      return { snapshot: stored.snapshot, view: stored.view, projectPath: stored.projectPath };
    }
  } catch (error) {
    console.warn('[graphcraft] 读取本地存档失败，将从空白工程开始', error);
  }
  const blank = createBlankProject();
  return { snapshot: blank.snapshot, view: blank.view, projectPath: null };
}

export default function App() {
  const [initial] = useState(initialBoot);
  const [snapshot, setSnapshotState] = useState<EditorSnapshot>(initial.snapshot);
  const [view, setViewState] = useState<ViewState>(initial.view);
  const [projectPath, setProjectPath] = useState<string | null>(initial.projectPath);
  const [defaultProjectDir, setDefaultProjectDir] = useState('');
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);

  const [selection, setSelection] = useState<ElementRef[]>([]);
  const [selectedTableIds, setSelectedTableIds] = useState<string[]>([]);
  const [railMode, setRailMode] = useState<RailMode>('resource');
  const [activeSubcategory, setActiveSubcategory] = useState<string>(RESOURCE_ALL_KEY);
  const [settingsState, setSettingsState] = useState<SettingsState | null>(null);
  const [languageSettingsOpen, setLanguageSettingsOpen] = useState(false);
  const [editLanguage, setEditLanguage] = useState<string | null>(null);
  /** 双栏对照时左栏的语言；null = 跟随项目的 displayLanguage（不写回 doc）。 */
  const [referenceLanguage, setReferenceLanguage] = useState<string | null>(null);
  /** 双栏被两侧关闭按钮退出后为 true；重新选择任一栏语言时复位以再次进入对照。 */
  const [comparisonDismissed, setComparisonDismissed] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);
  const [saveState, setSaveState] = useState<{ status: 'saved' | 'saving' | 'error'; at: number | null }>({
    status: 'saved',
    at: initial.projectPath ? Date.now() : null,
  });
  const [, setHistoryTick] = useState(0);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const viewRef = useRef(view);
  viewRef.current = view;
  const projectPathRef = useRef(projectPath);
  projectPathRef.current = projectPath;
  const defaultDirRef = useRef(defaultProjectDir);
  defaultDirRef.current = defaultProjectDir;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const tableSelRef = useRef<string[]>(selectedTableIds);
  tableSelRef.current = selectedTableIds;
  const settingsRef = useRef(settingsState);
  settingsRef.current = settingsState;

  const undoRef = useRef<EditorSnapshot[]>([]);
  const redoRef = useRef<EditorSnapshot[]>([]);
  const lastCoalesceRef = useRef<{ key: string; at: number } | null>(null);
  const gestureRef = useRef<EditorSnapshot | null>(null);
  const clipboardRef = useRef<ElementRef[]>([]);
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  /* ── 基础 UI 回调 ─────────────────────────────────────────── */
  function showToast(message: string, options: ToastOptions = {}): void {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastSeqRef.current += 1;
    const next: ToastData = {
      id: toastSeqRef.current,
      // 数据层错误消息以中文为 key；命中翻译表时跟随 UI 语言，未命中则原样显示。
      message: t(message),
      tone: options.tone ?? 'info',
      actionLabel: options.actionLabel,
      onAction: options.onAction,
    };
    setToast(next);
    toastTimerRef.current = window.setTimeout(
      () => {
        setToast((current) => (current && current.id === next.id ? null : current));
      },
      options.actionLabel ? 6000 : 3200,
    );
  }

  function cleanTableIds(ids: string[]): string[] {
    if (!ids.length) return [];
    const sheet = sheetFor(snapshotRef.current, currentActiveSheetId());
    const existing = new Set(sheet.tables.map((table) => table.id));
    return [...new Set(ids)].filter((id) => existing.has(id));
  }

  function replaceSelection(refs: ElementRef[], tableIds: string[] = []): void {
    const next = typeOfSelection(snapshotRef.current, refs);
    selectionRef.current = next;
    setSelection(next);
    const nextTables = cleanTableIds(tableIds);
    tableSelRef.current = nextTables;
    setSelectedTableIds(nextTables);
  }

  function clearSelectionUI(): void {
    if (!selectionRef.current.length && !tableSelRef.current.length) return;
    replaceSelection([], []);
  }

  function updateUI(patch: Partial<UIState>): void {
    const prev = snapshotRef.current;
    const next = {
      ...prev,
      layout: { ...prev.layout, ui: { ...prev.layout.ui, ...patch } },
    };
    snapshotRef.current = next;
    setSnapshotState(next);
  }

  function setView(next: ViewState): void {
    viewRef.current = next;
    setViewState(next);
  }

  function updateViewportFor(sheetId: string, viewport: Viewport): void {
    const current = viewRef.current;
    const next: ViewState = {
      activeSheetId: sheetId,
      views: { ...current.views, [sheetId]: clampViewport(viewport) },
    };
    setView(next);
  }

  function clampViewport(vp: Viewport): Viewport {
    return { x: vp.x, y: vp.y, zoom: clampZoom(vp.zoom) };
  }

  function currentActiveSheetId(): string {
    return sheetFor(snapshotRef.current, viewRef.current.activeSheetId).id;
  }

  /** 左栏可见性：元素列表或设置面板任一打开都会占住左侧画布空间。 */
  function leftColumnOpen(snap: EditorSnapshot): boolean {
    return snap.layout.ui.sidebarOpen || settingsRef.current !== null;
  }

  function activeAreaCenterWorld(snap: EditorSnapshot, sheetId: string, panelVisible: boolean): Point {
    const vp = viewportOf(viewRef.current, sheetId);
    const area = canvasArea(leftColumnOpen(snap), panelVisible);
    return {
      x: (area.x + area.w / 2 - vp.x) / vp.zoom,
      y: (area.y + area.h / 2 - vp.y) / vp.zoom,
    };
  }

  /* ── 撤销 / 重做 ──────────────────────────────────────────── */
  function preserveUI(restored: EditorSnapshot, ui: UIState): EditorSnapshot {
    const activeType =
      ui.activeType && getType(restored.doc, ui.activeType)
        ? ui.activeType
        : (restored.doc.types[0]?.name ?? null);
    return {
      ...restored,
      layout: { ...restored.layout, ui: { ...ui, activeType } },
    };
  }

  function pushUndoSnapshot(prev: EditorSnapshot): void {
    undoRef.current.push(prev);
    if (undoRef.current.length > MAX_HISTORY) undoRef.current.shift();
    redoRef.current = [];
    setHistoryTick((tick) => tick + 1);
  }

  function commitSnapshot(next: EditorSnapshot, options: { historyKey?: string } = {}): boolean {
    const prev = snapshotRef.current;
    if (next === prev) return false;
    const key = options.historyKey ?? null;
    const now = Date.now();
    const coalesced =
      key !== null &&
      lastCoalesceRef.current !== null &&
      lastCoalesceRef.current.key === key &&
      now - lastCoalesceRef.current.at < COALESCE_MS;
    if (!coalesced) pushUndoSnapshot(prev);
    lastCoalesceRef.current = key !== null ? { key, at: now } : null;
    snapshotRef.current = next;
    setSnapshotState(next);
    return true;
  }

  function setSnapshotTransient(next: EditorSnapshot): void {
    if (next === snapshotRef.current) return;
    snapshotRef.current = next;
    setSnapshotState(next);
  }

  function undo(): void {
    const current = snapshotRef.current;
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(current);
    const restored = preserveUI(prev, current.layout.ui);
    snapshotRef.current = restored;
    setSnapshotState(restored);
    lastCoalesceRef.current = null;
    gestureRef.current = null;
    setHistoryTick((tick) => tick + 1);
  }

  function redo(): void {
    const current = snapshotRef.current;
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(current);
    const restored = preserveUI(next, current.layout.ui);
    snapshotRef.current = restored;
    setSnapshotState(restored);
    lastCoalesceRef.current = null;
    gestureRef.current = null;
    setHistoryTick((tick) => tick + 1);
  }

  /* ── 磁盘 / 本地保存 ─────────────────────────────────────── */
  function saveNow(show = false): void {
    try {
      saveStoredProject(snapshotRef.current, viewRef.current, projectPathRef.current);
      setSaveState({ status: 'saved', at: Date.now() });
      if (show) showToast(t('已保存到本机'), { tone: 'success' });
    } catch (error) {
      console.warn('[graphcraft] 本地保存失败', error);
      setSaveState({ status: 'error', at: Date.now() });
      if (show) showToast(t('本地保存失败，请检查存储空间'), { tone: 'error' });
    }
  }

  /* ── 视图适配 ────────────────────────────────────────────── */
  function fitSheetInView(snap: EditorSnapshot, sheetId: string, panelWillShow: boolean): Viewport | null {
    const sheet = sheetFor(snap, sheetId);
    const bounds = sheetBounds(snap.doc, sheet);
    if (!bounds) return null;
    return fitViewport(bounds, canvasArea(leftColumnOpen(snap), panelWillShow));
  }

  function fitActiveSheet(snap?: EditorSnapshot, panelWillShow?: boolean): boolean {
    const current = snap ?? snapshotRef.current;
    const activeId = currentActiveSheetId();
    const vp = fitSheetInView(current, activeId, panelWillShow ?? selectionRef.current.length > 0);
    if (!vp) return false;
    updateViewportFor(activeId, vp);
    return true;
  }

  function zoomAtCenter(factor: number): void {
    const activeId = currentActiveSheetId();
    const vp = viewportOf(viewRef.current, activeId);
    const nextZoom = clampZoom(vp.zoom * factor);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const wx = (cx - vp.x) / vp.zoom;
    const wy = (cy - vp.y) / vp.zoom;
    updateViewportFor(activeId, {
      x: cx - wx * nextZoom,
      y: cy - wy * nextZoom,
      zoom: nextZoom,
    });
  }

  function resetZoomTo100(): void {
    const activeId = currentActiveSheetId();
    const vp = viewportOf(viewRef.current, activeId);
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const wx = (cx - vp.x) / vp.zoom;
    const wy = (cy - vp.y) / vp.zoom;
    updateViewportFor(activeId, { x: cx - wx, y: cy - wy, zoom: 1 });
  }

  function centerOnRect(rect: Rect, panelWillShow: boolean): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const vp = viewportOf(viewRef.current, activeId);
    const area = canvasArea(leftColumnOpen(snap), panelWillShow);
    const cx = area.x + area.w / 2;
    const cy = area.y + area.h / 2;
    updateViewportFor(activeId, {
      x: cx - (rect.x + rect.w / 2) * vp.zoom,
      y: cy - (rect.y + rect.h / 2) * vp.zoom,
      zoom: vp.zoom,
    });
  }

  /* ── 在快照上显示一组元素 ────────────────────────────────── */
  function rectOfRef(snap: EditorSnapshot, sheetId: string, ref: ElementRef): Rect | null {
    const type = getType(snap.doc, ref.type);
    if (!type) return null;
    return elementRect(sheetFor(snap, sheetId), type, ref.name);
  }

  function revealRefsInSnapshot(
    snap: EditorSnapshot,
    refs: ElementRef[],
    nearRef: ElementRef | null,
  ): EditorSnapshot {
    if (!refs.length) return snap;
    let working = snap;
    const sheetId = sheetFor(working, currentActiveSheetId()).id;
    const nearRect = nearRef ? rectOfRef(working, sheetId, nearRef) : null;
    const desiredBase = nearRect
      ? { x: nearRect.x + nearRect.w + 40, y: nearRect.y + 16 }
      : activeAreaCenterWorld(working, sheetId, selectionRef.current.length > 0);
    const occupied = occupiedRects(working.doc, sheetFor(working, sheetId));
    for (const ref of refs) {
      const type = getType(working.doc, ref.type);
      if (!type || !type.card) continue;
      const sheet = sheetFor(working, sheetId);
      if (isVisibleOnSheet(sheet, ref)) continue;
      const size = cardSize(type);
      const pos = findFreePosition(occupied, desiredBase, size.w, size.h);
      working = setElementVisible(working, sheetId, ref, true, pos).state;
      occupied.push({ ...pos, w: size.w, h: size.h });
    }
    return working;
  }

  /* ── 通用变异执行器 ──────────────────────────────────────── */
  function runMutation(
    factory: (prev: EditorSnapshot) => EditorSnapshot | { state: EditorSnapshot; created?: ElementRef[] },
    options: { historyKey?: string; showCreatedNear?: ElementRef | null; silent?: boolean } = {},
  ): CommitResult {
    const prev = snapshotRef.current;
    try {
      const raw = factory(prev);
      const isResult = typeof raw === 'object' && raw !== null && 'state' in raw;
      const result = isResult ? (raw as { state: EditorSnapshot; created?: ElementRef[] }) : { state: raw as EditorSnapshot };
      let next = result.state;
      if (result.created && result.created.length > 0 && options.showCreatedNear) {
        next = revealRefsInSnapshot(next, result.created, options.showCreatedNear);
      }
      commitSnapshot(next, { historyKey: options.historyKey });
      return { ok: true };
    } catch (error) {
      const message = t(errorMessage(error));
      if (!options.silent) showToast(message, { tone: 'error' });
      return { ok: false, error: message };
    }
  }

  /* ── 新建 / 打开 / 示例 ──────────────────────────────────── */
  function resetToProject(project: ImportedProject, filePath: string | null, fit: boolean): void {
    undoRef.current = [];
    redoRef.current = [];
    lastCoalesceRef.current = null;
    gestureRef.current = null;
    const nextSnap = project.snapshot;
    snapshotRef.current = nextSnap;
    setSnapshotState(nextSnap);
    const activeId = nextSnap.layout.sheets.some((sheet) => sheet.id === project.view.activeSheetId)
      ? project.view.activeSheetId
      : nextSnap.layout.sheets[0].id;
    let vp = viewportOf(project.view, activeId);
    if (fit) {
      const fitted = fitSheetInView(nextSnap, activeId, false);
      vp = fitted ?? defaultViewport();
    }
    const nextView: ViewState = {
      activeSheetId: activeId,
      views: { ...project.view.views, [activeId]: clampViewport(vp) },
    };
    setView(nextView);
    projectPathRef.current = filePath;
    setProjectPath(filePath);
    selectionRef.current = [];
    setSelection([]);
    tableSelRef.current = [];
    setSelectedTableIds([]);
    setEditLanguage(null);
    setReferenceLanguage(null);
    setComparisonDismissed(false);
    setActiveSubcategory(RESOURCE_ALL_KEY);
    setRailMode('resource');
    setSaveState({ status: 'saving', at: Date.now() });
    setHistoryTick((tick) => tick + 1);
  }

  function handleNewBlank(): void {
    resetToProject(createBlankProject(), null, true);
    showToast(t('已新建空白工程'), { tone: 'success' });
  }

  async function handleLoadSample(): Promise<void> {
    try {
      const { createSampleProject } = await import('./sample');
      const project = createSampleProject();
      // 示例工程首次打开时让画布占满可用区域，先看整张生产网；左栏随时可以打开。
      project.snapshot = {
        ...project.snapshot,
        layout: {
          ...project.snapshot.layout,
          ui: { ...project.snapshot.layout.ui, sidebarOpen: false },
        },
      };
      resetToProject(project, null, true);
      showToast(t('已载入示例工程'), { tone: 'success' });
    } catch (error) {
      showToast(t('载入示例失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
    }
  }

  /**
   * 导出到新目录后，projectPath（文件地址的解析根）随之变化。
   * 撤销历史中的快照仍是旧根下的相对路径；必须把它们一起重定位，
   * 否则「导出后撤销」会出现「值按旧根、根已是新目录」的错位状态。
   */
  function rebaseHistoryProjectPaths(oldBase: string, newBase: string): void {
    const rebaseSnapshot = (snap: EditorSnapshot): EditorSnapshot => {
      const doc = rebaseProjectFilePaths(snap.doc, oldBase, newBase);
      return doc === snap.doc ? snap : { ...snap, doc };
    };
    undoRef.current = undoRef.current.map(rebaseSnapshot);
    redoRef.current = redoRef.current.map(rebaseSnapshot);
  }

  async function handleOpen(): Promise<void> {
    try {
      const opened = await window.graphCraft.openProject();
      if (!opened) return;
      const imported = parseProjectText(opened.text);
      resetToProject(imported, opened.path, true);
      showToast(t('已打开「{name}」', { name: imported.snapshot.doc.name }), { tone: 'success' });
    } catch (error) {
      showToast(t('打开失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
    }
  }

  /* ── 导出 JSON / PNG ─────────────────────────────────────── */
  async function handleExportJson(): Promise<void> {
    try {
      const current = snapshotRef.current;
      const prepared = await window.graphCraft.prepareExport({
        kind: 'json',
        suggestedName: `${sanitizeFileName(current.doc.name)}.json`,
      });
      if (!prepared) return;

      let oldBase = projectPathRef.current ? dirnamePath(projectPathRef.current) : defaultDirRef.current;
      if (!oldBase) {
        try {
          oldBase = await window.graphCraft.files.defaultProjectDir();
          defaultDirRef.current = oldBase;
          setDefaultProjectDir(oldBase);
        } catch {
          oldBase = '';
        }
      }
      const newBase = dirnamePath(prepared.filePath);
      let nextSnap = current;
      if (oldBase && newBase) {
        const rebased = rebaseProjectFilePaths(nextSnap.doc, oldBase, newBase);
        if (rebased !== nextSnap.doc) nextSnap = { ...nextSnap, doc: rebased };
      }
      const text = serializeProject(nextSnap, viewRef.current, true);
      const bytes = new TextEncoder().encode(text);
      const written = await window.graphCraft.writeExport(prepared.token, bytes);
      if (!written.saved) return;
      const rootChanged = Boolean(
        oldBase && newBase && normalizePath(oldBase) !== normalizePath(newBase),
      );
      if (rootChanged) rebaseHistoryProjectPaths(oldBase, newBase);
      // 导出不是一次内容编辑：重定位后的当前快照直接换入，不新增撤销步骤；
      // 历史快照已同步重定位，撤销仍然指向同一批实际文件。
      if (nextSnap !== snapshotRef.current) {
        snapshotRef.current = nextSnap;
        setSnapshotState(nextSnap);
        lastCoalesceRef.current = null;
      }
      projectPathRef.current = prepared.filePath;
      setProjectPath(prepared.filePath);
      showToast(t('JSON 文件已导出'), { tone: 'success' });
    } catch (error) {
      console.warn('[graphcraft] 导出 JSON 失败', error);
      showToast(t('导出失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
    }
  }

  async function handleExportPng(): Promise<void> {
    try {
      const current = snapshotRef.current;
      const activeId = currentActiveSheetId();
      const sheet = sheetFor(current, activeId);
      // 先渲染再弹保存对话框：空页/无可见内容时直接失败，不打扰用户选路径，
      // 也避免 prepareExport 留下的未使用 token。
      const { exportSheetToPng } = await import('./png');
      const blob = await exportSheetToPng(current.doc, sheet, theme);
      const prepared = await window.graphCraft.prepareExport({
        kind: 'png',
        suggestedName: `${sanitizeFileName(current.doc.name)}.png`,
      });
      if (!prepared) return;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const written = await window.graphCraft.writeExport(prepared.token, bytes);
      if (written.saved) showToast(t('PNG 高清图已导出'), { tone: 'success' });
    } catch (error) {
      console.warn('[graphcraft] 导出 PNG 失败', error);
      showToast(t('导出图片失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
    }
  }

  /* ── 左侧栏 / 枚举设置 ──────────────────────────────────── */
  function handleRailPrimary(typeName: string): void {
    if (!isResourceBigType(snapshotRef.current.doc, typeName)) return;
    setSettingsState(null);
    setRailMode('resource');
    setActiveSubcategory(RESOURCE_ALL_KEY);
    updateUI({ sidebarOpen: true, activeType: typeName });
  }

  function handleRailEnums(): void {
    setSettingsState(null);
    const prev = snapshotRef.current;
    const active = prev.layout.ui.activeType;
    const reusable =
      active && getType(prev.doc, active) && !isResourceBigType(prev.doc, active) ? active : null;
    const fallback =
      reusable ??
      prev.doc.types.find((type) => !type.builtin && !type.primary)?.name ??
      prev.doc.types.find((type) => !type.builtin)?.name ??
      null;
    setRailMode('enum');
    setActiveSubcategory(RESOURCE_ALL_KEY);
    updateUI({
      sidebarOpen: true,
      activeType: fallback,
    });
  }

  function handleRailSelectType(typeName: string): void {
    if (isResourceBigType(snapshotRef.current.doc, typeName)) return;
    setSettingsState(null);
    setRailMode('enum');
    setActiveSubcategory(RESOURCE_ALL_KEY);
    updateUI({ sidebarOpen: true, activeType: typeName });
  }

  function handleRailSelectSubcategory(key: string): void {
    const prev = snapshotRef.current;
    const activeType = prev.layout.ui.activeType;
    if (!isResourceBigType(prev.doc, activeType)) return;
    setSettingsState(null);
    setRailMode('resource');
    setActiveSubcategory(key);
    updateUI({ sidebarOpen: true, activeType });
  }

  function handleRailCreateSubcategory(): void {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    const classifier = resourceClassifierFor(snap.doc, activeType);
    if (!activeType || !classifier || !getType(snap.doc, classifier.enumTypeName)) return;
    setSettingsState(null);
    try {
      const name = suggestElementName(snap.doc, classifier.enumTypeName, '新小类');
      const result = addElement(snap, classifier.enumTypeName, name);
      const ref = result.created?.[0] ?? newElementRef(snap, result.state, classifier.enumTypeName);
      commitSnapshot(result.state);
      setRailMode('resource');
      if (ref) setActiveSubcategory(ref.name);
      replaceSelection([], tableSelRef.current);
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleRailCollapse(): void {
    setSettingsState(null);
    updateUI({ sidebarOpen: false });
  }

  function handleRenameSubcategory(nextName: string): CommitResult {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    const classifier = resourceClassifierFor(snap.doc, activeType);
    if (
      !classifier ||
      !activeSubcategory ||
      activeSubcategory === RESOURCE_ALL_KEY ||
      activeSubcategory === '__none__'
    ) {
      return { ok: false, error: t('当前没有可重命名的小类') };
    }
    const res = runMutation(
      (prev) =>
        renameElement(prev, classifier.enumTypeName, activeSubcategory, nextName),
      { silent: true },
    );
    if (res.ok) setActiveSubcategory(nextName);
    return res;
  }

  function handleDeleteSubcategory(): void {
    const snap = snapshotRef.current;
    const classifier = resourceClassifierFor(snap.doc, snap.layout.ui.activeType);
    if (
      !classifier ||
      !activeSubcategory ||
      activeSubcategory === RESOURCE_ALL_KEY ||
      activeSubcategory === '__none__'
    ) {
      return;
    }
    const res = runMutation(
      (prev) => deleteElement(prev, classifier.enumTypeName, activeSubcategory),
      { silent: true },
    );
    if (res.ok) {
      setActiveSubcategory(RESOURCE_ALL_KEY);
    } else {
      showToast(res.error || t('删除小类失败'), { tone: 'error' });
    }
  }

  function handleOpenSettings(): void {
    const activeType = snapshotRef.current.layout.ui.activeType;
    if (!activeType || !getType(snapshotRef.current.doc, activeType)) return;
    setSettingsState({ mode: 'edit', typeName: activeType, tab: 'fields' });
  }

  function handleOpenNewType(): void {
    setSettingsState({ mode: 'create', defaultPrimary: false, tab: 'fields' });
  }

  function handleOpenNewPrimaryType(): void {
    setSettingsState({ mode: 'create', defaultPrimary: true, tab: 'fields' });
  }

  function handleOpenFieldSettings(typeName: string, fieldName?: string): void {
    if (!getType(snapshotRef.current.doc, typeName)) return;
    setSettingsState({ mode: 'edit', typeName, fieldName, tab: 'fields' });
  }

  function handleOpenTypeSettings(typeName: string): void {
    if (!getType(snapshotRef.current.doc, typeName)) return;
    setSettingsState({ mode: 'edit', typeName, tab: 'type' });
  }

  function metaFromType(typeName: string, patch: Partial<EnumTypeMeta> = {}): EnumTypeMeta | null {
    const type = getType(snapshotRef.current.doc, typeName);
    if (!type) return null;
    return {
      name: type.name,
      card: type.card,
      primary: type.primary,
      icon: type.icon,
      cardStyle: type.cardStyle,
      cardFields: [...type.cardFields],
      fields: type.fields,
      ...patch,
    };
  }

  function handleRemovePrimary(typeName: string): void {
    const meta = metaFromType(typeName, { primary: false });
    if (!meta) return;
    const res = runMutation((prev) => updateEnumType(prev, typeName, meta), { silent: true });
    if (!res.ok) {
      showToast(res.error || t('移除大类失败'), { tone: 'error' });
      return;
    }
    setActiveSubcategory(RESOURCE_ALL_KEY);
    const active = snapshotRef.current.layout.ui.activeType;
    if (active === typeName) setRailMode('resource');
  }

  function handlePromotePrimary(typeName: string): void {
    const meta = metaFromType(typeName, { primary: true });
    if (!meta) return;
    const res = runMutation((prev) => updateEnumType(prev, typeName, meta), { silent: true });
    if (!res.ok) {
      showToast(res.error || t('加入资源库失败'), { tone: 'error' });
      return;
    }
    setRailMode('resource');
    setActiveSubcategory(RESOURCE_ALL_KEY);
    updateUI({ sidebarOpen: true, activeType: typeName });
  }

  function handleReorderPrimary(orderedNames: string[]): void {
    runMutation((prev) => reorderTypes(prev, orderedNames));
  }

  function handleReorderSubcategories(orderedNames: string[]): void {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    const classifier = resourceClassifierFor(snap.doc, activeType);
    if (!classifier) return;
    runMutation((prev) => reorderElementsInType(prev, classifier.enumTypeName, orderedNames));
  }

  function handleApplyLocalization(next: LocalizationConfig): CommitResult {
    const res = runMutation((prev) => updateLocalization(prev, next), { silent: true });
    if (res.ok) {
      const languages = snapshotRef.current.doc.localization?.languages ?? [];
      if (editLanguage && !languages.includes(editLanguage)) setEditLanguage(null);
      if (referenceLanguage && !languages.includes(referenceLanguage)) setReferenceLanguage(null);
    }
    return res;
  }

  function handleSetElementIcon(typeName: string, elementName: string, icon: IconRef | null): CommitResult {
    return runMutation((prev) => setElementIcon(prev, typeName, elementName, icon));
  }

  function handleCreateTableRow(tableId: string, insertIndex: number): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    const table = sheet.tables.find((item) => item.id === tableId);
    if (!table) return;
    const type = getType(snap.doc, table.enumType);
    if (!type) return;
    try {
      const result = addElement(snap, table.enumType);
      const ref = result.created?.[0] ?? newElementRef(snap, result.state, table.enumType);
      if (!ref) throw new LoomError(t('无法创建新元素'));
      let working = result.state;
      const nextSheet = sheetFor(working, activeId);
      const nextTable = nextSheet.tables.find((item) => item.id === tableId);
      if (nextTable) {
        const visible = nextTable.rowOrder.filter(
          (name) => !nextTable.hiddenRows.includes(name) && Boolean(getType(working.doc, table.enumType)?.elements[name]),
        );
        const anchor = visible[Math.max(0, Math.min(insertIndex, visible.length))];
        const order = nextTable.rowOrder.filter((name) => name !== ref.name);
        let at = order.length;
        if (anchor) {
          const index = order.indexOf(anchor);
          if (index >= 0) at = index;
        }
        order.splice(at, 0, ref.name);
        const hiddenRows = nextTable.hiddenRows.filter((name) => name !== ref.name);
        working = updateTable(working, activeId, tableId, { rowOrder: order, hiddenRows });
      }
      commitSnapshot(working);
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleSettingsApply(meta: EnumTypeMeta): CommitResult {
    const settings = settingsRef.current;
    if (!settings) return { ok: false, error: t('设置窗口已关闭') };
    const res = runMutation(
      (prev) => {
        const base =
          settings.mode === 'create'
            ? createEnumType(prev, meta)
            : updateEnumType(prev, settings.typeName as string, meta);
        const next = base.state;
        const activeType = getType(next.doc, meta.name) ? meta.name : next.layout.ui.activeType;
        return {
          ...next,
          layout: { ...next.layout, ui: { ...next.layout.ui, sidebarOpen: true, activeType } },
        };
      },
      { silent: true },
    );
    if (res.ok) {
      setSettingsState(null);
      clearSelectionUI();
      const nextType = snapshotRef.current.doc.types.find((type) => type.name === meta.name);
      if (nextType && (nextType.primary || nextType.builtin)) {
        setRailMode('resource');
      } else if (nextType && !nextType.builtin) {
        setRailMode('enum');
      } else {
        setRailMode('resource');
      }
      setActiveSubcategory(RESOURCE_ALL_KEY);
    }
    return res;
  }

  function handleSettingsDelete(): CommitResult {
    const settings = settingsRef.current;
    if (!settings || settings.mode !== 'edit' || !settings.typeName) {
      return { ok: false, error: t('没有可删除的类型') };
    }
    const target = settings.typeName;
    const beforeType = getType(snapshotRef.current.doc, target);
    const categoryField = beforeType?.fields.find((field) => field.name === '类型' && field.type === 'enum');
    const autoClassifierName =
      beforeType?.primary && categoryField && categoryField.type === 'enum'
        ? categoryField.enumType
        : null;
    const res = runMutation(
      (prev) => {
        let next = deleteEnumType(prev, target).state;
        if (autoClassifierName && autoClassifierName === `${target}类型`) {
          const classifier = getType(next.doc, autoClassifierName);
          if (
            classifier &&
            !classifier.builtin &&
            !classifier.primary &&
            orderedElementNames(classifier).length === 0
          ) {
            try {
              next = deleteEnumType(next, autoClassifierName).state;
            } catch {
              // 分类枚举被其它字段引用时保留，避免误删仍在使用中的数据。
            }
          }
        }
        return next;
      },
      { silent: true },
    );
    if (res.ok) {
      setSettingsState(null);
      clearSelectionUI();
      updateUI({
        activeType: snapshotRef.current.doc.types[0]?.name ?? null,
        sidebarOpen: true,
      });
      const nextType = snapshotRef.current.doc.types[0];
      setRailMode(nextType && !nextType.builtin && !nextType.primary ? 'enum' : 'resource');
      setActiveSubcategory(RESOURCE_ALL_KEY);
    }
    return res;
  }

  /* ── 元素选择与面板 ──────────────────────────────────────── */
  function handleSelectElements(refs: ElementRef[], mode: 'replace' | 'add' | 'toggle'): void {
    const current = selectionRef.current;
    let next: ElementRef[];
    if (mode === 'replace') {
      next = [...refs];
    } else if (mode === 'add') {
      const map = new Map(current.map((ref) => [elementRefKey(ref), ref]));
      for (const ref of refs) map.set(elementRefKey(ref), ref);
      next = [...map.values()];
    } else {
      const map = new Map(current.map((ref) => [elementRefKey(ref), ref]));
      for (const ref of refs) {
        const key = elementRefKey(ref);
        if (map.has(key)) map.delete(key);
        else map.set(key, ref);
      }
      next = [...map.values()];
    }
    if (mode === 'replace') {
      replaceSelection(next, []);
      return;
    }
    // Shift 增选 / 反选卡片时保留当前已选表格，支持卡片与表格混选。
    selectionRef.current = next;
    setSelection(next);
  }

  function handleMarqueeSelection(refs: ElementRef[], tableIds: string[]): void {
    replaceSelection(refs, tableIds);
  }

  function handleSelectTable(
    tableId: string | null,
    mode: 'replace' | 'toggle' = 'replace',
  ): void {
    if (tableId === null) {
      replaceSelection(selectionRef.current, []);
      return;
    }
    if (mode === 'replace') {
      replaceSelection([], [tableId]);
      return;
    }
    const current = tableSelRef.current;
    const next = current.includes(tableId)
      ? current.filter((id) => id !== tableId)
      : [...current, tableId];
    // Shift 增选 / 反选表格时保留当前已选卡片。
    tableSelRef.current = cleanTableIds(next);
    setSelectedTableIds(tableSelRef.current);
  }

  function handleSelectFromSidebar(ref: ElementRef): void {
    replaceSelection([ref], []);
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    const type = getType(snap.doc, ref.type);
    if (!type || !isVisibleOnSheet(sheet, ref)) return;
    const rect = elementRect(sheet, type, ref.name);
    if (rect) centerOnRect(rect, true);
  }

  function handleSelectFromTable(ref: ElementRef): void {
    handleSelectFromSidebar(ref);
  }

  /* ── 字段编辑 ────────────────────────────────────────────── */
  function handleChangeValue(
    typeName: string,
    elementName: string,
    fieldName: string,
    value: FieldValue,
  ): CommitResult {
    const ref: ElementRef = { type: typeName, name: elementName };
    const prev = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sourceVisible = isVisibleOnSheet(sheetFor(prev, activeId), ref);
    return runMutation((state) => setFieldValue(state, ref, fieldName, value), {
      historyKey: `value:${typeName}\u0000${elementName}\u0000${fieldName}`,
      showCreatedNear: sourceVisible ? ref : null,
    });
  }

  /**
   * Inspector 专用字段写入：Inspector 提交的是「本栏语言 + 原始新值」，这里在
   * runMutation 的最新快照上合并 localized 字段，避免双栏同批提交时用旧整映射
   * 互相覆盖。Canvas / Table 仍走 handleChangeValue（整值写入，语义不变）。
   */
  function handleInspectorFieldValue(
    typeName: string,
    elementName: string,
    fieldName: string,
    language: string,
    value: FieldValue,
  ): CommitResult {
    const ref: ElementRef = { type: typeName, name: elementName };
    const prev = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sourceVisible = isVisibleOnSheet(sheetFor(prev, activeId), ref);
    return runMutation(
      (state) => commitInspectorFieldValue(state, ref, fieldName, language, value),
      {
        historyKey: `value:${typeName}\u0000${elementName}\u0000${fieldName}`,
        showCreatedNear: sourceVisible ? ref : null,
      },
    );
  }

  function handleRenameElement(typeName: string, from: string, to: string): CommitResult {
    const res = runMutation((prev) => renameElement(prev, typeName, from, to), {
      silent: true,
    });
    if (res.ok) {
      const nextSelection = selectionRef.current.map((ref) =>
        ref.type === typeName && ref.name === from ? { ...ref, name: to } : ref,
      );
      if (!sameRefList(selectionRef.current, nextSelection)) {
        selectionRef.current = nextSelection;
        setSelection(nextSelection);
      }
    }
    return res;
  }

  function handleApplyReferenceWrite(write: ReferenceWrite): CommitResult {
    return runMutation((prev) => applyReferenceWrite(prev, write));
  }

  /* ── 显隐 / 删除 ─────────────────────────────────────────── */
  function handleToggleVisible(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    const type = getType(snap.doc, ref.type);
    if (!type) return;
    if (isVisibleOnSheet(sheet, ref)) {
      runMutation((prev) => setElementVisible(prev, activeId, ref, false));
      return;
    }
    let position: Point | undefined;
    if (!sheet.positions[ref.type]?.[ref.name]) {
      const size = cardSize(type);
      const occupied = occupiedRects(snap.doc, sheet);
      const desired = activeAreaCenterWorld(snap, activeId, selectionRef.current.length > 0);
      position = findFreePosition(occupied, desired, size.w, size.h);
    }
    runMutation((prev) => setElementVisible(prev, activeId, ref, true, position));
  }

  function handleRevealElement(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const type = getType(snap.doc, ref.type);
    if (!type) return;
    if (!type.card) {
        showToast(t('「{type}」未允许作为卡片显示，可在左栏齿轮里开启', { type: ref.type }), { tone: 'info' });
      return;
    }
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    let working = snap;
    if (!isVisibleOnSheet(sheet, ref)) {
      let position: Point | undefined;
      if (!sheet.positions[ref.type]?.[ref.name]) {
        const size = cardSize(type);
        const occupied = occupiedRects(snap.doc, sheet);
        const desired = activeAreaCenterWorld(snap, activeId, true);
        position = findFreePosition(occupied, desired, size.w, size.h);
      }
      try {
        working = setElementVisible(snap, activeId, ref, true, position).state;
        commitSnapshot(working);
      } catch (error) {
        showToast(errorMessage(error), { tone: 'error' });
        return;
      }
    }
    replaceSelection([ref], []);
    const rect = elementRect(sheetFor(working, activeId), type, ref.name);
    if (rect) centerOnRect(rect, true);
  }

  function handleAddElement(): void {
    const snap = snapshotRef.current;
    const typeName = snap.layout.ui.activeType;
    if (!typeName) return;
    const type = getType(snap.doc, typeName);
    if (!type) return;
    try {
      const result = addElement(snap, typeName);
      const ref = result.created?.[0] ?? newElementRef(snap, result.state, typeName);
      let working = result.state;
      const classifier = resourceClassifierFor(snap.doc, typeName);
      if (
        ref &&
        classifier &&
        activeSubcategory &&
        activeSubcategory !== RESOURCE_ALL_KEY &&
        activeSubcategory !== '__none__'
      ) {
        working = setFieldValue(working, ref, classifier.fieldName, activeSubcategory).state;
      }
      commitSnapshot(working);
      if (ref) {
        replaceSelection([ref], []);
        if (type.card) {
          showToast(t('已添加「{name}」，默认隐藏；点左侧眼睛显示到画布', { name: ref.name }), { tone: 'info' });
        }
      }
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function deleteRefs(refs: ElementRef[]): void {
    const snap = snapshotRef.current;
    if (!refs.length) return;
    let working = snap;
    const remaining = typeOfSelection(snap, refs);
    const errors = new Set<string>();
    let deletedAny = false;
    let progress = true;
    while (progress && remaining.length > 0) {
      progress = false;
      for (let i = 0; i < remaining.length; i += 1) {
        const ref = remaining[i];
        try {
          working = deleteElement(working, ref.type, ref.name).state;
          remaining.splice(i, 1);
          i -= 1;
          progress = true;
          deletedAny = true;
        } catch (error) {
          errors.add(errorMessage(error));
        }
      }
    }
    if (deletedAny) commitSnapshot(working);
    if (remaining.length === 0) {
      if (deletedAny) replaceSelection([], []);
    } else {
      replaceSelection(remaining, []);
    }
    if (remaining.length > 0) {
      // 多轮删除后引用计数可能已经变化，不能复用首轮的旧错误文案。
      const details = remaining.map((ref) => {
        const count = countReferences(working.doc, ref.type, ref.name);
        return count > 0
          ? t('「{name}」仍被 {count} 处引用，先移除引用再删除', { name: ref.name, count })
          : t('「{name}」无法删除', { name: ref.name });
      });
      showToast(details[0] ?? [...errors][0] ?? '删除失败', { tone: 'error' });
    }
  }

  function handleDeleteSelection(): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const tableIds = [...tableSelRef.current];
    const refs = [...selectionRef.current];
    if (!tableIds.length && !refs.length) return;

    let working = snap;
    let deletedAny = false;
    const errors = new Set<string>();

    for (const tableId of tableIds) {
      try {
        working = deleteTable(working, activeId, tableId);
        deletedAny = true;
      } catch (error) {
        errors.add(errorMessage(error));
      }
    }

    const remaining = typeOfSelection(working, refs);
    let progress = true;
    while (progress && remaining.length > 0) {
      progress = false;
      for (let i = 0; i < remaining.length; i += 1) {
        const ref = remaining[i];
        try {
          working = deleteElement(working, ref.type, ref.name).state;
          remaining.splice(i, 1);
          i -= 1;
          progress = true;
          deletedAny = true;
        } catch (error) {
          errors.add(errorMessage(error));
        }
      }
    }

    if (deletedAny) commitSnapshot(working);
    if (remaining.length === 0) {
      if (deletedAny) replaceSelection([], []);
    } else {
      replaceSelection(remaining, []);
    }
    if (remaining.length > 0) {
      const details = remaining.map((ref) => {
        const count = countReferences(working.doc, ref.type, ref.name);
        return count > 0
          ? t('「{name}」仍被 {count} 处引用，先移除引用再删除', { name: ref.name, count })
          : t('「{name}」无法删除', { name: ref.name });
      });
      showToast(details[0] ?? [...errors][0] ?? '删除失败', { tone: 'error' });
    } else if (errors.size > 0) {
      showToast([...errors][0], { tone: 'error' });
    }
  }

  /* ── 复制 / 粘贴 / 创建副本 ─────────────────────────────── */
  function copySelection(): boolean {
    if (!selectionRef.current.length) return false;
    clipboardRef.current = selectionRef.current.map((ref) => ({ ...ref }));
    showToast(t('已复制 {count} 张卡片', { count: clipboardRef.current.length }), { tone: 'info' });
    return true;
  }

  function duplicateRefs(refs: ElementRef[]): boolean {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const valid = typeOfSelection(snap, refs);
    if (!valid.length) {
      showToast(t('没有可创建副本的卡片'), { tone: 'info' });
      return false;
    }
    const sheet = sheetFor(snap, activeId);
    const occupied = occupiedRects(snap.doc, sheet);
    const center = activeAreaCenterWorld(snap, activeId, selectionRef.current.length > 0);
    const place = (ref: ElementRef, _index: number): Point => {
      const type = getType(snap.doc, ref.type);
      const size = type ? cardSize(type) : { w: 216, h: 38 };
      const rect = type ? elementRect(sheet, type, ref.name) : null;
      const desired = rect ? { x: rect.x + rect.w + 40, y: rect.y + 20 } : center;
      const pos = findFreePosition(occupied, desired, size.w, size.h);
      occupied.push({ ...pos, w: size.w, h: size.h });
      return pos;
    };
    try {
      const result = duplicateElements(snap, activeId, valid, place);
      commitSnapshot(result.state);
      const created = result.created ?? [];
      if (created.length) replaceSelection(created, []);
      return created.length > 0;
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
      return false;
    }
  }

  function pasteClipboard(): boolean {
    if (!clipboardRef.current.length) return false;
    return duplicateRefs(clipboardRef.current);
  }

  /* ── 表格 / 画布移动 ─────────────────────────────────────── */
  function handleBeginTransient(): void {
    if (!gestureRef.current) gestureRef.current = snapshotRef.current;
    lastCoalesceRef.current = null;
  }

  function handleEndTransient(): void {
    const before = gestureRef.current;
    gestureRef.current = null;
    lastCoalesceRef.current = null;
    if (!before || before === snapshotRef.current) return;
    pushUndoSnapshot(before);
  }

  function handleMoveElements(updates: ElementPositionUpdate[]): void {
    if (!updates.length) return;
    const prev = snapshotRef.current;
    const activeId = currentActiveSheetId();
    try {
      setSnapshotTransient(moveElements(prev, activeId, updates));
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleMoveTable(tableId: string, x: number, y: number): void {
    const prev = snapshotRef.current;
    const activeId = currentActiveSheetId();
    try {
      setSnapshotTransient(moveTable(prev, activeId, tableId, x, y));
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleChangeTable(tableId: string, patch: TablePatch): void {
    const activeId = currentActiveSheetId();
    runMutation((prev) => updateTable(prev, activeId, tableId, patch), {
      historyKey: `table:${tableId}`,
    });
  }

  function handleDeleteTable(tableId: string): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    try {
      const next = deleteTable(snap, activeId, tableId);
      commitSnapshot(next);
      if (tableSelRef.current.includes(tableId)) {
        const nextTables = tableSelRef.current.filter((id) => id !== tableId);
        replaceSelection(selectionRef.current, nextTables);
      }
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  /* ── 右键空白新建 ────────────────────────────────────────── */
  function handleRequestCreateElement(typeName: string, world: Point): void {
    const snap = snapshotRef.current;
    const type = getType(snap.doc, typeName);
    if (!type || !type.card) {
      showToast(t('该枚举类型未允许作为卡片显示'), { tone: 'error' });
      return;
    }
    const activeId = currentActiveSheetId();
    try {
      const result = addElement(snap, typeName);
      const ref = result.created?.[0] ?? newElementRef(snap, result.state, typeName);
      if (!ref) throw new LoomError(t('无法创建新元素'));
      const next = setElementVisible(result.state, activeId, ref, true, {
        x: Math.round(world.x),
        y: Math.round(world.y),
      }).state;
      commitSnapshot(next);
      replaceSelection([ref], []);
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleRequestCreateTable(typeName: string, world: Point): void {
    const snap = snapshotRef.current;
    const type = getType(snap.doc, typeName);
    if (!type) return;
    const activeId = currentActiveSheetId();
    try {
      // 右键点在画布边缘时表格会向下/向右伸出窗口：按表格实际尺寸把它钳制回可视区。
      const vp = viewportOf(viewRef.current, activeId);
      const area = canvasArea(leftColumnOpen(snap), false);
      const probe = createTable(snap, activeId, typeName, 0, 0);
      const probeTable = sheetFor(probe.state, activeId).tables.find(
        (table) => table.id === probe.tableId,
      );
      const size = probeTable ? tableSize(probeTable, type) : { w: 0, h: 0 };
      const margin = 12;
      const minX = (area.x + margin - vp.x) / vp.zoom;
      const maxX = (area.x + area.w - margin - size.w * vp.zoom - vp.x) / vp.zoom;
      const minY = (area.y + margin - vp.y) / vp.zoom;
      const maxY = (area.y + area.h - margin - size.h * vp.zoom - vp.y) / vp.zoom;
      const x = maxX >= minX ? Math.min(Math.max(world.x, minX), maxX) : minX;
      const y = maxY >= minY ? Math.min(Math.max(world.y, minY), maxY) : minY;
      const result = createTable(snap, activeId, typeName, Math.round(x), Math.round(y));
      commitSnapshot(result.state);
      replaceSelection([], [result.tableId]);
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  /* ── 空状态 / 显示全部 / 自动布局 ───────────────────────── */
  function handleEmptyCreate(): void {
    const snap = snapshotRef.current;
    const type = snap.doc.types.find((entry) => entry.card);
    if (!type) {
      showToast(t('请先在左栏齿轮设置里，允许至少一种枚举类型作为卡片显示'), { tone: 'info' });
      return;
    }
    const activeId = currentActiveSheetId();
    const world = activeAreaCenterWorld(snap, activeId, false);
    handleRequestCreateElement(type.name, world);
  }

  function handleShowAll(): void {
    const snap = snapshotRef.current;
    const refs: ElementRef[] = [];
    for (const type of snap.doc.types) {
      if (!type.card) continue;
      for (const name of orderedElementNames(type)) refs.push({ type: type.name, name });
    }
    if (!refs.length) {
      showToast(t('还没有元素可以显示'), { tone: 'info' });
      return;
    }
    const activeId = currentActiveSheetId();
    const next = revealRefsInSnapshot(snap, refs, null);
    if (next !== snap) commitSnapshot(next);
  }

  function handleAutoLayout(): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    const positions = autoLayoutSheet(snap.doc, sheet);
    const entries = Object.entries(positions);
    if (!entries.length) {
      showToast(t('当前页没有可整理的卡片'), { tone: 'info' });
      return;
    }
    const merged: Record<string, Record<string, Point>> = { ...sheet.positions };
    for (const [typeName, map] of entries) {
      merged[typeName] = { ...(merged[typeName] ?? {}), ...map };
    }
    const next: EditorSnapshot = {
      ...snap,
      layout: {
        ...snap.layout,
        sheets: snap.layout.sheets.map((entry) =>
          entry.id === sheet.id ? { ...entry, positions: merged } : entry,
        ),
      },
    };
    commitSnapshot(next);
    fitActiveSheet(next, selectionRef.current.length > 0);
  }

  /* ── 标签页 ──────────────────────────────────────────────── */
  function handleSwitchSheet(sheetId: string): void {
    if (sheetId === viewRef.current.activeSheetId) return;
    if (!snapshotRef.current.layout.sheets.some((sheet) => sheet.id === sheetId)) return;
    const current = viewRef.current;
    const views = current.views[sheetId] ? current.views : { ...current.views, [sheetId]: defaultViewport() };
    setView({ activeSheetId: sheetId, views });
    clearSelectionUI();
    gestureRef.current = null;
  }

  function handleAddSheet(): void {
    const snap = snapshotRef.current;
    try {
      const result = addSheet(snap);
      commitSnapshot(result.state);
      const sheetId = result.sheetId;
      const freshView = defaultViewport();
      setView({
        activeSheetId: sheetId,
        views: { ...viewRef.current.views, [sheetId]: freshView },
      });
      clearSelectionUI();
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleRemoveSheet(sheetId: string): void {
    const snap = snapshotRef.current;
    try {
      const result = removeSheet(snap, sheetId);
      commitSnapshot(result.state);
      const current = viewRef.current;
      if (current.activeSheetId === sheetId) {
        const fallback = result.state.layout.sheets[0]?.id ?? '';
        setView({
          activeSheetId: fallback,
          views: { ...current.views, [fallback]: current.views[fallback] ?? defaultViewport() },
        });
        clearSelectionUI();
      }
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  function handleRenameSheet(sheetId: string, name: string): void {
    runMutation((prev) => renameSheet(prev, sheetId, name), {
      historyKey: `sheet-name:${sheetId}`,
    });
  }

  function handleReorderSheets(orderedIds: string[]): void {
    runMutation((prev) => reorderSheets(prev, orderedIds));
  }

  /* ── 键盘快捷键 ──────────────────────────────────────────── */
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    const editing =
      !!target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);
    const modifier = event.ctrlKey || event.metaKey;

    if (event.key === 'Escape') {
      if (settingsRef.current) {
        event.preventDefault();
        setSettingsState(null);
        return;
      }
      if (helpOpen) return;
      if (selectionRef.current.length || tableSelRef.current.length) {
        event.preventDefault();
        clearSelectionUI();
        return;
      }
      if (snapshotRef.current.layout.ui.sidebarOpen) {
        event.preventDefault();
        updateUI({ sidebarOpen: false });
      }
      return;
    }
    if (settingsRef.current || helpOpen) return;
    if (modifier && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveNow(true);
      return;
    }
    if (editing) return;
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (modifier && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redo();
      return;
    }
    if (modifier && event.key.toLowerCase() === 'd') {
      if (selectionRef.current.length) {
        event.preventDefault();
        duplicateRefs(selectionRef.current);
      }
      return;
    }
    if (modifier && event.key.toLowerCase() === 'c') {
      if (copySelection()) event.preventDefault();
      return;
    }
    if (modifier && event.key.toLowerCase() === 'v') {
      if (pasteClipboard()) event.preventDefault();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (selectionRef.current.length || tableSelRef.current.length) {
        event.preventDefault();
        handleDeleteSelection();
      }
      return;
    }
    if (!modifier && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      fitActiveSheet();
      return;
    }
    if (event.key === '?') {
      event.preventDefault();
      setHelpOpen(true);
    }
  };

  /* ── 生命周期与同步 ──────────────────────────────────────── */
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  useEffect(() => {
    const end = () => {
      if (gestureRef.current) handleEndTransient();
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    let alive = true;
    try {
      window.graphCraft.files
        .defaultProjectDir()
        .then((dir) => {
          if (!alive) return;
          defaultDirRef.current = dir;
          setDefaultProjectDir(dir);
        })
        .catch(() => undefined);
    } catch {
      // 在非桌面测试环境中忽略。
    }
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setSaveState((prev) => (prev.status === 'saving' ? prev : { ...prev, status: 'saving' }));
    const timer = window.setTimeout(() => {
      try {
        saveStoredProject(snapshot, view, projectPath);
        setSaveState({ status: 'saved', at: Date.now() });
      } catch (error) {
        console.warn('[graphcraft] 自动保存失败', error);
        setSaveState({ status: 'error', at: Date.now() });
      }
    }, 420);
    return () => window.clearTimeout(timer);
  }, [snapshot, view, projectPath]);

  useEffect(() => {
    const flush = () => {
      try {
        saveStoredProject(snapshotRef.current, viewRef.current, projectPathRef.current);
      } catch {
        // 页面退出时尽力保存。
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  useEffect(() => {
    const name = snapshot.doc.name.trim() || t('未命名工程');
    document.title = `${name} · GraphCraft`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.doc.name, snapshot.doc.localization?.displayLanguage]);

  // 视图与快照里的标签页保持同步（撤销 / 重做也可能增删标签页）。
  useEffect(() => {
    const sheets = snapshot.layout.sheets;
    const current = viewRef.current;
    let changed = false;
    const views = { ...current.views };
    for (const sheet of sheets) {
      if (!views[sheet.id]) {
        views[sheet.id] = defaultViewport();
        changed = true;
      }
    }
    let activeSheetId = current.activeSheetId;
    if (!sheets.some((sheet) => sheet.id === activeSheetId)) {
      activeSheetId = sheets[0]?.id ?? activeSheetId;
      changed = true;
    }
    if (changed) setView({ activeSheetId, views });
  }, [snapshot.layout.sheets]);

  // 当前分类名失效（类型被删除 / 撤销）时回退到第一个类型。
  useEffect(() => {
    const ui = snapshot.layout.ui;
    if (ui.activeType && !getType(snapshot.doc, ui.activeType)) {
      const fallback = snapshot.doc.types[0]?.name ?? null;
      setSnapshotTransient({
        ...snapshot,
        layout: { ...snapshot.layout, ui: { ...ui, activeType: fallback } },
      });
    }
  }, [snapshot]);

  // 选中元素 / 表格被删除或改名后清理选择。
  useEffect(() => {
    if (selectionRef.current.length) {
      const next = typeOfSelection(snapshot, selectionRef.current);
      if (!sameRefList(selectionRef.current, next)) {
        selectionRef.current = next;
        setSelection(next);
      }
    }
    if (tableSelRef.current.length) {
      const sheet = sheetFor(snapshot, viewRef.current.activeSheetId);
      const existing = new Set(sheet.tables.map((table) => table.id));
      const nextTables = tableSelRef.current.filter((id) => existing.has(id));
      if (nextTables.length !== tableSelRef.current.length) {
        tableSelRef.current = nextTables;
        setSelectedTableIds(nextTables);
      }
    }
  }, [snapshot, view.activeSheetId]);

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    },
    [],
  );

  // 撤销/重做、打开工程或设置面板改名后，让 Rail 的层级状态跟随当前 activeType。
  useEffect(() => {
    const typeName = snapshot.layout.ui.activeType;
    if (!typeName) return;
    if (isResourceBigType(snapshot.doc, typeName)) {
      setRailMode('resource');
      const subs = resourceSubcategories(snapshot.doc, typeName);
      if (!subs.some((entry) => entry.key === activeSubcategory)) {
        setActiveSubcategory(RESOURCE_ALL_KEY);
      }
    } else if (getType(snapshot.doc, typeName)) {
      setRailMode('enum');
      setActiveSubcategory(RESOURCE_ALL_KEY);
    }
  }, [snapshot.doc, snapshot.layout.ui.activeType, activeSubcategory]);

  /* ── 派生状态 ────────────────────────────────────────────── */
  const localization = snapshot.doc.localization;
  const dataLanguages = localization?.languages?.length ? localization.languages : ['zh-CN', 'en-US'];
  const displayLanguage = localization?.displayLanguage || dataLanguages[0];
  const activeEditLanguage =
    editLanguage && dataLanguages.includes(editLanguage) ? editLanguage : displayLanguage;
  // 左栏对照语言是局部选择（默认跟随 displayLanguage），不改写 doc.localization。
  const activeReferenceLanguage =
    referenceLanguage && dataLanguages.includes(referenceLanguage) ? referenceLanguage : displayLanguage;
  // 两栏语言不同且未通过关闭按钮退出双栏时才显示对照栏；重新选择任一栏语言会复位退出标记。
  const showReferencePanel =
    activeEditLanguage !== activeReferenceLanguage && !comparisonDismissed;
  const handleSelectEditLanguage = (language: string): void => {
    setEditLanguage(language);
    setComparisonDismissed(false);
  };
  const handleSelectReferenceLanguage = (language: string): void => {
    setReferenceLanguage(language);
    setComparisonDismissed(false);
  };
  /** 双栏两侧的关闭按钮都只退出双栏：保留当前选择、右栏卡片和当前编辑语言。 */
  const handleComparisonClose = (): void => {
    setComparisonDismissed(true);
  };
  const uiLocale = (() => {
    const code = (displayLanguage || '').toLowerCase();
    if (code.startsWith('zh')) return 'zh-CN' as const;
    if (code.startsWith('ja')) return 'ja-JP' as const;
    if (code.startsWith('en')) return 'en-US' as const;
    if (code.startsWith('es')) return 'es-ES' as const;
    return 'en-US' as const;
  })();
  const t = (source: string, params?: TranslateParams) => translate(uiLocale, source, params);
  const activeSheet = sheetFor(snapshot, view.activeSheetId);
  const activeId = activeSheet.id;
  const activeTypeCandidate = snapshot.layout.ui.activeType;
  const activeType =
    activeTypeCandidate && getType(snapshot.doc, activeTypeCandidate) ? activeTypeCandidate : null;
  const sidebarOpen = snapshot.layout.ui.sidebarOpen && Boolean(activeType);
  const activeIsResource = isResourceBigType(snapshot.doc, activeType);
  const resourceSubs =
    activeIsResource && activeType ? resourceSubcategories(snapshot.doc, activeType) : [];
  const activeSubEntry = activeIsResource
    ? resourceSubs.find((entry) => entry.key === activeSubcategory) ?? resourceSubs[0]
    : null;
  const activeSubKey = activeSubEntry?.key ?? RESOURCE_ALL_KEY;
  const activeClassifier = resourceClassifierFor(snapshot.doc, activeType);
  const sidebarSubcategory =
    activeIsResource && activeSubEntry && activeClassifier
      ? {
          key: activeSubEntry.key,
          label: activeSubEntry.label,
          editable: activeSubEntry.kind === 'sub',
        }
      : null;
  const visibleSet = new Set(activeType ? (activeSheet.visible[activeType] ?? []) : []);
  const primaryRef = selection.length ? selection[selection.length - 1] : null;
  const primaryType = primaryRef ? getType(snapshot.doc, primaryRef.type) : undefined;
  const primaryExists = Boolean(primaryRef && getElement(snapshot.doc, primaryRef));
  const panelVisible = primaryExists && Boolean(primaryType);
  const primaryVisible = Boolean(
    primaryRef && primaryType && isVisibleOnSheet(activeSheet, primaryRef),
  );
  const selectionSummary = [
    selection.length > 0 ? t('{count} 张卡片', { count: selection.length }) : null,
    selectedTableIds.length > 0 ? t('{count} 张表格', { count: selectedTableIds.length }) : null,
  ]
    .filter(Boolean)
    .join('、');

  const hasVisibleContent =
    visibleElementRefs(snapshot.doc, activeSheet).length > 0 || activeSheet.tables.length > 0;
  const docHasCardElements = snapshot.doc.types.some(
    (type) => type.card && Object.keys(type.elements).length > 0,
  );
  const allHidden = !hasVisibleContent && docHasCardElements;
  const projectDir = projectPath ? dirnamePath(projectPath) : defaultProjectDir;
  const projectSaved = projectPath !== null;
  return (
    <I18nProvider displayLanguage={displayLanguage}>
    <div
      className={`app ${sidebarOpen ? 'sidebar-open' : ''} ${panelVisible ? 'has-panel' : ''} ${
        showReferencePanel ? 'has-reference-panel' : ''
      }`}
    >
      <TopBar
        fileName={snapshot.doc.name}
        saveStatus={saveState.status}
        savedAt={saveState.at}
        theme={theme}
        onToggleTheme={() => {
          const next: Theme = theme === 'dark' ? 'light' : 'dark';
          setTheme(next);
          saveTheme(next);
        }}
        onOpen={() => void handleOpen()}
        onExportJson={() => void handleExportJson()}
        onExportPng={() => void handleExportPng()}
        onLayout={handleAutoLayout}
        canUndo={undoRef.current.length > 0}
        canRedo={redoRef.current.length > 0}
        onUndo={undo}
        onRedo={redo}
        onNewBlank={handleNewBlank}
        onLoadSample={handleLoadSample}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenLanguageSettings={() => setLanguageSettingsOpen(true)}
        onToggleDevTools={() => window.graphCraft.toggleDevTools()}
      />

      <Canvas
        doc={snapshot.doc}
        sheet={activeSheet}
        viewport={viewportOf(view, activeId)}
        selection={selection}
        selectedTableIds={selectedTableIds}
        onViewportChange={(next) => updateViewportFor(activeId, next)}
        onSelectElements={handleSelectElements}
        onMarqueeSelect={handleMarqueeSelection}
        onSelectTable={handleSelectTable}
        onClearSelection={clearSelectionUI}
        onBeginTransient={handleBeginTransient}
        onMoveElements={handleMoveElements}
        onMoveTable={handleMoveTable}
        onEndTransient={handleEndTransient}
        onApplyReferenceWrite={handleApplyReferenceWrite}
        onRequestCreateElement={handleRequestCreateElement}
        onRequestCreateTable={handleRequestCreateTable}
        onChangeTable={handleChangeTable}
        onDeleteTable={handleDeleteTable}
        onChangeValue={handleChangeValue}
        onRevealElement={handleSelectFromTable}
        projectDir={projectDir}
        onOpenFieldSettings={handleOpenFieldSettings}
        onOpenTypeSettings={handleOpenTypeSettings}
        onCreateTableRow={handleCreateTableRow}
        emptyView={
          !hasVisibleContent ? (
            <EmptyState
              onCreate={handleEmptyCreate}
              onLoadSample={handleLoadSample}
              allHidden={allHidden}
              onShowAll={handleShowAll}
            />
          ) : null
        }
      />

      <Rail
        doc={snapshot.doc}
        expanded={snapshot.layout.ui.sidebarOpen}
        mode={railMode}
        activeType={activeType}
        activeSubcategory={activeSubKey}
        onOpenPrimary={handleRailPrimary}
        onOpenEnums={handleRailEnums}
        onSelectType={handleRailSelectType}
        onSelectSubcategory={handleRailSelectSubcategory}
        onCreateSubcategory={handleRailCreateSubcategory}
        onNewType={handleOpenNewType}
        onNewPrimaryType={handleOpenNewPrimaryType}
        onPromotePrimary={handlePromotePrimary}
        projectDir={projectDir}
        onReorderPrimary={handleReorderPrimary}
        onRemovePrimary={handleRemovePrimary}
        onReorderSubcategories={handleReorderSubcategories}
        onCollapse={handleRailCollapse}
      />

      {settingsState && (
        <Suspense fallback={null}>
          <EnumSettingsPanel
            key={`${settingsState.mode}:${settingsState.typeName ?? ''}:${String(settingsState.defaultPrimary ?? false)}`}
            doc={snapshot.doc}
            mode={settingsState.mode}
            typeName={settingsState.typeName}
            projectDir={projectDir}
            initialTab={settingsState.tab}
            initialFieldName={settingsState.fieldName}
            defaultPrimary={settingsState.defaultPrimary}
            onApply={handleSettingsApply}
            onDelete={settingsState.mode === 'edit' ? handleSettingsDelete : undefined}
            onClose={() => setSettingsState(null)}
          />
        </Suspense>
      )}

      {!settingsState && sidebarOpen && activeType && (
        <Sidebar
          doc={snapshot.doc}
          projectDir={projectDir}
          typeName={activeType}
          visible={visibleSet}
          selected={primaryRef}
          onSelect={handleSelectFromSidebar}
          onAdd={handleAddElement}
          onToggleVisible={handleToggleVisible}
          onDelete={(ref) => deleteRefs([ref])}
          onOpenSettings={handleOpenSettings}
          subcategory={sidebarSubcategory}
          onRenameSubcategory={handleRenameSubcategory}
          onDeleteSubcategory={handleDeleteSubcategory}
          onClose={handleRailCollapse}
        />
      )}

      <BottomBar
        sheets={snapshot.layout.sheets}
        activeSheetId={activeId}
        onSwitchSheet={handleSwitchSheet}
        onAddSheet={handleAddSheet}
        onRenameSheet={handleRenameSheet}
        onRemoveSheet={handleRemoveSheet}
        onReorderSheets={handleReorderSheets}
        onZoomOut={() => zoomAtCenter(1 / 1.2)}
        onResetZoom={resetZoomTo100}
        onZoomIn={() => zoomAtCenter(1.2)}
        onFit={() => fitActiveSheet()}
        zoom={viewportOf(view, activeId).zoom}
      />

      {!panelVisible && selectedTableIds.length === 0 && hasVisibleContent && (
        <div className="canvas-hint">
          <span>
            <kbd>{t('右键空白')}</kbd> {t('新建')}
          </span>
          <i />
          <span>
            <kbd>{t('右键拖拽')}</kbd> {t('连引用')}
          </span>
          <i />
          <span>{t('滚轮缩放')}</span>
        </div>
      )}

      {selection.length + selectedTableIds.length >= 2 && (
        <div className="multi-action-bar" role="toolbar" aria-label="多选操作">
          <span className="multi-action-count">{t('已选 {summary}', { summary: selectionSummary })}</span>
          {selection.length > 0 && (
            <Button
              variant="subtle"
              data-testid="multi-duplicate"
              onClick={() => duplicateRefs(selection)}
            >
              <Icon name="copy" size={14} />
              {t('创建副本')}
            </Button>
          )}
          <Button
            variant="danger"
            data-testid="multi-delete"
            onClick={handleDeleteSelection}
          >
            <Icon name="trash" size={14} />
            {t('删除所选')}
          </Button>
          <button
            type="button"
            className="icon-btn"
            onClick={clearSelectionUI}
            aria-label={t('取消多选')}
            title={t('取消多选（Esc）')}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {panelVisible && primaryRef && (
        <Suspense fallback={null}>
          <div
            className={`inspector-dock${showReferencePanel ? ' is-dual' : ''}`}
            data-testid="inspector-dock"
          >
            {showReferencePanel ? (
              <>
                <Inspector
                  key="inspector-reference-pane"
                  doc={snapshot.doc}
                  element={primaryRef}
                  visible={primaryVisible}
                  projectDir={projectDir}
                  projectSaved={projectSaved}
                  language={activeReferenceLanguage}
                  reference
                  exitComparison
                  onCommitFieldValue={handleInspectorFieldValue}
                  onRename={handleRenameElement}
                  onRevealElement={handleRevealElement}
                  onLanguageChange={handleSelectReferenceLanguage}
                  onClose={handleComparisonClose}
                  onSetElementIcon={handleSetElementIcon}
                />
                <Inspector
                  key="inspector-editor-pane"
                  doc={snapshot.doc}
                  element={primaryRef}
                  visible={primaryVisible}
                  projectDir={projectDir}
                  projectSaved={projectSaved}
                  language={activeEditLanguage}
                  exitComparison
                  onLanguageChange={handleSelectEditLanguage}
                  onCommitFieldValue={handleInspectorFieldValue}
                  onRename={handleRenameElement}
                  onToggleVisible={() => handleToggleVisible(primaryRef)}
                  onDelete={() => deleteRefs([primaryRef])}
                  onRevealElement={handleRevealElement}
                  onClose={handleComparisonClose}
                  onSetElementIcon={handleSetElementIcon}
                />
              </>
            ) : (
              <Inspector
                key="inspector-editor-pane"
                doc={snapshot.doc}
                element={primaryRef}
                visible={primaryVisible}
                projectDir={projectDir}
                projectSaved={projectSaved}
                language={activeEditLanguage}
                onLanguageChange={handleSelectEditLanguage}
                onCommitFieldValue={handleInspectorFieldValue}
                onRename={handleRenameElement}
                onToggleVisible={() => handleToggleVisible(primaryRef)}
                onDelete={() => deleteRefs([primaryRef])}
                onRevealElement={handleRevealElement}
                onClose={clearSelectionUI}
                onSetElementIcon={handleSetElementIcon}
              />
            )}
          </div>
        </Suspense>
      )}

      {helpOpen && (
        <Suspense fallback={null}>
          <HelpDialog onClose={() => setHelpOpen(false)} />
        </Suspense>
      )}

      {languageSettingsOpen && (
        <Suspense fallback={null}>
          <LanguageSettingsDialog
            doc={snapshot.doc}
            onApply={handleApplyLocalization}
            onClose={() => setLanguageSettingsOpen(false)}
          />
        </Suspense>
      )}

      {toast && <Toast toast={toast} onDismiss={() => setToast(null)} />}
    </div>
    </I18nProvider>
  );
}
