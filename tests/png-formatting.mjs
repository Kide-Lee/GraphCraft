import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const pngMod = await jiti.import('../src/loom/png.ts');
const { formatPngFieldValue, pngArrowLabel } = pngMod;
const doc = schema.createBlankDoc();
const integer = { type: 'integer', step: 1, default: 0 };
const array = { name: '列表', type: 'array', element: integer, default: [] };
assert.equal(formatPngFieldValue(array, [1, 2, 3, 4], doc), '1、2、3…');
assert.equal(formatPngFieldValue(array, [1, 2, 3, 4], doc, undefined, { maxItems: Infinity }), schema.formatFieldValue(array, [1, 2, 3, 4], doc));
assert.equal(formatPngFieldValue(array, [1, 2], doc, undefined, { maxItems: 1 }), '1…');
const choice = { name: '选项', type: 'enum', source: 'inline', enumType: '', multiple: true, options: ['甲', '乙'], autoExtend: false, allowCycle: false, direction: 'out', default: [] };
assert.equal(formatPngFieldValue(choice, ['甲', '失效', '乙'], doc), schema.formatFieldValue(choice, ['甲', '失效', '乙'], doc));
assert.equal(formatPngFieldValue(choice, [], doc), '未选择');
assert.equal(formatPngFieldValue(choice, [], doc, undefined, { enumEmptyLabel: '未分类' }), schema.formatFieldValue(choice, [], doc));
const file = { name: '文件', type: 'file', rootMode: 'project', rootPath: '', allowedExtensions: [], default: '' };
assert.equal(formatPngFieldValue(file, 'art\\icon.png', doc), 'icon.png');
assert.equal(formatPngFieldValue(file, 'art\\icon.png', doc, undefined, { fileBasename: false }), schema.formatFieldValue(file, 'art\\icon.png', doc));
const localized = { name: '文本', type: 'string', multiline: false, default: '' };
assert.equal(formatPngFieldValue(localized, { 'en-US': 'Hello' }, doc), schema.formatFieldValue(localized, { 'en-US': 'Hello' }, doc));
const vector = { name: '向量', type: 'vector3', step: 1, default: { x: 0, y: 0, z: 0 } };
assert.equal(formatPngFieldValue(vector, { x: -0.001, y: 2.123, z: 3 }, doc), schema.formatFieldValue(vector, { x: -0.001, y: 2.123, z: 3 }, doc));

/* ── PNG 箭头标签：与画布 / 右栏共用 describeEdge.labelText ───── */
const sampleMod = await jiti.import('../src/loom/sample.ts');
const geometryMod = await jiti.import('../src/loom/geometry.ts');
const edgeMod = await jiti.import('../src/loom/edgePresentation.ts');
const project = sampleMod.createSampleProject();
const state = project.snapshot;
const arrows = geometryMod.sheetArrows(state.doc, state.layout.sheets[0]);
assert.ok(arrows.length > 0);
// 全部示例箭头（物料数值键、普通字段引用）：PNG 标签必须与共享 describeEdge.labelText 完全一致。
for (const arrow of arrows) {
  assert.equal(
    pngArrowLabel(state.doc, arrow),
    edgeMod.describeEdge(state.doc, arrow).labelText,
    `PNG 标签应与画布共享同一 labelText：${arrow.field}`,
  );
}
const produceArrow = arrows.find(
  (arrow) => arrow.from.name === '铁矿开采' && arrow.to.name === '铁矿石' && arrow.field === '产物',
);
const genericArrow = arrows.find((arrow) => arrow.kind !== 'dict-key');
assert.ok(produceArrow && genericArrow);
assert.equal(pngArrowLabel(state.doc, produceArrow), '×2');
// 普通字段引用仍按字段名显示（即使存储的旧 label 不同也不被其覆盖）。
assert.equal(pngArrowLabel(state.doc, genericArrow), genericArrow.field);
assert.equal(pngArrowLabel(state.doc, { ...genericArrow, label: '旧标签' }), genericArrow.field);

// 多语言：显示语言 en 时用 en 对应的字典数值（×7），zh 用 zh 的 ×2；PNG 与画布一致。
const localizedDoc = structuredClone(state.doc);
localizedDoc.localization = { languages: ['zh', 'en'], displayLanguage: 'en' };
const recipeType = localizedDoc.types.find((type) => type.name === '配方');
const outputField = recipeType.fields.find((field) => field.name === '产物');
outputField.localized = true;
recipeType.elements['铁矿开采'].values['产物'] = { zh: { 铁矿石: 2 }, en: { 铁矿石: 7 } };
const localizedEdge = edgeMod.describeEdge(localizedDoc, produceArrow);
assert.equal(localizedEdge.labelText, '×7');
assert.equal(pngArrowLabel(localizedDoc, produceArrow), '×7');
assert.equal(pngArrowLabel(localizedDoc, produceArrow), localizedEdge.labelText);
const zhDoc = structuredClone(localizedDoc);
zhDoc.localization.displayLanguage = 'zh';
assert.equal(pngArrowLabel(zhDoc, produceArrow), '×2');

// 0 / 负数 / 非有限值走通用字段名标签；正小数与极大数使用统一可读格式。
const withProductValue = (rawValue, label = '') => {
  const nextDoc = structuredClone(state.doc);
  const type = nextDoc.types.find((entry) => entry.name === '配方');
  type.elements['铁矿开采'].values['产物'] = { 铁矿石: rawValue };
  return { doc: nextDoc, arrow: { ...produceArrow, label } };
};
for (const [rawValue, expected, label] of [
  [0, '产物', ''],
  [-2, '产物', '×-2'],
  [Number.NaN, '产物', ''],
  [Number.POSITIVE_INFINITY, '产物', ''],
  [0.004, '×0.004', ''],
  [0.0049, '×0.0049', ''],
  [1e21, '×1e+21', ''],
  [1e-7, '×1e-7', ''],
]) {
  const sample = withProductValue(rawValue, label);
  const shared = edgeMod.describeEdge(sample.doc, sample.arrow).labelText;
  assert.equal(pngArrowLabel(sample.doc, sample.arrow), shared, `PNG / 画布一致：amount=${String(rawValue)}`);
  assert.equal(pngArrowLabel(sample.doc, sample.arrow), expected, `PNG 标签：amount=${String(rawValue)}`);
}

// 契约守卫：renderSheetCanvas 构造 RenderArrow 时必须调用共享 helper，而不是直接使用 arrow.label。
const pngSource = readFileSync(new URL('../src/loom/png.ts', import.meta.url), 'utf8');
assert.ok(pngSource.includes('label: pngArrowLabel(doc, arrow)'), 'renderSheetCanvas 应经 pngArrowLabel 生成标签');
assert.equal(pngSource.includes('label: arrow.label'), false, 'PNG 不应直接使用原始 arrow.label');

console.log('PNG 共享格式化与箭头标签契约回归：全部通过');
