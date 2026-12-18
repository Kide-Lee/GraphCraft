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

/** 用真实鼠标事件拖动左栏卡片（组件采用 Pointer Events，而不是 HTML5 DnD）。 */
async function pointerDrag(page, source, target, offsetY = 6) {
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('拖拽源或目标不可见');
  await page.mouse.move(from.x + 60, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(to.x + 60, to.y + offsetY, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}

async function sidebarOrder(page) {
  return page
    .locator('.recipe-sidebar .sidebar-item[data-sidebar-recipe-id]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-sidebar-recipe-id')));
}

/** 打开某个类型的左栏；若已打开则确保回到「未分类」。 */
async function openLibrary(page, kind) {
  if ((await page.locator('.recipe-sidebar').count()) > 0) {
    await closeLibraryIfOpen(page);
  }
  await page.locator(`.library-rail-btn[data-library-kind="${kind}"]`).click();
  await page.locator(`.recipe-sidebar[data-library-kind="${kind}"]`).waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(350);
  const uncategorized = page.locator('.library-rail-category[data-library-category-id="uncategorized"]');
  if ((await uncategorized.getAttribute('aria-pressed')) !== 'true') {
    await uncategorized.click();
  }
}

async function closeLibraryIfOpen(page) {
  if ((await page.locator('.recipe-sidebar').count()) === 0) return;
  await page.locator('.library-rail-back').click();
  await page.locator('.recipe-sidebar').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined);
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
  check(
    (await page.title()) === '精密装配 · 示例 · 配方织机',
    '窗口加载 dist 页面，标题跟随当前文件名',
  );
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

  /* ── 自绘标题栏、顶栏 / 底栏结构与左侧资源库按钮 ─────────── */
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
      projectName: region('.project-name-text'),
      projectNameInputs: document.querySelectorAll('.topbar input').length,
      tabsInTopbar: document.querySelector('.topbar .sheet-tabs') !== null,
      control: region('.window-control'),
    };
  });
  check(
    titlebarRegions.topbar === 'drag' &&
      titlebarRegions.control === 'no-drag' &&
      titlebarRegions.projectNameInputs === 0 &&
      titlebarRegions.tabsInTopbar === false,
    '顶栏是可拖动标题栏，文件名只读不可重命名，窗口按钮不是拖动区域，标签页不在顶栏',
  );
  const windowControlGroup = page.locator('.window-controls');
  check(
    (await windowControlGroup.getByRole('button').count()) === 3 &&
      (await windowControlGroup.getByRole('button', { name: '最小化', exact: true }).count()) === 1 &&
      (await windowControlGroup.getByRole('button', { name: '最大化', exact: true }).count()) === 1 &&
      (await windowControlGroup.getByRole('button', { name: '关闭', exact: true }).count()) === 1,
    '自绘窗口控制组包含最小化、最大化、关闭三个按钮',
  );
  const topbarLayout = await page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width) };
    };
    const labels = (selector) =>
      Array.from(document.querySelectorAll(selector)).map((element) => element.getAttribute('aria-label'));
    const topbar = document.querySelector('.topbar');
    const right = document.querySelector('.topbar-right');
    const fileName = document.querySelector('.filename-suffix');
    return {
      leftOrder: labels('.topbar-left .tb-btn, .topbar-left .tb-icon'),
      leftSeparators: document.querySelectorAll('.topbar-left .tb-sep').length,
      openIcon: document.querySelector('.topbar-left [aria-label="打开"] svg')?.getAttribute('data-icon') ?? '',
      exportIcon: document.querySelector('.topbar-left [aria-label="导出"] svg')?.getAttribute('data-icon') ?? '',
      rightOrder: Array.from(right.children).map((el) =>
        el.classList.contains('save-state') ? 'save-state' : el.classList.contains('theme-toggle') ? 'theme-toggle' : el.classList.contains('window-controls') ? 'window-controls' : 'other',
      ),
      windowControlOrder: labels('.topbar-right .window-control'),
      fileNameText: document.querySelector('.topbar .project-name-text')?.textContent ?? '',
      fileNameInputs: document.querySelectorAll('.topbar .project-name-input').length,
      fileSuffix: fileName ? fileName.textContent : 'missing',
      topbarRect: rect('.topbar'),
      leftRect: rect('.topbar-left'),
      centerRect: rect('.topbar-center'),
      rightRect: rect('.topbar-right'),
      borderBottomWidth: getComputedStyle(topbar).borderBottomWidth,
      bottomRect: rect('.bottom-bar'),
      bottomLeftRect: rect('.bottom-bar-left'),
      bottomRightRect: rect('.bottom-bar-right'),
      bottomLeftTabs: document.querySelectorAll('.bottom-bar-left .sheet-tabs .sheet-tab').length,
      bottomRightButtons: labels('.bottom-bar-right button'),
      oldSidebarToggle: document.querySelector('.bottom-bar-sidebar') !== null,
      oldCanvasTools: document.querySelector('.bottom-bar .canvas-tools') !== null,
      railButtons: labels('.library-rail .library-rail-btn'),
      moreMenuButton: Boolean(document.querySelector('.topbar .tb-icon[aria-label="更多操作"]')),
      sidebarBeforeClick: document.querySelectorAll('.recipe-sidebar').length,
      viewportHeight: window.innerHeight,
      railRect: rect('.library-rail'),
      hiddenAtStart: document.querySelectorAll('.recipe-node').length,
      viewportWidth: window.innerWidth,
    };
  });
  const expectedLeft = ['更多操作', '打开', '导出', '撤销', '重做', '整理为自动布局'];
  const detailStyles = await page.evaluate(() => {
    const cs = (selector) => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element) : null;
    };
    const tabs = Array.from(document.querySelectorAll('.bottom-bar .sheet-tabs .sheet-tab'));
    const add = document.querySelector('.bottom-bar .sheet-tab-add');
    const controls = cs('.window-controls');
    const hint = cs('.canvas-hint');
    const sheetBoxElement = document.querySelector('.bottom-bar .sheet-tabs');
    const sheetBox = sheetBoxElement ? getComputedStyle(sheetBoxElement) : null;
    const bottomBar = cs('.bottom-bar');
    const tab = tabs[0] ?? null;
    const tabStyle = tab ? getComputedStyle(tab) : null;
    return {
      leftButtonTexts: Array.from(document.querySelectorAll('.topbar-left .tb-btn')).map((button) => button.innerText.trim()),
      controlsBorder: controls ? `${controls.borderTopWidth} ${controls.borderLeftWidth}` : 'missing',
      controlsBackground: controls?.backgroundColor ?? 'missing',
      tabHeight: tabStyle?.height ?? 'missing',
      tabRadii: tabs.map((tab) => getComputedStyle(tab).borderRadius),
      tabBackgrounds: tabs.map((tab) => getComputedStyle(tab).backgroundColor),
      sheetBoxBackground: sheetBox?.backgroundColor ?? 'missing',
      sheetBoxBorder: sheetBox?.borderTopWidth ?? 'missing',
      sheetAddInside: Boolean(add && sheetBoxElement?.contains(add)),
      sheetShellOverflow: document.querySelector('.sheet-tabs-shell')?.getAttribute('data-sheet-tabs-overflow') ?? 'missing',
      addRadius: add ? getComputedStyle(add).borderRadius : 'missing',
      addBackground: add ? getComputedStyle(add).backgroundColor : 'missing',
      bottomBarBackground: bottomBar?.backgroundImage ?? 'missing',
      bottomBarColor: bottomBar?.backgroundColor ?? 'missing',
      zoomCapsules: Array.from(document.querySelectorAll('.bottom-bar-right > .zoom-capsule')).map((capsule) => {
        const capsuleStyle = getComputedStyle(capsule);
        return {
          height: capsuleStyle.height,
          radius: capsuleStyle.borderRadius,
          buttons: capsule.querySelectorAll('button').length,
        };
      }),
      hintBackground: hint?.backgroundColor ?? 'missing',
      hintBorder: hint ? `${hint.borderTopWidth} ${hint.borderBottomWidth}` : 'missing',
      hintText: document.querySelector('.canvas-hint')?.innerText.replace(/\s+/g, ' ') ?? '',
    };
  });
  check(
    detailStyles.leftButtonTexts.length > 0 && detailStyles.leftButtonTexts.every((text) => text === ''),
    '顶栏左侧按钮全部是纯图标按钮，不显示文字标签',
  );
  check(
    detailStyles.controlsBorder === '0px 0px' && detailStyles.controlsBackground === 'rgba(0, 0, 0, 0)',
    '窗口控制按钮组没有外边框和背景颜色',
  );
  check(
    detailStyles.tabRadii.length === 1 &&
      detailStyles.tabRadii.every((radius) => radius === '999px') &&
      detailStyles.addRadius === '999px' &&
      detailStyles.sheetBoxBackground === 'rgba(0, 0, 0, 0)' &&
      detailStyles.sheetBoxBorder === '0px' &&
      detailStyles.addBackground !== 'rgba(0, 0, 0, 0)',
    '每个标签页与新建标签页按钮各自是独立的胶囊容器',
  );
  check(
    detailStyles.zoomCapsules.length === 2 &&
      detailStyles.zoomCapsules.every(
        (capsule) => capsule.height === detailStyles.tabHeight && capsule.radius === '999px',
      ) &&
      detailStyles.zoomCapsules[0].buttons === 3 &&
      detailStyles.zoomCapsules[1].buttons === 1,
    '页面缩放拆成「- 100% +」与「适应全部卡片」两个独立胶囊，高度与半圆两端都和标签页一致',
  );
  check(
    detailStyles.sheetAddInside === true &&
      detailStyles.sheetShellOverflow === 'false' &&
      detailStyles.bottomBarBackground === 'none' &&
      detailStyles.bottomBarColor === 'rgba(0, 0, 0, 0)',
    '标签未排满时「新建标签页」留在标签组内，底栏背景纯透明无渐变',
  );
  check(
    detailStyles.hintBackground === 'rgba(0, 0, 0, 0)' &&
      detailStyles.hintBorder === '0px 0px' &&
      detailStyles.hintText.includes('Shift') &&
      detailStyles.hintText.includes('拖拽平移'),
    '右下角提示为 Shift + 拖拽平移，且提示背景透明',
  );
  check(
    JSON.stringify(topbarLayout.leftOrder) === JSON.stringify(expectedLeft),
    '顶栏左侧依次是 ··· / 打开 / 导出 / 撤销 / 重做 / 整理为自动布局',
  );
  check(
    topbarLayout.leftSeparators === 0 &&
      topbarLayout.openIcon === 'folder' &&
      topbarLayout.exportIcon === 'fileExport',
    '顶栏左侧按钮组没有分隔线，打开使用文件夹图标、导出使用导出图标',
  );
  check(
    JSON.stringify(topbarLayout.rightOrder) ===
      JSON.stringify(['save-state', 'theme-toggle', 'window-controls']) &&
      JSON.stringify(topbarLayout.windowControlOrder) ===
        JSON.stringify(['最小化', '最大化', '关闭']),
    '顶栏右侧依次是保存提示 / 主题切换 / 最小化 / 最大化 / 关闭',
  );
  check(
    topbarLayout.centerRect &&
      Math.abs((topbarLayout.centerRect.left + topbarLayout.centerRect.right) / 2 - topbarLayout.viewportWidth / 2) < 4,
    '文件名位于顶栏正中央',
  );
  check(
    topbarLayout.fileSuffix === '.recipe-loom.json' &&
      topbarLayout.fileNameText === '精密装配 · 示例' &&
      topbarLayout.fileNameInputs === 0,
    '顶栏中间只读显示文件名与 .recipe-loom.json 扩展名，不提供重命名输入框',
  );
  check(topbarLayout.borderBottomWidth === '0px', '顶栏没有下边框');
  check(
    topbarLayout.bottomLeftTabs === 1 &&
      !topbarLayout.oldSidebarToggle &&
      !topbarLayout.oldCanvasTools &&
      topbarLayout.bottomLeftRect.left < topbarLayout.bottomRightRect.left,
    '底栏左侧是标签页，旧的侧栏开关与画布工具已移出底栏',
  );
  check(
    JSON.stringify(topbarLayout.bottomRightButtons) ===
      JSON.stringify(['缩小画布', '恢复到 100%', '放大画布', '适应全部卡片']),
    '底栏右侧依次是缩小 / 恢复到 100% / 放大 / 适应全部卡片',
  );
  check(
    JSON.stringify(topbarLayout.railButtons) ===
      JSON.stringify(['物品（打开列表）', '配方（打开列表）', '建筑（打开列表）']) &&
      topbarLayout.sidebarBeforeClick === 0,
    '画布左侧常驻「物品 / 配方 / 建筑」按钮，左栏默认不展开',
  );
  check(
    Math.abs((topbarLayout.railRect.top + topbarLayout.railRect.bottom) / 2 - topbarLayout.viewportHeight / 2) < 3,
    '资源库按钮列在画布左侧垂直居中',
  );
  await page.locator('.topbar .tb-icon[aria-label="更多操作"]').click();
  check(
    (await page.getByRole('menuitem', { name: /开发者模式/ }).count()) === 1 &&
      (await page.evaluate(() => typeof window.recipeLoom.toggleDevTools)) === 'function',
    '顶栏 ··· 菜单提供「开发者模式」按钮，并通过受限桥接切换开发者工具',
  );
  await page.keyboard.press('Escape');
  check(
    (await page.locator('.topbar .menu').count()) === 0,
    '按 Esc 可收起顶栏 ··· 菜单',
  );

  // 点击分类按钮后左栏出现在按钮右侧；左侧按钮列切换成「未分类 + 分类」。
  await page.locator('.library-rail-btn[data-library-kind="items"]').click();
  await page.locator('.recipe-sidebar[data-library-kind="items"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(350);
  const libraryLayout = await page.evaluate(() => {
    const rail = document.querySelector('.library-rail').getBoundingClientRect();
    const sidebar = document.querySelector('.recipe-sidebar').getBoundingClientRect();
    const list = document.querySelector('.recipe-sidebar .sidebar-list');
    const search = document.querySelector('.recipe-sidebar .sidebar-search');
    const cards = Array.from(document.querySelectorAll('.recipe-sidebar .sidebar-item'));
    const listStyle = getComputedStyle(list);
    const searchGap =
      cards[0] && search ? cards[0].getBoundingClientRect().top - search.getBoundingClientRect().bottom : null;
    const cardGap =
      cards[1] && cards[0]
        ? cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom
        : null;
    return {
      railRight: Math.round(rail.right),
      sidebarLeft: Math.round(sidebar.left),
      hasHead: document.querySelector('.recipe-sidebar .sidebar-head') !== null,
      hasTabs: document.querySelector('.recipe-sidebar .sidebar-tabs') !== null,
      hasH2: document.querySelector('.recipe-sidebar h2') !== null,
      itemRows: document.querySelectorAll('.recipe-sidebar .sidebar-item').length,
      isItems: document.querySelector('.recipe-sidebar')?.getAttribute('data-library-kind') === 'items',
      otherTypeButtons: document.querySelectorAll('.library-rail-btn[data-library-kind="recipes"], .library-rail-btn[data-library-kind="buildings"]').length,
      categories: Array.from(document.querySelectorAll('.library-rail-category[data-library-category-id]')).map((element) => ({
        id: element.getAttribute('data-library-category-id'),
        pressed: element.getAttribute('aria-pressed'),
      })),
      newCategoryButton: (() => {
        const button = document.querySelector('.library-rail-new-category');
        return button ? { label: button.innerText.trim() } : null;
      })(),
      backLabel: document.querySelector('.library-rail-back-label')?.textContent ?? '',
      kindTitleCount: document.querySelectorAll('.library-rail-kind').length,
      titleAboveSearch: (() => {
        const head = document.querySelector('.sidebar-list-head');
        const search = document.querySelector('.sidebar-search');
        if (!head || !search) return false;
        return head.getBoundingClientRect().bottom <= search.getBoundingClientRect().top + 1;
      })(),
      titleText: document.querySelector('.sidebar-current-category-name')?.textContent ?? '',
      sidebarNewGroupCount: document.querySelectorAll('.sidebar-new-group').length,
      sidebarFootCount: document.querySelectorAll('.sidebar-foot').length,
      sidebarListGap: listStyle.rowGap,
      searchToCardGap: searchGap,
      cardToCardGap: cardGap,
      sidebarScrollbarWidth: listStyle.scrollbarWidth,
      sidebarScrollbarGutter: listStyle.scrollbarGutter,
      sidebarScrollbarPixels: list.offsetWidth - list.clientWidth,
      deleteButton: (() => {
        const button = document.querySelector('.sidebar-delete-category');
        return button
          ? { label: button.innerText.trim(), disabled: button.disabled }
          : null;
      })(),
      bottomRowAligned: (() => {
        const del = document.querySelector('.sidebar-delete-category');
        const add = document.querySelector('.sidebar-bottom .sidebar-add');
        if (!del || !add) return false;
        return Math.abs(del.getBoundingClientRect().top - add.getBoundingClientRect().top) <= 1;
      })(),
      addButtonAtBottom:
        document.querySelector('.sidebar-bottom .sidebar-add') !== null &&
        document.querySelector('.sidebar-bottom').getBoundingClientRect().top >
          document.querySelector('.sidebar-list').getBoundingClientRect().bottom - 1,
      addButtonLabel: document.querySelector('.sidebar-bottom .sidebar-add')?.innerText.trim() ?? '',
      iconCentered: (() => {
        const main = document.querySelector('.recipe-sidebar .sidebar-item-main');
        const icon = main?.querySelector('.library-icon');
        if (!main || !icon) return false;
        const a = main.getBoundingClientRect();
        const b = icon.getBoundingClientRect();
        return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) <= 1.5;
      })(),
    };
  });
  check(
    libraryLayout.isItems && libraryLayout.itemRows === 9 && libraryLayout.sidebarLeft >= libraryLayout.railRight,
    '点击「物品」后物品左栏出现在常驻按钮右侧',
  );
  check(
    !libraryLayout.hasHead && !libraryLayout.hasTabs && !libraryLayout.hasH2,
    '左栏没有标题与配方 / 物品 / 建筑切换页签',
  );
  check(
    libraryLayout.otherTypeButtons === 0 && libraryLayout.categories.length === 1 &&
      libraryLayout.categories[0].id === 'uncategorized' && libraryLayout.categories[0].pressed === 'true',
    '弹出左栏后隐藏其他类型按钮，替换为分类列，默认选中「未分类」',
  );
  check(
    libraryLayout.backLabel === '物品' &&
      libraryLayout.kindTitleCount === 0 &&
      libraryLayout.newCategoryButton?.label === '新建分类',
    '返回按钮直接显示当前类型「物品」，其下不再重复类型标题，分类列提供同款「新建分类」按钮',
  );
  check(
    libraryLayout.titleAboveSearch &&
      libraryLayout.titleText === '未分类' &&
      libraryLayout.sidebarNewGroupCount === 0,
    '分类标题位于搜索框上方，左栏里不再有额外的「+ 新建分类」按钮',
  );
  check(
    libraryLayout.sidebarFootCount === 0 &&
      libraryLayout.sidebarListGap === '8px',
    '左栏底部提示已删除，卡片之间留出 8px 间距',
  );
  check(
    Math.abs(libraryLayout.searchToCardGap - libraryLayout.cardToCardGap) <= 0.75 &&
      Math.abs(libraryLayout.cardToCardGap - 8) <= 0.75 &&
      libraryLayout.sidebarScrollbarWidth === 'none' &&
      libraryLayout.sidebarScrollbarPixels === 0,
    '搜索框与第一张卡片的间距等于卡片间距，左栏列表不显示滚动条',
  );
  check(
    libraryLayout.addButtonAtBottom &&
      libraryLayout.addButtonLabel === '添加物品' &&
      libraryLayout.deleteButton?.label === '删除分类' &&
      libraryLayout.deleteButton?.disabled === true &&
      libraryLayout.bottomRowAligned,
    '左栏底部并排显示「删除分类」与「添加物品」；「未分类」不可删除',
  );
  check(libraryLayout.iconCentered, '左栏卡片里的图标垂直居中');

  const uncategorizedCategory = page.locator('.library-rail-category[data-library-category-id="uncategorized"]');
  check(
    (await uncategorizedCategory.count()) === 1 &&
      (await uncategorizedCategory.getAttribute('aria-pressed')) === 'true',
    '分类列默认提供并选中「未分类」',
  );
  await page.locator('.library-rail-back').click();
  check(
    (await page.locator('.recipe-sidebar').count()) === 0 &&
      (await page.locator('.library-rail-btn[data-library-kind="items"]').count()) === 1,
    '点击返回后收起左栏，恢复物品 / 配方 / 建筑类型按钮',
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

  /* ── 左栏：分类列、拖动排序（不改分类）、移动到分类、命名与持久化 ─ */
  await openLibrary(page, 'recipes');
  const orderBefore = await sidebarOrder(page);
  check(orderBefore.length === 9, '配方左栏「未分类」按实际数据列出 9 张卡片');
  const locatorForRecipe = (id) =>
    page.locator(`.recipe-sidebar .sidebar-item[data-sidebar-recipe-id="${id}"]`);

  // 拖动：中途检查幽灵卡片，结束后检查顺序与分类。
  const dragSourceBox = await locatorForRecipe(orderBefore[1]).boundingBox();
  const dragTargetBox = await locatorForRecipe(orderBefore[0]).boundingBox();
  await page.mouse.move(dragSourceBox.x + 60, dragSourceBox.y + dragSourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragSourceBox.x + 90, dragSourceBox.y + dragSourceBox.height / 2, { steps: 4 });
  await page.mouse.move(dragTargetBox.x + 60, dragTargetBox.y + 6, { steps: 8 });
  const dragGhostVisible =
    (await page.locator('.library-drag-ghost').count()) === 1 &&
    (await page.locator('.sidebar-item.is-dragging').count()) === 1;
  await page.mouse.up();
  await page.waitForTimeout(300);
  check(dragGhostVisible, '拖动时出现跟随指针的幽灵卡片与浮起的源卡片等特效');
  const orderAfterDrag = await sidebarOrder(page);
  check(
    orderAfterDrag[0] === orderBefore[1] && orderAfterDrag[1] === orderBefore[0],
    '拖动卡片可以调整当前分类内的顺序',
  );
  const layoutAfterDrag = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('recipe-loom:library:v1') ?? 'null'),
  );
  check(
    Object.values(layoutAfterDrag?.recipes?.membership ?? {}).every((owner) => owner === null),
    '拖动只改变排序，不改变卡片的分类',
  );

  await page.getByRole('button', { name: '新建分类' }).click();
  const groupInput = page.locator('.library-group-name-input');
  await groupInput.waitFor({ timeout: 5000 });
  await groupInput.fill('冶炼组');
  await groupInput.press('Enter');
  await page.waitForTimeout(250);
  const groupId = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('recipe-loom:library:v1') ?? '{}')?.recipes?.groups?.[0]?.id ?? null,
  );
  const categoryButton = page.locator(`.library-rail-category[data-library-category-id="${groupId}"]`);
  check(
    Boolean(groupId) && (await categoryButton.count()) === 1 &&
      (await categoryButton.innerText()).includes('冶炼组'),
    '可以新建分类并为分类命名，分类出现在左侧按钮列',
  );
  check(
    (await page.locator('.sidebar-current-category-name').innerText()) === '冶炼组' &&
      (await sidebarOrder(page)).length === 0,
    '新建分类后左栏切换到该分类，且只显示该分类下的元素',
  );

  // 通过卡片上的「移动到分类」菜单把一张卡片移入分类。
  await page.locator('.library-rail-category[data-library-category-id="uncategorized"]').click();
  const movedRecipeId = (await sidebarOrder(page))[0];
  await locatorForRecipe(movedRecipeId).getByRole('button', { name: /移动到分类/ }).click();
  await page.getByRole('menuitemradio', { name: '冶炼组' }).click();
  await page.waitForTimeout(250);
  check(
    !(await sidebarOrder(page)).includes(movedRecipeId),
    '移动到分类后，卡片从当前分类的列表里消失',
  );
  await categoryButton.click();
  const categoryContents = await sidebarOrder(page);
  check(
    categoryContents.length === 1 && categoryContents[0] === movedRecipeId,
    '选中某个分类后，左栏只显示该分类下的元素',
  );

  await page.getByRole('button', { name: /重命名分类/ }).click();
  const renameInput = page.locator('.library-group-name-input');
  await renameInput.waitFor({ timeout: 5000 });
  await renameInput.fill('冶炼工序');
  await renameInput.press('Enter');
  await page.waitForTimeout(200);
  check(
    (await page.locator('.library-rail-category-name').filter({ hasText: '冶炼工序' }).count()) === 1,
    '分类可以通过重命名按钮修改名称',
  );

  const storedLayout = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('recipe-loom:library:v1') ?? 'null'),
  );
  check(
    storedLayout?.recipes?.groups?.some((group) => group.name === '冶炼工序') &&
      storedLayout.recipes.membership[movedRecipeId] === groupId,
    '左栏排序、分类与命名写入本地存储',
  );

  await page.waitForTimeout(500);
  await page.reload();
  await page.locator('.recipe-node').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(300);
  await openLibrary(page, 'recipes');
  const reloadedUncategorizedFirst = (await sidebarOrder(page))[0];
  const reloadedGroupButton = page.locator('.library-rail-category').filter({ hasText: '冶炼工序' });
  const reloadedGroupId = await reloadedGroupButton.getAttribute('data-library-category-id');
  await page.locator(`.library-rail-category[data-library-category-id="${reloadedGroupId}"]`).click();
  await page.waitForTimeout(250);
  const reloadedCategoryIds = await sidebarOrder(page);
  check(
    reloadedUncategorizedFirst === orderBefore[0] &&
      reloadedCategoryIds.length === 1 &&
      reloadedCategoryIds[0] === movedRecipeId,
    '刷新应用后左栏顺序、分类与命名仍然保留',
  );

  await page.locator('.sidebar-delete-category').click();
  await page.waitForTimeout(250);
  const afterCategoryDelete = await page.evaluate((deletedGroupId) => {
    const saved = JSON.parse(localStorage.getItem('recipe-loom:library:v1') ?? 'null');
    return {
      categoryStillExists: Boolean(
        document.querySelector(`.library-rail-category[data-library-category-id="${deletedGroupId}"]`),
      ),
      title: document.querySelector('.sidebar-current-category-name')?.textContent ?? '',
      uncategorizedIds: Array.from(
        document.querySelectorAll('.recipe-sidebar .sidebar-item[data-sidebar-recipe-id]'),
      ).map((element) => element.getAttribute('data-sidebar-recipe-id')),
      membership: saved?.recipes?.membership?.[deletedGroupId] ?? null,
      groupStillSaved: (saved?.recipes?.groups ?? []).some((group) => group.id === deletedGroupId),
      deleteDisabled: document.querySelector('.sidebar-delete-category')?.disabled ?? false,
    };
  }, reloadedGroupId);
  check(
    !afterCategoryDelete.categoryStillExists &&
      !afterCategoryDelete.groupStillSaved &&
      afterCategoryDelete.membership === null &&
      afterCategoryDelete.title === '未分类' &&
      afterCategoryDelete.uncategorizedIds.includes(movedRecipeId) &&
      afterCategoryDelete.deleteDisabled,
    '删除分类后卡片回到「未分类」，当前左栏切回未分类且不能再次删除',
  );
  await closeLibraryIfOpen(page);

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
  await page.getByRole('menuitem', { name: /JSON 文件/ }).click();
  await page.locator('.toast-message').filter({ hasText: 'JSON 文件已导出' }).waitFor({ timeout: 15000 });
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
      saveCalls[0].title === '导出 JSON 文件' &&
      path.basename(saveCalls[0].defaultPath) === '精密装配 · 示例.recipe-loom.json',
    'JSON 导出调用原生保存对话框并带合理的默认文件名',
  );
  check(
    saveCalls[1].title === '导出 PNG 高清图' &&
      saveCalls[1].filters?.[0]?.extensions?.includes('png') === true &&
      path.basename(saveCalls[1].defaultPath) === '精密装配 · 示例.png',
    'PNG 导出调用原生保存对话框并限制 PNG 扩展名',
  );

  /* ── 打开：载入导出的 JSON 文件 ───────────────────────────── */
  await page.locator('input[type="file"]').setInputFiles(jsonPath);
  await page
    .locator('.toast-message')
    .filter({ hasText: '已打开「精密装配 · 示例」' })
    .waitFor({ timeout: 15000 });
  check(
    (await page.locator('.recipe-node').count()) === 9 &&
      (await page.locator('.project-name-text').textContent()) === '精密装配 · 示例' &&
      (await page.locator('.project-name-input').count()) === 0,
    '「打开」可载入 .recipe-loom.json 文件并更新文件名',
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

  check(
    (await page.locator('.project-name-input').count()) === 0 &&
      (await page.locator('.project-name-text').textContent()) === '精密装配 · 示例',
    '文件名没有可编辑入口',
  );
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  const persisted = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'),
  );
  check(persisted?.name === '精密装配 · 示例', 'pagehide 触发同步保存，只读文件名也完整写入本地存储');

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
    (await page.locator('.project-name-text').textContent()) === '精密装配 · 示例' &&
      (await page.locator('.project-name-input').count()) === 0,
    '重启 Electron 后仍显示项目名称，且不会出现重命名输入框',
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

  /* ── 新标签页默认全隐藏；新配方只在当前标签页显示 ───────── */
  await openLibrary(page, 'recipes');
  await page.locator('.recipe-sidebar .sidebar-item-main').first().click();
  await waitFor(async () => (await page.locator('.recipe-node.is-selected').count()) === 1, '选中一个配方');
  await page.keyboard.press('Control+d');
  await waitFor(async () => (await page.locator('.recipe-node').count()) === 10, '复制出新配方');
  check(true, '在当前标签页新建的配方立即显示');

  await page.locator('.sheet-tab-add').click();
  await page.waitForTimeout(500);
  check(
    (await page.locator('.sheet-tab').count()) === 2 &&
      (await page.locator('.recipe-node').count()) === 0 &&
      (await page.locator('.empty-state').count()) >= 1,
    '新建标签页默认隐藏全部配方并显示空状态提示',
  );

  // 在新标签页显示一个配方，再在该页新建一个配方。
  await page.locator('.recipe-sidebar .sidebar-item-main').first().click();
  await waitFor(async () => (await page.locator('.recipe-node').count()) === 1, '在新标签页显示选中的配方');
  await page.keyboard.press('Control+d');
  await waitFor(async () => (await page.locator('.recipe-node').count()) === 2, '在新标签页新建第二个配方');
  check(true, '在新标签页可以逐个显示配方，并在该页新建配方');

  // 回到第一个标签页：之前新建的配方在这里可见；在新标签页新建的配方仍保持隐藏。
  await page.locator('.sheet-tab').nth(0).locator('.sheet-tab-main').click();
  await page.waitForTimeout(400);
  check(
    (await page.locator('.recipe-node').count()) === 10,
    '切回原标签页：原标签页保留自己的显示范围，新标签页新建的配方仍隐藏',
  );
  await page.locator('.sheet-tab').nth(1).locator('.sheet-tab-main').click();
  await page.waitForTimeout(400);
  check(
    (await page.locator('.recipe-node').count()) === 2,
    '再切回新标签页：只显示在这一页明确显示或新建的配方',
  );

  await page.waitForTimeout(450);
  const sheetSnapshot = await page.evaluate(() => {
    const record = JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null');
    return {
      recipeCount: record?.recipes?.length ?? 0,
      sheets: (record?.sheets ?? []).map((sheet) => ({ name: sheet.name, visible: sheet.visibleRecipes })),
    };
  });
  check(
    sheetSnapshot.recipeCount === 11 &&
      sheetSnapshot.sheets.length === 2 &&
      sheetSnapshot.sheets[0].visible.length === 10 &&
      sheetSnapshot.sheets[1].visible.length === 2,
    '两个标签页的显示范围分别持久化：新页默认隐藏，一页新建的配方不会加到其它页的显示范围',
  );

  /* ── 底栏排满：新建按钮独立到右侧，标签组可滚轮横移且 hover 不遮上边框 ─ */
  for (let index = 0; index < 14; index += 1) {
    await page.locator('.sheet-tab-add').click();
    await page.waitForTimeout(18);
  }
  await page.waitForTimeout(450);
  const fullTabLayout = await page.evaluate(() => {
    const tabs = document.querySelector('.sheet-tabs');
    const add = document.querySelector('.sheet-tab-add');
    const zoom = document.querySelector('.zoom-controls');
    const left = document.querySelector('.bottom-bar-left');
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width };
    };
    return {
      count: document.querySelectorAll('.sheet-tab').length,
      tabs: rect(tabs),
      add: rect(add),
      zoom: rect(zoom),
      left: rect(left),
      addInsideTabs: Boolean(add && tabs && tabs.contains(add)),
      overflow: document.querySelector('.sheet-tabs-shell')?.getAttribute('data-sheet-tabs-overflow') ?? 'missing',
      scrollWidth: tabs?.scrollWidth ?? 0,
      clientWidth: tabs?.clientWidth ?? 0,
      viewportWidth: window.innerWidth,
    };
  });
  check(
    fullTabLayout.count === 16 &&
      !fullTabLayout.addInsideTabs &&
      fullTabLayout.overflow === 'true' &&
      fullTabLayout.tabs &&
      fullTabLayout.add &&
      fullTabLayout.zoom &&
      fullTabLayout.left &&
      fullTabLayout.scrollWidth > fullTabLayout.clientWidth + 100 &&
      fullTabLayout.add.left >= fullTabLayout.tabs.right - 1 &&
      fullTabLayout.add.right <= fullTabLayout.zoom.left + 1 &&
      fullTabLayout.tabs.width > fullTabLayout.viewportWidth * 0.5,
    '标签排满时，新建标签页按钮独立在标签组容器右侧；标签组占据底栏剩余空间',
  );

  const activeTab = page.locator('.sheet-tab.is-active');
  const activeTabBox = await activeTab.boundingBox();
  await page.mouse.move(activeTabBox.x + activeTabBox.width / 2, activeTabBox.y + activeTabBox.height / 2);
  await page.waitForTimeout(150);
  const hoverState = await page.evaluate(() => {
    const tab = document.querySelector('.sheet-tab.is-active');
    const tabs = document.querySelector('.sheet-tabs');
    const tabBox = tab.getBoundingClientRect();
    const tabsBox = tabs.getBoundingClientRect();
    const style = getComputedStyle(tab);
    return {
      transform: style.transform,
      borderTopWidth: style.borderTopWidth,
      tabTop: tabBox.top,
      tabsTop: tabsBox.top,
      overflowY: getComputedStyle(tabs).overflowY,
    };
  });
  check(
    hoverState.transform === 'none' &&
      hoverState.borderTopWidth === '1px' &&
      hoverState.tabTop >= hoverState.tabsTop,
    '标签页悬停时不再上移或被溢出容器裁掉上边框',
  );

  const scrollBeforeWheel = await page.locator('.sheet-tabs').evaluate((element) => element.scrollLeft);
  await page.mouse.wheel(0, -420);
  await page.waitForTimeout(250);
  const scrollAfterWheel = await page.locator('.sheet-tabs').evaluate((element) => element.scrollLeft);
  check(
    scrollAfterWheel < scrollBeforeWheel,
    '标签排满后，在标签页上滚动滚轮可以横向移动标签组',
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
