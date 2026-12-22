/**
 * 字符串字段控件：短文本单行输入 / 长文本 textarea。
 * 失焦或 Enter（长文本为 Ctrl/Cmd+Enter 或失焦）提交；maxLength 仍在输入时截断，
 * 但不再额外渲染字数计数（标题行已足够紧凑，长度限制由 maxLength 属性与字段设置表达）。
 */

import { useEffect, useState } from 'react';
import type { CommitResult, LoomDoc, StringSpec } from '../../types';
import { useT } from '../../i18n';
import { useCommitFeedback } from './shared';

export interface StringFieldProps {
  doc: LoomDoc;
  spec: StringSpec;
  value: string;
  anchorId: string;
  ariaLabel: string;
  compact?: boolean;
  disabled?: boolean;
  onCommit(next: string): CommitResult;
}

export function StringField({
  spec,
  value,
  anchorId,
  ariaLabel,
  compact = false,
  disabled = false,
  onCommit,
}: StringFieldProps) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const feedback = useCommitFeedback();

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const maxLength = spec.maxLength !== undefined && spec.maxLength >= 0 ? spec.maxLength : undefined;

  const revert = () => {
    setDraft(value);
  };

  const commit = (candidate: string = draft): boolean => {
    let next = candidate;
    if (maxLength !== undefined && next.length > maxLength) next = next.slice(0, maxLength);
    if (next === value) {
      setDraft(value);
      feedback.clearError();
      return true;
    }
    const result = onCommit(next);
    if (!feedback.apply(result)) {
      revert();
      return false;
    }
    setDraft(next);
    return true;
  };

  const handleChange = (next: string) => {
    const limited = maxLength !== undefined && next.length > maxLength ? next.slice(0, maxLength) : next;
    setDraft(limited);
    if (feedback.error) feedback.clearError();
  };

  if (spec.multiline) {
    return (
      <div className={`loom-string ${compact ? 'is-compact' : ''}`}>
        <textarea
          className="input textarea loom-textarea"
          rows={4}
          value={draft}
          maxLength={maxLength}
          disabled={disabled}
          spellCheck={false}
          data-testid={anchorId}
          aria-label={ariaLabel}
          aria-invalid={feedback.error ? true : undefined}
          placeholder={t('输入文本…')}
          onChange={(event) => handleChange(event.target.value)}
          onBlur={() => commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              commit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              revert();
              feedback.clearError();
            }
          }}
        />
        {feedback.error && (
          <div className="field-error" role="alert">
            {feedback.error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`loom-string ${compact ? 'is-compact' : ''}`}>
      <input
        className="input"
        type="text"
        value={draft}
        maxLength={maxLength}
        disabled={disabled}
        spellCheck={false}
        data-testid={anchorId}
        aria-label={ariaLabel}
        aria-invalid={feedback.error ? true : undefined}
        placeholder={t('输入文本…')}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={() => commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            revert();
            feedback.clearError();
          }
        }}
      />
      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}
