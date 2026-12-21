/**
 * 8 种字段类型的类型配置表单。
 *
 * - 6 种标量字段直接复用 ScalarSpecForm；
 * - 数组：元素标量 spec + 数组默认值列表；
 * - 字典：键类型 / 值类型 / 按键覆盖值类型（valueByKey）/ 字典默认值列表。
 *
 * 所有编辑都只改草稿（DraftField），不触碰文档；保存时由弹窗统一组装 EnumTypeMeta 并校验。
 */

import type {
  ArraySpec,
  DictKeySpec,
  DictSpec,
  FieldDef,
  LoomDoc,
  ScalarSpec,
  ScalarType,
} from '../../types';
import {
  copyScalarSpec,
  dictValueSpec,
  normalizeScalarValue,
  scalarDefaultValue,
} from '../../schema';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { ScalarSpecForm } from './ScalarSpecForm';
import { ScalarListEditor, ScalarValueControl } from './DefaultValueEditor';
import { Segmented, SettingsField, Switch } from './inputs';
import { SCALAR_TYPE_LABELS, SCALAR_TYPE_OPTIONS } from './labels';
import { makeDefaultFieldSafe } from './ColorControl';
import {
  dictRowsToRecord,
  nextRowId,
  useSettingsContext,
  type DictDefaultRow,
  type DraftField,
} from './SettingsContext';

export interface FieldConfigFormProps {
  field: DraftField;
  locked: boolean;
  onChange(next: DraftField): void;
}

/** 由 schema.makeDefaultField 得到某标量类型的默认 spec（去掉 name / required）。 */
function makeScalarSpec(doc: LoomDoc, ownerName: string, type: ScalarType): ScalarSpec {
  const field = makeDefaultFieldSafe('__loom_scalar__', type, doc, ownerName);
  const record = { ...(field as unknown as Record<string, unknown>) };
  delete record.name;
  delete record.required;
  delete record.localized;
  return record as unknown as ScalarSpec;
}

export function FieldConfigForm({ field, locked, onChange }: FieldConfigFormProps) {
  const def = field.def;

  if (def.type === 'array') {
    return <ArrayConfig field={field} onChange={onChange} />;
  }
  if (def.type === 'dict') {
    return <DictConfig field={field} onChange={onChange} />;
  }

  const scalar = def as FieldDef & ScalarSpec;
  const handleScalarChange = (next: ScalarSpec) => {
    const nextDef = { ...next, name: def.name } as FieldDef;
    if (def.required) nextDef.required = true;
    if (def.localized === true) nextDef.localized = true;
    onChange({ ...field, def: nextDef });
  };
  return (
    <ScalarSpecForm
      spec={scalar}
      onChange={handleScalarChange}
      base=""
      defaultLabel="默认值"
      lockEnumTarget={locked}
    />
  );
}

/* ── 数组 ─────────────────────────────────────────────────── */

function ArrayConfig({ field, onChange }: { field: DraftField; onChange(next: DraftField): void }) {
  const t = useT();
  const ctx = useSettingsContext();
  const def = field.def as FieldDef & ArraySpec;
  const spec: ArraySpec = def;
  const ownerName = ctx.draftName.trim() || ctx.selfDisplayName;

  const commit = (next: ArraySpec) => {
    onChange({ ...field, def: { ...def, ...next } as FieldDef });
  };

  const handleElementType = (type: ScalarType) => {
    if (type === spec.element.type) return;
    const element = makeScalarSpec(ctx.doc, ownerName, type);
    commit({ ...spec, element, default: [] });
  };

  const handleElementSpec = (nextElement: ScalarSpec) => {
    const defaults = spec.default.map((value) => normalizeScalarValue(nextElement, value, ctx.doc));
    commit({ ...spec, element: nextElement, default: defaults });
  };

  return (
    <div className="loom-settings-subblock">
      <div className="loom-settings-grid">
        <SettingsField label={t('数组元素类型')}>
          <select
            className="input"
            data-testid="config-array-element-type"
            value={spec.element.type}
            onChange={(event) => handleElementType(event.target.value as ScalarType)}
            aria-label={t('数组元素类型')}
          >
            {SCALAR_TYPE_OPTIONS.map((type) => (
              <option key={type} value={type}>
                {t(SCALAR_TYPE_LABELS[type])}
              </option>
            ))}
          </select>
        </SettingsField>
      </div>
      <p className="loom-settings-help">{t('改变元素类型会重置元素配置与数组默认值。')}</p>

      <div className="loom-settings-subtitle">
        {t('元素配置（新项默认值：{type}）', { type: t(SCALAR_TYPE_LABELS[spec.element.type]) })}
      </div>
      <ScalarSpecForm
        spec={spec.element}
        onChange={handleElementSpec}
        base="array-element-"
        defaultLabel="新项默认值"
      />

      <div className="loom-settings-subtitle">{t('数组默认值')}</div>
      <ScalarListEditor
        spec={spec.element}
        values={spec.default}
        onChange={(values) => commit({ ...spec, default: values })}
        testIdBase="array-default"
        emptyHint="还没有默认项；新建元素时会得到这里的初始值。"
      />
    </div>
  );
}

/* ── 字典 ─────────────────────────────────────────────────── */

function DictConfig({ field, onChange }: { field: DraftField; onChange(next: DraftField): void }) {
  const t = useT();
  const ctx = useSettingsContext();
  const def = field.def as FieldDef & DictSpec;
  const spec: DictSpec = def;
  const rows: DictDefaultRow[] = field.dictRows ?? [];
  const ownerName = ctx.draftName.trim() || ctx.selfDisplayName;

  const keyIsEnum = spec.key.kind === 'enum';
  const keyElements = keyIsEnum ? ctx.resolveElements((spec.key as Extract<DictKeySpec, { kind: 'enum' }>).enumType) : {};
  const keyElementNames = Object.keys(keyElements);
  const usedKeys = new Set(rows.map((row) => row.key));
  const unusedElement = keyElementNames.find((name) => !usedKeys.has(name)) ?? null;

  const firstOtherTarget = (): string => {
    const selfNames = new Set<string>([ctx.selfDisplayName, ctx.draftName.trim()]);
    const candidate = ctx.targetOptions.find((name) => !selfNames.has(name)) ?? ctx.targetOptions[0] ?? ctx.selfDisplayName;
    return ctx.toStoredTarget(candidate);
  };

  const coerceRow = (row: DictDefaultRow, nextSpec: DictSpec): DictDefaultRow => {
    const valueSpec = dictValueSpec(nextSpec, row.key);
    return { ...row, value: normalizeScalarValue(valueSpec, row.value, ctx.doc) };
  };

  const commit = (nextSpec: DictSpec, nextRows: DictDefaultRow[]) => {
    const merged: DictSpec = { ...nextSpec, default: dictRowsToRecord(nextRows) };
    if (merged.key.kind === 'enum') {
      const elements = ctx.resolveElements(merged.key.enumType);
      const cleaned: Record<string, ScalarSpec> = {};
      for (const [name, override] of Object.entries(merged.valueByKey)) {
        if (elements[name]) cleaned[name] = override;
      }
      merged.valueByKey = cleaned;
    } else {
      merged.valueByKey = {};
    }
    onChange({ ...field, def: { ...def, ...merged } as FieldDef, dictRows: nextRows });
  };

  const setKeyKind = (kind: 'string' | 'enum') => {
    if (spec.key.kind === kind) return;
    if (kind === 'string') {
      const nextKey: DictKeySpec = { kind: 'string' };
      const nextSpec: DictSpec = { ...spec, key: nextKey, valueByKey: {} };
      const nextRows = rows.map((row) => coerceRow(row, nextSpec));
      commit(nextSpec, nextRows);
      return;
    }
    const target = firstOtherTarget();
    const nextKey: DictKeySpec = { kind: 'enum', enumType: target, autoExtend: true, allowCycle: true, direction: 'out' };
    const nextSpec: DictSpec = { ...spec, key: nextKey, valueByKey: {} };
    const elements = ctx.resolveElements(target);
    const nextRows = rows.filter((row) => row.key !== '' && Boolean(elements[row.key])).map((row) => coerceRow(row, nextSpec));
    commit(nextSpec, nextRows);
  };

  const changeKeyTarget = (displayValue: string) => {
    if (spec.key.kind !== 'enum') return;
    const target = ctx.toStoredTarget(displayValue);
    if (target === spec.key.enumType) return;
    const elements = ctx.resolveElements(target);
    const nextKey: DictKeySpec = { ...spec.key, enumType: target };
    const nextValueByKey: Record<string, ScalarSpec> = {};
    for (const [name, override] of Object.entries(spec.valueByKey)) {
      if (elements[name]) nextValueByKey[name] = override;
    }
    const nextSpec: DictSpec = { ...spec, key: nextKey, valueByKey: nextValueByKey };
    const nextRows = rows.filter((row) => row.key !== '' && Boolean(elements[row.key])).map((row) => coerceRow(row, nextSpec));
    commit(nextSpec, nextRows);
  };

  const updateEnumKey = (patch: Partial<Extract<DictKeySpec, { kind: 'enum' }>>) => {
    if (spec.key.kind !== 'enum') return;
    const nextKey: DictKeySpec = { ...spec.key, ...patch };
    commit({ ...spec, key: nextKey }, rows);
  };

  const changeValueType = (type: ScalarType) => {
    if (spec.value.type === type) return;
    const nextValue = makeScalarSpec(ctx.doc, ownerName, type);
    const nextSpec: DictSpec = { ...spec, value: nextValue };
    const nextRows = rows.map((row) => (spec.key.kind === 'enum' && spec.valueByKey[row.key] ? row : coerceRow(row, nextSpec)));
    commit(nextSpec, nextRows);
  };

  const handleValueSpecChange = (nextValue: ScalarSpec) => {
    const nextSpec: DictSpec = { ...spec, value: nextValue };
    const nextRows = rows.map((row) => (spec.key.kind === 'enum' && spec.valueByKey[row.key] ? row : coerceRow(row, nextSpec)));
    commit(nextSpec, nextRows);
  };

  const setOverride = (name: string, enabled: boolean) => {
    const nextValueByKey = { ...spec.valueByKey };
    if (enabled) nextValueByKey[name] = copyScalarSpec(spec.value);
    else delete nextValueByKey[name];
    const nextSpec: DictSpec = { ...spec, valueByKey: nextValueByKey };
    const nextRows = rows.map((row) => (row.key === name ? coerceRow(row, nextSpec) : row));
    commit(nextSpec, nextRows);
  };

  const changeOverrideType = (name: string, type: ScalarType) => {
    const current = spec.valueByKey[name];
    if (!current || current.type === type) return;
    const nextOverride = makeScalarSpec(ctx.doc, ownerName, type);
    const nextValueByKey = { ...spec.valueByKey, [name]: nextOverride };
    const nextSpec: DictSpec = { ...spec, valueByKey: nextValueByKey };
    const nextRows = rows.map((row) =>
      row.key === name ? { ...row, value: scalarDefaultValue(nextOverride, ctx.doc) } : row,
    );
    commit(nextSpec, nextRows);
  };

  const changeOverrideSpec = (name: string, nextOverride: ScalarSpec) => {
    const nextValueByKey = { ...spec.valueByKey, [name]: nextOverride };
    const nextSpec: DictSpec = { ...spec, valueByKey: nextValueByKey };
    const nextRows = rows.map((row) => (row.key === name ? coerceRow(row, nextSpec) : row));
    commit(nextSpec, nextRows);
  };

  const updateRowKey = (id: string, nextKey: string) => {
    const current = rows.find((row) => row.id === id);
    if (!current) return;
    const oldSpec = dictValueSpec(spec, current.key);
    const nextValueSpec = dictValueSpec(spec, nextKey);
    const nextValue =
      oldSpec.type !== nextValueSpec.type
        ? scalarDefaultValue(nextValueSpec, ctx.doc)
        : normalizeScalarValue(nextValueSpec, current.value, ctx.doc);
    const nextRows = rows.map((row) => (row.id === id ? { ...row, key: nextKey, value: nextValue } : row));
    commit(spec, nextRows);
  };

  const updateRowValue = (id: string, value: DictDefaultRow['value']) => {
    const nextRows = rows.map((row) => (row.id === id ? { ...row, value } : row));
    commit(spec, nextRows);
  };

  const addRow = () => {
    if (spec.key.kind === 'enum') {
      if (!unusedElement) return;
      const valueSpec = dictValueSpec(spec, unusedElement);
      commit(spec, [...rows, { id: nextRowId(), key: unusedElement, value: scalarDefaultValue(valueSpec, ctx.doc) }]);
      return;
    }
    const used = new Set(rows.map((row) => row.key));
    let index = 1;
    let nextKey = t('键 {index}', { index });
    while (used.has(nextKey)) {
      index += 1;
      nextKey = t('键 {index}', { index });
    }
    commit(spec, [...rows, { id: nextRowId(), key: nextKey, value: scalarDefaultValue(spec.value, ctx.doc) }]);
  };

  const removeRow = (id: string) => {
    commit(spec, rows.filter((row) => row.id !== id));
  };

  const keyTargetDisplay = keyIsEnum
    ? ctx.toDisplayTarget((spec.key as Extract<DictKeySpec, { kind: 'enum' }>).enumType)
    : '';
  const keyTargetOptions =
    keyTargetDisplay && !ctx.targetOptions.includes(keyTargetDisplay)
      ? [keyTargetDisplay, ...ctx.targetOptions]
      : ctx.targetOptions;

  return (
    <div className="loom-settings-subblock">
      <div className="loom-settings-grid">
        <SettingsField label={t('字典键类型')}>
          <Segmented<'string' | 'enum'>
            value={spec.key.kind}
            onChange={(kind) => setKeyKind(kind)}
            ariaLabel={t('字典键类型')}
            testId="config-dict-key-kind"
            options={[
              { value: 'string', label: t('字符串'), testId: 'config-dict-key-string' },
              { value: 'enum', label: t('枚举'), testId: 'config-dict-key-enum' },
            ]}
          />
        </SettingsField>
        <SettingsField label={t('字典值类型')}>
          <select
            className="input"
            data-testid="config-dict-value-type"
            value={spec.value.type}
            onChange={(event) => changeValueType(event.target.value as ScalarType)}
            aria-label={t('字典值类型')}
          >
            {SCALAR_TYPE_OPTIONS.map((type) => (
              <option key={type} value={type}>
                {t(SCALAR_TYPE_LABELS[type])}
              </option>
            ))}
          </select>
        </SettingsField>
      </div>

      {keyIsEnum ? (
        <>
          <div className="loom-settings-grid">
            <SettingsField label={t('键目标枚举类型')}>
              <select
                className="input"
                data-testid="config-dict-key-enum-target"
                value={keyTargetDisplay}
                onChange={(event) => changeKeyTarget(event.target.value)}
                aria-label={t('字典键目标枚举类型')}
              >
                {keyTargetDisplay === '' ? <option value="">{t('（请选择）')}</option> : null}
                {keyTargetOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </SettingsField>
          </div>
          <div className="loom-settings-inline-row">
            <Switch
              checked={(spec.key as Extract<DictKeySpec, { kind: 'enum' }>).autoExtend}
              onChange={(autoExtend) => updateEnumKey({ autoExtend })}
              testId="config-dict-key-auto-extend"
              label={t('字典键自动扩展')}
            />
            <span className="loom-settings-hint">{t('输入未知键时自动创建目标元素')}</span>
          </div>
          <div className="loom-settings-inline-row">
            <Switch
              checked={(spec.key as Extract<DictKeySpec, { kind: 'enum' }>).allowCycle}
              onChange={(allowCycle) => updateEnumKey({ allowCycle })}
              testId="config-dict-key-allow-cycle"
              label={t('字典键允许成环')}
            />
            <span className="loom-settings-hint">{t('允许通过字典键形成逻辑引用环')}</span>
          </div>
        </>
      ) : null}

      <div className="loom-settings-subtitle">
        {t('值类型配置（{type}）', { type: t(SCALAR_TYPE_LABELS[spec.value.type]) })}
      </div>
      <ScalarSpecForm
        spec={spec.value}
        onChange={handleValueSpecChange}
        base="dict-value-"
        defaultLabel="新项默认值"
      />

      {keyIsEnum ? (
        <>
          <div className="loom-settings-subtitle">{t('按元素覆盖值类型')}</div>
          {keyElementNames.length === 0 ? (
            <div className="loom-settings-empty">{t('目标枚举还没有元素；添加元素后可以为每个元素单独选择值类型。')}</div>
          ) : (
            <div className="loom-settings-override-list">
              {keyElementNames.map((name, index) => {
                const override = spec.valueByKey[name];
                return (
                  <div className="loom-settings-override" key={name} data-testid="dict-override-row" data-key={name}>
                    <div className="loom-settings-override-head">
                      <label className="loom-settings-check">
                        <input
                          type="checkbox"
                          data-testid="dict-override-toggle"
                          data-key={name}
                          checked={Boolean(override)}
                          onChange={(event) => setOverride(name, event.target.checked)}
                        />
                        <span>{name}</span>
                      </label>
                      {override ? (
                        <select
                          className="input loom-settings-override-type"
                          data-testid="dict-override-type"
                          data-key={name}
                          value={override.type}
                          onChange={(event) => changeOverrideType(name, event.target.value as ScalarType)}
                          aria-label={t('{name} 的覆盖值类型', { name })}
                        >
                          {SCALAR_TYPE_OPTIONS.map((type) => (
                            <option key={type} value={type}>
                              {t(SCALAR_TYPE_LABELS[type])}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="loom-settings-hint">{t('使用默认值类型')}</span>
                      )}
                    </div>
                    {override ? (
                      <div className="loom-settings-override-config">
                        <ScalarSpecForm
                          spec={override}
                          onChange={(next) => changeOverrideSpec(name, next)}
                          base={`dict-override-${index}-`}
                          defaultLabel="新项默认值"
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : null}

      <div className="loom-settings-subtitle">{t('字典默认值')}</div>
      <div className="loom-settings-value-list">
        {rows.length === 0 ? <div className="loom-settings-empty">{t('还没有默认键值对。')}</div> : null}
        {rows.map((row, index) => {
          const valueSpec = dictValueSpec(spec, row.key);
          return (
            <div className="loom-settings-value-row loom-settings-dict-row" key={row.id} data-testid="dict-default-row" data-key={row.key}>
              {keyIsEnum ? (
                <select
                  className="input loom-settings-dict-key"
                  data-testid="dict-default-key"
                  data-row-index={index}
                  value={row.key}
                  onChange={(event) => updateRowKey(row.id, event.target.value)}
                  aria-label={t('第 {index} 个默认键', { index: index + 1 })}
                >
                  {row.key === '' ? (
                    <option value="" disabled>
                      {t('（选择元素）')}
                    </option>
                  ) : null}
                  {row.key !== '' && !keyElementNames.includes(row.key) ? (
                    <option value={row.key}>{row.key}{t('（无效）')}</option>
                  ) : null}
                  {keyElementNames.map((name) => (
                    <option
                      key={name}
                      value={name}
                      disabled={name !== row.key && rows.some((other) => other.id !== row.id && other.key === name)}
                    >
                      {name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="input loom-settings-dict-key"
                  data-testid="dict-default-key"
                  data-row-index={index}
                  value={row.key}
                  onChange={(event) => updateRowKey(row.id, event.target.value)}
                  aria-label={t('第 {index} 个默认键', { index: index + 1 })}
                  placeholder={t('键')}
                  spellCheck={false}
                />
              )}
              <div className="loom-settings-value-control">
                <ScalarValueControl
                  spec={valueSpec}
                  value={row.value}
                  onChange={(next) => updateRowValue(row.id, next)}
                  testId="dict-default-value"
                  ariaLabel={t('键 {key} 的默认值', { key: row.key || index + 1 })}
                />
              </div>
              <button
                type="button"
                className="loom-settings-icon-btn"
                data-testid="dict-default-remove"
                onClick={() => removeRow(row.id)}
                title={t('删除这个默认键值对')}
                aria-label={t('删除第 {index} 个默认键值对', { index: index + 1 })}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="btn btn-subtle loom-settings-mini-btn"
        data-testid="dict-default-add"
        onClick={addRow}
        disabled={keyIsEnum && (keyElementNames.length === 0 || !unusedElement)}
      >
        <Icon name="plus" size={13} />
        {t('添加一项')}
      </button>
      {keyIsEnum && keyElementNames.length > 0 && !unusedElement ? (
        <span className="loom-settings-hint">{t('目标枚举的全部元素都已有默认项。')}</span>
      ) : null}
    </div>
  );
}
