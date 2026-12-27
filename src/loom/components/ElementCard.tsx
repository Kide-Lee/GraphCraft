import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { EnumType, LoomDoc, Point } from '../types';
import { cardSize, effectiveCardFields } from '../geometry';
import { cardElementColor, elementLabelFor, formatFieldValue } from '../schema';
import { IconDisplay } from './IconChoice';
import { cardIconFor } from './cardIcon';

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
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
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
  language,
  onPointerDown,
  onContextMenu,
  onDoubleClick,
}: ElementCardProps) {
  const element = type.elements[name];
  if (!element) return null;

  const fields = effectiveCardFields(type);
  const size = cardSize(type);
  // 自定义主色由整个类型共用；未设置时按本卡片元素名称自动取色。
  const color = cardElementColor(type, name);
  const x = Number.isFinite(position.x) ? position.x : 0;
  const y = Number.isFinite(position.y) ? position.y : 0;
  const radius = type.cardStyle?.radius !== undefined ? Math.max(0, type.cardStyle.radius) : 12;
  // 卡片图标优先级：元素自身图标 > 分类（类型）图标 > 类型默认图标。
  const icon = cardIconFor(element, type);
  const displayName = elementLabelFor(doc, type, name, language);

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
      aria-label={`${type.name}：${displayName}`}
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
          <IconDisplay icon={icon} size={15} projectDir={projectDir} />
        </span>
        <span className="loom-el-eyebrow">{type.name}</span>
        <span className="loom-el-name" title={displayName}>
          {displayName}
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
