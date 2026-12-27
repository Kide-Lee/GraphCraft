/**
 * 选择字段（内部标识仍为 enum）的纯工具函数。
 *
 * 设置面板里「引用资源 / 自定义选项」两种来源、单选 / 多选默认值、内联选项
 * 增删改排序都围绕这里的小函数展开；它们不修改文档，也不依赖 React。
 * 与 core 的规范保持一致：
 * - inline：enumType=''、options 有序去重去空 trim、autoExtend=false、
 *   allowCycle=true、direction='out'；
 * - reference：options=[]，引用目标类型元素；
 * - default：单选为 string（空串表示未选），多选为 string[]（去重、空数组合法）。
 */

import type {
  ChoiceSource,
  DictKeySpec,
  EnumSpec,
  FieldDef,
  OptionLabelMap,
  ReferenceDirection,
  ScalarSpec,
  ScalarValue,
} from '../../types';
import { enumOptionNames, normalizeOptionLabels, normalizeScalarValue, selectedEnumNames } from '../../schema';
import type { DraftField } from './SettingsContext';

/** 面板里正在编辑的选择配置（值字段带 multiple / default，字典键不带）。 */
export interface ChoiceConfigData {
  source: ChoiceSource;
  enumType: string;
  options: string[];
  /** 内联选项译文（仅 source==='inline' 有意义）；不随引用来源保留。 */
  optionLabels?: OptionLabelMap;
  autoExtend: boolean;
  allowCycle: boolean;
  direction: ReferenceDirection;
  multiple?: boolean;
  default?: string | string[];
}

/** 与 core 一致：trim、过滤空串、去重（保留首次出现）。 */
export function normalizeChoiceOptions(raw: readonly unknown[] | undefined | null): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** 把任意草稿默认值收成当前来源 / 选项 / 单选多选下的合法默认值。 */
export function coerceChoiceDefault(
  raw: unknown,
  names: readonly string[],
  multiple: boolean,
): string | string[] {
  const allowed = new Set(names);
  if (multiple) {
    const list: string[] = [];
    const push = (value: unknown): void => {
      if (typeof value !== 'string' || !allowed.has(value) || list.includes(value)) return;
      list.push(value);
    };
    if (Array.isArray(raw)) {
      for (const item of raw) push(item);
    } else if (typeof raw === 'string') {
      push(raw);
    }
    return list;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && allowed.has(item)) return item;
    }
    return '';
  }
  return typeof raw === 'string' && allowed.has(raw) ? raw : '';
}

/** 内联选项改名时，把默认值里的旧选项同步成新选项。 */
export function renameChoiceDefault(
  raw: unknown,
  from: string,
  to: string,
  multiple: boolean,
): string | string[] {
  if (multiple) {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? [raw] : [];
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const next = item === from ? to : item;
      if (!out.includes(next)) out.push(next);
    }
    return out;
  }
  const current = Array.isArray(raw)
    ? raw.find((item): item is string => typeof item === 'string') ?? ''
    : typeof raw === 'string'
      ? raw
      : '';
  return current === from ? to : current;
}

/** 内联选项被删除时，把默认值里对应的选项移除。 */
export function removeChoiceDefault(raw: unknown, option: string, multiple: boolean): string | string[] {
  if (multiple) {
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? [raw] : [];
    return list.filter((item): item is string => typeof item === 'string' && item !== option);
  }
  const current = Array.isArray(raw)
    ? raw.find((item): item is string => typeof item === 'string') ?? ''
    : typeof raw === 'string'
      ? raw
      : '';
  return current === option ? '' : current;
}

export type TargetNameResolver = (storedTarget: string) => string[];

/** 某个来源配置下可选名称：inline = 清理后的 options；reference = 目标类型元素。 */
export function choiceNamesFromConfig(
  config: Pick<ChoiceConfigData, 'source' | 'enumType' | 'options'>,
  resolveTargetNames: TargetNameResolver,
): string[] {
  if (config.source === 'inline') return normalizeChoiceOptions(config.options);
  return config.enumType ? resolveTargetNames(config.enumType) : [];
}

export function choiceNamesForSpec(
  spec: Pick<EnumSpec, 'source' | 'enumType' | 'options'>,
  resolveTargetNames: TargetNameResolver,
): string[] {
  return choiceNamesFromConfig(spec, resolveTargetNames);
}

/** 字典键的可选名称（键恒单选）。 */
export function choiceNamesForKey(
  key: DictKeySpec,
  resolveTargetNames: TargetNameResolver,
): string[] {
  if (key.kind !== 'enum') return [];
  return choiceNamesFromConfig(key, resolveTargetNames);
}

/**
 * 比较同一表单槽位前后两次 options，判断是否是一次「单个选项改名」。
 * 选项增删 / 上下移动（两个位置变化）返回 null；面板只对明确的改名记录映射。
 */
export function detectOptionRename(
  before: readonly string[],
  after: readonly string[],
): { from: string; to: string } | null {
  if (before.length !== after.length) return null;
  let found: { from: string; to: string } | null = null;
  for (let index = 0; index < before.length; index += 1) {
    const oldValue = (before[index] ?? '').trim();
    const newValue = (after[index] ?? '').trim();
    if (oldValue === newValue) continue;
    if (found || !oldValue || !newValue) return null;
    found = { from: oldValue, to: newValue };
  }
  return found;
}

/** 把标量默认值（单选字符串或多选数组）里的旧选项替换成新选项。 */
export function renameChoiceValue(raw: ScalarValue, from: string, to: string): ScalarValue {
  if (typeof raw === 'string') return raw === from ? to : raw;
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const next = item === from ? to : item;
      if (!out.includes(next)) out.push(next);
    }
    return out;
  }
  return raw;
}

export function sameChoicePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((part, index) => part === b[index]);
}

/** 与 OptionRenameHint.path 对应：字段内某个选择槽位。 */
export interface ChoiceSlot {
  path: string[];
  source: ChoiceSource;
  enumType: string;
  options: string[];
  optionLabels?: OptionLabelMap;
  multiple: boolean;
  default?: string | string[];
}

/** 定位字段内某个选择槽位（字典键按单选处理，default 为 undefined）。 */
export function choiceSlotAtPath(def: FieldDef, path: readonly string[]): ChoiceSlot | null {
  if (path.length === 0) {
    if (def.type !== 'enum') return null;
    return {
      path: [],
      source: def.source,
      enumType: def.enumType,
      options: def.options,
      optionLabels: def.optionLabels,
      multiple: def.multiple,
      default: def.default,
    };
  }
  if (path.length === 1 && path[0] === 'element' && def.type === 'array' && def.element.type === 'enum') {
    const spec = def.element;
    return {
      path: ['element'],
      source: spec.source,
      enumType: spec.enumType,
      options: spec.options,
      optionLabels: spec.optionLabels,
      multiple: spec.multiple,
      default: spec.default,
    };
  }
  if (path.length === 1 && path[0] === 'key' && def.type === 'dict' && def.key.kind === 'enum') {
    const key = def.key;
    return {
      path: ['key'],
      source: key.source,
      enumType: key.enumType,
      options: key.options,
      optionLabels: key.optionLabels,
      multiple: false,
    };
  }
  if (path.length === 1 && path[0] === 'value' && def.type === 'dict' && def.value.type === 'enum') {
    const spec = def.value;
    return {
      path: ['value'],
      source: spec.source,
      enumType: spec.enumType,
      options: spec.options,
      optionLabels: spec.optionLabels,
      multiple: spec.multiple,
      default: spec.default,
    };
  }
  if (path.length === 2 && path[0] === 'valueByKey' && def.type === 'dict') {
    const spec = def.valueByKey[path[1]];
    if (spec && spec.type === 'enum') {
      return {
        path: ['valueByKey', path[1]],
        source: spec.source,
        enumType: spec.enumType,
        options: spec.options,
        optionLabels: spec.optionLabels,
        multiple: spec.multiple,
        default: spec.default,
      };
    }
  }
  return null;
}

/** 规范化枚举 spec：inline 固定无目标 / 不自动扩展 / 允许成环 / 无方向，reference 清空 options。 */
export function canonicalEnumSpec(spec: EnumSpec, resolveTargetNames: TargetNameResolver): EnumSpec {
  const multiple = spec.multiple === true;
  if (spec.source === 'inline') {
    const options = normalizeChoiceOptions(spec.options);
    const optionLabels = normalizeOptionLabels(spec.optionLabels, options);
    return {
      type: 'enum',
      source: 'inline',
      enumType: '',
      multiple,
      options,
      ...(optionLabels ? { optionLabels } : {}),
      autoExtend: false,
      allowCycle: true,
      direction: 'out',
      default: coerceChoiceDefault(spec.default, options, multiple),
    };
  }
  const enumType = typeof spec.enumType === 'string' ? spec.enumType : '';
  return {
    type: 'enum',
    source: 'reference',
    enumType,
    multiple,
    options: [],
    autoExtend: spec.autoExtend === true,
    allowCycle: spec.allowCycle === true,
    direction: spec.direction === 'in' ? 'in' : 'out',
    default: coerceChoiceDefault(spec.default, resolveTargetNames(enumType), multiple),
  };
}

/** 规范化字典键配置（键恒单选）。 */
export function canonicalDictKey(key: DictKeySpec, _resolveTargetNames: TargetNameResolver): DictKeySpec {
  if (key.kind !== 'enum') return { kind: 'string' };
  if (key.source === 'inline') {
    const options = normalizeChoiceOptions(key.options);
    const optionLabels = normalizeOptionLabels(key.optionLabels, options);
    return {
      kind: 'enum',
      source: 'inline',
      enumType: '',
      options,
      ...(optionLabels ? { optionLabels } : {}),
      autoExtend: false,
      allowCycle: true,
      direction: 'out',
    };
  }
  return {
    kind: 'enum',
    source: 'reference',
    enumType: typeof key.enumType === 'string' ? key.enumType : '',
    options: [],
    autoExtend: key.autoExtend === true,
    allowCycle: key.allowCycle === true,
    direction: key.direction === 'in' ? 'in' : 'out',
  };
}

/** 从 EnumSpec 取设置面板草稿配置（保留内联选项译文）。 */
export function choiceConfigFromEnumSpec(spec: EnumSpec): ChoiceConfigData {
  return {
    source: spec.source === 'inline' ? 'inline' : 'reference',
    enumType: typeof spec.enumType === 'string' ? spec.enumType : '',
    options: Array.isArray(spec.options) ? spec.options : [],
    ...(spec.optionLabels ? { optionLabels: spec.optionLabels } : {}),
    autoExtend: spec.autoExtend === true,
    allowCycle: spec.allowCycle === true,
    direction: spec.direction === 'in' ? 'in' : 'out',
    multiple: spec.multiple === true,
    default: spec.default,
  };
}

/**
 * 把设置面板草稿配置写回 EnumSpec：自定义选项保留（并清洗）译文，引用来源丢弃译文。
 * 草稿配置的 source / enumType / options / 开关 / 默认值语义与改动前保持一致。
 */
export function applyChoiceConfigToEnumSpec(spec: EnumSpec, config: ChoiceConfigData): EnumSpec {
  const source: ChoiceSource = config.source === 'inline' ? 'inline' : 'reference';
  const options = Array.isArray(config.options) ? config.options : [];
  const multiple = config.multiple === true;
  const optionLabels = source === 'inline' ? normalizeOptionLabels(config.optionLabels, options) : undefined;
  const { optionLabels: _oldOptionLabels, ...rest } = spec;
  return {
    ...rest,
    type: 'enum',
    source,
    enumType: config.enumType ?? '',
    options,
    ...(optionLabels ? { optionLabels } : {}),
    autoExtend: config.autoExtend === true,
    allowCycle: config.allowCycle === true,
    direction: config.direction === 'in' ? 'in' : 'out',
    multiple,
    default: config.default ?? (multiple ? [] : ''),
  };
}

/** 从字典键 enum 配置取设置面板草稿配置（保留内联选项译文）。 */
export function choiceConfigFromDictKey(key: DictKeySpec): ChoiceConfigData {
  if (key.kind !== 'enum') {
    return {
      source: 'reference',
      enumType: '',
      options: [],
      autoExtend: true,
      allowCycle: true,
      direction: 'out',
    };
  }
  return {
    source: key.source === 'inline' ? 'inline' : 'reference',
    enumType: typeof key.enumType === 'string' ? key.enumType : '',
    options: Array.isArray(key.options) ? key.options : [],
    ...(key.optionLabels ? { optionLabels: key.optionLabels } : {}),
    autoExtend: key.autoExtend === true,
    allowCycle: key.allowCycle === true,
    direction: key.direction === 'in' ? 'in' : 'out',
  };
}

/** 把设置面板草稿配置写回字典键 enum 配置：自定义选项保留（并清洗）译文，引用来源丢弃译文。 */
export function applyChoiceConfigToDictKey(key: DictKeySpec, config: ChoiceConfigData): DictKeySpec {
  if (key.kind !== 'enum') return key;
  const source: ChoiceSource = config.source === 'inline' ? 'inline' : 'reference';
  const options = Array.isArray(config.options) ? config.options : [];
  const optionLabels = source === 'inline' ? normalizeOptionLabels(config.optionLabels, options) : undefined;
  const { optionLabels: _oldOptionLabels, ...rest } = key;
  return {
    ...rest,
    kind: 'enum',
    source,
    enumType: config.enumType ?? '',
    options,
    ...(optionLabels ? { optionLabels } : {}),
    autoExtend: config.autoExtend === true,
    allowCycle: config.allowCycle === true,
    direction: config.direction === 'in' ? 'in' : 'out',
  };
}

/** 过滤空串/重复项并 trim；给 buildMeta 使用。 */
export function cleanChoiceOptions(raw: unknown): string[] {
  return normalizeChoiceOptions(Array.isArray(raw) ? raw : []);
}

/** 从 spec 里取用于内联选项校验的名称列表（仅 inline）。 */
export function inlineSpecOptions(spec: ScalarSpec | null | undefined): string[] {
  return spec && spec.type === 'enum' && spec.source === 'inline' ? normalizeChoiceOptions(spec.options) : [];
}

/**
 * 某个选择槽位（值类型 / 来源 / 目标 / 选项）变化后，把已有默认值（数组元素默认项、
 * 字典默认值）适配成新配置下的合法值：选项改名会跟随迁移，单选多选切换会包成数组或取首项，
 * 来源或目标变化时只保留仍有效的名称。非选择标量沿用 schema.normalizeScalarValue。
 */
export function adaptChoiceDefaultValue(
  oldSpec: ScalarSpec | undefined,
  nextSpec: ScalarSpec,
  raw: ScalarValue,
  doc: Parameters<typeof normalizeScalarValue>[2],
): ScalarValue {
  if (nextSpec.type !== 'enum') return normalizeScalarValue(nextSpec, raw, doc);
  let value: ScalarValue = raw;
  if (oldSpec && oldSpec.type === 'enum') {
    let names = selectedEnumNames(oldSpec, raw, doc);
    if (oldSpec.source === 'inline' && nextSpec.source === 'inline') {
      const rename = detectOptionRename(oldSpec.options, nextSpec.options);
      if (rename) {
        names = names.map((name) => (name === rename.from ? rename.to : name));
        value = renameChoiceValue(value, rename.from, rename.to);
      }
    }
    const valid = new Set(enumOptionNames(nextSpec, doc));
    names = names.filter((name) => valid.has(name));
    value = nextSpec.multiple === true ? names : names[0] ?? '';
  }
  return normalizeScalarValue(nextSpec, value, doc);
}

/**
 * 用于统计已有元素值的字段候选名：仅编辑既有字段时才有（按载入时的原名），
 * 新建字段返回空数组，避免把「新字段刚好复用了刚改名的旧字段名」误当成旧字段。
 */
export function usageFieldNamesFor(field: Pick<DraftField, 'baselineDef' | 'originalName'>): string[] {
  const names: string[] = [];
  for (const candidate of [field.baselineDef?.name, field.originalName]) {
    const value = typeof candidate === 'string' ? candidate.trim() : '';
    if (value && !names.includes(value)) names.push(value);
  }
  return names;
}
