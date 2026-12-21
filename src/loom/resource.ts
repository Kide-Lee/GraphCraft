import {
  BUILDING_TYPE,
  ITEM_TYPE,
  RECIPE_TYPE,
  getField,
  getType,
  orderedElementNames,
} from './schema';
import type { EnumType, LoomDoc } from './types';

/**
 * 资源库的「大类 → 小类」映射。
 *
 * v3 起资源库大类不再写死：`doc.types` 中 `primary === true` 的类型就是大类，
 * 顺序沿用 doc.types 的顺序（可在左栏拖拽调整）。
 *
 * 大类的小类字段（selector）：
 * - 内置物品 / 配方 / 建筑：分类枚举字段 物品类型 / 配方类型 / 建筑类型（保持 v2 现状）；
 * - 自定义 primary 类型：字段名为「类型」的 enum 字段，目标枚举即小类来源；
 * - 没有「类型」字段的自定义 primary：没有小类，小类列表只显示「全部」与「未分类」。
 *
 * 非 primary 的类型（含自定义枚举类型）不进入资源库大类，仍在「枚举」列表中管理。
 *
 * 注意：`RESOURCE_BIG_TYPES` 仅为兼容旧调用保留，不再是唯一真源；
 * 需要当前大类列表请使用 `resourceBigTypes(doc)`。
 */
export const RESOURCE_BIG_TYPES = [ITEM_TYPE, RECIPE_TYPE, BUILDING_TYPE] as const;

export interface ResourceClassifier {
  /** 大类上用于小类分类的字段名。 */
  fieldName: string;
  /** 分类枚举类型名。 */
  enumTypeName: string;
}

const RESOURCE_CLASSIFIERS: Record<string, ResourceClassifier> = {
  [ITEM_TYPE]: { fieldName: '物品类型', enumTypeName: '物品类型' },
  [RECIPE_TYPE]: { fieldName: '配方类型', enumTypeName: '配方类型' },
  [BUILDING_TYPE]: { fieldName: '建筑类型', enumTypeName: '建筑类型' },
};

/** 自定义 primary 类型约定的分类字段名。 */
export const RESOURCE_CATEGORY_FIELD_NAME = '类型';

/** 「全部」伪小类：不筛选。 */
export const RESOURCE_ALL_KEY = '__all__';
/** 「未分类」伪小类：分类字段为空或指向已不存在的小类。 */
export const RESOURCE_NONE_KEY = '__none__';

export type ResourceSubcategoryKind = 'all' | 'sub' | 'none';

export interface ResourceSubcategory {
  key: string;
  label: string;
  count: number;
  kind: ResourceSubcategoryKind;
}

/**
 * 该类型是否是资源库大类（primary）。
 *
 * 旧工程里 `type.primary` 可能缺失：内置 物品 / 配方 / 建筑 视为 primary，
 * 其它类型视为非 primary。显式写了 `primary: false` 的类型（例如用户把内置
 * 大类从资源库移除）以显式值为准。
 */
function isPrimaryType(type: EnumType): boolean {
  const raw: unknown = (type as { primary?: unknown }).primary;
  if (typeof raw === 'boolean') return raw;
  return (
    type.name === ITEM_TYPE || type.name === RECIPE_TYPE || type.name === BUILDING_TYPE
  );
}

/** 当前文档的全部资源库大类（按 doc.types 顺序过滤 primary）。 */
export function resourceBigTypes(doc: LoomDoc): EnumType[] {
  return doc.types.filter((type) => isPrimaryType(type));
}

/** 该类型名是否是当前文档的资源库大类。 */
export function isResourceBigType(doc: LoomDoc, typeName: string | null | undefined): boolean {
  if (!typeName) return false;
  const type = getType(doc, typeName);
  return Boolean(type && isPrimaryType(type));
}

/**
 * 大类的小类分类器：
 * - 内置 物品 / 配方 / 建筑 → 固定的分类字段 / 枚举类型；
 * - 自定义 primary → 字段「类型」的目标枚举；没有该字段时返回 null；
 * - 非 primary 或类型不存在 → null。
 */
export function resourceClassifierFor(
  doc: LoomDoc,
  typeName: string | null | undefined,
): ResourceClassifier | null {
  if (!typeName) return null;
  const type = getType(doc, typeName);
  if (!type || !isPrimaryType(type)) return null;
  const builtin = RESOURCE_CLASSIFIERS[typeName];
  if (builtin) return builtin;
  const field = getField(type, RESOURCE_CATEGORY_FIELD_NAME);
  if (!field || field.type !== 'enum') return null;
  return { fieldName: field.name, enumTypeName: field.enumType };
}

/**
 * 读取多语言字段值里的分类名（旧数据 / 非多语言字段直接是字符串）。
 * 只用于分类判断，取不到就当作空。
 */
function categoryValueOf(raw: unknown, doc: LoomDoc): string | null {
  if (typeof raw === 'string') return raw || null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const language = doc.localization?.displayLanguage;
  const candidates: string[] = [];
  if (language) candidates.push(language);
  for (const lang of doc.localization?.languages ?? []) {
    if (lang) candidates.push(lang);
  }
  for (const key of Object.keys(record)) candidates.push(key);
  for (const lang of candidates) {
    const value = record[lang];
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

/**
 * 读取大类元素的小类值：
 * - 返回分类枚举中真实存在的元素名；
 * - 空值、非字符串、目标枚举不存在或值已失效 → null（显示为「未分类」）。
 */
export function resourceElementCategory(
  doc: LoomDoc,
  bigTypeName: string,
  elementName: string,
): string | null {
  const classifier = resourceClassifierFor(doc, bigTypeName);
  if (!classifier) return null;
  const bigType = getType(doc, bigTypeName);
  if (!bigType || !Object.prototype.hasOwnProperty.call(bigType.elements, elementName)) return null;
  const field = getField(bigType, classifier.fieldName);
  if (!field || field.type !== 'enum') return null;
  const raw = bigType.elements[elementName].values[field.name];
  const category = categoryValueOf(raw, doc);
  if (!category) return null;
  const categoryType = getType(doc, classifier.enumTypeName);
  if (!categoryType) return null;
  return Object.prototype.hasOwnProperty.call(categoryType.elements, category) ? category : null;
}

/** 大类下的全部元素名，保持稳定元素顺序。 */
export function resourceElementNames(doc: LoomDoc, bigTypeName: string): string[] {
  const type = getType(doc, bigTypeName);
  return type ? orderedElementNames(type) : [];
}

/** 小类列表：全部 → 各真实小类（保持分类枚举顺序，含 0 个元素的小类）→ 未分类（仅确有未分类元素时）。 */
export function resourceSubcategories(doc: LoomDoc, bigTypeName: string): ResourceSubcategory[] {
  const classifier = resourceClassifierFor(doc, bigTypeName);
  const elements = resourceElementNames(doc, bigTypeName);
  const counts = new Map<string, number>();
  let uncategorized = 0;
  for (const name of elements) {
    const category = resourceElementCategory(doc, bigTypeName, name);
    if (!category) {
      uncategorized += 1;
      continue;
    }
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }

  const result: ResourceSubcategory[] = [
    { key: RESOURCE_ALL_KEY, label: '全部', count: elements.length, kind: 'all' },
  ];

  const categoryType = classifier ? getType(doc, classifier.enumTypeName) : undefined;
  if (categoryType) {
    for (const name of orderedElementNames(categoryType)) {
      result.push({ key: name, label: name, count: counts.get(name) ?? 0, kind: 'sub' });
    }
  }

  if (uncategorized > 0) {
    result.push({ key: RESOURCE_NONE_KEY, label: '未分类', count: uncategorized, kind: 'none' });
  }
  return result;
}

export function isResourceElementInSubcategory(
  doc: LoomDoc,
  bigTypeName: string,
  elementName: string,
  subcategoryKey: string,
): boolean {
  if (subcategoryKey === RESOURCE_ALL_KEY) return true;
  const category = resourceElementCategory(doc, bigTypeName, elementName);
  if (subcategoryKey === RESOURCE_NONE_KEY) return category === null;
  return category === subcategoryKey;
}

/** 按小类过滤后的元素名（保持稳定元素顺序）。 */
export function resourceElementsInSubcategory(
  doc: LoomDoc,
  bigTypeName: string,
  subcategoryKey: string,
): string[] {
  return resourceElementNames(doc, bigTypeName).filter((name) =>
    isResourceElementInSubcategory(doc, bigTypeName, name, subcategoryKey),
  );
}
