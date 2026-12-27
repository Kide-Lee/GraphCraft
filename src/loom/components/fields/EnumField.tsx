/**
 * 选择字段控件：单选为下拉选择，多选由 `EnumMultiCombo` 负责。
 *
 * 选项来源：
 * - `reference`（引用资源）：目标类型的有序元素作为候选；值非空时显示「查看卡片」按钮；
 *   只有允许自动扩展时才渲染为可输入 combobox（可过滤、Enter / 失焦提交新名称由 core 创建元素）；
 *   不允许自动扩展时只读，只能点击 / 键盘从候选中选择，避免让用户误以为可以输入新元素；
 * - `inline`（自定义选项）：字段自带的 `options` 作为候选；同样只读、只能从列表中选择，
 *   不显示「查看卡片」。
 *
 * 单选键盘：↑/↓ 在候选中移动高亮项（aria-activedescendant），Enter 采用高亮项或提交当前文本，
 * Esc 关闭并撤销草稿，Tab 提交当前文本；候选列表使用 listbox/option 语义。
 * `EnumCombo` 同时被字典选择键复用（字典键恒单选）。
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  CommitResult,
  ElementRef,
  EnumSpec,
  LoomDoc,
  OptionLabelMap,
  ScalarValue,
} from '../../types';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { choiceOptionDisplayFor } from '../../schema';
import { useCommitFeedback } from './shared';
import {
  choiceOptionsFor,
  matchChoiceKey,
  multiChoiceValue,
  singleChoiceValue,
  type ChoiceSource,
} from './choice';
import { EnumMultiCombo } from './MultiEnumField';
import './choice.css';

export interface EnumComboProps {
  doc: LoomDoc;
  /** 引用资源时的目标类型名称；自定义选项时传空串。 */
  enumType: string;
  /** 选项来源；缺省按「引用资源」处理（兼容仅传 enumType 的旧调用）。 */
  source?: ChoiceSource;
  /** 自定义选项列表（仅 source === 'inline' 时使用）。 */
  options?: string[];
  /** 自定义选项译文（仅 source === 'inline' 时使用）。 */
  optionLabels?: OptionLabelMap;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
  value: string;
  anchorId: string;
  ariaLabel: string;
  /** 顶层的「查看卡片」按钮 testid；缺省用 `${anchorId}-reveal`。 */
  revealTestId?: string;
  /** 输入未知值时是否可能被自动扩展（仅用于提示，不改变提交行为；仅引用资源生效）。 */
  allowNew?: boolean;
  compact?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  onCommit(next: string): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

export function EnumCombo({
  doc,
  enumType,
  source = 'reference',
  options: optionList,
  optionLabels,
  language,
  value,
  anchorId,
  ariaLabel,
  revealTestId,
  allowNew = false,
  compact = false,
  disabled = false,
  autoFocus = false,
  placeholder,
  onCommit,
  onRevealElement,
}: EnumComboProps) {
  const t = useT();
  const inline = source === 'inline';
  const canExtend = !inline && allowNew;
  const placeholderText = placeholder ?? t('未选择');
  const [draft, setDraft] = useState('');
  /** 用户是否在当前聚焦期间改动过输入（未改动时输入框只显示当前值的译文）。 */
  const [draftDirty, setDraftDirty] = useState(false);
  const [open, setOpen] = useState(false);
  /** 键盘 / 鼠标悬停高亮的候选下标；-1 表示未高亮。 */
  const [activeIndex, setActiveIndex] = useState(-1);
  const feedback = useCommitFeedback();
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const optionId = (index: number) => `${listboxId}-option-${index}`;

  const { options, targetMissing } = useMemo(
    () => choiceOptionsFor({ source, enumType, options: optionList ?? [] }, doc),
    [doc, source, enumType, optionList],
  );
  const hasSource = inline || !targetMissing;
  const displayLabel = (option: string): string =>
    choiceOptionDisplayFor(
      { source, enumType, options, optionLabels },
      option,
      doc,
      language,
    );

  useEffect(() => {
    if (!autoFocus || disabled) return;
    inputRef.current?.focus();
    setOpen(true);
    setActiveIndex(-1);
  }, [autoFocus, disabled]);

  // 高亮项滚动到可见范围（候选很多时键盘导航不会丢位置）。
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const list = listboxRef.current;
    if (!list) return;
    const node = list.querySelector<HTMLElement>(`[data-loom-enum-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const closeList = () => {
    setOpen(false);
    setActiveIndex(-1);
  };

  const resetDraft = (): void => {
    setDraft('');
    setDraftDirty(false);
  };

  const commit = (candidate: string, closeAfter = true): boolean => {
    if (disabled) return false;
    const next = candidate.trim();
    // 自定义选项只能从列表里选：键入的过滤文本不会提交，也不会被 core 当成新选项。
    if (inline && next !== '' && !options.includes(next)) {
      resetDraft();
      feedback.clearError();
      if (closeAfter) closeList();
      return false;
    }
    if (next === value) {
      resetDraft();
      feedback.clearError();
      if (closeAfter) closeList();
      return true;
    }
    const result = onCommit(next);
    const ok = feedback.apply(result);
    if (ok) {
      resetDraft();
      if (closeAfter) closeList();
    } else {
      resetDraft();
      setActiveIndex(-1);
    }
    return ok;
  };

  /** 把输入文本解析回原始键后提交；显示名与键重名时优先按原始键处理。 */
  const commitTyped = (closeAfter = true): boolean => {
    if (disabled) return false;
    const typed = draft.trim();
    const match = matchChoiceKey(typed, options, displayLabel);
    if (match.ambiguous) {
      resetDraft();
      feedback.clearError();
      if (closeAfter) closeList();
      return false;
    }
    if (match.key !== null) return commit(match.key, closeAfter);
    if (inline) {
      // 自定义选项的输入文本（包括显示名）不能作为新选项提交。
      resetDraft();
      feedback.clearError();
      if (closeAfter) closeList();
      return false;
    }
    // 引用资源且允许自动扩展：按输入原文交给 core 决定是否创建新元素。
    return commit(typed, closeAfter);
  };

  const typedText = draftDirty ? draft.trim() : '';
  const query = typedText.toLowerCase();
  const filtered = query
    ? options.filter(
        (option) =>
          option.toLowerCase().includes(query) || displayLabel(option).toLowerCase().includes(query),
      )
    : options;
  const inputText = draftDirty ? draft : displayLabel(value);
  const revealId = revealTestId ?? `${anchorId}-reveal`;
  const currentIsOption = value !== '' && options.includes(value);
  const highlightedIndex = activeIndex >= 0 && activeIndex < filtered.length ? activeIndex : -1;

  const openList = () => {
    if (disabled) return;
    setOpen(true);
    setActiveIndex(-1);
  };

  const emptyText = inline
    ? options.length === 0
      ? t('还没有可选项')
      : t('没有匹配的选项')
    : targetMissing
      ? t('目标选择类型「{type}」不存在', { type: enumType })
        : options.length === 0 && typedText === ''
        ? t('目标选择类型还没有元素')
        : canExtend
          ? t('按 Enter 新建「{value}」', { value: typedText })
          : t('目标选择类型中没有「{value}」', { value: typedText });

  return (
    <div
      className={`loom-enum ${compact ? 'is-compact' : ''} ${open ? 'is-open' : ''}${
        canExtend ? '' : ' is-readonly'
      }`}
      data-source={source}
      data-multiple="false"
    >
      <div className="loom-enum-row">
        <div className="loom-combo-box">
          <input
            ref={inputRef}
            className="input loom-combo-input"
            type="text"
            value={inputText}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            readOnly={!canExtend}
            aria-readonly={canExtend ? undefined : true}
            inputMode={canExtend ? undefined : 'none'}
            role="combobox"
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-controls={open ? listboxId : undefined}
            aria-activedescendant={open && highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined}
            aria-label={ariaLabel}
            aria-invalid={feedback.error ? true : undefined}
            placeholder={placeholderText}
            data-testid={`${anchorId}-input`}
            onChange={(event) => {
              if (!canExtend) return;
              setDraft(event.target.value);
              setDraftDirty(true);
              setOpen(true);
              setActiveIndex(-1);
              if (feedback.error) feedback.clearError();
            }}
            onFocus={openList}
            onClick={() => openList()}
            onBlur={() => {
              if (draftDirty) commitTyped(true);
              else closeList();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (open && highlightedIndex >= 0) commit(filtered[highlightedIndex], true);
                else if (draftDirty) commitTyped(true);
                else closeList();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                resetDraft();
                feedback.clearError();
                closeList();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (!open || disabled) {
                  openList();
                  return;
                }
                if (filtered.length === 0) return;
                setActiveIndex((previous) =>
                  previous < 0 ? 0 : Math.min(previous + 1, filtered.length - 1),
                );
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (!open || disabled) {
                  openList();
                  return;
                }
                if (filtered.length === 0) return;
                setActiveIndex((previous) =>
                  previous < 0 ? filtered.length - 1 : Math.max(previous - 1, 0),
                );
              } else if (event.key === 'Home' && open && filtered.length > 0) {
                event.preventDefault();
                setActiveIndex(0);
              } else if (event.key === 'End' && open && filtered.length > 0) {
                event.preventDefault();
                setActiveIndex(filtered.length - 1);
              } else if (event.key === 'Tab') {
                if (draftDirty) commitTyped(true);
                else closeList();
              }
            }}
          />
          <button
            type="button"
            className="loom-combo-toggle"
            data-testid={`${anchorId}-toggle`}
            aria-label={t('展开或收起「{label}」候选', { label: ariaLabel })}
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (disabled) return;
              if (open) closeList();
              else openList();
            }}
          >
            <Icon name="chevronDown" size={13} />
          </button>
        </div>
        {!inline && value !== '' && onRevealElement && (
          <button
            type="button"
            className="loom-reveal-btn"
            data-testid={revealId}
            disabled={disabled}
            title={t('查看「{value}」的卡片', { value: displayLabel(value) })}
            aria-label={t('查看「{value}」的卡片', { value: displayLabel(value) })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              closeList();
              onRevealElement({ type: enumType, name: value });
            }}
          >
            <Icon name="arrowRight" size={12} />
            <span>{t('查看卡片')}</span>
          </button>
        )}
      </div>
      {open && !disabled && (
        <div
          ref={listboxRef}
          id={listboxId}
          className="loom-combo-list"
          role="listbox"
          aria-label={t('{label} 候选', { label: ariaLabel })}
        >
          {filtered.length > 0 ? (
            filtered.map((option, index) => {
              const active = option === value;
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
                  className={`loom-combo-option ${active ? 'is-active' : ''} ${
                    highlighted ? 'is-highlighted' : ''
                  }`}
                  data-testid={`${anchorId}-option`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    commit(option, true);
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
          {hasSource && query !== '' && filtered.length > 0 && !currentIsOption && (
            <div className="loom-combo-hint">
              {inline
                ? t('请从选项中选择')
                : canExtend
                  ? t('按 Enter 使用新值「{value}」', { value: typedText })
                  : t('「{value}」不在可选元素中', { value: typedText })}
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

export interface EnumFieldProps {
  doc: LoomDoc;
  spec: EnumSpec;
  value: ScalarValue;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
  anchorId: string;
  ariaLabel: string;
  revealTestId?: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: ScalarValue): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

/** 选择字段值控件：按 spec.multiple 分发到单选 combobox 或多选标签控件。 */
export function EnumField(props: EnumFieldProps) {
  const { spec } = props;
  if (spec.multiple) {
    return (
      <EnumMultiCombo
        doc={props.doc}
        source={spec.source}
        enumType={spec.enumType}
        options={spec.options}
        optionLabels={spec.optionLabels}
        language={props.language}
        value={multiChoiceValue(spec, props.value)}
        anchorId={props.anchorId}
        ariaLabel={props.ariaLabel}
        allowNew={spec.autoExtend}
        compact={props.compact}
        disabled={props.disabled}
        onCommit={props.onCommit}
        onRevealElement={props.onRevealElement}
      />
    );
  }
  return (
    <EnumCombo
      doc={props.doc}
      source={spec.source}
      enumType={spec.enumType}
      options={spec.options}
      optionLabels={spec.optionLabels}
      language={props.language}
      value={singleChoiceValue(spec, props.value)}
      anchorId={props.anchorId}
      ariaLabel={props.ariaLabel}
      revealTestId={props.revealTestId}
      allowNew={spec.autoExtend}
      compact={props.compact}
      disabled={props.disabled}
      onCommit={props.onCommit}
      onRevealElement={props.onRevealElement}
    />
  );
}
