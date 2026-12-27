/**
 * 标量值控件与「标量默认值列表」编辑器。
 *
 * 数组字段的默认值列表、字典字段的默认值行都用这里的 ScalarValueControl；
 * 控件按元素 / 值的有效 ScalarSpec 渲染成数字、文本、开关、枚举下拉或路径输入。
 */

import type { ScalarSpec, ScalarValue } from '../../types';
import { choiceOptionDisplayFor, isVector3Value, scalarDefaultValue } from '../../schema';
import { toForwardSlashes } from '../../paths';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { useSettingsContext } from './SettingsContext';
import { Button, NumberField, Switch } from '../../ui';
import { ColorInput } from './ColorControl';
import { EnumChoiceInput } from './EnumValueControl';
import { choiceNamesForSpec } from './choice';

export interface ScalarValueControlProps {
  spec: ScalarSpec;
  value: ScalarValue;
  onChange(next: ScalarValue): void;
  testId?: string;
  ariaLabel: string;
  disabled?: boolean;
}

/** 按标量 spec 渲染单个标量值控件。 */
export function ScalarValueControl({ spec, value, onChange, testId, ariaLabel, disabled }: ScalarValueControlProps) {
  const ctx = useSettingsContext();
  const t = useT();

  switch (spec.type) {
    case 'integer':
    case 'decimal': {
      const numeric = typeof value === 'number' ? value : Number.NaN;
      return (
        <NumberField
          value={numeric}
          onChange={(next) => onChange(next ?? Number.NaN)}
          integer={spec.type === 'integer'}
          testId={testId}
          ariaLabel={ariaLabel}
          disabled={disabled}
        />
      );
    }
    case 'string': {
      const text = typeof value === 'string' ? value : String(value ?? '');
      const maxLength = spec.maxLength !== undefined && Number.isFinite(spec.maxLength) && spec.maxLength >= 0 ? spec.maxLength : undefined;
      if (spec.multiline) {
        return (
          <textarea
            className="input loom-settings-textarea loom-settings-value-textarea"
            data-testid={testId}
            value={text}
            onChange={(event) => onChange(event.target.value)}
            aria-label={ariaLabel}
            maxLength={maxLength}
            rows={2}
            spellCheck={false}
            disabled={disabled}
          />
        );
      }
      return (
        <input
          className="input"
          data-testid={testId}
          value={text}
          onChange={(event) => onChange(event.target.value)}
          aria-label={ariaLabel}
          maxLength={maxLength}
          spellCheck={false}
          disabled={disabled}
        />
      );
    }
    case 'boolean':
      return (
        <Switch
          checked={value === true}
          onChange={(next) => onChange(next)}
          testId={testId}
          label={ariaLabel}
          disabled={disabled}
        />
      );
    case 'enum': {
      const names = choiceNamesForSpec(spec, (target) => ctx.resolveElementNames(target));
      const displayLanguage = ctx.doc.localization?.displayLanguage;
      const labelFor = (name: string): string =>
        choiceOptionDisplayFor(spec, name, ctx.doc, displayLanguage);
      return (
        <EnumChoiceInput
          names={names}
          multiple={spec.multiple === true}
          value={value}
          onChange={(next) => onChange(next)}
          testId={testId}
          ariaLabel={ariaLabel}
          disabled={disabled}
          labelFor={labelFor}
        />
      );
    }
    case 'file': {
      const text = typeof value === 'string' ? value : '';
      return (
        <input
          className="input"
          data-testid={testId}
          value={text}
          onChange={(event) => onChange(toForwardSlashes(event.target.value))}
          aria-label={ariaLabel}
          placeholder={t('相对路径')}
          spellCheck={false}
          disabled={disabled}
        />
      );
    }
    case 'color': {
      const text = typeof value === 'string' ? value : '';
      return (
        <ColorInput
          value={text}
          onChange={onChange}
          testId={testId}
          ariaLabel={ariaLabel}
          placeholder="#rrggbb"
          fallbackColor={text}
          swatches={spec.swatches}
          disabled={disabled}
        />
      );
    }
    case 'vector3': {
      const vector = isVector3Value(value) ? value : spec.default;
      return (
        <div className="loom-vector loom-vector--settings" role="group" aria-label={ariaLabel}>
          {(['x', 'y', 'z'] as const).map((axis) => (
            <NumberField
              key={axis}
              value={vector[axis]}
              onChange={(next) => onChange({ ...vector, [axis]: next ?? Number.NaN })}
              testId={testId ? `${testId}-${axis}` : undefined}
              ariaLabel={`${ariaLabel} ${axis.toUpperCase()}`}
              disabled={disabled}
            />
          ))}
        </div>
      );
    }
    default:
      return null;
  }
}

export interface ScalarListEditorProps {
  spec: ScalarSpec;
  values: ScalarValue[];
  onChange(next: ScalarValue[]): void;
  /** data-testid 前缀，例如 array-default。 */
  testIdBase: string;
  addLabel?: string;
  emptyHint?: string;
}

/** 标量值列表编辑器：每行一个值控件，可上下移动、删除、在底部追加。 */
export function ScalarListEditor({
  spec,
  values,
  onChange,
  testIdBase,
  addLabel = '添加一项',
  emptyHint = '还没有默认值。',
}: ScalarListEditorProps) {
  const ctx = useSettingsContext();
  const t = useT();
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= values.length) return;
    const next = [...values];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChange(next);
  };
  const remove = (index: number) => {
    onChange(values.filter((_, itemIndex) => itemIndex !== index));
  };

  return (
    <div className="loom-settings-value-editor">
      <div className="loom-settings-value-list">
        {values.length === 0 ? <div className="loom-settings-empty">{t(emptyHint)}</div> : null}
        {values.map((value, index) => (
          <div className="loom-settings-value-row" key={index} data-testid={`${testIdBase}-row`}>
            <div className="loom-settings-value-control">
              <ScalarValueControl
                spec={spec}
                value={value}
                onChange={(nextValue) => onChange(values.map((item, itemIndex) => (itemIndex === index ? nextValue : item)))}
                testId={`${testIdBase}-value`}
                ariaLabel={t('第 {index} 项默认值', { index: index + 1 })}
              />
            </div>
            <button
              type="button"
              className="loom-settings-icon-btn"
              data-testid={`${testIdBase}-move-up`}
              data-index={index}
              disabled={index === 0}
              onClick={() => move(index, -1)}
              title={t('上移')}
              aria-label={t('上移第 {index} 项', { index: index + 1 })}
            >
              <Icon name="arrowUp" size={14} />
            </button>
            <button
              type="button"
              className="loom-settings-icon-btn"
              data-testid={`${testIdBase}-move-down`}
              data-index={index}
              disabled={index === values.length - 1}
              onClick={() => move(index, 1)}
              title={t('下移')}
              aria-label={t('下移第 {index} 项', { index: index + 1 })}
            >
              <Icon name="arrowDown" size={14} />
            </button>
            <button
              type="button"
              className="loom-settings-icon-btn"
              data-testid={`${testIdBase}-remove`}
              data-index={index}
              onClick={() => remove(index)}
              title={t('删除这一项')}
              aria-label={t('删除第 {index} 项', { index: index + 1 })}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>
        ))}
      </div>
      <Button
        variant="subtle"
        className="loom-settings-mini-btn"
        data-testid={`${testIdBase}-add`}
        onClick={() => onChange([...values, scalarDefaultValue(spec, ctx.doc)])}
      >
        <Icon name="plus" size={13} />
        {t(addLabel)}
      </Button>
    </div>
  );
}
