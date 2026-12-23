#!/usr/bin/env node
/**
 * 字段界面专项静态守卫（不启动 Electron / 不需要浏览器）。
 *
 * 守住本轮字段 UI 需求里最容易悄悄回归的约定：
 * 1. 五类多余展示 DOM（footer / 字数 / 多语言徽标 / 开关说明 / 类型徽标）不再渲染，
 *    同时真正校验错误（.field-error / .loom-settings-field-error，role="alert"）仍保留；
 * 2. 文件、颜色（色块按钮 + 点击展开调色盘）、三维向量在右栏与标题同行；
 * 3. 数组 / 字典数量只出现在标题右侧（原类型徽标位置），控件内部不再重复；
 * 4. vector3 在类型标签、字段设置、数组 / 字典默认值、表格、字典弹层里端到端支持；
 * 5. 枚举 combobox 的 listbox / aria-activedescendant / 键盘导航，以及向量三轴的可访问名称。
 *
 * 用法：node tests/field-ui.mjs   （失败退出码 1）
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

// 类型清单由注册表派生，读取实际导出而非约束实现必须为数组字面量。
const jiti = createJiti(import.meta.url);
const schemaModule = await jiti.import('../src/loom/schema.ts');
const labelsModule = await jiti.import('../src/loom/components/field-settings/labels.tsx');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];

function read(rel) {
  return readFileSync(join(root, rel), 'utf8');
}

function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error?.message || String(error) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert.includes = (text, needle, message) => {
  if (!text.includes(needle)) throw new Error(`${message}（缺少 ${JSON.stringify(needle)}）`);
};

assert.notIncludes = (text, needle, message) => {
  if (text.includes(needle)) throw new Error(`${message}（仍出现 ${JSON.stringify(needle)}）`);
};

assert.match = (text, re, message) => {
  if (!re.test(text)) throw new Error(`${message}（未匹配 ${re}）`);
};

assert.equal = (actual, expected, message) => {
  if (actual !== expected) throw new Error(`${message}（期望 ${expected}，实际 ${actual}）`);
};

/* ── 读取文件 ───────────────────────────────────────────────── */

const INSPECTOR = read('src/loom/components/Inspector.tsx');
const FIELD_ROW = read('src/loom/ui/FieldRow.tsx');
const SETTINGS_FIELD = read('src/loom/ui/SettingsField.tsx');
const BOOLEAN = read('src/loom/components/fields/BooleanField.tsx');
const STRING = read('src/loom/components/fields/StringField.tsx');
const FILE = read('src/loom/components/fields/FilePathField.tsx');
const COLOR = read('src/loom/components/fields/ColorField.tsx');
const VECTOR = read('src/loom/components/fields/Vector3Field.tsx');
const VECTOR_HELPER = read('src/loom/components/fields/vector3-input.ts');
const SCALAR_CONTROL = read('src/loom/components/fields/ScalarValueControl.tsx');
const ARRAY = read('src/loom/components/fields/ArrayField.tsx');
const DICT = read('src/loom/components/fields/DictField.tsx');
const ENUM = read('src/loom/components/fields/EnumField.tsx');
const SHARED = read('src/loom/components/fields/shared.tsx');
const SETTINGS_FORM = read('src/loom/components/field-settings/ScalarSpecForm.tsx');
const DEFAULT_EDITOR = read('src/loom/components/field-settings/DefaultValueEditor.tsx');
const FIELD_CONFIG = read('src/loom/components/field-settings/FieldConfigForm.tsx');
const LABELS = read('src/loom/components/field-settings/labels.tsx');
const ENUM_SETTINGS = read('src/loom/components/EnumSettingsPanel.tsx');
const TABLE_CARD = read('src/loom/components/TableCard.tsx');
const TABLE_SCALAR = read('src/loom/components/TableScalarCell.tsx');
const TABLE_DICT = read('src/loom/components/TableDictCell.tsx');
const TABLE_SETTINGS = read('src/loom/components/TableSettingsPopover.tsx');
const ELEMENT_CARD = read('src/loom/components/ElementCard.tsx');
const SWITCH = read('src/loom/ui/Switch.tsx');
const SCHEMA = read('src/loom/schema.ts');
const TYPES = read('src/loom/types.ts');
const LOCALES = ['en', 'es', 'ja'].map((lang) => [lang, read(`src/loom/i18n/locales/${lang}.ts`)]);

const REMOVED_DISPLAY_CLASSES = [
  'loom-field-row-footer',
  'loom-char-count',
  'loom-field-localized',
  'loom-switch-label',
  'loom-field-type',
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/* ── 1. 移除多余展示 DOM，保留真实校验错误与可访问名称 ────── */

check('五类多余展示类名不再出现在 src 的 TSX/TS 渲染代码中', () => {
  const files = walk(join(root, 'src')).filter((file) => /\.(tsx?|jsx?)$/.test(file));
  for (const cls of REMOVED_DISPLAY_CLASSES) {
    const hits = files.filter((file) => readFileSync(file, 'utf8').includes(cls));
    assert(
      hits.length === 0,
      `展示类名 .${cls} 仍出现在：${hits.map((file) => relative(root, file)).join(', ')}`,
    );
  }
});

check('FieldRow 不再有 footer 插槽，只保留标题 / 计数徽标 / 控件', () => {
  assert.notIncludes(FIELD_ROW, 'loom-field-row-footer', 'FieldRow 仍渲染 footer 类名');
  assert.notIncludes(FIELD_ROW, 'footerClassName', 'FieldRowProps 仍有 footerClassName');
  assert.notIncludes(FIELD_ROW, 'footer=', 'FieldRow 仍在渲染 footer 节点');
  assert.includes(FIELD_ROW, 'loom-field-row-label', 'FieldRow 缺少标题列');
  assert.includes(FIELD_ROW, 'loom-field-row-trailing', 'FieldRow 缺少标题右侧徽标槽');
  assert.includes(FIELD_ROW, 'loom-field-row-control', 'FieldRow 缺少控件列');
});

check('SettingsField 不再有 hint / footer，默认 inline 并由 FieldRow 排布', () => {
  assert.notIncludes(SETTINGS_FIELD, 'hint?:', 'SettingsField 仍声明 hint 属性');
  assert.notIncludes(SETTINGS_FIELD, 'hint=', 'SettingsField 仍消费 hint 属性');
  assert.notIncludes(SETTINGS_FIELD, 'footer=', 'SettingsField 仍消费 footer 属性');
  assert(/inline = true/.test(SETTINGS_FIELD), 'SettingsField inline 默认值应为 true');
  assert(/stacked=\{\s*!inline\s*\}/.test(SETTINGS_FIELD), 'SettingsField 应传 stacked={!inline}');
  assert.includes(SETTINGS_FIELD, 'loom-settings-label', 'SettingsField 应保留 .loom-settings-label');
});

check('设置面板不再以 hint= 传递说明文字（真正的校验错误仍作为 children 渲染）', () => {
  assert.notIncludes(ENUM_SETTINGS, 'hint=', 'EnumSettingsPanel 仍在用 hint 属性');
  assert.notIncludes(SETTINGS_FORM, 'hint=', 'ScalarSpecForm 仍在用 hint 属性');
  for (const testid of ['config-card-width-error', 'config-card-height-error', 'config-card-radius-error']) {
    assert.includes(ENUM_SETTINGS, testid, '设置面板缺少真正的校验错误节点');
  }
  assert.includes(ENUM_SETTINGS, 'loom-settings-field-error', '设置面板缺少校验错误样式类');
});

check('BooleanField 不再渲染开启/关闭文字，开关仍带 aria-label 与 role=switch', () => {
  assert.notIncludes(BOOLEAN, 'loom-switch-label', 'BooleanField 仍渲染开关文字');
  assert.notIncludes(BOOLEAN, "t('开启')", 'BooleanField 仍引用开启文案');
  assert.includes(BOOLEAN, 'label={ariaLabel}', 'BooleanField 的 Switch 未传可访问名称');
  assert.includes(SWITCH, 'role="switch"', 'Switch 缺少 role=switch');
  assert.includes(SWITCH, 'aria-checked={checked}', 'Switch 缺少 aria-checked');
  assert.includes(SWITCH, 'aria-label={label}', 'Switch 缺少 aria-label');
  assert.match(BOOLEAN, /feedback\.error[\s\S]*?role="alert"/, 'BooleanField 丢了提交错误提示');
});

check('StringField 移除字数计数，仍保留 maxLength 限制与错误提示', () => {
  assert.notIncludes(STRING, 'loom-char-count', 'StringField 仍渲染字数计数');
  assert.notIncludes(STRING, 'loom-string-foot', 'StringField 仍渲染字数脚注');
  assert.notIncludes(STRING, 'loom-string-row', 'StringField 仍保留只含输入框的多余行容器');
  assert.includes(STRING, 'maxLength={maxLength}', 'StringField 丢了 maxLength 限制');
  assert.includes(STRING, 'role="alert"', 'StringField 丢了错误提示');
  assert.includes(STRING, 'aria-label={ariaLabel}', 'StringField 丢了输入框的可访问名称');
});

check('Inspector 不再渲染多语言徽标 / 类型徽标 / 说明 footer，保留校验错误与可访问名称', () => {
  for (const cls of REMOVED_DISPLAY_CLASSES) {
    assert.notIncludes(INSPECTOR, cls, `Inspector 仍渲染 .${cls}`);
  }
  assert.notIncludes(INSPECTOR, 'footer=', 'Inspector 仍向 FieldRow 传 footer');
  assert.notIncludes(INSPECTOR, 'fieldHint', 'Inspector 仍保留说明文本提示逻辑');
  assert.includes(INSPECTOR, 'data-localized=', 'Inspector 应保留非视觉的 data-localized 状态');
  assert.includes(INSPECTOR, 'ariaLabel={controlLabel}', 'Inspector 未给控件传可访问名称');
  assert.includes(INSPECTOR, 'role="alert"', 'Inspector 丢了重命名 / 图标错误的 role=alert');
});

/* ── 2. 右栏同行：文件 / 颜色 / 向量 ───────────────────────── */

check('isInlineField：整数/小数/布尔/枚举/文件/颜色/三维向量/非 multiline 文本 = 一行', () => {
  const start = INSPECTOR.indexOf('function isInlineField');
  assert(start >= 0, 'Inspector 缺少 isInlineField');
  const body = INSPECTOR.slice(start, INSPECTOR.indexOf('\n}', start));
  for (const type of ['integer', 'decimal', 'boolean', 'enum', 'file', 'color', 'vector3']) {
    assert(new RegExp(`case '${type}':`).test(body), `isInlineField 缺少 case '${type}'`);
  }
  assert(/case 'string':[\s\S]*?return !field\.multiline;/.test(body), '短文本判定应为 !field.multiline');
  assert(/default:\s*return false;/.test(body), 'isInlineField 默认应保持纵向（长文本 / 数组 / 字典）');
});

check('Inspector 的字段行使用 stacked={!inline}，并在一行式里传 compact/inline', () => {
  const start = INSPECTOR.indexOf('<FieldRow');
  const tag = INSPECTOR.slice(start, INSPECTOR.indexOf('</FieldRow>', start));
  assert(/stacked=\{\s*!inline\s*\}/.test(tag), 'FieldRow 缺少 stacked={!inline}');
  assert(!/loom-field-tags/.test(tag), 'FieldRow 不应再有旧徽标容器');
  assert(/className="loom-inspector-field"/.test(tag), 'FieldRow 应挂 .loom-inspector-field');
  assert(/compact=\{inline\}/.test(INSPECTOR), '一行式字段应传 compact={inline}');
  assert(/inline=\{inline\}/.test(INSPECTOR), '一行式字段应传 inline={inline}');
});

check('文件字段：标题 + 输入框 + 选择器同处 .loom-file-row，选择器有可访问名称', () => {
  assert.match(
    FILE,
    /className="loom-file-row"[\s\S]*?data-testid=\{`\$\{anchorId\}-input`\}[\s\S]*?data-testid=\{`\$\{anchorId\}-pick`\}[\s\S]*?data-testid=\{`\$\{anchorId\}-reveal`\}/,
    '文件输入 / 选择 / 打开目录应同处 .loom-file-row',
  );
  assert.includes(FILE, 'aria-label={`${t(\'选择文件\')}：${ariaLabel}`}', '文件选择按钮缺少含字段名的可访问名称');
  assert.includes(FILE, 'aria-label={ariaLabel}', '文件路径输入缺少可访问名称');
  assert.includes(FILE, 'aria-label={t(\'打开所在目录\')}', '打开目录按钮缺少可访问名称');
  assert.includes(FILE, 'role="alert"', 'FilePathField 丢了错误提示');
  assert(/compact \? 'is-compact'/.test(FILE), 'FilePathField 应保留 compact 类');
});

check('颜色字段：一行式走 compact 色块按钮，点击后才展开调色盘，并保留键盘关闭 / 焦点归还', () => {
  assert.match(INSPECTOR, /case 'color':\s*return 'field-color';/, 'Inspector 颜色字段 testid 前缀丢了');
  assert(/compact=\{inline\}/.test(INSPECTOR), 'Inspector 应把 inline 作为 compact 传给颜色字段');
  assert.includes(COLOR, 'loom-color-compact', '颜色字段缺少色块按钮');
  assert.includes(COLOR, 'aria-haspopup="dialog"', '色块按钮缺少 aria-haspopup');
  assert.includes(COLOR, 'aria-expanded={open}', '色块按钮缺少 aria-expanded');
  assert.includes(COLOR, 'aria-label={ariaLabel || t(\'选择颜色\')}', '色块按钮缺少可访问名称');
  assert.includes(COLOR, 'setOpen((previous) => !previous)', '点击色块按钮应切换调色盘展开状态');
  assert.includes(COLOR, "createPortal(", '调色盘仍应通过浮层展开');
  assert.includes(COLOR, 'role="dialog"', '调色盘浮层缺少 dialog 语义');
  assert.includes(COLOR, "event.key === 'Escape'", '调色盘缺少 Esc 关闭');
  assert.includes(COLOR, 'triggerRef.current?.focus', '调色盘关闭后应归还焦点到色块按钮');
  assert.includes(COLOR, 'if (!compact) {', '非 compact 的整块调色盘路径被破坏');
  assert.includes(COLOR, 'ColorPickerPanel', '颜色字段未复用已有调色盘');
});

/* ── 3. 数组 / 字典数量在标题右侧且不重复 ─────────────────── */

check('ArrayField / DictField 不再渲染列表头计数', () => {
  for (const [name, text] of [['ArrayField', ARRAY], ['DictField', DICT]]) {
    assert.notIncludes(text, 'loom-list-head', `${name} 仍渲染列表头`);
    assert.notIncludes(text, 'loom-list-count', `${name} 仍渲染计数`);
    assert.notIncludes(text, "t('{count} 项'", `${name} 仍渲染条目数量文案`);
  }
});

check('Inspector 把数组 / 字典数量放在 FieldRow 标题右侧（trailing）', () => {
  assert.includes(INSPECTOR, 'function collectionCount', 'Inspector 缺少集合数量计算');
  const start = INSPECTOR.indexOf('<FieldRow');
  const tag = INSPECTOR.slice(start, INSPECTOR.indexOf('</FieldRow>', start));
  assert(/trailing=\{[\s\S]*?count !== null[\s\S]*?loom-field-count[\s\S]*?data-testid="field-count"/.test(tag), '计数徽标应在 FieldRow trailing 中');
  assert(/t\('\{count\} 项', \{ count \}\)/.test(tag), '计数徽标应显示「{count} 项」');
  assert(/field\.type === 'array'/.test(INSPECTOR.slice(INSPECTOR.indexOf('function collectionCount'), INSPECTOR.indexOf('function languageLabel'))), '计数应覆盖数组');
  assert(/field\.type === 'dict'/.test(INSPECTOR.slice(INSPECTOR.indexOf('function collectionCount'), INSPECTOR.indexOf('function languageLabel'))), '计数应覆盖字典');
  assert.includes(INSPECTOR, 'data-testid="reference-field-count"', '对照栏的数组 / 字典数量也应显示在标题右侧');
});

/* ── 4. 三维向量端到端 ─────────────────────────────────────── */

check('模型契约：vector3 标量类型、Vector3Value {x,y,z}、isVector3Value', () => {
  assert.includes(TYPES, "| 'vector3'", 'ScalarType 未包含 vector3');
  assert.match(TYPES, /interface Vector3Value\s*\{[\s\S]*?x: number;[\s\S]*?y: number;[\s\S]*?z: number;[\s\S]*?\}/, 'Vector3Value 应为 {x,y,z}');
  assert.includes(SCHEMA, 'export function isVector3Value', 'schema 未导出 isVector3Value');
});

check('类型标签与下拉顺序与模型 FIELD_TYPES / SCALAR_TYPES 一致', () => {
  assert.equal(labelsModule.FIELD_TYPE_LABELS.vector3, '三维向量', 'FIELD_TYPE_LABELS 缺少 vector3');
  assert.equal(labelsModule.SCALAR_TYPE_LABELS.vector3, '三维向量', 'SCALAR_TYPE_LABELS 缺少 vector3');
  const schemaScalars = schemaModule.SCALAR_TYPES.join(',');
  assert.equal(labelsModule.SCALAR_TYPE_OPTIONS.join(','), schemaScalars, 'SCALAR_TYPE_OPTIONS 与 schema.SCALAR_TYPES 顺序不一致');
  assert.equal(labelsModule.SCALAR_TYPE_OPTIONS.map((type) => labelsModule.SCALAR_TYPE_LABELS[type]).join(','), '整数,小数,字符串,布尔,选择,文件地址,颜色,三维向量', '标量标签未由注册表提供');
  const schemaFields = schemaModule.FIELD_TYPES.join(',');
  assert.equal(labelsModule.FIELD_TYPE_OPTIONS.join(','), schemaFields, 'FIELD_TYPE_OPTIONS 与 schema.FIELD_TYPES 顺序不一致');
});

check('Inspector：vector3 标题 + X/Y/Z 三轴输入同行，带 anchor / 可访问名称', () => {
  assert.match(INSPECTOR, /case 'vector3':\s*return 'field-vector3';/, 'scalarAnchor 缺少 vector3');
  assert.includes(INSPECTOR, 'compact={inline}', 'Inspector 未把 inline/compact 传给向量控件');
  assert.includes(SCALAR_CONTROL, "case 'vector3':", 'ScalarValueControl 缺少 vector3 分支');
  assert.includes(SCALAR_CONTROL, '<Vector3Field', 'ScalarValueControl 未渲染 Vector3Field');
  assert.includes(SCALAR_CONTROL, 'inline={inline}', 'ScalarValueControl 未把 inline 传给 Vector3Field');
  assert.includes(SCALAR_CONTROL, 'compact={compact}', 'ScalarValueControl 未把 compact 传给 Vector3Field');
  assert.includes(VECTOR, 'role="group"', 'Vector3Field 缺少分组语义');
  assert.includes(VECTOR, 'aria-label={ariaLabel}', 'Vector3Field 分组缺少可访问名称');
  assert.includes(VECTOR, "data-testid={`${anchorId}-${axis}`}", 'Vector3Field 三轴输入缺少独立 testid');
  assert.includes(VECTOR, "t('{label} {axis} 坐标'", 'Vector3Field 三轴输入缺少含字段名与轴名的可访问名称');
  assert.includes(VECTOR, 'role="alert"', 'Vector3Field 缺少校验错误提示');
  assert.includes(VECTOR, 'onCommit({ ...current, [axis]: plan.value })', 'Vector3Field 提交时应构造完整 {x,y,z}');
  assert.includes(VECTOR, 'VECTOR3_AXES.map((axis)', 'Vector3Field 必须渲染 X/Y/Z 三轴');
  assert.match(VECTOR_HELPER, /VECTOR3_AXES[^\n]*\['x', 'y', 'z'\]/, 'vector3-input helper 必须提供 X/Y/Z 三轴');
  for (const helper of ['draftsFromVector3', 'planVectorAxisCommit', 'planVectorAxisNudge']) {
    assert.includes(VECTOR, helper, `Vector3Field 未复用纯逻辑 ${helper}`);
  }
  assert.notIncludes(VECTOR, 'formatNumberInput', 'Vector3Field 不应再用会四舍五入的 formatNumberInput');
  assert.notIncludes(VECTOR, 'roundTo', 'Vector3Field 不应再对步进候选做舍入');
  assert.notIncludes(VECTOR_HELPER, 'toFixed', 'vector3-input helper 不应舍入坐标');
});

check('字段设置：vector3 可选，配置 step/min/max 与默认值三分量', () => {
  assert.includes(SETTINGS_FORM, "case 'vector3':", 'ScalarSpecForm 缺少 vector3 分支');
  assert.match(
    SETTINGS_FORM,
    /function Vector3SpecFields[\s\S]*?spec\.min[\s\S]*?spec\.max[\s\S]*?spec\.step/,
    'Vector3SpecFields 应配置 min/max/step',
  );
  assert.includes(SETTINGS_FORM, "testId={`${prefix}min`}", 'vector3 缺少最小值输入');
  assert.includes(SETTINGS_FORM, "testId={`${prefix}max`}", 'vector3 缺少最大值输入');
  assert.includes(SETTINGS_FORM, "testId={`${prefix}step`}", 'vector3 缺少步长输入');
  assert.includes(SETTINGS_FORM, "testId={`${prefix}default-${axis}`}", 'vector3 默认值三轴缺少 testid');
  assert.match(SETTINGS_FORM, /role="group" aria-label=\{defaultAria\}/, 'vector3 默认值三轴缺少分组名称');
  assert.includes(FIELD_CONFIG, 'SCALAR_TYPE_OPTIONS', '字段类型下拉未使用包含 vector3 的 SCALAR_TYPE_OPTIONS');
  assert.includes(ENUM_SETTINGS, "case 'vector3':", '字段摘要缺少 vector3');
  assert.match(ENUM_SETTINGS, /case 'vector3':[\s\S]*?t\('三维向量'\)/, '字段摘要缺少三维向量标签');
  assert.includes(SHARED, "case 'vector3':", 'scalarTypeLabel 缺少 vector3');
  assert.includes(TABLE_SETTINGS, "vector3: '三维向量'", '表格设置弹层的类型标签缺少 vector3');
});

check('数组 / 字典默认值编辑器与设置表单复用 vector3 三轴控件', () => {
  assert.includes(DEFAULT_EDITOR, "case 'vector3':", 'DefaultValueEditor 的 ScalarValueControl 缺少 vector3 分支');
  assert.includes(DEFAULT_EDITOR, 'isVector3Value(value)', '默认值编辑器未收窄 Vector3Value');
  assert.includes(DEFAULT_EDITOR, 'testId={testId ? `${testId}-${axis}` : undefined}', '默认值编辑器三轴缺少 testid');
  assert.includes(DEFAULT_EDITOR, 'ariaLabel={`${ariaLabel} ${axis.toUpperCase()}`}', '默认值编辑器三轴缺少可访问名称');
  const scalarControl = SETTINGS_FORM.slice(SETTINGS_FORM.indexOf("case 'vector3':"), SETTINGS_FORM.indexOf('default:', SETTINGS_FORM.indexOf("case 'vector3':")));
  assert(/Vector3SpecFields/.test(scalarControl), '数组 / 字典的共享 ScalarSpecForm 未走 vector3 分支');
});

check('表格端到端：Vector3Cell 三轴输入、列宽默认值、字典弹层加宽', () => {
  assert.includes(TABLE_SCALAR, "spec.type === 'vector3'", 'TableScalarCell 缺少 vector3 分发');
  assert.includes(TABLE_SCALAR, 'function Vector3Cell', 'TableScalarCell 缺少 Vector3Cell');
  assert.includes(TABLE_SCALAR, 'data-testid={`table-vector-${axis}`}', '表格三轴输入缺少 testid');
  assert.includes(TABLE_SCALAR, 'aria-label={`${groupLabel} ${axis.toUpperCase()}`}', '表格三轴输入缺少可访问名称');
  assert.includes(TABLE_CARD, 'normalizeScalarValue(spec, value, doc)', 'TableCard 未规范化向量值');
  assert.includes(TABLE_CARD, 'ariaLabel={field.name}', 'TableCard 未向表格标量控件传字段名');
  assert.includes(TABLE_DICT, 'popoverWidth', '字典弹层未按向量值加宽');
  assert.includes(TABLE_DICT, "field.value.type === 'vector3'", '字典弹层未识别向量值类型');
  assert.includes(TABLE_DICT, 'ariaLabel={', '字典弹层向量值缺少可访问名称');
  assert.includes(ELEMENT_CARD, 'formatFieldValue(field, element.values[field.name], doc)', '列表卡片应继续由模型格式化向量值');
});

/* ── 5. 可访问性：枚举 combobox 与向量 / 数组 / 字典复用 ──── */

check('EnumCombo：combobox + listbox/option + aria-activedescendant + 键盘导航', () => {
  assert.includes(ENUM, 'role="combobox"', '枚举输入缺少 role=combobox');
  assert.includes(ENUM, 'aria-expanded={open}', '枚举输入缺少 aria-expanded');
  assert.includes(ENUM, 'aria-controls={open ? listboxId : undefined}', '枚举输入缺少 aria-controls');
  assert.includes(ENUM, 'aria-activedescendant={open && highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined}', '枚举输入缺少 aria-activedescendant');
  assert.includes(ENUM, 'aria-autocomplete="list"', '枚举输入缺少 aria-autocomplete');
  assert.includes(ENUM, 'role="listbox"', '候选列表缺少 role=listbox');
  assert.includes(ENUM, 'role="option"', '候选缺少 role=option');
  assert.includes(ENUM, 'aria-selected={active}', '候选项缺少 aria-selected');
  assert.includes(ENUM, "event.key === 'ArrowDown'", '枚举缺少 ArrowDown 键盘导航');
  assert.includes(ENUM, "event.key === 'ArrowUp'", '枚举缺少 ArrowUp 键盘导航');
  assert.includes(ENUM, 'setActiveIndex(', '枚举未维护高亮项状态');
  assert.includes(ENUM, 'is-highlighted', '枚举缺少键盘高亮项类名');
  assert.includes(ENUM, 'id={optionId(index)}', '候选项缺少与 aria-activedescendant 对应的 id');
  assert.includes(ENUM, 'onMouseEnter={() => setActiveIndex(index)}', '鼠标悬停应同步高亮项');
  assert.includes(ENUM, 'role="alert"', '枚举错误提示丢了 role=alert');
});

check('标量控件在数组 / 字典中复用：向量与枚举可访问名称按项/键区分', () => {
  assert.includes(ARRAY, '<ScalarValueControl', '数组未复用 ScalarValueControl');
  assert.includes(DICT, '<ScalarValueControl', '字典未复用 ScalarValueControl');
  assert.includes(DICT, '<EnumCombo', '字典枚举键未复用 EnumCombo');
  assert.includes(ARRAY, 'ariaLabel={t(\'第 {index} 项\', { index: index + 1 })}', '数组项缺少含序号的 ariaLabel');
  assert.includes(DICT, 'ariaLabel={t(\'键「{key}」的值\', { key })}', '字典值缺少含键名的 ariaLabel');
  assert.includes(DICT, 'ariaLabel={t(\'第 {index} 个字典键\', { index: index + 1 })}', '字典键缺少含序号的 ariaLabel');
  assert.includes(DICT, 'ariaLabel={t(\'新字典键\')}', '新增字典键缺少 ariaLabel');
  assert.includes(ARRAY, "role={ariaLabel ? 'group' : undefined}", '数组缺少分组语义');
  assert.includes(DICT, "role={ariaLabel ? 'group' : undefined}", '字典缺少分组语义');
  assert.includes(INSPECTOR, 'ariaLabel={controlLabel}', 'Inspector 缺少含语言的控件可访问名称');
  assert.includes(INSPECTOR, "const controlLabel = localized ? `${field.name}（${activeLanguage}）` : field.name;", '多语言字段应将当前语言保留在可访问名称里');
});

/* ── 6. 新增文案四语齐备 ───────────────────────────────────── */

check('新增三维向量文案在 en / es / ja 中齐备', () => {
  const keys = [
    '三维向量',
    '三维向量默认值',
    '三维向量新项默认值',
    '三维向量最小值',
    '三维向量最大值',
    '三维向量步长',
    '{label} {axis} 坐标',
    '步长',
  ];
  for (const [lang, text] of LOCALES) {
    for (const key of keys) {
      assert(text.includes(`'${key}':`), `${lang} 缺少文案「${key}」`);
    }
  }
});

check('设置面板不再渲染 .loom-settings-section-title（分类设置 / 字段列表标题），添加字段按钮仍在 footer', () => {
  const panel = read('src/loom/components/EnumSettingsPanel.tsx');
  assert(!panel.includes('loom-settings-section-title'), '设置面板不应再渲染区块标题 .loom-settings-section-title');
  assert(!panel.includes("t('分类设置')"), '类型页不应再渲染「分类设置」标题');
  assert(!panel.includes("t('字段列表')"), '字段页不应再渲染「字段列表」标题');
  const footerStart = panel.indexOf('<footer className="settings-panel-foot">');
  const footerEnd = panel.indexOf('</footer>', footerStart);
  assert(footerStart >= 0 && footerEnd > footerStart, 'settings-panel-foot footer 结构应保留');
  const footer = panel.slice(footerStart, footerEnd);
  assert(footer.includes('data-testid="settings-add-field"'), '添加字段按钮应保留在 footer 中');
  assert(footer.includes("tab === 'fields'"), '添加字段按钮应仅在字段页签显示');
  assert(footer.includes('settings-panel-foot-actions'), '取消 / 保存按钮组应保留在 footer 右侧');
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n字段界面专项守卫：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
