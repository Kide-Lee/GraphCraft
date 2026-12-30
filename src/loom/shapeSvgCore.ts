/**
 * GraphCraft —— 预设形状的共享 SVG 几何 / 源码生成 / 根样式读写（纯字符串核心）。
 *
 * 设计：
 * - 8 种预设几何（viewBox 0 0 100 100）集中在这里，是画布 ShapeView 与右栏 SVG
 *   源码编辑器的唯一几何来源；坐标与描边余量和旧 ShapeGlyph 逐项一致。
 * - `buildShapeSvg` 生成完整 SVG 源码：颜色只写在根 `<svg>` 上（fill / stroke），
 *   几何元素只负责形状本身并带 non-scaling-stroke，子元素不写死任何颜色。
 * - `restyleShapeSvg` / `readShapeSvgStyle` 只处理根 `<svg ...>` 起始标签上的
 *   fill / stroke / stroke-width 三个属性，不解析、不重建内部几何。
 * - 本文件是纯字符串 / 纯类型模块：只依赖 types.ts、geometry.ts，**严禁引入 dompurify
 *   或任何 DOM 依赖**——自包含 CLI 产物经由 document.ts → shapeSvgCore.ts 复用纯模型，
 *   必须保持可在无 DOM 的 Node 环境运行。
 * - 需要 DOMPurify 的 `sanitizeShapeSvg` 留在门面 `shapeSvg.ts`：UI 继续从 '../shapeSvg'
 *   导入全部 API；纯模型一侧（document.ts 等）只从本文件导入。
 */

import type { ShapeKind } from './types';
import {
  DEFAULT_SHAPE_FILL,
  DEFAULT_SHAPE_STROKE,
  DEFAULT_SHAPE_STROKE_WIDTH,
  SHAPE_KINDS,
  SHAPE_STROKE_WIDTH_LIMITS,
  isShapeKind,
  isValidShapeColor,
} from './geometry';

/* ── 常量 ─────────────────────────────────────────────────── */

/** 自定义 SVG 源码允许的最大长度（UTF-16 码元）。超长输入在净化时被拒绝、在数据层被丢弃。 */
export const SHAPE_SVG_MAX_LENGTH = 20000;

/** 共享 viewBox：形状局部坐标系，宽高各自映射到形状的 w / h（不保持比例）。 */
export const SHAPE_SVG_VIEWBOX = '0 0 100 100';

/** 形状根元素的 XML 命名空间。 */
export const SHAPE_SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/* ── 预设几何 ─────────────────────────────────────────────── */

/** 形状几何图元：与 SVG 元素一一对应，可直接展开为 React / SVG 属性。 */
export type ShapeGeometry =
  | {
      readonly tag: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx?: number;
      readonly ry?: number;
    }
  | {
      readonly tag: 'ellipse';
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
    }
  | {
      readonly tag: 'polygon';
      readonly points: string;
    };

/** 生成五角星顶点（外顶点朝上，交替取外 / 内半径）；与旧 ShapeGlyph 的舍入完全一致。 */
function starPoints(cx: number, cy: number, outer: number, inner: number): string {
  const points: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = (-90 + i * 36) * (Math.PI / 180);
    const x = cx + radius * Math.cos(angle);
    const y = cy + radius * Math.sin(angle);
    points.push(`${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`);
  }
  return points.join(' ');
}

const STAR_POINTS = starPoints(50, 50, 47.5, 19);

/**
 * 8 种预设形状的几何（viewBox 0 0 100 100）。坐标在 0~100 内留出约 2 单位描边余量；
 * 与旧 ShapeView.tsx 的 ShapeGlyph 完全一致（矩形 x=2 y=2 w=96 h=96，圆角矩形 rx=ry=14 等）。
 */
export const SHAPE_GEOMETRY: Readonly<Record<ShapeKind, ShapeGeometry>> = {
  rectangle: { tag: 'rect', x: 2, y: 2, width: 96, height: 96 },
  'rounded-rectangle': { tag: 'rect', x: 2, y: 2, width: 96, height: 96, rx: 14, ry: 14 },
  ellipse: { tag: 'ellipse', cx: 50, cy: 50, rx: 48, ry: 48 },
  diamond: { tag: 'polygon', points: '50,2 98,50 50,98 2,50' },
  triangle: { tag: 'polygon', points: '50,3 96.5,96 3.5,96' },
  hexagon: { tag: 'polygon', points: '25,3 75,3 98,50 25,97 2,50' },
  star: { tag: 'polygon', points: STAR_POINTS },
  arrow: { tag: 'polygon', points: '2,32 60,32 60,6 98,50 60,94 60,68 2,68' },
};

/* ── 小工具 ───────────────────────────────────────────────── */

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 规范边界框粗细：非有限数字回退默认，否则 clamp 到 [0, 40]。 */
function normalizeStrokeWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SHAPE_STROKE_WIDTH;
  const clamped = clampNumber(value, SHAPE_STROKE_WIDTH_LIMITS.min, SHAPE_STROKE_WIDTH_LIMITS.max);
  return clamped === 0 ? 0 : clamped;
}

/** 写成 SVG 数字字面量：有限数直接 String，避免 -0。 */
function formatStrokeWidth(value: number): string {
  return String(value === 0 ? 0 : value);
}

/** 解析根上的 stroke-width 属性值：空串 / 非有限数字一律视为未提供。 */
function parseStrokeWidthAttr(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) return undefined;
  return clampNumber(numeric, SHAPE_STROKE_WIDTH_LIMITS.min, SHAPE_STROKE_WIDTH_LIMITS.max);
}

/** 根 svg 起始标签内一次属性匹配的结果；name 保留原始大小写。 */
interface SvgAttributeMatch {
  name: string;
  lowerName: string;
  value: string | undefined;
  start: number;
  end: number;
}

/** 定位源码的根 `<svg ...>` 起始标签（跳过 BOM / 空白 / XML 声明 / 注释 / DOCTYPE）。 */
interface RootSvgTag {
  /** `<` 的位置。 */
  start: number;
  /** `>` 之后的位置。 */
  end: number;
  /** 标签名 `svg` 之后的位置（属性区起点）。 */
  nameEnd: number;
  /** 结束符位置：`>` 或自闭合 `/>` 的 `/`。 */
  closeAt: number;
}

const SVG_TAG_NAME_END = 4; // '<svg'.length
const ATTR_PATTERN = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function findRootSvgTag(source: string): RootSvgTag | null {
  let index = 0;
  // 跳过 BOM、空白、XML 声明、注释、DOCTYPE 等前置内容。
  for (;;) {
    while (index < source.length && /\s/.test(source[index])) index += 1;
    if (source.startsWith('<?', index)) {
      const close = source.indexOf('?>', index + 2);
      if (close < 0) return null;
      index = close + 2;
      continue;
    }
    if (source.startsWith('<!--', index)) {
      const close = source.indexOf('-->', index + 4);
      if (close < 0) return null;
      index = close + 3;
      continue;
    }
    if (source.startsWith('<!', index)) {
      const close = source.indexOf('>', index + 2);
      if (close < 0) return null;
      index = close + 1;
      continue;
    }
    break;
  }
  // 根必须是 <svg 后跟空白、`>` 或 `/`；`<svgfoo`、`</svg>` 都不算。
  if (index + SVG_TAG_NAME_END > source.length) return null;
  if (source.slice(index, index + SVG_TAG_NAME_END).toLowerCase() !== '<svg') return null;
  const next = source[index + SVG_TAG_NAME_END];
  if (next !== undefined && !/[\s/>]/.test(next)) return null;
  // 找到起始标签的结束 `>`，跳过引号里的内容。
  let quote: string | null = null;
  for (let cursor = index + SVG_TAG_NAME_END; cursor < source.length; cursor += 1) {
    const ch = source[cursor];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '>') {
      const selfClosing = source[cursor - 1] === '/';
      return {
        start: index,
        end: cursor + 1,
        nameEnd: index + SVG_TAG_NAME_END,
        closeAt: selfClosing ? cursor - 1 : cursor,
      };
    }
  }
  return null;
}

/**
 * 源码在跳过 BOM / 空白 / XML 声明 / 注释 / DOCTYPE 前导后是否以 `<svg` 根起始标签开头。
 * 供门面 shapeSvg.ts 的 sanitizeShapeSvg 做根校验：拒绝纯片段 / 文本包裹 / 其它元素包裹的 svg。
 */
export function hasSvgRootTag(source: string): boolean {
  return typeof source === 'string' && findRootSvgTag(source) !== null;
}

/** 解析根起始标签内（到 closeAt 为止）的属性和它们在源码中的位置。 */
function scanSvgAttributes(source: string, tag: RootSvgTag): SvgAttributeMatch[] {
  const interior = source.slice(tag.nameEnd, tag.closeAt);
  const matches: SvgAttributeMatch[] = [];
  ATTR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTR_PATTERN.exec(interior)) !== null) {
    if (match[0].length === 0) {
      ATTR_PATTERN.lastIndex += 1;
      continue;
    }
    const name = match[1];
    const value = match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4];
    matches.push({
      name,
      lowerName: name.toLowerCase(),
      value,
      start: tag.nameEnd + match.index,
      end: tag.nameEnd + match.index + match[0].length,
    });
  }
  return matches;
}

/* ── 生成 SVG 源码 ────────────────────────────────────────── */

/**
 * 生成预设形状的完整 SVG 源码。
 *
 * - 根 `<svg>` 带 xmlns / viewBox="0 0 100 100" / preserveAspectRatio="none" 以及
 *   fill / stroke / stroke-width 三个绘制属性；颜色只出现在根上，继承给几何元素。
 * - strokeWidth <= 0：根写 `stroke="none"` 且 `stroke-width="0"`（渲染无边框）；传入的
 *   stroke 颜色不在源码里体现，但仍由 ShapeState.stroke 字段保存，恢复粗细后可以还原。
 * - 非法 fill / stroke 回退默认色；非法 strokeWidth 回退默认粗细，超出 [0, 40] 的数值 clamp。
 * - 调用方运行时传入未知 shape 种类时回退 rectangle，保证输出始终是合法 SVG。
 * - 纯函数、确定性输出；不需要 DOM。
 */
export function buildShapeSvg(
  shape: ShapeKind,
  fill: string,
  stroke: string,
  strokeWidth: number,
): string {
  const kind: ShapeKind = isShapeKind(shape) ? shape : 'rectangle';
  const fillColor = isValidShapeColor(fill) ? fill.trim() : DEFAULT_SHAPE_FILL;
  const strokeColor = isValidShapeColor(stroke) ? stroke.trim() : DEFAULT_SHAPE_STROKE;
  const width = normalizeStrokeWidth(strokeWidth);
  const rootStroke = width <= 0 ? 'none' : strokeColor;
  const geometry = SHAPE_GEOMETRY[kind];
  const paint = 'vector-effect="non-scaling-stroke" stroke-linejoin="round"';
  let element: string;
  switch (geometry.tag) {
    case 'rect': {
      const rx = geometry.rx === undefined ? '' : ` rx="${geometry.rx}"`;
      const ry = geometry.ry === undefined ? '' : ` ry="${geometry.ry}"`;
      element = `<rect x="${geometry.x}" y="${geometry.y}" width="${geometry.width}" height="${geometry.height}"${rx}${ry} ${paint} />`;
      break;
    }
    case 'ellipse':
      element = `<ellipse cx="${geometry.cx}" cy="${geometry.cy}" rx="${geometry.rx}" ry="${geometry.ry}" ${paint} />`;
      break;
    case 'polygon':
    default:
      element = `<polygon points="${geometry.points}" ${paint} />`;
      break;
  }
  return (
    `<svg xmlns="${SHAPE_SVG_NAMESPACE}" viewBox="${SHAPE_SVG_VIEWBOX}" preserveAspectRatio="none" ` +
    `fill="${fillColor}" stroke="${rootStroke}" stroke-width="${formatStrokeWidth(width)}">\n` +
    `  ${element}\n` +
    `</svg>`
  );
}

/* ── 根样式读写 ───────────────────────────────────────────── */

/** 根样式覆盖：只包含提供的合法字段。 */
export interface ShapeSvgStylePatch {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

/**
 * 仅重写根 `<svg ...>` 起始标签上的 fill / stroke / stroke-width 属性：
 * - 已有属性就地替换（保留其余属性与源码其余部分不变，含内部几何文本、空白、注释）；
 * - 缺少的属性追加到起始标签结束前；重复的同名属性只保留第一个；
 * - 仅接受合法 #rgb/#rrggbb/#rrggbbaa 颜色与有限数字（数字 clamp 到 [0, 40]）；非法字段忽略；
 * - 生效后的 strokeWidth <= 0 时根 stroke 写 "none"（与 buildShapeSvg 一致）；若本次同时给了
 *   stroke 颜色但宽度仍为 0，颜色不会写进源码（由调用方保存在 ShapeState.stroke 字段）；
 * - 只把 strokeWidth 从 0 改大而没有同时给 stroke 颜色时，由于源码里只留有 stroke="none"、
 *   无法知道原颜色，stroke 保持 "none"；数据层 updateShape 总是三个字段一起传入，不受影响；
 * - 找不到根 svg 起始标签 / 非字符串 / 空串时原样返回；不需要 DOM。
 */
export function restyleShapeSvg(source: string, style: ShapeSvgStylePatch): string {
  if (typeof source !== 'string' || source.length === 0) return source;
  const tag = findRootSvgTag(source);
  if (tag === null) return source;
  const requested = style && typeof style === 'object' ? style : {};
  const attrs = scanSvgAttributes(source, tag);

  /** 读取根上第一个同名属性的值（与 HTML 解析一致，先出现的生效）。 */
  const rootAttr = (lowerName: string): string | undefined => {
    const found = attrs.find((attr) => attr.lowerName === lowerName);
    return found ? found.value : undefined;
  };

  const targets = new Map<string, string>();

  // fill：只有合法 hex 才更新。
  if (isValidShapeColor(requested.fill)) {
    targets.set('fill', requested.fill.trim());
  }

  // stroke-width：只有有限数字才更新。
  const widthRequest =
    typeof requested.strokeWidth === 'number' && Number.isFinite(requested.strokeWidth)
      ? clampNumber(requested.strokeWidth, SHAPE_STROKE_WIDTH_LIMITS.min, SHAPE_STROKE_WIDTH_LIMITS.max)
      : undefined;
  if (widthRequest !== undefined) {
    targets.set('stroke-width', formatStrokeWidth(widthRequest));
  }

  // stroke：结合生效后的粗细决定；粗细 <= 0 一律写 none。
  const existingWidth = parseStrokeWidthAttr(rootAttr('stroke-width'));
  const effectiveWidth = widthRequest !== undefined ? widthRequest : existingWidth;
  const strokeRequest = isValidShapeColor(requested.stroke) ? requested.stroke.trim() : undefined;
  if (effectiveWidth !== undefined && effectiveWidth <= 0) {
    targets.set('stroke', 'none');
  } else if (strokeRequest !== undefined) {
    targets.set('stroke', strokeRequest);
  }

  if (targets.size === 0) return source;

  const edits: Array<{ start: number; end: number; text: string }> = [];
  const seen = new Set<string>();
  for (const attr of attrs) {
    if (!targets.has(attr.lowerName)) continue;
    if (seen.has(attr.lowerName)) {
      // 重复的同名属性整段删除（连同前面的空白留给相邻属性）。
      edits.push({ start: attr.start, end: attr.end, text: '' });
      continue;
    }
    seen.add(attr.lowerName);
    edits.push({
      start: attr.start,
      end: attr.end,
      text: `${attr.name}="${targets.get(attr.lowerName)}"`,
    });
  }
  // 缺失属性按固定顺序（fill、stroke、stroke-width）追加到结束符之前；空白处理：
  // 前一字符已是空白则不重复加前导空格；自闭合标签确保属性与 `/>` 之间有一个空格。
  const missing = (['fill', 'stroke', 'stroke-width'] as const).filter(
    (name) => targets.has(name) && !seen.has(name),
  );
  if (missing.length > 0) {
    const attrsText = missing.map((name) => `${name}="${targets.get(name)}"`).join(' ');
    const before = source[tag.closeAt - 1];
    const leading = before !== undefined && /\s/.test(before) ? '' : ' ';
    const selfClosing = source[tag.closeAt] === '/';
    const trailing = selfClosing ? ' ' : '';
    edits.push({ start: tag.closeAt, end: tag.closeAt, text: leading + attrsText + trailing });
  }
  // 从后往前应用，避免位置偏移。
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let result = source;
  for (const edit of edits) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}

/**
 * 从根 `<svg ...>` 起始标签解析 fill / stroke / stroke-width：
 * - fill / stroke 仅当是合法 #rgb/#rrggbb/#rrggbbaa 才返回（`none`、`url(#x)` 等不返回）；
 * - stroke-width 仅当是有限数字才返回，并 clamp 到 [0, 40]；
 * - 缺失 / 非法 / 找不到根标签 / 非字符串 → 返回空对象（调用方据此保留原字段）；不需要 DOM。
 */
export function readShapeSvgStyle(source: string): ShapeSvgStylePatch {
  if (typeof source !== 'string' || source.length === 0) return {};
  const tag = findRootSvgTag(source);
  if (tag === null) return {};
  const attrs = scanSvgAttributes(source, tag);
  const rootAttr = (lowerName: string): string | undefined => {
    const found = attrs.find((attr) => attr.lowerName === lowerName);
    return found ? found.value : undefined;
  };
  const result: ShapeSvgStylePatch = {};
  const fill = rootAttr('fill');
  if (fill !== undefined && isValidShapeColor(fill)) result.fill = fill.trim();
  const stroke = rootAttr('stroke');
  if (stroke !== undefined && isValidShapeColor(stroke)) result.stroke = stroke.trim();
  const width = parseStrokeWidthAttr(rootAttr('stroke-width'));
  if (width !== undefined) result.strokeWidth = width;
  return result;
}

/** 预设形状可选种类（再导出，方便 UI 遍历；真实定义在 geometry.ts）。 */
export { SHAPE_KINDS, isShapeKind };