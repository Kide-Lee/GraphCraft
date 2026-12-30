import { useMemo, type PointerEvent as ReactPointerEvent } from 'react';
import type { ShapeKind, ShapeState } from '../types';
import { buildShapeSvg, sanitizeShapeSvg, SHAPE_GEOMETRY } from '../shapeSvg';
import { ResizeHandles, type ResizeDirection } from './ResizeHandles';

/** 预设形状的可见名称（中文即 i18n key）。 */
export const SHAPE_KIND_NAMES: Record<ShapeKind, string> = {
  rectangle: '矩形',
  'rounded-rectangle': '圆角矩形',
  ellipse: '椭圆',
  diamond: '菱形',
  triangle: '三角形',
  hexagon: '六边形',
  star: '星形',
  arrow: '箭头',
};

export interface ShapeGlyphProps {
  kind: ShapeKind;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

/**
 * 形状的 SVG 图元（viewBox 0 0 100 100），几何与画布模板共用 SHAPE_GEOMETRY；
 * 预览场景不传 fill/stroke，让外层 svg 用 currentColor 继承。
 */
export function ShapeGlyph({ kind, fill, stroke, strokeWidth }: ShapeGlyphProps) {
  const geometry = SHAPE_GEOMETRY[kind] ?? SHAPE_GEOMETRY.rectangle;
  const paint = {
    fill: fill ?? 'none',
    stroke: strokeWidth && strokeWidth > 0 ? stroke : 'none',
    strokeWidth: strokeWidth && strokeWidth > 0 ? strokeWidth : undefined,
    strokeLinejoin: 'round' as const,
    vectorEffect: 'non-scaling-stroke' as const,
  };
  switch (geometry.tag) {
    case 'rect':
      return (
        <rect
          x={geometry.x}
          y={geometry.y}
          width={geometry.width}
          height={geometry.height}
          rx={geometry.rx}
          ry={geometry.ry}
          {...paint}
        />
      );
    case 'ellipse':
      return <ellipse cx={geometry.cx} cy={geometry.cy} rx={geometry.rx} ry={geometry.ry} {...paint} />;
    case 'polygon':
      return <polygon points={geometry.points} {...paint} />;
    default:
      return null;
  }
}

/**
 * 形状源码：自定义非空源码以源码自身为视觉来源（用户写的根/内部 fill、stroke 生效）；
 * 仅当未自定义（svg === undefined）或为空串/纯空白时，才按字段生成预设模板。
 * 右栏改颜色/粗细由数据层 restyle 根属性并写回源码，因此画面与字段保持一致。
 */
export function resolveShapeSvg(shape: ShapeState): string {
  const raw = shape.svg;
  const source =
    raw === undefined || raw.trim() === ''
      ? buildShapeSvg(shape.shape, shape.fill, shape.stroke, shape.strokeWidth)
      : raw;
  return sanitizeShapeSvg(source);
}

export interface ShapeViewProps {
  shape: ShapeState;
  selected: boolean;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onResizePointerDown(event: ReactPointerEvent<HTMLButtonElement>, direction: ResizeDirection): void;
}

/** 画布上的形状：SVG 源码渲染（预设模板或用户源码），选中时出现八方向缩放手柄。 */
export function ShapeView({ shape, selected, onPointerDown, onResizePointerDown }: ShapeViewProps) {
  const svg = useMemo(
    () => resolveShapeSvg(shape),
    [shape.shape, shape.fill, shape.stroke, shape.strokeWidth, shape.svg],
  );
  return (
    <div
      className={`loom-shape${selected ? ' is-selected' : ''}`}
      style={{ left: shape.x, top: shape.y, width: shape.w, height: shape.h }}
      data-testid="loom-shape"
      data-shape-id={shape.id}
      data-shape-kind={shape.shape}
      data-loom-decoration={`shape:${shape.id}`}
      data-selected={selected ? 'true' : undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div
        className="loom-shape-svg"
        // 源码已经 sanitizeShapeSvg 净化。
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {selected && <ResizeHandles kind="shape" id={shape.id} onResizePointerDown={onResizePointerDown} />}
    </div>
  );
}