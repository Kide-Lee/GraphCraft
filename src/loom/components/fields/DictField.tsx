/**
 * 字典字段控件：键值对列表，每行 = 拖拽把手 + 键控件 + 值控件 + 删除。
 *
 * - 字符串键：文本输入；非空且不重复，失焦 / Enter 提交；
 * - 选择键：与选择字段同款单选 combobox；引用资源时未知值交给 App 自动扩展、键旁提供
 *   「查看卡片」，自定义选项时只能从 key.options 里选、不创建资源；
 *   空键行只是本地草稿，不提交；
 * - 值控件按 `dictValueSpec(spec, key)` 的有效 spec 渲染；键改变导致有效 spec 改变时，
 *   该行值重置为新 spec 默认值；
 * - 拖拽排序后按新顺序一次提交整个字典；添加选择键时先加一行空键草稿。
 */

import { useEffect, useRef, useState } from 'react';
import type { CommitResult, DictSpec, ElementRef, LoomDoc, ScalarSpec, ScalarValue } from '../../types';
import { choiceOptionDisplayFor, dictValueSpec, scalarDefaultValue } from '../../schema';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { EnumCombo } from './EnumField';
import { ScalarValueControl } from './ScalarValueControl';
import { moveItem, useCommitFeedback, useRowReorder } from './shared';

type DictEntry = [string, ScalarValue];

function specSignature(spec: ScalarSpec): string {
  return JSON.stringify(spec);
}

interface StringKeyInputProps {
  value: string;
  anchorId: string;
  ariaLabel: string;
  disabled?: boolean;
  onCommit(next: string): CommitResult;
}

/** 字符串字典键输入：本地草稿 + 失焦/Enter 提交 + 失败回退与行内错误。 */
function StringKeyInput({ value, anchorId, ariaLabel, disabled = false, onCommit }: StringKeyInputProps) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const feedback = useCommitFeedback();

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = () => {
    if (disabled) return;
    const next = draft.trim();
    if (next === value) {
      setDraft(value);
      feedback.clearError();
      return;
    }
    const result = onCommit(next);
    if (feedback.apply(result)) {
      setDraft(next);
    } else {
      setDraft(value);
    }
  };

  return (
    <div className="loom-dict-key-input">
      <input
        className="input"
        type="text"
        value={draft}
        maxLength={60}
        spellCheck={false}
        autoComplete="off"
        placeholder={t('键名')}
        disabled={disabled}
        data-testid={anchorId}
        aria-label={ariaLabel}
        aria-invalid={feedback.error ? true : undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          if (feedback.error) feedback.clearError();
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDraft(value);
            feedback.clearError();
          }
        }}
      />
      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}

export interface DictFieldProps {
  doc: LoomDoc;
  spec: DictSpec;
  value: Record<string, ScalarValue>;
  projectDir: string;
  projectSaved: boolean;
  /** 例如 'field-dict' → 添加按钮 testid = 'field-dict-add'。 */
  anchorId: string;
  /** 无障碍分组名（通常就是字段名，可带当前编辑语言）。数量由检查器标题行展示。 */
  ariaLabel?: string;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
  disabled?: boolean;
  onCommit(next: Record<string, ScalarValue>): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

export function DictField({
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
}: DictFieldProps) {
  const t = useT();
  const feedback = useCommitFeedback();
  const [pendingKeyId, setPendingKeyId] = useState<number | null>(null);
  const pendingSeq = useRef(0);

  // 键的来源 / 目标 / 选项变化时，丢弃未提交的新增草稿行（避免沿用旧候选）。
  const keySignature =
    spec.key.kind === 'enum'
      ? JSON.stringify([
          spec.key.kind,
          spec.key.source,
          spec.key.enumType,
          spec.key.options,
          spec.key.autoExtend,
        ])
      : 'string';
  useEffect(() => {
    setPendingKeyId(null);
  }, [keySignature]);

  const entries = Object.entries(value) as DictEntry[];
  /** 字典键的显示名（数据键仍用 rawKey）；字符串键原样显示。 */
  const keyDisplay = (key: string): string =>
    spec.key.kind === 'enum' ? choiceOptionDisplayFor(spec.key, key, doc, language) : key;

  const buildRecord = (nextEntries: DictEntry[]): Record<string, ScalarValue> => {
    const next: Record<string, ScalarValue> = {};
    for (const [key, item] of nextEntries) next[key] = item;
    return next;
  };

  const sendEntries = (nextEntries: DictEntry[]): CommitResult => onCommit(buildRecord(nextEntries));

  /** 列表级操作（添加 / 删除 / 拖拽排序）失败时在字段下方显示错误。 */
  const runList = (nextEntries: DictEntry[]): boolean => {
    if (disabled) return false;
    const result = sendEntries(nextEntries);
    return feedback.apply(result);
  };

  const { listRef, drag, beginDrag } = useRowReorder(entries.length, (from, to) => {
    runList(moveItem(entries, from, to));
  });

  const commitKey = (index: number, rawKey: string): CommitResult => {
    const current = entries[index];
    if (!current) return { ok: false, error: t('这一行已不存在') };
    const currentKey = current[0];
    const nextKey = rawKey.trim();
    if (!nextKey) return { ok: false, error: t('键不能为空') };
    if (nextKey === currentKey) {
      feedback.clearError();
      return { ok: true };
    }
    if (Object.prototype.hasOwnProperty.call(value, nextKey)) {
      return { ok: false, error: t('字典里已有键「{key}」', { key: nextKey }) };
    }
    const oldSpec = dictValueSpec(spec, currentKey);
    const nextSpec = dictValueSpec(spec, nextKey);
    const keepValue = specSignature(oldSpec) === specSignature(nextSpec);
    const nextValue = keepValue ? current[1] : scalarDefaultValue(nextSpec, doc);
    const nextEntries: DictEntry[] = entries.map(([key, item], entryIndex) =>
      entryIndex === index ? [nextKey, nextValue] : [key, item],
    );
    const result = sendEntries(nextEntries);
    if (result.ok) feedback.clearError();
    return result;
  };

  const commitPendingKey = (rawKey: string): CommitResult => {
    const key = rawKey.trim();
    if (!key) return { ok: true };
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      return { ok: false, error: t('字典里已有键「{key}」', { key }) };
    }
    const nextSpec = dictValueSpec(spec, key);
    const nextEntries: DictEntry[] = [...entries, [key, scalarDefaultValue(nextSpec, doc)]];
    const result = sendEntries(nextEntries);
    if (result.ok) {
      feedback.clearError();
      setPendingKeyId(null);
    }
    return result;
  };

  const commitRowValue = (index: number, nextValue: ScalarValue): CommitResult => {
    const nextEntries: DictEntry[] = entries.map(([key, item], entryIndex) =>
      entryIndex === index ? [key, nextValue] : [key, item],
    );
    const result = sendEntries(nextEntries);
    if (result.ok) feedback.clearError();
    return result;
  };

  const addRow = () => {
    if (disabled) return;
    if (spec.key.kind === 'enum') {
      if (pendingKeyId !== null) return;
      pendingSeq.current += 1;
      setPendingKeyId(pendingSeq.current);
      feedback.clearError();
      return;
    }
    let base = '新键';
    let suffix = 2;
    while (Object.prototype.hasOwnProperty.call(value, base)) {
      base = `新键 ${suffix}`;
      suffix += 1;
    }
    runList([...entries, [base, scalarDefaultValue(spec.value, doc)]]);
  };

  const removeRow = (index: number) => {
    if (disabled) return;
    runList(entries.filter((_, entryIndex) => entryIndex !== index));
  };

  return (
    <div className="loom-dict" role={ariaLabel ? 'group' : undefined} aria-label={ariaLabel}>
      {entries.length === 0 && pendingKeyId === null ? (
        <div className="loom-empty-hint">{t('还没有键值对，点「添加一项」。')}</div>
      ) : (
        <div className="loom-list loom-dict-list" ref={listRef}>
          {entries.map(([rawKey, item], index) => {
            const dragging = drag?.from === index;
            const dropTarget = drag !== null && drag.from !== index && drag.over === index;
            const valueSpec = dictValueSpec(spec, rawKey);
            // 仅用于显示 / 可访问名称；提交与数据键始终使用 rawKey。
            const key = keyDisplay(rawKey);
            return (
              <div
                key={`${anchorId}-${index}`}
                className={`loom-row loom-dict-row ${dragging ? 'is-dragging' : ''} ${dropTarget ? 'is-drop-target' : ''}`}
                data-reorder-index={index}
                data-testid="field-row"
                data-index={index}
                onPointerDown={(event) => beginDrag(index, event)}
              >
                <span className="loom-drag-handle" title={t('按住拖动排序')} aria-hidden="true" />
                <div className="loom-dict-key">
                  {spec.key.kind === 'string' ? (
                    <StringKeyInput
                      value={rawKey}
                      anchorId={`${anchorId}-key-${index}`}
                      ariaLabel={t('第 {index} 个字典键', { index: index + 1 })}
                      disabled={disabled}
                      onCommit={(nextKey) => commitKey(index, nextKey)}
                    />
                  ) : (
                    <EnumCombo
                      doc={doc}
                      enumType={spec.key.enumType}
                      source={spec.key.source}
                      options={spec.key.options}
                      optionLabels={spec.key.optionLabels}
                      language={language}
                      value={rawKey}
                      anchorId={`${anchorId}-key-${index}`}
                      ariaLabel={t('第 {index} 个字典键', { index: index + 1 })}
                      allowNew={spec.key.source === 'reference' && spec.key.autoExtend}
                      compact
                      disabled={disabled}
                      onCommit={(nextKey) => commitKey(index, nextKey)}
                      onRevealElement={onRevealElement}
                    />
                  )}
                </div>
                <div className="loom-dict-value">
                  <ScalarValueControl
                    spec={valueSpec}
                    doc={doc}
                    value={item}
                    projectDir={projectDir}
                    projectSaved={projectSaved}
                    anchorId={`${anchorId}-value-${index}`}
                    ariaLabel={t('键「{key}」的值', { key })}
                    language={language}
                    compact
                    disabled={disabled}
                    onCommit={(nextValue) => commitRowValue(index, nextValue)}
                    onRevealElement={onRevealElement}
                  />
                </div>
                <button
                  type="button"
                  className="row-remove loom-row-remove"
                  data-testid={`${anchorId}-remove-${index}`}
                  disabled={disabled}
                  onClick={() => removeRow(index)}
                  aria-label={t('删除键「{key}」', { key })}
                  title={t('删除这一项')}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            );
          })}

          {pendingKeyId !== null && spec.key.kind === 'enum' && (
            <div className="loom-row loom-dict-row is-pending" data-testid="field-row" data-index={entries.length}>
              <span className="loom-drag-handle is-disabled" aria-hidden="true" />
              <div className="loom-dict-key">
                <EnumCombo
                  key={pendingKeyId}
                  doc={doc}
                  enumType={spec.key.enumType}
                  source={spec.key.source}
                  options={spec.key.options}
                  optionLabels={spec.key.optionLabels}
                  language={language}
                  value=""
                  anchorId={`${anchorId}-new-key`}
                  ariaLabel={t('新字典键')}
                  allowNew={spec.key.source === 'reference' && spec.key.autoExtend}
                  compact
                  autoFocus
                  disabled={disabled}
                  placeholder={
                    spec.key.source === 'inline' ? t('选择键…') : t('选择或输入新键')
                  }
                  onCommit={commitPendingKey}
                  onRevealElement={onRevealElement}
                />
              </div>
              <div className="loom-dict-value loom-pending-value">{t('选择键后加入')}</div>
              <button
                type="button"
                className="row-remove loom-row-remove"
                onClick={() => setPendingKeyId(null)}
                 aria-label={t('取消新增这一项')}
                 title={t('取消新增')}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="loom-list-foot">
        <button
          type="button"
          className="link-btn loom-add-btn"
          data-testid={`${anchorId}-add`}
          disabled={disabled}
          onClick={addRow}
          title={t('添加一个键值对')}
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
