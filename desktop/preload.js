'use strict';
/*
 * 桌面端最小暴露面：只给页面一个「截当前窗口」能力，用于问题反馈自动截图。
 * 不开 Node / 文件系统 / 任意 IPC；页面拿到的只是 data:image/jpeg;base64。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('owDesktop', {
  capture: () => ipcRenderer.invoke('ow:capture')
});