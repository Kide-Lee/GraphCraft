#!/usr/bin/env node
/**
 * 双栏检查器 · 字段数据写入回归（纯数据，不启动 Electron / 浏览器）。
 *
 * 通过 jiti 加载真实的 TS 数据层（src/loom/inspectorWrite.ts → document.ts / schema.ts），
 * 不用源码正则代替行为验证。覆盖：
 *  1. localized 字段：两栏都从同一份旧快照（渲染时的 raw）出发，按事件顺序写入
 *     「本栏语言 + 原始新值」，写入层在最新 state 上合并；两个顺序（en→zh / zh→en）
 *     都保留另一栏刚写入的语言值，第三语言不被清空，旧快照不被就地修改。
 *  2. localized 颜色 / vector3 / 数组 / 字典 / 布尔 / 整数 / 多行文本：各写本栏语言。
 *  3. 非 localized 字段（整数 / 小数 / 颜色 / vector3 / 数组 / 字典）：无论从哪栏写，
 *     都是同一份共享值；写后两侧以不同语言读取结果一致，后写覆盖先写。
 *  4. 名称重命名 / 图标设置（共享数据）真实写入，不改动字段语言映射。
 *  5. 对照：旧的「Inspector 用渲染时旧 raw 组装完整映射」路径确实会在同批提交时
 *     覆盖另一语言——说明为什么提交必须是「局部值 + 最新 state 合并」。
 *
 * 用法：node tests/inspector-write.mjs   （失败退出码 1）
 */

import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const schema = await jiti.import('../src/loom/schema.ts');
const documentMod = await jiti.import('../src/loom/document.ts');
const writeMod = await jiti.import('../src/loom/inspectorWrite.ts');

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

/* ── 真实文档构造 ─────────────────────────────────────────── */

const TYPE = '双栏验证';
const ZH = 'zh-CN';
const EN = 'en-US';
const JA = 'ja-JP';

let seed = documentMod.createBlankEditorSnapshot();
seed = documentMod.updateLocalization(seed, {
  languages: [ZH, EN, JA],
  displayLanguage: ZH,
}).state;

const fieldSpecs = [
  // string 字段恒为 localized；一个单行、一个多行
  ['说明', 'string', {}],
  ['备注', 'string', { multiline: true }],
  // 标量共享字段
  ['数量', 'integer', {}],
  ['比例', 'decimal', {}],
  // 显式 localized 标量 / 集合
  ['启用', 'boolean', { localized: true }],
  ['等级', 'integer', { localized: true }],
  ['颜色', 'color', { localized: true }],
  ['位置', 'vector3', { localized: true }],
  ['标签', 'array', { localized: true }],
  ['参数', 'dict', { localized: true }],
  // 共享颜色 / 向量 / 集合
  ['共享颜色', 'color', {}],
  ['共享位置', 'vector3', {}],
  ['清单', 'array', {}],
  ['映射', 'dict', {}],
];
const fields = fieldSpecs.map(([name, type, extra]) => ({
  ...schema.makeDefaultField(name, type, seed.doc, TYPE),
  ...extra,
}));

seed = documentMod.createEnumType(seed, {
  name: TYPE,
  card: true,
  primary: false,
  cardFields: [],
  fields,
}).state;
seed = documentMod.addElement(seed, TYPE, '原样本').state;

const originalRef = { type: TYPE, name: '原样本' };

function fieldOf(state, fieldName) {
  const type = schema.getType(state.doc, TYPE);
  const field = type ? schema.getField(type, fieldName) : undefined;
  assert.ok(field, `字段「${TYPE}.${fieldName}」应存在`);
  return field;
}

function rawOf(state, fieldName, ref = originalRef) {
  const element = schema.getElement(state.doc, ref);
  assert.ok(element, `元素「${ref.type}.${ref.name}」应存在`);
  return element.values[fieldName];
}

/** 与 Inspector 的读取路径一致：localized 按本栏语言取值，非 localized 取共享值并规范化。 */
function readPane(state, fieldName, language, ref = originalRef) {
  const field = fieldOf(state, fieldName);
  const raw = rawOf(state, fieldName, ref);
  return schema.isLocalizedField(field)
    ? schema.localizedValueFor(field, raw, state.doc, language)
    : schema.normalizeFieldValue(field, raw, state.doc);
}

/**
 * 模拟 App.handleInspectorFieldValue：每次事件都拿「最新 state」进入写入层。
 * 控件侧只提供本栏语言与原始新值；没有传任何渲染时 raw（所以两栏同批使用时，
 * 即使控件都还停在旧快照上，也不会拿旧整映射覆盖另一栏）。
 */
function submit(state, fieldName, language, value, ref = originalRef) {
  return writeMod.commitInspectorFieldValue(state, ref, fieldName, language, value).state;
}

// 初始化三语文本字段与一个共享字段，作为两栏共同渲染的起点快照。
let base = seed;
base = submit(base, '说明', ZH, '中文原稿');
base = submit(base, '说明', EN, 'English original');
base = submit(base, '说明', JA, '日本語の原稿');
base = submit(base, '备注', ZH, '中文备注');
base = submit(base, '备注', EN, 'English note');
base = submit(base, '备注', JA, '日本語メモ');
base = submit(base, '数量', ZH, 3);
const baseSerialized = JSON.stringify(base);

/* ── 1. 配置与字段分类 ────────────────────────────────────── */

check('1 字段分类与初始语言映射：真实文档含 3 种数据语言，localized / 共享字段判定正确', () => {
  assert.deepEqual(base.doc.localization, { languages: [ZH, EN, JA], displayLanguage: ZH, sourceLanguage: ZH });
  for (const name of ['说明', '备注', '启用', '等级', '颜色', '位置', '标签', '参数']) {
    assert.equal(schema.isLocalizedField(fieldOf(base, name)), true, `${name} 应为 localized 字段`);
  }
  for (const name of ['数量', '比例', '共享颜色', '共享位置', '清单', '映射']) {
    assert.equal(schema.isLocalizedField(fieldOf(base, name)), false, `${name} 应为非 localized 共享字段`);
  }
  assert.deepEqual(rawOf(base, '说明'), {
    [ZH]: '中文原稿',
    [EN]: 'English original',
    [JA]: '日本語の原稿',
  });
  assert.equal(rawOf(base, '数量'), 3);
});

/* ── 2. localized 两栏同批提交：旧快照 + 顺序写入 ─────────── */

check('2a localized 文本：两栏都从同一旧快照提交，先 en-US 后 zh-CN —— 两栏新值都保留，ja-JP 不被清空', () => {
  const oldSnapshot = base;
  const stalePaneRead = { left: readPane(oldSnapshot, '说明', EN), right: readPane(oldSnapshot, '说明', ZH) };
  assert.equal(stalePaneRead.left, 'English original');
  assert.equal(stalePaneRead.right, '中文原稿');

  // 事件 1：左栏（en-US）提交；事件 2：右栏（zh-CN）即使控件闭包仍停在 oldSnapshot，也不传旧 raw。
  let live = oldSnapshot;
  live = submit(live, '说明', EN, 'Left pane: new English');
  live = submit(live, '说明', ZH, '右栏：新的中文');

  assert.equal(readPane(live, '说明', EN), 'Left pane: new English', 'en-US 不应被右栏的旧快照覆盖');
  assert.equal(readPane(live, '说明', ZH), '右栏：新的中文', 'zh-CN 应写入右栏新值');
  assert.equal(readPane(live, '说明', JA), '日本語の原稿', '未参与的 ja-JP 应保持');
  assert.equal(readPane(oldSnapshot, '说明', EN), 'English original', '旧快照不可变');
  assert.equal(readPane(oldSnapshot, '说明', ZH), '中文原稿', '旧快照不可变');
});

check('2b localized 文本：反向顺序 zh-CN → en-US（同一旧快照）同样互不覆盖', () => {
  const oldSnapshot = base;
  let live = oldSnapshot;
  live = submit(live, '说明', ZH, '右栏先写：中文');
  live = submit(live, '说明', EN, 'Left pane second: English');

  assert.equal(readPane(live, '说明', ZH), '右栏先写：中文', '先写的 zh-CN 不应被后写的 en-US 覆盖');
  assert.equal(readPane(live, '说明', EN), 'Left pane second: English', '后写的 en-US 应生效');
  assert.equal(readPane(live, '说明', JA), '日本語の原稿');
});

check('2c 三栏语言顺序提交（旧快照出发 en→zh→ja）+ 同栏连续编辑只更新本栏', () => {
  const oldSnapshot = base;
  let live = oldSnapshot;
  live = submit(live, '说明', EN, 'English v1');
  live = submit(live, '说明', ZH, '中文 v1');
  live = submit(live, '说明', JA, '日本語 v1');
  assert.deepEqual(rawOf(live, '说明'), { [ZH]: '中文 v1', [EN]: 'English v1', [JA]: '日本語 v1' });

  live = submit(live, '说明', EN, 'English v2');
  assert.deepEqual(rawOf(live, '说明'), { [ZH]: '中文 v1', [EN]: 'English v2', [JA]: '日本語 v1' });
  assert.equal(readPane(live, '说明', ZH), '中文 v1');
  assert.equal(readPane(live, '说明', JA), '日本語 v1');
});

check('2d 多行文本（textarea）：两栏同批提交仍按本栏语言分别落盘', () => {
  const oldSnapshot = base;
  let live = oldSnapshot;
  live = submit(live, '备注', EN, 'Line 1\nLine 2');
  live = submit(live, '备注', ZH, '第一行\n第二行');
  assert.equal(readPane(live, '备注', EN), 'Line 1\nLine 2');
  assert.equal(readPane(live, '备注', ZH), '第一行\n第二行');
  assert.equal(readPane(live, '备注', JA), '日本語メモ');
});

check('2e 对照：旧的「用旧 raw 组装完整映射后整包写入」确实会覆盖另一语言（回归问题真实存在）', () => {
  const oldSnapshot = base;
  const field = fieldOf(oldSnapshot, '说明');
  const oldRaw = rawOf(oldSnapshot, '说明');
  // 旧路径：两栏各自在组件里 withLocalizedValue(field, 旧 raw, ...) 生成完整映射，再交给 setFieldValue。
  let legacy = documentMod.setFieldValue(
    oldSnapshot,
    originalRef,
    '说明',
    schema.withLocalizedValue(field, oldRaw, oldSnapshot.doc, EN, 'Left: legacy English'),
  ).state;
  legacy = documentMod.setFieldValue(
    legacy,
    originalRef,
    '说明',
    schema.withLocalizedValue(field, oldRaw, oldSnapshot.doc, ZH, '右栏：旧路径中文'),
  ).state;
  assert.equal(readPane(legacy, '说明', EN), 'English original', '旧完整映射路径应会把 en-US 覆盖回旧值（本测试用于证明回归有效性）');
  assert.equal(readPane(legacy, '说明', ZH), '右栏：旧路径中文');

  // 新路径对同一组旧快照 / 顺序不会丢 en-US。
  let live = oldSnapshot;
  live = submit(live, '说明', EN, 'Left: fixed English');
  live = submit(live, '说明', ZH, '右栏：修复后中文');
  assert.equal(readPane(live, '说明', EN), 'Left: fixed English');
  assert.equal(readPane(live, '说明', ZH), '右栏：修复后中文');
});

/* ── 3. localized 各字段类型 ──────────────────────────────── */

check('3a localized 颜色：左栏写 #336699、右栏写 #abcdef，互不覆盖', () => {
  let live = base;
  live = submit(live, '颜色', EN, '#336699');
  live = submit(live, '颜色', ZH, '#abcdef');
  assert.equal(readPane(live, '颜色', EN), '#336699');
  assert.equal(readPane(live, '颜色', ZH), '#abcdef');
  assert.equal(readPane(live, '颜色', JA), '#ffffff');
});

check('3b localized vector3：两栏分别写 X/Y/Z，另一语言与第三语言保留', () => {
  const oldSnapshot = base;
  let live = oldSnapshot;
  live = submit(live, '位置', EN, { x: 1, y: 2, z: 3 });
  live = submit(live, '位置', ZH, { x: -4, y: 5, z: 6 });
  assert.deepEqual(readPane(live, '位置', EN), { x: 1, y: 2, z: 3 });
  assert.deepEqual(readPane(live, '位置', ZH), { x: -4, y: 5, z: 6 });
  assert.deepEqual(readPane(live, '位置', JA), { x: 0, y: 0, z: 0 });
  assert.notEqual(readPane(live, '位置', EN), readPane(live, '位置', ZH));
});

check('3c localized array（集合编辑）：两栏分别写本栏数组，不改另一语言', () => {
  let live = base;
  live = submit(live, '标签', EN, [1, 2, 3]);
  live = submit(live, '标签', ZH, [7, 8]);
  assert.deepEqual(readPane(live, '标签', EN), [1, 2, 3]);
  assert.deepEqual(readPane(live, '标签', ZH), [7, 8]);
  assert.deepEqual(readPane(live, '标签', JA), []);
  // 再从右栏清空本栏：仅 zh 变为 []，en 维持
  live = submit(live, '标签', ZH, []);
  assert.deepEqual(readPane(live, '标签', EN), [1, 2, 3]);
  assert.deepEqual(readPane(live, '标签', ZH), []);
});

check('3d localized dict（集合编辑）：两栏分别写键值表，不改另一语言', () => {
  let live = base;
  live = submit(live, '参数', EN, { a: 1, b: 2 });
  live = submit(live, '参数', ZH, { c: 3 });
  assert.deepEqual(readPane(live, '参数', EN), { a: 1, b: 2 });
  assert.deepEqual(readPane(live, '参数', ZH), { c: 3 });
  assert.deepEqual(readPane(live, '参数', JA), {});
  // 反序（zh→en）同样保留
  let reversed = base;
  reversed = submit(reversed, '参数', ZH, { first: 10 });
  reversed = submit(reversed, '参数', EN, { second: 20 });
  assert.deepEqual(readPane(reversed, '参数', ZH), { first: 10 });
  assert.deepEqual(readPane(reversed, '参数', EN), { second: 20 });
});

check('3e localized boolean / integer：两栏分别写 true 与 false、2 与 5，互不清除', () => {
  let live = base;
  live = submit(live, '启用', EN, true);
  live = submit(live, '启用', ZH, false);
  assert.equal(readPane(live, '启用', EN), true);
  assert.equal(readPane(live, '启用', ZH), false);
  assert.equal(readPane(live, '启用', JA), false);

  live = submit(live, '等级', ZH, 5);
  live = submit(live, '等级', EN, 2);
  assert.equal(readPane(live, '等级', ZH), 5);
  assert.equal(readPane(live, '等级', EN), 2);
  assert.equal(readPane(live, '等级', JA), 0);
});

/* ── 4. 非 localized：两栏写入同一共享值 ─────────────────── */

check('4a 共享整数 / 小数：左栏写后两侧不同语言读取一致；右栏再写后两侧都看到新值', () => {
  let live = base;

  // 左栏（en-US）写整数 42：不是语言映射，两栏都能读到同一个值。
  live = submit(live, '数量', EN, 42);
  assert.equal(rawOf(live, '数量'), 42, '共享整数字段应存成标量而不是语言映射');
  assert.equal(readPane(live, '数量', EN), 42);
  assert.equal(readPane(live, '数量', ZH), 42, '右栏应读到左栏写入的共享值');
  assert.equal(readPane(live, '数量', JA), 42);

  // 右栏（zh-CN）再写 17：两侧一起变为 17。
  live = submit(live, '数量', ZH, 17);
  assert.equal(rawOf(live, '数量'), 17);
  assert.equal(readPane(live, '数量', EN), 17, '左栏应读到右栏写入的共享值');
  assert.equal(readPane(live, '数量', ZH), 17);

  live = submit(live, '比例', EN, 0.25);
  assert.equal(rawOf(live, '比例'), 0.25);
  assert.equal(readPane(live, '比例', ZH), 0.25);
  live = submit(live, '比例', ZH, 0.75);
  assert.equal(readPane(live, '比例', EN), 0.75);
  assert.equal(readPane(live, '比例', ZH), 0.75);
});

check('4b 共享颜色 / vector3：左栏写后右栏读到；右栏再写后左栏读到，均为同一个标量值', () => {
  let live = base;

  live = submit(live, '共享颜色', EN, '#336699');
  assert.equal(typeof rawOf(live, '共享颜色'), 'string');
  assert.equal(rawOf(live, '共享颜色'), '#336699');
  assert.equal(readPane(live, '共享颜色', EN), '#336699');
  assert.equal(readPane(live, '共享颜色', ZH), '#336699');
  live = submit(live, '共享颜色', ZH, '#abcdef');
  assert.equal(rawOf(live, '共享颜色'), '#abcdef');
  assert.equal(readPane(live, '共享颜色', EN), '#abcdef');
  assert.equal(readPane(live, '共享颜色', ZH), '#abcdef');

  live = submit(live, '共享位置', EN, { x: 1, y: 2, z: 3 });
  assert.deepEqual(rawOf(live, '共享位置'), { x: 1, y: 2, z: 3 }, '共享 vector3 不应存成语言映射');
  assert.deepEqual(readPane(live, '共享位置', ZH), { x: 1, y: 2, z: 3 });
  assert.deepEqual(readPane(live, '共享位置', EN), readPane(live, '共享位置', ZH));
  live = submit(live, '共享位置', ZH, { x: -4, y: 5, z: 6 });
  assert.deepEqual(rawOf(live, '共享位置'), { x: -4, y: 5, z: 6 });
  assert.deepEqual(readPane(live, '共享位置', EN), { x: -4, y: 5, z: 6 }, '左栏应读到右栏写入的共享向量');
  assert.deepEqual(readPane(live, '共享位置', ZH), { x: -4, y: 5, z: 6 });
});

check('4c 共享 array / dict（集合编辑）：两栏读写的是同一份列表 / 键值表，后写覆盖先写', () => {
  let live = base;

  live = submit(live, '清单', EN, [1, 2, 3]);
  assert.deepEqual(rawOf(live, '清单'), [1, 2, 3]);
  assert.deepEqual(readPane(live, '清单', ZH), [1, 2, 3]);
  assert.deepEqual(readPane(live, '清单', EN), readPane(live, '清单', ZH));
  live = submit(live, '清单', ZH, [9, 8]);
  assert.deepEqual(rawOf(live, '清单'), [9, 8]);
  assert.deepEqual(readPane(live, '清单', EN), [9, 8], '左栏应读到右栏写入的共享列表');
  assert.deepEqual(readPane(live, '清单', ZH), [9, 8]);

  live = submit(live, '映射', EN, { a: 1, b: 2 });
  assert.deepEqual(rawOf(live, '映射'), { a: 1, b: 2 });
  assert.deepEqual(readPane(live, '映射', ZH), { a: 1, b: 2 });
  live = submit(live, '映射', ZH, { c: 3 });
  assert.deepEqual(rawOf(live, '映射'), { c: 3 });
  assert.deepEqual(readPane(live, '映射', EN), { c: 3 }, '左栏应读到右栏写入的共享字典');
  assert.deepEqual(readPane(live, '映射', ZH), { c: 3 });
});

/* ── 5. 共享名称 / 图标，以及语言配置不受写入影响 ─────────── */

check('5a 共享名称重命名：写入最新文档，元素及其 localized / 共享字段都迁移到新名称，两栏读同一结果', () => {
  const renamed = documentMod.renameElement(base, TYPE, '原样本', '精密装配').state;
  const ref = { type: TYPE, name: '精密装配' };
  const type = schema.getType(renamed.doc, TYPE);
  assert.ok(type && schema.getElement(renamed.doc, ref), '重命名后的元素应存在');
  assert.equal(schema.getElement(renamed.doc, originalRef), undefined, '旧名称不应残留');
  assert.equal(readPane(renamed, '说明', EN, ref), 'English original');
  assert.equal(readPane(renamed, '说明', ZH, ref), '中文原稿');
  assert.equal(readPane(renamed, '数量', ZH, ref), 3);
  // 重命名后两栏继续按本栏语言写入，仍不互相覆盖。
  let live = submit(renamed, '说明', EN, 'Renamed: English', ref);
  live = submit(live, '说明', ZH, '重命名后：中文', ref);
  assert.equal(readPane(live, '说明', EN, ref), 'Renamed: English');
  assert.equal(readPane(live, '说明', ZH, ref), '重命名后：中文');
  assert.equal(readPane(live, '说明', JA, ref), '日本語の原稿');
});

check('5b 共享图标：setElementIcon 真实写入最新快照，图标保存后两栏读同一图标且字段不丢', () => {
  const icon = { source: 'library', value: 'cpu' };
  const withIcon = documentMod.setElementIcon(base, TYPE, '原样本', icon).state;
  const saved = schema.getElement(withIcon.doc, originalRef);
  assert.ok(saved, '设置图标后元素应存在');
  assert.deepEqual(saved.icon, icon, '元素图标应写入共享元素');
  assert.equal(readPane(withIcon, '说明', EN), 'English original');
  assert.equal(readPane(withIcon, '说明', ZH), '中文原稿');
  // 清空图标也是共享写入
  const cleared = documentMod.setElementIcon(withIcon, TYPE, '原样本', null).state;
  assert.equal(schema.getElement(cleared.doc, originalRef).icon, undefined);
});

check('5c 检查器字段写入不改语言配置，也不改动其它字段 / 旧快照；最终旧快照与种子保持原样', () => {
  const oldSnapshot = base;
  let live = oldSnapshot;
  live = submit(live, '说明', EN, 'Config check EN');
  live = submit(live, '说明', ZH, 'Config check 中文');
  assert.deepEqual(
    live.doc.localization,
    { languages: [ZH, EN, JA], displayLanguage: ZH, sourceLanguage: ZH },
    '写入不得改 displayLanguage / languages / sourceLanguage',
  );
  assert.equal(readPane(live, '备注', EN), 'English note', '其它 localized 字段不受影响');
  assert.equal(readPane(live, '数量', ZH), 3, '其它共享字段不受影响');
  assert.equal(JSON.stringify(base), baseSerialized, '旧快照不应被就地修改');
  assert.equal(JSON.stringify(oldSnapshot), baseSerialized, '测试起点快照不应被就地修改');
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n双栏检查器 · 字段数据写入回归：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
