import {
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
  CommitResult,
  ElementPositionUpdate,
  ElementRef,
  EnumType,
  FieldValue,
  LoomDoc,
  Point,
  Rect,
  ReferenceArrow,
  ReferenceDirection,
  ReferenceWrite,
  SheetMeta,
  TablePatch,
  Viewport,
} from '../types';
import {
  elementRefKey,
  isElementVisibleOnSheet,
  isTypeVisibleOnSheet,
  sameElementRef,
} from '../types';
import { listReferenceWrites } from '../document';
import {
  cardSize,
  clampZoom,
  computeArrowGeometry,
  elementRect,
  sheetHiddenReferenceGroups,
  sheetArrows,
  tableRect,
  visibleElementRefs,
  type ArrowGeometry,
} from '../geometry';
import { getType, typeColor } from '../schema';
import { useT } from '../i18n';
import { CreateMenu } from './CreateMenu';
import { ElementCard } from './ElementCard';
import { ReferenceChooser } from './ReferenceChooser';
import './canvas.css';

const TableCard = lazy(() =>
  import('./TableCard').then((module) => ({ default: module.TableCard })),
);

export interface CanvasProps {
  doc: LoomDoc;
  sheet: SheetMeta;
  viewport: Viewport;
  selection: ElementRef[];
  selectedTableIds: string[];
  onViewportChange(next: Viewport): void;
  onSelectElements(refs: ElementRef[], mode: 'replace' | 'add' | 'toggle'): void;
  onMarqueeSelect(refs: ElementRef[], tableIds: string[]): void;
  onSelectTable(tableId: string | null, mode?: 'replace' | 'toggle'): void;
  onClearSelection(): void;
  onBeginTransient(): void;
  onMoveElements(updates: ElementPositionUpdate[]): void;
  onMoveTable(tableId: string, x: number, y: number): void;
  onEndTransient(): void;
  onApplyReferenceWrite(write: ReferenceWrite): CommitResult;
  onRequestCreateElement(typeName: string, world: Point): void;
  onRequestCreateTable(typeName: string, world: Point): void;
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
/** 低于此缩放时隐藏箭头标签，避免小比例下文字拥挤。 */
const ARROW_LABEL_MIN_ZOOM = 0.42;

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

/** 箭头头部三角形：在终点处按 endAngle 反推底边两点。 */
function arrowHeadPoints(end: Point, angle: number, size = 7): string {
  const back = angle + Math.PI;
  const spread = 0.46;
  const p1x = end.x + Math.cos(back + spread) * size;
  const p1y = end.y + Math.sin(back + spread) * size;
  const p2x = end.x + Math.cos(back - spread) * size;
  const p2y = end.y + Math.sin(back - spread) * size;
  return `${roundHundredth(end.x)},${roundHundredth(end.y)} ${roundHundredth(p1x)},${roundHundredth(p1y)} ${roundHundredth(p2x)},${roundHundredth(p2y)}`;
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
  geometry: ArrowGeometry;
  color: string;
  key: string;
}

interface CollapsedIndicatorView {
  key: string;
  holder: ElementRef;
  targets: ElementRef[];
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
  onViewportChange,
  onSelectElements,
  onMarqueeSelect,
  onSelectTable,
  onClearSelection,
  onBeginTransient,
  onMoveElements,
  onMoveTable,
  onEndTransient,
  onApplyReferenceWrite,
  onRequestCreateElement,
  onRequestCreateTable,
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
    onClearSelection,
    onBeginTransient,
    onMoveElements,
    onMoveTable,
    onEndTransient,
    onApplyReferenceWrite,
    onRequestCreateElement,
    onRequestCreateTable,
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
    onClearSelection,
    onBeginTransient,
    onMoveElements,
    onMoveTable,
    onEndTransient,
    onApplyReferenceWrite,
    onRequestCreateElement,
    onRequestCreateTable,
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
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );
  const [connect, setConnect] = useState<{ source: ElementRef; point: Point; target: ElementRef | null } | null>(
    null,
  );
  /** 当前选中的引用连线 id（与箭头 id 同源：视觉起点 > 视觉终点）。 */
  const [selectedArrowId, setSelectedArrowId] = useState<string | null>(null);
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
  }, [doc, sheet]);

  const arrowViews = useMemo<ArrowView[]>(() => {
    const arrows = sheetArrows(doc, sheet);
    const positioned: Array<{
      arrow: ReferenceArrow;
      fromRect: Rect;
      toRect: Rect;
      toType: EnumType;
    }> = [];
    for (const arrow of arrows) {
      const fromType = typeByName.get(arrow.from.type);
      const toType = typeByName.get(arrow.to.type);
      if (
        !fromType ||
        !toType ||
        !isTypeVisibleOnSheet(sheet, fromType.name) ||
        !isTypeVisibleOnSheet(sheet, toType.name)
      ) {
        continue;
      }
      const fromRect = elementRect(sheet, fromType, arrow.from.name);
      const toRect = elementRect(sheet, toType, arrow.to.name);
      if (!fromRect || !toRect) continue;
      positioned.push({ arrow, fromRect, toRect, toType });
    }
    const pairKeys = new Set(
      positioned.map((entry) => `${elementRefKey(entry.arrow.from)}>${elementRefKey(entry.arrow.to)}`),
    );
    const views: ArrowView[] = [];
    for (const entry of positioned) {
      const { arrow, fromRect, toRect, toType } = entry;
      const reverseKey = `${elementRefKey(arrow.to)}>${elementRefKey(arrow.from)}`;
      // 双向箭头必须传同一个正 offset：几何函数按线段方向应用偏移，同号会自动分居两侧。
      const routingOffset = pairKeys.has(reverseKey) ? ARROW_ROUTING_OFFSET : 0;
      const geometry = computeArrowGeometry(fromRect, toRect, routingOffset);
      views.push({
        arrow,
        geometry,
        color: typeColor(arrow.to.type, toType.builtin),
        key: `${arrow.id}\u0000${arrow.from.type}\u0000${arrow.from.name}\u0000${arrow.to.type}\u0000${arrow.to.name}`,
      });
    }
    return views;
  }, [doc, sheet, typeByName]);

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
      direction: ReferenceDirection;
    }
    const groups = new Map<string, DirectionGroup>();
    for (const group of sheetHiddenReferenceGroups(doc, sheet)) {
      const holderKey = elementRefKey(group.holder);
      const card = cardByKey.get(holderKey);
      if (!card) continue;
      const holderSize = cardSize(card.type);
      const hx = card.x + holderSize.w / 2;
      const hy = card.y + holderSize.h / 2;
      for (const hiddenRef of group.targets) {
        const target = hiddenRef.target;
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
        // 同一张卡片把指向同一方向扇区（8 个方向）的隐藏引用合并成一个带圈数字，
        // 数字表示沿该方向折叠了多少张被引用卡片。
        const bucket = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
        // 同一张卡片、同一方向扇区、同一箭头朝向的隐藏引用合并成一个提示；
        // 朝向不同的引用（例如原料 in 与产物 out）不会混在同一个箭头里。
        const key = `${holderKey}|${bucket}|${hiddenRef.direction}`;
        let entry = groups.get(key);
        if (!entry) {
          entry = {
            holder: group.holder,
            card,
            targets: [],
            sin: 0,
            cos: 0,
            bucket,
            direction: hiddenRef.direction,
          };
          groups.set(key, entry);
        }
        entry.targets.push(target);
        entry.sin += dy;
        entry.cos += dx;
      }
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
      // 提示箭头沿用该引用字段的箭头朝向：
      // out（朝向目标）沿外侧方向指向隐藏卡片一侧；in（朝向自身）旋转 180° 指回引用卡片。
      // 所在位置仍在隐藏卡片的方向（带圈数字贴在隐藏卡片一侧），只统一箭头朝向。
      const arrowAngle = entry.direction === 'in' ? angle + Math.PI : angle;
      indicators.push({
        key,
        holder: entry.holder,
        targets: entry.targets,
        angle: arrowAngle,
        arrowX: hx + dirX * arrowDistance,
        arrowY: hy + dirY * arrowDistance,
        badgeX: hx + dirX * badgeDistance,
        badgeY: hy + dirY * badgeDistance,
      });
    }
    return indicators;
  }, [cardViews, doc, sheet, typeByName]);

  // 文档/页面变化后，已不存在的连线不能继续占着选择态。
  useEffect(() => {
    if (selectedArrowId && !arrowViews.some((view) => view.arrow.id === selectedArrowId)) {
      setSelectedArrowId(null);
    }
  }, [arrowViews, selectedArrowId]);

  // 选中卡片或表格时让连线选择自动让位（与“边缘点击清空卡片选择”互补）。
  useEffect(() => {
    if (selection.length > 0 || selectedTableIds.length > 0) setSelectedArrowId(null);
  }, [selection, selectedTableIds]);

  const arrowBounds = useMemo(() => {
    if (!arrowViews.length) return null;
    const points: Point[] = [];
    for (const view of arrowViews) {
      points.push(view.geometry.start, view.geometry.end, view.geometry.mid);
    }
    return boundsOfPoints(points, 220);
  }, [arrowViews]);

  /**
   * 箭头标签简单避让：标签按世界坐标定位、再反向缩放到屏幕字号。
   * 先粗算其世界尺寸，碰撞时沿纵向交替上下错开，避免示例图里
   * 「×1 / ×2」挤成「×1 2」那样叠在一起。
   */
  const arrowLabels = useMemo(() => {
    const placed: Rect[] = [];
    const zoom = Math.max(0.05, viewport.zoom);
    const labels: Array<{ view: ArrowView; point: Point }> = [];
    for (const view of arrowViews) {
      const text = view.arrow.label;
      if (!text) continue;
      const w = (text.length * 7 + 16) / zoom;
      const h = 20 / zoom;
      let point = { ...view.geometry.label };
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const rect = { x: point.x - w / 2, y: point.y - h / 2, w, h };
        const collides = placed.some(
          (other) =>
            rect.x < other.x + other.w &&
            rect.x + rect.w > other.x &&
            rect.y < other.y + other.h &&
            rect.y + rect.h > other.y,
        );
        if (!collides) {
          placed.push(rect);
          break;
        }
        const step = Math.ceil((attempt + 1) / 2);
        const direction = attempt % 2 === 0 ? 1 : -1;
        point = { x: point.x, y: point.y + direction * step * (h + 4) };
      }
      labels.push({ view, point });
    }
    return labels;
  }, [arrowViews, viewport.zoom]);

  const selectedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const ref of selection) keys.add(elementRefKey(ref));
    return keys;
  }, [selection]);

  const connectTargetKey = connect?.target ? elementRefKey(connect.target) : null;
  const connectSourceKey = connect ? elementRefKey(connect.source) : null;

  const connectPreview = useMemo(() => {
    if (!connect) return null;
    const sourceType = typeByName.get(connect.source.type);
    if (!sourceType) return null;
    const rect = elementRect(sheet, sourceType, connect.source.name);
    if (!rect) return null;
    return buildConnectPreview(rect, connect.point);
  }, [connect, sheet, typeByName]);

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
  const showArrowLabels = vz >= ARROW_LABEL_MIN_ZOOM;
  // 标签在被 scale 的世界层里，反向缩放保持屏幕字号恒定，缩小时仍可读。
  const labelScale = 1 / vz;

  const rootClasses = [
    'canvas-root',
    'loom-canvas-root',
    panning ? 'is-panning' : '',
    spaceHeld ? 'is-space' : '',
    connect ? 'is-connecting' : '',
    draggingCard ? 'is-card-dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const closeFloating = () => {
    setCreateMenu(null);
    setChooser(null);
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
      // 选中连线时：Delete / Backspace 删除这条连线的逻辑引用，Esc 取消选择。
      if (selectedArrowIdRef.current && !isEditableTarget(event.target)) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          setSelectedArrowId(null);
          return;
        }
        if (
          (event.key === 'Delete' || event.key === 'Backspace') &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          const arrow = arrowViewsRef.current.find(
            (view) => view.arrow.id === selectedArrowIdRef.current,
          )?.arrow;
          if (arrow) {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            setSelectedArrowId(null);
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
    const cancel = () => {
      const wasStarted = started;
      cleanup();
      if (wasStarted) handlersRef.current.onEndTransient();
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
        handlersRef.current.onEndTransient();
      } else if (collapseOnClick) {
        // 没有拖动的一次点击：把多选收敛到被点的这张卡（符合单选语义）。
        handlersRef.current.onSelectElements([collapseOnClick], 'replace');
      }
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const wasStarted = started;
      cleanup();
      if (wasStarted) handlersRef.current.onEndTransient();
    };

    activeGestureRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const findConnectTarget = (clientX: number, clientY: number, source: ElementRef): ElementRef | null => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    if (!el) return null;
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
    return { type: typeName, name };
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
    const preferred = writes.filter((write) => write.preferred);
    if (preferred.length === 1) {
      handlersRef.current.onApplyReferenceWrite(preferred[0]);
      return;
    }
    if (preferred.length > 1) {
      setChooser({ writes: preferred, source, target, screen: { x: clientX, y: clientY } });
      return;
    }
    if (writes.length === 1) {
      handlersRef.current.onApplyReferenceWrite(writes[0]);
      return;
    }
    setChooser({ writes, source, target, screen: { x: clientX, y: clientY } });
  };

  const startConnect = (event: ReactPointerEvent<HTMLDivElement>, source: ElementRef) => {
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const sourceType = getType(docRef.current, source.type);
    if (!sourceType) return;
    const rect = elementRect(sheetRef.current, sourceType, source.name);
    if (!rect) return;

    const startWorld: Point = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    let latestTarget: ElementRef | null = null;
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
      if (target) resolveReferenceDrop(source, target, ev.clientX, ev.clientY);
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

  const handleCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>, ref: ElementRef) => {
    if (selectedArrowIdRef.current) {
      selectedArrowIdRef.current = null;
      setSelectedArrowId(null);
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
      setSelectedArrowId(null);
    }
    // 空态提示层里的按钮自己处理点击；右键则落回画布创建菜单。
    if (target && target.closest('.empty-state') && event.button !== 2) return;
    const interactive = Boolean(
      target && (target.closest('[data-loom-card]') || target.closest('[data-loom-table]')),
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
        {arrowViews.length > 0 && arrowBounds && (
          <svg
            className="loom-arrows-svg"
            style={{ left: arrowBounds.x, top: arrowBounds.y }}
            width={arrowBounds.w}
            height={arrowBounds.h}
            viewBox={`${arrowBounds.x} ${arrowBounds.y} ${arrowBounds.w} ${arrowBounds.h}`}
            aria-hidden="true"
          >
            {arrowViews.map((view) => {
              const selected = selectedArrowId === view.arrow.id;
              return (
                <g
                  key={view.key}
                  className={`loom-arrow-group${selected ? ' is-selected' : ''}`}
                  data-testid="reference-arrow"
                  data-arrow-id={view.arrow.id}
                  data-selected={selected ? 'true' : undefined}
                  data-from-type={view.arrow.from.type}
                  data-from-name={view.arrow.from.name}
                  data-to-type={view.arrow.to.type}
                  data-to-name={view.arrow.to.name}
                >
                  <path
                    className="loom-arrow-line"
                    d={view.geometry.path}
                    stroke={view.color}
                    strokeWidth={selected ? 2.6 : 1.6}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    strokeLinecap="round"
                  />
                  <polygon
                    className="loom-arrow-head"
                    points={arrowHeadPoints(view.geometry.end, view.geometry.endAngle, 7 / vz)}
                    fill={view.color}
                  />
                  {/* 透明宽命中带：点选连线，选中后由 Canvas 的键盘处理 Delete 删除。 */}
                  <path
                    className="loom-arrow-hit"
                    d={view.geometry.path}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={16}
                    vectorEffect="non-scaling-stroke"
                    data-testid="reference-arrow-hit"
                    data-arrow-id={view.arrow.id}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || spaceRef.current) return;
                      event.stopPropagation();
                      closeFloating();
                      handlersRef.current.onClearSelection();
                      setSelectedArrowId(view.arrow.id);
                    }}
                    onDoubleClick={(event) => event.stopPropagation()}
                  />
                </g>
              );
            })}
          </svg>
        )}

        {showArrowLabels && arrowLabels.length > 0 && (
          <div className="loom-arrow-labels" aria-hidden="true">
            {arrowLabels.map(({ view, point }) => (
              <span
                key={view.key}
                className="loom-arrow-label"
                style={
                  {
                    left: point.x,
                    top: point.y,
                    transform: `translate(-50%, -50%) scale(${roundHundredth(labelScale)})`,
                    '--arrow-color': view.color,
                  } as CSSProperties
                }
              >
                {view.arrow.label}
              </span>
            ))}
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

        {sheet.tables.map((table) => {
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
                  onEndTransient={() => handlersRef.current.onEndTransient()}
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
          onClose={() => setCreateMenu(null)}
        />
      )}

      {chooser && (
        <ReferenceChooser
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
