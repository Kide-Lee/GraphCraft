'use strict';

/**
 * GraphCraft — Electron 主进程。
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

const APP_ID = 'com.graphcraft.app';
const APP_TITLE = 'GraphCraft';
const MAX_EXPORT_BYTES = 256 * 1024 * 1024;
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

// 冒烟测试或便携数据目录可以在启动前覆盖 userData 位置。
if (process.env.GRAPHCRAFT_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.GRAPHCRAFT_USER_DATA_DIR));
}

const appRoot = app.getAppPath();
const preloadPath = path.join(__dirname, 'preload.cjs');
const iconPath = path.join(appRoot, 'build', 'icon.png');
const distDir = path.join(appRoot, 'dist');
const indexPath = path.join(distDir, 'index.html');

const EXPORT_SPECS = {
  json: { extension: 'json', title: '导出 JSON 文件', filterName: 'GraphCraft JSON 文件' },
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
  stem = stem.replace(/[. ]+$/g, '').trim().slice(0, 120) || 'graphcraft';
  return `${stem}${suffix}`;
}

/** 返回给渲染层的路径统一使用正斜杠；Windows 盘符保留为大写。 */
function forwardSlashes(value) {
  const normalized = String(value).replace(/\\/g, '/');
  return /^[a-z]:\//i.test(normalized) ? normalized[0].toUpperCase() + normalized.slice(1) : normalized;
}

function readUserPath(raw, fallback = '') {
  if (typeof raw !== 'string') return fallback;
  const value = raw.trim();
  if (!value || value.length > 4096 || value.includes('\u0000')) return fallback;
  return value;
}

/** 文件类型过滤：只接受字母数字扩展名；非法项忽略。 */
function sanitizeExtensions(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const result = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const cleaned = entry.trim().replace(/^\.+/, '').toLowerCase();
    if (!cleaned || cleaned.length > 16 || !/^[a-z0-9][a-z0-9+_-]*$/.test(cleaned)) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
    if (result.length >= 24) break;
  }
  return result;
}

function registerIpc() {
  /** 新渲染层先选导出路径、再让主进程校验 token 后写入，便于导出前按新目录重定位文件地址。 */
  const pendingExports = new Map();

  ipcMain.handle('graphcraft:prepare-export', async (event, rawOptions) => {
    const win = windowFor(event);
    if (!win) throw new Error('不允许从当前页面导出文件');
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const kind = options.kind === 'json' || options.kind === 'png' ? options.kind : '';
    const spec = kind ? EXPORT_SPECS[kind] : null;
    if (!spec) throw new Error('不支持的导出类型');
    const suggestedName = sanitizeExportName(options.suggestedName, spec.extension);
    const result = await dialog.showSaveDialog(win, {
      title: spec.title,
      buttonLabel: '保存',
      defaultPath: path.join(app.getPath('downloads'), suggestedName),
      filters: [{ name: spec.filterName, extensions: [spec.extension] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (result.canceled || !result.filePath) return null;
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    pendingExports.set(token, { filePath: result.filePath, kind, win });
    if (pendingExports.size > 16) {
      const oldest = pendingExports.keys().next().value;
      if (oldest) pendingExports.delete(oldest);
    }
    return { token, filePath: forwardSlashes(result.filePath) };
  });

  ipcMain.handle('graphcraft:write-export', async (event, rawPayload) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面写入文件');
    const payload = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
    const token = typeof payload.token === 'string' ? payload.token : '';
    const pending = pendingExports.get(token);
    if (!pending || pending.win !== mainWindow) throw new Error('导出位置已失效，请重新选择');
    pendingExports.delete(token);
    const data = payload.data;
    if (!(data instanceof Uint8Array)) throw new Error('导出内容无效');
    if (data.byteLength === 0) throw new Error('导出内容为空');
    if (data.byteLength > MAX_EXPORT_BYTES) throw new Error('导出内容过大');
    try {
      await fs.promises.writeFile(pending.filePath, data);
    } catch (error) {
      console.error('[graphcraft] 写入导出文件失败:', error);
      throw new Error('无法写入所选位置，请检查文件夹权限后重试');
    }
    return { saved: true, filePath: forwardSlashes(pending.filePath) };
  });

  ipcMain.handle('graphcraft:open-project', async (event) => {
    const win = windowFor(event);
    if (!win) throw new Error('不允许从当前页面打开文件');
    const result = await dialog.showOpenDialog(win, {
      title: '打开 GraphCraft 工程',
      buttonLabel: '打开',
      properties: ['openFile'],
      filters: [
        { name: 'GraphCraft JSON 工程', extensions: ['json'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      throw new Error('无法读取所选文件');
    }
    if (!stat.isFile()) throw new Error('所选位置不是文件');
    if (stat.size > MAX_IMPORT_BYTES) throw new Error('文件超过 8 MB，无法打开');
    let text;
    try {
      text = await fs.promises.readFile(filePath, 'utf8');
    } catch {
      throw new Error('无法读取所选文件');
    }
    return { path: forwardSlashes(filePath), text };
  });

  ipcMain.handle('graphcraft:save-export', async (event, rawOptions) => {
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
      console.error('[graphcraft] 写入导出文件失败:', error);
      throw new Error('无法写入所选位置，请检查文件夹权限后重试');
    }
    return { saved: true, filePath: forwardSlashes(result.filePath) };
  });

  const windowFor = (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return null;
    return mainWindow;
  };
  ipcMain.on('graphcraft:window-minimize', (event) => {
    windowFor(event)?.minimize();
  });
  ipcMain.on('graphcraft:window-toggle-maximize', (event) => {
    const win = windowFor(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('graphcraft:window-close', (event) => {
    windowFor(event)?.close();
  });
  ipcMain.handle(
    'graphcraft:window-is-maximized',
    (event) => windowFor(event)?.isMaximized() ?? false,
  );
  ipcMain.on('graphcraft:toggle-dev-tools', (event) => {
    const win = windowFor(event);
    if (!win || win.isDestroyed()) return;
    win.webContents.toggleDevTools();
  });

  /**
   * 文件地址字段使用的窄接口：只提供“选文件 / 选目录 / 查询存在性 / 在文件管理器中显示”
   * 与默认工程目录，不暴露任意文件读写。
   */
  ipcMain.handle('graphcraft:pick-file', async (event, rawOptions) => {
    const win = windowFor(event);
    if (!win) throw new Error('不允许从当前页面选择文件');
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const extensions = sanitizeExtensions(options.extensions);
    const defaultPath = readUserPath(options.defaultPath);
    const title =
      typeof options.title === 'string' && options.title.trim()
        ? options.title.trim().slice(0, 80)
        : '选择文件';
    const result = await dialog.showOpenDialog(win, {
      title,
      buttonLabel: '选择',
      defaultPath: defaultPath || undefined,
      properties: ['openFile'],
      filters:
        extensions.length > 0
          ? [
              { name: '允许的文件类型', extensions },
              { name: '所有文件', extensions: ['*'] },
            ]
          : undefined,
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
    return forwardSlashes(result.filePaths[0]);
  });

  ipcMain.handle('graphcraft:pick-directory', async (event, rawOptions) => {
    const win = windowFor(event);
    if (!win) throw new Error('不允许从当前页面选择目录');
    const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
    const defaultPath = readUserPath(options.defaultPath);
    const title =
      typeof options.title === 'string' && options.title.trim()
        ? options.title.trim().slice(0, 80)
        : '选择目录';
    const result = await dialog.showOpenDialog(win, {
      title,
      buttonLabel: '选择目录',
      defaultPath: defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
    return forwardSlashes(result.filePaths[0]);
  });

  ipcMain.handle('graphcraft:path-stat', async (event, rawPath) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面查询文件');
    const target = readUserPath(rawPath);
    // 渲染层负责把字段值按其根目录解析成绝对路径；这里只接受绝对路径，
    // 避免相对路径被主进程按 cwd 静默解析。
    if (!target || !path.isAbsolute(target)) {
      return { exists: false, isDirectory: false, path: '' };
    }
    try {
      const stat = await fs.promises.stat(target);
      return {
        exists: true,
        isDirectory: stat.isDirectory(),
        path: forwardSlashes(path.resolve(target)),
      };
    } catch {
      return { exists: false, isDirectory: false, path: forwardSlashes(path.resolve(target)) };
    }
  });

  ipcMain.handle('graphcraft:reveal-path', async (event, rawPath) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面打开目录');
    const target = readUserPath(rawPath);
    if (!target) return { ok: false, error: '文件路径为空' };
    if (!path.isAbsolute(target)) return { ok: false, error: '文件路径必须是绝对路径' };
    try {
      const stat = await fs.promises.stat(target);
      if (stat.isDirectory()) shell.openPath(target);
      else shell.showItemInFolder(target);
      return { ok: true };
    } catch {
      const parent = path.dirname(target);
      try {
        const parentStat = await fs.promises.stat(parent);
        if (!parentStat.isDirectory()) return { ok: false, error: '所在目录不存在' };
        const error = await shell.openPath(parent);
        return error ? { ok: false, error } : { ok: true };
      } catch {
        return { ok: false, error: '文件与所在目录都不存在' };
      }
    }
  });

  ipcMain.handle('graphcraft:default-project-dir', async (event) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面查询默认目录');
    return forwardSlashes(app.getPath('documents'));
  });
}

function showAboutDialog() {
  const options = {
    type: 'info',
    title: '关于 GraphCraft',
    message: APP_TITLE,
    detail: [
      `版本 ${app.getVersion()}`,
      '',
      '一个以无边画布呈现枚举、引用与表格的通用 JSON 编辑器。',
      '打开 .json 编辑枚举工程，或导出 PNG 分享。',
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
              { label: '关于 GraphCraft', click: showAboutDialog },
              { type: 'separator' },
              { role: 'services', label: '服务' },
              { type: 'separator' },
              { role: 'hide', label: '隐藏 GraphCraft' },
              { role: 'hideOthers', label: '隐藏其他' },
              { role: 'unhide', label: '全部显示' },
              { type: 'separator' },
              { role: 'quit', label: '退出 GraphCraft' },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        { role: 'close', label: '关闭窗口' },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: '退出 GraphCraft' }]),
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
      submenu: [{ label: '关于 GraphCraft', click: showAboutDialog }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  if (!fs.existsSync(indexPath)) {
    dialog.showErrorBox(
      '无法启动 GraphCraft',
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
      // 隐藏窗口（自动化测试）时不节流渲染，保证布局与命中测试仍然准确。
      backgroundThrottling: false,
    },
  });
  mainWindow = win;

  attachNavigationGuards(win.webContents);
  const broadcastWindowState = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('graphcraft:window-state', win.isMaximized());
  };
  win.on('maximize', broadcastWindowState);
  win.on('unmaximize', broadcastWindowState);

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    // GRAPHCRAFT_HEADLESS=1：自动化测试用，窗口保持隐藏但仍完成渲染与布局，
    // 不抢前台、不触发任务栏闪动。手动启动不受影响。
    if (process.env.GRAPHCRAFT_HEADLESS === '1') return;
    win.show();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
    if (isMainFrame) {
      console.error(`[graphcraft] 页面加载失败 (${code} ${description}): ${validatedUrl}`);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[graphcraft] 渲染进程退出：${details.reason}`);
  });

  win.loadFile(indexPath).catch((error) => {
    console.error('[graphcraft] 无法加载本地页面:', error);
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
      console.error('[graphcraft] 启动失败:', error);
      dialog.showErrorBox(
        'GraphCraft 启动失败',
        error instanceof Error ? error.message : String(error),
      );
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
