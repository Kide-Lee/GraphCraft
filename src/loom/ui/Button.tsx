/**
 * 共享按钮：全库唯一的按钮实现。
 *
 * 与 styles.css 的 .btn（6 个变体类）等价，但变体用枚举而不是类名组合：
 *   .btn            → <Button>                        （默认 subtle）
 *   .btn-primary    → variant="primary"
 *   .btn-ghost      → variant="ghost"
 *   .btn-outline    → variant="outline"
 *   .btn-subtle     → variant="subtle"
 *   .btn-danger-ghost → variant="danger"
 *   .btn-block      → block
 *   .btn-lg         → size="lg"
 */

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'subtle' | 'ghost' | 'outline' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** 撑满容器宽度（对应 .btn-block）。 */
  block?: boolean;
  /** 前置图标。 */
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'subtle', size = 'md', block = false, icon, className, type = 'button', children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-ui-button=""
      className={cx(
        styles.button,
        styles[variant],
        size !== 'md' && styles[size],
        block && styles.block,
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
});
