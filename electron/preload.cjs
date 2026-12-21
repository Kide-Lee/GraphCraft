'use strict';

/**
 * 只向渲染层暴露三个窄接口：
 * - saveExport：把导出的字节交给主进程弹出原生保存对话框；
 * - windowControls：自绘标题栏按钮使用的最小化 / 最大化 / 关闭与状态订阅。
 * - toggleDevTools：只从顶栏菜单切换开发者工具，不暴露通用 IPC。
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

const api = {
  isDesktop: true,
  windowControls,
  files,
  /** 打开一个 .json 工程：主进程弹原生选择器并读回文本与正斜杠路径。 */
  openProject() {
    return ipcRenderer.invoke('graphcraft:open-project');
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
