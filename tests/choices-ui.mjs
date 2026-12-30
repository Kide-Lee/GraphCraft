#!/usr/bin/env node
/**
 * 选择字段（UI 称「选择」，内部 type:'enum'）与内联资源分类 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/choices-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-choices-ui/user-data（独立临时目录），
 *       启动后先断言 Electron app.getPath('userData') 确实落在该目录；
 *       全程不读取、不写入用户真实实例的数据目录。测试结束删除自建临时目录内容。
 *
 * 覆盖真实 UI 链路（非静态正则、非直接调用 core）：
 *  1. 隔离启动；旧 localStorage key recipe-loom:project:v1/v2 不被读取/覆盖/删除，
 *     新存档只写 recipe-loom:project:v3；
 *  2. 设置面板：新建选择字段（引用单选/引用多选/内联单选/内联多选/第二个内联字段/内联键字典），
 *     配置来源、单选多选、自定义选项与默认值，保存后读 v3 存档核对 schema；
 *  3. 检查器：引用单选（查看卡片按钮）、引用多选（chips 添加/再次点击取消/移除/去重）、
 *     内联单选（无查看卡片；未知输入回退且不提交）、内联多选（无查看卡片、chips 增删）、
 *     内联字典键（只能从选项选择，无引用按钮）；
 *  4. 表格（TableCard）：内联单选、引用单选、内联多选、引用多选的摘要/计数与菜单切换，
 *     确认多选值与菜单交互后写回元素数据且不会回退默认值；
 *  5. 设置面板改名选项（连续改名 A→B→C）同时改字段名并保存：已有元素值跟随迁移，
 *     另一同名字段选项/值不受影响（验证 EnumSettingsPanel→OptionRenames→updateEnumType 接线）；
 *  6. 设置面板阻止多选→单选（已有元素多选多个值），不静默丢值；
 *  7. 示例工程：分类字段锁定为内联单选；Rail/Sidebar 分类新增、重命名同步元素值、
 *     已使用分类删除保护、空分类删除、拖拽排序写回 options；不再生成独立分类枚举类型。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 框架/沙箱环境可能禁止写仓库根 .tmp；隔离临时目录放在 tests 下（测试结束清理）。
const tempRoot = path.join(root, 'tests', '.tmp-choices-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const STORAGE_KEY = 'recipe-loom:project:v3';
const OLD_V2_KEY = 'recipe-loom:project:v2';
const OLD_V1_KEY = 'recipe-loom:project:v1';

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

function fieldValue(file, typeName, elementName, fieldName) {
  const element = file?.types?.[typeName]?.[elementName];
  if (!element) throw new Error(`存档中没有 ${typeName}「${elementName}」`);
  return element[fieldName];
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
    await page.waitForTimeout(90);
  }
  return row;
}

async function openTypeFromRail(typeName) {
  const isResource = ['物品', '配方', '建筑'].includes(typeName);
  if (await page.locator('[data-testid="rail-back"]').count()) {
    // 已在展开态：先回常驻按钮，再按名称进入，确保状态确定（展开态不渲染 rail-kind）。
    await page.locator('[data-testid="rail-back"]').click();
    await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起 Rail 到常驻按钮', 5000);
    await page.waitForTimeout(80);
  }
  if (isResource) {
    await page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`).click();
    // 资源大类不再自动打开设置：点击即展开 Sidebar（未分类条目仅在存在未分类元素时渲染）。
    await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 8000 });
  } else {
    if ((await page.locator('[data-testid="rail-back"]').count()) === 0) {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
    }
    await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
    await page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`).click();
  }
  await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `侧栏切换到「${typeName}」`,
    5000,
  );
  await page.waitForTimeout(100);
}

/** 点真实小类，等侧栏显示该大类的筛选列表（不是固定未分类项）。 */
async function selectResourceCategory(typeName, key) {
  await page.locator(`[data-testid="rail-subcategory"][data-subcategory-key="${key}"]`).click();
  await waitFor(
    async () =>
      (await page.locator('[data-testid="settings-panel"]').count()) === 0 &&
      (await page.locator('[data-testid="sidebar"]').count()) === 1 &&
      (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `左栏显示「${typeName} / ${key}」真实小类`,
    5000,
  );
  await page.waitForTimeout(120);
}

async function selectSidebarElement(typeName, name) {
  const item = page.locator(
    `[data-testid="sidebar-item"][data-element-type="${typeName}"][data-element-name="${name}"]`,
  );
  await item.waitFor({ timeout: 5000 });
  await item.locator('.sidebar-item-main').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(120);
}

async function addAndRenameElement(typeName, name) {
  const before = await page.locator('[data-testid="sidebar-item"]').count();
  await page.locator('[data-testid="sidebar-add"]').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await waitFor(async () => (await page.locator('[data-testid="sidebar-item"]').count()) === before + 1, '侧栏新增元素', 5000);
  // 新元素处于名称编辑态；直接输入目标名称并回车。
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
    `元素重命名为「${name}」`,
    5000,
  );
  await waitForFile((file) => Boolean(file.types[typeName]?.[name]), `元素 ${typeName}/${name} 保存`);
  await page.waitForTimeout(100);
}

function inspectorField(name) {
  return page.locator(`[data-testid="inspector-field"][data-field-name="${name}"]`);
}

/**
 * 幂等确保「样本甲」的检查器已打开：仅在检查器不存在时点击侧栏项。
 * 已打开时再次点击选中项会被 App 当作 toggle 关闭检查器。
 */
async function ensureSampleInspector() {
  if ((await page.locator('[data-testid="inspector"]').count()) === 0) {
    await selectSidebarElement('选择验证', '样本甲');
  }
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
}

/** 等待表格多选 trigger 的摘要/计数与存档同步完成（React 渲染可能比 localStorage 晚一帧）。 */
async function waitForTriggerState(trigger, { count, source, summary } = {}) {
  await waitFor(
    async () => {
      if (count !== undefined && (await trigger.getAttribute('data-selected-count')) !== String(count)) return false;
      if (source !== undefined && (await trigger.getAttribute('data-source')) !== source) return false;
      if (summary !== undefined) {
        const text = (await trigger.locator('.loom-table-multi-summary').innerText()).trim();
        if (text !== summary) return false;
      }
      return true;
    },
    `表格多选按钮刷新（selected=${count ?? '*'}，summary=${summary ?? '*'}）`,
    5000,
  );
}

async function openSettings() {
  await page.locator('[data-testid="sidebar-settings"]').click();
  await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(120);
}

async function saveSettingsAndWait() {
  await page.locator('[data-testid="settings-save"]').click();
  await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 8000 });
  await page.waitForTimeout(200);
}

async function addFieldInSettings(name, type) {
  await page.locator('[data-testid="settings-add-field"]').click();
  await page.locator('[data-testid="new-field-name"]').fill(name);
  await page.locator('[data-testid="new-field-type"]').selectOption(type);
  await page.locator('[data-testid="new-field-confirm"]').click();
  await settingsFieldRow(name).waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
}

async function addInlineOptions(row, prefix, options) {
  for (const option of options) {
    await row.locator(`[data-testid="${prefix}option-add"]`).click();
    const inputs = row.locator(`[data-testid="${prefix}option-input"]`);
    await waitFor(async () => (await inputs.count()) > 0, `出现新选项输入行 ${option}`, 4000);
    const last = inputs.last();
    await last.fill(option);
    await last.blur().catch(() => undefined);
    await page.waitForTimeout(80);
  }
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

async function railSubcategoryKeys() {
  return page
    .locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-subcategory-key')));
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
  await page.waitForTimeout(400);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
  });
  await page.waitForTimeout(300);

  await section('隔离启动与 v3 存档隔离', async () => {
    await check('Electron userData 指向隔离临时目录（不触碰用户真实实例）', async () => {
      const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      assert.equal(path.resolve(actual).toLowerCase(), path.resolve(userDataDir).toLowerCase(), `userData 应为隔离目录：${userDataDir}，实际 ${actual}`);
      assert.ok(path.resolve(actual).toLowerCase().startsWith(path.resolve(tempRoot).toLowerCase()), 'userData 必须落在 tests/.tmp-choices-ui 内');
      const url = page.url();
      assert.ok(url.startsWith('file://'), `应加载本地构建页面，实际 ${url}`);
    });

    await check('旧 localStorage v1/v2 存档不被读取、不被覆盖或删除；编辑后只写 v3', async () => {
      const OLD_V1 = '{"sentinel":"旧v1-必须原样保留"}';
      const OLD_V2 = '{"savedAt":1,"projectPath":null,"file":{"name":"旧版工程不应被读取","types":{},"editor":{"format":"recipe-loom","version":2,"schema":{},"sheets":[],"activeSheetId":"s","ui":{},"order":{}}}}';
      await page.evaluate(
        ({ v1, v2, v1Key, v2Key, v3Key }) => {
          window.localStorage.clear();
          window.localStorage.setItem(v1Key, v1);
          window.localStorage.setItem(v2Key, v2);
          window.localStorage.removeItem(v3Key);
        },
        { v1: OLD_V1, v2: OLD_V2, v1Key: OLD_V1_KEY, v2Key: OLD_V2_KEY, v3Key: STORAGE_KEY },
      );
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.topbar', { timeout: 30000 });
      await page.waitForTimeout(500);
      const title = await page.locator('.project-name-text').innerText();
      assert.equal(title.trim(), '未命名工程', '启动应忽略旧 v2 存档，保持空白工程');
      // 做一个最小编辑触发自动保存。
      await openTypeFromRail('物品');
      await page.locator('[data-testid="sidebar-add"]').click();
      await page.waitForTimeout(300);
      await waitFor(async () => Boolean(await storedFile()), '首次编辑后写出 v3 存档', 8000);
      const dump = await page.evaluate(
        ({ v1Key, v2Key, v3Key }) => ({
          v1: window.localStorage.getItem(v1Key),
          v2: window.localStorage.getItem(v2Key),
          v3: window.localStorage.getItem(v3Key),
        }),
        { v1Key: OLD_V1_KEY, v2Key: OLD_V2_KEY, v3Key: STORAGE_KEY },
      );
      assert.equal(dump.v1, OLD_V1, '旧 v1 存档必须原样保留');
      assert.equal(dump.v2, OLD_V2, '旧 v2 存档必须原样保留，不得被新存档覆盖');
      assert.ok(typeof dump.v3 === 'string', '应写入 v3 存档');
      const record = JSON.parse(dump.v3);
      assert.equal(record.file.editor.version, 3, '新存档 editor.version 必须为 3');
      assert.equal(record.file.editor.format, 'recipe-loom');
      assert.notEqual(title.trim(), '旧版工程不应被读取');
      // 刚才为触发保存而建的元素留待下一节改名为「铁矿石」。
    });
  });

  /* 目标类型：在 物品 里准备三个元素，供引用单选/多选使用。 */
  await section('准备引用目标元素（物品）', async () => {
    await check('在物品中新建 铁矿石 / 铜矿石 / 木材 三个元素', async () => {
      await openTypeFromRail('物品');
      // 重新切到 物品 确保处于其列表；若刚才元素还在则先重命名成第一个目标名。
      const existing = await page.locator('[data-testid="sidebar-item"]').count();
      if (existing > 0) {
        const first = page.locator('[data-testid="sidebar-item"]').first();
        await first.locator('.sidebar-item-main').click();
        await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
        if ((await page.locator('[data-testid="element-name-input"]').count()) === 0) {
          await page.locator('[data-testid="element-name-edit"]').click();
        }
        const input = page.locator('[data-testid="element-name-input"]');
        await input.waitFor({ timeout: 5000 });
        await input.fill('铁矿石');
        await input.press('Enter');
        await page.waitForTimeout(200);
      } else {
        await addAndRenameElement('物品', '铁矿石');
      }
      for (const name of ['铜矿石', '木材']) {
        if ((await page.locator(`[data-testid="sidebar-item"][data-element-name="${name}"]`).count()) === 0) {
          await addAndRenameElement('物品', name);
        }
      }
      const file = await waitForFile(
        (value) => ['铁矿石', '铜矿石', '木材'].every((name) => Boolean(value.types['物品']?.[name])),
        '物品目标元素就绪',
      );
      assert.deepEqual(Object.keys(file.types['物品']).slice(0, 3), ['铁矿石', '铜矿石', '木材']);
      assert.equal(Object.prototype.hasOwnProperty.call(file.types, '类型'), false);
    });
  });

  /* 设置面板：新建选择字段类型。 */
  await section('设置面板：新建自定义选择字段', async () => {
    await check('新建类型「选择验证」并配置 引用单选/引用多选/内联单选/内联多选/同项另一字段/内联字典键', async () => {
      // 回到常驻按钮 → 枚举（选择）列表 → 新建类型。
      if (await page.locator('[data-testid="rail-back"]').count()) {
        await page.locator('[data-testid="rail-back"]').click();
        await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, '收起 Rail', 5000);
      }
      await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
      await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="rail-new-type"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="settings-name"]').fill('选择验证');
      // 新类型默认在当前页显示为卡片（无需旧的 card 开关）。
      await page.waitForTimeout(100);

      // 1) 引用单选（默认来源 reference）。
      await addFieldInSettings('引用单选', 'enum');
      let row = await expandSettingsRow('引用单选');
      let cfg = row.locator('[data-testid="config-enum-config"]');
      assert.equal(await cfg.getAttribute('data-source'), 'reference');
      assert.equal(await cfg.getAttribute('data-multiple'), 'false');
      assert.equal(await cfg.getAttribute('data-category-locked'), 'false');
      // 箭头朝向：下拉框，选项「自身」= 朝向持有者（direction='in'），「目标」= 朝向被引用者（direction='out'）。
      const arrowDirection = row.locator('[data-testid="config-enum-direction"]');
      assert.equal(await arrowDirection.evaluate((element) => element.tagName), 'SELECT', '箭头朝向应为下拉框');
      assert.equal(await arrowDirection.getAttribute('aria-label'), '箭头朝向');
      assert.deepEqual(
        await arrowDirection.locator('option').evaluateAll((options) => options.map((option) => option.textContent)),
        ['自身', '目标'],
      );
      assert.equal(await arrowDirection.inputValue(), 'out', '新建引用字段默认朝向目标');
      await row.locator('[data-testid="config-enum-target"]').selectOption('物品');
      await page.waitForTimeout(120);
      await row.locator('[data-testid="config-enum-default"]').selectOption('铁矿石');

      // 2) 引用多选。
      await addFieldInSettings('引用多选', 'enum');
      row = await expandSettingsRow('引用多选');
      await row.locator('[data-testid="config-enum-target"]').selectOption('物品');
      await page.waitForTimeout(100);
      // 选「自身」：箭头朝向持有者，保存为 direction='in'。
      await row.locator('[data-testid="config-enum-direction"]').selectOption('in');
      await page.waitForTimeout(100);
      assert.equal(await row.locator('[data-testid="config-enum-direction"]').inputValue(), 'in');
      assert.equal(
        await row.locator('[data-testid="config-enum-direction"] option:checked').innerText(),
        '自身',
      );
      await row.locator('[data-testid="config-enum-multiple"]').click();
      await page.waitForTimeout(120);
      assert.equal(await row.locator('[data-testid="config-enum-multiple"]').getAttribute('aria-checked'), 'true');
      const multiDefault = row.locator('[data-testid="config-enum-default"]');
      assert.equal(await multiDefault.getAttribute('data-multiple'), 'true');
      await row.locator('[data-testid="config-enum-default-option"][data-option="铁矿石"]').check();
      await row.locator('[data-testid="config-enum-default-option"][data-option="铜矿石"]').check();
      assert.ok((await row.locator('[data-testid="config-enum-mode-hint"]').innerText()).includes('多选'));

      // 3) 内联单选：切自定义选项后引用配置全部不渲染。
      await addFieldInSettings('内联单选', 'enum');
      row = await expandSettingsRow('内联单选');
      await row.locator('[data-testid="config-enum-source-inline"]').click();
      await page.waitForTimeout(120);
      cfg = row.locator('[data-testid="config-enum-config"]');
      assert.equal(await cfg.getAttribute('data-source'), 'inline');
      assert.equal(await row.locator('[data-testid="config-enum-target"]').count(), 0, 'inline 不显示目标选择类型');
      assert.equal(await row.locator('[data-testid="config-enum-auto-extend"]').count(), 0, 'inline 不显示自动扩展');
      assert.equal(await row.locator('[data-testid="config-enum-allow-cycle"]').count(), 0, 'inline 不显示允许成环');
      assert.equal(await row.locator('[data-testid="config-enum-direction"]').count(), 0, 'inline 不显示箭头朝向');
      await addInlineOptions(row, 'config-enum-', ['红', '绿', '蓝']);
      await row.locator('[data-testid="config-enum-default"]').selectOption('红');

      // 4) 内联多选：先切 inline，再开多选，再添加选项并勾选默认值。
      await addFieldInSettings('内联多选', 'enum');
      row = await expandSettingsRow('内联多选');
      await row.locator('[data-testid="config-enum-source-inline"]').click();
      await page.waitForTimeout(100);
      await row.locator('[data-testid="config-enum-multiple"]').click();
      await page.waitForTimeout(120);
      await addInlineOptions(row, 'config-enum-', ['金', '木', '水', '火']);
      const inlineDefault = row.locator('[data-testid="config-enum-default"]');
      assert.equal(await inlineDefault.getAttribute('data-multiple'), 'true');
      await row.locator('[data-testid="config-enum-default-option"][data-option="金"]').check();
      await row.locator('[data-testid="config-enum-default-option"][data-option="水"]').check();

      // 5) 与内联单选同选项名的另一字段（用于验证改名隔离）。
      await addFieldInSettings('同项另一字段', 'enum');
      row = await expandSettingsRow('同项另一字段');
      await row.locator('[data-testid="config-enum-source-inline"]').click();
      await page.waitForTimeout(100);
      await addInlineOptions(row, 'config-enum-', ['红', '绿', '蓝']);
      await row.locator('[data-testid="config-enum-default"]').selectOption('红');

      // 6) 内联字典键：选择键来源 inline；恒单选（无多选开关）。
      await addFieldInSettings('选择字典', 'dict');
      row = await expandSettingsRow('选择字典');
      await row.locator('[data-testid="config-dict-key-enum"]').click();
      await page.waitForTimeout(120);
      await row.locator('[data-testid="config-dict-key-source-inline"]').click();
      await page.waitForTimeout(120);
      const dictCfg = row.locator('[data-testid="config-dict-key-config"]');
      assert.equal(await dictCfg.getAttribute('data-source'), 'inline');
      assert.equal(await dictCfg.getAttribute('data-multiple'), 'false');
      assert.equal(await row.locator('[data-testid="config-dict-key-multiple"]').count(), 0, '字典键不得出现多选开关');
      assert.ok((await row.locator('[data-testid="config-dict-key-single-only-hint"]').innerText()).includes('单选'));
      assert.equal(await row.locator('[data-testid="config-dict-key-enum-target"]').count(), 0, 'inline 字典键不显示目标选择类型');
      await addInlineOptions(row, 'config-dict-key-', ['键一', '键二']);
      // 显式把字典值（整数）默认设为 1：后续检查器新增键时新项默认值应为 1。
      const dictValueDefault = row.locator('[data-testid="dict-value-config-integer-default"]');
      await dictValueDefault.fill('1');
      await dictValueDefault.press('Enter');
      await dictValueDefault.blur().catch(() => undefined);
      await page.waitForTimeout(120);

      await saveSettingsAndWait();
      await waitForFile((file) => Boolean(file.types['选择验证']), '自定义选择类型保存');
      const file = await waitForFile(
        (value) =>
          value.editor.schema['选择验证']?.fields?.some((field) => field.name === '选择字典') &&
          value.editor.schema['选择验证'].fields.some((field) => field.name === '同项另一字段'),
        '全部字段保存到 schema',
      );
      assert.deepEqual(
        Object.keys(file.types),
        ['物品', '配方', '建筑', '选择验证'],
        '不应生成独立分类枚举类型',
      );
      assert.equal(file.editor.version, 3);
      const schema = file.editor.schema['选择验证'];
      assert.deepEqual(schema.fields.map((field) => field.name), [
        '引用单选',
        '引用多选',
        '内联单选',
        '内联多选',
        '同项另一字段',
        '选择字典',
      ]);
      const byName = (name) => schema.fields.find((field) => field.name === name);
      assert.deepEqual(
        { ...byName('引用单选'), required: undefined, localized: undefined },
        { name: '引用单选', type: 'enum', source: 'reference', enumType: '物品', multiple: false, options: [], autoExtend: true, allowCycle: true, direction: 'out', default: '铁矿石', required: undefined, localized: undefined },
      );
      const refMulti = byName('引用多选');
      assert.equal(refMulti.source, 'reference');
      assert.equal(refMulti.multiple, true);
      assert.equal(refMulti.enumType, '物品');
      assert.equal(refMulti.direction, 'in', '「自身」应保存为 in（箭头朝向持有者）');
      assert.deepEqual(refMulti.options, []);
      assert.deepEqual(refMulti.default, ['铁矿石', '铜矿石']);
      const inSingle = byName('内联单选');
      assert.equal(inSingle.type, 'enum');
      assert.equal(inSingle.source, 'inline');
      assert.equal(inSingle.enumType, '');
      assert.equal(inSingle.multiple, false);
      assert.deepEqual(inSingle.options, ['红', '绿', '蓝']);
      assert.equal(inSingle.autoExtend, false);
      assert.equal(inSingle.allowCycle, true);
      assert.equal(inSingle.direction, 'out');
      assert.equal(inSingle.default, '红');
      const inMulti = byName('内联多选');
      assert.equal(inMulti.source, 'inline');
      assert.equal(inMulti.multiple, true);
      assert.deepEqual(inMulti.options, ['金', '木', '水', '火']);
      assert.deepEqual(inMulti.default, ['金', '水']);
      const other = byName('同项另一字段');
      assert.deepEqual(other.options, ['红', '绿', '蓝']);
      assert.equal(other.default, '红');
      const dict = byName('选择字典');
      assert.equal(dict.type, 'dict');
      assert.deepEqual(dict.key, {
        kind: 'enum',
        source: 'inline',
        enumType: '',
        options: ['键一', '键二'],
        autoExtend: false,
        allowCycle: true,
        direction: 'out',
      });
      assert.equal('multiple' in dict.key, false);
      assert.equal(dict.value.type, 'integer');
      assert.equal(dict.value.default, 1, '字典值默认应在设置面板显式配置为 1');
      // 存档 v2 旧值仍未被动过；当前自动保存 key 仍是 v3。
      const dump = await page.evaluate(({ v2Key, v3Key }) => ({
        v2: window.localStorage.getItem(v2Key),
        v3: window.localStorage.getItem(v3Key),
      }), { v2Key: OLD_V2_KEY, v3Key: STORAGE_KEY });
      assert.ok(dump.v2?.includes('旧版工程不应被读取'), 'v2 旧存档保持原样');
      assert.ok(dump.v3?.includes('"version":3'), '自动保存仍是 v3');
    });
  });

  /* 新增元素：默认值应与配置一致。 */
  await section('新增元素与检查器选择值编辑', async () => {
    await check('新增 样本甲/样本乙/样本丙，默认值按字段配置写入 v3 存档', async () => {
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '选择验证',
        '侧栏切到新类型「选择验证」',
        5000,
      );
      for (const name of ['样本甲', '样本乙', '样本丙']) await addAndRenameElement('选择验证', name);
      const file = await waitForFile(
        (value) => ['样本甲', '样本乙', '样本丙'].every((name) => Boolean(value.types['选择验证']?.[name])),
        '三个样本元素保存',
      );
      assert.equal(fieldValue(file, '选择验证', '样本甲', '引用单选'), '铁矿石');
      assert.deepEqual(fieldValue(file, '选择验证', '样本甲', '引用多选'), ['铁矿石', '铜矿石']);
      assert.equal(fieldValue(file, '选择验证', '样本甲', '内联单选'), '红');
      assert.deepEqual(fieldValue(file, '选择验证', '样本甲', '内联多选'), ['金', '水']);
      assert.equal(fieldValue(file, '选择验证', '样本甲', '同项另一字段'), '红');
      assert.deepEqual(fieldValue(file, '选择验证', '样本甲', '选择字典'), {});
    });

    await check('引用单选：显示查看卡片按钮；从候选切换目标并保存', async () => {
      await selectSidebarElement('选择验证', '样本甲');
      const field = inspectorField('引用单选');
      await field.waitFor({ timeout: 5000 });
      const root = field.locator('.loom-enum[data-multiple="false"]');
      assert.equal(await root.getAttribute('data-source'), 'reference');
      const input = field.locator('[data-testid="field-enum-input"]');
      assert.equal(await input.inputValue(), '铁矿石');
      assert.equal(await field.locator('[data-testid="field-reveal"]').count(), 1, '引用单选有查看卡片按钮');
      await field.locator('[data-testid="field-enum-toggle"]').click();
      const option = field.locator('[data-testid="field-enum-option"][data-value="铜矿石"]');
      await option.waitFor({ timeout: 3000 });
      await option.click();
      await waitForFile(
        (file) => fieldValue(file, '选择验证', '样本甲', '引用单选') === '铜矿石',
        '引用单选写回 铜矿石',
      );
      assert.equal(await input.inputValue(), '铜矿石');
    });

    await check('引用多选：chips 展示；候选点击追加/再次点击取消/移除；去重且不回退默认值；引用有 chip-reveal', async () => {
      const field = inspectorField('引用多选');
      const root = field.locator('[data-testid="field-enum-multi"]');
      assert.equal(await root.getAttribute('data-source'), 'reference');
      assert.equal(await root.getAttribute('data-multiple'), 'true');
      const chips = () => field.locator('[data-testid="field-enum-chip"]');
      const chipValues = () => chips().evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value')));
      assert.deepEqual(await chipValues(), ['铁矿石', '铜矿石']);
      assert.equal(await field.locator('[data-testid="field-enum-chip-reveal"]').count(), 2, '引用多选每个 chip 有查看卡片按钮');
      await field.locator('[data-testid="field-enum-toggle"]').click();
      const option = (value) => field.locator(`[data-testid="field-enum-option"][data-value="${value}"]`);
      await option('木材').click();
      await waitFor(async () => (await chipValues()).includes('木材'), '追加木材 chip');
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '引用多选')) === JSON.stringify(['铁矿石', '铜矿石', '木材']), '引用多选追加木材');
      // 已选项再点 = 去掉；菜单保持打开。
      await option('木材').click();
      await waitFor(async () => !(await chipValues()).includes('木材'), '再次点击木材取消');
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '引用多选')) === JSON.stringify(['铁矿石', '铜矿石']), '引用多选取消木材');
      // 去掉的项再点追加到末尾；重复取消/添加不产生重复值。
      await option('木材').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '引用多选')) === JSON.stringify(['铁矿石', '铜矿石', '木材']), '引用多选再次追加木材');
      await option('铜矿石').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '引用多选')) === JSON.stringify(['铁矿石', '木材']), '引用多选取消中间项铜矿石');
      assert.deepEqual(await chipValues(), ['铁矿石', '木材']);
      // chip 上的移除按钮。
      await field.locator('[data-testid="field-enum-chip-remove"][data-value="铁矿石"]').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '引用多选')) === JSON.stringify(['木材']), '引用多选移除铁矿石');
      assert.deepEqual(await chipValues(), ['木材']);
      assert.equal(await option('木材').getAttribute('aria-selected'), 'true');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
    });

    await check('内联单选：只读不可键入，只能从选项选择；无查看卡片；选中项写回且不扩展选项', async () => {
      await ensureSampleInspector();
      const field = inspectorField('内联单选');
      const root = field.locator('.loom-enum[data-multiple="false"]');
      assert.equal(await root.getAttribute('data-source'), 'inline');
      assert.equal(await field.locator('[data-testid="field-reveal"]').count(), 0, '内联选择不显示查看卡片按钮');
      const input = field.locator('[data-testid="field-enum-input"]');
      assert.equal(await input.inputValue(), '红');
      assert.equal(await input.isEditable(), false, '不允许自动扩展的选择控件应只读，不能输入内容');
      assert.equal(await input.getAttribute('aria-readonly'), 'true');
      await field.locator('[data-testid="field-enum-toggle"]').click();
      const options = field.locator('[data-testid="field-enum-option"]');
      assert.deepEqual(await options.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value'))), ['红', '绿', '蓝']);
      assert.equal(await field.locator('[data-testid="field-reveal"]').count(), 0);
      await field.locator('[data-testid="field-enum-option"][data-value="蓝"]').click();
      await waitForFile((file) => fieldValue(file, '选择验证', '样本甲', '内联单选') === '蓝', '内联单选写入蓝');
      assert.equal(await input.inputValue(), '蓝');
      // 只读控件：键入不会改变显示值，也不会提交 / 创建新选项或目标。
      await input.click();
      await page.keyboard.type('紫');
      assert.equal(await input.inputValue(), '蓝', '只读单选不接收键入文本');
      await input.press('Enter');
      await page.waitForTimeout(200);
      assert.equal(await input.inputValue(), '蓝', 'Enter 不会把键入内容当作新值');
      await page.waitForTimeout(200);
      const file = await waitForFile((value) => fieldValue(value, '选择验证', '样本甲', '内联单选') === '蓝', '内联单选保持蓝');
      assert.deepEqual(schemaField(file, '选择验证', '内联单选').options, ['红', '绿', '蓝'], '未知文本不得扩展内联选项');
      assert.equal(schemaField(file, '选择验证', '内联单选').source, 'inline');
      assert.equal(schemaField(file, '选择验证', '内联单选').enumType, '');
    });

    await check('内联多选：chips 增删且无 chip-reveal；未知输入报错不提交；值写回数组', async () => {
      await ensureSampleInspector();
      const field = inspectorField('内联多选');
      const root = field.locator('[data-testid="field-enum-multi"]');
      assert.equal(await root.getAttribute('data-source'), 'inline');
      const chips = () => field.locator('[data-testid="field-enum-chip"]');
      const chipValues = () => chips().evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value')));
      assert.deepEqual(await chipValues(), ['金', '水']);
      assert.equal(await field.locator('[data-testid="field-enum-chip-reveal"]').count(), 0, '内联多选不显示资源查看按钮');
      await field.locator('[data-testid="field-enum-toggle"]').click();
      const option = (value) => field.locator(`[data-testid="field-enum-option"][data-value="${value}"]`);
      await option('火').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['金', '水', '火']), '内联多选追加火');
      await option('水').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['金', '火']), '内联多选取消水');
      await option('木').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['金', '火', '木']), '内联多选追加木');
      assert.deepEqual(await chipValues(), ['金', '火', '木']);
      assert.equal(await field.locator('[data-testid="field-enum-chip-reveal"]').count(), 0);
      await field.locator('[data-testid="field-enum-chip-remove"][data-value="金"]').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['火', '木']), '内联多选移除金');
      assert.deepEqual(await chipValues(), ['火', '木']);
      // 未知文本 Enter：inline 多选显示错误提示、不提交。
      const input = field.locator('[data-testid="field-enum-input"]');
      await input.fill('不存在');
      await input.press('Enter');
      await field.locator('.field-error[role="alert"]').waitFor({ timeout: 3000 });
      assert.match(await field.locator('.field-error[role="alert"]').innerText(), /请从选项中选择/);
      await input.fill('');
      await input.press('Escape');
      await page.waitForTimeout(150);
      const file = await waitForFile((value) => JSON.stringify(fieldValue(value, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['火', '木']), '未知值未写入');
      assert.deepEqual(schemaField(file, '选择验证', '内联多选').options, ['金', '木', '水', '火']);
    });

    await check('内联字典键：只能从选项选择、无引用查看按钮；新增键并写回元素值', async () => {
      await ensureSampleInspector();
      const field = inspectorField('选择字典');
      await field.waitFor({ timeout: 5000 });
      await field.locator('[data-testid="field-dict-add"]').click();
      const keyInput = field.locator('[data-testid="field-dict-new-key-input"]');
      await keyInput.waitFor({ timeout: 3000 });
      assert.equal(await keyInput.getAttribute('placeholder'), '选择键…');
      assert.equal(await field.locator('[data-testid="field-dict-new-key-reveal"]').count(), 0, '内联字典键无引用查看按钮');
      // 新键草稿行的输入框带 autoFocus，聚焦会直接展开候选；只有未展开时才点箭头，避免「开→关」。
      if ((await keyInput.getAttribute('aria-expanded')) !== 'true') {
        await field.locator('[data-testid="field-dict-new-key-toggle"]').click();
      }
      const keyOptions = field.locator('[data-testid="field-dict-new-key-option"]');
      await waitFor(async () => (await keyOptions.count()) === 2, '内联字典键候选展开为 键一 / 键二', 3000);
      assert.deepEqual(await keyOptions.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value'))), ['键一', '键二']);
      await field.locator('[data-testid="field-dict-new-key-option"][data-value="键一"]').click();
      await waitForFile(
        (file) => Object.prototype.hasOwnProperty.call(fieldValue(file, '选择验证', '样本甲', '选择字典') ?? {}, '键一'),
        '内联字典新增键一',
      );
      const file = await storedFile();
      assert.deepEqual(fieldValue(file, '选择验证', '样本甲', '选择字典'), { 键一: 1 });
      // 新增行使用现存键编辑器（单选 EnumCombo，anchor=field-dict-key-0，input=anchor-input），值回显键一。
      const keyEditor = field.locator('[data-testid="field-dict-key-0-input"]');
      assert.equal(await keyEditor.count(), 1);
      assert.equal(await keyEditor.inputValue(), '键一');
      // 内联键不显示引用查看按钮。
      assert.equal(await field.locator('[data-testid="field-dict-key-0-reveal"]').count(), 0);
    });
  });

  /* 表格：多选/单选实际显示与编辑。 */
  await section('表格：多选摘要 / 计数 / 菜单切换与单选写回', async () => {
    await check('为「选择验证」新建表格：内联/引用多选显示摘要和已选数（不回退默认值）', async () => {
      // 把样本甲显示为画布卡片（同时使空状态浮层消失，便于右键空白新建表格）。
      const item = page.locator('[data-testid="sidebar-item"][data-element-type="选择验证"][data-element-name="样本甲"]');
      await item.waitFor({ timeout: 5000 });
      if ((await page.locator('[data-testid="element-card"][data-element-type="选择验证"][data-element-name="样本甲"]').count()) === 0) {
        await item.locator('[data-testid="sidebar-toggle-visible"]').click();
        await page.locator('[data-testid="element-card"][data-element-type="选择验证"][data-element-name="样本甲"]').waitFor({ timeout: 5000 });
        await page.waitForTimeout(200);
      }
      await page.locator('[data-testid="inspector-close"]').click().catch(() => undefined);
      await page.waitForTimeout(150);
      // 收起侧栏与检查器，给画布留出空白；表格不依赖侧栏状态。
      if (await page.locator('[data-testid="rail-back"]').count()) {
        await page.locator('[data-testid="rail-back"]').click();
        await page.waitForTimeout(150);
      }
      const table = await rightClickCreateTable('选择验证');
      await table.waitFor({ timeout: 5000 });
      assert.equal(await table.getAttribute('data-table-type'), '选择验证');
      const cell = (row, col) => table.locator(`[data-testid="table-cell"][data-row="${row}"][data-col="${col}"]`);
      // 内联多选（样本甲：['火','木']）。
      const inlineCell = cell('样本甲', '内联多选');
      const inlineTrigger = inlineCell.locator('[data-testid="table-multi-enum-trigger"]');
      assert.equal(await inlineTrigger.getAttribute('data-source'), 'inline');
      assert.equal(await inlineTrigger.getAttribute('data-selected-count'), '2');
      assert.equal((await inlineTrigger.locator('.loom-table-multi-summary').innerText()).trim(), '火、木');
      // 引用多选（样本甲：['木材']）。
      const refCell = cell('样本甲', '引用多选');
      const refTrigger = refCell.locator('[data-testid="table-multi-enum-trigger"]');
      assert.equal(await refTrigger.getAttribute('data-source'), 'reference');
      assert.equal(await refTrigger.getAttribute('data-selected-count'), '1');
      assert.equal((await refTrigger.locator('.loom-table-multi-summary').innerText()).trim(), '木材');
      // 默认值未被回退：未改过的 样本乙 的 内联多选 仍应为默认 ['金','水']。
      const rowBTrigger = cell('样本乙', '内联多选').locator('[data-testid="table-multi-enum-trigger"]');
      assert.equal(await rowBTrigger.getAttribute('data-selected-count'), '2');
      assert.equal((await rowBTrigger.locator('.loom-table-multi-summary').innerText()).trim(), '金、水');
    });

    await check('内联多选单元格：打开菜单筛选/切换选中、菜单不关闭、重复点击不重复、写回数组且摘要更新', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="选择验证"]').first();
      const cell = table.locator('[data-testid="table-cell"][data-row="样本甲"][data-col="内联多选"]');
      const trigger = cell.locator('[data-testid="table-multi-enum-trigger"]');
      await trigger.click();
      const menu = page.locator('[data-testid="table-multi-enum-menu"]');
      await menu.waitFor({ timeout: 5000 });
      assert.equal(await menu.getAttribute('data-source'), 'inline');
      assert.equal(await menu.getAttribute('data-multiple'), 'true');
      const filter = menu.locator('[data-testid="table-multi-enum-filter"]');
      await filter.fill('水');
      await page.waitForTimeout(120);
      const filtered = menu.locator('[data-testid="table-enum-option"]');
      assert.deepEqual(await filtered.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value'))), ['水']);
      await menu.locator('[data-testid="table-enum-option"][data-value="水"]').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['火', '木', '水']), '表格追加水');
      await waitForTriggerState(trigger, { count: 3, summary: '火、木、水' });
      assert.ok(await menu.isVisible(), '切换选中后菜单保持打开');
      await filter.fill('');
      await page.waitForTimeout(120);
      // 再次点击已选的「火」取消；重复点击不产生重复值。
      await menu.locator('[data-testid="table-enum-option"][data-value="火"]').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['木', '水']), '表格取消火');
      await waitForTriggerState(trigger, { count: 2, summary: '木、水' });
      await menu.locator('[data-testid="table-enum-option"][data-value="火"]').click();
      await waitForFile((file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['木', '水', '火']), '表格再次选中火');
      await waitForTriggerState(trigger, { count: 3, summary: '木、水、火' });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 3000 });
      // 真正重新渲染后单元格仍存在且摘要保持。
      assert.equal((await trigger.locator('.loom-table-multi-summary').innerText()).trim(), '木、水、火');
    });

    await check('引用多选单元格：菜单列出目标元素（可含不在已选中的项目），切换后写回并保持 data-source=reference', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="选择验证"]').first();
      const cell = table.locator('[data-testid="table-cell"][data-row="样本甲"][data-col="引用多选"]');
      const trigger = cell.locator('[data-testid="table-multi-enum-trigger"]');
      assert.equal(await trigger.getAttribute('data-selected-count'), '1');
      await trigger.click();
      const menu = page.locator('[data-testid="table-multi-enum-menu"]');
      await menu.waitFor({ timeout: 5000 });
      assert.equal(await menu.getAttribute('data-source'), 'reference');
      const values = await menu.locator('[data-testid="table-enum-option"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value')));
      assert.deepEqual(values, ['铁矿石', '铜矿石', '木材']);
      await menu.locator('[data-testid="table-enum-option"][data-value="铜矿石"]').click();
      await waitForFile(
        (file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '引用多选')) === JSON.stringify(['木材', '铜矿石']),
        '表格引用多选追加铜矿石',
      );
      await waitForTriggerState(trigger, { count: 2, source: 'reference', summary: '木材、铜矿石' });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 3000 });
    });

    await check('表格多选菜单键盘与焦点：打开自动聚焦筛选、方向键高亮+Enter 切换、Tab/Esc 关闭并还焦 trigger（含强制聚焦 option 时 Esc 兜底）', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="选择验证"]').first();
      const cell = table.locator('[data-testid="table-cell"][data-row="样本甲"][data-col="内联多选"]');
      const trigger = cell.locator('[data-testid="table-multi-enum-trigger"]');
      // 记录初始值（前面鼠标用例结束时应为 ['木','水','火']）。
      const before = fieldValue(await storedFile(), '选择验证', '样本甲', '内联多选');
      assert.deepEqual(before, ['木', '水', '火']);
      // 通过 trigger 键盘打开：向上冒泡前先显式聚焦 trigger。
      await trigger.focus();
      await page.keyboard.press('Enter');
      const menu = page.locator('[data-testid="table-multi-enum-menu"]');
      await menu.waitFor({ timeout: 5000 });
      const filter = menu.locator('[data-testid="table-multi-enum-filter"]');
      await waitFor(
        async () => filter.evaluate((element) => document.activeElement === element),
        '多选菜单打开后筛选框自动获得焦点',
        4000,
      );
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
      // 方向键应产生高亮项（aria-activedescendant 指向 is-active 的 option）。
      await page.keyboard.press('ArrowDown');
      const activeId = await waitFor(
        async () => {
          const id = await filter.getAttribute('aria-activedescendant');
          return id || null;
        },
        'ArrowDown 设置 aria-activedescendant',
        3000,
      );
      const firstOption = menu.locator(`[id="${activeId}"]`);
      assert.equal(await firstOption.getAttribute('data-value'), '金');
      assert.ok((await firstOption.getAttribute('class')).includes('is-active'), '高亮项应有 is-active');
      for (const option of await menu.locator('[data-testid="table-enum-option"]').all()) {
        assert.equal(await option.getAttribute('tabindex'), '-1', 'option 不进入 Tab 顺序');
      }
      // 高亮项上 Enter 切换选中：追加金；焦点仍在 filter、菜单不关、高亮不丢。
      await page.keyboard.press('Enter');
      await waitForFile(
        (file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['木', '水', '火', '金']),
        '键盘 Enter 追加金',
      );
      await waitForTriggerState(trigger, { count: 4, summary: '木、水、火、金' });
      assert.ok(await menu.isVisible(), '键盘切换后菜单保持打开');
      assert.equal(await filter.evaluate((element) => document.activeElement === element), true, '切换后焦点仍在 filter');
      assert.equal(await menu.locator('[data-testid="table-enum-option"][data-value="金"]').getAttribute('aria-selected'), 'true');
      // 再按 Enter 切回（取消金），不产生重复；焦点/菜单仍保持。
      await page.keyboard.press('Enter');
      await waitForFile(
        (file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['木', '水', '火']),
        '键盘 Enter 再取消金',
      );
      await waitForTriggerState(trigger, { count: 3, summary: '木、水、火' });
      assert.equal(await filter.evaluate((element) => document.activeElement === element), true);
      assert.equal(await menu.locator('[data-testid="table-enum-option"][data-value="金"]').getAttribute('aria-selected'), 'false');
      // Esc：关闭菜单并把焦点还给 trigger。
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 3000 });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.equal(await trigger.evaluate((element) => document.activeElement === element), true, 'Esc 后焦点应回到 trigger');
      // 重新打开并强制聚焦 option 后按 Esc：document 兜底也应关闭并还焦 trigger。
      await trigger.click();
      await menu.waitFor({ timeout: 5000 });
      const filter2 = menu.locator('[data-testid="table-multi-enum-filter"]');
      await waitFor(async () => filter2.evaluate((element) => document.activeElement === element), '再次打开自动聚焦 filter', 4000);
      await menu.locator('[data-testid="table-enum-option"][data-value="木"]').focus();
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 3000 });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.equal(await trigger.evaluate((element) => document.activeElement === element), true, '强制聚焦 option 时 Esc 后焦点也应回到 trigger');
      // Tab（filter 聚焦时）：关闭菜单并归还焦点，不把 option 纳入 Tab 顺序。
      await trigger.click();
      await menu.waitFor({ timeout: 5000 });
      const filter3 = menu.locator('[data-testid="table-multi-enum-filter"]');
      await waitFor(async () => filter3.evaluate((element) => document.activeElement === element), '第三次打开自动聚焦 filter', 4000);
      await page.keyboard.press('Tab');
      await menu.waitFor({ state: 'detached', timeout: 3000 });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      const focusInfo = await page.evaluate(() => {
        const active = document.activeElement;
        return {
          filterFocused: Boolean(active && active.getAttribute('data-testid') === 'table-multi-enum-filter'),
          optionFocused: Boolean(active && active.getAttribute('data-testid') === 'table-enum-option'),
        };
      });
      assert.equal(focusInfo.filterFocused, false, 'Tab 后焦点不应留在 filter');
      assert.equal(focusInfo.optionFocused, false, 'Tab 后焦点不应落入 option');
      // 键盘用例不改变最终值（仍为 ['木','水','火']）。
      const after = await waitForFile(
        (file) => JSON.stringify(fieldValue(file, '选择验证', '样本甲', '内联多选')) === JSON.stringify(['木', '水', '火']),
        '键盘用例后值保持木水 火',
      );
      assert.deepEqual(fieldValue(after, '选择验证', '样本甲', '内联多选'), ['木', '水', '火']);
    });

    await check('单选单元格（引用与内联）：从表格菜单切换并写回；内联菜单只含选项', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="选择验证"]').first();
      // 引用单选：样本甲 当前 铜矿石 → 木材。
      const refCell = table.locator('[data-testid="table-cell"][data-row="样本甲"][data-col="引用单选"]');
      const refInput = refCell.locator('[data-testid="table-enum-input"]');
      assert.equal(await refInput.inputValue(), '铜矿石');
      await refInput.click();
      const refMenu = page.locator('[data-testid="table-enum-menu"]');
      await refMenu.waitFor({ timeout: 5000 });
      assert.equal(await refMenu.getAttribute('data-source'), 'reference');
      await refMenu.locator('[data-testid="table-enum-option"][data-value="木材"]').click();
      await waitForFile((file) => fieldValue(file, '选择验证', '样本甲', '引用单选') === '木材', '表格引用单选写入木材');
      assert.equal(await refInput.inputValue(), '木材');

      // 内联单选：样本甲 当前 蓝 → 绿。
      const inlineCell = table.locator('[data-testid="table-cell"][data-row="样本甲"][data-col="内联单选"]');
      const inlineInput = inlineCell.locator('[data-testid="table-enum-input"]');
      assert.equal(await inlineInput.inputValue(), '蓝');
      await inlineInput.click();
      const inlineMenu = page.locator('[data-testid="table-enum-menu"]');
      await inlineMenu.waitFor({ timeout: 5000 });
      assert.equal(await inlineMenu.getAttribute('data-source'), 'inline');
      assert.deepEqual(
        await inlineMenu.locator('[data-testid="table-enum-option"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value'))),
        ['红', '绿', '蓝'],
      );
      await inlineMenu.locator('[data-testid="table-enum-option"][data-value="绿"]').click();
      await waitForFile((file) => fieldValue(file, '选择验证', '样本甲', '内联单选') === '绿', '表格内联单选写入绿');
      assert.equal(await inlineInput.inputValue(), '绿');
      // 内联未知文本不提交、回退当前值。
      await inlineInput.fill('未知值');
      await inlineInput.press('Enter');
      await page.waitForTimeout(250);
      assert.equal(await inlineInput.inputValue(), '绿');
      const file = await waitForFile((value) => fieldValue(value, '选择验证', '样本甲', '内联单选') === '绿', '异常输入未写回');
      assert.deepEqual(schemaField(file, '选择验证', '内联单选').options, ['红', '绿', '蓝']);
    });
  });

  /* 设置面板：改名链路 + 多选→单选保护。 */
  await section('设置面板：选项改名迁移 / 字段同时改名 / 多选→单选保护', async () => {
    await check('连续改名 红→红二→红三 同时把字段「内联单选」改名为「内联单选新」保存：既有元素值跟随迁移，另一字段同名选项不动', async () => {
      await openTypeFromRail('选择验证');
      // 打开设置：可通过检查器选中「样本乙」后用侧栏齿轮；若画布表格遮挡也无妨。
      await openSettings();
      let row = await expandSettingsRow('内联单选');
      // 字段改名：field-name-input 修改后失焦/回车提交。
      const nameInput = row.locator('[data-testid="field-name-input"]');
      await nameInput.fill('内联单选新');
      // 改名是即时 onChange：旧行 data-field-name 立即失效，不能再用旧 row 定位 blur；用键盘 Tab 失焦。
      await page.keyboard.press('Tab');
      await page.waitForTimeout(180);
      // 字段行 testid 的 data-field-name 可能已是新名字；后续用新名字重新定位。
      row = await expandSettingsRow('内联单选新');
      assert.ok((await row.locator('[data-testid="config-enum-option-input"]').first().inputValue()) === '红');
      // 连续改名：第一次输入「红二」，第二次基于已重命名的行输入「红三」。
      let firstOption = row.locator('[data-testid="config-enum-option-input"]').first();
      await firstOption.click();
      await firstOption.fill('红二');
      await firstOption.blur().catch(() => undefined);
      await page.waitForTimeout(220);
      firstOption = row.locator('[data-testid="config-enum-option-input"]').first();
      assert.equal(await firstOption.inputValue(), '红二', '第一次改名列应显示红二');
      await firstOption.click();
      await firstOption.fill('红三');
      await firstOption.blur().catch(() => undefined);
      await page.waitForTimeout(220);
      firstOption = row.locator('[data-testid="config-enum-option-input"]').first();
      assert.equal(await firstOption.inputValue(), '红三', '连续改名列应显示红三');
      assert.equal(await row.locator('[data-testid="config-enum-default"]').inputValue(), '红三', '默认值随连续改名迁移');
      // 保存并等待写回。
      await saveSettingsAndWait();
      const file = await waitForFile(
        (value) => schemaField(value, '选择验证', '内联单选新')?.options?.[0] === '红三',
        '设置保存后字段改名 + 连续选项改名写回 schema',
      );
      const renamed = schemaField(file, '选择验证', '内联单选新');
      assert.deepEqual(renamed.options, ['红三', '绿', '蓝']);
      assert.equal(renamed.default, '红三');
      assert.equal(renamed.source, 'inline');
      assert.equal(schemaField(file, '选择验证', '内联单选'), null, '旧字段名不应残留');
      // 已有元素值：样本乙/样本丙原为「红」→「红三」；样本甲原为「绿」保持不变。
      assert.equal(fieldValue(file, '选择验证', '样本乙', '内联单选新'), '红三', '样本乙的选择值应跟随改名迁移');
      assert.equal(fieldValue(file, '选择验证', '样本丙', '内联单选新'), '红三', '样本丙的选择值应跟随改名迁移');
      assert.equal(fieldValue(file, '选择验证', '样本甲', '内联单选新'), '绿', '样本甲未选中被改名项，应保持绿');
      assert.equal(Object.prototype.hasOwnProperty.call(file.types['选择验证']['样本乙'], '内联单选'), false, '旧字段值不应残留');
      // 另一同名字段未编辑：选项与元素值都不受影响。
      assert.deepEqual(schemaField(file, '选择验证', '同项另一字段').options, ['红', '绿', '蓝']);
      assert.equal(schemaField(file, '选择验证', '同项另一字段').default, '红');
      assert.equal(fieldValue(file, '选择验证', '样本乙', '同项另一字段'), '红');
      // 表格/侧栏重渲染后，内联单选列仍可用（按新字段名）；样本乙的值显示红三。
      const table = page.locator('[data-testid="loom-table"][data-table-type="选择验证"]').first();
      const rowB = table.locator('[data-testid="table-cell"][data-row="样本乙"][data-col="内联单选新"]');
      await waitFor(async () => (await rowB.count()) === 1, '表格列按新字段名重渲染', 5000);
      assert.equal(await rowB.locator('[data-testid="table-enum-input"]').inputValue(), '红三');
    });

    await check('多选→单选保护：元素已有多个选中值时，设置面板开关被阻止并显示错误，值不丢；取消不改存档', async () => {
      assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 0);
      await openSettings();
      // 样本甲 的内联多选当前有多个选中项（表格测试后为 ['木','水','火']）。
      const before = JSON.stringify(await storedFile());
      const row = await expandSettingsRow('内联多选');
      const multipleSwitch = row.locator('[data-testid="config-enum-multiple"]');
      assert.equal(await multipleSwitch.getAttribute('aria-checked'), 'true');
      await multipleSwitch.click();
      const error = row.locator('[data-testid="config-enum-multiple-error"]');
      await error.waitFor({ timeout: 3000 });
      assert.match(await error.innerText(), /已有 \d+ 个元素选择了多个选项，不能改为单选/);
      assert.equal(await multipleSwitch.getAttribute('aria-checked'), 'true', '被阻止后仍保持多选');
      assert.equal(await row.locator('[data-testid="config-enum-config"]').getAttribute('data-multiple'), 'true');
      const defaultRoot = row.locator('[data-testid="config-enum-default"]');
      assert.equal(await defaultRoot.getAttribute('data-multiple'), 'true', '默认值控件仍为多选复选组');
      // 取消设置：不保存，存档保持原样。
      await page.locator('[data-testid="settings-cancel"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      await page.waitForTimeout(200);
      assert.equal(JSON.stringify(await storedFile()), before, '取消设置不得改动存档');
      const file = await storedFile();
      assert.deepEqual(fieldValue(file, '选择验证', '样本甲', '内联多选'), ['木', '水', '火']);
      assert.equal(schemaField(file, '选择验证', '内联多选').multiple, true);
    });

    await check('设置面板中禁用选项删除保护：删除被元素使用的选项被阻止并显示 option-error；保存不改存档', async () => {
      await openSettings();
      const row = await expandSettingsRow('内联多选');
      const firstInput = row.locator('[data-testid="config-enum-option-input"]').first();
      assert.equal(await firstInput.inputValue(), '金');
      await row.locator('[data-testid="config-enum-option-remove"]').first().click();
      const error = row.locator('[data-testid="config-enum-option-error"]');
      await error.waitFor({ timeout: 3000 });
      assert.match(await error.innerText(), /选项「金」仍被 \d+ 个元素使用，不能删除/);
      assert.deepEqual(
        await row.locator('[data-testid="config-enum-option-input"]').evaluateAll((elements) => elements.map((element) => element.value)),
        ['金', '木', '水', '火'],
        '被阻止删除的选项必须保留',
      );
      await page.locator('[data-testid="settings-cancel"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
    });

    await check('设置面板选项排序与删除（未使用项）：上移第二项、删除未使用项并保存，schema.options 顺序写回且已有值与默认值不丢', async () => {
      await openSettings();
      const row = await expandSettingsRow('内联单选新');
      const optionInputs = () => row.locator('[data-testid="config-enum-option-input"]');
      assert.deepEqual(await optionInputs().evaluateAll((elements) => elements.map((element) => element.value)), ['红三', '绿', '蓝']);
      // 上移第二项「绿」到首位；仍失焦提交。
      await row.locator('[data-testid="config-enum-option-move-up"]').nth(1).click();
      await page.waitForTimeout(150);
      assert.deepEqual(await optionInputs().evaluateAll((elements) => elements.map((element) => element.value)), ['绿', '红三', '蓝']);
      // 删除未被任何元素 / 默认值使用的「蓝」。
      await row.locator('[data-testid="config-enum-option-remove"]').nth(2).click();
      await page.waitForTimeout(150);
      assert.deepEqual(await optionInputs().evaluateAll((elements) => elements.map((element) => element.value)), ['绿', '红三']);
      assert.equal(await row.locator('[data-testid="config-enum-default"]').inputValue(), '红三', '删除未使用项不应改变默认值');
      assert.equal(await row.locator('[data-testid="config-enum-option-error"]').count(), 0, '删除未使用项不应报错');
      await saveSettingsAndWait();
      const file = await waitForFile(
        (value) => {
          const spec = schemaField(value, '选择验证', '内联单选新');
          return spec && JSON.stringify(spec.options) === JSON.stringify(['绿', '红三']);
        },
        '选项排序与删除写回 schema',
      );
      const spec = schemaField(file, '选择验证', '内联单选新');
      assert.deepEqual(spec.options, ['绿', '红三']);
      assert.equal(spec.default, '红三');
      assert.equal(fieldValue(file, '选择验证', '样本甲', '内联单选新'), '绿', '已有元素值不因选项排序改变');
      assert.equal(fieldValue(file, '选择验证', '样本乙', '内联单选新'), '红三', '已有元素值不因删除未使用项丢失');
      assert.equal(fieldValue(file, '选择验证', '样本丙', '内联单选新'), '红三');
      // 另一同名字段仍独立保持原始选项列表。
      assert.deepEqual(schemaField(file, '选择验证', '同项另一字段').options, ['红', '绿', '蓝']);
    });

    await check('设置面板重复选项名：即时 option-error；点保存被阻止且面板不关闭、输入保留、存档不变；改为唯一名后 Enter 保持焦点并可保存迁移', async () => {
      await openTypeFromRail('选择验证');
      await openSettings();
      let row = await expandSettingsRow('同项另一字段');
      const inputs = () => row.locator('[data-testid="config-enum-option-input"]');
      assert.deepEqual(await inputs().evaluateAll((elements) => elements.map((element) => element.value)), ['红', '绿', '蓝']);
      const before = JSON.stringify(await storedFile());
      const first = inputs().first();
      await first.fill('绿');
      const optionError = row.locator('[data-testid="config-enum-option-error"]');
      await optionError.waitFor({ timeout: 3000 });
      assert.match(await optionError.innerText(), /选项「绿」已存在/);
      assert.equal(await first.inputValue(), '绿', '非法输入不得被静默回退');
      // 直接点保存：必须被阻止、面板仍在、settings-error 显示原因、非法输入保留、存档未变。
      await page.locator('[data-testid="settings-save"]').click();
      const settingsError = page.locator('[data-testid="settings-error"]');
      await settingsError.waitFor({ timeout: 3000 });
      assert.match(await settingsError.innerText(), /选项「绿」已存在/);
      assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 1, '校验失败时设置面板不得关闭');
      assert.equal(await page.locator('[data-testid="config-enum-option-input"]').first().inputValue(), '绿', '被阻止保存后非法输入仍保留供修正');
      assert.equal(JSON.stringify(await storedFile()), before, '被阻止保存不得改动存档');
      // 改为唯一合法名「青」：错误清除；Enter 提交后仍停留在该输入框。
      await page.locator('[data-testid="config-enum-option-input"]').first().fill('青');
      await waitFor(
        async () =>
          (await page.locator('[data-testid="config-enum-option-error"]').count()) === 0 &&
          (await page.locator('[data-testid="settings-error"]').count()) === 0,
        '修正唯一选项名后错误清除',
        3000,
      );
      await page.locator('[data-testid="config-enum-option-input"]').first().press('Enter');
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator('[data-testid="config-enum-option-input"]').first().evaluate((element) => document.activeElement === element),
        true,
        '选项输入 Enter 提交后应保持焦点而不是 blur 到 body',
      );

      // 同一草稿内再新建一个内联字段，覆盖「清空文字不隐式删除 / 清空后点别行垃圾桶不误删」。
      await addFieldInSettings('清空删除验证', 'enum');
      row = await expandSettingsRow('清空删除验证');
      await row.locator('[data-testid="config-enum-source-inline"]').click();
      await page.waitForTimeout(120);
      await addInlineOptions(row, 'config-enum-', ['A', 'B', 'C']);
      const options = () => row.locator('[data-testid="config-enum-option-input"]');
      const values = async () => options().evaluateAll((elements) => elements.map((element) => element.value));
      assert.deepEqual(await values(), ['A', 'B', 'C']);
      // 清空 B 后失焦：只恢复原值，不删除、不报错。
      await options().nth(1).fill('');
      await options().nth(1).blur();
      await page.waitForTimeout(150);
      assert.deepEqual(await values(), ['A', 'B', 'C'], '清空文字后失焦应恢复原值，不能隐式删除');
      assert.equal(await row.locator('[data-testid="config-enum-option-error"]').count(), 0);
      // 清空 B 后直接点击 C 行垃圾桶：B 恢复、只删除 C，不得连删。
      await options().nth(1).fill('');
      await row.locator('[data-testid="config-enum-option-remove"]').nth(2).click();
      await waitFor(async () => JSON.stringify(await values()) === JSON.stringify(['A', 'B']), '清空 B 后点 C 垃圾桶只删除 C', 3000);
      assert.equal(await row.locator('[data-testid="config-enum-option-error"]').count(), 0);
      // 补回 C，再清空 B 后点 B 行垃圾桶：只删除 B，C 保留。
      await row.locator('[data-testid="config-enum-option-add"]').click();
      const lastInput = options().last();
      await lastInput.fill('C');
      await lastInput.blur();
      await page.waitForTimeout(120);
      assert.deepEqual(await values(), ['A', 'B', 'C']);
      await options().nth(1).fill('');
      await row.locator('[data-testid="config-enum-option-remove"]').nth(1).click();
      await waitFor(async () => JSON.stringify(await values()) === JSON.stringify(['A', 'C']), '清空 B 后点 B 垃圾桶只删除 B 并保留 C', 3000);
      assert.equal(await row.locator('[data-testid="config-enum-option-error"]').count(), 0);
      // 保存并核对：新字段 options ['A','C']；「同项另一字段」首项改名迁移默认值与所有元素值（红→青）。
      await saveSettingsAndWait();
      const file = await waitForFile(
        (value) =>
          JSON.stringify(schemaField(value, '选择验证', '清空删除验证')?.options) === JSON.stringify(['A', 'C']) &&
          JSON.stringify(schemaField(value, '选择验证', '同项另一字段')?.options) === JSON.stringify(['青', '绿', '蓝']),
        '重复名校验修正与清空删除用例保存写回',
      );
      const fieldAfter = schemaField(file, '选择验证', '同项另一字段');
      assert.equal(fieldAfter.default, '青');
      for (const element of ['样本甲', '样本乙', '样本丙']) {
        assert.equal(fieldValue(file, '选择验证', element, '同项另一字段'), '青', `${element} 的原值红应随选项改名迁移到青`);
        assert.equal(fieldValue(file, '选择验证', element, '清空删除验证'), '', '新增字段默认值为空');
      }
      assert.equal(schemaField(file, '选择验证', '清空删除验证').source, 'inline');
      assert.deepEqual(schemaField(file, '选择验证', '清空删除验证').options, ['A', 'C']);
    });

    await check('设置面板覆盖值取消后重开：未保存的 A→C 改名提示必须随取消覆盖/重新启用清除，保存后元素映射值保持 {K:A}', async () => {
      await openTypeFromRail('选择验证');
      await openSettings();
      // 新建内联键字典字段「覆盖字典」：key K/K2；基础值 inline ['A','C'] 默认 A；K 的覆盖值 inline ['A','B'] 默认 A；字典默认 K:A、K2:C。
      await addFieldInSettings('覆盖字典', 'dict');
      let row = await expandSettingsRow('覆盖字典');
      await row.locator('[data-testid="config-dict-key-enum"]').click();
      await page.waitForTimeout(100);
      await row.locator('[data-testid="config-dict-key-source-inline"]').click();
      await page.waitForTimeout(100);
      await addInlineOptions(row, 'config-dict-key-', ['K', 'K2']);
      await row.locator('[data-testid="config-dict-value-type"]').selectOption('enum');
      await page.waitForTimeout(150);
      await row.locator('[data-testid="dict-value-config-enum-source-inline"]').click();
      await page.waitForTimeout(120);
      await addInlineOptions(row, 'dict-value-config-enum-', ['A', 'C']);
      await row.locator('[data-testid="dict-value-config-enum-default"]').selectOption('A');
      // 为 K 启用覆盖值：复制基础 inline 配置。
      await row.locator('[data-testid="dict-override-toggle"][data-key="K"]').check();
      const overrideInputs = row.locator('[data-testid^="dict-override-0-config-enum-option-input"]');
      await overrideInputs.first().waitFor({ timeout: 4000 });
      assert.deepEqual(await overrideInputs.evaluateAll((elements) => elements.map((element) => element.value)), ['A', 'C']);
      // 覆盖值把 C 改名为 B（只改覆盖槽位）。
      await overrideInputs.nth(1).fill('B');
      await overrideInputs.nth(1).blur().catch(() => undefined);
      await waitFor(
        async () =>
          JSON.stringify(await overrideInputs.evaluateAll((elements) => elements.map((element) => element.value))) ===
          JSON.stringify(['A', 'B']),
        '覆盖值官方选项改名 A,B',
        4000,
      );
      assert.equal(await row.locator('[data-testid="dict-override-0-config-enum-default"]').inputValue(), 'A');
      // 字典默认行 K → A、K2 → C（K2 与基础默认 A 不同，用于验证重置只影响被取消覆盖的 K）。
      await row.locator('[data-testid="dict-default-add"]').click();
      await waitFor(async () => (await row.locator('[data-testid="dict-default-row"]').count()) === 1, '添加第一个字典默认行 K', 4000);
      await row.locator('[data-testid="dict-default-add"]').click();
      await waitFor(async () => (await row.locator('[data-testid="dict-default-row"]').count()) === 2, '添加第二个字典默认行 K2', 4000);
      const rowK = row.locator('[data-testid="dict-default-row"][data-key="K"]');
      const rowK2 = row.locator('[data-testid="dict-default-row"][data-key="K2"]');
      await rowK.waitFor({ timeout: 3000 });
      await rowK2.waitFor({ timeout: 3000 });
      const valueK = rowK.locator('[data-testid="dict-default-value"]');
      if ((await valueK.inputValue()) !== 'A') await valueK.selectOption('A');
      const valueK2 = rowK2.locator('[data-testid="dict-default-value"]');
      await valueK2.selectOption('C');
      await saveSettingsAndWait();
      let file = await waitForFile(
        (value) => Boolean(schemaField(value, '选择验证', '覆盖字典')),
        '覆盖字典字段保存',
      );
      let dictSpec = schemaField(file, '选择验证', '覆盖字典');
      assert.deepEqual(dictSpec.key.options, ['K', 'K2']);
      assert.deepEqual(dictSpec.value.options, ['A', 'C']);
      assert.deepEqual(dictSpec.valueByKey.K.options, ['A', 'B']);
      assert.equal(dictSpec.valueByKey.K.default, 'A');
      assert.deepEqual(dictSpec.default, { K: 'A', K2: 'C' });
      for (const element of ['样本甲', '样本乙', '样本丙']) {
        assert.deepEqual(fieldValue(file, '选择验证', element, '覆盖字典'), { K: 'A', K2: 'C' }, `${element} 初始映射值应为 K:A、K2:C`);
      }

      // 重开设置：把 K 的覆盖选项 A 改名为 C（仅草稿 hint），随后取消覆盖、重新启用覆盖，再保存。
      await openSettings();
      row = await expandSettingsRow('覆盖字典');
      const override2 = row.locator('[data-testid="dict-override-0-config-enum-option-input"]');
      await override2.first().fill('C');
      await override2.first().blur().catch(() => undefined);
      await waitFor(
        async () =>
          JSON.stringify(await override2.evaluateAll((elements) => elements.map((element) => element.value))) ===
          JSON.stringify(['C', 'B']),
        '草稿中覆盖选项 A→C',
        4000,
      );
      const toggle = row.locator('[data-testid="dict-override-toggle"][data-key="K"]');
      await toggle.uncheck();
      await waitFor(
        async () => (await row.locator('[data-testid^="dict-override-0-config-enum-option-input"]').count()) === 0,
        '取消覆盖后覆盖配置卸载',
        4000,
      );
      await toggle.check();
      const overrideAfter = row.locator('[data-testid="dict-override-0-config-enum-option-input"]');
      await overrideAfter.first().waitFor({ timeout: 4000 });
      assert.deepEqual(
        await overrideAfter.evaluateAll((elements) => elements.map((element) => element.value)),
        ['A', 'C'],
        '重新启用覆盖应重新复制基础选项 [A,C]，不保留草稿改名',
      );
      assert.equal(await row.locator('[data-testid="dict-override-0-config-enum-default"]').inputValue(), 'A');
      assert.equal(await row.locator('[data-testid="config-enum-option-error"]').count(), 0);
      // 相邻键 K2 的默认行必须仍为 C（只重置被取消覆盖的 K 行）。
      assert.equal(await row.locator('[data-testid="dict-default-row"][data-key="K"] [data-testid="dict-default-value"]').inputValue(), 'A');
      assert.equal(await row.locator('[data-testid="dict-default-row"][data-key="K2"] [data-testid="dict-default-value"]').inputValue(), 'C', 'K2 的默认行不得被覆盖取消/重启重置');
      await saveSettingsAndWait();
      await waitFor(
        async () => {
          const current = await storedFile();
          const spec = schemaField(current, '选择验证', '覆盖字典');
          return spec && JSON.stringify(spec.valueByKey?.K?.options) === JSON.stringify(['A', 'C']);
        },
        '覆盖配置重置后保存写回',
        6000,
      );
      file = await storedFile();
      dictSpec = schemaField(file, '选择验证', '覆盖字典');
      assert.deepEqual(dictSpec.value.options, ['A', 'C']);
      assert.deepEqual(dictSpec.valueByKey.K.options, ['A', 'C']);
      assert.equal(dictSpec.valueByKey.K.default, 'A');
      assert.deepEqual(dictSpec.default, { K: 'A', K2: 'C' }, '只重置被取消覆盖的 K，相邻键 K2 的默认 C 必须保留');
      // 旧缺陷：未清除 A→C hint 会把元素映射值误迁为 C；正确结果必须保持 A。
      for (const element of ['样本甲', '样本乙', '样本丙']) {
        assert.deepEqual(
          fieldValue(file, '选择验证', element, '覆盖字典'),
          { K: 'A', K2: 'C' },
          `${element} 的映射值在取消/重启覆盖后必须保持 K:A、K2:C，不得残留草稿改名`,
        );
      }
    });
  });

  /* 示例工程：内联分类操作、分类字段锁定与表格示例值。 */
  await section('示例工程：内联资源分类与选择字段', async () => {
    await check('载入示例工程：无独立分类枚举类型，资源分类来自字段 options；物品.特性 值正确', async () => {
      await page.locator('.topbar-anchor-more > button').click();
      await page.locator('.topbar-menu-from-left').waitFor({ timeout: 5000 });
      await page.getByRole('menuitem', { name: /打开示例文件/ }).click();
      await page.locator('[data-testid="element-card"]').first().waitFor({ timeout: 10000 });
      await waitFor(async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例', '示例工程标题', 8000);
      const file = await waitForFile(
        (value) => value?.name === '精密装配 · 示例' && Boolean(value.types?.['科技']),
        '示例工程 v3 存档',
      );
      assert.deepEqual(Object.keys(file.types), ['物品', '配方', '建筑', '科技']);
      for (const name of ['物品类型', '配方类型', '建筑类型', '类型']) {
        assert.equal(Object.prototype.hasOwnProperty.call(file.types, name), false, `不得有独立分类类型「${name}」`);
      }
      assert.equal(file.editor.version, 3);
      const itemKind = schemaField(file, '物品', '类型');
      assert.equal(itemKind.source, 'inline');
      assert.equal(itemKind.multiple, false);
      assert.deepEqual(itemKind.options, ['矿物', '金属', '零件', '产品']);
      const trait = schemaField(file, '物品', '特性');
      assert.equal(trait.source, 'inline');
      assert.equal(trait.multiple, true);
      assert.deepEqual(fieldValue(file, '物品', '铁矿石', '特性'), ['基础材料', '可堆叠', '可熔炼']);
      assert.equal(fieldValue(file, '物品', '铁矿石', '类型'), '矿物');
      assert.deepEqual(fieldValue(file, '科技', '基础冶炼', '解锁建筑'), ['采矿机', '熔炼炉', '拉丝机', '高炉']);
      assert.deepEqual(fieldValue(file, '科技', '精密装配', '解锁建筑'), ['组装机', '蚀刻机', '装配中心']);
      assert.equal(schemaField(file, '配方', '生产建筑').source, 'reference');
      assert.equal(schemaField(file, '科技', '解锁建筑').multiple, true);
      const recipeFields = file.editor.schema['配方'].fields.map((field) => field.name);
      assert.deepEqual(recipeFields, ['类型', '生产建筑', '每批耗时', '原料', '产物', '优先级', '所需科技']);
      const matrix = file.editor.sheets.find((sheet) => sheet.name === '配方矩阵')?.tables?.[0];
      assert.deepEqual(matrix?.columnOrder, recipeFields, '配方矩阵表列顺序应跟随新字段');
    });

    await check('预置类型字段与自建类型一致：分类字段可改来源/多选，名称、类型、删除按钮和选项均可编辑，无大类锁定', async () => {
      await openTypeFromRail('物品');
      await page.locator('[data-testid="sidebar-settings"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      const row = await expandSettingsRow('类型');
      assert.equal(await row.getAttribute('data-category-field'), null, '不再标记内置分类字段');
      assert.equal(await row.getAttribute('data-category-locked'), null, '不再有分类字段锁定态');
      const cfg = row.locator('[data-testid="config-enum-config"]');
      assert.equal(await cfg.getAttribute('data-source'), 'inline');
      assert.equal(await cfg.getAttribute('data-multiple'), 'false');
      assert.equal(await cfg.getAttribute('data-category-locked'), 'false');
      const refBtn = row.locator('[data-testid="config-enum-source-reference"]');
      const inlineBtn = row.locator('[data-testid="config-enum-source-inline"]');
      assert.equal(await refBtn.isDisabled(), false, '预置类型的字段可切换来源');
      assert.equal(await inlineBtn.isDisabled(), false, '来源按钮不再按内置身份锁定');
      assert.equal(await inlineBtn.getAttribute('aria-pressed'), 'true');
      const multipleSwitch = row.locator('[data-testid="config-enum-multiple"]');
      assert.equal(await multipleSwitch.isDisabled(), false, '预置类型的字段可改多选');
      assert.equal(await multipleSwitch.getAttribute('aria-checked'), 'false');
      assert.ok((await row.locator('[data-testid="config-enum-mode-hint"]').innerText()).includes('单选：只能选择一个选项'));
      for (const absent of ['config-enum-target', 'config-enum-auto-extend', 'config-enum-allow-cycle', 'config-enum-direction-row', 'config-enum-direction', 'config-enum-direction-out', 'config-enum-direction-in']) {
        assert.equal(await row.locator(`[data-testid="${absent}"]`).count(), 0, `inline 字段不渲染引用类配置 ${absent}`);
      }
      // 预置字段与普通字段一样可改名、改类型、删除。
      assert.equal(await row.locator('[data-testid="field-name-input"]').isDisabled(), false);
      assert.equal(await row.locator('[data-testid="field-type-select"]').isDisabled(), false);
      assert.equal(await row.locator('[data-testid="field-delete"]').isDisabled(), false);
      // options 可编辑：现有行 4 项。
      assert.deepEqual(
        await row.locator('[data-testid="config-enum-option-input"]').evaluateAll((elements) => elements.map((element) => element.value)),
        ['矿物', '金属', '零件', '产品'],
      );
      assert.equal(await row.locator('[data-testid="config-enum-option-add"]').isDisabled(), false);
      assert.equal(await row.locator('[data-testid="config-enum-default"]').isDisabled(), false);
      await page.locator('[data-testid="settings-cancel"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
    });

    await check('Rail 分类新增：写入分类字段 options；新元素自动预设当前分类；侧栏改名同步元素值与 options', async () => {
      // 收起侧栏到常驻按钮，再展开「物品」资源库。
      if (await page.locator('[data-testid="rail-back"]').count()) {
        await page.locator('[data-testid="rail-back"]').click();
        await page.waitForTimeout(120);
      }
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await page.locator('[data-testid="rail-subcategory"]').first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);
      assert.deepEqual(await railSubcategoryKeys(), ['矿物', '金属', '零件', '产品']);
      // 新增小类：自动名「新小类」并追加到 options，成为当前分类。
      await page.locator('[data-testid="rail-new-subcategory"]').click();
      await waitFor(async () => (await railSubcategoryKeys()).includes('新小类'), 'Rail 出现新小类', 5000);
      let file = await waitForFile(
        (value) => schemaField(value, '物品', '类型').options.includes('新小类'),
        '新小类写入 物品类型.options',
      );
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属', '零件', '产品', '新小类']);
      assert.deepEqual(Object.keys(file.types), ['物品', '配方', '建筑', '科技'], '新增小类不得创建独立枚举类型');
      // 新建元素：自动预设当前小类「新小类」。
      await addAndRenameElement('物品', '分类样本');
      file = await waitForFile(
        (value) => fieldValue(value, '物品', '分类样本', '类型') === '新小类',
        '新元素预设当前小类',
      );
      assert.equal(fieldValue(file, '物品', '分类样本', '类型'), '新小类');
      // 通过侧栏头部改名「新小类」→「测试分类」：选项与已有元素值同步迁移。
      await page.locator('[data-testid="sidebar-subcategory-edit"]').click();
      const renameInput = page.locator('[data-testid="sidebar-subcategory-input"]');
      await renameInput.waitFor({ timeout: 3000 });
      await renameInput.fill('测试分类');
      await renameInput.press('Enter');
      await waitFor(async () => (await page.locator('[data-testid="sidebar-subcategory-input"]').count()) === 0, '退出小类改名编辑', 4000);
      file = await waitForFile(
        (value) =>
          schemaField(value, '物品', '类型').options.includes('测试分类') &&
          fieldValue(value, '物品', '分类样本', '类型') === '测试分类' &&
          !schemaField(value, '物品', '类型').options.includes('新小类'),
        '小类改名写回 options 且同步元素值',
      );
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属', '零件', '产品', '测试分类']);
      assert.deepEqual(await railSubcategoryKeys(), ['矿物', '金属', '零件', '产品', '测试分类']);
      // 其它资源字段与元素值不受影响。
      assert.equal(fieldValue(file, '物品', '铁矿石', '类型'), '矿物');
      assert.deepEqual(fieldValue(file, '物品', '分类样本', '特性'), []);
    });

    await check('Rail 分类删除保护：已使用小类删除被拒并提示；空小类可删除；分类不改动其他字段', async () => {
      // 已使用的「测试分类」：从侧栏头部删除，应提示仍被引用且保留。
      const toastBefore = await page.locator('.toast-message').allInnerTexts().catch(() => []);
      await page.locator('[data-testid="sidebar-subcategory-delete"]').click();
      const toast = await waitFor(async () => {
        const texts = await page.locator('.toast-message').allInnerTexts();
        const fresh = texts.filter((text) => !toastBefore.includes(text));
        return fresh.find((text) => text.includes('仍被')) ?? null;
      }, '删除被使用小类的提示', 6000);
      assert.ok(toast.includes('引用') || toast.includes('仍被'), `提示应说明仍被引用，实际：${toast}`);
      let file = await waitForFile(
        (value) => schemaField(value, '物品', '类型').options.includes('测试分类'),
        '被拒后小类仍存在',
      );
      assert.equal(fieldValue(file, '物品', '分类样本', '类型'), '测试分类', '被拒后元素分类值保持不变');
      // 新增一个未使用的空小类（自动名「新小类」再次可用），直接删除应成功并回到「未分类」key；
      // 此时物品的元素全部已分类，不渲染未分类条目，也不再自动打开设置。
      await page.locator('[data-testid="rail-new-subcategory"]').click();
      await waitFor(async () => (await railSubcategoryKeys()).includes('新小类'), 'Rail 出现第二个新小类', 5000);
      await waitForFile((value) => schemaField(value, '物品', '类型').options.includes('新小类'), '空小类写入 options');
      await page.locator('[data-testid="sidebar-subcategory-delete"]').click();
      await waitFor(async () => !(await railSubcategoryKeys()).includes('新小类'), '空小类从 Rail 消失', 5000);
      file = await waitForFile(
        (value) => !schemaField(value, '物品', '类型').options.includes('新小类'),
        '空小类从 options 删除',
      );
      assert.deepEqual(schemaField(file, '物品', '类型').options, ['矿物', '金属', '零件', '产品', '测试分类']);
      await waitFor(
        async () =>
          (await page.locator('[data-testid="settings-panel"]').count()) === 0 &&
          (await page.locator('[data-testid="sidebar"]').count()) === 1 &&
          (await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count()) === 0,
        '删除当前空小类后不打开设置且不渲染未分类条目',
        4000,
      );
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(),
        0,
        '删除当前小类后未分类条目不存在 → Rail 无高亮',
      );
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="config"]').count(),
        0,
        '不再渲染配置伪类',
      );
      assert.equal(await page.locator('[data-testid="sidebar-subcategory"]').count(), 0, '不按小类筛选时不显示小类头部');
      const totalItems = Object.keys(file.types['物品']).length;
      assert.equal(
        await page.locator('[data-testid="sidebar-item"]').count(),
        totalItems,
        'Sidebar 不按小类筛选，展示物品全部元素',
      );
    });

    await check('Rail 小类拖拽排序：顺序写回 物品类型.options，元素值与其它字段不变；不生成独立分类类型', async () => {
      const before = await storedFile();
      const subs = page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]');
      const keys = await subs.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-subcategory-key')));
      assert.deepEqual(keys, ['矿物', '金属', '零件', '产品', '测试分类']);
      const first = subs.nth(0);
      const last = subs.nth(keys.length - 1);
      const firstBox = await first.boundingBox();
      const lastBox = await last.boundingBox();
      assert.ok(firstBox && lastBox, '小类条目应可见');
      await page.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2 - 12, { steps: 3 });
      await page.waitForTimeout(80);
      await page.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + 6, { steps: 10 });
      await page.waitForTimeout(100);
      await page.mouse.up();
      const file = await waitForFile(
        (value) => schemaField(value, '物品', '类型').options[0] === '测试分类',
        '最后一个小类拖到最前并写回 options',
      );
      const expected = ['测试分类', '矿物', '金属', '零件', '产品'];
      assert.deepEqual(schemaField(file, '物品', '类型').options, expected);
      assert.deepEqual(await railSubcategoryKeys(), expected);
      // 元素值与其它字段/类型不变。
      assert.equal(fieldValue(file, '物品', '分类样本', '类型'), '测试分类');
      assert.equal(fieldValue(file, '物品', '铁矿石', '类型'), '矿物');
      assert.deepEqual(fieldValue(file, '物品', '铁矿石', '特性'), ['基础材料', '可堆叠', '可熔炼']);
      assert.deepEqual(fieldValue(file, '科技', '精密装配', '解锁建筑'), ['组装机', '蚀刻机', '装配中心']);
      assert.deepEqual(Object.keys(file.types), Object.keys(before.types));
      assert.deepEqual(Object.keys(file.types), ['物品', '配方', '建筑', '科技']);
      assert.equal(schemaField(file, '物品', '类型').source, 'inline');
      assert.equal(schemaField(file, '物品', '类型').multiple, false);
    });

    await check('示例物品表格：实际显示内联单选分类与内联多选摘要；多选菜单切换后仍显示新值并写回存档', async () => {
      // 新建 物品 表格（示例初始只有配方表）。
      if (await page.locator('[data-testid="rail-back"]').count()) {
        await page.locator('[data-testid="rail-back"]').click();
        await page.waitForTimeout(150);
      }
      // 点击画布空白处收起可能浮层；确保没有打开检查器遮住空白。
      const table = await rightClickCreateTable('物品');
      await table.waitFor({ timeout: 5000 });
      const cell = (row, col) => table.locator(`[data-testid="table-cell"][data-row="${row}"][data-col="${col}"]`);
      await waitFor(async () => (await cell('铁矿石', '特性').count()) === 1, '物品表出现 铁矿石/特性 单元格', 5000);
      const trigger = cell('铁矿石', '特性').locator('[data-testid="table-multi-enum-trigger"]');
      assert.equal(await trigger.getAttribute('data-source'), 'inline');
      assert.equal(await trigger.getAttribute('data-selected-count'), '3');
      assert.equal((await trigger.locator('.loom-table-multi-summary').innerText()).trim(), '基础材料、可堆叠、可熔炼');
      // 内联单选分类列直接显示值。
      const kindCell = cell('铁矿石', '类型');
      assert.equal(await kindCell.locator('[data-testid="table-enum-input"]').inputValue(), '矿物');
      // 打开多选菜单：选项为 物品.特性.options；切换「可导电」追加后摘要在单元格更新。
      await trigger.click();
      const menu = page.locator('[data-testid="table-multi-enum-menu"]');
      await menu.waitFor({ timeout: 5000 });
      assert.deepEqual(
        await menu.locator('[data-testid="table-enum-option"]').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-value'))),
        ['可堆叠', '可熔炼', '可导电', '基础材料'],
      );
      await menu.locator('[data-testid="table-enum-option"][data-value="可导电"]').click();
      let file = await waitForFile(
        (value) =>
          JSON.stringify(fieldValue(value, '物品', '铁矿石', '特性')) === JSON.stringify(['基础材料', '可堆叠', '可熔炼', '可导电']),
        '示例物品表追加特性可导电',
      );
      await waitForTriggerState(trigger, { count: 4, summary: '基础材料、可堆叠、可熔炼、可导电' });
      // 菜单仍打开；再次点击「可熔炼」取消，摘要与值更新。
      await menu.locator('[data-testid="table-enum-option"][data-value="可熔炼"]').click();
      file = await waitForFile(
        (value) =>
          JSON.stringify(fieldValue(value, '物品', '铁矿石', '特性')) === JSON.stringify(['基础材料', '可堆叠', '可导电']),
        '示例物品表取消可熔炼',
      );
      await waitForTriggerState(trigger, { count: 3, summary: '基础材料、可堆叠、可导电' });
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached', timeout: 3000 });
      // 分类列仍是内联选项，不因修改特性而变化。
      assert.equal(await kindCell.locator('[data-testid="table-enum-input"]').inputValue(), '矿物');
      assert.deepEqual(schemaField(file, '物品', '特性').options, ['可堆叠', '可熔炼', '可导电', '基础材料']);
      // 提交后的数据重新打开值不是默认值/空。
      assert.equal(fieldValue(file, '物品', '铁矿石', '特性').length, 3);
    });
  });

  await section('隐藏引用目标：Inspector 查看卡片改为左栏定位与右栏详情', async () => {
    const cardOf = (typeName, name) =>
      page.locator(`[data-testid="element-card"][data-element-type="${typeName}"][data-element-name="${name}"]`);
    const sidebarRowOf = (typeName, name) =>
      page.locator(`[data-testid="sidebar-item"][data-element-type="${typeName}"][data-element-name="${name}"]`);
    const inspectorName = () =>
      page.locator('[data-testid="inspector"] [data-testid="element-name"]').innerText();
    const sheetVisibleFile = (file, typeName, name, visible) => {
      const sheet = file.editor.sheets.find((item) => item.name === '配方图');
      if (!sheet || !Array.isArray(sheet.visible?.[typeName])) return false;
      return sheet.visible[typeName].includes(name) === visible;
    };

    await check('元素自身隐藏（目标已归类为生产设施）：不改显隐，左栏切到建筑并定位目标真实小类、清搜索、选中并滚动目标行，右栏显示目标详情且不弹设置', async () => {
      // 目标「装配中心」在示例里真实归类为「生产设施」（示例 6 行：熔炼炉/拉丝机/高炉/组装机/蚀刻机/装配中心）。
      // 先经侧栏在真实小类下新增 2 行，使其与基线「全部」7 行同理在矮窗口中必然溢出；再缩小窗口验证列表内部滚动定位。
      try {
        await openTypeFromRail('建筑');
        await selectResourceCategory('建筑', '生产设施');
        assert.deepEqual(
          await page.locator('[data-testid="sidebar-item"]').evaluateAll((elements) =>
            elements.map((element) => element.getAttribute('data-element-name')),
          ),
          ['熔炼炉', '拉丝机', '高炉', '组装机', '蚀刻机', '装配中心'],
          '示例建筑中生产设施真实小类顺序（装配中心在最后）',
        );
        await addAndRenameElement('建筑', '测试工位一');
        await addAndRenameElement('建筑', '测试工位二');
        const grownFile = await waitForFile(
          (file) =>
            fieldValue(file, '建筑', '测试工位一', '类型') === '生产设施' &&
            fieldValue(file, '建筑', '测试工位二', '类型') === '生产设施',
          '侧栏在真实小类生产设施下新增的工位归入生产设施',
        );
        assert.equal(fieldValue(grownFile, '建筑', '装配中心', '类型'), '生产设施', '目标装配中心真实归类为生产设施');
        // 选中引用它的配方（装配真实小类），之后保持检查器停在机械组件装配。
        await openTypeFromRail('配方');
        await selectResourceCategory('配方', '装配');
        await selectSidebarElement('配方', '机械组件装配');
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 560));
        await page.waitForTimeout(250);
        // 到目标类型「生产设施」小类隐藏最后一个示例目标「装配中心」（类型仍可见）。
        await openTypeFromRail('建筑');
        await selectResourceCategory('建筑', '生产设施');
        const overflow = await page.evaluate(() => {
          const list = document.querySelector('.sidebar-list');
          return {
            innerHeight: window.innerHeight,
            scrollHeight: list?.scrollHeight ?? 0,
            clientHeight: list?.clientHeight ?? 0,
          };
        });
        assert.ok(
          overflow.innerHeight <= 600 && overflow.scrollHeight > overflow.clientHeight + 20,
          `测试窗口应让左栏列表真实溢出：${JSON.stringify(overflow)}`,
        );
        const hiddenRow = sidebarRowOf('建筑', '装配中心');
        await hiddenRow.waitFor({ timeout: 5000 });
        await hiddenRow.locator('[data-testid="sidebar-toggle-visible"]').click();
        await waitFor(
          async () =>
            ((await hiddenRow.getAttribute('class')) ?? '').includes('is-hidden') &&
            (await cardOf('建筑', '装配中心').count()) === 0,
          '装配中心标记隐藏并从当前页画布移除',
          5000,
        );
        await waitForFile(
          (file) => sheetVisibleFile(file, '建筑', '装配中心', false),
          '装配中心元素级隐藏写回存档',
        );
        // 左栏同时用小类 + 搜索遮挡目标行；选中仍是引用它的可见配方。
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="采集设施"]').click();
        await waitFor(async () => (await page.locator('[data-testid="sidebar-item"]').count()) === 1, '小类筛选只留采集设施元素', 5000);
        await page.locator('[data-testid="sidebar-search"]').fill('采矿机');
        await waitFor(async () => (await hiddenRow.count()) === 0, '搜索与小类共同过滤掉装配中心行', 5000);
        assert.equal((await inspectorName()).trim(), '机械组件装配', '右栏仍是引用它的配方');
        const field = inspectorField('生产建筑');
        await field.waitFor({ timeout: 5000 });
        await field.locator('[data-testid="field-reveal"]').click();
        // 目标已归类为「生产设施」：左栏切到建筑、定位到目标真实小类并清搜索；不弹出设置，也不再回到旧的「全部」。
        await waitFor(
          async () =>
            (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '建筑' &&
            (await page.locator('[data-testid="sidebar-search"]').inputValue()) === '' &&
            (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '生产设施' &&
            (await page.locator('[data-testid="settings-panel"]').count()) === 0,
          '左栏定位到建筑 / 生产设施并清空搜索（定位到真实小类不打开设置）',
          5000,
        );
        await waitFor(
          async () =>
            (await hiddenRow.count()) === 1 &&
            ((await hiddenRow.getAttribute('class')) ?? '').includes('is-selected') &&
            (await page.evaluate(() => {
              const list = document.querySelector('.sidebar-list');
              const row = document.querySelector(
                '[data-testid="sidebar-item"][data-element-type="建筑"][data-element-name="装配中心"]',
              );
              if (!list || !row) return false;
              const lb = list.getBoundingClientRect();
              const rb = row.getBoundingClientRect();
              return list.scrollTop > 0 && rb.top >= lb.top - 2 && rb.bottom <= lb.bottom + 2;
            })),
          '装配中心行出现在生产设施真实小类、被选中并滚入左栏列表可见区',
          5000,
        );
        const scrollState = await page.evaluate(() => {
          const list = document.querySelector('.sidebar-list');
          const sidebar = document.querySelector('.recipe-sidebar');
          const row = document.querySelector(
            '[data-testid="sidebar-item"][data-element-type="建筑"][data-element-name="装配中心"]',
          );
          const lb = list?.getBoundingClientRect();
          const rb = row?.getBoundingClientRect();
          return {
            listScrollTop: list?.scrollTop ?? -1,
            sidebarScrollTop: sidebar?.scrollTop ?? -1,
            windowScrollY: window.scrollY,
            rowVisible: Boolean(lb && rb && rb.top >= lb.top - 2 && rb.bottom <= lb.bottom + 2),
          };
        });
        assert.ok(scrollState.listScrollTop > 0, `左栏内部列表应实际滚动，实际 scrollTop=${scrollState.listScrollTop}`);
        assert.ok(scrollState.rowVisible, '目标行应在列表可见区域内');
        assert.equal(scrollState.windowScrollY, 0, '定位不应滚动整页');
        assert.equal(scrollState.sidebarScrollTop, 0, '定位不应滚动整个侧栏容器');
        // 目标已归类：定位到实际分类「生产设施」，Rail 高亮该真实小类，且不弹出设置。
        // 这是有意保留的既有隐藏目标定位能力（旧实现此处一律回退「全部」而丢失定位）。
        assert.equal(
          (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim(),
          '生产设施',
          '定位时小类筛选为目标实际分类「生产设施」（不再是旧的「全部」）',
        );
        assert.equal(
          await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="生产设施"]').getAttribute('aria-pressed'),
          'true',
          'Rail 高亮目标真实小类生产设施',
        );
        assert.equal(
          await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="none"]').count(),
          0,
          '示例建筑全部已分类，不渲染未分类条目',
        );
        assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 0, '定位到真实小类不得弹出设置');
        // 目标本身与类型都没有被 reveal 改成可见；卡片不会出现在画布，右栏详情切到目标。
        assert.equal(await cardOf('建筑', '装配中心').count(), 0, '隐藏元素不得被 reveal 显示到画布');
        assert.ok(((await hiddenRow.getAttribute('class')) ?? '').includes('is-hidden'));
        assert.equal(
          await hiddenRow.locator('[data-testid="sidebar-toggle-visible"]').getAttribute('aria-pressed'),
          'false',
          '目标行仍标记为未显示',
        );
        assert.equal(
          await page.locator('[data-testid="sidebar-toggle-type-visible"]').getAttribute('aria-pressed'),
          'true',
          '元素隐藏场景下类型本身仍保持显示',
        );
        assert.equal((await inspectorName()).trim(), '装配中心', '右栏切换为目标元素详情');
        assert.equal(
          await page.locator('[data-testid="inspector-toggle-visible"]').getAttribute('aria-pressed'),
          'false',
          '右栏详情确认目标卡片当前页为隐藏状态',
        );
        assert.equal(
          await page.locator('[data-testid="inspector-toggle-visible"]').getAttribute('aria-label'),
          '在当前页显示这张卡片',
        );
        const file = await storedFile();
        assert.ok(sheetVisibleFile(file, '建筑', '装配中心', false), 'reveal 不得改写元素隐藏状态');

        // token 消费语义：手动复位滚动并重挂 Sidebar 后，已消费的定位不应再次自动滚到目标行。
        await page.evaluate(() => {
          const list = document.querySelector('.sidebar-list');
          if (list) list.scrollTop = 0;
        });
        await page.locator('[data-testid="rail-back"]').click();
        await page.locator('[data-testid="sidebar"]').waitFor({ state: 'detached', timeout: 3000 });
        // 重新手动进入大类：不再自动打开设置；未分类条目不存在时 Sidebar 不按小类筛选，重挂并展示全部建筑元素。
        await page.locator('[data-testid="rail-kind"][data-rail-kind="建筑"]').click();
        await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
        assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 0, '手动进入大类不再自动打开设置');
        assert.equal(
          await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
          0,
          '建筑全部已分类，不渲染未分类条目',
        );
        // 期望值不硬编码：示例建筑基线 7 个（采集设施 1 + 生产设施 6），本用例前面又新增了
        // 「测试工位一 / 二」两个生产设施工位（合计 9）。以存档中建筑类型的实际元素数为准，
        // 并额外校验展示的名称集合包含采集设施与生产设施的全部元素（不按小类筛选）。
        const buildingsFile = await waitForFile((file) => Boolean(file.types['建筑']), '读取建筑类型存档');
        const allBuildingNames = Object.keys(buildingsFile.types['建筑'] ?? {});
        assert.equal(allBuildingNames.length, 9, '存档中建筑应为示例 7 个 + 本用例新增 2 个工位');
        await waitFor(
          async () => (await page.locator('[data-testid="sidebar-item"]').count()) === allBuildingNames.length,
          `Sidebar 不按小类筛选，展示建筑全部 ${allBuildingNames.length} 个元素`,
          5000,
        );
        const shownBuildingNames = await page
          .locator('[data-testid="sidebar-item"]')
          .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-element-name')));
        assert.deepEqual(
          shownBuildingNames.slice().sort(),
          allBuildingNames.slice().sort(),
          'Sidebar 应列出建筑全部元素（采集设施 + 生产设施，不按小类筛选）',
        );
        assert.equal(
          await page.evaluate(() => document.querySelector('.sidebar-list')?.scrollTop ?? -1),
          0,
          'Sidebar 重挂后不应自动滚动（无定位残留）',
        );
        // 再手动切回目标真实小类「生产设施」：装配中心仍是选中行，但已消费的 token 不得让它再次自动滚动到可见区。
        await selectResourceCategory('建筑', '生产设施');
        await waitFor(
          async () => ((await hiddenRow.getAttribute('class')) ?? '').includes('is-selected'),
          '重挂后装配中心仍为选中行',
          5000,
        );
        await page.waitForTimeout(250);
        assert.equal(
          await page.evaluate(() => document.querySelector('.sidebar-list')?.scrollTop ?? -1),
          0,
          '已消费 token 不应在 Sidebar 重挂 / 再次进入生产设施小类时再次自动滚动',
        );
        assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 0, '手动切真实小类不打开设置');

        // 重复点击同一引用目标（token 0→1）仍能再次定位并滚动（已归类目标仍定位到生产设施，不弹设置）。
        await openTypeFromRail('配方');
        await selectResourceCategory('配方', '装配');
        await selectSidebarElement('配方', '机械组件装配');
        await page.evaluate(() => {
          const list = document.querySelector('.sidebar-list');
          if (list) list.scrollTop = 0;
        });
        const repeatField = inspectorField('生产建筑');
        await repeatField.waitFor({ timeout: 5000 });
        await repeatField.locator('[data-testid="field-reveal"]').click();
        await waitFor(
          async () =>
            (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '建筑' &&
            (await page.locator('[data-testid="sidebar-subcategory"]').innerText()).trim() === '生产设施' &&
            (await page.locator('[data-testid="settings-panel"]').count()) === 0 &&
            (await hiddenRow.count()) === 1 &&
            ((await hiddenRow.getAttribute('class')) ?? '').includes('is-selected') &&
            (await page.evaluate(() => (document.querySelector('.sidebar-list')?.scrollTop ?? 0) > 0)),
          '重复点击引用仍选中并滚动目标行（定位到生产设施、不弹设置）',
          5000,
        );
        assert.equal((await inspectorName()).trim(), '装配中心');
        assert.equal(await cardOf('建筑', '装配中心').count(), 0, '重复定位仍不显示隐藏卡片');
      } finally {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
        await page.waitForTimeout(250);
      }
    });

    await check('目标所属类型整体隐藏：类型保持隐藏且卡片不出现，左栏切到该类型选中目标、右栏显示详情', async () => {
      await openTypeFromRail('科技');
      const typeEye = page.locator('[data-testid="sidebar-toggle-type-visible"]');
      await typeEye.click();
      await waitFor(
        async () =>
          (await typeEye.getAttribute('aria-pressed')) === 'false' &&
          (await page.locator('[data-testid="element-card"][data-element-type="科技"]').count()) === 0,
        '科技类型在当前页隐藏',
        5000,
      );
      await waitForFile((file) => {
        const sheet = file.editor.sheets.find((item) => item.name === '配方图');
        return Array.isArray(sheet?.hiddenTypes) && sheet.hiddenTypes.includes('科技');
      }, '科技类型隐藏写回存档');
      await openTypeFromRail('配方');
      await selectResourceCategory('配方', '装配');
      await selectSidebarElement('配方', '机械组件装配');
      // 收起左栏（Sidebar 卸载）后点击引用：仍应打开左栏并在挂载后完成定位。
      await page.locator('[data-testid="rail-back"]').click();
      await page.locator('[data-testid="sidebar"]').waitFor({ state: 'detached', timeout: 3000 });
      const field = inspectorField('所需科技');
      await field.waitFor({ timeout: 5000 });
      await field.locator('[data-testid="field-reveal"]').click();
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '科技',
        '左栏切到隐藏的科技类型',
        5000,
      );
      const row = sidebarRowOf('科技', '精密装配');
      await waitFor(
        async () => (await row.count()) === 1 && ((await row.getAttribute('class')) ?? '').includes('is-selected'),
        '精密装配行在左栏被选中',
        5000,
      );
      assert.equal((await inspectorName()).trim(), '精密装配', '右栏显示隐藏类型中的目标详情');
      assert.equal(
        await page.locator('[data-testid="sidebar-toggle-type-visible"]').getAttribute('aria-pressed'),
        'false',
        '目标类型仍保持隐藏',
      );
      assert.equal(
        await page.locator('[data-testid="element-card"][data-element-type="科技"]').count(),
        0,
        '隐藏类型中的卡片不得被 reveal 显示到画布',
      );
      assert.equal(
        await page.locator('[data-testid="inspector-toggle-visible"]').getAttribute('aria-pressed'),
        'false',
      );
      const file = await storedFile();
      const sheet = file.editor.sheets.find((item) => item.name === '配方图');
      assert.ok(Array.isArray(sheet?.hiddenTypes) && sheet.hiddenTypes.includes('科技'), '隐藏类型标记未被 reveal 改写');
    });

    await check('目标可见：引用按钮仍走原画布 reveal（选中并居中卡片），不改左栏类型', async () => {
      await openTypeFromRail('配方');
      await selectResourceCategory('配方', '加工');
      await selectSidebarElement('配方', '齿轮加工');
      const target = cardOf('建筑', '组装机');
      assert.equal(await target.count(), 1, '可见目标卡片应已在画布上');
      const field = inspectorField('生产建筑');
      await field.waitFor({ timeout: 5000 });
      await field.locator('[data-testid="field-reveal"]').click();
      await waitFor(
        async () => ((await target.getAttribute('class')) ?? '').includes('is-selected'),
        '可见目标卡片在画布上被选中',
        5000,
      );
      assert.equal((await inspectorName()).trim(), '组装机');
      assert.equal(
        await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type'),
        '配方',
        '可见目标保持原有行为：不切换左栏类型',
      );
      const layout = await page.evaluate(() => {
        const card = document.querySelector(
          '[data-testid="element-card"][data-element-type="建筑"][data-element-name="组装机"]',
        );
        const sidebar = document.querySelector('.recipe-sidebar')?.getBoundingClientRect();
        const dock = document.querySelector('[data-testid="inspector-dock"]')?.getBoundingClientRect();
        const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
        const bottomBar = document.querySelector('.bottom-bar')?.getBoundingClientRect();
        if (!card || !sidebar || !dock || !topbar || !bottomBar) return null;
        const rect = card.getBoundingClientRect();
        const left = sidebar.right + 12;
        const right = dock.left - 12;
        const top = topbar.bottom + 12;
        const bottomEdge = bottomBar.top - 12;
        return {
          cardX: rect.left + rect.width / 2,
          cardY: rect.top + rect.height / 2,
          areaX: (left + right) / 2,
          areaY: (top + bottomEdge) / 2,
          width: right - left,
          height: bottomEdge - top,
        };
      });
      assert.ok(layout, '应能读取卡片与可用画布区域');
      assert.ok(
        Math.abs(layout.cardX - layout.areaX) < 24 && Math.abs(layout.cardY - layout.areaY) < 24,
        `可见目标应居中到画布可用区域，实际卡片中心(${layout.cardX}, ${layout.cardY}) 区域中心(${layout.areaX}, ${layout.areaY})`,
      );
      assert.equal(await cardOf('建筑', '装配中心').count(), 0, '无关的隐藏元素保持隐藏');
    });
  });

  await app.close();
  app = null;
  assert.equal(pageErrors.length, 0, `渲染进程不应有未捕获错误：${pageErrors.join(' | ')}`);
  console.log('\n════════════════════════════════════════════════════════════');
  const passed = results.filter((entry) => entry.ok).length;
  console.log(`选择字段与内联分类 · 隔离 UI 回归：${passed} 通过 / ${results.length - passed} 失败 / 共 ${results.length}`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error(error);
  if (page) {
    await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
  }
  results.push({ name: '[致命错误] UI 测试异常终止', ok: false, detail: error?.stack || String(error) });
  console.error(`\n选择字段与内联分类 · 隔离 UI 回归：${results.filter((entry) => entry.ok).length} 通过 / ${results.length - results.filter((entry) => entry.ok).length} 失败 / 共 ${results.length}`);
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => undefined);
});
