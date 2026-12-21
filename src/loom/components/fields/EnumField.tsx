/**
 * 枚举字段控件：可输入的 combobox。
 *
 * - 目标枚举类型的元素作为候选，聚焦 / 点击箭头展开，可按输入过滤；
 * - 可以键入任意新值，Enter / 失焦 / 选择候选时提交；autoExtend=false 等失败由 App 返回
 *   CommitResult.ok=false，控件回退草稿并在字段下方显示行内错误；
 * - 值非空时显示「查看卡片」按钮（目标类型不可作卡片时 App 会 toast 说明）；
 * - 空值占位为「未分类」；
 * - `EnumCombo` 同时被字典枚举键复用。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CommitResult, ElementRef, EnumSpec, LoomDoc } from '../../types';
import { getType, orderedElementNames } from '../../schema';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { useCommitFeedback } from './shared';

export interface EnumComboProps {
  doc: LoomDoc;
  enumType: string;
  value: string;
  anchorId: string;
  ariaLabel: string;
  /** 顶层的「查看卡片」按钮 testid；缺省用 `${anchorId}-reveal`。 */
  revealTestId?: string;
  /** 输入未知值时是否可能被自动扩展（仅用于提示，不改变提交行为）。 */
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
  const placeholderText = placeholder ?? t('未分类');
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  const feedback = useCommitFeedback();
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const target = getType(doc, enumType);
  const options = useMemo(() => (target ? orderedElementNames(target) : []), [target]);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    setOpen(true);
  }, [autoFocus]);

  const commit = (candidate: string = draft, closeAfter = true): boolean => {
    if (disabled) return false;
    const next = candidate.trim();
    if (next === value) {
      setDraft(value);
      feedback.clearError();
      if (closeAfter) setOpen(false);
      return true;
    }
    const result = onCommit(next);
    const ok = feedback.apply(result);
    if (ok) {
      setDraft(next);
      if (closeAfter) setOpen(false);
    } else {
      setDraft(value);
    }
    return ok;
  };

  const searching = draft.trim() !== value.trim();
  const query = searching ? draft.trim().toLowerCase() : '';
  const filtered = query ? options.filter((option) => option.toLowerCase().includes(query)) : options;
  const revealId = revealTestId ?? `${anchorId}-reveal`;
  const currentIsOption = value !== '' && options.includes(value);

  return (
    <div ref={wrapperRef} className={`loom-enum ${compact ? 'is-compact' : ''} ${open ? 'is-open' : ''}`}>
      <div className="loom-enum-row">
        <div className="loom-combo-box">
          <input
            ref={inputRef}
            className="input loom-combo-input"
            type="text"
            value={draft}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            aria-invalid={feedback.error ? true : undefined}
            placeholder={placeholderText}
            data-testid={`${anchorId}-input`}
            onChange={(event) => {
              setDraft(event.target.value);
              setOpen(true);
              if (feedback.error) feedback.clearError();
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => commit(draft, true)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commit(draft, true);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setDraft(value);
                feedback.clearError();
                setOpen(false);
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                setOpen(true);
              } else if (event.key === 'Tab') {
                commit(draft, true);
              }
            }}
          />
          <button
            type="button"
            className="loom-combo-toggle"
            data-testid={`${anchorId}-toggle`}
            aria-label={t('展开或收起「{label}」候选', { label: ariaLabel })}
            aria-expanded={open}
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (disabled) return;
              setOpen((prev) => !prev);
            }}
          >
            <Icon name="chevronDown" size={13} />
          </button>
        </div>
        {value !== '' && onRevealElement && (
          <button
            type="button"
            className="loom-reveal-btn"
            data-testid={revealId}
            title={t('查看「{value}」的卡片', { value })}
            aria-label={t('查看「{value}」的卡片', { value })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setOpen(false);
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
          className="loom-combo-list"
          role="listbox"
          aria-label={t('{label} 候选', { label: ariaLabel })}
        >
          {filtered.length > 0 ? (
            filtered.map((option) => {
              const active = option === value;
              return (
                <button
                  type="button"
                  key={option}
                  role="option"
                  aria-selected={active}
                  className={`loom-combo-option ${active ? 'is-active' : ''}`}
                  data-testid={`${anchorId}-option`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    commit(option, true);
                  }}
                >
                  <span className="loom-combo-option-text">{option}</span>
                  {active && <Icon name="check" size={12} />}
                </button>
              );
            })
          ) : (
            <div className="loom-combo-empty">
              {!target
                ? t('目标枚举类型「{type}」不存在', { type: enumType })
                : draft.trim() !== ''
                  ? allowNew
                    ? t('按 Enter 新建「{value}」', { value: draft.trim() })
                    : t('目标类型中没有「{value}」', { value: draft.trim() })
                  : t('目标类型还没有元素')}
            </div>
          )}
          {target && query !== '' && filtered.length > 0 && !currentIsOption && (
            <div className="loom-combo-hint">
              {allowNew
                ? t('按 Enter 使用新值「{value}」', { value: draft.trim() })
                : t('「{value}」不在目标枚举中', { value: draft.trim() })}
            </div>
          )}
        </div>
      )}
      {feedback.error && <div className="field-error">{feedback.error}</div>}
    </div>
  );
}

export interface EnumFieldProps {
  doc: LoomDoc;
  spec: EnumSpec;
  value: string;
  anchorId: string;
  ariaLabel: string;
  revealTestId?: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: string): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

export function EnumField(props: EnumFieldProps) {
  const { spec, ...rest } = props;
  return (
    <EnumCombo
      {...rest}
      enumType={spec.enumType}
      allowNew={spec.autoExtend}
    />
  );
}
