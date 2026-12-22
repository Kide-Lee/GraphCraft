/**
 * 小数字段控件：滑动条 + 刻度 + 吸附 + 精确数字输入。
 *
 * - 滑动条映射 [sliderLeft, sliderRight]；值超出该区间时滑块饱和在端点，输入框仍可写完整值；
 * - 刻度在轨道对应比例处画短竖线（不是原生 datalist）；
 * - snapToTicks 开启时只有拖动值落在刻度死区（±deadZone）内才吸附到该刻度，否则保留拖动值；
 *   数字输入不受吸附影响；
 * - 当前值与数字输入、存储使用同一个格式化（最多 6 位小数、去掉浮点尾差），
 *   避免「当前 0.33 / 输入 0.334」式的显示与数据不一致。
 *
 * 两种排布：
 * - 默认（数组 / 字典 / 表格等）：当前值 + 数字输入一行、滑动条整行；
 * - `inline`（右栏检查器的一行式字段）：滑动条与数字输入并排同一行，标题由外层字段行提供。
 */

import { useEffect, useState } from 'react';
import type { CommitResult, DecimalSpec, LoomDoc } from '../../types';
import { snapDecimalValueToTicks } from '../../schema';
import { useT } from '../../i18n';
import {
  clampNumber,
  formatNumberInput,
  roundTo,
  useCommitFeedback,
} from './shared';

export interface DecimalFieldProps {
  doc: LoomDoc;
  spec: DecimalSpec;
  value: number;
  anchorId: string;
  ariaLabel: string;
  compact?: boolean;
  /** true = 滑动条与数字输入并排一行（标题由外层字段行提供）。 */
  inline?: boolean;
  disabled?: boolean;
  onCommit(next: number): CommitResult;
}

export function DecimalField({
  spec,
  value,
  anchorId,
  ariaLabel,
  compact = false,
  inline = false,
  disabled = false,
  onCommit,
}: DecimalFieldProps) {
  const t = useT();
  const [draft, setDraft] = useState(() => formatNumberInput(value));
  const feedback = useCommitFeedback();

  useEffect(() => {
    setDraft(formatNumberInput(value));
  }, [value]);

  const left = Number.isFinite(spec.sliderLeft) ? spec.sliderLeft : 0;
  const right = Number.isFinite(spec.sliderRight) ? spec.sliderRight : 1;
  const span = right - left;
  const ticks = spec.ticks.filter((tick) => Number.isFinite(tick) && tick > left && tick < right);

  const sliderValue = clampNumber(Number.isFinite(value) ? value : spec.default, left, right);
  const percent = span > 0 ? ((sliderValue - left) / span) * 100 : 0;
  // 与数字输入/存储共用格式化；值缺失时保留原来的占位符。
  const currentText = Number.isFinite(value) ? formatNumberInput(value) : '—';
  // 极靠近的刻度在 300px 宽滑动条上会黏成一条粗线；按百分比间距过滤过近刻度（不改变配置）。
  const renderTicks: number[] = [];
  for (const tick of [...ticks].sort((a, b) => a - b)) {
    const tickPercent = span > 0 ? ((tick - left) / span) * 100 : 0;
    const previous = renderTicks[renderTicks.length - 1];
    if (previous !== undefined) {
      const previousPercent = span > 0 ? ((previous - left) / span) * 100 : 0;
      if (tickPercent - previousPercent < 1.8) continue;
    }
    renderTicks.push(tick);
  }

  const revert = () => setDraft(formatNumberInput(value));

  const commitNumber = (raw: string): boolean => {
    const text = raw.trim();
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

  const commitSlider = (raw: number) => {
    if (disabled) return;
    let next = roundTo(raw, 3);
    if (spec.snapToTicks) {
      // 只有落在某个刻度 ±死区半径内（含边界）才吸附；死区外保持拖动值。
      const snapped = snapDecimalValueToTicks(raw, ticks, { sliderLeft: left, sliderRight: right });
      if (snapped !== null) next = snapped;
    }
    next = clampNumber(next, spec.min, spec.max);
    if (next === value) return;
    const result = onCommit(next);
    if (feedback.apply(result)) {
      setDraft(formatNumberInput(next));
    }
  };

  const sliderNode = (
    <div className="loom-slider">
      <span className="loom-slider-rail" aria-hidden="true" />
      <span
        className="loom-slider-fill"
        style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
        aria-hidden="true"
      />
      <span className="loom-slider-ticks" aria-hidden="true">
        {renderTicks.map((tick, index) => {
          const tickPercent = span > 0 ? ((tick - left) / span) * 100 : 0;
          return (
            <span
              key={`${tick}-${index}`}
              className="loom-slider-tick"
              style={{ left: `${Math.max(0, Math.min(100, tickPercent))}%` }}
              title={t('刻度 {tick}', { tick: formatNumberInput(tick) })}
            />
          );
        })}
      </span>
      <input
        className="loom-slider-input"
        type="range"
        min={left}
        max={right}
        step="any"
        value={sliderValue}
        disabled={disabled}
        data-testid={`${anchorId}-slider`}
        aria-label={t('{label} 滑动条', { label: ariaLabel })}
        onChange={(event) => commitSlider(Number(event.target.value))}
      />
    </div>
  );

  const numberNode = (
    <input
      className="input loom-decimal-number"
      type="number"
      inputMode="decimal"
      step="any"
      min={spec.min}
      max={spec.max}
      value={draft}
      disabled={disabled}
      data-testid={`${anchorId}-input`}
      aria-label={ariaLabel}
      aria-invalid={feedback.error ? true : undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        feedback.clearError();
      }}
      onBlur={() => commitNumber(draft)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitNumber(draft);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          revert();
          feedback.clearError();
        }
      }}
    />
  );

  if (inline) {
    return (
      <div className={`loom-decimal is-inline ${compact ? 'is-compact' : ''}`}>
        <div className="loom-decimal-row">
          {sliderNode}
          {numberNode}
        </div>
        {feedback.error && <div className="field-error">{feedback.error}</div>}
      </div>
    );
  }

  return (
    <div className={`loom-decimal ${compact ? 'is-compact' : ''}`}>
      <div className="loom-decimal-head">
        <span
          className="loom-decimal-value"
          title={t('当前值 {value}', { value: currentText })}
        >
          {t('当前')} {currentText}
        </span>
        {numberNode}
      </div>

      {sliderNode}

      {feedback.error && <div className="field-error">{feedback.error}</div>}
    </div>
  );
}
