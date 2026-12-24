#!/usr/bin/env node
/**
 * 恢复旧版连线皮肤 + 只读「连线详情」右栏 · 纯模型回归。
 *
 * 不启动浏览器 / Electron：用 jiti 直接加载 src/loom 下的 TS 模块，覆盖：
 *  - itemColor 旧哈希调色板；describeEdge 的物料 / 通用语义与速率计算；
 *  - nearestAnchorOnRect 四边吸附与 14px 内缩；
 *  - computeArrowGeometry 默认兼容 + 自由锚点旧式曲线 / 箭头尺寸；
 *  - moveArrowAnchor / reconcileEditor / serialize / parse 的持久化与容错；
 *  - removeReferenceArrow 清理各页锚点；EditorController 撤销 / 重做；
 *  - 新增文案的英 / 日 / 西翻译齐备。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');
const sampleMod = await jiti.import('../src/loom/sample.ts');
const edgeMod = await jiti.import('../src/loom/edgePresentation.ts');
const { EditorController } = await jiti.import('../src/application/editorController.ts');
const { en } = await jiti.import('../src/loom/i18n/locales/en.ts');
const { ja } = await jiti.import('../src/loom/i18n/locales/ja.ts');
const { es } = await jiti.import('../src/loom/i18n/locales/es.ts');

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

const project = sampleMod.createSampleProject();
const baseState = project.snapshot;
const baseView = project.view;
const baseSheet = baseState.layout.sheets[0];
const arrows = geometryMod.sheetArrows(baseState.doc, baseSheet);

const produceArrow = arrows.find(
  (arrow) =>
    arrow.from.type === '配方' &&
    arrow.from.name === '铁矿开采' &&
    arrow.to.type === '物品' &&
    arrow.to.name === '铁矿石',
);
const consumeArrow = arrows.find(
  (arrow) =>
    arrow.from.type === '物品' &&
    arrow.from.name === '铁矿石' &&
    arrow.to.type === '配方' &&
    arrow.to.name === '铁板熔炼' &&
    arrow.field === '原料',
);
const genericArrow = arrows.find((arrow) => arrow.kind !== 'dict-key');
const buildArrow = arrows.find(
  (arrow) =>
    arrow.from.type === '配方' &&
    arrow.from.name === '铁矿开采' &&
    arrow.to.type === '建筑' &&
    arrow.to.name === '采矿机' &&
    arrow.field === '生产建筑',
);

assert.ok(produceArrow, '示例工程应存在 铁矿开采 → 铁矿石 的产物连线');
assert.ok(consumeArrow, '示例工程应存在 铁矿石 → 铁板熔炼 的原料连线');
assert.ok(genericArrow, '示例工程应存在通用字段引用连线');
assert.ok(buildArrow, '示例工程应存在 铁矿开采 → 采矿机 的生产建筑连线');

/* ── 1. 调色板 / 展示语义 ─────────────────────────────────── */

check('itemColor：旧版 FNV 调色板、固定顺序、空名中性色', () => {
  assert.deepEqual(
    [...edgeMod.ITEM_COLORS],
    [
      '#7dd3fc',
      '#ffc66d',
      '#f5a3c7',
      '#b7a4ff',
      '#72e0bd',
      '#ffa184',
      '#e3e27c',
      '#8fb2ff',
      '#ff9bd2',
      '#75d6d0',
    ],
  );
  assert.equal(edgeMod.itemColor(''), '#7b8496');
  assert.equal(edgeMod.itemColor('   '), '#7b8496');
  // 固定 fixture：由旧实现 .tmp/hist-26/src__lib__model.ts 的 itemColor 直接算出的期望值，
  // 不在测试里复制哈希公式自证。
  const fixtures = {
    铁矿石: '#72e0bd',
    铁板: '#ffc66d',
    铜线: '#7dd3fc',
    煤炭: '#f5a3c7',
    齿轮: '#ff9bd2',
    电路板: '#7dd3fc',
    机械组件: '#b7a4ff',
    采矿机: '#ffc66d',
    A: '#72e0bd',
    'Item With Space': '#72e0bd',
  };
  for (const [name, expected] of Object.entries(fixtures)) {
    assert.equal(edgeMod.itemColor(name), expected, `颜色应匹配旧实现 fixture：${name}`);
  }
  assert.equal(edgeMod.itemColor(' 铁矿石 '), '#72e0bd', '取色前应 trim');
});

check('formatEdgeNumber：最多两位小数并去尾零', () => {
  assert.equal(edgeMod.formatEdgeNumber(30), '30');
  assert.equal(edgeMod.formatEdgeNumber(2.5), '2.5');
  assert.equal(edgeMod.formatEdgeNumber(10 / 3), '3.33');
  assert.equal(edgeMod.formatEdgeNumber(2.675), '2.68');
  assert.equal(edgeMod.formatEdgeNumber(-0), '0');
});

check('describeEdge：产物物料连线（铁矿开采 → 铁矿石）', () => {
  const edge = edgeMod.describeEdge(baseState.doc, produceArrow);
  assert.deepEqual(edge.holder, { type: '配方', name: '铁矿开采' });
  assert.deepEqual(edge.referenced, { type: '物品', name: '铁矿石' });
  assert.equal(edge.color, edgeMod.itemColor('铁矿石'));
  assert.equal(edge.material, true);
  assert.equal(edge.produce, true);
  assert.equal(edge.consume, false);
  assert.equal(edge.amount, 2);
  assert.equal(edge.duration, 4);
  assert.equal(edge.rate, 30);
  assert.equal(edge.batchesPerMinute, 15);
  assert.equal(edge.building, '采矿机');
  assert.equal(edge.labelText, '30/分');
  assert.equal(edge.connectorText, '+30/分');
  assert.equal(edge.labelTitleKey, '{name} · 产出 {rate}/分。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, { name: '铁矿石', rate: '30' });
  assert.deepEqual(edge.labelAriaParams, { name: '铁矿石', label: '30/分' });
  assert.equal(edge.kindLabel, '字典键引用');
});

check('describeEdge：消耗物料连线（铁矿石 → 铁板熔炼）', () => {
  const edge = edgeMod.describeEdge(baseState.doc, consumeArrow);
  assert.deepEqual(edge.holder, { type: '配方', name: '铁板熔炼' });
  assert.deepEqual(edge.referenced, { type: '物品', name: '铁矿石' });
  assert.equal(edge.material, true);
  assert.equal(edge.produce, false);
  assert.equal(edge.consume, true);
  assert.equal(edge.amount, 2);
  assert.equal(edge.duration, 4);
  assert.equal(edge.rate, 30);
  assert.equal(edge.building, '熔炼炉');
  assert.equal(edge.labelText, '×2/批');
  assert.equal(edge.connectorText, '×2/批');
  assert.equal(edge.labelTitleKey, '{name} · 消耗 ×{amount}/批（满速 {rate}/分）。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, { name: '铁矿石', amount: '2', rate: '30' });
});

check('describeEdge：通用引用不误判为物料，颜色按被引用元素名', () => {
  const edge = edgeMod.describeEdge(baseState.doc, genericArrow);
  assert.equal(edge.material, false);
  assert.equal(edge.produce, false);
  assert.equal(edge.consume, false);
  assert.equal(edge.amount, undefined);
  assert.equal(edge.rate, undefined);
  assert.equal(edge.color, edgeMod.itemColor(edge.referenced.name));
  assert.equal(edge.labelText, genericArrow.field);
  assert.equal(edge.connectorText, genericArrow.field);
  assert.equal(edge.labelTitleKey, '{name} · 字段「{field}」引用。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, {
    name: edge.referenced.name,
    field: genericArrow.field,
  });
  assert.ok(edge.kindLabel.length > 0);
});

check('describeEdge：数值字典键以外（dict-key 缺值 / 非数字）不当作物料', () => {
  const makeDoc = (fieldValue, kind = 'dict-key') => {
    const doc = structuredClone(baseState.doc);
    const type = doc.types.find((entry) => entry.name === '配方');
    const element = type.elements['铁矿开采'];
    element.values['产物'] = fieldValue;
    return {
      doc,
      // 这些夹具刻意拆坏 raw 值，不应借用原箭头残留的 ×2 标签回退。
      arrow: { ...produceArrow, kind, label: '' },
    };
  };
  const nonNumeric = makeDoc({ 铁矿石: '2' });
  assert.equal(edgeMod.describeEdge(nonNumeric.doc, nonNumeric.arrow).material, false);
  const missingKey = makeDoc({ 铁矿石: 2 });
  missingKey.arrow = { ...missingKey.arrow, to: { type: '物品', name: '铁矿石' } };
  const edgeNoAmount = edgeMod.describeEdge(
    makeDoc({ 铜矿石: 2 }, 'dict-key').doc,
    makeDoc({ 铜矿石: 2 }, 'dict-key').arrow,
  );
  assert.equal(edgeNoAmount.amount, undefined);
  assert.equal(edgeNoAmount.material, false);
  const listValue = makeDoc([2]);
  assert.equal(edgeMod.describeEdge(listValue.doc, listValue.arrow).material, false);
  const otherKind = makeDoc({ 铁矿石: 2 }, 'enum');
  const edgeOther = edgeMod.describeEdge(otherKind.doc, otherKind.arrow);
  assert.equal(edgeOther.material, false);
  assert.equal(edgeOther.amount, undefined);
});

check('describeEdge：无有效每批耗时则不编造速率，仍保留每批数量', () => {
  const doc = structuredClone(baseState.doc);
  const type = doc.types.find((entry) => entry.name === '配方');
  type.elements['铁矿开采'].values['每批耗时'] = 0;
  const edge = edgeMod.describeEdge(doc, produceArrow);
  assert.equal(edge.material, true);
  assert.equal(edge.amount, 2);
  assert.equal(edge.duration, undefined);
  assert.equal(edge.rate, undefined);
  assert.equal(edge.batchesPerMinute, undefined);
  assert.equal(edge.labelText, '×2/批');
  assert.equal(edge.connectorText, '×2/批', 'produce 无速率时连接器不能拼出 +×2/批');
  assert.equal(edge.labelTitleKey, '{name} · 产出 ×{amount}/批。点击查看连线。');
});

check('describeEdge：多语言字段值按字段定义 + 显示语言解析物料语义', () => {
  const makeLocalizedDoc = (displayLanguage) => {
    const doc = structuredClone(baseState.doc);
    doc.localization = { languages: ['zh', 'en'], displayLanguage };
    const type = doc.types.find((entry) => entry.name === '配方');
    const outputField = type.fields.find((field) => field.name === '产物');
    const durationField = type.fields.find((field) => field.name === '每批耗时');
    const buildingField = type.fields.find((field) => field.name === '生产建筑');
    outputField.localized = true;
    durationField.localized = true;
    buildingField.localized = true;
    const element = type.elements['铁矿开采'];
    element.values['产物'] = { zh: { 铁矿石: 2 }, en: { 铁矿石: 3 } };
    element.values['每批耗时'] = { zh: 4, en: 6 };
    element.values['生产建筑'] = { zh: '采矿机', en: '采矿机' };
    return doc;
  };
  const zhEdge = edgeMod.describeEdge(makeLocalizedDoc('zh'), produceArrow);
  assert.equal(zhEdge.material, true);
  assert.equal(zhEdge.produce, true);
  assert.equal(zhEdge.amount, 2);
  assert.equal(zhEdge.duration, 4);
  assert.equal(zhEdge.rate, 30);
  assert.equal(zhEdge.building, '采矿机');
  assert.equal(zhEdge.labelText, '30/分');
  assert.equal(zhEdge.labelTitleParams.rate, '30');
  const enEdge = edgeMod.describeEdge(makeLocalizedDoc('en'), produceArrow);
  assert.equal(enEdge.material, true);
  assert.equal(enEdge.amount, 3);
  assert.equal(enEdge.duration, 6);
  assert.equal(enEdge.rate, 30);
  assert.equal(enEdge.building, '采矿机');
  assert.equal(enEdge.labelText, '30/分');
  // 消耗方向的本地化字典值同样识别。
  const doc = makeLocalizedDoc('zh');
  const targetType = doc.types.find((entry) => entry.name === '配方');
  const element = targetType.elements['铁板熔炼'];
  element.values['原料'] = { zh: { 铁矿石: 2 }, en: { 铁矿石: 2 } };
  element.values['每批耗时'] = { zh: 4, en: 4 };
  element.values['生产建筑'] = { zh: '熔炼炉', en: '熔炼炉' };
  const consume = edgeMod.describeEdge(doc, consumeArrow);
  assert.equal(consume.material, true);
  assert.equal(consume.consume, true);
  assert.equal(consume.amount, 2);
  assert.equal(consume.rate, 30);
  assert.equal(consume.building, '熔炼炉');
  assert.equal(consume.labelText, '×2/批');
  assert.equal(consume.connectorText, '×2/批');
});

check('describeEdge：raw 不可解析时回退 arrow.label 的 ×N 作为数量', () => {
  const doc = structuredClone(baseState.doc);
  // 字段未声明 localized，但 raw 仍是语言映射：无法按字段解析 → 回退标签数量。
  const type = doc.types.find((entry) => entry.name === '配方');
  type.elements['铁矿开采'].values['产物'] = { zh: { 铁矿石: 3 }, en: { 铁矿石: 3 } };
  type.elements['铁矿开采'].values['每批耗时'] = 0;
  const fallbackArrow = { ...produceArrow, label: '×3' };
  const edge = edgeMod.describeEdge(doc, fallbackArrow);
  assert.equal(edge.material, true);
  assert.equal(edge.amount, 3);
  assert.equal(edge.duration, undefined);
  assert.equal(edge.rate, undefined);
  assert.equal(edge.labelText, '×3/批');
  assert.equal(edge.connectorText, '×3/批');
  assert.equal(edge.labelTitleKey, '{name} · 产出 ×{amount}/批。点击查看连线。');
});

check('describeEdge：amount 为 0 / 负数 / 非有限值时走通用引用；极端速率不溢出', () => {
  const docWith = (rawValue, label, durationValue = 4) => {
    const doc = structuredClone(baseState.doc);
    const type = doc.types.find((entry) => entry.name === '配方');
    type.elements['铁矿开采'].values['产物'] = { 铁矿石: rawValue };
    type.elements['铁矿开采'].values['每批耗时'] = durationValue;
    return { doc, arrow: { ...produceArrow, label } };
  };
  for (const [value, label] of [
    [0, '×0'],
    [-2, '×-2'],
    [Number.NaN, ''],
    [Number.POSITIVE_INFINITY, ''],
    [Number.NEGATIVE_INFINITY, ''],
  ]) {
    const { doc, arrow } = docWith(value, label);
    const edge = edgeMod.describeEdge(doc, arrow);
    assert.equal(edge.material, false, `amount=${String(value)} 不应被当作物料`);
    assert.equal(edge.amount, undefined);
    assert.equal(edge.rate, undefined);
    assert.equal(edge.labelText, '产物');
    assert.equal(edge.connectorText, '产物', `amount=${String(value)} 的通用连接器不能再显示 ${label}`);
    assert.ok(!edge.connectorText.includes('×'), '通用连接器不得残留 ×0 / ×-2 等数字标签');
    assert.equal(edge.labelTitleKey, '{name} · 字段「{field}」引用。点击查看连线。');
  }
  // 溢出：amount 有限正数、duration 有限正数，但 rate = Infinity → undefined，
  // produce 标签 / 连接器 / hero 均回退每批数量且不出现 Infinity。
  const { doc, arrow } = docWith(1e308, '', 1e-4);
  const edge = edgeMod.describeEdge(doc, arrow);
  assert.equal(edge.material, true);
  assert.equal(edge.amount, 1e308);
  assert.equal(edge.rate, undefined, '溢出的 rate 必须置 undefined');
  assert.equal(edge.labelText, '×1e+308/批');
  assert.equal(edge.connectorText, '×1e+308/批');
  assert.equal(edge.labelTitleKey, '{name} · 产出 ×{amount}/批。点击查看连线。');
  assert.equal(edge.labelTitleParams.amount, '1e+308');
  assert.ok(!edge.labelText.includes('Infinity') && !edge.labelText.includes('—'));
  // 极小耗时导致 batchesPerMinute 溢出时也不产生 Infinity/— 速率。
  const extreme = docWith(1, '', 1e-308);
  const extremeEdge = edgeMod.describeEdge(extreme.doc, extreme.arrow);
  assert.equal(extremeEdge.rate, undefined);
  assert.equal(extremeEdge.batchesPerMinute, undefined);
  assert.equal(extremeEdge.labelText, '×1/批');
  assert.equal(extremeEdge.connectorText, '×1/批');
});

/* ── 2. 自由出入点几何 ─────────────────────────────────────── */

const fromRect = { x: 0, y: 0, w: 216, h: 60 };
const toRect = { x: 400, y: 10, w: 216, h: 38 };

check('nearestAnchorOnRect：四边吸附 / 局部坐标 / 距角至少 14px', () => {
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: -20, y: 30 }), {
    x: 0,
    y: 30,
    side: 'left',
  });
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: 230, y: 25 }), {
    x: 216,
    y: 25,
    side: 'right',
  });
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: 100, y: -10 }), {
    x: 100,
    y: 0,
    side: 'top',
  });
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: 100, y: 90 }), {
    x: 100,
    y: 60,
    side: 'bottom',
  });
  // 距角不足 14px 时沿边向内缩到 14px。
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: -3, y: -3 }), {
    x: 0,
    y: 14,
    side: 'left',
  });
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: 100, y: -5 }), {
    x: 100,
    y: 0,
    side: 'top',
  });
  assert.deepEqual(geometryMod.nearestAnchorOnRect(fromRect, { x: 211, y: -5 }), {
    x: 202,
    y: 0,
    side: 'top',
  });
  // 卡片外部远处先 clamp 到矩形内，再吸附。
  const farRight = geometryMod.nearestAnchorOnRect(toRect, { x: 9999, y: 9999 });
  // 右下角同时贴 right / bottom 时按旧候选顺序取 right；y 夹到距角 14px 内。
  assert.equal(farRight.side, 'right');
  assert.equal(farRight.x, 216);
  assert.equal(farRight.y, 24);
});

check('computeArrowGeometry：默认分支（无锚点 / 双向 ±18）保持原输出并带旧尺寸箭头', () => {
  const plain = geometryMod.computeArrowGeometry(fromRect, toRect, 0);
  const offset = geometryMod.computeArrowGeometry(fromRect, toRect, 18);
  assert.notEqual(plain.path, offset.path, '±18 仍应让双向连线分居');
  assert.equal((plain.path.match(/C/g) || []).length, 1);
  const pairs = plain.arrowPoints.split(' ').map((pair) => pair.split(',').map(Number));
  assert.equal(pairs.length, 3);
  assert.ok(pairs.flat().every(Number.isFinite));
  assert.ok(plain.path.length > 10);
  // 默认终点与箭头 tip 同为终点，箭头长 8 / 半宽 4.2（随世界缩放）。
  const tip = pairs[0];
  const baseMid = [(pairs[1][0] + pairs[2][0]) / 2, (pairs[1][1] + pairs[2][1]) / 2];
  const headLength = Math.hypot(baseMid[0] - tip[0], baseMid[1] - tip[1]);
  const halfWidth = Math.hypot(pairs[1][0] - pairs[2][0], pairs[1][1] - pairs[2][1]) / 2;
  assert.ok(Math.abs(headLength - 8) < 0.05, `默认箭头长度应约 8，实际 ${headLength}`);
  assert.ok(Math.abs(halfWidth - 4.2) < 0.05, `默认箭头半宽应约 4.2，实际 ${halfWidth}`);
});

check('computeArrowGeometry：自定义两端锚点走旧式曲线，path 终点退 20px、tip 退 10px', () => {
  const source = { x: 0, y: 30, side: 'left' };
  const target = { x: 216, y: 19, side: 'right' };
  const geometry = geometryMod.computeArrowGeometry(fromRect, toRect, 0, { source, target });
  assert.deepEqual(geometry.start, { x: 0, y: 30 });
  assert.deepEqual(geometry.end, { x: 616, y: 29 });
  assert.ok(geometry.path.length > 10);
  // 终点方向从右侧切入：路径终点 / 箭头 tip 应分别比锚点向左退 20 / 10。
  const pathNumbers = geometry.path.match(/-?\d+(?:\.\d+)?/g).map(Number);
  const pathEndX = pathNumbers[pathNumbers.length - 2];
  const pathEndY = pathNumbers[pathNumbers.length - 1];
  assert.ok(Math.abs(pathEndX - (616 - 20 * Math.cos(geometry.endAngle))) < 0.1);
  assert.ok(Math.abs(pathEndY - (29 - 20 * Math.sin(geometry.endAngle))) < 0.1);
  const tip = geometry.arrowPoints.split(' ')[0].split(',').map(Number);
  assert.ok(Math.abs(tip[0] - (616 - 10 * Math.cos(geometry.endAngle))) < 0.1);
  assert.ok(Math.abs(tip[1] - (29 - 10 * Math.sin(geometry.endAngle))) < 0.1);
  // 与默认路径明显不同。
  const plain = geometryMod.computeArrowGeometry(fromRect, toRect, 18);
  assert.notEqual(geometry.path, plain.path);
  assert.notEqual(geometry.arrowPoints, plain.arrowPoints);
  assert.notDeepEqual(geometry.mid, plain.mid);
});

check('computeArrowGeometry：只有一个自定义锚点时另一端按中心射线补齐', () => {
  const geometry = geometryMod.computeArrowGeometry(fromRect, toRect, 18, {
    source: { x: 0, y: 10, side: 'left' },
  });
  assert.deepEqual(geometry.start, { x: 0, y: 10 });
  // 缺省 target：指向矩形中心射线的左边界（与 source 的上下位置无关）。
  assert.equal(geometry.end.x, toRect.x);
  assert.ok(geometry.end.y >= toRect.y + 14 - 1e-6 && geometry.end.y <= toRect.y + toRect.h - 14 + 1e-6);
  // 无锚点走默认分支时，传 routingOffset 会改变路径；有显式锚点时不做 ±18。
  const anchored = geometryMod.computeArrowGeometry(fromRect, toRect, 0, {
    source: { x: 0, y: 10, side: 'left' },
  });
  assert.equal(geometry.path, anchored.path);
});

/* ── 3. 锚点持久化 / reconcile / 删除清理 ──────────────────── */

const sourceAnchor = { x: 0, y: 30, side: 'left' };
const targetAnchor = { x: 216, y: 19, side: 'right' };

check('moveArrowAnchor：只改当前页 arrowAnchors，不改 doc/业务值；无变化返回原 state', () => {
  const moved = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  assert.notEqual(moved, baseState);
  assert.equal(moved.doc, baseState.doc);
  assert.deepEqual(moved.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor },
  });
  assert.equal(moved.layout.sheets[1].arrowAnchors, undefined);
  assert.equal(baseState.layout.sheets[0].arrowAnchors, undefined, '原 state 不应被修改');

  const both = documentMod.moveArrowAnchor(moved, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  assert.deepEqual(both.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor, target: targetAnchor },
  });
  const again = documentMod.moveArrowAnchor(both, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  assert.equal(again, both, '相同锚点应无变化');
  const invalid = documentMod.moveArrowAnchor(
    both,
    baseSheet.id,
    produceArrow.id,
    'source',
    { x: Number.NaN, y: 1, side: 'left' },
  );
  assert.equal(invalid, both, '非法锚点应被忽略');
  const rounded = documentMod.moveArrowAnchor(
    moved,
    baseSheet.id,
    produceArrow.id,
    'source',
    { x: 30.5678, y: 0, side: 'top' },
  );
  assert.deepEqual(rounded.layout.sheets[0].arrowAnchors[produceArrow.id].source, {
    x: 30.57,
    y: 0,
    side: 'top',
  });
});

check('EditorController：锚点拖动 transient 松手合并一步撤销 / 重做', () => {
  const controller = new EditorController(baseState);
  controller.beginTransient();
  const mid = documentMod.moveArrowAnchor(
    controller.getSnapshot(),
    baseSheet.id,
    produceArrow.id,
    'source',
    { x: 0, y: 20, side: 'left' },
  );
  controller.setTransient(mid);
  const final = documentMod.moveArrowAnchor(
    controller.getSnapshot(),
    baseSheet.id,
    produceArrow.id,
    'source',
    sourceAnchor,
  );
  controller.setTransient(final);
  controller.endTransient();
  assert.equal(controller.getSnapshot().layout.sheets[0].arrowAnchors[produceArrow.id].source.y, 30);
  assert.equal(controller.canUndo, true);
  controller.undo();
  assert.equal(controller.getSnapshot().layout.sheets[0].arrowAnchors, undefined);
  controller.redo();
  assert.deepEqual(controller.getSnapshot().layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor },
  });
});

check('serialize / parse：arrowAnchors 仅非空时写回对应标签页，往返保持', () => {
  const cleanText = serializeMod.serializeProject(baseState, baseView, true);
  const cleanRaw = JSON.parse(cleanText);
  assert.ok(
    cleanRaw.editor.sheets.every((sheet) => !Object.prototype.hasOwnProperty.call(sheet, 'arrowAnchors')),
    '默认无锚点不应输出 arrowAnchors',
  );
  const moved = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  const withTarget = documentMod.moveArrowAnchor(moved, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  const text = serializeMod.serializeProject(withTarget, baseView, true);
  const raw = JSON.parse(text);
  assert.deepEqual(raw.editor.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor, target: targetAnchor },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(raw.editor.sheets[1], 'arrowAnchors'), false);
  const parsed = serializeMod.parseProjectText(text);
  assert.deepEqual(parsed.snapshot.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor, target: targetAnchor },
  });
  // 解析后的再次导出应字节级稳定。
  assert.equal(serializeMod.serializeProject(parsed.snapshot, parsed.view, true), text);
});

check('parseProject：非法 arrowAnchors 结构报 badProject，合法保留', () => {
  const valid = JSON.parse(serializeMod.serializeProject(baseState, baseView, true));
  const validSheet = valid.editor.sheets[0];
  validSheet.arrowAnchors = { [produceArrow.id]: { source: sourceAnchor } };
  const parsed = serializeMod.parseProjectText(JSON.stringify(valid));
  assert.deepEqual(parsed.snapshot.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor },
  });

  const cases = [
    { label: 'arrowAnchors 为数组', value: [] },
    { label: 'arrowAnchors 为 null', value: null },
    { label: '锚点对不是对象', value: { [produceArrow.id]: 'left' } },
    { label: '空 pair', value: { [produceArrow.id]: {} } },
    {
      label: 'pair 含未知键',
      value: { [produceArrow.id]: { source: sourceAnchor, extra: targetAnchor } },
    },
    {
      label: 'anchor 为空对象',
      value: { [produceArrow.id]: { source: {} } },
    },
    {
      label: 'anchor 为 null',
      value: { [produceArrow.id]: { source: null } },
    },
    {
      label: 'anchor 显式 undefined',
      value: { [produceArrow.id]: { source: undefined } },
    },
    {
      label: 'anchor 为数组',
      value: { [produceArrow.id]: { source: [0, 10, 'left'] } },
    },
    {
      label: 'anchor 含额外键',
      value: { [produceArrow.id]: { source: { x: 0, y: 10, side: 'left', extra: 1 } } },
    },
    {
      label: 'anchor 缺少 y',
      value: { [produceArrow.id]: { source: { x: 0, side: 'left' } } },
    },
    {
      label: 'side 非法',
      value: { [produceArrow.id]: { source: { x: 0, y: 10, side: 'diagonal' } } },
    },
    {
      label: 'x 不是数字',
      value: { [produceArrow.id]: { source: { x: '0', y: 10, side: 'left' } } },
    },
    {
      label: 'y 非有限',
      value: { [produceArrow.id]: { source: { x: 0, y: Number.MAX_VALUE * 2, side: 'left' } } },
    },
    {
      label: 'x 为负',
      value: { [produceArrow.id]: { source: { x: -1, y: 10, side: 'right' } } },
    },
    {
      label: 'y 为负',
      value: { [produceArrow.id]: { source: { x: 10, y: -1, side: 'bottom' } } },
    },
    {
      label: 'x 超过卡片最大宽度 720',
      value: { [produceArrow.id]: { source: { x: 721, y: 10, side: 'right' } } },
    },
    {
      label: 'y 超过卡片最大高度 900',
      value: { [produceArrow.id]: { target: { x: 10, y: 901, side: 'bottom' } } },
    },
    {
      label: '越界巨大坐标（防飞线）',
      value: {
        [produceArrow.id]: { source: { x: 999999, y: -888888, side: 'right' } },
      },
    },
    {
      label: 'top 但 y !== 0',
      value: { [produceArrow.id]: { source: { x: 10, y: 5, side: 'top' } } },
    },
    {
      label: 'left 但 x !== 0',
      value: { [produceArrow.id]: { source: { x: 5, y: 10, side: 'left' } } },
    },
    {
      label: 'bottom 但 y === 0',
      value: { [produceArrow.id]: { source: { x: 10, y: 0, side: 'bottom' } } },
    },
    {
      label: 'right 但 x === 0',
      value: { [produceArrow.id]: { source: { x: 0, y: 10, side: 'right' } } },
    },
  ];
  for (const entry of cases) {
    const broken = JSON.parse(serializeMod.serializeProject(baseState, baseView, true));
    broken.editor.sheets[0].arrowAnchors = entry.value;
    assert.throws(
      () => serializeMod.parseProjectText(JSON.stringify(broken)),
      (error) => error instanceof Error && error.message.includes('arrowAnchors'),
      `应拒绝：${entry.label}`,
    );
  }
});

check('reconcileEditor：过滤非法 / 空锚点，清理空对象，无变化保持同一 state', () => {
  const singleSheetBase = {
    ...baseState,
    layout: { ...baseState.layout, sheets: [baseState.layout.sheets[0]] },
  };
  const dirty = {
    ...singleSheetBase,
    layout: {
      ...singleSheetBase.layout,
      sheets: singleSheetBase.layout.sheets.map((sheet, index) =>
        index === 0
          ? {
              ...sheet,
              arrowAnchors: {
                [produceArrow.id]: {
                  source: sourceAnchor,
                  target: { x: 10, y: 20, side: 'diagonal' },
                },
                [consumeArrow.id]: { target: targetAnchor, source: { x: 'bad', y: 1, side: 'top' } },
                empty: {},
                notObject: 'nope',
                infinite: { source: { x: Infinity, y: 2, side: 'top' } },
              },
            }
          : sheet,
      ),
    },
  };
  const reconciled = documentMod.reconcileEditor(dirty);
  assert.deepEqual(reconciled.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor },
    [consumeArrow.id]: { target: targetAnchor },
  });
  // 已是规范形态：再次 reconcile 保留同一 arrowAnchors 对象引用（锚点不产生抖动）。
  const reReconciled = documentMod.reconcileEditor(reconciled);
  assert.equal(reReconciled.layout.sheets[0].arrowAnchors, reconciled.layout.sheets[0].arrowAnchors);
  // 全空 / 全非法锚点对象被整体移除，不写空对象。
  const emptyState = {
    ...singleSheetBase,
    layout: {
      ...singleSheetBase.layout,
      sheets: singleSheetBase.layout.sheets.map((sheet, index) =>
        index === 0 ? { ...sheet, arrowAnchors: { empty: {}, bad: { source: { x: 1, y: 2, side: 'up' } } } } : sheet,
      ),
    },
  };
  const cleaned = documentMod.reconcileEditor(emptyState);
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned.layout.sheets[0], 'arrowAnchors'), false);
});

check('removeReferenceArrow：只移除对应引用值，并清理各页同 id 锚点', () => {
  const sheet2Id = baseState.layout.sheets[1].id;
  let withAnchors = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  withAnchors = documentMod.moveArrowAnchor(withAnchors, sheet2Id, produceArrow.id, 'target', targetAnchor);
  assert.ok(withAnchors.layout.sheets[0].arrowAnchors[produceArrow.id]);
  assert.ok(withAnchors.layout.sheets[1].arrowAnchors[produceArrow.id]);

  const result = documentMod.removeReferenceArrow(withAnchors, produceArrow);
  const next = result.state;
  assert.equal(Object.prototype.hasOwnProperty.call(next.layout.sheets[0], 'arrowAnchors'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(next.layout.sheets[1], 'arrowAnchors'), false);
  const recipe = next.doc.types
    .find((type) => type.name === '配方')
    .elements['铁矿开采'];
  assert.equal(Object.prototype.hasOwnProperty.call(recipe.values['产物'], '铁矿石'), false);
  assert.ok(
    !geometryMod.sheetArrows(next.doc, next.layout.sheets[0]).some((arrow) => arrow.id === produceArrow.id),
  );
  // 卡片 / 元素数量保持不变。
  assert.equal(next.doc.types.find((type) => type.name === '物品').elements['铁矿石'] !== undefined, true);
});

check('reconcileEditor：按实际卡片 rect 吸附夹紧超大锚点，并剪掉非法 / 无引用锚点', () => {
  const singleSheetBase = {
    ...baseState,
    layout: { ...baseState.layout, sheets: [baseState.layout.sheets[0]] },
  };
  const sheet = singleSheetBase.layout.sheets[0];
  const recipeType = baseState.doc.types.find((type) => type.name === '配方');
  const itemType = baseState.doc.types.find((type) => type.name === '物品');
  const recipeRect = geometryMod.elementRect(sheet, recipeType, '铁矿开采');
  const itemRect = geometryMod.elementRect(sheet, itemType, '铁矿石');
  assert.ok(recipeRect && itemRect);
  const dirty = {
    ...singleSheetBase,
    layout: {
      ...singleSheetBase.layout,
      sheets: [
        {
          ...sheet,
          arrowAnchors: {
            [produceArrow.id]: {
              // 形状合法（在卡片最大 720×900 范围内），但超出这两张卡片的实际尺寸。
              source: { x: 700, y: 500, side: 'right' },
              target: { x: 500, y: 800, side: 'bottom' },
            },
            [buildArrow.id]: {
              // 超出卡片最大允许范围：直接当作非法锚点丢弃。
              source: { x: 999999, y: -888888, side: 'right' },
            },
            'stale\u0000>stale\u0000': {
              source: { x: 0, y: 20, side: 'left' },
            },
          },
        },
      ],
    },
  };
  const out = documentMod.reconcileEditor(dirty);
  const anchors = out.layout.sheets[0].arrowAnchors;
  assert.ok(anchors);
  assert.equal(anchors[buildArrow.id], undefined, '越界锚点应被丢弃');
  assert.equal(anchors['stale\u0000>stale\u0000'], undefined, '无逻辑引用的 stale 锚点应被剪掉');
  assert.deepEqual(anchors[produceArrow.id], {
    source: { x: recipeRect.w, y: recipeRect.h - 14, side: 'right' },
    target: { x: itemRect.w - 14, y: itemRect.h, side: 'bottom' },
  });
  const geometry = geometryMod.computeArrowGeometry(recipeRect, itemRect, 0, anchors[produceArrow.id]);
  assert.ok(geometry.start.x <= recipeRect.x + recipeRect.w);
  assert.ok(geometry.start.y >= recipeRect.y && geometry.start.y <= recipeRect.y + recipeRect.h);
  assert.ok(geometry.end.x >= itemRect.x && geometry.end.x <= itemRect.x + itemRect.w);
  assert.ok(geometry.end.y <= itemRect.y + itemRect.h);
  // 序列化与 reconcile 一致：越界值不再输出，夹紧后的值保持。
  const serialized = JSON.parse(serializeMod.serializeProject(out, baseView, true));
  assert.deepEqual(serialized.editor.sheets[0].arrowAnchors, {
    [produceArrow.id]: anchors[produceArrow.id],
  });
});

check('reconcileEditor：隐藏元素 / 类型时逻辑引用仍存在，锚点必须保留', () => {
  let state = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  state = documentMod.moveArrowAnchor(state, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  const sheet0 = state.layout.sheets[0];
  const hiddenElement = {
    ...state,
    layout: {
      ...state.layout,
      sheets: state.layout.sheets.map((sheet, index) =>
        index === 0
          ? {
              ...sheet,
              visible: {
                ...sheet.visible,
                物品: sheet.visible['物品'].filter((name) => name !== '铁矿石'),
              },
            }
          : sheet,
      ),
    },
  };
  assert.ok(
    !geometryMod.sheetArrows(hiddenElement.doc, hiddenElement.layout.sheets[0]).some(
      (arrow) => arrow.id === produceArrow.id,
    ),
  );
  const reconciledElement = documentMod.reconcileEditor(hiddenElement);
  assert.deepEqual(reconciledElement.layout.sheets[0].arrowAnchors?.[produceArrow.id], {
    source: sourceAnchor,
    target: targetAnchor,
  });
  const hiddenType = {
    ...state,
    layout: {
      ...state.layout,
      sheets: state.layout.sheets.map((sheet, index) =>
        index === 0 ? { ...sheet, hiddenTypes: [...sheet.hiddenTypes, '物品'] } : sheet,
      ),
    },
  };
  const reconciledType = documentMod.reconcileEditor(hiddenType);
  assert.deepEqual(reconciledType.layout.sheets[0].arrowAnchors?.[produceArrow.id], {
    source: sourceAnchor,
    target: targetAnchor,
  });
  // 原 state 未被修改（无意外共享变更）。
  assert.ok(sheet0.arrowAnchors?.[produceArrow.id]);
});

check('renameElement：锚点 arrow id 随元素改名迁移，跨页保留且旧 key 不残留', () => {
  const sheet2Id = baseState.layout.sheets[1].id;
  let state = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  state = documentMod.moveArrowAnchor(state, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  state = documentMod.moveArrowAnchor(state, sheet2Id, produceArrow.id, 'source', {
    x: 0,
    y: 24,
    side: 'left',
  });
  const { state: renamed } = documentMod.renameElement(state, '物品', '铁矿石', '铁矿石改');
  const sheet = renamed.layout.sheets[0];
  const newArrow = geometryMod
    .sheetArrows(renamed.doc, sheet)
    .find(
      (arrow) =>
        arrow.from.type === '配方' &&
        arrow.from.name === '铁矿开采' &&
        arrow.to.type === '物品' &&
        arrow.to.name === '铁矿石改' &&
        arrow.field === '产物',
    );
  assert.ok(newArrow, '改名后应存在新的逻辑箭头');
  assert.equal(sheet.arrowAnchors?.[produceArrow.id], undefined, '旧 arrow id 不应残留');
  assert.deepEqual(sheet.arrowAnchors?.[newArrow.id], {
    source: sourceAnchor,
    target: targetAnchor,
  });
  assert.equal(Object.keys(sheet.arrowAnchors ?? {}).length, 1);
  const sheet2 = renamed.layout.sheets[1];
  assert.equal(sheet2.arrowAnchors?.[produceArrow.id], undefined);
  assert.deepEqual(sheet2.arrowAnchors?.[newArrow.id], {
    source: { x: 0, y: 24, side: 'left' },
  });
  // 迁移发生在 reconcile 剪枝前：再 reconcile 后仍保留。
  const stable = documentMod.reconcileEditor(renamed);
  assert.deepEqual(stable.layout.sheets[0].arrowAnchors?.[newArrow.id], {
    source: sourceAnchor,
    target: targetAnchor,
  });
});

check('updateEnumType：类型改名迁移 arrow id 中的类型名并保留锚点；方向变化剪掉旧 key', () => {
  const buildingType = baseState.doc.types.find((type) => type.name === '建筑');
  const recipeType = baseState.doc.types.find((type) => type.name === '配方');
  assert.ok(buildingType && recipeType);
  let state = documentMod.moveArrowAnchor(baseState, baseSheet.id, buildArrow.id, 'source', {
    x: 216,
    y: 30,
    side: 'right',
  });
  state = documentMod.moveArrowAnchor(state, baseSheet.id, buildArrow.id, 'target', {
    x: 0,
    y: 20,
    side: 'left',
  });
  const renameMeta = {
    name: '设施',
    primary: buildingType.primary,
    fields: buildingType.fields,
    cardFields: buildingType.cardFields,
    ...(buildingType.icon ? { icon: buildingType.icon } : {}),
    ...(buildingType.cardStyle ? { cardStyle: buildingType.cardStyle } : {}),
  };
  const renamed = documentMod.updateEnumType(state, '建筑', renameMeta).state;
  const renamedArrows = geometryMod.sheetArrows(renamed.doc, renamed.layout.sheets[0]);
  const renamedArrow = renamedArrows.find(
    (arrow) =>
      arrow.from.type === '配方' &&
      arrow.from.name === '铁矿开采' &&
      arrow.to.type === '设施' &&
      arrow.to.name === '采矿机' &&
      arrow.field === '生产建筑',
  );
  assert.ok(renamedArrow, '类型改名后应存在新 arrow id');
  assert.equal(renamed.layout.sheets[0].arrowAnchors?.[buildArrow.id], undefined);
  assert.deepEqual(renamed.layout.sheets[0].arrowAnchors?.[renamedArrow.id], {
    source: { x: 216, y: 30, side: 'right' },
    target: { x: 0, y: 20, side: 'left' },
  });

  // 修改字段方向：视觉箭头颠倒产生新 id；旧 key 由 reconcile 剪掉，不留错 key。
  const reverseMeta = {
    name: '配方',
    primary: recipeType.primary,
    fields: recipeType.fields.map((field) =>
      field.name === '生产建筑' ? { ...field, direction: 'in' } : field,
    ),
    cardFields: recipeType.cardFields,
    ...(recipeType.icon ? { icon: recipeType.icon } : {}),
    ...(recipeType.cardStyle ? { cardStyle: recipeType.cardStyle } : {}),
  };
  const reversed = documentMod.updateEnumType(state, '配方', reverseMeta).state;
  assert.equal(reversed.layout.sheets[0].arrowAnchors?.[buildArrow.id], undefined);
  assert.equal(reversed.layout.sheets[0].arrowAnchors, undefined);
  const reversedArrow = geometryMod
    .sheetArrows(reversed.doc, reversed.layout.sheets[0])
    .find(
      (arrow) =>
        arrow.from.type === '建筑' &&
        arrow.from.name === '采矿机' &&
        arrow.to.type === '配方' &&
        arrow.to.name === '铁矿开采' &&
        arrow.field === '生产建筑',
    );
  assert.ok(reversedArrow, '方向反转后应产生新视觉方向的箭头');
});

check('引用清除 / 删除元素后陈旧锚点被 reconcile 剪掉，重写同一引用不复活旧锚点', () => {
  let state = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  state = documentMod.moveArrowAnchor(state, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  const cleared = documentMod.setFieldValue(
    state,
    { type: '配方', name: '铁矿开采' },
    '产物',
    {},
  ).state;
  assert.equal(cleared.layout.sheets[0].arrowAnchors, undefined);
  assert.ok(
    !geometryMod
      .sheetArrows(cleared.doc, cleared.layout.sheets[0])
      .some((arrow) => arrow.id === produceArrow.id),
  );
  const rewritten = documentMod.setFieldValue(
    cleared,
    { type: '配方', name: '铁矿开采' },
    '产物',
    { 铁矿石: 2 },
  ).state;
  const restored = geometryMod
    .sheetArrows(rewritten.doc, rewritten.layout.sheets[0])
    .find(
      (arrow) =>
        arrow.from.name === '铁矿开采' && arrow.field === '产物' && arrow.to.name === '铁矿石',
    );
  assert.ok(restored, '重写同一引用后箭头应重新出现');
  assert.equal(rewritten.layout.sheets[0].arrowAnchors?.[restored.id], undefined);
  assert.equal(rewritten.layout.sheets[0].arrowAnchors, undefined);

  // 删除持有引用的元素：相关引用消失，陈旧锚点同时清理。
  const deleted = documentMod.deleteElement(state, '配方', '铁矿开采').state;
  assert.equal(deleted.layout.sheets[0].arrowAnchors, undefined);
});

check('样式唯一来源：styles.css 无旧 selected 残留，edge.css 使用 token 且无死规则', () => {
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const edgeCss = readFileSync(new URL('../src/loom/components/edge.css', import.meta.url), 'utf8');
  assert.equal(styles.includes('.edge-label.is-selected'), false);
  assert.equal(styles.includes('.edge-label-rate'), false);
  assert.equal(edgeCss.includes('.edge-label-rate'), false);
  assert.equal(edgeCss.includes('.flow-node-stack b'), false);
  const selectedBlock = /\.edge-label\.is-selected\s*\{([^}]*)\}/.exec(edgeCss)?.[1] ?? '';
  assert.ok(selectedBlock.includes('var(--gc-surface-2)'));
  assert.ok(selectedBlock.includes('var(--gc-text-1)'));
  assert.ok(selectedBlock.includes('color-mix'));
});

check('H1：Canvas 键盘监听在模态与设置面板打开时整体让位', () => {
  const canvasSource = readFileSync(
    new URL('../src/loom/components/Canvas.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(
    canvasSource.includes(
      `document.querySelector('[aria-modal="true"], .settings-panel, [data-testid="settings-panel"]')`,
    ),
    'Canvas onKeyDown 入口的模态检测必须同时覆盖 aria-modal 与 .settings-panel',
  );
});

/* ── 4. i18n 新文案齐备 ────────────────────────────────────── */

check('新增连线文案在英 / 日 / 西翻译表全部存在且非空', () => {
  const keys = [
    '产出连线 · 满速 {rate} / 分',
    '产出连线 · 每批 ×{amount}',
    '消耗连线 · 满速 {rate} / 分',
    '消耗连线 · 每批 ×{amount}',
    '{kind} · 字段「{field}」',
    '字典键引用',
    '字典值引用',
    '数组元素引用',
    '字段引用',
    '上游 · 产出配方',
    '上游 · 物品卡片',
    '下游 · 物品卡片',
    '下游 · 使用配方',
    '上游 · 引用方卡片',
    '上游 · 被引用卡片',
    '下游 · 被引用卡片',
    '下游 · 引用方卡片',
    '{building} · {name} ×{amount} / 批',
    '产出物料',
    '消耗物料',
    '{type} · {role}',
    '{type} · 持有字段「{field}」',
    '{type} · 被字段「{field}」引用',
    '所属配方',
    '生产建筑',
    '每批产出',
    '每批消耗',
    '配方满速节拍',
    '引用方',
    '被引用方',
    '引用字段',
    '引用方式',
    '{amount} {name} / 批',
    '{rate} 批/分',
    '连线详情',
    '关闭连线详情',
    '连线根据配方里的原料与产物自动生成；修改对应字段里的引用值就会同步增删。拖动连线两端的圆点，可以沿卡片的四边自由调整出入点。',
    '连线根据卡片字段里的引用自动生成；修改字段里的引用值就会同步增删。拖动连线两端的圆点，可以沿卡片的四边自由调整出入点。',
    '删除连线只会移除对应字段里的引用值，不会删除卡片。',
    '{name} · 产出 {rate}/分。点击查看连线。',
    '{name} · 产出 ×{amount}/批。点击查看连线。',
    '{name} · 消耗 ×{amount}/批（满速 {rate}/分）。点击查看连线。',
    '{name} · 消耗 ×{amount}/批。点击查看连线。',
    '{name} · 字段「{field}」引用。点击查看连线。',
    '{name}：{label}',
    '连线起点：{name}，拖动可移动出入点',
    '连线入点：{name}，拖动可移动出入点',
    '拖动这个出入点，可沿卡片四边自由移动',
    'MATERIAL LINK',
    'REFERENCE LINK',
  ];
  for (const [locale, dict] of [
    ['en', en],
    ['ja', ja],
    ['es', es],
  ]) {
    for (const key of keys) {
      assert.equal(typeof dict[key], 'string', `${locale} 缺少翻译：${key}`);
      assert.ok(dict[key].trim().length > 0, `${locale} 翻译为空：${key}`);
    }
  }
});

check('locale 文件无重复键（新增翻译未覆盖既有键）', () => {
  for (const file of ['en.ts', 'ja.ts', 'es.ts']) {
    const text = readFileSync(new URL(`../src/loom/i18n/locales/${file}`, import.meta.url), 'utf8');
    const keys = [...text.matchAll(/^  '([^']+)':/gm)].map((match) => match[1]);
    const seen = new Set();
    const duplicates = keys.filter((key) => {
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    });
    assert.deepEqual(duplicates, [], `${file} 存在重复键`);
  }
});

/* ── 汇总 ─────────────────────────────────────────────────── */

const failed = results.filter((entry) => !entry.ok);
for (const entry of results) {
  if (entry.ok) console.log(`  ✓ ${entry.name}`);
}
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
if (failed.length > 0) process.exit(1);
