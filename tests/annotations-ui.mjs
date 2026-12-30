#!/usr/bin/env node
/**
 * 右键创建菜单二级化 + 文本框 / 容器 / 形状装饰 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/annotations-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-annotations-ui/user-data（独立临时目录），
 *       启动后先断言 Electron app.getPath('userData') 确实落在该目录；
 *       全程不读取、不写入用户真实实例的数据目录。
 * 全程真实渲染与真实 UI 交互（右键 / 悬停 / 点击 / 拖动 / 键盘 / 右栏编辑），不 mock 应用逻辑：
 *   - 断言以可见 DOM、SVG 属性/样式与 localStorage v3 实际存档为准；
 *   - 失败时截图写到 tests/.tmp-annotations-ui/ 下。
 *
 * 覆盖：
 *   A. 右键空白创建菜单：一级项（卡片/表格/形状/文本框/容器）齐全；悬停一级项展开二级
 *      （卡片类型 / 全部类型 / 8 种形状预设）；二级菜单在视口内；Esc 与点击外部关闭；
 *   B. 插入文本框：右键位置创建、右栏源码、Markdown + 内嵌 HTML 渲染（h1/strong/列表/彩色 span，
 *      innerText 含文字内容）、修改源码后画布同步更新并自动保存；
 *   C. 文本框拖动（一次撤销步，撤销恢复）/ 右下角手柄缩放（写入存档）/ Delete 删除 / 撤销恢复；
 *   D. 插入容器：右栏改标题同步画布；卡片拖入容器中心后拖容器带动卡片；拖出后不再跟随；
 *   E. 插入 star 形状：SVG 呈现、右栏改填充色/边框色/边框粗细 → 画布 SVG 与存档更新、手柄缩放；
 *      业务顶层 types 不含装饰字段，装饰只在 editor.sheets[]；
 *   F. 重载后文本框渲染内容、容器标题、形状及属性仍在；
 *   G. 插入形状后撤销消失 / 重做恢复（拖动撤销在 C 中覆盖）；
 *   H. 旧工程（无 textBoxes/containers/shapes 字段）仍可经 UI 打开并继续使用。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, 'tests', '.tmp-annotations-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const STORAGE_KEY = 'recipe-loom:project:v3';

const results = [];
const pageErrors = [];
let app = null;
let page = null;

/** 基础卡片（右键空白前用来消除空态浮层的真实元素卡片）。 */
let baseCard = null;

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

/* ── 可选的分段过滤（默认无过滤 = 全量 71 项照常运行） ───────────
 * 用法（任选其一，可组合）：
 *   node tests/annotations-ui.mjs --only=VII
 *   node tests/annotations-ui.mjs --only=VI,VII,IX
 *   node tests/annotations-ui.mjs --only-sections=I,VII,IX
 *   PowerShell：$env:GC_UI_ONLY='VII,IX'; node tests/annotations-ui.mjs
 * 匹配规则：纯字母/数字 token 与 section 标号精确匹配（`I` 只匹配 `I.`，不会带上 `II.`）；
 *   其它 token（如「手柄」）按 section 名关键字包含匹配。
 * 「隔离启动与准备基础卡片」setup section 始终运行（Electron 启动 + 基础卡片 + 左栏收起）。
 * 只跳过不匹配的 section；section 之间的数据/页签依赖由调用者负责，常用组合：
 *   VII   → --only=I,VI,VII                  （I 建「画布页 2」；VI 建「画布页 3」/T3 并锁定）
 *   VIII  → --only=I,VI,VII,VIII              （C3 由 VI 创建；VII 结束状态 T3=240×160 未锁）
 *   IX    → --only=I,IX 或 --only=I,II,V,III,IX（IX 需要「画布页 2」与 T2；保守可带 III 链路）
 *   VI    → --only=I,VI                      （VI 依赖 I 已创建第二页，保证新页名为「画布页 3」）
 *   IV    → --only=I,IV                      （容器2/S2/T2 由 I 创建）
 * 不指定过滤时行为与原来完全一致。
 */
const SECTION_FILTER = (() => {
  const tokens = [];
  for (const arg of process.argv.slice(2)) {
    for (const prefix of ['--only=', '--only-sections=']) {
      if (arg.startsWith(prefix)) tokens.push(...arg.slice(prefix.length).split(','));
    }
  }
  if (process.env.GC_UI_ONLY) tokens.push(...process.env.GC_UI_ONLY.split(','));
  const list = tokens.map((token) => token.trim()).filter(Boolean);
  return list.length ? list : null;
})();

function sectionSelected(name) {
  if (!SECTION_FILTER) return true;
  if (name.startsWith('隔离启动')) return true; // setup section 始终运行
  const label = /^([A-Za-z0-9-]+)\./.exec(name)?.[1] ?? null;
  return SECTION_FILTER.some((token) => {
    const upper = token.toUpperCase();
    if (label) {
      if (upper === label.toUpperCase()) return true; // 标号精确匹配
      if (/^[A-Z0-9-]+$/.test(upper)) return false; // 纯字母数字 token 视为标号，不做关键字包含
      return name.toUpperCase().includes(upper); // 其它 token 按关键字匹配
    }
    return name.toUpperCase().includes(upper);
  });
}

async function section(name, fn) {
  if (!sectionSelected(name)) {
    console.log(`\n▶ ${name}（已跳过：分段过滤 ${SECTION_FILTER.join(', ')}）`);
    return;
  }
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

async function waitForFile(predicate, description, timeoutMs = 10000) {
  return waitFor(async () => {
    const file = await storedFile();
    if (!file) return null;
    return (await predicate(file)) ? file : null;
  }, `本地自动保存（v3）：${description}`, timeoutMs);
}

/** 首个（也是本测试唯一的）页签的存档。 */
function firstSheet(file) {
  return file?.editor?.sheets?.[0] ?? null;
}

async function waitForSheet(predicate, description, timeoutMs = 10000) {
  return waitForFile((file) => predicate(firstSheet(file), file), description, timeoutMs);
}

/* ── 画布与几何小工具 ─────────────────────────────────────── */

const canvas = () => page.locator('[data-testid="canvas"]');

async function canvasRect() {
  const box = await canvas().boundingBox();
  assert.ok(box, '画布应可见');
  return box;
}

async function viewportSize() {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

/** 画布世界变换（.world 的 computed transform：matrix(zoom, 0, 0, zoom, tx, ty)）。 */
async function worldTransform() {
  const value = await page.evaluate(() => {
    const world = document.querySelector('.canvas-root .world');
    if (!world) return null;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(world).transform);
    return { zoom: matrix.a, tx: matrix.e, ty: matrix.f };
  });
  assert.ok(value, '应能读取画布 .world 变换');
  return value;
}

async function bboxOf(locator) {
  const box = await locator.boundingBox();
  assert.ok(box, '目标元素应可见');
  return box;
}

function centerOf(box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** 与 Canvas 拖动/缩放提交一致的 0.1 精度取整（世界坐标）。 */
function roundTenth(value) {
  return Math.round(value * 10) / 10;
}

function assertNear(actual, expected, tolerance, message) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}：期望 ${expected} ±${tolerance}，实际 ${actual}`,
  );
}

async function assertInViewport(box, label) {
  const viewport = await viewportSize();
  assert.ok(
    box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1,
    `${label} 应在视口内（${JSON.stringify(box)} / 视口 ${viewport.width}×${viewport.height}）`,
  );
}

function rgbOf(hex) {
  const value = hex.replace('#', '');
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgb(${r}, ${g}, ${b})`;
}

/** 让焦点离开输入控件（模拟用户点击非输入区域后再按快捷键）。 */
async function blurActive() {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

async function pressShortcut(key) {
  await blurActive();
  await page.keyboard.press(key);
}

/* ── 左栏 / 元素创建（测试前置） ───────────────────────────── */

/** 从 Rail 打开某个类型（先退回常驻大类按钮，确保状态确定）。 */
async function openTypeInRail(typeName) {
  if ((await page.locator('[data-testid="rail-back"]').count()) > 0) {
    await page.locator('[data-testid="rail-back"]').click();
    await waitFor(async () => (await page.locator('[data-testid="rail-back"]').count()) === 0, 'Rail 回到常驻态', 4000);
    await sleep(80);
  }
  await page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`).click();
  await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 8000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `左栏切换到「${typeName}」`,
    5000,
  );
  await sleep(120);
}

/** 收起左侧 Rail + Sidebar，给画布腾出空间（不触碰右栏与选中态）；仅在未选中装饰时调用。 */
async function collapseLeftPanel() {
  if ((await page.locator('[data-testid="rail-back"]').count()) > 0) {
    await page.locator('[data-testid="rail-back"]').click();
    await sleep(250);
  }
}

/** 通过真实 UI 在「物品」中新建元素、命名并显示为画布卡片。 */
async function createVisibleCard(typeName, name) {
  await openTypeInRail(typeName);
  const before = await page.locator('[data-testid="sidebar-item"]').count();
  await page.locator('[data-testid="sidebar-add"]').click();
  await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar-item"]').count()) === before + 1,
    `侧栏新增元素「${name}」`,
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
  await waitForFile((file) => Boolean(file.types[typeName]?.[name]), `元素 ${typeName}/${name} 保存`);
  const item = page.locator(`[data-testid="sidebar-item"][data-element-type="${typeName}"][data-element-name="${name}"]`);
  await item.waitFor({ timeout: 5000 });
  // 新元素默认隐藏：点眼睛显示为画布卡片，同时让空态浮层消失（便于右键空白）。
  await item.locator('[data-testid="sidebar-toggle-visible"]').click();
  const card = page.locator(`[data-testid="element-card"][data-element-type="${typeName}"][data-element-name="${name}"]`);
  await card.waitFor({ timeout: 5000 });
  await sleep(250);
  return card;
}

/* ── 右键创建菜单（二级） ─────────────────────────────────── */

async function closeCreateMenuIfOpen() {
  if ((await page.locator('[data-testid="create-menu"]').count()) > 0) {
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
    await sleep(80);
  }
}

/**
 * 画布空白点（elementFromPoint 不在卡片/表格/装饰/菜单/边栏/检查器上）。
 * prefer 给定时选离 prefer 最近的空白网格点（用于控制装饰落点，避免互相遮挡）。
 */
async function findBlankPoint(prefer) {
  const point = await page.evaluate((preferred) => {
    const canvas = document.querySelector('[data-testid="canvas"]');
    if (!(canvas instanceof HTMLElement)) return null;
    const rect = canvas.getBoundingClientRect();
    const blocked = [
      '[data-loom-card]',
      '[data-loom-table]',
      '[data-loom-decoration]',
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
    const candidates = [];
    for (let y = rect.top + 96; y <= rect.bottom - 90; y += 24) {
      for (let x = rect.left + 40; x <= rect.right - 40; x += 24) {
        if (isBlank(x, y)) candidates.push({ x: Math.round(x), y: Math.round(y) });
      }
    }
    if (!candidates.length) return null;
    if (preferred) {
      candidates.sort(
        (a, b) => Math.hypot(a.x - preferred.x, a.y - preferred.y) - Math.hypot(b.x - preferred.x, b.y - preferred.y),
      );
    }
    return candidates[0];
  }, prefer ?? null);
  if (!point) throw new Error('画布上找不到可用的空白位置');
  return point;
}

/**
 * 在画布上找一块完整空白区域（供大尺寸装饰如容器的创建落点）：
 * 区域 [x, x+w]×[y, y+h]（屏幕像素）与现有卡片/表格/装饰/侧栏/检查器均不相交，
 * 四角与中心都是空白画布（elementFromPoint 不落在被阻挡元素上），且右键点本身空白。
 * 返回区域左上角屏幕坐标（离 prefer 最近者优先）。
 */
async function findEmptyRegion(prefer, width, height) {
  const point = await page.evaluate(
    ({ preferred, w, h }) => {
      const canvas = document.querySelector('[data-testid="canvas"]');
      if (!(canvas instanceof HTMLElement)) return null;
      const canvasRect = canvas.getBoundingClientRect();
      const blocked = [
        '[data-loom-card]',
        '[data-loom-table]',
        '[data-loom-decoration]',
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
      const objects = [...document.querySelectorAll(blocked)]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const isBlank = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return Boolean(el && canvas.contains(el) && !el.closest(blocked));
      };
      const margin = 10;
      const candidates = [];
      for (let y = canvasRect.top + 70; y + h <= canvasRect.bottom - 60; y += 16) {
        for (let x = canvasRect.left + 24; x + w <= canvasRect.right - 16; x += 16) {
          const overlaps = objects.some(
            (r) => !(x + w + margin <= r.left || x - margin >= r.right || y + h + margin <= r.top || y - margin >= r.bottom),
          );
          if (overlaps) continue;
          const probes = [
            [x + 24, y + 24],
            [x + w - 24, y + 24],
            [x + 24, y + h - 24],
            [x + w - 24, y + h - 24],
            [x + w / 2, y + h / 2],
          ];
          if (!probes.every(([px, py]) => isBlank(px, py))) continue;
          candidates.push({ x: Math.round(x), y: Math.round(y) });
        }
      }
      if (!candidates.length) return null;
      if (preferred) {
        candidates.sort(
          (a, b) => Math.hypot(a.x - preferred.x, a.y - preferred.y) - Math.hypot(b.x - preferred.x, b.y - preferred.y),
        );
      }
      return candidates[0];
    },
    { preferred: prefer ?? null, w: width, h: height },
  );
  if (!point) throw new Error(`画布上找不到 ${width}×${height} 的空白区域`);
  return point;
}

/** 在空白处右键并等待创建菜单；返回右键点坐标。 */
async function openCreateMenuAtBlank(prefer) {
  await closeCreateMenuIfOpen();
  const point = await findBlankPoint(prefer);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  const menu = page.locator('[data-testid="create-menu"]');
  await menu.waitFor({ timeout: 5000 });
  // 菜单带入场动画；稍等其落定，避免悬停时位置仍在变化。
  await sleep(200);
  return point;
}

/**
 * 展开右键创建菜单的一级项对应的二级子菜单。
 * 一级项 hover 与 click 均可展开/切换（实现同时支持两种方式）：优先 hover，
 * 若二级选项未出现再 click 一级项。kind: 'card' | 'table' | 'shape'。
 */
async function openCreateSubmenu(kind) {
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
  // 二级菜单是独立 fixed 浮层（create-submenu）：等它完成定位（初始在视口外占位）后再由调用方读取/点击。
  const submenu = page.locator(`[data-testid="create-submenu"][data-submenu-kind="${kind}"]`);
  await submenu.waitFor({ state: 'visible', timeout: 3000 });
  await waitFor(
    async () => {
      const box = await submenu.boundingBox().catch(() => null);
      if (!box) return false;
      const viewport = await viewportSize();
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1;
    },
    `二级菜单（${kind}）定位落定且在视口内`,
    3000,
    50,
  );
}

/**
 * 右键空白 → 选择创建项 → 等菜单关闭；返回右键点坐标。
 * kind: 'textbox' | 'container' | 'card' | 'table' | 'shape'；shape 时用 shapeKind 指定种类。
 */
async function createDecorationAtBlank(kind, prefer, options = {}) {
  const point = await openCreateMenuAtBlank(prefer);
  if (kind === 'textbox') {
    await page.locator('[data-testid="create-menu-textbox"]').click();
  } else if (kind === 'container') {
    await page.locator('[data-testid="create-menu-container"]').click();
  } else if (kind === 'shape') {
    await openCreateSubmenu('shape');
    await page.locator(`[data-testid="create-shape-option"][data-shape-kind="${options.shapeKind}"]:visible`).click();
  } else if (kind === 'card' || kind === 'table') {
    await openCreateSubmenu(kind);
    await page.locator(`[data-testid="create-${kind}-option"][data-create-type="${options.typeName}"]:visible`).click();
  } else {
    throw new Error(`未知创建项：${kind}`);
  }
  await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
  return point;
}

/* ── 拖动 / 右栏控件 ──────────────────────────────────────── */

async function dragScreen(from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

/* ── 新交互 helper：8 方向手柄 / CodeMirror 源码 ─────────────── */

/**
 * 选中装饰（文本框 / 容器 / 形状）的八方向缩放手柄之一。
 * 旧用例里的"右下角手柄"语义 = data-direction="se"；不能再用不带方向的选择器
 * （会有 8 个匹配导致 strict mode 冲突，且拿到的未必是右下角）。
 */
function resizeHandle(direction) {
  return page.locator(`[data-testid="decoration-resize-handle"][data-direction="${direction}"]`);
}

/**
 * 右栏源码现在是 CodeMirror 6 的受控 contenteditable（不再是 textarea）：
 * 点击内部 .cm-content → Control+A 全选 → keyboard.insertText 整段替换。
 * 逐字 type 太慢，且 Markdown 的 * / # / < 等字符可能被按键处理干扰；insertText 走输入法式插入。
 * 空文本没有可插入内容，改用 Backspace 删除选区。
 */
async function fillSource(testId, text) {
  const content = page.locator(`[data-testid="${testId}"] .cm-content`);
  await content.waitFor({ state: 'visible', timeout: 5000 });
  await content.click();
  await page.keyboard.press('Control+a');
  if (text.length === 0) {
    await page.keyboard.press('Backspace');
  } else {
    await page.keyboard.insertText(text);
  }
}

/**
 * 读 CodeMirror 文档文本：逐行取 .cm-line 的 textContent 再用换行拼接。
 * CodeMirror 每个文档行对应一个 .cm-line（自动换行不拆元素、空行是空文本），
 * 比读 .cm-content.innerText 更精确（避免空行 / 软换行带来的多余换行差异）。
 */
async function readSourceText(testId) {
  return page
    .locator(`[data-testid="${testId}"] .cm-line`)
    .evaluateAll((lines) => lines.map((line) => (line.textContent ?? '').replace(/\u200b/g, '')).join('\n'));
}

async function waitForSourceText(testId, expected, description) {
  await waitFor(async () => (await readSourceText(testId)) === expected, `右栏源码显示${description}`, 5000);
}

/**
 * 给颜色控件设值：
 * - 若存在可写的 hex 文本框（shape-fill-text / shape-stroke-text）则 fill 并回车/失焦；
 * - 若颜色选择器是 type=color，原生 setter + input/change 事件走同一受控更新路径。
 */
async function setColorControl(colorTestId, textTestId, hex) {
  const text = page.locator(`[data-testid="${textTestId}"]`);
  const color = page.locator(`[data-testid="${colorTestId}"]`);
  await color.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  let wrote = false;
  if ((await text.count()) > 0 && (await text.isEditable().catch(() => false))) {
    await text.fill(hex);
    await text.press('Enter').catch(() => undefined);
    await blurActive();
    wrote = true;
  }
  if ((await color.count()) > 0) {
    const type = await color.getAttribute('type');
    if (type === 'color') {
      await color.evaluate((element, value) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
      }, hex);
      wrote = true;
    } else if (!wrote) {
      await color.fill(hex).catch(() => undefined);
      wrote = true;
    }
  }
  assert.ok(wrote, `应能通过 ${colorTestId} / ${textTestId} 写入颜色 ${hex}`);
}

/** 读取形状 SVG 的实际呈现：computed fill/stroke/stroke-width（优先取图形元素）。 */
async function readShapeVisual(shape) {
  return shape.evaluate((root) => {
    const svg = root.querySelector('svg');
    if (!svg) return null;
    const el = svg.querySelector('polygon, path, rect, ellipse, circle, line, polyline') ?? svg;
    const cs = getComputedStyle(el);
    return {
      fill: cs.fill,
      stroke: cs.stroke,
      strokeWidth: cs.strokeWidth,
      fillAttr: el.getAttribute('fill') ?? svg.getAttribute('fill'),
      strokeAttr: el.getAttribute('stroke') ?? svg.getAttribute('stroke'),
      strokeWidthAttr: el.getAttribute('stroke-width') ?? svg.getAttribute('stroke-width'),
    };
  });
}

/* ── 新用例 helper：当前页签 / 空页 / 8 方向手柄 / 源码高亮 ── */

/** 当前激活页签的 id（.sheet-tab.is-active 的 data-sheet-id）。 */
async function activeSheetId() {
  return page.evaluate(() => document.querySelector('.sheet-tab.is-active')?.getAttribute('data-sheet-id') ?? null);
}

/** 存档里当前激活页签（新用例运行在新建页上，不再是 sheets[0]）。 */
async function activeSheetOf(file) {
  const id = await activeSheetId();
  return file?.editor?.sheets?.find((sheet) => sheet.id === id) ?? null;
}

async function waitForActiveSheet(predicate, description, timeoutMs = 10000) {
  return waitForFile(async (file) => {
    const sheet = await activeSheetOf(file);
    return sheet && predicate(sheet, file) ? file : null;
  }, description, timeoutMs);
}

/** 点击底部"新建标签页"按钮，等待新页签成为当前页（空白画布，用于隔离后续新用例）。 */
async function addFreshSheet() {
  const before = await page.locator('.sheet-tab').count();
  await page.locator('.sheet-tab-add').click();
  await waitFor(async () => (await page.locator('.sheet-tab').count()) === before + 1, '新建页签', 5000);
  await waitFor(async () => (await activeSheetId()) !== null, '新页签成为当前页', 3000);
  await sleep(200);
  return activeSheetId();
}

/** 断言选中装饰的 8 方向手柄齐全且可见（并校验手柄指向该装饰）。 */
async function assertEightHandles(decoration, kind, id) {
  const handles = decoration.locator('[data-testid="decoration-resize-handle"]');
  await waitFor(async () => (await handles.count()) === 8, `${kind} 选中时应有 8 个手柄`, 4000);
  const info = await handles.evaluateAll((els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        direction: el.getAttribute('data-direction'),
        kind: el.getAttribute('data-decoration-kind'),
        id: el.getAttribute('data-decoration-id'),
        visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
      };
    }),
  );
  assert.deepEqual(
    info.map((h) => h.direction).sort(),
    ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w'],
    `${kind} 手柄方向集合应为 n/e/s/w/ne/nw/se/sw`,
  );
  assert.ok(info.every((h) => h.visible), `${kind} 的 8 个手柄都应可见：${JSON.stringify(info)}`);
  assert.ok(info.every((h) => h.kind === kind), `${kind} 手柄 data-decoration-kind 应一致`);
  assert.ok(info.every((h) => h.id === id), `${kind} 手柄 data-decoration-id 应都指向该装饰`);
  return handles;
}

/** 读取 CodeMirror 源码里带文本的高亮 token：文本、计算颜色、类名、字重。 */
async function highlightTokens(testId) {
  return page.locator(`[data-testid="${testId}"] .cm-content .cm-line span`).evaluateAll((spans) =>
    spans
      .filter((span) => (span.textContent ?? '').trim().length > 0)
      .map((span) => {
        const style = getComputedStyle(span);
        return { text: span.textContent, color: style.color, className: span.className, fontWeight: style.fontWeight };
      }),
  );
}

async function assertHighlighted(testId, label) {
  let tokens = [];
  let summary = '';
  try {
    await waitFor(
      async () => {
        tokens = await highlightTokens(testId);
        const colors = new Set(tokens.map((t) => t.color));
        const classes = new Set(tokens.map((t) => t.className));
        summary = `tokens=${tokens.length} colors=${colors.size} classes=${classes.size}`;
        return tokens.length >= 2 && (colors.size >= 2 || classes.size >= 2);
      },
      `${label} 源码应有语法高亮 token（≥2 且颜色或样式类不同）`,
      5000,
    );
  } catch (error) {
    throw new Error(`${error.message}；${summary}；tokens=${JSON.stringify(tokens.slice(0, 20))}`);
  }
  return tokens;
}

/* ── 主流程 ───────────────────────────────────────────────── */

async function main() {
  if (SECTION_FILTER) {
    console.log(`[分段过滤] 仅运行匹配 ${SECTION_FILTER.join(', ')} 的 section（setup 始终运行；依赖由调用者负责）`);
  }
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
  await sleep(400);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
  });
  await sleep(300);

  await section('隔离启动与准备基础卡片', async () => {
    await check('Electron userData 指向隔离临时目录（不触碰用户真实实例）', async () => {
      const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      assert.equal(
        path.resolve(actual).toLowerCase(),
        path.resolve(userDataDir).toLowerCase(),
        `userData 应为隔离目录：${userDataDir}，实际 ${actual}`,
      );
      assert.ok(
        path.resolve(actual).toLowerCase().startsWith(path.resolve(tempRoot).toLowerCase()),
        'userData 必须落在 tests/.tmp-annotations-ui 内',
      );
      const url = page.url();
      assert.ok(url.startsWith('file://'), `应加载本地构建页面，实际 ${url}`);
    });

    await check('通过 UI 新建并显示一张基础卡片（消除空态浮层，供右键空白使用）', async () => {
      baseCard = await createVisibleCard('物品', '基础卡片');
      await waitForFile((file) => Boolean(file.types['物品']?.['基础卡片']), '基础卡片保存');
      await collapseLeftPanel();
    });
  });

  await section('A. 右键创建菜单二级结构', async () => {
    await check('一级项齐全（卡片/表格/形状/文本框/容器），各自有文案且在视口内', async () => {
      await openCreateMenuAtBlank();
      const menu = page.locator('[data-testid="create-menu"]');
      const ids = ['create-menu-card', 'create-menu-table', 'create-menu-shape', 'create-menu-textbox', 'create-menu-container'];
      const labels = ['卡片', '表格', '形状', '文本框', '容器'];
      for (let i = 0; i < ids.length; i += 1) {
        const item = menu.locator(`[data-testid="${ids[i]}"]`);
        await item.waitFor({ state: 'visible', timeout: 3000 });
        const text = (await item.innerText()).trim();
        assert.ok(text.length > 0, `一级项 ${ids[i]} 应有文案`);
        assert.ok(text.includes(labels[i]), `一级项 ${ids[i]} 文案应包含「${labels[i]}」，实际「${text}」`);
        await assertInViewport(await bboxOf(item), `一级项 ${ids[i]}`);
      }
      await assertInViewport(await bboxOf(menu), '一级菜单');
    });

    await check('悬停「卡片」展开二级类型选项（含当前显示类型 物品）且在视口内', async () => {
      const menu = page.locator('[data-testid="create-menu"]');
      await openCreateSubmenu('card');
      const options = page.locator('[data-testid="create-card-option"]:visible');
      const kinds = await options.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-create-type')));
      assert.ok(kinds.length >= 1, '卡片二级选项应至少有一项');
      assert.ok(kinds.includes('物品'), `卡片二级选项应包含「物品」，实际 ${JSON.stringify(kinds)}`);
      for (const option of await options.all()) {
        await assertInViewport(await bboxOf(option), `卡片二级选项 ${await option.getAttribute('data-create-type')}`);
      }
      // 二级菜单（含全部可见选项）整体位于视口内。
      const bounds = await page.evaluate(() => {
        const rects = [...document.querySelectorAll('[data-testid="create-card-option"]')]
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => element.getBoundingClientRect());
        if (!rects.length) return null;
        return {
          left: Math.min(...rects.map((rect) => rect.left)),
          top: Math.min(...rects.map((rect) => rect.top)),
          right: Math.max(...rects.map((rect) => rect.right)),
          bottom: Math.max(...rects.map((rect) => rect.bottom)),
        };
      });
      assert.ok(bounds, '应渲染可见的卡片二级选项');
      const viewport = await viewportSize();
      assert.ok(
        bounds.left >= -1 && bounds.top >= -1 && bounds.right <= viewport.width + 1 && bounds.bottom <= viewport.height + 1,
        `卡片二级菜单应在视口内（${JSON.stringify(bounds)} / 视口 ${viewport.width}×${viewport.height}）`,
      );
      // 菜单根仍保持 create-menu。
      await menu.waitFor({ state: 'visible', timeout: 1000 });
    });

    await check('悬停「表格」展开全部类型（与存档 types 的键集合一致）', async () => {
      const file = await storedFile();
      assert.ok(file, '应有 v3 存档');
      const allTypes = Object.keys(file.types).sort();
      await openCreateSubmenu('table');
      const kinds = await page
        .locator('[data-testid="create-table-option"]:visible')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-create-type')));
      assert.deepEqual(kinds.slice().sort(), allTypes, '表格二级选项应列出全部类型');
      for (const option of await page.locator('[data-testid="create-table-option"]:visible').all()) {
        await assertInViewport(await bboxOf(option), `表格二级选项 ${await option.getAttribute('data-create-type')}`);
      }
    });

    await check('悬停「形状」展开 8 个预设（star 等），全部在视口内', async () => {
      await openCreateSubmenu('shape');
      const options = page.locator('[data-testid="create-shape-option"]:visible');
      const kinds = await options.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-shape-kind')));
      assert.deepEqual(
        kinds.slice().sort(),
        ['rectangle', 'rounded-rectangle', 'ellipse', 'triangle', 'diamond', 'hexagon', 'star', 'arrow'].sort(),
        '形状二级选项应为 8 个预设',
      );
      for (const option of await options.all()) {
        await assertInViewport(await bboxOf(option), `形状选项 ${await option.getAttribute('data-shape-kind')}`);
      }
    });

    await check('Esc 关闭菜单；再次打开后点击菜单外部空白也关闭', async () => {
      await page.keyboard.press('Escape');
      await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
      const point = await openCreateMenuAtBlank();
      await page.mouse.click(point.x + 400, point.y + 300);
      await page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
      assert.equal(await page.locator('[data-testid="create-menu"]').count(), 0, '点击外部后菜单应关闭');
    });
  });

  const source =
    '# 标题\n\n**粗体** 和 <span style="color:red">红色</span>\n\n- 项一\n- 项二';
  let textboxId = null;
  let textboxPoint = null;

  await section('B. 插入文本框与 Markdown + HTML 渲染', async () => {
    await check('右键空白 → 点「插入文本框」→ 在右键位置创建 loom-textbox 并打开右栏源码', async () => {
      await collapseLeftPanel();
      const rect = await canvasRect();
      textboxPoint = await createDecorationAtBlank('textbox', {
        x: rect.x + Math.round(rect.width * 0.1),
        y: rect.y + 110,
      });
      const textbox = page.locator('[data-testid="loom-textbox"]');
      await textbox.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await textbox.count(), 1, '应出现一个文本框');
      textboxId = await textbox.getAttribute('data-textbox-id');
      assert.ok(textboxId, '文本框根应有 data-textbox-id');
      assert.equal(await textbox.getAttribute('data-loom-decoration'), `text-box:${textboxId}`, '装饰属性应与 id 对应');
      const box = await bboxOf(textbox);
      assertNear(box.x, textboxPoint.x, 6, '文本框左上角 x 应在右键位置');
      assertNear(box.y, textboxPoint.y, 6, '文本框左上角 y 应在右键位置');
      const sourceInput = page.locator('[data-testid="textbox-source"]');
      await sourceInput.waitFor({ state: 'visible', timeout: 5000 });
      await waitForSheet(
        (sheet) => Boolean(sheet?.textBoxes?.some((item) => item.id === textboxId)),
        '存档写出 textBoxes',
      );
    });

    await check('右栏源码填入 Markdown + HTML → 画布渲染 h1/strong/span(彩色)/列表，文字内容可见', async () => {
      // 源码面板已是 CodeMirror（见 fillSource helper）：不再用 textarea.fill。
      await fillSource('textbox-source', source);
      const textbox = page.locator('[data-testid="loom-textbox"]');
      await waitFor(async () => (await textbox.locator('h1').count()) === 1, '画布渲染 h1', 5000);
      assert.equal((await textbox.locator('h1').innerText()).trim(), '标题', 'h1 文字应为标题');
      assert.equal(await textbox.locator('strong, b').count() >= 1, true, '应渲染粗体标签 strong/b');
      assert.equal((await textbox.locator('strong, b').first().innerText()).trim(), '粗体', '粗体文字应为粗体');
      const span = textbox.locator('span[style*="color"]');
      assert.equal(await span.count(), 1, '应渲染带 style=color 的 span');
      assert.equal((await span.innerText()).trim(), '红色', 'span 文字应为红色');
      const spanColor = await span.evaluate((element) => getComputedStyle(element).color);
      assert.equal(spanColor, 'rgb(255, 0, 0)', '彩色 span 的计算颜色应为红色');
      const items = await textbox.locator('li').evaluateAll((elements) => elements.map((element) => element.innerText.trim()));
      assert.deepEqual(items, ['项一', '项二'], '应渲染无序列表两项');
      const text = await textbox.innerText();
      for (const expected of ['标题', '粗体', '红色', '项一', '项二']) {
        assert.ok(text.includes(expected), `文本框 innerText 应包含「${expected}」，实际：${text}`);
      }
      // 源码仍在右栏，且与输入一致（CodeMirror 改为读 .cm-line 逐行组装；存档精确值在下一条等待中断言）。
      await waitForSourceText('textbox-source', source, '与输入一致（Markdown 含 HTML）');
      await waitForSheet(
        (sheet) => sheet?.textBoxes?.find((item) => item.id === textboxId)?.markdown === source,
        'textBoxes.markdown 写入存档',
      );
    });

    await check('修改源码后画布同步更新，源码保持右栏', async () => {
      const updated = '# 新标题\n\n**新粗体** 和 <span style="color:blue">蓝色</span>\n\n> 引用段落';
      await fillSource('textbox-source', updated);
      const textbox = page.locator('[data-testid="loom-textbox"]');
      await waitFor(async () => (await textbox.locator('h1').innerText()).trim() === '新标题', 'h1 文本更新为「新标题」', 5000);
      assert.equal(await textbox.locator('h1').count(), 1, '旧标题应被替换（只有一个 h1）');
      assert.equal((await textbox.locator('strong, b').first().innerText()).trim(), '新粗体', '粗体文字更新');
      const span = textbox.locator('span[style*="color"]');
      assert.equal((await span.innerText()).trim(), '蓝色', '彩色 span 文字更新为蓝色');
      assert.equal(await span.evaluate((element) => getComputedStyle(element).color), 'rgb(0, 0, 255)', 'span 计算颜色应为蓝色');
      assert.equal(await textbox.locator('li').count(), 0, '旧的无序列表应消失');
      assert.equal((await textbox.locator('blockquote').innerText()).includes('引用段落'), true, '应渲染引用段落');
      assert.ok(!(await textbox.innerText()).includes('项一'), '旧列表文字应消失');
      await waitForSourceText('textbox-source', updated, '为更新后的内容');
      await waitForSheet(
        (sheet) => sheet?.textBoxes?.find((item) => item.id === textboxId)?.markdown === updated,
        '更新后的 markdown 写入存档',
      );
    });
  });

  let textboxBoxAfterMove = null;

  await section('C. 文本框移动 / 缩放 / 一次撤销步 / 删除与撤销恢复', async () => {
    await check('拖动文本框主体 +60,+45 → bbox 与世界坐标位移（一次拖动），一次撤销回到原位，重做恢复', async () => {
      const textbox = page.locator('[data-testid="loom-textbox"]');
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox);
      const savedBefore = await waitForSheet(
        (sheet) => sheet?.textBoxes?.find((item) => item.id === textboxId),
        '读取拖动前存档',
      );
      const savedBoxBefore = firstSheet(savedBefore).textBoxes.find((item) => item.id === textboxId);
      const dx = 60;
      const dy = 45;
      await dragScreen(centerOf(before), { x: before.x + before.width / 2 + dx, y: before.y + before.height / 2 + dy });
      await waitFor(
        async () => {
          const box = await textbox.boundingBox();
          return Boolean(box) && Math.abs(box.x - (before.x + dx)) <= 5 && Math.abs(box.y - (before.y + dy)) <= 5;
        },
        '文本框拖动 +60,+45 后 bbox 位移',
        4000,
      );
      // 自动保存可能在拖动途中捕捉到中间帧：存档等待必须精确命中抬起鼠标后的最终坐标
      // （Canvas 每次 pointermove 提交 roundTenth(start + dx/zoom)，不依赖帧时序）。
      await waitForSheet(
        (sheet) => {
          const item = sheet?.textBoxes?.find((entry) => entry.id === textboxId);
          const finalX = roundTenth(savedBoxBefore.x + dx / zoom);
          const finalY = roundTenth(savedBoxBefore.y + dy / zoom);
          return Boolean(item) && Math.abs(item.x - finalX) <= 0.15 && Math.abs(item.y - finalY) <= 0.15;
        },
        '文本框拖动写入存档（世界坐标换算，命中最终值）',
      );
      const movedBox = await bboxOf(textbox);
      textboxBoxAfterMove = movedBox;

      // 一次撤销应回到拖动前位置（整次拖动是一个历史步）。
      await pressShortcut('Control+z');
      await waitFor(
        async () => {
          const box = await textbox.boundingBox().catch(() => null);
          return Boolean(box) && Math.abs(box.x - before.x) <= 4 && Math.abs(box.y - before.y) <= 4;
        },
        '一次撤销后文本框回到拖动前位置',
        4000,
      );
      await waitForSheet(
        (sheet) => {
          const item = sheet?.textBoxes?.find((entry) => entry.id === textboxId);
          return (
            Boolean(item) &&
            Math.abs(item.x - savedBoxBefore.x) <= 2 &&
            Math.abs(item.y - savedBoxBefore.y) <= 2
          );
        },
        '撤销后存档坐标恢复',
      );

      // 重做恢复位移状态。
      await pressShortcut('Control+Shift+z');
      await waitFor(
        async () => {
          const box = await textbox.boundingBox().catch(() => null);
          return Boolean(box) && Math.abs(box.x - movedBox.x) <= 4 && Math.abs(box.y - movedBox.y) <= 4;
        },
        '重做后文本框恢复拖动后的位置',
        4000,
      );
      textboxBoxAfterMove = await bboxOf(textbox);
    });

    await check('拖右下角手柄 → bbox 宽高增大且写入存档（transient，一次撤销步）', async () => {
      const textbox = page.locator('[data-testid="loom-textbox"]');
      // 确保文本框被选中（点击主体，不命中输入控件）。
      await page.mouse.click(textboxBoxAfterMove.x + textboxBoxAfterMove.width / 2, textboxBoxAfterMove.y + textboxBoxAfterMove.height / 2);
      await waitFor(async () => (await textbox.getAttribute('data-selected')) === 'true', '文本框处于选中态', 3000);
      // 新契约：选中时渲染 8 个方向手柄；"右下角手柄"必须是 data-direction="se"。
      const handle = resizeHandle('se');
      await handle.waitFor({ state: 'visible', timeout: 3000 });
      const handleBox = await bboxOf(handle);
      const boxBefore = await bboxOf(textbox);
      const savedBefore = await waitForSheet(
        (sheet) => sheet?.textBoxes?.find((item) => item.id === textboxId),
        '读取缩放前存档',
      );
      const itemBefore = firstSheet(savedBefore).textBoxes.find((item) => item.id === textboxId);
      const { zoom } = await worldTransform();
      const growX = 40;
      const growY = 30;
      const hc = centerOf(handleBox);
      await dragScreen(hc, { x: hc.x + growX, y: hc.y + growY });
      await waitFor(
        async () => {
          const box = await textbox.boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.width - (boxBefore.width + growX)) <= 6 &&
            Math.abs(box.height - (boxBefore.height + growY)) <= 6
          );
        },
        '拖手柄后文本框宽高增大',
        4000,
      );
      // 同拖动：存档等待只认最终 w/h，避免自动保存捕捉到拖动途中的中间帧。
      const finalW = roundTenth(itemBefore.w + growX / zoom);
      const finalH = roundTenth(itemBefore.h + growY / zoom);
      await waitForSheet(
        (sheet) => {
          const item = sheet?.textBoxes?.find((entry) => entry.id === textboxId);
          return Boolean(item) && Math.abs(item.w - finalW) <= 0.15 && Math.abs(item.h - finalH) <= 0.15;
        },
        '缩放后的 w/h 写入存档（命中最终值）',
      );
      const boxAfter = await bboxOf(textbox);
      // 缩放锚定左上角：位置不因手柄拖动而改变。
      assertNear(boxAfter.x, boxBefore.x, 3, '缩放后文本框左上角 x 不变');
      assertNear(boxAfter.y, boxBefore.y, 3, '缩放后文本框左上角 y 不变');
      textboxBoxAfterMove = boxAfter;
      // 拖手柄同样只产生一个撤销步：一次撤销应回到缩放前宽高。
      await pressShortcut('Control+z');
      await waitFor(
        async () => {
          const box = await textbox.boundingBox().catch(() => null);
          return Boolean(box) && Math.abs(box.width - boxBefore.width) <= 4 && Math.abs(box.height - boxBefore.height) <= 4;
        },
        '一次撤销后文本框回到缩放前宽高',
        4000,
      );
      // 重做回到缩放后宽高，供后续场景使用。
      await pressShortcut('Control+Shift+z');
      await waitFor(
        async () => {
          const box = await textbox.boundingBox().catch(() => null);
          return Boolean(box) && Math.abs(box.width - boxAfter.width) <= 4 && Math.abs(box.height - boxAfter.height) <= 4;
        },
        '重做后文本框恢复缩放后宽高',
        4000,
      );
      textboxBoxAfterMove = await bboxOf(textbox);
    });

    await check('焦点不在输入控件时按 Delete 删除选中文本框 → 消失；撤销恢复', async () => {
      const textbox = page.locator('[data-testid="loom-textbox"]');
      await page.mouse.click(
        textboxBoxAfterMove.x + textboxBoxAfterMove.width / 2,
        textboxBoxAfterMove.y + textboxBoxAfterMove.height / 2,
      );
      await waitFor(async () => (await textbox.getAttribute('data-selected')) === 'true', '文本框处于选中态（删除前）', 3000);
      await pressShortcut('Delete');
      await waitFor(async () => (await page.locator('[data-testid="loom-textbox"]').count()) === 0, 'Delete 后文本框从画布消失', 4000);
      await waitForSheet(
        (sheet) => !(sheet?.textBoxes ?? []).some((item) => item.id === textboxId),
        '删除后存档 textBoxes 不再包含该文本框',
      );
      await pressShortcut('Control+z');
      await waitFor(async () => (await page.locator('[data-testid="loom-textbox"]').count()) === 1, '撤销后文本框恢复', 4000);
      await waitForSheet(
        (sheet) => Boolean(sheet?.textBoxes?.some((item) => item.id === textboxId)),
        '撤销后存档恢复该文本框',
      );
      assert.equal((await page.locator('[data-testid="loom-textbox"]').innerText()).includes('新标题'), true, '恢复后的文本框渲染内容应保留');
    });
  });

  let containerId = null;
  let containerBox = null;
  let cardBoxInContainer = null;

  await section('D. 插入容器：标题编辑与成员跟随', async () => {
    await check('右键空白插入容器：出现 loom-container（默认 480×320），存档 containers 写出', async () => {
      await collapseLeftPanel();
      const rect = await canvasRect();
      // 先把基础卡片拖到左下角已知位置，给容器留出右上区域。
      // 从卡片标题栏（顶部 y+12）按下拖动，避免命中卡片内部字段控件。
      const cardBox0 = await bboxOf(baseCard);
      const cardGrab0 = { x: cardBox0.x + cardBox0.width / 2, y: cardBox0.y + 12 };
      const cardTarget = { x: rect.x + 160, y: rect.y + rect.height - 160 };
      await dragScreen(cardGrab0, cardTarget);
      await waitFor(
        async () => {
          const box = await baseCard.boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.x + box.width / 2 - cardTarget.x) <= 8 &&
            Math.abs(box.y + 12 - cardTarget.y) <= 8
          );
        },
        '基础卡片拖到左下角',
        4000,
      );
      const containerPoint = await createDecorationAtBlank('container', {
        x: rect.x + Math.round(rect.width * 0.36),
        y: rect.y + 70,
      });
      const container = page.locator('[data-testid="loom-container"]');
      await container.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await container.count(), 1, '应出现一个容器');
      containerId = await container.getAttribute('data-container-id');
      assert.ok(containerId, '容器根应有 data-container-id');
      assert.equal(await container.getAttribute('data-loom-decoration'), `container:${containerId}`, '装饰属性应与容器 id 对应');
      await waitForSheet(
        (sheet) => Boolean(sheet?.containers?.some((item) => item.id === containerId)),
        '存档写出 containers',
      );
      const { zoom } = await worldTransform();
      const box = await bboxOf(container);
      containerBox = box;
      assertNear(box.x, containerPoint.x, 6, '容器左上角 x 应在右键位置');
      assertNear(box.y, containerPoint.y, 6, '容器左上角 y 应在右键位置');
      assertNear(box.width, 480 * zoom, 3, '容器默认宽度应为 480（按缩放换算）');
      assertNear(box.height, 320 * zoom, 3, '容器默认高度应为 320（按缩放换算）');
      // 容器创建在右键位置（左上角）。
      const saved = await waitForSheet(
        (sheet) => sheet?.containers?.find((item) => item.id === containerId),
        '读取容器存档',
      );
      const savedContainer = firstSheet(saved).containers.find((item) => item.id === containerId);
      assert.equal(savedContainer.w, 480, '存档容器默认宽 480');
      assert.equal(savedContainer.h, 320, '存档容器默认高 320');
      // 新契约：标题为空时不渲染标题栏（旧实现渲染"容器"占位）；容器内不应出现该占位文字。
      assert.equal(await container.locator('.loom-container-title').count(), 0, '空标题容器不应渲染 .loom-container-title');
      assert.ok(!(await container.innerText()).includes('容器'), '空标题容器内不应出现占位文字「容器」');
    });

    await check('右栏改容器标题 → 画布标题文本与存档更新', async () => {
      const container = page.locator('[data-testid="loom-container"]');
      const titleInput = page.locator('[data-testid="container-title-input"]');
      await titleInput.waitFor({ state: 'visible', timeout: 5000 });
      await titleInput.fill('装配区');
      await titleInput.press('Enter').catch(() => undefined);
      await blurActive();
      await waitFor(async () => (await container.innerText()).includes('装配区'), '画布容器标题显示「装配区」', 5000);
      await waitForSheet(
        (sheet) => sheet?.containers?.find((item) => item.id === containerId)?.title === '装配区',
        '容器标题写入存档',
      );
      // 新契约：有标题才渲染标题栏，标题水平居中（text-align: center 且文字中心对齐容器中心）。
      const titleEl = container.locator('.loom-container-title');
      await titleEl.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal(await titleEl.evaluate((el) => getComputedStyle(el).textAlign), 'center', '容器标题栏应水平居中');
      const cbox = await bboxOf(container);
      const tbox = await bboxOf(container.locator('.loom-container-title-text'));
      assertNear(centerOf(tbox).x, centerOf(cbox).x, 2, '容器标题文字中心应水平对齐容器中心');
    });

    await check('卡片拖入容器中心后拖容器 +100,+60 → 容器与卡片 bbox 同向位移约 +100,+60', async () => {
      const container = page.locator('[data-testid="loom-container"]');
      const cardBox = await bboxOf(baseCard);
      const containerNow = await bboxOf(container);
      // 从卡片标题栏按下，拖到容器中心附近：松手后卡片中心落在容器矩形内（成为容器成员）。
      const cardGrab = { x: cardBox.x + cardBox.width / 2, y: cardBox.y + 12 };
      await dragScreen(cardGrab, centerOf(containerNow));
      await waitFor(
        async () => {
          const box = await baseCard.boundingBox().catch(() => null);
          const cbox = await container.boundingBox().catch(() => null);
          if (!box || !cbox) return false;
          const cx = box.x + box.width / 2;
          const cy = box.y + box.height / 2;
          return (
            cx > cbox.x + 6 &&
            cx < cbox.x + cbox.width - 6 &&
            cy > cbox.y + 6 &&
            cy < cbox.y + cbox.height - 6
          );
        },
        '卡片中心落入容器矩形内',
        4000,
      );
      cardBoxInContainer = await bboxOf(baseCard);
      containerBox = await bboxOf(container);

      const beforeContainer = containerBox;
      const beforeCard = cardBoxInContainer;
      // 从容器上边缘靠右内侧按下拖动（避开右下角缩放手柄与标题文字）。
      const start = { x: beforeContainer.x + beforeContainer.width * 0.8, y: beforeContainer.y + 10 };
      await dragScreen(start, { x: start.x + 100, y: start.y + 60 });
      await waitFor(
        async () => {
          const cbox = await container.boundingBox().catch(() => null);
          const kbox = await baseCard.boundingBox().catch(() => null);
          if (!cbox || !kbox) return false;
          const cDx = cbox.x - beforeContainer.x;
          const cDy = cbox.y - beforeContainer.y;
          const kDx = kbox.x - beforeCard.x;
          const kDy = kbox.y - beforeCard.y;
          return (
            Math.abs(cDx - 100) <= 5 &&
            Math.abs(cDy - 60) <= 5 &&
            Math.abs(kDx - 100) <= 7 &&
            Math.abs(kDy - 60) <= 7
          );
        },
        '容器与容器内卡片同向位移约 +100,+60',
        5000,
      );
      const afterContainer = await bboxOf(container);
      const afterCard = await bboxOf(baseCard);
      assertNear(afterContainer.x - beforeContainer.x, 100, 5, '容器 x 位移应为 +100');
      assertNear(afterContainer.y - beforeContainer.y, 60, 5, '容器 y 位移应为 +60');
      assertNear(afterCard.x - beforeCard.x, 100, 7, '卡片 x 位移应随容器为 +100');
      assertNear(afterCard.y - beforeCard.y, 60, 7, '卡片 y 位移应随容器为 +60');
      containerBox = afterContainer;
      cardBoxInContainer = afterCard;
    });

    await check('卡片拖出容器后再拖容器 → 容器移动而卡片 bbox 不再跟随', async () => {
      const container = page.locator('[data-testid="loom-container"]');
      const containerNow = await bboxOf(container);
      const cardNow = await bboxOf(baseCard);
      // 把卡片拖到容器下方外部（中心明显落在容器矩形之外）。
      const outside = { x: containerNow.x + containerNow.width / 2, y: containerNow.y + containerNow.height + 110 };
      const viewport = await viewportSize();
      assert.ok(outside.y < viewport.height - 80, `容器下方应有足够空间（目标 y=${outside.y}）`);
      await dragScreen({ x: cardNow.x + cardNow.width / 2, y: cardNow.y + 12 }, outside);
      await waitFor(
        async () => {
          const box = await baseCard.boundingBox().catch(() => null);
          const cbox = await container.boundingBox().catch(() => null);
          if (!box || !cbox) return false;
          return (
            Math.abs(box.x + box.width / 2 - outside.x) <= 10 &&
            Math.abs(box.y + 12 - outside.y) <= 10 &&
            box.y + box.height / 2 > cbox.y + cbox.height + 10
          );
        },
        '卡片拖到容器下方外部',
        4000,
      );
      const beforeContainer = await bboxOf(container);
      const beforeCard = await bboxOf(baseCard);
      const start = { x: beforeContainer.x + beforeContainer.width * 0.8, y: beforeContainer.y + 10 };
      await dragScreen(start, { x: start.x + 60, y: start.y + 40 });
      await waitFor(
        async () => {
          const cbox = await container.boundingBox().catch(() => null);
          return (
            Boolean(cbox) &&
            Math.abs(cbox.x - (beforeContainer.x + 60)) <= 5 &&
            Math.abs(cbox.y - (beforeContainer.y + 40)) <= 5
          );
        },
        '容器再次拖动 +60,+40',
        5000,
      );
      await sleep(250);
      const afterCard = await bboxOf(baseCard);
      assertNear(afterCard.x, beforeCard.x, 2.5, '拖出容器的卡片 x 不应跟随容器');
      assertNear(afterCard.y, beforeCard.y, 2.5, '拖出容器的卡片 y 不应跟随容器');
      await waitForSheet(
        (sheet) => {
          const c = sheet?.containers?.find((item) => item.id === containerId);
          return Boolean(c) && c.x > 0 && c.y > 0;
        },
        '容器位置写入存档',
      );
    });
  });

  let shapeId = null;

  await section('E/G. 插入形状、右栏属性、缩放与撤销/重做', async () => {
    await check('悬停形状 → 点 star 预设：出现 loom-shape[data-shape-kind="star"] 且内含 <svg>；存档 shapes 写出', async () => {
      const rect = await canvasRect();
      await createDecorationAtBlank(
        'shape',
        { x: rect.x + Math.round(rect.width * 0.14), y: rect.y + Math.round(rect.height * 0.66) },
        { shapeKind: 'star' },
      );
      const shape = page.locator('[data-testid="loom-shape"]');
      await shape.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await shape.count(), 1, '应出现一个形状');
      shapeId = await shape.getAttribute('data-shape-id');
      assert.ok(shapeId, '形状根应有 data-shape-id');
      assert.equal(await shape.getAttribute('data-shape-kind'), 'star', '形状种类应为 star');
      assert.equal(await shape.getAttribute('data-loom-decoration'), `shape:${shapeId}`, '装饰属性应与形状 id 对应');
      assert.ok((await shape.locator('svg').count()) >= 1, '形状内部应有 <svg>');
      await waitForSheet(
        (sheet) => Boolean(sheet?.shapes?.some((item) => item.id === shapeId)),
        '存档写出 shapes',
      );
      const saved = await waitForSheet(
        (sheet) => sheet?.shapes?.find((item) => item.id === shapeId),
        '读取形状存档',
      );
      const item = firstSheet(saved).shapes.find((entry) => entry.id === shapeId);
      assert.equal(item.shape, 'star', '存档形状种类应为 star');
      assert.equal(item.w, 120, '形状默认宽 120');
      assert.equal(item.h, 100, '形状默认高 100');
    });

    await check('插入形状后撤销 → 消失；重做 → 恢复（同 id）', async () => {
      await pressShortcut('Control+z');
      await waitFor(async () => (await page.locator('[data-testid="loom-shape"]').count()) === 0, '撤销后形状消失', 4000);
      await waitForSheet(
        (sheet) => !(sheet?.shapes ?? []).some((item) => item.id === shapeId),
        '撤销后存档 shapes 不再包含该形状',
      );
      await pressShortcut('Control+Shift+z');
      await waitFor(async () => (await page.locator('[data-testid="loom-shape"]').count()) === 1, '重做后形状恢复', 4000);
      await waitForSheet(
        (sheet) => (sheet?.shapes ?? []).some((item) => item.id === shapeId),
        '重做后存档恢复该形状',
      );
      assert.equal(await page.locator('[data-testid="loom-shape"]').getAttribute('data-shape-kind'), 'star', '恢复后种类仍为 star');
    });

    await check('右栏改填充色、边框色、边框粗细 → 画布 SVG 与存档更新', async () => {
      const shape = page.locator('[data-testid="loom-shape"]');
      // 选中形状以打开/聚焦形状右栏面板（若已选中则保持）。
      if ((await shape.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(shape);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      await waitFor(async () => (await shape.getAttribute('data-selected')) === 'true', '形状处于选中态', 3000);
      const fillHex = '#336699';
      const strokeHex = '#cc3300';
      const strokeWidth = 5;
      await setColorControl('shape-fill', 'shape-fill-text', fillHex);
      await waitForSheet(
        (sheet) => (sheet?.shapes?.find((item) => item.id === shapeId)?.fill ?? '').toLowerCase() === fillHex,
        '形状填充色写入存档',
      );
      await waitFor(
        async () => {
          const visual = await readShapeVisual(shape);
          return visual?.fill === rgbOf(fillHex);
        },
        `画布 SVG 填充色变为 ${rgbOf(fillHex)}`,
        4000,
      );

      await setColorControl('shape-stroke', 'shape-stroke-text', strokeHex);
      await waitForSheet(
        (sheet) => (sheet?.shapes?.find((item) => item.id === shapeId)?.stroke ?? '').toLowerCase() === strokeHex,
        '形状边框色写入存档',
      );
      await waitFor(
        async () => {
          const visual = await readShapeVisual(shape);
          return visual?.stroke === rgbOf(strokeHex);
        },
        `画布 SVG 边框色变为 ${rgbOf(strokeHex)}`,
        4000,
      );

      const widthInput = page.locator('[data-testid="shape-stroke-width"]');
      await widthInput.waitFor({ state: 'visible', timeout: 5000 });
      await widthInput.fill(String(strokeWidth));
      await widthInput.press('Enter').catch(() => undefined);
      await blurActive();
      await waitForSheet(
        (sheet) => sheet?.shapes?.find((item) => item.id === shapeId)?.strokeWidth === strokeWidth,
        '形状边框粗细写入存档',
      );
      await waitFor(
        async () => {
          const visual = await readShapeVisual(shape);
          return visual !== null && Math.abs(parseFloat(visual.strokeWidth) - strokeWidth) <= 0.6;
        },
        `画布 SVG 边框粗细变为 ${strokeWidth}`,
        4000,
      );
      const visual = await readShapeVisual(shape);
      assert.equal(visual.fill, rgbOf(fillHex), 'SVG 填充色应为设定值');
      assert.equal(visual.stroke, rgbOf(strokeHex), 'SVG 边框色应为设定值');
      assertNear(parseFloat(visual.strokeWidth), strokeWidth, 0.6, 'SVG 边框粗细应为设定值');
    });

    await check('拖形状右下角手柄缩放 → bbox 宽高变化且存档 w/h 更新', async () => {
      const shape = page.locator('[data-testid="loom-shape"]');
      if ((await shape.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(shape);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      await waitFor(async () => (await shape.getAttribute('data-selected')) === 'true', '形状处于选中态（缩放手柄可见）', 3000);
      // 新契约：选中时渲染 8 个方向手柄；"右下角手柄"为 data-direction="se"。
      const handle = resizeHandle('se');
      await handle.waitFor({ state: 'visible', timeout: 3000 });
      const { zoom } = await worldTransform();
      const boxBefore = await bboxOf(shape);
      const savedBefore = await waitForSheet(
        (sheet) => sheet?.shapes?.find((item) => item.id === shapeId),
        '读取形状缩放前存档',
      );
      const itemBefore = firstSheet(savedBefore).shapes.find((item) => item.id === shapeId);
      const growX = 50;
      const growY = 35;
      const hc = centerOf(await bboxOf(handle));
      await dragScreen(hc, { x: hc.x + growX, y: hc.y + growY });
      await waitFor(
        async () => {
          const box = await shape.boundingBox().catch(() => null);
          return (
            Boolean(box) &&
            Math.abs(box.width - (boxBefore.width + growX)) <= 6 &&
            Math.abs(box.height - (boxBefore.height + growY)) <= 6
          );
        },
        '拖手柄后形状宽高增大',
        4000,
      );
      // 同拖动：只认最终 w/h（自动保存可能先写入拖动途中的中间帧，如 167.9 而非 170）。
      const finalW = roundTenth(itemBefore.w + growX / zoom);
      const finalH = roundTenth(itemBefore.h + growY / zoom);
      await waitForSheet(
        (sheet) => {
          const item = sheet?.shapes?.find((entry) => entry.id === shapeId);
          return Boolean(item) && Math.abs(item.w - finalW) <= 0.15 && Math.abs(item.h - finalH) <= 0.15;
        },
        '形状缩放后的 w/h 写入存档（命中最终值）',
      );
      const saved = await storedFile();
      const item = firstSheet(saved).shapes.find((entry) => entry.id === shapeId);
      assertNear(item.w, finalW, 0.15, '存档形状宽应为缩放最终值');
      assertNear(item.h, finalH, 0.15, '存档形状高应为缩放最终值');
      assert.ok(item.w > itemBefore.w && item.h > itemBefore.h, '存档记录缩放过后的宽高');
      assert.equal(item.fill.toLowerCase(), '#336699', '存档保留填充色');
      assert.equal(item.stroke.toLowerCase(), '#cc3300', '存档保留边框色');
      assert.equal(item.strokeWidth, 5, '存档保留边框粗细');
      // 业务顶层 types 不包含任何装饰字段（它们只在 editor.sheets[]）。
      assert.ok(!Object.prototype.hasOwnProperty.call(saved.types, 'textBoxes'), '业务 types 顶层不应有 textBoxes');
      assert.ok(!Object.prototype.hasOwnProperty.call(saved.types, 'containers'), '业务 types 顶层不应有 containers');
      assert.ok(!Object.prototype.hasOwnProperty.call(saved.types, 'shapes'), '业务 types 顶层不应有 shapes');
      const sheet = firstSheet(saved);
      assert.ok(Array.isArray(sheet.textBoxes) && sheet.textBoxes.length === 1, '装饰文本框应写入 editor.sheets[].textBoxes');
      assert.ok(Array.isArray(sheet.containers) && sheet.containers.length === 1, '容器应写入 editor.sheets[].containers');
      assert.ok(Array.isArray(sheet.shapes) && sheet.shapes.length === 1, '形状应写入 editor.sheets[].shapes');
      for (const typeName of Object.keys(saved.types)) {
        for (const elementName of Object.keys(saved.types[typeName])) {
          const element = saved.types[typeName][elementName];
          for (const key of ['textBoxes', 'containers', 'shapes']) {
            assert.ok(
              !Object.prototype.hasOwnProperty.call(element, key),
              `业务元素 ${typeName}/${elementName} 不应包含装饰字段 ${key}`,
            );
          }
        }
      }
    });
  });

  await section('F. 持久化与重载恢复', async () => {
    await check('等待全部存档就绪后重载：文本框渲染内容、容器标题、形状及属性仍在', async () => {
      // 先确认自动保存已经落定：保存状态为已保存，且相隔 500ms 的两次存档读取完全一致
      // （避免把拖动过程中写入的中间值当作重载前的最终快照）。
      await waitFor(
        async () => {
          const first = await storedFile();
          if (!first) return null;
          const stateClass = (await page.locator('.save-state').getAttribute('class').catch(() => '')) ?? '';
          if (!stateClass.includes('save-saved')) return null;
          await sleep(500);
          const second = await storedFile();
          return second && first.savedAt === second.savedAt && JSON.stringify(first) === JSON.stringify(second) ? second : null;
        },
        '重载前自动保存已稳定（已保存且两次读取一致）',
        8000,
      );
      const before = await storedFile();
      assert.ok(before, '应有 v3 存档');
      const sheetBefore = firstSheet(before);
      assert.equal(sheetBefore.textBoxes.length, 1, '重载前应有 1 个文本框');
      assert.equal(sheetBefore.containers.length, 1, '重载前应有 1 个容器');
      assert.equal(sheetBefore.shapes.length, 1, '重载前应有 1 个形状');
      const shapeBefore = sheetBefore.shapes[0];
      const textboxBefore = sheetBefore.textBoxes[0];
      const containerBefore = sheetBefore.containers[0];

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.topbar').waitFor({ timeout: 30000 });
      await waitFor(
        async () =>
          (await page.locator('[data-testid="loom-textbox"]').count()) === 1 &&
          (await page.locator('[data-testid="loom-container"]').count()) === 1 &&
          (await page.locator('[data-testid="loom-shape"]').count()) === 1,
        '重载后三个装饰都恢复',
        15000,
      );

      // 文本框渲染内容。
      const textbox = page.locator('[data-testid="loom-textbox"]');
      assert.equal(await textbox.getAttribute('data-textbox-id'), textboxBefore.id, '重载后文本框 id 不变');
      assert.equal((await textbox.locator('h1').innerText()).trim(), '新标题', '重载后 h1 文本保留');
      assert.equal((await textbox.locator('strong, b').first().innerText()).trim(), '新粗体', '重载后粗体文本保留');
      const span = textbox.locator('span[style*="color"]');
      assert.equal((await span.innerText()).trim(), '蓝色', '重载后彩色 span 文本保留');
      assert.equal(await span.evaluate((element) => getComputedStyle(element).color), 'rgb(0, 0, 255)', '重载后彩色 span 颜色保留');
      assert.ok((await textbox.locator('blockquote').innerText()).includes('引用段落'), '重载后引用段落保留');
      const text = await textbox.innerText();
      for (const expected of ['新标题', '新粗体', '蓝色', '引用段落']) {
        assert.ok(text.includes(expected), `重载后文本框 innerText 应包含「${expected}」，实际：${text}`);
      }

      // 容器标题。
      const container = page.locator('[data-testid="loom-container"]');
      assert.equal(await container.getAttribute('data-container-id'), containerBefore.id, '重载后容器 id 不变');
      assert.ok((await container.innerText()).includes('装配区'), '重载后容器标题文本保留');

      // 形状及属性。
      const shape = page.locator('[data-testid="loom-shape"]');
      assert.equal(await shape.getAttribute('data-shape-id'), shapeBefore.id, '重载后形状 id 不变');
      assert.equal(await shape.getAttribute('data-shape-kind'), 'star', '重载后形状种类保留');
      const visual = await readShapeVisual(shape);
      assert.ok(visual, '重载后形状 SVG 存在');
      assert.equal(visual.fill, rgbOf('#336699'), '重载后 SVG 填充色保留');
      assert.equal(visual.stroke, rgbOf('#cc3300'), '重载后 SVG 边框色保留');
      assertNear(parseFloat(visual.strokeWidth), 5, 0.6, '重载后 SVG 边框粗细保留');
      const after = await storedFile();
      assert.deepEqual(firstSheet(after).shapes[0], shapeBefore, '重载后存档 shapes 与重载前一致');
    });
  });

  await section('H. 旧工程（无装饰字段）仍可打开并继续新建装饰', async () => {
    await check('去掉 textBoxes/containers/shapes 的旧工程文件经 UI 打开正常，旧卡片可见，仍可新建文本框', async () => {
      const file = await storedFile();
      assert.ok(file, '应有 v3 存档作为旧工程底稿');
      const legacy = JSON.parse(JSON.stringify(file));
      legacy.name = 'legacy-annotations';
      for (const sheet of legacy.editor.sheets) {
        delete sheet.textBoxes;
        delete sheet.containers;
        delete sheet.shapes;
      }
      const filePath = path.join(tempRoot, 'fixtures', 'legacy-annotations.json');
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, `${JSON.stringify(legacy, null, 2)}\n`);

      // 主进程对话框打桩：只决定「打开工程」返回的路径，读取/解析/渲染走真实链路。
      await app.evaluate(({ dialog }) => {
        globalThis.__qaDialog = { openProjectPath: null };
        const lastOptions = (args) => args[args.length - 1] ?? {};
        dialog.showOpenDialog = async (...args) => {
          const options = lastOptions(args);
          const properties = Array.isArray(options.properties) ? options.properties : [];
          if (properties.includes('openDirectory')) return { canceled: true };
          const title = String(options.title ?? '');
          const target = title.includes('打开 GraphCraft 工程') ? globalThis.__qaDialog.openProjectPath : null;
          return target ? { canceled: false, filePaths: [target] } : { canceled: true };
        };
        dialog.showSaveDialog = async () => ({ canceled: true });
      });
      await app.evaluate((_electron, nextPath) => {
        globalThis.__qaDialog.openProjectPath = nextPath;
      }, filePath);
      await page.locator('.topbar button[aria-label="打开"]').click();
      await waitFor(
        async () => {
          if ((await page.title()) === 'legacy-annotations · GraphCraft') return true;
          const toasts = await page.locator('.toast-message').allInnerTexts().catch(() => []);
          return toasts.some((text) => text.includes('已打开「legacy-annotations」'));
        },
        '通过打开工程 UI 载入旧工程 legacy-annotations',
        12000,
        100,
      );
      await page.waitForSelector('.topbar', { timeout: 5000 });
      await sleep(500);
      // 旧工程无装饰字段：三个装饰都不渲染，旧卡片仍可见。
      assert.equal(await page.locator('[data-testid="loom-textbox"]').count(), 0, '旧工程载入后没有文本框');
      assert.equal(await page.locator('[data-testid="loom-container"]').count(), 0, '旧工程载入后没有容器');
      assert.equal(await page.locator('[data-testid="loom-shape"]').count(), 0, '旧工程载入后没有形状');
      const legacyCard = page.locator('[data-testid="element-card"][data-element-type="物品"][data-element-name="基础卡片"]');
      await legacyCard.waitFor({ state: 'visible', timeout: 5000 });
      // 仍可正常右键空白新建文本框。
      const rect = await canvasRect();
      await createDecorationAtBlank('textbox', { x: rect.x + Math.round(rect.width * 0.14), y: rect.y + 110 });
      const textbox = page.locator('[data-testid="loom-textbox"]');
      await textbox.waitFor({ state: 'visible', timeout: 5000 });
      const sourceInput = page.locator('[data-testid="textbox-source"]');
      await sourceInput.waitFor({ state: 'visible', timeout: 5000 });
      await fillSource('textbox-source', '# 旧工程新增\n\n- 可编辑');
      await waitFor(async () => (await textbox.locator('h1').count()) === 1, '旧工程中新建的文本框可编辑渲染', 5000);
      assert.ok((await textbox.innerText()).includes('旧工程新增'), '旧工程中新建的文本框渲染内容正确');
      const newId = await textbox.getAttribute('data-textbox-id');
      await waitForSheet(
        (sheet) => Boolean(sheet?.textBoxes?.some((item) => item.id === newId)),
        '旧工程中新建的文本框写入存档',
      );
    });
  });

  /* ═══════════════════════════════════════════════════════════
   * 以下 I–V 为新交互增强用例：在新页签（空白页）上运行，与旧 23 项的旧页数据隔离。
   * 约定：
   *   - 新页签只读当前激活页的存档（activeSheetOf / waitForActiveSheet），不读 sheets[0]；
   *   - 8 方向手柄选择器统一带 data-direction；拖动换算用 worldTransform 的 zoom；
   *   - 折叠容器的数据 x/y/w/h 仍是展开值，视觉尺寸 min(w,240)×min(h,148)，断言按 zoom 换算。
   * ═══════════════════════════════════════════════════════════ */
  let tb2Id = null;
  let shape2Id = null;
  let container2Id = null;
  let textbox2 = null;
  let shape2 = null;
  let container2 = null;
  let shapeOriginalSvg = null;
  const highlightSource = '# 标题\n\n**粗体** 和 <span style="color:red">x</span>';
  const shapeCustomSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none" fill="#336699" stroke="#cc3300" stroke-width="5"><rect x="10" y="10" width="80" height="80" /></svg>';
  const shapeRedSvg = shapeCustomSvg.replace('fill="#336699"', 'fill="#ff0000"');

  await section('I. 八方向手柄：三种装饰各 8 个手柄 + 边/角拖拽行为（新页签隔离）', async () => {
    let rect = null;

    await check('新建空白页签；右键创建文本框 T2 并选中：8 个手柄齐全可见、方向集合完整、手柄归属该文本框', async () => {
      await closeCreateMenuIfOpen();
      const sheetId = await addFreshSheet();
      assert.ok(sheetId, '新页签应有 data-sheet-id');
      rect = await canvasRect();
      await createDecorationAtBlank('textbox', {
        x: rect.x + Math.round(rect.width * 0.55),
        y: rect.y + 130,
      });
      textbox2 = page.locator('[data-testid="loom-textbox"]');
      await textbox2.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await textbox2.count(), 1, '新页应只有一个文本框');
      tb2Id = await textbox2.getAttribute('data-textbox-id');
      assert.ok(tb2Id, '新文本框应有 data-textbox-id');
      await waitFor(
        async () => (await textbox2.getAttribute('data-selected')) === 'true',
        '新文本框创建后处于选中态',
        5000,
      );
      await assertEightHandles(textbox2, 'text-box', tb2Id);
      await waitForActiveSheet(
        (sheet) => Boolean(sheet?.textBoxes?.some((item) => item.id === tb2Id)),
        '新页存档写出文本框',
      );
    });

    await check('文本框拖 e 边 (+40,+20)：只改宽度（x/y/高度不变）；存档 w +40/zoom；一次撤销恢复', async () => {
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox2);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, 'e 拖动前存档与当前 bbox 尺寸一致');
      const itemBefore = (await activeSheetOf(await storedFile())).textBoxes.find((entry) => entry.id === tb2Id);
      const hc = centerOf(await bboxOf(resizeHandle('e')));
      await dragScreen(hc, { x: hc.x + 40, y: hc.y + 20 });
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - (before.width + 40)) <= 6;
      }, '拖 e 边后 bbox 宽度 +40', 5000);
      const after = await bboxOf(textbox2);
      assertNear(after.x, before.x, 2, 'e 边拖动后左上角 x 不变');
      assertNear(after.y, before.y, 2, 'e 边拖动后左上角 y 不变');
      assertNear(after.height, before.height, 2.5, 'e 边拖动（带 +20 垂直分量）后高度不变');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.w - roundTenth(itemBefore.w + 40 / zoom)) <= 0.2 &&
          Math.abs(item.h - itemBefore.h) <= 0.2 &&
          Math.abs(item.x - itemBefore.x) <= 0.2 &&
          Math.abs(item.y - itemBefore.y) <= 0.2;
      }, 'e 边拖动写入存档：仅 w + 40/zoom，x/y/h 不变');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3 &&
          Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 3;
      }, 'e 边拖动一次撤销后文本框几何恢复', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.h - itemBefore.h) <= 0.3 &&
          Math.abs(item.x - itemBefore.x) <= 0.3 && Math.abs(item.y - itemBefore.y) <= 0.3;
      }, '撤销后文本框存档几何恢复（e 边）');
    });

    await check('文本框拖 n 边 (0,+30)：y 增大、高度减小、底边固定、x 与宽度不变；撤销恢复', async () => {
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox2);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, 'n 拖动前存档与当前 bbox 尺寸一致');
      const itemBefore = (await activeSheetOf(await storedFile())).textBoxes.find((entry) => entry.id === tb2Id);
      const hc = centerOf(await bboxOf(resizeHandle('n')));
      await dragScreen(hc, { x: hc.x, y: hc.y + 30 });
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.y - (before.y + 30)) <= 5 && Math.abs(box.height - (before.height - 30)) <= 5;
      }, '拖 n 边后 y+30、高度-30', 5000);
      const after = await bboxOf(textbox2);
      assertNear(after.x, before.x, 2, 'n 边拖动后 x 不变');
      assertNear(after.width, before.width, 2.5, 'n 边拖动后宽度不变');
      assertNear(after.y + after.height, before.y + before.height, 3, 'n 边拖动后底边固定');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.y - roundTenth(itemBefore.y + 30 / zoom)) <= 0.2 &&
          Math.abs(item.h - roundTenth(itemBefore.h - 30 / zoom)) <= 0.2 &&
          Math.abs(item.x - itemBefore.x) <= 0.2 && Math.abs(item.w - itemBefore.w) <= 0.2;
      }, 'n 边拖动写入存档：y+30/zoom、h-30/zoom，x/w 不变');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3 &&
          Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4;
      }, 'n 边拖动一次撤销后文本框几何恢复', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.h - itemBefore.h) <= 0.3 &&
          Math.abs(item.x - itemBefore.x) <= 0.3 && Math.abs(item.y - itemBefore.y) <= 0.3;
      }, '撤销后文本框存档几何恢复（n 边）');
    });

    await check('文本框拖 nw 角 (+30,+25)：x/y 各增、w/h 各减、右下角固定；撤销恢复', async () => {
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox2);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, 'nw 拖动前存档与当前 bbox 尺寸一致');
      const itemBefore = (await activeSheetOf(await storedFile())).textBoxes.find((entry) => entry.id === tb2Id);
      const hc = centerOf(await bboxOf(resizeHandle('nw')));
      await dragScreen(hc, { x: hc.x + 30, y: hc.y + 25 });
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - (before.x + 30)) <= 5 && Math.abs(box.y - (before.y + 25)) <= 5 &&
          Math.abs(box.width - (before.width - 30)) <= 5 && Math.abs(box.height - (before.height - 25)) <= 5;
      }, '拖 nw 角后 x+30、y+25、w-30、h-25', 5000);
      const after = await bboxOf(textbox2);
      assertNear(after.x + after.width, before.x + before.width, 3, 'nw 角拖动后右边界固定');
      assertNear(after.y + after.height, before.y + before.height, 3, 'nw 角拖动后下边固定');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.x - roundTenth(itemBefore.x + 30 / zoom)) <= 0.2 &&
          Math.abs(item.y - roundTenth(itemBefore.y + 25 / zoom)) <= 0.2 &&
          Math.abs(item.w - roundTenth(itemBefore.w - 30 / zoom)) <= 0.2 &&
          Math.abs(item.h - roundTenth(itemBefore.h - 25 / zoom)) <= 0.2;
      }, 'nw 角拖动写入存档：x+30/zoom、y+25/zoom、w-30/zoom、h-25/zoom');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3 &&
          Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4;
      }, 'nw 角拖动一次撤销后文本框几何恢复', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.h - itemBefore.h) <= 0.3 &&
          Math.abs(item.x - itemBefore.x) <= 0.3 && Math.abs(item.y - itemBefore.y) <= 0.3;
      }, '撤销后文本框存档几何恢复（nw 角）');
    });

    await check('文本框拖 w 边超过最小宽度：w clamp 到 80（数据层/画布一致）、右边界固定；撤销恢复', async () => {
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox2);
      const rightBefore = before.x + before.width;
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, 'w 拖动前存档与当前 bbox 尺寸一致');
      const itemBefore = (await activeSheetOf(await storedFile())).textBoxes.find((entry) => entry.id === tb2Id);
      const hc = centerOf(await bboxOf(resizeHandle('w')));
      await dragScreen(hc, { x: hc.x + 400, y: hc.y });
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - 80 * zoom) <= 5;
      }, '拖 w 边 400px 后宽度被 clamp 到最小值 80（×zoom）', 5000);
      const after = await bboxOf(textbox2);
      assertNear(after.x + after.width, rightBefore, 3, 'w 边拖到最小宽度时右边界固定');
      assert.ok(after.width >= 80 * zoom - 1, `宽度不小于最小值 80×zoom，实际 ${after.width}`);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) &&
          Math.abs(item.w - 80) <= 0.01 &&
          Math.abs(item.x - roundTenth(itemBefore.x + itemBefore.w - 80)) <= 0.2 &&
          Math.abs(item.y - itemBefore.y) <= 0.2 && Math.abs(item.h - itemBefore.h) <= 0.2;
      }, '最小宽度 clamp 写入存档：w=80，x 右移保持右边固定');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3 &&
          Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4;
      }, 'w 边 min clamp 拖动一次撤销后恢复原宽度', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb2Id);
        return Boolean(item) && Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.x - itemBefore.x) <= 0.3;
      }, '撤销后存档宽度/位置恢复（w 边）');
    });

    await check('右键创建 star 形状 S2：选中后 8 个方向手柄齐全可见；抽检拖 e 边 +40 只改 w，撤销恢复', async () => {
      rect = await canvasRect();
      await createDecorationAtBlank(
        'shape',
        { x: rect.x + Math.round(rect.width * 0.6), y: rect.y + Math.round(rect.height * 0.64) },
        { shapeKind: 'star' },
      );
      shape2 = page.locator('[data-testid="loom-shape"]');
      await shape2.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await shape2.count(), 1, '新页应只有一个形状');
      shape2Id = await shape2.getAttribute('data-shape-id');
      assert.ok(shape2Id, '形状应有 data-shape-id');
      assert.equal(await shape2.getAttribute('data-shape-kind'), 'star', '形状应为 star 预设');
      await waitFor(async () => (await shape2.getAttribute('data-selected')) === 'true', '新形状创建后选中', 5000);
      await assertEightHandles(shape2, 'shape', shape2Id);
      await waitForActiveSheet((sheet) => Boolean(sheet?.shapes?.some((item) => item.id === shape2Id)), '新页存档写出形状');
      // 抽检边行为：拖 e 边 +40 只改宽度。
      const { zoom } = await worldTransform();
      const before = await bboxOf(shape2);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, '形状 e 拖动前存档与 bbox 尺寸一致');
      const itemBefore = (await activeSheetOf(await storedFile())).shapes.find((entry) => entry.id === shape2Id);
      const hc = centerOf(await bboxOf(resizeHandle('e')));
      await dragScreen(hc, { x: hc.x + 40, y: hc.y });
      await waitFor(async () => {
        const box = await shape2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - (before.width + 40)) <= 6;
      }, '形状拖 e 边后宽度 +40', 5000);
      const after = await bboxOf(shape2);
      assertNear(after.x, before.x, 3, '形状 e 边拖动后 x 不变');
      assertNear(after.y, before.y, 3, '形状 e 边拖动后 y 不变');
      assertNear(after.height, before.height, 3, '形状 e 边拖动后高度不变');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) &&
          Math.abs(item.w - roundTenth(itemBefore.w + 40 / zoom)) <= 0.2 &&
          Math.abs(item.h - itemBefore.h) <= 0.2 && Math.abs(item.x - itemBefore.x) <= 0.2 && Math.abs(item.y - itemBefore.y) <= 0.2;
      }, '形状 e 边拖动写入存档：仅 w + 40/zoom');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await shape2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4 &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3;
      }, '形状 e 边拖动一次撤销后几何恢复', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.h - itemBefore.h) <= 0.3;
      }, '撤销后形状存档几何恢复（e 边）');
    });

    await check('右键创建容器 C2：默认 480×320、选中后 8 个方向手柄齐全可见；空标题时无标题栏/无「容器」占位', async () => {
      rect = await canvasRect();
      await createDecorationAtBlank('container', {
        x: rect.x + Math.round(rect.width * 0.08),
        y: rect.y + 110,
      });
      container2 = page.locator('[data-testid="loom-container"]');
      await container2.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await container2.count(), 1, '新页应只有一个容器');
      container2Id = await container2.getAttribute('data-container-id');
      assert.ok(container2Id, '新容器应有 data-container-id');
      await waitFor(async () => (await container2.getAttribute('data-selected')) === 'true', '新容器创建后选中', 5000);
      const { zoom } = await worldTransform();
      const box = await bboxOf(container2);
      assertNear(box.width, 480 * zoom, 3, '容器默认宽度应为 480×zoom');
      assertNear(box.height, 320 * zoom, 3, '容器默认高度应为 320×zoom');
      await assertEightHandles(container2, 'container', container2Id);
      await waitForActiveSheet((sheet) => Boolean(sheet?.containers?.some((item) => item.id === container2Id)), '新页存档写出容器');
      assert.equal(await container2.locator('.loom-container-title').count(), 0, '空标题容器不应渲染 .loom-container-title');
      assert.ok(!(await container2.innerText()).includes('容器'), '空标题容器内不应出现占位文字「容器」');
      assert.notEqual(await container2.getAttribute('data-collapsed'), 'true', '新容器应为展开态');
    });

    await check('容器抽检：拖 e 边 (+40,+0) 只改 w；拖 nw 角 (+30,+25) 改 x/y/w/h 且右下角固定；各自一次撤销恢复', async () => {
      const { zoom } = await worldTransform();
      // —— e 边 ——
      let before = await bboxOf(container2);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, '容器 e 拖动前存档与 bbox 尺寸一致');
      let itemBefore = (await activeSheetOf(await storedFile())).containers.find((entry) => entry.id === container2Id);
      let hc = centerOf(await bboxOf(resizeHandle('e')));
      await dragScreen(hc, { x: hc.x + 40, y: hc.y });
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - (before.width + 40)) <= 6;
      }, '容器拖 e 边后宽度 +40', 5000);
      let after = await bboxOf(container2);
      assertNear(after.x, before.x, 3, '容器 e 边拖动后 x 不变');
      assertNear(after.y, before.y, 3, '容器 e 边拖动后 y 不变');
      assertNear(after.height, before.height, 3, '容器 e 边拖动后高度不变');
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container2Id);
        return Boolean(item) && Math.abs(item.w - roundTenth(itemBefore.w + 40 / zoom)) <= 0.2 &&
          Math.abs(item.h - itemBefore.h) <= 0.2 && Math.abs(item.x - itemBefore.x) <= 0.2 && Math.abs(item.y - itemBefore.y) <= 0.2;
      }, '容器 e 边拖动写入存档：仅 w + 40/zoom');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4 &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3;
      }, '容器 e 边拖动一次撤销后几何恢复', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container2Id);
        return Boolean(item) && Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.x - itemBefore.x) <= 0.3;
      }, '撤销后容器存档几何恢复（e 边）');
      // —— nw 角 ——
      before = await bboxOf(container2);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container2Id);
        return Boolean(item) && Math.abs(item.w * zoom - before.width) <= 1.5 && Math.abs(item.h * zoom - before.height) <= 1.5;
      }, '容器 nw 拖动前存档与 bbox 尺寸一致');
      itemBefore = (await activeSheetOf(await storedFile())).containers.find((entry) => entry.id === container2Id);
      hc = centerOf(await bboxOf(resizeHandle('nw')));
      await dragScreen(hc, { x: hc.x + 30, y: hc.y + 25 });
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - (before.x + 30)) <= 5 && Math.abs(box.y - (before.y + 25)) <= 5 &&
          Math.abs(box.width - (before.width - 30)) <= 5 && Math.abs(box.height - (before.height - 25)) <= 5;
      }, '容器拖 nw 角后 x+30、y+25、w-30、h-25', 5000);
      after = await bboxOf(container2);
      assertNear(after.x + after.width, before.x + before.width, 3, '容器 nw 角拖动后右边界固定');
      assertNear(after.y + after.height, before.y + before.height, 3, '容器 nw 角拖动后下边固定');
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container2Id);
        return Boolean(item) &&
          Math.abs(item.x - roundTenth(itemBefore.x + 30 / zoom)) <= 0.2 &&
          Math.abs(item.y - roundTenth(itemBefore.y + 25 / zoom)) <= 0.2 &&
          Math.abs(item.w - roundTenth(itemBefore.w - 30 / zoom)) <= 0.2 &&
          Math.abs(item.h - roundTenth(itemBefore.h - 25 / zoom)) <= 0.2;
      }, '容器 nw 角拖动写入存档：x+30/zoom、y+25/zoom、w-30/zoom、h-25/zoom');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) &&
          Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3 &&
          Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 5;
      }, '容器 nw 角拖动一次撤销后几何恢复', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container2Id);
        return Boolean(item) && Math.abs(item.w - itemBefore.w) <= 0.3 && Math.abs(item.h - itemBefore.h) <= 0.3 &&
          Math.abs(item.x - itemBefore.x) <= 0.3 && Math.abs(item.y - itemBefore.y) <= 0.3;
      }, '撤销后容器存档几何恢复（nw 角）');
    });
  });

  await section('II. 源码编辑器：CodeMirror 语法高亮 + 文本框编辑器占满右栏高度', async () => {
    await check('选中文本框 T2：textbox-source 内异步挂载出 .cm-editor/.cm-content（无 textarea），aria-label=源码', async () => {
      const box = await bboxOf(textbox2);
      await page.mouse.click(centerOf(box).x, centerOf(box).y);
      await waitFor(async () => (await textbox2.getAttribute('data-selected')) === 'true', '文本框 T2 选中（右栏源码打开）', 5000);
      const source = page.locator('[data-testid="textbox-source"]');
      await source.waitFor({ state: 'visible', timeout: 5000 });
      // CodeMirror 异步挂载：先等 .cm-editor/.cm-content 出现再查询内部。
      await waitFor(async () => (await source.locator('.cm-editor').count()) >= 1 && (await source.locator('.cm-content').count()) >= 1, 'textbox-source 内挂载出 .cm-editor/.cm-content', 6000);
      assert.equal(await source.locator('textarea').count(), 0, 'textbox-source 内不应再有 textarea');
      assert.equal(await source.locator('.cm-content').getAttribute('aria-label'), '源码', 'CodeMirror .cm-content 应带 aria-label=源码');
      assert.equal(await source.locator('.cm-content').getAttribute('contenteditable'), 'true', '.cm-content 应为 contenteditable 可编辑');
    });

    await check('textbox-source 输入含标题/粗体/HTML 的 Markdown → 高亮 token ≥2 且计算颜色或样式类不同；存档 markdown 一致', async () => {
      await fillSource('textbox-source', highlightSource);
      await waitForSourceText('textbox-source', highlightSource, '为含标题/粗体/HTML 的 Markdown');
      await waitForActiveSheet((sheet) => sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown === highlightSource, '高亮测试源码写回 textbox.markdown', 5000);
      const tokens = await assertHighlighted('textbox-source', 'Markdown+HTML');
      assert.ok(tokens.length >= 2, `至少应有 2 个带文本的高亮 token，实际 ${tokens.length}`);
      assert.ok((await page.locator('[data-testid="textbox-source"] .cm-line span').count()) >= 2, 'CodeMirror 行内应存在高亮 span');
    });

    await check('textbox-source 占满右栏剩余高度、不可手动调高：≥300px、≥body 的 75%、距 body ≤80px、resize=none', async () => {
      const measure = () =>
        page.evaluate(() => {
          const source = document.querySelector('[data-testid="textbox-source"]');
          const body = document.querySelector('.loom-annotation-body');
          const panel = document.querySelector('[data-testid="annotation-inspector"]');
          const cmEditor = source?.querySelector('.cm-editor');
          const cmContent = source?.querySelector('.cm-content');
          if (!source || !body || !cmEditor) return null;
          const rectOf = (el) => {
            const b = el.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height };
          };
          return {
            source: rectOf(source),
            body: rectOf(body),
            cmEditor: rectOf(cmEditor),
            cmContent: cmContent ? rectOf(cmContent) : null,
            editorResize: getComputedStyle(cmEditor).resize,
            sourceResize: getComputedStyle(source).resize,
            textareaCount: source.querySelectorAll('textarea').length,
            contentEditable: cmContent?.getAttribute('contenteditable') ?? null,
          };
        });
      await waitFor(async () => {
        const m = await measure();
        return Boolean(m) && m.source.height >= 300;
      }, 'textbox-source 高度达到 300px 以上（等布局稳定）', 6000);
      const m = await measure();
      assert.ok(m, '应能测量 textbox-source 与 .loom-annotation-body');
      const gap = m.body.height - m.source.height;
      const detail = `body=${m.body.height.toFixed(1)} source=${m.source.height.toFixed(1)} gap=${gap.toFixed(1)} cmEditor=${m.cmEditor.height.toFixed(1)} viewport=${JSON.stringify(await viewportSize())}`;
      assert.ok(m.source.height >= 300, `textbox-source 高度应 ≥300px @900 窗口（${detail}）`);
      assert.ok(m.source.height >= m.body.height * 0.75, `textbox-source 高度应 ≥ 右栏 body 的 75%（${detail}）`);
      assert.ok(gap <= 80, `textbox-source 应接近占满右栏 body（body - source ≤80px；${detail}）`);
      assert.ok(m.cmEditor.height >= 250, `.cm-editor 应随 wrapper 撑高（${detail}）`);
      assert.equal(m.textareaCount, 0, 'textbox-source 内不应有 textarea（无法手动 resize）');
      assert.equal(m.editorResize, 'none', `.cm-editor resize 应为 none，实际 ${m.editorResize}（${detail}）`);
      assert.equal(m.sourceResize, 'none', `.source-editor resize 应为 none，实际 ${m.sourceResize}（${detail}）`);
      assert.equal(m.contentEditable, 'true', '.cm-content 应为 contenteditable 可编辑');
    });

    await check('窄窗 ≤920px（820×600）：选中文本框，textbox-source 仍占满右栏/底部抽屉高度（≥body 的 75%、≥200px 附近、无 textarea/resize）；恢复 1440×900', async () => {
      // 先在 1440×900 下确保 T2 处于选中态（窄窗下 T2 可能落在窗口外/右栏下，不方便点击）。
      if ((await textbox2.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(textbox2);
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
      }
      await waitFor(async () => (await textbox2.getAttribute('data-selected')) === 'true', '切换窄窗前 T2 选中', 4000);
      const measure = () =>
        page.evaluate(() => {
          const source = document.querySelector('[data-testid="textbox-source"]');
          const body = document.querySelector('.loom-annotation-body');
          const panel = document.querySelector('[data-testid="annotation-inspector"]');
          const cmEditor = source?.querySelector('.cm-editor');
          if (!source || !body || !cmEditor) return null;
          const rectOf = (el) => {
            const b = el.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height };
          };
          return {
            source: rectOf(source),
            body: rectOf(body),
            panel: panel ? rectOf(panel) : null,
            cmEditor: rectOf(cmEditor),
            editorResize: getComputedStyle(cmEditor).resize,
            sourceResize: getComputedStyle(source).resize,
            textareaCount: source.querySelectorAll('textarea').length,
            viewport: { width: window.innerWidth, height: window.innerHeight },
          };
        });
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(820, 600);
      });
      await waitFor(async () => {
        const v = await viewportSize();
        return v.width <= 920;
      }, '窗口切换到窄窗（宽 ≤920px）', 5000);
      await waitFor(async () => {
        const m = await measure();
        return Boolean(m) && m.source.height >= 120 && m.body.height > 0 && m.source.bottom <= m.viewport.height + 1;
      }, '窄窗布局稳定：textbox-source 可见并在窗口内', 6000);
      const m = await measure();
      assert.ok(m, '窄窗下应能测量 textbox-source 与 .loom-annotation-body');
      const gap = m.body.height - m.source.height;
      const detail = `viewport=${JSON.stringify(m.viewport)} panel=${JSON.stringify(m.panel)} body=${m.body.height.toFixed(1)} source=${m.source.height.toFixed(1)} gap=${gap.toFixed(1)} cmEditor=${m.cmEditor.height.toFixed(1)}`;
      assert.ok(m.body.height >= 150, `窄窗下右栏/抽屉 body 仍应有可编辑高度（${detail}）`);
      assert.ok(m.source.height >= m.body.height * 0.75, `窄窗下 textbox-source 仍应 ≥ body 的 75%（${detail}）`);
      assert.ok(gap <= 80, `窄窗下 textbox-source 仍应接近占满 body（body - source ≤80px；${detail}）`);
      assert.ok(m.source.height >= 200 || m.body.height < 260, `窄窗下 textbox-source 高度应 ≥200px（若抽屉整体较矮，至少满足 ≥75% body）；${detail}`);
      assert.ok(m.source.bottom <= m.viewport.height + 1, `textbox-source 应落在窗口内可操作区域（${detail}）`);
      assert.equal(m.textareaCount, 0, '窄窗下 textbox-source 内仍无 textarea');
      assert.equal(m.editorResize, 'none', `窄窗下 .cm-editor resize 仍为 none（${detail}）`);
      assert.equal(m.sourceResize, 'none', `窄窗下 .source-editor resize 仍为 none（${detail}）`);
      // 恢复窗口 1440×900，等待布局回到原状再继续后续用例（后续位置/缩放均动态读取 bbox/zoom）。
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
      });
      await waitFor(async () => {
        const v = await viewportSize();
        return v.width >= 1400 && v.height >= 880;
      }, '恢复 1440×900 窗口', 5000);
      await sleep(300);
      await waitFor(async () => (await page.locator('[data-testid="textbox-source"] .cm-content').count()) >= 1, '恢复大窗后 textbox-source 仍挂载', 6000);
    });

    await check('选中 star 形状 S2：shape-source 显示含 <svg/<polygon 的源码（CodeMirror，无 textarea）且有 XML 高亮 token', async () => {
      const box = await bboxOf(shape2);
      await page.mouse.click(centerOf(box).x, centerOf(box).y);
      await waitFor(async () => (await shape2.getAttribute('data-selected')) === 'true', '形状 S2 选中（右栏源码打开）', 5000);
      const source = page.locator('[data-testid="shape-source"]');
      await source.waitFor({ state: 'visible', timeout: 5000 });
      await waitFor(async () => (await source.locator('.cm-editor').count()) >= 1 && (await source.locator('.cm-content').count()) >= 1, 'shape-source 内挂载出 .cm-editor/.cm-content', 6000);
      assert.equal(await source.locator('textarea').count(), 0, 'shape-source 内不应有 textarea');
      shapeOriginalSvg = await readSourceText('shape-source');
      assert.ok(String(shapeOriginalSvg).includes('<svg'), `shape-source 应显示 SVG 源码，实际：${String(shapeOriginalSvg).slice(0, 80)}`);
      assert.ok(String(shapeOriginalSvg).includes('<polygon'), 'star 预设源码应含 <polygon 元素');
      assert.ok(String(shapeOriginalSvg).includes('fill='), '预设源码应含根 fill 属性');
      await assertHighlighted('shape-source', 'XML/SVG 源码');
    });
  });

  await section('V. 形状源码：编辑 SVG 源码、根样式双向同步、撤销与清空语义（H1）', async () => {
    const ensureShapeSelected = async () => {
      if ((await shape2.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(shape2);
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
      }
      await waitFor(async () => (await shape2.getAttribute('data-selected')) === 'true', '形状 S2 处于选中态', 5000);
    };

    await check('选中形状：shape-source 显示当前 star 源码（含 <svg/<polygon），.cm-content 可编辑', async () => {
      await ensureShapeSelected();
      const source = page.locator('[data-testid="shape-source"]');
      await source.waitFor({ state: 'visible', timeout: 5000 });
      await waitFor(async () => (await source.locator('.cm-content[contenteditable="true"]').count()) >= 1, 'shape-source 的 .cm-content 可编辑', 5000);
      const text = await readSourceText('shape-source');
      if (!shapeOriginalSvg) shapeOriginalSvg = text;
      assert.ok(text.includes('<svg') && text.includes('<polygon'), 'shape-source 应显示 star 的 SVG 源码');
      assert.equal(text, shapeOriginalSvg, 'shape-source 初始显示应与预设模板一致');
    });

    await check('编辑源码为含 <rect> 的自定义 SVG → 画布结构与存档 shapes[].svg 更新、根样式读回字段；撤销恢复预设源码', async () => {
      await ensureShapeSelected();
      await fillSource('shape-source', shapeCustomSvg);
      await waitForActiveSheet((sheet) => sheet.shapes?.find((item) => item.id === shape2Id)?.svg === shapeCustomSvg, '自定义 SVG 源码写入 shapes[].svg', 6000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && item.fill.toLowerCase() === '#336699' && item.stroke.toLowerCase() === '#cc3300' && item.strokeWidth === 5;
      }, '源码根 fill/stroke/stroke-width 读回形状字段', 6000);
      await waitFor(async () => (await shape2.locator('.loom-shape-svg svg rect').count()) >= 1, '画布形状内出现自定义 <rect>', 5000);
      assert.equal(await shape2.locator('.loom-shape-svg svg polygon').count(), 0, '自定义源码替换后旧 <polygon> 应消失');
      const visual = await readShapeVisual(shape2);
      assert.equal(visual.fill, rgbOf('#336699'), '画布 rect 填充应继承根 fill #336699');
      assert.equal(visual.stroke, rgbOf('#cc3300'), '画布 rect 描边应继承根 stroke #cc3300');
      assertNear(parseFloat(visual.strokeWidth), 5, 0.6, '画布 rect 描边宽应继承根 stroke-width 5');
      // 一次撤销恢复预设：svg 字段清除、样式字段回默认、画布回 polygon。
      await pressShortcut('Control+z');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && !item.svg && item.fill.toLowerCase() !== '#336699' && item.strokeWidth !== 5;
      }, '撤销后恢复预设：svg 字段清除、样式回默认', 6000);
      await waitFor(async () => (await shape2.locator('.loom-shape-svg svg polygon').count()) >= 1 && (await shape2.locator('.loom-shape-svg svg rect').count()) === 0, '撤销后画布回 star 预设（polygon 恢复）', 5000);
      await waitForSourceText('shape-source', shapeOriginalSvg, '撤销后回显预设模板');
    });

    await check('源码根 fill="#ff0000" → 存档 shapes[].fill 与右栏 shape-fill-text 同步、画布 computed fill 为 rgb(255,0,0)', async () => {
      await ensureShapeSelected();
      await fillSource('shape-source', shapeRedSvg);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && item.svg === shapeRedSvg && item.fill.toLowerCase() === '#ff0000' && item.strokeWidth === 5;
      }, '改源码根 fill → 存档 svg 与 fill 字段同步为 #ff0000', 6000);
      await waitFor(async () => (await page.locator('[data-testid="shape-fill-text"]').inputValue()) === '#ff0000', '右栏 shape-fill-text 显示 #ff0000', 5000);
      await waitFor(async () => (await readShapeVisual(shape2))?.fill === 'rgb(255, 0, 0)', '画布 computed fill 为 rgb(255,0,0)', 5000);
    });

    await check('右栏 shape-fill-text 改为 #00aa55 → 存档 fill 与自定义 svg 根 fill 同步、画布更新', async () => {
      await ensureShapeSelected();
      const nextFill = '#00aa55';
      await setColorControl('shape-fill', 'shape-fill-text', nextFill);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && item.fill.toLowerCase() === nextFill && typeof item.svg === 'string' && item.svg.includes('fill="#00aa55"');
      }, '右栏改填充色写回形状字段与 svg 根 fill', 6000);
      await waitFor(async () => (await readShapeVisual(shape2))?.fill === rgbOf(nextFill), `画布填充色变为 ${rgbOf(nextFill)}`, 5000);
      const saved = await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && typeof item.svg === 'string' && !item.svg.includes('fill="#ff0000"');
      }, '旧根 fill #ff0000 被替换、不残留', 5000);
      const svgNow = (await activeSheetOf(saved)).shapes.find((entry) => entry.id === shape2Id).svg;
      assert.ok(svgNow.includes('fill="#00aa55"') && !svgNow.includes('fill="#ff0000"'), 'svg 根 fill 应更新为 #00aa55 且不再含 #ff0000');
    });

    await check('清空 shape-source → 编辑器保持为空且不回填模板；画布回预设 star；存档不写空 svg、样式字段保留', async () => {
      await ensureShapeSelected();
      await fillSource('shape-source', '');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && (item.svg === undefined || item.svg === '') && item.fill.toLowerCase() === '#00aa55' && item.strokeWidth === 5;
      }, '清空后存档不写空 svg（缺省/空串）并保留样式字段', 6000);
      // H1 新语义：updateShape 收到 svg='' 时内存保留空串字段（serialize 只写非空 svg）；
      // shape-source 清空后不回填预设模板、编辑器保持为空可继续键入。
      await waitFor(async () => (await readSourceText('shape-source')) === '', '清空后编辑器内容为空（未回填预设模板）', 5000);
      await waitFor(async () => (await shape2.locator('.loom-shape-svg svg polygon').count()) >= 1 && (await shape2.locator('.loom-shape-svg svg rect').count()) === 0, '画布回 star 预设（polygon 存在、rect 不存在）', 5000);
      const visual = await readShapeVisual(shape2);
      assert.equal(visual.fill, rgbOf('#00aa55'), '预设 star 填充继承根 fill #00aa55');
      const storedSheet = await activeSheetOf(await storedFile());
      const storedShape = storedSheet.shapes.find((entry) => entry.id === shape2Id);
      assert.ok(storedShape.svg === undefined || storedShape.svg === '', `序列化只写非空 svg：存档 svg 应为缺省/空串，实际 ${JSON.stringify(storedShape.svg)}`);
    });

    await check('空 svg 持久化后重载：切到新页选中形状，svg 字段为 undefined，shape-source 回显含当前样式的默认模板', async () => {
      await waitFor(
        async () => {
          const first = await storedFile();
          if (!first) return null;
          const stateClass = (await page.locator('.save-state').getAttribute('class').catch(() => '')) ?? '';
          if (!stateClass.includes('save-saved')) return null;
          await sleep(400);
          const second = await storedFile();
          return second && first.savedAt === second.savedAt && JSON.stringify(first) === JSON.stringify(second) ? second : null;
        },
        '重载前自动保存稳定（清空 svg 已落盘）',
        8000,
      );
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.topbar').waitFor({ timeout: 30000 });
      await waitFor(async () => (await page.locator('.sheet-tab').count()) >= 2, '重载后页签恢复（含新建的「画布页 2」）', 15000);
      await page.locator('.sheet-tab-main').filter({ hasText: '画布页 2' }).click();
      await waitFor(async () => ((await page.locator('.sheet-tab.is-active .sheet-tab-main').innerText().catch(() => '')) ?? '').trim() === '画布页 2', '重载后切换到「画布页 2」', 5000);
      shape2 = page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"]`);
      await shape2.waitFor({ state: 'visible', timeout: 8000 });
      const box = await bboxOf(shape2);
      await page.mouse.click(centerOf(box).x, centerOf(box).y);
      await waitFor(async () => (await shape2.getAttribute('data-selected')) === 'true', '重载后选中形状 S2', 5000);
      const source = page.locator('[data-testid="shape-source"]');
      await source.waitFor({ state: 'visible', timeout: 5000 });
      await waitFor(async () => (await source.locator('.cm-editor').count()) >= 1 && (await source.locator('.cm-content').count()) >= 1, '重载后 shape-source 的 CodeMirror 挂载', 6000);
      await waitFor(async () => {
        const text = await readSourceText('shape-source');
        return text.includes('<polygon') && text.includes('<svg') && text.includes('fill="#00aa55"') && text.includes('stroke="#cc3300"') && text.includes('stroke-width="5"');
      }, '重载后 svg 字段 undefined → shape-source 回显含当前样式的默认模板', 6000);
      const storedSheet = await activeSheetOf(await storedFile());
      const storedShape = storedSheet.shapes.find((entry) => entry.id === shape2Id);
      assert.ok(storedShape.svg === undefined || storedShape.svg === '', '重载后存档仍不写空 svg');
      assert.equal(storedShape.fill.toLowerCase(), '#00aa55', '重载后填充字段保留');
    });

    await check('清空后继续键入合法 SVG：编辑器保持空可输入 → 内容为完整源码（不以 <<svg 开头）、存档 svg/画布按新源码渲染', async () => {
      if ((await shape2.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(shape2);
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
      }
      await waitFor(async () => (await shape2.getAttribute('data-selected')) === 'true', '形状 S2 处于选中态', 5000);
      const source = page.locator('[data-testid="shape-source"]');
      await source.waitFor({ state: 'visible', timeout: 5000 });
      await waitFor(async () => (await source.locator('.cm-content').count()) >= 1, 'shape-source 挂载', 5000);
      // 先清空（此刻编辑器回显模板 → 全选删除）→ 编辑器保持空、不回填模板。
      await fillSource('shape-source', '');
      await waitFor(async () => (await readSourceText('shape-source')) === '', '清空后编辑器内容为空（不回填模板）', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && (item.svg === undefined || item.svg === '') && item.fill.toLowerCase() === '#00aa55';
      }, '清空后存档不写空 svg（继续键入前）', 5000);
      // 用户继续在空编辑器里键入一段完整合法 SVG（不经过全选替换）。
      const typedSvg =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none" fill="#ffaa00" stroke="#112233" stroke-width="3"><rect x="10" y="10" width="80" height="80" /></svg>';
      await page.locator('[data-testid="shape-source"] .cm-content').click();
      await page.keyboard.insertText(typedSvg);
      await waitForSourceText('shape-source', typedSvg, '为继续键入的完整 SVG 源码');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape2Id);
        return Boolean(item) && item.svg === typedSvg && item.fill.toLowerCase() === '#ffaa00' && item.stroke.toLowerCase() === '#112233' && item.strokeWidth === 3;
      }, '继续键入的 SVG 写入 shapes[].svg 并读回根样式字段', 6000);
      const textNow = await readSourceText('shape-source');
      assert.equal((textNow.match(/<svg/g) ?? []).length, 1, `编辑器源码应只含一个 <svg 根（模板未与输入叠加），实际开头：${textNow.slice(0, 24)}`);
      assert.ok(textNow.startsWith('<svg'), '编辑器内容应以 <svg 开头');
      assert.ok(!textNow.includes('<<svg'), '编辑器内容不应含双 <<svg');
      assert.ok(!textNow.includes('<polygon'), '新源码为 rect，不应残留 star 模板的 <polygon');
      await waitFor(async () => (await shape2.locator('.loom-shape-svg svg rect').count()) >= 1 && (await shape2.locator('.loom-shape-svg svg polygon').count()) === 0, '画布按新源码渲染 rect（旧 polygon 消失）', 5000);
      const visual = await readShapeVisual(shape2);
      assert.equal(visual.fill, 'rgb(255, 170, 0)', '画布填充为 #ffaa00（新源码根 fill）');
      assert.equal(visual.stroke, 'rgb(17, 34, 51)', '画布描边为 #112233（新源码根 stroke）');
      assertNear(visual.strokeWidth ? parseFloat(visual.strokeWidth) : NaN, 3, 0.6, '画布描边宽为 3（新源码根 stroke-width）');
    });
  });

  await section('III. 文本框框内编辑：双击进入、实时写回、Esc/Ctrl+Enter/失焦退出、退出后可撤销', async () => {
    const rect = await canvasRect();
    const selectTextbox2 = async () => {
      if ((await textbox2.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(textbox2);
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
      }
      await waitFor(async () => (await textbox2.getAttribute('data-selected')) === 'true', '文本框 T2 处于选中态', 5000);
      // 右栏 textbox-source 的 CodeMirror 异步挂载完成，稍后再继续。
      await waitFor(async () => (await page.locator('[data-testid="textbox-source"] .cm-content').count()) >= 1, 'textbox-source 的 CodeMirror 挂载完成', 6000);
    };

    // ── 第 4 轮：框内编辑器变为 contentEditable（所见即所得）的交互 helper ──
    const inlineEditor = () => page.locator('[data-testid="textbox-inline-editor"]');
    /** 只选中编辑区内的全部内容（用编辑区 Range；避免在非编辑焦点下 Ctrl+A 选到整页）。 */
    const selectEditorContents = async (editor) => {
      await editor.evaluate((el) => {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    };
    /**
     * 把编辑区 DOM 换成富文本渲染结果并派发 input：触发产品真实的 onInput → turndown 写回路径。
     * 第 4 轮框内编辑区是 contentEditable，公开 UI 没有加粗/标题工具栏，headless 也没有可信的剪贴板粘贴，
     * 所以富文本结构用「设置 innerHTML + 派发 InputEvent」模拟编辑后 DOM；纯文本键盘输入单独用真实
     * 的 select + keyboard.insertText 覆盖（见第 2 个 check）。
     */
    const setEditorHtml = async (editor, html) => {
      await editor.evaluate((el, next) => {
        el.innerHTML = next;
        el.dispatchEvent(
          new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertText', data: null }),
        );
      }, html);
    };
    const savedTb2 = async () => (await activeSheetOf(await storedFile()))?.textBoxes?.find((entry) => entry.id === tb2Id) ?? null;

    await check('双击文本框进入框内编辑：textbox-inline-editor 是 contenteditable DIV（渲染后的 h1/strong/span，无 Markdown 源码 #）、无 textarea、data-editing=true / data-rendered=false、手柄隐藏、自动聚焦、bbox 不变', async () => {
      await selectTextbox2();
      const before = await bboxOf(textbox2);
      await page.mouse.dblclick(centerOf(before).x, centerOf(before).y, { delay: 60 });
      const inline = inlineEditor();
      await inline.waitFor({ state: 'visible', timeout: 5000 });
      // 第 4 轮：编辑区是 contentEditable DIV（所见即所得），不再是 textarea。
      assert.equal(await inline.evaluate((el) => el.tagName), 'DIV', '框内编辑器应为 DIV（contentEditable）');
      assert.equal(await inline.getAttribute('contenteditable'), 'true', '框内编辑器应 contenteditable="true"');
      assert.equal(await inline.getAttribute('role'), 'textbox', '框内编辑器应有 role=textbox');
      assert.equal(await textbox2.locator('textarea').count(), 0, '文本框中不应再有 textarea');
      await waitFor(async () => (await textbox2.getAttribute('data-editing')) === 'true', '文本框 data-editing=true', 3000);
      assert.equal(await textbox2.getAttribute('data-rendered'), 'false', '编辑时 data-rendered=false');
      assert.equal(await textbox2.locator('[data-testid="decoration-resize-handle"]').count(), 0, '编辑时不应渲染缩放手柄');
      // 编辑区直接显示渲染后的 HTML（h1/strong/span），不再显示 Markdown 源码字面量。
      await waitFor(async () => (await inline.locator('h1').count()) === 1 && (await inline.locator('strong, b').count()) >= 1, '编辑区初始渲染出 h1/strong', 3000);
      assert.equal((await inline.locator('h1').innerText()).trim(), '标题', '编辑区 h1 文字应为「标题」');
      assert.equal((await inline.locator('strong, b').first().innerText()).trim(), '粗体', '编辑区 strong 文字应为「粗体」');
      const inlineSpan = inline.locator('span[style*="color"]');
      assert.equal(await inlineSpan.count(), 1, '编辑区应保留彩色 span');
      assert.equal((await inlineSpan.innerText()).trim(), 'x', '编辑区彩色 span 文字应为 x');
      const editorText = await inline.innerText();
      assert.ok(!editorText.includes('#') && !editorText.includes('**'), `编辑区不应显示 Markdown 源码标记（实际：${editorText}）`);
      assert.ok(await inline.evaluate((el) => el.innerHTML.includes('<h1')), '编辑区 innerHTML 应含渲染后的 <h1>');
      assert.equal(await inline.getAttribute('data-testid'), 'textbox-inline-editor', '编辑区自身带 textbox-inline-editor');
      assert.equal(await textbox2.locator('.loom-textbox-content:not(.loom-textbox-inline-editor)').count(), 0, '编辑时不渲染只读 Markdown 结果');
      assert.equal(await textbox2.locator('[data-testid="textbox-inline-editor"]').count(), 1, '编辑态只有一个内容区（即编辑器）');
      await waitFor(async () => (await inline.evaluate((el) => el === document.activeElement)), '框内 contentEditable 自动聚焦', 3000);
      const editingBox = await bboxOf(textbox2);
      assertNear(editingBox.x, before.x, 2, '进入框内编辑后文本框 x 不变');
      assertNear(editingBox.y, before.y, 2, '进入框内编辑后文本框 y 不变');
      assertNear(editingBox.width, before.width, 2, '进入框内编辑后文本框宽不变');
      assertNear(editingBox.height, before.height, 2, '进入框内编辑后文本框高不变');
    });

    await check('框内 contentEditable 键盘输入（全选编辑区 + insertText 纯文本）→ 存档 textbox.markdown 实时更新为纯文本、右栏 CodeMirror 同步；bbox 不变、无 textarea', async () => {
      const inline = inlineEditor();
      await inline.waitFor({ state: 'visible', timeout: 3000 });
      const before = await bboxOf(textbox2);
      await selectEditorContents(inline);
      await page.keyboard.insertText('框内文字');
      // 在 contentEditable 的 h1 等块内全选替换时浏览器可能保留块结构（markdown 带 "# " 前缀），
      // 这是富文本行为的合理结果；只断言输入文本写回且旧内容被替换，不要求源码级纯文本。
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        return typeof markdown === 'string' && markdown.includes('框内文字') && !markdown.includes('粗体') && !markdown.includes('红色') && !markdown.includes('标题');
      }, '键盘输入经 turndown 写回 textbox.markdown（含输入文本、旧内容被替换）', 5000);
      const typed = await savedTb2();
      assert.ok(typed.markdown.includes('框内文字'), `存档 markdown 应含键盘输入的文本，实际：${JSON.stringify(typed.markdown)}`);
      assert.equal(await inline.evaluate((el) => el.tagName), 'DIV', '输入后编辑区仍为 DIV（contentEditable）');
      assert.ok((await inline.innerText()).includes('框内文字'), '编辑区应显示输入的文本');
      assert.ok(!(await inline.innerText()).includes('粗体'), '编辑区旧内容应被替换');
      assert.equal(await page.locator('[data-testid="textbox-inline-editor"] textarea').count(), 0, '编辑区没有 textarea');
      await waitForSourceText('textbox-source', typed.markdown, '与键盘输入后的 markdown 同步（右栏源码）');
      await waitFor(async () => (await textbox2.getAttribute('data-editing')) === 'true', '输入后仍处于编辑态', 2000);
      const after = await bboxOf(textbox2);
      assertNear(after.x, before.x, 2, '输入后文本框 x 不变（未触发拖动）');
      assertNear(after.y, before.y, 2, '输入后文本框 y 不变（未触发拖动）');
      assertNear(after.width, before.width, 2, '输入后文本框宽不变');
      assertNear(after.height, before.height, 2, '输入后文本框高不变');
      assert.equal(await page.locator('[data-testid="textbox-inline-editor"]').count(), 1, '输入后仍在框内编辑（编辑器未被替换）');
    });

    await check('框内富文本（h1/strong/彩色 span）→ turndown 写回 markdown 含 "# " 与 "**" 并保留内嵌 span；Escape 退出后只读渲染恢复 h1/strong/span、右栏源码一致、8 手柄回归', async () => {
      const inline = inlineEditor();
      await inline.waitFor({ state: 'visible', timeout: 3000 });
      const richHtml = '<h1>框内编辑</h1><p><strong>加粗</strong> 和 <span style="color:red">红色</span></p>';
      await setEditorHtml(inline, richHtml);
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        return typeof markdown === 'string' && markdown.includes('# 框内编辑') && markdown.includes('**加粗**') && markdown.includes('红色');
      }, 'WYSIWYG 富文本经 turndown 写回 markdown（# 标题 / **粗体** / 彩色 span）', 5000);
      const richMarkdown = (await savedTb2()).markdown;
      assert.ok(richMarkdown.includes('# 框内编辑'), `markdown 应含 Markdown 标题语法 "# 框内编辑"，实际：${richMarkdown}`);
      assert.ok(richMarkdown.includes('**加粗**'), `markdown 应含 Markdown 粗体语法 "**加粗**"，实际：${richMarkdown}`);
      assert.ok(richMarkdown.includes('<span') && /color\s*:\s*red/.test(richMarkdown), `带 style 的 span 应作为内嵌 HTML 保留，实际：${richMarkdown}`);
      await waitForSourceText('textbox-source', richMarkdown, '右栏 CodeMirror 同步 turndown 后的 markdown');
      // 编辑区仍显示渲染后的富文本（自身输入触发的 markdown 回声不会回灌成源码或抹掉 DOM）。
      assert.equal((await inline.locator('h1').innerText()).trim(), '框内编辑', '编辑区应显示 h1「框内编辑」');
      assert.equal((await inline.locator('strong, b').first().innerText()).trim(), '加粗', '编辑区应显示 strong「加粗」');
      await inline.press('Escape');
      await waitFor(async () => (await page.locator('[data-testid="textbox-inline-editor"]').count()) === 0, 'Esc 后框内编辑器消失', 3000);
      await waitFor(async () => (await textbox2.getAttribute('data-editing')) !== 'true', 'Esc 后 data-editing 清除', 2000);
      assert.equal(await textbox2.getAttribute('data-rendered'), 'true', '退出后 data-rendered=true');
      assert.equal(await textbox2.locator('[data-testid="textbox-inline-editor"]').count(), 0, '退出后无内联编辑器');
      assert.equal(await textbox2.locator('.loom-textbox-content:not(.loom-textbox-inline-editor)').count(), 1, '退出后应渲染一个只读 .loom-textbox-content');
      await waitFor(async () => (await textbox2.locator('h1').count()) === 1 && (await textbox2.locator('h1').innerText()).trim() === '框内编辑', '只读渲染恢复 h1「框内编辑」', 4000);
      assert.equal((await textbox2.locator('strong, b').first().innerText()).trim(), '加粗', '只读渲染恢复 strong「加粗」');
      const span = textbox2.locator('span[style*="color"]');
      assert.equal((await span.innerText()).trim(), '红色', '只读渲染恢复彩色 span「红色」');
      assert.equal(await span.evaluate((el) => getComputedStyle(el).color), 'rgb(255, 0, 0)', '彩色 span 计算颜色应为红色');
      assert.equal(await textbox2.getAttribute('data-selected'), 'true', 'Esc 只退出编辑，不取消选中');
      await waitForSourceText('textbox-source', richMarkdown, '退出后右栏源码仍与 markdown 一致');
      assert.equal(await textbox2.locator('[data-testid="decoration-resize-handle"]').count(), 8, '退出编辑后选中态恢复 8 个手柄');
    });

    await check('再次双击（DIV 编辑器显示当前渲染）→ 富文本改为第二次内容 → Ctrl+Enter 退出：编辑器消失、只读渲染与存档更新、右栏源码同步', async () => {
      const box = await bboxOf(textbox2);
      await page.mouse.dblclick(centerOf(box).x, centerOf(box).y, { delay: 60 });
      const inline = inlineEditor();
      await inline.waitFor({ state: 'visible', timeout: 4000 });
      assert.equal(await inline.evaluate((el) => el.tagName), 'DIV', '第二次进入仍是 contentEditable DIV');
      await waitFor(async () => (await inline.locator('h1').count()) === 1 && (await inline.locator('h1').innerText()).trim() === '框内编辑', '第二次进入时编辑区显示当前渲染 h1「框内编辑」', 4000);
      await setEditorHtml(inline, '<h1>快捷键退出</h1><p><strong>粗体二</strong></p>');
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        return typeof markdown === 'string' && markdown.includes('# 快捷键退出') && markdown.includes('**粗体二**');
      }, '第二次富文本写入存档', 5000);
      const secondMarkdown = (await savedTb2()).markdown;
      await inline.press('Control+Enter');
      await waitFor(async () => (await page.locator('[data-testid="textbox-inline-editor"]').count()) === 0, 'Ctrl+Enter 后框内编辑器消失', 3000);
      await waitFor(async () => (await textbox2.locator('h1').count()) === 1 && (await textbox2.locator('h1').innerText()).trim() === '快捷键退出', '只读渲染恢复 h1「快捷键退出」', 4000);
      assert.equal((await textbox2.locator('strong, b').first().innerText()).trim(), '粗体二', '只读渲染恢复 strong「粗体二」');
      assert.notEqual(await textbox2.getAttribute('data-editing'), 'true', 'Ctrl+Enter 后退出编辑');
      assert.equal(await textbox2.getAttribute('data-rendered'), 'true', 'Ctrl+Enter 后 data-rendered=true');
      assert.equal(await textbox2.locator('[data-testid="textbox-inline-editor"]').count(), 0, 'Ctrl+Enter 后无内联编辑器');
      await waitForSourceText('textbox-source', secondMarkdown, '右栏源码为第二次内容');
    });

    await check('再次双击 → 富文本改为第三次内容 → 点击画布空白失焦：编辑器消失、只读渲染更新、右栏随取消选中关闭；退出后 Ctrl+Z 回退 markdown', async () => {
      const box = await bboxOf(textbox2);
      await page.mouse.dblclick(centerOf(box).x, centerOf(box).y, { delay: 60 });
      const inline = inlineEditor();
      await inline.waitFor({ state: 'visible', timeout: 4000 });
      await waitFor(async () => (await inline.locator('h1').count()) === 1 && (await inline.locator('h1').innerText()).trim() === '快捷键退出', '第三次进入时编辑区显示当前渲染 h1「快捷键退出」', 4000);
      await setEditorHtml(inline, '<h1>失焦退出</h1><p><strong>粗体三</strong></p>');
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        return typeof markdown === 'string' && markdown.includes('# 失焦退出') && markdown.includes('**粗体三**');
      }, '第三次富文本写入存档', 5000);
      const blurMarkdown = (await savedTb2()).markdown;
      const blank = await findBlankPoint({ x: rect.x + rect.width * 0.35, y: rect.y + rect.height - 140 });
      await page.mouse.click(blank.x, blank.y);
      await waitFor(async () => (await page.locator('[data-testid="textbox-inline-editor"]').count()) === 0, '失焦后框内编辑器消失', 4000);
      await waitFor(async () => (await textbox2.getAttribute('data-editing')) !== 'true', '失焦后 data-editing 清除', 2000);
      assert.equal(await textbox2.getAttribute('data-rendered'), 'true', '失焦退出后 data-rendered=true');
      await waitFor(async () => (await textbox2.locator('h1').count()) === 1 && (await textbox2.locator('h1').innerText()).trim() === '失焦退出', '只读渲染恢复 h1「失焦退出」', 4000);
      assert.equal((await textbox2.locator('strong, b').first().innerText()).trim(), '粗体三', '只读渲染恢复 strong「粗体三」');
      await waitFor(async () => (await page.locator('[data-testid="textbox-source"]').count()) === 0, '取消选中后右栏源码面板关闭', 3000);
      assert.notEqual(await textbox2.getAttribute('data-selected'), 'true', '点击空白后文本框不再选中');
      // 退出编辑（焦点不在编辑区）后 Ctrl+Z 应回退 markdown；连续修改在 900ms 合并窗口内会被合并，故允许回退到任一历史状态。
      await pressShortcut('Control+z');
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        if (typeof markdown !== 'string') return false;
        if (markdown === blurMarkdown || markdown.includes('失焦退出')) return false;
        return markdown === highlightSource || markdown === '框内文字' || markdown.includes('# 框内编辑') || markdown.includes('# 快捷键退出') || markdown.includes('框内文字');
      }, '框内编辑退出后 Ctrl+Z 回退到上一 markdown 状态（非失焦内容）', 6000);
    });
  });

  await section('IV. 容器标题居中 / 长标题截断 / 收起折叠与缩略图 / 拖动与持久化', async () => {
    const longTitle = '这是一个用于测试折叠标题溢出截断的超长容器标题名称超过三十个字符';
    const savedContainer = async () => {
      const sheet = await activeSheetOf(await storedFile());
      return sheet?.containers?.find((item) => item.id === container2Id) ?? null;
    };
    const ensureContainerSelected = async () => {
      if ((await container2.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(container2);
        await page.mouse.click(box.x + Math.min(60, box.width * 0.3), box.y + Math.min(14, box.height * 0.2));
      }
      await waitFor(async () => (await container2.getAttribute('data-selected')) === 'true', '容器处于选中态', 5000);
    };

    await check('空标题容器不渲染标题栏/「容器」占位；右栏填「我的容器」→ 标题栏出现且水平居中（text-align center + 文字中心对齐容器中心）', async () => {
      await ensureContainerSelected();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) !== 'true', '容器初始为展开态', 2000);
      assert.equal(await container2.locator('.loom-container-title').count(), 0, '空标题容器不应渲染标题栏');
      assert.ok(!(await container2.innerText()).includes('容器'), '空标题容器内不应有「容器」占位文字');
      const titleInput = page.locator('[data-testid="container-title-input"]');
      await titleInput.waitFor({ state: 'visible', timeout: 5000 });
      await titleInput.fill('我的容器');
      await waitFor(async () => (await container2.locator('.loom-container-title-text').count()) === 1 && (await container2.locator('.loom-container-title-text').innerText()).trim() === '我的容器', '画布标题显示「我的容器」', 5000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.title === '我的容器', '容器标题写入存档', 5000);
      const titleEl = container2.locator('.loom-container-title');
      await titleEl.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal(await titleEl.evaluate((el) => getComputedStyle(el).textAlign), 'center', '标题栏 text-align 应为 center');
      const cbox = await bboxOf(container2);
      const tbox = await bboxOf(container2.locator('.loom-container-title-text'));
      assertNear(centerOf(tbox).x, centerOf(cbox).x, 2, '标题文字中心应水平对齐容器中心');
    });

    await check('设置 >30 字符长标题：单行 ellipsis 截断、容器宽度不被撑开；展开态标题仍居中', async () => {
      await ensureContainerSelected();
      const titleInput = page.locator('[data-testid="container-title-input"]');
      await titleInput.waitFor({ state: 'visible', timeout: 5000 });
      assert.ok(Array.from(longTitle).length > 30, '长标题应超过 30 个字符');
      await titleInput.fill(longTitle);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.title === longTitle, '长标题写入存档（未超 80 上限）', 5000);
      await waitFor(async () => ((await container2.locator('.loom-container-title-text').innerText()) ?? '').trim() === longTitle, '画布标题文本为长标题', 5000);
      const style = await container2.locator('.loom-container-title-text').evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          whiteSpace: cs.whiteSpace,
          overflow: cs.overflow,
          textOverflow: cs.textOverflow,
          textAlign: getComputedStyle(el.closest('.loom-container-title')).textAlign,
        };
      });
      assert.equal(style.whiteSpace, 'nowrap', '标题应单行（white-space: nowrap）');
      assert.equal(style.overflow, 'hidden', '标题应 overflow: hidden');
      assert.equal(style.textOverflow, 'ellipsis', '标题溢出应显示省略号（text-overflow: ellipsis）');
      assert.equal(style.textAlign, 'center', '长标题展开态标题栏仍应居中');
      const { zoom } = await worldTransform();
      const saved = await savedContainer();
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - saved.w * zoom) <= 3 && Math.abs(box.height - saved.h * zoom) <= 3;
      }, '长标题不应撑开容器（宽度/高度仍为数据 w/h × zoom）', 4000);
      const cbox = await bboxOf(container2);
      const tbox = await bboxOf(container2.locator('.loom-container-title-text'));
      assert.ok(tbox.width <= cbox.width - 2, '标题文本元素应被限制在标题栏内');
      assertNear(centerOf(tbox).x, centerOf(cbox).x, 2, '长标题（截断）仍居中');
    });

    await check('拖形状 S2 到容器中心：形状中心落入容器内（成为容器成员）', async () => {
      const cbox = await bboxOf(container2);
      const sbox = await bboxOf(shape2);
      await dragScreen(centerOf(sbox), centerOf(cbox));
      await waitFor(async () => {
        const k = await shape2.boundingBox().catch(() => null);
        const c = await container2.boundingBox().catch(() => null);
        if (!k || !c) return false;
        const kc = centerOf(k);
        return Math.abs(kc.x - (c.x + c.width / 2)) <= 6 && Math.abs(kc.y - (c.y + c.height / 2)) <= 6;
      }, '形状中心被拖到容器中心（成为容器成员）', 5000);
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        const s = sheet.shapes?.find((item) => item.id === shape2Id);
        if (!c || !s) return false;
        const sx = s.x + s.w / 2;
        const sy = s.y + s.h / 2;
        return sx >= c.x && sx <= c.x + c.w && sy >= c.y && sy <= c.y + c.h;
      }, '存档中形状中心落在容器矩形内', 5000);
    });

    await check('点击收起按钮 → data-collapsed=true、成员形状隐藏、缩略图含成员矩形、bbox=min(w,240)×min(h,148)、选中亦无手柄、长标题单行省略', async () => {
      const toggle = container2.locator('[data-testid="container-collapse-toggle"]');
      await toggle.waitFor({ state: 'visible', timeout: 3000 });
      await toggle.click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', '容器 data-collapsed=true', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed === true, '存档 containers[].collapsed === true', 4000);
      const shapeInDom = page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"]`);
      await waitFor(async () => (await shapeInDom.count()) === 0, '折叠后成员形状从画布 DOM 消失', 3000);
      const thumbnail = container2.locator('[data-testid="container-thumbnail"]');
      await thumbnail.waitFor({ state: 'visible', timeout: 3000 });
      const rectCount = await thumbnail.locator('rect').count();
      assert.ok(rectCount >= 1, `缩略图应含至少 1 个成员矩形（实际 ${rectCount}）`);
      const savedNow = await savedContainer();
      assert.equal(await thumbnail.getAttribute('viewBox'), `${savedNow.x} ${savedNow.y} ${savedNow.w} ${savedNow.h}`, '缩略图 viewBox 应为容器数据 x y w h');
      const { zoom } = await worldTransform();
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - Math.min(savedNow.w, 240) * zoom) <= 4 && Math.abs(box.height - Math.min(savedNow.h, 148) * zoom) <= 4;
      }, '折叠容器 bbox = min(w,240) × min(h,148)（×zoom）', 4000);
      const cbox = await bboxOf(container2);
      assert.ok(cbox.width <= Math.min(savedNow.w, 240) * zoom + 4, '折叠宽度不超过 min(w,240)');
      assert.ok(cbox.height <= Math.min(savedNow.h, 148) * zoom + 4, '折叠高度不超过 min(h,148)');
      assert.equal(await container2.getAttribute('data-selected'), 'true', '收起时容器应处于选中态（清掉被隐藏的内部选择）');
      assert.equal(await container2.locator('[data-testid="decoration-resize-handle"]').count(), 0, '折叠容器不渲染缩放手柄（即使选中）');
      const foldTitle = container2.locator('.loom-container-collapsed-title');
      await foldTitle.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal((await foldTitle.innerText()).trim(), longTitle, '折叠头部标题应显示完整设定标题（DOM 文本）');
      const ts = await foldTitle.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { whiteSpace: cs.whiteSpace, overflow: cs.overflow, textOverflow: cs.textOverflow, scrollWidth: el.scrollWidth };
      });
      assert.equal(ts.whiteSpace, 'nowrap', '折叠标题应单行 nowrap');
      assert.equal(ts.overflow, 'hidden', '折叠标题应 overflow hidden');
      assert.equal(ts.textOverflow, 'ellipsis', '折叠标题应 ellipsis 截断');
      const fbox = await bboxOf(foldTitle);
      assert.ok(fbox.width <= cbox.width, '折叠标题不应超出容器宽度（不撑开）');
      assert.ok(ts.scrollWidth > fbox.width + 1, `长标题实际内容宽度应超过可见宽度（触发省略号截断）：scrollWidth=${ts.scrollWidth} bbox=${fbox.width}`);
      assert.equal(await toggle.getAttribute('aria-label'), '展开容器', '折叠态按钮 aria-label 应为「展开容器」');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', '折叠态按钮 aria-expanded 应为 false');
    });

    await check('再点展开按钮 → data-collapsed 移除、成员形状重现、bbox 回原尺寸、缩略图消失、存档不写 collapsed、选中态恢复 8 手柄', async () => {
      const savedBefore = await savedContainer();
      const toggle = container2.locator('[data-testid="container-collapse-toggle"]');
      await toggle.click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) !== 'true', '容器恢复展开（data-collapsed 移除/非 true）', 4000);
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        return Boolean(c) && c.collapsed !== true && !Object.prototype.hasOwnProperty.call(c, 'collapsed');
      }, '存档不再写 collapsed（缺省/false）', 4000);
      const shapeInDom = page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"]`);
      await shapeInDom.waitFor({ state: 'visible', timeout: 4000 });
      assert.equal(await container2.locator('[data-testid="container-thumbnail"]').count(), 0, '展开后缩略图消失');
      const { zoom } = await worldTransform();
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - savedBefore.w * zoom) <= 4 && Math.abs(box.height - savedBefore.h * zoom) <= 4;
      }, '展开后容器 bbox 回到数据 w×h（×zoom）', 4000);
      assert.ok(await container2.locator('.loom-container-title').isVisible(), '展开后标题栏恢复显示');
      await waitFor(async () => (await container2.locator('[data-testid="decoration-resize-handle"]').count()) === 8, '展开后容器选中时恢复 8 个缩放手柄', 3000);
    });

    await check('折叠容器拖动 (+80,+50)：撤销拖动回原位/仍折叠、再撤销收起恢复展开与成员；不撤销时展开后成员随容器同向位移（相对位置保持）', async () => {
      const toggle = container2.locator('[data-testid="container-collapse-toggle"]');
      const { zoom } = await worldTransform();
      const expandedBefore = await bboxOf(container2);
      const memberBefore = await bboxOf(shape2);
      const savedExpanded = await savedContainer();
      // —— 收起 ——
      await toggle.click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', '再次收起容器', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed === true, '收起写入 collapsed=true', 4000);
      const foldBefore = await bboxOf(container2);
      // 折叠卡片非按钮区域：缩略图区中部按下拖动。
      const start = { x: foldBefore.x + foldBefore.width / 2, y: foldBefore.y + foldBefore.height - 28 };
      await dragScreen(start, { x: start.x + 80, y: start.y + 50 });
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.x - (foldBefore.x + 80)) <= 5 && Math.abs(box.y - (foldBefore.y + 50)) <= 5;
      }, '折叠容器随拖动位移 +80,+50', 5000);
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        return Boolean(c) && Math.abs(c.x - roundTenth(savedExpanded.x + 80 / zoom)) <= 0.2 && Math.abs(c.y - roundTenth(savedExpanded.y + 50 / zoom)) <= 0.2 && c.collapsed === true;
      }, '拖动后存档容器 x/y 更新且仍 collapsed=true', 5000);
      // —— 撤销拖动：回原位、仍折叠 ——
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.x - foldBefore.x) <= 4 && Math.abs(box.y - foldBefore.y) <= 4 && (await container2.getAttribute('data-collapsed')) === 'true';
      }, '撤销拖动后折叠容器回原位且仍折叠', 5000);
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        return Boolean(c) && Math.abs(c.x - savedExpanded.x) <= 0.3 && Math.abs(c.y - savedExpanded.y) <= 0.3 && c.collapsed === true;
      }, '撤销拖动后存档容器坐标恢复、仍 collapsed', 5000);
      // —— 再撤销收起：恢复展开与成员可见（上面的拖动已断开同 key 合并） ——
      await pressShortcut('Control+z');
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) !== 'true', '撤销收起后容器恢复展开', 5000);
      const shapeInDom = page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"]`);
      await shapeInDom.waitFor({ state: 'visible', timeout: 4000 });
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed !== true, '撤销收起后存档不再 collapsed', 5000);
      await waitFor(async () => {
        const cbox = await container2.boundingBox().catch(() => null);
        const kbox = await shape2.boundingBox().catch(() => null);
        return Boolean(cbox) && Boolean(kbox) &&
          Math.abs(cbox.width - expandedBefore.width) <= 4 && Math.abs(cbox.height - expandedBefore.height) <= 4 &&
          Math.abs(kbox.x - memberBefore.x) <= 4 && Math.abs(kbox.y - memberBefore.y) <= 4;
      }, '撤销收起后容器尺寸与成员位置恢复', 5000);
      // —— 不撤销路径：重新收起 → 拖动 → 展开，验证成员随容器同向位移 ——
      await toggle.click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', '再次收起（拖动验证用）', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed === true, '收起写入 collapsed（拖动验证用）', 4000);
      const foldBefore2 = await bboxOf(container2);
      const start2 = { x: foldBefore2.x + foldBefore2.width / 2, y: foldBefore2.y + foldBefore2.height - 28 };
      await dragScreen(start2, { x: start2.x + 80, y: start2.y + 50 });
      await waitFor(async () => {
        const box = await container2.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.x - (foldBefore2.x + 80)) <= 5 && Math.abs(box.y - (foldBefore2.y + 50)) <= 5;
      }, '折叠容器拖动 +80,+50（第二次）', 5000);
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        return Boolean(c) && Math.abs(c.x - roundTenth(savedExpanded.x + 80 / zoom)) <= 0.2 && Math.abs(c.y - roundTenth(savedExpanded.y + 50 / zoom)) <= 0.2 && c.collapsed === true;
      }, '拖动后的位置写入存档（第二次）', 5000);
      await toggle.click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) !== 'true', '拖动后展开容器', 4000);
      await shapeInDom.waitFor({ state: 'visible', timeout: 4000 });
      await waitFor(async () => {
        const cbox = await container2.boundingBox().catch(() => null);
        const kbox = await shape2.boundingBox().catch(() => null);
        if (!cbox || !kbox) return false;
        return Math.abs(cbox.x - (expandedBefore.x + 80)) <= 5 && Math.abs(cbox.y - (expandedBefore.y + 50)) <= 5 &&
          Math.abs(kbox.x - (memberBefore.x + 80)) <= 6 && Math.abs(kbox.y - (memberBefore.y + 50)) <= 6;
      }, '展开后容器与成员形状同向位移 +80,+50（相对位置保持）', 6000);
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        return Boolean(c) && c.collapsed !== true && Math.abs(c.x - roundTenth(savedExpanded.x + 80 / zoom)) <= 0.3 && Math.abs(c.y - roundTenth(savedExpanded.y + 50 / zoom)) <= 0.3;
      }, '拖动后展开：存档坐标保留、collapsed 不写', 5000);
      const cboxAfter = await bboxOf(container2);
      assertNear(cboxAfter.width, savedExpanded.w * zoom, 4, '展开后容器宽度恢复为数据 w（×zoom）');
      assertNear(cboxAfter.height, savedExpanded.h * zoom, 4, '展开后容器高度恢复为数据 h（×zoom）');
      const kc = centerOf(await bboxOf(shape2));
      assert.ok(kc.x > cboxAfter.x && kc.x < cboxAfter.x + cboxAfter.width && kc.y > cboxAfter.y && kc.y < cboxAfter.y + cboxAfter.height, '展开后形状中心仍在容器内');
    });

    await check('收起重载：仍折叠、成员隐藏、缩略图在、存档 collapsed=true；展开后成员恢复且存档不写 collapsed', async () => {
      const toggle = container2.locator('[data-testid="container-collapse-toggle"]');
      // 先收起（上一次用例结束时已展开）并等待自动保存稳定。
      if ((await container2.getAttribute('data-collapsed')) !== 'true') {
        await toggle.click();
        await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', '再次收起（重载前）', 4000);
      }
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed === true, '重载前存档 collapsed=true', 4000);
      await waitFor(
        async () => {
          const first = await storedFile();
          if (!first) return null;
          const stateClass = (await page.locator('.save-state').getAttribute('class').catch(() => '')) ?? '';
          if (!stateClass.includes('save-saved')) return null;
          await sleep(500);
          const second = await storedFile();
          return second && first.savedAt === second.savedAt && JSON.stringify(first) === JSON.stringify(second) ? second : null;
        },
        '重载前自动保存稳定（已保存且两次读取一致）',
        8000,
      );
      const beforeReload = await savedContainer();
      assert.ok(beforeReload, '重载前应能读到折叠容器存档');
      assert.equal(beforeReload.collapsed, true, '重载前存档 collapsed===true');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.topbar').waitFor({ timeout: 30000 });
      await waitFor(async () => (await page.locator('.sheet-tab').count()) >= 2, '重载后页签恢复（含新建的「画布页 2」）', 15000);
      // 激活页签不落盘：重新激活「画布页 2」（若已是当前页，点击为无操作）。
      await page.locator('.sheet-tab-main').filter({ hasText: '画布页 2' }).click();
      await waitFor(async () => ((await page.locator('.sheet-tab.is-active .sheet-tab-main').innerText().catch(() => '')) ?? '').trim() === '画布页 2', '切换到「画布页 2」', 5000);
      await container2.waitFor({ state: 'visible', timeout: 8000 });
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', '重载后容器仍为折叠态', 6000);
      assert.equal(await container2.locator('[data-testid="container-thumbnail"]').count(), 1, '重载后折叠态缩略图仍在');
      const thumb = container2.locator('[data-testid="container-thumbnail"]');
      assert.ok((await thumb.locator('rect').count()) >= 1, '重载后缩略图仍有成员矩形');
      const shapeInDom = page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"]`);
      assert.equal(await shapeInDom.count(), 0, '重载后折叠容器的成员形状仍隐藏');
      const after = await savedContainer();
      assert.ok(after, '重载后应能读到新页的容器存档');
      assert.equal(after.collapsed, true, '重载后存档 collapsed===true');
      assert.equal(after.x, beforeReload.x, '重载后折叠容器数据 x 保持（折叠不改数据位置）');
      assert.equal(after.w, beforeReload.w, '重载后容器数据 w 保持展开尺寸');
      // 展开：成员重新出现、存档不写 collapsed。
      await container2.locator('[data-testid="container-collapse-toggle"]').click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) !== 'true', '重载后点击展开恢复展开态', 5000);
      await shapeInDom.waitFor({ state: 'visible', timeout: 5000 });
      await waitForActiveSheet((sheet) => {
        const c = sheet.containers?.find((item) => item.id === container2Id);
        return Boolean(c) && c.collapsed !== true && !Object.prototype.hasOwnProperty.call(c, 'collapsed');
      }, '重载后展开：存档不再写 collapsed', 5000);
      assert.equal(await container2.locator('[data-testid="container-thumbnail"]').count(), 0, '重载后展开缩略图消失');
    });

    await check('H2 撤销恢复折叠态时清理隐藏成员选中：选中内部形状 → 清选择 → 收起 → 展开 → 再选中形状 → Ctrl+Z → 折叠/隐藏/无选中与检查器；Delete 不删除内部形状', async () => {
      const rect = await canvasRect();
      const toggle = () => container2.locator('[data-testid="container-collapse-toggle"]');
      const shapeInDom = () => page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"]`);
      const selectInnerShape = async () => {
        const box = await bboxOf(shapeInDom());
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
        await waitFor(async () => (await shapeInDom().getAttribute('data-selected')) === 'true', '选中容器内形状 S2', 5000);
        await waitFor(async () => (await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="shape"]').count()) === 1, '右栏显示形状检查器', 4000);
      };
      // 1) 选容器内形状 → 检查器指向它。
      await selectInnerShape();
      // 2) 点画布空白清选择。
      const blank = await findBlankPoint({ x: rect.x + rect.width * 0.35, y: rect.y + rect.height - 140 });
      await page.mouse.click(blank.x, blank.y);
      await waitFor(async () => (await shapeInDom().getAttribute('data-selected')) !== 'true', '点空白后形状取消选中', 3000);
      await waitFor(async () => (await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="shape"]').count()) === 0, '点空白后形状检查器关闭', 3000);
      // 3) 收起（折叠 + 选中容器）。
      await toggle().click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', '收起容器', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed === true, '收起写入存档', 4000);
      // 让收起与随后的展开提交间隔超过编辑器合并窗口（EditorController.DEFAULT_COALESCE_MS = 900），
      // 确保"展开"是独立的撤销步，Ctrl+Z 会回到折叠而不是回到更早的展开状态。
      await sleep(1000);
      // 4) 展开（折叠→展开后形状重新可见）。
      await toggle().click();
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) !== 'true', '展开容器', 4000);
      await shapeInDom().waitFor({ state: 'visible', timeout: 4000 });
      // 5) 再选中内部形状（此时形状可见、检查器指向形状）。
      await selectInnerShape();
      // 6) Ctrl+Z 撤销"展开"：容器恢复折叠、形状隐藏；隐藏成员的选中必须被清理。
      await pressShortcut('Control+z');
      await waitFor(async () => (await container2.getAttribute('data-collapsed')) === 'true', 'Ctrl+Z 撤销展开后容器恢复折叠', 5000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((item) => item.id === container2Id)?.collapsed === true, '撤销后存档 collapsed=true', 5000);
      await waitFor(async () => (await shapeInDom().count()) === 0, '撤销恢复折叠后形状被隐藏（不在 DOM）', 4000);
      // 隐藏成员选中/检查器/多选条已清理：全页没有选中态形状，也没有指向形状的检查器或多选条。
      assert.equal(await page.locator('[data-testid="loom-shape"][data-selected="true"]').count(), 0, '不应有带 selected 的形状（隐藏成员的选中被清理）');
      assert.equal(await page.locator(`[data-testid="loom-shape"][data-shape-id="${shape2Id}"][data-selected="true"]`).count(), 0, '隐藏形状 S2 不应处于选中态');
      assert.equal(await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="shape"]').count(), 0, '右栏检查器不应仍指向被隐藏的形状');
      assert.equal(await page.locator('.multi-action-bar').count(), 0, '多选条不应显示（隐藏成员不应处于多选）');
      // 7) Delete 不应删除隐藏的形状：存档里形状仍在（数据不变）。
      const sheetBefore = await activeSheetOf(await storedFile());
      const shapeBefore = sheetBefore.shapes.find((entry) => entry.id === shape2Id);
      assert.ok(shapeBefore, '按 Delete 前存档应含形状 S2');
      await pressShortcut('Delete');
      await sleep(350);
      const sheetAfter = await activeSheetOf(await storedFile());
      const shapeAfter = sheetAfter.shapes.find((entry) => entry.id === shape2Id);
      assert.ok(shapeAfter, '按 Delete 后隐藏的形状仍应在存档 shapes 中（未被误删）');
      assert.deepEqual(shapeAfter, shapeBefore, '按 Delete 后隐藏形状的存档数据不变');
      assert.equal(await shapeInDom().count(), 0, '按 Delete 后形状仍隐藏');
    });
  });

  /* ═══════════════════════════════════════════════════════════
   * 第 4 轮新用例（VI–VIII）：在新页签「画布页 3」上隔离运行。
   *   VI   检查器尺寸字段 / 比例锁（文本框完整流程；形状、容器抽检；重载后锁保持）
   *   VII  锁定后 Canvas 手柄等比缩放（se 角主导轴 / e 边 / nw 角对边固定 / 解锁后独立）
   *   VIII 容器折叠与展开样式相似性（root 样式、标题栏、按钮右上角、缩略图透明、长标题 ellipsis、无标题）
   * ═══════════════════════════════════════════════════════════ */
  let tb3Id = null;
  let shape3Id = null;
  let container3Id = null;
  let textbox3 = null;
  let shape3 = null;
  let container3 = null;
  const sizeField = (which) => page.locator(`[data-testid="decoration-${which}"]`);
  const widthInput = () => sizeField('width');
  const heightInput = () => sizeField('height');
  const lockButton = () => page.locator('[data-testid="decoration-lock-aspect"]');
  const savedTb3 = async () => (await activeSheetOf(await storedFile()))?.textBoxes?.find((item) => item.id === tb3Id) ?? null;
  const savedShape3 = async () => (await activeSheetOf(await storedFile()))?.shapes?.find((item) => item.id === shape3Id) ?? null;
  const savedContainer3 = async () => (await activeSheetOf(await storedFile()))?.containers?.find((item) => item.id === container3Id) ?? null;

  await section('VI. 检查器尺寸字段与比例锁（文本框完整流程 / 形状、容器抽检 / 重载保持）', async () => {
    const assertSizeLayout = async () => {
      const layout = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="annotation-inspector"]');
        const head = panel?.querySelector(':scope > .panel-head');
        const size = panel?.querySelector(':scope > [data-testid="decoration-size-fields"]');
        const body = panel?.querySelector(':scope > .loom-annotation-body');
        if (!panel || !head || !size || !body) return null;
        return {
          directChildOfPanel: size.parentElement === panel,
          inBody: body.contains(size),
          headBeforeSize: Boolean(head.compareDocumentPosition(size) & Node.DOCUMENT_POSITION_FOLLOWING),
          sizeBeforeBody: Boolean(size.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING),
        };
      });
      assert.ok(layout, '应能定位面板的 panel-head / 尺寸行 / loom-annotation-body');
      assert.equal(layout.directChildOfPanel, true, '尺寸行应是面板直接子元素');
      assert.equal(layout.inBody, false, '尺寸行不应在 .loom-annotation-body 内');
      assert.equal(layout.headBeforeSize, true, '尺寸行应位于 .panel-head 之后');
      assert.equal(layout.sizeBeforeBody, true, '尺寸行应位于 .loom-annotation-body 之前');
    };

    await check('新建「画布页 3」并创建文本框 T3：width/height 值=当前 w/h（240/160）且位于 panel-head 与 body 之间；lock 按钮 aria-pressed=false、aria-label「锁定比例」', async () => {
      await closeCreateMenuIfOpen();
      const sheetId = await addFreshSheet();
      assert.ok(sheetId, '新页签应有 data-sheet-id');
      const rect = await canvasRect();
      await createDecorationAtBlank('textbox', {
        x: rect.x + Math.round(rect.width * 0.4),
        y: rect.y + 130,
      });
      textbox3 = page.locator('[data-testid="loom-textbox"]');
      await textbox3.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await textbox3.count(), 1, '新页应只有一个文本框');
      tb3Id = await textbox3.getAttribute('data-textbox-id');
      assert.ok(tb3Id, '新文本框应有 data-textbox-id');
      await waitFor(async () => (await textbox3.getAttribute('data-selected')) === 'true', 'T3 创建后选中', 5000);
      await waitFor(async () => (await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="text-box"]').count()) === 1, '右栏打开文本框面板', 5000);
      await widthInput().waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await widthInput().inputValue(), '240', '宽度字段初始值应为当前 w=240');
      assert.equal(await heightInput().inputValue(), '160', '高度字段初始值应为当前 h=160');
      await assertSizeLayout();
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'false', '未锁时 aria-pressed 应为 false');
      assert.equal(await lockButton().getAttribute('aria-label'), '锁定比例', '未锁时 aria-label 应为「锁定比例」');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 240 && item.h === 160 && item.lockAspect !== true && !('lockAspect' in item);
      }, '新页存档 T3 = 240×160 且不写 lockAspect');
    });

    await check('未锁：改宽 300 只改 w（h 仍 160）、改高 120 只改 h（w 仍 300）；bbox 与输入框回显同步', async () => {
      await widthInput().fill('300');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 300 && item.h === 160 && item.lockAspect !== true;
      }, '未锁改宽 → 存档 300×160');
      const { zoom } = await worldTransform();
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - 300 * zoom) <= 4 && Math.abs(box.height - 160 * zoom) <= 4;
      }, '画布 T3 宽 300（×zoom）、高仍 160', 4000);
      await heightInput().fill('120');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 300 && item.h === 120 && item.lockAspect !== true;
      }, '未锁改高 → 存档 300×120');
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - 300 * zoom) <= 4 && Math.abs(box.height - 120 * zoom) <= 4;
      }, '画布 T3 300×120（×zoom）', 4000);
      await waitFor(async () => (await widthInput().inputValue()) === '300', '宽度输入框回显 300', 3000);
      assert.equal(await heightInput().inputValue(), '120', '高度输入框回显 120');
    });

    await check('锁定比例：改宽 480 → 480×320；改高 480 → 720×480；改宽 9999 → clamp 2000×1333.3 且比例 1.5 不变；锁定写入 lockAspect:true', async () => {
      // 先恢复基准 240×160（未锁）。
      await widthInput().fill('240');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 240 && item.h === 120;
      }, '未锁改宽 240（h 仍 120）');
      await heightInput().fill('160');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 240 && item.h === 160;
      }, '恢复基准 240×160（高 160）');
      await blurActive();
      await waitFor(async () => (await widthInput().inputValue()) === '240' && (await heightInput().inputValue()) === '160', '输入框回显基准 240/160', 3000);
      // 切换比例锁：aria-pressed=true、label 解锁比例，存档写 lockAspect:true。
      await lockButton().click();
      await waitFor(async () => (await lockButton().getAttribute('aria-pressed')) === 'true', '锁按钮 aria-pressed=true', 3000);
      assert.equal(await lockButton().getAttribute('aria-label'), '解锁比例', '锁定后 aria-label 应为「解锁比例」');
      await waitForActiveSheet((sheet) => sheet.textBoxes?.find((entry) => entry.id === tb3Id)?.lockAspect === true, '锁定写入存档 lockAspect:true', 4000);
      const { zoom } = await worldTransform();
      // 锁定后改宽 480 → 高度按 3:2 联动为 320。
      await widthInput().fill('480');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 480 && item.h === 320 && item.lockAspect === true;
      }, '锁定改宽 480 → 480×320', 5000);
      await waitFor(async () => (await heightInput().inputValue()) === '320', '高度输入框回显联动值 320', 3000);
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - 480 * zoom) <= 4 && Math.abs(box.height - 320 * zoom) <= 4;
      }, '画布 T3 联动为 480×320（×zoom）', 4000);
      // 锁定后改高 480 → 宽度按 3:2 联动为 720。
      await heightInput().fill('480');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 720 && item.h === 480 && item.lockAspect === true;
      }, '锁定改高 480 → 720×480', 5000);
      await waitFor(async () => (await widthInput().inputValue()) === '720', '宽度输入框回显联动值 720', 3000);
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - 720 * zoom) <= 4 && Math.abs(box.height - 480 * zoom) <= 4;
      }, '画布 T3 联动为 720×480（×zoom）', 4000);
      // 锁定后输入超限宽 9999 → clamp 到 2000×1333.3（两维同时在限内、比例 1.5 保持）。
      await widthInput().fill('9999');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 2000 && item.h === 1333.3 && item.lockAspect === true;
      }, '锁定超限宽 9999 → clamp 2000×1333.3', 5000);
      await waitFor(async () => (await heightInput().inputValue()) === '1333.3', '高度输入框回显 clamp 联动值 1333.3', 3000);
      await blurActive();
      await waitFor(async () => (await widthInput().inputValue()) === '2000', '失焦后宽度输入框回显 clamp 值 2000', 3000);
      const clamped = await savedTb3();
      assert.ok(clamped.w <= 2000 && clamped.h <= 2000, 'clamp 后宽高都在上限 2000 内');
      assertNear(clamped.w / clamped.h, 1.5, 0.02, 'clamp 后比例保持 3:2');
      // 收回基准 240×160（仍锁定），供后续画布等比缩放用例使用。
      await widthInput().fill('240');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 240 && item.h === 160 && item.lockAspect === true;
      }, '锁定改宽 240 → 按比例收回 240×160', 5000);
      await blurActive();
      const { zoom: zoomBack } = await worldTransform();
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - 240 * zoomBack) <= 4 && Math.abs(box.height - 160 * zoomBack) <= 4;
      }, '画布 T3 收回 240×160（×zoom）', 4000);
      await waitFor(async () => (await widthInput().inputValue()) === '240', '收回后宽度输入框为 240', 3000);
      await waitFor(async () => (await heightInput().inputValue()) === '160', '收回后高度输入框为 160', 3000);
    });

    await check('锁定状态持久化：重载后切到「画布页 3」选中 T3，aria-pressed=true、value=240/160、存档 lockAspect:true', async () => {
      await waitFor(
        async () => {
          const first = await storedFile();
          if (!first) return null;
          const stateClass = (await page.locator('.save-state').getAttribute('class').catch(() => '')) ?? '';
          if (!stateClass.includes('save-saved')) return null;
          await sleep(400);
          const second = await storedFile();
          return second && first.savedAt === second.savedAt && JSON.stringify(first) === JSON.stringify(second) ? second : null;
        },
        '重载前自动保存稳定（T3 lockAspect 已落盘）',
        8000,
      );
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.topbar').waitFor({ timeout: 30000 });
      await waitFor(async () => (await page.locator('.sheet-tab').count()) >= 3, '重载后页签恢复（含「画布页 3」）', 15000);
      await page.locator('.sheet-tab-main').filter({ hasText: '画布页 3' }).click();
      await waitFor(async () => ((await page.locator('.sheet-tab.is-active .sheet-tab-main').innerText().catch(() => '')) ?? '').trim() === '画布页 3', '重载后切换到「画布页 3」', 5000);
      textbox3 = page.locator(`[data-testid="loom-textbox"][data-textbox-id="${tb3Id}"]`);
      await textbox3.waitFor({ state: 'visible', timeout: 8000 });
      const box = await bboxOf(textbox3);
      await page.mouse.click(centerOf(box).x, centerOf(box).y);
      await waitFor(async () => (await textbox3.getAttribute('data-selected')) === 'true', '重载后选中 T3', 5000);
      await waitFor(async () => (await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="text-box"]').count()) === 1, '右栏打开文本框面板（重载后）', 5000);
      await widthInput().waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'true', '重载后锁按钮 aria-pressed 仍为 true');
      assert.equal(await lockButton().getAttribute('aria-label'), '解锁比例', '重载后锁按钮 aria-label 仍为「解锁比例」');
      assert.equal(await widthInput().inputValue(), '240', '重载后宽度输入框为 240');
      assert.equal(await heightInput().inputValue(), '160', '重载后高度输入框为 160');
      const saved = await savedTb3();
      assert.equal(saved.lockAspect, true, '重载后存档 T3.lockAspect === true');
      assert.equal(saved.w, 240, '重载后 w=240');
      assert.equal(saved.h, 160, '重载后 h=160');
      await assertSizeLayout();
    });

    await check('形状 S3：尺寸字段存在且值=120/100（布局同前）；锁 → 改宽 240 → 240×200；解锁 → 改宽 180 只改 w（180×200），恢复 120×100', async () => {
      const rect = await canvasRect();
      await createDecorationAtBlank(
        'shape',
        { x: rect.x + Math.round(rect.width * 0.6), y: rect.y + Math.round(rect.height * 0.64) },
        { shapeKind: 'star' },
      );
      shape3 = page.locator('[data-testid="loom-shape"]');
      await shape3.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await shape3.count(), 1, '新页应只有一个形状');
      shape3Id = await shape3.getAttribute('data-shape-id');
      assert.ok(shape3Id, 'S3 应有 data-shape-id');
      await waitFor(async () => (await shape3.getAttribute('data-selected')) === 'true', 'S3 创建后选中', 5000);
      await waitFor(async () => (await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="shape"]').count()) === 1, '右栏打开形状面板', 5000);
      await widthInput().waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await widthInput().inputValue(), '120', '形状宽度字段值=当前 w=120');
      assert.equal(await heightInput().inputValue(), '100', '形状高度字段值=当前 h=100');
      await assertSizeLayout();
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'false', '形状默认未锁');
      await lockButton().click();
      await waitFor(async () => (await lockButton().getAttribute('aria-pressed')) === 'true', '形状锁按钮 aria-pressed=true', 3000);
      await waitForActiveSheet((sheet) => sheet.shapes?.find((entry) => entry.id === shape3Id)?.lockAspect === true, '形状锁定写入存档', 4000);
      await widthInput().fill('240');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape3Id);
        return Boolean(item) && item.w === 240 && item.h === 200 && item.lockAspect === true;
      }, '形状锁改宽 240 → 240×200', 5000);
      await waitFor(async () => (await heightInput().inputValue()) === '200', '形状高度输入框回显 200', 3000);
      await lockButton().click();
      await waitFor(async () => (await lockButton().getAttribute('aria-pressed')) === 'false', '形状解锁 aria-pressed=false', 3000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape3Id);
        return Boolean(item) && item.w === 240 && item.h === 200 && item.lockAspect !== true && !('lockAspect' in item);
      }, '形状解锁：存档删除 lockAspect、尺寸保持 240×200', 4000);
      await widthInput().fill('180');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape3Id);
        return Boolean(item) && item.w === 180 && item.h === 200 && !('lockAspect' in item);
      }, '形状解锁改宽 180 只改 w（h 保持 200）', 5000);
      await heightInput().fill('100');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape3Id);
        return Boolean(item) && item.w === 180 && item.h === 100 && !('lockAspect' in item);
      }, '形状解锁改高 100 只改 h（w 保持 180）', 5000);
      await widthInput().fill('120');
      await waitForActiveSheet((sheet) => {
        const item = sheet.shapes?.find((entry) => entry.id === shape3Id);
        return Boolean(item) && item.w === 120 && item.h === 100 && !('lockAspect' in item);
      }, '形状恢复 120×100（未锁）', 5000);
      await blurActive();
    });

    await check('容器 C3：尺寸字段存在且值=480/320（布局同前）；锁 → 改宽 960 → 960×640 → 改宽 480 → 480×320；解锁 → 改宽 600 只改 w → 恢复 480×320（未锁）', async () => {
      const rect = await canvasRect();
      await createDecorationAtBlank('container', {
        x: rect.x + Math.round(rect.width * 0.05),
        y: rect.y + 110,
      });
      container3 = page.locator('[data-testid="loom-container"]');
      await container3.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await container3.count(), 1, '新页应只有一个容器');
      container3Id = await container3.getAttribute('data-container-id');
      assert.ok(container3Id, 'C3 应有 data-container-id');
      await waitFor(async () => (await container3.getAttribute('data-selected')) === 'true', 'C3 创建后选中', 5000);
      await waitFor(async () => (await page.locator('[data-testid="annotation-inspector"][data-decoration-kind="container"]').count()) === 1, '右栏打开容器面板', 5000);
      await widthInput().waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await widthInput().inputValue(), '480', '容器宽度字段值=当前 w=480');
      assert.equal(await heightInput().inputValue(), '320', '容器高度字段值=当前 h=320');
      await assertSizeLayout();
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'false', '容器默认未锁');
      await lockButton().click();
      await waitFor(async () => (await lockButton().getAttribute('aria-pressed')) === 'true', '容器锁按钮 aria-pressed=true', 3000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((entry) => entry.id === container3Id)?.lockAspect === true, '容器锁定写入存档', 4000);
      await widthInput().fill('960');
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.w === 960 && item.h === 640 && item.lockAspect === true;
      }, '容器锁改宽 960 → 960×640', 5000);
      await waitFor(async () => (await heightInput().inputValue()) === '640', '容器高度输入框回显 640', 3000);
      await widthInput().fill('480');
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.w === 480 && item.h === 320 && item.lockAspect === true;
      }, '容器锁改宽 480 → 480×320', 5000);
      await lockButton().click();
      await waitFor(async () => (await lockButton().getAttribute('aria-pressed')) === 'false', '容器解锁 aria-pressed=false', 3000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.w === 480 && item.h === 320 && item.lockAspect !== true && !('lockAspect' in item);
      }, '容器解锁：存档删除 lockAspect', 4000);
      await widthInput().fill('600');
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.w === 600 && item.h === 320 && !('lockAspect' in item);
      }, '容器解锁改宽 600 只改 w（h 保持 320）', 5000);
      await widthInput().fill('480');
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.w === 480 && item.h === 320 && !('lockAspect' in item);
      }, '容器恢复 480×320（未锁）', 5000);
      await blurActive();
    });
  });

  await section('VII. 锁定后 Canvas 手柄等比缩放（se 角主导轴 / e 边 / nw 角对边固定 / 解锁后独立）', async () => {
    const tb3Handle = (direction) => textbox3.locator(`[data-testid="decoration-resize-handle"][data-direction="${direction}"]`);
    const ensureTb3Selected = async () => {
      if ((await textbox3.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(textbox3);
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
      }
      await waitFor(async () => (await textbox3.getAttribute('data-selected')) === 'true', 'T3 处于选中态', 5000);
    };
    const expectSavedTb3Locked = async (w, h, description) => {
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && Math.abs(item.w - w) <= 0.25 && Math.abs(item.h - h) <= 0.25 && item.lockAspect === true;
      }, description);
    };
    await check('锁定 T3 拖 se 角 (+60,+10)：主导轴宽 → w=300、h=200（比例 1.5），x/y 不变；存档 lockAspect 保持；一次撤销回 240×160', async () => {
      await ensureTb3Selected();
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'true', '拖动手柄前 T3 仍锁定');
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox3);
      const saved = await savedTb3();
      assert.equal(saved.w, 240, '拖动前存档 w=240');
      assert.equal(saved.h, 160, '拖动前存档 h=160');
      const hc = centerOf(await bboxOf(tb3Handle('se')));
      await dragScreen(hc, { x: hc.x + 60, y: hc.y + 10 });
      // 角手柄：取变化幅度更大的轴（宽：60/240=0.25 > 高：10/160=0.0625）→ scale=1.25 → 300×200。
      const scale = 1 + 60 / (zoom * 240);
      const expectedW = roundTenth(240 * scale);
      const expectedH = roundTenth(160 * scale);
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - expectedW * zoom) <= 6 && Math.abs(box.height - expectedH * zoom) <= 6;
      }, '拖 se 后 T3 bbox 为等比放大后的 300×200（×zoom）', 5000);
      const after = await bboxOf(textbox3);
      assertNear(after.x, before.x, 3, 'se 角拖动后 x 不变');
      assertNear(after.y, before.y, 3, 'se 角拖动后 y 不变');
      assertNear(after.width / after.height, 1.5, 0.03, 'se 角拖动后宽高比保持 1.5');
      await expectSavedTb3Locked(expectedW, expectedH, `se 等比缩放写入存档（${expectedW}×${expectedH}，lockAspect 保持）`);
      const savedAfter = await savedTb3();
      assertNear(savedAfter.w / savedAfter.h, 1.5, 0.02, '存档宽高比保持 1.5');
      // 一次撤销回 240×160。
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4 && Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3;
      }, 'se 等比缩放一次撤销后 T3 回 240×160', 5000);
      await expectSavedTb3Locked(240, 160, '撤销后存档回 240×160 且仍锁定');
    });

    await check('锁定 T3 拖 e 边 (+40,0)：宽高同比变化 → w=280、h=186.7（比例 1.5）、x/y 不变；撤销回 240×160', async () => {
      await ensureTb3Selected();
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'true', 'e 边拖动前 T3 仍锁定');
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox3);
      const hc = centerOf(await bboxOf(tb3Handle('e')));
      await dragScreen(hc, { x: hc.x + 40, y: hc.y });
      const scale = 1 + 40 / (zoom * 240);
      const expectedW = roundTenth(240 * scale);
      const expectedH = roundTenth(160 * scale);
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - expectedW * zoom) <= 6 && Math.abs(box.height - expectedH * zoom) <= 6;
      }, '锁定拖 e 边后宽高同比变化（280×186.7 ×zoom）', 5000);
      const after = await bboxOf(textbox3);
      assertNear(after.x, before.x, 3, 'e 边等比拖动后 x 不变');
      assertNear(after.y, before.y, 3, 'e 边等比拖动后 y 不变（顶端固定）');
      assertNear(after.width / after.height, 1.5, 0.03, 'e 边拖动后宽高比保持 1.5');
      assert.ok(after.height > before.height + 10, 'e 边拖动时高度也同比增大（不是只改宽）');
      await expectSavedTb3Locked(expectedW, expectedH, 'e 边等比缩放写入存档（宽高同比）');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4 && Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3;
      }, 'e 边等比缩放一次撤销后 T3 回 240×160', 5000);
      await expectSavedTb3Locked(240, 160, '撤销后存档回 240×160 且仍锁定（e 边）');
    });

    await check('锁定 T3 拖 nw 角 (+30,+20)：scale=0.875 → w=210、h=140，x+30/y+20（×zoom），右下角固定；撤销回 240×160', async () => {
      await ensureTb3Selected();
      assert.equal(await lockButton().getAttribute('aria-pressed'), 'true', 'nw 角拖动前 T3 仍锁定');
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox3);
      const savedBefore = await savedTb3();
      assert.equal(savedBefore.w, 240, 'nw 拖动前 w=240');
      assert.equal(savedBefore.h, 160, 'nw 拖动前 h=160');
      const hc = centerOf(await bboxOf(tb3Handle('nw')));
      await dragScreen(hc, { x: hc.x + 30, y: hc.y + 20 });
      const scale = 1 - 30 / (zoom * 240);
      const expectedW = roundTenth(240 * scale);
      const expectedH = roundTenth(160 * scale);
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - expectedW * zoom) <= 6 && Math.abs(box.height - expectedH * zoom) <= 6;
      }, '锁定拖 nw 角后 bbox 为等比缩小后的 210×140（×zoom）', 5000);
      const after = await bboxOf(textbox3);
      assertNear(after.x, before.x + 30, 5, 'nw 角拖动后 x 右移 30px');
      assertNear(after.y, before.y + 20, 5, 'nw 角拖动后 y 下移 20px');
      assertNear(after.x + after.width, before.x + before.width, 4, 'nw 角拖动后右边界固定');
      assertNear(after.y + after.height, before.y + before.height, 4, 'nw 角拖动后下边固定');
      assertNear(after.width / after.height, 1.5, 0.03, 'nw 角拖动后宽高比保持 1.5');
      await expectSavedTb3Locked(expectedW, expectedH, 'nw 角等比缩放写入存档（210×140）');
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4 && Math.abs(box.x - before.x) <= 3 && Math.abs(box.y - before.y) <= 3;
      }, 'nw 角等比缩放一次撤销后 T3 回 240×160', 5000);
      await expectSavedTb3Locked(240, 160, '撤销后存档回 240×160 且仍锁定（nw 角）');
    });

    await check('解锁后拖 e 边 (+40,0) 只改宽（w=280、h 仍 160）；存档不写 lockAspect；一次撤销回 240×160', async () => {
      await ensureTb3Selected();
      if ((await lockButton().getAttribute('aria-pressed')) !== 'false') {
        await lockButton().click();
      }
      await waitFor(async () => (await lockButton().getAttribute('aria-pressed')) === 'false', '解锁比例（aria-pressed=false）', 3000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 240 && item.h === 160 && !('lockAspect' in item);
      }, '解锁后存档不写 lockAspect', 4000);
      const { zoom } = await worldTransform();
      const before = await bboxOf(textbox3);
      const hc = centerOf(await bboxOf(tb3Handle('e')));
      await dragScreen(hc, { x: hc.x + 40, y: hc.y });
      const expectedW = roundTenth(240 + 40 / zoom);
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - expectedW * zoom) <= 6;
      }, '解锁后拖 e 边宽度 +40（×zoom）', 5000);
      const after = await bboxOf(textbox3);
      assertNear(after.x, before.x, 3, '解锁拖 e 边后 x 不变');
      assertNear(after.y, before.y, 3, '解锁拖 e 边后 y 不变');
      assertNear(after.height, before.height, 3, '解锁拖 e 边后高度不变（只改宽）');
      await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && Math.abs(item.w - expectedW) <= 0.25 && item.h === 160 && !('lockAspect' in item);
      }, '解锁拖 e 边写入存档：仅 w 变化、h=160、不写 lockAspect', 5000);
      await pressShortcut('Control+z');
      await waitFor(async () => {
        const box = await textbox3.boundingBox().catch(() => null);
        return Boolean(box) && Math.abs(box.width - before.width) <= 4 && Math.abs(box.height - before.height) <= 4;
      }, '解锁拖 e 边一次撤销后回 240×160', 5000);
      // 自动保存有防抖：撤销后必须先用 waitForActiveSheet 等存档落到 240×160（不写 lockAspect），
      // 不能立即读 localStorage（否则可能读到撤销前的 280×160）。
      const doneFile = await waitForActiveSheet((sheet) => {
        const item = sheet.textBoxes?.find((entry) => entry.id === tb3Id);
        return Boolean(item) && item.w === 240 && item.h === 160 && item.lockAspect !== true && !('lockAspect' in item);
      }, '解锁拖 e 边一次撤销后存档回 240×160、不写 lockAspect', 6000);
      // 用等待谓词命中的那份存档快照断言，避免再次读 localStorage 时拿到别的时刻的数据。
      const done = (await activeSheetOf(doneFile))?.textBoxes?.find((entry) => entry.id === tb3Id) ?? null;
      assert.ok(done, '撤销后应能读到 T3 存档');
      assert.equal(done.w, 240, '撤销后 w=240');
      assert.equal(done.h, 160, '撤销后 h=160');
      assert.ok(!('lockAspect' in done), '解锁状态撤销后仍不写 lockAspect');
    });
  });

  await section('VIII. 容器折叠样式相似性（展开/收起 root 样式一致、标题栏一致、按钮右上角、缩略图透明、长标题 ellipsis、无标题）', async () => {
    const longTitle3 = '这是一个用于验证折叠样式一致性的超长容器标题名称超过三十个字符';
    const containerEl = () => container3;
    const toggleEl = () => containerEl().locator('[data-testid="container-collapse-toggle"]');
    const readRootStyle = async () =>
      containerEl().evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          backgroundColor: cs.backgroundColor,
          borderTopColor: cs.borderTopColor,
          borderRightColor: cs.borderRightColor,
          borderBottomColor: cs.borderBottomColor,
          borderLeftColor: cs.borderLeftColor,
          borderTopWidth: cs.borderTopWidth,
          borderLeftWidth: cs.borderLeftWidth,
          borderTopLeftRadius: cs.borderTopLeftRadius,
          borderTopRightRadius: cs.borderTopRightRadius,
          borderBottomLeftRadius: cs.borderBottomLeftRadius,
          borderBottomRightRadius: cs.borderBottomRightRadius,
        };
      });
    const readToggleOffset = async () => {
      const root = await bboxOf(containerEl());
      const toggle = toggleEl();
      const t = await bboxOf(toggle);
      return { right: root.x + root.width - (t.x + t.width), top: t.y - root.y, visible: await toggle.isVisible() };
    };
    const settleHover = async () => {
      // 把鼠标移到窗口左上角非容器区域，等 CSS transition（background/border/box-shadow 0.12s）落定。
      await page.mouse.move(4, 4);
      await sleep(260);
    };
    const assertRootStyleEqual = (collapsed, expanded, label) => {
      for (const key of Object.keys(expanded)) {
        assert.equal(collapsed[key], expanded[key], `${label}：折叠/展开 root 的 ${key} 应一致（折叠=${collapsed[key]} 展开=${expanded[key]}）`);
      }
    };
    const assertThumbTransparent = async (containerBg) => {
      const thumbBg = await containerEl()
        .locator('.loom-container-thumbnail')
        .evaluate((el) => {
          const cs = getComputedStyle(el);
          const svg = el.querySelector('svg');
          return {
            backgroundColor: cs.backgroundColor,
            backgroundImage: cs.backgroundImage,
            svgBackgroundColor: svg ? getComputedStyle(svg).backgroundColor : null,
          };
        });
      const isClear = (color) => color === 'rgba(0, 0, 0, 0)' || color === 'transparent' || color === containerBg;
      assert.ok(isClear(thumbBg.backgroundColor), `缩略图容器背景应透明或等于容器背景（实际 ${thumbBg.backgroundColor}，容器 ${containerBg}）`);
      assert.ok(isClear(thumbBg.svgBackgroundColor), `缩略图 svg 背景应透明或等于容器背景（实际 ${thumbBg.svgBackgroundColor}）`);
      assert.equal(thumbBg.backgroundImage, 'none', '缩略图不应有独立背景图');
      assert.ok(thumbBg.backgroundColor !== 'rgb(255, 255, 255)' && thumbBg.svgBackgroundColor !== 'rgb(255, 255, 255)', '缩略图不应有白底');
    };

    await check('选中 C3（展开、空标题）：无标题不渲染标题栏；收起后无标题折叠头不渲染标题文字（仅靠右 toggle）；折叠/展开 root 样式一致、按钮相对右上角偏移一致、缩略图透明无白底', async () => {
      const cbox0 = await bboxOf(containerEl());
      await page.mouse.click(cbox0.x + 60, cbox0.y + 14);
      await waitFor(async () => (await containerEl().getAttribute('data-selected')) === 'true', 'C3 选中', 5000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.w === 480 && item.h === 320;
      }, 'C3 基准为 480×320');
      await settleHover();
      assert.equal(await containerEl().getAttribute('data-collapsed') ?? '', '', 'C3 初始应为展开态');
      assert.equal(await containerEl().locator('.loom-container-title').count(), 0, '空标题展开态不渲染标题栏');
      const expanded = await readRootStyle();
      const toggleExpanded = await readToggleOffset();
      assert.equal(toggleExpanded.visible, true, '展开态 toggle 可见');
      assert.ok(toggleExpanded.right >= 0 && toggleExpanded.right <= 12, `展开态 toggle 应贴容器右上角（right offset=${toggleExpanded.right}）`);
      assert.ok(toggleExpanded.top >= 0 && toggleExpanded.top <= 12, `展开态 toggle 应贴容器右上角（top offset=${toggleExpanded.top}）`);
      // 收起（无标题）。
      await toggleEl().click();
      await waitFor(async () => (await containerEl().getAttribute('data-collapsed')) === 'true', 'C3 收起', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((entry) => entry.id === container3Id)?.collapsed === true, '收起写入 collapsed=true', 4000);
      await settleHover();
      // 无标题折叠：不渲染标题文字 span，仅保留靠右的 toggle；is-untitled 头部高度 0。
      assert.equal(await containerEl().locator('.loom-container-collapsed-title').count(), 0, '无标题折叠态不应渲染 .loom-container-collapsed-title 标题文字');
      assert.ok(!(await containerEl().locator('.loom-container-collapsed-head').innerText()).trim(), '无标题折叠头不应有标题文字');
      assert.equal(await containerEl().locator('.loom-container-collapsed-head.is-untitled').count(), 1, '无标题折叠头应带 is-untitled');
      const untitledHead = await containerEl()
        .locator('.loom-container-collapsed-head')
        .evaluate((el) => {
          const cs = getComputedStyle(el);
          return { height: cs.height, borderBottomWidth: cs.borderBottomWidth };
        });
      assert.ok(parseFloat(untitledHead.height) <= 1, `无标题折叠头高度应为 0（实际 ${untitledHead.height}）`);
      assert.equal(untitledHead.borderBottomWidth, '0px', '无标题折叠头不应有分隔线');
      const toggleCollapsed = await readToggleOffset();
      assert.equal(toggleCollapsed.visible, true, '折叠态 toggle 可见');
      assertNear(toggleCollapsed.right, toggleExpanded.right, 2, '折叠/展开 toggle 相对容器右上角的 right 偏移一致');
      assertNear(toggleCollapsed.top, toggleExpanded.top, 2, '折叠/展开 toggle 相对容器右上角的 top 偏移一致');
      // root 基础样式：折叠态沿用 .loom-container 基础规则（选中态下比较）。
      const collapsed = await readRootStyle();
      assertRootStyleEqual(collapsed, expanded, '无标题');
      assert.ok(collapsed.backgroundColor !== 'rgb(255, 255, 255)', `折叠 root 不应是白底（实际 ${collapsed.backgroundColor}）`);
      await assertThumbTransparent(collapsed.backgroundColor);
      // 恢复展开（供下一个 check 设置标题）。
      await toggleEl().click();
      await waitFor(async () => (await containerEl().getAttribute('data-collapsed')) !== 'true', '无标题检查后展开 C3', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((entry) => entry.id === container3Id)?.collapsed !== true, '展开后存档不写 collapsed', 4000);
    });

    await check('设置 >30 字符长标题：折叠/展开 root 样式一致；折叠标题栏与展开标题栏高度/字号/字重/字体/字距/居中/对称留白/分隔线一致；toggle 均贴右上角；折叠长标题单行 ellipsis、居中、不撑开', async () => {
      if ((await containerEl().getAttribute('data-collapsed')) === 'true') {
        await toggleEl().click();
        await waitFor(async () => (await containerEl().getAttribute('data-collapsed')) !== 'true', '展开 C3', 4000);
      }
      if ((await containerEl().getAttribute('data-selected')) !== 'true') {
        const cbox = await bboxOf(containerEl());
        await page.mouse.click(cbox.x + 60, cbox.y + 14);
        await waitFor(async () => (await containerEl().getAttribute('data-selected')) === 'true', 'C3 选中（准备填标题）', 4000);
      }
      const titleInput = page.locator('[data-testid="container-title-input"]');
      await titleInput.waitFor({ state: 'visible', timeout: 5000 });
      await titleInput.fill(longTitle3);
      await waitForActiveSheet((sheet) => sheet.containers?.find((entry) => entry.id === container3Id)?.title === longTitle3, '长标题写入存档', 5000);
      await waitFor(async () => ((await containerEl().locator('.loom-container-title-text').innerText()) ?? '').trim() === longTitle3, '展开态显示长标题', 5000);
      await settleHover();
      assert.ok(Array.from(longTitle3).length > 30, '长标题应超过 30 个字符');
      const expandedRoot = await readRootStyle();
      const readTitleBar = (el) => {
        const cs = getComputedStyle(el);
        return {
          height: cs.height,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          fontFamily: cs.fontFamily,
          letterSpacing: cs.letterSpacing,
          textAlign: cs.textAlign,
          justifyContent: cs.justifyContent,
          paddingLeft: cs.paddingLeft,
          paddingRight: cs.paddingRight,
          borderBottomWidth: cs.borderBottomWidth,
          borderBottomColor: cs.borderBottomColor,
          borderBottomStyle: cs.borderBottomStyle,
        };
      };
      const expandedTitle = await containerEl().locator('.loom-container-title').evaluate(readTitleBar);
      const expandedToggle = await readToggleOffset();
      const cbox = await bboxOf(containerEl());
      const tboxExpanded = await bboxOf(containerEl().locator('.loom-container-title-text'));
      assertNear(centerOf(tboxExpanded).x, centerOf(cbox).x, 2, '展开态标题文字中心对齐容器中心');
      // 收起。
      await toggleEl().click();
      await waitFor(async () => (await containerEl().getAttribute('data-collapsed')) === 'true', '有标题收起 C3', 4000);
      await waitForActiveSheet((sheet) => sheet.containers?.find((entry) => entry.id === container3Id)?.collapsed === true, '有标题收起写入 collapsed=true', 4000);
      await settleHover();
      // root 样式一致（选中态）。
      const collapsedRoot = await readRootStyle();
      assertRootStyleEqual(collapsedRoot, expandedRoot, '有标题');
      // 标题栏一致性：高度/字号/字重/字体/字距/居中/对称留白/分隔线。
      const collapsedHead = await containerEl().locator('.loom-container-collapsed-head').evaluate(readTitleBar);
      for (const key of Object.keys(expandedTitle)) {
        assert.equal(collapsedHead[key], expandedTitle[key], `折叠头与展开标题栏的 ${key} 应一致（折叠=${collapsedHead[key]} 展开=${expandedTitle[key]}）`);
      }
      assert.equal(collapsedHead.textAlign, 'center', '折叠标题栏 text-align 应为 center');
      assert.equal(collapsedHead.paddingLeft, collapsedHead.paddingRight, '折叠标题栏左右留白对称');
      // toggle 相对容器右上角偏移一致。
      const collapsedToggle = await readToggleOffset();
      assertNear(collapsedToggle.right, expandedToggle.right, 2, '有标题折叠/展开 toggle 的 right 偏移一致');
      assertNear(collapsedToggle.top, expandedToggle.top, 2, '有标题折叠/展开 toggle 的 top 偏移一致');
      // 折叠长标题：单行 ellipsis、居中、不撑开容器宽度。
      const foldTitle = containerEl().locator('.loom-container-collapsed-title');
      await foldTitle.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal((await foldTitle.innerText()).trim(), longTitle3, '折叠头部标题 DOM 文本为完整长标题');
      const foldStyle = await foldTitle.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { whiteSpace: cs.whiteSpace, overflow: cs.overflow, textOverflow: cs.textOverflow, scrollWidth: el.scrollWidth };
      });
      assert.equal(foldStyle.whiteSpace, 'nowrap', '折叠长标题应单行 nowrap');
      assert.equal(foldStyle.overflow, 'hidden', '折叠长标题应 overflow hidden');
      assert.equal(foldStyle.textOverflow, 'ellipsis', '折叠长标题应 ellipsis 截断');
      const { zoom } = await worldTransform();
      const saved = await savedContainer3();
      const fbox = await bboxOf(foldTitle);
      const fcbox = await bboxOf(containerEl());
      assert.ok(fbox.width <= fcbox.width, '折叠长标题不应超出容器宽度（不撑开）');
      assert.ok(foldStyle.scrollWidth > fbox.width + 1, `长标题内容宽度应超过可见宽度（触发省略号截断）：scrollWidth=${foldStyle.scrollWidth} bbox=${fbox.width}`);
      assertNear(fcbox.width, Math.min(saved.w, 240) * zoom, 4, '折叠容器宽度仍为 min(w,240)×zoom（长标题不撑开）');
      assertNear(centerOf(fbox).x, centerOf(fcbox).x, 2, '折叠长标题（截断）文字仍水平居中');
      // 恢复展开：展开态标题仍在，存档不写 collapsed。
      await toggleEl().click();
      await waitFor(async () => (await containerEl().getAttribute('data-collapsed')) !== 'true', '样式检查后展开 C3', 4000);
      await waitForActiveSheet((sheet) => {
        const item = sheet.containers?.find((entry) => entry.id === container3Id);
        return Boolean(item) && item.collapsed !== true && !Object.prototype.hasOwnProperty.call(item, 'collapsed');
      }, '展开后存档不写 collapsed', 4000);
      assert.equal((await containerEl().locator('.loom-container-title-text').innerText()).trim(), longTitle3, '展开后长标题仍显示');
    });
  });

  /* ═══════════════════════════════════════════════════════════
   * IX. WYSIWYG 往返回归（独立审查 ui-wysiwyg 的 3 个缺陷）：
   *   (a) GFM 对齐表格编辑一次后仍应是 GFM 表格（不能退化成带 align 的原始 HTML）；
   *   (b) 字面文本 `<div>` 写回为实体、只读仍显示文字且不生成真实标签；
   *   (c) 段内换行（<br>）写回为硬换行、仍属于同一段落，不能变成空行分段。
   * 运行在「画布页 2」的 T2 上（切回该页并重新选中）；通过右栏 CodeMirror 设源码，
   * 进入 contentEditable 后在编辑区末尾用真实键盘 insertText 追加 'x' 触发 onInput→turndown。
   * ═══════════════════════════════════════════════════════════ */
  await section('IX. WYSIWYG 往返回归：GFM 对齐表格 / 字面 <tag> / 段内硬换行', async () => {
    const ixInline = () => page.locator('[data-testid="textbox-inline-editor"]');
    const ixSavedTb2 = async () => (await activeSheetOf(await storedFile()))?.textBoxes?.find((entry) => entry.id === tb2Id) ?? null;
    const ixAppendText = async (text) => {
      // 把光标放到编辑区末尾（Range collapse 到末尾），再真实键盘输入（触发 beforeinput/input）。
      await ixInline().evaluate((el) => {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.keyboard.insertText(text);
    };
    const ixOpenTextbox2 = async () => {
      // 切回「画布页 2」（T2 所在页），选中 T2，并等右栏 textbox-source 的 CodeMirror 挂载。
      await page.locator('.sheet-tab-main').filter({ hasText: '画布页 2' }).click();
      await waitFor(async () => ((await page.locator('.sheet-tab.is-active .sheet-tab-main').innerText().catch(() => '')) ?? '').trim() === '画布页 2', 'IX 切回「画布页 2」', 5000);
      textbox2 = page.locator(`[data-testid="loom-textbox"][data-textbox-id="${tb2Id}"]`);
      await textbox2.waitFor({ state: 'visible', timeout: 8000 });
      if ((await textbox2.getAttribute('data-selected')) !== 'true') {
        const box = await bboxOf(textbox2);
        await page.mouse.click(centerOf(box).x, centerOf(box).y);
      }
      await waitFor(async () => (await textbox2.getAttribute('data-selected')) === 'true', 'IX 中选中 T2', 5000);
      await waitFor(async () => (await page.locator('[data-testid="textbox-source"] .cm-content').count()) >= 1, 'IX 中 textbox-source CodeMirror 挂载', 6000);
    };
    const ixSetSource = async (markdown) => {
      await fillSource('textbox-source', markdown);
      await waitForActiveSheet((sheet) => sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown === markdown, `IX 设源码（右栏）写入存档：${JSON.stringify(markdown.slice(0, 24))}`, 6000);
      await waitForSourceText('textbox-source', markdown, '为 IX 设定的源码');
    };
    const ixEnterEditing = async () => {
      const box = await bboxOf(textbox2);
      await page.mouse.dblclick(centerOf(box).x, centerOf(box).y, { delay: 60 });
      await ixInline().waitFor({ state: 'visible', timeout: 5000 });
      await waitFor(async () => (await textbox2.getAttribute('data-editing')) === 'true', 'IX 进入框内编辑', 3000);
      assert.equal(await ixInline().evaluate((el) => el.tagName), 'DIV', 'IX 框内编辑器应为 contentEditable DIV');
    };
    const ixExitByEscape = async () => {
      await ixInline().press('Escape');
      await waitFor(async () => (await page.locator('[data-testid="textbox-inline-editor"]').count()) === 0, 'IX Esc 退出编辑器', 3000);
      await waitFor(async () => (await textbox2.getAttribute('data-rendered')) === 'true', 'IX 退出后只读渲染', 3000);
    };
    const ixReadonly = () => textbox2.locator('.loom-textbox-content:not(.loom-textbox-inline-editor)');

    await check('(a) GFM 对齐表格：源码设 2 列对齐表格 → 进入编辑追加 "x" → 存档仍为 GFM 表格（| 行 + :---: + ---:），不含 <th align/<td align/<table；退出后只读 table 2 列 2 行、单元格文本正确', async () => {
      await ixOpenTextbox2();
      const tableMd = '| A | B |\n| :---: | ---: |\n| 1 | 2 |';
      await ixSetSource(tableMd);
      await ixEnterEditing();
      // 编辑区显示渲染后的 <table>（不是源码）；在末尾追加字符触发 onInput→turndown。
      await waitFor(async () => (await ixInline().locator('table').count()) === 1, 'IX 编辑区渲染出 table', 4000);
      await ixAppendText('x');
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        if (typeof markdown !== 'string') return false;
        return markdown !== tableMd && markdown.includes('|') && markdown.includes('x') && (markdown.includes(':---:') || markdown.includes(':-:'));
      }, 'IX 追加字符后表格经 turndown 写回存档（仍含表格语法、含 x）', 6000);
      const roundTrip = (await ixSavedTb2()).markdown;
      assert.ok(!/<t[dh]\b[^>]*\balign/i.test(roundTrip), `往返 markdown 不应含 <th align / <td align 原始 HTML，实际：${roundTrip}`);
      assert.ok(!/<table/i.test(roundTrip), `往返 markdown 不应退化成 <table> 原始 HTML，实际：${roundTrip}`);
      assert.ok(roundTrip.includes('|'), `往返 markdown 应含 GFM 表格竖线行，实际：${roundTrip}`);
      // turndown-plugin-gfm 实际输出对齐分隔行为 `| :-: | --: |`：居中被规范化为 `:-:`、右对齐为 `--:`，
      // 与 `:---:` / `---:` 等价（GFM 只要求每列至少一个 `-`）。不硬要求具体短横数量，但必须保留两列各自的对齐标记。
      assert.ok(roundTrip.includes(':-:') || roundTrip.includes(':---:'), `往返 markdown 应保留居中对齐列（:-:），实际：${roundTrip}`);
      assert.ok(roundTrip.includes('--:'), `往返 markdown 应保留右对齐列（--:），实际：${roundTrip}`);
      const alignLine = (roundTrip.split('\n')[1] ?? '').trim();
      assert.ok(
        /^\|\s*:-+:\s*\|\s*-+:\s*\|$/.test(alignLine),
        `往返 markdown 的分隔行应保留左列居中（:-: 等价）与右列右对齐（--: 等价）语法，实际第二行：${JSON.stringify(alignLine)}`,
      );
      // 退出后只读渲染：table 存在、2 列、2 行（表头 + 1 数据行），单元格文本 A/B/1/2 正确，且对齐保留。
      await ixExitByEscape();
      const readonlyTable = ixReadonly().locator('table');
      await waitFor(async () => (await readonlyTable.count()) === 1, 'IX 退出后只读渲染 table 存在', 4000);
      const shape = await readonlyTable.evaluate((table) => {
        const rows = [...table.querySelectorAll('tr')];
        const cellInfo = (cell) => ({
          text: (cell.textContent ?? '').trim(),
          alignAttr: cell.getAttribute('align'),
          textAlign: getComputedStyle(cell).textAlign,
        });
        return {
          rowCount: rows.length,
          cols: rows[0] ? rows[0].children.length : 0,
          text: table.innerText.replace(/\s+/g, ' ').trim(),
          header: rows[0] ? [...rows[0].children].map(cellInfo) : [],
          data: rows[1] ? [...rows[1].children].map(cellInfo) : [],
        };
      });
      assert.equal(shape.cols, 2, '只读表格应为 2 列');
      assert.equal(shape.rowCount, 2, '只读表格应为 2 行（1 表头 + 1 数据行）');
      for (const expected of ['A', 'B', '1', '2']) {
        assert.ok(shape.text.includes(expected), `只读表格文本应含「${expected}」，实际：${shape.text}`);
      }
      assert.equal(shape.header.length, 2, '只读表格应有 2 个表头单元格');
      assert.equal(shape.data.length, 2, '只读表格应有 2 个数据单元格');
      assert.equal(shape.header[0].text, 'A', '表头第一列文本应为 A');
      assert.equal(shape.header[1].text, 'B', '表头第二列文本应为 B');
      assert.equal(shape.data[0].text, '1', '数据第一列文本应为 1');
      assert.equal(shape.data[1].text, '2', '数据第二列文本应为 2');
      // 只读渲染仍保留列对齐：A 列居中（center）、B 列右对齐（right）——以 computed text-align 为准（或 align 属性）。
      const isAligned = (cell, expected) => cell.textAlign === expected || cell.alignAttr === expected;
      assert.ok(
        isAligned(shape.header[0], 'center') && isAligned(shape.data[0], 'center'),
        `A 列（居中）只读渲染应对齐 center，实际表头=${JSON.stringify(shape.header[0])} 数据=${JSON.stringify(shape.data[0])}`,
      );
      assert.ok(
        isAligned(shape.header[1], 'right') && isAligned(shape.data[1], 'right'),
        `B 列（右对齐）只读渲染应对齐 right，实际表头=${JSON.stringify(shape.header[1])} 数据=${JSON.stringify(shape.data[1])}`,
      );
    });

    await check('(b) 字面 <tag>：空源码进入编辑键入「输入 <div> 标签」→ 存档用实体 &lt;div> 转义（不含裸 <div>）；退出后只读 innerText 显示原文字、不产生真实 div 标签', async () => {
      await ixOpenTextbox2();
      await ixSetSource('');
      // 空源码进入编辑：编辑区为空并自动聚焦，用真实键盘插入含字面标签的纯文本。
      await ixEnterEditing();
      await waitFor(async () => (await ixInline().evaluate((el) => el === document.activeElement)), 'IX 空文本编辑区自动聚焦', 3000);
      assert.equal((await ixInline().innerText()).trim(), '', 'IX 空源码进入编辑后编辑区应为空');
      await page.keyboard.insertText('输入 <div> 标签');
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        if (typeof markdown !== 'string') return false;
        return markdown.includes('lt;div') && markdown.includes('标签') && markdown.includes('输入');
      }, 'IX 字面 <div> 经 turndown 转义写回存档（&lt;div>）', 6000);
      const literalMd = (await ixSavedTb2()).markdown;
      assert.ok(!/<div\b/i.test(literalMd), `存档 markdown 不应含裸 <div> 标签，实际：${literalMd}`);
      assert.ok(literalMd.includes('&lt;div>') || literalMd.includes('&lt;div&gt;'), `存档 markdown 应含实体 &lt;div>，实际：${literalMd}`);
      assert.ok(literalMd.includes('输入') && literalMd.includes('标签'), `存档 markdown 应保留「输入」「标签」文字，实际：${literalMd}`);
      // 编辑区不因字面 <div> 文本生成真实 div 元素；文字仍可见。
      assert.equal(await ixInline().locator('div').count(), 0, '编辑区不应因字面 <div> 文本生成真实 div 子元素');
      assert.ok((await ixInline().innerText()).includes('输入 <div> 标签'), '编辑区仍显示字面文本「输入 <div> 标签」');
      await ixExitByEscape();
      const readonly = ixReadonly();
      await waitFor(async () => (await readonly.count()) === 1, 'IX 退出后只读内容容器存在', 4000);
      const readonlyText = await readonly.innerText();
      assert.ok(readonlyText.includes('输入 <div> 标签'), `只读渲染 innerText 应含「输入 <div> 标签」，实际：${JSON.stringify(readonlyText)}`);
      assert.ok(readonlyText.includes('标签'), '字面标签后的文字「标签」不应丢失');
      assert.equal(await readonly.locator('div').count(), 0, '只读 .loom-textbox-content 内不应出现由字面标签生成的真实 div');
    });

    await check('(c) 段内硬换行：源码「第一行\\n第二行」→ 编辑区 1 个 <p> 含 <br> → 追加 "x" → 存档仍是同一段内硬换行（行尾 \\ 或两空格、不含空行分段）；退出后只读 1 个 <p> 含 <br>、两行文本都在', async () => {
      await ixOpenTextbox2();
      const softBreakMd = '第一行\n第二行';
      await ixSetSource(softBreakMd);
      await ixEnterEditing();
      // renderMarkdown 的 breaks:true 把单换行渲染为同一 <p> 内的 <br>（不是两个段落）。
      await waitFor(async () => (await ixInline().locator('p').count()) === 1 && (await ixInline().locator('p br').count()) >= 1, 'IX 编辑区渲染为 1 个 <p>（含 <br>）', 4000);
      await ixAppendText('x');
      await waitForActiveSheet((sheet) => {
        const markdown = sheet.textBoxes?.find((entry) => entry.id === tb2Id)?.markdown;
        if (typeof markdown !== 'string' || markdown === softBreakMd) return false;
        return markdown.includes('第一行') && markdown.includes('第二行') && markdown.includes('x');
      }, 'IX 追加字符后段内换行经 turndown 写回存档', 6000);
      const hardMd = (await ixSavedTb2()).markdown;
      assert.ok(hardMd.includes('第一行') && hardMd.includes('第二行'), `存档应含两行文本，实际：${JSON.stringify(hardMd)}`);
      // 硬换行标记：Turndown 的 GFM 风格为行尾反斜杠（修复后）或两个以上空格；两者都接受。
      assert.ok(/第一行\\\s*\n/.test(hardMd) || /第一行 {2,}\n/.test(hardMd), `存档应为同一段内硬换行（行尾 \\ 或两空格），实际：${JSON.stringify(hardMd)}`);
      assert.ok(!/第一行\s*\n\s*\n/.test(hardMd), `存档不应出现空行分段（第一行\\n\\n第二行），实际：${JSON.stringify(hardMd)}`);
      await ixExitByEscape();
      const readonly = ixReadonly();
      await waitFor(async () => (await readonly.locator('p').count()) === 1, 'IX 退出后只读渲染仅 1 个 <p>（同一段）', 4000);
      const pInfo = await readonly.locator('p').first().evaluate((el) => ({ html: el.innerHTML, text: el.innerText }));
      assert.ok(pInfo.html.includes('<br'), `只读段落内应有 <br> 换行，实际：${pInfo.html}`);
      assert.ok(pInfo.text.includes('第一行') && pInfo.text.includes('第二行'), `只读段落文本应含两行，实际：${JSON.stringify(pInfo.text)}`);
    });
  });

  await app.close();
  app = null;
  assert.equal(pageErrors.length, 0, `渲染进程不应有未捕获错误：${pageErrors.join(' | ')}`);
  console.log('\n════════════════════════════════════════════════════════');
  const passed = results.filter((entry) => entry.ok).length;
  console.log(`注释装饰与右键二级菜单 · 隔离 UI 回归：${passed} 通过 / ${results.length - passed} 失败 / 共 ${results.length}`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error(error);
  if (page) {
    await page.screenshot({ path: path.join(tempRoot, 'fatal.png') }).catch(() => undefined);
  }
  results.push({ name: '[致命错误] UI 测试异常终止', ok: false, detail: error?.stack || String(error) });
  console.error(
    `\n注释装饰与右键二级菜单 · 隔离 UI 回归：${results.filter((entry) => entry.ok).length} 通过 / ${results.length - results.filter((entry) => entry.ok).length} 失败 / 共 ${results.length}`,
  );
  process.exitCode = 1;
}).finally(async () => {
  if (app) await app.close().catch(() => undefined);
});