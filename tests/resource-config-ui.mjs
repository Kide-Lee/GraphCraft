#!/usr/bin/env node
/**
 * 资源库「未分类」入口与小类点击交互 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/resource-config-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-config-ui/user-data，不触碰真实实例数据。
 *
 * 覆盖：
 *  - 空类型打开大类：不自动打开设置；没有未分类元素时不渲染未分类条目（Rail 无高亮、Sidebar 展示全部 / 空态「还没有元素」）；
 *  - 未分类条目仅在存在未分类元素时追加在真实小类之后（key __none__、kind none、label 未分类、计数正确），不可重命名 / 删除；
 *  - 所有小类点击统一：点未选中 → 选中并打开 Sidebar；再次点已选中 → 取消选中（清除高亮）并收起 Sidebar（Rail 保持展开）；
 *  - 未分类视图下新增元素保持未分类（含分类字段默认值已设为真实选项的 B1 回归）；真实小类下新增归入该小类；
 *  - 归类 / 删除最后一个未分类元素后未分类条目消失、高亮清除且不打开设置；撤销恢复后条目与高亮回来；
 *  - 隐藏引用目标定位到未分类：左栏切到大类、选中未分类条目并筛选出目标行，不打开设置；
 *  - 示例工程全部已分类不出现未分类条目；保存设置 / 切换小类 / 载入示例 / 左栏收起的工程均不自动打开设置、不误改写 UI 标记；
 *  - Sidebar 空列表恢复「还没有元素」，搜索无匹配提示保留。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, 'tests', '.tmp-config-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const STORAGE_KEY = 'recipe-loom:project:v3';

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
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error?.message || error}`);
    if (page) {
      await page
        .screenshot({ path: path.join(tempRoot, `fail-${String(results.length).padStart(2, '0')}.png`) })
        .catch(() => undefined);
    }
  }
}

async function section(name, fn) {
  console.log(`\n▶ ${name}`);
  try {
    await fn();
  } catch (error) {
    console.error(`  ✗ [段落错误] ${name}: ${error?.stack || error}`);
    results.push({ name: `[段落错误] ${name}`, ok: false, detail: error?.stack || String(error) });
  }
}

async function storageRecord() {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }, STORAGE_KEY);
}

async function storedFile() {
  return (await storageRecord())?.file ?? null;
}

async function waitForFile(predicate, description, timeoutMs = 10000) {
  return waitFor(async () => {
    const file = await storedFile();
    if (!file) return null;
    return (await predicate(file)) ? file : null;
  }, `v3 本地自动保存：${description}`, timeoutMs);
}

function fieldValue(file, typeName, elementName, fieldName) {
  const element = file?.types?.[typeName]?.[elementName];
  if (!element) throw new Error(`存档中没有 ${typeName}/${elementName}`);
  return element[fieldName];
}

function schemaField(file, typeName, fieldName) {
  return file?.editor?.schema?.[typeName]?.fields?.find((field) => field.name === fieldName) ?? null;
}

/* ── DOM 小工具 ───────────────────────────────────────────── */

const settingsPanel = () => page.locator('[data-testid="settings-panel"]');
const sidebar = () => page.locator('[data-testid="sidebar"]');
/** 未分类条目（仅当存在未分类元素时渲染）。 */
const uncategorizedRail = () =>
  page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]');
const fieldRow = (name) => page.locator(`[data-testid="settings-field-row"][data-field-name="${name}"]`);
const inspectorField = (name) => page.locator(`[data-testid="inspector-field"][data-field-name="${name}"]`);
const sidebarItem = (typeName, name) =>
  page.locator(`[data-testid="sidebar-item"][data-element-type="${typeName}"][data-element-name="${name}"]`);

async function railSubcategories() {
  return page.locator('[data-testid="rail-subcategory"]').evaluateAll((elements) =>
    elements.map((element) => ({
      key: element.getAttribute('data-subcategory-key'),
      kind: element.getAttribute('data-subcategory-kind'),
      label: (element.querySelector('.library-rail-category-name')?.textContent ?? '').trim(),
      count: Number((element.querySelector('.library-rail-count')?.textContent ?? '').trim()),
      pressed: element.getAttribute('aria-pressed'),
    })),
  );
}

async function sidebarNames() {
  return page.locator('[data-testid="sidebar-item"]').evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-element-name')),
  );
}

async function sidebarHeaderText() {
  return (await page.locator('.sidebar-list-head').innerText()).replace(/\s+/g, ' ').trim();
}

/** 确保「未分类」条目处于选中态（条目自动高亮与否取决于进入大类后的解析，不强制要求）。 */
async function ensureUncategorizedSelected() {
  if ((await uncategorizedRail().getAttribute('aria-pressed')) !== 'true') {
    await uncategorizedRail().click();
  }
  await waitFor(
    async () =>
      (await page.locator('[data-testid="sidebar-subcategory"]').count()) === 1 &&
      (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '未分类',
    '选中未分类条目',
    5000,
  );
}

async function addAndRenameElement(typeName, name) {
  await page.locator('[data-testid="sidebar-add"]').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  // 注意：新增可能让未分类条目从无到有，侧栏会同时切到未分类筛选，项数不一定 +1；按名称控件等新增完成。
  await waitFor(
    async () =>
      (await page.locator('[data-testid="element-name-input"], [data-testid="element-name-edit"]').count()) > 0,
    '新增元素进入名称编辑',
    5000,
  );
  if ((await page.locator('[data-testid="element-name-input"]').count()) === 0) {
    await page.locator('[data-testid="element-name-edit"]').click();
  }
  const input = page.locator('[data-testid="element-name-input"]');
  await input.waitFor({ timeout: 5000 });
  await input.fill(name);
  await input.press('Enter');
  await waitFor(
    async () =>
      (await page.locator('[data-testid="element-name-input"]').count()) === 0 &&
      (await page.locator('[data-testid="element-name"]').innerText()).trim() === name,
    `元素命名为「${name}」`,
    5000,
  );
  await waitForFile((file) => Boolean(file.types[typeName]?.[name]), `${typeName}/${name} 保存`);
  await sidebarItem(typeName, name).waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
}

async function addCategoryOptions(options) {
  await page.locator('[data-testid="sidebar-settings"]').click();
  await settingsPanel().waitFor({ timeout: 5000 });
  const row = fieldRow('类型');
  await row.waitFor({ timeout: 5000 });
  const expand = row.locator('[data-testid="field-expand"]');
  if ((await expand.getAttribute('aria-expanded')) !== 'true') {
    await expand.click();
    await page.waitForTimeout(120);
  }
  for (const option of options) {
    const before = await row.locator('[data-testid="config-enum-option-input"]').count();
    await row.locator('[data-testid="config-enum-option-add"]').click();
    await waitFor(
      async () => (await row.locator('[data-testid="config-enum-option-input"]').count()) === before + 1,
      `新增分类选项输入行「${option}」`,
      5000,
    );
    const input = row.locator('[data-testid="config-enum-option-input"]').last();
    await input.fill(option);
    await input.blur();
    await page.waitForTimeout(100);
  }
  await page.locator('[data-testid="settings-save"]').click();
  await settingsPanel().waitFor({ state: 'detached', timeout: 8000 });
  await page.waitForTimeout(150);
}

async function selectSidebarElement(name) {
  const item = page.locator(`[data-testid="sidebar-item"][data-element-type="物品"][data-element-name="${name}"]`);
  await item.waitFor({ timeout: 5000 });
  await item.locator('.sidebar-item-main').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(120);
}

async function setInspectorCategory(name, option) {
  const field = inspectorField('类型');
  await field.waitFor({ timeout: 5000 });
  const root = field.locator('.loom-enum[data-multiple="false"]');
  assert.equal(await root.getAttribute('data-source'), 'inline', '资源分类字段为内联单选');
  await field.locator('[data-testid="field-enum-toggle"]').click();
  const optionLocator = field.locator(`[data-testid="field-enum-option"][data-value="${option}"]`);
  await optionLocator.waitFor({ timeout: 5000 });
  await optionLocator.click();
  await waitForFile((file) => fieldValue(file, '物品', name, '类型') === option, `物品/${name} 类型改为「${option}」`);
  await page.waitForTimeout(120);
}

async function blurAndShortcut(key) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press(key);
}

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

async function rightClickCreateTable(typeName) {
  if ((await page.locator('[data-testid="create-menu"]').count()) > 0) {
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
  }
  const point = await findBlankPoint();
  const before = await page.locator('[data-testid="loom-table"]').count();
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await page.locator('[data-testid="create-menu"]').waitFor({ timeout: 5000 });
  await expandCreateSubmenu('table');
  await page.locator(`[data-testid="create-table-option"][data-create-type="${typeName}"]:visible`).click();
  await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
  await waitFor(async () => (await page.locator('[data-testid="loom-table"]').count()) === before + 1, `新建「${typeName}」表格`, 5000);
  await page.waitForTimeout(250);
  return page.locator('[data-testid="loom-table"]').nth(before);
}

async function loadExampleProject() {
  await page.locator('[aria-label="更多操作"]').click();
  await page.getByRole('menuitem', { name: /打开示例文件/ }).click();
  await page.waitForSelector('.toast', { timeout: 10000 });
  await waitFor(
    async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例',
    '示例工程标题',
    8000,
  );
  await page.waitForTimeout(450);
}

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
  await page.waitForTimeout(450);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
  });
  await page.waitForTimeout(300);

  await section('空白工程打开物品：不自动打开设置、无未分类条目、Sidebar 空态', async () => {
    await check('点击物品大类：不打开设置；空类型不渲染未分类条目；Rail 无高亮、Sidebar 显示空态「还没有元素」', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await sidebar().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '打开空大类不再自动打开设置');
      assert.equal(await uncategorizedRail().count(), 0, '没有未分类元素时不渲染未分类条目');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="none"]').count(), 0);
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="config"]').count(), 0, '不再有配置伪类');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="all"]').count(), 0, '不再有「全部」伪类');
      assert.deepEqual(await railSubcategories(), [], '空类型没有任何小类条目');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0, 'Rail 无高亮');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      assert.equal(await page.locator('[data-testid="rail-new-subcategory"]').count(), 1, 'Rail 新增入口可用');
      assert.equal(await sidebar().getAttribute('data-current-type'), '物品');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory"]').count(), 0, '不按小类筛选时不显示小类头部');
      const header = await sidebarHeaderText();
      assert.ok(header.includes('物品'), `头部显示当前类型：${header}`);
      assert.ok(header.includes('0 个'), `空类型数量 0：${header}`);
      assert.ok(!header.includes(' / '), `头部不重复类型 / 小类前缀：${header}`);
      assert.equal(
        (await page.locator('.sidebar-empty strong').innerText()).trim(),
        '还没有元素',
        '空类型空态显示「还没有元素」',
      );
    });

    await check('未分类视图下新增元素：未分类条目出现且计数正确、保持未分类；不可重命名 / 删除', async () => {
      await addAndRenameElement('物品', '甲');
      let file = await waitForFile((value) => Boolean(value.types['物品']?.['甲']), '甲保存');
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '', '空类型下新增元素保持未分类');
      await waitFor(async () => (await uncategorizedRail().count()) === 1, '新增未分类元素后未分类条目出现', 5000);
      await ensureUncategorizedSelected();
      assert.deepEqual(await sidebarNames(), ['甲'], '未分类视图列出甲');
      let subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => [entry.key, entry.kind, entry.label, entry.count]),
        [['__none__', 'none', '未分类', 1]],
        '未分类条目在真实小类之后追加',
      );
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true', '选中后未分类条目高亮');
      assert.equal(await settingsPanel().count(), 0, '新增后不打开设置');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 0, '未分类不可重命名');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 0, '未分类不可删除');
      const header = await sidebarHeaderText();
      assert.ok(header.includes('未分类'), `Sidebar 头部显示「未分类」：${header}`);
      assert.ok(header.includes('1 个'), `未分类头部数量 1：${header}`);
      assert.ok(!header.includes('物品 / 未分类'), `头部不重复类型 / 小类前缀：${header}`);

      await addAndRenameElement('物品', '乙');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '未分类视图列出两个未分类元素');
      file = await storedFile();
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '', '第二个新增元素同样保持未分类');
      subs = await railSubcategories();
      assert.deepEqual(subs.map((entry) => [entry.key, entry.kind, entry.count]), [['__none__', 'none', 2]], '未分类计数增长到 2');
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true', '新增后仍选中未分类');
    });
  });

  await section('小类点击统一语义与分类字段选项保存', async () => {
    await check('在未分类视图保存分类字段选项：设置关闭后仍停留未分类，不自动打开设置', async () => {
      await addCategoryOptions(['矿物', '金属']);
      await sidebar().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '保存设置后关闭且不重开');
      assert.equal(await sidebar().getAttribute('data-current-type'), '物品');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '保存未改动未分类归属');
      const file = await waitForFile(
        (value) => schemaField(value, '物品', '类型')?.options.includes('金属') ?? false,
        '分类选项保存',
      );
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属']);
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.label, entry.count, entry.pressed]),
        [
          ['矿物', 'sub', '矿物', 0, 'false'],
          ['金属', 'sub', '金属', 0, 'false'],
          ['__none__', 'none', '未分类', 2, 'true'],
        ],
        '未分类固定在真实小类之后并保持高亮',
      );
    });

    await check('真实小类只展示匹配元素；再次点击已选中的真实小类取消选中并收起 Sidebar（Rail 保持展开）', async () => {
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '矿物',
        '选中真实小类矿物',
        5000,
      );
      assert.deepEqual(await sidebarNames(), [], '空的真实小类不展示任何元素');
      assert.equal(await settingsPanel().count(), 0, '点真实小类不打开设置');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'false');
      assert.equal(
        (await page.locator('.sidebar-empty strong').innerText()).trim(),
        '还没有元素',
        '空真实小类显示「还没有元素」',
      );

      // 再次点击已选中的矿物：取消选中（清除高亮）并收起 Sidebar，Rail 仍展开。
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(async () => (await sidebar().count()) === 0, '再次点击矿物收起 Sidebar', 5000);
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'false',
        '再次点击已选中的真实小类清除高亮',
      );
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0, '取消选中后 Rail 无高亮');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      assert.equal(await page.locator('[data-testid="rail-kind"]').count(), 0, '不退回一级菜单');
      assert.equal(await settingsPanel().count(), 0, '取消选中不打开设置');

      // 再点矿物：重新选中并展开 Sidebar。
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(async () => (await sidebar().count()) === 1, '再点矿物重新展开 Sidebar', 5000);
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'true',
      );
    });

    await check('点击未分类只筛选未分类元素；再次点击取消选中收起 Sidebar，再点恢复（均不打开设置）', async () => {
      await uncategorizedRail().click();
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '未分类',
        '切换到未分类',
        5000,
      );
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '未分类只展示未分类元素');
      assert.equal(await settingsPanel().count(), 0, '未分类视图不打开设置');
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true');

      await uncategorizedRail().click();
      await waitFor(async () => (await sidebar().count()) === 0, '再次点击未分类收起 Sidebar', 5000);
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'false', '再次点击未分类清除高亮');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0);
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      assert.equal(await settingsPanel().count(), 0, '取消选中不打开设置');

      await uncategorizedRail().click();
      await waitFor(async () => (await sidebar().count()) === 1, '再点未分类重新展开 Sidebar', 5000);
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await sidebarNames(), ['甲', '乙']);
      assert.equal(await settingsPanel().count(), 0);
    });
  });

  await section('归类 / 撤销重做：未分类条目随未分类元素出现与消失', async () => {
    await check('归类第一个未分类元素：仍停留在未分类，侧栏只剩乙', async () => {
      await selectSidebarElement('甲');
      await setInspectorCategory('甲', '矿物');
      await waitFor(async () => JSON.stringify(await sidebarNames()) === JSON.stringify(['乙']), '归类甲后未分类只剩乙', 5000);
      assert.equal(await settingsPanel().count(), 0, '未分类仍非空不得打开设置');
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true', '归类后仍停留在未分类');
      const subs = await railSubcategories();
      assert.equal(subs.find((entry) => entry.kind === 'none')?.count, 1);
      assert.equal(subs.find((entry) => entry.key === '矿物')?.count, 1);
    });

    await check('归类最后一个未分类元素：未分类条目消失、高亮清除、不打开设置；Sidebar 不按小类筛选展示全部', async () => {
      await selectSidebarElement('乙');
      await setInspectorCategory('乙', '金属');
      await waitFor(async () => (await uncategorizedRail().count()) === 0, '未分类条目消失', 5000);
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0, '归类最后一个未分类元素不打开设置');
      assert.equal(await uncategorizedRail().count(), 0);
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0, '未分类条目不存在时 Rail 无高亮');
      assert.equal(await sidebar().count(), 1, 'Sidebar 仍展开');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory"]').count(), 0, '不按小类筛选时不显示小类头部');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '未分类条目不存在时 Sidebar 展示全部元素');
      const subs = await railSubcategories();
      assert.deepEqual(subs.map((entry) => [entry.key, entry.kind, entry.count]), [['矿物', 'sub', 1], ['金属', 'sub', 1]]);
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
    });

    await check('撤销 / 重做归类：未分类条目随未分类元素恢复 / 消失，不打开设置', async () => {
      // 撤销乙的归类：未分类元素重新出现 → 未分类条目恢复。
      await blurAndShortcut('Control+z');
      await waitForFile((file) => fieldValue(file, '物品', '乙', '类型') === '', '撤销乙归类');
      await waitFor(async () => (await uncategorizedRail().count()) === 1, '撤销后未分类条目恢复', 6000);
      assert.equal(await settingsPanel().count(), 0, '撤销恢复未分类不打开设置');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'none')?.count, 1);
      // 条目消失时选中态已被解析为 null：若未自动高亮则点未分类条目选中，验证它只筛选未分类元素。
      if ((await uncategorizedRail().getAttribute('aria-pressed')) !== 'true') {
        await uncategorizedRail().click();
      }
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          JSON.stringify(await sidebarNames()) === JSON.stringify(['乙']),
        '未分类视图只列乙',
        5000,
      );
      assert.equal(await settingsPanel().count(), 0, '选中未分类不打开设置');

      // 重做乙的归类：未分类条目再次消失、高亮清除、不打开设置。
      await blurAndShortcut('Control+Shift+z');
      await waitForFile((file) => fieldValue(file, '物品', '乙', '类型') === '金属', '重做乙归类');
      await waitFor(async () => (await uncategorizedRail().count()) === 0, '重做后未分类条目消失', 6000);
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0, '重做使最后一个未分类归类不打开设置');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0, '未分类条目消失后高亮清除');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], 'Sidebar 不按小类筛选展示全部元素');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory"]').count(), 0);
    });
  });

  await section('无未分类条目时新增 / 删除最后一个未分类元素', async () => {
    await check('无未分类条目时新增元素：未分类条目恢复并保持未分类（不打开设置）', async () => {
      await addAndRenameElement('物品', '丙');
      await waitFor(async () => (await uncategorizedRail().count()) === 1, '新增未分类元素后未分类条目出现', 5000);
      const file = await waitForFile((value) => Boolean(value.types['物品']?.['丙']), '丙保存');
      assert.equal(fieldValue(file, '物品', '丙', '类型'), '', '新元素保持未分类');
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => [entry.key, entry.kind, entry.count]),
        [['矿物', 'sub', 1], ['金属', 'sub', 1], ['__none__', 'none', 1]],
      );
      assert.equal(await settingsPanel().count(), 0);
      // 无未分类条目时选中态为 null：若未自动高亮则点未分类条目选中，验证它只筛选未分类元素。
      if ((await uncategorizedRail().getAttribute('aria-pressed')) !== 'true') {
        await uncategorizedRail().click();
      }
      await waitFor(async () => JSON.stringify(await sidebarNames()) === JSON.stringify(['丙']), '未分类视图只列丙', 5000);
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true');
      assert.equal(await settingsPanel().count(), 0, '选中未分类不打开设置');
    });

    await check('删除最后一个未分类元素：未分类条目消失、高亮清除、不打开设置；Rail 不再渲染任何伪类', async () => {
      await page.locator('[data-testid="sidebar-item"][data-element-name="丙"] [data-testid="sidebar-delete"]').click();
      await waitForFile((file) => !file.types['物品']?.['丙'], '删除丙');
      await waitFor(async () => (await uncategorizedRail().count()) === 0, '删除后未分类条目消失', 5000);
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0, '删除最后一个未分类元素不打开设置');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0, '未分类条目消失后高亮清除');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], 'Sidebar 不按小类筛选展示全部元素');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind]),
        [['矿物', 'sub'], ['金属', 'sub']],
        'Rail 只剩真实小类，不再渲染任何伪类',
      );
      assert.equal(await page.locator('[data-testid="sidebar-subcategory"]').count(), 0);
    });
  });

  await section('隐藏引用目标定位到未分类', async () => {
    await check('表格行首定位隐藏的未分类元素：左栏切到物品并选中未分类条目，不打开设置', async () => {
      // 新增未分类元素丙（新元素默认隐藏，不在画布卡片中），再建一张物品表格作为定位入口。
      await addAndRenameElement('物品', '丙');
      await waitFor(async () => (await uncategorizedRail().count()) === 1, '丙使未分类条目出现', 5000);
      const itemRow = sidebarItem('物品', '丙');
      assert.ok(((await itemRow.getAttribute('class')) ?? '').includes('is-hidden'), '新元素默认未在画布显示');

      // 把甲显示为画布卡片，消除空态浮层，便于右键空白新建表格（丙保持隐藏，作为隐藏定位目标）。
      let visibleItem = sidebarItem('物品', '甲');
      if ((await visibleItem.count()) === 0) {
        // 未分类被选中时侧栏只列丙：先切到矿物小类露出甲行。
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
        await waitFor(async () => (await visibleItem.count()) === 1, '切到矿物小类露出甲行', 5000);
      }
      if ((await page.locator('[data-testid="element-card"][data-element-type="物品"][data-element-name="甲"]').count()) === 0) {
        await visibleItem.locator('[data-testid="sidebar-toggle-visible"]').click();
        await page.locator('[data-testid="element-card"][data-element-type="物品"][data-element-name="甲"]').waitFor({ timeout: 5000 });
        await page.waitForTimeout(200);
      }
      // 收起检查器与侧栏给画布留出空白，再右键新建物品表格。
      await page.locator('[data-testid="inspector-close"]').click().catch(() => undefined);
      await page.waitForTimeout(150);
      if (await page.locator('[data-testid="rail-back"]').count()) {
        await page.locator('[data-testid="rail-back"]').click();
        await page.waitForTimeout(150);
      }
      const table = await rightClickCreateTable('物品');
      // 重新打开物品大类（不打开设置、无未分类条目时的初始态已被上面验证；这里保持 Rail 展开）。
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await sidebar().waitFor({ timeout: 5000 });
      // 切到真实小类矿物，离开未分类视图。
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '矿物',
        '切到矿物小类',
        5000,
      );
      // 表格行首 Enter = 引用定位入口：隐藏目标走 locateElement 隐藏分支。
      const rowHead = table.locator('[data-testid="table-row-head"][data-row="丙"]');
      await rowHead.waitFor({ timeout: 5000 });
      await rowHead.focus();
      await page.keyboard.press('Enter');
      await waitFor(
        async () =>
          (await sidebar().getAttribute('data-current-type')) === '物品' &&
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '未分类' &&
          (await uncategorizedRail().getAttribute('aria-pressed')) === 'true' &&
          (await settingsPanel().count()) === 0,
        '隐藏目标定位到物品 / 未分类且不打开设置',
        5000,
      );
      assert.deepEqual(await sidebarNames(), ['丙'], '未分类视图只展示未分类元素丙');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 0, '定位后未分类仍不可重命名');
      assert.ok(((await sidebarItem('物品', '丙').getAttribute('class')) ?? '').includes('is-selected'), '目标丙被选中');
      assert.ok(((await sidebarItem('物品', '丙').getAttribute('class')) ?? '').includes('is-hidden'), '隐藏目标定位不改显隐');
      assert.equal(await settingsPanel().count(), 0);
    });
  });

  await section('未分类视图下新增保持未分类 · 分类字段默认值为真实选项（B1 回归）', async () => {
    await check('侧栏齿轮把「类型」默认值设为已有真实选项「矿物」并保存：未分类保持、已有元素不被回填、不打开设置', async () => {
      // 前置：丙未分类，未分类视图已选中。
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true');
      await page.locator('[data-testid="sidebar-settings"]').click();
      await settingsPanel().waitFor({ timeout: 5000 });
      // 先经同一设置面板增加一个带数值默认值 0 的普通整数字段「库存」，用于验证清空分类字段时其它字段默认值保持正常。
      await page.locator('[data-testid="settings-add-field"]').click();
      await page.locator('[data-testid="new-field-name"]').fill('库存');
      await page.locator('[data-testid="new-field-type"]').selectOption('integer');
      await page.locator('[data-testid="new-field-confirm"]').click();
      await fieldRow('库存').waitFor({ timeout: 5000 });
      await page.waitForTimeout(100);
      const row = fieldRow('类型');
      await row.waitFor({ timeout: 5000 });
      const expand = row.locator('[data-testid="field-expand"]');
      if ((await expand.getAttribute('aria-expanded')) !== 'true') {
        await expand.click();
        await page.waitForTimeout(120);
      }
      const defaultSelect = row.locator('[data-testid="config-enum-default"]');
      await defaultSelect.waitFor({ timeout: 5000 });
      assert.equal(await defaultSelect.inputValue(), '', '分类字段默认值初始为空');
      await defaultSelect.selectOption('矿物');
      await page.waitForTimeout(120);
      assert.equal(await defaultSelect.inputValue(), '矿物', '默认值已选为已有真实选项「矿物」');
      await page.locator('[data-testid="settings-save"]').click();
      await settingsPanel().waitFor({ state: 'detached', timeout: 8000 });
      // 保存后：未分类仍存在（丙未分类）→ 保持高亮与未分类筛选，不打开设置。
      await waitFor(
        async () =>
          (await settingsPanel().count()) === 0 &&
          (await sidebar().count()) === 1 &&
          (await uncategorizedRail().getAttribute('aria-pressed')) === 'true',
        '保存设置后回到未分类视图（不打开设置）',
        5000,
      );
      assert.deepEqual(await sidebarNames(), ['丙'], '保存后未分类视图仍只列丙');
      const file = await waitForFile(
        (value) => schemaField(value, '物品', '类型')?.default === '矿物',
        '分类字段默认值保存为矿物',
      );
      assert.equal(schemaField(file, '物品', '类型').default, '矿物');
      assert.equal(schemaField(file, '物品', '库存')?.default, 0, '新增的普通整数字段「库存」带默认值 0');
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属'], '默认值不改选项');
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '矿物', '已归类元素不受新默认值影响');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '金属', '已有元素的值不被回填');
      assert.equal(fieldValue(file, '物品', '丙', '类型'), '', '已有未分类元素不被回填默认值');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.count]),
        [['矿物', 'sub', 1], ['金属', 'sub', 1], ['__none__', 'none', 1]],
      );
    });

    await check('分类字段默认值为「矿物」时在未分类视图下新增：新元素仍保持未分类、其它字段默认值保留', async () => {
      await addAndRenameElement('物品', '丁');
      const file = await waitForFile((value) => Boolean(value.types['物品']?.['丁']), '丁保存');
      assert.equal(
        fieldValue(file, '物品', '丁', '类型'),
        '',
        '未分类视图下新增的元素必须保持未分类（不得继承「类型」默认值矿物）',
      );
      assert.equal(fieldValue(file, '物品', '丁', '库存'), 0, '其它字段默认值保持正常（普通整数「库存」保留默认值 0）');
      assert.deepEqual(
        Object.keys(file.types['物品']['丁']).sort(),
        ['库存', '类型'].sort(),
        '新元素只含普通字段默认值与清空后的分类字段',
      );
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '矿物');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '金属');
      assert.equal(fieldValue(file, '物品', '丙', '类型'), '', '已有未分类元素不受影响');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.count]),
        [['矿物', 'sub', 1], ['金属', 'sub', 1], ['__none__', 'none', 2]],
        '未分类计数 +1，真实小类计数不变',
      );
      assert.equal(await uncategorizedRail().getAttribute('aria-pressed'), 'true', '新增后仍选中未分类');
      assert.deepEqual(await sidebarNames(), ['丙', '丁'], '新元素出现在未分类列表');
      assert.equal(await settingsPanel().count(), 0, '未分类侧栏新增不打开设置');
    });

    await check('选中真实小类「矿物」后添加仍归入矿物；搜索无匹配提示保留', async () => {
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '矿物',
        '选中真实小类矿物',
        5000,
      );
      assert.deepEqual(await sidebarNames(), ['甲'], '矿物小类只列甲');
      await addAndRenameElement('物品', '戊');
      const file = await waitForFile((value) => Boolean(value.types['物品']?.['戊']), '戊保存');
      assert.equal(fieldValue(file, '物品', '戊', '类型'), '矿物', '真实小类下新增仍预设该小类');
      assert.deepEqual(await sidebarNames(), ['甲', '戊'], '矿物小类列出甲与新增的戊');
      await waitFor(
        async () => (await railSubcategories()).find((entry) => entry.key === '矿物')?.count === 2,
        '矿物小类计数 +1',
        5000,
      );
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'none')?.count, 2, '未分类计数不受矿物新增影响');

      // 切回未分类：搜索不存在的词 → 显示「没有找到匹配的元素」，清空搜索恢复列表。
      await uncategorizedRail().click();
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '未分类',
        '回到未分类',
        5000,
      );
      await page.locator('[data-testid="sidebar-search"]').fill('不存在的关键词');
      await waitFor(
        async () =>
          (await page.locator('.sidebar-empty strong').count()) === 1 &&
          (await page.locator('.sidebar-empty strong').innerText()).trim() === '没有找到匹配的元素',
        '未分类下搜索无匹配的空态',
        5000,
      );
      await page.locator('[data-testid="sidebar-search"]').fill('');
      await waitFor(
        async () => (await page.locator('.sidebar-empty strong').count()) === 0 && (await sidebarNames()).length === 2,
        '清空搜索恢复未分类列表',
        5000,
      );
    });
  });

  await section('示例 / 切换大类 / 从枚举返回：全部已分类不显示未分类条目、不打开设置', async () => {
    await check('载入示例工程：左栏强制收起保持收起、不自动打开设置、不改写 UI 不写回', async () => {
      await loadExampleProject();
      // 示例载入把左栏标记为收起（sidebarOpen=false、railOpen=false）：不得自动展开或弹出设置。
      await waitFor(
        async () =>
          (await settingsPanel().count()) === 0 &&
          (await sidebar().count()) === 0 &&
          (await page.locator('[data-testid="rail-back"]').count()) === 0 &&
          (await page.locator('[data-testid="rail-subcategory"]').count()) === 0 &&
          (await page.locator('[data-testid="rail-kind"][data-rail-kind="配方"]').count()) === 1,
        '载入示例后左栏保持收起（常驻收合 Rail、无 Sidebar / 设置）',
        5000,
      );
      const appClass = (await page.locator('.app').getAttribute('class')) ?? '';
      assert.ok(!appClass.includes('sidebar-open'), `载入示例后 app 不得出现 sidebar-open：${appClass}`);
      assert.equal(await settingsPanel().count(), 0, '左栏收起载入不得出现 settings-panel');
      const loadedRecord = await storageRecord();
      assert.ok(loadedRecord?.file, '示例载入应写出 v3 本地备份');
      assert.deepEqual(
        {
          sidebarOpen: loadedRecord.file.editor.ui.sidebarOpen,
          railOpen: loadedRecord.file.editor.ui.railOpen,
          activeType: loadedRecord.file.editor.ui.activeType,
        },
        { sidebarOpen: false, railOpen: false, activeType: '配方' },
        '载入后的存档保持收起的 UI 标记，activeType 仍是配方',
      );
      await page.waitForTimeout(750);
      const waitedRecord = await storageRecord();
      assert.equal(waitedRecord.savedAt, loadedRecord.savedAt, '等待超过防抖周期后不得触发再次保存');
      assert.deepEqual(waitedRecord.file.editor.ui, loadedRecord.file.editor.ui, '收起 UI 标记不得被改写');
      assert.equal(await settingsPanel().count(), 0, '等待后仍无 settings-panel');
      assert.equal(await sidebar().count(), 0, '等待后仍无 Sidebar');
    });

    await check('用户主动点配方大类：只展开 Sidebar（不打开设置）；全部已分类不渲染未分类条目、Rail 无高亮', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="配方"]').click();
      await sidebar().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '用户主动点配方大类不自动打开设置');
      assert.equal(await uncategorizedRail().count(), 0, '示例配方全部已分类，不渲染未分类条目');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="config"]').count(), 0);
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => [entry.key, entry.kind, entry.count]),
        [
          ['采集', 'sub', 3],
          ['冶炼', 'sub', 2],
          ['加工', 'sub', 3],
          ['装配', 'sub', 1],
        ],
        '真实小类顺序 + 数量，无任何伪类',
      );
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0, '未分类条目不存在时 Rail 无高亮');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, '用户主动打开后 Rail 展开');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory"]').count(), 0, '不按小类筛选时不显示小类头部');
      assert.equal((await sidebarNames()).length, 9, 'Sidebar 不按小类筛选，展示配方全部 9 个元素');
      assert.ok(
        ((await page.locator('.app').getAttribute('class')) ?? '').includes('sidebar-open'),
        '用户主动打开左栏后 app 带 sidebar-open',
      );
    });

    await check('真实小类筛选正常；切到建筑大类与从枚举返回物品均不打开设置、无未分类条目', async () => {
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="采集"]').click();
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '采集',
        '选择真实小类采集',
        5000,
      );
      assert.deepEqual(await sidebarNames(), ['铁矿开采', '铜矿开采', '煤炭开采'], '真实小类只列匹配元素');
      assert.equal(await settingsPanel().count(), 0);

      await page.locator('[data-testid="rail-back"]').click();
      await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起 Rail', 5000);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="建筑"]').click();
      await sidebar().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '切换到建筑大类不自动打开设置');
      assert.equal(await uncategorizedRail().count(), 0, '示例建筑全部已分类，不渲染未分类条目');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.count]),
        [['采集设施', 'sub', 1], ['生产设施', 'sub', 6]],
      );
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0);
      assert.equal((await sidebarNames()).length, 7, 'Sidebar 不按小类筛选，展示建筑全部 7 个元素');

      await page.locator('[data-testid="rail-back"]').click();
      await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起建筑 Rail', 5000);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
      await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="rail-type"][data-enum-type="科技"]').click();
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          (await page.locator('.library-rail-categories').getAttribute('data-rail-mode')) === 'enum',
        '枚举模式显示科技 Sidebar',
        5000,
      );
      assert.equal(await settingsPanel().count(), 0, '枚举类型不触发资源设置自动打开');
      await page.locator('[data-testid="rail-back"]').click();
      await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起枚举 Rail', 5000);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await sidebar().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '从枚举列表切回物品大类不自动打开设置');
      assert.equal(await uncategorizedRail().count(), 0, '示例物品全部已分类，不渲染未分类条目');
      assert.equal(await page.locator('.library-rail-categories[data-rail-mode="resource"]').count(), 1);
      assert.equal(await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(), 0);
      assert.equal((await railSubcategories()).find((entry) => entry.key === '矿物')?.count, 3);
    });
  });

  await section('左栏收起的工程重新打开 · 不自动打开设置、不改写、不写回（S2 回归）', async () => {
    await check('左栏收起、activeType=配方的示例重新载入（localStorage 恢复）：保持收合、无设置、无新增自动保存', async () => {
      // 载入示例：其 layout.ui 强制 sidebarOpen=false、railOpen=false，activeType=配方。
      await loadExampleProject();
      await waitFor(
        async () =>
          (await settingsPanel().count()) === 0 &&
          (await sidebar().count()) === 0 &&
          (await page.locator('[data-testid="rail-back"]').count()) === 0,
        '重新载入前处于左栏收起的示例工程',
        5000,
      );
      const before = await storageRecord();
      assert.ok(before?.file, '重新载入前应有本地存档');
      assert.deepEqual(before.file.editor.ui, { sidebarOpen: false, railOpen: false, activeType: '配方' });

      // 重载前挂钩 localStorage 写入，记录应用启动后的每一次 v3 存档写入。
      await page.addInitScript(() => {
        window.__gcUiWriteLog = [];
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === 'recipe-loom:project:v3') {
            window.__gcUiWriteLog.push({ at: Date.now(), value: String(value) });
          }
          return original.apply(this, [key, value]);
        };
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.topbar', { timeout: 30000 });
      await waitFor(
        async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例',
        '重载后从本地存档恢复示例工程',
        8000,
      );
      await page.waitForTimeout(500);
      // 重开后界面保持收起：不出现 settings-panel / Sidebar / 展开的 Rail，app 不带 sidebar-open。
      assert.equal(await settingsPanel().count(), 0, '重开收起的工程不得出现 settings-panel');
      assert.equal(await sidebar().count(), 0, '重开收起的工程不得渲染 Sidebar');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 0, '重开后 Rail 保持收合常驻入口');
      assert.equal(await page.locator('[data-testid="rail-subcategory"]').count(), 0, '重开后不出现展开的 Rail 分类');
      const appClass = (await page.locator('.app').getAttribute('class')) ?? '';
      assert.ok(!appClass.includes('sidebar-open'), `重开后 app 不得带 sidebar-open（实际：${appClass}）`);
      const restored = await storageRecord();
      assert.deepEqual(
        {
          sidebarOpen: restored.file.editor.ui.sidebarOpen,
          railOpen: restored.file.editor.ui.railOpen,
          activeType: restored.file.editor.ui.activeType,
        },
        { sidebarOpen: false, railOpen: false, activeType: '配方' },
        '重开后本地存档的 UI 标记保持收起',
      );
      assert.ok((await page.locator('.save-state').getAttribute('class')).includes('save-saved'), '重开后保存状态应为已保存（非 saving / error）');

      // 启动阶段 main.tsx 的 markClean 只做一次本地备份；清空计数后等待超过 autosave 防抖（420ms），运行期不得再有任何 v3 写入。
      await page.evaluate(() => {
        window.__gcUiWriteLog = [];
      });
      const savedAtAfterRestore = restored.savedAt;
      await page.waitForTimeout(900);
      const writes = await page.evaluate(() => window.__gcUiWriteLog ?? []);
      assert.deepEqual(writes.map((entry) => entry.value), [], '重开后等待超过防抖不应有新的自动保存');
      const afterWait = await storageRecord();
      assert.equal(afterWait.savedAt, savedAtAfterRestore, '重开后等待 900ms 存档 savedAt 保持不变');
      assert.deepEqual(afterWait.file.editor.ui, restored.file.editor.ui, '等待后 UI 标记仍保持收起');
      assert.equal(await settingsPanel().count(), 0, '等待后仍无 settings-panel');
      assert.equal(await sidebar().count(), 0, '等待后仍无 Sidebar');
      assert.ok(
        (await page.locator('.save-state').getAttribute('class')).includes('save-saved'),
        '等待后保存状态仍为已保存（无 saving / error）',
      );
    });

    await check('重开后用户主动点「配方」大类：左栏展开、不打开设置，并正常写回展开状态', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="配方"]').click();
      await sidebar().waitFor({ timeout: 5000 });
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '用户主动点大类不打开设置');
      assert.equal(await uncategorizedRail().count(), 0, '示例配方全部已分类，不渲染未分类条目');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, '用户主动打开大类后 Rail 展开');
      assert.ok(((await page.locator('.app').getAttribute('class')) ?? '').includes('sidebar-open'), '用户主动打开大类后 app 带 sidebar-open');
      const file = await waitForFile(
        (value) => value.editor.ui.sidebarOpen === true && value.editor.ui.railOpen === true && value.editor.ui.activeType === '配方',
        '用户主动打开大类后正常写回展开的 UI 标记',
      );
      assert.equal(file.editor.ui.sidebarOpen, true);
      assert.equal(file.editor.ui.railOpen, true);
    });
  });

  await app.close();
  app = null;
  assert.equal(pageErrors.length, 0, `渲染进程不应有未捕获错误：${pageErrors.join(' | ')}`);
  console.log('\n════════════════════════════════════════════════════════════');
  console.log(`未分类入口与小类交互 · 隔离 UI 回归：${results.filter((result) => result.ok).length} 通过 / ${results.filter((result) => !result.ok).length} 失败 / 共 ${results.length}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error('测试脚本异常终止：', error);
  results.push({ name: '[致命错误] 测试脚本异常终止', ok: false, detail: error?.stack || String(error) });
  if (page) await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
  console.log(`未分类入口与小类交互 · UI 回归：${results.filter((result) => result.ok).length} 通过 / ${results.filter((result) => !result.ok).length} 失败 / 共 ${results.length}`);
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => undefined);
  fs.rmSync(tempRoot, { recursive: true, force: true });
});
