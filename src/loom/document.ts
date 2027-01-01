/**
 * 文档与编辑器操作（core-data）。
 *
 * 所有导出函数都是不可变的：输入 EditorSnapshot / LoomDoc，返回新的快照；
 * 非法操作抛 LoomError（中文原因，供 UI 直接 toast）。
 */

import {
  LoomError,
  containerMemberKey,
  elementRefKey,
  isContainerMemberRef,
  isElementVisibleOnSheet,
  isTypeVisibleOnSheet,
  sameElementRef,
  type AnchorPoint,
  type AmbiguousPair,
  type ArrowAnchorPair,
  type ArrowAnchors,
  type ArraySpec,
  type CardStyle,
  type ContainerMemberRef,
  type ContainerPatch,
  type ContainerState,
  type DecimalSpec,
  type DictKeySpec,
  type DictSpec,
  type EditorSnapshot,
  type ElementPositionUpdate,
  type ElementRef,
  type EnumSpec,
  type EnumType,
  type EnumTypeMeta,
  type FieldDef,
  type FieldValue,
  type FieldType,
  type FileSpec,
  type IconRef,
  type IntegerSpec,
  type LayoutState,
  type LocalizationConfig,
  type LoomDoc,
  type LoomElement,
  type LocalizedValue,
  type MutationResult,
  type OptionLabelMap,
  type OptionRenameHint,
  type Point,
  type ReferenceArrow,
  type Rect,
  type ReferenceDirection,
  type ReferenceGraph,
  type ReferenceKind,
  type ReferenceWrite,
  type ScalarSpec,
  type ScalarType,
  type ScalarValue,
  type ShapeKind,
  type ShapePatch,
  type ShapeState,
  type SheetMeta,
  type StringSpec,
  type TextBoxPatch,
  type TextBoxState,
  type TablePatch,
  type TableState,
  type UIState,
  type Vector3Spec,
  type Vector3Value,
} from './types';
export type { ContainerPatch, ShapePatch, TextBoxPatch } from './types';
import {
  BUILTIN_TYPE_NAMES,
  CARD_STYLE_LIMITS,
  CLASSIFIER_FIELD_NAME,
  DEFAULT_COLOR_SWATCHES,
  DEFAULT_LOCALIZATION,
  FIELD_TYPES,
  LEGACY_BUILTIN_CATEGORY_FIELDS,
  SCALAR_TYPES,
  TABLE_SIZE_LIMITS,
  builtinCardFields,
  builtinTypeIcon,
  checkElementLabelText,
  checkChoiceOptionText,
  copyFieldDef,
  copyScalarSpec,
  createBlankDoc,
  createBuiltinType,
  dictValueSpec,
  ensureFieldLocalized,
  enumOptionNames,
  fieldDefaultValue,
  fieldLanguageCodes,
  formatScalarValue,
  getElement,
  getField,
  getType,
  hasPrimaryCategoryField,
  inferCardFieldsAfterChange,
  isBuiltinTypeName,
  isValidColorString,
  isLocalizedField,
  isLocalizedFieldValue,
  isLocalizedValue,
  isScalarField,
  localizedValueFor,
  makeInlineEnumSpec,
  normalizeCardStyle,
  normalizeChoiceOptions,
  normalizeFieldValue,
  normalizeIconRef,
  normalizeLocalization,
  normalizeElementLabels,
  normalizeOptionLabels,
  normalizeScalarValue,
  orderedElementNames,
  removeOptionLabelsKey,
  renameOptionLabelsKey,
  scalarDefaultValue,
  selectedEnumNames,
  setElementLabel,
  validateElementName,
  validateEnumTypeMeta,
  withLocalizedValue,
} from './schema';
import { normalizeColor } from './color';
import { isAbsolutePath, joinPath, normalizePath, relativePath, toForwardSlashes } from './paths';
import {
  CONTAINER_LIMITS,
  CONTAINER_SIZE,
  CONTAINER_TITLE_MAX_LENGTH,
  DEFAULT_SHAPE_FILL,
  DEFAULT_SHAPE_STROKE,
  DEFAULT_SHAPE_STROKE_WIDTH,
  SHAPE_LIMITS,
  SHAPE_SIZE,
  SHAPE_STROKE_WIDTH_LIMITS,
  TEXT_BOX_LIMITS,
  TEXT_BOX_SIZE,
  clampAnchorToRect,
  centerInsideRect,
  cleanContainerMembers,
  containerAssignableMembers,
  containerMemberAssignableRect,
  containerMemberExists,
  containerMemberParticipates,
  containerMemberRect,
  containerOwnerForRect,
  containerVisualRect,
  dedupeContainerMembers,
  docReferenceArrowEndpoints,
  elementRect,
  isShapeKind,
  isValidShapeColor,
  migrateLegacyContainerMembers,
  normalizeArrowAnchors,
  sameArrowAnchors,
  type ReferenceArrowEndpoints,
} from './geometry';
import {
  collapsedProxyAnchorIdMap,
  collapsedProxyIdsForRetention,
  isCollapsedProxyArrowId,
  projectCollapsedArrows,
} from './containerArrows';
import { SHAPE_SVG_MAX_LENGTH, readShapeSvgStyle, restyleShapeSvg } from './shapeSvgCore';

/* ── 通用小工具 ───────────────────────────────────────────── */

function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clonePlain(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      setOwnKey(out, key, clonePlain(item));
    }
    return out as T;
  }
  return value;
}

function hasOwnKey(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

/** 用户可控名字可能等于 `__proto__`：用 defineProperty 建自有属性，避免改到原型。 */
function setOwnKey(target: Record<string, unknown>, key: string, value: unknown): void {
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

/** 写入字典记录：键可为 `__proto__` / `toString` 等任意用户键名，始终作为自有属性。 */
function setScalarKey(record: Record<string, ScalarValue>, key: string, value: unknown): void {
  setOwnKey(record as unknown as Record<string, unknown>, key, value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function finitePoint(point: unknown): Point | null {
  if (!isPlainObject(point)) return null;
  const x = finiteNumber(point.x);
  const y = finiteNumber(point.y);
  if (x === undefined || y === undefined) return null;
  return { x, y };
}

/** 生成短 id（标签页 / 表格 / 箭头等）。浏览器与 Node 都可用。 */
export function uid(prefix = 'id'): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `${prefix}_${cryptoObj.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}`;
}

export const createId = uid;

/* ── 初始状态 / 标签页 ────────────────────────────────────── */

function makeSheet(name: string): SheetMeta {
  return {
    id: uid('s'),
    name,
    hiddenTypes: [],
    visible: {},
    positions: {},
    tables: [],
    textBoxes: [],
    containers: [],
    shapes: [],
  };
}

export function createSheet(name = '画布页'): SheetMeta {
  return makeSheet(name);
}

export function createBlankEditorSnapshot(): EditorSnapshot {
  return {
    doc: createBlankDoc(),
    layout: {
      sheets: [makeSheet('画布页 1')],
      // 空白工程默认收起左栏：Rail 收起时显示 物品 / 配方 / 建筑 / 枚举 四个入口，
      // 空状态按钮不会被侧栏遮罩挡住。
      ui: { sidebarOpen: false, railOpen: false, activeType: null },
    },
  };
}

export function getActiveSheet(state: EditorSnapshot): SheetMeta {
  const sheet = state.layout.sheets[0];
  if (!sheet) throw new LoomError('至少保留一个标签页');
  return sheet;
}

export function isVisibleOnSheet(sheet: SheetMeta, ref: ElementRef): boolean {
  return isTypeVisibleOnSheet(sheet, ref.type) && isElementVisibleOnSheet(sheet, ref);
}

function requireSheet(state: EditorSnapshot, sheetId: string): SheetMeta {
  const sheet = state.layout.sheets.find((item) => item.id === sheetId);
  if (!sheet) throw new LoomError('标签页不存在');
  return sheet;
}

function updateSheet(state: EditorSnapshot, sheetId: string, updater: (sheet: SheetMeta) => SheetMeta): EditorSnapshot {
  const index = state.layout.sheets.findIndex((item) => item.id === sheetId);
  if (index < 0) throw new LoomError('标签页不存在');
  const current = state.layout.sheets[index];
  const next = updater(current);
  if (next === current) return state;
  const sheets = state.layout.sheets.slice();
  sheets[index] = next;
  return { doc: state.doc, layout: { ...state.layout, sheets } };
}

function requireElement(doc: LoomDoc, ref: ElementRef): { type: EnumType; element: LoomElement } {
  const type = getType(doc, ref.type);
  if (!type) throw new LoomError(`选择类型「${ref.type}」不存在`);
  const element = hasOwnKey(type.elements, ref.name) ? type.elements[ref.name] : undefined;
  if (!element) throw new LoomError(`元素「${ref.name}」不存在`);
  return { type, element };
}

/** 改名后迁移每页 arrowAnchors 的箭头 id；语义未变的 key 保持原对象引用。 */
function migrateArrowAnchorKeys(
  anchors: ArrowAnchors | undefined,
  mapId: (arrowId: string) => string,
): ArrowAnchors | undefined {
  if (!anchors) return undefined;
  let changed = false;
  const next: ArrowAnchors = {};
  for (const [arrowId, pair] of Object.entries(anchors)) {
    const nextId = mapId(arrowId);
    if (nextId !== arrowId) changed = true;
    if (!hasOwnKey(next, nextId)) {
      next[nextId] = pair;
    } else {
      next[nextId] = { ...next[nextId], ...pair };
      changed = true;
    }
  }
  return changed ? next : anchors;
}

/** 依据旧文档的逻辑箭头端点映射，把改名 / 类型改名前的 arrow id 映射到新 id。 */
function remapArrowIdsByEndpoints(
  endpoints: Map<string, ReferenceArrowEndpoints>,
  mapRef: (ref: ElementRef) => ElementRef,
): (arrowId: string) => string {
  const mapping = new Map<string, string>();
  for (const [arrowId, pair] of endpoints) {
    mapping.set(arrowId, `${elementRefKey(mapRef(pair.from))}>${elementRefKey(mapRef(pair.to))}`);
  }
  return (arrowId: string) => mapping.get(arrowId) ?? arrowId;
}

/* ── 可见性 / 位置 / 表格移动 ─────────────────────────────── */

export function setElementVisible(
  state: EditorSnapshot,
  sheetId: string,
  ref: ElementRef,
  visible: boolean,
  position?: Point,
): MutationResult {
  requireSheet(state, sheetId);
  requireElement(state.doc, ref);
  const nextState = updateSheet(state, sheetId, (sheet) => {
    const currentList = Array.isArray(sheet.visible[ref.type]) ? sheet.visible[ref.type] : [];
    const isVisible = currentList.includes(ref.name);
    let nextList = currentList;
    if (visible && !isVisible) nextList = [...currentList, ref.name];
    else if (!visible && isVisible) nextList = currentList.filter((name) => name !== ref.name);

    let nextPositions = sheet.positions;
    const fixed = finitePoint(position);
    const existing = sheet.positions[ref.type]?.[ref.name];
    if (visible && fixed) {
      nextPositions = {
        ...sheet.positions,
        [ref.type]: { ...(sheet.positions[ref.type] ?? {}), [ref.name]: fixed },
      };
    } else if (visible && !existing) {
      nextPositions = {
        ...sheet.positions,
        [ref.type]: { ...(sheet.positions[ref.type] ?? {}), [ref.name]: { x: 64, y: 64 } },
      };
    }

    if (nextList === currentList && nextPositions === sheet.positions) return sheet;
    const visibleMap = nextList === currentList ? sheet.visible : { ...sheet.visible, [ref.type]: nextList };
    return { ...sheet, visible: visibleMap, positions: nextPositions };
  });
  return { state: nextState };
}

/**
 * 切换某个枚举类型在当前标签页的卡片显隐（每页独立状态）。
 * 只改 `sheet.hiddenTypes`：元素级 `visible` / `positions` / 表格全部保留，
 * 重新显示时恢复此前的卡片布局。
 */
export function setTypeVisible(
  state: EditorSnapshot,
  sheetId: string,
  typeName: string,
  visible: boolean,
): MutationResult {
  requireSheet(state, sheetId);
  if (!getType(state.doc, typeName)) throw new LoomError(`选择类型「${typeName}」不存在`);
  const nextState = updateSheet(state, sheetId, (sheet) => {
    const current = Array.isArray(sheet.hiddenTypes) ? sheet.hiddenTypes : [];
    const isHidden = current.includes(typeName);
    if (visible && !isHidden) return sheet;
    if (!visible && isHidden) return sheet;
    const hiddenTypes = visible
      ? current.filter((name) => name !== typeName)
      : [...current.filter((name) => name !== typeName), typeName];
    return { ...sheet, hiddenTypes };
  });
  return { state: nextState };
}

export function moveElements(state: EditorSnapshot, sheetId: string, updates: ElementPositionUpdate[]): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    let nextPositions = sheet.positions;
    let changed = false;
    for (const update of updates) {
      if (!update || typeof update.type !== 'string' || typeof update.name !== 'string') continue;
      const x = finiteNumber(update.x);
      const y = finiteNumber(update.y);
      const type = getType(state.doc, update.type);
      if (!type) throw new LoomError(`选择类型「${update.type}」不存在`);
      if (!type.elements[update.name]) throw new LoomError(`元素「${update.name}」不存在`);
      if (x === undefined || y === undefined) throw new LoomError('元素位置必须是数字');
      const existing = nextPositions[update.type]?.[update.name];
      if (existing && existing.x === x && existing.y === y) continue;
      if (!changed) {
        nextPositions = { ...nextPositions };
        changed = true;
      }
      nextPositions[update.type] = {
        ...(nextPositions[update.type] ?? {}),
        [update.name]: { x, y },
      };
    }
    if (!changed) return sheet;
    return { ...sheet, positions: nextPositions };
  });
}

/**
 * 移动某条引用连线一端的自由出入点（只改当前页 `arrowAnchors`，不碰业务字段）。
 * 坐标与 side 经合法性校验并保留两位小数；未变化时返回原状态。
 */
export function moveArrowAnchor(
  state: EditorSnapshot,
  sheetId: string,
  arrowId: string,
  end: 'source' | 'target',
  anchor: AnchorPoint,
): EditorSnapshot {
  requireSheet(state, sheetId);
  if (!arrowId || (end !== 'source' && end !== 'target')) return state;
  const normalized = normalizeArrowAnchors({ [arrowId]: { [end]: anchor } })?.[arrowId]?.[end];
  if (!normalized) return state;
  const rounded: AnchorPoint = {
    x: Math.round(normalized.x * 100) / 100,
    y: Math.round(normalized.y * 100) / 100,
    side: normalized.side,
  };
  return updateSheet(state, sheetId, (sheet) => {
    const currentAnchors: ArrowAnchors = sheet.arrowAnchors ?? {};
    const currentPair = currentAnchors[arrowId] ?? {};
    const previous = currentPair[end];
    if (
      previous &&
      previous.x === rounded.x &&
      previous.y === rounded.y &&
      previous.side === rounded.side
    ) {
      return sheet;
    }
    const nextAnchors: ArrowAnchors = {
      ...currentAnchors,
      [arrowId]: { ...currentPair, [end]: rounded },
    };
    return { ...sheet, arrowAnchors: nextAnchors };
  });
}

/**
 * 清除某条引用连线一端的自定义锚点，让它回到按卡片几何自动计算的默认出入点。
 * 只改当前页 `arrowAnchors`：另一端保留；被清空的一端从箭头键移除，map 为空时
 * 删除 `sheet.arrowAnchors` 属性（默认导出不携带空对象）；不存在 / 非法参数为 no-op，
 * 返回原 state 引用。不触碰业务字段，撤销 / 重做由调用方的事务层记录。
 */
export function resetArrowAnchor(
  state: EditorSnapshot,
  sheetId: string,
  arrowId: string,
  end: 'source' | 'target',
): EditorSnapshot {
  requireSheet(state, sheetId);
  if (!arrowId || (end !== 'source' && end !== 'target')) return state;
  return updateSheet(state, sheetId, (sheet) => {
    const currentAnchors = sheet.arrowAnchors;
    if (!currentAnchors || !hasOwnKey(currentAnchors, arrowId)) return sheet;
    const pair = currentAnchors[arrowId];
    if (!pair || typeof pair !== 'object' || !hasOwnKey(pair, end)) return sheet;
    if (pair[end] === undefined) return sheet;
    const remaining: ArrowAnchorPair = { ...pair };
    delete remaining[end];
    const nextAnchors: ArrowAnchors = { ...currentAnchors };
    if (remaining.source !== undefined || remaining.target !== undefined) {
      nextAnchors[arrowId] = remaining;
    } else {
      delete nextAnchors[arrowId];
    }
    if (Object.keys(nextAnchors).length === 0) {
      const { arrowAnchors: _removed, ...rest } = sheet;
      return rest;
    }
    return { ...sheet, arrowAnchors: nextAnchors };
  });
}

export function moveTable(state: EditorSnapshot, sheetId: string, tableId: string, x: number, y: number): EditorSnapshot {
  requireSheet(state, sheetId);
  const nx = finiteNumber(x);
  const ny = finiteNumber(y);
  if (nx === undefined || ny === undefined) throw new LoomError('表格位置必须是数字');
  if (!requireSheet(state, sheetId).tables.some((table) => table.id === tableId)) {
    throw new LoomError('表格不存在');
  }
  return updateSheet(state, sheetId, (sheet) => {
    const index = sheet.tables.findIndex((table) => table.id === tableId);
    if (index < 0) throw new LoomError('表格不存在');
    const table = sheet.tables[index];
    if (table.x === nx && table.y === ny) return sheet;
    const tables = sheet.tables.slice();
    tables[index] = { ...table, x: nx, y: ny };
    return { ...sheet, tables };
  });
}

/* ── 元素增删改 ───────────────────────────────────────────── */

function fitName(base: string, suffix: string): string {
  const fullSuffix = suffix;
  if (base.length + fullSuffix.length <= 60) return `${base}${fullSuffix}`;
  return `${base.slice(0, Math.max(1, 60 - fullSuffix.length))}${fullSuffix}`;
}

function uniqueNameWithUsed(base: string, used: Set<string>): string {
  const trimmed = base.trim() || '新元素';
  if (!used.has(trimmed)) return trimmed;
  for (let index = 2; index < 100000; index += 1) {
    const candidate = fitName(trimmed, ` ${index}`);
    if (!used.has(candidate)) return candidate;
  }
  return fitName(trimmed, ` ${Date.now()}`);
}

export function suggestElementName(doc: LoomDoc, typeName: string, base?: string): string {
  const type = getType(doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  const stem = (base ?? '新元素').trim() || '新元素';
  if (!type.elements[stem]) return stem;
  for (let index = 2; index < 100000; index += 1) {
    const candidate = fitName(stem, ` ${index}`);
    if (!type.elements[candidate]) return candidate;
  }
  return fitName(stem, ` ${Date.now()}`);
}

function defaultValueForElement(doc: LoomDoc, type: EnumType): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const field of type.fields) values[field.name] = clonePlain(fieldDefaultValue(field, doc));
  return values;
}

export function addElement(state: EditorSnapshot, typeName: string, name?: string): MutationResult {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  let finalName: string;
  if (name === undefined) {
    finalName = suggestElementName(state.doc, typeName);
  } else {
    finalName = String(name).trim();
    const error = validateElementName(state.doc, typeName, finalName);
    if (error) throw new LoomError(error);
  }
  const values = defaultValueForElement(state.doc, type);
  const nextTypes = state.doc.types.map((item) => {
    if (item.name !== typeName) return item;
    return {
      ...item,
      elements: { ...item.elements, [finalName]: { values } },
      elementOrder: [...orderedElementNames(item), finalName],
    };
  });
  const nextState = reconcileEditor({ doc: { ...state.doc, types: nextTypes }, layout: state.layout });
  return { state: nextState, created: [{ type: typeName, name: finalName }] };
}

/** 在选择字段的值 / 默认值里把元素旧名替换为新名（仅引用来源；多选逐个替换并去重保序）。 */
function renameEnumPlainValue(
  spec: Pick<EnumSpec, 'source' | 'enumType' | 'multiple'>,
  value: unknown,
  typeName: string,
  from: string,
  to: string,
): unknown {
  if (spec.source !== 'reference' || spec.enumType !== typeName) return value;
  if (spec.multiple) {
    if (!Array.isArray(value)) return value;
    let changed = false;
    const mapped: unknown[] = [];
    for (const item of value) {
      const next = item === from ? to : item;
      if (next !== item) changed = true;
      if (!mapped.includes(next)) mapped.push(next);
    }
    return changed ? mapped : value;
  }
  return value === from ? to : value;
}

function migrateScalarSpecForElementRename(spec: ScalarSpec, typeName: string, from: string, to: string): ScalarSpec {
  if (spec.type === 'enum' && spec.source === 'reference' && spec.enumType === typeName) {
    const nextDefault = renameEnumPlainValue(spec, spec.default, typeName, from, to);
    if (nextDefault === spec.default) return spec;
    return { ...spec, default: nextDefault as string | string[] };
  }
  return spec;
}

function migrateFieldSchemaForElementRename(field: FieldDef, typeName: string, from: string, to: string): FieldDef {
  if (field.type === 'array') {
    const nextElement = migrateScalarSpecForElementRename(field.element, typeName, from, to);
    let nextDefault = field.default;
    if (field.element.type === 'enum' && field.element.source === 'reference' && field.element.enumType === typeName) {
      let changed = false;
      const mapped = field.default.map((value) => {
        const nextValue = renameEnumPlainValue(field.element as EnumSpec, value, typeName, from, to);
        if (nextValue !== value) changed = true;
        return nextValue as ScalarValue;
      });
      if (changed) nextDefault = mapped;
    }
    if (nextElement === field.element && nextDefault === field.default) return field;
    return { ...field, element: nextElement, default: nextDefault };
  }
  if (field.type === 'dict') {
    const keyRenames =
      field.key.kind === 'enum' && field.key.source === 'reference' && field.key.enumType === typeName;
    const nextValue = migrateScalarSpecForElementRename(field.value, typeName, from, to);
    let changed = nextValue !== field.value;
    let nextValueByKey = field.valueByKey;
    if (keyRenames || Object.keys(field.valueByKey).length > 0) {
      const rebuilt: Record<string, ScalarSpec> = {};
      let localChanged = false;
      for (const [key, spec] of Object.entries(field.valueByKey)) {
        const nextKey = keyRenames && key === from ? to : key;
        const nextSpec = migrateScalarSpecForElementRename(spec, typeName, from, to);
        if (nextKey !== key || nextSpec !== spec) localChanged = true;
        rebuilt[nextKey] = nextSpec;
      }
      if (localChanged) {
        nextValueByKey = rebuilt;
        changed = true;
      }
    }
    let nextDefault = field.default;
    const defaultEntries = Object.entries(field.default);
    if (defaultEntries.length > 0) {
      let localChanged = false;
      const rebuilt: Record<string, ScalarValue> = {};
      for (const [key, value] of defaultEntries) {
        const nextKey = keyRenames && key === from ? to : key;
        const effectiveSpec = dictValueSpec({ ...field, valueByKey: nextValueByKey }, nextKey);
        const nextVal =
          effectiveSpec.type === 'enum'
            ? renameEnumPlainValue(effectiveSpec, value, typeName, from, to)
            : value;
        if (nextKey !== key || nextVal !== value) localChanged = true;
        rebuilt[nextKey] = nextVal as ScalarValue;
      }
      if (localChanged) {
        nextDefault = rebuilt;
        changed = true;
      }
    }
    if (!changed && !keyRenames) return field;
    if (keyRenames || changed) {
      return {
        ...field,
        value: nextValue,
        valueByKey: nextValueByKey,
        default: nextDefault,
      };
    }
    return field;
  }
  const nextSpec = migrateScalarSpecForElementRename(field, typeName, from, to);
  return nextSpec === field ? field : (nextSpec as FieldDef);
}

function migratePlainFieldValueForElementRename(
  field: FieldDef,
  value: unknown,
  typeName: string,
  from: string,
  to: string,
): unknown {
  if (field.type === 'enum') {
    return renameEnumPlainValue(field, value, typeName, from, to);
  }
  if (field.type === 'array') {
    if (
      field.element.type !== 'enum' ||
      field.element.source !== 'reference' ||
      field.element.enumType !== typeName ||
      !Array.isArray(value)
    ) {
      return value;
    }
    let changed = false;
    const next = value.map((item) => {
      const nextItem = renameEnumPlainValue(field.element as EnumSpec, item, typeName, from, to);
      if (nextItem !== item) changed = true;
      return nextItem;
    });
    return changed ? next : value;
  }
  if (field.type === 'dict') {
    if (!isPlainObject(value)) return value;
    const keyRenames =
      field.key.kind === 'enum' && field.key.source === 'reference' && field.key.enumType === typeName;
    let changed = false;
    const next: Record<string, ScalarValue> = {};
    for (const [key, rawValue] of Object.entries(value)) {
      const nextKey = keyRenames && key === from ? to : key;
      // field 已经是迁移后的 schema（valueByKey 的键也随元素改名 from→to），
      // 必须用迁移后的实际键取有效值类型；用旧键会回退成默认 value spec 并丢覆盖迁移。
      const spec = dictValueSpec(field, nextKey);
      const nextValue = spec.type === 'enum' ? renameEnumPlainValue(spec, rawValue, typeName, from, to) : rawValue;
      if (nextKey !== key || nextValue !== rawValue) changed = true;
      setScalarKey(next, nextKey, nextValue as ScalarValue);
    }
    return changed ? next : value;
  }
  return value;
}

function migrateFieldValueForElementRename(
  field: FieldDef,
  value: unknown,
  typeName: string,
  from: string,
  to: string,
  doc: LoomDoc,
): unknown {
  // 多语言字段：逐语言迁移值映射；旧纯值直接迁移。
  if (isLocalizedField(field) && isLocalizedFieldValue(field, value, doc)) {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [language, languageValue] of Object.entries(value)) {
      const migrated = migratePlainFieldValueForElementRename(field, languageValue, typeName, from, to);
      if (migrated !== languageValue) changed = true;
      next[language] = migrated;
    }
    return changed ? next : value;
  }
  return migratePlainFieldValueForElementRename(field, value, typeName, from, to);
}

export function renameElement(state: EditorSnapshot, typeName: string, from: string, to: string): MutationResult {
  const oldType = getType(state.doc, typeName);
  if (!oldType) throw new LoomError(`选择类型「${typeName}」不存在`);
  if (!oldType.elements[from]) throw new LoomError(`元素「${from}」不存在`);
  const nextName = String(to ?? '').trim();
  const validation = validateElementName(state.doc, typeName, nextName, from);
  if (validation) throw new LoomError(validation);
  if (nextName === from) return { state };

  // 锚点 key 里带元素名：在 reconcile 剪枝前把所有页的 old arrow id 迁移到新名字。
  const arrowEndpoints = docReferenceArrowEndpoints(state.doc);
  const mapArrowId = remapArrowIdsByEndpoints(arrowEndpoints, (ref) =>
    ref.type === typeName && ref.name === from ? { ...ref, name: nextName } : ref,
  );

  const nextTypes = state.doc.types.map((type) => {
    const nextFields = type.fields.map((field) => migrateFieldSchemaForElementRename(field, typeName, from, nextName));
    let nextElements = type.elements;
    if (type.name === typeName) {
      // 先迁移同类型所有元素值（含其它元素持有的自引用），再改名，保持元素在对象中的顺序。
      const fieldByName = new Map(nextFields.map((field) => [field.name, field]));
      const renamed: Record<string, LoomElement> = {};
      for (const [name, element] of Object.entries(type.elements)) {
        let values = element.values;
        const nextValues: Record<string, FieldValue> = {};
        let valuesChanged = false;
        for (const [fieldName, rawValue] of Object.entries(element.values)) {
          const field = fieldByName.get(fieldName);
          const nextValue = field
            ? migrateFieldValueForElementRename(field, rawValue, typeName, from, nextName, state.doc)
            : rawValue;
          if (nextValue !== rawValue) valuesChanged = true;
          nextValues[fieldName] = nextValue as FieldValue;
        }
        if (valuesChanged) values = nextValues;
        const targetName = name === from ? nextName : name;
        if (values === element.values) {
          renamed[targetName] = element;
        } else {
          renamed[targetName] = { ...element, values };
        }
      }
      nextElements = renamed;
    } else {
      let elementsChanged = false;
      const nextElementsMap: Record<string, LoomElement> = {};
      for (const [name, element] of Object.entries(type.elements)) {
        let valuesChanged = false;
        const values: Record<string, FieldValue> = {};
        for (const field of nextFields) {
          const rawValue = element.values[field.name];
          const nextValue = migrateFieldValueForElementRename(field, rawValue, typeName, from, nextName, state.doc);
          if (nextValue !== rawValue) valuesChanged = true;
          values[field.name] = nextValue as FieldValue;
        }
        if (valuesChanged) {
          elementsChanged = true;
          nextElementsMap[name] = { ...element, values };
        } else {
          nextElementsMap[name] = element;
        }
      }
      if (elementsChanged) nextElements = nextElementsMap;
    }
    if (nextFields === type.fields && nextElements === type.elements && type.name !== typeName) return type;
    // 元素顺序也必须跟着改名迁移；纯数字名字不能依赖对象键顺序。
    const elementOrder =
      type.name === typeName
        ? orderedElementNames(type).map((name) => (name === from ? nextName : name))
        : type.elementOrder;
    const nextElementLabels =
      type.name === typeName ? renameOptionLabelsKey(type.elementLabels, from, nextName) : type.elementLabels;
    const { elementLabels: _oldElementLabels, ...typeWithoutLabels } = type;
    return {
      ...typeWithoutLabels,
      fields: nextFields,
      elements: nextElements,
      elementOrder,
      ...(nextElementLabels ? { elementLabels: nextElementLabels } : {}),
    };
  });

  const nextDoc: LoomDoc = { ...state.doc, types: nextTypes };
  const nextSheets = state.layout.sheets.map((sheet) => {
    const visibleNames = sheet.visible[typeName];
    let nextVisibleNames = visibleNames;
    if (Array.isArray(visibleNames) && visibleNames.includes(from)) {
      nextVisibleNames = visibleNames.map((name) => (name === from ? nextName : name));
    }
    let nextPositions = sheet.positions;
    const typePositions = sheet.positions[typeName];
    if (typePositions && from in typePositions) {
      const rebuilt: Record<string, Point> = {};
      for (const [name, point] of Object.entries(typePositions)) {
        rebuilt[name === from ? nextName : name] = point;
      }
      nextPositions = { ...sheet.positions, [typeName]: rebuilt };
    }
    const nextTables = sheet.tables.map((table) => {
      if (table.enumType !== typeName) return table;
      let changed = false;
      const rowOrder = table.rowOrder.map((name) => {
        if (name === from) {
          changed = true;
          return nextName;
        }
        return name;
      });
      const hiddenRows = table.hiddenRows.map((name) => {
        if (name === from) {
          changed = true;
          return nextName;
        }
        return name;
      });
      let rowHeights = table.rowHeights;
      if (table.rowHeights && from in table.rowHeights) {
        changed = true;
        const rebuilt: Record<string, number> = {};
        for (const [name, height] of Object.entries(table.rowHeights)) {
          rebuilt[name === from ? nextName : name] = height;
        }
        rowHeights = rebuilt;
      }
      return changed ? { ...table, rowOrder, hiddenRows, ...(rowHeights ? { rowHeights } : {}) } : table;
    });
    // 元素重命名：容器显式成员里的 element 引用同步迁移 name，不能等 reconcile 按不存在清理。
    let containersChanged = false;
    const nextContainers = Array.isArray(sheet.containers)
      ? sheet.containers.map((container) => {
          if (!container || !Array.isArray(container.members)) return container;
          let memberChanged = false;
          const members = container.members.map((member) => {
            if (member.kind === 'element' && member.type === typeName && member.name === from) {
              memberChanged = true;
              return { ...member, name: nextName };
            }
            return member;
          });
          if (!memberChanged) return container;
          containersChanged = true;
          return { ...container, members };
        })
      : sheet.containers;
    let nextArrowAnchors = sheet.arrowAnchors;
    if (sheet.arrowAnchors) {
      let mapId = mapArrowId;
      // 代理箭头 id 也含元素名：按新旧投影的视觉端点对迁移代理锚点 key（不做字符串替换）。
      if (Object.keys(sheet.arrowAnchors).some((id) => isCollapsedProxyArrowId(id))) {
        const nextSheetForProjection: SheetMeta = {
          ...sheet,
          visible:
            nextVisibleNames === visibleNames
              ? sheet.visible
              : { ...sheet.visible, [typeName]: nextVisibleNames },
          positions: nextPositions,
          tables: nextTables,
          containers: nextContainers,
        };
        const proxyMap = collapsedProxyAnchorIdMap(
          state.doc,
          sheet,
          nextDoc,
          nextSheetForProjection,
          (ref) => (ref.type === typeName && ref.name === from ? { ...ref, name: nextName } : ref),
        );
        if (proxyMap.size > 0) {
          mapId = (arrowId) => proxyMap.get(arrowId) ?? mapArrowId(arrowId);
        }
      }
      nextArrowAnchors = migrateArrowAnchorKeys(sheet.arrowAnchors, mapId);
    }
    if (
      nextVisibleNames === visibleNames &&
      nextPositions === sheet.positions &&
      nextTables === sheet.tables &&
      !containersChanged &&
      nextArrowAnchors === sheet.arrowAnchors
    ) {
      return sheet;
    }
    return {
      ...sheet,
      visible: nextVisibleNames === visibleNames ? sheet.visible : { ...sheet.visible, [typeName]: nextVisibleNames },
      positions: nextPositions,
      tables: nextTables,
      ...(containersChanged ? { containers: nextContainers } : {}),
      ...(nextArrowAnchors !== sheet.arrowAnchors ? { arrowAnchors: nextArrowAnchors } : {}),
    };
  });

  return { state: { doc: nextDoc, layout: { ...state.layout, sheets: nextSheets } } };
}

/** 从选择字段值 / 默认值里移除被删除的元素名（仅引用来源；单选回退 ''，多选过滤该项）。 */
function cleanEnumValueForDeletedElement(
  spec: Pick<EnumSpec, 'source' | 'enumType' | 'multiple'>,
  value: unknown,
  typeName: string,
  name: string,
): unknown {
  if (spec.source !== 'reference' || spec.enumType !== typeName) return value;
  if (spec.multiple) {
    if (!Array.isArray(value)) return value;
    const filtered = value.filter((item) => item !== name);
    return filtered.length === value.length ? value : filtered;
  }
  return value === name ? '' : value;
}

function cleanFieldSpecForDeletedElement(field: FieldDef, typeName: string, name: string): FieldDef {
  const cleanScalar = (spec: ScalarSpec): ScalarSpec => {
    if (spec.type !== 'enum' || spec.source !== 'reference' || spec.enumType !== typeName) return spec;
    const nextDefault = cleanEnumValueForDeletedElement(spec, spec.default, typeName, name);
    if (nextDefault === spec.default) return spec;
    return { ...spec, default: nextDefault as string | string[] };
  };
  if (field.type === 'array') {
    let changed = false;
    const element = cleanScalar(field.element);
    if (element !== field.element) changed = true;
    let nextDefault = field.default;
    if (
      field.element.type === 'enum' &&
      field.element.source === 'reference' &&
      field.element.enumType === typeName &&
      field.default.length > 0
    ) {
      const elementSpec = field.element;
      let defaultChanged = false;
      const mapped: ScalarValue[] = [];
      for (const item of field.default) {
        if (elementSpec.multiple) {
          const nextItem = cleanEnumValueForDeletedElement(elementSpec, item, typeName, name);
          if (nextItem !== item) defaultChanged = true;
          mapped.push(nextItem as ScalarValue);
        } else if (item === name) {
          defaultChanged = true;
        } else {
          mapped.push(item);
        }
      }
      if (defaultChanged) {
        nextDefault = mapped;
        changed = true;
      }
    }
    return changed ? { ...field, element, default: nextDefault } : field;
  }
  if (field.type === 'dict') {
    const keyMatches =
      field.key.kind === 'enum' && field.key.source === 'reference' && field.key.enumType === typeName;
    let changed = false;
    const value = cleanScalar(field.value);
    if (value !== field.value) changed = true;
    let nextValueByKey = field.valueByKey;
    let rebuiltValueByKey: Record<string, ScalarSpec> = {};
    let keyEntriesChanged = false;
    for (const [key, spec] of Object.entries(field.valueByKey)) {
      if (keyMatches && key === name) {
        keyEntriesChanged = true;
        continue;
      }
      const nextSpec = cleanScalar(spec);
      if (nextSpec !== spec) keyEntriesChanged = true;
      rebuiltValueByKey[key] = nextSpec;
    }
    if (keyEntriesChanged) {
      nextValueByKey = rebuiltValueByKey;
      changed = true;
    }
    let nextDefault = field.default;
    const rebuiltDefault: Record<string, ScalarValue> = {};
    let defaultChanged = false;
    for (const [key, val] of Object.entries(field.default)) {
      if (keyMatches && key === name) {
        defaultChanged = true;
        continue;
      }
      const spec = dictValueSpec({ ...field, valueByKey: nextValueByKey }, key);
      const nextVal =
        spec.type === 'enum' ? (cleanEnumValueForDeletedElement(spec, val, typeName, name) as ScalarValue) : val;
      if (nextVal !== val) defaultChanged = true;
      setScalarKey(rebuiltDefault, key, nextVal);
    }
    if (defaultChanged) {
      nextDefault = rebuiltDefault;
      changed = true;
    }
    return changed ? { ...field, value, valueByKey: nextValueByKey, default: nextDefault } : field;
  }
  const next = cleanScalar(field);
  return next === field ? field : (next as FieldDef);
}

export function countReferences(doc: LoomDoc, typeName: string, elementName: string): number {
  let count = 0;
  for (const type of doc.types) {
    for (const element of Object.values(type.elements)) {
      const holder: ElementRef = { type: type.name, name: '' };
      for (const field of type.fields) {
        const contexts = localizedContexts(field, element.values[field.name], doc);
        // 多语言字段：同一引用在多个语言中出现只计一次。
        const priorSigs = new Set<string>();
        for (const context of contexts) {
          const currentSigs: string[] = [];
          for (const edge of collectPlainFieldEdges(holder, field, context, doc)) {
            if (edge.target.type !== typeName || edge.target.name !== elementName) continue;
            currentSigs.push(`${edge.field}\u0001${edge.kind}`);
          }
          for (const sig of currentSigs) {
            if (priorSigs.has(sig)) continue;
            count += 1;
          }
          for (const sig of currentSigs) priorSigs.add(sig);
        }
      }
    }
  }
  return count;
}

export function deleteElement(state: EditorSnapshot, typeName: string, name: string): MutationResult {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  if (!type.elements[name]) throw new LoomError(`元素「${name}」不存在`);
  const refs = countReferences(state.doc, typeName, name);
  if (refs > 0) throw new LoomError(`「${name}」仍被 ${refs} 处引用，先移除引用再删除`);

  const nextTypes = state.doc.types.map((item) => {
    const fields = item.fields.map((field) => cleanFieldSpecForDeletedElement(field, typeName, name));
    if (item.name !== typeName) {
      if (fields.every((field, index) => field === item.fields[index])) return item;
      return { ...item, fields };
    }
    const elements: Record<string, LoomElement> = {};
    for (const [elementName, element] of Object.entries(item.elements)) {
      if (elementName !== name) elements[elementName] = element;
    }
    const nextElementLabels = removeOptionLabelsKey(item.elementLabels, name);
    const { elementLabels: _oldElementLabels, ...itemWithoutLabels } = item;
    return {
      ...itemWithoutLabels,
      fields,
      elements,
      elementOrder: orderedElementNames(item).filter((elementName) => elementName !== name),
      ...(nextElementLabels ? { elementLabels: nextElementLabels } : {}),
    };
  });

  const nextSheets = state.layout.sheets.map((sheet) => {
    let nextVisible = sheet.visible;
    if (sheet.visible[typeName]?.includes(name)) {
      nextVisible = {
        ...sheet.visible,
        [typeName]: sheet.visible[typeName].filter((item) => item !== name),
      };
    }
    let nextPositions = sheet.positions;
    if (sheet.positions[typeName] && name in sheet.positions[typeName]) {
      const rebuilt = { ...sheet.positions[typeName] };
      delete rebuilt[name];
      nextPositions = { ...sheet.positions, [typeName]: rebuilt };
    }
    const nextTables = sheet.tables.map((table) => {
      if (table.enumType !== typeName) return table;
      const hadRow = table.rowOrder.includes(name) || table.hiddenRows.includes(name);
      const hadHeight = Boolean(table.rowHeights && name in table.rowHeights);
      if (!hadRow && !hadHeight) return table;
      let rowHeights = table.rowHeights;
      if (hadHeight && table.rowHeights) {
        rowHeights = { ...table.rowHeights };
        delete rowHeights[name];
      }
      return {
        ...table,
        rowOrder: table.rowOrder.filter((item) => item !== name),
        hiddenRows: table.hiddenRows.filter((item) => item !== name),
        ...(rowHeights ? { rowHeights } : {}),
      };
    });
    if (nextVisible === sheet.visible && nextPositions === sheet.positions && nextTables === sheet.tables) {
      return sheet;
    }
    return { ...sheet, visible: nextVisible, positions: nextPositions, tables: nextTables };
  });

  return {
    state: reconcileEditor({
      doc: { ...state.doc, types: nextTypes },
      layout: { ...state.layout, sheets: nextSheets },
    }),
  };
}

/* ── 引用边收集（环检测 / 箭头 / 复制共用） ───────────────── */

interface ReferenceEdge {
  holder: ElementRef;
  target: ElementRef;
  field: string;
  kind: ReferenceKind;
  direction: ReferenceDirection;
  allowCycle: boolean;
  label: string;
}

function dictKeyLabel(field: DictSpec, key: string, rawValue: unknown, doc: LoomDoc): string {
  const spec = dictValueSpec(field, key);
  if ((spec.type === 'integer' || spec.type === 'decimal') && typeof rawValue === 'number' && Number.isFinite(rawValue)) {
    return `×${formatScalarValue(spec, rawValue, doc)}`;
  }
  return '';
}

/**
 * 字段值可能的「语言上下文」：多语言字段返回各语言的值；其它字段返回原值本身。
 * 用于引用收集 / 计数 / 复制等需要遍历所有语言值的地方。
 */
function localizedContexts(field: FieldDef | DictSpec, raw: unknown, doc: LoomDoc): unknown[] {
  if (!isLocalizedField(field)) return [raw];
  if (isLocalizedFieldValue(field, raw, doc)) {
    const source = raw;
    const languages = fieldLanguageCodes(doc);
    const ordered: string[] = [];
    for (const language of languages) {
      if (hasOwnKey(source, language)) ordered.push(language);
    }
    for (const key of Object.keys(source)) {
      if (!ordered.includes(key)) ordered.push(key);
    }
    return ordered.map((language) => source[language]);
  }
  return [raw];
}

function collectPlainFieldEdges(
  holder: ElementRef,
  field: FieldDef,
  raw: unknown,
  doc: LoomDoc,
): ReferenceEdge[] {
  const edges: ReferenceEdge[] = [];
  if (field.type === 'enum') {
    // 内联选项不产生引用；引用来源的单选 / 多选逐个已选元素产生边。
    if (field.source !== 'reference') return edges;
    for (const name of selectedEnumNames(field, raw, doc)) {
      edges.push({
        holder,
        target: { type: field.enumType, name },
        field: field.name,
        kind: 'enum',
        direction: field.direction,
        allowCycle: field.allowCycle,
        label: '',
      });
    }
    return edges;
  }
  if (field.type === 'array') {
    if (
      field.element.type !== 'enum' ||
      field.element.source !== 'reference' ||
      !Array.isArray(raw)
    ) {
      return edges;
    }
    for (const item of raw) {
      for (const name of selectedEnumNames(field.element, item, doc)) {
        edges.push({
          holder,
          target: { type: field.element.enumType, name },
          field: field.name,
          kind: 'array-element',
          direction: field.element.direction,
          allowCycle: field.element.allowCycle,
          label: '',
        });
      }
    }
    return edges;
  }
  if (field.type === 'dict') {
    if (!isPlainObject(raw)) return edges;
    const keySpec = field.key;
    const keyTargetType =
      keySpec.kind === 'enum' && keySpec.source === 'reference' ? getType(doc, keySpec.enumType) : undefined;
    for (const [key, item] of Object.entries(raw)) {
      if (keySpec.kind === 'enum' && keyTargetType && keyTargetType.elements[key]) {
        edges.push({
          holder,
          target: { type: keySpec.enumType, name: key },
          field: field.name,
          kind: 'dict-key',
          direction: keySpec.direction,
          allowCycle: keySpec.allowCycle,
          label: dictKeyLabel(field, key, item, doc),
        });
      }
      const spec = dictValueSpec(field, key);
      if (spec.type !== 'enum' || spec.source !== 'reference') continue;
      for (const name of selectedEnumNames(spec, item, doc)) {
        edges.push({
          holder,
          target: { type: spec.enumType, name },
          field: field.name,
          kind: 'dict-value',
          direction: spec.direction,
          allowCycle: spec.allowCycle,
          label: '',
        });
      }
    }
  }
  return edges;
}

function collectReferenceEdges(doc: LoomDoc): ReferenceEdge[] {
  const edges: ReferenceEdge[] = [];
  for (const type of doc.types) {
    for (const [elementName, element] of Object.entries(type.elements)) {
      const holder: ElementRef = { type: type.name, name: elementName };
      for (const field of type.fields) {
        const raw = element.values?.[field.name];
        // 多语言字段：遍历所有语言值；同一引用在多个语言中出现只算一条。
        const contexts = localizedContexts(field, raw, doc);
        const priorSigs = new Set<string>();
        for (const context of contexts) {
          const currentSigs = new Set<string>();
          for (const edge of collectPlainFieldEdges(holder, field, context, doc)) {
            const sig = `${edge.field}\u0001${edge.kind}\u0001${elementRefKey(edge.target)}`;
            if (priorSigs.has(sig)) continue;
            edges.push(edge);
            currentSigs.add(sig);
          }
          for (const sig of currentSigs) priorSigs.add(sig);
        }
      }
    }
  }
  return edges;
}

function edgeCountMap(edges: ReferenceEdge[]): Map<string, { count: number; edge: ReferenceEdge }> {
  const map = new Map<string, { count: number; edge: ReferenceEdge }>();
  for (const edge of edges) {
    const key = `${elementRefKey(edge.holder)}\u0001${edge.field}\u0001${edge.kind}\u0001${elementRefKey(edge.target)}`;
    const existing = map.get(key);
    if (existing) existing.count += 1;
    else map.set(key, { count: 1, edge });
  }
  return map;
}

function buildAdjacency(edges: ReferenceEdge[]): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edges) {
    const from = elementRefKey(edge.holder);
    const to = elementRefKey(edge.target);
    let next = adjacency.get(from);
    if (!next) {
      next = new Set<string>();
      adjacency.set(from, next);
    }
    next.add(to);
  }
  return adjacency;
}

function reachable(adjacency: Map<string, Set<string>>, startKey: string, goalKey: string): boolean {
  if (startKey === goalKey) return true;
  const queue = [startKey];
  const seen = new Set<string>([startKey]);
  while (queue.length > 0) {
    const current = queue.shift() as string;
    const next = adjacency.get(current);
    if (!next) continue;
    for (const target of next) {
      if (target === goalKey) return true;
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return false;
}

/* ── setFieldValue：规范化 + 自动扩展 + 环检测 ────────────── */

export function setFieldValue(
  state: EditorSnapshot,
  ref: ElementRef,
  fieldName: string,
  value: unknown,
  _options?: { allowCreatedHidden?: boolean },
): MutationResult {
  const oldType = getType(state.doc, ref.type);
  if (!oldType) throw new LoomError(`选择类型「${ref.type}」不存在`);
  if (!oldType.elements[ref.name]) throw new LoomError(`元素「${ref.name}」不存在`);
  const oldField = getField(oldType, fieldName);
  if (!oldField) throw new LoomError(`字段「${fieldName}」不存在`);

  const beforeEdges = collectReferenceEdges(state.doc);
  const beforeCounts = edgeCountMap(beforeEdges);
  const workingDoc = clonePlain(state.doc);
  const created: ElementRef[] = [];
  const createdKeys = new Set<string>();

  const workingType = () => {
    const found = getType(workingDoc, ref.type);
    if (!found) throw new LoomError(`选择类型「${ref.type}」不存在`);
    return found;
  };

  const ensureCreatedElement = (targetTypeName: string, elementName: string, autoExtend: boolean, fieldLabel: string): void => {
    const targetType = getType(workingDoc, targetTypeName);
    if (!targetType) throw new LoomError(`目标选择类型「${targetTypeName}」不存在`);
    if (hasOwnKey(targetType.elements, elementName)) return;
    if (!autoExtend) {
      throw new LoomError(`目标选择类型「${targetTypeName}」没有元素「${elementName}」，且字段「${fieldLabel}」未开启自动扩展`);
    }
    const values = defaultValueForElement(workingDoc, targetType);
    const previousOrder = orderedElementNames(targetType);
    const nextElements: Record<string, LoomElement> = { ...targetType.elements };
    setOwnKey(nextElements as unknown as Record<string, unknown>, elementName, { values });
    targetType.elements = nextElements;
    // 自动扩展创建的元素追加到目标类型稳定顺序末尾。
    targetType.elementOrder = [...previousOrder, elementName];
    const createdRef: ElementRef = { type: targetTypeName, name: elementName };
    const key = elementRefKey(createdRef);
    if (!createdKeys.has(key)) {
      createdKeys.add(key);
      created.push(createdRef);
    }
  };

  const prepareScalar = (spec: ScalarSpec, raw: unknown, fieldLabel: string): ScalarValue => {
    switch (spec.type) {
      case 'integer':
      case 'decimal': {
        let numeric: number;
        if (typeof raw === 'number') numeric = raw;
        else if (typeof raw === 'string' && raw.trim() !== '') numeric = Number(raw);
        else throw new LoomError(`字段「${fieldLabel}」需要数字`);
        if (!Number.isFinite(numeric)) throw new LoomError(`字段「${fieldLabel}」需要有效数字`);
        return normalizeScalarValue(spec, numeric, workingDoc);
      }
      case 'string': {
        if (typeof raw !== 'string') throw new LoomError(`字段「${fieldLabel}」需要文本`);
        return normalizeScalarValue(spec, raw, workingDoc);
      }
      case 'boolean': {
        if (typeof raw !== 'boolean') throw new LoomError(`字段「${fieldLabel}」需要布尔值`);
        return normalizeScalarValue(spec, raw, workingDoc);
      }
      case 'enum': {
        if (spec.source === 'inline') {
          // 内联选项：只接受字段 options 中的值，不创建元素 / 不扩展选项。
          if (spec.multiple) {
            if (raw === null || raw === undefined) return [];
            if (!Array.isArray(raw)) throw new LoomError(`字段「${fieldLabel}」需要选项列表`);
            const out: string[] = [];
            for (const item of raw) {
              if (typeof item !== 'string') throw new LoomError(`字段「${fieldLabel}」需要选项列表`);
              const name = item.trim();
              if (!name) continue;
              if (!spec.options.includes(name)) {
                throw new LoomError(`字段「${fieldLabel}」的选项「${name}」不存在`);
              }
              if (!out.includes(name)) out.push(name);
            }
            return out;
          }
          if (raw === null || raw === undefined) return '';
          if (typeof raw !== 'string') throw new LoomError(`字段「${fieldLabel}」需要选项文本`);
          const name = raw.trim();
          if (!name) return '';
          if (!spec.options.includes(name)) {
            throw new LoomError(`字段「${fieldLabel}」的选项「${name}」不存在`);
          }
          return name;
        }
        if (spec.multiple) {
          if (raw === null || raw === undefined) return [];
          if (!Array.isArray(raw)) throw new LoomError(`字段「${fieldLabel}」需要多个目标元素名称`);
          const out: string[] = [];
          for (const item of raw) {
            if (typeof item !== 'string') throw new LoomError(`字段「${fieldLabel}」需要多个目标元素名称`);
            const name = item.trim();
            if (!name) continue;
            ensureCreatedElement(spec.enumType, name, spec.autoExtend, fieldLabel);
            if (!out.includes(name)) out.push(name);
          }
          return out;
        }
        if (raw !== null && raw !== undefined && typeof raw !== 'string') {
          throw new LoomError(`字段「${fieldLabel}」需要选项文本`);
        }
        const name = typeof raw === 'string' ? raw.trim() : '';
        if (name === '') return '';
        ensureCreatedElement(spec.enumType, name, spec.autoExtend, fieldLabel);
        return name;
      }
      case 'file': {
        if (typeof raw !== 'string') throw new LoomError(`字段「${fieldLabel}」需要文件路径文本`);
        return normalizeScalarValue(spec, raw, workingDoc);
      }
      case 'color': {
        if (typeof raw !== 'string') throw new LoomError(`字段「${fieldLabel}」需要颜色文本`);
        return normalizeScalarValue(spec, raw, workingDoc);
      }
      case 'vector3': {
        if (!isPlainObject(raw)) {
          throw new LoomError(`字段「${fieldLabel}」需要三维向量（包含 x、y、z 三个分量）`);
        }
        for (const [axis, axisName] of [['x', 'X'], ['y', 'Y'], ['z', 'Z']] as const) {
          const component = raw[axis];
          const numeric =
            typeof component === 'number'
              ? component
              : typeof component === 'string' && component.trim() !== ''
                ? Number(component)
                : NaN;
          if (!Number.isFinite(numeric)) {
            throw new LoomError(`字段「${fieldLabel}」的 ${axisName} 坐标需要有效数字`);
          }
        }
        return normalizeScalarValue(spec, raw, workingDoc);
      }
      default:
        throw new LoomError(`字段「${fieldLabel}」类型不合法`);
    }
  };

  const preparePlainFieldValue = (
    field: FieldDef,
    raw: unknown,
  ): ScalarValue | ScalarValue[] | Record<string, ScalarValue> => {
    if (field.type === 'array') {
      if (!Array.isArray(raw)) throw new LoomError(`字段「${field.name}」需要列表`);
      return raw.map((item) => prepareScalar(field.element, item, field.name));
    }
    if (field.type === 'dict') {
      if (!isPlainObject(raw)) throw new LoomError(`字段「${field.name}」需要键值表`);
      const result: Record<string, ScalarValue> = {};
      for (const [rawKey, rawValue] of Object.entries(raw)) {
        const key = rawKey.trim();
        if (!key) throw new LoomError(`字段「${field.name}」的字典键不能为空`);
        if (field.key.kind === 'enum') {
          if (field.key.source === 'inline') {
            if (!field.key.options.includes(key)) {
              throw new LoomError(`字段「${field.name}」的字典键「${key}」不在选项中`);
            }
          } else {
            ensureCreatedElement(field.key.enumType, key, field.key.autoExtend, field.name);
          }
        }
        const spec = dictValueSpec(field, key);
        setScalarKey(result, key, prepareScalar(spec, rawValue, field.name));
      }
      return result;
    }
    return prepareScalar(field, raw, field.name);
  };

  const prepareFieldValue = (field: FieldDef, raw: unknown): FieldValue => {
    if (!isLocalizedField(field)) return preparePlainFieldValue(field, raw);
    const localization = normalizeLocalization(workingDoc.localization);
    const languages = localization.languages;
    const existingElement = workingType().elements[ref.name];
    const existingRaw = existingElement?.values?.[field.name];
    // 传入的不是语言映射时，视为 displayLanguage 的值。
    const incomingIsMap = isLocalizedFieldValue(field, raw, workingDoc);
    const incoming: Record<string, unknown> = incomingIsMap
      ? (raw as Record<string, unknown>)
      : { [localization.displayLanguage]: raw };
    const map: LocalizedValue = {};
    for (const language of languages) {
      if (hasOwnKey(incoming, language) && incoming[language] !== undefined) {
        setOwnKey(map as unknown as Record<string, unknown>, language, preparePlainFieldValue(field, incoming[language]));
      } else if (existingRaw !== undefined && existingRaw !== null) {
        // 部分语言映射：保留其它已启用语言的旧值。
        setOwnKey(
          map as unknown as Record<string, unknown>,
          language,
          localizedValueFor(field, existingRaw, workingDoc, language),
        );
      } else {
        setOwnKey(
          map as unknown as Record<string, unknown>,
          language,
          localizedValueFor(field, undefined, workingDoc, language),
        );
      }
    }
    return map;
  };

  const prepared = prepareFieldValue(oldField, value);
  const currentWorkingType = workingType();
  const currentElement = currentWorkingType.elements[ref.name];
  if (!currentElement) throw new LoomError(`元素「${ref.name}」不存在`);
  currentElement.values = { ...currentElement.values, [fieldName]: prepared };

  // 变更后引用图：比较前后引用计数，只检查本次新增的引用。
  const afterEdges = collectReferenceEdges(workingDoc);
  const afterCounts = edgeCountMap(afterEdges);
  const adjacency = buildAdjacency(afterEdges);
  for (const [key, entry] of afterCounts.entries()) {
    const before = beforeCounts.get(key)?.count ?? 0;
    if (entry.count <= before) continue;
    if (entry.edge.allowCycle) continue;
    const holderKey = elementRefKey(entry.edge.holder);
    const targetKey = elementRefKey(entry.edge.target);
    if (reachable(adjacency, targetKey, holderKey)) {
      throw new LoomError(`字段「${entry.edge.field}」不允许形成引用环`);
    }
  }

  const nextState = reconcileEditor({ doc: workingDoc, layout: state.layout });
  return { state: nextState, created: created.length > 0 ? created : undefined };
}

/** 从枚举字段的原始值里移除一个被引用元素名（多选去掉该项，单选置空）。 */
function removeEnumTargetValue(spec: EnumSpec, raw: unknown, targetName: string): unknown {
  if (spec.multiple) {
    if (!Array.isArray(raw)) return raw;
    let changed = false;
    const next: unknown[] = [];
    for (const item of raw) {
      if (item === targetName) {
        changed = true;
        continue;
      }
      next.push(item);
    }
    return changed ? next : raw;
  }
  return raw === targetName ? '' : raw;
}

function removeArrowAnchors(state: EditorSnapshot, arrowId: string): EditorSnapshot {
  let changed = false;
  const sheets = state.layout.sheets.map((sheet) => {
    if (!sheet.arrowAnchors || !hasOwnKey(sheet.arrowAnchors, arrowId)) return sheet;
    const next: ArrowAnchors = { ...sheet.arrowAnchors };
    delete next[arrowId];
    changed = true;
    if (Object.keys(next).length > 0) return { ...sheet, arrowAnchors: next };
    const rest: SheetMeta = { ...sheet };
    delete rest.arrowAnchors;
    return rest;
  });
  if (!changed) return state;
  return { ...state, layout: { ...state.layout, sheets } };
}

/**
 * 删除画布上一条引用连线（箭头）对应的逻辑引用。
 *
 * 连线是按视觉方向描述的（from → to）；逻辑上的持有者恒为持有该字段的元素，
 * 与实际 direction 设置无关。仅清除该字段指向 referenced 的引用值：
 * - enum：多选移除该项、单选置空；
 * - array-element：移除数组中的该项；
 * - dict-key：删除对应字典键（连同其值）；
 * - dict-value：把字典值选择字段里指向该项的值清掉 / 移除该项；
 * 多语言字段逐语言处理；其余字段、元素与位置保持不变。
 * 成功移除后同时清理各页中该箭头 id 的自由出入点。
 */
export function removeReferenceArrow(state: EditorSnapshot, arrow: ReferenceArrow): MutationResult {
  const holder = arrow.direction === 'out' ? arrow.from : arrow.to;
  const referenced = arrow.direction === 'out' ? arrow.to : arrow.from;
  const type = getType(state.doc, holder.type);
  if (!type) throw new LoomError(`选择类型「${holder.type}」不存在`);
  if (!hasOwnKey(type.elements, holder.name)) throw new LoomError(`元素「${holder.name}」不存在`);
  const field = getField(type, arrow.field);
  if (!field) throw new LoomError(`字段「${arrow.field}」不存在`);
  const raw = type.elements[holder.name].values[arrow.field];
  const targetType = referenced.type;
  const targetName = referenced.name;

  const removeInPlainContext = (value: unknown): unknown => {
    switch (arrow.kind) {
      case 'enum': {
        if (field.type !== 'enum' || field.source !== 'reference' || field.enumType !== targetType) {
          return value;
        }
        return removeEnumTargetValue(field, value, targetName);
      }
      case 'array-element': {
        if (
          field.type !== 'array' ||
          field.element.type !== 'enum' ||
          field.element.source !== 'reference' ||
          field.element.enumType !== targetType ||
          !Array.isArray(value)
        ) {
          return value;
        }
        let changed = false;
        const next: unknown[] = [];
        for (const item of value) {
          const updated = removeEnumTargetValue(field.element, item, targetName);
          if (updated === item) {
            next.push(item);
            continue;
          }
          changed = true;
          if (updated === '' || (Array.isArray(updated) && updated.length === 0)) continue;
          next.push(updated);
        }
        return changed ? next : value;
      }
      case 'dict-key': {
        if (
          field.type !== 'dict' ||
          field.key.kind !== 'enum' ||
          field.key.source !== 'reference' ||
          field.key.enumType !== targetType ||
          !isPlainObject(value) ||
          !hasOwnKey(value, targetName)
        ) {
          return value;
        }
        const next: Record<string, unknown> = { ...value };
        delete next[targetName];
        return next;
      }
      case 'dict-value': {
        if (field.type !== 'dict' || !isPlainObject(value)) return value;
        let changed = false;
        const next: Record<string, unknown> = { ...value };
        for (const [key, item] of Object.entries(value)) {
          const spec = dictValueSpec(field, key);
          if (spec.type !== 'enum' || spec.source !== 'reference' || spec.enumType !== targetType) continue;
          const updated = removeEnumTargetValue(spec, item, targetName);
          if (updated === item) continue;
          changed = true;
          next[key] = updated;
        }
        return changed ? next : value;
      }
      default:
        return value;
    }
  };

  let nextValue: unknown;
  if (isLocalizedField(field)) {
    const rawMap = isLocalizedFieldValue(field, raw, state.doc) ? raw : null;
    const map: Record<string, unknown> = {};
    for (const language of fieldLanguageCodes(state.doc)) {
      const contextValue =
        rawMap && hasOwnKey(rawMap, language)
          ? rawMap[language]
          : localizedValueFor(field, raw, state.doc, language);
      map[language] = removeInPlainContext(contextValue);
    }
    nextValue = map;
  } else {
    nextValue = removeInPlainContext(raw);
  }
  const result = setFieldValue(state, holder, arrow.field, nextValue);
  return { ...result, state: removeArrowAnchors(result.state, arrow.id) };
}

/* ── 选择类型增删改 ───────────────────────────────────────── */

export { CLASSIFIER_FIELD_NAME };

interface PrimaryPreparation {
  fields: FieldDef[];
}

/**
 * primary 开启的自定义类型：确保存在字段「类型」，且它固定为**字段级内联单选**选择。
 * - 已是合法的内联单选字段：原样保留（options / default / 其它配置不动）；
 * - 否则（缺失 / 非 enum / 引用来源 / 多选 / enumType 非空）：规范化为内联单选（options 重置为 []）。
 * 不再创建 `<类型名>类型` 分类选择类型，也不改写其它字段。
 */
function preparePrimaryCategory(
  fields: FieldDef[],
  primary: boolean,
  builtin: boolean,
): PrimaryPreparation {
  const clonedFields = fields.map((field) => clonePlain(field));
  if (builtin || !primary) return { fields: clonedFields };
  const fieldIndex = clonedFields.findIndex((field) => field.name === CLASSIFIER_FIELD_NAME);
  const existingField = fieldIndex >= 0 ? clonedFields[fieldIndex] : undefined;
  const hasValidInlineSingleField =
    existingField !== undefined &&
    existingField.type === 'enum' &&
    existingField.source === 'inline' &&
    existingField.multiple === false &&
    existingField.enumType === '';
  if (hasValidInlineSingleField) return { fields: clonedFields };
  const canonicalField: FieldDef = { ...makeInlineEnumSpec([], false), name: CLASSIFIER_FIELD_NAME };
  if (fieldIndex >= 0) clonedFields[fieldIndex] = canonicalField;
  else clonedFields.push(canonicalField);
  return { fields: clonedFields };
}

function sanitizeMeta(input: EnumTypeMeta): EnumTypeMeta {
  const fields = (Array.isArray(input.fields) ? input.fields : []).map((field) => {
    const cloned = {
      ...clonePlain(field),
      name: typeof field.name === 'string' ? field.name.trim() : '',
    } as FieldDef;
    return ensureFieldLocalized(cloned);
  });
  const fieldNames = new Set(fields.map((field) => field.name));
  const cardFields: string[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(input.cardFields) ? input.cardFields : []) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!fieldNames.has(name) || seen.has(name)) continue;
    seen.add(name);
    cardFields.push(name);
  }
  const icon = normalizeIconRef(input.icon);
  const cardStyle = normalizeCardStyle(input.cardStyle);
  return {
    name: typeof input.name === 'string' ? input.name.trim() : '',
    primary: input.primary === true,
    ...(icon ? { icon } : {}),
    ...(cardStyle ? { cardStyle } : {}),
    cardFields,
    fields,
    ...(Array.isArray(input.fieldRenames)
      ? {
          fieldRenames: input.fieldRenames.filter(
            (hint): hint is { from: string; to: string } =>
              Boolean(hint) &&
              typeof hint.from === 'string' &&
              typeof hint.to === 'string' &&
              hint.from.trim() !== '' &&
              hint.to.trim() !== '',
          ),
        }
      : {}),
    ...(Array.isArray(input.optionRenames)
      ? {
          optionRenames: input.optionRenames
            .filter((hint) => Boolean(hint) && typeof hint === 'object')
            .map((hint) => ({
              field: typeof hint.field === 'string' ? hint.field.trim() : '',
              path: Array.isArray(hint.path)
                ? hint.path.filter((item): item is string => typeof item === 'string')
                : [],
              from: typeof hint.from === 'string' ? hint.from.trim() : '',
              to: typeof hint.to === 'string' ? hint.to.trim() : '',
            }))
            .filter((hint) => hint.field !== '' && hint.from !== '' && hint.to !== '' && hint.from !== hint.to),
        }
      : {}),
  };
}

export function createEnumType(state: EditorSnapshot, meta: EnumTypeMeta): MutationResult {
  const sanitized = sanitizeMeta(meta);
  const localization = normalizeLocalization(state.doc.localization);
  const prep = preparePrimaryCategory(sanitized.fields, sanitized.primary, false);
  const virtualMeta: EnumTypeMeta = { ...sanitized, fields: prep.fields };
  const validationDoc: LoomDoc = {
    ...state.doc,
    localization,
    types: state.doc.types,
  };
  validateEnumTypeMeta(validationDoc, virtualMeta, null);
  const newFields = virtualMeta.fields.map((field) => {
    const copy = copyFieldDef(field);
    delete (copy as { required?: boolean }).required;
    return ensureFieldLocalized(copy);
  });
  const newType: EnumType = {
    name: virtualMeta.name,
    builtin: false,
    // primary 字段仅是派生缓存：真正的判定是是否存在合法的分类字段「类型」。
    primary: hasPrimaryCategoryField({ fields: newFields } as EnumType),
    ...(virtualMeta.icon ? { icon: clonePlain(virtualMeta.icon) } : {}),
    ...(virtualMeta.cardStyle ? { cardStyle: clonePlain(virtualMeta.cardStyle) } : {}),
    cardFields: virtualMeta.cardFields,
    fields: newFields,
    elements: {},
    elementOrder: [],
  };
  const nextTypes = [...state.doc.types, newType];
  const nextState = reconcileEditor({
    doc: reconcileDoc({ ...state.doc, localization, types: nextTypes }),
    layout: state.layout,
  });
  return { state: nextState };
}

function inferFieldRenames(
  oldFields: FieldDef[],
  nextFields: FieldDef[],
  hints?: Array<{ from: string; to: string }>,
): Map<string, string> {
  const renames = new Map<string, string>();
  const oldNames = new Set(oldFields.map((field) => field.name));
  const nextNames = new Set(nextFields.map((field) => field.name));
  const usedOld = new Set<string>();
  const usedNext = new Set<string>();

  // 设置面板会带着字段草稿的原始名，能明确给出「改名 + 重排」时的旧→新映射。
  // 先消费这些提示，避免后面按位置推断把同类型字段配错。
  for (const hint of hints ?? []) {
    const from = hint.from.trim();
    const to = hint.to.trim();
    if (!from || !to || from === to) continue;
    if (!oldNames.has(from) || !nextNames.has(to)) continue;
    if (usedOld.has(from) || usedNext.has(to)) continue;
    renames.set(from, to);
    usedOld.add(from);
    usedNext.add(to);
  }

  for (const oldField of oldFields) {
    if (nextNames.has(oldField.name)) {
      renames.set(oldField.name, oldField.name);
      usedOld.add(oldField.name);
      usedNext.add(oldField.name);
    }
  }
  // 同位置配对：设置面板里改名后字段对象仍在原索引。
  for (let index = 0; index < Math.min(oldFields.length, nextFields.length); index += 1) {
    const oldField = oldFields[index];
    const nextField = nextFields[index];
    if (usedOld.has(oldField.name) || usedNext.has(nextField.name)) continue;
    if (definiteFieldTypeEqual(oldField.type, nextField.type)) {
      renames.set(oldField.name, nextField.name);
      usedOld.add(oldField.name);
      usedNext.add(nextField.name);
    }
  }
  // 再按同位置任意类型配对（改名 + 改类型）。
  // 只有当 UI 没有提供任何明确的改名提示时，才用这种有歧义的兜底；
  // 否则“删除一个字段 + 新增另一个同位置字段”会被误判成改名/改类型。
  if (!hints || hints.length === 0) {
    for (let index = 0; index < Math.min(oldFields.length, nextFields.length); index += 1) {
      const oldField = oldFields[index];
      const nextField = nextFields[index];
      if (usedOld.has(oldField.name) || usedNext.has(nextField.name)) continue;
      const oldNameStillNext = nextNames.has(oldField.name);
      const nextNameWasOld = oldNames.has(nextField.name);
      if (oldNameStillNext || nextNameWasOld) continue;
      renames.set(oldField.name, nextField.name);
      usedOld.add(oldField.name);
      usedNext.add(nextField.name);
    }
  }

  // 最后兜底：如果正好只剩一个旧字段和一个新字段，且类型相同，即使位置被打乱也视为改名。
  // 这只处理无歧义的单一改名场景；多个同类型字段同时改名由 UI 的 fieldRenames 提示负责。
  for (const oldField of oldFields) {
    if (usedOld.has(oldField.name)) continue;
    const candidates = nextFields.filter(
      (field) =>
        !usedNext.has(field.name) && definiteFieldTypeEqual(oldField.type, field.type),
    );
    if (candidates.length !== 1) continue;
    const nextField = candidates[0];
    if (oldNames.has(nextField.name) || nextNames.has(oldField.name)) continue;
    renames.set(oldField.name, nextField.name);
    usedOld.add(oldField.name);
    usedNext.add(nextField.name);
  }
  return renames;
}

function definiteFieldTypeEqual(a: FieldType, b: FieldType): boolean {
  return a === b;
}

function migrateSpecTargetType(spec: ScalarSpec, fromType: string, toType: string): ScalarSpec {
  if (spec.type === 'enum' && spec.enumType === fromType) return { ...spec, enumType: toType };
  return spec;
}

function migrateFieldTargetType(field: FieldDef, fromType: string, toType: string): FieldDef {
  if (field.type === 'array') {
    const element = migrateSpecTargetType(field.element, fromType, toType);
    return element === field.element ? field : { ...field, element };
  }
  if (field.type === 'dict') {
    let changed = false;
    let key = field.key;
    if (field.key.kind === 'enum' && field.key.source === 'reference' && field.key.enumType === fromType) {
      key = { ...field.key, enumType: toType };
      changed = true;
    }
    const value = migrateSpecTargetType(field.value, fromType, toType);
    if (value !== field.value) changed = true;
    let valueByKey = field.valueByKey;
    const rebuilt: Record<string, ScalarSpec> = {};
    let valuesChanged = false;
    for (const [entryKey, spec] of Object.entries(field.valueByKey)) {
      const nextSpec = migrateSpecTargetType(spec, fromType, toType);
      if (nextSpec !== spec) valuesChanged = true;
      rebuilt[entryKey] = nextSpec;
    }
    if (valuesChanged) {
      valueByKey = rebuilt;
      changed = true;
    }
    if (!changed) return field;
    return { ...field, key, value, valueByKey };
  }
  const next = migrateSpecTargetType(field, fromType, toType);
  return next === field ? field : (next as FieldDef);
}

function mapNumberRecord(
  record: Record<string, number> | undefined,
  mapKey: (key: string) => string,
): Record<string, number> | undefined {
  if (!record) return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(record)) out[mapKey(key)] = value;
  return out;
}

function migrateOldValueToField(
  oldField: FieldDef | undefined,
  nextField: FieldDef,
  raw: unknown,
  doc: LoomDoc,
): FieldValue {
  // 旧字段是多语言、但新字段关闭了多语言：取显示语言（回退）的值再规范化。
  if (
    oldField &&
    isLocalizedField(oldField) &&
    isLocalizedFieldValue(oldField, raw, doc) &&
    !isLocalizedField(nextField)
  ) {
    return normalizeFieldValue(nextField, localizedValueFor(oldField, raw, doc), doc);
  }
  return normalizeFieldValue(nextField, raw, doc);
}

/* ── 内联选项改名 / 删除 / 多选→单选 的已有值迁移与保护 ───── */

function optionPathsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** 该槽位（字段本身 / 数组元素 / 字典键 / 字典值 / 覆盖值）上每个有效选项被多少个元素使用。 */
function collectEnumSlotUsage(
  oldType: EnumType,
  oldField: FieldDef | DictSpec,
  slot: string[],
  oldDoc: LoomDoc,
): Map<string, number> {
  const counts = new Map<string, number>();
  const fieldName = (oldField as { name?: string }).name ?? '';
  const bump = (name: string): void => {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const kind = slot.length === 0 ? 'self' : slot[0];
  const overrideKey = slot[0] === 'valueByKey' ? slot[1] ?? '' : '';
  if (oldField.type === 'enum' && kind === 'self') {
    for (const element of Object.values(oldType.elements)) {
      const contexts = localizedContexts(oldField, element.values?.[fieldName], oldDoc);
      const used = new Set<string>();
      for (const context of contexts) {
        for (const name of selectedEnumNames(oldField, context, oldDoc)) used.add(name);
      }
      for (const name of used) bump(name);
    }
    return counts;
  }
  if (oldField.type === 'array' && oldField.element.type === 'enum' && kind === 'element') {
    for (const element of Object.values(oldType.elements)) {
      const contexts = localizedContexts(oldField, element.values?.[fieldName], oldDoc);
      const used = new Set<string>();
      for (const context of contexts) {
        if (!Array.isArray(context)) continue;
        for (const item of context) {
          for (const name of selectedEnumNames(oldField.element, item, oldDoc)) used.add(name);
        }
      }
      for (const name of used) bump(name);
    }
    return counts;
  }
  if (oldField.type === 'dict' && oldField.key.kind === 'enum' && kind === 'key') {
    const keyTarget = oldField.key.source === 'reference' ? getType(oldDoc, oldField.key.enumType) : undefined;
    const validKeys =
      oldField.key.source === 'inline'
        ? oldField.key.options
        : keyTarget
          ? orderedElementNames(keyTarget)
          : [];
    for (const element of Object.values(oldType.elements)) {
      const contexts = localizedContexts(oldField, element.values?.[fieldName], oldDoc);
      const used = new Set<string>();
      for (const context of contexts) {
        if (!isPlainObject(context)) continue;
        for (const key of Object.keys(context)) {
          if (validKeys.includes(key)) used.add(key);
        }
      }
      for (const key of used) bump(key);
    }
    return counts;
  }
  if (oldField.type === 'dict' && (kind === 'value' || (kind === 'valueByKey' && overrideKey !== ''))) {
    for (const element of Object.values(oldType.elements)) {
      const contexts = localizedContexts(oldField, element.values?.[fieldName], oldDoc);
      const used = new Set<string>();
      for (const context of contexts) {
        if (!isPlainObject(context)) continue;
        for (const [entryKey, entryValue] of Object.entries(context)) {
          const hasOverride = hasOwnKey(oldField.valueByKey, entryKey);
          if (kind === 'value') {
            if (hasOverride) continue;
          } else if (entryKey !== overrideKey || !hasOverride) {
            continue;
          }
          const spec = hasOverride ? oldField.valueByKey[entryKey] : oldField.value;
          if (spec.type !== 'enum') continue;
          for (const name of selectedEnumNames(spec, entryValue, oldDoc)) used.add(name);
        }
      }
      for (const name of used) bump(name);
    }
    return counts;
  }
  return counts;
}

interface EnumMigrationLookup {
  oldDoc: LoomDoc;
  newDoc: LoomDoc;
}

/**
 * 将选择字段的已有值从旧 spec 迁移到新 spec：
 * - 按提示把改名选项的值换成新名；
 * - 单选↔多选自动转换（多→单仅允许 0/1 个有效值，>1 抛错拒绝）；
 * - 已使用的选项被删除 / 目标改变导致旧名在新 spec 中无效时抛中文错误，绝不静默丢值。
 */
function transformEnumValueForSchemaChange(
  oldSpec: EnumSpec,
  newSpec: EnumSpec,
  raw: unknown,
  fieldLabel: string,
  hints: OptionRenameHint[],
  lookup: EnumMigrationLookup,
  usage: Map<string, number>,
): unknown {
  const renameMap = new Map<string, string>();
  if (oldSpec.source === 'inline' && newSpec.source === 'inline') {
    for (const hint of hints) {
      if (!oldSpec.options.includes(hint.from) || !newSpec.options.includes(hint.to)) continue;
      if (hint.from !== hint.to) renameMap.set(hint.from, hint.to);
    }
  }
  const newValid = enumOptionNames(newSpec, lookup.newDoc);
  const mapNames = (names: string[]): string[] => {
    const out: string[] = [];
    for (const name of names) {
      const mapped = renameMap.get(name) ?? name;
      if (!out.includes(mapped)) out.push(mapped);
    }
    return out;
  };
  const lossError = (name: string): LoomError => {
    if (oldSpec.source === 'inline' && newSpec.source === 'inline') {
      return new LoomError(`选项「${name}」仍被 ${usage.get(name) ?? 0} 处使用，不能删除`);
    }
    if (newSpec.source === 'inline') {
      return new LoomError(`已有值「${name}」不在字段「${fieldLabel}」的新选项中，不能修改`);
    }
    return new LoomError(`已有引用元素名称「${name}」不在字段「${fieldLabel}」的新目标选择类型中，不能修改目标选择类型`);
  };

  if (oldSpec.multiple === true) {
    if (!Array.isArray(raw)) return raw;
    const mapped = mapNames(selectedEnumNames(oldSpec, raw, lookup.oldDoc));
    if (newSpec.multiple === false) {
      if (mapped.length > 1) {
        throw new LoomError(`字段「${fieldLabel}」已存在多选值，不能改为单选，请先减少这些值`);
      }
      if (mapped.length === 0) return '';
      if (!newValid.includes(mapped[0])) throw lossError(mapped[0]);
      return mapped[0];
    }
    for (const name of mapped) {
      if (!newValid.includes(name)) throw lossError(name);
    }
    return mapped;
  }

  if (newSpec.multiple === true) {
    if (typeof raw !== 'string') return raw;
    if (raw === '') return [];
    const selected = selectedEnumNames(oldSpec, raw, lookup.oldDoc);
    const mapped = mapNames(selected);
    for (const name of mapped) {
      if (!newValid.includes(name)) throw lossError(name);
    }
    return mapped;
  }

  if (typeof raw !== 'string') return raw;
  if (raw === '') return '';
  const selected = selectedEnumNames(oldSpec, raw, lookup.oldDoc);
  if (selected.length === 0) return raw;
  const mapped = renameMap.get(selected[0]) ?? selected[0];
  if (!newValid.includes(mapped)) throw lossError(mapped);
  return mapped;
}

function pickDictValueHints(
  hints: OptionRenameHint[],
  oldKeyName: string,
  newKeyName: string,
  oldHadOverride: boolean,
  newHasOverride: boolean,
): { hints: OptionRenameHint[]; oldSlot: string[] } {
  const oldSlot = oldHadOverride ? ['valueByKey', oldKeyName] : ['value'];
  if (!oldHadOverride && !newHasOverride) {
    return { hints: hints.filter((hint) => optionPathsEqual(hint.path, ['value'])), oldSlot };
  }
  const candidates: string[][] = [
    ['valueByKey', newKeyName],
    ['valueByKey', oldKeyName],
    ['value'],
  ];
  for (const path of candidates) {
    const matched = hints.filter((hint) => optionPathsEqual(hint.path, path));
    if (matched.length > 0) return { hints: matched, oldSlot };
  }
  return { hints: [], oldSlot };
}

function transformDictPlainValueForSchemaChange(
  oldType: EnumType,
  oldField: FieldDef & DictSpec,
  newField: FieldDef & DictSpec,
  raw: Record<string, unknown>,
  hints: OptionRenameHint[],
  lookup: EnumMigrationLookup,
): Record<string, unknown> {
  const oldKey = oldField.key;
  const newKey = newField.key;
  const keyRenameMap = new Map<string, string>();
  if (
    oldKey.kind === 'enum' &&
    newKey.kind === 'enum' &&
    oldKey.source === 'inline' &&
    newKey.source === 'inline'
  ) {
    for (const hint of hints) {
      if (!optionPathsEqual(hint.path, ['key'])) continue;
      if (!oldKey.options.includes(hint.from) || !newKey.options.includes(hint.to)) continue;
      if (hint.from !== hint.to) keyRenameMap.set(hint.from, hint.to);
    }
  }
  const oldKeyValid =
    oldKey.kind === 'enum'
      ? enumOptionNames(oldKey, lookup.oldDoc)
      : [];
  const newKeyValid = newKey.kind === 'enum' ? enumOptionNames(newKey, lookup.newDoc) : [];
  const keyUsage =
    oldKey.kind === 'enum' && oldKey.source === 'inline'
      ? collectEnumSlotUsage(oldType, oldField, ['key'], lookup.oldDoc)
      : new Map<string, number>();
  const rebuilt: Record<string, unknown> = {};
  for (const [oldKeyName, item] of Object.entries(raw)) {
    const nextKeyName = keyRenameMap.get(oldKeyName) ?? oldKeyName;
    if (newKey.kind === 'enum') {
      if (oldKey.kind === 'enum') {
        if (oldKeyValid.includes(oldKeyName) && !newKeyValid.includes(nextKeyName)) {
          if (oldKey.source === 'inline' && newKey.source === 'inline') {
            throw new LoomError(`选项「${nextKeyName}」仍被 ${keyUsage.get(oldKeyName) ?? 0} 处使用，不能删除`);
          }
          throw new LoomError(`字典键「${nextKeyName}」不在新选项 / 新目标选择类型中，不能修改`);
        }
      } else if (!newKeyValid.includes(nextKeyName)) {
        throw new LoomError(`字典键「${nextKeyName}」不在选项中，不能修改`);
      }
    }
    if (hasOwnKey(rebuilt, nextKeyName) && nextKeyName !== oldKeyName) {
      throw new LoomError(`字典键「${nextKeyName}」已存在，不能重命名选项`);
    }
    const oldSpec = dictValueSpec(oldField, oldKeyName);
    const newSpec = dictValueSpec(newField, nextKeyName);
    let nextValue: unknown = item;
    if (oldSpec.type === 'enum' && newSpec.type === 'enum') {
      const oldHadOverride = hasOwnKey(oldField.valueByKey, oldKeyName);
      const newHasOverride = hasOwnKey(newField.valueByKey, nextKeyName);
      const picked = pickDictValueHints(hints, oldKeyName, nextKeyName, oldHadOverride, newHasOverride);
      const usage = collectEnumSlotUsage(oldType, oldField, picked.oldSlot, lookup.oldDoc);
      nextValue = transformEnumValueForSchemaChange(
        oldSpec,
        newSpec,
        item,
        newField.name,
        picked.hints,
        lookup,
        usage,
      );
    }
    setScalarKey(rebuilt as Record<string, ScalarValue>, nextKeyName, nextValue as ScalarValue);
  }
  return rebuilt;
}

function transformPlainFieldValueForSchemaChange(
  oldType: EnumType,
  oldField: FieldDef,
  newField: FieldDef,
  raw: unknown,
  hints: OptionRenameHint[],
  lookup: EnumMigrationLookup,
): unknown {
  if (oldField.type === 'enum' && newField.type === 'enum') {
    const usage = collectEnumSlotUsage(oldType, oldField, [], lookup.oldDoc);
    const slotHints = hints.filter((hint) => hint.path.length === 0);
    return transformEnumValueForSchemaChange(oldField, newField, raw, newField.name, slotHints, lookup, usage);
  }
  if (oldField.type === 'array' && newField.type === 'array') {
    if (!Array.isArray(raw)) return raw;
    if (oldField.element.type === 'enum' && newField.element.type === 'enum') {
      const usage = collectEnumSlotUsage(oldType, oldField, ['element'], lookup.oldDoc);
      const slotHints = hints.filter((hint) => optionPathsEqual(hint.path, ['element']));
      return raw.map((item) =>
        transformEnumValueForSchemaChange(
          oldField.element as EnumSpec,
          newField.element as EnumSpec,
          item,
          newField.name,
          slotHints,
          lookup,
          usage,
        ),
      );
    }
    return raw;
  }
  if (oldField.type === 'dict' && newField.type === 'dict') {
    if (!isPlainObject(raw)) return raw;
    return transformDictPlainValueForSchemaChange(oldType, oldField, newField, raw, hints, lookup);
  }
  return raw;
}

function transformFieldValueForSchemaChange(
  oldType: EnumType,
  oldField: FieldDef | undefined,
  newField: FieldDef,
  raw: unknown,
  hints: OptionRenameHint[],
  lookup: EnumMigrationLookup,
): unknown {
  if (!oldField) return raw;
  if (isLocalizedField(oldField) && isLocalizedFieldValue(oldField, raw, lookup.oldDoc)) {
    if (isLocalizedField(newField)) {
      let changed = false;
      const out: Record<string, unknown> = {};
      for (const [language, languageValue] of Object.entries(raw)) {
        const nextValue = transformPlainFieldValueForSchemaChange(
          oldType,
          oldField,
          newField,
          languageValue,
          hints,
          lookup,
        );
        if (nextValue !== languageValue) changed = true;
        out[language] = nextValue;
      }
      return changed ? out : raw;
    }
    const selected = localizedValueFor(oldField, raw, lookup.oldDoc);
    return transformPlainFieldValueForSchemaChange(oldType, oldField, newField, selected, hints, lookup);
  }
  return transformPlainFieldValueForSchemaChange(oldType, oldField, newField, raw, hints, lookup);
}

/** 将设置面板给的选项改名提示按「旧字段名」归组（也兼容面板传新字段名）。 */
function groupOptionHintsByOldField(
  oldType: EnumType,
  renames: Map<string, string>,
  hints: OptionRenameHint[] | undefined,
): Map<string, OptionRenameHint[]> {
  const grouped = new Map<string, OptionRenameHint[]>();
  if (!Array.isArray(hints)) return grouped;
  for (const hint of hints) {
    if (!hint || typeof hint !== 'object') continue;
    const rawField = typeof hint.field === 'string' ? hint.field.trim() : '';
    const from = typeof hint.from === 'string' ? hint.from.trim() : '';
    const to = typeof hint.to === 'string' ? hint.to.trim() : '';
    if (!rawField || !from || !to || from === to) continue;
    let oldField = oldType.fields.find((field) => field.name === rawField);
    if (!oldField) {
      oldField = oldType.fields.find((field) => (renames.get(field.name) ?? field.name) === rawField);
    }
    if (!oldField) continue;
    const path = Array.isArray(hint.path) ? hint.path.filter((item): item is string => typeof item === 'string') : [];
    const list = grouped.get(oldField.name) ?? [];
    if (list.some((item) => optionPathsEqual(item.path, path) && item.from === from && item.to === to)) continue;
    list.push({ field: oldField.name, path, from, to });
    grouped.set(oldField.name, list);
  }
  return grouped;
}

/** 字段内某个选择槽位上迁移选项译文键（仅内联槽位生效）；用于显式 optionRenames 提示路径。 */
function renameOptionLabelsAtPath(field: FieldDef, path: string[], from: string, to: string): void {
  let target: { source?: string; optionLabels?: OptionLabelMap } | undefined;
  if (path.length === 0 && field.type === 'enum') target = field;
  else if (path.length === 1 && path[0] === 'element' && field.type === 'array' && field.element.type === 'enum') {
    target = field.element;
  } else if (path.length === 1 && path[0] === 'value' && field.type === 'dict' && field.value.type === 'enum') {
    target = field.value;
  } else if (path.length === 1 && path[0] === 'key' && field.type === 'dict' && field.key.kind === 'enum') {
    target = field.key;
  } else if (path.length === 2 && path[0] === 'valueByKey' && field.type === 'dict') {
    const spec = hasOwnKey(field.valueByKey, path[1]) ? field.valueByKey[path[1]] : undefined;
    if (spec && spec.type === 'enum') target = spec;
  }
  if (!target || target.source !== 'inline') return;
  const nextLabels = renameOptionLabelsKey(target.optionLabels, from, to);
  if (nextLabels) target.optionLabels = nextLabels;
  else delete target.optionLabels;
}

export function updateEnumType(state: EditorSnapshot, typeName: string, meta: EnumTypeMeta): MutationResult {
  const oldType = getType(state.doc, typeName);
  if (!oldType) throw new LoomError(`选择类型「${typeName}」不存在`);
  const sanitized = sanitizeMeta(meta);
  const localization = normalizeLocalization(state.doc.localization);

  const nextName = sanitized.name;

  // 0a. 先按字段改名提示找出旧字段，并把内联选项译文按 optionRenames 提示迁移到新键；
  // 这样界面只改 options、译文仍挂在旧键时也能通过校验并保留译文。
  const renames = inferFieldRenames(oldType.fields, sanitized.fields, sanitized.fieldRenames);
  const reverseRenames = new Map<string, string>();
  for (const [oldName, newName] of renames.entries()) reverseRenames.set(newName, oldName);
  const optionHintsByOldField = groupOptionHintsByOldField(oldType, renames, sanitized.optionRenames);
  const migratedOptionFields: FieldDef[] = sanitized.fields.map((field) => {
    const copy = clonePlain(field);
    const oldField = oldType.fields.find(
      (candidate) => (renames.get(candidate.name) ?? candidate.name) === copy.name,
    );
    if (!oldField) return copy;
    for (const hint of optionHintsByOldField.get(oldField.name) ?? []) {
      renameOptionLabelsAtPath(copy, hint.path, hint.from, hint.to);
    }
    return copy;
  });
  const preparedMeta: EnumTypeMeta = { ...sanitized, fields: migratedOptionFields };

  // 0. 校验：所有类型走同一套规则；是否属于资源库大类只由字段里有没有合法的「类型」决定。
  const validationTypes = state.doc.types;
  const validationMeta: EnumTypeMeta = preparedMeta;
  const validationDoc: LoomDoc = {
    ...state.doc,
    localization,
    types: validationTypes,
  };
  validateEnumTypeMeta(validationDoc, validationMeta, typeName);

  // 1. 迁移字段目标类型名（类型重命名）并重命名类型本身。
  let workingTypes = state.doc.types.map((type) => {
    let fields = type.fields;
    if (nextName !== typeName) {
      fields = fields.map((field) => migrateFieldTargetType(field, typeName, nextName));
    }
    let nextTypeName = type.name;
    if (nextName !== typeName && type.name === typeName) nextTypeName = nextName;
    if (nextTypeName === type.name && fields === type.fields) return type;
    return { ...type, name: nextTypeName, fields };
  });

  // 2. 新字段定义（所有类型一致：不再有内置必需字段 / 锁定字段；string 字段强制 localized）。
  // 设置面板里的自引用字段仍指向「旧类型名」。在重建元素值之前先把目标迁移到新名字，
  // 否则 newDocBase 中旧类型名已不存在，normalizeFieldValue 会把自引用值清空。
  const migratedFields: FieldDef[] = validationMeta.fields.map((field) => {
    let nextField = field;
    if (nextName !== typeName) nextField = migrateFieldTargetType(nextField, typeName, nextName);
    return nextField;
  });
  const nextFields: FieldDef[] = migratedFields.map((field) => {
    const copy = clonePlain(field);
    delete (copy as { required?: boolean }).required;
    return ensureFieldLocalized(copy);
  });
  const newDocBase: LoomDoc = {
    name: state.doc.name,
    types: workingTypes,
    localization,
  };
  workingTypes = workingTypes.map((type) => {
    if (type.name !== nextName) return type;
    const lookup: EnumMigrationLookup = { oldDoc: state.doc, newDoc: newDocBase };
    const elements: Record<string, LoomElement> = {};
    for (const [elementName, element] of Object.entries(type.elements)) {
      const values: Record<string, FieldValue> = {};
      for (const field of nextFields) {
        const reverseName = reverseRenames.get(field.name);
        const sourceName: string = renames.get(field.name) ? field.name : reverseName ?? field.name;
        const oldField = oldType.fields.find((item) => item.name === sourceName);
        const hadOldValue = oldField !== undefined && element.values[sourceName] !== undefined;
        if (hadOldValue) {
          // 先按选项改名提示 / 多选↔单选迁移已有值（丢值场景在这里抛错拒绝），再走常规规范化。
          const migratedRaw = transformFieldValueForSchemaChange(
            oldType,
            oldField,
            field,
            element.values[sourceName],
            optionHintsByOldField.get(oldField.name) ?? [],
            lookup,
          );
          values[field.name] = migrateOldValueToField(oldField, field, migratedRaw, newDocBase);
        } else {
          values[field.name] = clonePlain(fieldDefaultValue(field, newDocBase));
        }
      }
      elements[elementName] = {
        values,
        ...(element.icon ? { icon: clonePlain(element.icon) } : {}),
      };
    }
    // 字段变更不影响元素顺序；用原顺序显式保留（元素名不变）。
    const derivedPrimary = hasPrimaryCategoryField({ ...type, fields: nextFields });
    return {
      ...type,
      fields: nextFields,
      primary: derivedPrimary,
      icon: validationMeta.icon ? clonePlain(validationMeta.icon) : undefined,
      cardStyle: validationMeta.cardStyle ? clonePlain(validationMeta.cardStyle) : undefined,
      elements,
      elementOrder: orderedElementNames(type),
    };
  });

  // 3. cardFields：先把旧字段名映射到新名字，再过滤。
  // 设置面板可能还带着旧字段名；统一映射到新名字后再过滤。
  const mappedCardFields = sanitized.cardFields.map((name) => renames.get(name) ?? name);
  const oldTypeForInfer: EnumType = {
    ...oldType,
    name: nextName,
    fields: oldType.fields.map((field) => {
      const renamed = renames.get(field.name);
      return renamed && renamed !== field.name ? { ...field, name: renamed } : field;
    }),
    cardFields: oldType.cardFields.map((name) => {
      const renamed = renames.get(name);
      return renamed ?? name;
    }),
  };
  const cardFields = inferCardFieldsAfterChange(oldTypeForInfer, { ...sanitized, cardFields: mappedCardFields });
  workingTypes = workingTypes.map((type) =>
    type.name === nextName ? { ...type, cardFields: cardFields.length ? cardFields : [] } : type,
  );

  // 类型改名同样会改变 arrow id 里的端点类型名：在 reconcile 剪枝前先迁移各页锚点 key。
  const typeRenameEndpoints = nextName !== typeName ? docReferenceArrowEndpoints(state.doc) : null;
  const mapTypeArrowId = typeRenameEndpoints
    ? remapArrowIdsByEndpoints(typeRenameEndpoints, (ref) =>
        ref.type === typeName ? { ...ref, type: nextName } : ref,
      )
    : null;
  const nextDoc: LoomDoc = { ...state.doc, localization, types: workingTypes };

  // 4. 更新所有页 / 表格：类型改名 + 字段改名。
  const renamedTypes = new Map<string, string>();
  if (nextName !== typeName) renamedTypes.set(typeName, nextName);
  const mapTypeName = (name: string): string => renamedTypes.get(name) ?? name;
  const nextSheets = state.layout.sheets.map((sheet) => {
    let hiddenTypes = sheet.hiddenTypes;
    if (Array.isArray(sheet.hiddenTypes) && sheet.hiddenTypes.some((key) => renamedTypes.has(key))) {
      hiddenTypes = sheet.hiddenTypes.map((key) => mapTypeName(key));
    }
    let visible = sheet.visible;
    let positions = sheet.positions;
    if (Object.keys(sheet.visible).some((key) => renamedTypes.has(key))) {
      const rebuilt: Record<string, string[]> = {};
      for (const [key, value] of Object.entries(sheet.visible)) {
        rebuilt[mapTypeName(key)] = value;
      }
      visible = rebuilt;
    }
    if (Object.keys(sheet.positions).some((key) => renamedTypes.has(key))) {
      const rebuilt: Record<string, Record<string, Point>> = {};
      for (const [key, value] of Object.entries(sheet.positions)) {
        rebuilt[mapTypeName(key)] = value;
      }
      positions = rebuilt;
    }
    const tables = sheet.tables.map((table) => {
      const targetTableType = table.enumType;
      const matchesFields = targetTableType === typeName || (nextName !== typeName && targetTableType === nextName);
      const mappedEnumType = mapTypeName(targetTableType);
      if (!matchesFields) {
        return mappedEnumType === targetTableType ? table : { ...table, enumType: mappedEnumType };
      }
      const mapName = (name: string) => renames.get(name) ?? name;
      const columnOrder = table.columnOrder.map(mapName);
      const hiddenColumns = table.hiddenColumns.map(mapName);
      const columnWidths = mapNumberRecord(table.columnWidths, mapName);
      return {
        ...table,
        enumType: mappedEnumType,
        columnOrder,
        hiddenColumns,
        ...(columnWidths ? { columnWidths } : {}),
      };
    });
    // 类型重命名：容器显式成员的 element.type 同步迁移，不能等 reconcile 按不存在清理。
    let containersChanged = false;
    const nextContainers = Array.isArray(sheet.containers)
      ? sheet.containers.map((container) => {
          if (!container || !Array.isArray(container.members)) return container;
          let memberChanged = false;
          const members = container.members.map((member) => {
            if (member.kind === 'element' && member.type === typeName && nextName !== typeName) {
              memberChanged = true;
              return { ...member, type: nextName };
            }
            return member;
          });
          if (!memberChanged) return container;
          containersChanged = true;
          return { ...container, members };
        })
      : sheet.containers;
    let arrowAnchors = sheet.arrowAnchors;
    if (mapTypeArrowId && sheet.arrowAnchors) {
      let mapId = mapTypeArrowId;
      // 代理箭头 id 也含类型名：按新旧投影的视觉端点对迁移代理锚点 key（不做字符串替换）。
      if (Object.keys(sheet.arrowAnchors).some((id) => isCollapsedProxyArrowId(id))) {
        const nextSheetForProjection: SheetMeta = {
          ...sheet,
          hiddenTypes,
          visible,
          positions,
          tables,
          containers: nextContainers,
        };
        const proxyMap = collapsedProxyAnchorIdMap(
          state.doc,
          sheet,
          nextDoc,
          nextSheetForProjection,
          (ref) => (ref.type === typeName ? { ...ref, type: nextName } : ref),
        );
        if (proxyMap.size > 0) {
          mapId = (arrowId) => proxyMap.get(arrowId) ?? mapTypeArrowId(arrowId);
        }
      }
      arrowAnchors = migrateArrowAnchorKeys(sheet.arrowAnchors, mapId);
    }
    if (
      hiddenTypes === sheet.hiddenTypes &&
      visible === sheet.visible &&
      positions === sheet.positions &&
      tables === sheet.tables &&
      !containersChanged &&
      arrowAnchors === sheet.arrowAnchors
    ) {
      return sheet;
    }
    return {
      ...sheet,
      hiddenTypes,
      visible,
      positions,
      tables,
      ...(containersChanged ? { containers: nextContainers } : {}),
      ...(arrowAnchors !== sheet.arrowAnchors ? { arrowAnchors } : {}),
    };
  });

  let nextUi = state.layout.ui;
  if (nextUi.activeType && renamedTypes.has(nextUi.activeType)) {
    nextUi = { ...nextUi, activeType: mapTypeName(nextUi.activeType) };
  }

  const nextStateRaw: EditorSnapshot = {
    doc: nextDoc,
    layout: { ...state.layout, sheets: nextSheets, ui: nextUi },
  };
  const cleanedDoc = reconcileDoc(nextStateRaw.doc);
  return { state: reconcileEditor({ ...nextStateRaw, doc: cleanedDoc }) };
}

export function deleteEnumType(state: EditorSnapshot, typeName: string): MutationResult {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);

  let refCount = 0;
  for (const other of state.doc.types) {
    if (other.name === typeName) continue;
    for (const field of other.fields) {
      if (field.type === 'enum' && field.enumType === typeName) refCount += 1;
      else if (field.type === 'array' && field.element.type === 'enum' && field.element.enumType === typeName) refCount += 1;
      else if (field.type === 'dict') {
        if (field.key.kind === 'enum' && field.key.enumType === typeName) refCount += 1;
        if (field.value.type === 'enum' && field.value.enumType === typeName) refCount += 1;
        for (const spec of Object.values(field.valueByKey)) {
          if (spec.type === 'enum' && spec.enumType === typeName) refCount += 1;
        }
      }
    }
  }
  if (refCount > 0) throw new LoomError(`选择类型「${typeName}」仍被 ${refCount} 个字段引用，先移除引用再删除`);

  const nextTypes = state.doc.types.filter((item) => item.name !== typeName);
  const nextSheets = state.layout.sheets.map((sheet) => {
    let changed = false;
    let hiddenTypes = sheet.hiddenTypes;
    if (Array.isArray(sheet.hiddenTypes) && sheet.hiddenTypes.includes(typeName)) {
      hiddenTypes = sheet.hiddenTypes.filter((name) => name !== typeName);
      changed = true;
    }
    let visible = sheet.visible;
    if (typeName in sheet.visible) {
      const rebuilt = { ...sheet.visible };
      delete rebuilt[typeName];
      visible = rebuilt;
      changed = true;
    }
    let positions = sheet.positions;
    if (typeName in sheet.positions) {
      const rebuilt = { ...sheet.positions };
      delete rebuilt[typeName];
      positions = rebuilt;
      changed = true;
    }
    const tables = sheet.tables.filter((table) => table.enumType !== typeName);
    if (tables.length !== sheet.tables.length) changed = true;
    return changed ? { ...sheet, hiddenTypes, visible, positions, tables } : sheet;
  });
  let activeType = state.layout.ui.activeType;
  if (activeType === typeName) {
    activeType = nextTypes[0]?.name ?? null;
  }
  const nextState: EditorSnapshot = {
    doc: { ...state.doc, types: nextTypes },
    layout: { ...state.layout, sheets: nextSheets, ui: { ...state.layout.ui, activeType } },
  };
  return { state: reconcileEditor(nextState) };
}

/* ── 内联选项增删改排序（资源分类等字段级选项） ───────────── */

function requireInlineEnumField(
  state: EditorSnapshot,
  typeName: string,
  fieldName: string,
): { type: EnumType; field: FieldDef & EnumSpec } {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  const field = getField(type, fieldName);
  if (!field) throw new LoomError(`字段「${fieldName}」不存在`);
  if (field.type !== 'enum' || field.source !== 'inline') {
    throw new LoomError(`字段「${fieldName}」不是内联选择字段`);
  }
  return { type, field };
}

function replaceFieldSpec(
  state: EditorSnapshot,
  typeName: string,
  fieldName: string,
  updater: (field: FieldDef & EnumSpec) => FieldDef,
): EditorSnapshot {
  const nextTypes = state.doc.types.map((type) => {
    if (type.name !== typeName) return type;
    const nextFields = type.fields.map((field) => {
      if (field.name !== fieldName) return field;
      return updater(field as FieldDef & EnumSpec);
    });
    return { ...type, fields: nextFields };
  });
  return reconcileEditor({ doc: { ...state.doc, types: nextTypes }, layout: state.layout });
}

/**
 * 给顶层内联选择字段新增一个选项（分类等）。
 * `index` 省略 = 追加到末尾；合法范围 0..options.length。
 */
export function addEnumOption(
  state: EditorSnapshot,
  typeName: string,
  fieldName: string,
  option: string,
  index?: number,
): MutationResult {
  const { field } = requireInlineEnumField(state, typeName, fieldName);
  const error = checkChoiceOptionText(option);
  if (error) throw new LoomError(error);
  const text = option.trim();
  if (field.options.includes(text)) throw new LoomError(`选项「${text}」已存在`);
  let at = field.options.length;
  if (index !== undefined) {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > field.options.length) {
      throw new LoomError('选项位置不合法');
    }
    at = index;
  }
  const nextState = replaceFieldSpec(state, typeName, fieldName, (current) => {
    const options = current.options.slice();
    options.splice(at, 0, text);
    return { ...current, options };
  });
  return { state: nextState };
}

function migrateEnumOptionInPlainValue(spec: EnumSpec, raw: unknown, from: string, to: string): unknown {
  if (spec.multiple) {
    if (!Array.isArray(raw)) return raw;
    let changed = false;
    const mapped: unknown[] = [];
    for (const item of raw) {
      const next = item === from ? to : item;
      if (next !== item) changed = true;
      if (!mapped.includes(next)) mapped.push(next);
    }
    return changed ? mapped : raw;
  }
  return raw === from ? to : raw;
}

/**
 * 重命名顶层内联选择字段的选项：同步迁移该类型所有元素值（含多选数组、多语言各语言值）
 * 与字段 default。选项不存在 / 新名非法或重名抛 LoomError。
 */
export function renameEnumOption(
  state: EditorSnapshot,
  typeName: string,
  fieldName: string,
  from: string,
  to: string,
): MutationResult {
  const { type, field } = requireInlineEnumField(state, typeName, fieldName);
  const fromName = typeof from === 'string' ? from.trim() : '';
  if (!fromName || !field.options.includes(fromName)) throw new LoomError(`选项「${fromName}」不存在`);
  const error = checkChoiceOptionText(to);
  if (error) throw new LoomError(error);
  const toName = to.trim();
  if (toName === fromName) return { state };
  if (field.options.includes(toName)) throw new LoomError(`选项「${toName}」已存在，不能重命名`);

  const migratedLabels = renameOptionLabelsKey(field.optionLabels, fromName, toName);
  const { optionLabels: _oldOptionLabels, ...fieldWithoutLabels } = field;
  const spec: FieldDef & EnumSpec = {
    ...fieldWithoutLabels,
    options: field.options.map((item) => (item === fromName ? toName : item)),
    ...(migratedLabels ? { optionLabels: migratedLabels } : {}),
  };
  const nextDefault = migrateEnumOptionInPlainValue(spec, spec.default, fromName, toName);
  const nextSpec: FieldDef & EnumSpec = { ...spec, default: nextDefault as string | string[] };

  const nextElements: Record<string, LoomElement> = {};
  for (const [elementName, element] of Object.entries(type.elements)) {
    const raw = element.values?.[fieldName];
    let nextRaw: unknown = raw;
    if (isLocalizedField(nextSpec) && isLocalizedFieldValue(nextSpec, raw, state.doc)) {
      let changed = false;
      const rebuilt: Record<string, unknown> = {};
      for (const [language, languageValue] of Object.entries(raw)) {
        const nextValue = migrateEnumOptionInPlainValue(nextSpec, languageValue, fromName, toName);
        if (nextValue !== languageValue) changed = true;
        rebuilt[language] = nextValue;
      }
      if (changed) nextRaw = rebuilt;
    } else {
      nextRaw = migrateEnumOptionInPlainValue(nextSpec, raw, fromName, toName);
    }
    if (nextRaw === raw) {
      nextElements[elementName] = element;
    } else {
      nextElements[elementName] = {
        ...element,
        values: { ...element.values, [fieldName]: nextRaw as FieldValue },
      };
    }
  }

  const nextTypes = state.doc.types.map((item) => {
    if (item.name !== typeName) return item;
    return {
      ...item,
      fields: item.fields.map((current) => (current.name === fieldName ? nextSpec : current)),
      elements: nextElements,
      elementOrder: orderedElementNames(item),
    };
  });
  const nextState = reconcileEditor({ doc: { ...state.doc, types: nextTypes }, layout: state.layout });
  return { state: nextState };
}

/**
 * 删除顶层内联选择字段的一个选项；若仍被任何元素值或字段默认值使用则拒绝并报错。
 * 计数：每个元素（多语言 / 多选值只算一次）最多 1 处，字段 default 使用再 +1。
 */
export function removeEnumOption(
  state: EditorSnapshot,
  typeName: string,
  fieldName: string,
  option: string,
): MutationResult {
  const { type, field } = requireInlineEnumField(state, typeName, fieldName);
  const optionName = typeof option === 'string' ? option.trim() : '';
  if (!optionName || !field.options.includes(optionName)) throw new LoomError(`选项「${optionName}」不存在`);

  let usage = 0;
  const usesOption = (raw: unknown): boolean => {
    const contexts = localizedContexts(field, raw, state.doc);
    for (const context of contexts) {
      if (selectedEnumNames(field, context, state.doc).includes(optionName)) return true;
    }
    return false;
  };
  for (const element of Object.values(type.elements)) {
    if (usesOption(element.values?.[fieldName])) usage += 1;
  }
  if (selectedEnumNames(field, field.default, state.doc).includes(optionName)) usage += 1;
  if (usage > 0) throw new LoomError(`选项「${optionName}」仍被 ${usage} 处使用，不能删除`);

  const nextState = replaceFieldSpec(state, typeName, fieldName, (current) => {
    const nextLabels = removeOptionLabelsKey(current.optionLabels, optionName);
    const { optionLabels: _oldOptionLabels, ...currentWithoutLabels } = current;
    return {
      ...currentWithoutLabels,
      options: current.options.filter((item) => item !== optionName),
      ...(nextLabels ? { optionLabels: nextLabels } : {}),
    };
  });
  return { state: nextState };
}

/** 重排顶层内联选择字段的选项：`orderedOptions` 必须是当前 options 的完整排列。 */
export function reorderEnumOptions(
  state: EditorSnapshot,
  typeName: string,
  fieldName: string,
  orderedOptions: string[],
): MutationResult {
  const { field } = requireInlineEnumField(state, typeName, fieldName);
  if (!Array.isArray(orderedOptions) || orderedOptions.length !== field.options.length) {
    throw new LoomError('选项顺序必须是当前选项的完整排列');
  }
  const seen = new Set<string>();
  const nextOptions: string[] = [];
  for (const item of orderedOptions) {
    if (typeof item !== 'string') throw new LoomError('选项顺序必须是当前选项的完整排列');
    const text = item.trim();
    if (!field.options.includes(text) || seen.has(text)) {
      throw new LoomError('选项顺序必须是当前选项的完整排列');
    }
    seen.add(text);
    nextOptions.push(text);
  }
  const nextState = replaceFieldSpec(state, typeName, fieldName, (current) => ({
    ...current,
    options: nextOptions,
  }));
  return { state: nextState };
}

/* ── 标签页与表格 ─────────────────────────────────────────── */

export function addSheet(state: EditorSnapshot): { state: EditorSnapshot; sheetId: string } {
  const usedNames = new Set(state.layout.sheets.map((sheet) => sheet.name));
  let index = state.layout.sheets.length + 1;
  let name = `画布页 ${index}`;
  while (usedNames.has(name)) {
    index += 1;
    name = `画布页 ${index}`;
  }
  const sheet = makeSheet(name);
  const nextState: EditorSnapshot = {
    doc: state.doc,
    layout: { ...state.layout, sheets: [...state.layout.sheets, sheet] },
  };
  return { state: nextState, sheetId: sheet.id };
}

export function removeSheet(state: EditorSnapshot, sheetId: string): MutationResult {
  requireSheet(state, sheetId);
  if (state.layout.sheets.length <= 1) throw new LoomError('至少保留一个标签页');
  const sheets = state.layout.sheets.filter((sheet) => sheet.id !== sheetId);
  return { state: { doc: state.doc, layout: { ...state.layout, sheets } } };
}

export function renameSheet(state: EditorSnapshot, sheetId: string, name: string): EditorSnapshot {
  requireSheet(state, sheetId);
  const trimmed = String(name ?? '').trim();
  if (!trimmed) throw new LoomError('标签页名称不能为空');
  const finalName = trimmed.slice(0, 40);
  return updateSheet(state, sheetId, (sheet) => (sheet.name === finalName ? sheet : { ...sheet, name: finalName }));
}

export function reorderSheets(state: EditorSnapshot, orderedIds: string[]): EditorSnapshot {
  const byId = new Map(state.layout.sheets.map((sheet) => [sheet.id, sheet]));
  const ordered: SheetMeta[] = [];
  const used = new Set<string>();
  for (const id of Array.isArray(orderedIds) ? orderedIds : []) {
    const sheet = byId.get(id);
    if (!sheet || used.has(id)) continue;
    used.add(id);
    ordered.push(sheet);
  }
  for (const sheet of state.layout.sheets) {
    if (!used.has(sheet.id)) ordered.push(sheet);
  }
  return { doc: state.doc, layout: { ...state.layout, sheets: ordered } };
}

/**
 * 按给定顺序重排选择类型（去重、忽略不存在的名字，未列出的类型按原顺序追加）。
 * 只改 doc.types；layout.visible / positions / tables 等编辑器元数据原样保留。
 */
export function reorderTypes(state: EditorSnapshot, orderedNames: string[]): EditorSnapshot {
  const byName = new Map(state.doc.types.map((type) => [type.name, type]));
  const ordered: EnumType[] = [];
  const used = new Set<string>();
  for (const name of Array.isArray(orderedNames) ? orderedNames : []) {
    if (typeof name !== 'string') continue;
    const type = byName.get(name);
    if (!type || used.has(name)) continue;
    used.add(name);
    ordered.push(type);
  }
  for (const type of state.doc.types) {
    if (used.has(type.name)) continue;
    used.add(type.name);
    ordered.push(type);
  }
  const changed =
    ordered.length !== state.doc.types.length ||
    ordered.some((type, index) => type !== state.doc.types[index]);
  if (!changed) return state;
  return { ...state, doc: { ...state.doc, types: ordered } };
}

/**
 * 按给定顺序重排某个选择类型的元素（去重、忽略不存在的名字，未列出的元素按原顺序追加）。
 * 只改 type.elementOrder；layout.visible / positions 等编辑器元数据原样保留。
 */
export function reorderElementsInType(
  state: EditorSnapshot,
  typeName: string,
  orderedNames: string[],
): EditorSnapshot {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  const nextOrder = sanitizeOrder(orderedNames, orderedElementNames(type));
  if (arrayEqual(nextOrder, type.elementOrder)) return state;
  const nextTypes = state.doc.types.map((item) =>
    item.name === typeName ? { ...item, elementOrder: nextOrder } : item,
  );
  return { ...state, doc: { ...state.doc, types: nextTypes } };
}

/**
 * 规划主语言切换：校验每个有元素的类型在目标语言下都有有效且唯一的名称译文。
 * 返回每个类型 旧键 → 目标名称 的映射；任何缺失 / 非法 / 重名直接抛 LoomError。
 */
function planSourceLanguageMigration(
  doc: LoomDoc,
  targetLanguage: string,
): Array<{ typeName: string; entries: Array<{ from: string; to: string }> }> {
  const plans: Array<{ typeName: string; entries: Array<{ from: string; to: string }> }> = [];
  for (const type of doc.types) {
    const keys = orderedElementNames(type);
    if (keys.length === 0) continue;
    const labels = type.elementLabels;
    const targets = new Map<string, string>();
    const seen = new Map<string, string>();
    const duplicateTargets = new Set<string>();
    let invalidCount = 0;
    for (const key of keys) {
      const raw =
        labels && hasOwnKey(labels, key) && isPlainObject(labels[key])
          ? labels[key][targetLanguage]
          : undefined;
      const error = checkElementLabelText(raw);
      const text = typeof raw === 'string' ? raw.trim() : '';
      // 成为元素键后 "__proto__" 会破坏普通对象键；标签本身允许，但不能切换为主语言名称。
      if (error || text === '__proto__') {
        invalidCount += 1;
        continue;
      }
      targets.set(key, text);
      if (seen.has(text)) duplicateTargets.add(text);
      else seen.set(text, key);
    }
    if (invalidCount > 0) {
      throw new LoomError(
        `类型「${type.name}」有 ${invalidCount} 个元素缺少有效的「${targetLanguage}」名称，不能切换主语言`,
      );
    }
    if (duplicateTargets.size > 0) {
      throw new LoomError(
        `类型「${type.name}」在语言「${targetLanguage}」下有 ${duplicateTargets.size} 组重复的元素名称，不能切换主语言`,
      );
    }
    plans.push({
      typeName: type.name,
      entries: keys.map((key) => ({ from: key, to: targets.get(key) ?? key })),
    });
  }
  return plans;
}

/**
 * 原子执行主语言切换：两阶段改名（唯一临时键 → 目标名称）避免目标名与现有键冲突；
 * renameElement 会迁移引用值 / 布局 / 表格 / 箭头；随后把旧主语言名称保留为旧主语言译文，
 * 新主语言译文从 elementLabels 移除（已成为元素键）。
 */
function migrateElementsToSourceLanguage(
  state: EditorSnapshot,
  localization: LocalizationConfig,
): { state: EditorSnapshot; renamed: Array<{ type: string; from: string; to: string }> } {
  const oldSource = normalizeLocalization(state.doc.localization).sourceLanguage;
  const targetSource = localization.sourceLanguage;
  if (targetSource === oldSource) {
    const reconciled = reconcileDoc({ ...state.doc, localization });
    return { state: reconcileEditor({ doc: reconciled, layout: state.layout }), renamed: [] };
  }
  const plans = planSourceLanguageMigration(state.doc, targetSource);
  if (plans.length === 0) {
    // 没有任何元素：直接切换主语言，仅规范化。
    const reconciled = reconcileDoc({ ...state.doc, localization });
    return { state: reconcileEditor({ doc: reconciled, layout: state.layout }), renamed: [] };
  }

  const originalLabelsByType = new Map<string, OptionLabelMap | undefined>();
  const usedByType = new Map<string, Set<string>>();
  for (const type of state.doc.types) {
    originalLabelsByType.set(type.name, type.elementLabels);
    usedByType.set(type.name, new Set(orderedElementNames(type)));
  }
  let counter = 0;
  const phaseEntries = plans.map((plan) => {
    const used = usedByType.get(plan.typeName) ?? new Set<string>();
    for (const entry of plan.entries) used.add(entry.to);
    return plan.entries.map((entry) => {
      let temp = '';
      do {
        temp = `__loom_source_${counter}__`;
        counter += 1;
      } while (used.has(temp));
      used.add(temp);
      return { ...entry, temp };
    });
  });

  let current = state;
  const renamed: Array<{ type: string; from: string; to: string }> = [];
  for (let index = 0; index < plans.length; index += 1) {
    for (const entry of phaseEntries[index]) {
      current = renameElement(current, plans[index].typeName, entry.from, entry.temp).state;
      renamed.push({ type: plans[index].typeName, from: entry.from, to: entry.to });
    }
  }
  for (let index = 0; index < plans.length; index += 1) {
    for (const entry of phaseEntries[index]) {
      current = renameElement(current, plans[index].typeName, entry.temp, entry.to).state;
    }
  }

  const planByType = new Map(plans.map((plan, index) => [plan.typeName, phaseEntries[index]]));
  const nextTypes = current.doc.types.map((type) => {
    const entries = planByType.get(type.name);
    if (!entries) return type;
    const originalLabels = originalLabelsByType.get(type.name);
    const nextLabels: OptionLabelMap = {};
    for (const entry of entries) {
      const oldEntries =
        originalLabels && hasOwnKey(originalLabels, entry.from) ? originalLabels[entry.from] : undefined;
      const labels: Record<string, string> = {};
      if (oldEntries && typeof oldEntries === 'object') {
        for (const [language, text] of Object.entries(oldEntries)) {
          if (language === targetSource || language === oldSource) continue;
          if (!localization.languages.includes(language)) continue;
          if (typeof text !== 'string' || !text.trim()) continue;
          labels[language] = text.trim();
        }
      }
      if (localization.languages.includes(oldSource)) labels[oldSource] = entry.from;
      if (Object.keys(labels).length > 0) nextLabels[entry.to] = labels;
    }
    const { elementLabels: _oldElementLabels, ...rest } = type;
    return {
      ...rest,
      ...(Object.keys(nextLabels).length > 0 ? { elementLabels: nextLabels } : {}),
    };
  });

  const reconciled = reconcileDoc({
    ...current.doc,
    types: nextTypes,
    localization,
  });
  return { state: reconcileEditor({ doc: reconciled, layout: current.layout }), renamed };
}

/**
 * 更新多语言配置：至少保留 1 个语言；displayLanguage 不在语言列表中时自动加入
 * （未提供显示语言则回退到第一个）。解除当前主语言会被拒绝（除非显式给新的合法主语言）。
 * 主语言切换时原子迁移所有元素键 / 引用 / 布局 / 表格 / 箭头与标签译文。
 */
export function updateLocalization(
  state: EditorSnapshot,
  next: Partial<LocalizationConfig> | LocalizationConfig,
): MutationResult {
  const current = normalizeLocalization(state.doc.localization);
  const input = isPlainObject(next) ? (next as Record<string, unknown>) : {};
  let languages: string[];
  if (input.languages !== undefined) {
    if (!Array.isArray(input.languages)) throw new LoomError('数据语言列表不合法');
    languages = [];
    const seen = new Set<string>();
    for (const item of input.languages) {
      if (typeof item !== 'string') continue;
      const code = item.trim();
      if (!code || seen.has(code)) continue;
      seen.add(code);
      languages.push(code);
    }
    if (languages.length === 0) throw new LoomError('至少保留一种数据语言');
  } else {
    languages = current.languages.slice();
  }
  const explicitDisplay =
    typeof input.displayLanguage === 'string' && input.displayLanguage.trim()
      ? input.displayLanguage.trim()
      : '';
  let displayLanguage: string;
  if (explicitDisplay) {
    displayLanguage = explicitDisplay;
    if (!languages.includes(displayLanguage)) languages = [...languages, displayLanguage];
  } else if (languages.includes(current.displayLanguage)) {
    displayLanguage = current.displayLanguage;
  } else {
    displayLanguage = languages[0];
  }
  const explicitSource =
    typeof input.sourceLanguage === 'string' && input.sourceLanguage.trim()
      ? input.sourceLanguage.trim()
      : '';
  let sourceLanguage = explicitSource || current.sourceLanguage;
  // 显式给出的新主语言不在列表中时补入列表（与 displayLanguage 的处理一致）；
  // 但只是“删除当前主语言”而没有真正的新主语言时必须拒绝。
  if (explicitSource && explicitSource !== current.sourceLanguage && !languages.includes(explicitSource)) {
    languages = [...languages, explicitSource];
  }
  if (!languages.includes(sourceLanguage)) {
    throw new LoomError('不能从支持的数据语言中移除当前主语言，请先切换主语言');
  }
  const localization = normalizeLocalization({ languages, displayLanguage, sourceLanguage });
  const migrated = migrateElementsToSourceLanguage(state, localization);
  return {
    state: migrated.state,
    ...(migrated.renamed.length > 0 ? { renamed: migrated.renamed } : {}),
  };
}

/** 设置 / 清除选择类型图标（null 表示清除）。 */
export function setTypeIcon(state: EditorSnapshot, typeName: string, icon: IconRef | null): MutationResult {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  const normalized = icon === null ? undefined : normalizeIconRef(icon);
  if (icon !== null && !normalized) throw new LoomError('图标配置不合法');
  const nextTypes = state.doc.types.map((item) =>
    item.name === typeName
      ? { ...item, icon: normalized ? clonePlain(normalized) : undefined }
      : item,
  );
  return { state: { ...state, doc: { ...state.doc, types: nextTypes } } };
}

/** 设置 / 清除元素图标（null 表示清除；复制元素时图标会一起复制）。 */
export function setElementIcon(
  state: EditorSnapshot,
  typeName: string,
  name: string,
  icon: IconRef | null,
): MutationResult {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  if (!hasOwnKey(type.elements, name)) throw new LoomError(`元素「${name}」不存在`);
  const normalized = icon === null ? undefined : normalizeIconRef(icon);
  if (icon !== null && !normalized) throw new LoomError('图标配置不合法');
  const nextElements: Record<string, LoomElement> = {};
  for (const [elementName, element] of Object.entries(type.elements)) {
    if (elementName !== name) {
      nextElements[elementName] = element;
      continue;
    }
    const { icon: _oldIcon, ...rest } = element;
    nextElements[elementName] = normalized ? { ...rest, icon: clonePlain(normalized) } : rest;
  }
  const nextTypes = state.doc.types.map((item) =>
    item.name === typeName ? { ...item, elements: nextElements } : item,
  );
  return { state: { ...state, doc: { ...state.doc, types: nextTypes } } };
}

/**
 * 写入 / 清除元素在非主语言下的显示名称译文（元素键不变）。
 * 主语言名称必须通过 renameElement 修改；空串提交视为清除译文。
 */
export function setElementLabelValue(
  state: EditorSnapshot,
  typeName: string,
  elementName: string,
  language: string,
  value: string,
): MutationResult {
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  if (!hasOwnKey(type.elements, elementName)) throw new LoomError(`元素「${elementName}」不存在`);
  const localization = normalizeLocalization(state.doc.localization);
  if (language === localization.sourceLanguage) {
    throw new LoomError('主语言名称请直接重命名元素');
  }
  if (!localization.languages.includes(language)) {
    throw new LoomError(`语言「${language}」未启用`);
  }
  const text = typeof value === 'string' ? value.trim() : '';
  if (text) {
    const error = checkElementLabelText(value);
    if (error) throw new LoomError(error);
  }
  const existing =
    type.elementLabels &&
    hasOwnKey(type.elementLabels, elementName) &&
    type.elementLabels[elementName] &&
    typeof type.elementLabels[elementName] === 'object'
      ? type.elementLabels[elementName][language] ?? ''
      : '';
  if (existing === text) return { state };
  const nextLabels = setElementLabel(type.elementLabels, elementName, language, text, localization.sourceLanguage);
  const { elementLabels: _oldElementLabels, ...typeWithoutLabels } = type;
  const nextType = {
    ...typeWithoutLabels,
    ...(nextLabels ? { elementLabels: nextLabels } : {}),
  };
  const nextTypes = state.doc.types.map((item) => (item.name === typeName ? nextType : item));
  return { state: { ...state, doc: { ...state.doc, types: nextTypes } } };
}

export function createTable(
  state: EditorSnapshot,
  sheetId: string,
  typeName: string,
  x: number,
  y: number,
): { state: EditorSnapshot; tableId: string } {
  requireSheet(state, sheetId);
  const type = getType(state.doc, typeName);
  if (!type) throw new LoomError(`选择类型「${typeName}」不存在`);
  const table: TableState = {
    id: uid('t'),
    enumType: typeName,
    columnOrder: type.fields.map((field) => field.name),
    hiddenColumns: [],
    rowOrder: orderedElementNames(type),
    hiddenRows: [],
    columnWidths: {},
    rowHeights: {},
    x: finiteNumber(x) ?? 0,
    y: finiteNumber(y) ?? 0,
  };
  const nextState = updateSheet(state, sheetId, (sheet) => ({ ...sheet, tables: [...sheet.tables, table] }));
  return { state: nextState, tableId: table.id };
}

function sanitizeOrder(input: unknown, valid: string[]): string[] {
  const validSet = new Set(valid);
  const seen = new Set<string>();
  const out: string[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item !== 'string' || !validSet.has(item) || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
  }
  for (const item of valid) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function sanitizeHidden(input: unknown, order: string[]): string[] {
  if (!Array.isArray(input)) return [];
  const allowed = new Set(order);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string' || !allowed.has(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** 清洗「名称 → 尺寸」映射：只保留有效键并 clamp 到范围内；空结果返回 undefined。 */
function sanitizeSizeMap(
  input: unknown,
  validKeys: string[],
  min: number,
  max: number,
): Record<string, number> | undefined {
  if (!isPlainObject(input)) return undefined;
  const valid = new Set(validKeys);
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!valid.has(key)) continue;
    const numeric = finiteNumber(value);
    if (numeric === undefined) continue;
    out[key] = Math.min(max, Math.max(min, numeric));
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function numberRecordEqual(
  a: Record<string, number> | undefined,
  b: Record<string, number> | undefined,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => hasOwnKey(b, key) && a[key] === b[key]);
}

function clampTableSize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function reconcileTable(table: TableState, type: EnumType | undefined): TableState | null {
  if (!type) return null;
  const fields = type.fields.map((field) => field.name);
  const elements = orderedElementNames(type);
  const columnOrder = sanitizeOrder(table.columnOrder, fields);
  const hiddenColumns = sanitizeHidden(table.hiddenColumns, columnOrder);
  const rowOrder = sanitizeOrder(table.rowOrder, elements);
  const hiddenRows = sanitizeHidden(table.hiddenRows, rowOrder);
  const columnWidths = sanitizeSizeMap(
    table.columnWidths,
    fields,
    TABLE_SIZE_LIMITS.columnWidth.min,
    TABLE_SIZE_LIMITS.columnWidth.max,
  );
  const rowHeights = sanitizeSizeMap(
    table.rowHeights,
    elements,
    TABLE_SIZE_LIMITS.rowHeight.min,
    TABLE_SIZE_LIMITS.rowHeight.max,
  );
  const firstColWidthRaw = finiteNumber(table.firstColWidth);
  const firstColWidth =
    firstColWidthRaw === undefined
      ? undefined
      : clampTableSize(
          firstColWidthRaw,
          TABLE_SIZE_LIMITS.firstColWidth.min,
          TABLE_SIZE_LIMITS.firstColWidth.max,
        );
  const x = finiteNumber(table.x) ?? 0;
  const y = finiteNumber(table.y) ?? 0;
  const unchanged =
    x === table.x &&
    y === table.y &&
    firstColWidth === table.firstColWidth &&
    numberRecordEqual(columnWidths, table.columnWidths) &&
    numberRecordEqual(rowHeights, table.rowHeights) &&
    finalHiddenOrderEqual(hiddenColumns, table.hiddenColumns) &&
    arrayEqual(columnOrder, table.columnOrder) &&
    arrayEqual(rowOrder, table.rowOrder) &&
    arrayEqual(hiddenRows, table.hiddenRows);
  if (unchanged) return table;
  const next: TableState = {
    id: table.id,
    enumType: table.enumType,
    columnOrder,
    hiddenColumns,
    rowOrder,
    hiddenRows,
    x,
    y,
  };
  if (columnWidths) next.columnWidths = columnWidths;
  if (rowHeights) next.rowHeights = rowHeights;
  if (firstColWidth !== undefined) next.firstColWidth = firstColWidth;
  return next;
}

function hiddenEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((item) => set.has(item));
}

function finalHiddenOrderEqual(a: string[], b: string[]): boolean {
  return hiddenEqual(a, b);
}

function arrayEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

export function updateTable(state: EditorSnapshot, sheetId: string, tableId: string, patch: TablePatch): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const index = sheet.tables.findIndex((table) => table.id === tableId);
    if (index < 0) throw new LoomError('表格不存在');
    const table = sheet.tables[index];
    const type = getType(state.doc, table.enumType);
    const fields = type ? type.fields.map((field) => field.name) : [];
    const elements = type ? orderedElementNames(type) : [];

    const next: TableState = { ...table };
    if (patch.x !== undefined) next.x = finiteNumber(patch.x) ?? next.x;
    if (patch.y !== undefined) next.y = finiteNumber(patch.y) ?? next.y;
    if (patch.columnOrder !== undefined) {
      next.columnOrder = sanitizeOrder(patch.columnOrder, fields);
    }
    if (patch.rowOrder !== undefined) {
      next.rowOrder = sanitizeOrder(patch.rowOrder, elements);
    }
    if (patch.hiddenColumns !== undefined) {
      next.hiddenColumns = sanitizeHidden(patch.hiddenColumns, next.columnOrder);
    } else if (patch.columnOrder !== undefined) {
      next.hiddenColumns = sanitizeHidden(table.hiddenColumns, next.columnOrder);
    }
    if (patch.hiddenRows !== undefined) {
      next.hiddenRows = sanitizeHidden(patch.hiddenRows, next.rowOrder);
    } else if (patch.rowOrder !== undefined) {
      next.hiddenRows = sanitizeHidden(table.hiddenRows, next.rowOrder);
    }
    if (patch.columnWidths !== undefined) {
      // 合并而不是整表替换：拖动单列时不会丢失其它列的宽度覆盖。
      const merged = sanitizeSizeMap(
        { ...(table.columnWidths ?? {}), ...(isPlainObject(patch.columnWidths) ? patch.columnWidths : {}) },
        fields,
        TABLE_SIZE_LIMITS.columnWidth.min,
        TABLE_SIZE_LIMITS.columnWidth.max,
      );
      if (merged) next.columnWidths = merged;
      else delete next.columnWidths;
    }
    if (patch.rowHeights !== undefined) {
      const merged = sanitizeSizeMap(
        { ...(table.rowHeights ?? {}), ...(isPlainObject(patch.rowHeights) ? patch.rowHeights : {}) },
        elements,
        TABLE_SIZE_LIMITS.rowHeight.min,
        TABLE_SIZE_LIMITS.rowHeight.max,
      );
      if (merged) next.rowHeights = merged;
      else delete next.rowHeights;
    }
    if (patch.firstColWidth !== undefined) {
      const width = finiteNumber(patch.firstColWidth);
      if (width === undefined) delete next.firstColWidth;
      else {
        next.firstColWidth = clampTableSize(
          width,
          TABLE_SIZE_LIMITS.firstColWidth.min,
          TABLE_SIZE_LIMITS.firstColWidth.max,
        );
      }
    }
    const reconciled = reconcileTable(next, type) ?? next;
    if (reconciled === table) return sheet;
    const tables = sheet.tables.slice();
    tables[index] = reconciled;
    return { ...sheet, tables };
  });
}

/** 从所有容器的显式成员里移除满足条件的引用；未变化的容器 / 数组复用原引用。 */
function withoutContainerMembers(
  containers: ContainerState[],
  predicate: (member: ContainerMemberRef) => boolean,
): ContainerState[] {
  let changed = false;
  const next = containers.map((container) => {
    if (!container || !Array.isArray(container.members)) return container;
    let listChanged = false;
    const members = container.members.filter((member) => {
      if (!isContainerMemberRef(member)) return true;
      if (predicate(member)) {
        listChanged = true;
        return false;
      }
      return true;
    });
    if (!listChanged) return container;
    changed = true;
    return { ...container, members };
  });
  return changed ? next : containers;
}

export function deleteTable(state: EditorSnapshot, sheetId: string, tableId: string): EditorSnapshot {
  requireSheet(state, sheetId);
  if (!requireSheet(state, sheetId).tables.some((table) => table.id === tableId)) {
    throw new LoomError('表格不存在');
  }
  return updateSheet(state, sheetId, (sheet) => {
    // 成员引用随对象删除一起清理（不能等 reconcile：deleteTable 不触发 reconcile）。
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    const nextContainers = withoutContainerMembers(
      containers,
      (member) => member.kind === 'table' && member.id === tableId,
    );
    return {
      ...sheet,
      tables: sheet.tables.filter((table) => table.id !== tableId),
      ...(nextContainers !== containers ? { containers: nextContainers } : {}),
    };
  });
}

/* ── 装饰对象：注释文本框 / 容器 / 形状 ───────────────────── */

/** 容器标题中的换行 / 控制字符（C0、DEL、C1）。 */
const DECORATION_TITLE_CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;

function clampDecorationSize(
  value: number,
  limit: { readonly min: number; readonly max: number },
): number {
  return Math.min(limit.max, Math.max(limit.min, value));
}

/**
 * 容器标题规整：换行 / 控制字符 → 空格，去首尾空白，按 Unicode 码点截断至
 * CONTAINER_TITLE_MAX_LENGTH。非字符串按空串处理。
 */
export function sanitizeContainerTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(DECORATION_TITLE_CONTROL_PATTERN, ' ').trim();
  return Array.from(cleaned).slice(0, CONTAINER_TITLE_MAX_LENGTH).join('');
}

/**
 * 形状颜色：仅 #rgb / #rrggbb / #rrggbbaa 合法（忽略首尾空白，保留大小写）；否则回退 fallback。
 * 与 geometry.isValidShapeColor 共用同一判定。
 */
function normalizeShapeColor(raw: unknown, fallback: string): string {
  return isValidShapeColor(raw) ? raw.trim() : fallback;
}

/**
 * 清洗文本框列表（解析 / reconcile / 序列化共用）：
 * - 非数组 → []，非对象项跳过；
 * - id 缺失 / 重复 → uid('tb')；
 * - x/y 非有限 → 0；w/h 非有限 → 默认尺寸，否则 clamp 到 TEXT_BOX_LIMITS；
 * - markdown 非字符串 → 空串（合法字符串原样保留，含空串与控制字符）。
 * - lockAspect 仅严格为 true 时保留（true 写出 lockAspect:true；false / 缺省 / 非 boolean 丢弃该字段）。
 * 无需改动的项保持原对象引用，便于 reconcile 判断是否有变化。
 */
export function normalizeTextBoxes(raw: unknown): TextBoxState[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: TextBoxState[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    let id = typeof item.id === 'string' && item.id ? item.id : uid('tb');
    while (seenIds.has(id)) id = uid('tb');
    seenIds.add(id);
    const x = finiteNumber(item.x) ?? 0;
    const y = finiteNumber(item.y) ?? 0;
    const rawW = finiteNumber(item.w);
    const rawH = finiteNumber(item.h);
    const w = clampDecorationSize(rawW === undefined ? TEXT_BOX_SIZE.w : rawW, TEXT_BOX_LIMITS.w);
    const h = clampDecorationSize(rawH === undefined ? TEXT_BOX_SIZE.h : rawH, TEXT_BOX_LIMITS.h);
    const markdown = typeof item.markdown === 'string' ? item.markdown : '';
    const lockAspect = item.lockAspect === true;
    const lockAspectClean = lockAspect || item.lockAspect === undefined;
    if (
      id === item.id &&
      x === item.x &&
      y === item.y &&
      w === item.w &&
      h === item.h &&
      markdown === item.markdown &&
      lockAspectClean
    ) {
      result.push(item as unknown as TextBoxState);
      continue;
    }
    result.push({ id, x, y, w, h, markdown, ...(lockAspect ? { lockAspect: true } : {}) });
  }
  return result;
}

/**
 * 清洗 members 字段：保留 undefined（旧文档）与 []（显式空）的区别；
 * 数组只保留合法引用（kind 合法、字符串非空），去重并保持原顺序，去掉多余字段；
 * 非数组按缺省（undefined）处理。clean 表示原数组无需重建。
 */
function normalizeContainerMemberList(raw: unknown): {
  members: ContainerMemberRef[] | undefined;
  clean: boolean;
} {
  if (raw === undefined) return { members: undefined, clean: true };
  if (!Array.isArray(raw)) return { members: undefined, clean: false };
  const out: ContainerMemberRef[] = [];
  const seen = new Set<string>();
  let clean = true;
  for (const entry of raw as unknown[]) {
    if (!isContainerMemberRef(entry)) {
      clean = false;
      continue;
    }
    const keys = Object.keys(entry);
    let member: ContainerMemberRef;
    if (entry.kind === 'element') {
      if (keys.length !== 3) clean = false;
      member = { kind: 'element', type: entry.type, name: entry.name };
    } else {
      if (keys.length !== 2) clean = false;
      member = { kind: entry.kind, id: entry.id };
    }
    const key = containerMemberKey(member);
    if (seen.has(key)) {
      clean = false;
      continue;
    }
    seen.add(key);
    out.push(member);
  }
  if (out.length !== raw.length) clean = false;
  return { members: out, clean };
}

/**
 * 清洗容器列表（规则同 normalizeTextBoxes）：title 经 sanitizeContainerTitle 规整；
 * id 缺失 / 重复 → uid('ct')；collapsed 仅在严格为 true 时保留（false / 缺省 / 非 boolean 视为展开）。
 * lockAspect 同样仅在严格为 true 时保留（false / 缺省 / 非 boolean 视为不锁定并丢弃该字段）。
 * members：保留 undefined（旧文档，待迁移）与 []（显式空）的区别；结构清洗见 normalizeContainerMemberList。
 */
export function normalizeContainers(raw: unknown): ContainerState[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: ContainerState[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    let id = typeof item.id === 'string' && item.id ? item.id : uid('ct');
    while (seenIds.has(id)) id = uid('ct');
    seenIds.add(id);
    const x = finiteNumber(item.x) ?? 0;
    const y = finiteNumber(item.y) ?? 0;
    const rawW = finiteNumber(item.w);
    const rawH = finiteNumber(item.h);
    const w = clampDecorationSize(rawW === undefined ? CONTAINER_SIZE.w : rawW, CONTAINER_LIMITS.w);
    const h = clampDecorationSize(rawH === undefined ? CONTAINER_SIZE.h : rawH, CONTAINER_LIMITS.h);
    const title = sanitizeContainerTitle(item.title);
    const collapsed = item.collapsed === true;
    const collapsedClean = collapsed ? item.collapsed === true : item.collapsed === undefined;
    const lockAspect = item.lockAspect === true;
    const lockAspectClean = lockAspect || item.lockAspect === undefined;
    const rawMembers = (item as { members?: unknown }).members;
    const normalizedMembers = normalizeContainerMemberList(rawMembers);
    const membersClean = normalizedMembers.clean;
    let members: ContainerMemberRef[] | undefined;
    if (normalizedMembers.members !== undefined) {
      members = membersClean ? (rawMembers as ContainerMemberRef[]) : normalizedMembers.members;
    }
    if (
      id === item.id &&
      x === item.x &&
      y === item.y &&
      w === item.w &&
      h === item.h &&
      title === item.title &&
      collapsedClean &&
      lockAspectClean &&
      membersClean
    ) {
      result.push(item as unknown as ContainerState);
      continue;
    }
    result.push({
      id,
      title,
      x,
      y,
      w,
      h,
      ...(members !== undefined ? { members } : {}),
      ...(collapsed ? { collapsed: true } : {}),
      ...(lockAspect ? { lockAspect: true } : {}),
    });
  }
  return result;
}

/**
 * 清洗形状列表：
 * - 未知 / 非法 shape 种类回退为 'rectangle'；
 * - fill / stroke 不合法 → DEFAULT_SHAPE_FILL / DEFAULT_SHAPE_STROKE；
 * - strokeWidth 非有限 → DEFAULT_SHAPE_STROKE_WIDTH，否则 clamp 到 [0, 40]；
 * - svg：仅接受长度不超过 SHAPE_SVG_MAX_LENGTH 的字符串并原样保留（含空串 '' 与首尾空白）。
 *   '' 是有效的「用户清空」状态，必须保留而不能丢弃回 undefined，否则右栏编辑器会被预设模板重置；
 *   非字符串 / 超长 → 丢弃该字段（超长整体丢弃而不是截断，避免把源码截成半截 SVG）；
 * - lockAspect 仅严格为 true 时保留（true 写出 lockAspect:true；false / 缺省 / 非 boolean 丢弃该字段）；
 * - 其余尺寸 / id 规则与文本框一致，id 缺失 / 重复 → uid('sh')。
 */
export function normalizeShapes(raw: unknown): ShapeState[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: ShapeState[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    let id = typeof item.id === 'string' && item.id ? item.id : uid('sh');
    while (seenIds.has(id)) id = uid('sh');
    seenIds.add(id);
    const x = finiteNumber(item.x) ?? 0;
    const y = finiteNumber(item.y) ?? 0;
    const rawW = finiteNumber(item.w);
    const rawH = finiteNumber(item.h);
    const w = clampDecorationSize(rawW === undefined ? SHAPE_SIZE.w : rawW, SHAPE_LIMITS.w);
    const h = clampDecorationSize(rawH === undefined ? SHAPE_SIZE.h : rawH, SHAPE_LIMITS.h);
    const shape = isShapeKind(item.shape) ? item.shape : 'rectangle';
    const fill = normalizeShapeColor(item.fill, DEFAULT_SHAPE_FILL);
    const stroke = normalizeShapeColor(item.stroke, DEFAULT_SHAPE_STROKE);
    const rawStrokeWidth = finiteNumber(item.strokeWidth);
    const strokeWidth =
      rawStrokeWidth === undefined
        ? DEFAULT_SHAPE_STROKE_WIDTH
        : clampDecorationSize(rawStrokeWidth, SHAPE_STROKE_WIDTH_LIMITS);
    const rawSvg = item.svg;
    let svg: string | undefined;
    if (typeof rawSvg === 'string' && rawSvg.length <= SHAPE_SVG_MAX_LENGTH) {
      svg = rawSvg;
    }
    const lockAspect = item.lockAspect === true;
    const lockAspectClean = lockAspect || item.lockAspect === undefined;
    if (
      id === item.id &&
      x === item.x &&
      y === item.y &&
      w === item.w &&
      h === item.h &&
      shape === item.shape &&
      fill === item.fill &&
      stroke === item.stroke &&
      strokeWidth === item.strokeWidth &&
      svg === rawSvg &&
      lockAspectClean
    ) {
      result.push(item as unknown as ShapeState);
      continue;
    }
    result.push({
      id,
      shape,
      x,
      y,
      w,
      h,
      fill,
      stroke,
      strokeWidth,
      ...(svg !== undefined ? { svg } : {}),
      ...(lockAspect ? { lockAspect: true } : {}),
    });
  }
  return result;
}

/** 在指定页指定位置创建注释文本框：默认尺寸、markdown 为空串。 */
export function createTextBox(
  state: EditorSnapshot,
  sheetId: string,
  x: number,
  y: number,
): { state: EditorSnapshot; textBoxId: string } {
  requireSheet(state, sheetId);
  const textBox: TextBoxState = {
    id: uid('tb'),
    x: finiteNumber(x) ?? 0,
    y: finiteNumber(y) ?? 0,
    w: TEXT_BOX_SIZE.w,
    h: TEXT_BOX_SIZE.h,
    markdown: '',
  };
  const nextState = updateSheet(state, sheetId, (sheet) => {
    const textBoxes = Array.isArray(sheet.textBoxes) ? sheet.textBoxes : [];
    return { ...sheet, textBoxes: [...textBoxes, textBox] };
  });
  return { state: nextState, textBoxId: textBox.id };
}

/**
 * 更新注释文本框。x/y 需为有限数字，否则保留原值；w/h clamp 到 TEXT_BOX_LIMITS；
 * markdown 为字符串时原样写入（允许空串）；lockAspect 仅接受 boolean：true 写入 lockAspect:true，
 * false 删除该字段（不写 false），非 boolean 忽略；未给出 lockAspect 时保持现状。
 * 无任何字段变化时返回原快照引用。未知页抛 LoomError，未知文本框 id 原样返回。
 */
export function updateTextBox(
  state: EditorSnapshot,
  sheetId: string,
  textBoxId: string,
  patch: TextBoxPatch,
): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const textBoxes = Array.isArray(sheet.textBoxes) ? sheet.textBoxes : [];
    const index = textBoxes.findIndex((item) => item.id === textBoxId);
    // 未知 id：原样返回（控件可能已被删除 / 过期事件），不打断画布交互。
    if (index < 0) return sheet;
    const box = textBoxes[index];
    const changes: TextBoxPatch = isPlainObject(patch) ? patch : {};
    const nextX = finiteNumber(changes.x);
    const nextY = finiteNumber(changes.y);
    const nextW = finiteNumber(changes.w);
    const nextH = finiteNumber(changes.h);
    const currentLockAspect = box.lockAspect === true;
    const nextLockAspect =
      typeof changes.lockAspect === 'boolean' ? changes.lockAspect : currentLockAspect;
    const { lockAspect: _previousLockAspect, ...boxRest } = box;
    const next: TextBoxState = {
      ...boxRest,
      x: nextX ?? box.x,
      y: nextY ?? box.y,
      w: nextW === undefined ? box.w : clampDecorationSize(nextW, TEXT_BOX_LIMITS.w),
      h: nextH === undefined ? box.h : clampDecorationSize(nextH, TEXT_BOX_LIMITS.h),
      markdown: typeof changes.markdown === 'string' ? changes.markdown : box.markdown,
      ...(nextLockAspect ? { lockAspect: true } : {}),
    };
    if (
      next.x === box.x &&
      next.y === box.y &&
      next.w === box.w &&
      next.h === box.h &&
      next.markdown === box.markdown &&
      nextLockAspect === currentLockAspect
    ) {
      return sheet;
    }
    const updated = textBoxes.slice();
    updated[index] = next;
    return { ...sheet, textBoxes: updated };
  });
}

/** 删除注释文本框。未知页抛 LoomError，未知文本框 id 原样返回。 */
export function deleteTextBox(state: EditorSnapshot, sheetId: string, textBoxId: string): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const textBoxes = Array.isArray(sheet.textBoxes) ? sheet.textBoxes : [];
    if (!textBoxes.some((item) => item.id === textBoxId)) return sheet;
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    const nextContainers = withoutContainerMembers(
      containers,
      (member) => member.kind === 'text-box' && member.id === textBoxId,
    );
    return {
      ...sheet,
      textBoxes: textBoxes.filter((item) => item.id !== textBoxId),
      ...(nextContainers !== containers ? { containers: nextContainers } : {}),
    };
  });
}

/** 在指定页指定位置创建容器：默认尺寸、空标题（空标题不渲染标题栏）；新容器写显式空成员，不自动吸卡片。 */
export function createContainer(
  state: EditorSnapshot,
  sheetId: string,
  x: number,
  y: number,
): { state: EditorSnapshot; containerId: string } {
  requireSheet(state, sheetId);
  const container: ContainerState = {
    id: uid('ct'),
    title: '',
    x: finiteNumber(x) ?? 0,
    y: finiteNumber(y) ?? 0,
    w: CONTAINER_SIZE.w,
    h: CONTAINER_SIZE.h,
    members: [],
  };
  const nextState = updateSheet(state, sheetId, (sheet) => {
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    return { ...sheet, containers: [...containers, container] };
  });
  return { state: nextState, containerId: container.id };
}

/**
 * 更新容器。title 仅接受字符串，写入前经 sanitizeContainerTitle 规整（换行 / 控制字符 → 空格，
 * 去首尾空白，截断上限 CONTAINER_TITLE_MAX_LENGTH）；w/h clamp 到 CONTAINER_LIMITS；
 * collapsed 仅接受 boolean（true = 收起，false = 展开；非 boolean 忽略）。折叠只是视图状态，
 * 不改变 x/y/w/h，也不影响 containerMembers 的几何判定。
 * lockAspect 仅接受 boolean：true 写入 lockAspect:true，false 删除该字段（不写 false），
 * 非 boolean 忽略；未给出时保持现状。无任何字段变化时返回原快照引用。
 * 未知页抛 LoomError，未知容器 id 原样返回。
 */
export function updateContainer(
  state: EditorSnapshot,
  sheetId: string,
  containerId: string,
  patch: ContainerPatch,
): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    const index = containers.findIndex((item) => item.id === containerId);
    if (index < 0) return sheet;
    const container = containers[index];
    const changes: ContainerPatch = isPlainObject(patch) ? patch : {};
    const nextX = finiteNumber(changes.x);
    const nextY = finiteNumber(changes.y);
    const nextW = finiteNumber(changes.w);
    const nextH = finiteNumber(changes.h);
    const currentCollapsed = container.collapsed === true;
    const nextCollapsed =
      typeof changes.collapsed === 'boolean' ? changes.collapsed : currentCollapsed;
    const currentLockAspect = container.lockAspect === true;
    const nextLockAspect =
      typeof changes.lockAspect === 'boolean' ? changes.lockAspect : currentLockAspect;
    const x = nextX ?? container.x;
    const y = nextY ?? container.y;
    const w = nextW === undefined ? container.w : clampDecorationSize(nextW, CONTAINER_LIMITS.w);
    const h = nextH === undefined ? container.h : clampDecorationSize(nextH, CONTAINER_LIMITS.h);
    const title = typeof changes.title === 'string' ? sanitizeContainerTitle(changes.title) : container.title;
    if (
      x === container.x &&
      y === container.y &&
      w === container.w &&
      h === container.h &&
      title === container.title &&
      nextCollapsed === currentCollapsed &&
      nextLockAspect === currentLockAspect
    ) {
      return sheet;
    }
    const {
      collapsed: _previousCollapsed,
      lockAspect: _previousLockAspect,
      ...containerRest
    } = container;
    const next: ContainerState = {
      ...containerRest,
      x,
      y,
      w,
      h,
      title,
      ...(nextCollapsed ? { collapsed: true } : {}),
      ...(nextLockAspect ? { lockAspect: true } : {}),
    };
    const updated = containers.slice();
    updated[index] = next;
    return { ...sheet, containers: updated };
  });
}

/** 删除容器。未知页抛 LoomError，未知容器 id 原样返回。 */
export function deleteContainer(state: EditorSnapshot, sheetId: string, containerId: string): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    if (!containers.some((item) => item.id === containerId)) return sheet;
    return { ...sheet, containers: containers.filter((item) => item.id !== containerId) };
  });
}

/* ── 容器成员归属（显式 members，事件驱动更新） ───────────── */

/** 本次落定 / 归属判定的对象集合；只影响这里列出的对象。 */
export interface ContainerMemberTargets {
  elements?: ElementRef[];
  tableIds?: string[];
  textBoxIds?: string[];
  shapeIds?: string[];
}

/** 把 targets 规范化为去重后的成员引用列表（顺序：elements → tables → 文本框 → 形状）。 */
function collectContainerMemberTargets(
  targets: ContainerMemberTargets | null | undefined,
): ContainerMemberRef[] {
  const out: ContainerMemberRef[] = [];
  const seen = new Set<string>();
  const push = (member: ContainerMemberRef): void => {
    if (!isContainerMemberRef(member)) return;
    const key = containerMemberKey(member);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(member);
  };
  const raw: ContainerMemberTargets = targets && typeof targets === 'object' ? targets : {};
  if (Array.isArray(raw.elements)) {
    for (const ref of raw.elements) {
      if (!ref || typeof ref.type !== 'string' || typeof ref.name !== 'string') continue;
      push({ kind: 'element', type: ref.type, name: ref.name });
    }
  }
  if (Array.isArray(raw.tableIds)) {
    for (const id of raw.tableIds) {
      if (typeof id === 'string' && id.length > 0) push({ kind: 'table', id });
    }
  }
  if (Array.isArray(raw.textBoxIds)) {
    for (const id of raw.textBoxIds) {
      if (typeof id === 'string' && id.length > 0) push({ kind: 'text-box', id });
    }
  }
  if (Array.isArray(raw.shapeIds)) {
    for (const id of raw.shapeIds) {
      if (typeof id === 'string' && id.length > 0) push({ kind: 'shape', id });
    }
  }
  return out;
}

/**
 * 把一个成员引用重新归属到 ownerId（null = 无主）：从其它容器移除，加入 owner（已存在则保持原位置）。
 * 只重建发生变化的容器对象；没有任何变化时返回原 containers 数组引用。
 */
function reassignContainerMember(
  containers: ContainerState[],
  member: ContainerMemberRef,
  ownerId: string | null,
): ContainerState[] {
  const key = containerMemberKey(member);
  let changed = false;
  const next = containers.map((container) => {
    if (!container) return container;
    const current = Array.isArray(container.members) ? container.members : [];
    const has = current.some((item) => isContainerMemberRef(item) && containerMemberKey(item) === key);
    if (container.id === ownerId) {
      if (has) return container;
      changed = true;
      return { ...container, members: [...current, member] };
    }
    if (!has) return container;
    changed = true;
    return {
      ...container,
      members: current.filter((item) => !(isContainerMemberRef(item) && containerMemberKey(item) === key)),
    };
  });
  return changed ? next : containers;
}

/**
 * R3：对象位置落定（拖动结束 / 创建 / 粘贴）→ 对 targets 重新确定归属（排他，R2）。
 * 归属按容器视觉矩形判定（收起容器用收起盒、展开容器用数据矩形），避免卡片落在
 * 收起盒旁却被不可见的展开数据矩形吞掉。
 * 旧容器移除、新容器加入、无归属只移除；不影响其它对象的成员关系。
 * 旧文档容器（members 缺省）先按 R2 一次性迁移为显式成员。
 * 无任何实际变化时返回原 state 引用；targets 为空时直接返回原 state。
 */
export function settleContainerMembership(
  state: EditorSnapshot,
  sheetId: string,
  targets: ContainerMemberTargets,
): EditorSnapshot {
  requireSheet(state, sheetId);
  const members = collectContainerMemberTargets(targets);
  if (members.length === 0) return state;
  return updateSheet(state, sheetId, (rawSheet) => {
    const sheet = migrateLegacyContainerMembers(state.doc, rawSheet);
    let containers = sheet.containers;
    for (const member of members) {
      const rect = containerMemberAssignableRect(state.doc, sheet, member);
      const owner = rect ? containerOwnerForRect(sheet, rect, { visual: true }) : null;
      containers = reassignContainerMember(containers, member, owner ? owner.id : null);
    }
    if (containers === sheet.containers) return sheet;
    return { ...sheet, containers };
  });
}

/**
 * R4：容器尺寸变化落定 → 退出 + 纳入无主（不夺取）。
 * - 退出：该容器 members 中「可参与判定（当前页可见 / 类型存在）」且中心不再落入新数据矩形的
 *   对象移除，再按 R2 重新判定归属；隐藏 / 不可见的成员即使中心落出缩小后的新矩形也保留成员资格
 *   （成员资格不随收起、隐藏、几何位置自动变化）；
 * - 纳入：当前没有任何容器归属、中心落入该容器视觉矩形（收起态为收起盒）的可见对象加入该容器；
 * - 已有归属其它容器的对象不动；成员仍在新矩形内则保持。
 * 旧文档容器先迁移为显式成员。无任何实际变化时返回原 state 引用。
 */
export function settleContainerResize(
  state: EditorSnapshot,
  sheetId: string,
  containerId: string,
): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (rawSheet) => {
    const rawContainers = Array.isArray(rawSheet.containers) ? rawSheet.containers : [];
    if (!rawContainers.some((container) => container && container.id === containerId)) return rawSheet;
    const sheet = migrateLegacyContainerMembers(state.doc, rawSheet);
    let containers = sheet.containers;
    const targetIndex = containers.findIndex((container) => container && container.id === containerId);
    if (targetIndex < 0) return rawSheet;
    const target = containers[targetIndex];
    const area: Rect = { x: target.x, y: target.y, w: target.w, h: target.h };
    // 纳入区域跟随容器视觉矩形：收起态只认收起盒，避免经右栏改宽高时吞掉收起盒外的卡片。
    const includeArea: Rect = containerVisualRect(target);
    const currentMembers = Array.isArray(target.members) ? target.members : [];
    const kept: ContainerMemberRef[] = [];
    const exits: ContainerMemberRef[] = [];
    for (const member of currentMembers) {
      if (!isContainerMemberRef(member)) continue;
      // 不可参与判定分两种：隐藏 / 暂不可见的成员保留成员资格（重新可见后仍是成员）；
      // 对象 / 类型已不存在的失效引用移除（未经 reconcile 的损坏快照也在此清理，不保留）。
      if (!containerMemberParticipates(state.doc, sheet, member)) {
        if (!containerMemberExists(state.doc, sheet, member)) continue;
        kept.push(member);
        continue;
      }
      const rect = containerMemberRect(state.doc, sheet, member);
      // 可参与但没有坐标时无法证明中心在外：同样保留，不因缺乏坐标被误删。
      if (!rect || centerInsideRect(rect, area)) kept.push(member);
      else exits.push(member);
    }
    if (kept.length !== currentMembers.length) {
      const updated = containers.slice();
      updated[targetIndex] = { ...target, members: kept };
      containers = updated;
    }
    for (const member of exits) {
      const rect = containerMemberAssignableRect(state.doc, sheet, member);
      const owner = rect ? containerOwnerForRect(sheet, rect, { visual: true }) : null;
      containers = reassignContainerMember(
        containers,
        member,
        owner && owner.id !== target.id ? owner.id : null,
      );
    }
    const owned = new Set<string>();
    for (const container of containers) {
      if (!container || !Array.isArray(container.members)) continue;
      for (const member of container.members) {
        if (isContainerMemberRef(member)) owned.add(containerMemberKey(member));
      }
    }
    for (const member of containerAssignableMembers(state.doc, sheet)) {
      const key = containerMemberKey(member);
      if (owned.has(key)) continue;
      const rect = containerMemberAssignableRect(state.doc, sheet, member);
      if (!rect || !centerInsideRect(rect, includeArea)) continue;
      const updated = containers.slice();
      const current = updated[targetIndex];
      updated[targetIndex] = {
        ...current,
        members: [...(Array.isArray(current.members) ? current.members : []), member],
      };
      containers = updated;
      owned.add(key);
    }
    if (containers === sheet.containers) return sheet;
    return { ...sheet, containers };
  });
}

/**
 * R5：容器位置变化 → 容器与它的显式成员整体平移 (dx, dy)，不重新判定归属（不吸沿途对象）。
 * 右栏检查器改 x/y、容器拖动落定均可调用；未知容器 / dx、dy 非有限 / 位移为 0 时返回原 state。
 * 旧文档容器先迁移为显式成员（有实际位移时）。
 */
export function moveContainerWithMembers(
  state: EditorSnapshot,
  sheetId: string,
  containerId: string,
  dx: number,
  dy: number,
): EditorSnapshot {
  requireSheet(state, sheetId);
  const deltaX = finiteNumber(dx);
  const deltaY = finiteNumber(dy);
  if (deltaX === undefined || deltaY === undefined || (deltaX === 0 && deltaY === 0)) return state;
  return updateSheet(state, sheetId, (rawSheet) => {
    const rawContainers = Array.isArray(rawSheet.containers) ? rawSheet.containers : [];
    if (!rawContainers.some((container) => container && container.id === containerId)) return rawSheet;
    const sheet = migrateLegacyContainerMembers(state.doc, rawSheet);
    const containers = sheet.containers.slice();
    const index = containers.findIndex((container) => container && container.id === containerId);
    if (index < 0) return rawSheet;
    const container = containers[index];
    containers[index] = { ...container, x: container.x + deltaX, y: container.y + deltaY };

    let positions = sheet.positions;
    let positionsChanged = false;
    let tables = sheet.tables;
    let tablesChanged = false;
    let textBoxes = sheet.textBoxes;
    let textBoxesChanged = false;
    let shapes = sheet.shapes;
    let shapesChanged = false;
    const seen = new Set<string>();
    for (const member of Array.isArray(container.members) ? container.members : []) {
      if (!isContainerMemberRef(member)) continue;
      const key = containerMemberKey(member);
      if (seen.has(key)) continue;
      seen.add(key);
      if (member.kind === 'element') {
        const type = getType(state.doc, member.type);
        if (!type || !hasOwnKey(type.elements, member.name)) continue;
        const byName = positions[member.type];
        if (!byName || !hasOwnKey(byName, member.name)) continue;
        const point = byName[member.name];
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
        if (!positionsChanged) {
          positions = { ...positions };
          positionsChanged = true;
        }
        positions[member.type] = {
          ...positions[member.type],
          [member.name]: { x: point.x + deltaX, y: point.y + deltaY },
        };
        continue;
      }
      if (member.kind === 'table') {
        const tableIndex = (Array.isArray(tables) ? tables : []).findIndex(
          (item) => item && item.id === member.id,
        );
        if (tableIndex < 0) continue;
        const table = tables[tableIndex];
        if (!Number.isFinite(table.x) || !Number.isFinite(table.y)) continue;
        if (!tablesChanged) {
          tables = tables.slice();
          tablesChanged = true;
        }
        tables[tableIndex] = { ...table, x: table.x + deltaX, y: table.y + deltaY };
        continue;
      }
      if (member.kind === 'text-box') {
        const boxIndex = (Array.isArray(textBoxes) ? textBoxes : []).findIndex(
          (item) => item && item.id === member.id,
        );
        if (boxIndex < 0) continue;
        const textBox = textBoxes[boxIndex];
        if (!Number.isFinite(textBox.x) || !Number.isFinite(textBox.y)) continue;
        if (!textBoxesChanged) {
          textBoxes = textBoxes.slice();
          textBoxesChanged = true;
        }
        textBoxes[boxIndex] = { ...textBox, x: textBox.x + deltaX, y: textBox.y + deltaY };
        continue;
      }
      const shapeIndex = (Array.isArray(shapes) ? shapes : []).findIndex(
        (item) => item && item.id === member.id,
      );
      if (shapeIndex < 0) continue;
      const shape = shapes[shapeIndex];
      if (!Number.isFinite(shape.x) || !Number.isFinite(shape.y)) continue;
      if (!shapesChanged) {
        shapes = shapes.slice();
        shapesChanged = true;
      }
      shapes[shapeIndex] = { ...shape, x: shape.x + deltaX, y: shape.y + deltaY };
    }
    return {
      ...sheet,
      containers,
      ...(positionsChanged ? { positions } : {}),
      ...(tablesChanged ? { tables } : {}),
      ...(textBoxesChanged ? { textBoxes } : {}),
      ...(shapesChanged ? { shapes } : {}),
    };
  });
}

/**
 * 在指定页指定位置创建预设形状：左上角坐标 (x, y)，默认 SHAPE_SIZE、
 * DEFAULT_SHAPE_FILL / DEFAULT_SHAPE_STROKE / DEFAULT_SHAPE_STROKE_WIDTH。
 * 未知页或未知形状种类抛 LoomError；x/y 非有限 → 0。
 */
export function createShape(
  state: EditorSnapshot,
  sheetId: string,
  shape: ShapeKind,
  x: number,
  y: number,
): { state: EditorSnapshot; shapeId: string } {
  requireSheet(state, sheetId);
  if (!isShapeKind(shape)) {
    throw new LoomError(`不支持的形状类型「${String(shape)}」`);
  }
  const nextShape: ShapeState = {
    id: uid('sh'),
    shape,
    x: finiteNumber(x) ?? 0,
    y: finiteNumber(y) ?? 0,
    w: SHAPE_SIZE.w,
    h: SHAPE_SIZE.h,
    fill: DEFAULT_SHAPE_FILL,
    stroke: DEFAULT_SHAPE_STROKE,
    strokeWidth: DEFAULT_SHAPE_STROKE_WIDTH,
  };
  const nextState = updateSheet(state, sheetId, (sheet) => {
    const shapes = Array.isArray(sheet.shapes) ? sheet.shapes : [];
    return { ...sheet, shapes: [...shapes, nextShape] };
  });
  return { state: nextState, shapeId: nextShape.id };
}

/**
 * 更新预设形状（形状种类创建后不可改）：
 * - x/y 需为有限数字，否则保留原值；
 * - w/h clamp 到 SHAPE_LIMITS；strokeWidth 需为有限数字，clamp 到 [0, 40]；
 * - fill / stroke 提供但非合法 #rgb/#rrggbb/#rrggbbaa 时回退 DEFAULT_SHAPE_FILL / DEFAULT_SHAPE_STROKE，
 *   合法值去掉首尾空白后保留。
 * - svg：仅字符串且长度不超过 SHAPE_SVG_MAX_LENGTH 才生效，并保存为自定义状态：
 *   trim 为空（含全选删除得到的 ''）→ 保存 ''（视为用户清空：画布回退预设渲染，右栏保留空串继续编辑），
 *   不删除 svg 字段、不回退 undefined，保留现有 fill/stroke/strokeWidth；
 *   非空 → 保存原串，并用 readShapeSvgStyle 读回根 fill/stroke/strokeWidth，
 *   对存在且合法的值覆盖 ShapeState 字段（缺失 / 非法 / 空串无根则保留原字段）。
 *   超长 → 忽略这次 patch 的 svg 部分（保留原 svg），同一 patch 的其它字段照常生效；非字符串 → 忽略。
 * - 当 patch 含显式 fill / stroke / strokeWidth（合法有限值）且（本次 patch 后）svg 不为 undefined 时，
 *   用 restyleShapeSvg 仅重写根属性，把最终字段（显式 patch 优先于 svg 根读回值）同步回源码；
 *   svg 为 '' 时 restyle 原样返回 ''，字段照常更新；strokeWidth <= 0 时根 stroke 写 "none"，
 *   颜色仍保存在 ShapeState.stroke 字段。
 * - lockAspect：仅 boolean 生效——true 写入 lockAspect:true；false 删除该字段（不写 false）；
 *   非 boolean 忽略。它只是比例锁标记，不参与 svg 根样式读写 / restyle，也不影响其它字段。
 * - 无任何字段变化（含 svg 文本相同）时返回原快照引用。
 * 未知页抛 LoomError，未知形状 id 原样返回。
 */
export function updateShape(
  state: EditorSnapshot,
  sheetId: string,
  shapeId: string,
  patch: ShapePatch,
): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const shapes = Array.isArray(sheet.shapes) ? sheet.shapes : [];
    const index = shapes.findIndex((item) => item.id === shapeId);
    if (index < 0) return sheet;
    const current = shapes[index];
    const changes: ShapePatch = isPlainObject(patch) ? patch : {};
    const nextX = finiteNumber(changes.x);
    const nextY = finiteNumber(changes.y);
    const nextW = finiteNumber(changes.w);
    const nextH = finiteNumber(changes.h);
    const patchStrokeWidth = finiteNumber(changes.strokeWidth);
    const hasFillPatch = changes.fill !== undefined;
    const hasStrokePatch = changes.stroke !== undefined;
    const hasStrokeWidthPatch = patchStrokeWidth !== undefined;
    let nextFill = hasFillPatch ? normalizeShapeColor(changes.fill, DEFAULT_SHAPE_FILL) : current.fill;
    let nextStroke = hasStrokePatch ? normalizeShapeColor(changes.stroke, DEFAULT_SHAPE_STROKE) : current.stroke;
    let nextStrokeWidth = hasStrokeWidthPatch
      ? clampDecorationSize(patchStrokeWidth, SHAPE_STROKE_WIDTH_LIMITS)
      : current.strokeWidth;
    const currentLockAspect = current.lockAspect === true;
    const nextLockAspect =
      typeof changes.lockAspect === 'boolean' ? changes.lockAspect : currentLockAspect;

    // 自定义 SVG：任意不超过上限的字符串都保存为自定义状态；trim 为空统一保存为 ''。
    // '' 表示用户清空了源码（右栏仍显示空串，画布由 UI 按预设渲染）——不能删掉字段回退
    // undefined，否则右栏输入框会被预设模板重置、光标跳回开头，继续键入会拼出非法源码。
    // 超长 / 非字符串忽略 svg 部分（保留原 svg），同一 patch 的其它字段照常生效。
    let nextSvg: string | undefined = current.svg;
    let svgAccepted = false;
    if (typeof changes.svg === 'string' && changes.svg.length <= SHAPE_SVG_MAX_LENGTH) {
      svgAccepted = true;
      nextSvg = changes.svg.trim() === '' ? '' : changes.svg;
    }

    // patch 提供非空合法 svg：先读回根样式覆盖字段（仅合法值；缺失保留原字段）。
    // 空串没有根可读，字段保持不变。
    if (svgAccepted && nextSvg !== undefined && nextSvg !== '') {
      const svgStyle = readShapeSvgStyle(nextSvg);
      if (!hasFillPatch && svgStyle.fill !== undefined) nextFill = svgStyle.fill;
      if (!hasStrokePatch && svgStyle.stroke !== undefined) nextStroke = svgStyle.stroke;
      if (!hasStrokeWidthPatch && svgStyle.strokeWidth !== undefined) nextStrokeWidth = svgStyle.strokeWidth;
    }

    // 显式样式 patch + svg 不为 undefined：把最终字段（patch 显式值优先）写回根属性。
    // svg === '' 时 restyleShapeSvg 原样返回 ''，字段照常更新（画布回退预设按字段渲染）。
    const hasStylePatch = hasFillPatch || hasStrokePatch || hasStrokeWidthPatch;
    if (nextSvg !== undefined && hasStylePatch) {
      nextSvg = restyleShapeSvg(nextSvg, {
        fill: nextFill,
        stroke: nextStroke,
        strokeWidth: nextStrokeWidth,
      });
    }

    const x = nextX ?? current.x;
    const y = nextY ?? current.y;
    const w = nextW === undefined ? current.w : clampDecorationSize(nextW, SHAPE_LIMITS.w);
    const h = nextH === undefined ? current.h : clampDecorationSize(nextH, SHAPE_LIMITS.h);
    if (
      x === current.x &&
      y === current.y &&
      w === current.w &&
      h === current.h &&
      nextFill === current.fill &&
      nextStroke === current.stroke &&
      nextStrokeWidth === current.strokeWidth &&
      nextSvg === current.svg &&
      nextLockAspect === currentLockAspect
    ) {
      return sheet;
    }
    const { svg: _previousSvg, lockAspect: _previousLockAspect, ...shapeRest } = current;
    const next: ShapeState = {
      ...shapeRest,
      x,
      y,
      w,
      h,
      fill: nextFill,
      stroke: nextStroke,
      strokeWidth: nextStrokeWidth,
      ...(nextSvg !== undefined ? { svg: nextSvg } : {}),
      ...(nextLockAspect ? { lockAspect: true } : {}),
    };
    const updated = shapes.slice();
    updated[index] = next;
    return { ...sheet, shapes: updated };
  });
}

/** 删除预设形状。未知页抛 LoomError，未知形状 id 原样返回。 */
export function deleteShape(state: EditorSnapshot, sheetId: string, shapeId: string): EditorSnapshot {
  requireSheet(state, sheetId);
  return updateSheet(state, sheetId, (sheet) => {
    const shapes = Array.isArray(sheet.shapes) ? sheet.shapes : [];
    if (!shapes.some((item) => item.id === shapeId)) return sheet;
    const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
    const nextContainers = withoutContainerMembers(
      containers,
      (member) => member.kind === 'shape' && member.id === shapeId,
    );
    return {
      ...sheet,
      shapes: shapes.filter((item) => item.id !== shapeId),
      ...(nextContainers !== containers ? { containers: nextContainers } : {}),
    };
  });
}

/* ── 引用图与右键引用写入 ─────────────────────────────────── */

export function referenceGraph(doc: LoomDoc): ReferenceGraph {
  const edges = collectReferenceEdges(doc);
  const seenArray = new Set<string>();
  const deduped: ReferenceEdge[] = [];
  for (const edge of edges) {
    if (edge.kind === 'array-element') {
      const key = `${elementRefKey(edge.holder)}\u0001${edge.field}\u0001${elementRefKey(edge.target)}`;
      if (seenArray.has(key)) continue;
      seenArray.add(key);
    }
    deduped.push(edge);
  }

  interface Group {
    from: ElementRef;
    to: ElementRef;
    edges: ReferenceEdge[];
  }
  const groups = new Map<string, Group>();
  const groupOrder: string[] = [];
  for (const edge of deduped) {
    const from = edge.direction === 'out' ? edge.holder : edge.target;
    const to = edge.direction === 'out' ? edge.target : edge.holder;
    if (sameElementRef(from, to)) continue;
    const key = `${elementRefKey(from)}\u0001${elementRefKey(to)}`;
    let group = groups.get(key);
    if (!group) {
      group = { from, to, edges: [] };
      groups.set(key, group);
      groupOrder.push(key);
    }
    group.edges.push(edge);
  }

  const arrows: ReferenceArrow[] = [];
  const ambiguous: AmbiguousPair[] = [];
  let arrowIndex = 0;
  for (const key of groupOrder) {
    const group = groups.get(key);
    if (!group) continue;
    if (group.edges.length === 1) {
      const edge = group.edges[0];
      arrows.push({
        id: `a_${arrowIndex}`,
        from: group.from,
        to: group.to,
        field: edge.field,
        kind: edge.kind,
        direction: edge.direction,
        label: edge.label,
      });
      arrowIndex += 1;
    } else {
      ambiguous.push({ from: group.from, to: group.to, count: group.edges.length });
    }
  }
  return { arrows, ambiguous };
}

function collectWritesForHolder(
  holder: ElementRef,
  holderType: EnumType,
  referenced: ElementRef,
  preferredDirection: ReferenceDirection,
): Omit<ReferenceWrite, 'id'>[] {
  const writes: Omit<ReferenceWrite, 'id'>[] = [];
  for (const field of holderType.fields) {
    if (field.type === 'enum' && field.source === 'reference' && field.enumType === referenced.type) {
      writes.push({
        holder,
        referenced,
        field: field.name,
        kind: 'enum',
        direction: field.direction,
        preferred: field.direction === preferredDirection,
      });
      continue;
    }
    if (
      field.type === 'array' &&
      field.element.type === 'enum' &&
      field.element.source === 'reference' &&
      field.element.enumType === referenced.type
    ) {
      writes.push({
        holder,
        referenced,
        field: field.name,
        kind: 'array-element',
        direction: field.element.direction,
        preferred: field.element.direction === preferredDirection,
      });
      continue;
    }
    if (
      field.type === 'dict' &&
      field.key.kind === 'enum' &&
      field.key.source === 'reference' &&
      field.key.enumType === referenced.type
    ) {
      writes.push({
        holder,
        referenced,
        field: field.name,
        kind: 'dict-key',
        key: referenced.name,
        direction: field.key.direction,
        preferred: field.key.direction === preferredDirection,
      });
    }
  }
  return writes;
}

export function listReferenceWrites(doc: LoomDoc, source: ElementRef, target: ElementRef): ReferenceWrite[] {
  if (sameElementRef(source, target)) return [];
  const sourceType = getType(doc, source.type);
  const targetType = getType(doc, target.type);
  if (!sourceType || !targetType) return [];
  if (!sourceType.elements[source.name] || !targetType.elements[target.name]) return [];

  const payloads: Omit<ReferenceWrite, 'id'>[] = [
    ...collectWritesForHolder(source, sourceType, target, 'out'),
    ...collectWritesForHolder(target, targetType, source, 'in'),
  ];
  return payloads.map((write, index) => ({ ...write, id: `w_${index}` }));
}

export function applyReferenceWrite(state: EditorSnapshot, write: ReferenceWrite): MutationResult {
  const holderType = getType(state.doc, write.holder.type);
  if (!holderType) throw new LoomError(`选择类型「${write.holder.type}」不存在`);
  const element = holderType.elements[write.holder.name];
  if (!element) throw new LoomError(`元素「${write.holder.name}」不存在`);
  const field = getField(holderType, write.field);
  if (!field) throw new LoomError(`字段「${write.field}」不存在`);
  const referencedType = getType(state.doc, write.referenced.type);
  if (!referencedType || !referencedType.elements[write.referenced.name]) {
    throw new LoomError(`元素「${write.referenced.name}」不存在`);
  }

  if (write.kind === 'enum') {
    if (field.type !== 'enum' || field.source !== 'reference' || field.enumType !== write.referenced.type) {
      throw new LoomError('引用写入与字段类型不匹配');
    }
    if (field.multiple) {
      // 多选引用：读取当前值并追加目标元素名（去重）；多语言字段写入显示语言。
      const currentRaw = element.values[field.name];
      const localization = normalizeLocalization(state.doc.localization);
      const appendName = (list: unknown): string[] => {
        const current = Array.isArray(list)
          ? list.filter((item): item is string => typeof item === 'string').slice()
          : [];
        if (!current.includes(write.referenced.name)) current.push(write.referenced.name);
        return current;
      };
      if (isLocalizedField(field)) {
        const resolved = localizedValueFor(field, currentRaw, state.doc, localization.displayLanguage);
        const nextValue = withLocalizedValue(
          field,
          currentRaw,
          state.doc,
          localization.displayLanguage,
          appendName(resolved),
        );
        return setFieldValue(state, write.holder, write.field, nextValue);
      }
      return setFieldValue(state, write.holder, write.field, appendName(currentRaw));
    }
    return setFieldValue(state, write.holder, write.field, write.referenced.name);
  }

  if (write.kind === 'array-element') {
    if (
      field.type !== 'array' ||
      field.element.type !== 'enum' ||
      field.element.source !== 'reference' ||
      field.element.enumType !== write.referenced.type
    ) {
      throw new LoomError('引用写入与字段类型不匹配');
    }
    const elementSpec = field.element;
    const refName = write.referenced.name;
    const appendToArray = (list: unknown): ScalarValue[] => {
      const current = Array.isArray(list) ? (list.slice() as ScalarValue[]) : [];
      if (elementSpec.multiple) {
        // 数组元素本身是多选引用：每个元素是 string[]，不存在任何位置时追加单元素数组。
        const exists = current.some((item) => Array.isArray(item) && item.includes(refName));
        if (!exists) current.push([refName]);
      } else if (!current.includes(refName)) {
        current.push(refName);
      }
      return current;
    };
    const currentRaw = element.values[field.name];
    const localization = normalizeLocalization(state.doc.localization);
    if (isLocalizedField(field)) {
      const resolved = localizedValueFor(field, currentRaw, state.doc, localization.displayLanguage);
      const nextValue = withLocalizedValue(
        field,
        currentRaw,
        state.doc,
        localization.displayLanguage,
        appendToArray(resolved),
      );
      return setFieldValue(state, write.holder, write.field, nextValue);
    }
    return setFieldValue(state, write.holder, write.field, appendToArray(currentRaw));
  }

  if (
    field.type !== 'dict' ||
    field.key.kind !== 'enum' ||
    field.key.source !== 'reference' ||
    field.key.enumType !== write.referenced.type
  ) {
    throw new LoomError('引用写入与字段类型不匹配');
  }
  const key = write.referenced.name;
  const currentRaw = element.values[field.name];
  const localization = normalizeLocalization(state.doc.localization);
  if (isLocalizedField(field)) {
    const resolved = localizedValueFor(field, currentRaw, state.doc, localization.displayLanguage);
    const current: Record<string, ScalarValue> = isPlainObject(resolved)
      ? { ...(resolved as Record<string, ScalarValue>) }
      : {};
    if (!hasOwnKey(current, key)) {
      setScalarKey(current, key, scalarDefaultValue(dictValueSpec(field, key), state.doc));
    }
    const nextValue = withLocalizedValue(field, currentRaw, state.doc, localization.displayLanguage, current);
    return setFieldValue(state, write.holder, write.field, nextValue);
  }
  const current: Record<string, ScalarValue> = isPlainObject(currentRaw) ? { ...(currentRaw as Record<string, ScalarValue>) } : {};
  if (!hasOwnKey(current, key)) {
    setScalarKey(current, key, scalarDefaultValue(dictValueSpec(field, key), state.doc));
  }
  return setFieldValue(state, write.holder, write.field, current);
}

/* ── 复制元素（Ctrl+C/V、Ctrl+D） ─────────────────────────── */

function copyNameFor(originalName: string, used: Set<string>): string {
  const base = fitName(originalName, ' 副本');
  return uniqueNameWithUsed(base, used);
}

function redirectEnumReference(
  value: string,
  targetType: string,
  copyMap: Map<string, string>,
): string {
  if (!value) return value;
  const mapped = copyMap.get(elementRefKey({ type: targetType, name: value }));
  return mapped ?? value;
}

function buildCopiedPlainValue(
  field: FieldDef,
  raw: unknown,
  copyMap: Map<string, string>,
  doc: LoomDoc,
): ScalarValue | ScalarValue[] | Record<string, ScalarValue> {
  if (field.type === 'enum') {
    if (field.source !== 'reference') {
      // 内联选项与目标类型无关：复制即深拷贝值，不重定向名称。
      if (field.multiple) return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string').slice() : [];
      return typeof raw === 'string' ? raw : '';
    }
    if (field.multiple) {
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((item): item is string => typeof item === 'string')
        .map((item) => redirectEnumReference(item, field.enumType, copyMap));
    }
    return typeof raw === 'string' ? redirectEnumReference(raw, field.enumType, copyMap) : '';
  }
  if (field.type === 'array') {
    const list = Array.isArray(raw) ? raw : [];
    const elementSpec = field.element;
    if (elementSpec.type === 'enum') {
      if (elementSpec.source !== 'reference') {
        return list.map((item) => (Array.isArray(item) ? item.slice() : item));
      }
      if (elementSpec.multiple) {
        return list.map((item) =>
          Array.isArray(item)
            ? item.map((name) =>
                typeof name === 'string' ? redirectEnumReference(name, elementSpec.enumType, copyMap) : name,
              )
            : item,
        );
      }
      return list.map((item) => (typeof item === 'string' ? redirectEnumReference(item, elementSpec.enumType, copyMap) : item));
    }
    // 向量等对象值必须深拷贝，避免副本与原元素共享同一分量对象。
    return elementSpec.type === 'vector3' ? list.map((item) => clonePlain(item)) : list.slice();
  }
  if (field.type === 'dict') {
    const source = isPlainObject(raw) ? raw : {};
    const rebuilt: Record<string, ScalarValue> = {};
    const keyTarget =
      field.key.kind === 'enum' && field.key.source === 'reference' ? field.key.enumType : null;
    for (const [key, item] of Object.entries(source)) {
      const nextKey = keyTarget ? redirectEnumReference(key, keyTarget, copyMap) : key;
      const spec = dictValueSpec(field, key);
      let nextValue: unknown = item;
      if (spec.type === 'enum' && spec.source === 'reference') {
        if (spec.multiple) {
          nextValue = Array.isArray(item)
            ? item.map((name) =>
                typeof name === 'string' ? redirectEnumReference(name, spec.enumType, copyMap) : name,
              )
            : item;
        } else if (typeof item === 'string') {
          nextValue = redirectEnumReference(item, spec.enumType, copyMap);
        }
      } else if (spec.type === 'enum' && spec.source === 'inline' && Array.isArray(item)) {
        nextValue = item.slice();
      } else if (spec.type === 'vector3') {
        nextValue = clonePlain(item);
      }
      setScalarKey(rebuilt, nextKey, nextValue);
    }
    return rebuilt;
  }
  if (raw === undefined) {
    const fallback = localizedValueFor(field, undefined, doc);
    return clonePlain(fallback) as ScalarValue | ScalarValue[] | Record<string, ScalarValue>;
  }
  return clonePlain(raw) as ScalarValue | ScalarValue[] | Record<string, ScalarValue>;
}

function buildCopiedValues(
  type: EnumType,
  values: Record<string, FieldValue>,
  copyMap: Map<string, string>,
  doc: LoomDoc,
): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  const localization = normalizeLocalization(doc.localization);
  for (const field of type.fields) {
    const raw = values[field.name];
    if (isLocalizedField(field)) {
      const source: Record<string, unknown> = isLocalizedFieldValue(field, raw, doc)
        ? raw
        : raw === undefined || raw === null
          ? {}
          : { [localization.displayLanguage]: raw };
      const map: LocalizedValue = {};
      for (const language of localization.languages) {
        setOwnKey(
          map as unknown as Record<string, unknown>,
          language,
          buildCopiedPlainValue(field, source[language], copyMap, doc),
        );
      }
      out[field.name] = map;
      continue;
    }
    out[field.name] = buildCopiedPlainValue(field, raw, copyMap, doc);
  }
  return out;
}

function bindBoundaryArrayValue(
  field: FieldDef & ArraySpec,
  raw: unknown,
  copyMap: Map<string, string>,
): unknown {
  if (
    !Array.isArray(raw) ||
    field.element.type !== 'enum' ||
    field.element.source !== 'reference'
  ) {
    return raw;
  }
  const enumSpec = field.element;
  const nextArray = raw.slice();
  const added = new Set<string>();
  let changed = false;
  if (enumSpec.multiple) {
    // 多选数组元素：在每个包含旧名的多选组内，把副本名插到旧名之后（去重；不新建组）。
    // 去重只按组内判断：同一旧目标出现在多个组时，每个组都应各自接入副本。
    for (let index = 0; index < raw.length; index += 1) {
      const item = raw[index];
      if (!Array.isArray(item)) continue;
      const group = item.slice() as ScalarValue[];
      let groupChanged = false;
      for (const name of item) {
        if (typeof name !== 'string') continue;
        const newName = copyMap.get(elementRefKey({ type: enumSpec.enumType, name }));
        if (!newName || group.includes(newName)) continue;
        const position = group.indexOf(name);
        if (position >= 0) group.splice(position + 1, 0, newName);
        else group.push(newName);
        groupChanged = true;
      }
      if (groupChanged) {
        nextArray[index] = group;
        changed = true;
      }
    }
  } else {
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const newName = copyMap.get(elementRefKey({ type: enumSpec.enumType, name: item }));
      if (!newName || added.has(newName) || nextArray.includes(newName)) continue;
      const position = nextArray.indexOf(item);
      if (position >= 0) nextArray.splice(position + 1, 0, newName);
      else nextArray.push(newName);
      added.add(newName);
      changed = true;
    }
  }
  return changed ? nextArray : raw;
}

function bindBoundaryDictValue(
  field: FieldDef & DictSpec,
  raw: unknown,
  copyMap: Map<string, string>,
): unknown {
  if (!isPlainObject(raw)) return raw;
  if (field.key.kind !== 'enum' || field.key.source !== 'reference') return raw;
  const rebuilt: Record<string, ScalarValue> = {};
  let localChanged = false;
  for (const [key, item] of Object.entries(raw)) {
    setScalarKey(rebuilt, key, item);
    const newName = copyMap.get(elementRefKey({ type: field.key.enumType, name: key }));
    if (newName && !hasOwnKey(rebuilt, newName) && !hasOwnKey(raw, newName)) {
      setScalarKey(rebuilt, newName, clonePlain(item as ScalarValue));
      localChanged = true;
    }
  }
  return localChanged ? rebuilt : raw;
}

export function duplicateElements(
  state: EditorSnapshot,
  sheetId: string,
  refs: ElementRef[],
  place?: (ref: ElementRef, index: number) => Point | undefined,
): MutationResult {
  const sheet = requireSheet(state, sheetId);
  const selected: ElementRef[] = [];
  const selectedKeys = new Set<string>();
  for (const ref of refs) {
    if (!ref || typeof ref.type !== 'string' || typeof ref.name !== 'string') continue;
    requireElement(state.doc, ref);
    const key = elementRefKey(ref);
    if (selectedKeys.has(key)) continue;
    selectedKeys.add(key);
    selected.push({ type: ref.type, name: ref.name });
  }
  if (selected.length === 0) return { state };

  // 内部元素：被选中元素同时以 out / in 引用指向，且自身类型在当前页显示为卡片。
  const edges = collectReferenceEdges(state.doc);
  const inOut = new Map<string, { out: boolean; in: boolean; ref: ElementRef }>();
  for (const edge of edges) {
    if (!selectedKeys.has(elementRefKey(edge.holder))) continue;
    const targetKey = elementRefKey(edge.target);
    if (selectedKeys.has(targetKey)) continue;
    let entry = inOut.get(targetKey);
    if (!entry) {
      entry = { out: false, in: false, ref: edge.target };
      inOut.set(targetKey, entry);
    }
    if (edge.direction === 'out') entry.out = true;
    else entry.in = true;
  }
  const internalKeys = new Set<string>();
  for (const [key, entry] of inOut.entries()) {
    if (!(entry.out && entry.in)) continue;
    const type = getType(state.doc, entry.ref.type);
    if (!type || !isTypeVisibleOnSheet(sheet, type.name)) continue;
    internalKeys.add(key);
  }
  const internal: ElementRef[] = [];
  if (internalKeys.size > 0) {
    for (const type of state.doc.types) {
      for (const name of orderedElementNames(type)) {
        const key = elementRefKey({ type: type.name, name });
        if (internalKeys.has(key)) internal.push({ type: type.name, name });
      }
    }
  }

  interface CopyPlan {
    source: ElementRef;
    target: ElementRef;
  }
  const copies: CopyPlan[] = [];
  const copyMap = new Map<string, string>();
  const usedByType = new Map<string, Set<string>>();
  for (const type of state.doc.types) usedByType.set(type.name, new Set(Object.keys(type.elements)));
  for (const source of [...selected, ...internal]) {
    const used = usedByType.get(source.type) ?? new Set<string>();
    usedByType.set(source.type, used);
    const newName = copyNameFor(source.name, used);
    used.add(newName);
    const target: ElementRef = { type: source.type, name: newName };
    copies.push({ source, target });
    copyMap.set(elementRefKey(source), newName);
  }

  const nextDoc = clonePlain(state.doc);
  // 复制枚举元素 T→T' 时，如果某个字典字段以 T 为键且给 T 单独配置了值类型
  // （valueByKey[T]），必须把这份覆盖同步给新键 T'。否则新键会回落到默认值类型，
  // 复制出来的字典值在下次规范化 / 导出时会被静默改写成默认值。
  if (copyMap.size > 0) {
    for (const { source, target } of copies) {
      for (const type of nextDoc.types) {
        for (const field of type.fields) {
          if (field.type !== 'dict' || field.key.kind !== 'enum') continue;
          if (field.key.enumType !== source.type) continue;
          if (!hasOwnKey(field.valueByKey, source.name)) continue;
          const override = clonePlain(field.valueByKey[source.name]);
          const nextValueByKey: Record<string, ScalarSpec> = { ...field.valueByKey };
          nextValueByKey[target.name] = override;
          field.valueByKey = nextValueByKey;
        }
      }
    }
  }
  for (const { source, target } of copies) {
    const sourceType = getType(state.doc, source.type);
    const sourceElement = sourceType?.elements[source.name];
    if (!sourceType || !sourceElement) continue;
    const targetType = getType(nextDoc, target.type);
    if (!targetType) continue;
    const previousOrder = orderedElementNames(targetType);
    targetType.elements[target.name] = {
      values: buildCopiedValues(sourceType, sourceElement.values, copyMap, state.doc),
      ...(sourceElement.icon ? { icon: clonePlain(sourceElement.icon) } : {}),
    };
    if (sourceType.elementLabels && hasOwnKey(sourceType.elementLabels, source.name)) {
      const copiedLabels = sourceType.elementLabels[source.name];
      targetType.elementLabels = {
        ...(targetType.elementLabels ?? {}),
        [target.name]: clonePlain(copiedLabels),
      };
    }
    // 副本按复制顺序追加到目标类型的稳定元素顺序末尾。
    targetType.elementOrder = [...previousOrder, target.name];
  }

  // 边界元素：把副本挂到未被复制的元素上（仅 dict 枚举键 / 数组枚举元素）。
  for (const type of state.doc.types) {
    for (const elementName of orderedElementNames(type)) {
      const holderRef: ElementRef = { type: type.name, name: elementName };
      if (selectedKeys.has(elementRefKey(holderRef)) || internalKeys.has(elementRefKey(holderRef))) continue;
      const targetElement = getType(nextDoc, type.name)?.elements[elementName];
      if (!targetElement) continue;
      let changed = false;
      const values: Record<string, FieldValue> = { ...targetElement.values };
      for (const field of type.fields) {
        const raw = values[field.name];
        const applyPlain = (value: unknown): unknown => {
          if (field.type === 'array' && field.element.type === 'enum') {
            return bindBoundaryArrayValue(field, value, copyMap);
          }
          if (field.type === 'dict' && field.key.kind === 'enum') {
            return bindBoundaryDictValue(field, value, copyMap);
          }
          return value;
        };
        if (isLocalizedField(field)) {
          if (!isLocalizedFieldValue(field, raw, state.doc)) continue;
          let localChanged = false;
          const nextMap: Record<string, unknown> = {};
          for (const [language, languageValue] of Object.entries(raw)) {
            const nextValue = applyPlain(languageValue);
            if (nextValue !== languageValue) localChanged = true;
            nextMap[language] = nextValue;
          }
          if (localChanged) {
            values[field.name] = nextMap as FieldValue;
            changed = true;
          }
          continue;
        }
        if (field.type !== 'array' && field.type !== 'dict') continue;
        const nextValue = applyPlain(raw);
        if (nextValue !== raw) {
          values[field.name] = nextValue as FieldValue;
          changed = true;
        }
      }
      if (changed) targetElement.values = values;
    }
  }

  // 放到当前页可见区域，位置默认「原位置 + (36,36)」。
  const stagedPositions: Record<string, Record<string, Point>> = clonePlain(sheet.positions);
  for (const [index, { source, target }] of copies.entries()) {
    const original = sheet.positions[source.type]?.[source.name];
    const fallback = original
      ? { x: original.x + 36, y: original.y + 36 }
      : { x: 64, y: 64 };
    stagedPositions[target.type] = { ...(stagedPositions[target.type] ?? {}), [target.name]: fallback };
  }
  if (place) {
    for (const [index, { source, target }] of copies.entries()) {
      const position = finitePoint(place(source, index));
      if (position) {
        stagedPositions[target.type] = { ...(stagedPositions[target.type] ?? {}), [target.name]: position };
      }
    }
  }

  const visible = clonePlain(sheet.visible);
  for (const { target } of copies) {
    const list = Array.isArray(visible[target.type]) ? visible[target.type] : [];
    if (!list.includes(target.name)) visible[target.type] = [...list, target.name];
  }

  const nextSheet: SheetMeta = { ...sheet, visible, positions: stagedPositions };
  const sheets = state.layout.sheets.map((item) => (item.id === sheetId ? nextSheet : item));
  const nextState = reconcileEditor({
    doc: nextDoc,
    layout: { ...state.layout, sheets },
  });
  return { state: nextState, created: copies.map((copy) => copy.target) };
}

/* ── 文件路径重定位 ───────────────────────────────────────── */

function rebaseFileValue(value: string, oldBase: string | null, newBase: string | null): string {
  const normalized = normalizePath(toForwardSlashes(value));
  if (!normalized) return '';
  if (isAbsolutePath(normalized)) return normalized;
  if (!oldBase || !newBase) return normalized;
  const oldRoot = normalizePath(toForwardSlashes(oldBase));
  const newRoot = normalizePath(toForwardSlashes(newBase));
  if (!oldRoot || !newRoot || oldRoot === newRoot) return normalized;
  return relativePath(joinPath(oldRoot, normalized), newRoot);
}

function rebaseScalarSpecInPlace(spec: ScalarSpec, oldBase: string | null, newBase: string | null): void {
  if (spec.type !== 'file') return;
  spec.default = rebaseFileValue(spec.default, oldBase, newBase);
}

function rebaseFieldSpec(spec: ScalarSpec, oldBase: string | null, newBase: string | null): void {
  surfaceRebaseScalar(spec, oldBase, newBase);
}

function surfaceRebaseScalar(spec: ScalarSpec, oldBase: string | null, newBase: string | null): void {
  if (spec.type === 'file') {
    if (spec.rootMode === 'project') {
      spec.default = rebaseFileValue(spec.default, oldBase, newBase);
    } else {
      spec.default = normalizePath(toForwardSlashes(spec.default));
    }
    return;
  }
  if (spec.type === 'enum') rebaseScalarSpecInPlace(spec, oldBase, newBase);
}

function rebaseValueForSpec(spec: ScalarSpec, value: unknown, oldBase: string | null, newBase: string | null): unknown {
  if (spec.type !== 'file' || typeof value !== 'string') return value;
  if (spec.rootMode === 'project') return rebaseFileValue(value, oldBase, newBase);
  return normalizePath(toForwardSlashes(value));
}

export function rebaseProjectFilePaths(doc: LoomDoc, oldBase: string | null, newBase: string | null): LoomDoc {
  const next = cloneAndRebase(doc, oldBase, newBase);
  // 路径没有实际变化时返回原对象，避免 App 导出后产生一次无意义的撤销步骤。
  try {
    return JSON.stringify(next) === JSON.stringify(doc) ? doc : next;
  } catch {
    return next;
  }
}

function cloneAndRebase(doc: LoomDoc, oldBase: string | null, newBase: string | null): LoomDoc {
  const next = clonePlain(doc);
  for (const type of next.types) {
    // 1. 字段配置里的默认值（含嵌套数组/字典 spec）。
    for (const field of type.fields) {
      if (field.type === 'array') {
        rebaseFieldSpec(field.element, oldBase, newBase);
        field.default = field.default.map((value) => rebaseValueForSpec(field.element, value, oldBase, newBase) as ScalarValue);
      } else if (field.type === 'dict') {
        rebaseFieldSpec(field.value, oldBase, newBase);
        for (const [key, spec] of Object.entries(field.valueByKey)) {
          rebaseFieldSpec(spec, oldBase, newBase);
          field.valueByKey[key] = spec;
        }
        const rebuilt: Record<string, ScalarValue> = {};
        for (const [key, value] of Object.entries(field.default)) {
          const spec = dictValueSpec(field, key);
          setScalarKey(rebuilt, key, rebaseValueForSpec(spec, value, oldBase, newBase));
        }
        field.default = rebuilt;
      } else {
        rebaseFieldSpec(field, oldBase, newBase);
      }
    }
    // 2. 元素值。
    for (const element of Object.values(type.elements)) {
      for (const field of type.fields) {
        const raw = element.values[field.name];
        if (isLocalizedField(field) && isLocalizedFieldValue(field, raw, next)) {
          const rebuiltMap: Record<string, unknown> = {};
          for (const [language, languageValue] of Object.entries(raw)) {
            rebuiltMap[language] = rebasePlainElementValue(field, languageValue, oldBase, newBase);
          }
          element.values[field.name] = rebuiltMap as FieldValue;
          continue;
        }
        const rebased = rebasePlainElementValue(field, raw, oldBase, newBase);
        if (rebased !== raw) element.values[field.name] = rebased as FieldValue;
      }
    }
  }
  return next;
}

function rebasePlainElementValue(
  field: FieldDef,
  raw: unknown,
  oldBase: string | null,
  newBase: string | null,
): unknown {
  if (field.type === 'array') {
    if (Array.isArray(raw) && field.element.type === 'file') {
      return raw.map((item) => rebaseValueForSpec(field.element, item, oldBase, newBase) as ScalarValue);
    }
    return raw;
  }
  if (field.type === 'dict') {
    if (!isPlainObject(raw)) return raw;
    const rebuilt: Record<string, ScalarValue> = {};
    for (const [key, value] of Object.entries(raw)) {
      const spec = dictValueSpec(field, key);
      setScalarKey(rebuilt, key, rebaseValueForSpec(spec, value, oldBase, newBase));
    }
    return rebuilt;
  }
  if (field.type === 'file' && typeof raw === 'string') {
    if (field.rootMode === 'project') return rebaseFileValue(raw, oldBase, newBase);
    return normalizePath(toForwardSlashes(raw));
  }
  return raw;
}

/* ── 文档修复（reconcileDoc） ─────────────────────────────── */

function repairScalarSpec(
  raw: unknown,
  fallbackType: ScalarType,
  knownTypeNames: Set<string>,
  ownerTypeName: string,
  firstTypeName: string,
  languages: readonly string[],
): ScalarSpec {
  const input = isPlainObject(raw) ? raw : {};
  const rawType = typeof input.type === 'string' && (SCALAR_TYPES as string[]).includes(input.type)
    ? (input.type as ScalarType)
    : fallbackType;

  if (rawType === 'integer') {
    let min = finiteNumber(input.min);
    let max = finiteNumber(input.max);
    if (min !== undefined && max !== undefined && min > max) {
      const swap = min;
      min = max;
      max = swap;
    }
    const stepRaw = finiteNumber(input.step);
    const step = stepRaw !== undefined && stepRaw > 0 && Number.isInteger(stepRaw) ? stepRaw : 1;
    let value = finiteNumber(input.default);
    value = value === undefined ? 0 : Math.round(value);
    if (min !== undefined) value = Math.max(min, value);
    if (max !== undefined) value = Math.min(max, value);
    const spec: IntegerSpec = { type: 'integer', step, default: value };
    if (min !== undefined) spec.min = min;
    if (max !== undefined) spec.max = max;
    return spec;
  }

  if (rawType === 'decimal') {
    let min = finiteNumber(input.min);
    let max = finiteNumber(input.max);
    if (min !== undefined && max !== undefined && min > max) {
      const swap = min;
      min = max;
      max = swap;
    }
    let sliderLeft = finiteNumber(input.sliderLeft);
    let sliderRight = finiteNumber(input.sliderRight);
    if (sliderLeft === undefined) sliderLeft = 0;
    if (sliderRight === undefined) sliderRight = 1;
    if (!(sliderLeft < sliderRight)) {
      sliderLeft = 0;
      sliderRight = 1;
    }
    let value = finiteNumber(input.default);
    value = value === undefined ? 0 : value;
    if (min !== undefined) value = Math.max(min, value);
    if (max !== undefined) value = Math.min(max, value);
    const ticks = Array.isArray(input.ticks)
      ? input.ticks.filter(
          (item): item is number =>
            typeof item === 'number' && Number.isFinite(item) && item > sliderLeft && item < sliderRight,
        )
      : [];
    const spec: DecimalSpec = {
      type: 'decimal',
      default: value,
      sliderLeft,
      sliderRight,
      ticks,
      snapToTicks: input.snapToTicks === true,
    };
    if (min !== undefined) spec.min = min;
    if (max !== undefined) spec.max = max;
    return spec;
  }

  if (rawType === 'string') {
    const multiline = input.multiline === true;
    const maxRaw = finiteNumber(input.maxLength);
    const maxLength = maxRaw !== undefined && Number.isInteger(maxRaw) && maxRaw >= 0 ? maxRaw : undefined;
    let value = typeof input.default === 'string' ? input.default : '';
    if (maxLength !== undefined && value.length > maxLength) value = value.slice(0, maxLength);
    const spec: StringSpec = { type: 'string', multiline, default: value };
    if (maxLength !== undefined) spec.maxLength = maxLength;
    return spec;
  }

  if (rawType === 'boolean') {
    return { type: 'boolean', default: input.default === true };
  }

  if (rawType === 'enum') {
    const multiple = input.multiple === true;
    if (input.source === 'inline') {
      const options = normalizeChoiceOptions(input.options);
      const optionLabels = normalizeOptionLabels(input.optionLabels, options, languages);
      const validSet = new Set(options);
      let defaultOut: string | string[];
      if (multiple) {
        const rawDefault = Array.isArray(input.default) ? input.default : [];
        const out: string[] = [];
        for (const item of rawDefault) {
          if (typeof item !== 'string' || !validSet.has(item) || out.includes(item)) continue;
          out.push(item);
        }
        defaultOut = out;
      } else {
        defaultOut = typeof input.default === 'string' && validSet.has(input.default) ? input.default : '';
      }
      const spec: EnumSpec = {
        type: 'enum',
        source: 'inline',
        enumType: '',
        multiple,
        options,
        ...(optionLabels ? { optionLabels } : {}),
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
        default: defaultOut,
      };
      return spec;
    }
    let enumType = typeof input.enumType === 'string' ? input.enumType : '';
    if (!knownTypeNames.has(enumType)) enumType = knownTypeNames.has(ownerTypeName) ? ownerTypeName : firstTypeName;
    let defaultOut: string | string[];
    if (multiple) {
      const rawDefault = Array.isArray(input.default) ? input.default : [];
      const out: string[] = [];
      for (const item of rawDefault) {
        if (typeof item !== 'string' || !item || out.includes(item)) continue;
        out.push(item);
      }
      defaultOut = out;
    } else {
      defaultOut = typeof input.default === 'string' ? input.default : '';
    }
    const spec: EnumSpec = {
      type: 'enum',
      source: 'reference',
      enumType,
      multiple,
      options: [],
      autoExtend: typeof input.autoExtend === 'boolean' ? input.autoExtend : true,
      allowCycle: typeof input.allowCycle === 'boolean' ? input.allowCycle : true,
      direction: input.direction === 'in' ? 'in' : 'out',
      default: defaultOut,
    };
    return spec;
  }

  if (rawType === 'color') {
    const defaultColor =
      typeof input.default === 'string' && isValidColorString(input.default)
        ? normalizeColor(input.default, '#ffffff')
        : '#ffffff';
    const swatches: string[] = [];
    if (Array.isArray(input.swatches)) {
      for (const item of input.swatches) {
        if (typeof item !== 'string' || !isValidColorString(item)) continue;
        const normalized = normalizeColor(item, '#ffffff');
        if (!swatches.includes(normalized)) swatches.push(normalized);
      }
    } else {
      swatches.push(...DEFAULT_COLOR_SWATCHES);
    }
    return { type: 'color', default: defaultColor, swatches };
  }

  if (rawType === 'vector3') {
    let min = finiteNumber(input.min);
    let max = finiteNumber(input.max);
    if (min !== undefined && max !== undefined && min > max) {
      const swap = min;
      min = max;
      max = swap;
    }
    const stepRaw = finiteNumber(input.step);
    const step = stepRaw !== undefined && stepRaw > 0 ? stepRaw : 1;
    const rawDefault = isPlainObject(input.default) ? input.default : {};
    const axisValue = (axis: 'x' | 'y' | 'z'): number => {
      let value = finiteNumber(rawDefault[axis]) ?? 0;
      if (min !== undefined) value = Math.max(min, value);
      if (max !== undefined) value = Math.min(max, value);
      return Object.is(value, -0) ? 0 : value;
    };
    const spec: Vector3Spec = {
      type: 'vector3',
      step,
      default: { x: axisValue('x'), y: axisValue('y'), z: axisValue('z') },
    };
    if (min !== undefined) spec.min = min;
    if (max !== undefined) spec.max = max;
    return spec;
  }

  // file
  let rootMode: 'project' | 'custom' = input.rootMode === 'custom' ? 'custom' : 'project';
  let rootPath = typeof input.rootPath === 'string' ? normalizePath(toForwardSlashes(input.rootPath)) : '';
  if (rootMode === 'custom' && (!rootPath || !isAbsolutePath(rootPath))) {
    rootMode = 'project';
    rootPath = '';
  }
  const allowedExtensions = Array.isArray(input.allowedExtensions)
    ? input.allowedExtensions
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '' && !/[\\/]/.test(item))
        .map((item) => {
          const trimmed = item.trim();
          return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
        })
    : [];
  const spec: FileSpec = {
    type: 'file',
    rootMode,
    rootPath,
    allowedExtensions,
    default: typeof input.default === 'string' ? normalizePath(toForwardSlashes(input.default)) : '',
  };
  return spec;
}

/** 修复时判断一个原始值是否像该标量 spec 的合法值（仅做粗筛，后续还会再规范化）。 */
function isRepairableScalarValue(spec: ScalarSpec, value: unknown): value is ScalarValue {
  if (spec.type === 'vector3') {
    // 向量默认值只接受三个分量都可解析为有限数字的对象；原始数字 / 文本不能拼成向量。
    if (!isPlainObject(value)) return false;
    for (const axis of ['x', 'y', 'z'] as const) {
      const component = value[axis];
      const numeric =
        typeof component === 'number'
          ? component
          : typeof component === 'string' && component.trim() !== ''
            ? Number(component)
            : NaN;
      if (!Number.isFinite(numeric)) return false;
    }
    return true;
  }
  if (spec.type === 'enum' && spec.multiple === true) {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
  }
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';
}

function repairFieldDef(
  raw: unknown,
  name: string,
  knownTypeNames: Set<string>,
  ownerTypeName: string,
  firstTypeName: string,
  languages: readonly string[],
): FieldDef | null {
  if (!isPlainObject(raw)) return null;
  const rawType = raw.type;
  if (typeof rawType !== 'string' || !(FIELD_TYPES as string[]).includes(rawType)) return null;
  const type = rawType as FieldType;

  if (type === 'array') {
    const element = repairScalarSpec(raw.element, 'integer', knownTypeNames, ownerTypeName, firstTypeName, languages);
    const defaultList = Array.isArray(raw.default)
      ? raw.default.filter((item): item is ScalarValue => isRepairableScalarValue(element, item))
      : [];
    return applyRepairedLocalized({ name, type: 'array', element, default: defaultList } as FieldDef, raw);
  }
  if (type === 'dict') {
    const rawKey = isPlainObject(raw.key) ? raw.key : {};
    let key: DictKeySpec;
    if (rawKey.kind === 'enum') {
      if (rawKey.source === 'inline') {
        const keyOptions = normalizeChoiceOptions(rawKey.options);
        const keyLabels = normalizeOptionLabels(rawKey.optionLabels, keyOptions, languages);
        key = {
          kind: 'enum',
          source: 'inline',
          enumType: '',
          options: keyOptions,
          ...(keyLabels ? { optionLabels: keyLabels } : {}),
          autoExtend: false,
          allowCycle: true,
          direction: 'out',
        };
      } else {
        let enumType = typeof rawKey.enumType === 'string' ? rawKey.enumType : '';
        if (!knownTypeNames.has(enumType)) {
          enumType = knownTypeNames.has(ownerTypeName) ? ownerTypeName : firstTypeName;
        }
        key = {
          kind: 'enum',
          source: 'reference',
          enumType,
          options: [],
          autoExtend: typeof rawKey.autoExtend === 'boolean' ? rawKey.autoExtend : true,
          allowCycle: typeof rawKey.allowCycle === 'boolean' ? rawKey.allowCycle : true,
          direction: rawKey.direction === 'in' ? 'in' : 'out',
        };
      }
    } else {
      key = { kind: 'string' };
    }
    const value = repairScalarSpec(raw.value, 'integer', knownTypeNames, ownerTypeName, firstTypeName, languages);
    const valueByKey: Record<string, ScalarSpec> = {};
    if (key.kind === 'enum' && isPlainObject(raw.valueByKey)) {
      for (const [entryKey, rawSpec] of Object.entries(raw.valueByKey)) {
        if (!entryKey || !isPlainObject(rawSpec)) continue;
        const specType =
          typeof rawSpec.type === 'string' && (SCALAR_TYPES as string[]).includes(rawSpec.type)
            ? (rawSpec.type as ScalarType)
            : 'integer';
        valueByKey[entryKey] = repairScalarSpec(
          rawSpec,
          specType,
          knownTypeNames,
          ownerTypeName,
          firstTypeName,
          languages,
        );
      }
    }
    const defaultRaw = isPlainObject(raw.default) ? raw.default : {};
    const defaults: Record<string, ScalarValue> = {};
    for (const [entryKey, entryValue] of Object.entries(defaultRaw)) {
      const effectiveSpec = key.kind === 'enum' && hasOwnKey(valueByKey, entryKey) ? valueByKey[entryKey] : value;
      if (isRepairableScalarValue(effectiveSpec, entryValue)) setScalarKey(defaults, entryKey, entryValue);
    }
    return applyRepairedLocalized({ name, type: 'dict', key, value, valueByKey, default: defaults } as FieldDef, raw);
  }

  return applyRepairedLocalized(
    { ...repairScalarSpec(raw, type as ScalarType, knownTypeNames, ownerTypeName, firstTypeName, languages), name } as FieldDef,
    raw,
  );
}

function applyRepairedLocalized(field: FieldDef, raw: Record<string, unknown>): FieldDef {
  if (field.type === 'string') {
    field.localized = true;
  } else if (raw.localized === true) {
    field.localized = true;
  } else {
    delete (field as { localized?: boolean }).localized;
  }
  // 旧版工程里的 required 只是历史标记：读取时保留以兼容旧数据，所有编辑 / 校验 / 删除
  // 都不再把它当作锁定或必需条件（新保存的字段定义也不写该标记）。
  if (raw.required === true) {
    (field as { required?: boolean }).required = true;
  } else {
    delete (field as { required?: boolean }).required;
  }
  return field;
}

function cleanScalarSpecDefault(spec: ScalarSpec, doc: LoomDoc): void {
  if (spec.type === 'enum') {
    const normalized = normalizeScalarValue(spec, spec.default, doc);
    if (spec.multiple) {
      spec.default = Array.isArray(normalized) ? normalized.slice() : [];
    } else {
      spec.default = typeof normalized === 'string' ? normalized : '';
    }
  } else if (spec.type === 'file') {
    spec.default = normalizePath(toForwardSlashes(spec.default));
  } else if (spec.type === 'color') {
    spec.default = normalizeColor(spec.default, '#ffffff');
    if (!Array.isArray(spec.swatches)) {
      spec.swatches = [...DEFAULT_COLOR_SWATCHES];
    } else {
      const seen = new Set<string>();
      const swatches: string[] = [];
      for (const item of spec.swatches) {
        if (typeof item !== 'string' || !isValidColorString(item)) continue;
        const normalized = normalizeColor(item, '#ffffff');
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        swatches.push(normalized);
      }
      spec.swatches = swatches;
    }
  } else if (spec.type === 'vector3') {
    spec.default = normalizeScalarValue(spec, spec.default, doc) as Vector3Value;
  }
}

/**
 * 旧格式内置分类字段（物品类型 / 配方类型 / 建筑类型）→「类型」的字段改名映射。
 *
 * 只在读取旧格式工程时调用一次（不进入通用 reconcileDoc，避免把用户后来新增的
 * 普通同名字段当作旧分类再次迁移）。规则：
 * - 旧名只有结构为「内联单选 enum」时才算旧分类字段；用户普通文本同名字段不动；
 * - 旧分类存在且用户已有「类型」字段：把用户原字段顺延为第一个空闲「类型 N」，
 *   旧分类迁移为「类型」；两条字段的数据、cardFields 与表格列按同一映射保留；
 * - 旧分类缺失但内置类型已有非法的「类型」普通字段：同样把该用户字段顺延为
 *   「类型 N」，让 reconcileDoc 能补出规范的分类字段「类型」；
 * - 旧分类缺失且已有合法的内联单选「类型」：直接作为分类字段使用，不改名。
 */
function isLegacyCategoryCandidate(rawField: unknown): boolean {
  if (!isPlainObject(rawField)) return false;
  return (
    rawField.type === 'enum' &&
    rawField.source === 'inline' &&
    rawField.multiple !== true &&
    (rawField.enumType === undefined || rawField.enumType === '')
  );
}

function collectLegacyCategoryRenames(rawDoc: unknown): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>();
  if (!isPlainObject(rawDoc) || !Array.isArray(rawDoc.types)) return result;
  for (const rawType of rawDoc.types) {
    if (!isPlainObject(rawType) || typeof rawType.name !== 'string') continue;
    const typeName = rawType.name.trim();
    const legacy = LEGACY_BUILTIN_CATEGORY_FIELDS[typeName];
    if (!legacy) continue;
    const rawFields = Array.isArray(rawType.fields) ? rawType.fields : [];
    const fieldEntries = rawFields.map((field) => ({
      field,
      name: isPlainObject(field) && typeof field.name === 'string' ? field.name.trim() : '',
    }));
    const names = new Set(fieldEntries.map((entry) => entry.name));
    const legacyEntry = fieldEntries.find((entry) => entry.name === legacy);
    const modernEntry = fieldEntries.find((entry) => entry.name === CLASSIFIER_FIELD_NAME);
    const legacyValid = Boolean(legacyEntry && isLegacyCategoryCandidate(legacyEntry.field));
    const modernValid = Boolean(modernEntry && isLegacyCategoryCandidate(modernEntry.field));
    const map = new Map<string, string>();
    const allocateCollisionName = (): string => {
      let index = 2;
      while (names.has(`${CLASSIFIER_FIELD_NAME} ${index}`)) index += 1;
      const name = `${CLASSIFIER_FIELD_NAME} ${index}`;
      names.add(name);
      return name;
    };
    if (legacyValid) {
      if (modernEntry) map.set(CLASSIFIER_FIELD_NAME, allocateCollisionName());
      map.set(legacy, CLASSIFIER_FIELD_NAME);
    } else if (modernEntry && !modernValid) {
      map.set(CLASSIFIER_FIELD_NAME, allocateCollisionName());
    }
    if (map.size > 0) result.set(typeName, map);
  }
  return result;
}

/** 供 serialize 在迁移表格列名前获取旧内置分类字段映射（不修改入参）。 */
export function legacyCategoryFieldRenames(doc: unknown): Map<string, Map<string, string>> {
  return collectLegacyCategoryRenames(doc);
}

/** 旧格式读取专用：一次性把旧内置分类字段迁移为「类型」，并保留同名的用户字段。 */
export function migrateLegacyCategoryFields(doc: LoomDoc): LoomDoc {
  if (!isPlainObject(doc) || !Array.isArray((doc as { types?: unknown }).types)) return doc;
  const maps = collectLegacyCategoryRenames(doc);
  if (maps.size === 0) return doc;

  const renameRecord = <T>(record: unknown, map: Map<string, string>): T => {
    if (!isPlainObject(record)) return record as T;
    let localChanged = false;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      const nextKey = map.get(key) ?? key;
      if (nextKey !== key) localChanged = true;
      setOwnKey(out, nextKey, value);
    }
    return (localChanged ? out : record) as T;
  };

  const nextTypes = doc.types.map((type) => {
    if (!isPlainObject(type)) return type;
    const map = maps.get(type.name);
    if (!map) return type;
    const fields = Array.isArray(type.fields)
      ? type.fields.map((field) => {
          if (!isPlainObject(field) || typeof field.name !== 'string') return field;
          const nextName = map.get(field.name.trim());
          return nextName && nextName !== field.name ? { ...field, name: nextName } : field;
        })
      : type.fields;
    const elements: Record<string, LoomElement> = {};
    if (isPlainObject(type.elements)) {
      for (const [elementName, element] of Object.entries(type.elements)) {
        if (!isPlainObject(element)) {
          setOwnKey(elements as unknown as Record<string, unknown>, elementName, element);
          continue;
        }
        setOwnKey(elements as unknown as Record<string, unknown>, elementName, {
          ...element,
          values: renameRecord<Record<string, FieldValue>>(element.values, map),
        });
      }
    } else {
      return type;
    }
    const cardFields = Array.isArray(type.cardFields)
      ? type.cardFields.map((name) => (typeof name === 'string' ? map.get(name) ?? name : name))
      : type.cardFields;
    return { ...type, fields, elements, cardFields };
  });
  return { ...doc, types: nextTypes };
}

/**
 * 仅为旧版（v2 及更早）工程迁移使用：老格式的内置大类按契约应带「类型」分类字段；
 * 改名迁移后若该字段缺失，补一个空的内联单选字段，保持旧文件读入后的数据完整。
 * 当前版本工程不会走这里——用户删掉「类型」字段后不会被自动补回。
 */
export function fillLegacyBuiltinCategoryFields(doc: LoomDoc): LoomDoc {
  let changed = false;
  const nextTypes = doc.types.map((type) => {
    if (!isBuiltinTypeName(type.name)) return type;
    if (hasPrimaryCategoryField(type)) {
      // 旧格式的内置分类字段在契约里是 required；读取旧文件时保留这一标记，
      // 新版本编辑保存后所有 required 都会去掉，不再有内置 / 自建差异。
      const hasRequired = type.fields.some(
        (field) => field.name.trim() === CLASSIFIER_FIELD_NAME && field.required === true,
      );
      if (hasRequired) return type;
      changed = true;
      return {
        ...type,
        primary: true,
        fields: type.fields.map((field) =>
          field.name.trim() === CLASSIFIER_FIELD_NAME ? { ...field, required: true } : field,
        ),
      };
    }
    if (type.fields.some((field) => field.name.trim() === CLASSIFIER_FIELD_NAME)) return type;
    changed = true;
    const classifier: FieldDef = {
      ...makeInlineEnumSpec([], false),
      name: CLASSIFIER_FIELD_NAME,
      required: true,
    };
    return { ...type, primary: true, fields: [...type.fields, classifier] };
  });
  return changed ? { ...doc, types: nextTypes } : doc;
}

export function reconcileDoc(doc: LoomDoc): LoomDoc {
  const input = (isPlainObject(doc) ? doc : {}) as Record<string, unknown>;
  const rawTypeList = Array.isArray(input.types) ? input.types : [];
  const localization = normalizeLocalization(input.localization);

  const entries: { name: string; raw: unknown; missingBuiltin?: boolean }[] = [];
  const seenTypeNames = new Set<string>();
  for (const rawType of rawTypeList) {
    if (!isPlainObject(rawType)) continue;
    const name = typeof rawType.name === 'string' ? rawType.name.trim() : '';
    if (!name || seenTypeNames.has(name)) continue;
    seenTypeNames.add(name);
    entries.push({ name, raw: rawType });
  }
  // 不再自动补回缺失的内置类型：预置类型与用户类型完全一样，可改名、可删除。
  const knownTypeNames = new Set(entries.map((entry) => entry.name));
  const firstTypeName = entries[0]?.name ?? BUILTIN_TYPE_NAMES[0];

  // 第一步：修字段与元素名（元素值先保留原始对象）。
  interface PreparedElement {
    name: string;
    rawValues: Record<string, unknown>;
    icon?: IconRef;
  }
  interface PreparedType {
    name: string;
    builtin: boolean;
    primary: boolean;
    icon?: IconRef;
    cardStyle?: CardStyle;
    cardFields: string[];
    fields: FieldDef[];
    elements: PreparedElement[];
    elementOrder: string[];
    elementLabels?: OptionLabelMap;
  }

  const preparedTypes: PreparedType[] = entries.map((entry) => {
    // 读取旧工程时也按「用户数据优先」处理：不注入、不强制修复内置字段。
    const canonical = isBuiltinTypeName(entry.name) || (isPlainObject(entry.raw) && entry.raw.builtin === true);
    const raw = isPlainObject(entry.raw) ? entry.raw : {};
    const rawFields = Array.isArray(raw.fields) ? raw.fields : [];

    const fields: FieldDef[] = [];
    const usedFieldNames = new Set<string>();
    for (const rawField of rawFields) {
      if (!isPlainObject(rawField)) continue;
      const fieldName = typeof rawField.name === 'string' ? rawField.name.trim() : '';
      if (!fieldName || usedFieldNames.has(fieldName)) continue;
      const repaired = repairFieldDef(rawField, fieldName, knownTypeNames, entry.name, firstTypeName, localization.languages);
      if (!repaired) continue;
      usedFieldNames.add(fieldName);
      fields.push(repaired);
    }

    const fieldNames = fields.map((field) => field.name);
    let cardFields: string[];
    if (Array.isArray(raw.cardFields)) {
      const seen = new Set<string>();
      cardFields = [];
      for (const item of raw.cardFields) {
        if (typeof item !== 'string' || !fieldNames.includes(item) || seen.has(item)) continue;
        seen.add(item);
        cardFields.push(item);
      }
    } else if (isBuiltinTypeName(entry.name)) {
      cardFields = builtinCardFields(entry.name).filter((name) => fieldNames.includes(name));
    } else {
      cardFields = [];
    }

    // primary 只是派生缓存：由字段里是否存在合法的「类型」分类字段决定，旧文件里的 primary 值不再生效。
    const primary = hasPrimaryCategoryField({ fields } as EnumType);
    // 图标：显式写了 icon 键（包括 null）以文件为准；旧工程缺省时仅给预置名称一个默认图标。
    let icon: IconRef | undefined;
    if (hasOwnKey(raw, 'icon')) {
      icon = normalizeIconRef(raw.icon);
    } else if (isBuiltinTypeName(entry.name)) {
      icon = builtinTypeIcon(entry.name);
    }
    const cardStyle = normalizeCardStyle(raw.cardStyle);

    const elements: PreparedElement[] = [];
    const elementOrder: string[] = [];
    const seenElementNames = new Set<string>();
    const rawElements = isPlainObject(raw.elements) ? raw.elements : {};
    const rawElementByName = new Map<string, unknown>();
    const rawElementInsertion: string[] = [];
    for (const [rawName, rawElement] of Object.entries(rawElements)) {
      const name = rawName.trim();
      if (!name || rawElementByName.has(name)) continue;
      rawElementByName.set(name, rawElement);
      rawElementInsertion.push(name);
    }
    // 显式 elementOrder（解析时来自 editor.order）优先；纯数字名称在对象键上会被提前排序，
    // 不能靠 Object.entries 的顺序恢复。旧文件 / 脏数据缺少顺序时按对象键顺序补齐。
    const rawOrderValue = (raw as { elementOrder?: unknown }).elementOrder;
    if (Array.isArray(rawOrderValue)) {
      for (const item of rawOrderValue) {
        if (typeof item !== 'string') continue;
        const name = item.trim();
        if (!name || seenElementNames.has(name) || !rawElementByName.has(name)) continue;
        seenElementNames.add(name);
        elementOrder.push(name);
      }
    }
    for (const name of rawElementInsertion) {
      if (seenElementNames.has(name)) continue;
      seenElementNames.add(name);
      elementOrder.push(name);
    }
    for (const name of elementOrder) {
      const rawElement = rawElementByName.get(name);
      const rawValues = isPlainObject(rawElement) && isPlainObject(rawElement.values) ? rawElement.values : {};
      const elementIcon =
        isPlainObject(rawElement) && hasOwnKey(rawElement, 'icon')
          ? normalizeIconRef((rawElement as { icon?: unknown }).icon)
          : undefined;
      elements.push({ name, rawValues, ...(elementIcon ? { icon: elementIcon } : {}) });
    }
    const elementLabels = normalizeElementLabels(
      raw.elementLabels,
      elementOrder,
      localization.languages,
      localization.sourceLanguage,
    );

    return {
      name: entry.name,
      builtin: canonical,
      primary,
      ...(icon ? { icon } : {}),
      ...(cardStyle ? { cardStyle } : {}),
      cardFields,
      fields,
      elements,
      elementOrder,
      ...(elementLabels ? { elementLabels } : {}),
    };
  });

  const preliminaryTypes: EnumType[] = preparedTypes.map((type) => {
    const elements: Record<string, LoomElement> = {};
    for (const element of type.elements) {
      elements[element.name] = { values: element.rawValues as unknown as LoomElement['values'] };
    }
    return {
      name: type.name,
      builtin: type.builtin,
      primary: type.primary,
      icon: type.icon,
      cardStyle: type.cardStyle,
      cardFields: type.cardFields,
      fields: type.fields,
      elements,
      elementOrder: type.elementOrder.slice(),
      ...(type.elementLabels ? { elementLabels: type.elementLabels } : {}),
    };
  });
  const preliminaryDoc: LoomDoc = {
    name: typeof input.name === 'string' && input.name.trim() ? input.name : '未命名工程',
    types: preliminaryTypes,
    localization,
  };

  // 第二步：清洗字段默认值 / valueByKey（此时已知全部元素名）。
  for (const type of preparedTypes) {
    for (const field of type.fields) {
      // 字段配置里的 default 始终是「单语言默认值」，即使字段开启多语言。
      const plainField = { ...field, localized: undefined } as FieldDef;
      if (field.type === 'array') {
        cleanScalarSpecDefault(field.element, preliminaryDoc);
        field.default = normalizeFieldValue(plainField, field.default, preliminaryDoc) as ScalarValue[];
      } else if (field.type === 'dict') {
        cleanScalarSpecDefault(field.value, preliminaryDoc);
        if (field.key.kind === 'enum') {
          const keyInline = field.key.source === 'inline';
          const keyOptions = keyInline ? field.key.options : [];
          const targetType = keyInline ? undefined : getType(preliminaryDoc, field.key.enumType);
          const cleaned: Record<string, ScalarSpec> = {};
          for (const [key, spec] of Object.entries(field.valueByKey)) {
            const keyValid = keyInline ? keyOptions.includes(key) : Boolean(targetType && targetType.elements[key]);
            if (!keyValid) continue;
            cleanScalarSpecDefault(spec, preliminaryDoc);
            cleaned[key] = spec;
          }
          field.valueByKey = cleaned;
        } else {
          field.valueByKey = {};
        }
        field.default = normalizeFieldValue(plainField, field.default, preliminaryDoc) as Record<string, ScalarValue>;
      } else {
        cleanScalarSpecDefault(field, preliminaryDoc);
      }
    }
  }

  // 第三步：规范化元素值。
  const finalTypes: EnumType[] = preparedTypes.map((type) => {
    const elements: Record<string, LoomElement> = {};
    for (const element of type.elements) {
      const values: Record<string, FieldValue> = {};
      for (const field of type.fields) {
        values[field.name] = normalizeFieldValue(field, element.rawValues[field.name], preliminaryDoc);
      }
      elements[element.name] = {
        values,
        ...(element.icon ? { icon: clonePlain(element.icon) } : {}),
      };
    }
    return {
      name: type.name,
      builtin: type.builtin,
      primary: type.primary,
      icon: type.icon ? clonePlain(type.icon) : undefined,
      cardStyle: type.cardStyle ? clonePlain(type.cardStyle) : undefined,
      cardFields: type.cardFields.filter((name) => type.fields.some((field) => field.name === name)),
      fields: type.fields,
      elements,
      elementOrder: type.elementOrder.slice(),
      ...(type.elementLabels ? { elementLabels: type.elementLabels } : {}),
    };
  });

  return {
    name: typeof input.name === 'string' && input.name.trim() ? input.name : '未命名工程',
    types: finalTypes,
    localization,
  };
}

/* ── 编辑器状态修复（reconcileEditor） ───────────────────── */

function normalizeVisibleMap(raw: unknown, doc: LoomDoc): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (!isPlainObject(raw)) return result;
  for (const [typeName, rawList] of Object.entries(raw)) {
    const type = getType(doc, typeName);
    if (!type || !Array.isArray(rawList)) continue;
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of rawList) {
      if (typeof item !== 'string' || !type.elements[item] || seen.has(item)) continue;
      seen.add(item);
      list.push(item);
    }
    result[typeName] = list;
  }
  return result;
}

function normalizePositionsMap(raw: unknown, doc: LoomDoc): Record<string, Record<string, Point>> {
  const result: Record<string, Record<string, Point>> = {};
  if (!isPlainObject(raw)) return result;
  for (const [typeName, rawPositions] of Object.entries(raw)) {
    const type = getType(doc, typeName);
    if (!type || !isPlainObject(rawPositions)) continue;
    const positions: Record<string, Point> = {};
    for (const [name, rawPoint] of Object.entries(rawPositions)) {
      if (!type.elements[name]) continue;
      const point = finitePoint(rawPoint);
      if (!point) continue;
      positions[name] = point;
    }
    result[typeName] = positions;
  }
  return result;
}

/** 每页 hiddenTypes：保留首次出现顺序，只过滤不存在类型 / 重复项；缺省为空（全部显示）。 */
function normalizeHiddenTypes(raw: unknown, doc: LoomDoc): string[] {
  if (!Array.isArray(raw)) return [];
  const knownTypes = new Set(doc.types.map((type) => type.name));
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !knownTypes.has(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function reconcileEditor(state: EditorSnapshot): EditorSnapshot {
  let doc = state.doc;
  let changed = false;
  // 归一化每个类型的元素顺序：过滤不存在 / 重复项并补齐漏列元素。
  // 旧数据或绕过 reconcileDoc 直接改过 elements 的状态也会在这里得到稳定 elementOrder。
  let orderChanged = false;
  const orderedTypes = doc.types.map((type) => {
    const order = orderedElementNames(type);
    if (Array.isArray(type.elementOrder) && arrayEqual(order, type.elementOrder)) return type;
    orderChanged = true;
    return { ...type, elementOrder: order };
  });
  if (orderChanged) {
    doc = { ...doc, types: orderedTypes };
    changed = true;
  }
  const typeMap = new Map(doc.types.map((type) => [type.name, type]));
  const docArrowEndpoints = docReferenceArrowEndpoints(doc);
  const validArrowIds = new Set(docArrowEndpoints.keys());

  const usedSheetIds = new Set<string>();
  let sheets = (Array.isArray(state.layout.sheets) ? state.layout.sheets : []).map((rawSheet) => {
    if (!isPlainObject(rawSheet)) {
      changed = true;
      const fallback = makeSheet('画布页 1');
      while (usedSheetIds.has(fallback.id)) fallback.id = uid('s');
      usedSheetIds.add(fallback.id);
      return fallback;
    }
    const raw = rawSheet as unknown as Record<string, unknown>;
    let id = typeof raw.id === 'string' && raw.id ? raw.id : uid('s');
    if (usedSheetIds.has(id)) id = uid('s');
    while (usedSheetIds.has(id)) id = uid('s');
    usedSheetIds.add(id);
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.slice(0, 60) : '画布页';
    const hiddenTypes = normalizeHiddenTypes(raw.hiddenTypes, doc);
    const visible = normalizeVisibleMap(raw.visible, doc);
    let positions = normalizePositionsMap(raw.positions, doc);
    // visible 与 positions 保持一致：可见但缺位置的元素补默认位置。
    for (const [typeName, names] of Object.entries(visible)) {
      for (const elementName of names) {
        if (positions[typeName]?.[elementName]) continue;
        positions = {
          ...positions,
          [typeName]: { ...(positions[typeName] ?? {}), [elementName]: { x: 64, y: 64 } },
        };
      }
    }
    const rawTables = Array.isArray(raw.tables) ? raw.tables : [];
    const tables: TableState[] = [];
    const seenTableIds = new Set<string>();
    for (const rawTable of rawTables) {
      if (!isPlainObject(rawTable)) continue;
      const enumType = typeof rawTable.enumType === 'string' ? rawTable.enumType : '';
      const type = typeMap.get(enumType);
      if (!type) continue;
      let idValue = typeof rawTable.id === 'string' && rawTable.id ? rawTable.id : uid('t');
      if (seenTableIds.has(idValue)) idValue = uid('t');
      seenTableIds.add(idValue);
      const candidate: TableState = {
        id: idValue,
        enumType,
        columnOrder: Array.isArray(rawTable.columnOrder) ? (rawTable.columnOrder as string[]) : [],
        hiddenColumns: Array.isArray(rawTable.hiddenColumns) ? (rawTable.hiddenColumns as string[]) : [],
        rowOrder: Array.isArray(rawTable.rowOrder) ? (rawTable.rowOrder as string[]) : [],
        hiddenRows: Array.isArray(rawTable.hiddenRows) ? (rawTable.hiddenRows as string[]) : [],
        ...(isPlainObject(rawTable.columnWidths)
          ? { columnWidths: rawTable.columnWidths as Record<string, number> }
          : {}),
        ...(isPlainObject(rawTable.rowHeights)
          ? { rowHeights: rawTable.rowHeights as Record<string, number> }
          : {}),
        ...(rawTable.firstColWidth !== undefined
          ? { firstColWidth: rawTable.firstColWidth as number }
          : {}),
        x: finiteNumber(rawTable.x) ?? 0,
        y: finiteNumber(rawTable.y) ?? 0,
      };
      const reconciled = reconcileTable(candidate, type);
      if (reconciled) tables.push(reconciled);
    }
    // 装饰对象先归一化：临时 sheet 供代理箭头投影（收起容器端点矩形）与锚点夹紧共用，
    // 最终 sheet 复用同一批归一化结果。
    const textBoxes = normalizeTextBoxes(raw.textBoxes);
    const normalizedContainers = normalizeContainers(raw.containers);
    const shapes = normalizeShapes(raw.shapes);
    // 临时 sheet 仅用于按当前位置夹紧锚点与代理箭头投影。
    let provisionalSheet: SheetMeta = {
      id,
      name,
      hiddenTypes,
      visible,
      positions,
      tables,
      textBoxes,
      containers: normalizedContainers,
      shapes,
    };
    // 容器显式成员迁移（旧文档 members 缺省）、失效引用清洗与跨容器排他去重必须发生在
    // 代理箭头投影 / 保留集计算之前：它们都通过 containerMembers 读取成员。
    const migratedContainers = migrateLegacyContainerMembers(doc, provisionalSheet).containers;
    const cleanedSheet: SheetMeta = { ...provisionalSheet, containers: migratedContainers };
    const cleanedContainers = cleanContainerMembers(doc, cleanedSheet);
    // 损坏数据防御：同一对象被多个显式容器声明时按 R2 归面积最小者（并列先出现者）。
    const dedupedContainers = dedupeContainerMembers({ ...cleanedSheet, containers: cleanedContainers });
    const containers =
      dedupedContainers === cleanedContainers ? cleanedContainers : dedupedContainers;
    if (containers !== normalizedContainers) {
      provisionalSheet = { ...provisionalSheet, containers };
    }
    const rawArrowAnchors = (raw as { arrowAnchors?: unknown }).arrowAnchors;
    // 代理箭头 id 带固定前缀；即使当前展开 / 尚未投影也保留形状合法的代理锚点，
    // 避免展开期间或重开工程后丢失自定义出入点。
    const rawProxyIds: string[] = [];
    if (isPlainObject(rawArrowAnchors)) {
      for (const key of Object.keys(rawArrowAnchors)) {
        if (isCollapsedProxyArrowId(key)) rawProxyIds.push(key);
      }
    }
    let sheetValidArrowIds: ReadonlySet<string> = validArrowIds;
    const proxyRects = new Map<string, { source: Rect; target: Rect }>();
    if (rawProxyIds.length > 0) {
      // 只保留真实 id 与「当前投影 ∪ 全部容器临时收起」的代理 id；
      // 删除容器 / 清空引用 / 改名后的陈旧代理锚点会被剪掉。
      const retention = collapsedProxyIdsForRetention(doc, provisionalSheet);
      const merged = new Set(validArrowIds);
      for (const id of rawProxyIds) {
        if (retention.has(id)) merged.add(id);
      }
      sheetValidArrowIds = merged;
      // 当前页代理箭头投影 id → 两端视觉矩形（容器端 = 收起盒）；仅在有代理锚点时计算。
      for (const entry of projectCollapsedArrows(doc, provisionalSheet)) {
        if (!entry.proxy || !merged.has(entry.id)) continue;
        proxyRects.set(entry.id, { source: entry.fromRect, target: entry.toRect });
      }
    }
    const normalizedArrowAnchors = normalizeArrowAnchors(
      rawArrowAnchors,
      sheetValidArrowIds,
      (arrowId, end, anchor) => {
        if (isCollapsedProxyArrowId(arrowId)) {
          const rects = proxyRects.get(arrowId);
          // 当前未投影（容器已展开 / 容器被删等）：保留形状合法锚点；
          // 收起后再次投影时 Canvas / 下一次 reconcile 会按收起盒夹紧。
          if (!rects) return anchor;
          return clampAnchorToRect(anchor, end === 'source' ? rects.source : rects.target);
        }
        const endpoints = docArrowEndpoints.get(arrowId);
        if (!endpoints) return undefined;
        const ref = end === 'source' ? endpoints.from : endpoints.to;
        const type = typeMap.get(ref.type);
        if (!type) return undefined;
        const rect = elementRect(provisionalSheet, type, ref.name);
        // 无位置（未布局的隐藏卡片）时保留形状合法锚点；一旦有实际 rect 就强制吸附夹紧。
        if (!rect) return anchor;
        return clampAnchorToRect(anchor, rect);
      },
    );
    const arrowAnchors: ArrowAnchors | undefined =
      normalizedArrowAnchors !== undefined && sameArrowAnchors(normalizedArrowAnchors, rawArrowAnchors)
        ? (rawArrowAnchors as ArrowAnchors)
        : normalizedArrowAnchors;
    const sheet: SheetMeta = {
      id,
      name,
      hiddenTypes,
      visible,
      positions,
      tables,
      textBoxes,
      containers,
      shapes,
      ...(arrowAnchors !== undefined ? { arrowAnchors } : {}),
    };
    const rawHiddenTypes = (raw as { hiddenTypes?: unknown }).hiddenTypes;
    const rawTextBoxes = (raw as { textBoxes?: unknown }).textBoxes;
    const rawContainers = (raw as { containers?: unknown }).containers;
    const rawShapes = (raw as { shapes?: unknown }).shapes;
    if (
      id !== raw.id ||
      name !== raw.name ||
      !Array.isArray(rawHiddenTypes) ||
      hiddenTypes.length !== rawHiddenTypes.length ||
      hiddenTypes.some((typeName, index) => typeName !== rawHiddenTypes[index]) ||
      visible !== raw.visible ||
      positions !== raw.positions ||
      tables.length !== rawTables.length ||
      tables.some((table, index) => table !== rawTables[index]) ||
      !Array.isArray(rawTextBoxes) ||
      textBoxes.length !== rawTextBoxes.length ||
      textBoxes.some((textBox, index) => textBox !== rawTextBoxes[index]) ||
      !Array.isArray(rawContainers) ||
      containers.length !== rawContainers.length ||
      containers.some((container, index) => container !== rawContainers[index]) ||
      !Array.isArray(rawShapes) ||
      shapes.length !== rawShapes.length ||
      shapes.some((shape, index) => shape !== rawShapes[index]) ||
      arrowAnchors !== rawArrowAnchors
    ) {
      changed = true;
    }
    return sheet;
  });

  if (sheets.length === 0) {
    sheets = [makeSheet('画布页 1')];
    changed = true;
  }

  const firstTypeName = doc.types[0]?.name ?? null;
  const rawUi = isPlainObject(state.layout.ui) ? state.layout.ui : null;
  const sidebarOpen = rawUi && typeof rawUi.sidebarOpen === 'boolean' ? rawUi.sidebarOpen : false;
  // railOpen 与 sidebarOpen 解耦：只露出分类 Rail 时 sidebarOpen=false、railOpen=true。
  // 旧工程/存档没有该字段时沿用旧行为（Rail 随 Sidebar 一起展开）。
  const railOpen = sidebarOpen || (rawUi !== null && rawUi.railOpen === true);
  const railNeedsType = sidebarOpen || railOpen;
  let activeType: string | null;
  if (!rawUi) {
    activeType = null;
  } else if (typeof rawUi.activeType === 'string') {
    activeType = typeMap.has(rawUi.activeType) ? rawUi.activeType : railNeedsType ? firstTypeName : null;
  } else if (rawUi.activeType === null) {
    // 文件里明确写了 null（左栏收起）——保持；Rail 仍需展开时至少回退到第一个类型。
    activeType = railNeedsType ? firstTypeName : null;
  } else {
    activeType = railNeedsType ? firstTypeName : null;
  }
  const ui: UIState =
    rawUi && rawUi.sidebarOpen === sidebarOpen && rawUi.railOpen === railOpen && rawUi.activeType === activeType
      ? rawUi
      : { sidebarOpen, railOpen, activeType };
  if (ui !== rawUi) changed = true;

  if (!changed) return state;
  return { doc, layout: { ...state.layout, sheets, ui } };
}
