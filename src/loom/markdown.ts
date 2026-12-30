/**
 * GraphCraft —— Markdown + 内嵌 HTML 的渲染与净化（薄封装）。
 *
 * 渲染：marked（GFM、段内换行转 <br>，默认透传内嵌 HTML）。
 * 净化：DOMPurify（浏览器 / Electron 渲染进程直接可用；Node 单测里先准备 jsdom 的
 * window/document，再加载本模块）。HTML 的标签、属性、协议净化全部交给 DOMPurify，
 * 本文件只做白名单配置与几个官方 hook 的窄范围加固：
 *   1. style 属性：DOMPurify 默认不会清理 CSS 值，这里用声明/属性白名单收紧
 *      （拒绝 url(、expression、javascript:、@import、反斜杠转义等向量）；
 *   2. img src 的 data: URI：仅放行 png/jpeg/gif/webp 的 base64 位图；
 *   3. 任务列表复选框：只保留 type=checkbox 且 disabled 的 input；
 *   4. target="_blank" 时补 rel="noopener noreferrer"。
 *
 * 模块顶层不访问 DOM：在没有 window 的 Node 环境里 import 不会崩溃；此时调用
 * renderMarkdown 会抛错（拒绝返回未经净化的 HTML），而不是静默放行。
 */

import { marked } from 'marked';
import DOMPurify, { type Config } from 'dompurify';

/* -------------------------------------------------------------------------- */
/* 白名单常量                                                                  */
/* -------------------------------------------------------------------------- */

/** 允许出现在输出里的标签：Markdown 生成标签 + 内嵌 HTML 常用标签。 */
const ALLOWED_TAGS: string[] = [
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'bdi', 'bdo', 'blockquote', 'br',
  'caption', 'center', 'cite', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em',
  'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre',
  'q', 's', 'samp', 'section', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'var', 'wbr',
];

/**
 * 允许出现在输出里的属性。不含 id / name（防 DOM clobbering）、不含任何 on* 事件属性；
 * 也不含 class：内嵌 HTML 不能借用应用全局 CSS 类伪造菜单 / 遮挡层等 UI（marked 生成的
 * code 的 language-* class 一并剥离，这是有意的安全取舍）。
 */
const ALLOWED_ATTR: string[] = [
  'align', 'alt', 'border', 'cellpadding', 'cellspacing', 'checked', 'color',
  'colspan', 'datetime', 'dir', 'disabled', 'face', 'height', 'href', 'lang', 'open', 'rel',
  'reversed', 'rowspan', 'size', 'src', 'start', 'style', 'target', 'title', 'type', 'valign',
  'width',
];

/** 这些属性只对指定标签生效；出现在其他标签上时丢弃。 */
const TAG_RESTRICTED_ATTRS = new Map<string, readonly string[]>([
  ['href', ['A']],
  ['target', ['A']],
  ['rel', ['A']],
  ['src', ['IMG']],
  ['alt', ['IMG']],
  ['type', ['OL', 'INPUT']],
  ['checked', ['INPUT']],
  ['disabled', ['INPUT']],
  ['open', ['DETAILS']],
  ['start', ['OL']],
  ['reversed', ['OL']],
  ['colspan', ['TD', 'TH']],
  ['rowspan', ['TD', 'TH']],
  ['datetime', ['TIME']],
  ['color', ['FONT']],
  ['face', ['FONT']],
  ['size', ['FONT']],
  ['border', ['TABLE']],
  ['cellpadding', ['TABLE']],
  ['cellspacing', ['TABLE']],
  ['valign', ['TD', 'TH', 'TR', 'THEAD', 'TBODY', 'TFOOT']],
]);

/**
 * 不在白名单里的标签，DOMPurify 默认会保留其文本内容（KEEP_CONTENT 开启，文本节点也需要）；
 * 这里让表单 / 嵌入类标签连同内容一起消失，避免按钮文字、表单控件内容等残留。
 */
const FORBID_CONTENT_EXTRA_TAGS: string[] = [
  'form', 'button', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'fieldset',
  'label', 'legend', 'output', 'object', 'embed', 'applet',
];

/**
 * 允许的链接/资源协议：http、https、mailto、tel，以及无协议（相对路径、#、//）。
 * DOMPurify 默认还会放行 ftp/callto/sms 等协议，这里收紧。data: 不在正则里，
 * 仅由 DOMPurify 的 DATA_URI_TAGS 机制对 img src 放开（再见下面的 hook 收紧类型）。
 */
const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

/** DOMPurify 配置：使用显式标签/属性白名单，而不是默认 HTML profile。 */
const DOMPURIFY_CONFIG: Config = {
  ALLOWED_TAGS,
  ALLOWED_ATTR,
  ALLOW_DATA_ATTR: false,
  ADD_FORBID_CONTENTS: FORBID_CONTENT_EXTRA_TAGS,
  ALLOWED_URI_REGEXP,
};

/* -------------------------------------------------------------------------- */
/* style 属性加固（DOMPurify 默认不解析 CSS 值）                               */
/* -------------------------------------------------------------------------- */

/** 允许保留的 CSS 属性名。 */
const SAFE_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  'color', 'background-color', 'background', 'font-size', 'font-weight', 'font-style',
  'font-family', 'font-variant', 'text-decoration', 'text-align', 'text-indent', 'text-shadow',
  'text-transform', 'line-height', 'letter-spacing', 'word-spacing', 'word-break',
  'overflow-wrap', 'white-space', 'vertical-align', 'width', 'height', 'max-width', 'min-width',
  'max-height', 'min-height', 'margin', 'margin-top', 'margin-right', 'margin-bottom',
  'margin-left', 'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
  'border-color', 'border-style', 'border-width', 'border-collapse', 'opacity', 'box-shadow',
]);

/** 允许出现在 CSS 值里的函数名（颜色、渐变、长度计算）；不要放开 image-set / var 等。 */
const SAFE_CSS_FUNCTIONS: ReadonlySet<string> = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'calc', 'min', 'max', 'clamp', 'linear-gradient',
  'radial-gradient', 'conic-gradient', 'repeating-linear-gradient', 'repeating-radial-gradient',
]);

/** CSS 值里一旦出现即整条声明丢弃的片段。 */
const FORBIDDEN_CSS_FRAGMENTS: readonly string[] = [
  'url(', 'expression', 'javascript', 'vbscript', '@import', 'behavior', 'binding', '\\', '<',
  '>', '/*', '*/',
];

/** CSS 值允许的字符集合：不含冒号、分号、@、反斜杠、花括号、尖括号、反引号等。 */
const SAFE_CSS_VALUE_CHARS = /^[#a-zA-Z0-9\s.,%()+\-_'"*/!]+$/;

const MAX_STYLE_DECLARATIONS = 32;
const MAX_STYLE_VALUE_LENGTH = 200;

/** 校验单个 CSS 值：字符集 + 危险片段 + 函数名白名单 + 括号配对。 */
function isSafeCssValue(value: string): boolean {
  if (value.length === 0 || value.length > MAX_STYLE_VALUE_LENGTH) return false;
  if (!SAFE_CSS_VALUE_CHARS.test(value)) return false;
  const lower = value.toLowerCase();
  for (const fragment of FORBIDDEN_CSS_FRAGMENTS) {
    if (lower.includes(fragment)) return false;
  }
  // 逐个检查函数调用（如 rgb(、calc(、url(、image-set(），只允许安全白名单里的函数。
  let index = lower.indexOf('(');
  while (index !== -1) {
    let start = index - 1;
    while (start >= 0) {
      const code = lower.charCodeAt(start);
      if ((code >= 97 && code <= 122) || code === 45) start -= 1;
      else break;
    }
    const fnName = lower.slice(start + 1, index);
    if (!SAFE_CSS_FUNCTIONS.has(fnName)) return false;
    index = lower.indexOf('(', index + 1);
  }
  // 括号必须配对。
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

/**
 * 把 style 属性值拆成声明，按属性白名单与值校验重新拼接。
 * 返回 null 表示没有任何安全声明（调用方应删除整个 style 属性）。
 */
function cleanStyleAttribute(raw: string): string | null {
  const kept: string[] = [];
  const declarations = raw.split(';');
  for (let i = 0; i < declarations.length && kept.length < MAX_STYLE_DECLARATIONS; i += 1) {
    const declaration = declarations[i];
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const prop = declaration.slice(0, colon).trim().toLowerCase();
    let value = declaration.slice(colon + 1).trim();
    if (!SAFE_STYLE_PROPERTIES.has(prop) || value.length === 0 || value.length > MAX_STYLE_VALUE_LENGTH) continue;
    // 去掉 !important（不影响安全性，避免它干扰后续的值展示）。
    if (value.toLowerCase().endsWith('!important')) {
      value = value.slice(0, -'!important'.length).trim();
    }
    if (!isSafeCssValue(value)) continue;
    kept.push(prop + ': ' + value);
  }
  return kept.length > 0 ? kept.join('; ') : null;
}

/* -------------------------------------------------------------------------- */
/* img src 的 data: URI 加固                                                   */
/* -------------------------------------------------------------------------- */

/** 允许的位图 data: URI 前缀（小写比较）。 */
const ALLOWED_IMAGE_DATA_URI_PREFIXES: readonly string[] = [
  'data:image/png;base64,',
  'data:image/jpeg;base64,',
  'data:image/jpg;base64,',
  'data:image/gif;base64,',
  'data:image/webp;base64,',
];

/**
 * DOMPurify 默认对 img 的 data: 一律放行（含 image/svg+xml）。这里收紧为
 * png/jpeg/gif/webp 的 base64 位图；非 base64 载荷或非白名单位图直接拒绝。
 * 非 data: 开头的值交给 DOMPurify 的协议检查。
 */
function isAllowedImageDataUri(value: string): boolean {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('data:')) return true;
  let prefixOk = false;
  for (const prefix of ALLOWED_IMAGE_DATA_URI_PREFIXES) {
    if (lower.startsWith(prefix)) {
      prefixOk = true;
      break;
    }
  }
  if (!prefixOk) return false;
  const payload = trimmed.slice(trimmed.indexOf(',') + 1);
  if (payload.length === 0) return false;
  for (let i = 0; i < payload.length; i += 1) {
    const code = payload.charCodeAt(i);
    const isBase64 = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57) || code === 43 || code === 47 || code === 61;
    if (!isBase64) return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* DOMPurify 实例与 hooks                                                     */
/* -------------------------------------------------------------------------- */

type Purifier = typeof DOMPurify;

/** 已经注册过 hooks 的实例（默认实例或按 window 绑定的实例），避免重复注册。 */
const hookedPurifiers = new WeakSet<object>();

/** 模块在没有 DOM 时先加载时，默认实例不可用；这里缓存按当前 window 绑定的实例。 */
let fallbackPurifier: Purifier | null = null;
let fallbackWindow: Window | null = null;

/** 给指定 DOMPurify 实例安装窄范围加固 hooks。 */
function installHooks(purifier: Purifier): void {
  purifier.addHook('uponSanitizeAttribute', (node, data) => {
    const tag = node.nodeName.toUpperCase();
    const attrName = data.attrName.toLowerCase();

    // 按标签限制属性，比如 href 只留在 a 上、type 只留在 ol/input 上。
    const restrictedTags = TAG_RESTRICTED_ATTRS.get(attrName);
    if (restrictedTags && restrictedTags.indexOf(tag) === -1) {
      data.keepAttr = false;
      return;
    }

    if (attrName === 'style') {
      const cleaned = cleanStyleAttribute(data.attrValue);
      if (cleaned === null) data.keepAttr = false;
      else data.attrValue = cleaned;
      return;
    }

    if (attrName === 'src' && tag === 'IMG' && data.attrValue.trim().toLowerCase().startsWith('data:')) {
      if (!isAllowedImageDataUri(data.attrValue)) data.keepAttr = false;
    }
  });

  // 只保留任务列表的禁用复选框；普通 input（text/password/...）整体移除。
  purifier.addHook('afterSanitizeElements', (node) => {
    if (node.nodeName.toUpperCase() !== 'INPUT') return;
    // 这个 hook 的类型签名把参数声明为 Node（元素节点与文本节点共用）；INPUT 一定是元素节点。
    const input = node as Element;
    const type = input.getAttribute('type');
    if (type === null || type.toLowerCase() !== 'checkbox' || !input.hasAttribute('disabled')) {
      input.remove();
    }
  });

  // 新窗口打开外链时补 rel，避免 reverse tabnabbing。
  purifier.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName.toUpperCase() === 'A' && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

/** 读取当前可用的 DOM window；不存在时返回 null（不直接访问 document 以外的 DOM）。 */
function currentDomWindow(): Window | null {
  if (typeof window === 'undefined' || !window || !window.document) return null;
  return window;
}

/** 按指定 window 创建 DOMPurify 实例（模块在无 DOM 环境下先加载时的兜底）。 */
function createWindowPurifier(win: Window): Purifier {
  // DOMPurify 的默认导出在运行时是可调用工厂（官方在 Node 中显式传 window 的用法），
  // 但类型声明只暴露了实例方法，因此这里做一次显式的类型断言。
  const factory = DOMPurify as unknown as (root: Window) => Purifier;
  return factory(win);
}

/** 取得当前可用的净化器；没有 DOM 时抛错，绝不返回未净化内容。 */
function getPurifier(): Purifier {
  const win = currentDomWindow();
  if (win === null) {
    throw new Error(
      'renderMarkdown 需要 DOM 环境：请在浏览器 / Electron 渲染进程中调用，或在 Node 测试里先配置 jsdom 的 window 与 document。',
    );
  }
  let purifier: Purifier;
  if (DOMPurify.isSupported) {
    purifier = DOMPurify;
  } else if (fallbackPurifier !== null && fallbackWindow === win) {
    purifier = fallbackPurifier;
  } else {
    purifier = createWindowPurifier(win);
    fallbackPurifier = purifier;
    fallbackWindow = win;
  }
  if (!purifier.isSupported) {
    throw new Error('DOMPurify 初始化失败：当前环境缺少可用的 DOM。');
  }
  if (!hookedPurifiers.has(purifier)) {
    installHooks(purifier);
    hookedPurifiers.add(purifier);
  }
  return purifier;
}

/* -------------------------------------------------------------------------- */
/* 对外 API                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * 把 Markdown 源码（可含内嵌 HTML 标签）渲染为已净化的 HTML 字符串。
 *
 * 纯函数；同一输入得到同一输出。空字符串返回空字符串；非字符串输入（运行时兜底）也返回空字符串。
 * 需要可用的 DOM（浏览器 / Electron 渲染进程，或测试里的 jsdom）；没有 DOM 时抛错。
 */
export function renderMarkdown(source: string): string {
  if (typeof source !== 'string' || source.length === 0) return '';
  const purifier = getPurifier();
  const rawHtml = marked.parse(source, { async: false, gfm: true, breaks: true });
  const html = typeof rawHtml === 'string' ? rawHtml : String(rawHtml);
  return purifier.sanitize(html, DOMPURIFY_CONFIG);
}
