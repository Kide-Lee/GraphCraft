#!/usr/bin/env node
/**
 * 容器显式成员归属 · 隔离 Electron UI 回归。
 *
 * 运行：node tests/container-members-ui.mjs（应用根为仓库根，需已 npm run build 更新 dist）
 *   或：npm run test:container-members-ui（typecheck + 构建到 .tmp/container-members-ui-app/dist + --staging）
 * 应用根：优先 GRAPHCRAFT_UI_APP_ROOT 解析值（测试绝不改写/清理外部应用根）；否则 --staging 使用
 *   测试自己装配/清理的 .tmp/container-members-ui-app；否则仓库根（只读取 root/dist）。
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 .tmp/container-members-ui/user-data，全程不读写用户真实实例数据；
 *   测试结束只清理该隔离目录与自建的 staging 根；失败截图保留在 .tmp/container-members-ui-failures/ 供诊断。
 * 默认显示真实窗口；可加 --headless 走隐藏窗口。
 *
 * 场景（示例工程 + 注入容器后 reload，真实鼠标拖动）：
 *  1. 两个数据矩形重叠、均收起的容器：旧文档迁移为唯一归属；拖动其中一个收起盒，
 *     被拖容器的成员随之位移，另一个容器的成员位置不变；展开后成员正确且无双重归属。
 *  2. 卡片拖入 / 拖出容器：显式 members 随落定更新；收起后成员卡片隐藏、非成员保留、
 *     缩略图矩形数等于成员数。
 *  3. 卡片拖入两个重叠容器交界：归面积小者（显式 members 落在小容器）。
 *  4. 一次 Ctrl+Z 同时回退「拖动位置 + 归属变化」。
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron, chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const useStaging = process.argv.includes('--staging');
const externalAppRoot = process.env.GRAPHCRAFT_UI_APP_ROOT
  ? path.resolve(process.env.GRAPHCRAFT_UI_APP_ROOT)
  : null;
/** 仅当 --staging 且未指定 GRAPHCRAFT_UI_APP_ROOT 时使用脚本自己创建/清理的 staging 根。 */
const stagingAppRoot = path.join(root, '.tmp', 'container-members-ui-app');
const ownsStagingRoot = useStaging && !externalAppRoot;
const launchRoot = externalAppRoot ?? (ownsStagingRoot ? stagingAppRoot : root);
const tempRoot = path.join(root, '.tmp', 'container-members-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const diagnosticsDir = path.join(root, '.tmp', 'container-members-ui-failures');
const runStamp = new Date().toISOString().replace(/[:.]/g, '-');
const STORAGE_KEY = 'recipe-loom:project:v3';

const A_ID = 'c_mem_a';
const B_ID = 'c_mem_b';
const C_ID = 'c_mem_c';
const BIG_ID = 'c_mem_big';
const SMALL_ID = 'c_mem_small';

const results = [];
const pageErrors = [];
let app = null;
let cdpBrowser = null;
let child = null;
let launchMode = 'electron';
let page = null;
let baseFile = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 10000, intervalMs = 60) {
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
        .screenshot({ path: path.join(diagnosticsDir, `fail-${runStamp}-${String(results.length).padStart(2, '0')}.png`) })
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
        .screenshot({ path: path.join(diagnosticsDir, `fail-section-${runStamp}-${results.length}.png`) })
        .catch(() => undefined);
    }
  }
}

/* ── 存档读取 / 注入 ─────────────────────────────────────── */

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

async function waitForFile(predicate, description, timeoutMs = 12000) {
  return waitFor(async () => {
    const file = await storedFile();
    if (!file) return null;
    return (await predicate(file)) ? file : null;
  }, `本地自动保存（v3）：${description}`, timeoutMs);
}

/** 从存档 file 的当前活动页取数据。 */
function sheetOf(file) {
  const editor = file?.editor;
  const activeId = editor?.activeSheetId;
  return (editor?.sheets ?? []).find((item) => item.id === activeId) ?? null;
}

function containersOf(file) {
  return sheetOf(file)?.containers ?? [];
}

function containerOf(file, id) {
  return containersOf(file).find((item) => item.id === id) ?? null;
}

function memberKey(member) {
  if (!member || typeof member !== 'object') return 'invalid';
  if (member.kind === 'element') return `element:${member.type}:${member.name}`;
  if (member.kind === 'table') return `table:${member.id}`;
  if (member.kind === 'text-box') return `text-box:${member.id}`;
  if (member.kind === 'shape') return `shape:${member.id}`;
  return 'unknown';
}

function memberKeys(container) {
  assert.ok(Array.isArray(container?.members), `容器 ${container?.id} 应有显式 members 数组`);
  return container.members.map(memberKey).sort();
}

/** 所有容器成员合集中，任一成员 key 至多出现一次（排他 / 无双重归属）。 */
function assertNoDualMembership(file) {
  const owner = new Map();
  for (const container of containersOf(file)) {
    for (const member of container.members ?? []) {
      const key = memberKey(member);
      assert.ok(
        !owner.has(key),
        `成员 ${key} 同时属于 ${owner.get(key)} 和 ${container.id}`,
      );
      owner.set(key, container.id);
    }
  }
}

function positionOf(file, type, name) {
  return sheetOf(file)?.positions?.[type]?.[name] ?? null;
}

function assertPosition(file, type, name, x, y, tolerance = 1.5) {
  const pos = positionOf(file, type, name);
  assert.ok(pos, `缺少 ${type}:${name} 的位置`);
  assert.ok(
    Math.abs(pos.x - x) <= tolerance && Math.abs(pos.y - y) <= tolerance,
    `${type}:${name} 位置应约为 (${x}, ${y})，实际 (${pos.x}, ${pos.y})`,
  );
}

/**
 * 把当前存档的活动页重置为示例初始数据（baseFile 的页）并换成给定容器后 reload。
 * 每次场景彼此独立；容器带显式 members 时原样保留，不带 members 时走旧文档迁移。
 */
async function resetExample(containers) {
  const injected = await page.evaluate(
    ({ key, base, items }) => {
      const raw = window.localStorage.getItem(key);
      if (!raw) return { error: 'missing-record' };
      const record = JSON.parse(raw);
      const file = record?.file;
      const activeId = file?.editor?.activeSheetId;
      const sheets = file?.editor?.sheets;
      const baseEditor = base?.editor;
      const baseSheet = (baseEditor?.sheets ?? []).find((item) => item.id === baseEditor?.activeSheetId);
      if (!file || !Array.isArray(sheets) || !baseSheet) return { error: 'missing-sheet' };
      const index = sheets.findIndex((item) => item.id === activeId);
      if (index < 0) return { error: 'missing-active' };
      const nextSheet = JSON.parse(JSON.stringify(baseSheet));
      nextSheet.containers = items;
      sheets[index] = nextSheet;
      window.localStorage.setItem(key, JSON.stringify(record));
      return { sheetId: activeId, sheetName: nextSheet.name };
    },
    { key: STORAGE_KEY, base: baseFile, items: containers },
  );
  assert.ok(!injected.error, `容器注入失败：${injected.error}`);
  assert.equal(injected.sheetName, '配方图', '应注入到示例当前页「配方图」');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await waitFor(
    async () => (await page.locator('[data-testid="element-card"]').count()) >= 25,
    'reload 后示例卡片渲染',
    15000,
  );
  await waitFor(
    async () =>
      (await page.locator('[data-testid="loom-container"][data-container-id]').count()) === containers.length,
    `reload 后 ${containers.length} 个容器渲染`,
    8000,
  );
  // 等自动保存写出与注入等价的容器数据（含迁移 / 显式 members），确保后续断言读的是应用持久化结果。
  await waitForFile((file) => {
    const saved = containersOf(file);
    if (saved.length !== containers.length) return false;
    return containers.every((item) => {
      const match = saved.find((entry) => entry.id === item.id);
      return Boolean(match) && Array.isArray(match.members);
    });
  }, '注入容器生效并写回显式 members');
  await page.waitForTimeout(120);
}

/* ── DOM / 指针小工具 ─────────────────────────────────────── */

function card(typeName, elementName) {
  return page.locator(
    `[data-testid="element-card"][data-element-type="${typeName}"][data-element-name="${elementName}"]`,
  );
}

function containerEl(id) {
  return page.locator(`[data-testid="loom-container"][data-container-id="${id}"]`);
}

async function worldZoom() {
  return page.evaluate(() => {
    const world = document.querySelector('.world');
    if (!world) return null;
    const transform = getComputedStyle(world).transform;
    if (!transform || transform === 'none') return 1;
    const match = transform.match(/matrix\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(',').map((item) => Number(item));
    return Number.isFinite(parts[0]) ? parts[0] : null;
  });
}

async function dragPoint(from, to, steps = 12) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

/** 用真实鼠标把一张可见卡片拖动 (worldDx, worldDy) 世界坐标。 */
async function dragCardByWorld(typeName, name, worldDx, worldDy) {
  const locator = card(typeName, name);
  await locator.waitFor({ state: 'visible', timeout: 6000 });
  const box = await locator.boundingBox();
  assert.ok(box, `${typeName}:${name} 卡片应有边界框`);
  const zoom = await worldZoom();
  assert.ok(zoom && zoom > 0, `应读到画布缩放，实际 ${zoom}`);
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const to = { x: from.x + worldDx * zoom, y: from.y + worldDy * zoom };
  await dragPoint(from, to);
}

async function toggleContainer(id) {
  const button = containerEl(id).locator('[data-testid="container-collapse-toggle"]');
  await button.waitFor({ state: 'visible', timeout: 5000 });
  await button.click();
}

async function pressShortcut(key) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press(key);
}

/** 卡片在画布世界坐标中的矩形（屏幕 bbox 经 .world 的 matrix 反算）。 */
async function cardWorldBox(typeName, name) {
  return page.evaluate(
    ({ type, elementName }) => {
      const el = document.querySelector(
        `[data-testid="element-card"][data-element-type="${type}"][data-element-name="${elementName}"]`,
      );
      if (!el) return null;
      const world = document.querySelector('.world');
      const transform = world ? getComputedStyle(world).transform : '';
      const match = transform.match(/matrix\(([^)]+)\)/);
      const parts = match ? match[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0];
      const rect = el.getBoundingClientRect();
      return {
        x: (rect.left - parts[4]) / parts[0],
        y: (rect.top - parts[5]) / parts[3],
        w: rect.width / parts[0],
        h: rect.height / parts[3],
      };
    },
    { type: typeName, elementName: name },
  );
}

async function loadExampleProject() {
  await page.locator('[aria-label="更多操作"]').click();
  await page.getByRole('menuitem', { name: /打开示例文件/ }).click();
  await waitFor(
    async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例',
    '示例工程标题',
    10000,
  );
  await waitFor(
    async () => (await page.locator('[data-testid="element-card"]').count()) > 0,
    '示例卡片出现',
    10000,
  );
  await page.waitForTimeout(300);
}

/**
 * 受限环境回退：Playwright 的 electron.launch 用管道 stdio 与 Electron 通信，在部分沙箱里
 * 直接 EPERM。这里改用 stdio:'ignore' 启动 Electron（带远程调试端口），再用 CDP 连接驱动页面。
 * 正常环境不会走到这里（仍优先 electron.launch，行为与其它 UI 测试一致）。
 */
async function launchViaCdp(env) {
  const require = createRequire(import.meta.url);
  const executable = require('electron');
  assert.ok(typeof executable === 'string' && fs.existsSync(executable), `找不到 Electron 可执行文件：${executable}`);
  const port = 9400 + Math.floor(Math.random() * 400);
  child = spawn(executable, [launchRoot, '--no-sandbox', `--remote-debugging-port=${port}`], {
    cwd: root,
    env,
    stdio: 'ignore',
  });
  child.on('error', () => undefined);
  await waitFor(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        return response.ok;
      } catch {
        return false;
      }
    },
    'Electron 远程调试端口就绪',
    40000,
    400,
  );
  cdpBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  await waitFor(() => {
    const pages = cdpBrowser.contexts().flatMap((context) => context.pages());
    return pages.find((candidate) => candidate.url().startsWith('file://')) ?? null;
  }, 'Electron 应用页面就绪', 30000, 300);
  page = cdpBrowser.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().startsWith('file://'));
  assert.ok(page, 'CDP 连接后应找到应用页面');
}

/* ── 主流程 ───────────────────────────────────────────────── */

/**
 * 只为脚本自己创建的 staging 根装配主进程文件（electron / build / package.json）。
 * 绝不改写或清理外部 GRAPHCRAFT_UI_APP_ROOT 指向的应用根，也不触碰仓库根。
 */
function prepareStagingRoot() {
  if (!ownsStagingRoot) return;
  const indexHtml = path.join(stagingAppRoot, 'dist', 'index.html');
  assert.ok(
    fs.existsSync(indexHtml),
    `缺少 staging 构建产物：${indexHtml}。请用 npm run test:container-members-ui，或先把最新构建输出到该目录。`,
  );
  fs.mkdirSync(stagingAppRoot, { recursive: true });
  for (const dir of ['electron', 'build']) {
    const source = path.join(root, dir);
    if (fs.existsSync(source)) fs.cpSync(source, path.join(stagingAppRoot, dir), { recursive: true });
  }
  fs.copyFileSync(path.join(root, 'package.json'), path.join(stagingAppRoot, 'package.json'));
}

function cleanupStagingRoot() {
  if (!ownsStagingRoot) return;
  fs.rmSync(stagingAppRoot, { recursive: true, force: true });
}

async function main() {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(diagnosticsDir, { recursive: true });
  prepareStagingRoot();
  process.env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  env.GRAPHCRAFT_HEADLESS = process.argv.includes('--headless') ? '1' : '0';

  try {
    app = await electron.launch({ args: [launchRoot, '--no-sandbox'], cwd: root, env, timeout: 40000 });
    page = await app.firstWindow({ timeout: 30000 });
    launchMode = 'electron';
  } catch (error) {
    console.warn(
      `electron.launch 不可用（${error instanceof Error ? error.message.split('\n')[0] : String(error)}），改用 stdio:'ignore' 启动 + CDP 连接。`,
    );
    launchMode = 'cdp';
    await launchViaCdp(env);
  }
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await page.waitForTimeout(400);
  if (launchMode === 'electron') {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
    });
  } else {
    // CDP 模式没有 ElectronApplication 句柄，用设备度量覆盖到同样的 1440×900 视口。
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
  }
  await page.waitForTimeout(300);

  await section('隔离启动与示例基线', async () => {
    await check('Electron userData 指向隔离临时目录', async () => {
      if (launchMode === 'electron') {
        const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
        assert.equal(
          path.resolve(actual).toLowerCase(),
          path.resolve(userDataDir).toLowerCase(),
          `userData 应为隔离目录：${userDataDir}，实际 ${actual}`,
        );
      } else {
        // CDP 模式无 ElectronApplication 句柄：以隔离目录被实际写入来验证 GRAPHCRAFT_USER_DATA_DIR 生效。
        assert.ok(
          fs.existsSync(userDataDir) && fs.readdirSync(userDataDir).length > 0,
          `隔离 userData 目录应存在且已被写入：${userDataDir}`,
        );
      }
      assert.ok(page.url().startsWith('file://'), `应加载本地构建页面，实际 ${page.url()}`);
    });

    await check('载入示例并记录基线存档', async () => {
      await loadExampleProject();
      baseFile = await waitForFile(
        (file) =>
          Boolean(file?.types?.['配方']?.['铁矿开采']) &&
          Boolean(file?.types?.['物品']?.['铁矿石']) &&
          Boolean(file?.types?.['建筑']?.['采矿机']) &&
          sheetOf(file)?.name === '配方图' &&
          Boolean(sheetOf(file)?.positions?.['配方']?.['铁矿开采']) &&
          Boolean(sheetOf(file)?.positions?.['配方']?.['齿轮加工']) &&
          containersOf(file).length === 0,
        '示例工程自动保存基线（示例类型 / 元素 / 页名 / 卡片位置）',
      );
      // 深拷贝，避免后续 reload 的读改写影响基线。
      baseFile = JSON.parse(JSON.stringify(baseFile));
      assert.ok(sheetOf(baseFile)?.positions?.['配方']?.['铁矿开采'], '基线含示例卡片位置');
    });
  });

  /* ── 场景 1：重叠且均收起 ─────────────────────────────────── */
  await section('重叠的两个收起容器：拖动一个不带走另一个的成员', async () => {
    // A 面积 460×420=193200 > B 400×330=132000。
    // 中心命中：配方 铁矿开采 (108,52) / 物品 铁矿石 (108,145) 仅 A；
    // 配方 铜矿开采 (108,232) / 物品 铜矿石 (108,325) / 配方 煤炭开采 (108,412) 同时命中 A、B → B。
    const CONTAINERS = [
      { id: A_ID, title: '大组', x: 0, y: 0, w: 460, h: 420, collapsed: true },
      { id: B_ID, title: '小组', x: 0, y: 150, w: 400, h: 330, collapsed: true },
    ];
    const aKeys = ['element:配方:铁矿开采', 'element:物品:铁矿石'].sort();
    const bKeys = ['element:配方:铜矿开采', 'element:物品:铜矿石', 'element:配方:煤炭开采'].sort();

    await check('旧文档（无 members）迁移为唯一归属并写回存档；收起态缩略图只含自己的成员', async () => {
      await resetExample(CONTAINERS);
      const file = await waitForFile((current) => {
        const a = containerOf(current, A_ID);
        const b = containerOf(current, B_ID);
        return Boolean(a && b && Array.isArray(a.members) && Array.isArray(b.members));
      }, '两容器成员迁移写回');
      assert.deepEqual(memberKeys(containerOf(file, A_ID)), aKeys, 'A 的显式成员');
      assert.deepEqual(memberKeys(containerOf(file, B_ID)), bKeys, 'B 的显式成员（重叠区归小面积）');
      assertNoDualMembership(file);
      assert.equal(await containerEl(A_ID).getAttribute('data-collapsed'), 'true');
      assert.equal(await containerEl(B_ID).getAttribute('data-collapsed'), 'true');
      assert.equal(
        await containerEl(A_ID).locator('[data-testid="container-thumbnail"] rect').count(),
        aKeys.length,
        'A 收起缩略图矩形数 = A 成员数',
      );
      assert.equal(
        await containerEl(B_ID).locator('[data-testid="container-thumbnail"] rect').count(),
        bKeys.length,
        'B 收起缩略图矩形数 = B 成员数',
      );
      // 收起时成员卡片都隐藏（两个容器成员互不重叠，共 5 张）。
      for (const [type, name] of [['配方', '铁矿开采'], ['物品', '铁矿石'], ['配方', '铜矿开采'], ['物品', '铜矿石'], ['配方', '煤炭开采']]) {
        assert.equal(await card(type, name).count(), 0, `${type}:${name} 应收起隐藏`);
      }
      // 非成员卡片保持显示。
      assert.equal(await card('配方', '铁板熔炼').count(), 1, '非成员卡片不被隐藏');
    });

    await check('拖动 A 的收起盒：A 成员随位移，B 成员位置不变；成员集合不变', async () => {
      const before = await waitForFile((file) => Boolean(containerOf(file, A_ID)), '拖动前存档');
      const aBefore = containerOf(before, A_ID);
      assert.equal(aBefore.x, 0);
      assert.equal(aBefore.y, 0);
      const box = await containerEl(A_ID).boundingBox();
      assert.ok(box, 'A 收起盒可见');
      const zoom = await worldZoom();
      assert.ok(zoom && zoom > 0, `应读到画布缩放，实际 ${zoom}`);
      const dxScreen = 60;
      const dyScreen = 40;
      const start = {
        x: box.x + Math.min(24, box.width / 4),
        y: box.y + Math.min(14, box.height / 4),
      };
      await dragPoint(start, { x: start.x + dxScreen, y: start.y + dyScreen });

      const moved = await waitForFile((file) => {
        const a = containerOf(file, A_ID);
        return (
          Boolean(a) &&
          a.collapsed === true &&
          Math.abs(a.x - dxScreen / zoom) <= 1.5 &&
          Math.abs(a.y - dyScreen / zoom) <= 1.5 &&
          Boolean(sheetOf(file)?.positions)
        );
      }, '拖动后 A 收起盒位置变化（x/y = 指针位移/zoom，w/h 不变）');
      const a = containerOf(moved, A_ID);
      const b = containerOf(moved, B_ID);
      assert.equal(a.w, 460, 'A 宽度数据不变');
      assert.equal(a.h, 420, 'A 高度数据不变');
      assert.equal(b.x, 0, 'B 未被拖动');
      assert.equal(b.y, 150, 'B 未被拖动');
      assert.deepEqual(memberKeys(a), aKeys, '拖动容器不重新判定归属：A 成员不变');
      assert.deepEqual(memberKeys(b), bKeys, 'B 成员不变');
      assertNoDualMembership(moved);

      const baseSheet = sheetOf(baseFile);
      for (const [type, name] of [['配方', '铁矿开采'], ['物品', '铁矿石']]) {
        const origin = baseSheet.positions[type][name];
        assertPosition(moved, type, name, origin.x + a.x, origin.y + a.y, 0.3);
      }
      for (const [type, name] of [['配方', '铜矿开采'], ['物品', '铜矿石'], ['配方', '煤炭开采']]) {
        const origin = baseSheet.positions[type][name];
        assertPosition(moved, type, name, origin.x, origin.y, 0.001);
      }
    });

    await check('展开 A / B：成员卡片正确显示，归属不变且无双重归属', async () => {
      await toggleContainer(A_ID);
      await waitFor(
        async () => (await containerEl(A_ID).getAttribute('data-collapsed')) === null,
        'A 展开',
        5000,
      );
      await waitFor(async () => (await card('配方', '铁矿开采').count()) === 1, '铁矿开采按新位置显示', 5000);
      await waitFor(async () => (await card('物品', '铁矿石').count()) === 1, '铁矿石按新位置显示', 5000);
      // B 仍收起：它的成员仍隐藏，A 的成员不被 B 隐藏。
      assert.equal(await card('配方', '铜矿开采').count(), 0, 'B 收起时其成员仍隐藏');
      assert.equal(await card('物品', '铜矿石').count(), 0, 'B 收起时其成员仍隐藏');

      await toggleContainer(B_ID);
      await waitFor(
        async () => (await containerEl(B_ID).getAttribute('data-collapsed')) === null,
        'B 展开',
        5000,
      );
      for (const [type, name] of [['配方', '铜矿开采'], ['物品', '铜矿石'], ['配方', '煤炭开采']]) {
        await waitFor(async () => (await card(type, name).count()) === 1, `${type}:${name} 展开显示`, 5000);
      }
      const file = await waitForFile((current) => {
        const a = containerOf(current, A_ID);
        const b = containerOf(current, B_ID);
        return Boolean(a && b && a.collapsed !== true && b.collapsed !== true);
      }, '展开态存档');
      assert.deepEqual(memberKeys(containerOf(file, A_ID)), aKeys, '展开不改 A 成员');
      assert.deepEqual(memberKeys(containerOf(file, B_ID)), bKeys, '展开不改 B 成员');
      assertNoDualMembership(file);
    });
  });

  /* ── 场景 2：卡片拖入 / 拖出 ──────────────────────────────── */
  await section('卡片拖入 / 拖出容器：显式 members 随落定更新、收起隐藏与缩略图正确', async () => {
    const C = { id: C_ID, title: 'C组', x: 0, y: 0, w: 560, h: 420, members: [] };

    await check('显式空 members 的容器不自动收纳；拖动落定后才写入成员', async () => {
      await resetExample([C]);
      const file = await waitForFile((current) => Boolean(containerOf(current, C_ID)), 'C 注入生效');
      assert.deepEqual(memberKeys(containerOf(file, C_ID)), [], '显式空数组不被迁移 / 不自动吸卡片');
      assert.equal(await card('配方', '铁矿开采').count(), 1, '展开容器内非成员卡片照常显示');
      // 把 (0,0) 的 铁矿开采 小幅拖到 (100,60)：仍落在 C 内 → 落定后成为成员。
      await dragCardByWorld('配方', '铁矿开采', 100, 60);
      const after1 = await waitForFile((current) => {
        const c = containerOf(current, C_ID);
        if (!c || !Array.isArray(c.members)) return false;
        const pos = positionOf(current, '配方', '铁矿开采');
        return Boolean(pos) && Math.abs(pos.x - 100) <= 1.5 && Math.abs(pos.y - 60) <= 1.5;
      }, '铁矿开采拖入后落定');
      assert.deepEqual(memberKeys(containerOf(after1, C_ID)), ['element:配方:铁矿开采'], '落定后成员写入');
      assertPosition(after1, '配方', '铁矿开采', 100, 60);
    });

    await check('拖入第二张卡片：members 增加；收起后成员隐藏、缩略图只含成员', async () => {
      // 齿轮加工 (720,180) 原在 C 外 → 拖到 (100,250)，中心 (208,302) 落在 C 内。
      await dragCardByWorld('配方', '齿轮加工', -620, 70);
      const after2 = await waitForFile((current) => {
        const c = containerOf(current, C_ID);
        if (!c || !Array.isArray(c.members)) return false;
        const pos = positionOf(current, '配方', '齿轮加工');
        return (
          Boolean(pos) &&
          Math.abs(pos.x - 100) <= 1.5 &&
          Math.abs(pos.y - 250) <= 1.5 &&
          c.members.some((m) => memberKey(m) === 'element:配方:齿轮加工')
        );
      }, '齿轮加工拖入落定');
      assert.deepEqual(
        memberKeys(containerOf(after2, C_ID)),
        ['element:配方:铁矿开采', 'element:配方:齿轮加工'].sort(),
        '两张卡片均为 C 的成员',
      );

      await toggleContainer(C_ID);
      await waitFor(async () => (await containerEl(C_ID).getAttribute('data-collapsed')) === 'true', 'C 收起', 5000);
      await waitFor(async () => (await card('配方', '齿轮加工').count()) === 0, '成员卡片 齿轮加工 收起隐藏', 5000);
      await waitFor(async () => (await card('配方', '铁矿开采').count()) === 0, '成员卡片 铁矿开采 收起隐藏', 5000);
      assert.equal(
        await containerEl(C_ID).locator('[data-testid="container-thumbnail"] rect').count(),
        2,
        '收起缩略图矩形数 = 成员数 2',
      );
      assert.equal(await card('配方', '煤炭开采').count(), 1, 'C 内非成员卡片不随收起隐藏（显式成员）');

      await toggleContainer(C_ID);
      await waitFor(async () => (await containerEl(C_ID).getAttribute('data-collapsed')) === null, 'C 展开', 5000);
      await waitFor(async () => (await card('配方', '齿轮加工').count()) === 1, '展开后成员恢复显示', 5000);
    });

    await check('拖出容器：members 移除该卡片；收起只隐藏仍在容器内的成员', async () => {
      // 把 (100,60) 的 铁矿开采 拖到 (800,600)，中心 (908,652) 落在 C 外 → 无归属。
      await dragCardByWorld('配方', '铁矿开采', 700, 540);
      const after3 = await waitForFile((current) => {
        const c = containerOf(current, C_ID);
        if (!c || !Array.isArray(c.members)) return false;
        const pos = positionOf(current, '配方', '铁矿开采');
        return Boolean(pos) && Math.abs(pos.x - 800) <= 1.5 && Math.abs(pos.y - 600) <= 1.5;
      }, '铁矿开采拖出落定');
      assert.deepEqual(memberKeys(containerOf(after3, C_ID)), ['element:配方:齿轮加工'], '拖出后成员移除');
      assertPosition(after3, '配方', '铁矿开采', 800, 600);

      await toggleContainer(C_ID);
      await waitFor(async () => (await containerEl(C_ID).getAttribute('data-collapsed')) === 'true', 'C 再次收起', 5000);
      await waitFor(async () => (await card('配方', '齿轮加工').count()) === 0, '齿轮加工 收起隐藏', 5000);
      assert.equal(await card('配方', '铁矿开采').count(), 1, '已拖出的卡片不被隐藏');
      assert.equal(
        await containerEl(C_ID).locator('[data-testid="container-thumbnail"] rect').count(),
        1,
        '缩略图矩形数 = 当前成员数 1',
      );

      await toggleContainer(C_ID);
      await waitFor(async () => (await containerEl(C_ID).getAttribute('data-collapsed')) === null, 'C 展开', 5000);
      const file = await waitForFile((current) => Boolean(containerOf(current, C_ID)) && containerOf(current, C_ID).collapsed !== true, '展开存档');
      assert.deepEqual(memberKeys(containerOf(file, C_ID)), ['element:配方:齿轮加工'], '展开不改成员');
    });
  });

  /* ── 场景 3 / 4：重叠交界归小 + 一次撤销 ─────────────────── */
  await section('拖入两个重叠容器交界归面积小者；一次撤销回退拖动与归属', async () => {
    // P 面积 600×500=300000 > Q 400×500=200000；重叠区 x∈[300,400], y∈[0,500]。
    // 齿轮加工 → 拖到 (240,200)，中心 (348,252) 位于重叠区 → 应归 Q。
    const P = {
      id: BIG_ID,
      title: '大容器',
      x: 300,
      y: 0,
      w: 600,
      h: 500,
      members: [{ kind: 'element', type: '配方', name: '齿轮加工' }],
    };
    const Q = { id: SMALL_ID, title: '小容器', x: 0, y: 0, w: 400, h: 500, members: [] };

    await check('拖动前：齿轮加工归大容器；落到重叠交界后改归小容器', async () => {
      await resetExample([P, Q]);
      const before = await waitForFile((current) => {
        const p = containerOf(current, BIG_ID);
        const q = containerOf(current, SMALL_ID);
        return Boolean(p && q && Array.isArray(p.members) && Array.isArray(q.members));
      }, 'P/Q 注入生效');
      assert.deepEqual(memberKeys(containerOf(before, BIG_ID)), ['element:配方:齿轮加工'], '初始归大容器');
      assert.deepEqual(memberKeys(containerOf(before, SMALL_ID)), [], '小容器初始无成员');
      assertPosition(before, '配方', '齿轮加工', 720, 180, 0.001);
      assert.equal(await card('配方', '齿轮加工').count(), 1, '齿轮加工可见（展开容器成员照常显示）');

      await dragCardByWorld('配方', '齿轮加工', -480, 20);
      const dropped = await waitForFile((current) => {
        const p = containerOf(current, BIG_ID);
        const q = containerOf(current, SMALL_ID);
        if (!p || !q || !Array.isArray(p.members) || !Array.isArray(q.members)) return false;
        const pos = positionOf(current, '配方', '齿轮加工');
        return (
          Boolean(pos) &&
          Math.abs(pos.x - 240) <= 1.5 &&
          Math.abs(pos.y - 200) <= 1.5 &&
          q.members.some((m) => memberKey(m) === 'element:配方:齿轮加工')
        );
      }, '拖到重叠交界落定');
      assertPosition(dropped, '配方', '齿轮加工', 240, 200);
      assert.deepEqual(memberKeys(containerOf(dropped, SMALL_ID)), ['element:配方:齿轮加工'], '重叠 → 归面积小的 Q');
      assert.deepEqual(memberKeys(containerOf(dropped, BIG_ID)), [], '大容器移除该成员');
      assertNoDualMembership(dropped);
    });

    await check('一次 Ctrl+Z 同时回退「拖动位置 + 归属变化」', async () => {
      await pressShortcut('Control+z');
      const undone = await waitForFile((current) => {
        const p = containerOf(current, BIG_ID);
        const q = containerOf(current, SMALL_ID);
        if (!p || !q || !Array.isArray(p.members) || !Array.isArray(q.members)) return false;
        const pos = positionOf(current, '配方', '齿轮加工');
        return (
          Boolean(pos) &&
          Math.abs(pos.x - 720) <= 1.5 &&
          Math.abs(pos.y - 180) <= 1.5 &&
          p.members.some((m) => memberKey(m) === 'element:配方:齿轮加工')
        );
      }, '撤销一次后位置与归属同时复原');
      assertPosition(undone, '配方', '齿轮加工', 720, 180);
      assert.deepEqual(memberKeys(containerOf(undone, BIG_ID)), ['element:配方:齿轮加工'], '撤销后归大容器');
      assert.deepEqual(memberKeys(containerOf(undone, SMALL_ID)), [], '撤销后小容器无该成员');
      assertNoDualMembership(undone);
      // DOM 上卡片也回到原世界位置（屏幕 bbox 经 .world 变换反算约 (720,180)）。
      await waitFor(async () => {
        const box = await cardWorldBox('配方', '齿轮加工');
        return Boolean(box) && Math.abs(box.x - 720) <= 2 && Math.abs(box.y - 180) <= 2;
      }, '撤销后卡片 DOM 位置回到 (720,180)', 5000);
    });
  });

  /* ── 汇总 ─────────────────────────────────────────────────── */
  console.log('\n──────── 汇总 ────────');
  const failed = results.filter((item) => !item.ok);
  console.log(`通过 ${results.length - failed.length} / ${results.length}`);
  if (failed.length) {
    console.error('失败项目：');
    for (const item of failed) console.error(`  - ${item.name}\n      ${item.detail}`);
  }
  if (pageErrors.length) {
    console.error(`页面错误（${pageErrors.length}）：`);
    for (const message of pageErrors) console.error(`  - ${message}`);
  }
  if (failed.length || pageErrors.length) process.exitCode = 1;
}

let exitCode = 0;
try {
  await main();
  exitCode = process.exitCode ?? 0;
} catch (error) {
  console.error('测试运行中断：', error instanceof Error ? error.stack || error.message : error);
  exitCode = 1;
} finally {
  try {
    if (app) await app.close();
  } catch {
    /* ignore */
  }
  try {
    if (cdpBrowser) await cdpBrowser.close();
  } catch {
    /* ignore */
  }
  try {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  try {
    // 只清理脚本自己装配的 staging 根；失败截图目录保留为诊断证据。
    cleanupStagingRoot();
  } catch {
    /* ignore */
  }
}
process.exit(exitCode);
