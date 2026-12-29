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
const { createProjectFileManager } = require('./projectFile.cjs');
const { createCliBridge } = require('./cliBridge.cjs');
const CLI_COMMANDS = require('./cli-whitelist.cjs');
const {
  acceptLaunchFilePath,
  createLaunchQueue,
  resolveLaunchFile,
} = require('./launchFile.cjs');

const APP_ID = 'com.graphcraft.app';
const APP_TITLE = 'GraphCraft';
const MAX_EXPORT_BYTES = 256 * 1024 * 1024;
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

// 冒烟测试或便携数据目录可以在启动前覆盖 userData 位置。
if (process.env.GRAPHCRAFT_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.GRAPHCRAFT_USER_DATA_DIR));
}

const appRoot = app.getAppPath();
const launchFileOptions = { cwd: process.cwd(), appPath: appRoot, execPath: process.execPath };
const initialLaunchFile = resolveLaunchFile(process.argv, launchFileOptions);
const launchQueue = createLaunchQueue();
if (initialLaunchFile) launchQueue.enqueue(initialLaunchFile);
const preloadPath = path.join(__dirname, 'preload.cjs');
const iconPath = path.join(appRoot, 'build', 'icon.png');
const distDir = path.join(appRoot, 'dist');
const indexPath = path.join(distDir, 'index.html');

/** 工程文件过滤器：默认 .graft，同时保留 .json 便于与既有工程文件互通。 */
const PROJECT_FILE_FILTERS = [
  { name: 'GraphCraft 工程', extensions: ['graft'] },
  { name: 'JSON 文件', extensions: ['json'] },
];
const EXPORT_SPECS = {
  // kind 仍是 'json'（IPC 兼容）；保存的默认扩展名为 .graft。
  json: {
    extension: 'graft',
    acceptedExtensions: ['graft', 'json'],
    title: '导出 GraphCraft 工程',
    filters: PROJECT_FILE_FILTERS,
  },
  png: {
    extension: 'png',
    title: '导出 PNG 高清图',
    filters: [{ name: 'PNG 图片', extensions: ['png'] }],
  },
};

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {ReturnType<typeof createProjectFileManager> | null} */
let projectFiles = null;
/** @type {ReturnType<typeof createCliBridge> | null} */
let cliBridge = null;
let rendererReady = false;
let cliRequestSeq = 0;
/** @type {Map<number, { resolve: (value: any) => void; timer: NodeJS.Timeout }>} */
const pendingCliRequests = new Map();
const RENDERER_CLI_TIMEOUT_MS = 25000;
const CLOSE_FLUSH_TIMEOUT_MS = 12000;
let allowWindowClose = false;
let closeFlushInFlight = false;
let restoreUsed = false;
/** will-quit 异步收尾状态：inFlight 防止重复进入，done 让收尾后的第二次 will-quit 放行。 */
let quitCleanupInFlight = false;
let quitCleanupDone = false;

/** 只通知渲染层「有待取启动工程」，不携带路径；渲染层必须再经 take-launch-project 授权取回。 */
function notifyLaunchProjectAvailable() {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  try {
    win.webContents.send('graphcraft:launch-project-available');
  } catch {
    // 渲染层尚未就绪时忽略；队列保留，挂载后的 drain 会取走。
  }
}

function enqueueLaunchFile(filePath) {
  if (!launchQueue.enqueue(filePath)) return false;
  notifyLaunchProjectAvailable();
  return true;
}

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

function sanitizeExportName(raw, extension, acceptedExtensions = [extension]) {
  const suffixes = [
    ...new Set(
      acceptedExtensions
        .map((ext) => `.${String(ext).replace(/^\.+/, '').toLowerCase()}`)
        .filter((suffix) => suffix.length > 1),
    ),
  ];
  let stem = typeof raw === 'string' ? raw : '';
  stem = stem.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  const lower = stem.toLowerCase();
  const matched = suffixes.find((suffix) => lower.endsWith(suffix));
  if (matched) stem = stem.slice(0, -matched.length);
  stem = stem.replace(/[. ]+$/g, '').trim().slice(0, 120) || 'graphcraft';
  return `${stem}.${extension}`;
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
    const suggestedName = sanitizeExportName(
      options.suggestedName,
      spec.extension,
      spec.acceptedExtensions ?? [spec.extension],
    );
    const result = await dialog.showSaveDialog(win, {
      title: spec.title,
      buttonLabel: '保存',
      defaultPath: path.join(app.getPath('downloads'), suggestedName),
      filters: spec.filters,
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
    if (pending.kind === 'json') {
      projectFiles?.authorizePath(pending.filePath);
      return { saved: true, filePath: forwardSlashes(pending.filePath), bindToken: projectFiles?.issueBindToken(pending.filePath) ?? null };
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
        ...PROJECT_FILE_FILTERS,
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    if (!projectFiles) throw new Error('工程文件服务尚未就绪');
    let read;
    try {
      read = await projectFiles.readPathLocked(filePath);
    } catch (error) {
      console.error('[graphcraft] 读取所选工程失败:', error);
      throw new Error('无法读取所选文件');
    }
    if (!read || read.ok !== true) throw new Error(read?.error || '无法读取所选文件');
    projectFiles.authorizePath(filePath);
    return {
      path: forwardSlashes(filePath),
      text: read.text,
      hash: read.hash,
      bindToken: projectFiles.issueBindToken(filePath),
    };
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

    const suggestedName = sanitizeExportName(
      options.suggestedName,
      spec.extension,
      spec.acceptedExtensions ?? [spec.extension],
    );
    const result = await dialog.showSaveDialog(mainWindow, {
      title: spec.title,
      buttonLabel: '保存',
      defaultPath: path.join(app.getPath('downloads'), suggestedName),
      filters: spec.filters,
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (result.canceled || !result.filePath) return { saved: false };

    try {
      await fs.promises.writeFile(result.filePath, data);
    } catch (error) {
      console.error('[graphcraft] 写入导出文件失败:', error);
      throw new Error('无法写入所选位置，请检查文件夹权限后重试');
    }
    if (kind === 'json') {
      projectFiles?.authorizePath(result.filePath);
      return { saved: true, filePath: forwardSlashes(result.filePath), bindToken: projectFiles?.issueBindToken(result.filePath) ?? null };
    }
    return { saved: true, filePath: forwardSlashes(result.filePath) };
  });

  const windowFor = (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return null;
    return mainWindow;
  };

  /**
   * 启动参数 / 第二实例 / macOS open-file 排队的工程文件：
   * 仅主窗口可取；只在这里对候选路径授权并签发一次性绑定令牌，
   * 路径从不来自渲染层参数，真正读取仍由 projectFiles.stageBind 完成。
   */
  ipcMain.handle('graphcraft:take-launch-project', async (event) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面读取启动工程');
    if (!projectFiles) throw new Error('工程文件服务尚未就绪');
    for (;;) {
      const filePath = launchQueue.take();
      if (!filePath) return null;
      // 启动文件先做进程内临时授权（不写 authorized-files.json）；只有 stageBind → commitBind 成功后才持久化。
      if (!projectFiles.authorizePath(filePath, { persist: false })) continue;
      const bindToken = projectFiles.issueBindToken(filePath);
      if (!bindToken) continue;
      return { path: forwardSlashes(filePath), bindToken };
    }
  });

  /** 工程文件绑定 / 自动保存 / 外部变更（只作用于当前绑定路径）。 */
  ipcMain.handle('graphcraft:bind-project-file', async (event, rawPath, rawToken) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面绑定工程文件');
    if (!projectFiles) throw new Error('工程文件服务尚未就绪');
    return projectFiles.bind(rawPath, rawToken);
  });
  /** 打开工程的两阶段绑定：先暂存读取并解析，合法后再提交绑定；失败不破坏旧绑定。 */
  ipcMain.handle('graphcraft:stage-project-bind', async (event, rawPath, rawToken) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面暂存绑定工程文件');
    if (!projectFiles) throw new Error('工程文件服务尚未就绪');
    return projectFiles.stageBind(rawPath, rawToken);
  });
  ipcMain.handle('graphcraft:commit-project-bind', async (event, stageId) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面提交绑定工程文件');
    if (!projectFiles) throw new Error('工程文件服务尚未就绪');
    return projectFiles.commitStagedBind(stageId);
  });
  ipcMain.handle('graphcraft:cancel-project-bind', async (event, stageId) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面取消绑定工程文件');
    if (!projectFiles) return { ok: true };
    return projectFiles.cancelStagedBind(stageId);
  });
  ipcMain.handle('graphcraft:ack-external-change', async (event, hash) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面确认外部变更');
    if (!projectFiles) return { ok: false, error: 'NOT_BOUND' };
    return projectFiles.acknowledgeChange(hash);
  });
  ipcMain.handle('graphcraft:restore-project-file', async (event, rawPath) => {
    const win = windowFor(event);
    if (!win) throw new Error('不允许从当前页面恢复工程文件');
    if (!projectFiles) throw new Error('工程文件服务尚未就绪');
    if (restoreUsed) {
      return { ok: false, error: '恢复工程绑定仅允许在应用启动阶段调用一次；之后请使用「打开」重新选择文件', code: 'RESTORE_USED' };
    }
    restoreUsed = true;
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) {
      return { ok: false, error: '工程路径无效', code: 'INVALID_PATH' };
    }
    const resolved = path.resolve(rawPath);
    const lastBound = projectFiles.getLastBoundPath();
    const sameLast = Boolean(lastBound) && path.resolve(lastBound) === resolved;
    if (projectFiles.isAuthorized(resolved) && sameLast) {
      return projectFiles.restore(resolved);
    }
    let isFile = false;
    try {
      const stat = await fs.promises.stat(resolved);
      isFile = stat.isFile() && stat.size <= MAX_IMPORT_BYTES;
    } catch {
      isFile = false;
    }
    if (isFile) {
      if (process.env.GRAPHCRAFT_HEADLESS === '1') {
        // 无头自动化不弹原生模态框；给出明确提示，用户可通过「打开」重新选择并授权该文件。
        return { ok: false, error: '工程文件尚未授权恢复，请通过「打开」重新选择该文件', code: 'NEEDS_AUTH' };
      }
      // 升级迁移 / 授权列表缺失：由用户明确确认后才重新授权该路径。
      const choice = await dialog.showMessageBox(win, {
        type: 'question',
        title: '恢复上次绑定工程',
        message: '是否重新授权并恢复上次绑定的工程文件？',
        detail: resolved,
        buttons: ['恢复并绑定', '取消'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 0) {
        projectFiles.allowRestore(resolved);
        return projectFiles.restore(resolved);
      }
      return { ok: false, error: '用户取消恢复该工程文件', code: 'CANCELLED' };
    }
    return projectFiles.restore(resolved);
  });
  ipcMain.handle('graphcraft:unbind-project-file', async (event) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面解除工程绑定');
    if (!projectFiles) return { ok: false, error: '工程文件服务尚未就绪' };
    return projectFiles.unbind();
  });
  ipcMain.handle('graphcraft:save-project-file', async (event, data, expectedProjectPath) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面写入工程文件');
    if (!projectFiles) return { ok: false, error: 'NOT_BOUND' };
    return projectFiles.save(data, expectedProjectPath);
  });
  ipcMain.handle('graphcraft:read-bound-project', async (event) => {
    if (!windowFor(event)) throw new Error('不允许从当前页面读取工程文件');
    if (!projectFiles) return null;
    return projectFiles.read();
  });

  /** CLI 本地桥：渲染进程注册处理后回传响应；主进程只转发并校验归属。 */
  ipcMain.on('graphcraft:cli-bridge-ready', (event) => {
    if (mainWindow && event.sender === mainWindow.webContents) rendererReady = true;
  });
  ipcMain.on('graphcraft:cli-bridge-unready', (event) => {
    if (mainWindow && event.sender === mainWindow.webContents) rendererReady = false;
  });
  ipcMain.on('graphcraft:cli-response', (event, message) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    if (!message || typeof message !== 'object' || typeof message.id !== 'number') return;
    const entry = pendingCliRequests.get(message.id);
    if (!entry) return;
    pendingCliRequests.delete(message.id);
    entry.resolve(message.response && typeof message.response === 'object' ? message.response : {
      ok: false,
      error: { code: 'INTERNAL', message: '应用返回了空响应' },
    });
  });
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

function forwardCliToRenderer(action, payload, timeoutMs = RENDERER_CLI_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const win = mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed() || !rendererReady) {
      resolve(null);
      return;
    }
    let outgoingPayload = payload && typeof payload === 'object' ? { ...payload } : {};
    let expectedPath = null;
    let expectedEpoch = null;
    if (action === 'exec' && projectFiles) {
      const bound = projectFiles.getBoundPath();
      expectedPath = bound ? forwardSlashes(bound) : '';
      expectedEpoch = projectFiles.getEpoch();
      outgoingPayload = { ...outgoingPayload, expectedProjectPath: expectedPath, expectedEpoch };
    }
    const settle = (response) => {
      if (
        action === 'exec' &&
        projectFiles &&
        (projectFiles.getEpoch() !== expectedEpoch ||
          (projectFiles.getBoundPath() ? forwardSlashes(projectFiles.getBoundPath()) : '') !== expectedPath)
      ) {
        resolve({
          ok: false,
          error: { code: 'NOT_OWNER', message: '工程已在命令执行期间切换，未确认写入当前工程；请重新读取后再试' },
        });
        return;
      }
      resolve(response);
    };
    cliRequestSeq += 1;
    const id = cliRequestSeq;
    const timer = setTimeout(() => {
      const pending = pendingCliRequests.get(id);
      if (!pending) return;
      pendingCliRequests.delete(id);
      // 先通知渲染进程取消/放弃该请求（提交前检查），再返回独立 TIMEOUT（CLI 不自动重试）。
      try {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send('graphcraft:cli-cancel', { id });
        }
      } catch {
        // 忽略
      }
      resolve({ ok: false, error: { code: 'TIMEOUT', message: '应用响应超时，请重新读取后再决定是否重试' } });
    }, timeoutMs);
    pendingCliRequests.set(id, {
      resolve: (response) => {
        clearTimeout(timer);
        settle(response);
      },
      timer,
    });
    try {
      win.webContents.send('graphcraft:cli-request', {
        id,
        action,
        payload: outgoingPayload,
        deadline: Date.now() + timeoutMs,
      });
    } catch {
      clearTimeout(timer);
      pendingCliRequests.delete(id);
      resolve(null);
    }
  });
}

async function startCliBridge() {
  if (!cliBridge) return;
  try {
    await cliBridge.start();
  } catch (error) {
    console.error('[graphcraft] 无法启动本地 CLI 控制通道:', error);
  }
}

function stopCliBridge() {
  try {
    cliBridge?.stop();
  } catch (error) {
    console.error('[graphcraft] 关闭本地 CLI 控制通道失败:', error);
  }
  rendererReady = false;
  for (const [, entry] of pendingCliRequests) {
    try {
      entry.resolve(null);
    } catch {
      // 忽略
    }
  }
  pendingCliRequests.clear();
}

function showAboutDialog() {
  const options = {
    type: 'info',
    title: '关于 GraphCraft',
    message: APP_TITLE,
    detail: [
      `版本 ${app.getVersion()}`,
      '',
      '一个以无边画布呈现枚举、引用与表格的通用选择编辑器。',
      '打开 .graft 编辑选择工程（兼容 .json），或导出 PNG 分享。',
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
  rendererReady = false;
  allowWindowClose = false;
  closeFlushInFlight = false;
  restoreUsed = false;

  attachNavigationGuards(win.webContents);
  win.webContents.on('did-start-loading', () => {
    if (mainWindow === win) {
      rendererReady = false;
      // 页面重新加载时可再次进行启动恢复（仍只接受上次绑定路径 / 已授权路径）。
      restoreUsed = false;
    }
  });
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
  // 关闭窗口前请求渲染进程保存（debounce 中的编辑也落盘）；保存失败则阻止关闭并提示。
  win.on('close', (event) => {
    if (allowWindowClose || !rendererReady) return;
    event.preventDefault();
    if (closeFlushInFlight) return;
    closeFlushInFlight = true;
    forwardCliToRenderer('flush', {}, CLOSE_FLUSH_TIMEOUT_MS)
      .then((response) => {
        closeFlushInFlight = false;
        if (win.isDestroyed()) return;
        if (response && response.ok === true) {
          allowWindowClose = true;
          win.close();
          return;
        }
        const message =
          response && response.error && response.error.message
            ? response.error.message
            : '应用未能在关闭前完成保存';
        try {
          dialog.showMessageBoxSync(win, {
            type: 'error',
            title: '保存失败，未关闭窗口',
            message: '无法保存当前工程，窗口未关闭以避免丢失未保存的修改。',
            detail: message,
            buttons: ['好的'],
            noLink: true,
          });
        } catch (error) {
          console.error('[graphcraft] 显示关闭保存失败提示失败:', error);
        }
      })
      .catch((error) => {
        closeFlushInFlight = false;
        console.error('[graphcraft] 关闭前保存失败:', error);
      });
  });
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
      stopCliBridge();
      // 窗口关闭只解除当前会话绑定；保留 lastBoundPath 供下次启动恢复（不触发用户确认）。
      void projectFiles?.unbind(true).catch((error) => {
        console.error('[graphcraft] 解除工程文件绑定失败:', error);
      });
    }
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
  void startCliBridge();
  return win;
}

if (!app.requestSingleInstanceLock({ launchFile: initialLaunchFile })) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory, additionalData) => {
    const cwd =
      typeof workingDirectory === 'string' && workingDirectory ? workingDirectory : process.cwd();
    const fromData =
      additionalData && typeof additionalData.launchFile === 'string'
        ? acceptLaunchFilePath(additionalData.launchFile, launchFileOptions)
        : null;
    const incoming =
      fromData ??
      resolveLaunchFile(Array.isArray(commandLine) ? commandLine : [], {
        ...launchFileOptions,
        cwd,
      });
    if (incoming) enqueueLaunchFile(incoming);
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });

  // macOS：Finder / Dock / `open -a GraphCraft file.graft` 通过 open-file 递交文件（.json 兼容）。
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    const incoming = acceptLaunchFilePath(filePath, launchFileOptions);
    if (!incoming) return;
    enqueueLaunchFile(incoming);
    if (!mainWindow && app.isReady() && projectFiles) createWindow();
  });

  app
    .whenReady()
    .then(() => {
      if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
      configureSession(session.defaultSession);
      const userDataDir = app.getPath('userData');
      projectFiles = createProjectFileManager({
        userDataDir,
        onExternalChange: (change) => {
          const win = mainWindow;
          if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
          win.webContents.send('graphcraft:external-change', change);
        },
      });
      cliBridge = createCliBridge({
        userDataDir,
        appVersion: app.getVersion(),
        getWindow: () => mainWindow,
        isRendererReady: () => rendererReady,
        getBoundProjectPath: () => projectFiles?.getBoundPath() ?? null,
        forwardToRenderer: (action, payload) => forwardCliToRenderer(action, payload),
        allowedCommands: CLI_COMMANDS,
      });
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

  // 退出前阻止默认退出一次：等待主进程已接受的保存操作排空并释放旁路锁后再真正退出，
  // 避免进程在 finally 释放 <file>.graphcraft.lock 之前结束而留下锁文件。
  app.on('will-quit', (event) => {
    // 无条件停止 CLI 控制通道：等待退出期间 macOS activate / 第二实例可能重新启动它，第二次 will-quit 也要再停。
    stopCliBridge();
    if (quitCleanupDone) return;
    event.preventDefault();
    if (quitCleanupInFlight) return;
    quitCleanupInFlight = true;
    void (async () => {
      try {
        await projectFiles?.shutdown();
      } catch (error) {
        console.error('[graphcraft] 退出前收尾工程文件服务失败:', error);
      } finally {
        quitCleanupInFlight = false;
        quitCleanupDone = true;
        app.quit();
      }
    })();
  });
}
