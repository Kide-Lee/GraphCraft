/**
 * 字段「标题 + 控件」行布局：全库唯一的“标签挨着控件”实现。
 *
 * 右栏检查器（Inspector）的整数字段、小数字段、短文本、布尔值、枚举、文件、
 * 颜色、三维向量字段，以及左栏字段设置里的同类设置项（SettingsField）都走
 * 这一套结构，保证两处的紧凑行长得一样：
 *
 * - `inline`（默认）：标题在左、控件在右，同一行。标题列宽由外层容器用
 *   `--loom-field-row-label-w` 指定；标题过长时折行收住，控件列 `min-width: 0`，
 *   所以窄栏不会溢出；
 * - `stacked`：标题居上、控件在下，用于长文本 / 数组 / 字典等需要整行宽度的控件。
 *
 * 这里只保留「标题（可带右侧计数徽标）+ 控件」两列：不再有额外的说明行，
 * 真正需要展示的校验错误由控件自己在控件列内渲染（`.field-error` /
 * `.loom-settings-field-error`），不占用这一层的布局槽位。
 *
 * 组件只做排布，不持有状态、不生成文案；可访问性仍由控件自己的
 * `aria-label` / `role` 承担，标题不会替代控件的可访问名称。
 */

import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx';
// Vite 负责处理 CSS 副作用导入；`*.css` 的全局类型声明由 shell / vite-env 统一提供。
// @ts-ignore -- CSS side-effect import
import './field-row.css';

export interface FieldRowProps extends HTMLAttributes<HTMLDivElement> {
  /** 标题文本：既用于显示，也写进 `title` 以便省略时查看全文。 */
  label: string;
  /** 标题右侧的小徽标（数组 / 字典的条目数量等）。 */
  trailing?: ReactNode;
  /** true = 标题在上、控件在下（长文本 / 数组 / 字典等需要整行宽度的控件）。 */
  stacked?: boolean;
  /** 追加到标题文本上的类名（例如设置面板的 `.loom-settings-label`）。 */
  labelClassName?: string;
  /** 追加到控件容器上的类名。 */
  controlClassName?: string;
  children: ReactNode;
}

export function FieldRow({
  label,
  trailing,
  stacked = false,
  labelClassName,
  controlClassName,
  className,
  children,
  ...rest
}: FieldRowProps) {
  return (
    <div
      {...rest}
      className={cx('loom-field-row', stacked ? 'is-stacked' : 'is-inline', className)}
    >
      <div className="loom-field-row-label">
        <span className={cx('loom-field-row-label-text', labelClassName)} title={label}>
          {label}
        </span>
        {trailing ? <span className="loom-field-row-trailing">{trailing}</span> : null}
      </div>
      <div className={cx('loom-field-row-control', controlClassName)}>{children}</div>
    </div>
  );
}
