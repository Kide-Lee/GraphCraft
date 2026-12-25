/**
 * GraphCraft v2 · 真实 Electron 端到端冒烟测试。
 *
 * 运行（先构建 dist）：
 *   export PATH="$HOME/.nvm/versions/node/v24.18.0/bin:$PATH"
 *   npm run build && node tests/loom-smoke.mjs
 *
 * 覆盖 docs/plan-v2.md 第 11 节的验收清单：
 *   1. 左栏 4 个常驻按钮、枚举类型列表、新建枚举类型
 *   2. 齿轮设置、8 种字段类型、检查器控件交互
 *   3. 自定义枚举作卡片 + cardFields、默认隐藏 / 眼睛显示、双击新建卡片与表格
 *   4. 引用箭头方向、右键拖拽补字段、Ctrl+D / Ctrl+C+V 复制重连、引用删除保护、自动扩展
 *   5. 表格行列 / 显隐 / 拖拽排序、字典单元格写回、检查器同步
 *   6. 导出 JSON 结构 / 重新打开 / 旧 v1 文件错误不破坏当前文档
 *   7. 标签页独立显隐与位置、撤销重做、缩放适应、主题、重启恢复
 *   8. PNG 导出文件头与尺寸
 *
 * 测试只通过真实 UI / Electron IPC 断言，不直接改应用代码。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, '.tmp', 'loom-smoke');
const userDataDir = path.join(tempRoot, 'user-data');
const assetsDir = path.join(tempRoot, 'assets');
const exportJsonPath = path.join(tempRoot, 'export-v2.json');
const exportPngPath = path.join(tempRoot, 'export-v2.png');
const legacyFixture = path.join(root, 'tests', 'fixtures', 'v1-legacy.json');
const screenshotsDir = path.join(root, 'docs', 'screenshots');

const BUILTIN_TYPE_NAMES = ['物品', '配方', '建筑'];
const RESOURCE_BIG_TYPES = ['物品', '配方', '建筑'];

const results = [];
const rendererErrors = [];
let failureSeq = 0;
let app = null;
let page = null;
let appLogs = '';

/* ── 结果记录 ─────────────────────────────────────────────── */

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failureSeq += 1;
    console.error(`  ✗ ${name}${detail ? `\n      ${String(detail).replace(/\n/g, '\n      ')}` : ''}`);
  }
}

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : undefined);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    record(name, false, detail);
    if (page) {
      const slug = name
        .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'check';
      await page
        .screenshot({ path: path.join(tempRoot, `fail-${String(failureSeq).padStart(2, '0')}-${slug}.png`) })
        .catch(() => undefined);
    }
    return false;
  }
  return true;
}

async function section(name, fn) {
  console.log(`\n▶ ${name}`);
  try {
    await fn();
  } catch (error) {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    record(`[段落中断] ${name}`, false, detail);
    if (page) {
      failureSeq += 1;
      await page
        .screenshot({ path: path.join(tempRoot, `fail-section-${failureSeq}.png`) })
        .catch(() => undefined);
    }
  }
}

/* ── 等待 / 读取持久化状态 ─────────────────────────────────── */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 15000, intervalMs = 100) {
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

async function storedRecord() {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('recipe-loom:project:v3');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });
}

async function storedFile() {
  const record = await storedRecord();
  return record?.file ?? null;
}

/** 等待自动保存（420ms 防抖）后的文件快照满足条件，并返回快照。 */
async function waitForFile(predicate, description, timeoutMs = 8000) {
  return waitFor(
    async () => {
      const file = await storedFile();
      if (!file) return null;
      return (await predicate(file)) ? file : null;
    },
    `本地自动保存：${description}`,
    timeoutMs,
  );
}

/** 元素字段值；不存在时抛错，方便断言。 */
function fieldValue(file, typeName, elementName, fieldName) {
  const element = file?.types?.[typeName]?.[elementName];
  if (!element) throw new Error(`导出数据中没有 ${typeName}「${elementName}」`);
  return element[fieldName];
}

/* ── Electron 启动 / 原生对话框 stub ───────────────────────── */

function launchEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  // 默认无头：窗口不显示，整套 e2e 在后台跑完（应用侧 GRAPHCRAFT_HEADLESS=1
  // 会跳过 win.show()，并已关闭 backgroundThrottling）。加 --show 可恢复可视窗口。
  env.GRAPHCRAFT_HEADLESS = process.argv.includes('--show') ? '0' : '1';
  return env;
}

/**
 * 在主进程里替换原生对话框：
 * - showSaveDialog 使用 __qa.savePath；
 * - showOpenDialog 按 openDirectory / 打开工程 / 选择文件 分别返回 __qa 里的路径。
 * 只是测试替身，不改变应用正常运行时行为。
 */
async function installDialogStub() {
  await app.evaluate(
    ({ dialog }, paths) => {
      globalThis.__qaDialog = {
        savePath: paths.exportJson,
        openProjectPath: paths.exportJson,
        pickFilePath: paths.pickedFile,
        pickDirPath: paths.assetsDir,
        calls: [],
      };
      const lastOptions = (args) => args[args.length - 1] ?? {};
      dialog.showSaveDialog = async (...args) => {
        const options = lastOptions(args);
        globalThis.__qaDialog.calls.push({
          kind: 'save',
          title: options.title,
          defaultPath: options.defaultPath,
          filters: options.filters,
        });
        const target = globalThis.__qaDialog.savePath;
        if (!target) return { canceled: true };
        return { canceled: false, filePath: target };
      };
      dialog.showOpenDialog = async (...args) => {
        const options = lastOptions(args);
        const properties = Array.isArray(options.properties) ? options.properties : [];
        globalThis.__qaDialog.calls.push({
          kind: 'open',
          title: options.title,
          properties,
          defaultPath: options.defaultPath,
        });
        if (properties.includes('openDirectory')) {
          const target = globalThis.__qaDialog.pickDirPath;
          return target ? { canceled: false, filePaths: [target] } : { canceled: true };
        }
        const title = String(options.title ?? '');
        const target = title.includes('打开 GraphCraft 工程')
          ? globalThis.__qaDialog.openProjectPath
          : globalThis.__qaDialog.pickFilePath;
        return target ? { canceled: false, filePaths: [target] } : { canceled: true };
      };
    },
    {
      exportJson: exportJsonPath,
      pickedFile: path.join(assetsDir, 'chosen.png'),
      assetsDir,
    },
  );
}

async function setDialogPaths(patch) {
  await app.evaluate((_electron, next) => {
    Object.assign(globalThis.__qaDialog, next);
  }, patch);
}

async function getDialogCalls() {
  return app.evaluate(() => globalThis.__qaDialog?.calls ?? []);
}

function logProcess(child, label) {
  child.stdout?.on('data', (chunk) => {
    appLogs += `[${label} stdout] ${chunk}`;
  });
  child.stderr?.on('data', (chunk) => {
    appLogs += `[${label} stderr] ${chunk}`;
  });
}

async function launchApp(label) {
  app = await electron.launch({
    args: [root, '--no-sandbox'],
    cwd: root,
    env: launchEnv(),
    timeout: 40000,
  });
  logProcess(app.process(), label);
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => {
    rendererErrors.push(`[${label} pageerror] ${error.message}`);
    console.error(`[${label} pageerror] ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      rendererErrors.push(`[${label} console] ${message.text()}`);
      console.error(`[${label} console] ${message.text()}`);
    }
  });
  await page.waitForSelector('.topbar', { timeout: 30000 });
  // 等第一帧就绪后再改窗口尺寸；过早 setContentSize 会被首次 show 的窗口管理覆盖。
  await page.waitForTimeout(400);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(1440, 900);
  });
  await page.waitForTimeout(500);
  await installDialogStub();
}

async function closeApp() {
  if (!app) return;
  await app.close().catch(() => undefined);
  app = null;
  page = null;
}

/* ── DOM 操作小工具 ───────────────────────────────────────── */

const sel = (value) => value;

function card(type, name) {
  return page.locator(
    `[data-testid="element-card"][data-element-type="${type}"][data-element-name="${name}"]`,
  );
}

function sidebarItem(type, name) {
  return page.locator(
    `[data-testid="sidebar-item"][data-element-type="${type}"][data-element-name="${name}"]`,
  );
}

function inspectorField(name) {
  return page.locator(`[data-testid="inspector-field"][data-field-name="${name}"]`);
}

function settingsFieldRow(name) {
  return page.locator(`[data-testid="settings-field-row"][data-field-name="${name}"]`);
}

function sheetTab(name) {
  return page.locator('.sheet-tab').filter({ has: page.locator('.sheet-tab-main', { hasText: new RegExp(`^${name}$`) }) });
}

async function currentSheetName() {
  return (await page.locator('.sheet-tab.is-active .sheet-tab-main').innerText()).trim();
}

async function sheetTabLocator(name) {
  const tabs = page.locator('.sheet-tab');
  const count = await tabs.count();
  for (let index = 0; index < count; index += 1) {
    const text = (await tabs.nth(index).locator('.sheet-tab-main').innerText()).trim();
    if (text === name) return tabs.nth(index);
  }
  throw new Error(`找不到标签页「${name}」，当前标签：${
    (await tabs.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()).join(' / ')
  }`);
}

async function switchSheet(name) {
  const tab = await sheetTabLocator(name);
  await tab.locator('.sheet-tab-main').click();
  await waitFor(async () => (await currentSheetName()) === name, `切换到标签页「${name}」`, 4000);
  await page.waitForTimeout(180);
}

function sheetFromFile(file, name) {
  return file?.editor?.sheets?.find((sheet) => sheet.name === name) ?? null;
}

function tableFromFile(file, sheetName, enumType) {
  const sheet = sheetFromFile(file, sheetName);
  return sheet?.tables?.find((table) => table.enumType === enumType) ?? null;
}

async function waitToast(contains, description, timeoutMs = 15000) {
  return waitFor(
    async () => {
      const locator = page.locator('.toast-message');
      if ((await locator.count()) === 0) return false;
      const text = await locator.last().innerText().catch(() => '');
      return text.includes(contains) ? text : false;
    },
    description ?? `出现提示「${contains}」`,
    timeoutMs,
  );
}

async function loadExampleProject() {
  await page.locator('[aria-label="更多操作"]').click();
  await page.getByRole('menuitem', { name: /打开示例文件/ }).click();
  await waitToast('已载入示例工程', '载入示例工程提示');
  await waitFor(async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例', '示例工程标题');
  await page.waitForTimeout(450);
}

async function waitForAppReady() {
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await page.waitForSelector('.app', { timeout: 30000 });
  await page.waitForTimeout(250);
}

const RESOURCE_BIG_SET = new Set(RESOURCE_BIG_TYPES);

async function railIsExpanded() {
  return (await page.locator('[data-testid="rail-back"]').count()) > 0;
}

async function currentRailMode() {
  const nav = page.locator('.library-rail-categories[data-rail-mode]');
  if ((await nav.count()) === 0) return null;
  return nav.first().getAttribute('data-rail-mode');
}

async function waitForRailCollapsed(description = '收起 Rail') {
  await waitFor(async () => !(await railIsExpanded()), description, 4000);
  await page.waitForTimeout(120);
}

async function waitForSidebarType(typeName) {
  await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `左栏切换到「${typeName}」`,
    5000,
  );
  await page.waitForTimeout(120);
}

/** 展开枚举 Rail：收起/切回后点「枚举」，等新建类型按钮出现。 */
async function openEnumRail() {
  if (await railIsExpanded()) {
    if ((await currentRailMode()) === 'enum') {
      await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(100);
      return;
    }
    // 资源库大类展开 → 先返回四个常驻按钮，再进入枚举列表。
    await page.locator('[data-testid="rail-back"]').click();
    await waitForRailCollapsed('从资源库大类返回常驻按钮');
  }
  await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
  await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
}

/** 打开左栏类型：物品/配方/建筑走资源库大类；自定义类型走枚举列表。 */
async function openTypeFromRail(typeName) {
  if (RESOURCE_BIG_SET.has(typeName)) {
    if (await railIsExpanded()) {
      await page.locator('[data-testid="rail-back"]').click();
      await waitForRailCollapsed();
    }
    await page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`).click();
    await waitForSidebarType(typeName);
    await page.locator('.library-rail-categories[data-rail-mode="resource"]').waitFor({ timeout: 5000 });
    return;
  }
  await openEnumRail();
  const option = page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`);
  if ((await option.count()) === 0) {
    const available = await railTypeNames();
    throw new Error(`枚举 Rail 中没有自定义类型「${typeName}」，可用：${available.join(' / ')}`);
  }
  await option.click();
  await waitForSidebarType(typeName);
}

async function collapseSidebar() {
  if (!(await railIsExpanded())) return;
  await page.locator('[data-testid="rail-back"]').click();
  await waitForRailCollapsed();
}

/** 当前检查器标题（h2）的文字；没有标题时抛出可读错误。 */
async function selectedElementName() {
  const title = page.locator('[data-testid="element-name"]');
  await title.waitFor({ timeout: 5000 });
  return (await title.innerText()).trim();
}

async function addElementFromSidebar() {
  const before = await page.locator('[data-testid="sidebar-item"]').count();
  await page.locator('[data-testid="sidebar-add"]').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await waitFor(async () => (await page.locator('[data-testid="sidebar-item"]').count()) === before + 1, '侧栏新增一个元素');
  await page.locator('[data-testid="element-name"]').waitFor({ timeout: 5000 });
  return (await page.locator('[data-testid="element-name"]').innerText()).trim();
}

async function createNamedElement(typeName, elementName, { visible = true } = {}) {
  await openTypeFromRail(typeName);
  let name = await addElementFromSidebar();
  await renameSelectedElement(elementName);
  if (visible) await toggleSidebarVisibility(typeName, elementName);
  await waitForFile((file) => Boolean(file.types[typeName]?.[elementName]), `元素 ${typeName}/${elementName} 自动保存`);
  return name;
}

/** 点标题旁的笔按钮进入编辑，输入新名后 Enter 提交，并等标题更新。 */
async function renameSelectedElement(nextName) {
  const title = page.locator('[data-testid="element-name"]');
  await title.waitFor({ timeout: 5000 });
  if ((await page.locator('[data-testid="element-name-input"]').count()) === 0) {
    await page.locator('[data-testid="element-name-edit"]').click();
  }
  const input = page.locator('[data-testid="element-name-input"]');
  await input.waitFor({ timeout: 5000 });
  await input.fill(nextName);
  await input.press('Enter');
  await waitFor(
    async () =>
      (await page.locator('[data-testid="element-name-input"]').count()) === 0 &&
      (await title.count()) === 1 &&
      (await title.innerText()).trim() === nextName,
    `检查器标题重命名为「${nextName}」`,
    5000,
  );
  await page.waitForTimeout(120);
}

async function selectSidebarElement(type, name) {
  const item = sidebarItem(type, name);
  await item.locator('.sidebar-item-main').click();
  await page.waitForTimeout(150);
}

async function toggleSidebarVisibility(type, name) {
  const item = sidebarItem(type, name);
  await item.locator('[data-testid="sidebar-toggle-visible"]').click();
  await page.waitForTimeout(200);
}

/** 点击画布空白处（页面 1 底部偏中间，卡片 / 底栏之外）。 */
async function clickCanvasBlank(x = 720, y = 780) {
  await page.mouse.click(x, y);
  await page.waitForTimeout(120);
}

async function dragBox(from, dx, dy) {
  await page.mouse.move(from.x + from.width / 2, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + dx / 2, from.y + 12 + dy / 2, { steps: 5 });
  await page.mouse.move(from.x + from.width / 2 + dx, from.y + 12 + dy, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(250);
}

/** 模拟真实拖动滑动条到某个值（React 的 value tracker 会忽略直接赋值，需要原生 setter + input 事件）。 */
async function moveDecimalSlider(slider, value) {
  await slider.evaluate((element, next) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(element, String(next));
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  await page.waitForTimeout(90);
}

async function rightDrag(fromLocator, toLocator) {
  const from = await fromLocator.boundingBox();
  const to = await toLocator.boundingBox();
  if (!from || !to) throw new Error('右键拖拽的起点或终点不可见');
  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(sx + 8, sy + 8, { steps: 4 });
  await page.mouse.move(tx, ty, { steps: 12 });
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(250);
  // 有多个候选时会弹出 reference-chooser；选择第一个候选，让拖拽语义生效。
  if ((await page.locator('[data-testid="reference-chooser"]').count()) > 0) {
    await page.locator('[data-testid="reference-option"]').first().click();
    await page.waitForTimeout(200);
  }
}

async function takeScreenshot(name, dir = screenshotsDir) {
  const target = path.join(dir, name);
  await page.screenshot({ path: target });
  const bytes = fs.readFileSync(target);
  assert.ok(bytes.length > 10000, `截图 ${name} 太小`);
  assert.equal(bytes.toString('ascii', 1, 4), 'PNG', `截图 ${name} 不是 PNG`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert.deepEqual([width, height], [1440, 900], `截图 ${name} 尺寸应为 1440×900`);
  return target;
}

/* ── 枚举顺序 / 自适应表格列宽的测量工具 ───────────────────── */

async function openEnumTypeFromRail(typeName) {
  await openEnumRail();
  const option = page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`);
  if ((await option.count()) === 0) {
    const available = await railTypeNames();
    throw new Error(`枚举 Rail 中没有自定义类型「${typeName}」，可用：${available.join(' / ')}`);
  }
  await option.click();
  await waitForSidebarType(typeName);
}

async function railTypeNames() {
  return page
    .locator('[data-testid="rail-type"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-enum-type')));
}

/** 当前资源库大类下的小类列表（key / label / count / kind）。 */
async function railSubcategories() {
  return page.locator('[data-testid="rail-subcategory"]').evaluateAll((elements) =>
    elements.map((element) => ({
      key: element.getAttribute('data-subcategory-key'),
      kind: element.getAttribute('data-subcategory-kind'),
      label: (element.querySelector('.library-rail-category-name')?.textContent ?? '').trim(),
      count: Number((element.querySelector('.library-rail-count')?.textContent ?? '').trim()),
    })),
  );
}

async function selectSubcategory(key) {
  await page.locator(`[data-testid="rail-subcategory"][data-subcategory-key="${key}"]`).click();
  await page.waitForTimeout(150);
}

/** 侧栏头部纯文本（类型 / 小类 / 数量），压缩空白便于断言。 */
async function sidebarHeaderText() {
  return (await page.locator('.sidebar-list-head').innerText()).replace(/\s+/g, ' ').trim();
}

async function selectRailTypeByKind(typeName) {
  if (await railIsExpanded()) {
    await page.locator('[data-testid="rail-back"]').click();
    await waitForRailCollapsed();
  }
  await page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`).click();
  await waitForSidebarType(typeName);
}

/**
 * 找一个画布空白点（elementFromPoint 不能落在卡片 / 表格 / 浮动菜单 / 提示 / 侧栏 / 检查器上）。
 * prefer 存在时返回离 prefer 最近的空白点。
 */
async function findBlankPoint(prefer) {
  const point = await page.evaluate((preferCoords) => {
    const canvas = document.querySelector('[data-testid="canvas"]');
    if (!(canvas instanceof HTMLElement)) return null;
    const rect = canvas.getBoundingClientRect();
    const blockedSelector = [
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
      if (!element || !canvas.contains(element)) return false;
      return !element.closest(blockedSelector);
    };
    const minX = rect.left + 24;
    const maxX = rect.right - 24;
    const minY = rect.top + 84;
    const maxY = rect.bottom - 72;
    const candidates = [];
    for (let y = minY; y <= maxY; y += 24) {
      for (let x = minX; x <= maxX; x += 24) {
        if (isBlank(x, y)) candidates.push({ x: Math.round(x), y: Math.round(y) });
      }
    }
    if (!candidates.length) return null;
    if (preferCoords) {
      candidates.sort(
        (a, b) =>
          Math.hypot(a.x - preferCoords.x, a.y - preferCoords.y) -
          Math.hypot(b.x - preferCoords.x, b.y - preferCoords.y),
      );
    }
    return candidates[0];
  }, prefer ?? null);
  if (!point) throw new Error('画布上找不到可用的空白位置');
  return point;
}

async function closeCreateMenuIfOpen() {
  if ((await page.locator('[data-testid="create-menu"]').count()) > 0) {
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
    await page.waitForTimeout(80);
  }
}

/** 在空白处右键并等待创建菜单；返回右键点坐标。 */
async function openCreateMenuAtBlank(prefer) {
  await closeCreateMenuIfOpen();
  const point = await findBlankPoint(prefer);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await page.locator('[data-testid="create-menu"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(80);
  return point;
}

async function rightClickCreateCard(typeName, prefer) {
  const point = await openCreateMenuAtBlank(prefer);
  await page.locator(`[data-testid="create-card-option"][data-create-type="${typeName}"]`).click();
  await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(250);
  return point;
}

async function rightClickCreateTable(typeName, prefer) {
  const point = await openCreateMenuAtBlank(prefer);
  const before = await page.locator('[data-testid="loom-table"]').count();
  await page.locator(`[data-testid="create-table-option"][data-create-type="${typeName}"]`).click();
  await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
  await waitFor(
    async () => (await page.locator('[data-testid="loom-table"]').count()) === before + 1,
    `右键新建「${typeName}」表格`,
    5000,
  );
  await page.waitForTimeout(250);
  return { point, table: page.locator('[data-testid="loom-table"]').nth(before) };
}

async function clickTableCorner(table, { shift = false } = {}) {
  const box = await table.locator('[data-testid="table-corner"]').boundingBox();
  if (!box) throw new Error('表格标题角不可见');
  const x = box.x + Math.min(48, box.width / 2);
  const y = box.y + box.height / 2;
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(x, y);
  if (shift) await page.keyboard.up('Shift');
  await page.waitForTimeout(200);
}

async function shiftClickCard(target) {
  const box = await target.boundingBox();
  if (!box) throw new Error('卡片不可见');
  await page.keyboard.down('Shift');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(200);
}

async function dragTableCorner(table, dx, dy) {
  const box = await table.locator('[data-testid="table-corner"]').boundingBox();
  if (!box) throw new Error('表格标题角不可见');
  const sx = box.x + Math.min(48, box.width / 2);
  const sy = box.y + box.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx + dx / 2, sy + dy / 2, { steps: 5 });
  await page.mouse.move(sx + dx, sy + dy, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}

async function sidebarNames() {
  return page
    .locator('[data-testid="sidebar-item"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-element-name')));
}

/** 通过「打开」stub 打开 fixture，并等到自动保存把 projectPath 写为该路径。 */
async function openProjectFromDialog(filePath, description) {
  await setDialogPaths({ openProjectPath: filePath });
  await page.locator('[aria-label="打开"]').click();
  await waitFor(
    async () => (await storedRecord())?.projectPath === filePath,
    description,
    12000,
  );
  await page.waitForTimeout(220);
}

/**
 * 读取表格真实布局（不依赖画布缩放）：
 * 根 / 表头 / 单元格宽度取 computed width（CSS px）；left 用屏幕坐标除以世界缩放归一化。
 */
async function readTableMetrics(table) {
  return table.evaluate((root) => {
    const cssWidth = (element) => {
      const value = Number.parseFloat(getComputedStyle(element).width);
      return Number.isFinite(value) ? value : element.getBoundingClientRect().width;
    };
    const rootRect = root.getBoundingClientRect();
    const rootWidth = cssWidth(root);
    const scale = rootWidth > 0 && rootRect.width > 0 ? rootRect.width / rootWidth : 1;
    const normLeft = (element) => (element.getBoundingClientRect().left - rootRect.left) / (scale || 1);
    const headers = Array.from(root.querySelectorAll('[data-testid="table-col-header"]')).map((element) => ({
      col: element.getAttribute('data-col'),
      width: cssWidth(element),
      left: normLeft(element),
    }));
    const firstRow = root.querySelector('[data-testid="table-row"]');
    const cells = firstRow
      ? Array.from(firstRow.querySelectorAll('[data-testid="table-cell"]')).map((element) => ({
          col: element.getAttribute('data-col'),
          type: element.getAttribute('data-field-type'),
          width: cssWidth(element),
          left: normLeft(element),
        }))
      : [];
    const rowHead = firstRow?.querySelector('[data-testid="table-row-head"]');
    return {
      width: rootWidth,
      height: cssWidth(root) > 0 ? Number.parseFloat(getComputedStyle(root).height) : 0,
      headers,
      cells,
      rowHeadWidth: rowHead ? cssWidth(rowHead) : null,
      rowHeads: Array.from(root.querySelectorAll('[data-testid="table-row-head"]')).map((element) =>
        element.getAttribute('data-row'),
      ),
    };
  });
}

/* ── 左栏设置面板操作 ─────────────────────────────────────── */

async function addFieldInSettings(name, type) {
  await page.locator('[data-testid="settings-add-field"]').click();
  await page.locator('[data-testid="new-field-name"]').fill(name);
  await page.locator('[data-testid="new-field-type"]').selectOption(type);
  await page.locator('[data-testid="new-field-confirm"]').click();
  await settingsFieldRow(name).waitFor({ timeout: 5000 });
  await page.waitForTimeout(80);
}

async function fillSettingsNumber(fieldName, testId, value) {
  const row = settingsFieldRow(fieldName);
  const input = row.locator(`[data-testid="${testId}"]`);
  await input.fill(String(value));
  await page.waitForTimeout(60);
}

/* ── 主流程 ───────────────────────────────────────────────── */

async function main() {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(path.join(assetsDir, 'art'), { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'art', 'icon.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  fs.writeFileSync(path.join(assetsDir, 'chosen.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  fs.mkdirSync(screenshotsDir, { recursive: true });

  await launchApp('首次启动');
  await waitForAppReady();

  const startWindow = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return { content: win.getContentBounds(), maximized: win.isMaximized() };
  });
  const startViewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  console.log(`  · 启动窗口 ${startWindow.content.width}×${startWindow.content.height}，页面视口 ${startViewport.w}×${startViewport.h}`);

  /* ── 0 / 1. 首次启动：空白画布、4 个常驻按钮、枚举列表 ── */
  await section('首次启动与左栏入口', async () => {
    await check('Electron 窗口内容区为 1440×900', async () => {
      assert.deepEqual([startWindow.content.width, startWindow.content.height], [1440, 900]);
      assert.deepEqual([startViewport.w, startViewport.h], [1440, 900]);
    });
    await check('首次启动显示空白画布与空状态提示', async () => {
      assert.equal(await page.title(), '未命名工程 · GraphCraft');
      assert.equal(await page.locator('[data-testid="element-card"]').count(), 0);
      assert.equal(await page.locator('[data-testid="loom-table"]').count(), 0);
      assert.ok((await page.locator('.empty-state').count()) >= 1, '空状态提示应存在');
      assert.equal(await page.locator('.project-name-text').textContent(), '未命名工程');
    });
    await check('preload 暴露受限桌面接口、渲染层没有 Node 权限，窗口控制齐全', async () => {
      assert.equal(await page.evaluate(() => typeof window.graphCraft?.files?.pickFile), 'function');
      assert.equal(await page.evaluate(() => typeof window.graphCraft?.openProject), 'function');
      assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
      assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
      const labels = await page
        .locator('.window-controls .window-control')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')));
      assert.deepEqual(labels, ['最小化', '最大化', '关闭']);
    });
    await check('左侧常驻按钮为 物品 / 配方 / 建筑 / 枚举 四个', async () => {
      const rail = page.locator('.library-rail');
      assert.equal(await rail.count(), 1);
      const buttons = await rail.locator('[data-testid="rail-kind"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-rail-kind')),
      );
      assert.deepEqual(buttons, ['物品', '配方', '建筑', '枚举']);
    });
    await check('空白工程点「枚举」展开：不列三个内置类型，且不再显示多余的列表空提示', async () => {
      await openEnumRail();
      assert.equal(
        await page.locator('.library-rail-categories[data-rail-mode="enum"]').count(),
        1,
        '枚举展开态应带 data-rail-mode="enum"',
      );
      const types = await page
        .locator('[data-testid="rail-type"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-enum-type')));
      assert.deepEqual(types, [], '空白工程枚举列表不应列出内置类型');
      assert.equal(await page.locator('[data-testid="rail-enum-empty"]').count(), 0, '不应再渲染空列表提示');
      assert.equal(await page.locator('.rail-empty-hint').count(), 0, '不应残留列表空提示元素');
      assert.equal(await page.locator('[data-testid="rail-new-type"]').count(), 1);
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1);
      assert.equal(await page.locator('[data-testid="sidebar"]').count(), 0, '没有自定义类型时 Sidebar 不应出现');
    });

    await check('空白工程打开物品显示小类层级（只有「全部」，无内置 rail-type）', async () => {
      await openTypeFromRail('物品');
      assert.equal(await page.locator('.library-rail-categories[data-rail-mode="resource"]').count(), 1);
      const subcategories = await railSubcategories();
      assert.deepEqual(
        subcategories.map((entry) => [entry.key, entry.kind, entry.count]),
        [['__all__', 'all', 0]],
      );
      assert.equal(await page.locator('[data-testid="rail-new-subcategory"]').count(), 1);
      assert.equal(await page.locator('[data-testid="rail-type"]').count(), 0, '资源库模式不应显示枚举 rail-type');
      assert.equal(await page.locator('[data-testid="rail-kind"]').count(), 0, '展开态常驻按钮被分类列表替换');
      assert.ok((await sidebarHeaderText()).includes('全部'), `侧栏头部应直接显示「全部」，实际：${await sidebarHeaderText()}`);
      assert.ok(!(await sidebarHeaderText()).includes(' / '), '侧栏头部不再重复类型名 / 小类前缀');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 0, '「全部」不可重命名');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 0, '「全部」不可删除');
    });
  });

  /* ── 2. 准备 3 个内置物品，作为自定义枚举的目标 ─────────── */
  await section('准备内置物品元素', async () => {
    await check('打开物品左栏并按顺序创建 / 重命名 3 个元素', async () => {
      await openTypeFromRail('物品');
      for (const name of ['铁矿石', '铜矿石', '木材']) {
        const created = await addElementFromSidebar();
        assert.ok(created.length > 0);
        await renameSelectedElement(name);
        await waitForFile(
          (file) => Boolean(file.types['物品']?.[name]),
          `物品「${name}」自动保存`,
        );
      }
      assert.deepEqual(Object.keys((await storedFile()).types['物品']), ['铁矿石', '铜矿石', '木材']);
    });
  });

  /* ── 3. 新建自定义枚举 + 8 种字段 + cardFields ──────────── */
  await section('齿轮设置：新建枚举类型与 8 种字段', async () => {
    await check('侧栏齿轮按钮存在且靠右，点击打开设置', async () => {
      await openTypeFromRail('物品');
      const headBox = await page.locator('.sidebar-list-head').boundingBox();
      const gear = page.locator('[data-testid="sidebar-settings"]');
      assert.equal(await gear.count(), 1);
      const gearBox = await gear.boundingBox();
      assert.ok(headBox && gearBox, '侧栏头与齿轮应可见');
      await gear.click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('.modal-backdrop').count(), 0, '设置面板不应再使用独立窗口');
      const panelBox = await page.locator('[data-testid="settings-panel"]').boundingBox();
      assert.ok(panelBox && panelBox.x < 400, '设置面板应停在左栏位置');
      assert.ok(gearBox.x + gearBox.width > headBox.x + headBox.width * 0.75, '齿轮应位于侧栏头右侧');
      const gap = headBox.x + headBox.width - (gearBox.x + gearBox.width);
      assert.ok(gap >= 0 && gap <= 24, `齿轮右边距侧栏头右边应不超过 24px（实际 ${gap.toFixed(1)}px）`);
    });

    await check('新建枚举类型并添加 8 种字段、配置 cardFields', async () => {
      // 上一条检查打开的是当前类型「物品」的编辑面板；先关闭，再从 Rail 的「新建枚举类型」进入创建模式。
      await page.locator('[data-testid="settings-cancel"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      // 资源库大类的展开态没有「新建类型」，先回到枚举列表。
      await openEnumRail();
      assert.equal(
        await page.locator('[data-testid="rail-new-subcategory"]').count(),
        0,
        '枚举模式不应出现「新建小类」',
      );
      await page.locator('[data-testid="rail-new-type"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('[data-testid="settings-name"]').isDisabled(), false);
      const dialog = page.locator('[data-testid="settings-panel"]');
      await page.locator('[data-testid="settings-name"]').fill('测试枚举');

      await addFieldInSettings('整数', 'integer');
      await fillSettingsNumber('整数', 'config-integer-min', 0);
      await fillSettingsNumber('整数', 'config-integer-max', 20);
      await fillSettingsNumber('整数', 'config-integer-default', 3);

      await addFieldInSettings('小数', 'decimal');
      await fillSettingsNumber('小数', 'config-decimal-min', 0);
      await fillSettingsNumber('小数', 'config-decimal-max', 100);
      await fillSettingsNumber('小数', 'config-decimal-slider-left', 0);
      await fillSettingsNumber('小数', 'config-decimal-slider-right', 20);
      await fillSettingsNumber('小数', 'config-decimal-default', 10);
      const decimalRow = settingsFieldRow('小数');
      for (const tick of [5, 10, 15]) {
        await decimalRow.locator('[data-testid="tick-add"]').click();
        await page.waitForTimeout(40);
      }
      const tickInputs = decimalRow.locator('[data-testid="tick-input"]');
      assert.equal(await tickInputs.count(), 3);
      for (let index = 0; index < 3; index += 1) {
        await tickInputs.nth(index).fill(String([5, 10, 15][index]));
      }
      const snapSwitch = decimalRow.locator('[data-testid="config-decimal-snap"]');
      if ((await snapSwitch.getAttribute('aria-checked')) !== 'true') await snapSwitch.click();

      await addFieldInSettings('长文本', 'string');
      const stringRow = settingsFieldRow('长文本');
      await stringRow.locator('[data-testid="config-string-long"]').click();
      await fillSettingsNumber('长文本', 'config-string-maxlength', 80);

      await addFieldInSettings('开关', 'boolean');

      await addFieldInSettings('目标', 'enum');
      const enumRow = settingsFieldRow('目标');
      await enumRow.locator('[data-testid="config-enum-target"]').selectOption('物品');
      await enumRow.locator('[data-testid="config-enum-default"]').selectOption('铁矿石');

      await addFieldInSettings('文件', 'file');
      const fileRow = settingsFieldRow('文件');
      await fileRow.locator('[data-testid="config-file-root-custom"]').click();
      await page.waitForTimeout(80);
      await fileRow.locator('[data-testid="config-file-pick-dir"]').click();
      await waitFor(async () => (await fileRow.locator('[data-testid="config-file-root-path"]').inputValue()).includes('loom-smoke'), '目录选择器写入根目录');
      await fileRow.locator('[data-testid="config-file-ext-input"]').fill('.png');
      await fileRow.locator('[data-testid="config-file-ext-add"]').click();
      await fileRow.locator('[data-testid="config-file-default"]').fill('art/icon.png');

      await addFieldInSettings('数组', 'array');
      await addFieldInSettings('字典', 'dict');
      const dictRow = settingsFieldRow('字典');
      await dictRow.locator('[data-testid="config-dict-key-enum"]').click();
      await page.waitForTimeout(100);
      await dictRow.locator('[data-testid="config-dict-key-enum-target"]').selectOption('物品');
      const override = dictRow.locator('[data-testid="dict-override-toggle"][data-key="铁矿石"]');
      await override.check();
      await page.waitForTimeout(100);
      await dictRow.locator('[data-testid="dict-override-type"][data-key="铁矿石"]').selectOption('string');

      // 收起所有字段，截一张左栏字段面板；卡片显示字段在「类型」页签里配置。
      const expanded = page.locator('[data-testid="field-expand"][aria-expanded="true"]');
      while ((await expanded.count()) > 0) {
        await expanded.first().click();
        await page.waitForTimeout(30);
      }
      await page.evaluate(() => {
        const body = document.querySelector('.loom-settings-body');
        if (body) body.scrollTop = 0;
      });
      await page.waitForTimeout(200);
      await takeScreenshot('31-v2-enum-settings.png', tempRoot);

      await page.locator('[data-testid="settings-tab-type"]').click();
      for (const name of ['整数', '目标', '开关']) {
        // 该 testid 可能直接落在 checkbox 上，也可能落在 label 上；两种 DOM 都兼容。
        await page
          .locator(
            `input[data-testid="settings-card-field"][data-field-name="${name}"], [data-testid="settings-card-field"][data-field-name="${name}"] input[type="checkbox"]`,
          )
          .check();
      }
      await page.locator('[data-testid="card-field-move-up"][data-field-name="开关"]').click();
      await page.waitForTimeout(80);

      await page.locator('[data-testid="settings-save"]').click();
      await dialog.waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type'), '测试枚举');
    });

    await check('设置保存后的 schema 与 cardFields 正确', async () => {
      await waitForFile((file) => Boolean(file.types['测试枚举']), '自定义枚举类型保存');
      const file = await storedFile();
      assert.deepEqual(Object.keys(file.types), ['物品', '配方', '建筑', '测试枚举']);
      const schema = file.editor.schema['测试枚举'];
      assert.equal(Object.prototype.hasOwnProperty.call(schema, 'card'), false, '新格式不再写内禀 card');
      assert.equal(
        file.editor.sheets.some((sheet) => sheet.hiddenTypes?.includes('测试枚举')),
        false,
        '新建类型默认在当前页显示',
      );
      assert.deepEqual(schema.cardFields, ['整数', '开关', '目标']);
      assert.deepEqual(
        schema.fields.map((field) => [field.name, field.type]),
        [
          ['整数', 'integer'],
          ['小数', 'decimal'],
          ['长文本', 'string'],
          ['开关', 'boolean'],
          ['目标', 'enum'],
          ['文件', 'file'],
          ['数组', 'array'],
          ['字典', 'dict'],
        ],
      );
      const decimal = schema.fields.find((field) => field.name === '小数');
      assert.deepEqual(decimal.ticks, [5, 10, 15]);
      assert.equal(decimal.snapToTicks, true);
      const fileSpec = schema.fields.find((field) => field.name === '文件');
      assert.equal(fileSpec.rootMode, 'custom');
      assert.ok(String(fileSpec.rootPath).includes('loom-smoke'));
      assert.deepEqual(fileSpec.allowedExtensions, ['.png']);
      const dict = schema.fields.find((field) => field.name === '字典');
      assert.equal(dict.key.kind, 'enum');
      assert.equal(dict.key.enumType, '物品');
      assert.equal(dict.valueByKey['铁矿石'].type, 'string');
    });
  });

  /* ── 4. 检查器 8 种字段交互 ─────────────────────────────── */
  let customElementName = '';
  await section('检查器：8 种字段控件真实交互', async () => {
    await check('添加元素默认隐藏（不出现在画布），点击眼睛后显示', async () => {
      await openTypeFromRail('测试枚举');
      customElementName = await addElementFromSidebar();
      assert.ok(customElementName.length > 0);
      assert.equal(await page.locator('[data-testid="element-card"]').count(), 0, '新建元素默认不显示在画布');
      const item = sidebarItem('测试枚举', customElementName);
      assert.ok((await item.getAttribute('class')).includes('is-hidden'), '侧栏应标记未显示');
      await toggleSidebarVisibility('测试枚举', customElementName);
      await card('测试枚举', customElementName).waitFor({ timeout: 5000 });
    });

    await check('检查器按 schema 顺序渲染 8 个字段', async () => {
      assert.equal(await page.locator('[data-testid="inspector"]').count(), 1);
      const fields = await page.locator('[data-testid="inspector-field"]').evaluateAll((elements) =>
        elements.map((element) => [element.getAttribute('data-field-name'), element.getAttribute('data-field-type')]),
      );
      assert.deepEqual(fields, [
        ['整数', 'integer'],
        ['小数', 'decimal'],
        ['长文本', 'string'],
        ['开关', 'boolean'],
        ['目标', 'enum'],
        ['文件', 'file'],
        ['数组', 'array'],
        ['字典', 'dict'],
      ]);
    });

    await check('整数步进器 + / - 生效并写入数据', async () => {
      const field = inspectorField('整数');
      const input = field.locator('[data-testid="field-integer"]');
      assert.equal(await input.inputValue(), '3');
      await field.locator('[data-testid="field-integer-up"]').click();
      await field.locator('[data-testid="field-integer-up"]').click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '整数') === 5,
        '整数步进到 5',
      );
      assert.equal(await input.inputValue(), '5');
      await field.locator('[data-testid="field-integer-down"]').click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '整数') === 4,
        '整数步进回到 4',
      );
    });

    await check('小数滑动条：死区内吸附、死区外保留，数字输入不吸附且可超滑动条范围', async () => {
      const field = inspectorField('小数');
      assert.equal(await field.locator('.loom-slider-tick').count(), 3);
      const slider = field.locator('[data-testid="field-decimal-slider"]');
      // 0..20 → 死区半径 2：13 在 15 的 ±2 内 → 15；8 在 10 的 ±2 边界 → 10。
      await moveDecimalSlider(slider, 13);
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '小数') === 15,
        '小数吸附到刻度 15',
      );
      await moveDecimalSlider(slider, 8);
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '小数') === 10,
        '小数吸附到刻度 10（死区边界）',
      );
      // 7.5 / 12.5 / 0 / 20 都在所有刻度死区之外（距离 > 2），保持拖动值。
      for (const value of [7.5, 12.5, 0, 20]) {
        await moveDecimalSlider(slider, value);
        await waitForFile(
          (file) => fieldValue(file, '测试枚举', customElementName, '小数') === value,
          `死区外拖动值 ${value} 不被吸附`,
        );
      }
      const input = field.locator('[data-testid="field-decimal-input"]');
      await input.fill('13');
      await input.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '小数') === 13,
        '数字输入 13 不吸附到 15',
      );
      await input.fill('50');
      await input.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '小数') === 50,
        '小数数字输入到 50',
      );
      assert.equal(await slider.inputValue(), '20', '滑块应饱和在右端点 20');
    });

    await check('长文本 textarea 写入生效（字数计数展示已移除）', async () => {
      const field = inspectorField('长文本');
      const text = '这一段是用于验证长文本字段的多行说明。';
      const textarea = field.locator('[data-testid="field-string"]');
      await textarea.fill(text);
      await textarea.blur();
      await waitForFile(
        (file) => {
          const value = fieldValue(file, '测试枚举', customElementName, '长文本');
          // 文本字段值按多语言映射保存（zh-CN / en-US）。
          return value && typeof value === 'object' ? value['zh-CN'] === text : value === text;
        },
        '长文本写入',
      );
      assert.equal(await field.locator('.loom-char-count').count(), 0, '字数计数展示已移除');
    });

    await check('布尔开关点击即写入', async () => {
      const field = inspectorField('开关');
      const toggle = field.locator('[data-testid="field-switch"]');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      await toggle.click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '开关') === true,
        '布尔开关写入 true',
      );
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    });

    await check('枚举字段自动扩展目标元素并可查看卡片', async () => {
      const field = inspectorField('目标');
      assert.equal(await field.locator('[data-testid="field-reveal"]').count(), 1);
      const input = field.locator('[data-testid="field-enum-input"]');
      assert.equal(await input.inputValue(), '铁矿石');
      await input.fill('新物品X');
      await input.press('Enter');
      await waitForFile(
        (file) => Boolean(file.types['物品']?.['新物品X']) && fieldValue(file, '测试枚举', customElementName, '目标') === '新物品X',
        '枚举自动扩展创建物品「新物品X」',
      );
      await field.locator('[data-testid="field-reveal"]').click();
      await page.waitForTimeout(200);
      await waitFor(async () => (await selectedElementName()) === '新物品X', '查看卡片定位到目标元素');
      await card('物品', '新物品X').waitFor({ timeout: 5000 });
      // 回到自定义元素继续测文件 / 数组 / 字典。
      await openTypeFromRail('测试枚举');
      await selectSidebarElement('测试枚举', customElementName);
    });

    await check('文件地址：存在性提示、反斜杠归一、选择器相对路径、打开目录按钮', async () => {
      const field = inspectorField('文件');
      await waitFor(async () => (await field.locator('[data-testid="field-file-status"]').innerText()).includes('文件存在'), '文件存在提示');
      assert.equal(await field.locator('[data-testid="field-file-input"]').inputValue(), 'art/icon.png');
      await field.locator('[data-testid="field-file-input"]').fill('art\\missing.png');
      await field.locator('[data-testid="field-file-input"]').press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '文件') === 'art/missing.png',
        '反斜杠路径保存为正斜杠',
      );
      await waitFor(async () => (await field.locator('[data-testid="field-file-status"]').innerText()).includes('文件不存在'), '文件不存在提示');
      await field.locator('[data-testid="field-file-pick"]').click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', customElementName, '文件') === 'chosen.png',
        '文件选择器写入相对根目录的路径',
      );
      await waitFor(async () => (await field.locator('[data-testid="field-file-status"]').innerText()).includes('文件存在'), '选择后文件存在提示');
      const reveal = field.locator('[data-testid="field-file-reveal"]');
      assert.equal(await reveal.count(), 1);
      assert.equal(await reveal.isDisabled(), false);
    });

    await check('数组字段添加两项并能拖拽排序', async () => {
      const field = inspectorField('数组');
      await field.locator('[data-testid="field-array-add"]').click();
      await field.locator('[data-testid="field-array-add"]').click();
      await waitFor(async () => (await field.locator('[data-testid="field-row"]').count()) === 2, '数组出现两行');
      const first = field.locator('[data-testid="field-array-item-0"]');
      const second = field.locator('[data-testid="field-array-item-1"]');
      await first.fill('7');
      await first.press('Enter');
      await second.fill('3');
      await second.press('Enter');
      await waitForFile((file) => JSON.stringify(fieldValue(file, '测试枚举', customElementName, '数组')) === JSON.stringify([7, 3]), '数组写入 [7,3]');
      const row0 = field.locator('[data-testid="field-row"]').nth(0);
      const row1 = field.locator('[data-testid="field-row"]').nth(1);
      const box1 = await row1.boundingBox();
      const box0 = await row0.boundingBox();
      await page.mouse.move(box1.x + 10, box1.y + box1.height / 2);
      await page.mouse.down();
      await page.mouse.move(box1.x + 10, box0.y + 3, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      await waitForFile((file) => JSON.stringify(fieldValue(file, '测试枚举', customElementName, '数组')) === JSON.stringify([3, 7]), '数组拖拽排序为 [3,7]');
    });

    await check('字典字段：枚举键、按键覆盖值类型、添加与拖拽排序', async () => {
      const field = inspectorField('字典');
      await field.locator('[data-testid="field-dict-add"]').click();
      const pendingKey = field.locator('[data-testid="field-dict-new-key-input"]');
      await pendingKey.waitFor({ timeout: 3000 });
      await pendingKey.fill('铁矿石');
      await pendingKey.press('Enter');
      await waitForFile(
        (file) => Object.prototype.hasOwnProperty.call(fieldValue(file, '测试枚举', customElementName, '字典') ?? {}, '铁矿石'),
        '字典添加枚举键 铁矿石',
      );
      // 铁矿石被配置了 string 覆盖类型，值控件应是文本输入。
      const stringValue = field.locator('[data-testid="field-dict-value-0"]');
      assert.equal(await stringValue.getAttribute('type'), 'text');
      await stringValue.fill('备注文字');
      await stringValue.press('Enter');

      await field.locator('[data-testid="field-dict-add"]').click();
      const pendingKey2 = field.locator('[data-testid="field-dict-new-key-input"]');
      await pendingKey2.waitFor({ timeout: 3000 });
      await pendingKey2.fill('铜矿石');
      await pendingKey2.press('Enter');
      await waitFor(async () => (await field.locator('[data-testid="field-row"]').count()) === 2, '字典出现两行');
      const intValue = field.locator('[data-testid="field-dict-value-1"]');
      await intValue.fill('4');
      await intValue.press('Enter');
      await waitForFile(
        (file) => {
          const dict = fieldValue(file, '测试枚举', customElementName, '字典');
          return dict?.['铁矿石'] === '备注文字' && dict?.['铜矿石'] === 4;
        },
        '字典值按 valueByKey 使用不同类型',
      );

      const row0 = field.locator('[data-testid="field-row"]').nth(0);
      const row1 = field.locator('[data-testid="field-row"]').nth(1);
      // 字典在检查器底部，第二行可能落在窗口外（实测 y=899、高 46、窗口 900）。
      // scrollIntoViewIfNeeded 会认为「已部分可见」而不滚动，而应用是 overflow:hidden
      // 的全屏布局，文档本身也滚不动——必须滚动最近的溢出容器（检查器面板主体）。
      await row1.evaluate((el) => {
        let node = el.parentElement;
        while (node && node !== document.body) {
          const style = getComputedStyle(node);
          if (/(auto|scroll)/.test(style.overflowY)) {
            const elRect = el.getBoundingClientRect();
            const nodeRect = node.getBoundingClientRect();
            node.scrollTop += elRect.top + elRect.height / 2 - (nodeRect.top + node.clientHeight / 2);
            return;
          }
          node = node.parentElement;
        }
      });
      await page.waitForTimeout(250);
      const box0 = await row0.boundingBox();
      const box1 = await row1.boundingBox();
      const viewportHeight = await page.evaluate(() => window.innerHeight);
      assert.ok(
        box0 && box1 && box1.y + box1.height <= viewportHeight && box0.y >= 0,
        `两行都应滚动到视口内（viewport=${viewportHeight}，row0=${JSON.stringify(box0)}，row1=${JSON.stringify(box1)}）`,
      );
      await page.mouse.move(box1.x + 8, box1.y + box1.height / 2);
      await page.mouse.down();
      await page.mouse.move(box1.x + 8, box0.y + 3, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      try {
        await waitForFile(
          (file) => JSON.stringify(Object.keys(fieldValue(file, '测试枚举', customElementName, '字典'))) === JSON.stringify(['铜矿石', '铁矿石']),
          '字典拖拽排序改变键顺序',
        );
      } catch (error) {
        const file = await storedFile();
        const keys = Object.keys(fieldValue(file, '测试枚举', customElementName, '字典') ?? {});
        const rows = await field.locator('[data-testid="field-row"]').evaluateAll((nodes) =>
          nodes.map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()),
        );
        const boxes = await field.locator('[data-testid="field-row"]').evaluateAll((nodes) =>
          nodes.map((node) => {
            const r = node.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
          }),
        );
        throw new Error(
          `${error.message}\n  文件键序=${JSON.stringify(keys)}（期望 ["铜矿石","铁矿石"]）\n` +
            `  UI 行=${JSON.stringify(rows)}\n  行框=${JSON.stringify(boxes)}`,
        );
      }
      // 检查器里也应保持排序后的值类型。
      assert.equal(await field.locator('[data-testid="field-dict-value-0"]').inputValue(), '4');
      assert.equal(await field.locator('[data-testid="field-dict-value-1"]').inputValue(), '备注文字');
    });
  });

  /* ── 5. 自定义卡片 / 双击创建菜单 / 表格 ────────────────── */
  await section('自定义卡片、创建菜单与自定义表格', async () => {
    await check('卡片按 cardFields 显示字段，且顺序正确', async () => {
      const target = card('测试枚举', customElementName);
      await target.waitFor({ timeout: 5000 });
      const cardFields = await target.locator('.loom-el-field-name').evaluateAll((elements) =>
        elements.map((element) => element.textContent),
      );
      assert.deepEqual(cardFields, ['整数', '开关', '目标']);
    });

    await check('右键画布空白弹出创建菜单，新建卡片出现在右键附近并打开检查器', async () => {
      await collapseSidebar();
      await page.waitForTimeout(200);
      // 先验证双击空白不再打开创建菜单。
      const dblPoint = await findBlankPoint({ x: 420, y: 560 });
      await page.mouse.dblclick(dblPoint.x, dblPoint.y, { delay: 60 });
      await page.waitForTimeout(260);
      assert.equal(await page.locator('[data-testid="create-menu"]').count(), 0, '双击空白不应打开创建菜单');

      const point = await openCreateMenuAtBlank({ x: 420, y: 560 });
      const cardOptions = await page
        .locator('[data-testid="create-card-option"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-create-type')));
      assert.ok(cardOptions.includes('测试枚举'));
      const tableOptions = await page
        .locator('[data-testid="create-table-option"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-create-type')));
      assert.deepEqual(tableOptions.slice().sort(), ['物品', '配方', '建筑', '测试枚举'].sort(), '创建表格菜单应列出全部类型');
      await page.locator('[data-testid="create-card-option"][data-create-type="测试枚举"]').click();
      await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
      await page.waitForTimeout(250);
      const createdName = await selectedElementName();
      const createdCard = card('测试枚举', createdName);
      await createdCard.waitFor({ timeout: 5000 });
      const box = await createdCard.boundingBox();
      assert.ok(box, '新卡片应可见');
      assert.ok(
        Math.abs(box.x - point.x) <= 4 && Math.abs(box.y - point.y) <= 4,
        `卡片应靠近右键位置 ${point.x},${point.y}，实际 ${box.x},${box.y}`,
      );
      await waitForFile(
        (file) => Boolean(file.types['测试枚举']?.[createdName]),
        '右键新建卡片自动保存',
      );
    });

    await check('右键画布空白可新建该类型表格（行=元素、列=字段）', async () => {
      await collapseSidebar();
      const expectedRows = Object.keys((await storedFile()).types['测试枚举']).length;
      const point = await findBlankPoint({ x: 260, y: 360 });
      await page.mouse.click(point.x, point.y, { button: 'right' });
      await page.locator('[data-testid="create-menu"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="create-table-option"][data-create-type="测试枚举"]').click();
      await page.locator('[data-testid="loom-table"][data-table-type="测试枚举"]').waitFor({ timeout: 5000 });
      const table = page.locator('[data-testid="loom-table"][data-table-type="测试枚举"]');
      assert.equal(await table.getAttribute('data-table-columns'), '8');
      assert.equal(await table.getAttribute('data-table-rows'), String(expectedRows));
      const headers = await table.locator('[data-testid="table-col-header"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-col')),
      );
      assert.deepEqual(headers, ['整数', '小数', '长文本', '开关', '目标', '文件', '数组', '字典']);
      const rows = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-row')),
      );
      assert.equal(rows.length, expectedRows);
    });
  });

  /* ── 6. 示例工程、画布截图、引用箭头方向 ───────────────── */
  let dragSheetName = '';
  await section('示例工程与引用箭头', async () => {
    await loadExampleProject();

    await check('载入示例工程：27 张卡片、标题与画布可见', async () => {
      assert.equal(await page.title(), '精密装配 · 示例 · GraphCraft');
      assert.equal(await page.locator('.project-name-text').innerText(), '精密装配 · 示例');
      assert.equal(await page.locator('[data-testid="element-card"]').count(), 27);
      assert.ok((await page.locator('.empty-state').count()) === 0, '示例画布不应显示空状态');
      assert.ok((await page.locator('[data-testid="reference-arrow"]').count()) > 0);
    });

    await check('引用箭头方向：原料 物品→配方，产物 配方→物品', async () => {
      const arrows = await page.locator('[data-testid="reference-arrow"]').evaluateAll((groups) =>
        groups.map((group) => ({
          fromType: group.getAttribute('data-from-type'),
          fromName: group.getAttribute('data-from-name'),
          toType: group.getAttribute('data-to-type'),
          toName: group.getAttribute('data-to-name'),
          pathLength: group.querySelector('path')?.getAttribute('d')?.length ?? 0,
        })),
      );
      const has = (fromType, fromName, toType, toName) =>
        arrows.some(
          (arrow) =>
            arrow.fromType === fromType &&
            arrow.fromName === fromName &&
            arrow.toType === toType &&
            arrow.toName === toName,
        );
      assert.ok(
        has('物品', '铁矿石', '配方', '铁板熔炼'),
        `缺少「原料」箭头 物品 铁矿石 → 配方 铁板熔炼；实际箭头：${JSON.stringify(arrows.slice(0, 8))}`,
      );
      assert.ok(
        has('配方', '铁板熔炼', '物品', '铁板'),
        `缺少「产物」箭头 配方 铁板熔炼 → 物品 铁板；实际箭头：${JSON.stringify(arrows.slice(0, 8))}`,
      );
      assert.ok(!has('配方', '铁板熔炼', '物品', '铁矿石'), '原料箭头不应画成 配方→物品');
      assert.ok(arrows.every((arrow) => arrow.pathLength > 10), '箭头应有有效路径');
    });

    await check('保存示例画布截图 30-v2-canvas.png', async () => {
      await page.waitForTimeout(250);
      await takeScreenshot('30-v2-canvas.png');
    });
  });

  /* ── 7. 右键拖拽自动写字段（产物 / 原料） ──────────────── */
  await section('右键拖拽引用写入', async () => {
    await check('新建标签页并右键拖拽 配方→物品 自动写「产物」', async () => {
      const beforeTabs = await page.locator('.sheet-tab').count();
      await page.locator('.sheet-tab-add').click();
      await waitFor(async () => (await page.locator('.sheet-tab').count()) === beforeTabs + 1, '新增标签页');
      await page.waitForTimeout(250);
      dragSheetName = await currentSheetName();
      assert.notEqual(dragSheetName, '配方图');

      await createNamedElement('物品', '实验矿');
      await createNamedElement('配方', '实验配方');
      await card('物品', '实验矿').waitFor({ timeout: 5000 });
      await card('配方', '实验配方').waitFor({ timeout: 5000 });

      await rightDrag(card('配方', '实验配方'), card('物品', '实验矿'));
      await waitForFile(
        (file) => fieldValue(file, '配方', '实验配方', '产物')?.['实验矿'] === 1,
        '右键拖拽 配方→物品 写入 产物',
      );
    });

    await check('右键拖拽 物品→配方 自动写「原料」', async () => {
      await createNamedElement('物品', '实验矿2');
      await card('物品', '实验矿2').waitFor({ timeout: 5000 });
      await rightDrag(card('物品', '实验矿2'), card('配方', '实验配方'));
      await waitForFile(
        (file) => fieldValue(file, '配方', '实验配方', '原料')?.['实验矿2'] === 1,
        '右键拖拽 物品→配方 写入 原料',
      );
    });

    await check('新页上两条引用箭头方向正确且页面独立', async () => {
      const arrows = await page.locator('[data-testid="reference-arrow"]').evaluateAll((groups) =>
        groups.map((group) => ({
          fromType: group.getAttribute('data-from-type'),
          fromName: group.getAttribute('data-from-name'),
          toType: group.getAttribute('data-to-type'),
          toName: group.getAttribute('data-to-name'),
        })),
      );
      assert.ok(
        arrows.some(
          (arrow) =>
            arrow.fromType === '配方' && arrow.fromName === '实验配方' &&
            arrow.toType === '物品' && arrow.toName === '实验矿',
        ),
        `缺少 实验配方→实验矿 箭头：${JSON.stringify(arrows)}`,
      );
      assert.ok(
        arrows.some(
          (arrow) =>
            arrow.fromType === '物品' && arrow.fromName === '实验矿2' &&
            arrow.toType === '配方' && arrow.toName === '实验配方',
        ),
        `缺少 实验矿2→实验配方 箭头：${JSON.stringify(arrows)}`,
      );
      assert.equal(await page.locator('[data-testid="element-card"]').count(), 3);
    });
  });

  /* ── 8. 表格：行列排序、显隐、字典单元格写回 ────────────── */
  await section('表格视图与字典单元格', async () => {
    await switchSheet('配方矩阵');
    // 表格在示例里位于左上角，左栏打开时会盖住表头；表格操作前先收起左栏。
    await collapseSidebar();

    await check('表格行=元素、列=字段，初始顺序与示例一致', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      await table.waitFor({ timeout: 5000 });
      const file = await storedFile();
      const recipeNames = Object.keys(file.types['配方']);
      assert.equal(await table.getAttribute('data-table-columns'), '7');
      assert.equal(await table.getAttribute('data-table-rows'), String(recipeNames.length));
      assert.deepEqual(
        await table.locator('[data-testid="table-col-header"]').evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-col')),
        ),
        ['类型', '生产建筑', '每批耗时', '原料', '产物', '优先级', '所需科技'],
      );
      const rowHeads = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-row')),
      );
      assert.deepEqual(rowHeads.slice(0, 9), [
        '铁矿开采',
        '铜矿开采',
        '煤炭开采',
        '铁板熔炼',
        '铜线拉制',
        '钢锭冶炼',
        '齿轮加工',
        '电路板蚀刻',
        '机械组件装配',
      ]);
      assert.ok(rowHeads.includes('实验配方'), '右键测试新建的配方应被表格 reconcile 追加为可见行');
    });

    await check('拖动列标题调整列顺序并写回表格元数据', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const source = table.locator('[data-testid="table-col-header"][data-col="配方类型"]');
      const box = await source.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
      await page.mouse.move(box.x + box.width / 2 + 145, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      const order = await table.locator('[data-testid="table-col-header"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-col')),
      );
      assert.deepEqual(order, ['生产建筑', '类型', '每批耗时', '原料', '产物', '优先级', '所需科技']);
      await waitForFile(
        (file) => JSON.stringify(tableFromFile(file, '配方矩阵', '配方')?.columnOrder) === JSON.stringify(order),
        '列顺序写回 editor.tables',
      );
    });

    await check('拖动行标题调整行顺序并写回表格元数据', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const source = table.locator('[data-testid="table-row-head"][data-row="铁矿开采"]');
      const box = await source.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + 60, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 60, box.y + box.height / 2 + 16, { steps: 4 });
      await page.mouse.move(box.x + 60, box.y + box.height / 2 + 38, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(300);
      const order = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-row')),
      );
      assert.deepEqual(order.slice(0, 2), ['铜矿开采', '铁矿开采']);
      await waitForFile(
        (file) => JSON.stringify(tableFromFile(file, '配方矩阵', '配方')?.rowOrder) === JSON.stringify(order),
        '行顺序写回 editor.tables',
      );
    });

    await check('眼睛隐藏列 / 行后可在行列设置里恢复', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const totalRows = Number(await table.getAttribute('data-table-rows'));
      await table.locator('[data-testid="table-col-hide"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-col-header"]').count()) === 6,
        '隐藏「每批耗时」列',
      );
      await table.locator('[data-testid="table-settings-btn"]').click();
      const popover = page.locator('[data-testid="table-settings-popover"]');
      await popover.waitFor({ timeout: 5000 });
      await popover.locator('[data-testid="table-settings-col-toggle"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-col-header"]').count()) === 7,
        '恢复「每批耗时」列',
      );
      await popover.locator('[data-testid="table-settings-close"]').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });

      await table.locator('[data-testid="table-row-hide"][data-row="铜矿开采"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-row-head"]').count()) === totalRows - 1,
        '隐藏「铜矿开采」行',
      );
      await table.locator('[data-testid="table-settings-btn"]').click();
      const popover2 = page.locator('[data-testid="table-settings-popover"]');
      await popover2.waitFor({ timeout: 5000 });
      await popover2.locator('[data-testid="table-settings-row-toggle"][data-row="铜矿开采"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-row-head"]').count()) === totalRows,
        '恢复「铜矿开采」行',
      );
      await popover2.locator('[data-testid="table-settings-close"]').click();
      await popover2.waitFor({ state: 'detached', timeout: 3000 });
    });

    await check('保存表格截图 32-v2-table.png', async () => {
      await page.waitForTimeout(200);
      await takeScreenshot('32-v2-table.png');
    });

    await check('表格字典单元格编辑直接写回元素数据', async () => {
      const table = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const cell = table.locator(
        '[data-testid="table-cell"][data-row="铁板熔炼"][data-col="原料"] [data-testid="table-dict-cell"]',
      );
      await cell.click();
      const popover = page.locator('[data-testid="table-dict-popover"]');
      await popover.waitFor({ timeout: 5000 });
      const row = popover.locator('[data-dict-key="铁矿石"]');
      await row.waitFor({ timeout: 3000 });
      const valueInput = row.locator('[data-testid="table-scalar-input"]');
      assert.equal(await valueInput.inputValue(), '2');
      await valueInput.fill('5');
      await valueInput.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁板熔炼', '原料')?.['铁矿石'] === 5,
        '表格字典单元格写回 铁板熔炼 原料 铁矿石 = 5',
      );
      await takeScreenshot('33-v2-table-dict.png');
      await popover.locator('.loom-table-pop-close').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });
    });

    await check('检查器读取到表格里修改后的字典值', async () => {
      await switchSheet('配方图');
      await card('配方', '铁板熔炼').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const field = inspectorField('原料');
      await field.waitFor({ timeout: 5000 });
      assert.equal(await field.locator('[data-testid="field-dict-value-0"]').inputValue(), '5');
    });
  });

  /* ── 9. 自动扩展、删除保护、Ctrl+D / Ctrl+C+V 复制重连 ─── */
  await section('引用网络：自动扩展、删除保护与多选复制', async () => {
    await check('配方原料输入新物品时自动扩展创建物品元素', async () => {
      await card('配方', '铁矿开采').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const field = inspectorField('原料');
      await field.locator('[data-testid="field-dict-add"]').click();
      const pending = field.locator('[data-testid="field-dict-new-key-input"]');
      await pending.waitFor({ timeout: 3000 });
      await pending.fill('自动扩展矿');
      await pending.press('Enter');
      await waitForFile(
        (file) =>
          Boolean(file.types['物品']?.['自动扩展矿']) &&
          fieldValue(file, '配方', '铁矿开采', '原料')?.['自动扩展矿'] === 1,
        '配方原料自动扩展新物品',
      );
      await card('物品', '自动扩展矿').waitFor({ timeout: 5000 });
    });

    await check('关闭 autoExtend 后输入未知物品被拒绝并提示', async () => {
      await openTypeFromRail('配方');
      await page.locator('[data-testid="sidebar-settings"]').click();
      const dialog = page.locator('[data-testid="settings-panel"]');
      await dialog.waitFor({ timeout: 5000 });
      const row = settingsFieldRow('原料');
      await row.waitFor({ timeout: 5000 });
      const expand = row.locator('[data-testid="field-expand"]');
      if ((await expand.getAttribute('aria-expanded')) !== 'true') await expand.click();
      const autoExtend = row.locator('[data-testid="config-dict-key-auto-extend"]');
      await autoExtend.click();
      assert.equal(await autoExtend.getAttribute('aria-checked'), 'false');
      await page.locator('[data-testid="settings-save"]').click();
      await dialog.waitFor({ state: 'detached', timeout: 5000 });
      await waitForFile(
        (file) => {
          const schema = file.editor.schema['配方'];
          const field = schema.fields.find((item) => item.name === '原料');
          return field?.key?.autoExtend === false;
        },
        '配方 原料 autoExtend=false 持久化',
      );
      await collapseSidebar();

      await card('配方', '铁矿开采').click();
      const field = inspectorField('原料');
      await field.locator('[data-testid="field-dict-add"]').click();
      const pending = field.locator('[data-testid="field-dict-new-key-input"]');
      await pending.waitFor({ timeout: 3000 });
      await pending.fill('禁止扩展矿');
      await pending.press('Enter');
      const toast = await waitToast('自动扩展', 'autoExtend=false 拒绝提示');
      assert.ok(toast.includes('未开启自动扩展'), `提示应说明未开启自动扩展，实际：${toast}`);
      await page.waitForTimeout(500);
      const file = await storedFile();
      assert.ok(!file.types['物品']?.['禁止扩展矿'], '被拒绝时不应创建物品元素');
      assert.ok(!fieldValue(file, '配方', '铁矿开采', '原料')?.['禁止扩展矿'], '被拒绝时不应写入原料');
    });

    await check('删除被引用元素被拒绝并提示引用数量', async () => {
      await card('物品', '铁矿石').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="inspector-delete"]').click();
      const toast = await waitToast('仍被', '引用删除保护提示');
      assert.ok(toast.includes('引用'), `提示应包含引用数量，实际：${toast}`);
      assert.equal(await card('物品', '铁矿石').count(), 1);
      await waitForFile((file) => Boolean(file.types['物品']?.['铁矿石']), '被引用元素仍存在');
    });

    await check('Ctrl+D 多选复制后内部引用重连、外部引用挂副本', async () => {
      await card('配方', '铁板熔炼').click();
      await card('物品', '铁矿石').click({ modifiers: ['Shift'] });
      await waitFor(
        async () => (await page.locator('.multi-action-count').innerText()).includes('已选 2 张卡片'),
        '多选两张卡片',
      );
      await page.keyboard.press('Control+d');
      await waitForFile(
        (file) => Boolean(file.types['配方']?.['铁板熔炼 副本']) && Boolean(file.types['物品']?.['铁矿石 副本']),
        'Ctrl+D 复制出配方与物品副本',
      );
      const file = await storedFile();
      assert.deepEqual(fieldValue(file, '配方', '铁板熔炼 副本', '原料'), { '铁矿石 副本': 5 });
      assert.deepEqual(fieldValue(file, '配方', '铁板熔炼 副本', '产物'), { 铁板: 1 });
      assert.deepEqual(fieldValue(file, '配方', '铁矿开采', '产物'), { 铁矿石: 2, '铁矿石 副本': 2 });
    });

    await check('Ctrl+C / Ctrl+V 多选复制同样迁移引用', async () => {
      await card('配方', '铜矿开采').click();
      await card('物品', '铜矿石').click({ modifiers: ['Shift'] });
      await waitFor(
        async () => (await page.locator('.multi-action-count').innerText()).includes('已选 2 张卡片'),
        '再次多选两张卡片',
      );
      await page.keyboard.press('Control+c');
      await waitToast('已复制 2 张卡片', 'Ctrl+C 复制提示');
      await page.keyboard.press('Control+v');
      await waitForFile(
        (file) => Boolean(file.types['配方']?.['铜矿开采 副本']) && Boolean(file.types['物品']?.['铜矿石 副本']),
        'Ctrl+V 粘贴出配方与物品副本',
      );
      const file = await storedFile();
      assert.deepEqual(fieldValue(file, '配方', '铜矿开采 副本', '产物'), { '铜矿石 副本': 2 });
      assert.equal(fieldValue(file, '配方', '铜线拉制', '原料')?.['铜矿石'], 1);
      assert.equal(fieldValue(file, '配方', '铜线拉制', '原料')?.['铜矿石 副本'], 1);
    });

    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  });

  /* ── 10. 导出 JSON / 重新打开 / 旧 v1 文件 / PNG ──────────── */
  await section('工程文件：导出、重新打开、旧格式错误与 PNG', async () => {
    let exported = null;

    await check('导出 JSON 的键顺序为 name→types→editor，业务数据与编辑器元数据分离', async () => {
      await setDialogPaths({ savePath: exportJsonPath });
      await page.locator('[aria-label="导出"]').click();
      await page.getByRole('menuitem', { name: /^JSON 文件$/ }).click();
      await waitToast('JSON 文件已导出', 'JSON 导出成功提示');
      await waitFor(() => fs.existsSync(exportJsonPath), 'JSON 导出文件写入磁盘');
      exported = JSON.parse(fs.readFileSync(exportJsonPath, 'utf8'));
      assert.deepEqual(Object.keys(exported), ['name', 'types', 'editor']);
      assert.equal(exported.name, '精密装配 · 示例');
      assert.deepEqual(Object.keys(exported.types), [
        '物品',
        '配方',
        '建筑',
        '科技',
      ]);
      assert.deepEqual(Object.keys(exported.editor.schema), Object.keys(exported.types));
      assert.equal(exported.editor.format, 'recipe-loom');
      assert.equal(exported.editor.version, 3);
      assert.ok(Array.isArray(exported.editor.sheets));
      for (const type of Object.values(exported.types)) {
        for (const values of Object.values(type)) {
          assert.ok(!('editor' in values) && !('visible' in values) && !('positions' in values));
        }
      }
      assert.equal(exported.types['配方']['铁板熔炼']['原料']['铁矿石'], 5);
      assert.equal(exported.types['配方']['铁矿开采']['产物']['铁矿石 副本'], 2);
      assert.equal(exported.types['配方']['铜线拉制']['原料']['铜矿石 副本'], 1);
      const matrixSheet = exported.editor.sheets.find((sheet) => sheet.name === '配方矩阵');
      assert.ok(matrixSheet, 'editor.sheets 应包含「配方矩阵」');
      const recipeTable = matrixSheet.tables.find((table) => table.enumType === '配方');
      assert.ok(recipeTable, '表格元数据应在 editor.sheets[].tables');
      assert.equal(recipeTable.columnOrder.length, 7);
      assert.equal(recipeTable.rowOrder.length, Object.keys(exported.types['配方']).length);
      assert.deepEqual(recipeTable.hiddenColumns, []);
      assert.deepEqual(recipeTable.hiddenRows, []);
      assert.equal(typeof matrixSheet.visible, 'object');
      assert.equal(typeof matrixSheet.positions, 'object');
      await waitFor(async () => (await page.title()) === 'export-v2 · GraphCraft', '导出 JSON 绑定后标题切为实际文件名');
      assert.equal(await page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await page.locator('.filename-suffix').innerText(), '.json');
    });

    await check('导出即绑定文件：导出后编辑自动写回导出文件，重新打开仍保留', async () => {
      await openTypeFromRail('配方');
      await addElementFromSidebar();
      await renameSelectedElement('临时编辑元素');
      await waitForFile((file) => Boolean(file.types['配方']?.['临时编辑元素']), '导出后编辑写入本机存档');
      // 新增行为：导出即绑定文件，后续编辑由自动保存原子写回该导出文件（无需再手动导出副本）。
      const diskAfterEdit = await waitFor(
        () => {
          try {
            const onDisk = JSON.parse(fs.readFileSync(exportJsonPath, 'utf8'));
            return onDisk.types['配方']?.['临时编辑元素'] ? onDisk : null;
          } catch {
            return null;
          }
        },
        '导出绑定后的编辑自动写回导出文件',
      );
      assert.ok(diskAfterEdit.types['配方']?.['临时编辑元素']);
      await setDialogPaths({ openProjectPath: exportJsonPath });
      await page.locator('[aria-label="打开"]').click();
      await waitToast('已打开「export-v2」', '重新打开导出 JSON');
      const file = await waitForFile(
        (snapshot) => Boolean(snapshot.types['配方']?.['铁板熔炼 副本']) && Boolean(snapshot.types['配方']?.['临时编辑元素']),
        '打开后恢复导出文件当前内容（含自动保存的编辑）',
      );
      assert.equal(file.name, '精密装配 · 示例');
      assert.equal(await page.title(), 'export-v2 · GraphCraft');
      assert.equal(await page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await page.locator('.filename-suffix').innerText(), '.json');
      await collapseSidebar();
      await card('配方', '铜矿开采').click();
      await page.keyboard.press('Control+d');
      await waitForFile(
        (snapshot) => Boolean(snapshot.types['配方']?.['铜矿开采 副本 2']),
        '打开导出工程后继续编辑（再次复制）',
      );
    });

    await check('打开旧 v1 / 缺少 editor 的 JSON 报友好错误且不破坏当前文档', async () => {
      const beforeTitle = await page.title();
      const beforeFile = await storedFile();
      const beforeCards = await page.locator('[data-testid="element-card"]').count();
      await setDialogPaths({ openProjectPath: legacyFixture });
      await page.locator('[aria-label="打开"]').click();
      const toast = await waitToast('打开失败', '旧 v1 文件错误提示');
      assert.ok(
        toast.includes('v2') || toast.includes('editor') || toast.includes('旧版本'),
        `错误提示应说明缺少 v2 / editor，实际：${toast}`,
      );
      await page.waitForTimeout(500);
      assert.equal(await page.title(), beforeTitle);
      assert.equal(await page.locator('[data-testid="element-card"]').count(), beforeCards);
      const afterFile = await storedFile();
      assert.deepEqual(afterFile, beforeFile, '打开失败后当前文档不应被改动');
    });

    await check('导出 PNG 高清图：文件头有效且尺寸大于 1000×500', async () => {
      await setDialogPaths({ savePath: exportPngPath });
      await page.locator('[aria-label="导出"]').click();
      await page.getByRole('menuitem', { name: /PNG 高清图/ }).click();
      const outcome = await waitFor(
        async () => {
          const locator = page.locator('.toast-message');
          if ((await locator.count()) === 0) return null;
          const text = await locator.last().innerText().catch(() => '');
          if (text.includes('PNG 高清图已导出')) return { ok: true, text };
          if (text.includes('导出图片失败') || text.includes('导出失败')) return { ok: false, text };
          return null;
        },
        'PNG 导出结束',
        30000,
      );
      if (!outcome.ok) throw new Error(`PNG 导出失败（应用提示）：${outcome.text}`);
      await waitFor(() => fs.existsSync(exportPngPath), 'PNG 文件写入磁盘');
      const bytes = fs.readFileSync(exportPngPath);
      assert.ok(bytes.length > 10000);
      assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      assert.ok(width > 1000 && height > 500, `PNG 尺寸应大于 1000×500，实际 ${width}×${height}`);
    });
  });

  /* ── 11. 标签页独立显隐 / 位置、撤销重做、缩放、主题 ────── */
  await section('标签页、撤销重做、缩放与主题', async () => {
    await switchSheet('配方图');

    await check('同一元素在不同标签页的可见性与位置互相独立', async () => {
      const fileBefore = await storedFile();
      const sheet1 = sheetFromFile(fileBefore, '配方图');
      const originalPos = sheet1.positions['物品']?.['铁矿石'];
      assert.ok(originalPos, '示例第一页应有 铁矿石 位置');
      assert.ok(sheet1.visible['物品']?.includes('铁矿石'), '示例第一页应显示 铁矿石');

      await switchSheet(dragSheetName);
      await openTypeFromRail('物品');
      const item = sidebarItem('物品', '铁矿石');
      if ((await item.getAttribute('class')).includes('is-hidden')) {
        await toggleSidebarVisibility('物品', '铁矿石');
      }
      await card('物品', '铁矿石').waitFor({ timeout: 5000 });
      await collapseSidebar();
      const page3Before = await waitForFile(
        (snapshot) => sheetFromFile(snapshot, dragSheetName)?.positions['物品']?.['铁矿石'] ?? null,
        '第三页 铁矿石 位置持久化',
      );
      const beforePos = page3Before.editor.sheets.find((sheet) => sheet.name === dragSheetName).positions['物品']['铁矿石'];
      const box = await card('物品', '铁矿石').boundingBox();
      assert.ok(box);
      await dragBox(box, 80, 60);
      const movedFile = await waitForFile(
        (snapshot) => {
          const position = sheetFromFile(snapshot, dragSheetName)?.positions['物品']?.['铁矿石'];
          return position && (position.x !== beforePos.x || position.y !== beforePos.y) ? position : null;
        },
        '第三页拖动改变该页位置',
      );
      const movedPos = movedFile.editor.sheets.find((sheet) => sheet.name === dragSheetName).positions['物品']['铁矿石'];
      assert.notDeepEqual(movedPos, beforePos);

      const afterFile = await storedFile();
      assert.deepEqual(
        sheetFromFile(afterFile, '配方图').positions['物品']['铁矿石'],
        originalPos,
        '第一页位置不应被第三页拖动影响',
      );
      await switchSheet('配方图');
      assert.equal(await card('物品', '铁矿石').count(), 1);
    });

    await check('新建 / 切换 / 删除标签页，每页初始为空且互不影响', async () => {
      const beforeTabs = await page.locator('.sheet-tab').count();
      await page.locator('.sheet-tab-add').click();
      await waitFor(async () => (await page.locator('.sheet-tab').count()) === beforeTabs + 1, '新增标签页');
      await page.waitForTimeout(200);
      const addedName = await currentSheetName();
      assert.ok(addedName.startsWith('画布页'));
      assert.equal(await page.locator('[data-testid="element-card"]').count(), 0);
      assert.equal(await page.locator('[data-testid="loom-table"]').count(), 0);
      assert.ok((await page.locator('.empty-state').count()) >= 1);
      await switchSheet('配方图');
      assert.ok((await page.locator('[data-testid="element-card"]').count()) > 0);
      const addedTab = await sheetTabLocator(addedName);
      await addedTab.locator('.sheet-tab-close').click();
      await waitFor(async () => (await page.locator('.sheet-tab').count()) === beforeTabs, '删除新增标签页');
      assert.equal(await currentSheetName(), '配方图');
      assert.equal(await sheetTabLocator(addedName).catch(() => null), null);
    });

    await check('Ctrl+Z / Ctrl+Shift+Z 撤销重做字段编辑', async () => {
      await collapseSidebar();
      await card('配方', '铁矿开采').click();
      const field = inspectorField('每批耗时');
      const input = field.locator('[data-testid="field-decimal-input"]');
      await input.fill('7.5');
      await input.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁矿开采', '每批耗时') === 7.5,
        '字段编辑为 7.5',
      );
      await clickCanvasBlank(720, 780);
      await page.keyboard.press('Control+z');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁矿开采', '每批耗时') === 4,
        'Ctrl+Z 撤销字段编辑',
      );
      await page.keyboard.press('Control+Shift+z');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁矿开采', '每批耗时') === 7.5,
        'Ctrl+Shift+Z 重做字段编辑',
      );
    });

    await check('Ctrl+Z / Ctrl+Shift+Z 撤销重做卡片移动', async () => {
      await card('配方', '铁矿开采').click();
      const beforeFile = await storedFile();
      const beforePos = sheetFromFile(beforeFile, '配方图').positions['配方']['铁矿开采'];
      const box = await card('配方', '铁矿开采').boundingBox();
      assert.ok(box);
      await dragBox(box, 70, 50);
      await waitForFile(
        (file) => {
          const position = sheetFromFile(file, '配方图').positions['配方']['铁矿开采'];
          return position && (position.x !== beforePos.x || position.y !== beforePos.y) ? position : null;
        },
        '拖动改变卡片位置',
      );
      // 拖动结束后的位置还会再落定一次（惯性 / 吸附 / 指针收尾），
      // 直接拿「第一次变化」的值当基准，重做比较必然不等。等保存稳定后再取。
      await page.waitForTimeout(700);
      const settledFile = await storedFile();
      const movedPos = sheetFromFile(settledFile, '配方图').positions['配方']['铁矿开采'];
      await clickCanvasBlank(720, 780);
      await page.keyboard.press('Control+z');
      await waitForFile(
        (file) => JSON.stringify(sheetFromFile(file, '配方图').positions['配方']['铁矿开采']) === JSON.stringify(beforePos),
        '撤销卡片移动',
      );
      await page.keyboard.press('Control+Shift+z');
      try {
        await waitForFile(
          (file) => JSON.stringify(sheetFromFile(file, '配方图').positions['配方']['铁矿开采']) === JSON.stringify(movedPos),
          '重做卡片移动',
        );
      } catch (error) {
        const file = await storedFile();
        const current = sheetFromFile(file, '配方图').positions['配方']['铁矿开采'];
        const domBox = await card('配方', '铁矿开采').boundingBox();
        throw new Error(
          `${error.message}\n  文件位置=${JSON.stringify(current)}（期望 ${JSON.stringify(movedPos)}；撤销目标 ${JSON.stringify(beforePos)}）` +
            `\n  DOM 框=${JSON.stringify(domBox)}`,
        );
      }
    });

    await check('缩放 / 100% / 适应全部按钮改变当前页视野', async () => {
      await page.keyboard.press('Escape');
      const baseFile = await storedFile();
      const baseViewport = sheetFromFile(baseFile, '配方图').viewport;
      await page.locator('[aria-label="放大画布"]').click();
      const zoomed = await waitForFile(
        (file) => {
          const viewport = sheetFromFile(file, '配方图').viewport;
          return viewport && viewport.zoom > baseViewport.zoom + 0.05 ? viewport : null;
        },
        '放大画布改变 zoom',
      );
      const zoomedViewport = sheetFromFile(zoomed, '配方图').viewport;
      await page.locator('[aria-label="缩小画布"]').click();
      await waitForFile(
        (file) => {
          const viewport = sheetFromFile(file, '配方图').viewport;
          return viewport && viewport.zoom < zoomedViewport.zoom - 0.02;
        },
        '缩小画布改变 zoom',
      );
      await page.locator('[aria-label="恢复到 100%"]').click();
      await waitForFile(
        (file) => Math.abs(sheetFromFile(file, '配方图').viewport.zoom - 1) < 1e-6,
        '恢复到 100%',
      );
      const resetFile = await storedFile();
      const resetViewport = sheetFromFile(resetFile, '配方图').viewport;
      await page.locator('[aria-label="适应全部卡片"]').click();
      await waitForFile(
        (file) => {
          const viewport = sheetFromFile(file, '配方图').viewport;
          return (
            viewport &&
            (Math.abs(viewport.zoom - 1) > 1e-6 ||
              Math.abs(viewport.x - resetViewport.x) > 1 ||
              Math.abs(viewport.y - resetViewport.y) > 1)
          );
        },
        '适应全部卡片改变视野',
      );
    });

    await check('深色 / 浅色主题切换并持久化', async () => {
      const before = await page.evaluate(() => document.documentElement.dataset.theme);
      await page.locator('.theme-toggle').click();
      await waitFor(
        async () => (await page.evaluate(() => document.documentElement.dataset.theme)) !== before,
        '主题切换',
      );
      const after = await page.evaluate(() => document.documentElement.dataset.theme);
      assert.ok(after === 'light' || after === 'dark');
      await waitFor(
        async () => (await page.evaluate(() => localStorage.getItem('recipe-loom:theme'))) === after,
        '主题写入本地存储',
      );
      await page.waitForTimeout(250);
      await takeScreenshot('34-v2-theme.png');
    });
  });

  /* ── 12. 关闭并重启：项目、主题、当前页与数据恢复 ────────── */
  await section('重启恢复', async () => {
    let beforeClose = null;
    await check('点击自绘关闭按钮关闭窗口', async () => {
      await page.waitForTimeout(700);
      const closePromise = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 15000);
        app.once('close', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      await page.locator('.window-controls [aria-label="关闭"]').click();
      const closed = await closePromise;
      assert.equal(closed, true, '点击关闭按钮应关闭 Electron 窗口并退出应用');
      app = null;
      page = null;
    });

    await check('重启后项目、主题、当前标签页和修改过的数据恢复', async () => {
      beforeClose = beforeClose ?? null;
      await launchApp('重启后');
      await waitForAppReady();
      const file = await storedFile();
      assert.equal(await page.title(), 'export-v2 · GraphCraft');
      assert.equal(await page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await page.locator('.filename-suffix').innerText(), '.json');
      assert.equal(await currentSheetName(), '配方图');
      const theme = await page.evaluate(() => document.documentElement.dataset.theme);
      const savedTheme = await page.evaluate(() => localStorage.getItem('recipe-loom:theme'));
      assert.equal(theme, savedTheme);
      assert.equal(file.name, '精密装配 · 示例');
      assert.ok(file.types['配方']?.['铁板熔炼 副本'], '重启后副本元素应恢复');
      assert.equal(fieldValue(file, '配方', '铁矿开采', '每批耗时'), 7.5);
      assert.equal(fieldValue(file, '配方', '铁板熔炼', '原料')?.['铁矿石'], 5);
      assert.equal(fieldValue(file, '配方', '铁矿开采', '原料')?.['自动扩展矿'], 1);
      assert.ok((await page.locator('[data-testid="element-card"]').count()) > 0);
    });
  });

  /* ── 13. 表格按字段类型自适应列宽 ─────────────────────────── */
  await section('表格自适应列宽', async () => {
    await switchSheet('配方矩阵');
    const recipeTable = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
    await recipeTable.waitFor({ timeout: 5000 });
    await collapseSidebar();

    await check('示例「配方」表按字段类型分配列宽（根宽 1088）且表头/单元格严格对齐', async () => {
      const metrics = await readTableMetrics(recipeTable);
      assert.deepEqual(
        metrics.headers.map((header) => header.col),
        ['生产建筑', '类型', '每批耗时', '原料', '产物', '优先级', '所需科技'],
      );
      assert.equal(metrics.width, 1088, `根宽应为 168 + 124 + 124 + 100 + 176 + 176 + 96 + 124 = 1088，实际 ${metrics.width}`);
      assert.deepEqual(
        metrics.headers.map((header) => header.width),
        [124, 124, 100, 176, 176, 96, 124],
        `列宽应按字段类型分配（enum/decimal/dict/integer），实际 ${metrics.headers.map((header) => header.width).join('/')}`,
      );
      assert.equal(metrics.rowHeadWidth, 168, '元素名列固定宽 168');
      assert.equal(metrics.cells.length, metrics.headers.length);
      let cursor = 168;
      metrics.headers.forEach((header, index) => {
        const cell = metrics.cells[index];
        assert.equal(cell.col, header.col, `第 ${index + 1} 列表头与单元格字段应一致`);
        assert.ok(
          Math.abs(cell.left - header.left) < 1,
          `第 ${index + 1} 列表头 x=${header.left.toFixed(2)} 与单元格 x=${cell.left.toFixed(2)} 应对齐`,
        );
        assert.ok(
          Math.abs(cell.width - header.width) < 1,
          `第 ${index + 1} 列表头宽 ${header.width} 与单元格宽 ${cell.width} 应一致`,
        );
        assert.ok(Math.abs(header.left - cursor) < 1, `第 ${index + 1} 列左边界应为 ${cursor}，实际 ${header.left}`);
        cursor += header.width;
      });
      assert.equal(cursor, 1088, '所有可见列宽度之和应等于表格根宽');
    });

    await check('隐藏 100px 的「每批耗时」列后根宽减少 100，恢复后回到 1088', async () => {
      await recipeTable.locator('[data-testid="table-col-hide"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await recipeTable.locator('[data-testid="table-col-header"]').count()) === 6,
        '隐藏「每批耗时」列',
      );
      const hidden = await readTableMetrics(recipeTable);
      assert.equal(hidden.width, 988, `隐藏 100px 列后根宽应为 988，实际 ${hidden.width}`);
      assert.deepEqual(
        hidden.headers.map((header) => header.width),
        [124, 124, 176, 176, 96, 124],
      );
      assert.equal(hidden.headers.reduce((sum, header) => sum + header.width, 168), 988);

      await recipeTable.locator('[data-testid="table-settings-btn"]').click();
      const popover = page.locator('[data-testid="table-settings-popover"]');
      await popover.waitFor({ timeout: 5000 });
      await popover.locator('[data-testid="table-settings-col-toggle"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await recipeTable.locator('[data-testid="table-col-header"]').count()) === 7,
        '恢复「每批耗时」列',
      );
      await popover.locator('[data-testid="table-settings-close"]').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });

      const restored = await readTableMetrics(recipeTable);
      assert.equal(restored.width, 1088);
      assert.deepEqual(
        restored.headers.map((header) => header.width),
        [124, 124, 100, 176, 176, 96, 124],
      );
      await waitForFile(
        (file) => (tableFromFile(file, '配方矩阵', '配方')?.hiddenColumns?.length ?? -1) === 0,
        '恢复列写回 hiddenColumns=[]',
      );
    });

    await check('不等宽列真实拖拽排序：提交 columnOrder、根宽不变且宽度跟随字段类型', async () => {
      const source = recipeTable.locator('[data-testid="table-col-header"][data-col="配方类型"]');
      const target = recipeTable.locator('[data-testid="table-col-header"][data-col="产物"]');
      const sourceBox = await source.boundingBox();
      const targetBox = await target.boundingBox();
      assert.ok(sourceBox && targetBox, '拖拽起点 / 终点列头应可见');
      const startX = sourceBox.x + sourceBox.width / 2;
      const startY = sourceBox.y + sourceBox.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 20, startY, { steps: 4 });
      await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 12 });
      await page.mouse.up();
      await page.waitForTimeout(350);

      const expectedOrder = ['生产建筑', '每批耗时', '原料', '产物', '类型', '优先级', '所需科技'];
      const order = await recipeTable
        .locator('[data-testid="table-col-header"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-col')));
      assert.deepEqual(order, expectedOrder);
      const metrics = await readTableMetrics(recipeTable);
      assert.equal(metrics.width, 1088, '列顺序改变不应改变表格根宽');
      assert.deepEqual(
        metrics.headers.map((header) => header.width),
        [124, 100, 176, 176, 124, 96, 124],
        '列宽应跟随各列字段类型，而不是跟随位置',
      );
      metrics.headers.forEach((header, index) => {
        assert.ok(
          Math.abs(metrics.cells[index].left - header.left) < 1,
          `重排后第 ${index + 1} 列表头与单元格应对齐`,
        );
      });
      await waitForFile(
        (file) => JSON.stringify(tableFromFile(file, '配方矩阵', '配方')?.columnOrder) === JSON.stringify(expectedOrder),
        '不等宽列拖拽后的 columnOrder 写回',
      );
    });
  });

  /* ── 14. 900px 窄窗口：左栏 / 检查器 / Rail / 底栏 ─────────── */
  await section('900px 窄窗口基础检查', async () => {
    await check('左栏 + 检查器不遮 Rail，底栏标签与缩放读数仍可见', async () => {
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(900, 700);
      });
      await page.waitForTimeout(500);
      const viewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      assert.deepEqual([viewport.w, viewport.h], [900, 700]);

      await openTypeFromRail('配方');
      await sidebarItem('配方', '铁矿开采').locator('.sidebar-item-main').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);

      const layout = await page.evaluate(() => {
        const rectOf = (selector) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
        };
        const hit = (rect) => {
          if (!rect) return null;
          const element = document.elementFromPoint(rect.x + rect.w / 2, rect.y + rect.h / 2);
          if (!element) return null;
          return {
            rail: Boolean(element.closest('.library-rail')),
            inspector: Boolean(element.closest('[data-testid="inspector"]')),
          };
        };
        const rail = rectOf('.library-rail');
        const inspector = rectOf('[data-testid="inspector"]');
        return {
          appClass: document.querySelector('.app')?.className ?? '',
          rail,
          sidebar: rectOf('[data-testid="sidebar"]'),
          inspector,
          bottom: rectOf('.bottom-bar'),
          zoom: rectOf('.zoom-readout'),
          activeTab: rectOf('.sheet-tab.is-active'),
          railHit: hit(rail),
          inspectorHit: hit(inspector),
        };
      });
      assert.ok(layout.appClass.includes('has-panel'), '选中卡片后应有 has-panel 布局');
      for (const [name, rect] of [
        ['Rail', layout.rail],
        ['左栏', layout.sidebar],
        ['检查器', layout.inspector],
        ['底栏', layout.bottom],
        ['缩放读数', layout.zoom],
        ['当前标签页', layout.activeTab],
      ]) {
        assert.ok(rect && rect.w > 0 && rect.h > 0, `${name}应可见`);
      }
      assert.ok(
        layout.rail.x + layout.rail.w <= layout.sidebar.x + 1,
        `左栏应位于 Rail 右侧且不覆盖它（rail 右边=${layout.rail.x + layout.rail.w}，sidebar.x=${layout.sidebar.x}；` +
          `rail=${JSON.stringify(layout.rail)}；sidebar=${JSON.stringify(layout.sidebar)}）`,
      );
      assert.ok(
        layout.inspector.y + layout.inspector.h <= layout.bottom.y + 1,
        `检查器 sheet 应在底栏上方（inspector 底部=${layout.inspector.y + layout.inspector.h}，` +
          `bottom.y=${layout.bottom.y}；inspector=${JSON.stringify(layout.inspector)}；bottom=${JSON.stringify(layout.bottom)}）`,
      );
      assert.ok(
        layout.bottom.y + layout.bottom.h <= viewport.h + 1,
        '底栏应完整落在 900×700 窗口内',
      );
      assert.ok(
        layout.zoom.y >= layout.bottom.y - 1 && layout.zoom.y + layout.zoom.h <= viewport.h + 1,
        '缩放读数应可见且位于底栏内',
      );
      assert.ok(
        layout.activeTab.y >= 0 && layout.activeTab.y + layout.activeTab.h <= viewport.h + 1,
        '当前标签页应可见',
      );
      assert.equal(layout.railHit?.rail, true, 'Rail 中心应可被点击（未被检查器遮挡）');
      assert.equal(layout.inspectorHit?.inspector, true, '检查器 sheet 中心应可见');

      const zIndexes = await page.evaluate(() => ({
        rail: Number.parseInt(getComputedStyle(document.querySelector('.library-rail')).zIndex, 10),
        inspector: Number.parseInt(
          getComputedStyle(document.querySelector('[data-testid="inspector"]')).zIndex,
          10,
        ),
      }));
      assert.ok(
        Number.isFinite(zIndexes.rail) && Number.isFinite(zIndexes.inspector) && zIndexes.inspector < zIndexes.rail,
        `窄窗口检查器 sheet 层级应低于 Rail（Rail z=${zIndexes.rail}，检查器 z=${zIndexes.inspector}）`,
      );

      await page.locator('[data-testid="rail-back"]').click();
      await page.waitForTimeout(120);
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === '物品',
        '窄窗口下点击 Rail 切换分类',
        5000,
      );
    });
  });

  /* ── 16. 左栏大类 → 小类层级 / 枚举只列自定义类型 ─────────── */
  const round3 = {};
  await section('左栏大类 / 小类与自定义枚举列表', async () => {
    await check('恢复 1440×900 并重新载入干净示例工程', async () => {
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
      });
      await page.waitForTimeout(500);
      assert.deepEqual(await page.evaluate(() => [window.innerWidth, window.innerHeight]), [1440, 900]);
      await loadExampleProject();
      assert.equal(await page.locator('[data-testid="element-card"]').count(), 27);
    });

    await check('物品大类：小类 keys/数量正确，点矿物后侧栏筛选且出现小类编辑按钮', async () => {
      await openTypeFromRail('物品');
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => entry.key),
        ['__all__', '矿物', '金属', '零件', '产品'],
        '物品小类应为 全部 + 物品类型元素',
      );
      assert.deepEqual(subs.map((entry) => entry.label), ['全部', '矿物', '金属', '零件', '产品']);
      assert.deepEqual(subs.map((entry) => entry.count), [9, 3, 3, 2, 1], '小类数量应为分类后的元素数量');
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '全部元素已分类时不应出现未分类',
      );
      let header = await sidebarHeaderText();
      assert.ok(header.includes('全部'), `头部应直接包含「全部」，实际：${header}`);
      assert.ok(!header.includes('物品 / 全部'), `头部不应再重复「物品 / 全部」，实际：${header}`);
      assert.ok(header.includes('9 个'), `头部数量应为 9 个，实际：${header}`);
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 0, '「全部」不可重命名');
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 0, '「全部」不可删除');
      assert.deepEqual(await sidebarNames(), [
        '铁矿石', '铜矿石', '煤炭', '铁板', '铜线', '钢锭', '齿轮', '电路板', '机械组件',
      ]);

      await selectSubcategory('矿物');
      await waitFor(async () => (await sidebarHeaderText()).includes('矿物'), '侧栏头部直接显示矿物');
      assert.deepEqual(await sidebarNames(), ['铁矿石', '铜矿石', '煤炭'], '矿物小类只显示矿物物品');
      header = await sidebarHeaderText();
      assert.ok(header.includes('3 个'), `筛选后数量应为 3 个，实际：${header}`);
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 1);
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 1);
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'true',
      );
    });

    await check('再次点击已选中的矿物：只收起 Sidebar，Rail 保持物品分类菜单且矿物仍高亮；再点恢复列表', async () => {
      // 承接上一用例：已选中「矿物」，Sidebar 正筛选矿物。
      assert.equal(await page.locator('[data-testid="sidebar"]').count(), 1, '前置：Sidebar 应已打开');
      await selectSubcategory('矿物');
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').count()) === 0,
        '再次点击已选中的矿物收起 Sidebar',
        5000,
      );
      assert.equal(await page.locator('[data-testid="rail-kind"]').count(), 0, '不应退回常驻资源库大类菜单');
      assert.equal(await page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 应仍保持展开的分类菜单');
      assert.equal(await currentRailMode(), 'resource');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => entry.key),
        ['__all__', '矿物', '金属', '零件', '产品'],
        '只露出 Rail 时分类列表保持不变',
      );
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'true',
        '矿物仍应高亮',
      );
      // 再点一次已选中的矿物 → 重新展开 Sidebar，仍显示矿物筛选。
      await selectSubcategory('矿物');
      await waitFor(
        async () => (await page.locator('[data-testid="sidebar"]').count()) === 1,
        '再次点击矿物重新展开 Sidebar',
        5000,
      );
      await waitFor(async () => (await sidebarHeaderText()).includes('矿物'), 'Sidebar 恢复显示矿物');
      assert.deepEqual(await sidebarNames(), ['铁矿石', '铜矿石', '煤炭']);
    });

    await check('配方 / 建筑大类小类与数量正确', async () => {
      await selectRailTypeByKind('配方');
      const recipeSubs = await railSubcategories();
      assert.deepEqual(recipeSubs.map((entry) => entry.key), ['__all__', '采集', '冶炼', '加工', '装配']);
      assert.deepEqual(recipeSubs.map((entry) => entry.count), [9, 3, 2, 3, 1]);
      await selectSubcategory('冶炼');
      assert.deepEqual(await sidebarNames(), ['铁板熔炼', '钢锭冶炼']);
      assert.ok((await sidebarHeaderText()).includes('冶炼'));
      assert.ok(!(await sidebarHeaderText()).includes('配方 / 冶炼'));

      await selectRailTypeByKind('建筑');
      const buildingSubs = await railSubcategories();
      assert.deepEqual(buildingSubs.map((entry) => entry.key), ['__all__', '采集设施', '生产设施']);
      assert.deepEqual(buildingSubs.map((entry) => entry.count), [7, 1, 6]);
      await selectSubcategory('采集设施');
      assert.deepEqual(await sidebarNames(), ['采矿机'], '采集设施下只有采矿机');
      assert.ok((await sidebarHeaderText()).includes('采集设施'));
      assert.ok(!(await sidebarHeaderText()).includes('建筑 / 采集设施'));
    });

    await check('枚举模式只列自定义类型「科技」，三个内置类型全部排除', async () => {
      await openEnumRail();
      assert.equal(await page.locator('.library-rail-categories[data-rail-mode="enum"]').count(), 1);
      assert.deepEqual(await railTypeNames(), ['科技']);
      for (const name of BUILTIN_TYPE_NAMES) {
        assert.ok(!(await railTypeNames()).includes(name), `枚举列表不应包含内置类型「${name}」`);
      }
      assert.equal(await page.locator('[data-testid="rail-enum-empty"]').count(), 0);
      assert.equal(await page.locator('[data-testid="rail-new-subcategory"]').count(), 0, '枚举模式不应有新建小类');
      assert.equal(await page.locator('[data-testid="rail-new-type"]').count(), 1);
      // 从资源库大类进入枚举时回退到第一个自定义类型。
      await waitForSidebarType('科技');

      // 收起后再点枚举：activeType 是自定义类型时保留选择。
      await page.locator('[data-testid="rail-back"]').click();
      await waitForRailCollapsed();
      await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
      await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
      await waitForSidebarType('科技');
      assert.equal(
        await page.locator('[data-testid="rail-type"][data-enum-type="科技"]').getAttribute('aria-pressed'),
        'true',
        '重新打开枚举应保留之前选中的自定义类型',
      );
    });
  });

  /* ── 17. 小类新建 / 重命名 / 删除 / 添加元素预设 ──────────── */
  await section('小类新建、重命名、删除与添加预设', async () => {
    await check('新建小类自动选中空小类，添加物品自动归入该小类', async () => {
      await openTypeFromRail('物品');
      await page.locator('[data-testid="rail-new-subcategory"]').click();
      await waitFor(
        async () => (await railSubcategories()).some((entry) => entry.key === '新小类'),
        'Rail 出现新建的「新小类」',
      );
      await waitFor(async () => (await sidebarHeaderText()).includes('新小类'), '新建后自动选中空小类');
      assert.deepEqual(await sidebarNames(), [], '新小类下应没有元素');
      assert.ok((await page.locator('.sidebar-list-count').innerText()).includes('0 个'));
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 1);
      assert.equal(await page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 1);

      round3.subItemName = await addElementFromSidebar();
      assert.ok(round3.subItemName.length > 0);
      await waitForFile(
        (file) => fieldValue(file, '物品', round3.subItemName, '类型') === '新小类',
        '新元素的大类分类字段预设为当前小类',
      );
      assert.deepEqual(await sidebarNames(), [round3.subItemName], '新元素应出现在当前小类列表');
      const created = (await railSubcategories()).find((entry) => entry.key === '新小类');
      assert.equal(created?.count, 1, '小类计数应为 1');
      await selectSubcategory('__all__');
      assert.ok((await sidebarNames()).includes(round3.subItemName), '全部列表应包含新元素');
    });

    await check('重命名小类：头部 / Rail / 元素分类值同步迁移', async () => {
      await selectSubcategory('新小类');
      await page.locator('[data-testid="sidebar-subcategory-edit"]').click();
      const input = page.locator('[data-testid="sidebar-subcategory-input"]');
      await input.waitFor({ timeout: 5000 });
      assert.equal(await input.inputValue(), '新小类');
      await input.fill('测试小类');
      await input.press('Enter');
      await waitFor(async () => (await sidebarHeaderText()).includes('测试小类'), '头部显示重命名后的小类');
      await waitFor(
        async () => (await railSubcategories()).some((entry) => entry.key === '测试小类'),
        'Rail 小类名更新',
      );
      await waitForFile(
        (file) => {
          const options = file.editor.schema['物品']?.fields?.find((field) => field.name === '类型')?.options ?? [];
          return options.includes('测试小类') && !options.includes('新小类');
        },
        '物品类型分类字段 options 随小类改名（不再有独立分类枚举类型）',
      );
      await waitForFile(
        (file) => fieldValue(file, '物品', round3.subItemName, '类型') === '测试小类',
        '元素分类值随小类改名迁移',
      );
      assert.deepEqual(await sidebarNames(), [round3.subItemName]);
    });

    await check('删除被引用小类被拒绝并提示；删除元素后空小类可删除并回到全部', async () => {
      await page.locator('[data-testid="sidebar-subcategory-delete"]').click();
      const toast = await waitToast('仍被', '被引用小类删除保护提示');
      assert.ok(toast.includes('引用'), `提示应说明引用，实际：${toast}`);
      assert.ok(
        (await railSubcategories()).some((entry) => entry.key === '测试小类'),
        '被引用的小类应保留',
      );
      await waitForFile(
        (file) => (file.editor.schema['物品']?.fields?.find((field) => field.name === '类型')?.options ?? []).includes('测试小类'),
        '被拒后小类仍存在',
      );

      await sidebarItem('物品', round3.subItemName).locator('[data-testid="sidebar-delete"]').click();
      await waitForFile((file) => !file.types['物品']?.[round3.subItemName], '删除被小类引用的元素');
      await page.locator('[data-testid="sidebar-subcategory-delete"]').click();
      await waitFor(
        async () => !(await railSubcategories()).some((entry) => entry.key === '测试小类'),
        '空小类被删除',
      );
      await waitForFile(
        (file) => !(file.editor.schema['物品']?.fields?.find((field) => field.name === '类型')?.options ?? []).includes('测试小类'),
        '空小类从分类字段 options 删除',
      );
      await waitFor(async () => (await sidebarHeaderText()).includes('全部'), '删除小类后回到全部');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => entry.key),
        ['__all__', '矿物', '金属', '零件', '产品'],
      );
    });
  });

  /* ── 18. 检查器标题：h2 + 笔按钮 + 行内编辑 ────────────────── */
  await section('检查器标题 h2 / 笔按钮 / 行内编辑', async () => {
    await check('默认显示 h2 标题 + 笔按钮，没有编辑输入框', async () => {
      await openEnumTypeFromRail('科技');
      await selectSidebarElement('科技', '基础冶炼');
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const title = page.locator('[data-testid="element-name"]');
      await title.waitFor({ timeout: 5000 });
      assert.equal(await title.evaluate((element) => element.tagName), 'H2', '标题应为 h2 文本');
      assert.equal((await title.innerText()).trim(), '基础冶炼');
      assert.equal(await page.locator('[data-testid="element-name-edit"]').count(), 1);
      assert.equal(await page.locator('[data-testid="element-name-input"]').count(), 0);
    });

    await check('点笔按钮进入编辑：自动聚焦全选，Esc 取消不写入', async () => {
      await page.locator('[data-testid="element-name-edit"]').click();
      const input = page.locator('[data-testid="element-name-input"]');
      await input.waitFor({ timeout: 5000 });
      const state = await input.evaluate((element) => ({
        focused: document.activeElement === element,
        value: element.value,
        start: element.selectionStart,
        end: element.selectionEnd,
      }));
      assert.equal(state.focused, true, '编辑框应自动聚焦');
      assert.equal(state.value, '基础冶炼');
      assert.equal(state.start, 0, '应全选：selectionStart=0');
      assert.equal(state.end, '基础冶炼'.length, '应全选：selectionEnd=名称长度');
      assert.equal(await page.locator('[data-testid="element-name"]').count(), 0, '编辑态不显示 h2');
      await input.fill('临时科技名');
      await input.press('Escape');
      await waitFor(
        async () => (await page.locator('[data-testid="element-name-input"]').count()) === 0,
        'Esc 退出名称编辑',
      );
      assert.equal((await page.locator('[data-testid="element-name"]').innerText()).trim(), '基础冶炼');
      const file = await storedFile();
      assert.ok(file.types['科技']?.['基础冶炼'], 'Esc 后原元素仍在');
      assert.ok(!file.types['科技']?.['临时科技名'], 'Esc 不应写入临时名称');
    });

    await check('空名 / 重名错误提示，Enter 失败保持编辑、失焦失败退回标题', async () => {
      const title = page.locator('[data-testid="element-name"]');
      const input = page.locator('[data-testid="element-name-input"]');
      const error = page.locator('[data-testid="element-name-error"]');

      await page.locator('[data-testid="element-name-edit"]').click();
      await input.waitFor({ timeout: 5000 });
      await input.fill('   ');
      await input.press('Enter');
      await error.waitFor({ timeout: 5000 });
      assert.ok((await error.innerText()).includes('不能为空'), `空名错误文案：${await error.innerText()}`);
      assert.equal(await input.count(), 1, 'Enter 失败仍保持编辑态');

      await input.fill('精密装配');
      await input.press('Enter');
      await waitFor(async () => (await error.innerText()).includes('已有元素'), '重名错误提示');
      assert.equal(await input.count(), 1, '重名失败仍保持编辑态');

      await input.blur();
      await waitFor(async () => (await input.count()) === 0, '失焦失败退出编辑');
      await title.waitFor({ timeout: 5000 });
      assert.equal((await title.innerText()).trim(), '基础冶炼', '失焦失败退回原标题');
      assert.equal(await page.locator('[data-testid="element-name-edit"]').count(), 1, '失败后笔按钮应恢复');
      assert.ok((await error.innerText()).includes('已有元素'), '失焦失败应保留错误提示');
    });

    await check('Enter 改名成功：标题 / 卡片 / 文件同步', async () => {
      const input = page.locator('[data-testid="element-name-input"]');
      await page.locator('[data-testid="element-name-edit"]').click();
      await input.waitFor({ timeout: 5000 });
      await input.fill('基础冶炼 II');
      await input.press('Enter');
      await waitFor(
        async () =>
          (await page.locator('[data-testid="element-name-input"]').count()) === 0 &&
          (await page.locator('[data-testid="element-name"]').innerText()).trim() === '基础冶炼 II',
        'Enter 改名成功',
      );
      assert.equal(await page.locator('[data-testid="element-name-edit"]').count(), 1);
      await waitForFile(
        (file) => Boolean(file.types['科技']?.['基础冶炼 II']) && !file.types['科技']?.['基础冶炼'],
        '改名写回文件',
      );
      await card('科技', '基础冶炼 II').waitFor({ timeout: 5000 });
      await selectSidebarElement('科技', '基础冶炼 II');
      assert.equal((await page.locator('[data-testid="element-name"]').innerText()).trim(), '基础冶炼 II');
    });
  });

  /* ── 19. 右键空白创建 ───────────────────────────────────────── */
  await section('右键空白创建：卡片 / 表格，双击不弹菜单', async () => {
    await check('双击空白不弹菜单；右键空白创建卡片成功且靠近右键位置', async () => {
      await collapseSidebar();
      const beforeCards = await page.locator('[data-testid="element-card"]').count();
      const dblPoint = await findBlankPoint({ x: 700, y: 650 });
      await page.mouse.dblclick(dblPoint.x, dblPoint.y, { delay: 60 });
      await page.waitForTimeout(260);
      assert.equal(await page.locator('[data-testid="create-menu"]').count(), 0, '双击空白不应打开创建菜单');

      const point = await rightClickCreateCard('科技', { x: 700, y: 650 });
      assert.equal(await page.locator('[data-testid="element-card"]').count(), beforeCards + 1);
      round3.createdTechCard = await selectedElementName();
      assert.ok(round3.createdTechCard.length > 0);
      await card('科技', round3.createdTechCard).waitFor({ timeout: 5000 });
      const box = await card('科技', round3.createdTechCard).boundingBox();
      assert.ok(box, '新建卡片应可见');
      assert.ok(
        Math.abs(box.x - point.x) <= 4 && Math.abs(box.y - point.y) <= 4,
        `卡片应靠近右键位置 ${point.x},${point.y}，实际 ${box.x},${box.y}`,
      );
      await waitForFile(
        (file) => Boolean(file.types['科技']?.[round3.createdTechCard]),
        '右键新建卡片写回文件',
      );
    });

    await check('右键空白创建表格成功；右键卡片 / 表格不弹创建菜单', async () => {
      const beforeTables = await page.locator('[data-testid="loom-table"]').count();
      const { table, point } = await rightClickCreateTable('科技', { x: 980, y: 260 });
      assert.equal(await table.getAttribute('data-table-type'), '科技');
      assert.equal(await page.locator('[data-testid="loom-table"]').count(), beforeTables + 1);
      const tableBox = await table.boundingBox();
      assert.ok(tableBox, '新建表格应可见');
      assert.ok(
        Math.abs(tableBox.x - point.x) <= 6 && Math.abs(tableBox.y - point.y) <= 6,
        `表格应靠近右键位置 ${point.x},${point.y}，实际 ${tableBox.x},${tableBox.y}`,
      );
      await waitForFile(
        (file) => (sheetFromFile(file, '配方图')?.tables ?? []).some((entry) => entry.enumType === '科技'),
        '右键新建表格写回文件',
      );

      const cardBox = await card('科技', round3.createdTechCard).boundingBox();
      assert.ok(cardBox);
      await page.mouse.click(cardBox.x + 24, cardBox.y + 12, { button: 'right' });
      await page.waitForTimeout(280);
      assert.equal(await page.locator('[data-testid="create-menu"]').count(), 0, '右键卡片不应打开创建菜单');

      await page.mouse.click(tableBox.x + 24, tableBox.y + 12, { button: 'right' });
      await page.waitForTimeout(280);
      assert.equal(await page.locator('[data-testid="create-menu"]').count(), 0, '右键表格不应打开创建菜单');
    });
  });

  /* ── 20. 多选表格（Shift 单击 / 框选 / 混选拖动 / 删除） ───── */
  await section('多选表格：Shift 单击、框选、混选拖动与删除', async () => {
    await check('新建空白页并右键创建卡片与两张表格', async () => {
      await collapseSidebar();
      const beforeTabs = await page.locator('.sheet-tab').count();
      await page.locator('.sheet-tab-add').click();
      await waitFor(async () => (await page.locator('.sheet-tab').count()) === beforeTabs + 1, '新增标签页');
      await page.waitForTimeout(250);
      round3.multiSheet = await currentSheetName();
      assert.equal(await page.locator('[data-testid="loom-table"]').count(), 0);
      const canvasBox = await page.locator('[data-testid="canvas"]').boundingBox();
      assert.ok(canvasBox);

      const cardPoint = await rightClickCreateCard('科技', {
        x: canvasBox.x + 460,
        y: canvasBox.y + canvasBox.height - 120,
      });
      round3.mixedCard = await selectedElementName();
      assert.ok(round3.mixedCard.length > 0);
      assert.ok(cardPoint.y > canvasBox.y + 300, '混选卡片应创建在画布下方空白处');

      const { table: recipeTable } = await rightClickCreateTable('配方', {
        x: canvasBox.x + 120,
        y: canvasBox.y + 100,
      });
      round3.recipeTableId = await recipeTable.getAttribute('data-table-id');
      assert.equal(await recipeTable.getAttribute('data-table-type'), '配方');

      const { table: buildingTable } = await rightClickCreateTable('建筑', {
        x: canvasBox.x + 1100,
        y: canvasBox.y + 110,
      });
      round3.buildingTableId = await buildingTable.getAttribute('data-table-id');
      assert.equal(await buildingTable.getAttribute('data-table-type'), '建筑');
      assert.equal(await page.locator('[data-testid="loom-table"]').count(), 2);
      await waitForFile(
        (file) => (sheetFromFile(file, round3.multiSheet)?.tables ?? []).length === 2 &&
          Boolean(file.types['科技']?.[round3.mixedCard]),
        '多选测试页的卡片与表格写回文件',
      );
    });

    await check('Shift 单击选中两张表格：计数正确、仅表格没有副本按钮', async () => {
      const recipeTable = page.locator(`[data-testid="loom-table"][data-table-id="${round3.recipeTableId}"]`);
      const buildingTable = page.locator(`[data-testid="loom-table"][data-table-id="${round3.buildingTableId}"]`);
      await clickTableCorner(recipeTable);
      assert.equal(await recipeTable.getAttribute('data-selected'), 'true');
      assert.equal(await buildingTable.getAttribute('data-selected'), 'false');
      await clickTableCorner(buildingTable, { shift: true });
      assert.equal(await recipeTable.getAttribute('data-selected'), 'true', 'Shift 单击后第一张表格仍选中');
      assert.equal(await buildingTable.getAttribute('data-selected'), 'true', 'Shift 单击选中第二张表格');
      const countText = (await page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(countText, '已选 2 张表格');
      assert.equal(await page.locator('[data-testid="multi-duplicate"]').count(), 0, '仅表格时没有副本按钮');
      assert.equal(await page.locator('[data-testid="multi-delete"]').count(), 1);
      assert.equal(await page.locator('[data-testid="element-card"].is-selected').count(), 0);
    });

    await check('Shift 框选空白矩形选中两张表格', async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(180);
      assert.equal(await page.locator('.multi-action-bar').count(), 0, 'Esc 应清空多选');

      const recipeTable = page.locator(`[data-testid="loom-table"][data-table-id="${round3.recipeTableId}"]`);
      const buildingTable = page.locator(`[data-testid="loom-table"][data-table-id="${round3.buildingTableId}"]`);
      const recipeBox = await recipeTable.boundingBox();
      const buildingBox = await buildingTable.boundingBox();
      const canvasBox = await page.locator('[data-testid="canvas"]').boundingBox();
      assert.ok(recipeBox && buildingBox && canvasBox);
      const start = await findBlankPoint({
        x: Math.max(canvasBox.x + 30, Math.min(recipeBox.x, buildingBox.x) - 40),
        y: Math.max(canvasBox.y + 60, Math.min(recipeBox.y, buildingBox.y) - 40),
      });
      const endX = Math.min(canvasBox.x + canvasBox.width - 12, Math.max(recipeBox.x + recipeBox.width, buildingBox.x + buildingBox.width) + 20);
      const endY = Math.min(canvasBox.y + canvasBox.height - 80, Math.max(recipeBox.y + recipeBox.height, buildingBox.y + buildingBox.height) + 20);
      await page.keyboard.down('Shift');
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 50, start.y + 50, { steps: 5 });
      await page.mouse.move(endX, endY, { steps: 12 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await page.waitForTimeout(300);

      assert.equal(await recipeTable.getAttribute('data-selected'), 'true', '框选应选中配方表格');
      assert.equal(await buildingTable.getAttribute('data-selected'), 'true', '框选应选中建筑表格');
      const countText = (await page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(countText, '已选 2 张表格');
      assert.equal(await page.locator('[data-testid="element-card"].is-selected').count(), 0, '框选矩形未覆盖卡片');
    });

    await check('卡片 + 表格混选：计数、拖动同步位移、删除所选清空两者', async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(180);
      const recipeTable = page.locator(`[data-testid="loom-table"][data-table-id="${round3.recipeTableId}"]`);
      const mixedCard = card('科技', round3.mixedCard);
      await mixedCard.click();
      await page.waitForTimeout(150);
      await clickTableCorner(recipeTable, { shift: true });
      await mixedCard.waitFor({ timeout: 5000 });
      assert.ok((await mixedCard.getAttribute('class')).includes('is-selected'), '卡片应有 .is-selected');
      assert.equal(await recipeTable.getAttribute('data-selected'), 'true');
      const countText = (await page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(countText, '已选 1 张卡片、1 张表格');
      assert.equal(await page.locator('[data-testid="multi-duplicate"]').count(), 1, '混合选择应提供副本按钮');
      assert.equal(await page.locator('[data-testid="multi-delete"]').count(), 1);

      // 拖动表格标题：卡片应按相同位移移动。
      const cardBoxBefore = await mixedCard.boundingBox();
      const tableBoxBefore = await recipeTable.boundingBox();
      const fileBefore = await storedFile();
      const sheetBefore = sheetFromFile(fileBefore, round3.multiSheet);
      const cardWorldBefore = sheetBefore.positions['科技'][round3.mixedCard];
      const tableWorldBefore = sheetBefore.tables.find((entry) => entry.id === round3.recipeTableId);
      await dragTableCorner(recipeTable, 60, 40);
      const cardBoxAfter = await mixedCard.boundingBox();
      const tableBoxAfter = await recipeTable.boundingBox();
      assert.ok(Math.abs(tableBoxAfter.x - tableBoxBefore.x - 60) <= 2, `表格 x 应 +60，实际 ${tableBoxAfter.x - tableBoxBefore.x}`);
      assert.ok(Math.abs(tableBoxAfter.y - tableBoxBefore.y - 40) <= 2, `表格 y 应 +40，实际 ${tableBoxAfter.y - tableBoxBefore.y}`);
      assert.ok(Math.abs(cardBoxAfter.x - cardBoxBefore.x - 60) <= 2, `卡片 x 应随表格 +60，实际 ${cardBoxAfter.x - cardBoxBefore.x}`);
      assert.ok(Math.abs(cardBoxAfter.y - cardBoxBefore.y - 40) <= 2, `卡片 y 应随表格 +40，实际 ${cardBoxAfter.y - cardBoxBefore.y}`);
      const movedFile = await waitForFile(
        (file) => {
          const sheet = sheetFromFile(file, round3.multiSheet);
          const card = sheet?.positions['科技']?.[round3.mixedCard];
          const table = sheet?.tables.find((entry) => entry.id === round3.recipeTableId);
          return card && table && (card.x !== cardWorldBefore.x || table.x !== tableWorldBefore.x);
        },
        '混选拖动写回卡片与表格位置',
      );
      const sheetMoved = sheetFromFile(movedFile, round3.multiSheet);
      const cardWorldAfter = sheetMoved.positions['科技'][round3.mixedCard];
      const tableWorldAfter = sheetMoved.tables.find((entry) => entry.id === round3.recipeTableId);
      const cardDx = cardWorldAfter.x - cardWorldBefore.x;
      const tableDx = tableWorldAfter.x - tableWorldBefore.x;
      assert.ok(Math.abs(cardDx - tableDx) < 0.2, `卡片与表格世界位移应一致（卡片 ${cardDx}，表格 ${tableDx}）`);
      assert.equal(
        (await page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim(),
        '已选 1 张卡片、1 张表格',
        '拖动已选表格不应折叠多选',
      );

      // 拖动卡片：表格应按相同位移移动。
      const tableBoxBefore2 = await recipeTable.boundingBox();
      const cardBox2 = await mixedCard.boundingBox();
      await dragBox(cardBox2, -30, -20);
      const tableBoxAfter2 = await recipeTable.boundingBox();
      assert.ok(Math.abs(tableBoxAfter2.x - tableBoxBefore2.x + 30) <= 2, `拖卡片后表格 x 应 -30，实际 ${tableBoxAfter2.x - tableBoxBefore2.x}`);
      assert.ok(Math.abs(tableBoxAfter2.y - tableBoxBefore2.y + 20) <= 2, `拖卡片后表格 y 应 -20，实际 ${tableBoxAfter2.y - tableBoxBefore2.y}`);

      // 删除所选：卡片（无引用）与表格一起删除。
      await page.locator('[data-testid="multi-delete"]').click();
      await waitFor(async () => (await page.locator('.multi-action-bar').count()) === 0, '删除所选后多选条消失');
      assert.equal(await mixedCard.count(), 0, '所选卡片应从画布删除');
      assert.equal(await recipeTable.count(), 0, '所选表格应从画布删除');
      assert.equal(await page.locator('[data-testid="loom-table"]').count(), 1, '未选的建筑表格保留');
      await waitForFile(
        (file) => !file.types['科技']?.[round3.mixedCard] &&
          !(sheetFromFile(file, round3.multiSheet)?.tables ?? []).some((entry) => entry.id === round3.recipeTableId),
        '删除所选同时删除卡片与表格数据',
      );
    });
  });

  /* ── 21. 小数刻度死区与设置校验 ────────────────────────────── */
  await section('小数刻度死区：吸附范围与设置校验', async () => {
    await check('内置「每批耗时」刻度 [15,45,75,105]、0..120 死区 12，吸附/死区外保留', async () => {
      await switchSheet('配方图');
      await collapseSidebar();
      const file = await storedFile();
      const spec = file.editor.schema['配方'].fields.find((field) => field.name === '每批耗时');
      assert.ok(spec, '配方应有「每批耗时」字段');
      assert.equal(spec.sliderLeft, 0);
      assert.equal(spec.sliderRight, 120);
      assert.deepEqual(spec.ticks, [15, 45, 75, 105]);
      assert.equal(spec.snapToTicks, true);

      await card('配方', '铁矿开采').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const field = inspectorField('每批耗时');
      const slider = field.locator('[data-testid="field-decimal-slider"]');
      // 0..120 → 死区半径 12：38 距 45 为 7（吸附），30 距 15/45 分别 15（不吸附）。
      await moveDecimalSlider(slider, 38);
      await waitForFile(
        (fileAfter) => fieldValue(fileAfter, '配方', '铁矿开采', '每批耗时') === 45,
        '拖动 38 吸附到 45',
      );
      await moveDecimalSlider(slider, 30);
      await waitForFile(
        (fileAfter) => fieldValue(fileAfter, '配方', '铁矿开采', '每批耗时') === 30,
        '死区外拖动 30 保持原值',
      );
      const input = field.locator('[data-testid="field-decimal-input"]');
      await input.fill('4');
      await input.press('Enter');
      await waitForFile(
        (fileAfter) => fieldValue(fileAfter, '配方', '铁矿开采', '每批耗时') === 4,
        '数字输入恢复每批耗时 4',
      );
    });

    await check('设置面板显示死区半径；非法刻度保存被拒且保留面板，合法相切可保存', async () => {
      await openEnumTypeFromRail('科技');
      await page.locator('[data-testid="sidebar-settings"]').click();
      const dialog = page.locator('[data-testid="settings-panel"]');
      await dialog.waitFor({ timeout: 5000 });
      await addFieldInSettings('死区小数', 'decimal');
      await fillSettingsNumber('死区小数', 'config-decimal-min', 0);
      await fillSettingsNumber('死区小数', 'config-decimal-max', 20);
      await fillSettingsNumber('死区小数', 'config-decimal-slider-left', 0);
      await fillSettingsNumber('死区小数', 'config-decimal-slider-right', 20);
      await fillSettingsNumber('死区小数', 'config-decimal-default', 10);
      const row = settingsFieldRow('死区小数');
      const tickInputs = row.locator('[data-testid="tick-input"]');
      for (let index = 0; index < 3; index += 1) {
        await row.locator('[data-testid="tick-add"]').click();
        await page.waitForTimeout(40);
      }
      await tickInputs.nth(0).fill('5');
      await tickInputs.nth(1).fill('8');
      await tickInputs.nth(2).fill('15');
      const dialogText = await dialog.innerText();
      assert.ok(dialogText.includes('±2'), `刻度 hint 应显示死区半径 ±2，实际面板文本未包含`);
      assert.ok(dialogText.includes('当前 2'), '帮助文案应显示当前死区半径 2');

      // 8 - 5 = 3 < 2×2 → 死区重叠，保存被拒且面板保留。
      await page.locator('[data-testid="settings-save"]').click();
      const error = page.locator('[data-testid="settings-error"]');
      await error.waitFor({ timeout: 5000 });
      const overlapText = await error.innerText();
      assert.ok(overlapText.includes('刻度「8」') && overlapText.includes('刻度「5」'), `错误应指出 8 与 5 重叠，实际：${overlapText}`);
      assert.ok(overlapText.includes('吸附死区重叠'), `错误应说明吸附死区重叠，实际：${overlapText}`);
      assert.equal(await dialog.count(), 1, '非法配置保存后面板应保留');

      // 1 - 0 = 1 < 死区半径 2 → 与滑动条左值太近。
      await tickInputs.nth(0).fill('1');
      await page.locator('[data-testid="settings-save"]').click();
      await waitFor(async () => (await error.innerText()).includes('滑动条左值太近'), '刻度离左值太近错误');
      assert.ok((await error.innerText()).includes('刻度「1」'), `错误应指出刻度 1，实际：${await error.innerText()}`);
      assert.equal(await dialog.count(), 1, '非法配置保存后面板应保留');

      // 合法边界：2 离左值恰好一个死区、间距恰好 4（相切）、18 离右值恰好 2。
      await tickInputs.nth(0).fill('2');
      await tickInputs.nth(1).fill('6');
      await tickInputs.nth(2).fill('10');
      for (const tick of [14, 18]) {
        await row.locator('[data-testid="tick-add"]').click();
        await page.waitForTimeout(40);
      }
      await tickInputs.nth(3).fill('14');
      await tickInputs.nth(4).fill('18');
      await page.locator('[data-testid="settings-save"]').click();
      await dialog.waitFor({ state: 'detached', timeout: 5000 });
      const saved = await waitForFile(
        (fileAfter) => {
          const field = fileAfter.editor.schema['科技']?.fields?.find((entry) => entry.name === '死区小数');
          return field && JSON.stringify(field.ticks) === JSON.stringify([2, 6, 10, 14, 18]) ? field : null;
        },
        '合法相切刻度保存成功',
      );
      const savedField = saved.editor.schema['科技'].fields.find((entry) => entry.name === '死区小数');
      assert.equal(savedField.snapToTicks, false);
    });
  });

  /* ── 22. 干净示例工程重拍截图 30 / 32 / 33 / 34 ───────────── */
  await section('干净示例工程截图', async () => {
    await check('载入干净示例工程并重拍 30 / 32 / 33 / 34', async () => {
      await loadExampleProject();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.app.sidebar-open').count(), 0, '示例工程默认收起左栏');
      // 截图前等「已载入示例工程」toast 消失，避免挡住卡片。
      await waitFor(
        async () => (await page.locator('.toast-message').count()) === 0,
        '示例载入提示消失',
        8000,
      );
      await page.waitForTimeout(250);
      await takeScreenshot('30-v2-canvas.png');

      await switchSheet('配方矩阵');
      await collapseSidebar();
      const table = page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      await table.waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);
      await takeScreenshot('32-v2-table.png');

      const cell = table.locator(
        '[data-testid="table-cell"][data-row="铁板熔炼"][data-col="原料"] [data-testid="table-dict-cell"]',
      );
      await cell.click();
      const popover = page.locator('[data-testid="table-dict-popover"]');
      await popover.waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);
      await takeScreenshot('33-v2-table-dict.png');
      await popover.locator('.loom-table-pop-close').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });

      await switchSheet('配方图');
      await collapseSidebar();
      const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      await page.locator('.theme-toggle').click();
      await waitFor(
        async () => (await page.evaluate(() => document.documentElement.dataset.theme)) !== beforeTheme,
        '截图前切换主题',
      );
      await page.waitForTimeout(350);
      await takeScreenshot('34-v2-theme.png');
    });
  });

  /* ── 23. CSS 层叠 / 布局回归守卫 ──────────────────────────── */
  await section('CSS 层叠 / 布局回归守卫', async () => {
    await check('开关与按钮保留边框和底色（防止 @layer 回归）', async () => {
      await collapseSidebar();
      await page.locator('[data-testid="rail-kind"]', { hasText: '物品' }).click();
      await page.locator('[data-testid="sidebar-settings"]').first().waitFor({ timeout: 5000 });
      await page.locator('[data-testid="sidebar-settings"]').first().click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="settings-tab-type"]').click();
      const switchStyle = await page.locator('.loom-settings-switch').first().evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, borderWidth: style.borderTopWidth };
      });
      assert.notStrictEqual(switchStyle.background, 'rgba(0, 0, 0, 0)', '开关轨道背景被清空');
      assert.notStrictEqual(switchStyle.borderWidth, '0px', '开关轨道边框被清空');
      const saveStyle = await page.locator('[data-testid="settings-save"]').evaluate((element) => {
        const style = getComputedStyle(element);
        return { padding: style.padding, borderWidth: style.borderTopWidth };
      });
      assert.notStrictEqual(saveStyle.padding, '0px', '保存按钮内边距被清空');
      assert.notStrictEqual(saveStyle.borderWidth, '0px', '保存按钮边框被清空');
      await page.locator('[data-testid="settings-close"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 4000 });
      await collapseSidebar();
    });

    await check('左栏「新增大类」弹层可见、可点（防止 overflow 裁剪回归）', async () => {
      await page.locator('[data-testid="rail-new-primary"]').click();
      const menu = page.locator('[data-testid="rail-primary-menu"]');
      await menu.waitFor({ timeout: 4000 });
      const box = await menu.boundingBox();
      assert.ok(box && box.height > 60, `弹层应可见，实际高度 ${box?.height}`);
      await page.locator('[data-testid="rail-new-primary-item"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 4000 });
      await page.locator('[data-testid="settings-cancel"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 4000 });
    });

    await check('检查器不越出视口且不遮挡底栏缩放控件', async () => {
      await card('物品', '铁矿石').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const metrics = await page.evaluate(() => {
        const inspector = document.querySelector('[data-testid="inspector"]')?.getBoundingClientRect();
        const bar = document.querySelector('.bottom-bar')?.getBoundingClientRect();
        const fit = Array.from(document.querySelectorAll('.bottom-bar *')).find(
          (element) => (element.textContent ?? '').trim() === '适应全部卡片' && element.children.length === 0,
        );
        const fitRect = fit?.getBoundingClientRect();
        const hit = fitRect ? document.elementFromPoint(fitRect.x + fitRect.width / 2, fitRect.y + fitRect.height / 2) : null;
        return {
          inspectorBottom: inspector ? inspector.bottom : 0,
          viewportHeight: window.innerHeight,
          barTop: bar ? bar.top : 0,
          fitHitInspector: Boolean(hit?.closest('[data-testid="inspector"]')),
        };
      });
      assert.ok(metrics.inspectorBottom <= metrics.viewportHeight, `检查器越出视口：${JSON.stringify(metrics)}`);
      assert.ok(metrics.inspectorBottom <= metrics.barTop + 1, `检查器盖住底栏：${JSON.stringify(metrics)}`);
      assert.equal(metrics.fitHitInspector, false, `底栏「适应全部卡片」被检查器拦截：${JSON.stringify(metrics)}`);
      await page.locator('[data-testid="inspector"] .panel-close, [data-testid="inspector"] [aria-label="关闭"]').first().click().catch(() => undefined);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    });
  });

  /* ── 16. 最终渲染层错误检查（覆盖上面所有新增交互） ─────────── */
  await section('最终渲染层检查', async () => {
    await check('整个测试过程渲染层没有 pageerror / console.error', async () => {
      assert.deepEqual(rendererErrors, [], `渲染层出现错误：\n${rendererErrors.join('\n')}`);
    });
  });
}

try {
  await main();
} catch (error) {
  console.error('\n测试脚本异常终止：', error);
  if (page) {
    await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
  }
  results.push({ name: '[致命错误] 测试脚本异常终止', ok: false, detail: error?.stack || String(error) });
} finally {
  await closeApp();
}

/* ── 汇总 ─────────────────────────────────────────────────── */

const failed = results.filter((result) => !result.ok);
const passed = results.length - failed.length;
console.log(`\n════════════════════════════════════════════════════════`);
console.log(`GraphCraft v2 E2E：${passed} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
console.log('════════════════════════════════════════════════════════');

if (failed.length > 0) {
  console.error('\n失败清单：');
  for (const [index, result] of failed.entries()) {
    console.error(`\n${index + 1}. ${result.name}`);
    if (result.detail) console.error(`   ${String(result.detail).replace(/\n/g, '\n   ')}`);
  }
  if (appLogs.trim()) {
    console.error('\n主进程日志（尾部）：');
    console.error(appLogs.split('\n').slice(-40).join('\n'));
  }
  console.error(`\n失败截图目录：${tempRoot}`);
  process.exitCode = 1;
} else {
  console.log('\n全部检查通过。');
}
