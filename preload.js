const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tmuxChrome", {
  window: {
    minimize: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
    close: () => ipcRenderer.invoke("window:close"),
  },
  tmux: {
    sessions: () => ipcRenderer.invoke("tmux:sessions"),
    createSession: (payload) => ipcRenderer.invoke("tmux:create-session", payload),
    activePaneInfo: (payload) => ipcRenderer.invoke("tmux:active-pane-info", payload),
    renameSession: (payload) => ipcRenderer.invoke("tmux:rename-session", payload),
    killSession: (payload) => ipcRenderer.invoke("tmux:kill-session", payload),
    resetWindow: (payload) => ipcRenderer.invoke("tmux:reset-window", payload),
    listWindows: (payload) => ipcRenderer.invoke("tmux:list-windows", payload),
    listAllWindows: () => ipcRenderer.invoke("tmux:list-all-windows"),
    selectWindow: (payload) => ipcRenderer.invoke("tmux:select-window", payload),
    newWindow: (payload) => ipcRenderer.invoke("tmux:new-window", payload),
    killWindow: (payload) => ipcRenderer.invoke("tmux:kill-window", payload),
    ensureViewSession: (payload) => ipcRenderer.invoke("tmux:ensure-view-session", payload),
    listPanes: (payload) => ipcRenderer.invoke("tmux:list-panes", payload),
    selectPane: (payload) => ipcRenderer.invoke("tmux:select-pane", payload),
    setSessionMouse: (payload) => ipcRenderer.invoke("tmux:set-session-mouse", payload),
    sendKeys: (payload) => ipcRenderer.invoke("tmux:send-keys", payload),
    copyModeCommand: (payload) => ipcRenderer.invoke("tmux:copy-mode-command", payload),
    scrollHistory: (payload) => ipcRenderer.invoke("tmux:scroll-history", payload),
  },
  app: {
    readSettings: () => ipcRenderer.invoke("app:settings:read"),
    writeSettings: (payload) => ipcRenderer.invoke("app:settings:write", payload),
    readClipboard: () => ipcRenderer.invoke("app:clipboard:read"),
    writeClipboard: (payload) => ipcRenderer.invoke("app:clipboard:write", payload),
    pickDirectory: (payload) => ipcRenderer.invoke("app:pick-directory", payload),
    discoverDirectories: () => ipcRenderer.invoke("app:discover-directories"),
  },
  notifications: {
    list: () => ipcRenderer.invoke("notifications:list"),
    clear: (payload) => ipcRenderer.invoke("notifications:clear", payload),
    clearAll: () => ipcRenderer.invoke("notifications:clear-all"),
    notify: (payload) => ipcRenderer.invoke("notifications:notify", payload),
  },
  workspace: {
    inspect: (payload) => ipcRenderer.invoke("workspace:inspect", payload),
    inspectAll: (payload) => ipcRenderer.invoke("workspace:inspect-all", payload),
  },
  ui: {
    sessionContextMenu: (payload) => ipcRenderer.invoke("ui:session-context-menu", payload),
  },
  pty: {
    create: (payload) => ipcRenderer.invoke("pty:create", payload),
    write: (payload) => ipcRenderer.invoke("pty:write", payload),
    resize: (payload) => ipcRenderer.invoke("pty:resize", payload),
    kill: (payload) => ipcRenderer.invoke("pty:kill", payload),
    onData: (callback) => {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on("pty:data", handler);
      return () => ipcRenderer.off("pty:data", handler);
    },
    onExit: (callback) => {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on("pty:exit", handler);
      return () => ipcRenderer.off("pty:exit", handler);
    },
  },
});
