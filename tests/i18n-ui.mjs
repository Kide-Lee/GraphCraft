#!/usr/bin/env node
/**
 * 自定义选项多语言 / 主语言 / Inspector 双语对照 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/i18n-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-i18n-ui/user-data（独立临时目录），
 *       启动后先断言 Electron app.getPath('userData') 确实落在该目录；
 *       全程不读取、不写入用户真实实例的数据目录。
 * 全程真实渲染与真实 UI 交互（点击 / 键入 / 选择 / 保存），不 mock 应用逻辑：
 *   - 工程 fixture 由 core 模块（jiti 加载）生成后写入 localStorage 的 v3 存档并 reload；
 *   - 断言以 localStorage 实际存档 + 可见 DOM 为准。
 *
 * 覆盖：
 *   A. 设置面板：自定义选项字段的翻译语言下拉（源为主语言、排除主语言、位于首个内联行上方）；
 *      选语言后每项变上下双输入；Enter/失焦保存、清空移除、超长/控制字符被阻止；
 *      保存后 editor.schema 字段 optionLabels 写入且业务值仍为原键；重新打开设置回显译文。
 *   B. 语言设置弹窗：显示语言 / 主语言标签；取消勾选主语言被拒绝并提示；
 *      缺英文名时切换主语言报错且保持原状；切换显示语言后 UI/展示切到英文。
 *   C. 显示层（displayLanguage=en-US）：卡片标题 / 卡片字段值 / 侧边栏标题 / 检查器
 *      自定义选项与引用候选显示译文，数据属性仍为键；无译文回退。
 *   D. Inspector 双语对照：右栏选 English 出现双栏；左右名称按各自语言；
 *      右栏改名写 elementLabels 不改键；左栏（主语言）改名迁移键 / 引用 / 布局 / elementLabels；
 *      退出对照后主语言名回退，无译文元素右栏回退主语言名。
 *   E. 主语言切换成功（所有元素有合法英文名）：元素键 / 引用 / 默认值 / 标签迁移。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { createJiti } from 'jiti';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, 'tests', '.tmp-i18n-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const STORAGE_KEY = 'recipe-loom:project:v3';

const jiti = createJiti(import.meta.url);
const documentMod = await jiti.import('../src/loom/document.ts');
const schemaMod = await jiti.import('../src/loom/schema.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');

const results = [];
const pageErrors = [];
let app = null;
let page = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 10000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${description}${lastError ? `（最后错误：${lastError.message}）` : ''}`);
}

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
    return true;
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.stack || error.message : String(error)}`);
    if (page) {
      await page
        .screenshot({ path: path.join(tempRoot, `fail-${String(results.length).padStart(2, '0')}.png`) })
        .catch(() => undefined);
      await page
        .content()
        .then((html) => fs.writeFileSync(path.join(tempRoot, `fail-${String(results.length).padStart(2, '0')}.html`), html))
        .catch(() => undefined);
    }
    return false;
  }
}

async function section(name, fn) {
  console.log(`\n▶ ${name}`);
  try {
    await fn();
  } catch (error) {
    console.error(`  ✗ [段落中断] ${name}: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    results.push({ name: `[段落中断] ${name}`, ok: false, detail: error?.stack || String(error) });
    if (page) {
      await page
        .screenshot({ path: path.join(tempRoot, `fail-section-${results.length}.png`) })
        .catch(() => undefined);
    }
  }
}

/* ── 存档读取 ─────────────────────────────────────────────── */

async function storageRecord() {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return { invalidJson: raw };
    }
  }, STORAGE_KEY);
}

async function storedFile() {
  return (await storageRecord())?.file ?? null;
}

async function waitForFile(predicate, description, timeoutMs = 8000) {
  return waitFor(async () => {
    const file = await storedFile();
    if (!file) return null;
    return (await predicate(file)) ? file : null;
  }, `本地自动保存（v3）：${description}`, timeoutMs);
}

function schemaField(file, typeName, fieldName) {
  return file?.editor?.schema?.[typeName]?.fields?.find((field) => field.name === fieldName) ?? null;
}

function typeValue(file, typeName, elementName, fieldName) {
  const element = file?.types?.[typeName]?.[elementName];
  if (!element) throw new Error(`存档中没有 ${typeName}「${elementName}」`);
  return element[fieldName];
}

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

/* ── fixture（用 core 模块生成合法 v3 工程文件） ───────────── */

function createType(state, name, fields, extra = {}) {
  return documentMod.createEnumType(state, {
    name,
    primary: false,
    cardFields: [],
    fields,
    ...extra,
  }).state;
}

function addElementWithLabels(state, typeName, name, labels = {}) {
  let next = documentMod.addElement(state, typeName, name).state;
  for (const [language, text] of Object.entries(labels)) {
    next = documentMod.setElementLabelValue(next, typeName, name, language, text).state;
  }
  return next;
}

function place(state, typeName, name, x, y) {
  const sheetId = state.layout.sheets[0].id;
  return documentMod.setElementVisible(state, sheetId, { type: typeName, name }, true, { x, y }).state;
}

function activateType(state, typeName) {
  return {
    ...state,
    layout: { ...state.layout, ui: { sidebarOpen: true, railOpen: true, activeType: typeName } },
  };
}

/**
 * 主 fixture：
 *  - 类别（甲→Alpha / 乙→Beta）：供引用字段候选显示译文；
 *  - 物品X（主色 自定义选项 红/绿 无译文；主类 引用类别；样本甲→Sample A、样本乙 无译文）；
 *  - 产物X（来源 引用物品X 默认 样本甲；产品一 无译文）：供左栏改名后断言引用迁移。
 */
function buildMainFixture() {
  let s = documentMod.createBlankEditorSnapshot();
  s = documentMod.updateLocalization(s, {
    languages: ['zh-CN', 'en-US'],
    displayLanguage: 'zh-CN',
    sourceLanguage: 'zh-CN',
  }).state;

  s = createType(s, '类别', [], { cardFields: [] });
  s = addElementWithLabels(s, '类别', '甲', { 'en-US': 'Alpha' });
  s = addElementWithLabels(s, '类别', '乙', { 'en-US': 'Beta' });

  s = createType(
    s,
    '物品X',
    [
      { ...schemaMod.makeInlineEnumSpec(['红', '绿'], false), name: '主色', default: '红' },
      { ...schemaMod.makeReferenceEnumSpec('类别', false), name: '主类', default: '甲' },
      {
        ...schemaMod.makeInlineEnumSpec(['铁', 'Iron', '铜'], false),
        name: '冲突色',
        default: '铁',
        optionLabels: { 铁: { 'en-US': 'Iron' }, 铜: { 'en-US': 'Copper' } },
      },
    ],
    { cardFields: ['主色', '主类'] },
  );
  s = addElementWithLabels(s, '物品X', '样本甲', { 'en-US': 'Sample A' });
  s = addElementWithLabels(s, '物品X', '样本乙', {});
  s = documentMod.setFieldValue(s, { type: '物品X', name: '样本甲' }, '冲突色', '铁').state;

  s = createType(
    s,
    '产物X',
    [{ ...schemaMod.makeReferenceEnumSpec('物品X', false), name: '来源', default: '样本甲' }],
    { cardFields: ['来源'] },
  );
  s = addElementWithLabels(s, '产物X', '产品一', {});

  s = place(s, '物品X', '样本甲', 420, 120);
  s = place(s, '物品X', '样本乙', 420, 330);
  s = place(s, '类别', '甲', 820, 120);
  s = place(s, '类别', '乙', 820, 330);
  s = place(s, '产物X', '产品一', 420, 540);
  s = activateType(s, '物品X');

  const view = serializeMod.buildInitialView(s.layout);
  return serializeMod.exportProject(s, view);
}

/**
 * 成功切换主语言的 fixture：所有元素都有合法唯一的 en-US 名称。
 *  - 类别（甲→Alpha / 乙→Beta）；
 *  - 物件（主类 引用类别 默认 甲；样本→Sample）。
 */
function buildAllTranslatedFixture() {
  let s = documentMod.createBlankEditorSnapshot();
  s = documentMod.updateLocalization(s, {
    languages: ['zh-CN', 'en-US'],
    displayLanguage: 'zh-CN',
    sourceLanguage: 'zh-CN',
  }).state;

  s = createType(s, '类别', [], { cardFields: [] });
  s = addElementWithLabels(s, '类别', '甲', { 'en-US': 'Alpha' });
  s = addElementWithLabels(s, '类别', '乙', { 'en-US': 'Beta' });

  s = createType(
    s,
    '物件',
    [{ ...schemaMod.makeReferenceEnumSpec('类别', false), name: '主类', default: '甲' }],
    { cardFields: ['主类'] },
  );
  s = addElementWithLabels(s, '物件', '样本', { 'en-US': 'Sample' });

  s = place(s, '物件', '样本', 420, 160);
  s = place(s, '类别', '甲', 820, 120);
  s = place(s, '类别', '乙', 820, 330);
  s = activateType(s, '物件');

  const view = serializeMod.buildInitialView(s.layout);
  return serializeMod.exportProject(s, view);
}

/**
 * 用真实「打开工程」UI 载入 fixture：主进程对话框打桩只决定返回的路径，
 * 后续读取 / 解析 / 绑定 / 渲染全部走应用真实链路（与 tests/e2e/loom 的 harness 一致）。
 * 不能直接写 localStorage 再 reload：应用的 beforeunload 会把当前快照写回存档，覆盖注入值。
 */
async function installDialogStub() {
  await app.evaluate(({ dialog }) => {
    globalThis.__qaDialog = { openProjectPath: null, calls: [] };
    const lastOptions = (args) => args[args.length - 1] ?? {};
    dialog.showOpenDialog = async (...args) => {
      const options = lastOptions(args);
      const properties = Array.isArray(options.properties) ? options.properties : [];
      globalThis.__qaDialog?.calls.push({ title: options.title, properties });
      if (properties.includes('openDirectory')) return { canceled: true };
      const title = String(options.title ?? '');
      const target = title.includes('打开 GraphCraft 工程') ? globalThis.__qaDialog?.openProjectPath : null;
      return target ? { canceled: false, filePaths: [target] } : { canceled: true };
    };
    dialog.showSaveDialog = async () => ({ canceled: true });
  });
}

async function openProjectFile(file, fileName) {
  const filePath = path.join(tempRoot, 'fixtures', fileName);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(file, null, 2)}\n`);
  await app.evaluate((_electron, nextPath) => {
    globalThis.__qaDialog.openProjectPath = nextPath;
  }, filePath);
  await page.locator('.topbar button[aria-label="打开"]').click();
  const stem = path.parse(filePath).name;
  await waitFor(
    async () => {
      if ((await page.title()) === `${stem} · GraphCraft`) return true;
      const toasts = await page.locator('.toast-message').allInnerTexts().catch(() => []);
      return toasts.some((text) => text.includes(`已打开「${stem}」`));
    },
    `通过打开工程 UI 载入 ${fileName}`,
    12000,
    100,
  );
  await page.waitForSelector('.topbar', { timeout: 5000 });
  await page.waitForTimeout(500);
}

/* ── DOM 小工具 ───────────────────────────────────────────── */

function settingsFieldRow(name) {
  return page.locator(`[data-testid="settings-field-row"][data-field-name="${name}"]`);
}

async function expandSettingsRow(name) {
  const row = settingsFieldRow(name);
  await row.waitFor({ timeout: 5000 });
  const toggle = row.locator('[data-testid="field-expand"]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
    await page.waitForTimeout(100);
  }
  return row;
}

async function openSettings() {
  await page.locator('[data-testid="sidebar-settings"]').click();
  await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(120);
}

async function closeSettingsIfOpen() {
  if (await page.locator('[data-testid="settings-panel"]').count()) {
    await page.locator('[data-testid="settings-close"]').click();
    await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
  }
}

async function saveSettingsAndWait() {
  await page.locator('[data-testid="settings-save"]').click();
  await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 8000 });
  await page.waitForTimeout(200);
}

async function ensureSidebarType(typeName) {
  if (await page.locator('[data-testid="sidebar"]').count()) {
    if ((await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName) return;
  }
  if (await page.locator('[data-testid="rail-back"]').count()) {
    await page.locator('[data-testid="rail-back"]').click();
    await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起 Rail 到常驻按钮', 5000);
    await page.waitForTimeout(80);
  }
  await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
  await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
  await page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`).click();
  await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `侧栏切换到「${typeName}」`,
    5000,
  );
  await page.waitForTimeout(100);
}

async function selectSidebarElement(typeName, name) {
  const item = page.locator(`[data-testid="sidebar-item"][data-element-type="${typeName}"][data-element-name="${name}"]`);
  await item.waitFor({ timeout: 5000 });
  await item.locator('.sidebar-item-main').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(150);
}

/** 仅当该元素尚未被选中 / 检查器未打开时才点击侧栏（再次点击已选中项会关闭检查器）。 */
async function ensureSelected(typeName, name) {
  const item = page.locator(`[data-testid="sidebar-item"][data-element-type="${typeName}"][data-element-name="${name}"]`);
  if ((await page.locator('[data-testid="inspector"]').count()) && (await item.count())) {
    const className = (await item.getAttribute('class')) ?? '';
    if (className.includes('is-selected')) return;
  }
  await selectSidebarElement(typeName, name);
}

async function openLanguageSettings() {
  await page.locator('.topbar-anchor-more > button').click();
  const menuItem = page.locator('[data-testid="menu-language-settings"]');
  await menuItem.waitFor({ timeout: 4000 });
  await menuItem.click();
  await page.locator('[data-testid="language-settings-dialog"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(120);
}

async function closeLanguageSettings() {
  if (await page.locator('[data-testid="language-settings-dialog"]').count()) {
    await page.locator('[data-testid="language-settings-close"]').click();
    await page.locator('[data-testid="language-settings-dialog"]').waitFor({ state: 'detached', timeout: 5000 });
  }
}

async function clickApplyAndWaitResult() {
  await page.locator('[data-testid="language-settings-apply"]').click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="language-settings-dialog"]').count()) === 0 ||
      (await page.locator('[data-testid="language-settings-error"]').count()) > 0,
    '语言设置保存结果',
    8000,
  );
  if (await page.locator('[data-testid="language-settings-dialog"]').count()) {
    const error = await page.locator('[data-testid="language-settings-error"]').innerText().catch(() => '');
    throw new Error(`语言设置保存未通过：${error.trim()}`);
  }
  await page.waitForTimeout(200);
}

async function optionSnapshot(locator) {
  return locator.evaluateAll((elements) =>
    elements.map((element) => ({
      value: element.getAttribute('data-value'),
      text: element.querySelector('.loom-combo-option-text')?.textContent?.trim() ?? '',
    })),
  );
}

/** 画布空白点（elementFromPoint 不在卡片/表格/菜单/边栏/检查器上）。 */
async function findBlankPoint() {
  const point = await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]');
    if (!(canvas instanceof HTMLElement)) return null;
    const rect = canvas.getBoundingClientRect();
    const blocked = [
      '[data-loom-card]',
      '[data-loom-table]',
      '[data-loom-floating]',
      '.toast',
      '.multi-action-bar',
      '.canvas-hint',
      '.empty-state',
      '.library-rail',
      '[data-testid="sidebar"]',
      '[data-testid="inspector"]',
      '[data-testid="inspector-reference"]',
      '.bottom-bar',
    ].join(',');
    const isBlank = (x, y) => {
      const element = document.elementFromPoint(x, y);
      return Boolean(element && canvas.contains(element) && !element.closest(blocked));
    };
    for (let y = rect.top + 96; y <= rect.bottom - 90; y += 24) {
      for (let x = rect.left + 40; x <= rect.right - 40; x += 24) {
        if (isBlank(x, y)) return { x: Math.round(x), y: Math.round(y) };
      }
    }
    return null;
  });
  if (!point) throw new Error('画布上找不到空白位置');
  return point;
}

/**
 * 展开右键创建菜单的二级子菜单：一级项 hover 与 click 均可展开/切换，
 * 优先 hover，二级选项未出现时再 click 一级项。kind: 'card' | 'table' | 'shape'。
 */
async function expandCreateSubmenu(kind) {
  const trigger = page.locator(`[data-testid="create-menu-${kind}"]`);
  await trigger.waitFor({ state: 'visible', timeout: 5000 });
  await trigger.hover();
  const optionTestId =
    kind === 'card' ? 'create-card-option' : kind === 'table' ? 'create-table-option' : 'create-shape-option';
  const option = page.locator(`[data-testid="${optionTestId}"]:visible`).first();
  try {
    await option.waitFor({ state: 'visible', timeout: 1200 });
  } catch {
    await trigger.click();
    await option.waitFor({ state: 'visible', timeout: 3000 });
  }
}

async function openLanguageMenuAndPick(paneTestId, language) {
  const pane = page.locator(`[data-testid="${paneTestId}"]`);
  const buttonTestId = paneTestId === 'inspector' ? 'inspector-language' : 'inspector-reference-language';
  const menuTestId = paneTestId === 'inspector' ? 'inspector-language-menu' : 'inspector-reference-language-menu';
  const optionTestId = paneTestId === 'inspector' ? 'inspector-language-option' : 'inspector-reference-language-option';
  await pane.locator(`[data-testid="${buttonTestId}"]`).click();
  const menu = pane.locator(`[data-testid="${menuTestId}"]`);
  await menu.waitFor({ timeout: 3000 });
  await menu.locator(`[data-testid="${optionTestId}"][data-language="${language}"]`).click();
  await page.waitForTimeout(150);
}

/* ── 主流程 ───────────────────────────────────────────────── */

async function main() {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  process.env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  env.GRAPHCRAFT_HEADLESS = process.argv.includes('--show') ? '0' : '1';

  app = await electron.launch({ args: [root, '--no-sandbox'], cwd: root, env, timeout: 40000 });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await page.waitForTimeout(400);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1440, 900);
  });
  await page.waitForTimeout(300);
  await installDialogStub();

  /* ── 0. 隔离与启动 ─────────────────────────────────────── */
  await section('隔离启动', async () => {
    await check('Electron userData 指向隔离临时目录（不触碰用户真实实例）', async () => {
      const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      assert.equal(
        path.resolve(actual).toLowerCase(),
        path.resolve(userDataDir).toLowerCase(),
        `userData 应为隔离目录：${userDataDir}，实际 ${actual}`,
      );
      assert.ok(
        path.resolve(actual).toLowerCase().startsWith(path.resolve(tempRoot).toLowerCase()),
        'userData 必须落在 tests/.tmp-i18n-ui 内',
      );
      assert.ok(page.url().startsWith('file://'), `应加载本地构建页面，实际 ${page.url()}`);
    });
  });

  await openProjectFile(buildMainFixture(), 'i18n-main.json');
  await section('准备 fixture 工程', async () => {
    await check('主 fixture 经「打开工程」载入：侧栏激活「物品X」，元素/卡片就绪', async () => {
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '物品X',
        '侧栏激活类型 物品X',
        6000,
      );
      assert.equal(await page.locator('[data-testid="sidebar-item"]').count(), 2);
      assert.equal(
        await page.locator('[data-testid="element-card"][data-element-type="物品X"][data-element-name="样本甲"]').count(),
        1,
      );
      assert.equal(
        (await page.locator('[data-testid="sidebar-item"][data-element-name="样本甲"] .sidebar-item-title').innerText()).trim(),
        '样本甲',
      );
      assert.equal(
        (await page.locator('[data-testid="sidebar-item"][data-element-name="样本乙"] .sidebar-item-title').innerText()).trim(),
        '样本乙',
      );
      assert.equal(await page.title(), 'i18n-main · GraphCraft');
    });
  });

  /* ── 1. 设置面板：自定义选项译文 ────────────────────────── */
  await section('设置面板：自定义选项译文（displayLanguage=zh-CN）', async () => {
    await check('设置中主色为自定义选项；首个内联行上方出现翻译语言下拉，选项来自已启用语言且排除主语言', async () => {
      await ensureSidebarType('物品X');
      await openSettings();
      const row = await expandSettingsRow('主色');
      const cfg = row.locator('[data-testid="config-enum-config"]');
      assert.equal(await cfg.getAttribute('data-source'), 'inline');
      const select = row.locator('[data-testid="config-enum-translation-language"]');
      await select.waitFor({ timeout: 4000 });
      const options = await select
        .locator('option')
        .evaluateAll((els) => els.map((el) => ({ value: el.value, text: el.textContent?.trim() ?? '' })));
      assert.deepEqual(options.map((option) => option.value), ['', 'en-US'], '翻译语言选项应排除主语言 zh-CN');
      assert.equal(await select.inputValue(), '', '未选语言时默认“不翻译”');
      assert.equal(await row.locator('.loom-settings-translation-input').count(), 0);
      assert.equal(await row.locator('[data-testid="config-enum-option-input"]').count(), 2, '未选语言时为每项一个输入');
      const order = await row.evaluate((el) => {
        const languageRow = el.querySelector('[data-testid="config-enum-translation-language-row"]');
        const firstInlineRow = el.querySelector('.loom-settings-inline-row');
        if (!languageRow || !firstInlineRow) return null;
        return (languageRow.compareDocumentPosition(firstInlineRow) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
          ? 'before'
          : 'after';
      });
      assert.equal(order, 'before', '翻译语言下拉应位于首个 .loom-settings-inline-row 上方');
    });

    await check('选 en-US 后每个选项变上下双输入；超长/控制字符被阻止，Enter/失焦提交，清空移除译文', async () => {
      const row = settingsFieldRow('主色');
      await row.locator('[data-testid="config-enum-translation-language"]').selectOption('en-US');
      await waitFor(
        async () => (await row.locator('[data-testid="config-enum-option-translation-input"]').count()) === 2,
        '选择 en-US 后出现 2 个译文输入',
        4000,
      );
      const rows = row.locator('[data-testid="config-enum-option-row"]');
      assert.equal(await rows.count(), 2);
      const geometry = await rows.nth(0).evaluate((el) => {
        const control = el.querySelector('.loom-settings-value-control');
        if (!control) return null;
        const inputs = Array.from(control.querySelectorAll('input'));
        if (inputs.length !== 2) return null;
        return inputs.map((input) => {
          const rect = input.getBoundingClientRect();
          return {
            testid: input.getAttribute('data-testid'),
            left: rect.left,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
          };
        });
      });
      assert.ok(geometry, '每个选项应变为上下两个输入');
      assert.equal(geometry[0].testid, 'config-enum-option-input');
      assert.equal(geometry[1].testid, 'config-enum-option-translation-input');
      assert.ok(geometry[1].top >= geometry[0].bottom - 1, '译文输入应纵向位于原选项输入下方');
      assert.ok(Math.abs(geometry[1].left - geometry[0].left) <= 2, '上下输入左缘应对齐');
      assert.ok(geometry[1].width > 0, '译文输入可见');

      const first = rows.nth(0).locator('[data-testid="config-enum-option-translation-input"]');
      const second = rows.nth(1).locator('[data-testid="config-enum-option-translation-input"]');
      const err = row.locator('[data-testid="config-enum-translation-error"]');

      await first.fill('译'.repeat(61));
      await first.press('Enter');
      await err.waitFor({ timeout: 3000 });
      assert.match((await err.innerText()).trim(), /译文不能超过 60 个字符/);
      assert.equal(await first.inputValue(), '译'.repeat(61), '被拒绝的输入应保留在行内待修正');

      await first.fill('Bad\u0001Name');
      await first.press('Enter');
      await waitFor(
        async () => ((await err.count()) ? await err.innerText() : '').includes('控制字符'),
        '控制字符错误提示',
        3000,
      );
      assert.equal(await first.inputValue(), 'Bad\u0001Name');

      await first.fill('Red');
      await first.press('Enter');
      await waitFor(async () => (await err.count()) === 0, '合法译文提交后错误提示清除', 3000);
      assert.equal(await first.inputValue(), 'Red');

      await second.fill('Green');
      await second.blur();
      await waitFor(async () => (await second.inputValue()) === 'Green', '失焦提交译文', 3000);
      assert.equal(await err.count(), 0);
      await second.fill('');
      await second.blur();
      await waitFor(async () => (await second.inputValue()) === '', '清空译文输入', 3000);
      assert.equal(await err.count(), 0);
    });

    await check('保存设置：editor.schema.optionLabels 写入（仅红·en-US），业务选项值仍为原键，清空不落盘', async () => {
      await saveSettingsAndWait();
      const file = await waitForFile(
        (value) => Boolean(schemaField(value, '物品X', '主色')?.optionLabels),
        '主色 optionLabels 保存',
      );
      const field = schemaField(file, '物品X', '主色');
      assert.equal(field.type, 'enum');
      assert.equal(field.source, 'inline');
      assert.deepEqual(field.options, ['红', '绿'], '选项键（原值）不变');
      assert.deepEqual(field.optionLabels, { 红: { 'en-US': 'Red' } }, '仅保存红·en-US；已清空的绿不出现在 optionLabels');
      assert.equal(typeValue(file, '物品X', '样本甲', '主色'), '红', '业务值仍为原键');
      const referenceField = schemaField(file, '物品X', '主类');
      assert.equal(referenceField.optionLabels, undefined, '引用来源字段不应持有 optionLabels');
    });

    await check('重新打开设置：已保存译文回填到 en-US 译文输入，已清空的绿仍为空', async () => {
      await openSettings();
      const row = await expandSettingsRow('主色');
      await row.locator('[data-testid="config-enum-translation-language"]').selectOption('en-US');
      const inputs = row.locator('[data-testid="config-enum-option-translation-input"]');
      await waitFor(async () => (await inputs.count()) === 2, '译文输入出现', 4000);
      await waitFor(async () => (await inputs.nth(0).inputValue()) === 'Red', '红译文回填', 3000);
      assert.equal(await inputs.nth(1).inputValue(), '', '绿无译文应为空');
      await closeSettingsIfOpen();
    });
  });

  /* ── 2. 语言设置弹窗 ────────────────────────────────────── */
  await section('语言设置弹窗：主语言 / 显示语言 / 取消勾选主语言被拒', async () => {
    await check('弹窗存在「主语言」下拉与显示语言卡片；标签正确，默认主语言/显示语言均为 zh-CN', async () => {
      await openLanguageSettings();
      const dialog = page.locator('[data-testid="language-settings-dialog"]');
      assert.equal((await dialog.locator('h2').first().innerText()).trim(), '语言设置');
      const sourceSection = page.locator('[data-testid="language-source-section"]');
      assert.equal(await sourceSection.count(), 1, '应有主语言设置区');
      assert.equal((await sourceSection.locator('h3').innerText()).trim(), '主语言');
      const select = page.locator('[data-testid="language-source-select"]');
      assert.deepEqual(
        await select.locator('option').evaluateAll((els) => els.map((el) => el.value)),
        ['zh-CN', 'en-US'],
      );
      assert.equal(await select.inputValue(), 'zh-CN');
      assert.equal(await select.getAttribute('aria-label'), '主语言');
      const activeDisplay = page.locator('[data-testid="language-display-option"][aria-pressed="true"]');
      assert.equal(await activeDisplay.count(), 1);
      assert.equal(await activeDisplay.getAttribute('data-lang'), 'zh-CN');
      const zhRow = await page.locator('[data-testid="language-supported-row"][data-lang="zh-CN"]').innerText();
      assert.ok(zhRow.includes('显示语言'), `zh-CN 行应显示「显示语言」标签：${zhRow}`);
      assert.ok(zhRow.includes('主语言'), `zh-CN 行应显示「主语言」标签：${zhRow}`);
      const enRow = await page.locator('[data-testid="language-supported-row"][data-lang="en-US"]').innerText();
      assert.ok(!enRow.includes('显示语言') && !enRow.includes('主语言'), `en-US 行不应带显示/主语言标签：${enRow}`);
      assert.equal(await page.locator('[data-testid="language-supported-toggle"][data-lang="zh-CN"]').isChecked(), true);
      assert.equal(await page.locator('[data-testid="language-supported-toggle"][data-lang="en-US"]').isChecked(), true);
    });

    await check('取消勾选主语言被拒绝并提示，勾选状态与语言列表不变', async () => {
      await page.locator('[data-testid="language-supported-toggle"][data-lang="zh-CN"]').click();
      const error = page.locator('[data-testid="language-settings-error"]');
      await error.waitFor({ timeout: 3000 });
      assert.match((await error.innerText()).trim(), /不能取消勾选主语言/);
      assert.equal(
        await page.locator('[data-testid="language-supported-toggle"][data-lang="zh-CN"]').isChecked(),
        true,
        '主语言不能被取消勾选',
      );
      assert.equal(await page.locator('[data-testid="language-source-select"]').inputValue(), 'zh-CN');
      const file = await storedFile();
      assert.deepEqual(file.editor.localization.languages, ['zh-CN', 'en-US']);
      assert.equal(file.editor.localization.sourceLanguage, 'zh-CN');
    });

    await check('尝试把主语言切到 en-US：存在缺英文名的元素时报错，弹窗保持打开且工程保持原状', async () => {
      await page.locator('[data-testid="language-source-select"]').selectOption('en-US');
      await page.locator('[data-testid="language-settings-apply"]').click();
      const error = page.locator('[data-testid="language-settings-error"]');
      await error.waitFor({ timeout: 4000 });
      const text = (await error.innerText()).trim();
      assert.match(text, /不能切换主语言/);
      assert.match(text, /缺少有效/);
      assert.match(text, /en-US/);
      assert.equal(await page.locator('[data-testid="language-settings-dialog"]').count(), 1, '失败后弹窗应保持打开');
      await page.waitForTimeout(250);
      const file = await storedFile();
      assert.equal(file.editor.localization.sourceLanguage, 'zh-CN', '失败后主语言不变');
      assert.equal(file.editor.localization.displayLanguage, 'zh-CN');
      assert.ok(hasOwn(file.types['物品X'], '样本甲'), '元素键应保持原状');
      assert.equal(hasOwn(file.types['物品X'], 'Sample A'), false);
      assert.ok(hasOwn(file.types['物品X'], '样本乙'));
      // 复位下拉，准备只切显示语言
      await page.locator('[data-testid="language-source-select"]').selectOption('zh-CN');
      await waitFor(async () => (await page.locator('[data-testid="language-settings-error"]').count()) === 0, '错误提示清除', 3000);
    });

    await check('切换显示语言为 en-US 并保存：localization 更新，UI 与侧边栏元素名切到英文', async () => {
      await page.locator('[data-testid="language-display-option"][data-lang="en-US"]').click();
      assert.equal(
        await page.locator('[data-testid="language-display-option"][data-lang="en-US"]').getAttribute('aria-pressed'),
        'true',
      );
      await page.locator('[data-testid="language-settings-apply"]').click();
      await page.locator('[data-testid="language-settings-dialog"]').waitFor({ state: 'detached', timeout: 8000 });
      const file = await waitForFile(
        (value) => value.editor.localization.displayLanguage === 'en-US',
        '显示语言保存为 en-US',
      );
      assert.equal(file.editor.localization.sourceLanguage, 'zh-CN', '只切显示语言不改主语言');
      assert.deepEqual(file.editor.localization.languages, ['zh-CN', 'en-US']);
      await waitFor(
        async () =>
          (await page.locator('[data-testid="sidebar-settings"]').getAttribute('aria-label')) === 'Current category settings',
        '界面 UI 切换为英文',
        5000,
      );
      await waitFor(
        async () =>
          (await page.locator('[data-testid="sidebar-item"][data-element-name="样本甲"] .sidebar-item-title').innerText()).trim() ===
          'Sample A',
        '侧边栏显示英文元素名',
        5000,
      );
    });
  });

  /* ── 3. 显示层译文（displayLanguage=en-US） ─────────────── */
  await section('显示层译文（displayLanguage=en-US）', async () => {
    await check('卡片标题/卡片字段值/侧边栏显示译文，data-element-name 仍为键；无译文回退键', async () => {
      await ensureSelected('物品X', '样本甲');
      const card = page.locator('[data-testid="element-card"][data-element-type="物品X"][data-element-name="样本甲"]');
      await card.waitFor({ timeout: 4000 });
      assert.equal((await card.locator('.loom-el-name').innerText()).trim(), 'Sample A');
      const cardValues = await card
        .locator('.loom-el-fields .loom-el-field .loom-el-field-value')
        .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? ''));
      assert.deepEqual(cardValues, ['Red', 'Alpha'], '卡片字段值应显示选项译文与引用元素译文');
      assert.equal(await card.getAttribute('data-element-name'), '样本甲', '卡片数据属性仍为元素键');
      assert.equal(await card.getAttribute('data-element-type'), '物品X');
      const item = page.locator('[data-testid="sidebar-item"][data-element-name="样本甲"]');
      assert.equal((await item.locator('.sidebar-item-title').innerText()).trim(), 'Sample A');
      assert.equal(await item.getAttribute('data-element-name'), '样本甲', '侧边栏数据属性仍为元素键');
      const fallbackItem = page.locator('[data-testid="sidebar-item"][data-element-name="样本乙"]');
      assert.equal((await fallbackItem.locator('.sidebar-item-title').innerText()).trim(), '样本乙', '无译文回退元素键');
    });

    await check('检查器自定义选项显示英文译文，候选 data-value 仍为键（未译文候选回退）', async () => {
      const field = page.locator('[data-testid="inspector-field"][data-field-name="主色"]');
      await field.waitFor({ timeout: 4000 });
      const input = field.locator('[data-testid="field-enum-input"]');
      await waitFor(async () => (await input.inputValue()) === 'Red', '检查器主色显示 Red', 4000);
      await field.locator('[data-testid="field-enum-toggle"]').click();
      await field.locator('[data-testid="field-enum-option"]').first().waitFor({ timeout: 3000 });
      const options = await optionSnapshot(field.locator('[data-testid="field-enum-option"]'));
      assert.deepEqual(
        options,
        [
          { value: '红', text: 'Red' },
          { value: '绿', text: '绿' },
        ],
        '选项译文显示但候选 data-value 仍为选项键',
      );
      await field.locator('[data-testid="field-enum-toggle"]').click();
      await waitFor(async () => (await field.locator('[data-testid="field-enum-option"]').count()) === 0, '候选关闭', 3000);
    });

    await check('检查器引用字段显示目标元素名称译文，候选 data-value 仍为元素键', async () => {
      const field = page.locator('[data-testid="inspector-field"][data-field-name="主类"]');
      await field.waitFor({ timeout: 4000 });
      const input = field.locator('[data-testid="field-enum-input"]');
      await waitFor(async () => (await input.inputValue()) === 'Alpha', '检查器主类显示 Alpha', 4000);
      await field.locator('[data-testid="field-enum-toggle"]').click();
      await field.locator('[data-testid="field-enum-option"]').first().waitFor({ timeout: 3000 });
      const options = await optionSnapshot(field.locator('[data-testid="field-enum-option"]'));
      assert.deepEqual(options, [
        { value: '甲', text: 'Alpha' },
        { value: '乙', text: 'Beta' },
      ]);
      await field.locator('[data-testid="field-enum-toggle"]').click();
    });

    await check('表格行头显示元素名称译文，data-row 仍为元素键；无译文行回退', async () => {
      const before = await page.locator('[data-testid="loom-table"][data-table-type="物品X"]').count();
      const point = await findBlankPoint();
      await page.mouse.click(point.x, point.y, { button: 'right' });
      await page.locator('[data-testid="create-menu"]').waitFor({ timeout: 5000 });
      await expandCreateSubmenu('table');
      await page.locator('[data-testid="create-table-option"][data-create-type="物品X"]:visible').click();
      await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
      await waitFor(
        async () => (await page.locator('[data-testid="loom-table"][data-table-type="物品X"]').count()) === before + 1,
        '画布新建「物品X」表格',
        5000,
      );
      const table = page.locator('[data-testid="loom-table"][data-table-type="物品X"]').last();
      await waitFor(
        async () => (await table.locator('[data-testid="table-row"]').count()) === 2,
        '表格出现 2 个元素行',
        5000,
      );
      const rows = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
        elements.map((element) => ({
          key: element.getAttribute('data-row'),
          text: element.querySelector('.loom-table-row-name')?.textContent?.trim() ?? '',
        })),
      );
      assert.deepEqual(
        rows,
        [
          { key: '样本甲', text: 'Sample A' },
          { key: '样本乙', text: '样本乙' },
        ],
        '表格行头显示译文但 data-row 仍为元素键',
      );
    });

    await check('表格单选单元格：译文与另一原始键同名时，聚焦失焦/回车不静默改值；真正输入译文仍切换', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="物品X"]').last();
      const cell = table.locator(
        '[data-testid="table-cell"][data-row="样本甲"][data-col="冲突色"]',
      );
      const input = cell.locator('[data-testid="table-enum-input"]');
      await waitFor(async () => (await input.count()) === 1, '表格出现冲突色单选单元格', 5000);
      await waitFor(async () => (await input.inputValue()) === 'Iron', '当前值显示译文 Iron', 4000);

      // 聚焦但不编辑：失焦不得按「译文 == 另一原始键」把 铁 改成 Iron。
      await input.click();
      await page.waitForTimeout(100);
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForTimeout(500);
      let file = await storedFile();
      assert.equal(typeValue(file, '物品X', '样本甲', '冲突色'), '铁', '未编辑失焦不改写数据键');
      assert.equal(await input.inputValue(), 'Iron', '未编辑失焦后仍显示当前值译文');

      // 聚焦后直接回车同样不得提交。
      await input.click();
      await page.waitForTimeout(100);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
      file = await storedFile();
      assert.equal(typeValue(file, '物品X', '样本甲', '冲突色'), '铁', '未编辑回车不改写数据键');

      // 从候选中显式选择 key=Iron 仍提交原始键（而不是被显示名歧义吞掉）。
      await input.click();
      await page.locator('[data-testid="table-enum-option"][data-value="Iron"]').first().click();
      await waitForFile(
        (saved) => typeValue(saved, '物品X', '样本甲', '冲突色') === 'Iron',
        '显式选择 Iron 原始键',
      );

      // 真正输入另一选项的译文 Copper 后失焦：仍能正确切换到 铜。
      await input.click();
      await input.fill('Copper');
      await page.evaluate(() => document.activeElement?.blur());
      await waitForFile(
        (saved) => typeValue(saved, '物品X', '样本甲', '冲突色') === '铜',
        '输入译文 Copper 后失焦切换到 铜',
      );
      await waitFor(async () => (await input.inputValue()) === 'Copper', '失焦后显示 Copper', 4000);
    });
  });

  /* ── 4. 显示语言切回 zh-CN ─────────────────────────────── */
  await section('显示语言切回 zh-CN', async () => {
    await check('显示语言切回中文：localization 更新，UI/侧边栏/检查器主语言显示名回退正确', async () => {
      await openLanguageSettings();
      await page.locator('[data-testid="language-display-option"][data-lang="zh-CN"]').click();
      await page.locator('[data-testid="language-settings-apply"]').click();
      await page.locator('[data-testid="language-settings-dialog"]').waitFor({ state: 'detached', timeout: 8000 });
      const file = await waitForFile(
        (value) => value.editor.localization.displayLanguage === 'zh-CN',
        '显示语言保存为 zh-CN',
      );
      assert.equal(file.editor.localization.sourceLanguage, 'zh-CN');
      await waitFor(
        async () =>
          (await page.locator('[data-testid="sidebar-item"][data-element-name="样本甲"] .sidebar-item-title').innerText()).trim() ===
          '样本甲',
        '侧边栏回退主语言显示名',
        5000,
      );
      await ensureSelected('物品X', '样本甲');
      await waitFor(
        async () =>
          (await page.locator('[data-testid="inspector"] [data-testid="element-name"]').innerText()).trim() === '样本甲',
        '检查器回退主语言显示名',
        4000,
      );
      const colorInput = page.locator(
        '[data-testid="inspector-field"][data-field-name="主色"] [data-testid="field-enum-input"]',
      );
      await waitFor(async () => (await colorInput.inputValue()) === '红', '检查器主色回退中文键', 4000);
      const refInput = page.locator(
        '[data-testid="inspector-field"][data-field-name="主类"] [data-testid="field-enum-input"]',
      );
      await waitFor(async () => (await refInput.inputValue()) === '甲', '检查器主类回退中文键', 4000);
    });
  });

  /* ── 5. Inspector 双语对照 ─────────────────────────────── */
  await section('Inspector 双语对照', async () => {
    await check('右栏选 English 后出现双栏；左右名称按各自语言显示；两栏名称编辑入口均可用', async () => {
      await ensureSelected('物品X', '样本甲');
      await page.locator('[data-testid="inspector-language"]').click();
      const menu = page.locator('[data-testid="inspector-language-menu"]');
      await menu.waitFor({ timeout: 3000 });
      const languages = await menu
        .locator('[data-testid="inspector-language-option"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-language')));
      assert.deepEqual(languages, ['zh-CN', 'en-US']);
      await menu.locator('[data-testid="inspector-language-option"][data-language="en-US"]').click();
      await page.locator('[data-testid="inspector-reference"]').waitFor({ timeout: 4000 });
      const left = page.locator('[data-testid="inspector-reference"]');
      const right = page.locator('[data-testid="inspector"]');
      assert.equal((await left.locator('[data-testid="reference-element-name"]').innerText()).trim(), '样本甲');
      assert.equal((await right.locator('[data-testid="element-name"]').innerText()).trim(), 'Sample A');
      assert.equal((await right.locator('[data-testid="inspector-language-code"]').innerText()).trim(), 'en-US');
      assert.equal(
        (await left.locator('[data-testid="inspector-reference-language-code"]').innerText()).trim(),
        'zh-CN',
      );
      assert.equal(await left.locator('[data-testid="reference-element-name-edit"]').count(), 1, '左栏名称编辑按钮存在');
      assert.equal(await right.locator('[data-testid="element-name-edit"]').count(), 1, '右栏名称编辑按钮存在');
      const order = await page.locator('[data-testid="inspector-dock"]').evaluate((el) => {
        const a = el.querySelector('[data-testid="inspector-reference"]');
        const b = el.querySelector('[data-testid="inspector"]');
        if (!a || !b) return null;
        return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
          ? 'left-before-right'
          : 'right-before-left';
      });
      assert.equal(order, 'left-before-right', '左栏（对照）应在左，右栏（编辑）在右');
    });

    await check('右栏编辑英文名写入 elementLabels，元素键与业务值不变', async () => {
      const right = page.locator('[data-testid="inspector"]');
      await right.locator('[data-testid="element-name-edit"]').click();
      const input = right.locator('[data-testid="element-name-input"]');
      await input.waitFor({ timeout: 3000 });
      await input.fill('Sample Alpha');
      await input.press('Enter');
      await waitFor(
        async () =>
          (await right.locator('[data-testid="element-name"]').innerText()).trim() === 'Sample Alpha',
        '右栏英文名更新为 Sample Alpha',
        4000,
      );
      const file = await waitForFile(
        (value) => value.editor.schema['物品X']?.elementLabels?.['样本甲']?.['en-US'] === 'Sample Alpha',
        '英文名写入 elementLabels',
      );
      assert.ok(hasOwn(file.types['物品X'], '样本甲'), '元素键不变');
      assert.equal(hasOwn(file.types['物品X'], 'Sample Alpha'), false, '非主语言编辑不得改元素键');
      assert.equal(hasOwn(file.types['物品X'], 'Sample A'), false);
      assert.equal(typeValue(file, '物品X', '样本甲', '主色'), '红');
      assert.equal(
        await page.locator('[data-testid="element-card"][data-element-type="物品X"][data-element-name="样本甲"]').count(),
        1,
      );
      assert.equal(
        (await page.locator('[data-testid="sidebar-item"][data-element-name="样本甲"] .sidebar-item-title').innerText()).trim(),
        '样本甲',
        'displayLanguage=zh-CN 下侧边栏仍显示主语言名',
      );
    });

    await check('左栏（主语言）编辑中文名：元素键更新并迁移引用 / 默认值 / elementLabels / 布局，右栏译文保持', async () => {
      const left = page.locator('[data-testid="inspector-reference"]');
      const right = page.locator('[data-testid="inspector"]');
      await left.locator('[data-testid="reference-element-name-edit"]').click();
      const input = left.locator('[data-testid="reference-element-name-input"]');
      await input.waitFor({ timeout: 3000 });
      await input.fill('样本甲改');
      await input.press('Enter');
      await waitFor(
        async () =>
          (await left.locator('[data-testid="reference-element-name"]').innerText()).trim() === '样本甲改',
        '左栏主语言名更新为 样本甲改',
        4000,
      );
      const file = await waitForFile(
        (value) => hasOwn(value.types['物品X'], '样本甲改'),
        '元素键迁移为 样本甲改',
      );
      assert.equal(hasOwn(file.types['物品X'], '样本甲'), false, '旧元素键应移除');
      assert.equal(hasOwn(file.types['产物X'], '产品一'), true);
      assert.equal(typeValue(file, '产物X', '产品一', '来源'), '样本甲改', '引用字段值应迁移到新元素名');
      assert.equal(
        schemaField(file, '产物X', '来源').default,
        '样本甲改',
        '引用字段默认值应迁移到新元素名',
      );
      const labels = file.editor.schema['物品X'].elementLabels;
      assert.equal(labels?.['样本甲改']?.['en-US'], 'Sample Alpha', '英文译文应跟随元素键迁移');
      assert.equal(hasOwn(labels, '样本甲'), false, '旧键下不应残留 elementLabels');
      const sheet = file.editor.sheets[0];
      assert.ok(sheet.positions['物品X'] && hasOwn(sheet.positions['物品X'], '样本甲改'), '布局位置应迁移');
      assert.equal(hasOwn(sheet.positions['物品X'], '样本甲'), false);
      assert.ok(
        Array.isArray(sheet.visible['物品X']) && sheet.visible['物品X'].includes('样本甲改'),
        '可见性列表应迁移',
      );
      await waitFor(
        async () =>
          (await right.locator('[data-testid="element-name"]').innerText()).trim() === 'Sample Alpha',
        '右栏英文译文在改名后仍显示 Sample Alpha',
        4000,
      );
      assert.equal(
        await page
          .locator('[data-testid="element-card"][data-element-type="物品X"][data-element-name="样本甲改"]')
          .count(),
        1,
        '卡片数据属性应使用新元素键',
      );
      assert.equal(
        (await page.locator('[data-testid="sidebar-item"][data-element-name="样本甲改"] .sidebar-item-title').innerText()).trim(),
        '样本甲改',
      );
      assert.equal(await page.locator('[data-testid="sidebar-item"][data-element-name="样本甲"]').count(), 0);
    });

    await check('右栏切回中文退出对照并显示主语言名；再选 English 恢复双栏；无译文元素右栏回退主语言名', async () => {
      await openLanguageMenuAndPick('inspector', 'zh-CN');
      await page.locator('[data-testid="inspector-reference"]').waitFor({ state: 'detached', timeout: 4000 });
      await waitFor(
        async () =>
          (await page.locator('[data-testid="inspector"] [data-testid="element-name"]').innerText()).trim() === '样本甲改',
        '单栏显示主语言名 样本甲改',
        3000,
      );
      await openLanguageMenuAndPick('inspector', 'en-US');
      await page.locator('[data-testid="inspector-reference"]').waitFor({ timeout: 4000 });
      assert.equal(
        (await page.locator('[data-testid="inspector-reference"] [data-testid="reference-element-name"]').innerText()).trim(),
        '样本甲改',
      );
      assert.equal(
        (await page.locator('[data-testid="inspector"] [data-testid="element-name"]').innerText()).trim(),
        'Sample Alpha',
      );
      // 选择无英文译文的元素：右栏回退到主语言名（元素键）
      await page
        .locator('[data-testid="sidebar-item"][data-element-type="物品X"][data-element-name="样本乙"] .sidebar-item-main')
        .click();
      await waitFor(
        async () =>
          (await page.locator('[data-testid="inspector"] [data-testid="element-name"]').innerText()).trim() === '样本乙',
        '无译文元素右栏回退主语言名',
        4000,
      );
      assert.equal(
        (await page.locator('[data-testid="inspector-reference"] [data-testid="reference-element-name"]').innerText()).trim(),
        '样本乙',
      );
      assert.equal(
        (await page.locator('[data-testid="inspector-language-code"]').innerText()).trim(),
        'en-US',
      );
    });
  });

  /* ── 6. 主语言切换成功 ─────────────────────────────────── */
  await section('主语言切换（所有元素有合法英文名）：成功并迁移', async () => {
    await openProjectFile(buildAllTranslatedFixture(), 'i18n-translated.json');
    await check('经「打开工程」载入全译文 fixture：侧栏激活「物件」，元素显示中文名', async () => {
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '物件',
        '侧栏激活类型 物件',
        6000,
      );
      assert.equal(await page.title(), 'i18n-translated · GraphCraft');
      assert.equal(
        (await page.locator('[data-testid="sidebar-item"][data-element-type="物件"][data-element-name="样本"] .sidebar-item-title').innerText()).trim(),
        '样本',
      );
      assert.equal(
        (await page.locator('[data-testid="element-card"][data-element-type="物件"][data-element-name="样本"]').count()),
        1,
      );
    });

    await check('把主语言切到 en-US 并保存：元素键/引用/默认值迁移，旧中文名保留为 zh-CN 译文', async () => {
      await openLanguageSettings();
      const select = page.locator('[data-testid="language-source-select"]');
      assert.equal(await select.inputValue(), 'zh-CN');
      await select.selectOption('en-US');
      await clickApplyAndWaitResult();
      const file = await waitForFile(
        (value) => value.editor.localization.sourceLanguage === 'en-US',
        'sourceLanguage 保存为 en-US',
      );
      assert.deepEqual(file.editor.localization, {
        languages: ['zh-CN', 'en-US'],
        displayLanguage: 'zh-CN',
        sourceLanguage: 'en-US',
      });
      assert.deepEqual(Object.keys(file.types['类别']), ['Alpha', 'Beta'], '类别元素键应迁移为英文名');
      assert.equal(hasOwn(file.types['类别'], '甲'), false);
      assert.deepEqual(Object.keys(file.types['物件']), ['Sample'], '物件元素键应迁移为英文名');
      assert.deepEqual(
        file.editor.schema['类别'].elementLabels,
        { Alpha: { 'zh-CN': '甲' }, Beta: { 'zh-CN': '乙' } },
        '旧中文名应保留为 zh-CN 译文',
      );
      assert.deepEqual(file.editor.schema['物件'].elementLabels, { Sample: { 'zh-CN': '样本' } });
      assert.equal(typeValue(file, '物件', 'Sample', '主类'), 'Alpha', '引用字段值应迁移到新主语言名');
      const field = schemaField(file, '物件', '主类');
      assert.equal(field.default, 'Alpha', '引用字段默认值应迁移');
      assert.equal(field.enumType, '类别', '类型名/目标类型不被翻译');
    });

    await check('切换后 UI（displayLanguage 仍 zh-CN）：侧栏数据键为英文、显示名回退旧中文名；引用候选显示中文译文', async () => {
      await waitFor(
        async () =>
          (
            await page
              .locator('[data-testid="sidebar-item"][data-element-type="物件"][data-element-name="Sample"] .sidebar-item-title')
              .innerText()
          ).trim() === '样本',
        '侧栏数据键为 Sample、显示名为旧中文名 样本',
        5000,
      );
      await selectSidebarElement('物件', 'Sample');
      await waitFor(
        async () =>
          (await page.locator('[data-testid="inspector"] [data-testid="element-name"]').innerText()).trim() === '样本',
        '检查器显示中文名 样本',
        4000,
      );
      const field = page.locator('[data-testid="inspector-field"][data-field-name="主类"]');
      const input = field.locator('[data-testid="field-enum-input"]');
      await waitFor(async () => (await input.inputValue()) === '甲', '引用字段显示中文译文', 4000);
      await field.locator('[data-testid="field-enum-toggle"]').click();
      await field.locator('[data-testid="field-enum-option"]').first().waitFor({ timeout: 3000 });
      const options = await optionSnapshot(field.locator('[data-testid="field-enum-option"]'));
      assert.deepEqual(options, [
        { value: 'Alpha', text: '甲' },
        { value: 'Beta', text: '乙' },
      ]);
      await field.locator('[data-testid="field-enum-toggle"]').click();
    });

    await check('重新打开语言设置：主语言标签移动到 en-US，zh-CN 仍为显示语言', async () => {
      await openLanguageSettings();
      assert.equal(await page.locator('[data-testid="language-source-select"]').inputValue(), 'en-US');
      const enRow = await page.locator('[data-testid="language-supported-row"][data-lang="en-US"]').innerText();
      const zhRow = await page.locator('[data-testid="language-supported-row"][data-lang="zh-CN"]').innerText();
      assert.ok(enRow.includes('主语言'), `en-US 行应显示主语言标签：${enRow}`);
      assert.ok(zhRow.includes('显示语言'), `zh-CN 行应显示显示语言标签：${zhRow}`);
      assert.ok(!zhRow.includes('主语言'), `zh-CN 行不应再有主语言标签：${zhRow}`);
      await closeLanguageSettings();
    });
  });

  await app.close();
  app = null;
  assert.equal(pageErrors.length, 0, `渲染进程不应有未捕获错误：${pageErrors.join(' | ')}`);
  console.log('\n════════════════════════════════════════════════════════════');
  const passed = results.filter((entry) => entry.ok).length;
  console.log(`i18n / 主语言 / 双语对照 · 隔离 UI 回归：${passed} 通过 / ${results.length - passed} 失败 / 共 ${results.length}`);
  fs.writeFileSync(
    path.join(tempRoot, 'results.json'),
    JSON.stringify({ passed, total: results.length, results, pageErrors }, null, 2),
  );
  if (passed !== results.length) process.exitCode = 1;
}

main()
  .catch(async (error) => {
    console.error(error);
    if (page) {
      await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
    }
    results.push({ name: '[致命错误] UI 测试异常终止', ok: false, detail: error?.stack || String(error) });
    console.error(
      `\ni18n / 主语言 / 双语对照 · 隔离 UI 回归：${results.filter((entry) => entry.ok).length} 通过 / ${results.length - results.filter((entry) => entry.ok).length} 失败 / 共 ${results.length}`,
    );
    try {
      fs.writeFileSync(
        path.join(tempRoot, 'results.json'),
        JSON.stringify({ results, pageErrors, fatal: String(error?.stack || error) }, null, 2),
      );
    } catch {
      /* 临时目录可能尚不存在 */
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    if (app) await app.close().catch(() => undefined);
  });
