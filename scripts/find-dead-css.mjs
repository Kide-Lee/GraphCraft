#!/usr/bin/env node
/**
 * 死类名检测：找出「CSS 里定义了、但代码里从未出现」的类名。
 *
 * 判定是纯静态的：把 src 下所有 .ts/.tsx 全文当作词法集合，与 CSS 里定义的类名求差集。
 * 因此它只能发现**完全没出现**的类名——动态拼接（`is-${state}`）与测试文件里的选择器
 * 需要人工复核，所以本脚本只报告、不改文件。
 *
 * 用法：
 *   node scripts/find-dead-css.mjs            列出死类名与按文件的分布
 *   node scripts/find-dead-css.mjs --summary  只给总数
 *
 * 清理时按类名整段删除规则（包括它的伪类、子选择器与浅色覆盖），
 * 每删一批跑一次 `npm run lint:styles` 与 e2e。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';

const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};

const all = walk('src');
const cssFiles = all.filter((f) => f.endsWith('.css') && !f.includes('tokens.css'));
const codeFiles = all.filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));

const codeText = codeFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
const codeWords = new Set(codeText.match(/[a-zA-Z][a-zA-Z0-9_-]*/g) ?? []);

const defined = new Map();
for (const file of cssFiles) {
  const text = readFileSync(file, 'utf8');
  const seen = new Set();
  for (const m of text.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
    const name = m[1];
    if (seen.has(name)) {
      const rec = defined.get(name);
      rec[rec.length - 1].count += 1;
      continue;
    }
    seen.add(name);
    if (!defined.has(name)) defined.set(name, []);
    defined.get(name).push({ file: relative(process.cwd(), file), count: 1 });
  }
}

const dead = [];
for (const [name, uses] of defined) {
  if (codeWords.has(name)) continue;
  // is-* / has-* 常由状态拼接而来，保守跳过
  if (/^is-/.test(name) || /^has-/.test(name)) continue;
  dead.push({ name, uses });
}

dead.sort(
  (a, b) =>
    b.uses.reduce((s, u) => s + u.count, 0) - a.uses.reduce((s, u) => s + u.count, 0),
);

const summaryOnly = process.argv.includes('--summary');
console.log(`CSS 定义的类名: ${defined.size}；代码中从未出现: ${dead.length}`);

if (!summaryOnly) {
  for (const d of dead.slice(0, 40)) {
    const total = d.uses.reduce((s, u) => s + u.count, 0);
    const files = [...new Set(d.uses.map((u) => u.file.split(/[\\/]/).pop()))].join(', ');
    console.log(`  ${String(total).padStart(3)}  ${d.name.padEnd(30)} ${files}`);
  }
  if (dead.length > 40) console.log(`  … 其余 ${dead.length - 40} 个省略`);

  const byFile = new Map();
  for (const d of dead) {
    for (const u of d.uses) byFile.set(u.file, (byFile.get(u.file) ?? 0) + u.count);
  }
  console.log('\n按文件：');
  for (const [file, n] of [...byFile].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(n).padStart(4)}  ${file}`);
  }
}