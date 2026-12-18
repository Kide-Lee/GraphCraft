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
    ipcRenderer.send('recipe-loom:window-minimize');
  },
  toggleMaximize() {
    ipcRenderer.send('recipe-loom:window-toggle-maximize');
  },
  close() {
    ipcRenderer.send('recipe-loom:window-close');
  },
  isMaximized() {
    return ipcRenderer.invoke('recipe-loom:window-is-maximized');
  },
  onMaximizedChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('窗口状态回调必须是函数');
    const handler = (_event, maximized) => listener(maximized === true);
    ipcRenderer.on('recipe-loom:window-state', handler);
    return () => ipcRenderer.removeListener('recipe-loom:window-state', handler);
  },
});

const api = {
  isDesktop: true,
  windowControls,
  saveExport(options) {
    if (!options || typeof options !== 'object') {
      return Promise.reject(new TypeError('导出参数无效'));
    }
    return ipcRenderer.invoke('recipe-loom:save-export', {
      kind: options.kind,
      suggestedName: options.suggestedName,
      data: options.data,
    });
  },
  toggleDevTools() {
    ipcRenderer.send('recipe-loom:toggle-dev-tools');
  },
};

contextBridge.exposeInMainWorld('recipeLoom', Object.freeze(api));
