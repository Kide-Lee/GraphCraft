import {
  BUILDING_TYPE,
  ITEM_TYPE,
  RECIPE_TYPE,
  getField,
  getType,
  orderedElementNames,
} from './schema';
import type { LoomDoc } from './types';

/**
 * 资源库的「大类 → 小类」映射。
 *
 * - 物品 / 配方 / 建筑是资源库大类；
 * - 它们各自有一个内置的分类枚举字段：物品类型 / 配方类型 / 建筑类型；
 * - 该分类枚举里的元素（矿物、金属、采集、冶炼……）就是大类下的小类。
 *
 * 自定义枚举类型（包括可作卡片的自定义类型）不进入资源库大类，仍在「枚举」列表中管理。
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

export function isResourceBigType(typeName: string | null | undefined): boolean {
  return Boolean(typeName && RESOURCE_CLASSIFIERS[typeName]);
}

export function resourceClassifierFor(typeName: string | null | undefined): ResourceClassifier | null {
  if (!typeName) return null;
  return RESOURCE_CLASSIFIERS[typeName] ?? null;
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
  const classifier = resourceClassifierFor(bigTypeName);
  if (!classifier) return null;
  const bigType = getType(doc, bigTypeName);
  if (!bigType || !Object.prototype.hasOwnProperty.call(bigType.elements, elementName)) return null;
  const field = getField(bigType, classifier.fieldName);
  if (!field || field.type !== 'enum') return null;
  const raw = bigType.elements[elementName].values[field.name];
  if (typeof raw !== 'string' || raw === '') return null;
  const categoryType = getType(doc, classifier.enumTypeName);
  if (!categoryType) return null;
  return Object.prototype.hasOwnProperty.call(categoryType.elements, raw) ? raw : null;
}

/** 大类下的全部元素名，保持稳定元素顺序。 */
export function resourceElementNames(doc: LoomDoc, bigTypeName: string): string[] {
  const type = getType(doc, bigTypeName);
  return type ? orderedElementNames(type) : [];
}

/** 小类列表：全部 → 各真实小类（保持分类枚举顺序，含 0 个元素的小类）→ 未分类（仅确有未分类元素时）。 */
export function resourceSubcategories(doc: LoomDoc, bigTypeName: string): ResourceSubcategory[] {
  const classifier = resourceClassifierFor(bigTypeName);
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
