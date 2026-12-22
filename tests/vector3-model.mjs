#!/usr/bin/env node
/**
 * 三维向量（vector3）字段的纯模型专项测试。
 *
 * 不启动 Electron / 浏览器，只通过 jiti 加载 src/loom 下的纯 TS 模型：
 *   types.ts / schema.ts / document.ts / serialize.ts / geometry.ts
 * 覆盖：
 *   - 类型清单与 `isVector3Value` 守卫、makeDefaultField / scalarDefaultValue 新对象；
 *   - 规范化（缺省 / 非法 / 非有限 / 数字文本 / min-max 截断 / -0 归零）与深拷贝；
 *   - formatScalarValue / formatFieldValue（标量、数组、字典、多语言）；
 *   - validateEnumTypeMeta（默认值、min/max、step、数组 / 字典 / valueByKey 嵌套）；
 *   - setFieldValue 严格校验、多语言局部更新、数组 / 字典嵌套、枚举键自动扩展；
 *   - 修复（reconcileDoc）、迁移（改类型 / 改范围 / 开关多语言）、复制、引用与重定位；
 *   - 序列化 → 解析 → 再序列化的字节级往返，以及脏工程文件的修复。
 *
 * 用法：node tests/vector3-model.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');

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

function expectThrows(fn, pattern, label = '操作') {
  let error = null;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `${label} 应当抛错，但没有抛错`);
  assert.match(String(error.message), pattern, `${label} 的错误信息不符：${error.message}`);
}

/* ── 状态操作助手 ─────────────────────────────────────────── */

const VEC_SPEC = Object.freeze({ type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 } });

function vecSpec(overrides = {}) {
  return { type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 }, ...overrides };
}

function blankState() {
  return documentMod.createBlankEditorSnapshot();
}

function createType(state, name, fields, extra = {}) {
  const meta = { name, card: true, primary: false, cardFields: [], fields, ...extra };
  return documentMod.createEnumType(state, meta).state;
}

function addEl(state, typeName, name) {
  return documentMod.addElement(state, typeName, name).state;
}

function setVal(state, typeName, elementName, fieldName, value) {
  return documentMod.setFieldValue(state, { type: typeName, name: elementName }, fieldName, value).state;
}

function typeOf(state, typeName) {
  const type = state.doc.types.find((item) => item.name === typeName);
  assert.ok(type, `类型「${typeName}」应存在`);
  return type;
}

function fieldOf(state, typeName, fieldName) {
  const field = typeOf(state, typeName).fields.find((item) => item.name === fieldName);
  assert.ok(field, `字段「${typeName}.${fieldName}」应存在`);
  return field;
}

function valOf(state, typeName, elementName, fieldName) {
  const element = typeOf(state, typeName).elements[elementName];
  assert.ok(element, `元素「${typeName}.${elementName}」应存在`);
  return element.values[fieldName];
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

function fieldMeta(meta, fieldName) {
  const field = meta.fields.find((item) => item.name === fieldName);
  assert.ok(field, `元数据里应有字段「${fieldName}」`);
  return field;
}

/* ── 1. 类型清单 / 守卫 / 默认值工厂 ─────────────────────── */

check('类型清单：vector3 紧跟 color，属于标量字段', () => {
  assert.deepEqual(schema.FIELD_TYPES, [
    'integer', 'decimal', 'string', 'boolean', 'enum', 'file', 'color', 'vector3', 'array', 'dict',
  ]);
  assert.deepEqual(schema.SCALAR_TYPES, [
    'integer', 'decimal', 'string', 'boolean', 'enum', 'file', 'color', 'vector3',
  ]);
  assert.equal(schema.isScalarField({ name: '位置', type: 'vector3', step: 1, default: { x: 0, y: 0, z: 0 } }), true);
  assert.equal(schema.isScalarField({ name: '轨迹', type: 'array', element: vecSpec(), default: [] }), false);
});

check('isVector3Value：只接受三个有限数字分量', () => {
  assert.equal(schema.isVector3Value({ x: 1, y: -2.5, z: 0 }), true);
  assert.equal(schema.isVector3Value({ x: 0, y: 0, z: 0 }), true);
  for (const bad of [
    null,
    undefined,
    5,
    '1,2,3',
    [],
    [1, 2, 3],
    {},
    { x: 1, y: 2 },
    { x: 1, y: 2, z: NaN },
    { x: 1, y: 2, z: Infinity },
    { x: 1, y: 2, z: -Infinity },
    { x: '1', y: 2, z: 3 },
    { x: 1, y: true, z: 3 },
  ]) {
    assert.equal(schema.isVector3Value(bad), false, `不应通过：${JSON.stringify(bad)}`);
  }
});

check('makeDefaultField / scalarDefaultValue 返回全新零向量与深拷贝', () => {
  const doc = blankState().doc;
  const field = schema.makeDefaultField('位置', 'vector3', doc, '物品');
  assert.equal(field.type, 'vector3');
  assert.equal(field.step, 1);
  assert.deepEqual(field.default, { x: 0, y: 0, z: 0 });
  assert.equal('min' in field, false);
  assert.equal('max' in field, false);
  const other = schema.makeDefaultField('位置', 'vector3', doc, '物品');
  assert.notEqual(field.default, other.default);

  const spec = vecSpec();
  const d1 = schema.scalarDefaultValue(spec, doc);
  const d2 = schema.scalarDefaultValue(spec, doc);
  assert.deepEqual(d1, { x: 1, y: 2, z: 3 });
  assert.notEqual(d1, d2);
  assert.notEqual(d1, spec.default);
  // 默认值也会按 min/max 截断并清理 -0。
  assert.deepEqual(
    schema.scalarDefaultValue({ type: 'vector3', min: -5, max: 5, step: 1, default: { x: 99, y: -0, z: -99 } }, doc),
    { x: 5, y: 0, z: -5 },
  );
  assert.ok(Object.is(schema.scalarDefaultValue({ type: 'vector3', step: 1, default: { x: -0, y: 0, z: 0 } }, doc).x, 0));
});

check('copyScalarSpec / copyFieldDef 深拷贝向量默认值（含数组、字典嵌套）', () => {
  const spec = vecSpec();
  const specCopy = schema.copyScalarSpec(spec);
  assert.deepEqual(specCopy, spec);
  assert.notEqual(specCopy, spec);
  assert.notEqual(specCopy.default, spec.default);
  specCopy.min = 0;
  specCopy.default.x = 42;
  assert.equal(spec.min, -5);
  assert.equal(spec.default.x, 1);

  const arrayField = {
    name: '轨迹',
    type: 'array',
    element: vecSpec(),
    default: [{ x: 1, y: 2, z: 3 }],
  };
  const arrayCopy = schema.copyFieldDef(arrayField);
  assert.notEqual(arrayCopy, arrayField);
  assert.notEqual(arrayCopy.element, arrayField.element);
  assert.notEqual(arrayCopy.element.default, arrayField.element.default);
  assert.notEqual(arrayCopy.default, arrayField.default);
  assert.notEqual(arrayCopy.default[0], arrayField.default[0]);
  arrayCopy.default[0].x = 99;
  arrayCopy.element.default.y = 77;
  assert.deepEqual(arrayField.default, [{ x: 1, y: 2, z: 3 }]);
  assert.equal(arrayField.element.default.y, 2);

  const dictField = {
    name: '映射',
    type: 'dict',
    key: { kind: 'string' },
    value: vecSpec(),
    valueByKey: {},
    default: { a: { x: 1, y: 2, z: 3 } },
    localized: true,
  };
  const dictCopy = schema.copyFieldDef(dictField);
  assert.notEqual(dictCopy.default, dictField.default);
  assert.notEqual(dictCopy.default.a, dictField.default.a);
  assert.notEqual(dictCopy.value.default, dictField.value.default);
  dictCopy.default.a.z = 99;
  dictCopy.value.default.x = 77;
  assert.equal(dictField.default.a.z, 3);
  assert.equal(dictField.value.default.x, 1);
  assert.equal(dictCopy.localized, true);
});

/* ── 2. 规范化 ───────────────────────────────────────────── */

check('normalizeScalarValue：合法值保真、-0 归零、不与入参共享引用', () => {
  const doc = blankState().doc;
  const spec = vecSpec();
  const raw = { x: 4.5, y: -2, z: 0.125 };
  const out = schema.normalizeScalarValue(spec, raw, doc);
  assert.deepEqual(out, { x: 4.5, y: -2, z: 0.125 });
  assert.notEqual(out, raw);
  raw.x = 100;
  assert.equal(out.x, 4.5);

  const zero = schema.normalizeScalarValue(spec, { x: -0, y: 0, z: -0 }, doc);
  assert.deepEqual(zero, { x: 0, y: 0, z: 0 });
  assert.ok(Object.is(zero.x, 0) && Object.is(zero.z, 0));
});

check('normalizeScalarValue：非法 / 非有限 / 缺失分量回退到默认值对应分量', () => {
  const doc = blankState().doc;
  const spec = vecSpec(); // default {1,2,3}
  for (const raw of [undefined, null, 7, 'abc', true, [], [1, 2, 3]]) {
    const out = schema.normalizeScalarValue(spec, raw, doc);
    assert.deepEqual(out, { x: 1, y: 2, z: 3 }, `raw=${JSON.stringify(raw)} 应回退默认向量`);
    assert.notEqual(out, spec.default);
  }
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: NaN, y: 2, z: 3 }, doc), { x: 1, y: 2, z: 3 });
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: Infinity, y: -Infinity, z: 0 }, doc), { x: 1, y: 2, z: 0 });
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: 'abc', y: undefined, z: null }, doc), { x: 1, y: 2, z: 3 });
  // 缺失 / 非法分量逐个回退，合法分量保留。
  assert.deepEqual(schema.normalizeScalarValue(spec, { y: 0 }, doc), { x: 1, y: 0, z: 3 });
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: 2, z: 'oops' }, doc), { x: 2, y: 2, z: 3 });
});

check('normalizeScalarValue：数字文本可解析，min/max 截断', () => {
  const doc = blankState().doc;
  const spec = vecSpec(); // min -5 max 5
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: '2.5', y: '-3', z: ' 4 ' }, doc), { x: 2.5, y: -3, z: 4 });
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: 99, y: -99, z: 0 }, doc), { x: 5, y: -5, z: 0 });
  assert.deepEqual(schema.normalizeScalarValue(spec, { x: 5, y: -5, z: 5 }, doc), { x: 5, y: -5, z: 5 });
  const noBounds = { type: 'vector3', step: 1, default: { x: 0, y: 0, z: 0 } };
  assert.deepEqual(schema.normalizeScalarValue(noBounds, { x: -1e9, y: 1e9, z: 0.3333 }, doc), {
    x: -1e9,
    y: 1e9,
    z: 0.3333,
  });
});

/* ── 3. 格式化 ───────────────────────────────────────────── */

check('formatScalarValue：向量摘要格式与非法量占位', () => {
  const doc = blankState().doc;
  const spec = vecSpec();
  assert.equal(schema.formatScalarValue(spec, { x: 1.234, y: 2.5, z: -3.14159 }, doc), '(1.23, 2.5, -3.14)');
  assert.equal(schema.formatScalarValue(spec, { x: 0, y: -0, z: 4 }, doc), '(0, 0, 4)');
  assert.equal(schema.formatScalarValue(spec, { x: 1, y: NaN, z: 3 }, doc), '(1, —, 3)');
  assert.equal(schema.formatScalarValue(spec, { x: '1', y: 2, z: 3 }, doc), '(—, 2, 3)');
  assert.equal(schema.formatScalarValue(spec, null, doc), '—');
  assert.equal(schema.formatScalarValue(spec, 7, doc), '—');
  assert.equal(schema.formatScalarValue(spec, [1, 2, 3], doc), '—');
});

check('formatFieldValue：数组 / 字典嵌套向量与空值', () => {
  const doc = blankState().doc;
  const spec = vecSpec();
  const arrayField = { name: '轨迹', type: 'array', element: spec, default: [] };
  assert.equal(schema.formatFieldValue(arrayField, [{ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 }], doc), '(1, 2, 3)、(4, 5, 6)');
  assert.equal(schema.formatFieldValue(arrayField, [], doc), '');
  assert.equal(schema.formatFieldValue(arrayField, null, doc), '');

  const dictField = { name: '映射', type: 'dict', key: { kind: 'string' }, value: spec, valueByKey: {}, default: {} };
  assert.equal(
    schema.formatFieldValue(dictField, { a: { x: 1, y: 2, z: 3 }, b: { x: 4, y: 5, z: 6 } }, doc),
    'a (1, 2, 3)、b (4, 5, 6)',
  );
  assert.equal(schema.formatFieldValue(dictField, {}, doc), '');
  // 字典值另配颜色 / 整数时仍沿用原格式（向量不会误加 × 前缀）。
  assert.equal(schema.formatFieldValue(dictField, { a: { x: 1, y: NaN, z: 3 } }, doc), 'a (1, —, 3)');
});

check('formatFieldValue：多语言向量（按语言取值 / 回退 / 旧纯值）', () => {
  const doc = blankState().doc;
  const field = vecSpec({ localized: true, min: undefined, max: undefined });
  const map = { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 4.5, y: 5, z: 6 } };
  assert.equal(schema.formatFieldValue(field, map, doc), '(1, 2, 3)');
  assert.equal(schema.formatFieldValue(field, map, doc, 'en-US'), '(4.5, 5, 6)');
  assert.equal(schema.formatFieldValue(field, { 'en-US': { x: 7, y: 8, z: 9 } }, doc), '(7, 8, 9)');
  assert.equal(schema.formatFieldValue(field, { x: 2, y: 3, z: 4 }, doc), '(2, 3, 4)');
  // 多语言数组 / 字典值也按语言取。
  const locArray = { name: '本地轨迹', type: 'array', element: vecSpec(), default: [], localized: true };
  assert.equal(
    schema.formatFieldValue(locArray, { 'zh-CN': [{ x: 1, y: 0, z: 0 }], 'en-US': [{ x: 2, y: 0, z: 0 }] }, doc, 'en-US'),
    '(2, 0, 0)',
  );
});

/* ── 4. 多语言规范化 ─────────────────────────────────────── */

check('多语言 vector3：映射识别、旧纯值迁移、缺失语言补默认值', () => {
  const doc = blankState().doc; // languages zh-CN, en-US；displayLanguage zh-CN
  const field = vecSpec({ localized: true, min: undefined, max: undefined });
  assert.equal(schema.isLocalizedField(field), true);
  assert.equal(schema.isLocalizedFieldValue(field, { x: 1, y: 2, z: 3 }, doc), false);
  assert.equal(
    schema.isLocalizedFieldValue(field, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 4, y: 5, z: 6 } }, doc),
    true,
  );
  // 键全是语言代码即视为语言映射（坏掉的单个语言值逐语言回退，不连累其它语言）。
  assert.equal(schema.isLocalizedFieldValue(field, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': 5 }, doc), true);
  assert.equal(schema.isLocalizedFieldValue(field, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'bad key': 5 }, doc), false);

  const defaults = schema.fieldDefaultValue(field, doc);
  assert.deepEqual(defaults, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 1, y: 2, z: 3 } });
  assert.notEqual(defaults['zh-CN'], defaults['en-US']);
  assert.notEqual(defaults['zh-CN'], field.default);

  // 旧纯值迁移到显示语言，其它语言补默认值。
  assert.deepEqual(schema.normalizeFieldValue(field, { x: 4, y: 5, z: 6 }, doc), {
    'zh-CN': { x: 4, y: 5, z: 6 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  // 缺省 / null 全部补默认值。
  assert.deepEqual(schema.normalizeFieldValue(field, null, doc), {
    'zh-CN': { x: 1, y: 2, z: 3 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  // 完整语言映射：保留合法值、清洗 -0、缺省语言补默认值、非法分量回退。
  assert.deepEqual(
    schema.normalizeFieldValue(field, { 'zh-CN': { x: 2, y: 2, z: 2 }, 'en-US': { x: -0, y: 3.5, z: 4 } }, doc),
    { 'zh-CN': { x: 2, y: 2, z: 2 }, 'en-US': { x: 0, y: 3.5, z: 4 } },
  );
  assert.deepEqual(schema.normalizeFieldValue(field, { 'en-US': { x: 9, y: 'x', z: 5 } }, doc), {
    'zh-CN': { x: 1, y: 2, z: 3 },
    'en-US': { x: 9, y: 2, z: 5 },
  });
  // 单个语言值损坏（非对象）只回退该语言，其它语言的合法值保留。
  assert.deepEqual(schema.normalizeFieldValue(field, { 'zh-CN': { x: 4, y: 5, z: 6 }, 'en-US': 'legacy-bad' }, doc), {
    'zh-CN': { x: 4, y: 5, z: 6 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  // 未启用的语言键被忽略。
  const withExtra = schema.normalizeFieldValue(
    field,
    { 'zh-CN': { x: 1, y: 1, z: 1 }, 'ja-JP': { x: 2, y: 2, z: 2 } },
    doc,
  );
  assert.deepEqual(Object.keys(withExtra), ['zh-CN', 'en-US']);
  assert.deepEqual(withExtra['zh-CN'], { x: 1, y: 1, z: 1 });
  assert.deepEqual(withExtra['en-US'], { x: 1, y: 2, z: 3 });
});

check('多语言 vector3：localizedValueFor / withLocalizedValue', () => {
  const doc = blankState().doc;
  const field = vecSpec({ localized: true, min: undefined, max: undefined });
  const raw = { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 4, y: 5, z: 6 } };
  assert.deepEqual(schema.localizedValueFor(field, raw, doc, 'en-US'), { x: 4, y: 5, z: 6 });
  assert.deepEqual(schema.localizedValueFor(field, raw, doc), { x: 1, y: 2, z: 3 });
  assert.deepEqual(schema.localizedValueFor(field, { x: 7, y: 8, z: 9 }, doc, 'en-US'), { x: 7, y: 8, z: 9 });

  const updated = schema.withLocalizedValue(field, raw, doc, 'en-US', { x: 9, y: 9, z: 9 });
  assert.deepEqual(updated, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 9, y: 9, z: 9 } });
  assert.deepEqual(raw, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 4, y: 5, z: 6 } });
  const filled = schema.withLocalizedValue(field, { 'en-US': { x: 2, y: 2, z: 2 } }, doc, 'en-US', { x: 0, y: -0, z: 1 });
  assert.deepEqual(filled, { 'zh-CN': { x: 1, y: 2, z: 3 }, 'en-US': { x: 0, y: 0, z: 1 } });
  // 旧纯值写入某语言时，先迁移到显示语言再覆盖目标语言。
  const migrated = schema.withLocalizedValue(field, { x: 3, y: 3, z: 3 }, doc, 'en-US', { x: 0, y: 0, z: 0 });
  assert.deepEqual(migrated, { 'zh-CN': { x: 3, y: 3, z: 3 }, 'en-US': { x: 0, y: 0, z: 0 } });
});

/* ── 5. 非多语言集合规范化 ───────────────────────────────── */

check('normalizeFieldValue：数组 / 字典嵌套向量（含坏数据容错）', () => {
  const doc = blankState().doc;
  const spec = vecSpec();
  const arrayField = { name: '轨迹', type: 'array', element: spec, default: [{ x: 1, y: 2, z: 3 }] };
  assert.deepEqual(
    schema.normalizeFieldValue(arrayField, [{ x: 9, y: 0, z: -9 }, 'bad', { x: '2', y: 2, z: 2 }], doc),
    [{ x: 5, y: 0, z: -5 }, { x: 1, y: 2, z: 3 }, { x: 2, y: 2, z: 2 }],
  );
  assert.deepEqual(schema.normalizeFieldValue(arrayField, 'not-array', doc), [{ x: 1, y: 2, z: 3 }]);
  assert.deepEqual(schema.normalizeFieldValue(arrayField, [], doc), []);

  const dictField = {
    name: '映射',
    type: 'dict',
    key: { kind: 'string' },
    value: spec,
    valueByKey: {},
    default: { a: { x: 1, y: 2, z: 3 } },
  };
  assert.deepEqual(
    schema.normalizeFieldValue(dictField, { a: { x: 99, y: 0, z: '2' }, b: 'bad', c: { x: NaN, y: 1, z: 1 } }, doc),
    { a: { x: 5, y: 0, z: 2 }, b: { x: 1, y: 2, z: 3 }, c: { x: 1, y: 1, z: 1 } },
  );
  assert.deepEqual(schema.normalizeFieldValue(dictField, null, doc), { a: { x: 1, y: 2, z: 3 } });
});

/* ── 6. 字段配置校验 ─────────────────────────────────────── */

check('validateEnumTypeMeta：合法向量字段通过（标量 / 数组 / 字典）', () => {
  const doc = blankState().doc;
  const base = { card: true, primary: false, cardFields: [] };
  schema.validateEnumTypeMeta(doc, {
    ...base,
    name: '合法向量',
    fields: [{ name: '位置', ...vecSpec() }],
  }, null);
  schema.validateEnumTypeMeta(doc, {
    ...base,
    name: '合法向量',
    fields: [{ name: '位置', ...vecSpec({ step: 0.25, min: undefined, max: undefined }) }],
  }, null);
  schema.validateEnumTypeMeta(doc, {
    ...base,
    name: '合法向量',
    fields: [
      { name: '轨迹', type: 'array', element: vecSpec(), default: [{ x: 1, y: 2, z: 3 }, { x: -5, y: 5, z: 0 }] },
      {
        name: '映射',
        type: 'dict',
        key: { kind: 'string' },
        value: vecSpec(),
        valueByKey: {},
        default: { a: { x: 1, y: 2, z: 3 } },
      },
    ],
  }, null);
});

check('validateEnumTypeMeta：向量标量字段配置错误给出明确原因', () => {
  const doc = blankState().doc;
  const make = (overrides = {}) => ({
    name: '校验向量',
    card: true,
    primary: false,
    cardFields: [],
    fields: [{ name: '位置', ...vecSpec(overrides) }],
  });
  schema.validateEnumTypeMeta(doc, make(), null);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ default: { x: NaN, y: 2, z: 3 } }), null), /默认值的 X 坐标必须是有效数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ default: { x: 1, y: 2, z: Infinity } }), null), /默认值的 Z 坐标必须是有效数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ default: { x: 1, y: 2 } }), null), /默认值的 Z 坐标必须是有效数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ default: '1,2,3' }), null), /默认值必须是三维向量/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ default: { x: 9, y: 2, z: 3 } }), null), /X 坐标不能大于 5/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ default: { x: 1, y: -9, z: 3 } }), null), /Y 坐标不能小于 -5/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ min: 6, max: -6 }), null), /下限不能大于上限/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ min: NaN }), null), /下限必须是数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ max: '5' }), null), /上限必须是数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ step: 0 }), null), /步进必须是正数/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ step: -1 }), null), /步进必须是正数/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ step: NaN }), null), /步进必须是正数/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, make({ step: undefined }), null), /步进必须是正数/);
});

check('validateEnumTypeMeta：数组 / 字典嵌套向量的默认值校验', () => {
  const doc = blankState().doc;
  const arrayMeta = (defaultValue) => ({
    name: '校验数组',
    card: true,
    primary: false,
    cardFields: [],
    fields: [{ name: '轨迹', type: 'array', element: vecSpec(), default: defaultValue }],
  });
  schema.validateEnumTypeMeta(doc, arrayMeta([{ x: 1, y: 2, z: 3 }]), null);
  expectThrows(() => schema.validateEnumTypeMeta(doc, arrayMeta([{ x: 1, y: 2, z: NaN }]), null), /第 1 项默认值的 Z 坐标必须是有效数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, arrayMeta([5]), null), /第 1 项默认值必须是三维向量/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, arrayMeta({}), null), /默认值必须是列表/);

  const dictMeta = (defaultValue) => ({
    name: '校验字典',
    card: true,
    primary: false,
    cardFields: [],
    fields: [
      {
        name: '映射',
        type: 'dict',
        key: { kind: 'string' },
        value: vecSpec(),
        valueByKey: {},
        default: defaultValue,
      },
    ],
  });
  schema.validateEnumTypeMeta(doc, dictMeta({ a: { x: 1, y: 2, z: 3 } }), null);
  expectThrows(() => schema.validateEnumTypeMeta(doc, dictMeta({ a: { x: NaN, y: 2, z: 3 } }), null), /默认值「a」的 X 坐标必须是有效数字/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, dictMeta({ a: 5 }), null), /三维向量/);
  expectThrows(() => schema.validateEnumTypeMeta(doc, dictMeta([]), null), /默认值必须是键值表/);
});

check('validateEnumTypeMeta：枚举键字典 valueByKey 的向量覆盖 spec 校验', () => {
  let state = blankState();
  state = createType(state, '键类型', []);
  state = addEl(state, '键类型', '甲');
  state = addEl(state, '键类型', '乙');
  const doc = state.doc;
  const make = (overrides = {}, valueByKey = {}) => ({
    name: '校验覆盖',
    card: true,
    primary: false,
    cardFields: [],
    fields: [
      {
        name: '点位',
        type: 'dict',
        key: { kind: 'enum', source: 'reference', enumType: '键类型', options: [], autoExtend: true, allowCycle: true, direction: 'out' },
        value: vecSpec(),
        valueByKey,
        default: {},
        ...overrides,
      },
    ],
  });
  const override = vecSpec({ min: 0, max: 1, step: 0.1, default: { x: 0, y: 0, z: 0 } });
  schema.validateEnumTypeMeta(doc, make({ default: { 甲: { x: 1, y: 1, z: 1 } } }, { 甲: override }), null);
  expectThrows(
    () => schema.validateEnumTypeMeta(doc, make({ default: { 甲: { x: 5, y: 0, z: 0 } } }, { 甲: override }), null),
    /默认值「甲」的 X 坐标不能大于 1/,
  );
  expectThrows(
    () => schema.validateEnumTypeMeta(doc, make({}, { 甲: vecSpec({ step: 0 }) }), null),
    /对「甲」的值类型的步进必须是正数/,
  );
  expectThrows(
    () => schema.validateEnumTypeMeta(doc, make({ default: { 丙: { x: 0, y: 0, z: 0 } } }, {}), null),
    /默认值键「丙」在目标选择类型中不存在/,
  );
});

/* ── 7. 元素值：默认 / 严格写入 / 集合 / 多语言 ───────────── */

function makeVectorState() {
  let state = blankState();
  state = createType(
    state,
    '向量类型',
    [
      { name: '位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 } },
      { name: '尺寸', type: 'vector3', step: 1, default: { x: 0, y: 0, z: 0 } },
      {
        name: '轨迹',
        type: 'array',
        element: { type: 'vector3', min: -10, max: 10, step: 0.25, default: { x: 1, y: 2, z: 3 } },
        default: [{ x: 1, y: 2, z: 3 }],
      },
      {
        name: '速度表',
        type: 'dict',
        key: { kind: 'string' },
        value: { type: 'vector3', min: 0, max: 100, step: 1, default: { x: 5, y: 6, z: 7 } },
        valueByKey: {},
        default: { base: { x: 1, y: 1, z: 1 } },
      },
      { name: '本地位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 }, localized: true },
    ],
    { cardFields: ['位置', '尺寸'] },
  );
  state = addEl(state, '向量类型', 'A');
  return state;
}

check('addElement：向量字段默认值与多语言默认值（新对象、互不共享）', () => {
  let state = makeVectorState();
  state = addEl(state, '向量类型', 'B');
  for (const name of ['A', 'B']) {
    assert.deepEqual(valOf(state, '向量类型', name, '位置'), { x: 1, y: 2, z: 3 });
    assert.deepEqual(valOf(state, '向量类型', name, '尺寸'), { x: 0, y: 0, z: 0 });
    assert.deepEqual(valOf(state, '向量类型', name, '轨迹'), [{ x: 1, y: 2, z: 3 }]);
    assert.deepEqual(valOf(state, '向量类型', name, '速度表'), { base: { x: 1, y: 1, z: 1 } });
    assert.deepEqual(valOf(state, '向量类型', name, '本地位置'), {
      'zh-CN': { x: 1, y: 2, z: 3 },
      'en-US': { x: 1, y: 2, z: 3 },
    });
  }
  const a = typeOf(state, '向量类型').elements.A.values;
  const b = typeOf(state, '向量类型').elements.B.values;
  assert.notEqual(a['位置'], b['位置']);
  assert.notEqual(a['轨迹'][0], b['轨迹'][0]);
  assert.notEqual(a['速度表'].base, b['速度表'].base);
  assert.notEqual(a['本地位置']['zh-CN'], b['本地位置']['zh-CN']);
  assert.notEqual(a['本地位置']['zh-CN'], a['本地位置']['en-US']);
  assert.notEqual(a['位置'], fieldOf(state, '向量类型', '位置').default);
});

check('setFieldValue：合法向量写入、越界截断、数字文本与不可变快照', () => {
  let state = makeVectorState();
  const before = state;
  state = setVal(state, '向量类型', 'A', '位置', { x: 3, y: -4, z: 2.5 });
  assert.deepEqual(valOf(state, '向量类型', 'A', '位置'), { x: 3, y: -4, z: 2.5 });
  assert.deepEqual(valOf(before, '向量类型', 'A', '位置'), { x: 1, y: 2, z: 3 });

  state = setVal(state, '向量类型', 'A', '位置', { x: 50, y: -50, z: '0.25' });
  assert.deepEqual(valOf(state, '向量类型', 'A', '位置'), { x: 5, y: -5, z: 0.25 });

  state = setVal(state, '向量类型', 'A', '位置', { x: -0, y: 0, z: 0 });
  const zeroed = valOf(state, '向量类型', 'A', '位置');
  assert.ok(Object.is(zeroed.x, 0));
  assert.deepEqual(zeroed, { x: 0, y: 0, z: 0 });

  state = setVal(state, '向量类型', 'A', '尺寸', { x: -123.456, y: 0.0001, z: 999999 });
  assert.deepEqual(valOf(state, '向量类型', 'A', '尺寸'), { x: -123.456, y: 0.0001, z: 999999 });
});

check('setFieldValue：非对象 / 非有限 / 缺失 / 非数字分量一律拒绝', () => {
  const state = makeVectorState();
  const badValues = [
    [42, /需要三维向量/],
    ['1,2,3', /需要三维向量/],
    [[1, 2, 3], /需要三维向量/],
    [null, /需要三维向量/],
    [undefined, /需要三维向量/],
    [{ x: NaN, y: 1, z: 1 }, /X 坐标需要有效数字/],
    [{ x: 1, y: Infinity, z: 1 }, /Y 坐标需要有效数字/],
    [{ x: 1, y: 1, z: -Infinity }, /Z 坐标需要有效数字/],
    [{ x: 1, y: 2 }, /Z 坐标需要有效数字/],
    [{ x: 'abc', y: 2, z: 3 }, /X 坐标需要有效数字/],
    [{ x: 1, y: '1e999', z: 3 }, /Y 坐标需要有效数字/],
    [{ x: 1, y: true, z: 3 }, /Y 坐标需要有效数字/],
  ];
  for (const [value, pattern] of badValues) {
    expectThrows(
      () => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '位置', value),
      pattern,
      `位置=${String(JSON.stringify(value))}`,
    );
  }
  assert.deepEqual(valOf(state, '向量类型', 'A', '位置'), { x: 1, y: 2, z: 3 });
});

check('setFieldValue：array<vector3> 逐项严格校验与截断', () => {
  let state = makeVectorState();
  state = setVal(state, '向量类型', 'A', '轨迹', [{ x: 20, y: -20, z: '2.5' }, { x: 1, y: 2, z: 3 }]);
  assert.deepEqual(valOf(state, '向量类型', 'A', '轨迹'), [{ x: 10, y: -10, z: 2.5 }, { x: 1, y: 2, z: 3 }]);
  const before = state;
  expectThrows(
    () => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '轨迹', [{ x: 1, y: 2, z: 3 }, { x: 1, y: NaN, z: 3 }]),
    /Y 坐标需要有效数字/,
  );
  expectThrows(() => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '轨迹', [42]), /需要三维向量/);
  expectThrows(() => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '轨迹', 'not-array'), /需要列表/);
  assert.equal(state, before);
});

check('setFieldValue：dict<string, vector3> 截断、键清洗与严格校验', () => {
  let state = makeVectorState();
  state = setVal(state, '向量类型', 'A', '速度表', { ' sp ': { x: 20, y: -5, z: '3' }, second: { x: 1, y: 2, z: 3 } });
  assert.deepEqual(valOf(state, '向量类型', 'A', '速度表'), {
    sp: { x: 20, y: 0, z: 3 },
    second: { x: 1, y: 2, z: 3 },
  });
  const before = state;
  expectThrows(
    () => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '速度表', { a: { x: 1, y: NaN, z: 1 } }),
    /Y 坐标需要有效数字/,
  );
  expectThrows(() => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '速度表', { a: 5 }), /需要三维向量/);
  expectThrows(() => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '速度表', 'not-dict'), /需要键值表/);
  expectThrows(
    () => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '速度表', { ' ': { x: 1, y: 2, z: 3 } }),
    /字典键不能为空/,
  );
  assert.equal(state, before);
});

check('setFieldValue：多语言向量（纯值写显示语言 / 完整映射 / 局部映射 / 旧值回退）', () => {
  let state = makeVectorState();
  state = setVal(state, '向量类型', 'A', '本地位置', { x: 4, y: 4.5, z: -2 });
  assert.deepEqual(valOf(state, '向量类型', 'A', '本地位置'), {
    'zh-CN': { x: 4, y: 4.5, z: -2 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  state = setVal(state, '向量类型', 'A', '本地位置', {
    'zh-CN': { x: 2, y: 2, z: 2 },
    'en-US': { x: -3, y: 3, z: 3 },
  });
  assert.deepEqual(valOf(state, '向量类型', 'A', '本地位置'), {
    'zh-CN': { x: 2, y: 2, z: 2 },
    'en-US': { x: -3, y: 3, z: 3 },
  });
  // 只传一种语言：保留其它已启用语言的旧值。
  state = setVal(state, '向量类型', 'A', '本地位置', { 'en-US': { x: 0, y: 0, z: 0 } });
  assert.deepEqual(valOf(state, '向量类型', 'A', '本地位置'), {
    'zh-CN': { x: 2, y: 2, z: 2 },
    'en-US': { x: 0, y: 0, z: 0 },
  });
  // 越界在语言值中同样截断。
  state = setVal(state, '向量类型', 'A', '本地位置', { 'en-US': { x: 99, y: -99, z: 0 } });
  assert.deepEqual(valOf(state, '向量类型', 'A', '本地位置')['en-US'], { x: 5, y: -5, z: 0 });
  // 非法语言值被拒绝。
  expectThrows(
    () => documentMod.setFieldValue(state, { type: '向量类型', name: 'A' }, '本地位置', { 'en-US': { x: NaN, y: 1, z: 1 } }),
    /X 坐标需要有效数字/,
  );
});

check('dict<vector3> 用户键 __proto__ / constructor：写入、导出、解析后仍是自有属性', () => {
  let state = makeVectorState();
  const raw = JSON.parse('{"__proto__": {"x": 1, "y": 2, "z": 3}, "constructor": {"x": -1, "y": 0, "z": 1}}');
  state = setVal(state, '向量类型', 'A', '速度表', raw);
  const stored = valOf(state, '向量类型', 'A', '速度表');
  assert.equal(Object.prototype.hasOwnProperty.call(stored, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(stored), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(stored, '__proto__').value, { x: 1, y: 2, z: 3 });
  assert.deepEqual(stored.constructor, { x: 0, y: 0, z: 1 });

  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const exported = payload.types['向量类型']['A']['速度表'];
  assert.equal(Object.prototype.hasOwnProperty.call(exported, '__proto__'), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(exported, '__proto__').value, { x: 1, y: 2, z: 3 });
  assert.deepEqual(exported.constructor, { x: 0, y: 0, z: 1 });

  const imported = serializeMod.parseProject(JSON.parse(JSON.stringify(payload)));
  const storedAgain = imported.snapshot.doc.types.find((item) => item.name === '向量类型').elements.A.values['速度表'];
  assert.equal(Object.prototype.hasOwnProperty.call(storedAgain, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(storedAgain), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(storedAgain, '__proto__').value, { x: 1, y: 2, z: 3 });
  assert.deepEqual(storedAgain.constructor, { x: 0, y: 0, z: 1 });
});

check('setFieldValue：枚举键字典 + 向量值覆盖 spec / 自动扩展新建元素', () => {
  let state = blankState();
  state = createType(state, '标签', [{ name: '权重', type: 'vector3', step: 1, default: { x: 0.25, y: 0.5, z: 0.75 } }]);
  state = addEl(state, '标签', '甲');
  state = addEl(state, '标签', '乙');
  state = createType(state, '载体', [
    {
      name: '点位',
      type: 'dict',
      key: { kind: 'enum', source: 'reference', enumType: '标签', options: [], autoExtend: true, allowCycle: true, direction: 'out' },
      value: { type: 'vector3', min: 0, max: 10, step: 0.5, default: { x: 1, y: 2, z: 3 } },
      valueByKey: {
        甲: { type: 'vector3', min: -1, max: 1, step: 0.1, default: { x: 0, y: 0, z: 0 } },
      },
      default: {},
    },
  ]);
  state = addEl(state, '载体', 'C1');
  const result = documentMod.setFieldValue(
    state,
    { type: '载体', name: 'C1' },
    '点位',
    {
      甲: { x: 5, y: 5, z: 5 }, // 覆盖类型：截断到 [-1, 1]
      乙: { x: 2, y: -3, z: 20 }, // 基础类型：截断到 [0, 10]
      丙: { x: 2, y: 3, z: 4 }, // 不存在：自动扩展目标元素
    },
  );
  state = result.state;
  assert.deepEqual(valOf(state, '载体', 'C1', '点位'), {
    甲: { x: 1, y: 1, z: 1 },
    乙: { x: 2, y: 0, z: 10 },
    丙: { x: 2, y: 3, z: 4 },
  });
  assert.deepEqual(result.created, [{ type: '标签', name: '丙' }]);
  assert.ok(typeOf(state, '标签').elements['丙']);
  assert.deepEqual(typeOf(state, '标签').elementOrder, ['甲', '乙', '丙']);
  assert.deepEqual(valOf(state, '标签', '丙', '权重'), { x: 0.25, y: 0.5, z: 0.75 });
  assert.deepEqual(valOf(state, '标签', '甲', '权重'), { x: 0.25, y: 0.5, z: 0.75 });
  // 自动扩展元素的默认向量与配置默认值不共享引用。
  assert.notEqual(valOf(state, '标签', '丙', '权重'), fieldOf(state, '标签', '权重').default);

  expectThrows(
    () => documentMod.setFieldValue(state, { type: '载体', name: 'C1' }, '点位', { 甲: { x: 1, y: 'bad', z: 1 } }),
    /Y 坐标需要有效数字/,
  );
});

check('字段设置默认契约：makeDefaultField(vector3) 可直接建类型、加元素并读写', () => {
  const base = blankState();
  const field = schema.makeDefaultField('位置', 'vector3', base.doc, '新建向量');
  let state = createType(base, '新建向量', [field]);
  state = addEl(state, '新建向量', 'E1');
  assert.deepEqual(valOf(state, '新建向量', 'E1', '位置'), { x: 0, y: 0, z: 0 });
  state = setVal(state, '新建向量', 'E1', '位置', { x: -1.5, y: 0.25, z: 3 });
  assert.deepEqual(valOf(state, '新建向量', 'E1', '位置'), { x: -1.5, y: 0.25, z: 3 });
  const view = serializeMod.buildInitialView(state.layout);
  const payload = serializeMod.exportProject(state, view);
  const exportedField = payload.editor.schema['新建向量'].fields[0];
  assert.deepEqual(exportedField, {
    name: '位置',
    type: 'vector3',
    step: 1,
    default: { x: 0, y: 0, z: 0 },
  });
});

/* ── 8. 校验 / 修复（reconcileDoc 与脏工程） ─────────────── */

check('reconcileDoc：修复非法向量 spec（step / min-max / 默认值）', () => {
  const rawDoc = {
    name: '脏工程',
    localization: { languages: ['zh-CN'], displayLanguage: 'zh-CN' },
    types: [
      {
        name: '脏类型',
        fields: [
          { name: '位置', type: 'vector3', min: 5, max: -5, step: -2, default: { x: 99 } },
          { name: '无界', type: 'vector3', step: NaN, default: { x: '2', y: 3, z: Infinity } },
          {
            name: '轨迹',
            type: 'array',
            element: { type: 'vector3', min: -1, max: 1, step: 0 },
            default: [{ x: 9, y: 0, z: 0 }, 5, { x: 0.5, y: -0.5, z: 0 }, { x: NaN, y: 0, z: 0 }],
          },
          {
            name: '映射',
            type: 'dict',
            key: { kind: 'string' },
            value: { type: 'vector3', min: 0, max: 10, step: 0.5, default: { x: -5, y: 5, z: 99 } },
            valueByKey: {},
            default: { ok: { x: 99, y: -1, z: '3' }, bad: 7 },
          },
        ],
        elements: {},
      },
    ],
  };
  const cleaned = documentMod.reconcileDoc(rawDoc);
  const type = cleaned.types.find((item) => item.name === '脏类型');
  assert.ok(type);
  const pos = type.fields.find((item) => item.name === '位置');
  assert.deepEqual(pos, { name: '位置', type: 'vector3', min: -5, max: 5, step: 1, default: { x: 5, y: 0, z: 0 } });
  const noBounds = type.fields.find((item) => item.name === '无界');
  assert.equal(noBounds.step, 1);
  assert.equal('min' in noBounds, false);
  assert.equal('max' in noBounds, false);
  assert.deepEqual(noBounds.default, { x: 0, y: 3, z: 0 });

  const traj = type.fields.find((item) => item.name === '轨迹');
  assert.deepEqual(traj.element, { type: 'vector3', min: -1, max: 1, step: 1, default: { x: 0, y: 0, z: 0 } });
  // 非法默认项（原始数字 / 非有限分量）被丢弃；可解析项被截断。
  assert.deepEqual(traj.default, [{ x: 1, y: 0, z: 0 }, { x: 0.5, y: -0.5, z: 0 }]);

  const dict = type.fields.find((item) => item.name === '映射');
  assert.deepEqual(dict.value, { type: 'vector3', min: 0, max: 10, step: 0.5, default: { x: 0, y: 5, z: 10 } });
  assert.deepEqual(dict.default, { ok: { x: 10, y: 0, z: 3 } });
  // 原始对象不被就地修改。
  assert.deepEqual(rawDoc.types[0].fields[0].default, { x: 99 });
});

check('reconcileDoc：清洗非法元素值（标量 / 局部 / 多语言 / 集合）', () => {
  const rawDoc = {
    name: '脏元素',
    localization: { languages: ['zh-CN', 'en-US'], displayLanguage: 'zh-CN' },
    types: [
      {
        name: '脏元素类型',
        fields: [
          { name: '位置', type: 'vector3', min: -5, max: 5, step: 1, default: { x: 1, y: 2, z: 3 } },
          {
            name: '轨迹',
            type: 'array',
            element: { type: 'vector3', min: -10, max: 10, step: 1, default: { x: 1, y: 2, z: 3 } },
            default: [],
          },
          {
            name: '映射',
            type: 'dict',
            key: { kind: 'string' },
            value: { type: 'vector3', min: 0, max: 100, step: 1, default: { x: 5, y: 6, z: 7 } },
            valueByKey: {},
            default: {},
          },
          { name: '本地', type: 'vector3', min: -3, max: 3, step: 1, default: { x: 1, y: 2, z: 3 }, localized: true },
        ],
        elements: {
          X: {
            values: {
              位置: { x: 'abc', y: 99, z: '2.5' },
              轨迹: [{ x: 1, y: 2, z: 3 }, 'oops', { x: -99, y: 4, z: 5 }],
              映射: { a: { x: -5, y: 200, z: '3' }, b: 'bad' },
              本地: { 'zh-CN': { x: 99, y: 'x', z: -0 }, 'en-US': 'legacy-bad' },
            },
          },
          Y: { values: { 位置: 12, 轨迹: 'not-array', 映射: 42, 本地: { x: 2, y: 2, z: 2 } } },
        },
        elementOrder: ['X', 'Y'],
      },
    ],
  };
  const cleaned = documentMod.reconcileDoc(rawDoc);
  const type = cleaned.types.find((item) => item.name === '脏元素类型');
  assert.deepEqual(type.elements.X.values['位置'], { x: 1, y: 5, z: 2.5 });
  assert.deepEqual(type.elements.X.values['轨迹'], [
    { x: 1, y: 2, z: 3 },
    { x: 1, y: 2, z: 3 },
    { x: -10, y: 4, z: 5 },
  ]);
  assert.deepEqual(type.elements.X.values['映射'], {
    a: { x: 0, y: 100, z: 3 },
    b: { x: 5, y: 6, z: 7 },
  });
  assert.deepEqual(type.elements.X.values['本地'], {
    'zh-CN': { x: 3, y: 2, z: 0 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  assert.deepEqual(type.elements.Y.values['位置'], { x: 1, y: 2, z: 3 });
  assert.deepEqual(type.elements.Y.values['轨迹'], []);
  assert.deepEqual(type.elements.Y.values['映射'], {});
  assert.deepEqual(type.elements.Y.values['本地'], {
    'zh-CN': { x: 2, y: 2, z: 2 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
});

/* ── 9. updateEnumType 迁移 ──────────────────────────────── */

check('updateEnumType：字段改类型 / 改范围 / 新增向量字段时元素值正确迁移', () => {
  let state = blankState();
  state = createType(state, '迁移', [
    { name: '数值', type: 'integer', min: 0, max: 10, step: 1, default: 0 },
    { name: '位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 } },
    { name: '名称', type: 'string', multiline: false, maxLength: 20, default: 'x' },
  ]);
  state = addEl(state, '迁移', 'E1');
  state = setVal(state, '迁移', 'E1', '数值', 7);
  state = setVal(state, '迁移', 'E1', '位置', { x: 4, y: -4, z: 1 });

  const meta = metaFromState(state, '迁移');
  fieldMeta(meta, '数值').type = 'vector3';
  delete fieldMeta(meta, '数值').min;
  delete fieldMeta(meta, '数值').max;
  Object.assign(fieldMeta(meta, '数值'), { step: 1, default: { x: 2, y: 2, z: 2 } });
  const pos = fieldMeta(meta, '位置');
  pos.min = -2;
  pos.max = 2;
  pos.default = { x: 0, y: 0, z: 0 };
  meta.fields.push({ name: '新增位置', type: 'vector3', min: -10, max: 10, step: 0.25, default: { x: 7, y: 8, z: 9 } });
  state = documentMod.updateEnumType(state, '迁移', meta).state;

  assert.equal(fieldOf(state, '迁移', '数值').type, 'vector3');
  assert.deepEqual(valOf(state, '迁移', 'E1', '数值'), { x: 2, y: 2, z: 2 });
  assert.deepEqual(valOf(state, '迁移', 'E1', '位置'), { x: 2, y: -2, z: 1 });
  assert.deepEqual(valOf(state, '迁移', 'E1', '新增位置'), { x: 7, y: 8, z: 9 });

  // 新元素拿到更新后的默认值。
  state = addEl(state, '迁移', 'E2');
  assert.deepEqual(valOf(state, '迁移', 'E2', '位置'), { x: 0, y: 0, z: 0 });
  assert.deepEqual(valOf(state, '迁移', 'E2', '数值'), { x: 2, y: 2, z: 2 });
  assert.deepEqual(valOf(state, '迁移', 'E2', '新增位置'), { x: 7, y: 8, z: 9 });
  assert.notEqual(valOf(state, '迁移', 'E1', '新增位置'), valOf(state, '迁移', 'E2', '新增位置'));
});

check('updateEnumType：向量字段开关多语言的迁移往返', () => {
  let state = blankState();
  state = createType(state, '多语言迁移', [
    { name: '位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 } },
  ]);
  state = addEl(state, '多语言迁移', 'E1');
  state = setVal(state, '多语言迁移', 'E1', '位置', { x: 4, y: -4, z: 1 });

  let meta = metaFromState(state, '多语言迁移');
  fieldMeta(meta, '位置').localized = true;
  state = documentMod.updateEnumType(state, '多语言迁移', meta).state;
  assert.deepEqual(valOf(state, '多语言迁移', 'E1', '位置'), {
    'zh-CN': { x: 4, y: -4, z: 1 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  state = setVal(state, '多语言迁移', 'E1', '位置', { 'en-US': { x: -2, y: 2, z: 2 } });
  assert.deepEqual(valOf(state, '多语言迁移', 'E1', '位置'), {
    'zh-CN': { x: 4, y: -4, z: 1 },
    'en-US': { x: -2, y: 2, z: 2 },
  });

  meta = metaFromState(state, '多语言迁移');
  delete fieldMeta(meta, '位置').localized;
  state = documentMod.updateEnumType(state, '多语言迁移', meta).state;
  assert.deepEqual(valOf(state, '多语言迁移', 'E1', '位置'), { x: 4, y: -4, z: 1 });
  assert.equal(schema.isLocalizedField(fieldOf(state, '多语言迁移', '位置')), false);
});

check('updateEnumType：拒绝非法向量默认值，且不破坏已有状态', () => {
  let state = blankState();
  state = createType(state, '校验迁移', [
    { name: '位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 } },
  ]);
  state = addEl(state, '校验迁移', 'E1');
  state = setVal(state, '校验迁移', 'E1', '位置', { x: 3, y: 3, z: 3 });
  const snapshot = JSON.stringify(state.doc);

  let meta = metaFromState(state, '校验迁移');
  fieldMeta(meta, '位置').default = { x: NaN, y: 0, z: 0 };
  expectThrows(() => documentMod.updateEnumType(state, '校验迁移', meta), /X 坐标必须是有效数字/);
  meta = metaFromState(state, '校验迁移');
  fieldMeta(meta, '位置').default = { x: 99, y: 0, z: 0 };
  expectThrows(() => documentMod.updateEnumType(state, '校验迁移', meta), /X 坐标不能大于 5/);
  meta = metaFromState(state, '校验迁移');
  fieldMeta(meta, '位置').step = 0;
  expectThrows(() => documentMod.updateEnumType(state, '校验迁移', meta), /步进必须是正数/);
  assert.equal(JSON.stringify(state.doc), snapshot);
});

/* ── 10. 复制 / 引用 / 重定位 ────────────────────────────── */

check('duplicateElements：向量值深拷贝（标量 / 数组 / 字典 / 多语言均不共享引用）', () => {
  let state = blankState();
  state = createType(state, '复制', [
    { name: '位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 } },
    { name: '轨迹', type: 'array', element: vecSpec(), default: [] },
    { name: '映射', type: 'dict', key: { kind: 'string' }, value: vecSpec(), valueByKey: {}, default: {} },
    { name: '本地', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 }, localized: true },
  ]);
  state = addEl(state, '复制', '原');
  state = setVal(state, '复制', '原', '位置', { x: 2, y: 3, z: 4 });
  state = setVal(state, '复制', '原', '轨迹', [{ x: -5, y: 5, z: 4 }, { x: 1, y: -2, z: 3 }]);
  state = setVal(state, '复制', '原', '映射', { k: { x: -1, y: -2, z: -3 } });
  state = setVal(state, '复制', '原', '本地', { 'zh-CN': { x: 1, y: 1, z: 1 }, 'en-US': { x: 2, y: 2, z: 2 } });

  const sheetId = state.layout.sheets[0].id;
  const result = documentMod.duplicateElements(state, sheetId, [{ type: '复制', name: '原' }]);
  assert.deepEqual(result.created, [{ type: '复制', name: '原 副本' }]);
  const original = typeOf(result.state, '复制').elements['原'].values;
  const copied = typeOf(result.state, '复制').elements['原 副本'].values;
  assert.deepEqual(copied, original);
  assert.notEqual(copied['位置'], original['位置']);
  assert.notEqual(copied['轨迹'], original['轨迹']);
  assert.notEqual(copied['轨迹'][0], original['轨迹'][0]);
  assert.notEqual(copied['映射'], original['映射']);
  assert.notEqual(copied['映射'].k, original['映射'].k);
  assert.notEqual(copied['本地'], original['本地']);
  assert.notEqual(copied['本地']['zh-CN'], original['本地']['zh-CN']);
  assert.notEqual(copied['本地']['en-US'], original['本地']['en-US']);

  // 修改副本不影响原元素；修改原元素也不影响副本。
  let next = setVal(result.state, '复制', '原 副本', '位置', { x: -5, y: -5, z: -5 });
  next = setVal(next, '复制', '原 副本', '轨迹', [{ x: 0, y: 0, z: 0 }]);
  next = setVal(next, '复制', '原 副本', '映射', { k: { x: 0, y: 0, z: 0 } });
  next = setVal(next, '复制', '原 副本', '本地', { 'zh-CN': { x: 0, y: 0, z: 0 } });
  assert.deepEqual(valOf(next, '复制', '原', '位置'), { x: 2, y: 3, z: 4 });
  assert.deepEqual(valOf(next, '复制', '原', '轨迹'), [{ x: -5, y: 5, z: 4 }, { x: 1, y: -2, z: 3 }]);
  assert.deepEqual(valOf(next, '复制', '原', '映射'), { k: { x: -1, y: -2, z: -3 } });
  assert.deepEqual(valOf(next, '复制', '原', '本地'), {
    'zh-CN': { x: 1, y: 1, z: 1 },
    'en-US': { x: 2, y: 2, z: 2 },
  });
});

check('引用写入 / 引用图 / 引用计数：字典枚举键值为向量时使用向量默认值', () => {
  let state = blankState();
  state = createType(state, '标签', [{ name: '权重', type: 'vector3', step: 1, default: { x: 0.25, y: 0.5, z: 0.75 } }]);
  state = addEl(state, '标签', '甲');
  state = addEl(state, '标签', '乙');
  state = createType(state, '载体', [
    {
      name: '点位',
      type: 'dict',
      key: { kind: 'enum', source: 'reference', enumType: '标签', options: [], autoExtend: false, allowCycle: true, direction: 'out' },
      value: { type: 'vector3', min: 0, max: 10, step: 0.5, default: { x: 1, y: 2, z: 3 } },
      valueByKey: {},
      default: {},
    },
  ]);
  state = addEl(state, '载体', 'C1');

  const writes = documentMod.listReferenceWrites(state.doc, { type: '载体', name: 'C1' }, { type: '标签', name: '乙' });
  const dictWrite = writes.find((write) => write.kind === 'dict-key' && write.field === '点位');
  assert.ok(dictWrite, '应提供字典键引用写入');
  assert.equal(dictWrite.key, '乙');
  assert.equal(dictWrite.direction, 'out');

  const applied = documentMod.applyReferenceWrite(state, { ...dictWrite, id: 'w_test' });
  state = applied.state;
  assert.deepEqual(valOf(state, '载体', 'C1', '点位'), { 乙: { x: 1, y: 2, z: 3 } });
  assert.notEqual(valOf(state, '载体', 'C1', '点位')['乙'], fieldOf(state, '载体', '点位').value.default);

  // 再写一次已存在的键：保留旧值。
  const again = documentMod.applyReferenceWrite(state, { ...dictWrite, id: 'w_test2' });
  assert.deepEqual(valOf(again.state, '载体', 'C1', '点位'), { 乙: { x: 1, y: 2, z: 3 } });

  // 引用图：向量字段不产生假引用，字典键引用仍存在且标签正确为空。
  const graph = documentMod.referenceGraph(state.doc);
  assert.equal(graph.ambiguous.length, 0);
  assert.equal(graph.arrows.length, 1);
  assert.equal(graph.arrows[0].kind, 'dict-key');
  assert.equal(graph.arrows[0].field, '点位');
  assert.equal(graph.arrows[0].label, '');
  assert.deepEqual(graph.arrows[0].from, { type: '载体', name: 'C1' });
  assert.deepEqual(graph.arrows[0].to, { type: '标签', name: '乙' });

  assert.equal(documentMod.countReferences(state.doc, '标签', '乙'), 1);
  expectThrows(() => documentMod.deleteElement(state, '标签', '乙'), /仍被 1 处引用/);
  // 枚举类型被字典键引用时同样不能删除。
  expectThrows(() => documentMod.deleteEnumType(state, '标签'), /仍被 \d+ 个字段引用/);
});

check('rebaseProjectFilePaths：向量配置与元素值不受文件路径重定位影响', () => {
  let state = blankState();
  state = createType(state, '文件与向量', [
    { name: '位置', type: 'vector3', min: -100, max: 100, step: 0.5, default: { x: 1.5, y: -2, z: 30 } },
    { name: '贴图', type: 'file', rootMode: 'project', rootPath: '', allowedExtensions: [], default: 'art/a.png' },
  ]);
  state = addEl(state, '文件与向量', '对象');
  state = setVal(state, '文件与向量', '对象', '位置', { x: 1.25, y: -2.5, z: 3.75 });
  const before = JSON.stringify(state.doc);
  const rebased = documentMod.rebaseProjectFilePaths(state.doc, 'C:/proj/old', 'C:/proj/new');
  assert.equal(JSON.stringify(state.doc), before);
  const rebasedType = rebased.types.find((item) => item.name === '文件与向量');
  assert.deepEqual(rebasedType.fields.find((item) => item.name === '位置').default, { x: 1.5, y: -2, z: 30 });
  assert.deepEqual(rebasedType.elements['对象'].values['位置'], { x: 1.25, y: -2.5, z: 3.75 });
  assert.notEqual(rebasedType.elements['对象'].values['位置'], typeOf(state, '文件与向量').elements['对象'].values['位置']);
  // 同基址往返返回原对象引用。
  assert.equal(documentMod.rebaseProjectFilePaths(state.doc, null, null), state.doc);
});

/* ── 11. 序列化往返 ──────────────────────────────────────── */

function makeRoundTripState() {
  let state = blankState();
  state = createType(
    state,
    '向量集合',
    [
      { name: '位置', type: 'vector3', min: -10, max: 10, step: 0.25, default: { x: 1.5, y: -2, z: 3 } },
      { name: '尺寸', type: 'vector3', step: 1, default: { x: 0, y: 0, z: 0 } },
      {
        name: '轨迹',
        type: 'array',
        element: { type: 'vector3', min: -10, max: 10, step: 0.25, default: { x: 1, y: 2, z: 3 } },
        default: [{ x: 1, y: 2, z: 3 }],
      },
      {
        name: '速度表',
        type: 'dict',
        key: { kind: 'string' },
        value: { type: 'vector3', min: 0, max: 100, step: 1, default: { x: 5, y: 6, z: 7 } },
        valueByKey: {},
        default: { base: { x: 1, y: 1, z: 1 } },
      },
      { name: '本地位置', type: 'vector3', min: -5, max: 5, step: 0.5, default: { x: 1, y: 2, z: 3 }, localized: true },
      { name: '名称', type: 'string', multiline: false, maxLength: 20, default: '未命名' },
    ],
    { cardFields: ['位置', '尺寸'] },
  );
  state = addEl(state, '向量集合', '实体1');
  state = addEl(state, '向量集合', '实体2');
  state = setVal(state, '向量集合', '实体1', '位置', { x: 2.5, y: -3.25, z: 4 });
  state = setVal(state, '向量集合', '实体1', '尺寸', { x: 1, y: 2, z: 3 });
  state = setVal(state, '向量集合', '实体1', '轨迹', [{ x: 1, y: 2, z: 3 }, { x: -4.5, y: 5, z: 6.25 }]);
  state = setVal(state, '向量集合', '实体1', '速度表', { walk: { x: 1, y: 2, z: 3 }, run: { x: 4, y: 5, z: 6 } });
  state = setVal(state, '向量集合', '实体1', '本地位置', {
    'zh-CN': { x: 1.5, y: 2.5, z: 3.5 },
    'en-US': { x: -1, y: -2, z: -3 },
  });
  state = setVal(state, '向量集合', '实体1', '名称', '测试');
  return state;
}

let payloadForDirty = null;

check('serializeProject / parseProject：向量 spec、集合与多语言值往返稳定且键序固定', () => {
  const state = makeRoundTripState();
  const view = serializeMod.buildInitialView(state.layout);
  const json = serializeMod.serializeProject(state, view, true);
  const payload = serializeMod.exportProject(state, view);
  payloadForDirty = payload;
  assert.deepEqual(Object.keys(payload), ['name', 'types', 'editor']);
  assert.equal(json, JSON.stringify(payload, null, 2));

  const values = payload.types['向量集合'];
  assert.deepEqual(Object.keys(values), ['实体1', '实体2']);
  assert.deepEqual(values['实体1']['位置'], { x: 2.5, y: -3.25, z: 4 });
  assert.deepEqual(values['实体1']['尺寸'], { x: 1, y: 2, z: 3 });
  assert.deepEqual(values['实体1']['轨迹'], [{ x: 1, y: 2, z: 3 }, { x: -4.5, y: 5, z: 6.25 }]);
  assert.deepEqual(values['实体1']['速度表'], { walk: { x: 1, y: 2, z: 3 }, run: { x: 4, y: 5, z: 6 } });
  assert.deepEqual(values['实体1']['本地位置'], {
    'zh-CN': { x: 1.5, y: 2.5, z: 3.5 },
    'en-US': { x: -1, y: -2, z: -3 },
  });
  // 字符串字段是多语言字段：只写显示语言时保留其它语言的旧值（与向量无关的既有契约）。
  assert.deepEqual(values['实体1']['名称'], { 'zh-CN': '测试', 'en-US': '未命名' });
  assert.deepEqual(values['实体2']['位置'], { x: 1.5, y: -2, z: 3 });
  assert.deepEqual(values['实体2']['轨迹'], [{ x: 1, y: 2, z: 3 }]);

  const schemaFields = payload.editor.schema['向量集合'].fields;
  const byName = (name) => schemaFields.find((field) => field.name === name);
  assert.deepEqual(byName('位置'), {
    name: '位置',
    type: 'vector3',
    min: -10,
    max: 10,
    step: 0.25,
    default: { x: 1.5, y: -2, z: 3 },
  });
  assert.deepEqual(byName('尺寸'), {
    name: '尺寸',
    type: 'vector3',
    step: 1,
    default: { x: 0, y: 0, z: 0 },
  });
  assert.equal('min' in byName('尺寸'), false);
  assert.equal('max' in byName('尺寸'), false);
  assert.deepEqual(byName('轨迹'), {
    name: '轨迹',
    type: 'array',
    element: { type: 'vector3', min: -10, max: 10, step: 0.25, default: { x: 1, y: 2, z: 3 } },
    default: [{ x: 1, y: 2, z: 3 }],
  });
  assert.deepEqual(byName('速度表'), {
    name: '速度表',
    type: 'dict',
    key: { kind: 'string' },
    value: { type: 'vector3', min: 0, max: 100, step: 1, default: { x: 5, y: 6, z: 7 } },
    valueByKey: {},
    default: { base: { x: 1, y: 1, z: 1 } },
  });
  assert.deepEqual(byName('本地位置'), {
    name: '本地位置',
    type: 'vector3',
    min: -5,
    max: 5,
    step: 0.5,
    default: { x: 1, y: 2, z: 3 },
    localized: true,
  });
  assert.equal(byName('名称').localized, true);
  assert.deepEqual(payload.editor.schema['向量集合'].cardFields, ['位置', '尺寸']);

  // 解析：文本 / 对象两种入口，展示页与视图保持。
  const imported = serializeMod.parseProjectText(json);
  assert.equal(imported.view.activeSheetId, view.activeSheetId);
  assert.deepEqual(serializeMod.exportProject(imported.snapshot, imported.view), payload);
  assert.equal(serializeMod.serializeProject(imported.snapshot, imported.view, true), json);
  assert.equal(
    serializeMod.serializeProject(serializeMod.parseProject(JSON.parse(json)).snapshot, serializeMod.parseProject(JSON.parse(json)).view, true),
    json,
  );

  // 解析后的值对象与 spec 默认值、元素之间均不共享引用。
  const parsedType = imported.snapshot.doc.types.find((item) => item.name === '向量集合');
  assert.notEqual(parsedType.fields.find((item) => item.name === '位置').default, parsedType.elements['实体2'].values['位置']);
  assert.notEqual(parsedType.elements['实体1'].values['轨迹'][0], parsedType.elements['实体2'].values['轨迹'][0]);
  assert.notEqual(parsedType.elements['实体1'].values['本地位置']['zh-CN'], parsedType.elements['实体2'].values['本地位置']['zh-CN']);
});

check('serializeProject / parseProject：多语言集合与枚举键向量覆盖 spec 往返', () => {
  let state = blankState();
  state = createType(state, '覆盖标签', []);
  state = addEl(state, '覆盖标签', '甲');
  state = addEl(state, '覆盖标签', '乙');
  const override = { type: 'vector3', min: 0, max: 1, step: 0.1, default: { x: 0.5, y: 0.5, z: 0.5 } };
  state = createType(state, '集合载体', [
    {
      name: '本地轨迹',
      type: 'array',
      element: { type: 'vector3', min: -10, max: 10, step: 0.5, default: { x: 1, y: 2, z: 3 } },
      default: [],
      localized: true,
    },
    {
      name: '点位',
      type: 'dict',
      key: { kind: 'enum', source: 'reference', enumType: '覆盖标签', options: [], autoExtend: false, allowCycle: true, direction: 'out' },
      value: { type: 'vector3', step: 1, default: { x: 1, y: 2, z: 3 } },
      valueByKey: { 甲: override },
      default: {},
    },
    {
      name: '本地点位',
      type: 'dict',
      key: { kind: 'string' },
      value: { type: 'vector3', step: 1, default: { x: 4, y: 5, z: 6 } },
      valueByKey: {},
      default: {},
      localized: true,
    },
  ]);
  state = addEl(state, '集合载体', 'C1');
  state = setVal(state, '集合载体', 'C1', '本地轨迹', {
    'zh-CN': [{ x: 1, y: 2, z: 3 }, { x: -10, y: 10, z: 0 }],
    'en-US': [{ x: -4, y: 5, z: 6 }],
  });
  state = setVal(state, '集合载体', 'C1', '点位', {
    甲: { x: 5, y: -1, z: 0.5 },
    乙: { x: 2, y: 3, z: 4 },
  });
  state = setVal(state, '集合载体', 'C1', '本地点位', {
    'zh-CN': { a: { x: 1, y: 2, z: 3 } },
    'en-US': { a: { x: -1, y: -2, z: -3 } },
  });

  const view = serializeMod.buildInitialView(state.layout);
  const json = serializeMod.serializeProject(state, view, true);
  const payload = JSON.parse(json);

  const values = payload.types['集合载体']['C1'];
  assert.deepEqual(values['本地轨迹'], {
    'zh-CN': [{ x: 1, y: 2, z: 3 }, { x: -10, y: 10, z: 0 }],
    'en-US': [{ x: -4, y: 5, z: 6 }],
  });
  assert.deepEqual(values['点位'], { 甲: { x: 1, y: 0, z: 0.5 }, 乙: { x: 2, y: 3, z: 4 } });
  assert.deepEqual(values['本地点位'], {
    'zh-CN': { a: { x: 1, y: 2, z: 3 } },
    'en-US': { a: { x: -1, y: -2, z: -3 } },
  });

  const schemaFields = payload.editor.schema['集合载体'].fields;
  const byName = (name) => schemaFields.find((field) => field.name === name);
  assert.deepEqual(byName('本地轨迹'), {
    name: '本地轨迹',
    type: 'array',
    element: { type: 'vector3', min: -10, max: 10, step: 0.5, default: { x: 1, y: 2, z: 3 } },
    default: [],
    localized: true,
  });
  assert.deepEqual(byName('点位'), {
    name: '点位',
    type: 'dict',
    key: { kind: 'enum', source: 'reference', enumType: '覆盖标签', options: [], autoExtend: false, allowCycle: true, direction: 'out' },
    value: { type: 'vector3', step: 1, default: { x: 1, y: 2, z: 3 } },
    valueByKey: {
      甲: { type: 'vector3', min: 0, max: 1, step: 0.1, default: { x: 0.5, y: 0.5, z: 0.5 } },
    },
    default: {},
  });
  assert.deepEqual(byName('本地点位'), {
    name: '本地点位',
    type: 'dict',
    key: { kind: 'string' },
    value: { type: 'vector3', step: 1, default: { x: 4, y: 5, z: 6 } },
    valueByKey: {},
    default: {},
    localized: true,
  });

  // 字节级往返。
  const imported = serializeMod.parseProjectText(json);
  assert.deepEqual(serializeMod.exportProject(imported.snapshot, imported.view), payload);
  assert.equal(serializeMod.serializeProject(imported.snapshot, imported.view, true), json);

  // 脏值：枚举键值按 valueByKey 覆盖 spec 截断，其它键按默认值 spec 清洗。
  const dirty = structuredClone(payload);
  dirty.types['集合载体']['C1']['点位'] = { 甲: { x: 9, y: 9, z: 9 }, 乙: { x: 'oops', y: 2, z: 3 } };
  dirty.types['集合载体']['C1']['本地轨迹'] = 'not-a-map';
  dirty.types['集合载体']['C1']['本地点位'] = { 'zh-CN': { a: { x: 99, y: -99, z: 1 } } };
  const repaired = serializeMod.parseProject(dirty);
  const repairedType = repaired.snapshot.doc.types.find((item) => item.name === '集合载体');
  assert.deepEqual(repairedType.elements['C1'].values['点位'], {
    甲: { x: 1, y: 1, z: 1 },
    乙: { x: 1, y: 2, z: 3 },
  });
  assert.deepEqual(repairedType.elements['C1'].values['本地轨迹'], {
    'zh-CN': [],
    'en-US': [],
  });
  assert.deepEqual(repairedType.elements['C1'].values['本地点位'], {
    'zh-CN': { a: { x: 99, y: -99, z: 1 } },
    'en-US': {},
  });
});

check('parseProject：旧文件 / 脏向量数据被修复并规范化，二次往返稳定', () => {
  assert.ok(payloadForDirty, '依赖上一个用例生成的导出对象');
  const dirty = structuredClone(payloadForDirty);
  const fields = dirty.editor.schema['向量集合'].fields;
  const byName = (name) => fields.find((field) => field.name === name);

  const pos = byName('位置');
  pos.step = 0;
  pos.min = 20;
  pos.max = -20;
  pos.default = { x: 999, y: -999 };
  byName('尺寸').step = -3;
  byName('轨迹').default = [{ x: 1, y: 2, z: 3 }, 5, { x: '2', y: 3, z: 4 }, { x: 'bad', y: 1, z: 1 }];
  byName('速度表').value.step = 0;
  byName('本地位置').step = NaN;

  dirty.types['向量集合']['实体1']['位置'] = { x: 99, y: -99, z: '2.5' };
  dirty.types['向量集合']['实体1']['轨迹'] = [{ x: 1, y: 2, z: 3 }, 'oops', { x: '4', y: 5, z: 6 }];
  dirty.types['向量集合']['实体1']['速度表'] = { walk: { x: -5, y: 200, z: '3' }, bad: 7 };
  dirty.types['向量集合']['实体1']['本地位置'] = { 'zh-CN': { x: 99, y: 'x', z: -0 } };
  dirty.types['向量集合']['实体2']['位置'] = 'not-a-vector';
  dirty.types['向量集合']['实体2']['轨迹'] = null;

  const imported = serializeMod.parseProject(dirty);
  const type = imported.snapshot.doc.types.find((item) => item.name === '向量集合');
  const field = (name) => type.fields.find((item) => item.name === name);

  // min/max 交换、step 回退 1、默认值截断并补 0。
  assert.deepEqual(field('位置'), {
    name: '位置',
    type: 'vector3',
    min: -20,
    max: 20,
    step: 1,
    default: { x: 20, y: -20, z: 0 },
  });
  assert.equal(field('尺寸').step, 1);
  assert.deepEqual(field('轨迹').default, [{ x: 1, y: 2, z: 3 }, { x: 2, y: 3, z: 4 }]);
  assert.equal(field('速度表').value.step, 1);
  assert.equal(field('本地位置').step, 1);

  assert.deepEqual(type.elements['实体1'].values['位置'], { x: 20, y: -20, z: 2.5 });
  assert.deepEqual(type.elements['实体1'].values['轨迹'], [
    { x: 1, y: 2, z: 3 },
    { x: 1, y: 2, z: 3 },
    { x: 4, y: 5, z: 6 },
  ]);
  assert.deepEqual(type.elements['实体1'].values['速度表'], {
    walk: { x: 0, y: 100, z: 3 },
    bad: { x: 5, y: 6, z: 7 },
  });
  assert.deepEqual(type.elements['实体1'].values['本地位置'], {
    'zh-CN': { x: 5, y: 2, z: 0 },
    'en-US': { x: 1, y: 2, z: 3 },
  });
  assert.deepEqual(type.elements['实体2'].values['位置'], { x: 20, y: -20, z: 0 });
  // 实体2 的轨迹值为 null → 回退到修复后的字段默认列表。
  assert.deepEqual(type.elements['实体2'].values['轨迹'], [{ x: 1, y: 2, z: 3 }, { x: 2, y: 3, z: 4 }]);

  // 修复后的工程再导出 → 再解析 → 再导出完全一致。
  const exportedOnce = serializeMod.exportProject(imported.snapshot, imported.view);
  const again = serializeMod.parseProject(JSON.parse(JSON.stringify(exportedOnce)));
  assert.deepEqual(serializeMod.exportProject(again.snapshot, again.view), exportedOnce);
  assert.equal(serializeMod.serializeProject(again.snapshot, again.view, true), serializeMod.serializeProject(imported.snapshot, imported.view, true));

  // 脏输入对象没有被就地修改。
  assert.deepEqual(pos.default, { x: 999, y: -999 });
  assert.equal(dirty.types['向量集合']['实体1']['位置'].z, '2.5');
});

/* ── 12. 表格列宽 ────────────────────────────────────────── */

check('geometry.tableColumnWidthForField：向量列使用专用基础宽度', () => {
  const field = { name: '位置', type: 'vector3', step: 1, default: { x: 0, y: 0, z: 0 } };
  assert.equal(geometryMod.tableColumnWidthForField(field), 168);
  // 更长的字段名按表头需求撑宽，但仍受总上限约束。
  const longName = { ...field, name: '很长的三维向量字段名称' };
  assert.ok(geometryMod.tableColumnWidthForField(longName) > 168);
  assert.equal(geometryMod.tableColumnWidthForField(field, 240), 240);
});

/* ── 汇总 ────────────────────────────────────────────────── */

await checkAsync('占位（无异步用例）', async () => {});

const failed = results.filter((item) => !item.ok);
console.log(`\nvector3 纯模型专项测试：${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) {
  for (const item of failed) console.error(`\n[失败] ${item.name}\n${item.detail}`);
  process.exit(1);
}
