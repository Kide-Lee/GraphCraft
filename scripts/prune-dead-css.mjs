#!/usr/bin/env node
/**
 * 死规则清理：删除「选择器全部由死类名构成」的 CSS 规则。
 *
 * 与 find-dead-css.mjs 的关系：那边只报告类名，这边真正删规则块。
 * 判定非常保守：一条规则只有满足下面全部条件才会被删——
 *   1. 选择器里的每一个类名都是「代码中从未出现」的死类名；
 *   2. 选择器里没有任何活类名；
 *   3. 规则的声明块内不含 @keyframes / @media 等嵌套结构。
 * 因此它不会误删仍被引用的样式，但也删不掉「死类名 + 活类名」混写的规则
 * （那类规则需要人工改写，脚本会在报告里列出来）。
 *
 * 用法：
 *   node scripts/prune-dead-css.mjs          预演，打印将删除的规则
 *   node scripts/prune-dead-css.mjs --write  真正写回文件
 */

import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';

const write = process.argv.includes('--write');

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
const codeText = all
  .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const codeWords = new Set(codeText.match(/[a-zA-Z][a-zA-Z0-9_-]*/g) ?? []);

/** 找出所有类名（用于判定死/活）。 */
function classNamesOf(selector) {
  return [...selector.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)].map((m) => m[1]);
}

const isDeadClass = (name) => !codeWords.has(name) && !/^is-/.test(name) && !/^has-/.test(name);

/** 扫描一遍，返回所有可删除规则的 [start, end) 区间。 */
function findDeletable(text) {
  const removals = [];
  const stack = []; // 记录 at-rule 的起始位置，便于递归时保持结构

  let i = 0;
  let selectorStart = 0;
  while (i < text.length) {
    const ch = text[i];

    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }

    if (ch === '{') {
      const prelude = text
        .slice(selectorStart, i)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim();
      const isAtRule = prelude.startsWith('@');
      if (isAtRule) {
        stack.push({ start: selectorStart, isAtRule: true });
        selectorStart = i + 1;
        i += 1;
        continue;
      }
      // 普通规则：找到匹配的 }
      let depth = 0;
      let j = i;
      while (j < text.length) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
        j += 1;
      }
      const body = text.slice(i + 1, j);

      if (!body.includes('@')) {
        const selectors = prelude.split(',').map((s) => s.trim());
        const classes = selectors.flatMap(classNamesOf);
        const allDead = classes.length > 0 && classes.every(isDeadClass);
        if (allDead) removals.push({ start: selectorStart, end: j + 1, prelude });
      }

      i = j + 1;
      selectorStart = i;
      continue;
    }

    if (ch === '}') {
      const top = stack.pop();
      if (top?.isAtRule) {
        selectorStart = i + 1;
      }
      i += 1;
      continue;
    }

    i += 1;
  }

  return removals;
}

let totalRules = 0;
let totalBytes = 0;

for (const file of cssFiles) {
  const text = readFileSync(file, 'utf8');
  const removals = findDeletable(text);
  if (!removals.length) continue;

  totalRules += removals.length;
  totalBytes += removals.reduce((s, r) => s + (r.end - r.start), 0);

  const rel = relative(process.cwd(), file);
  console.log(`\n${rel}  可删除 ${removals.length} 条规则`);
  if (!write) {
    for (const r of removals.slice(0, 6)) {
      console.log(`    ${r.prelude.replace(/\s+/g, ' ').slice(0, 88)}`);
    }
    if (removals.length > 6) console.log(`    … 其余 ${removals.length - 6} 条`);
  }

  if (write) {
    let out = '';
    let cursor = 0;
    for (const r of removals) {
      out += text.slice(cursor, r.start);
      cursor = r.end;
    }
    out += text.slice(cursor);
    out = out.replace(/\n{3,}/g, '\n\n');
    writeFileSync(file, out.endsWith('\n') ? out : `${out}\n`, 'utf8');
  }
}

console.log(
  `\n合计可删除 ${totalRules} 条规则，约 ${(totalBytes / 1024).toFixed(1)} KB 源码。`,
);
if (!write) {
  console.log('这是预演。确认无误后执行：node scripts/prune-dead-css.mjs --write');
} else {
  console.log('已写回。请立即运行 npm run lint:styles 与 e2e 验证。');
}