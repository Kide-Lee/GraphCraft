/** 布尔字段控件：复用 ui/Switch（role="switch"），点击立即提交并保留错误反馈。 */

import type { BooleanSpec, CommitResult, LoomDoc } from '../../types';
import { useT } from '../../i18n';
import { Switch } from '../../ui';
import { useCommitFeedback } from './shared';
// Switch 的样式仍定义在 enum-settings.css（设置面板样式表）。检查器可能在
// 设置面板首次打开前就渲染本控件，这里显式引入，避免开关没有样式。
import '../enum-settings.css';

export interface BooleanFieldProps {
  doc: LoomDoc;
  spec: BooleanSpec;
  value: boolean;
  anchorId: string;
  ariaLabel: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: boolean): CommitResult;
}

export function BooleanField({
  value,
  anchorId,
  ariaLabel,
  compact = false,
  disabled = false,
  onCommit,
}: BooleanFieldProps) {
  const t = useT();
  const feedback = useCommitFeedback();

  const toggle = (next: boolean) => {
    if (disabled) return;
    feedback.apply(onCommit(next));
  };

  return (
    <div className={`loom-boolean ${compact ? 'is-compact' : ''}`}>
      <Switch checked={value} onChange={toggle} testId={anchorId} label={ariaLabel} disabled={disabled} />
      <span className="loom-switch-label">{value ? t('开启') : t('关闭')}</span>
      {feedback.error && <div className="field-error">{feedback.error}</div>}
    </div>
  );
}
