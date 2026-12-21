/**
 * 文本型数字输入。
 *
 * 语义（必须在任何重构中保留）：
 * - undefined 表示空（allowEmpty 时代表「不限制」）；
 * - NaN 表示必填项当前非法，由保存前校验拦截；
 * - 内部保留用户正在输入的原文（如「1.」），上层值被外部改变时才回写。
 */

import { useEffect, useRef, useState } from 'react';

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
