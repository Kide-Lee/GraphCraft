#!/usr/bin/env node
/**
 * 卡片虚影快速创建 · 纯模型回归（不启动 Electron / 浏览器）。
 *
 * 用 jiti 直接加载 src/loom/quickCreate.ts，覆盖：
 *  - 候选类型规则：出向引用、入向引用、自引用、隐藏类型排除、inline 字段不算、
 *    只含 dict-value 引用的类型不算（现有右键拖拽无法为它落笔）、doc.types 顺序与去重；
 *  - 虚影布局：位于源卡片正下方、居中、单行不重叠、尺寸恒小于实体卡片、空输入；
 *  - pickReferenceWrites：preferred 优先与单选 / 多选 / 空候选。
 *
 * 用法：node tests/quick-create-model.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const {
  ghostTypesForCard,
  ghostCardLayout,
  ghostRowY,
  pickReferenceWrites,
  GHOST_W,
  GHOST_H,
  GHOST_GAP_X,
  GHOST_GAP_Y,
} = await jiti.import('../src/loom/quickCreate.ts');
const { findFreePosition } = await jiti.import('../src/loom/geometry.ts');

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

function refEnum(enumType, extra = {}) {
  return {
    name: `ref-${enumType}`,
    type: 'enum',
    source: 'reference',
    enumType,
    multiple: false,
    options: [],
    autoExtend: false,
    allowCycle: false,
    direction: 'out',
    default: '',
    ...extra,
  };
}

function type(name, fields = []) {
  return {
    name,
    builtin: false,
    primary: false,
    cardFields: [],
    fields,
    elements: {},
    elementOrder: [],
  };
}

function sheet(hiddenTypes = []) {
  return {
    id: 'sheet-1',
    name: '测试页',
    hiddenTypes,
    visible: {},
    positions: {},
    tables: [],
    textBoxes: [],
    containers: [],
    shapes: [],
  };
}

function makeDoc(types) {
  return {
    name: '测试工程',
    types,
    localization: { languages: ['zh-CN'], displayLanguage: 'zh-CN', sourceLanguage: 'zh-CN' },
  };
}

const names = (types) => types.map((item) => item.name);

check('出向引用：原卡片类型引用的类型出现，反向也同样出现（入向引用）', () => {
  const A = type('A', [{ ...refEnum('B'), name: '指向B' }]);
  const B = type('B');
  const C = type('C');
  const doc = makeDoc([A, B, C]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'A')), ['B']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'B')), ['A']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'C')), []);
});

check('数组引用元素与字典引用键都计入候选', () => {
  const A = type('A', [
    { name: '列表', type: 'array', element: refEnum('C'), default: [] },
    { name: '表', type: 'dict', key: { kind: 'enum', source: 'reference', enumType: 'D', options: [], autoExtend: false, allowCycle: false, direction: 'out' }, value: { type: 'integer', step: 1, default: 0 }, valueByKey: {}, default: {} },
  ]);
  const B = type('B');
  const C = type('C');
  const D = type('D');
  const doc = makeDoc([A, B, C, D]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'A')), ['C', 'D']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'C')), ['A']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'D')), ['A']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'B')), []);
});

check('自引用类型可以出现自身类型虚影；没有自引用的类型不会', () => {
  const S = type('S', [{ ...refEnum('S'), name: '父级' }]);
  const T = type('T');
  const doc = makeDoc([S, T]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'S')), ['S']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'T')), []);
});

check('当前页隐藏的类型不出现（出向与入向都排除）', () => {
  const A = type('A', [{ ...refEnum('B'), name: '指向B' }]);
  const B = type('B', [{ ...refEnum('A'), name: '指向A' }]);
  const C = type('C', [{ ...refEnum('A'), name: '指向A' }]);
  const doc = makeDoc([A, B, C]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(['B']), 'A')), ['C']);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(['A', 'B', 'C']), 'A')), []);
});

check('inline 选择字段不算引用关系', () => {
  const A = type('A', [
    { name: '内联', type: 'enum', source: 'inline', enumType: 'B', multiple: false, options: ['x'], autoExtend: false, allowCycle: false, direction: 'out', default: '' },
  ]);
  const B = type('B');
  const doc = makeDoc([A, B]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'A')), []);
});

check('只有字典值引用（现有右键拖拽无法落笔）不算候选', () => {
  const A = type('A', [
    {
      name: '值引用',
      type: 'dict',
      key: { kind: 'string' },
      value: { ...refEnum('B'), type: 'enum' },
      valueByKey: {},
      default: {},
    },
  ]);
  const B = type('B');
  const doc = makeDoc([A, B]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'A')), []);
});

check('候选按 doc.types 顺序排列并去重', () => {
  const A = type('A', [
    { ...refEnum('B'), name: '指向B1' },
    { ...refEnum('B'), name: '指向B2' },
    { ...refEnum('C'), name: '指向C' },
  ]);
  const B = type('B');
  const C = type('C');
  const doc = makeDoc([C, A, B]);
  assert.deepEqual(names(ghostTypesForCard(doc, sheet(), 'A')), ['C', 'B']);
});

check('源类型不存在时返回空数组', () => {
  const doc = makeDoc([type('A')]);
  assert.deepEqual(ghostTypesForCard(doc, sheet(), '不存在'), []);
});

check('虚影布局：源卡片正下方、整行居中、单行不重叠、恒小于实体卡片', () => {
  assert.ok(GHOST_W < 120, `虚影宽 ${GHOST_W} 应小于实体卡片最小宽 120`);
  assert.ok(GHOST_H < 38, `虚影高 ${GHOST_H} 应小于实体卡片最小高 38`);
  const sourceRect = { x: 100, y: 50, w: 216, h: 60 };
  const types = [type('物品'), type('建筑'), type('科技')];
  const views = ghostCardLayout(sourceRect, types);
  assert.equal(views.length, 3);
  assert.equal(ghostRowY(sourceRect), sourceRect.y + sourceRect.h + GHOST_GAP_Y, '整数坐标下与旧行为一致');
  const totalWidth = 3 * GHOST_W + 2 * GHOST_GAP_X;
  const rowCenter = views[0].x + (views[views.length - 1].x + GHOST_W - views[0].x) / 2;
  assert.equal(rowCenter, sourceRect.x + sourceRect.w / 2);
  for (const view of views) {
    assert.equal(view.y, sourceRect.y + sourceRect.h + GHOST_GAP_Y);
    assert.ok(view.y >= sourceRect.y + sourceRect.h, '虚影应在源卡片下方');
    assert.equal(view.w, GHOST_W);
    assert.equal(view.h, GHOST_H);
    assert.ok(view.x + view.w <= rowCenter + totalWidth / 2);
    assert.ok(view.x >= rowCenter - totalWidth / 2);
  }
  for (let index = 1; index < views.length; index += 1) {
    assert.equal(views[index].x - (views[index - 1].x + views[index - 1].w), GHOST_GAP_X);
  }
  assert.deepEqual(
    views.map((view) => view.type.name),
    ['物品', '建筑', '科技'],
  );
});

check('虚影更短：宽高收紧，三张虚影整行宽度小于 300', () => {
  assert.ok(GHOST_W <= 96, `虚影宽 ${GHOST_W} 应 ≤ 96`);
  assert.ok(GHOST_H < 38, `虚影高 ${GHOST_H} 应小于实体卡片最小高 38`);
  const rowWidth = 3 * GHOST_W + 2 * GHOST_GAP_X;
  assert.ok(rowWidth < 300, `三张虚影整行宽度 ${rowWidth} 应小于 300（旧的 112×3+16=352 会失败）`);
  const views = ghostCardLayout(
    { x: 0, y: 0, w: 216, h: 38 },
    [type('物品'), type('建筑'), type('科技')],
  );
  assert.equal(
    views[views.length - 1].x + GHOST_W - views[0].x,
    rowWidth,
    '布局整行宽度与常量一致',
  );
});

check('小数坐标：虚影与落位间距恒 ≥ GHOST_GAP_Y，新卡不会被挤到源卡上方', () => {
  const cardW = 216;
  const cardH = 60;
  for (const y of [100.1, 100.3, 100.4, 100.5, 100.7, 100.9]) {
    const sourceRect = { x: 100, y, w: 216, h: 60 };
    const sourceBottom = sourceRect.y + sourceRect.h;
    const rowY = ghostRowY(sourceRect);
    assert.ok(rowY - sourceBottom >= GHOST_GAP_Y - 1e-9, `y=${y}：虚影行间距 ${rowY - sourceBottom} 应 ≥ ${GHOST_GAP_Y}`);
    const ghost = ghostCardLayout(sourceRect, [type('物品')])[0];
    assert.equal(ghost.y, rowY, `y=${y}：虚影 y 与共享 helper 一致`);
    assert.ok(ghost.y >= sourceBottom + GHOST_GAP_Y, `y=${y}：虚影在源卡底边下 ≥ ${GHOST_GAP_Y}`);

    // 与 App.handleQuickCreateFromGhost 相同的 desired：x 居中 round，y 用 ghostRowY。
    const desired = { x: Math.round(sourceRect.x + (sourceRect.w - cardW) / 2), y: rowY };
    // 源卡自身也进入 occupied；旧实现（Math.round）在此处会被判碰撞而挤到别处。
    const pos = findFreePosition([sourceRect], desired, cardW, cardH);
    assert.deepEqual(pos, desired, `y=${y}：新卡应直接落在源卡正下方而不被挤走`);
    assert.ok(pos.y >= sourceBottom + GHOST_GAP_Y, `y=${y}：新卡落位 y=${pos.y} 应在源卡底边下 ≥ ${GHOST_GAP_Y}`);
    assert.ok(pos.y >= sourceRect.y + sourceRect.h, `y=${y}：新卡必须在源卡下方`);
  }
});

check('虚影布局：空候选返回空数组', () => {
  assert.deepEqual(ghostCardLayout({ x: 0, y: 0, w: 216, h: 38 }, []), []);
});

function write(field, preferred) {
  return {
    id: `w-${field}`,
    holder: { type: 'H', name: 'h' },
    referenced: { type: 'R', name: 'r' },
    field,
    kind: 'enum',
    direction: 'out',
    preferred,
  };
}

check('pickReferenceWrites：空候选', () => {
  assert.deepEqual(pickReferenceWrites([]), { auto: null, options: [] });
});

check('pickReferenceWrites：唯一候选自动落笔（preferred 或非 preferred）', () => {
  const only = write('唯一', true);
  assert.deepEqual(pickReferenceWrites([only]), { auto: only, options: [] });
  const nonPreferred = write('唯一非首选', false);
  assert.deepEqual(pickReferenceWrites([nonPreferred]), { auto: nonPreferred, options: [] });
});

check('pickReferenceWrites：多个首选只在这些首选里选择；多个非首选用全部', () => {
  const p1 = write('首选1', true);
  const p2 = write('首选2', true);
  const n1 = write('非首选', false);
  const chosen = pickReferenceWrites([n1, p1, p2]);
  assert.equal(chosen.auto, null);
  assert.deepEqual(chosen.options, [p1, p2]);

  const a = write('非首选1', false);
  const b = write('非首选2', false);
  const all = pickReferenceWrites([a, b]);
  assert.equal(all.auto, null);
  assert.deepEqual(all.options, [a, b]);
});

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`\n卡片虚影纯模型回归失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`\n卡片虚影纯模型回归通过：${results.length}/${results.length}`);
