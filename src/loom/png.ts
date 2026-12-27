/**
 * 当前工作表 PNG 导出：2× 离屏 Canvas 绘制可见卡片、引用箭头与表格。
 *
 * 复用 schema.ts 的类型颜色、标量格式化与多语言解析；绘制使用浏览器 Canvas API。
 * 注意：这是浏览器环境函数（Electron 渲染进程）；Node 环境没有 DOM，无法直接运行。
 */

import type {
  EnumType,
  FieldDef,
  FieldValue,
  LoomDoc,
  Point,
  Rect,
  ReferenceArrow,
  ScalarSpec,
  ScalarValue,
  SheetMeta,
  TableState,
} from './types';
import { describeEdge } from './edgePresentation';
import { elementRefKey, isTypeVisibleOnSheet } from './types';
import {
  cardElementColor,
  choiceOptionDisplayFor,
  elementLabelFor,
  formatScalarValue,
  localizedValueFor,
  typeColor,
  type FormatValueOptions,
} from './schema';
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
  labelBg: 'rgba(255,253,248,.96)',
  labelBorder: 'rgba(24,35,52,.2)',
  labelText: '#25303f',
};

/* ── 颜色 / 文本小工具 ────────────────────────────────────── */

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

/* ── PNG 摘要策略：共享数据语义，仅保留紧凑展示差异 ─────────── */

function hasOwn(target: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

export interface PngSummaryOptions extends FormatValueOptions {
  /** 集合摘要最多展示多少项；默认 3，Infinity 表示完整展示。 */
  maxItems?: number;
}

export function formatPngFieldValue(
  field: FieldDef,
  value: FieldValue | undefined,
  doc: LoomDoc,
  language?: string,
  summary: PngSummaryOptions = {},
): string {
  const options: FormatValueOptions = {
    enumEmptyLabel: '未选择',
    fileBasename: true,
    ...summary,
    language: summary.language ?? language,
  };
  const requested = summary.maxItems ?? 3;
  const limit = requested === Infinity ? Infinity : Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : 3;
  value = localizedValueFor(field, value, doc, language);
  if (value === undefined || value === null) return '—';
  if (field.type === 'array') {
    if (!Array.isArray(value) || value.length === 0) return '—';
    const shown = value.slice(0, limit).map((item) => formatScalarValue(field.element, item as ScalarValue, doc, options) || '—');
    return `${shown.join('、')}${value.length > limit ? '…' : ''}`;
  }
  if (field.type === 'dict') {
    if (typeof value !== 'object' || Array.isArray(value) || value === null) return '—';
    const entries = Object.entries(value as Record<string, ScalarValue>);
    if (entries.length === 0) return '—';
    const shown = entries.slice(0, limit).map(([key, entryValue]) => {
      const spec = hasOwn(field.valueByKey, key) ? field.valueByKey[key] : field.value;
      const formatted = formatScalarValue(spec, entryValue, doc, options) || '—';
      const keyLabel =
        field.key.kind === 'enum'
          ? choiceOptionDisplayFor(field.key, key, doc, options.language)
          : key;
      return field.key.kind === 'enum' ? `${keyLabel}×${formatted}` : `${keyLabel}: ${formatted}`;
    });
    return `${shown.join('、')}${entries.length > limit ? '…' : ''}`;
  }
  return formatScalarValue(field as ScalarSpec, value as ScalarValue, doc, options) || '—';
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
  doc: LoomDoc,
  language: string | undefined,
): void {
  const size = cardSize(type);
  const fields = effectiveCardFields(type);
  const style = type.cardStyle;
  // 与画布 ElementCard 完全一致：显式自定义主色优先，否则按卡片元素名自动取色。
  const accent = cardElementColor(type, elementName);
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
  const displayName = elementLabelFor(doc, type, elementName, language);
  drawText(ctx, displayName || '未命名', x + 14, y + 32, font(600, 'body'), palette.headerTitle, 'left', size.w - 28);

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
    const valueText = formatPngFieldValue(field, values[field.name], doc, language);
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
  doc: LoomDoc,
  language: string | undefined,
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
  const accent = accentBar(typeColor(table.enumType), theme);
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
    const displayName = elementLabelFor(doc, type, elementName, language);
    drawText(
      ctx,
      displayName,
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
      const text = field ? formatPngFieldValue(field, raw, doc, language) : '—';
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
  /** 与画布一致的连线主色：来源卡片主色（自定义优先，否则来源元素名自动取色）。 */
  color: string;
}

/**
 * PNG 导出箭头的标签文本：与画布 / 连线详情共用 `describeEdge` 的 `labelText`
 * （按文档显示语言解析字典值，数值规则、0 / 负数 / 大数 / 科学计数与画布完全一致）。
 * 普通字段引用仍是字段名（空字段名回退引用方式标签）。
 */
export function pngArrowLabel(doc: LoomDoc, arrow: ReferenceArrow): string {
  return describeEdge(doc, arrow).labelText;
}

function drawArrow(ctx: CanvasRenderingContext2D, geometry: ArrowGeometry, color: string): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(geometry.path));

  // 箭头三角形直接复用共享几何的三个顶点（自动适配短间距缩短后的头长与半宽）。
  const points = geometry.arrowPoints
    .split(' ')
    .map((pair) => pair.split(',').map(Number))
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (points.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    ctx.lineTo(points[1][0], points[1][1]);
    ctx.lineTo(points[2][0], points[2][1]);
    ctx.closePath();
    ctx.fill();
  }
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
      label: pngArrowLabel(doc, arrow),
      color: describeEdge(doc, arrow).color,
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
  for (const arrow of renderArrows) drawArrow(ctx, arrow.geometry, arrow.color);
  for (const arrow of renderArrows) drawArrowLabel(ctx, arrow.label, arrow.geometry.label, palette);

  // 卡片按 doc.types 顺序、visible 顺序绘制。
  for (const type of doc.types) {
    if (!isTypeVisibleOnSheet(sheet, type.name)) continue;
    const visibleNames = sheet.visible[type.name];
    if (!Array.isArray(visibleNames)) continue;
    const seen = new Set<string>();
    for (const name of visibleNames) {
      if (seen.has(name) || !hasOwn(type.elements, name)) continue;
      seen.add(name);
      const rect = elementRect(sheet, type, name);
      if (!rect) continue;
      const element = type.elements[name];
      drawCard(ctx, rect.x, rect.y, type, name, element.values, palette, theme, doc, language);
    }
  }

  // 表格是视图，画在卡片之上。
  for (const table of sheet.tables) {
    drawTable(ctx, table, typeByName.get(table.enumType), palette, theme, doc, language);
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
