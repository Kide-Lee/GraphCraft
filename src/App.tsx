import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Sheet, BuildingCard, ItemCard, Recipe, RecipeDoc, StackKind, Viewport } from './types';
import {
  CARD_W,
  ITEM_CARD_H,
  ITEM_CARD_W,
  PANEL_W,
  SIDEBAR_W,
  applyLayout,
  buildingKey,
  buildingLabel,
  boundsOfDoc,
  cardHeight,
  centerOnItem,
  centerOnNode,
  clampZoom,
  collectBuildings,
  collectItemNames,
  edgeVisible,
  findFreePosition,
  fitViewport,
  getNodeBox,
  groupMembers,
  groupSiblings,
  groupsOf,
  makeGroup,
  isBuildingHidden,
  isItemCardVisible,
  isRecipeVisible,
  itemHasVisibleUsage,
  makeBlankDoc,
  nearestAnchorOnBox,
  normalizeItem,
  parseProjectFile,
  recipeUsesItem,
  syncGraph,
  uid,
  visibleItemCards,
  viewportCenterWorld,
} from './lib/model';
import { loadInitialProject, saveProject } from './lib/storage';
import { exportDocToPng, sanitizeFileName } from './lib/exportImage';
import { applyTheme, resolveInitialTheme, saveTheme, type Theme } from './lib/theme';
import { createSampleDoc } from './data/sample';
import { TopBar } from './components/TopBar';
import { Canvas } from './components/Canvas';
import { SidePanel, type RecipeField } from './components/SidePanel';
import { AddRecipeDialog, type NewRecipeInput } from './components/AddRecipeDialog';
import { LibraryAddDialog, type LibraryEntityKind } from './components/LibraryAddDialog';
import { HelpDialog } from './components/HelpDialog';
import { Toast, type ToastData } from './components/Toast';
import { EmptyState } from './components/EmptyState';
import { RecipeSidebar } from './components/RecipeSidebar';
import { GroupPanel } from './components/GroupPanel';
import { SheetTabs } from './components/SheetTabs';
import { Icon } from './components/Icon';

interface ToastOptions {
  tone?: ToastData['tone'];
  actionLabel?: string;
  onAction?: () => void;
}

/**
 * 保存导出的文件：通过 preload 桥接交给主进程弹出原生保存对话框，
 * 并写入用户选择的位置。返回 false 表示用户取消了保存。
 */
async function saveBlob(blob: Blob, filename: string, kind: 'json' | 'png'): Promise<boolean> {
  const result = await window.recipeLoom.saveExport({
    kind,
    suggestedName: filename,
    data: new Uint8Array(await blob.arrayBuffer()),
  });
  return result.saved;
}

/** WASD 平移画布：键位 → 方向。 */
const WASD_KEYS: Record<string, 'up' | 'down' | 'left' | 'right'> = {
  w: 'up',
  a: 'left',
  s: 'down',
  d: 'right',
};
/** 每秒平移的屏幕像素数（与画布缩放无关）。 */
const WASD_PAN_SPEED = 720;

export default function App() {
  const [initial] = useState(loadInitialProject);
  const [doc, setDocState] = useState<RecipeDoc>(initial.doc);
  /** 多标签页：每页保存自己的配方网与视野。 */
  const [sheets, setSheets] = useState<Sheet[]>(initial.sheets);
  const [activeSheetId, setActiveSheetId] = useState<string>(
    initial.activeSheetId || initial.sheets[0]?.id || '',
  );
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;
  const activeSheetIdRef = useRef(activeSheetId);
  activeSheetIdRef.current = activeSheetId;
  const docRef = useRef(doc);
  const [viewport, setViewportState] = useState<Viewport>(initial.viewport);
  const viewportRef = useRef(viewport);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [selectedItemKey, setSelectedItemKey] = useState<string | null>(null);
  const [selectedBuildingKey, setSelectedBuildingKey] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const selectedEdgeIdRef = useRef<string | null>(null);
  const selectedItemKeyRef = useRef<string | null>(null);
  const selectedBuildingKeyRef = useRef<string | null>(null);
  /**
   * 多选：框选 / Shift 点选得到的一组卡片。
   * `selectedIds` 存配方 id，`selectedItemKeys` 存物品 key；
   * 单选时两者为空（用上面的 selectedId / selectedItemKey 表示），
   * 多选时它们取代单选框作为 Delete 与整体拖动的操作集合。
   */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedItemKeys, setSelectedItemKeys] = useState<string[]>([]);
  const selectedIdsRef = useRef<string[]>([]);
  const selectedItemKeysRef = useRef<string[]>([]);
  const panelVisibleRef = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    initial.sidebarOpen ?? (typeof window !== 'undefined' && window.innerWidth >= 920),
  );
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;

  const [focusTitleTick, setFocusTitleTick] = useState(0);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draggingItemKey, setDraggingItemKey] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceRef = useRef(false);
  /** 当前按住的方向键（WASD），由 rAF 循环读取。 */
  const panDirectionKeyRef = useRef<('up' | 'down' | 'left' | 'right')[]>([]);
  const [addDialog, setAddDialog] = useState<{
    open: boolean;
    at: { x: number; y: number } | null;
    seedItem?: { name: string; role: 'input' | 'output' } | null;
  }>({
    open: false,
    at: null,
    seedItem: null,
  });
  const [helpOpen, setHelpOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const addDialogRef = useRef(addDialog);
  addDialogRef.current = addDialog;
  const helpOpenRef = useRef(helpOpen);
  helpOpenRef.current = helpOpen;
  const [libraryDialog, setLibraryDialog] = useState<{ kind: LibraryEntityKind } | null>(null);
  const libraryDialogRef = useRef(libraryDialog);
  libraryDialogRef.current = libraryDialog;

  const [toast, setToast] = useState<ToastData | null>(null);
  const toastSeqRef = useRef(0);
  const [saveState, setSaveState] = useState<{ status: 'saved' | 'saving' | 'error'; at: number | null }>({
    status: 'saved',
    at: initial.savedAt,
  });
  const [historyTick, setHistoryTick] = useState(0);
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);

  const undoRef = useRef<RecipeDoc[]>([]);
  const redoRef = useRef<RecipeDoc[]>([]);
  const lastCoalesceRef = useRef<{ key: string; at: number } | null>(null);
  const animationRef = useRef<number | null>(null);
  const settlingTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const selectedRecipe = selectedId ? doc.recipes.find((r) => r.id === selectedId) ?? null : null;
  const selectedEdge = selectedEdgeId ? doc.edges.find((e) => e.id === selectedEdgeId) ?? null : null;
  const selectedItem = selectedItemKey ? doc.items.find((item) => item.key === selectedItemKey) ?? null : null;
  const selectedBuilding = selectedBuildingKey
    ? (doc.buildings ?? []).find((building) => building.key === selectedBuildingKey) ?? null
    : null;
  const panelVisible = Boolean(selectedRecipe || selectedEdge || selectedItem || selectedBuilding);
  const multiCount = selectedIds.length + selectedItemKeys.length;
  const visibleRecipes = doc.recipes.filter((recipe) => isRecipeVisible(recipe, doc));
  const visibleItems = visibleItemCards(doc);
  const hiddenCount = doc.recipes.length - visibleRecipes.length;
  panelVisibleRef.current = panelVisible;
  void historyTick;

  useLayoutEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  function handleToggleTheme() {
    setTheme((previous) => (previous === 'dark' ? 'light' : 'dark'));
  }

  /* ── 选择状态（同时维护 ref，供键盘与历史使用） ─────────────── */
  function applySelection(
    nodeId: string | null,
    edgeId: string | null,
    itemKey: string | null = null,
    buildingKeyValue: string | null = null,
  ) {
    selectedIdRef.current = nodeId;
    selectedEdgeIdRef.current = edgeId;
    selectedItemKeyRef.current = itemKey;
    selectedBuildingKeyRef.current = buildingKeyValue;
    // 单选会取代框选出来的多选集合。
    selectedIdsRef.current = [];
    selectedItemKeysRef.current = [];
    setSelectedIds([]);
    setSelectedItemKeys([]);
    panelVisibleRef.current = Boolean(nodeId || edgeId || itemKey || buildingKeyValue);
    setSelectedId(nodeId);
    setSelectedEdgeId(edgeId);
    setSelectedItemKey(itemKey);
    setSelectedBuildingKey(buildingKeyValue);
  }
  /** 框选 / Shift 点选：设置多选集合，并收起单选的详情面板。 */
  function applyMultiSelection(recipeIds: string[], itemKeys: string[]) {
    selectedIdsRef.current = recipeIds;
    selectedItemKeysRef.current = itemKeys;
    setSelectedIds(recipeIds);
    setSelectedItemKeys(itemKeys);
    selectedIdRef.current = null;
    selectedEdgeIdRef.current = null;
    selectedItemKeyRef.current = null;
    selectedBuildingKeyRef.current = null;
    panelVisibleRef.current = false;
    setSelectedId(null);
    setSelectedEdgeId(null);
    setSelectedItemKey(null);
    setSelectedBuildingKey(null);
  }
  function clearMultiSelection() {
    if (selectedIdsRef.current.length === 0 && selectedItemKeysRef.current.length === 0) return;
    selectedIdsRef.current = [];
    selectedItemKeysRef.current = [];
    setSelectedIds([]);
    setSelectedItemKeys([]);
  }
  function clearSelection() {
    applySelection(null, null);
  }
  function selectNode(id: string) {
    applySelection(id, null);
  }
  function selectEdge(id: string) {
    applySelection(null, id);
  }
  function selectItem(key: string) {
    applySelection(null, null, key);
  }
  function selectBuilding(key: string) {
    applySelection(null, null, null, key);
  }
  function closePanel() {
    applySelection(null, null);
  }

  /* ── 提示 ─────────────────────────────────────────────────── */
  function showToast(message: string, options: ToastOptions = {}) {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, message, ...options });
  }
  useEffect(() => {
    if (!toast) return;
    const duration = toast.tone === 'error' ? 5200 : toast.actionLabel ? 5600 : 3000;
    const timer = window.setTimeout(() => {
      setToast((current) => (current && current.id === toast.id ? null : current));
    }, duration);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /* ── 视口 ─────────────────────────────────────────────────── */
  function cancelViewportAnimation() {
    if (animationRef.current !== null) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }
  }
  function applyViewport(next: Viewport, animate = false, duration = 300) {
    const target: Viewport = { ...next, zoom: clampZoom(next.zoom) };
    cancelViewportAnimation();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!animate || reducedMotion) {
      viewportRef.current = target;
      setViewportState(target);
      return;
    }
    const from = viewportRef.current;
    const startTime = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const current: Viewport = {
        x: from.x + (target.x - from.x) * eased,
        y: from.y + (target.y - from.y) * eased,
        zoom: from.zoom + (target.zoom - from.zoom) * eased,
      };
      viewportRef.current = current;
      setViewportState(current);
      if (t < 1) {
        animationRef.current = requestAnimationFrame(step);
      } else {
        animationRef.current = null;
        viewportRef.current = target;
        setViewportState(target);
      }
    };
    animationRef.current = requestAnimationFrame(step);
  }
  // WASD 的 rAF 循环挂在空依赖的 effect 里，用 ref 拿到最新的 applyViewport。
  const applyViewportRef = useRef(applyViewport);
  applyViewportRef.current = applyViewport;
  function fitView(animate = true, panelOverride?: boolean) {
    const bounds = boundsOfDoc(docRef.current);
    const panelOpen = panelOverride ?? panelVisibleRef.current;
    applyViewport(
      fitViewport(bounds, window.innerWidth, window.innerHeight, panelOpen, sidebarOpenRef.current),
      animate,
      320,
    );
  }
  function zoomAroundCenter(factor: number, animate = false) {
    const vp = viewportRef.current;
    const zoom = clampZoom(vp.zoom * factor);
    if (Math.abs(zoom - vp.zoom) < 0.0001) return;
    const narrow = window.innerWidth < 920;
    const sidebarWidth = sidebarOpenRef.current && !narrow ? SIDEBAR_W : 0;
    const panelWidth = panelVisibleRef.current && !narrow ? PANEL_W + 32 : 0;
    const cx = sidebarWidth + (window.innerWidth - sidebarWidth - panelWidth) / 2;
    const cy = (window.innerHeight * (narrow && panelVisibleRef.current ? 0.42 : 0.5));
    const worldX = (cx - vp.x) / vp.zoom;
    const worldY = (cy - vp.y) / vp.zoom;
    applyViewport({ x: cx - worldX * zoom, y: cy - worldY * zoom, zoom }, animate, 180);
  }
  function resetZoom() {
    zoomAroundCenter(1 / viewportRef.current.zoom, true);
  }
  function handleToggleSidebar() {
    const next = !sidebarOpenRef.current;
    sidebarOpenRef.current = next;
    setSidebarOpen(next);
    // 左侧栏是浮层，出现 / 消失都不移动画布。
  }

  /* ── 历史与文档提交 ───────────────────────────────────────── */
  function markHistoryChanged() {
    setHistoryTick((tick) => tick + 1);
  }
  function pushUndoSnapshot(snapshot: RecipeDoc) {
    undoRef.current.push(snapshot);
    if (undoRef.current.length > 100) undoRef.current.shift();
    redoRef.current = [];
    lastCoalesceRef.current = null;
    markHistoryChanged();
  }
  function commitDoc(next: RecipeDoc | ((prev: RecipeDoc) => RecipeDoc), options: { historyKey?: string } = {}): RecipeDoc {
    const prev = docRef.current;
    const rawValue = typeof next === 'function' ? (next as (prev: RecipeDoc) => RecipeDoc)(prev) : next;
    if (rawValue === prev) return prev;
    // 原料 / 产物变化后，物品卡片与物料连线总是自动保持同步。
    const value = syncGraph(rawValue);
    const key = options.historyKey;
    const now = Date.now();
    const coalesced =
      !!key &&
      lastCoalesceRef.current !== null &&
      lastCoalesceRef.current.key === key &&
      now - lastCoalesceRef.current.at < 900;
    if (!coalesced) {
      undoRef.current.push(prev);
      if (undoRef.current.length > 100) undoRef.current.shift();
      redoRef.current = [];
    }
    lastCoalesceRef.current = key ? { key, at: now } : null;
    docRef.current = value;
    setDocState(value);
    markHistoryChanged();
    return value;
  }
  function setDocTransient(next: RecipeDoc) {
    docRef.current = next;
    setDocState(next);
  }
  function validateSelectionForDoc(targetDoc: RecipeDoc) {
    if (selectedIdRef.current) {
      const selectedRecipe = targetDoc.recipes.find((r) => r.id === selectedIdRef.current);
      if (!selectedRecipe || !isRecipeVisible(selectedRecipe, targetDoc)) {
        selectedIdRef.current = null;
        setSelectedId(null);
      }
    }
    if (selectedEdgeIdRef.current) {
      const selectedEdge = targetDoc.edges.find((e) => e.id === selectedEdgeIdRef.current);
      if (!selectedEdge || !edgeVisible(selectedEdge, targetDoc)) {
        selectedEdgeIdRef.current = null;
        setSelectedEdgeId(null);
      }
    }
    if (selectedItemKeyRef.current) {
      const selectedItem = targetDoc.items.find((item) => item.key === selectedItemKeyRef.current);
      if (!selectedItem || !isItemCardVisible(targetDoc, selectedItem)) {
        selectedItemKeyRef.current = null;
        setSelectedItemKey(null);
      }
    }
    if (selectedBuildingKeyRef.current) {
      const selectedBuilding = (targetDoc.buildings ?? []).find(
        (building) => building.key === selectedBuildingKeyRef.current,
      );
      if (!selectedBuilding || selectedBuilding.hidden) {
        selectedBuildingKeyRef.current = null;
        setSelectedBuildingKey(null);
      }
    }
    panelVisibleRef.current = Boolean(
      selectedIdRef.current ||
        selectedEdgeIdRef.current ||
        selectedItemKeyRef.current ||
        selectedBuildingKeyRef.current,
    );
  }
  function undo() {
    const previous = undoRef.current.pop();
    if (!previous) return;
    redoRef.current.push(docRef.current);
    docRef.current = previous;
    setDocState(previous);
    lastCoalesceRef.current = null;
    setSettling(false);
    validateSelectionForDoc(previous);
    markHistoryChanged();
    showToast('已撤销');
  }
  function redo() {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(docRef.current);
    docRef.current = next;
    setDocState(next);
    lastCoalesceRef.current = null;
    setSettling(false);
    validateSelectionForDoc(next);
    markHistoryChanged();
    showToast('已重做');
  }
  const undoFnRef = useRef(undo);
  undoFnRef.current = undo;
  const redoFnRef = useRef(redo);
  redoFnRef.current = redo;
  const undoLatest = () => undoFnRef.current();

  /**
   * 把所有页共用的一份 doc 里的「当前页状态」抽出来，
   * 写回当前页快照，返回完整页列表。
   * 每页只持有：配方 / 物品位置、这一页显示的配方、视野。
   */
  function captureSheetState(sheet: Sheet): Sheet {
    const current = docRef.current;
    const recipePositions: Record<string, { x: number; y: number }> = {};
    const visibleRecipes: string[] = [];
    for (const recipe of current.recipes) {
      recipePositions[recipe.id] = { x: recipe.x, y: recipe.y };
      if (!recipe.hidden) visibleRecipes.push(recipe.id);
    }
    const itemPositions: Record<string, { x: number; y: number }> = {};
    for (const item of current.items) itemPositions[item.key] = { x: item.x, y: item.y };
    return {
      ...sheet,
      recipePositions,
      itemPositions,
      visibleRecipes,
      viewport: viewportRef.current,
    };
  }

  /**
   * 新配方要出现在所有页（各页共用同一套配方数据），
   * 但位置只记进当前页，其它页按它创建时的位置显示。
   */
  function addRecipeToAllSheets(recipeId: string) {
    const next = sheetsRef.current.map((sheet) => ({
      ...sheet,
      visibleRecipes: sheet.visibleRecipes.includes(recipeId)
        ? sheet.visibleRecipes
        : [...sheet.visibleRecipes, recipeId],
    }));
    sheetsRef.current = next;
    setSheets(next);
  }

  /** 当前页的完整快照列表（把正在编辑的页也一起固化）。 */
  function sheetsWithActive(): Sheet[] {
    const id = activeSheetIdRef.current;
    return sheetsRef.current.map((sheet) =>
      sheet.id === id ? captureSheetState(sheet) : sheet,
    );
  }

  /**
   * 把某一页的位置 / 显隐关系套到共用的 doc 上。
   * 没有记录位置的卡片（例如在别的页新建的）保持它当前的位置。
   */
  function applySheetToDoc(baseDoc: RecipeDoc, sheet: Sheet): RecipeDoc {
    const visible = new Set(sheet.visibleRecipes);
    return {
      ...baseDoc,
      recipes: baseDoc.recipes.map((recipe) => {
        const position = sheet.recipePositions[recipe.id];
        return {
          ...recipe,
          ...(position ? { x: position.x, y: position.y } : {}),
          hidden: !visible.has(recipe.id),
        };
      }),
      items: baseDoc.items.map((item) => {
        const position = sheet.itemPositions[item.key];
        return position ? { ...item, x: position.x, y: position.y } : item;
      }),
    };
  }

  /* ── 多标签页 ─────────────────────────────────────────────── */
  function switchSheet(sheetId: string) {
    if (sheetId === activeSheetIdRef.current) return;
    const target = sheetsRef.current.find((sheet) => sheet.id === sheetId);
    if (!target) return;
    // 先把当前页的位置与显隐固化，再把目标页的状态套到共用文档上。
    const updated = sheetsWithActive();
    sheetsRef.current = updated;
    setSheets(updated);
    activeSheetIdRef.current = sheetId;
    setActiveSheetId(sheetId);

    const nextDoc = applySheetToDoc(docRef.current, target);
    docRef.current = nextDoc;
    setDocState(nextDoc);
    viewportRef.current = target.viewport;
    setViewportState(target.viewport);
    // 切换页后清空选择与历史，避免跨页操作。
    undoRef.current = [];
    redoRef.current = [];
    lastCoalesceRef.current = null;
    setDraggingId(null);
    setDraggingItemKey(null);
    setSettling(false);
    applySelection(null, null);
    markHistoryChanged();
  }

  function addSheet() {
    const updated = sheetsWithActive();
    const fresh: Sheet = {
      id: `s_${Math.random().toString(36).slice(2, 10)}`,
      name: `配方页 ${updated.length + 1}`,
      // 新页从空位置开始：在它上面整理不会影响其它页。
      recipePositions: {},
      itemPositions: {},
      // 新页显示全部配方（共用同一套数据）。
      visibleRecipes: docRef.current.recipes.map((recipe) => recipe.id),
      viewport: {
        x: Math.round(window.innerWidth / 2),
        y: Math.round(window.innerHeight / 2),
        zoom: 1,
      },
    };
    const next = [...updated, fresh];
    sheetsRef.current = next;
    setSheets(next);
    activeSheetIdRef.current = fresh.id;
    setActiveSheetId(fresh.id);
    // 共用同一套配方 / 物品 / 建筑，只是位置与显隐换成这一页的。
    const nextDoc = applySheetToDoc(docRef.current, fresh);
    docRef.current = nextDoc;
    setDocState(nextDoc);
    viewportRef.current = fresh.viewport;
    setViewportState(fresh.viewport);
    undoRef.current = [];
    redoRef.current = [];
    lastCoalesceRef.current = null;
    applySelection(null, null);
    markHistoryChanged();
  }

  function removeSheet(sheetId: string) {
    const current = sheetsRef.current;
    if (current.length <= 1) {
      showToast('至少保留一个标签页', { tone: 'info' });
      return;
    }
    const updated = sheetsWithActive().filter((sheet) => sheet.id !== sheetId);
    sheetsRef.current = updated;
    setSheets(updated);
    if (sheetId === activeSheetIdRef.current) {
      // 关掉当前页：落到剩下最后一页，并把它的位置 / 显隐套回来。
      const fallback = updated[updated.length - 1];
      activeSheetIdRef.current = fallback.id;
      setActiveSheetId(fallback.id);
      const nextDoc = applySheetToDoc(docRef.current, fallback);
      docRef.current = nextDoc;
      setDocState(nextDoc);
      viewportRef.current = fallback.viewport;
      setViewportState(fallback.viewport);
      undoRef.current = [];
      redoRef.current = [];
      lastCoalesceRef.current = null;
      applySelection(null, null);
      markHistoryChanged();
    }
  }

  function renameSheet(sheetId: string, name: string) {
    const next = sheetsRef.current.map((sheet) =>
      sheet.id === sheetId ? { ...sheet, name: name.trim().slice(0, 40) || '未命名页' } : sheet,
    );
    sheetsRef.current = next;
    setSheets(next);
  }

  /* ── 自动保存 ─────────────────────────────────────────────── */
  useEffect(() => {
    setSaveState((prev) => (prev.status === 'saving' ? prev : { ...prev, status: 'saving' }));
    const timer = window.setTimeout(() => {
      try {
        saveProject(doc, viewport, sidebarOpen, sheetsWithActive(), activeSheetIdRef.current);
        setSaveState({ status: 'saved', at: Date.now() });
      } catch (error) {
        console.warn('[recipe-loom] 自动保存失败', error);
        setSaveState((prev) => ({ ...prev, status: 'error' }));
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [doc, viewport, sidebarOpen, sheets, activeSheetId]);

  function saveNow() {
    try {
      saveProject(
        docRef.current,
        viewportRef.current,
        sidebarOpenRef.current,
        sheetsWithActive(),
        activeSheetIdRef.current,
      );
      setSaveState({ status: 'saved', at: Date.now() });
      showToast('已保存到本机', { tone: 'success' });
    } catch (error) {
      console.warn('[recipe-loom] 手动保存失败', error);
      setSaveState((prev) => ({ ...prev, status: 'error' }));
      showToast('保存失败：本地存储当前不可用', { tone: 'error' });
    }
  }

  /**
   * 页面卸载 / 窗口关闭前同步写入一次，避免 320ms 防抖窗口内的最后改动丢失。
   */
  useEffect(() => {
    const flushSave = () => {
      try {
        saveProject(
          docRef.current,
          viewportRef.current,
          sidebarOpenRef.current,
          sheetsWithActive(),
          activeSheetIdRef.current,
        );
      } catch (error) {
        console.warn('[recipe-loom] 关闭前保存失败', error);
      }
    };
    window.addEventListener('pagehide', flushSave);
    return () => window.removeEventListener('pagehide', flushSave);
  }, []);

  /* ── 首次加载：让示例或存档完整可见 ───────────────────────── */
  useLayoutEffect(() => {
    if (!initial.fromStorage) {
      const bounds = boundsOfDoc(docRef.current);
      const fitted = fitViewport(
        bounds,
        window.innerWidth,
        window.innerHeight,
        false,
        sidebarOpenRef.current,
      );
      if (window.innerWidth < 920 && bounds && fitted.zoom < 0.58) {
        // 手机竖屏上「适应全部」会把节点缩得太小；先给一个可读的局部视野，配方栏负责快速定位。
        const zoom = 0.58;
        const centerX = (bounds.minX + bounds.maxX) / 2;
        const centerY = (bounds.minY + bounds.maxY) / 2;
        const readable: Viewport = {
          zoom,
          x: Math.round(window.innerWidth / 2 - centerX * zoom),
          y: Math.round(138 + (window.innerHeight - 138 - 112) / 2 - centerY * zoom),
        };
        viewportRef.current = readable;
        setViewportState(readable);
      } else {
        viewportRef.current = fitted;
        setViewportState(fitted);
      }
    }
    return () => {
      if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
      if (settlingTimerRef.current !== null) window.clearTimeout(settlingTimerRef.current);
    };
    // 仅在首次挂载时执行。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── 节点与画布交互 ───────────────────────────────────────── */
  function openAddDialog(
    at: { x: number; y: number } | null = null,
    seedItem: { name: string; role: 'input' | 'output' } | null = null,
  ) {
    setAddDialog({ open: true, at, seedItem });
  }
  /** 从物品详情一键新建配方：把该物品预填为原料或产物，并放在它旁边。 */
  function handleNewRecipeWithItem(itemKey: string, role: 'input' | 'output') {
    const item = docRef.current.items.find((entry) => entry.key === itemKey);
    if (!item) return;
    openAddDialog({ x: item.x + ITEM_CARD_W + CARD_W / 2 + 64, y: item.y + ITEM_CARD_H / 2 }, {
      name: item.name || item.key,
      role,
    });
  }
  function handleAddAt(world: { x: number; y: number }) {
    openAddDialog(world);
  }
  function handleSelectRecipe(id: string) {
    let recipe = docRef.current.recipes.find((r) => r.id === id);
    if (!recipe) return;
    const buildingHidden = isBuildingHidden(docRef.current, recipe.building);
    if (recipe.hidden || buildingHidden) {
      const selectedBuildingKeyToShow = buildingKey(recipe.building);
      commitDoc((prev) => ({
        ...prev,
        recipes: prev.recipes.map((r) => (r.id === id ? { ...r, hidden: false } : r)),
        buildings: prev.buildings.map((building) =>
          building.key === selectedBuildingKeyToShow ? { ...building, hidden: false } : building,
        ),
      }));
      recipe = { ...recipe, hidden: false };
    }
    selectNode(id);
    const narrow = window.innerWidth < 920;
    const keepSidebar = sidebarOpenRef.current && !narrow;
    const target = centerOnNode(
      recipe,
      viewportRef.current,
      window.innerWidth,
      window.innerHeight,
      true,
      keepSidebar,
    );
    applyViewport(target, true, 320);
    if (narrow && sidebarOpenRef.current) {
      sidebarOpenRef.current = false;
      setSidebarOpen(false);
    }
  }
  function handleNodeDoubleClick(id: string) {
    selectNode(id);
    setFocusTitleTick((tick) => tick + 1);
  }

  function handleSelectItem(key: string) {
    const item = docRef.current.items.find((entry) => entry.key === key);
    if (!item) return;
    if (!isItemCardVisible(docRef.current, item)) {
      // 隐藏物品或被隐藏配方带走的物品：点击列表时先恢复可见（必要时同时显示它的第一个使用配方）。
      const revealRecipe =
        item.manual || itemHasVisibleUsage(docRef.current, key)
          ? null
          : docRef.current.recipes.find((recipe) => recipeUsesItem(recipe, key)) ?? null;
      if (item.hidden === true || revealRecipe) {
        const revealBuildingKey = revealRecipe ? buildingKey(revealRecipe.building) : null;
        commitDoc((prev) => ({
          ...prev,
          items: prev.items.map((entry) =>
            entry.key === key ? { ...entry, hidden: false } : entry,
          ),
          recipes: revealRecipe
            ? prev.recipes.map((recipe) =>
                recipe.id === revealRecipe.id ? { ...recipe, hidden: false } : recipe,
              )
            : prev.recipes,
          buildings: revealBuildingKey
            ? prev.buildings.map((building) =>
                building.key === revealBuildingKey ? { ...building, hidden: false } : building,
              )
            : prev.buildings,
        }));
      }
    }
    const visibleItem = docRef.current.items.find((entry) => entry.key === key);
    if (!visibleItem || !isItemCardVisible(docRef.current, visibleItem)) {
      showToast('这个物品当前随相关配方隐藏，请先在配方页签显示相关配方', { tone: 'info' });
      return;
    }
    selectItem(key);
    const narrow = window.innerWidth < 920;
    const keepSidebar = sidebarOpenRef.current && !narrow;
    applyViewport(
      centerOnItem(
        visibleItem,
        viewportRef.current,
        window.innerWidth,
        window.innerHeight,
        true,
        keepSidebar,
      ),
      true,
      320,
    );
    if (narrow && sidebarOpenRef.current) {
      sidebarOpenRef.current = false;
      setSidebarOpen(false);
    }
  }

  function handleSelectBuilding(key: string) {
    const building = (docRef.current.buildings ?? []).find((entry) => entry.key === key);
    if (!building) return;
    if (building.hidden === true) {
      commitDoc((prev) => ({
        ...prev,
        buildings: prev.buildings.map((entry) =>
          entry.key === key ? { ...entry, hidden: false } : entry,
        ),
      }));
    }
    selectBuilding(key);
    const narrow = window.innerWidth < 920;
    const keepSidebar = sidebarOpenRef.current && !narrow;
    const firstVisibleRecipe = docRef.current.recipes.find(
      (recipe) => buildingKey(recipe.building) === key && isRecipeVisible(recipe, docRef.current),
    );
    if (firstVisibleRecipe) {
      applyViewport(
        centerOnNode(
          firstVisibleRecipe,
          viewportRef.current,
          window.innerWidth,
          window.innerHeight,
          true,
          keepSidebar,
        ),
        true,
        320,
      );
    }
    if (narrow && sidebarOpenRef.current) {
      sidebarOpenRef.current = false;
      setSidebarOpen(false);
    }
  }

  function handleNodePointerDown(event: ReactPointerEvent<HTMLDivElement>, recipe: Recipe) {
    if (spaceRef.current || event.button !== 0) return;
    event.stopPropagation();
    // Shift 点选：把卡片加入 / 移出多选集合。
    if (event.shiftKey) {
      const current = selectedIdsRef.current;
      const next = current.includes(recipe.id)
        ? current.filter((id) => id !== recipe.id)
        : [...current, recipe.id];
      applyMultiSelection(next, selectedItemKeysRef.current);
      return;
    }
    // 点击已在多选集合里的卡片：保留集合，整体拖动。
    const inMulti = selectedIdsRef.current.includes(recipe.id);
    if (!(inMulti && selectedIdsRef.current.length > 0)) {
      selectNode(recipe.id);
    }
    setSettling(false);
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = recipe;
    const zoom = viewportRef.current.zoom;
    const before = docRef.current;
    // 整体拖动时，移动的是按下这一刻被选中的卡片，外加它们所在分组的全部同伴。
    const recipeIds = new Set([recipe.id, ...selectedIdsRef.current]);
    for (const id of [...recipeIds]) {
      for (const sibling of groupSiblings(docRef.current, 'recipe', id)) recipeIds.add(sibling);
    }
    const itemKeys = new Set(selectedItemKeysRef.current);
    for (const id of [...recipeIds]) {
      for (const sibling of groupSiblings(docRef.current, 'recipe', id)) recipeIds.add(sibling);
    }
    // 分组同时含配方与物品时，拖动配料也要带上物品成员。
    const groupItemKeys = new Set<string>();
    for (const id of recipeIds) {
      for (const group of groupsOf(docRef.current, 'recipe', id)) {
        for (const key of groupMembers(group, 'item')) groupItemKeys.add(key);
      }
    }
    for (const key of groupItemKeys) itemKeys.add(key);
    const dragRecipes = new Map(
      docRef.current.recipes
        .filter((r) => recipeIds.has(r.id))
        .map((r) => [r.id, { x: r.x, y: r.y }] as const),
    );
    const dragItems = new Map(
      docRef.current.items
        .filter((item) => itemKeys.has(item.key))
        .map((item) => [item.key, { x: item.x, y: item.y }] as const),
    );
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true;
        setDraggingId(recipe.id);
      }
      if (!moved) return;
      const shift = (value: number) => Math.round(value * 10) / 10;
      const next: RecipeDoc = {
        ...docRef.current,
        recipes: docRef.current.recipes.map((r) => {
          const origin2 = dragRecipes.get(r.id);
          if (!origin2) return r;
          if (r.id === recipe.id) {
            return { ...r, x: shift(origin.x + dx), y: shift(origin.y + dy) };
          }
          return { ...r, x: shift(origin2.x + dx), y: shift(origin2.y + dy) };
        }),
        items: docRef.current.items.map((item) => {
          const item2 = dragItems.get(item.key);
          if (!item2) return item;
          return { ...item, x: shift(item2.x + dx), y: shift(item2.y + dy) };
        }),
      };
      setDocTransient(next);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onFinish);
      window.removeEventListener('pointercancel', onFinish);
    };
    const onFinish = () => {
      cleanup();
      setDraggingId(null);
      if (moved) pushUndoSnapshot(before);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onFinish);
    window.addEventListener('pointercancel', onFinish);
  }
  /**
   * 拖动连线的自由出入点：吸附到对应卡片四条边里最近的一条边上。
   * 移动过程中只更新临时文档，松手后才记入撤销历史。
   */
  function handleEdgeAnchorPointerDown(
    event: ReactPointerEvent<HTMLButtonElement>,
    edgeId: string,
    end: 'source' | 'target',
  ) {
    if (event.button !== 0 || spaceRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    const edge = docRef.current.edges.find((e) => e.id === edgeId);
    if (!edge) return;
    const nodeId = end === 'source' ? edge.sourceNodeId : edge.targetNodeId;
    const before = docRef.current;
    const startX = event.clientX;
    const startY = event.clientY;
    setSettling(false);
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 2) return;
      moved = true;
      const vp = viewportRef.current;
      const worldPoint = { x: (ev.clientX - vp.x) / vp.zoom, y: (ev.clientY - vp.y) / vp.zoom };
      const currentDoc = docRef.current;
      const box = getNodeBox(currentDoc, nodeId);
      if (!box) return;
      const anchor = nearestAnchorOnBox(box, worldPoint);
      const anchorKey = end === 'source' ? 'sourceAnchor' : 'targetAnchor';
      setDocTransient({
        ...currentDoc,
        edges: currentDoc.edges.map((item) =>
          item.id === edgeId ? { ...item, [anchorKey]: anchor } : item,
        ),
      });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onFinish);
      window.removeEventListener('pointercancel', onFinish);
    };
    const onFinish = () => {
      cleanup();
      if (moved) pushUndoSnapshot(before);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onFinish);
    window.addEventListener('pointercancel', onFinish);
  }

  /** 拖动物品卡片：只改变卡片的位置，连线端点相对卡片的关系保持不变。 */
  function handleItemPointerDown(event: ReactPointerEvent<HTMLDivElement>, itemKey: string) {
    if (spaceRef.current || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const before = docRef.current;
    const origin = before.items.find((item) => item.key === itemKey);
    if (!origin) return;
    if (event.shiftKey) {
      const current = selectedItemKeysRef.current;
      const next = current.includes(itemKey)
        ? current.filter((key) => key !== itemKey)
        : [...current, itemKey];
      applyMultiSelection(selectedIdsRef.current, next);
      return;
    }
    const inMulti = selectedItemKeysRef.current.includes(itemKey);
    if (!(inMulti && selectedItemKeysRef.current.length > 0)) {
      selectItem(itemKey);
    }
    setSettling(false);
    const startX = event.clientX;
    const startY = event.clientY;
    const zoom = viewportRef.current.zoom;
    // 拖动物品同样带上分组同伴（物品与配方）。
    const itemKeys = new Set([itemKey, ...selectedItemKeysRef.current]);
    const recipeIds = new Set(selectedIdsRef.current);
    for (const key of [...itemKeys]) {
      for (const sibling of groupSiblings(before, 'item', key)) itemKeys.add(sibling);
    }
    for (const key of itemKeys) {
      for (const group of groupsOf(before, 'item', key)) {
        for (const id of groupMembers(group, 'recipe')) recipeIds.add(id);
      }
    }
    const dragRecipes = new Map(
      before.recipes
        .filter((recipe) => recipeIds.has(recipe.id))
        .map((recipe) => [recipe.id, { x: recipe.x, y: recipe.y }] as const),
    );
    const dragItems = new Map(
      before.items
        .filter((item) => itemKeys.has(item.key))
        .map((item) => [item.key, { x: item.x, y: item.y }] as const),
    );
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      setDraggingItemKey(itemKey);
      const shift = (value: number) => Math.round(value * 10) / 10;
      setDocTransient({
        ...docRef.current,
        recipes: docRef.current.recipes.map((recipe) => {
          const entry = dragRecipes.get(recipe.id);
          if (!entry) return recipe;
          return { ...recipe, x: shift(entry.x + dx), y: shift(entry.y + dy) };
        }),
        items: docRef.current.items.map((item) => {
          const entry = dragItems.get(item.key);
          if (!entry) return item;
          if (item.key === itemKey) {
            return { ...item, x: shift(origin.x + dx), y: shift(origin.y + dy) };
          }
          return { ...item, x: shift(entry.x + dx), y: shift(entry.y + dy) };
        }),
      });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onFinish);
      window.removeEventListener('pointercancel', onFinish);
    };
    const onFinish = () => {
      cleanup();
      setDraggingItemKey(null);
      if (moved) pushUndoSnapshot(before);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onFinish);
    window.addEventListener('pointercancel', onFinish);
  }

  /* ── 添加配方 ─────────────────────────────────────────────── */
  function handleCreateRecipe(input: NewRecipeInput) {
    const current = docRef.current;
    const base: Recipe = {
      id: uid('r'),
      title: input.title,
      building: input.building,
      duration: input.duration,
      note: input.note,
      inputs: input.inputs.map((stack) => ({ id: uid('i'), ...stack })),
      outputs: input.outputs.map((stack) => ({ id: uid('o'), ...stack })),
      x: 0,
      y: 0,
    };
    const height = cardHeight(base);
    let desired: { x: number; y: number };
    if (addDialog.at) {
      desired = { x: addDialog.at.x - CARD_W / 2, y: addDialog.at.y - height / 2 };
    } else {
      const center = viewportCenterWorld(
        viewportRef.current,
        window.innerWidth,
        window.innerHeight,
        true,
        sidebarOpenRef.current,
      );
      desired = { x: center.x - CARD_W / 2, y: center.y - height / 2 };
    }
    const position = findFreePosition(current, desired, { w: CARD_W, h: height });
    const placed: Recipe = { ...base, ...position };
    commitDoc({ ...current, recipes: [...current.recipes, placed] });
    addRecipeToAllSheets(placed.id);
    setAddDialog({ open: false, at: null, seedItem: null });
    setSettling(false);
    selectNode(placed.id);
    showToast(`已添加「${placed.title}」· 已生成物品卡片并自动连线`, {
      tone: 'success',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }

  /* ── 编辑配方 ─────────────────────────────────────────────── */
  function handleFieldChange(recipeId: string, field: RecipeField, value: string | number) {
    commitDoc(
      (prev) => ({
        ...prev,
        recipes: prev.recipes.map((recipe) =>
          recipe.id === recipeId ? { ...recipe, [field]: value } : recipe,
        ),
      }),
      { historyKey: `${field}:${recipeId}` },
    );
  }
  function handleStackFieldChange(
    recipeId: string,
    kind: StackKind,
    stackId: string,
    field: 'item' | 'amount',
    value: string | number,
  ) {
    const listKey = kind === 'input' ? 'inputs' : 'outputs';
    commitDoc(
      (prev) => ({
        ...prev,
        recipes: prev.recipes.map((recipe) =>
          recipe.id === recipeId
            ? {
                ...recipe,
                [listKey]: recipe[listKey].map((stack) =>
                  stack.id === stackId ? { ...stack, [field]: value } : stack,
                ),
              }
            : recipe,
        ),
      }),
      { historyKey: `${listKey}:${stackId}:${field}` },
    );
  }
  function handleAddStack(recipeId: string, kind: StackKind) {
    const listKey = kind === 'input' ? 'inputs' : 'outputs';
    const newId = uid(kind === 'input' ? 'i' : 'o');
    commitDoc((prev) => ({
      ...prev,
      recipes: prev.recipes.map((recipe) =>
        recipe.id === recipeId
          ? { ...recipe, [listKey]: [...recipe[listKey], { id: newId, item: '', amount: 1 }] }
          : recipe,
      ),
    }));
    window.setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>(
        `.stack-edit-row[data-stack-id="${newId}"] .stack-item-input`,
      );
      input?.focus();
    }, 60);
  }
  function handleRemoveStack(recipeId: string, kind: StackKind, stackId: string) {
    const listKey = kind === 'input' ? 'inputs' : 'outputs';
    commitDoc({
      ...docRef.current,
      recipes: docRef.current.recipes.map((recipe) =>
        recipe.id === recipeId
          ? { ...recipe, [listKey]: recipe[listKey].filter((stack) => stack.id !== stackId) }
          : recipe,
      ),
    });
    if (selectedEdgeIdRef.current && !docRef.current.edges.some((e) => e.id === selectedEdgeIdRef.current)) {
      selectedEdgeIdRef.current = null;
      setSelectedEdgeId(null);
    }
  }
  function handleDeleteRecipe(recipeId: string) {
    const recipe = docRef.current.recipes.find((r) => r.id === recipeId);
    if (!recipe) return;
    commitDoc({
      ...docRef.current,
      recipes: docRef.current.recipes.filter((r) => r.id !== recipeId),
    });
    clearSelection();
    showToast(`已删除配方「${recipe.title.trim() || '未命名配方'}」`, {
      tone: 'info',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }
  function handleDuplicateRecipe(recipeId: string) {
    const source = docRef.current.recipes.find((r) => r.id === recipeId);
    if (!source) return;
    const copy: Recipe = {
      ...source,
      id: uid('r'),
      title: `${source.title.trim() || '未命名配方'} 副本`,
      inputs: source.inputs.map((stack) => ({ ...stack, id: uid('i') })),
      outputs: source.outputs.map((stack) => ({ ...stack, id: uid('o') })),
    };
    const position = findFreePosition(
      docRef.current,
      { x: source.x + CARD_W + 36, y: source.y + 24 },
      { w: CARD_W, h: cardHeight(copy) },
    );
    copy.x = position.x;
    copy.y = position.y;
    commitDoc({ ...docRef.current, recipes: [...docRef.current.recipes, copy] });
    addRecipeToAllSheets(copy.id);
    selectNode(copy.id);
    showToast(`已复制为「${copy.title}」`, { tone: 'success', actionLabel: '撤销', onAction: undoLatest });
  }
  function handleToggleHidden(recipeId: string) {
    const recipe = docRef.current.recipes.find((r) => r.id === recipeId);
    if (!recipe) return;
    const title = recipe.title.trim() || '未命名配方';
    const willHide = !recipe.hidden;
    commitDoc((prev) => ({
      ...prev,
      recipes: prev.recipes.map((r) => (r.id === recipeId ? { ...r, hidden: willHide } : r)),
    }));
    validateSelectionForDoc(docRef.current);
    if (willHide) {
      showToast(`已隐藏「${title}」· 数据仍保留在左侧列表`, {
        tone: 'info',
        actionLabel: '撤销',
        onAction: undoLatest,
      });
    } else {
      showToast(`已显示「${title}」`, { tone: 'success', actionLabel: '撤销', onAction: undoLatest });
    }
  }
  function handleShowAll() {
    const current = docRef.current;
    const hiddenRecipes = current.recipes.filter((recipe) => !isRecipeVisible(recipe, current));
    const hiddenBuildings = (current.buildings ?? []).filter((building) => building.hidden);
    if (hiddenRecipes.length === 0 && hiddenBuildings.length === 0) return;
    commitDoc((prev) => ({
      ...prev,
      recipes: prev.recipes.map((r) => (r.hidden ? { ...r, hidden: false } : r)),
      buildings: prev.buildings.map((building) =>
        building.hidden ? { ...building, hidden: false } : building,
      ),
    }));
    validateSelectionForDoc(docRef.current);
    showToast(`已显示全部 ${hiddenRecipes.length} 个配方`, {
      tone: 'success',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }
  /* ── 分组 ─────────────────────────────────────────────────── */
  /** 把当前多选（或单选）的卡片收进一个新分组。 */
  function handleCreateGroup() {
    const recipeIds = selectedIdsRef.current.length
      ? [...selectedIdsRef.current]
      : selectedIdRef.current
        ? [selectedIdRef.current]
        : [];
    const itemKeys = selectedItemKeysRef.current.length
      ? [...selectedItemKeysRef.current]
      : selectedItemKeyRef.current
        ? [selectedItemKeyRef.current]
        : [];
    if (recipeIds.length + itemKeys.length < 2) {
      showToast('先框选或 Shift 点选至少两张卡片，再创建分组', { tone: 'info' });
      return;
    }
    const current = docRef.current;
    const count = recipeIds.length + itemKeys.length;
    const group = makeGroup(`分组 ${(current.groups?.length ?? 0) + 1}`, { recipes: recipeIds, items: itemKeys });
    commitDoc({ ...current, groups: [...(current.groups ?? []), group] });
    clearMultiSelection();
    showToast(`已把 ${count} 张卡片收进「${group.name}」`, {
      tone: 'success',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }

  function handleRenameGroup(groupId: string, name: string) {
    commitDoc(
      (prev) => ({
        ...prev,
        groups: (prev.groups ?? []).map((group) =>
          group.id === groupId ? { ...group, name: name.trim().slice(0, 60) || '未命名分组' } : group,
        ),
      }),
      { historyKey: `group-name:${groupId}` },
    );
  }

  function handleDeleteGroup(groupId: string) {
    const group = (docRef.current.groups ?? []).find((entry) => entry.id === groupId);
    if (!group) return;
    commitDoc((prev) => ({
      ...prev,
      groups: (prev.groups ?? []).filter((entry) => entry.id !== groupId),
    }));
    showToast(`已解散分组「${group.name}」· 卡片本身保留`, {
      tone: 'info',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }

  /** 分组显隐：组内的配方 / 物品 / 建筑一起隐藏或显示。 */
  function handleToggleGroupHidden(groupId: string) {
    const group = (docRef.current.groups ?? []).find((entry) => entry.id === groupId);
    if (!group) return;
    const willHide = group.hidden !== true;
    // 成员的 hidden 也一并设置：这样解散分组后隐藏状态仍然保留。
    const recipeIdSet = new Set(groupMembers(group, 'recipe'));
    const itemKeySet = new Set(groupMembers(group, 'item'));
    const buildingKeySet = new Set(groupMembers(group, 'building'));
    commitDoc((prev) => ({
      ...prev,
      recipes: prev.recipes.map((recipe) =>
        recipeIdSet.has(recipe.id) ? { ...recipe, hidden: willHide } : recipe,
      ),
      items: prev.items.map((item) =>
        itemKeySet.has(item.key) ? { ...item, hidden: willHide } : item,
      ),
      buildings: prev.buildings.map((building) =>
        buildingKeySet.has(building.key) ? { ...building, hidden: willHide } : building,
      ),
      groups: (prev.groups ?? []).map((entry) =>
        entry.id === groupId ? { ...entry, hidden: willHide } : entry,
      ),
    }));
    validateSelectionForDoc(docRef.current);
    showToast(`${willHide ? '已隐藏' : '已显示'}分组「${group.name}」`, {
      tone: willHide ? 'info' : 'success',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }

  /** 从分组里移除一个成员（不删除卡片本身）。 */
  function handleRemoveFromGroup(groupId: string, kind: 'recipe' | 'item' | 'building', id: string) {
    commitDoc((prev) => {
      const groups = (prev.groups ?? [])
        .map((group) => {
          if (group.id !== groupId) return group;
          if (kind === 'recipe') return { ...group, recipes: (group.recipes ?? []).filter((key) => key !== id) };
          if (kind === 'item') return { ...group, items: (group.items ?? []).filter((key) => key !== id) };
          return { ...group, buildings: (group.buildings ?? []).filter((key) => key !== id) };
        })
        .filter((group) => (group.recipes?.length ?? 0) + (group.items?.length ?? 0) + (group.buildings?.length ?? 0) > 0);
      return { ...prev, groups };
    });
  }

  function deleteSelection() {
    if (selectedIdRef.current) {
      handleDeleteRecipe(selectedIdRef.current);
      return;
    }
    const recipeIds = selectedIdsRef.current;
    const itemKeys = selectedItemKeysRef.current;
    if (recipeIds.length === 0 && itemKeys.length === 0) return;
    const current = docRef.current;
    const recipeIdSet = new Set(recipeIds);
    // 判定的基准是「删除这些配方之后」还剩下的配方：
    // 同批删除的配方仍然引用着的物品，会随配方一起消失，不算被占用。
    const remainingRecipes = current.recipes.filter((recipe) => !recipeIdSet.has(recipe.id));
    const usedItems = itemKeys.filter((key) =>
      remainingRecipes.some((recipe) => recipeUsesItem(recipe, key)),
    );
    const deletableItems = itemKeys.filter((key) => !usedItems.includes(key));
    const itemKeySet = new Set(deletableItems);
    if (recipeIds.length === 0 && itemKeySet.size === 0) {
      showToast(
        `选中的 ${usedItems.length} 个物品仍被配方使用，请先修改配方里的原料 / 产物，或只隐藏它们`,
        { tone: 'error' },
      );
      return;
    }
    commitDoc({
      ...current,
      recipes: remainingRecipes,
      items: current.items.filter((item) => !itemKeySet.has(item.key)),
    });
    clearMultiSelection();
    validateSelectionForDoc(docRef.current);
    const parts: string[] = [];
    if (recipeIds.length > 0) parts.push(`${recipeIds.length} 个配方`);
    if (itemKeySet.size > 0) parts.push(`${itemKeySet.size} 个物品`);
    const skipped =
      usedItems.length > 0 ? `，另有 ${usedItems.length} 个仍在使用的物品已跳过` : '';
    showToast(`已删除 ${parts.join('、')}${skipped}`, {
      tone: 'info',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }
  /**
   * 修改物品 / 建筑的自定义配色与图标。
   * 传 undefined 的字段表示恢复自动推导（清掉该字段）。
   */
  function handleItemStyleChange(itemKey: string, style: { color?: string; icon?: string }) {
    commitDoc((prev) => ({
      ...prev,
      items: prev.items.map((item) => {
        if (item.key !== itemKey) return item;
        const next = { ...item };
        if (style.color === undefined && next.color !== undefined) delete next.color;
        else if (style.color !== undefined) next.color = style.color;
        if (style.icon === undefined && next.icon !== undefined) delete next.icon;
        else if (style.icon !== undefined) next.icon = style.icon;
        return next;
      }),
    }));
  }

  function handleBuildingStyleChange(buildingKeyValue: string, style: { color?: string; icon?: string }) {
    commitDoc((prev) => ({
      ...prev,
      buildings: prev.buildings.map((building) => {
        if (building.key !== buildingKeyValue) return building;
        const next = { ...building };
        if (style.color === undefined && next.color !== undefined) delete next.color;
        else if (style.color !== undefined) next.color = style.color;
        if (style.icon === undefined && next.icon !== undefined) delete next.icon;
        else if (style.icon !== undefined) next.icon = style.icon;
        return next;
      }),
    }));
  }

  /* ── 左栏资源库：物品与建筑的添加、隐藏与删除 ───────────────── */
  function handleToggleItemHidden(itemKey: string) {
    const item = docRef.current.items.find((entry) => entry.key === itemKey);
    if (!item) return;
    const willHide = item.hidden !== true;
    const name = item.name.trim() || '未命名物料';
    commitDoc((prev) => ({
      ...prev,
      items: prev.items.map((entry) => (entry.key === itemKey ? { ...entry, hidden: willHide } : entry)),
    }));
    validateSelectionForDoc(docRef.current);
    if (willHide) {
      showToast(`已隐藏物品「${name}」· 相关物料线一起收起`, {
        tone: 'info',
        actionLabel: '撤销',
        onAction: undoLatest,
      });
    } else {
      showToast(`已显示物品「${name}」`, { tone: 'success', actionLabel: '撤销', onAction: undoLatest });
    }
  }
  function handleToggleBuildingHidden(buildingKeyValue: string) {
    const building = (docRef.current.buildings ?? []).find((entry) => entry.key === buildingKeyValue);
    if (!building) return;
    const willHide = building.hidden !== true;
    const affected = docRef.current.recipes.filter(
      (recipe) => buildingKey(recipe.building) === buildingKeyValue && !recipe.hidden,
    ).length;
    commitDoc((prev) => ({
      ...prev,
      buildings: prev.buildings.map((entry) =>
        entry.key === buildingKeyValue ? { ...entry, hidden: willHide } : entry,
      ),
    }));
    validateSelectionForDoc(docRef.current);
    if (willHide) {
      showToast(
        `已隐藏建筑「${building.name}」${affected > 0 ? ` · ${affected} 个配方卡片一起隐藏` : ''}`,
        { tone: 'info', actionLabel: '撤销', onAction: undoLatest },
      );
    } else {
      showToast(`已显示建筑「${building.name}」`, {
        tone: 'success',
        actionLabel: '撤销',
        onAction: undoLatest,
      });
    }
  }
  function handleDeleteItem(itemKey: string) {
    const item = docRef.current.items.find((entry) => entry.key === itemKey);
    if (!item) return;
    const usedBy = docRef.current.recipes.filter((recipe) => recipeUsesItem(recipe, itemKey)).length;
    if (usedBy > 0) {
      showToast(`「${item.name}」仍被 ${usedBy} 个配方使用，请先修改配方里的原料 / 产物，或只隐藏它`, {
        tone: 'error',
      });
      return;
    }
    commitDoc((prev) => ({ ...prev, items: prev.items.filter((entry) => entry.key !== itemKey) }));
    validateSelectionForDoc(docRef.current);
    showToast(`已删除物品「${item.name.trim() || '未命名物料'}」`, {
      tone: 'info',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }
  function handleDeleteBuilding(buildingKeyValue: string) {
    const building = (docRef.current.buildings ?? []).find((entry) => entry.key === buildingKeyValue);
    if (!building) return;
    const usedBy = docRef.current.recipes.filter(
      (recipe) => buildingKey(recipe.building) === buildingKeyValue,
    ).length;
    if (usedBy > 0) {
      showToast(`「${building.name}」仍有 ${usedBy} 个配方在使用，请先给这些配方更换建筑，或只隐藏它`, {
        tone: 'error',
      });
      return;
    }
    commitDoc((prev) => ({
      ...prev,
      buildings: prev.buildings.filter((entry) => entry.key !== buildingKeyValue),
    }));
    validateSelectionForDoc(docRef.current);
    showToast(`已删除建筑「${building.name}」`, {
      tone: 'info',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
  }
  function handleAddItem(name: string): string | null {
    const current = docRef.current;
    const value = name.trim();
    const key = normalizeItem(value);
    if (!key) return '给物品起个名字吧';
    if (current.items.some((item) => item.key === key)) {
      return `已经有名为「${current.items.find((item) => item.key === key)?.name ?? value}」的物品了`;
    }
    const center = viewportCenterWorld(
      viewportRef.current,
      window.innerWidth,
      window.innerHeight,
      true,
      sidebarOpenRef.current,
    );
    const position = findFreePosition(
      current,
      { x: center.x - ITEM_CARD_W / 2, y: center.y - ITEM_CARD_H / 2 },
      { w: ITEM_CARD_W, h: ITEM_CARD_H },
    );
    const item: ItemCard = { key, name: value, x: position.x, y: position.y, manual: true };
    commitDoc({ ...current, items: [...current.items, item] });
    setLibraryDialog(null);
    selectItem(key);
    const created = docRef.current.items.find((entry) => entry.key === key);
    if (created) {
      const narrow = window.innerWidth < 920;
      const target = centerOnItem(
        created,
        viewportRef.current,
        window.innerWidth,
        window.innerHeight,
        true,
        sidebarOpenRef.current && !narrow,
      );
      applyViewport(target, true, 320);
    }
    showToast(`已添加物品「${value}」· 已生成独立卡片`, {
      tone: 'success',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
    return null;
  }
  function handleAddBuilding(name: string): string | null {
    const current = docRef.current;
    const value = buildingLabel(name);
    if (!name.trim()) return '给建筑起个名字吧';
    const key = buildingKey(value);
    const duplicate = (current.buildings ?? []).find((entry) => entry.key === key);
    if (duplicate) return `已经有名为「${duplicate.name}」的建筑了`;
    const building: BuildingCard = { key, name: value, manual: true };
    commitDoc({ ...current, buildings: [...current.buildings, building] });
    setLibraryDialog(null);
    selectBuilding(key);
    showToast(`已添加建筑「${value}」· 可在配方中选用`, {
      tone: 'success',
      actionLabel: '撤销',
      onAction: undoLatest,
    });
    return null;
  }

  /* ── 全局操作：自动布局、新建与示例 ───────────────────────── */
  function handleAutoLayout() {
    if (!docRef.current.recipes.some((recipe) => isRecipeVisible(recipe, docRef.current))) {
      showToast('画布上没有可见的配方，先显示一个吧', { tone: 'info' });
      return;
    }
    const { doc: laidOut, columns } = applyLayout(docRef.current);
    if (laidOut === docRef.current || columns === 0) {
      showToast('画布上还没有配方，先添加一个吧', { tone: 'info' });
      return;
    }
    commitDoc(laidOut);
    clearSelection();
    setSettling(true);
    if (settlingTimerRef.current !== null) window.clearTimeout(settlingTimerRef.current);
    settlingTimerRef.current = window.setTimeout(() => {
      setSettling(false);
      settlingTimerRef.current = null;
    }, 500);
    window.setTimeout(() => fitView(true), 30);
    showToast(`已整理为 ${columns} 列 · 按物料流向排列`, { tone: 'success' });
  }
  function handleNewBlank() {
    commitDoc(makeBlankDoc());
    clearSelection();
    setSettling(false);
    applyViewport({ x: 0, y: 0, zoom: 1 }, false);
    showToast('已新建空白画布', { tone: 'info', actionLabel: '撤销', onAction: undoLatest });
  }
  function handleLoadSample() {
    commitDoc(createSampleDoc());
    clearSelection();
    setSettling(false);
    window.setTimeout(() => fitView(false, false), 30);
    showToast('已加载示例配方网', { tone: 'success', actionLabel: '撤销', onAction: undoLatest });
  }

  /* ── 导入 / 导出 ──────────────────────────────────────────── */
  function handleImportClick() {
    fileInputRef.current?.click();
  }
  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 3_000_000) {
      showToast('导入失败：文件超过 3 MB，无法读取', { tone: 'error' });
      return;
    }
    try {
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error('文件不是有效的 JSON');
      }
      const parsed = parseProjectFile(raw);
      if (typeof parsed.sidebarOpen === 'boolean') {
        sidebarOpenRef.current = parsed.sidebarOpen;
        setSidebarOpen(parsed.sidebarOpen);
      }
      commitDoc(parsed.doc);
      clearSelection();
      setSettling(false);
      window.setTimeout(() => fitView(false), 30);
      showToast(`已导入「${parsed.doc.name}」`, { tone: 'success', actionLabel: '撤销', onAction: undoLatest });
    } catch (error) {
      showToast(`导入失败：${error instanceof Error ? error.message : '文件格式无法识别'}`, { tone: 'error' });
    }
  }
  async function handleExportJson() {
    const current = docRef.current;
    const payload = {
      app: 'recipe-loom',
      version: 1,
      exportedAt: new Date().toISOString(),
      name: current.name || '未命名画布',
      recipes: current.recipes,
      edges: current.edges,
      items: current.items,
      buildings: current.buildings,
      groups: current.groups ?? [],
      viewport: viewportRef.current,
      sidebarOpen: sidebarOpenRef.current,
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const saved = await saveBlob(
        blob,
        `${sanitizeFileName(current.name)}.recipe-loom.json`,
        'json',
      );
      if (saved) showToast('JSON 备份已导出', { tone: 'success' });
    } catch (error) {
      console.warn('[recipe-loom] 导出 JSON 失败', error);
      showToast('导出失败，请检查保存位置后重试', { tone: 'error' });
    }
  }
  async function handleExportPng() {
    try {
      const blob = await exportDocToPng(docRef.current, theme);
      const saved = await saveBlob(
        blob,
        `${sanitizeFileName(docRef.current.name)}.png`,
        'png',
      );
      if (saved) showToast('PNG 高清图已导出', { tone: 'success' });
    } catch (error) {
      console.warn('[recipe-loom] 导出 PNG 失败', error);
      showToast(error instanceof Error ? error.message : '导出图片失败，请稍后再试', { tone: 'error' });
    }
  }

  /* ── 键盘快捷键 ───────────────────────────────────────────── */
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (addDialogRef.current.open || helpOpenRef.current || libraryDialogRef.current !== null) return;
    const target = event.target as HTMLElement | null;
    const editing =
      !!target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);
    const modifier = event.ctrlKey || event.metaKey;

    if (event.code === 'Space' && !editing) {
      if (target?.closest('button, a, [role="button"], [role="menuitem"]')) return;
      event.preventDefault();
      if (!spaceRef.current) {
        spaceRef.current = true;
        setSpaceHeld(true);
      }
      return;
    }
    if (modifier && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveNow();
      return;
    }
    if (editing) return;
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redoFnRef.current();
      else undoFnRef.current();
      return;
    }
    if (modifier && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redoFnRef.current();
      return;
    }
    if (modifier && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      if (selectedIdRef.current) handleDuplicateRecipe(selectedIdRef.current);
      return;
    }
    if (modifier || event.altKey) return;
    // WASD 平移画布：只记录按下的方向，由 rAF 循环连续推动视口。
    const panDirection = WASD_KEYS[event.key.toLowerCase()];
    if (panDirection && !panDirectionKeyRef.current.includes(panDirection)) {
      event.preventDefault();
      panDirectionKeyRef.current = [...panDirectionKeyRef.current, panDirection];
      startPanLoopRef.current();
      return;
    }
    if (panDirection) {
      // 按住不放时的自动重复事件：吞掉，避免触发系统默认行为。
      event.preventDefault();
      return;
    }
    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      openAddDialog();
      return;
    }
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      fitView(true);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const hasMulti =
        selectedIdsRef.current.length > 0 || selectedItemKeysRef.current.length > 0;
      if (selectedIdRef.current || selectedEdgeIdRef.current || hasMulti) {
        event.preventDefault();
        deleteSelection();
      }
      return;
    }
    if (event.key === 'Escape') {
      if (spaceRef.current) {
        spaceRef.current = false;
        setSpaceHeld(false);
      }
      if (panelVisibleRef.current) {
        closePanel();
        return;
      }
      if (selectedIdsRef.current.length > 0 || selectedItemKeysRef.current.length > 0) {
        clearMultiSelection();
        return;
      }
      if (window.innerWidth < 920 && sidebarOpenRef.current) {
        sidebarOpenRef.current = false;
        setSidebarOpen(false);
      }
      return;
    }
    if (event.key === '?') {
      event.preventDefault();
      setHelpOpen(true);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keyHandlerRef.current(event);
    const releaseSpace = () => {
      if (!spaceRef.current) return;
      spaceRef.current = false;
      setSpaceHeld(false);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') releaseSpace();
      const panDirection = WASD_KEYS[event.key.toLowerCase()];
      if (panDirection) {
        panDirectionKeyRef.current = panDirectionKeyRef.current.filter(
          (direction) => direction !== panDirection,
        );
      }
    };
    const releaseAll = () => {
      releaseSpace();
      panDirectionKeyRef.current = [];
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
    };
  }, []);

  /**
   * WASD 平移：按住方向键时用 rAF 连续推动视口。
   * 位移直接落在视口的屏幕坐标上（不乘缩放），所以无论放大还是缩小，
   * 画面在屏幕上移动的速度都一致；方向键的按下 / 抬起由键盘监听写入 ref。
   */
  const panLoopFrameRef = useRef<number | null>(null);
  const panLoopPrevRef = useRef(0);
  const startPanLoopRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const step = (now: number) => {
      const directions = panDirectionKeyRef.current;
      if (directions.length === 0) {
        panLoopFrameRef.current = null;
        panLoopPrevRef.current = 0;
        return;
      }
      const previous = panLoopPrevRef.current;
      panLoopPrevRef.current = now;
      // 首帧按 16ms 估算；卡顿时封顶 0.1s，避免切回标签页瞬间跳一大段。
      const dt = previous === 0 ? 0.016 : Math.min(0.1, (now - previous) / 1000);
      const vp = viewportRef.current;
      const distance = WASD_PAN_SPEED * dt;
      let dx = 0;
      let dy = 0;
      if (directions.includes('left')) dx += distance;
      if (directions.includes('right')) dx -= distance;
      if (directions.includes('up')) dy += distance;
      if (directions.includes('down')) dy -= distance;
      if (dx !== 0 || dy !== 0) {
        applyViewportRef.current({ ...vp, x: vp.x + dx, y: vp.y + dy });
      }
      panLoopFrameRef.current = requestAnimationFrame(step);
    };
    startPanLoopRef.current = () => {
      if (panLoopFrameRef.current !== null) return;
      panLoopPrevRef.current = 0;
      panLoopFrameRef.current = requestAnimationFrame(step);
    };
    return () => {
      if (panLoopFrameRef.current !== null) {
        cancelAnimationFrame(panLoopFrameRef.current);
        panLoopFrameRef.current = null;
      }
    };
  }, []);

  const canUndo = undoRef.current.length > 0;
  const canRedo = redoRef.current.length > 0;
  const zoomPercent = Math.round(viewport.zoom * 100);

  return (
    <div className={`app ${sidebarOpen ? 'sidebar-open' : ''} ${panelVisible ? 'has-panel' : ''}`}>
      <TopBar
        projectName={doc.name}
        onRenameProject={(value) => commitDoc((prev) => ({ ...prev, name: value }), { historyKey: 'project-name' })}
        saveStatus={saveState.status}
        savedAt={saveState.at}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onImport={handleImportClick}
        onExportJson={handleExportJson}
        onExportPng={handleExportPng}
        onLayout={handleAutoLayout}
        onNewBlank={handleNewBlank}
        onLoadSample={handleLoadSample}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenGroups={() => setGroupsOpen(true)}
        groupCount={(doc.groups ?? []).length}
        sheets={sheets}
        activeSheetId={activeSheetId}
        onSwitchSheet={switchSheet}
        onAddSheet={addSheet}
        onRenameSheet={renameSheet}
        onRemoveSheet={removeSheet}
      />

      <Canvas
        doc={doc}
        viewport={viewport}
        selectedId={selectedId}
        selectedEdgeId={selectedEdgeId}
        selectedItemKey={selectedItemKey}
        selectedIds={selectedIds}
        selectedItemKeys={selectedItemKeys}
        draggingId={draggingId}
        draggingItemKey={draggingItemKey}
        settling={settling}
        spaceHeld={spaceHeld}
        spaceRef={spaceRef}
        onViewportChange={(next) => applyViewport(next, false)}
        onSelectEdge={selectEdge}
        onClear={clearSelection}
        onMarqueeSelect={applyMultiSelection}
        onNodePointerDown={handleNodePointerDown}
        onNodeDoubleClick={handleNodeDoubleClick}
        onItemPointerDown={handleItemPointerDown}
        onEdgeAnchorPointerDown={handleEdgeAnchorPointerDown}
        onAddAt={handleAddAt}
      />

      {sidebarOpen && (
        <RecipeSidebar
          doc={doc}
          selectedId={selectedId}
          selectedItemKey={selectedItemKey}
          selectedBuildingKey={selectedBuildingKey}
          onClose={handleToggleSidebar}
          onAddRecipe={() => openAddDialog()}
          onAddItem={() => setLibraryDialog({ kind: 'item' })}
          onAddBuilding={() => setLibraryDialog({ kind: 'building' })}
          onSelectRecipe={handleSelectRecipe}
          onSelectItem={handleSelectItem}
          onSelectBuilding={handleSelectBuilding}
          onToggleRecipeHidden={handleToggleHidden}
          onToggleItemHidden={handleToggleItemHidden}
          onToggleBuildingHidden={handleToggleBuildingHidden}
          onDeleteRecipe={handleDeleteRecipe}
          onDeleteItem={handleDeleteItem}
          onDeleteBuilding={handleDeleteBuilding}
        />
      )}

      {visibleRecipes.length === 0 && visibleItems.length === 0 && (
        <EmptyState
          onAdd={() => openAddDialog()}
          onLoadSample={handleLoadSample}
          allHidden={doc.recipes.length > 0}
          onShowAll={handleShowAll}
        />
      )}

      <div className="bottom-bar" aria-label="画布底栏">
        <button
          type="button"
          className={`bottom-bar-sidebar ${sidebarOpen ? 'is-active' : ''}`}
          onClick={handleToggleSidebar}
          aria-pressed={sidebarOpen}
          aria-label={sidebarOpen ? '收起左侧配方栏' : '展开左侧配方栏'}
          title={sidebarOpen ? '收起左侧配方栏' : `展开左侧配方栏${hiddenCount > 0 ? `（${hiddenCount} 个配方已隐藏）` : ''}`}
        >
          <Icon name="book" size={16} />
          <span>配方</span>
          <span className="bottom-bar-count">{doc.recipes.length}</span>
        </button>
        <div className="canvas-tools" aria-label="画布工具">
          <div className="tool-group">
            <button
              type="button"
              className="tool-btn"
              onClick={() => undoFnRef.current()}
              disabled={!canUndo}
              aria-label="撤销"
              title="撤销（Ctrl + Z）"
            >
              <Icon name="undo" size={18} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => redoFnRef.current()}
              disabled={!canRedo}
              aria-label="重做"
              title="重做（Ctrl + Shift + Z）"
            >
              <Icon name="redo" size={18} />
            </button>
            <span className="tool-sep" aria-hidden="true" />
            <button
              type="button"
              className="tool-btn"
              onClick={handleAutoLayout}
              aria-label="整理为自动布局"
              title="整理为自动布局"
            >
              <Icon name="layout" size={18} />
            </button>
          </div>
        </div>
        <div className="bottom-dock" aria-label="缩放控制">
          <button
            type="button"
            className="dock-btn"
            onClick={() => zoomAroundCenter(1 / 1.2, true)}
            aria-label="缩小画布"
            title="缩小"
          >
            <Icon name="minus" size={16} />
          </button>
          <button
            type="button"
            className="zoom-readout"
            onClick={resetZoom}
            aria-label={`当前缩放 ${zoomPercent}%，点击恢复到 100%`}
            title="恢复到 100%"
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={() => zoomAroundCenter(1.2, true)}
            aria-label="放大画布"
            title="放大"
          >
            <Icon name="plus" size={16} />
          </button>
          <span className="dock-sep" aria-hidden="true" />
          <button
            type="button"
            className="dock-fit"
            onClick={() => fitView(true)}
            title="适应全部卡片（F）"
          >
            <Icon name="fit" size={16} />
            <span>适应</span>
          </button>
        </div>
      </div>

      {!panelVisible && visibleRecipes.length > 0 && (
        <div className="canvas-hint">
          <span>
            <kbd>空格</kbd> + 拖拽平移
          </span>
          <i />
          <span>滚轮缩放</span>
          <i />
          <span>拖圆点调出入点</span>
        </div>
      )}

      {multiCount >= 2 && (
        <div className="multi-action-bar" role="toolbar" aria-label="多选操作">
          <span className="multi-action-count">已选 {multiCount} 张卡片</span>
          <button type="button" className="btn btn-subtle" onClick={handleCreateGroup}>
            <Icon name="sparkles" size={14} />
            创建分组
          </button>
          <button
            type="button"
            className="btn btn-danger-ghost"
            onClick={() => {
              deleteSelection();
            }}
          >
            <Icon name="trash" size={14} />
            删除所选
          </button>
          <button type="button" className="icon-btn" onClick={clearMultiSelection} aria-label="取消多选" title="取消多选（Esc）">
            <Icon name="close" size={15} />
          </button>
        </div>
      )}

      {groupsOpen && (
        <GroupPanel
          doc={doc}
          onRename={handleRenameGroup}
          onToggleHidden={handleToggleGroupHidden}
          onDelete={handleDeleteGroup}
          onRemoveMember={handleRemoveFromGroup}
          onSelectRecipe={handleSelectRecipe}
          onSelectItem={handleSelectItem}
          onSelectBuilding={handleSelectBuilding}
          onClose={() => setGroupsOpen(false)}
        />
      )}

      {panelVisible && (
        <SidePanel
          doc={doc}
          recipe={selectedRecipe}
          edge={selectedEdge}
          item={selectedItem}
          building={selectedBuilding}
          focusTitleTick={focusTitleTick}
          onClose={closePanel}
          onSelectRecipe={handleSelectRecipe}
          onFieldChange={handleFieldChange}
          onStackFieldChange={handleStackFieldChange}
          onAddStack={handleAddStack}
          onRemoveStack={handleRemoveStack}
          onDeleteRecipe={handleDeleteRecipe}
          onDuplicateRecipe={handleDuplicateRecipe}
          onToggleItemHidden={handleToggleItemHidden}
          onToggleBuildingHidden={handleToggleBuildingHidden}
          onDeleteItem={handleDeleteItem}
          onDeleteBuilding={handleDeleteBuilding}
          onNewRecipeWithItem={handleNewRecipeWithItem}
          onItemStyleChange={handleItemStyleChange}
          onBuildingStyleChange={handleBuildingStyleChange}
        />
      )}

      {addDialog.open && (
        <AddRecipeDialog
          existingItems={collectItemNames(doc)}
          existingBuildings={collectBuildings(doc)}
          onCreate={handleCreateRecipe}
          seedItem={addDialog.seedItem}
          onClose={() => setAddDialog({ open: false, at: null, seedItem: null })}
        />
      )}

      {libraryDialog && (
        <LibraryAddDialog
          kind={libraryDialog.kind}
          doc={doc}
          onClose={() => setLibraryDialog(null)}
          onSubmit={libraryDialog.kind === 'item' ? handleAddItem : handleAddBuilding}
        />
      )}

      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={handleFileChange}
        aria-hidden="true"
        tabIndex={-1}
      />

      {toast && <Toast toast={toast} onDismiss={() => setToast(null)} />}
    </div>
  );
}
