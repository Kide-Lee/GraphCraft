#!/usr/bin/env node
/**
 * 检查器头部 / 多语言双栏可写守卫（纯静态，不启动 Electron / 不构建 / 不需要浏览器）。
 *
 * 当前用户语义（旧「左栏只读对照 + 语言代码恒显 + 占位 span」已废弃）：
 *
 *   ┌────┐  科技                      [语言 zh-CN][显隐][删除][关闭]  ← 右栏（编辑语言）
 *   │图标│  精密装配 ✎
 *   └────┘
 *   ┌────┐  科技                      [语言 zh-CN][关闭]             ← 左栏（左栏语言；无隐藏/删除，无占位）
 *   │图标│  精密装配 ✎
 *   └────┘
 *
 * 覆盖：
 *  A. 共享头部：两栏共用唯一 inspectorHead / 唯一可写面板；reference 只表示左位置与
 *     testid / aria，不再有 editable 或只读提前返回。两栏图标均可点（选图标）、名称
 *     均可重命名、字段均为可写控件；仅右栏渲染显隐 / 删除；没有占位 span / CSS。
 *     语言按钮：单栏纯图标 28×28；仅双栏（exitComparison）渲染语言代码并带
 *     --with-code 自适应宽度。
 *  B. App 状态链：editLanguage（右栏）、referenceLanguage（左栏局部，不写 doc）、
 *     comparisonDismissed（双栏两侧关闭只置 true）；任一栏重选语言复位 dismissed；
 *     新建 / 打开 / 示例重置；移除数据语言回退 null；双栏页面配置不被写入。
 *  C. 写入调用链：Inspector 只把「本栏语言 + 控件原始新值」交给 onCommitFieldValue；
 *     两栏和单栏都绑 handleInspectorFieldValue；它在 runMutation 回调内把最新 state
 *     交给 commitInspectorFieldValue（基于最新 raw 用 withLocalizedValue 合并后走
 *     setFieldValue）；Canvas / Table 的原 handleChangeValue 保持不变。写入 props
 *     必填，不保留旧整映射 fallback。
 *  D. 语言菜单 / 键盘焦点逻辑保留；选中当前语言也调用 onLanguageChange（可重开双栏）。
 *  E. CSS：单栏语言按钮 28×28 纯图标；带 --with-code 才自适应宽度；占位 / hint /
 *     旧只读展示类全部移除；两栏共用的面板宽度规则相等（352px，窄屏 min(336px, 82vw)），
 *     无 reference 特例；无颜色字面量进入头部 / 语言菜单区、无 !important、字号只用四 token。
 *  F. 文案：en / ja / es 齐备「左栏「{name}」」；废弃「只读对照」「对照翻译」文案已清理。
 *  G. 数据回归脚本 tests/inspector-write.mjs 存在并引用真实写入模块（可执行回归单独运行）。
 *
 * 说明：本脚本是源码级静态守卫；真实数据写入行为由 tests/inspector-write.mjs 实际执行
 * schema / document / inspectorWrite 验证，未在 Electron 中实机点击。
 *
 * 用法：node tests/inspector-header.mjs   （失败退出码 1）
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n');
}

const results = [];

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

const INSPECTOR = read('src/loom/components/Inspector.tsx');
const CSS = read('src/loom/components/inspector.css');
const STYLES = read('src/styles.css');
const APP = read('src/loom/App.tsx');
const WRITE = read('src/loom/inspectorWrite.ts');
const WRITE_TEST = read('tests/inspector-write.mjs');
const LOCALES = ['en', 'ja', 'es'].map((lang) => [lang, read(`src/loom/i18n/locales/${lang}.ts`)]);

/* ── 源码切片 ─────────────────────────────────────────────── */

const headDeclStart = INSPECTOR.indexOf('  const inspectorHead = (');
const paneStart = INSPECTOR.indexOf('  /* ── 两栏共用的可写面板');
assert(headDeclStart >= 0, 'Inspector.tsx 找不到 inspectorHead 定义');
assert(paneStart > headDeclStart, 'Inspector.tsx 找不到统一可写面板注释（应在共享头部之后）');
const HEAD_DECL = INSPECTOR.slice(headDeclStart, paneStart);
const PANE = INSPECTOR.slice(paneStart);
const HEAD_OPEN = '<div className="panel-head loom-inspector-head">';
const headOpenAt = HEAD_DECL.indexOf(HEAD_OPEN);
assert(headOpenAt >= 0, 'inspectorHead 缺少 .panel-head.loom-inspector-head 根节点');
const headCloseAt = HEAD_DECL.lastIndexOf('  );');
assert(headCloseAt > headOpenAt, 'inspectorHead 定义结尾异常');
const HEAD = HEAD_DECL.slice(headOpenAt, headCloseAt);
const PROPS = (() => {
  const from = INSPECTOR.indexOf('export interface InspectorProps {');
  const to = INSPECTOR.indexOf('\n}', from);
  assert(from >= 0 && to > from, '找不到 InspectorProps 接口');
  return INSPECTOR.slice(from, to);
})();

function sliceBetween(text, from, to, label) {
  const start = text.indexOf(from);
  const end = start < 0 ? -1 : text.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, `找不到源码区段：${label || `${from} → ${to}`}`);
  return text.slice(start, end);
}

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

/** 返回从 start（某个开标签的 '<'）起开标签结束的 '>' 下标，跳过 `{...}` 表达式里的 '>'（如箭头函数）。 */
function tagEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '>' && depth === 0) return i;
  }
  return -1;
}

/* ── CSS 小工具 ───────────────────────────────────────────── */

function cssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(^|\\n)\\s*${escaped}\\s*\\{`).exec(css);
  if (!match) return null;
  const start = css.indexOf('{', match.index);
  let depth = 0;
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start + 1, i);
    }
  }
  return null;
}

function requiredBlock(css, selector) {
  const block = cssBlock(css, selector);
  assert(block !== null, `CSS 缺少规则 ${selector}`);
  return block;
}

function includesValue(block, property, fragment, label) {
  const match = new RegExp(`(?:^|[;\\n])\\s*${property}\\s*:\\s*([^;]+);`).exec(block);
  assert(match, `${label} 缺少 ${property} 声明`);
  const value = match[1].replace(/\s+/g, ' ').trim();
  assert(value.includes(fragment), `${label} 的 ${property} 应包含「${fragment}」，实际：${value}`);
  return value;
}

function excludesProperty(block, property, label) {
  const match = new RegExp(`(?:^|[;\\n])\\s*${property}\\s*:`, 'm');
  assert(!match.test(block), `${label} 不应再声明 ${property}`);
}

const ALLOWED_FONT_SIZE = /^var\(\s*--gc-font-(title|subtitle|body|hint)\s*\)$/;

/* ══ A. 头部：两栏同构、全部可写、仅左栏无隐藏 / 删除 ═══════ */

check('A1 只有一个共享 inspectorHead 与一个可写面板；reference 只表示左位置，不再有只读分支 / editable', () => {
  assert(countOf(INSPECTOR, HEAD_OPEN) === 1, `共享头部应只定义一次，实际 ${countOf(INSPECTOR, HEAD_OPEN)} 次`);
  assert(countOf(INSPECTOR, '{inspectorHead}') === 1, '唯一可写面板应只渲染一次共享 inspectorHead');
  assert(PANE.includes('{inspectorHead}'), '可写面板没有渲染共享 inspectorHead');
  assert(countOf(INSPECTOR, '<aside') === 1, '两栏应共用同一个 <aside> 渲染，不再保留单独的只读面板');
  assert(!/if\s*\(\s*reference\s*\)\s*\{/.test(INSPECTOR), '不应再有 if (reference) 提前返回只读面板');
  assert(!INSPECTOR.includes('editable'), '不应保留 editable 读写二分开关');
  assert(!/readOnly|readonly/.test(INSPECTOR), '不应再以只读开关控制字段控件');
  for (const snippet of [
    'className={paneClassName}',
    'data-testid={paneTestId}',
    'data-mode={paneMode}',
    'aria-label={paneAriaLabel}',
    "const paneClassName = reference",
    "const paneTestId = reference ? 'inspector-reference' : 'inspector';",
    "const paneMode = reference ? 'reference' : 'edit';",
    "t('左栏「{name}」', { name: displayName })",
    "t('编辑「{name}」', { name: displayName })",
  ]) {
    assert(INSPECTOR.includes(snippet), `可写面板缺少：${snippet}`);
  }
  assert(!INSPECTOR.includes('只读对照'), 'Inspector 仍引用旧只读对照语义');
});

check('A2 头部根节点：左侧元素信息在前，右侧 .loom-inspector-actions 为直接兄弟且排在最后', () => {
  const identityAt = HEAD.indexOf('<div className="loom-inspector-identity">');
  const actionsAt = HEAD.indexOf('<div className="loom-inspector-actions">');
  assert(identityAt >= 0, '缺少 .loom-inspector-identity');
  assert(actionsAt > identityAt, '.loom-inspector-actions 应在左侧元素信息之后');
  assert(
    HEAD.slice(0, actionsAt).trimEnd().endsWith('</div>'),
    '右侧按钮组应位于左侧元素信息之外（不能嵌在 identity / 主信息列 / 类型行里）',
  );
  assert(HEAD.slice(actionsAt).trimEnd().endsWith('</div>'), '按钮组之后不应再有其它头部子块');
  const headMain = sliceBetween(HEAD, '<div className="loom-inspector-head-main">', '<div className="loom-inspector-actions">', '主信息列');
  assert(headMain.includes('loom-inspector-type-row'), '主信息列缺少类型行');
  assert(headMain.includes('loom-inspector-title-row'), '主信息列缺少名称行');
  assert(
    headMain.indexOf('loom-inspector-type-row') < headMain.indexOf('loom-inspector-title-row'),
    '类型行应在名称行之前',
  );
  assert(!headMain.includes('inspector-toggle-visible') && !headMain.includes('inspector-delete'), '显隐 / 删除按钮应只在右侧按钮组');
});

check('A3 图标位：两栏都是可点击 button，均打开 IconPicker；无静态 span / editable 条件分支', () => {
  assert(INSPECTOR.includes('size={24}'), '图标位 glyph 仍应为 24px');
  const iconStart = HEAD.indexOf('className="loom-element-icon-btn"');
  assert(iconStart > 0, '缺少共用的图标按钮 .loom-element-icon-btn');
  const btnStart = HEAD.lastIndexOf('<button', iconStart);
  const btnEnd = HEAD.indexOf('</button>', iconStart);
  assert(btnStart >= 0 && btnEnd > btnStart, '图标位应为 button');
  const iconBtn = HEAD.slice(btnStart, btnEnd + '</button>'.length);
  assert(iconBtn.includes('type="button"'), '图标按钮缺少 type=button');
  assert(iconBtn.includes('data-testid={iconPickerTestId}'), '图标按钮应绑定两栏区分 testid');
  assert(iconBtn.includes('onClick={() => setIconPickerOpen(true)}'), '点击图标应打开 IconPicker');
  assert(iconBtn.includes("aria-label={t('选择元素图标')}") && iconBtn.includes("title={t('选择元素图标')}"), '图标按钮缺少可访问名 / title');
  assert(iconBtn.includes('aria-haspopup="dialog"'), '图标按钮应声明 aria-haspopup="dialog"');
  assert(iconBtn.includes('data-testid={iconGlyphTestId}') && iconBtn.includes('aria-hidden="true"') && iconBtn.includes('{editorIcon}'), '图标位 glyph 应保留 aria-hidden 并渲染 editorIcon');
  assert(!HEAD.includes('loom-element-icon-btn--static'), '头部不应再保留对照栏静态图标 span 分支');
  assert(!/<span[^>]*loom-element-icon-btn/.test(HEAD), '图标位不可再是静态 span');
  assert(INSPECTOR.includes("const iconPickerTestId = reference ? 'reference-element-icon-picker' : 'element-icon-picker';"), '左右栏图标按钮 testid 应区分');
  assert(INSPECTOR.includes("const iconGlyphTestId = reference ? 'reference-element-icon' : 'element-icon';"), '左右栏图标 glyph testid 应区分');
  assert(PANE.includes('onChange={(next) => setElementIcon(next)}'), '两栏面板的 IconPicker 应接 setElementIcon（共享图标写入）');
  assert(PANE.includes('{iconPickerOpen && ('), 'IconPicker 应对两栏无条件可用');
  assert(INSPECTOR.includes('const result = onSetElementIcon(element.type, element.name, next);'), '两栏图标写入应直接调用 onSetElementIcon（必填）');
});

check('A4 类型行 / 名称行：两栏都可重命名；编辑按钮、输入框、错误均不再受 editable 限制', () => {
  const typeStart = HEAD.indexOf('<div className="loom-inspector-type-row">');
  const typeEnd = HEAD.indexOf('</div>', typeStart) + '</div>'.length;
  const typeRow = HEAD.slice(typeStart, typeEnd);
  assert(typeRow.includes('className="loom-type-dot"'), '类型行缺少类型色点');
  assert(typeRow.includes('loom-eyebrow-type loom-inspector-type'), '类型行缺少 .loom-inspector-type');
  assert(typeRow.includes('{type.name}') && typeRow.includes('title={type.name}'), '类型行应显示类型名并保留完整 title');
  assert(!typeRow.includes('<button') && !typeRow.includes('data-testid='), '类型行不应混入按钮 / 可定位控件');
  assert(!typeRow.includes('个字段'), '类型不应再附带字段数量副标题');

  assert(HEAD.includes('{editingName ? ('), '名称输入框渲染不应再受 editable 限制');
  assert(!/editable\s*&&\s*editingName/.test(HEAD), '名称输入框仍被 editable 限制');
  assert(/data-testid=\{nameInputTestId\}[\s\S]*?onBlur=\{\(\) => commitName\('blur'\)\}/.test(HEAD), '名称输入框应保留 blur 提交');
  assert(HEAD.includes('data-testid={nameTextTestId}'), '名称 h2 应绑定两栏区分 testid');
  assert(HEAD.includes('className="panel-title loom-inspector-name"'), '名称 h2 应保留 panel-title + loom-inspector-name');
  assert(HEAD.includes('title={displayName}') && HEAD.includes('{displayName}'), '名称 h2 应显示本栏解析名并保留完整 title');
  assert(HEAD.includes('{!editingName && ('), '编辑按钮应对两栏都渲染（非编辑态）');
  assert(!/editable\s*&&\s*!editingName/.test(HEAD), '编辑按钮仍被 editable 限制');
  assert(HEAD.includes('data-testid={nameEditTestId}') && HEAD.includes('onClick={startEditing}'), '编辑按钮应绑定两栏 testid 并调用 startEditing');
  assert(HEAD.indexOf('data-testid={nameEditTestId}') > HEAD.indexOf('data-testid={nameTextTestId}'), '编辑按钮应紧邻名称之后');
  assert(HEAD.includes("aria-label={t('重命名「{name}」', { name: displayName })}") && HEAD.includes("title={t('重命名')}"), '编辑按钮缺少按本栏名称解析的动态可访问名 / title');
  assert(HEAD.includes('{renameError && (') && HEAD.includes('{iconError && ('), '重命名 / 图标错误应两栏都能显示（不再受 editable 限制）');
  assert(HEAD.includes('data-testid={nameErrorTestId} role="alert"') && HEAD.includes('data-testid={iconErrorTestId} role="alert"'), '两类错误应保留 role=alert 及两栏 testid');
  assert(HEAD.indexOf('data-testid={nameErrorTestId}') > HEAD.indexOf('loom-inspector-title-row'), '错误信息应位于名称行之后');
  assert(INSPECTOR.includes("const nameEditTestId = reference ? 'reference-element-name-edit' : 'element-name-edit';"), '两栏重命名按钮 testid 应区分');
  assert(INSPECTOR.includes("const nameInputTestId = reference ? 'reference-element-name-input' : 'element-name-input';"), '两栏名称输入框 testid 应区分');
  assert(
    INSPECTOR.includes('target?.closest(`[data-testid="${nameInputTestId}"]`) ||') &&
      INSPECTOR.includes('target?.closest(`[data-testid="${nameEditTestId}"]`)'),
    'pointerdown 捕获应按当前栏 testid 识别输入框 / 编辑按钮',
  );
});

check('A5 语言按钮：单栏纯图标；仅 exitComparison（双栏）渲染语言代码；两栏菜单与可访问语义保留', () => {
  for (const [snippet, what] of [
    ["const languageButtonTestId = reference ? 'inspector-reference-language' : 'inspector-language';", '语言按钮 testid 按栏区分'],
    ["const languageMenuTestId = reference ? 'inspector-reference-language-menu' : 'inspector-language-menu';", '语言菜单 testid 按栏区分'],
    ["const languageOptionTestId = reference\n    ? 'inspector-reference-language-option'\n    : 'inspector-language-option';", '语言选项 testid 按栏区分'],
    ["const languageCodeTestId = reference ? 'inspector-reference-language-code' : 'inspector-language-code';", '语言代码 testid 按栏区分'],
    ["const closeButtonTestId = reference ? 'inspector-reference-close' : 'inspector-close';", '关闭按钮 testid 按栏区分'],
    ["const closeText = exitComparison ? t('退出对照模式') : t('关闭检查器');", '关闭按钮语义：双栏=退出对照，单栏=关闭检查器'],
  ]) {
    assert(INSPECTOR.includes(snippet), `缺少 ${what}`);
  }
  const buttonStart = HEAD.indexOf('ref={languageButtonRef}');
  assert(buttonStart > 0, '缺少语言按钮 ref');
  const btnOpenStart = HEAD.lastIndexOf('<button', buttonStart);
  const btnOpenEnd = tagEnd(HEAD, btnOpenStart);
  assert(btnOpenEnd > btnOpenStart, '无法解析语言按钮开标签');
  const btnOpen = HEAD.slice(btnOpenStart, btnOpenEnd + 1).replace(/\s+/g, ' ');
  const btnEnd = HEAD.indexOf('</button>', btnOpenEnd);
  const btnBody = HEAD.slice(btnOpenEnd + 1, btnEnd);
  assert(btnOpen.includes('type="button"'), '语言按钮缺少 type=button');
  assert(
    btnOpen.includes("className={`icon-btn loom-head-btn loom-language-btn${exitComparison ? ' loom-language-btn--with-code' : ''}`}"),
    '语言按钮应按 exitComparison 切换 --with-code 类',
  );
  assert(btnOpen.includes('data-testid={languageButtonTestId}'), '语言按钮应绑定 languageButtonTestId');
  assert(btnOpen.includes('disabled={!onLanguageChange}'), '语言按钮应在无 onLanguageChange 时禁用');
  assert(btnOpen.includes('aria-haspopup="menu"') && btnOpen.includes('aria-expanded={languageMenuOpen}'), '语言按钮缺少 aria-haspopup / aria-expanded');
  assert(btnOpen.includes('aria-controls={languageMenuOpen ? languageMenuId : undefined}'), '语言按钮缺少 aria-controls 关联');
  assert(btnOpen.includes('aria-label={languageAriaLabel}') && btnOpen.includes('title={languageTitle}'), '语言按钮应绑定统一可访问名 / title');
  assert(btnOpen.includes('onClick={() => { if (!onLanguageChange) return; setLanguageMenuOpen((open) => !open); }}'), '语言按钮点击应切换菜单，禁用时不响应');
  assert(btnBody.includes('<Icon name="languages" size={16} />'), '语言按钮始终包含 languages 图标（16）');
  assert(
    /\{exitComparison && \(\s*<span className="loom-language-code" data-testid=\{languageCodeTestId\}>\s*\{activeLanguage\}\s*<\/span>\s*\)\}/.test(btnBody),
    '语言代码必须仅在 exitComparison（双栏）时渲染，并绑定语言代码 testid / activeLanguage',
  );
  assert(countOf(btnBody, 'loom-language-code') === 1, '语言代码只能有一个条件渲染位置');
  assert(
    /^\s*<Icon name="languages" size=\{16\} \/>\s*\{exitComparison && \(/.test(btnBody),
    '语言按钮必须是「languages 图标 + 仅 exitComparison 时的语言代码」，单栏不得无条件渲染代码',
  );
  assert(!/aria-hidden/.test(btnBody.match(/<span className="loom-language-code"[^>]*>/)?.[0] || ''), '语言代码是可见信息，不应 aria-hidden');

  const ariaBlock = sliceBetween(INSPECTOR, 'const languageAriaLabel = onLanguageChange', 'const languageTitle = onLanguageChange', '语言按钮可访问名');
  assert(ariaBlock.includes("t('编辑语言：{language}', { language: activeLanguageLabel })"), '右栏 aria 应说明编辑语言');
  assert(ariaBlock.includes("t('对照语言：{language}', { language: activeLanguageLabel })"), '左栏 aria 应说明本栏语言');
  assert(ariaBlock.includes("t('当前语言：{language}（切换不可用）', { language: activeLanguageLabel })"), '禁用时 aria 应说明切换不可用');
  const titleBlock = sliceBetween(INSPECTOR, 'const languageTitle = onLanguageChange', '/* ── 共享头部', '语言按钮 title');
  assert(titleBlock.includes("t('当前语言：{language}，点击切换', { language: activeLanguageLabel })"), 'title 应提示点击切换');
  assert(titleBlock.includes("t('当前语言：{language}（切换不可用）', { language: activeLanguageLabel })"), '禁用时 title 应说明切换不可用');
  assert(INSPECTOR.includes('const activeLanguageLabel = languageDisplayName(activeLanguage) || activeLanguage;'), '当前语言友好名称应保留回退');
});

check('A6 按钮组：仅右栏渲染 [语言][显隐][删除][关闭]；左栏 [语言][关闭]，彻底没有占位 span', () => {
  const actions = HEAD.slice(HEAD.indexOf('<div className="loom-inspector-actions">'));
  const langAt = actions.indexOf('ref={languageButtonRef}');
  const guardAt = actions.indexOf('{!reference && onToggleVisible && onDelete && (');
  const toggleAt = actions.indexOf('data-testid="inspector-toggle-visible"');
  const delAt = actions.indexOf('data-testid="inspector-delete"');
  const closeAt = actions.indexOf('data-testid={closeButtonTestId}');
  assert(langAt >= 0 && guardAt > langAt && toggleAt > guardAt && delAt > toggleAt && closeAt > delAt, '按钮顺序应为 [语言] + (仅非 reference 的 [显隐][删除]) + [关闭]');
  assert(!actions.includes('loom-head-btn--placeholder'), '按钮组不应再渲染占位 span');
  assert(!INSPECTOR.includes('loom-head-btn--placeholder'), 'Inspector 不应再有 placeholder 占位类');
  assert(!INSPECTOR.includes('aria-hidden="true" />'), 'Inspector 不应再有 aria-hidden 空 span 占位');
  assert(countOf(actions, 'data-testid="inspector-toggle-visible"') === 1 && countOf(actions, 'data-testid="inspector-delete"') === 1, '显隐 / 删除按钮应各只有一个定义');
  assert(actions.slice(guardAt, closeAt).startsWith('{!reference && onToggleVisible && onDelete && ('), '显隐 / 删除按钮必须只在非 reference 且回调存在时渲染');
  assert(/aria-pressed=\{visible\}/.test(actions), '显隐按钮缺少 aria-pressed={visible}');
  assert(actions.includes("aria-label={visible ? t('在当前页隐藏这张卡片') : t('在当前页显示这张卡片')}"), '显隐按钮 aria-label 应随 visible 切换');
  assert(actions.includes("title={visible ? t('在当前页隐藏这张卡片') : t('在当前页显示这张卡片')}"), '显隐按钮 title 应随 visible 切换');
  assert(actions.includes("onClick={onToggleVisible}"), '显隐按钮应调用 onToggleVisible');
  assert(actions.includes('onClick={onDelete}') && actions.includes("aria-label={t('删除这个元素')}"), '删除按钮应调用 onDelete 并有可访问名');
  assert(/data-testid=\{closeButtonTestId\}[\s\S]*?aria-label=\{closeText\}[\s\S]*?title=\{closeText\}[\s\S]*?onClick=\{onClose\}/.test(actions), '关闭按钮应绑定 closeButtonTestId / closeText / onClose');
  assert(/<\/button>\s*<\/div>\s*<\/div>\s*$/.test(actions.trimEnd()), '按钮组应以关闭按钮收尾');
});

/* ══ B. App 状态链 ═══════════════════════════════════════════ */

check('B1 状态：editLanguage / referenceLanguage / comparisonDismissed 独立；左栏语言默认跟随 displayLanguage', () => {
  for (const snippet of [
    'const [editLanguage, setEditLanguage] = useState<string | null>(null);',
    'const [referenceLanguage, setReferenceLanguage] = useState<string | null>(null);',
    'const [comparisonDismissed, setComparisonDismissed] = useState(false);',
    'const activeEditLanguage =\n    editLanguage && dataLanguages.includes(editLanguage) ? editLanguage : displayLanguage;',
    'const activeReferenceLanguage =\n    referenceLanguage && dataLanguages.includes(referenceLanguage) ? referenceLanguage : displayLanguage;',
    'const showReferencePanel =\n    activeEditLanguage !== activeReferenceLanguage && !comparisonDismissed;',
  ]) {
    assert(APP.includes(snippet), `App 状态链缺少：${snippet.slice(0, 70)}`);
  }
  assert(!/setDisplayLanguage\b/.test(APP), '不应引入 setDisplayLanguage；左栏 / 右栏语言都不得修改项目 displayLanguage 与全局 UI 语言');
});

check('B2 右栏 / 左栏选语言：只改各自语言并复位 dismissed；选当前语言也调用（可重新进入双栏）', () => {
  const selectEdit = sliceBetween(APP, 'const handleSelectEditLanguage =', 'const handleSelectReferenceLanguage =', '编辑语言选择');
  assert(selectEdit.includes('setEditLanguage(language);') && selectEdit.includes('setComparisonDismissed(false);'), '右栏选语言应设置 editLanguage 并复位 comparisonDismissed');
  assert(!selectEdit.includes('displayLanguage') && !selectEdit.includes('referenceLanguage') && !selectEdit.includes('doc.'), '右栏选语言不应触碰参考语言 / displayLanguage / doc');
  assert(!/setSelection|clearSelectionUI/.test(selectEdit), '右栏选语言不应清除卡片选择');

  const selectRef = sliceBetween(APP, 'const handleSelectReferenceLanguage =', 'const handleComparisonClose =', '对照语言选择');
  assert(selectRef.includes('setReferenceLanguage(language);') && selectRef.includes('setComparisonDismissed(false);'), '左栏选语言应设置 referenceLanguage 并复位 comparisonDismissed');
  assert(!selectRef.includes('setEditLanguage') && !selectRef.includes('setDisplayLanguage') && !selectRef.includes('doc.'), '左栏选语言不得改编辑语言 / displayLanguage / doc');
  assert(!/updateLocalization|serialize|commitSnapshot/.test(selectRef), '左栏选语言必须是 App 局部状态，不得写入文档或持久化');

  const chooseFn = sliceBetween(INSPECTOR, 'const chooseLanguage = (code: string) => {', '};', 'chooseLanguage');
  assert(chooseFn.includes('setLanguageMenuOpen(false);'), 'chooseLanguage 应先收起菜单');
  assert(chooseFn.includes('onLanguageChange?.(code);'), 'chooseLanguage 应始终调用 onLanguageChange（即使选当前语言）');
  assert(chooseFn.indexOf('setLanguageMenuOpen(false);') < chooseFn.indexOf('onLanguageChange?.(code);'), '先关闭菜单再提交语言选择');
  assert(chooseFn.indexOf('onLanguageChange?.(code);') < chooseFn.indexOf('languageButtonRef.current?.focus({ preventScroll: true });'), '提交后把焦点还给触发按钮');
  assert(!chooseFn.includes('code !== activeLanguage'), '不应再用 code !== activeLanguage 跳过当前语言选择（否则无法重开双栏）');
});

check('B3 双栏两侧关闭只退出双栏：dismissed=true，不重置 editLanguage / referenceLanguage / 选择 / 关闭检查器', () => {
  const closeFn = sliceBetween(APP, 'const handleComparisonClose =', 'const uiLocale =', '双栏关闭');
  assert(closeFn.includes('setComparisonDismissed(true);'), '双栏关闭应置 comparisonDismissed=true');
  assert(!/setEditLanguage|setReferenceLanguage|setSelection|clearSelectionUI|replaceSelection|setPrimary|deleteRefs/.test(closeFn), '双栏关闭不得改语言、清选择或删除卡片');
});

check('B4 生命周期：新建 / 打开 / 示例重置三者；本地化移除语言时 edit / reference 回退 null（跟随 displayLanguage）', () => {
  const reset = sliceBetween(APP, 'function resetToProject(', 'function handleNewBlank', 'resetToProject');
  assert(reset.includes('setEditLanguage(null);'), '切换工程应重置 editLanguage');
  assert(reset.includes('setReferenceLanguage(null);'), '切换工程应重置 referenceLanguage');
  assert(reset.includes('setComparisonDismissed(false);'), '切换工程应重置 comparisonDismissed');
  const applyLoc = sliceBetween(APP, 'function handleApplyLocalization(', 'function handleSetElementIcon', 'handleApplyLocalization');
  assert(applyLoc.includes('if (editLanguage && !languages.includes(editLanguage)) setEditLanguage(null);'), '本地化移除 editLanguage 时应回退 null');
  assert(applyLoc.includes('if (referenceLanguage && !languages.includes(referenceLanguage)) setReferenceLanguage(null);'), '本地化移除 referenceLanguage 时应回退 null');
  assert(!/setDisplayLanguage/.test(applyLoc), '不应直接写 displayLanguage 状态');
});

check('B5 App JSX：双栏两栏都接字段 / 重命名 / 图标写入；仅右栏接显隐 / 删除；关闭语义与单栏不变', () => {
  const dual = sliceBetween(APP, '{showReferencePanel ? (', ') : (', '双栏 JSX');
  const refPane = dual.slice(dual.indexOf('<Inspector'), dual.indexOf('/>', dual.indexOf('<Inspector')) + 2);
  const editorPane = dual.slice(dual.lastIndexOf('<Inspector'));
  assert(refPane.includes('key="inspector-reference-pane"'), '左栏应保留 inspector-reference-pane key');
  assert(refPane.includes('language={activeReferenceLanguage}') && refPane.includes('\n                  reference\n'), '左栏应传 language=activeReferenceLanguage + reference');
  assert(refPane.includes('exitComparison'), '左栏应标记 exitComparison（双栏语言代码 / 退出对照）');
  assert(refPane.includes('onCommitFieldValue={handleInspectorFieldValue}'), '左栏必须接收字段写入回调');
  assert(refPane.includes('onCommitElementName={handleCommitElementName}'), '左栏必须接收带语言名称提交回调（共享名称）');
  assert(refPane.includes('onSetElementIcon={handleSetElementIcon}'), '左栏必须接收图标回调（共享图标）');
  assert(refPane.includes('onLanguageChange={handleSelectReferenceLanguage}'), '左栏语言按钮应接 handleSelectReferenceLanguage');
  assert(refPane.includes('onClose={handleComparisonClose}'), '左栏关闭应退出双栏');
  for (const forbidden of ['onToggleVisible', 'onDelete', 'onChangeValue=', 'referenceLanguage=']) {
    assert(!refPane.includes(forbidden), `左栏不应接收 ${forbidden}`);
  }

  assert(editorPane.includes('key="inspector-editor-pane"'), '右栏应保留 inspector-editor-pane key');
  assert(editorPane.includes('language={activeEditLanguage}'), '右栏应保持当前编辑语言');
  assert(editorPane.includes('exitComparison'), '右栏双栏时也应显示语言代码 / 退出对照语义');
  assert(editorPane.includes('onCommitFieldValue={handleInspectorFieldValue}'), '右栏必须接收字段写入回调');
  assert(editorPane.includes('onCommitElementName={handleCommitElementName}'), '右栏必须接收带语言名称提交回调');
  assert(editorPane.includes('onSetElementIcon={handleSetElementIcon}'), '右栏必须接收图标回调');
  assert(editorPane.includes('onToggleVisible={() => handleInspectorToggleVisible(primaryRef)}'), '右栏应保留类型感知的显隐回调');
  assert(editorPane.includes('onDelete={() => deleteRefs([primaryRef])}'), '右栏应保留删除回调');
  assert(editorPane.includes('onLanguageChange={handleSelectEditLanguage}'), '右栏语言按钮应接 handleSelectEditLanguage');
  assert(editorPane.includes('onClose={handleComparisonClose}'), '右栏双栏关闭也只应退出双栏');
  assert(!editorPane.includes('referenceLanguage=') && !editorPane.includes('onChangeValue='), '右栏不应再传旧 referenceLanguage / onChangeValue props');
  assert(!/\n\s+reference\n/.test(editorPane), '右栏不应标记 reference（只有左栏是 reference 位置）');

  const singleStart = APP.indexOf('{showReferencePanel ? (');
  const single = APP.slice(APP.indexOf(') : (', singleStart));
  const singleEnd = single.indexOf('/>', single.indexOf('<Inspector')) + 2;
  const singlePane = single.slice(single.indexOf('<Inspector'), singleEnd);
  assert(singlePane.includes('key="inspector-editor-pane"'), '单栏应继续渲染编辑栏');
  assert(singlePane.includes('language={activeEditLanguage}') && singlePane.includes('onLanguageChange={handleSelectEditLanguage}'), '单栏应保留当前编辑语言与语言切换');
  assert(singlePane.includes('onCommitFieldValue={handleInspectorFieldValue}'), '单栏必须接字段写入回调');
  assert(singlePane.includes('onCommitElementName={handleCommitElementName}') && singlePane.includes('onSetElementIcon={handleSetElementIcon}'), '单栏应保留带语言名称编辑 / 图标编辑能力');
  assert(singlePane.includes('onToggleVisible={() => handleInspectorToggleVisible(primaryRef)}') && singlePane.includes('onDelete={() => deleteRefs([primaryRef])}'), '单栏应保留类型感知的显隐 / 删除按钮');
  assert(!singlePane.includes('exitComparison'), '单栏不应标记 exitComparison（关闭为普通关闭，语言按钮为纯图标）');
  assert(!/\n\s+reference\n/.test(singlePane), '单栏不应标记 reference 左栏');
  assert(singlePane.includes('onClose={clearSelectionUI}'), '单栏关闭仍应 clearSelectionUI 正常关闭检查器');
  assert(!singlePane.includes('onClose={handleComparisonClose}'), '单栏关闭不应只退出对照');

  assert(countOf(APP, '<Inspector') === 3, 'App 应恰好渲染 3 个 Inspector 分支（双栏左 / 双栏右 / 单栏）');
  assert(countOf(APP, 'onCommitFieldValue={handleInspectorFieldValue}') === 3, '三个 Inspector 分支都必须接专属写入回调');
  assert(countOf(APP, 'onCommitElementName={handleCommitElementName}') === 3, '三个 Inspector 分支都必须接带语言的名称提交回调');
  assert(!/onChangeValue=\{handleChangeValue\}/.test(dual) && !singlePane.includes('onChangeValue='), 'Inspector 不应再使用 Canvas 的 onChangeValue 整值回调');
  assert(APP.includes('onChangeValue={handleChangeValue}'), 'Canvas 的 onChangeValue={handleChangeValue} 必须保留');
});

check('B6 非保存的局部状态：不写回 snapshot / serialization；referenceLanguage 仅作内部状态与 prop 传递', () => {
  assert(!/referenceLanguage|comparisonDismissed/.test(read('src/loom/types.ts')), '对照语言 / dismissed 不应进入持久化的文档 / UI 类型');
  assert(!/referenceLanguage|comparisonDismissed/.test(read('src/loom/document.ts')), '对照语言 / dismissed 不应进入文档序列化');
  assert(!/comparisonDismissed/.test(read('src/loom/serialize.ts')), 'dismissed 不应被序列化');
  assert(APP.includes('setReferenceLanguage(language);') && !/updateUI\(\{[^}]*referenceLanguage/.test(APP), 'referenceLanguage 不应写入 layout.ui');
});

/* ══ C. 写入调用链（静态契约；行为由 tests/inspector-write.mjs 执行回归） ══ */

const HANDLER = sliceBetween(APP, 'function handleInspectorFieldValue(', 'function handleCommitElementName(', 'handleInspectorFieldValue');
const NAME_HANDLER = sliceBetween(APP, 'function handleCommitElementName(', 'function handleApplyReferenceWrite(', 'handleCommitElementName');
const LEGACY_HANDLER = sliceBetween(APP, 'function handleChangeValue(', 'function handleInspectorFieldValue(', 'handleChangeValue');

check('C1 Inspector props 类型安全：onCommitFieldValue / onCommitElementName / onSetElementIcon 必填；无旧 onChangeValue / referenceLanguage', () => {
  assert(/onCommitFieldValue\(\s*typeName: string,\s*elementName: string,\s*fieldName: string,\s*language: string,\s*value: FieldValue,\s*\): CommitResult;/.test(PROPS), 'onCommitFieldValue 应为必填且接收 language + 原始值');
  assert(/onCommitElementName\(typeName: string, elementKey: string, language: string, nextName: string\): CommitResult;/.test(PROPS), 'onCommitElementName 应为必填且接收 language');
  assert(/onSetElementIcon\(typeName: string, elementName: string, icon: IconRef \| null\): CommitResult;/.test(PROPS), 'onSetElementIcon 应为必填');
  assert(/onToggleVisible\?\(\): void;/.test(PROPS) && /onDelete\?\(\): void;/.test(PROPS), '仅显隐 / 删除为可选回调（仅右栏使用）');
  assert(!PROPS.includes('onChangeValue'), 'Inspector 不应保留旧 onChangeValue prop');
  assert(!PROPS.includes('referenceLanguage'), 'Inspector 不应保留旧 referenceLanguage prop');
  assert(!/只读对照|只读栏/.test(PROPS), 'InspectorProps 注释不应再描述只读栏');
});

check('C1b App 名称提交在最新快照上按主语言分支：主语言 rename / 非主语言写 elementLabels；主语言改名同步 selection', () => {
  assert(
    /function handleCommitElementName\(\s*typeName: string,\s*elementName: string,\s*language: string,\s*nextName: string,\s*\): CommitResult/.test(NAME_HANDLER),
    'handleCommitElementName 签名应显式接收 language + nextName',
  );
  assert(
    NAME_HANDLER.includes('normalizeLocalization(snapshotRef.current.doc.localization).sourceLanguage'),
    'handler 应从最新快照解析主语言',
  );
  assert(NAME_HANDLER.includes('if (language !== sourceLanguage) {'), '非主语言分支必须存在');
  assert(
    NAME_HANDLER.includes('runMutation((prev) => setElementLabelValue(prev, typeName, elementName, language, nextName)'),
    '非主语言必须在最新 state 上写 elementLabels 译文',
  );
  assert(
    NAME_HANDLER.includes('runMutation((prev) => renameElement(prev, typeName, elementName, nextName)'),
    '主语言必须在最新 state 上 renameElement',
  );
  assert(NAME_HANDLER.includes('ref.type === typeName && ref.name === elementName ? { ...ref, name: nextName } : ref'), '主语言改名必须同步 selection');
});

check('C2 Inspector 提交只传「本栏语言 + 控件原始新值」；绝不在组件内用渲染时 raw 组装整映射', () => {
  const renderControl = sliceBetween(INSPECTOR, 'const renderControl = (field: FieldDef): ReactNode => {', 'const editorIcon =', 'renderControl');
  const commitBlock = sliceBetween(renderControl, 'const commit =', "if (field.type === 'array')", 'commit 回调');
  assert(
    commitBlock.includes('onCommitFieldValue(element.type, element.name, field.name, activeLanguage, value);'),
    '字段提交必须调用 onCommitFieldValue(..., activeLanguage, value)',
  );
  assert(!commitBlock.includes('raw'), 'commit 回调不得引用渲染时 raw');
  assert(!commitBlock.includes('withLocalizedValue') && !commitBlock.includes('normalizeFieldValue') && !commitBlock.includes('localized ?'), 'commit 回调不得在 Inspector 侧组装 localized 整映射');
  assert(!INSPECTOR.includes('withLocalizedValue'), 'Inspector 不应再导入 / 调用 withLocalizedValue');
  assert(!INSPECTOR.includes('onChangeValue'), 'Inspector 不再引用旧 onChangeValue');
  const readBlock = sliceBetween(renderControl, 'const raw =', 'const commit =', '字段读取');
  assert(readBlock.includes('const normalized = localized ? fieldRaw : normalizeFieldValue(field, raw, doc);'), '字段读取应保持按本栏语言读取 localized / 共享值规范化');
  assert(readBlock.includes('const controlLabel = localized ? `${field.name}（${activeLanguage}）` : field.name;'), 'localized 字段可访问名应继续带本栏语言');
  assert(renderControl.includes('onCommit={commit}'), '数组 / 字典 / 标量控件都应接统一 commit');
});

check('C3 专属数据适配层在最新 state 上合并：localized 基于当前 raw 用 withLocalizedValue，非 localized 直接共享值', () => {
  assert(WRITE.includes('export function commitInspectorFieldValue('), 'inspectorWrite 应导出 commitInspectorFieldValue');
  assert(/state: EditorSnapshot,\s*ref: ElementRef,\s*fieldName: string,\s*language: string,\s*value: FieldValue,/.test(WRITE), '适配层签名应为 (最新 state, ref, fieldName, language, 原始 value)，不接收旧 raw');
  const localizedBlock = sliceBetween(WRITE, 'if (!field || !isLocalizedField(field)) {', '}', '非 localized 直写分支');
  assert(localizedBlock.includes('return setFieldValue(state, ref, fieldName, value);'), '非 localized 字段应直接 setFieldValue 共享值');
  const mergeBlock = WRITE.slice(WRITE.indexOf('const currentRaw = getElement(state.doc, ref)'));
  assert(mergeBlock.includes('const currentRaw = getElement(state.doc, ref)?.values?.[fieldName];'), 'localized 必须从最新 state 读取当前 raw');
  assert(mergeBlock.includes('withLocalizedValue(field, currentRaw, state.doc, language, value)'), 'localized 必须以最新 currentRaw 按本栏 language 合并');
  assert(mergeBlock.includes('return setFieldValue(state, ref, fieldName, merged);'), '合并结果必须继续走 setFieldValue 完整校验链');
  assert(!/editLanguage|referenceLanguage|activeEditLanguage/.test(WRITE), '适配层不得依赖 App 语言状态，只使用显式传入的本栏 language');
  const writeCode = WRITE.replace(/\/\*[\s\S]*?\*\//g, '');
  assert(!/from ['"](?:react|react-dom)['"]|\bReact\b|\bwindow\b|document\./.test(writeCode), '适配层应是不依赖 React / DOM 的纯数据模块');
});

check('C4 App 专属回调在 runMutation 最新 state 内调用适配层；Canvas / Table 原 handleChangeValue 不受影响', () => {
  assert(APP.includes("import { commitInspectorFieldValue } from './inspectorWrite';"), 'App 应导入 inspectorWrite.commitInspectorFieldValue');
  assert(
    /function handleInspectorFieldValue\(\s*typeName: string,\s*elementName: string,\s*fieldName: string,\s*language: string,\s*value: FieldValue,\s*\)/.test(HANDLER),
    'handleInspectorFieldValue 签名应显式接收 language + value',
  );
  assert(HANDLER.includes('return runMutation(\n      (state) => commitInspectorFieldValue(state, ref, fieldName, language, value),'), 'handleInspectorFieldValue 必须在 runMutation 回调的最新 state 上调用适配层');
  assert(!HANDLER.includes('commitInspectorFieldValue(prev') && !HANDLER.includes('editLanguage') && !HANDLER.includes('withLocalizedValue') && !HANDLER.includes('setFieldValue'), '专属回调不得捕获 editLanguage / 在回调外合并 / 直接 setFieldValue');
  assert(HANDLER.includes("historyKey: `value:${typeName}\\u0000${elementName}\\u0000${fieldName}`,"), '字段写入 undo 合并 key 应与原字段写入一致');
  assert(LEGACY_HANDLER.includes('return runMutation((state) => setFieldValue(state, ref, fieldName, value), {'), '旧 handleChangeValue 应保持整值写入不变（Canvas / Table 继续使用）');
  assert(!LEGACY_HANDLER.includes('editLanguage') && !LEGACY_HANDLER.includes('language'), '旧 handleChangeValue 不应捕获 editLanguage');
  assert(APP.includes('onChangeValue={handleChangeValue}'), 'Canvas prop 应继续绑定旧 handleChangeValue');
});

check('C5 彻底移除 loom-inspector-language-hint：Inspector / App 无 DOM、无旧提示文案引用；languageLabel 辅助已删除', () => {
  for (const source of [INSPECTOR, APP, WRITE]) {
    assert(!source.includes('loom-inspector-language-hint'), '源码仍引用 .loom-inspector-language-hint');
    assert(!source.includes('inspector-language-hint'), '源码仍引用 inspector-language-hint');
    assert(!source.includes('对照翻译：'), '源码仍引用已废弃的对照翻译提示文案');
    assert(!source.includes('referenceLanguage && referenceLanguage !== activeLanguage'), 'Inspector 仍保留对照提示渲染条件');
  }
  assert(!INSPECTOR.includes('languageLabel'), 'Inspector 的旧 languageLabel 辅助已无用途，应删除');
  assert(!INSPECTOR.includes('formatFieldValue'), 'Inspector 不再需要旧的只读值格式化');
});

/* ══ D. CSS 守卫 ═════════════════════════════════════════════ */

check('D1 头部结构 CSS：两栏共用 .loom-inspector-head / identity / actions 规则，actions 不收缩', () => {
  const head = requiredBlock(CSS, '.panel-head.loom-inspector-head');
  includesValue(head, 'align-items', 'center', '头部');
  includesValue(head, 'justify-content', 'space-between', '头部');
  includesValue(head, 'gap', '8px', '头部');
  includesValue(head, 'min-width', '0', '头部');
  includesValue(head, 'padding', '12px 10px 12px 12px', '头部');
  const identity = requiredBlock(CSS, '.loom-inspector-identity');
  includesValue(identity, 'display', 'flex', '左侧元素信息');
  includesValue(identity, 'flex', '1 1 auto', '左侧元素信息');
  includesValue(identity, 'gap', '8px', '左侧元素信息');
  includesValue(identity, 'min-width', '0', '左侧元素信息');
  const actions = requiredBlock(CSS, '.loom-inspector-actions');
  includesValue(actions, 'display', 'flex', '按钮组');
  includesValue(actions, 'flex', 'none', '按钮组');
  includesValue(actions, 'align-self', 'center', '按钮组');
  includesValue(actions, 'gap', '2px', '按钮组');
  assert(!/margin-left\s*:/.test(actions), '按钮组不应靠 margin-left:auto 挤在类型行里');
  const main = requiredBlock(CSS, '.loom-inspector-head-main');
  includesValue(main, 'display', 'flex', '主信息列');
  includesValue(main, 'flex', '1 1 0', '主信息列');
  includesValue(main, 'flex-direction', 'column', '主信息列');
  includesValue(main, 'gap', '2px', '主信息列');
  includesValue(main, 'min-width', '0', '主信息列');
});

check('D2 名称占主体 / 类型为附注：类型 hint 11px、名称 subtitle 16px；两行均不设 min-height', () => {
  const typeRow = requiredBlock(CSS, '.loom-inspector-type-row');
  excludesProperty(typeRow, 'min-height', '类型行');
  excludesProperty(typeRow, 'height', '类型行');
  includesValue(typeRow, 'display', 'flex', '类型行');
  includesValue(typeRow, 'align-items', 'center', '类型行');
  includesValue(typeRow, 'gap', '5px', '类型行');
  const type = requiredBlock(CSS, '.loom-inspector-type');
  includesValue(type, 'font-size', 'var(--gc-font-hint)', '类型附注');
  includesValue(type, 'font-weight', '550', '类型附注');
  includesValue(type, 'color', 'var(--gc-text-3)', '类型附注');
  includesValue(type, 'line-height', '1.3', '类型附注');
  includesValue(type, 'text-overflow', 'ellipsis', '类型附注');
  includesValue(type, 'white-space', 'nowrap', '类型附注');

  const titleRow = requiredBlock(CSS, '.loom-inspector-title-row');
  excludesProperty(titleRow, 'min-height', '名称行');
  excludesProperty(titleRow, 'height', '名称行');
  includesValue(titleRow, 'display', 'flex', '名称行');
  includesValue(titleRow, 'align-items', 'center', '名称行');
  includesValue(titleRow, 'min-width', '0', '名称行');

  const name = requiredBlock(CSS, '.loom-inspector-name-group .loom-inspector-name');
  includesValue(name, 'flex', '0 1 auto', '元素名');
  includesValue(name, 'min-width', '0', '元素名');
  includesValue(name, 'font-size', 'var(--gc-font-subtitle)', '元素名（16px 主体）');
  includesValue(name, 'text-overflow', 'ellipsis', '元素名');
  includesValue(name, 'white-space', 'nowrap', '元素名');
  const inputRule = requiredBlock(CSS, '.loom-inspector-name-group .loom-name-input');
  includesValue(inputRule, 'font-size', 'var(--gc-font-subtitle)', '名称输入框');
  includesValue(inputRule, 'height', '28px', '名称输入框');
  const editRule = requiredBlock(CSS, '.panel-title-edit.loom-title-edit');
  includesValue(editRule, 'width', '28px', '名称编辑按钮');
  includesValue(editRule, 'height', '28px', '名称编辑按钮');
});

check('D3 图标位两栏均可点击；隐藏 / 删除 / 占位无残留；语言按钮单栏 28×28 纯图标、双栏 --with-code 自适应', () => {
  const icon = requiredBlock(CSS, '.loom-element-icon-btn');
  includesValue(icon, 'width', '48px', '图标位');
  includesValue(icon, 'height', '48px', '图标位');
  includesValue(icon, 'flex', 'none', '图标位');
  includesValue(icon, 'cursor', 'pointer', '图标位（两栏均为可点击按钮）');
  const hover = requiredBlock(CSS, 'button.loom-element-icon-btn:hover');
  includesValue(hover, 'background', 'var(--gc-fill-06)', '可点击图标位悬停');
  assert(cssBlock(CSS, '.loom-element-icon-btn:hover') === null, '静态图标位不应再有 :hover 规则');
  assert(cssBlock(CSS, '.loom-element-icon-btn--static') === null, '静态图标位样式应删除');

  const headBtn = requiredBlock(CSS, '.loom-inspector-head .loom-head-btn');
  includesValue(headBtn, 'flex', 'none', '头部按钮');
  includesValue(headBtn, 'width', '28px', '头部按钮');
  includesValue(headBtn, 'height', '28px', '头部按钮');
  includesValue(headBtn, 'margin-top', '0', '头部按钮');
  assert(cssBlock(CSS, '.loom-inspector-head .loom-head-btn--placeholder') === null, '占位样式应彻底删除');
  assert(!CSS.includes('loom-head-btn--placeholder'), 'inspector.css 仍残留 placeholder 类名');
  assert(!CSS.includes('loom-reference-'), 'inspector.css 仍残留旧只读展示类（loom-reference-*）');

  const langBtn = requiredBlock(CSS, '.loom-inspector-head .loom-language-btn');
  includesValue(langBtn, 'width', '28px', '单栏纯图标语言按钮');
  includesValue(langBtn, 'gap', '0', '单栏纯图标语言按钮');
  includesValue(langBtn, 'padding', '0', '单栏纯图标语言按钮');
  const withCode = requiredBlock(CSS, '.loom-inspector-head .loom-language-btn--with-code');
  includesValue(withCode, 'width', 'auto', '双栏带代码语言按钮');
  includesValue(withCode, 'gap', '3px', '双栏带代码语言按钮');
  includesValue(withCode, 'padding', '0 6px', '双栏带代码语言按钮');
  const code = requiredBlock(CSS, '.loom-language-code');
  includesValue(code, 'font-variant-numeric', 'tabular-nums', '语言代码');
  // JSX 仅在双栏渲染代码，单栏按钮内只有图标：28×28 点击区不被语言代码撑宽。
  assert(!/\.loom-inspector-head \.loom-language-btn\s*\{[^}]*width:\s*auto/s.test(CSS), '单栏语言按钮样式不得再默认 width:auto');

  const pressed = requiredBlock(CSS, ".loom-inspector-head .loom-visibility-toggle[aria-pressed='true']");
  includesValue(pressed, 'color', 'var(--gc-text-1)', '显隐按下态');
  const danger = requiredBlock(CSS, '.loom-inspector-head .loom-head-btn--danger:hover');
  includesValue(danger, 'color', 'var(--gc-status-danger)', '删除悬停态');
  const leftPanel = requiredBlock(CSS, '.inspector-panel--reference');
  includesValue(leftPanel, 'border-left', '2px solid', '左栏视觉区分');
  assert(!/\bwidth\s*:/.test(leftPanel) && !/\bflex\s*:/.test(leftPanel), '左栏不应有单独的宽度 / flex 覆盖（两栏等宽）');
});

check('D4 彻底删除 loom-inspector-language-hint 样式及其浅色覆盖；无浅色补丁残留', () => {
  assert(!CSS.includes('loom-inspector-language-hint'), 'inspector.css 仍残留 .loom-inspector-language-hint');
  assert(!CSS.includes('loom-reference-value') && !CSS.includes('loom-reference-color-chip'), '旧只读值展示样式应删除');
  for (const legacy of [
    '.loom-inspector-language-hint',
    '.loom-reference-field',
    ".loom-reference-value",
    '.loom-reference-value-text',
    '.loom-reference-color-chip',
    '.loom-head-btn--placeholder',
  ]) {
    assert(cssBlock(CSS, legacy) === null, `inspector.css 仍存在旧规则 ${legacy}`);
  }
  for (const light of [
    "html[data-theme='light'] .loom-inspector-language-hint",
    "html[data-theme='light'] .loom-reference-value",
    "html[data-theme='light'] .loom-reference-color-chip",
  ]) {
    assert(cssBlock(CSS, light) === null, `浅色覆盖应删除：${light}`);
  }
  assert(cssBlock(CSS, "html[data-theme='light'] .inspector-panel--reference") !== null, '左栏视觉区分的浅色边框可保留');
  // 颜色字面量 / !important 不得进入共享头部与语言菜单区域（从头部注释到左栏边框之前）。
  const regionStart = CSS.indexOf('/* ── 共享检查器头部');
  const regionEnd = CSS.indexOf('/* ── 左栏位置的视觉区分');
  assert(regionStart >= 0 && regionEnd > regionStart, '找不到共享头部 / 语言菜单 CSS 区间');
  const region = CSS.slice(regionStart, regionEnd);
  assert(!/#[0-9a-fA-F]{3,8}\b/.test(region) && !/rgba?\(/.test(region) && !/hsla?\(/.test(region), '共享头部 / 语言菜单样式出现颜色字面量（应只用 var(--gc-*) token）');
  assert(!/!important/.test(CSS), 'inspector.css 不应有 !important');
});

check('D5 字号规则：inspector.css 全部 font-size 仅四字号 token；共享头部 / 语言菜单区域字号全部合法', () => {
  const sizes = [...CSS.matchAll(/font-size\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert(sizes.length >= 10, `inspector.css 字号声明数量异常（${sizes.length}）`);
  const invalid = sizes.filter((value) => !ALLOWED_FONT_SIZE.test(value));
  assert(invalid.length === 0, `inspector.css 存在非四字号 token：${invalid.join('、')}`);
  for (const role of ['hint', 'subtitle', 'body']) {
    assert(sizes.includes(`var(--gc-font-${role})`), `inspector.css 应至少使用一次 --gc-font-${role}`);
  }
  assert(!/(^|[;{\s])font\s*:/.test(CSS), 'inspector.css 不得使用 font 简写');
  const regionStart = CSS.indexOf('/* ── 共享检查器头部');
  const regionEnd = CSS.indexOf('/* ── 左栏位置的视觉区分');
  const region = CSS.slice(regionStart, regionEnd);
  const regionSizes = [...region.matchAll(/font-size\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert(regionSizes.length >= 5, `共享头部 / 语言菜单字号声明数量异常（${regionSizes.length}）`);
  assert(regionSizes.every((value) => ALLOWED_FONT_SIZE.test(value)), `共享头部出现非四字号 token：${regionSizes.filter((v) => !ALLOWED_FONT_SIZE.test(v)).join('、')}`);
  assert(regionSizes.includes('var(--gc-font-hint)') && regionSizes.includes('var(--gc-font-subtitle)'), '共享头部应使用 hint（类型 / 语言代码）与 subtitle（名称）token');
  assert(region.includes('var(--gc-surface-2)') && region.includes('var(--gc-text-1)') && region.includes('var(--gc-accent)'), '语言菜单应继续使用主题 token');
  for (const legacy of [
    '.loom-inspector-eyebrow', '.loom-eyebrow-sep', '.panel-title-row.loom-title-row',
    '.loom-element-icon--static', '.loom-reference-tag', '.loom-reference-language',
  ]) {
    assert(cssBlock(CSS, legacy) === null, `inspector.css 仍保留旧头部规则 ${legacy}`);
  }
});

check('D6 两栏等宽：双栏共用 --loom-inspector-pane-w（352px），窄屏统一 min(336px, 82vw)，无 reference 特例', () => {
  const dock = requiredBlock(STYLES, '.inspector-dock');
  includesValue(dock, '--loom-inspector-pane-w', '352px', '双栏共用栏宽变量');
  includesValue(dock, 'gap', '12px', '双栏间距');
  const dual = requiredBlock(STYLES, '.inspector-dock.is-dual .side-panel.inspector-panel');
  includesValue(dual, 'width', 'var(--loom-inspector-pane-w)', '双栏面板宽度');
  includesValue(dual, 'flex', '0 0 var(--loom-inspector-pane-w)', '双栏面板 flex-basis');
  assert(cssBlock(STYLES, '.inspector-dock.is-dual .side-panel.inspector-panel--reference') === null, '不应为左栏单独设置栏宽');
  assert(cssBlock(CSS, '.inspector-dock.is-dual .side-panel.inspector-panel--reference') === null, 'inspector.css 不应为左栏单独设置栏宽');
  assert(!/inspector-panel--reference\s*\{[^}]*width\s*:/s.test(STYLES), 'styles.css 不应有 reference 宽度覆盖');
  assert(!/inspector-panel--reference\s*\{[^}]*width\s*:/s.test(CSS), 'inspector.css 不应有 reference 宽度覆盖');
  assert(!/300px/.test(STYLES), 'styles.css 不应残留旧 reference 300px 栏宽');

  const dockRegion = STYLES.slice(STYLES.indexOf('.inspector-dock {'));
  const mq1180 = dockRegion.slice(dockRegion.indexOf('@media (max-width: 1180px)'));
  const narrow1180 = sliceBetween(mq1180, '.inspector-dock.is-dual .side-panel.inspector-panel {', '}', '1180 双栏规则');
  includesValue(narrow1180, 'flex', '1', '1180 双栏面板');
  includesValue(narrow1180, 'width', 'auto', '1180 双栏面板');
  includesValue(narrow1180, 'min-width', '0', '1180 双栏面板');
  const mq920 = dockRegion.slice(dockRegion.indexOf('@media (max-width: 920px)'));
  const narrow920 = sliceBetween(mq920, '.inspector-dock.is-dual .side-panel.inspector-panel {', '}', '920 双栏规则');
  includesValue(narrow920, 'width', 'min(336px, 82vw)', '920 双栏面板');
  includesValue(narrow920, 'flex', 'none', '920 双栏面板');
  assert(!/inspector-panel--reference/.test(mq920.slice(0, mq920.indexOf('}\n}') + 3)), '920 窄屏不应为 reference 单独写栏宽');
  const sidePanel = requiredBlock(STYLES, '.side-panel');
  includesValue(sidePanel, 'width', '352px', '基础 .side-panel 单栏宽度');
});

/* ══ E. 多语言文案 ═══════════════════════════════════════════ */

check('E1 新左栏 aria 文案三语齐备；废弃「只读对照」「对照翻译」「显示语言对照」键已清理，无重复键', () => {
  const expectedLeftPane = {
    en: 'Left pane “{name}”',
    ja: '左ペイン「{name}」',
    es: 'Panel izquierdo «{name}»',
  };
  for (const [lang, text] of LOCALES) {
    const leftKey = "'左栏「{name}」':";
    assert(countOf(text, leftKey) === 1, `${lang}.ts 应恰有一条「左栏「{name}」」文案，实际 ${countOf(text, leftKey)}`);
    const entry = new RegExp(`'左栏「\\{name\\}」':\\s*'([^']+)'`).exec(text);
    assert(entry, `${lang}.ts 缺少「左栏「{name}」」译文`);
    assert(entry[1] === expectedLeftPane[lang], `${lang}.ts 的「左栏「{name}」」译文不符：${entry[1]}`);
    assert(entry[1].includes('{name}'), `${lang}.ts 的「左栏「{name}」」译文缺少 {name} 占位符`);
    for (const key of ['语言', '编辑语言：{language}', '对照语言：{language}', '当前语言：{language}，点击切换', '当前语言：{language}（切换不可用）', '退出对照模式']) {
      assert(text.includes(`'${key}':`), `${lang}.ts 缺少仍在使用的文案键「${key}」`);
    }
    for (const legacy of [
      '只读对照「{name}」',
      '对照翻译：左栏 {reference}，右栏 {language}',
      '对照翻译：左栏显示语言，右栏 {language}',
      '显示语言对照',
      '显示语言对照：{name}',
    ]) {
      assert(!text.includes(`'${legacy}':`), `${lang}.ts 仍保留已废弃文案键「${legacy}」`);
    }
  }
  assert(INSPECTOR.includes("t('左栏「{name}」'"), 'Inspector 左栏 aria 应使用「左栏「{name}」」文案');
  assert(!INSPECTOR.includes('只读对照「{name}」'), 'Inspector 不应再引用旧只读对照 aria 文案');
});

/* ══ F. 专项数据回归存在性 ═══════════════════════════════════ */

check('F1 tests/inspector-write.mjs 存在并直接加载真实写入模块，覆盖两顺序 / 多类型 / 共享值 / 旧快照', () => {
  for (const snippet of [
    "jiti.import('../src/loom/inspectorWrite.ts')",
    "jiti.import('../src/loom/document.ts')",
    'commitInspectorFieldValue',
    '两栏都从同一旧快照提交',
    '反向顺序',
    'localized 颜色',
    'localized vector3',
    'localized array',
    'localized dict',
    '共享整数 / 小数',
    '共享颜色 / vector3',
    '共享 array / dict',
    '共享名称重命名',
    '共享图标',
    '旧的「用旧 raw 组装完整映射后整包写入」确实会覆盖另一语言',
  ]) {
    assert(WRITE_TEST.includes(snippet), `数据回归脚本缺少：${snippet}`);
  }
});

/* ── 汇总 ─────────────────────────────────────────────────── */

console.log('\n检查器头部 / 多语言双栏可写守卫：\n');
for (const result of results) {
  console.log(`  ${result.ok ? '✓' : '✗'} ${result.name}`);
  if (!result.ok) console.log(`    ${result.detail}`);
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}\n`);
if (failed.length > 0) process.exitCode = 1;
