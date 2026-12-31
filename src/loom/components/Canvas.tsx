import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type {
  AnchorPoint,
  CommitResult,
  ContainerPatch,
  DecorationRef,
  ElementPositionUpdate,
  ElementRef,
  EnumType,
  FieldValue,
  GhostCreateResult,
  LoomDoc,
  Point,
  Rect,
  ReferenceArrow,
  ReferenceWrite,
  ShapeKind,
  ShapePatch,
  SheetMeta,
  TablePatch,
  TextBoxPatch,
  Viewport,
} from '../types';
import {
  elementRefKey,
  isElementVisibleOnSheet,
  isTypeVisibleOnSheet,
  sameElementRef,
} from '../types';
import { listReferenceWrites, type ContainerMemberTargets } from '../document';
import { ghostCardLayout, ghostTypesForCard, pickReferenceWrites } from '../quickCreate';
import { projectCollapsedArrows, type ProjectedEndpoint } from '../containerArrows';
import {
  cardSize,
  clampAnchorToRect,
  clampZoom,
  computeArrowGeometry,
  containerMembers,
  CONTAINER_LIMITS,
  elementRect,
  nearestAnchorOnRect,
  SHAPE_LIMITS,
  sheetHiddenReferenceLinks,
  tableRect,
  TEXT_BOX_LIMITS,
  visibleElementRefs,
  type ArrowGeometry,
} from '../geometry';
import { describeEdge, edgeStringHash, type EdgePresentation } from '../edgePresentation';
import { cardElementColor, elementLabelFor, getType } from '../schema';
import { useT } from '../i18n';
import { CreateMenu } from './CreateMenu';
import { ContainerCard, type ContainerThumbItem } from './ContainerCard';
import { ElementCard } from './ElementCard';
import { GhostCard } from './GhostCard';
import { ReferenceChooser } from './ReferenceChooser';
import { ShapeView } from './ShapeView';
import { TextBoxCard } from './TextBoxCard';
import type { ResizeDirection } from './ResizeHandles';
import './canvas.css';
import './edge.css';

const TableCard = lazy(() =>
  import('./TableCard').then((module) => ({ default: module.TableCard })),
);

export interface CanvasProps {
  doc: LoomDoc;
  sheet: SheetMeta;
  viewport: Viewport;
  selection: ElementRef[];
  selectedTableIds: string[];
  selectedArrowId: string | null;
  selectedDecoration: DecorationRef | null;
  onViewportChange(next: Viewport): void;
  onSelectElements(refs: ElementRef[], mode: 'replace' | 'add' | 'toggle'): void;
  onMarqueeSelect(refs: ElementRef[], tableIds: string[]): void;
  onSelectTable(tableId: string | null, mode?: 'replace' | 'toggle'): void;
  onSelectArrow(id: string | null): void;
  onSelectDecoration(ref: DecorationRef | null): void;
  onClearSelection(): void;
  onBeginTransient(): void;
  onMoveElements(updates: ElementPositionUpdate[]): void;
  onMoveTable(tableId: string, x: number, y: number): void;
  onMoveArrowAnchor(arrowId: string, end: 'source' | 'target', anchor: AnchorPoint): void;
  /** 无拖动点击已固定的圆点：清除该端自定义锚点，回到自动默认位置。 */
  onResetArrowAnchor?(arrowId: string, end: 'source' | 'target'): void;
  onEndTransient(): void;
  /** 手势结束、onEndTransient 之前：按落定位置重新确定这些对象的容器归属（R3）。 */
  onSettleContainerMembership(targets: ContainerMemberTargets): void;
  /** 容器拖拽缩放结束、onEndTransient 之前：按新数据矩形落定成员（R4）。 */
  onSettleContainerResize(containerId: string): void;
  onApplyReferenceWrite(write: ReferenceWrite): CommitResult;
  /** 右键拖拽落到卡片虚影：创建该类型卡片并填写引用（位置由 App 计算）。 */
  onQuickCreateFromGhost(source: ElementRef, ghostType: string): GhostCreateResult;
  onRequestCreateElement(typeName: string, world: Point): void;
  onRequestCreateTable(typeName: string, world: Point): void;
  onRequestCreateTextBox(world: Point): void;
  onRequestCreateContainer(world: Point): void;
  onRequestCreateShape(kind: ShapeKind, world: Point): void;
  onUpdateTextBox(id: string, patch: TextBoxPatch): void;
  onUpdateContainer(id: string, patch: ContainerPatch): void;
  onUpdateShape(id: string, patch: ShapePatch): void;
  /** 文本框画布内直接编辑（合并撤销，区别于拖拽用的瞬态更新）。 */
  onEditTextBox(id: string, patch: TextBoxPatch): void;
  /** 容器收起 / 展开。 */
  onToggleContainerCollapsed(id: string, collapsed: boolean): void;
  onChangeTable(tableId: string, patch: TablePatch): void;
  onDeleteTable(tableId: string): void;
  /** 删除一条引用连线（只清除对应字段里的引用值）。 */
  onDeleteReference?(arrow: ReferenceArrow): void;
  onChangeValue(typeName: string, elementName: string, fieldName: string, value: FieldValue): CommitResult;
  onRevealElement(ref: ElementRef): void;
  /** 双击卡片：只隐藏该卡片在当前页的显示。 */
  onHideCard?(ref: ElementRef): void;
  /** 点击隐藏引用数字：快速恢复这些被引用的隐藏卡片。 */
  onRevealHiddenReferences?(targets: ElementRef[]): void;
  /** 文件字段 / 本地图标解析的根目录。 */
  projectDir?: string;
  /** 打开某张表格列所属类型的设置面板（可定位字段）。 */
  onOpenFieldSettings?(typeName: string, fieldName?: string): void;
  onOpenTypeSettings?(typeName: string): void;
  /** 表格横向加号「新增元素」：在指定行位置插入新元素。 */
  onCreateTableRow?(tableId: string, insertIndex: number): void;
  /**
   * 空画布提示层。渲染在画布根节点内部，这样在提示卡片上右键也能触发
   * 创建菜单（提示文案本身就在邀请用户右键）。
   */
  emptyView?: ReactNode;
}

type PanDirection = 'up' | 'down' | 'left' | 'right';

const WASD_KEYS: Record<string, PanDirection> = {
  w: 'up',
  s: 'down',
  a: 'left',
  d: 'right',
};

/** 每秒平移的屏幕像素数（与缩放无关），与旧版手感保持一致。 */
const PAN_SPEED = 720;
/** 指针移动超过这个屏幕距离才从点击变成拖动。 */
const DRAG_THRESHOLD = 3;
/** 同一对卡片双向都有引用时，两条曲线各自偏移的世界坐标像素。 */
const ARROW_ROUTING_OFFSET = 18;
/** 旧版连线皮肤的最小缩放：标签 0.52、流光 0.62、自由端点手柄 0.40。 */
const ARROW_LABEL_MIN_ZOOM = 0.52;
const ARROW_FLOW_MIN_ZOOM = 0.62;
const ARROW_HANDLE_MIN_ZOOM = 0.4;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

/** 连线标签碰撞盒宽度估算：11px 字号、左右 padding 16 + 圆点 5 + 间隙 5，不低于旧 112px。 */
function estimateLabelWidth(text: string): number {
  let width = 16 + 5 + 5;
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0x2e7f ? 11 : 6.5;
  }
  return Math.max(112, Math.ceil(width));
}

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function roundTenth(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

function roundHundredth(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

function isEditingNow(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  return typeof document !== 'undefined' && isEditableTarget(document.activeElement);
}

/** 指针下是否落在可滚动的内部区域（例如表格行区域），滚轮应交给它而不是缩放画布。 */
function hasScrollableAncestor(target: EventTarget | null, stopAt: HTMLElement | null): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== stopAt) {
    if (el.scrollHeight > el.clientHeight + 1) {
      const overflowY = window.getComputedStyle(el).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') return true;
    }
    el = el.parentElement;
  }
  return false;
}

function boundsOfPoints(points: Point[], pad: number): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  return {
    x: roundHundredth(minX - pad),
    y: roundHundredth(minY - pad),
    w: Math.max(1, roundHundredth(maxX - minX + pad * 2)),
    h: Math.max(1, roundHundredth(maxY - minY + pad * 2)),
  };
}

interface ConnectPreview {
  path: string;
  end: Point;
  box: { x: number; y: number; w: number; h: number };
}

/** 右键拖拽当前命中的目标：实体卡片，或原卡片下方的候选虚影。 */
type ConnectTarget =
  | { kind: 'element'; ref: ElementRef }
  | { kind: 'ghost'; typeName: string };

/** 从源卡片边界到指针的三次贝塞尔预览线。 */
function buildConnectPreview(rect: Rect, point: Point): ConnectPreview | null {
  if (
    !rect ||
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.w) ||
    !Number.isFinite(rect.h) ||
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y)
  ) {
    return null;
  }
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  let dx = point.x - cx;
  let dy = point.y - cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) {
    dx = 1;
    dy = 0;
  } else {
    dx /= dist;
    dy /= dist;
  }
  const tx = Math.abs(dx) > 1e-6 ? rect.w / 2 / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-6 ? rect.h / 2 / Math.abs(dy) : Infinity;
  const hitVertical = tx <= ty;
  const edgeDistance = Number.isFinite(Math.min(tx, ty)) ? Math.max(0, Math.min(tx, ty)) : 0;
  const start: Point = { x: cx + dx * edgeDistance, y: cy + dy * edgeDistance };
  const span = Math.hypot(point.x - start.x, point.y - start.y);
  const bend = Math.max(24, Math.min(150, span * 0.45));
  // 起点沿所在边的外法线出发（而不是沿中心到指针的直线），
  // 让右键拖拽的预览像正式连线一样自然弯曲；终点沿指针方向平滑收束。
  const nx = hitVertical ? (dx >= 0 ? 1 : -1) : 0;
  const ny = hitVertical ? 0 : (dy >= 0 ? 1 : -1);
  const c1: Point = { x: start.x + nx * bend, y: start.y + ny * bend };
  const c2: Point = { x: point.x - dx * bend * 0.5, y: point.y - dy * bend * 0.5 };
  const box = boundsOfPoints([start, c1, c2, point], 24);
  if (!box) return null;
  const path =
    `M ${roundHundredth(start.x)} ${roundHundredth(start.y)} ` +
    `C ${roundHundredth(c1.x)} ${roundHundredth(c1.y)}, ` +
    `${roundHundredth(c2.x)} ${roundHundredth(c2.y)}, ` +
    `${roundHundredth(point.x)} ${roundHundredth(point.y)}`;
  return { path, end: { x: roundHundredth(point.x), y: roundHundredth(point.y) }, box };
}

interface CardView {
  type: EnumType;
  name: string;
  x: number;
  y: number;
  key: string;
}

interface ArrowView {
  arrow: ReferenceArrow;
  /** 投影后的视觉箭头 id：普通箭头 = 原 id；代理箭头 = 合成 id（渲染 / data-* 用）。 */
  projectedId: string;
  /** 投影后的视觉端点与节点 key（收起容器端点 / 元素端点）。 */
  from: ProjectedEndpoint;
  to: ProjectedEndpoint;
  fromKey: string;
  toKey: string;
  /** 代理箭头（至少一端是收起容器）：纯视觉连线，不可选中 / 删除 / 拖出入点。 */
  proxy: boolean;
  sourceCount: number;
  presentation: EdgePresentation;
  geometry: ArrowGeometry;
  color: string;
  key: string;
  safePathId: string;
  fromRect: Rect;
  toRect: Rect;
  /** 两端是否已有自定义自由出入点（无拖动的点击据此决定清除还是选中连线）。 */
  hasCustomAnchor: { source: boolean; target: boolean };
  /** 两条卡片之间横向足够宽、标签不压其他可见卡片：常态也显示标签。 */
  wideLabel: boolean;
  flowDuration: string;
  flowBeginPrimary: string;
  flowBeginSecondary: string;
}

interface CollapsedIndicatorView {
  key: string;
  holder: ElementRef;
  targets: ElementRef[];
  color: string;
  angle: number;
  arrowX: number;
  arrowY: number;
  badgeX: number;
  badgeY: number;
}

export function Canvas({
  doc,
  sheet,
  viewport,
  selection,
  selectedTableIds,
  selectedArrowId,
  selectedDecoration,
  onViewportChange,
  onSelectElements,
  onMarqueeSelect,
  onSelectTable,
  onSelectArrow,
  onSelectDecoration,
  onClearSelection,
  onBeginTransient,
  onMoveElements,
  onMoveTable,
  onMoveArrowAnchor,
  onResetArrowAnchor,
  onEndTransient,
  onSettleContainerMembership,
  onSettleContainerResize,
  onApplyReferenceWrite,
  onQuickCreateFromGhost,
  onRequestCreateElement,
  onRequestCreateTable,
  onRequestCreateTextBox,
  onRequestCreateContainer,
  onRequestCreateShape,
  onUpdateTextBox,
  onUpdateContainer,
  onUpdateShape,
  onEditTextBox,
  onToggleContainerCollapsed,
  onChangeTable,
  onDeleteTable,
  onDeleteReference,
  onChangeValue,
  onRevealElement,
  onHideCard,
  onRevealHiddenReferences,
  projectDir = '',
  onOpenFieldSettings,
  onOpenTypeSettings,
  onCreateTableRow,
  emptyView,
}: CanvasProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const docRef = useRef(doc);
  docRef.current = doc;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedTableIdsRef = useRef(selectedTableIds);
  selectedTableIdsRef.current = selectedTableIds;

  const spaceRef = useRef(false);
  const activeGestureRef = useRef<(() => void) | null>(null);
  const connectActiveRef = useRef(false);
  const panKeysRef = useRef<Set<PanDirection>>(new Set());
  const panFrameRef = useRef<number | null>(null);
  const panPrevRef = useRef(0);
  const tipTimerRef = useRef<number | null>(null);

  const handlersRef = useRef({
    onViewportChange,
    onSelectElements,
    onMarqueeSelect,
    onSelectTable,
    onSelectArrow,
    onSelectDecoration,
    onClearSelection,
    onBeginTransient,
    onMoveElements,
    onMoveTable,
    onMoveArrowAnchor,
    onResetArrowAnchor,
    onEndTransient,
    onSettleContainerMembership,
    onSettleContainerResize,
    onApplyReferenceWrite,
    onQuickCreateFromGhost,
    onRequestCreateElement,
    onRequestCreateTable,
    onRequestCreateTextBox,
    onRequestCreateContainer,
    onRequestCreateShape,
    onUpdateTextBox,
    onUpdateContainer,
    onUpdateShape,
    onEditTextBox,
    onToggleContainerCollapsed,
    onChangeTable,
    onDeleteTable,
    onDeleteReference,
    onChangeValue,
    onRevealElement,
    onHideCard,
    onRevealHiddenReferences,
    projectDir,
    onOpenFieldSettings,
    onOpenTypeSettings,
    onCreateTableRow,
  });
  handlersRef.current = {
    onViewportChange,
    onSelectElements,
    onMarqueeSelect,
    onSelectTable,
    onSelectArrow,
    onSelectDecoration,
    onClearSelection,
    onBeginTransient,
    onMoveElements,
    onMoveTable,
    onMoveArrowAnchor,
    onResetArrowAnchor,
    onEndTransient,
    onSettleContainerMembership,
    onSettleContainerResize,
    onApplyReferenceWrite,
    onQuickCreateFromGhost,
    onRequestCreateElement,
    onRequestCreateTable,
    onRequestCreateTextBox,
    onRequestCreateContainer,
    onRequestCreateShape,
    onUpdateTextBox,
    onUpdateContainer,
    onUpdateShape,
    onEditTextBox,
    onToggleContainerCollapsed,
    onChangeTable,
    onDeleteTable,
    onDeleteReference,
    onChangeValue,
    onRevealElement,
    onHideCard,
    onRevealHiddenReferences,
    projectDir,
    onOpenFieldSettings,
    onOpenTypeSettings,
    onCreateTableRow,
  };

  const [panning, setPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [draggingCard, setDraggingCard] = useState(false);
  const [draggingDecoration, setDraggingDecoration] = useState(false);
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );
  const [connect, setConnect] = useState<{
    source: ElementRef;
    point: Point;
    target: ConnectTarget | null;
  } | null>(
    null,
  );
  const selectedArrowIdRef = useRef<string | null>(null);
  selectedArrowIdRef.current = selectedArrowId;
  const arrowViewsRef = useRef<ArrowView[]>([]);
  const [createMenu, setCreateMenu] = useState<{ screen: Point; world: Point } | null>(null);
  const [chooser, setChooser] = useState<{
    writes: ReferenceWrite[];
    source: ElementRef;
    target: ElementRef;
    screen: Point;
  } | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);

  connectActiveRef.current = connect !== null;

  const typeByName = useMemo(() => {
    const map = new Map<string, EnumType>();
    for (const type of doc.types) map.set(type.name, type);
    return map;
  }, [doc]);

  // 收起容器的成员即隐藏集合（判定与拖动随动一致，都用 containerMembers）。
  const hiddenMembers = useMemo(() => {
    const elementKeys = new Set<string>();
    const tableIds = new Set<string>();
    const textBoxIds = new Set<string>();
    const shapeIds = new Set<string>();
    for (const container of sheet.containers) {
      if (container.collapsed !== true) continue;
      const members = containerMembers(doc, sheet, container.id);
      for (const ref of members.elements) elementKeys.add(elementRefKey(ref));
      for (const id of members.tableIds) tableIds.add(id);
      for (const id of members.textBoxIds) textBoxIds.add(id);
      for (const id of members.shapeIds) shapeIds.add(id);
    }
    return { elementKeys, tableIds, textBoxIds, shapeIds };
  }, [doc, sheet]);

  // 收起容器缩略图的成员世界矩形（卡片 / 表格 / 文本框 / 形状）。
  const containerThumbs = useMemo(() => {
    const map = new Map<string, ContainerThumbItem[]>();
    for (const container of sheet.containers) {
      if (container.collapsed !== true) continue;
      const members = containerMembers(doc, sheet, container.id);
      const items: ContainerThumbItem[] = [];
      for (const ref of members.elements) {
        const type = typeByName.get(ref.type);
        const rect = type ? elementRect(sheet, type, ref.name) : null;
        if (rect) items.push({ key: `element:${elementRefKey(ref)}`, ...rect });
      }
      for (const tableId of members.tableIds) {
        const table = sheet.tables.find((item) => item.id === tableId);
        const type = table ? typeByName.get(table.enumType) : undefined;
        if (table && type) items.push({ key: `table:${tableId}`, ...tableRect(table, type) });
      }
      for (const textBoxId of members.textBoxIds) {
        const textBox = sheet.textBoxes.find((item) => item.id === textBoxId);
        if (textBox) {
          items.push({
            key: `text-box:${textBoxId}`,
            x: textBox.x,
            y: textBox.y,
            w: textBox.w,
            h: textBox.h,
          });
        }
      }
      for (const shapeId of members.shapeIds) {
        const shape = sheet.shapes.find((item) => item.id === shapeId);
        if (shape) {
          items.push({
            key: `shape:${shapeId}`,
            x: shape.x,
            y: shape.y,
            w: shape.w,
            h: shape.h,
            fill: shape.fill,
          });
        }
      }
      map.set(container.id, items);
    }
    return map;
  }, [doc, sheet, typeByName]);

  const cardViews = useMemo<CardView[]>(() => {
    const cards: CardView[] = [];
    for (const type of doc.types) {
      if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
      const names = sheet.visible[type.name];
      if (!Array.isArray(names)) continue;
      const positions = sheet.positions[type.name];
      const seen = new Set<string>();
      for (const name of names) {
        if (seen.has(name)) continue;
        if (!hasOwn(type.elements, name)) continue;
        const point = positions && hasOwn(positions, name) ? positions[name] : undefined;
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
        seen.add(name);
        if (hiddenMembers.elementKeys.has(elementRefKey({ type: type.name, name }))) continue;
        cards.push({
          type,
          name,
          x: point.x,
          y: point.y,
          key: `${type.name}\u0000${name}`,
        });
      }
    }
    return cards;
  }, [doc, sheet, hiddenMembers]);

  const arrowViews = useMemo<ArrowView[]>(() => {
    // 收起容器内的成员端点投影成容器；同向箭头按视觉节点有序对合并。
    const positioned = projectCollapsedArrows(doc, sheet);
    const pairKeys = new Set(positioned.map((entry) => `${entry.fromKey}>${entry.toKey}`));
    const cardBoxes = cardViews.map((card) => {
      const size = cardSize(card.type);
      return {
        refKey: elementRefKey({ type: card.type.name, name: card.name }),
        x: card.x,
        y: card.y,
        w: size.w,
        h: size.h,
      };
    });
    const views: ArrowView[] = [];
    positioned.forEach((entry, index) => {
      const { arrow, fromRect, toRect, proxy, sources, fromKey, toKey } = entry;
      const projectedId = entry.id;
      const presentation = describeEdge(doc, arrow);
      const reverseKey = `${toKey}>${fromKey}`;
      // 普通箭头（原 id）与代理箭头（合成代理 id）都从当前页 arrowAnchors 读取自定义出入点。
      const arrowAnchors = sheet.arrowAnchors;
      let anchors = arrowAnchors && hasOwn(arrowAnchors, projectedId) ? arrowAnchors[projectedId] : undefined;
      if (proxy && anchors) {
        // 收起容器尺寸 / 数据变化后，防御性把代理锚点夹回当前投影矩形（容器 = 收起盒）。
        const source = anchors.source ? clampAnchorToRect(anchors.source, fromRect) : undefined;
        const target = anchors.target ? clampAnchorToRect(anchors.target, toRect) : undefined;
        anchors = source || target ? { ...(source ? { source } : {}), ...(target ? { target } : {}) } : undefined;
      }
      const customAnchors = anchors && (anchors.source || anchors.target) ? anchors : undefined;
      // 双向箭头必须传同一个正 offset：几何函数按线段方向应用偏移，同号会自动分居两侧。
      // 有自定义自由出入点时按显式锚点绘制，不再额外做 ±18 自动分居。
      const routingOffset = !customAnchors && pairKeys.has(reverseKey) ? ARROW_ROUTING_OFFSET : 0;
      const geometry = computeArrowGeometry(fromRect, toRect, routingOffset, customAnchors);
      let wideLabel = false;
      if (!proxy) {
        const labelWidth = estimateLabelWidth(presentation.labelText);
        const labelLeft = geometry.mid.x - labelWidth / 2;
        const labelTop = geometry.mid.y - 16;
        const labelOverlapsCard = cardBoxes.some((box) => {
          if (box.refKey === fromKey || box.refKey === toKey) return false;
          return (
            labelLeft < box.x + box.w &&
            labelLeft + labelWidth > box.x &&
            labelTop < box.y + box.h &&
            labelTop + 32 > box.y
          );
        });
        wideLabel = Math.abs(geometry.end.x - geometry.start.x) >= 140 && !labelOverlapsCard;
      }
      const hash = edgeStringHash(projectedId);
      views.push({
        arrow,
        projectedId,
        from: entry.from,
        to: entry.to,
        fromKey,
        toKey,
        proxy,
        sourceCount: sources.length,
        presentation,
        geometry,
        color: presentation.color,
        key: `${projectedId}\u0000${fromKey}\u0000${toKey}`,
        safePathId: `loom-edge-path-${index}`,
        fromRect,
        toRect,
        hasCustomAnchor: {
          source: Boolean(customAnchors?.source),
          target: Boolean(customAnchors?.target),
        },
        wideLabel,
        flowDuration: `${2.8 + (hash % 9) * 0.16}s`,
        flowBeginPrimary: `-${(hash % 17) * 0.18}s`,
        flowBeginSecondary: `-${((hash % 17) * 0.18 + 1.35).toFixed(2)}s`,
      });
    });
    return views;
  }, [doc, sheet, cardViews]);

  arrowViewsRef.current = arrowViews;

  const collapsedIndicators = useMemo<CollapsedIndicatorView[]>(() => {
    if (!cardViews.length) return [];
    const cardByKey = new Map<string, CardView>();
    for (const card of cardViews) {
      cardByKey.set(elementRefKey({ type: card.type.name, name: card.name }), card);
    }
    interface DirectionGroup {
      holder: ElementRef;
      card: CardView;
      targets: ElementRef[];
      sin: number;
      cos: number;
      bucket: number;
      arrowOutward: boolean;
    }
    const groups = new Map<string, DirectionGroup>();
    for (const link of sheetHiddenReferenceLinks(doc, sheet)) {
      const visibleKey = elementRefKey(link.visible);
      const card = cardByKey.get(visibleKey);
      if (!card) continue;
      const holderSize = cardSize(card.type);
      const hx = card.x + holderSize.w / 2;
      const hy = card.y + holderSize.h / 2;
      const target = link.hidden;
      const targetType = typeByName.get(target.type);
      const targetPos = sheet.positions[target.type]?.[target.name];
      let dx = 1;
      let dy = 0;
      if (targetType && targetPos && Number.isFinite(targetPos.x) && Number.isFinite(targetPos.y)) {
        const ts = cardSize(targetType);
        const ddx = targetPos.x + ts.w / 2 - hx;
        const ddy = targetPos.y + ts.h / 2 - hy;
        const len = Math.hypot(ddx, ddy);
        if (len > 1e-6) {
          dx = ddx / len;
          dy = ddy / len;
        }
      }
      // 同一张可见卡片把指向同一方向扇区（8 个方向）的隐藏卡合并成一个带圈数字，
      // 数字表示沿该方向折叠了多少张卡片。
      const bucket = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
      // 同一张卡片、同一方向扇区、同一视觉朝向（箭头向外 / 指向本卡）的提示合并；
      // 朝向相反的连线（例如原料 in 与产物 out）不会混在同一个箭头里。
      const key = `${visibleKey}|${bucket}|${link.arrowOutward ? 'outward' : 'inward'}`;
      let entry = groups.get(key);
      if (!entry) {
        entry = {
          holder: link.visible,
          card,
          targets: [],
          sin: 0,
          cos: 0,
          bucket,
          arrowOutward: link.arrowOutward,
        };
        groups.set(key, entry);
      }
      entry.targets.push(target);
      entry.sin += dy;
      entry.cos += dx;
    }
    const indicators: CollapsedIndicatorView[] = [];
    for (const [key, entry] of groups.entries()) {
      let angle = Math.atan2(entry.sin, entry.cos);
      if (!Number.isFinite(angle)) angle = entry.bucket * (Math.PI / 4);
      const dirX = Math.cos(angle);
      const dirY = Math.sin(angle);
      const size = cardSize(entry.card.type);
      const hx = entry.card.x + size.w / 2;
      const hy = entry.card.y + size.h / 2;
      const edgeX = Math.abs(dirX) > 1e-6 ? size.w / 2 / Math.abs(dirX) : Number.POSITIVE_INFINITY;
      const edgeY = Math.abs(dirY) > 1e-6 ? size.h / 2 / Math.abs(dirY) : Number.POSITIVE_INFINITY;
      const edge = Math.min(edgeX, edgeY);
      const gap = 6;
      const arrowLength = 18;
      const badgeGap = 4;
      const badgeRadius = 11;
      const arrowDistance = edge + gap + arrowLength / 2;
      const badgeDistance = edge + gap + arrowLength + badgeGap + badgeRadius;
      // 提示箭头沿用正式连线的方向：可见卡片是正式箭头起点时指向隐藏卡片一侧，
      // 是正式箭头终点时旋转 180° 指回可见卡片一侧；位置都保持在隐藏卡片方向。
      const arrowAngle = entry.arrowOutward ? angle : angle + Math.PI;
      indicators.push({
        key,
        holder: entry.holder,
        targets: entry.targets,
        color: cardElementColor(typeByName.get(entry.holder.type), entry.holder.name),
        angle: arrowAngle,
        arrowX: hx + dirX * arrowDistance,
        arrowY: hy + dirY * arrowDistance,
        badgeX: hx + dirX * badgeDistance,
        badgeY: hy + dirY * badgeDistance,
      });
    }
    return indicators;
  }, [cardViews, doc, sheet, typeByName]);

  const arrowBounds = useMemo(() => {
    if (!arrowViews.length) return null;
    const points: Point[] = [];
    for (const view of arrowViews) {
      points.push(view.geometry.start, view.geometry.end, view.geometry.mid);
    }
    return boundsOfPoints(points, 220);
  }, [arrowViews]);

  const selectedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const ref of selection) keys.add(elementRefKey(ref));
    return keys;
  }, [selection]);

  const connectTargetKey =
    connect?.target?.kind === 'element' ? elementRefKey(connect.target.ref) : null;
  const connectGhostType = connect?.target?.kind === 'ghost' ? connect.target.typeName : null;
  const connectSourceKey = connect ? elementRefKey(connect.source) : null;

  const connectPreview = useMemo(() => {
    if (!connect) return null;
    const sourceType = typeByName.get(connect.source.type);
    if (!sourceType) return null;
    const rect = elementRect(sheet, sourceType, connect.source.name);
    if (!rect) return null;
    return buildConnectPreview(rect, connect.point);
  }, [connect, sheet, typeByName]);

  // 右键拖拽时原卡片下方的候选虚影；只依赖连线起点，指针移动不会重算布局。
  const connectSource = connect?.source ?? null;
  const ghostViews = useMemo(() => {
    if (!connectSource) return [];
    const sourceType = typeByName.get(connectSource.type);
    if (!sourceType) return [];
    const rect = elementRect(sheet, sourceType, connectSource.name);
    if (!rect) return [];
    return ghostCardLayout(rect, ghostTypesForCard(doc, sheet, connectSource.type));
  }, [connectSource, doc, sheet, typeByName]);

  const vx = finite(viewport.x, 0);
  const vy = finite(viewport.y, 0);
  const vz = Number.isFinite(viewport.zoom) && Math.abs(viewport.zoom) > 1e-6 ? viewport.zoom : 1;
  const gridBase = vz < 0.55 ? 48 : 24;
  const gridSize = gridBase * vz;
  const dotStyle: CSSProperties = {
    backgroundSize: `${gridSize}px ${gridSize}px`,
    backgroundPosition: `${vx}px ${vy}px`,
  };
  const worldStyle: CSSProperties = {
    transform: `translate(${vx}px, ${vy}px) scale(${vz})`,
  };
  const reducedMotion = usePrefersReducedMotion();
  const showArrowLabels = vz >= ARROW_LABEL_MIN_ZOOM;
  const showArrowFlow = vz >= ARROW_FLOW_MIN_ZOOM && !reducedMotion;
  const showArrowHandles = vz >= ARROW_HANDLE_MIN_ZOOM;
  // 旧版标签规则：宽线（横向间距 >=140 且标签盒不压其他可见卡片）常态显示；
  // 窄线或可能被遮挡的线只在其被选中时显示。
  const labeledArrowViews = showArrowLabels
    ? arrowViews.filter((view) => !view.proxy && (view.wideLabel || view.projectedId === selectedArrowId))
    : [];
  // 代理箭头与普通箭头一样拥有两端自由出入点圆点（仍不可选中 / 删除 / 显示标签）。
  const handleArrowViews = arrowViews;

  const rootClasses = [
    'canvas-root',
    'loom-canvas-root',
    panning ? 'is-panning' : '',
    spaceHeld ? 'is-space' : '',
    connect ? 'is-connecting' : '',
    draggingCard ? 'is-card-dragging' : '',
    draggingDecoration ? 'is-decoration-dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const closeFloating = () => {
    setCreateMenu(null);
    setChooser(null);
  };

  /** 激活一条连线的选择（点 hit / 点标签 / 键盘激活 / 点击手柄共用，幂等）。 */
  const activateArrow = (view: ArrowView) => {
    const arrowId = view.projectedId;
    if (
      selectedArrowIdRef.current === arrowId &&
      selectionRef.current.length === 0 &&
      selectedTableIdsRef.current.length === 0
    ) {
      return;
    }
    closeFloating();
    handlersRef.current.onClearSelection();
    selectedArrowIdRef.current = arrowId;
    handlersRef.current.onSelectArrow(arrowId);
  };

  const clientToRoot = (clientX: number, clientY: number): Point => {
    const rect = rootRef.current?.getBoundingClientRect();
    return {
      x: clientX - (rect ? rect.left : 0),
      y: clientY - (rect ? rect.top : 0),
    };
  };

  const clientToWorld = (clientX: number, clientY: number): Point => {
    const point = clientToRoot(clientX, clientY);
    const vp = viewportRef.current;
    const z = Number.isFinite(vp.zoom) && Math.abs(vp.zoom) > 1e-6 ? vp.zoom : 1;
    return {
      x: (point.x - finite(vp.x, 0)) / z,
      y: (point.y - finite(vp.y, 0)) / z,
    };
  };

  const showTip = (text: string, clientX: number, clientY: number) => {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    // 提示条以自身中心对齐 x；按常见宽度留出半个条宽，避免贴边时被窗口裁掉。
    const half = 96;
    const x = Math.min(Math.max(half, clientX), Math.max(half, width - half));
    const y = Math.min(Math.max(48, clientY + 14), Math.max(48, height - 28));
    if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    setTip({ text, x, y });
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null;
      setTip(null);
    }, 2200);
  };

  /* ── 键盘：空格平移、WASD 连续平移、Esc 取消连线 ─────────── */
  useEffect(() => {
    const stopPanLoop = () => {
      if (panFrameRef.current !== null) {
        cancelAnimationFrame(panFrameRef.current);
        panFrameRef.current = null;
      }
      panPrevRef.current = 0;
      panKeysRef.current.clear();
    };

    const step = (now: number) => {
      const keys = panKeysRef.current;
      if (keys.size === 0) {
        panFrameRef.current = null;
        panPrevRef.current = 0;
        return;
      }
      const previous = panPrevRef.current;
      panPrevRef.current = now;
      const dt = previous === 0 ? 0.016 : Math.min(0.1, Math.max(0, (now - previous) / 1000));
      const distance = PAN_SPEED * dt;
      let dx = 0;
      let dy = 0;
      if (keys.has('left')) dx += distance;
      if (keys.has('right')) dx -= distance;
      if (keys.has('up')) dy += distance;
      if (keys.has('down')) dy -= distance;
      if (dx !== 0 || dy !== 0) {
        const current = viewportRef.current;
        const next: Viewport = {
          x: finite(current.x, 0) + dx,
          y: finite(current.y, 0) + dy,
          zoom: current.zoom,
        };
        // 乐观写入，避免父组件渲染前连续 rAF 用旧视口覆盖位移。
        viewportRef.current = next;
        handlersRef.current.onViewportChange(next);
      }
      panFrameRef.current = requestAnimationFrame(step);
    };

    const startPanLoop = () => {
      if (panFrameRef.current !== null) return;
      panPrevRef.current = 0;
      panFrameRef.current = requestAnimationFrame(step);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // 模态对话框或侧栏设置面板打开时画布快捷键（Esc / Delete / Space / WASD 等）全部让位，
      // 尤其不能让选中有连线时的 Esc 抢先清连线而不关帮助 / 设置 / 插件等模态/面板。
      // 设置面板根是 aside.settings-panel[data-testid="settings-panel"]，没有 aria-modal。
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[aria-modal="true"], .settings-panel, [data-testid="settings-panel"]')
      ) {
        return;
      }
      // 选中连线时：Delete / Backspace 删除这条连线的逻辑引用，Esc 取消选择。
      if (selectedArrowIdRef.current && !isEditableTarget(event.target)) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          selectedArrowIdRef.current = null;
          handlersRef.current.onSelectArrow(null);
          return;
        }
        if (
          (event.key === 'Delete' || event.key === 'Backspace') &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          const arrow = arrowViewsRef.current.find(
            (view) => !view.proxy && view.projectedId === selectedArrowIdRef.current,
          )?.arrow;
          if (arrow) {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            selectedArrowIdRef.current = null;
            handlersRef.current.onSelectArrow(null);
            handlersRef.current.onDeleteReference?.(arrow);
            return;
          }
        }
      }
      if (event.key === 'Escape' && connectActiveRef.current) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const cancel = activeGestureRef.current;
        activeGestureRef.current = null;
        if (cancel) cancel();
        return;
      }
      if (isEditingNow(event.target)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === 'Space' || event.key === ' ') {
        const target = event.target as HTMLElement | null;
        if (target && target.closest('button, a, [role="button"], [role="menuitem"]')) return;
        event.preventDefault();
        if (!spaceRef.current) {
          spaceRef.current = true;
          setSpaceHeld(true);
        }
        return;
      }
      const direction = WASD_KEYS[event.key.toLowerCase()];
      if (!direction) return;
      event.preventDefault();
      if (event.repeat || panKeysRef.current.has(direction)) return;
      panKeysRef.current.add(direction);
      startPanLoop();
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space' || event.key === ' ') {
        if (spaceRef.current) {
          spaceRef.current = false;
          setSpaceHeld(false);
        }
        return;
      }
      const direction = WASD_KEYS[event.key.toLowerCase()];
      if (!direction) return;
      if (panKeysRef.current.delete(direction) && panKeysRef.current.size === 0) {
        stopPanLoop();
      }
    };

    const onBlur = () => {
      if (spaceRef.current) {
        spaceRef.current = false;
        setSpaceHeld(false);
      }
      stopPanLoop();
      const cancel = activeGestureRef.current;
      activeGestureRef.current = null;
      if (cancel) cancel();
    };

    // 捕获阶段监听：Escape 取消连线时能抢在 App 的清空选择之前吞掉事件。
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
      const cancel = activeGestureRef.current;
      activeGestureRef.current = null;
      if (cancel) cancel();
      stopPanLoop();
    };
  }, []);

  /* ── 滚轮：以指针为中心缩放，保持指针下世界点不动 ─────────── */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      // 浮层菜单与可滚动的表格行区域自己处理滚轮，不要缩放画布。
      if (target && target.closest('[data-loom-floating]')) return;
      if (hasScrollableAncestor(target, root)) return;
      event.preventDefault();
      const vp = viewportRef.current;
      const rect = root.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 420 : 1;
      const delta = event.deltaY * unit;
      if (!Number.isFinite(delta) || delta === 0) return;
      const currentZoom = Number.isFinite(vp.zoom) && Math.abs(vp.zoom) > 1e-6 ? vp.zoom : 1;
      const nextZoom = clampZoom(currentZoom * (delta < 0 ? 1.12 : 1 / 1.12));
      if (Math.abs(nextZoom - currentZoom) < 1e-5) return;
      const worldX = (px - finite(vp.x, 0)) / currentZoom;
      const worldY = (py - finite(vp.y, 0)) / currentZoom;
      const next: Viewport = {
        x: px - worldX * nextZoom,
        y: py - worldY * nextZoom,
        zoom: nextZoom,
      };
      viewportRef.current = next;
      handlersRef.current.onViewportChange(next);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(
    () => () => {
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    },
    [],
  );

  /* ── 指针手势：平移 / 框选 / 卡片拖动 / 右键连线 ───────────── */

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const startVp = viewportRef.current;
    const button = event.button;
    let moved = false;
    let settled = false;
    setPanning(true);
    try {
      root.setPointerCapture(pointerId);
    } catch {
      /* 指针已失效时忽略捕获失败 */
    }

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
      setPanning(false);
    };
    const cancel = () => {
      cleanup();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) moved = true;
      if (!moved) return;
      const next: Viewport = {
        x: finite(startVp.x, 0) + dx,
        y: finite(startVp.y, 0) + dy,
        zoom: startVp.zoom,
      };
      viewportRef.current = next;
      handlersRef.current.onViewportChange(next);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasMoved = moved;
      cleanup();
      if (!wasMoved && button === 0) handlersRef.current.onClearSelection();
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const startMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const startX = event.clientX - rect.left;
    const startY = event.clientY - rect.top;
    const pointerId = event.pointerId;
    const vp = viewportRef.current;
    const z = Number.isFinite(vp.zoom) && Math.abs(vp.zoom) > 1e-6 ? vp.zoom : 1;
    const vpx = finite(vp.x, 0);
    const vpy = finite(vp.y, 0);
    let moved = false;
    let settled = false;
    try {
      root.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }

    const hitSelection = (
      currentX: number,
      currentY: number,
    ): { refs: ElementRef[]; tableIds: string[] } => {
      const left = Math.min(startX, currentX);
      const top = Math.min(startY, currentY);
      const right = Math.max(startX, currentX);
      const bottom = Math.max(startY, currentY);
      const worldLeft = (left - vpx) / z;
      const worldTop = (top - vpy) / z;
      const worldRight = (right - vpx) / z;
      const worldBottom = (bottom - vpy) / z;
      const currentDoc = docRef.current;
      const currentSheet = sheetRef.current;
      const map = new Map<string, EnumType>();
      for (const type of currentDoc.types) map.set(type.name, type);
      const refs: ElementRef[] = [];
      for (const ref of visibleElementRefs(currentDoc, currentSheet)) {
        // 框选不命中被收起容器隐藏的元素（它们不可见，不能在画布上被选中）。
        if (hiddenMembers.elementKeys.has(elementRefKey(ref))) continue;
        const type = map.get(ref.type);
        if (!type) continue;
        const box = elementRect(currentSheet, type, ref.name);
        if (!box) continue;
        if (
          box.x < worldRight &&
          box.x + box.w > worldLeft &&
          box.y < worldBottom &&
          box.y + box.h > worldTop
        ) {
          refs.push(ref);
        }
      }
      const tableIds: string[] = [];
      for (const table of currentSheet.tables) {
        if (hiddenMembers.tableIds.has(table.id)) continue;
        const type = map.get(table.enumType);
        if (!type) continue;
        const box = tableRect(table, type);
        if (
          box.x < worldRight &&
          box.x + box.w > worldLeft &&
          box.y < worldBottom &&
          box.y + box.h > worldTop
        ) {
          tableIds.push(table.id);
        }
      }
      return { refs, tableIds };
    };

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (root.hasPointerCapture(pointerId)) root.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
      setMarquee(null);
    };
    const cancel = () => {
      cleanup();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const currentX = ev.clientX - rect.left;
      const currentY = ev.clientY - rect.top;
      if (!moved && Math.hypot(currentX - startX, currentY - startY) < DRAG_THRESHOLD) return;
      moved = true;
      setMarquee({
        left: Math.min(startX, currentX),
        top: Math.min(startY, currentY),
        width: Math.abs(currentX - startX),
        height: Math.abs(currentY - startY),
      });
      const hit = hitSelection(currentX, currentY);
      handlersRef.current.onMarqueeSelect(hit.refs, hit.tableIds);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasMoved = moved;
      cleanup();
      if (!wasMoved) handlersRef.current.onClearSelection();
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const startCardDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    dragRefs: ElementRef[],
    collapseOnClick: ElementRef | null,
  ) => {
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const vp = viewportRef.current;
    const z = Number.isFinite(vp.zoom) && Math.abs(vp.zoom) > 1e-6 ? vp.zoom : 1;
    const sheetNow = sheetRef.current;
    const bases: Array<{ ref: ElementRef; x: number; y: number }> = [];
    for (const ref of dragRefs) {
      const visible = sheetNow.visible[ref.type];
      if (!Array.isArray(visible) || !visible.includes(ref.name)) continue;
      const point = sheetNow.positions[ref.type]?.[ref.name];
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      bases.push({ ref, x: point.x, y: point.y });
    }
    if (!bases.length) return;
    // 卡片/表格混选后拖动卡片时，让已选表格跟着走同样的世界坐标位移。
    const tableBases = selectedTableIdsRef.current
      .map((id) => sheetNow.tables.find((table) => table.id === id))
      .filter((table): table is NonNullable<typeof table> => Boolean(table))
      .map((table) => ({ id: table.id, x: table.x, y: table.y }));

    let started = false;
    let settled = false;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
      setDraggingCard(false);
    };
    // 对象位置落定（R3）：本次实际参与的卡片 + 随拖的已选表格；须在 onEndTransient 之前写入快照。
    const settleDrag = () => {
      handlersRef.current.onSettleContainerMembership({
        elements: bases.map((base) => base.ref),
        tableIds: tableBases.map((table) => table.id),
      });
    };
    const endDrag = () => {
      settleDrag();
      handlersRef.current.onEndTransient();
    };
    const cancel = () => {
      const wasStarted = started;
      cleanup();
      if (wasStarted) endDrag();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
        started = true;
        setDraggingCard(true);
        handlersRef.current.onBeginTransient();
      }
      const worldDx = dx / z;
      const worldDy = dy / z;
      const updates: ElementPositionUpdate[] = bases.map((base) => ({
        type: base.ref.type,
        name: base.ref.name,
        x: roundTenth(base.x + worldDx),
        y: roundTenth(base.y + worldDy),
      }));
      handlersRef.current.onMoveElements(updates);
      for (const table of tableBases) {
        handlersRef.current.onMoveTable(
          table.id,
          roundTenth(table.x + worldDx),
          roundTenth(table.y + worldDy),
        );
      }
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) {
        endDrag();
      } else if (collapseOnClick) {
        // 没有拖动的一次点击：把多选收敛到被点的这张卡（符合单选语义）。
        handlersRef.current.onSelectElements([collapseOnClick], 'replace');
      }
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) endDrag();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const findConnectTarget = (
    clientX: number,
    clientY: number,
    source: ElementRef,
  ): ConnectTarget | null => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    if (!el) return null;
    const ghostEl = el.closest('[data-loom-ghost-type]') as HTMLElement | null;
    if (ghostEl) {
      const ghostType = ghostEl.getAttribute('data-loom-ghost-type');
      if (!ghostType) return null;
      // 防御性校验：只有仍属于本次候选、且当前页未隐藏的类型才算命中。
      const candidates = ghostTypesForCard(docRef.current, sheetRef.current, source.type);
      if (!candidates.some((type) => type.name === ghostType)) return null;
      return { kind: 'ghost', typeName: ghostType };
    }
    if (el.closest('[data-loom-table]')) return null;
    const cardEl = el.closest('[data-loom-card]') as HTMLElement | null;
    if (!cardEl) return null;
    const typeName = cardEl.getAttribute('data-element-type');
    const name = cardEl.getAttribute('data-element-name');
    if (!typeName || !name) return null;
    if (typeName === source.type && name === source.name) return null;
    const type = getType(docRef.current, typeName);
    if (
      !type ||
      !isTypeVisibleOnSheet(sheetRef.current, typeName) ||
      !hasOwn(type.elements, name)
    ) {
      return null;
    }
    const point = sheetRef.current.positions[typeName]?.[name];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    return { kind: 'element', ref: { type: typeName, name } };
  };

  const resolveReferenceDrop = (
    source: ElementRef,
    target: ElementRef,
    clientX: number,
    clientY: number,
  ) => {
    let writes: ReferenceWrite[] = [];
    try {
      writes = listReferenceWrites(docRef.current, source, target);
    } catch {
      writes = [];
    }
    if (!writes.length) {
      showTip(t('没有可对应的选择字段'), clientX, clientY);
      return;
    }
    const picked = pickReferenceWrites(writes);
    if (picked.auto) {
      handlersRef.current.onApplyReferenceWrite(picked.auto);
      return;
    }
    if (picked.options.length) {
      setChooser({ writes: picked.options, source, target, screen: { x: clientX, y: clientY } });
    }
  };

  /** 松手落在卡片虚影上：交给 App 创建该类型卡片并写入引用。 */
  const resolveGhostDrop = (source: ElementRef, ghostType: string, clientX: number, clientY: number) => {
    const result = handlersRef.current.onQuickCreateFromGhost(source, ghostType);
    if (!result.ok) return;
    // 多个同级引用写入：新卡片已提交，由画布弹出引用选择菜单落笔。
    if (result.created && result.pendingWrites && result.pendingWrites.length > 0) {
      setChooser({
        writes: result.pendingWrites,
        source,
        target: result.created,
        screen: { x: clientX, y: clientY },
      });
    }
  };

  const startConnect = (event: ReactPointerEvent<HTMLDivElement>, source: ElementRef) => {
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const sourceType = getType(docRef.current, source.type);
    if (!sourceType) return;
    const rect = elementRect(sheetRef.current, sourceType, source.name);
    if (!rect) return;

    const startWorld: Point = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    let latestTarget: ConnectTarget | null = null;
    let settled = false;
    setCreateMenu(null);
    setChooser(null);
    setConnect({ source, point: startWorld, target: null });
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
      connectActiveRef.current = false;
      setConnect(null);
    };
    const cancel = () => {
      cleanup();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const point = clientToWorld(ev.clientX, ev.clientY);
      const target = findConnectTarget(ev.clientX, ev.clientY, source);
      latestTarget = target;
      setConnect({ source, point, target });
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const target = findConnectTarget(ev.clientX, ev.clientY, source) ?? latestTarget;
      cleanup();
      if (!target) return;
      if (target.kind === 'ghost') {
        resolveGhostDrop(source, target.typeName, ev.clientX, ev.clientY);
      } else {
        resolveReferenceDrop(source, target.ref, ev.clientX, ev.clientY);
      }
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  /**
   * 拖动连线一端的自由出入点：吸附到对应卡片四边里最近的一条边上。
   * 拖动中只做瞬态更新，松手后由 App 的 onEndTransient 并入一次撤销。
   */
  const startArrowAnchorDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    view: ArrowView,
    requestedEnd: 'source' | 'target',
  ) => {
    if (event.button !== 0 || spaceRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    const arrowId = view.projectedId;
    // 两张卡片挨得很近时两端 24px 命中圆会重叠，事件可能落在另一端的按钮上。
    // 指针若明显更靠近另一端圆点（且在其命中半径内），按最近的端点开始拖动。
    const vpNow = viewportRef.current;
    const zoomNow =
      Number.isFinite(vpNow.zoom) && Math.abs(vpNow.zoom) > 1e-6 ? vpNow.zoom : 1;
    const pointerWorld = clientToWorld(event.clientX, event.clientY);
    const selfPoint = requestedEnd === 'source' ? view.geometry.start : view.geometry.end;
    const otherEnd: 'source' | 'target' = requestedEnd === 'source' ? 'target' : 'source';
    const otherPoint = otherEnd === 'source' ? view.geometry.start : view.geometry.end;
    const otherDistance = Math.hypot(pointerWorld.x - otherPoint.x, pointerWorld.y - otherPoint.y);
    const selfDistance = Math.hypot(pointerWorld.x - selfPoint.x, pointerWorld.y - selfPoint.y);
    const end = otherDistance < selfDistance && otherDistance <= 13 / zoomNow ? otherEnd : requestedEnd;
    // 无拖动的点击把「已固定」的端点清回自动位置；以 pointerdown 时的快照为准，
    // 拖动过程中的瞬态写入不影响判定。两端命中重叠时 end 已按指针更近的一侧确定。
    const hadCustomAnchor = Boolean(sheetRef.current.arrowAnchors?.[arrowId]?.[end]);
    const rect = end === 'source' ? view.fromRect : view.toRect;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
    };
    const cancel = () => {
      const wasMoved = moved;
      cleanup();
      if (wasMoved) handlersRef.current.onEndTransient();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 2) return;
      if (!moved) {
        moved = true;
        handlersRef.current.onBeginTransient();
      }
      const worldPoint = clientToWorld(ev.clientX, ev.clientY);
      handlersRef.current.onMoveArrowAnchor(arrowId, end, nearestAnchorOnRect(rect, worldPoint));
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasMoved = moved;
      cleanup();
      if (wasMoved) {
        handlersRef.current.onEndTransient();
        return;
      }
      if (hadCustomAnchor) {
        // 已拖过的端点：无拖动点击 = 取消固定，恢复自动默认出入点。
        // 不选中连线、不打开右栏，也不触发画布 pan / 创建菜单。
        handlersRef.current.onResetArrowAnchor?.(arrowId, end);
        return;
      }
      // 没有拖动的点击：像点击命中的连线一样选中它（短连线两端手柄的
      // 24px 透明命中区会覆盖整段线，这里保证点到手柄同样能打开连线详情）。
      activateArrow(view);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasMoved = moved;
      cleanup();
      if (wasMoved) handlersRef.current.onEndTransient();
    };
    const onBlur = () => {
      const wasMoved = moved;
      cleanup();
      if (wasMoved) handlersRef.current.onEndTransient();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
  };

  /* ── 装饰（文本框 / 容器 / 形状）：选中、拖动（容器带动成员）、缩放 ── */

  interface ContainerMemberBases {
    elements: Array<{ type: string; name: string; x: number; y: number }>;
    tables: Array<{ id: string; x: number; y: number }>;
    textBoxes: Array<{ id: string; x: number; y: number }>;
    shapes: Array<{ id: string; x: number; y: number }>;
  }

  /** 拖动真正开始时抓取容器成员快照（卡片位置、表格、文本框、形状的起始坐标）。 */
  const captureContainerMembers = (containerId: string): ContainerMemberBases => {
    const currentDoc = docRef.current;
    const currentSheet = sheetRef.current;
    const members = containerMembers(currentDoc, currentSheet, containerId);
    const elements: ContainerMemberBases['elements'] = [];
    for (const member of members.elements) {
      const point = currentSheet.positions[member.type]?.[member.name];
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      elements.push({ type: member.type, name: member.name, x: point.x, y: point.y });
    }
    const tables: ContainerMemberBases['tables'] = [];
    for (const id of members.tableIds) {
      const table = currentSheet.tables.find((item) => item.id === id);
      if (table) tables.push({ id, x: table.x, y: table.y });
    }
    const textBoxes: ContainerMemberBases['textBoxes'] = [];
    for (const id of members.textBoxIds) {
      const textBox = currentSheet.textBoxes.find((item) => item.id === id);
      if (textBox) textBoxes.push({ id, x: textBox.x, y: textBox.y });
    }
    const shapes: ContainerMemberBases['shapes'] = [];
    for (const id of members.shapeIds) {
      const shape = currentSheet.shapes.find((item) => item.id === id);
      if (shape) shapes.push({ id, x: shape.x, y: shape.y });
    }
    return { elements, tables, textBoxes, shapes };
  };

  const startDecorationResize = (
    event: ReactPointerEvent<HTMLButtonElement>,
    ref: DecorationRef,
    start: {
      x: number;
      y: number;
      w: number;
      h: number;
      limits: { w: { min: number; max: number }; h: { min: number; max: number } };
    },
    direction: ResizeDirection,
  ) => {
    if (event.button !== 0 || spaceRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const vp = viewportRef.current;
    const z = Number.isFinite(vp.zoom) && Math.abs(vp.zoom) > 1e-6 ? vp.zoom : 1;
    // 读取一次当前对象的 lockAspect（拖动过程中不变）；起始宽高异常时按未锁定处理，避免除零。
    const current =
      ref.kind === 'text-box'
        ? sheetRef.current.textBoxes.find((t) => t.id === ref.id)
        : ref.kind === 'container'
          ? sheetRef.current.containers.find((c) => c.id === ref.id)
          : sheetRef.current.shapes.find((s) => s.id === ref.id);
    const lockedAspect =
      current?.lockAspect === true &&
      Number.isFinite(start.w) &&
      start.w > 0 &&
      Number.isFinite(start.h) &&
      start.h > 0;
    let started = false;
    let settled = false;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
      setDraggingDecoration(false);
    };
    const cancel = () => {
      const wasStarted = started;
      cleanup();
      // 容器拖拽缩放结束：先按新矩形落定成员（R4），再结束事务。
      if (wasStarted) {
        if (ref.kind === 'container') handlersRef.current.onSettleContainerResize(ref.id);
        handlersRef.current.onEndTransient();
      }
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
        started = true;
        setDraggingDecoration(true);
        handlersRef.current.onBeginTransient();
      }
      const worldDx = dx / z;
      const worldDy = dy / z;
      const hasE = direction.includes('e');
      const hasW = direction.includes('w');
      const hasS = direction.includes('s');
      const hasN = direction.includes('n');
      let x = start.x;
      let y = start.y;
      let w = start.w;
      let h = start.h;
      if (lockedAspect) {
        // 锁定宽高比：按比例缩放，宽高同时变化。
        const w0 = start.w;
        const h0 = start.h;
        const { min: minW, max: maxW } = start.limits.w;
        const { min: minH, max: maxH } = start.limits.h;
        // 同时满足宽、高 limits 的 scale 可行区间。
        const scaleMin = Math.max(minW / w0, minH / h0);
        const scaleMax = Math.min(maxW / w0, maxH / h0);
        const clampScale = (value: number): number => {
          if (!Number.isFinite(value)) return 1;
          // 起止尺寸正常情况下 1 必在区间内；区间为空（异常数据）时回退到 1，最后再按 limits 兜底。
          if (!(scaleMin <= scaleMax)) return 1;
          return Math.min(scaleMax, Math.max(scaleMin, value));
        };
        let rawScale: number;
        if ((hasE || hasW) && (hasS || hasN)) {
          // 角手柄：取变化幅度更大的轴决定比例（drawio 风格）。
          const candW = hasE ? w0 + worldDx : w0 - worldDx;
          const candH = hasS ? h0 + worldDy : h0 - worldDy;
          const scaleW = candW / w0;
          const scaleH = candH / h0;
          rawScale = Math.abs(scaleW - 1) >= Math.abs(scaleH - 1) ? scaleW : scaleH;
        } else if (hasE || hasW) {
          // 仅左右边：宽度候选决定比例，高度随之变化（顶端固定，y 不变）。
          rawScale = (hasE ? w0 + worldDx : w0 - worldDx) / w0;
        } else {
          // 仅上下边：高度候选决定比例，宽度随之变化（左侧固定，x 不变）。
          rawScale = (hasS ? h0 + worldDy : h0 - worldDy) / h0;
        }
        const scale = clampScale(rawScale);
        // roundTenth 后再按 limits 夹一次，保证不越界（limits 为 0.1 的整数倍，正常情况下不破坏比例）。
        w = Math.min(maxW, Math.max(minW, roundTenth(w0 * scale)));
        h = Math.min(maxH, Math.max(minH, roundTenth(h0 * scale)));
        // 拖西侧边时右边界固定：x 随新宽度同步移动；拖北侧边时下边界固定：y 随新高度同步移动。
        if (hasW) x = roundTenth(start.x + (w0 - w));
        if (hasN) y = roundTenth(start.y + (h0 - h));
      } else {
        // 未锁定宽高比：保持原有 8 方向独立缩放逻辑。
        if (hasE || hasW) {
          w = Math.min(
            start.limits.w.max,
            Math.max(start.limits.w.min, roundTenth(hasE ? start.w + worldDx : start.w - worldDx)),
          );
          // 拖西侧边时右边界固定：x 随新宽度同步移动。
          if (hasW) x = roundTenth(start.x + (start.w - w));
        }
        if (hasS || hasN) {
          h = Math.min(
            start.limits.h.max,
            Math.max(start.limits.h.min, roundTenth(hasN ? start.h - worldDy : start.h + worldDy)),
          );
          // 拖北侧边时下边界固定：y 随新高度同步移动。
          if (hasN) y = roundTenth(start.y + (start.h - h));
        }
      }
      if (ref.kind === 'text-box') handlersRef.current.onUpdateTextBox(ref.id, { x, y, w, h });
      else if (ref.kind === 'shape') handlersRef.current.onUpdateShape(ref.id, { x, y, w, h });
      else handlersRef.current.onUpdateContainer(ref.id, { x, y, w, h });
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) {
        if (ref.kind === 'container') handlersRef.current.onSettleContainerResize(ref.id);
        handlersRef.current.onEndTransient();
      }
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) {
        if (ref.kind === 'container') handlersRef.current.onSettleContainerResize(ref.id);
        handlersRef.current.onEndTransient();
      }
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const startDecorationDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    ref: DecorationRef,
    start: { x: number; y: number },
  ) => {
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const vp = viewportRef.current;
    const z = Number.isFinite(vp.zoom) && Math.abs(vp.zoom) > 1e-6 ? vp.zoom : 1;
    let started = false;
    let settled = false;
    let members: ContainerMemberBases | null = null;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      if (activeGestureRef.current === cancel) activeGestureRef.current = null;
      setDraggingDecoration(false);
    };
    // 文本框 / 形状拖动结束：按落定位置应用 R3；容器拖动不带成员落定（R5），沿用逐帧位移。
    const endDrag = () => {
      if (ref.kind === 'text-box') handlersRef.current.onSettleContainerMembership({ textBoxIds: [ref.id] });
      else if (ref.kind === 'shape') handlersRef.current.onSettleContainerMembership({ shapeIds: [ref.id] });
      handlersRef.current.onEndTransient();
    };
    const cancel = () => {
      const wasStarted = started;
      cleanup();
      if (wasStarted) endDrag();
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
        started = true;
        setDraggingDecoration(true);
        handlersRef.current.onBeginTransient();
        if (ref.kind === 'container') members = captureContainerMembers(ref.id);
      }
      const worldDx = dx / z;
      const worldDy = dy / z;
      const nextX = roundTenth(start.x + worldDx);
      const nextY = roundTenth(start.y + worldDy);
      if (ref.kind === 'text-box') {
        handlersRef.current.onUpdateTextBox(ref.id, { x: nextX, y: nextY });
        return;
      }
      if (ref.kind === 'shape') {
        handlersRef.current.onUpdateShape(ref.id, { x: nextX, y: nextY });
        return;
      }
      handlersRef.current.onUpdateContainer(ref.id, { x: nextX, y: nextY });
      if (!members) return;
      if (members.elements.length) {
        const updates: ElementPositionUpdate[] = members.elements.map((base) => ({
          type: base.type,
          name: base.name,
          x: roundTenth(base.x + worldDx),
          y: roundTenth(base.y + worldDy),
        }));
        handlersRef.current.onMoveElements(updates);
      }
      for (const table of members.tables) {
        handlersRef.current.onMoveTable(
          table.id,
          roundTenth(table.x + worldDx),
          roundTenth(table.y + worldDy),
        );
      }
      for (const textBox of members.textBoxes) {
        handlersRef.current.onUpdateTextBox(textBox.id, {
          x: roundTenth(textBox.x + worldDx),
          y: roundTenth(textBox.y + worldDy),
        });
      }
      for (const shape of members.shapes) {
        handlersRef.current.onUpdateShape(shape.id, {
          x: roundTenth(shape.x + worldDx),
          y: roundTenth(shape.y + worldDy),
        });
      }
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) endDrag();
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) endDrag();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const handleDecorationPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    ref: DecorationRef,
    start: { x: number; y: number },
  ) => {
    if (spaceRef.current) return; // 交给根节点做平移
    if (event.button === 2) {
      event.preventDefault();
      event.stopPropagation();
      if (ref.kind === 'container') {
        // 容器空白 / 标题区右键 = 右键空白：在指针处打开创建菜单；容器内卡片 / 表格等在上层先拦截。
        closeFloating();
        setChooser(null);
        setCreateMenu({
          screen: { x: event.clientX, y: event.clientY },
          world: clientToWorld(event.clientX, event.clientY),
        });
      } else {
        // 文本框 / 形状上右键不弹创建菜单。
        closeFloating();
      }
      return;
    }
    if (event.button !== 0) return;
    event.stopPropagation();
    closeFloating();
    if (selectedArrowIdRef.current) {
      selectedArrowIdRef.current = null;
      handlersRef.current.onSelectArrow(null);
    }
    handlersRef.current.onSelectDecoration(ref);
    startDecorationDrag(event, ref, start);
  };

  const handleCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>, ref: ElementRef) => {
    if (selectedArrowIdRef.current) {
      selectedArrowIdRef.current = null;
      handlersRef.current.onSelectArrow(null);
    }
    if (spaceRef.current) return; // 交给根节点做平移
    if (event.button === 2) {
      event.preventDefault();
      event.stopPropagation();
      startConnect(event, ref);
      return;
    }
    if (event.button !== 0) return;
    event.stopPropagation();
    closeFloating();
    const current = selectionRef.current;
    const already = current.some((item) => sameElementRef(item, ref));
    if (event.shiftKey) {
      handlersRef.current.onSelectElements([ref], 'toggle');
      return;
    }
    let dragRefs: ElementRef[];
    let collapseOnClick: ElementRef | null = null;
    if (already) {
      dragRefs = current.slice();
      if (current.length > 1) collapseOnClick = ref;
    } else {
      handlersRef.current.onSelectElements([ref], 'replace');
      dragRefs = [ref];
    }
    startCardDrag(event, dragRefs, collapseOnClick);
  };

  const handleRootPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target && target.closest('[data-loom-floating]')) return;
    if (selectedArrowIdRef.current) {
      selectedArrowIdRef.current = null;
      handlersRef.current.onSelectArrow(null);
    }
    // 空态提示层里的按钮自己处理点击；右键则落回画布创建菜单。
    if (target && target.closest('.empty-state') && event.button !== 2) return;
    const interactive = Boolean(
      target &&
        (target.closest('[data-loom-card]') ||
          target.closest('[data-loom-table]') ||
          target.closest('[data-loom-decoration]')),
    );
    const space = spaceRef.current;
    if (interactive && !space && event.button !== 1) return;
    if (event.button === 2) {
      event.preventDefault();
      closeFloating();
      setChooser(null);
      setCreateMenu({
        screen: { x: event.clientX, y: event.clientY },
        world: clientToWorld(event.clientX, event.clientY),
      });
      return;
    }
    if (event.button !== 0 && event.button !== 1) return;
    closeFloating();
    if (event.button === 0 && event.shiftKey && !space) {
      event.preventDefault();
      startMarquee(event);
      return;
    }
    if (event.button === 1) event.preventDefault();
    startPan(event);
  };

  const handlePickCreateCard = (typeName: string) => {
    const menu = createMenu;
    setCreateMenu(null);
    if (menu) handlersRef.current.onRequestCreateElement(typeName, menu.world);
  };

  const handlePickCreateTable = (typeName: string) => {
    const menu = createMenu;
    setCreateMenu(null);
    if (menu) handlersRef.current.onRequestCreateTable(typeName, menu.world);
  };

  const handlePickCreateShape = (kind: ShapeKind) => {
    const menu = createMenu;
    setCreateMenu(null);
    if (menu) handlersRef.current.onRequestCreateShape(kind, menu.world);
  };

  const handlePickCreateTextBox = () => {
    const menu = createMenu;
    setCreateMenu(null);
    if (menu) handlersRef.current.onRequestCreateTextBox(menu.world);
  };

  const handlePickCreateContainer = () => {
    const menu = createMenu;
    setCreateMenu(null);
    if (menu) handlersRef.current.onRequestCreateContainer(menu.world);
  };

  const handlePickReference = (write: ReferenceWrite) => {
    setChooser(null);
    handlersRef.current.onApplyReferenceWrite(write);
  };

  const handleTableMove = (tableId: string, x: number, y: number): void => {
    const currentSheet = sheetRef.current;
    const activeTable = currentSheet.tables.find((table) => table.id === tableId);
    if (!activeTable) return;
    const dx = x - activeTable.x;
    const dy = y - activeTable.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
    const selected = selectedTableIdsRef.current;
    const ids = selected.includes(tableId) ? selected : [tableId];
    const cardUpdates: ElementPositionUpdate[] = [];
    for (const ref of selectionRef.current) {
      const point = currentSheet.positions[ref.type]?.[ref.name];
      const isVisible =
        isTypeVisibleOnSheet(currentSheet, ref.type) &&
        isElementVisibleOnSheet(currentSheet, ref);
      if (!point || !isVisible) continue;
      cardUpdates.push({
        type: ref.type,
        name: ref.name,
        x: roundTenth(point.x + dx),
        y: roundTenth(point.y + dy),
      });
    }
    for (const id of ids) {
      const table = currentSheet.tables.find((entry) => entry.id === id);
      if (!table) continue;
      handlersRef.current.onMoveTable(id, roundTenth(table.x + dx), roundTenth(table.y + dy));
    }
    if (cardUpdates.length) handlersRef.current.onMoveElements(cardUpdates);
  };

  return (
    <div
      ref={rootRef}
      className={rootClasses}
      data-testid="canvas"
      onPointerDown={handleRootPointerDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="canvas-ambient" aria-hidden="true" />
      <div className="canvas-dots" style={dotStyle} aria-hidden="true" />

      {emptyView}

      {marquee && (
        <div
          className="marquee-box"
          style={{
            left: marquee.left,
            top: marquee.top,
            width: marquee.width,
            height: marquee.height,
          }}
          aria-hidden="true"
        />
      )}

      <div className="world" style={worldStyle}>
        {/* 底层：容器（先渲染，卡片 / 表格等自然浮在容器上方）。 */}
        {sheet.containers.map((container) => {
          const ref: DecorationRef = { kind: 'container', id: container.id };
          const selected =
            selectedDecoration?.kind === 'container' && selectedDecoration.id === container.id;
          const collapsed = container.collapsed === true;
          return (
            <ContainerCard
              key={`container:${container.id}`}
              container={container}
              selected={selected}
              collapsed={collapsed}
              thumbnails={collapsed ? containerThumbs.get(container.id) ?? [] : []}
              onPointerDown={(event) =>
                handleDecorationPointerDown(event, ref, { x: container.x, y: container.y })
              }
              onResizePointerDown={(event, direction) =>
                startDecorationResize(
                  event,
                  ref,
                  {
                    x: container.x,
                    y: container.y,
                    w: container.w,
                    h: container.h,
                    limits: CONTAINER_LIMITS,
                  },
                  direction,
                )
              }
              onToggleCollapse={(id, next) =>
                handlersRef.current.onToggleContainerCollapsed(id, next)
              }
            />
          );
        })}

        {/* 形状层。 */}
        {sheet.shapes.filter((shape) => !hiddenMembers.shapeIds.has(shape.id)).map((shape) => {
          const ref: DecorationRef = { kind: 'shape', id: shape.id };
          const selected = selectedDecoration?.kind === 'shape' && selectedDecoration.id === shape.id;
          return (
            <ShapeView
              key={`shape:${shape.id}`}
              shape={shape}
              selected={selected}
              onPointerDown={(event) =>
                handleDecorationPointerDown(event, ref, { x: shape.x, y: shape.y })
              }
              onResizePointerDown={(event, direction) =>
                startDecorationResize(
                  event,
                  ref,
                  {
                    x: shape.x,
                    y: shape.y,
                    w: shape.w,
                    h: shape.h,
                    limits: SHAPE_LIMITS,
                  },
                  direction,
                )
              }
            />
          );
        })}

        {/* 文本框层：默认显示 Markdown 渲染结果，双击进入框内源码编辑。 */}
        {sheet.textBoxes
          .filter((textBox) => !hiddenMembers.textBoxIds.has(textBox.id))
          .map((textBox) => {
            const ref: DecorationRef = { kind: 'text-box', id: textBox.id };
            const selected =
              selectedDecoration?.kind === 'text-box' && selectedDecoration.id === textBox.id;
            return (
              <TextBoxCard
                key={`textbox:${textBox.id}`}
                textBox={textBox}
                selected={selected}
                onPointerDown={(event) =>
                  handleDecorationPointerDown(event, ref, { x: textBox.x, y: textBox.y })
                }
                onResizePointerDown={(event, direction) =>
                  startDecorationResize(
                    event,
                    ref,
                    {
                      x: textBox.x,
                      y: textBox.y,
                      w: textBox.w,
                      h: textBox.h,
                      limits: TEXT_BOX_LIMITS,
                    },
                    direction,
                  )
                }
                onEditTextBox={(id, patch) => handlersRef.current.onEditTextBox(id, patch)}
              />
            );
          })}

        {arrowViews.length > 0 && arrowBounds && (
          <svg
            className="loom-arrows-svg edges-svg"
            style={{ left: arrowBounds.x, top: arrowBounds.y }}
            width={arrowBounds.w}
            height={arrowBounds.h}
            viewBox={`${arrowBounds.x} ${arrowBounds.y} ${arrowBounds.w} ${arrowBounds.h}`}
            aria-hidden="true"
          >
            {arrowViews.map((view) => {
              const selected = selectedArrowId === view.projectedId;
              const fromElement = view.from.kind === 'element' ? view.from.ref : null;
              const toElement = view.to.kind === 'element' ? view.to.ref : null;
              return (
                <g
                  key={view.key}
                  className={`loom-arrow-group edge-group${selected ? ' is-selected' : ''}`}
                  data-testid="reference-arrow"
                  data-arrow-id={view.projectedId}
                  data-edge-id={view.projectedId}
                  data-proxy={view.proxy ? 'true' : undefined}
                  data-proxy-sources={view.proxy ? String(view.sourceCount) : undefined}
                  data-proxy-from-container={view.from.kind === 'container' ? view.from.container.id : undefined}
                  data-proxy-to-container={view.to.kind === 'container' ? view.to.container.id : undefined}
                  data-selected={selected ? 'true' : undefined}
                  data-from-type={fromElement?.type}
                  data-from-name={fromElement?.name}
                  data-to-type={toElement?.type}
                  data-to-name={toElement?.name}
                >
                  <path
                    id={view.safePathId}
                    className="loom-arrow-line edge-line"
                    d={view.geometry.path}
                    stroke={view.color}
                    strokeWidth={selected ? 2.6 : 1.9}
                    opacity={selected ? 1 : 0.78}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    strokeLinecap="round"
                  />
                  <polygon
                    className="loom-arrow-head edge-arrow"
                    points={view.geometry.arrowPoints}
                    fill={view.color}
                    opacity={selected ? 1 : 0.9}
                  />
                  {/* 透明宽命中带：点选连线；代理箭头只可查看详情，选中后 Delete 删除仍只对普通箭头生效。 */}
                  <path
                    className="loom-arrow-hit edge-hit"
                    d={view.geometry.hitPath ?? view.geometry.path}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={18}
                    vectorEffect="non-scaling-stroke"
                    data-testid="reference-arrow-hit"
                    data-arrow-id={view.projectedId}
                    data-edge-id={view.projectedId}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || spaceRef.current) return;
                      event.stopPropagation();
                      activateArrow(view);
                    }}
                    onDoubleClick={(event) => event.stopPropagation()}
                  />
                  {showArrowFlow && (
                    <>
                      <circle className="flow-dot" r={2.7} fill={view.color}>
                        <animateMotion
                          dur={view.flowDuration}
                          begin={view.flowBeginPrimary}
                          repeatCount="indefinite"
                        >
                          <mpath href={`#${view.safePathId}`} />
                        </animateMotion>
                      </circle>
                      <circle className="flow-dot" r={1.9} fill={view.color} opacity={0.55}>
                        <animateMotion
                          dur={view.flowDuration}
                          begin={view.flowBeginSecondary}
                          repeatCount="indefinite"
                        >
                          <mpath href={`#${view.safePathId}`} />
                        </animateMotion>
                      </circle>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        )}

        {labeledArrowViews.length > 0 && (
          <div className="edge-label-layer loom-arrow-labels">
            {labeledArrowViews.map((view) => {
              const selected = selectedArrowId === view.projectedId;
              const localizedName = elementLabelFor(
                doc,
                view.presentation.referenced.type,
                view.presentation.referenced.name,
              );
              const title = t(view.presentation.labelTitleKey, {
                ...view.presentation.labelTitleParams,
                name: localizedName,
              });
              const ariaLabel = t(view.presentation.labelAriaKey, {
                ...view.presentation.labelAriaParams,
                name: localizedName,
              });
              return (
                <button
                  key={view.key}
                  type="button"
                  className={`edge-label edge-label-compact loom-arrow-label${selected ? ' is-selected' : ''}`}
                  style={
                    {
                      left: view.geometry.mid.x,
                      top: view.geometry.mid.y,
                      '--item-color': view.color,
                      '--arrow-color': view.color,
                    } as CSSProperties
                  }
                  title={title}
                  aria-label={ariaLabel}
                  data-testid="edge-label"
                  data-canvas-interactive="edge-label"
                  data-edge-id={view.projectedId}
                  data-arrow-id={view.projectedId}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || spaceRef.current) return;
                    event.stopPropagation();
                    activateArrow(view);
                  }}
                  onClick={(event) => {
                    // 键盘 Enter / Space 激活（以及不支持 pointerdown 的辅助技术）也选中连线；
                    // 鼠标点击已在 pointerdown 幂等激活，这里不会重复切换。
                    if (spaceRef.current) return;
                    event.stopPropagation();
                    activateArrow(view);
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <span className="edge-label-dot" />
                  <span className="edge-label-name">{view.presentation.labelText}</span>
                </button>
              );
            })}
          </div>
        )}

        {cardViews.map((card) => {
          const key = elementRefKey({ type: card.type.name, name: card.name });
          const ref: ElementRef = { type: card.type.name, name: card.name };
          return (
            <ElementCard
              key={card.key}
              doc={doc}
              type={card.type}
              name={card.name}
              position={{ x: card.x, y: card.y }}
              selected={selectedKeys.has(key)}
              multi={selection.length > 1}
              dragging={draggingCard && selectedKeys.has(key)}
              connectSource={connectSourceKey === key}
              connectTarget={connectTargetKey === key}
              projectDir={projectDir}
              onPointerDown={(event) => handleCardPointerDown(event, ref)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onDoubleClick={() => handlersRef.current.onHideCard?.(ref)}
            />
          );
        })}

        {ghostViews.map((ghost) => (
          <GhostCard
            key={`ghost:${ghost.type.name}`}
            type={ghost.type}
            x={ghost.x}
            y={ghost.y}
            w={ghost.w}
            h={ghost.h}
            projectDir={projectDir}
            active={connectGhostType === ghost.type.name}
          />
        ))}

        {sheet.tables.filter((table) => !hiddenMembers.tableIds.has(table.id)).map((table) => {
          const selected = selectedTableIds.includes(table.id);
          return (
            // TableCard 自己按 table.x / table.y 绝对定位（父级 .world 即包含块），
            // 这里不能再加 transform，否则会双重偏移。wrapper 只负责事件边界与命中标记。
            <div
              key={table.id}
              className="loom-table-slot"
              data-loom-table={table.id}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <Suspense fallback={null}>
                <TableCard
                  doc={doc}
                  table={table}
                  selected={selected}
                  onSelect={(mode) => {
                    closeFloating();
                    handlersRef.current.onSelectTable(table.id, mode);
                  }}
                  onBeginTransient={() => handlersRef.current.onBeginTransient()}
                  onMoveTable={(x: number, y: number) => handleTableMove(table.id, x, y)}
                  onEndTransient={() => {
                    // 表格拖动结束：落定本次随拖的表格（选中含该表格则全部选中，否则仅该表格）
                    // 与 handleTableMove 同时移动的当前选中且可见的卡片（R3），再结束事务。
                    const currentSheet = sheetRef.current;
                    const selectedTables = selectedTableIdsRef.current;
                    const tableIds = selectedTables.includes(table.id)
                      ? selectedTables
                      : [table.id];
                    const elements = selectionRef.current.filter(
                      (ref) =>
                        Boolean(currentSheet.positions[ref.type]?.[ref.name]) &&
                        isTypeVisibleOnSheet(currentSheet, ref.type) &&
                        isElementVisibleOnSheet(currentSheet, ref),
                    );
                    handlersRef.current.onSettleContainerMembership({ elements, tableIds });
                    handlersRef.current.onEndTransient();
                  }}
                  onChangeTable={(patch: TablePatch) => handlersRef.current.onChangeTable(table.id, patch)}
                  onDeleteTable={() => handlersRef.current.onDeleteTable(table.id)}
                  onChangeValue={(
                    typeName: string,
                    elementName: string,
                    fieldName: string,
                    value: FieldValue,
                  ) =>
                    handlersRef.current.onChangeValue(typeName, elementName, fieldName, value)
                  }
                  onRevealElement={(ref: ElementRef) => handlersRef.current.onRevealElement(ref)}
                  onOpenFieldSettings={(typeName: string, fieldName?: string) =>
                    handlersRef.current.onOpenFieldSettings?.(typeName, fieldName)
                  }
                  onOpenTypeSettings={(typeName: string) =>
                    handlersRef.current.onOpenTypeSettings?.(typeName)
                  }
                  onCreateTableRow={(insertIndex: number) =>
                    handlersRef.current.onCreateTableRow?.(table.id, insertIndex)
                  }
                />
              </Suspense>
            </div>
          );
        })}

        {collapsedIndicators.map((indicator) => (
          <div
            key={indicator.key}
            className="collapsed-indicator"
            data-testid="collapsed-indicator"
            data-holder-type={indicator.holder.type}
            data-holder-name={indicator.holder.name}
            style={{ '--collapsed-color': indicator.color } as CSSProperties}
          >
            <span
              className="collapsed-arrow"
              data-testid="collapsed-arrow"
              aria-hidden="true"
              style={{
                left: indicator.arrowX,
                top: indicator.arrowY,
                transform: `translate(-50%, -50%) rotate(${indicator.angle}rad)`,
              }}
            />
            <button
              type="button"
              className="collapsed-badge"
              data-testid="hidden-reference-badge"
              data-holder-type={indicator.holder.type}
              data-holder-name={indicator.holder.name}
              data-hidden-count={indicator.targets.length}
              style={{ left: indicator.badgeX, top: indicator.badgeY }}
              title={t('显示被隐藏的 {count} 张引用卡片', { count: indicator.targets.length })}
              aria-label={t('显示被隐藏的 {count} 张引用卡片', { count: indicator.targets.length })}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                handlersRef.current.onRevealHiddenReferences?.(indicator.targets);
              }}
            >
              {indicator.targets.length}
            </button>
          </div>
        ))}

        {showArrowHandles && handleArrowViews.length > 0 && (
          <div className="edge-handle-layer">
            {handleArrowViews.map((view) => {
              const handleNameFor = (end: 'source' | 'target'): string => {
                if (!view.proxy) {
                  return view.presentation.referenced.name || view.arrow.to.name || view.arrow.from.name;
                }
                const endpoint = end === 'source' ? view.from : view.to;
                if (endpoint.kind === 'container') return endpoint.container.title.trim() || t('容器');
                return elementLabelFor(doc, endpoint.ref.type, endpoint.ref.name);
              };
              const dragTitle = t('拖动这个出入点，可沿卡片四边自由移动');
              return (
                <Fragment key={`handle:${view.key}`}>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="edge-handle edge-handle-source"
                    style={
                      {
                        left: view.geometry.start.x,
                        top: view.geometry.start.y,
                        '--item-color': view.color,
                      } as CSSProperties
                    }
                    data-canvas-interactive="edge-handle"
                    data-edge-id={view.projectedId}
                    data-arrow-id={view.projectedId}
                    data-edge-end="source"
                    data-has-custom-anchor={view.hasCustomAnchor.source ? 'true' : 'false'}
                    aria-label={t('连线起点：{name}，拖动可移动出入点', { name: handleNameFor('source') })}
                    title={dragTitle}
                    onPointerDown={(event) => startArrowAnchorDrag(event, view, 'source')}
                    onDoubleClick={(event) => event.stopPropagation()}
                  >
                    <span className="edge-handle-dot" />
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="edge-handle edge-handle-target"
                    style={
                      {
                        left: view.geometry.end.x,
                        top: view.geometry.end.y,
                        '--item-color': view.color,
                      } as CSSProperties
                    }
                    data-canvas-interactive="edge-handle"
                    data-edge-id={view.projectedId}
                    data-arrow-id={view.projectedId}
                    data-edge-end="target"
                    data-has-custom-anchor={view.hasCustomAnchor.target ? 'true' : 'false'}
                    aria-label={t('连线入点：{name}，拖动可移动出入点', { name: handleNameFor('target') })}
                    title={dragTitle}
                    onPointerDown={(event) => startArrowAnchorDrag(event, view, 'target')}
                    onDoubleClick={(event) => event.stopPropagation()}
                  >
                    <span className="edge-handle-dot" />
                  </button>
                </Fragment>
              );
            })}
          </div>
        )}

        {connectPreview && connect && (
          <svg
            className={`loom-connect-svg${connect.target ? ' has-target' : ''}`}
            style={{ left: connectPreview.box.x, top: connectPreview.box.y }}
            width={connectPreview.box.w}
            height={connectPreview.box.h}
            viewBox={`${connectPreview.box.x} ${connectPreview.box.y} ${connectPreview.box.w} ${connectPreview.box.h}`}
            aria-hidden="true"
          >
            <path
              className="loom-connect-line"
              d={connectPreview.path}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeDasharray="6 5"
            />
            <circle
              className="loom-connect-dot"
              cx={connectPreview.end.x}
              cy={connectPreview.end.y}
              r={3.4}
            />
          </svg>
        )}
      </div>

      {createMenu && (
        <CreateMenu
          doc={doc}
          sheet={sheet}
          screen={createMenu.screen}
          onPickCard={handlePickCreateCard}
          onPickTable={handlePickCreateTable}
          onPickShape={handlePickCreateShape}
          onPickTextBox={handlePickCreateTextBox}
          onPickContainer={handlePickCreateContainer}
          onClose={() => setCreateMenu(null)}
        />
      )}

      {chooser && (
        <ReferenceChooser
          doc={doc}
          writes={chooser.writes}
          source={chooser.source}
          target={chooser.target}
          screen={chooser.screen}
          onPick={handlePickReference}
          onClose={() => setChooser(null)}
        />
      )}

      {tip && (
        <div className="loom-canvas-tip" style={{ left: tip.x, top: tip.y }} role="status">
          {tip.text}
        </div>
      )}
    </div>
  );
}
