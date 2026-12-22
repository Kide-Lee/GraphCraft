#!/usr/bin/env node
/**
 * 四字号守卫的可执行测试（负例自测 + 真实仓库扫描）。
 *
 * 运行：node tests/font-sizes.mjs
 * 退出码 1 表示守卫漏拦（负例没报错）、误报（正例被拦）、或真实仓库存在字号违规。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPECTED_SIZES,
  FONT_ROLES,
  checkCanvasFonts,
  checkCode,
  checkCss,
  checkTokenCompleteness,
  checkTypographySource,
  findRemovedClasses,
  scanProject,
} from '../scripts/check-fonts.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.message || String(error) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function rules(violations) {
  return violations.map((v) => v.rule);
}

function expectRule(name, violations, rule) {
  assert(
    rules(violations).includes(rule),
    `${name}：期望命中规则 ${rule}，实际为 [${rules(violations).join(', ') || '无违规'}]`,
  );
}

function expectClean(name, violations) {
  assert(
    violations.length === 0,
    `${name} 不应报错，实际命中：${violations.map((v) => `${v.rule}@${v.line} ${v.snippet}`).join('；')}`,
  );
}

/* ── CSS 夹具 ─────────────────────────────────────────────── */

const TOKENS_BODY = [
  '  --gc-font-title: 20px;',
  '  --gc-font-subtitle: 16px;',
  '  --gc-font-body: 13px;',
  '  --gc-font-hint: 11px;',
].join('\n');
const tokensCss = `:root {\n${TOKENS_BODY}\n}\n`;
const TOKENS = 'src/styles/tokens.css';
const typographySource = [
  "export const FONT_ROLES = ['title', 'subtitle', 'body', 'hint'] as const;",
  'export const FONT_SIZES: Readonly<Record<FontRole, number>> = Object.freeze({',
  '  title: 20,',
  '  subtitle: 16,',
  '  body: 13,',
  '  hint: 11,',
  '});',
].join('\n');
const pngSource = [
  "import { FONT_SIZES, type FontRole } from './typography';",
  'function font(weight: number, role: FontRole): string {',
  '  return `${weight} ${FONT_SIZES[role]}px ${FONT_STACK}`;',
  '}',
  'function draw(ctx: CanvasRenderingContext2D, fontSpec: string) {',
  '  ctx.font = fontSpec;',
  "  ctx.font = font(500, 'hint');",
  '}',
  "const a = font(500, 'hint');",
  "const b = font(600, FONT_SIZES.body);",
].join('\n');

/* ── 1. CSS 正例 ──────────────────────────────────────────── */

check('CSS 正例：四个 token 可用在规则、媒体查询与嵌套块中', () => {
  const css = [
    '.a { font-size: var(--gc-font-title); }',
    '.b { font-size: var(--gc-font-subtitle); }',
    '.c { font-size: var(--gc-font-body); }',
    '.d { font-size: var(--gc-font-hint); }',
    '@media (max-width: 640px) { .a { font-size: var(--gc-font-body); } }',
    '.parent { & > .child { font-size: var(--gc-font-hint); } }',
  ].join('\n');
  expectClean('合法 token 引用', checkCss(css, 'fixture.css'));
});

check('CSS 正例：tokens.css 完整定义四个变量（无违规）', () => {
  expectClean('tokens 定义', checkCss(tokensCss, TOKENS));
  expectClean('tokens 完整性', checkTokenCompleteness(tokensCss, TOKENS));
});

check('CSS 正例：注释与字符串里的字号文案不算声明', () => {
  const css = [
    '/* font-size: 12px; font: 600 12px sans-serif; */',
    '.note::before { content: "font-size: 12px"; }',
    '.x { font-family: var(--gc-font-ui); font-weight: 600; line-height: 1.4; }',
    '.y { --layout-width: 240px; }',
  ].join('\n');
  expectClean('注释/字符串/非字号属性', checkCss(css, 'fixture.css'));
});

/* ── 2. CSS 负例：各种绕过都必须被拦 ─────────────────────── */

const CSS_BYPASSES = [
  ['px 字面量', 'font-size: 12px;', 'font-size'],
  ['0', 'font-size: 0;', 'font-size'],
  ['rem', 'font-size: 0.875rem;', 'font-size'],
  ['em', 'font-size: 1.1em;', 'font-size'],
  ['百分比', 'font-size: 90%;', 'font-size'],
  ['calc', 'font-size: calc(12px + 0.2vw);', 'font-size'],
  ['clamp', 'font-size: clamp(12px, 2vw, 16px);', 'font-size'],
  ['旧 --gc-text 变量', 'font-size: var(--gc-text-body);', 'font-size'],
  ['带 fallback 的 token', 'font-size: var(--gc-font-body, 12px);', 'font-size'],
  ['继承关键字', 'font-size: inherit;', 'font-size'],
  ['大写单位', 'font-size: 12PX;', 'font-size'],
  ['未知自定义属性', 'font-size: var(--small);', 'font-size'],
];
for (const [label, decl, rule] of CSS_BYPASSES) {
  check(`CSS 负例：拒绝${label}（${decl}）`, () => {
    expectRule(label, checkCss(`.x {\n  ${decl}\n}`, 'fixture.css'), rule);
  });
}

check('CSS 负例：媒体查询里也不能绕过', () => {
  const css = '@media (max-width: 600px) {\n  .x {\n    font-size: 12px;\n  }\n}\n';
  const violations = checkCss(css, 'fixture.css');
  expectRule('媒体查询像素', violations, 'font-size');
  assert(violations[0].line === 3, `行号应指向媒体查询内声明（期望 3，实际 ${violations[0].line}）`);
});

check('CSS 负例：自定义属性中转也拦（--small + var(--small)）', () => {
  expectRule('自定义属性中转', checkCss('.x { --small: 12px; font-size: var(--small); }', 'fixture.css'), 'font-size');
});

check('CSS 负例：禁止 font 简写（即使值写 token）', () => {
  expectRule('font 简写字面量', checkCss('.x { font: 600 12px/1.4 sans-serif; }', 'fixture.css'), 'font-shorthand');
  expectRule('font 简写 token', checkCss('.x { font: var(--gc-font-body); }', 'fixture.css'), 'font-shorthand');
});

check('CSS 负例：其它文件不得重定义 --gc-font-*', () => {
  const violations = checkCss('.x { --gc-font-body: 13px; }', 'fixture.css');
  expectRule('跨文件重定义', violations, 'token-redefinition');
});

check('CSS 负例：tokens.css 数值必须与 FONT_SIZES 一致，禁止重复', () => {
  const wrong = tokensCss.replace('--gc-font-body: 13px;', '--gc-font-body: 12px;');
  expectRule('token 值漂移', checkCss(wrong, TOKENS), 'token-value');

  const duplicate = tokensCss.replace('--gc-font-hint: 11px;', '--gc-font-hint: 11px;\n  --gc-font-body: 13px;');
  expectRule('token 重复定义', checkCss(duplicate, TOKENS), 'token-duplicate');
});

check('CSS 负例：tokens.css 缺一个字号', () => {
  const missing = tokensCss.replace('  --gc-font-hint: 11px;\n', '');
  expectRule('缺少 hint', checkTokenCompleteness(missing, TOKENS), 'token-missing');
});

check('CSS 负例：伪造第五个字号变量绕过', () => {
  expectRule('tokens 里新增字号变量', checkCss(`${tokensCss}:root { --gc-font-small: 12px; }`, TOKENS), 'font-custom-property');
  expectRule('其它文件新增字号变量', checkCss(':root { --font-size-small: 12px; }', 'fixture.css'), 'font-custom-property');
});

/* ── 3. TS/TSX 正例 ───────────────────────────────────────── */

check('TS/TSX 正例：内联字号只引用 token / 常量 / 辅助函数', () => {
  const code = [
    "const a = { fontSize: 'var(--gc-font-body)' };",
    "const b = { fontSize: \"var(--gc-font-hint)\", 'font-size': 'var(--gc-font-title)' };",
    'const c = { fontSize: FONT_SIZES.subtitle };',
    'const d = { fontSize: FONT_SIZE_TOKENS.body };',
    "const e = { fontSize: cssFontSize('hint') };",
    "const f = <div style={{ fontSize: 'var(--gc-font-body)' }} />;",
    'const g = <text fontSize={FONT_SIZES.body} />;',
    'const h = <text fontSize={cssFontSize(\'title\')} />;',
    'const css = `font-size: var(--gc-font-body);`;',
    "el.style.setProperty('font-size', 'var(--gc-font-body)');",
    "const computed = { ['fontSize']: 'var(--gc-font-hint)' };",
    "const i = { fontFamily: 'Inter', fontWeight: 600, lineHeight: 1.4, fontSizeLabel: '12px' };",
  ].join('\n');
  expectClean('合法 TS/TSX 内联字号', checkCode(code, 'fixture.tsx'));
});

/* ── 4. TS/TSX 负例 ───────────────────────────────────────── */

const INLINE_BYPASSES = [
  ['数字', 'const s = { fontSize: 12 };'],
  ['px 字符串', "const s = { fontSize: '12px' };"],
  ['rem', "const s = { fontSize: '0.875rem' };"],
  ['em', "const s = { fontSize: '1.2em' };"],
  ['百分比', "const s = { fontSize: '90%' };"],
  ['calc', "const s = { fontSize: 'calc(12px + 1vw)' };"],
  ['clamp', "const s = { fontSize: 'clamp(12px, 2vw, 16px)' };"],
  ['旧 --gc-text 变量', "const s = { fontSize: 'var(--gc-text-body)' };"],
  ['带 fallback 的 token', "const s = { fontSize: 'var(--gc-font-body, 12px)' };"],
  ['模板拼接', 'const s = { fontSize: `${FONT_SIZES.body}px` };'],
  ['算术表达式', 'const s = { fontSize: FONT_SIZES.body + 1 };'],
  ['JSX style 对象', 'const s = <div style={{ fontSize: 12 }} />;'],
  ['JSX 数值属性', 'const s = <text fontSize={12} />;'],
  ["JSX 'font-size' 对象键", "const s = { 'font-size': 12 };"],
  ["JSX 'font-size' 字符串值", "const s = { 'font-size': '13px' };"],
  ['下标赋值', "style['fontSize'] = 12;"],
  ['计算键对象字面量', 'const s = { [\'fontSize\']: 12 };'],
  ['setProperty px 字符串', "el.style.setProperty('font-size', '12px');"],
  ['setProperty 模板拼接', 'el.style.setProperty(\'font-size\', `${FONT_SIZES.body}px`);'],
  ['setProperty calc', "el.style.setProperty('font-size', 'calc(1rem + 2px)');"],
];
for (const [label, code] of INLINE_BYPASSES) {
  check(`TS/TSX 负例：拒绝${label}`, () => {
    expectRule(label, checkCode(code, 'fixture.tsx'), 'inline-font-size');
  });
}

check('TS/TSX 负例：禁止内联重定义 --gc-font-* 变量（对象键 / CSS 字符串 / setProperty）', () => {
  expectRule('对象键覆盖', checkCode("const s = { '--gc-font-body': '99px' };", 'fixture.tsx'), 'inline-token-redefinition');
  expectRule('CSS 字符串覆盖', checkCode('const css = `--gc-font-body: 99px;`;', 'fixture.tsx'), 'inline-token-redefinition');
  expectRule(
    'setProperty 覆盖',
    checkCode("root.style.setProperty('--gc-font-hint', '99px');", 'fixture.tsx'),
    'inline-token-redefinition',
  );
});

check('TS/TSX 负例：模板字符串里的 CSS font-size 也必须走 token', () => {
  expectRule('模板字符串 px', checkCode('const css = `font-size: 12px;`;', 'fixture.tsx'), 'inline-css-font-size');
  expectRule('普通字符串 calc', checkCode("const css = 'font-size: calc(1rem + 2px)';", 'fixture.tsx'), 'inline-css-font-size');
});

check('TS/TSX 负例：SVG/HTML 的 font-size 属性（绕过）', () => {
  expectRule('SVG 字符串属性', checkCode('<text font-size="12">x</text>;', 'fixture.tsx'), 'inline-font-attribute');
  expectRule('SVG 表达式属性', checkCode('<text font-size={12}>x</text>;', 'fixture.tsx'), 'inline-font-attribute');
});

check('TS/TSX 负例：font 简写（普通对象与引号键）', () => {
  expectRule('font 简写', checkCode("const s = { font: '600 12px/1.4 sans-serif' };", 'fixture.tsx'), 'font-shorthand');
  expectRule('带引号 font 简写', checkCode("const s = { 'font': 'italic 12px serif' };", 'fixture.tsx'), 'font-shorthand');
});

check('TS/TSX 负例：字面量 font-size 键不能被当普通属性放过', () => {
  expectRule('对象键 fontSize px', checkCode("const s = { 'fontSize': '14px' };", 'fixture.tsx'), 'inline-font-size');
});

/* ── 5. typography.ts 四字号定义与 CSS 镜像 ───────────────── */

check('typography.ts 正例：四个角色、四个不同数值', () => {
  expectClean('typography 源', checkTypographySource(typographySource, 'src/loom/typography.ts'));
});

check('typography.ts 负例：数值漂移 / 缺失 / 多出第五种字号 / 重复 / 非数字', () => {
  expectRule('数值漂移', checkTypographySource(typographySource.replace('title: 20,', 'title: 21,'), 'src/loom/typography.ts'), 'typography-value');
  expectRule('缺少角色', checkTypographySource(typographySource.replace('  hint: 11,\n', ''), 'src/loom/typography.ts'), 'typography-missing');
  expectRule('第五种字号', checkTypographySource(typographySource.replace('  hint: 11,', '  hint: 11,\n  caption: 9,'), 'src/loom/typography.ts'), 'typography-extra-role');
  expectRule('重复角色', checkTypographySource(typographySource.replace('  hint: 11,', '  hint: 11,\n  hint: 12,'), 'src/loom/typography.ts'), 'typography-duplicate');
  expectRule('带单位字符串', checkTypographySource(typographySource.replace('body: 13,', "body: '13px',"), 'src/loom/typography.ts'), 'typography-value');
  expectRule('数值不互异', checkTypographySource(typographySource.replace('hint: 11,', 'hint: 20,'), 'src/loom/typography.ts'), 'typography-distinct');
});

/* ── 6. Canvas 导出 ───────────────────────────────────────── */

check('Canvas 正例：font(weight, role) 与 ctx.font = fontSpec / font(...) 合法', () => {
  expectClean('合法 Canvas 字号', checkCanvasFonts(pngSource, 'src/loom/png.ts'));
});

check('Canvas 负例：font(...) 只接受语义角色，不接受数字字号', () => {
  expectRule('数字 12', checkCanvasFonts("const a = font(500, 12);", 'src/loom/png.ts'), 'canvas-font-call');
  expectRule('小数 10.5', checkCanvasFonts("const a = font(500, 10.5);", 'src/loom/png.ts'), 'canvas-font-call');
  expectRule('变量传参', checkCanvasFonts('const a = font(500, FONT_SIZES.body + 1);', 'src/loom/png.ts'), 'canvas-font-call');
});

check('Canvas 负例：ctx.font 不得直接拼字符串/未知变量', () => {
  expectRule('字符串字号', checkCanvasFonts("ctx.font = '500 12px sans-serif';", 'src/loom/png.ts'), 'canvas-font-assign');
  expectRule('模板字号', checkCanvasFonts('ctx.font = `500 ${FONT_SIZES.body}px sans-serif`;', 'src/loom/png.ts'), 'canvas-font-assign');
  expectRule('未知变量', checkCanvasFonts('ctx.font = otherFont;', 'src/loom/png.ts'), 'canvas-font-assign');
  const both = checkCanvasFonts('ctx.font = font(500, 9.5);', 'src/loom/png.ts');
  expectRule('ctx.font 调用数字', both, 'canvas-font-call');
  expectRule('ctx.font 赋值数字调用', both, 'canvas-font-assign');
});

/* ── 7. 真实仓库 ─────────────────────────────────────────── */

const scan = scanProject(root);

check('真实仓库：CSS / TS / TSX 零字号违规', () => {
  const detail = scan.violations.map((v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`).join('\n    ');
  assert(scan.violations.length === 0, `发现 ${scan.violations.length} 处违规：\n    ${detail}`);
});

check('真实仓库：四个字号常量锁定为 20 / 16 / 13 / 11 且互不相同', () => {
  assert(
    JSON.stringify(EXPECTED_SIZES) === JSON.stringify({ title: 20, subtitle: 16, body: 13, hint: 11 }),
    `EXPECTED_SIZES 被改动：${JSON.stringify(EXPECTED_SIZES)}`,
  );
  assert(FONT_ROLES.length === 4 && new Set(Object.values(EXPECTED_SIZES)).size === 4, '必须恰好四个互不相同的字号');
});

check('真实仓库：typography.ts 四字号定义合法，tokens.css 镜像与之逐值一致', () => {
  const typography = readFileSync(join(root, 'src/loom/typography.ts'), 'utf8');
  expectClean('typography.ts', checkTypographySource(typography, 'src/loom/typography.ts'));
  const tokens = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8');
  expectClean('tokens.css', checkCss(tokens, TOKENS));
  expectClean('tokens.css 完整性', checkTokenCompleteness(tokens, TOKENS));
  const defined = [...tokens.matchAll(/--gc-font-(title|subtitle|body|hint)\s*:\s*(\d+(?:\.\d+)?)px\s*;/g)];
  assert(defined.length === 4, `tokens.css 应恰好定义四个字号变量，实际 ${defined.length} 条`);
  for (const [, role, px] of defined) {
    assert(Number(px) === EXPECTED_SIZES[role], `tokens.css 的 --gc-font-${role}=${px}px 与 EXPECTED_SIZES.${role}=${EXPECTED_SIZES[role]} 不一致`);
  }
  assert(!/--gc-text-(?:sm|body|lg)\b/.test(tokens), '旧的 --gc-text-sm/body/lg 字号变量应已移除');
});

check('真实仓库：每条 CSS font-size 都是四 token 之一，不存在裸字号', () => {
  assert(scan.stats.cssFiles > 0, '未扫描到任何 CSS 文件');
  assert(scan.stats.cssFontSizeDeclarations > 0, '未扫描到任何 font-size 声明');
  assert(
    scan.stats.cssFontSizeDeclarations === scan.stats.cssFontSizeTokenRefs,
    `font-size 声明 ${scan.stats.cssFontSizeDeclarations} 处，其中 token 引用只有 ${scan.stats.cssFontSizeTokenRefs} 处`,
  );
});

check('真实仓库：已删除五类旧样式（CSS 与 TS/TSX 均无残留）', () => {
  const hits = findRemovedClasses(root);
  assert(
    hits.length === 0,
    `仍残留旧类：${hits.map((h) => `${h.file} → .${h.cls}`).join('；')}`,
  );
});

/* ── 汇总 ─────────────────────────────────────────────────── */

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log(`✓ ${r.name}`);
  else {
    console.log(`✗ ${r.name}`);
    console.log(`    ${r.detail}`);
  }
}
console.log(
  `\n字号：${FONT_ROLES.map((role) => `${role}=${EXPECTED_SIZES[role]}px`).join(' / ')}；` +
    `真实仓库：${scan.stats.cssFiles} CSS（${scan.stats.cssFontSizeDeclarations} 条 font-size 全为 token）、` +
    `${scan.stats.codeFiles} TS/TSX（内联字号 ${scan.stats.inlineFontDeclarations} 处）。`,
);
console.log(`共 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}。`);
if (failed.length > 0) process.exit(1);
