#!/usr/bin/env node
/**
 * 字段紧凑布局的静态守卫（不启动 Electron / 不需要浏览器）。
 *
 * 覆盖三条最容易悄悄回归的约定：
 * 1. 右栏检查器里哪些字段是一行式（整数 / 小数 / 短文本 / 布尔 / 枚举 /
 *    文件 / 颜色 / 三维向量），长文本、数组、字典必须传入 stacked ——
 *    FieldRow 默认是 inline，漏掉 stacked={!inline} 会把列表压成一行；
 * 2. 左栏字段设置共用同一套 FieldRow：SettingsField 默认一行式，
 *    纵向场景显式 inline={false}；
 * 3. 窄栏不溢出：标题列宽固定、控件列 minmax(0, 1fr)、小数滑动条与数字输入
 *    都有可收缩的下限，并且这些宽度在检查器 352px / 设置面板 304px 里放得下。
 *
 * 用法：node tests/field-layout.mjs   （失败退出码 1）
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const INSPECTOR = 'src/loom/components/Inspector.tsx';
const FIELD_ROW = 'src/loom/ui/FieldRow.tsx';
const SETTINGS_FIELD = 'src/loom/ui/SettingsField.tsx';
const DECIMAL = 'src/loom/components/fields/DecimalField.tsx';
const FIELD_ROW_CSS = 'src/loom/ui/field-row.css';
const INSPECTOR_CSS = 'src/loom/components/inspector.css';
const SETTINGS_CSS = 'src/loom/components/enum-settings.css';

const results = [];

function read(rel) {
  return readFileSync(join(root, rel), 'utf8');
}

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

assert.equal = (actual, expected, message) => {
  if (actual !== expected) throw new Error(`${message}（期望 ${expected}，实际 ${actual}）`);
};

/** 取 CSS 里某个（或一组）选择器后的声明块文本；找不到时返回 null。 */
function cssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{`).exec(css);
  if (!match) return null;
  const start = css.indexOf('{', match.index);
  let depth = 0;
  for (let index = start; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    else if (css[index] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start + 1, index);
    }
  }
  return null;
}

/** 从声明块里读一个长度值（px）。 */
function px(block, property) {
  const match = new RegExp(`${property}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(block ?? '');
  assert(match, `未找到 ${property} 的 px 值`);
  return Number(match[1]);
}

function num(block, property) {
  const match = new RegExp(`${property}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(block ?? '');
  return match ? Number(match[1]) : null;
}

const inspector = read(INSPECTOR);
const fieldRow = read(FIELD_ROW);
const settingsField = read(SETTINGS_FIELD);
const decimal = read(DECIMAL);
const fieldRowCss = read(FIELD_ROW_CSS);
const inspectorCss = read(INSPECTOR_CSS);
const settingsCss = read(SETTINGS_CSS);

/* ── 1. 右栏检查器：一行式字段判定 ─────────────────────────── */

check('isInlineField 覆盖整数/小数/布尔/枚举/文件/颜色/三维向量 + 非 multiline 字符串', () => {
  const start = inspector.indexOf('function isInlineField');
  assert(start >= 0, 'Inspector.tsx 里找不到 isInlineField');
  const end = inspector.indexOf('\n}', start);
  const body = inspector.slice(start, end);
  for (const type of ['integer', 'decimal', 'boolean', 'enum', 'file', 'color', 'vector3']) {
    assert(
      new RegExp(`case '${type}':`).test(body),
      `isInlineField 缺少 case '${type}'，该字段会掉回纵向布局`,
    );
  }
  assert(/case 'string':[\s\S]*?!field\.multiline/.test(body), '短文本判定应为 !field.multiline');
  assert(/default:\s*return false;/.test(body), 'isInlineField 的 default 必须返回 false（复杂字段保持纵向）');
});

check('FieldRow 显式传 stacked={!inline}，行内/纵向类名交给 FieldRow', () => {
  const start = inspector.indexOf('<FieldRow');
  assert(start >= 0, 'Inspector.tsx 里找不到 <FieldRow>');
  const tag = inspector.slice(start, inspector.indexOf('</FieldRow>', start));
  assert(
    /stacked=\{\s*!inline\s*\}/.test(tag),
    'FieldRow 缺少 stacked={!inline}：FieldRow 默认 inline，会把长文本/数组/字典也压成一行',
  );
  assert(
    !/is-inline/.test(tag),
    'Inspector 不该自己拼 is-inline：行内/纵向类名只由 FieldRow 按 stacked 输出，避免两份真相',
  );
  assert(/className="loom-inspector-field"/.test(tag), 'FieldRow 应挂 .loom-inspector-field 供 CSS 定制列宽');
  assert(/compact=\{inline\}/.test(inspector), '一行式字段应把 compact 传给控件（枚举「查看卡片」只留图标）');
  assert(/inline=\{inline\}/.test(inspector), '一行式字段应把 inline 传给 ScalarValueControl');
});

/* ── 2. 共享布局组件 ───────────────────────────────────────── */

check('FieldRow 默认 inline，并按 stacked 切换 is-inline / is-stacked', () => {
  assert(/stacked = false/.test(fieldRow), 'FieldRow 的 stacked 默认值必须是 false');
  assert(
    /stacked \? 'is-stacked' : 'is-inline'/.test(fieldRow),
    'FieldRow 必须按 stacked 输出 is-stacked / is-inline 之一',
  );
  for (const cls of ['loom-field-row-label', 'loom-field-row-control', 'loom-field-row-trailing']) {
    assert(fieldRow.includes(cls), `FieldRow 缺少 ${cls}`);
  }
  assert(
    !fieldRow.includes('loom-field-row-footer'),
    'FieldRow 不再渲染 .loom-field-row-footer 说明行（校验错误由控件自己展示）',
  );
});

check('SettingsField 默认一行式，并把 stacked={!inline} 交给 FieldRow', () => {
  assert(/inline = true/.test(settingsField), 'SettingsField 的 inline 默认值必须是 true');
  assert(/stacked=\{\s*!inline\s*\}/.test(settingsField), 'SettingsField 必须传 stacked={!inline}');
  assert(settingsField.includes('loom-settings-label'), 'SettingsField 的标签要保留 .loom-settings-label');
});

/* ── 3. 小数控件的 inline 分支 ─────────────────────────────── */

check('DecimalField 有 inline 分支，两个布局都不丢 testid', () => {
  assert(/inline\?: boolean;/.test(decimal), 'DecimalFieldProps 缺少 inline?: boolean');
  assert(/if \(inline\) \{/.test(decimal), 'DecimalField 缺少 inline 分支');
  const inlineStart = decimal.indexOf('if (inline) {');
  const inlineEnd = decimal.indexOf('\n  }', inlineStart);
  const inlineBranch = decimal.slice(inlineStart, inlineEnd);
  assert(inlineBranch.includes('loom-decimal-row'), 'inline 分支应使用 .loom-decimal-row（滑动条 + 数字输入并排）');
  assert(inlineBranch.includes('{sliderNode}'), 'inline 分支缺少滑动条');
  assert(inlineBranch.includes('{numberNode}'), 'inline 分支缺少数字输入框');

  const anchorInputs = decimal.match(/data-testid=\{`\$\{anchorId\}-input`\}/g) ?? [];
  const anchorSliders = decimal.match(/data-testid=\{`\$\{anchorId\}-slider`\}/g) ?? [];
  assert.equal(anchorInputs.length, 1, `数字输入 testid 应只定义一次，实际 ${anchorInputs.length} 次`);
  assert.equal(anchorSliders.length, 1, `滑动条 testid 应只定义一次，实际 ${anchorSliders.length} 次`);
  assert(decimal.includes('loom-decimal-value'), '纵向模式必须保留「当前值」胶囊（loom-decimal-value）');
});

/* ── 4. 窄栏不溢出的 CSS 约束 ──────────────────────────────── */

check('一行式网格：标题列固定、控件列 minmax(0, 1fr)', () => {
  const block = cssBlock(fieldRowCss, '.loom-field-row.is-inline');
  assert(block, 'field-row.css 缺少 .loom-field-row.is-inline');
  assert(/display:\s*grid/.test(block), '一行式必须是 grid');
  assert(/minmax\(0,\s*1fr\)/.test(block), '控件列必须是 minmax(0, 1fr)，窄栏里先收窄而不是撑破');
  assert(/var\(--loom-field-row-label-w/.test(block), '标题列宽必须走 --loom-field-row-label-w，供各面板覆盖');
  assert(
    cssBlock(fieldRowCss, '.loom-field-row-footer') === null,
    'field-row.css 不应再保留 .loom-field-row-footer 规则',
  );
});

check('一行式标题折行不丢字，徽标可换行', () => {
  const label = cssBlock(fieldRowCss, '.loom-field-row.is-inline .loom-field-row-label-text');
  assert(label, 'field-row.css 缺少一行式标题文本规则');
  assert(/white-space:\s*normal/.test(label), '一行式标题必须允许折行，不能只剩省略号');
  const labelBox = cssBlock(fieldRowCss, '.loom-field-row.is-inline .loom-field-row-label');
  assert(labelBox && /flex-wrap:\s*wrap/.test(labelBox), '一行式徽标放不下时应换行而不是挤出边界');
});

check('检查器侧：标题列 88px + 行距不叠加', () => {
  const block = cssBlock(inspectorCss, '.loom-inspector-field.is-inline');
  assert(block, 'inspector.css 缺少 .loom-inspector-field.is-inline');
  assert.equal(px(block, '--loom-field-row-label-w'), 88, '检查器标题列应为 88px');
  const noStack = cssBlock(inspectorCss, '.loom-inspector-field + .loom-inspector-field.is-inline');
  assert(noStack && /margin-top:\s*0/.test(noStack), '一行式行必须把相邻的顶部间距清零，避免 9 + 15 叠加');
  assert.equal(num(block, 'margin-bottom'), 9, '一行式行下边距应为 9px');
});

check('小数 inline：滑动条可收缩、数字框有下限', () => {
  const slider = cssBlock(inspectorCss, '.loom-decimal.is-inline .loom-slider');
  assert(slider && /flex:\s*1 1 auto/.test(slider) && /min-width:\s*0/.test(slider), '滑动条应 flex:1 1 auto 且 min-width:0');
  const number = cssBlock(inspectorCss, '.loom-decimal.is-inline .loom-decimal-number');
  assert(number, 'inspector.css 缺少 .loom-decimal.is-inline .loom-decimal-number');
  assert.equal(px(number, 'width'), 78, '数字输入宽度应为 78px');
  assert.equal(px(number, 'min-width'), 58, '数字输入最小宽度应为 58px');
});

check('设置面板侧：标题列 96px，且面板网格是单列', () => {
  const block = cssBlock(settingsCss, '.loom-settings-cell.is-inline');
  assert(block, 'enum-settings.css 缺少 .loom-settings-cell.is-inline');
  assert.equal(px(block, '--loom-field-row-label-w'), 96, '设置面板标题列应为 96px');
  assert(/grid-column:\s*1 \/ -1/.test(block), '设置项应横跨整行，避免只占半列时标签被挤没');
  const panelGrid = cssBlock(settingsCss, '.settings-panel .loom-settings-grid');
  assert(panelGrid && /grid-template-columns:\s*minmax\(0, 1fr\)/.test(panelGrid), '设置面板网格必须是单列');
});

check('窄栏几何：检查器 / 设置面板 / 字段展开区放得下一行', () => {
  // 滚动条仍占位（检查器 panel-body 用 scrollbar-gutter: stable，设置面板用细滚动条），
  // 这里统一按 12px 预留，宁可算紧一点也不高估可用宽度。
  const SCROLLBAR = 12;

  // 检查器：.side-panel 宽 352，.panel-body 左右内边距各 18。
  const inspectorCell = cssBlock(inspectorCss, '.loom-inspector-field.is-inline');
  const inspectorLabel = px(inspectorCell, '--loom-field-row-label-w');
  const inspectorGap = num(cssBlock(fieldRowCss, '.loom-field-row.is-inline'), 'column-gap') ?? 8;
  const inspectorControl = 352 - 18 * 2 - SCROLLBAR - inspectorLabel - inspectorGap;

  const decimalNumber = cssBlock(inspectorCss, '.loom-decimal.is-inline .loom-decimal-number');
  const decimalMin = px(decimalNumber, 'min-width');
  const decimalGap = num(cssBlock(inspectorCss, '.loom-decimal.is-inline .loom-decimal-row'), 'gap') ?? 8;
  const sliderMin = 60; // 滑动条只保证 min-width: 0，留 60px 才有可用的拖动范围。
  assert(
    inspectorControl >= decimalMin + decimalGap + sliderMin,
    `检查器控件列只有 ${inspectorControl}px，放不下小数一行（需要 ≥ ${decimalMin + decimalGap + sliderMin}px）`,
  );

  // 设置面板：.settings-panel 宽 304，.settings-panel-body 左右内边距各 12。
  const settingsCell = cssBlock(settingsCss, '.loom-settings-cell.is-inline');
  const settingsLabel = px(settingsCell, '--loom-field-row-label-w');
  const settingsControl = 304 - 12 * 2 - SCROLLBAR - settingsLabel - inspectorGap;
  assert(
    settingsControl >= 140,
    `设置面板控件列只有 ${settingsControl}px，数字输入 / 下拉框会挤成省略号`,
  );

  // 字段展开区（标量字段配置所在）：面板正文再套一层 .loom-settings-field-body（左右各 9px）。
  const fieldBodyControl = settingsControl - 9 * 2;
  assert(
    fieldBodyControl >= 120,
    `字段展开区控件列只有 ${fieldBodyControl}px，标量配置的输入框放不下`,
  );
});

/* ── 5. 新增样式不得引入颜色字面量（样式基线只降不升）────────── */

check('field-row.css 不引入颜色字面量', () => {
  const hits = fieldRowCss.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? [];
  assert.equal(hits.length, 0, `field-row.css 出现 ${hits.length} 处颜色字面量：${hits.join(', ')}`);
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n字段紧凑布局静态守卫：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
