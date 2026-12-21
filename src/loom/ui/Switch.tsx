/**
 * 开关。
 *
 * 从 components/field-settings/inputs.tsx 迁入 ui/，逻辑与类名保持不变
 * （样式仍在 enum-settings.css 的 .loom-settings-switch），
 * 这样既有面板无需改动，控件实现只有这一份。
 */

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
