#!/usr/bin/env node
/**
 * 选择字段（内部 type:'enum'，UI 称「选择」）与内联资源分类 · 纯模型回归。
 *
 * 不启动 Electron / 浏览器：用 jiti 直接加载 src/loom 下的 TS 模型
 * （types / schema / document / serialize / geometry / resource / sample）。
 *
 * 覆盖：
 *  - 保留内部 type:'enum'；EnumSpec 的 source/multiple/options/default 新契约；
 *  - 单选/多选 × 引用/内联：规范化、默认值、格式化、严格写入、自动扩展、环检测；
 *  - 引用保护、引用图、改名、删除、复制（含多语言、数组、字典、valueByKey 覆盖）；
 *  - 内联字段完全不参与引用图/保护/重定向/自动扩展；
 *  - inline 选项与资源分类（字段级）新增/改名/删除保护/排序；不再有独立分类枚举类型；
 *  - 设置保存（updateEnumType）：选项改名迁移（optionRenames）、多选→单选保护、
 *    内联/引用互转时的值清洗；
 *  - 序列化 → 解析往返、脏工程修复、示例工程；
 *  - geometry 引用边（顶层/数组/字典中的多选引用，inline 排除）。
 *
 * 用法：node tests/choices-model.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');
const resourceMod = await jiti.import('../src/loom/resource.ts');
const sampleMod = await jiti.import('../src/loom/sample.ts');
const storageMod = await jiti.import('../src/loom/storage.ts');
const pngMod = await jiti.import('../src/loom/png.ts');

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

async function checkAsync(name, fn) {
  try {
    await fn();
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
    assert.ok(text.includes(pattern), `${message || '错误信息不符'}：期望包含「${pattern}」，实际「${text}」`);
  }
  return thrown;
}

/* ── 文档构造小工具 ───────────────────────────────────────── */

function blankState() {
  return documentMod.createBlankEditorSnapshot();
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

function valOf(state, typeName, elementName, fieldName) {
  const element = schema.getElement(state.doc, { type: typeName, name: elementName });
  assert.ok(element, `元素「${typeName}.${elementName}」应存在`);
  return element.values[fieldName];
}

function createType(state, name, fields, extra = {}) {
  return documentMod.createEnumType(state, {
    name,
    card: false,
    primary: false,
    cardFields: [],
    fields,
    ...extra,
  }).state;
}

function addEl(state, typeName, name) {
  return documentMod.addElement(state, typeName, name).state;
}

function setVal(state, typeName, elementName, fieldName, value) {
  return documentMod.setFieldValue(state, { type: typeName, name: elementName }, fieldName, value).state;
}

function metaFromState(state, typeName) {
  const type = typeOf(state, typeName);
  return structuredClone({
    name: type.name,
    card: type.card,
    primary: type.primary,
    ...(type.icon ? { icon: type.icon } : {}),
    ...(type.cardStyle ? { cardStyle: type.cardStyle } : {}),
    cardFields: type.cardFields,
    fields: type.fields,
  });
}

function refSingle(enumType, extra = {}) {
  return { ...schema.makeReferenceEnumSpec(enumType, false), ...extra };
}

function refMulti(enumType, extra = {}) {
  return { ...schema.makeReferenceEnumSpec(enumType, true), ...extra };
}

function inlineSingle(options, extra = {}) {
  return { ...schema.makeInlineEnumSpec(options, false), ...extra };
}

function inlineMulti(options, extra = {}) {
  return { ...schema.makeInlineEnumSpec(options, true), ...extra };
}

function refKey(enumType, extra = {}) {
  return {
    kind: 'enum',
    source: 'reference',
    enumType,
    options: [],
    autoExtend: true,
    allowCycle: true,
    direction: 'out',
    ...extra,
  };
}

function inlineKey(options, extra = {}) {
  return {
    kind: 'enum',
    source: 'inline',
    enumType: '',
    options: [...options],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    ...extra,
  };
}

/**
 * 基础测试文档：目标类型「标签」（甲/乙/丙）与「载体」。
 * 载体字段覆盖：引用/内联 × 单选/多选、数组内多选、字典键/值、valueByKey 覆盖。
 */
function makeBaseState() {
  let state = blankState();
  state = createType(state, '标签', []);
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(state, '载体', [
    { name: '引单', ...refSingle('标签'), default: '甲' },
    { name: '引多', ...refMulti('标签'), default: ['甲', '乙'] },
    { name: '引单无扩展', ...refSingle('标签', { autoExtend: false }), default: '' },
    { name: '引多无扩展', ...refMulti('标签', { autoExtend: false }), default: [] },
    { name: '内单', ...inlineSingle(['红', '绿', '蓝']), default: '红' },
    { name: '内多', ...inlineMulti(['金', '木', '水', '火']), default: ['金', '水'] },
    // 内联选项故意与目标元素同名：仍不得产生引用 / 受引用改名影响。
    { name: '伪装引用', ...inlineSingle(['甲', '乙', '丙']), default: '乙' },
    { name: '引用数组', type: 'array', element: refMulti('标签', { autoExtend: false }), default: [] },
    { name: '内联数组', type: 'array', element: inlineMulti(['A', 'B', 'C']), default: [] },
    {
      name: '引用字典',
      type: 'dict',
      key: refKey('标签', { autoExtend: false, direction: 'in' }),
      value: refMulti('标签', { autoExtend: false }),
      valueByKey: { 甲: inlineMulti(['乙', '丙', '甲']) },
      default: {},
    },
    {
      name: '内联字典',
      type: 'dict',
      key: inlineKey(['甲', '乙']),
      value: inlineMulti(['值A', '值B', '值C']),
      valueByKey: {},
      default: {},
    },
    {
      name: '引用值字典',
      type: 'dict',
      key: { kind: 'string' },
      value: refMulti('标签', { autoExtend: false }),
      valueByKey: {},
      default: {},
    },
  ]);
  state = addEl(state, '载体', '样本');
  return state;
}

function populateBase(state) {
  state = setVal(state, '载体', '样本', '引用数组', [['乙', '丙'], ['甲'], []]);
  state = setVal(state, '载体', '样本', '内联数组', [['A', 'C'], ['B']]);
  state = setVal(state, '载体', '样本', '引用字典', {
    乙: ['甲', '丙'],
    甲: ['乙', '丙'],
    丙: ['乙'],
  });
  state = setVal(state, '载体', '样本', '内联字典', {
    甲: ['值A', '值C'],
    乙: ['值B'],
  });
  state = setVal(state, '载体', '样本', '引用值字典', {
    k1: ['丙', '甲'],
    k2: ['乙'],
  });
  return state;
}

/** 多语言测试文档：localized 单选/多选 × 引用/内联，数组/字典也可多语言。 */
function makeLocalizedState() {
  let state = blankState();
  state = createType(state, '标签', []);
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(state, '多语言载体', [
    { name: '引单', ...refSingle('标签', { autoExtend: false }), default: '甲', localized: true },
    { name: '引多', ...refMulti('标签', { autoExtend: false }), default: ['甲', '乙'], localized: true },
    { name: '内单', ...inlineSingle(['红', '绿', '蓝']), default: '红', localized: true },
    { name: '内多', ...inlineMulti(['金', '木', '水', '火']), default: ['金', '水'], localized: true },
    { name: '引用数组', type: 'array', element: refMulti('标签', { autoExtend: false }), default: [], localized: true },
    { name: '内联数组', type: 'array', element: inlineMulti(['A', 'B', 'C']), default: [], localized: true },
    {
      name: '引用字典',
      type: 'dict',
      key: refKey('标签', { autoExtend: false }),
      value: refMulti('标签', { autoExtend: false }),
      valueByKey: {},
      default: {},
      localized: true,
    },
    {
      name: '内联字典',
      type: 'dict',
      key: inlineKey(['键一', '键二']),
      value: inlineMulti(['值A', '值B', '值C']),
      valueByKey: {},
      default: {},
      localized: true,
    },
  ]);
  state = addEl(state, '多语言载体', '样本');
  return state;
}

const LANGS = ['zh-CN', 'en-US'];

/* ═══════════════════════════════════════════════════════════════
 * 1. 空白工程契约：内部 enum 保留；只有三个内置主类型；分类为内联单选
 * ═══════════════════════════════════════════════════════════════ */

check('1a 空白工程：仅 物品/配方/建筑 三个内置类型，无独立分类枚举类型；enum 内部标识与字段类型列表保留', () => {
  const doc = schema.createBlankDoc();
  assert.deepEqual(doc.types.map((type) => type.name), ['物品', '配方', '建筑']);
  assert.deepEqual(schema.BUILTIN_TYPE_NAMES, ['物品', '配方', '建筑']);
  assert.deepEqual(schema.BUILTIN_ITEM_TYPE, ['物品']);
  assert.deepEqual(schema.BUILTIN_RECIPE_TYPE, ['配方']);
  assert.deepEqual(schema.BUILTIN_BUILDING_TYPE, ['建筑']);
  for (const name of ['物品', '配方', '建筑']) {
    const type = schema.getType(doc, name);
    assert.ok(type && type.builtin && type.primary, `${name} 应为内置 primary 类型`);
    assert.equal(Object.prototype.hasOwnProperty.call(type, 'card'), false, `${name} 不应再有内禀 card 属性`);
    assert.equal(Object.prototype.hasOwnProperty.call(type.elements, '类型'), false, `${name} 不应有旧分类元素`);
  }
  // 旧的独立分类枚举类型不再存在（物品类型等只是字段名常量）。
  assert.equal(schema.ITEM_KIND_TYPE, '类型');
  assert.equal(schema.RECIPE_KIND_TYPE, '类型');
  assert.equal(schema.BUILDING_KIND_TYPE, '类型');
  for (const name of ['物品类型', '配方类型', '建筑类型', '类型']) {
    assert.equal(schema.getType(doc, name), undefined, `不应存在独立类型「${name}」`);
  }
  // 内部 enum 标识保留：UI 称「选择」，但字段与类型清单仍用 enum。
  assert.ok(schema.FIELD_TYPES.includes('enum'));
  assert.ok(schema.SCALAR_TYPES.includes('enum'));
  assert.equal(schema.isScalarField({ name: '选择', type: 'enum', ...refSingle('物品') }), true);
});

check('1b 预置大类分类字段与自建类型一致（无 required 锁定）：inline 单选选择，初始选项与默认值为空', () => {
  const doc = schema.createBlankDoc();
  const expectations = [
    ['物品', '类型'],
    ['配方', '类型'],
    ['建筑', '类型'],
  ];
  for (const [typeName, fieldName] of expectations) {
    const field = schema.getField(schema.getType(doc, typeName), fieldName);
    assert.ok(field, `${typeName}.${fieldName} 应存在`);
    assert.equal(field.required, undefined, `${fieldName} 不应再有内置 required 锁定`);
    assert.equal(field.type, 'enum', `${fieldName} 内部类型仍是 enum`);
    assert.equal(field.source, 'inline');
    assert.equal(field.multiple, false);
    assert.equal(field.enumType, '');
    assert.deepEqual(field.options, []);
    assert.equal(field.default, '');
    assert.equal(field.autoExtend, false);
    assert.equal(field.allowCycle, true);
    assert.equal(field.direction, 'out');
    assert.equal(schema.isCategoryField(typeName, fieldName, true), true);
    assert.equal(schema.categoryFieldNameFor(typeName, true), fieldName);
  }
  // 自定义 primary 的分类字段名为「类型」；非 primary 无分类字段。
  assert.equal(schema.categoryFieldNameFor('资源', true), '类型');
  assert.equal(schema.categoryFieldNameFor('资源', false), null);
  assert.equal(schema.isCategoryField('资源', '类型', true), true);
  assert.equal(schema.isCategoryField('物品', '类型', false), true);
});

check('1c 配方内置字段：生产建筑为引用单选；原料/产物为引用枚举键字典（键恒单选、含 source/options）', () => {
  const doc = schema.createBlankDoc();
  const recipe = schema.getType(doc, '配方');
  assert.deepEqual(recipe.fields.map((field) => field.name), ['类型', '生产建筑', '每批耗时', '原料', '产物']);
  const building = schema.getField(recipe, '生产建筑');
  assert.equal(building.type, 'enum');
  assert.equal(building.required, undefined);
  assert.equal(building.source, 'reference');
  assert.equal(building.multiple, false);
  assert.equal(building.enumType, '建筑');
  assert.deepEqual(building.options, []);
  assert.equal(building.default, '');
  assert.equal(building.autoExtend, true);
  assert.equal(building.allowCycle, true);
  assert.equal(building.direction, 'out');
  for (const [fieldName, direction] of [['原料', 'in'], ['产物', 'out']]) {
    const field = schema.getField(recipe, fieldName);
    assert.equal(field.type, 'dict');
    assert.equal(field.required, undefined);
    assert.deepEqual(field.key, {
      kind: 'enum',
      source: 'reference',
      enumType: '物品',
      options: [],
      autoExtend: true,
      allowCycle: true,
      direction,
    });
    assert.equal(field.value.type, 'integer');
    assert.deepEqual(field.default, {});
  }
});

/* ═══════════════════════════════════════════════════════════════
 * 2. 构造器与选项 / 选中名工具
 * ═══════════════════════════════════════════════════════════════ */

check('2a makeInlineEnumSpec / makeReferenceEnumSpec：完整必填字段与不同默认值', () => {
  const inlineS = schema.makeInlineEnumSpec([' 甲 ', '乙', '甲', '', '丙'], false);
  assert.deepEqual(inlineS, {
    type: 'enum',
    source: 'inline',
    enumType: '',
    multiple: false,
    options: ['甲', '乙', '丙'],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    default: '',
  });
  const inlineM = schema.makeInlineEnumSpec(['A', 'B'], true);
  assert.equal(inlineM.source, 'inline');
  assert.equal(inlineM.enumType, '');
  assert.equal(inlineM.multiple, true);
  assert.deepEqual(inlineM.options, ['A', 'B']);
  assert.deepEqual(inlineM.default, []);
  const refS = schema.makeReferenceEnumSpec('标签', false);
  assert.deepEqual(refS, {
    type: 'enum',
    source: 'reference',
    enumType: '标签',
    multiple: false,
    options: [],
    autoExtend: true,
    allowCycle: true,
    direction: 'out',
    default: '',
  });
  const refM = schema.makeReferenceEnumSpec('标签', true);
  assert.equal(refM.multiple, true);
  assert.deepEqual(refM.options, []);
  assert.deepEqual(refM.default, []);
  // 每次返回全新对象/数组，互不共享。
  assert.notEqual(inlineS.options, schema.makeInlineEnumSpec(['甲'], false).options);
});

check('2b makeDefaultField(enum) 走引用来源且必填字段齐全；新字段设置默认是单选', () => {
  const state = blankState();
  const field = schema.makeDefaultField('选择', 'enum', state.doc, '物品');
  assert.equal(field.type, 'enum');
  assert.equal(field.source, 'reference');
  assert.equal(field.multiple, false);
  assert.deepEqual(field.options, []);
  assert.equal(field.default, '');
  assert.equal(field.autoExtend, true);
  assert.equal(field.allowCycle, true);
  assert.equal(field.direction, 'out');
  assert.ok(typeof field.enumType === 'string' && field.enumType.length > 0, '应默认选一个目标类型');
  assert.notEqual(field.enumType, '物品', '默认目标应优先选择其它类型');
});

check('2c enumOptionNames / dictKeyOptionNames / selectedEnumNames：引用按目标顺序、内联按选项顺序、多选去重保序', () => {
  const state = makeBaseState();
  const ref = fieldOf(state, '载体', '引多');
  const inlineField = fieldOf(state, '载体', '内多');
  assert.deepEqual(schema.enumOptionNames(ref, state.doc), ['甲', '乙', '丙']);
  assert.deepEqual(schema.enumOptionNames(inlineField, state.doc), ['金', '木', '水', '火']);
  assert.deepEqual(schema.enumOptionNames({ ...schema.makeReferenceEnumSpec('不存在') }, state.doc), []);

  // 返回副本：修改不得污染字段配置。
  const names = schema.enumOptionNames(inlineField, state.doc);
  names.push('被篡改');
  assert.deepEqual(fieldOf(state, '载体', '内多').options, ['金', '木', '水', '火']);

  const dictRef = fieldOf(state, '载体', '引用字典');
  assert.deepEqual(schema.dictKeyOptionNames(dictRef.key, state.doc), ['甲', '乙', '丙']);
  const dictInline = fieldOf(state, '载体', '内联字典');
  assert.deepEqual(schema.dictKeyOptionNames(dictInline.key, state.doc), ['甲', '乙']);
  assert.deepEqual(schema.dictKeyOptionNames(fieldOf(state, '载体', '引用值字典').key, state.doc), []);

  // 单选只接受 string；多选只接受 string[]，过滤无效项、去重、保序（按值顺序而非选项顺序）。
  const refSingleField = fieldOf(state, '载体', '引单');
  assert.deepEqual(schema.selectedEnumNames(refSingleField, '乙', state.doc), ['乙']);
  assert.deepEqual(schema.selectedEnumNames(refSingleField, ['乙'], state.doc), []);
  assert.deepEqual(schema.selectedEnumNames(refSingleField, '不存在', state.doc), []);
  assert.deepEqual(schema.selectedEnumNames(ref, '乙', state.doc), [], '多选 spec 不接受单个字符串');
  assert.deepEqual(schema.selectedEnumNames(ref, ['丙', '甲', '丙', '不存在', 5], state.doc), ['丙', '甲']);
  assert.deepEqual(schema.selectedEnumNames(inlineField, ['火', '金', '火', '未知', 5, '', '木'], state.doc), ['火', '金', '木']);
  assert.deepEqual(schema.selectedEnumNames(inlineField, '金', state.doc), []);
  assert.deepEqual(schema.selectedEnumNames(ref, ['丙', '甲', '丙', '丁'], state.doc), ['丙', '甲']);
});

/* ═══════════════════════════════════════════════════════════════
 * 3. 规范化 / 默认值 / 格式化
 * ═══════════════════════════════════════════════════════════════ */

check('3a 单选规范化：引用只认目标元素、内联只认 options；空串保留、非法/类型不符回退有效默认值', () => {
  const state = makeBaseState();
  const doc = state.doc;
  const ref = { ...refSingle('标签'), default: '甲' };
  assert.equal(schema.normalizeScalarValue(ref, '乙', doc), '乙');
  assert.equal(schema.normalizeScalarValue(ref, '不存在', doc), '甲', '未知引用回退默认值');
  assert.equal(schema.normalizeScalarValue(ref, ['乙'], doc), '甲', '单选收到数组回退默认值');
  assert.equal(schema.normalizeScalarValue(ref, 5, doc), '甲');
  assert.equal(schema.normalizeScalarValue(ref, '', doc), '', '显式空串保留为未选择');
  const refNoDefault = { ...refSingle('标签'), default: '' };
  assert.equal(schema.normalizeScalarValue(refNoDefault, '不存在', doc), '');
  const brokenDefault = { ...refSingle('标签'), default: '不存在' };
  assert.equal(schema.normalizeScalarValue(brokenDefault, '不存在', doc), '', '无效默认值也回退为空');

  const inline = { ...inlineSingle(['红', '绿', '蓝']), default: '红' };
  assert.equal(schema.normalizeScalarValue(inline, '蓝', doc), '蓝');
  assert.equal(schema.normalizeScalarValue(inline, '紫', doc), '红', '未知内联选项回退默认值');
  assert.equal(schema.normalizeScalarValue(inline, ['蓝'], doc), '红');
  assert.equal(schema.normalizeScalarValue(inline, null, doc), '红');
  assert.equal(schema.normalizeScalarValue(inline, '', doc), '');
  const refToMissing = { ...refSingle('不存在'), default: '' };
  assert.equal(schema.normalizeScalarValue(refToMissing, '甲', doc), '');
});

check('3b 多选规范化：只接受数组；过滤非字符串/未知/空、去重保序；非数组回退默认值数组；返新数组', () => {
  const state = makeBaseState();
  const doc = state.doc;
  const ref = { ...refMulti('标签'), default: ['丙'] };
  assert.deepEqual(
    schema.normalizeScalarValue(ref, ['乙', '甲', '乙', '不存在', 5, '', null, '丙'], doc),
    ['乙', '甲', '丙'],
  );
  assert.deepEqual(schema.normalizeScalarValue(ref, [], doc), [], '空数组是有效值');
  assert.deepEqual(schema.normalizeScalarValue(ref, '甲', doc), ['丙'], '字符串给多选不回退/包装，按类型不符回退默认值');
  assert.deepEqual(schema.normalizeScalarValue(ref, { 0: '甲' }, doc), ['丙']);
  assert.deepEqual(schema.normalizeScalarValue(ref, null, doc), ['丙']);

  const inline = { ...inlineMulti(['金', '木', '水', '火']), default: ['木'] };
  assert.deepEqual(
    schema.normalizeScalarValue(inline, ['火', '金', '火', '未知', '木', 1], doc),
    ['火', '金', '木'],
  );
  assert.deepEqual(schema.normalizeScalarValue(inline, '金', doc), ['木']);
  assert.deepEqual(schema.normalizeScalarValue(inline, [], doc), []);

  const out = schema.normalizeScalarValue(inline, ['火', '金'], doc);
  out.push('被篡改');
  assert.deepEqual(schema.normalizeScalarValue(inline, ['火', '金'], doc), ['火', '金']);
});

check('3c scalarDefaultValue / fieldDefaultValue：单选 string、多选全新 string[]，默认值本身也经规范化去重过滤', () => {
  const state = makeBaseState();
  const doc = state.doc;
  assert.equal(schema.scalarDefaultValue(fieldOf(state, '载体', '引单'), doc), '甲');
  assert.deepEqual(schema.scalarDefaultValue(fieldOf(state, '载体', '引多'), doc), ['甲', '乙']);
  assert.equal(schema.scalarDefaultValue(fieldOf(state, '载体', '内单'), doc), '红');
  assert.deepEqual(schema.scalarDefaultValue(fieldOf(state, '载体', '内多'), doc), ['金', '水']);

  // 默认值本身就是脏的：仍按新规则过滤/去重。
  const dirtyRef = { ...refMulti('标签'), default: ['乙', '不存在', '乙', 3, '甲'] };
  assert.deepEqual(schema.normalizeScalarValue(dirtyRef, undefined, doc), ['乙', '甲']);
  const dirtyInline = { ...inlineMulti(['金', '木']), default: ['木', '未知', '木'] };
  assert.deepEqual(schema.normalizeScalarValue(dirtyInline, null, doc), ['木']);

  // addElement 使用字段默认值；多选数组每次实例独立。
  const a = schema.fieldDefaultValue(fieldOf(state, '载体', '引多'), doc);
  const b = schema.fieldDefaultValue(fieldOf(state, '载体', '引多'), doc);
  assert.deepEqual(a, ['甲', '乙']);
  assert.notEqual(a, b, '两次默认值不能共享数组引用');
  a.push('被篡改');
  assert.deepEqual(schema.fieldDefaultValue(fieldOf(state, '载体', '引多'), doc), ['甲', '乙']);
});

check('3d 新加元素按字段默认值初始化：多选/数组/字典默认值独立且结构正确', () => {
  let state = makeBaseState();
  assert.deepEqual(valOf(state, '载体', '样本', '引单'), '甲');
  assert.deepEqual(valOf(state, '载体', '样本', '引多'), ['甲', '乙']);
  assert.equal(valOf(state, '载体', '样本', '内单'), '红');
  assert.deepEqual(valOf(state, '载体', '样本', '内多'), ['金', '水']);
  assert.equal(valOf(state, '载体', '样本', '伪装引用'), '乙');
  assert.deepEqual(valOf(state, '载体', '样本', '引用数组'), []);
  assert.deepEqual(valOf(state, '载体', '样本', '引用字典'), {});
  state = addEl(state, '载体', '第二样本');
  assert.deepEqual(valOf(state, '载体', '第二样本', '引多'), ['甲', '乙']);
  assert.notEqual(valOf(state, '载体', '样本', '引多'), valOf(state, '载体', '第二样本', '引多'));
  assert.deepEqual(valOf(state, '载体', '第二样本', '内多'), ['金', '水']);
});

check('3e 格式化：单选原样、多选按选择顺序以顿号连接；数组 / 字典内多选同样展开', () => {
  const state = populateBase(makeBaseState());
  const doc = state.doc;
  assert.equal(schema.formatScalarValue(fieldOf(state, '载体', '引单'), '乙', doc), '乙');
  assert.equal(schema.formatScalarValue(fieldOf(state, '载体', '内单'), '红', doc), '红');
  assert.equal(schema.formatScalarValue(fieldOf(state, '载体', '引多'), ['丙', '甲', '丙'], doc), '丙、甲');
  assert.equal(schema.formatScalarValue(fieldOf(state, '载体', '内多'), ['火', '金'], doc), '火、金');
  assert.equal(schema.formatScalarValue(fieldOf(state, '载体', '内多'), [], doc), schema.formatScalarValue(fieldOf(state, '载体', '内单'), '', doc), '空多选与空单选摘要一致');
  assert.equal(schema.formatFieldValue(fieldOf(state, '载体', '引用数组'), [['乙', '丙'], ['甲']], doc), '乙、丙、甲');
  assert.equal(schema.formatFieldValue(fieldOf(state, '载体', '内多'), valOf(state, '载体', '样本', '内多'), doc), '金、水');
  assert.equal(schema.formatFieldValue(fieldOf(state, '载体', '引用值字典'), valOf(state, '载体', '样本', '引用值字典'), doc), 'k1 丙、甲、k2 乙');
});

/* ═══════════════════════════════════════════════════════════════
 * 4. 配置校验：EnumSpec / DictKeySpec 新字段合法性
 * ═══════════════════════════════════════════════════════════════ */

function validateReplacing(state, typeName, field) {
  const meta = { ...metaFromState(state, typeName), fields: [field] };
  schema.validateEnumTypeMeta(state.doc, meta, typeName);
}

check('4a 顶层 enum：缺 source/multiple/options 或取值非法时拒绝', () => {
  const state = makeBaseState();
  const good = { name: '选择', ...refSingle('标签') };
  validateReplacing(state, '载体', good);

  const noSource = { ...good };
  delete noSource.source;
  expectThrows(() => validateReplacing(state, '载体', noSource), /字段「选择」的选项来源不合法/);
  const badSource = { ...good, source: 'other' };
  expectThrows(() => validateReplacing(state, '载体', badSource), /选项来源不合法/);
  const noMultiple = { ...good };
  delete noMultiple.multiple;
  expectThrows(() => validateReplacing(state, '载体', noMultiple), /多选开关必须是布尔值/);
  const noOptions = { ...good };
  delete noOptions.options;
  expectThrows(() => validateReplacing(state, '载体', noOptions), /选项列表不合法/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, options: '甲' }), /选项列表不合法/);
});

check('4b 内联 enum：选项去重/非空/长度/控制字符、默认值必须属于选项、多选默认必须是数组且无重复', () => {
  const state = makeBaseState();
  const good = { name: '选择', ...inlineMulti(['甲', '乙']), default: ['乙'] };
  validateReplacing(state, '载体', good);

  expectThrows(() => validateReplacing(state, '载体', { ...good, enumType: '标签' }), /内联选项模式不需要指定目标选择类型/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, options: ['甲', '甲'] }), /选项「甲」重复/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, options: ['甲', '  '], default: [] }), /选项不能为空/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, options: ['甲', 5], default: [] }), /选项不能为空/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, options: ['超'.repeat(61)], default: [] }), /不能超过 60 个字符/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, options: ['甲\u0007'], default: [] }), /不能包含控制字符/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: ['丙'] }), /字段「选择」的默认值「丙」不在选项中/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: '乙' }), /默认值必须是选项列表/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: ['乙', '乙'] }), /默认值存在重复选项「乙」/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: ['乙', 1] }), /默认值必须是选项列表/);

  const single = { name: '选择', ...inlineSingle(['甲', '乙']), default: '乙' };
  validateReplacing(state, '载体', single);
  expectThrows(() => validateReplacing(state, '载体', { ...single, default: '丙' }), /默认值「丙」不在选项中/);
  expectThrows(() => validateReplacing(state, '载体', { ...single, default: ['乙'] }), /默认值必须是选项文本/);
});

check('4c 引用 enum：目标必须存在、默认值必须为有效元素名；多选默认值必须是数组且去重规则与规范化一致', () => {
  const state = makeBaseState();
  const good = { name: '选择', ...refMulti('标签'), default: ['乙', '甲'] };
  validateReplacing(state, '载体', good);

  expectThrows(() => validateReplacing(state, '载体', { ...good, enumType: '不存在' }), /目标选择类型「不存在」不存在/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, enumType: '' }), /需要选择目标选择类型/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: ['乙', '不存在'] }), /默认值「不存在」在目标选择类型中不存在/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: '甲' }), /默认值必须是选项列表/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: ['乙', '乙'] }), /默认值存在重复选项「乙」/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: ['乙', 3] }), /默认值必须是选项列表/);

  const single = { name: '选择', ...refSingle('标签'), default: '乙' };
  validateReplacing(state, '载体', single);
  expectThrows(() => validateReplacing(state, '载体', { ...single, default: '不存在' }), /默认值「不存在」在目标选择类型中不存在/);
  expectThrows(() => validateReplacing(state, '载体', { ...single, default: ['乙'] }), /默认值必须是目标元素名称/);
});

check('4d 字典键 enum：单选（无 multiple），支持 reference/inline；缺 source/选项重复/默认键不在选项/覆盖键不存在均拒绝', () => {
  const state = makeBaseState();
  const good = {
    name: '字典',
    type: 'dict',
    key: inlineKey(['甲', '乙']),
    value: inlineMulti(['值A', '值B']),
    valueByKey: {},
    default: { 甲: ['值A'], 乙: ['值B'] },
  };
  validateReplacing(state, '载体', good);

  const keyNoSource = { ...good, key: { ...good.key } };
  delete keyNoSource.key.source;
  expectThrows(() => validateReplacing(state, '载体', keyNoSource), /字典键选项来源不合法/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, key: { ...good.key, enumType: '标签' } }), /字典键内联选项模式不需要指定目标选择类型/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, key: { ...good.key, options: ['甲', '甲'] } }), /字典键选项「甲」重复/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: { 丙: ['值A'] } }), /默认值键「丙」不在字典键选项中/);
  expectThrows(() => validateReplacing(state, '载体', { ...good, valueByKey: { 丙: inlineSingle(['值A']) } }), /按键覆盖值类型引用了不存在的字典键选项「丙」/);
  // 内联字典键的值同样按多选规范校验：默认值必须是选项数组。
  expectThrows(() => validateReplacing(state, '载体', { ...good, default: { 甲: '值A' } }), /字段「字典」的默认值「甲」的默认值必须是选项列表/);

  const refDict = {
    ...good,
    key: refKey('标签', { autoExtend: false }),
    value: refMulti('标签', { autoExtend: false }),
    valueByKey: { 甲: refSingle('标签') },
    default: { 甲: '甲', 乙: ['乙'] },
  };
  validateReplacing(state, '载体', refDict);
  expectThrows(() => validateReplacing(state, '载体', { ...refDict, key: { ...refDict.key, enumType: '不存在' } }), /字典键目标选择类型「不存在」不存在/);
  expectThrows(() => validateReplacing(state, '载体', { ...refDict, default: { 丁: ['甲'] } }), /默认值键「丁」在目标选择类型中不存在/);
  expectThrows(() => validateReplacing(state, '载体', { ...refDict, valueByKey: { 丁: refSingle('标签') } }), /按键覆盖值类型引用了不存在的元素「丁」/);
  // 字典键即使携带 multiple 也不被当作多选；保存后应无该字段（见 updateEnumType 测试）。
});

check('4e 预置类型的字段与自建类型遵循同一规则：可改引用来源 / 多选，不再按内置身份锁定', () => {
  const state = blankState();
  const baseMeta = metaFromState(state, '物品');
  const itemKind = fieldOf(state, '物品', '类型');
  schema.validateEnumTypeMeta(
    state.doc,
    { ...baseMeta, fields: [{ ...itemKind, source: 'reference', enumType: '建筑', options: [], default: '' }] },
    '物品',
  );
  schema.validateEnumTypeMeta(
    state.doc,
    { ...baseMeta, fields: [{ ...itemKind, multiple: true, default: [] }] },
    '物品',
  );
  // 合法的内联选项编辑应通过校验。
  const valid = { ...itemKind, options: ['矿物', '其他'], default: '矿物' };
  schema.validateEnumTypeMeta(state.doc, { ...baseMeta, fields: [valid] }, '物品');
});

/* ═══════════════════════════════════════════════════════════════
 * 5. geometry 引用边：顶层 / 数组 / 字典中的多选引用，inline 排除
 * ═══════════════════════════════════════════════════════════════ */

function makeGeometryState() {
  let state = blankState();
  state = createType(state, '目标', [], { card: true });
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '目标', name);

  state = createType(
    state,
    '顶层载体',
    [
      { name: '多选', ...refMulti('目标', { autoExtend: false }), default: [] },
      { name: '单选反向', ...refSingle('目标', { autoExtend: false, direction: 'in' }), default: '' },
      { name: '内联单选', ...inlineSingle(['甲', '乙', '丙']), default: '' },
      { name: '内联多选', ...inlineMulti(['甲', '乙', '丙']), default: [] },
    ],
    { card: true },
  );
  state = addEl(state, '顶层载体', '源');

  state = createType(
    state,
    '数组载体',
    [
      { name: '数组多选', type: 'array', element: refMulti('目标', { autoExtend: false }), default: [] },
      { name: '内联数组', type: 'array', element: inlineMulti(['甲', '乙', '丙']), default: [] },
    ],
    { card: true },
  );
  state = addEl(state, '数组载体', '源');

  state = createType(
    state,
    '字典载体',
    [
      {
        name: '引用字典',
        type: 'dict',
        key: refKey('目标', { autoExtend: false, direction: 'out' }),
        value: refMulti('目标', { autoExtend: false, direction: 'in' }),
        valueByKey: { 甲: inlineMulti(['乙', '丙']) },
        default: {},
      },
      {
        name: '内联字典',
        type: 'dict',
        key: inlineKey(['甲', '乙']),
        value: inlineMulti(['甲', '乙', '丙']),
        valueByKey: {},
        default: {},
      },
    ],
    { card: true },
  );
  state = addEl(state, '字典载体', '源');

  state = createType(
    state,
    '值字典载体',
    [
      {
        name: '字典值多选',
        type: 'dict',
        key: { kind: 'string' },
        value: refMulti('目标', { autoExtend: false }),
        valueByKey: {},
        default: {},
      },
    ],
    { card: true },
  );
  state = addEl(state, '值字典载体', '源');

  state = createType(
    state,
    '歧义载体',
    [
      { name: '第一条', ...refSingle('目标', { autoExtend: false }), default: '' },
      { name: '第二条', ...refMulti('目标', { autoExtend: false }), default: [] },
    ],
    { card: true },
  );
  state = addEl(state, '歧义载体', '源');

  state = setVal(state, '顶层载体', '源', '多选', ['甲', '乙', '甲']);
  state = setVal(state, '顶层载体', '源', '单选反向', '丙');
  state = setVal(state, '顶层载体', '源', '内联单选', '乙');
  state = setVal(state, '顶层载体', '源', '内联多选', ['甲', '丙']);
  state = setVal(state, '数组载体', '源', '数组多选', [['丙'], ['甲', '丙'], ['乙'], []]);
  state = setVal(state, '数组载体', '源', '内联数组', [['甲'], ['丙']]);
  state = setVal(state, '字典载体', '源', '引用字典', { 甲: ['乙', '丙'], 丙: ['乙'] });
  state = setVal(state, '字典载体', '源', '内联字典', { 甲: ['乙', '丙'], 乙: ['甲'] });
  state = setVal(state, '值字典载体', '源', '字典值多选', { k1: ['乙', '甲', '乙'], k2: ['丙'] });
  state = setVal(state, '歧义载体', '源', '第一条', '甲');
  state = setVal(state, '歧义载体', '源', '第二条', ['甲']);

  const sheetId = state.layout.sheets[0].id;
  let cursor = 0;
  for (const [type, name] of [
    ['目标', '甲'],
    ['目标', '乙'],
    ['目标', '丙'],
    ['顶层载体', '源'],
    ['数组载体', '源'],
    ['字典载体', '源'],
    ['值字典载体', '源'],
    ['歧义载体', '源'],
  ]) {
    cursor += 60;
    state = documentMod.setElementVisible(state, sheetId, { type, name }, true, { x: cursor, y: 60 }).state;
  }
  return state;
}

check('5a geometry 引用边：顶层/数组/字典中的多选 reference 逐目标展开；inline 即使同名也不产生引用；同对多条聚合为歧义', () => {
  const state = makeGeometryState();
  const sheet = state.layout.sheets[0];
  const arrows = geometryMod.sheetArrows(state.doc, sheet);
  const sig = (arrow) =>
    `${arrow.from.type}.${arrow.from.name}->${arrow.to.type}.${arrow.to.name}|${arrow.field}|${arrow.kind}|${arrow.direction}|${arrow.label ?? ''}`;
  assert.deepEqual(arrows.map(sig).sort(), [
    '顶层载体.源->目标.甲|多选|enum|out|',
    '顶层载体.源->目标.乙|多选|enum|out|',
    '目标.丙->顶层载体.源|单选反向|enum|in|',
    '数组载体.源->目标.甲|数组多选|array-element|out|',
    '数组载体.源->目标.乙|数组多选|array-element|out|',
    '数组载体.源->目标.丙|数组多选|array-element|out|',
    '字典载体.源->目标.甲|引用字典|dict-key|out|',
    '字典载体.源->目标.丙|引用字典|dict-key|out|',
    '目标.乙->字典载体.源|引用字典|dict-value|in|',
    '值字典载体.源->目标.甲|字典值多选|dict-value|out|',
    '值字典载体.源->目标.乙|字典值多选|dict-value|out|',
    '值字典载体.源->目标.丙|字典值多选|dict-value|out|',
  ].sort());
  assert.equal(arrows.length, 12, 'inline 字段（含与目标同名的选中值）不得产生任何箭头');
  // 同一对（歧义载体.源 → 目标.甲）同语言两条引用聚合成歧义：不产生清晰箭头。
  assert.equal(arrows.some((arrow) => arrow.from.type === '歧义载体' || arrow.to.type === '歧义载体'), false);
  const graph = documentMod.referenceGraph(state.doc);
  const ambiguous = graph.ambiguous.find(
    (entry) =>
      entry.count === 2 &&
      ((entry.from.type === '歧义载体' && entry.from.name === '源' && entry.to.type === '目标' && entry.to.name === '甲') ||
        (entry.to.type === '歧义载体' && entry.to.name === '源' && entry.from.type === '目标' && entry.from.name === '甲')),
  );
  assert.ok(ambiguous, `同语言两条引用应聚合为歧义对，实际 ${JSON.stringify(graph.ambiguous)}`);
});

/** 跨语言 geometry 场景：每个场景独立 holder 类型，避免不同字段共享同一视觉对而互相歧义。 */
function makeCrossLanguageGeometryState() {
  let state = blankState();
  state = createType(state, '目标', [], { card: true });
  for (const name of ['甲', '乙']) state = addEl(state, '目标', name);

  const holderTypes = [];
  const addHolder = (typeName, fields) => {
    state = createType(state, typeName, fields, { card: true });
    state = addEl(state, typeName, '源');
    holderTypes.push([typeName, '源']);
  };

  addHolder('跨语言同集', [
    { name: '多引用', ...refMulti('目标', { autoExtend: false }), default: [], localized: true },
  ]);
  addHolder('跨语言异集', [
    { name: '多引用', ...refMulti('目标', { autoExtend: false }), default: [], localized: true },
  ]);
  addHolder('同语言字典歧义', [
    {
      name: '引用字典',
      type: 'dict',
      key: { kind: 'string' },
      value: refSingle('目标', { autoExtend: false }),
      valueByKey: {},
      default: {},
    },
  ]);
  addHolder('多语言字典键', [
    {
      name: '字典',
      type: 'dict',
      key: refKey('目标', { autoExtend: false, direction: 'out' }),
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 1 },
      valueByKey: {},
      default: {},
      localized: true,
    },
  ]);
  addHolder('多语言数组多选', [
    { name: '数组', type: 'array', element: refMulti('目标', { autoExtend: false }), default: [], localized: true },
  ]);
  addHolder('多语言字典多选', [
    {
      name: '字典',
      type: 'dict',
      key: { kind: 'string' },
      value: refMulti('目标', { autoExtend: false }),
      valueByKey: {},
      default: {},
      localized: true,
    },
  ]);

  state = setVal(state, '跨语言同集', '源', '多引用', { 'zh-CN': ['甲', '乙'], 'en-US': ['甲', '乙'] });
  state = setVal(state, '跨语言异集', '源', '多引用', { 'zh-CN': ['甲'], 'en-US': ['乙'] });
  state = setVal(state, '同语言字典歧义', '源', '引用字典', { k1: '甲', k2: '甲' });
  state = setVal(state, '多语言字典键', '源', '字典', { 'zh-CN': { 甲: 2 }, 'en-US': { 甲: 5 } });
  state = setVal(state, '多语言数组多选', '源', '数组', { 'zh-CN': [['甲', '乙']], 'en-US': [['乙']] });
  state = setVal(state, '多语言字典多选', '源', '字典', {
    'zh-CN': { k1: ['甲', '乙'] },
    'en-US': { k1: ['乙'] },
  });

  const sheetId = state.layout.sheets[0].id;
  let cursor = 0;
  for (const [type, name] of [['目标', '甲'], ['目标', '乙'], ...holderTypes]) {
    cursor += 60;
    state = documentMod.setElementVisible(state, sheetId, { type, name }, true, { x: cursor, y: 60 }).state;
  }
  return state;
}

check('5b geometry 跨语言引用：同一 field/kind/target 跨语言只计一次（不误判歧义）；同语言重复仍聚合为歧义；多语言 dict-key 保留首语言数值标签', () => {
  const state = makeCrossLanguageGeometryState();
  const sheet = state.layout.sheets[0];
  const arrows = geometryMod.sheetArrows(state.doc, sheet);
  const sig = (arrow) =>
    `${arrow.from.type}.${arrow.from.name}->${arrow.to.type}.${arrow.to.name}|${arrow.field}|${arrow.kind}|${arrow.direction}|${arrow.label ?? ''}`;
  const forType = (typeName) => arrows.filter((arrow) => arrow.from.type === typeName || arrow.to.type === typeName).map(sig).sort();

  // A) zh 与 en 同时选 [甲,乙]：各目标只 1 条，不因多语言重复变成歧义。
  assert.deepEqual(forType('跨语言同集'), [
    '跨语言同集.源->目标.甲|多引用|enum|out|',
    '跨语言同集.源->目标.乙|多引用|enum|out|',
  ].sort());
  // B) zh=[甲], en=[乙]：两个目标各 1 条。
  assert.deepEqual(forType('跨语言异集'), [
    '跨语言异集.源->目标.甲|多引用|enum|out|',
    '跨语言异集.源->目标.乙|多引用|enum|out|',
  ].sort());
  // C) 同一语言（非多语言）字典两个键的值都指向 甲 → 聚合为歧义，不返回该对。
  assert.deepEqual(forType('同语言字典歧义'), []);
  const ambiguous = documentMod.referenceGraph(state.doc).ambiguous.find(
    (entry) => entry.count === 2 && entry.from.type === '同语言字典歧义' && entry.to.type === '目标' && entry.to.name === '甲',
  );
  assert.ok(ambiguous, '同语言字典两个键指向同一目标应聚合为歧义（count=2）');
  // E) 多语言字典键：两个语言都有键 甲，只保留 1 条箭头，label 取首个语言（zh-CN 数量 2 → ×2）。
  assert.deepEqual(forType('多语言字典键'), ['多语言字典键.源->目标.甲|字典|dict-key|out|×2']);
  // F) 多语言数组 / 字典中的多选引用逐项展开，跨语言重复仍去重。
  assert.deepEqual(forType('多语言数组多选'), [
    '多语言数组多选.源->目标.甲|数组|array-element|out|',
    '多语言数组多选.源->目标.乙|数组|array-element|out|',
  ].sort());
  assert.deepEqual(forType('多语言字典多选'), [
    '多语言字典多选.源->目标.甲|字典|dict-value|out|',
    '多语言字典多选.源->目标.乙|字典|dict-value|out|',
  ].sort());
  assert.equal(arrows.length, 9);
});

/* ═══════════════════════════════════════════════════════════════
 * 6. 严格写入、自动扩展、数组/字典/多语言嵌套
 * ═══════════════════════════════════════════════════════════════ */

check('6a setFieldValue：引用/内联 × 单/多选合法写入，多选去重保序；内联选项只允许字段 options', () => {
  let state = makeBaseState();
  state = setVal(state, '载体', '样本', '引单', '乙');
  assert.equal(valOf(state, '载体', '样本', '引单'), '乙');
  state = setVal(state, '载体', '样本', '引多', ['丙', '甲', '丙']);
  assert.deepEqual(valOf(state, '载体', '样本', '引多'), ['丙', '甲']);
  state = setVal(state, '载体', '样本', '内单', '蓝');
  assert.equal(valOf(state, '载体', '样本', '内单'), '蓝');
  state = setVal(state, '载体', '样本', '内多', ['火', '木', '火']);
  assert.deepEqual(valOf(state, '载体', '样本', '内多'), ['火', '木']);
  state = setVal(state, '载体', '样本', '伪装引用', '丙');
  assert.equal(valOf(state, '载体', '样本', '伪装引用'), '丙');
  assert.deepEqual(typeOf(state, '标签').elementOrder, ['甲', '乙', '丙'], '内联写入不得新增目标元素');
  // 空值是合法清空。
  state = setVal(state, '载体', '样本', '内单', '');
  assert.equal(valOf(state, '载体', '样本', '内单'), '');
  state = setVal(state, '载体', '样本', '内多', []);
  assert.deepEqual(valOf(state, '载体', '样本', '内多'), []);
  state = setVal(state, '载体', '样本', '引单无扩展', '');
  assert.equal(valOf(state, '载体', '样本', '引单无扩展'), '');
});

check('6b setFieldValue：内联非法选项 / 非选项文本、引用未开启自动扩展时严格报错，失败不改文档', () => {
  const state = makeBaseState();
  const before = JSON.stringify(state.doc);
  const sample = { type: '载体', name: '样本' };
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内单', '紫'),
    /字段「内单」的选项「紫」不存在/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内多', ['金', '紫']),
    /字段「内多」的选项「紫」不存在/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '伪装引用', '未知'),
    /字段「伪装引用」的选项「未知」不存在/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内单', ['红']),
    /字段「内单」需要选项文本/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内多', '金'),
    /字段「内多」需要选项列表/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内多', ['金', 3]),
    /字段「内多」需要选项列表/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引单无扩展', '陌生'),
    /目标选择类型「标签」没有元素「陌生」，且字段「引单无扩展」未开启自动扩展/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引多无扩展', ['甲', '陌生']),
    /目标选择类型「标签」没有元素「陌生」，且字段「引多无扩展」未开启自动扩展/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引单', ['乙']),
    /字段「引单」需要选项文本/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引多', '乙'),
    /字段「引多」需要多个目标元素名称/,
  );
  assert.equal(JSON.stringify(state.doc), before, '失败的写入不得修改原文档');
});

check('6c 数组 / 字典嵌套：多选引用与内联逐项规范化；字典键恒单选且支持 reference/inline；非法键值严格拒绝', () => {
  let state = makeBaseState();
  state = setVal(state, '载体', '样本', '引用数组', [['乙', '丙', '乙'], [], ['甲']]);
  assert.deepEqual(valOf(state, '载体', '样本', '引用数组'), [['乙', '丙'], [], ['甲']]);
  state = setVal(state, '载体', '样本', '内联数组', [['C', 'A', 'C'], []]);
  assert.deepEqual(valOf(state, '载体', '样本', '内联数组'), [['C', 'A'], []]);
  state = setVal(state, '载体', '样本', '引用字典', { 乙: ['丙', '甲', '丙'], 丙: ['乙'] });
  assert.deepEqual(valOf(state, '载体', '样本', '引用字典'), { 乙: ['丙', '甲'], 丙: ['乙'] });
  // valueByKey 覆盖为内联多选：只认覆盖 spec 的选项，且不受外层 reference 影响。
  state = setVal(state, '载体', '样本', '引用字典', {
    甲: ['乙', '丙', '乙'],
    丙: ['乙'],
  });
  assert.deepEqual(valOf(state, '载体', '样本', '引用字典'), { 甲: ['乙', '丙'], 丙: ['乙'] });
  state = setVal(state, '载体', '样本', '内联字典', { 甲: ['值C', '值A', '值C'], 乙: ['值B'] });
  assert.deepEqual(valOf(state, '载体', '样本', '内联字典'), { 甲: ['值C', '值A'], 乙: ['值B'] });
  state = setVal(state, '载体', '样本', '引用值字典', { k1: ['丙', '甲', '丙'], k2: [] });
  assert.deepEqual(valOf(state, '载体', '样本', '引用值字典'), { k1: ['丙', '甲'], k2: [] });

  const sample = { type: '载体', name: '样本' };
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引用数组', [['甲', '陌生']]),
    /目标选择类型「标签」没有元素「陌生」，且字段「引用数组」未开启自动扩展/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内联数组', [['A', '不存在']]),
    /字段「内联数组」的选项「不存在」不存在/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引用字典', { 丁: ['甲'] }),
    /目标选择类型「标签」没有元素「丁」，且字段「引用字典」未开启自动扩展/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引用字典', { 乙: ['陌生'] }),
    /目标选择类型「标签」没有元素「陌生」，且字段「引用字典」未开启自动扩展/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引用字典', { 甲: ['丁'] }),
    /字段「引用字典」的选项「丁」不存在/,
    'valueByKey 覆盖的内联多选只接受自身选项',
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内联字典', { 键三: ['值A'] }),
    /字段「内联字典」的字典键「键三」不在选项中/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内联字典', { 甲: ['值Z'] }),
    /字段「内联字典」的选项「值Z」不存在/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内联字典', { 甲: '值A' }),
    /字段「内联字典」需要选项列表/,
    '字典值的内联多选只接受数组',
  );
  // 以上失败的写入都不得改变已保存的字典值。
  assert.deepEqual(valOf(state, '载体', '样本', '内联字典'), { 甲: ['值C', '值A'], 乙: ['值B'] });
  assert.deepEqual(valOf(state, '载体', '样本', '引用字典'), { 甲: ['乙', '丙'], 丙: ['乙'] });
});

check('6d setFieldValue 自动扩展：引用单选/多选可创建目标元素并保序去重；内联永不扩展', () => {
  let state = makeBaseState();
  const sample = { type: '载体', name: '样本' };
  const single = documentMod.setFieldValue(state, sample, '引单', '新标签');
  assert.equal(valOf(single.state, '载体', '样本', '引单'), '新标签');
  assert.deepEqual(single.created, [{ type: '标签', name: '新标签' }]);
  assert.deepEqual(typeOf(single.state, '标签').elementOrder, ['甲', '乙', '丙', '新标签']);
  assert.ok(schema.getElement(single.state.doc, { type: '标签', name: '新标签' }));

  const multi = documentMod.setFieldValue(single.state, sample, '引多', ['甲', '多选一', '多选二', '多选一']);
  assert.deepEqual(valOf(multi.state, '载体', '样本', '引多'), ['甲', '多选一', '多选二']);
  assert.deepEqual(multi.created, [
    { type: '标签', name: '多选一' },
    { type: '标签', name: '多选二' },
  ]);
  assert.deepEqual(typeOf(multi.state, '标签').elementOrder, ['甲', '乙', '丙', '新标签', '多选一', '多选二']);

  // 自动扩展只发生在引用来源；内联写入非法选项抛错且不新增任何东西。
  const before = JSON.stringify(typeOf(multi.state, '标签'));
  expectThrows(
    () => documentMod.setFieldValue(multi.state, sample, '内单', '新选项'),
    /选项「新选项」不存在/,
  );
  assert.equal(JSON.stringify(typeOf(multi.state, '标签')), before);
  assert.deepEqual(fieldOf(multi.state, '载体', '内单').options, ['红', '绿', '蓝']);
});

check('6e 引用写入（applyReferenceWrite）：多选字段追加目标并去重；内联/多选条件不匹配时拒绝', () => {
  let state = makeBaseState();
  state = setVal(state, '载体', '样本', '引多', ['甲']);
  let writes = documentMod.listReferenceWrites(state.doc, { type: '载体', name: '样本' }, { type: '标签', name: '乙' });
  const multiWrite = writes.find((write) => write.field === '引多' && write.kind === 'enum');
  assert.ok(multiWrite, '多选引用字段应提供引用写入');
  const applied = documentMod.applyReferenceWrite(state, { ...multiWrite, id: 'w_multi' });
  assert.deepEqual(valOf(applied.state, '载体', '样本', '引多'), ['甲', '乙']);
  assert.deepEqual(applied.created, undefined, '已存在元素不应新建');
  // 再次写入已有目标：不重复。
  const again = documentMod.applyReferenceWrite(applied.state, { ...multiWrite, id: 'w_again' });
  assert.deepEqual(valOf(again.state, '载体', '样本', '引多'), ['甲', '乙']);

  // 顶层引用单选字段正常写入。
  writes = documentMod.listReferenceWrites(state.doc, { type: '载体', name: '样本' }, { type: '标签', name: '丙' });
  const singleWrite = writes.find((write) => write.field === '引单' && write.kind === 'enum');
  assert.ok(singleWrite, '引用单选字段应提供引用写入');
  const singleApplied = documentMod.applyReferenceWrite(state, { ...singleWrite, id: 'w_single' });
  assert.equal(valOf(singleApplied.state, '载体', '样本', '引单'), '丙');

  // 内联字段（即使选项与目标同名）不提供任何引用写入候选。
  writes = documentMod.listReferenceWrites(state.doc, { type: '载体', name: '样本' }, { type: '标签', name: '甲' });
  for (const name of ['内单', '内多', '伪装引用', '内联数组', '内联字典']) {
    assert.equal(writes.some((write) => write.field === name), false, `内联字段「${name}」不应成为引用写入候选`);
  }
  // 向数组多选 / 字段追加单个元素目标（数组元素 spec 为多选时，写入一个名称作为该项）。
  state = setVal(state, '载体', '样本', '引用数组', []);
  writes = documentMod.listReferenceWrites(state.doc, { type: '载体', name: '样本' }, { type: '标签', name: '乙' });
  const arrayWrite = writes.find((write) => write.field === '引用数组' && write.kind === 'array-element');
  assert.ok(arrayWrite, '数组引用字段应提供数组追加写入');
  const arrayApplied = documentMod.applyReferenceWrite(state, { ...arrayWrite, id: 'w_array' });
  assert.deepEqual(valOf(arrayApplied.state, '载体', '样本', '引用数组'), [['乙']]);
});

check('6f 多语言：引用/内联 × 单/多选按语言分别写入，数组/字典嵌套多选值独立；非法语言值不污染其它语言', () => {
  let state = makeLocalizedState();
  const sample = { type: '多语言载体', name: '样本' };
  state = setVal(state, '多语言载体', '样本', '引单', { 'zh-CN': '乙', 'en-US': '丙' });
  assert.equal(schema.localizedValueFor(fieldOf(state, '多语言载体', '引单'), valOf(state, '多语言载体', '样本', '引单'), state.doc, 'zh-CN'), '乙');
  assert.equal(schema.localizedValueFor(fieldOf(state, '多语言载体', '引单'), valOf(state, '多语言载体', '样本', '引单'), state.doc, 'en-US'), '丙');
  state = setVal(state, '多语言载体', '样本', '引多', { 'zh-CN': ['丙', '甲', '丙'], 'en-US': ['乙'] });
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引多'), valOf(state, '多语言载体', '样本', '引多'), state.doc, 'zh-CN'), '丙、甲');
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引多'), valOf(state, '多语言载体', '样本', '引多'), state.doc, 'en-US'), '乙');
  state = setVal(state, '多语言载体', '样本', '内单', { 'zh-CN': '绿', 'en-US': '蓝' });
  state = setVal(state, '多语言载体', '样本', '内多', { 'zh-CN': ['火', '金', '火'], 'en-US': ['木'] });
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '内多'), valOf(state, '多语言载体', '样本', '内多'), state.doc, 'zh-CN'), '火、金');
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '内多'), valOf(state, '多语言载体', '样本', '内多'), state.doc, 'en-US'), '木');
  state = setVal(state, '多语言载体', '样本', '引用数组', {
    'zh-CN': [['甲', '乙'], ['丙']],
    'en-US': [['乙']],
  });
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引用数组'), valOf(state, '多语言载体', '样本', '引用数组'), state.doc, 'zh-CN'), '甲、乙、丙');
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引用数组'), valOf(state, '多语言载体', '样本', '引用数组'), state.doc, 'en-US'), '乙');
  state = setVal(state, '多语言载体', '样本', '引用字典', {
    'zh-CN': { 甲: ['乙', '丙'], 乙: ['甲'] },
    'en-US': { 丙: ['乙'] },
  });
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引用字典'), valOf(state, '多语言载体', '样本', '引用字典'), state.doc, 'zh-CN'), '甲 乙、丙、乙 甲');
  state = setVal(state, '多语言载体', '样本', '内联字典', {
    'zh-CN': { 键一: ['值A', '值C', '值A'] },
    'en-US': { 键二: ['值B'] },
  });
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '内联字典'), valOf(state, '多语言载体', '样本', '内联字典'), state.doc, 'zh-CN'), '键一 值A、值C');
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '内联字典'), valOf(state, '多语言载体', '样本', '内联字典'), state.doc, 'en-US'), '键二 值B');

  // 仅更新一种语言：另一语言保持。
  state = setVal(state, '多语言载体', '样本', '引多', { 'zh-CN': ['乙'] });
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引多'), valOf(state, '多语言载体', '样本', '引多'), state.doc, 'zh-CN'), '乙');
  assert.equal(schema.formatFieldValue(fieldOf(state, '多语言载体', '引多'), valOf(state, '多语言载体', '样本', '引多'), state.doc, 'en-US'), '乙');
  assert.equal(JSON.stringify(valOf(state, '多语言载体', '样本', '引多')), JSON.stringify({ 'zh-CN': ['乙'], 'en-US': ['乙'] }));

  // 非法语言值整次写入失败且不产生部分更新。
  state = setVal(state, '多语言载体', '样本', '内多', { 'zh-CN': ['金'], 'en-US': ['水'] });
  const snapshot = JSON.stringify(state.doc);
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '内多', { 'zh-CN': ['火'], 'en-US': ['不存在'] }),
    /选项「不存在」不存在/,
  );
  expectThrows(
    () => documentMod.setFieldValue(state, sample, '引多', { 'zh-CN': ['丙'], 'en-US': ['陌生'] }),
    /没有元素「陌生」/,
  );
  assert.equal(JSON.stringify(state.doc), snapshot, '多语言写入失败不得改动已提交的语言值');
});

/* ═══════════════════════════════════════════════════════════════
 * 7. 引用保护 / 改名 / 删除 / 复制
 * ═══════════════════════════════════════════════════════════════ */

check('7a renameElement：迁移多选/数组/字典/valueByKey/默认值/多语言中的引用；内联选项与值完全不受影响', () => {
  const state = populateBase(makeBaseState());
  const before = JSON.stringify(state.doc);
  const renamed = documentMod.renameElement(state, '标签', '甲', '首').state;
  assert.deepEqual(typeOf(renamed, '标签').elementOrder, ['首', '乙', '丙']);
  assert.deepEqual(typeOf(renamed, '标签').elements['首'], typeOf(state, '标签').elements['甲']);

  // 顶层多选/单选：值与默认值同步迁移。
  assert.deepEqual(valOf(renamed, '载体', '样本', '引多'), ['首', '乙']);
  assert.deepEqual(fieldOf(renamed, '载体', '引多').default, ['首', '乙']);
  assert.equal(fieldOf(renamed, '载体', '引单').default, '首');
  assert.equal(valOf(renamed, '载体', '样本', '引单'), '首');

  // 数组内多选引用。
  assert.deepEqual(valOf(renamed, '载体', '样本', '引用数组'), [['乙', '丙'], ['首'], []]);

  // 字典：引用键 '甲'→'首'；valueByKey 覆盖按旧键登记也要迁到新键；引用值逐项迁移。
  const dict = fieldOf(renamed, '载体', '引用字典');
  assert.deepEqual(Object.keys(dict.valueByKey), ['首']);
  assert.equal(dict.valueByKey['首'].source, 'inline', 'valueByKey 覆盖仍是内联 spec');
  assert.deepEqual(dict.valueByKey['首'].options, ['乙', '丙', '甲'], '内联选项名不随元素改名');
  assert.deepEqual(valOf(renamed, '载体', '样本', '引用字典'), {
    乙: ['首', '丙'],
    首: ['乙', '丙'],
    丙: ['乙'],
  });
  assert.deepEqual(valOf(renamed, '载体', '样本', '引用值字典'), {
    k1: ['丙', '首'],
    k2: ['乙'],
  });

  // 内联字段：即使选项/值与目标元素同名，也不得被改名影响。
  const inlineField = fieldOf(renamed, '载体', '伪装引用');
  assert.deepEqual(inlineField.options, ['甲', '乙', '丙']);
  assert.equal(inlineField.default, '乙');
  assert.equal(valOf(renamed, '载体', '样本', '伪装引用'), '乙');
  assert.equal(valOf(renamed, '载体', '样本', '内单'), '红');
  assert.deepEqual(valOf(renamed, '载体', '样本', '内多'), ['金', '水']);
  assert.deepEqual(valOf(renamed, '载体', '样本', '内联数组'), [['A', 'C'], ['B']]);
  const inlineDict = fieldOf(renamed, '载体', '内联字典');
  assert.deepEqual(inlineDict.key.options, ['甲', '乙']);
  assert.deepEqual(valOf(renamed, '载体', '样本', '内联字典'), { 甲: ['值A', '值C'], 乙: ['值B'] });

  // 旧快照不可变。
  assert.equal(JSON.stringify(state.doc), before);
});

check('7b renameElement：多语言引用（单选/多选、数组/字典）各语言值均迁移；内联多语言不迁移', () => {
  let state = makeLocalizedState();
  state = setVal(state, '多语言载体', '样本', '引单', { 'zh-CN': '乙', 'en-US': '甲' });
  state = setVal(state, '多语言载体', '样本', '引多', { 'zh-CN': ['甲', '丙'], 'en-US': ['乙', '甲'] });
  state = setVal(state, '多语言载体', '样本', '引用数组', { 'zh-CN': [['甲', '乙']], 'en-US': [['丙']] });
  state = setVal(state, '多语言载体', '样本', '引用字典', {
    'zh-CN': { 甲: ['乙', '甲'], 乙: ['甲'] },
    'en-US': { 丙: ['甲'] },
  });
  state = setVal(state, '多语言载体', '样本', '内单', { 'zh-CN': '红', 'en-US': '绿' });
  state = setVal(state, '多语言载体', '样本', '内多', { 'zh-CN': ['金'], 'en-US': ['火'] });
  state = setVal(state, '多语言载体', '样本', '内联字典', { 'zh-CN': { 键一: ['值A'] }, 'en-US': { 键二: ['值B'] } });

  const renamed = documentMod.renameElement(state, '标签', '甲', '首').state;
  const field = (name) => fieldOf(renamed, '多语言载体', name);
  const read = (name, lang) => schema.formatFieldValue(field(name), valOf(renamed, '多语言载体', '样本', name), renamed.doc, lang);
  assert.equal(read('引单', 'zh-CN'), '乙');
  assert.equal(read('引单', 'en-US'), '首');
  assert.equal(read('引多', 'zh-CN'), '首、丙');
  assert.equal(read('引多', 'en-US'), '乙、首');
  assert.equal(field('引单').default, '首');
  assert.deepEqual(field('引多').default, ['首', '乙']);
  assert.equal(read('引用数组', 'zh-CN'), '首、乙');
  assert.equal(read('引用数组', 'en-US'), '丙');
  assert.equal(read('引用字典', 'zh-CN'), '首 乙、首、乙 首');
  assert.equal(read('引用字典', 'en-US'), '丙 首');
  // 内联多语言值 / 键不受元素改名影响
  assert.equal(read('内单', 'zh-CN'), '红');
  assert.equal(read('内单', 'en-US'), '绿');
  assert.equal(read('内多', 'zh-CN'), '金');
  assert.equal(read('内多', 'en-US'), '火');
  assert.equal(read('内联字典', 'zh-CN'), '键一 值A');
  assert.equal(read('内联字典', 'en-US'), '键二 值B');
});

check('7c countReferences / deleteElement：多选/数组/字典中的引用都计数并阻止删除；内联同名不计入也不阻止；清空后删除并清理引用默认值', () => {
  let state = populateBase(makeBaseState());
  // 基础文档中 乙 在：引多、引用数组、引用字典键、引用字典值(丙→乙)、引用值字典(k2) 各 1；内联不计。
  assert.equal(documentMod.countReferences(state.doc, '标签', '乙'), 5);
  expectThrows(() => documentMod.deleteElement(state, '标签', '乙'), /「乙」仍被 5 处引用/);
  assert.ok(schema.getElement(state.doc, { type: '标签', name: '乙' }), '被引用时不得删除');

  let doc = blankState();
  doc = createType(doc, '标签', []);
  doc = addEl(doc, '标签', '甲');
  doc = addEl(doc, '标签', '乙');
  doc = createType(doc, '容器', [
    { name: '单', ...refSingle('标签', { autoExtend: false }), default: '甲' },
    { name: '多', ...refMulti('标签', { autoExtend: false }), default: ['甲', '乙'] },
    { name: '数组', type: 'array', element: refMulti('标签', { autoExtend: false }), default: [['甲', '乙']] },
    {
      name: '字典',
      type: 'dict',
      key: refKey('标签', { autoExtend: false }),
      value: refMulti('标签', { autoExtend: false }),
      valueByKey: { 甲: refSingle('标签', { autoExtend: false }) },
      default: { 甲: '甲', 乙: ['甲', '乙'] },
    },
    { name: '内联同名', ...inlineSingle(['甲', '乙']), default: '甲' },
  ]);
  doc = addEl(doc, '容器', '样本');
  assert.equal(valOf(doc, '容器', '样本', '内联同名'), '甲');
  assert.equal(documentMod.countReferences(doc.doc, '标签', '甲'), 6, '单/多/数组/字典键/字典覆盖值/字典基础值 = 6；内联同名不计');
  const docBefore = JSON.stringify(doc.doc);
  expectThrows(() => documentMod.deleteElement(doc, '标签', '甲'), /「甲」仍被 6 处引用/);
  assert.equal(JSON.stringify(doc.doc), docBefore);
  // 内联字段只影响内联，不因目标引用保护而无法删除目标；先清空所有真实引用。
  doc = setVal(doc, '容器', '样本', '单', '');
  doc = setVal(doc, '容器', '样本', '多', ['乙']);
  doc = setVal(doc, '容器', '样本', '数组', [['乙']]);
  doc = setVal(doc, '容器', '样本', '字典', { 乙: ['乙'] });
  assert.equal(documentMod.countReferences(doc.doc, '标签', '甲'), 0, '内联同名字段与默认值不计入引用数');
  const deleted = documentMod.deleteElement(doc, '标签', '甲').state;
  assert.equal(schema.getElement(deleted.doc, { type: '标签', name: '甲' }), undefined);
  assert.deepEqual(typeOf(deleted, '标签').elementOrder, ['乙']);
  // 被删元素在引用字段的默认值 / valueByKey 中清理（未实际使用的默认值也保持合法）。
  assert.equal(fieldOf(deleted, '容器', '单').default, '');
  assert.deepEqual(fieldOf(deleted, '容器', '多').default, ['乙']);
  assert.deepEqual(fieldOf(deleted, '容器', '数组').default, [['乙']]);
  const dictSpec = fieldOf(deleted, '容器', '字典');
  assert.deepEqual(Object.keys(dictSpec.valueByKey), [], '被删元素对应的 valueByKey 覆盖项应移除');
  assert.deepEqual(dictSpec.default, { 乙: ['乙'] });
  // 内联同名字段与值原样保留。
  assert.deepEqual(fieldOf(deleted, '容器', '内联同名').options, ['甲', '乙']);
  assert.equal(fieldOf(deleted, '容器', '内联同名').default, '甲');
  assert.equal(valOf(deleted, '容器', '样本', '内联同名'), '甲');
});

check('7d duplicateElements：复制时引用单选/多选、数组、字典键值按 copyMap 重定向；内联同名值保持不变；副本数组/字典不共享引用', () => {
  let state = populateBase(makeBaseState());
  // 让标签 甲/乙 也放到同一页并同时被复制，从而 copyMap 能映射到副本名。
  const sheetId = state.layout.sheets[0].id;
  // 标签类型在本页隐藏：复制只带被选中的甲乙，不把未选中的桥接元素丙也卷进来；
  // 副本加入 visible 但仍受 hiddenTypes 隐藏，重新显示该类型后才出现在画布。
  state = documentMod.setTypeVisible(state, sheetId, '标签', false).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '载体', name: '样本' }, true, { x: 0, y: 0 }).state;
  for (const name of ['甲', '乙', '丙']) {
    state = documentMod.setElementVisible(state, sheetId, { type: '标签', name }, true, { x: 300, y: 0 }).state;
  }
  const result = documentMod.duplicateElements(state, sheetId, [
    { type: '载体', name: '样本' },
    { type: '标签', name: '甲' },
    { type: '标签', name: '乙' },
  ]);
  const next = result.state;
  assert.deepEqual(typeOf(next, '标签').elementOrder.slice(-2), ['甲 副本', '乙 副本']);
  const copyName = typeOf(next, '载体').elementOrder.find((name) => name !== '样本' && name.startsWith('样本'));
  assert.ok(copyName, '应产生载体副本');
  // 引用单选/多选指向副本；未复制的丙保持不变。
  assert.equal(valOf(next, '载体', copyName, '引单'), '甲 副本');
  assert.deepEqual(valOf(next, '载体', copyName, '引多'), ['甲 副本', '乙 副本']);
  assert.deepEqual(valOf(next, '载体', copyName, '引用数组'), [['乙 副本', '丙'], ['甲 副本'], []]);
  assert.deepEqual(valOf(next, '载体', copyName, '引用字典'), {
    '乙 副本': ['甲 副本', '丙'],
    '甲 副本': ['乙', '丙'],
    丙: ['乙 副本'],
  });
  assert.deepEqual(valOf(next, '载体', copyName, '引用值字典'), {
    k1: ['丙', '甲 副本'],
    k2: ['乙 副本'],
  });
  // 内联字段（含与元素同名的值/选项/键）不重定向。
  assert.equal(valOf(next, '载体', copyName, '内单'), '红');
  assert.deepEqual(valOf(next, '载体', copyName, '内多'), ['金', '水']);
  assert.equal(valOf(next, '载体', copyName, '伪装引用'), '乙');
  assert.deepEqual(valOf(next, '载体', copyName, '内联数组'), [['A', 'C'], ['B']]);
  assert.deepEqual(valOf(next, '载体', copyName, '内联字典'), { 甲: ['值A', '值C'], 乙: ['值B'] });
  // 原元素不变。
  assert.equal(valOf(next, '载体', '样本', '引单'), '甲');
  assert.deepEqual(valOf(next, '载体', '样本', '引多'), ['甲', '乙']);
  assert.deepEqual(valOf(next, '载体', '样本', '内联字典'), { 甲: ['值A', '值C'], 乙: ['值B'] });
  // 副本数组/字典不与原元素共享。
  assert.notEqual(valOf(next, '载体', copyName, '引多'), valOf(next, '载体', '样本', '引多'));
  assert.notEqual(valOf(next, '载体', copyName, '引用数组'), valOf(next, '载体', '样本', '引用数组'));
  assert.notEqual(valOf(next, '载体', copyName, '内联字典'), valOf(next, '载体', '样本', '内联字典'));
});

check('7e duplicateElements 边界回接：仅复制被引用目标时，未复制的 holder 在数组多选引用中插入副本名（不新建/不改变其它组），字典引用键同样回接；内联不受影响', () => {
  const state = populateBase(makeBaseState());
  const sheetId = state.layout.sheets[0].id;
  const result = documentMod.duplicateElements(state, sheetId, [{ type: '标签', name: '甲' }]);
  const next = result.state;
  const tagType = typeOf(next, '标签');
  assert.deepEqual(tagType.elementOrder, ['甲', '乙', '丙', '甲 副本']);
  assert.deepEqual(result.created, [{ type: '标签', name: '甲 副本' }]);
  // holder「样本」未被复制，但其数组多选引用在包含 甲 的组内插入副本名。
  assert.deepEqual(valOf(next, '载体', '样本', '引用数组'), [['乙', '丙'], ['甲', '甲 副本'], []]);
  // 字典引用键回接：新增键「甲 副本」保留旧键值的深拷贝；原键值不变。
  assert.deepEqual(Object.keys(valOf(next, '载体', '样本', '引用字典')), ['乙', '甲', '甲 副本', '丙']);
  assert.deepEqual(valOf(next, '载体', '样本', '引用字典')['甲 副本'], ['乙', '丙']);
  assert.deepEqual(valOf(next, '载体', '样本', '引用字典')['甲'], ['乙', '丙']);
  assert.notEqual(valOf(next, '载体', '样本', '引用字典')['甲 副本'], valOf(next, '载体', '样本', '引用字典')['甲']);
  // 内联字典（键与值均为 inline，选项/值故意与目标同名）完全不回接。
  assert.deepEqual(Object.keys(valOf(next, '载体', '样本', '内联字典')), ['甲', '乙']);
  assert.deepEqual(valOf(next, '载体', '样本', '内联字典'), { 甲: ['值A', '值C'], 乙: ['值B'] });
  // 顶层引用值不参与边界回接（保持旧语义），仍是原目标。
  assert.equal(valOf(next, '载体', '样本', '引单'), '甲');
  assert.deepEqual(valOf(next, '载体', '样本', '引多'), ['甲', '乙']);
  // 仅有一个目标被复制时，未选中目标不产生副本，也不改动其它组。
  assert.equal(schema.getElement(next.doc, { type: '标签', name: '乙 副本' }), undefined);
});

check('7f duplicateElements 边界回接（多选数组跨组）：每个含旧名的多选组都应在组内插入副本，不因前面的组已处理而漏插；组内已有副本不重复', () => {
  let state = blankState();
  state = createType(state, '标签', []);
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(state, '聚合', [
    { name: '分组', type: 'array', element: refMulti('标签', { autoExtend: false }), default: [] },
  ]);
  state = addEl(state, '聚合', '容器');
  state = setVal(state, '聚合', '容器', '分组', [
    ['甲', '乙'],
    ['甲', '丙'],
    ['乙', '丙'],
    ['甲', '乙'],
  ]);
  // 仅复制 甲：组 1/2/4 都应插入「甲 副本」；组 3 不含甲不变。
  const onlyA = documentMod.duplicateElements(state, state.layout.sheets[0].id, [{ type: '标签', name: '甲' }]).state;
  assert.deepEqual(valOf(onlyA, '聚合', '容器', '分组'), [
    ['甲', '甲 副本', '乙'],
    ['甲', '甲 副本', '丙'],
    ['乙', '丙'],
    ['甲', '甲 副本', '乙'],
  ]);
  // 仅复制 乙：组 1/3/4 都插入「乙 副本」；组 2 不含乙不变。
  const onlyB = documentMod.duplicateElements(state, state.layout.sheets[0].id, [{ type: '标签', name: '乙' }]).state;
  assert.deepEqual(valOf(onlyB, '聚合', '容器', '分组'), [
    ['甲', '乙', '乙 副本'],
    ['甲', '丙'],
    ['乙', '乙 副本', '丙'],
    ['甲', '乙', '乙 副本'],
  ]);
  // 同时复制甲和乙：同一组内两个副本都接在各自原项之后（不重复、不互换）。
  const both = documentMod.duplicateElements(state, state.layout.sheets[0].id, [
    { type: '标签', name: '甲' },
    { type: '标签', name: '乙' },
  ]).state;
  assert.deepEqual(valOf(both, '聚合', '容器', '分组'), [
    ['甲', '甲 副本', '乙', '乙 副本'],
    ['甲', '甲 副本', '丙'],
    ['乙', '乙 副本', '丙'],
    ['甲', '甲 副本', '乙', '乙 副本'],
  ]);
  // 组内已存在「甲 副本」时（脏数据场景）不重复插入同一副本名；其它组仍正常插入。
  const dirtyState = { ...state, doc: structuredClone(state.doc) };
  typeOf(dirtyState, '聚合').elements['容器'].values['分组'] = [
    ['甲', '乙'],
    ['甲', '甲 副本', '丙'],
    ['乙', '丙'],
  ];
  const dirtyCopied = documentMod.duplicateElements(dirtyState, dirtyState.layout.sheets[0].id, [
    { type: '标签', name: '甲' },
  ]).state;
  assert.deepEqual(valOf(dirtyCopied, '聚合', '容器', '分组'), [
    ['甲', '甲 副本', '乙'],
    ['甲', '甲 副本', '丙'],
    ['乙', '丙'],
  ]);
});

/* ═══════════════════════════════════════════════════════════════
 * 8. 字段级内联选项：add/rename/remove/reorder 与字段隔离
 * ═══════════════════════════════════════════════════════════════ */

function makeOptionsState() {
  let state = blankState();
  state = createType(state, '标签', []);
  state = addEl(state, '标签', '甲');
  state = createType(state, '选项类型', [
    { name: '单选', ...inlineSingle(['甲', '乙', '丙']), default: '甲' },
    { name: '多选', ...inlineMulti(['甲', '乙', '丙']), default: ['甲', '乙'] },
    { name: '别的', ...inlineSingle(['甲', '乙']), default: '甲' },
    { name: '引用', ...refSingle('标签', { autoExtend: false }), default: '' },
  ]);
  state = addEl(state, '选项类型', '行一');
  state = addEl(state, '选项类型', '行二');
  return state;
}

check('8a addEnumOption：追加/按位置插入，校验空/重名/超长/控制字符/越界；只影响指定字段', () => {
  let state = makeOptionsState();
  state = documentMod.addEnumOption(state, '选项类型', '单选', '丁').state;
  assert.deepEqual(fieldOf(state, '选项类型', '单选').options, ['甲', '乙', '丙', '丁']);
  assert.deepEqual(fieldOf(state, '选项类型', '别的').options, ['甲', '乙'], '其它字段的同名选项不受影响');
  assert.equal(valOf(state, '选项类型', '行一', '单选'), '甲');
  state = documentMod.addEnumOption(state, '选项类型', '单选', '首', 0).state;
  assert.deepEqual(fieldOf(state, '选项类型', '单选').options, ['首', '甲', '乙', '丙', '丁']);
  state = documentMod.addEnumOption(state, '选项类型', '单选', '末', 5).state;
  assert.equal(fieldOf(state, '选项类型', '单选').options[5], '末', 'index === options.length 允许追加');
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '甲'), /选项「甲」已存在/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '   '), /选项名称不能为空/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '超'.repeat(61)), /选项名称不能超过 60 个字符/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '坏\u0007名'), /选项名称不能包含控制字符/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '新', -1), /选项位置不合法/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '新', 7), /选项位置不合法/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '单选', '新', 1.5), /选项位置不合法/);
  // 引用来源字段不能调用选项操作。
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '引用', '甲'), /字段「引用」不是内联选择字段/);
  expectThrows(() => documentMod.addEnumOption(state, '选项类型', '不存在', '甲'), /字段「不存在」不存在/);
  expectThrows(() => documentMod.addEnumOption(state, '不存在', '单选', '甲'), /类型「不存在」不存在/);
  // 多选字段同样支持选项编辑。
  state = documentMod.addEnumOption(state, '选项类型', '多选', '丁').state;
  assert.deepEqual(fieldOf(state, '选项类型', '多选').options, ['甲', '乙', '丙', '丁']);
  assert.deepEqual(valOf(state, '选项类型', '行一', '多选'), ['甲', '乙']);
});

check('8b renameEnumOption：迁移指定字段的值（单选/多选/多语言/默认值），其它字段同名选项与值完全不动', () => {
  let state = makeOptionsState();
  // 先让元素值有差异，并覆盖多语言场景（单选字段临时开启 localized 不必要；用字符串值即可）。
  const renamed = documentMod.renameEnumOption(state, '选项类型', '单选', '甲', '新甲').state;
  assert.deepEqual(fieldOf(renamed, '选项类型', '单选').options, ['新甲', '乙', '丙']);
  assert.equal(fieldOf(renamed, '选项类型', '单选').default, '新甲');
  assert.equal(valOf(renamed, '选项类型', '行一', '单选'), '新甲');
  assert.equal(valOf(renamed, '选项类型', '行二', '单选'), '新甲');
  // 其它字段：同名选项 '甲' 保留，值保留。
  assert.deepEqual(fieldOf(renamed, '选项类型', '多选').options, ['甲', '乙', '丙']);
  assert.deepEqual(valOf(renamed, '选项类型', '行一', '多选'), ['甲', '乙']);
  assert.deepEqual(fieldOf(renamed, '选项类型', '别的').options, ['甲', '乙']);
  assert.equal(valOf(renamed, '选项类型', '行一', '别的'), '甲');
  // 原快照不可变。
  assert.equal(valOf(state, '选项类型', '行一', '单选'), '甲');

  // 多选字段改名：数组内替换且去重保序；默认值同步。
  state = setVal(state, '选项类型', '行一', '多选', ['乙', '甲', '乙']);
  let multiRenamed = documentMod.renameEnumOption(state, '选项类型', '多选', '甲', '甲二').state;
  assert.deepEqual(fieldOf(multiRenamed, '选项类型', '多选').options, ['甲二', '乙', '丙']);
  assert.deepEqual(fieldOf(multiRenamed, '选项类型', '多选').default, ['甲二', '乙']);
  assert.deepEqual(valOf(multiRenamed, '选项类型', '行一', '多选'), ['乙', '甲二']);
  assert.deepEqual(valOf(multiRenamed, '选项类型', '行二', '多选'), ['甲二', '乙']);
  // 单选字段不受多选字段同名改名的连带影响。
  assert.equal(valOf(multiRenamed, '选项类型', '行一', '单选'), '甲');
  assert.deepEqual(fieldOf(multiRenamed, '选项类型', '单选').options, ['甲', '乙', '丙']);
  assert.deepEqual(fieldOf(multiRenamed, '选项类型', '别的').options, ['甲', '乙']);
  assert.equal(valOf(multiRenamed, '选项类型', '行一', '别的'), '甲');

  // 错误契约。
  expectThrows(() => documentMod.renameEnumOption(state, '选项类型', '单选', '无此', '新'), /选项「无此」不存在/);
  expectThrows(() => documentMod.renameEnumOption(state, '选项类型', '单选', '甲', '乙'), /选项「乙」已存在，不能重命名/);
  expectThrows(() => documentMod.renameEnumOption(state, '选项类型', '单选', '甲', '  '), /选项名称不能为空/);
  expectThrows(() => documentMod.renameEnumOption(state, '选项类型', '单选', '甲', '超'.repeat(61)), /选项名称不能超过 60 个字符/);
  expectThrows(() => documentMod.renameEnumOption(state, '选项类型', '引用', '甲', '新'), /字段「引用」不是内联选择字段/);
  // 同名不改是 no-op（返回原快照引用）。
  assert.equal(documentMod.renameEnumOption(state, '选项类型', '单选', '甲', '甲').state, state);

  // 多语言内联字段：所有语言值一起迁移。
  let loc = blankState();
  loc = createType(loc, '多语言选项', [
    { name: '单选', ...inlineSingle(['甲', '乙']), default: '甲', localized: true },
    { name: '多选', ...inlineMulti(['甲', '乙', '丙']), default: ['甲'], localized: true },
  ]);
  loc = addEl(loc, '多语言选项', '样本');
  loc = setVal(loc, '多语言选项', '样本', '单选', { 'zh-CN': '甲', 'en-US': '乙' });
  loc = setVal(loc, '多语言选项', '样本', '多选', { 'zh-CN': ['甲', '乙'], 'en-US': ['乙', '甲'] });
  loc = documentMod.renameEnumOption(loc, '多语言选项', '单选', '甲', '甲改').state;
  assert.equal(schema.formatFieldValue(fieldOf(loc, '多语言选项', '单选'), valOf(loc, '多语言选项', '样本', '单选'), loc.doc, 'zh-CN'), '甲改');
  assert.equal(schema.formatFieldValue(fieldOf(loc, '多语言选项', '单选'), valOf(loc, '多语言选项', '样本', '单选'), loc.doc, 'en-US'), '乙');
  assert.equal(fieldOf(loc, '多语言选项', '单选').default, '甲改');
  // 多选字段选项 '甲' 未被单选的改名影响。
  assert.equal(schema.formatFieldValue(fieldOf(loc, '多语言选项', '多选'), valOf(loc, '多语言选项', '样本', '多选'), loc.doc, 'zh-CN'), '甲、乙');
  loc = documentMod.renameEnumOption(loc, '多语言选项', '多选', '甲', '甲二').state;
  assert.equal(schema.formatFieldValue(fieldOf(loc, '多语言选项', '多选'), valOf(loc, '多语言选项', '样本', '多选'), loc.doc, 'zh-CN'), '甲二、乙');
  assert.equal(schema.formatFieldValue(fieldOf(loc, '多语言选项', '多选'), valOf(loc, '多语言选项', '样本', '多选'), loc.doc, 'en-US'), '乙、甲二');
  assert.deepEqual(fieldOf(loc, '多语言选项', '多选').default, ['甲二']);
  assert.equal(valOf(loc, '多语言选项', '样本', '单选')['zh-CN'], '甲改', '单选值不因多选字段改名变化');
});

check('8c removeEnumOption：被元素值或默认值使用的选项拒绝删除并中文报错；未使用可删；不误伤其它字段同名选项', () => {
  let state = makeOptionsState();
  // 单选：选项 '甲' 被 行一/行二 的值及 default 使用 → 3 处。
  expectThrows(
    () => documentMod.removeEnumOption(state, '选项类型', '单选', '甲'),
    /选项「甲」仍被 3 处使用，不能删除/,
  );
  // 多选：'甲' 被两行多选值与 default 使用（多选数组/多语言只算每元素一次 + default 一次）。
  expectThrows(
    () => documentMod.removeEnumOption(state, '选项类型', '多选', '甲'),
    /选项「甲」仍被 3 处使用，不能删除/,
  );
  // 多选字段的 '丙' 未被使用：可删，且其它字段的 '丙' 保留。
  state = documentMod.removeEnumOption(state, '选项类型', '多选', '丙').state;
  assert.deepEqual(fieldOf(state, '选项类型', '多选').options, ['甲', '乙']);
  assert.deepEqual(fieldOf(state, '选项类型', '单选').options, ['甲', '乙', '丙'], '同名字段其它字段的选项不受影响');
  assert.equal(valOf(state, '选项类型', '行一', '多选')?.[0], '甲');
  // 仅被默认值使用也算使用：清空元素值但仍保留 default '甲' -> 1 处。
  state = setVal(state, '选项类型', '行一', '单选', '乙');
  state = setVal(state, '选项类型', '行二', '单选', '乙');
  expectThrows(
    () => documentMod.removeEnumOption(state, '选项类型', '单选', '甲'),
    /选项「甲」仍被 1 处使用，不能删除/,
  );
  // 未被任何值/默认值使用：可删。
  state = documentMod.removeEnumOption(state, '选项类型', '单选', '丙').state;
  assert.deepEqual(fieldOf(state, '选项类型', '单选').options, ['甲', '乙']);
  expectThrows(() => documentMod.removeEnumOption(state, '选项类型', '单选', '不存在'), /选项「不存在」不存在/);
  expectThrows(() => documentMod.removeEnumOption(state, '选项类型', '引用', '甲'), /字段「引用」不是内联选择字段/);
});

check('8d reorderEnumOptions：只重排指定字段 options，不改元素值/默认值/其它字段；必须是完整排列', () => {
  let state = makeOptionsState();
  state = setVal(state, '选项类型', '行一', '多选', ['丙', '甲']);
  const reordered = documentMod.reorderEnumOptions(state, '选项类型', '多选', ['丙', '乙', '甲']).state;
  assert.deepEqual(fieldOf(reordered, '选项类型', '多选').options, ['丙', '乙', '甲']);
  assert.deepEqual(fieldOf(reordered, '选项类型', '多选').default, ['甲', '乙'], '默认值顺序不因选项重排改变');
  assert.deepEqual(valOf(reordered, '选项类型', '行一', '多选'), ['丙', '甲']);
  assert.deepEqual(fieldOf(reordered, '选项类型', '单选').options, ['甲', '乙', '丙']);
  assert.deepEqual(valOf(reordered, '选项类型', '行一', '单选'), '甲');
  expectThrows(() => documentMod.reorderEnumOptions(state, '选项类型', '多选', ['甲', '乙']), /选项顺序必须是当前选项的完整排列/);
  expectThrows(() => documentMod.reorderEnumOptions(state, '选项类型', '多选', ['甲', '甲', '乙']), /选项顺序必须是当前选项的完整排列/);
  expectThrows(() => documentMod.reorderEnumOptions(state, '选项类型', '多选', ['甲', '乙', '不存在']), /选项顺序必须是当前选项的完整排列/);
  expectThrows(() => documentMod.reorderEnumOptions(state, '选项类型', '引用', ['甲']), /字段「引用」不是内联选择字段/);
  // 以原顺序重排：options 与全部值保持原样（无可见变更）。
  const same = documentMod.reorderEnumOptions(state, '选项类型', '多选', ['甲', '乙', '丙']).state;
  assert.deepEqual(fieldOf(same, '选项类型', '多选').options, ['甲', '乙', '丙']);
  assert.deepEqual(valOf(same, '选项类型', '行一', '多选'), ['丙', '甲']);
});

/* ═══════════════════════════════════════════════════════════════
 * 9. 资源分类：字段级内联单选；新增 / 改名 / 删除保护 / 排序
 * ═══════════════════════════════════════════════════════════════ */

function makeCategoryState() {
  let state = blankState();
  state = createType(state, '资源', [], { primary: true, card: true });
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '资源', name);
  return state;
}

function categoryField(state, typeName = '资源') {
  const fieldName = schema.categoryFieldNameFor(typeName, true);
  assert.ok(fieldName, `${typeName} 应有分类字段名`);
  return fieldOf(state, typeName, fieldName);
}

check('9a 自定义 primary 自动补「类型」内联单选选择字段；不创建 <名>类型 分类枚举类型；初始 options 为空', () => {
  const state = makeCategoryState();
  assert.equal(schema.getType(state.doc, '资源类型'), undefined, '不得再创建独立分类枚举类型');
  assert.deepEqual(state.doc.types.map((type) => type.name), ['物品', '配方', '建筑', '资源']);
  const field = categoryField(state);
  assert.equal(field.name, '类型');
  assert.equal(field.type, 'enum');
  assert.equal(field.source, 'inline');
  assert.equal(field.multiple, false);
  assert.equal(field.enumType, '');
  assert.deepEqual(field.options, []);
  assert.equal(field.default, '');
  assert.equal(schema.getField(typeOf(state, '资源'), '物品类型'), undefined);
  // 资源分类器读的是同一个字段。
  assert.deepEqual(resourceMod.resourceClassifierFor(state.doc, '资源'), { fieldName: '类型', options: [] });
  assert.equal(resourceMod.resourceCategoryField(typeOf(state, '资源')), field);
  assert.equal(resourceMod.isResourceCategoryField(typeOf(state, '资源'), '类型'), true);
  assert.equal(resourceMod.isResourceCategoryField(typeOf(state, '物品'), '类型'), true);
  assert.equal(resourceMod.isResourceCategoryField(typeOf(state, '物品'), '物品类型'), false);
});

check('9b 分类新增：addResourceCategory 写入分类字段 options 末尾（不新增类型/不碰内置类型），自动命名并选中；重复/非法名拒绝', () => {
  let state = makeCategoryState();
  let result = resourceMod.addResourceCategory(state, '资源', '矿物');
  assert.equal(result.category, '矿物');
  state = result.state;
  assert.deepEqual(categoryField(state).options, ['矿物']);
  assert.deepEqual(categoryField(state).options, ['矿物']);
  assert.deepEqual(state.doc.types.map((type) => type.name), ['物品', '配方', '建筑', '资源'], '不得新增分类类型');
  assert.equal(schema.getType(state.doc, '资源类型'), undefined);
  // 新元素默认分类仍为空（只有当前分类由 App 在界面预设）。
  assert.equal(valOf(state, '资源', '甲', '类型'), '');
  state = resourceMod.addResourceCategory(state, '资源', '金属').state;
  state = resourceMod.addResourceCategory(state, '资源', '零件').state;
  assert.deepEqual(categoryField(state).options, ['矿物', '金属', '零件']);
  // 自动命名避开已有名字。
  let auto1 = resourceMod.addResourceCategory(state, '资源');
  assert.equal(auto1.category, '新小类');
  state = auto1.state;
  let auto2 = resourceMod.addResourceCategory(state, '资源');
  assert.equal(auto2.category, '新小类 2');
  state = auto2.state;
  assert.deepEqual(categoryField(state).options.slice(-2), ['新小类', '新小类 2']);
  // suggestResourceCategoryName 纯函数。
  assert.equal(resourceMod.suggestResourceCategoryName(['新小类', '新小类 2']), '新小类 3');
  assert.equal(resourceMod.suggestResourceCategoryName(['矿物'], '矿物'), '矿物 2');
  // 错误契约。
  expectThrows(() => resourceMod.addResourceCategory(state, '资源', '矿物'), /小类「矿物」已存在/);
  expectThrows(() => resourceMod.addResourceCategory(state, '资源', '   '), /小类名称不能为空/);
  expectThrows(() => resourceMod.addResourceCategory(state, '资源', '长'.repeat(41)), /小类名称不能超过 40 个字符/);
  expectThrows(() => resourceMod.addResourceCategory(state, '资源', '坏\u0007名'), /小类名称不能包含控制字符/);
  expectThrows(() => resourceMod.addResourceCategory(state, '科技', '类'), /不是资源库大类/);
  // 内置物品的 物品类型 字段同属 inline 单选，可直接操作且不影响 doc.types。
  let builtin = blankState();
  builtin = addEl(builtin, '物品', '铁矿石');
  const added = resourceMod.addResourceCategory(builtin, '物品', '矿物');
  assert.equal(added.category, '矿物');
  assert.deepEqual(fieldOf(added.state, '物品', '类型').options, ['矿物']);
  assert.deepEqual(added.state.doc.types.map((type) => type.name), ['物品', '配方', '建筑']);
});

check('9c 分类计数/筛选：真实小类 → 末尾固定「配置」（只计未分类，含 0）；无「全部」且未知 key 不匹配', () => {
  assert.equal(resourceMod.RESOURCE_CONFIG_KEY, '__none__');
  assert.equal(resourceMod.RESOURCE_ALL_KEY, undefined, '不再导出「全部」伪小类常量');
  assert.equal(resourceMod.RESOURCE_NONE_KEY, undefined, '旧「未分类」常量已由 RESOURCE_CONFIG_KEY 取代');
  let state = makeCategoryState();
  for (const name of ['矿物', '金属', '零件']) state = resourceMod.addResourceCategory(state, '资源', name).state;
  // 初始全未分类：没有「全部」；配置在最后且计数为 3（0 个的小类仍列出）。
  let subs = resourceMod.resourceSubcategories(state.doc, '资源');
  assert.deepEqual(
    subs.map((entry) => [entry.key, entry.kind, entry.count]),
    [['矿物', 'sub', 0], ['金属', 'sub', 0], ['零件', 'sub', 0], ['__none__', 'config', 3]],
  );
  assert.equal(subs.at(-1).label, '配置');
  assert.equal(resourceMod.configHasNoElements(state.doc, '资源'), false);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '__none__'), ['甲', '乙', '丙']);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '矿物'), []);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '__all__'), []);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '不存在'), []);
  assert.equal(resourceMod.isResourceElementInSubcategory(state.doc, '资源', '甲', '__all__'), false);
  assert.equal(resourceMod.isResourceElementInSubcategory(state.doc, '资源', '甲', '不存在'), false);
  assert.equal(resourceMod.isResourceElementInSubcategory(state.doc, '资源', '不存在元素', '__none__'), false, '不存在的元素也不匹配配置');
  state = setVal(state, '资源', '甲', '类型', '矿物');
  state = setVal(state, '资源', '乙', '类型', '金属');
  state = setVal(state, '资源', '丙', '类型', '矿物');
  subs = resourceMod.resourceSubcategories(state.doc, '资源');
  assert.deepEqual(
    subs.map((entry) => [entry.key, entry.kind, entry.count]),
    [['矿物', 'sub', 2], ['金属', 'sub', 1], ['零件', 'sub', 0], ['__none__', 'config', 0]],
  );
  assert.equal(resourceMod.configHasNoElements(state.doc, '资源'), true, '全部已分类时配置仍固定存在且为空');
  assert.equal(subs.at(-1).label, '配置');
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '__none__'), []);
  assert.equal(resourceMod.resourceElementCategory(state.doc, '资源', '甲'), '矿物');
  assert.equal(resourceMod.resourceElementCategory(state.doc, '资源', '乙'), '金属');
  assert.equal(resourceMod.resourceElementCategory(state.doc, '资源', '丙'), '矿物');
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '矿物'), ['甲', '丙']);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '金属'), ['乙']);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '零件'), []);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '__none__'), []);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '__all__'), [], '旧的「全部」key 是未知 key，不匹配任何元素');
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '未知小类'), []);
  // 非 primary 自定义类型没有分类字段/分类器。
  let plain = createType(state, '普通', []);
  assert.equal(resourceMod.resourceClassifierFor(plain.doc, '普通'), null);
  assert.deepEqual(
    resourceMod.resourceSubcategories(plain.doc, '普通').map((entry) => [entry.key, entry.kind, entry.count]),
    [['__none__', 'config', 0]],
    '没有真实小类（也没有元素）时配置是唯一项',
  );
  const plainWithElement = addEl(plain, '普通', '无分类元素');
  assert.deepEqual(
    resourceMod.resourceSubcategories(plainWithElement.doc, '普通').map((entry) => [entry.key, entry.kind, entry.count]),
    [['__none__', 'config', 1]],
    '没有分类字段时所有元素都归入配置且非空',
  );
  assert.equal(resourceMod.configHasNoElements(plainWithElement.doc, '普通'), false);
  assert.equal(resourceMod.resourceElementCategory(plainWithElement.doc, '普通', '无分类元素'), null);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(plainWithElement.doc, '普通', '__none__'), ['无分类元素']);
  assert.equal(resourceMod.configHasNoElements(state.doc, '不存在的类型'), true);
  assert.deepEqual(
    resourceMod.resourceSubcategories(state.doc, '不存在的类型').map((entry) => [entry.key, entry.kind, entry.count]),
    [['__none__', 'config', 0]],
  );
  // 空类型（没有任何元素）也是配置唯一项。
  const emptyResource = createType(state, '空资源', [], { primary: true, card: true });
  assert.deepEqual(
    resourceMod.resourceSubcategories(emptyResource.doc, '空资源').map((entry) => [entry.key, entry.kind, entry.count]),
    [['__none__', 'config', 0]],
  );
  assert.equal(resourceMod.configHasNoElements(emptyResource.doc, '空资源'), true);
  assert.deepEqual(resourceMod.resourceBigTypes(state.doc).map((type) => type.name), ['物品', '配方', '建筑', '资源']);
});

check('9c2 配置匹配含值已失效/空值/非字符串：失效分类值不再计入旧小类，而计入配置并可被取出', () => {
  let state = makeCategoryState();
  for (const name of ['矿物', '金属']) state = resourceMod.addResourceCategory(state, '资源', name).state;
  state = setVal(state, '资源', '甲', '类型', '矿物');
  state = setVal(state, '资源', '乙', '类型', '金属');
  // 模拟旧存档 / 选项被设置保存删改后残留的失效值、空值与非字符串值。
  state = {
    ...state,
    doc: {
      ...state.doc,
      types: state.doc.types.map((type) => {
        if (type.name !== '资源') return type;
        return {
          ...type,
          elements: {
            ...type.elements,
            甲: { ...type.elements['甲'], values: { ...type.elements['甲'].values, 类型: '已失效的小类' } },
            丙: { ...type.elements['丙'], values: { ...type.elements['丙'].values, 类型: 42 } },
          },
        };
      }),
    },
  };
  assert.equal(resourceMod.resourceElementCategory(state.doc, '资源', '甲'), null);
  assert.equal(resourceMod.resourceElementCategory(state.doc, '资源', '丙'), null);
  assert.deepEqual(
    resourceMod.resourceSubcategories(state.doc, '资源').map((entry) => [entry.key, entry.kind, entry.count]),
    [['矿物', 'sub', 0], ['金属', 'sub', 1], ['__none__', 'config', 2]],
  );
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '__none__'), ['甲', '丙']);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '矿物'), []);
  assert.deepEqual(resourceMod.resourceElementsInSubcategory(state.doc, '资源', '已失效的小类'), [], '失效值不是真实小类 key');
  assert.equal(resourceMod.isResourceElementInSubcategory(state.doc, '资源', '甲', '__none__'), true);
  assert.equal(resourceMod.configHasNoElements(state.doc, '资源'), false);
});

check('9d 分类改名：同步分类字段 options、所有元素值（多选不适用因为恒单选）、默认值；其它内联字段同名选项不受影响；重名/空名拒绝', () => {
  let state = makeCategoryState();
  for (const name of ['矿物', '金属', '零件']) state = resourceMod.addResourceCategory(state, '资源', name).state;
  state = setVal(state, '资源', '甲', '类型', '矿物');
  state = setVal(state, '资源', '乙', '类型', '金属');
  state = setVal(state, '资源', '丙', '类型', '矿物');
  // 通过设置保存把默认值设为「金属」。
  let meta = metaFromState(state, '资源');
  meta.fields = meta.fields.map((field) => (field.name === '类型' ? { ...field, default: '金属' } : field));
  state = documentMod.updateEnumType(state, '资源', meta).state;
  assert.equal(categoryField(state).default, '金属');
  // 加一个与分类字段同名的内联选项字段，改名互不影响。
  meta = metaFromState(state, '资源');
  meta.fields = [
    ...meta.fields,
    { name: '自定义同名', ...inlineSingle(['矿物', '金属', '零件']), default: '矿物' },
  ];
  state = documentMod.updateEnumType(state, '资源', meta).state;
  state = setVal(state, '资源', '甲', '自定义同名', '矿物');

  let renamed = resourceMod.renameResourceCategory(state, '资源', '金属', '合金');
  assert.equal(renamed.category, '合金');
  state = renamed.state;
  assert.deepEqual(categoryField(state).options, ['矿物', '合金', '零件']);
  assert.equal(categoryField(state).default, '合金', '字段默认值同步迁移');
  assert.equal(valOf(state, '资源', '甲', '类型'), '矿物');
  assert.equal(valOf(state, '资源', '乙', '类型'), '合金');
  assert.equal(valOf(state, '资源', '丙', '类型'), '矿物');
  // 其它内联字段的同名选项与值不动。
  assert.deepEqual(fieldOf(state, '资源', '自定义同名').options, ['矿物', '金属', '零件']);
  assert.equal(valOf(state, '资源', '甲', '自定义同名'), '矿物');
  // 使用计数：甲丙=矿石原矿物；改名后金属不再被使用，但「合金」被乙和 default 使用。
  assert.equal(resourceMod.countResourceCategoryUses(state.doc, '资源', '矿物'), 2);
  assert.equal(resourceMod.countResourceCategoryUses(state.doc, '资源', '合金'), 2);
  assert.equal(resourceMod.countResourceCategoryUses(state.doc, '资源', '零件'), 0);

  expectThrows(() => resourceMod.renameResourceCategory(state, '资源', '矿物', '零件'), /小类「零件」已存在/);
  expectThrows(() => resourceMod.renameResourceCategory(state, '资源', '不存在', '新'), /小类「不存在」不存在/);
  expectThrows(() => resourceMod.renameResourceCategory(state, '资源', '零件', '  '), /小类名称不能为空/);
  // 同名改名 no-op，快照引用保持不变。
  assert.equal(resourceMod.renameResourceCategory(state, '资源', '矿物', '矿物').state, state);
});

check('9e 分类删除保护：仍被元素或默认值使用时拒绝并保留全部数据；空小类可删，入口仍为末尾配置；内置与自定义同样规则', () => {
  let state = makeCategoryState();
  for (const name of ['矿物', '金属', '零件']) state = resourceMod.addResourceCategory(state, '资源', name).state;
  state = setVal(state, '资源', '甲', '类型', '矿物');
  state = setVal(state, '资源', '乙', '类型', '金属');
  const before = JSON.stringify(state.doc);
  expectThrows(
    () => resourceMod.deleteResourceCategory(state, '资源', '矿物'),
    /小类「矿物」仍被 1 处引用，先移除引用再删除/,
  );
  expectThrows(
    () => resourceMod.deleteResourceCategory(state, '资源', '金属'),
    /小类「金属」仍被 1 处引用，先移除引用再删除/,
  );
  assert.equal(JSON.stringify(state.doc), before, '删除被拒后分类选项与元素值都不得变化');

  // 未使用的小类可删。
  state = resourceMod.deleteResourceCategory(state, '资源', '零件').state;
  assert.deepEqual(categoryField(state).options, ['矿物', '金属']);
  assert.equal(valOf(state, '资源', '甲', '类型'), '矿物');
  assert.equal(valOf(state, '资源', '乙', '类型'), '金属');
  expectThrows(() => resourceMod.deleteResourceCategory(state, '资源', '零件'), /小类「零件」不存在/);
  // 元素清空使用后即可删除。
  state = setVal(state, '资源', '甲', '类型', '');
  state = resourceMod.deleteResourceCategory(state, '资源', '矿物').state;
  assert.deepEqual(categoryField(state).options, ['金属']);
  assert.equal(valOf(state, '资源', '甲', '类型'), '');
  assert.equal(resourceMod.resourceElementCategory(state.doc, '资源', '甲'), null);
  const subs = resourceMod.resourceSubcategories(state.doc, '资源');
  assert.deepEqual(subs.map((entry) => [entry.key, entry.kind, entry.count]), [['金属', 'sub', 1], ['__none__', 'config', 2]]);

  // 仅被默认值使用也算引用，删除保护计数含默认值。
  let defaulted = makeCategoryState();
  defaulted = resourceMod.addResourceCategory(defaulted, '资源', '默认类').state;
  let meta = metaFromState(defaulted, '资源');
  meta.fields = meta.fields.map((field) => (field.name === '类型' ? { ...field, default: '默认类' } : field));
  defaulted = documentMod.updateEnumType(defaulted, '资源', meta).state;
  assert.equal(resourceMod.countResourceCategoryUses(defaulted.doc, '资源', '默认类'), 1);
  expectThrows(
    () => resourceMod.deleteResourceCategory(defaulted, '资源', '默认类'),
    /小类「默认类」仍被 1 处引用，先移除引用再删除/,
  );
  meta = metaFromState(defaulted, '资源');
  meta.fields = meta.fields.map((field) => (field.name === '类型' ? { ...field, default: '' } : field));
  defaulted = documentMod.updateEnumType(defaulted, '资源', meta).state;
  defaulted = resourceMod.deleteResourceCategory(defaulted, '资源', '默认类').state;
  assert.deepEqual(categoryField(defaulted).options, []);

  // 内置 物品 的分类同样受保护。
  let items = blankState();
  items = resourceMod.addResourceCategory(items, '物品', '矿物').state;
  items = addEl(items, '物品', '铁矿石');
  items = setVal(items, '物品', '铁矿石', '类型', '矿物');
  expectThrows(
    () => resourceMod.deleteResourceCategory(items, '物品', '矿物'),
    /小类「矿物」仍被 1 处引用，先移除引用再删除/,
  );
});

check('9f 分类排序：reorderResourceCategories 仅重排 options（保持值/默认值/其它字段）；完整排列校验', () => {
  let state = makeCategoryState();
  for (const name of ['矿物', '金属', '零件']) state = resourceMod.addResourceCategory(state, '资源', name).state;
  state = setVal(state, '资源', '甲', '类型', '矿物');
  let meta = metaFromState(state, '资源');
  meta.fields = meta.fields.map((field) => (field.name === '类型' ? { ...field, default: '金属' } : field));
  state = documentMod.updateEnumType(state, '资源', meta).state;
  const reordered = resourceMod.reorderResourceCategories(state, '资源', ['零件', '矿物', '金属']).state;
  assert.deepEqual(categoryField(reordered).options, ['零件', '矿物', '金属']);
  assert.equal(valOf(reordered, '资源', '甲', '类型'), '矿物', '排序不改元素值');
  assert.equal(categoryField(reordered).default, '金属', '排序不改默认值');
  assert.deepEqual(
    resourceMod.resourceSubcategories(reordered.doc, '资源').map((entry) => [entry.key, entry.kind, entry.count]),
    [['零件', 'sub', 0], ['矿物', 'sub', 1], ['金属', 'sub', 0], ['__none__', 'config', 2]],
  );
  expectThrows(() => resourceMod.reorderResourceCategories(state, '资源', ['矿物', '金属']), /小类顺序无效：必须是现有小类的完整排列/);
  expectThrows(() => resourceMod.reorderResourceCategories(state, '资源', ['矿物', '金属', '矿物']), /小类顺序无效：必须是现有小类的完整排列/);
  expectThrows(() => resourceMod.reorderResourceCategories(state, '资源', ['矿物', '金属', '未知']), /小类顺序无效：必须是现有小类的完整排列/);
  assert.equal(resourceMod.reorderResourceCategories(state, '资源', ['矿物', '金属', '零件']).state, state, '顺序相同应为 no-op');
});

/* ═══════════════════════════════════════════════════════════════
 * 10. updateEnumType（设置保存）：选项改名迁移、单多选互转及防丢值
 * ═══════════════════════════════════════════════════════════════ */

check('10a 设置保存的内联选项改名：optionRenames 只迁移目标字段的值/默认值；缺提示时拒绝静默丢值；不同字段同名选项独立', () => {
  let state = makeOptionsState();
  const meta = metaFromState(state, '选项类型');
  meta.fields = meta.fields.map((field) => {
    if (field.name !== '单选') return field;
    return { ...field, options: ['甲新', '乙', '丙'], default: '甲新' };
  });
  // 1) 不带改名提示：旧值「甲」在新选项中不存在 → 拒绝，绝不静默清空。
  expectThrows(
    () => documentMod.updateEnumType(state, '选项类型', meta),
    /选项「甲」仍被 2 处使用，不能删除/,
  );
  // 2) 带正确提示：单选字段的默认值与两行值都迁到「甲新」；多选/别的字段的同名选项与值不动。
  meta.optionRenames = [{ field: '单选', path: [], from: '甲', to: '甲新' }];
  state = documentMod.updateEnumType(state, '选项类型', meta).state;
  assert.deepEqual(fieldOf(state, '选项类型', '单选').options, ['甲新', '乙', '丙']);
  assert.equal(fieldOf(state, '选项类型', '单选').default, '甲新');
  assert.equal(valOf(state, '选项类型', '行一', '单选'), '甲新');
  assert.equal(valOf(state, '选项类型', '行二', '单选'), '甲新');
  assert.deepEqual(fieldOf(state, '选项类型', '多选').options, ['甲', '乙', '丙']);
  assert.deepEqual(fieldOf(state, '选项类型', '多选').default, ['甲', '乙']);
  assert.deepEqual(valOf(state, '选项类型', '行一', '多选'), ['甲', '乙']);
  assert.deepEqual(fieldOf(state, '选项类型', '别的').options, ['甲', '乙']);
  assert.equal(valOf(state, '选项类型', '行一', '别的'), '甲');
  // optionRenames 不进入文档。
  assert.equal('optionRenames' in state.doc.types.find((type) => type.name === '选项类型'), false);

  // 3) 同一保存批次只改多选字段的选项名（单选已有「甲新」不受影响）。
  const meta2 = metaFromState(state, '选项类型');
  meta2.fields = meta2.fields.map((field) => {
    if (field.name !== '多选') return field;
    return { ...field, options: ['甲二', '乙', '丙'], default: ['甲二', '乙'] };
  });
  meta2.optionRenames = [{ field: '多选', path: [], from: '甲', to: '甲二' }];
  state = documentMod.updateEnumType(state, '选项类型', meta2).state;
  assert.deepEqual(fieldOf(state, '选项类型', '多选').options, ['甲二', '乙', '丙']);
  assert.deepEqual(fieldOf(state, '选项类型', '多选').default, ['甲二', '乙']);
  assert.deepEqual(valOf(state, '选项类型', '行一', '多选'), ['甲二', '乙']);
  assert.deepEqual(valOf(state, '选项类型', '行二', '多选'), ['甲二', '乙']);
  assert.deepEqual(fieldOf(state, '选项类型', '单选').options, ['甲新', '乙', '丙']);
  assert.equal(valOf(state, '选项类型', '行一', '单选'), '甲新');
  assert.deepEqual(fieldOf(state, '选项类型', '别的').options, ['甲', '乙']);
  assert.equal(valOf(state, '选项类型', '行一', '别的'), '甲');

  // 4) 改名 + 删除被使用选项混在一起：拒绝且原快照不变。
  const before = JSON.stringify(state.doc);
  const metaBad = metaFromState(state, '选项类型');
  metaBad.fields = metaBad.fields.map((field) => {
    if (field.name !== '单选') return field;
    return { ...field, options: ['乙', '丙'], default: '' };
  });
  expectThrows(() => documentMod.updateEnumType(state, '选项类型', metaBad), /选项「甲新」仍被 2 处使用，不能删除/);
  assert.equal(JSON.stringify(state.doc), before);
});

check('10b 设置保存改名嵌套内联选项：数组元素 / 字典键 / 字典值 / valueByKey 覆盖 / 多语言各自迁移，互不串值', () => {
  let state = blankState();
  state = createType(state, '嵌套选项', [
    {
      name: '数组',
      type: 'array',
      element: inlineMulti(['甲', '乙', '丙']),
      default: [['甲', '乙']],
    },
    {
      name: '字典',
      type: 'dict',
      key: inlineKey(['甲', '乙']),
      value: inlineMulti(['甲', '乙', '丙']),
      valueByKey: { 甲: inlineMulti(['甲', '乙']) },
      default: { 甲: ['甲', '乙'], 乙: ['丙'] },
    },
    { name: '本地', ...inlineMulti(['甲', '乙', '丙']), default: ['甲'], localized: true },
  ]);
  state = addEl(state, '嵌套选项', '样本');
  state = setVal(state, '嵌套选项', '样本', '数组', [['甲', '丙'], ['乙', '甲']]);
  state = setVal(state, '嵌套选项', '样本', '字典', { 甲: ['甲', '乙'], 乙: ['甲', '丙'] });
  state = setVal(state, '嵌套选项', '样本', '本地', { 'zh-CN': ['甲', '乙'], 'en-US': ['甲', '丙'] });

  const meta = metaFromState(state, '嵌套选项');
  meta.fields = meta.fields.map((field) => {
    if (field.name === '数组') {
      return { ...field, element: { ...field.element, options: ['甲一', '乙', '丙'] }, default: [['甲一', '乙']] };
    }
    if (field.name === '字典') {
      return {
        ...field,
        key: { ...field.key, options: ['键甲', '乙'] },
        value: { ...field.value, options: ['值甲', '乙', '丙'] },
        valueByKey: { 键甲: inlineMulti(['甲', '乙']) },
        default: { 键甲: ['甲', '乙'], 乙: ['丙'] },
      };
    }
    if (field.name === '本地') {
      return { ...field, options: ['甲二', '乙', '丙'], default: ['甲二'] };
    }
    return field;
  });
  meta.optionRenames = [
    { field: '数组', path: ['element'], from: '甲', to: '甲一' },
    { field: '字典', path: ['key'], from: '甲', to: '键甲' },
    { field: '字典', path: ['value'], from: '甲', to: '值甲' },
    { field: '本地', path: [], from: '甲', to: '甲二' },
  ];
  state = documentMod.updateEnumType(state, '嵌套选项', meta).state;

  const arrayField = fieldOf(state, '嵌套选项', '数组');
  assert.deepEqual(arrayField.element.options, ['甲一', '乙', '丙']);
  assert.deepEqual(arrayField.default, [['甲一', '乙']]);
  assert.deepEqual(valOf(state, '嵌套选项', '样本', '数组'), [['甲一', '丙'], ['乙', '甲一']]);

  const dictField = fieldOf(state, '嵌套选项', '字典');
  assert.deepEqual(dictField.key.options, ['键甲', '乙']);
  assert.deepEqual(dictField.value.options, ['值甲', '乙', '丙']);
  assert.deepEqual(Object.keys(dictField.valueByKey), ['键甲'], 'valueByKey 覆盖键随字典键改名迁移');
  assert.deepEqual(dictField.valueByKey['键甲'].options, ['甲', '乙'], '覆盖值选项未被基础值改名波及');
  assert.deepEqual(dictField.default, { 键甲: ['甲', '乙'], 乙: ['丙'] });
  assert.deepEqual(valOf(state, '嵌套选项', '样本', '字典'), {
    键甲: ['甲', '乙'], // 覆盖值 spec 的选项仍是 ['甲','乙']，不随基础值的「甲→值甲」改名
    乙: ['值甲', '丙'], // 基础值 spec 的选项改名已迁移
  });

  const localField = fieldOf(state, '嵌套选项', '本地');
  assert.deepEqual(localField.options, ['甲二', '乙', '丙']);
  assert.deepEqual(localField.default, ['甲二']);
  assert.equal(schema.formatFieldValue(localField, valOf(state, '嵌套选项', '样本', '本地'), state.doc, 'zh-CN'), '甲二、乙');
  assert.equal(schema.formatFieldValue(localField, valOf(state, '嵌套选项', '样本', '本地'), state.doc, 'en-US'), '甲二、丙');

  // 再单独改名 valueByKey 覆盖值选项：只影响该覆盖键的值/默认值。
  const meta2 = metaFromState(state, '嵌套选项');
  meta2.fields = meta2.fields.map((field) => {
    if (field.name !== '字典') return field;
    return {
      ...field,
      valueByKey: { 键甲: inlineMulti(['覆盖甲', '乙']) },
      default: { 键甲: ['覆盖甲', '乙'], 乙: ['丙'] },
    };
  });
  meta2.optionRenames = [{ field: '字典', path: ['valueByKey', '键甲'], from: '甲', to: '覆盖甲' }];
  state = documentMod.updateEnumType(state, '嵌套选项', meta2).state;
  const dict2 = fieldOf(state, '嵌套选项', '字典');
  assert.deepEqual(dict2.valueByKey['键甲'].options, ['覆盖甲', '乙']);
  assert.deepEqual(dict2.default, { 键甲: ['覆盖甲', '乙'], 乙: ['丙'] });
  assert.deepEqual(valOf(state, '嵌套选项', '样本', '字典'), {
    键甲: ['覆盖甲', '乙'],
    乙: ['值甲', '丙'], // 基础值不受覆盖值改名影响
  });
});

check('10c 设置保存单选→多选：已有单值/空值/多语言值转为数组；数组与字典值逐层转换', () => {
  let state = blankState();
  state = createType(state, '标签', []);
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(state, '转换', [
    { name: '内单', ...inlineSingle(['红', '绿']), default: '红' },
    { name: '引单', ...refSingle('标签', { autoExtend: false }), default: '甲' },
    { name: '数组', type: 'array', element: inlineSingle(['A', 'B', 'C']), default: ['A'] },
    {
      name: '字典',
      type: 'dict',
      key: { kind: 'string' },
      value: inlineSingle(['x', 'y']),
      valueByKey: {},
      default: { k: 'x' },
    },
    { name: '本地', ...inlineSingle(['红', '绿']), default: '红', localized: true },
  ]);
  state = addEl(state, '转换', '样本');
  state = setVal(state, '转换', '样本', '内单', '绿');
  state = setVal(state, '转换', '样本', '引单', '乙');
  state = setVal(state, '转换', '样本', '数组', ['A', 'B']);
  state = setVal(state, '转换', '样本', '字典', { k: 'y' });
  state = setVal(state, '转换', '样本', '本地', { 'zh-CN': '绿', 'en-US': '红' });

  const meta = metaFromState(state, '转换');
  meta.fields = meta.fields.map((field) => {
    if (field.name === '内单') return { ...field, multiple: true, default: ['红'] };
    if (field.name === '引单') return { ...field, multiple: true, default: ['甲'] };
    if (field.name === '数组') {
      return { ...field, element: { ...field.element, multiple: true, default: [] }, default: [['A']] };
    }
    if (field.name === '字典') {
      return { ...field, value: { ...field.value, multiple: true, default: [] }, default: { k: ['x'] } };
    }
    if (field.name === '本地') return { ...field, multiple: true, default: ['红'] };
    return field;
  });
  state = documentMod.updateEnumType(state, '转换', meta).state;

  assert.equal(fieldOf(state, '转换', '内单').multiple, true);
  assert.deepEqual(valOf(state, '转换', '样本', '内单'), ['绿']);
  assert.equal(fieldOf(state, '转换', '引单').multiple, true);
  assert.deepEqual(fieldOf(state, '转换', '引单').options, []);
  assert.deepEqual(valOf(state, '转换', '样本', '引单'), ['乙']);
  assert.deepEqual(fieldOf(state, '转换', '数组').element.multiple, true);
  assert.deepEqual(fieldOf(state, '转换', '数组').default, [['A']]);
  assert.deepEqual(valOf(state, '转换', '样本', '数组'), [['A'], ['B']]);
  assert.deepEqual(fieldOf(state, '转换', '字典').value.multiple, true);
  assert.deepEqual(fieldOf(state, '转换', '字典').default, { k: ['x'] });
  assert.deepEqual(valOf(state, '转换', '样本', '字典'), { k: ['y'] });
  assert.equal(fieldOf(state, '转换', '本地').multiple, true);
  assert.equal(schema.formatFieldValue(fieldOf(state, '转换', '本地'), valOf(state, '转换', '样本', '本地'), state.doc, 'zh-CN'), '绿');
  assert.equal(schema.formatFieldValue(fieldOf(state, '转换', '本地'), valOf(state, '转换', '样本', '本地'), state.doc, 'en-US'), '红');
});

check('10d 设置保存多选→单选：已有 >1 个有效选中值必须拒绝且不改文档；≤1 个时迁移为字符串/空串', () => {
  let state = blankState();
  state = createType(state, '标签', []);
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(state, '降级', [
    { name: '引用多值', ...refMulti('标签', { autoExtend: false }), default: [] },
    { name: '引用单值', ...refMulti('标签', { autoExtend: false }), default: [] },
    { name: '引用空值', ...refMulti('标签', { autoExtend: false }), default: [] },
    { name: '内联多值', ...inlineMulti(['红', '绿', '蓝']), default: [] },
    { name: '内联单值', ...inlineMulti(['红', '绿', '蓝']), default: [] },
  ]);
  state = addEl(state, '降级', '样本');
  state = setVal(state, '降级', '样本', '引用多值', ['甲', '乙']);
  state = setVal(state, '降级', '样本', '引用单值', ['丙']);
  state = setVal(state, '降级', '样本', '引用空值', []);
  state = setVal(state, '降级', '样本', '内联多值', ['红', '绿']);
  state = setVal(state, '降级', '样本', '内联单值', ['蓝']);

  const makeMeta = (patchField, patch) => {
    const meta = metaFromState(state, '降级');
    meta.fields = meta.fields.map((field) => (field.name === patchField ? { ...field, ...patch } : field));
    return meta;
  };
  // 引用多选已有 2 个有效值：拒绝。
  const before = JSON.stringify(state.doc);
  expectThrows(
    () => documentMod.updateEnumType(state, '降级', makeMeta('引用多值', { multiple: false, default: '' })),
    /字段「引用多值」已存在多选值，不能改为单选，请先减少这些值/,
  );
  // 内联多选已有 2 个有效值：同样拒绝。
  expectThrows(
    () => documentMod.updateEnumType(state, '降级', makeMeta('内联多值', { multiple: false, default: '红' })),
    /字段「内联多值」已存在多选值，不能改为单选，请先减少这些值/,
  );
  assert.equal(JSON.stringify(state.doc), before, '被拒后文档不得有任何变化');

  // 已有 0/1 个有效值：允许降级。
  state = documentMod.updateEnumType(state, '降级', makeMeta('引用单值', { multiple: false, default: '' })).state;
  assert.equal(fieldOf(state, '降级', '引用单值').multiple, false);
  assert.equal(valOf(state, '降级', '样本', '引用单值'), '丙');
  state = documentMod.updateEnumType(state, '降级', makeMeta('引用空值', { multiple: false, default: '甲' })).state;
  assert.equal(valOf(state, '降级', '样本', '引用空值'), '', '空多选降级为空字符串而不是默认值');
  state = documentMod.updateEnumType(state, '降级', makeMeta('内联单值', { multiple: false, default: '红' })).state;
  assert.equal(fieldOf(state, '降级', '内联单值').multiple, false);
  assert.equal(valOf(state, '降级', '样本', '内联单值'), '蓝');
  // 多值字段仍保持多选，未被连带降级。
  assert.equal(fieldOf(state, '降级', '引用多值').multiple, true);
  assert.deepEqual(valOf(state, '降级', '样本', '引用多值'), ['甲', '乙']);
});

check('10e 设置保存引用↔内联互转：已有名称在新来源仍有效则保留，否则拒绝防丢值；引用来源 options 规范化为空、内联 enumType 固定为空', () => {
  let state = blankState();
  state = createType(state, '标签', []);
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(state, '来源转换', [
    { name: '可互转', ...refSingle('标签', { autoExtend: false }), default: '甲' },
    { name: '内联含绿', ...inlineSingle(['红', '绿']), default: '红' },
    { name: '引用含丙', ...refSingle('标签', { autoExtend: false }), default: '甲' },
  ]);
  state = addEl(state, '来源转换', '样本');
  state = setVal(state, '来源转换', '样本', '可互转', '乙');
  state = setVal(state, '来源转换', '样本', '内联含绿', '绿');
  state = setVal(state, '来源转换', '样本', '引用含丙', '丙');

  // 引用→内联：目标「乙」在新选项中且默认有效 → 成功；options 生效，引用分支清空。
  let meta = metaFromState(state, '来源转换');
  meta.fields = meta.fields.map((field) => {
    if (field.name !== '可互转') return field;
    return { ...field, source: 'inline', enumType: '', options: ['甲', '乙', '丙'], default: '甲' };
  });
  state = documentMod.updateEnumType(state, '来源转换', meta).state;
  let field = fieldOf(state, '来源转换', '可互转');
  assert.equal(field.source, 'inline');
  assert.equal(field.enumType, '');
  assert.deepEqual(field.options, ['甲', '乙', '丙']);
  assert.equal(valOf(state, '来源转换', '样本', '可互转'), '乙', '有效名称在互转后保留');

  // 内联→引用：引用的 options 规范化 []；现有值「乙」在目标中存在 → 保留。
  meta = metaFromState(state, '来源转换');
  meta.fields = meta.fields.map((field) => {
    if (field.name !== '可互转') return field;
    return { ...field, source: 'reference', enumType: '标签', options: ['垃圾选项'], default: '甲' };
  });
  state = documentMod.updateEnumType(state, '来源转换', meta).state;
  field = fieldOf(state, '来源转换', '可互转');
  assert.equal(field.source, 'reference');
  assert.equal(field.enumType, '标签');
  assert.deepEqual(field.options, [], '引用来源的 options 保存时规范化为空');
  assert.equal(field.multiple, false);
  assert.equal(valOf(state, '来源转换', '样本', '可互转'), '乙');

  // 内联值「绿」→ 引用目标「标签」不存在绿 → 拒绝并说明，不改文档。
  const before = JSON.stringify(state.doc);
  meta = metaFromState(state, '来源转换');
  meta.fields = meta.fields.map((entry) => {
    if (entry.name !== '内联含绿') return entry;
    return { ...entry, source: 'reference', enumType: '标签', options: [], default: '甲' };
  });
  expectThrows(
    () => documentMod.updateEnumType(state, '来源转换', meta),
    /已有引用元素名称「绿」不在字段「内联含绿」的新目标选择类型中，不能修改目标选择类型/,
  );
  assert.equal(JSON.stringify(state.doc), before);

  // 引用值「丙」→ 内联选项只有 ['甲','乙'] → 拒绝并说明。
  meta = metaFromState(state, '来源转换');
  meta.fields = meta.fields.map((entry) => {
    if (entry.name !== '引用含丙') return entry;
    return { ...entry, source: 'inline', enumType: '', options: ['甲', '乙'], default: '甲' };
  });
  expectThrows(
    () => documentMod.updateEnumType(state, '来源转换', meta),
    /已有值「丙」不在字段「引用含丙」的新选项中，不能修改/,
  );
  assert.equal(JSON.stringify(state.doc), before);
});

/* ═══════════════════════════════════════════════════════════════
 * 11. 序列化 / 反序列化 / 脏工程修复
 * ═══════════════════════════════════════════════════════════════ */

check('11a 序列化：EnumSpec source/multiple/options/default 字段齐全且有序；字典键带 source/options 无 multiple；inline enumType 为空、reference options 为空', () => {
  const state = populateBase(makeBaseState());
  const view = serializeMod.buildInitialView(state.layout);
  const json = serializeMod.serializeProject(state, view, true);
  const payload = JSON.parse(json);
  assert.equal(payload.editor.format, 'recipe-loom');
  assert.equal(payload.editor.version, 3, '选择字段扩展改变了序列化契约，工程版本升到 3');
  assert.equal(serializeMod.PROJECT_VERSION, 3);
  const fields = payload.editor.schema['载体'].fields;
  const byName = (name) => fields.find((field) => field.name === name);

  const refMultiSpec = byName('引多');
  assert.deepEqual(Object.keys(refMultiSpec), ['name', 'type', 'source', 'enumType', 'multiple', 'options', 'autoExtend', 'allowCycle', 'direction', 'default']);
  assert.deepEqual(refMultiSpec, {
    name: '引多',
    type: 'enum',
    source: 'reference',
    enumType: '标签',
    multiple: true,
    options: [],
    autoExtend: true,
    allowCycle: true,
    direction: 'out',
    default: ['甲', '乙'],
  });
  assert.deepEqual(byName('内单'), {
    name: '内单',
    type: 'enum',
    source: 'inline',
    enumType: '',
    multiple: false,
    options: ['红', '绿', '蓝'],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    default: '红',
  });
  assert.deepEqual(byName('内多'), {
    name: '内多',
    type: 'enum',
    source: 'inline',
    enumType: '',
    multiple: true,
    options: ['金', '木', '水', '火'],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    default: ['金', '水'],
  });
  const dict = byName('引用字典');
  assert.deepEqual(Object.keys(dict.key), ['kind', 'source', 'enumType', 'options', 'autoExtend', 'allowCycle', 'direction']);
  assert.equal('multiple' in dict.key, false, '字典键固定单选，不序列化 multiple');
  assert.deepEqual(dict.key, {
    kind: 'enum',
    source: 'reference',
    enumType: '标签',
    options: [],
    autoExtend: false,
    allowCycle: true,
    direction: 'in',
  });
  assert.equal(dict.value.source, 'reference');
  assert.equal(dict.value.multiple, true);
  assert.deepEqual(dict.value.options, []);
  assert.deepEqual(Object.keys(dict.valueByKey['甲']), ['type', 'source', 'enumType', 'multiple', 'options', 'autoExtend', 'allowCycle', 'direction', 'default']);
  assert.deepEqual(dict.valueByKey['甲'], {
    type: 'enum',
    source: 'inline',
    enumType: '',
    multiple: true,
    options: ['乙', '丙', '甲'],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
    default: [],
  });
  const inlineDict = byName('内联字典');
  assert.deepEqual(inlineDict.key, {
    kind: 'enum',
    source: 'inline',
    enumType: '',
    options: ['甲', '乙'],
    autoExtend: false,
    allowCycle: true,
    direction: 'out',
  });
  assert.deepEqual(inlineDict.valueByKey, {});
  // 业务值：多选保存为名数组。
  assert.deepEqual(payload.types['载体']['样本']['引多'], ['甲', '乙']);
  assert.deepEqual(payload.types['载体']['样本']['内多'], ['金', '水']);
  assert.deepEqual(payload.types['载体']['样本']['引用数组'], [['乙', '丙'], ['甲'], []]);
  assert.deepEqual(payload.types['载体']['样本']['引用字典'], { 乙: ['甲', '丙'], 甲: ['乙', '丙'], 丙: ['乙'] });
});

check('11b 序列化→解析→再序列化字节级往返；往返后配置/值/数组/字典/多语言一致且不共享可变默认数组', () => {
  let state = populateBase(makeBaseState());
  state = addEl(state, '载体', '第二样本');
  const view = serializeMod.buildInitialView(state.layout);
  const json = serializeMod.serializeProject(state, view, true);
  const parsed = serializeMod.parseProjectText(json);
  assert.equal(serializeMod.serializeProject(parsed.snapshot, parsed.view, true), json);
  assert.deepEqual(serializeMod.exportProject(parsed.snapshot, parsed.view), JSON.parse(json));
  const parsedType = schema.getType(parsed.snapshot.doc, '载体');
  const fieldSpec = (name) => parsedType.fields.find((field) => field.name === name);
  assert.equal(fieldSpec('内单').source, 'inline');
  assert.deepEqual(fieldSpec('内单').options, ['红', '绿', '蓝']);
  assert.equal(fieldSpec('引多').multiple, true);
  assert.deepEqual(fieldSpec('引多').options, []);
  assert.equal(fieldSpec('引用字典').key.source, 'reference');
  assert.equal(fieldSpec('引用字典').key.direction, 'in');
  assert.equal(fieldSpec('内联字典').key.source, 'inline');
  assert.equal('multiple' in fieldSpec('内联字典').key, false);
  // 值的往返。
  assert.deepEqual(valOf(parsed.snapshot, '载体', '样本', '内多'), ['金', '水']);
  assert.deepEqual(valOf(parsed.snapshot, '载体', '样本', '引用数组'), [['乙', '丙'], ['甲'], []]);
  assert.deepEqual(valOf(parsed.snapshot, '载体', '样本', '内联字典'), { 甲: ['值A', '值C'], 乙: ['值B'] });
  assert.deepEqual(valOf(parsed.snapshot, '载体', '第二样本', '内多'), ['金', '水']);
  // 解析后的默认数组不共享。
  assert.notEqual(fieldSpec('引多').default, valOf(parsed.snapshot, '载体', '样本', '引多'));
  assert.notEqual(valOf(parsed.snapshot, '载体', '样本', '引多'), valOf(parsed.snapshot, '载体', '第二样本', '引多'));
  // 多语言 + 自定义 primary 工程往返。
  let multi = makeLocalizedState();
  multi = setVal(multi, '多语言载体', '样本', '引单', { 'zh-CN': '乙', 'en-US': '甲' });
  multi = setVal(multi, '多语言载体', '样本', '引多', { 'zh-CN': ['甲', '乙'], 'en-US': ['丙'] });
  multi = setVal(multi, '多语言载体', '样本', '内多', { 'zh-CN': ['火', '金'], 'en-US': ['木'] });
  multi = setVal(multi, '多语言载体', '样本', '内联字典', { 'zh-CN': { 键一: ['值A', '值C'] }, 'en-US': { 键二: ['值B'] } });
  multi = createType(multi, '资源', [], { primary: true, card: true });
  multi = addEl(multi, '资源', '条目');
  multi = resourceMod.addResourceCategory(multi, '资源', '矿物').state;
  multi = setVal(multi, '资源', '条目', '类型', '矿物');
  const multiJson = serializeMod.serializeProject(multi, serializeMod.buildInitialView(multi.layout), true);
  const multiParsed = serializeMod.parseProjectText(multiJson);
  assert.equal(serializeMod.serializeProject(multiParsed.snapshot, multiParsed.view, true), multiJson);
  assert.deepEqual(valOf(multiParsed.snapshot, '多语言载体', '样本', '引多'), { 'zh-CN': ['甲', '乙'], 'en-US': ['丙'] });
  assert.deepEqual(valOf(multiParsed.snapshot, '多语言载体', '样本', '内多'), { 'zh-CN': ['火', '金'], 'en-US': ['木'] });
  assert.deepEqual(valOf(multiParsed.snapshot, '多语言载体', '样本', '内联字典'), { 'zh-CN': { 键一: ['值A', '值C'] }, 'en-US': { 键二: ['值B'] } });
  const parsedCategory = schema.getType(multiParsed.snapshot.doc, '资源').fields.find((field) => field.name === '类型');
  assert.equal(parsedCategory.source, 'inline');
  assert.equal(parsedCategory.multiple, false);
  assert.deepEqual(parsedCategory.options, ['矿物']);
  assert.equal(valOf(multiParsed.snapshot, '资源', '条目', '类型'), '矿物');
});

check('11c 脏工程修复（reconcile/parse）：缺失或非法 source/multiple/options 按规则补齐；inline 强制 enumType 空；引用 options 清空；内置分类字段强制回内联单选', () => {
  let state = populateBase(makeBaseState());
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const fields = payload.editor.schema['载体'].fields;
  const field = (name) => fields.find((entry) => entry.name === name);
  // 引用：缺 source -> reference；填了 options -> []。
  delete field('引多').source;
  field('引单').options = ['垃圾'];
  // 内联：缺 multiple -> false；options 清洗 trim/去重/空/控制/超长；enumType 强制空。
  delete field('内单').multiple;
  field('内单').enumType = '标签';
  field('内多').options = [' 金 ', '金', '', '木\u0007', '超'.repeat(61), '水'];
  // 内联字典键：缺 source/multiple 等，options 清洗；字典 key 缺 source -> reference? 保留 inline 清洗。
  const dict = field('内联字典');
  dict.key.options = [' 甲 ', '甲', '', '丙\u0007', '乙'];
  dict.key.enumType = '标签';
  // 内置分类字段被篡改为引用多选 -> 修复时强制回内联单选。
  const itemKind = payload.editor.schema['物品'].fields.find((entry) => entry.name === '类型');
  itemKind.source = 'reference';
  itemKind.enumType = '物品';
  itemKind.multiple = true;
  itemKind.options = ['脏'];
  itemKind.default = ['脏'];
  const parsed = serializeMod.parseProject(JSON.parse(JSON.stringify(payload)));
  const parsedFields = schema.getType(parsed.snapshot.doc, '载体').fields;
  const pf = (name) => parsedFields.find((entry) => entry.name === name);
  assert.equal(pf('引多').source, 'reference');
  assert.deepEqual(pf('引多').options, []);
  assert.equal(pf('引多').multiple, true, '缺失 source 不应连带清掉 multiple');
  assert.deepEqual(pf('引多').default, ['甲', '乙']);
  assert.equal(pf('引单').source, 'reference');
  assert.deepEqual(pf('引单').options, []);
  assert.equal(pf('引单').default, '甲');
  assert.equal(pf('内单').source, 'inline');
  assert.equal(pf('内单').enumType, '');
  assert.equal(pf('内单').multiple, false);
  assert.equal(pf('内单').autoExtend, false);
  assert.equal(pf('内单').allowCycle, true);
  assert.equal(pf('内单').direction, 'out');
  assert.deepEqual(pf('内单').default, '红');
  assert.equal(valOf(parsed.snapshot, '载体', '样本', '内单'), '红');
  assert.deepEqual(pf('内多').options, ['金', '水'], '带控制字符的脏选项整项丢弃（不猜测截断修复）');
  assert.deepEqual(pf('内多').default, ['金', '水']);
  assert.equal(valOf(parsed.snapshot, '载体', '样本', '内多')[0], '金');
  const pd = pf('内联字典');
  assert.equal(pd.key.source, 'inline');
  assert.equal(pd.key.enumType, '');
  assert.deepEqual(pd.key.options, ['甲', '乙']);
  // 原值里键 '甲'/'乙' 保留；默认字典值按清洗后选项规范化。
  assert.deepEqual(Object.keys(valOf(parsed.snapshot, '载体', '样本', '内联字典')).sort(), ['乙', '甲'].sort());
  // 预置类型不再有「内置字段」特权：脏字段按通用规则保留 / 修复，不强制改回内联单选。
  const repairedItem = schema.getType(parsed.snapshot.doc, '物品');
  assert.deepEqual(repairedItem.fields.map((entry) => entry.name), ['类型']);
  const repairedKind = repairedItem.fields[0];
  assert.equal(repairedKind.source, 'reference');
  assert.equal(repairedKind.multiple, true);
  assert.equal(repairedKind.enumType, '物品');
  assert.equal(schema.hasPrimaryCategoryField(repairedItem), false, '「类型」不再是非空单选自定义选项字段时自动退出资源库大类');
  assert.equal(repairedItem.primary, false);
  assert.deepEqual(parsed.snapshot.doc.types.map((type) => type.name), ['物品', '配方', '建筑', '标签', '载体']);
});

check('11d 工程版本 3：parseProject/parseProjectText 拒绝旧 version 2（不静默清洗旧工程）；缺少 editor 同样拒绝', () => {
  const state = makeBaseState();
  const payload = serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout));
  assert.equal(serializeMod.PROJECT_VERSION, 3);
  assert.equal(payload.editor.version, 3);
  // 当前版本可解析。
  assert.doesNotThrow(() => serializeMod.parseProject(JSON.parse(JSON.stringify(payload))));
  const v2 = JSON.parse(JSON.stringify(payload));
  v2.editor.version = 2;
  expectThrows(() => serializeMod.parseProject(v2), /版本为 2，需要 3/);
  expectThrows(() => serializeMod.parseProjectText(JSON.stringify(v2)), /版本为 2，需要 3/);
  const noEditor = JSON.parse(JSON.stringify(payload));
  delete noEditor.editor;
  expectThrows(() => serializeMod.parseProject(noEditor), /缺少 editor/);
});

/* ═══════════════════════════════════════════════════════════════
 * 11e. 本地存档 v3 隔离：不读/不迁移/不删旧 v2；清除只清 v3
 * ═══════════════════════════════════════════════════════════════ */

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key) {
      return map.has(String(key)) ? map.get(String(key)) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

check('11e 本地存档：key 为 recipe-loom:project:v3；只读写 v3、不读/不迁移/不删旧 v2；保存记录含 version3 工程与路径；清除只删 v3', () => {
  assert.equal(storageMod.STORAGE_KEY, 'recipe-loom:project:v3');
  const oldV2Record = '{"sentinel":"旧 v2 存档必须原样保留","file":{"name":"旧工程"}}';
  const oldV1Record = '{"sentinel":"旧 v1 存档"}';
  const memory = makeMemoryStorage({
    'recipe-loom:project:v1': oldV1Record,
    'recipe-loom:project:v2': oldV2Record,
    'unrelated-key': 'keep-me',
  });
  const previousStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true, writable: true });
  try {
    // 启动读取：只有旧 v2/v1 时视为无存档，不解析、不删除旧数据。
    assert.equal(storageMod.loadStoredProject(), null);
    assert.deepEqual(memory.dump(), {
      'recipe-loom:project:v1': oldV1Record,
      'recipe-loom:project:v2': oldV2Record,
      'unrelated-key': 'keep-me',
    });

    const state = populateBase(makeBaseState());
    const view = serializeMod.buildInitialView(state.layout);
    const saveResult = storageMod.saveStoredProject(state, view, 'C:\\Users\\demo\\工程\\测试.json');
    assert.deepEqual(saveResult.ok, true);
    const afterSave = memory.dump();
    assert.equal(afterSave['recipe-loom:project:v1'], oldV1Record, '保存不得改动 v1 旧存档');
    assert.equal(afterSave['recipe-loom:project:v2'], oldV2Record, '保存不得覆盖或删除 v2 旧存档');
    assert.equal(afterSave['unrelated-key'], 'keep-me');
    assert.ok(typeof afterSave['recipe-loom:project:v3'] === 'string', '应只写入 v3 key');
    const record = JSON.parse(afterSave['recipe-loom:project:v3']);
    assert.equal(typeof record.savedAt, 'number');
    assert.ok(record.savedAt > 0);
    assert.equal(record.projectPath, 'C:/Users/demo/工程/测试.json');
    assert.equal(record.file.editor.version, 3);
    assert.equal(record.file.editor.format, 'recipe-loom');
    const savedField = record.file.editor.schema['载体'].fields.find((field) => field.name === '内多');
    assert.equal(savedField.source, 'inline');
    assert.equal(savedField.multiple, true);
    assert.deepEqual(savedField.options, ['金', '木', '水', '火']);
    assert.deepEqual(record.file.types['载体']['样本']['内多'], ['金', '水']);

    // 加载 v3：恢复文档、视图、路径与时间。
    const loaded = storageMod.loadStoredProject();
    assert.ok(loaded);
    assert.equal(loaded.savedAt, record.savedAt);
    assert.equal(loaded.projectPath, 'C:/Users/demo/工程/测试.json');
    assert.equal(loaded.snapshot.doc.name, state.doc.name);
    assert.deepEqual(valOf(loaded.snapshot, '载体', '样本', '内多'), ['金', '水']);
    assert.deepEqual(valOf(loaded.snapshot, '载体', '样本', '引用数组'), [['乙', '丙'], ['甲'], []]);

    // 损坏的 v3 存档：忽略并返回 null，不影响旧 key。
    memory.setItem('recipe-loom:project:v3', '{not json');
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      assert.equal(storageMod.loadStoredProject(), null);
    } finally {
      console.warn = warn;
    }
    // 恢复有效 v3，然后清除：只删 v3，旧 v1/v2 与无关 key 原样保留。
    memory.setItem('recipe-loom:project:v3', afterSave['recipe-loom:project:v3']);
    storageMod.clearStoredProject();
    assert.deepEqual(memory.dump(), {
      'recipe-loom:project:v1': oldV1Record,
      'recipe-loom:project:v2': oldV2Record,
      'unrelated-key': 'keep-me',
    });
    // 清除后再次清除是安全的 no-op。
    storageMod.clearStoredProject();
    assert.equal(memory.getItem('recipe-loom:project:v3'), null);
  } finally {
    if (previousStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true, writable: true });
    }
  }
});

check('11f 本地存档：存储不可用或写入失败时明确返回失败结果', () => {
  const state = populateBase(makeBaseState());
  const view = serializeMod.buildInitialView(state.layout);
  const previousStorage = globalThis.localStorage;
  try {
    delete globalThis.localStorage;
    assert.deepEqual(storageMod.saveStoredProject(state, view, null), { ok: false, reason: 'unavailable' });

    const failingStorage = {
      getItem() { return null; },
      setItem() { throw new Error('quota exceeded'); },
      removeItem() {},
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: failingStorage,
      configurable: true,
      writable: true,
    });
    const result = storageMod.saveStoredProject(state, view, null);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'write-failed');
  } finally {
    if (previousStorage === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true, writable: true });
  }
});

check('11g 注入的 ProjectStore 与全局 localStorage 独立，支持内存读写及清除', () => {
  const state = populateBase(makeBaseState());
  const view = serializeMod.buildInitialView(state.layout);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const memory = makeMemoryStorage({ unrelated: 'keep' });
  const store = storageMod.createProjectStore(memory);
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('Injected store must not access global localStorage'); },
    });
    assert.equal(store.load(), null);
    const result = store.save(state, view, 'C:/injected.json');
    assert.equal(result.ok, true);
    const loaded = store.load();
    assert.equal(loaded.savedAt, result.savedAt);
    assert.equal(loaded.projectPath, 'C:/injected.json');
    assert.deepEqual(loaded.snapshot, state);
    assert.equal(storageMod.createProjectStore(makeMemoryStorage()).load(), null);
    assert.deepEqual(storageMod.createProjectStore(null).save(state, view, null), {
      ok: false, reason: 'unavailable',
    });
    store.clear();
    assert.equal(store.load(), null);
    assert.equal(memory.getItem('unrelated'), 'keep');
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

/* ═══════════════════════════════════════════════════════════════
 * 12. 示例工程（sample.ts）
 * ═══════════════════════════════════════════════════════════════ */

check('12a 示例工程：无独立分类枚举；三个内置大类分类字段为内联单选并带默认选项；新增内联多选/引用多选/引用单选展示字段', () => {
  const project = sampleMod.createSampleProject();
  const doc = project.snapshot.doc;
  assert.deepEqual(doc.types.map((type) => type.name), ['物品', '配方', '建筑', '科技']);
  for (const name of ['物品类型', '配方类型', '建筑类型', '类型']) {
    assert.equal(schema.getType(doc, name), undefined, `示例不应再有独立类型「${name}」`);
  }
  const field = (typeName, fieldName) => schema.getField(schema.getType(doc, typeName), fieldName);

  for (const [typeName, fieldName, options] of [
    ['物品', '类型', ['矿物', '金属', '零件', '产品']],
    ['配方', '类型', ['采集', '冶炼', '加工', '装配']],
    ['建筑', '类型', ['采集设施', '生产设施']],
  ]) {
    const spec = field(typeName, fieldName);
    assert.equal(spec.type, 'enum');
    assert.equal(spec.source, 'inline');
    assert.equal(spec.multiple, false);
    assert.equal(spec.enumType, '');
    assert.deepEqual(spec.options, options);
    assert.equal(spec.default, '');
    assert.equal(spec.required, undefined);
  }

  assert.deepEqual(schema.getType(doc, '物品').fields.map((item) => item.name), ['类型', '特性']);
  const trait = field('物品', '特性');
  assert.equal(trait.type, 'enum');
  assert.equal(trait.source, 'inline');
  assert.equal(trait.multiple, true);
  assert.deepEqual(trait.options, ['可堆叠', '可熔炼', '可导电', '基础材料']);
  assert.deepEqual(trait.default, []);

  assert.deepEqual(schema.getType(doc, '配方').fields.map((item) => item.name), [
    '类型',
    '生产建筑',
    '每批耗时',
    '原料',
    '产物',
    '优先级',
    '所需科技',
  ]);
  const building = field('配方', '生产建筑');
  assert.equal(building.source, 'reference');
  assert.equal(building.multiple, false);
  assert.equal(building.enumType, '建筑');
  assert.deepEqual(building.options, []);
  assert.equal(building.autoExtend, true);
  assert.equal(building.default, '');
  const tech = field('配方', '所需科技');
  assert.equal(tech.source, 'reference');
  assert.equal(tech.multiple, false);
  assert.equal(tech.enumType, '科技');
  assert.deepEqual(tech.options, []);
  assert.equal(tech.autoExtend, false);
  assert.equal(tech.default, '');
  assert.equal(field('配方', '优先级').type, 'integer');
  for (const [keyField, direction] of [['原料', 'in'], ['产物', 'out']]) {
    const dict = field('配方', keyField);
    assert.equal(dict.type, 'dict');
    assert.equal(dict.key.source, 'reference');
    assert.equal(dict.key.enumType, '物品');
    assert.deepEqual(dict.key.options, []);
    assert.equal(dict.key.direction, direction);
    assert.equal('multiple' in dict.key, false);
  }

  assert.deepEqual(schema.getType(doc, '科技').fields.map((item) => item.name), ['等级', '说明', '解锁建筑']);
  const unlocks = field('科技', '解锁建筑');
  assert.equal(unlocks.type, 'enum');
  assert.equal(unlocks.source, 'reference');
  assert.equal(unlocks.multiple, true);
  assert.equal(unlocks.enumType, '建筑');
  assert.deepEqual(unlocks.options, []);
  assert.equal(unlocks.autoExtend, false);
  assert.deepEqual(unlocks.default, []);
});

check('12b 示例工程数据：27 个元素与分类/特性/多选引用值正确，旧优先级/所需科技迁到配方；资源小类计数符合预期', () => {
  const { snapshot } = sampleMod.createSampleProject();
  const doc = snapshot.doc;
  const type = (name) => typeOf({ doc }, name);
  assert.deepEqual(type('物品').elementOrder, ['铁矿石', '铜矿石', '煤炭', '铁板', '铜线', '钢锭', '齿轮', '电路板', '机械组件']);
  assert.deepEqual(type('配方').elementOrder.length, 9);
  assert.deepEqual(type('建筑').elementOrder.length, 7);
  assert.deepEqual(type('科技').elementOrder, ['基础冶炼', '精密装配']);
  const state = { doc };
  assert.equal(schema.formatFieldValue(fieldOf(state, '物品', '特性'), valOf(state, '物品', '铁矿石', '特性'), doc), '基础材料、可堆叠、可熔炼');
  assert.equal(schema.formatFieldValue(fieldOf(state, '物品', '特性'), valOf(state, '物品', '铜线', '特性'), doc), '可堆叠、可导电');
  assert.deepEqual(valOf(state, '物品', '机械组件', '特性'), ['可堆叠']);
  assert.equal(valOf(state, '物品', '铁矿石', '类型'), '矿物');
  assert.equal(valOf(state, '物品', '铜线', '类型'), '金属');
  assert.equal(valOf(state, '物品', '齿轮', '类型'), '零件');
  assert.equal(valOf(state, '物品', '机械组件', '类型'), '产品');
  // 配方。
  assert.equal(valOf(state, '配方', '铁矿开采', '类型'), '采集');
  assert.equal(valOf(state, '配方', '铁板熔炼', '类型'), '冶炼');
  assert.equal(valOf(state, '配方', '铜线拉制', '类型'), '加工');
  assert.equal(valOf(state, '配方', '机械组件装配', '类型'), '装配');
  assert.equal(valOf(state, '配方', '铁矿开采', '生产建筑'), '采矿机');
  assert.equal(valOf(state, '配方', '铁板熔炼', '生产建筑'), '熔炼炉');
  assert.equal(valOf(state, '配方', '机械组件装配', '生产建筑'), '装配中心');
  assert.deepEqual(valOf(state, '配方', '铁板熔炼', '原料'), { 铁矿石: 2 });
  assert.deepEqual(valOf(state, '配方', '机械组件装配', '产物'), { 机械组件: 1 });
  // 原分类元素上的附属字段值迁到配方：
  const priority = (name) => valOf(state, '配方', name, '优先级');
  const needed = (name) => valOf(state, '配方', name, '所需科技');
  assert.equal(priority('铁矿开采'), 0);
  assert.equal(priority('铜线拉制'), 1);
  assert.equal(priority('铁板熔炼'), 2);
  assert.equal(priority('机械组件装配'), 3);
  assert.equal(needed('铁矿开采'), '');
  assert.equal(needed('铁板熔炼'), '基础冶炼');
  assert.equal(needed('钢锭冶炼'), '基础冶炼');
  assert.equal(needed('机械组件装配'), '精密装配');
  assert.equal(needed('铜线拉制'), '');
  // 建筑。
  for (const name of ['采矿机']) assert.equal(valOf(state, '建筑', name, '类型'), '采集设施');
  for (const name of ['熔炼炉', '拉丝机', '高炉', '组装机', '蚀刻机', '装配中心']) {
    assert.equal(valOf(state, '建筑', name, '类型'), '生产设施');
  }
  // 科技多选引用。
  assert.deepEqual(valOf(state, '科技', '基础冶炼', '解锁建筑'), ['采矿机', '熔炼炉', '拉丝机', '高炉']);
  assert.deepEqual(valOf(state, '科技', '精密装配', '解锁建筑'), ['组装机', '蚀刻机', '装配中心']);

  // 资源小类计数。
  const subSummary = (bigType) =>
    resourceMod.resourceSubcategories(doc, bigType).map((entry) => [entry.key, entry.kind, entry.count]);
  assert.deepEqual(subSummary('物品'), [
    ['矿物', 'sub', 3],
    ['金属', 'sub', 3],
    ['零件', 'sub', 2],
    ['产品', 'sub', 1],
    ['__none__', 'config', 0],
  ]);
  assert.deepEqual(subSummary('配方'), [
    ['采集', 'sub', 3],
    ['冶炼', 'sub', 2],
    ['加工', 'sub', 3],
    ['装配', 'sub', 1],
    ['__none__', 'config', 0],
  ]);
  assert.deepEqual(subSummary('建筑'), [
    ['采集设施', 'sub', 1],
    ['生产设施', 'sub', 6],
    ['__none__', 'config', 0],
  ]);
  for (const bigType of ['物品', '配方', '建筑']) {
    assert.equal(resourceMod.configHasNoElements(doc, bigType), true, `示例的 ${bigType} 已全部分类，配置为空`);
  }
});

check('12c 示例工程引用图：只有 reference 字段产生箭头（含多选逐目标）；内联分类/特性不产生任何引用；多选引用计入引用保护', () => {
  const { snapshot } = sampleMod.createSampleProject();
  const doc = snapshot.doc;
  const graph = documentMod.referenceGraph(doc);
  const inlineFields = new Set(['类型', '特性', '优先级']);
  assert.equal(graph.arrows.some((arrow) => inlineFields.has(arrow.field)), false, '内联单选/多选字段不得产生引用箭头');
  const byField = new Map();
  for (const arrow of graph.arrows) {
    const list = byField.get(arrow.field) ?? [];
    list.push(arrow);
    byField.set(arrow.field, list);
  }
  assert.equal(byField.get('生产建筑')?.length, 9, '9 个配方各引用一座生产建筑');
  assert.equal(byField.get('所需科技')?.length, 3, '只有 3 个配方指定了所需科技');
  assert.equal(byField.get('解锁建筑')?.length, 7, '两项科技解锁 4+3 座建筑，逐目标展开');
  const unlockTargets = byField.get('解锁建筑').map((arrow) => `${arrow.from.name}->${arrow.to.name}`).sort();
  assert.deepEqual(unlockTargets, [
    '基础冶炼->采矿机',
    '基础冶炼->拉丝机',
    '基础冶炼->熔炼炉',
    '基础冶炼->高炉',
    '精密装配->蚀刻机',
    '精密装配->装配中心',
    '精密装配->组装机',
  ].sort());

  // 多选引用计入删除保护：仅被科技.解锁建筑 引用的建筑若没有配方引用，至少计 1 次。
  assert.ok(documentMod.countReferences(doc, '建筑', '组装机') >= 1);
  // 把配方中所有对 组装机 的引用去掉，仅保留 科技.精密装配.解锁建筑 的引用；仍必须受保护。
  // 用 setFieldValue 把配方.生产建筑 为 组装机 的配方改为其他建筑（这里只检查计数关系）。
  let trimmed = snapshot;
  let otherBuilding = '熔炼炉';
  for (const recipe of schema.getType(doc, '配方').elementOrder) {
    if (valOf({ doc }, '配方', recipe, '生产建筑') === '组装机') {
      trimmed = setVal(trimmed, '配方', recipe, '生产建筑', otherBuilding);
    }
  }
  // 解锁建筑里 组装机 仍由 精密装配 多选引用 → 计数仍为 1，不得删除。
  assert.equal(documentMod.countReferences(trimmed.doc, '建筑', '组装机'), 1);
  expectThrows(() => documentMod.deleteElement(trimmed, '建筑', '组装机'), /「组装机」仍被 1 处引用/);
  // 内联选项「矿物」不是元素，不受元素引用/删除保护影响（分类删除保护见 9e）。
  assert.equal(documentMod.countReferences(doc, '物品', '铁矿石') >= 1, true);
});

/* ═══════════════════════════════════════════════════════════════
 * 13. PNG 实际绘制文本：多选摘要（内联/引用/空值/数组/字典）
 * ═══════════════════════════════════════════════════════════════ */

await checkAsync('13a PNG 导出实际绘制文本：单选/多选按选择顺序以顿号连接，空多选「未选择」，数组与字典中的多选展开显示', async () => {
  let state = blankState();
  state = createType(state, '标签', [], { card: true });
  for (const name of ['甲', '乙', '丙']) state = addEl(state, '标签', name);
  state = createType(
    state,
    '载体',
    [
      { name: '普通文本', type: 'string', multiline: false, maxLength: 20, default: '文本值' },
      { name: '内联多选', ...inlineMulti(['甲', '乙', '丙']), default: [] },
      { name: '引用多选', ...refMulti('标签', { autoExtend: false }), default: [] },
      { name: '空多选', ...inlineMulti(['甲', '乙']), default: [] },
      { name: '内联单选', ...inlineSingle(['红', '绿', '蓝']), default: '红' },
      { name: '内联数组', type: 'array', element: inlineMulti(['A', 'B', 'C']), default: [] },
      {
        name: '内联字典',
        type: 'dict',
        key: { kind: 'string' },
        value: inlineMulti(['X', 'Y', 'Z']),
        valueByKey: {},
        default: {},
      },
    ],
    { card: true, cardFields: ['普通文本', '内联多选', '引用多选', '空多选', '内联单选', '内联数组', '内联字典'] },
  );
  state = addEl(state, '载体', '样本');
  state = setVal(state, '载体', '样本', '内联多选', ['甲', '乙']);
  state = setVal(state, '载体', '样本', '引用多选', ['乙', '甲']);
  state = setVal(state, '载体', '样本', '内联单选', '蓝');
  state = setVal(state, '载体', '样本', '空多选', []);
  state = setVal(state, '载体', '样本', '内联数组', [['C', 'A'], ['B']]);
  state = setVal(state, '载体', '样本', '内联字典', { k: ['Y', 'X'] });
  const sheetId = state.layout.sheets[0].id;
  state = documentMod.setElementVisible(state, sheetId, { type: '载体', name: '样本' }, true, { x: 40, y: 40 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '标签', name: '甲' }, true, { x: 320, y: 40 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '标签', name: '乙' }, true, { x: 320, y: 140 }).state;
  const sheet = state.layout.sheets[0];
  assert.equal(schema.formatFieldValue(fieldOf(state, '载体', '内联多选'), valOf(state, '载体', '样本', '内联多选'), state.doc), '甲、乙');

  // 最小 Canvas 2D stub：只记录 fillText，其余绘图 API 为 no-op。
  const texts = [];
  const gradient = { addColorStop() {} };
  const ctx = new Proxy(
    {
      measureText: (text) => ({ width: Array.from(String(text)).length * 10 }),
      fillText: (text) => {
        texts.push(String(text));
      },
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return typeof prop === 'string' ? () => {} : undefined;
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    },
  );
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toBlob: (callback) => callback({ size: 16, type: 'image/png' }),
  };
  const previousDocument = globalThis.document;
  const previousPath2D = globalThis.Path2D;

  function installStub() {
    texts.length = 0;
    globalThis.document = { createElement: () => canvas };
    globalThis.Path2D = class Path2D {
      constructor(path) {
        this.path = path;
      }
    };
  }
  function restoreStub() {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousPath2D === undefined) delete globalThis.Path2D;
    else globalThis.Path2D = previousPath2D;
  }

  // 直接用真实导出路径绘制工程；断言实际 fillText 文本。
  installStub();
  try {
    const blob = await pngMod.exportSheetToPng(state.doc, sheet, 'dark');
    assert.ok(blob && blob.size > 0);
  } finally {
    restoreStub();
  }
  assert.ok(texts.includes('载体'), '应绘制卡片标题');
  assert.ok(texts.includes('内联多选'), '应绘制字段名');
  assert.ok(texts.includes('甲、乙'), `内联多选摘要应为「甲、乙」，实际文本：${JSON.stringify(texts)}`);
  assert.ok(texts.includes('乙、甲'), '引用多选摘要应保持选择顺序「乙、甲」，而非按目标元素顺序重排');
  assert.ok(texts.includes('未选择'), '空多选摘要应为「未选择」');
  assert.ok(texts.includes('蓝'), '单选应原样显示选中值');
  assert.ok(texts.includes('文本值'), '普通文本字段应正常绘制');
  assert.ok(texts.includes('C、A、B'), `数组内多选应逐项以顿号展开，实际文本：${JSON.stringify(texts)}`);
  assert.ok(texts.includes('k: Y、X'), `字典内多选应展开为「k: Y、X」，实际文本：${JSON.stringify(texts)}`);
  assert.equal(texts.includes('未分类'), false, 'PNG 多选空值文案应为「未选择」而不是「未分类」');
  assert.equal(texts.some((text) => text.includes('甲 副本')), false);
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n选择字段与内联分类 · 模型回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
