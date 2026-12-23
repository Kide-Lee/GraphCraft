import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { EnumType, LoomDoc, Point } from '../types';
import { cardSize, effectiveCardFields } from '../geometry';
import { formatFieldValue, typeColor } from '../schema';
import { IconDisplay, defaultLibraryIconForType } from './IconChoice';
import { normalizeColor } from '../color';

export interface ElementCardProps {
  doc: LoomDoc;
  type: EnumType;
  name: string;
  position: Point;
  selected: boolean;
  multi: boolean;
  dragging: boolean;
  connectSource: boolean;
  connectTarget: boolean;
  projectDir?: string;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  /** 双击卡片：收起这张卡片（只隐藏当前页显示，不删除元素与字段值）。 */
  onDoubleClick?: () => void;
}

/**
 * 画布上的一张通用元素卡片（任意 card=true 的枚举类型）。
 *
 * 几何严格由 geometry.cardSize 决定：宽 216，高 38 + 每行 22。
 * 卡片不用 CSS border 占尺寸，改用 inset box-shadow 画描边，保证内容高度
 * 与几何计算完全一致（否则箭头端点会与卡片边缘差 2px）。
 */
export function ElementCard({
  doc,
  type,
  name,
  position,
  selected,
  multi,
  dragging,
  connectSource,
  connectTarget,
  projectDir = '',
  onPointerDown,
  onContextMenu,
  onDoubleClick,
}: ElementCardProps) {
  const element = type.elements[name];
  if (!element) return null;

  const fields = effectiveCardFields(type);
  const size = cardSize(type);
  const color = type.cardStyle?.color
    ? normalizeColor(type.cardStyle.color, typeColor(type.name, type.builtin))
    : typeColor(type.name, type.builtin);
  const x = Number.isFinite(position.x) ? position.x : 0;
  const y = Number.isFinite(position.y) ? position.y : 0;
  const radius = type.cardStyle?.radius !== undefined ? Math.max(0, type.cardStyle.radius) : 12;
  const icon = type.icon;

  const style = {
    width: size.w,
    height: size.h,
    transform: `translate(${x}px, ${y}px)`,
    '--type-color': color,
    '--card-radius': `${radius}px`,
  } as CSSProperties;

  const classes = [
    'loom-el-card',
    selected ? 'is-selected' : '',
    selected && multi ? 'is-multi' : '',
    dragging ? 'is-dragging' : '',
    connectSource ? 'is-connect-source' : '',
    connectTarget ? 'is-connect-target' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={classes}
      style={style}
      data-testid="element-card"
      data-element-type={type.name}
      data-element-name={name}
      data-loom-card="1"
      role="group"
      aria-label={`${type.name}：${name}`}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onDoubleClick?.();
      }}
    >
      <span className="loom-el-accent" aria-hidden="true" />
      <div className="loom-el-head">
        <span className="loom-el-icon" aria-hidden="true">
          {icon ? (
            <IconDisplay icon={icon} size={15} projectDir={projectDir} />
          ) : (
            <IconDisplay
              icon={{ source: 'library', value: defaultLibraryIconForType(type.name) }}
              size={15}
            />
          )}
        </span>
        <span className="loom-el-eyebrow">{type.name}</span>
        <span className="loom-el-name" title={name}>
          {name}
        </span>
      </div>
      {fields.length > 0 && (
        <div className="loom-el-fields">
          {fields.map((field) => {
            const text = formatFieldValue(field, element.values[field.name], doc);
            const display = text === '' ? '—' : text;
            return (
              <div className="loom-el-field" key={field.name}>
                <span className="loom-el-field-name">{field.name}</span>
                <span className="loom-el-field-value">{display}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
