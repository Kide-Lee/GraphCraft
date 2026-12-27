/**
 * 标量控件分发器：按 ScalarSpec.type 渲染对应的单个控件。
 * 数组元素、字典键值、顶层标量字段都复用它，`anchorId` 决定控件的 data-testid 前缀。
 */

import type {
  BooleanSpec,
  ColorSpec,
  CommitResult,
  DecimalSpec,
  ElementRef,
  EnumSpec,
  FileSpec,
  IntegerSpec,
  LoomDoc,
  ScalarSpec,
  ScalarValue,
  StringSpec,
  Vector3Spec,
  Vector3Value,
} from '../../types';
import { isVector3Value } from '../../schema';
import { IntegerField } from './IntegerField';
import { DecimalField } from './DecimalField';
import { StringField } from './StringField';
import { BooleanField } from './BooleanField';
import { EnumField } from './EnumField';
import { FilePathField } from './FilePathField';
import { ColorField } from './ColorField';
import { Vector3Field } from './Vector3Field';
import { multiChoiceValue, singleChoiceValue } from './choice';

export interface ScalarValueControlProps {
  spec: ScalarSpec;
  doc: LoomDoc;
  value: ScalarValue;
  projectDir: string;
  projectSaved: boolean;
  /** 控件 data-testid 前缀；主输入框会使用该值或 `${anchorId}-input`。 */
  anchorId: string;
  ariaLabel: string;
  /** 顶层选择字段的「查看卡片」按钮 testid。 */
  revealTestId?: string;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
  compact?: boolean;
  /** true = 控件与标题在同一行（小数控件改为滑动条与数字输入并排）。 */
  inline?: boolean;
  disabled?: boolean;
  onCommit(next: ScalarValue): CommitResult;
  onRevealElement?(ref: ElementRef): void;
}

function numberValue(spec: IntegerSpec | DecimalSpec, value: ScalarValue): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : spec.default;
}

function stringValue(spec: StringSpec | FileSpec | ColorSpec, value: ScalarValue): string {
  return typeof value === 'string' ? value : spec.default;
}

/** 选择字段的当前值：单选取字符串，多选取字符串数组（都带类型过渡兜底）。 */
function enumValue(spec: EnumSpec, value: ScalarValue): string | string[] {
  return spec.multiple ? multiChoiceValue(spec, value) : singleChoiceValue(spec, value);
}

function vectorValue(spec: Vector3Spec, value: ScalarValue): Vector3Value {
  return isVector3Value(value) ? value : spec.default;
}

export function ScalarValueControl(props: ScalarValueControlProps) {
  const { spec, value, anchorId, ariaLabel, compact, inline, disabled, onCommit, onRevealElement } =
    props;

  switch (spec.type) {
    case 'integer':
      return (
        <IntegerField
          doc={props.doc}
          spec={spec}
          value={numberValue(spec, value)}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case 'decimal':
      return (
        <DecimalField
          doc={props.doc}
          spec={spec}
          value={numberValue(spec, value)}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          inline={inline}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case 'string':
      return (
        <StringField
          doc={props.doc}
          spec={spec}
          value={stringValue(spec, value)}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case 'boolean':
      return (
        <BooleanField
          doc={props.doc}
          spec={spec}
          value={value === true}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case 'enum':
      return (
        <EnumField
          doc={props.doc}
          spec={spec}
          value={enumValue(spec, value)}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          revealTestId={props.revealTestId}
          language={props.language}
          compact={compact}
          disabled={disabled}
          onCommit={onCommit}
          onRevealElement={onRevealElement}
        />
      );
    case 'file':
      return (
        <FilePathField
          doc={props.doc}
          spec={spec}
          value={stringValue(spec, value)}
          projectDir={props.projectDir}
          projectSaved={props.projectSaved}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case 'color':
      return (
        <ColorField
          spec={spec}
          doc={props.doc}
          value={stringValue(spec, value)}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    case 'vector3':
      return (
        <Vector3Field
          doc={props.doc}
          spec={spec}
          value={vectorValue(spec, value)}
          anchorId={anchorId}
          ariaLabel={ariaLabel}
          compact={compact}
          inline={inline}
          disabled={disabled}
          onCommit={onCommit}
        />
      );
    default:
      return null;
  }
}
