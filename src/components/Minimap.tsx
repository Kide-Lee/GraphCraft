import { useEffect, useMemo, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { RecipeDoc, Viewport } from '../types';
import {
  CARD_W,
  ITEM_CARD_H,
  ITEM_CARD_W,
  boundsOfNodes,
  buildingColor,
  buildingOverride,
  cardHeight,
  clampZoom,
  itemColor,
  itemOverride,
  isRecipeVisible,
  visibleItemCards,
} from '../lib/model';

interface MinimapProps {
  doc: RecipeDoc;
  viewport: Viewport;
  selectedId: string | null;
  onNavigate: (world: { x: number; y: number }) => void;
}

export function Minimap({ doc, viewport, selectedId, onNavigate }: MinimapProps) {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const visibleRecipes = useMemo(
    () => doc.recipes.filter((recipe) => isRecipeVisible(recipe, doc)),
    [doc],
  );
  const visibleItems = useMemo(() => visibleItemCards(doc), [doc]);

  const viewRect = useMemo(
    () => ({
      x: -viewport.x / viewport.zoom,
      y: -viewport.y / viewport.zoom,
      w: size.w / viewport.zoom,
      h: size.h / viewport.zoom,
    }),
    [viewport, size],
  );

  const view = useMemo(() => {
    const bounds = boundsOfNodes(doc);
    const pad = 140;
    const minX = Math.min(bounds ? bounds.minX : viewRect.x, viewRect.x) - pad;
    const minY = Math.min(bounds ? bounds.minY : viewRect.y, viewRect.y) - pad;
    const maxX = Math.max(bounds ? bounds.maxX : viewRect.x + viewRect.w, viewRect.x + viewRect.w) + pad;
    const maxY = Math.max(bounds ? bounds.maxY : viewRect.y + viewRect.h, viewRect.y + viewRect.h) + pad;
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }, [doc, viewRect]);

  const navigate = (clientX: number, clientY: number, element: SVGSVGElement) => {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const fx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const fy = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    onNavigate({ x: view.x + fx * view.w, y: view.y + fy * view.h });
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const element = event.currentTarget;
    navigate(event.clientX, event.clientY, element);
    const onMove = (ev: PointerEvent) => navigate(ev.clientX, ev.clientY, element);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div className="minimap" aria-label="画布小地图">
      <svg
        className="minimap-svg"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`小地图，点击或拖动可以移动视角（当前 ${Math.round(clampZoom(viewport.zoom) * 100)}%）`}
        onPointerDown={handlePointerDown}
      >
        <rect className="minimap-bg" x={view.x} y={view.y} width={view.w} height={view.h} />
        {visibleRecipes.map((recipe) => (
          <rect
            key={recipe.id}
            className={`minimap-node ${selectedId === recipe.id ? 'is-selected' : ''}`}
            x={recipe.x}
            y={recipe.y}
            width={CARD_W}
            height={cardHeight(recipe)}
            rx={14}
            fill={buildingColor(recipe.building, buildingOverride(doc, recipe.building).color)}
            opacity={selectedId === recipe.id ? 0.92 : 0.5}
            stroke={
              selectedId === recipe.id
                ? 'var(--minimap-selected-stroke)'
                : buildingColor(recipe.building, buildingOverride(doc, recipe.building).color)
            }
            strokeWidth={selectedId === recipe.id ? 3 : 1.4}
            vectorEffect="non-scaling-stroke"
            style={
              {
                '--node-accent': buildingColor(recipe.building, buildingOverride(doc, recipe.building).color),
              } as CSSProperties
            }
          />
        ))}
        {visibleItems.map((item) => (
          <rect
            key={item.key}
            className="minimap-node minimap-item"
            x={item.x}
            y={item.y}
            width={ITEM_CARD_W}
            height={ITEM_CARD_H}
            rx={10}
            fill={itemColor(item.name, itemOverride(doc, item.key).color)}
            opacity={0.62}
            stroke={itemColor(item.name, itemOverride(doc, item.key).color)}
            strokeWidth={1.2}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <rect
          className="minimap-viewport"
          x={viewRect.x}
          y={viewRect.y}
          width={viewRect.w}
          height={viewRect.h}
          rx={8}
          strokeWidth={1.4}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}
