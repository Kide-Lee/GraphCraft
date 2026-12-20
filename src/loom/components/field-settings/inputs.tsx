/**
 * 设置弹窗里的基础受控控件：开关、数字输入、分段按钮、带标签的表单格。
 *
 * 所有数字输入都做「有限数字解析」：空值在可空场景表示「不限制」，
 * 必填场景用 NaN 表示当前还没有合法数字（保存前校验会拦截）；非法文本不会进入文档。
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';

/* ── 开关 ─────────────────────────────────────────────────── */

export interface SwitchProps {
  checked: boolean;
  onChange(next: boolean): void;
  testId?: string;
  label?: string;
  disabled?: boolean;
}

/** role="switch" 的按钮开关，支持 aria-checked 与键盘激活。 */
export function Switch({ checked, onChange, testId, label, disabled }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      className={`loom-settings-switch${checked ? ' is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="loom-settings-switch-thumb" aria-hidden="true" />
    </button>
  );
}

/* ── 数字输入 ─────────────────────────────────────────────── */

function formatNumber(value: number | undefined): string {
  if (value === undefined) return '';
  if (!Number.isFinite(value)) return '';
  return String(value);
}

function parseNumberText(text: string, allowEmpty: boolean, integer: boolean): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return allowEmpty ? undefined : Number.NaN;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return allowEmpty ? undefined : Number.NaN;
  if (integer && !Number.isInteger(parsed)) return allowEmpty ? undefined : Number.NaN;
  return parsed;
}

export interface NumberFieldProps {
  /** undefined 表示空；NaN 表示必填项当前非法。 */
  value: number | undefined;
  onChange(next: number | undefined): void;
  /** true = 空表示「不限制」；false = 必填（空/非法以 NaN 传出，保存校验拦截）。 */
  allowEmpty?: boolean;
  integer?: boolean;
  testId?: string;
  ariaLabel: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

/**
 * 文本型数字输入：内部保留输入文本，只有解析出有限数字时才把数字交给上层；
 * 失焦时把文本规范化（非法输入回到当前上层值 / 空）。
 */
export function NumberField({
  value,
  onChange,
  allowEmpty = false,
  integer = false,
  testId,
  ariaLabel,
  placeholder,
  className,
  disabled,
}: NumberFieldProps) {
  const [text, setText] = useState(() => formatNumber(value));
  const lastValueRef = useRef<number | undefined>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    // 上层值被其它操作改变（切换类型、重设默认值等）时同步文本；
    // 自己刚刚发出的值保持用户正在输入的原样文本（例如「1.」）。
    if (Object.is(lastValueRef.current, value)) return;
    lastValueRef.current = value;
    const parsed = parseNumberText(text, allowEmpty, integer);
    if (Object.is(parsed, value)) return;
    setText(formatNumber(value));
  }, [value, text, allowEmpty, integer]);

  const handleChange = (raw: string) => {
    setText(raw);
    const parsed = parseNumberText(raw, allowEmpty, integer);
    lastValueRef.current = parsed;
    onChangeRef.current(parsed);
  };

  const handleBlur = () => {
    setText(formatNumber(value));
  };

  const invalid = !allowEmpty && (value === undefined || !Number.isFinite(value));

  return (
    <input
      type="text"
      className={`input loom-settings-number${className ? ` ${className}` : ''}`}
      value={text}
      onChange={(event) => handleChange(event.target.value)}
      onBlur={handleBlur}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      data-testid={testId}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      placeholder={placeholder}
      inputMode={integer ? 'numeric' : 'decimal'}
      spellCheck={false}
      autoComplete="off"
      disabled={disabled}
    />
  );
}

/* ── 分段按钮 ─────────────────────────────────────────────── */

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  testId?: string;
  title?: string;
}

export interface SegmentedProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange(next: T): void;
  ariaLabel: string;
  testId?: string;
  disabled?: boolean;
}

export function Segmented<T extends string>({ value, options, onChange, ariaLabel, testId, disabled }: SegmentedProps<T>) {
  return (
    <div className="loom-settings-seg" role="group" aria-label={ariaLabel} data-testid={testId}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`loom-settings-seg-btn${active ? ' is-active' : ''}`}
            aria-pressed={active}
            data-testid={option.testId}
            title={option.title}
            disabled={disabled}
            onClick={() => {
              if (!active) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ── 表单格 ───────────────────────────────────────────────── */

export interface SettingsFieldProps {
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}

/** 小号标签 + 控件的纵向表单格。 */
export function SettingsField({ label, hint, className, children }: SettingsFieldProps) {
  return (
    <div className={`loom-settings-cell${className ? ` ${className}` : ''}`}>
      <span className="loom-settings-label">{label}</span>
      {children}
      {hint ? <span className="loom-settings-hint">{hint}</span> : null}
    </div>
  );
}
