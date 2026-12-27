#!/usr/bin/env node
/**
 * 恢复旧版连线皮肤 + 只读「连线详情」右栏 · 纯模型回归。
 *
 * 不启动浏览器 / Electron：用 jiti 直接加载 src/loom 下的 TS 模块，覆盖：
 *  - itemColor 旧哈希调色板；describeEdge 的数值字典键 / 通用语义（全类型泛化、无速度计算）；
 *  - nearestAnchorOnRect 四边吸附与 14px 内缩；
 *  - computeArrowGeometry 默认兼容 + 自由锚点旧式曲线 / 箭头尺寸；
 *  - moveArrowAnchor / resetArrowAnchor / reconcileEditor / serialize / parse 的持久化与容错；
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
const schemaMod = await jiti.import('../src/loom/schema.ts');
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

check('autoElementColor / cardElementColor：自动按元素名哈希，自定义主色覆盖整个类型，非法 / 空回退自动', () => {
  // 共享常量与旧导出同源，不维护两套调色板
  assert.equal(edgeMod.ITEM_COLORS, schemaMod.AUTO_CARD_COLORS);
  assert.equal(edgeMod.itemColor, schemaMod.autoElementColor);
  assert.deepEqual([...schemaMod.AUTO_CARD_COLORS], [...edgeMod.ITEM_COLORS]);
  for (const name of ['铁矿石', '铁板', '铜线', 'A', 'Item With Space', ' 铁矿石 ', '', '   ']) {
    assert.equal(
      schemaMod.autoElementColor(name),
      edgeMod.itemColor(name),
      `自动取色应与旧 itemColor 一致：${name}`,
    );
  }
  assert.equal(schemaMod.autoElementColor(''), '#7b8496');
  assert.equal(schemaMod.autoElementColor('   '), '#7b8496');
  assert.equal(schemaMod.autoElementColor(' 铁矿石 '), '#72e0bd', '取色前 trim');
  assert.equal(schemaMod.autoElementColor(' A '), schemaMod.autoElementColor('A'));

  // 类型缺失 / 无样式 / 空色 / 空白 → 自动（按该卡片元素名）
  for (const type of [
    undefined,
    {},
    { cardStyle: {} },
    { cardStyle: { color: '' } },
    { cardStyle: { color: '   ' } },
  ]) {
    assert.equal(schemaMod.cardElementColor(type, '铁矿石'), '#72e0bd');
    assert.equal(schemaMod.cardElementColor(type, ' 铜线 '), '#7dd3fc');
  }

  // 自定义合法颜色：规范化后类型内所有卡片共用（与元素名无关）
  for (const raw of ['#FF8800', ' #ff8800 ', '#f80', 'rgb(255, 136, 0)']) {
    for (const elementName of ['铁矿石', 'A1', '任意卡片', '']) {
      assert.equal(
        schemaMod.cardElementColor({ cardStyle: { color: raw } }, elementName),
        '#ff8800',
        `自定义主色 ${raw} 应覆盖「${elementName}」`,
      );
    }
  }
  assert.equal(
    schemaMod.cardElementColor({ cardStyle: { color: '#ff8800cc' } }, '铁矿石'),
    '#ff8800cc',
    '保留透明度',
  );
  assert.equal(schemaMod.cardElementColor({ cardStyle: { color: '#112233' } }, 'A1'), '#112233');

  // 非法颜色：回退到该卡片元素名的自动色
  assert.equal(schemaMod.cardElementColor({ cardStyle: { color: 'not-a-color' } }, '铁矿石'), '#72e0bd');
  assert.equal(schemaMod.cardElementColor({ cardStyle: { color: '#12' } }, '铁矿石'), '#72e0bd');
  assert.equal(schemaMod.cardElementColor({ cardStyle: { color: 'not-a-color' } }, '铜线'), '#7dd3fc');

  // 同一类型自动模式：不同名称的卡片主色不同
  assert.equal(schemaMod.autoElementColor('A1'), '#75d6d0');
  assert.equal(schemaMod.autoElementColor('A2'), '#7dd3fc');
  assert.notEqual(schemaMod.autoElementColor('A1'), schemaMod.autoElementColor('A2'));
  assert.equal(schemaMod.cardElementColor({}, 'A1'), '#75d6d0');
  assert.equal(schemaMod.cardElementColor({}, 'A2'), '#7dd3fc');

  // normalizeCardStyle 不新增字段：自动仍以省略 / 丢弃空色表示；自定义色规范化保留
  assert.deepEqual(schemaMod.normalizeCardStyle({ width: 300, color: '' }), { width: 300 });
  assert.deepEqual(schemaMod.normalizeCardStyle({ width: 300, color: 'not-a-color' }), {
    width: 300,
  });
  assert.deepEqual(schemaMod.normalizeCardStyle({ width: 300, color: '#FF8800' }), {
    width: 300,
    color: '#ff8800',
  });
});

check('formatEdgeNumber：最多两位小数并去尾零；正小数不舍成 0；大数用可读指数', () => {
  assert.equal(edgeMod.formatEdgeNumber(30), '30');
  assert.equal(edgeMod.formatEdgeNumber(2.5), '2.5');
  assert.equal(edgeMod.formatEdgeNumber(10 / 3), '3.33');
  assert.equal(edgeMod.formatEdgeNumber(2.675), '2.68');
  assert.equal(edgeMod.formatEdgeNumber(1.005), '1.01');
  assert.equal(edgeMod.formatEdgeNumber(-0), '0');
  assert.equal(edgeMod.formatEdgeNumber(0), '0');
  // 正数 0 < amount < 0.01：最多两位小数舍入为 0 时保留有效数字，绝不显示 ×0。
  assert.equal(edgeMod.formatEdgeNumber(0.004), '0.004');
  assert.equal(edgeMod.formatEdgeNumber(0.0049), '0.0049');
  assert.equal(edgeMod.formatEdgeNumber(0.001), '0.001');
  assert.equal(edgeMod.formatEdgeNumber(0.01), '0.01');
  assert.equal(edgeMod.formatEdgeNumber(-0.004), '-0.004');
  // 极大 / 极小数沿用 JS 可读科学计数，不展开成长串，也不因 *100 溢出丢值。
  assert.equal(edgeMod.formatEdgeNumber(1e20), '100000000000000000000');
  assert.equal(edgeMod.formatEdgeNumber(1e21), '1e+21');
  assert.equal(edgeMod.formatEdgeNumber(1.23e22), '1.23e+22');
  assert.equal(edgeMod.formatEdgeNumber(1e308), '1e+308');
  assert.equal(edgeMod.formatEdgeNumber(1e-7), '1e-7');
  assert.equal(edgeMod.formatEdgeNumber(1e-308), '1e-308');
  assert.equal(edgeMod.formatEdgeNumber(123456789.126), '123456789.13');
  // 非有限值仍回退破折号。
  assert.equal(edgeMod.formatEdgeNumber(Number.NaN), '—');
  assert.equal(edgeMod.formatEdgeNumber(Number.POSITIVE_INFINITY), '—');
  assert.equal(edgeMod.formatEdgeNumber(Number.NEGATIVE_INFINITY), '—');
});

check('describeEdge：产物数值字典键引用只标对应键的数值（铁矿开采 → 铁矿石）', () => {
  const edge = edgeMod.describeEdge(baseState.doc, produceArrow);
  assert.deepEqual(edge.holder, { type: '配方', name: '铁矿开采' });
  assert.deepEqual(edge.referenced, { type: '物品', name: '铁矿石' });
  assert.equal(edge.color, edgeMod.itemColor('铁矿开采'), '产物箭头取来源配方卡「铁矿开采」的自动主色');
  assert.notEqual(edge.color, edgeMod.itemColor('铁矿石'), '不再按被引用物品「铁矿石」取色');
  assert.equal(edge.quantity, true);
  assert.equal(edge.amount, 2);
  for (const removed of ['duration', 'rate', 'batchesPerMinute', 'building', 'produce', 'consume', 'material']) {
    assert.equal(removed in edge, false, `不应再有配方专属字段 ${removed}`);
  }
  assert.equal(edge.labelText, '×2');
  assert.equal(edge.connectorText, '×2');
  assert.equal(edge.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, { name: '铁矿石', amount: '2' });
  assert.deepEqual(edge.labelAriaParams, { name: '铁矿石', label: '×2' });
  assert.equal(edge.kindLabel, '字典键引用');
});

check('describeEdge：消耗方向同一规则（铁矿石 → 铁板熔炼）', () => {
  const edge = edgeMod.describeEdge(baseState.doc, consumeArrow);
  assert.deepEqual(edge.holder, { type: '配方', name: '铁板熔炼' });
  assert.deepEqual(edge.referenced, { type: '物品', name: '铁矿石' });
  assert.equal(edge.quantity, true);
  assert.equal(edge.amount, 2);
  assert.equal(edge.color, edgeMod.itemColor('铁矿石'), '消耗箭头取出发处物品卡「铁矿石」的自动主色');
  assert.equal(edge.labelText, '×2');
  assert.equal(edge.connectorText, '×2');
  assert.equal(edge.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, { name: '铁矿石', amount: '2' });
  assert.ok(!('rate' in edge) && !('duration' in edge) && !('building' in edge));
});

check('describeEdge：通用引用不误判为数值引用，颜色按出发处卡片主色', () => {
  const edge = edgeMod.describeEdge(baseState.doc, genericArrow);
  assert.equal(edge.quantity, false);
  assert.equal(edge.amount, undefined);
  assert.equal('rate' in edge, false);
  assert.equal(edge.color, edgeMod.itemColor(genericArrow.from.name));
  assert.equal(edge.color, schemaMod.autoElementColor(genericArrow.from.name));
  assert.notEqual(edge.color, edgeMod.itemColor(edge.referenced.name));
  assert.equal(edge.labelText, genericArrow.field);
  assert.equal(edge.connectorText, genericArrow.field);
  assert.equal(edge.labelTitleKey, '{name} · 字段「{field}」引用。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, {
    name: edge.referenced.name,
    field: genericArrow.field,
  });
  assert.ok(edge.kindLabel.length > 0);
});

check('describeEdge：数值字典键以外（dict-key 缺值 / 非数字）不当成数值引用', () => {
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
  assert.equal(edgeMod.describeEdge(nonNumeric.doc, nonNumeric.arrow).quantity, false);
  const missingKey = makeDoc({ 铁矿石: 2 });
  missingKey.arrow = { ...missingKey.arrow, to: { type: '物品', name: '铁矿石' } };
  const edgeNoAmount = edgeMod.describeEdge(
    makeDoc({ 铜矿石: 2 }, 'dict-key').doc,
    makeDoc({ 铜矿石: 2 }, 'dict-key').arrow,
  );
  assert.equal(edgeNoAmount.amount, undefined);
  assert.equal(edgeNoAmount.quantity, false);
  const listValue = makeDoc([2]);
  assert.equal(edgeMod.describeEdge(listValue.doc, listValue.arrow).quantity, false);
  const otherKind = makeDoc({ 铁矿石: 2 }, 'enum');
  const edgeOther = edgeMod.describeEdge(otherKind.doc, otherKind.arrow);
  assert.equal(edgeOther.quantity, false);
  assert.equal(edgeOther.amount, undefined);
});

check('describeEdge：不读取耗时 / 建筑等配方专属字段，数值标签恒为 ×数量', () => {
  for (const durationValue of [0, -4, 4, 0.001, 1e-308, 1e308, Number.NaN, '4', undefined]) {
    const doc = structuredClone(baseState.doc);
    const type = doc.types.find((entry) => entry.name === '配方');
    const values = type.elements['铁矿开采'].values;
    if (durationValue === undefined) delete values['每批耗时'];
    else values['每批耗时'] = durationValue;
    if (durationValue === 4) values['生产建筑'] = '不存在的建筑';
    const edge = edgeMod.describeEdge(doc, produceArrow);
    assert.equal(edge.quantity, true, `duration=${String(durationValue)} 仍识别数值引用`);
    assert.equal(edge.amount, 2);
    assert.equal(edge.labelText, '×2');
    assert.equal(edge.connectorText, '×2');
    assert.equal(edge.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
    assert.deepEqual(edge.labelTitleParams, { name: '铁矿石', amount: '2' });
    assert.ok(
      !('duration' in edge) && !('rate' in edge) && !('batchesPerMinute' in edge) && !('building' in edge),
    );
  }
});

check('describeEdge：多语言字段值按字段定义 + 显示语言解析物料语义', () => {
  const makeLocalizedDoc = (displayLanguage) => {
    const doc = structuredClone(baseState.doc);
    doc.localization = { languages: ['zh', 'en'], displayLanguage };
    const type = doc.types.find((entry) => entry.name === '配方');
    const outputField = type.fields.find((field) => field.name === '产物');
    const buildingField = type.fields.find((field) => field.name === '生产建筑');
    outputField.localized = true;
    buildingField.localized = true;
    const element = type.elements['铁矿开采'];
    element.values['产物'] = { zh: { 铁矿石: 2 }, en: { 铁矿石: 3 } };
    return doc;
  };
  const zhEdge = edgeMod.describeEdge(makeLocalizedDoc('zh'), produceArrow);
  assert.equal(zhEdge.quantity, true);
  assert.equal(zhEdge.amount, 2);
  assert.equal(zhEdge.labelText, '×2');
  assert.equal(zhEdge.connectorText, '×2');
  assert.deepEqual(zhEdge.labelTitleParams, { name: '铁矿石', amount: '2' });
  const enEdge = edgeMod.describeEdge(makeLocalizedDoc('en'), produceArrow);
  assert.equal(enEdge.quantity, true);
  assert.equal(enEdge.amount, 3);
  assert.equal(enEdge.labelText, '×3');
  assert.equal(enEdge.connectorText, '×3');
  assert.deepEqual(enEdge.labelTitleParams, { name: '铁矿石', amount: '3' });
  // 消耗方向的本地化字典值同样识别。
  const doc = makeLocalizedDoc('zh');
  const targetType = doc.types.find((entry) => entry.name === '配方');
  const element = targetType.elements['铁板熔炼'];
  element.values['原料'] = { zh: { 铁矿石: 2 }, en: { 铁矿石: 2 } };
  const consume = edgeMod.describeEdge(doc, consumeArrow);
  assert.equal(consume.quantity, true);
  assert.equal(consume.amount, 2);
  assert.equal(consume.labelText, '×2');
  assert.equal(consume.connectorText, '×2');
});

check('describeEdge：raw 不可解析时回退 arrow.label 的 ×N 作为数量', () => {
  const doc = structuredClone(baseState.doc);
  // 字段未声明 localized，但 raw 仍是语言映射：无法按字段解析 → 回退标签数量。
  const type = doc.types.find((entry) => entry.name === '配方');
  type.elements['铁矿开采'].values['产物'] = { zh: { 铁矿石: 3 }, en: { 铁矿石: 3 } };
  const fallbackArrow = { ...produceArrow, label: '×3' };
  const edge = edgeMod.describeEdge(doc, fallbackArrow);
  assert.equal(edge.quantity, true);
  assert.equal(edge.amount, 3);
  assert.equal('rate' in edge, false);
  assert.equal(edge.labelText, '×3');
  assert.equal(edge.connectorText, '×3');
  assert.equal(edge.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, { name: '铁矿石', amount: '3' });
});

check('describeEdge：amount 为 0 / 负数 / 非有限值时走通用引用；极端大数不溢出', () => {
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
    assert.equal(edge.quantity, false, `amount=${String(value)} 不应被当成数值引用`);
    assert.equal(edge.amount, undefined);
    assert.equal('rate' in edge, false);
    assert.equal(edge.labelText, '产物');
    assert.equal(edge.connectorText, '产物', `amount=${String(value)} 的通用连接器不能再显示 ${label}`);
    assert.ok(!edge.connectorText.includes('×'), '通用连接器不得残留 ×0 / ×-2 等数字标签');
    assert.equal(edge.labelTitleKey, '{name} · 字段「{field}」引用。点击查看连线。');
  }
  const { doc, arrow } = docWith(1e308, '', 1e-4);
  const edge = edgeMod.describeEdge(doc, arrow);
  assert.equal(edge.quantity, true);
  assert.equal(edge.amount, 1e308);
  assert.equal(edge.labelText, '×1e+308');
  assert.equal(edge.connectorText, '×1e+308');
  assert.equal(edge.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
  assert.equal(edge.labelTitleParams.amount, '1e+308');
  assert.ok(!edge.labelText.includes('Infinity') && !edge.labelText.includes('—'));
  // 极端耗时值不再参与任何计算，不改变标签。
  const extreme = docWith(1, '', 1e-308);
  const extremeEdge = edgeMod.describeEdge(extreme.doc, extreme.arrow);
  assert.equal(extremeEdge.quantity, true);
  assert.equal(extremeEdge.amount, 1);
  assert.equal('rate' in extremeEdge, false);
  assert.equal(extremeEdge.labelText, '×1');
  assert.equal(extremeEdge.connectorText, '×1');

  // 正小数与极大 / 极小数：标签走统一的 formatEdgeNumber，不出现 ×0 或展开的长整数。
  for (const [value, expected] of [
    [0.004, '×0.004'],
    [0.0049, '×0.0049'],
    [0.001, '×0.001'],
    [0.01, '×0.01'],
    [1e21, '×1e+21'],
    [1.23e22, '×1.23e+22'],
    [1e-7, '×1e-7'],
    [123456789.126, '×123456789.13'],
  ]) {
    const sample = docWith(value, '');
    const result = edgeMod.describeEdge(sample.doc, sample.arrow);
    assert.equal(result.quantity, true, `amount=${String(value)} 仍为数值字典键引用`);
    assert.equal(result.amount, value);
    assert.equal(result.labelText, expected, `amount=${String(value)} 标签`);
    assert.equal(result.connectorText, expected, `amount=${String(value)} 连接器一致`);
    assert.notEqual(result.labelText, '×0');
    assert.notEqual(result.connectorText, '×0');
    assert.equal(result.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
    assert.deepEqual(result.labelTitleParams, { name: '铁矿石', amount: expected.slice(1) });
    assert.deepEqual(result.labelAriaParams, { name: '铁矿石', label: expected });
  }
});

check('describeEdge：任意自定义卡片类型的数值字典键引用统一显示 ×N（不依赖内置类型/字段名）', () => {
  const referenceEnumSpec = (enumType, multiple = false) => ({
    type: 'enum',
    source: 'reference',
    enumType,
    options: [],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    multiple,
    default: multiple ? [] : '',
  });
  let state = documentMod.createEnumType(baseState, {
    name: '设备乙',
    primary: false,
    cardFields: ['等级'],
    fields: [{ name: '等级', type: 'integer', step: 1, default: 1 }],
  }).state;
  state = documentMod.addElement(state, '设备乙', 'B1').state;
  state = documentMod.addElement(state, '设备乙', 'B2').state;
  state = documentMod.createEnumType(state, {
    name: '蓝图甲',
    primary: false,
    cardFields: ['槽位', '主设备'],
    fields: [
      {
        name: '槽位',
        type: 'dict',
        key: {
          kind: 'enum',
          source: 'reference',
          enumType: '设备乙',
          options: [],
          autoExtend: false,
          allowCycle: true,
          direction: 'out',
        },
        value: { type: 'integer', min: 0, max: 999999, step: 1, default: 1 },
        valueByKey: {},
        default: {},
      },
      { name: '主设备', ...referenceEnumSpec('设备乙') },
    ],
  }).state;
  state = documentMod.addElement(state, '蓝图甲', 'A1').state;
  state = documentMod.setFieldValue(state, { type: '设备乙', name: 'B1' }, '等级', 7).state;
  state = documentMod.setFieldValue(state, { type: '设备乙', name: 'B2' }, '等级', 9).state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '槽位', { B1: 3 }).state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '主设备', 'B2').state;
  const sheetId = state.layout.sheets[0].id;
  state = documentMod.setElementVisible(state, sheetId, { type: '设备乙', name: 'B1' }, true, { x: 520, y: 120 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '设备乙', name: 'B2' }, true, { x: 520, y: 300 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '蓝图甲', name: 'A1' }, true, { x: 120, y: 180 }).state;
  const customSheet = state.layout.sheets.find((sheet) => sheet.id === sheetId);
  const customArrows = geometryMod.sheetArrows(state.doc, customSheet);
  const dictArrow = customArrows.find((arrow) => arrow.field === '槽位');
  const enumArrow = customArrows.find((arrow) => arrow.field === '主设备');
  assert.ok(dictArrow, '自定义字典键字段应生成引用箭头');
  assert.ok(enumArrow, '自定义单选引用字段应生成引用箭头');
  assert.equal(dictArrow.kind, 'dict-key');

  const edge = edgeMod.describeEdge(state.doc, dictArrow);
  assert.deepEqual(edge.holder, { type: '蓝图甲', name: 'A1' });
  assert.deepEqual(edge.referenced, { type: '设备乙', name: 'B1' });
  assert.equal(edge.quantity, true);
  assert.equal(edge.amount, 3);
  assert.equal(edge.labelText, '×3');
  assert.equal(edge.connectorText, '×3');
  assert.equal(edge.labelTitleKey, '{name} · ×{amount}。点击查看连线。');
  assert.deepEqual(edge.labelTitleParams, { name: 'B1', amount: '3' });
  assert.deepEqual(edge.labelAriaParams, { name: 'B1', label: '×3' });
  assert.equal(edge.color, edgeMod.itemColor('A1'), '箭头颜色取来源卡片 蓝图甲 A1 的自动主色');
  assert.equal(edge.kindLabel, '字典键引用');
  for (const removed of ['duration', 'rate', 'batchesPerMinute', 'building', 'produce', 'consume', 'material']) {
    assert.equal(removed in edge, false, `自定义类型也不应带配方专属字段 ${removed}`);
  }

  // 同一自定义类型上的普通单选引用仍走通用字段标签，不误判为数值。
  const generic = edgeMod.describeEdge(state.doc, enumArrow);
  assert.equal(generic.quantity, false);
  assert.equal(generic.amount, undefined);
  assert.equal(generic.labelText, '主设备');
  assert.equal(generic.connectorText, '主设备');
  assert.equal(generic.labelTitleKey, '{name} · 字段「{field}」引用。点击查看连线。');
  assert.equal(generic.color, edgeMod.itemColor('A1'), '同一来源卡片 A1 发出的通用引用同色');

  // 改自定义字典的数值：标签只随对应键的值变化；0 不得显示 ×0。
  const changed = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '槽位', { B1: 5 }).state;
  const changedArrow = geometryMod
    .sheetArrows(changed.doc, changed.layout.sheets[0])
    .find((arrow) => arrow.field === '槽位');
  assert.ok(changedArrow);
  assert.equal(edgeMod.describeEdge(changed.doc, changedArrow).labelText, '×5');
  const zero = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '槽位', { B1: 0 }).state;
  const zeroArrow = geometryMod
    .sheetArrows(zero.doc, zero.layout.sheets[0])
    .find((arrow) => arrow.field === '槽位' && arrow.to.name === 'B1');
  assert.ok(zeroArrow, '值为 0 的键仍是字典键引用');
  const zeroEdge = edgeMod.describeEdge(zero.doc, zeroArrow);
  assert.equal(zeroEdge.quantity, false);
  assert.equal(zeroEdge.amount, undefined);
  assert.equal(zeroEdge.labelText, '槽位');
  assert.equal(zeroEdge.connectorText, '槽位');
  assert.ok(!zeroEdge.labelText.includes('×0'));
});

check('describeEdge：示例工程箭头按出发处卡片自动取色（产物 / 消耗 / 同源同色）', () => {
  // 全部箭头：颜色 = 来源类型的 cardElementColor（示例工程均无自定义主色 → 来源元素名自动色）
  for (const arrow of arrows) {
    const edge = edgeMod.describeEdge(baseState.doc, arrow);
    assert.equal(
      edge.color,
      schemaMod.cardElementColor(schemaMod.getType(baseState.doc, arrow.from.type), arrow.from.name),
      `箭头 ${arrow.from.type}/${arrow.from.name} → ${arrow.to.type}/${arrow.to.name} 应取来源主色`,
    );
    assert.equal(edge.color, schemaMod.autoElementColor(arrow.from.name));
  }
  // 产物箭头 铁矿开采 → 铁矿石：取配方卡「铁矿开采」的自动色，不再取被引用物品「铁矿石」的色。
  assert.equal(edgeMod.describeEdge(baseState.doc, produceArrow).color, '#e3e27c');
  assert.notEqual(edgeMod.describeEdge(baseState.doc, produceArrow).color, edgeMod.itemColor('铁矿石'));
  // 消耗箭头 铁矿石 → 铁板熔炼：取出发处物品卡「铁矿石」的自动色；目标「铁板熔炼」的自动色不参与。
  assert.equal(edgeMod.describeEdge(baseState.doc, consumeArrow).color, '#72e0bd');
  assert.notEqual(edgeMod.describeEdge(baseState.doc, consumeArrow).color, edgeMod.itemColor('铁板熔炼'));
  // 同一来源卡片「铁矿开采」发出的生产建筑 / 产物箭头同色；不同来源卡片「铜矿开采」不同色。
  assert.equal(edgeMod.describeEdge(baseState.doc, buildArrow).color, '#e3e27c');
  const copperArrow = arrows.find(
    (arrow) =>
      arrow.from.type === '配方' && arrow.from.name === '铜矿开采' && arrow.to.name === '铜矿石',
  );
  assert.ok(copperArrow, '示例工程应存在 铜矿开采 → 铜矿石 的产物连线');
  assert.equal(edgeMod.describeEdge(baseState.doc, copperArrow).color, '#ffa184');
  assert.notEqual(edgeMod.describeEdge(baseState.doc, copperArrow).color, '#e3e27c');
});

check('describeEdge：箭头取来源卡片主色（自定义主色 / 反向各自取来源 / 目标色不影响进入箭头 / 自动模式随来源名）', () => {
  const referenceEnumSpec = (enumType, direction = 'out') => ({
    type: 'enum',
    source: 'reference',
    enumType,
    options: [],
    autoExtend: false,
    allowCycle: true,
    direction,
    multiple: false,
    default: '',
  });
  let state = documentMod.createEnumType(baseState, {
    name: '设备乙',
    primary: false,
    cardFields: ['等级'],
    fields: [{ name: '等级', type: 'integer', step: 1, default: 1 }],
  }).state;
  state = documentMod.addElement(state, '设备乙', 'B1').state;
  state = documentMod.addElement(state, '设备乙', 'B2').state;
  state = documentMod.createEnumType(state, {
    name: '蓝图甲',
    primary: false,
    cardFields: [],
    fields: [
      {
        name: '槽位',
        type: 'dict',
        key: {
          kind: 'enum',
          source: 'reference',
          enumType: '设备乙',
          options: [],
          autoExtend: false,
          allowCycle: true,
          direction: 'out',
        },
        value: { type: 'integer', min: 0, max: 999999, step: 1, default: 1 },
        valueByKey: {},
        default: {},
      },
      { name: '主设备', ...referenceEnumSpec('设备乙') },
      { name: '反向引用', ...referenceEnumSpec('设备乙', 'in') },
      { name: '同级', ...referenceEnumSpec('蓝图甲') },
    ],
  }).state;
  state = documentMod.addElement(state, '蓝图甲', 'A1').state;
  state = documentMod.addElement(state, '蓝图甲', 'A2').state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '槽位', { B1: 3 }).state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '主设备', 'B2').state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '反向引用', 'B1').state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A1' }, '同级', 'A2').state;
  state = documentMod.setFieldValue(state, { type: '蓝图甲', name: 'A2' }, '同级', 'A1').state;
  const sheetId = state.layout.sheets[0].id;
  const positions = [
    ['蓝图甲', 'A1', 120, 120],
    ['蓝图甲', 'A2', 120, 320],
    ['设备乙', 'B1', 520, 120],
    ['设备乙', 'B2', 520, 320],
  ];
  for (const [type, name, x, y] of positions) {
    state = documentMod.setElementVisible(state, sheetId, { type, name }, true, { x, y }).state;
  }

  const findArrow = (snapshot, fromName, toName, field) => {
    const arrow = geometryMod
      .sheetArrows(snapshot.doc, snapshot.layout.sheets[0])
      .find(
        (item) => item.from.name === fromName && item.to.name === toName && item.field === field,
      );
    assert.ok(arrow, `应存在箭头 ${fromName} → ${toName}（${field}）`);
    return arrow;
  };
  const colorOf = (snapshot, fromName, toName, field) =>
    edgeMod.describeEdge(snapshot.doc, findArrow(snapshot, fromName, toName, field)).color;
  const setCardStyle = (snapshot, typeName, cardStyle) => {
    const type = schemaMod.getType(snapshot.doc, typeName);
    assert.ok(type, `类型 ${typeName} 应存在`);
    return documentMod.updateEnumType(snapshot, typeName, {
      name: type.name,
      primary: type.primary,
      fields: type.fields,
      cardFields: type.cardFields,
      ...(type.icon ? { icon: type.icon } : {}),
      ...(cardStyle ? { cardStyle } : {}),
    }).state;
  };

  // 1) 自动模式（无 cardStyle.color）：每条箭头按自己来源元素名称取色。
  const A1 = schemaMod.autoElementColor('A1');
  const A2 = schemaMod.autoElementColor('A2');
  const B1 = schemaMod.autoElementColor('B1');
  assert.equal(A1, '#75d6d0');
  assert.equal(A2, '#7dd3fc');
  assert.equal(B1, '#72e0bd');
  // 同一来源卡片 A1 发出的多条箭头同色（不同字段 / 不同目标类型）
  assert.equal(colorOf(state, 'A1', 'B1', '槽位'), A1);
  assert.equal(colorOf(state, 'A1', 'B2', '主设备'), A1);
  assert.equal(colorOf(state, 'A1', 'A2', '同级'), A1);
  // 反向与双向：B1 → A1 取来源 B1；A2 → A1 取来源 A2（与 A1 → A2 不同）
  assert.equal(colorOf(state, 'B1', 'A1', '反向引用'), B1);
  assert.equal(colorOf(state, 'A2', 'A1', '同级'), A2);
  assert.notEqual(A2, A1);
  // 同类型自动模式：不同名称的卡片各取各的色
  assert.notEqual(
    schemaMod.cardElementColor(schemaMod.getType(state.doc, '蓝图甲'), 'A1'),
    schemaMod.cardElementColor(schemaMod.getType(state.doc, '蓝图甲'), 'A2'),
  );

  // 2) 来源类型「蓝图甲」设为自定义主色 #FF8800：从它出发的所有箭头（A1 / A2）统一用该色。
  const blueCustom = setCardStyle(state, '蓝图甲', { color: '#FF8800' });
  assert.equal(schemaMod.getType(blueCustom.doc, '蓝图甲')?.cardStyle?.color, '#ff8800');
  assert.equal(colorOf(blueCustom, 'A1', 'B1', '槽位'), '#ff8800');
  assert.equal(colorOf(blueCustom, 'A1', 'B2', '主设备'), '#ff8800');
  assert.equal(colorOf(blueCustom, 'A1', 'A2', '同级'), '#ff8800');
  assert.equal(colorOf(blueCustom, 'A2', 'A1', '同级'), '#ff8800');
  // 目标类型自定义色不影响进入它的箭头：设备乙仍是自动，B1 → A1 取 B1 自动色（不是 #ff8800）
  assert.equal(colorOf(blueCustom, 'B1', 'A1', '反向引用'), B1);
  assert.notEqual(colorOf(blueCustom, 'B1', 'A1', '反向引用'), '#ff8800');

  // 3) 来源类型「设备乙」也设为自定义主色 #00aa88：它的出箭头用 #00aa88；蓝图甲出箭头不变。
  const bothCustom = setCardStyle(blueCustom, '设备乙', { color: '#00aa88' });
  assert.equal(colorOf(bothCustom, 'B1', 'A1', '反向引用'), '#00aa88');
  assert.equal(colorOf(bothCustom, 'A1', 'B1', '槽位'), '#ff8800', '目标 设备乙 的自定义色不影响进入它的箭头');
  assert.equal(colorOf(bothCustom, 'A1', 'B2', '主设备'), '#ff8800');
  // 画布卡片主色 helper 与箭头一致：来源卡片自定义色
  assert.equal(
    schemaMod.cardElementColor(schemaMod.getType(bothCustom.doc, '设备乙'), 'B1'),
    '#00aa88',
  );

  // 4) 序列化：自定义模式写入 cardStyle.color，自动模式不写 color。
  const customRaw = JSON.parse(serializeMod.serializeProject(bothCustom, baseView, true));
  assert.equal(customRaw.editor.schema['蓝图甲'].cardStyle.color, '#ff8800');
  assert.equal(customRaw.editor.schema['设备乙'].cardStyle.color, '#00aa88');
  const customParsed = serializeMod.parseProjectText(JSON.stringify(customRaw));
  assert.equal(schemaMod.getType(customParsed.snapshot.doc, '蓝图甲')?.cardStyle?.color, '#ff8800');
  assert.equal(schemaMod.getType(customParsed.snapshot.doc, '设备乙')?.cardStyle?.color, '#00aa88');
  assert.equal(
    edgeMod.describeEdge(
      customParsed.snapshot.doc,
      findArrow(customParsed.snapshot, 'B1', 'A1', '反向引用'),
    ).color,
    '#00aa88',
  );
  // 切回自动（不传 cardStyle）：类型上不再保留 cardStyle，箭头恢复自动取色
  const autoAgain = setCardStyle(bothCustom, '蓝图甲', undefined);
  assert.equal(schemaMod.getType(autoAgain.doc, '蓝图甲')?.cardStyle, undefined);
  assert.equal(colorOf(autoAgain, 'A1', 'B2', '主设备'), A1);
  const autoRaw = JSON.parse(serializeMod.serializeProject(autoAgain, baseView, true));
  assert.equal(Object.prototype.hasOwnProperty.call(autoRaw.editor.schema['蓝图甲'], 'cardStyle'), false);
  const autoParsed = serializeMod.parseProjectText(JSON.stringify(autoRaw));
  assert.equal(schemaMod.getType(autoParsed.snapshot.doc, '蓝图甲')?.cardStyle, undefined);
  assert.equal(
    edgeMod.describeEdge(
      autoParsed.snapshot.doc,
      findArrow(autoParsed.snapshot, 'A1', 'B2', '主设备'),
    ).color,
    A1,
  );
});

/* ── 2. 自由出入点几何 ─────────────────────────────────────── */

const fromRect = { x: 0, y: 0, w: 216, h: 60 };
const toRect = { x: 400, y: 10, w: 216, h: 38 };

/** 解析箭头三角形：tip / 底边中点 / 头长 / 半宽 / 相对目标锚点的距离。 */
function parseArrowHeadGeometry(geometry) {
  const pairs = geometry.arrowPoints.split(' ').map((pair) => pair.split(',').map(Number));
  const tip = pairs[0];
  const baseMid = [(pairs[1][0] + pairs[2][0]) / 2, (pairs[1][1] + pairs[2][1]) / 2];
  return {
    pairs,
    tip,
    baseMid,
    length: Math.hypot(baseMid[0] - tip[0], baseMid[1] - tip[1]),
    halfWidth: Math.hypot(pairs[1][0] - pairs[2][0], pairs[1][1] - pairs[2][1]) / 2,
    tipDistance: Math.hypot(tip[0] - geometry.end.x, tip[1] - geometry.end.y),
    baseDistance: Math.hypot(baseMid[0] - geometry.end.x, baseMid[1] - geometry.end.y),
  };
}

function pathEndPoint(path) {
  const numbers = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
  return [numbers[numbers.length - 2], numbers[numbers.length - 1]];
}

function hitPathEndPoint(hitPath) {
  const tail = hitPath.split(' L ')[1] ?? '';
  const numbers = tail.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return [numbers[numbers.length - 2], numbers[numbers.length - 1]];
}

/** 两张等高水平卡片，边界间距 = gap。 */
function horizontalArrowAtGap(gap) {
  return geometryMod.computeArrowGeometry(
    { x: 0, y: 0, w: 120, h: 60 },
    { x: 120 + gap, y: 0, w: 120, h: 60 },
    0,
  );
}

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

check('computeArrowGeometry：默认分支长间距 tip 退 10px、头长 8、底边接曲线，双向 ±18 不重合', () => {
  const plain = geometryMod.computeArrowGeometry(fromRect, toRect, 0);
  const offset = geometryMod.computeArrowGeometry(fromRect, toRect, 18);
  assert.notEqual(plain.path, offset.path, '±18 仍应让双向连线分居');
  assert.equal((plain.path.match(/C/g) || []).length, 1);
  const head = parseArrowHeadGeometry(plain);
  assert.equal(head.pairs.length, 3);
  assert.ok(head.pairs.flat().every(Number.isFinite));
  assert.ok(plain.path.length > 10);
  // 箭头长 8 / 半宽 4.2（随世界缩放）。
  assert.ok(Math.abs(head.length - 8) < 0.05, `默认箭头长度应约 8，实际 ${head.length}`);
  assert.ok(Math.abs(head.halfWidth - 4.2) < 0.05, `默认箭头半宽应约 4.2，实际 ${head.halfWidth}`);
  // 默认 end 仍是卡片边界锚点（手柄定位依赖），箭头 tip 沿入线反方向从 end 退 10px。
  const dir = [Math.cos(plain.endAngle), Math.sin(plain.endAngle)];
  assert.ok(Math.abs(head.tipDistance - 10) < 0.05, `默认箭头 tip 距目标锚点应约 10，实际 ${head.tipDistance}`);
  assert.ok(
    Math.hypot(head.tip[0] - (plain.end.x - 10 * dir[0]), head.tip[1] - (plain.end.y - 10 * dir[1])) < 0.05,
    'tip 应沿入线反方向从 end 退回 10px',
  );
  // 箭头底边中点是曲线新终点（距 end 约 18px），曲线不越过箭头尖端。
  const pathEnd = pathEndPoint(plain.path);
  assert.ok(Math.hypot(pathEnd[0] - head.baseMid[0], pathEnd[1] - head.baseMid[1]) < 0.05, '曲线终点应接箭头底边中点');
  assert.ok(Math.abs(head.baseDistance - 18) < 0.05, `箭头底边距目标锚点应约 18，实际 ${head.baseDistance}`);
  assert.ok(
    Math.hypot(pathEnd[0] - plain.end.x, pathEnd[1] - plain.end.y) >= head.tipDistance,
    '路径终点停在箭头底边，不越过 tip',
  );
  // hitPath 在 path 后追加到箭头尖端，点击箭头头部也能命中连线。
  assert.ok(plain.hitPath.startsWith(`${plain.path} L `), 'hitPath 应为 path 后追加 tip');
  const hitEnd = hitPathEndPoint(plain.hitPath);
  assert.ok(Math.hypot(hitEnd[0] - head.tip[0], hitEnd[1] - head.tip[1]) < 0.05, 'hitPath 终点应到箭头 tip');
  // 双向 ±18 同样把 tip 退 10px。
  const offsetHead = parseArrowHeadGeometry(offset);
  assert.ok(Math.abs(offsetHead.tipDistance - 10) < 0.05, '±18 偏移连线同样把 tip 退 10px');
  assert.ok(Math.abs(offsetHead.length - 8) < 0.05, '±18 偏移连线箭头仍长 8');
});

check('computeArrowGeometry：短间距优先缩短箭头、保住 tip 净空，标签仍用原曲线中点', () => {
  // [gap, tip 应退, 箭头长, tip 是否必须离开 7px 手柄外环]
  const expected = [
    [8, 5, 3, false],
    [9, 6, 3, false],
    [10, 7, 3, false],
    [11, 8, 3, true],
    [15, 10, 5, true],
    [18, 10, 8, true],
    [19, 10, 8, true],
  ];
  for (const [gap, tipExpected, lengthExpected, clearOfHandleRing] of expected) {
    const geometry = horizontalArrowAtGap(gap);
    const head = parseArrowHeadGeometry(geometry);
    assert.ok(
      Math.abs(head.tipDistance - tipExpected) < 0.05,
      `gap=${gap} tip 退距应为 ${tipExpected}，实际 ${head.tipDistance}`,
    );
    assert.ok(
      Math.abs(head.length - lengthExpected) < 0.05,
      `gap=${gap} 箭头长应为 ${lengthExpected}，实际 ${head.length}`,
    );
    const halfExpected = 4.2 * Math.max(0.4, lengthExpected / 8);
    assert.ok(
      Math.abs(head.halfWidth - halfExpected) < 0.05,
      `gap=${gap} 半宽应随头长缩放到 ${halfExpected}，实际 ${head.halfWidth}`,
    );
    // tip 位于 start 与 end 之间，底边不越过来源卡边界。
    assert.ok(
      head.tip[0] <= geometry.end.x + 0.05 && head.tip[0] >= geometry.start.x - 0.05,
      `gap=${gap} tip 应位于来源与目标边界之间`,
    );
    assert.ok(head.baseMid[0] >= geometry.start.x - 0.05, `gap=${gap} 箭头底边不得越过来源卡边界`);
    if (clearOfHandleRing) {
      assert.ok(head.tipDistance >= 7 + 0.5, `gap=${gap} tip 应离开 7px 手柄外环，实际 ${head.tipDistance}`);
    }
    const pathEnd = pathEndPoint(geometry.path);
    assert.ok(
      Math.hypot(pathEnd[0] - head.baseMid[0], pathEnd[1] - head.baseMid[1]) < 0.05,
      `gap=${gap} 路径终点应接箭头底边`,
    );
    assert.ok(geometry.hitPath.startsWith(`${geometry.path} L `), `gap=${gap} hitPath 应在 path 后追加 tip`);
    const hitEnd = hitPathEndPoint(geometry.hitPath);
    assert.ok(
      Math.hypot(hitEnd[0] - head.tip[0], hitEnd[1] - head.tip[1]) < 0.05,
      `gap=${gap} hitPath 应覆盖到箭头 tip`,
    );
  }
  // 标签 / mid 用缩短前的原默认曲线中点：gap=15 时仍为 (120+135)/2 = 127.5，不向来源侧偏移。
  const gap15 = horizontalArrowAtGap(15);
  assert.ok(Math.abs(gap15.mid.x - 127.5) < 0.05, `位置标签中点应保持 127.5，实际 ${gap15.mid.x}`);
  assert.deepEqual(gap15.label, gap15.mid);
  const long = horizontalArrowAtGap(120);
  assert.ok(Math.abs(long.mid.x - 180) < 0.05, `长箭头标签中点应保持 180，实际 ${long.mid.x}`);
});

check('computeArrowGeometry：竖直/斜向/±18 保持公式，gap=0 与重叠不产生 NaN', () => {
  // 竖直短间距 gap=15：tip 退 10、箭头长 5、底边落在来源边界。
  const vertical = geometryMod.computeArrowGeometry(
    { x: 0, y: 0, w: 120, h: 60 },
    { x: 0, y: 75, w: 120, h: 60 },
    0,
  );
  const vHead = parseArrowHeadGeometry(vertical);
  assert.ok(Math.abs(vHead.tipDistance - 10) < 0.05, `竖直 gap=15 tip 应退 10，实际 ${vHead.tipDistance}`);
  assert.ok(Math.abs(vHead.length - 5) < 0.05, `竖直 gap=15 箭头长应为 5，实际 ${vHead.length}`);
  assert.ok(vHead.tip[1] > vertical.start.y && vHead.tip[1] < vertical.end.y, '竖直 tip 位于 start/end 之间');
  assert.ok(vHead.baseMid[1] >= vertical.start.y - 0.05, '竖直箭头底边不越过来源边界');

  // 斜向：按实际边界间距套用同一公式，且 hitPath 覆盖 tip。
  const diagonal = geometryMod.computeArrowGeometry(
    { x: 0, y: 0, w: 120, h: 60 },
    { x: 300, y: 160, w: 120, h: 60 },
    0,
  );
  const dHead = parseArrowHeadGeometry(diagonal);
  const dGap = Math.hypot(diagonal.end.x - diagonal.start.x, diagonal.end.y - diagonal.start.y);
  const dTipExpected = Math.min(10, Math.max(0, dGap - 3));
  const dLengthExpected = Math.min(8, Math.max(0, dGap - dTipExpected));
  assert.ok(Math.abs(dHead.tipDistance - dTipExpected) < 0.1, `斜向 tip 退距应约 ${dTipExpected}，实际 ${dHead.tipDistance}`);
  assert.ok(Math.abs(dHead.length - dLengthExpected) < 0.1, `斜向箭头长应约 ${dLengthExpected}，实际 ${dHead.length}`);
  assert.ok(dHead.pairs.flat().every(Number.isFinite));
  assert.ok(diagonal.hitPath.startsWith(`${diagonal.path} L `));

  // ±18 双向偏移：长间距仍退 10 / 长 8。
  for (const routingOffset of [18, -18]) {
    const shifted = geometryMod.computeArrowGeometry(fromRect, toRect, routingOffset);
    const sHead = parseArrowHeadGeometry(shifted);
    assert.ok(Math.abs(sHead.tipDistance - 10) < 0.05, `offset=${routingOffset} tip 应退 10`);
    assert.ok(Math.abs(sHead.length - 8) < 0.05, `offset=${routingOffset} 箭头应长 8`);
    assert.ok(shifted.hitPath.startsWith(`${shifted.path} L `));
  }

  // gap=0（恰好贴边）与重叠：有限、无 NaN、不崩溃。
  const degenerateCases = [
    [
      { x: 0, y: 0, w: 120, h: 60 },
      { x: 120, y: 0, w: 120, h: 60 },
    ],
    [
      { x: 0, y: 0, w: 120, h: 60 },
      { x: 0, y: 0, w: 120, h: 60 },
    ],
    [
      { x: 0, y: 0, w: 120, h: 60 },
      { x: 60, y: 0, w: 120, h: 60 },
    ],
  ];
  for (const [from, to] of degenerateCases) {
    const geometry = geometryMod.computeArrowGeometry(from, to, 0);
    const head = parseArrowHeadGeometry(geometry);
    assert.ok(head.pairs.flat().every(Number.isFinite), '退化情形 arrowPoints 必须有限');
    assert.ok(head.length >= 0 && head.halfWidth >= 0, '退化情形箭头尺寸不得为负');
    assert.equal(/NaN|Infinity/.test(geometry.path), false, '退化情形 path 不得含非有限值');
    assert.equal(/NaN|Infinity/.test(geometry.hitPath), false, '退化情形 hitPath 不得含非有限值');
    assert.ok(
      [geometry.start, geometry.end, geometry.mid, geometry.label].every(
        (point) => Number.isFinite(point.x) && Number.isFinite(point.y),
      ),
      '退化情形点位必须有限',
    );
  }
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
  // 命中路径在 path 后追加到箭头 tip，点击箭头头部也能命中。
  assert.ok(geometry.hitPath.startsWith(`${geometry.path} L `), '自定义锚点 hitPath 应在 path 后追加 tip');
  const hitEnd = hitPathEndPoint(geometry.hitPath);
  assert.ok(Math.hypot(hitEnd[0] - tip[0], hitEnd[1] - tip[1]) < 0.05, '自定义锚点 hitPath 终点应为箭头 tip');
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
  assert.ok(geometry.hitPath.startsWith(`${geometry.path} L `), '单端锚点同样生成 hitPath');
});

check('默认示例 38 条箭头：9 条 gap=11 短箭头 tip 退 8px、其余 29 条退 10px，不落入 7px 手柄环', () => {
  const typeByName = new Map(baseState.doc.types.map((type) => [type.name, type]));
  const keyOf = (ref) => `${ref.type}\u0000${ref.name}`;
  let total = 0;
  let shortCount = 0;
  let longCount = 0;
  for (const sheet of baseState.layout.sheets) {
    const entries = [];
    for (const arrow of geometryMod.sheetArrows(baseState.doc, sheet)) {
      const fromType = typeByName.get(arrow.from.type);
      const toType = typeByName.get(arrow.to.type);
      if (!fromType || !toType) continue;
      const fromRect = geometryMod.elementRect(sheet, fromType, arrow.from.name);
      const toRect = geometryMod.elementRect(sheet, toType, arrow.to.name);
      if (!fromRect || !toRect) continue;
      entries.push({ arrow, fromRect, toRect });
    }
    const pairKeys = new Set(entries.map(({ arrow }) => `${keyOf(arrow.from)}>${keyOf(arrow.to)}`));
    for (const { arrow, fromRect, toRect } of entries) {
      const reverseKey = `${keyOf(arrow.to)}>${keyOf(arrow.from)}`;
      const anchorEntry =
        sheet.arrowAnchors && Object.prototype.hasOwnProperty.call(sheet.arrowAnchors, arrow.id)
          ? sheet.arrowAnchors[arrow.id]
          : undefined;
      const customAnchors =
        anchorEntry && (anchorEntry.source || anchorEntry.target) ? anchorEntry : undefined;
      const routingOffset = !customAnchors && pairKeys.has(reverseKey) ? 18 : 0;
      const geometry = geometryMod.computeArrowGeometry(fromRect, toRect, routingOffset, customAnchors);
      const head = parseArrowHeadGeometry(geometry);
      const gap = Math.hypot(geometry.end.x - geometry.start.x, geometry.end.y - geometry.start.y);
      total += 1;
      assert.ok(
        head.tipDistance > 7.05,
        `示例箭头 tip 不得落入 7px 手柄环：gap=${gap} tip=${head.tipDistance}`,
      );
      assert.ok(
        head.length >= 2.95 && head.halfWidth >= 1.6,
        `示例短箭头仍需可见：${arrow.from.name}→${arrow.to.name}`,
      );
      if (gap < 13) {
        shortCount += 1;
        assert.ok(Math.abs(gap - 11) < 0.05, `默认示例短箭头 gap 应为 11，实际 ${gap}`);
        assert.ok(Math.abs(head.tipDistance - 8) < 0.05, `gap=11 tip 应退 8：实际 ${head.tipDistance}`);
        assert.ok(Math.abs(head.length - 3) < 0.05, `gap=11 箭头长应为 3：实际 ${head.length}`);
      } else {
        longCount += 1;
        assert.ok(Math.abs(head.tipDistance - 10) < 0.05, `长箭头 tip 应退 10：gap=${gap} 实际 ${head.tipDistance}`);
        assert.ok(Math.abs(head.length - 8) < 0.05, `长箭头应长 8：gap=${gap} 实际 ${head.length}`);
      }
    }
  }
  assert.equal(total, 38, '默认示例应有 38 条可见箭头');
  assert.equal(shortCount, 9, '默认示例应有 9 条 gap=11 的短箭头');
  assert.equal(longCount, 29, '其余 29 条箭头保持 tip 退 10px');
});

check('点击命中与 PNG：Canvas 命中带使用 hitPath，PNG 复用 arrowPoints 三角形', () => {
  const canvasSource = readFileSync(new URL('../src/loom/components/Canvas.tsx', import.meta.url), 'utf8');
  assert.ok(
    canvasSource.includes('d={view.geometry.hitPath ?? view.geometry.path}'),
    'Canvas 命中带应使用 hitPath（覆盖箭头头部）',
  );
  const pngSource = readFileSync(new URL('../src/loom/png.ts', import.meta.url), 'utf8');
  assert.ok(pngSource.includes('geometry.arrowPoints'), 'PNG 箭头应复用共享 arrowPoints');
  assert.equal(pngSource.includes('const length = 10;'), false, 'PNG 不再硬编码固定 10px 箭头长度');
  assert.equal(pngSource.includes('const half = 4.6;'), false, 'PNG 不再硬编码固定 4.6px 半宽');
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

check('resetArrowAnchor：只清指定端、保留另一端；清空后移除箭头键与空属性；不存在为 no-op', () => {
  const consumeAnchor = { x: 0, y: 20, side: 'left' };
  let state = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  state = documentMod.moveArrowAnchor(state, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  state = documentMod.moveArrowAnchor(state, baseSheet.id, consumeArrow.id, 'source', consumeAnchor);
  assert.deepEqual(state.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor, target: targetAnchor },
    [consumeArrow.id]: { source: consumeAnchor },
  });
  const docBefore = state.doc;
  const visibleBefore = state.layout.sheets[0].visible;
  const resetSource = documentMod.resetArrowAnchor(state, baseSheet.id, produceArrow.id, 'source');
  assert.notEqual(resetSource, state);
  assert.equal(resetSource.doc, docBefore, '重置锚点只改视图元数据，不触碰业务 doc');
  assert.equal(resetSource.layout.sheets[0].visible, visibleBefore, '不触碰可见性等业务视图数据');
  assert.deepEqual(resetSource.layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { target: targetAnchor },
    [consumeArrow.id]: { source: consumeAnchor },
  });
  assert.ok(state.layout.sheets[0].arrowAnchors[produceArrow.id].source, '原 state 不应被原地修改');

  // 清同一箭头的另一端：两端都没了 → 删除箭头键；其他箭头锚点保留。
  const resetTarget = documentMod.resetArrowAnchor(resetSource, baseSheet.id, produceArrow.id, 'target');
  assert.deepEqual(resetTarget.layout.sheets[0].arrowAnchors, {
    [consumeArrow.id]: { source: consumeAnchor },
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(resetTarget.layout.sheets[0].arrowAnchors, produceArrow.id),
    false,
  );
  assert.equal(resetTarget.doc, docBefore);
  // 清最后一个锚点：移除 sheet.arrowAnchors 属性，其他标签页不受影响。
  const resetLast = documentMod.resetArrowAnchor(resetTarget, baseSheet.id, consumeArrow.id, 'source');
  assert.equal(Object.prototype.hasOwnProperty.call(resetLast.layout.sheets[0], 'arrowAnchors'), false);
  assert.equal(resetLast.layout.sheets[1].arrowAnchors, undefined);
  assert.equal(resetLast.doc, docBefore);

  // no-op：不存在 / 该端不存在 / 空箭头 id / 非法端 / 重复清除均返回原 state 引用。
  assert.equal(documentMod.resetArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source'), baseState);
  assert.equal(documentMod.resetArrowAnchor(resetSource, baseSheet.id, produceArrow.id, 'source'), resetSource);
  assert.equal(documentMod.resetArrowAnchor(resetTarget, baseSheet.id, produceArrow.id, 'target'), resetTarget);
  assert.equal(documentMod.resetArrowAnchor(resetTarget, baseSheet.id, produceArrow.id, 'source'), resetTarget);
  assert.equal(documentMod.resetArrowAnchor(state, baseSheet.id, '', 'source'), state);
  assert.equal(documentMod.resetArrowAnchor(state, baseSheet.id, 'missing-arrow', 'target'), state);
  assert.equal(documentMod.resetArrowAnchor(state, baseSheet.id, produceArrow.id, 'middle'), state);
  assert.equal(documentMod.resetArrowAnchor(resetLast, baseSheet.id, produceArrow.id, 'target'), resetLast);
  assert.equal(documentMod.resetArrowAnchor(state, baseState.layout.sheets[0].id, consumeArrow.id, 'target'), state);

  // serialize / parse 往返：被清端不再输出，另一端保留；清空后不导出 arrowAnchors 属性。
  const resetSourceText = serializeMod.serializeProject(resetSource, baseView, true);
  const resetSourceRaw = JSON.parse(resetSourceText);
  assert.deepEqual(resetSourceRaw.editor.sheets[0].arrowAnchors, {
    [produceArrow.id]: { target: targetAnchor },
    [consumeArrow.id]: { source: consumeAnchor },
  });
  const resetSourceParsed = serializeMod.parseProjectText(resetSourceText);
  assert.deepEqual(
    resetSourceParsed.snapshot.layout.sheets[0].arrowAnchors,
    resetSource.layout.sheets[0].arrowAnchors,
  );
  const cleanText = serializeMod.serializeProject(resetLast, baseView, true);
  const cleanRaw = JSON.parse(cleanText);
  assert.equal(Object.prototype.hasOwnProperty.call(cleanRaw.editor.sheets[0], 'arrowAnchors'), false);
  const cleanParsed = serializeMod.parseProjectText(cleanText);
  assert.equal(cleanParsed.snapshot.layout.sheets[0].arrowAnchors, undefined);
});

check('EditorController：点击圆点复位经 runMutation 记录独立撤销 / 重做，no-op 不记历史', () => {
  const controller = new EditorController(baseState);
  let moved = documentMod.moveArrowAnchor(controller.getSnapshot(), baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  moved = documentMod.moveArrowAnchor(moved, baseSheet.id, produceArrow.id, 'target', targetAnchor);
  // 拖动落定：瞬态手势合并为一步。
  controller.beginTransient();
  controller.setTransient(moved);
  controller.endTransient();
  assert.equal(controller.historyLength, 1);
  // 点击复位：与 App.handleResetArrowAnchor 相同的 runMutation 路径。
  const changed = controller.runMutation((prev) =>
    documentMod.resetArrowAnchor(prev, baseSheet.id, produceArrow.id, 'source'),
  );
  assert.equal(changed, true);
  assert.equal(controller.historyLength, 2);
  assert.deepEqual(controller.getSnapshot().layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { target: targetAnchor },
  });
  assert.equal(controller.getSnapshot().doc, baseState.doc);
  controller.undo();
  assert.deepEqual(controller.getSnapshot().layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { source: sourceAnchor, target: targetAnchor },
  });
  controller.redo();
  assert.deepEqual(controller.getSnapshot().layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { target: targetAnchor },
  });
  // 复位最后一端并撤销 / 重做：删除属性与恢复锚点一致。
  assert.equal(
    controller.runMutation((prev) =>
      documentMod.resetArrowAnchor(prev, baseSheet.id, produceArrow.id, 'target'),
    ),
    true,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(controller.getSnapshot().layout.sheets[0], 'arrowAnchors'),
    false,
  );
  controller.undo();
  assert.deepEqual(controller.getSnapshot().layout.sheets[0].arrowAnchors, {
    [produceArrow.id]: { target: targetAnchor },
  });
  controller.redo();
  assert.equal(controller.getSnapshot().layout.sheets[0].arrowAnchors, undefined);
  // no-op 复位不产生空历史。
  const history = controller.historyLength;
  assert.equal(
    controller.runMutation((prev) =>
      documentMod.resetArrowAnchor(prev, baseSheet.id, produceArrow.id, 'target'),
    ),
    false,
  );
  assert.equal(controller.historyLength, history);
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

check('renameElement：改名迁移箭头 id 后再点击复位仍生效，旧 id 为 no-op', () => {
  let state = documentMod.moveArrowAnchor(baseState, baseSheet.id, produceArrow.id, 'source', sourceAnchor);
  state = documentMod.moveArrowAnchor(state, baseSheet.id, produceArrow.id, 'target', targetAnchor);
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
  assert.ok(newArrow, '改名后应存在新的逻辑箭头 id');
  assert.notEqual(newArrow.id, produceArrow.id);
  assert.equal(documentMod.resetArrowAnchor(renamed, baseSheet.id, produceArrow.id, 'source'), renamed, '旧 id 无锚点 → no-op');
  // 按新 id 先清 source：只保留迁移后的 target，另一页不受影响。
  const resetSource = documentMod.resetArrowAnchor(renamed, baseSheet.id, newArrow.id, 'source');
  assert.deepEqual(resetSource.layout.sheets[0].arrowAnchors, {
    [newArrow.id]: { target: targetAnchor },
  });
  assert.equal(resetSource.doc, renamed.doc, '复位不改业务文档（改名后的文档保持同一引用）');
  // 再清 target：该页 arrowAnchors 属性整体消失，不导出空对象。
  const resetAll = documentMod.resetArrowAnchor(resetSource, baseSheet.id, newArrow.id, 'target');
  assert.equal(Object.prototype.hasOwnProperty.call(resetAll.layout.sheets[0], 'arrowAnchors'), false);
  const raw = JSON.parse(serializeMod.serializeProject(resetAll, baseView, true));
  assert.equal(Object.prototype.hasOwnProperty.call(raw.editor.sheets[0], 'arrowAnchors'), false);
  const parsed = serializeMod.parseProjectText(serializeMod.serializeProject(resetAll, baseView, true));
  assert.equal(parsed.snapshot.layout.sheets[0].arrowAnchors, undefined);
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
  // 自由出入点圆点：外观全部走专用主题 token，不再引用旧灰圈端口 token。
  const tokensCss = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
  assert.equal(tokensCss.includes('--gc-port-ring'), false, '旧端口灰圈 token 已从 tokens.css 删除');
  assert.equal(tokensCss.includes('--gc-port-surface'), false, '旧端口表面 token 已从 tokens.css 删除');
  assert.equal(tokensCss.includes('--gc-port-'), false, 'tokens.css 不保留无消费者的旧 port token');
  assert.equal(edgeCss.includes('--gc-port-'), false, 'edge.css 只消费 --gc-edge-handle-* 专用 token');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(edgeCss), false, 'edge.css 不写颜色字面量');
  assert.equal(/data-theme=['"]light['"]/.test(edgeCss), false, 'edge.css 不写浅色覆盖选择器');
  const handleSourceBlock = /\.edge-handle-source \.edge-handle-dot\s*\{([^}]*)\}/.exec(edgeCss)?.[1] ?? '';
  assert.ok(handleSourceBlock.includes('var(--gc-edge-handle-ring)'));
  assert.ok(handleSourceBlock.includes('var(--gc-edge-handle-source-strength)'));
  assert.ok(handleSourceBlock.includes('var(--gc-edge-handle-source-ink)'));
  assert.ok(handleSourceBlock.includes('var(--gc-edge-handle-glow-strength)'));
  const handleTargetBlock = /\.edge-handle-target \.edge-handle-dot\s*\{([^}]*)\}/.exec(edgeCss)?.[1] ?? '';
  assert.ok(handleTargetBlock.includes('var(--gc-edge-handle-target-surface)'));
  assert.ok(handleTargetBlock.includes('var(--gc-edge-handle-ring)'));
  const handleHoverBlock = /\.edge-handle:hover \.edge-handle-dot\s*\{([^}]*)\}/.exec(edgeCss)?.[1] ?? '';
  assert.ok(handleHoverBlock.includes('var(--gc-edge-handle-hover-strength)'));
  assert.ok(/\.edge-handle:focus[\s\S]*?outline:\s*none/.test(edgeCss), '手柄聚焦不出现浏览器默认焦点框');
  assert.ok(/\.edge-handle:focus[\s\S]*?box-shadow:\s*none/.test(edgeCss), '手柄聚焦不出现额外阴影圈');
  // 深浅主题专用值分别存在：深色=item 原色 / 深色 ring / #0f141c，浅色=旧版混色比例 / 白 ring / #fffdf9。
  const darkBlock = /:root\s*\{([\s\S]*?)\n\}/.exec(tokensCss)?.[1] ?? '';
  const lightBlock = /:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/.exec(tokensCss)?.[1] ?? '';
  assert.ok(darkBlock.includes('--gc-edge-handle-source-strength: 100%'));
  assert.ok(darkBlock.includes('--gc-edge-handle-target-surface: #0f141c'));
  assert.ok(darkBlock.includes('--gc-edge-handle-ring: rgba(10, 13, 18, 0.8)'));
  assert.ok(darkBlock.includes('--gc-edge-handle-glow-strength: 36%'));
  assert.ok(darkBlock.includes('--gc-edge-handle-hover-strength: 26%'));
  assert.ok(lightBlock.includes('--gc-edge-handle-source-strength: 74%'));
  assert.ok(lightBlock.includes('--gc-edge-handle-source-ink: #223346'));
  assert.ok(lightBlock.includes('--gc-edge-handle-target-strength: 72%'));
  assert.ok(lightBlock.includes('--gc-edge-handle-target-ink: #233447'));
  assert.ok(lightBlock.includes('--gc-edge-handle-target-surface: #fffdf9'));
  assert.ok(lightBlock.includes('--gc-edge-handle-ring: rgba(255, 255, 255, 0.95)'));
  assert.ok(lightBlock.includes('--gc-edge-handle-glow-strength: 34%'));
  assert.ok(lightBlock.includes('--gc-edge-handle-hover-strength: 28%'));
  // 兼容别名：hero / connector 同时带新旧类名，CSS 同时覆盖新旧选择器，旧外部测试仍可命中。
  const inspectorTsx = readFileSync(
    new URL('../src/loom/components/EdgeInspector.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(inspectorTsx.includes('className="edge-hero material-hero"'));
  assert.ok(inspectorTsx.includes('className="edge-hero-dot material-hero-dot"'));
  assert.ok(inspectorTsx.includes('className="flow-connector-value flow-connector-rate"'));
  assert.ok(/\.edge-panel \.edge-hero,\s*\.edge-panel \.material-hero\s*\{/.test(edgeCss), 'hero 新类名与旧兼容别名均由样式覆盖');
  assert.ok(/\.edge-panel \.edge-hero-dot,\s*\.edge-panel \.material-hero-dot\s*\{/.test(edgeCss));
  assert.ok(/\.edge-panel \.flow-connector-value,\s*\.edge-panel \.flow-connector-rate\s*\{/.test(edgeCss));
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
    '引用连线 · 字段「{field}」 · ×{amount}',
    '{kind} · 字段「{field}」',
    '字典键引用',
    '字典值引用',
    '数组元素引用',
    '字段引用',
    '上游 · 引用方卡片',
    '上游 · 被引用卡片',
    '下游 · 被引用卡片',
    '下游 · 引用方卡片',
    '{type} · 持有字段「{field}」 ×{amount}',
    '{type} · 持有字段「{field}」',
    '{type} · 被字段「{field}」引用',
    '引用方',
    '被引用方',
    '引用字段',
    '引用方式',
    '引用值',
    '连线详情',
    '关闭连线详情',
    '连线根据卡片字段里的引用自动生成；修改字段里的引用值就会同步增删。拖动圆点可沿卡片四边调整出入点；点击已固定的圆点可恢复自动位置。',
    '删除连线只会移除对应字段里的引用值，不会删除卡片。',
    '{name} · ×{amount}。点击查看连线。',
    '{name} · 字段「{field}」引用。点击查看连线。',
    '{name}：{label}',
    '连线起点：{name}，拖动可移动出入点',
    '连线入点：{name}，拖动可移动出入点',
    '拖动这个出入点，可沿卡片四边自由移动',
    '选择「{name}」',
    'REFERENCE LINK',
    '自动',
    '自定义',
    '卡片主色模式',
    '按卡片名称自动取色',
    '该类型所有卡片统一使用',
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
    for (const removed of [
      '产出连线 · 满速 {rate} / 分',
      '消耗连线 · 满速 {rate} / 分',
      '产出连线 · 每批 ×{amount}',
      '消耗连线 · 每批 ×{amount}',
      '配方满速节拍',
      '{rate} 批/分',
      '{name} · 产出 {rate}/分。点击查看连线。',
      '{name} · 消耗 ×{amount}/批（满速 {rate}/分）。点击查看连线。',
      '所属配方',
      '生产建筑',
      '每批产出',
      '每批消耗',
      '产出物料',
      '消耗物料',
      'MATERIAL LINK',
    ]) {
      assert.equal(removed in dict, false, `${locale} 仍残留已移除的速率 / 配方专属文案：${removed}`);
    }
  }
});

check('连线展示与右栏泛化且无速度 / 配方专属文案残留', () => {
  const edgeTs = readFileSync(new URL('../src/loom/edgePresentation.ts', import.meta.url), 'utf8');
  const inspectorTsx = readFileSync(
    new URL('../src/loom/components/EdgeInspector.tsx', import.meta.url),
    'utf8',
  );
  const canvasTsx = readFileSync(
    new URL('../src/loom/components/Canvas.tsx', import.meta.url),
    'utf8',
  );
  for (const [name, text] of [
    ['edgePresentation.ts', edgeTs],
    ['EdgeInspector.tsx', inspectorTsx],
    ['Canvas.tsx', canvasTsx],
  ]) {
    assert.equal(/满速|\/分|批\/分|每批耗时|生产建筑|配方满速节拍|batchesPerMinute/.test(text), false, `${name} 不应再出现速度 / 配方专属读取或文案`);
  }
  // 纯函数不得读取任何字段名：数值只来自 dict-key + holder 字段值字典 + 有限正数。
  assert.equal(/resolveHolderValue\([^)]*['"]/.test(edgeTs), false, 'describeEdge 不应按字段名读取值');
  assert.ok(!/rate\s*[:=]|duration\s*[:=]|building\s*[:=]|batchesPerMinute\s*[:=]/.test(edgeTs));
  assert.equal(/\.type\s*===\s*['"]|\.name\s*===\s*['"](配方|物品|建筑|产物|原料)/.test(edgeTs), false, '不应按内置类型名或字段名分支');
  // 右栏不再按数值 / 配方身份切换两套皮肤，只保留通用连线详情文案。
  assert.equal(inspectorTsx.includes('MATERIAL LINK'), false);
  assert.ok(inspectorTsx.includes("t('引用值')"));
  assert.ok(inspectorTsx.includes("t('引用方式')"));
  assert.ok(inspectorTsx.includes('flow-connector-value'));
  // 点击复位链路：文档纯函数 + App 的 runMutation + Canvas 无拖动 pointerup 分支。
  const appTsx = readFileSync(new URL('../src/loom/App.tsx', import.meta.url), 'utf8');
  assert.ok(appTsx.includes('resetArrowAnchor'));
  assert.ok(appTsx.includes('onResetArrowAnchor={handleResetArrowAnchor}'));
  assert.ok(appTsx.includes('runMutation((prev) => resetArrowAnchor(prev, sheetId, arrowId, end))'));
  assert.ok(canvasTsx.includes('hadCustomAnchor'));
  assert.ok(canvasTsx.includes('handlersRef.current.onResetArrowAnchor?.(arrowId, end)'));
  assert.ok(canvasTsx.includes('hasCustomAnchor'));
});

check('卡片主色自动选项：设置面板提供自动 / 自定义分段，颜色输入始终可用，画布 / PNG / 箭头共用来源卡片主色', () => {
  const panel = readFileSync(
    new URL('../src/loom/components/EnumSettingsPanel.tsx', import.meta.url),
    'utf8',
  );
  const card = readFileSync(new URL('../src/loom/components/ElementCard.tsx', import.meta.url), 'utf8');
  const png = readFileSync(new URL('../src/loom/png.ts', import.meta.url), 'utf8');
  const edgeTs = readFileSync(new URL('../src/loom/edgePresentation.ts', import.meta.url), 'utf8');
  // 设置面板：自动 / 自定义分段 + 始终渲染的 ColorInput
  assert.ok(panel.includes('testId="config-card-color-mode"'));
  assert.ok(panel.includes("testId: 'config-card-color-mode-auto'"));
  assert.ok(panel.includes("testId: 'config-card-color-mode-custom'"));
  assert.ok(panel.includes('testId="config-card-color"'));
  assert.ok(panel.includes("label: t('自动')"));
  assert.ok(panel.includes("t('自定义')"));
  assert.ok(panel.includes("t('按卡片名称自动取色')"));
  assert.ok(panel.includes('updateCardStyle({ color: undefined })'), '清除 / 自动应省略 color');
  assert.ok(panel.includes('updateCardStyle({ color: next })'), '直接输入颜色即视为自定义');
  assert.equal(panel.includes('disabled={cardColorMode'), false, '自动模式下颜色输入不可被禁用');
  // 卡片主色跟随共享 helper
  assert.ok(card.includes('cardElementColor(type, name)'));
  assert.equal(card.includes('typeColor('), false, 'ElementCard 不再使用类型色');
  // PNG 卡片与箭头同步
  assert.ok(png.includes('cardElementColor(type, elementName)'));
  assert.ok(png.includes('color: describeEdge(doc, arrow).color'));
  assert.ok(png.includes('drawArrow(ctx, arrow.geometry, arrow.color)'));
  assert.equal(png.includes('palette.arrow'), false, 'PNG 箭头不再使用固定的灰蓝调色板');
  // 箭头展示层：取 arrow.from 的类型 + 名称，不再取 referenced
  assert.ok(edgeTs.includes('cardElementColor(fromType, arrow.from.name)'));
  assert.ok(edgeTs.includes('getType(doc, arrow.from.type)'));
  assert.equal(/itemColor\(referenced/.test(edgeTs), false);
  // 折叠隐藏提示：短箭头与带圈数字圆环取可见引用卡片主色，不再使用固定 accent
  const canvas = readFileSync(new URL('../src/loom/components/Canvas.tsx', import.meta.url), 'utf8');
  const canvasCss = readFileSync(new URL('../src/loom/components/canvas.css', import.meta.url), 'utf8');
  const canvasSchemaImport = canvas.match(/import \{([^}]*)\} from '\.\.\/schema'/)?.[1] ?? '';
  for (const helperName of ['cardElementColor', 'getType', 'elementLabelFor']) {
    assert.ok(
      canvasSchemaImport.includes(helperName),
      `Canvas 应从 schema 引入 ${helperName}（实际：import {${canvasSchemaImport}}）`,
    );
  }
  assert.ok(
    canvas.includes('color: cardElementColor(typeByName.get(entry.holder.type), entry.holder.name)'),
    '折叠提示主色取可见引用卡片（entry.holder）的类型与名称',
  );
  assert.ok(canvas.includes("'--collapsed-color': indicator.color"));
  const collapsedStart = canvasCss.indexOf('.collapsed-indicator');
  const collapsedEnd = canvasCss.indexOf('/* ── 表格事件边界');
  assert.ok(collapsedStart >= 0 && collapsedEnd > collapsedStart, '找到折叠提示样式段');
  const collapsedCss = canvasCss.slice(collapsedStart, collapsedEnd);
  assert.ok(collapsedCss.includes('border: 1px solid var(--collapsed-color, var(--gc-accent))'));
  assert.ok(collapsedCss.includes('border-color: var(--collapsed-color, var(--gc-accent))'));
  assert.ok(
    collapsedCss.includes(
      'background: color-mix(in srgb, var(--collapsed-color, var(--gc-accent)) 16%, var(--gc-surface-2))',
    ),
  );
  assert.ok(collapsedCss.includes('background: var(--collapsed-color, var(--gc-accent))'));
  assert.ok(collapsedCss.includes('border-left: 6px solid var(--collapsed-color, var(--gc-accent))'));
  // accent 只允许作为 --collapsed-color 缺失时的回退，折叠提示内不得再用固定 accent 或写死色值
  assert.equal(
    /var\(--gc-accent\)/.test(collapsedCss.replaceAll('var(--collapsed-color, var(--gc-accent))', '')),
    false,
  );
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(collapsedCss), false, '折叠提示不写死具体色值');
  // 键盘焦点样式保留
  assert.ok(collapsedCss.includes('box-shadow: 0 0 0 2px var(--gc-focus-outline), var(--gc-shadow-2)'));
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
