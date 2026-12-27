#!/usr/bin/env node
/**
 * 显示层多语言接入 · 轻量纯函数回归。
 *
 * 不启动 Electron / 不渲染 React：用 jiti 加载 TS 模块，覆盖：
 *  - choiceOptionDisplayFor 的 inline 选项译文 / reference 元素名称译文 / 语言回退；
 *  - formatFieldValue / formatScalarValue 对单选、多选、数组、字典键与多语言字段的译文；
 *  - matchChoiceKey：原始键优先、显示名唯一匹配回键、歧义不解析、大小写回退；
 *  - resourceCategoryLabelFor：资源分类选项标题译文且不改键。
 *
 * 用法：node tests/localized-display.mjs
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const resourceMod = await jiti.import('../src/loom/resource.ts');
const choiceUi = await jiti.import('../src/loom/components/fields/choice.ts');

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

function blankState() {
  return documentMod.createBlankEditorSnapshot();
}

function createType(state, name, fields) {
  return documentMod.createEnumType(state, { name, primary: false, cardFields: [], fields }).state;
}

function typeOf(state, typeName) {
  const type = schema.getType(state.doc, typeName);
  assert.ok(type, `类型「${typeName}」应存在`);
  return type;
}

function fieldOf(state, typeName, fieldName) {
  const field = schema.getField(typeOf(state, typeName), fieldName);
  assert.ok(field, `字段「${typeName}.${fieldName}」应存在`);
  return field;
}

function inlineSingle(options, labels, extra = {}) {
  return {
    ...schema.makeInlineEnumSpec(options, false),
    ...(labels ? { optionLabels: labels } : {}),
    ...extra,
  };
}

function inlineMulti(options, labels, extra = {}) {
  return {
    ...schema.makeInlineEnumSpec(options, true),
    ...(labels ? { optionLabels: labels } : {}),
    ...extra,
  };
}

function inlineKey(options, labels) {
  return {
    kind: 'enum',
    source: 'inline',
    enumType: '',
    options: [...options],
    ...(labels ? { optionLabels: labels } : {}),
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
  };
}

/** 基础文档：类别（甲→Alpha / 乙→Beta），物品含 inline 字段、数组、字典、引用与多语言字段。 */
function makeBaseState() {
  let state = blankState();
  state = createType(state, '类别', []);
  state = documentMod.addElement(state, '类别', '甲').state;
  state = documentMod.addElement(state, '类别', '乙').state;
  state = documentMod.setElementLabelValue(state, '类别', '甲', 'en-US', 'Alpha').state;
  state = documentMod.setElementLabelValue(state, '类别', '乙', 'en-US', 'Beta').state;

  state = createType(state, '物品X', [
    inlineSingle(['红', '绿'], { 红: { 'en-US': 'Red' }, 绿: { 'en-US': 'Green' } }, { name: '主色', default: '红' }),
    inlineMulti(['红', '绿'], { 红: { 'en-US': 'Red' }, 绿: { 'en-US': 'Green' } }, { name: '多色', default: [] }),
    {
      name: '色数组',
      type: 'array',
      element: inlineSingle(['红', '绿'], { 红: { 'en-US': 'Red' }, 绿: { 'en-US': 'Green' } }),
      default: [],
    },
    {
      name: '字典',
      type: 'dict',
      key: inlineKey(['甲', '乙'], { 甲: { 'en-US': 'Jia' }, 乙: { 'en-US': 'Yi' } }),
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 1 },
      valueByKey: {},
      default: {},
    },
    { ...schema.makeReferenceEnumSpec('类别', false), name: '引用色', default: '甲' },
    {
      ...schema.makeReferenceEnumSpec('类别', false),
      name: '本地引用',
      localized: true,
      default: '甲',
    },
  ]);
  state = documentMod.addElement(state, '物品X', '样本').state;
  return state;
}

const docDefault = makeBaseState().doc;

/* ── 1. 统一解析 helper ───────────────────────────────────── */

check('1a choiceOptionDisplayFor：inline 选项译文、reference 元素译文、键回退', () => {
  const inline = { source: 'inline', options: ['红', '绿'], optionLabels: { 红: { 'en-US': 'Red' } } };
  const ref = { source: 'reference', enumType: '类别', options: [] };
  assert.equal(schema.choiceOptionDisplayFor(inline, '红', docDefault, 'en-US'), 'Red');
  assert.equal(schema.choiceOptionDisplayFor(inline, '红', docDefault), '红');
  assert.equal(schema.choiceOptionDisplayFor(inline, '绿', docDefault, 'en-US'), '绿');
  assert.equal(schema.choiceOptionDisplayFor(ref, '甲', docDefault, 'en-US'), 'Alpha');
  assert.equal(schema.choiceOptionDisplayFor(ref, '甲', docDefault), '甲');
  assert.equal(schema.choiceOptionDisplayFor(ref, '乙', docDefault, 'zh-CN'), '乙');
  assert.equal(schema.choiceOptionDisplayFor(ref, '未知', docDefault, 'en-US'), '未知');
  assert.equal(schema.choiceOptionDisplayFor(undefined, '红', docDefault, 'en-US'), '红');
  // 请求语言缺失 → displayLanguage
  const enDisplay = makeBaseState();
  const next = documentMod.updateLocalization(enDisplay, { displayLanguage: 'en-US' }).state.doc;
  assert.equal(schema.choiceOptionDisplayFor(inline, '红', next, 'ja-JP'), 'Red');
  assert.equal(schema.choiceOptionDisplayFor(ref, '甲', next, 'ja-JP'), 'Alpha');
  // 旧 helper 保持兼容（仅 inline）
  assert.equal(schema.choiceOptionLabelFor(ref, '甲', next, 'en-US'), '甲');
});

/* ── 2. 格式化与导出文本 ─────────────────────────────────── */

check('2a formatScalarValue / formatFieldValue：枚举选中值按语言显示译文', () => {
  const mainColor = fieldOf({ doc: docDefault }, '物品X', '主色');
  assert.equal(schema.formatFieldValue(mainColor, '红', docDefault, 'en-US'), 'Red');
  assert.equal(schema.formatFieldValue(mainColor, '红', docDefault), '红');
  assert.equal(
    schema.formatScalarValue(mainColor, '红', docDefault, { language: 'en-US' }),
    'Red',
  );
  const multi = fieldOf({ doc: docDefault }, '物品X', '多色');
  assert.equal(schema.formatFieldValue(multi, ['红', '绿'], docDefault, 'en-US'), 'Red、Green');
  const ref = fieldOf({ doc: docDefault }, '物品X', '引用色');
  assert.equal(schema.formatFieldValue(ref, '甲', docDefault, 'en-US'), 'Alpha');
  assert.equal(schema.formatFieldValue(ref, '', docDefault, 'en-US'), '未分类');
  // 字典 valueByKey / 类型同 spec 时，选项译文同样生效
  assert.equal(
    schema.formatScalarValue(
      { ...inlineSingle(['红', '绿'], { 红: { 'en-US': 'Red' } }) },
      '红',
      docDefault,
      { language: 'en-US' },
    ),
    'Red',
  );
});

check('2b 数组 / 字典 / 多语言字段：语言贯穿且字典键名称按译文显示', () => {
  const arrayField = fieldOf({ doc: docDefault }, '物品X', '色数组');
  assert.equal(schema.formatFieldValue(arrayField, ['红', '绿'], docDefault, 'en-US'), 'Red、Green');
  const dict = fieldOf({ doc: docDefault }, '物品X', '字典');
  assert.equal(schema.formatFieldValue(dict, { 甲: 2, 乙: 1 }, docDefault, 'en-US'), 'Jia ×2、Yi ×1');
  assert.equal(schema.formatFieldValue(dict, { 甲: 2 }, docDefault), '甲 ×2');
  const localized = fieldOf({ doc: docDefault }, '物品X', '本地引用');
  assert.equal(
    schema.formatFieldValue(localized, { 'zh-CN': '甲', 'en-US': '乙' }, docDefault, 'en-US'),
    'Beta',
  );
  // 未指定 language 时默认 displayLanguage（切到 en-US 后无需显式参数）
  const enState = documentMod.updateLocalization(blankStateLike(docDefault), { displayLanguage: 'en-US' }).state;
  const enDoc = enState.doc;
  assert.equal(
    schema.formatFieldValue(fieldOf({ doc: enDoc }, '物品X', '主色'), '红', enDoc),
    'Red',
  );
  assert.equal(
    schema.formatFieldValue(fieldOf({ doc: enDoc }, '物品X', '字典'), { 甲: 2 }, enDoc),
    'Jia ×2',
  );
});

/** 把测试文档放回一个可写入的 snapshot，用于修改 displayLanguage。 */
function blankStateLike(doc) {
  return { ...blankState(), doc };
}

/* ── 3. 选择输入解析回键 ─────────────────────────────────── */

check('3a matchChoiceKey：键优先、显示名唯一匹配回键、歧义与精确匹配', () => {
  const labels = { A: 'Alpha', B: 'Beta', Alpha: 'Alpha-key' };
  const labelFor = (option) => labels[option] ?? option;
  const options = ['A', 'B', 'Alpha'];
  // 显示名与另一个键重名时，原始键优先
  assert.deepEqual(choiceUi.matchChoiceKey('Alpha', options, labelFor), { key: 'Alpha', ambiguous: false });
  // 显示名唯一匹配回原始键
  assert.deepEqual(choiceUi.matchChoiceKey('Beta', options, labelFor), { key: 'B', ambiguous: false });
  // 原始键精确匹配
  assert.deepEqual(choiceUi.matchChoiceKey('A', options, labelFor), { key: 'A', ambiguous: false });
  // 只做精确匹配：不改写大小写，不猜测新键（未配置译文时行为与原来一致）
  assert.deepEqual(choiceUi.matchChoiceKey('beta', options, labelFor), { key: null, ambiguous: false });
  assert.deepEqual(choiceUi.matchChoiceKey('alpha-key', options, labelFor), { key: null, ambiguous: false });
  // 无匹配 / 空输入
  assert.deepEqual(choiceUi.matchChoiceKey('Gamma', options, labelFor), { key: null, ambiguous: false });
  assert.deepEqual(choiceUi.matchChoiceKey('  ', options, labelFor), { key: null, ambiguous: false });
  // 显示名对应多个键 → 歧义，不得当成新键创建
  assert.deepEqual(choiceUi.matchChoiceKey('Same', ['X', 'Y'], () => 'Same'), {
    key: null,
    ambiguous: true,
  });
  // inline 选项没有任何译文时，键与显示名完全一致
  assert.deepEqual(choiceUi.matchChoiceKey('红', ['红', '绿'], (option) => option), {
    key: '红',
    ambiguous: false,
  });
});

/* ── 4. 资源分类显示 ─────────────────────────────────────── */

check('4a resourceCategoryLabelFor：分类选项译文用于显示，key / label 不变', () => {
  let state = blankState();
  state = resourceMod.addResourceCategory(state, '物品', '矿石').state;
  const type = typeOf(state, '物品');
  const meta = structuredClone({
    name: type.name,
    primary: type.primary,
    cardFields: type.cardFields,
    fields: type.fields,
  });
  const category = meta.fields.find((field) => field.name === '类型');
  category.optionLabels = { 矿石: { 'en-US': 'Ore' } };
  state = documentMod.updateEnumType(state, '物品', meta).state;

  const subs = resourceMod.resourceSubcategories(state.doc, '物品');
  assert.deepEqual(subs.filter((item) => item.kind === 'sub').map((item) => item.key), ['矿石']);
  assert.equal(resourceMod.resourceCategoryLabelFor(state.doc, '物品', '矿石', 'en-US'), 'Ore');
  assert.equal(resourceMod.resourceCategoryLabelFor(state.doc, '物品', '矿石'), '矿石');
  assert.equal(resourceMod.resourceCategoryLabelFor(state.doc, '物品', '矿石', 'zh-CN'), '矿石');
  assert.equal(resourceMod.resourceCategoryLabelFor(state.doc, '不存在', '矿石', 'en-US'), '矿石');
  assert.equal(resourceMod.resourceCategoryLabelFor(state.doc, '物品', '__none__', 'en-US'), '__none__');
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n显示层多语言接入 · 纯函数回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
