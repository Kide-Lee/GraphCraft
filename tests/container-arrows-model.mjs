#!/usr/bin/env node
/**
 * 容器收纳后的引用箭头投影 · 纯模型回归（不启动 Electron / 浏览器）。
 *
 * 用 jiti 直接加载 src/loom/containerArrows.ts + geometry.ts，构造最小 doc/sheet，覆盖：
 *  a. 展开容器（collapsed=false / 未设置）：投影与 sheetArrows 等价（id/顺序/端点/矩形）；
 *  b. 收起容器：外部卡 → 容器内两张不同卡的 2 条同向箭头合并为 1 条代理箭头；
 *  c. 容器内卡 → 外部卡：容器 → 外部元素；
 *  d. 反向 X→inside 与 inside→X：得 X→C 与 C→X 两条，不跨方向合并；
 *  e. 两端都在同一收起容器内：丢弃；
 *  f. 两个不同收起容器之间：容器 ↔ 容器保留并合并；
 *  g. 嵌套 / 重叠收起容器：取展开矩形面积最小者，并列取 sheet.containers 中先出现者。
 *
 * 用法：node tests/container-arrows-model.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const {
  projectCollapsedArrows,
  projectedNodeKey,
  COLLAPSED_PROXY_ID_PREFIX,
  isCollapsedProxyArrowId,
} = await jiti.import('../src/loom/containerArrows.ts');
const {
  sheetArrows,
  elementRect,
  computeArrowGeometry,
  collapsedContainerRect,
  expandedContainerRect,
  containerVisualRect,
  containerMembers,
  COLLAPSED_CONTAINER_MAX_W,
  COLLAPSED_CONTAINER_MAX_H,
} = await jiti.import('../src/loom/geometry.ts');
const { elementRefKey } = await jiti.import('../src/loom/types.ts');
const { getType } = await jiti.import('../src/loom/schema.ts');
const { reconcileEditor, renameElement, updateEnumType } = await jiti.import('../src/loom/document.ts');
const { exportProject, parseProjectText } = await jiti.import('../src/loom/serialize.ts');

const NODE = '节点';
const PROXY_PREFIX = '\u0000collapsed:';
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

/* 单个类型「节点」，字段「引用」为多选引用（视觉箭头 holder → target），便于任意连边。 */
function makeDoc(refs, positions) {
  const type = {
    name: NODE,
    builtin: false,
    primary: false,
    cardFields: [],
    fields: [
      {
        name: '引用',
        type: 'enum',
        source: 'reference',
        enumType: NODE,
        multiple: true,
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
        default: [],
      },
    ],
    elements: {},
    elementOrder: [],
  };
  const add = (name, targets) => {
    type.elements[name] = { values: { 引用: targets } };
    if (!type.elementOrder.includes(name)) type.elementOrder.push(name);
  };
  for (const [name, targets] of Object.entries(refs)) add(name, targets);
  for (const name of Object.keys(positions)) {
    if (!type.elements[name]) add(name, []);
  }
  return {
    name: '容器箭头测试',
    types: [type],
    localization: { languages: ['zh-CN'], displayLanguage: 'zh-CN', sourceLanguage: 'zh-CN' },
  };
}

function makeSheet(positions, containers = []) {
  return {
    id: 'sheet-1',
    name: '测试页',
    hiddenTypes: [],
    visible: { [NODE]: Object.keys(positions) },
    positions: { [NODE]: positions },
    tables: [],
    textBoxes: [],
    containers,
    shapes: [],
  };
}

function container(id, rect, collapsed = true) {
  const item = { id, title: id, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  // null = 不写 collapsed 字段（未设置）；true / false 按原值写入。
  if (collapsed !== null && collapsed !== undefined) item.collapsed = collapsed;
  return item;
}

const elementEndpoint = (ref) => ({ kind: 'element', ref });
const nodeRef = (name) => ({ type: NODE, name });
const refKey = (name) => elementRefKey(nodeRef(name));
const ids = (list) => list.map((item) => item.id);
const typeOf = (doc, ref) => getType(doc, ref.type);

/* 卡片默认 216×38：中心点 = (x+108, y+19)。 */
const POSITIONS = {
  X: { x: 900, y: 600 }, // 中心 (1008, 619)
  Y: { x: 900, y: 100 }, // 中心 (1008, 119)
  I1: { x: 100, y: 100 }, // 中心 (208, 119)
  I2: { x: 100, y: 200 }, // 中心 (208, 219)
  I3: { x: 100, y: 300 }, // 中心 (208, 319)
  J1: { x: 500, y: 100 }, // 中心 (608, 119)
  J2: { x: 500, y: 200 }, // 中心 (608, 219)
};
const C_IN = { x: 80, y: 80, w: 300, h: 260 }; // 包住 I1 / I2 / I3 中心
const C_J = { x: 480, y: 80, w: 300, h: 200 }; // 包住 J1 / J2 中心

check('a/h. 展开容器（collapsed=false 或未设置）：投影与 sheetArrows 等价', () => {
  const positions = { X: POSITIONS.X, Y: POSITIONS.Y, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'Y'], I1: ['I2'] }, positions);
  const sheet = makeSheet(positions, [
    container('c_expanded', C_IN, false),
    container('c_implicit', { x: 80, y: 180, w: 300, h: 180 }, null), // 未设置 collapsed
  ]);
  const arrows = sheetArrows(doc, sheet);
  assert.equal(arrows.length, 3, '应得到 3 条普通可见箭头');
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  assert.deepEqual(ids(projected), ids(arrows), 'id 与顺序应与 sheetArrows 一致');
  assert.deepEqual(ids(projectCollapsedArrows(doc, sheet)), ids(arrows), '省略 arrows 参数时默认取 sheetArrows');
  const type = typeOf(doc, nodeRef('X'));
  for (let index = 0; index < arrows.length; index += 1) {
    const arrow = arrows[index];
    const item = projected[index];
    assert.equal(item.proxy, false, '展开容器不代理');
    assert.equal(item.id, arrow.id);
    assert.equal(item.arrow, arrow);
    assert.deepEqual(item.sources, [arrow]);
    assert.equal(item.sources[0], arrow);
    assert.deepEqual(item.from, elementEndpoint(arrow.from));
    assert.deepEqual(item.to, elementEndpoint(arrow.to));
    assert.equal(item.fromKey, elementRefKey(arrow.from));
    assert.equal(item.toKey, elementRefKey(arrow.to));
    assert.deepEqual(item.fromRect, elementRect(sheet, type, arrow.from.name));
    assert.deepEqual(item.toRect, elementRect(sheet, type, arrow.to.name));
  }
});

check('b/c/d. 收起容器：并入/并出各自合并，反向两条不混', () => {
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'], I1: ['X'], I2: ['X'] }, positions);
  const cIn = container('c_in', C_IN);
  const sheet = makeSheet(positions, [cIn]);
  const arrows = sheetArrows(doc, sheet);
  assert.deepEqual(
    arrows.map((arrow) => `${arrow.from.name}->${arrow.to.name}`),
    ['X->I1', 'X->I2', 'I1->X', 'I2->X'],
  );
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  assert.equal(projected.length, 2, 'X→C 与 C→X 两条');
  const [into, out] = projected;
  const type = typeOf(doc, nodeRef('X'));
  const xRect = elementRect(sheet, type, 'X');
  const collapsedRect = collapsedContainerRect(cIn);
  assert.deepEqual(collapsedRect, {
    x: C_IN.x + C_IN.w - Math.min(C_IN.w, COLLAPSED_CONTAINER_MAX_W),
    y: C_IN.y,
    w: Math.min(C_IN.w, COLLAPSED_CONTAINER_MAX_W),
    h: Math.min(C_IN.h, COLLAPSED_CONTAINER_MAX_H),
  });
  assert.deepEqual(collapsedRect, { x: 140, y: 80, w: 240, h: 148 }, '收起盒贴原容器右上角');

  // b. 外部卡 X → 容器内两张不同卡：合并为 X → C
  assert.equal(into.proxy, true);
  assert.equal(into.id, `${PROXY_PREFIX}${refKey('X')}>container:c_in`);
  assert.equal(into.fromKey, refKey('X'));
  assert.equal(into.toKey, 'container:c_in');
  assert.deepEqual(into.from, elementEndpoint(nodeRef('X')));
  assert.deepEqual(into.to, { kind: 'container', container: cIn });
  assert.deepEqual(into.fromRect, xRect);
  assert.deepEqual(into.toRect, collapsedRect);
  assert.equal(into.sources.length, 2, '两条同向箭头合并为一条');
  assert.equal(into.sources[0], arrows[0]);
  assert.equal(into.sources[1], arrows[1]);
  assert.deepEqual(into.sources.map((arrow) => `${arrow.from.name}->${arrow.to.name}`), ['X->I1', 'X->I2']);
  assert.equal(into.arrow, arrows[0], '代表箭头 = sources[0]');

  // c. 容器内两张不同卡 → 外部卡 X：合并为 C → X
  assert.equal(out.proxy, true);
  assert.equal(out.id, `${PROXY_PREFIX}container:c_in>${refKey('X')}`);
  assert.equal(out.fromKey, 'container:c_in');
  assert.equal(out.toKey, refKey('X'));
  assert.deepEqual(out.from, { kind: 'container', container: cIn });
  assert.deepEqual(out.to, elementEndpoint(nodeRef('X')));
  assert.deepEqual(out.fromRect, collapsedRect);
  assert.deepEqual(out.toRect, xRect);
  assert.equal(out.sources.length, 2);
  assert.equal(out.sources[0], arrows[2]);
  assert.equal(out.sources[1], arrows[3]);
  assert.deepEqual(out.sources.map((arrow) => `${arrow.from.name}->${arrow.to.name}`), ['I1->X', 'I2->X']);
  assert.equal(out.arrow, arrows[2]);

  // d. 反向不合并
  assert.notEqual(into.id, out.id);
  assert.equal(projectedNodeKey(into.to), 'container:c_in');
  assert.equal(projectedNodeKey(out.from), 'container:c_in');
  assert.equal(projectedNodeKey(into.from), refKey('X'));
});

check('收起矩形贴原容器右上角（大容器 / 小容器 / 单边超限）', () => {
  const cIn = container('c_in', C_IN);
  const rect = collapsedContainerRect(cIn);
  assert.equal(rect.x + rect.w, cIn.x + cIn.w, '右边缘与原容器右边缘一致');
  assert.equal(rect.y, cIn.y, '上边缘与原容器上边缘一致');
  assert.equal(rect.w, Math.min(cIn.w, COLLAPSED_CONTAINER_MAX_W));
  assert.equal(rect.h, Math.min(cIn.h, COLLAPSED_CONTAINER_MAX_H));
  assert.deepEqual(rect, { x: 140, y: 80, w: 240, h: 148 });

  // 宽 < 240、高 < 148 的小容器：视觉盒尺寸不变，left 不左移、上边不下移。
  const small = container('c_small_rect', { x: 300.5, y: 120.25, w: 180, h: 90 }, true);
  const smallRect = collapsedContainerRect(small);
  assert.deepEqual(smallRect, { x: 300.5, y: 120.25, w: 180, h: 90 });
  assert.equal(smallRect.x + smallRect.w, small.x + small.w);
  assert.equal(smallRect.y, small.y);
  assert.equal(smallRect.w, Math.min(small.w, COLLAPSED_CONTAINER_MAX_W));
  assert.equal(smallRect.h, Math.min(small.h, COLLAPSED_CONTAINER_MAX_H));

  // 仅宽超限 / 仅高超限
  const wideOnly = container('c_wide', { x: 10, y: 20, w: 500, h: 100 }, true);
  assert.deepEqual(collapsedContainerRect(wideOnly), { x: 270, y: 20, w: 240, h: 100 });
  assert.equal(collapsedContainerRect(wideOnly).x + collapsedContainerRect(wideOnly).w, 510);
  const tallOnly = container('c_tall', { x: 10, y: 20, w: 200, h: 300 }, true);
  assert.deepEqual(collapsedContainerRect(tallOnly), { x: 10, y: 20, w: 200, h: 148 });
  assert.equal(collapsedContainerRect(tallOnly).y, 20);
});

check('a/c. 展开⇄收起互为逆操作：右上角锚点不变，往返回到原数据矩形（大/小容器）', () => {
  const cases = [
    { x: 100, y: 80, w: 300, h: 260 }, // 大容器：宽高都超上限
    { x: 300.5, y: 120.25, w: 180, h: 90 }, // 小容器：宽高都未超上限
    { x: 10, y: 20, w: 500, h: 100 }, // 仅宽超限
    { x: 10, y: 20, w: 200, h: 300 }, // 仅高超限
  ];
  for (const data of cases) {
    const expanded = expandedContainerRect(data);
    assert.deepEqual(expanded, { x: data.x, y: data.y, w: data.w, h: data.h }, '展开矩形 = 数据矩形');
    const collapsedBox = collapsedContainerRect(data);
    assert.equal(collapsedBox.x + collapsedBox.w, expanded.x + expanded.w, '两态共享右边缘锚点');
    assert.equal(collapsedBox.y, expanded.y, '两态共享上边缘锚点');
    // 展开是收起的逆操作：以收起盒右上角为锚点还原数据宽高，回到原 {x,y,w,h}。
    const restored = expandedContainerRect({
      x: collapsedBox.x + collapsedBox.w - data.w,
      y: collapsedBox.y,
      w: data.w,
      h: data.h,
    });
    assert.deepEqual(restored, expanded, '收起→展开应回到原展开矩形（左上角与宽高完全一致）');
    // containerVisualRect 在两态分别返回收起盒 / 展开矩形。
    assert.deepEqual(containerVisualRect({ ...data, collapsed: true }), collapsedBox, 'collapsed=true 返回收起盒');
    assert.deepEqual(containerVisualRect({ ...data, collapsed: false }), expanded, 'collapsed=false 返回展开矩形');
    assert.deepEqual(containerVisualRect(data), expanded, '未设置 collapsed 视为展开');
    // expandedContainerRect 不读 collapsed：即便带 collapsed:true 也按数据矩形还原。
    assert.deepEqual(expandedContainerRect({ ...data, collapsed: true }), expanded);
    // 展开矩形与收起盒的宽高关系：展开宽 >= 收起宽，展开高 >= 收起高。
    assert.ok(expanded.w >= collapsedBox.w && expanded.h >= collapsedBox.h);
    assert.equal(collapsedBox.w, Math.min(data.w, COLLAPSED_CONTAINER_MAX_W));
    assert.equal(collapsedBox.h, Math.min(data.h, COLLAPSED_CONTAINER_MAX_H));
  }
});

check('b. 收起盒移动后展开：以拖动后的收起盒右上角为锚点，宽高恢复数据值', () => {
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1'] }, positions);
  const base = { id: 'c_move', title: 'c_move', x: 80, y: 80, w: 300, h: 260 };
  const collapsed = { ...base, collapsed: true };
  const sheet = makeSheet(positions, [collapsed]);
  const membersBefore = containerMembers(doc, sheet, 'c_move').elements.map((ref) => ref.name);
  assert.deepEqual(membersBefore, ['I1', 'I2'], '成员判定按展开数据矩形中心点');
  const boxBefore = containerVisualRect(collapsed);
  assert.deepEqual(boxBefore, collapsedContainerRect(base));

  // 收起态拖动：数据 x/y 随指针 delta 改变（dx=40, dy=25），w/h 不变。
  const dx = 40;
  const dy = 25;
  const movedData = { ...collapsed, x: base.x + dx, y: base.y + dy };
  const movedBox = containerVisualRect(movedData);
  assert.deepEqual(movedBox, { ...boxBefore, x: boxBefore.x + dx, y: boxBefore.y + dy }, '视觉盒随数据等量位移');
  assert.deepEqual(
    containerMembers(doc, makeSheet(positions, [movedData]), 'c_move').elements.map((ref) => ref.name),
    membersBefore,
    '拖动收起盒不改变成员判定结果',
  );

  // 展开：数据层不改写 x/y/w/h（仅保留拖动产生的 delta）；展开矩形 = 数据矩形。
  const expandedAfter = containerVisualRect({ ...movedData, collapsed: false });
  assert.deepEqual(expandedAfter, { x: base.x + dx, y: base.y + dy, w: base.w, h: base.h }, '宽高回到数据 w/h');
  assert.equal(expandedAfter.x + expandedAfter.w, movedBox.x + movedBox.w, '展开后右边缘 = 拖动后收起盒右边缘');
  assert.equal(expandedAfter.y, movedBox.y, '展开后上边缘 = 拖动后收起盒上边缘');
  assert.equal(expandedAfter.x, movedBox.x + movedBox.w - expandedAfter.w, 'x = 收起盒右 - 数据宽（以右上角为锚点）');
  assert.equal(expandedAfter.x, base.x + dx, 'x 只含拖动位移');
  assert.equal(expandedAfter.y, base.y + dy, 'y 只含拖动位移');
  assert.equal(movedData.w, base.w, '拖动不改变数据宽');
  assert.equal(movedData.h, base.h, '拖动不改变数据高');

  // 再收起 / 再展开往返，仍回到同一个数据矩形。
  const recollapsed = containerVisualRect({ ...movedData, collapsed: true });
  assert.deepEqual(recollapsed, movedBox, '再次收起回到移动后的收起盒');
  assert.equal(recollapsed.x + recollapsed.w, expandedAfter.x + expandedAfter.w);
  assert.equal(recollapsed.y, expandedAfter.y);
  assert.deepEqual(containerVisualRect({ ...movedData, collapsed: false }), expandedAfter, '再次展开回到移动后的数据矩形');
});

check('e. 两端都在同一个收起容器内：丢弃（内部箭头不显示）', () => {
  const positions = { I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ I1: ['I2'], I2: ['I1'] }, positions);
  const sheet = makeSheet(positions, [container('c_in', C_IN)]);
  const arrows = sheetArrows(doc, sheet);
  assert.equal(arrows.length, 2, '原有两个可见箭头');
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  assert.deepEqual(projected, [], '收在同容器的内部箭头全部丢弃');
});

check('f. 两个不同收起容器之间：容器 ↔ 容器保留并合并同向', () => {
  const positions = { I1: POSITIONS.I1, I2: POSITIONS.I2, J1: POSITIONS.J1, J2: POSITIONS.J2 };
  const doc = makeDoc({ I1: ['J1', 'J2'], I2: ['J1'], J1: ['I1'] }, positions);
  const cIn = container('c_in', C_IN);
  const cJ = container('c_j', C_J);
  const sheet = makeSheet(positions, [cIn, cJ]);
  const arrows = sheetArrows(doc, sheet);
  assert.deepEqual(
    arrows.map((arrow) => `${arrow.from.name}->${arrow.to.name}`),
    ['I1->J1', 'I1->J2', 'I2->J1', 'J1->I1'],
  );
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  assert.equal(projected.length, 2, 'C_in→C_j 与 C_j→C_in');
  const [forward, backward] = projected;
  assert.equal(forward.proxy, true);
  assert.equal(forward.id, `${PROXY_PREFIX}container:c_in>container:c_j`);
  assert.deepEqual(forward.from, { kind: 'container', container: cIn });
  assert.deepEqual(forward.to, { kind: 'container', container: cJ });
  assert.deepEqual(forward.fromRect, collapsedContainerRect(cIn));
  assert.deepEqual(forward.toRect, collapsedContainerRect(cJ));
  assert.equal(forward.sources.length, 3, 'C_in→C_j 的三条同向箭头合并为一条');
  assert.deepEqual(forward.sources, [arrows[0], arrows[1], arrows[2]]);
  assert.equal(forward.arrow, arrows[0]);
  assert.equal(backward.proxy, true);
  assert.equal(backward.id, `${PROXY_PREFIX}container:c_j>container:c_in`);
  assert.deepEqual(backward.from, { kind: 'container', container: cJ });
  assert.deepEqual(backward.to, { kind: 'container', container: cIn });
  assert.deepEqual(backward.sources, [arrows[3]]);
});

check('g. 嵌套 / 重叠收起容器：成员归面积最小者，并列取先出现者', () => {
  // 重叠：I1 同时落在 c_big 与 c_small 内；I2 只落在 c_big 内。
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'] }, positions);
  const cBig = container('c_big', { x: 80, y: 80, w: 420, h: 260 }, true); // 面积 109200
  const cSmall = container('c_small', { x: 100, y: 90, w: 180, h: 70 }, true); // 面积 12600
  const sheet = makeSheet(positions, [cBig, cSmall]);
  const arrows = sheetArrows(doc, sheet);
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  assert.equal(projected.length, 2);
  const [toSmall, toBig] = projected;
  assert.equal(toSmall.to.kind, 'container');
  assert.equal(toSmall.to.container.id, 'c_small', 'I1 应归面积更小的 c_small（即使它排在后面）');
  assert.deepEqual(toSmall.sources.map((arrow) => arrow.to.name), ['I1']);
  assert.equal(toBig.to.kind, 'container');
  assert.equal(toBig.to.container.id, 'c_big', 'I2 只落在 c_big 内');
  assert.deepEqual(toBig.sources.map((arrow) => arrow.to.name), ['I2']);

  // 面积并列：保留 sheet.containers 中先出现者。
  const tieDoc = makeDoc({ X: ['I1'] }, { X: POSITIONS.X, I1: POSITIONS.I1 });
  const first = container('c_first', { x: 80, y: 80, w: 300, h: 200 }, true);
  const second = container('c_second', { x: 80, y: 80, w: 300, h: 200 }, true);
  const tieSheet = makeSheet({ X: POSITIONS.X, I1: POSITIONS.I1 }, [first, second]);
  const tieProjected = projectCollapsedArrows(tieDoc, tieSheet, sheetArrows(tieDoc, tieSheet));
  assert.equal(tieProjected.length, 1);
  assert.equal(tieProjected[0].to.container.id, 'c_first', '面积并列时取先出现的容器');
});

check('代理箭头 id 前缀/谓词；容器↔卡片代理 id 稳定，可存自定义锚点驱动几何', () => {
  assert.equal(COLLAPSED_PROXY_ID_PREFIX, PROXY_PREFIX);
  assert.equal(isCollapsedProxyArrowId(`${PROXY_PREFIX}abc`), true);
  assert.equal(isCollapsedProxyArrowId('collapsed:abc'), false, '旧前缀不再视为代理（避免与真实类型名冲突）');
  assert.equal(isCollapsedProxyArrowId('节点\0X>节点\0I1'), false);
  assert.equal(isCollapsedProxyArrowId(''), false);
  assert.equal(isCollapsedProxyArrowId(null), false);

  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'], I1: ['X'], I2: ['X'] }, positions);
  const cIn = container('c_in', C_IN);
  const sheet = makeSheet(positions, [cIn]);
  const arrows = sheetArrows(doc, sheet);
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  const into = projected.find((entry) => entry.proxy && entry.from.kind === 'element' && entry.to.kind === 'container');
  const out = projected.find((entry) => entry.proxy && entry.from.kind === 'container' && entry.to.kind === 'element');
  assert.ok(into && out, '应同时有 元素→容器 与 容器→元素 代理箭头');
  assert.equal(into.id, `${PROXY_PREFIX}${refKey('X')}>container:c_in`);
  assert.equal(out.id, `${PROXY_PREFIX}container:c_in>${refKey('X')}`);
  assert.ok(isCollapsedProxyArrowId(into.id), '代理箭头 id 带控制字符前缀');

  // 重复投影、收起→展开→再收起，代理 id 保持稳定（除非改名/删元素）。
  assert.equal(
    projectCollapsedArrows(doc, sheet, arrows).find((entry) => entry.proxy && entry.to.kind === 'container')?.id,
    into.id,
    '重复投影 id 稳定',
  );
  const expandedSheet = makeSheet(positions, [{ ...cIn, collapsed: false }]);
  assert.equal(
    projectCollapsedArrows(doc, expandedSheet, sheetArrows(doc, expandedSheet)).some((entry) => entry.proxy),
    false,
    '展开态无代理箭头',
  );
  assert.equal(
    projectCollapsedArrows(doc, sheet, sheetArrows(doc, sheet)).find(
      (entry) => entry.proxy && entry.from.kind === 'element' && entry.to.kind === 'container',
    )?.id,
    into.id,
    '重新收起后代理 id 仍稳定',
  );

  // 将自定义锚点以代理 id 存入 sheet.arrowAnchors，几何端点落在指定锚点（相对收起盒 / 元素矩形）。
  const anchors = { source: { x: 40, y: 0, side: 'top' }, target: { x: 0, y: 50, side: 'left' } };
  const anchoredSheet = { ...sheet, arrowAnchors: { [into.id]: anchors } };
  assert.deepEqual(anchoredSheet.arrowAnchors[into.id], anchors);
  assert.deepEqual(into.to, { kind: 'container', container: cIn });
  assert.equal(into.toRect.x, 140, '容器端矩形为右上角对齐的收起盒');
  const defaultGeometry = computeArrowGeometry(into.fromRect, into.toRect, 0);
  const customGeometry = computeArrowGeometry(into.fromRect, into.toRect, 0, anchors);
  assert.deepEqual(customGeometry.start, { x: into.fromRect.x + 40, y: into.fromRect.y });
  assert.deepEqual(customGeometry.end, { x: into.toRect.x, y: into.toRect.y + 50 });
  assert.notDeepEqual(customGeometry.start, defaultGeometry.start, '自定义 source 与默认不同');
  assert.notDeepEqual(customGeometry.end, defaultGeometry.end, '自定义 target 与默认不同');
});

check('容器↔容器代理箭头 id 稳定，可存自定义锚点驱动几何', () => {
  const positions = { I1: POSITIONS.I1, I2: POSITIONS.I2, J1: POSITIONS.J1, J2: POSITIONS.J2 };
  const doc = makeDoc({ I1: ['J1', 'J2'], I2: ['J1'] }, positions);
  const cIn = container('c_in', C_IN);
  const cJ = container('c_j', C_J);
  const sheet = makeSheet(positions, [cIn, cJ]);
  const projected = projectCollapsedArrows(doc, sheet, sheetArrows(doc, sheet));
  const forward = projected.find(
    (entry) => entry.proxy && entry.from.kind === 'container' && entry.to.kind === 'container',
  );
  assert.ok(forward, '应保留容器↔容器代理箭头');
  assert.equal(forward.id, `${PROXY_PREFIX}container:c_in>container:c_j`);
  assert.equal(forward.sources.length, 3, '合并后的代理箭头 id 基于视觉节点');
  assert.ok(isCollapsedProxyArrowId(forward.id));
  assert.deepEqual(forward.fromRect, { x: 140, y: 80, w: 240, h: 148 });
  assert.deepEqual(forward.toRect, { x: 540, y: 80, w: 240, h: 148 });
  const anchors = { source: { x: 120, y: 0, side: 'top' }, target: { x: 240, y: 74, side: 'right' } };
  const geometry = computeArrowGeometry(forward.fromRect, forward.toRect, 0, anchors);
  assert.deepEqual(geometry.start, { x: forward.fromRect.x + 120, y: forward.fromRect.y });
  assert.deepEqual(geometry.end, { x: forward.toRect.x + 240, y: forward.toRect.y + 74 });
});

check('reconcileEditor：保留/夹紧代理锚点，展开期间保留，真实箭头规则不变', () => {
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'], I1: ['X'], I2: ['X'] }, positions);
  const cIn = container('c_in', C_IN);
  const collapsedSheet = makeSheet(positions, [cIn]);
  const arrows = sheetArrows(doc, collapsedSheet);
  const proxy = projectCollapsedArrows(doc, collapsedSheet, arrows).find(
    (entry) => entry.proxy && entry.from.kind === 'element' && entry.to.kind === 'container',
  );
  assert.ok(proxy, '应有元素→容器代理箭头');
  const realArrowId = arrows[0].id; // X→I1
  const rawProxy = {
    source: { x: 500, y: 0, side: 'top' }, // 形状合法但超出 X 卡片宽 → 夹到 202
    target: { x: 0, y: 500, side: 'left' }, // 形状合法但超出收起盒高 → 夹到 134
  };
  const rawReal = { target: { x: 0, y: 500, side: 'left' } }; // 夹到 I1 卡片（h=38 → y=24）
  const raw = {
    [proxy.id]: rawProxy,
    [realArrowId]: rawReal,
    'bogus:arrow': { source: { x: 10, y: 0, side: 'top' } },
  };
  const ui = { sidebarOpen: false, railOpen: false, activeType: null };
  const snapshot = {
    doc,
    layout: { sheets: [{ ...collapsedSheet, arrowAnchors: raw }], ui },
  };
  const reconciled = reconcileEditor(snapshot);
  const sheetOut = reconciled.layout.sheets[0];
  const anchorsOut = sheetOut.arrowAnchors ?? {};
  assert.deepEqual(
    anchorsOut[proxy.id],
    {
      source: { x: 202, y: 0, side: 'top' },
      target: { x: 0, y: 134, side: 'left' },
    },
    '代理锚点保留并按当前投影矩形（元素 rect / 收起盒 rect）夹紧',
  );
  assert.deepEqual(
    anchorsOut[realArrowId],
    { target: { x: 0, y: 24, side: 'left' } },
    '真实箭头锚点仍按原规则夹紧',
  );
  assert.equal(Object.prototype.hasOwnProperty.call(anchorsOut, 'bogus:arrow'), false, '非真实且非代理 id 仍被清理');
  assert.equal(sheetOut.containers[0].collapsed, true, '收起状态保持');

  // 展开容器后：代理 id 的合法锚点继续保留（不按已失效的收起矩形夹紧），避免展开 / 重开丢锚点。
  const expandedSheet = { ...sheetOut, containers: [{ ...cIn, collapsed: false }], arrowAnchors: raw };
  const expandedOut =
    reconcileEditor({ doc, layout: { sheets: [expandedSheet], ui } }).layout.sheets[0].arrowAnchors ?? {};
  assert.deepEqual(expandedOut[proxy.id], rawProxy, '展开期间保留形状合法代理锚点原样');
  assert.deepEqual(expandedOut[realArrowId], { target: { x: 0, y: 24, side: 'left' } });

  // 再收起：按当前收起盒重新夹紧。
  const recollapsedSheet = { ...expandedSheet, containers: [cIn] };
  const recollapsedOut =
    reconcileEditor({ doc, layout: { sheets: [recollapsedSheet], ui } }).layout.sheets[0].arrowAnchors ?? {};
  assert.deepEqual(
    recollapsedOut[proxy.id],
    {
      source: { x: 202, y: 0, side: 'top' },
      target: { x: 0, y: 134, side: 'left' },
    },
    '重新收起后按收起盒矩形再次夹紧',
  );
});

check('exportProject / parseProjectText 往返保留代理锚点（收起夹紧、展开不丢）', () => {
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'], I1: ['X'], I2: ['X'] }, positions);
  const cIn = container('c_in', C_IN);
  const collapsedSheet = makeSheet(positions, [cIn]);
  const arrows = sheetArrows(doc, collapsedSheet);
  const proxy = projectCollapsedArrows(doc, collapsedSheet, arrows).find(
    (entry) => entry.proxy && entry.from.kind === 'element' && entry.to.kind === 'container',
  );
  assert.ok(proxy, '应有元素→容器代理箭头');
  const rawProxy = {
    source: { x: 500, y: 0, side: 'top' },
    target: { x: 0, y: 500, side: 'left' },
  };
  const rawReal = { target: { x: 0, y: 500, side: 'left' } };
  const expectedProxy = {
    source: { x: 202, y: 0, side: 'top' },
    target: { x: 0, y: 134, side: 'left' },
  };
  const expectedReal = { target: { x: 0, y: 24, side: 'left' } };
  const ui = { sidebarOpen: false, railOpen: false, activeType: null };
  const view = { activeSheetId: collapsedSheet.id, views: {} };
  const snapshot = {
    doc,
    layout: {
      sheets: [
        {
          ...collapsedSheet,
          arrowAnchors: { [proxy.id]: rawProxy, [arrows[0].id]: rawReal },
        },
      ],
      ui,
    },
  };
  const exported = exportProject(snapshot, view);
  const exportedSheet = exported.editor.sheets.find((sheet) => sheet.id === collapsedSheet.id);
  assert.deepEqual(exportedSheet.arrowAnchors[proxy.id], expectedProxy, '导出保留代理锚点并按收起盒/元素矩形夹紧');
  assert.deepEqual(exportedSheet.arrowAnchors[arrows[0].id], expectedReal, '导出普通箭头锚点规则不变');
  const parsed = parseProjectText(JSON.stringify(exported));
  const parsedSheet = parsed.snapshot.layout.sheets.find((sheet) => sheet.id === collapsedSheet.id);
  assert.deepEqual(parsedSheet.arrowAnchors[proxy.id], expectedProxy, '导入后代理锚点仍在且被夹紧');
  assert.deepEqual(parsedSheet.arrowAnchors[arrows[0].id], expectedReal, '导入后普通箭头锚点不变');

  // 展开态导出 / 导入：形状合法的代理锚点仍保留（不因当前无投影被剪掉）。
  const expandedSnapshot = {
    doc,
    layout: {
      sheets: [
        {
          ...collapsedSheet,
          containers: [{ ...cIn, collapsed: false }],
          arrowAnchors: { [proxy.id]: expectedProxy },
        },
      ],
      ui,
    },
  };
  const exportedExpanded = exportProject(expandedSnapshot, view);
  const exportedExpandedSheet = exportedExpanded.editor.sheets.find((sheet) => sheet.id === collapsedSheet.id);
  assert.deepEqual(exportedExpandedSheet.arrowAnchors[proxy.id], expectedProxy, '展开态导出仍保留代理锚点');
  const parsedExpanded = parseProjectText(JSON.stringify(exportedExpanded));
  const parsedExpandedSheet = parsedExpanded.snapshot.layout.sheets.find((sheet) => sheet.id === collapsedSheet.id);
  assert.deepEqual(parsedExpandedSheet.arrowAnchors[proxy.id], expectedProxy, '展开态导入仍保留代理锚点');
});

check('前缀隔离：真实类型名以 collapsed: 开头时，真实箭头不被误判为代理', () => {
  const TYPE = 'collapsed:foo';
  const type = {
    name: TYPE,
    builtin: false,
    primary: false,
    cardFields: [],
    fields: [
      {
        name: '引用',
        type: 'enum',
        source: 'reference',
        enumType: TYPE,
        multiple: true,
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
        default: [],
      },
    ],
    elements: {
      A: { values: { 引用: ['B'] } },
      B: { values: { 引用: [] } },
    },
    elementOrder: ['A', 'B'],
  };
  const doc = {
    name: '前缀冲突',
    types: [type],
    localization: { languages: ['zh-CN'], displayLanguage: 'zh-CN', sourceLanguage: 'zh-CN' },
  };
  const sheet = {
    id: 'sheet-prefix',
    name: '页',
    hiddenTypes: [],
    visible: { [TYPE]: ['A', 'B'] },
    positions: { [TYPE]: { A: { x: 0, y: 0 }, B: { x: 400, y: 0 } } },
    tables: [],
    textBoxes: [],
    containers: [],
    shapes: [],
  };
  const arrows = sheetArrows(doc, sheet);
  assert.equal(arrows.length, 1);
  const realId = arrows[0].id;
  assert.ok(realId.startsWith('collapsed:'), '真实箭头 id 以类型名 collapsed: 开头（旧前缀会冲突）');
  assert.equal(isCollapsedProxyArrowId(realId), false, '新前缀（NUL 开头）不会误判真实箭头');
  assert.equal(isCollapsedProxyArrowId(`collapsed:${refKey('X')}>container:c_in`), false, '无 NUL 前缀不视为代理');
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  assert.equal(projected[0].id, realId);
  assert.equal(projected[0].proxy, false);

  // 真实箭头锚点仍按真实逻辑夹紧（B 卡片 h=38 → y 夹到 24）；陈旧的非 NUL 前缀 key 被清理。
  const raw = {
    [realId]: { target: { x: 0, y: 500, side: 'left' } },
    'collapsed:stale>not-a-real-arrow': { source: { x: 10, y: 0, side: 'top' } },
  };
  const ui = { sidebarOpen: false, railOpen: false, activeType: null };
  const reconciled = reconcileEditor({ doc, layout: { sheets: [{ ...sheet, arrowAnchors: raw }], ui } });
  const anchorsOut = reconciled.layout.sheets[0].arrowAnchors ?? {};
  assert.deepEqual(
    anchorsOut[realId],
    { target: { x: 0, y: 24, side: 'left' } },
    '真实箭头按真实端点逻辑夹紧（不被当成代理跳过夹紧）',
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(anchorsOut, 'collapsed:stale>not-a-real-arrow'),
    false,
    '非真实且非代理的旧前缀 key 被清理',
  );
});

check('改名迁移：元素改名 / 类型改名后代理锚点 key 迁到新 id，旧 id 不残留', () => {
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'], I1: ['X'], I2: ['X'] }, positions);
  const cIn = container('c_in', C_IN);
  const sheet = makeSheet(positions, [cIn]);
  const arrows = sheetArrows(doc, sheet);
  const projected = projectCollapsedArrows(doc, sheet, arrows);
  const into = projected.find((entry) => entry.proxy && entry.from.kind === 'element' && entry.to.kind === 'container');
  const out = projected.find((entry) => entry.proxy && entry.from.kind === 'container' && entry.to.kind === 'element');
  assert.ok(into && out);
  const anchors = {
    [into.id]: { source: { x: 40, y: 0, side: 'top' }, target: { x: 0, y: 50, side: 'left' } },
    [out.id]: { source: { x: 120, y: 0, side: 'top' }, target: { x: 30, y: 38, side: 'bottom' } },
  };
  const ui = { sidebarOpen: false, railOpen: false, activeType: null };
  const state = { doc, layout: { sheets: [{ ...sheet, arrowAnchors: anchors }], ui } };

  // 元素改名 X → X2
  const renamed = renameElement(state, NODE, 'X', 'X2');
  const renamedSheet = renamed.state.layout.sheets[0];
  const newIntoId = `${PROXY_PREFIX}${refKey('X2')}>container:c_in`;
  const newOutId = `${PROXY_PREFIX}container:c_in>${refKey('X2')}`;
  assert.deepEqual(renamedSheet.arrowAnchors[newIntoId], anchors[into.id], '元素改名后入向代理锚点迁到新 id');
  assert.deepEqual(renamedSheet.arrowAnchors[newOutId], anchors[out.id], '元素改名后出向代理锚点迁到新 id');
  assert.equal(Object.prototype.hasOwnProperty.call(renamedSheet.arrowAnchors, into.id), false, '元素改名后旧 id 不残留（入向）');
  assert.equal(Object.prototype.hasOwnProperty.call(renamedSheet.arrowAnchors, out.id), false, '元素改名后旧 id 不残留（出向）');

  // 展开期间的元素改名同样迁移（保留集含「全部容器临时收起」的投影）。
  const expandedRenamed = renameElement(
    { doc, layout: { sheets: [{ ...sheet, containers: [{ ...cIn, collapsed: false }], arrowAnchors: anchors }], ui } },
    NODE,
    'X',
    'X2',
  ).state.layout.sheets[0];
  assert.deepEqual(expandedRenamed.arrowAnchors[newIntoId], anchors[into.id], '展开期间元素改名也迁移代理锚点');
  assert.equal(Object.prototype.hasOwnProperty.call(expandedRenamed.arrowAnchors, into.id), false, '展开期间元素改名后旧 id 不残留');

  // 类型改名：节点 → 节点2（在元素改名后的状态上继续）
  const oldType = renamed.state.doc.types[0];
  const meta = {
    name: '节点2',
    primary: oldType.primary,
    ...(oldType.icon !== undefined ? { icon: oldType.icon } : {}),
    ...(oldType.cardStyle !== undefined ? { cardStyle: oldType.cardStyle } : {}),
    cardFields: oldType.cardFields.slice(),
    fields: oldType.fields,
  };
  const typeRenamed = updateEnumType(renamed.state, NODE, meta);
  const typeSheet = typeRenamed.state.layout.sheets[0];
  const typeIntoId = `${PROXY_PREFIX}${elementRefKey({ type: '节点2', name: 'X2' })}>container:c_in`;
  const typeOutId = `${PROXY_PREFIX}container:c_in>${elementRefKey({ type: '节点2', name: 'X2' })}`;
  assert.deepEqual(typeSheet.arrowAnchors[typeIntoId], anchors[into.id], '类型改名后入向代理锚点迁到新 id');
  assert.deepEqual(typeSheet.arrowAnchors[typeOutId], anchors[out.id], '类型改名后出向代理锚点迁到新 id');
  assert.equal(Object.prototype.hasOwnProperty.call(typeSheet.arrowAnchors, newIntoId), false, '类型改名后旧类型名 id 不残留（入向）');
  assert.equal(Object.prototype.hasOwnProperty.call(typeSheet.arrowAnchors, newOutId), false, '类型改名后旧类型名 id 不残留（出向）');
  const reconciled = reconcileEditor(typeRenamed.state).layout.sheets[0].arrowAnchors ?? {};
  assert.deepEqual(reconciled[typeIntoId], anchors[into.id], 'reconcile 后新代理锚点仍保留');
  assert.deepEqual(reconciled[typeOutId], anchors[out.id], 'reconcile 后新代理锚点仍保留');
});

check('陈旧代理锚点清理：删容器 / 清引用 / 改名旧 id 被剪，重建同名不复活', () => {
  const positions = { X: POSITIONS.X, I1: POSITIONS.I1, I2: POSITIONS.I2 };
  const doc = makeDoc({ X: ['I1', 'I2'], I1: ['X'], I2: ['X'] }, positions);
  const cIn = container('c_in', C_IN);
  const sheet = makeSheet(positions, [cIn]);
  const arrows = sheetArrows(doc, sheet);
  const proxy = projectCollapsedArrows(doc, sheet, arrows).find(
    (entry) => entry.proxy && entry.from.kind === 'element' && entry.to.kind === 'container',
  );
  assert.ok(proxy);
  const rawAnchors = { [proxy.id]: { source: { x: 40, y: 0, side: 'top' } } };
  const ui = { sidebarOpen: false, railOpen: false, activeType: null };
  const snap = (docValue, sheetValue) => ({ doc: docValue, layout: { sheets: [sheetValue], ui } });

  // 展开期间保留（所有现存容器临时视为收起仍在保留集）
  const expanded = reconcileEditor(
    snap(doc, { ...sheet, containers: [{ ...cIn, collapsed: false }], arrowAnchors: rawAnchors }),
  );
  assert.deepEqual(expanded.layout.sheets[0].arrowAnchors?.[proxy.id], rawAnchors[proxy.id], '展开期间代理锚点保留');

  // 删除容器：陈旧代理锚点被剪掉；再建同名同 id 容器不会复活旧锚点。
  const noContainerState = reconcileEditor(snap(doc, { ...sheet, containers: [], arrowAnchors: rawAnchors }));
  assert.equal(noContainerState.layout.sheets[0].arrowAnchors, undefined, '删除容器后陈旧代理锚点被清理');
  const revived = reconcileEditor({
    doc: noContainerState.doc,
    layout: {
      sheets: [{ ...noContainerState.layout.sheets[0], containers: [{ ...cIn }] }],
      ui,
    },
  });
  assert.equal(revived.layout.sheets[0].arrowAnchors, undefined, '重建同 id 容器后旧锚点不会复活');

  // 清除引用（没有代理箭头）：被剪掉。
  const noRefsDoc = makeDoc({ X: [], I1: [], I2: [] }, positions);
  const noRefs = reconcileEditor(snap(noRefsDoc, { ...sheet, arrowAnchors: rawAnchors }));
  assert.equal(noRefs.layout.sheets[0].arrowAnchors, undefined, '清除引用后陈旧代理锚点被清理');

  // 改名后：旧代理 id 不残留；遗留的旧 id 锚点在 reconcile 时被剪掉。
  const renamed = renameElement(snap(doc, { ...sheet, arrowAnchors: rawAnchors }), NODE, 'X', 'X2');
  const renamedSheet = renamed.state.layout.sheets[0];
  const renamedNewId = `${PROXY_PREFIX}${refKey('X2')}>container:c_in`;
  assert.ok(renamedSheet.arrowAnchors[renamedNewId], '改名后锚点迁到新代理 id');
  assert.equal(Object.prototype.hasOwnProperty.call(renamedSheet.arrowAnchors, proxy.id), false, '改名后旧代理 id 不残留');
  const staleOld = reconcileEditor({
    doc: renamed.state.doc,
    layout: { sheets: [{ ...renamedSheet, arrowAnchors: rawAnchors }], ui },
  });
  assert.equal(staleOld.layout.sheets[0].arrowAnchors, undefined, '改名后遗留的旧代理 id 在 reconcile 时被剪掉');
});

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`\n容器箭头投影纯模型回归失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`\n容器箭头投影纯模型回归通过：${results.length}/${results.length}`);
