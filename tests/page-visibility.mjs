#!/usr/bin/env node
/**
 * 页级类型显隐（SheetMeta.hiddenTypes）与内置分类字段迁移回归。
 *
 * 运行：node tests/page-visibility.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const typesMod = await jiti.import('../src/loom/types.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');
const sampleMod = await jiti.import('../src/loom/sample.ts');
const { EditorController } = await jiti.import('../src/application/editorController.ts');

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
function throws(fn, pattern) {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, '应抛出错误');
  if (pattern) assert.match(String(thrown.message || thrown), pattern);
  return thrown;
}
const clone = (value) => structuredClone(value);
const exportOf = (state) => serializeMod.exportProject(state, serializeMod.buildInitialView(state.layout));
const fileOf = (state) => JSON.stringify(exportOf(state));
const sheetOf = (state, index = 0) => state.layout.sheets[index];
const blank = () => documentMod.createBlankEditorSnapshot();

const LEGACY_BUILTIN_FIELD = { 物品: '物品类型', 配方: '配方类型', 建筑: '建筑类型' };

/** 把当前新格式导出文件改造成旧格式（旧字段名 + schema.card，无 hiddenTypes）。 */
function toLegacyFile(sourceFile, cardByType, options = {}) {
  const file = clone(sourceFile);
  for (const [typeName, legacyName] of Object.entries(LEGACY_BUILTIN_FIELD)) {
    const meta = file.editor.schema[typeName];
    if (!meta) continue;
    for (const field of meta.fields ?? []) {
      if (field.name === '类型') field.name = legacyName;
    }
    meta.cardFields = (meta.cardFields ?? []).map((name) => (name === '类型' ? legacyName : name));
    for (const values of Object.values(file.types[typeName] ?? {})) {
      if (Object.prototype.hasOwnProperty.call(values, '类型')) {
        values[legacyName] = values['类型'];
        delete values['类型'];
      }
    }
    for (const sheet of file.editor.sheets ?? []) {
      for (const table of sheet.tables ?? []) {
        if (table.enumType !== typeName) continue;
        for (const key of ['columnOrder', 'hiddenColumns']) {
          if (Array.isArray(table[key])) {
            table[key] = table[key].map((name) => (name === '类型' ? legacyName : name));
          }
        }
        if (table.columnWidths && Object.prototype.hasOwnProperty.call(table.columnWidths, '类型')) {
          const widths = {};
          for (const [key, value] of Object.entries(table.columnWidths)) {
            widths[key === '类型' ? legacyName : key] = value;
          }
          table.columnWidths = widths;
        }
      }
    }
  }
  for (const [typeName, meta] of Object.entries(file.editor.schema)) {
    if (Object.prototype.hasOwnProperty.call(cardByType, typeName)) meta.card = cardByType[typeName];
    else if (options.defaultCard !== undefined) meta.card = options.defaultCard;
  }
  for (const sheet of file.editor.sheets ?? []) delete sheet.hiddenTypes;
  return file;
}

function itemTypes(state) {
  return schema.getType(state.doc, '物品').fields.map((field) => field.name);
}

/* ═══════════════════════════════════════════════════════════════
 * 1. 空白契约与导出结构
 * ═══════════════════════════════════════════════════════════════ */

check('1 空白工程：内置字段名为「类型」、EnumType 无 card、SheetMeta.hiddenTypes=[]，导出无 schema.card', () => {
  const state = blank();
  assert.deepEqual(
    state.doc.types.map((type) => [type.name, type.fields.map((field) => field.name)]),
    [
      ['物品', ['类型']],
      ['配方', ['类型', '生产建筑', '每批耗时', '原料', '产物']],
      ['建筑', ['类型']],
    ],
  );
  for (const type of state.doc.types) {
    assert.equal(Object.prototype.hasOwnProperty.call(type, 'card'), false);
  }
  assert.deepEqual(sheetOf(state).hiddenTypes, []);
  const file = exportOf(state);
  for (const meta of Object.values(file.editor.schema)) {
    assert.equal(Object.prototype.hasOwnProperty.call(meta, 'card'), false, '新格式 schema 不写 card');
  }
  assert.deepEqual(file.editor.sheets[0].hiddenTypes, [], '空 hiddenTypes 也要写出');
  assert.deepEqual(Object.keys(file.types['物品']), []);
  const sample = exportOf(sampleMod.createSampleProject().snapshot);
  assert.deepEqual(Object.keys(sample.types['物品']).slice(0, 1), ['铁矿石']);
  assert.deepEqual(Object.keys(sample.types['物品']['铁矿石']), ['类型', '特性']);
  assert.equal(Object.keys(sample.types['物品']['铁矿石']).includes('物品类型'), false);
});

/* ═══════════════════════════════════════════════════════════════
 * 2. 页级显隐生命周期
 * ═══════════════════════════════════════════════════════════════ */

check('2a setTypeVisible：参数校验 / no-op 同一 state / 只改当前页 / 保留 visible、positions、tables；hide→show 恢复', () => {
  let state = blank();
  const sheetId = sheetOf(state).id;
  state = documentMod.addElement(state, '物品', '铁矿石').state;
  state = documentMod.addElement(state, '物品', '铜矿石').state;
  state = documentMod.setElementVisible(state, sheetId, { type: '物品', name: '铁矿石' }, true, { x: 12, y: 34 }).state;
  state = documentMod.setElementVisible(state, sheetId, { type: '物品', name: '铜矿石' }, true, { x: 56, y: 78 }).state;
  state = documentMod.createTable(state, sheetId, '物品', 100, 200).state;
  const before = sheetOf(state);
  const beforeVisible = clone(before.visible);
  const beforePositions = clone(before.positions);
  const beforeTables = clone(before.tables);
  const refsBefore = geometryMod.visibleElementRefs(state.doc, before);
  assert.equal(refsBefore.length, 2);

  const hidden = documentMod.setTypeVisible(state, sheetId, '物品', false).state;
  assert.deepEqual(sheetOf(hidden).hiddenTypes, ['物品']);
  assert.deepEqual(sheetOf(hidden).visible, beforeVisible);
  assert.deepEqual(sheetOf(hidden).positions, beforePositions);
  assert.deepEqual(sheetOf(hidden).tables, beforeTables);
  assert.equal(geometryMod.visibleElementRefs(hidden.doc, sheetOf(hidden)).length, 0);
  // no-op 返回同一 state。
  assert.equal(documentMod.setTypeVisible(hidden, sheetId, '物品', false).state, hidden);
  const shown = documentMod.setTypeVisible(hidden, sheetId, '物品', true).state;
  assert.equal(documentMod.setTypeVisible(shown, sheetId, '物品', true).state, shown);
  assert.deepEqual(sheetOf(shown).hiddenTypes, []);
  assert.deepEqual(sheetOf(shown).positions, beforePositions);
  assert.deepEqual(sheetOf(shown).visible, beforeVisible);
  assert.deepEqual(
    geometryMod.visibleElementRefs(shown.doc, sheetOf(shown)).map((ref) => ref.name),
    ['铁矿石', '铜矿石'],
  );
  throws(() => documentMod.setTypeVisible(state, '缺少的页', '物品', false), /标签页不存在/);
  throws(() => documentMod.setTypeVisible(state, sheetId, '不存在类型', false), /选择类型「不存在类型」不存在/);
});

check('2b addSheet 不继承隐藏；新页/旧页 hiddenTypes 相互独立', () => {
  let state = blank();
  const first = sheetOf(state).id;
  state = documentMod.setTypeVisible(state, first, '配方', false).state;
  const added = documentMod.addSheet(state);
  assert.deepEqual(sheetOf(added.state, 1).hiddenTypes, []);
  assert.deepEqual(sheetOf(added.state, 0).hiddenTypes, ['配方']);
  const second = added.sheetId;
  let next = documentMod.setTypeVisible(added.state, second, '物品', false).state;
  assert.deepEqual(sheetOf(next, 0).hiddenTypes, ['配方']);
  assert.deepEqual(sheetOf(next, 1).hiddenTypes, ['物品']);
  next = documentMod.setTypeVisible(next, first, '配方', true).state;
  assert.deepEqual(sheetOf(next, 0).hiddenTypes, []);
  assert.deepEqual(sheetOf(next, 1).hiddenTypes, ['物品']);
});

check('2c duplicateElements：隐藏类型下复制不改 hiddenTypes；副本进 visible 但保持隐藏，重新显示后按 visible 位置出现', () => {
  let state = blank();
  const sheetId = sheetOf(state).id;
  state = documentMod.addElement(state, '物品', '铁矿石').state;
  state = documentMod.setElementVisible(state, sheetId, { type: '物品', name: '铁矿石' }, true, { x: 10, y: 20 }).state;
  state = documentMod.addSheet(state).state;
  const added = documentMod.addSheet(state);
  state = added.state; // 三页：仅第一页可见铁矿石
  state = documentMod.setTypeVisible(state, sheetId, '物品', false).state;
  const snapshotBefore = sheetOf(state);
  const dup = documentMod.duplicateElements(state, sheetId, [{ type: '物品', name: '铁矿石' }]);
  const next = dup.state;
  const nextSheet = sheetOf(next);
  const copyRef = dup.created[0];
  assert.equal(nextSheet.hiddenTypes.includes('物品'), true, 'hiddenTypes 不变（物品仍隐藏）');
  assert.deepEqual(nextSheet.hiddenTypes, snapshotBefore.hiddenTypes);
  assert.equal(nextSheet.visible['物品'].includes(copyRef.name), true, '副本写入元素级 visible');
  assert.ok(nextSheet.positions['物品'][copyRef.name], '副本有位置');
  assert.equal(geometryMod.visibleElementRefs(next.doc, nextSheet).length, 0, '类型隐藏时副本不显示');
  assert.deepEqual(sheetOf(next, 1).visible['物品'] ?? [], [], '其它页不因本页复制而变化');
  const shown = documentMod.setTypeVisible(next, sheetId, '物品', true).state;
  assert.deepEqual(
    geometryMod.visibleElementRefs(shown.doc, sheetOf(shown)).map((ref) => ref.name),
    ['铁矿石', copyRef.name],
  );
});

check('2d 类型重命名同步所有页 hiddenTypes（含目标名残留去重）；删除类型清理所有页；重建同名不隐藏', () => {
  let state = blank();
  const meta = { name: '旧类', primary: false, cardFields: [], fields: [] };
  state = documentMod.createEnumType(state, meta).state;
  const first = sheetOf(state).id;
  const added = documentMod.addSheet(state);
  state = added.state;
  const secondId = added.sheetId;
  state = documentMod.setTypeVisible(state, first, '旧类', false).state;
  state = documentMod.setTypeVisible(state, secondId, '旧类', false).state;
  // 目标名残留在 hiddenTypes：重命名后应去重。
  state = {
    ...state,
    layout: {
      ...state.layout,
      sheets: state.layout.sheets.map((sheet) =>
        sheet.id === first ? { ...sheet, hiddenTypes: [...sheet.hiddenTypes, '新类'] } : sheet,
      ),
    },
  };
  const type = schema.getType(state.doc, '旧类');
  state = documentMod.updateEnumType(state, '旧类', {
    name: '新类',
    primary: type.primary,
    cardFields: [...type.cardFields],
    fields: copyFields(type.fields),
  }).state;
  assert.deepEqual(sheetOf(state, 0).hiddenTypes, ['新类']);
  assert.deepEqual(sheetOf(state, 1).hiddenTypes, ['新类']);
  const deleted = documentMod.deleteEnumType(state, '新类').state;
  for (const sheet of deleted.layout.sheets) assert.deepEqual(sheet.hiddenTypes, []);
  const recreated = documentMod.createEnumType(deleted, { name: '新类', primary: false, cardFields: [], fields: [] }).state;
  for (const sheet of recreated.layout.sheets) assert.deepEqual(sheet.hiddenTypes, [], '重建同名类型默认显示');
});
function copyFields(fields) {
  return clone(fields);
}

check('2e 撤销 / 重做还原页级显隐（仅改当前页）', () => {
  const base = blank();
  const added = documentMod.addSheet(base);
  const seed = added.state;
  const editor = new EditorController(seed);
  const sheetId = sheetOf(seed).id;
  const secondId = added.sheetId;
  assert.equal(editor.runMutation((prev) => documentMod.setTypeVisible(prev, sheetId, '配方', false)), true);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 0).hiddenTypes, ['配方']);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 1).hiddenTypes, []);
  assert.equal(editor.runMutation((prev) => documentMod.setTypeVisible(prev, secondId, '建筑', false)), true);
  assert.equal(editor.undo(), true);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 1).hiddenTypes, []);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 0).hiddenTypes, ['配方']);
  assert.equal(editor.undo(), true);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 0).hiddenTypes, []);
  assert.equal(editor.redo(), true);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 0).hiddenTypes, ['配方']);
  assert.equal(editor.redo(), true);
  assert.deepEqual(sheetOf(editor.getSnapshot(), 1).hiddenTypes, ['建筑']);
});

/* ═══════════════════════════════════════════════════════════════
 * 3. 导出 / 解析往返与校验
 * ═══════════════════════════════════════════════════════════════ */

check('3a hiddenTypes 顺序稳定：多页隐藏多类型、重排类型顺序后 export→parse→export 字节一致', () => {
  let state = blank();
  const first = sheetOf(state).id;
  state = documentMod.createEnumType(state, { name: '甲', primary: false, cardFields: [], fields: [] }).state;
  state = documentMod.createEnumType(state, { name: '乙', primary: false, cardFields: [], fields: [] }).state;
  state = documentMod.setTypeVisible(state, first, '乙', false).state;
  state = documentMod.setTypeVisible(state, first, '甲', false).state;
  const added = documentMod.addSheet(state);
  state = documentMod.setTypeVisible(added.state, added.sheetId, '配方', false).state;
  assert.deepEqual(sheetOf(state, 0).hiddenTypes, ['乙', '甲']);
  assert.deepEqual(sheetOf(state, 1).hiddenTypes, ['配方']);
  const file1 = fileOf(state);
  const parsed1 = serializeMod.parseProject(JSON.parse(file1));
  assert.deepEqual(sheetOf(parsed1.snapshot, 0).hiddenTypes, ['乙', '甲'], '保留操作顺序而非按 types 重排');
  const file2 = JSON.stringify(serializeMod.exportProject(parsed1.snapshot, parsed1.view));
  assert.equal(file2, file1, '首次往返字节一致');
  // 重排类型顺序后，hiddenTypes 仍按原顺序保留，往返一致。
  const reordered = documentMod.reorderTypes(parsed1.snapshot, ['乙', '物品', '配方', '建筑', '甲']);
  const file3 = fileOf(reordered);
  const parsed3 = serializeMod.parseProject(JSON.parse(file3));
  assert.deepEqual(sheetOf(parsed3.snapshot, 0).hiddenTypes, ['乙', '甲']);
  assert.equal(JSON.stringify(serializeMod.exportProject(parsed3.snapshot, parsed3.view)), file3);
});

check('3b hiddenTypes 校验：非数组 / 含数字拒绝；未知类型与重复项被 reconcile 清理', () => {
  let state = blank();
  const first = sheetOf(state).id;
  state = documentMod.setTypeVisible(state, first, '物品', false).state;
  const file = exportOf(state);
  const badArray = clone(file);
  badArray.editor.sheets[0].hiddenTypes = '物品';
  throws(() => serializeMod.parseProject(badArray), /hiddenTypes 必须是名称数组/);
  const badNumber = clone(file);
  badNumber.editor.sheets[0].hiddenTypes = [1];
  throws(() => serializeMod.parseProject(badNumber), /hiddenTypes第 1 项必须是字符串/);
  const unknown = clone(file);
  unknown.editor.sheets[0].hiddenTypes = ['不存在', '物品', '物品'];
  const parsed = serializeMod.parseProject(unknown);
  assert.deepEqual(sheetOf(parsed.snapshot, 0).hiddenTypes, ['物品']);
  const cleaned = JSON.parse(JSON.stringify(unknown));
  cleaned.types['物品'] = { 铁矿: { 类型: '矿物' } };
  cleaned.editor.schema['物品'].fields = [{ name: '类型', type: 'enum', source: 'inline', enumType: '', multiple: false, options: ['矿物'], autoExtend: false, allowCycle: true, direction: 'out', default: '矿物' }];
  cleaned.editor.schema['物品'].cardFields = ['类型'];
  cleaned.editor.sheets[0].visible = { 物品: ['铁矿'] };
  cleaned.editor.sheets[0].positions = { 物品: { 铁矿: { x: 1, y: 2 } } };
  const parsedClean = serializeMod.parseProject(cleaned);
  assert.deepEqual(sheetOf(parsedClean.snapshot, 0).hiddenTypes, ['物品']);
  assert.equal(valOf(parsedClean.snapshot.doc, '物品', '铁矿', '类型'), '矿物');
});
function valOf(doc, typeName, name, field) {
  return schema.getElement(doc, { type: typeName, name }).values[field];
}

/* ═══════════════════════════════════════════════════════════════
 * 4. 旧 card 回填与布局保留
 * ═══════════════════════════════════════════════════════════════ */

check('4a 旧 card 回填：card:false 自定义类型在所有旧页 hidden；card:true 不 hidden；已有 hiddenTypes 优先；新页 []', () => {
  let state = blank();
  const first = sheetOf(state).id;
  state = documentMod.createEnumType(state, { name: '数据', primary: false, cardFields: [], fields: [] }).state;
  state = documentMod.addElement(state, '物品', '铁矿石').state;
  state = documentMod.addElement(state, '数据', '条目').state;
  state = documentMod.setElementVisible(state, first, { type: '物品', name: '铁矿石' }, true, { x: 10, y: 20 }).state;
  state = documentMod.setElementVisible(state, first, { type: '数据', name: '条目' }, true, { x: 30, y: 40 }).state;
  state = documentMod.addSheet(state).state;
  const second = sheetOf(state, 1).id;
  state = documentMod.setElementVisible(state, second, { type: '数据', name: '条目' }, true, { x: 50, y: 60 }).state;
  state = documentMod.createTable(state, first, '物品', 100, 200).state;
  const oldFile = toLegacyFile(exportOf(state), { 物品: true, 配方: true, 建筑: true, 数据: false });
  // 让内置「建筑」缺省 card 键（旧行为内置缺省 true），自定义「配方」也是 true。
  delete oldFile.editor.schema['建筑'].card;
  const parsed = serializeMod.parseProject(oldFile);
  assert.deepEqual(sheetOf(parsed.snapshot, 0).hiddenTypes, ['数据']);
  assert.deepEqual(sheetOf(parsed.snapshot, 1).hiddenTypes, ['数据']);
  assert.equal(geometryMod.visibleElementRefs(parsed.snapshot.doc, sheetOf(parsed.snapshot, 0)).some((ref) => ref.type === '数据'), false);
  assert.deepEqual(sheetOf(parsed.snapshot, 0).positions['物品'], { 铁矿石: { x: 10, y: 20 } });
  assert.deepEqual(sheetOf(parsed.snapshot, 0).positions['数据'], { 条目: { x: 30, y: 40 } });
  assert.deepEqual(sheetOf(parsed.snapshot, 1).positions['数据'], { 条目: { x: 50, y: 60 } });
  assert.equal(sheetOf(parsed.snapshot, 0).tables.length, 1);
  assert.equal(sheetOf(parsed.snapshot, 0).tables[0].x, 100);
  // 旧格式里显式 hiddenTypes 优先于 card 回填。
  const explicit = clone(oldFile);
  explicit.editor.sheets[0].hiddenTypes = ['配方'];
  explicit.editor.sheets[1].hiddenTypes = [];
  const parsedExplicit = serializeMod.parseProject(explicit);
  assert.deepEqual(sheetOf(parsedExplicit.snapshot, 0).hiddenTypes, ['配方']);
  assert.deepEqual(sheetOf(parsedExplicit.snapshot, 1).hiddenTypes, []);
  // 新页不继承旧 card=false。
  const added = documentMod.addSheet(parsed.snapshot);
  assert.deepEqual(sheetOf(added.state, 2).hiddenTypes, []);
  // 再次导出不写 card；再次导入不改变 hiddenTypes。
  const reFile = exportOf(parsed.snapshot);
  for (const meta of Object.values(reFile.editor.schema)) {
    assert.equal(Object.prototype.hasOwnProperty.call(meta, 'card'), false);
  }
  const reparsed = serializeMod.parseProject(JSON.parse(JSON.stringify(reFile)));
  assert.deepEqual(sheetOf(reparsed.snapshot, 0).hiddenTypes, ['数据']);
  assert.deepEqual(sheetOf(reparsed.snapshot, 1).hiddenTypes, ['数据']);
});

check('4b 旧格式缺 card 的内置类默认 true、缺 card 的自定义类型默认 false', () => {
  let state = blank();
  state = documentMod.createEnumType(state, { name: '数据', primary: false, cardFields: [], fields: [] }).state;
  const oldFile = toLegacyFile(exportOf(state), { 物品: true, 配方: true, 建筑: true, 数据: false });
  delete oldFile.editor.schema['物品'].card; // 内置缺省 → 显示
  delete oldFile.editor.schema['数据'].card; // 自定义缺省 → 隐藏
  const parsed = serializeMod.parseProject(oldFile);
  assert.deepEqual(sheetOf(parsed.snapshot, 0).hiddenTypes, ['数据']);
});

/* ═══════════════════════════════════════════════════════════════
 * 5. 分类字段迁移
 * ═══════════════════════════════════════════════════════════════ */

check('5a 示例工程旧格式：三内置字段迁为「类型」，options/default/元素值/cardFields/表格列与列宽全保留；再次导入不二次改名', () => {
  const sample = sampleMod.createSampleProject();
  const newFile = serializeMod.exportProject(sample.snapshot, sample.view);
  const oldFile = toLegacyFile(newFile, { 物品: true, 配方: true, 建筑: true, 科技: true });
  // 表格列旧名 + 隐藏列 + 覆盖列宽（配方矩阵）。
  const matrix = oldFile.editor.sheets.find((sheet) => sheet.name === '配方矩阵');
  const table = matrix.tables[0];
  assert.equal(table.columnOrder[0], '配方类型');
  table.hiddenColumns = ['配方类型'];
  table.columnWidths = { 配方类型: 180, 每批耗时: 144 };
  const parsed = serializeMod.parseProject(oldFile);
  const doc = parsed.snapshot.doc;
  for (const typeName of ['物品', '配方', '建筑']) {
    assert.equal(doc.types.find((type) => type.name === typeName).fields[0].name, '类型');
    assert.equal(schema.getType(doc, `${typeName}类型`), undefined);
    assert.equal(doc.types.some((type) => type.name === `${typeName}类型`), false);
  }
  assert.deepEqual(schema.getType(doc, '物品').fields.map((field) => field.name), ['类型', '特性']);
  assert.deepEqual(schema.getType(doc, '配方').fields.map((field) => field.name), ['类型', '生产建筑', '每批耗时', '原料', '产物', '优先级', '所需科技']);
  assert.deepEqual(schema.getType(doc, '物品').cardFields, ['类型']);
  assert.deepEqual(schema.getType(doc, '配方').cardFields, ['类型', '生产建筑', '每批耗时']);
  assert.deepEqual(schema.getType(doc, '建筑').cardFields, ['类型']);
  assert.deepEqual(schema.getField(schema.getType(doc, '物品'), '类型').options, ['矿物', '金属', '零件', '产品']);
  assert.deepEqual(schema.getField(schema.getType(doc, '配方'), '类型').options, ['采集', '冶炼', '加工', '装配']);
  assert.deepEqual(schema.getField(schema.getType(doc, '建筑'), '类型').options, ['采集设施', '生产设施']);
  assert.equal(schema.getField(schema.getType(doc, '物品'), '类型').default, '');
  assert.equal(valOf(doc, '物品', '铁矿石', '类型'), '矿物');
  assert.equal(valOf(doc, '物品', '机械组件', '类型'), '产品');
  assert.equal(valOf(doc, '配方', '机械组件装配', '类型'), '装配');
  assert.equal(valOf(doc, '建筑', '装配中心', '类型'), '生产设施');
  assert.deepEqual(valOf(doc, '配方', '机械组件装配', '原料'), { 钢锭: 2, 齿轮: 1, 电路板: 1 });
  const parsedTable = parsed.snapshot.layout.sheets.find((sheet) => sheet.name === '配方矩阵').tables[0];
  assert.deepEqual(parsedTable.columnOrder, ['类型', '生产建筑', '每批耗时', '原料', '产物', '优先级', '所需科技']);
  assert.deepEqual(parsedTable.hiddenColumns, ['类型']);
  assert.deepEqual(parsedTable.columnWidths, { 类型: 180, 每批耗时: 144 });
  assert.equal(parsedTable.rowOrder.includes('机械组件装配'), true);
  // 导出不再含旧字段名；再次导入字节一致（无二次改名）。
  const fileA = JSON.stringify(serializeMod.exportProject(parsed.snapshot, parsed.view));
  assert.equal(fileA.includes('物品类型'), false);
  assert.equal(fileA.includes('配方类型'), false);
  assert.equal(fileA.includes('建筑类型'), false);
  const parsedAgain = serializeMod.parseProject(JSON.parse(fileA));
  assert.equal(JSON.stringify(serializeMod.exportProject(parsedAgain.snapshot, parsedAgain.view)), fileA);
});

function collisionOldFile() {
  const state = blank();
  const file = exportOf(state);
  const itemMeta = file.editor.schema['物品'];
  itemMeta.card = true;
  itemMeta.cardFields = ['物品类型', '类型', '类型 2'];
  itemMeta.fields = [
    { name: '物品类型', type: 'enum', source: 'inline', enumType: '', multiple: false, options: ['矿物', '金属'], autoExtend: false, allowCycle: true, direction: 'out', default: '矿物' },
    { name: '类型', type: 'string', multiline: false, maxLength: 60, default: '默认文本' },
    { name: '类型 2', type: 'integer', min: 0, max: 10, step: 1, default: 2 },
  ];
  file.types['物品'] = {
    铁矿: { 物品类型: '矿物', 类型: '备注甲', '类型 2': 3 },
    铜矿: { 物品类型: '金属', 类型: '备注乙', '类型 2': 4 },
  };
  file.editor.order.elements = file.editor.order.elements.map((entry) =>
    entry.type === '物品' ? { ...entry, names: ['铁矿', '铜矿'] } : entry,
  );
  const sheet = file.editor.sheets[0];
  delete sheet.hiddenTypes;
  sheet.visible = { 物品: ['铁矿', '铜矿'] };
  sheet.positions = { 物品: { 铁矿: { x: 10, y: 20 }, 铜矿: { x: 30, y: 40 } } };
  sheet.tables = [
    {
      id: 't_collision',
      enumType: '物品',
      columnOrder: ['物品类型', '类型', '类型 2'],
      hiddenColumns: ['类型'],
      rowOrder: ['铁矿', '铜矿'],
      hiddenRows: [],
      columnWidths: { 物品类型: 170, 类型: 150, '类型 2': 110 },
      x: 100,
      y: 200,
    },
  ];
  for (const key of ['配方', '建筑']) {
    delete file.editor.schema[key].card;
    for (const meta of [file.editor.schema[key]]) {
      for (const field of meta.fields) if (field.name === '类型') field.name = `${key}类型`;
    }
  }
  file.editor.schema['配方'].fields[0].name = '配方类型';
  file.editor.schema['建筑'].fields[0].name = '建筑类型';
  return file;
}

check('5b 同名冲突：旧分类「物品类型」+ 用户「类型」「类型 2」并存时三条字段/值/cardFields/列宽全部保留，无覆盖', () => {
  const parsed = serializeMod.parseProject(collisionOldFile());
  const doc = parsed.snapshot.doc;
  const item = schema.getType(doc, '物品');
  assert.deepEqual(item.fields.map((field) => field.name), ['类型', '类型 3', '类型 2']);
  const [kind, textField, numberField] = item.fields;
  assert.equal(kind.type, 'enum');
  assert.equal(kind.source, 'inline');
  assert.equal(kind.multiple, false);
  assert.equal(kind.required, true);
  assert.deepEqual(kind.options, ['矿物', '金属']);
  assert.equal(kind.default, '矿物');
  assert.equal(numberField.type, 'integer');
  assert.equal(numberField.default, 2);
  assert.equal(textField.type, 'string');
  assert.equal(textField.default, '默认文本');
  assert.equal(valOf(doc, '物品', '铁矿', '类型'), '矿物');
  assert.equal(valOf(doc, '物品', '铜矿', '类型'), '金属');
  assert.equal(
    schema.formatFieldValue(textField, valOf(doc, '物品', '铁矿', '类型 3'), doc),
    '备注甲',
  );
  assert.equal(
    schema.formatFieldValue(textField, valOf(doc, '物品', '铜矿', '类型 3'), doc),
    '备注乙',
  );
  assert.equal(valOf(doc, '物品', '铁矿', '类型 2'), 3);
  assert.equal(valOf(doc, '物品', '铜矿', '类型 2'), 4);
  assert.deepEqual(item.cardFields, ['类型', '类型 3', '类型 2']);
  const sheet = sheetOf(parsed.snapshot);
  assert.deepEqual(sheet.visible['物品'], ['铁矿', '铜矿']);
  assert.deepEqual(sheet.positions['物品'], { 铁矿: { x: 10, y: 20 }, 铜矿: { x: 30, y: 40 } });
  const table = sheet.tables[0];
  assert.deepEqual(table.columnOrder, ['类型', '类型 3', '类型 2']);
  assert.deepEqual(table.hiddenColumns, ['类型 3']);
  assert.deepEqual(table.columnWidths, { 类型: 170, '类型 3': 150, '类型 2': 110 });
  // 再次导出/导入不二次改名、字节稳定。
  const fileA = JSON.stringify(serializeMod.exportProject(parsed.snapshot, parsed.view));
  assert.equal(fileA.includes('物品类型'), false);
  const again = serializeMod.parseProject(JSON.parse(fileA));
  assert.deepEqual(schema.getType(again.snapshot.doc, '物品').fields.map((field) => field.name), ['类型', '类型 3', '类型 2']);
  assert.equal(JSON.stringify(serializeMod.exportProject(again.snapshot, again.view)), fileA);
});

check('5c 旧分类缺失但已有非分类用户「类型」：用户字段顺延「类型 2」并保留值，规范分类「类型」补齐；旧普通文本分类名不被误迁移', () => {
  const state = blank();
  const file = exportOf(state);
  const itemMeta = file.editor.schema['物品'];
  itemMeta.card = true;
  itemMeta.cardFields = ['类型'];
  itemMeta.fields = [{ name: '类型', type: 'string', multiline: false, maxLength: 60, default: '默认说明' }];
  file.types['物品'] = { 铁矿: { 类型: '用户备注' } };
  file.editor.order.elements = file.editor.order.elements.map((entry) =>
    entry.type === '物品' ? { ...entry, names: ['铁矿'] } : entry,
  );
  const sheet = file.editor.sheets[0];
  delete sheet.hiddenTypes;
  sheet.visible = { 物品: ['铁矿'] };
  sheet.positions = { 物品: { 铁矿: { x: 10, y: 20 } } };
  sheet.tables = [
    {
      id: 't_missing', enumType: '物品', columnOrder: ['类型'], hiddenColumns: ['类型'],
      rowOrder: ['铁矿'], hiddenRows: [], columnWidths: { 类型: 160 }, x: 0, y: 0,
    },
  ];
  // 其它内置保持旧字段名以构成旧格式。
  for (const typeName of ['配方', '建筑']) {
    file.editor.schema[typeName].fields[0].name = `${typeName}类型`;
    file.editor.schema[typeName].card = true;
  }
  const parsed = serializeMod.parseProject(file);
  const item = schema.getType(parsed.snapshot.doc, '物品');
  assert.deepEqual(item.fields.map((field) => field.name), ['类型 2', '类型']);
  assert.equal(item.fields[0].type, 'string');
  assert.equal(item.fields[0].default, '默认说明');
  assert.equal(
    schema.formatFieldValue(schema.getField(item, '类型 2'), valOf(parsed.snapshot.doc, '物品', '铁矿', '类型 2'), parsed.snapshot.doc),
    '用户备注',
  );
  const canonical = item.fields[1];
  assert.equal(canonical.type, 'enum');
  assert.equal(canonical.source, 'inline');
  assert.equal(canonical.required, true);
  assert.deepEqual(canonical.options, []);
  assert.equal(valOf(parsed.snapshot.doc, '物品', '铁矿', '类型'), '');
  const table = sheetOf(parsed.snapshot).tables[0];
  assert.deepEqual(table.columnOrder, ['类型 2', '类型']);
  assert.deepEqual(table.hiddenColumns, ['类型 2']);
  assert.deepEqual(table.columnWidths, { '类型 2': 160 });
});

check('5d 旧普通文本「物品类型」不是合法旧分类：不迁移为分类、不丢字段；规范「类型」单独补齐', () => {
  const state = blank();
  const file = exportOf(state);
  const itemMeta = file.editor.schema['物品'];
  itemMeta.card = true;
  itemMeta.cardFields = ['物品类型'];
  itemMeta.fields = [{ name: '物品类型', type: 'string', multiline: false, maxLength: 60, default: '文本默认' }];
  file.types['物品'] = { 铁矿: { 物品类型: '普通文本值' } };
  file.editor.order.elements = file.editor.order.elements.map((entry) =>
    entry.type === '物品' ? { ...entry, names: ['铁矿'] } : entry,
  );
  delete file.editor.sheets[0].hiddenTypes;
  for (const typeName of ['配方', '建筑']) {
    file.editor.schema[typeName].fields[0].name = `${typeName}类型`;
    file.editor.schema[typeName].card = true;
  }
  const parsed = serializeMod.parseProject(file);
  const item = schema.getType(parsed.snapshot.doc, '物品');
  assert.deepEqual(item.fields.map((field) => field.name), ['物品类型', '类型']);
  assert.equal(item.fields[0].type, 'string');
  assert.equal(item.fields[0].default, '文本默认');
  assert.equal(
    schema.formatFieldValue(schema.getField(item, '物品类型'), valOf(parsed.snapshot.doc, '物品', '铁矿', '物品类型'), parsed.snapshot.doc),
    '普通文本值',
  );
  assert.equal(item.fields[1].type, 'enum');
  assert.equal(item.fields[1].required, true);
  assert.equal(item.fields[1].source, 'inline');
});

check('5e 运行时负例：迁移后新增普通字段「物品类型」，保存设置/导出/再导入后不被当作旧分类改名或顶掉「类型」', () => {
  const sample = sampleMod.createSampleProject();
  const oldFile = toLegacyFile(serializeMod.exportProject(sample.snapshot, sample.view), { 物品: true, 配方: true, 建筑: true, 科技: true });
  let state = serializeMod.parseProject(oldFile).snapshot;
  const item = schema.getType(state.doc, '物品');
  const meta = {
    name: '物品',
    primary: item.primary,
    cardFields: [...item.cardFields],
    fields: [
      ...item.fields,
      { name: '物品类型', type: 'string', multiline: false, maxLength: 60, default: '' },
    ],
  };
  state = documentMod.updateEnumType(state, '物品', meta).state;
  state = documentMod.setFieldValue(state, { type: '物品', name: '铁矿石' }, '物品类型', '普通备注').state;
  const afterUpdate = schema.getType(state.doc, '物品');
  assert.deepEqual(afterUpdate.fields.map((field) => field.name), ['类型', '特性', '物品类型']);
  assert.deepEqual(schema.getField(afterUpdate, '类型').options, ['矿物', '金属', '零件', '产品']);
  assert.equal(
    schema.formatFieldValue(schema.getField(afterUpdate, '物品类型'), valOf(state.doc, '物品', '铁矿石', '物品类型'), state.doc),
    '普通备注',
  );
  // 再加一次别的更新，确认通用 reconcileDoc 不会反复迁移。
  state = documentMod.updateEnumType(state, '物品', {
    name: '物品',
    primary: item.primary,
    cardFields: ['类型', '物品类型'],
    fields: afterUpdate.fields,
  }).state;
  assert.deepEqual(schema.getType(state.doc, '物品').fields.map((field) => field.name), ['类型', '特性', '物品类型']);
  const file = exportOf(state);
  const parsed = serializeMod.parseProject(JSON.parse(JSON.stringify(file)));
  const parsedItem = schema.getType(parsed.snapshot.doc, '物品');
  assert.deepEqual(parsedItem.fields.map((field) => field.name), ['类型', '特性', '物品类型']);
  assert.deepEqual(schema.getField(parsedItem, '类型').options, ['矿物', '金属', '零件', '产品']);
  assert.deepEqual(parsedItem.cardFields, ['类型', '物品类型']);
  assert.equal(
    schema.formatFieldValue(schema.getField(parsedItem, '物品类型'), valOf(parsed.snapshot.doc, '物品', '铁矿石', '物品类型'), parsed.snapshot.doc),
    '普通备注',
  );
  assert.equal(valOf(parsed.snapshot.doc, '物品', '铁矿石', '类型'), '矿物');
});

/* ═══════════════════════════════════════════════════════════════
 * 6. 几何 / 引用箭头按当前页类型显隐
 * ═══════════════════════════════════════════════════════════════ */

check('6 隐藏类型后可见元素、引用箭头与自动布局排除该类型；显示后恢复', () => {
  const sample = sampleMod.createSampleProject();
  let state = sample.snapshot;
  const sheetId = sample.view.activeSheetId;
  const beforeRefs = geometryMod.visibleElementRefs(state.doc, sheetOf(state));
  const beforeArrows = geometryMod.sheetArrows(state.doc, sheetOf(state));
  assert.equal(beforeRefs.some((ref) => ref.type === '物品'), true);
  assert.ok(beforeArrows.length > 0);
  state = documentMod.setTypeVisible(state, sheetId, '物品', false).state;
  const hiddenSheet = sheetOf(state);
  const refsAfter = geometryMod.visibleElementRefs(state.doc, hiddenSheet);
  assert.equal(refsAfter.some((ref) => ref.type === '物品'), false);
  const arrowsAfter = geometryMod.sheetArrows(state.doc, hiddenSheet);
  assert.equal(arrowsAfter.some((arrow) => arrow.from.type === '物品' || arrow.to.type === '物品'), false);
  const layout = geometryMod.autoLayoutSheet(state.doc, hiddenSheet);
  assert.equal(Object.prototype.hasOwnProperty.call(layout, '物品'), false);
  assert.equal(geometryMod.sheetBounds(state.doc, hiddenSheet) !== null, true);
  const shown = documentMod.setTypeVisible(state, sheetId, '物品', true).state;
  assert.equal(geometryMod.visibleElementRefs(shown.doc, sheetOf(shown)).length, beforeRefs.length);
  assert.equal(geometryMod.sheetArrows(shown.doc, sheetOf(shown)).length, beforeArrows.length);
  // 仅切换当前页，另一页的配方矩阵仍无影响。
  assert.deepEqual(sheetOf(shown, 1).hiddenTypes, []);
});

check('7 交互接线守卫：定位统一走 locateElement（可见=画布居中，隐藏=左栏导航+右栏详情）；显式显示另走 revealElementOnCanvas；行眼睛在类型隐藏时用延迟标记文案', () => {
  const app = readFileSync(new URL('../src/loom/App.tsx', import.meta.url), 'utf8');
  const sidebar = readFileSync(new URL('../src/loom/components/Sidebar.tsx', import.meta.url), 'utf8');
  assert.ok(app.includes('function handleInspectorToggleVisible(ref: ElementRef): void'));
  assert.ok(app.includes('handleInspectorToggleVisible(primaryRef)'), 'Inspector 显隐按钮应走类型感知 handler');
  assert.equal(app.includes('onToggleVisible={() => handleToggleVisible(primaryRef)}'), false, 'Inspector 不得直接复用元素级行眼睛回调');
  // 定位入口只留一条：Canvas（表格行首 / 引用单元格）与三个 Inspector 实例都接同一实现，
  // 不允许再出现第二套「自动显示」的 reveal handler。
  assert.equal(app.includes('function handleRevealElement'), false, '旧的自动可见 reveal handler 已删除');
  assert.equal(app.includes('function handleRevealFromInspector'), false, '两套定位逻辑已合并为单一入口');
  assert.equal(
    (app.match(/onRevealElement=\{locateElement\}/g) ?? []).length,
    4,
    'Canvas 表格定位与三个 Inspector 引用按钮都走唯一入口 locateElement',
  );
  assert.equal(
    (app.match(/onRevealElement=\{/g) ?? []).length,
    4,
    '不得再出现第二种 reveal / 定位接线',
  );
  const locate =
    app.match(/\n  function locateElement\(ref: ElementRef\): void \{[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(locate.includes('isVisibleOnSheet'), '定位按当前页可见性分流');
  assert.ok(locate.includes('selectAndCenterElement(ref, snap)'), '可见目标只选中并居中（画布 reveal）');
  assert.equal(locate.includes('setTypeVisible'), false, '隐藏目标不得改类型显隐');
  assert.equal(locate.includes('setElementVisible'), false, '隐藏目标不得改元素显隐');
  assert.ok(
    locate.includes('if (settingsRef.current !== null) setSettingsState(null)'),
    '隐藏目标定位前关闭已打开的设置',
  );
  assert.ok(
    locate.includes('resourceElementCategory(snap.doc, ref.type, ref.name)'),
    '隐藏资源目标按实际有效分类定位（已归类 → 真实小类，未分类 → 未分类 key）',
  );
  assert.ok(
    locate.includes('setActiveSubcategory(targetCategory ?? RESOURCE_NONE_KEY)'),
    '已归类目标进入真实小类，未分类目标才回到未分类 key；enum 类型仍用未分类 key 占位',
  );
  // 空配置自动设置已彻底删除：隐藏目标定位是显式导航，不会打开设置。
  assert.equal(locate.includes('setSettingsState({'), false, '隐藏目标定位不自动打开设置面板');
  assert.equal(locate.includes('RESOURCE_CONFIG_KEY'), false, '隐藏目标定位不再引用旧的配置 key');
  assert.ok(
    locate.includes('updateUI({ sidebarOpen: true, railOpen: true, activeType: ref.type })'),
    '隐藏目标打开左栏并切到目标类型',
  );
  assert.ok(
    locate.includes("setRailMode(targetIsResource ? 'resource' : 'enum')"),
    '隐藏目标同步 Rail 层级模式',
  );
  assert.ok(locate.includes('sidebarOpen: true'), '隐藏目标打开左栏定位');
  assert.ok(locate.includes('setSidebarFocusVersion'), '隐藏目标选中并滚动到目标行');
  // 显式「显示这张卡片」（眼睛）仍保留恢复可见性的能力，但只由显式显示动作调用。
  const reveal =
    app.match(/\n  function revealElementOnCanvas\(ref: ElementRef\): void \{[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(reveal.includes('setTypeVisible'), '显式显示仍可恢复类型可见性');
  assert.ok(reveal.includes('setElementVisible'), '显式显示仍可恢复元素可见性');
  assert.ok(reveal.includes('selectAndCenterElement(ref, working)'), '显式显示后选中并居中');
  const toggleVisible =
    app.match(/\n  function handleInspectorToggleVisible[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(
    toggleVisible.includes('revealElementOnCanvas(ref)'),
    '类型隐藏时头部眼睛等价显式显示（唯一允许恢复可见性的入口）',
  );
  assert.ok(sidebar.includes('focusVersion'), 'Sidebar 接收外部定位 token');
  assert.ok(sidebar.includes('scrollIntoView'), 'Sidebar 将定位目标行滚入视口');
  assert.ok(app.includes('onFocusHandled={() => setSidebarFocusVersion(0)}'), '定位 token 消费后由 App 清零');
  assert.ok(sidebar.includes('onFocusHandled?.()'), 'Sidebar 完成定位或目标不存在时消费 token');
  assert.equal(app.includes('onRevealElement={handleSelectFromTable}'), false);
  // Canvas 创建菜单按当前页类型可见性列出卡片类型，而不是内禀 card。
  const createMenu = readFileSync(new URL('../src/loom/components/CreateMenu.tsx', import.meta.url), 'utf8');
  assert.ok(createMenu.includes('isTypeVisibleOnSheet(sheet, type.name)'));
  assert.ok(createMenu.includes('sheet: SheetMeta'));
  // 类型隐藏时行眼睛仍表达元素级标记，但用明确延迟文案，不误报为立即可见。
  assert.ok(sidebar.includes('data-type-visible={typeVisible'));
  assert.ok(sidebar.includes("t('类型已隐藏，标记为显示「{name}」'"));
  assert.ok(sidebar.includes("t('类型已隐藏，标记为隐藏「{name}」'"));
  assert.ok(sidebar.includes("t('类型已隐藏：点击仅切换元素标记，显示类型后生效')"));
});

check('8 小类点击契约：所有小类（含未分类）统一「选中 → 再次点击取消选中」；无配置特殊分支与空配置自动设置', () => {
  const app = readFileSync(new URL('../src/loom/App.tsx', import.meta.url), 'utf8');
  // 旧空配置自动设置 / 收起抑制机制已彻底移除：App 中不再存在这些符号。
  for (const symbol of [
    'offerEmptyConfigSettings',
    'resetConfigAutoOffer',
    'holdEmptyConfigClosed',
    'configCollapseRef',
    'configAutoSettings',
    'configHasNoElements',
    'RESOURCE_CONFIG_KEY',
  ]) {
    assert.equal(app.includes(symbol), false, `App.tsx 不得再引用旧空配置自动设置符号 ${symbol}`);
  }
  const branch =
    app.match(/\n  function handleRailSelectSubcategory\(key: string\): void \{[\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(branch, '应能取到 handleRailSelectSubcategory 主体');
  assert.ok(branch.includes('const selectedKey = activeSubKey;'), '按当前实际选中的小类判断点击语义');
  assert.ok(branch.includes('setSettingsState(null)'), '点击小类先关闭可能打开的设置面板');
  assert.ok(branch.includes('if (selectedKey === key)'), '再次点击已选中的小类走取消选中分支');
  assert.ok(
    branch.includes('setActiveSubcategory(null)') &&
      branch.includes('updateUI({ sidebarOpen: false, railOpen: true, activeType })'),
    '再次点击已选中的小类：清除高亮并收起 Sidebar（Rail 保持展开）',
  );
  assert.ok(
    branch.includes('setActiveSubcategory(key)') &&
      branch.includes('updateUI({ sidebarOpen: true, railOpen: true, activeType })'),
    '点击未选中的小类：选中并打开 Sidebar',
  );
  assert.equal(branch.includes('RESOURCE_NONE_KEY'), false, '小类点击不再为「未分类」保留特殊分支');
  assert.equal(branch.includes('settingsRef.current'), false, '小类点击不再按设置是否打开分叉');
  assert.equal(branch.includes('setSettingsState({'), false, '小类点击不再自动打开设置');
});

/* ═══════════════════════════════════════════════════════════════
 * 汇总
 * ═══════════════════════════════════════════════════════════════ */
const failed = results.filter((result) => !result.ok);
console.log('\n页级显隐与分类字段迁移回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
