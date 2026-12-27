import type { CSSProperties } from 'react';
import type { ElementRef, LoomDoc, ReferenceArrow } from '../types';
import { sameElementRef } from '../types';
import { describeEdge, formatEdgeNumber } from '../edgePresentation';
import { useT } from '../i18n';
import { elementLabelFor } from '../schema';
import { Icon } from '../Icon';
import './edge.css';

export interface EdgeInspectorProps {
  doc: LoomDoc;
  arrow: ReferenceArrow;
  onClose(): void;
  onSelectElement(ref: ElementRef): void;
}

/**
 * 只读的「连线详情」右栏（对所有类型通用）：上半部分展示连线两端卡片与引用字段 /
 * 数值字典键引用值，下面用四行详情说明当前引用关系；不提供表单 / 删除 / 方向 / 权重编辑。
 */
export function EdgeInspector({ doc, arrow, onClose, onSelectElement }: EdgeInspectorProps) {
  const t = useT();
  const edge = describeEdge(doc, arrow);
  const {
    holder,
    referenced,
    holderType,
    referencedType,
    color,
    quantity,
    amount,
    field,
    kindLabel,
    connectorText,
  } = edge;
  const amountText = quantity ? formatEdgeNumber(amount ?? 0) : '';
  const referencedName = referenced.name
    ? elementLabelFor(doc, referencedType ?? referenced.type, referenced.name)
    : '—';
  const holderName = holder.name ? elementLabelFor(doc, holderType ?? holder.type, holder.name) : '—';
  const fieldText = field || '—';

  const heroSubtitle = quantity
    ? t('引用连线 · 字段「{field}」 · ×{amount}', { field: fieldText, amount: amountText })
    : t('{kind} · 字段「{field}」', { kind: t(kindLabel), field: fieldText });

  const fromIsHolder = sameElementRef(arrow.from, holder);
  const sourceTag = fromIsHolder ? '上游 · 引用方卡片' : '上游 · 被引用卡片';
  const targetTag = fromIsHolder ? '下游 · 被引用卡片' : '下游 · 引用方卡片';

  const nodeStackText = (isHolder: boolean): string => {
    if (isHolder) {
      const typeName = holderType?.name ?? holder.type;
      if (quantity) {
        return t('{type} · 持有字段「{field}」 ×{amount}', {
          type: typeName,
          field: fieldText,
          amount: amountText,
        });
      }
      return t('{type} · 持有字段「{field}」', { type: typeName, field: fieldText });
    }
    const typeName = referencedType?.name ?? referenced.type;
    return t('{type} · 被字段「{field}」引用', { type: typeName, field: fieldText });
  };

  const detailRows: { label: string; value: string }[] = [
    { label: t('引用方'), value: holderName },
    { label: t('被引用方'), value: referencedName },
    { label: t('引用字段'), value: fieldText },
    quantity
      ? { label: t('引用值'), value: `×${amountText}` }
      : { label: t('引用方式'), value: t(kindLabel) },
  ];

  const renderNode = (ref: ElementRef, side: 'source' | 'target') => {
    const isHolder = sameElementRef(ref, holder);
    const tag = side === 'source' ? sourceTag : targetTag;
    return (
      <button
        type="button"
        className={`flow-node${side === 'target' ? ' flow-node-target' : ''}`}
        onClick={() => onSelectElement(ref)}
        aria-label={t('选择「{name}」', {
          name: ref.name
            ? elementLabelFor(
                doc,
                sameElementRef(ref, holder) ? holderType ?? ref.type : referencedType ?? ref.type,
                ref.name,
              )
            : '—',
        })}
      >
        <span className="flow-node-tag">{t(tag)}</span>
        <strong>
          {ref.name
            ? elementLabelFor(doc, sameElementRef(ref, holder) ? holderType ?? ref.type : referencedType ?? ref.type, ref.name)
            : '—'}
        </strong>
        <span className="flow-node-stack">
          <i style={{ background: color }} aria-hidden="true" />
          {nodeStackText(isHolder)}
        </span>
      </button>
    );
  };

  return (
    <aside
      className="side-panel inspector-panel edge-panel"
      aria-label={t('连线详情')}
      data-testid="edge-inspector"
      data-edge-id={arrow.id}
    >
      <div className="panel-head">
        <div>
          <div className="panel-eyebrow">{t('REFERENCE LINK')}</div>
          <h2 className="panel-title">{t('连线详情')}</h2>
        </div>
        <button
          type="button"
          className="icon-btn panel-close"
          onClick={onClose}
          aria-label={t('关闭连线详情')}
          title={t('关闭连线详情')}
        >
          <Icon name="close" size={17} />
        </button>
      </div>

      <div className="panel-body inspector-body">
        <div className="edge-hero material-hero" style={{ '--item-color': color } as CSSProperties}>
          <span className="edge-hero-dot material-hero-dot" />
          <div>
            <strong>{referencedName}</strong>
            <span>{heroSubtitle}</span>
          </div>
        </div>

        <div className="flow-card">
          {renderNode(arrow.from, 'source')}
          <div className="flow-connector" aria-hidden="true">
            <span className="flow-connector-line" />
            <span className="flow-connector-value flow-connector-rate">{connectorText}</span>
            <span className="flow-connector-line" />
            <Icon name="arrowDown" size={14} />
          </div>
          {renderNode(arrow.to, 'target')}
        </div>

        <div className="detail-list">
          {detailRows.map((row) => (
            <div className="detail-row" key={row.label}>
              <span>{row.label}</span>
              <strong>{row.value}</strong>
            </div>
          ))}
        </div>

        <div className="inline-notice">
          <Icon name="info" size={15} />
          {t(
            '连线根据卡片字段里的引用自动生成；修改字段里的引用值就会同步增删。拖动圆点可沿卡片四边调整出入点；点击已固定的圆点可恢复自动位置。',
          )}
        </div>
        <p className="inspector-footnote">{t('删除连线只会移除对应字段里的引用值，不会删除卡片。')}</p>
      </div>
    </aside>
  );
}
