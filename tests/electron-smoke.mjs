/**
 * Electron 桌面版冒烟测试（真实启动主进程与窗口，不是浏览器模拟）。
 *
 * 运行：npm run test:electron
 * 覆盖：加载打包后的 dist、渲染示例画布、安全边界、原生菜单、
 *       JSON / PNG 导出写入与取消、窗口关闭后的数据持久化。
 *
 * 在没有系统桌面沙箱的嵌套环境（如某些 CI / 沙箱终端）里，可用
 * RECIPE_LOOM_DISABLE_SANDBOX=1 为测试启动 Chromium 加上 --no-sandbox；
 * 这只影响本测试进程，不会改变应用正常启动时的沙箱设置。
 *
 * 设置 RECIPE_LOOM_SMOKE_EXECUTABLE 可把同一套检查指向打包后的可执行文件
 * （例如 release/win-unpacked/Recipe Loom.exe），验证 asar 打包产物。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, '.tmp', 'electron-smoke');
const userDataDir = path.join(tempRoot, 'user-data');
const jsonPath = path.join(tempRoot, 'export-json.recipe-loom.json');
const pngPath = path.join(tempRoot, 'export-png.png');
const screenshotPath = path.join(tempRoot, 'window.png');

const results = [];
const buckets = { pageErrors: [], consoleErrors: [] };
let app = null;
let page = null;
let logs = '';

function check(condition, message) {
  assert.ok(condition, message);
  results.push(message);
}

function logProcess(child, label) {
  child.stdout?.on('data', (chunk) => {
    logs += `[${label} stdout] ${chunk}`;
  });
  child.stderr?.on('data', (chunk) => {
    logs += `[${label} stderr] ${chunk}`;
  });
}

async function waitFor(predicate, description, timeoutMs = 15000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`等待超时：${description}`);
}

/** 启动一个真实的 Electron 窗口，并等待示例画布渲染完成。 */
async function openApp(label) {
  const env = { ...process.env };
  // 防止从外层 Electron 进程继承的 Node 模式把桌面版当作 node 脚本运行。
  delete env.ELECTRON_RUN_AS_NODE;
  env.RECIPE_LOOM_USER_DATA_DIR = userDataDir;
  const packagedExecutable = process.env.RECIPE_LOOM_SMOKE_EXECUTABLE?.trim();
  const args = packagedExecutable ? [] : [root];
  if (process.env.RECIPE_LOOM_DISABLE_SANDBOX === '1') args.push('--no-sandbox');

  const launchOptions = { args, cwd: root, env, timeout: 40000 };
  if (packagedExecutable) launchOptions.executablePath = path.resolve(root, packagedExecutable);
  const electronApp = await electron.launch(launchOptions);
  logProcess(electronApp.process(), label);
  const windowPage = await electronApp.firstWindow({ timeout: 30000 });
  windowPage.on('pageerror', (error) => buckets.pageErrors.push(`[${label}] ${error.message}`));
  windowPage.on('console', (message) => {
    if (message.type() === 'error') buckets.consoleErrors.push(`[${label}] ${message.text()}`);
  });
  await windowPage.waitForSelector('.topbar', { timeout: 30000 });
  await windowPage.locator('.recipe-node').first().waitFor({ timeout: 30000 });
  await waitFor(
    async () =>
      (await windowPage.locator('.recipe-node').count()) === 9 &&
      (await windowPage.locator('.item-node').count()) === 9 &&
      (await windowPage.locator('.edge-group').count()) === 19,
    '示例画布渲染（9 配方 / 9 物品 / 19 连线）',
  );
  app = electronApp;
  page = windowPage;
  return { app: electronApp, page: windowPage };
}

try {
  // 每次从干净的用户数据目录开始。
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  /* ── 第一次启动 ─────────────────────────────────────────── */
  await openApp('首次启动');
  check((await page.title()) === '配方织机 · Recipe Loom', '窗口加载 dist 页面，标题正确');
  check(
    await page.evaluate(() => typeof window.recipeLoom?.saveExport === 'function'),
    'preload 注入受限的桌面导出接口',
  );
  check(
    await page.evaluate(
      () => typeof window.require === 'undefined' && typeof window.process === 'undefined',
    ),
    '渲染层没有 Node.js 的 require / process',
  );
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  check(
    Boolean(csp && csp.includes("script-src 'self'") && !csp.includes("script-src 'self' 'unsafe-inline'")),
    '生产 CSP 不允许内联脚本',
  );
  check(
    (await page.evaluate(() => document.documentElement.dataset.theme)) !== undefined,
    '主题与 React 界面已正常挂载',
  );

  /* ── 自绘标题栏与窗口按钮 ───────────────────────────────── */
  const windowState = () =>
    app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return {
        bounds: win.getBounds(),
        contentBounds: win.getContentBounds(),
        maximized: win.isMaximized(),
        minimized: win.isMinimized(),
      };
    });
  const initialWindow = await windowState();
  check(
    JSON.stringify(initialWindow.bounds) === JSON.stringify(initialWindow.contentBounds),
    '窗口没有系统边框，内容区与窗口边界一致（自绘标题栏）',
  );
  const titlebarRegions = await page.evaluate(() => {
    const region = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return 'missing';
      const style = getComputedStyle(element);
      for (const property of ['-webkit-app-region', 'app-region']) {
        const value = style.getPropertyValue(property).trim();
        if (value) return value;
      }
      return '';
    };
    return {
      topbar: region('.topbar'),
      projectName: region('.project-name-input'),
      tabs: region('.sheet-tabs'),
      control: region('.window-control'),
    };
  });
  check(
    titlebarRegions.topbar === 'drag' &&
      titlebarRegions.projectName === 'no-drag' &&
      titlebarRegions.tabs === 'no-drag' &&
      titlebarRegions.control === 'no-drag',
    '顶栏是可拖动标题栏，输入框 / 标签页 / 窗口按钮不是拖动区域',
  );
  const windowControlGroup = page.locator('.window-controls');
  check(
    (await windowControlGroup.getByRole('button').count()) === 3 &&
      (await windowControlGroup.getByRole('button', { name: '最小化', exact: true }).count()) === 1 &&
      (await windowControlGroup.getByRole('button', { name: '最大化', exact: true }).count()) === 1 &&
      (await windowControlGroup.getByRole('button', { name: '关闭', exact: true }).count()) === 1,
    '自绘窗口控制组包含最小化、最大化、关闭三个按钮',
  );

  const menu = await app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()?.items ?? [];
    return items.map((item) => ({
      label: item.label,
      submenu: item.submenu?.items.map((child) => child.label) ?? [],
    }));
  });
  const menuLabels = menu.map((item) => item.label);
  check(
    ['文件', '编辑', '视图', '帮助'].every((label) => menuLabels.includes(label)),
    '应用菜单数据仍注册文件 / 编辑 / 视图 / 帮助（Windows 不再显示系统菜单栏）',
  );
  const editMenu = menu.find((item) => item.label === '编辑');
  check(
    Boolean(editMenu && editMenu.submenu.includes('粘贴') && !editMenu.submenu.includes('撤销')),
    '编辑菜单不抢占画布自己的撤销 / 重做',
  );

  await page.screenshot({ path: screenshotPath });
  check(fs.statSync(screenshotPath).size > 10000, 'Electron 窗口截图成功');

  /* ── 自绘最小化 / 最大化还原按钮的真实行为 ─────────────── */
  await windowControlGroup.getByRole('button', { name: '最小化', exact: true }).click();
  await waitFor(async () => (await windowState()).minimized, '窗口最小化');
  check(true, '点击自绘最小化按钮会最小化窗口');
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.restore();
    win.show();
    win.focus();
  });
  await waitFor(async () => !(await windowState()).minimized, '窗口从最小化恢复');

  await windowControlGroup.getByRole('button', { name: '最大化', exact: true }).click();
  await waitFor(async () => (await windowState()).maximized, '窗口最大化');
  await windowControlGroup.locator('[aria-label="还原"]').waitFor({ timeout: 5000 });
  check(
    (await windowControlGroup.getAttribute('data-maximized')) === 'true' &&
      (await windowControlGroup.locator('[aria-label="还原"]').count()) === 1,
    '点击最大化后窗口最大化，按钮切换为还原状态',
  );
  await windowControlGroup.getByRole('button', { name: '还原', exact: true }).click();
  await waitFor(async () => !(await windowState()).maximized, '窗口取消最大化');
  await windowControlGroup.locator('[aria-label="最大化"]').waitFor({ timeout: 5000 });
  check(
    (await windowControlGroup.getAttribute('data-maximized')) === 'false' &&
      (await windowControlGroup.locator('[aria-label="最大化"]').count()) === 1,
    '点击还原后窗口恢复原大小，按钮切回最大化状态',
  );

  /* ── 原生保存：JSON 与 PNG ─────────────────────────────── */
  await app.evaluate(
    ({ dialog }, paths) => {
      globalThis.__rlSmoke = { saves: [], nextPath: paths.json, cancel: false };
      dialog.showSaveDialog = async (...args) => {
        const options = args[args.length - 1];
        globalThis.__rlSmoke.saves.push({
          title: options.title,
          defaultPath: options.defaultPath,
          filters: options.filters,
        });
        if (globalThis.__rlSmoke.cancel) return { canceled: true };
        return { canceled: false, filePath: globalThis.__rlSmoke.nextPath };
      };
    },
    { json: jsonPath, png: pngPath },
  );

  await page.getByRole('button', { name: '导出' }).click();
  await page.getByRole('menuitem', { name: /JSON 备份/ }).click();
  await page.locator('.toast-message').filter({ hasText: 'JSON 备份已导出' }).waitFor({ timeout: 15000 });
  await waitFor(() => fs.existsSync(jsonPath), 'JSON 导出文件写入磁盘');
  const exportedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  check(
    exportedJson.app === 'recipe-loom' &&
      exportedJson.recipes.length === 9 &&
      exportedJson.items.length === 9 &&
      exportedJson.edges.length === 19,
    '原生 JSON 导出包含 9 个配方、9 个物品与 19 条连线',
  );

  await app.evaluate(
    (_electron, paths) => {
      globalThis.__rlSmoke.nextPath = paths.png;
    },
    { png: pngPath },
  );
  await page.getByRole('button', { name: '导出' }).click();
  await page.getByRole('menuitem', { name: /PNG 高清图/ }).click();
  await page
    .locator('.toast-message')
    .filter({ hasText: 'PNG 高清图已导出' })
    .waitFor({ timeout: 30000 });
  await waitFor(() => fs.existsSync(pngPath), 'PNG 导出文件写入磁盘');
  const png = fs.readFileSync(pngPath);
  check(
    png.length > 10000 &&
      png[0] === 0x89 &&
      png[1] === 0x50 &&
      png[2] === 0x4e &&
      png[3] === 0x47,
    '原生 PNG 导出写入有效的 PNG 文件',
  );
  const pngWidth = png.readUInt32BE(16);
  const pngHeight = png.readUInt32BE(20);
  check(pngWidth > 1000 && pngHeight > 500, `PNG 为 2× 高清导出（${pngWidth}×${pngHeight}）`);

  const saveCalls = await app.evaluate(() => globalThis.__rlSmoke.saves);
  check(
    saveCalls.length === 2 &&
      saveCalls[0].title === '导出 JSON 备份' &&
      path.basename(saveCalls[0].defaultPath) === '精密装配 · 示例.recipe-loom.json',
    'JSON 导出调用原生保存对话框并带合理的默认文件名',
  );
  check(
    saveCalls[1].title === '导出 PNG 高清图' &&
      saveCalls[1].filters?.[0]?.extensions?.includes('png') === true &&
      path.basename(saveCalls[1].defaultPath) === '精密装配 · 示例.png',
    'PNG 导出调用原生保存对话框并限制 PNG 扩展名',
  );

  /* ── 取消保存与 IPC 入参校验 ─────────────────────────────── */
  await app.evaluate(() => {
    globalThis.__rlSmoke.cancel = true;
  });
  const cancelled = await page.evaluate(() =>
    window.recipeLoom.saveExport({
      kind: 'json',
      suggestedName: '取消测试.recipe-loom.json',
      data: new Uint8Array([123, 125]),
    }),
  );
  check(cancelled.saved === false, '取消原生保存对话框时返回 { saved: false }');
  const invalidKind = await page.evaluate(async () => {
    try {
      await window.recipeLoom.saveExport({ kind: 'exe', suggestedName: 'a.exe', data: new Uint8Array([1]) });
      return 'accepted';
    } catch (error) {
      return String(error?.message ?? error);
    }
  });
  check(invalidKind.includes('不支持的导出类型'), '主进程拒绝未授权的导出类型');

  /* ── 持久化：主题切换 + 关闭前同步保存 ───────────────────── */
  const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.locator('.theme-toggle').click();
  const themeAfter = await page.evaluate(() => document.documentElement.dataset.theme);
  check(themeBefore !== themeAfter, '主题按钮可以在 Electron 中切换主题');

  const nameInput = page.locator('.project-name-input');
  await nameInput.fill('桌面冒烟测试');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  const persisted = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'),
  );
  check(persisted?.name === '桌面冒烟测试', 'pagehide 触发同步保存，页面关闭前的改动不丢失');

  const closedByButton = new Promise((resolve) => {
    app.once('close', () => resolve(true));
  });
  await windowControlGroup.getByRole('button', { name: '关闭', exact: true }).click();
  const closed = await Promise.race([
    closedByButton,
    new Promise((resolve) => setTimeout(() => resolve(false), 15000)),
  ]);
  check(closed === true, '点击自绘关闭按钮会关闭窗口并退出应用');
  if (!closed) {
    await app.close().catch(() => undefined);
  }
  app = null;
  page = null;

  /* ── 第二次启动：同一用户数据目录 ─────────────────────────── */
  await openApp('重启后');
  check(
    (await page.locator('.project-name-input').inputValue()) === '桌面冒烟测试',
    '重启 Electron 后仍载入修改过的项目名称',
  );
  check(
    (await page.evaluate(() => document.documentElement.dataset.theme)) === themeAfter,
    '重启 Electron 后仍保留主题选择',
  );
  check(
    (await page.locator('.recipe-node').count()) === 9 &&
      (await page.locator('.item-node').count()) === 9,
    '重启后画布仍完整',
  );

  await app.close();
  app = null;
  page = null;

  check(
    buckets.pageErrors.length === 0,
    `页面无未捕获异常 ${buckets.pageErrors.length ? JSON.stringify(buckets.pageErrors) : ''}`,
  );
  check(
    buckets.consoleErrors.length === 0,
    `渲染进程无 console.error ${buckets.consoleErrors.length ? JSON.stringify(buckets.consoleErrors) : ''}`,
  );

  console.log(`\nElectron 冒烟测试通过（${results.length} 项）：`);
  for (const message of results) console.log(`  ✓ ${message}`);
  console.log(`\n测试产物：${path.relative(root, tempRoot)}`);
} catch (error) {
  console.error('\nElectron 冒烟测试失败：', error);
  if (buckets.pageErrors.length) console.error('页面异常：', buckets.pageErrors);
  if (buckets.consoleErrors.length) console.error('console.error：', buckets.consoleErrors);
  if (logs) console.error('\n--- Electron 进程输出 ---\n' + logs);
  process.exitCode = 1;
} finally {
  if (app) {
    await app.close().catch(() => undefined);
  }
}
