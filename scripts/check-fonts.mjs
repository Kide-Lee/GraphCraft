#!/usr/bin/env node
/**
 * 四字号守卫（零依赖，不需要 stylelint / 浏览器 / Electron）。
 *
 * 规则：
 *  1. CSS 只允许四种字号：var(--gc-font-title|subtitle|body|hint)。
 *     拒绝 px / rem / em / % / calc() / clamp() / 0 / inherit / 未知 var 等一切其它写法。
 *  2. 禁止 font 简写（font: ... 会顺带设置字号）。
 *  3. 四个 --gc-font-* 变量只允许在 src/styles/tokens.css 定义一次，数值必须与
 *     src/loom/typography.ts 的 FONT_SIZES 一致；其它 CSS 重新定义同样拦截。
 *  4. TS/TSX 内联字号（fontSize / 'font-size'）只允许引用四个 token 或 FONT_SIZES 常量；
 *     字符串里的 font-size: ... 同样校验；font: 简写一律禁止。
 *  5. Canvas 导出（src/loom/png.ts）的 font(...) 只接受语义角色，ctx.font 只允许
 *     来自 fontSpec 或 font(...)；不得出现数字字号字面量。
 *
 * 用法：
 *   node scripts/check-fonts.mjs           扫描 src，失败退出码 1
 * 测试：
 *   node tests/font-sizes.mjs              含负例自测 + 真实仓库扫描
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..');
export const TOKENS_FILE = 'src/styles/tokens.css';
export const TYPOGRAPHY_FILE = 'src/loom/typography.ts';
export const PNG_FILE = 'src/loom/png.ts';

export const FONT_ROLES = ['title', 'subtitle', 'body', 'hint'];

/** 与 typography.ts / tokens.css 锁定的四个字号（px）。 */
export const EXPECTED_SIZES = Object.freeze({
  title: 20,
  subtitle: 16,
  body: 13,
  hint: 11,
});

/** 被删除的五类旧样式 + 随字段紧凑化退役的计数/提示类。 */
export const REMOVED_CLASSES = [
  'loom-field-row-footer',
  'loom-char-count',
  'loom-field-localized',
  'loom-switch-label',
  'loom-field-type',
];

const TOKEN_RE = /^--gc-font-(title|subtitle|body|hint)$/;
const ALLOWED_FONT_SIZE_RE = /^var\(\s*--gc-font-(title|subtitle|body|hint)\s*\)$/;
const LENGTH_LIKE_RE =
  /\d+(?:\.\d+)?\s*(?:px|rem|em|%|vw|vh|vmin|vmax|pt|pc|cm|mm|in|q|ch|ex|cap|ic|lh|rlh)\b|(?:calc|clamp|min|max)\(/i;

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function push(violations, file, line, rule, message, snippet) {
  violations.push({ file, line, rule, message, snippet: (snippet ?? '').replace(/\s+/g, ' ').trim() });
}

/** 去掉 CSS 注释但保留换行，保证行号不变。 */
export function stripCssComments(css) {
  let out = '';
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end === -1 ? css.length : end + 2;
      for (let k = i; k < stop; k += 1) out += css[k] === '\n' ? '\n' : ' ';
      i = stop - 1;
    } else {
      out += css[i];
    }
  }
  return out;
}

/**
 * 极简 CSS 声明提取器：按 { } ; 分隔，理解字符串与圆括号，
 * 只返回「属性: 值」声明（选择器、at-rule 前导不算声明）。
 */
export function listCssDeclarations(css) {
  const src = stripCssComments(css);
  const decls = [];
  let buf = '';
  let line = 1;
  let startLine = 0;
  let quote = null;
  let escaped = false;
  let paren = 0;

  const flush = () => {
    const raw = buf.trim();
    buf = '';
    if (!raw) return;
    const colon = raw.indexOf(':');
    if (colon <= 0) return;
    const property = raw.slice(0, colon).trim();
    const value = raw.slice(colon + 1).trim();
    if (!/^[-a-zA-Z_][\w-]*$/.test(property)) return;
    if (raw.startsWith('@')) return;
    decls.push({ property, value, line: startLine || line, raw });
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      buf += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      if (ch === '\n') line += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!buf.trim()) startLine = line;
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = Math.max(0, paren - 1);

    if (paren === 0 && (ch === '{' || ch === '}' || ch === ';')) {
      if (ch === '{') {
        // 前面是选择器 / at-rule 前导，不是声明。
        buf = '';
        startLine = 0;
      } else {
        flush();
        startLine = 0;
      }
      if (ch === '\n') line += 1;
      continue;
    }
    if (buf === '' && !/\s/.test(ch)) startLine = line;
    buf += ch;
    if (ch === '\n') line += 1;
  }
  flush();
  return decls;
}

/** 是否为合法的 CSS 字号变量引用（值，而不是声明）。 */
export function isAllowedFontSizeValue(value) {
  return ALLOWED_FONT_SIZE_RE.test(String(value).trim());
}

/**
 * 校验一份 CSS 文本。
 * @param {string} css
 * @param {string} file 仓库相对路径（POSIX 分隔）
 * @returns {{file:string,line:number,rule:string,message:string,snippet:string}[]}
 */
export function checkCss(css, file = 'fixture.css') {
  const rel = file.replaceAll('\\', '/');
  const violations = [];
  const tokenCounts = new Map();

  for (const decl of listCssDeclarations(css)) {
    const property = decl.property.toLowerCase();
    const rawProp = property.replace(/^[*_]+/, '');

    if (rawProp === 'font-size') {
      if (!isAllowedFontSizeValue(decl.value)) {
        push(
          violations,
          rel,
          decl.line,
          'font-size',
          `font-size 只能写 var(--gc-font-title|subtitle|body|hint)，实际为「${decl.value}」`,
          decl.raw,
        );
      }
      continue;
    }

    if (rawProp === 'font') {
      push(
        violations,
        rel,
        decl.line,
        'font-shorthand',
        `禁止 font 简写（会顺带设置字号），实际为「${decl.value}」；请拆成 font-family / font-weight 并单独用 var(--gc-font-*)`,
        decl.raw,
      );
      continue;
    }

    if (property.startsWith('--')) {
      const token = TOKEN_RE.exec(property);
      if (token) {
        const name = token[1];
        tokenCounts.set(name, (tokenCounts.get(name) ?? 0) + 1);
        if (rel !== TOKENS_FILE) {
          push(
            violations,
            rel,
            decl.line,
            'token-redefinition',
            `字号变量 ${property} 只允许在 ${TOKENS_FILE} 定义，禁止在其它文件覆盖`,
            decl.raw,
          );
        } else if (decl.value.replace(/\s+/g, '') !== `${EXPECTED_SIZES[name]}px`) {
          push(
            violations,
            rel,
            decl.line,
            'token-value',
            `${property} 必须等于 ${EXPECTED_SIZES[name]}px（与 src/loom/typography.ts 的 FONT_SIZES.${name} 一致），实际为「${decl.value}」`,
            decl.raw,
          );
        }
      } else if (/font/i.test(property) && LENGTH_LIKE_RE.test(decl.value)) {
        push(
          violations,
          rel,
          decl.line,
          'font-custom-property',
          `自定义属性 ${property} 疑似字号绕过（含长度/函数值「${decl.value}」）；字号只能使用四个 --gc-font-* 变量`,
          decl.raw,
        );
      }
    }
  }

  if (rel === TOKENS_FILE) {
    for (const [name, count] of tokenCounts) {
      if (count > 1) {
        push(violations, rel, 1, 'token-duplicate', `字号变量 --gc-font-${name} 被定义了 ${count} 次，只允许定义一次`, '');
      }
    }
  }

  return violations;
}

/** 校验 tokens.css 是否完整定义了四个字号变量。 */
export function checkTokenCompleteness(css, file = TOKENS_FILE) {
  const rel = file.replaceAll('\\', '/');
  const violations = [];
  const found = new Set();
  for (const decl of listCssDeclarations(css)) {
    const match = TOKEN_RE.exec(decl.property.toLowerCase());
    if (match) found.add(match[1]);
  }
  for (const role of FONT_ROLES) {
    if (!found.has(role)) {
      push(violations, rel, 1, 'token-missing', `缺少字号变量 --gc-font-${role}（应定义 ${EXPECTED_SIZES[role]}px）`, '');
    }
  }
  return violations;
}

/** 校验 typography.ts 的 FONT_SIZES 只含四个角色且数值锁定。 */
export function checkTypographySource(text, file = TYPOGRAPHY_FILE) {
  const rel = file.replaceAll('\\', '/');
  const violations = [];
  const match = /export\s+const\s+FONT_SIZES\b[^=]*=\s*(?:Object\.freeze\s*\(\s*)?\{([\s\S]*?)\}/.exec(text);
  if (!match) {
    push(violations, rel, 1, 'typography-source', '找不到 `export const FONT_SIZES = { ... }` 定义', '');
    return violations;
  }
  const body = match[1];
  const baseLine = lineOf(text, match.index);
  const seen = new Map();
  const entryRe = /([A-Za-z_][\w]*)\s*:\s*([^,\n}]+)/g;
  let entry;
  while ((entry = entryRe.exec(body))) {
    const key = entry[1];
    const rawValue = entry[2].trim();
    const line = baseLine + (body.slice(0, entry.index).match(/\n/g)?.length ?? 0);
    if (seen.has(key)) {
      push(violations, rel, line, 'typography-duplicate', `FONT_SIZES.${key} 重复定义`, entry[0]);
      continue;
    }
    seen.set(key, rawValue);
    if (!FONT_ROLES.includes(key)) {
      push(violations, rel, line, 'typography-extra-role', `FONT_SIZES 只允许 title/subtitle/body/hint 四个角色，出现了「${key}」`, entry[0]);
      continue;
    }
    if (!/^\d+(?:\.\d+)?$/.test(rawValue)) {
      push(violations, rel, line, 'typography-value', `FONT_SIZES.${key} 必须是纯数字（px），实际为「${rawValue}」`, entry[0]);
      continue;
    }
    if (Number(rawValue) !== EXPECTED_SIZES[key]) {
      push(
        violations,
        rel,
        line,
        'typography-value',
        `FONT_SIZES.${key} 必须为 ${EXPECTED_SIZES[key]}，实际为 ${rawValue}；若确需改字号，请同步 tokens.css 与本守卫的 EXPECTED_SIZES`,
        entry[0],
      );
    }
  }
  for (const role of FONT_ROLES) {
    if (!seen.has(role)) {
      push(violations, rel, 1, 'typography-missing', `FONT_SIZES 缺少角色 ${role}`, '');
    }
  }
  const values = [...seen.values()].map(Number);
  if (new Set(values).size !== values.length) {
    push(violations, rel, 1, 'typography-distinct', 'FONT_SIZES 四个角色的数值必须互不相同（四种字号）', '');
  }
  return violations;
}

/** 读取从 start 开始的 JS 表达式（用于 fontSize: <expr> / fontSize={<expr>}）。 */
function readExpression(src, start) {
  let i = start;
  while (i < src.length && /\s/.test(src[i])) i += 1;
  let out = '';
  let quote = null;
  let escaped = false;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  const initialBrace = src[i] === '{';
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') {
      if (paren === 0) break;
      paren -= 1;
    } else if (ch === '[') bracket += 1;
    else if (ch === ']') {
      if (bracket === 0) break;
      bracket -= 1;
    } else if (ch === '{') brace += 1;
    else if (ch === '}') {
      if (brace === 0) break;
      brace -= 1;
      if (initialBrace && brace === 0) {
        out += ch;
        break;
      }
    }
    if (paren === 0 && bracket === 0 && brace === 0 && (ch === ',' || ch === ';' || ch === '\n')) break;
    out += ch;
  }
  return { expr: out.trim(), end: i };
}

/** TS/TSX 内联字号允许的表达式。 */
export function isAllowedInlineFontSize(expr) {
  let value = String(expr).trim().replace(/;$/, '').trim();
  if (value.startsWith('{') && value.endsWith('}')) value = value.slice(1, -1).trim();
  if (/^['"]var\(--gc-font-(title|subtitle|body|hint)\)['"]$/.test(value)) return true;
  if (/^(?:FONT_SIZE_TOKENS|FONT_SIZES)\.(title|subtitle|body|hint)$/.test(value)) return true;
  if (/^cssFontSize\(\s*['"](title|subtitle|body|hint)['"]\s*\)$/.test(value)) return true;
  return false;
}

function readRawCssValue(src, start) {
  let i = start;
  while (i < src.length && /[ \t]/.test(src[i])) i += 1;
  let out = '';
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === ';' || ch === '\n' || ch === '\r' || ch === "'" || ch === '"' || ch === '`' || ch === '}' || ch === '{') break;
    out += ch;
  }
  return { value: out.trim(), end: i };
}

const INLINE_PROP_PATTERNS = [
  /(?<![A-Za-z0-9_$])['"]?fontSize['"]?\s*[:=](?!=)\s*/g,
  /\[\s*['"]fontSize['"]\s*\]\s*=\s*/g,
  /\[\s*(['"])fontSize\1\s*\]\s*:\s*/g,
  /(['"])font-size\1\s*:\s*/g,
];

/**
 * 校验一份 TS/TSX 文本中的内联字号与 font 简写。
 * @param {string} text
 * @param {string} file 仓库相对路径（POSIX 分隔）
 */
export function checkCode(text, file = 'fixture.tsx') {
  const rel = file.replaceAll('\\', '/');
  const violations = [];

  // 1) fontSize / 'font-size' 属性
  for (const pattern of INLINE_PROP_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const { expr } = readExpression(text, match.index + match[0].length);
      if (!isAllowedInlineFontSize(expr)) {
        push(
          violations,
          rel,
          lineOf(text, match.index),
          'inline-font-size',
          `内联字号只能引用 var(--gc-font-title|subtitle|body|hint)、FONT_SIZE_TOKENS.*、FONT_SIZES.* 或 cssFontSize(...)，实际为「${expr || '(空)'}」`,
          text.slice(match.index, Math.min(text.length, match.index + match[0].length + expr.length)),
        );
      }
    }
  }

  // 1b) style.setProperty('font-size', ...)：视作内联字号，只允许 token / 常量
  const setPropertyRe = /(?<![\w$])setProperty\(\s*(['"])font-size\1\s*,\s*/g;
  let setProp;
  while ((setProp = setPropertyRe.exec(text))) {
    const { expr, end } = readExpression(text, setProp.index + setProp[0].length);
    if (!isAllowedInlineFontSize(expr)) {
      push(
        violations,
        rel,
        lineOf(text, setProp.index),
        'inline-font-size',
        `setProperty('font-size', ...) 只能引用 var(--gc-font-title|subtitle|body|hint)、FONT_SIZE_TOKENS.*、FONT_SIZES.* 或 cssFontSize(...)，实际为「${expr || '(空)'}」`,
        text.slice(setProp.index, Math.min(text.length, end)),
      );
    }
    setPropertyRe.lastIndex = Math.max(setPropertyRe.lastIndex, end);
  }

  // 1c) 内联覆盖四个字号变量：会绕过 tokens.css 的镜像定义，一律禁止
  const tokenOverrideRe = /(['"])?--gc-font-(title|subtitle|body|hint)\1\s*:\s*/g;
  let override;
  while ((override = tokenOverrideRe.exec(text))) {
    const { expr, end } = readExpression(text, override.index + override[0].length);
    push(
      violations,
      rel,
      lineOf(text, override.index),
      'inline-token-redefinition',
      `禁止在 TS/TSX 内联样式或字符串里重新定义 --gc-font-${override[2]}（实际为「${expr || '(空)'}」）；字号变量只能在 ${TOKENS_FILE} 定义`,
      text.slice(override.index, Math.min(text.length, end)),
    );
    tokenOverrideRe.lastIndex = Math.max(tokenOverrideRe.lastIndex, end);
  }

  const tokenSetPropertyRe = /(?<![\w$])setProperty\(\s*(['"])--gc-font-(title|subtitle|body|hint)\1\s*,\s*/g;
  let tokenSetProp;
  while ((tokenSetProp = tokenSetPropertyRe.exec(text))) {
    const { expr, end } = readExpression(text, tokenSetProp.index + tokenSetProp[0].length);
    push(
      violations,
      rel,
      lineOf(text, tokenSetProp.index),
      'inline-token-redefinition',
      `禁止用 setProperty 重新定义 --gc-font-${tokenSetProp[2]}（实际为「${expr || '(空)'}」）；字号变量只能在 ${TOKENS_FILE} 定义`,
      text.slice(tokenSetProp.index, Math.min(text.length, end)),
    );
    tokenSetPropertyRe.lastIndex = Math.max(tokenSetPropertyRe.lastIndex, end);
  }

  // 2) 字符串里的 CSS font-size: ...
  const rawCssRe = /(?<![\w-])font-size\s*:\s*/g;
  let raw;
  while ((raw = rawCssRe.exec(text))) {
    const { value } = readRawCssValue(text, raw.index + raw[0].length);
    if (!isAllowedFontSizeValue(value)) {
      push(
        violations,
        rel,
        lineOf(text, raw.index),
        'inline-css-font-size',
        `字符串中的 font-size 只能写 var(--gc-font-title|subtitle|body|hint)，实际为「${value || '(空)'}」`,
        text.slice(raw.index, Math.min(text.length, raw.index + raw[0].length + value.length)),
      );
    }
  }

  // 2b) SVG / HTML 的 font-size 属性（JSX 或字符串注入）一律禁止，字号必须来自 CSS token。
  const attrRe = /(?<![\w-])font-size\s*=\s*/g;
  let attr;
  while ((attr = attrRe.exec(text))) {
    const { expr } = readExpression(text, attr.index + attr[0].length);
    push(
      violations,
      rel,
      lineOf(text, attr.index),
      'inline-font-attribute',
      `禁止 font-size 属性（实际为「${expr || '(空)'}」）；请用 class + var(--gc-font-*) 或内联 fontSize token`,
      text.slice(attr.index, Math.min(text.length, attr.index + attr[0].length + expr.length)),
    );
  }

  // 3) font 简写
  const shorthandRe = /(?<![\w$.-])['"]?font['"]?\s*:\s*/g;
  let short;
  while ((short = shorthandRe.exec(text))) {
    const { expr } = readExpression(text, short.index + short[0].length);
    push(
      violations,
      rel,
      lineOf(text, short.index),
      'font-shorthand',
      `禁止 font 简写（会顺带设置字号），实际为「${expr || '(空)'}」；请用 fontFamily / fontWeight 等单独属性`,
      text.slice(short.index, Math.min(text.length, short.index + short[0].length + expr.length)),
    );
  }

  return violations;
}

/** 找到与 openIndex 处 `(` 匹配的 `)`，找不到返回文本末尾。 */
function matchingParen(text, openIndex) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

const ROLE_ARG = `(?:['"](?:title|subtitle|body|hint)['"]|FONT_SIZES\\.(?:title|subtitle|body|hint))`;

/** Canvas 导出助手 font(weight, role) 的调用 / ctx.font 赋值守卫。 */
export function checkCanvasFonts(text, file = PNG_FILE) {
  const rel = file.replaceAll('\\', '/');
  const violations = [];

  const callRe = /(?<![\w$.])font\s*\(/g;
  let call;
  while ((call = callRe.exec(text))) {
    const before = text.slice(Math.max(0, call.index - 16), call.index);
    if (/function\s+$/.test(before)) continue;
    const open = call.index + call[0].length - 1;
    const close = matchingParen(text, open);
    const args = text.slice(open + 1, close);
    const ok = new RegExp(`^\\s*\\d{3}\\s*,\\s*${ROLE_ARG}\\s*$`).test(args);
    if (!ok) {
      push(
        violations,
        rel,
        lineOf(text, call.index),
        'canvas-font-call',
        `Canvas 导出 font(...) 只允许 font(500..900, 'title'|'subtitle'|'body'|'hint')，实际为「font(${args.trim()})」；不得写字号数字`,
        text.slice(call.index, close + 1),
      );
    }
  }

  const assignRe = /\.font\s*=\s*/g;
  let assign;
  while ((assign = assignRe.exec(text))) {
    const start = assign.index + assign[0].length;
    const { expr } = readExpression(text, start);
    const ok =
      expr === 'fontSpec' ||
      new RegExp(`^font\\(\\s*\\d{3}\\s*,\\s*${ROLE_ARG}\\s*\\)$`).test(expr);
    if (!ok) {
      push(
        violations,
        rel,
        lineOf(text, assign.index),
        'canvas-font-assign',
        `ctx.font 只允许赋值为 fontSpec 或 font(weight, 'role')，实际为「${expr || '(空)'}」；不得直接拼 px 字号`,
        text.slice(assign.index, Math.min(text.length, start + expr.length)),
      );
    }
  }

  return violations;
}

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (/\.(?:css|ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

/** 扫描真实仓库 src 下的 CSS + TS/TSX。 */
export function scanProject(root = REPO_ROOT) {
  const srcRoot = join(root, 'src');
  const files = walk(srcRoot, []).sort();
  const violations = [];
  const stats = {
    cssFiles: 0,
    codeFiles: 0,
    cssFontSizeDeclarations: 0,
    cssFontSizeTokenRefs: 0,
    inlineFontDeclarations: 0,
    typographyFile: false,
    tokensFile: false,
  };
  const missing = [];

  for (const full of files) {
    const rel = relative(root, full).replaceAll('\\', '/');
    const text = readFileSync(full, 'utf8');
    if (rel.endsWith('.css')) {
      stats.cssFiles += 1;
      for (const decl of listCssDeclarations(text)) {
        if (decl.property.toLowerCase() === 'font-size') {
          stats.cssFontSizeDeclarations += 1;
          if (isAllowedFontSizeValue(decl.value)) stats.cssFontSizeTokenRefs += 1;
        }
      }
      violations.push(...checkCss(text, rel));
      if (rel === TOKENS_FILE) {
        stats.tokensFile = true;
        violations.push(...checkTokenCompleteness(text, rel));
      }
    } else {
      stats.codeFiles += 1;
      if (rel === TYPOGRAPHY_FILE) {
        stats.typographyFile = true;
        violations.push(...checkTypographySource(text, rel));
      }
      // 统计内联字号声明数量（含不合规的，便于测试断言）
      for (const pattern of INLINE_PROP_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(text))) {
          stats.inlineFontDeclarations += 1;
          const { end } = readExpression(text, match.index + match[0].length);
          pattern.lastIndex = Math.max(pattern.lastIndex, end);
        }
      }
      violations.push(...checkCode(text, rel));
      if (rel === PNG_FILE) violations.push(...checkCanvasFonts(text, rel));
    }
  }

  if (!stats.tokensFile && !existsSync(join(root, TOKENS_FILE))) {
    missing.push(TOKENS_FILE);
    push(violations, TOKENS_FILE, 1, 'file-missing', '缺少字号变量文件 tokens.css', '');
  }
  if (!stats.typographyFile && !existsSync(join(root, TYPOGRAPHY_FILE))) {
    missing.push(TYPOGRAPHY_FILE);
    push(violations, TYPOGRAPHY_FILE, 1, 'file-missing', '缺少四字号定义文件 typography.ts', '');
  }

  return { violations, stats, missing };
}

/** 扫描指定目录里是否还残留被删除的类名（CSS 选择器 + TS/TSX 字符串）。 */
export function findRemovedClasses(root = REPO_ROOT) {
  const hits = [];
  const srcRoot = join(root, 'src');
  if (!existsSync(srcRoot)) return hits;
  for (const full of walk(srcRoot, []).sort()) {
    const rel = relative(root, full).replaceAll('\\', '/');
    const text = readFileSync(full, 'utf8');
    for (const cls of REMOVED_CLASSES) {
      if (new RegExp(`(?<![\\w-])${cls}(?![\\w-])`).test(text)) hits.push({ file: rel, cls });
    }
  }
  return hits;
}

function main() {
  const { violations, stats } = scanProject(REPO_ROOT);
  console.log(
    `扫描 ${stats.cssFiles} 个 CSS、${stats.codeFiles} 个 TS/TSX：` +
      `CSS font-size ${stats.cssFontSizeDeclarations} 处（token 引用 ${stats.cssFontSizeTokenRefs} 处），` +
      `TS/TSX 内联字号 ${stats.inlineFontDeclarations} 处。`,
  );
  console.log(`四字号：title=${EXPECTED_SIZES.title}px / subtitle=${EXPECTED_SIZES.subtitle}px / body=${EXPECTED_SIZES.body}px / hint=${EXPECTED_SIZES.hint}px`);
  if (violations.length > 0) {
    console.error(`\n✗ 发现 ${violations.length} 处字号违规：`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] ${v.message}`);
      if (v.snippet) console.error(`      ${v.snippet}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log('✓ 字号守卫通过：全部 CSS / TS / TSX 只使用四个语义字号。');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) main();
