/**
 * 设置面板里的「小号标签 + 控件 + 提示」纵向表单格。
 *
 * 从 components/field-settings/inputs.tsx 迁入 ui/。
 */

import type { ReactNode } from 'react';

export interface SettingsFieldProps {
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}

export function SettingsField({ label, hint, className, children }: SettingsFieldProps) {
  return (
    <div className={`loom-settings-cell${className ? ` ${className}` : ''}`}>
      <span className="loom-settings-label">{label}</span>
      {children}
      {hint ? <span className="loom-settings-hint">{hint}</span> : null}
    </div>
  );
}
