/**
 * 选择字段「已有元素值」使用情况统计（仅设置面板做保护提示用，不修改文档）。
 *
 * 保护两类不可静默丢失的数据：
 * 1. 删除仍被元素值使用的内联选项；
 * 2. 把多选字段切回单选时，已有元素值里存在多个选中项。
 *
 * 计数口径与 core 对齐：按「字段槽位 × 元素」计，多语言同一元素同一选项只计一次；
 * 多选数组含该选项、字典键 / 值 / 覆盖值按各自槽位统计。core 在 updateEnumType
 * 中还有同样的拒绝校验作为双保险。
 */

import type {
  DictSpec,
  EnumSpec,
  FieldDef,
  LoomDoc,
  OptionRenameHint,
  ScalarSpec,
  ScalarValue,
} from '../../types';
import { getType, selectedEnumNames } from '../../schema';
import { normalizeChoiceOptions, sameChoicePath } from './choice';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLocalizedDef(def: FieldDef): boolean {
  return def.type === 'string' || def.localized === true;
}

/** 多语言字段逐语言拆成实例；非多语言字段只有一个实例。 */
function fieldInstances(def: FieldDef, raw: unknown): unknown[] {
  if (raw === undefined || raw === null) return [];
  if (isLocalizedDef(def) && isPlainObject(raw)) return Object.values(raw);
  return [raw];
}

/** 在当前文档里按可能的字段名（原名 / 新名）找已有字段。 */
export function findExistingField(
  doc: LoomDoc,
  typeName: string | null | undefined,
  fieldNames: readonly string[],
): FieldDef | undefined {
  if (!typeName) return undefined;
  const type = getType(doc, typeName);
  if (!type) return undefined;
  for (const name of fieldNames) {
    if (!name) continue;
    const found = type.fields.find((field) => field.name === name);
    if (found) return found;
  }
  return undefined;
}

function enumSpecSelected(spec: EnumSpec, raw: unknown, doc: LoomDoc): string[] {
  return selectedEnumNames(spec, raw, doc);
}

function slotUsesOption(
  field: FieldDef,
  path: readonly string[],
  instances: readonly unknown[],
  option: string,
  doc: LoomDoc,
): boolean {
  if (path.length === 0) {
    if (field.type !== 'enum') return false;
    return instances.some((instance) => enumSpecSelected(field, instance, doc).includes(option));
  }
  if (path.length === 1 && path[0] === 'element') {
    if (field.type !== 'array' || field.element.type !== 'enum') return false;
    const element = field.element;
    return instances.some((instance) => {
      if (!Array.isArray(instance)) return false;
      return instance.some((item) => enumSpecSelected(element, item, doc).includes(option));
    });
  }
  if (path.length === 1 && path[0] === 'key') {
    if (field.type !== 'dict' || field.key.kind !== 'enum') return false;
    return instances.some((instance) => isPlainObject(instance) && Object.keys(instance).includes(option));
  }
  if (path.length === 1 && path[0] === 'value') {
    if (field.type !== 'dict' || field.value.type !== 'enum') return false;
    const spec: DictSpec = field;
    const valueSpec = spec.value as EnumSpec;
    return instances.some((instance) => {
      if (!isPlainObject(instance)) return false;
      for (const [key, value] of Object.entries(instance)) {
        if (spec.key.kind === 'enum' && spec.valueByKey[key]) continue;
        if (enumSpecSelected(valueSpec, value, doc).includes(option)) return true;
      }
      return false;
    });
  }
  if (path.length === 2 && path[0] === 'valueByKey' && field.type === 'dict') {
    const spec: DictSpec = field;
    const override = spec.valueByKey[path[1]];
    if (!override || override.type !== 'enum') return false;
    return instances.some((instance) => {
      if (!isPlainObject(instance)) return false;
      for (const [key, value] of Object.entries(instance)) {
        if (key !== path[1]) continue;
        if (enumSpecSelected(override, value, doc).includes(option)) return true;
      }
      return false;
    });
  }
  return false;
}

/** 某个字段槽位里，选项 option 仍被多少个元素使用。 */
export function countOptionUsageInElements(args: {
  doc: LoomDoc;
  typeName: string | null | undefined;
  fieldNames: readonly string[];
  path: readonly string[];
  option: string;
}): number {
  const { doc, typeName, fieldNames, path, option } = args;
  if (!typeName) return 0;
  const field = findExistingField(doc, typeName, fieldNames);
  const type = getType(doc, typeName);
  if (!field || !type) return 0;
  let count = 0;
  for (const elementName of Object.keys(type.elements)) {
    const raw = type.elements[elementName]?.values?.[field.name];
    if (raw === undefined) continue;
    const instances = fieldInstances(field, raw);
    if (!instances.length) continue;
    if (slotUsesOption(field, path, instances, option, doc)) count += 1;
  }
  return count;
}

function slotMaxSelectionCount(
  field: FieldDef,
  path: readonly string[],
  instances: readonly unknown[],
  doc: LoomDoc,
): number {
  let max = 0;
  const consider = (count: number): void => {
    if (count > max) max = count;
  };
  if (path.length === 0) {
    if (field.type !== 'enum') return 0;
    for (const instance of instances) consider(enumSpecSelected(field, instance, doc).length);
    return max;
  }
  if (path.length === 1 && path[0] === 'element') {
    if (field.type !== 'array' || field.element.type !== 'enum') return 0;
    const element = field.element;
    for (const instance of instances) {
      if (!Array.isArray(instance)) continue;
      for (const item of instance) consider(enumSpecSelected(element, item, doc).length);
    }
    return max;
  }
  if (path.length === 1 && path[0] === 'value') {
    if (field.type !== 'dict' || field.value.type !== 'enum') return 0;
    const spec: DictSpec = field;
    const valueSpec = spec.value as EnumSpec;
    for (const instance of instances) {
      if (!isPlainObject(instance)) continue;
      for (const [key, value] of Object.entries(instance)) {
        if (spec.key.kind === 'enum' && spec.valueByKey[key]) continue;
        consider(enumSpecSelected(valueSpec, value, doc).length);
      }
    }
    return max;
  }
  if (path.length === 2 && path[0] === 'valueByKey' && field.type === 'dict') {
    const spec: DictSpec = field;
    const override = spec.valueByKey[path[1]];
    if (!override || override.type !== 'enum') return 0;
    for (const instance of instances) {
      if (!isPlainObject(instance)) continue;
      for (const [key, value] of Object.entries(instance)) {
        if (key !== path[1]) continue;
        consider(enumSpecSelected(override, value, doc).length);
      }
    }
    return max;
  }
  return 0;
}

/** 某字段槽位中，已有多少个元素的多选值超过 1 项（切回单选会丢数据）。 */
export function countElementsWithMultipleSelections(args: {
  doc: LoomDoc;
  typeName: string | null | undefined;
  fieldNames: readonly string[];
  path: readonly string[];
}): number {
  const { doc, typeName, fieldNames, path } = args;
  if (!typeName) return 0;
  const field = findExistingField(doc, typeName, fieldNames);
  const type = getType(doc, typeName);
  if (!field || !type) return 0;
  let count = 0;
  for (const elementName of Object.keys(type.elements)) {
    const raw = type.elements[elementName]?.values?.[field.name];
    if (raw === undefined) continue;
    const instances = fieldInstances(field, raw);
    if (!instances.length) continue;
    if (slotMaxSelectionCount(field, path, instances, doc) > 1) count += 1;
  }
  return count;
}

/* ── 保存前的整字段双保险检查 ─────────────────────────────── */

interface ChoiceSlotInfo {
  path: string[];
  source: 'reference' | 'inline';
  options: string[];
  multiple: boolean;
}

function collectChoiceSlots(def: FieldDef): ChoiceSlotInfo[] {
  const slots: ChoiceSlotInfo[] = [];
  if (def.type === 'enum') {
    slots.push({ path: [], source: def.source, options: normalizeChoiceOptions(def.options), multiple: def.multiple === true });
  } else if (def.type === 'array') {
    if (def.element.type === 'enum') {
      slots.push({
        path: ['element'],
        source: def.element.source,
        options: normalizeChoiceOptions(def.element.options),
        multiple: def.element.multiple === true,
      });
    }
  } else if (def.type === 'dict') {
    if (def.key.kind === 'enum') {
      slots.push({ path: ['key'], source: def.key.source, options: normalizeChoiceOptions(def.key.options), multiple: false });
    }
    if (def.value.type === 'enum') {
      slots.push({
        path: ['value'],
        source: def.value.source,
        options: normalizeChoiceOptions(def.value.options),
        multiple: def.value.multiple === true,
      });
    }
    for (const [keyName, spec] of Object.entries(def.valueByKey)) {
      if (spec.type !== 'enum') continue;
      slots.push({
        path: ['valueByKey', keyName],
        source: spec.source,
        options: normalizeChoiceOptions(spec.options),
        multiple: spec.multiple === true,
      });
    }
  }
  return slots;
}

export interface ChoiceSaveGuardField {
  /** 草稿字段当前 key（只用于内部定位，不进入错误文案）。 */
  key: string;
  /** 当前草稿字段名（trim 后），用于错误提示。 */
  label: string;
  /** 在旧文档里定位该字段的候选名（原名优先，其次新名）。 */
  oldNames: string[];
  /** 编辑既有字段时载入的原始定义；新建字段为 undefined。 */
  baselineDef?: FieldDef;
  /** 规范化后即将提交的新定义。 */
  nextDef: FieldDef;
}

/**
 * 保存前检查：
 * - 内联选项被移除（且没有改名映射到其他仍存在的选项），仍被元素使用 → 拒绝并提示；
 * - 旧配置为多选、新配置为单选，而已有元素值存在多个选中项 → 拒绝并提示。
 * 通过返回 null；否则返回中文原因。core 侧还有同样的拒绝校验。
 */
export function findChoiceSaveIssue(args: {
  doc: LoomDoc;
  typeName: string | null | undefined;
  fields: readonly ChoiceSaveGuardField[];
  renames: readonly OptionRenameHint[];
}): string | null {
  const { doc, typeName, fields, renames } = args;
  if (!typeName) return null;
  for (const field of fields) {
    if (!field.baselineDef) continue;
    const oldSlots = collectChoiceSlots(field.baselineDef);
    const newSlots = collectChoiceSlots(field.nextDef);
    for (const nextSlot of newSlots) {
      const oldSlot = oldSlots.find((slot) => sameChoicePath(slot.path, nextSlot.path));
      if (!oldSlot) continue;
      // 多选 → 单选：已有元素值含多项时拒绝。
      if (oldSlot.multiple && !nextSlot.multiple) {
        const count = countElementsWithMultipleSelections({
          doc,
          typeName,
          fieldNames: field.oldNames,
          path: nextSlot.path,
        });
        if (count > 0) {
          return `字段「${field.label}」已存在多选值，不能改为单选，请先减少这些值`;
        }
      }
      // 内联选项被删除：被元素值使用则拒绝（改名映射到新选项的旧值不算删除）。
      if (oldSlot.source === 'inline' && nextSlot.source === 'inline') {
        const oldName = field.baselineDef.name || field.label;
        for (const oldOption of oldSlot.options) {
          if (!oldOption || nextSlot.options.includes(oldOption)) continue;
          const renamedAway = renames.some(
            (hint) =>
              hint.from === oldOption &&
              hint.to !== oldOption &&
              nextSlot.options.includes(hint.to) &&
              (hint.field === oldName || hint.field === field.label) &&
              sameChoicePath(hint.path, nextSlot.path),
          );
          if (renamedAway) continue;
          const count = countOptionUsageInElements({
            doc,
            typeName,
            fieldNames: field.oldNames,
            path: nextSlot.path,
            option: oldOption,
          });
          if (count > 0) {
            return `选项「${oldOption}」仍被 ${count} 个元素使用，不能删除`;
          }
        }
      }
    }
  }
  return null;
}

/** 读取字段值（供调试 / 测试辅助，不参与业务）。 */
export function readRawFieldValue(doc: LoomDoc, typeName: string, fieldName: string): ScalarValue[] {
  const type = getType(doc, typeName);
  if (!type) return [];
  const out: ScalarValue[] = [];
  for (const element of Object.values(type.elements)) {
    const raw = element.values[fieldName];
    if (raw !== undefined && (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' || Array.isArray(raw) || (typeof raw === 'object' && raw !== null))) {
      out.push(raw as ScalarValue);
    }
  }
  return out;
}

/** 取标量 spec 是否为内联选择（供摘要等使用）。 */
export function isInlineEnumSpec(spec: ScalarSpec | null | undefined): spec is EnumSpec {
  return Boolean(spec && spec.type === 'enum' && spec.source === 'inline');
}
