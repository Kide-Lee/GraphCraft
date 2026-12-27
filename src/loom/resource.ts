import {
  BUILDING_TYPE,
  ITEM_TYPE,
  RECIPE_TYPE,
  choiceOptionDisplayFor,
  getField,
  getType,
  hasPrimaryCategoryField,
  localizedValueFor,
  orderedElementNames,
  selectedEnumNames,
} from './schema';
import {
  addEnumOption,
  removeEnumOption,
  renameEnumOption,
  reorderEnumOptions,
} from './document';
import {
  LoomError,
  type EditorSnapshot,
  type EnumType,
  type FieldDef,
  type LoomDoc,
  type MutationResult,
} from './types';

/**
 * 资源库的「大类 → 小类」映射。
 *
 * - 大类：`doc.types` 中 `primary === true` 的类型（内置 物品 / 配方 / 建筑 可先移除再加回），
 *   顺序沿用 doc.types 的顺序（可在左栏拖拽调整）。
 * - 小类：大类上「资源分类字段」的**自定义选项**（字段级 inline 单选 enum 的 options）。
 *   不再存在独立的分类枚举类型 / 分类枚举元素：
 *   - 内置物品 / 配方 / 建筑：分类字段分别是 物品类型 / 配方类型 / 建筑类型；
 *   - 自定义 primary 类型：字段名为「类型」，由核心在创建 / 更新类型时自动补成 inline 单选。
 * - 分类选项的新增 / 改名 / 删除 / 排序，就是对 primary 类型分类字段 options 的编辑；
 *   元素里保存的仍是选项名称（字符串），改名会同步所有元素值。
 * - 每个大类的小类列表末尾固定有「配置」入口：只展示未分类元素（空值 / 值已失效），
 *   不可当作真实分类编辑。没有分类字段时它仍存在，且此时所有元素都算未分类。
 *
 * 注意：`RESOURCE_BIG_TYPES` 仅为兼容旧调用保留，不再是唯一真源；
 * 需要当前大类列表请使用 `resourceBigTypes(doc)`。
 */
export const RESOURCE_BIG_TYPES = [ITEM_TYPE, RECIPE_TYPE, BUILDING_TYPE] as const;

export interface ResourceClassifier {
  /** 大类上用于小类分类的字段名。 */
  fieldName: string;
  /** 分类字段的自定义选项（有序副本）；即小类列表（真实小类）。 */
  options: string[];
}

/** 自定义 primary 类型约定的分类字段名。 */
export const RESOURCE_CATEGORY_FIELD_NAME = '类型';

/**
 * 「配置」伪小类的 key（沿用旧「未分类」入口的字符串保持数据/调用兼容）：
 * 只匹配分类字段为空或指向已不存在小类（未分类）的元素。该入口固定存在。
 */
export const RESOURCE_CONFIG_KEY = '__none__';

export type ResourceSubcategoryKind = 'sub' | 'config';

export interface ResourceSubcategory {
  key: string;
  label: string;
  count: number;
  kind: ResourceSubcategoryKind;
}

/**
 * 该类型是否是资源库大类（primary）。
 *
 * 显式写了 `primary: false` 的类型（例如用户把内置大类从资源库移除）以显式值为准；
 * 旧数据里 `type.primary` 缺失时，内置 物品 / 配方 / 建筑 视为 primary。
 */
function isPrimaryType(type: EnumType): boolean {
  return hasPrimaryCategoryField(type);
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
 * 取某个类型的资源分类字段定义：
 * - 只有资源库大类（primary）才有分类字段；
 * - 内置 物品 / 配方 / 建筑 分别对应 物品类型 / 配方类型 / 建筑类型；
 * - 自定义 primary 对应字段「类型」；
 * - 该字段必须是 inline 单选 enum，否则视为没有分类字段（不会把引用资源当作小类来源）。
 */
export function resourceCategoryField(type: EnumType | null | undefined): FieldDef | null {
  if (!type || !hasPrimaryCategoryField(type)) return null;
  return getField(type, '类型') ?? null;
}

/**
 * 某个字段是否是所在类型的资源分类字段（供设置面板等 UI 判定：锁定来源与单选）。
 * 不看当前字段值是否已规范化为 inline 单选，只看「类型 + 字段名」是否属于分类字段位。
 */
export function isResourceCategoryField(
  type: EnumType | null | undefined,
  fieldName: string,
): boolean {
  return Boolean(type && fieldName === '类型' && hasPrimaryCategoryField(type));
}

/**
 * 大类的分类器（分类字段名 + 自定义选项列表）：
 * - 分类字段必须是 inline 单选 enum；
 * - 非 primary、类型不存在或没有合格分类字段时返回 null。
 */
export function resourceClassifierFor(
  doc: LoomDoc,
  typeName: string | null | undefined,
): ResourceClassifier | null {
  if (!typeName) return null;
  const type = getType(doc, typeName);
  const field = resourceCategoryField(type);
  if (!field || field.type !== 'enum') return null;
  return { fieldName: field.name, options: [...field.options] };
}

/** 大类下的全部元素名，保持稳定元素顺序。 */
export function resourceElementNames(doc: LoomDoc, bigTypeName: string): string[] {
  const type = getType(doc, bigTypeName);
  return type ? orderedElementNames(type) : [];
}

/**
 * 读取大类元素的小类值：
 * - 返回当前分类字段 options 中真实存在的选项名；
 * - 空值、非字符串、分类字段不存在或值已失效（不在 options 中）→ null（显示为「未分类」）；
 * - 多语言分类字段取显示语言下的值；多选值不合法（分类必须是单选）时也视为未分类。
 */
export function resourceElementCategory(
  doc: LoomDoc,
  bigTypeName: string,
  elementName: string,
): string | null {
  const bigType = getType(doc, bigTypeName);
  if (!bigType || !Object.prototype.hasOwnProperty.call(bigType.elements, elementName)) return null;
  const field = resourceCategoryField(bigType);
  if (!field || field.type !== 'enum') return null;
  const raw = bigType.elements[elementName].values[field.name];
  const plain = localizedValueFor(field, raw, doc);
  const names = selectedEnumNames(field, plain, doc);
  return names[0] ?? null;
}

/**
 * 小类列表：各真实小类（保持分类字段 options 顺序，含 0 个元素的小类）→ 末尾固定「配置」。
 * 「配置」的 count 是未分类元素数，可以为 0；无真实小类时它是唯一项。
 */
export function resourceSubcategories(doc: LoomDoc, bigTypeName: string): ResourceSubcategory[] {
  const elements = resourceElementNames(doc, bigTypeName);
  const classifier = resourceClassifierFor(doc, bigTypeName);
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

  const result: ResourceSubcategory[] = [];

  if (classifier) {
    for (const name of classifier.options) {
      result.push({ key: name, label: name, count: counts.get(name) ?? 0, kind: 'sub' });
    }
  }

  result.push({ key: RESOURCE_CONFIG_KEY, label: '配置', count: uncategorized, kind: 'config' });
  return result;
}

/**
 * 小类选项的显示名（只影响显示，不改 key / label 语义）：
 * 取大类分类字段对应选项的当前语言译文（选项键 → displayLanguage → 选项键回退）。
 */
export function resourceCategoryLabelFor(
  doc: LoomDoc,
  bigTypeName: string | null | undefined,
  category: string,
  language?: string,
): string {
  if (!bigTypeName) return category;
  const type = getType(doc, bigTypeName);
  const field = resourceCategoryField(type);
  if (!type || !field || field.type !== 'enum') return category;
  return choiceOptionDisplayFor(field, category, doc, language);
}

/** 当前大类的「配置」是否为空（没有未分类元素，包括空类型）。类型不存在时也视为空。 */
export function configHasNoElements(doc: LoomDoc, bigTypeName: string): boolean {
  return resourceElementsInSubcategory(doc, bigTypeName, RESOURCE_CONFIG_KEY).length === 0;
}

export function isResourceElementInSubcategory(
  doc: LoomDoc,
  bigTypeName: string,
  elementName: string,
  subcategoryKey: string,
): boolean {
  const type = getType(doc, bigTypeName);
  if (!type || !Object.prototype.hasOwnProperty.call(type.elements, elementName)) return false;
  const category = resourceElementCategory(doc, bigTypeName, elementName);
  if (subcategoryKey === RESOURCE_CONFIG_KEY) return category === null;
  // 真实小类只匹配当前有效选项；未知 key（以及旧的 `__all__`）不匹配任何元素。
  return category !== null && category === subcategoryKey;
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

/* ── 小类（分类字段选项）的新增 / 改名 / 删除 / 排序 ─────────── */

/** 分类选项操作结果：category 为新增 / 改名后的选项名（方便 UI 立即选中）。 */
export interface ResourceCategoryResult extends MutationResult {
  category?: string;
}

/** 分类选项最大长度（与左栏行内改名输入框的 maxLength 一致）。 */
const MAX_CATEGORY_LENGTH = 40;

function requireClassifier(doc: LoomDoc, bigTypeName: string): { type: EnumType; classifier: ResourceClassifier } {
  const type = getType(doc, bigTypeName);
  if (!type || !isPrimaryType(type)) {
    throw new LoomError(`「${bigTypeName}」不是资源库大类`);
  }
  const classifier = resourceClassifierFor(doc, bigTypeName);
  if (!classifier) {
    throw new LoomError(`「${bigTypeName}」没有可用的资源分类字段（需要内联单选）`);
  }
  return { type, classifier };
}

function normalizeCategoryName(raw: string, label: string): string {
  const name = raw.trim();
  if (!name) throw new LoomError(`${label}不能为空`);
  if (name.length > MAX_CATEGORY_LENGTH) {
    throw new LoomError(`${label}不能超过 40 个字符`);
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new LoomError(`${label}不能包含控制字符`);
  }
  return name;
}

/** 在已有小类名之外生成「新小类」「新小类 2」… 供左栏「新增」使用。 */
export function suggestResourceCategoryName(options: readonly string[], base = '新小类'): string {
  const stem = base.trim() || '新小类';
  if (!options.includes(stem)) return stem;
  for (let index = 2; index < 100000; index += 1) {
    const suffix = ` ${index}`;
    const candidate = `${stem.slice(0, Math.max(1, MAX_CATEGORY_LENGTH - suffix.length))}${suffix}`;
    if (!options.includes(candidate)) return candidate;
  }
  return `${stem.slice(0, 20)} ${Date.now()}`;
}

/** 统计当前大类有多少个元素 / 默认值仍在使用某个小类选项（用于删除保护提示）。 */
export function countResourceCategoryUses(
  doc: LoomDoc,
  bigTypeName: string,
  option: string,
): number {
  const type = getType(doc, bigTypeName);
  const field = resourceCategoryField(type);
  if (!type || !field || field.type !== 'enum') return 0;
  let count = 0;
  for (const name of orderedElementNames(type)) {
    const raw = type.elements[name].values[field.name];
    const plain = localizedValueFor(field, raw, doc);
    if (selectedEnumNames(field, plain, doc).includes(option)) count += 1;
  }
  const defaultPlain = localizedValueFor(field, field.default, doc);
  if (selectedEnumNames(field, defaultPlain, doc).includes(option)) count += 1;
  return count;
}

/**
 * 新建小类：向大类分类字段的 options 追加一个内联选项。
 * 不传 name 时自动取「新小类」「新小类 2」…；返回的 category 是最终选项名。
 */
export function addResourceCategory(
  state: EditorSnapshot,
  bigTypeName: string,
  name?: string,
): ResourceCategoryResult {
  const { classifier } = requireClassifier(state.doc, bigTypeName);
  const finalName =
    name === undefined
      ? suggestResourceCategoryName(classifier.options)
      : normalizeCategoryName(name, '小类名称');
  if (classifier.options.includes(finalName)) {
    throw new LoomError(`小类「${finalName}」已存在`);
  }
  const result = addEnumOption(state, bigTypeName, classifier.fieldName, finalName);
  return { ...result, category: finalName };
}

/**
 * 重命名小类：改名分类字段的 options，并由核心同步该字段下所有元素值（含多选数组 / 多语言）
 * 与字段默认值，保证已有分类不丢失。
 */
export function renameResourceCategory(
  state: EditorSnapshot,
  bigTypeName: string,
  from: string,
  to: string,
): ResourceCategoryResult {
  const { classifier } = requireClassifier(state.doc, bigTypeName);
  if (!classifier.options.includes(from)) {
    throw new LoomError(`小类「${from}」不存在`);
  }
  const nextName = normalizeCategoryName(to, '小类名称');
  if (nextName === from) return { state, category: from };
  if (classifier.options.includes(nextName)) {
    throw new LoomError(`小类「${nextName}」已存在`);
  }
  const result = renameEnumOption(state, bigTypeName, classifier.fieldName, from, nextName);
  return { ...result, category: nextName };
}

/**
 * 删除小类：仍被元素值 / 字段默认值使用时拒绝并抛出中文原因（不静默丢值）；
 * 未被使用时从分类字段 options 移除。
 */
export function deleteResourceCategory(
  state: EditorSnapshot,
  bigTypeName: string,
  option: string,
): MutationResult {
  const { classifier } = requireClassifier(state.doc, bigTypeName);
  if (!classifier.options.includes(option)) {
    throw new LoomError(`小类「${option}」不存在`);
  }
  const uses = countResourceCategoryUses(state.doc, bigTypeName, option);
  if (uses > 0) {
    throw new LoomError(`小类「${option}」仍被 ${uses} 处引用，先移除引用再删除`);
  }
  return removeEnumOption(state, bigTypeName, classifier.fieldName, option);
}

/**
 * 调整小类顺序：orderedNames 必须是当前分类字段 options 的完整排列
 * （只重排 options，不改任何元素值；不存在的名字 / 缺漏 / 重复都会拒绝）。
 */
export function reorderResourceCategories(
  state: EditorSnapshot,
  bigTypeName: string,
  orderedNames: string[],
): MutationResult {
  const { classifier } = requireClassifier(state.doc, bigTypeName);
  const current = classifier.options;
  const sameSet =
    orderedNames.length === current.length &&
    new Set(orderedNames).size === orderedNames.length &&
    orderedNames.every((name) => current.includes(name));
  if (!sameSet) {
    throw new LoomError('小类顺序无效：必须是现有小类的完整排列');
  }
  if (orderedNames.every((name, index) => name === current[index])) {
    return { state };
  }
  return reorderEnumOptions(state, bigTypeName, classifier.fieldName, orderedNames);
}
