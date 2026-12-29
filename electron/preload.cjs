'use strict';

/**
 * 只向渲染层暴露三个窄接口：
 * - saveExport：把导出的字节交给主进程弹出原生保存对话框；
 * - windowControls：自绘标题栏按钮使用的最小化 / 最大化 / 关闭与状态订阅。
 * - toggleDevTools：只从顶栏菜单切换开发者工具，不暴露通用 IPC。
 * 另含启动文件窄接口：只通知「有待取文件」，路径与一次性绑定令牌仅能向主进程取回。
 * 不暴露 ipcRenderer、文件系统或任何 Node.js 能力。
 */
const { contextBridge, ipcRenderer } = require('electron');

const windowControls = Object.freeze({
  minimize() {
    ipcRenderer.send('graphcraft:window-minimize');
  },
  toggleMaximize() {
    ipcRenderer.send('graphcraft:window-toggle-maximize');
  },
  close() {
    ipcRenderer.send('graphcraft:window-close');
  },
  isMaximized() {
    return ipcRenderer.invoke('graphcraft:window-is-maximized');
  },
  onMaximizedChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('窗口状态回调必须是函数');
    const handler = (_event, maximized) => listener(maximized === true);
    ipcRenderer.on('graphcraft:window-state', handler);
    return () => ipcRenderer.removeListener('graphcraft:window-state', handler);
  },
});

/**
 * 文件地址字段专用的窄接口。渲染层只能：
 * - 让系统弹出文件 / 目录选择器；
 * - 查询某个路径是否存在；
 * - 在系统文件管理器中显示文件 / 打开所在目录；
 * - 取得默认工程目录（系统“文档”目录）。
 * 不暴露任意读写文件的能力。
 */
const files = Object.freeze({
  pickFile(options) {
    return ipcRenderer.invoke('graphcraft:pick-file', options && typeof options === 'object' ? options : {});
  },
  pickDirectory(options) {
    return ipcRenderer.invoke(
      'graphcraft:pick-directory',
      options && typeof options === 'object' ? options : {},
    );
  },
  statPath(target) {
    return ipcRenderer.invoke('graphcraft:path-stat', String(target ?? ''));
  },
  revealPath(target) {
    return ipcRenderer.invoke('graphcraft:reveal-path', String(target ?? ''));
  },
  defaultProjectDir() {
    return ipcRenderer.invoke('graphcraft:default-project-dir');
  },
});

/**
 * 工程文件绑定窄接口：只操作主进程当前绑定的那一个工程文件（路径经打开 / 导出授权）。
 * save / read 不接受任意路径；onExternalChange 只订阅主进程监听该绑定文件的外部变化。
 */
let projectEpoch = 0;
const rememberEpoch = (result) => {
  if (result && typeof result === 'object' && typeof result.epoch === 'number') projectEpoch = result.epoch;
  return result;
};
const project = Object.freeze({
  bind(filePath, bindToken) {
    if (typeof filePath !== 'string' || !filePath || typeof bindToken !== 'string' || !bindToken) {
      return Promise.reject(new TypeError('工程绑定参数无效（需要路径与一次性绑定令牌）'));
    }
    return ipcRenderer.invoke('graphcraft:bind-project-file', filePath, bindToken).then(rememberEpoch);
  },
  stageBind(filePath, bindToken) {
    if (typeof filePath !== 'string' || !filePath || typeof bindToken !== 'string' || !bindToken) {
      return Promise.reject(new TypeError('工程暂存绑定参数无效（需要路径与一次性绑定令牌）'));
    }
    return ipcRenderer.invoke('graphcraft:stage-project-bind', filePath, bindToken);
  },
  commitBind(stageId) {
    if (typeof stageId !== 'string' || !stageId) return Promise.reject(new TypeError('绑定会话无效'));
    return ipcRenderer.invoke('graphcraft:commit-project-bind', stageId).then(rememberEpoch);
  },
  cancelBind(stageId) {
    if (typeof stageId !== 'string' || !stageId) return Promise.resolve({ ok: true });
    return ipcRenderer.invoke('graphcraft:cancel-project-bind', stageId);
  },
  acknowledgeChange(hash) {
    if (typeof hash !== 'string' || !hash) return Promise.resolve({ ok: false, error: 'INVALID_HASH' });
    return ipcRenderer.invoke('graphcraft:ack-external-change', hash);
  },
  restore(filePath) {
    if (typeof filePath !== 'string' || !filePath) {
      return Promise.reject(new TypeError('工程路径无效'));
    }
    return ipcRenderer.invoke('graphcraft:restore-project-file', filePath).then(rememberEpoch);
  },
  unbind() {
    return ipcRenderer.invoke('graphcraft:unbind-project-file').then(rememberEpoch);
  },
  epoch() {
    return projectEpoch;
  },
  save(data, expectedProjectPath) {
    return ipcRenderer.invoke(
      'graphcraft:save-project-file',
      data,
      typeof expectedProjectPath === 'string' ? expectedProjectPath : undefined,
    );
  },
  read() {
    return ipcRenderer.invoke('graphcraft:read-bound-project');
  },
  onExternalChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('外部变更回调必须是函数');
    const handler = (_event, change) => listener(change);
    ipcRenderer.on('graphcraft:external-change', handler);
    return () => ipcRenderer.removeListener('graphcraft:external-change', handler);
  },
});

/**
 * 应用内本地 CLI 桥（socket / named pipe → 主进程 → 渲染进程）：
 * 只暴露注册请求处理器与回传响应的能力；不暴露通用 ipcRenderer。
 */
const cliBridgeCancelledIds = new Set();
const cliBridge = Object.freeze({
  onRequest(handler) {
    if (typeof handler !== 'function') throw new TypeError('CLI 请求处理器必须是函数');
    let active = true;
    const cancelled = cliBridgeCancelledIds;
    const cancelListener = (_event, message) => {
      if (message && typeof message.id === 'number') cancelled.add(message.id);
    };
    const listener = async (_event, request) => {
      if (!active || !request || typeof request !== 'object' || typeof request.id !== 'number') return;
      if (request.action !== 'describe' && request.action !== 'exec' && request.action !== 'flush') return;
      let response;
      try {
        response = await handler({
          action: request.action,
          payload: request.payload && typeof request.payload === 'object' ? request.payload : {},
          requestId: request.id,
          deadline: typeof request.deadline === 'number' ? request.deadline : undefined,
        });
      } catch (error) {
        response = {
          ok: false,
          error: {
            code: error && typeof error.code === 'string' ? error.code : 'INTERNAL',
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
      cancelled.delete(request.id);
      if (!active) return;
      ipcRenderer.send('graphcraft:cli-response', {
        id: request.id,
        response:
          response && typeof response === 'object'
            ? response
            : { ok: false, error: { code: 'INTERNAL', message: '应用返回了空响应' } },
      });
    };
    ipcRenderer.on('graphcraft:cli-request', listener);
    ipcRenderer.on('graphcraft:cli-cancel', cancelListener);
    ipcRenderer.send('graphcraft:cli-bridge-ready');
    return () => {
      if (!active) return;
      active = false;
      cancelled.clear();
      ipcRenderer.removeListener('graphcraft:cli-request', listener);
      ipcRenderer.removeListener('graphcraft:cli-cancel', cancelListener);
      ipcRenderer.send('graphcraft:cli-bridge-unready');
    };
  },
  isCancelled(requestId) {
    return typeof requestId === 'number' && cliBridgeCancelledIds.has(requestId);
  },
});

const api = {
  isDesktop: true,
  windowControls,
  files,
  project,
  cliBridge,
  /** 打开一个 .graft / .json 工程：主进程弹原生选择器并读回文本与正斜杠路径。 */
  openProject() {
    return ipcRenderer.invoke('graphcraft:open-project');
  },
  /** 取出主进程排队的启动 / 第二实例待打开工程：返回授权路径与一次性绑定令牌，空队列返回 null。 */
  takeLaunchProject() {
    return ipcRenderer.invoke('graphcraft:take-launch-project');
  },
  /** 主进程通知有新的启动文件待取（无路径负载）；返回退订函数。 */
  onLaunchProjectAvailable(listener) {
    if (typeof listener !== 'function') throw new TypeError('启动文件通知回调必须是函数');
    const handler = () => listener();
    ipcRenderer.on('graphcraft:launch-project-available', handler);
    return () => ipcRenderer.removeListener('graphcraft:launch-project-available', handler);
  },
  /** 先选导出位置（返回一次性 token 与路径），渲染层可在写入前按新目录重定位文件地址。 */
  prepareExport(options) {
    if (!options || typeof options !== 'object') {
      return Promise.reject(new TypeError('导出参数无效'));
    }
    return ipcRenderer.invoke('graphcraft:prepare-export', {
      kind: options.kind,
      suggestedName: options.suggestedName,
    });
  },
  /** 用 prepareExport 得到的 token 写入导出字节。 */
  writeExport(token, data) {
    return ipcRenderer.invoke('graphcraft:write-export', { token, data });
  },
  saveExport(options) {
    if (!options || typeof options !== 'object') {
      return Promise.reject(new TypeError('导出参数无效'));
    }
    return ipcRenderer.invoke('graphcraft:save-export', {
      kind: options.kind,
      suggestedName: options.suggestedName,
      data: options.data,
    });
  },
  toggleDevTools() {
    ipcRenderer.send('graphcraft:toggle-dev-tools');
  },
};

contextBridge.exposeInMainWorld('graphCraft', Object.freeze(api));
