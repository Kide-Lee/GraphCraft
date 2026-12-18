'use strict';

/**
 * 配方织机 · Recipe Loom — Electron 主进程。
 *
 * 渲染层是 src/ 下的 React 应用，由 Vite 构建到 dist/index.html；
 * Electron 只加载本地构建产物，不启动任何开发服务器。
 * 主进程只负责窗口、菜单、文件对话框与安全边界。
 */

const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  screen,
  session,
  shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const APP_ID = 'com.recipeloom.app';
const APP_TITLE = '配方织机 · Recipe Loom';
const MAX_EXPORT_BYTES = 256 * 1024 * 1024;

// 冒烟测试或便携数据目录可以在启动前覆盖 userData 位置。
if (process.env.RECIPE_LOOM_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.RECIPE_LOOM_USER_DATA_DIR));
}

const appRoot = app.getAppPath();
const preloadPath = path.join(__dirname, 'preload.cjs');
const iconPath = path.join(appRoot, 'build', 'icon.png');
const distDir = path.join(appRoot, 'dist');
const indexPath = path.join(distDir, 'index.html');

const EXPORT_SPECS = {
  json: { extension: 'json', title: '导出 JSON 文件', filterName: 'Recipe Loom JSON 文件' },
  png: { extension: 'png', title: '导出 PNG 高清图', filterName: 'PNG 图片' },
};

/** @type {BrowserWindow | null} */
let mainWindow = null;

function isExternalWebUrl(raw) {
  try {
    const { protocol } = new URL(raw);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** 只放行打包目录 dist 内的本地页面。 */
function isAllowedAppUrl(raw) {
  try {
    const target = new URL(raw);
    if (target.protocol !== 'file:') return false;
    target.search = '';
    target.hash = '';
    const relative = path.relative(distDir, fileURLToPath(target));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  } catch {
    return false;
  }
}

function attachNavigationGuards(contents) {
  // 页面内不会打开新窗口；外部 http(s) 链接交给系统浏览器，其余一律拒绝。
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isAllowedAppUrl(url)) return;
    event.preventDefault();
    if (isExternalWebUrl(url)) void shell.openExternal(url);
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

function configureSession(ses) {
  // 这个画布不需要摄像头、麦克风、定位、通知等权限，一律拒绝。
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}

function sanitizeExportName(raw, extension) {
  const suffix = `.${extension}`;
  let stem = typeof raw === 'string' ? raw : '';
  stem = stem.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  if (stem.toLowerCase().endsWith(suffix)) stem = stem.slice(0, -suffix.length);
  stem = stem.replace(/[. ]+$/g, '').trim().slice(0, 120) || 'recipe-loom';
  return `${stem}${suffix}`;
}

function registerIpc() {
  ipcMain.handle('recipe-loom:save-export', async (event, rawOptions) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('不允许从当前页面保存文件');
    }
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const kind = options.kind === 'json' || options.kind === 'png' ? options.kind : '';
    const spec = kind ? EXPORT_SPECS[kind] : null;
    if (!spec) throw new Error('不支持的导出类型');
    const data = options.data;
    if (!(data instanceof Uint8Array)) throw new Error('导出内容无效');
    if (data.byteLength === 0) throw new Error('导出内容为空');
    if (data.byteLength > MAX_EXPORT_BYTES) throw new Error('导出内容过大');

    const suggestedName = sanitizeExportName(options.suggestedName, spec.extension);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: spec.title,
      buttonLabel: '保存',
      defaultPath: path.join(app.getPath('downloads'), suggestedName),
      filters: [{ name: spec.filterName, extensions: [spec.extension] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (result.canceled || !result.filePath) return { saved: false };

    try {
      await fs.promises.writeFile(result.filePath, data);
    } catch (error) {
      console.error('[recipe-loom] 写入导出文件失败:', error);
      throw new Error('无法写入所选位置，请检查文件夹权限后重试');
    }
    return { saved: true };
  });

  const windowFor = (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return null;
    return mainWindow;
  };
  ipcMain.on('recipe-loom:window-minimize', (event) => {
    windowFor(event)?.minimize();
  });
  ipcMain.on('recipe-loom:window-toggle-maximize', (event) => {
    const win = windowFor(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('recipe-loom:window-close', (event) => {
    windowFor(event)?.close();
  });
  ipcMain.handle(
    'recipe-loom:window-is-maximized',
    (event) => windowFor(event)?.isMaximized() ?? false,
  );
  ipcMain.on('recipe-loom:toggle-dev-tools', (event) => {
    const win = windowFor(event);
    if (!win || win.isDestroyed()) return;
    win.webContents.toggleDevTools();
  });
}

function showAboutDialog() {
  const options = {
    type: 'info',
    title: '关于配方织机',
    message: APP_TITLE,
    detail: [
      `版本 ${app.getVersion()}`,
      '',
      '一个以无边画布呈现生产配方的特殊 JSON 编辑器。',
      '打开 .recipe-loom.json 编辑配方网，或导出 PNG 分享。',
      '',
      'MIT License · Copyright © 2026 Kide-Lee',
      '',
      `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
      '所有数据仅保存在这台电脑上。',
    ].join('\n'),
    buttons: ['好的'],
    defaultId: 0,
    noLink: true,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    void dialog.showMessageBox(mainWindow, options);
  } else {
    void dialog.showMessageBox(options);
  }
}

function buildApplicationMenu() {
  const isMac = process.platform === 'darwin';
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: '关于配方织机', click: showAboutDialog },
              { type: 'separator' },
              { role: 'services', label: '服务' },
              { type: 'separator' },
              { role: 'hide', label: '隐藏配方织机' },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '全部显示' },
              { type: 'separator' },
              { role: 'quit', label: '退出配方织机' },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        { role: 'close', label: '关闭窗口' },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: '退出配方织机' }]),
      ],
    },
    {
      // 不注册 undo / redo 菜单角色：文档的撤销 / 重做由画布自己管理。
      label: '编辑',
      submenu: [
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { type: 'separator' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '切换开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    ...(isMac
      ? [
          {
            label: '窗口',
            submenu: [
              { role: 'minimize', label: '最小化' },
              { role: 'zoom', label: '缩放' },
              { type: 'separator' },
              { role: 'front', label: '前置全部窗口' },
            ],
          },
        ]
      : []),
    {
      role: 'help',
      label: '帮助',
      submenu: [{ label: '关于配方织机', click: showAboutDialog }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  if (!fs.existsSync(indexPath)) {
    dialog.showErrorBox(
      '无法启动配方织机',
      `找不到构建产物：\n${indexPath}\n\n请在项目目录执行 npm run build 后重试。`,
    );
    app.quit();
    return null;
  }

  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.max(800, Math.min(1440, workArea.width - 48));
  const height = Math.max(600, Math.min(900, workArea.height - 48));

  const win = new BrowserWindow({
    width,
    height,
    minWidth: 800,
    minHeight: 560,
    useContentSize: true,
    // 自绘标题栏：顶栏承担拖动区与最小化 / 最大化 / 关闭按钮。
    frame: false,
    show: false,
    title: APP_TITLE,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#0b0d12',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  mainWindow = win;

  attachNavigationGuards(win.webContents);
  const broadcastWindowState = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('recipe-loom:window-state', win.isMaximized());
  };
  win.on('maximize', broadcastWindowState);
  win.on('unmaximize', broadcastWindowState);

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
    if (isMainFrame) {
      console.error(`[recipe-loom] 页面加载失败 (${code} ${description}): ${validatedUrl}`);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[recipe-loom] 渲染进程退出：${details.reason}`);
  });

  win.loadFile(indexPath).catch((error) => {
    console.error('[recipe-loom] 无法加载本地页面:', error);
  });
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });

  app
    .whenReady()
    .then(() => {
      if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
      configureSession(session.defaultSession);
      registerIpc();
      buildApplicationMenu();
      createWindow();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
      });
    })
    .catch((error) => {
      console.error('[recipe-loom] 启动失败:', error);
      dialog.showErrorBox(
        '配方织机启动失败',
        error instanceof Error ? error.message : String(error),
      );
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
