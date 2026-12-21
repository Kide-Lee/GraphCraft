/**
 * 文本型数字输入。
 *
 * 语义（必须在任何重构中保留）：
 * - undefined 表示空（allowEmpty 时代表「不限制」）；
 * - NaN 表示必填项当前非法，由保存前校验拦截；
 * - 内部保留用户正在输入的原文（如「1.」），上层值被外部改变时才回写。
 *
 * 非法输入与「真正的空值」分开处理：allowEmpty 下只有空白文本才表示
 * 「不限制」；非空但解析失败（或 integer 下不是整数）不会静默清空上层值，
 * 而是保留上一有效值并给出一句行内提示。必填项继续以 NaN 传出，保持既有
 * 「保存前校验拦截」链路不变。
 */

import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { useT } from '../i18n';

/** 输入文本的解析结果：真正空 / 合法数字 / 非法。 */
type ParsedInput =
  | { kind: 'empty' }
  | { kind: 'number'; value: number }
  | { kind: 'invalid' };

function formatNumber(value: number | undefined): string {
  if (value === undefined) return '';
  if (!Number.isFinite(value)) return '';
  return String(value);
}

function parseNumberText(text: string, integer: boolean): ParsedInput {
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'empty' };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return { kind: 'invalid' };
  if (integer && !Number.isInteger(parsed)) return { kind: 'invalid' };
  return { kind: 'number', value: parsed };
}

/** 输入框 + 行内提示的纵向容器；在设置网格与行内控件里都能自然撑满。 */
const FIELD_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  minWidth: 0,
  flex: '1 1 auto',
};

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
  const t = useT();
  const [text, setText] = useState(() => formatNumber(value));
  const [error, setError] = useState<string | null>(null);
  const lastValueRef = useRef<number | undefined>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const errorId = useId();

  useEffect(() => {
    // 上层值被其它操作改变（切换类型、重设默认值等）时同步文本；
    // 自己刚刚发出的值保持用户正在输入的原样文本（例如「1.」）。
    if (Object.is(lastValueRef.current, value)) return;
    lastValueRef.current = value;
    const parsed = parseNumberText(text, integer);
    const parsedValue =
      parsed.kind === 'number' ? parsed.value : allowEmpty && parsed.kind === 'empty' ? undefined : Number.NaN;
    setError(null);
    if (Object.is(parsedValue, value)) return;
    setText(formatNumber(value));
  }, [value, text, allowEmpty, integer]);

  const handleChange = (raw: string) => {
    setText(raw);
    const parsed = parseNumberText(raw, integer);
    if (parsed.kind === 'invalid') {
      // allowEmpty：保留上一有效值，绝不把非法输入当成「不限制」清空。
      // 必填：仍以 NaN 传出，交给保存前校验，行为与改造前一致。
      setError(integer ? t('请输入整数') : t('请输入有效数字'));
      if (!allowEmpty) {
        lastValueRef.current = Number.NaN;
        onChangeRef.current(Number.NaN);
      }
      return;
    }
    setError(null);
    const next = parsed.kind === 'empty' ? (allowEmpty ? undefined : Number.NaN) : parsed.value;
    lastValueRef.current = next;
    onChangeRef.current(next);
  };

  const handleBlur = () => {
    setText(formatNumber(value));
  };

  const invalid = Boolean(error) || (!allowEmpty && (value === undefined || !Number.isFinite(value)));

  return (
    <div style={FIELD_STYLE}>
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
        aria-describedby={error ? errorId : undefined}
        placeholder={placeholder}
        inputMode={integer ? 'numeric' : 'decimal'}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
      />
      {error ? (
        <span
          id={errorId}
          className="loom-settings-field-error"
          role="alert"
          data-testid={testId ? `${testId}-error` : undefined}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}
