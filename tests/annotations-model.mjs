#!/usr/bin/env node
/**
 * 文本框 / 容器 / 预设形状 · 纯模型回归。
 *
 * 不启动 Electron / 浏览器：用 jiti 加载 src/loom 下的 TS 模型
 * （document / serialize / geometry）。
 *
 * 覆盖：
 *  - createTextBox / updateTextBox / deleteTextBox 与 createContainer / updateContainer / deleteContainer；
 *  - createShape / updateShape / deleteShape：默认值、颜色校验、边框粗细与尺寸 clamp；
 *  - containerMembers：可见卡片 / 表格 / 文本框 / 形状的显式成员读取（settleContainerMembership 落定）、
 *    边界含入、拖入拖出；缺省 members 的旧容器仍回退几何判定；
 *  - exportProject：editor.sheets[] 携带装饰对象、业务 types 不含装饰对象、非空才写出；
 *  - serializeProject → parseProjectText 往返、旧工程缺省 []、解析脏数据宽容清洗；
 *  - reconcileEditor：缺省 / 非数组 / 重复 id / 越界与非法值的清洗补齐。
 *
 * 用法：node tests/annotations-model.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');
const shapeSvgMod = await jiti.import('../src/loom/shapeSvg.ts');
const { SHAPE_SVG_MAX_LENGTH, readShapeSvgStyle } = shapeSvgMod;

const {
  TEXT_BOX_SIZE,
  TEXT_BOX_LIMITS,
  CONTAINER_SIZE,
  CONTAINER_LIMITS,
  CONTAINER_TITLE_MAX_LENGTH,
  SHAPE_SIZE,
  SHAPE_LIMITS,
  SHAPE_KINDS,
  SHAPE_STROKE_WIDTH_LIMITS,
  DEFAULT_SHAPE_FILL,
  DEFAULT_SHAPE_STROKE,
  DEFAULT_SHAPE_STROKE_WIDTH,
  cardSize,
  tableRect,
} = geometryMod;

const results = [];

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error?.message || String(error)}`);
  }
}

function expectThrows(fn, pattern, message) {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, `${message || '应抛出错误'}（实际未抛错）`);
  const text = thrown instanceof Error ? thrown.message : String(thrown);
  if (pattern instanceof RegExp) {
    assert.match(text, pattern, `${message || '错误信息不符'}：实际「${text}」`);
  } else if (typeof pattern === 'string') {
    assert.ok(
      text.includes(pattern),
      `${message || '错误信息不符'}：期望包含「${pattern}」，实际「${text}」`,
    );
  }
  return thrown;
}

/* ── 状态辅助 ─────────────────────────────────────────────── */

function blankState() {
  return documentMod.createBlankEditorSnapshot();
}

function sheetOf(state, index = 0) {
  return state.layout.sheets[index];
}

function sheetById(state, id) {
  const sheet = state.layout.sheets.find((item) => item.id === id);
  assert.ok(sheet, `应存在标签页 ${id}`);
  return sheet;
}

function typeOf(state, name) {
  const type = state.doc.types.find((item) => item.name === name);
  assert.ok(type, `应存在类型 ${name}`);
  return type;
}

function textBoxOf(state, sheetId, id) {
  const box = sheetById(state, sheetId).textBoxes.find((item) => item.id === id);
  assert.ok(box, `应存在文本框 ${id}`);
  return box;
}

function containerOf(state, sheetId, id) {
  const container = sheetById(state, sheetId).containers.find((item) => item.id === id);
  assert.ok(container, `应存在容器 ${id}`);
  return container;
}

function shapeOf(state, sheetId, id) {
  const shape = sheetById(state, sheetId).shapes.find((item) => item.id === id);
  assert.ok(shape, `应存在形状 ${id}`);
  return shape;
}

function addCard(state, sheetId, typeName, name, x, y) {
  let next = documentMod.addElement(state, typeName, name).state;
  next = documentMod.setElementVisible(next, sheetId, { type: typeName, name }, true, { x, y }).state;
  return next;
}

/**
 * 场景（第一页）：
 *  - 容器 A (200,200) 默认 480×320，中心 (440,360)；容器 C 嵌在 A 内但本身不算成员；
 *  - 容器 B (1200,100)，只含自己的文本框与形状；
 *  - 卡片：铁在 A 内；铜在远处；银在 A 内但元素级隐藏；
 *  - 表格：物品表格中心移到 A 中心；另一张配方表格在远处；
 *  - 文本框 / 形状：A 内各一、远处各一、B 内各一。
 * 第二页为空。
 */
function buildScene() {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondSheetId = added.sheetId;

  const containerA = documentMod.createContainer(state, sheetId, 200, 200);
  state = containerA.state;
  const containerAId = containerA.containerId;
  const containerB = documentMod.createContainer(state, sheetId, 1200, 100);
  state = containerB.state;
  const containerBId = containerB.containerId;
  const containerC = documentMod.createContainer(state, sheetId, 420, 260);
  state = containerC.state;
  const containerCId = containerC.containerId;

  const a = containerOf(state, sheetId, containerAId);
  const cx = a.x + a.w / 2;
  const cy = a.y + a.h / 2;

  state = addCard(state, sheetId, '物品', '铁', a.x + 100, a.y + 100);
  state = addCard(state, sheetId, '物品', '铜', 3000, 3000);
  state = addCard(state, sheetId, '物品', '银', a.x + 80, a.y + 80);
  // 创建落定：新容器的成员为空数组，卡片创建后显式 settle 才会加入（银隐藏前落定，随后隐藏仍保留成员记录）。
  state = documentMod.settleContainerMembership(state, sheetId, {
    elements: [
      { type: '物品', name: '铁' },
      { type: '物品', name: '铜' },
      { type: '物品', name: '银' },
    ],
  });
  state = documentMod.setElementVisible(state, sheetId, { type: '物品', name: '银' }, false).state;

  const bTextBox = documentMod.createTextBox(state, sheetId, 1300, 150);
  state = bTextBox.state;
  const bTextBoxId = bTextBox.textBoxId;
  const bShape = documentMod.createShape(state, sheetId, 'diamond', 1300, 250);
  state = bShape.state;
  const bShapeId = bShape.shapeId;
  state = documentMod.settleContainerMembership(state, sheetId, {
    textBoxIds: [bTextBoxId],
    shapeIds: [bShapeId],
  });

  const outsideTable = documentMod.createTable(state, sheetId, '配方', 3000, 3000);
  state = outsideTable.state;
  const outsideTableId = outsideTable.tableId;
  const insideTable = documentMod.createTable(state, sheetId, '物品', 400, 300);
  state = insideTable.state;
  const insideTableId = insideTable.tableId;
  const insideTableRect = tableRect(
    sheetById(state, sheetId).tables.find((table) => table.id === insideTableId),
    typeOf(state, '物品'),
  );
  state = documentMod.moveTable(state, sheetId, insideTableId, cx - insideTableRect.w / 2, cy - insideTableRect.h / 2);
  state = documentMod.settleContainerMembership(state, sheetId, { tableIds: [insideTableId] });

  const insideTextBox = documentMod.createTextBox(state, sheetId, a.x + 60, a.y + 60);
  state = insideTextBox.state;
  const insideTextBoxId = insideTextBox.textBoxId;
  const outsideTextBox = documentMod.createTextBox(state, sheetId, 3000, 3000);
  state = outsideTextBox.state;
  const outsideTextBoxId = outsideTextBox.textBoxId;

  const insideShape = documentMod.createShape(state, sheetId, 'ellipse', a.x + 100, a.y + 140);
  state = insideShape.state;
  const insideShapeId = insideShape.shapeId;
  state = documentMod.settleContainerMembership(state, sheetId, {
    textBoxIds: [insideTextBoxId],
    shapeIds: [insideShapeId],
  });
  const outsideShape = documentMod.createShape(state, sheetId, 'star', 3000, 3000);
  state = outsideShape.state;
  const outsideShapeId = outsideShape.shapeId;

  return {
    state,
    sheetId,
    secondSheetId,
    containerAId,
    containerBId,
    containerCId,
    insideTableId,
    outsideTableId,
    insideTextBoxId,
    outsideTextBoxId,
    bTextBoxId,
    insideShapeId,
    outsideShapeId,
    bShapeId,
  };
}

/* ── 创建 ─────────────────────────────────────────────────── */

check('createTextBox：指定页指定位置创建，默认尺寸 / 空 markdown，其它页不受影响', () => {
  let state = blankState();
  const firstId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const before = state;

  const first = documentMod.createTextBox(state, firstId, 120, 140);
  state = first.state;
  assert.equal(typeof first.textBoxId, 'string');
  assert.ok(first.textBoxId.length > 0);
  assert.deepEqual(textBoxOf(state, firstId, first.textBoxId), {
    id: first.textBoxId,
    x: 120,
    y: 140,
    w: TEXT_BOX_SIZE.w,
    h: TEXT_BOX_SIZE.h,
    markdown: '',
  });
  assert.match(first.textBoxId, /^tb_/, '文本框 id 应以 tb_ 开头');
  assert.equal(sheetById(state, secondId).textBoxes.length, 0, '其它页不应出现新文本框');
  assert.equal(sheetById(before, firstId).textBoxes.length, 0, '不得修改传入快照');

  const second = documentMod.createTextBox(state, secondId, Number.NaN, Number.POSITIVE_INFINITY);
  state = second.state;
  const onSecond = textBoxOf(state, secondId, second.textBoxId);
  assert.equal(onSecond.x, 0, '非有限 x 回退为 0');
  assert.equal(onSecond.y, 0, '非有限 y 回退为 0');
  assert.equal(sheetById(state, secondId).textBoxes.length, 1);
  assert.equal(sheetById(state, firstId).textBoxes.length, 1);
  assert.equal(textBoxOf(state, firstId, first.textBoxId).x, 120, '第二页创建不影响第一页');

  expectThrows(() => documentMod.createTextBox(state, '不存在页', 0, 0), '标签页不存在');
});

check('createContainer：指定页指定位置创建，默认尺寸 / 空标题，其它页不受影响', () => {
  let state = blankState();
  const firstId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const before = state;

  const first = documentMod.createContainer(state, firstId, 120, 140);
  state = first.state;
  assert.equal(typeof first.containerId, 'string');
  assert.ok(first.containerId.length > 0);
  assert.match(first.containerId, /^ct_/, '容器 id 应以 ct_ 开头');
  assert.deepEqual(containerOf(state, firstId, first.containerId), {
    id: first.containerId,
    title: '',
    x: 120,
    y: 140,
    w: CONTAINER_SIZE.w,
    h: CONTAINER_SIZE.h,
    members: [],
  });
  assert.equal(sheetById(state, secondId).containers.length, 0, '其它页不应出现新容器');
  assert.equal(sheetById(before, firstId).containers.length, 0, '不得修改传入快照');

  const second = documentMod.createContainer(state, secondId, Number.NaN, Number.POSITIVE_INFINITY);
  state = second.state;
  const onSecond = containerOf(state, secondId, second.containerId);
  assert.equal(onSecond.x, 0);
  assert.equal(onSecond.y, 0);
  assert.equal(sheetById(state, firstId).containers.length, 1);
  assert.equal(sheetById(state, secondId).containers.length, 1);
  assert.equal(containerOf(state, firstId, first.containerId).x, 120);

  expectThrows(() => documentMod.createContainer(state, '不存在页', 0, 0), '标签页不存在');
});

check('createShape：支持全部预设种类，默认尺寸 / 颜色 / 边框，指定页生效', () => {
  let state = blankState();
  const firstId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const before = state;

  assert.equal(SHAPE_KINDS.length, 8);
  const ids = [];
  let offset = 20;
  for (const kind of SHAPE_KINDS) {
    const created = documentMod.createShape(state, firstId, kind, offset, offset + 5);
    state = created.state;
    ids.push(created.shapeId);
    const shape = shapeOf(state, firstId, created.shapeId);
    assert.match(created.shapeId, /^sh_/, '形状 id 应以 sh_ 开头');
    assert.deepEqual(
      { id: shape.id, shape: shape.shape, x: shape.x, y: shape.y, w: shape.w, h: shape.h },
      {
        id: created.shapeId,
        shape: kind,
        x: offset,
        y: offset + 5,
        w: SHAPE_SIZE.w,
        h: SHAPE_SIZE.h,
      },
      `形状 ${kind} 的默认几何不符`,
    );
    assert.equal(shape.fill, DEFAULT_SHAPE_FILL);
    assert.equal(shape.stroke, DEFAULT_SHAPE_STROKE);
    assert.equal(shape.strokeWidth, DEFAULT_SHAPE_STROKE_WIDTH);
    offset += 10;
  }
  assert.equal(sheetById(state, firstId).shapes.length, SHAPE_KINDS.length);
  assert.equal(new Set(ids).size, SHAPE_KINDS.length, '每个形状 id 应唯一');
  assert.equal(sheetById(state, secondId).shapes.length, 0, '其它页不应出现新形状');
  assert.equal(sheetById(before, firstId).shapes.length, 0, '不得修改传入快照');

  // 非有限坐标 → 0；可以创建在第二页
  const weird = documentMod.createShape(state, secondId, 'hexagon', Number.NaN, Number.POSITIVE_INFINITY);
  state = weird.state;
  const moved = shapeOf(state, secondId, weird.shapeId);
  assert.equal(moved.x, 0);
  assert.equal(moved.y, 0);
  assert.equal(sheetById(state, firstId).shapes.length, SHAPE_KINDS.length);

  // 未知形状种类 / 未知页 → 中文业务错误
  expectThrows(() => documentMod.createShape(state, firstId, 'blob', 0, 0), '不支持的形状类型');
  expectThrows(() => documentMod.createShape(state, '不存在页', 'rectangle', 0, 0), '标签页不存在');
});

/* ── 更新 ─────────────────────────────────────────────────── */

check('updateTextBox：改 x/y/w/h/markdown，w/h 越界 clamp，非有限值保留', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const created = documentMod.createTextBox(state, sheetId, 10, 20);
  state = created.state;
  const id = created.textBoxId;
  const before = state;

  const markdown = '# 标题\n\n- 项 <b>加粗</b>\n\n<div>内嵌 HTML</div>';
  state = documentMod.updateTextBox(state, sheetId, id, {
    x: 30,
    y: 40,
    w: 500,
    h: 400,
    markdown,
  });
  let box = textBoxOf(state, sheetId, id);
  assert.equal(box.x, 30);
  assert.equal(box.y, 40);
  assert.equal(box.w, 500);
  assert.equal(box.h, 400);
  assert.equal(box.markdown, markdown, 'markdown 应原样保存（含换行与 HTML）');
  assert.equal(textBoxOf(before, sheetId, id).x, 10, '不得修改传入快照');
  assert.equal(textBoxOf(before, sheetId, id).markdown, '');

  state = documentMod.updateTextBox(state, sheetId, id, { w: 1, h: 99999 });
  box = textBoxOf(state, sheetId, id);
  assert.equal(box.w, TEXT_BOX_LIMITS.w.min, '过小宽度应 clamp 到下限');
  assert.equal(box.h, TEXT_BOX_LIMITS.h.max, '过大高度应 clamp 到上限');

  state = documentMod.updateTextBox(state, sheetId, id, { w: 99999, h: 1 });
  box = textBoxOf(state, sheetId, id);
  assert.equal(box.w, TEXT_BOX_LIMITS.w.max);
  assert.equal(box.h, TEXT_BOX_LIMITS.h.min);

  // 非有限数字 / 非字符串 markdown 一律忽略；无有效变化时原样返回同一快照
  const snapshot = state;
  state = documentMod.updateTextBox(state, sheetId, id, {
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
    w: Number.NaN,
    h: Number.NEGATIVE_INFINITY,
    markdown: 123,
  });
  assert.equal(state, snapshot, '无效更新应原样返回同一快照');

  // markdown 允许空串
  state = documentMod.updateTextBox(state, sheetId, id, { markdown: '' });
  assert.equal(textBoxOf(state, sheetId, id).markdown, '');
  assert.equal(textBoxOf(state, sheetId, id).w, TEXT_BOX_LIMITS.w.max, '只改 markdown 时其它字段不变');

  // 未知 id 原样返回；未知页抛中文业务错误；其它页不受影响
  assert.equal(documentMod.updateTextBox(state, sheetId, '不存在的文本框', { markdown: 'x' }), state);
  assert.equal(sheetById(state, secondId).textBoxes.length, 0);
  expectThrows(
    () => documentMod.updateTextBox(state, '不存在页', id, { markdown: 'x' }),
    '标签页不存在',
  );
});

check('updateContainer：改 title / x / y / w / h，标题规整截断，尺寸 clamp', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const created = documentMod.createContainer(state, sheetId, 50, 60);
  state = created.state;
  const id = created.containerId;
  const before = state;

  state = documentMod.updateContainer(state, sheetId, id, {
    x: 31,
    y: 42,
    w: 640,
    h: 520,
    title: '  规划区  ',
  });
  assert.deepEqual(containerOf(state, sheetId, id), {
    id,
    title: '规划区',
    x: 31,
    y: 42,
    w: 640,
    h: 520,
    members: [],
  });
  assert.equal(containerOf(before, sheetId, id).title, '', '不得修改传入快照');
  assert.equal(containerOf(before, sheetId, id).x, 50);

  state = documentMod.updateContainer(state, sheetId, id, { w: 1, h: 999999 });
  let container = containerOf(state, sheetId, id);
  assert.equal(container.w, CONTAINER_LIMITS.w.min, '过小宽度应 clamp 到下限');
  assert.equal(container.h, CONTAINER_LIMITS.h.max, '过大高度应 clamp 到上限');

  state = documentMod.updateContainer(state, sheetId, id, { w: 999999, h: 1 });
  container = containerOf(state, sheetId, id);
  assert.equal(container.w, CONTAINER_LIMITS.w.max);
  assert.equal(container.h, CONTAINER_LIMITS.h.min);

  // 换行 / 制表 / 控制字符 → 空格，并去首尾空白
  state = documentMod.updateContainer(state, sheetId, id, { title: '甲\n乙\t丙\u0000丁\u007f戊' });
  assert.equal(containerOf(state, sheetId, id).title, '甲 乙 丙 丁 戊');

  // 超长标题按 Unicode 码点截断
  state = documentMod.updateContainer(state, sheetId, id, { title: `  ${'字'.repeat(120)}  ` });
  container = containerOf(state, sheetId, id);
  assert.equal(Array.from(container.title).length, CONTAINER_TITLE_MAX_LENGTH);
  assert.equal(container.title, '字'.repeat(CONTAINER_TITLE_MAX_LENGTH));

  // 空标题合法
  state = documentMod.updateContainer(state, sheetId, id, { title: '' });
  assert.equal(containerOf(state, sheetId, id).title, '');

  // 非有限数字 / 非字符串 title 忽略；无有效变化时原样返回同一快照
  const snapshot = state;
  state = documentMod.updateContainer(state, sheetId, id, {
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
    w: Number.NaN,
    h: Number.NEGATIVE_INFINITY,
    title: 123,
  });
  assert.equal(state, snapshot, '无效更新应原样返回同一快照');

  assert.equal(documentMod.updateContainer(state, sheetId, '不存在的容器', { title: 'x' }), state);
  assert.equal(sheetById(state, secondId).containers.length, 0);
  expectThrows(
    () => documentMod.updateContainer(state, '不存在页', id, { title: 'x' }),
    '标签页不存在',
  );
});

check('updateShape：颜色校验、strokeWidth / 尺寸 clamp，形状种类不可改', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const created = documentMod.createShape(state, sheetId, 'rounded-rectangle', 50, 60);
  state = created.state;
  const id = created.shapeId;
  const before = state;

  state = documentMod.updateShape(state, sheetId, id, {
    x: 100,
    y: 110,
    w: 5,
    h: 99999,
    fill: '#ABC',
    stroke: '#11223344',
    strokeWidth: 999,
  });
  assert.deepEqual(shapeOf(state, sheetId, id), {
    id,
    shape: 'rounded-rectangle',
    x: 100,
    y: 110,
    w: SHAPE_LIMITS.w.min,
    h: SHAPE_LIMITS.h.max,
    fill: '#ABC',
    stroke: '#11223344',
    strokeWidth: SHAPE_STROKE_WIDTH_LIMITS.max,
  });
  assert.equal(shapeOf(before, sheetId, id).x, 50, '不得修改传入快照');
  assert.equal(shapeOf(before, sheetId, id).fill, DEFAULT_SHAPE_FILL);

  state = documentMod.updateShape(state, sheetId, id, {
    w: 99999,
    h: 1,
    fill: 'red',
    stroke: '#12',
    strokeWidth: -3,
  });
  let shape = shapeOf(state, sheetId, id);
  assert.equal(shape.w, SHAPE_LIMITS.w.max);
  assert.equal(shape.h, SHAPE_LIMITS.h.min);
  assert.equal(shape.fill, DEFAULT_SHAPE_FILL, '非 #hex 填充色应回退默认');
  assert.equal(shape.stroke, DEFAULT_SHAPE_STROKE, '非 #hex 边框色应回退默认');
  assert.equal(shape.strokeWidth, SHAPE_STROKE_WIDTH_LIMITS.min, '负边框粗细应 clamp 到 0');

  // 合法简写 / 带 alpha / 带首尾空白的颜色；大小写保留
  state = documentMod.updateShape(state, sheetId, id, {
    fill: '  #a1B  ',
    stroke: '#AABBCCDD ',
    strokeWidth: 12,
  });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#a1B');
  assert.equal(shape.stroke, '#AABBCCDD');
  assert.equal(shape.strokeWidth, 12);
  assert.equal(shape.shape, 'rounded-rectangle', '形状种类创建后保持不变');

  // 各种非法颜色一律回退默认（含空串、rgb()/hsl()、长度不对、非字符串）
  for (const bad of ['red', 'rgb(0, 0, 0)', 'hsl(0, 0%, 0%)', '#12', '#1234', '#12345', '#GGGGGG', '', 123]) {
    state = documentMod.updateShape(state, sheetId, id, { fill: bad });
    assert.equal(shapeOf(state, sheetId, id).fill, DEFAULT_SHAPE_FILL, `fill=${String(bad)} 应回退默认`);
  }
  state = documentMod.updateShape(state, sheetId, id, { stroke: 'transparent' });
  assert.equal(shapeOf(state, sheetId, id).stroke, DEFAULT_SHAPE_STROKE);

  // 非有限数字保留原值；patch 里的 shape 字段被忽略
  const snapshot = state;
  const current = shapeOf(snapshot, sheetId, id);
  state = documentMod.updateShape(state, sheetId, id, {
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
    w: Number.NaN,
    h: Number.NaN,
    strokeWidth: Number.NaN,
    shape: 'star',
  });
  assert.equal(state, snapshot, '无效字段 / 不支持的 shape 字段应被忽略');
  assert.deepEqual(shapeOf(state, sheetId, id), current);

  // 未知 id 原样返回；未知页抛中文业务错误；其它页不受影响
  assert.equal(documentMod.updateShape(state, sheetId, '不存在的形状', { x: 1 }), state);
  assert.equal(sheetById(state, secondId).shapes.length, 0);
  expectThrows(
    () => documentMod.updateShape(state, '不存在页', id, { x: 1 }),
    '标签页不存在',
  );
});

/* ── 删除 ─────────────────────────────────────────────────── */

check('deleteTextBox / deleteContainer：只移除目标对象，原快照不可变，未知 id 原样返回', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const tbA = documentMod.createTextBox(state, sheetId, 10, 10);
  state = tbA.state;
  const tbB = documentMod.createTextBox(state, sheetId, 20, 20);
  state = tbB.state;
  const ctA = documentMod.createContainer(state, sheetId, 30, 30);
  state = ctA.state;
  const ctB = documentMod.createContainer(state, sheetId, 40, 40);
  state = ctB.state;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const tbOnSecond = documentMod.createTextBox(state, secondId, 50, 50);
  state = tbOnSecond.state;

  const before = state;
  state = documentMod.deleteTextBox(state, sheetId, tbA.textBoxId);
  assert.deepEqual(
    sheetById(state, sheetId).textBoxes.map((item) => item.id),
    [tbB.textBoxId],
  );
  assert.equal(sheetById(before, sheetId).textBoxes.length, 2, '不得修改传入快照');
  assert.equal(sheetById(state, secondId).textBoxes[0].id, tbOnSecond.textBoxId, '其它页不受影响');
  assert.equal(
    documentMod.deleteTextBox(state, sheetId, tbA.textBoxId),
    state,
    '重复删除未知 id 应原样返回同一快照',
  );

  state = documentMod.deleteContainer(state, sheetId, ctB.containerId);
  assert.deepEqual(
    sheetById(state, sheetId).containers.map((item) => item.id),
    [ctA.containerId],
  );
  assert.equal(sheetById(before, sheetId).containers.length, 2, '不得修改传入快照');
  assert.equal(
    documentMod.deleteContainer(state, sheetId, '缺失容器'),
    state,
    '删除未知容器 id 应原样返回同一快照',
  );

  expectThrows(
    () => documentMod.deleteTextBox(state, '不存在页', tbB.textBoxId),
    '标签页不存在',
  );
  expectThrows(
    () => documentMod.deleteContainer(state, '不存在页', ctA.containerId),
    '标签页不存在',
  );
});

check('deleteShape：只移除目标形状，原快照不可变，未知 id 原样返回', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const a = documentMod.createShape(state, sheetId, 'rectangle', 10, 20);
  state = a.state;
  const b = documentMod.createShape(state, sheetId, 'star', 30, 40);
  state = b.state;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const c = documentMod.createShape(state, secondId, 'ellipse', 50, 60);
  state = c.state;
  const before = state;

  state = documentMod.deleteShape(state, sheetId, a.shapeId);
  assert.deepEqual(
    sheetById(state, sheetId).shapes.map((item) => item.id),
    [b.shapeId],
  );
  assert.equal(sheetById(before, sheetId).shapes.length, 2, '不得修改传入快照');
  assert.equal(sheetById(state, secondId).shapes[0].id, c.shapeId, '其它页不受影响');
  assert.equal(
    documentMod.deleteShape(state, sheetId, a.shapeId),
    state,
    '重复删除未知 id 应原样返回同一快照',
  );
  assert.equal(documentMod.deleteShape(state, sheetId, '缺失形状'), state);

  expectThrows(
    () => documentMod.deleteShape(state, '不存在页', b.shapeId),
    '标签页不存在',
  );
  assert.equal(sheetById(state, sheetId).shapes.length, 1);
});

/* ── containerMembers ─────────────────────────────────────── */

check('containerMembers：容器内可见卡片 / 表格 / 文本框 / 形状均为成员，其它容器与自身不计入', () => {
  const scene = buildScene();
  const state = scene.state;
  const sheet = sheetById(state, scene.sheetId);
  const members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  assert.deepEqual(Object.keys(members).sort(), ['elements', 'shapeIds', 'tableIds', 'textBoxIds']);
  assert.deepEqual(members, {
    elements: [{ type: '物品', name: '铁' }],
    tableIds: [scene.insideTableId],
    textBoxIds: [scene.insideTextBoxId],
    shapeIds: [scene.insideShapeId],
  });
  // 嵌套在 A 内部的容器 C 自身不会出现在任何成员列表里
  const memberIds = [...members.tableIds, ...members.textBoxIds, ...members.shapeIds];
  assert.equal(memberIds.includes(scene.containerCId), false);
  assert.equal(members.elements.some((ref) => ref.name === scene.containerCId), false);

  // 其它容器 B 只看到自己的成员
  const membersB = geometryMod.containerMembers(state.doc, sheet, scene.containerBId);
  assert.deepEqual(membersB, {
    elements: [],
    tableIds: [],
    textBoxIds: [scene.bTextBoxId],
    shapeIds: [scene.bShapeId],
  });

  // 未知容器 id / 脏 containers 字段：返回空结果，不抛异常
  const empty = { elements: [], tableIds: [], textBoxIds: [], shapeIds: [] };
  assert.deepEqual(geometryMod.containerMembers(state.doc, sheet, '不存在容器'), empty);
  assert.deepEqual(
    geometryMod.containerMembers(state.doc, { ...sheet, containers: null }, scene.containerAId),
    empty,
  );
});

check('containerMembers：不可见卡片、中心在外的对象、未知类型的表格不计入；边界含入', () => {
  const scene = buildScene();
  let state = scene.state;
  const sheetId = scene.sheetId;
  const a = containerOf(state, sheetId, scene.containerAId);
  let sheet = sheetById(state, sheetId);

  let members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  // 铜（外）、银（元素级隐藏）、外部表格 / 文本框 / 形状均不属于 A
  assert.equal(members.elements.some((ref) => ref.name === '铜'), false);
  assert.equal(members.elements.some((ref) => ref.name === '银'), false);
  assert.equal(members.tableIds.includes(scene.outsideTableId), false);
  assert.equal(members.textBoxIds.includes(scene.outsideTextBoxId), false);
  assert.equal(members.shapeIds.includes(scene.outsideShapeId), false);

  // 类型级隐藏：卡片不计入，但表格仍按“枚举类型存在 + 中心在内”计入
  state = documentMod.setTypeVisible(state, sheetId, '物品', false).state;
  sheet = sheetById(state, sheetId);
  members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  assert.deepEqual(members.elements, []);
  assert.deepEqual(members.tableIds, [scene.insideTableId]);

  // 恢复类型显示后铁回来
  state = documentMod.setTypeVisible(state, sheetId, '物品', true).state;
  sheet = sheetById(state, sheetId);
  members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  assert.deepEqual(members.elements, [{ type: '物品', name: '铁' }]);

  // 矩形与容器相交 10px，但中心在容器左边界之外 → 落定后仍不算成员（按中心判定，不是矩形相交）
  const size = cardSize(typeOf(state, '物品'));
  state = documentMod.moveElements(state, sheetId, [
    { type: '物品', name: '铜', x: a.x - size.w + 10, y: a.y + a.h / 2 - size.h / 2 },
  ]);
  state = documentMod.settleContainerMembership(state, sheetId, {
    elements: [{ type: '物品', name: '铜' }],
  });
  sheet = sheetById(state, sheetId);
  members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  assert.equal(members.elements.some((ref) => ref.name === '铜'), false, '矩形相交但中心在外不算成员');

  // 枚举类型不存在的表格即使被写进显式成员也不计入（以 doc 中类型存在为准）
  const realTable = sheet.tables.find((table) => table.id === scene.insideTableId);
  const ghostContainer = {
    ...containerOf(state, sheetId, scene.containerAId),
    members: [
      ...containerOf(state, sheetId, scene.containerAId).members,
      { kind: 'table', id: 'ghost-table' },
    ],
  };
  const ghostSheet = {
    ...sheet,
    tables: [
      ...sheet.tables,
      {
        ...realTable,
        id: 'ghost-table',
        enumType: '不存在的枚举类型',
        x: a.x + 10,
        y: a.y + 10,
        columnOrder: [],
        hiddenColumns: [],
        rowOrder: [],
        hiddenRows: [],
      },
    ],
    containers: sheet.containers.map((item) =>
      item.id === scene.containerAId ? ghostContainer : item,
    ),
  };
  members = geometryMod.containerMembers(state.doc, ghostSheet, scene.containerAId);
  assert.equal(members.tableIds.includes('ghost-table'), false, '枚举类型不存在的表格不计入');
  assert.deepEqual(members.tableIds, [scene.insideTableId]);

  // 边界含入（R2 中心判定，落定后写入显式成员）：形状中心精确落在容器右边界上 → 计入；再向右 0.5px → 不计
  const insideShape = shapeOf(state, sheetId, scene.insideShapeId);
  state = documentMod.updateShape(state, sheetId, scene.insideShapeId, {
    x: a.x + a.w - insideShape.w / 2,
    y: a.y + a.h / 2 - insideShape.h / 2,
  });
  state = documentMod.settleContainerMembership(state, sheetId, {
    shapeIds: [scene.insideShapeId],
  });
  sheet = sheetById(state, sheetId);
  members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  assert.ok(members.shapeIds.includes(scene.insideShapeId), '中心恰好在容器右边界上应计入');

  state = documentMod.updateShape(state, sheetId, scene.insideShapeId, {
    x: a.x + a.w - insideShape.w / 2 + 0.5,
  });
  state = documentMod.settleContainerMembership(state, sheetId, {
    shapeIds: [scene.insideShapeId],
  });
  sheet = sheetById(state, sheetId);
  members = geometryMod.containerMembers(state.doc, sheet, scene.containerAId);
  assert.equal(members.shapeIds.includes(scene.insideShapeId), false, '中心越过边界 0.5px 落定后即移出 A');
});

check('containerMembers：拖动卡片 / 文本框 / 形状 / 表格进出容器并落定后显式成员随之变化', () => {
  const scene = buildScene();
  let state = scene.state;
  const sheetId = scene.sheetId;
  const a = containerOf(state, sheetId, scene.containerAId);
  const collect = (current) =>
    geometryMod.containerMembers(current.doc, sheetById(current, sheetId), scene.containerAId);

  // 1) 卡片“铜”从容器外拖入 A（模拟 moveElements 更新位置，再 settleContainerMembership 落定归属）
  const itemSize = cardSize(typeOf(state, '物品'));
  state = documentMod.moveElements(state, sheetId, [
    {
      type: '物品',
      name: '铜',
      x: a.x + a.w / 2 - itemSize.w / 2,
      y: a.y + a.h / 2 - itemSize.h / 2,
    },
  ]);
  state = documentMod.settleContainerMembership(state, sheetId, {
    elements: [{ type: '物品', name: '铜' }],
  });
  let members = collect(state);
  assert.ok(
    members.elements.some((ref) => ref.type === '物品' && ref.name === '铜'),
    '卡片移入后应成为成员',
  );

  // 卡片“铁”移出 A → 不再是成员
  state = documentMod.moveElements(state, sheetId, [{ type: '物品', name: '铁', x: 3000, y: 3000 }]);
  state = documentMod.settleContainerMembership(state, sheetId, {
    elements: [{ type: '物品', name: '铁' }],
  });
  members = collect(state);
  assert.equal(members.elements.some((ref) => ref.name === '铁'), false, '卡片移出后不应再是成员');

  // 2) 文本框移出 / 移回
  state = documentMod.updateTextBox(state, sheetId, scene.insideTextBoxId, { x: 5000, y: 5000 });
  state = documentMod.settleContainerMembership(state, sheetId, {
    textBoxIds: [scene.insideTextBoxId],
  });
  members = collect(state);
  assert.equal(members.textBoxIds.includes(scene.insideTextBoxId), false, '文本框移出后不应再是成员');
  state = documentMod.updateTextBox(state, sheetId, scene.insideTextBoxId, { x: a.x + 60, y: a.y + 60 });
  state = documentMod.settleContainerMembership(state, sheetId, {
    textBoxIds: [scene.insideTextBoxId],
  });
  members = collect(state);
  assert.ok(members.textBoxIds.includes(scene.insideTextBoxId), '文本框移回后应重新成为成员');

  // 3) 形状移出 / 移回
  state = documentMod.updateShape(state, sheetId, scene.insideShapeId, { x: 5000, y: 5000 });
  state = documentMod.settleContainerMembership(state, sheetId, {
    shapeIds: [scene.insideShapeId],
  });
  members = collect(state);
  assert.equal(members.shapeIds.includes(scene.insideShapeId), false, '形状移出后不应再是成员');
  state = documentMod.updateShape(state, sheetId, scene.insideShapeId, { x: a.x + 100, y: a.y + 140 });
  state = documentMod.settleContainerMembership(state, sheetId, {
    shapeIds: [scene.insideShapeId],
  });
  members = collect(state);
  assert.ok(members.shapeIds.includes(scene.insideShapeId), '形状移回后应重新成为成员');

  // 4) 表格移出 / 移回（上方移回容器中心）
  state = documentMod.moveTable(state, sheetId, scene.insideTableId, 5000, 5000);
  state = documentMod.settleContainerMembership(state, sheetId, {
    tableIds: [scene.insideTableId],
  });
  members = collect(state);
  assert.equal(members.tableIds.includes(scene.insideTableId), false, '表格移出后不应再是成员');
  const table = sheetById(state, sheetId).tables.find((item) => item.id === scene.insideTableId);
  const rect = tableRect(table, typeOf(state, '物品'));
  state = documentMod.moveTable(
    state,
    sheetId,
    scene.insideTableId,
    a.x + a.w / 2 - rect.w / 2,
    a.y + a.h / 2 - rect.h / 2,
  );
  state = documentMod.settleContainerMembership(state, sheetId, {
    tableIds: [scene.insideTableId],
  });
  members = collect(state);
  assert.ok(members.tableIds.includes(scene.insideTableId), '表格移回后应重新成为成员');
});

/* ── 序列化 ───────────────────────────────────────────────── */

check('serialize：editor.sheets 输出 textBoxes / containers / shapes，业务 types 不含装饰对象', () => {
  const scene = buildScene();
  let state = scene.state;
  const marker = '# 注释源码不进业务导出 <em>marker</em>';
  state = documentMod.updateTextBox(state, scene.sheetId, scene.insideTextBoxId, { markdown: marker });
  state = documentMod.updateContainer(state, scene.sheetId, scene.containerAId, { title: '规划容器' });
  state = documentMod.updateShape(state, scene.sheetId, scene.insideShapeId, {
    fill: '#ff8800',
    strokeWidth: 5,
  });
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const sheetOut = payload.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  assert.ok(sheetOut, '导出应包含目标页');
  const sourceSheet = sheetById(state, scene.sheetId);

  assert.ok(Array.isArray(sheetOut.textBoxes));
  assert.ok(Array.isArray(sheetOut.containers));
  assert.ok(Array.isArray(sheetOut.shapes));
  assert.deepEqual(sheetOut.textBoxes, sourceSheet.textBoxes);
  assert.deepEqual(sheetOut.containers, sourceSheet.containers);
  assert.deepEqual(sheetOut.shapes, sourceSheet.shapes);
  assert.equal(
    sheetOut.textBoxes.find((box) => box.id === scene.insideTextBoxId).markdown,
    marker,
  );
  assert.equal(
    sheetOut.containers.find((container) => container.id === scene.containerAId).title,
    '规划容器',
  );
  assert.equal(
    sheetOut.shapes.find((shape) => shape.id === scene.insideShapeId).fill,
    '#ff8800',
  );
  assert.equal(
    sheetOut.shapes.find((shape) => shape.id === scene.insideShapeId).strokeWidth,
    5,
  );

  // 每类对象的字段集合与约定一致（无多余字段）
  assert.deepEqual(Object.keys(sheetOut.textBoxes[0]).sort(), ['h', 'id', 'markdown', 'w', 'x', 'y']);
  assert.deepEqual(Object.keys(sheetOut.containers[0]).sort(), ['h', 'id', 'members', 'title', 'w', 'x', 'y']);
  assert.deepEqual(Object.keys(sheetOut.shapes[0]).sort(), [
    'fill',
    'h',
    'id',
    'shape',
    'stroke',
    'strokeWidth',
    'w',
    'x',
    'y',
  ]);

  // 顶层只有 name / types / editor；业务 types 只有类型名 → 元素字段值，不含任何注释内容或装饰字段
  assert.deepEqual(Object.keys(payload), ['name', 'types', 'editor']);
  assert.deepEqual(Object.keys(payload.types), state.doc.types.map((type) => type.name));
  const businessText = JSON.stringify(payload.types);
  assert.equal(businessText.includes(marker), false);
  assert.equal(businessText.includes('规划容器'), false);
  for (const key of ['textBoxes', 'containers', 'shapes', 'markdown']) {
    assert.equal(Object.keys(payload.types).includes(key), false);
    assert.equal(businessText.includes(`"${key}"`), false);
  }
  for (const type of state.doc.types) {
    const elementsOut = payload.types[type.name];
    for (const values of Object.values(elementsOut)) {
      for (const key of ['textBoxes', 'containers', 'shapes', 'markdown']) {
        assert.equal(Object.prototype.hasOwnProperty.call(values, key), false);
      }
    }
  }
});

check('serialize：装饰对象非空才写出；空数组 / 清空后恢复旧字段形态', () => {
  // 空白工程（旧字段形态）：不写出三个新字段
  const blank = documentMod.createBlankEditorSnapshot();
  const blankPayload = serializeMod.exportProject(blank, serializeMod.buildInitialView(blank.layout));
  const blankSheetOut = blankPayload.editor.sheets[0];
  assert.deepEqual(Object.keys(blankSheetOut), [
    'id',
    'name',
    'hiddenTypes',
    'viewport',
    'visible',
    'positions',
    'tables',
  ]);

  // 先有内容、后全部删除：导出恢复旧字段形态，并且第一页只剩旧的 tables
  const scene = buildScene();
  let state = scene.state;
  for (const id of [scene.containerAId, scene.containerBId, scene.containerCId]) {
    state = documentMod.deleteContainer(state, scene.sheetId, id);
  }
  for (const id of [scene.insideTextBoxId, scene.outsideTextBoxId, scene.bTextBoxId]) {
    state = documentMod.deleteTextBox(state, scene.sheetId, id);
  }
  for (const id of [scene.insideShapeId, scene.outsideShapeId, scene.bShapeId]) {
    state = documentMod.deleteShape(state, scene.sheetId, id);
  }
  const payload = serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout));
  for (const sheetOut of payload.editor.sheets) {
    assert.equal('textBoxes' in sheetOut, false);
    assert.equal('containers' in sheetOut, false);
    assert.equal('shapes' in sheetOut, false);
  }
  const firstOut = payload.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  assert.deepEqual(Object.keys(firstOut), [
    'id',
    'name',
    'hiddenTypes',
    'viewport',
    'visible',
    'positions',
    'tables',
  ]);
  // 源快照里新字段仍是空数组（不会缺字段）
  const firstSheet = sheetById(state, scene.sheetId);
  assert.deepEqual([firstSheet.textBoxes, firstSheet.containers, firstSheet.shapes], [[], [], []]);
});

check('serialize ↔ parse：装饰对象往返一致，旧工程缺省解析为 []', () => {
  const scene = buildScene();
  let state = scene.state;
  const marker = '# 往返 <strong>源码</strong>';
  state = documentMod.updateTextBox(state, scene.sheetId, scene.insideTextBoxId, {
    markdown: marker,
    w: 321.5,
    h: 222,
  });
  state = documentMod.updateContainer(state, scene.sheetId, scene.containerBId, {
    title: '往返容器',
    w: 512,
    h: 333,
  });
  state = documentMod.updateShape(state, scene.sheetId, scene.insideShapeId, {
    fill: '#abc',
    stroke: '#112233',
    strokeWidth: 0,
  });
  const view = serializeMod.buildInitialView(state.layout);
  const text = serializeMod.serializeProject(state, view);
  const parsed = serializeMod.parseProjectText(text);
  const parsedSheet = sheetById(parsed.snapshot, scene.sheetId);
  const sourceSheet = sheetById(state, scene.sheetId);
  assert.deepEqual(parsedSheet.textBoxes, sourceSheet.textBoxes);
  assert.deepEqual(parsedSheet.containers, sourceSheet.containers);
  assert.deepEqual(parsedSheet.shapes, sourceSheet.shapes);

  // 再导出与首次导出一致（字段 / 顺序稳定）
  assert.deepEqual(JSON.parse(text), serializeMod.exportProject(parsed.snapshot, parsed.view));
  assert.equal(
    JSON.stringify(JSON.parse(text)),
    JSON.stringify(serializeMod.exportProject(parsed.snapshot, parsed.view)),
    '序列化字节应稳定',
  );

  // 旧工程：删掉三个装饰字段后解析 → 数组补齐为 []，不崩溃
  const legacyRaw = JSON.parse(text);
  for (const sheetOut of legacyRaw.editor.sheets) {
    delete sheetOut.textBoxes;
    delete sheetOut.containers;
    delete sheetOut.shapes;
  }
  const legacy = serializeMod.parseProjectText(JSON.stringify(legacyRaw));
  for (const sheet of legacy.snapshot.layout.sheets) {
    assert.deepEqual(sheet.textBoxes, []);
    assert.deepEqual(sheet.containers, []);
    assert.deepEqual(sheet.shapes, []);
  }
  // 旧工程再导出：空新字段不写，字段形态与旧版一致
  const legacyPayload = serializeMod.exportProject(legacy.snapshot, legacy.view);
  for (const sheetOut of legacyPayload.editor.sheets) {
    assert.equal('textBoxes' in sheetOut, false);
    assert.equal('containers' in sheetOut, false);
    assert.equal('shapes' in sheetOut, false);
  }

  // 空白工程（旧形态）解析后同样得到空数组
  const blank = documentMod.createBlankEditorSnapshot();
  const blankParsed = serializeMod.parseProjectText(
    serializeMod.serializeProject(blank, serializeMod.buildInitialView(blank.layout)),
  );
  for (const sheet of blankParsed.snapshot.layout.sheets) {
    assert.deepEqual(sheet.textBoxes, []);
    assert.deepEqual(sheet.containers, []);
    assert.deepEqual(sheet.shapes, []);
  }
});

check('parse：textBoxes / containers / shapes 中的脏数据被宽容清洗并补齐', () => {
  const scene = buildScene();
  const state = scene.state;
  const view = serializeMod.buildInitialView(state.layout);
  const raw = JSON.parse(serializeMod.serializeProject(state, view));
  const target = raw.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  const other = raw.editor.sheets.find((sheet) => sheet.id !== scene.sheetId);
  const sourceSheet = sheetById(state, scene.sheetId);
  const sourceCounts = {
    textBoxes: sourceSheet.textBoxes.length,
    containers: sourceSheet.containers.length,
    shapes: sourceSheet.shapes.length,
  };

  // 第二页：非数组 / 缺失字段
  other.textBoxes = 'oops';
  other.shapes = { bad: true };
  delete other.containers;

  // 第一页：向合法数组追加脏项（含 null、非对象、重复 id、非法 w/h、非法颜色等）
  target.textBoxes.push(
    null,
    'bad',
    { id: 'dup-tb', x: 'nope', y: Number.NaN, w: 1, h: 99999, markdown: 7 },
    { id: 'dup-tb', w: 240, h: 160 },
  );
  target.containers.push(
    42,
    { id: 'dup-ct', title: '  A\nB  ', x: 5, y: 6, w: 1, h: 1 },
    { id: 'dup-ct', title: 9 },
  );
  target.shapes.push(
    false,
    {
      id: 'dup-sh',
      shape: 'blob',
      x: 1,
      y: 2,
      w: -3,
      h: 99999,
      fill: 'not-color',
      stroke: '#1',
      strokeWidth: 100,
    },
    { id: 'dup-sh', shape: 'star', fill: '#abc', stroke: '#112233', strokeWidth: 0 },
  );

  const parsed = serializeMod.parseProject(raw);
  const first = sheetById(parsed.snapshot, scene.sheetId);
  const second = sheetById(parsed.snapshot, other.id);
  assert.deepEqual(second.textBoxes, []);
  assert.deepEqual(second.containers, []);
  assert.deepEqual(second.shapes, []);

  // 文本框：原有合法项 + 2 个可清洗项（null / 'bad' 被跳过）
  assert.equal(first.textBoxes.length, sourceCounts.textBoxes + 2);
  assert.equal(first.textBoxes.filter((box) => box.id === 'dup-tb').length, 1, '重复 id 保留首个');
  const dupBox = first.textBoxes.find((box) => box.id === 'dup-tb');
  assert.deepEqual(
    { x: dupBox.x, y: dupBox.y, w: dupBox.w, h: dupBox.h, markdown: dupBox.markdown },
    { x: 0, y: 0, w: TEXT_BOX_LIMITS.w.min, h: TEXT_BOX_LIMITS.h.max, markdown: '' },
  );
  const secondDupBox = first.textBoxes[first.textBoxes.indexOf(dupBox) + 1];
  assert.notEqual(secondDupBox.id, 'dup-tb', '重复 id 应重新生成');
  assert.ok(secondDupBox.id.length > 0);
  assert.deepEqual(
    { x: secondDupBox.x, y: secondDupBox.y, w: secondDupBox.w, h: secondDupBox.h },
    { x: 0, y: 0, w: 240, h: 160 },
  );
  assert.equal(new Set(first.textBoxes.map((box) => box.id)).size, first.textBoxes.length);

  // 容器：原有合法项 + 2 个可清洗项
  assert.equal(first.containers.length, sourceCounts.containers + 2);
  const dupContainer = first.containers.find((container) => container.id === 'dup-ct');
  assert.equal(dupContainer.title, 'A B');
  assert.deepEqual(
    { x: dupContainer.x, y: dupContainer.y, w: dupContainer.w, h: dupContainer.h },
    { x: 5, y: 6, w: CONTAINER_LIMITS.w.min, h: CONTAINER_LIMITS.h.min },
  );
  const secondDupContainer = first.containers[first.containers.indexOf(dupContainer) + 1];
  assert.notEqual(secondDupContainer.id, 'dup-ct');
  assert.equal(secondDupContainer.title, '');
  assert.deepEqual(
    { x: secondDupContainer.x, y: secondDupContainer.y, w: secondDupContainer.w, h: secondDupContainer.h },
    { x: 0, y: 0, w: CONTAINER_SIZE.w, h: CONTAINER_SIZE.h },
  );
  assert.equal(new Set(first.containers.map((container) => container.id)).size, first.containers.length);

  // 形状：原有合法项 + 2 个可清洗项
  assert.equal(first.shapes.length, sourceCounts.shapes + 2);
  const dupShape = first.shapes.find((shape) => shape.id === 'dup-sh');
  assert.equal(dupShape.shape, 'rectangle', '未知形状种类回退 rectangle');
  assert.deepEqual(
    { x: dupShape.x, y: dupShape.y, w: dupShape.w, h: dupShape.h },
    { x: 1, y: 2, w: SHAPE_LIMITS.w.min, h: SHAPE_LIMITS.h.max },
  );
  assert.equal(dupShape.fill, DEFAULT_SHAPE_FILL);
  assert.equal(dupShape.stroke, DEFAULT_SHAPE_STROKE);
  assert.equal(dupShape.strokeWidth, SHAPE_STROKE_WIDTH_LIMITS.max);
  const secondDupShape = first.shapes[first.shapes.indexOf(dupShape) + 1];
  assert.notEqual(secondDupShape.id, 'dup-sh');
  assert.equal(secondDupShape.shape, 'star');
  assert.equal(secondDupShape.fill, '#abc');
  assert.equal(secondDupShape.stroke, '#112233');
  assert.equal(secondDupShape.strokeWidth, 0);
  assert.deepEqual(
    { x: secondDupShape.x, y: secondDupShape.y, w: secondDupShape.w, h: secondDupShape.h },
    { x: 0, y: 0, w: SHAPE_SIZE.w, h: SHAPE_SIZE.h },
  );
  assert.equal(new Set(first.shapes.map((shape) => shape.id)).size, first.shapes.length);
});

/* ── reconcileEditor ─────────────────────────────────────── */

check('reconcileEditor：缺省 / 非数组补齐为 []，脏文本框 / 容器 / 形状清洗且稳定', () => {
  const base = documentMod.createBlankEditorSnapshot();

  // 旧 sheet 完全没有三个新字段 → 补齐为 []
  const oldSheet = { id: 'old-sheet', name: '旧页', hiddenTypes: [], visible: {}, positions: {}, tables: [] };
  const oldState = { doc: base.doc, layout: { ...base.layout, sheets: [oldSheet] } };
  const oldClean = documentMod.reconcileEditor(oldState).layout.sheets[0];
  assert.deepEqual(oldClean.textBoxes, []);
  assert.deepEqual(oldClean.containers, []);
  assert.deepEqual(oldClean.shapes, []);

  const dirtySheet = {
    ...base.layout.sheets[0],
    textBoxes: [
      null,
      'bad',
      42,
      { id: 'dup-tb', x: 1, y: 2, w: 1, h: 999999, markdown: 123 },
      { id: 'dup-tb', x: '坏', y: Number.NaN, w: Number.NaN, h: -50 },
      { x: 5, y: 6, w: 300, h: 200, markdown: '' },
    ],
    containers: [
      'oops',
      { id: 'dup-ct', title: '  A\nB\tC\u0000D  ', x: 0, y: 0, w: 1, h: 99999 },
      { id: 'dup-ct', title: 5, x: 'bad', y: Number.NaN, w: Number.NaN, h: 10 },
      { title: '无 id', x: 10, y: 20, w: 500, h: 300 },
    ],
    shapes: [
      7,
      { id: 'dup-sh', shape: 'blob', x: 1, y: 2, w: -5, h: 99999, fill: 'red', stroke: '#12', strokeWidth: 999 },
      { id: 'dup-sh', shape: 'ellipse', x: 3, y: 4, w: 10, h: 10, fill: '#ABC', stroke: '#11223344 ', strokeWidth: -2 },
      { id: 'sh-ok', shape: 'star', x: 7, y: 8, w: 50, h: 60, fill: '#aabbcc', stroke: '#AABBC', strokeWidth: 3 },
    ],
  };
  const dirtyState = { doc: base.doc, layout: { ...base.layout, sheets: [dirtySheet] } };
  const cleanState = documentMod.reconcileEditor(dirtyState);
  const clean = cleanState.layout.sheets[0];

  // 文本框：非法项跳过（null / 'bad' / 42），合法与可修复项保留
  assert.equal(clean.textBoxes.length, 3);
  const box0 = clean.textBoxes[0];
  assert.equal(box0.id, 'dup-tb');
  assert.deepEqual(
    { x: box0.x, y: box0.y, w: box0.w, h: box0.h, markdown: box0.markdown },
    { x: 1, y: 2, w: TEXT_BOX_LIMITS.w.min, h: TEXT_BOX_LIMITS.h.max, markdown: '' },
  );
  const box1 = clean.textBoxes[1];
  assert.notEqual(box1.id, 'dup-tb', '重复 id 应重新生成');
  assert.ok(box1.id.length > 0);
  assert.deepEqual(
    { x: box1.x, y: box1.y, w: box1.w, h: box1.h, markdown: box1.markdown },
    { x: 0, y: 0, w: TEXT_BOX_SIZE.w, h: TEXT_BOX_LIMITS.h.min, markdown: '' },
  );
  const box2 = clean.textBoxes[2];
  assert.ok(box2.id.length > 0 && box2.id !== 'dup-tb' && box2.id !== box1.id, '缺失 id 应生成新 id');
  assert.deepEqual(
    { x: box2.x, y: box2.y, w: box2.w, h: box2.h, markdown: box2.markdown },
    { x: 5, y: 6, w: 300, h: 200, markdown: '' },
  );
  assert.equal(new Set(clean.textBoxes.map((item) => item.id)).size, 3, '文本框 id 应唯一');

  // 容器：'oops' 跳过；标题规整；重复 id 重新生成；缺失 id 生成
  assert.equal(clean.containers.length, 3);
  const c0 = clean.containers[0];
  assert.equal(c0.id, 'dup-ct');
  assert.equal(c0.title, 'A B C D');
  assert.deepEqual(
    { x: c0.x, y: c0.y, w: c0.w, h: c0.h },
    { x: 0, y: 0, w: CONTAINER_LIMITS.w.min, h: CONTAINER_LIMITS.h.max },
  );
  const c1 = clean.containers[1];
  assert.notEqual(c1.id, 'dup-ct', '重复 id 应重新生成');
  assert.ok(c1.id.length > 0);
  assert.equal(c1.title, '', '非字符串 title 按空串处理');
  assert.deepEqual(
    { x: c1.x, y: c1.y, w: c1.w, h: c1.h },
    { x: 0, y: 0, w: CONTAINER_SIZE.w, h: CONTAINER_LIMITS.h.min },
  );
  const c2 = clean.containers[2];
  assert.ok(c2.id.length > 0 && c2.id !== 'dup-ct', '缺失 id 应生成新 id');
  assert.deepEqual(
    { title: c2.title, x: c2.x, y: c2.y, w: c2.w, h: c2.h },
    { title: '无 id', x: 10, y: 20, w: 500, h: 300 },
  );
  assert.equal(new Set(clean.containers.map((item) => item.id)).size, 3, '容器 id 应唯一');

  // 形状：7 跳过；非法 shape → rectangle；非法颜色回退默认；-5 → 最小；99999 → 最大
  assert.equal(clean.shapes.length, 3);
  const s0 = clean.shapes[0];
  assert.equal(s0.id, 'dup-sh');
  assert.equal(s0.shape, 'rectangle');
  assert.deepEqual(
    { x: s0.x, y: s0.y, w: s0.w, h: s0.h },
    { x: 1, y: 2, w: SHAPE_LIMITS.w.min, h: SHAPE_LIMITS.h.max },
  );
  assert.equal(s0.fill, DEFAULT_SHAPE_FILL);
  assert.equal(s0.stroke, DEFAULT_SHAPE_STROKE);
  assert.equal(s0.strokeWidth, SHAPE_STROKE_WIDTH_LIMITS.max);
  const s1 = clean.shapes[1];
  assert.notEqual(s1.id, 'dup-sh', '重复 id 应重新生成');
  assert.ok(s1.id.length > 0);
  assert.equal(s1.shape, 'ellipse');
  assert.deepEqual(
    { x: s1.x, y: s1.y, w: s1.w, h: s1.h },
    { x: 3, y: 4, w: SHAPE_LIMITS.w.min, h: SHAPE_LIMITS.h.min },
  );
  assert.equal(s1.fill, '#ABC');
  assert.equal(s1.stroke, '#11223344', '合法颜色仅去除首尾空白');
  assert.equal(s1.strokeWidth, 0, '负边框粗细应 clamp 到 0');
  const s2 = clean.shapes[2];
  assert.equal(s2.id, 'sh-ok');
  assert.equal(s2.shape, 'star');
  assert.deepEqual(
    { x: s2.x, y: s2.y, w: s2.w, h: s2.h },
    { x: 7, y: 8, w: 50, h: 60 },
  );
  assert.equal(s2.fill, '#aabbcc');
  assert.equal(s2.stroke, DEFAULT_SHAPE_STROKE, '非法 5 位 hex 边框色回退默认');
  assert.equal(s2.strokeWidth, 3);
  assert.equal(new Set(clean.shapes.map((item) => item.id)).size, 3, '形状 id 应唯一');

  // 再清洗结果保持稳定
  const again = documentMod.reconcileEditor(cleanState).layout.sheets[0];
  assert.deepEqual(again.textBoxes, clean.textBoxes);
  assert.deepEqual(again.containers, clean.containers);
  assert.deepEqual(again.shapes, clean.shapes);

  // 非数组（字符串 / 对象 / null / 数字）统一回落到 []
  for (const bad of ['x', { a: 1 }, null, 3]) {
    const dirtyArrays = {
      ...base.layout.sheets[0],
      textBoxes: bad,
      containers: bad,
      shapes: bad,
    };
    const cleaned = documentMod.reconcileEditor({
      doc: base.doc,
      layout: { ...base.layout, sheets: [dirtyArrays] },
    }).layout.sheets[0];
    assert.deepEqual(cleaned.textBoxes, []);
    assert.deepEqual(cleaned.containers, []);
    assert.deepEqual(cleaned.shapes, []);
  }
});

check('其它标签页操作保留装饰数组：addSheet / moveTable / reorderSheets', () => {
  const scene = buildScene();
  let state = scene.state;
  const source = sheetById(state, scene.sheetId);
  const expected = {
    textBoxes: source.textBoxes,
    containers: source.containers,
    shapes: source.shapes,
  };
  state = documentMod.moveTable(state, scene.sheetId, scene.insideTableId, 50, 60);
  const added = documentMod.addSheet(state);
  state = added.state;
  const reordered = documentMod.reorderSheets(state, [
    scene.secondSheetId,
    scene.sheetId,
    added.sheetId,
  ]);
  const sheets = reordered.layout.sheets;
  const kept = sheets.find((sheet) => sheet.id === scene.sheetId);
  assert.deepEqual(kept.textBoxes, expected.textBoxes);
  assert.deepEqual(kept.containers, expected.containers);
  assert.deepEqual(kept.shapes, expected.shapes);
  const fresh = sheets.find((sheet) => sheet.id === added.sheetId);
  assert.deepEqual(fresh.textBoxes, []);
  assert.deepEqual(fresh.containers, []);
  assert.deepEqual(fresh.shapes, []);
  assert.equal(sheets[0].id, scene.secondSheetId);
});

/* ── 形状自定义 SVG 源码 ──────────────────────────────────── */

/** 构造一个与给定形状相同的预设形状对象（用于 normalizeShapes 直接测试）。 */
function baseShape(id) {
  return {
    id,
    shape: 'rectangle',
    x: 0,
    y: 0,
    w: 50,
    h: 60,
    fill: '#aabbcc',
    stroke: '#112233',
    strokeWidth: 2,
  };
}

check("updateShape：写入 svg 读回根样式；改 fill/stroke/strokeWidth 只重写根；清空保留空串 ''", () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const created = documentMod.createShape(state, sheetId, 'ellipse', 10, 20);
  state = created.state;
  const id = created.shapeId;
  assert.equal('svg' in shapeOf(state, sheetId, id), false, 'createShape 不应写 svg（预设渲染路径）');

  const custom =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="#123456" stroke="#abcdef" stroke-width="6">\n' +
    '  <circle cx="50" cy="50" r="40" />\n' +
    '</svg>';
  const base = state;
  state = documentMod.updateShape(state, sheetId, id, { svg: custom });
  let shape = shapeOf(state, sheetId, id);
  assert.equal(shape.svg, custom, '合法 svg 源码应原样保存');
  assert.equal(shape.fill, '#123456', '根 fill 应读回到字段');
  assert.equal(shape.stroke, '#abcdef', '根 stroke 应读回到字段');
  assert.equal(shape.strokeWidth, 6, '根 stroke-width 应读回到字段');
  assert.equal(shape.id, id);
  assert.equal(shape.shape, 'ellipse', '形状种类不变');
  assert.equal('svg' in shapeOf(base, sheetId, id), false, '不得修改传入快照');

  // 只改 fill：源码只变根 fill，内部几何逐字不变
  state = documentMod.updateShape(state, sheetId, id, { fill: '#ff8800' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#ff8800');
  assert.equal(shape.stroke, '#abcdef');
  assert.equal(shape.strokeWidth, 6);
  assert.ok(shape.svg.includes('fill="#ff8800" stroke="#abcdef" stroke-width="6">'));
  assert.ok(shape.svg.includes('\n  <circle cx="50" cy="50" r="40" />\n</svg>'), '内部几何文本必须保持原样');
  assert.equal(shape.x, 10, '改样式不影响坐标');
  assert.equal(shape.y, 20);
  assert.equal(shapeOf(base, sheetId, id).fill, DEFAULT_SHAPE_FILL);

  // 只改 stroke：根 stroke 同步
  state = documentMod.updateShape(state, sheetId, id, { stroke: '#00ff00' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.stroke, '#00ff00');
  assert.ok(shape.svg.includes('fill="#ff8800" stroke="#00ff00" stroke-width="6">'));

  // strokeWidth 0：根 stroke="none" + stroke-width="0"，字段 stroke 保留原色
  state = documentMod.updateShape(state, sheetId, id, { strokeWidth: 0 });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.strokeWidth, 0);
  assert.equal(shape.stroke, '#00ff00', '零粗细时字段仍保存颜色');
  assert.ok(shape.svg.includes('fill="#ff8800" stroke="none" stroke-width="0">'));
  assert.equal(readShapeSvgStyle(shape.svg).stroke, undefined, '根 stroke=none 不读回颜色');
  assert.equal(readShapeSvgStyle(shape.svg).strokeWidth, 0);

  // 零粗细时改 stroke：字段更新，源码根保持 stroke="none"
  state = documentMod.updateShape(state, sheetId, id, { stroke: '#aa00aa' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.stroke, '#aa00aa');
  assert.ok(shape.svg.includes('fill="#ff8800" stroke="none" stroke-width="0">'));

  // 恢复粗细：数据层把最终字段一起传给 restyle，根 stroke 用字段颜色还原
  state = documentMod.updateShape(state, sheetId, id, { strokeWidth: 4 });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.strokeWidth, 4);
  assert.ok(shape.svg.includes('fill="#ff8800" stroke="#aa00aa" stroke-width="4">'));
  assert.ok(shape.svg.includes('\n  <circle cx="50" cy="50" r="40" />\n</svg>'));

  // 越界粗细 clamp 并写入根
  state = documentMod.updateShape(state, sheetId, id, { strokeWidth: 999 });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.strokeWidth, SHAPE_STROKE_WIDTH_LIMITS.max);
  assert.ok(shape.svg.includes('stroke-width="40">'));

  // 坐标 / 尺寸变化不影响 svg 文本
  const svgBeforeMove = shape.svg;
  state = documentMod.updateShape(state, sheetId, id, { x: 300, y: 400, w: 200, h: 150 });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.svg, svgBeforeMove, '仅移动 / 缩放不应改写 svg');
  assert.equal(shape.x, 300);
  assert.equal(shape.w, 200);

  // 清空 svg（空白串）：保存为 ''（用户清空态），不删除字段、不回退 undefined，其余字段保留
  const withSvg = shape;
  state = documentMod.updateShape(state, sheetId, id, { svg: '   \n  ' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.svg, '', "trim 为空的 svg 应保存为空串（保留用户清空态，而不是 undefined）");
  assert.equal('svg' in shape, true, 'svg 字段必须保留（即使值为空串）');
  assert.notEqual(shape, withSvg, '清空应产生新形状对象');
  assert.equal(withSvg.svg.includes('#ff8800'), true, '旧快照里的 svg 不应被修改');
  assert.equal(shape.fill, withSvg.fill);
  assert.equal(shape.stroke, withSvg.stroke);
  assert.equal(shape.strokeWidth, withSvg.strokeWidth);
  assert.equal(shape.x, withSvg.x);
  assert.equal(shape.y, withSvg.y);
  assert.equal(shape.w, withSvg.w);
  assert.equal(shape.h, withSvg.h);

  // 清空后重复清空（'' 或空白串）：无变化返回原快照引用
  const cleared = state;
  assert.equal(documentMod.updateShape(state, sheetId, id, { svg: '' }), cleared, '已是空串时再清空应无变化');
  assert.equal(documentMod.updateShape(state, sheetId, id, { svg: '  ' }), cleared, "已是空串时传空白串仍保存为 ''，无变化");
  assert.equal(documentMod.updateShape(state, sheetId, id, { fill: shape.fill }), cleared, '相同 fill 应无变化');

  // svg === '' 时改样式字段：字段照常更新，svg 仍保持 ''（画布由 UI 回退预设按字段渲染）
  state = documentMod.updateShape(state, sheetId, id, { fill: '#224466' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#224466', '空串 svg 时 fill 仍应更新');
  assert.equal(shape.svg, '', '空串 svg 时改 fill 后 svg 仍为空串（不被 restyle 改写 / 不删除）');
  assert.equal('svg' in shape, true);
  assert.equal(shape.stroke, withSvg.stroke);
  assert.equal(shape.strokeWidth, withSvg.strokeWidth);
  state = documentMod.updateShape(state, sheetId, id, { stroke: '#335577', strokeWidth: 5 });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.stroke, '#335577');
  assert.equal(shape.strokeWidth, 5);
  assert.equal(shape.svg, '', '空串 svg 时改 stroke / strokeWidth 后 svg 仍为空串');
  const emptyStill = state;
  assert.equal(documentMod.updateShape(state, sheetId, id, { fill: '#224466', stroke: '#335577', strokeWidth: 5 }), emptyStill, '空串 svg 时相同样式 patch 应无变化');

  // 从空串重新写入 svg：根样式读回；同时给的显式样式优先并回写根；根缺失的字段保留原值
  state = documentMod.updateShape(state, sheetId, id, {
    svg: '<svg fill="#010203" stroke="#040506" stroke-width="2"><rect /></svg>',
    strokeWidth: 7,
  });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#010203', '新 svg 根 fill 读回');
  assert.equal(shape.stroke, '#040506', '新 svg 根 stroke 读回');
  assert.equal(shape.strokeWidth, 7, '显式 strokeWidth 优先于根');
  assert.equal(shape.svg, '<svg fill="#010203" stroke="#040506" stroke-width="7"><rect /></svg>', '显式样式应回写根，内部不动');
  state = documentMod.updateShape(state, sheetId, id, { svg: '<svg fill="#070809"><rect width="10" height="10" /></svg>' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#070809');
  assert.equal(shape.stroke, '#040506', '根缺少 stroke 时保留原字段');
  assert.equal(shape.strokeWidth, 7, '根缺少 stroke-width 时保留原字段');
});

check('updateShape：patch.svg 与显式样式同时给出时显式值优先并回写根；非法 / 超长 / 非字符串安全', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const created = documentMod.createShape(state, sheetId, 'rectangle', 0, 0);
  state = created.state;
  const id = created.shapeId;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;

  // 新 svg 带根样式，同时显式给 fill / strokeWidth：显式值优先，其余从根读回
  const incoming =
    '<svg viewBox="0 0 50 50" fill="#101010" stroke="#202020" stroke-width="9">' +
    '<g><rect x="5" y="5" width="40" height="40" /></g></svg>';
  state = documentMod.updateShape(state, sheetId, id, { svg: incoming, fill: '#333333', strokeWidth: 3 });
  let shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#333333', '显式 fill 优先于 svg 根 fill');
  assert.equal(shape.stroke, '#202020', '未显式给的 stroke 从 svg 根读回');
  assert.equal(shape.strokeWidth, 3, '显式 strokeWidth 优先于 svg 根');
  assert.ok(shape.svg.includes('fill="#333333" stroke="#202020" stroke-width="3">'), '根属性应与字段一致');
  assert.ok(shape.svg.includes('<g><rect x="5" y="5" width="40" height="40" /></g>'), '内部结构不动');

  // 显式 stroke 覆盖
  state = documentMod.updateShape(state, sheetId, id, { stroke: '#444444' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.stroke, '#444444');
  assert.ok(shape.svg.includes('fill="#333333" stroke="#444444" stroke-width="3">'));

  // 新 svg 根缺 fill / stroke / stroke-width：字段保留原值；只给 svg 时源码原样保存（不补写根）
  const bareSvg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>';
  state = documentMod.updateShape(state, sheetId, id, { svg: bareSvg });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.svg, bareSvg, '只给 svg 时源码原样保存');
  assert.equal(shape.fill, '#333333');
  assert.equal(shape.stroke, '#444444');
  assert.equal(shape.strokeWidth, 3);

  // 新 svg 根含非法颜色 / 非法粗细：只覆盖存在的合法字段
  const dirtyRoot = '<svg fill="red" stroke="#abc" stroke-width="bad"><rect width="1" height="1" /></svg>';
  state = documentMod.updateShape(state, sheetId, id, { svg: dirtyRoot });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#333333', '非法根 fill 不覆盖字段');
  assert.equal(shape.stroke, '#abc', '合法根 stroke 覆盖');
  assert.equal(shape.strokeWidth, 3, '非法根粗细不覆盖');
  assert.equal(shape.svg, dirtyRoot, '只给 svg 时源码原样保存（不 sanitize / 不重写）');

  // 显式非法 fill 仍按既有约定回退默认色，并同步到根
  state = documentMod.updateShape(state, sheetId, id, { fill: 'red' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, DEFAULT_SHAPE_FILL);
  assert.ok(shape.svg.includes(`fill="${DEFAULT_SHAPE_FILL}" stroke="#abc" stroke-width="3">`));

  // 根 stroke-width 越界读回时 clamp
  state = documentMod.updateShape(state, sheetId, id, {
    svg: '<svg fill="#111111" stroke-width="999"><rect width="1" height="1" /></svg>',
  });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.fill, '#111111');
  assert.equal(shape.strokeWidth, SHAPE_STROKE_WIDTH_LIMITS.max);
  assert.equal(shape.stroke, '#abc', '根缺 stroke 时保留原值');

  // 新 svg 根 stroke="none" + stroke-width="0"：stroke 字段保留，粗细读回 0
  const withNone = '<svg fill="#111111" stroke="none" stroke-width="0"><rect width="1" height="1" /></svg>';
  const strokeBefore = shape.stroke;
  state = documentMod.updateShape(state, sheetId, id, { svg: withNone });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.strokeWidth, 0);
  assert.equal(shape.stroke, strokeBefore, 'stroke="none" 不覆盖颜色字段');
  assert.equal(shape.fill, '#111111');
  assert.equal(shape.svg, withNone);

  // 非字符串 svg：忽略（状态引用不变）
  for (const bad of [123, null, true, {}, [], undefined]) {
    const snapshot = state;
    state = documentMod.updateShape(state, sheetId, id, { svg: bad });
    assert.equal(state, snapshot, `非字符串 svg=${String(bad)} 应被忽略`);
  }

  // 超长 svg：忽略 svg 部分保留原 svg；同一 patch 的其它合法字段照常生效
  const longSvg = '<svg>' + 'x'.repeat(SHAPE_SVG_MAX_LENGTH) + '</svg>';
  assert.ok(longSvg.length > SHAPE_SVG_MAX_LENGTH);
  const beforeLong = state;
  const svgKept = shapeOf(state, sheetId, id).svg;
  state = documentMod.updateShape(state, sheetId, id, { svg: longSvg });
  assert.equal(state, beforeLong, '只给超长 svg 时应原样返回同一快照');
  state = documentMod.updateShape(state, sheetId, id, { svg: longSvg, x: 77, title: 'ignored' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.x, 77, '同一 patch 的其它合法字段照常生效');
  assert.equal(shape.svg, svgKept, '超长 svg 被忽略，保留原 svg');
  assert.equal('title' in shape, false, '未知字段被忽略');

  // 相同 svg 重复写入 + 无其它变化：原快照引用
  const stable = state;
  assert.equal(documentMod.updateShape(state, sheetId, id, { svg: svgKept }), stable);
  // 相同 svg 但显式样式与当前根不一致时会被回写（源码根补齐）
  state = documentMod.updateShape(state, sheetId, id, { svg: svgKept, fill: '#556677' });
  shape = shapeOf(state, sheetId, id);
  assert.equal(shape.svg, svgKept.replace('fill="#111111"', 'fill="#556677"'), '只替换根 fill');
  assert.ok(shape.svg.includes('stroke="none" stroke-width="0">'), '零粗细时根 stroke 仍为 none');

  // 无变化：与当前完全一致的显式 fill / strokeWidth
  const settled = state;
  assert.equal(documentMod.updateShape(state, sheetId, id, { fill: '#556677', strokeWidth: 0 }), settled);

  // 未知 id 原样返回；未知页抛 LoomError；其它页不受影响
  assert.equal(documentMod.updateShape(state, sheetId, '不存在的形状', { svg: '<svg/>' }), state);
  expectThrows(() => documentMod.updateShape(state, '不存在页', id, { svg: '<svg/>' }), '标签页不存在');
  assert.equal(sheetById(state, secondId).shapes.length, 0);
});

/* ── 容器收起（collapsed） ────────────────────────────────── */

check('updateContainer：collapsed 仅接受 boolean，折叠不改变数据矩形，非 boolean 忽略，无变化原引用', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const created = documentMod.createContainer(state, sheetId, 50, 60);
  state = created.state;
  const id = created.containerId;
  const expectedRect = { x: 50, y: 60, w: CONTAINER_SIZE.w, h: CONTAINER_SIZE.h };
  assert.equal('collapsed' in containerOf(state, sheetId, id), false, 'createContainer 默认不带 collapsed');

  // 收起：写入 collapsed: true，坐标 / 尺寸 / 标题 / id 不变
  const expanded = state;
  state = documentMod.updateContainer(state, sheetId, id, { collapsed: true });
  let container = containerOf(state, sheetId, id);
  assert.equal(container.collapsed, true);
  assert.equal(container.id, id);
  assert.equal(container.title, '');
  assert.deepEqual(
    { x: container.x, y: container.y, w: container.w, h: container.h },
    expectedRect,
    '折叠只是视图状态，不改变数据矩形',
  );
  assert.equal('collapsed' in containerOf(expanded, sheetId, id), false, '不得修改传入快照');
  assert.equal(containerOf(expanded, sheetId, id).x, 50);
  const collapsed = state;
  assert.equal(
    documentMod.updateContainer(state, sheetId, id, { collapsed: true }),
    collapsed,
    '已收起时再次收起应原样返回同一快照',
  );

  // 展开：不写 collapsed 字段（视同 false）；矩形不变
  state = documentMod.updateContainer(state, sheetId, id, { collapsed: false });
  container = containerOf(state, sheetId, id);
  assert.equal(container.collapsed, undefined);
  assert.equal('collapsed' in container, false, 'false 不写入字段（保持旧数据形态）');
  assert.deepEqual({ x: container.x, y: container.y, w: container.w, h: container.h }, expectedRect);
  const reopened = state;
  assert.equal(
    documentMod.updateContainer(state, sheetId, id, { collapsed: false }),
    reopened,
    '展开状态重复展开应原样返回同一快照',
  );

  // 非 boolean 一律忽略
  for (const bad of ['yes', 'true', 1, 0, null, {}, []]) {
    const snapshot = state;
    state = documentMod.updateContainer(state, sheetId, id, { collapsed: bad });
    assert.equal(state, snapshot, `collapsed=${String(bad)} 非 boolean 应忽略`);
  }

  // 与其它字段同时更新：两者都生效
  state = documentMod.updateContainer(state, sheetId, id, { collapsed: true, title: '  收纳区  ', w: 600 });
  container = containerOf(state, sheetId, id);
  assert.equal(container.collapsed, true);
  assert.equal(container.title, '收纳区');
  assert.equal(container.w, 600);
  assert.equal(container.h, CONTAINER_SIZE.h);
  assert.equal(container.x, 50);

  // 展开后只改 title（不带 collapsed）保持展开
  state = documentMod.updateContainer(state, sheetId, id, { collapsed: false });
  state = documentMod.updateContainer(state, sheetId, id, { title: '改名' });
  container = containerOf(state, sheetId, id);
  assert.equal('collapsed' in container, false);
  assert.equal(container.title, '改名');

  // 收起后再只改 title 保持收起
  state = documentMod.updateContainer(state, sheetId, id, { collapsed: true });
  state = documentMod.updateContainer(state, sheetId, id, { title: '再次改名' });
  container = containerOf(state, sheetId, id);
  assert.equal(container.collapsed, true);
  assert.equal(container.title, '再次改名');

  // 未知 id 原样返回；未知页抛中文业务错误
  assert.equal(documentMod.updateContainer(state, sheetId, '不存在的容器', { collapsed: true }), state);
  expectThrows(
    () => documentMod.updateContainer(state, '不存在页', id, { collapsed: true }),
    '标签页不存在',
  );
});

check('containerMembers：容器收起后成员几何判定不变（数据矩形保持展开尺寸）', () => {
  const scene = buildScene();
  let state = scene.state;
  const sheetId = scene.sheetId;
  const beforeContainer = containerOf(state, sheetId, scene.containerAId);
  const membersBefore = geometryMod.containerMembers(state.doc, sheetById(state, sheetId), scene.containerAId);
  assert.ok(membersBefore.shapeIds.includes(scene.insideShapeId));

  state = documentMod.updateContainer(state, sheetId, scene.containerAId, { collapsed: true });
  const container = containerOf(state, sheetId, scene.containerAId);
  assert.equal(container.collapsed, true);
  assert.deepEqual(
    { x: container.x, y: container.y, w: container.w, h: container.h },
    { x: beforeContainer.x, y: beforeContainer.y, w: beforeContainer.w, h: beforeContainer.h },
  );
  const membersAfter = geometryMod.containerMembers(state.doc, sheetById(state, sheetId), scene.containerAId);
  assert.deepEqual(membersAfter, membersBefore, '收起容器不应改变任何成员');
  // 其它容器保持未设置 collapsed
  assert.equal('collapsed' in containerOf(state, sheetId, scene.containerBId), false);
  assert.equal('collapsed' in containerOf(state, sheetId, scene.containerCId), false);
});

/* ── 序列化 / 解析：svg 与 collapsed ──────────────────────── */

check('serialize ↔ parse：svg 与 collapsed 往返保留，旧形态 / 展开 / 无 svg 不写出字段', () => {
  const scene = buildScene();
  let state = scene.state;
  const customSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="#102030" stroke="#405060" stroke-width="3"><path d="M2 50 L50 2 L50 98 Z" /></svg>';
  state = documentMod.updateShape(state, scene.sheetId, scene.insideShapeId, { svg: customSvg });
  state = documentMod.updateContainer(state, scene.sheetId, scene.containerAId, { collapsed: true });
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const sheetOut = payload.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  const sourceSheet = sheetById(state, scene.sheetId);
  const shapeOut = sheetOut.shapes.find((shape) => shape.id === scene.insideShapeId);
  const containerAOut = sheetOut.containers.find((container) => container.id === scene.containerAId);

  // 自定义 svg 写出；字段也同步为根样式
  assert.equal(shapeOut.svg, customSvg);
  assert.equal(shapeOut.fill, '#102030');
  assert.equal(shapeOut.stroke, '#405060');
  assert.equal(shapeOut.strokeWidth, 3);
  assert.deepEqual(Object.keys(shapeOut), [
    'id', 'shape', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'strokeWidth', 'svg',
  ]);
  // 无 svg 的其它形状不写出 svg 字段（旧导出形态保持）
  for (const other of sheetOut.shapes.filter((shape) => shape.id !== scene.insideShapeId)) {
    assert.equal('svg' in other, false, '没有自定义 svg 的形状不应写出 svg');
    assert.deepEqual(Object.keys(other).sort(), [
      'fill', 'h', 'id', 'shape', 'stroke', 'strokeWidth', 'w', 'x', 'y',
    ]);
  }
  assert.deepEqual(sheetOut.shapes.find((shape) => shape.id === scene.insideShapeId), sourceSheet.shapes.find((shape) => shape.id === scene.insideShapeId));

  // 仅收起的容器写出 collapsed: true；其余容器不写 collapsed
  assert.equal(containerAOut.collapsed, true);
  assert.deepEqual(Object.keys(containerAOut), ['id', 'title', 'x', 'y', 'w', 'h', 'members', 'collapsed']);
  for (const other of sheetOut.containers.filter((container) => container.id !== scene.containerAId)) {
    assert.equal('collapsed' in other, false, '展开 / 缺省容器不应写出 collapsed');
    assert.deepEqual(Object.keys(other).sort(), ['h', 'id', 'members', 'title', 'w', 'x', 'y']);
  }

  // 业务 types 仍不含装饰数据
  const businessText = JSON.stringify(payload.types);
  assert.equal(businessText.includes('collapsed'), false);
  assert.equal(businessText.includes(customSvg), false);
  assert.equal(businessText.includes('<svg'), false);

  // 序列化 → 解析往返：svg / collapsed / 字段完全一致
  const text = serializeMod.serializeProject(state, view);
  const parsed = serializeMod.parseProjectText(text);
  const parsedSheet = sheetById(parsed.snapshot, scene.sheetId);
  assert.deepEqual(parsedSheet.shapes, sourceSheet.shapes);
  assert.deepEqual(parsedSheet.containers, sourceSheet.containers);
  assert.equal(parsedSheet.shapes.find((shape) => shape.id === scene.insideShapeId).svg, customSvg);
  assert.equal(parsedSheet.containers.find((container) => container.id === scene.containerAId).collapsed, true);
  assert.equal('collapsed' in parsedSheet.containers.find((container) => container.id === scene.containerBId), false);
  assert.deepEqual(JSON.parse(text), serializeMod.exportProject(parsed.snapshot, parsed.view), '往返导出稳定');

  // 旧工程：删掉 svg / collapsed 字段后解析 → 不用补全，展开 / 预设渲染
  const legacyRaw = JSON.parse(text);
  const legacySheet = legacyRaw.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  for (const shape of legacySheet.shapes) delete shape.svg;
  for (const container of legacySheet.containers) delete container.collapsed;
  const legacy = serializeMod.parseProjectText(JSON.stringify(legacyRaw));
  const legacyParsedSheet = sheetById(legacy.snapshot, scene.sheetId);
  for (const shape of legacyParsedSheet.shapes) {
    assert.equal('svg' in shape, false, '旧数据不应自动补全 svg');
  }
  for (const container of legacyParsedSheet.containers) {
    assert.equal('collapsed' in container, false, '旧数据缺省为展开');
  }
  // 旧数据不再导出 svg / collapsed
  const legacyPayload = serializeMod.exportProject(legacy.snapshot, legacy.view);
  const legacyOutSheet = legacyPayload.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  for (const shape of legacyOutSheet.shapes) assert.equal('svg' in shape, false);
  for (const container of legacyOutSheet.containers) assert.equal('collapsed' in container, false);
});

check("svg 清空态 ''：serialize 不写 svg（重载为 undefined 回预设模板）；文件里显式 svg:'' 解析保留", () => {
  const scene = buildScene();
  let state = scene.state;
  const sheetId = scene.sheetId;
  const shapeId = scene.insideShapeId;
  state = documentMod.updateShape(state, sheetId, shapeId, {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="#abcdef" stroke="#123456" stroke-width="4"><circle cx="50" cy="50" r="30" /></svg>',
  });
  const beforeClear = shapeOf(state, sheetId, shapeId);
  assert.equal(beforeClear.fill, '#abcdef');
  state = documentMod.updateShape(state, sheetId, shapeId, { svg: '' });
  const cleared = shapeOf(state, sheetId, shapeId);
  assert.equal(cleared.svg, '', '清空后 svg 字段保留为空串，不是 undefined');
  assert.equal(cleared.fill, beforeClear.fill, '清空 svg 保留字段');
  assert.equal(cleared.stroke, beforeClear.stroke);
  assert.equal(cleared.strokeWidth, beforeClear.strokeWidth);

  // serialize：'' 不写出 svg 字段（旧导出形态），其余字段照常导出
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const outSheet = payload.editor.sheets.find((sheet) => sheet.id === sheetId);
  const outShape = outSheet.shapes.find((shape) => shape.id === shapeId);
  assert.equal('svg' in outShape, false, "svg === '' 时不应写出 svg 字段");
  assert.deepEqual(Object.keys(outShape).sort(), [
    'fill', 'h', 'id', 'shape', 'stroke', 'strokeWidth', 'w', 'x', 'y',
  ]);
  assert.equal(outShape.fill, cleared.fill);
  assert.equal(outShape.stroke, cleared.stroke);
  assert.equal(outShape.strokeWidth, cleared.strokeWidth);

  // 往返：'' 不落盘 → 重载后为 undefined（回到预设模板，字段保留）
  const text = serializeMod.serializeProject(state, view);
  const parsed = serializeMod.parseProjectText(text);
  const parsedShape = shapeOf(parsed.snapshot, sheetId, shapeId);
  assert.equal('svg' in parsedShape, false, "清空态 '' 序列化不写 svg，重载后为 undefined（预设模板）");
  assert.equal(parsedShape.fill, cleared.fill);
  assert.equal(parsedShape.stroke, cleared.stroke);
  assert.equal(parsedShape.strokeWidth, cleared.strokeWidth);
  // 再次导出与首次一致（不含 svg）
  assert.deepEqual(JSON.parse(text), serializeMod.exportProject(parsed.snapshot, parsed.view));

  // 文件里显式写了 "svg": "" 时：parse 保留用户清空态 ''（不丢字段，面板可继续编辑）
  const rawWithEmpty = JSON.parse(text);
  const rawSheet = rawWithEmpty.editor.sheets.find((sheet) => sheet.id === sheetId);
  rawSheet.shapes.find((shape) => shape.id === shapeId).svg = '';
  const keepParsed = serializeMod.parseProject(rawWithEmpty);
  const keptShape = shapeOf(keepParsed.snapshot, sheetId, shapeId);
  assert.equal('svg' in keptShape, true, "文件中的 svg:'' 解析后保留该字段");
  assert.equal(keptShape.svg, '', "文件中的 svg:'' 解析后仍是空串");
  assert.equal(keptShape.fill, cleared.fill);
  // 再导出该清空态仍然不写 svg（导出形态稳定）
  const keepOut = serializeMod
    .exportProject(keepParsed.snapshot, keepParsed.view)
    .editor.sheets.find((sheet) => sheet.id === sheetId)
    .shapes.find((shape) => shape.id === shapeId);
  assert.equal('svg' in keepOut, false);
});

check('normalize / reconcile / parse：svg 与 collapsed 的脏数据清洗规则（不 sanitize、不截断）', () => {
  // ── normalizeShapes 直接测试 ──
  const goodSvg = '<svg fill="#abc"><rect width="10" height="10" /></svg>';
  const paddedSvg = '  \n' + goodSvg + '\n  ';
  const exactMaxSvg = '<svg>' + 'x'.repeat(SHAPE_SVG_MAX_LENGTH - 11) + '</svg>';
  assert.equal(exactMaxSvg.length, SHAPE_SVG_MAX_LENGTH);
  const overMaxSvg = '<svg>' + 'x'.repeat(SHAPE_SVG_MAX_LENGTH) + '</svg>';
  const normalizedShapes = documentMod.normalizeShapes([
    { ...baseShape('a'), svg: goodSvg },
    { ...baseShape('b'), svg: paddedSvg },
    { ...baseShape('c'), svg: 123 },
    { ...baseShape('d'), svg: '' },
    { ...baseShape('e'), svg: '   ' },
    { ...baseShape('f'), svg: overMaxSvg },
    { ...baseShape('g'), svg: exactMaxSvg },
    { ...baseShape('h'), svg: null },
    baseShape('i'),
  ]);
  assert.deepEqual(normalizedShapes.map((shape) => shape.id), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  assert.equal(normalizedShapes[0].svg, goodSvg, '合法 svg 原样保留');
  assert.equal(normalizedShapes[1].svg, paddedSvg, '非空 svg 保留原始首尾空白（不改变编辑器内容）');
  assert.equal(normalizedShapes[3].svg, '', "空串 svg 是合法的用户清空态，必须保留");
  assert.equal('svg' in normalizedShapes[3], true, '空串 svg 字段不得丢弃');
  assert.equal(normalizedShapes[4].svg, '   ', '纯空白 string 原样保留（normalize 不改写编辑器内容）');
  for (const index of [2, 5, 7, 8]) {
    assert.equal('svg' in normalizedShapes[index], false, `非字符串 / 超长 svg 应被移除（index ${index}）`);
  }
  assert.equal(normalizedShapes[6].svg, exactMaxSvg, '恰好在长度上限的 svg 保留');
  // 其余字段保持既有清洗规则
  assert.deepEqual(
    { shape: normalizedShapes[2].shape, fill: normalizedShapes[2].fill, stroke: normalizedShapes[2].stroke, strokeWidth: normalizedShapes[2].strokeWidth },
    { shape: 'rectangle', fill: '#aabbcc', stroke: '#112233', strokeWidth: 2 },
  );
  // 已清洗项再次 normalize 保持同一对象引用（稳定）
  const normalizedAgain = documentMod.normalizeShapes(normalizedShapes);
  normalizedAgain.forEach((shape, index) => {
    assert.equal(shape, normalizedShapes[index], `已清洗形状应保持引用（index ${index}）`);
  });

  // ── normalizeContainers 直接测试 ──
  const baseContainer = { title: '容器', x: 1, y: 2, w: 480, h: 320 };
  const normalizedContainers = documentMod.normalizeContainers([
    { ...baseContainer, id: 'c1', collapsed: true },
    { ...baseContainer, id: 'c2', collapsed: false },
    { ...baseContainer, id: 'c3', collapsed: 'yes' },
    { ...baseContainer, id: 'c4', collapsed: 1 },
    { ...baseContainer, id: 'c5', collapsed: 'true' },
    { ...baseContainer, id: 'c6', collapsed: null },
    { ...baseContainer, id: 'c7' },
  ]);
  assert.deepEqual(normalizedContainers.map((container) => container.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7']);
  assert.equal(normalizedContainers[0].collapsed, true, '仅严格 true 保留');
  for (let index = 1; index < normalizedContainers.length; index += 1) {
    assert.equal('collapsed' in normalizedContainers[index], false, `非 true 的 collapsed 不写入字段（index ${index}）`);
    assert.deepEqual(
      {
        title: normalizedContainers[index].title,
        x: normalizedContainers[index].x,
        y: normalizedContainers[index].y,
        w: normalizedContainers[index].w,
        h: normalizedContainers[index].h,
      },
      baseContainer,
    );
  }
  const containersAgain = documentMod.normalizeContainers(normalizedContainers);
  containersAgain.forEach((container, index) => {
    assert.equal(container, normalizedContainers[index], `已清洗容器应保持引用（index ${index}）`);
  });

  // ── reconcileEditor 脏数据 ──
  const base = documentMod.createBlankEditorSnapshot();
  const dirtySheet = {
    ...base.layout.sheets[0],
    shapes: [
      { ...baseShape('r1'), svg: 42 },
      { ...baseShape('r2'), svg: goodSvg, shape: 'star', fill: '#ABC', strokeWidth: 4 },
      { ...baseShape('r3'), svg: overMaxSvg },
      { ...baseShape('r4'), svg: paddedSvg },
      { ...baseShape('r5'), svg: '' },
    ],
    containers: [
      { id: 'k1', title: 'A', x: 0, y: 0, w: 400, h: 300, collapsed: 'yes' },
      { id: 'k2', title: 'B', x: 0, y: 0, w: 400, h: 300, collapsed: 1 },
      { id: 'k3', title: 'C', x: 0, y: 0, w: 400, h: 300, collapsed: true },
      { id: 'k4', title: 'D', x: 0, y: 0, w: 400, h: 300, collapsed: false },
    ],
  };
  const dirtyState = { doc: base.doc, layout: { ...base.layout, sheets: [dirtySheet] } };
  const reconciled = documentMod.reconcileEditor(dirtyState);
  const cleanSheet = reconciled.layout.sheets[0];
  const cleanShape = (id) => cleanSheet.shapes.find((shape) => shape.id === id);
  assert.equal('svg' in cleanShape('r1'), false, '数字 svg 丢弃');
  assert.equal(cleanShape('r2').svg, goodSvg, '合法 svg 保留');
  assert.equal(cleanShape('r2').shape, 'star');
  assert.equal(cleanShape('r2').fill, '#ABC');
  assert.equal(cleanShape('r2').strokeWidth, 4);
  assert.equal('svg' in cleanShape('r3'), false, '超长 svg 丢弃');
  assert.equal(cleanShape('r4').svg, paddedSvg, '带空白的合法 svg 原样保留');
  assert.equal(cleanShape('r5').svg, '', "reconcile：空串 svg 保留为用户清空态 ''");
  assert.equal('svg' in cleanShape('r5'), true);
  const cleanContainer = (id) => cleanSheet.containers.find((container) => container.id === id);
  assert.equal('collapsed' in cleanContainer('k1'), false, "collapsed='yes' 视为展开");
  assert.equal('collapsed' in cleanContainer('k2'), false, 'collapsed=1 视为展开');
  assert.equal(cleanContainer('k3').collapsed, true, 'collapsed=true 保留');
  assert.equal('collapsed' in cleanContainer('k4'), false, 'collapsed=false 不保留字段');
  // reconcile 稳定：再跑一次各元素保持引用
  const reconciledAgain = documentMod.reconcileEditor(reconciled).layout.sheets[0];
  reconciledAgain.shapes.forEach((shape, index) => assert.equal(shape, cleanSheet.shapes[index]));
  reconciledAgain.containers.forEach((container, index) => assert.equal(container, cleanSheet.containers[index]));

  // ── parse 脏数据 ──
  const scene = buildScene();
  const raw = JSON.parse(serializeMod.serializeProject(scene.state, serializeMod.buildInitialView(scene.state.layout)));
  const rawSheet = raw.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  const rawShapeIds = rawSheet.shapes.map((shape) => shape.id);
  rawSheet.shapes[0].svg = 123;
  rawSheet.shapes[1].svg = paddedSvg;
  rawSheet.shapes[2].svg = overMaxSvg;
  const rawContainerIds = rawSheet.containers.map((container) => container.id);
  rawSheet.containers[0].collapsed = 'yes';
  rawSheet.containers[1].collapsed = 1;
  rawSheet.containers[2].collapsed = true;
  const parsed = serializeMod.parseProject(raw);
  const parsedSheet = sheetById(parsed.snapshot, scene.sheetId);
  const parsedShape = (id) => parsedSheet.shapes.find((shape) => shape.id === id);
  assert.equal('svg' in parsedShape(rawShapeIds[0]), false, 'parse：数字 svg 丢弃');
  assert.equal(parsedShape(rawShapeIds[1]).svg, paddedSvg, 'parse：合法 svg 保留原样');
  assert.equal('svg' in parsedShape(rawShapeIds[2]), false, 'parse：超长 svg 丢弃');
  const parsedContainer = (id) => parsedSheet.containers.find((container) => container.id === id);
  assert.equal('collapsed' in parsedContainer(rawContainerIds[0]), false, "parse：collapsed='yes' 视为展开");
  assert.equal('collapsed' in parsedContainer(rawContainerIds[1]), false, 'parse：collapsed=1 视为展开');
  assert.equal(parsedContainer(rawContainerIds[2]).collapsed, true, 'parse：collapsed=true 保留');
  // parse 后的数据再导出：非法 svg / 非 true collapsed 不写出
  const parsedPayload = serializeMod.exportProject(parsed.snapshot, parsed.view);
  const parsedOutSheet = parsedPayload.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  assert.equal('svg' in parsedOutSheet.shapes.find((shape) => shape.id === rawShapeIds[0]), false);
  assert.equal(parsedOutSheet.shapes.find((shape) => shape.id === rawShapeIds[1]).svg, paddedSvg);
  assert.equal('svg' in parsedOutSheet.shapes.find((shape) => shape.id === rawShapeIds[2]), false);
  const collapsedOut = parsedOutSheet.containers.filter((container) => container.collapsed === true);
  assert.deepEqual(collapsedOut.map((container) => container.id), [rawContainerIds[2]]);
  for (const container of parsedOutSheet.containers) {
    if (container.id !== rawContainerIds[2]) assert.equal('collapsed' in container, false);
  }
});

/* ── 宽高比锁定（lockAspect） ─────────────────────────────── */

check('lockAspect：三类对象 update 仅接受 boolean（true 写入 / false 删除 / 非 boolean 忽略 / 无变化原引用 / 未知 id 原样）', () => {
  let state = blankState();
  const sheetId = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  const tb = documentMod.createTextBox(state, sheetId, 10, 20);
  state = tb.state;
  const ct = documentMod.createContainer(state, sheetId, 30, 40);
  state = ct.state;
  const sh = documentMod.createShape(state, sheetId, 'rectangle', 50, 60);
  state = sh.state;
  const tbId = tb.textBoxId;
  const ctId = ct.containerId;
  const shId = sh.shapeId;
  const badValues = ['yes', 'true', 1, 0, null, {}, [], undefined];

  // 新建对象不带 lockAspect（缺省不锁）
  assert.equal('lockAspect' in textBoxOf(state, sheetId, tbId), false, 'createTextBox 不应带 lockAspect');
  assert.equal('lockAspect' in containerOf(state, sheetId, ctId), false, 'createContainer 不应带 lockAspect');
  assert.equal('lockAspect' in shapeOf(state, sheetId, shId), false, 'createShape 不应带 lockAspect');
  const originalTb = textBoxOf(state, sheetId, tbId);
  const originalCt = containerOf(state, sheetId, ctId);
  const originalSh = shapeOf(state, sheetId, shId);

  // ── 文本框 ──
  let before = state;
  state = documentMod.updateTextBox(state, sheetId, tbId, { lockAspect: true });
  let box = textBoxOf(state, sheetId, tbId);
  assert.equal(box.lockAspect, true, '文本框 true 应写入 lockAspect:true');
  assert.deepEqual(
    { x: box.x, y: box.y, w: box.w, h: box.h, markdown: box.markdown },
    { x: originalTb.x, y: originalTb.y, w: originalTb.w, h: originalTb.h, markdown: originalTb.markdown },
    '锁定只写标记，不改变几何 / 内容',
  );
  assert.equal('lockAspect' in textBoxOf(before, sheetId, tbId), false, '不得修改传入快照');
  let locked = state;
  assert.equal(
    documentMod.updateTextBox(state, sheetId, tbId, { lockAspect: true }),
    locked,
    '文本框已锁定时再传 true 应返回原快照引用',
  );
  for (const bad of badValues) {
    assert.equal(
      documentMod.updateTextBox(state, sheetId, tbId, { lockAspect: bad }),
      state,
      `文本框已锁定时 lockAspect=${String(bad)} 非 boolean 应忽略`,
    );
  }
  // 更新其它字段时保留 lockAspect
  state = documentMod.updateTextBox(state, sheetId, tbId, { markdown: 'lock-x', w: 300 });
  box = textBoxOf(state, sheetId, tbId);
  assert.equal(box.lockAspect, true, '更新其它字段应保留 lockAspect');
  assert.equal(box.markdown, 'lock-x');
  assert.equal(box.w, 300);
  // false 取消锁定：删除字段（不写 false）
  state = documentMod.updateTextBox(state, sheetId, tbId, { lockAspect: false });
  box = textBoxOf(state, sheetId, tbId);
  assert.equal(box.lockAspect, undefined);
  assert.equal('lockAspect' in box, false, '取消锁定应删除字段而不是写 false');
  const unlockedTb = state;
  assert.equal(
    documentMod.updateTextBox(state, sheetId, tbId, { lockAspect: false }),
    unlockedTb,
    '文本框未锁定时再传 false 应返回原快照引用',
  );
  for (const bad of badValues) {
    assert.equal(
      documentMod.updateTextBox(state, sheetId, tbId, { lockAspect: bad }),
      unlockedTb,
      `文本框未锁定时 lockAspect=${String(bad)} 非 boolean 应忽略`,
    );
  }

  // ── 容器 ──
  before = state;
  state = documentMod.updateContainer(state, sheetId, ctId, { lockAspect: true });
  let container = containerOf(state, sheetId, ctId);
  assert.equal(container.lockAspect, true, '容器 true 应写入 lockAspect:true');
  assert.deepEqual(
    { title: container.title, x: container.x, y: container.y, w: container.w, h: container.h },
    { title: originalCt.title, x: originalCt.x, y: originalCt.y, w: originalCt.w, h: originalCt.h },
    '锁定只写标记，不改变容器几何 / 标题',
  );
  assert.equal('lockAspect' in containerOf(before, sheetId, ctId), false, '不得修改传入快照');
  locked = state;
  assert.equal(
    documentMod.updateContainer(state, sheetId, ctId, { lockAspect: true }),
    locked,
    '容器已锁定时再传 true 应返回原快照引用',
  );
  for (const bad of badValues) {
    assert.equal(
      documentMod.updateContainer(state, sheetId, ctId, { lockAspect: bad }),
      state,
      `容器已锁定时 lockAspect=${String(bad)} 非 boolean 应忽略`,
    );
  }
  // 与 collapsed / 其它字段共存且互不破坏
  state = documentMod.updateContainer(state, sheetId, ctId, { collapsed: true, title: '  锁定容器  ', w: 520 });
  container = containerOf(state, sheetId, ctId);
  assert.equal(container.lockAspect, true, '更新其它字段应保留 lockAspect');
  assert.equal(container.collapsed, true, 'collapsed 照常生效');
  assert.equal(container.title, '锁定容器');
  assert.equal(container.w, 520);
  // 取消锁定：只删 lockAspect，不碰 collapsed
  state = documentMod.updateContainer(state, sheetId, ctId, { lockAspect: false });
  container = containerOf(state, sheetId, ctId);
  assert.equal('lockAspect' in container, false, '取消锁定应删除字段而不是写 false');
  assert.equal(container.collapsed, true, '取消比例锁不应影响 collapsed');
  assert.equal(container.title, '锁定容器');
  const unlockedCt = state;
  assert.equal(
    documentMod.updateContainer(state, sheetId, ctId, { lockAspect: false }),
    unlockedCt,
    '容器未锁定时再传 false 应返回原快照引用',
  );
  for (const bad of badValues) {
    assert.equal(
      documentMod.updateContainer(state, sheetId, ctId, { lockAspect: bad }),
      unlockedCt,
      `容器未锁定时 lockAspect=${String(bad)} 非 boolean 应忽略`,
    );
  }
  state = documentMod.updateContainer(state, sheetId, ctId, { collapsed: false });
  container = containerOf(state, sheetId, ctId);
  assert.equal('collapsed' in container, false);
  assert.equal('lockAspect' in container, false);

  // ── 形状 ──
  const customSvg = '<svg fill="#123456" stroke="#abcdef" stroke-width="3"><circle cx="50" cy="50" r="40" /></svg>';
  before = state;
  state = documentMod.updateShape(state, sheetId, shId, { lockAspect: true, svg: customSvg });
  let shape = shapeOf(state, sheetId, shId);
  assert.equal(shape.lockAspect, true, '形状 true 应写入 lockAspect:true');
  assert.equal(shape.svg, customSvg, '与 svg 同 patch 时互不破坏');
  assert.equal(shape.fill, '#123456');
  assert.equal(shape.stroke, '#abcdef');
  assert.equal(shape.strokeWidth, 3);
  assert.deepEqual(
    { x: shape.x, y: shape.y, w: shape.w, h: shape.h },
    { x: originalSh.x, y: originalSh.y, w: originalSh.w, h: originalSh.h },
    '锁定不改变形状几何',
  );
  assert.equal('lockAspect' in shapeOf(before, sheetId, shId), false, '不得修改传入快照');
  locked = state;
  assert.equal(
    documentMod.updateShape(state, sheetId, shId, { lockAspect: true }),
    locked,
    '形状已锁定时再传 true 应返回原快照引用',
  );
  for (const bad of badValues) {
    assert.equal(
      documentMod.updateShape(state, sheetId, shId, { lockAspect: bad }),
      state,
      `形状已锁定时 lockAspect=${String(bad)} 非 boolean 应忽略`,
    );
  }
  // 改样式仍保留 lockAspect 并照常同步 svg 根；lockAspect 不参与 restyle / 不进源码
  state = documentMod.updateShape(state, sheetId, shId, { fill: '#ff8800' });
  shape = shapeOf(state, sheetId, shId);
  assert.equal(shape.lockAspect, true, '改样式应保留 lockAspect');
  assert.equal(shape.fill, '#ff8800');
  assert.ok(shape.svg.includes('fill="#ff8800" stroke="#abcdef" stroke-width="3">'));
  assert.ok(!shape.svg.includes('lockAspect'), 'lockAspect 不应被写进 svg 源码');
  // 清空 svg（''）仍保留 lockAspect
  state = documentMod.updateShape(state, sheetId, shId, { svg: '' });
  shape = shapeOf(state, sheetId, shId);
  assert.equal(shape.svg, '');
  assert.equal(shape.lockAspect, true, '清空 svg 不应影响 lockAspect');
  // 取消锁定仍保留 svg 清空态
  state = documentMod.updateShape(state, sheetId, shId, { lockAspect: false });
  shape = shapeOf(state, sheetId, shId);
  assert.equal('lockAspect' in shape, false, '取消锁定应删除字段而不是写 false');
  assert.equal(shape.svg, '', '取消锁定不应影响 svg 清空态');
  const unlockedSh = state;
  assert.equal(
    documentMod.updateShape(state, sheetId, shId, { lockAspect: false }),
    unlockedSh,
    '形状未锁定时再传 false 应返回原快照引用',
  );
  for (const bad of badValues) {
    assert.equal(
      documentMod.updateShape(state, sheetId, shId, { lockAspect: bad }),
      unlockedSh,
      `形状未锁定时 lockAspect=${String(bad)} 非 boolean 应忽略`,
    );
  }

  // 未知 id 原样返回；未知页抛 LoomError；其它页不受影响
  assert.equal(documentMod.updateTextBox(state, sheetId, '缺失文本框', { lockAspect: true }), state);
  assert.equal(documentMod.updateContainer(state, sheetId, '缺失容器', { lockAspect: true }), state);
  assert.equal(documentMod.updateShape(state, sheetId, '缺失形状', { lockAspect: true }), state);
  expectThrows(() => documentMod.updateTextBox(state, '不存在页', tbId, { lockAspect: true }), '标签页不存在');
  expectThrows(() => documentMod.updateContainer(state, '不存在页', ctId, { lockAspect: true }), '标签页不存在');
  expectThrows(() => documentMod.updateShape(state, '不存在页', shId, { lockAspect: true }), '标签页不存在');
  assert.equal(sheetById(state, secondId).textBoxes.length, 0);
  assert.equal(sheetById(state, secondId).containers.length, 0);
  assert.equal(sheetById(state, secondId).shapes.length, 0);
});

check('lockAspect：normalize / reconcile / parse 仅保留严格 true（false / 字符串 / 数字 / null 丢弃；旧数据缺省不锁）', () => {
  // ── normalizeTextBoxes ──
  const tbBase = { x: 1, y: 2, w: 240, h: 160, markdown: '' };
  const rawTbLocked = { ...tbBase, id: 't1', lockAspect: true };
  const normalizedTbs = documentMod.normalizeTextBoxes([
    rawTbLocked,
    { ...tbBase, id: 't2', lockAspect: false },
    { ...tbBase, id: 't3', lockAspect: 'yes' },
    { ...tbBase, id: 't4', lockAspect: 1 },
    { ...tbBase, id: 't5', lockAspect: 0 },
    { ...tbBase, id: 't6', lockAspect: null },
    { ...tbBase, id: 't7' },
  ]);
  assert.deepEqual(normalizedTbs.map((item) => item.id), ['t1', 't2', 't3', 't4', 't5', 't6', 't7']);
  assert.equal(normalizedTbs[0], rawTbLocked, '已清洗的锁定义本框应保持原对象引用');
  assert.equal(normalizedTbs[0].lockAspect, true);
  for (let index = 1; index < normalizedTbs.length; index += 1) {
    assert.equal('lockAspect' in normalizedTbs[index], false, `文本框非 true lockAspect 应丢弃（index ${index}）`);
  }
  documentMod
    .normalizeTextBoxes(normalizedTbs)
    .forEach((item, index) => assert.equal(item, normalizedTbs[index], '文本框已清洗项再次 normalize 保持引用'));

  // ── normalizeContainers（与 collapsed 共存） ──
  const ctBase = { title: '容器', x: 1, y: 2, w: 480, h: 320 };
  const normalizedCts = documentMod.normalizeContainers([
    { ...ctBase, id: 'c1', collapsed: true, lockAspect: true },
    { ...ctBase, id: 'c2', collapsed: true, lockAspect: 'yes' },
    { ...ctBase, id: 'c3', collapsed: true, lockAspect: 1 },
    { ...ctBase, id: 'c4', collapsed: true, lockAspect: 0 },
    { ...ctBase, id: 'c5', lockAspect: false },
    { ...ctBase, id: 'c6', lockAspect: null },
    { ...ctBase, id: 'c7', lockAspect: 'true' },
    { ...ctBase, id: 'c8' },
  ]);
  assert.equal(normalizedCts[0].lockAspect, true);
  assert.equal(normalizedCts[0].collapsed, true, 'collapsed 与 lockAspect 同时保留');
  for (let index = 1; index < normalizedCts.length; index += 1) {
    assert.equal('lockAspect' in normalizedCts[index], false, `容器非 true lockAspect 应丢弃（index ${index}）`);
  }
  // c2..c4 显式 collapsed:true（索引 1..3）；c5 没有 collapsed，不应纳入本断言。
  for (const item of normalizedCts.slice(1, 4)) {
    assert.equal(item.collapsed, true, '丢弃非法 lockAspect 不应影响 collapsed');
  }
  documentMod
    .normalizeContainers(normalizedCts)
    .forEach((item, index) => assert.equal(item, normalizedCts[index], '容器已清洗项再次 normalize 保持引用'));

  // ── normalizeShapes（与 svg 共存） ──
  const goodSvg = '<svg fill="#abc"><rect width="10" height="10" /></svg>';
  const normalizedShs = documentMod.normalizeShapes([
    { ...baseShape('s1'), lockAspect: true, svg: '' },
    { ...baseShape('s2'), lockAspect: true, svg: goodSvg },
    { ...baseShape('s3'), lockAspect: 'yes', svg: goodSvg },
    { ...baseShape('s4'), lockAspect: 1, svg: '' },
    { ...baseShape('s5'), lockAspect: 0 },
    { ...baseShape('s6'), lockAspect: false },
    { ...baseShape('s7'), lockAspect: null },
    baseShape('s8'),
  ]);
  assert.equal(normalizedShs[0].lockAspect, true);
  assert.equal(normalizedShs[0].svg, '', '空串 svg 与 lockAspect 同时保留');
  assert.equal(normalizedShs[1].lockAspect, true);
  assert.equal(normalizedShs[1].svg, goodSvg, 'svg 与 lockAspect 同时保留');
  assert.equal(normalizedShs[2].svg, goodSvg, '丢弃非法 lockAspect 不应影响 svg');
  assert.equal(normalizedShs[3].svg, '', '丢弃非法 lockAspect 不应影响空串 svg');
  for (let index = 2; index < normalizedShs.length; index += 1) {
    assert.equal('lockAspect' in normalizedShs[index], false, `形状非 true lockAspect 应丢弃（index ${index}）`);
  }
  documentMod
    .normalizeShapes(normalizedShs)
    .forEach((item, index) => assert.equal(item, normalizedShs[index], '形状已清洗项再次 normalize 保持引用'));

  // ── reconcileEditor 脏数据 ──
  const base = documentMod.createBlankEditorSnapshot();
  const dirtySheet = {
    ...base.layout.sheets[0],
    textBoxes: [
      { id: 'lt1', x: 0, y: 0, w: 240, h: 160, markdown: '', lockAspect: true },
      { id: 'lt2', x: 0, y: 0, w: 240, h: 160, markdown: '', lockAspect: 'yes' },
      { id: 'lt3', x: 0, y: 0, w: 240, h: 160, markdown: '', lockAspect: 1 },
      { id: 'lt4', x: 0, y: 0, w: 240, h: 160, markdown: '', lockAspect: false },
    ],
    containers: [
      { id: 'lc1', title: 'A', x: 0, y: 0, w: 400, h: 300, collapsed: true, lockAspect: true },
      { id: 'lc2', title: 'B', x: 0, y: 0, w: 400, h: 300, lockAspect: 'yes' },
      { id: 'lc3', title: 'C', x: 0, y: 0, w: 400, h: 300, lockAspect: 0 },
      { id: 'lc4', title: 'D', x: 0, y: 0, w: 400, h: 300, lockAspect: 1 },
    ],
    shapes: [
      { ...baseShape('ls1'), lockAspect: true, svg: goodSvg },
      { ...baseShape('ls2'), lockAspect: 'yes' },
      { ...baseShape('ls3'), lockAspect: 0 },
      { ...baseShape('ls4'), lockAspect: null },
    ],
  };
  const reconciled = documentMod.reconcileEditor({ doc: base.doc, layout: { ...base.layout, sheets: [dirtySheet] } });
  const cleanSheet = reconciled.layout.sheets[0];
  const cleanTb = (id) => cleanSheet.textBoxes.find((item) => item.id === id);
  const cleanCt = (id) => cleanSheet.containers.find((item) => item.id === id);
  const cleanSh = (id) => cleanSheet.shapes.find((item) => item.id === id);
  assert.equal(cleanTb('lt1').lockAspect, true, 'reconcile：文本框 lockAspect:true 保留');
  assert.equal('lockAspect' in cleanTb('lt1'), true);
  for (const id of ['lt2', 'lt3', 'lt4']) {
    assert.equal('lockAspect' in cleanTb(id), false, `reconcile：文本框 ${id} 非 true 丢弃`);
  }
  assert.equal(cleanCt('lc1').lockAspect, true, 'reconcile：容器 lockAspect:true 保留');
  assert.equal(cleanCt('lc1').collapsed, true, 'reconcile：collapsed 不被破坏');
  for (const id of ['lc2', 'lc3', 'lc4']) {
    assert.equal('lockAspect' in cleanCt(id), false, `reconcile：容器 ${id} 非 true 丢弃`);
  }
  assert.equal(cleanSh('ls1').lockAspect, true, 'reconcile：形状 lockAspect:true 保留');
  assert.equal(cleanSh('ls1').svg, goodSvg, 'reconcile：svg 不被破坏');
  for (const id of ['ls2', 'ls3', 'ls4']) {
    assert.equal('lockAspect' in cleanSh(id), false, `reconcile：形状 ${id} 非 true 丢弃`);
  }
  const reconciledAgain = documentMod.reconcileEditor(reconciled).layout.sheets[0];
  reconciledAgain.textBoxes.forEach((item, index) => assert.equal(item, cleanSheet.textBoxes[index]));
  reconciledAgain.containers.forEach((item, index) => assert.equal(item, cleanSheet.containers[index]));
  reconciledAgain.shapes.forEach((item, index) => assert.equal(item, cleanSheet.shapes[index]));

  // ── parse 脏数据 ──
  const scene = buildScene();
  const raw = JSON.parse(serializeMod.serializeProject(scene.state, serializeMod.buildInitialView(scene.state.layout)));
  const rawSheet = raw.editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  rawSheet.textBoxes[0].lockAspect = true;
  rawSheet.textBoxes[1].lockAspect = 'yes';
  rawSheet.textBoxes[2].lockAspect = false;
  rawSheet.containers[0].lockAspect = 1;
  rawSheet.containers[1].lockAspect = true;
  rawSheet.containers[2].lockAspect = 0;
  rawSheet.shapes[0].lockAspect = true;
  rawSheet.shapes[1].lockAspect = 'true';
  rawSheet.shapes[2].lockAspect = null;
  const parsed = serializeMod.parseProject(raw);
  const parsedSheet = sheetById(parsed.snapshot, scene.sheetId);
  assert.equal(parsedSheet.textBoxes[0].lockAspect, true);
  assert.equal('lockAspect' in parsedSheet.textBoxes[1], false);
  assert.equal('lockAspect' in parsedSheet.textBoxes[2], false);
  assert.equal('lockAspect' in parsedSheet.containers[0], false);
  assert.equal(parsedSheet.containers[1].lockAspect, true);
  assert.equal('lockAspect' in parsedSheet.containers[2], false);
  assert.equal(parsedSheet.shapes[0].lockAspect, true);
  assert.equal('lockAspect' in parsedSheet.shapes[1], false);
  assert.equal('lockAspect' in parsedSheet.shapes[2], false);
  // parse 再导出：只有严格 true 的对象写出 lockAspect
  const outSheet = serializeMod
    .exportProject(parsed.snapshot, parsed.view)
    .editor.sheets.find((sheet) => sheet.id === scene.sheetId);
  assert.deepEqual(outSheet.textBoxes.map((item) => item.lockAspect === true), [true, false, false]);
  assert.deepEqual(outSheet.containers.map((item) => item.lockAspect === true), [false, true, false]);
  assert.deepEqual(outSheet.shapes.map((item) => item.lockAspect === true), [true, false, false]);
  for (const item of [...outSheet.textBoxes, ...outSheet.containers, ...outSheet.shapes]) {
    if (item.lockAspect !== true) assert.equal('lockAspect' in item, false, '非 true 不写出 lockAspect 字段');
  }
});

check('lockAspect：serialize ↔ parse 往返保留（写在各自字段末尾）；取消锁定后不再导出；旧数据缺省不锁', () => {
  const scene = buildScene();
  const sheetId = scene.sheetId;

  // 旧数据（无 lockAspect）解析：三对象都没有该字段（缺省不锁），导出也不写
  const legacyView = serializeMod.buildInitialView(scene.state.layout);
  const legacyParsed = serializeMod.parseProjectText(serializeMod.serializeProject(scene.state, legacyView));
  const legacySheet = sheetById(legacyParsed.snapshot, sheetId);
  for (const item of [...legacySheet.textBoxes, ...legacySheet.containers, ...legacySheet.shapes]) {
    assert.equal('lockAspect' in item, false, '旧数据缺省不锁（不补 lockAspect 字段）');
  }
  const legacyOut = serializeMod
    .exportProject(legacyParsed.snapshot, legacyParsed.view)
    .editor.sheets.find((sheet) => sheet.id === sheetId);
  for (const item of [...legacyOut.textBoxes, ...legacyOut.containers, ...legacyOut.shapes]) {
    assert.equal('lockAspect' in item, false, '旧数据导出不含 lockAspect');
  }

  // 锁定三个对象；同时带 collapsed / svg / 其它字段，验证互不破坏
  let state = scene.state;
  const customSvg = '<svg fill="#102030" stroke="#405060" stroke-width="3"><rect /></svg>';
  state = documentMod.updateTextBox(state, sheetId, scene.insideTextBoxId, { lockAspect: true });
  state = documentMod.updateContainer(state, sheetId, scene.containerAId, { lockAspect: true, collapsed: true });
  state = documentMod.updateShape(state, sheetId, scene.insideShapeId, { lockAspect: true, svg: customSvg });
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const sheetOut = payload.editor.sheets.find((sheet) => sheet.id === sheetId);
  const tbOut = sheetOut.textBoxes.find((item) => item.id === scene.insideTextBoxId);
  const ctOut = sheetOut.containers.find((item) => item.id === scene.containerAId);
  const shOut = sheetOut.shapes.find((item) => item.id === scene.insideShapeId);
  assert.equal(tbOut.lockAspect, true);
  assert.deepEqual(
    Object.keys(tbOut),
    ['id', 'x', 'y', 'w', 'h', 'markdown', 'lockAspect'],
    'lockAspect 追加在文本框字段末尾',
  );
  assert.equal(ctOut.lockAspect, true);
  assert.equal(ctOut.collapsed, true);
  assert.deepEqual(
    Object.keys(ctOut),
    ['id', 'title', 'x', 'y', 'w', 'h', 'members', 'collapsed', 'lockAspect'],
    'lockAspect 追加在容器字段末尾（collapsed 之后）',
  );
  assert.equal(shOut.lockAspect, true);
  assert.equal(shOut.svg, customSvg);
  assert.equal(shOut.fill, '#102030');
  assert.equal(shOut.stroke, '#405060');
  assert.equal(shOut.strokeWidth, 3);
  assert.deepEqual(
    Object.keys(shOut),
    ['id', 'shape', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'strokeWidth', 'svg', 'lockAspect'],
    'lockAspect 追加在形状字段末尾（svg 之后）',
  );
  // 未锁定的其它对象不写 lockAspect（旧形态保持）
  for (const item of sheetOut.textBoxes.filter((entry) => entry.id !== scene.insideTextBoxId)) {
    assert.equal('lockAspect' in item, false);
    assert.deepEqual(Object.keys(item).sort(), ['h', 'id', 'markdown', 'w', 'x', 'y']);
  }
  for (const item of sheetOut.containers.filter((entry) => entry.id !== scene.containerAId)) {
    assert.equal('lockAspect' in item, false);
  }
  for (const item of sheetOut.shapes.filter((entry) => entry.id !== scene.insideShapeId)) {
    assert.equal('lockAspect' in item, false);
    assert.deepEqual(Object.keys(item).sort(), ['fill', 'h', 'id', 'shape', 'stroke', 'strokeWidth', 'w', 'x', 'y']);
  }
  assert.equal(JSON.stringify(payload.types).includes('lockAspect'), false, '业务 types 不含 lockAspect');

  // 往返保留
  const text = serializeMod.serializeProject(state, view);
  const parsed = serializeMod.parseProjectText(text);
  const parsedSheet = sheetById(parsed.snapshot, sheetId);
  assert.equal(textBoxOf(parsed.snapshot, sheetId, scene.insideTextBoxId).lockAspect, true);
  assert.equal(containerOf(parsed.snapshot, sheetId, scene.containerAId).lockAspect, true);
  assert.equal(containerOf(parsed.snapshot, sheetId, scene.containerAId).collapsed, true);
  assert.equal(shapeOf(parsed.snapshot, sheetId, scene.insideShapeId).lockAspect, true);
  assert.equal(shapeOf(parsed.snapshot, sheetId, scene.insideShapeId).svg, customSvg);
  assert.deepEqual(parsedSheet.textBoxes, sheetById(state, sheetId).textBoxes);
  assert.deepEqual(parsedSheet.containers, sheetById(state, sheetId).containers);
  assert.deepEqual(parsedSheet.shapes, sheetById(state, sheetId).shapes);
  assert.deepEqual(JSON.parse(text), serializeMod.exportProject(parsed.snapshot, parsed.view), '往返导出稳定');
  for (const item of [...parsedSheet.textBoxes, ...parsedSheet.containers, ...parsedSheet.shapes]) {
    if (item.lockAspect !== true) assert.equal('lockAspect' in item, false);
  }

  // 取消锁定：字段删除，导出不含 lockAspect；collapsed / svg 等其它字段保持
  state = documentMod.updateTextBox(state, sheetId, scene.insideTextBoxId, { lockAspect: false });
  state = documentMod.updateContainer(state, sheetId, scene.containerAId, { lockAspect: false });
  state = documentMod.updateShape(state, sheetId, scene.insideShapeId, { lockAspect: false });
  assert.equal('lockAspect' in textBoxOf(state, sheetId, scene.insideTextBoxId), false);
  assert.equal('lockAspect' in containerOf(state, sheetId, scene.containerAId), false);
  assert.equal('lockAspect' in shapeOf(state, sheetId, scene.insideShapeId), false);
  const view2 = serializeMod.buildInitialView(state.layout);
  const payload2 = serializeMod.exportProject(state, view2);
  const sheetOut2 = payload2.editor.sheets.find((sheet) => sheet.id === sheetId);
  for (const item of [...sheetOut2.textBoxes, ...sheetOut2.containers, ...sheetOut2.shapes]) {
    assert.equal('lockAspect' in item, false, '取消锁定 / 未锁定的对象导出不含 lockAspect');
  }
  assert.deepEqual(
    Object.keys(sheetOut2.textBoxes.find((item) => item.id === scene.insideTextBoxId)),
    ['id', 'x', 'y', 'w', 'h', 'markdown'],
    '取消锁定后文本框导出恢复旧字段形态',
  );
  assert.deepEqual(
    Object.keys(sheetOut2.containers.find((item) => item.id === scene.containerAId)),
    ['id', 'title', 'x', 'y', 'w', 'h', 'members', 'collapsed'],
    '取消锁定后容器保留 collapsed、不写 lockAspect',
  );
  assert.deepEqual(
    Object.keys(sheetOut2.shapes.find((item) => item.id === scene.insideShapeId)),
    ['id', 'shape', 'x', 'y', 'w', 'h', 'fill', 'stroke', 'strokeWidth', 'svg'],
    '取消锁定后形状保留 svg、不写 lockAspect',
  );
  assert.equal(containerOf(state, sheetId, scene.containerAId).collapsed, true);
  assert.equal(shapeOf(state, sheetId, scene.insideShapeId).svg, customSvg);

  // 取消锁定后的往返：解析仍无 lockAspect，其它字段保留
  const text2 = serializeMod.serializeProject(state, view2);
  const parsed2 = serializeMod.parseProjectText(text2);
  assert.equal('lockAspect' in textBoxOf(parsed2.snapshot, sheetId, scene.insideTextBoxId), false);
  assert.equal('lockAspect' in containerOf(parsed2.snapshot, sheetId, scene.containerAId), false);
  assert.equal('lockAspect' in shapeOf(parsed2.snapshot, sheetId, scene.insideShapeId), false);
  assert.equal(containerOf(parsed2.snapshot, sheetId, scene.containerAId).collapsed, true);
  assert.equal(shapeOf(parsed2.snapshot, sheetId, scene.insideShapeId).svg, customSvg);
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n文本框 / 容器 / 预设形状 · 模型回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
