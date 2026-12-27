#!/usr/bin/env node
/**
 * 主语言（sourceLanguage）与元素名称译文（elementLabels）· 轻量模型回归。
 *
 * 不启动 Electron：用 jiti 直接加载 src/loom 的 TS 模型，覆盖：
 *  - 主语言默认 / 旧工程兼容 / displayLanguage 独立；
 *  - elementLabels 保存、editor.schema 序列化、parseProject 往返与脏数据清洗；
 *  - 仅保留现存元素键 / 启用且≠主语言的语言 / 合法译文；
 *  - renameElement / deleteElement / duplicateElements 名称译文同步；
 *  - elementLabelFor 回退顺序与 setElementLabel / setElementLabelValue 写入清除；
 *  - updateLocalization 主语言切换：成功原子迁移引用 / 多语言值 / 布局 / 表格，
 *    缺失 / 非法 / 重名拒绝，移除当前主语言拒绝；
 *  - 校验函数 checkElementLabelText。
 *
 * 用法：node tests/element-labels.mjs
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');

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

function blankState() {
  return documentMod.createBlankEditorSnapshot();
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

function addEl(state, typeName, name) {
  return documentMod.addElement(state, typeName, name).state;
}

function setLabel(state, typeName, elementName, language, value) {
  return documentMod.setElementLabelValue(state, typeName, elementName, language, value).state;
}

function setVal(state, typeName, elementName, fieldName, value) {
  return documentMod.setFieldValue(state, { type: typeName, name: elementName }, fieldName, value).state;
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

/**
 * 基础文档：类型「类别」（甲/乙）与「物品X」（旧物）。
 * 物品X 的字段覆盖引用单选 / 多选 / 数组 / 字典键 / 多语言值；类别反向引用物品X。
 */
function makeBaseState() {
  let state = blankState();
  state = createType(state, '类别', []);
  state = addEl(state, '类别', '甲');
  state = addEl(state, '类别', '乙');
  state = setLabel(state, '类别', '甲', 'en-US', 'Alpha');
  state = setLabel(state, '类别', '乙', 'en-US', 'Beta');

  state = createType(state, '物品X', [
    { ...schema.makeReferenceEnumSpec('类别', false), name: '主类', default: '甲' },
    { ...schema.makeReferenceEnumSpec('类别', true), name: '多类', default: ['甲', '乙'] },
    {
      name: '类数组',
      type: 'array',
      element: schema.makeReferenceEnumSpec('类别', true),
      default: [],
    },
    {
      name: '类字典',
      type: 'dict',
      key: {
        kind: 'enum',
        source: 'reference',
        enumType: '类别',
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'in',
      },
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 1 },
      valueByKey: { 乙: { type: 'integer', min: 0, max: 999, step: 1, default: 2 } },
      default: {},
    },
    {
      ...schema.makeReferenceEnumSpec('类别', false),
      name: '主类本地',
      localized: true,
      default: '甲',
    },
  ]);
  state = addEl(state, '物品X', '旧物');
  state = setLabel(state, '物品X', '旧物', 'en-US', 'Old Item');
  state = setVal(state, '物品X', '旧物', '主类', '甲');
  state = setVal(state, '物品X', '旧物', '多类', ['甲', '乙']);
  state = setVal(state, '物品X', '旧物', '类数组', [['甲'], ['乙', '甲']]);
  state = setVal(state, '物品X', '旧物', '类字典', { 甲: 1, 乙: 2 });
  state = setVal(state, '物品X', '旧物', '主类本地', { 'zh-CN': '甲', 'en-US': '乙' });

  // 反向引用：类别→物品X（默认值也随主语言切换更新）。
  const category = typeOf(state, '类别');
  const meta = structuredClone({
    name: category.name,
    primary: category.primary,
    cardFields: category.cardFields,
    fields: category.fields,
  });
  meta.fields.push({ ...schema.makeReferenceEnumSpec('物品X', false), name: '代表物品', default: '旧物' });
  state = documentMod.updateEnumType(state, '类别', meta).state;
  return state;
}

function valueOf(state, typeName, elementName, fieldName) {
  const element = schema.getElement(state.doc, { type: typeName, name: elementName });
  assert.ok(element, `元素「${typeName}.${elementName}」应存在`);
  return element.values[fieldName];
}

/* ── 1. 主语言默认 / 旧工程兼容 ───────────────────────────── */

check('1a 主语言默认：空白工程 sourceLanguage=zh-CN；缺失时回退 languages[0] 而不是 displayLanguage', () => {
  const state = blankState();
  assert.equal(state.doc.localization.sourceLanguage, 'zh-CN');
  assert.equal(schema.DEFAULT_LOCALIZATION.sourceLanguage, 'zh-CN');
  assert.equal(schema.normalizeLocalization({ languages: ['en-US', 'zh-CN'], displayLanguage: 'zh-CN' }).sourceLanguage, 'en-US');
  assert.equal(
    schema.normalizeLocalization({ languages: ['zh-CN', 'en-US'], displayLanguage: 'en-US', sourceLanguage: 'zh-CN' }).sourceLanguage,
    'zh-CN',
  );
  assert.deepEqual(
    schema.normalizeLocalization({ languages: ['ja-JP'], displayLanguage: 'ja-JP', sourceLanguage: 'fr-FR' }),
    { languages: ['ja-JP', 'fr-FR'], displayLanguage: 'ja-JP', sourceLanguage: 'fr-FR' },
  );
});

check('1b 旧工程没有 sourceLanguage：parseProject 回退 languages[0]；显示语言保持不变', () => {
  let state = makeBaseState();
  // 调整语言顺序让 languages[0] 不是 displayLanguage，并保留 sourceLanguage=zh-CN
  state = documentMod.updateLocalization(state, { languages: ['en-US', 'zh-CN'], displayLanguage: 'zh-CN' }).state;
  assert.equal(state.doc.localization.sourceLanguage, 'zh-CN');
  const payload = JSON.parse(
    JSON.stringify(serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout))),
  );
  delete payload.editor.localization.sourceLanguage;
  const parsed = serializeMod.parseProject(payload);
  assert.equal(parsed.snapshot.doc.localization.sourceLanguage, 'en-US');
  assert.equal(parsed.snapshot.doc.localization.displayLanguage, 'zh-CN');
});

check('1c displayLanguage 与 sourceLanguage 独立；改显示语言不改主语言/数据', () => {
  let state = makeBaseState();
  state = documentMod.updateLocalization(state, { displayLanguage: 'en-US' }).state;
  assert.equal(state.doc.localization.displayLanguage, 'en-US');
  assert.equal(state.doc.localization.sourceLanguage, 'zh-CN');
  assert.deepEqual(typeOf(state, '类别').elementLabels, {
    甲: { 'en-US': 'Alpha' },
    乙: { 'en-US': 'Beta' },
  });
  assert.deepEqual(typeOf(state, '类别').elementOrder, ['甲', '乙']);
});

/* ── 2. elementLabels 序列化 / 解析 / 规范化 ──────────────── */

check('2a elementLabels 写入 editor.schema；业务 types 不混入；类型级无标签时不写出该键', () => {
  const state = makeBaseState();
  const payload = serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout));
  assert.deepEqual(payload.editor.schema['类别'].elementLabels, {
    甲: { 'en-US': 'Alpha' },
    乙: { 'en-US': 'Beta' },
  });
  assert.deepEqual(payload.editor.schema['物品X'].elementLabels, {
    旧物: { 'en-US': 'Old Item' },
  });
  assert.equal('elementLabels' in payload.types['类别']['甲'], false);
  assert.deepEqual(Object.keys(payload.types['类别']), ['甲', '乙']);
  assert.equal('elementLabels' in payload.editor.schema['物品'], false);
  assert.equal('elementLabels' in payload.types['物品'], false);
});

check('2b 序列化 → parseProject → 再序列化字节级往返，elementLabels 保留', () => {
  const state = makeBaseState();
  const view = serializeMod.buildInitialView(state.layout);
  const json = serializeMod.serializeProject(state, view, true);
  const parsed = serializeMod.parseProjectText(json);
  assert.equal(serializeMod.serializeProject(parsed.snapshot, parsed.view, true), json);
  assert.deepEqual(schema.getType(parsed.snapshot.doc, '类别').elementLabels, {
    甲: { 'en-US': 'Alpha' },
    乙: { 'en-US': 'Beta' },
  });
  assert.deepEqual(schema.getType(parsed.snapshot.doc, '物品X').elementLabels, {
    旧物: { 'en-US': 'Old Item' },
  });
});

check('2c 清洗：只保留现存元素键 / 启用且≠主语言的语言 / 合法译文', () => {
  const state = makeBaseState();
  const payload = JSON.parse(
    JSON.stringify(serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout))),
  );
  payload.editor.schema['类别'].elementLabels = {
    甲: {
      'en-US': ' Alpha ',
      'zh-CN': '主语言不应出现',
      'fr-FR': 'Inactive',
      'ja-JP': '   ',
    },
    未知元素: { 'en-US': 'Unknown' },
    乙: { 'en-US': 'x'.repeat(61), 'zh-CN': '控制\u0001' },
    丙: 'not-object',
  };
  const parsed = serializeMod.parseProject(payload);
  assert.deepEqual(schema.getType(parsed.snapshot.doc, '类别').elementLabels, {
    甲: { 'en-US': 'Alpha' },
  });
});

/* ── 3. 显示解析 / 写入清除 / 校验 ────────────────────────── */

check('3a elementLabelFor 回退：请求语言 → displayLanguage → 元素键；主语言直接返回键', () => {
  const doc = {
    localization: { languages: ['zh-CN', 'en-US', 'ja-JP'], displayLanguage: 'en-US', sourceLanguage: 'zh-CN' },
    types: [
      {
        name: 'T',
        elementLabels: {
          A: { 'en-US': 'Alpha', 'zh-CN': '中文', 'ja-JP': 'や' },
          B: { 'zh-CN': '乙' },
        },
      },
    ],
  };
  assert.equal(schema.elementLabelFor(doc, 'T', 'A', 'ja-JP'), 'や');
  assert.equal(schema.elementLabelFor(doc, 'T', 'A', 'en-US'), 'Alpha');
  // 请求语言缺失 → displayLanguage (en-US)
  assert.equal(schema.elementLabelFor(doc, 'T', 'A', 'fr-FR'), 'Alpha');
  // 未指定语言 → displayLanguage
  assert.equal(schema.elementLabelFor(doc, 'T', 'A'), 'Alpha');
  // 主语言请求直接返回键（即使 labels 中残留）
  assert.equal(schema.elementLabelFor(doc, 'T', 'A', 'zh-CN'), 'A');
  // 请求语言与 displayLanguage 均缺失 → 元素键
  assert.equal(schema.elementLabelFor(doc, 'T', 'B', 'ja-JP'), 'B');
  // 传 EnumType 对象
  assert.equal(schema.elementLabelFor(doc, doc.types[0], 'A', 'en-US'), 'Alpha');
  // 类型不存在 / 无元素键译文
  assert.equal(schema.elementLabelFor(doc, '不存在', 'A', 'en-US'), 'A');
  assert.equal(schema.elementLabelFor(doc, 'T', 'Z', 'en-US'), 'Z');
  // displayLanguage 恰为主语言时缺失译文回退键
  const sourceDisplayDoc = {
    localization: { languages: ['zh-CN', 'en-US'], displayLanguage: 'zh-CN', sourceLanguage: 'zh-CN' },
    types: [{ name: 'T', elementLabels: { A: { 'en-US': 'Alpha' } } }],
  };
  assert.equal(schema.elementLabelFor(sourceDisplayDoc, 'T', 'A', 'ja-JP'), 'A');
  assert.equal(schema.elementLabelFor(sourceDisplayDoc, 'T', 'A'), 'A');
});

check('3b checkElementLabelText / setElementLabel：校验、写入、清除、主语言保护、允许 __proto__ 标签', () => {
  assert.equal(schema.checkElementLabelText('名称'), null);
  assert.equal(schema.checkElementLabelText('__proto__'), null);
  assert.match(schema.checkElementLabelText('  '), /不能为空/);
  assert.match(schema.checkElementLabelText('x'.repeat(61)), /不能超过 60/);
  assert.match(schema.checkElementLabelText('a\u0001b'), /控制字符/);
  let labels = schema.setElementLabel(undefined, '甲', 'en-US', ' Alpha ');
  assert.deepEqual(labels, { 甲: { 'en-US': 'Alpha' } });
  labels = schema.setElementLabel(labels, '甲', 'zh-CN', '中文', 'zh-CN');
  assert.deepEqual(labels, { 甲: { 'en-US': 'Alpha' } }, '主语言不能写入译文');
  labels = schema.setElementLabel(labels, '甲', 'en-US', '__proto__');
  assert.deepEqual(labels, { 甲: { 'en-US': '__proto__' } });
  labels = schema.setElementLabel(labels, '甲', 'en-US', '   ');
  assert.equal(labels, undefined);
});

check('3c setElementLabelValue：写/清除译文不改键；拒绝主语言 / 未启用语言 / 非法值；相同值无写入', () => {
  let state = makeBaseState();
  const beforeKeys = typeOf(state, '类别').elementOrder.slice();
  state = setLabel(state, '类别', '甲', 'en-US', 'Alpha 2');
  assert.deepEqual(typeOf(state, '类别').elementOrder, beforeKeys);
  assert.equal(typeOf(state, '类别').elementLabels['甲']['en-US'], 'Alpha 2');
  state = setLabel(state, '类别', '甲', 'en-US', '');
  assert.equal('甲' in typeOf(state, '类别').elementLabels, false);
  const noop = documentMod.setElementLabelValue(state, '类别', '甲', 'en-US', '');
  assert.equal(noop.state, state, '不存在译文时清空为无操作');
  const written = documentMod.setElementLabelValue(state, '类别', '甲', 'en-US', 'Alpha 2').state;
  assert.equal(typeOf(written, '类别').elementLabels['甲']['en-US'], 'Alpha 2');
  const same = documentMod.setElementLabelValue(written, '类别', '甲', 'en-US', 'Alpha 2');
  assert.equal(same.state, written, '相同译文不产生新状态');
  expectThrows(
    () => documentMod.setElementLabelValue(state, '类别', '甲', 'zh-CN', '新主名'),
    /主语言名称请直接重命名元素/,
  );
  expectThrows(
    () => documentMod.setElementLabelValue(state, '类别', '甲', 'fr-FR', 'Rouge'),
    /未启用/,
  );
  expectThrows(
    () => documentMod.setElementLabelValue(state, '类别', '甲', 'en-US', 'x'.repeat(61)),
    /不能超过 60/,
  );
  expectThrows(
    () => documentMod.setElementLabelValue(state, '类别', '甲', 'en-US', 'a\u0001b'),
    /控制字符/,
  );
});

/* ── 4. 元素增删改同步 ───────────────────────────────────── */

check('4a renameElement / deleteElement / duplicateElements 同步 elementLabels', () => {
  let state = blankState();
  state = createType(state, '标签', []);
  state = addEl(state, '标签', 'A');
  state = addEl(state, '标签', 'B');
  state = setLabel(state, '标签', 'A', 'en-US', 'Aa');
  state = setLabel(state, '标签', 'B', 'en-US', 'Bb');
  state = documentMod.renameElement(state, '标签', 'A', 'C').state;
  assert.deepEqual(typeOf(state, '标签').elementLabels, {
    C: { 'en-US': 'Aa' },
    B: { 'en-US': 'Bb' },
  });
  state = documentMod.deleteElement(state, '标签', 'B').state;
  assert.deepEqual(typeOf(state, '标签').elementLabels, { C: { 'en-US': 'Aa' } });
  const sheetId = state.layout.sheets[0].id;
  const duplicated = documentMod.duplicateElements(state, sheetId, [{ type: '标签', name: 'C' }]);
  const created = duplicated.created?.[0];
  assert.ok(created, '复制应创建新元素');
  assert.equal(created.name, 'C 副本');
  assert.deepEqual(typeOf(duplicated.state, '标签').elementLabels, {
    C: { 'en-US': 'Aa' },
    'C 副本': { 'en-US': 'Aa' },
  });
  // 新建元素不会崩溃且不污染译文
  const added = addEl(duplicated.state, '标签', 'D');
  assert.deepEqual(typeOf(added, '标签').elementLabels, {
    C: { 'en-US': 'Aa' },
    'C 副本': { 'en-US': 'Aa' },
  });
});

check('4b renameElement 同类型自引用：其它元素值 / 字段默认值 / 元素顺序一起迁移', () => {
  let state = blankState();
  state = createType(state, '节点', [
    { ...schema.makeReferenceEnumSpec('节点', false), name: '上级', default: '' },
  ]);
  state = addEl(state, '节点', 'A');
  state = addEl(state, '节点', 'B');
  state = setVal(state, '节点', 'B', '上级', 'A');
  const type = typeOf(state, '节点');
  const meta = structuredClone({
    name: type.name,
    primary: type.primary,
    cardFields: type.cardFields,
    fields: type.fields,
  });
  meta.fields[0].default = 'A';
  state = documentMod.updateEnumType(state, '节点', meta).state;

  state = documentMod.renameElement(state, '节点', 'A', 'C').state;
  assert.deepEqual(typeOf(state, '节点').elementOrder, ['C', 'B']);
  assert.equal(fieldOf(state, '节点', '上级').default, 'C');
  assert.equal(valueOf(state, '节点', 'B', '上级'), 'C');
  assert.equal(valueOf(state, '节点', 'C', '上级'), '');
});

check('4c renameElement 同类型 dict：键引用 + valueByKey 引用覆盖的运行时值与默认值一起迁移', () => {
  let state = blankState();
  const enumRef = () => ({ ...schema.makeReferenceEnumSpec('字典节点', false), default: '' });
  state = createType(state, '字典节点', [
    {
      name: '关系',
      type: 'dict',
      key: {
        kind: 'enum',
        source: 'reference',
        enumType: '字典节点',
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
      },
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 0 },
      valueByKey: {},
      default: {},
    },
  ]);
  state = addEl(state, '字典节点', 'A');
  state = addEl(state, '字典节点', 'B');
  const type = typeOf(state, '字典节点');
  const meta = structuredClone({
    name: type.name,
    primary: type.primary,
    cardFields: type.cardFields,
    fields: type.fields,
  });
  meta.fields[0].valueByKey = { A: enumRef() };
  meta.fields[0].default = { A: 'A' };
  state = documentMod.updateEnumType(state, '字典节点', meta).state;
  state = setVal(state, '字典节点', 'B', '关系', { A: 'A' });

  state = documentMod.renameElement(state, '字典节点', 'A', 'C').state;
  const dict = fieldOf(state, '字典节点', '关系');
  assert.deepEqual(Object.keys(dict.valueByKey), ['C']);
  assert.equal(dict.valueByKey.C.type, 'enum');
  assert.equal(dict.valueByKey.C.enumType, '字典节点');
  assert.deepEqual(dict.default, { C: 'C' });
  assert.deepEqual(valueOf(state, '字典节点', 'B', '关系'), { C: 'C' });
});

check('4d renameElement 跨类型 dict：键引用 + valueByKey 引用覆盖的运行时值与默认值一起迁移', () => {
  let state = blankState();
  state = createType(state, '目标T', []);
  state = addEl(state, '目标T', 'A');
  state = addEl(state, '目标T', 'B');
  state = createType(state, '持有H', [
    {
      name: '关系',
      type: 'dict',
      key: {
        kind: 'enum',
        source: 'reference',
        enumType: '目标T',
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
      },
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 0 },
      valueByKey: { A: { ...schema.makeReferenceEnumSpec('目标T', false), default: '' } },
      default: { A: 'A' },
    },
  ]);
  state = addEl(state, '持有H', 'H');
  state = setVal(state, '持有H', 'H', '关系', { A: 'A' });

  state = documentMod.renameElement(state, '目标T', 'A', 'C').state;
  const dict = fieldOf(state, '持有H', '关系');
  assert.deepEqual(Object.keys(dict.valueByKey), ['C']);
  assert.equal(dict.valueByKey.C.type, 'enum');
  assert.equal(dict.valueByKey.C.enumType, '目标T');
  assert.deepEqual(dict.default, { C: 'C' });
  assert.deepEqual(valueOf(state, '持有H', 'H', '关系'), { C: 'C' });
});

check('5f 主语言切换：同类型自引用 + A↔B 互换，值 / 默认值 / 布局 / 表格均按最终键迁移', () => {
  let state = blankState();
  state = createType(state, '节点', [
    { ...schema.makeReferenceEnumSpec('节点', false), name: '上级', default: '' },
  ]);
  state = addEl(state, '节点', 'A');
  state = addEl(state, '节点', 'B');
  // en-US 名称故意互换：A→B、B→A，必须两阶段改名避免目标名与现有键冲突。
  state = setLabel(state, '节点', 'A', 'en-US', 'B');
  state = setLabel(state, '节点', 'B', 'en-US', 'A');
  state = setVal(state, '节点', 'A', '上级', 'B');
  state = setVal(state, '节点', 'B', '上级', 'A');
  const type = typeOf(state, '节点');
  const meta = structuredClone({
    name: type.name,
    primary: type.primary,
    cardFields: type.cardFields,
    fields: type.fields,
  });
  meta.fields[0].default = 'A';
  state = documentMod.updateEnumType(state, '节点', meta).state;

  const sheetId = state.layout.sheets[0].id;
  state = documentMod.setElementVisible(state, sheetId, { type: '节点', name: 'A' }, true, { x: 1, y: 2 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '节点', name: 'B' }, true, { x: 3, y: 4 }).state;
  const table = documentMod.createTable(state, sheetId, '节点', 0, 0);
  state = table.state;
  assert.deepEqual(state.layout.sheets[0].tables[0].rowOrder, ['A', 'B']);

  const result = documentMod.updateLocalization(state, { sourceLanguage: 'en-US' });
  const next = result.state;
  const node = typeOf(next, '节点');
  assert.deepEqual(node.elementOrder, ['B', 'A']);
  assert.deepEqual(node.elementLabels, {
    B: { 'zh-CN': 'A' },
    A: { 'zh-CN': 'B' },
  });
  // 旧 A（现键 B）的值指向旧 B（现键 A）；旧 B（现键 A）的值指向旧 A（现键 B）。
  assert.equal(valueOf(next, '节点', 'B', '上级'), 'A');
  assert.equal(valueOf(next, '节点', 'A', '上级'), 'B');
  assert.equal(fieldOf(next, '节点', '上级').default, 'B');
  const sheet = next.layout.sheets[0];
  assert.deepEqual(sheet.positions['节点']['B'], { x: 1, y: 2 });
  assert.deepEqual(sheet.positions['节点']['A'], { x: 3, y: 4 });
  assert.deepEqual(sheet.tables[0].rowOrder, ['B', 'A']);
  assert.ok(result.renamed.some((entry) => entry.type === '节点' && entry.from === 'A' && entry.to === 'B'));
  assert.ok(result.renamed.some((entry) => entry.type === '节点' && entry.from === 'B' && entry.to === 'A'));
});

check('5g 主语言切换：同类型 dict 键引用 + valueByKey 引用覆盖保留类型并迁移值 / 默认值', () => {
  let state = blankState();
  const enumRef = () => ({ ...schema.makeReferenceEnumSpec('字典节点', false), default: '' });
  state = createType(state, '字典节点', [
    {
      name: '关系',
      type: 'dict',
      key: {
        kind: 'enum',
        source: 'reference',
        enumType: '字典节点',
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
      },
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 0 },
      valueByKey: {},
      default: {},
    },
  ]);
  state = addEl(state, '字典节点', 'A');
  state = addEl(state, '字典节点', 'B');
  state = setLabel(state, '字典节点', 'A', 'en-US', 'Alpha');
  state = setLabel(state, '字典节点', 'B', 'en-US', 'Beta');
  const type = typeOf(state, '字典节点');
  const meta = structuredClone({
    name: type.name,
    primary: type.primary,
    cardFields: type.cardFields,
    fields: type.fields,
  });
  meta.fields[0].valueByKey = { A: enumRef() };
  meta.fields[0].default = { A: 'A' };
  state = documentMod.updateEnumType(state, '字典节点', meta).state;
  state = setVal(state, '字典节点', 'B', '关系', { A: 'A' });

  const next = documentMod.updateLocalization(state, { sourceLanguage: 'en-US' }).state;
  const dict = fieldOf(next, '字典节点', '关系');
  assert.deepEqual(Object.keys(dict.valueByKey), ['Alpha']);
  assert.equal(dict.valueByKey.Alpha.type, 'enum');
  assert.equal(dict.valueByKey.Alpha.enumType, '字典节点');
  assert.deepEqual(dict.default, { Alpha: 'Alpha' });
  assert.deepEqual(valueOf(next, '字典节点', 'Beta', '关系'), { Alpha: 'Alpha' });
});

check('5h 主语言切换：跨类型 dict 键引用 + valueByKey 引用覆盖保留类型并迁移值 / 默认值', () => {
  let state = blankState();
  state = createType(state, '目标T', []);
  state = addEl(state, '目标T', 'A');
  state = addEl(state, '目标T', 'B');
  state = setLabel(state, '目标T', 'A', 'en-US', 'Alpha');
  state = setLabel(state, '目标T', 'B', 'en-US', 'Beta');
  state = createType(state, '持有H', [
    {
      name: '关系',
      type: 'dict',
      key: {
        kind: 'enum',
        source: 'reference',
        enumType: '目标T',
        options: [],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
      },
      value: { type: 'integer', min: 0, max: 999, step: 1, default: 0 },
      valueByKey: { A: { ...schema.makeReferenceEnumSpec('目标T', false), default: '' } },
      default: { A: 'A' },
    },
  ]);
  state = addEl(state, '持有H', 'H');
  state = setLabel(state, '持有H', 'H', 'en-US', 'H');
  state = setVal(state, '持有H', 'H', '关系', { A: 'A' });

  const next = documentMod.updateLocalization(state, { sourceLanguage: 'en-US' }).state;
  const dict = fieldOf(next, '持有H', '关系');
  assert.deepEqual(Object.keys(dict.valueByKey), ['Alpha']);
  assert.equal(dict.valueByKey.Alpha.type, 'enum');
  assert.equal(dict.valueByKey.Alpha.enumType, '目标T');
  assert.deepEqual(dict.default, { Alpha: 'Alpha' });
  assert.deepEqual(valueOf(next, '持有H', 'H', '关系'), { Alpha: 'Alpha' });
});

/* ── 5. 主语言切换迁移 ───────────────────────────────────── */

check('5a 主语言切换成功：元素键 / 引用值（含多语言、数组、字典）/ 默认值 / 布局 / 表格迁移，标签保留旧名', () => {
  let state = makeBaseState();
  const sheetId = state.layout.sheets[0].id;
  state = documentMod.setElementVisible(state, sheetId, { type: '物品X', name: '旧物' }, true, { x: 10, y: 20 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '类别', name: '甲' }, true, { x: 30, y: 40 }).state;
  const table = documentMod.createTable(state, sheetId, '类别', 5, 5);
  state = table.state;
  assert.deepEqual(state.layout.sheets[0].tables[0].rowOrder, ['甲', '乙']);

  const before = state;
  const result = documentMod.updateLocalization(state, { sourceLanguage: 'en-US' });
  const next = result.state;
  assert.equal(next.doc.localization.sourceLanguage, 'en-US');
  assert.equal(next.doc.localization.displayLanguage, 'zh-CN');
  assert.deepEqual(next.doc.localization.languages, ['zh-CN', 'en-US']);

  // 元素键迁移
  const category = typeOf(next, '类别');
  const item = typeOf(next, '物品X');
  assert.deepEqual(category.elementOrder, ['Alpha', 'Beta']);
  assert.deepEqual(Object.keys(category.elements).sort(), ['Alpha', 'Beta']);
  assert.deepEqual(item.elementOrder, ['Old Item']);
  // 旧主语言名称成为旧主语言译文；新主语言译文移除
  assert.deepEqual(category.elementLabels, {
    Alpha: { 'zh-CN': '甲' },
    Beta: { 'zh-CN': '乙' },
  });
  assert.deepEqual(item.elementLabels, { 'Old Item': { 'zh-CN': '旧物' } });

  // 引用值 / 默认值 / 多语言值 / 数组 / 字典全部迁移
  assert.equal(valueOf(next, '物品X', 'Old Item', '主类'), 'Alpha');
  assert.deepEqual(valueOf(next, '物品X', 'Old Item', '多类'), ['Alpha', 'Beta']);
  assert.deepEqual(valueOf(next, '物品X', 'Old Item', '类数组'), [['Alpha'], ['Beta', 'Alpha']]);
  assert.deepEqual(valueOf(next, '物品X', 'Old Item', '类字典'), { Alpha: 1, Beta: 2 });
  assert.deepEqual(valueOf(next, '物品X', 'Old Item', '主类本地'), { 'zh-CN': 'Alpha', 'en-US': 'Beta' });
  assert.equal(fieldOf(next, '物品X', '主类').default, 'Alpha');
  assert.deepEqual(fieldOf(next, '物品X', '多类').default, ['Alpha', 'Beta']);
  assert.equal(fieldOf(next, '类别', '代表物品').default, 'Old Item');
  assert.equal(valueOf(next, '类别', 'Alpha', '代表物品'), 'Old Item');

  // 布局 / 显示 / 表格
  const sheet = next.layout.sheets[0];
  assert.ok(sheet.visible['物品X'].includes('Old Item'));
  assert.ok(sheet.visible['类别'].includes('Alpha'));
  assert.deepEqual(sheet.positions['物品X']['Old Item'], { x: 10, y: 20 });
  assert.deepEqual(sheet.positions['类别']['Alpha'], { x: 30, y: 40 });
  assert.deepEqual(sheet.tables[0].rowOrder, ['Alpha', 'Beta']);

  // 改名映射与显示
  assert.ok(result.renamed.some((entry) => entry.type === '类别' && entry.from === '甲' && entry.to === 'Alpha'));
  assert.ok(result.renamed.some((entry) => entry.type === '物品X' && entry.from === '旧物' && entry.to === 'Old Item'));
  assert.equal(schema.elementLabelFor(next.doc, '类别', 'Alpha', 'zh-CN'), '甲');
  assert.equal(schema.elementLabelFor(next.doc, '类别', 'Alpha', 'en-US'), 'Alpha');
  // 原快照不被就地修改
  assert.equal(before.doc.localization.sourceLanguage, 'zh-CN');
  assert.deepEqual(typeOf(before, '类别').elementOrder, ['甲', '乙']);
});

check('5b 主语言切换成功且移除旧主语言：不保留旧主语言译文，旧源不再是语言', () => {
  let state = makeBaseState();
  const result = documentMod.updateLocalization(state, {
    languages: ['en-US'],
    displayLanguage: 'en-US',
    sourceLanguage: 'en-US',
  });
  const next = result.state;
  assert.deepEqual(next.doc.localization, {
    languages: ['en-US'],
    displayLanguage: 'en-US',
    sourceLanguage: 'en-US',
  });
  assert.equal('elementLabels' in typeOf(next, '类别'), false);
  assert.deepEqual(typeOf(next, '类别').elementOrder, ['Alpha', 'Beta']);
});

check('5c 切换拒绝：缺失 / 非法 / 重名译文（错误包含类型与数量），原状态不变', () => {
  let missing = setLabel(makeBaseState(), '类别', '乙', 'en-US', '');
  expectThrows(
    () => documentMod.updateLocalization(missing, { sourceLanguage: 'en-US' }),
    /类型「类别」有 1 个元素缺少有效的「en-US」名称，不能切换主语言/,
  );
  assert.equal(missing.doc.localization.sourceLanguage, 'zh-CN');

  let illegal = makeBaseState();
  // 直接构造超长非法译文（绕过写入校验）
  const illegalDoc = structuredClone(illegal.doc);
  const illegalCategory = schema.getType(illegalDoc, '类别');
  illegalCategory.elementLabels['乙']['en-US'] = 'x'.repeat(61);
  illegal = { ...illegal, doc: illegalDoc };
  expectThrows(
    () => documentMod.updateLocalization(illegal, { sourceLanguage: 'en-US' }),
    /类型「类别」有 1 个元素缺少有效的「en-US」名称/,
  );

  let duplicate = setLabel(makeBaseState(), '类别', '乙', 'en-US', 'Alpha');
  expectThrows(
    () => documentMod.updateLocalization(duplicate, { sourceLanguage: 'en-US' }),
    /类型「类别」在语言「en-US」下有 1 组重复的元素名称，不能切换主语言/,
  );

  let reserved = setLabel(makeBaseState(), '类别', '乙', 'en-US', '__proto__');
  expectThrows(
    () => documentMod.updateLocalization(reserved, { sourceLanguage: 'en-US' }),
    /类型「类别」有 1 个元素缺少有效的「en-US」名称/,
  );
});

check('5d 移除当前主语言未显式给新主语言被拒绝；显式新主语言可移除；显式新主语言不在列表会补入', () => {
  const state = makeBaseState();
  expectThrows(
    () => documentMod.updateLocalization(state, { languages: ['en-US'], displayLanguage: 'en-US' }),
    /不能从支持的数据语言中移除当前主语言，请先切换主语言/,
  );
  // 当前主语言仍在列表时正常，不触发迁移
  const keep = documentMod.updateLocalization(state, { languages: ['zh-CN'], displayLanguage: 'zh-CN' }).state;
  assert.deepEqual(keep.doc.localization.languages, ['zh-CN']);
  assert.equal(keep.doc.localization.sourceLanguage, 'zh-CN');
  assert.deepEqual(typeOf(keep, '类别').elementOrder, ['甲', '乙']);

  // 无元素的工程：主语言不在 languages 时显式新主语言补入
  let empty = blankState();
  empty = documentMod.updateLocalization(empty, {
    languages: ['zh-CN'],
    displayLanguage: 'zh-CN',
    sourceLanguage: 'en-US',
  }).state;
  assert.deepEqual(empty.doc.localization.languages, ['zh-CN', 'en-US']);
  assert.equal(empty.doc.localization.sourceLanguage, 'en-US');
});

check('5e 无元素时直接切换主语言，仅规范化', () => {
  const empty = blankState();
  const next = documentMod.updateLocalization(empty, { sourceLanguage: 'en-US' }).state;
  assert.equal(next.doc.localization.sourceLanguage, 'en-US');
  assert.deepEqual(next.doc.localization.languages, ['zh-CN', 'en-US']);
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n主语言与元素名称译文 · 模型回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (process.exitCode === undefined && failed.length > 0) process.exitCode = 1;
if (failed.length > 0) process.exitCode = 1;
