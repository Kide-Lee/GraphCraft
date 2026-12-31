#!/usr/bin/env node
/**
 * 容器显式成员归属 · 命令层（registry）纯模型测试（jiti 直载 TS，不启动 Electron）。
 *
 * 覆盖共享命令层会创建 / 显示 / 移动对象的命令：
 *  - layout.position：卡片移入 / 移出 / 移到无容器处；同值坐标不落定（不误移矩形外的合法显式成员）；
 *  - layout.visibility：隐藏不改成员；显示后按当前位置落定；类型级显示不改成员；
 *  - element.duplicate：新副本按落点位置落定；
 *  - table.create：新表格按落点位置落定；
 *  - table.update：patch 实际改变 x/y 才落定（同值 / NaN / 纯表格样式改动不落定）。
 *
 * 用法：node tests/container-members-commands.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const { runCommands } = await jiti.import('../src/application/commands/registry.ts');
const geometry = await jiti.import('../src/loom/geometry.ts');

const TYPE = '节点';
const SHEET_ID = 'sheet-1';
const VIEW = { activeSheetId: SHEET_ID, views: {} };
const UI = { sidebarOpen: false, railOpen: false, activeType: TYPE };
const C_IN = 'c_in';
const C_OUT = 'c_out';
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

function makeDoc(names) {
  const elements = {};
  const elementOrder = [];
  for (const name of names) {
    elements[name] = { values: {} };
    elementOrder.push(name);
  }
  return {
    name: '容器成员命令层测试',
    types: [
      {
        name: TYPE,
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

function container(id, rect, members = []) {
  return { id, title: id, x: rect.x, y: rect.y, w: rect.w, h: rect.h, members };
}

const elementMember = (name) => ({ kind: 'element', type: TYPE, name });

/** 卡片型测试页：A/B 默认可见；C 有位置但默认隐藏（供显示类用例）。 */
function makeState({
  visible = ['A', 'B'],
  hiddenTypes = [],
  containers = [],
  tables = [],
} = {}) {
  const sheet = {
    id: SHEET_ID,
    name: '测试页',
    hiddenTypes,
    visible: { [TYPE]: visible },
    positions: {
      [TYPE]: {
        A: { x: 0, y: 0 },
        B: { x: 0, y: 0 },
        C: { x: 100, y: 100 },
      },
    },
    tables,
    textBoxes: [],
    containers,
    shapes: [],
  };
  return { doc: makeDoc(['A', 'B', 'C']), layout: { sheets: [sheet], ui: UI } };
}

const baseContainers = () => [
  container(C_IN, { x: 0, y: 0, w: 600, h: 400 }),
  container(C_OUT, { x: 1000, y: 0, w: 800, h: 800 }),
];

function run(state, command, args) {
  const outcome = runCommands([{ command, args }], state, VIEW);
  assert.ok(outcome && outcome.snapshot, `命令 ${command} 应返回快照`);
  return outcome;
}

function sheetOf(state) {
  return state.layout.sheets.find((item) => item.id === SHEET_ID);
}

function containerOf(state, id) {
  const found = sheetOf(state).containers.find((item) => item.id === id);
  assert.ok(found, `容器 ${id} 应存在`);
  return found;
}

function keyOf(member) {
  if (member && member.kind === 'element') return `element:${member.type}:${member.name}`;
  if (member && member.kind === 'table') return `table:${member.id}`;
  return `other:${JSON.stringify(member)}`;
}

function memberKeys(state, containerId) {
  return containerOf(state, containerId).members.map(keyOf).sort();
}

function hasMember(state, containerId, member) {
  const wanted = keyOf(member);
  return containerOf(state, containerId).members.some((item) => keyOf(item) === wanted);
}

function withMembers(state, containerId, members) {
  return {
    ...state,
    layout: {
      ...state.layout,
      sheets: state.layout.sheets.map((sheet) =>
        sheet.id === SHEET_ID
          ? {
              ...sheet,
              containers: sheet.containers.map((item) =>
                item.id === containerId ? { ...item, members } : item,
              ),
            }
          : sheet,
      ),
    },
  };
}

/* ── 1. layout.position ───────────────────────────────────── */

check('1. layout.position：卡片移入容器 / 移出到另一容器 / 移到无容器处 → 显式成员随落定迁移', () => {
  const state0 = makeState({ containers: baseContainers() });
  assert.deepEqual(memberKeys(state0, C_IN), []);
  assert.deepEqual(memberKeys(state0, C_OUT), []);

  // A 默认在 (0,0)，中心 (108,19) 位于 c_in；移到 (300,200) 中心 (408,219) 仍在 c_in。
  let out = run(state0, 'layout.position', { type: TYPE, element: 'A', x: 300, y: 200 });
  assert.deepEqual(memberKeys(out.snapshot, C_IN), [`element:${TYPE}:A`], '移入 c_in → 成员写入');
  assert.deepEqual(memberKeys(out.snapshot, C_OUT), []);

  // 移到 c_out（1000..1800, 0..800）内。
  out = run(out.snapshot, 'layout.position', { type: TYPE, element: 'A', x: 1200, y: 200 });
  assert.deepEqual(memberKeys(out.snapshot, C_OUT), [`element:${TYPE}:A`], '移出 c_in → 归 c_out');
  assert.deepEqual(memberKeys(out.snapshot, C_IN), [], '旧容器移除该成员');

  // 移到无容器区。
  out = run(out.snapshot, 'layout.position', { type: TYPE, element: 'A', x: 3000, y: 3000 });
  assert.deepEqual(memberKeys(out.snapshot, C_OUT), [], '移到无容器区 → 移除归属');
  assert.deepEqual(memberKeys(out.snapshot, C_IN), []);
});

check('2. layout.position：隐藏卡片移动不参与落定（隐藏不改成员）', () => {
  // A 隐藏但显式属于 c_out（其当前位置在 c_in 矩形内，显式成员合法位于任何位置）。
  const state0 = makeState({
    visible: ['B'],
    containers: [
      container(C_IN, { x: 0, y: 0, w: 600, h: 400 }),
      container(C_OUT, { x: 1000, y: 0, w: 800, h: 800 }, [elementMember('A')]),
    ],
  });
  const out = run(state0, 'layout.position', { type: TYPE, element: 'A', x: 300, y: 200 });
  assert.equal(
    hasMember(out.snapshot, C_OUT, elementMember('A')),
    true,
    '隐藏卡片位于容器外的显式成员不得被落定移出',
  );
  assert.deepEqual(memberKeys(out.snapshot, C_IN), [], '隐藏卡片不得被加入 c_in');
  assert.ok(!sheetOf(out.snapshot).visible[TYPE].includes('A'), 'A 仍隐藏');
});

check('3. layout.position：同值坐标不落定（不误移矩形外的合法显式成员）', () => {
  const state0 = makeState({
    containers: [
      container(C_IN, { x: 0, y: 0, w: 600, h: 400 }),
      container(C_OUT, { x: 1000, y: 0, w: 800, h: 800 }, [elementMember('A')]),
    ],
  });
  const out = run(state0, 'layout.position', { type: TYPE, element: 'A', x: 0, y: 0 });
  assert.equal(
    hasMember(out.snapshot, C_OUT, elementMember('A')),
    true,
    '位置未变化 → 不触发 R3，c_out 的显式成员保留',
  );
  assert.deepEqual(memberKeys(out.snapshot, C_IN), []);
});

/* ── 2. layout.visibility ─────────────────────────────────── */

check('4. layout.visibility：隐藏不改成员；显示后按当前位置落定（隐藏期间移动的位置生效）', () => {
  const state0 = makeState({
    visible: ['B'],
    containers: [
      container(C_IN, { x: 0, y: 0, w: 600, h: 400 }),
      container(C_OUT, { x: 1000, y: 0, w: 800, h: 800 }, [elementMember('A')]),
    ],
  });
  // 隐藏状态下把 A 移到 (300,200)（中心 (408,219) 在 c_in 内）：不落定。
  let out = run(state0, 'layout.position', { type: TYPE, element: 'A', x: 300, y: 200 });
  assert.equal(hasMember(out.snapshot, C_OUT, elementMember('A')), true, '隐藏期间移动不落定');
  assert.ok(!sheetOf(out.snapshot).visible[TYPE].includes('A'));

  // 显示 A：显示并确定位置 → 按当前位置 (300,200) 落定 → 归 c_in，c_out 移除。
  out = run(out.snapshot, 'layout.visibility', { type: TYPE, element: 'A', visible: true });
  assert.ok(sheetOf(out.snapshot).visible[TYPE].includes('A'), 'A 已显示');
  assert.deepEqual(memberKeys(out.snapshot, C_IN), [`element:${TYPE}:A`], '显示后按当前位置归 c_in');
  assert.deepEqual(memberKeys(out.snapshot, C_OUT), [], 'c_out 移除该成员');
});

check('5. layout.visibility：隐藏不再改动成员；显示已可见卡片无变化不落定', () => {
  const state0 = makeState({
    containers: [
      container(C_IN, { x: 0, y: 0, w: 600, h: 400 }),
      container(C_OUT, { x: 1000, y: 0, w: 800, h: 800 }, [elementMember('A')]),
    ],
  });
  // 隐藏 A：不落定，显式成员仍保留在 c_out。
  const hidden = run(state0, 'layout.visibility', { type: TYPE, element: 'A', visible: false });
  assert.ok(!sheetOf(hidden.snapshot).visible[TYPE].includes('A'), 'A 已隐藏');
  assert.equal(hasMember(hidden.snapshot, C_OUT, elementMember('A')), true, '隐藏不改成员');
  assert.deepEqual(memberKeys(hidden.snapshot, C_IN), []);

  // 对已显示且无变化的元素再次显示（B 已在 visible 且位置不变）：不落定。
  // 先把 B 显式放入 c_out（B 当前位置在 c_in 内，显式成员在矩形外）。
  const withB = withMembers(state0, C_OUT, [elementMember('A'), elementMember('B')]);
  const noop = run(withB, 'layout.visibility', { type: TYPE, element: 'B', visible: true });
  assert.equal(hasMember(noop.snapshot, C_OUT, elementMember('B')), true, '已可见且无变化 → 不落定');
  assert.deepEqual(memberKeys(noop.snapshot, C_IN), []);
});

check('6. layout.visibility：类型级显示不改成员；类型隐藏时单卡显示不落定', () => {
  // 类型整体隐藏，A 位置在 c_in 矩形内。
  const state0 = makeState({
    visible: ['A', 'B'],
    hiddenTypes: [TYPE],
    containers: [container(C_IN, { x: 0, y: 0, w: 600, h: 400 })],
  });
  const typeShown = run(state0, 'layout.visibility', { type: TYPE, visible: true });
  assert.deepEqual(memberKeys(typeShown.snapshot, C_IN), [], '类型级显示不触发成员落定');

  // 类型仍隐藏时单卡显示：visible 数组新增 A，但类型不可见 → 不参与落定。
  const hiddenType = makeState({
    visible: ['B'],
    hiddenTypes: [TYPE],
    containers: [container(C_IN, { x: 0, y: 0, w: 600, h: 400 })],
  });
  const shown = run(hiddenType, 'layout.visibility', { type: TYPE, element: 'A', visible: true });
  assert.ok(sheetOf(shown.snapshot).visible[TYPE].includes('A'), '元素级 visible 标记已写入');
  assert.deepEqual(memberKeys(shown.snapshot, C_IN), [], '类型隐藏时卡片不参与落定');
});

/* ── 3. element.duplicate ─────────────────────────────────── */

check('7. element.duplicate：新副本落在 (64,64)（中心在 c_in 内）→ 成为 c_in 显式成员', () => {
  const state0 = makeState({ containers: baseContainers() });
  const out = run(state0, 'element.duplicate', { type: TYPE, name: 'B' });
  const created = out.data.created;
  assert.ok(Array.isArray(created) && created.length === 1, '应返回一个新副本 ref');
  const copyName = created[0].name;
  assert.notEqual(copyName, 'B', '副本应有新名称');
  assert.ok(sheetOf(out.snapshot).visible[TYPE].includes(copyName), '副本应可见');
  assert.ok(
    hasMember(out.snapshot, C_IN, elementMember(copyName)),
    `新副本 ${copyName} 应成为 c_in 成员`,
  );
  assert.deepEqual(memberKeys(out.snapshot, C_OUT), []);
  assert.equal(hasMember(out.snapshot, C_IN, elementMember('B')), false, '源卡片未落定，不进入成员');
});

/* ── 4. table.create / table.update ───────────────────────── */

/** 表格矩形中心（用模型几何计算）。 */
function tableCenter(state, tableId) {
  const table = sheetOf(state).tables.find((item) => item.id === tableId);
  assert.ok(table, `表格 ${tableId} 应存在`);
  const type = state.doc.types.find((item) => item.name === TYPE);
  const rect = geometry.tableRect(table, type);
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, rect };
}

function insideRect(point, rect) {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.w &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.h
  );
}

const C_OUT_RECT = { x: 1000, y: 0, w: 800, h: 800 };

check('8. table.create：新表格在 (64,64)（中心在 c_in 内）→ 成为 c_in 显式成员', () => {
  const state0 = makeState({ containers: baseContainers() });
  const out = run(state0, 'table.create', { type: TYPE, x: 64, y: 64 });
  const tableId = out.data.tableId;
  assert.ok(tableId, '应返回 tableId');
  assert.ok(
    insideRect(tableCenter(out.snapshot, tableId), { x: 0, y: 0, w: 600, h: 400 }),
    '表格中心应落在 c_in 内',
  );
  assert.ok(hasMember(out.snapshot, C_IN, { kind: 'table', id: tableId }), '新表格应成为 c_in 成员');
  assert.deepEqual(memberKeys(out.snapshot, C_OUT), []);
});

check('9. table.update：实际改变 x/y → 落定到新位置的容器；同值 / NaN / 纯表格样式改动不落定', () => {
  const state0 = makeState({ containers: baseContainers() });
  const created = run(state0, 'table.create', { type: TYPE, x: 64, y: 64 });
  const tableId = created.data.tableId;
  assert.ok(hasMember(created.snapshot, C_IN, { kind: 'table', id: tableId }), '创建后归 c_in');

  // 移到 c_out 矩形内（中心断言）。
  let moved = run(created.snapshot, 'table.update', { table: tableId, patch: { x: 1000, y: 100 } });
  assert.ok(insideRect(tableCenter(moved.snapshot, tableId), C_OUT_RECT), '表格中心应落在 c_out 内');
  assert.deepEqual(memberKeys(moved.snapshot, C_OUT), [`table:${tableId}`], '表格移到 c_out → 成员迁入');
  assert.deepEqual(memberKeys(moved.snapshot, C_IN), [], 'c_in 移除该表格');

  // 移到无容器区 (3000,3000)。
  const away = run(moved.snapshot, 'table.update', { table: tableId, patch: { x: 3000, y: 3000 } });
  assert.ok(!insideRect(tableCenter(away.snapshot, tableId), C_OUT_RECT), '表格中心应在容器外');
  assert.deepEqual(memberKeys(away.snapshot, C_OUT), [], '移到无容器区 → 移除归属');

  // 显式成员位于矩形外的合法快照：表格位置在容器外，但 c_out 显式持有它。
  const orphanOwner = withMembers(away.snapshot, C_OUT, [{ kind: 'table', id: tableId }]);
  const same = run(orphanOwner, 'table.update', { table: tableId, patch: { x: 3000, y: 3000 } });
  assert.equal(
    hasMember(same.snapshot, C_OUT, { kind: 'table', id: tableId }),
    true,
    '同值 patch 不触发落定：矩形外的合法显式成员保留',
  );

  const nanPatch = run(orphanOwner, 'table.update', { table: tableId, patch: { x: NaN, y: 3000 } });
  assert.equal(hasMember(nanPatch.snapshot, C_OUT, { kind: 'table', id: tableId }), true, 'NaN x 被忽略、不落定');

  const styleOnly = run(orphanOwner, 'table.update', { table: tableId, patch: { hiddenRows: [] } });
  assert.equal(
    hasMember(styleOnly.snapshot, C_OUT, { kind: 'table', id: tableId }),
    true,
    '纯表格样式 / 隐藏行改动不落定',
  );

  // 实际移动 1px 且仍在容器外 → 落定 → 移除归属。
  const realMove = run(orphanOwner, 'table.update', { table: tableId, patch: { x: 3001, y: 3000 } });
  assert.deepEqual(memberKeys(realMove.snapshot, C_OUT), [], '实际位置变化 → 落定移除（容器外）');
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n──────── 汇总 ────────');
const failed = results.filter((item) => !item.ok);
console.log(`通过 ${results.length - failed.length} / ${results.length}`);
if (failed.length) {
  console.error('失败项目：');
  for (const item of failed) console.error(`  - ${item.name}\n      ${item.detail}`);
  process.exitCode = 1;
}