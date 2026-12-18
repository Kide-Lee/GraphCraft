import type { Ref } from 'react';
import { Icon } from './Icon';

interface NumberStepperProps {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  step?: number;
  /** 无障碍标签 */
  label: string;
  /** 自定义右侧后缀，例如「秒」；与 suffix 二者取一 */
  suffix?: string;
  /** 是否在数值前显示「×」这类前缀 */
  prefix?: string;
  className?: string;
  hasError?: boolean;
  /** 输入框内容允许为空字符串（编辑过程中）时使用 */
  raw?: string;
  onRawChange?: (raw: string) => void;
  title?: string;
  inputRef?: Ref<HTMLInputElement>;
  invalid?: boolean;
}

function roundTo(value: number, step: number): number {
  const digits = step < 1 ? String(step).split('.')[1]?.length ?? 2 : 0;
  return Number(value.toFixed(digits));
}

/**
 * 数字输入 + 上下步进按钮。
 * 保留原生 number 输入框（可直接键入、滚轮、方向键），
 * 同时在右侧提供明确可点的 − / + 两个按钮。
 */
export function NumberStepper({
  value,
  onChange,
  min = 0,
  step = 1,
  label,
  suffix,
  prefix,
  className = '',
  hasError = false,
  raw,
  onRawChange,
  title,
  inputRef,
  invalid = false,
}: NumberStepperProps) {
  const clamp = (next: number) => {
    const bounded = Math.max(min, Number.isFinite(next) ? next : min);
    return roundTo(bounded, step);
  };
  const nudge = (direction: 1 | -1) => {
    const base = Number.isFinite(value) ? value : min;
    onChange(clamp(base + direction * step));
  };
  return (
    <div className={`input-suffix stepper ${className} ${hasError ? 'has-error' : ''}`}>
      {prefix && <span className="stepper-prefix">{prefix}</span>}
      <input
        ref={inputRef}
        className="input"
        type="number"
        min={min}
        step={step}
        value={raw ?? (Number.isFinite(value) ? value : 0)}
        onChange={(event) =>
          raw === undefined
            ? onChange(clamp(Number(event.target.value)))
            : onRawChange?.(event.target.value)
        }
        aria-label={label}
        aria-invalid={invalid || undefined}
        title={title ?? label}
      />
      {suffix && <span className="stepper-suffix">{suffix}</span>}
      <span className="stepper-buttons">
        <button
          type="button"
          className="stepper-btn"
          onClick={() => nudge(-1)}
          aria-hidden="true"
          title={`减少 ${step}`}
          tabIndex={-1}
        >
          <Icon name="minus" size={11} />
        </button>
        <button
          type="button"
          className="stepper-btn"
          onClick={() => nudge(1)}
          aria-hidden="true"
          title={`增加 ${step}`}
          tabIndex={-1}
        >
          <Icon name="plus" size={11} />
        </button>
      </span>
    </div>
  );
}
