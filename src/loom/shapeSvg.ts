/**
 * GraphCraft —— 形状 SVG 源码门面（纯核心 + DOMPurify 净化）。
 *
 * - 纯字符串 / 类型 / 常量部分（SHAPE_GEOMETRY、buildShapeSvg、restyleShapeSvg、
 *   readShapeSvgStyle、hasSvgRootTag 等）全部在 `shapeSvgCore.ts`，那里**不引入 dompurify
 *   或任何 DOM 依赖**；自包含 CLI 产物经由 document.ts → shapeSvgCore.ts 复用纯模型。
 * - 本文件只保留需要 DOMPurify 的 `sanitizeShapeSvg`，并 `export * from './shapeSvgCore'`，
 *   使 UI / tests 继续从 '../shapeSvg' 导入全部 API（导出名与行为不变）。
 * - 模块顶层不访问 DOM：无 DOM 的 Node 环境可以正常 import、使用纯核心函数；只有调用
 *   `sanitizeShapeSvg` 且没有 DOM 时明确抛错，绝不返回未净化内容。
 *
 * 注意：DOMPurify 校验标签名 / 属性名时会按 HTML 解析规则转成小写，
 * 因此下面的白名单全部使用小写形式（例如 viewbox / preserveaspectratio / lineargradient）。
 */

import DOMPurify, { type Config } from 'dompurify';
import { SHAPE_SVG_MAX_LENGTH, hasSvgRootTag } from './shapeSvgCore';

export * from './shapeSvgCore';

/* ── 净化自定义 SVG 源码 ───────────────────────────────────── */

/** 允许的 SVG 标签（小写；DOMPurify 按 HTML 解析规则比较标签名）。 */
const ALLOWED_SVG_TAGS: readonly string[] = [
  'svg', 'g', 'path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line',
  'text', 'tspan', 'textpath', 'defs', 'lineargradient', 'radialgradient', 'stop',
  'clippath', 'mask', 'use', 'symbol', 'pattern', 'marker', 'title', 'desc',
];

/**
 * 允许的 SVG 属性（小写）。不含 style / class / data-* / name / 任何 on* 事件属性，
 * 不含 src、action 等资源或导航属性；只保留几何、呈现、文本排版与内部引用所需属性。
 */
const ALLOWED_SVG_ATTRS: readonly string[] = [
  // 根 / 全局
  'xmlns', 'xmlns:xlink', 'viewbox', 'preserveaspectratio', 'version', 'id',
  'transform', 'transform-origin', 'x', 'y', 'width', 'height',
  // 几何
  'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'd', 'pathlength',
  'fx', 'fy', 'fr', 'dx', 'dy', 'rotate', 'textlength', 'lengthadjust',
  // 呈现
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-miterlimit', 'opacity', 'color', 'visibility', 'display', 'overflow',
  'vector-effect', 'paint-order', 'shape-rendering', 'text-rendering', 'image-rendering',
  'clip-path', 'clip-rule', 'mask', 'color-interpolation', 'isolation',
  'stop-color', 'stop-opacity',
  // 文本
  'text-anchor', 'dominant-baseline', 'alignment-baseline', 'baseline-shift',
  'font-family', 'font-size', 'font-size-adjust', 'font-weight', 'font-style', 'font-variant',
  'letter-spacing', 'word-spacing', 'text-decoration', 'writing-mode', 'direction',
  'unicode-bidi', 'white-space',
  // 渐变 / 裁剪 / 图案 / 标记
  'gradientunits', 'gradienttransform', 'spreadmethod', 'offset',
  'clippathunits', 'maskunits', 'maskcontentunits',
  'patternunits', 'patterncontentunits', 'patterntransform',
  'marker-start', 'marker-mid', 'marker-end', 'markerwidth', 'markerheight',
  'markerunits', 'refx', 'refy', 'orient',
  // 内部引用
  'href', 'xlink:href',
];

/** 这些标签即使被解析出来，也不得保留其任何内容。 */
const FORBID_CONTENT_TAGS: readonly string[] = [
  'script', 'style', 'a', 'foreignobject', 'iframe', 'object', 'embed', 'noscript', 'template',
  'textarea', 'select', 'form', 'audio', 'video', 'canvas', 'math',
];

/**
 * DOMPurify 对所有非 URI-safe 属性值都会套用这条协议检查：值不得以 `协议:` 开头
 * （如 http: / https: / javascript: / vbscript: / data: / file:）；普通数字、颜色、路径、
 * `url(#id)`、`#fragment` 等无协议值都能通过。href / xlink:href 与 url() 另有更严格的
 * hook 限制（只允许内部 #id），外部资源不会保留。
 */
const ALLOWED_SVG_URI = /^(?:[^a-z]|[a-z][a-z0-9+.\-]*(?:[^a-z0-9+.\-:]|$))/i;

/** 合法 id：字母或下划线开头，后续字母 / 数字 / _ . : -，最多 64 字符（防 DOM clobbering 与怪异选择器）。 */
const SVG_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;

/** 内部引用值：`#` + 合法 id。 */
const SVG_INTERNAL_REF_PATTERN = /^#[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;

/** 合法的内部 url() 函数：url(#id)、url('#id')、url("#id")，忽略大小写与内部空白。 */
const SAFE_URL_FUNCTION = /url\s*\(\s*(['"]?)#[A-Za-z_][A-Za-z0-9_.:-]{0,63}\1\s*\)/gi;

/** 属性值里出现即拒绝的危险片段（小写比较）。 */
const DANGEROUS_VALUE_FRAGMENTS: readonly string[] = ['javascript:', 'vbscript:', 'data:text/html'];

/**
 * 检查一个属性的值是否安全：
 * - 拒绝控制字符、反斜杠、尖括号（避免 CSS / 标记逃逸）；
 * - 拒绝 javascript: / vbscript: / data:text/html；
 * - 去掉所有合法 `url(#内部id)` 后不得再残留任何 url(（禁止外部资源引用）；
 * - 其它圆括号（例如 transform="translate(5 5) rotate(10)"）本身无害：style 属性与
 *   脚本 / 事件属性都已由白名单排除，保留它们才能真正支持用户编辑变换。
 */
function isSafeSvgAttributeValue(value: string): boolean {
  if (/[\u0000-\u001f\u007f\\<>]/.test(value)) return false;
  const lower = value.toLowerCase();
  for (const fragment of DANGEROUS_VALUE_FRAGMENTS) {
    if (lower.includes(fragment)) return false;
  }
  const withoutLocalUrls = value.replace(SAFE_URL_FUNCTION, '');
  if (/url\s*\(/i.test(withoutLocalUrls)) return false;
  return true;
}

/**
 * DOMPurify 配置：显式标签 / 属性白名单 + 严格 URI 规则。
 * - 标签只允许 SVG 几何 / 文本 / 渐变 / 裁剪 / 内部引用子集；
 * - 属性白名单不含 style / class / data-* / name，从源头上排除所有 on* 事件属性；
 * - ALLOW_DATA_ATTR / ALLOW_ARIA_ATTR 关闭；
 * - KEEP_CONTENT=true：允许的 <text> / <tspan> / <title> / <desc> 保留文本内容；
 *   FORBID_CONTENTS 里列出的 script / style / foreignObject 等被移除时连同内容一起丢弃；
 * - ALLOWED_URI_REGEXP 拒绝一切带协议的属性值；href / xlink:href 再由 hook 精确限制为内部 id。
 */
const DOMPURIFY_CONFIG: Config = {
  ALLOWED_TAGS: [...ALLOWED_SVG_TAGS],
  ALLOWED_ATTR: [...ALLOWED_SVG_ATTRS],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  KEEP_CONTENT: true,
  ALLOWED_URI_REGEXP: ALLOWED_SVG_URI,
  ADD_FORBID_CONTENTS: [...FORBID_CONTENT_TAGS],
  // 保留 xmlns 等命名空间声明（DOMPurify 按 URI 规则检查，这里显式声明为安全属性）。
  ADD_URI_SAFE_ATTR: ['xmlns', 'xmlns:xlink', 'viewbox', 'preserveaspectratio'],
};

type Purifier = typeof DOMPurify;

/** 按 window 绑定并已安装本模块 hooks 的独立实例（不与 markdown.ts 共用默认实例，避免 hooks 互相干扰）。 */
let shapePurifier: Purifier | null = null;
let shapePurifierWindow: Window | null = null;

function createWindowPurifier(win: Window): Purifier {
  // DOMPurify 默认导出在运行时是可调用工厂（官方在 Node 里显式传 window 的用法），
  // 类型声明只暴露实例方法，因此这里做一次显式类型断言。
  const factory = DOMPurify as unknown as (root: Window) => Purifier;
  return factory(win);
}

/** 安装本模块的属性钩子：id / 内部引用 / 危险值 / url() 的窄范围加固。 */
function installHooks(purifier: Purifier): void {
  purifier.addHook('uponSanitizeAttribute', (_node, data) => {
    const attrName = data.attrName.toLowerCase();
    // 事件属性一律移除（即使白名单意外放行也不保留）。
    if (attrName.startsWith('on')) {
      data.keepAttr = false;
      return;
    }
    // 内联样式、类名一律不保留（内嵌 <style> 也已禁用）。
    if (attrName === 'style' || attrName === 'class') {
      data.keepAttr = false;
      return;
    }
    // id 只保留安全字符集（渐变 / 裁剪引用用得到）。
    if (attrName === 'id') {
      if (!SVG_ID_PATTERN.test(data.attrValue.trim())) data.keepAttr = false;
      return;
    }
    // href / xlink:href 只允许内部 #id 引用，禁止一切外部资源 / 脚本协议。
    if (attrName === 'href' || attrName === 'xlink:href') {
      if (!SVG_INTERNAL_REF_PATTERN.test(data.attrValue.trim())) data.keepAttr = false;
      return;
    }
    // 通用值检查：禁危险协议 / 控制字符 / 非内部 url()。
    if (!isSafeSvgAttributeValue(data.attrValue)) {
      data.keepAttr = false;
    }
  });
}

/**
 * 取得可用的净化器：没有 DOM 时抛错（绝不返回未净化内容）。
 * 每次按当前 window 创建独立实例并缓存，避免与 markdown.ts 的全局 hooks 相互影响。
 */
function getPurifier(): Purifier {
  if (typeof window === 'undefined' || !window || !window.document) {
    throw new Error(
      'sanitizeShapeSvg 需要 DOM 环境：请在浏览器 / Electron 渲染进程中调用，或在 Node 测试里先配置 jsdom 的 window 与 document。',
    );
  }
  if (shapePurifier !== null && shapePurifierWindow === window) return shapePurifier;
  const purifier = createWindowPurifier(window);
  if (!purifier.isSupported) {
    throw new Error('DOMPurify 初始化失败：当前环境缺少可用的 DOM。');
  }
  installHooks(purifier);
  shapePurifier = purifier;
  shapePurifierWindow = window;
  return purifier;
}

/**
 * 净化用户编辑的自定义 SVG 源码，返回可直接 innerHTML 的安全字符串。
 * - 仅允许 SVG 相关标签 / 属性（见白名单）；script、foreignObject、iframe、object、embed、
 *   style 等连同内容移除；所有 on* 事件属性、style / class 移除；
 *   javascript: / vbscript: / data:text/html 等协议移除；href / xlink:href 仅允许内部 #id；
 *   外部 http(s) 资源与外部 url() 引用移除；
 * - 非字符串 / 空串 / 全空白 / 超过 SHAPE_SVG_MAX_LENGTH → 返回 ''；
 * - 源码本身必须以 svg 根开始（允许 BOM / 空白 / XML 声明 / 注释 / DOCTYPE 前导）；
 *   纯片段、文本包裹或其它元素包裹的 svg 一律拒绝；
 * - 输出必须以 `<svg` 开头并以 `</svg>`（或自闭合 `<svg ... />`）结尾，否则返回 ''；
 * - 无 DOM 时抛错；不修改输入。
 */
export function sanitizeShapeSvg(source: string): string {
  if (typeof source !== 'string') return '';
  if (source.trim() === '' || source.length > SHAPE_SVG_MAX_LENGTH) return '';
  // 源码本身必须以 svg 根开始，避免 DOMPurify 提升子节点后把包裹内容变成合法根。
  if (!hasSvgRootTag(source)) return '';
  const purifier = getPurifier();
  const cleaned = purifier.sanitize(source, DOMPURIFY_CONFIG);
  const output = typeof cleaned === 'string' ? cleaned.trim() : '';
  if (!/^<svg(?=[\s/>])/i.test(output)) return '';
  if (!/<\/svg\s*>$/.test(output) && !/\/\s*>$/.test(output)) return '';
  return output;
}
