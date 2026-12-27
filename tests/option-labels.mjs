#!/usr/bin/env node
/**
 * 自定义选项多语言 · 轻量模型回归。
 *
 * 不启动 Electron：用 jiti 直接加载 src/loom 的 TS 模型，覆盖：
 *  - 内联字段 / 嵌套枚举 / 字典键与值 / valueByKey 的 optionLabels 保存、序列化与解析往返；
 *  - 引用来源不持有 / 不序列化 optionLabels；
 *  - 展示回退顺序（请求语言 → displayLanguage → 选项键）；
 *  - 语言列表变更 / 非法结构校验 / 脏工程清洗；
 *  - addEnumOption / renameEnumOption / removeEnumOption / updateEnumType（含 optionRenames 提示路径）
 *    与资源分类同步；
 *  - 设置面板纯映射（choice.ts）保留译文。
 *
 * 用法：node tests/option-labels.mjs
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');
const resourceMod = await jiti.import('../src/loom/resource.ts');
const choiceMod = await jiti.import('../src/loom/components/field-settings/choice.ts');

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
  if (pattern instanceof RegExp) assert.match(text, pattern, `${message || '错误信息不符'}：实际「${text}」`);
  else if (typeof pattern === 'string') {
    assert.ok(text.includes(pattern), `${message || '错误信息不符'}：期望包含「${pattern}」，实际「${text}」`);
  }
  return thrown;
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

function inlineKey(options, labels, extra = {}) {
  return {
    kind: 'enum',
    source: 'inline',
    enumType: '',
    options: [...options],
    ...(labels ? { optionLabels: labels } : {}),
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    ...extra,
  };
}

function createType(state, name, fields, extra = {}) {
  return documentMod.createEnumType(state, {
    name,
    primary: false,
    cardFields: [],
    fields,
    ...extra,
  }).state;
}

function fieldOf(state, typeName, fieldName) {
  const type = schema.getType(state.doc, typeName);
  assert.ok(type, `类型「${typeName}」应存在`);
  const field = schema.getField(type, fieldName);
  assert.ok(field, `字段「${typeName}.${fieldName}」应存在`);
  return field;
}

function typeOf(state, typeName) {
  const type = schema.getType(state.doc, typeName);
  assert.ok(type, `类型「${typeName}」应存在`);
  return type;
}

function metaFromState(state, typeName) {
  const type = typeOf(state, typeName);
  return structuredClone({
    name: type.name,
    primary: type.primary,
    cardFields: type.cardFields,
    fields: type.fields,
  });
}

/** 基础文档：内联译文覆盖顶层字段 / 数组元素 / 字典键 / 字典值 / valueByKey，且含引用字段。 */
function makeBaseState() {
  let state = documentMod.createBlankEditorSnapshot();
  state = createType(state, '配色', [
    inlineSingle(['红', '绿'], { 红: { 'en-US': 'Red' }, 绿: { 'en-US': 'Green' } }, { name: '主色', default: '红' }),
    inlineSingle(['无译文'], undefined, { name: '纯内联', default: '' }),
    {
      name: '常用',
      type: 'array',
      element: inlineMulti(['A', 'B'], { A: { 'en-US': 'Alpha' } }),
      default: [],
    },
    {
      name: '字典',
      type: 'dict',
      key: inlineKey(['甲', '乙'], { 甲: { 'en-US': 'Jia' } }),
      value: inlineSingle(['红', '蓝'], { 红: { 'en-US': 'Red' } }),
      valueByKey: { 甲: inlineSingle(['x', 'y'], { x: { 'en-US': 'X' } }) },
      default: {},
    },
    {
      ...schema.makeReferenceEnumSpec('配色', false),
      name: '引用色',
      default: '',
    },
  ]);
  return state;
}

/* ── 1. 保存 + 序列化 + 解析往返 ───────────────────────────── */

check('1a 创建类型：各类内联槽位保留 optionLabels，引用字段不带', () => {
  const state = makeBaseState();
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, {
    红: { 'en-US': 'Red' },
    绿: { 'en-US': 'Green' },
  });
  assert.equal('optionLabels' in fieldOf(state, '配色', '纯内联'), false);
  assert.deepEqual(fieldOf(state, '配色', '常用').element.optionLabels, { A: { 'en-US': 'Alpha' } });
  const dict = fieldOf(state, '配色', '字典');
  assert.deepEqual(dict.key.optionLabels, { 甲: { 'en-US': 'Jia' } });
  assert.deepEqual(dict.value.optionLabels, { 红: { 'en-US': 'Red' } });
  assert.deepEqual(dict.valueByKey['甲'].optionLabels, { x: { 'en-US': 'X' } });
  assert.equal('optionLabels' in fieldOf(state, '配色', '引用色'), false);
});

check('1b editor.schema 写出 optionLabels；无译文 / 引用不写出该键', () => {
  const state = makeBaseState();
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const fields = payload.editor.schema['配色'].fields;
  const byName = (name) => fields.find((field) => field.name === name);
  assert.deepEqual(byName('主色').optionLabels, {
    红: { 'en-US': 'Red' },
    绿: { 'en-US': 'Green' },
  });
  assert.equal('optionLabels' in byName('纯内联'), false);
  assert.deepEqual(byName('常用').element.optionLabels, { A: { 'en-US': 'Alpha' } });
  const dictOut = byName('字典');
  assert.deepEqual(dictOut.key.optionLabels, { 甲: { 'en-US': 'Jia' } });
  assert.deepEqual(dictOut.value.optionLabels, { 红: { 'en-US': 'Red' } });
  assert.deepEqual(dictOut.valueByKey['甲'].optionLabels, { x: { 'en-US': 'X' } });
  assert.equal('optionLabels' in byName('引用色'), false);
});

check('1c 序列化 → parseProject → 再序列化字节级往返，译文保留', () => {
  const state = makeBaseState();
  const view = serializeMod.buildInitialView(state.layout);
  const json = serializeMod.serializeProject(state, view, true);
  const parsed = serializeMod.parseProjectText(json);
  assert.equal(serializeMod.serializeProject(parsed.snapshot, parsed.view, true), json);
  const doc = parsed.snapshot.doc;
  assert.deepEqual(
    schema.getField(schema.getType(doc, '配色'), '主色').optionLabels,
    { 红: { 'en-US': 'Red' }, 绿: { 'en-US': 'Green' } },
  );
  const dict = schema.getField(schema.getType(doc, '配色'), '字典');
  assert.deepEqual(dict.key.optionLabels, { 甲: { 'en-US': 'Jia' } });
  assert.deepEqual(dict.valueByKey['甲'].optionLabels, { x: { 'en-US': 'X' } });
});

check('1d 序列化 optionLabels 的 "__proto__" 选项键安全写出，不触发原型赋值', () => {
  let state = documentMod.createBlankEditorSnapshot();
  state = documentMod.createEnumType(state, {
    name: '原型选项',
    primary: false,
    cardFields: [],
    fields: [
      {
        ...schema.makeInlineEnumSpec(JSON.parse('["__proto__"]'), false),
        name: '字段',
        optionLabels: JSON.parse('{"__proto__":{"en-US":"Proto"}}'),
        default: '',
      },
    ],
  }).state;
  const payload = serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout));
  const labels = payload.editor.schema['原型选项'].fields[0].optionLabels;
  assert.equal(Object.prototype.hasOwnProperty.call(labels, '__proto__'), true);
  assert.equal(labels['__proto__']['en-US'], 'Proto');
  assert.equal(JSON.stringify(labels), '{"__proto__":{"en-US":"Proto"}}');
});

/* ── 2. 显示回退顺序 ───────────────────────────────────────── */

check('2a optionLabelFor 回退：请求语言 → displayLanguage → 选项键', () => {
  const doc = { localization: { languages: ['zh-CN', 'en-US'], displayLanguage: 'zh-CN' } };
  const labels = {
    红: { 'zh-CN': '红色', 'en-US': 'Red' },
    绿: { 'en-US': 'Green' },
  };
  assert.equal(schema.optionLabelFor(labels, '红', doc), '红色');
  assert.equal(schema.optionLabelFor(labels, '红', doc, 'en-US'), 'Red');
  // 请求语言缺失 → displayLanguage
  assert.equal(schema.optionLabelFor(labels, '红', doc, 'ja-JP'), '红色');
  // 请求语言与 displayLanguage 都缺失 → 选项键
  assert.equal(schema.optionLabelFor(labels, '绿', doc, 'ja-JP'), '绿');
  // 请求语言缺失且 displayLanguage 也无译文 → 选项键
  assert.equal(schema.optionLabelFor(labels, '绿', doc), '绿');
  // 未选择目标语言时缺省 displayLanguage
  assert.equal(schema.optionLabelFor(labels, '红', doc, ''), '红色');
  // 没有译文 / 非内联回退选项键
  assert.equal(schema.optionLabelFor(undefined, '红', doc, 'en-US'), '红');
  assert.equal(schema.choiceOptionLabelFor({ source: 'inline', options: ['红'], optionLabels: labels }, '红', doc, 'en-US'), 'Red');
  assert.equal(
    schema.choiceOptionLabelFor({ source: 'reference', options: [], optionLabels: labels }, '红', doc, 'en-US'),
    '红',
  );
});

/* ── 3. 规范化 / 校验 / 清洗 ───────────────────────────────── */

check('3a 校验：结构合法接受；未知选项键 / 未启用语言 / 非字符串 / 超长 / 控制字符被拒绝', () => {
  const make = (labels) => {
    let state = documentMod.createBlankEditorSnapshot();
    return createType(state, '校验', [
      inlineSingle(['红', '绿'], labels, { name: '颜色', default: '' }),
    ]);
  };
  assert.doesNotThrow(() => make({ 红: { 'en-US': 'Red' }, 绿: { 'zh-CN': '绿色' } }));
  expectThrows(() => make({ 不存在: { 'en-US': 'X' } }), /不在选项|译文/);
  expectThrows(() => make({ 红: { 'fr-FR': 'Rouge' } }), /未启用/);
  expectThrows(() => make({ 红: { 'en-US': 123 } }), /必须是文本/);
  expectThrows(() => make({ 红: { 'en-US': 'x'.repeat(61) } }), /不能超过 60/);
  expectThrows(() => make({ 红: { 'en-US': 'a\u0001b' } }), /控制字符/);
  expectThrows(() => make({ 红: 'Red' }), /译文不合法/);
});

check('3b 校验：引用来源携带 optionLabels 被拒绝', () => {
  let state = documentMod.createBlankEditorSnapshot();
  expectThrows(
    () =>
      createType(state, '校验引用', [
        {
          ...schema.makeReferenceEnumSpec('校验引用', false),
          name: '引用',
          default: '',
          optionLabels: { 甲: { 'en-US': 'A' } },
        },
      ]),
    /不需要翻译文本/,
  );
});

check('3c 语言列表变更：被移除语言的译文在 reconcile 中丢弃，其它保留', () => {
  let state = makeBaseState();
  state = documentMod.updateLocalization(state, { languages: ['zh-CN', 'ja-JP'], displayLanguage: 'zh-CN' }).state;
  // 只有 en-US 译文 → 移除 en-US 后整组消失
  assert.equal('optionLabels' in fieldOf(state, '配色', '主色'), false);
  assert.equal('optionLabels' in fieldOf(state, '配色', '字典').key, false);

  // 重新加回 en-US 并保存 zh-CN + en-US 双语
  state = documentMod.updateLocalization(state, { languages: ['zh-CN', 'ja-JP', 'en-US'], displayLanguage: 'zh-CN' }).state;
  const meta = metaFromState(state, '配色');
  meta.fields[0].optionLabels = { 红: { 'zh-CN': '红色', 'en-US': 'Red', 'ja-JP': '赤' } };
  state = documentMod.updateEnumType(state, '配色', meta).state;
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, {
    红: { 'zh-CN': '红色', 'ja-JP': '赤', 'en-US': 'Red' },
  });
  state = documentMod.updateLocalization(state, { languages: ['zh-CN', 'ja-JP'], displayLanguage: 'zh-CN' }).state;
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, { 红: { 'zh-CN': '红色', 'ja-JP': '赤' } });
});

check('3d 脏工程清洗：reconcile 丢弃未知选项 / 未知语言 / 空译文，引用来源丢弃整组译文', () => {
  const state = makeBaseState();
  const view = serializeMod.buildInitialView(state.layout);
  const payload = JSON.parse(JSON.stringify(serializeMod.exportProject(state, view)));
  const fields = payload.editor.schema['配色'].fields;
  const main = fields.find((field) => field.name === '主色');
  main.optionLabels = {
    红: { 'en-US': 'Red', 'fr-FR': 'Rouge' },
    不存在: { 'en-US': 'X' },
    绿: { 'en-US': '   ' },
  };
  const ref = fields.find((field) => field.name === '引用色');
  ref.optionLabels = { 甲: { 'en-US': 'A' } };
  const parsed = serializeMod.parseProject(payload);
  const doc = parsed.snapshot.doc;
  assert.deepEqual(schema.getField(schema.getType(doc, '配色'), '主色').optionLabels, { 红: { 'en-US': 'Red' } });
  assert.equal('optionLabels' in schema.getField(schema.getType(doc, '配色'), '引用色'), false);
});

/* ── 4. 选项增删改同步 ─────────────────────────────────────── */

check('4a renameEnumOption / removeEnumOption / addEnumOption 同步译文键', () => {
  let state = makeBaseState();
  state = documentMod.renameEnumOption(state, '配色', '主色', '红', '朱红').state;
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, {
    朱红: { 'en-US': 'Red' },
    绿: { 'en-US': 'Green' },
  });
  assert.equal(fieldOf(state, '配色', '主色').default, '朱红');
  state = documentMod.removeEnumOption(state, '配色', '主色', '绿').state;
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, { 朱红: { 'en-US': 'Red' } });
  state = documentMod.addEnumOption(state, '配色', '主色', '蓝').state;
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, { 朱红: { 'en-US': 'Red' } });
});

check('4b 资源分类（小类）改名 / 删除自动同步译文', () => {
  let state = documentMod.createBlankEditorSnapshot();
  state = resourceMod.addResourceCategory(state, '物品', '矿石').state;
  const meta = metaFromState(state, '物品');
  const category = meta.fields.find((field) => field.name === '类型');
  category.optionLabels = { 矿石: { 'en-US': 'Ore' } };
  state = documentMod.updateEnumType(state, '物品', meta).state;
  state = resourceMod.renameResourceCategory(state, '物品', '矿石', '金属').state;
  const renamed = fieldOf(state, '物品', '类型');
  assert.deepEqual(renamed.options, ['金属']);
  assert.deepEqual(renamed.optionLabels, { 金属: { 'en-US': 'Ore' } });
  state = resourceMod.deleteResourceCategory(state, '物品', '金属').state;
  assert.deepEqual(fieldOf(state, '物品', '类型').options, []);
  assert.equal('optionLabels' in fieldOf(state, '物品', '类型'), false);
});

check('4c updateEnumType：界面只改 options、译文挂旧键 + optionRenames 提示 → 校验通过并迁移', () => {
  let state = documentMod.createBlankEditorSnapshot();
  state = createType(state, '选项类型', [
    inlineSingle(['红', '绿'], { 红: { 'en-US': 'Red' } }, { name: '色', default: '' }),
    {
      name: '数组',
      type: 'array',
      element: inlineMulti(['A', 'B'], { A: { 'en-US': 'Alpha' } }),
      default: [],
    },
    {
      name: '字典',
      type: 'dict',
      key: inlineKey(['k1', 'k2'], { k1: { 'en-US': 'K1' } }),
      value: inlineSingle(['v1', 'v2'], { v1: { 'en-US': 'V1' } }),
      valueByKey: { k2: inlineSingle(['w1', 'w2'], { w1: { 'en-US': 'W1' } }) },
      default: {},
    },
  ]);
  const meta = metaFromState(state, '选项类型');
  const color = meta.fields.find((field) => field.name === '色');
  color.options = ['朱红', '绿'];
  const arr = meta.fields.find((field) => field.name === '数组');
  arr.element.options = ['A2', 'B'];
  const dict = meta.fields.find((field) => field.name === '字典');
  dict.key.options = ['k3', 'k2'];
  // 值类型也改名一次，确认 value 路径独立迁移
  dict.value.options = ['v3', 'v2'];
  dict.valueByKey['k2'].options = ['w3', 'w2'];
  meta.optionRenames = [
    { field: '色', path: [], from: '红', to: '朱红' },
    { field: '数组', path: ['element'], from: 'A', to: 'A2' },
    { field: '字典', path: ['key'], from: 'k1', to: 'k3' },
    { field: '字典', path: ['value'], from: 'v1', to: 'v3' },
    { field: '字典', path: ['valueByKey', 'k2'], from: 'w1', to: 'w3' },
  ];
  state = documentMod.updateEnumType(state, '选项类型', meta).state;
  assert.deepEqual(fieldOf(state, '选项类型', '色').optionLabels, { 朱红: { 'en-US': 'Red' } });
  assert.deepEqual(fieldOf(state, '选项类型', '数组').element.optionLabels, { A2: { 'en-US': 'Alpha' } });
  const nextDict = fieldOf(state, '选项类型', '字典');
  assert.deepEqual(nextDict.key.optionLabels, { k3: { 'en-US': 'K1' } });
  assert.deepEqual(nextDict.value.optionLabels, { v3: { 'en-US': 'V1' } });
  assert.deepEqual(nextDict.valueByKey['k2'].optionLabels, { w3: { 'en-US': 'W1' } });
});

check('4d updateEnumType：内联 → 引用丢弃译文；引用 → 内联可重新携带译文', () => {
  let state = makeBaseState();
  let meta = metaFromState(state, '配色');
  const main = meta.fields.find((field) => field.name === '主色');
  main.source = 'reference';
  main.enumType = '配色';
  main.options = [];
  main.default = '';
  delete main.optionLabels;
  state = documentMod.updateEnumType(state, '配色', meta).state;
  assert.equal('optionLabels' in fieldOf(state, '配色', '主色'), false);
  assert.deepEqual(fieldOf(state, '配色', '主色').options, []);

  meta = metaFromState(state, '配色');
  const back = meta.fields.find((field) => field.name === '主色');
  back.source = 'inline';
  back.enumType = '';
  back.options = ['红'];
  back.optionLabels = { 红: { 'en-US': 'Red again' } };
  back.default = '红';
  state = documentMod.updateEnumType(state, '配色', meta).state;
  assert.deepEqual(fieldOf(state, '配色', '主色').optionLabels, { 红: { 'en-US': 'Red again' } });
});

/* ── 5. 设置面板纯映射 ───────────────────────────────────────── */

check('5a choice.ts 草稿 ↔ spec 映射保留 / 清洗 / 丢弃译文', () => {
  const spec = inlineSingle(['红', '绿'], { 红: { 'en-US': 'Red' } }, { default: '红' });
  const config = choiceMod.choiceConfigFromEnumSpec(spec);
  assert.deepEqual(config.optionLabels, { 红: { 'en-US': 'Red' } });
  const applied = choiceMod.applyChoiceConfigToEnumSpec(spec, {
    ...config,
    optionLabels: { 红: { 'en-US': ' Red ' }, 不存在: { 'en-US': 'X' } },
  });
  assert.deepEqual(applied.optionLabels, { 红: { 'en-US': 'Red' } });
  const referenceApplied = choiceMod.applyChoiceConfigToEnumSpec(spec, {
    ...config,
    source: 'reference',
    enumType: '别的类型',
  });
  assert.equal('optionLabels' in referenceApplied, false);
  const canonical = choiceMod.canonicalEnumSpec(
    { ...spec, optionLabels: { 红: { 'en-US': 'Red' }, 不存在: { 'en-US': 'X' } } },
    () => [],
  );
  assert.deepEqual(canonical.optionLabels, { 红: { 'en-US': 'Red' } });

  const key = inlineKey(['甲', '乙'], { 甲: { 'en-US': 'Jia' } });
  const keyConfig = choiceMod.choiceConfigFromDictKey(key);
  assert.deepEqual(keyConfig.optionLabels, { 甲: { 'en-US': 'Jia' } });
  const appliedKey = choiceMod.applyChoiceConfigToDictKey(key, {
    ...keyConfig,
    options: ['甲', '乙'],
    optionLabels: { 甲: { 'en-US': 'Jia2' }, 乙: { 'en-US': '' } },
  });
  assert.deepEqual(appliedKey.optionLabels, { 甲: { 'en-US': 'Jia2' } });
  const canonicalKey = choiceMod.canonicalDictKey(
    { ...key, optionLabels: { 甲: { 'en-US': 'Jia' }, 未知: { 'en-US': 'X' } } },
    () => [],
  );
  assert.deepEqual(canonicalKey.optionLabels, { 甲: { 'en-US': 'Jia' } });
  const refKey = choiceMod.applyChoiceConfigToDictKey(key, {
    ...keyConfig,
    source: 'reference',
    enumType: '别的类型',
  });
  assert.equal('optionLabels' in refKey, false);
});

check('5b setOptionLabel：设置 / 清空即删除，空映射归一为 undefined', () => {
  let labels = schema.setOptionLabel(undefined, '红', 'en-US', ' Red ');
  assert.deepEqual(labels, { 红: { 'en-US': 'Red' } });
  labels = schema.setOptionLabel(labels, '红', 'zh-CN', '红色');
  assert.deepEqual(labels, { 红: { 'en-US': 'Red', 'zh-CN': '红色' } });
  labels = schema.setOptionLabel(labels, '红', 'en-US', '   ');
  assert.deepEqual(labels, { 红: { 'zh-CN': '红色' } });
  labels = schema.setOptionLabel(labels, '红', 'zh-CN', '');
  assert.equal(labels, undefined);
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n自定义选项多语言 · 模型回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
