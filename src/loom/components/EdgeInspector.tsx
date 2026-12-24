import type { CSSProperties } from 'react';
import type { ElementRef, LoomDoc, ReferenceArrow } from '../types';
import { sameElementRef } from '../types';
import { describeEdge, formatEdgeNumber } from '../edgePresentation';
import { useT } from '../i18n';
import { Icon } from '../Icon';
import './edge.css';

export interface EdgeInspectorProps {
  doc: LoomDoc;
  arrow: ReferenceArrow;
  onClose(): void;
  onSelectElement(ref: ElementRef): void;
}

/**
 * 只读的「连线详情」右栏：上半部分展示连线两端卡片与物料速率，
 * 下面用四行详情说明当前引用关系；不提供表单 / 删除 / 方向 / 权重编辑。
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
    material,
    produce,
    consume,
    amount,
    rate,
    batchesPerMinute,
    building,
    field,
    kindLabel,
    labelText,
    connectorText,
  } = edge;
  const amountText = formatEdgeNumber(amount ?? 0);
  const referencedName = referenced.name || '—';
  const holderName = holder.name || '—';

  const heroSubtitle = material
    ? produce
      ? rate !== undefined
        ? t('产出连线 · 满速 {rate} / 分', { rate: formatEdgeNumber(rate) })
        : t('产出连线 · 每批 ×{amount}', { amount: amountText })
      : consume
        ? rate !== undefined
          ? t('消耗连线 · 满速 {rate} / 分', { rate: formatEdgeNumber(rate) })
          : t('消耗连线 · 每批 ×{amount}', { amount: amountText })
        : t('产出连线 · 每批 ×{amount}', { amount: amountText })
    : t('{kind} · 字段「{field}」', { kind: t(kindLabel), field });

  const fromIsHolder = sameElementRef(arrow.from, holder);
  let sourceTag: string;
  let targetTag: string;
  if (material) {
    sourceTag = produce ? '上游 · 产出配方' : '上游 · 物品卡片';
    targetTag = produce ? '下游 · 物品卡片' : '下游 · 使用配方';
  } else {
    sourceTag = fromIsHolder ? '上游 · 引用方卡片' : '上游 · 被引用卡片';
    targetTag = fromIsHolder ? '下游 · 被引用卡片' : '下游 · 引用方卡片';
  }

  const nodeStackText = (ref: ElementRef, isHolder: boolean): string => {
    if (material) {
      if (isHolder) {
        const typeName = holderType?.name ?? holder.type;
        return t('{building} · {name} ×{amount} / 批', {
          building: building || typeName,
          name: referencedName,
          amount: amountText,
        });
      }
      const typeName = referencedType?.name ?? referenced.type;
      const role = produce ? t('产出物料') : t('消耗物料');
      return t('{type} · {role}', { type: typeName, role });
    }
    if (isHolder) {
      const typeName = holderType?.name ?? holder.type;
      return t('{type} · 持有字段「{field}」', { type: typeName, field });
    }
    const typeName = referencedType?.name ?? referenced.type;
    return t('{type} · 被字段「{field}」引用', { type: typeName, field });
  };

  const detailRows: { label: string; value: string }[] = material
    ? [
        { label: t('所属配方'), value: holderName },
        { label: t('生产建筑'), value: building || '—' },
        {
          label: produce ? t('每批产出') : t('每批消耗'),
          value: t('{amount} {name} / 批', { amount: amountText, name: referencedName }),
        },
        {
          label: t('配方满速节拍'),
          value:
            batchesPerMinute !== undefined
              ? t('{rate} 批/分', { rate: formatEdgeNumber(batchesPerMinute) })
              : '—',
        },
      ]
    : [
        { label: t('引用方'), value: holderName },
        { label: t('被引用方'), value: referencedName },
        { label: t('引用字段'), value: field || '—' },
        { label: t('引用方式'), value: t(kindLabel) },
      ];

  const renderNode = (ref: ElementRef, side: 'source' | 'target') => {
    const isHolder = sameElementRef(ref, holder);
    const tag = side === 'source' ? sourceTag : targetTag;
    return (
      <button
        type="button"
        className={`flow-node${side === 'target' ? ' flow-node-target' : ''}`}
        onClick={() => onSelectElement(ref)}
        aria-label={t('选择「{name}」', { name: ref.name || '—' })}
      >
        <span className="flow-node-tag">{t(tag)}</span>
        <strong>{ref.name || '—'}</strong>
        <span className="flow-node-stack">
          <i style={{ background: color }} aria-hidden="true" />
          {nodeStackText(ref, isHolder)}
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
          <div className="panel-eyebrow">
            {material ? t('MATERIAL LINK') : t('REFERENCE LINK')}
          </div>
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
        <div className="material-hero" style={{ '--item-color': color } as CSSProperties}>
          <span className="material-hero-dot" />
          <div>
            <strong>{referencedName}</strong>
            <span>{heroSubtitle}</span>
          </div>
        </div>

        <div className="flow-card">
          {renderNode(arrow.from, 'source')}
          <div className="flow-connector" aria-hidden="true">
            <span className="flow-connector-line" />
            <span className="flow-connector-rate">{connectorText}</span>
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
          {material
            ? t(
                '连线根据配方里的原料与产物自动生成；修改对应字段里的引用值就会同步增删。拖动连线两端的圆点，可以沿卡片的四边自由调整出入点。',
              )
            : t(
                '连线根据卡片字段里的引用自动生成；修改字段里的引用值就会同步增删。拖动连线两端的圆点，可以沿卡片的四边自由调整出入点。',
              )}
        </div>
        <p className="inspector-footnote">{t('删除连线只会移除对应字段里的引用值，不会删除卡片。')}</p>
      </div>
    </aside>
  );
}
