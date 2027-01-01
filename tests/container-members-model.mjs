#!/usr/bin/env node
/**
 * 容器显式成员归属 · 纯模型测试（不启动 Electron / 浏览器）。
 *
 * 用 jiti 直接加载 src/loom 的模型层，真实构造 doc / sheet / EditorSnapshot，覆盖规格第 6 节：
 *  1. R2 排他：重叠容器取面积最小者；面积并列取 sheet.containers 中先出现者；
 *  2. R3：卡片移入 / 移出 / 移入重叠区 / 移到无容器处 → 显式成员正确迁移且不影响其它对象；
 *  3. R4：缩小容器让成员退出（可归入另一容器）；扩大容器纳入无主对象；不夺取已有归属对象；
 *  4. R5：容器移动带动显式成员（卡片 / 表格 / 文本框 / 形状）；不吸沿途对象；
 *  5. 迁移：旧文档（无 members）→ 唯一归属；显式空数组不迁移；再次 reconcile 引用稳定；
 *  6. R6：删除对象 / 类型、元素 / 类型重命名后成员引用正确；删除容器成员变无主；
 *  7. 序列化往返：members 总是写出；[] 保持为空且不被迁移；
 *  8. 快照级撤销（归属变化与位置变化同处一次落定前后的快照）与 containerMembers 旧调用回退兼容。
 *  9. S1：R4 缩小容器保留隐藏成员；重新显示后仍是成员；可见成员正常退出；
 * 10. S2：混合文档（旧容器 + 显式容器）导出先迁移成员，代理投影 / 保留 / 成员写出保持一致；
 * 11. S5：损坏数据跨容器重复声明同一成员 → 按 R2 归唯一容器，再次 reconcile 引用稳定。
 * 12. S1 补：未经 reconcile 的损坏快照中失效成员引用在 R4 落定后被移除，隐藏成员仍保留。
 * 13. R3 视觉落定：收起容器只认收起盒，不吞展开数据矩形内但收起盒外的卡片。
 * 14. R3 视觉落定：多个收起容器重叠取视觉面积最小者；并列取先出现者。
 * 15. R4 视觉纳入：收起容器改宽高不吞收起盒外的无主卡片；退出判定仍按数据矩形。
 * 16. R4 退出重新归属按视觉矩形：不并入收起盒外的数据矩形容器。
 * 17. 迁移默认语义：旧文档收起容器仍按展开数据矩形迁移成员（防御断言）。
 *
 * 用法：node tests/container-members-model.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const documentMod = await jiti.import('../src/loom/document.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');
const { exportProject, parseProjectText, serializeProject } = await jiti.import('../src/loom/serialize.ts');
const { collapsedProxyIdsForRetention } = await jiti.import('../src/loom/containerArrows.ts');
const { elementRefKey } = await jiti.import('../src/loom/types.ts');

const TYPE = '节点';
const SHEET_ID = 'sheet-1';
const UI = { sidebarOpen: false, railOpen: false, activeType: null };
const VIEW = { activeSheetId: SHEET_ID, views: {} };
const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.stack || error.message : String(error)}`);
  }
}

/* ── 构造辅助 ─────────────────────────────────────────────── */

function makeDoc(names, typeName = TYPE) {
  const elements = {};
  const elementOrder = [];
  for (const name of names) {
    elements[name] = { values: {} };
    elementOrder.push(name);
  }
  return {
    name: '容器成员测试',
    types: [
      {
        name: typeName,
        builtin: false,
        primary: false,
        cardFields: [],
        fields: [],
        elements,
        elementOrder,
      },
    ],
    localization: { languages: ['zh-CN'], displayLanguage: 'zh-CN', sourceLanguage: 'zh-CN' },
  };
}

function makeSheet({
  positions = {},
  containers = [],
  tables = [],
  textBoxes = [],
  shapes = [],
  hiddenTypes = [],
  visible,
} = {}) {
  return {
    id: SHEET_ID,
    name: '测试页',
    hiddenTypes,
    visible: visible ?? { [TYPE]: Object.keys(positions) },
    positions: { [TYPE]: positions },
    tables,
    textBoxes,
    containers,
    shapes,
  };
}

function snap(doc, sheet) {
  return { doc, layout: { sheets: [sheet], ui: UI } };
}

/** 构造容器；members 传 undefined 表示不写该字段（旧文档），传数组表示显式成员。 */
function container(id, rect, members) {
  const item = { id, title: id, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  if (members !== undefined) item.members = members;
  return item;
}

const elementMember = (name, type = TYPE) => ({ kind: 'element', type, name });

function sheetOf(state) {
  return state.layout.sheets[0];
}

function containerOf(state, id) {
  const found = sheetOf(state).containers.find((item) => item.id === id);
  assert.ok(found, `容器 ${id} 应存在`);
  return found;
}

function memberKeys(state, containerId) {
  return containerOf(state, containerId)
    .members.map((member) => (member.kind === 'element' ? `element:${member.type}:${member.name}` : `${member.kind}:${member.id}`));
}

function hasMember(state, containerId, member) {
  return containerOf(state, containerId).members.some((item) =>
    member.kind === 'element'
      ? item.kind === 'element' && item.type === member.type && item.name === member.name
      : item.kind === member.kind && item.id === member.id,
  );
}

function cardRectOf(state, name) {
  const type = state.doc.types.find((item) => item.name === TYPE);
  return geometryMod.elementRect(sheetOf(state), type, name);
}

/** 把卡片中心移到 (cx, cy)（模拟拖动过程中的位置更新；不触发归属落定）。 */
function placeCardCenter(state, name, cx, cy) {
  const rect = cardRectOf(state, name);
  assert.ok(rect, `卡片 ${name} 应有坐标`);
  return documentMod.moveElements(state, SHEET_ID, [
    { type: TYPE, name, x: cx - rect.w / 2, y: cy - rect.h / 2 },
  ]);
}

function settleElements(state, ...names) {
  return documentMod.settleContainerMembership(state, SHEET_ID, {
    elements: names.map((name) => ({ type: TYPE, name })),
  });
}

/* ── 1. R2 排他 ───────────────────────────────────────────── */

check('1. R2：重叠容器归面积最小者；面积并列归先出现者；容器不进入成员', () => {
  const doc = makeDoc(['A', 'B']);
  const big = container('big', { x: 0, y: 0, w: 600, h: 500 });
  const small = container('small', { x: 150, y: 100, w: 200, h: 160 });
  const nested = container('nested', { x: 520, y: 420, w: 60, h: 60 });
  let state = snap(doc, makeSheet({ positions: { A: { x: 0, y: 0 }, B: { x: 0, y: 0 } }, containers: [big, small, nested] }));
  state = placeCardCenter(state, 'A', 260, 180); // 同时在 big / small 内
  state = placeCardCenter(state, 'B', 3000, 3000); // 移出所有容器，避免参与本次迁移
  const aRect = cardRectOf(state, 'A');
  assert.equal(geometryMod.containerOwnerForRect(sheetOf(state), aRect).id, 'small', '命中多个取面积最小者');

  state = settleElements(state, 'A');
  assert.deepEqual(memberKeys(state, 'small'), [`element:${TYPE}:A`]);
  assert.equal(hasMember(state, 'big', elementMember('A')), false, 'show 排他：big 不应同时拥有 A');
  assert.equal(hasMember(state, 'nested', elementMember('A')), false);
  // 容器本身不能成为成员：nested 在 big 的矩形内，但 big 没有任何成员（不会把嵌套容器写成成员）。
  assert.deepEqual(containerOf(state, 'big').members, [], '容器自身不参与成员归属');
  assert.deepEqual(containerOf(state, 'nested').members, [], '嵌套容器不得成为外层容器成员');

  // 面积并列：两个同面积容器都命中时取 sheet.containers 中先出现者。
  const first = container('first', { x: 0, y: 0, w: 300, h: 200 }, []);
  const second = container('second', { x: 0, y: 0, w: 300, h: 200 }, []);
  let tieState = snap(
    doc,
    makeSheet({ positions: { A: { x: 0, y: 0 }, B: { x: 0, y: 0 } }, containers: [first, second] }),
  );
  tieState = placeCardCenter(tieState, 'B', 150, 100);
  tieState = placeCardCenter(tieState, 'A', 3000, 3000);
  tieState = settleElements(tieState, 'B');
  assert.deepEqual(memberKeys(tieState, 'first'), [`element:${TYPE}:B`], '面积并列取先出现者');
  assert.deepEqual(memberKeys(tieState, 'second'), [], '后出现者不得抢成员');
});

/* ── 2. R3 对象落定 ───────────────────────────────────────── */

check('2. R3：拖入 / 拖出 / 拖入重叠区 / 拖到无容器处 → 显式成员迁移且只影响本次对象', () => {
  const doc = makeDoc(['A', 'B', 'C', 'D']);
  const cA = container('cA', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('A'), elementMember('D')]);
  const cB = container('cB', { x: 600, y: 0, w: 400, h: 300 }, [elementMember('B')]);
  const cBig = container('cBig', { x: 1200, y: 0, w: 500, h: 400 }, []);
  const cSmall = container('cSmall', { x: 1300, y: 80, w: 160, h: 120 }, []);
  let state = snap(
    doc,
    makeSheet({
      positions: { A: { x: 0, y: 0 }, B: { x: 0, y: 0 }, C: { x: 0, y: 0 }, D: { x: 0, y: 0 } },
      containers: [cA, cB, cBig, cSmall],
    }),
  );
  state = placeCardCenter(state, 'A', 150, 120); // cA
  state = placeCardCenter(state, 'B', 750, 120); // cB
  state = placeCardCenter(state, 'C', 3000, 3000); // 无容器
  state = placeCardCenter(state, 'D', 300, 240); // cA

  // A 从 cA 拖入 cB。
  state = placeCardCenter(state, 'A', 750, 150);
  state = settleElements(state, 'A');
  assert.equal(hasMember(state, 'cA', elementMember('A')), false, '旧容器移除');
  assert.equal(hasMember(state, 'cB', elementMember('A')), true, '新容器加入');
  assert.equal(hasMember(state, 'cB', elementMember('B')), true, 'cB 原有成员不受影响');
  assert.equal(hasMember(state, 'cA', elementMember('D')), true, '未落定对象 D 的归属不受影响');
  assert.equal(hasMember(state, 'cA', elementMember('B')), false);

  // B 从 cB 拖到无容器处。
  state = placeCardCenter(state, 'B', 3000, 3000);
  state = settleElements(state, 'B');
  assert.equal(hasMember(state, 'cB', elementMember('B')), false, '拖到无容器处只移除');
  assert.equal(hasMember(state, 'cB', elementMember('A')), true);
  assert.equal(hasMember(state, 'cA', elementMember('D')), true);

  // A 拖入 cBig / cSmall 重叠区 → 面积更小的 cSmall。
  state = placeCardCenter(state, 'A', 1380, 140);
  state = settleElements(state, 'A');
  assert.equal(hasMember(state, 'cSmall', elementMember('A')), true, '重叠区归面积最小者');
  assert.equal(hasMember(state, 'cBig', elementMember('A')), false);
  assert.equal(hasMember(state, 'cB', elementMember('A')), false, '从旧容器移除');

  // C 拖入 cBig 独占区 → cBig。
  state = placeCardCenter(state, 'C', 1650, 300);
  state = settleElements(state, 'C');
  assert.equal(hasMember(state, 'cBig', elementMember('C')), true);
  assert.equal(hasMember(state, 'cSmall', elementMember('C')), false);

  // 隐藏对象不能算成员：拖入后隐藏再落定 → 从所有容器移除。
  state = placeCardCenter(state, 'C', 1650, 300);
  state = documentMod.setElementVisible(state, SHEET_ID, { type: TYPE, name: 'C' }, false).state;
  state = settleElements(state, 'C');
  assert.equal(hasMember(state, 'cBig', elementMember('C')), false, '不可见对象落定时失去成员资格');

  // 未落定的 D 始终属于 cA。
  assert.equal(hasMember(state, 'cA', elementMember('D')), true);
});

/* ── 3. R4 容器尺寸变化 ───────────────────────────────────── */

check('3. R4：缩小让成员退出并可归入另一容器；扩大纳入无主对象；不夺取已有归属对象', () => {
  const doc = makeDoc(['a', 'b', 'u', 'o', 'x']);
  const cA = container('cA', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('a'), elementMember('b')]);
  const cB = container('cB', { x: 300, y: 180, w: 400, h: 300 }, []);
  const cF = container('cF', { x: 1000, y: 0, w: 120, h: 100 }, []);
  const cG = container('cG', { x: 1080, y: 0, w: 80, h: 80 }, [elementMember('o')]);
  const cC = container('cC', { x: 2000, y: 0, w: 300, h: 200 }, [elementMember('x')]);
  let state = snap(
    doc,
    makeSheet({
      positions: { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, u: { x: 0, y: 0 }, o: { x: 0, y: 0 }, x: { x: 0, y: 0 } },
      containers: [cA, cB, cF, cG, cC],
    }),
  );
  state = placeCardCenter(state, 'a', 150, 120);
  state = placeCardCenter(state, 'b', 350, 250);
  state = placeCardCenter(state, 'u', 1030, 50); // 在 cF 旧几何内但显式无主
  state = placeCardCenter(state, 'o', 1100, 60); // 属于 cG，同时在 cF 几何内
  state = placeCardCenter(state, 'x', 2150, 100);

  // 缩小 cA：a 中心仍在 → 保持；b 中心移出 → 退出并按 R2 归入 cB。
  state = documentMod.updateContainer(state, SHEET_ID, 'cA', { w: 220, h: 170 });
  state = documentMod.settleContainerResize(state, SHEET_ID, 'cA');
  assert.equal(hasMember(state, 'cA', elementMember('a')), true, '仍在新矩形内的成员保持');
  assert.equal(hasMember(state, 'cA', elementMember('b')), false, '中心不在新矩形的成员退出');
  assert.equal(hasMember(state, 'cB', elementMember('b')), true, '退出成员按 R2 归入另一容器');
  assert.equal(containerOf(state, 'cA').members.length, 1);

  // settle 不修改传入快照，无变化时返回原 state 引用。
  const stable = documentMod.settleContainerResize(state, SHEET_ID, 'cA');
  assert.equal(stable, state, '无实际变化时返回原 state');

  // 扩大 cF：无主的 u 加入 cF；已有归属 cG 的 o 不被夺取。
  state = documentMod.updateContainer(state, SHEET_ID, 'cF', { w: 500, h: 400 });
  state = documentMod.settleContainerResize(state, SHEET_ID, 'cF');
  assert.equal(hasMember(state, 'cF', elementMember('u')), true, '扩大后纳入无主对象');
  assert.equal(hasMember(state, 'cF', elementMember('o')), false, '扩大不夺取已有归属 cG 的对象');
  assert.equal(hasMember(state, 'cG', elementMember('o')), true, 'cG 的成员保持');
  assert.equal(hasMember(state, 'cF', elementMember('a')), false, '已归属 cA 的对象不被 cF 夺取');
  assert.equal(hasMember(state, 'cA', elementMember('a')), true);

  // 缩小 cC 让 x 退出且无其它容器可归 → 变为无主。
  state = documentMod.updateContainer(state, SHEET_ID, 'cC', { w: 80, h: 80 });
  state = documentMod.settleContainerResize(state, SHEET_ID, 'cC');
  assert.deepEqual(containerOf(state, 'cC').members, [], '退出且无归属的成员从容器移除');
  assert.equal(
    sheetOf(state).containers.some((containerItem) => hasMember(state, containerItem.id, elementMember('x'))),
    false,
    'x 不应仍属于任何容器',
  );
});

/* ── 4. R5 容器移动 ───────────────────────────────────────── */

check('4. R5：容器移动带动显式成员（卡片/表格/文本框/形状）平移；不吸沿途对象', () => {
  const doc = makeDoc(['a', 'b', 'c']);
  const ids = ['table-1', 'text-box-1', 'shape-1'];
  const cA = container('cA', { x: 0, y: 0, w: 400, h: 300 }, [
    elementMember('a'),
    elementMember('b'),
    { kind: 'table', id: ids[0] },
    { kind: 'text-box', id: ids[1] },
    { kind: 'shape', id: ids[2] },
  ]);
  let state = snap(
    doc,
    makeSheet({
      positions: { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, c: { x: 0, y: 0 } },
      containers: [cA],
      tables: [
        {
          id: ids[0],
          enumType: TYPE,
          columnOrder: [],
          hiddenColumns: [],
          rowOrder: ['a', 'b', 'c'],
          hiddenRows: [],
          x: 500,
          y: 50,
        },
      ],
      textBoxes: [{ id: ids[1], x: 520, y: 80, w: 80, h: 40, markdown: '' }],
      shapes: [
        { id: ids[2], shape: 'rectangle', x: 540, y: 100, w: 40, h: 40, fill: '#ffffff', stroke: '#000000', strokeWidth: 1 },
      ],
    }),
  );
  state = placeCardCenter(state, 'a', 100, 100);
  state = placeCardCenter(state, 'b', 250, 200);
  state = placeCardCenter(state, 'c', 450, 150); // 初始在 cA 外；cA 右移后会落入其新矩形
  const aBefore = cardRectOf(state, 'a');
  const bBefore = cardRectOf(state, 'b');
  const cBefore = cardRectOf(state, 'c');
  const tableBefore = sheetOf(state).tables[0];
  const textBoxBefore = sheetOf(state).textBoxes[0];
  const shapeBefore = sheetOf(state).shapes[0];

  state = documentMod.moveContainerWithMembers(state, SHEET_ID, 'cA', 80, 40);
  const movedA = containerOf(state, 'cA');
  assert.equal(movedA.x, 80);
  assert.equal(movedA.y, 40);
  assert.deepEqual(cardRectOf(state, 'a'), { ...aBefore, x: aBefore.x + 80, y: aBefore.y + 40 }, '卡片 a 随容器平移');
  assert.deepEqual(cardRectOf(state, 'b'), { ...bBefore, x: bBefore.x + 80, y: bBefore.y + 40 }, '卡片 b 随容器平移');
  assert.deepEqual(cardRectOf(state, 'c'), cBefore, '非成员 c 不移动');
  assert.equal(hasMember(state, 'cA', elementMember('c')), false, '容器移动不吸沿途 / 新区域对象');
  assert.equal(sheetOf(state).tables[0].x, tableBefore.x + 80);
  assert.equal(sheetOf(state).tables[0].y, tableBefore.y + 40);
  assert.equal(sheetOf(state).textBoxes[0].x, textBoxBefore.x + 80);
  assert.equal(sheetOf(state).textBoxes[0].y, textBoxBefore.y + 40);
  assert.equal(sheetOf(state).shapes[0].x, shapeBefore.x + 80);
  assert.equal(sheetOf(state).shapes[0].y, shapeBefore.y + 40);
  assert.deepEqual(memberKeys(state, 'cA'), [
    `element:${TYPE}:a`,
    `element:${TYPE}:b`,
    'table:table-1',
    'text-box:text-box-1',
    'shape:shape-1',
  ]);

  assert.equal(documentMod.moveContainerWithMembers(state, SHEET_ID, 'cA', 0, 0), state, '零位移返回原 state');
  assert.equal(documentMod.moveContainerWithMembers(state, SHEET_ID, 'not-exist', 10, 10), state, '未知容器返回原 state');
});

/* ── 5. 迁移与归一化 ──────────────────────────────────────── */

check('5. 迁移：旧文档 → 唯一归属；显式 [] 不迁移；再次 reconcile 引用稳定；旧调用回退动态', () => {
  // normalizeContainers：undefined 与 [] 区分、结构清洗、去重保序、未变化复用对象。
  const legacyInput = container('legacy', { x: 0, y: 0, w: 480, h: 300 });
  const emptyInput = container('empty', { x: 0, y: 0, w: 480, h: 300 }, []);
  const dirtyInput = container('dirty', { x: 0, y: 0, w: 480, h: 300 }, [
    elementMember('A'),
    { kind: 'element', type: '', name: 'bad' },
    elementMember('A'),
    { kind: 'bogus', id: 'x' },
    { kind: 'table', id: 't1', extra: 1 },
    { kind: 'shape', id: 's1' },
  ]);
  const normalized = documentMod.normalizeContainers([legacyInput, emptyInput, dirtyInput]);
  assert.equal(normalized[0].members, undefined, '缺省 members 保持 undefined（旧文档标记）');
  assert.equal(normalized[0], legacyInput, '未变化的容器复用原对象引用');
  assert.deepEqual(normalized[1].members, [], '显式空数组保持 []');
  assert.equal(normalized[1], emptyInput);
  assert.deepEqual(
    normalized[2].members,
    [elementMember('A'), { kind: 'table', id: 't1' }, { kind: 'shape', id: 's1' }],
    '非法项 / 重复项被移除、顺序保持、多余字段被清洗',
  );
  assert.equal(documentMod.normalizeContainers([{ ...legacyInput, members: null }])[0].members, undefined, '非数组成员字段按缺省处理');
  assert.equal(documentMod.normalizeContainers(normalized)[0], normalized[0], '归一化结果再次归一化稳定');

  // 旧文档：big / small 重叠无 members；empty 显式 [] 覆盖卡片 C。
  const doc = makeDoc(['A', 'B', 'C', 'D']);
  const big = container('big', { x: 0, y: 0, w: 600, h: 500 });
  const small = container('small', { x: 150, y: 100, w: 200, h: 160 });
  const emptyContainer = container('empty', { x: 900, y: 0, w: 300, h: 200 }, []);
  const nested = container('nested', { x: 520, y: 420, w: 60, h: 60 });
  let raw = snap(
    doc,
    makeSheet({
      positions: { A: { x: 0, y: 0 }, B: { x: 0, y: 0 }, C: { x: 0, y: 0 }, D: { x: 0, y: 0 } },
      containers: [big, small, emptyContainer, nested],
    }),
  );
  raw = placeCardCenter(raw, 'A', 260, 180); // big / small 重叠
  raw = placeCardCenter(raw, 'B', 50, 60); // 仅 big
  raw = placeCardCenter(raw, 'C', 950, 100); // 在 empty 矩形内，但 empty 显式空
  raw = placeCardCenter(raw, 'D', 3000, 3000); // 无容器、无成员

  // 旧调用回退：未经 reconcile 时 containerMembers 仍按旧几何动态判定。
  const rawSheet = sheetOf(raw);
  assert.deepEqual(
    geometryMod.containerMembers(raw.doc, rawSheet, 'small').elements.map((ref) => ref.name),
    ['A'],
  );
  assert.deepEqual(
    geometryMod.containerMembers(raw.doc, rawSheet, 'big').elements.map((ref) => ref.name).sort(),
    ['A', 'B'],
    '缺省 members 回退旧几何（单容器视角，不做排他）',
  );
  assert.deepEqual(geometryMod.containerMembers(raw.doc, rawSheet, 'empty').elements, [], '显式空数组不走几何');

  // reconcile：迁移 + 唯一归属；显式 [] 不迁移。
  const reconciled = documentMod.reconcileEditor(raw);
  const sheet = sheetOf(reconciled);
  assert.deepEqual(memberKeys(reconciled, 'small'), [`element:${TYPE}:A`], '重叠对象归面积最小者');
  assert.deepEqual(memberKeys(reconciled, 'big'), [`element:${TYPE}:B`], '迁移后 big 仅保留唯一归属对象 B');
  assert.deepEqual(containerOf(reconciled, 'empty').members, [], '显式空数组不迁移（C 仍在矩形内也不加入）');
  assert.deepEqual(containerOf(reconciled, 'nested').members, [], '无对象的旧容器迁移为空数组');
  assert.equal(hasMember(reconciled, 'big', { kind: 'shape', id: 'nested' }), false);
  assert.equal(sheet.containers.some((item) => item.id === 'nested' && item.members === undefined), false, '迁移后所有容器都有显式数组');

  // 再次 reconcile：引用稳定，changed 不因成员再次置位。
  const again = documentMod.reconcileEditor(reconciled);
  assert.equal(containerOf(again, 'small'), containerOf(reconciled, 'small'), '容器对象引用稳定');
  assert.equal(containerOf(again, 'big').members, containerOf(reconciled, 'big').members, '成员数组引用稳定');
  assert.deepEqual(memberKeys(again, 'small'), [`element:${TYPE}:A`], '再次 reconcile 后成员不丢失、不被重复置位');

  // 显式成员在矩形外仍算成员：位置变化但未落定 / 未 reconcile 时保持归属。
  let moved = placeCardCenter(reconciled, 'B', 3000, 3000);
  assert.deepEqual(
    geometryMod.containerMembers(moved.doc, sheetOf(moved), 'big').elements.map((item) => item.name),
    ['B'],
    '显式成员即使中心移出矩形也仍是成员（不再按位置过滤）',
  );
  const movedAgain = documentMod.reconcileEditor(moved);
  assert.deepEqual(containerOf(movedAgain, 'big').members, containerOf(moved, 'big').members, 'reconcile 不会按位置改写显式成员');

  // 隐藏成员保留在数据中（按存在性清理），读取时按可见性过滤。
  let hiddenState = documentMod.setElementVisible(reconciled, SHEET_ID, { type: TYPE, name: 'A' }, false).state;
  hiddenState = documentMod.reconcileEditor(hiddenState);
  assert.equal(hasMember(hiddenState, 'small', elementMember('A')), true, '隐藏对象仍是显式成员（不按可见性清理）');
  assert.deepEqual(geometryMod.containerMembers(hiddenState.doc, sheetOf(hiddenState), 'small').elements, [], '读取时过滤不可见成员');
  const shownState = documentMod.setElementVisible(hiddenState, SHEET_ID, { type: TYPE, name: 'A' }, true).state;
  assert.deepEqual(
    geometryMod.containerMembers(shownState.doc, sheetOf(shownState), 'small').elements.map((item) => item.name),
    ['A'],
    '重新可见后成员恢复读取',
  );

  // 旧调用回退兼容：动态位置变化后（未 reconcile）containerMembers 跟随几何变化。
  let legacyMoved = placeCardCenter(raw, 'A', 3000, 3000);
  assert.deepEqual(geometryMod.containerMembers(legacyMoved.doc, sheetOf(legacyMoved), 'small').elements, [], '缺省 members 时仍随位置动态变化');
});

/* ── 6. R6 引用完整性 ─────────────────────────────────────── */

check('6. R6：删除对象 / 类型、元素 / 类型重命名后成员引用正确；删除容器成员变无主', () => {
  const doc = makeDoc(['a', 'b']);
  const c0 = container('c', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('a')]);
  let base = snap(doc, makeSheet({ positions: { a: { x: 100, y: 100 }, b: { x: 5000, y: 5000 } }, containers: [c0] }));

  // 6.1 文本框：创建 → settle 加入 → 删除后成员引用移除。
  let state = documentMod.createTextBox(base, SHEET_ID, 60, 60).state;
  const textBoxId = sheetOf(state).textBoxes[0].id;
  state = documentMod.settleContainerMembership(state, SHEET_ID, { textBoxIds: [textBoxId] });
  assert.equal(hasMember(state, 'c', { kind: 'text-box', id: textBoxId }), true, '文本框落定后加入容器');
  state = documentMod.deleteTextBox(state, SHEET_ID, textBoxId);
  assert.equal(hasMember(state, 'c', { kind: 'text-box', id: textBoxId }), false, '删除文本框后成员引用移除');

  // 6.2 形状：创建 → settle 加入 → 删除后成员引用移除。
  state = documentMod.createShape(state, SHEET_ID, 'rectangle', 80, 80).state;
  const shapeId = sheetOf(state).shapes[0].id;
  state = documentMod.settleContainerMembership(state, SHEET_ID, { shapeIds: [shapeId] });
  assert.equal(hasMember(state, 'c', { kind: 'shape', id: shapeId }), true, '形状落定后加入容器');
  state = documentMod.deleteShape(state, SHEET_ID, shapeId);
  assert.equal(hasMember(state, 'c', { kind: 'shape', id: shapeId }), false, '删除形状后成员引用移除');

  // 6.3 表格：创建 → settle 加入 → 删除后成员引用移除。
  state = documentMod.createTable(state, SHEET_ID, TYPE, 80, 80).state;
  const tableId = sheetOf(state).tables[0].id;
  state = documentMod.settleContainerMembership(state, SHEET_ID, { tableIds: [tableId] });
  assert.equal(hasMember(state, 'c', { kind: 'table', id: tableId }), true, '表格落定后加入容器');
  state = documentMod.deleteTable(state, SHEET_ID, tableId);
  assert.equal(hasMember(state, 'c', { kind: 'table', id: tableId }), false, '删除表格后成员引用移除');

  // 6.4 元素删除：成员引用由 reconcile 清理。
  let deleteElementState = documentMod.deleteElement(base, TYPE, 'a').state;
  assert.deepEqual(containerOf(deleteElementState, 'c').members, [], '删除元素后成员引用清理');

  // 6.5 元素重命名：成员引用迁移 name（不丢成员）。
  const renamedElement = documentMod.renameElement(base, TYPE, 'a', 'a2').state;
  assert.deepEqual(memberKeys(renamedElement, 'c'), [`element:${TYPE}:a2`], '元素重命名迁移成员引用');
  const renamedElementReconciled = documentMod.reconcileEditor(renamedElement);
  assert.deepEqual(memberKeys(renamedElementReconciled, 'c'), [`element:${TYPE}:a2`], 'reconcile 后成员不丢');
  assert.deepEqual(
    geometryMod.containerMembers(renamedElementReconciled.doc, sheetOf(renamedElementReconciled), 'c').elements.map((ref) => ref.name),
    ['a2'],
  );

  // 6.6 类型重命名：成员引用迁移 type。
  const oldType = base.doc.types[0];
  const meta = {
    name: '节点2',
    primary: oldType.primary,
    cardFields: oldType.cardFields.slice(),
    fields: oldType.fields,
  };
  const renamedType = documentMod.updateEnumType(base, TYPE, meta).state;
  assert.deepEqual(memberKeys(renamedType, 'c'), ['element:节点2:a'], '类型重命名迁移成员引用');
  const renamedTypeReconciled = documentMod.reconcileEditor(renamedType);
  assert.deepEqual(memberKeys(renamedTypeReconciled, 'c'), ['element:节点2:a'], 'reconcile 后成员不丢');

  // 6.7 删除类型：成员引用（element / table）随类型与表格删除被清理。
  let typeDeleteState = documentMod.createTable(base, SHEET_ID, TYPE, 80, 80).state;
  const typeDeleteTableId = sheetOf(typeDeleteState).tables[0].id;
  typeDeleteState = documentMod.settleContainerMembership(typeDeleteState, SHEET_ID, { tableIds: [typeDeleteTableId] });
  assert.equal(hasMember(typeDeleteState, 'c', { kind: 'table', id: typeDeleteTableId }), true);
  assert.equal(hasMember(typeDeleteState, 'c', elementMember('a')), true);
  typeDeleteState = documentMod.deleteEnumType(typeDeleteState, TYPE).state;
  assert.deepEqual(containerOf(typeDeleteState, 'c').members, [], '删除类型后 element / table 成员引用清理');

  // 6.8 删除容器：容器与其 members 删除，成员对象保留且变为无主。
  const twoContainerBase = snap(
    doc,
    makeSheet({
      positions: { a: { x: 100, y: 100 }, b: { x: 5000, y: 5000 } },
      containers: [container('c1', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('a')]), container('c2', { x: 1000, y: 0, w: 200, h: 200 }, [])],
    }),
  );
  const noC1 = documentMod.deleteContainer(twoContainerBase, SHEET_ID, 'c1');
  assert.equal(sheetOf(noC1).containers.some((item) => item.id === 'c1'), false, '容器被删除');
  assert.ok(noC1.doc.types[0].elements.a, '成员对象 a 保留');
  assert.ok(sheetOf(noC1).positions[TYPE].a, '成员对象 a 的位置保留');
  assert.equal(
    sheetOf(noC1).containers.some((item) => item.members.some((member) => member.kind === 'element' && member.name === 'a')),
    false,
    '删除容器后成员不会被其它容器接管（变为无主）',
  );
});

/* ── 7. 序列化往返 ────────────────────────────────────────── */

check('7. 序列化往返：members 总是写出；[] 保持为空且不被迁移', () => {
  const doc = makeDoc(['a', 'b']);
  let state = snap(
    doc,
    makeSheet({
      positions: { a: { x: 60, y: 60 }, b: { x: 900, y: 80 } },
      containers: [
        container('c1', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('a'), { kind: 'shape', id: 'shape-x' }]),
        // 显式空容器放在 b 的几何范围内：导出再导入后必须仍为 []（不能被旧文档迁移填成 b）。
        container('c2', { x: 800, y: 0, w: 300, h: 200 }, []),
      ],
      textBoxes: [{ id: 'text-box-x', x: 20, y: 20, w: 80, h: 40, markdown: '' }],
      shapes: [],
    }),
  );
  // 先构造一个合法的形状引用，确保 roundtrip 中成员数组原样保留。
  state = documentMod.createShape(state, SHEET_ID, 'rectangle', 30, 30).state;
  const shapeId = sheetOf(state).shapes[0].id;
  state = documentMod.settleContainerMembership(state, SHEET_ID, { shapeIds: [shapeId] });
  assert.equal(hasMember(state, 'c1', { kind: 'shape', id: shapeId }), true);
  state = documentMod.reconcileEditor(state);
  const expectedMembers = containerOf(state, 'c1').members.map((member) => ({ ...member }));

  const exported = exportProject(state, VIEW);
  const exportedSheet = exported.editor.sheets.find((sheet) => sheet.id === SHEET_ID);
  const exportedC1 = exportedSheet.containers.find((containerItem) => containerItem.id === 'c1');
  const exportedC2 = exportedSheet.containers.find((containerItem) => containerItem.id === 'c2');
  assert.deepEqual(exportedC1.members, expectedMembers, 'members 数组写出');
  assert.deepEqual(exportedC2.members, [], '显式空数组写出 []');

  const parsed = parseProjectText(JSON.stringify(exported));
  const parsedState = parsed.snapshot;
  const parsedSheet = parsedState.layout.sheets.find((sheet) => sheet.id === SHEET_ID);
  const parsedC1 = parsedSheet.containers.find((containerItem) => containerItem.id === 'c1');
  const parsedC2 = parsedSheet.containers.find((containerItem) => containerItem.id === 'c2');
  assert.deepEqual(parsedC1.members, expectedMembers, '导入后显式成员保持');
  assert.deepEqual(parsedC2.members, [], '导入后显式空数组保持为空（不被迁移）');
  assert.equal(parsedState.layout.sheets[0].containers.every((item) => Array.isArray(item.members)), true, '导入后所有容器均有显式成员数组');
  // 导入后再次 reconcile 仍稳定为空。
  const parsedAgain = documentMod.reconcileEditor(parsedState);
  assert.deepEqual(containerOf(parsedAgain, 'c2').members, [], '再次 reconcile 后 [] 仍不被迁移');

  // 未经 reconcile 的旧容器（members 缺省）导出：总是写出数组（按旧几何迁移后的明确归属）。
  const legacyDoc = makeDoc(['a']);
  const legacyState = {
    doc: legacyDoc,
    layout: {
      sheets: [
        makeSheet({
          positions: { a: { x: 60, y: 60 } },
          containers: [container('legacy', { x: 0, y: 0, w: 400, h: 300 })],
        }),
      ],
      ui: UI,
    },
  };
  const legacyExport = exportProject(legacyState, VIEW);
  const legacyOut = legacyExport.editor.sheets[0].containers[0];
  assert.ok(Array.isArray(legacyOut.members), '旧容器导出也写出 members 数组');
  assert.deepEqual(legacyOut.members, [elementMember('a')], '旧容器导出时按几何迁移成员，避免往返丢失');
  const legacyParsed = parseProjectText(serializeProject(legacyState, VIEW)).snapshot;
  assert.deepEqual(
    legacyParsed.layout.sheets[0].containers[0].members,
    [elementMember('a')],
    '旧容器导出往返后成员归属保留',
  );
});

/* ── 8. 快照级撤销与旧调用兼容 ────────────────────────────── */

check('8. 快照级撤销：落定前后快照可回退位置 + 归属；无变化返回原 state；containerMembers 回退兼容', () => {
  const doc = makeDoc(['a', 'b']);
  const c = container('c', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('a')]);
  let initial = snap(doc, makeSheet({ positions: { a: { x: 100, y: 100 }, b: { x: 5000, y: 5000 } }, containers: [c] }));
  initial = documentMod.reconcileEditor(initial);
  const before = initial; // 撤销栈里的旧快照
  const beforeMembers = containerOf(before, 'c').members;
  const beforeA = cardRectOf(before, 'a');

  // 一次落定：位置变化 + 成员移除（模拟拖动结束：先已有新位置，再 settle）。
  let dragged = placeCardCenter(before, 'a', 5000, 5000);
  dragged = settleElements(dragged, 'a');
  assert.equal(hasMember(dragged, 'c', elementMember('a')), false, '落定后成员移除');
  assert.deepEqual(containerOf(before, 'c').members, beforeMembers, '旧快照不被就地修改（可整体回退）');
  assert.deepEqual(cardRectOf(before, 'a'), beforeA, '旧快照位置保持不变');
  assert.deepEqual(cardRectOf(dragged, 'a').x, 5000 - cardRectOf(dragged, 'a').w / 2);

  // 恢复旧快照即撤销一次（位置与归属一起回退）。
  assert.equal(hasMember(before, 'c', elementMember('a')), true, '回退旧快照恢复成员归属');
  assert.deepEqual(cardRectOf(before, 'a'), beforeA, '回退旧快照恢复位置');

  // 无实际变化时返回原 state。
  const noChange = settleElements(dragged, 'a');
  assert.equal(noChange, dragged, '无归属变化时 settle 返回原 state');
  assert.equal(documentMod.settleContainerMembership(dragged, SHEET_ID, {}), dragged, '空 targets 返回原 state');
  assert.equal(settleElements(dragged), dragged, '仅有类型没有对象（elements 为空）等无效 targets 返回原 state');

  // containerMembers 旧调用回退兼容：缺省 members 的构造仍按几何动态判定。
  const legacySheet = makeSheet({ positions: { a: { x: 100, y: 100 } }, containers: [container('legacy', { x: 0, y: 0, w: 400, h: 300 })] });
  const legacyDoc = makeDoc(['a']);
  assert.deepEqual(
    geometryMod.containerMembers(legacyDoc, legacySheet, 'legacy').elements.map((ref) => ref.name),
    ['a'],
    '缺省 members 回退几何判定',
  );
  // 未知容器 / 脏 containers 字段：返回空结果，不抛异常（既有契约）。
  assert.deepEqual(geometryMod.containerMembers(legacyDoc, legacySheet, 'missing'), {
    elements: [],
    tableIds: [],
    textBoxIds: [],
    shapeIds: [],
  });
  assert.deepEqual(geometryMod.containerMembers(legacyDoc, { ...legacySheet, containers: null }, 'legacy'), {
    elements: [],
    tableIds: [],
    textBoxIds: [],
    shapeIds: [],
  });
});

/* ── 9. S1：R4 缩小容器保留隐藏成员 ──────────────────────── */

check('9. S1：R4 缩小容器保留隐藏成员；重新显示后仍是成员；可见成员正常退出', () => {
  const doc = makeDoc(['hidden', 'visible', 'stay']);
  const cA = container('cA', { x: 0, y: 0, w: 400, h: 300 }, [
    elementMember('hidden'),
    elementMember('visible'),
    elementMember('stay'),
  ]);
  let state = snap(
    doc,
    makeSheet({
      positions: { hidden: { x: 0, y: 0 }, visible: { x: 0, y: 0 }, stay: { x: 0, y: 0 } },
      containers: [cA],
    }),
  );
  state = placeCardCenter(state, 'hidden', 300, 220); // 缩小到 200×160 后中心落在新矩形外
  state = placeCardCenter(state, 'visible', 350, 250); // 缩小后中心落在新矩形外
  state = placeCardCenter(state, 'stay', 120, 100); // 缩小后中心仍在新矩形内
  state = documentMod.setElementVisible(state, SHEET_ID, { type: TYPE, name: 'hidden' }, false).state;

  state = documentMod.updateContainer(state, SHEET_ID, 'cA', { w: 200, h: 160 });
  state = documentMod.settleContainerResize(state, SHEET_ID, 'cA');
  assert.equal(hasMember(state, 'cA', elementMember('hidden')), true, '隐藏成员中心落出新矩形也保留成员资格');
  assert.equal(hasMember(state, 'cA', elementMember('visible')), false, '可见成员中心落出后正常退出');
  assert.equal(hasMember(state, 'cA', elementMember('stay')), true, '仍在矩形内的成员保持');
  assert.deepEqual(
    geometryMod.containerMembers(state.doc, sheetOf(state), 'cA').elements.map((ref) => ref.name),
    ['stay'],
    '读取成员时隐藏成员仍按可见性过滤',
  );
  assert.equal(
    documentMod.settleContainerResize(state, SHEET_ID, 'cA'),
    state,
    '再次 settle 无变化返回原 state（隐藏成员不被误删）',
  );

  // 重新显示：仍是成员（中心仍在新矩形外，显式成员不按位置过滤）。
  state = documentMod.setElementVisible(state, SHEET_ID, { type: TYPE, name: 'hidden' }, true).state;
  assert.equal(hasMember(state, 'cA', elementMember('hidden')), true, '重新显示后隐藏成员仍在 members 中');
  assert.deepEqual(
    geometryMod.containerMembers(state.doc, sheetOf(state), 'cA')
      .elements.map((ref) => ref.name)
      .sort(),
    ['hidden', 'stay'],
    '重新显示后隐藏成员立即恢复读取（位置在容器外仍是成员）',
  );
});

/* ── 10. S2：混合文档导出迁移 / 投影 / 成员一致 ───────────── */

check('10. S2：混合文档导出先迁移成员，代理投影 / 保留 / 成员写出保持一致', () => {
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
      I1: { values: { 引用: ['I2'] } },
      I2: { values: { 引用: [] } },
      X: { values: { 引用: ['I2'] } },
    },
    elementOrder: ['I1', 'I2', 'X'],
  };
  const doc = {
    name: '混合文档测试',
    types: [type],
    localization: { languages: ['zh-CN'], displayLanguage: 'zh-CN', sourceLanguage: 'zh-CN' },
  };
  const cLegacy = { ...container('cLegacy', { x: 80, y: 80, w: 400, h: 200 }), collapsed: true };
  const cExplicit = {
    ...container('cExplicit', { x: 120, y: 100, w: 150, h: 80 }, []),
    collapsed: true,
  };
  let state = snap(
    doc,
    makeSheet({
      positions: { I1: { x: 0, y: 0 }, I2: { x: 0, y: 0 }, X: { x: 0, y: 0 } },
      containers: [cLegacy, cExplicit],
    }),
  );
  state = placeCardCenter(state, 'I1', 208, 140); // 几何同时命中旧容器与显式容器；最小者是显式 cExplicit（未声明 → 不由旧容器接管）
  state = placeCardCenter(state, 'I2', 408, 140); // 仅旧容器 cLegacy 几何命中 → 迁移归 cLegacy
  state = placeCardCenter(state, 'X', 700, 50);
  const rawSheet = sheetOf(state);
  assert.equal(
    Object.prototype.hasOwnProperty.call(rawSheet.containers.find((c) => c.id === 'cLegacy'), 'members'),
    false,
    '混合文档中 cLegacy 缺省 members',
  );
  const refKey = (name) => elementRefKey({ type: TYPE, name });
  const xProxyId = `\u0000collapsed:${refKey('X')}>container:cLegacy`;
  const i1ProxyId = `\u0000collapsed:${refKey('I1')}>container:cLegacy`;
  const staleId = `\u0000collapsed:${refKey('I1')}>container:cExplicit`;

  // 未迁移投影：I1 被旧几何归入 cLegacy → I1→I2 变成容器内部引用被丢弃，i1ProxyId 不在保留集。
  const rawRetention = collapsedProxyIdsForRetention(doc, rawSheet);
  assert.equal(rawRetention.has(xProxyId), true, '旧投影保留 X→cLegacy');
  assert.equal(rawRetention.has(i1ProxyId), false, '未迁移时 I1 归入 cLegacy，I1→I2 是内部引用被丢弃');

  const anchor = { source: { x: 10, y: 0, side: 'top' } };
  state = {
    ...state,
    layout: {
      ...state.layout,
      sheets: [
        {
          ...rawSheet,
          arrowAnchors: { [xProxyId]: anchor, [i1ProxyId]: anchor, [staleId]: anchor },
        },
      ],
    },
  };
  const exported = exportProject(state, VIEW);
  const exportedSheet = exported.editor.sheets.find((sheet) => sheet.id === SHEET_ID);
  const legacyOut = exportedSheet.containers.find((item) => item.id === 'cLegacy');
  const explicitOut = exportedSheet.containers.find((item) => item.id === 'cExplicit');
  assert.deepEqual(
    legacyOut.members,
    [elementMember('I2')],
    '导出时旧容器按迁移后几何写入成员（显式容器未声明的 I1 不归旧容器）',
  );
  assert.deepEqual(explicitOut.members, [], '显式空容器保持 []');
  const exportedAnchors = exportedSheet.arrowAnchors ?? {};
  assert.ok(exportedAnchors[xProxyId], 'X→cLegacy 代理锚点保留');
  assert.ok(
    exportedAnchors[i1ProxyId],
    '迁移后 I1→cLegacy 是合法代理，锚点保留（投影 / 保留集与迁移后成员一致）',
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(exportedAnchors, staleId),
    false,
    '真正陈旧的代理锚点仍被剪掉',
  );

  // 往返：成员与代理锚点保持一致。
  const parsed = parseProjectText(serializeProject(state, VIEW));
  const parsedSheet = parsed.snapshot.layout.sheets.find((sheet) => sheet.id === SHEET_ID);
  assert.deepEqual(
    parsedSheet.containers.find((item) => item.id === 'cLegacy').members,
    [elementMember('I2')],
    '往返后旧容器迁移结果保持',
  );
  assert.deepEqual(
    parsedSheet.containers.find((item) => item.id === 'cExplicit').members,
    [],
    '往返后显式空容器保持为空',
  );
  const parsedAnchors = parsedSheet.arrowAnchors ?? {};
  assert.ok(parsedAnchors[xProxyId], '往返后 X→cLegacy 锚点保留');
  assert.ok(parsedAnchors[i1ProxyId], '往返后 I1→cLegacy 锚点保留');
  assert.equal(
    Object.prototype.hasOwnProperty.call(parsedAnchors, staleId),
    false,
    '往返后陈旧代理锚点保持被清除',
  );
});

/* ── 11. S5：损坏数据跨容器去重 ───────────────────────────── */

check('11. S5：损坏数据同一对象被多个容器声明 → 按 R2 归唯一容器；再次 reconcile 稳定', () => {
  const doc = makeDoc(['A', 'B', 'C']);
  const big = container('big', { x: 0, y: 0, w: 600, h: 500 }, [elementMember('B'), elementMember('A')]);
  const medium = container('medium', { x: 150, y: 100, w: 300, h: 250 }, [elementMember('B')]);
  const tiny = container('tiny', { x: 200, y: 120, w: 100, h: 80 }, []); // 仅几何包含 B，并未声明 B
  const t1 = container('t1', { x: 1000, y: 0, w: 200, h: 150 }, [elementMember('C')]);
  const t2 = container('t2', { x: 1000, y: 0, w: 200, h: 150 }, [elementMember('C')]);
  let raw = snap(
    doc,
    makeSheet({
      positions: { A: { x: 0, y: 0 }, B: { x: 0, y: 0 }, C: { x: 0, y: 0 } },
      containers: [big, medium, tiny, t1, t2],
    }),
  );
  raw = placeCardCenter(raw, 'B', 250, 150); // 几何命中 big / medium / tiny（tiny 最小但未声明 B）
  raw = placeCardCenter(raw, 'A', 50, 50);
  raw = placeCardCenter(raw, 'C', 1050, 60);

  const once = documentMod.reconcileEditor(raw);
  const sheet = sheetOf(once);
  assert.deepEqual(memberKeys(once, 'big'), [`element:${TYPE}:A`], 'B 从面积较大的声明容器 big 移除');
  assert.deepEqual(memberKeys(once, 'medium'), [`element:${TYPE}:B`], 'B 归声明它的容器中面积最小者 medium');
  assert.deepEqual(memberKeys(once, 'tiny'), [], '仅在几何上包含、未声明 B 的 tiny 不夺取 B');
  assert.deepEqual(memberKeys(once, 't1'), [`element:${TYPE}:C`], '面积并列取 sheet.containers 中先出现者 t1');
  assert.deepEqual(memberKeys(once, 't2'), [], '后出现的同面积声明者移除 C');
  const memberOnlyKeys = sheet.containers.flatMap((containerItem) =>
    containerItem.members.map((member) =>
      member.kind === 'element' ? `element:${member.type}:${member.name}` : `${member.kind}:${member.id}`,
    ),
  );
  assert.equal(new Set(memberOnlyKeys).size, memberOnlyKeys.length, '跨容器排他：同一成员只出现在一个容器中');
  assert.deepEqual(
    geometryMod.containerMembers(once.doc, sheet, 'medium').elements.map((ref) => ref.name),
    ['B'],
    '读取成员：B 只在 medium',
  );
  assert.deepEqual(geometryMod.containerMembers(once.doc, sheet, 'tiny').elements, [], 'tiny 仍为空');

  // 再次 reconcile：无变化，容器对象与成员数组引用稳定（不会每次 reconcile 产生重建）。
  const twice = documentMod.reconcileEditor(once);
  const twiceSheet = sheetOf(twice);
  once.layout.sheets[0].containers.forEach((containerItem) => {
    const same = twiceSheet.containers.find((item) => item.id === containerItem.id);
    assert.equal(same, containerItem, `容器 ${containerItem.id} 引用稳定`);
    assert.equal(same.members, containerItem.members, `容器 ${containerItem.id} 成员数组引用稳定`);
  });
});

/* ── 12. S1 补：R4 清理失效成员但保留隐藏成员 ─────────────── */

check('12. S1 补：未经 reconcile 的损坏快照，失效成员引用在 R4 落定后移除、隐藏成员保留', () => {
  const doc = makeDoc(['hidden', 'stay']); // 不存在「幽灵元素」与「幽灵类型」
  const cA = container('cA', { x: 0, y: 0, w: 400, h: 300 }, [
    elementMember('hidden'),
    elementMember('幽灵元素'),
    elementMember('x', '幽灵类型'),
    elementMember('stay'),
  ]);
  let state = snap(
    doc,
    makeSheet({
      positions: { hidden: { x: 0, y: 0 }, stay: { x: 0, y: 0 } },
      containers: [cA],
    }),
  );
  state = placeCardCenter(state, 'hidden', 300, 220); // 缩小到 200×160 后中心落出新矩形
  state = placeCardCenter(state, 'stay', 120, 100); // 缩小后仍在新矩形内
  state = documentMod.setElementVisible(state, SHEET_ID, { type: TYPE, name: 'hidden' }, false).state;
  // 不调用 reconcile：快照里容器成员同时包含失效元素 / 失效类型 / 隐藏元素 / 正常元素。
  assert.equal(
    geometryMod.containerMembers(state.doc, sheetOf(state), 'cA').elements.map((ref) => ref.name).join(','),
    'stay',
    '损坏成员中只有可见且存在的 stay 被读取',
  );

  state = documentMod.updateContainer(state, SHEET_ID, 'cA', { w: 200, h: 160 });
  state = documentMod.settleContainerResize(state, SHEET_ID, 'cA');
  assert.deepEqual(
    memberKeys(state, 'cA'),
    [`element:${TYPE}:hidden`, `element:${TYPE}:stay`],
    '失效的元素 / 类型引用被移除；隐藏成员与正常成员保留',
  );
  assert.equal(
    containerOf(state, 'cA').members.some(
      (member) => member.kind === 'element' && (member.name === '幽灵元素' || member.type === '幽灵类型'),
    ),
    false,
    '不存在的元素 / 类型引用不保留',
  );
  assert.equal(hasMember(state, 'cA', elementMember('hidden')), true, '隐藏成员即使中心落出新矩形也保留');
  assert.deepEqual(
    geometryMod.containerMembers(state.doc, sheetOf(state), 'cA').elements.map((ref) => ref.name),
    ['stay'],
    '隐藏成员读取时仍按可见性过滤',
  );
  assert.equal(
    documentMod.settleContainerResize(state, SHEET_ID, 'cA'),
    state,
    '清理失效引用后再次 settle 无变化，返回原 state（隐藏成员不被误删）',
  );

  state = documentMod.setElementVisible(state, SHEET_ID, { type: TYPE, name: 'hidden' }, true).state;
  assert.deepEqual(
    geometryMod.containerMembers(state.doc, sheetOf(state), 'cA')
      .elements.map((ref) => ref.name)
      .sort(),
    ['hidden', 'stay'],
    '重新显示后隐藏成员仍是成员',
  );
});

/* ── 13. R3 视觉落定：收起容器只认收起盒 ─────────────────── */

check('13. R3 视觉落定：收起容器只认收起盒，中心在展开数据矩形内但不吞卡片；收起盒内成为成员', () => {
  const doc = makeDoc(['outside', 'inside', 'below']);
  const cCollapsed = { ...container('cCollapsed', { x: 0, y: 0, w: 400, h: 300 }, []), collapsed: true };
  let state = snap(
    doc,
    makeSheet({
      positions: { outside: { x: 0, y: 0 }, inside: { x: 0, y: 0 }, below: { x: 0, y: 0 } },
      containers: [cCollapsed],
    }),
  );
  // 收起盒：右上角对齐，最大 240×148 → { x: 160, y: 0, w: 240, h: 148 }；数据矩形 { 0, 0, 400, 300 }。
  assert.deepEqual(
    geometryMod.containerVisualRect(containerOf(state, 'cCollapsed')),
    { x: 160, y: 0, w: 240, h: 148 },
    '收起容器视觉矩形为右上角收起盒',
  );
  state = placeCardCenter(state, 'outside', 80, 80); // 数据矩形内、收起盒左侧外
  state = placeCardCenter(state, 'inside', 280, 80); // 收起盒内
  state = placeCardCenter(state, 'below', 280, 200); // 数据矩形内、收起盒下方外
  const sheet = sheetOf(state);
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'outside')).id,
    'cCollapsed',
    '默认语义仍按数据矩形（迁移 / R2 不变）',
  );
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'outside'), { visual: true }),
    null,
    '视觉落定：收起盒外不命中',
  );
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'inside'), { visual: true }).id,
    'cCollapsed',
    '视觉落定：收起盒内命中',
  );
  state = settleElements(state, 'outside', 'inside', 'below');
  assert.equal(hasMember(state, 'cCollapsed', elementMember('outside')), false, '收起盒左侧外的卡片不被吞');
  assert.equal(hasMember(state, 'cCollapsed', elementMember('below')), false, '收起盒下方外的卡片不被吞');
  assert.equal(hasMember(state, 'cCollapsed', elementMember('inside')), true, '收起盒内的卡片成为成员');
  assert.deepEqual(
    containerOf(state, 'cCollapsed').members,
    [elementMember('inside')],
    '只有收起盒内卡片成为成员',
  );
  const containerAfter = containerOf(state, 'cCollapsed');
  assert.deepEqual(
    [containerAfter.x, containerAfter.y, containerAfter.w, containerAfter.h],
    [0, 0, 400, 300],
    '落定不修改容器数据矩形',
  );
  assert.equal(containerAfter.collapsed, true, '落定不改变收起状态');
});

/* ── 14. R3 视觉落定：多个收起容器重叠 ───────────────────── */

check('14. R3 视觉落定：多个收起容器重叠取视觉面积最小；面积并列取先出现者', () => {
  const doc = makeDoc(['A', 'B']);
  const p = { ...container('P', { x: 0, y: 0, w: 240, h: 150 }, []), collapsed: true };
  const q = { ...container('Q', { x: 50, y: 0, w: 300, h: 130 }, []), collapsed: true };
  const t1 = { ...container('T1', { x: 500, y: 0, w: 240, h: 148 }, []), collapsed: true };
  const t2 = { ...container('T2', { x: 600, y: 0, w: 240, h: 148 }, []), collapsed: true };
  let state = snap(
    doc,
    makeSheet({
      positions: { A: { x: 0, y: 0 }, B: { x: 0, y: 0 } },
      containers: [p, q, t1, t2],
    }),
  );
  state = placeCardCenter(state, 'A', 175, 60); // 同时在 P / Q 收起盒内
  state = placeCardCenter(state, 'B', 650, 60); // 同时在 T1 / T2 收起盒内
  const sheet = sheetOf(state);
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'A')).id,
    'P',
    '默认数据矩形面积：P(240×150=36000) < Q(300×130=39000) → P',
  );
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'A'), { visual: true }).id,
    'Q',
    '视觉面积：Q(240×130=31200) < P(240×148=35520) → Q，即使 Q 后出现',
  );
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'B'), { visual: true }).id,
    'T1',
    '视觉面积并列取 sheet.containers 中先出现者',
  );
  state = settleElements(state, 'A', 'B');
  assert.equal(hasMember(state, 'Q', elementMember('A')), true, 'A 归视觉面积最小的 Q');
  assert.equal(hasMember(state, 'P', elementMember('A')), false, 'P 不保留 A');
  assert.equal(hasMember(state, 'T1', elementMember('B')), true, 'B 归先出现的 T1');
  assert.equal(hasMember(state, 'T2', elementMember('B')), false, 'B 不归后出现的 T2');
});

/* ── 15. R4 视觉纳入：收起容器改宽高不吞卡片 ─────────────── */

check('15. R4 视觉纳入：收起容器改宽高不吞收起盒外无主卡片；退出判定仍按数据矩形', () => {
  const doc = makeDoc(['keep', 'outside', 'insideVisual']);
  const cC = { ...container('cC', { x: 0, y: 0, w: 600, h: 400 }, [elementMember('keep')]), collapsed: true };
  let state = snap(
    doc,
    makeSheet({
      positions: { keep: { x: 0, y: 0 }, outside: { x: 0, y: 0 }, insideVisual: { x: 0, y: 0 } },
      containers: [cC],
    }),
  );
  state = placeCardCenter(state, 'keep', 100, 200); // 新数据矩形内、新收起盒外
  state = placeCardCenter(state, 'outside', 260, 250); // 新数据矩形内、新收起盒下方外
  state = placeCardCenter(state, 'insideVisual', 150, 60); // 新收起盒内
  state = documentMod.updateContainer(state, SHEET_ID, 'cC', { w: 300, h: 300 });
  // 改宽高后：数据矩形 {0,0,300,300}，收起盒 {60,0,240,148}。
  assert.deepEqual(
    geometryMod.containerVisualRect(containerOf(state, 'cC')),
    { x: 60, y: 0, w: 240, h: 148 },
    '改宽高后收起盒仍右上角对齐',
  );
  const sheet = sheetOf(state);
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'outside')).id,
    'cC',
    '默认数据矩形语义下 outside 仍在容器内（证明由视觉判定挡住吞卡片）',
  );
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'outside'), { visual: true }),
    null,
    '视觉判定下 outside 在收起盒外',
  );
  state = documentMod.settleContainerResize(state, SHEET_ID, 'cC');
  assert.equal(hasMember(state, 'cC', elementMember('outside')), false, '收起盒外的无主卡片不被纳入');
  assert.equal(hasMember(state, 'cC', elementMember('insideVisual')), true, '收起盒内的无主卡片被纳入');
  assert.equal(hasMember(state, 'cC', elementMember('keep')), true, '已有成员即使在收起盒外也按数据矩形保留');
  assert.deepEqual(
    containerOf(state, 'cC').members.map((member) => member.name).sort(),
    ['insideVisual', 'keep'],
    '只新增收起盒内的无主卡片',
  );
});

/* ── 16. R4 退出重新归属按视觉矩形 ───────────────────────── */

check('16. R4 退出重新归属按视觉矩形：不并入收起盒外的数据矩形容器', () => {
  const doc = makeDoc(['mover']);
  const target = container('target', { x: 0, y: 0, w: 400, h: 300 }, [elementMember('mover')]);
  const collapsed = { ...container('collapsed', { x: 150, y: 0, w: 200, h: 200 }, []), collapsed: true };
  const wide = container('wide', { x: 100, y: 50, w: 300, h: 250 }, []);
  let state = snap(
    doc,
    makeSheet({ positions: { mover: { x: 0, y: 0 } }, containers: [target, collapsed, wide] }),
  );
  state = placeCardCenter(state, 'mover', 200, 150);
  state = documentMod.updateContainer(state, SHEET_ID, 'target', { w: 160, h: 100 });
  const sheet = sheetOf(state);
  // 收起盒 = {150, 0, 200, 148}，中心 (200,150) 在其数据矩形内、收起盒下方外。
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'mover')).id,
    'collapsed',
    '默认数据矩形语义：collapsed(40000) 小于 wide(75000) → collapsed',
  );
  assert.equal(
    geometryMod.containerOwnerForRect(sheet, cardRectOf(state, 'mover'), { visual: true }).id,
    'wide',
    '视觉落定：collapsed 收起盒不命中 → wide',
  );
  state = documentMod.settleContainerResize(state, SHEET_ID, 'target');
  assert.equal(hasMember(state, 'target', elementMember('mover')), false, '中心落出目标数据矩形 → 退出');
  assert.equal(hasMember(state, 'collapsed', elementMember('mover')), false, '退出后不并入收起盒外的收起容器');
  assert.equal(hasMember(state, 'wide', elementMember('mover')), true, '退出后归入视觉命中的 wide');
});

/* ── 17. 迁移默认语义防御 ─────────────────────────────────── */

check('17. 迁移默认语义：旧文档收起容器仍按展开数据矩形迁移成员', () => {
  const doc = makeDoc(['a', 'b']);
  const legacy = { ...container('legacy', { x: 0, y: 0, w: 400, h: 300 }), collapsed: true };
  let state = snap(
    doc,
    makeSheet({ positions: { a: { x: 0, y: 0 }, b: { x: 0, y: 0 } }, containers: [legacy] }),
  );
  state = placeCardCenter(state, 'a', 80, 80); // 数据矩形内、收起盒外
  state = placeCardCenter(state, 'b', 280, 80); // 收起盒内
  const migrated = geometryMod.migrateLegacyContainerMembers(state.doc, sheetOf(state));
  assert.deepEqual(
    migrated.containers[0].members.map((member) => member.name).sort(),
    ['a', 'b'],
    '迁移仍按展开数据矩形把收起盒外的 a 写入成员（与旧 UI 测试一致）',
  );
  assert.deepEqual(
    geometryMod
      .containerMembers(state.doc, sheetOf(state), 'legacy')
      .elements.map((ref) => ref.name)
      .sort(),
    ['a', 'b'],
    '无显式 members 的旧几何回退仍按数据矩形判定',
  );
});

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`\n容器显式成员归属纯模型测试失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`\n容器显式成员归属纯模型测试通过：${results.length}/${results.length}`);
