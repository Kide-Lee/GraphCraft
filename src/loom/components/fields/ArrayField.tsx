/**
 * 数组字段控件：垂直列表，每行 = 拖拽把手 + 标量控件 + 删除。
 *
 * - 拖拽用指针事件（共享 useRowReorder），松手后把完整新数组一次提交；
 * - 普通值编辑立即提交（App 会按字段合并撤销）；
 * - 「添加一项」追加元素 spec 的默认值；每行删除立即提交新数组。
 */

import type { ArraySpec, CommitResult, ElementRef, LoomDoc, ScalarValue } from '../../types';
import { scalarDefaultValue } from '../../schema';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { ScalarValueControl } from './ScalarValueControl';
import { moveItem, useCommitFeedback, useRowReorder } from './shared';

export interface ArrayFieldProps {
  doc: LoomDoc;
  spec: ArraySpec;
  value: ScalarValue[];
  projectDir: string;
  projectSaved: boolean;
  /** 例如 'field-array' → 添加按钮 testid = 'field-array-add'。 */
  anchorId: string;
  /** 无障碍分组名（通常就是字段名，可带当前编辑语言）。数量由检查器标题行展示。 */
  ariaLabel?: string;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
  disabled?: boolean;
  onCommit(next: ScalarValue[]): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

export function ArrayField({
  doc,
  spec,
  value,
  projectDir,
  projectSaved,
  anchorId,
  ariaLabel,
  language,
  disabled = false,
  onCommit,
  onRevealElement,
}: ArrayFieldProps) {
  const t = useT();
  const feedback = useCommitFeedback();

  const runList = (next: ScalarValue[]): boolean => {
    if (disabled) return false;
    const result = onCommit(next);
    return feedback.apply(result);
  };

  const { listRef, drag, beginDrag } = useRowReorder(value.length, (from, to) => {
    runList(moveItem(value, from, to));
  });

  const addItem = () => {
    if (disabled) return;
    runList([...value, scalarDefaultValue(spec.element, doc)]);
  };

  const removeItem = (index: number) => {
    if (disabled) return;
    runList(value.filter((_, itemIndex) => itemIndex !== index));
  };

  const commitItem = (index: number, nextValue: ScalarValue): CommitResult => {
    const next = value.map((item, itemIndex) => (itemIndex === index ? nextValue : item));
    const result = onCommit(next);
    if (result.ok) feedback.clearError();
    return result;
  };

  return (
    <div className="loom-array" role={ariaLabel ? 'group' : undefined} aria-label={ariaLabel}>
      {value.length === 0 ? (
        <div className="loom-empty-hint">{t('还没有条目，点「添加一项」。')}</div>
      ) : (
        <div className="loom-list" ref={listRef}>
          {value.map((item, index) => {
            const dragging = drag?.from === index;
            const dropTarget = drag !== null && drag.from !== index && drag.over === index;
            return (
              <div
                key={`${anchorId}-${index}`}
                className={`loom-row ${dragging ? 'is-dragging' : ''} ${dropTarget ? 'is-drop-target' : ''}`}
                data-reorder-index={index}
                data-testid="field-row"
                data-index={index}
                onPointerDown={(event) => beginDrag(index, event)}
              >
                <span className="loom-drag-handle" title={t('按住拖动排序')} aria-hidden="true" />
                <div className="loom-row-control">
                  <ScalarValueControl
                    spec={spec.element}
                    doc={doc}
                    value={item}
                    projectDir={projectDir}
                    projectSaved={projectSaved}
                    anchorId={`${anchorId}-item-${index}`}
                    ariaLabel={t('第 {index} 项', { index: index + 1 })}
                    language={language}
                    compact
                    disabled={disabled}
                    onCommit={(nextValue) => commitItem(index, nextValue)}
                    onRevealElement={onRevealElement}
                  />
                </div>
                <button
                  type="button"
                  className="row-remove loom-row-remove"
                  data-testid={`${anchorId}-remove-${index}`}
                  disabled={disabled}
                  onClick={() => removeItem(index)}
                  aria-label={t('删除第 {index} 项', { index: index + 1 })}
                  title={t('删除这一项')}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="loom-list-foot">
        <button
          type="button"
          className="link-btn loom-add-btn"
          data-testid={`${anchorId}-add`}
          disabled={disabled}
          onClick={addItem}
          title={
            spec.element.type === 'enum'
              ? t('添加一项（默认值 / 空值）')
              : t('添加一项')
          }
        >
          <Icon name="plus" size={13} strokeWidth={2.2} />
          {t('添加一项')}
        </button>
      </div>

      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}
