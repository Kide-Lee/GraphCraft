/**
 * 颜色输入控件与颜色相关工具。
 *
 * 设置面板里三处会用到：
 * - color 字段的默认颜色 / 参考颜色（ScalarSpecForm）；
 * - 卡片主色（EnumSettingsPanel 的卡片样式）；
 * - 颜色字段的默认值（DefaultValueEditor）。
 *
 * 调色盘与右栏完全一致：色块按钮 + 浮层直接复用 `fields/ColorField` 的
 * `ColorSwatchButton`（同一个 `ColorPickerPanel`、同一套浮层定位 / Esc 关闭 / 焦点归还），
 * 这里只额外保留设置面板需要的 hex 文本输入与清除按钮。文本输入允许暂时保留非法内容
 * （便于用户继续输入），失焦时自动规范化为 `#rrggbb` / `#rrggbbaa`。
 */

import type { CSSProperties, ReactNode } from 'react';
import type { FieldDef, FieldType, LoomDoc } from '../../types';
import { normalizeColor } from '../../color';
import { isValidColorString, makeDefaultField } from '../../schema';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { ColorSwatchButton } from '../fields/ColorField';

/** 颜色文本是否合法（与 schema / color.ts 的解析范围一致）。 */
export function isValidColorText(raw: unknown): boolean {
  return isValidColorString(raw);
}

/** 规范化为 #rrggbb / #rrggbbaa；非法时返回 fallback。 */
export function normalizeColorText(raw: unknown, fallback = '#ffffff'): string {
  return normalizeColor(raw, fallback);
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
  /** 色块按钮（调色盘入口）的 data-testid；缺省按 testId 派生。 */
  pickerTestId?: string;
  clearTestId?: string;
  /** 传入即显示「清除」按钮。 */
  onClear?(): void;
  clearLabel?: string;
  ariaLabel: string;
  placeholder?: string;
  /** 文本为空 / 非法时色块与调色盘使用的兜底色。 */
  fallbackColor?: string;
  /** 可选参考色，渲染在调色盘底部。 */
  swatches?: string[];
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

/** 色块调色盘 + 颜色文本输入 + 可选清除按钮。 */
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
  swatches,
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
  const anchorId = pickerTestId ?? (testId ? `${testId}-picker` : 'settings-color-picker');
  /** 调色盘只吃合法颜色：文本框里正输入一半时，色块先用兜底色。 */
  const swatchValue = normalizeColorText(trimmed, fallbackColor);

  const handleBlur = () => {
    if (!normalizeOnBlur) return;
    if (!trimmed || !isValidColorText(trimmed)) return;
    const next = normalizeColor(trimmed);
    if (next !== value) onChange(next);
  };

  return (
    <>
      <div className={`loom-settings-color-control${className ? ` ${className}` : ''}`} style={style}>
        <ColorSwatchButton
          value={swatchValue}
          onChange={onChange}
          swatches={swatches}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          disabled={disabled}
          compact
          showHex={false}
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
