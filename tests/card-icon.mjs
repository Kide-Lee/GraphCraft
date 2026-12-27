#!/usr/bin/env node
/**
 * 画布元素卡片图标优先级 · 轻量回归（不启动 Electron / 浏览器，不依赖 Node 新 API）。
 *
 * 覆盖 cardIconFor 的图标优先级：
 * 1. 元素自身图标优先于分类（类型）图标；
 * 2. 元素有图标、分类无图标时使用元素图标；
 * 3. 元素未设置图标时使用分类图标；
 * 4. 两者都未设置时回退到按类型名取的默认图标库图标；
 * 5. 文件图标引用原样保留，由 ElementCard 连同 projectDir 交给 IconDisplay 解析。
 *
 * 用法：node tests/card-icon.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const { cardIconFor } = await jiti.import('../src/loom/components/cardIcon.ts');
const elementCardSource = readFileSync(
  new URL('../src/loom/components/ElementCard.tsx', import.meta.url),
  'utf8',
);

const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.message : String(error)}`);
  }
}

function cardIcon({ typeName = '物品', typeIcon, elementIcon } = {}) {
  return cardIconFor({ ...(elementIcon ? { icon: elementIcon } : {}) }, {
    name: typeName,
    ...(typeIcon ? { icon: typeIcon } : {}),
  });
}

check('元素图标优先于分类图标', () => {
  assert.deepEqual(
    cardIcon({
      typeIcon: { source: 'library', value: 'star' },
      elementIcon: { source: 'library', value: 'gem' },
    }),
    { source: 'library', value: 'gem' },
  );
});

check('元素有图标、分类无图标时使用元素图标', () => {
  assert.deepEqual(
    cardIcon({ elementIcon: { source: 'library', value: 'gem' } }),
    { source: 'library', value: 'gem' },
  );
});

check('元素没有图标时使用分类图标', () => {
  assert.deepEqual(
    cardIcon({ typeIcon: { source: 'library', value: 'star' } }),
    { source: 'library', value: 'star' },
  );
});

check('两者都没有图标时按类型名使用默认图标', () => {
  assert.deepEqual(cardIcon({ typeName: '物品' }), { source: 'library', value: 'box' });
  assert.deepEqual(cardIcon({ typeName: '配方' }), { source: 'library', value: 'book' });
  assert.deepEqual(cardIcon({ typeName: '建筑' }), { source: 'library', value: 'factory' });
  assert.deepEqual(cardIcon({ typeName: '自定义分类' }), { source: 'library', value: 'layers' });
});

check('文件图标引用原样保留（元素优先，其次分类）', () => {
  assert.deepEqual(
    cardIcon({
      typeIcon: { source: 'library', value: 'star' },
      elementIcon: { source: 'file', value: 'icons/apple.png' },
    }),
    { source: 'file', value: 'icons/apple.png' },
  );
  assert.deepEqual(
    cardIcon({ typeIcon: { source: 'file', value: 'icons/type.png' } }),
    { source: 'file', value: 'icons/type.png' },
  );
});

check('ElementCard 用 cardIconFor 取图标并把 projectDir 传给 IconDisplay', () => {
  assert.match(elementCardSource, /const icon = cardIconFor\(element, type\);/);
  assert.match(
    elementCardSource,
    /<IconDisplay\s+icon=\{icon\}\s+size=\{15\}\s+projectDir=\{projectDir\}\s*\/>/,
  );
});

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`\n画布卡片图标优先级回归失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`\n画布卡片图标优先级回归通过：${results.length}/${results.length}`);
