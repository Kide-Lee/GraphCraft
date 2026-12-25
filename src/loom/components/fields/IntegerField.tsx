/**
 * 整数字段控件：数字输入 + 左右（左 − / 右 +）步进按钮。
 * 输入失焦 / Enter 提交；非法输入与越界值回退并显示行内错误；步进不越过 min / max。
 */

import { useEffect, useRef, useState } from 'react';
import type { CommitResult, IntegerSpec, LoomDoc } from '../../types';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { clampNumber, formatNumberInput, useCommitFeedback } from './shared';

export interface IntegerFieldProps {
  doc: LoomDoc;
  spec: IntegerSpec;
  value: number;
  anchorId: string;
  ariaLabel: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: number): CommitResult;
}

export function IntegerField({
  spec,
  value,
  anchorId,
  ariaLabel,
  compact = false,
  disabled = false,
  onCommit,
}: IntegerFieldProps) {
  const t = useT();
  const [draft, setDraft] = useState(() => formatNumberInput(value));
  const feedback = useCommitFeedback();
  const inputRef = useRef<HTMLInputElement>(null);

  // 边界处禁用对应步进按钮：让「点了没反应」变成「看得出来不能再点」。
  const stepBase = Number.isFinite(value) ? value : spec.default;
  const atMin = spec.min !== undefined && stepBase <= spec.min;
  const atMax = spec.max !== undefined && stepBase >= spec.max;

  useEffect(() => {
    setDraft(formatNumberInput(value));
  }, [value]);

  const revert = () => {
    setDraft(formatNumberInput(value));
  };

  const commit = (candidate: string = draft): boolean => {
    const text = candidate.trim();
    if (text === '') {
      revert();
      feedback.clearError();
      return false;
    }
    const numeric = Number(text);
    if (!Number.isFinite(numeric)) {
      feedback.fail(t('请输入有效数字'));
      revert();
      return false;
    }
    if (!Number.isInteger(numeric)) {
      feedback.fail(t('请输入整数'));
      revert();
      return false;
    }
    if (spec.min !== undefined && numeric < spec.min) {
      feedback.fail(t('不能小于 {min}', { min: spec.min }));
      revert();
      return false;
    }
    if (spec.max !== undefined && numeric > spec.max) {
      feedback.fail(t('不能大于 {max}', { max: spec.max }));
      revert();
      return false;
    }
    if (numeric === value) {
      feedback.clearError();
      revert();
      return true;
    }
    const result = onCommit(numeric);
    if (!feedback.apply(result)) {
      revert();
      return false;
    }
    setDraft(formatNumberInput(numeric));
    return true;
  };

  /** 校验输入框里的草稿；合法返回数值，非法提示并返回 null。 */
  const readDraft = (): number | null => {
    const text = draft.trim();
    if (text === '') return null;
    const numeric = Number(text);
    if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) {
      feedback.fail(Number.isFinite(numeric) ? t('请输入整数') : t('请输入有效数字'));
      return null;
    }
    if (spec.min !== undefined && numeric < spec.min) {
      feedback.fail(t('不能小于 {min}', { min: spec.min }));
      return null;
    }
    if (spec.max !== undefined && numeric > spec.max) {
      feedback.fail(t('不能大于 {max}', { max: spec.max }));
      return null;
    }
    return numeric;
  };

  const nudge = (direction: 1 | -1) => {
    if (disabled) return;
    const step = Number.isFinite(spec.step) && spec.step > 0 ? spec.step : 1;
    // 先采用输入框里尚未提交的草稿，避免用户刚输入的值被步进静默吞掉。
    const typed = draft.trim() === formatNumberInput(value) ? value : readDraft();
    if (typed === null) {
      revert();
      return;
    }
    const base = typed;
    const candidate = Math.round(clampNumber(base + direction * step, spec.min, spec.max));
    if (candidate === base) {
      revert();
      return;
    }
    const result = onCommit(candidate);
    if (feedback.apply(result)) {
      setDraft(formatNumberInput(candidate));
    } else {
      revert();
    }
  };

  return (
    <div className={`loom-integer ${compact ? 'is-compact' : ''}`}>
      <div className="input-suffix stepper loom-stepper">
        <span className="stepper-buttons">
          <button
            type="button"
            className="stepper-btn loom-stepper-btn"
            data-testid={`${anchorId}-down`}
            tabIndex={-1}
            disabled={disabled || atMin}
            aria-label={t('{label} 减少 {step}', { label: ariaLabel, step: spec.step || 1 })}
            title={t('减少 {step}', { step: spec.step || 1 })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => nudge(-1)}
          >
            <Icon name="minus" size={12} strokeWidth={2.2} />
          </button>
          <button
            type="button"
            className="stepper-btn loom-stepper-btn"
            data-testid={`${anchorId}-up`}
            tabIndex={-1}
            disabled={disabled || atMax}
            aria-label={t('{label} 增加 {step}', { label: ariaLabel, step: spec.step || 1 })}
            title={t('增加 {step}', { step: spec.step || 1 })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => nudge(1)}
          >
            <Icon name="plus" size={12} strokeWidth={2.2} />
          </button>
        </span>
        <input
          ref={inputRef}
          className="input loom-number-input"
          type="number"
          inputMode="numeric"
          step={spec.step || 1}
          min={spec.min}
          max={spec.max}
          value={draft}
          disabled={disabled}
          data-testid={anchorId}
          aria-label={ariaLabel}
          aria-invalid={feedback.error ? true : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            feedback.clearError();
          }}
          onBlur={() => commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              revert();
              feedback.clearError();
            }
          }}
        />
      </div>
      {feedback.error && <div className="field-error">{feedback.error}</div>}
    </div>
  );
}
