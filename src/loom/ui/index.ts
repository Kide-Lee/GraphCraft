/**
 * 共享控件统一出口。
 *
 * 约定：
 * - 所有控件从这里导入（`import { Button } from '../ui'`），禁止深层路径；
 * - 命名导出，不用默认导出；
 * - 控件只负责外观与交互，不持有业务状态。
 */

export { cx } from './cx';
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from './Button';
export { FieldRow, type FieldRowProps } from './FieldRow';
export { Switch, type SwitchProps } from './Switch';
export { NumberField, type NumberFieldProps } from './NumberField';
export { Segmented, type SegmentedOption, type SegmentedProps } from './Segmented';
export { SettingsField, type SettingsFieldProps } from './SettingsField';
export { useDialogFocus } from './useDialogFocus';
