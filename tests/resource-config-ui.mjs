#!/usr/bin/env node
/**
 * 资源库「配置」入口与空配置自动设置 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/resource-config-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-config-ui/user-data，不触碰真实实例数据。
 *
 * 覆盖：
 *  - 空类型唯一末尾配置项（key __none__），默认打开该枚举的字段设置；Rail 展开并高亮配置；
 *  - 手动关闭不弹回；设置打开时再点配置收起侧栏（Rail 仍展开并高亮配置）；设置关闭后再点配置重开；重新进入大类再次自动打开；
 *  - 非空配置同样覆盖「设置打开 → 点配置收起（sidebar 移出 DOM、__none__ 仍 aria-pressed）→ 再点配置露出列表且不取消选中、不弹回设置」；
 *  - 配置下新增保持未分类并出现在配置（含分类字段默认值已设为真实选项时）；真实小类仍只展示匹配元素；
 *  - 停留在配置把最后一个未分类归类 → 自动设置；非最后一个不打开；
 *  - 关闭后撤销使配置由空→非空 → 显示侧栏列表；重做回到非空→空 → 再次自动设置；
 *  - 空配置关闭后再新增回到配置列表；删除最后一个未分类 → 自动设置；
 *  - 空配置自动设置的保存 / 从 Sidebar 手动打开后的取消，均关闭并保持空 Sidebar、不弹回；
 *  - 载入示例工程（activeType=配方，全部已分类、左栏强制收起）保持收起：不自动设置、不改写 UI、不触发写回；
 *    用户主动点大类时才自动设置；保存为收起态后重开（localStorage 恢复）同样保持收起，超过防抖无新增保存；
 *  - 配置空态不显示「还没有元素」，但搜索无匹配等原空态提示保留。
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
const configRail = () => page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]');
const fieldRow = (name) => page.locator(`[data-testid="settings-field-row"][data-field-name="${name}"]`);
const inspectorField = (name) => page.locator(`[data-testid="inspector-field"][data-field-name="${name}"]`);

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

async function assertAutoSettings(typeName, description = '') {
  await waitFor(
    async () =>
      (await settingsPanel().count()) === 1 &&
      (await settingsPanel().getAttribute('data-settings-tab')) === 'fields' &&
      (await page.locator('[data-testid="settings-name"]').inputValue()) === typeName &&
      (await page.locator('[data-testid="settings-tab-fields"]').getAttribute('aria-selected')) === 'true',
    `${description || '配置为空自动显示字段设置'}：字段页签、编辑「${typeName}」`,
    8000,
  );
  assert.equal(await sidebar().count(), 0, '自动设置占据左栏时不渲染 Sidebar');
}

async function assertConfigEmptySidebar(typeName) {
  await waitFor(
    async () =>
      (await settingsPanel().count()) === 0 &&
      (await sidebar().count()) === 1 &&
      (await sidebar().getAttribute('data-current-type')) === typeName,
    `显示「${typeName}」空配置 Sidebar（无自动设置弹回）`,
    5000,
  );
  assert.deepEqual(await sidebarNames(), [], '空配置不列出任何元素');
  assert.equal(await configRail().getAttribute('aria-pressed'), 'true', '空 Sidebar 仍高亮配置');
  assert.equal((await configRail().locator('.library-rail-count').innerText()).trim(), '0', '配置计数为 0');
  const header = await sidebarHeaderText();
  assert.ok(header.includes('配置'), `Sidebar 头部直接显示「配置」：${header}`);
  assert.ok(header.includes('0 个'), `空配置显示 0 个：${header}`);
  // 配置为空可能只是该类型元素均已归类：不得显示会误导的「还没有元素」（空态只保留图标，数量由头部说明）。
  assert.equal(await page.locator('.sidebar-empty').count(), 1, '空配置仍渲染空态容器');
  assert.ok(
    !(await page.locator('.sidebar-empty').innerText()).includes('还没有元素'),
    '配置空态不显示「还没有元素」',
  );
}

async function closeSettings() {
  await page.locator('[data-testid="settings-close"]').click();
  await settingsPanel().waitFor({ state: 'detached', timeout: 5000 });
}

async function addAndRenameElement(typeName, name) {
  const before = await page.locator('[data-testid="sidebar-item"]').count();
  await page.locator('[data-testid="sidebar-add"]').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await waitFor(async () => (await page.locator('[data-testid="sidebar-item"]').count()) === before + 1, '侧栏新增元素', 5000);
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

  await section('空配置默认进入设置 · 关闭/重开/重新进入', async () => {
    await check('空白工程打开物品：配置是唯一末尾项且计数 0；自动进入物品字段设置，Rail 展开并高亮配置', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await assertAutoSettings('物品', '打开空物品');
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => [entry.key, entry.kind, entry.label, entry.count]),
        [['__none__', 'config', '配置', 0]],
        '无真实小类时空类型只有末尾「配置」入口',
      );
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="all"]').count(), 0, '不再有「全部」伪小类');
      assert.equal(subs[0].pressed, 'true', '自动设置时配置高亮');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      assert.ok((await settingsPanel().getAttribute('aria-label')).includes('物品'), '设置面板标题是当前大类物品');
      assert.equal(await page.locator('[data-testid="settings-tab-fields"]').getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('[data-testid="rail-new-subcategory"]').count(), 1, 'Rail 新增入口仍可用');
    });

    await check('手动关闭自动设置：保持配置选中与空 Sidebar，不弹回；设置打开时再点配置收起侧栏并保持配置高亮', async () => {
      await closeSettings();
      await assertConfigEmptySidebar('物品');
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '关闭同一空配置上下文后不得被 effect 弹回');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 0, '配置不可重命名');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 0, '配置不可删除');

      // 设置已关闭且配置仍空：再次点配置 → 重新打开。
      await configRail().click();
      await assertAutoSettings('物品', '设置关闭后再次点配置');
      // 设置打开时再次点 Rail 配置：收起左栏侧栏（不回到列表、不取消选中），
      // Rail 仍展开并高亮配置，空配置的设置不立即弹回。
      await configRail().click();
      await settingsPanel().waitFor({ state: 'detached', timeout: 5000 });
      await waitFor(async () => (await sidebar().count()) === 0, '设置打开时点配置收起侧栏', 5000);
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '设置打开时点配置只收起，不立即弹回设置');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true', 'Rail 仍高亮配置');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      // 收起后再点配置 = 重新进入：空配置直接重新打开设置（不会被当成再次点击取消选中）。
      await configRail().click();
      await assertAutoSettings('物品', '收起侧栏后再点配置');
    });

    await check('收起 Rail 后重新进入同一物品大类：再次默认进入空的配置字段设置', async () => {
      await page.locator('[data-testid="rail-back"]').click();
      await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, 'Rail 收起', 5000);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await assertAutoSettings('物品', '重新进入同一物品大类');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      await closeSettings();
      await assertConfigEmptySidebar('物品');
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0);
    });
  });

  await section('配置下新增与保存设置 · 非空配置不打开设置', async () => {
    await check('配置下新增两个元素：保持未分类、出现在配置列表并计入配置数（不消失到真实小类）', async () => {
      await addAndRenameElement('物品', '甲');
      assert.deepEqual(await sidebarNames(), ['甲']);
      let file = await storedFile();
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '', '配置下新增的元素保持未分类');
      assert.equal((await railSubcategories())[0].count, 1, '配置计数随未分类新增增长');
      assert.ok((await configRail().getAttribute('aria-pressed')) === 'true', '新增后仍选中配置');
      await addAndRenameElement('物品', '乙');
      assert.deepEqual(await sidebarNames(), ['甲', '乙']);
      file = await storedFile();
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.count]),
        [['__none__', 'config', 2]],
      );
      await page.waitForTimeout(300);
      assert.equal(await settingsPanel().count(), 0, '配置非空不自动打开设置');
    });

    await check('Sidebar 设置里给真实小类添加选项后保存：配置仍非空 → 关闭设置、显示两条未分类且不弹回', async () => {
      await addCategoryOptions(['矿物', '金属']);
      await waitFor(async () => (await sidebar().count()) === 1, '保存后显示 Sidebar', 5000);
      assert.equal(await sidebar().getAttribute('data-current-type'), '物品');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '保存未改动未分类归属，配置仍列出两条');
      const file = await waitForFile(
        (value) => schemaField(value, '物品', '类型')?.options.includes('金属') ?? false,
        '分类选项保存',
      );
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属']);
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.label, entry.count]),
        [
          ['矿物', 'sub', '矿物', 0],
          ['金属', 'sub', '金属', 0],
          ['__none__', 'config', '配置', 2],
        ],
        '配置固定在真实小类之后',
      );
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      await page.waitForTimeout(350);
      assert.equal(await settingsPanel().count(), 0, '配置非空时保存设置关闭后不自动打开');
    });

    await check('真实小类只展示匹配元素；配置非空时点配置只展示未分类，不打开设置（原行为）', async () => {
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '矿物',
        '真实小类矿物被选中',
        5000,
      );
      assert.deepEqual(await sidebarNames(), [], '空的真实小类不展示任何元素');
      assert.equal(await settingsPanel().count(), 0, '点真实小类不打开设置');
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'true',
      );
      assert.equal(await configRail().getAttribute('aria-pressed'), 'false');

      await configRail().click();
      await waitFor(async () => (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '配置', '重新选中配置', 5000);
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '配置只展示未分类元素');
      assert.equal(await settingsPanel().count(), 0, '非空配置不自动打开设置');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
    });

    await check('配置非空时设置打开 → 点配置收起（Rail 仍高亮）→ 再点配置露出列表且不取消选中', async () => {
      // 前置：配置非空（甲/乙）、配置选中、Sidebar 已展开、设置关闭。
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '前置：非空配置列表');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true', '前置：配置选中');
      assert.equal(await sidebar().count(), 1, '前置：Sidebar 已展开');

      // 打开设置面板（齿轮）：非空配置下设置同样可打开，Rail 仍高亮配置。
      await page.locator('[data-testid="sidebar-settings"]').click();
      await settingsPanel().waitFor({ timeout: 5000 });
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true', '设置打开时配置仍高亮');

      // 设置打开时点配置：只收起 Sidebar + 关闭设置，不取消选中、不弹回设置。
      await configRail().click();
      await settingsPanel().waitFor({ state: 'detached', timeout: 5000 });
      await waitFor(async () => (await sidebar().count()) === 0, '设置打开时点配置收起侧栏', 5000);
      await page.waitForTimeout(300);
      assert.equal(await page.locator('[data-testid="sidebar"]').count(), 0, '收起后 sidebar 不在 DOM');
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').getAttribute('aria-pressed'),
        'true',
        '收起后 __none__ 仍 aria-pressed=true（不取消选中）',
      );
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      assert.equal(await settingsPanel().count(), 0, '收起只收起，不弹回设置');

      // 再点配置：非空配置应「露出列表」，而不是打开设置、也不取消选中。
      await configRail().click();
      await waitFor(async () => (await sidebar().count()) === 1, '再点配置露出 Sidebar', 5000);
      await page.waitForTimeout(300);
      assert.equal(await page.locator('[data-testid="sidebar"]').count(), 1, '再点后 sidebar 出现');
      assert.deepEqual(await sidebarNames(), ['甲', '乙'], '露出非空配置列表（未分类仍两条）');
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').getAttribute('aria-pressed'),
        'true',
        '再点后 __none__ 仍保持高亮（未被当成取消选中）',
      );
      assert.equal(await settingsPanel().count(), 0, '非空配置再点不出现 settings-panel');
      assert.equal(
        (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim(),
        '配置',
        'Sidebar 头部仍是「配置」',
      );
    });
  });

  await section('停留在配置：归类 / 删除导致非空→空自动设置', async () => {
    await check('归类第一个未分类元素：配置仍非空 → 不打开设置，侧栏只留最后一个未分类', async () => {
      await selectSidebarElement('甲');
      await setInspectorCategory('甲', '矿物');
      await waitFor(async () => JSON.stringify(await sidebarNames()) === JSON.stringify(['乙']), '归类甲后配置只剩乙', 5000);
      assert.equal(await settingsPanel().count(), 0, '配置仍非空不得打开设置');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true', '归类后仍停留在配置');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 1);
      assert.equal((await railSubcategories()).find((entry) => entry.key === '矿物')?.count, 1);
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0);
    });

    await check('归类最后一个未分类元素：配置由非空变空 → 自动打开物品字段设置，Rail 展开高亮配置', async () => {
      await selectSidebarElement('乙');
      await setInspectorCategory('乙', '金属');
      await assertAutoSettings('物品', '最后一个未分类被归类');
      assert.equal(await sidebar().count(), 0);
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 0);
      assert.equal((await railSubcategories()).find((entry) => entry.key === '金属')?.count, 1);
    });

    await check('关闭后撤销：空→非空回到配置列表；重做：非空→空再次自动打开设置', async () => {
      await closeSettings();
      await assertConfigEmptySidebar('物品');
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0, '关闭设置后保留空配置，不立即弹回');

      // 撤销乙的归类：配置由空变非空 → 恢复 Sidebar 的配置列表。
      await blurAndShortcut('Control+z');
      await waitForFile((file) => fieldValue(file, '物品', '乙', '类型') === '', '撤销乙归类');
      await waitFor(
        async () => (await sidebar().count()) === 1 && (await sidebarNames()).includes('乙'),
        '撤销后配置非空，Sidebar 列出乙',
        6000,
      );
      assert.equal(await settingsPanel().count(), 0, '空→非空不打开设置');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 1);

      // 再撤销甲的归类：配置仍非空（两个未分类）。
      await blurAndShortcut('Control+z');
      await waitForFile((file) => fieldValue(file, '物品', '甲', '类型') === '', '撤销甲归类');
      await waitFor(async () => JSON.stringify(await sidebarNames()) === JSON.stringify(['甲', '乙']), '配置列出甲乙', 6000);
      assert.equal(await settingsPanel().count(), 0);

      // 重做甲的归类：配置仍非空（乙仍在）。
      await blurAndShortcut('Control+Shift+z');
      await waitForFile((file) => fieldValue(file, '物品', '甲', '类型') === '矿物', '重做甲归类');
      await waitFor(async () => JSON.stringify(await sidebarNames()) === JSON.stringify(['乙']), '重做甲后配置只剩乙', 6000);
      assert.equal(await settingsPanel().count(), 0, '重做后配置仍非空不打开设置');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 1);

      // 重做乙的归类：配置非空→空 → 再次自动打开设置。
      await blurAndShortcut('Control+Shift+z');
      await waitForFile((file) => fieldValue(file, '物品', '乙', '类型') === '金属', '重做乙归类');
      await assertAutoSettings('物品', '重做使最后一个未分类归类');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 0);
    });

    await check('空配置关闭后新增 → 仍回到配置列表（未分类）；删除最后一个未分类 → 自动设置', async () => {
      await closeSettings();
      await assertConfigEmptySidebar('物品');
      await page.waitForTimeout(250);
      assert.equal(await settingsPanel().count(), 0);

      await addAndRenameElement('物品', '丙');
      await waitFor(async () => JSON.stringify(await sidebarNames()) === JSON.stringify(['丙']), '空配置下新增丙后仍停留配置并显示它', 5000);
      let file = await waitForFile((value) => Boolean(value.types['物品']?.['丙']), '丙保存');
      assert.equal(fieldValue(file, '物品', '丙', '类型'), '', '配置下新增保持未分类（不被自动归到任何小类）');
      assert.equal(await settingsPanel().count(), 0, '空→非空不打开设置');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 1);
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      await page.waitForTimeout(250);

      await page.locator('[data-testid="sidebar-item"][data-element-name="丙"] [data-testid="sidebar-delete"]').click();
      await waitForFile((value) => !value.types['物品']?.['丙'], '删除丙');
      await assertAutoSettings('物品', '删除最后一个未分类元素');
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 0);
      assert.deepEqual(
        await page.locator('[data-testid="rail-subcategory"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-subcategory-kind'))),
        ['sub', 'sub', 'config'],
        'Rail 仅真实小类在前 + 末尾配置，无旧全部',
      );
    });
  });

  await section('保存 / 取消与手动入口 · 不误弹回', async () => {
    await check('空配置自动设置的保存（空→空）：关闭设置、保留选中配置与空 Sidebar，不再次弹开', async () => {
      await page.locator('[data-testid="settings-save"]').click();
      await settingsPanel().waitFor({ state: 'detached', timeout: 8000 });
      await assertConfigEmptySidebar('物品');
      await page.waitForTimeout(400);
      assert.equal(await settingsPanel().count(), 0, '保存未让配置变成非空，不自动重新打开设置');
    });

    await check('从 Sidebar 手动打开空配置设置后取消：正常退出到空配置，不弹回', async () => {
      await page.locator('[data-testid="sidebar-settings"]').click();
      await settingsPanel().waitFor({ timeout: 5000 });
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true', '手动设置打开时仍高亮配置');
      await page.locator('[data-testid="settings-cancel"]').click();
      await settingsPanel().waitFor({ state: 'detached', timeout: 5000 });
      await assertConfigEmptySidebar('物品');
      await page.waitForTimeout(350);
      assert.equal(await settingsPanel().count(), 0, '手动从 Sidebar 打开的空配置设置取消后不自动弹回');
    });
  });

  await section('配置下新增保持未分类 · 分类字段默认值为真实选项（B1 回归）', async () => {
    await check('侧栏齿轮把「类型」默认值设为已有真实选项「矿物」并保存：配置仍空、已有元素不被回填', async () => {
      await assertConfigEmptySidebar('物品');
      await page.locator('[data-testid="sidebar-settings"]').click();
      await settingsPanel().waitFor({ timeout: 5000 });
      // 夹具的空白物品只有分类字段（原始没有任何「特性」字段，其值本来就是 undefined，不能拿它当其它字段）。
      // 先经同一设置面板增加一个带数值默认值 0 的普通整数字段「库存」，用来真实验证清空分类字段时其它字段默认值保持正常。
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
      // 配置空→空：保存后仍露出空配置 Sidebar（头部「配置 0 个」），不弹回设置。
      await assertConfigEmptySidebar('物品');
      const file = await waitForFile(
        (value) => schemaField(value, '物品', '类型')?.default === '矿物',
        '分类字段默认值保存为矿物',
      );
      assert.equal(schemaField(file, '物品', '类型').default, '矿物');
      const stockDefault = schemaField(file, '物品', '库存')?.default;
      assert.equal(stockDefault, 0, '新增的普通整数字段「库存」带默认值 0');
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属'], '默认值不改选项');
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '矿物', '已归类元素不受新默认值影响');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '金属', '已有元素的值不被回填');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.count]),
        [['矿物', 'sub', 1], ['金属', 'sub', 1], ['__none__', 'config', 0]],
      );
    });

    await check('分类字段默认值为「矿物」时在配置下点 Sidebar 添加：新元素仍进配置（count+1）、类型为空、矿物不增', async () => {
      const before = await railSubcategories();
      assert.equal(before.find((entry) => entry.kind === 'config')?.count, 0, '新增前配置为空');
      await page.locator('[data-testid="sidebar-add"]').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const names = await waitFor(async () => {
        const list = await sidebarNames();
        return list.length === 1 ? list : null;
      }, '配置侧栏列出刚添加的元素', 5000);
      const added = names[0];
      assert.ok(added && added !== '甲' && added !== '乙', `新元素应有独立名称，实际：${added}`);
      const file = await waitForFile((value) => Boolean(value.types['物品']?.[added]), `新元素 ${added} 保存`);
      assert.equal(
        fieldValue(file, '物品', added, '类型'),
        '',
        '配置下新增的元素必须保持未分类（不得继承「类型」默认值矿物）',
      );
      const stockDefault = schemaField(file, '物品', '库存')?.default;
      assert.equal(stockDefault, 0, '普通整数字段「库存」默认值仍为 0');
      assert.equal(fieldValue(file, '物品', added, '库存'), stockDefault, '其它字段默认值保持正常（普通整数「库存」保留默认值 0）');
      assert.deepEqual(
        Object.keys(file.types['物品'][added]).sort(),
        ['库存', '类型'].sort(),
        '新元素只含普通字段默认值与清空后的分类字段',
      );
      assert.equal(fieldValue(file, '物品', '甲', '类型'), '矿物');
      assert.equal(fieldValue(file, '物品', '乙', '类型'), '金属');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => [entry.key, entry.kind, entry.count]),
        [['矿物', 'sub', 1], ['金属', 'sub', 1], ['__none__', 'config', 1]],
        '配置计数 +1，矿物/金属真实小类计数不变',
      );
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true', '新增后仍选中配置');
      assert.deepEqual(await sidebarNames(), [added], '新元素出现在配置列表');
      assert.equal(await settingsPanel().count(), 0, '配置侧栏新增不打开设置');
    });

    await check('选中真实小类「矿物」后添加仍归入矿物（清空逻辑不外溢）；搜索无匹配的原空态提示保留', async () => {
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').click();
      await waitFor(
        async () =>
          (await sidebar().count()) === 1 &&
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '矿物',
        '选中真实小类矿物',
        5000,
      );
      assert.deepEqual(await sidebarNames(), ['甲'], '矿物小类只列甲');
      await page.locator('[data-testid="sidebar-add"]').click();
      await waitFor(async () => (await page.locator('[data-testid="sidebar-item"]').count()) === 2, '矿物小类下新增元素', 5000);
      const names = await sidebarNames();
      const added = names.find((name) => name !== '甲');
      assert.ok(added, '矿物小类应出现新增元素');
      const file = await waitForFile((value) => Boolean(value.types['物品']?.[added]), '矿物新增元素保存');
      assert.equal(fieldValue(file, '物品', added, '类型'), '矿物', '真实小类下新增仍预设该小类（不因配置修复而丢失）');
      await waitFor(
        async () => (await railSubcategories()).find((entry) => entry.key === '矿物')?.count === 2,
        '矿物小类计数 +1',
        5000,
      );
      assert.equal((await railSubcategories()).find((entry) => entry.kind === 'config')?.count, 1, '配置计数不受矿物新增影响');
      // 切回配置（仍非空，1 个未分类）：搜索不存在的词 → 仍显示「没有找到匹配的元素」，清空搜索恢复列表。
      await configRail().click();
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '配置',
        '回到配置小类',
        5000,
      );
      await page.locator('[data-testid="sidebar-search"]').fill('不存在的关键词');
      await waitFor(
        async () =>
          (await page.locator('.sidebar-empty strong').count()) === 1 &&
          (await page.locator('.sidebar-empty strong').innerText()).trim() === '没有找到匹配的元素',
        '配置下搜索无匹配的空态',
        5000,
      );
      await page.locator('[data-testid="sidebar-search"]').fill('');
      await waitFor(
        async () => (await page.locator('.sidebar-empty strong').count()) === 0 && (await sidebarNames()).length === 1,
        '清空搜索恢复配置列表',
        5000,
      );
    });
  });

  await section('加载示例 / 切换大类 / 从枚举返回 · 默认配置与设置', async () => {
    await check('载入示例工程：左栏强制收起保持收起，不自动打开设置、不改写 UI 不写回；用户主动点配方大类才自动设置并高亮配置', async () => {
      await loadExampleProject();
      // 示例载入把左栏标记为收起（sidebarOpen=false、railOpen=false）：不得为空的配方配置自动展开或弹出设置。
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
      // 载入时 markClean 写了一份本地备份（收起标记）：等待超过 autosave 防抖（420ms）后不得再写回 / 改写。
      const loadedRecord = await storageRecord();
      assert.ok(loadedRecord?.file, '示例载入应写出 v3 本地备份');
      assert.deepEqual(
        {
          sidebarOpen: loadedRecord.file.editor.ui.sidebarOpen,
          railOpen: loadedRecord.file.editor.ui.railOpen,
          activeType: loadedRecord.file.editor.ui.activeType,
        },
        { sidebarOpen: false, railOpen: false, activeType: '配方' },
        '载入后的存档保持收起的 UI 标记，activeType 仍是配置为空的配方',
      );
      await page.waitForTimeout(750);
      const waitedRecord = await storageRecord();
      assert.equal(waitedRecord.savedAt, loadedRecord.savedAt, '等待超过防抖周期后不得因自动设置触发再次保存');
      assert.deepEqual(waitedRecord.file.editor.ui, loadedRecord.file.editor.ui, '收起 UI 标记不得被改写');
      assert.equal(await settingsPanel().count(), 0, '等待后仍无 settings-panel');
      assert.equal(await sidebar().count(), 0, '等待后仍无 Sidebar');
      assert.ok(
        !((await page.locator('.app').getAttribute('class')) ?? '').includes('sidebar-open'),
        '等待后 app 仍无 sidebar-open',
      );

      // 用户主动点击配方大类：先明确展开左栏，再因配置为空自动进入字段设置；Rail 展开并高亮配置。
      await page.locator('[data-testid="rail-kind"][data-rail-kind="配方"]').click();
      await assertAutoSettings('配方', '用户主动点配方大类');
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => [entry.key, entry.kind, entry.count]),
        [
          ['采集', 'sub', 3],
          ['冶炼', 'sub', 2],
          ['加工', 'sub', 3],
          ['装配', 'sub', 1],
          ['__none__', 'config', 0],
        ],
        '配方小类真实选项顺序 + 末尾空配置（无全部）',
      );
      assert.equal(subs.at(-1).label, '配置');
      assert.equal(subs.at(-1).pressed, 'true');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, '用户主动打开后 Rail 展开');
      assert.equal(await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="all"]').count(), 0);
      assert.ok(
        ((await page.locator('.app').getAttribute('class')) ?? '').includes('sidebar-open'),
        '用户主动打开左栏后 app 带 sidebar-open',
      );
    });

    await check('关闭后切换到真实小类显示列表；收起 Rail 点建筑大类（全已分类空配置）再次自动设置', async () => {
      await closeSettings();
      await assertConfigEmptySidebar('配方');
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
      await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, 'Rail 收起', 5000);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="建筑"]').click();
      await assertAutoSettings('建筑', '切换到全已分类的建筑大类');
      const building = await railSubcategories();
      assert.deepEqual(
        building.map((entry) => [entry.key, entry.kind, entry.count]),
        [['采集设施', 'sub', 1], ['生产设施', 'sub', 6], ['__none__', 'config', 0]],
      );
      assert.equal(building.at(-1).pressed, 'true');
    });

    await check('从资源大类进入枚举（科技），再返回物品大类：空配置仍默认进入物品字段设置并高亮配置', async () => {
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
      assert.equal(await settingsPanel().count(), 0, '枚举类型不触发资源配置自动设置');
      await page.locator('[data-testid="rail-back"]').click();
      await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起枚举 Rail', 5000);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await assertAutoSettings('物品', '从枚举列表切回资源大类物品');
      assert.equal(await page.locator('.library-rail-categories[data-rail-mode="resource"]').count(), 1);
      assert.equal(await configRail().getAttribute('aria-pressed'), 'true');
      assert.equal(await configRail().locator('.library-rail-category-name').innerText(), '配置');
      assert.equal((await railSubcategories()).find((entry) => entry.key === '矿物')?.count, 3);
    });
  });

  await section('左栏收起的工程重新打开 · 自动设置不展开、不改写、不写回（S2 回归）', async () => {
    await check('左栏收起、activeType 为空的配方配置的示例重新载入（localStorage 恢复）：保持收合、无设置、无新增自动保存', async () => {
      if (await settingsPanel().count()) {
        await closeSettings();
      }
      // 载入示例：其 layout.ui 强制 sidebarOpen=false、railOpen=false，activeType=配方（配置为空）。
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
      assert.equal(await settingsPanel().count(), 0, '重开收起的空配置工程不得自动出现 settings-panel');
      assert.equal(await sidebar().count(), 0, '重开收起的工程不得渲染 Sidebar');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 0, '重开后 Rail 保持收合常驻入口');
      assert.equal(await page.locator('[data-testid="rail-subcategory"]').count(), 0, '重开后不出现展开的 Rail 分类');
      const appClass = (await page.locator('.app').getAttribute('class')) ?? '';
      assert.ok(!appClass.includes('sidebar-open'), `重开后 app 不得带 sidebar-open（实际：${appClass}）`);
      // 存档里的 UI 标记仍为收起（没有被自动设置或强制 updateUI 改写）。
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

      // 启动阶段 main.tsx 的 markClean 只做一次本地备份；清空计数后等待超过 autosave 防抖（420ms）与渲染稳定时间，
      // 运行期不得再有任何 v3 存档写入（自动设置若改写了 layout.ui，autosave 会在此窗口内保存）。
      await page.evaluate(() => {
        window.__gcUiWriteLog = [];
      });
      const savedAtAfterRestore = restored.savedAt;
      await page.waitForTimeout(900);
      const writes = await page.evaluate(() => window.__gcUiWriteLog ?? []);
      assert.deepEqual(writes.map((entry) => entry.value), [], '重开后等待超过防抖不应有新的自动保存（自动设置不得触发 updateUI / autosave）');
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

    await check('重开后用户主动点「配方」大类：左栏展开并自动进入空配置字段设置，随后正常写回展开状态', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="配方"]').click();
      await assertAutoSettings('配方', '重开后用户主动点配方大类');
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
  console.log(`配置入口与自动设置 · 隔离 UI 回归：${results.filter((result) => result.ok).length} 通过 / ${results.filter((result) => !result.ok).length} 失败 / 共 ${results.length}`);
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error('测试脚本异常终止：', error);
  results.push({ name: '[致命错误] 测试脚本异常终止', ok: false, detail: error?.stack || String(error) });
  if (page) await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
  console.log(`配置入口与自动设置 · UI 回归：${results.filter((result) => result.ok).length} 通过 / ${results.filter((result) => !result.ok).length} 失败 / 共 ${results.length}`);
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => undefined);
  fs.rmSync(tempRoot, { recursive: true, force: true });
});
