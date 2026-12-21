#!/usr/bin/env node
/**
 * 样式回归守卫（零依赖，不需要 stylelint）。
 *
 * 作用：把「颜色字面量 / !important / 浅色覆盖」的数量钉在当前基线，
 * 任何一次提交只要让某个文件超出基线，就失败并指出文件与差值。
 *
 * 用法：
 *   node scripts/check-styles.mjs           比较基线，超标退出码 1
 *   node scripts/check-styles.mjs --report  只打印当前计数
 *
 * 基线维护：迁移掉一批硬编码色之后，手动把 scripts/style-baseline.json 里
 * 对应文件的数字改小（只允许改小，这是有意为之）。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';

const ROOT = 'src';
const TOKENS_FILE = 'src/styles/tokens.css';
const baselinePath = new URL('./style-baseline.json', import.meta.url);

const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g;

function listCss(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...listCss(path));
    else if (path.endsWith('.css')) out.push(path);
  }
  return out;
}

function count(text, pattern) {
  return (text.match(pattern) ?? []).length;
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const reportOnly = process.argv.includes('--report');
const rows = [];
let failures = 0;

for (const file of listCss(ROOT)) {
  const rel = relative(process.cwd(), file).replaceAll('\\', '/');
  const text = readFileSync(file, 'utf8');
  const colors = rel === TOKENS_FILE ? 0 : count(text, COLOR);
  const important = count(text, /!important/g);
  const lightOverrides = count(text, /data-theme=['"]light['"]/g);
  const layers = count(text, /@layer\s+/g);

  const base = baseline[rel] ?? { colors: 0, important: 0, lightOverrides: 0 };
  const over = [];
  if (colors > base.colors) over.push(`颜色 +${colors - base.colors}（${base.colors} → ${colors}）`);
  if (important > base.important) over.push(`!important +${important - base.important}`);
  if (lightOverrides > base.lightOverrides) {
    over.push(`浅色覆盖 +${lightOverrides - base.lightOverrides}`);
  }
  if (over.length) failures += 1;

  rows.push({ rel, colors, important, lightOverrides, layers, over });
}

const width = Math.max(...rows.map((r) => r.rel.length));
for (const row of rows) {
  const flag = row.over.length ? '✗' : '✓';
  console.log(
    `${flag} ${row.rel.padEnd(width)}  颜色 ${String(row.colors).padStart(4)}` +
      `  important ${String(row.important).padStart(2)}` +
      `  light ${String(row.lightOverrides).padStart(3)}` +
      `  layer ${row.layers > 0 ? '有' : '无'}`,
  );
  for (const item of row.over) console.log(`    ↳ 超出基线：${item}`);
}

const unlayered = rows.filter((r) => r.layers === 0 && r.rel !== TOKENS_FILE);
console.log(
  `\n合计 ${rows.length} 个样式文件；超基线 ${failures} 个；未进入 @layer 层 ${unlayered.length} 个。`,
);

if (!reportOnly && failures > 0) {
  console.error('\n颜色 / !important / 浅色覆盖只能减少，不能增加。');
  console.error('新增样式请使用 var(--gc-*) 与 src/loom/ui/ 下的组件。');
  process.exit(1);
}