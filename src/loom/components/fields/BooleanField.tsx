/** 布尔字段控件：iOS 风格开关按钮（role="switch"），点击立即提交。 */

import type { BooleanSpec, CommitResult, LoomDoc } from '../../types';
import { useT } from '../../i18n';
import { useCommitFeedback } from './shared';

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

  const toggle = () => {
    if (disabled) return;
    const result = onCommit(!value);
    feedback.apply(result);
  };

  return (
    <div className={`loom-boolean ${compact ? 'is-compact' : ''}`}>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={ariaLabel}
        title={value ? t('当前为开启，点击关闭') : t('当前为关闭，点击开启')}
        className={`loom-switch ${value ? 'is-on' : ''}`}
        data-testid={anchorId}
        disabled={disabled}
        onClick={toggle}
      >
        <span className="loom-switch-thumb" aria-hidden="true" />
      </button>
      <span className="loom-switch-label">{value ? t('开启') : t('关闭')}</span>
      {feedback.error && <div className="field-error">{feedback.error}</div>}
    </div>
  );
}
