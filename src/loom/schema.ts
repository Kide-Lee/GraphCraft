/**
 * 通用枚举数据模型的「模式层」（core-data）。
 *
 * 负责内置枚举类型 / 默认字段、字段值与默认值的规范化与格式化、
 * 名称校验与类型配置校验。这里所有函数都是纯函数（会抛 LoomError 的校验函数除外），
 * 不读写界面状态。
 */

import {
  LoomError,
  type ArraySpec,
  type BooleanSpec,
  type DecimalSpec,
  type DictKeySpec,
  type DictSpec,
  type ElementRef,
  type EnumSpec,
  type EnumType,
  type EnumTypeMeta,
  type FieldDef,
  type FieldType,
  type FileSpec,
  type IntegerSpec,
  type LoomDoc,
  type LoomElement,
  type ScalarSpec,
  type ScalarType,
  type ScalarValue,
  type StringSpec,
} from './types';
import { isAbsolutePath, normalizePath, toForwardSlashes } from './paths';

/* ── 内置名称常量 ─────────────────────────────────────────── */

/** 三个主要业务分类（旧版左栏的常驻入口）。 */
export const ITEM_TYPE = '物品';
export const RECIPE_TYPE = '配方';
export const BUILDING_TYPE = '建筑';
export const ITEM_KIND_TYPE = '物品类型';
export const RECIPE_KIND_TYPE = '配方类型';
export const BUILDING_KIND_TYPE = '建筑类型';

/** 新建文档中枚举类型的固定顺序。 */
export const BUILTIN_TYPE_NAMES: string[] = [
  ITEM_TYPE,
  RECIPE_TYPE,
  BUILDING_TYPE,
  ITEM_KIND_TYPE,
  RECIPE_KIND_TYPE,
  BUILDING_KIND_TYPE,
];

/** 画布左栏常驻的三种卡片类型。 */
export const PRIMARY_TYPE_NAMES: string[] = [ITEM_TYPE, RECIPE_TYPE, BUILDING_TYPE];
export const PRIMARY_TYPES: string[] = PRIMARY_TYPE_NAMES;
export const BUILTIN_TYPES: string[] = BUILTIN_TYPE_NAMES;

/**
 * 每个业务分类对应的内置类型集合（主类型 + 它的分类枚举类型）。
 * 契约里写作 `BUILTIN_ITEM_TYPE: string[]`，因此保留为数组；
 * 需要单个名称时使用上面的字面量常量。
 */
export const BUILTIN_ITEM_TYPE: string[] = [ITEM_TYPE, ITEM_KIND_TYPE];
export const BUILTIN_RECIPE_TYPE: string[] = [RECIPE_TYPE, RECIPE_KIND_TYPE];
export const BUILTIN_BUILDING_TYPE: string[] = [BUILDING_TYPE, BUILDING_KIND_TYPE];

export const FIELD_TYPES: FieldType[] = ['integer', 'decimal', 'string', 'boolean', 'enum', 'file', 'array', 'dict'];
export const SCALAR_TYPES: ScalarType[] = ['integer', 'decimal', 'string', 'boolean', 'enum', 'file'];

/** 自定义枚举类型的调色板；内置类型有稳定配色。 */
export const TYPE_COLORS: string[] = [
  '#7dd3fc',
  '#ffb454',
  '#c8f36b',
  '#b49bff',
  '#ff8a7a',
  '#6fe3c1',
  '#ffc66d',
  '#f5a3c7',
  '#8fb2ff',
  '#75d6d0',
];

const BUILTIN_TYPE_COLORS: Record<string, string> = {
  [ITEM_TYPE]: '#7dd3fc',
  [RECIPE_TYPE]: '#ffb454',
  [BUILDING_TYPE]: '#c8f36b',
  [ITEM_KIND_TYPE]: '#b49bff',
  [RECIPE_KIND_TYPE]: '#ff8a7a',
  [BUILDING_KIND_TYPE]: '#6fe3c1',
};

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/** 枚举类型颜色：内置类型使用固定色，自定义类型按名称哈希到调色板。 */
export function typeColor(typeName: string, builtin = false): string {
  if (builtin && BUILTIN_TYPE_COLORS[typeName]) return BUILTIN_TYPE_COLORS[typeName];
  const preset = BUILTIN_TYPE_COLORS[typeName];
  if (preset) return preset;
  return TYPE_COLORS[hashString(typeName) % TYPE_COLORS.length];
}

/* ── 默认字段配置 ─────────────────────────────────────────── */

function defaultIntegerSpec(): IntegerSpec {
  return { type: 'integer', min: 0, max: 999, step: 1, default: 0 };
}

function defaultDecimalSpec(): DecimalSpec {
  return {
    type: 'decimal',
    min: 0,
    max: 1,
    default: 0,
    sliderLeft: 0,
    sliderRight: 1,
    ticks: [],
    snapToTicks: false,
  };
}

/* ── 小数刻度吸附死区 ─────────────────────────────────────── */

/**
 * 刻度吸附死区半径占滑动条跨度的比例。
 *
 * 拖动滑块时，只有拖动值落在某个刻度的 ±死区半径内（含边界）才吸附到该刻度，
 * 否则保留拖动得到的值。死区之间不能重叠，刻度与滑动条左右值之间也要留出死区，
 * 因此校验要求：相邻刻度间距 ≥ 2×死区半径、刻度离左右值 ≥ 死区半径。
 *
 * 取 10%：0–20 这类小跨度下死区半径为 2，靠近刻度时有可感知的吸附范围；
 * 0–120 这类大跨度下半径 12，刻度间距需 ≥ 24、离两端需 ≥ 12。
 */
export const DECIMAL_TICK_DEAD_ZONE_RATIO = 0.1;

/** 浮点比较容差：避免 1e-12 级误差把「恰好相切 / 恰好等于边界」误判为越界。 */
const DECIMAL_TICK_DEAD_ZONE_EPSILON = 1e-9;

/**
 * 小数刻度的统一死区半径（校验与检查器吸附共用，避免两处硬编码不一致）。
 *
 * `deadZone = (sliderRight - sliderLeft) * DECIMAL_TICK_DEAD_ZONE_RATIO`；
 * 左右值非法或跨度非正时返回 0（此时没有吸附）。
 */
export function decimalTickDeadZone(spec: Pick<DecimalSpec, 'sliderLeft' | 'sliderRight'>): number {
  const left = spec.sliderLeft;
  const right = spec.sliderRight;
  if (!Number.isFinite(left) || !Number.isFinite(right) || right <= left) return 0;
  return (right - left) * DECIMAL_TICK_DEAD_ZONE_RATIO;
}

/**
 * 拖动值落在某个刻度的死区内时，返回要吸附到的刻度；否则返回 null（保持拖动值）。
 *
 * 合法配置下死区互不重叠，最多命中一个刻度；旧文件若存在重叠刻度，
 * 取所有命中刻度中距离最近的那个。
 */
export function snapDecimalValueToTicks(
  value: number,
  ticks: number[],
  spec: Pick<DecimalSpec, 'sliderLeft' | 'sliderRight'>,
): number | null {
  if (!Number.isFinite(value) || !ticks.length) return null;
  const deadZone = decimalTickDeadZone(spec);
  if (!(deadZone > 0)) return null;
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const tick of ticks) {
    if (!Number.isFinite(tick)) continue;
    const distance = Math.abs(value - tick);
    if (distance <= deadZone + DECIMAL_TICK_DEAD_ZONE_EPSILON && distance < bestDistance) {
      best = tick;
      bestDistance = distance;
    }
  }
  return best;
}

function defaultStringSpec(): StringSpec {
  return { type: 'string', multiline: false, maxLength: 60, default: '' };
}

function defaultBooleanSpec(): BooleanSpec {
  return { type: 'boolean', default: false };
}

function defaultEnumSpec(enumType: string): EnumSpec {
  return { type: 'enum', enumType, autoExtend: true, allowCycle: true, direction: 'out', default: '' };
}

function defaultFileSpec(): FileSpec {
  return { type: 'file', rootMode: 'project', rootPath: '', allowedExtensions: [], default: '' };
}

function clonableScalarSpec(spec: ScalarSpec): ScalarSpec {
  switch (spec.type) {
    case 'integer':
      return { ...spec };
    case 'decimal':
      return { ...spec, ticks: [...spec.ticks] };
    case 'string':
      return { ...spec };
    case 'boolean':
      return { ...spec };
    case 'enum':
      return { ...spec };
    case 'file':
      return { ...spec, allowedExtensions: [...spec.allowedExtensions] };
    default:
      return { ...(spec as unknown as Record<string, unknown>) } as unknown as ScalarSpec;
  }
}

function cloneField(field: FieldDef): FieldDef {
  if (field.type === 'array') {
    return { ...field, element: clonableScalarSpec(field.element), default: [...field.default] } as FieldDef;
  }
  if (field.type === 'dict') {
    const key: DictKeySpec = field.key.kind === 'enum' ? { ...field.key } : { ...field.key };
    const valueByKey: Record<string, ScalarSpec> = {};
    for (const [keyName, valueSpec] of Object.entries(field.valueByKey)) {
      valueByKey[keyName] = clonableScalarSpec(valueSpec);
    }
    const defaults: Record<string, ScalarValue> = { ...field.default };
    return { ...field, key, value: clonableScalarSpec(field.value), valueByKey, default: defaults } as FieldDef;
  }
  return { ...cloneSpec(field) } as FieldDef;
}

function cloneSpec(spec: ScalarSpec): ScalarSpec {
  return clonableScalarSpec(spec);
}

/** 内置字段定义（每次调用返回全新对象）。 */
function builtinFieldsFor(typeName: string): FieldDef[] {
  switch (typeName) {
    case ITEM_TYPE:
      return [
        {
          ...defaultEnumSpec(ITEM_KIND_TYPE),
          name: ITEM_KIND_TYPE,
          required: true,
        },
      ];
    case RECIPE_TYPE:
      return [
        { ...defaultEnumSpec(RECIPE_KIND_TYPE), name: RECIPE_KIND_TYPE, required: true },
        { ...defaultEnumSpec(BUILDING_TYPE), name: '生产建筑', required: true },
        {
          type: 'decimal',
          name: '每批耗时',
          min: 0.1,
          max: 100000,
          default: 4,
          sliderLeft: 0,
          sliderRight: 120,
          // 跨度 120、死区半径 12：间距 30 ≥ 24，离两端各 15 ≥ 12。
          ticks: [15, 45, 75, 105],
          snapToTicks: true,
          required: true,
        },
        {
          type: 'dict',
          name: '原料',
          key: { kind: 'enum', enumType: ITEM_TYPE, autoExtend: true, allowCycle: true, direction: 'in' },
          value: { type: 'integer', min: 0, max: 999999, step: 1, default: 1 },
          valueByKey: {},
          default: {},
          required: true,
        },
        {
          type: 'dict',
          name: '产物',
          key: { kind: 'enum', enumType: ITEM_TYPE, autoExtend: true, allowCycle: true, direction: 'out' },
          value: { type: 'integer', min: 0, max: 999999, step: 1, default: 1 },
          valueByKey: {},
          default: {},
          required: true,
        },
      ];
    case BUILDING_TYPE:
      return [{ ...defaultEnumSpec(BUILDING_KIND_TYPE), name: BUILDING_KIND_TYPE, required: true }];
    case ITEM_KIND_TYPE:
    case RECIPE_KIND_TYPE:
    case BUILDING_KIND_TYPE:
      return [];
    default:
      return [];
  }
}

function builtinCardFieldsFor(typeName: string): string[] {
  switch (typeName) {
    case ITEM_TYPE:
      return [ITEM_KIND_TYPE];
    case RECIPE_TYPE:
      return [RECIPE_KIND_TYPE, '生产建筑', '每批耗时'];
    case BUILDING_TYPE:
      return [BUILDING_KIND_TYPE];
    default:
      return [];
  }
}

/** 新建空白工程：六个内置枚举类型、无元素、字段按契约预置。 */
export function createBlankDoc(): LoomDoc {
  const types: EnumType[] = BUILTIN_TYPE_NAMES.map((name) => ({
    name,
    builtin: true,
    card: PRIMARY_TYPE_NAMES.includes(name),
    cardFields: builtinCardFieldsFor(name),
    fields: builtinFieldsFor(name),
    elements: {},
    elementOrder: [],
  }));
  return { name: '未命名工程', types };
}

/* ── 基础查询 ─────────────────────────────────────────────── */

function hasOwnKey(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/** 用户可控名字可能为 `__proto__`；用 defineProperty 建自有属性，避免写坏原型。 */
function setRecordKey<T>(target: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return;
  }
  target[key] = value;
}

export function getType(doc: LoomDoc, typeName: string): EnumType | undefined {
  return doc.types.find((type) => type.name === typeName);
}

/**
 * 枚举类型元素的稳定顺序（只读视图）。
 *
 * 以 `elementOrder` 为准：过滤掉不存在的名字并去重；对旧数据 / 脏数据中漏列的元素，
 * 再按 `elements` 的对象键顺序补齐到末尾。任何遍历元素列表的地方都应使用本函数，
 * 不要依赖 `Object.keys(type.elements)`（纯数字名称会被提前排序）。
 */
export function orderedElementNames(type: EnumType | null | undefined): string[] {
  if (!type || typeof type !== 'object') return [];
  const elements =
    type.elements && typeof type.elements === 'object' ? type.elements : ({} as Record<string, LoomElement>);
  const seen = new Set<string>();
  const out: string[] = [];
  const rawOrder: unknown = (type as { elementOrder?: unknown }).elementOrder;
  if (Array.isArray(rawOrder)) {
    for (const rawName of rawOrder) {
      if (typeof rawName !== 'string' || seen.has(rawName)) continue;
      if (!hasOwnKey(elements, rawName)) continue;
      seen.add(rawName);
      out.push(rawName);
    }
  }
  for (const name of Object.keys(elements)) {
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export function getElement(doc: LoomDoc, ref: ElementRef): LoomElement | undefined {
  const type = getType(doc, ref.type);
  if (!type || !hasOwnKey(type.elements, ref.name)) return undefined;
  return type.elements[ref.name];
}

export function getField(type: EnumType, fieldName: string): FieldDef | undefined {
  return type.fields.find((field) => field.name === fieldName);
}

export function isScalarField(field: FieldDef): field is FieldDef & ScalarSpec {
  return field.type !== 'array' && field.type !== 'dict';
}

export function scalarSpecOf(field: FieldDef): ScalarSpec | null {
  return isScalarField(field) ? field : null;
}

/** 字典给定键对应的有效值 spec：枚举键时 `valueByKey[key] ?? value`，字符串键恒为 `value`。 */
export function dictValueSpec(field: DictSpec, key: string): ScalarSpec {
  if (field.key.kind === 'enum' && hasOwnKey(field.valueByKey, key)) {
    const override = field.valueByKey[key];
    if (override) return override;
  }
  return field.value;
}

/* ── 数值工具 ─────────────────────────────────────────────── */

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: number, min?: number, max?: number): number {
  let result = value;
  if (min !== undefined) result = Math.max(min, result);
  if (max !== undefined) result = Math.min(max, result);
  return result;
}

/* ── 默认值 / 规范化 / 格式化 ─────────────────────────────── */

/** 标量 spec 的默认值。 */
export function scalarDefaultValue(spec: ScalarSpec, doc: LoomDoc): ScalarValue {
  switch (spec.type) {
    case 'integer':
      return normalizeScalarValue(spec, spec.default, doc);
    case 'decimal':
      return normalizeScalarValue(spec, spec.default, doc);
    case 'string':
      return normalizeScalarValue(spec, spec.default, doc);
    case 'boolean':
      return normalizeScalarValue(spec, spec.default, doc);
    case 'enum':
      return normalizeScalarValue(spec, spec.default, doc);
    case 'file':
      return normalizeScalarValue(spec, spec.default, doc);
    default:
      return '';
  }
}

function enumDefaultName(spec: EnumSpec, doc: LoomDoc): string {
  if (typeof spec.default !== 'string' || !spec.default) return '';
  const target = getType(doc, spec.enumType);
  return target && hasOwnKey(target.elements, spec.default) ? spec.default : '';
}

/** 把任意原始值规范化为标量 spec 允许的值。 */
export function normalizeScalarValue(spec: ScalarSpec, raw: unknown, doc: LoomDoc): ScalarValue {
  switch (spec.type) {
    case 'integer': {
      let value: number;
      if (isFiniteNumber(raw)) value = raw;
      else if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) value = Number(raw);
      else value = isFiniteNumber(spec.default) ? spec.default : 0;
      value = Math.round(value);
      value = clampNumber(value, spec.min, spec.max);
      return Object.is(value, -0) ? 0 : value;
    }
    case 'decimal': {
      let value: number;
      if (isFiniteNumber(raw)) value = raw;
      else if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) value = Number(raw);
      else value = isFiniteNumber(spec.default) ? spec.default : 0;
      value = clampNumber(value, spec.min, spec.max);
      return Object.is(value, -0) ? 0 : value;
    }
    case 'string': {
      let value: string;
      if (typeof raw === 'string') value = raw;
      else if (typeof raw === 'number' && Number.isFinite(raw)) value = String(raw);
      else if (typeof raw === 'boolean') value = raw ? 'true' : 'false';
      else value = typeof spec.default === 'string' ? spec.default : '';
      if (spec.maxLength !== undefined && spec.maxLength >= 0 && value.length > spec.maxLength) {
        value = value.slice(0, spec.maxLength);
      }
      return value;
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw !== 0;
      if (typeof raw === 'string') {
        const lowered = raw.trim().toLowerCase();
        if (lowered === 'true' || lowered === '1') return true;
        if (lowered === 'false' || lowered === '0') return false;
      }
      return spec.default === true;
    }
    case 'enum': {
      if (typeof raw !== 'string') return enumDefaultName(spec, doc);
      if (raw === '') return '';
      const target = getType(doc, spec.enumType);
      if (target && hasOwnKey(target.elements, raw)) return raw;
      return enumDefaultName(spec, doc);
    }
    case 'file': {
      let value: string;
      if (typeof raw === 'string') value = raw;
      else if (raw === undefined || raw === null) value = spec.default;
      else value = spec.default;
      if (typeof value !== 'string' || !value) return '';
      return normalizePath(toForwardSlashes(value));
    }
    default:
      return '';
  }
}

function normalizeDictValue(field: DictSpec, raw: unknown, doc: LoomDoc): Record<string, ScalarValue> {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : field.default;
  const result: Record<string, ScalarValue> = {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return result;

  const enumKeyTarget = field.key.kind === 'enum' ? getType(doc, field.key.enumType) : undefined;
  for (const [key, value] of Object.entries(source)) {
    if (!key) continue;
    if (
      field.key.kind === 'enum' &&
      (!enumKeyTarget || !hasOwnKey(enumKeyTarget.elements, key))
    ) {
      continue;
    }
    setRecordKey(result, key, normalizeScalarValue(dictValueSpec(field, key), value, doc));
  }
  return result;
}

/** 把任意原始值规范化为字段值（含数组 / 字典清洗）。 */
export function normalizeFieldValue(field: FieldDef, raw: unknown, doc: LoomDoc): ScalarValue | ScalarValue[] | Record<string, ScalarValue> {
  if (field.type === 'array') {
    if (!Array.isArray(raw)) return fieldDefaultValue(field, doc) as ScalarValue[];
    return raw.map((item) => normalizeScalarValue(field.element, item, doc));
  }
  if (field.type === 'dict') {
    return normalizeDictValue(field, raw, doc);
  }
  return normalizeScalarValue(field, raw, doc);
}

/** 字段默认值；数组 / 字典默认值也会逐项规范化。 */
export function fieldDefaultValue(field: FieldDef, doc: LoomDoc): ScalarValue | ScalarValue[] | Record<string, ScalarValue> {
  if (field.type === 'array') {
    const list = Array.isArray(field.default) ? field.default : [];
    return list.map((item) => normalizeScalarValue(field.element, item, doc));
  }
  if (field.type === 'dict') {
    return normalizeDictValue(field, field.default, doc);
  }
  return scalarDefaultValue(field, doc);
}

function formatDecimal(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  return String(safe);
}

/** 标量的人类可读文本（卡片 / 表格摘要）。 */
export function formatScalarValue(spec: ScalarSpec, value: ScalarValue, doc: LoomDoc): string {
  switch (spec.type) {
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
      return String(Math.round(value));
    }
    case 'decimal': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
      return formatDecimal(value);
    }
    case 'string':
      return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
    case 'boolean':
      return value === true ? '是' : '否';
    case 'enum': {
      if (typeof value !== 'string' || !value) return '未分类';
      const target = getType(doc, spec.enumType);
      if (!target || !hasOwnKey(target.elements, value)) return '未分类';
      return value;
    }
    case 'file':
      return typeof value === 'string' && value ? toForwardSlashes(value) : '';
    default:
      return '';
  }
}

function formatDictEntry(field: DictSpec, key: string, value: ScalarValue, doc: LoomDoc): string {
  const spec = dictValueSpec(field, key);
  const text = formatScalarValue(spec, value, doc);
  if (spec.type === 'integer' || spec.type === 'decimal') return `${key} ×${text}`;
  if (text === '') return key;
  return `${key} ${text}`;
}

/** 字段的人类可读文本（卡片 / 表格摘要）。 */
export function formatFieldValue(field: FieldDef, value: unknown, doc: LoomDoc): string {
  if (field.type === 'array') {
    if (!Array.isArray(value) || value.length === 0) return '';
    return value
      .map((item) => formatScalarValue(field.element, item as ScalarValue, doc))
      .join('、');
  }
  if (field.type === 'dict') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
    const entries = Object.entries(value as Record<string, ScalarValue>);
    if (!entries.length) return '';
    return entries
      .map(([key, DictItemValue]) => formatDictEntry(field, key, DictItemValue as ScalarValue, doc))
      .join('、');
  }
  return formatScalarValue(field, value as ScalarValue, doc);
}

/* ── 默认字段 ─────────────────────────────────────────────── */

function defaultEnumTarget(doc: LoomDoc, ownerTypeName: string): string {
  const other = doc.types.find((type) => type.name !== ownerTypeName);
  return other ? other.name : ownerTypeName;
}

/**
 * 设置界面「添加字段」时使用的默认配置。
 * 传入类型为 enum 时，目标默认选第一个不等于 `ownerTypeName` 的枚举类型。
 */
export function makeDefaultField(name: string, type: FieldType, doc: LoomDoc, ownerTypeName: string): FieldDef {
  switch (type) {
    case 'integer':
      return { ...defaultIntegerSpec(), name };
    case 'decimal':
      return { ...defaultDecimalSpec(), name };
    case 'string':
      return { ...defaultStringSpec(), name };
    case 'boolean':
      return { ...defaultBooleanSpec(), name };
    case 'enum':
      return { ...defaultEnumSpec(defaultEnumTarget(doc, ownerTypeName)), name };
    case 'file':
      return { ...defaultFileSpec(), name };
    case 'array':
      return {
        type: 'array',
        name,
        element: defaultIntegerSpec(),
        default: [],
      };
    case 'dict':
      return {
        type: 'dict',
        name,
        key: { kind: 'string' },
        value: defaultIntegerSpec(),
        valueByKey: {},
        default: {},
      };
    default:
      throw new LoomError(`未知字段类型「${String(type)}」`);
  }
}

/* ── 名称校验 ─────────────────────────────────────────────── */

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function checkDisplayName(rawName: string, label: string, maxLength: number): string | null {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) return `${label}名称不能为空`;
  if (name.length > maxLength) return `${label}名称不能超过 ${maxLength} 个字符`;
  if (CONTROL_CHAR_PATTERN.test(name)) return `${label}名称不能包含控制字符`;
  // 以名字作为普通对象键时，__proto__ 会触发原型 setter；作为数据名没有实际必要，
  // 直接拒绝，避免导入/编辑时静默丢失元素、字段或类型。
  if (name === '__proto__') return `${label}名称不能使用保留字 __proto__`;
  return null;
}

/** 元素名称校验；`editingName` 为正在改名的旧名称（重名检查时排除自身）。 */
export function validateElementName(
  doc: LoomDoc,
  typeName: string,
  rawName: string,
  editingName: string | null = null,
): string | null {
  const type = getType(doc, typeName);
  if (!type) return `枚举类型「${typeName}」不存在`;
  const basic = checkDisplayName(rawName, '元素', 60);
  if (basic) return basic;
  const name = rawName.trim();
  if (hasOwnKey(type.elements, name) && name !== editingName) {
    return `同一枚举类型下已有元素「${name}」`;
  }
  return null;
}

/** 字段名称校验；接受字段列表或枚举类型（设置弹窗里通常用草稿字段列表）。 */
export function validateFieldName(typeOrFields: EnumType | FieldDef[], rawName: string, editingName: string | null = null): string | null {
  const fields = Array.isArray(typeOrFields) ? typeOrFields : typeOrFields.fields;
  const basic = checkDisplayName(rawName, '字段', 60);
  if (basic) return basic;
  const name = rawName.trim();
  if (fields.some((field) => field.name === name && field.name !== editingName)) {
    return `同一枚举类型下已有字段「${name}」`;
  }
  return null;
}

/* ── 类型配置校验 ─────────────────────────────────────────── */

function fail(message: string): never {
  throw new LoomError(message);
}

function fieldLabel(prefix: string): string {
  return prefix ? `字段「${prefix}」` : '字段';
}

function checkKnownTargetType(
  targetName: string,
  metaName: string,
  editingTypeName: string | null,
  doc: LoomDoc,
): boolean {
  if (!targetName) return false;
  if (targetName === metaName) return true;
  if (editingTypeName !== null && targetName === editingTypeName) return true;
  return Boolean(getType(doc, targetName));
}

function elementsOfTargetForValidation(
  targetName: string,
  metaName: string,
  editingTypeName: string | null,
  doc: LoomDoc,
): Record<string, LoomElement> | null {
  const existing = getType(doc, targetName);
  if (existing) return existing.elements;
  if (targetName === metaName && editingTypeName !== null) {
    const oldType = getType(doc, editingTypeName);
    if (oldType) return oldType.elements;
  }
  return null;
}

function checkNumberInRange(
  value: unknown,
  min: number | undefined,
  max: number | undefined,
  label: string,
  integer: boolean,
): number {
  if (!isFiniteNumber(value)) fail(`${label}需要填写有效数字`);
  if (integer && !Number.isInteger(value)) fail(`${label}必须是整数`);
  if (min !== undefined && max !== undefined && min > max) fail(`${label}的取值范围下限不能大于上限`);
  if (min !== undefined && value < min) fail(`${label}不能小于 ${min}`);
  if (max !== undefined && value > max) fail(`${label}不能大于 ${max}`);
  return value;
}

function checkScalarDefault(
  spec: ScalarSpec,
  raw: unknown,
  doc: LoomDoc,
  label: string,
  targetContext?: { metaName: string; editingTypeName: string | null },
): void {
  switch (spec.type) {
    case 'integer':
      checkNumberInRange(raw, spec.min, spec.max, `${label}的默认值`, true);
      return;
    case 'decimal':
      checkNumberInRange(raw, spec.min, spec.max, `${label}的默认值`, false);
      return;
    case 'string': {
      if (typeof raw !== 'string') fail(`${label}的默认值必须是文本`);
      if (spec.maxLength !== undefined && raw.length > spec.maxLength) {
        fail(`${label}的默认值不能超过 ${spec.maxLength} 个字符`);
      }
      return;
    }
    case 'boolean':
      if (typeof raw !== 'boolean') fail(`${label}的默认值必须是布尔值`);
      return;
    case 'enum': {
      if (typeof raw !== 'string') fail(`${label}的默认值必须是目标元素名称`);
      if (raw === '') return;
      const elements = targetContext
        ? elementsOfTargetForValidation(spec.enumType, targetContext.metaName, targetContext.editingTypeName, doc)
        : getType(doc, spec.enumType)?.elements ?? null;
      if (!elements || !elements[raw]) fail(`${label}的默认值「${raw}」在目标枚举中不存在`);
      return;
    }
    case 'file': {
      if (typeof raw !== 'string') fail(`${label}的默认值必须是路径文本`);
      return;
    }
    default:
      return;
  }
}

function validateScalarSpecConfig(
  spec: ScalarSpec,
  doc: LoomDoc,
  label: string,
  targetContext: { metaName: string; editingTypeName: string | null },
): void {
  switch (spec.type) {
    case 'integer': {
      if (spec.min !== undefined && !isFiniteNumber(spec.min)) fail(`${label}的下限必须是数字`);
      if (spec.max !== undefined && !isFiniteNumber(spec.max)) fail(`${label}的上限必须是数字`);
      if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) {
        fail(`${label}的下限不能大于上限`);
      }
      if (!isFiniteNumber(spec.step) || spec.step <= 0 || !Number.isInteger(spec.step)) {
        fail(`${label}的步进必须是正整数`);
      }
      checkNumberInRange(spec.default, spec.min, spec.max, `${label}的默认值`, true);
      return;
    }
    case 'decimal': {
      if (spec.min !== undefined && !isFiniteNumber(spec.min)) fail(`${label}的下限必须是数字`);
      if (spec.max !== undefined && !isFiniteNumber(spec.max)) fail(`${label}的上限必须是数字`);
      if (spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) {
        fail(`${label}的下限不能大于上限`);
      }
      if (!isFiniteNumber(spec.sliderLeft) || !isFiniteNumber(spec.sliderRight)) {
        fail(`${label}的滑动条左右值必须是数字`);
      }
      if (spec.sliderLeft >= spec.sliderRight) fail(`${label}的滑动条左值必须小于右值`);
      if (!Array.isArray(spec.ticks)) fail(`${label}的刻度必须是数字列表`);
      for (const tick of spec.ticks) {
        if (!isFiniteNumber(tick)) fail(`${label}的刻度必须是数字`);
        if (tick <= spec.sliderLeft || tick >= spec.sliderRight) {
          fail(`${label}的刻度必须严格位于滑动条左右值之间`);
        }
      }
      // 吸附死区：刻度必须离滑动条两端至少一个死区半径，相邻刻度死区不能重叠。
      // 只校验排序副本，不改变 ticks 原数组顺序。
      const deadZone = decimalTickDeadZone(spec);
      const sortedTicks = [...spec.ticks].sort((a, b) => a - b);
      for (const tick of sortedTicks) {
        if (tick - spec.sliderLeft < deadZone - DECIMAL_TICK_DEAD_ZONE_EPSILON) {
          fail(`${label}的刻度「${formatDecimal(tick)}」与滑动条左值太近（吸附死区重叠）`);
        }
        if (spec.sliderRight - tick < deadZone - DECIMAL_TICK_DEAD_ZONE_EPSILON) {
          fail(`${label}的刻度「${formatDecimal(tick)}」与滑动条右值太近（吸附死区重叠）`);
        }
      }
      for (let index = 1; index < sortedTicks.length; index += 1) {
        const previous = sortedTicks[index - 1];
        const current = sortedTicks[index];
        if (current - previous < 2 * deadZone - DECIMAL_TICK_DEAD_ZONE_EPSILON) {
          fail(
            `${label}的刻度「${formatDecimal(current)}」与刻度「${formatDecimal(previous)}」的吸附死区重叠`,
          );
        }
      }
      if (typeof spec.snapToTicks !== 'boolean') fail(`${label}的刻度吸附开关必须是布尔值`);
      checkNumberInRange(spec.default, spec.min, spec.max, `${label}的默认值`, false);
      return;
    }
    case 'string': {
      if (typeof spec.multiline !== 'boolean') fail(`${label}的多行开关必须是布尔值`);
      if (spec.maxLength !== undefined) {
        if (!isFiniteNumber(spec.maxLength) || !Number.isInteger(spec.maxLength) || spec.maxLength < 0) {
          fail(`${label}的最长字数必须是非负整数`);
        }
      }
      checkScalarDefault(spec, spec.default, doc, label, targetContext);
      return;
    }
    case 'boolean': {
      if (typeof spec.default !== 'boolean') fail(`${label}的默认值必须是布尔值`);
      return;
    }
    case 'enum': {
      if (typeof spec.enumType !== 'string' || !spec.enumType) fail(`${label}需要选择目标枚举类型`);
      if (!checkKnownTargetType(spec.enumType, targetContext.metaName, targetContext.editingTypeName, doc)) {
        fail(`${label}的目标枚举类型「${spec.enumType}」不存在`);
      }
      if (typeof spec.autoExtend !== 'boolean') fail(`${label}的自动扩展开关必须是布尔值`);
      if (typeof spec.allowCycle !== 'boolean') fail(`${label}的允许成环开关必须是布尔值`);
      if (spec.direction !== 'in' && spec.direction !== 'out') fail(`${label}的引用方向不合法`);
      checkScalarDefault(spec, spec.default, doc, label, targetContext);
      return;
    }
    case 'file': {
      if (spec.rootMode !== 'project' && spec.rootMode !== 'custom') fail(`${label}的根目录模式不合法`);
      if (typeof spec.rootPath !== 'string') fail(`${label}的自定义根目录必须是路径文本`);
      if (spec.rootMode === 'custom') {
        if (!spec.rootPath.trim()) fail(`${label}选择自定义根目录后需要填写根目录`);
        if (!isAbsolutePath(spec.rootPath)) fail(`${label}的自定义根目录必须是绝对路径`);
      }
      if (!Array.isArray(spec.allowedExtensions)) fail(`${label}的扩展名列表不合法`);
      for (const extension of spec.allowedExtensions) {
        if (typeof extension !== 'string' || !extension.trim()) fail(`${label}的扩展名不能为空`);
        if (/[\\/]/.test(extension)) fail(`${label}的扩展名不能包含路径分隔符`);
      }
      if (typeof spec.default !== 'string') fail(`${label}的默认值必须是路径文本`);
      return;
    }
    default:
      fail(`${label}的类型不合法`);
  }
}

function validateFieldDef(
  field: FieldDef,
  doc: LoomDoc,
  metaName: string,
  editingTypeName: string | null,
): void {
  const label = fieldLabel(field.name);
  const context = { metaName, editingTypeName };
  switch (field.type) {
    case 'integer':
    case 'decimal':
    case 'string':
    case 'boolean':
    case 'enum':
    case 'file':
      validateScalarSpecConfig(field, doc, label, context);
      return;
    case 'array': {
      if (!field.element || typeof field.element !== 'object') fail(`${label}缺少数组元素类型`);
      if (field.element.type === ('array' as unknown) || field.element.type === ('dict' as unknown)) {
        fail(`${label}的数组元素只能是标量类型`);
      }
      validateScalarSpecConfig(field.element, doc, `${label}的数组元素`, context);
      if (!Array.isArray(field.default)) fail(`${label}的默认值必须是列表`);
      field.default.forEach((item, index) => {
        try {
          checkScalarDefault(field.element, item, doc, `${label}的第 ${index + 1} 项默认值`, context);
        } catch (error) {
          fail(error instanceof LoomError ? error.message : `${label}的默认值不合法`);
        }
      });
      return;
    }
    case 'dict': {
      if (!field.key || typeof field.key !== 'object') fail(`${label}缺少字典键类型`);
      if (field.key.kind !== 'string' && field.key.kind !== 'enum') fail(`${label}的字典键类型不合法`);
      if (field.key.kind === 'enum') {
        if (typeof field.key.enumType !== 'string' || !field.key.enumType) fail(`${label}需要选择字典键的目标枚举类型`);
        if (!checkKnownTargetType(field.key.enumType, metaName, editingTypeName, doc)) {
          fail(`${label}的字典键目标枚举类型「${field.key.enumType}」不存在`);
        }
        if (typeof field.key.autoExtend !== 'boolean') fail(`${label}的字典键自动扩展开关必须是布尔值`);
        if (typeof field.key.allowCycle !== 'boolean') fail(`${label}的字典键允许成环开关必须是布尔值`);
        if (field.key.direction !== 'in' && field.key.direction !== 'out') fail(`${label}的字典键引用方向不合法`);
      }
      if (!field.value || typeof field.value !== 'object') fail(`${label}缺少字典值类型`);
      if (field.value.type === ('array' as unknown) || field.value.type === ('dict' as unknown)) {
        fail(`${label}的字典值只能是标量类型`);
      }
      validateScalarSpecConfig(field.value, doc, `${label}的字典值`, context);
      if (!field.valueByKey || typeof field.valueByKey !== 'object' || Array.isArray(field.valueByKey)) {
        fail(`${label}的按键覆盖值类型配置不合法`);
      }
      const keyElements =
        field.key.kind === 'enum'
          ? elementsOfTargetForValidation(field.key.enumType, metaName, editingTypeName, doc)
          : null;
      for (const [keyName, valueSpec] of Object.entries(field.valueByKey)) {
        if (field.key.kind !== 'enum') fail(`${label}只有枚举键才能按元素覆盖值类型`);
        if (!keyName) fail(`${label}的按键覆盖值类型存在空键`);
        if (!keyElements || !keyElements[keyName]) {
          fail(`${label}的按键覆盖值类型引用了不存在的元素「${keyName}」`);
        }
        if (!valueSpec || typeof valueSpec !== 'object') fail(`${label}对「${keyName}」的值类型配置不合法`);
        if (valueSpec.type === ('array' as unknown) || valueSpec.type === ('dict' as unknown)) {
          fail(`${label}对「${keyName}」的值类型只能是标量`);
        }
        validateScalarSpecConfig(valueSpec, doc, `${label}对「${keyName}」的值类型`, context);
      }
      if (!field.default || typeof field.default !== 'object' || Array.isArray(field.default)) {
        fail(`${label}的默认值必须是键值表`);
      }
      for (const [keyName, defaultValue] of Object.entries(field.default)) {
        if (!keyName) fail(`${label}的默认值存在空键`);
        if (field.key.kind === 'enum' && (!keyElements || !keyElements[keyName])) {
          fail(`${label}的默认值键「${keyName}」在目标枚举中不存在`);
        }
        const valueSpec = dictValueSpec(field, keyName);
        checkScalarDefault(valueSpec, defaultValue, doc, `${label}的默认值「${keyName}」`, context);
      }
      return;
    }
    default:
      fail(`${label}的类型不合法`);
  }
}

/**
 * 校验一个枚举类型的完整配置（不含元素值与 builtin 标记）。
 * 非法时抛带中文原因的 LoomError；成功时返回 void。
 */
export function validateEnumTypeMeta(doc: LoomDoc, meta: EnumTypeMeta, editingTypeName: string | null): void {
  if (!meta || typeof meta !== 'object') fail('枚举类型配置不合法');
  const basic = checkDisplayName(String(meta.name ?? ''), '枚举类型', 60);
  if (basic) fail(basic);
  const name = meta.name.trim();

  const editingType = editingTypeName !== null ? getType(doc, editingTypeName) : undefined;
  if (editingType?.builtin && name !== editingTypeName) fail('内置枚举类型不能改名');
  if (doc.types.some((type) => type.name === name && type.name !== editingTypeName)) {
    fail(`已有同名枚举类型「${name}」`);
  }
  if (typeof meta.card !== 'boolean') fail('枚举类型的卡片显示开关必须是布尔值');
  if (!Array.isArray(meta.fields)) fail('枚举类型的字段列表不合法');
  if (!Array.isArray(meta.cardFields)) fail('枚举类型的卡片显示字段列表不合法');

  const seen = new Set<string>();
  for (const field of meta.fields) {
    if (!field || typeof field !== 'object') fail('字段配置不合法');
    const basicField = checkDisplayName(String(field.name ?? ''), '字段', 60);
    if (basicField) fail(basicField);
    const fieldName = field.name.trim();
    if (seen.has(fieldName)) fail(`同一枚举类型下已有字段「${fieldName}」`);
    seen.add(fieldName);
    if (!FIELD_TYPES.includes(field.type)) fail(`字段「${fieldName}」的类型不合法`);
    validateFieldDef(field, doc, name, editingTypeName);
  }

  // 内置必需枚举字段的目标枚举类型锁定不可改（其配置如 autoExtend / allowCycle / default 可调）。
  if (editingTypeName !== null && isBuiltinTypeName(editingTypeName)) {
    const canonical = createBuiltinType(editingTypeName);
    for (const canonicalField of canonical?.fields ?? []) {
      if (!canonicalField.required || canonicalField.type !== 'enum') continue;
      const nextField = meta.fields.find((field) => field && field.name.trim() === canonicalField.name);
      if (nextField && nextField.type === 'enum' && nextField.enumType !== canonicalField.enumType) {
        fail(`内置字段「${canonicalField.name}」不能改变目标枚举类型`);
      }
    }
  }

  for (const cardField of meta.cardFields) {
    if (typeof cardField !== 'string' || !seen.has(cardField)) {
      fail(`卡片显示字段「${String(cardField)}」不存在`);
    }
  }
}

/**
 * 字段增删改后确定卡片显示字段：
 * 以 `nextMeta.cardFields` 为准，过滤已删除/未知字段并去重；若调用方没有提供
 * `cardFields`（运行时缺省），则回退保留旧卡片字段中仍然存在的部分。
 */
export function inferCardFieldsAfterChange(oldType: EnumType, nextMeta: EnumTypeMeta): string[] {
  const valid = new Set(nextMeta.fields.map((field) => field.name));
  const source = Array.isArray(nextMeta.cardFields) ? nextMeta.cardFields : oldType.cardFields ?? [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of source) {
    if (typeof name !== 'string' || !valid.has(name) || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

/* ── 供其它 core 模块复用的内部工具（也是稳定导出） ─────── */

/** 深拷贝字段（避免配置对象在模式与草稿之间共享引用）。 */
export function copyFieldDef(field: FieldDef): FieldDef {
  return cloneField(field);
}

/** 深拷贝标量配置。 */
export function copyScalarSpec(spec: ScalarSpec): ScalarSpec {
  return cloneSpec(spec);
}

/** 获取内置字段名列表（用于修复 / 清理）。 */
export function builtinFieldNames(typeName: string): string[] {
  return builtinFieldsFor(typeName).map((field) => field.name);
}

/** 内置类型默认卡片字段。 */
export function builtinCardFields(typeName: string): string[] {
  return builtinCardFieldsFor(typeName);
}

/** 该类型名是否是六个内置类型之一。 */
export function isBuiltinTypeName(typeName: string): boolean {
  return BUILTIN_TYPE_NAMES.includes(typeName);
}

/** 生成一份内置类型定义（供 repair 使用）。 */
export function createBuiltinType(typeName: string): EnumType | null {
  if (!isBuiltinTypeName(typeName)) return null;
  return {
    name: typeName,
    builtin: true,
    card: PRIMARY_TYPE_NAMES.includes(typeName),
    cardFields: builtinCardFieldsFor(typeName),
    fields: builtinFieldsFor(typeName),
    elements: {},
    elementOrder: [],
  };
}
