/**
 * 颜色输入控件与颜色相关工具。
 *
 * 设置面板里三处会用到：
 * - color 字段的默认颜色 / 参考颜色（ScalarSpecForm）；
 * - 卡片主色（EnumSettingsPanel 的卡片样式）；
 * - 颜色字段的默认值（DefaultValueEditor）。
 *
 * 为什么不用 inspector-ui 的 ColorPickerPanel：设置面板只需要「颜色选择器 + 文本输入 +
 * 清除」这一组轻量控件，直接复用原生 `<input type="color">` 可以避免跨模块并行时
 * 依赖还没落地的接口。文本输入允许暂时保留非法内容（便于用户继续输入），
 * 失焦时自动规范化为 `#rrggbb` / `#rrggbbaa`。
 */

import type { CSSProperties, ReactNode } from 'react';
import type { FieldDef, FieldType, LoomDoc } from '../../types';
import { formatColor, normalizeColor, parseColor } from '../../color';
import { isValidColorString, makeDefaultField } from '../../schema';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';

/** 颜色文本是否合法（与 schema / color.ts 的解析范围一致）。 */
export function isValidColorText(raw: unknown): boolean {
  return isValidColorString(raw);
}

/** 规范化为 #rrggbb / #rrggbbaa；非法时返回 fallback。 */
export function normalizeColorText(raw: unknown, fallback = '#ffffff'): string {
  return normalizeColor(raw, fallback);
}

/**
 * `<input type="color">` 只认 6 位不透明 hex；把任意值转成它可用的格式。
 * 非法 / 空时使用 fallback。
 */
export function toPickerHex(raw: unknown, fallback = '#ffffff'): string {
  const rgba = parseColor(typeof raw === 'string' && raw.trim() ? raw : fallback, fallback);
  return formatColor({ ...rgba, a: 1 }).slice(0, 7);
}

/** 新建 color 字段时使用的参考色快捷添加候选。 */
export const QUICK_COLOR_SWATCHES: string[] = [
  '#ff6b6b',
  '#ffb454',
  '#ffd166',
  '#06d6a0',
  '#4cc9f0',
  '#7dd3fc',
  '#b49bff',
  '#f5a3c7',
  '#ffffff',
  '#111827',
];

/**
 * 兼容 schema.makeDefaultField 的本地封装：core-data 尚未落地 color 类型时，
 * 用它创建 color 字段会抛错，这里直接给出等价的默认 ColorSpec，
 * 避免设置面板在并行开发期间无法添加颜色字段。core 支持后自动走 schema。
 */
export function makeDefaultFieldSafe(name: string, type: FieldType, doc: LoomDoc, ownerTypeName: string): FieldDef {
  try {
    return makeDefaultField(name, type, doc, ownerTypeName);
  } catch (error) {
    if (type === 'color') {
      const def: FieldDef = { type: 'color', name, default: '#ffffff', swatches: [] };
      return def;
    }
    throw error;
  }
}

export interface ColorInputProps {
  /** 当前颜色文本（可能是用户输入到一半的非法文本）。 */
  value: string;
  onChange(next: string): void;
  testId?: string;
  /** `<input type="color">` 的 data-testid。 */
  pickerTestId?: string;
  clearTestId?: string;
  /** 传入即显示「清除」按钮。 */
  onClear?(): void;
  clearLabel?: string;
  ariaLabel: string;
  placeholder?: string;
  /** 文本为空 / 非法时原生颜色选择器使用的兜底色。 */
  fallbackColor?: string;
  disabled?: boolean;
  errorTestId?: string;
  /** true 时不显示内置的非法颜色提示（调用方自己展示错误）。 */
  silentInvalid?: boolean;
  /** 合法但非空时失焦自动规范化。 */
  normalizeOnBlur?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** 颜色文本输入 + 原生颜色选择器 + 可选清除按钮。 */
export function ColorInput({
  value,
  onChange,
  testId,
  pickerTestId,
  clearTestId,
  onClear,
  clearLabel,
  ariaLabel,
  placeholder,
  fallbackColor = '#ffffff',
  disabled,
  errorTestId,
  silentInvalid = false,
  normalizeOnBlur = true,
  className,
  style,
  children,
}: ColorInputProps) {
  const t = useT();
  const label = clearLabel ?? t('清除');
  const placeholderText = placeholder ?? t('例如 #ff6b6b');
  const trimmed = value.trim();
  const invalid = Boolean(trimmed) && !isValidColorText(trimmed);
  const pickerValue = toPickerHex(trimmed, fallbackColor);

  /** 原生取色器只认 6 位 hex；选色后沿用已有值的 alpha，避免透明度被悄悄清掉。 */
  const handlePickerChange = (raw: string) => {
    const picked = parseColor(raw, fallbackColor);
    const alpha = parseColor(trimmed || fallbackColor, fallbackColor).a;
    onChange(formatColor({ ...picked, a: alpha }));
  };

  const handleBlur = () => {
    if (!normalizeOnBlur) return;
    if (!trimmed || !isValidColorText(trimmed)) return;
    const next = normalizeColor(trimmed);
    if (next !== value) onChange(next);
  };

  return (
    <>
      <div className={`loom-settings-color-control${className ? ` ${className}` : ''}`} style={style}>
        <input
          type="color"
          className="loom-settings-color-picker"
          data-testid={pickerTestId}
          value={pickerValue}
          onChange={(event) => handlePickerChange(event.target.value)}
          aria-label={t('{label}（选择器）', { label: ariaLabel })}
          title={t('选择颜色')}
          disabled={disabled}
        />
        <input
          className={`input loom-settings-color-text${
            invalid ? ' has-error' : ''
          }`}
          data-testid={testId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={handleBlur}
          placeholder={placeholderText}
          spellCheck={false}
          autoComplete="off"
          aria-label={ariaLabel}
          aria-invalid={invalid || undefined}
          disabled={disabled}
        />
        {onClear ? (
          <button
            type="button"
            className="loom-settings-icon-btn"
            data-testid={clearTestId}
            onClick={onClear}
            title={label}
            aria-label={label}
            disabled={disabled}
          >
            <Icon name="close" size={13} />
          </button>
        ) : null}
        {children}
      </div>
      {invalid && !silentInvalid ? (
        <span
          className="loom-settings-field-error"
          data-testid={errorTestId ?? (testId ? `${testId}-error` : undefined)}
          role="alert"
        >
          {t('颜色格式不正确，请填写 #rrggbb 或 #rrggbbaa')}
        </span>
      ) : null}
    </>
  );
}
