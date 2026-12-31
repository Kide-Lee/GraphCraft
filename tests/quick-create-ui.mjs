#!/usr/bin/env node
/**
 * 卡片虚影快速创建 · 隔离 Electron UI 回归。
 *
 * 运行：npm run build && node tests/quick-create-ui.mjs
 * 隔离：GRAPHCRAFT_USER_DATA_DIR 指向 tests/.tmp-ghost-create-ui/user-data（独立临时目录），
 *       启动后断言 Electron userData 确实落在该目录；全程不读写用户真实实例数据；
 *       测试结束删除自建临时目录。
 * 默认显示真实窗口（不等 rAF 节流）；可加 --headless 走隐藏窗口回退。
 *
 * 覆盖真实 UI 链路：
 *  1. 从示例「配方 / 铁矿开采」右键拖出箭头：原卡下方出现 物品 / 建筑 / 科技 三张虚影，
 *     位于源卡下方、整行居中、尺寸小于实体卡、内容只有类型名与类型图标；
 *  2. 悬停虚影高亮、预览线进入命中态；空白处松手虚影消失且不改数据；
 *  3. 落到 物品 虚影：创建新物品卡片，配方.产物[新物品]=1，引用箭头出现，新卡被选中；
 *  4. Ctrl+Z 一次同时撤销新卡片与引用写入，Ctrl+Shift+Z 重做恢复（原子性）；
 *  5. 从 物品 / 铁矿石 落到 配方 虚影：创建新配方且其 原料 指向原物品（值 1）；
 *  6. 在当前页隐藏 物品 类型后，配方 的虚影不再包含 物品（只剩 建筑 / 科技）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, 'tests', '.tmp-ghost-create-ui');
const userDataDir = path.join(tempRoot, 'user-data');
const STORAGE_KEY = 'recipe-loom:project:v3';
// 默认启动仓库根目录的构建；可用 GRAPHCRAFT_UI_APP_ROOT 指向一份等价的应用根目录
// （例如受限环境下 dist 不可写、构建到别处的副本）以复用同一套真实 UI 流程。
const launchRoot = process.env.GRAPHCRAFT_UI_APP_ROOT
  ? path.resolve(process.env.GRAPHCRAFT_UI_APP_ROOT)
  : root;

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

/* ── DOM / 交互小工具 ─────────────────────────────────────── */

function card(typeName, elementName) {
  return page.locator(
    `[data-testid="element-card"][data-element-type="${typeName}"][data-element-name="${elementName}"]`,
  );
}

async function ghostNames() {
  return page
    .locator('[data-testid="ghost-card"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-loom-ghost-type')));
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

/** 按在卡片中心并向右下移动一点（进入连线态），不松手。 */
async function beginRightDrag(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('右键拖拽的起点卡片不可见');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + 8, y + 8, { steps: 4 });
  return { x, y };
}

async function moveToCenter(locator, steps = 12) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('目标不可见');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps });
  return box;
}

/** 找到一个只落在画布背景上的点（用于松手取消 / 点击空白）。 */
async function blankCanvasPoint() {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]');
    if (!canvas) return null;
    for (let y = window.innerHeight - 90; y > 90; y -= 30) {
      for (let x = window.innerWidth - 60; x > 360; x -= 30) {
        const el = document.elementFromPoint(x, y);
        if (el && el.classList.contains('canvas-root')) return { x, y };
      }
    }
    return null;
  });
}

async function closeRail() {
  if ((await page.locator('[data-testid="rail-back"]').count()) === 0) return;
  await page.locator('[data-testid="rail-back"]').click();
  await waitFor(
    async () => (await page.locator('[data-testid="rail-back"]').count()) === 0,
    '左栏收起到常驻按钮',
    5000,
  );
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

  await section('隔离启动与示例准备', async () => {
    await check('Electron userData 指向隔离临时目录（不触碰用户真实实例）', async () => {
      const actual = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
      assert.equal(
        path.resolve(actual).toLowerCase(),
        path.resolve(userDataDir).toLowerCase(),
        `userData 应为隔离目录：${userDataDir}，实际 ${actual}`,
      );
      assert.ok(page.url().startsWith('file://'), `应加载本地构建页面，实际 ${page.url()}`);
    });

    await check('通过真实菜单载入示例工程并等待自动保存', async () => {
      await loadExampleProject();
      await waitForFile(
        (file) => Boolean(file?.types?.['配方']?.['铁矿开采']) && Boolean(file?.types?.['物品']?.['铁矿石']),
        '示例工程自动保存',
      );
    });
  });

  const startFile = await storedFile();
  const initialItemNames = new Set(Object.keys(startFile.types['物品'] ?? {}));
  const initialCardCount = await page.locator('[data-testid="element-card"]').count();
  let createdItemName = '';
  let createdRecipeName = '';

  await section('右键拖拽出现候选虚影', async () => {
    await check('从配方卡右键拖出箭头：原卡下方出现 物品 / 建筑 / 科技 虚影，更小且只含类型名+图标', async () => {
      const source = card('配方', '铁矿开采');
      await source.waitFor({ timeout: 5000 });
      const sourceBox = await source.boundingBox();
      assert.ok(sourceBox, '源卡片应可见');
      await beginRightDrag(source);
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 3,
        '三张虚影出现',
        5000,
      );
      assert.ok(
        (await page.locator('[data-testid="canvas"]').getAttribute('class')).includes('is-connecting'),
        '应处于连线状态',
      );
      assert.deepEqual(await ghostNames(), ['物品', '建筑', '科技'], '虚影按 doc.types 顺序列出相关类型');
      assert.equal(await page.locator('[data-testid="ghost-card"][data-loom-card]').count(), 0, '虚影不应标记为实体卡');
      await waitFor(
        async () => {
          const opacities = await page
            .locator('[data-testid="ghost-card"]')
            .evaluateAll((elements) => elements.map((element) => Number(getComputedStyle(element).opacity)));
          return opacities.length === 3 && opacities.every((value) => value > 0.4 && value < 1);
        },
        '虚影整体半透明（不透明度在 (0.4, 1)）',
        2000,
      );
      const ghosts = await page.locator('[data-testid="ghost-card"]').evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const nameStyle = getComputedStyle(element.querySelector('.loom-ghost-name'));
          const iconStyle = getComputedStyle(element.querySelector('.loom-ghost-icon'));
          return {
            type: element.getAttribute('data-loom-ghost-type'),
            x: rect.x,
            y: rect.y,
            w: rect.width,
            h: rect.height,
            text: (element.textContent || '').trim(),
            icon: Boolean(element.querySelector('.icon-display')),
            opacity: Number(style.opacity),
            computedWidth: parseFloat(style.width),
            nameOverflow: nameStyle.overflow,
            nameTextOverflow: nameStyle.textOverflow,
            nameWhiteSpace: nameStyle.whiteSpace,
            iconWidth: parseFloat(iconStyle.width),
          };
        }),
      );
      for (const ghost of ghosts) {
        assert.ok(ghost.w < sourceBox.width, `虚影宽 ${ghost.w} 应小于实体卡宽 ${sourceBox.width}`);
        assert.ok(ghost.h < sourceBox.height, `虚影高 ${ghost.h} 应小于实体卡高 ${sourceBox.height}`);
        assert.ok(ghost.computedWidth <= 96, `虚影计算宽度 ${ghost.computedWidth} 应 ≤ 96`);
        assert.ok(
          ghost.y >= sourceBox.y + sourceBox.height - 0.5,
          `虚影应在源卡片下方：虚影 ${JSON.stringify(ghost)}，源卡 ${JSON.stringify(sourceBox)}`,
        );
        assert.equal(ghost.text, ghost.type, '虚影内容只能是类型名称');
        assert.ok(ghost.icon, '虚影应包含类型图标');
        assert.ok(
          ghost.opacity > 0.4 && ghost.opacity < 1,
          `虚影应有透明度且仍可见：${ghost.opacity}`,
        );
        assert.equal(ghost.nameOverflow, 'hidden', '类型名溢出裁掉');
        assert.equal(ghost.nameTextOverflow, 'ellipsis', '类型名过长显示省略号');
        assert.equal(ghost.nameWhiteSpace, 'nowrap', '类型名单行不换行');
        assert.equal(ghost.iconWidth, 14, '缩短后类型图标保持 14px 不被挤掉');
      }
      const rowLeft = Math.min(...ghosts.map((ghost) => ghost.x));
      const rowRight = Math.max(...ghosts.map((ghost) => ghost.x + ghost.w));
      const rowCenter = (rowLeft + rowRight) / 2;
      const sourceCenter = sourceBox.x + sourceBox.width / 2;
      assert.ok(
        Math.abs(rowCenter - sourceCenter) <= 1.5,
        `虚影行应居中于源卡：${rowCenter} vs ${sourceCenter}`,
      );
      assert.equal(await page.locator('.loom-el-card.is-connect-target').count(), 0, '虚影命中不应高亮实体卡');
    });

    await check('箭头悬停虚影时高亮该虚影；移到空白松手后虚影消失且不改数据', async () => {
      const beforeTypes = JSON.stringify((await storedFile()).types);
      await moveToCenter(page.locator('[data-testid="ghost-card"][data-loom-ghost-type="物品"]'));
      await waitFor(
        async () =>
          (await page.locator('.loom-ghost-card.is-connect-target[data-loom-ghost-type="物品"]').count()) === 1,
        '物品虚影高亮',
        3000,
      );
      await waitFor(
        async () => {
          const opacity = await page
            .locator('.loom-ghost-card.is-connect-target[data-loom-ghost-type="物品"]')
            .evaluate((element) => Number(getComputedStyle(element).opacity));
          return Math.abs(opacity - 1) < 0.001;
        },
        '命中悬停的虚影恢复不透明（opacity = 1）',
        2000,
      );
      assert.ok(
        (await page.locator('.loom-connect-svg').getAttribute('class')).includes('has-target'),
        '预览线应进入命中态',
      );
      const blank = await blankCanvasPoint();
      assert.ok(blank, '应找到空白释放点');
      await page.mouse.move(blank.x, blank.y, { steps: 8 });
      await page.mouse.up({ button: 'right' });
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 0,
        '松手后虚影消失',
        3000,
      );
      await page.waitForTimeout(300);
      assert.equal(JSON.stringify((await storedFile()).types), beforeTypes, '空白松手不应改动业务数据');
      assert.equal(await page.locator('[data-testid="element-card"]').count(), initialCardCount, '不应新增卡片');
    });
  });

  await section('落到虚影：创建卡片并写入引用', async () => {
    await check('配方 → 物品虚影：新物品出现，配方.产物[新物品]=1，引用箭头出现，新卡被选中', async () => {
      const source = card('配方', '铁矿开采');
      await beginRightDrag(source);
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 3,
        '虚影出现',
        5000,
      );
      await moveToCenter(page.locator('[data-testid="ghost-card"][data-loom-ghost-type="物品"]'));
      await waitFor(
        async () =>
          (await page.locator('.loom-ghost-card.is-connect-target[data-loom-ghost-type="物品"]').count()) === 1,
        '物品虚影高亮',
        3000,
      );
      await page.mouse.up({ button: 'right' });
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 0,
        '虚影消失',
        3000,
      );
      const file = await waitForFile((candidate) => {
        const names = Object.keys(candidate.types['物品'] ?? {});
        const outputs = candidate.types['配方']?.['铁矿开采']?.['产物'] ?? {};
        return (
          names.length === initialItemNames.size + 1 &&
          names.some((name) => !initialItemNames.has(name)) &&
          Object.keys(outputs).some((name) => !initialItemNames.has(name))
        );
      }, '创建新物品并写入配方.产物');
      createdItemName = Object.keys(file.types['物品']).find((name) => !initialItemNames.has(name)) ?? '';
      assert.ok(createdItemName, '应创建出新物品');
      assert.equal(file.types['配方']['铁矿开采']['产物'][createdItemName], 1, '产物值应为默认 1');
      await card('物品', createdItemName).waitFor({ timeout: 5000 });
      await waitFor(
        async () =>
          (await page.locator(
            `.loom-el-card.is-selected[data-element-type="物品"][data-element-name="${createdItemName}"]`,
          ).count()) === 1,
        '新卡片被选中',
        3000,
      );
      await waitFor(
        async () =>
          (await page.locator(
            `[data-testid="reference-arrow"][data-from-type="配方"][data-from-name="铁矿开采"][data-to-type="物品"][data-to-name="${createdItemName}"]`,
          ).count()) === 1,
        '出现 配方→新物品 的引用箭头',
        5000,
      );
      assert.equal(await page.locator('[data-testid="ghost-card"]').count(), 0, '松手后不应残留虚影');
    });

    await check('Ctrl+Z 一次同时撤销新卡片与引用写入，Ctrl+Shift+Z 重做恢复', async () => {
      const blank = await blankCanvasPoint();
      assert.ok(blank, '应找到空白点');
      await page.mouse.click(blank.x, blank.y);
      await page.keyboard.press('Control+z');
      await waitForFile((candidate) => {
        const names = Object.keys(candidate.types['物品'] ?? {});
        const outputs = candidate.types['配方']?.['铁矿开采']?.['产物'] ?? {};
        return names.length === initialItemNames.size && !(createdItemName in outputs);
      }, '一次撤销同时回退新卡片与引用写入');
      await waitFor(
        async () => (await card('物品', createdItemName).count()) === 0,
        '新卡片从画布消失',
        3000,
      );
      await page.keyboard.press('Control+Shift+z');
      await waitForFile(
        (candidate) =>
          Boolean(candidate.types['物品']?.[createdItemName]) &&
          candidate.types['配方']['铁矿开采']['产物']?.[createdItemName] === 1,
        '重做恢复卡片与引用',
      );
      await card('物品', createdItemName).waitFor({ timeout: 5000 });
    });
  });

  await section('入向引用与隐藏类型', async () => {
    await check('物品 → 配方虚影：创建配方并把原料指向原物品（值 1）', async () => {
      const recipeNamesBefore = new Set(Object.keys((await storedFile()).types['配方'] ?? {}));
      const source = card('物品', '铁矿石');
      await source.waitFor({ timeout: 5000 });
      await beginRightDrag(source);
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 1,
        '仅出现配方虚影',
        5000,
      );
      assert.deepEqual(await ghostNames(), ['配方'], '物品类型只被配方引用，虚影应只有配方');
      await moveToCenter(page.locator('[data-testid="ghost-card"][data-loom-ghost-type="配方"]'));
      await waitFor(
        async () =>
          (await page.locator('.loom-ghost-card.is-connect-target[data-loom-ghost-type="配方"]').count()) === 1,
        '配方虚影高亮',
        3000,
      );
      await page.mouse.up({ button: 'right' });
      const file = await waitForFile(
        (candidate) => Object.keys(candidate.types['配方'] ?? {}).length === recipeNamesBefore.size + 1,
        '创建新配方',
      );
      createdRecipeName = Object.keys(file.types['配方']).find((name) => !recipeNamesBefore.has(name)) ?? '';
      assert.ok(createdRecipeName, '应创建出新配方');
      assert.equal(
        file.types['配方'][createdRecipeName]['原料']?.['铁矿石'],
        1,
        '新配方.原料[铁矿石] 应为 1',
      );
      assert.deepEqual(file.types['配方'][createdRecipeName]['产物'] ?? {}, {}, '新配方.产物应为空');
      await card('配方', createdRecipeName).waitFor({ timeout: 5000 });
      await waitFor(
        async () =>
          (await page.locator(
            `[data-testid="reference-arrow"][data-from-type="物品"][data-from-name="铁矿石"][data-to-type="配方"][data-to-name="${createdRecipeName}"]`,
          ).count()) === 1,
        '出现 铁矿石→新配方 的引用箭头',
        5000,
      );
    });

    await check('隐藏 物品 类型后，配方 的虚影不再包含 物品', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click();
      await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="sidebar-toggle-type-visible"]').click();
      await waitFor(
        async () => (await page.locator('[data-testid="element-card"][data-element-type="物品"]').count()) === 0,
        '物品卡片在当前页隐藏',
        5000,
      );
      await closeRail();
      const source = card('配方', '铁矿开采');
      await beginRightDrag(source);
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 2,
        '剩余两张虚影',
        5000,
      );
      const names = await ghostNames();
      assert.ok(!names.includes('物品'), `隐藏的 物品 不应出现：${JSON.stringify(names)}`);
      assert.deepEqual(names, ['建筑', '科技'], '配方仍应列出 建筑 / 科技 虚影');
      const blank = await blankCanvasPoint();
      await page.mouse.move(blank.x, blank.y, { steps: 6 });
      await page.mouse.up({ button: 'right' });
      await waitFor(
        async () => (await page.locator('[data-testid="ghost-card"]').count()) === 0,
        '取消后虚影消失',
        3000,
      );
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
  console.error(`\n卡片虚影 UI 回归失败：${failed.length}/${results.length}`);
  process.exit(1);
}
console.log(`\n卡片虚影 UI 回归通过：${results.length}/${results.length}`);
