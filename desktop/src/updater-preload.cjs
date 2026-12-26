// 独立更新弹窗最小化 preload：隔绝 Node.js 访问，仅暴露状态接收与按钮动作
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("updaterApi", {
  onState: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("updater:state", handler);
    return () => ipcRenderer.removeListener("updater:state", handler);
  },
  ready: () => ipcRenderer.send("updater:ready"),
  action: (name) => ipcRenderer.send("updater:action", name),
});
