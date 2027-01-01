/**
 * 画布几何：卡片 / 表格尺寸、可见元素、空闲位置、视野换算、引用箭头与自动布局。
 *
 * 这个文件只依赖 types.ts（数据模型）与 schema.ts 的纯查询 / 多语言工具，
 * 是 CSS 尺寸与画布坐标的唯一几何来源。
 * 所有函数都对坏数据保持防御：不会返回 NaN / Infinity，也不会无限循环。
 */

import type {
  AnchorPoint,
  ArrowAnchorPair,
  ArrowAnchors,
  ArrowSide,
  ContainerMemberRef,
  ContainerState,
  ElementRef,
  EnumSpec,
  EnumType,
  FieldDef,
  FieldType,
  LoomDoc,
  Point,
  Rect,
  ReferenceArrow,
  ReferenceDirection,
  ReferenceKind,
  ScalarValue,
  ShapeKind,
  SheetMeta,
  TableState,
  Viewport,
} from './types';
import {
  containerMemberKey,
  elementRefKey,
  isContainerMemberRef,
  isElementVisibleOnSheet,
  isTypeVisibleOnSheet,
} from './types';
import {
  dictValueSpec,
  fieldLanguageCodes,
  isLocalizedField,
  isLocalizedFieldValue,
  localizedValueFor,
} from './schema';

/* ── 尺寸常量（与 CSS 严格一致） ───────────────────────────── */

export const CARD_W = 216;
export const CARD_HEAD_H = 38;
export const CARD_ROW_H = 22;

/** 卡片样式覆盖值的合法范围（非法 / 过小值都会被 clamp 到这里）。 */
export const CARD_W_MIN = 120;
export const CARD_W_MAX = 720;
export const CARD_H_MIN = 38;
export const CARD_H_MAX = 900;

export const TABLE_HEAD_H = 34;
export const TABLE_ROW_H = 32;
export const TABLE_FIRST_COL_W = 168;
export const TABLE_FIRST_COL_MIN_W = 80;
export const TABLE_FIRST_COL_MAX_W = 420;
/** 数据列宽覆盖的合法范围。 */
export const TABLE_COL_MIN_W = 48;
export const TABLE_COL_MAX_W = 520;
/** 行高覆盖的合法范围。 */
export const TABLE_ROW_MIN_H = 20;
export const TABLE_ROW_MAX_H = 220;
/** 统一列宽 fallback：字段缺失 / 未知类型时使用，也保留给旧代码引用。 */
export const TABLE_COL_W = 136;

/** 列头文字按 12.5px 字号估算：左右 padding + 眼睛按钮 + 间隙约 44px。 */
const TABLE_COL_HEADER_PAD_W = 44;
const TABLE_COL_HEADER_CHAR_W = 13;
/** 字段名再长也不让单列无限变宽。 */
const TABLE_COL_HEADER_MAX_W = 220;

/**
 * 按字段类型给出的基础列宽（px）。整数 / 小数 / 布尔窄，文本 / 文件 / 字典宽，
 * 让数字列不浪费空间、长文本列不拥挤。宽度只影响表格视图，不影响数据。
 */
const TABLE_COL_WIDTH_BY_TYPE: Record<FieldType, number> = {
  boolean: 84,
  integer: 96,
  decimal: 100,
  string: 144,
  file: 176,
  enum: 124,
  array: 148,
  dict: 176,
  color: 112,
  vector3: 168,
};

export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 2.4;

/* ── 装饰对象：文本框 / 容器 / 形状的默认尺寸与限制 ────────── */

/** 注释文本框默认尺寸（px）。 */
export const TEXT_BOX_SIZE = { w: 240, h: 160 } as const;
/** 注释文本框尺寸允许范围（更新 / 解析 / reconcile 共用同一套 clamp）。 */
export const TEXT_BOX_LIMITS = {
  w: { min: 80, max: 2000 },
  h: { min: 48, max: 2000 },
} as const;

/** 容器默认尺寸（px）。 */
export const CONTAINER_SIZE = { w: 480, h: 320 } as const;
/** 容器尺寸允许范围。 */
export const CONTAINER_LIMITS = {
  w: { min: 160, max: 4000 },
  h: { min: 96, max: 4000 },
} as const;
/** 容器标题最大长度（按 Unicode 码点计；换行 / 控制字符在写入时被规整）。 */
export const CONTAINER_TITLE_MAX_LENGTH = 80;

/** 预设形状默认尺寸（px）。 */
export const SHAPE_SIZE = { w: 120, h: 100 } as const;
/** 预设形状尺寸允许范围。 */
export const SHAPE_LIMITS = {
  w: { min: 24, max: 4000 },
  h: { min: 24, max: 4000 },
} as const;
/** 预设形状可选种类（有序，供插入菜单 / 形状选择器遍历）。 */
export const SHAPE_KINDS: readonly ShapeKind[] = [
  'rectangle',
  'rounded-rectangle',
  'ellipse',
  'diamond',
  'triangle',
  'hexagon',
  'star',
  'arrow',
];
/** 形状边框粗细范围（0 = 无边框）。 */
export const SHAPE_STROKE_WIDTH_LIMITS = { min: 0, max: 40 } as const;
export const DEFAULT_SHAPE_STROKE_WIDTH = 2;
/** 形状默认填充色（不透明色）。 */
export const DEFAULT_SHAPE_FILL = '#4a90d9';
/** 形状默认边框色（深色）。 */
export const DEFAULT_SHAPE_STROKE = '#1f2d3d';

/** 仅 #rgb / #rrggbb / #rrggbbaa 视为合法形状颜色（首尾空白忽略）。 */
export function isValidShapeColor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value.trim())
  );
}

export function isShapeKind(value: unknown): value is ShapeKind {
  return typeof value === 'string' && (SHAPE_KINDS as readonly string[]).includes(value);
}

/* ── 小工具 ───────────────────────────────────────────────── */

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 从可能为 undefined / 非法值的覆盖里取一个有限数；非法时返回 null。 */
function finiteOverride(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function formatLabelNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

/* ── 卡片与表格尺寸 ───────────────────────────────────────── */

/**
 * 卡片上真正会画出来的字段（按 cardFields 顺序，去重并忽略不存在的字段）。
 * 卡片高度 = 头部 38 + 这里的数量 × 22。
 */
export function effectiveCardFields(type: EnumType): FieldDef[] {
  if (!type) return [];
  const fieldByName = new Map<string, FieldDef>();
  const typeFields = Array.isArray(type.fields) ? type.fields : [];
  for (const field of typeFields) {
    if (!field || typeof field.name !== 'string') continue;
    if (!fieldByName.has(field.name)) fieldByName.set(field.name, field);
  }
  const seen = new Set<string>();
  const fields: FieldDef[] = [];
  const cardFields = Array.isArray(type.cardFields) ? type.cardFields : [];
  for (const name of cardFields) {
    if (typeof name !== 'string') continue;
    if (seen.has(name)) continue;
    const field = fieldByName.get(name);
    if (!field) continue;
    seen.add(name);
    fields.push(field);
  }
  return fields;
}

/**
 * 卡片尺寸：优先使用 `type.cardStyle.width / height`，缺省回退到
 * 默认宽 216、高 38 + 字段数 × 22；非法 / 过小值 clamp 到 120..720 / 38..900。
 * elementRect / 自动布局 / PNG 导出都通过这里拿尺寸，共享同一份几何。
 */
export function cardSize(type: EnumType): { w: number; h: number } {
  const style = type && type.cardStyle;
  const styleWidth = style ? finiteOverride(style.width) : null;
  const styleHeight = style ? finiteOverride(style.height) : null;
  const defaultHeight = CARD_HEAD_H + effectiveCardFields(type).length * CARD_ROW_H;
  const width = styleWidth === null ? CARD_W : styleWidth;
  const height = styleHeight === null ? defaultHeight : styleHeight;
  return {
    w: Math.round(clampNumber(width, CARD_W_MIN, CARD_W_MAX)),
    h: Math.round(clampNumber(height, CARD_H_MIN, CARD_H_MAX)),
  };
}

/** 表格当前可见的数据列（字段名）；第一列元素名列固定宽 168，不在这里计算。 */
export function visibleTableColumns(table: TableState, type: EnumType | undefined): string[] {
  if (!table) return [];
  const allowed = type && Array.isArray(type.fields)
    ? new Set(type.fields.map((field) => field.name))
    : null;
  const hidden = new Set(Array.isArray(table.hiddenColumns) ? table.hiddenColumns : []);
  const seen = new Set<string>();
  const columns: string[] = [];
  const order = Array.isArray(table.columnOrder) ? table.columnOrder : [];
  for (const name of order) {
    if (typeof name !== 'string') continue;
    if (hidden.has(name) || seen.has(name)) continue;
    if (allowed && !allowed.has(name)) continue;
    seen.add(name);
    columns.push(name);
  }
  return columns;
}

/** 表格当前可见的元素行名。 */
export function visibleTableRows(table: TableState, type: EnumType | undefined): string[] {
  if (!table) return [];
  const hidden = new Set(Array.isArray(table.hiddenRows) ? table.hiddenRows : []);
  const seen = new Set<string>();
  const rows: string[] = [];
  const order = Array.isArray(table.rowOrder) ? table.rowOrder : [];
  for (const name of order) {
    if (typeof name !== 'string') continue;
    if (hidden.has(name) || seen.has(name)) continue;
    if (type && !hasOwn(type.elements, name)) continue;
    seen.add(name);
    rows.push(name);
  }
  return rows;
}

/**
 * 单个数据列的目标宽度（px）：有覆盖值时优先使用（clamp 48..520），
 * 否则按字段类型取基础宽，并保证字段名表头可读。
 * 未知 / 缺失字段用 `TABLE_COL_W` fallback；结果总是有限正整数，不会 NaN。
 * 第二参 `override` 可选，保持旧调用 `tableColumnWidthForField(field)` 兼容。
 */
export function tableColumnWidthForField(
  field: FieldDef | undefined,
  override?: number,
): number {
  const overrideValue = finiteOverride(override);
  if (overrideValue !== null) {
    return Math.round(clampNumber(overrideValue, TABLE_COL_MIN_W, TABLE_COL_MAX_W));
  }
  if (!field) return TABLE_COL_W;
  const base = TABLE_COL_WIDTH_BY_TYPE[field.type] ?? TABLE_COL_W;
  const name = typeof field.name === 'string' ? field.name : '';
  const nameChars = Array.from(name).length;
  const headerNeed = Math.min(
    TABLE_COL_HEADER_MAX_W,
    nameChars * TABLE_COL_HEADER_CHAR_W + TABLE_COL_HEADER_PAD_W,
  );
  const width = Math.max(base, headerNeed);
  return Number.isFinite(width) ? Math.round(width) : TABLE_COL_W;
}

/**
 * 第一列（元素名）宽度：`table.firstColWidth` 覆盖后 clamp 80..420，默认 168。
 */
export function tableFirstColWidth(table: TableState | undefined): number {
  const override = table ? finiteOverride(table.firstColWidth) : null;
  if (override === null) return TABLE_FIRST_COL_W;
  return Math.round(clampNumber(override, TABLE_FIRST_COL_MIN_W, TABLE_FIRST_COL_MAX_W));
}

/**
 * 表格当前可见数据列的真实宽度（按可见列顺序）。
 * 优先使用 `table.columnWidths[fieldName]`（clamp 48..520），否则按字段类型 / 表头计算。
 */
export function tableColumnWidths(table: TableState, type: EnumType | undefined): number[] {
  const fieldByName = new Map<string, FieldDef>();
  if (type && Array.isArray(type.fields)) {
    for (const field of type.fields) {
      if (!fieldByName.has(field.name)) fieldByName.set(field.name, field);
    }
  }
  const overrides =
    table && table.columnWidths && typeof table.columnWidths === 'object'
      ? table.columnWidths
      : {};
  return visibleTableColumns(table, type).map((name) =>
    tableColumnWidthForField(fieldByName.get(name), overrides[name]),
  );
}

/** 表格当前可见数据列的真实宽度（按可见列顺序）。 */
export function visibleTableColumnWidths(
  table: TableState,
  type: EnumType | undefined,
): number[] {
  return tableColumnWidths(table, type);
}

/**
 * 表格当前可见数据行的高度（按可见行顺序）。
 * 优先使用 `table.rowHeights[elementName]`（clamp 20..220），否则默认 32。
 */
export function tableRowHeights(table: TableState, type: EnumType | undefined): number[] {
  const overrides =
    table && table.rowHeights && typeof table.rowHeights === 'object'
      ? table.rowHeights
      : {};
  return visibleTableRows(table, type).map((name) => {
    const override = finiteOverride(overrides[name]);
    if (override === null) return TABLE_ROW_H;
    return Math.round(clampNumber(override, TABLE_ROW_MIN_H, TABLE_ROW_MAX_H));
  });
}

/**
 * 可见数据列的左边界（世界坐标，相对表格左上角）。
 * 返回长度与可见列数一致；第一列数据列的 left 为 `tableFirstColWidth(table)`。
 */
export function tableColumnLefts(table: TableState, type: EnumType | undefined): number[] {
  const widths = tableColumnWidths(table, type);
  const lefts: number[] = [];
  let left = tableFirstColWidth(table);
  for (const width of widths) {
    lefts.push(left);
    left += width;
  }
  return lefts;
}

export function tableSize(
  table: TableState,
  type: EnumType | undefined,
): { w: number; h: number } {
  const widths = tableColumnWidths(table, type);
  let width = tableFirstColWidth(table);
  for (const columnWidth of widths) width += columnWidth;
  let contentHeight = 0;
  for (const rowHeight of tableRowHeights(table, type)) contentHeight += rowHeight;
  return {
    w: Math.max(TABLE_FIRST_COL_MIN_W, Math.round(finiteOr(width, TABLE_FIRST_COL_W))),
    h: Math.round(TABLE_HEAD_H + Math.max(0, finiteOr(contentHeight, 0))),
  };
}

/* ── 画布元素矩形 ─────────────────────────────────────────── */

export function elementRect(
  sheet: SheetMeta,
  type: EnumType,
  name: string,
): Rect | null {
  const byName = sheet.positions[type.name];
  if (!byName || !hasOwn(byName, name)) return null;
  const point = byName[name];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const size = cardSize(type);
  return { x: point.x, y: point.y, w: size.w, h: size.h };
}

export function tableRect(table: TableState, type: EnumType | undefined): Rect {
  const size = tableSize(table, type);
  return {
    x: finiteOr(table.x, 0),
    y: finiteOr(table.y, 0),
    w: size.w,
    h: size.h,
  };
}

/* ── 收起容器视觉尺寸（数据 x/y/w/h 不变） ─────────────────── */

export const COLLAPSED_CONTAINER_MAX_W = 240;
export const COLLAPSED_CONTAINER_MAX_H = 148;

/** 收起态视觉宽：数据宽与 240 的较小值（不改数据 w/h）。 */
export function collapsedWidth(container: Pick<ContainerState, 'w'>): number {
  return Math.min(container.w, COLLAPSED_CONTAINER_MAX_W);
}

/** 收起态视觉高：数据高与 148 的较小值（不改数据 w/h）。 */
export function collapsedHeight(container: Pick<ContainerState, 'h'>): number {
  return Math.min(container.h, COLLAPSED_CONTAINER_MAX_H);
}

/**
 * 收起容器的视觉矩形：数据 x/y/w/h 保持不变，只按视觉上限收缩宽高，
 * 并收纳在原容器的右上角（右边缘 = x+w、上边缘 = y；left = x + w - 收起宽）。
 * 与 expandedContainerRect 共享同一右上角锚点，收起 / 展开互为逆操作。
 */
export function collapsedContainerRect(
  container: Pick<ContainerState, 'x' | 'y' | 'w' | 'h'>,
): Rect {
  const w = collapsedWidth(container);
  return {
    x: container.x + container.w - w,
    y: container.y,
    w,
    h: collapsedHeight(container),
  };
}

/**
 * 展开容器的视觉矩形 = 数据矩形本身。
 * 与 collapsedContainerRect 共享同一右上角锚点（右边缘 = x+w、上边缘 = y）：
 * 展开即从收起盒右上角向左 / 向下还原数据宽高，因此两态互为逆操作。
 */
export function expandedContainerRect(
  container: Pick<ContainerState, 'x' | 'y' | 'w' | 'h'>,
): Rect {
  return { x: container.x, y: container.y, w: container.w, h: container.h };
}

/** 容器当前视觉矩形统一入口：收起用右上角对齐的收起盒，展开用数据矩形。 */
export function containerVisualRect(
  container: Pick<ContainerState, 'x' | 'y' | 'w' | 'h' | 'collapsed'>,
): Rect {
  return container.collapsed === true
    ? collapsedContainerRect(container)
    : expandedContainerRect(container);
}

export interface ContainerMembers {
  /** 中心点落在容器矩形内的可见卡片（按 doc.types / sheet.visible 顺序）。 */
  elements: ElementRef[];
  /** 中心点落在容器矩形内且枚举类型仍存在的表格 id。 */
  tableIds: string[];
  /** 中心点落在容器矩形内的文本框 id。 */
  textBoxIds: string[];
  /** 中心点落在容器矩形内的形状 id。 */
  shapeIds: string[];
}

/**
 * 中心点是否落在矩形内（含边界）。任一坐标非有限时视为不在内部。
 * 中心点 = (x + w / 2, y + h / 2)，与容器采用同一世界坐标。
 */
export function centerInsideRect(rect: Rect, area: Rect): boolean {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.w) ||
    !Number.isFinite(rect.h) ||
    !Number.isFinite(area.x) ||
    !Number.isFinite(area.y) ||
    !Number.isFinite(area.w) ||
    !Number.isFinite(area.h)
  ) {
    return false;
  }
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  return cx >= area.x && cx <= area.x + area.w && cy >= area.y && cy <= area.y + area.h;
}

export interface ContainerOwnerOptions {
  /**
   * true：按容器当前视觉矩形判定（收起容器用右上角收起盒，展开 / 未设置用数据矩形）；
   * false / 省略：只按容器数据矩形 x/y/w/h 判定（R2 与旧文档迁移的默认语义）。
   */
  visual?: boolean;
}

/**
 * 对象按中心点应当归属的容器（R2 / 视觉落定）：
 * - 默认只看容器数据矩形 x/y/w/h（与是否收起无关），供迁移与 R2 既有语义使用；
 * - options.visual=true 时改用 containerVisualRect（收起容器按收起盒矩形）；
 * 命中多个取判定矩形面积 w*h 最小者，面积并列取 sheet.containers 中先出现者。
 * 没有命中 / 矩形含非有限坐标时返回 null。
 */
export function containerOwnerForRect(
  sheet: SheetMeta,
  rect: Rect,
  options?: ContainerOwnerOptions,
): ContainerState | null {
  const visual = options?.visual === true;
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  let owner: ContainerState | null = null;
  let bestArea = Infinity;
  for (const container of containers) {
    if (!container) continue;
    const area: Rect = visual
      ? containerVisualRect(container)
      : { x: container.x, y: container.y, w: container.w, h: container.h };
    if (!centerInsideRect(rect, area)) continue;
    const size = area.w * area.h;
    if (!Number.isFinite(size)) continue;
    // 严格小于才替换：面积并列时保留先出现的容器。
    if (size < bestArea) {
      bestArea = size;
      owner = container;
    }
  }
  return owner;
}

function typeByNameIn(doc: LoomDoc, typeName: string): EnumType | undefined {
  for (const type of doc.types) if (type.name === typeName) return type;
  return undefined;
}

/**
 * 显式成员在 doc / sheet 中对应的对象是否存在（不看卡片当前页可见性，也不要求卡片有坐标）。
 * - 卡片：类型与元素存在；
 * - 表格：表格存在且 enumType 类型仍存在；
 * - 文本框 / 形状：id 存在于对应数组。
 */
export function containerMemberExists(doc: LoomDoc, sheet: SheetMeta, member: ContainerMemberRef): boolean {
  if (!isContainerMemberRef(member)) return false;
  if (member.kind === 'element') {
    const type = typeByNameIn(doc, member.type);
    return Boolean(type && hasOwn(type.elements, member.name));
  }
  if (member.kind === 'table') {
    const table = (Array.isArray(sheet.tables) ? sheet.tables : []).find(
      (item) => item && item.id === member.id,
    );
    return Boolean(table && typeByNameIn(doc, table.enumType));
  }
  if (member.kind === 'text-box') {
    return (Array.isArray(sheet.textBoxes) ? sheet.textBoxes : []).some(
      (item) => item && item.id === member.id,
    );
  }
  return (Array.isArray(sheet.shapes) ? sheet.shapes : []).some((item) => item && item.id === member.id);
}

/**
 * 显式成员对象当前的数据矩形（存在即可，不看卡片可见性）。
 * 卡片没有坐标时返回 null；表格按 tableRect；文本框 / 形状用自身 x/y/w/h。
 * 用于 R4「成员中心是否仍在新容器矩形内」等判断。
 */
export function containerMemberRect(doc: LoomDoc, sheet: SheetMeta, member: ContainerMemberRef): Rect | null {
  if (!isContainerMemberRef(member)) return null;
  if (member.kind === 'element') {
    const type = typeByNameIn(doc, member.type);
    if (!type || !hasOwn(type.elements, member.name)) return null;
    return elementRect(sheet, type, member.name);
  }
  if (member.kind === 'table') {
    const table = (Array.isArray(sheet.tables) ? sheet.tables : []).find(
      (item) => item && item.id === member.id,
    );
    if (!table) return null;
    const type = typeByNameIn(doc, table.enumType);
    if (!type) return null;
    return tableRect(table, type);
  }
  if (member.kind === 'text-box') {
    const textBox = (Array.isArray(sheet.textBoxes) ? sheet.textBoxes : []).find(
      (item) => item && item.id === member.id,
    );
    if (!textBox) return null;
    return { x: textBox.x, y: textBox.y, w: textBox.w, h: textBox.h };
  }
  const shape = (Array.isArray(sheet.shapes) ? sheet.shapes : []).find(
    (item) => item && item.id === member.id,
  );
  if (!shape) return null;
  return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
}

/**
 * 显式成员是否「可参与判定」：
 * - 卡片：类型与元素存在、类型在本页显示、元素在本页可见；
 * - 表格：表格存在且 enumType 类型仍存在（不要求该类型在本页显示卡片）；
 * - 文本框 / 形状：存在即可。
 * 注意：不看对象当前坐标；隐藏成员不可参与几何再造，但仍保留成员资格。
 */
export function containerMemberParticipates(
  doc: LoomDoc,
  sheet: SheetMeta,
  member: ContainerMemberRef,
): boolean {
  if (!isContainerMemberRef(member)) return false;
  if (member.kind === 'element') {
    const type = typeByNameIn(doc, member.type);
    if (!type || !hasOwn(type.elements, member.name)) return false;
    if (!isTypeVisibleOnSheet(sheet, type.name)) return false;
    return isElementVisibleOnSheet(sheet, { type: member.type, name: member.name });
  }
  return containerMemberExists(doc, sheet, member);
}

/**
 * 参与 R2 归属判定的对象矩形：要求「可参与判定」（见 containerMemberParticipates）且有坐标；
 * 不满足参与条件 / 没有坐标的对象返回 null（R3 / R4 的 R2 重归属视为无主，不会落入容器）。
 */
export function containerMemberAssignableRect(
  doc: LoomDoc,
  sheet: SheetMeta,
  member: ContainerMemberRef,
): Rect | null {
  if (!containerMemberParticipates(doc, sheet, member)) return null;
  return containerMemberRect(doc, sheet, member);
}

/**
 * 当前页所有参与 R2 归属判定的对象（顺序：可见卡片 → 表格 → 文本框 → 形状，去重）。
 */
export function containerAssignableMembers(doc: LoomDoc, sheet: SheetMeta): ContainerMemberRef[] {
  const result: ContainerMemberRef[] = [];
  const seen = new Set<string>();
  const push = (member: ContainerMemberRef): void => {
    const key = containerMemberKey(member);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(member);
  };
  for (const ref of visibleElementRefs(doc, sheet)) {
    push({ kind: 'element', type: ref.type, name: ref.name });
  }
  for (const table of Array.isArray(sheet.tables) ? sheet.tables : []) {
    if (!table || typeof table.id !== 'string' || !table.id) continue;
    if (!typeByNameIn(doc, table.enumType)) continue;
    push({ kind: 'table', id: table.id });
  }
  for (const textBox of Array.isArray(sheet.textBoxes) ? sheet.textBoxes : []) {
    if (!textBox || typeof textBox.id !== 'string' || !textBox.id) continue;
    push({ kind: 'text-box', id: textBox.id });
  }
  for (const shape of Array.isArray(sheet.shapes) ? sheet.shapes : []) {
    if (!shape || typeof shape.id !== 'string' || !shape.id) continue;
    push({ kind: 'shape', id: shape.id });
  }
  return result;
}

/**
 * 旧文档迁移：对所有 members === undefined 的容器，按旧几何规则一次性写入显式成员。
 * - 仅当前页可见 / 存在的对象参与（R2 的参与条件）；
 * - 排他：已由任一显式容器（members 为数组）拥有的对象不会被迁移到旧容器；
 * - 归属按 R2：所有容器参与，面积最小、并列先出现；最小者仍是旧容器时才写入；
 * - 已存在 members 的容器原样保留。没有旧容器时返回原 sheet 引用。
 */
export function migrateLegacyContainerMembers(doc: LoomDoc, sheet: SheetMeta): SheetMeta {
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  if (!containers.some((container) => container && container.members === undefined)) return sheet;
  const explicitOwned = new Set<string>();
  for (const container of containers) {
    if (!container || !Array.isArray(container.members)) continue;
    for (const member of container.members) {
      if (isContainerMemberRef(member)) explicitOwned.add(containerMemberKey(member));
    }
  }
  const additions: ContainerMemberRef[][] = containers.map(() => []);
  for (const member of containerAssignableMembers(doc, sheet)) {
    const key = containerMemberKey(member);
    if (explicitOwned.has(key)) continue;
    const rect = containerMemberAssignableRect(doc, sheet, member);
    if (!rect) continue;
    const owner = containerOwnerForRect(sheet, rect);
    if (!owner) continue;
    const index = containers.indexOf(owner);
    if (index < 0) continue;
    // 显式容器（members 为数组）不接收迁移对象：数组是它唯一的成员来源。
    if (Array.isArray(owner.members)) continue;
    additions[index].push(member);
  }
  let changed = false;
  const next = containers.map((container, index) => {
    if (!container || container.members !== undefined) return container;
    changed = true;
    return { ...container, members: additions[index] };
  });
  return changed ? { ...sheet, containers: next } : sheet;
}

/**
 * 清洗已有显式成员：移除对象 / 类型不存在的引用（以 doc 中对象存在为准，不按当前页可见性清理）
 * 与重复项，保持顺序；未变化的容器复用原对象引用。无变化时返回原 containers 数组引用。
 */
export function cleanContainerMembers(doc: LoomDoc, sheet: SheetMeta): ContainerState[] {
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  let changed = false;
  const next = containers.map((container) => {
    if (!container || !Array.isArray(container.members)) return container;
    const seen = new Set<string>();
    let membersChanged = false;
    const kept: ContainerMemberRef[] = [];
    for (const member of container.members) {
      if (!isContainerMemberRef(member)) {
        membersChanged = true;
        continue;
      }
      const key = containerMemberKey(member);
      if (seen.has(key)) {
        membersChanged = true;
        continue;
      }
      seen.add(key);
      if (!containerMemberExists(doc, sheet, member)) {
        membersChanged = true;
        continue;
      }
      kept.push(member);
    }
    if (!membersChanged) return container;
    changed = true;
    return { ...container, members: kept };
  });
  return changed ? next : containers;
}

/**
 * 损坏数据防御：同一对象被多个显式容器同时声明时，按 R2 规则归「声明它的容器」中
 * 展开矩形面积 w*h 最小者，面积并列取 sheet.containers 中先出现者；其它容器移除该引用。
 * - 只在声明者之间裁决（未声明该对象的容器不会因几何包含而夺取，保留显式成员可落在矩形外的语义）；
 * - 获胜容器的成员保留原顺序；未变化的容器 / 数组复用原引用；无重复时返回原 containers 数组引用。
 */
export function dedupeContainerMembers(sheet: SheetMeta): ContainerState[] {
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  if (containers.length < 2) return containers;
  const declaringIndexes = new Map<string, number[]>();
  containers.forEach((container, index) => {
    if (!container || !Array.isArray(container.members)) return;
    const seenInContainer = new Set<string>();
    for (const member of container.members) {
      if (!isContainerMemberRef(member)) continue;
      const key = containerMemberKey(member);
      if (seenInContainer.has(key)) continue; // 单容器内重复由 cleanContainerMembers 负责
      seenInContainer.add(key);
      const list = declaringIndexes.get(key);
      if (list) list.push(index);
      else declaringIndexes.set(key, [index]);
    }
  });
  const winnerByKey = new Map<string, number>();
  for (const [key, indexes] of declaringIndexes) {
    if (indexes.length < 2) continue;
    let winner = indexes[0];
    let bestArea = Infinity;
    for (const index of indexes) {
      const container = containers[index];
      const area = Number.isFinite(container.w) && Number.isFinite(container.h)
        ? container.w * container.h
        : Infinity;
      // 严格小于才替换：面积并列时保留 sheet.containers 中先出现者（indexes 已按顺序）。
      if (area < bestArea) {
        bestArea = area;
        winner = index;
      }
    }
    winnerByKey.set(key, winner);
  }
  if (winnerByKey.size === 0) return containers;
  let changed = false;
  const next = containers.map((container, index) => {
    if (!container || !Array.isArray(container.members)) return container;
    let listChanged = false;
    const kept = container.members.filter((member) => {
      if (!isContainerMemberRef(member)) return true;
      const winner = winnerByKey.get(containerMemberKey(member));
      if (winner === undefined || winner === index) return true;
      listChanged = true;
      return false;
    });
    if (!listChanged) return container;
    changed = true;
    return { ...container, members: kept };
  });
  return changed ? next : containers;
}

/**
 * 中心点落在指定容器矩形内的画布对象：仅可见卡片、表格、文本框与形状；
 * 不含容器自身和其他容器。
 *
 * 成员来源：
 * - members 存在（显式，含 []）：读取显式成员并做可见性 / 存在性过滤，
 *   **不再按当前位置过滤**（显式成员即使落在容器矩形外也算成员）；
 * - members 缺省（未经 reconcile 的旧数据 / 构造 / 测试）：回退旧几何判定，
 *   每次按当前几何位置动态判定。
 *
 * - 卡片：elementRect(sheet, type, name)，需类型与元素均在本页可见；
 * - 表格：tableRect(table, type)，仅枚举类型仍存在时计入；
 * - 文本框 / 形状：使用自身的 {x,y,w,h}；
 * - 中心点落在容器矩形内（含边界）；非法坐标视为不在内部；
 * - 未知容器 id（或容器字段为脏数据）返回空结果，不抛异常。
 */
export function containerMembers(
  doc: LoomDoc,
  sheet: SheetMeta,
  containerId: string,
): ContainerMembers {
  const members: ContainerMembers = { elements: [], tableIds: [], textBoxIds: [], shapeIds: [] };
  const containers = Array.isArray(sheet.containers) ? sheet.containers : [];
  const container = containers.find((item) => item && item.id === containerId);
  if (!container) return members;
  if (Array.isArray(container.members)) {
    const seen = new Set<string>();
    for (const member of container.members) {
      if (!isContainerMemberRef(member)) continue;
      const key = containerMemberKey(member);
      if (seen.has(key)) continue;
      seen.add(key);
      if (member.kind === 'element') {
        // 显式成员只按可见性 / 存在性过滤，不要求当前坐标（与「不再按当前位置过滤」一致）。
        if (!containerMemberParticipates(doc, sheet, member)) continue;
        members.elements.push({ type: member.type, name: member.name });
      } else if (member.kind === 'table') {
        if (!containerMemberExists(doc, sheet, member)) continue;
        members.tableIds.push(member.id);
      } else if (member.kind === 'text-box') {
        if (!containerMemberExists(doc, sheet, member)) continue;
        members.textBoxIds.push(member.id);
      } else {
        if (!containerMemberExists(doc, sheet, member)) continue;
        members.shapeIds.push(member.id);
      }
    }
    return members;
  }
  const area: Rect = { x: container.x, y: container.y, w: container.w, h: container.h };

  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);

  for (const ref of visibleElementRefs(doc, sheet)) {
    const type = typeByName.get(ref.type);
    if (!type) continue;
    const rect = elementRect(sheet, type, ref.name);
    if (rect && centerInsideRect(rect, area)) members.elements.push(ref);
  }

  for (const table of Array.isArray(sheet.tables) ? sheet.tables : []) {
    if (!table || typeof table.id !== 'string') continue;
    const type = typeByName.get(table.enumType);
    if (!type) continue;
    if (centerInsideRect(tableRect(table, type), area)) members.tableIds.push(table.id);
  }

  for (const textBox of Array.isArray(sheet.textBoxes) ? sheet.textBoxes : []) {
    if (!textBox || typeof textBox.id !== 'string') continue;
    const rect: Rect = { x: textBox.x, y: textBox.y, w: textBox.w, h: textBox.h };
    if (centerInsideRect(rect, area)) members.textBoxIds.push(textBox.id);
  }

  for (const shape of Array.isArray(sheet.shapes) ? sheet.shapes : []) {
    if (!shape || typeof shape.id !== 'string') continue;
    const rect: Rect = { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    if (centerInsideRect(rect, area)) members.shapeIds.push(shape.id);
  }

  return members;
}

/**
 * 当前页可见、且所在枚举类型在当前页显示的（类型, 元素）列表。
 * 顺序为 doc.types 顺序，其次为 sheet.visible 中的顺序；去重。
 */
export function visibleElementRefs(doc: LoomDoc, sheet: SheetMeta): ElementRef[] {
  const refs: ElementRef[] = [];
  const seen = new Set<string>();
  for (const type of doc.types) {
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    const names = sheet.visible[type.name];
    if (!Array.isArray(names)) continue;
    for (const name of names) {
      if (!hasOwn(type.elements, name)) continue;
      const key = elementRefKey({ type: type.name, name });
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ type: type.name, name });
    }
  }
  return refs;
}

/** 当前页所有可见卡片与表格的包围盒；没有内容时返回 null。 */
export function sheetBounds(doc: LoomDoc, sheet: SheetMeta): Rect | null {
  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (rect: Rect): void => {
    if (
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      !Number.isFinite(rect.w) ||
      !Number.isFinite(rect.h)
    ) {
      return;
    }
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.w);
    maxY = Math.max(maxY, rect.y + rect.h);
  };

  for (const ref of visibleElementRefs(doc, sheet)) {
    const type = typeByName.get(ref.type);
    if (!type) continue;
    const rect = elementRect(sheet, type, ref.name);
    if (rect) include(rect);
  }
  for (const table of sheet.tables) {
    include(tableRect(table, typeByName.get(table.enumType)));
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  return { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
}

/**
 * 「适应画布」用的可视范围：在卡片 / 表格范围（sheetBounds）基础上并入当前页的
 * 文本框、容器、形状范围。不改 sheetBounds 本体，避免影响 PNG 导出等只关心卡片 / 表格的调用方。
 */
export function sheetVisualBounds(doc: LoomDoc, sheet: SheetMeta): Rect | null {
  const base = sheetBounds(doc, sheet);
  let minX = base ? base.x : Infinity;
  let minY = base ? base.y : Infinity;
  let maxX = base ? base.x + base.w : -Infinity;
  let maxY = base ? base.y + base.h : -Infinity;
  const include = (x: number, y: number, w: number, h: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const textBox of Array.isArray(sheet.textBoxes) ? sheet.textBoxes : []) {
    include(textBox.x, textBox.y, textBox.w, textBox.h);
  }
  for (const container of Array.isArray(sheet.containers) ? sheet.containers : []) {
    include(container.x, container.y, container.w, container.h);
  }
  for (const shape of Array.isArray(sheet.shapes) ? sheet.shapes : []) {
    include(shape.x, shape.y, shape.w, shape.h);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }
  return { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
}

/* ── 空闲位置 / 视野 ──────────────────────────────────────── */

/**
 * 在 occupied 矩形之间找一个能放下 w×h 的确定性位置，和已有矩形至少留 12px 间距。
 * 先试 desired，再一层层向外找；若一圈都没找到，放在所有已有矩形最右侧。
 */
export function findFreePosition(
  occupied: Rect[],
  desired: Point,
  w: number,
  h: number,
): Point {
  const MARGIN = 12;
  const width = Math.max(1, finiteOr(w, 1));
  const height = Math.max(1, finiteOr(h, 1));
  const dx = finiteOr(desired.x, 0);
  const dy = finiteOr(desired.y, 0);

  const obstacles: Rect[] = [];
  for (const rect of occupied) {
    if (
      !rect ||
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      !Number.isFinite(rect.w) ||
      !Number.isFinite(rect.h)
    ) {
      continue;
    }
    obstacles.push(rect);
  }

  const collides = (x: number, y: number): boolean => {
    for (const rect of obstacles) {
      if (
        x < rect.x + rect.w + MARGIN &&
        x + width + MARGIN > rect.x &&
        y < rect.y + rect.h + MARGIN &&
        y + height + MARGIN > rect.y
      ) {
        return true;
      }
    }
    return false;
  };

  if (!collides(dx, dy)) return { x: dx, y: dy };

  const stepX = width + MARGIN * 2;
  const stepY = height + MARGIN * 2;
  const MAX_RING = 32;
  for (let ring = 1; ring <= MAX_RING; ring += 1) {
    for (let oy = -ring; oy <= ring; oy += 1) {
      for (let ox = -ring; ox <= ring; ox += 1) {
        if (Math.max(Math.abs(ox), Math.abs(oy)) !== ring) continue;
        const x = dx + ox * stepX;
        const y = dy + oy * stepY;
        if (!collides(x, y)) return { x, y };
      }
    }
  }

  // 兜底：放在所有已有矩形右侧，必然与它们保持至少 MARGIN 的水平距离。
  let maxRight = -Infinity;
  for (const rect of obstacles) maxRight = Math.max(maxRight, rect.x + rect.w);
  if (Number.isFinite(maxRight)) return { x: maxRight + MARGIN, y: dy };
  return { x: dx + stepX * (MAX_RING + 1), y: dy };
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, finiteOr(zoom, 1)));
}

/**
 * 把世界坐标包围盒居中放进屏幕可用区域。
 * viewport 变换：screen = world * zoom + (x, y)。
 */
export function fitViewport(
  bounds: Rect,
  area: { x: number; y: number; w: number; h: number },
): Viewport {
  const bx = finiteOr(bounds.x, 0);
  const by = finiteOr(bounds.y, 0);
  const bw = Math.max(1, finiteOr(bounds.w, 1));
  const bh = Math.max(1, finiteOr(bounds.h, 1));
  const ax = finiteOr(area.x, 0);
  const ay = finiteOr(area.y, 0);
  const aw = Math.max(1, finiteOr(area.w, 1));
  const ah = Math.max(1, finiteOr(area.h, 1));

  // 适应全部时最多回到 100%，避免只有一张卡片时被放得过大。
  const zoom = clampZoom(Math.min(1, aw / bw, ah / bh));
  return {
    x: ax + (aw - bw * zoom) / 2 - bx * zoom,
    y: ay + (ah - bh * zoom) / 2 - by * zoom,
    zoom,
  };
}

/** 屏幕中心对应的世界坐标。 */
export function viewportCenterWorld(
  vp: Viewport,
  width: number,
  height: number,
): Point {
  const zoom = finiteOr(vp.zoom, 1);
  const safeZoom = Math.abs(zoom) < 1e-9 ? 1 : zoom;
  const cx = Math.max(0, finiteOr(width, 0)) / 2;
  const cy = Math.max(0, finiteOr(height, 0)) / 2;
  return {
    x: (cx - finiteOr(vp.x, 0)) / safeZoom,
    y: (cy - finiteOr(vp.y, 0)) / safeZoom,
  };
}

/* ── 引用箭头几何 ─────────────────────────────────────────── */

export interface ArrowGeometry {
  /** 世界坐标 SVG path：从 from 边界到 to 边界的三次贝塞尔。 */
  path: string;
  /** 命中带路径：在 path 终点后补一段到箭头尖端，让点击箭头头部也能选中连线。 */
  hitPath: string;
  start: Point;
  end: Point;
  mid: Point;
  /** 箭头在 end 处的切线角（弧度，atan2(dy, dx)）；画箭头头部时用。 */
  endAngle: number;
  /** 标签位置（曲线中点）。 */
  label: Point;
  /** 箭头头部三角形（tip / 底边两点）；尺寸随世界缩放。 */
  arrowPoints: string;
}

function roundCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return cleanZero(Math.round(value * 100) / 100);
}

/* ── 连线自由出入点 ───────────────────────────────────────── */

const ANCHOR_INSET = 14;
const ARROW_TRIM = 20;
const ARROW_TIP_DISTANCE = 10;
const ARROW_HEAD_LENGTH = 8;
const ARROW_HEAD_HALF_WIDTH = 4.2;

function isArrowSide(value: unknown): value is ArrowSide {
  return value === 'top' || value === 'right' || value === 'bottom' || value === 'left';
}

export type ArrowAnchorShapeResult =
  | { ok: true; anchor: AnchorPoint }
  | { ok: false; reason: string };

/**
 * 单个锚点的统一物理 / 结构校验（parse、reconcile、serialize 共用）。
 *
 * - 必须且只能包含 x、y、side 三个有限数字 / 合法边；
 * - x/y 非负，且不超过卡片最大允许尺寸（CARD_W_MAX / CARD_H_MAX）；
 * - top / left 必须贴对应边（y === 0 / x === 0），bottom / right 的坐标必须大于 0。
 *   实际卡片宽高在 parse 时未知，由 reconcile / serialize 阶段按实际 rect 再次吸附夹紧。
 */
export function validateArrowAnchorShape(raw: unknown): ArrowAnchorShapeResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: '必须是对象' };
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !keys.every((key) => key === 'x' || key === 'y' || key === 'side')) {
    return { ok: false, reason: '必须且只能包含 x、y、side' };
  }
  const x = record.x;
  const y = record.y;
  const side = record.side;
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return { ok: false, reason: 'x/y 必须是有限数字' };
  }
  if (x < 0 || y < 0) return { ok: false, reason: 'x/y 不能为负数' };
  if (x > CARD_W_MAX || y > CARD_H_MAX) {
    return { ok: false, reason: `x/y 超出卡片最大允许范围（${CARD_W_MAX}×${CARD_H_MAX}）` };
  }
  if (!isArrowSide(side)) {
    return { ok: false, reason: 'side 必须是 top/right/bottom/left' };
  }
  if (side === 'top' && y !== 0) return { ok: false, reason: 'side 为 top 时 y 必须为 0' };
  if (side === 'left' && x !== 0) return { ok: false, reason: 'side 为 left 时 x 必须为 0' };
  if (side === 'bottom' && y <= 0) return { ok: false, reason: 'side 为 bottom 时 y 必须大于 0' };
  if (side === 'right' && x <= 0) return { ok: false, reason: 'side 为 right 时 x 必须大于 0' };
  return { ok: true, anchor: { x, y, side } };
}

/**
 * 把（已通过形状校验的）锚点吸附到实际卡片 rect：所在边固定到 0 / w / 0 / h，
 * 沿边坐标夹在 [inset, 边长 - inset] 区间内，避免合法但超出具体卡尺寸的坐标画出飞线。
 */
export function clampAnchorToRect(anchor: AnchorPoint, rect: Rect): AnchorPoint {
  const w = Math.max(1, finiteOr(rect?.w, 1));
  const h = Math.max(1, finiteOr(rect?.h, 1));
  const insetX = Math.min(ANCHOR_INSET, w / 2);
  const insetY = Math.min(ANCHOR_INSET, h / 2);
  const px = clampNumber(finiteOr(anchor.x, 0), insetX, Math.max(insetX, w - insetX));
  const py = clampNumber(finiteOr(anchor.y, 0), insetY, Math.max(insetY, h - insetY));
  const round = (value: number): number => {
    const rounded = Math.round(value * 100) / 100;
    return Object.is(rounded, -0) ? 0 : rounded;
  };
  switch (anchor.side) {
    case 'top':
      return { x: round(px), y: 0, side: 'top' };
    case 'bottom':
      return { x: round(px), y: round(h), side: 'bottom' };
    case 'left':
      return { x: 0, y: round(py), side: 'left' };
    default:
      return { x: round(w), y: round(py), side: 'right' };
  }
}

function normalForSide(side: ArrowSide): Point {
  switch (side) {
    case 'top':
      return { x: 0, y: -1 };
    case 'right':
      return { x: 1, y: 0 };
    case 'bottom':
      return { x: 0, y: 1 };
    default:
      return { x: -1, y: 0 };
  }
}

/**
 * 把世界坐标指针吸附到卡片四条边中最近的一条边上（卡片局部坐标）。
 * 与旧版 `nearestAnchorOnBox` 规则一致：坐标夹在卡片矩形内，距角至少 14px。
 */
export function nearestAnchorOnRect(rect: Rect, worldPoint: Point): AnchorPoint {
  const w = Math.max(1, finiteOr(rect?.w, 1));
  const h = Math.max(1, finiteOr(rect?.h, 1));
  const rx = finiteOr(rect?.x, 0);
  const ry = finiteOr(rect?.y, 0);
  const px = finiteOr(worldPoint?.x, rx);
  const py = finiteOr(worldPoint?.y, ry);
  const localX = clampNumber(px - rx, 0, w);
  const localY = clampNumber(py - ry, 0, h);
  const insetX = Math.min(ANCHOR_INSET, w / 2);
  const insetY = Math.min(ANCHOR_INSET, h / 2);
  const candidates: { anchor: AnchorPoint; distance: number }[] = [
    {
      anchor: { x: 0, y: clampNumber(localY, insetY, h - insetY), side: 'left' },
      distance: localX,
    },
    {
      anchor: { x: w, y: clampNumber(localY, insetY, h - insetY), side: 'right' },
      distance: w - localX,
    },
    {
      anchor: { x: clampNumber(localX, insetX, w - insetX), y: 0, side: 'top' },
      distance: localY,
    },
    {
      anchor: { x: clampNumber(localX, insetX, w - insetX), y: h, side: 'bottom' },
      distance: h - localY,
    },
  ];
  let best = candidates[0];
  for (const candidate of candidates) {
    if (candidate.distance < best.distance - 0.001) best = candidate;
  }
  return { ...best.anchor };
}

/**
 * 归一化每页的连线自由出入点：只保留通过统一形状校验的锚点。
 * - `validIds`：可选，当前文档逻辑引用仍存在的 arrow id 集合；不存在 / 已清除的引用锚点被剪掉。
 * - `clamp`：可选，按当前页实际卡片 rect 做吸附夹紧；返回 undefined 表示丢弃该端。
 * 非法项 / 空项 / 空 pair 被过滤；没有任何合法锚点时返回 undefined（不写空对象）。
 */
export function normalizeArrowAnchors(
  raw: unknown,
  validIds?: ReadonlySet<string>,
  clamp?: (arrowId: string, end: 'source' | 'target', anchor: AnchorPoint) => AnchorPoint | undefined,
): ArrowAnchors | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const result: ArrowAnchors = {};
  let count = 0;
  for (const [arrowId, rawPair] of Object.entries(raw as Record<string, unknown>)) {
    if (!arrowId) continue;
    if (validIds && !validIds.has(arrowId)) continue;
    if (!rawPair || typeof rawPair !== 'object' || Array.isArray(rawPair)) continue;
    const pair = rawPair as Record<string, unknown>;
    if (Object.keys(pair).some((key) => key !== 'source' && key !== 'target')) continue;
    const sourceShape = hasOwn(pair, 'source') ? validateArrowAnchorShape(pair.source) : null;
    const targetShape = hasOwn(pair, 'target') ? validateArrowAnchorShape(pair.target) : null;
    let source = sourceShape?.ok ? sourceShape.anchor : undefined;
    let target = targetShape?.ok ? targetShape.anchor : undefined;
    if (clamp) {
      if (source) source = clamp(arrowId, 'source', source);
      if (target) target = clamp(arrowId, 'target', target);
    }
    if (!source && !target) continue;
    result[arrowId] = {
      ...(source ? { source } : {}),
      ...(target ? { target } : {}),
    };
    count += 1;
  }
  return count > 0 ? result : undefined;
}

/** 归一化结果与原始值是否逐字段相等（用于保留原始对象引用，避免 reconcile 抖动）。 */
export function sameArrowAnchors(normalized: ArrowAnchors | undefined, raw: unknown): boolean {
  if (normalized === undefined) return raw === undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rawMap = raw as Record<string, unknown>;
  const normalizedKeys = Object.keys(normalized);
  if (Object.keys(rawMap).length !== normalizedKeys.length) return false;
  for (const arrowId of normalizedKeys) {
    if (!hasOwn(rawMap, arrowId)) return false;
    const rawPair = rawMap[arrowId];
    if (!rawPair || typeof rawPair !== 'object' || Array.isArray(rawPair)) return false;
    const rawPairRecord = rawPair as Record<string, unknown>;
    const pair = normalized[arrowId];
    const ends: Array<'source' | 'target'> = ['source', 'target'];
    let expectedKeyCount = 0;
    for (const end of ends) {
      const anchor = pair[end];
      if (!anchor) continue;
      expectedKeyCount += 1;
      const rawAnchor = rawPairRecord[end];
      if (!rawAnchor || typeof rawAnchor !== 'object' || Array.isArray(rawAnchor)) return false;
      const record = rawAnchor as Record<string, unknown>;
      if (Object.keys(record).length !== 3) return false;
      if (record.x !== anchor.x || record.y !== anchor.y || record.side !== anchor.side) return false;
    }
    if (Object.keys(rawPairRecord).length !== expectedKeyCount) return false;
  }
  return true;
}

function defaultAnchorsBetweenRects(
  from: Rect,
  to: Rect,
): { source: AnchorPoint; target: AnchorPoint } {
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
    return {
      source: { x: from.w, y: from.h / 2, side: 'right' },
      target: { x: 0, y: to.h / 2, side: 'left' },
    };
  }
  const ray = (rect: Rect, dirX: number, dirY: number): AnchorPoint => {
    const halfW = rect.w / 2;
    const halfH = rect.h / 2;
    const insetX = Math.min(ANCHOR_INSET, rect.w / 2);
    const insetY = Math.min(ANCHOR_INSET, rect.h / 2);
    const tX = Math.abs(dirX) > 0.0001 ? halfW / Math.abs(dirX) : Infinity;
    const tY = Math.abs(dirY) > 0.0001 ? halfH / Math.abs(dirY) : Infinity;
    if (tX <= tY) {
      return {
        x: dirX >= 0 ? rect.w : 0,
        y: clampNumber(halfH + dirY * tX, insetY, rect.h - insetY),
        side: dirX >= 0 ? 'right' : 'left',
      };
    }
    return {
      x: clampNumber(halfW + dirX * tY, insetX, rect.w - insetX),
      y: dirY >= 0 ? rect.h : 0,
      side: dirY >= 0 ? 'bottom' : 'top',
    };
  };
  return { source: ray(from, dx, dy), target: ray(to, -dx, -dy) };
}

/** 旧版箭头头部：tip 从终点沿入线方向内收（默认最多 10px / 自定义 10px），底边再退 length，半宽 halfWidth。 */
function arrowHeadPolygon(tip: Point, angle: number, length: number, halfWidth: number): string {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const baseX = tip.x - cos * length;
  const baseY = tip.y - sin * length;
  return [
    `${roundCoord(tip.x)},${roundCoord(tip.y)}`,
    `${roundCoord(baseX - sin * halfWidth)},${roundCoord(baseY + cos * halfWidth)}`,
    `${roundCoord(baseX + sin * halfWidth)},${roundCoord(baseY - cos * halfWidth)}`,
  ].join(' ');
}

/**
 * 有自定义锚点时的旧式曲线：终点退 20px 收束、箭头 tip 再内收 10px、底边退 8px。
 * start / end 仍是两张卡片上的真实锚点（供手柄定位）。
 */
function anchoredArrowGeometry(
  from: Rect,
  to: Rect,
  sourceAnchor: AnchorPoint,
  targetAnchor: AnchorPoint,
): ArrowGeometry {
  const start: Point = { x: from.x + sourceAnchor.x, y: from.y + sourceAnchor.y };
  const end: Point = { x: to.x + targetAnchor.x, y: to.y + targetAnchor.y };
  const startNormal = normalForSide(sourceAnchor.side);
  const endNormal = normalForSide(targetAnchor.side);
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  const offset = Math.max(28, Math.min(150, distance * 0.42));
  const c1: Point = { x: start.x + startNormal.x * offset, y: start.y + startNormal.y * offset };
  const c2: Point = { x: end.x + endNormal.x * offset, y: end.y + endNormal.y * offset };
  let angle = Math.atan2(end.y - c2.y, end.x - c2.x);
  if (!Number.isFinite(angle)) angle = 0;
  if (Math.hypot(end.y - c2.y, end.x - c2.x) < 1e-9) {
    angle = Math.atan2(end.y - start.y, end.x - start.x);
    if (!Number.isFinite(angle)) angle = 0;
  }
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const pathEnd: Point = { x: end.x - ARROW_TRIM * cos, y: end.y - ARROW_TRIM * sin };
  const path =
    `M ${roundCoord(start.x)} ${roundCoord(start.y)} ` +
    `C ${roundCoord(c1.x)} ${roundCoord(c1.y)}, ${roundCoord(c2.x)} ${roundCoord(c2.y)}, ` +
    `${roundCoord(pathEnd.x)} ${roundCoord(pathEnd.y)}`;
  const midX = (start.x + 3 * c1.x + 3 * c2.x + pathEnd.x) / 8;
  const midY = (start.y + 3 * c1.y + 3 * c2.y + pathEnd.y) / 8;
  const tip: Point = { x: end.x - ARROW_TIP_DISTANCE * cos, y: end.y - ARROW_TIP_DISTANCE * sin };
  const arrowPoints = arrowHeadPolygon(tip, angle, ARROW_HEAD_LENGTH, ARROW_HEAD_HALF_WIDTH);
  const hitPath = `${path} L ${roundCoord(tip.x)} ${roundCoord(tip.y)}`;
  return {
    path,
    hitPath,
    start: { x: cleanZero(start.x), y: cleanZero(start.y) },
    end: { x: cleanZero(end.x), y: cleanZero(end.y) },
    mid: { x: cleanZero(midX), y: cleanZero(midY) },
    endAngle: angle,
    label: { x: cleanZero(midX), y: cleanZero(midY) },
    arrowPoints,
  };
}

/**
 * 计算两卡片之间的三次贝塞尔箭头。
 *
 * - `start` / `end` 落在两张卡片的边界上（供手柄定位）；曲线终点收在箭头底边，
 *   默认与自定义分支的箭头尖端都在目标边界外侧，不压住目标端手柄圆点。
 * - `routingOffset` 沿连接方向的垂直方向错开整条曲线（单位=世界坐标 px）。
 *   由于相反方向的法线相反，同一对卡片双向都传相同的正 offset 时，两条曲线会自动分居两侧。
 * - `anchors` 存在任一端自由锚点时，改用锚点 + 所在边外法线的旧式曲线；
 *   缺失的一端按两卡片中心射线补默认边界点。
 */
export function computeArrowGeometry(
  from: Rect,
  to: Rect,
  routingOffset = 0,
  anchors?: ArrowAnchorPair | null,
): ArrowGeometry {
  const f: Rect = {
    x: finiteOr(from.x, 0),
    y: finiteOr(from.y, 0),
    w: Math.max(1, finiteOr(from.w, 1)),
    h: Math.max(1, finiteOr(from.h, 1)),
  };
  const t: Rect = {
    x: finiteOr(to.x, 0),
    y: finiteOr(to.y, 0),
    w: Math.max(1, finiteOr(to.w, 1)),
    h: Math.max(1, finiteOr(to.h, 1)),
  };
  const sourceShape = validateArrowAnchorShape(anchors?.source);
  const targetShape = validateArrowAnchorShape(anchors?.target);
  const customSource = sourceShape.ok ? sourceShape.anchor : undefined;
  const customTarget = targetShape.ok ? targetShape.anchor : undefined;
  if (customSource || customTarget) {
    const defaults = defaultAnchorsBetweenRects(f, t);
    return anchoredArrowGeometry(f, t, customSource ?? defaults.source, customTarget ?? defaults.target);
  }
  const offset = finiteOr(routingOffset, 0);

  const fcx = f.x + f.w / 2;
  const fcy = f.y + f.h / 2;
  const tcx = t.x + t.w / 2;
  const tcy = t.y + t.h / 2;
  let dx = tcx - fcx;
  let dy = tcy - fcy;
  const centerDistance = Math.hypot(dx, dy);
  if (centerDistance < 1e-6) {
    dx = 1;
    dy = 0;
  } else {
    dx /= centerDistance;
    dy /= centerDistance;
  }
  const ux = dx;
  const uy = dy;
  const absX = Math.abs(ux);
  const absY = Math.abs(uy);
  // 从每个矩形的中心沿连线方向射线，求它与该矩形边界的交点。
  const rayToBoundary = (rect: Rect, dirX: number, dirY: number): {
    x: number;
    y: number;
    verticalSide: boolean;
  } => {
    const tx = Math.abs(dirX) > 1e-9 ? rect.w / 2 / Math.abs(dirX) : Infinity;
    const ty = Math.abs(dirY) > 1e-9 ? rect.h / 2 / Math.abs(dirY) : Infinity;
    const verticalSide = tx <= ty;
    const distance = Number.isFinite(Math.min(tx, ty)) ? Math.max(0, Math.min(tx, ty)) : 0;
    return {
      x: rect.x + rect.w / 2 + dirX * distance,
      y: rect.y + rect.h / 2 + dirY * distance,
      verticalSide,
    };
  };
  const fromHit = rayToBoundary(f, ux, uy);
  const toHit = rayToBoundary(t, -ux, -uy);
  let sx = fromHit.x;
  let sy = fromHit.y;
  let ex = toHit.x;
  let ey = toHit.y;

  // 把垂直方向偏移投影到各自所在的边上（沿边滑动，端点始终留在矩形边界上）。
  const padFor = (rect: Rect): number => Math.min(8, Math.max(0, Math.min(rect.w, rect.h) / 2 - 0.01));
  if (fromHit.verticalSide) {
    const shift = (ux >= 0 ? 1 : -1) * offset;
    const pad = padFor(f);
    sy = Math.min(f.y + f.h - pad, Math.max(f.y + pad, sy + shift));
  } else {
    const shift = (uy >= 0 ? -1 : 1) * offset;
    const pad = padFor(f);
    sx = Math.min(f.x + f.w - pad, Math.max(f.x + pad, sx + shift));
  }
  if (toHit.verticalSide) {
    const shift = (ux >= 0 ? 1 : -1) * offset;
    const pad = padFor(t);
    ey = Math.min(t.y + t.h - pad, Math.max(t.y + pad, ey + shift));
  } else {
    const shift = (uy >= 0 ? -1 : 1) * offset;
    const pad = padFor(t);
    ex = Math.min(t.x + t.w - pad, Math.max(t.x + pad, ex + shift));
  }

  // 曲线从边界向外出发，在终点从外侧切入（控制点位于卡片外侧）。
  const nfx = fromHit.verticalSide ? (ux >= 0 ? 1 : -1) : 0;
  const nfy = fromHit.verticalSide ? 0 : (uy >= 0 ? 1 : -1);
  const ntx = toHit.verticalSide ? (ux >= 0 ? -1 : 1) : 0;
  const nty = toHit.verticalSide ? 0 : (uy >= 0 ? -1 : 1);

  const gap = Math.hypot(ex - sx, ey - sy);
  // 缩短前的原默认曲线：仅用于标签中点与入线方向，避免标签整体向来源侧偏移。
  const legacyBend = Math.min(150, gap * 0.42);
  const legacyC1x = sx + nfx * legacyBend;
  const legacyC1y = sy + nfy * legacyBend;
  const legacyC2x = ex + ntx * legacyBend;
  const legacyC2y = ey + nty * legacyBend;
  let endAngle = Math.atan2(ey - legacyC2y, ex - legacyC2x);
  if (!Number.isFinite(endAngle)) endAngle = 0;
  if (Math.hypot(ey - legacyC2y, ex - legacyC2x) < 1e-9) {
    endAngle = Math.atan2(ey - sy, ex - sx);
    if (!Number.isFinite(endAngle)) endAngle = 0;
  }
  // 箭头尖端沿入线方向从目标边界锚点退回：目标端圆点手柄外环半径 7px，
  // 退距最多 10px；间距不足时优先缩短箭头长度，尖端不落回手柄圆点上。
  const tipDistance = Math.min(ARROW_TIP_DISTANCE, Math.max(0, gap - 3));
  const tip: Point = { x: ex + ntx * tipDistance, y: ey + nty * tipDistance };
  const arrowLength = Math.min(ARROW_HEAD_LENGTH, Math.max(0, gap - tipDistance));
  const arrowHalfWidth =
    ARROW_HEAD_HALF_WIDTH * Math.max(0.4, arrowLength / ARROW_HEAD_LENGTH);
  const headCos = Math.cos(endAngle);
  const headSin = Math.sin(endAngle);
  const base: Point = {
    x: tip.x - headCos * arrowLength,
    y: tip.y - headSin * arrowLength,
  };
  const gapAfter = Math.hypot(base.x - sx, base.y - sy);
  const bend = Math.min(150, gapAfter * 0.42);
  const c1x = sx + nfx * bend;
  const c1y = sy + nfy * bend;
  const c2x = base.x + ntx * bend;
  const c2y = base.y + nty * bend;

  const path =
    `M ${roundCoord(sx)} ${roundCoord(sy)} ` +
    `C ${roundCoord(c1x)} ${roundCoord(c1y)}, ${roundCoord(c2x)} ${roundCoord(c2y)}, ` +
    `${roundCoord(base.x)} ${roundCoord(base.y)}`;

  const midX = (sx + 3 * legacyC1x + 3 * legacyC2x + ex) / 8;
  const midY = (sy + 3 * legacyC1y + 3 * legacyC2y + ey) / 8;

  const start: Point = { x: cleanZero(finiteOr(sx, fcx)), y: cleanZero(finiteOr(sy, fcy)) };
  const end: Point = { x: cleanZero(finiteOr(ex, tcx)), y: cleanZero(finiteOr(ey, tcy)) };
  const mid: Point = { x: cleanZero(finiteOr(midX, 0)), y: cleanZero(finiteOr(midY, 0)) };
  const arrowPoints = arrowHeadPolygon(tip, endAngle, arrowLength, arrowHalfWidth);
  const hitPath = `${path} L ${roundCoord(tip.x)} ${roundCoord(tip.y)}`;
  return { path, hitPath, start, end, mid, endAngle, label: { x: mid.x, y: mid.y }, arrowPoints };
}

/* ── 当前页的视觉引用（自动布局与 PNG 共用） ───────────────── */

interface SheetReferenceGroup {
  from: ElementRef;
  to: ElementRef;
  field: string;
  kind: ReferenceKind;
  direction: ReferenceDirection;
  label: string;
  count: number;
}

/**
 * 一个 enum 标量值真正引用的元素名称（按选择顺序去重）。
 * - inline 选项是字段自己的数据，不是元素引用；即使 enumType 里留有值也不引用。
 * - 多选按 `string[]` 逐项展开；单选为单个名称。
 */
function enumReferenceNames(spec: EnumSpec, raw: unknown): string[] {
  if (spec.source !== 'reference' || !spec.enumType) return [];
  const values = spec.multiple ? raw : typeof raw === 'string' ? [raw] : [];
  if (!Array.isArray(values)) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    names.push(item);
  }
  return names;
}

interface SheetFieldReference {
  targetType: string;
  targetName: string;
  kind: ReferenceKind;
  direction: ReferenceDirection;
  label: string;
}

/** 单个语言上下文里的选择字段引用（规则与 document.collectPlainFieldEdges 对齐）。 */
function collectPlainFieldReferences(field: FieldDef, raw: unknown): SheetFieldReference[] {
  const refs: SheetFieldReference[] = [];
  if (field.type === 'enum') {
    for (const targetName of enumReferenceNames(field, raw)) {
      refs.push({ targetType: field.enumType, targetName, kind: 'enum', direction: field.direction, label: '' });
    }
    return refs;
  }
  if (field.type === 'array') {
    if (field.element.type !== 'enum' || !Array.isArray(raw)) return refs;
    const seenTargets = new Set<string>();
    for (const item of raw) {
      for (const targetName of enumReferenceNames(field.element, item)) {
        if (seenTargets.has(targetName)) continue;
        seenTargets.add(targetName);
        refs.push({
          targetType: field.element.enumType,
          targetName,
          kind: 'array-element',
          direction: field.element.direction,
          label: '',
        });
      }
    }
    return refs;
  }
  if (field.type === 'dict') {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refs;
    const entries = Object.entries(raw as Record<string, ScalarValue>);
    if (field.key.kind === 'enum' && field.key.source === 'reference' && field.key.enumType) {
      for (const [key, value] of entries) {
        if (!key) continue;
        const label =
          typeof value === 'number' && Number.isFinite(value) ? `×${formatLabelNumber(value)}` : '';
        refs.push({
          targetType: field.key.enumType,
          targetName: key,
          kind: 'dict-key',
          direction: field.key.direction,
          label,
        });
      }
    }
    for (const [key, value] of entries) {
      const spec = dictValueSpec(field, key);
      if (spec.type !== 'enum') continue;
      for (const targetName of enumReferenceNames(spec, value)) {
        refs.push({
          targetType: spec.enumType,
          targetName,
          kind: 'dict-value',
          direction: spec.direction,
          label: '',
        });
      }
    }
  }
  return refs;
}

/**
 * 字段值的语言上下文。非多语言字段原样返回；多语言字段按启用语言逐个取值，
 * 后续引用聚合只在语言之间去重（同一语言里的多条真实引用仍分别计数）。
 */
function fieldValueContexts(field: FieldDef, raw: unknown, doc: LoomDoc): unknown[] {
  if (!isLocalizedField(field) || !isLocalizedFieldValue(field, raw, doc)) return [raw];
  return fieldLanguageCodes(doc).map((language) => localizedValueFor(field, raw, doc, language));
}

/**
 * 收集当前页可见卡片之间的视觉引用，并按「视觉有序对」聚合。
 * count > 1 表示同一对卡片有多条引用（画布上不画箭头，记为歧义）。
 */
function sheetReferenceGroups(doc: LoomDoc, sheet: SheetMeta): SheetReferenceGroup[] {
  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);

  const visibleNames = new Map<string, Set<string>>();
  for (const type of doc.types) {
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    const set = new Set<string>();
    const names = sheet.visible[type.name];
    if (Array.isArray(names)) {
      for (const name of names) {
        if (hasOwn(type.elements, name)) set.add(name);
      }
    }
    visibleNames.set(type.name, set);
  }

  const groups = new Map<string, SheetReferenceGroup>();
  const addRef = (
    holder: ElementRef,
    targetType: string,
    targetName: string,
    field: string,
    kind: ReferenceKind,
    direction: ReferenceDirection,
    label: string,
  ): void => {
    if (!targetName) return;
    const targetEnum = typeByName.get(targetType);
    if (
      !targetEnum ||
      !isTypeVisibleOnSheet(sheet, targetType) ||
      !hasOwn(targetEnum.elements, targetName)
    ) {
      return;
    }
    if (!visibleNames.get(holder.type)?.has(holder.name)) return;
    if (!visibleNames.get(targetType)?.has(targetName)) return;
    if (holder.type === targetType && holder.name === targetName) return;
    const target: ElementRef = { type: targetType, name: targetName };
    const from = direction === 'out' ? holder : target;
    const to = direction === 'out' ? target : holder;
    const key = `${elementRefKey(from)}>${elementRefKey(to)}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      return;
    }
    groups.set(key, { from, to, field, kind, direction, label, count: 1 });
  };

  for (const type of doc.types) {
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    const visible = visibleNames.get(type.name);
    if (!visible) continue;
    for (const holderName of Object.keys(type.elements)) {
      if (!visible.has(holderName)) continue;
      const holder: ElementRef = { type: type.name, name: holderName };
      const element = type.elements[holderName];
      for (const field of type.fields) {
        if (!hasOwn(element.values, field.name)) continue;
        const raw = element.values[field.name];
        const seenInEarlierContexts = new Set<string>();
        for (const contextRaw of fieldValueContexts(field, raw, doc)) {
          const signaturesThisContext = new Set<string>();
          for (const ref of collectPlainFieldReferences(field, contextRaw)) {
            const signature = `${ref.kind}\u0000${ref.targetType}\u0000${ref.targetName}`;
            if (seenInEarlierContexts.has(signature)) continue;
            signaturesThisContext.add(signature);
            addRef(holder, ref.targetType, ref.targetName, field.name, ref.kind, ref.direction, ref.label);
          }
          for (const signature of signaturesThisContext) seenInEarlierContexts.add(signature);
        }
      }
    }
  }
  return [...groups.values()];
}

/**
 * 当前页可见卡片之间、不歧义的视觉引用箭头（视觉方向已按 direction 换算）。
 * 注意：箭头只保证两端在页面上可见；调用方可再用 elementRect 判断位置是否存在。
 */
export function sheetArrows(doc: LoomDoc, sheet: SheetMeta): ReferenceArrow[] {
  const arrows: ReferenceArrow[] = [];
  for (const group of sheetReferenceGroups(doc, sheet)) {
    if (group.count !== 1) continue;
    arrows.push({
      id: `${elementRefKey(group.from)}>${elementRefKey(group.to)}`,
      from: group.from,
      to: group.to,
      field: group.field,
      kind: group.kind,
      direction: group.direction,
      label: group.label,
    });
  }
  return arrows;
}

export interface ReferenceArrowEndpoints {
  from: ElementRef;
  to: ElementRef;
}

/**
 * 文档里**所有逻辑引用**对应的视觉箭头 id → 两端元素（忽略当前页显隐 / 歧义）。
 *
 * 用于锚点生命周期：隐藏卡片 / 页面时引用仍逻辑存在，锚点必须保留；
 * 只有引用值被清除 / 字段配置改动 / 元素或类型删除等令引用真正消失时，
 * 该 id 才从集合中消失，随后 reconcile / serialize 剪掉陈旧锚点。
 * 与 sheetArrows 复用同一套私有引用收集规则（多语言、inline 排除、数组 / 字典展开）。
 */
export function docReferenceArrowEndpoints(doc: LoomDoc): Map<string, ReferenceArrowEndpoints> {
  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);
  const endpoints = new Map<string, ReferenceArrowEndpoints>();
  for (const type of doc.types) {
    for (const [holderName, element] of Object.entries(type.elements)) {
      if (!element || !element.values) continue;
      const holder: ElementRef = { type: type.name, name: holderName };
      for (const field of type.fields) {
        if (!hasOwn(element.values, field.name)) continue;
        const raw = element.values[field.name];
        for (const contextRaw of fieldValueContexts(field, raw, doc)) {
          for (const ref of collectPlainFieldReferences(field, contextRaw)) {
            if (!ref.targetName) continue;
            const targetType = typeByName.get(ref.targetType);
            if (!targetType || !hasOwn(targetType.elements, ref.targetName)) continue;
            if (holder.type === ref.targetType && holder.name === ref.targetName) continue;
            const target: ElementRef = { type: ref.targetType, name: ref.targetName };
            const from = ref.direction === 'out' ? holder : target;
            const to = ref.direction === 'out' ? target : holder;
            const id = `${elementRefKey(from)}>${elementRefKey(to)}`;
            if (!endpoints.has(id)) endpoints.set(id, { from, to });
          }
        }
      }
    }
  }
  return endpoints;
}

/** 文档里所有逻辑引用可能产生的箭头 id 集合（用于锚点剪枝）。 */
export function docReferenceArrowIds(doc: LoomDoc): Set<string> {
  return new Set(docReferenceArrowEndpoints(doc).keys());
}

export interface HiddenReferenceLink {
  /** 可见的另一端卡片：带圈箭头挂在这张卡片外侧。 */
  visible: ElementRef;
  /** 引用关系中真正被隐藏（元素级隐藏）的另一端卡片。 */
  hidden: ElementRef;
  /**
   * 正式连线的箭头是否从可见卡片指向隐藏卡片：
   * - true：箭头朝外指向隐藏卡片一侧（可见卡是箭头的视觉起点）；
   * - false：箭头指回可见卡片一侧（可见卡是箭头的视觉终点）。
   */
  arrowOutward: boolean;
}

/**
 * 收集当前页所有「引用关系只有一端可见、另一端元素被隐藏」的关系，供带圈箭头提示使用。
 *
 * 一条引用关系（持有字段的卡片 → 被引用元素）两边是对称的：
 * - 可见卡片引用了被隐藏的卡片（例如物品被隐藏、配方仍可见）→ 提示挂在可见的引用者上；
 * - 卡片自身被隐藏、但它引用的卡片仍可见（例如配方被隐藏、物品/建筑/科技仍可见）→
 *   提示挂在可见的被引用者上，点击可恢复被隐藏的引用者。
 * 这样所有带引用的卡片在元素级隐藏后，都保留可点击的带圈入口。
 *
 * - 整类卡片通过类型级显隐隐藏时，两侧都不产生入口，也不能通过数字恢复该类型；
 * - 两端都可见（正常连线）或两端都被元素级隐藏时不产生入口；
 * - 目标不存在、自引用、内联选项与非选择字段不计入；
 * - 多语言字段沿用与可见箭头相同的去重规则（同一语言内的真实引用都算）。
 */
export function sheetHiddenReferenceLinks(doc: LoomDoc, sheet: SheetMeta): HiddenReferenceLink[] {
  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);

  const visibleNames = new Map<string, Set<string>>();
  for (const type of doc.types) {
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    const set = new Set<string>();
    const names = sheet.visible[type.name];
    if (Array.isArray(names)) {
      for (const name of names) {
        if (hasOwn(type.elements, name)) set.add(name);
      }
    }
    visibleNames.set(type.name, set);
  }
  const links = new Map<string, HiddenReferenceLink>();
  for (const type of doc.types) {
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    const visible = visibleNames.get(type.name);
    if (!visible) continue;
    // 同时遍历当前类型下可见与被元素级隐藏的元素：被隐藏的引用者也可能是关系的可见另一端。
    for (const holderName of Object.keys(type.elements)) {
      const holder: ElementRef = { type: type.name, name: holderName };
      const element = type.elements[holderName];
      if (!element) continue;
      const holderVisible = visible.has(holderName);
      for (const field of type.fields) {
        if (!hasOwn(element.values, field.name)) continue;
        const raw = element.values[field.name];
        const seenInEarlierContexts = new Set<string>();
        for (const contextRaw of fieldValueContexts(field, raw, doc)) {
          const signaturesThisContext = new Set<string>();
          for (const ref of collectPlainFieldReferences(field, contextRaw)) {
            const signature = `${ref.kind}\u0000${ref.targetType}\u0000${ref.targetName}`;
            if (seenInEarlierContexts.has(signature)) continue;
            signaturesThisContext.add(signature);
            if (!ref.targetName) continue;
            const targetType = typeByName.get(ref.targetType);
            if (!targetType || !hasOwn(targetType.elements, ref.targetName)) continue;
            if (holder.type === ref.targetType && holder.name === ref.targetName) continue;
            // 类型级隐藏不算「元素被隐藏」：整个枚举类型不参与带圈入口，也不允许借此恢复。
            if (!isTypeVisibleOnSheet(sheet, ref.targetType)) continue;
            const targetVisible = Boolean(visibleNames.get(ref.targetType)?.has(ref.targetName));
            // 两端都可见是正常引用连线；两端都被元素级隐藏则没有可见端点可挂提示。
            if (holderVisible === targetVisible) continue;
            const target: ElementRef = { type: ref.targetType, name: ref.targetName };
            const visibleEnd = holderVisible ? holder : target;
            const hiddenEnd = holderVisible ? target : holder;
            // 可见端是正式箭头的起点时向外指（out）；可见端是隐藏的引用者时则按目标端
            // 在正式箭头中的角色判断：in 表示 目标→持有者，可见的目标是起点，向外指。
            const arrowOutward = holderVisible ? ref.direction === 'out' : ref.direction === 'in';
            const key = `${elementRefKey(visibleEnd)}>${elementRefKey(hiddenEnd)}|${
              arrowOutward ? 'outward' : 'inward'
            }`;
            if (!links.has(key)) {
              links.set(key, { visible: visibleEnd, hidden: hiddenEnd, arrowOutward });
            }
          }
          for (const signature of signaturesThisContext) seenInEarlierContexts.add(signature);
        }
      }
    }
  }
  return [...links.values()];
}

/* ── 自动布局 ─────────────────────────────────────────────── */

const LAYOUT_COL_GAP = 120;
const LAYOUT_ROW_GAP = 36;

function stronglyConnectedComponents(
  adj: number[][],
  reverseAdj: number[][],
): { compOf: number[]; components: number[][] } {
  const n = adj.length;
  const visited = new Uint8Array(n);
  const order: number[] = [];

  for (let start = 0; start < n; start += 1) {
    if (visited[start]) continue;
    visited[start] = 1;
    const stack: Array<[number, number]> = [[start, 0]];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const node = top[0];
      const edgeIndex = top[1];
      if (edgeIndex < adj[node].length) {
        top[1] += 1;
        const next = adj[node][edgeIndex];
        if (!visited[next]) {
          visited[next] = 1;
          stack.push([next, 0]);
        }
      } else {
        order.push(node);
        stack.pop();
      }
    }
  }

  const compOf = new Array<number>(n).fill(-1);
  const components: number[][] = [];
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const start = order[index];
    if (compOf[start] !== -1) continue;
    const cid = components.length;
    const members: number[] = [];
    const stack = [start];
    compOf[start] = cid;
    while (stack.length > 0) {
      const node = stack.pop() as number;
      members.push(node);
      for (const next of reverseAdj[node]) {
        if (compOf[next] !== -1) continue;
        compOf[next] = cid;
        stack.push(next);
      }
    }
    components.push(members);
  }
  return { compOf, components };
}

/**
 * 只排当前页可见卡片（类型在本页显示且元素可见），按视觉引用箭头方向分层；有环用 SCC 缩点。
 *
 * - 返回 positions（不修改 sheet）。
 * - 所有可见卡片都会得到位置，互不重叠、无 NaN。
 * - 表格不参与自动布局。
 */
export function autoLayoutSheet(
  doc: LoomDoc,
  sheet: SheetMeta,
): Record<string, Record<string, Point>> {
  const result: Record<string, Record<string, Point>> = {};
  const refs = visibleElementRefs(doc, sheet);
  const n = refs.length;
  if (n === 0) return result;

  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);

  const sizes = refs.map((ref) => {
    const type = typeByName.get(ref.type);
    return type ? cardSize(type) : { w: CARD_W, h: CARD_HEAD_H };
  });
  const initial = refs.map((ref): Point | null => {
    const byName = sheet.positions[ref.type];
    if (!byName || !hasOwn(byName, ref.name)) return null;
    const point = byName[ref.name];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    return { x: point.x, y: point.y };
  });
  const indexByKey = new Map<string, number>();
  refs.forEach((ref, index) => indexByKey.set(elementRefKey(ref), index));

  const place = (index: number, x: number, y: number): void => {
    const ref = refs[index];
    let bucket = result[ref.type];
    if (!bucket) {
      bucket = {};
      result[ref.type] = bucket;
    }
    bucket[ref.name] = {
      x: cleanZero(Math.round(finiteOr(x, 0))),
      y: cleanZero(Math.round(finiteOr(y, 0))),
    };
  };

  // 收集视觉引用有向边（同一对只保留一条；歧义只影响画不画箭头，不影响布局约束）。
  const adjacencySets = Array.from({ length: n }, () => new Set<number>());
  for (const group of sheetReferenceGroups(doc, sheet)) {
    const a = indexByKey.get(elementRefKey(group.from));
    const b = indexByKey.get(elementRefKey(group.to));
    if (a === undefined || b === undefined || a === b) continue;
    adjacencySets[a].add(b);
  }
  let edgeCount = 0;
  for (const set of adjacencySets) edgeCount += set.size;

  // 完全没有引用时排成紧凑网格。
  if (edgeCount === 0) {
    const columns = Math.max(1, Math.ceil(Math.sqrt(n)));
    const rows = Math.ceil(n / columns);
    let cursorY = 0;
    for (let row = 0; row < rows; row += 1) {
      const rowIndices: number[] = [];
      for (let col = 0; col < columns; col += 1) {
        const index = row * columns + col;
        if (index < n) rowIndices.push(index);
      }
      let rowHeight = 0;
      for (const index of rowIndices) rowHeight = Math.max(rowHeight, sizes[index].h);
      rowIndices.forEach((index, col) => {
        place(index, col * (CARD_W + LAYOUT_COL_GAP), cursorY);
      });
      cursorY += rowHeight + LAYOUT_ROW_GAP;
    }
    return result;
  }

  const adj: number[][] = Array.from({ length: n }, () => []);
  const reverseAdj: number[][] = Array.from({ length: n }, () => []);
  const edges: Array<[number, number]> = [];
  for (let a = 0; a < n; a += 1) {
    const targets = [...adjacencySets[a]].sort((left, right) => left - right);
    for (const b of targets) {
      edges.push([a, b]);
      adj[a].push(b);
      reverseAdj[b].push(a);
    }
  }
  for (let i = 0; i < n; i += 1) reverseAdj[i].sort((left, right) => left - right);

  const { compOf, components } = stronglyConnectedComponents(adj, reverseAdj);
  const compCount = components.length;
  const compAdj: Array<Set<number>> = Array.from({ length: compCount }, () => new Set<number>());
  const compPred: Array<Set<number>> = Array.from({ length: compCount }, () => new Set<number>());
  for (const [a, b] of edges) {
    const ca = compOf[a];
    const cb = compOf[b];
    if (ca === cb) continue;
    compAdj[ca].add(cb);
    compPred[cb].add(ca);
  }

  // 缩点后的 DAG 拓扑序。
  const indegree = components.map((_, cid) => compPred[cid].size);
  const queue: number[] = [];
  for (let cid = 0; cid < compCount; cid += 1) {
    if (indegree[cid] === 0) queue.push(cid);
  }
  const topo: number[] = [];
  for (let qi = 0; qi < queue.length; qi += 1) {
    const cid = queue[qi];
    topo.push(cid);
    for (const next of [...compAdj[cid]].sort((left, right) => left - right)) {
      indegree[next] -= 1;
      if (indegree[next] === 0) queue.push(next);
    }
  }
  if (topo.length < compCount) {
    for (let cid = 0; cid < compCount; cid += 1) {
      if (!topo.includes(cid)) topo.push(cid);
    }
  }

  const compareByInitial = (a: number, b: number): number => {
    const pa = initial[a];
    const pb = initial[b];
    const ya = pa ? pa.y : 0;
    const yb = pb ? pb.y : 0;
    if (ya !== yb) return ya - yb;
    const xa = pa ? pa.x : 0;
    const xb = pb ? pb.x : 0;
    if (xa !== xb) return xa - xb;
    return a - b;
  };

  // 分层：普通 DAG 取最长路径层；一个 SCC 内成员依次占相邻列（避免整环挤成一列）。
  const level = new Array<number>(n).fill(0);
  const compMaxLevel = new Array<number>(compCount).fill(-1);
  for (const cid of topo) {
    let startLevel = 0;
    for (const pred of compPred[cid]) {
      startLevel = Math.max(startLevel, compMaxLevel[pred] + 1);
    }
    const members = [...components[cid]].sort(compareByInitial);
    members.forEach((node, offset) => {
      level[node] = startLevel + offset;
    });
    compMaxLevel[cid] = startLevel + Math.max(0, members.length - 1);
  }
  const maxLevel = Math.max(0, ...level);
  const layers: number[][] = Array.from({ length: maxLevel + 1 }, () => []);
  for (let node = 0; node < n; node += 1) layers[level[node]].push(node);
  for (const layer of layers) layer.sort(compareByInitial);

  const orderIndex = new Array<number>(n).fill(0);
  const refreshIndices = (layer: number[]): void => {
    layer.forEach((node, index) => {
      orderIndex[node] = index;
    });
  };
  layers.forEach(refreshIndices);

  const nearNeighbors: number[][] = Array.from({ length: n }, () => []);
  const allNeighbors: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of edges) {
    allNeighbors[a].push(b);
    allNeighbors[b].push(a);
    if (Math.abs(level[a] - level[b]) === 1) {
      nearNeighbors[a].push(b);
      nearNeighbors[b].push(a);
    }
  }

  // 重心法：相邻两列做多轮排序，减少连线交叉。
  const reorderLayer = (layerIndex: number, referenceLayer: number): void => {
    const layer = layers[layerIndex];
    const scored = layer.map((node, current) => {
      const neighbors = nearNeighbors[node].filter((other) => level[other] === referenceLayer);
      const score = neighbors.length
        ? neighbors.reduce((sum, other) => sum + orderIndex[other], 0) / neighbors.length
        : current;
      return { node, score, current };
    });
    scored.sort((a, b) => a.score - b.score || a.current - b.current || a.node - b.node);
    layers[layerIndex] = scored.map((entry) => entry.node);
    refreshIndices(layers[layerIndex]);
  };
  for (let pass = 0; pass < 6; pass += 1) {
    if (pass % 2 === 0) {
      for (let l = 1; l <= maxLevel; l += 1) reorderLayer(l, l - 1);
    } else {
      for (let l = maxLevel - 1; l >= 0; l -= 1) reorderLayer(l, l + 1);
    }
  }

  // 纵向：让每张卡片靠近相邻列的中线，再在列内按 36px 间距排开。
  const centerY = new Array<number>(n).fill(0);
  for (let node = 0; node < n; node += 1) {
    const point = initial[node];
    centerY[node] = point ? point.y + sizes[node].h / 2 : sizes[node].h / 2;
  }

  const packLayer = (layerIndex: number, desiredCenters: number[]): void => {
    const layer = layers[layerIndex];
    const order = layer.map((node, current) => ({
      node,
      desired: finiteOr(desiredCenters[current], centerY[node]),
      current,
    }));
    order.sort((a, b) => a.desired - b.desired || a.current - b.current || a.node - b.node);
    const ys: number[] = [];
    let bottom = -Infinity;
    for (const entry of order) {
      const height = sizes[entry.node].h;
      let y = entry.desired - height / 2;
      if (Number.isFinite(bottom)) y = Math.max(y, bottom + LAYOUT_ROW_GAP);
      ys.push(y);
      bottom = y + height;
    }
    const meanDesired =
      order.reduce((sum, entry) => sum + entry.desired, 0) / Math.max(1, order.length);
    const meanCenter =
      order.reduce((sum, entry, index) => sum + ys[index] + sizes[entry.node].h / 2, 0) /
      Math.max(1, order.length);
    const shift = finiteOr(meanDesired - meanCenter, 0);
    order.forEach((entry, index) => {
      centerY[entry.node] = ys[index] + sizes[entry.node].h / 2 + shift;
    });
    layers[layerIndex] = order.map((entry) => entry.node);
    refreshIndices(layers[layerIndex]);
  };

  for (let pass = 0; pass < 6; pass += 1) {
    const layerOrder: number[] = [];
    if (pass % 2 === 0) {
      for (let l = 0; l <= maxLevel; l += 1) layerOrder.push(l);
    } else {
      for (let l = maxLevel; l >= 0; l -= 1) layerOrder.push(l);
    }
    for (const layerIndex of layerOrder) {
      const desired = layers[layerIndex].map((node) => {
        const neighbors = allNeighbors[node].filter((other) => level[other] !== level[node]);
        if (neighbors.length === 0) return centerY[node];
        return neighbors.reduce((sum, other) => sum + centerY[other], 0) / neighbors.length;
      });
      packLayer(layerIndex, desired);
    }
  }

  // 最终落位：整数坐标 + 严格行间距 + 整体平移到 y >= 0。
  const ys = new Array<number>(n).fill(0);
  for (let l = 0; l <= maxLevel; l += 1) {
    const ordered = layers[l]
      .map((node) => ({ node, y: centerY[node] - sizes[node].h / 2 }))
      .sort((a, b) => finiteOr(a.y, 0) - finiteOr(b.y, 0) || a.node - b.node);
    let bottom = -Infinity;
    for (const entry of ordered) {
      let y = Math.round(finiteOr(entry.y, 0));
      if (Number.isFinite(bottom)) y = Math.max(y, bottom + LAYOUT_ROW_GAP);
      ys[entry.node] = y;
      bottom = y + sizes[entry.node].h;
    }
  }
  let minY = Infinity;
  for (let node = 0; node < n; node += 1) minY = Math.min(minY, ys[node]);
  if (!Number.isFinite(minY)) minY = 0;
  for (let node = 0; node < n; node += 1) {
    place(node, level[node] * (CARD_W + LAYOUT_COL_GAP), ys[node] - minY);
  }
  return result;
}
