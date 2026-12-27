/**
 * 选择字段的多选控件（检查器 / 数组元素 / 字典值共用）。
 *
 * - 已选项直接以标签（chip）展示，标签上可移除或（引用资源时）查看卡片；
 * - 不再有常驻输入框 / 外框：选中项后紧跟一个「+」按钮，选中项多时自动换行；
 * - 点击「+」展开候选弹层，弹层内有筛选 / 新建输入与候选列表，可连续切换选中项；
 * - 「引用资源」来源且允许自动扩展时，弹层输入框 Enter 可把新名称追加为选中项，
 *   由 core 创建目标元素；「自定义选项」只能从选项里选，不会创建资源；
 * - 追加时去重；disabled 时不能展开、切换或移除；多语言由上层按语言传值。
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CommitResult, ElementRef, LoomDoc, OptionLabelMap } from '../../types';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { choiceOptionDisplayFor } from '../../schema';
import {
  choiceOptionsFor,
  matchChoiceKey,
  sameStringList,
  uniqueStrings,
  type ChoiceSource,
} from './choice';
import { useCommitFeedback } from './shared';

export interface EnumMultiComboProps {
  doc: LoomDoc;
  source: ChoiceSource;
  enumType: string;
  options: string[];
  /** 自定义选项译文（仅 source === 'inline'）。 */
  optionLabels?: OptionLabelMap;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
  value: string[];
  anchorId: string;
  ariaLabel: string;
  /** 仅引用资源来源生效：允许输入新名称创建目标元素。 */
  allowNew?: boolean;
  compact?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  onCommit(next: string[]): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

export function EnumMultiCombo({
  doc,
  source,
  enumType,
  options: optionList,
  optionLabels,
  language,
  value,
  anchorId,
  ariaLabel,
  allowNew = false,
  compact = false,
  disabled = false,
  autoFocus = false,
  placeholder,
  onCommit,
  onRevealElement,
}: EnumMultiComboProps) {
  const t = useT();
  const inline = source === 'inline';
  const canExtend = !inline && allowNew;
  const placeholderText = placeholder ?? t('未选择');
  const selected = useMemo(() => uniqueStrings(value), [value]);
  const { options, targetMissing } = useMemo(
    () => choiceOptionsFor({ source, enumType, options: optionList }, doc),
    [doc, source, enumType, optionList],
  );
  const displayLabel = (option: string): string =>
    choiceOptionDisplayFor({ source, enumType, options, optionLabels }, option, doc, language);

  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const feedback = useCommitFeedback();
  const clearError = feedback.clearError;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const optionId = (index: number) => `${listboxId}-option-${index}`;

  const query = draft.trim().toLowerCase();
  const filtered = query
    ? options.filter(
        (option) =>
          option.toLowerCase().includes(query) || displayLabel(option).toLowerCase().includes(query),
      )
    : options;
  const highlightedIndex = activeIndex >= 0 && activeIndex < filtered.length ? activeIndex : -1;

  useEffect(() => {
    if (!autoFocus || disabled) return;
    setOpen(true);
    setActiveIndex(-1);
  }, [autoFocus, disabled]);

  // 弹层打开后把焦点放到弹层内的筛选输入框，键盘输入 / 方向键立即可用。
  useEffect(() => {
    if (!open || disabled) return;
    inputRef.current?.focus();
  }, [open, disabled]);

  // 动态禁用时立即收起列表并清掉草稿，避免 aria-expanded 还停在 true / 残留旧过滤文本；
  // 重新启用后从干净状态开始。
  useEffect(() => {
    if (!disabled) return;
    setOpen(false);
    setActiveIndex(-1);
    setDraft('');
    clearError();
  }, [disabled, clearError]);

  // 高亮项滚动到可见范围（候选很多时键盘导航不会丢位置）。
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const list = listboxRef.current;
    if (!list) return;
    const node = list.querySelector<HTMLElement>(`[data-loom-enum-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  // 点击控件外部时收起弹层并丢弃过滤草稿。
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      setOpen(false);
      setActiveIndex(-1);
      setDraft('');
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [open]);

  // 弹层打开时按 Esc 收起。
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      setActiveIndex(-1);
      setDraft('');
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  const closeList = () => {
    setOpen(false);
    setActiveIndex(-1);
    setDraft('');
  };

  const openList = () => {
    if (disabled) return;
    setOpen(true);
    setActiveIndex(-1);
  };

  /** 提交一组去重后的选中项；与当前值相同时不调用上层。 */
  const commit = (next: readonly string[]): boolean => {
    if (disabled) return false;
    const deduped = uniqueStrings(next);
    if (sameStringList(deduped, selected)) {
      feedback.clearError();
      return true;
    }
    return feedback.apply(onCommit(deduped));
  };

  /** 切换一个选项：已选则去掉，未选则追加到末尾（防重复）。 */
  const toggleOption = (option: string): void => {
    if (disabled) return;
    if (selected.includes(option)) {
      commit(selected.filter((item) => item !== option));
    } else {
      commit([...selected, option]);
    }
  };

  /** 把弹层输入文本作为「新值」提交：已有选项切换；引用资源可自动扩展；自定义选项只能选列表项。 */
  const submitDraft = (): boolean => {
    if (disabled) return false;
    const raw = draft.trim();
    if (raw === '') return false;
    const match = matchChoiceKey(raw, options, displayLabel);
    const candidate = match.key ?? (match.ambiguous ? null : inline ? null : raw);
    if (candidate !== null && options.includes(candidate)) {
      toggleOption(candidate);
      setDraft('');
      setActiveIndex(-1);
      return true;
    }
    if (match.ambiguous) {
      feedback.fail(t('请从选项中选择'));
      return false;
    }
    if (inline) {
      feedback.fail(t('请从选项中选择'));
      return false;
    }
    if (candidate === null) return false;
    if (selected.includes(candidate)) {
      setDraft('');
      feedback.clearError();
      return true;
    }
    const ok = commit([...selected, candidate]);
    if (ok) {
      setDraft('');
      setActiveIndex(-1);
    }
    return ok;
  };

  const emptyText = inline
    ? options.length === 0
      ? t('还没有可选项')
      : t('没有匹配的选项')
    : targetMissing
      ? t('目标选择类型「{type}」不存在', { type: enumType })
      : options.length === 0
        ? t('目标选择类型还没有元素')
        : t('没有匹配的选项');
  // 禁用瞬间就收起（不等 effect），保证 aria-expanded / aria-controls 不会悬空指向未渲染的列表。
  const expanded = open && !disabled;

  return (
    <div
      ref={rootRef}
      className={`loom-enum loom-enum--multi ${compact ? 'is-compact' : ''} ${expanded ? 'is-open' : ''}`}
      data-testid={`${anchorId}-multi`}
      data-source={source}
      data-multiple="true"
    >
      <div className="loom-enum-row loom-multi-row">
        <div className="loom-multi-chips" role="group" aria-label={ariaLabel}>
          {selected.map((item) => (
            <span
              key={item}
              className="loom-multi-chip"
              data-testid={`${anchorId}-chip`}
              data-value={item}
            >
              <span className="loom-multi-chip-text" title={displayLabel(item)}>
                {displayLabel(item)}
              </span>
              {!inline && onRevealElement && (
                <button
                  type="button"
                  className="loom-multi-chip-btn"
                  data-testid={`${anchorId}-chip-reveal`}
                  data-value={item}
                  disabled={disabled}
                  title={t('查看「{value}」的卡片', { value: displayLabel(item) })}
                  aria-label={t('查看「{value}」的卡片', { value: displayLabel(item) })}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRevealElement({ type: enumType, name: item });
                  }}
                >
                  <Icon name="arrowRight" size={10} />
                </button>
              )}
              <button
                type="button"
                className="loom-multi-chip-btn is-remove"
                data-testid={`${anchorId}-chip-remove`}
                data-value={item}
                disabled={disabled}
                title={t('移除「{value}」', { value: displayLabel(item) })}
                aria-label={t('移除「{value}」', { value: displayLabel(item) })}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  commit(selected.filter((valueItem) => valueItem !== item));
                }}
              >
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="loom-multi-add"
            data-testid={`${anchorId}-toggle`}
            aria-label={t('添加选项')}
            title={t('添加选项')}
            aria-haspopup="listbox"
            aria-expanded={expanded}
            aria-controls={expanded ? listboxId : undefined}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (expanded) closeList();
              else openList();
            }}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
      </div>
      {expanded && (
        <div ref={listboxRef} className="loom-combo-list loom-multi-list">
          <input
            ref={inputRef}
            className="loom-multi-input"
            type="text"
            value={draft}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded={expanded}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined}
            aria-label={ariaLabel}
            aria-invalid={feedback.error ? true : undefined}
            placeholder={placeholderText === t('未选择') ? t('筛选选项…') : placeholderText}
            data-testid={`${anchorId}-input`}
            onChange={(event) => {
              setDraft(event.target.value);
              setActiveIndex(-1);
              if (feedback.error) feedback.clearError();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (highlightedIndex >= 0) {
                  const option = filtered[highlightedIndex];
                  toggleOption(option);
                  // 过滤后清除输入时，高亮保持在同一选项上，便于继续键盘操作。
                  setActiveIndex(options.indexOf(option));
                  if (draft !== '') setDraft('');
                  return;
                }
                submitDraft();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeList();
                feedback.clearError();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (disabled || filtered.length === 0) return;
                setActiveIndex((previous) =>
                  previous < 0 ? 0 : Math.min(previous + 1, filtered.length - 1),
                );
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (disabled || filtered.length === 0) return;
                setActiveIndex((previous) =>
                  previous < 0 ? filtered.length - 1 : Math.max(previous - 1, 0),
                );
              } else if (event.key === 'Home' && filtered.length > 0) {
                event.preventDefault();
                setActiveIndex(0);
              } else if (event.key === 'End' && filtered.length > 0) {
                event.preventDefault();
                setActiveIndex(filtered.length - 1);
              } else if (event.key === 'Tab') {
                closeList();
              }
            }}
          />
          <div
            id={listboxId}
            className="loom-multi-options"
            role="listbox"
            aria-multiselectable="true"
            aria-label={t('{label} 候选', { label: ariaLabel })}
          >
            {filtered.length > 0 ? (
              filtered.map((option, index) => {
                const active = selected.includes(option);
                const highlighted = index === highlightedIndex;
                return (
                  <button
                    type="button"
                    key={option}
                    id={optionId(index)}
                    role="option"
                    aria-selected={active}
                    tabIndex={-1}
                    data-loom-enum-index={index}
                    data-value={option}
                    className={`loom-combo-option loom-multi-option ${
                      active ? 'is-active' : ''
                    } ${highlighted ? 'is-highlighted' : ''}`}
                    data-testid={`${anchorId}-option`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      toggleOption(option);
                      setDraft('');
                      setActiveIndex(-1);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <span className="loom-combo-option-text">{displayLabel(option)}</span>
                    {active && <Icon name="check" size={12} />}
                  </button>
                );
              })
            ) : (
              <div className="loom-combo-empty">{emptyText}</div>
            )}
          </div>
          {canExtend && query !== '' && filtered.length > 0 && !options.includes(draft.trim()) && (
            <div className="loom-combo-hint">
              {t('按 Enter 新建「{value}」', { value: draft.trim() })}
            </div>
          )}
        </div>
      )}
      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}
