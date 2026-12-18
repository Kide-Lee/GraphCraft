import type { ItemCard, Recipe, RecipeDoc } from '../types';
import {
  CARD_W,
  ITEM_CARD_H,
  ITEM_CARD_W,
  RECIPE_CARD_H,
  boundsOfNodes,
  buildingColor,
  buildingOverride,
  docStats,
  edgeGeometry,
  edgeVisible,
  formatNumber,
  isRecipeVisible,
  itemColor,
  itemOverride,
  visibleItemCards,
} from './model';
import { buildingIcon, type IconName } from '../components/Icon';
import type { Theme } from './theme';

const FONT_STACK =
  '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Segoe UI", sans-serif';

const BUILDING_GLYPHS: Partial<Record<IconName, string[]>> = {
  pickaxe: ['M5 19 16 8', 'M7.5 5.8c3-1.4 6.6-.6 9.2 2 1.4 1.4 2.2 3.2 2.4 5.1-1.8-.2-3.6-1-5-2.4-2.5-2.5-3.2-3.8-6.6-4.7Z', 'M4 20l3-1'],
  flame: ['M12 21c4 0 7-2.8 7-6.6 0-3.2-2.2-5.4-3.7-7.2-.5 1.6-1.4 2.6-2.4 3.2C12.7 7.4 11.4 4.7 9 3c.2 3-1.4 4.7-2.7 6.4A7.4 7.4 0 0 0 5 14.4C5 18.2 8 21 12 21Z'],
  gear: ['M12 8.9a3.1 3.1 0 1 0 0 6.2 3.1 3.1 0 0 0 0-6.2Z', 'M12 2.8v2.3M12 18.9v2.3M2.8 12h2.3M18.9 12h2.3M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6', 'M12 5.3a6.7 6.7 0 1 0 0 13.4 6.7 6.7 0 0 0 0-13.4Z'],
  flask: ['M9 3h6M10 3v5.2L4.8 18a2 2 0 0 0 1.8 3h10.8a2 2 0 0 0 1.8-3L14 8.2V3', 'M7.2 14h9.6'],
  roller: ['M4 4h16v6H4z', 'M8 10v3.5M16 10v3.5M6 13.5h12v3H6zM6 16.5V20M18 16.5V20'],
  factory: ['M3 21V10l5 3v-3l5 3v-3l5 3V3h3v18z', 'M7 17h1M11 17h1M15 17h1'],
  box: ['m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z', 'm4 7.5 8 4.5 8-4.5M12 12v9'],
};

function font(weight: number, size: number): string {
  return `${weight} ${size}px ${FONT_STACK}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return `rgba(255,255,255,${alpha})`;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function mixColor(hex: string, otherHex: string, amountOfOther: number): string {
  const parse = (value: string) => {
    const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
    if (!match) return { r: 255, g: 255, b: 255 };
    const valueInt = parseInt(match[1], 16);
    return { r: (valueInt >> 16) & 255, g: (valueInt >> 8) & 255, b: valueInt & 255 };
  };
  const a = parse(hex);
  const b = parse(otherHex);
  const t = Math.max(0, Math.min(1, amountOfOther));
  const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
  return `#${toHex(a.r + (b.r - a.r) * t)}${toHex(a.g + (b.g - a.g) * t)}${toHex(a.b + (b.b - a.b) * t)}`;
}

interface ExportPalette {
  bg: string;
  brandBoxFill: string;
  brandBoxStroke: string;
  brandGradient: [string, string];
  brandName: string;
  brandSub: string;
  stats: string;
  projectTitle: string;
  divider: string;
  footer: string;
  limeGlow: string;
  blueGlow: string;
  dots: string;
  nodeShadow: string;
  nodeBaseFill: string;
  nodeBgTop: string;
  nodeBgBottom: string;
  nodeBorder: string;
  nodeGlowAlpha: number;
  badgeBgAlpha: number;
  badgeBorderAlpha: number;
  accentBar: (accent: string) => string;
  iconColor: (accent: string) => string;
  buildingName: string;
  batchText: string;
  nodeTitle: string;
  nodeMeta: string;
  rule: string;
  colHeader: string;
  emptyText: string;
  rowName: string;
  pillBg: string;
  pillText: string;
  portInputFill: string;
  portOutputHole: string;
  itemStroke: (color: string) => string;
  labelBg: string;
  labelStrokeAlpha: number;
  labelText: string;
  edgeAlpha: number;
  edgeArrowAlpha: number;
}

const DARK_PALETTE: ExportPalette = {
  bg: '#0b0d12',
  brandBoxFill: '#131a22',
  brandBoxStroke: 'rgba(255,255,255,.1)',
  brandGradient: ['#d9fb86', '#7fe0bc'],
  brandName: '#f2f5fa',
  brandSub: 'rgba(255,255,255,.32)',
  stats: 'rgba(255,255,255,.44)',
  projectTitle: '#f5f7fb',
  divider: 'rgba(255,255,255,.085)',
  footer: 'rgba(255,255,255,.28)',
  limeGlow: 'rgba(200,243,107,.07)',
  blueGlow: 'rgba(110,160,255,.06)',
  dots: 'rgba(255,255,255,.085)',
  nodeShadow: 'rgba(0,0,0,.48)',
  nodeBaseFill: '#151a23',
  nodeBgTop: '#1c212c',
  nodeBgBottom: '#131821',
  nodeBorder: 'rgba(255,255,255,.11)',
  nodeGlowAlpha: 0.14,
  badgeBgAlpha: 0.13,
  badgeBorderAlpha: 0.2,
  accentBar: (accent) => accent,
  iconColor: (accent) => accent,
  buildingName: 'rgba(255,255,255,.68)',
  batchText: 'rgba(255,255,255,.4)',
  nodeTitle: '#f4f6fb',
  nodeMeta: 'rgba(255,255,255,.43)',
  rule: 'rgba(255,255,255,.075)',
  colHeader: 'rgba(255,255,255,.34)',
  emptyText: 'rgba(255,255,255,.24)',
  rowName: '#e9edf5',
  pillBg: 'rgba(255,255,255,.065)',
  pillText: 'rgba(255,255,255,.6)',
  portInputFill: '#0e131b',
  portOutputHole: '#10151d',
  itemStroke: (color) => color,
  labelBg: 'rgba(13,18,26,.94)',
  labelStrokeAlpha: 0.36,
  labelText: '#e7edf5',
  edgeAlpha: 0.82,
  edgeArrowAlpha: 0.92,
};

const LIGHT_PALETTE: ExportPalette = {
  bg: '#f3f1eb',
  brandBoxFill: '#fffdf9',
  brandBoxStroke: 'rgba(24,35,52,.12)',
  brandGradient: ['#6f9729', '#2f8a6d'],
  brandName: '#172231',
  brandSub: 'rgba(24,35,52,.42)',
  stats: 'rgba(24,35,52,.5)',
  projectTitle: '#172231',
  divider: 'rgba(24,35,52,.1)',
  footer: 'rgba(24,35,52,.42)',
  limeGlow: 'rgba(171,208,86,.22)',
  blueGlow: 'rgba(94,148,255,.15)',
  dots: 'rgba(24,35,52,.14)',
  nodeShadow: 'rgba(42,51,68,.16)',
  nodeBaseFill: '#f6f3ec',
  nodeBgTop: '#fffefb',
  nodeBgBottom: '#f6f3ec',
  nodeBorder: 'rgba(24,35,52,.13)',
  nodeGlowAlpha: 0.2,
  badgeBgAlpha: 0.22,
  badgeBorderAlpha: 0.4,
  accentBar: (accent) => mixColor(accent, '#3a4d2a', 0.16),
  iconColor: (accent) => mixColor(accent, '#263646', 0.42),
  buildingName: '#526071',
  batchText: '#75808f',
  nodeTitle: '#17212d',
  nodeMeta: '#74808f',
  rule: 'rgba(24,35,52,.09)',
  colHeader: '#8792a1',
  emptyText: '#9ba5b2',
  rowName: '#24303f',
  pillBg: 'rgba(24,35,52,.06)',
  pillText: '#5a6676',
  portInputFill: '#fffdf9',
  portOutputHole: '#fffdf9',
  itemStroke: (color) => mixColor(color, '#243242', 0.3),
  labelBg: 'rgba(255,253,248,.96)',
  labelStrokeAlpha: 0.44,
  labelText: '#25303f',
  edgeAlpha: 0.86,
  edgeArrowAlpha: 0.92,
};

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
  if (ctx.measureText(text).width <= maxWidth) return text;
  let result = text;
  while (result.length > 1 && ctx.measureText(`${result}…`).width > maxWidth) {
    result = result.slice(0, -1);
  }
  return `${result}…`;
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
): number {
  ctx.font = fontSpec;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const finalText = maxWidth !== undefined ? fitText(ctx, text, maxWidth) : text;
  ctx.fillText(finalText, x, y);
  return ctx.measureText(finalText).width;
}

function drawBrand(ctx: CanvasRenderingContext2D, x: number, y: number, palette: ExportPalette): void {
  roundRectPath(ctx, x, y, 36, 36, 10);
  ctx.fillStyle = palette.brandBoxFill;
  ctx.fill();
  ctx.strokeStyle = palette.brandBoxStroke;
  ctx.lineWidth = 1;
  ctx.stroke();

  const gradient = ctx.createLinearGradient(x, y, x + 36, y + 36);
  gradient.addColorStop(0, palette.brandGradient[0]);
  gradient.addColorStop(1, palette.brandGradient[1]);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(36 / 64, 36 / 64);
  ctx.strokeStyle = gradient;
  ctx.fillStyle = gradient;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(18, 20);
  ctx.lineTo(31, 20);
  ctx.arcTo(36, 20, 36, 25, 5);
  ctx.lineTo(36, 39);
  ctx.arcTo(36, 44, 41, 44, 5);
  ctx.lineTo(48, 44);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(18, 20, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(48, 44, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(36, 25, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = palette.brandBoxFill;
  ctx.fill();
  ctx.strokeStyle = palette.brandGradient[0];
  ctx.lineWidth = 2.8;
  ctx.stroke();
  ctx.restore();
}

function drawGlyph(
  ctx: CanvasRenderingContext2D,
  icon: IconName,
  x: number,
  y: number,
  color: string,
  size = 14,
): void {
  const paths = BUILDING_GLYPHS[icon] ?? BUILDING_GLYPHS.factory ?? [];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.fillStyle = 'none';
  ctx.lineWidth = 1.8 * (24 / size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const path of paths) ctx.stroke(new Path2D(path));
  ctx.restore();
}

function drawRecipe(
  ctx: CanvasRenderingContext2D,
  recipe: Recipe,
  palette: ExportPalette,
  override?: { color?: string; icon?: string },
): void {
  const x = recipe.x;
  const y = recipe.y;
  const width = CARD_W;
  const height = RECIPE_CARD_H;
  const accent = buildingColor(recipe.building, override?.color);
  const accentBar = palette.accentBar(accent);
  const accentInk = palette.iconColor(accent);

  ctx.save();
  ctx.shadowColor = palette.nodeShadow;
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  roundRectPath(ctx, x, y, width, height, 16);
  ctx.fillStyle = palette.nodeBaseFill;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, y, width, height, 16);
  ctx.clip();
  const background = ctx.createLinearGradient(x, y, x, y + height);
  background.addColorStop(0, palette.nodeBgTop);
  background.addColorStop(1, palette.nodeBgBottom);
  ctx.fillStyle = background;
  ctx.fillRect(x, y, width, height);
  const glow = ctx.createRadialGradient(x + 30, y + 4, 0, x + 30, y + 4, 200);
  glow.addColorStop(0, hexToRgba(accent, palette.nodeGlowAlpha));
  glow.addColorStop(1, hexToRgba(accent, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = accentBar;
  ctx.fillRect(x, y, width, 3);
  ctx.restore();

  roundRectPath(ctx, x + 0.5, y + 0.5, width - 1, height - 1, 16);
  ctx.strokeStyle = palette.nodeBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  roundRectPath(ctx, x + 16, y + 14, 24, 24, 7);
  ctx.fillStyle = hexToRgba(accent, palette.badgeBgAlpha);
  ctx.fill();
  ctx.strokeStyle = hexToRgba(accent, palette.badgeBorderAlpha);
  ctx.stroke();
  drawGlyph(
    ctx,
    (override?.icon as Parameters<typeof drawGlyph>[1]) ?? buildingIcon(recipe.building),
    x + 21,
    y + 19,
    accentInk,
    14,
  );

  drawText(
    ctx,
    recipe.building.trim() || '未指定建筑',
    x + 48,
    y + 31,
    font(500, 12),
    palette.buildingName,
    'left',
    width - 48 - 16,
  );
  drawText(ctx, recipe.title.trim() || '未命名配方', x + 16, y + 64, font(600, 17), palette.nodeTitle, 'left', width - 32);

  const bpm = recipe.duration > 0 ? 60 / recipe.duration : 0;
  drawText(
    ctx,
    recipe.duration > 0
      ? `每批 ${formatNumber(recipe.duration)} 秒  ·  ${formatNumber(bpm)} 批/分`
      : '每批耗时待填写',
    x + 16,
    y + 87,
    font(500, 11.3),
    palette.nodeMeta,
    'left',
    width - 32,
  );
}

function drawItemCard(
  ctx: CanvasRenderingContext2D,
  item: ItemCard,
  palette: ExportPalette,
  override?: { color?: string; icon?: string },
): void {
  const x = item.x;
  const y = item.y;
  const width = ITEM_CARD_W;
  const height = ITEM_CARD_H;
  const color = itemColor(item.name, override?.color);

  ctx.save();
  ctx.shadowColor = palette.nodeShadow;
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  roundRectPath(ctx, x, y, width, height, 12);
  ctx.fillStyle = palette.nodeBaseFill;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, y, width, height, 12);
  ctx.clip();
  const background = ctx.createLinearGradient(x, y, x, y + height);
  background.addColorStop(0, palette.nodeBgTop);
  background.addColorStop(1, palette.nodeBgBottom);
  ctx.fillStyle = background;
  ctx.fillRect(x, y, width, height);
  const glow = ctx.createRadialGradient(x + 24, y + 8, 0, x + 24, y + 8, 120);
  glow.addColorStop(0, hexToRgba(color, palette.nodeGlowAlpha + 0.06));
  glow.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(x, y, width, height);
  ctx.restore();

  roundRectPath(ctx, x + 0.5, y + 0.5, width - 1, height - 1, 12);
  ctx.strokeStyle = hexToRgba(color, Math.min(0.5, palette.badgeBorderAlpha + 0.1));
  ctx.lineWidth = 1;
  ctx.stroke();

  roundRectPath(ctx, x + 9, y + 15, 26, 26, 8);
  ctx.fillStyle = hexToRgba(color, Math.min(0.5, palette.badgeBgAlpha + 0.05));
  ctx.fill();
  ctx.strokeStyle = hexToRgba(color, palette.badgeBorderAlpha);
  ctx.stroke();
  drawGlyph(ctx, 'box', x + 15, y + 21, palette.iconColor(color), 14);

  drawText(
    ctx,
    item.name.trim() || '未命名物料',
    x + 42,
    y + height / 2 + 4.5,
    font(600, 12.5),
    palette.nodeTitle,
    'left',
    width - 42 - 8,
  );
}

export function renderDocToCanvas(doc: RecipeDoc, theme: Theme = 'dark'): HTMLCanvasElement {
  const palette = theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
  const visibleRecipes = doc.recipes.filter((recipe) => isRecipeVisible(recipe, doc));
  const visibleItems = visibleItemCards(doc);
  const visibleDoc: RecipeDoc = {
    ...doc,
    recipes: visibleRecipes,
    items: visibleItems,
    edges: doc.edges.filter((edge) => edgeVisible(edge, doc)),
  };
  const bounds = boundsOfNodes(visibleDoc);
  if (!bounds) throw new Error('画布上没有可见的配方或物品，无法导出图片。');

  const padLeft = 56;
  const padRight = 56;
  const padTop = 260;
  const padBottom = 80;
  const originX = bounds.minX - padLeft;
  const originY = bounds.minY - padTop;
  const worldW = bounds.maxX - bounds.minX + padLeft + padRight;
  const worldH = bounds.maxY - bounds.minY + padTop + padBottom;
  const scale = Math.min(2, 4096 / Math.max(worldW, worldH));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(worldW * scale));
  canvas.height = Math.max(1, Math.round(worldH * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D，无法导出图片。');
  ctx.scale(scale, scale);
  ctx.translate(-originX, -originY);

  // 背景与柔光
  ctx.fillStyle = palette.bg;
  ctx.fillRect(originX, originY, worldW, worldH);
  const limeGlow = ctx.createRadialGradient(
    originX + worldW * 0.86,
    originY + worldH * 0.08,
    0,
    originX + worldW * 0.86,
    originY + worldH * 0.08,
    Math.max(worldW, worldH) * 0.55,
  );
  limeGlow.addColorStop(0, palette.limeGlow);
  limeGlow.addColorStop(1, 'rgba(200,243,107,0)');
  ctx.fillStyle = limeGlow;
  ctx.fillRect(originX, originY, worldW, worldH);
  const blueGlow = ctx.createRadialGradient(
    originX + worldW * 0.12,
    originY + worldH * 0.92,
    0,
    originX + worldW * 0.12,
    originY + worldH * 0.92,
    Math.max(worldW, worldH) * 0.5,
  );
  blueGlow.addColorStop(0, palette.blueGlow);
  blueGlow.addColorStop(1, 'rgba(110,160,255,0)');
  ctx.fillStyle = blueGlow;
  ctx.fillRect(originX, originY, worldW, worldH);

  // 点阵
  ctx.fillStyle = palette.dots;
  const gridStep = 24;
  const startGridX = Math.floor(originX / gridStep) * gridStep;
  const startGridY = Math.floor(originY / gridStep) * gridStep;
  for (let gx = startGridX; gx <= originX + worldW; gx += gridStep) {
    for (let gy = startGridY; gy <= originY + worldH; gy += gridStep) {
      ctx.beginPath();
      ctx.arc(gx, gy, 0.95, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 页眉
  const headerX = originX + padLeft;
  const headerTop = originY + 34;
  drawBrand(ctx, headerX, headerTop, palette);
  drawText(ctx, '配方织机', headerX + 48, headerTop + 20, font(600, 19), palette.brandName);
  drawText(ctx, 'RECIPE LOOM', headerX + 48, headerTop + 34, font(600, 8.2), palette.brandSub);
  const stats = docStats(visibleDoc);
  drawText(
    ctx,
    `${stats.recipes} 个配方  ·  ${stats.items} 种物料  ·  ${stats.edges} 条连线`,
    originX + worldW - padRight,
    headerTop + 22,
    font(500, 12),
    palette.stats,
    'right',
  );
  drawText(
    ctx,
    visibleDoc.name.trim() || '未命名画布',
    headerX,
    headerTop + 92,
    font(600, 30),
    palette.projectTitle,
    'left',
    worldW - padLeft - padRight,
  );
  ctx.beginPath();
  ctx.moveTo(originX + padLeft, originY + 160.5);
  ctx.lineTo(originX + worldW - padRight, originY + 160.5);
  ctx.strokeStyle = palette.divider;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 连线与物料标签
  const geometries = visibleDoc.edges
    .map((edge) => edgeGeometry(edge, visibleDoc))
    .filter((geometry): geometry is NonNullable<typeof geometry> => geometry !== null);

  for (const geometry of geometries) {
    const strokeColor = palette.itemStroke(geometry.color);
    ctx.save();
    ctx.strokeStyle = hexToRgba(strokeColor, palette.edgeAlpha);
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.stroke(new Path2D(geometry.path));
    ctx.beginPath();
    geometry.arrowPoints.split(' ').forEach((pair, index) => {
      const [px, py] = pair.split(',').map(Number);
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = hexToRgba(strokeColor, palette.edgeArrowAlpha);
    ctx.fill();
    ctx.restore();
  }

  for (const geometry of geometries) {
    if (!geometry.wideLabel) continue;
      const strokeColor = palette.itemStroke(geometry.color);
      const label = geometry.labelText;
      ctx.font = font(500, 11.2);
      const textWidth = ctx.measureText(label).width;
      const pillWidth = textWidth + 31;
      const pillHeight = 23;
      const px = geometry.midX - pillWidth / 2;
      const py = geometry.midY - pillHeight / 2;
      roundRectPath(ctx, px, py, pillWidth, pillHeight, 8);
      ctx.fillStyle = palette.labelBg;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(strokeColor, palette.labelStrokeAlpha);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px + 11, geometry.midY, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
      drawText(ctx, label, px + 18, geometry.midY + 4, font(500, 11.2), palette.labelText);
  }

  // 配方卡片与物品卡片
  for (const recipe of visibleDoc.recipes) {
    drawRecipe(ctx, recipe, palette, buildingOverride(doc, recipe.building));
  }
  for (const item of visibleDoc.items) {
    drawItemCard(ctx, item, palette, itemOverride(doc, item.key));
  }

  // 页脚
  drawText(
    ctx,
    '配方织机 · RECIPE LOOM     |     配方卡片、物品卡片与物料连线自动生成',
    originX + worldW / 2,
    originY + worldH - 30,
    font(500, 11),
    palette.footer,
    'center',
  );

  return canvas;
}

export async function exportDocToPng(doc: RecipeDoc, theme: Theme = 'dark'): Promise<Blob> {
  const canvas = renderDocToCanvas(doc, theme);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('生成图片失败，请稍后再试。'));
    }, 'image/png');
  });
}

export function sanitizeFileName(name: string): string {
  return (name.trim() || '配方织机').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60);
}
