'use strict';

/**
 * 只向渲染层暴露一个窄接口：把导出的字节交给主进程弹出原生保存对话框。
 * 不暴露 ipcRenderer、文件系统或任何 Node.js 能力。
 */
const { contextBridge, ipcRenderer } = require('electron');

const api = {
  isDesktop: true,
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
};

contextBridge.exposeInMainWorld('recipeLoom', Object.freeze(api));
