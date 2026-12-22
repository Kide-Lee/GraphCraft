/**
 * 8 种字段类型的类型配置表单。
 *
 * - 标量字段直接复用 ScalarSpecForm（选择字段走 ChoiceConfigFields）；
 * - 数组：元素标量 spec + 数组默认值列表；
 * - 字典：键类型（字符串 / 选择，选择键恒单选且支持引用资源与自定义选项）/
 *   值类型 / 按键覆盖值类型（valueByKey）/ 字典默认值列表。
 *
 * 所有编辑都只改草稿（DraftField），不触碰文档；保存时由面板统一组装 EnumTypeMeta
 * 并校验。选项改名 / 删除通过回调把路径交给面板记录改名映射；这里只同步草稿里
 * 的默认值（字典默认行、数组默认项），不修改已有元素数据。
 */

import type {
  ArraySpec,
  DictKeySpec,
  DictSpec,
  FieldDef,
  LoomDoc,
  ScalarSpec,
  ScalarType,
  ScalarValue,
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
import { Button, Segmented, SettingsField } from '../../ui';
import { SCALAR_TYPE_LABELS, SCALAR_TYPE_OPTIONS } from './labels';
import { makeDefaultFieldSafe } from './ColorControl';
import { ChoiceConfigFields } from './ChoiceConfigFields';
import {
  adaptChoiceDefaultValue,
  choiceNamesForKey,
  detectOptionRename,
  usageFieldNamesFor,
  type ChoiceConfigData,
} from './choice';
import {
  dictRowsToRecord,
  nextRowId,
  useSettingsContext,
  type DictDefaultRow,
  type DraftField,
} from './SettingsContext';

export interface FieldConfigFormProps {
  field: DraftField;
  /** 字段本身是否为内置必需 / 锁定字段（名称与类型已在外层锁定；配置仍可编辑）。 */
  locked: boolean;
  onChange(next: DraftField): void;
  /** 顶层 enum 字段是否为资源分类字段：锁定为自定义选项 + 单选。 */
  categoryLocked?: boolean;
  /** 内联选项改名通知（path 为字段内槽位路径）。 */
  onOptionRename?(path: string[], from: string, to: string): void;
  /** 内联选项删除通知（用于清理该槽位的改名映射）。 */
  onOptionRemoved?(path: string[], option: string): void;
  /**
   * 某个配置槽位被重置 / 替换（数组元素类型、字典值类型、字典键类型 / 来源 / 目标、
   * 取消或重新启用覆盖值、覆盖值类型）时通知面板：清除该路径前缀下的改名提示，
   * 防止旧的「选项 A→C」映射在槽位重置后重新生效造成错误迁移。
   */
  onOptionSlotReset?(path: string[]): void;
  /** 某个配置槽位的校验错误上抛（path 与改名路径约定一致），供面板保存前阻断。 */
  onChoiceError?(path: string[], error: string | null): void;
}

type EnumKeySpec = Extract<DictKeySpec, { kind: 'enum' }>;

/** 由 schema.makeDefaultField 得到某标量类型的默认 spec（去掉 name / required）。 */
function makeScalarSpec(doc: LoomDoc, ownerName: string, type: ScalarType): ScalarSpec {
  const field = makeDefaultFieldSafe('__loom_scalar__', type, doc, ownerName);
  const record = { ...(field as unknown as Record<string, unknown>) };
  delete record.name;
  delete record.required;
  delete record.localized;
  return record as unknown as ScalarSpec;
}

export function FieldConfigForm({
  field,
  locked,
  onChange,
  categoryLocked = false,
  onOptionRename,
  onOptionRemoved,
  onOptionSlotReset,
  onChoiceError,
}: FieldConfigFormProps) {
  void locked;
  const t = useT();
  const def = field.def;

  if (def.type === 'array') {
    return (
      <ArrayConfig
        field={field}
        onChange={onChange}
        onOptionRename={onOptionRename}
        onOptionRemoved={onOptionRemoved}
        onOptionSlotReset={onOptionSlotReset}
        onChoiceError={onChoiceError}
      />
    );
  }
  if (def.type === 'dict') {
    return (
      <DictConfig
        field={field}
        onChange={onChange}
        onOptionRename={onOptionRename}
        onOptionRemoved={onOptionRemoved}
        onOptionSlotReset={onOptionSlotReset}
        onChoiceError={onChoiceError}
      />
    );
  }

  const scalar = def as FieldDef & ScalarSpec;
  const fieldLabel = def.name.trim() || t('未命名');
  const usageNames = usageFieldNamesFor(field);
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
      categoryLocked={categoryLocked}
      lockTarget={locked && !categoryLocked}
      fieldName={fieldLabel}
      choicePath={[]}
      usageFieldNames={usageNames}
      onOptionRename={onOptionRename ? (from, to) => onOptionRename([], from, to) : undefined}
      onOptionRemoved={onOptionRemoved ? (option) => onOptionRemoved([], option) : undefined}
      onValidationError={onChoiceError ? (error) => onChoiceError([], error) : undefined}
    />
  );
}

/* ── 数组 ─────────────────────────────────────────────────── */

function ArrayConfig({
  field,
  onChange,
  onOptionRename,
  onOptionRemoved,
  onOptionSlotReset,
  onChoiceError,
}: {
  field: DraftField;
  onChange(next: DraftField): void;
  onOptionRename?(path: string[], from: string, to: string): void;
  onOptionRemoved?(path: string[], option: string): void;
  onOptionSlotReset?(path: string[]): void;
  onChoiceError?(path: string[], error: string | null): void;
}) {
  const t = useT();
  const ctx = useSettingsContext();
  const def = field.def as FieldDef & ArraySpec;
  const spec: ArraySpec = def;
  const ownerName = ctx.draftName.trim() || ctx.selfDisplayName;
  const fieldLabel = def.name.trim() || t('未命名');
  const usageNames = usageFieldNamesFor(field);

  const commit = (next: ArraySpec) => {
    onChange({ ...field, def: { ...def, ...next } as FieldDef });
  };

  const handleElementType = (type: ScalarType) => {
    if (type === spec.element.type) return;
    onOptionSlotReset?.(['element']);
    const element = makeScalarSpec(ctx.doc, ownerName, type);
    commit({ ...spec, element, default: [] });
  };

  const handleElementSpec = (nextElement: ScalarSpec) => {
    // 选项改名 / 单选多选切换 / 来源变化时，数组默认项跟着变成新配置下的合法值。
    const defaults = spec.default.map((value) =>
      adaptChoiceDefaultValue(spec.element, nextElement, value, ctx.doc),
    );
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
        fieldName={fieldLabel}
        choicePath={['element']}
        usageFieldNames={usageNames}
        onOptionRename={onOptionRename ? (from, to) => onOptionRename(['element'], from, to) : undefined}
        onOptionRemoved={onOptionRemoved ? (option) => onOptionRemoved(['element'], option) : undefined}
        onValidationError={onChoiceError ? (error) => onChoiceError(['element'], error) : undefined}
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

function DictConfig({
  field,
  onChange,
  onOptionRename,
  onOptionRemoved,
  onOptionSlotReset,
  onChoiceError,
}: {
  field: DraftField;
  onChange(next: DraftField): void;
  onOptionRename?(path: string[], from: string, to: string): void;
  onOptionRemoved?(path: string[], option: string): void;
  onOptionSlotReset?(path: string[]): void;
  onChoiceError?(path: string[], error: string | null): void;
}) {
  const t = useT();
  const ctx = useSettingsContext();
  const def = field.def as FieldDef & DictSpec;
  const spec: DictSpec = def;
  const rows: DictDefaultRow[] = field.dictRows ?? [];
  const ownerName = ctx.draftName.trim() || ctx.selfDisplayName;
  const fieldLabel = def.name.trim() || t('未命名');
  const usageNames = usageFieldNamesFor(field);

  const keyIsEnum = spec.key.kind === 'enum';
  const keyIsInline =
    keyIsEnum && (spec.key as EnumKeySpec).source === 'inline';
  const keyNamesOf = (key: DictKeySpec): string[] =>
    choiceNamesForKey(key, (target) => ctx.resolveElementNames(target));
  const keyElementNames = keyIsEnum ? keyNamesOf(spec.key) : [];
  const usedKeys = new Set(rows.map((row) => row.key));
  const unusedElement = keyElementNames.find((name) => !usedKeys.has(name)) ?? null;

  const firstOtherTarget = (): string => {
    const selfNames = new Set<string>([ctx.selfDisplayName, ctx.draftName.trim()]);
    const candidate =
      ctx.targetOptions.find((name) => !selfNames.has(name)) ?? ctx.targetOptions[0] ?? ctx.selfDisplayName;
    return ctx.toStoredTarget(candidate);
  };

  const coerceRow = (row: DictDefaultRow, nextSpec: DictSpec): DictDefaultRow => {
    const valueSpec = dictValueSpec(nextSpec, row.key);
    return { ...row, value: normalizeScalarValue(valueSpec, row.value, ctx.doc) };
  };

  const commit = (nextSpec: DictSpec, nextRows: DictDefaultRow[]) => {
    const merged: DictSpec = { ...nextSpec, default: dictRowsToRecord(nextRows) };
    if (merged.key.kind === 'enum') {
      const names = keyNamesOf(merged.key);
      const cleaned: Record<string, ScalarSpec> = {};
      for (const [name, override] of Object.entries(merged.valueByKey)) {
        if (names.includes(name)) cleaned[name] = override;
      }
      merged.valueByKey = cleaned;
    } else {
      merged.valueByKey = {};
    }
    onChange({ ...field, def: { ...def, ...merged } as FieldDef, dictRows: nextRows });
  };

  const setKeyKind = (kind: 'string' | 'enum') => {
    if (spec.key.kind === kind) return;
    // 键 kind 改变会重建键槽位并清空覆盖值：这些槽位的旧改名提示全部作废。
    onOptionSlotReset?.(['key']);
    onOptionSlotReset?.(['valueByKey']);
    if (kind === 'string') {
      const nextKey: DictKeySpec = { kind: 'string' };
      const nextSpec: DictSpec = { ...spec, key: nextKey, valueByKey: {} };
      const oldOverrideKeys = new Set(Object.keys(spec.valueByKey));
      const nextRows = rows.map((row) =>
        oldOverrideKeys.has(row.key)
          ? { ...row, value: scalarDefaultValue(dictValueSpec(nextSpec, row.key), ctx.doc) }
          : coerceRow(row, nextSpec),
      );
      commit(nextSpec, nextRows);
      return;
    }
    const target = firstOtherTarget();
    const nextKey: EnumKeySpec = {
      kind: 'enum',
      source: 'reference',
      enumType: target,
      options: [],
      autoExtend: true,
      allowCycle: true,
      direction: 'out',
    };
    const nextSpec: DictSpec = { ...spec, key: nextKey, valueByKey: {} };
    const names = keyNamesOf(nextKey);
    const nextRows = rows
      .filter((row) => row.key !== '' && names.includes(row.key))
      .map((row) => coerceRow(row, nextSpec));
    commit(nextSpec, nextRows);
  };

  /** 字典键配置变化（来源 / 目标 / 选项 / 引用开关）：迁移草稿里的默认键值与覆盖类型。 */
  const applyKeyConfig = (nextKey: EnumKeySpec, previousKey: EnumKeySpec) => {
    const names = keyNamesOf(nextKey);
    const nameSet = new Set(names);
    const rename =
      previousKey.source === 'inline' && nextKey.source === 'inline'
        ? detectOptionRename(previousKey.options, nextKey.options)
        : null;
    const nextValueByKey: Record<string, ScalarSpec> = {};
    for (const [name, override] of Object.entries(spec.valueByKey)) {
      const mapped = rename && name === rename.from ? rename.to : name;
      if (nameSet.has(mapped)) nextValueByKey[mapped] = override;
    }
    const nextSpec: DictSpec = { ...spec, key: nextKey, valueByKey: nextValueByKey };
    // 键来源 / 目标切换会重置键槽位；被移除的覆盖值槽位也一并清理改名提示。
    const keySlotRestarted =
      previousKey.source !== nextKey.source ||
      (previousKey.source === 'reference' &&
        nextKey.source === 'reference' &&
        previousKey.enumType !== nextKey.enumType);
    if (keySlotRestarted) onOptionSlotReset?.(['key']);
    const keptOverrides = new Set(Object.keys(nextValueByKey));
    const removedOverrideKeys = new Set<string>();
    for (const name of Object.keys(spec.valueByKey)) {
      const mapped = rename && name === rename.from ? rename.to : name;
      if (keptOverrides.has(mapped)) continue;
      removedOverrideKeys.add(mapped);
      onOptionSlotReset?.(['valueByKey', name]);
      if (mapped !== name) onOptionSlotReset?.(['valueByKey', mapped]);
    }
    const seenKeys = new Set<string>();
    const nextRows: DictDefaultRow[] = [];
    for (const row of rows) {
      const mapped = rename && row.key === rename.from ? rename.to : row.key;
      if (!nameSet.has(mapped) || seenKeys.has(mapped)) continue;
      seenKeys.add(mapped);
      nextRows.push({
        ...row,
        key: mapped,
        value: removedOverrideKeys.has(mapped)
          ? scalarDefaultValue(dictValueSpec(nextSpec, mapped), ctx.doc)
          : normalizeScalarValue(dictValueSpec(nextSpec, mapped), row.value, ctx.doc),
      });
    }
    commit(nextSpec, nextRows);
  };

  const changeKeyConfig = (nextConfig: ChoiceConfigData) => {
    if (spec.key.kind !== 'enum') return;
    const nextKey: EnumKeySpec = {
      kind: 'enum',
      source: nextConfig.source === 'inline' ? 'inline' : 'reference',
      enumType: nextConfig.enumType ?? '',
      options: nextConfig.options ?? [],
      autoExtend: nextConfig.autoExtend === true,
      allowCycle: nextConfig.allowCycle === true,
      direction: nextConfig.direction === 'in' ? 'in' : 'out',
    };
    applyKeyConfig(nextKey, spec.key);
  };

  const changeValueType = (type: ScalarType) => {
    if (spec.value.type === type) return;
    // 基础字典值类型被替换：基础值槽位的旧选项改名提示作废（覆盖值槽位保持各自配置）。
    onOptionSlotReset?.(['value']);
    const nextValue = makeScalarSpec(ctx.doc, ownerName, type);
    const nextSpec: DictSpec = { ...spec, value: nextValue };
    const nextRows = rows.map((row) =>
      spec.key.kind === 'enum' && spec.valueByKey[row.key] ? row : coerceRow(row, nextSpec),
    );
    commit(nextSpec, nextRows);
  };

  const handleValueSpecChange = (nextValue: ScalarSpec) => {
    const nextSpec: DictSpec = { ...spec, value: nextValue };
    const nextRows = rows.map((row) => {
      if (spec.key.kind === 'enum' && spec.valueByKey[row.key]) return row;
      return {
        ...row,
        value: adaptChoiceDefaultValue(spec.value, nextValue, row.value, ctx.doc),
      };
    });
    commit(nextSpec, nextRows);
  };

  const setOverride = (name: string, enabled: boolean) => {
    // 取消 / 重新启用覆盖值都会替换该槽位的默认 spec，必须丢弃旧改名提示，
    // 否则「改名 A→C → 取消覆盖 → 重新启用（复制当前基础 spec）」后旧提示会重新生效。
    onOptionSlotReset?.(['valueByKey', name]);
    const nextValueByKey = { ...spec.valueByKey };
    if (enabled) nextValueByKey[name] = copyScalarSpec(spec.value);
    else delete nextValueByKey[name];
    const nextSpec: DictSpec = { ...spec, valueByKey: nextValueByKey };
    // 该键的值类型配置已重置：草稿默认值回到新配置的默认值，不保留取消前在旧覆盖
    // 槽位里做过的改名 / 修改（否则会留下 K:C 并被保存成新的字段默认值）。
    const resetDefault = scalarDefaultValue(dictValueSpec(nextSpec, name), ctx.doc);
    const nextRows = rows.map((row) => (row.key === name ? { ...row, value: resetDefault } : row));
    commit(nextSpec, nextRows);
  };

  const changeOverrideType = (name: string, type: ScalarType) => {
    const current = spec.valueByKey[name];
    if (!current || current.type === type) return;
    onOptionSlotReset?.(['valueByKey', name]);
    const nextOverride = makeScalarSpec(ctx.doc, ownerName, type);
    const nextValueByKey = { ...spec.valueByKey, [name]: nextOverride };
    const nextSpec: DictSpec = { ...spec, valueByKey: nextValueByKey };
    const nextRows = rows.map((row) =>
      row.key === name ? { ...row, value: scalarDefaultValue(nextOverride, ctx.doc) } : row,
    );
    commit(nextSpec, nextRows);
  };

  const changeOverrideSpec = (name: string, nextOverride: ScalarSpec) => {
    const oldOverride = spec.valueByKey[name];
    if (!oldOverride) return;
    const nextValueByKey = { ...spec.valueByKey, [name]: nextOverride };
    const nextSpec: DictSpec = { ...spec, valueByKey: nextValueByKey };
    const nextRows = rows.map((row) =>
      row.key === name
        ? { ...row, value: adaptChoiceDefaultValue(oldOverride, nextOverride, row.value, ctx.doc) }
        : row,
    );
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
        : adaptChoiceDefaultValue(oldSpec, nextValueSpec, current.value, ctx.doc);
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
      commit(spec, [
        ...rows,
        { id: nextRowId(), key: unusedElement, value: scalarDefaultValue(valueSpec, ctx.doc) },
      ]);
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

  const keyConfig: ChoiceConfigData = keyIsEnum
    ? {
        source: (spec.key as EnumKeySpec).source === 'inline' ? 'inline' : 'reference',
        enumType: (spec.key as EnumKeySpec).enumType,
        options: (spec.key as EnumKeySpec).options,
        autoExtend: (spec.key as EnumKeySpec).autoExtend === true,
        allowCycle: (spec.key as EnumKeySpec).allowCycle === true,
        direction: (spec.key as EnumKeySpec).direction === 'in' ? 'in' : 'out',
      }
    : {
        source: 'reference',
        enumType: '',
        options: [],
        autoExtend: true,
        allowCycle: true,
        direction: 'out',
      };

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
              { value: 'enum', label: t('选择'), testId: 'config-dict-key-enum' },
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
        <ChoiceConfigFields
          config={keyConfig}
          onChange={changeKeyConfig}
          prefix="config-dict-key-"
          mode="dictKey"
          fieldName={fieldLabel}
          choicePath={['key']}
          usageFieldNames={usageNames}
          targetTestId="config-dict-key-enum-target"
          onOptionRename={onOptionRename ? (from, to) => onOptionRename(['key'], from, to) : undefined}
          onOptionRemoved={onOptionRemoved ? (option) => onOptionRemoved(['key'], option) : undefined}
          onValidationError={onChoiceError ? (error) => onChoiceError(['key'], error) : undefined}
        />
      ) : null}

      <div className="loom-settings-subtitle">
        {t('值类型配置（{type}）', { type: t(SCALAR_TYPE_LABELS[spec.value.type]) })}
      </div>
      <ScalarSpecForm
        spec={spec.value}
        onChange={handleValueSpecChange}
        base="dict-value-"
        defaultLabel="新项默认值"
        fieldName={fieldLabel}
        choicePath={['value']}
        usageFieldNames={usageNames}
        onOptionRename={onOptionRename ? (from, to) => onOptionRename(['value'], from, to) : undefined}
        onOptionRemoved={onOptionRemoved ? (option) => onOptionRemoved(['value'], option) : undefined}
        onValidationError={onChoiceError ? (error) => onChoiceError(['value'], error) : undefined}
      />

      {keyIsEnum ? (
        <>
          <div className="loom-settings-subtitle">
            {keyIsInline ? t('按选项覆盖值类型') : t('按元素覆盖值类型')}
          </div>
          {keyElementNames.length === 0 ? (
            <div className="loom-settings-empty">
              {keyIsInline
                ? t('自定义选项还没有选项；添加选项后可以为每个选项单独选择值类型。')
                : t('目标选择类型还没有元素；添加元素后可以为每个元素单独选择值类型。')}
            </div>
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
                      ) : null}
                    </div>
                    {override ? (
                      <div className="loom-settings-override-config">
                        <ScalarSpecForm
                          spec={override}
                          onChange={(next) => changeOverrideSpec(name, next)}
                          base={`dict-override-${index}-`}
                          defaultLabel="新项默认值"
                          fieldName={fieldLabel}
                          choicePath={['valueByKey', name]}
                          usageFieldNames={usageNames}
                          onOptionRename={
                            onOptionRename
                              ? (from, to) => onOptionRename(['valueByKey', name], from, to)
                              : undefined
                          }
                          onOptionRemoved={
                            onOptionRemoved
                              ? (option) => onOptionRemoved(['valueByKey', name], option)
                              : undefined
                          }
                          onValidationError={
                            onChoiceError
                              ? (error) => onChoiceError(['valueByKey', name], error)
                              : undefined
                          }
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
            <div
              className="loom-settings-value-row loom-settings-dict-row"
              key={row.id}
              data-testid="dict-default-row"
              data-key={row.key}
            >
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
                    <option value={row.key}>
                      {row.key}
                      {t('（无效）')}
                    </option>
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
      <Button
        variant="subtle"
        className="loom-settings-mini-btn"
        data-testid="dict-default-add"
        onClick={addRow}
        disabled={keyIsEnum && (keyElementNames.length === 0 || !unusedElement)}
      >
        <Icon name="plus" size={13} />
        {t('添加一项')}
      </Button>
    </div>
  );
}
