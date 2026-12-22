/**
 * 三维向量字段控件：X / Y / Z 三个数字输入并排（与标题同一行）。
 *
 * - 三个坐标共用 `spec.min / spec.max` 取值范围（可缺省 = 不限制）；
 * - 失焦 / Enter 提交单轴修改：组装成新的 `{x, y, z}` 对象，交给 `onCommit`；
 * - 草稿文本无损（`String(有限数)`，`-0` 归 `0`），不做小数位四舍五入；
 * - 空值、非数字、越界值回退到已提交值并显示行内校验错误（role="alert"）；
 * - ↑ / ↓ 按 `spec.step` 步进（可小数），候选始终有限且不越过 min / max；
 *   即使候选恰好等于已提交值，也会同步草稿并清错（避免失焦提交旧草稿）；
 * - Esc 撤销当前草稿；
 * - 数组 / 字典 / 表格复用本控件（compact）或同一套三轴布局。
 *
 * 纯逻辑（解析、提交规划、步进规划、草稿格式化）集中在 `./vector3-input`，
 * 由 `tests/vector3-field.mjs` 直接执行做行为回归。
 */

import { useEffect, useState } from 'react';
import type { CommitResult, LoomDoc, Vector3Spec, Vector3Value } from '../../types';
import { isVector3Value } from '../../schema';
import { useT } from '../../i18n';
import { useCommitFeedback } from './shared';
import {
  VECTOR3_AXES,
  draftsFromVector3,
  formatVectorAxisValue,
  planVectorAxisCommit,
  planVectorAxisNudge,
  type Vector3Axis,
  type Vector3Drafts,
  type VectorAxisParseError,
} from './vector3-input';

export type { Vector3Axis } from './vector3-input';

export interface Vector3FieldProps {
  doc: LoomDoc;
  spec: Vector3Spec;
  value: Vector3Value;
  anchorId: string;
  ariaLabel: string;
  compact?: boolean;
  /** true = 检查器里与字段标题同一行（三个输入均分控件列）。 */
  inline?: boolean;
  disabled?: boolean;
  onCommit(next: Vector3Value): CommitResult;
}

export function Vector3Field({
  spec,
  value,
  anchorId,
  ariaLabel,
  compact = false,
  inline = false,
  disabled = false,
  onCommit,
}: Vector3FieldProps) {
  const t = useT();
  const feedback = useCommitFeedback();
  const current: Vector3Value = isVector3Value(value) ? value : spec.default;
  const [drafts, setDrafts] = useState<Vector3Drafts>(() => draftsFromVector3(current));
  const bounds = { min: spec.min, max: spec.max };

  useEffect(() => {
    setDrafts(draftsFromVector3(current));
    // 只在外部值（撤销 / 重置 / 其它控件）变化时同步三个草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.x, current.y, current.z]);

  const setDraftAxis = (axis: Vector3Axis, next: string) => {
    setDrafts((previous) => ({ ...previous, [axis]: next }));
  };

  const revertAxis = (axis: Vector3Axis) => {
    setDraftAxis(axis, formatVectorAxisValue(current[axis]));
  };

  const failAxis = (error: VectorAxisParseError) => {
    if (error === 'below-min') {
      feedback.fail(t('不能小于 {min}', { min: spec.min ?? '' }));
    } else if (error === 'above-max') {
      feedback.fail(t('不能大于 {max}', { max: spec.max ?? '' }));
    } else {
      feedback.fail(t('请输入有效数字'));
    }
  };

  const commitAxis = (axis: Vector3Axis, raw: string = drafts[axis]): boolean => {
    if (disabled) return false;
    const plan = planVectorAxisCommit(raw, current[axis], bounds);
    if (plan.kind === 'invalid') {
      failAxis(plan.error);
      setDraftAxis(axis, plan.draft);
      return false;
    }
    if (plan.kind === 'same') {
      feedback.clearError();
      setDraftAxis(axis, plan.draft);
      return true;
    }
    const result = onCommit({ ...current, [axis]: plan.value });
    if (!feedback.apply(result)) {
      revertAxis(axis);
      return false;
    }
    setDraftAxis(axis, plan.draft);
    return true;
  };

  const nudgeAxis = (axis: Vector3Axis, direction: 1 | -1) => {
    if (disabled) return;
    const plan = planVectorAxisNudge({
      rawDraft: drafts[axis],
      committed: current[axis],
      direction,
      step: spec.step,
      min: spec.min,
      max: spec.max,
    });
    if (plan.kind === 'invalid') {
      failAxis(plan.error);
      setDraftAxis(axis, plan.draft);
      return;
    }
    if (plan.kind === 'unchanged') {
      // 候选等于已提交值：还要把草稿同步成候选并清错，之后失焦不会提交旧草稿。
      feedback.clearError();
      setDraftAxis(axis, plan.draft);
      return;
    }
    const result = onCommit({ ...current, [axis]: plan.candidate });
    if (feedback.apply(result)) {
      setDraftAxis(axis, plan.draft);
    } else {
      revertAxis(axis);
    }
  };

  return (
    <div
      className={`loom-vector-field ${inline ? 'is-inline' : ''} ${compact ? 'is-compact' : ''}`}
    >
      <div
        className={`loom-vector ${inline ? 'is-inline' : ''} ${compact ? 'is-compact' : ''}`}
        role="group"
        aria-label={ariaLabel}
      >
        {VECTOR3_AXES.map((axis) => {
          const axisUpper = axis.toUpperCase();
          const aria = t('{label} {axis} 坐标', { label: ariaLabel, axis: axisUpper });
          return (
            <label className="loom-vector-axis" key={axis}>
              <span className="loom-vector-axis-label" aria-hidden="true">
                {axisUpper}
              </span>
              <input
                className="input loom-vector-input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={drafts[axis]}
                disabled={disabled}
                data-testid={`${anchorId}-${axis}`}
                aria-label={aria}
                aria-invalid={feedback.error ? true : undefined}
                onChange={(event) => {
                  const raw = event.target.value;
                  setDraftAxis(axis, raw);
                  if (feedback.error) feedback.clearError();
                }}
                onBlur={() => commitAxis(axis)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitAxis(axis);
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setDrafts(draftsFromVector3(current));
                    feedback.clearError();
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    nudgeAxis(axis, 1);
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    nudgeAxis(axis, -1);
                  }
                }}
              />
            </label>
          );
        })}
      </div>
      {feedback.error && (
        <div className="field-error" role="alert">
          {feedback.error}
        </div>
      )}
    </div>
  );
}
