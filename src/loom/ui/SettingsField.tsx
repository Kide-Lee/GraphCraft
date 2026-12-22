/**
 * 设置面板里的「小号标签 + 控件」表单格。
 *
 * 从 components/field-settings/inputs.tsx 迁入 ui/。
 *
 * 布局统一交给 `FieldRow`（与右栏检查器共用同一套行列结构）：
 * - 默认 `inline`：标签与控件同一行，精简纵向空间；标签列宽由外层容器用
 *   `--loom-field-row-label-w` 指定，窄面板里标签折行、控件先收窄；
 * - `inline={false}`：标签在上、控件在下，用于文本域、自定义目录等宽控件。
 *
 * 不再接收说明文字属性：说明文字不再占用独立行；真正需要展示的校验错误
 * 由调用方作为 children 放在控件后面（`.loom-settings-field-error`）。
 */

import type { ReactNode } from 'react';
import { FieldRow } from './FieldRow';
import { cx } from './cx';

export interface SettingsFieldProps {
  label: string;
  className?: string;
  /** false = 标签在上、控件在下（长文本、宽控件等需要整行宽度的场景）。 */
  inline?: boolean;
  children: ReactNode;
}

export function SettingsField({
  label,
  className,
  inline = true,
  children,
}: SettingsFieldProps) {
  return (
    <FieldRow
      stacked={!inline}
      className={cx('loom-settings-cell', inline ? 'is-inline' : null, className)}
      label={label}
      labelClassName="loom-settings-label"
    >
      {children}
    </FieldRow>
  );
}
