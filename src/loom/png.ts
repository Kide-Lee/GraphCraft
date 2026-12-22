/**
 * 当前工作表 PNG 导出：2× 离屏 Canvas 绘制可见卡片、引用箭头与表格。
 *
 * 只依赖 types.ts、geometry.ts 和浏览器 Canvas API，不引入图片或第三方库。
 * 注意：这是浏览器环境函数（Electron 渲染进程）；Node 环境没有 DOM，无法直接运行。
 */

import type {
  EnumType,
  FieldDef,
  FieldValue,
  LoomDoc,
  Point,
  Rect,
  ScalarSpec,
  ScalarValue,
  SheetMeta,
  TableState,
} from './types';
import { elementRefKey } from './types';
import { FONT_SIZES, type FontRole } from './typography';
import {
  CARD_HEAD_H,
  CARD_ROW_H,
  TABLE_HEAD_H,
  cardSize,
  computeArrowGeometry,
  effectiveCardFields,
  elementRect,
  sheetArrows,
  sheetBounds,
  tableColumnLefts,
  tableColumnWidths,
  tableFirstColWidth,
  tableRect,
  tableRowHeights,
  visibleTableColumns,
  visibleTableRows,
  type ArrowGeometry,
} from './geometry';

const FONT_STACK =
  '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Segoe UI", sans-serif';

const CANVAS_MAX_EDGE = 8192;
const EXPORT_PADDING = 56;
const BIDIRECTIONAL_OFFSET = 14;

/**
 * 与 schema.typeColor 相同的色板与哈希规则（本地复制，避免 png 依赖尚未完成的 schema.ts）。
 * 内置类型用固定色；自定义类型按名称哈希落到调色板，保证导出图与画布卡片一致。
 */
const TYPE_ACCENTS = [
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
const BUILTIN_TYPE_ACCENTS: Record<string, string> = {
  物品: '#7dd3fc',
  配方: '#ffb454',
  建筑: '#c8f36b',
  物品类型: '#b49bff',
  配方类型: '#ff8a7a',
  建筑类型: '#6fe3c1',
};

interface PngPalette {
  bg: string;
  glowA: string;
  glowAFade: string;
  glowB: string;
  glowBFade: string;
  cardBase: string;
  cardTop: string;
  cardBottom: string;
  cardShadow: string;
  cardBorder: string;
  headerTitle: string;
  headerType: string;
  fieldLabel: string;
  fieldValue: string;
  rowSeparator: string;
  tableBase: string;
  tableHead: string;
  tableFirstCol: string;
  tableAltRow: string;
  tableBorder: string;
  tableGrid: string;
  tableHeadText: string;
  tableRowText: string;
  tableCellText: string;
  arrow: string;
  labelBg: string;
  labelBorder: string;
  labelText: string;
}

const DARK_PALETTE: PngPalette = {
  bg: '#0b0d12',
  glowA: 'rgba(200,243,107,.065)',
  glowAFade: 'rgba(200,243,107,0)',
  glowB: 'rgba(110,160,255,.055)',
  glowBFade: 'rgba(110,160,255,0)',
  cardBase: '#151a23',
  cardTop: '#1d232e',
  cardBottom: '#131821',
  cardShadow: 'rgba(0,0,0,.48)',
  cardBorder: 'rgba(255,255,255,.12)',
  headerTitle: '#f4f6fb',
  headerType: 'rgba(255,255,255,.52)',
  fieldLabel: 'rgba(255,255,255,.4)',
  fieldValue: '#e8edf5',
  rowSeparator: 'rgba(255,255,255,.075)',
  tableBase: '#141a23',
  tableHead: '#1d242f',
  tableFirstCol: '#171e28',
  tableAltRow: 'rgba(255,255,255,.022)',
  tableBorder: 'rgba(255,255,255,.13)',
  tableGrid: 'rgba(255,255,255,.075)',
  tableHeadText: 'rgba(255,255,255,.62)',
  tableRowText: '#e9eef6',
  tableCellText: 'rgba(255,255,255,.72)',
  arrow: 'rgba(186,201,219,.72)',
  labelBg: 'rgba(13,18,26,.94)',
  labelBorder: 'rgba(255,255,255,.17)',
  labelText: '#e7edf5',
};

const LIGHT_PALETTE: PngPalette = {
  bg: '#f3f1eb',
  glowA: 'rgba(171,208,86,.18)',
  glowAFade: 'rgba(171,208,86,0)',
  glowB: 'rgba(94,148,255,.12)',
  glowBFade: 'rgba(94,148,255,0)',
  cardBase: '#f8f5ef',
  cardTop: '#fffefb',
  cardBottom: '#f5f1e9',
  cardShadow: 'rgba(42,51,68,.16)',
  cardBorder: 'rgba(24,35,52,.14)',
  headerTitle: '#17212d',
  headerType: '#7a8796',
  fieldLabel: '#7b8796',
  fieldValue: '#2a3644',
  rowSeparator: 'rgba(24,35,52,.075)',
  tableBase: '#fffdf9',
  tableHead: '#ece8de',
  tableFirstCol: '#f8f4ec',
  tableAltRow: 'rgba(24,35,52,.022)',
  tableBorder: 'rgba(24,35,52,.16)',
  tableGrid: 'rgba(24,35,52,.1)',
  tableHeadText: '#5b6879',
  tableRowText: '#1f2b39',
  tableCellText: '#3e4b5b',
  arrow: 'rgba(65,86,111,.66)',
  labelBg: 'rgba(255,253,248,.96)',
  labelBorder: 'rgba(24,35,52,.2)',
  labelText: '#25303f',
};

/* ── 颜色 / 文本小工具 ────────────────────────────────────── */

function hashString(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function typeAccent(typeName: string): string {
  const builtin = BUILTIN_TYPE_ACCENTS[typeName];
  if (builtin) return builtin;
  return TYPE_ACCENTS[hashString(typeName) % TYPE_ACCENTS.length];
}

function parseHexColor(value: string): { r: number; g: number; b: number } | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const parsed = parseInt(match[1], 16);
  return { r: (parsed >> 16) & 255, g: (parsed >> 8) & 255, b: parsed & 255 };
}

function mixHex(from: string, to: string, amountOfTo: number): string {
  const a = parseHexColor(from);
  const b = parseHexColor(to);
  if (!a || !b) return from;
  const t = Math.max(0, Math.min(1, amountOfTo));
  const channel = (left: number, right: number): string =>
    Math.round(left + (right - left) * t)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`;
}

function accentBar(accent: string, theme: 'light' | 'dark'): string {
  return theme === 'light' ? mixHex(accent, '#263241', 0.24) : accent;
}

/** 导出字号只接受语义角色，实际 px 取自全局四字号常量（typography.ts）。 */
function font(weight: number, role: FontRole): string {
  return `${weight} ${FONT_SIZES[role]}px ${FONT_STACK}`;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (!text) return '';
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const characters = Array.from(text);
  if (ctx.measureText('…').width > maxWidth) return '';
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = `${characters.slice(0, middle).join('')}…`;
    if (ctx.measureText(candidate).width <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return `${characters.slice(0, low).join('')}…`;
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fontSpec: string,
  color: string,
  align: CanvasTextAlign = 'left',
  maxWidth?: number,
): void {
  ctx.font = fontSpec;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const finalText = maxWidth === undefined ? text : fitText(ctx, text, maxWidth);
  if (finalText) ctx.fillText(finalText, x, y);
}

/* ── 字段值摘要（本地安全格式化，不依赖 schema.ts） ─────────── */

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function formatScalar(spec: ScalarSpec, raw: unknown): string {
  switch (spec.type) {
    case 'integer':
      return typeof raw === 'number' && Number.isFinite(raw) ? String(Math.round(raw)) : '—';
    case 'decimal':
      return typeof raw === 'number' && Number.isFinite(raw) ? formatNumber(raw) : '—';
    case 'string':
      return typeof raw === 'string' && raw.length > 0 ? raw : '—';
    case 'boolean':
      return typeof raw === 'boolean' ? (raw ? '是' : '否') : '—';
    case 'enum': {
      // 单选是元素名 / 选项名，多选是名称数组（可能出现在数组元素、字典值里）。
      // PNG 只负责摘要展示，不解析引用目标或校验 inline 选项，按选择顺序用顿号连接。
      const names = (Array.isArray(raw) ? raw : [raw]).filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      );
      return names.length > 0 ? names.join('、') : '未选择';
    }
    case 'file': {
      if (typeof raw !== 'string' || !raw) return '—';
      const normalized = raw.replace(/\\/g, '/');
      const parts = normalized.split('/');
      return parts[parts.length - 1] || normalized;
    }
    case 'color':
      return typeof raw === 'string' && raw.length > 0 ? raw : '—';
    case 'vector3': {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return '—';
      const vector = raw as Record<string, unknown>;
      const axis = (value: unknown): string => (typeof value === 'number' ? formatNumber(value) : '—');
      return `(${axis(vector.x)}, ${axis(vector.y)}, ${axis(vector.z)})`;
    }
    default:
      return '—';
  }
}

/**
 * 本地解析多语言值（不依赖 schema.ts）：显示语言 → 项目第一个语言 → 任意已有语言。
 * 非多语言字段原样返回；对坏数据保持防御。
 */
function displayValue(
  field: FieldDef,
  value: FieldValue | undefined,
  language: string | undefined,
  fallbackLanguages: string[] | undefined,
): FieldValue | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const localized = field.type === 'string' || field.localized === true;
  if (!localized) return value;
  const record = value as Record<string, unknown>;
  // 未经 reconcileDoc 规范化的旧纯向量 { x, y, z } 本身是字段值，不是「语言代码 → 值」映射。
  if (field.type === 'vector3' && (hasOwn(record, 'x') || hasOwn(record, 'y') || hasOwn(record, 'z'))) {
    return value;
  }
  const candidates = [
    language,
    ...(Array.isArray(fallbackLanguages) ? fallbackLanguages : []),
    ...Object.keys(record),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    if (!hasOwn(record, candidate)) continue;
    return record[candidate] as FieldValue;
  }
  return undefined;
}

function formatFieldValue(
  field: FieldDef,
  value: FieldValue | undefined,
  language?: string,
  fallbackLanguages?: string[],
): string {
  value = displayValue(field, value, language, fallbackLanguages);
  if (value === undefined || value === null) return '—';
  if (field.type === 'array') {
    if (!Array.isArray(value) || value.length === 0) return '—';
    const shown = value.slice(0, 3).map((item) => formatScalar(field.element, item));
    return `${shown.join('、')}${value.length > 3 ? '…' : ''}`;
  }
  if (field.type === 'dict') {
    if (typeof value !== 'object' || Array.isArray(value) || value === null) return '—';
    const entries = Object.entries(value as Record<string, ScalarValue>);
    if (entries.length === 0) return '—';
    const shown = entries.slice(0, 3).map(([key, entryValue]) => {
      const spec = hasOwn(field.valueByKey, key) ? field.valueByKey[key] : field.value;
      const formatted = formatScalar(spec, entryValue);
      return field.key.kind === 'enum' ? `${key}×${formatted}` : `${key}: ${formatted}`;
    });
    return `${shown.join('、')}${entries.length > 3 ? '…' : ''}`;
  }
  return formatScalar(field as ScalarSpec, value);
}

/* ── 卡片 ─────────────────────────────────────────────────── */

function drawCard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  type: EnumType,
  elementName: string,
  values: Record<string, FieldValue>,
  palette: PngPalette,
  theme: 'light' | 'dark',
  language: string | undefined,
  languages: string[] | undefined,
): void {
  const size = cardSize(type);
  const fields = effectiveCardFields(type);
  const style = type.cardStyle;
  const accent =
    style && typeof style.color === 'string' && /^#?[0-9a-f]{6,8}$/i.test(style.color.trim())
      ? (style.color.trim().startsWith('#') ? style.color.trim() : `#${style.color.trim()}`)
      : typeAccent(type.name);
  const barColor = accentBar(accent, theme);
  const rawRadius = style ? Number(style.radius) : NaN;
  const radius = Number.isFinite(rawRadius) ? Math.max(0, Math.min(64, rawRadius)) : 12;

  ctx.save();
  ctx.shadowColor = palette.cardShadow;
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRectPath(ctx, x, y, size.w, size.h, radius);
  ctx.fillStyle = palette.cardBase;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, y, size.w, size.h, radius);
  ctx.clip();
  const background = ctx.createLinearGradient(x, y, x, y + size.h);
  background.addColorStop(0, palette.cardTop);
  background.addColorStop(1, palette.cardBottom);
  ctx.fillStyle = background;
  ctx.fillRect(x, y, size.w, size.h);
  ctx.fillStyle = barColor;
  ctx.fillRect(x, y, size.w, 4);

  drawText(ctx, type.name, x + 14, y + 17, font(500, 'hint'), palette.headerType, 'left', size.w - 28);
  drawText(ctx, elementName || '未命名', x + 14, y + 32, font(600, 'body'), palette.headerTitle, 'left', size.w - 28);

  if (fields.length > 0) {
    ctx.beginPath();
    ctx.moveTo(x + 12, y + CARD_HEAD_H + 0.5);
    ctx.lineTo(x + size.w - 12, y + CARD_HEAD_H + 0.5);
    ctx.strokeStyle = palette.rowSeparator;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  fields.forEach((field, index) => {
    const rowTop = y + CARD_HEAD_H + index * CARD_ROW_H;
    if (index > 0) {
      ctx.beginPath();
      ctx.moveTo(x + 12, rowTop + 0.5);
      ctx.lineTo(x + size.w - 12, rowTop + 0.5);
      ctx.strokeStyle = palette.rowSeparator;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    const baseline = rowTop + 15;
    drawText(ctx, field.name, x + 14, baseline, font(500, 'hint'), palette.fieldLabel, 'left', 82);
    const valueText = formatFieldValue(field, values[field.name], language, languages);
    drawText(
      ctx,
      valueText,
      x + size.w - 14,
      baseline,
      font(500, 'hint'),
      valueText === '—' ? palette.fieldLabel : palette.fieldValue,
      'right',
      94,
    );
  });
  ctx.restore();

  roundRectPath(ctx, x + 0.5, y + 0.5, size.w - 1, size.h - 1, radius);
  ctx.strokeStyle = palette.cardBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/* ── 表格 ─────────────────────────────────────────────────── */

function drawTable(
  ctx: CanvasRenderingContext2D,
  table: TableState,
  type: EnumType | undefined,
  palette: PngPalette,
  theme: 'light' | 'dark',
  language: string | undefined,
  languages: string[] | undefined,
): void {
  const rect = tableRect(table, type);
  if (rect.w <= 0 || rect.h <= 0) return;
  const columns = visibleTableColumns(table, type);
  const columnWidths = tableColumnWidths(table, type);
  const columnLefts = tableColumnLefts(table, type);
  const firstColWidth = tableFirstColWidth(table);
  const rows = visibleTableRows(table, type);
  const rowHeights = tableRowHeights(table, type);
  const rowTops: number[] = [];
  let contentHeight = 0;
  for (let row = 0; row < rows.length; row += 1) {
    rowTops.push(contentHeight);
    contentHeight += rowHeights[row] ?? 0;
  }
  const drawnRows = rows.length;
  const accent = accentBar(typeAccent(table.enumType), theme);
  const radius = 10;

  ctx.save();
  ctx.shadowColor = palette.cardShadow;
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 5;
  roundRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
  ctx.fillStyle = palette.tableBase;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, rect.x, rect.y, rect.w, rect.h, radius);
  ctx.clip();

  ctx.fillStyle = palette.tableBase;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  // 第一列（元素名）底色
  ctx.fillStyle = palette.tableFirstCol;
  ctx.fillRect(rect.x, rect.y + TABLE_HEAD_H, firstColWidth, rect.h - TABLE_HEAD_H);
  // 表头
  ctx.fillStyle = palette.tableHead;
  ctx.fillRect(rect.x, rect.y, rect.w, TABLE_HEAD_H);
  ctx.fillStyle = accent;
  ctx.fillRect(rect.x, rect.y, rect.w, 3);

  // 行底色条纹
  for (let row = 0; row < drawnRows; row += 1) {
    if (row % 2 === 1) {
      ctx.fillStyle = palette.tableAltRow;
      ctx.fillRect(
        rect.x,
        rect.y + TABLE_HEAD_H + rowTops[row],
        rect.w,
        rowHeights[row] ?? 0,
      );
    }
  }

  // 网格线
  ctx.strokeStyle = palette.tableGrid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rect.x, rect.y + TABLE_HEAD_H + 0.5);
  ctx.lineTo(rect.x + rect.w, rect.y + TABLE_HEAD_H + 0.5);
  for (let column = 0; column < columns.length; column += 1) {
    const lineX = rect.x + columnLefts[column] + 0.5;
    ctx.moveTo(lineX, rect.y + TABLE_HEAD_H);
    ctx.lineTo(lineX, rect.y + rect.h);
  }
  for (let row = 1; row <= drawnRows; row += 1) {
    const lineY = rect.y + TABLE_HEAD_H + (rowTops[row] ?? contentHeight) + 0.5;
    ctx.moveTo(rect.x, lineY);
    ctx.lineTo(rect.x + rect.w, lineY);
  }
  ctx.stroke();

  // 表头文字
  const headBaseline = rect.y + 21;
  drawText(
    ctx,
    type ? type.name : table.enumType || '元素',
    rect.x + 12,
    headBaseline,
    font(600, 'hint'),
    palette.tableHeadText,
    'left',
    Math.max(0, firstColWidth - 24),
  );
  columns.forEach((columnName, index) => {
    const cellX = rect.x + columnLefts[index];
    drawText(
      ctx,
      columnName,
      cellX + 10,
      headBaseline,
      font(600, 'hint'),
      palette.tableHeadText,
      'left',
      Math.max(0, columnWidths[index] - 20),
    );
  });

  // 行数据
  for (let row = 0; row < drawnRows; row += 1) {
    const rowHeight = rowHeights[row] ?? 0;
    const rowTop = rect.y + TABLE_HEAD_H + rowTops[row];
    const baseline = rowTop + Math.min(rowHeight - 11, Math.max(14, rowHeight / 2 + 4));
    const elementName = rows[row];
    drawText(
      ctx,
      elementName,
      rect.x + 12,
      baseline,
      font(500, 'body'),
      palette.tableRowText,
      'left',
      Math.max(0, firstColWidth - 24),
    );
    const element = type && hasOwn(type.elements, elementName) ? type.elements[elementName] : undefined;
    columns.forEach((columnName, index) => {
      const field = type?.fields.find((candidate) => candidate.name === columnName);
      const raw = element ? element.values[columnName] : undefined;
      const text = field ? formatFieldValue(field, raw, language, languages) : '—';
      const numeric = field?.type === 'integer' || field?.type === 'decimal';
      const cellX = rect.x + columnLefts[index];
      const cellWidth = columnWidths[index];
      drawText(
        ctx,
        text,
        numeric ? cellX + cellWidth - 10 : cellX + 10,
        baseline,
        font(500, 'hint'),
        text === '—' ? palette.tableHeadText : palette.tableCellText,
        numeric ? 'right' : 'left',
        Math.max(0, cellWidth - 20),
      );
    });
  }
  ctx.restore();

  roundRectPath(ctx, rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1, radius);
  ctx.strokeStyle = palette.tableBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/* ── 箭头 ─────────────────────────────────────────────────── */

interface RenderArrow {
  geometry: ArrowGeometry;
  label: string;
}

function drawArrow(ctx: CanvasRenderingContext2D, geometry: ArrowGeometry, palette: PngPalette): void {
  ctx.save();
  ctx.strokeStyle = palette.arrow;
  ctx.fillStyle = palette.arrow;
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(geometry.path));

  const angle = Number.isFinite(geometry.endAngle) ? geometry.endAngle : 0;
  const tipX = geometry.end.x;
  const tipY = geometry.end.y;
  const length = 10;
  const half = 4.6;
  const baseX = tipX - Math.cos(angle) * length;
  const baseY = tipY - Math.sin(angle) * length;
  const offsetX = -Math.sin(angle) * half;
  const offsetY = Math.cos(angle) * half;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(baseX + offsetX, baseY + offsetY);
  ctx.lineTo(baseX - offsetX, baseY - offsetY);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawArrowLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  point: Point,
  palette: PngPalette,
): void {
  if (!label) return;
  ctx.save();
  ctx.font = font(500, 'hint');
  const textWidth = ctx.measureText(label).width;
  const width = textWidth + 16;
  const height = 20;
  const x = point.x - width / 2;
  const y = point.y - height / 2;
  roundRectPath(ctx, x, y, width, height, 7);
  ctx.fillStyle = palette.labelBg;
  ctx.fill();
  ctx.strokeStyle = palette.labelBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
  drawText(ctx, label, x + 8, point.y + 3.5, font(500, 'hint'), palette.labelText);
  ctx.restore();
}

/* ── 主绘制 ───────────────────────────────────────────────── */

function renderSheetCanvas(doc: LoomDoc, sheet: SheetMeta, theme: 'light' | 'dark'): HTMLCanvasElement {
  const palette = theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
  const typeByName = new Map<string, EnumType>();
  for (const type of doc.types) typeByName.set(type.name, type);
  const localization = doc.localization;
  const language =
    localization && typeof localization.displayLanguage === 'string'
      ? localization.displayLanguage
      : undefined;
  const languages =
    localization && Array.isArray(localization.languages) ? localization.languages : undefined;

  const arrows = sheetArrows(doc, sheet);
  const arrowPairKeys = new Set(
    arrows.map((arrow) => `${elementRefKey(arrow.from)}>${elementRefKey(arrow.to)}`),
  );
  const renderArrows: RenderArrow[] = [];
  for (const arrow of arrows) {
    const fromType = typeByName.get(arrow.from.type);
    const toType = typeByName.get(arrow.to.type);
    if (!fromType || !toType) continue;
    const fromRect = elementRect(sheet, fromType, arrow.from.name);
    const toRect = elementRect(sheet, toType, arrow.to.name);
    if (!fromRect || !toRect) continue;
    const reverseKey = `${elementRefKey(arrow.to)}>${elementRefKey(arrow.from)}`;
    const routingOffset = arrowPairKeys.has(reverseKey) ? BIDIRECTIONAL_OFFSET : 0;
    renderArrows.push({
      geometry: computeArrowGeometry(fromRect, toRect, routingOffset),
      label: arrow.label,
    });
  }

  const contentBounds = sheetBounds(doc, sheet);
  if (!contentBounds && renderArrows.length === 0) {
    throw new Error('当前页没有可见的卡片或表格，无法导出 PNG。');
  }

  let minX = contentBounds ? contentBounds.x : Infinity;
  let minY = contentBounds ? contentBounds.y : Infinity;
  let maxX = contentBounds ? contentBounds.x + contentBounds.w : -Infinity;
  let maxY = contentBounds ? contentBounds.y + contentBounds.h : -Infinity;
  const includePoint = (point: Point): void => {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  };
  for (const arrow of renderArrows) {
    includePoint(arrow.geometry.start);
    includePoint(arrow.geometry.end);
    includePoint(arrow.geometry.mid);
    includePoint(arrow.geometry.label);
    // 三次贝塞尔可能略超出 start/end/mid 的范围；按固定采样把曲线控制范围也纳入画布。
    const numbers = arrow.geometry.path.match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    if (numbers && numbers.length >= 8) {
      const [p0x, p0y, c1x, c1y, c2x, c2y, p3x, p3y] = numbers;
      for (const t of [0.125, 0.25, 0.375, 0.625, 0.75, 0.875]) {
        const u = 1 - t;
        const sampleX =
          u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p3x;
        const sampleY =
          u * u * u * p0y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * p3y;
        includePoint({ x: sampleX, y: sampleY });
      }
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    throw new Error('当前页没有可见的卡片或表格，无法导出 PNG。');
  }

  const originX = minX - EXPORT_PADDING;
  const originY = minY - EXPORT_PADDING;
  const worldWidth = Math.max(1, maxX - minX + EXPORT_PADDING * 2);
  const worldHeight = Math.max(1, maxY - minY + EXPORT_PADDING * 2);
  const scale = Math.min(
    2,
    CANVAS_MAX_EDGE / worldWidth,
    CANVAS_MAX_EDGE / worldHeight,
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(worldWidth * scale));
  canvas.height = Math.max(1, Math.round(worldHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 Canvas 2D，无法导出 PNG。');

  ctx.scale(scale, scale);
  ctx.translate(-originX, -originY);

  // 背景与柔光（不画背景点阵，保持导出图干净）。
  ctx.fillStyle = palette.bg;
  ctx.fillRect(originX, originY, worldWidth, worldHeight);
  const maxDimension = Math.max(worldWidth, worldHeight);
  const glowA = ctx.createRadialGradient(
    originX + worldWidth * 0.84,
    originY + worldHeight * 0.08,
    0,
    originX + worldWidth * 0.84,
    originY + worldHeight * 0.08,
    Math.max(120, maxDimension * 0.55),
  );
  glowA.addColorStop(0, palette.glowA);
  glowA.addColorStop(1, palette.glowAFade);
  ctx.fillStyle = glowA;
  ctx.fillRect(originX, originY, worldWidth, worldHeight);
  const glowB = ctx.createRadialGradient(
    originX + worldWidth * 0.12,
    originY + worldHeight * 0.92,
    0,
    originX + worldWidth * 0.12,
    originY + worldHeight * 0.92,
    Math.max(120, maxDimension * 0.5),
  );
  glowB.addColorStop(0, palette.glowB);
  glowB.addColorStop(1, palette.glowBFade);
  ctx.fillStyle = glowB;
  ctx.fillRect(originX, originY, worldWidth, worldHeight);

  // 先画箭头，卡片/表格会自然盖住端点附近偶尔溢出的部分。
  for (const arrow of renderArrows) drawArrow(ctx, arrow.geometry, palette);
  for (const arrow of renderArrows) drawArrowLabel(ctx, arrow.label, arrow.geometry.label, palette);

  // 卡片按 doc.types 顺序、visible 顺序绘制。
  for (const type of doc.types) {
    if (!type.card) continue;
    const visibleNames = sheet.visible[type.name];
    if (!Array.isArray(visibleNames)) continue;
    const seen = new Set<string>();
    for (const name of visibleNames) {
      if (seen.has(name) || !hasOwn(type.elements, name)) continue;
      seen.add(name);
      const rect = elementRect(sheet, type, name);
      if (!rect) continue;
      const element = type.elements[name];
      drawCard(ctx, rect.x, rect.y, type, name, element.values, palette, theme, language, languages);
    }
  }

  // 表格是视图，画在卡片之上。
  for (const table of sheet.tables) {
    drawTable(ctx, table, typeByName.get(table.enumType), palette, theme, language, languages);
  }

  return canvas;
}

/**
 * 把当前工作表导出为 PNG Blob。
 * 2× 离屏 Canvas；自动包含当前页所有可见卡片、箭头与表格，并跟随明暗主题。
 */
export async function exportSheetToPng(
  doc: LoomDoc,
  sheet: SheetMeta,
  theme: 'light' | 'dark',
): Promise<Blob> {
  const canvas = renderSheetCanvas(doc, sheet, theme);
  return await new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('PNG 生成失败，请稍后再试。'));
      }, 'image/png');
    } catch (error) {
      reject(error instanceof Error ? error : new Error('PNG 生成失败，请稍后再试。'));
    }
  });
}
