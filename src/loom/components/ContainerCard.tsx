import type { PointerEvent as ReactPointerEvent } from 'react';
import type { ContainerState } from '../types';
import { useT } from '../i18n';
import { Icon } from '../Icon';
import { ResizeHandles, type ResizeDirection } from './ResizeHandles';

/** 收起态缩略图里的一块成员背景（世界坐标矩形）。 */
export interface ContainerThumbItem {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 可选填充色（形状自带 fill）；缺省用 CSS 变量。 */
  fill?: string;
}

export interface ContainerCardProps {
  container: ContainerState;
  selected: boolean;
  /** 容器收起态（数据 x/y/w/h 仍是展开尺寸）。 */
  collapsed: boolean;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onResizePointerDown(event: ReactPointerEvent<HTMLButtonElement>, direction: ResizeDirection): void;
  onToggleCollapse(id: string, collapsed: boolean): void;
  /** 收起态缩略图的成员矩形（世界坐标）。 */
  thumbnails: readonly ContainerThumbItem[];
}

/** 收起态视觉宽：数据宽与 240 的较小值（不改数据 w/h）。 */
export function collapsedWidth(container: Pick<ContainerState, 'w'>): number {
  return Math.min(container.w, 240);
}

/** 收起态视觉高：数据高与 148 的较小值（不改数据 w/h）。 */
export function collapsedHeight(container: Pick<ContainerState, 'h'>): number {
  return Math.min(container.h, 148);
}

/**
 * 画布上的容器：带标题的半透明矩形，整块可拖动（容器内的元素由 Canvas 带动）。
 * 标题为空时不渲染标题栏；收起态显示标题（过长截断）与成员缩略图，不渲染缩放手柄。
 */
export function ContainerCard({
  container,
  selected,
  collapsed,
  onPointerDown,
  onResizePointerDown,
  onToggleCollapse,
  thumbnails,
}: ContainerCardProps) {
  const t = useT();
  const title = container.title.trim();
  const toggleLabel = collapsed ? t('展开容器') : t('收起容器');

  const toggleButton = (
    <button
      type="button"
      className="loom-container-toggle"
      data-testid="container-collapse-toggle"
      aria-label={toggleLabel}
      title={toggleLabel}
      aria-expanded={!collapsed}
      onPointerDown={(event) => {
        event.stopPropagation();
        event.preventDefault();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onToggleCollapse(container.id, !collapsed);
      }}
    >
      <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
    </button>
  );

  if (collapsed) {
    return (
      <div
        className={`loom-container is-collapsed${selected ? ' is-selected' : ''}`}
        style={{
          left: container.x,
          top: container.y,
          width: collapsedWidth(container),
          height: collapsedHeight(container),
        }}
        data-testid="loom-container"
        data-container-id={container.id}
        data-collapsed="true"
        data-loom-decoration={`container:${container.id}`}
        data-selected={selected ? 'true' : undefined}
        onPointerDown={onPointerDown}
        onDoubleClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <div className={`loom-container-collapsed-head${title ? '' : ' is-untitled'}`}>
          {title && (
            <span className="loom-container-collapsed-title" title={title}>
              {title}
            </span>
          )}
          {toggleButton}
        </div>
        <div className="loom-container-thumbnail">
          <svg
            data-testid="container-thumbnail"
            viewBox={`${container.x} ${container.y} ${container.w} ${container.h}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
            focusable="false"
          >
            {thumbnails.map((item) => (
              <rect
                key={item.key}
                x={item.x}
                y={item.y}
                width={item.w}
                height={item.h}
                fill={item.fill ?? 'var(--gc-fill-18)'}
                rx={6}
              />
            ))}
          </svg>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`loom-container${selected ? ' is-selected' : ''}`}
      style={{ left: container.x, top: container.y, width: container.w, height: container.h }}
      data-testid="loom-container"
      data-container-id={container.id}
      data-loom-decoration={`container:${container.id}`}
      data-selected={selected ? 'true' : undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {title && (
        <div className="loom-container-title">
          <span className="loom-container-title-text">{title}</span>
        </div>
      )}
      {toggleButton}
      {selected && (
        <ResizeHandles kind="container" id={container.id} onResizePointerDown={onResizePointerDown} />
      )}
    </div>
  );
}
