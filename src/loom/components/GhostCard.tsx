import type { CSSProperties } from 'react';
import type { EnumType } from '../types';
import { cardElementColor } from '../schema';
import { IconDisplay } from './IconChoice';
import { typeIconFor } from './cardIcon';

export interface GhostCardProps {
  type: EnumType;
  x: number;
  y: number;
  w: number;
  h: number;
  projectDir?: string;
  /** 当前拖拽箭头正悬停在这张虚影上。 */
  active?: boolean;
}

/**
 * 右键拖拽连线时的候选卡片虚影：只展示卡片类型名称与类型图标，
 * 尺寸小于实体卡片；把箭头连到虚影上即创建该类型卡片并填写引用。
 * 纯展示，不处理指针事件（命中由画布 elementFromPoint 判定）。
 */
export function GhostCard({ type, x, y, w, h, projectDir = '', active = false }: GhostCardProps) {
  const icon = typeIconFor(type);
  // 圆角取类型卡片圆角并限制在虚影的小尺寸内；未设置时用 8。
  const radius =
    type.cardStyle?.radius !== undefined ? Math.min(Math.max(0, type.cardStyle.radius), 10) : 8;
  const style = {
    width: w,
    height: h,
    transform: `translate(${x}px, ${y}px)`,
    '--type-color': cardElementColor(type, type.name),
    '--ghost-radius': `${radius}px`,
  } as CSSProperties;

  return (
    <div
      className={`loom-ghost-card${active ? ' is-connect-target' : ''}`}
      style={style}
      data-testid="ghost-card"
      data-loom-ghost-type={type.name}
    >
      <span className="loom-ghost-accent" aria-hidden="true" />
      <span className="loom-ghost-name">{type.name}</span>
      <span className="loom-ghost-icon" aria-hidden="true">
        <IconDisplay icon={icon} size={14} projectDir={projectDir} />
      </span>
    </div>
  );
}
