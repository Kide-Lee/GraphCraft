import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import type { ItemCard, Recipe, RecipeDoc, Viewport } from '../types';
import {
  CARD_W,
  ITEM_CARD_H,
  ITEM_CARD_W,
  buildingColor,
  cardHeight,
  clampZoom,
  edgeGeometry,
  edgeVisible,
  formatNumber,
  isRecipeVisible,
  itemColor,
  buildingOverride,
  itemOverride,
  visibleItemCards,
} from '../lib/model';
import { Icon, buildingIcon, type IconName } from './Icon';

const EDGE_LABEL_MIN_ZOOM = 0.52;
const FLOW_MIN_ZOOM = 0.62;
const HANDLE_MIN_ZOOM = 0.4;

export interface CanvasProps {
  doc: RecipeDoc;
  viewport: Viewport;
  selectedId: string | null;
  selectedEdgeId: string | null;
  selectedItemKey: string | null;
  /** 框选 / Shift 点选得到的多选集合 */
  selectedIds: string[];
  selectedItemKeys: string[];
  draggingId: string | null;
  draggingItemKey: string | null;
  settling: boolean;
  spaceHeld: boolean;
  spaceRef: RefObject<boolean>;
  onViewportChange: (viewport: Viewport) => void;
  onSelectEdge: (id: string) => void;
  onClear: () => void;
  onMarqueeSelect: (recipeIds: string[], itemKeys: string[]) => void;
  onNodePointerDown: (event: ReactPointerEvent<HTMLDivElement>, recipe: Recipe) => void;
  onNodeDoubleClick: (id: string) => void;
  onItemPointerDown: (event: ReactPointerEvent<HTMLDivElement>, itemKey: string) => void;
  onEdgeAnchorPointerDown: (
    event: ReactPointerEvent<HTMLButtonElement>,
    edgeId: string,
    end: 'source' | 'target',
  ) => void;
  onAddAt: (world: { x: number; y: number }) => void;
}

export function Canvas({
  doc,
  viewport,
  selectedId,
  selectedEdgeId,
  selectedItemKey,
  selectedIds,
  selectedItemKeys,
  draggingId,
  draggingItemKey,
  settling,
  spaceHeld,
  spaceRef,
  onViewportChange,
  onSelectEdge,
  onClear,
  onMarqueeSelect,
  onNodePointerDown,
  onNodeDoubleClick,
  onItemPointerDown,
  onEdgeAnchorPointerDown,
  onAddAt,
}: CanvasProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const docRef = useRef(doc);
  docRef.current = doc;
  const onMarqueeSelectRef = useRef(onMarqueeSelect);
  onMarqueeSelectRef.current = onMarqueeSelect;
  const onClearRef = useRef(onClear);
  onClearRef.current = onClear;
  const [panning, setPanning] = useState(false);
  const prefersReducedMotion = usePrefersReducedMotion();

  /** 滚轮缩放：以指针为中心。使用原生监听以便 preventDefault。 */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const vp = viewportRef.current;
      const rect = root.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 420 : 1;
      const delta = event.deltaY * unit;
      if (delta === 0) return;
      const sensitivity = event.ctrlKey ? 0.01 : 0.0015;
      const nextZoom = clampZoom(vp.zoom * Math.exp(-delta * sensitivity));
      if (Math.abs(nextZoom - vp.zoom) < 0.0001) return;
      const worldX = (px - vp.x) / vp.zoom;
      const worldY = (py - vp.y) / vp.zoom;
      onViewportChangeRef.current({
        x: px - worldX * nextZoom,
        y: py - worldY * nextZoom,
        zoom: nextZoom,
      });
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);

  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  );

  /**
   * Shift + 拖拽空白处：框选卡片。
   * 选框用画布坐标系（屏幕像素），与卡片的世界坐标做换算后判断相交。
   * 拖动过程中实时调用 onMarqueeSelect，让卡片立即高亮。
   */
  const startMarquee = (event: ReactPointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const startX = event.clientX - rect.left;
    const startY = event.clientY - rect.top;
    // 记录按下时的视口：框选过程中不动画布，用同一套换算即可。
    const vp = viewportRef.current;
    let moved = false;

    const hitTest = (curX: number, curY: number) => {
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const right = Math.max(startX, curX);
      const bottom = Math.max(startY, curY);
      // 屏幕像素 → 世界坐标
      const worldLeft = (left - vp.x) / vp.zoom;
      const worldTop = (top - vp.y) / vp.zoom;
      const worldRight = (right - vp.x) / vp.zoom;
      const worldBottom = (bottom - vp.y) / vp.zoom;
      const intersects = (x: number, y: number, w: number, h: number) =>
        x < worldRight && x + w > worldLeft && y < worldBottom && y + h > worldTop;
      const recipeIds = docRef.current.recipes
        .filter((recipe) => isRecipeVisible(recipe, docRef.current))
        .filter((recipe) => intersects(recipe.x, recipe.y, CARD_W, cardHeight(recipe)))
        .map((recipe) => recipe.id);
      const itemKeys = visibleItemCards(docRef.current)
        .filter((item) => intersects(item.x, item.y, ITEM_CARD_W, ITEM_CARD_H))
        .map((item) => item.key);
      return { recipeIds, itemKeys };
    };

    const onMove = (ev: PointerEvent) => {
      const curX = ev.clientX - rect.left;
      const curY = ev.clientY - rect.top;
      if (!moved && Math.hypot(curX - startX, curY - startY) < 3) return;
      moved = true;
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);
      setMarquee({ left, top, width, height });
      const { recipeIds, itemKeys } = hitTest(curX, curY);
      onMarqueeSelectRef.current(recipeIds, itemKeys);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setMarquee(null);
      // 只是点了一下（没拖动）：按点击空白处理，清空选择。
      if (!moved) onClearRef.current();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    if (event.pointerType === 'mouse' && !event.isPrimary) return;
    const target = event.target as HTMLElement;
    const interactive = target.closest('[data-canvas-interactive]');
    const background = !interactive;
    const spacePan = spaceRef.current;
    if (interactive && !spacePan) return;
    // Shift + 左键拖空白：进入框选，替代平移。
    if (background && event.button === 0 && event.shiftKey && !spacePan) {
      event.preventDefault();
      startMarquee(event);
      return;
    }
    if (event.button === 1) event.preventDefault();
    if (background && event.button === 0) onClear();

    const startX = event.clientX;
    const startY = event.clientY;
    const startVp = viewportRef.current;
    let moved = false;
    setPanning(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 3) moved = true;
      if (!moved) return;
      onViewportChangeRef.current({ ...startVp, x: startVp.x + dx, y: startVp.y + dy });
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setPanning(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-canvas-interactive]')) return;
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const vp = viewportRef.current;
    const worldX = (event.clientX - rect.left - vp.x) / vp.zoom;
    const worldY = (event.clientY - rect.top - vp.y) / vp.zoom;
    onAddAt({ x: worldX, y: worldY });
  };

  const visibleRecipes = useMemo(
    () => doc.recipes.filter((recipe) => isRecipeVisible(recipe, doc)),
    [doc],
  );
  const visibleItems = useMemo(() => visibleItemCards(doc), [doc]);
  const geometries = useMemo(
    () =>
      doc.edges
        .filter((edge) => edgeVisible(edge, doc))
        .map((edge) => edgeGeometry(edge, doc))
        .filter((geometry): geometry is NonNullable<typeof geometry> => geometry !== null),
    [doc],
  );

  const svgBox = useMemo(() => {
    if (visibleRecipes.length === 0 && visibleItems.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const recipe of visibleRecipes) {
      minX = Math.min(minX, recipe.x);
      minY = Math.min(minY, recipe.y);
      maxX = Math.max(maxX, recipe.x + CARD_W);
      maxY = Math.max(maxY, recipe.y + cardHeight(recipe));
    }
    for (const item of visibleItems) {
      minX = Math.min(minX, item.x);
      minY = Math.min(minY, item.y);
      maxX = Math.max(maxX, item.x + ITEM_CARD_W);
      maxY = Math.max(maxY, item.y + ITEM_CARD_H);
    }
    for (const geometry of geometries) {
      minX = Math.min(minX, geometry.midX);
      minY = Math.min(minY, geometry.midY);
      maxX = Math.max(maxX, geometry.midX);
      maxY = Math.max(maxY, geometry.midY);
    }
    const pad = 220;
    return { x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
  }, [visibleRecipes, visibleItems, geometries]);

  const showEdgeLabels = viewport.zoom >= EDGE_LABEL_MIN_ZOOM;
  const showFlow = viewport.zoom >= FLOW_MIN_ZOOM && !prefersReducedMotion;
  const showHandles = viewport.zoom >= HANDLE_MIN_ZOOM;
  const labeledGeometries = showEdgeLabels
    ? geometries.filter((geometry) => geometry.wideLabel || geometry.edge.id === selectedEdgeId)
    : [];

  const gridBase = viewport.zoom < 0.55 ? 48 : 24;
  const gridSize = gridBase * viewport.zoom;
  const dotStyle: CSSProperties = {
    backgroundSize: `${gridSize}px ${gridSize}px`,
    backgroundPosition: `${viewport.x}px ${viewport.y}px`,
  };

  return (
    <div
      ref={rootRef}
      className={[
        'canvas-root',
        panning ? 'is-panning' : '',
        spaceHeld ? 'is-space' : '',
        settling ? 'is-settling' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onPointerDown={startPan}
      onDoubleClick={handleDoubleClick}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="canvas-ambient" aria-hidden="true" />
      <div className="canvas-dots" style={dotStyle} aria-hidden="true" />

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

      <div
        className="world"
        style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})` }}
      >
        {svgBox && geometries.length > 0 && (
          <svg
            className="edges-svg"
            style={{ left: svgBox.x, top: svgBox.y }}
            width={svgBox.width}
            height={svgBox.height}
            viewBox={`${svgBox.x} ${svgBox.y} ${svgBox.width} ${svgBox.height}`}
            aria-hidden="true"
          >
            {geometries.map((geometry) => {
              const edge = geometry.edge;
              const selected = selectedEdgeId === edge.id;
              return (
                <g key={edge.id} className={`edge-group ${selected ? 'is-selected' : ''}`}>
                  <path
                    id={`loom-edge-path-${edge.id}`}
                    className="edge-line"
                    d={geometry.path}
                    stroke={geometry.color}
                    strokeWidth={selected ? 2.6 : 1.9}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    opacity={selected ? 1 : 0.78}
                  />
                  <polygon
                    className="edge-arrow"
                    points={geometry.arrowPoints}
                    fill={geometry.color}
                    opacity={selected ? 1 : 0.9}
                  />
                  <path
                    className="edge-hit"
                    d={geometry.path}
                    stroke="transparent"
                    strokeWidth={18}
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    data-canvas-interactive="edge"
                    data-edge-id={edge.id}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || spaceRef.current) return;
                      event.stopPropagation();
                      onSelectEdge(edge.id);
                    }}
                    onDoubleClick={(event) => event.stopPropagation()}
                  />
                  {showFlow && (
                    <>
                      <circle r={2.7} fill={geometry.color} className="flow-dot">
                        <animateMotion
                          dur={`${2.8 + (hashCode(edge.id) % 9) * 0.16}s`}
                          begin={`-${(hashCode(edge.id) % 17) * 0.18}s`}
                          repeatCount="indefinite"
                        >
                          <mpath href={`#loom-edge-path-${edge.id}`} />
                        </animateMotion>
                      </circle>
                      <circle r={1.9} fill={geometry.color} opacity={0.55}>
                        <animateMotion
                          dur={`${2.8 + (hashCode(edge.id) % 9) * 0.16}s`}
                          begin={`-${((hashCode(edge.id) % 17) * 0.18 + 1.35).toFixed(2)}s`}
                          repeatCount="indefinite"
                        >
                          <mpath href={`#loom-edge-path-${edge.id}`} />
                        </animateMotion>
                      </circle>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        )}

        {labeledGeometries.length > 0 && (
          <div className="edge-label-layer">
            {labeledGeometries.map((geometry) => {
              const selected = selectedEdgeId === geometry.edge.id;
              return (
                <button
                  key={geometry.edge.id}
                  type="button"
                  className={`edge-label edge-label-compact ${selected ? 'is-selected' : ''}`}
                  style={
                    {
                      left: geometry.midX,
                      top: geometry.midY,
                      '--item-color': geometry.color,
                    } as CSSProperties
                  }
                  title={`${geometry.itemName} · ${geometry.edgeKind === 'produce' ? '产出' : '消耗'} ${geometry.edgeKind === 'produce' ? `${formatNumber(geometry.rate)}/分` : `${formatNumber(geometry.amount)}/批（满速 ${formatNumber(geometry.rate)}/分）`}。点击查看连线。`}
                  aria-label={`${geometry.itemName}：${geometry.labelText}`}
                  data-canvas-interactive="edge-label"
                  data-edge-id={geometry.edge.id}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || spaceRef.current) return;
                    event.stopPropagation();
                    onSelectEdge(geometry.edge.id);
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <span className="edge-label-dot" />
                  <span className="edge-label-name">{geometry.labelText}</span>
                </button>
              );
            })}
          </div>
        )}

        {visibleRecipes.map((recipe) => (
          <RecipeNode
            key={recipe.id}
            recipe={recipe}
            selected={selectedId === recipe.id}
            multiSelected={selectedIds.includes(recipe.id)}
            dragging={draggingId === recipe.id}
            override={buildingOverride(doc, recipe.building)}
            onPointerDown={onNodePointerDown}
            onDoubleClick={onNodeDoubleClick}
          />
        ))}

        {visibleItems.map((item) => (
          <ItemNode
            key={item.key}
            item={item}
            selected={selectedItemKey === item.key}
            multiSelected={selectedItemKeys.includes(item.key)}
            dragging={draggingItemKey === item.key}
            override={itemOverride(doc, item.key)}
            onPointerDown={onItemPointerDown}
          />
        ))}

        {showHandles && geometries.length > 0 && (
          <div className="edge-handle-layer">
            {geometries.map((geometry) => (
              <Fragment key={geometry.edge.id}>
                <button
                  type="button"
                  tabIndex={-1}
                  className="edge-handle edge-handle-source"
                  style={
                    {
                      left: geometry.startX,
                      top: geometry.startY,
                      '--item-color': geometry.color,
                    } as CSSProperties
                  }
                  data-canvas-interactive="edge-handle"
                  data-edge-id={geometry.edge.id}
                  data-edge-end="source"
                  aria-label={`连线起点：${geometry.itemName}，拖动可移动出入点`}
                  title="拖动这个出入点，可沿卡片四边自由移动"
                  onPointerDown={(event) => {
                    if (event.button !== 0 || spaceRef.current) return;
                    event.stopPropagation();
                    event.preventDefault();
                    onEdgeAnchorPointerDown(event, geometry.edge.id, 'source');
                  }}
                >
                  <span className="edge-handle-dot" />
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  className="edge-handle edge-handle-target"
                  style={
                    {
                      left: geometry.endX,
                      top: geometry.endY,
                      '--item-color': geometry.color,
                    } as CSSProperties
                  }
                  data-canvas-interactive="edge-handle"
                  data-edge-id={geometry.edge.id}
                  data-edge-end="target"
                  aria-label={`连线入点：${geometry.itemName}，拖动可移动出入点`}
                  title="拖动这个出入点，可沿卡片四边自由移动"
                  onPointerDown={(event) => {
                    if (event.button !== 0 || spaceRef.current) return;
                    event.stopPropagation();
                    event.preventDefault();
                    onEdgeAnchorPointerDown(event, geometry.edge.id, 'target');
                  }}
                >
                  <span className="edge-handle-dot" />
                </button>
              </Fragment>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface OverrideStyle {
  color?: string;
  icon?: string;
}

interface RecipeNodeProps {
  recipe: Recipe;
  selected: boolean;
  multiSelected: boolean;
  dragging: boolean;
  override?: OverrideStyle;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, recipe: Recipe) => void;
  onDoubleClick: (id: string) => void;
}

function RecipeNode({ recipe, selected, multiSelected, dragging, override, onPointerDown, onDoubleClick }: RecipeNodeProps) {
  const building = recipe.building.trim() || '未指定建筑';
  const title = recipe.title.trim() || '未命名配方';
  const batches = recipe.duration > 0 ? 60 / recipe.duration : 0;
  const accent = buildingColor(recipe.building, override?.color);
  const nodeStyle = {
    width: CARD_W,
    height: cardHeight(recipe),
    transform: `translate(${recipe.x}px, ${recipe.y}px)`,
    '--accent': accent,
  } as CSSProperties;

  return (
    <div
      className={`recipe-node ${selected ? 'is-selected' : ''} ${multiSelected ? 'is-multi-selected' : ''} ${dragging ? 'is-dragging' : ''}`}
      style={nodeStyle}
      data-node-id={recipe.id}
      data-building={building}
      data-canvas-interactive="node"
      role="group"
      aria-label={`配方：${title}，建筑：${building}`}
      onPointerDown={(event) => onPointerDown(event, recipe)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onDoubleClick(recipe.id);
      }}
    >
      <span className="node-accent" aria-hidden="true" />
      <div className="node-top">
        <span className="node-building-icon">
          <Icon name={(override?.icon as IconName) ?? buildingIcon(building)} size={14} strokeWidth={1.8} />
        </span>
        <span className="node-building-name">{building}</span>
      </div>
      <h3 className="node-title" title={title}>
        {title}
      </h3>
      <div className="node-meta">
        <span>每批 {formatNumber(recipe.duration)} 秒</span>
        <span className="node-meta-sep">·</span>
        <span>{formatNumber(batches)} 批/分</span>
      </div>
    </div>
  );
}

interface ItemNodeProps {
  item: ItemCard;
  selected: boolean;
  multiSelected: boolean;
  dragging: boolean;
  override?: OverrideStyle;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, itemKey: string) => void;
}

function ItemNode({ item, selected, multiSelected, dragging, override, onPointerDown }: ItemNodeProps) {
  const color = itemColor(item.name, override?.color);
  return (
    <div
      className={`item-node ${selected ? 'is-selected' : ''} ${multiSelected ? 'is-multi-selected' : ''} ${dragging ? 'is-dragging' : ''}`}
      style={
        {
          width: ITEM_CARD_W,
          height: ITEM_CARD_H,
          transform: `translate(${item.x}px, ${item.y}px)`,
          '--item-color': color,
        } as CSSProperties
      }
      data-item-key={item.key}
      data-canvas-interactive="item"
      role="group"
      aria-label={`物品：${item.name}`}
      title={`${item.name} · 物品卡片（自动生成）`}
      onPointerDown={(event) => onPointerDown(event, item.key)}
    >
      <span className="item-node-icon" aria-hidden="true">
        <Icon name={(override?.icon as IconName) ?? 'box'} size={14} strokeWidth={1.8} />
      </span>
      <span className="item-node-name">{item.name}</span>
    </div>
  );
}

function hashCode(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (Math.imul(31, hash) + value.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}
