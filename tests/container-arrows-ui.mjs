#!/usr/bin/env node
/**
 * 容器收纳后保留 / 合并引用箭头 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/container-arrows-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-container-arrows-ui/user-data（独立临时目录），
 *       全程不读写用户真实实例数据；测试结束删除自建临时目录。
 * 默认显示真实窗口；可加 --headless 走隐藏窗口回退。
 * 可用 GRAPHCRAFT_UI_APP_ROOT 指向一份等价的应用根目录（受限环境下 dist 不可写时的临时构建副本）。
 *
 * 场景（示例工程 + 注入两个展开容器后 reload）：
 *  - 建筑组 C_B ⌈0,580,480,140⌉ 只包住 建筑 采矿机 / 熔炼炉 的中心；
 *  - 配方组 C_R ⌈0,0,280,120⌉ 只包住 配方 铁矿开采 的中心。
 * 断言：
 *  1. 初始无代理箭头；科技 基础冶炼 → 采矿机 / 熔炼炉 / 拉丝机 / 高炉 均为普通箭头；
 *  2. 收起 C_B：成员卡片从 DOM 消失；基础冶炼→采矿机 与 基础冶炼→熔炼炉 合并成 1 条代理箭头
 *     （data-proxy-sources="2"、data-proxy-to-container=C_B、from=科技 基础冶炼、无 to-type/name）；
 *     基础冶炼→拉丝机 / 高炉 仍为普通箭头；代理箭头有命中带（可点选查看详情）与两端圆点、
 *     无 label、仍不可 Delete；
 *     收起盒贴原容器右上角：右边缘 / 上边缘不变，宽高为 min(w,240) × min(h,148)（×zoom）；
 *  3. 展开 C_B：两条普通箭头恢复、无代理箭头；展开后 bbox 回到收起前的 left/top/width/height（互逆）；
 *  4. 收起 C_R：配方 铁矿开采 → 建筑 采矿机 / 物品 铁矿石 变成 容器→外部元素 的 2 条代理箭头
 *     （data-proxy-from-container=C_R、无 from-type/name、data-proxy-sources="1"）；
 *     无关的 配方 铁板熔炼 → 物品 铁板 仍为普通箭头；
 *  5. 展开 C_R：普通箭头恢复、无代理箭头；展开后 bbox 回到收起前的 left/top/width/height（互逆）；
 *  6. 再次收起 C_B → 用鼠标拖动收起盒 (dx,dy) → 展开：展开 bbox 的右/上边缘 = 拖动后收起盒的
 *     右/上边缘、宽高回到原数据 480×140×zoom；存档 x/y 仅随拖动位移（dx/zoom、dy/zoom），
 *     w/h 不变；收起/展开切换本身不改写 x/y/w/h（只切 collapsed）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, 'tests', '.tmp-container-arrows-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const STORAGE_KEY = 'recipe-loom:project:v3';
const launchRoot = process.env.GRAPHCRAFT_UI_APP_ROOT
  ? path.resolve(process.env.GRAPHCRAFT_UI_APP_ROOT)
  : root;

const C_BUILDINGS = 'c_arrow_buildings';
const C_RECIPES = 'c_arrow_recipes';
const PROXY_ID_PREFIX = '\u0000collapsed:';
const CONTAINERS = [
  { id: C_BUILDINGS, title: '建筑组', x: 0, y: 580, w: 480, h: 140 },
  { id: C_RECIPES, title: '采集配方', x: 0, y: 0, w: 280, h: 120 },
];

const results = [];
const pageErrors = [];
let app = null;
let page = null;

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

async function waitForFile(predicate, description, timeoutMs = 10000) {
  return waitFor(async () => {
    const file = await storedFile();
    if (!file) return null;
    return (await predicate(file)) ? file : null;
  }, `本地自动保存（v3）：${description}`, timeoutMs);
}

/** 从存档 file 的当前活动页取指定容器数据（x/y/w/h/collapsed）。 */
function containerFromFile(file, id) {
  const editor = file?.editor;
  const activeId = editor?.activeSheetId;
  const sheet = (editor?.sheets ?? []).find((item) => item.id === activeId);
  return (sheet?.containers ?? []).find((item) => item.id === id) ?? null;
}

/** 存档 file 当前活动页的 arrowAnchors（无则空对象）。 */
function sheetAnchorsFromFile(file) {
  const editor = file?.editor;
  const activeId = editor?.activeSheetId;
  const sheet = (editor?.sheets ?? []).find((item) => item.id === activeId);
  return sheet?.arrowAnchors ?? {};
}

/** 把两个容器注入当前活动页的存档 file 后 reload，让应用重新读取 localStorage。 */
async function injectContainersAndReload(containers) {
  const injected = await page.evaluate(
    ({ key, items }) => {
      const raw = window.localStorage.getItem(key);
      if (!raw) return { error: 'missing-record' };
      const record = JSON.parse(raw);
      const file = record.file;
      const activeId = file?.editor?.activeSheetId;
      const sheet = (file?.editor?.sheets ?? []).find((item) => item.id === activeId);
      if (!sheet) return { error: 'missing-sheet' };
      const existing = Array.isArray(sheet.containers) ? sheet.containers.slice() : [];
      const existingIds = new Set(existing.map((item) => item && item.id));
      for (const item of items) {
        if (!existingIds.has(item.id)) existing.push(item);
      }
      sheet.containers = existing;
      window.localStorage.setItem(key, JSON.stringify(record));
      return { sheetName: sheet.name, count: existing.length };
    },
    { key: STORAGE_KEY, items: containers },
  );
  assert.ok(!injected.error, `容器注入失败：${injected.error}`);
  assert.equal(injected.sheetName, '配方图', '应注入到示例当前页「配方图」');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await waitFor(
    async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例',
    'reload 后恢复示例工程',
    10000,
  );
  await waitFor(
    async () => (await page.locator('[data-testid="element-card"]').count()) >= 25,
    'reload 后卡片渲染',
    10000,
  );
  await waitFor(
    async () =>
      (await page.locator('[data-testid="loom-container"][data-container-id]').count()) === 2,
    '两个容器渲染',
    5000,
  );
  await waitFor(
    async () => (await page.locator('[data-testid="reference-arrow"]').count()) > 0,
    '引用箭头渲染',
    5000,
  );
}

/* ── DOM 小工具 ───────────────────────────────────────────── */

function card(typeName, elementName) {
  return page.locator(
    `[data-testid="element-card"][data-element-type="${typeName}"][data-element-name="${elementName}"]`,
  );
}

function containerEl(id) {
  return page.locator(`[data-testid="loom-container"][data-container-id="${id}"]`);
}

/** 画布世界层当前缩放（getComputedStyle(.world).transform 的 matrix a 分量）。 */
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

/** 读取指定箭头的两端手柄状态（按 data-arrow-id 精确匹配，避免 NUL 进 CSS 选择器）。 */
async function handleState(arrowId) {
  return page.evaluate((id) => {
    return [...document.querySelectorAll('[data-canvas-interactive="edge-handle"]')]
      .filter((element) => element.getAttribute('data-arrow-id') === id)
      .map((element) => ({
        end: element.getAttribute('data-edge-end'),
        custom: element.getAttribute('data-has-custom-anchor'),
        edgeId: element.getAttribute('data-edge-id'),
      }));
  }, arrowId);
}

/** 指定箭头某一端圆点在屏幕上的中心坐标；代理 id 含 NUL，不能用属性选择器。 */
async function handlePoint(arrowId, end) {
  return page.evaluate(
    ({ id, wanted }) => {
      const element = [...document.querySelectorAll('[data-canvas-interactive="edge-handle"]')].find(
        (node) => node.getAttribute('data-arrow-id') === id && node.getAttribute('data-edge-end') === wanted,
      );
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    },
    { id: arrowId, wanted: end },
  );
}

async function arrowPathD(arrowId) {
  return page.evaluate((id) => {
    const group = [...document.querySelectorAll('[data-testid="reference-arrow"]')].find(
      (element) => element.getAttribute('data-arrow-id') === id,
    );
    return group?.querySelector('.loom-arrow-line')?.getAttribute('d') ?? null;
  }, arrowId);
}

async function dragPoint(from, to, steps = 10) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

/** 按端点属性找代理箭头并返回其合成 id（data-arrow-id 含 NUL，避免用属性选择器）。 */
async function proxyArrowId(match) {
  return page.evaluate((wanted) => {
    const groups = [...document.querySelectorAll('[data-testid="reference-arrow"][data-proxy="true"]')];
    for (const group of groups) {
      let matched = true;
      for (const [key, value] of Object.entries(wanted)) {
        if (group.getAttribute(key) !== value) {
          matched = false;
          break;
        }
      }
      if (matched) return group.getAttribute('data-arrow-id');
    }
    return null;
  }, match);
}

/** 命中带路径中点（世界坐标 → 屏幕坐标），用于真实鼠标点击透明命中带。 */
async function arrowHitPointByAttrs(attrs) {
  return page.evaluate((wanted) => {
    const groups = [...document.querySelectorAll('[data-testid="reference-arrow"]')];
    for (const group of groups) {
      let matched = true;
      for (const [key, value] of Object.entries(wanted)) {
        if (group.getAttribute(key) !== value) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const hit = group.querySelector('[data-testid="reference-arrow-hit"]');
      if (!hit) return null;
      const length = hit.getTotalLength();
      const point = hit.getPointAtLength(length / 2);
      const matrix = hit.getScreenCTM();
      if (!matrix) return null;
      return {
        x: matrix.a * point.x + matrix.c * point.y + matrix.e,
        y: matrix.b * point.x + matrix.d * point.y + matrix.f,
      };
    }
    return null;
  }, attrs);
}

async function arrowGroupSelected(arrowId) {
  return page.evaluate((id) => {
    const group = [...document.querySelectorAll('[data-testid="reference-arrow"]')].find(
      (element) => element.getAttribute('data-arrow-id') === id,
    );
    if (!group) return null;
    return group.classList.contains('is-selected');
  }, arrowId);
}

async function toggleContainer(id) {
  const button = containerEl(id).locator('[data-testid="container-collapse-toggle"]');
  await button.waitFor({ state: 'visible', timeout: 5000 });
  await button.click();
}

function normalArrow(from, to) {
  return page.locator(
    `[data-testid="reference-arrow"]:not([data-proxy])` +
      `[data-from-type="${from.type}"][data-from-name="${from.name}"]` +
      `[data-to-type="${to.type}"][data-to-name="${to.name}"]`,
  );
}

function proxyToContainer(containerId, extra = '') {
  return page.locator(
    `[data-testid="reference-arrow"][data-proxy="true"][data-proxy-to-container="${containerId}"]${extra}`,
  );
}

function proxyFromContainer(containerId, extra = '') {
  return page.locator(
    `[data-testid="reference-arrow"][data-proxy="true"][data-proxy-from-container="${containerId}"]${extra}`,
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

async function main() {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  process.env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  env.GRAPHCRAFT_HEADLESS = process.argv.includes('--headless') ? '1' : '0';

  app = await electron.launch({ args: [launchRoot, '--no-sandbox'], cwd: root, env, timeout: 40000 });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await page.waitForTimeout(400);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
  });
  await page.waitForTimeout(300);
  // 收起前记录的展开容器 bbox，用于验证「展开是收起的逆操作」。
  const recordedBoxes = {};

  await section('隔离启动、示例与容器注入', async () => {
    await check('Electron userData 指向隔离临时目录', async () => {
      const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      assert.equal(
        path.resolve(actual).toLowerCase(),
        path.resolve(userDataDir).toLowerCase(),
        `userData 应为隔离目录：${userDataDir}，实际 ${actual}`,
      );
      assert.ok(page.url().startsWith('file://'), `应加载本地构建页面，实际 ${page.url()}`);
    });

    await check('载入示例并注入两个容器后 reload 生效', async () => {
      await loadExampleProject();
      await waitForFile(
        (file) => Boolean(file?.types?.['配方']?.['铁矿开采']) && Boolean(file?.types?.['建筑']?.['采矿机']),
        '示例工程自动保存',
      );
      await page.waitForTimeout(600); // 让 autosave 防抖稳定，避免覆盖手工注入
      await injectContainersAndReload(CONTAINERS);
      assert.equal(await containerEl(C_BUILDINGS).getAttribute('data-collapsed'), null, 'C_B 初始为展开');
      assert.equal(await containerEl(C_RECIPES).getAttribute('data-collapsed'), null, 'C_R 初始为展开');
    });

    await check('初始无代理箭头；基础冶炼→四座建筑均为普通箭头', async () => {
      await waitFor(
        async () => (await page.locator('[data-testid="reference-arrow"][data-proxy="true"]').count()) === 0,
        '展开容器不产生代理箭头',
        3000,
      );
      for (const name of ['采矿机', '熔炼炉', '拉丝机', '高炉']) {
        await waitFor(
          async () => (await normalArrow({ type: '科技', name: '基础冶炼' }, { type: '建筑', name }).count()) === 1,
          `基础冶炼→${name} 普通箭头`,
          5000,
        );
      }
      assert.equal(
        await page.locator('[data-testid="reference-arrow"]:not([data-proxy])').count(),
        await page.locator('[data-testid="reference-arrow"]').count(),
        '所有箭头均为普通箭头',
      );
    });
  });

  await section('收起建筑组：外部→容器内合并', async () => {
    await check('成员卡片隐藏；基础冶炼→采矿机/熔炼炉 合并为 1 条代理箭头', async () => {
      const beforeBox = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(beforeBox, '收起前建筑组可见');
      const zoom = await worldZoom();
      assert.ok(zoom && zoom > 0, `应读到画布缩放，实际 ${zoom}`);
      recordedBoxes.buildings = beforeBox;
      await toggleContainer(C_BUILDINGS);
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === 'true',
        '建筑组收起',
        5000,
      );
      await waitFor(async () => (await card('建筑', '采矿机').count()) === 0, '采矿机卡片隐藏', 5000);
      await waitFor(async () => (await card('建筑', '熔炼炉').count()) === 0, '熔炼炉卡片隐藏', 5000);
      // 收起盒贴原容器右上角：右边缘 / 上边缘不变，宽高 = min(w,240) × min(h,148)（×zoom）。
      await waitFor(
        async () => {
          const box = await containerEl(C_BUILDINGS).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x + box.width - (beforeBox.x + beforeBox.width)) <= 2 &&
            Math.abs(box.y - beforeBox.y) <= 2 &&
            Math.abs(box.width - Math.min(CONTAINERS[0].w, 240) * zoom) <= 2 &&
            Math.abs(box.height - Math.min(CONTAINERS[0].h, 148) * zoom) <= 2
          );
        },
        '建筑组收起盒右边缘/上边缘与原容器一致，宽高为 min×zoom',
        4000,
      );
      const collapsedBox = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(collapsedBox, '收起后建筑组可见');
      assert.ok(
        Math.abs(collapsedBox.x + collapsedBox.width - (beforeBox.x + beforeBox.width)) <= 2,
        `右边缘应与原容器一致：收起 ${collapsedBox.x + collapsedBox.width}，原 ${beforeBox.x + beforeBox.width}`,
      );
      assert.ok(
        Math.abs(collapsedBox.y - beforeBox.y) <= 2,
        `上边缘应与原容器一致：收起 ${collapsedBox.y}，原 ${beforeBox.y}`,
      );
      assert.ok(
        Math.abs(collapsedBox.x - (beforeBox.x + beforeBox.width - Math.min(CONTAINERS[0].w, 240) * zoom)) <= 2,
        '收起盒 left 应为原右边缘 - 收起宽（右上角对齐，而非左上角）',
      );

      const merged = proxyToContainer(
        C_BUILDINGS,
        '[data-from-type="科技"][data-from-name="基础冶炼"]',
      );
      await waitFor(async () => (await merged.count()) === 1, '基础冶炼→建筑组 合并代理箭头', 5000);
      const group = merged.first();
      assert.equal(await group.getAttribute('data-proxy-sources'), '2', '两条同向箭头合并');
      assert.equal(await group.getAttribute('data-from-type'), '科技');
      assert.equal(await group.getAttribute('data-from-name'), '基础冶炼');
      assert.equal(await group.getAttribute('data-to-type'), null, '容器端点不输出 to-type');
      assert.equal(await group.getAttribute('data-to-name'), null, '容器端点不输出 to-name');
      assert.equal(await group.getAttribute('data-proxy-from-container'), null, '起点是元素');
      const projectedId = await group.getAttribute('data-arrow-id');
      assert.ok(typeof projectedId === 'string' && projectedId.startsWith(PROXY_ID_PREFIX), '合成 id 前缀');
      assert.ok(projectedId.endsWith(`container:${C_BUILDINGS}`), '合成 id 含目标容器 key');
      assert.equal(await group.getAttribute('data-edge-id'), projectedId, 'data-edge-id 用合成 id');

      // 未落入容器的 基础冶炼→拉丝机 / 高炉 仍是普通箭头
      for (const name of ['拉丝机', '高炉']) {
        await waitFor(
          async () => (await normalArrow({ type: '科技', name: '基础冶炼' }, { type: '建筑', name }).count()) === 1,
          `基础冶炼→${name} 普通箭头保留`,
          5000,
        );
      }
      assert.equal(
        await normalArrow({ type: '科技', name: '基础冶炼' }, { type: '建筑', name: '采矿机' }).count(),
        0,
        '不再有 基础冶炼→采矿机 普通箭头',
      );
      assert.equal(
        await normalArrow({ type: '科技', name: '基础冶炼' }, { type: '建筑', name: '熔炼炉' }).count(),
        0,
        '不再有 基础冶炼→熔炼炉 普通箭头',
      );
    });

    await check('代理箭头有 hit path 与两端出入点圆点；无标签、初始未选中', async () => {
      const proxies = page.locator('[data-testid="reference-arrow"][data-proxy="true"]');
      const proxyCount = await proxies.count();
      assert.ok(proxyCount > 0, '存在代理箭头');
      assert.equal(
        await page.locator('[data-testid="reference-arrow"][data-proxy="true"] [data-testid="reference-arrow-hit"]').count(),
        proxyCount,
        '每条代理箭头都有且仅有 1 条透明命中带（可点选查看详情）',
      );
      assert.equal(
        await page.locator('[data-testid="reference-arrow"][data-proxy="true"] .loom-arrow-hit').count(),
        proxyCount,
        '代理箭头命中带带 .loom-arrow-hit 类',
      );
      const labelIds = await page
        .locator('[data-testid="edge-label"]')
        .evaluateAll((elements, prefix) =>
          elements
            .map((element) => element.getAttribute('data-arrow-id') || '')
            .filter((id) => id.startsWith(prefix)),
          PROXY_ID_PREFIX,
      );
      assert.deepEqual(labelIds, [], '代理箭头不渲染标签按钮');
      const proxyIds = await proxies.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-arrow-id')).filter(Boolean),
      );
      for (const proxyId of proxyIds) {
        const state = await handleState(proxyId);
        assert.equal(state.length, 2, `每条代理箭头应有两端圆点：${proxyId}`);
        assert.deepEqual(
          state.map((item) => item.end).sort(),
          ['source', 'target'],
          '代理箭头有 source / target 两个圆点',
        );
        assert.ok(
          state.every((item) => item.custom === 'false'),
          '初始没有自定义出入点',
        );
        assert.ok(
          state.every((item) => item.edgeId === proxyId),
          '手柄 data-edge-id / data-arrow-id 使用合成代理 id',
        );
      }
      assert.equal(
        await page.locator('[data-testid="reference-arrow"][data-proxy="true"].is-selected').count(),
        0,
        '初始未选中任何代理箭头',
      );
    });

    await check('点击代理箭头 hit path 打开连线详情：容器标题 / 合并来源 / 只读端点；Esc 与关闭按钮可关', async () => {
      const match = {
        'data-from-type': '科技',
        'data-from-name': '基础冶炼',
        'data-proxy-to-container': C_BUILDINGS,
      };
      await waitFor(async () => Boolean(await proxyArrowId(match)), '基础冶炼→建筑组 代理箭头存在', 5000);
      const proxyId = await proxyArrowId(match);
      const hitPoint = await arrowHitPointByAttrs(match);
      assert.ok(hitPoint, '代理箭头命中带中点可见');
      const beforeTypes = JSON.stringify((await storedFile()).types);
      await page.mouse.click(hitPoint.x, hitPoint.y);
      const inspector = page.locator('[data-testid="edge-inspector"]');
      await inspector.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await inspector.getAttribute('data-edge-id'), proxyId, 'data-edge-id 为代理合成 id');
      await waitFor(async () => (await arrowGroupSelected(proxyId)) === true, '代理箭头选中态生效', 3000);
      assert.equal(await page.locator('.loom-el-card.is-selected').count(), 0, '选中代理箭头时清空元素选择');
      const text = await inspector.innerText();
      for (const needle of [
        '连线详情',
        '建筑组',
        '收起后的容器',
        '起点',
        '终点',
        '包含的引用',
        '合并的 2 条引用',
        '采矿机',
        '熔炼炉',
        '解锁建筑',
        '基础冶炼',
        '科技',
        '建筑',
      ]) {
        assert.ok(text.includes(needle), `详情应包含「${needle}」，实际：\n${text}`);
      }
      assert.equal(await inspector.locator('button.flow-node').count(), 0, '代理端点只读，不渲染可点选按钮');
      assert.equal(await inspector.locator('.flow-node').count(), 2, '展示起点 / 终点两个只读端点');
      assert.ok(!text.includes('删除连线只会移除'), '代理详情不显示普通箭头的删除说明');

      // Delete 不会经代理箭头删除合并引用（仅普通箭头可 Delete）。
      await page.keyboard.press('Delete');
      await page.waitForTimeout(400);
      assert.ok(await inspector.isVisible(), 'Delete 后代理详情仍打开');
      assert.equal(JSON.stringify((await storedFile()).types), beforeTypes, 'Delete 不删除代理合并引用');

      await page.keyboard.press('Escape');
      await inspector.waitFor({ state: 'detached', timeout: 5000 });
      await waitFor(async () => (await arrowGroupSelected(proxyId)) === false, 'Esc 后取消代理箭头选中', 3000);

      const hitPointAgain = await arrowHitPointByAttrs(match);
      assert.ok(hitPointAgain, '命中带中点仍可见');
      await page.mouse.click(hitPointAgain.x, hitPointAgain.y);
      await inspector.waitFor({ state: 'visible', timeout: 5000 });
      await inspector.locator('.panel-close').click();
      await inspector.waitFor({ state: 'detached', timeout: 5000 });
      await waitFor(async () => (await arrowGroupSelected(proxyId)) === false, '关闭按钮后取消代理箭头选中', 3000);
    });

    await check('展开建筑组：两条普通箭头恢复、代理箭头消失', async () => {
      const match = {
        'data-from-type': '科技',
        'data-from-name': '基础冶炼',
        'data-proxy-to-container': C_BUILDINGS,
      };
      const proxyId = await proxyArrowId(match);
      assert.ok(proxyId, '展开前应先有代理箭头');
      const hitPoint = await arrowHitPointByAttrs(match);
      assert.ok(hitPoint, '展开前代理箭头命中带中点可见');
      const inspector = page.locator('[data-testid="edge-inspector"]');
      await page.mouse.click(hitPoint.x, hitPoint.y);
      await inspector.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await inspector.getAttribute('data-edge-id'), proxyId, '展开前选中代理箭头');
      await toggleContainer(C_BUILDINGS);
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === null,
        '建筑组展开',
        5000,
      );
      await waitFor(async () => (await card('建筑', '采矿机').count()) === 1, '采矿机卡片恢复', 5000);
      await waitFor(async () => (await card('建筑', '熔炼炉').count()) === 1, '熔炼炉卡片恢复', 5000);
      await waitFor(
        async () => (await page.locator('[data-testid="reference-arrow"][data-proxy="true"]').count()) === 0,
        '无代理箭头',
        5000,
      );
      for (const name of ['采矿机', '熔炼炉', '拉丝机', '高炉']) {
        await waitFor(
          async () => (await normalArrow({ type: '科技', name: '基础冶炼' }, { type: '建筑', name }).count()) === 1,
          `基础冶炼→${name} 普通箭头恢复`,
          5000,
        );
      }
      assert.equal(await page.locator('[data-testid="reference-arrow"][data-proxy="true"]').count(), 0);
      await inspector.waitFor({ state: 'detached', timeout: 5000 });
      await waitFor(async () => (await arrowGroupSelected(proxyId)) === null, '展开后代理箭头已消失', 3000);

      // 普通箭头仍可点击查看原有详情（真实 id + 普通模式内容）。
      const normalAttrs = {
        'data-from-type': '科技',
        'data-from-name': '基础冶炼',
        'data-to-type': '建筑',
        'data-to-name': '拉丝机',
      };
      const normalHit = await arrowHitPointByAttrs(normalAttrs);
      assert.ok(normalHit, '普通箭头命中带中点可见');
      const normalId = await page
        .locator(
          '[data-testid="reference-arrow"]:not([data-proxy])[data-from-type="科技"][data-from-name="基础冶炼"][data-to-type="建筑"][data-to-name="拉丝机"]',
        )
        .getAttribute('data-arrow-id');
      await page.mouse.click(normalHit.x, normalHit.y);
      await inspector.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await inspector.getAttribute('data-edge-id'), normalId, '普通箭头详情仍使用原真实 id');
      const normalText = await inspector.innerText();
      assert.ok(normalText.includes('删除连线只会移除'), '普通连线详情保留删除说明');
      assert.ok(normalText.includes('拉丝机'), '普通连线详情展示被引用元素');
      await page.keyboard.press('Escape');
      await inspector.waitFor({ state: 'detached', timeout: 5000 });
      const beforeBox = recordedBoxes.buildings;
      assert.ok(beforeBox, '应已记录收起前的展开 bbox');
      await waitFor(
        async () => {
          const box = await containerEl(C_BUILDINGS).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x - beforeBox.x) <= 2 &&
            Math.abs(box.y - beforeBox.y) <= 2 &&
            Math.abs(box.width - beforeBox.width) <= 2 &&
            Math.abs(box.height - beforeBox.height) <= 2
          );
        },
        '展开后建筑组 bbox 回到收起前（left/top/width/height 一致，互逆）',
        4000,
      );
      const expandedBox = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(expandedBox, '展开后建筑组可见');
      assert.ok(
        Math.abs(expandedBox.x - beforeBox.x) <= 2 &&
          Math.abs(expandedBox.y - beforeBox.y) <= 2 &&
          Math.abs(expandedBox.width - beforeBox.width) <= 2 &&
          Math.abs(expandedBox.height - beforeBox.height) <= 2,
        '展开后 bbox 与收起前完全一致（左/上/宽/高）',
      );
      assert.ok(
        Math.abs(expandedBox.x + expandedBox.width - (beforeBox.x + beforeBox.width)) <= 2 &&
          Math.abs(expandedBox.y + expandedBox.height - (beforeBox.y + beforeBox.height)) <= 2,
        '展开后右/下边缘与收起前展开盒一致',
      );
    });
  });

  await section('收起采集配方：容器→外部元素', async () => {
    await check('配方 铁矿开采→采矿机/铁矿石 变成容器→元素 的 2 条代理箭头', async () => {
      const beforeBox = await containerEl(C_RECIPES).boundingBox();
      assert.ok(beforeBox, '收起前采集配方容器可见');
      const zoom = await worldZoom();
      assert.ok(zoom && zoom > 0, `应读到画布缩放，实际 ${zoom}`);
      recordedBoxes.recipes = beforeBox;
      await toggleContainer(C_RECIPES);
      await waitFor(
        async () => (await containerEl(C_RECIPES).getAttribute('data-collapsed')) === 'true',
        '采集配方收起',
        5000,
      );
      await waitFor(async () => (await card('配方', '铁矿开采').count()) === 0, '铁矿开采卡片隐藏', 5000);
      await waitFor(
        async () => {
          const box = await containerEl(C_RECIPES).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x + box.width - (beforeBox.x + beforeBox.width)) <= 2 &&
            Math.abs(box.y - beforeBox.y) <= 2 &&
            Math.abs(box.width - Math.min(CONTAINERS[1].w, 240) * zoom) <= 2 &&
            Math.abs(box.height - Math.min(CONTAINERS[1].h, 148) * zoom) <= 2
          );
        },
        '采集配方收起盒右边缘/上边缘与原容器一致，宽高为 min×zoom',
        4000,
      );
      const collapsedBox = await containerEl(C_RECIPES).boundingBox();
      assert.ok(collapsedBox, '收起后采集配方容器可见');
      assert.ok(
        Math.abs(collapsedBox.x + collapsedBox.width - (beforeBox.x + beforeBox.width)) <= 2,
        `右边缘应与原容器一致：收起 ${collapsedBox.x + collapsedBox.width}，原 ${beforeBox.x + beforeBox.width}`,
      );
      assert.ok(
        Math.abs(collapsedBox.y - beforeBox.y) <= 2,
        `上边缘应与原容器一致：收起 ${collapsedBox.y}，原 ${beforeBox.y}`,
      );
      assert.ok(
        Math.abs(collapsedBox.x - (beforeBox.x + beforeBox.width - Math.min(CONTAINERS[1].w, 240) * zoom)) <= 2,
        '收起盒 left 应为原右边缘 - 收起宽（右上角对齐）',
      );

      const fromGroup = proxyFromContainer(C_RECIPES);
      await waitFor(async () => (await fromGroup.count()) === 2, '容器→外部代理箭头 2 条', 5000);
      const targets = await fromGroup.evaluateAll((elements) =>
        elements.map((element) => ({
          fromType: element.getAttribute('data-from-type'),
          fromName: element.getAttribute('data-from-name'),
          toType: element.getAttribute('data-to-type'),
          toName: element.getAttribute('data-to-name'),
          toContainer: element.getAttribute('data-proxy-to-container'),
          sources: element.getAttribute('data-proxy-sources'),
          hasHit: Boolean(element.querySelector('[data-testid="reference-arrow-hit"]')),
        })),
      );
      assert.deepEqual(
        targets.map((item) => `${item.toType}:${item.toName}`).sort(),
        ['建筑:采矿机', '物品:铁矿石'].sort(),
        '容器内配方指向外部的两条箭头',
      );
      for (const item of targets) {
        assert.equal(item.fromType, null, '容器端点不输出 from-type');
        assert.equal(item.fromName, null, '容器端点不输出 from-name');
        assert.equal(item.toContainer, null, '终点是元素而非容器');
        assert.equal(item.sources, '1', '每个外部目标各 1 条来源');
        assert.equal(item.hasHit, true, '代理箭头带命中带（可点选查看详情）');
      }

      assert.equal(
        await normalArrow({ type: '配方', name: '铁矿开采' }, { type: '物品', name: '铁矿石' }).count(),
        0,
        '不再有 铁矿开采→铁矿石 普通箭头',
      );
      assert.equal(
        await normalArrow({ type: '配方', name: '铁矿开采' }, { type: '建筑', name: '采矿机' }).count(),
        0,
        '不再有 铁矿开采→采矿机 普通箭头',
      );
      // 无关的普通箭头不受影响
      await waitFor(
        async () => (await normalArrow({ type: '配方', name: '铁板熔炼' }, { type: '物品', name: '铁板' }).count()) === 1,
        '铁板熔炼→铁板 普通箭头保留',
        5000,
      );
    });

    await check('展开采集配方：普通箭头恢复、代理箭头消失', async () => {
      await toggleContainer(C_RECIPES);
      await waitFor(
        async () => (await containerEl(C_RECIPES).getAttribute('data-collapsed')) === null,
        '采集配方展开',
        5000,
      );
      await waitFor(async () => (await card('配方', '铁矿开采').count()) === 1, '铁矿开采卡片恢复', 5000);
      await waitFor(
        async () => (await page.locator('[data-testid="reference-arrow"][data-proxy="true"]').count()) === 0,
        '无代理箭头',
        5000,
      );
      for (const [type, name] of [['建筑', '采矿机'], ['物品', '铁矿石']]) {
        await waitFor(
          async () => (await normalArrow({ type: '配方', name: '铁矿开采' }, { type, name }).count()) === 1,
          `铁矿开采→${name} 普通箭头恢复`,
          5000,
        );
      }
      const beforeBox = recordedBoxes.recipes;
      assert.ok(beforeBox, '应已记录收起前的采集配方展开 bbox');
      await waitFor(
        async () => {
          const box = await containerEl(C_RECIPES).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x - beforeBox.x) <= 2 &&
            Math.abs(box.y - beforeBox.y) <= 2 &&
            Math.abs(box.width - beforeBox.width) <= 2 &&
            Math.abs(box.height - beforeBox.height) <= 2
          );
        },
        '展开后采集配方容器 bbox 回到收起前（left/top/width/height 一致，互逆）',
        4000,
      );
      const expandedBox = await containerEl(C_RECIPES).boundingBox();
      assert.ok(expandedBox, '展开后采集配方容器可见');
      assert.ok(
        Math.abs(expandedBox.x - beforeBox.x) <= 2 &&
          Math.abs(expandedBox.y - beforeBox.y) <= 2 &&
          Math.abs(expandedBox.width - beforeBox.width) <= 2 &&
          Math.abs(expandedBox.height - beforeBox.height) <= 2,
        '展开后 bbox 与收起前完全一致（左/上/宽/高）',
      );
      assert.ok(
        Math.abs(expandedBox.x + expandedBox.width - (beforeBox.x + beforeBox.width)) <= 2 &&
          Math.abs(expandedBox.y + expandedBox.height - (beforeBox.y + beforeBox.height)) <= 2,
        '展开后右/下边缘与收起前展开盒一致',
      );
    });
  });

  await section('收起→拖动收起盒→展开：以当前收起盒右上角为锚点还原', async () => {
    await check('收起后拖动收起盒再展开：右上角不变、宽高恢复数据值、x/y 仅随拖动变化', async () => {
      // 前置：C_B 已回到展开态，数据仍为注入时的 0 / 580 / 480 / 140。
      const baseFile = await waitForFile((file) => {
        const c = containerFromFile(file, C_BUILDINGS);
        return Boolean(c) && c.collapsed !== true && c.x === 0 && c.y === 580 && c.w === 480 && c.h === 140;
      }, '建筑组回到展开态且数据未被收起/展开改写');
      const baseContainer = containerFromFile(baseFile, C_BUILDINGS);
      const zoom = await worldZoom();
      assert.ok(zoom && zoom > 0, `应读到画布缩放，实际 ${zoom}`);
      const beforeCollapseBox = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(beforeCollapseBox, '拖动前建筑组展开盒可见');

      await toggleContainer(C_BUILDINGS);
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === 'true',
        '建筑组再次收起',
        5000,
      );
      await waitFor(async () => (await card('建筑', '采矿机').count()) === 0, '采矿机卡片隐藏', 5000);
      await waitFor(async () => (await card('建筑', '熔炼炉').count()) === 0, '熔炼炉卡片隐藏', 5000);
      await waitFor(
        async () => {
          const box = await containerEl(C_BUILDINGS).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x + box.width - (beforeCollapseBox.x + beforeCollapseBox.width)) <= 2 &&
            Math.abs(box.y - beforeCollapseBox.y) <= 2
          );
        },
        '再次收起：右边缘 / 上边缘仍为原锚点',
        4000,
      );
      const collapsedBefore = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(collapsedBefore, '收起盒可见');

      // 收起时存档只切 collapsed，不改写 x/y/w/h。
      await waitForFile((file) => {
        const c = containerFromFile(file, C_BUILDINGS);
        return (
          Boolean(c) &&
          c.collapsed === true &&
          c.x === baseContainer.x &&
          c.y === baseContainer.y &&
          c.w === baseContainer.w &&
          c.h === baseContainer.h
        );
      }, '收起存档只切 collapsed，不改写 x/y/w/h');

      // 在收起盒头部左侧空白（避开右上角折叠按钮）按下鼠标拖动 (dx,dy) 屏幕 px。
      const dxScreen = 60;
      const dyScreen = 30;
      const startX = collapsedBefore.x + Math.min(24, collapsedBefore.width / 4);
      const startY = collapsedBefore.y + Math.min(14, collapsedBefore.height / 4);
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + dxScreen, startY + dyScreen, { steps: 10 });
      await page.mouse.up();

      await waitFor(
        async () => {
          const box = await containerEl(C_BUILDINGS).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x + box.width - (collapsedBefore.x + collapsedBefore.width + dxScreen)) <= 3 &&
            Math.abs(box.y - (collapsedBefore.y + dyScreen)) <= 3
          );
        },
        '拖动中收起盒随指针位移 (dx,dy)',
        4000,
      );
      const collapsedAfterDrag = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(collapsedAfterDrag, '拖动后收起盒可见');
      assert.equal(
        await containerEl(C_BUILDINGS).getAttribute('data-collapsed'),
        'true',
        '拖动中保持收起态',
      );

      // 存档：x/y 随指针 delta 改变（世界坐标），w/h 不变。
      const draggedFile = await waitForFile((file) => {
        const c = containerFromFile(file, C_BUILDINGS);
        if (!c) return false;
        return (
          c.collapsed === true &&
          Math.abs(c.x - (baseContainer.x + dxScreen / zoom)) <= 1.5 &&
          Math.abs(c.y - (baseContainer.y + dyScreen / zoom)) <= 1.5 &&
          c.w === baseContainer.w &&
          c.h === baseContainer.h
        );
      }, '拖动后存档：x/y 随指针位移（世界坐标），w/h 不变');
      const dragged = containerFromFile(draggedFile, C_BUILDINGS);
      assert.ok(dragged, '拖动后应有容器数据');
      assert.equal(dragged.w, 480, '宽度数据不变');
      assert.equal(dragged.h, 140, '高度数据不变');
      assert.ok(
        Math.abs(dragged.x - (baseContainer.x + dxScreen / zoom)) <= 1.5,
        `x 位移约 dx/zoom：实际 ${dragged.x}，期望约 ${baseContainer.x + dxScreen / zoom}`,
      );
      assert.ok(
        Math.abs(dragged.y - (baseContainer.y + dyScreen / zoom)) <= 1.5,
        `y 位移约 dy/zoom：实际 ${dragged.y}，期望约 ${baseContainer.y + dyScreen / zoom}`,
      );

      // 以拖动后的收起盒右上角为锚点展开还原。
      await toggleContainer(C_BUILDINGS);
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === null,
        '拖动后建筑组展开',
        5000,
      );
      await waitFor(async () => (await card('建筑', '采矿机').count()) === 1, '采矿机卡片恢复', 5000);
      await waitFor(async () => (await card('建筑', '熔炼炉').count()) === 1, '熔炼炉卡片恢复', 5000);
      await waitFor(
        async () => {
          const box = await containerEl(C_BUILDINGS).boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x + box.width - (collapsedAfterDrag.x + collapsedAfterDrag.width)) <= 2 &&
            Math.abs(box.y - collapsedAfterDrag.y) <= 2 &&
            Math.abs(box.width - baseContainer.w * zoom) <= 2 &&
            Math.abs(box.height - baseContainer.h * zoom) <= 2
          );
        },
        '展开后：右边缘 / 上边缘 = 拖动后收起盒右上角，宽高回到数据 480×140×zoom',
        4000,
      );
      const expandedAfterDrag = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(expandedAfterDrag, '拖动后展开容器可见');
      assert.ok(
        Math.abs(
          expandedAfterDrag.x + expandedAfterDrag.width -
            (collapsedAfterDrag.x + collapsedAfterDrag.width),
        ) <= 2,
        '展开后右边缘保持拖动后收起盒右边缘（锚点不变）',
      );
      assert.ok(
        Math.abs(expandedAfterDrag.y - collapsedAfterDrag.y) <= 2,
        '展开后上边缘保持拖动后收起盒上边缘（锚点不变）',
      );
      assert.ok(
        Math.abs(expandedAfterDrag.width - 480 * zoom) <= 2,
        `展开宽度应回到 480×zoom，实际 ${expandedAfterDrag.width}`,
      );
      assert.ok(
        Math.abs(expandedAfterDrag.height - 140 * zoom) <= 2,
        `展开高度应回到 140×zoom，实际 ${expandedAfterDrag.height}`,
      );
      assert.ok(
        Math.abs(
          expandedAfterDrag.x - (collapsedAfterDrag.x + collapsedAfterDrag.width - 480 * zoom),
        ) <= 2,
        '展开 left = 收起盒右 - 数据宽（向右上锚点向左还原）',
      );

      // 展开后存档：x/y 保持拖动后的值（未被展开改写），w/h 为原数据，collapsed 移除。
      await waitForFile((file) => {
        const c = containerFromFile(file, C_BUILDINGS);
        return (
          Boolean(c) &&
          c.collapsed !== true &&
          !Object.prototype.hasOwnProperty.call(c, 'collapsed') &&
          c.x === dragged.x &&
          c.y === dragged.y &&
          c.w === 480 &&
          c.h === 140
        );
      }, '展开后存档：x/y 保持拖动后的值，w/h 不变，collapsed 移除');
    });
  });

  await section('代理箭头两端圆点：拖拽 / 点击复位 / 撤销重做 / 持久化', async () => {
    await check('收起后两端圆点出现；拖拽 target/source 写入代理锚点并影响路径', async () => {
      await toggleContainer(C_BUILDINGS);
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === 'true',
        '建筑组再次收起（圆点用例）',
        5000,
      );
      await waitFor(async () => (await card('建筑', '采矿机').count()) === 0, '采矿机隐藏', 5000);
      await waitFor(async () => (await card('建筑', '熔炼炉').count()) === 0, '熔炼炉隐藏', 5000);
      const match = {
        'data-from-type': '科技',
        'data-from-name': '基础冶炼',
        'data-proxy-to-container': C_BUILDINGS,
      };
      await waitFor(async () => Boolean(await proxyArrowId(match)), '基础冶炼→建筑组 代理箭头出现', 5000);
      const proxyId = await proxyArrowId(match);
      recordedBoxes.handleProxyId = proxyId;

      const initial = await handleState(proxyId);
      assert.equal(initial.length, 2, '每条代理箭头应有 source/target 两个圆点');
      assert.ok(initial.every((item) => item.custom === 'false'), '初始无自定义锚点');
      assert.ok(
        initial.every((item) => item.edgeId === proxyId),
        '圆点的 data-edge-id 使用合成代理 id',
      );
      const otherProxyIds = await page
        .locator('[data-testid="reference-arrow"][data-proxy="true"]')
        .evaluateAll(
          (elements, self) =>
            elements
              .map((element) => element.getAttribute('data-arrow-id'))
              .filter((id) => Boolean(id) && id !== self),
          proxyId,
        );
      assert.ok(otherProxyIds.length > 0, '应同时存在其他代理箭头用于验证互不影响');

      // 拖 target（容器端）圆点到收起盒左边中部。
      const targetBefore = await handlePoint(proxyId, 'target');
      assert.ok(targetBefore, 'target 圆点可见');
      const collapsedBox = await containerEl(C_BUILDINGS).boundingBox();
      assert.ok(collapsedBox, '收起盒可见');
      const pathBefore = await arrowPathD(proxyId);
      assert.ok(pathBefore, '代理箭头路径存在');
      await dragPoint(targetBefore, {
        x: collapsedBox.x + 1,
        y: collapsedBox.y + collapsedBox.height / 2,
      });
      await waitFor(
        async () => {
          const state = await handleState(proxyId);
          return (
            state.find((item) => item.end === 'target')?.custom === 'true' &&
            state.find((item) => item.end === 'source')?.custom === 'false'
          );
        },
        'target 圆点变为已固定（source 仍未固定）',
        4000,
      );
      const targetFile = await waitForFile((file) => {
        const c = containerFromFile(file, C_BUILDINGS);
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(c) && c.collapsed === true && Boolean(pair?.target) && !pair?.source;
      }, '存档写入代理箭头 target 锚点');
      const targetAnchor = sheetAnchorsFromFile(targetFile)[proxyId].target;
      assert.equal(targetAnchor.side, 'left', '拖到收起盒左边 → left 锚点');
      assert.equal(targetAnchor.x, 0, 'left 锚点 x = 0（相对收起盒）');
      assert.ok(
        targetAnchor.y > 0 && targetAnchor.y <= 148,
        `target 锚点 y 应落在收起盒高度内：${targetAnchor.y}`,
      );
      const targetAfter = await handlePoint(proxyId, 'target');
      assert.ok(targetAfter, '移动后 target 圆点仍可见');
      assert.ok(
        Math.hypot(targetAfter.x - targetBefore.x, targetAfter.y - targetBefore.y) > 4,
        'target 圆点位置随自定义锚点移动',
      );
      const pathAfterTarget = await arrowPathD(proxyId);
      assert.notEqual(pathAfterTarget, pathBefore, '代理箭头路径随自定义 target 锚点更新');
      for (const otherId of otherProxyIds) {
        const otherState = await handleState(otherId);
        assert.ok(
          otherState.every((item) => item.custom === 'false'),
          `其他代理箭头不被写入锚点：${otherId}`,
        );
        assert.equal(sheetAnchorsFromFile(targetFile)[otherId], undefined, '其他代理箭头无锚点存档');
      }

      // 拖 source（外部卡片端）圆点到 科技 基础冶炼 卡片上边中部。
      const sourceBefore = await handlePoint(proxyId, 'source');
      assert.ok(sourceBefore, 'source 圆点可见');
      const sourceCard = await card('科技', '基础冶炼').boundingBox();
      assert.ok(sourceCard, '源卡片可见');
      await dragPoint(sourceBefore, {
        x: sourceCard.x + sourceCard.width / 2,
        y: sourceCard.y + 1,
      });
      await waitFor(
        async () => {
          const state = await handleState(proxyId);
          return (
            state.find((item) => item.end === 'source')?.custom === 'true' &&
            state.find((item) => item.end === 'target')?.custom === 'true'
          );
        },
        'source 圆点变为已固定（两端均已固定）',
        4000,
      );
      const sourceFile = await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.source) && Boolean(pair?.target);
      }, '存档同时保存 source 与 target 代理锚点');
      const sourceAnchor = sheetAnchorsFromFile(sourceFile)[proxyId].source;
      assert.equal(sourceAnchor.side, 'top', '拖到源卡片上边 → top 锚点');
      assert.equal(sourceAnchor.y, 0, 'top 锚点 y = 0（相对源卡片）');
      assert.ok(
        sourceAnchor.x > 0 && sourceAnchor.x <= 216,
        `source 锚点 x 应落在卡片宽度内：${sourceAnchor.x}`,
      );
      assert.ok(
        Math.abs(sourceAnchor.x - 108) <= 3,
        `拖到上边中部 → x 约 108：实际 ${sourceAnchor.x}`,
      );
      const sourceAfter = await handlePoint(proxyId, 'source');
      assert.ok(sourceAfter, '移动后 source 圆点仍可见');
      assert.ok(
        Math.hypot(sourceAfter.x - sourceBefore.x, sourceAfter.y - sourceBefore.y) > 4,
        'source 圆点位置随自定义锚点移动',
      );
    });

    await check('Ctrl+Z / Ctrl+Shift+Z 撤销重做锚点拖拽；无拖动点击已固定圆点复位该端', async () => {
      const proxyId = recordedBoxes.handleProxyId;
      assert.ok(proxyId, '应已有代理箭头 id');
      await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.source) && Boolean(pair?.target);
      }, '撤销前 source / target 锚点均存在');
      await page.keyboard.press('Control+z');
      await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.target) && !pair?.source;
      }, 'Ctrl+Z 撤销 source 锚点拖拽（保留 target）');
      await waitFor(
        async () => {
          const state = await handleState(proxyId);
          return (
            state.find((item) => item.end === 'source')?.custom === 'false' &&
            state.find((item) => item.end === 'target')?.custom === 'true'
          );
        },
        '撤销后 source 圆点回到未固定',
        4000,
      );
      await page.keyboard.press('Control+Shift+z');
      await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.source) && Boolean(pair?.target);
      }, 'Ctrl+Shift+Z 重做恢复 source 锚点');
      await waitFor(
        async () => {
          const state = await handleState(proxyId);
          return (
            state.find((item) => item.end === 'source')?.custom === 'true' &&
            state.find((item) => item.end === 'target')?.custom === 'true'
          );
        },
        '重做后 source 圆点恢复已固定',
        4000,
      );

      // 无拖动点击已固定的 target 圆点：清除该端，source 保留。
      const targetPoint = await handlePoint(proxyId, 'target');
      assert.ok(targetPoint, 'target 圆点可见');
      await page.mouse.move(targetPoint.x, targetPoint.y);
      await page.mouse.down();
      await page.mouse.up();
      await waitFor(
        async () => {
          const state = await handleState(proxyId);
          return (
            state.find((item) => item.end === 'target')?.custom === 'false' &&
            state.find((item) => item.end === 'source')?.custom === 'true'
          );
        },
        '无拖动点击已固定 target 圆点 → 该端复位，source 保留',
        4000,
      );
      await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.source) && !pair?.target;
      }, '存档清除 target 锚点、保留 source 锚点');
    });

    await check('持久化：reload 后代理锚点与圆点位置保留；展开后代理消失且锚点不丢', async () => {
      const proxyId = recordedBoxes.handleProxyId;
      assert.ok(proxyId, '应已有代理箭头 id');
      const beforeReload = await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.source) && !pair?.target;
      }, 'reload 前存档含 source 锚点且无 target');
      const persistedSource = sheetAnchorsFromFile(beforeReload)[proxyId].source;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.topbar', { timeout: 30000 });
      await waitFor(
        async () => (await page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例',
        'reload 后恢复示例工程',
        10000,
      );
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === 'true',
        'reload 后建筑组仍为收起态',
        8000,
      );
      const match = {
        'data-from-type': '科技',
        'data-from-name': '基础冶炼',
        'data-proxy-to-container': C_BUILDINGS,
      };
      await waitFor(async () => Boolean(await proxyArrowId(match)), 'reload 后代理箭头恢复', 8000);
      assert.equal(await proxyArrowId(match), proxyId, 'reload 后代理箭头 id 稳定');
      await waitFor(
        async () => {
          const state = await handleState(proxyId);
          return (
            state.find((item) => item.end === 'source')?.custom === 'true' &&
            state.find((item) => item.end === 'target')?.custom === 'false'
          );
        },
        'reload 后 source 圆点仍为已固定，target 为默认',
        5000,
      );
      const afterReload = await waitForFile((file) => {
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(pair?.source) && !pair?.target;
      }, 'reload 后代理锚点仍在存档');
      assert.deepEqual(
        sheetAnchorsFromFile(afterReload)[proxyId].source,
        persistedSource,
        'reload 后锚点数据原样保留',
      );
      const sourcePoint = await handlePoint(proxyId, 'source');
      const sourceCardBox = await card('科技', '基础冶炼').boundingBox();
      assert.ok(sourcePoint && sourceCardBox, 'reload 后源卡片与 source 圆点可见');
      const zoomScale = sourceCardBox.width / 216;
      const expectedPoint = {
        x: sourceCardBox.x + persistedSource.x * zoomScale,
        y: sourceCardBox.y + persistedSource.y * zoomScale,
      };
      assert.ok(
        Math.hypot(sourcePoint.x - expectedPoint.x, sourcePoint.y - expectedPoint.y) <= 3,
        `reload 后 source 圆点位置按自定义锚点：实际 ${JSON.stringify(sourcePoint)}，期望约 ${JSON.stringify(expectedPoint)}`,
      );

      // 展开容器：代理箭头消失、普通箭头恢复；自定义代理锚点仍保留在存档（展开期间不丢）。
      await toggleContainer(C_BUILDINGS);
      await waitFor(
        async () => (await containerEl(C_BUILDINGS).getAttribute('data-collapsed')) === null,
        'reload 后展开建筑组',
        5000,
      );
      await waitFor(async () => (await card('建筑', '采矿机').count()) === 1, '采矿机卡片恢复（reload 后）', 5000);
      await waitFor(async () => (await card('建筑', '熔炼炉').count()) === 1, '熔炼炉卡片恢复（reload 后）', 5000);
      await waitFor(
        async () => (await page.locator('[data-testid="reference-arrow"][data-proxy="true"]').count()) === 0,
        '展开后无代理箭头（reload 后）',
        5000,
      );
      for (const name of ['采矿机', '熔炼炉']) {
        await waitFor(
          async () => (await normalArrow({ type: '科技', name: '基础冶炼' }, { type: '建筑', name }).count()) === 1,
          `基础冶炼→${name} 普通箭头恢复（reload 后）`,
          5000,
        );
      }
      assert.equal((await handleState(proxyId)).length, 0, '展开后代理箭头圆点消失');
      await waitForFile((file) => {
        const c = containerFromFile(file, C_BUILDINGS);
        const pair = sheetAnchorsFromFile(file)[proxyId];
        return Boolean(c) && c.collapsed !== true && Boolean(pair?.source) && !pair?.target;
      }, '展开后存档保留代理 source 锚点、不写 collapsed');
    });
  });

  await check('整个测试过程渲染层没有 pageerror', async () => {
    assert.deepEqual(pageErrors, [], `渲染层 pageerror：${pageErrors.join(' | ')}`);
  });
}

try {
  await main();
} catch (error) {
  console.error(`\n[致命错误] ${error instanceof Error ? error.stack || error.message : String(error)}`);
  results.push({ name: '[致命错误]', ok: false, detail: error?.stack || String(error) });
  if (page) {
    await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
  }
} finally {
  if (app) await app.close().catch(() => undefined);
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
if (failed.length) {
  console.error(`\n容器箭头 UI 回归失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`\n容器箭头 UI 回归通过：${results.length}/${results.length}`);
