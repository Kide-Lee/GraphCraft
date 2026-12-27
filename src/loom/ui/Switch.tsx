/**
 * 开关。
 *
 * 从 components/field-settings/inputs.tsx 迁入 ui/，逻辑与类名保持不变
 * （样式仍在 enum-settings.css 的 .loom-settings-switch），
 * 这样既有面板无需改动，控件实现只有这一份。
 *
 * 其余按钮属性（title / data-* / onPointerDown 等）原样透传：表格布尔单元格
 * 也用这一个开关，只是自行拦截冒泡并按单元格尺寸排布。
 */

import type { ButtonHTMLAttributes } from 'react';
import { cx } from './cx';

export interface SwitchProps
  extends Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    'checked' | 'defaultChecked' | 'onChange' | 'children' | 'type'
  > {
  checked: boolean;
  onChange(next: boolean): void;
  testId?: string;
  label?: string;
}

/** role="switch" 的按钮开关，支持 aria-checked 与键盘激活。 */
export function Switch({
  checked,
  onChange,
  testId,
  label,
  className,
  onClick,
  disabled,
  ...rest
}: SwitchProps) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      className={cx('loom-settings-switch', checked && 'is-on', className)}
      onClick={(event) => {
        onClick?.(event);
        // 调用方先处理自己的点击（例如表格单元格拦截冒泡），再统一翻转。
        if (!event.defaultPrevented) onChange(!checked);
      }}
    >
      <span className="loom-settings-switch-thumb" aria-hidden="true" />
    </button>
  );
}
