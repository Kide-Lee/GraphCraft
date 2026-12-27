import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type {
  AnchorPoint,
  CommitResult,
  EditorSnapshot,
  ElementPositionUpdate,
  ElementRef,
  EnumType,
  EnumTypeMeta,
  FieldDef,
  IconRef,
  LocalizationConfig,
  FieldValue,
  ImportedProject,
  LoomDoc,
  Point,
  Rect,
  ReferenceArrow,
  ReferenceWrite,
  SheetMeta,
  TablePatch,
  UIState,
  Viewport,
  ViewState,
} from './types';
import { LoomError, elementRefKey, isElementVisibleOnSheet, isTypeVisibleOnSheet } from './types';
import {
  CLASSIFIER_FIELD_NAME,
  elementLabelFor,
  fieldLanguageCodes,
  getField,
  getElement,
  getType,
  hasPrimaryCategoryField,
  isLocalizedField,
  makeInlineEnumSpec,
  normalizeLocalization,
  orderedElementNames,
} from './schema';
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
  moveArrowAnchor,
  moveElements,
  moveTable,
  rebaseProjectFilePaths,
  resetArrowAnchor,
  removeReferenceArrow,
  reorderTypes,
  removeSheet,
  renameElement,
  renameSheet,
  reorderSheets,
  setElementVisible,
  setElementIcon,
  setElementLabelValue,
  setFieldValue,
  setTypeVisible,
  updateLocalization,
  updateEnumType,
  updateTable,
} from './document';
import { createBlankProject, parseProjectText, serializeProject } from './serialize';
import { commitInspectorFieldValue } from './inspectorWrite';
import {
  autoLayoutSheet,
  cardSize,
  clampZoom,
  elementRect,
  findFreePosition,
  fitViewport,
  sheetArrows,
  sheetBounds,
  tableRect,
  tableSize,
  viewportCenterWorld,
  visibleElementRefs,
} from './geometry';
import { dirnamePath, normalizePath } from './paths';
import { desktopGateway, optionalDesktopGateway } from '../application/ports/desktopGateway';
import { createCliHost } from '../application/cliHost';
import { validateSnapshot } from '../application/commands';
import { projectRev } from '../application/commands/rev';
import {
  RESOURCE_CONFIG_KEY,
  addResourceCategory,
  configHasNoElements,
  deleteResourceCategory,
  isResourceBigType,
  renameResourceCategory,
  resourceClassifierFor,
  reorderResourceCategories,
  resourceElementCategory,
  resourceSubcategories,
} from './resource';
import { applyTheme, resolveInitialTheme, saveTheme, type Theme } from './theme';
import { TopBar } from './components/TopBar';
import { resolveProjectFileLabel } from './projectFileLabel';
import { Canvas } from './components/Canvas';
import { EdgeInspector } from './components/EdgeInspector';
import { Rail, type RailMode } from './components/Rail';
import { Sidebar } from './components/Sidebar';
import { BottomBar } from './components/BottomBar';
import { EmptyState } from './components/EmptyState';
import { Toast, type ToastData } from './Toast';
import { Icon } from './Icon';
import { Button } from './ui';
import { I18nProvider, translate, type TranslateParams } from './i18n';
import type { GraphCraftRuntime } from '../application/runtime/graphCraftRuntime';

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
const PluginsDialog = lazy(() =>
  import('./components/PluginsDialog').then((module) => ({ default: module.PluginsDialog })),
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
  /** 由空配置自动打开（而非用户手动打开）：左栏不可见时不得保留。 */
  auto?: boolean;
}

/**
 * 左栏（常驻 Rail / 分类 Rail / Sidebar / 空配置设置）当前是否实际可见。
 * 收起状态的工程不得被自动设置展开：既不产生设置，也不改写 / 写回 layout.ui 的收起标记。
 */
function isLeftColumnVisible(ui: Pick<UIState, 'railOpen' | 'sidebarOpen'> | null | undefined): boolean {
  return ui?.railOpen === true || ui?.sidebarOpen === true;
}

/**
 * 「配置」为空时自动打开当前大类的设置（默认字段页签）。
 * 类型必须存在且带有效的内联单选分类字段；没有元素但无法分类的类型同样不打开设置。
 */
function configAutoSettings(
  doc: LoomDoc,
  typeName: string | null,
  subKey: string | null,
  leftColumnVisible: boolean,
): SettingsState | null {
  if (!leftColumnVisible) return null;
  if (subKey !== RESOURCE_CONFIG_KEY || !typeName) return null;
  if (!isResourceBigType(doc, typeName) || !resourceClassifierFor(doc, typeName)) return null;
  if (!configHasNoElements(doc, typeName)) return null;
  return { mode: 'edit', typeName, tab: 'fields', auto: true };
}

/**
 * 记录当前这次「配置」停留的自动打开状态：
 * - key 为最近一次观察到的空/非空配置所属类型；离开配置视图时为 null。
 * - empty 记录上次看到的配置是否为空，用来识别「非空 → 空」。
 * - handled 表示这次空配置停留已经自动打开过设置（或已被用户关闭），
 *   避免关闭设置后 effect 重放又立即弹回；重新进入配置时由事件助手显式清掉。
 */
interface ConfigAutoFlow {
  key: string | null;
  empty: boolean;
  handled: boolean;
}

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

export default function App({
  runtime,
  initialNotice = null,
}: {
  runtime: GraphCraftRuntime;
  initialNotice?: string | null;
}) {
  const editor = runtime.ctx.graphcraftEditorSession;
  const autosave = runtime.ctx.graphcraftAutosave;
  const saved = useSyncExternalStore(autosave.subscribe, autosave.getState, autosave.getState);
  const saveState = { ...saved, status: saved.status === 'idle' ? 'saved' as const : saved.status };
  const lifecycleRef = useRef(0);
  useEffect(() => {
    const generation = ++lifecycleRef.current;
    return () => {
      // StrictMode replays effects immediately; only a genuine unmount disposes the owner.
      queueMicrotask(() => {
        if (lifecycleRef.current === generation) runtime.dispose();
      });
    };
  }, [runtime]);
  const editorState = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = editorState.snapshot;
  const view = editorState.view;
  const projectPath = editorState.projectPath;
  const [defaultProjectDir, setDefaultProjectDir] = useState('');
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);

  const selection = [...editorState.selection];
  const selectedTableIds = [...editorState.selectedTableIds];
  const setSelection = (refs: ElementRef[]) => editor.setSelection(refs, editor.getState().selectedTableIds);
  const setSelectedTableIds = (ids: string[]) => editor.setSelection(editor.getState().selection, ids);
  const [railMode, setRailMode] = useState<RailMode>('resource');
  /** 当前选中的引用连线 id（App 级受控状态：右栏显示与 Canvas 选中态同源）。 */
  const [selectedArrowId, setSelectedArrowId] = useState<string | null>(null);
  const selectedArrowRef = useRef<string | null>(null);
  selectedArrowRef.current = selectedArrowId;
  // 默认选中「配置」；null 表示用户主动取消选中（清除 Rail 高亮，但仍停留在分类菜单）。
  const [activeSubcategory, setActiveSubcategory] = useState<string | null>(RESOURCE_CONFIG_KEY);
  /** 隐藏引用目标导航到左栏时递增；Sidebar 据此清搜索并把选中行滚入视口。 */
  const [sidebarFocusVersion, setSidebarFocusVersion] = useState(0);
  // 初次进入的空配置直接以设置界面作为初始状态，不能先画出一帧空 Sidebar 再打开设置。
  // 只对左栏实际可见的工程生效；保存为收起的工程保持收起且不改写任何 UI 状态。
  const [settingsState, setSettingsState] = useState<SettingsState | null>(() =>
    configAutoSettings(
      snapshot.doc,
      snapshot.layout.ui.activeType ?? null,
      RESOURCE_CONFIG_KEY,
      isLeftColumnVisible(snapshot.layout.ui),
    ),
  );
  const configAutoRef = useRef<ConfigAutoFlow>({ key: null, empty: false, handled: false });
  /**
   * 「设置打开时再点配置」刚刚把侧栏收起：这一击保留了配置高亮、只收起列表，
   * 所以下一次点配置是「重新进入」（空配置重开设置 / 非空配置露出列表），
   * 不能当成再次点击去取消选中。任何别的侧栏导航都会把它消费 / 清掉。
   */
  const configCollapseRef = useRef(false);
  const [languageSettingsOpen, setLanguageSettingsOpen] = useState(false);
  const [editLanguage, setEditLanguage] = useState<string | null>(null);
  /** 双栏对照时左栏的语言；null = 跟随项目的 displayLanguage（不写回 doc）。 */
  const [referenceLanguage, setReferenceLanguage] = useState<string | null>(null);
  /** 双栏被两侧关闭按钮退出后为 true；重新选择任一栏语言时复位以再次进入对照。 */
  const [comparisonDismissed, setComparisonDismissed] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [toast, setToast] = useState<ToastData | null>(null);
  // 旧回调的只读适配：每次读取都取控制器最新值，不保存第二份快照。
  const [snapshotRef] = useState(() => ({ get current() { return editor.getSnapshot(); } }));
  const viewRef = { get current() { return editor.getState().view; }, set current(next: ViewState) { editor.setView(next); } };
  const projectPathRef = { get current() { return editor.getState().projectPath; }, set current(next: string | null) { editor.setProjectPath(next); } };
  const defaultDirRef = useRef(defaultProjectDir);
  defaultDirRef.current = defaultProjectDir;
  const selectionRef = { get current() { return [...editor.getState().selection]; }, set current(next: ElementRef[]) { editor.setSelection(next, editor.getState().selectedTableIds); } };
  const tableSelRef = { get current() { return [...editor.getState().selectedTableIds]; }, set current(next: string[]) { editor.setSelection(editor.getState().selection, next); } };
  const settingsRef = useRef(settingsState);
  settingsRef.current = settingsState;

  const clipboardRef = useRef<ElementRef[]>([]);
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const noticeShownRef = useRef(false);
  const pendingExternalRef = useRef(false);
  const pendingExternalConflictRef = useRef(false);
  const externalReadBusyRef = useRef(false);
  const externalHandlerRef = useRef<(change: unknown) => void>(() => undefined);
  const launchDrainActiveRef = useRef(false);
  const launchDrainPendingRef = useRef(false);
  const launchCancelledRef = useRef(false);
  const launchDrainRef = useRef<() => Promise<void>>(async () => undefined);
  const openBoundProjectRef = useRef<
    (filePath: string, bindToken: string | null | undefined) => Promise<boolean>
  >(async () => false);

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
    clearSelectedArrow();
    const next = typeOfSelection(snapshotRef.current, refs);
    const nextTables = cleanTableIds(tableIds);
    selectionRef.current = next;
    editor.setSelection(next, nextTables);
    tableSelRef.current = nextTables;
  }

  function clearSelectionUI(): void {
    clearSelectedArrow();
    if (!selectionRef.current.length && !tableSelRef.current.length) return;
    replaceSelection([], []);
  }

  function clearSelectedArrow(): void {
    if (selectedArrowRef.current === null) return;
    selectedArrowRef.current = null;
    setSelectedArrowId(null);
  }

  /** 点击连线：清元素 / 表格选择后再选中箭头（右栏随之打开）。 */
  function handleSelectArrow(arrowId: string | null): void {
    if (!arrowId) {
      clearSelectedArrow();
      return;
    }
    if (selectionRef.current.length > 0 || tableSelRef.current.length > 0) replaceSelection([], []);
    selectedArrowRef.current = arrowId;
    setSelectedArrowId(arrowId);
  }

  function handleCloseEdgeInspector(): void {
    clearSelectedArrow();
  }

  function updateUI(patch: Partial<UIState>): void {
    const prev = snapshotRef.current;
    const next = {
      ...prev,
      layout: { ...prev.layout, ui: { ...prev.layout.ui, ...patch } },
    };
    editor.controller.replaceSnapshot(next);
  }

  function setView(next: ViewState): void {
    editor.setView(next);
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

  /** 画布右侧当前是否有面板（元素检查器或连线详情）占据空间。 */
  function rightPanelOpenNow(): boolean {
    return (
      selectionRef.current.length > 0 ||
      tableSelRef.current.length > 0 ||
      selectedArrowRef.current !== null
    );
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
  function commitSnapshot(next: EditorSnapshot, options: { historyKey?: string } = {}): boolean {
    return editor.commitSnapshot(next, options);
  }

  function setSnapshotTransient(next: EditorSnapshot): void {
    editor.setTransient(next);
  }

  function undo(): void {
      runtime.ctx.graphcraftHistory.undo();
  }

  function redo(): void {
      runtime.ctx.graphcraftHistory.redo();
  }

  /* ── 磁盘 / 本地保存 ─────────────────────────────────────── */
  async function saveNow(show = false): Promise<void> {
    try {
      const result = await autosave.saveNow();
      if (result.ok) {
        if (show) showToast(t('已保存到本机'), { tone: 'success' });
      } else {
        const reason = result.reason || '';
        if (reason.includes('只读')) {
          if (show) showToast(t('工程所在目录只读，无法保存'), { tone: 'error' });
        } else if (show) {
          showToast(t('本地保存失败，请检查存储空间'), { tone: 'error' });
        }
      }
    } catch (error) {
      console.warn('[graphcraft] 本地保存失败', error);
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
    const vp = fitSheetInView(current, activeId, panelWillShow ?? rightPanelOpenNow());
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
      : activeAreaCenterWorld(working, sheetId, rightPanelOpenNow());
    const occupied = occupiedRects(working.doc, sheetFor(working, sheetId));
    for (const ref of refs) {
      const type = getType(working.doc, ref.type);
      if (!type) continue;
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
    try {
      editor.runMutation(factory, {
        historyKey: options.historyKey,
        prepare: (next, created) => created.length > 0 && options.showCreatedNear
          ? revealRefsInSnapshot(next, created, options.showCreatedNear) : next,
      });
      return { ok: true };
    } catch (error) {
      const message = t(errorMessage(error));
      if (!options.silent) showToast(message, { tone: 'error' });
      return { ok: false, error: message };
    }
  }

  /* ── 外部文件变化同步（应用绑定文件被其他编辑器 / CLI 文件模式修改） ── */
  function hasLocalEditsAtRisk(): boolean {
    return (
      autosave.hasUnsavedChanges() ||
      autosave.hasPendingTimer() ||
      autosave.getState().status === 'saving'
    );
  }

  function acknowledgeExternal(hash: string | undefined): void {
    if (typeof hash !== 'string' || !hash) return;
    try {
      const api = optionalDesktopGateway()?.project;
      if (!api) return;
      void api.acknowledgeChange(hash).catch(() => undefined);
    } catch {
      // 忽略
    }
  }

  function applyExternalProjectText(
    text: string | undefined,
    options: { conflict?: boolean; hash?: string } = {},
  ): boolean {
    if (typeof text !== 'string') return false;
    let imported: ImportedProject;
    try {
      imported = parseProjectText(text);
      validateSnapshot(imported.snapshot, imported.view);
    } catch {
      // 明确忽略非法外部内容：确认该磁盘 hash，避免之后用户编辑时被 CAS 永久阻塞。
      acknowledgeExternal(options.hash);
      showToast(t('外部文件内容无效，已忽略'), { tone: 'error' });
      autosave.resume();
      return false;
    }
    const current = editor.getSnapshot();
    const currentView = editor.getState().view;
    if (projectRev(current, currentView) === projectRev(imported.snapshot, imported.view)) {
      acknowledgeExternal(options.hash);
      autosave.markClean({ persistLocal: true });
      return true;
    }
    try {
      // 走 runMutation：外部改动（或冲突时的外部版本）进入撤销历史，用户 Ctrl+Z 可恢复此前修改。
      editor.runMutation(() => imported.snapshot);
      editor.setView(imported.view);
      // 渲染层已采纳外部内容：确认 hash 更新保存 CAS 基线，再标记干净避免回写文件。
      acknowledgeExternal(options.hash);
      autosave.markClean({ persistLocal: true });
      if (options.conflict) {
        showToast(t('外部文件已变化，已载入外部版本（Ctrl+Z 可恢复你的修改）'), { tone: 'error' });
      } else {
        showToast(t('已同步外部文件改动'), { tone: 'info' });
      }
      return true;
    } catch (error) {
      console.warn('[graphcraft] 应用外部文件改动失败', error);
      acknowledgeExternal(options.hash);
      showToast(t('外部文件内容无效，已忽略'), { tone: 'error' });
      autosave.resume();
      return false;
    }
  }

  async function processPendingExternal(): Promise<void> {
    if (!pendingExternalRef.current || editor.hasTransient || externalReadBusyRef.current) return;
    pendingExternalRef.current = false;
    const wasConflict = pendingExternalConflictRef.current || autosave.hasUnsavedChanges() || autosave.hasPendingTimer();
    pendingExternalConflictRef.current = false;
    externalReadBusyRef.current = true;
    const startPath = editor.getState().projectPath;
    const startEpoch = optionalDesktopGateway()?.project?.epoch?.() ?? 0;
    try {
      const api = optionalDesktopGateway()?.project;
      if (!api) return;
      const content = await api.read();
      // 读取期间工程被切换 / 重绑：丢弃旧工程的外部内容，绝不应用到新工程。
      const nowPath = editor.getState().projectPath;
      const nowEpoch = optionalDesktopGateway()?.project?.epoch?.() ?? 0;
      if (nowPath !== startPath || nowEpoch !== startEpoch) return;
      if (!content) {
        autosave.resume();
        return;
      }
      if (typeof content.path === 'string' && startPath && normalizePath(content.path) !== normalizePath(startPath)) return;
      if (typeof content.epoch === 'number' && content.epoch !== startEpoch) return;
      if (content.error) {
        showToast(t('外部文件内容无效，已忽略'), { tone: 'error' });
        autosave.resume();
        return;
      }
      if (editor.hasTransient) {
        pendingExternalRef.current = true;
        pendingExternalConflictRef.current = wasConflict;
        return;
      }
      applyExternalProjectText(content.text, { conflict: wasConflict, hash: content.hash });
    } catch (error) {
      console.warn('[graphcraft] 读取外部工程文件失败', error);
      autosave.resume();
    } finally {
      externalReadBusyRef.current = false;
    }
  }

  function handleExternalChange(change: unknown): void {
    if (!change || typeof change !== 'object') return;
    const record = change as { path?: unknown; error?: unknown; text?: unknown; hash?: unknown };
    const currentPath = editor.getState().projectPath;
    if (!currentPath) return;
    if (typeof record.path === 'string' && normalizePath(record.path) !== normalizePath(currentPath)) {
      // 非当前绑定工程（例如切换窗口期间的旧文件）事件：忽略。
      return;
    }
    if (typeof record.error === 'string' && record.error) {
      showToast(t('外部文件内容无效，已忽略'), { tone: 'error' });
      return;
    }
    if (editor.hasTransient || hasLocalEditsAtRisk()) {
      // 拖拽 / 有待落盘或正在保存的用户改动：先暂停自动保存，避免覆盖外部新内容；
      // 空闲后读取磁盘最新内容，载入外部版本并把用户此前的修改保留在撤销历史中。
      autosave.pause();
      pendingExternalRef.current = true;
      pendingExternalConflictRef.current = pendingExternalConflictRef.current || hasLocalEditsAtRisk();
      if (!editor.hasTransient) void processPendingExternal();
      return;
    }
    applyExternalProjectText(typeof record.text === 'string' ? record.text : undefined, {
      hash: typeof record.hash === 'string' ? record.hash : undefined,
    });
  }

  externalHandlerRef.current = handleExternalChange;

  async function flushBeforeSwitch(): Promise<boolean> {
    try {
      if (!autosave.hasUnsavedChanges() && !autosave.hasPendingTimer()) return true;
      const result = await autosave.saveNow();
      if (!result.ok) {
        showToast(t('保存失败，请重试'), { tone: 'error' });
        return false;
      }
      return true;
    } catch {
      showToast(t('保存失败，请重试'), { tone: 'error' });
      return false;
    }
  }

  /* ── 新建 / 打开 / 示例 ──────────────────────────────────── */
  function resetToProject(project: ImportedProject, filePath: string | null, fit: boolean): void {
    pendingExternalRef.current = false;
    pendingExternalConflictRef.current = false;
    const nextSnap = project.snapshot;
    editor.reset(nextSnap);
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
    editor.setProjectPath(filePath);
    selectionRef.current = [];
    editor.setSelection([], []);
    tableSelRef.current = [];
    clearSelectedArrow();
    setEditLanguage(null);
    setReferenceLanguage(null);
    setComparisonDismissed(false);
    setActiveSubcategory(RESOURCE_CONFIG_KEY);
    setRailMode('resource');
    resetConfigAutoOffer();
    setSettingsState(null);
    offerEmptyConfigSettings(nextSnap.doc, nextSnap.layout.ui.activeType ?? null);
    // 新载入的工程 / 导出结果已是磁盘或本机存档的真相：只写 localStorage 备份，不触发绑定文件重写。
    autosave.markClean({ persistLocal: true });
  }

  async function handleNewBlank(): Promise<void> {
    if (!(await flushBeforeSwitch())) return;
    try {
      await optionalDesktopGateway()?.project?.unbind();
    } catch {
      // 非桌面环境或已解绑时忽略
    }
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
          ui: { ...project.snapshot.layout.ui, sidebarOpen: false, railOpen: false },
        },
      };
      if (!(await flushBeforeSwitch())) return;
      try {
        await optionalDesktopGateway()?.project?.unbind();
      } catch {
        // 忽略
      }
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
    editor.mapHistory(rebaseSnapshot);
  }

  /**
   * 打开主进程已授权路径的工程（对话框打开与启动参数 / 第二实例共用）：
   * 先暂存读取并解析，合法后才提交绑定；任何失败都取消 stage 并保留旧绑定 / 当前工程。
   */
  async function openProjectFromBoundPath(
    filePath: string,
    bindToken: string | null | undefined,
  ): Promise<boolean> {
    let stageId: string | null = null;
    try {
      if (!(await flushBeforeSwitch())) return false;
      const api = desktopGateway().project;
      // 两阶段绑定：先暂存读取并在解析合法后才提交；任何失败都不破坏旧绑定与当前状态。
      const staged = await api.stageBind(filePath, bindToken ?? '');
      if (!staged || staged.ok !== true || typeof staged.stageId !== 'string') {
        throw new Error(staged?.error || '无法绑定工程文件');
      }
      stageId = staged.stageId;
      if (typeof staged.text !== 'string') throw new Error('无法读取所选文件');
      const imported = parseProjectText(staged.text);
      const committed = await api.commitBind(staged.stageId);
      if (!committed || committed.ok !== true) throw new Error(committed?.error || '无法绑定工程文件');
      stageId = null;
      const boundPath = committed.path ?? staged.path ?? filePath;
      resetToProject(imported, boundPath, true);
      const label = resolveProjectFileLabel(boundPath, imported.snapshot.doc.name);
      showToast(t('已打开「{name}」', { name: label.titleName }), { tone: 'success' });
      return true;
    } catch (error) {
      if (stageId) {
        try { await desktopGateway().project.cancelBind(stageId); } catch { /* 忽略 */ }
      }
      showToast(t('打开失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
      return false;
    }
  }

  async function handleOpen(): Promise<void> {
    try {
      const opened = await desktopGateway().openProject();
      if (!opened) return;
      // 先按对话框读到的内容做语法校验（旧格式等失败时保持当前绑定不受影响）。
      parseProjectText(opened.text);
      await openProjectFromBoundPath(opened.path, opened.bindToken);
    } catch (error) {
      showToast(t('打开失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
    }
  }

  /**
   * 启动恢复完成后，按队列顺序取出主进程排队的启动参数 / 第二实例 / open-file 工程，
   * 复用同一条授权 + 一次性令牌 + 两阶段绑定路径。队列空（take 返回 null）即结束。
   * 卸载后停止继续取；reentrancy 通知只记 pending，由当前 drain 循环补取，避免并发重复打开。
   */
  async function drainLaunchFiles(): Promise<void> {
    const api = optionalDesktopGateway();
    if (!api || typeof api.takeLaunchProject !== 'function') return;
    if (launchCancelledRef.current) return;
    if (launchDrainActiveRef.current) {
      launchDrainPendingRef.current = true;
      return;
    }
    launchDrainActiveRef.current = true;
    try {
      do {
        launchDrainPendingRef.current = false;
        while (!launchCancelledRef.current) {
          let next: { path: string; bindToken: string | null } | null = null;
          try {
            next = (await api.takeLaunchProject?.()) ?? null;
          } catch (error) {
            if (!launchCancelledRef.current) {
              showToast(t('打开失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
            }
            break;
          }
          if (launchCancelledRef.current || !next || typeof next.path !== 'string' || !next.path) {
            break;
          }
          await openBoundProjectRef.current(next.path, next.bindToken ?? null);
        }
      } while (!launchCancelledRef.current && launchDrainPendingRef.current);
    } finally {
      launchDrainActiveRef.current = false;
    }
  }
  openBoundProjectRef.current = openProjectFromBoundPath;
  launchDrainRef.current = drainLaunchFiles;

  /* ── 导出 JSON / PNG ─────────────────────────────────────── */
  async function handleExportJson(): Promise<void> {
    try {
      const current = snapshotRef.current;
      const prepared = await desktopGateway().prepareExport({
        kind: 'json',
        suggestedName: `${sanitizeFileName(current.doc.name)}.json`,
      });
      if (!prepared) return;

      let oldBase = projectPathRef.current ? dirnamePath(projectPathRef.current) : defaultDirRef.current;
      if (!oldBase) {
        try {
          oldBase = await desktopGateway().files.defaultProjectDir();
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
      const written = await desktopGateway().writeExport(prepared.token, bytes);
      if (!written.saved) return;
      const bound = await desktopGateway().project.bind(prepared.filePath, written.bindToken ?? '');
      if (!bound || bound.ok !== true) throw new Error(bound?.error || '无法绑定工程文件');
      const rootChanged = Boolean(
        oldBase && newBase && normalizePath(oldBase) !== normalizePath(newBase),
      );
      if (rootChanged) rebaseHistoryProjectPaths(oldBase, newBase);
      // 导出不是一次内容编辑：重定位后的当前快照直接换入，不新增撤销步骤；
      // 历史快照已同步重定位，撤销仍然指向同一批实际文件。
      if (nextSnap !== snapshotRef.current) {
        editor.replaceSnapshot(nextSnap);
        editor.breakCoalescing();
      }
      projectPathRef.current = prepared.filePath;
      editor.setProjectPath(prepared.filePath);
      // 导出即绑定：JSON 文件已由导出写入；只更新本机存档，不再立即重写一遍文件。
      autosave.markClean({ persistLocal: true });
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
      const exporter = runtime.ctx.get('graphcraftPngExport');
      if (!exporter) throw new Error('PNG 导出插件未启用');
      const blob = await exporter.exportSheet(current.doc, sheet, theme);
      const prepared = await desktopGateway().prepareExport({
        kind: 'png',
        suggestedName: `${sanitizeFileName(current.doc.name)}.png`,
      });
      if (!prepared) return;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const written = await desktopGateway().writeExport(prepared.token, bytes);
      if (written.saved) showToast(t('PNG 高清图已导出'), { tone: 'success' });
    } catch (error) {
      console.warn('[graphcraft] 导出 PNG 失败', error);
      showToast(t('导出图片失败：{error}', { error: errorMessage(error) }), { tone: 'error' });
    }
  }

  /* ── 左侧栏 / 选择设置 ──────────────────────────────────── */
  /** 重新进入配置 / 切换大类时清掉上次空配置停留的抑制，让 effect 把新一次进入当作首次。 */
  function resetConfigAutoOffer(): void {
    configAutoRef.current = { key: null, empty: false, handled: false };
    configCollapseRef.current = false;
  }

  /**
   * 显式进入配置时的同步默认：配置为空且可设置时立即打开当前大类的设置（在布局 effect 前就生效），
   * 并把这次空配置停留标记为已处理；否则返回 false，由 effect 观察真实文档状态。
   * 只有左栏实际可见（已有 ui 标记为展开）才生效：收起状态的载入 / 重开保持收起、不写回。
   */
  function offerEmptyConfigSettings(doc: LoomDoc, typeName: string | null): boolean {
    const auto = configAutoSettings(
      doc,
      typeName,
      RESOURCE_CONFIG_KEY,
      isLeftColumnVisible(snapshotRef.current.layout.ui),
    );
    if (!auto) return false;
    configAutoRef.current = { key: typeName, empty: true, handled: true };
    setSettingsState(auto);
    return true;
  }

  /** 空配置的设置被用户关闭：保持选中配置与空 Sidebar，本次停留不再被 effect 弹回。 */
  function holdEmptyConfigClosed(typeName: string): void {
    configAutoRef.current = { key: typeName, empty: true, handled: true };
  }

  function handleRailPrimary(typeName: string): void {
    if (!isResourceBigType(snapshotRef.current.doc, typeName)) return;
    setSettingsState(null);
    setRailMode('resource');
    setActiveSubcategory(RESOURCE_CONFIG_KEY);
    updateUI({ sidebarOpen: true, railOpen: true, activeType: typeName });
    resetConfigAutoOffer();
    offerEmptyConfigSettings(snapshotRef.current.doc, typeName);
  }

  function handleRailEnums(): void {
    setSettingsState(null);
    const prev = snapshotRef.current;
    const active = prev.layout.ui.activeType;
    const reusable =
      active && getType(prev.doc, active) && !isResourceBigType(prev.doc, active) ? active : null;
    const fallback =
      reusable ??
      prev.doc.types.find((type) => !isResourceBigType(prev.doc, type.name))?.name ??
      null;
    setRailMode('enum');
    setActiveSubcategory(RESOURCE_CONFIG_KEY);
    resetConfigAutoOffer();
    updateUI({
      sidebarOpen: true,
      railOpen: true,
      activeType: fallback,
    });
  }

  function handleRailSelectType(typeName: string): void {
    if (isResourceBigType(snapshotRef.current.doc, typeName)) return;
    setSettingsState(null);
    setRailMode('enum');
    setActiveSubcategory(RESOURCE_CONFIG_KEY);
    resetConfigAutoOffer();
    updateUI({ sidebarOpen: true, railOpen: true, activeType: typeName });
  }

  function handleRailSelectSubcategory(key: string): void {
    const prev = snapshotRef.current;
    const activeType = prev.layout.ui.activeType;
    if (!activeType || !isResourceBigType(prev.doc, activeType)) return;
    setRailMode('resource');
    // 当前实际选中的小类（失效的非 null key 按渲染一致回退到配置）。
    const selectedKey = activeSubKey;
    // 这次点击若是接在「设置打开时再点配置」的收起之后，配置仍高亮但侧栏已收起，
    // 点击语义是重新进入；读完即消费，其它任何一次选小类都会清掉它。
    const reopenedAfterCollapse = configCollapseRef.current;
    configCollapseRef.current = false;
    if (key === RESOURCE_CONFIG_KEY) {
      if (selectedKey === key && settingsRef.current !== null) {
        // 已进入配置并停在设置界面：再点配置 = 收起左栏侧栏（不回到列表、不取消选中），
        // Rail 仍展开并高亮配置。空配置沿用「本次停留已被用户关闭」的抑制标记，
        // 否则 effect 会把空配置的设置立刻弹回来。
        setSettingsState(null);
        if (configHasNoElements(prev.doc, activeType)) holdEmptyConfigClosed(activeType);
        updateUI({ sidebarOpen: false, railOpen: true, activeType });
        configCollapseRef.current = true;
        return;
      }
      if (selectedKey === key && configHasNoElements(prev.doc, activeType)) {
        // 设置已关闭且配置仍空：再次点击配置（重新进入）才重新打开设置。
        resetConfigAutoOffer();
        updateUI({ sidebarOpen: true, railOpen: true, activeType });
        offerEmptyConfigSettings(prev.doc, activeType);
        return;
      }
      if (selectedKey === key && reopenedAfterCollapse) {
        // 上一击刚收起侧栏（配置仍高亮）：这一击重新露出配置列表，而不是取消选中。
        resetConfigAutoOffer();
        updateUI({ sidebarOpen: true, railOpen: true, activeType });
        return;
      }
      // 选中空配置（包括从真实小类 / 取消选中 / 失效回退重新进入）→ 默认打开设置；
      // 非空配置保持原有行为：选中 / 再次点击取消选中。
      setSettingsState(null);
      resetConfigAutoOffer();
      if (selectedKey === key) {
        setActiveSubcategory(null);
        updateUI({ sidebarOpen: false, railOpen: true, activeType });
        return;
      }
      setActiveSubcategory(key);
      updateUI({ sidebarOpen: true, railOpen: true, activeType });
      offerEmptyConfigSettings(prev.doc, activeType);
      return;
    }
    // 其他情况都是真实小类：切换 / 重复点击行为不变，只关闭设置并显示对应列表。
    setSettingsState(null);
    // 再次点击当前已选中的真实小类 = 取消选中：清除高亮并收起右侧元素列表，
    // 但 Rail 仍保持展开在当前大类的分类菜单（不退回一级资源库菜单）。
    if (selectedKey === key) {
      setActiveSubcategory(null);
      updateUI({ sidebarOpen: false, railOpen: true, activeType });
      return;
    }
    setActiveSubcategory(key);
    updateUI({ sidebarOpen: true, railOpen: true, activeType });
  }

  function handleRailCreateSubcategory(): void {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    if (!activeType || !isResourceBigType(snap.doc, activeType)) return;
    if (!resourceClassifierFor(snap.doc, activeType)) return;
    setSettingsState(null);
    let createdName: string | null = null;
    const res = runMutation(
      (prev) => {
        const result = addResourceCategory(prev, activeType);
        createdName = result.category ?? null;
        return result.state;
      },
      { silent: true },
    );
    if (!res.ok) {
      showToast(res.error || t('新建小类失败'), { tone: 'error' });
      return;
    }
    setRailMode('resource');
    if (createdName) setActiveSubcategory(createdName);
    replaceSelection([], tableSelRef.current);
  }

  function handleRailCollapse(): void {
    // 整栏收起后「配置仍高亮」的上下文结束：下次进入按全新的首次进入处理。
    configCollapseRef.current = false;
    setSettingsState(null);
    updateUI({ sidebarOpen: false, railOpen: false });
  }

  function handleRenameSubcategory(nextName: string): CommitResult {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    const classifier = resourceClassifierFor(snap.doc, activeType);
    if (
      !activeType ||
      !classifier ||
      activeSubcategory === null ||
      activeSubcategory === RESOURCE_CONFIG_KEY ||
      !classifier.options.includes(activeSubcategory)
    ) {
      return { ok: false, error: t('当前没有可重命名的小类') };
    }
    let renamed: string | null = null;
    const res = runMutation(
      (prev) => {
        const result = renameResourceCategory(prev, activeType, activeSubcategory, nextName);
        renamed = result.category ?? null;
        return result.state;
      },
      { silent: true },
    );
    if (res.ok) setActiveSubcategory(renamed ?? nextName.trim());
    return res;
  }

  function handleDeleteSubcategory(): void {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    const classifier = resourceClassifierFor(snap.doc, activeType);
    if (
      !activeType ||
      !classifier ||
      activeSubcategory === null ||
      activeSubcategory === RESOURCE_CONFIG_KEY ||
      !classifier.options.includes(activeSubcategory)
    ) {
      return;
    }
    const res = runMutation(
      (prev) => deleteResourceCategory(prev, activeType, activeSubcategory),
      { silent: true },
    );
    if (res.ok) {
      resetConfigAutoOffer();
      setActiveSubcategory(RESOURCE_CONFIG_KEY);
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
      primary: type.primary,
      icon: type.icon,
      cardStyle: type.cardStyle,
      cardFields: [...type.cardFields],
      fields: type.fields,
      ...patch,
    };
  }

  function handleRemovePrimary(typeName: string): void {
    const existing = getType(snapshotRef.current.doc, typeName);
    if (!existing) return;
    const meta = metaFromType(typeName, {
      fields: existing.fields.filter((field) => field.name.trim() !== CLASSIFIER_FIELD_NAME),
    });
    if (!meta) return;
    const res = runMutation((prev) => updateEnumType(prev, typeName, meta), { silent: true });
    if (!res.ok) {
      showToast(res.error || t('移除大类失败'), { tone: 'error' });
      return;
    }
    resetConfigAutoOffer();
    setActiveSubcategory(RESOURCE_CONFIG_KEY);
    const active = snapshotRef.current.layout.ui.activeType;
    if (active === typeName) setRailMode('enum');
  }

  function handlePromotePrimary(typeName: string): void {
    const existing = getType(snapshotRef.current.doc, typeName);
    if (!existing) return;
    let fields = existing.fields;
    if (!hasPrimaryCategoryField(existing)) {
      // 把类型放回一级菜单的唯一方式：确保存在合法的「类型」字段（自定义选项 · 单选）。
      const classifier: FieldDef = {
        ...makeInlineEnumSpec([], false),
        name: CLASSIFIER_FIELD_NAME,
      };
      const index = fields.findIndex((field) => field.name.trim() === CLASSIFIER_FIELD_NAME);
      fields =
        index >= 0
          ? fields.map((field, fieldIndex) => (fieldIndex === index ? classifier : field))
          : [...fields, classifier];
    }
    const meta = metaFromType(typeName, { fields });
    if (!meta) return;
    const res = runMutation((prev) => updateEnumType(prev, typeName, meta), { silent: true });
    if (!res.ok) {
      showToast(res.error || t('加入资源库失败'), { tone: 'error' });
      return;
    }
    setSettingsState(null);
    setRailMode('resource');
    setActiveSubcategory(RESOURCE_CONFIG_KEY);
    updateUI({ sidebarOpen: true, railOpen: true, activeType: typeName });
    resetConfigAutoOffer();
    offerEmptyConfigSettings(snapshotRef.current.doc, typeName);
  }

  function handleReorderPrimary(orderedNames: string[]): void {
    runMutation((prev) => reorderTypes(prev, orderedNames));
  }

  function handleReorderSubcategories(orderedNames: string[]): void {
    const snap = snapshotRef.current;
    const activeType = snap.layout.ui.activeType;
    if (!activeType || !resourceClassifierFor(snap.doc, activeType)) return;
    runMutation((prev) => reorderResourceCategories(prev, activeType, orderedNames));
  }

  function handleApplyLocalization(next: LocalizationConfig): CommitResult {
    let renamed: Array<{ type: string; from: string; to: string }> = [];
    const res = runMutation(
      (prev) => {
        const result = updateLocalization(prev, next);
        renamed = result.renamed ?? [];
        return result;
      },
      { silent: true },
    );
    if (res.ok) {
      const languages = snapshotRef.current.doc.localization?.languages ?? [];
      if (editLanguage && !languages.includes(editLanguage)) setEditLanguage(null);
      if (referenceLanguage && !languages.includes(referenceLanguage)) setReferenceLanguage(null);
      if (renamed.length > 0 && selectionRef.current.length > 0) {
        const nextSelection = selectionRef.current.map((ref) => {
          const match = renamed.find((item) => item.type === ref.type && item.from === ref.name);
          return match ? { ...ref, name: match.to } : ref;
        });
        if (!sameRefList(selectionRef.current, nextSelection)) {
          selectionRef.current = nextSelection;
          setSelection(nextSelection);
        }
      }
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
    const beforeDoc = snapshotRef.current.doc;
    // 保存前被编辑的类型确实是一个有未分类元素的资源大类：只有它保存后配置变空才属于
    // 「非空 → 空」，需要重新进入设置；其余空→空 / 空→非空 / 新建都保持侧栏可见。
    const configHadElementsBeforeSave = Boolean(
      settings.mode === 'edit' &&
      settings.typeName &&
      isResourceBigType(beforeDoc, settings.typeName) &&
      !configHasNoElements(beforeDoc, settings.typeName),
    );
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
          layout: {
            ...next.layout,
            ui: { ...next.layout.ui, sidebarOpen: true, railOpen: true, activeType },
          },
        };
      },
      { silent: true },
    );
    if (res.ok) {
      setSettingsState(null);
      clearSelectionUI();
      const nextDoc = snapshotRef.current.doc;
      const nextActiveType = snapshotRef.current.layout.ui.activeType ?? null;
      const nextType = nextDoc.types.find((type) => type.name === meta.name);
      if (nextType && isResourceBigType(nextDoc, nextType.name)) {
        setRailMode('resource');
      } else if (nextType) {
        setRailMode('enum');
      } else {
        setRailMode('resource');
      }
      setActiveSubcategory(RESOURCE_CONFIG_KEY);
      // 保存后的空配置默认关闭并露出侧栏（含改名 / 新建 / 从真实小类保存回来），
      // 不让 effect 把它当作一次新的进入；只有上面判定的「非空 → 空」才留给 effect 自动打开。
      if (
        !configHadElementsBeforeSave &&
        nextActiveType &&
        isResourceBigType(nextDoc, nextActiveType) &&
        configHasNoElements(nextDoc, nextActiveType)
      ) {
        holdEmptyConfigClosed(nextActiveType);
      }
    }
    return res;
  }

  function handleSettingsDelete(): CommitResult {
    const settings = settingsRef.current;
    if (!settings || settings.mode !== 'edit' || !settings.typeName) {
      return { ok: false, error: t('没有可删除的类型') };
    }
    const target = settings.typeName;
    const res = runMutation(
      (prev) => deleteEnumType(prev, target),
      { silent: true },
    );
    if (res.ok) {
      setSettingsState(null);
      clearSelectionUI();
      updateUI({
        activeType: snapshotRef.current.doc.types[0]?.name ?? null,
        sidebarOpen: true,
        railOpen: true,
      });
      const nextType = snapshotRef.current.doc.types[0];
      setRailMode(
        nextType && !isResourceBigType(snapshotRef.current.doc, nextType.name) ? 'enum' : 'resource',
      );
      resetConfigAutoOffer();
      setActiveSubcategory(RESOURCE_CONFIG_KEY);
    }
    return res;
  }

  /* ── 元素选择与面板 ──────────────────────────────────────── */
  function handleSelectElements(refs: ElementRef[], mode: 'replace' | 'add' | 'toggle'): void {
    clearSelectedArrow();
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
    clearSelectedArrow();
    replaceSelection(refs, tableIds);
  }

  function handleSelectTable(
    tableId: string | null,
    mode: 'replace' | 'toggle' = 'replace',
  ): void {
    clearSelectedArrow();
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

  /**
   * 连线详情里点击节点也是「跳到某个元素」：与其它定位入口走同一实现
   * （可见 = 选中并居中卡片，隐藏 = 左栏导航 + 右栏详情），不再自留一条只居中的路径。
   */
  function handleSelectEdgeElement(ref: ElementRef): void {
    locateElement(ref);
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

  /**
   * 检查器名称提交（带本栏语言）：
   * - 主语言：重命名元素键（迁移引用 / 布局 / 选择）；
   * - 非主语言：写入 / 清除 elementLabels 译文，元素键与选择不变。
   * 基于 runMutation 的最新快照合并，两栏先后提交不会互相覆盖。
   */
  function handleCommitElementName(
    typeName: string,
    elementName: string,
    language: string,
    nextName: string,
  ): CommitResult {
    const sourceLanguage = normalizeLocalization(snapshotRef.current.doc.localization).sourceLanguage;
    if (language !== sourceLanguage) {
      return runMutation((prev) => setElementLabelValue(prev, typeName, elementName, language, nextName), {
        silent: true,
      });
    }
    const res = runMutation((prev) => renameElement(prev, typeName, elementName, nextName), {
      silent: true,
    });
    if (res.ok) {
      const nextSelection = selectionRef.current.map((ref) =>
        ref.type === typeName && ref.name === elementName ? { ...ref, name: nextName } : ref,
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
  /**
   * 元素在当前页还没有位置时，为它预占一个空闲位置：以期望点为中心，按已有卡片占用找最近空位。
   * 三条显式显示路径（行眼睛 / Inspector 眼睛 / 卡片带圈数字）共用这一条摆放规则，
   * 避免同一条「找空位」逻辑在多处各写一份后漂移。
   */
  function freeDisplayPosition(
    state: EditorSnapshot,
    ref: ElementRef,
    type: EnumType,
    desired: Point,
  ): Point | undefined {
    const sheet = sheetFor(state, currentActiveSheetId());
    if (sheet.positions[ref.type]?.[ref.name]) return undefined;
    const size = cardSize(type);
    return findFreePosition(occupiedRects(state.doc, sheet), desired, size.w, size.h);
  }

  function handleToggleVisible(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    const type = getType(snap.doc, ref.type);
    if (!type) return;
    // 行级眼睛只表达元素自身的显隐（与类型级显隐解耦）：类型隐藏时仍可先
    // 取消 / 标记元素是否出现在本页，待类型重新显示后按该状态恢复。
    if (isElementVisibleOnSheet(sheet, ref)) {
      runMutation((prev) => setElementVisible(prev, activeId, ref, false));
      return;
    }
    // 若类型在本页隐藏，按「类型显示后」的占用为这个元素预留空闲位置，但不改动类型显隐。
    const preview = isTypeVisibleOnSheet(sheet, ref.type)
      ? snap
      : setTypeVisible(snap, activeId, ref.type, true).state;
    const position = freeDisplayPosition(
      preview,
      ref,
      type,
      activeAreaCenterWorld(snap, activeId, rightPanelOpenNow()),
    );
    // 行级眼睛只切换元素自身的显示标记；类型仍隐藏时延迟到类型显示后生效
    // （Sidebar 在类型隐藏时用专门的 tooltip/aria 说明，不误报当前已可见）。
    runMutation((prev) => setElementVisible(prev, activeId, ref, true, position).state);
  }

  /**
   * Inspector 头部的「显示 / 隐藏这张卡片」：
   * 类型被隐藏时等价于显式显示（恢复类型显示 + 确保元素可见 + 定位到画布）；
   * 类型可见时切换元素级显隐。
   */
  function handleInspectorToggleVisible(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    if (!isTypeVisibleOnSheet(sheetFor(snap, activeId), ref.type)) {
      revealElementOnCanvas(ref);
      return;
    }
    handleToggleVisible(ref);
  }

  /** 选中目标并居中到可用画布区域：只动选择与视口，不改显隐 / 位置。 */
  function selectAndCenterElement(ref: ElementRef, state: EditorSnapshot): void {
    const type = getType(state.doc, ref.type);
    if (!type) return;
    replaceSelection([ref], []);
    const rect = elementRect(sheetFor(state, currentActiveSheetId()), type, ref.name);
    if (rect) centerOnRect(rect, true);
  }

  /**
   * 显式「把这张卡片显示到画布」（Inspector 眼睛在类型隐藏时）：恢复类型与元素的可见性、
   * 必要时占一个空位，然后选中并居中。只有显式显示动作调用它；「定位」永远不走这里。
   */
  function revealElementOnCanvas(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const type = getType(snap.doc, ref.type);
    if (!type) return;
    const activeId = currentActiveSheetId();
    let sheet = sheetFor(snap, activeId);
    let working = snap;
    if (!isTypeVisibleOnSheet(sheet, ref.type)) {
      working = setTypeVisible(working, activeId, ref.type, true).state;
      sheet = sheetFor(working, activeId);
    }
    if (!isElementVisibleOnSheet(sheet, ref)) {
      // 显示后会选中该卡片、右栏随之出现，所以按「右栏可见」的可用区域找空位。
      const position = freeDisplayPosition(
        working,
        ref,
        type,
        activeAreaCenterWorld(working, activeId, true),
      );
      try {
        working = setElementVisible(working, activeId, ref, true, position).state;
      } catch (error) {
        showToast(errorMessage(error), { tone: 'error' });
        return;
      }
    }
    if (working !== snap) commitSnapshot(working);
    selectAndCenterElement(ref, working);
  }

  /**
   * 所有「定位」入口的唯一实现：表格行首 / 引用单元格的定位、引用单选 / 多选的「查看卡片」、
   * 字典 / 数组 / 覆盖值中的引用定位、检查器引用字段的「查看卡片」。
   * - 目标在当前页可见：选中并居中卡片（画布 reveal）；
   * - 目标因类型或元素被隐藏：不改任何显隐 / 位置，只打开左栏切到所属类型、
   *   定位到目标实际所属的真实小类（已归类）或「配置」（未分类），清搜索并选中、滚动目标行；
   *   这是显式导航，不触发空配置自动设置。右栏显示目标元素详情。
   */
  function locateElement(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const type = getType(snap.doc, ref.type);
    if (!type || !getElement(snap.doc, ref)) return;
    const sheet = sheetFor(snap, currentActiveSheetId());
    if (isVisibleOnSheet(sheet, ref)) {
      selectAndCenterElement(ref, snap);
      return;
    }
    if (settingsRef.current !== null) setSettingsState(null);
    // 先同步 Rail 层级，避免隐藏导航切到非当前 Rail 模式的类型时闪一帧错误模式。
    const targetIsResource = isResourceBigType(snap.doc, ref.type);
    setRailMode(targetIsResource ? 'resource' : 'enum');
    // 资源大类目标按实际有效分类定位：已归类的目标进入其真实小类，未分类（含值已失效）才进入「配置」。
    // 枚举类型没有小类，照旧用「配置」占位（enum 模式下 Sidebar 不按小类过滤）。
    const targetCategory = targetIsResource
      ? resourceElementCategory(snap.doc, ref.type, ref.name)
      : null;
    setActiveSubcategory(targetCategory ?? RESOURCE_CONFIG_KEY);
    updateUI({ sidebarOpen: true, railOpen: true, activeType: ref.type });
    resetConfigAutoOffer();
    // 不在这里调用 offerEmptyConfigSettings：定位到真实小类不打开设置；未分类目标会让配置非空，
    // 也不满足自动打开条件。手动点击大类进入空配置仍由 handleRailPrimary 等路径自动打开设置。
    replaceSelection([ref], []);
    setSidebarFocusVersion((version) => version + 1);
  }

  /** 双击卡片：只把该元素从当前页的显示列表移出（位置 / 数据 / 其它页不受影响）。 */
  function handleHideCard(ref: ElementRef): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    if (!isElementVisibleOnSheet(sheet, ref)) return;
    runMutation((prev) => setElementVisible(prev, activeId, ref, false), { silent: true });
    const hiddenKey = elementRefKey(ref);
    if (selectionRef.current.some((item) => elementRefKey(item) === hiddenKey)) {
      replaceSelection(
        selectionRef.current.filter((item) => elementRefKey(item) !== hiddenKey),
        [],
      );
    }
  }

  /**
   * 点击卡片上的带圈数字：恢复该数字对应的、元素自身被隐藏的被引用卡片。
   * 若某个目标所属类型已被用户整体隐藏，则跳过它（不通过带圈数字改动类型级显隐）。
   */
  function handleRevealHiddenReferences(targets: ElementRef[]): void {
    let working = snapshotRef.current;
    const activeId = currentActiveSheetId();
    let changed = false;
    for (const target of targets) {
      const type = getType(working.doc, target.type);
      if (!type || !Object.prototype.hasOwnProperty.call(type.elements, target.name)) continue;
      const currentSheet = sheetFor(working, activeId);
      if (!isTypeVisibleOnSheet(currentSheet, target.type)) continue;
      if (!isElementVisibleOnSheet(currentSheet, target)) {
        const position = freeDisplayPosition(
          working,
          target,
          type,
          activeAreaCenterWorld(working, activeId, rightPanelOpenNow()),
        );
        working = setElementVisible(working, activeId, target, true, position).state;
        changed = true;
      }
    }
    if (changed) commitSnapshot(working);
  }

  /** 选中连线后按 Delete：只移除这条连线对应的字段引用值，不删除卡片。 */
  function handleDeleteReferenceArrow(arrow: ReferenceArrow): void {
    clearSelectedArrow();
    runMutation((prev) => removeReferenceArrow(prev, arrow));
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
      // 只有选中真实小类时，新增元素才自动归入该小类；配置 / 未选中时保持未分类。
      const targetCategory = activeSubKey;
      if (
        ref &&
        classifier &&
        targetCategory &&
        targetCategory !== RESOURCE_CONFIG_KEY
      ) {
        working = setFieldValue(working, ref, classifier.fieldName, targetCategory).state;
      } else if (ref && classifier && targetCategory === RESOURCE_CONFIG_KEY) {
        // 在「配置」下添加的元素必须保持未分类：分类字段的默认值可能已被用户设成某个真实选项，
        // 这里在提交前沿正常字段写入路径清空新元素的分类字段（其它字段保留各自默认值）。
        // 多语言分类字段需清空每个已启用语言，否则切换显示语言后又会落回默认分类。
        const categoryField = getField(type, classifier.fieldName);
        const emptyCategory: unknown =
          isLocalizedField(categoryField)
            ? Object.fromEntries(fieldLanguageCodes(working.doc).map((code) => [code, '']))
            : '';
        working = setFieldValue(working, ref, classifier.fieldName, emptyCategory).state;
      }
      commitSnapshot(working);
      if (ref) {
        replaceSelection([ref], []);
        // 类型当前页可见且新增元素默认隐藏时才提示如何显示。
        if (isTypeVisibleOnSheet(sheetFor(working, currentActiveSheetId()), typeName)) {
          showToast(
            t('已添加「{name}」，默认隐藏；点左侧眼睛显示到画布', {
              name: elementLabelFor(working.doc, ref.type, ref.name, displayLanguage),
            }),
            { tone: 'info' },
          );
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
        const displayName = elementLabelFor(working.doc, ref.type, ref.name, displayLanguage);
        return count > 0
          ? t('「{name}」仍被 {count} 处引用，先移除引用再删除', { name: displayName, count })
          : t('「{name}」无法删除', { name: displayName });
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
        const displayName = elementLabelFor(working.doc, ref.type, ref.name, displayLanguage);
        return count > 0
          ? t('「{name}」仍被 {count} 处引用，先移除引用再删除', { name: displayName, count })
          : t('「{name}」无法删除', { name: displayName });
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
    const center = activeAreaCenterWorld(snap, activeId, rightPanelOpenNow());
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
    editor.beginTransient();
  }

  function handleEndTransient(): void {
    editor.endTransient();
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

  /** 拖动连线自由出入点：只更新当前页的锚点显示，不碰业务字段。 */
  function handleMoveArrowAnchor(
    arrowId: string,
    end: 'source' | 'target',
    anchor: AnchorPoint,
  ): void {
    const prev = snapshotRef.current;
    const sheetId = currentActiveSheetId();
    try {
      const next = moveArrowAnchor(prev, sheetId, arrowId, end, anchor);
      if (next !== prev) setSnapshotTransient(next);
    } catch (error) {
      showToast(errorMessage(error), { tone: 'error' });
    }
  }

  /** 无拖动点击已固定的圆点：清除该端自定义锚点，回到自动默认出入点（可撤销）。 */
  function handleResetArrowAnchor(arrowId: string, end: 'source' | 'target'): void {
    const sheetId = currentActiveSheetId();
    runMutation((prev) => resetArrowAnchor(prev, sheetId, arrowId, end));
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
    const activeId = currentActiveSheetId();
    if (!type || !isTypeVisibleOnSheet(sheetFor(snap, activeId), typeName)) {
      showToast(t('该选择类型在当前页已隐藏，请先在左栏显示'), { tone: 'error' });
      return;
    }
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
    const activeId = currentActiveSheetId();
    const sheet = sheetFor(snap, activeId);
    const type = snap.doc.types.find((entry) => isTypeVisibleOnSheet(sheet, entry.name));
    if (!type) {
      showToast(t('请先在左栏显示至少一种选择类型'), { tone: 'info' });
      return;
    }
    const world = activeAreaCenterWorld(snap, activeId, false);
    handleRequestCreateElement(type.name, world);
  }

  function handleShowAll(): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const activeSheet = sheetFor(snap, activeId);
    let working = snap;
    for (const type of snap.doc.types) {
      if (!isTypeVisibleOnSheet(activeSheet, type.name)) {
        working = setTypeVisible(working, activeId, type.name, true).state;
      }
    }
    const refs: ElementRef[] = [];
    for (const type of snap.doc.types) {
      for (const name of orderedElementNames(type)) refs.push({ type: type.name, name });
    }
    if (!refs.length) {
      showToast(t('还没有元素可以显示'), { tone: 'info' });
      return;
    }
    const next = revealRefsInSnapshot(working, refs, null);
    if (next !== snap) commitSnapshot(next);
  }

  /** 当前类型在当前标签页的显隐按钮（Sidebar 头部眼睛）；仅影响本页卡片。 */
  function handleToggleTypeVisible(): void {
    const snap = snapshotRef.current;
    const activeId = currentActiveSheetId();
    const typeName = snap.layout.ui.activeType;
    const sheet = sheetFor(snap, activeId);
    if (!typeName || !getType(snap.doc, typeName)) return;
    const nextVisible = !isTypeVisibleOnSheet(sheet, typeName);
    const res = runMutation((prev) => setTypeVisible(prev, activeId, typeName, nextVisible));
    if (!res.ok) return;
    if (!nextVisible) {
      // 隐藏当前类型时，一并收起属于该类型的选中卡片，避免检查器停留在不可见卡片上。
      const selected = selectionRef.current;
      const remaining = selected.filter((ref) => ref.type !== typeName);
      if (remaining.length !== selected.length) {
        replaceSelection(remaining, tableSelRef.current);
      }
    }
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
    fitActiveSheet(next, rightPanelOpenNow());
  }

  /* ── 标签页 ──────────────────────────────────────────────── */
  function handleSwitchSheet(sheetId: string): void {
    if (sheetId === viewRef.current.activeSheetId) return;
    if (!snapshotRef.current.layout.sheets.some((sheet) => sheet.id === sheetId)) return;
    const current = viewRef.current;
    const views = current.views[sheetId] ? current.views : { ...current.views, [sheetId]: defaultViewport() };
    setView({ activeSheetId: sheetId, views });
    clearSelectionUI();
    editor.clearTransient();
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
      if (selectedArrowRef.current !== null) {
        event.preventDefault();
        clearSelectedArrow();
        return;
      }
      if (selectionRef.current.length || tableSelRef.current.length) {
        event.preventDefault();
        clearSelectionUI();
        return;
      }
      if (snapshotRef.current.layout.ui.sidebarOpen) {
        event.preventDefault();
        updateUI({ sidebarOpen: false, railOpen: false });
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

  // 应用内 CLI 桥：把本地 socket 请求交给同一 EditorController 会话执行。
  // 处理器通过 runtime 服务动态取最新会话，只注册一次（避免内部状态变化导致重注册，
  // 从而使正在等待落盘的请求丢失响应）。
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.graphCraft?.cliBridge : undefined;
    if (!bridge || typeof bridge.onRequest !== 'function') return;
    const host = createCliHost({
      getSnapshot: () => runtime.ctx.graphcraftEditorSession.getSnapshot(),
      getView: () => runtime.ctx.graphcraftEditorSession.getState().view,
      getProjectPath: () => runtime.ctx.graphcraftEditorSession.getState().projectPath,
      getProjectEpoch: () => optionalDesktopGateway()?.project?.epoch?.() ?? 0,
      hasTransient: () => runtime.ctx.graphcraftEditorSession.hasTransient,
      applySnapshot: (next) => {
        runtime.ctx.graphcraftEditorSession.runMutation(() => next);
      },
      undoLast: () => runtime.ctx.graphcraftEditorSession.undo(),
      flush: async (options) => {
        const autosave = runtime.ctx.graphcraftAutosave;
        const session = runtime.ctx.graphcraftEditorSession;
        const snapshot = session.getSnapshot();
        const view = session.getState().view;
        const projectPath = session.getState().projectPath;
        if (!options?.force && !autosave.hasUnsavedChanges() && !autosave.hasPendingTimer()) {
          return { ok: true, snapshot, view, projectPath, fileWritten: false };
        }
        const result = await autosave.saveNow();
        return {
          ok: result.ok,
          reason: result.reason,
          snapshot: result.snapshot,
          view: result.view,
          projectPath: result.projectPath,
          fileWritten: result.fileWritten,
        };
      },
      sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      now: () => Date.now(),
    });
    return bridge.onRequest((request) =>
      host.handle(request.action, request.payload, {
        requestId: request.requestId,
        deadline: request.deadline,
        isCancelled:
          typeof request.requestId === 'number' && typeof bridge.isCancelled === 'function'
            ? () => bridge.isCancelled(request.requestId as number)
            : undefined,
      }),
    );
  }, [runtime]);

  // 绑定工程文件的外部变化（其他编辑器或应用关闭期间的 CLI 文件模式修改）。
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.graphCraft?.project : undefined;
    if (!api || typeof api.onExternalChange !== 'function') return;
    return api.onExternalChange((change) => externalHandlerRef.current(change));
  }, []);

  // 启动参数 / 第二实例 / macOS open-file：挂载后取出主进程排队的工程并自动打开。
  // 若启动文件非法，openProjectFromBoundPath 失败提示并保持已恢复的上一工程。
  useEffect(() => {
    const api = optionalDesktopGateway();
    if (!api || typeof api.takeLaunchProject !== 'function') return;
    launchCancelledRef.current = false;
    const unsubscribe =
      typeof api.onLaunchProjectAvailable === 'function'
        ? api.onLaunchProjectAvailable(() => {
            void launchDrainRef.current();
          })
        : null;
    void launchDrainRef.current();
    return () => {
      launchCancelledRef.current = true;
      unsubscribe?.();
    };
  }, []);

  // 手势结束后处理被推迟的外部改动（含与未落盘用户编辑的冲突：载入外部版本并保留撤销恢复路径）。
  useEffect(() => {
    if (pendingExternalRef.current && !editor.hasTransient) void processPendingExternal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, saved.status]);

  useEffect(() => {
    if (!initialNotice || noticeShownRef.current) return;
    noticeShownRef.current = true;
    showToast(initialNotice, { tone: 'error' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const end = () => {
      if (editor.hasTransient) handleEndTransient();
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
      desktopGateway().files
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
    const flush = () => {
      try {
        autosave.saveNow();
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
    const fallback = snapshot.doc.name.trim() || t('未命名工程');
    const name = resolveProjectFileLabel(projectPath, fallback).titleName.trim() || t('未命名工程');
    document.title = `${name} · GraphCraft`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.doc.name, snapshot.doc.localization?.displayLanguage, projectPath]);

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
      // null 是「未选中任何小类」的合法状态，保持不高亮；只有失效的非 null key 才回退「配置」。
      if (activeSubcategory !== null && !subs.some((entry) => entry.key === activeSubcategory)) {
        setActiveSubcategory(RESOURCE_CONFIG_KEY);
      }
    } else if (getType(snapshot.doc, typeName)) {
      setRailMode('enum');
      setActiveSubcategory(RESOURCE_CONFIG_KEY);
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
  // 失效的非 null key 与渲染一致回退到固定的「配置」入口；null 仍是用户主动取消选中。
  const activeSubEntry = activeIsResource && activeSubcategory !== null
    ? resourceSubs.find((entry) => entry.key === activeSubcategory) ??
      resourceSubs.find((entry) => entry.kind === 'config')
    : null;
  const activeSubKey = activeSubEntry?.key ?? null;
  // Rail 展开独立于 Sidebar：sidebarOpen=false 且 railOpen=true 时只露出分类 Rail。
  // 左栏收起（两个标记都不为 true）时保持常驻入口：自动配置设置只在左栏实际可见时出现，
  // 绝不为了显示设置而展开或改写收起标记（否则会被 autosave 写回工程文件）。
  const railExpanded = isLeftColumnVisible(snapshot.layout.ui);
  const activeClassifier = resourceClassifierFor(snapshot.doc, activeType);
  const sidebarSubcategory =
    activeIsResource && activeSubEntry && activeClassifier
      ? {
          key: activeSubEntry.key,
          label: activeSubEntry.kind === 'config' ? t(activeSubEntry.label) : activeSubEntry.label,
          editable: activeSubEntry.kind === 'sub',
        }
      : null;

  // 配置为空时默认打开当前大类设置：显式导航在事件助手里已同步处理；这里处理数据驱动的情况
  // （归类/删除最后一个未分类元素、撤销重做、外部改动、保存设置造成非空→空等）。
  // 同一次空配置停留由 configAutoRef.handled 吸收，关闭设置后（含 StrictMode 的 effect 重放）
  // 不会被再次弹开；只有重新进入配置或配置再次经历非空→空才重新获得自动打开资格。
  // 左栏实际可见是前提：收起状态载入 / 重开的工程不产生设置、不改写 UI 标记、不触发写回。
  useLayoutEffect(() => {
    const flow = configAutoRef.current;
    const contextKey =
      activeIsResource && activeSubKey === RESOURCE_CONFIG_KEY ? activeType : null;
    if (!contextKey) {
      flow.key = null;
      flow.empty = false;
      flow.handled = false;
      return;
    }
    const leftVisible = isLeftColumnVisible(snapshot.layout.ui);
    if (!leftVisible) {
      // 左栏收起的工程不记录本次观察，等用户主动展开左栏的导航再按新的进入处理。
      // 自动设置若仍停留在一个已收起的左栏上，直接关闭；用户手动打开的字段设置（auto 非 true）不受影响。
      if (settingsState?.auto === true && settingsState.typeName === contextKey) setSettingsState(null);
      return;
    }
    const empty = configHasNoElements(snapshot.doc, contextKey);
    if (flow.key !== contextKey) {
      flow.key = contextKey;
      flow.empty = empty;
      flow.handled = false;
    } else if (flow.empty !== empty) {
      flow.empty = empty;
      flow.handled = false;
    }
    if (!empty || flow.handled) return;
    if (settingsState !== null) {
      // 目标类型的编辑设置已在显示时，这次停留视为已处理；关闭后保持空态。
      if (settingsState.mode === 'edit' && settingsState.typeName === contextKey) {
        flow.handled = true;
      }
      return;
    }
    const auto = configAutoSettings(snapshot.doc, contextKey, RESOURCE_CONFIG_KEY, leftVisible);
    if (!auto) return;
    flow.handled = true;
    setSettingsState(auto);
  }, [
    activeIsResource,
    activeType,
    activeSubKey,
    snapshot.doc,
    settingsState,
    snapshot.layout.ui.railOpen,
    snapshot.layout.ui.sidebarOpen,
  ]);
  const visibleSet = new Set(activeType ? (activeSheet.visible[activeType] ?? []) : []);
  const activeTypeVisible = activeType ? isTypeVisibleOnSheet(activeSheet, activeType) : false;
  const primaryRef = selection.length ? selection[selection.length - 1] : null;
  const primaryType = primaryRef ? getType(snapshot.doc, primaryRef.type) : undefined;
  const primaryExists = Boolean(primaryRef && getElement(snapshot.doc, primaryRef));
  const panelVisible = primaryExists && Boolean(primaryType);
  const activeArrows = useMemo(() => sheetArrows(snapshot.doc, activeSheet), [snapshot.doc, activeSheet]);
  const selectedArrow = selectedArrowId
    ? activeArrows.find((arrow) => arrow.id === selectedArrowId) ?? null
    : null;
  const edgePanelVisible = Boolean(selectedArrow) && !panelVisible;
  const hasAnyPanel = panelVisible || edgePanelVisible;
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
  const docHasElements = snapshot.doc.types.some((type) => Object.keys(type.elements).length > 0);
  const allHidden = !hasVisibleContent && docHasElements;
  const projectDir = projectPath ? dirnamePath(projectPath) : defaultProjectDir;
  const projectSaved = projectPath !== null;
  const projectFileLabel = resolveProjectFileLabel(
    projectPath,
    snapshot.doc.name.trim() || t('未命名工程'),
  );

  // 被删除 / 隐藏 / 撤销 / 切页后箭头不存在，或元素 / 表格选择出现时，自动关闭连线选择。
  useEffect(() => {
    if (selectedArrowId === null) return;
    if (
      selection.length > 0 ||
      selectedTableIds.length > 0 ||
      !activeArrows.some((arrow) => arrow.id === selectedArrowId)
    ) {
      selectedArrowRef.current = null;
      setSelectedArrowId(null);
    }
  }, [selectedArrowId, selection.length, selectedTableIds.length, activeArrows]);

  return (
    <I18nProvider displayLanguage={displayLanguage}>
    <div
      className={`app ${sidebarOpen ? 'sidebar-open' : ''} ${hasAnyPanel ? 'has-panel' : ''} ${
        showReferencePanel ? 'has-reference-panel' : ''
      }`}
    >
      <TopBar
        fileName={projectFileLabel.fileName}
        fileSuffix={projectFileLabel.suffix}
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
        canUndo={editorState.canUndo}
        canRedo={editorState.canRedo}
        onUndo={undo}
        onRedo={redo}
        onNewBlank={handleNewBlank}
        onLoadSample={handleLoadSample}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenPlugins={() => setPluginsOpen(true)}
        onOpenLanguageSettings={() => setLanguageSettingsOpen(true)}
        onToggleDevTools={() => desktopGateway().toggleDevTools()}
      />

      <Canvas
        doc={snapshot.doc}
        sheet={activeSheet}
        viewport={viewportOf(view, activeId)}
        selection={selection}
        selectedTableIds={selectedTableIds}
        selectedArrowId={selectedArrowId}
        onViewportChange={(next) => updateViewportFor(activeId, next)}
        onSelectElements={handleSelectElements}
        onMarqueeSelect={handleMarqueeSelection}
        onSelectTable={handleSelectTable}
        onSelectArrow={handleSelectArrow}
        onClearSelection={clearSelectionUI}
        onBeginTransient={handleBeginTransient}
        onMoveElements={handleMoveElements}
        onMoveTable={handleMoveTable}
        onMoveArrowAnchor={handleMoveArrowAnchor}
        onResetArrowAnchor={handleResetArrowAnchor}
        onEndTransient={handleEndTransient}
        onApplyReferenceWrite={handleApplyReferenceWrite}
        onRequestCreateElement={handleRequestCreateElement}
        onRequestCreateTable={handleRequestCreateTable}
        onChangeTable={handleChangeTable}
        onDeleteTable={handleDeleteTable}
        onChangeValue={handleChangeValue}
        onRevealElement={locateElement}
        onHideCard={handleHideCard}
        onRevealHiddenReferences={handleRevealHiddenReferences}
        onDeleteReference={handleDeleteReferenceArrow}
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
        expanded={railExpanded}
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
          focusVersion={sidebarFocusVersion}
          onFocusHandled={() => setSidebarFocusVersion(0)}
          typeName={activeType}
          visible={visibleSet}
          typeVisible={activeTypeVisible}
          onToggleTypeVisible={handleToggleTypeVisible}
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

      {!hasAnyPanel && selectedTableIds.length === 0 && hasVisibleContent && (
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
                  onCommitElementName={handleCommitElementName}
                  onRevealElement={locateElement}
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
                  onCommitElementName={handleCommitElementName}
                  onToggleVisible={() => handleInspectorToggleVisible(primaryRef)}
                  onDelete={() => deleteRefs([primaryRef])}
                  onRevealElement={locateElement}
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
                onCommitElementName={handleCommitElementName}
                onToggleVisible={() => handleInspectorToggleVisible(primaryRef)}
                onDelete={() => deleteRefs([primaryRef])}
                onRevealElement={locateElement}
                onClose={clearSelectionUI}
                onSetElementIcon={handleSetElementIcon}
              />
            )}
          </div>
        </Suspense>
      )}

      {edgePanelVisible && selectedArrow && (
        <div className="inspector-dock edge-dock" data-testid="inspector-dock">
          <EdgeInspector
            doc={snapshot.doc}
            arrow={selectedArrow}
            onClose={handleCloseEdgeInspector}
            onSelectElement={handleSelectEdgeElement}
          />
        </div>
      )}

      {helpOpen && (
        <Suspense fallback={null}>
          <HelpDialog onClose={() => setHelpOpen(false)} />
        </Suspense>
      )}

      {pluginsOpen && (
        <Suspense fallback={null}>
          <PluginsDialog manager={runtime.plugins} onClose={() => setPluginsOpen(false)} />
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
