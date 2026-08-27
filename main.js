const { app, BrowserWindow, ipcMain, clipboard, Menu, dialog } = require("electron");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { execFile } = require("node:child_process");
const pty = require("node-pty");

const ptys = new Map();
const defaultSettings = {
  pinnedSessions: [],
  presets: [],
  workingDirectories: [],
  hiddenDirectories: [],
  directoryLastActiveSession: {},
  sessionRestoreSnapshots: [],
  sessionOrder: [],
  collapsedDirectories: [],
  lastSort: "manual",
  sessionRecency: {},
  sessionActions: {},
  notifications: [],
  workspaceMetadataCache: {},
  workspaceView: {
    activeWorkspace: "",
    sidebarWidth: 282,
    notificationPanelOpen: false,
    layout: "single",
  },
  appearanceTheme: "dark",
};

// Canonical versions of these utility functions live in utils.js (ES module for renderer).
// Duplicated here because main.js is CommonJS and cannot import ES modules synchronously.
// Keep in sync with utils.js when modifying.
function slugify(value) {
  const raw = (value || "tmux").toLowerCase();
  const cleaned = raw.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "tmux";
}

function normalizePath(value) {
  let clean = String(value || "").trim();
  if (!clean) return "";
  clean = clean.replace(/\/+/g, "/");
  if (!clean.startsWith("/")) return "";
  if (clean.length > 1) clean = clean.replace(/\/+$/, "");
  return clean || "/";
}

function pathDisplayName(dirPath) {
  if (!dirPath || dirPath === "/") return "/";
  const base = path.basename(dirPath);
  return base || dirPath;
}

function normalizeWorkingDirectories(items) {
  if (!Array.isArray(items)) return [];
  const byPath = new Set();
  const byId = new Set();
  const output = [];

  for (const entry of items) {
    const dirPath = normalizePath(entry?.path || "");
    if (!dirPath || byPath.has(dirPath)) continue;

    const rawName = String(entry?.name || "").trim();
    const name = rawName || pathDisplayName(dirPath);
    const baseId = slugify(entry?.id || name || dirPath);
    if (!baseId) continue;

    let id = baseId;
    let idx = 2;
    while (byId.has(id)) {
      id = `${baseId}-${idx}`;
      idx += 1;
    }

    byPath.add(dirPath);
    byId.add(id);
    output.push({ id, name, path: dirPath });
  }

  return output;
}

function normalizeHiddenDirectories(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((item) => normalizePath(item)).filter(Boolean))];
}

function normalizeCollapsedDirectories(items, validIds) {
  if (!Array.isArray(items)) return [];
  return [...new Set(items.map((id) => slugify(id || "")).filter((id) => validIds.has(id)))];
}

function normalizeDirectoryLastActiveSession(rawMap, workingDirectories) {
  const output = {};
  if (!rawMap || typeof rawMap !== "object") return output;

  const validPaths = new Set(
    Array.isArray(workingDirectories)
      ? workingDirectories.map((entry) => normalizePath(entry?.path || "")).filter(Boolean)
      : [],
  );

  for (const [rawPath, rawSession] of Object.entries(rawMap)) {
    const pathKey = normalizePath(rawPath || "");
    const sessionName = String(rawSession || "").trim();
    if (!pathKey || !sessionName) continue;
    if (validPaths.size > 0 && !validPaths.has(pathKey)) continue;
    output[pathKey] = sessionName;
  }

  return output;
}

function normalizeSessionRestoreSnapshots(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const output = [];

  for (const entry of items) {
    const name = String(entry?.name || "").trim();
    if (!name || seen.has(name)) continue;
    const cwd = normalizePath(entry?.cwd || "");
    seen.add(name);
    output.push({ name, cwd });
  }

  return output;
}

function runTmux(args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile("tmux", args, { encoding: "utf8" }, (error, stdout, stderr) => {
      if (error && !options.allowError) {
        reject(new Error((stderr || error.message || "").trim()));
        return;
      }
      resolve((stdout || "").trim());
    });
  });
}

function isValidSessionName(name) {
  return typeof name === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

function normalizeCommandList(lines) {
  if (!Array.isArray(lines)) return [];
  return lines.map((line) => String(line || "").trim()).filter(Boolean);
}

function normalizeSessionAction(raw) {
  const startCommands = normalizeCommandList(raw?.startCommands);
  const stopCommands = normalizeCommandList(raw?.stopCommands);
  const restartCommands = normalizeCommandList(raw?.restartCommands);
  if (startCommands.length === 0 && stopCommands.length === 0 && restartCommands.length === 0) {
    return null;
  }
  return {
    startCommands,
    stopCommands,
    restartCommands,
  };
}

function normalizeSessionActionsMap(rawMap) {
  const output = {};
  if (!rawMap || typeof rawMap !== "object") return output;

  for (const [sessionName, rawAction] of Object.entries(rawMap)) {
    const session = String(sessionName || "").trim();
    if (!session) continue;
    const action = normalizeSessionAction(rawAction);
    if (!action) continue;
    output[session] = action;
  }

  return output;
}

function normalizeSessionRecencyMap(rawMap) {
  const output = {};
  if (!rawMap || typeof rawMap !== "object") return output;

  for (const [sessionName, rawValue] of Object.entries(rawMap)) {
    const session = String(sessionName || "").trim();
    const value = Number(rawValue);
    if (!session || !Number.isFinite(value) || value <= 0) continue;
    output[session] = Math.trunc(value);
  }

  return output;
}

function normalizeNotifications(items) {
  if (!Array.isArray(items)) return [];
  const output = [];
  const seen = new Set();
  for (const entry of items) {
    const id = String(entry?.id || "").trim();
    const sessionName = String(entry?.sessionName || "").trim();
    if (!id || !sessionName || seen.has(id)) continue;
    seen.add(id);
    output.push({
      id,
      sessionName,
      paneId: String(entry?.paneId || "").trim(),
      title: String(entry?.title || "Notification").trim() || "Notification",
      body: String(entry?.body || "").trim(),
      source: String(entry?.source || "app").trim() || "app",
      createdAt: Number.isFinite(Number(entry?.createdAt)) ? Number(entry.createdAt) : Date.now(),
      readAt: Number.isFinite(Number(entry?.readAt)) && Number(entry.readAt) > 0
        ? Number(entry.readAt)
        : 0,
    });
  }
  return output.sort((a, b) => b.createdAt - a.createdAt).slice(0, 500);
}

function normalizeWorkspaceMetadataCache(rawMap) {
  const output = {};
  if (!rawMap || typeof rawMap !== "object") return output;
  for (const [rawPath, rawMeta] of Object.entries(rawMap)) {
    const cwd = normalizePath(rawPath || "");
    if (!cwd || !rawMeta || typeof rawMeta !== "object") continue;
    output[cwd] = {
      cwd,
      gitBranch: String(rawMeta.gitBranch || "").trim(),
      gitDirty: Boolean(rawMeta.gitDirty),
      inspectedAt: Number.isFinite(Number(rawMeta.inspectedAt)) ? Number(rawMeta.inspectedAt) : 0,
      ok: rawMeta.ok !== false,
    };
  }
  return output;
}

function normalizeWorkspaceView(rawView) {
  const view = rawView && typeof rawView === "object" ? rawView : {};
  const sidebarWidth = Number(view.sidebarWidth);
  const layout = String(view.layout || "single");
  return {
    activeWorkspace: String(view.activeWorkspace || "").trim(),
    sidebarWidth: Number.isFinite(sidebarWidth) ? Math.max(220, Math.min(520, Math.trunc(sidebarWidth))) : 282,
    notificationPanelOpen: Boolean(view.notificationPanelOpen),
    layout: layout === "side" || layout === "stack" ? layout : "single",
  };
}

function normalizeAppearanceTheme(value) {
  return value === "dark" ? "dark" : "light";
}

function deepMerge(target, source) {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (
      source[key] &&
      typeof source[key] === "object" &&
      !Array.isArray(source[key]) &&
      target[key] &&
      typeof target[key] === "object" &&
      !Array.isArray(target[key])
    ) {
      result[key] = deepMerge(target[key], source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

function settingsFilePath() {
  return path.join(app.getPath("userData"), "tmux-chrome.settings.json");
}

async function readSettings() {
  try {
    const file = settingsFilePath();
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    const legacyDirs = Array.isArray(parsed?.folders)
      ? parsed.folders.map((entry) => ({
          id: entry?.id,
          name: entry?.name,
          path: entry?.path,
        }))
      : [];
    const workingDirectories = normalizeWorkingDirectories(parsed?.workingDirectories || legacyDirs);
    const directoryIds = new Set(workingDirectories.map((entry) => entry.id));

    return {
      pinnedSessions: Array.isArray(parsed?.pinnedSessions)
        ? [...new Set(parsed.pinnedSessions.map((name) => String(name || "").trim()).filter(Boolean))]
        : [],
      presets: Array.isArray(parsed?.presets)
        ? parsed.presets
            .map((preset) => ({
              id: String(preset?.id || "").trim(),
              name: String(preset?.name || "").trim(),
              cwd: String(preset?.cwd || "").trim(),
              sessionName: String(preset?.sessionName || "").trim(),
              startupCommands: Array.isArray(preset?.startupCommands)
                ? preset.startupCommands.map((line) => String(line || "").trim()).filter(Boolean)
                : [],
            }))
            .filter((preset) => preset.id && preset.name && preset.cwd)
        : [],
      workingDirectories,
      hiddenDirectories: normalizeHiddenDirectories(parsed?.hiddenDirectories),
      sessionRestoreSnapshots: normalizeSessionRestoreSnapshots(parsed?.sessionRestoreSnapshots),
      sessionOrder: Array.isArray(parsed?.sessionOrder)
        ? [...new Set(parsed.sessionOrder.map((name) => String(name || "").trim()).filter(Boolean))]
        : [],
      directoryLastActiveSession: normalizeDirectoryLastActiveSession(
        parsed?.directoryLastActiveSession,
        workingDirectories,
      ),
      collapsedDirectories: normalizeCollapsedDirectories(
        parsed?.collapsedDirectories || parsed?.collapsedFolders,
        directoryIds,
      ),
      lastSort: parsed?.lastSort === "name" ? "name" : "manual",
      sessionRecency: normalizeSessionRecencyMap(parsed?.sessionRecency),
      sessionActions: normalizeSessionActionsMap(parsed?.sessionActions),
      notifications: normalizeNotifications(parsed?.notifications),
      workspaceMetadataCache: normalizeWorkspaceMetadataCache(parsed?.workspaceMetadataCache),
      workspaceView: normalizeWorkspaceView(parsed?.workspaceView),
      appearanceTheme: normalizeAppearanceTheme(parsed?.appearanceTheme),
    };
  } catch {
    return { ...defaultSettings };
  }
}

async function writeSettings(next) {
  const file = settingsFilePath();
  const merged = {
    ...defaultSettings,
    ...(next || {}),
  };
  const workingDirectories = normalizeWorkingDirectories(merged.workingDirectories);
  const directoryIds = new Set(workingDirectories.map((entry) => entry.id));

  const safe = {
    pinnedSessions: Array.isArray(merged.pinnedSessions)
      ? [...new Set(merged.pinnedSessions.map((name) => String(name || "").trim()).filter(Boolean))]
      : [],
    presets: Array.isArray(merged.presets)
      ? merged.presets
          .map((preset) => ({
            id: String(preset?.id || "").trim(),
            name: String(preset?.name || "").trim(),
            cwd: String(preset?.cwd || "").trim(),
            sessionName: String(preset?.sessionName || "").trim(),
            startupCommands: Array.isArray(preset?.startupCommands)
              ? preset.startupCommands.map((line) => String(line || "").trim()).filter(Boolean)
              : [],
            }))
            .filter((preset) => preset.id && preset.name && preset.cwd)
      : [],
    workingDirectories,
    hiddenDirectories: normalizeHiddenDirectories(merged.hiddenDirectories),
    sessionRestoreSnapshots: normalizeSessionRestoreSnapshots(merged.sessionRestoreSnapshots),
    sessionOrder: Array.isArray(merged.sessionOrder)
      ? [...new Set(merged.sessionOrder.map((name) => String(name || "").trim()).filter(Boolean))]
      : [],
    directoryLastActiveSession: normalizeDirectoryLastActiveSession(
      merged.directoryLastActiveSession,
      workingDirectories,
    ),
    collapsedDirectories: normalizeCollapsedDirectories(
      merged.collapsedDirectories || merged.collapsedFolders,
      directoryIds,
    ),
    lastSort: merged.lastSort === "name" ? "name" : "manual",
    sessionRecency: normalizeSessionRecencyMap(merged.sessionRecency),
    sessionActions: normalizeSessionActionsMap(merged.sessionActions),
    notifications: normalizeNotifications(merged.notifications),
    workspaceMetadataCache: normalizeWorkspaceMetadataCache(merged.workspaceMetadataCache),
    workspaceView: normalizeWorkspaceView(merged.workspaceView),
    appearanceTheme: normalizeAppearanceTheme(merged.appearanceTheme),
  };

  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(safe, null, 2));
  return safe;
}

function parseSessions(text) {
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, windows, attached, created] = line.split("\t");
      return {
        name,
        windows: Number(windows || 0),
        attached: attached === "1",
        created: Number(created || 0),
      };
    })
    .filter((session) => !String(session.name || "").startsWith("tmxview-"))
    .sort((a, b) => {
      if (a.created !== b.created) return a.created - b.created;
      return a.name.localeCompare(b.name);
    });
}

function parseWindows(text) {
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [index, name, active, panes] = line.split("\t");
      return {
        index: Number(index || 0),
        name: name || "",
        active: active === "1",
        panes: Number(panes || 0),
      };
    })
    .sort((a, b) => a.index - b.index);
}

function parseAllWindows(text) {
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [session, index, name, active, panes, activity] = line.split("\t");
      return {
        session: session || "",
        index: Number(index || 0),
        name: name || "",
        active: active === "1",
        panes: Number(panes || 0),
        activity: activity === "1",
      };
    })
    .filter((win) => !String(win.session || "").startsWith("tmxview-"))
    .sort((a, b) => {
      const bySession = a.session.localeCompare(b.session);
      if (bySession !== 0) return bySession;
      return a.index - b.index;
    });
}

function parsePanes(text) {
  if (!text) return [];
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [session, windowIndex, windowName, paneIndex, paneId, active, command, cwd, startCommand, alternateOn] =
        line.split("\t");
      return {
        session: session || "",
        windowIndex: Number(windowIndex || 0),
        windowName: windowName || "",
        paneIndex: Number(paneIndex || 0),
        paneId: paneId || "",
        active: active === "1",
        command: command || "",
        cwd: cwd || "",
        startCommand: startCommand || "",
        alternateOn: alternateOn === "1",
      };
    })
    .filter((pane) => !String(pane.session || "").startsWith("tmxview-"))
    .sort((a, b) => {
      const bySession = a.session.localeCompare(b.session);
      if (bySession !== 0) return bySession;
      if (a.windowIndex !== b.windowIndex) return a.windowIndex - b.windowIndex;
      return a.paneIndex - b.paneIndex;
    });
}

async function listSessions() {
  const out = await runTmux(
    [
      "list-sessions",
      "-F",
      "#{session_name}\t#{session_windows}\t#{?session_attached,1,0}\t#{session_created}",
    ],
    { allowError: true },
  );
  return parseSessions(out);
}

async function sessionExists(name) {
  if (!name) return false;
  try {
    await runTmux(["has-session", "-t", name]);
    return true;
  } catch {
    return false;
  }
}

async function uniqueSessionName(base) {
  const sessions = await listSessions();
  const existing = new Set(sessions.map((s) => s.name));
  if (!existing.has(base)) return base;
  let idx = 2;
  while (existing.has(`${base}-${idx}`)) idx += 1;
  return `${base}-${idx}`;
}

async function ensureSession(nameHint, cwdHint) {
  const cwd = cwdHint || os.homedir();
  const requested = slugify(nameHint || path.basename(cwd) || "tmux");

  if (nameHint && (await sessionExists(requested))) {
    return { session: requested, created: false };
  }

  const session = nameHint ? requested : await uniqueSessionName(requested);
  await runTmux(["new-session", "-d", "-s", session, "-c", cwd]);

  if (!(await sessionExists(session))) {
    throw new Error(`Failed to create tmux session '${session}'`);
  }
  return { session, created: true };
}

async function paneCwdForSession(session) {
  if (!session) return "";
  const out = await runTmux(
    ["display-message", "-p", "-t", session, "#{pane_current_path}"],
    { allowError: true },
  );
  return out || "";
}

async function activePaneForSession(session) {
  if (!session) return "";
  const out = await runTmux(
    ["display-message", "-p", "-t", session, "#{pane_id}"],
    { allowError: true },
  );
  return out || "";
}

async function activePaneInfoForSession(session, windowIndex) {
  if (!session) return null;
  const index = Number(windowIndex);
  const target =
    Number.isFinite(index) && index > 0 ? `${session}:${index}` : session;
  const out = await runTmux(
    [
      "display-message",
      "-p",
      "-t",
      target,
      "#{pane_id}\t#{pane_current_path}\t#{pane_current_command}\t#{window_index}\t#{window_name}\t#{pane_index}\t#{?pane_in_mode,1,0}\t#{alternate_on}",
    ],
    { allowError: true },
  );
  if (!out) return null;
  const [paneId, cwd, command, paneWindowIndex, windowName, paneIndex, inMode, alternateOn] = out.split("\t");
  return {
    paneId: paneId || "",
    cwd: cwd || "",
    command: command || "",
    windowIndex: Number(paneWindowIndex || 0),
    windowName: windowName || "",
    paneIndex: Number(paneIndex || 0),
    inMode: inMode === "1",
    alternateOn: alternateOn === "1",
  };
}

async function applySessionClientOptions(session) {
  const target = String(session || "").trim();
  if (!target) return;
  await runTmux(["set-option", "-t", target, "window-size", "smallest"], { allowError: true });
}

async function inspectWorkspaceCwd(cwdInput) {
  const cwd = normalizePath(cwdInput || "");
  if (!cwd) return { cwd: "", gitBranch: "", gitDirty: false, inspectedAt: Date.now(), ok: false };

  const execGit = (args) =>
    new Promise((resolve) => {
      execFile("git", ["-C", cwd, ...args], { encoding: "utf8" }, (_error, stdout) => {
        resolve((stdout || "").trim());
      });
    });

  const [branch, status] = await Promise.all([
    execGit(["branch", "--show-current"]),
    execGit(["status", "--porcelain"]),
  ]);

  return {
    cwd,
    gitBranch: String(branch || ""),
    gitDirty: Boolean(String(status || "").trim()),
    inspectedAt: Date.now(),
    ok: true,
  };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: "#10151c",
    frame: false,
    titleBarStyle: "hidden",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, "index.html"));
}

function withPty(id, fn) {
  const proc = ptys.get(id);
  if (!proc) return;
  fn(proc);
}

ipcMain.handle("window:minimize", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});

ipcMain.handle("window:toggle-maximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  if (win.isMaximized()) {
    win.unmaximize();
    return false;
  }
  win.maximize();
  return true;
});

ipcMain.handle("window:close", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});

ipcMain.handle("app:settings:read", async () => readSettings());

ipcMain.handle("app:settings:write", async (_event, payload = {}) => {
  const existing = await readSettings();
  const merged = deepMerge(existing, payload || {});
  await writeSettings(merged);
  return { ok: true };
});

ipcMain.handle("app:clipboard:read", async () => {
  try {
    return { ok: true, text: clipboard.readText() || "" };
  } catch (error) {
    return { ok: false, message: String(error?.message || error || "clipboard read failed"), text: "" };
  }
});

ipcMain.handle("app:clipboard:write", async (_event, payload = {}) => {
  try {
    clipboard.writeText(String(payload.text || ""));
    return { ok: true };
  } catch (error) {
    return { ok: false, message: String(error?.message || error || "clipboard write failed") };
  }
});

ipcMain.handle("app:discover-directories", async () => {
  const roots = [path.join(os.homedir(), "Projects"), path.join(os.homedir(), "Work")];
  const found = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || String(entry.name || "").startsWith(".")) continue;
      found.push({
        name: entry.name,
        path: path.join(root, entry.name),
      });
    }
  }
  return found;
});

ipcMain.handle("app:pick-directory", async (event, payload = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender) || null;
  const defaultPath = normalizePath(payload.defaultPath || "") || undefined;
  try {
    const result = await dialog.showOpenDialog(win || undefined, {
      title: "Select Working Directory",
      properties: ["openDirectory"],
      defaultPath,
    });
    if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
      return { ok: false, canceled: true, path: "" };
    }
    const picked = normalizePath(result.filePaths[0] || "");
    if (!picked) {
      return { ok: false, canceled: false, message: "Invalid directory selected", path: "" };
    }
    return { ok: true, canceled: false, path: picked };
  } catch (error) {
    return {
      ok: false,
      canceled: false,
      message: String(error?.message || error || "directory picker failed"),
      path: "",
    };
  }
});

ipcMain.handle("notifications:list", async () => {
  const settings = await readSettings();
  return normalizeNotifications(settings.notifications);
});

ipcMain.handle("notifications:notify", async (_event, payload = {}) => {
  const sessionName = String(payload.sessionName || "").trim();
  if (!sessionName) {
    return { ok: false, message: "No session provided" };
  }

  const settings = await readSettings();
  const notification = {
    id: crypto.randomUUID(),
    sessionName,
    paneId: String(payload.paneId || "").trim(),
    title: String(payload.title || "Workspace notification").trim() || "Workspace notification",
    body: String(payload.body || "").trim(),
    source: String(payload.source || "app").trim() || "app",
    createdAt: Date.now(),
    readAt: 0,
  };
  await writeSettings({
    ...settings,
    notifications: normalizeNotifications([notification, ...(settings.notifications || [])]),
  });
  return { ok: true, notification };
});

ipcMain.handle("notifications:clear", async (_event, payload = {}) => {
  const sessionName = String(payload.sessionName || "").trim();
  const id = String(payload.id || "").trim();
  const now = Date.now();
  const settings = await readSettings();
  const notifications = normalizeNotifications(settings.notifications).map((item) => {
    if (id && item.id !== id) return item;
    if (!id && sessionName && item.sessionName !== sessionName) return item;
    if (!id && !sessionName) return item;
    return { ...item, readAt: item.readAt || now };
  });
  await writeSettings({ ...settings, notifications });
  return { ok: true, notifications };
});

ipcMain.handle("notifications:clear-all", async () => {
  const settings = await readSettings();
  const now = Date.now();
  const notifications = normalizeNotifications(settings.notifications).map((item) => ({
    ...item,
    readAt: item.readAt || now,
  }));
  await writeSettings({ ...settings, notifications });
  return { ok: true, notifications };
});

ipcMain.handle("workspace:inspect", async (_event, payload = {}) => {
  const meta = await inspectWorkspaceCwd(payload.cwd || "");
  const settings = await readSettings();
  const workspaceMetadataCache = {
    ...(settings.workspaceMetadataCache || {}),
    ...(meta.cwd ? { [meta.cwd]: meta } : {}),
  };
  await writeSettings({ ...settings, workspaceMetadataCache });
  return meta;
});

ipcMain.handle("workspace:inspect-all", async (_event, payload = {}) => {
  const cwdItems = Array.isArray(payload?.cwds) ? payload.cwds : [];
  const unique = [...new Set(cwdItems.map((item) => normalizePath(item || "")).filter(Boolean))].slice(0, 40);
  const entries = await Promise.all(unique.map((cwd) => inspectWorkspaceCwd(cwd)));
  const settings = await readSettings();
  const workspaceMetadataCache = { ...(settings.workspaceMetadataCache || {}) };
  for (const entry of entries) {
    if (entry.cwd) workspaceMetadataCache[entry.cwd] = entry;
  }
  await writeSettings({ ...settings, workspaceMetadataCache });
  return entries;
});

ipcMain.handle("ui:session-context-menu", async (event, payload = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const sessionName = String(payload.sessionName || "").trim();
  if (!win || !sessionName) {
    return { action: "none" };
  }

  const pinned = Boolean(payload.pinned);
  const quickActions = payload.quickActions && typeof payload.quickActions === "object"
    ? payload.quickActions
    : {};
  const hasStartAction = Boolean(quickActions.start);
  const hasStopAction = Boolean(quickActions.stop);
  const hasRestartAction = Boolean(quickActions.restart);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result = { action: "none" }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const menu = Menu.buildFromTemplate([
      {
        label: "Start",
        enabled: hasStartAction,
        click: () => finish({ action: "quick-start" }),
      },
      {
        label: "Restart",
        enabled: hasRestartAction,
        click: () => finish({ action: "quick-restart" }),
      },
      {
        label: "Stop",
        enabled: hasStopAction,
        click: () => finish({ action: "quick-stop" }),
      },
      {
        label: "Edit Quick Actions",
        click: () => finish({ action: "quick-edit" }),
      },
      { type: "separator" },
      {
        label: "Rename Session",
        click: () => finish({ action: "rename" }),
      },
      {
        label: pinned ? "Unpin Session" : "Pin Session",
        click: () => finish({ action: "toggle-pin" }),
      },
      { type: "separator" },
      {
        label: "Close Session",
        click: () => finish({ action: "close" }),
      },
    ]);

    const x = Number(payload.x);
    const y = Number(payload.y);
    menu.popup({
      window: win,
      x: Number.isFinite(x) ? Math.max(0, Math.floor(x)) : undefined,
      y: Number.isFinite(y) ? Math.max(0, Math.floor(y)) : undefined,
      callback: () => finish({ action: "none" }),
    });
  });
});

ipcMain.handle("tmux:sessions", async () => listSessions());

ipcMain.handle("tmux:create-session", async (_event, payload = {}) => {
  let cwd = payload.cwd || "";
  if (!cwd && payload.sourceSession) {
    cwd = await paneCwdForSession(payload.sourceSession);
  }
  const result = await ensureSession(payload.name || "", cwd);
  return { session: result.session, cwd, created: result.created };
});

ipcMain.handle("tmux:active-pane-info", async (_event, payload = {}) => {
  const info = await activePaneInfoForSession(String(payload.session || ""));
  return info || {};
});

ipcMain.handle("tmux:rename-session", async (_event, payload = {}) => {
  const from = String(payload.from || "");
  const to = slugify(payload.to || "");
  if (!from || !to || !isValidSessionName(to)) {
    return { ok: false, reason: "invalid_name", message: "Invalid session name", to };
  }

  try {
    await runTmux(["rename-session", "-t", from, to]);
    return { ok: true, to };
  } catch (error) {
    const message = String(error?.message || error || "");
    if (message.toLowerCase().includes("duplicate")) {
      return { ok: false, reason: "duplicate", message: "Session already exists", to };
    }
    return { ok: false, reason: "unknown", message: message || "Rename failed", to };
  }
});

ipcMain.handle("tmux:kill-session", async (_event, payload = {}) => {
  const name = String(payload.name || "");
  await runTmux(["kill-session", "-t", name], { allowError: true });
  if (name && !name.startsWith("tmxview-")) {
    await runTmux(["kill-session", "-t", `tmxview-${name}`], { allowError: true });
  }
  const remaining = await listSessions();
  return { ok: true, removed: name, remainingCount: remaining.length };
});

ipcMain.handle("tmux:ensure-view-session", async (_event, payload = {}) => {
  const source = String(payload.session || "").trim();
  if (!source) return { ok: false, message: "No session" };
  const view = `tmxview-${source}`;
  if (await sessionExists(view)) {
    await applySessionClientOptions(source);
    await applySessionClientOptions(view);
    return { ok: true, session: view };
  }
  await runTmux(["new-session", "-d", "-t", source, "-s", view]);
  await applySessionClientOptions(source);
  await applySessionClientOptions(view);
  return { ok: true, session: view };
});

ipcMain.handle("tmux:reset-window", async (_event, payload = {}) => {
  const session = payload.session;
  if (!session) return { ok: false };

  const windowId = await runTmux(
    ["display-message", "-p", "-t", session, "#{window_id}"],
    { allowError: true },
  );

  const paneLines = await runTmux(
    ["list-panes", "-t", windowId || session, "-F", "#{?pane_active,1,0}\t#{pane_id}"],
    { allowError: true },
  );

  for (const line of paneLines.split("\n")) {
    if (!line.trim()) continue;
    const [active, paneId] = line.split("\t");
    if (active === "0" && paneId) {
      await runTmux(["kill-pane", "-t", paneId], { allowError: true });
    }
  }
  return { ok: true };
});

ipcMain.handle("tmux:list-windows", async (_event, payload = {}) => {
  const out = await runTmux(
    [
      "list-windows",
      "-t",
      payload.session,
      "-F",
      "#{window_index}\t#{window_name}\t#{?window_active,1,0}\t#{window_panes}",
    ],
    { allowError: true },
  );
  return parseWindows(out);
});

ipcMain.handle("tmux:list-all-windows", async () => {
  const out = await runTmux(
    [
      "list-windows",
      "-a",
      "-F",
      "#{session_name}\t#{window_index}\t#{window_name}\t#{?window_active,1,0}\t#{window_panes}\t#{?window_activity_flag,1,0}",
    ],
    { allowError: true },
  );
  return parseAllWindows(out);
});

ipcMain.handle("tmux:select-window", async (_event, payload = {}) => {
  await runTmux(["select-window", "-t", `${payload.session}:${payload.index}`], {
    allowError: true,
  });
  return { ok: true };
});

ipcMain.handle("tmux:new-window", async (_event, payload = {}) => {
  const session = String(payload.session || "").trim();
  const cwd = normalizePath(payload.cwd || "");
  const name = String(payload.name || "").trim();
  if (!session) {
    return { ok: false, message: "No active session" };
  }
  const args = ["new-window", "-a", "-t", `${session}:`, "-P", "-F", "#{window_index}\t#{window_name}"];
  if (name) args.push("-n", name);
  if (cwd) args.push("-c", cwd);
  const created = await runTmux(args);
  const [index, windowName] = String(created || "").split("\t");
  return { ok: true, index: Number(index || 0), name: windowName || name };
});

ipcMain.handle("tmux:kill-window", async (_event, payload = {}) => {
  const session = String(payload.session || "").trim();
  const index = Number(payload.index);
  if (!session || !Number.isFinite(index)) {
    return { ok: false, message: "No window selected" };
  }
  await runTmux(["kill-window", "-t", `${session}:${index}`]);
  return { ok: true };
});

ipcMain.handle("tmux:list-panes", async (_event, payload = {}) => {
  const targetSession = String(payload.session || "");
  const args = [
    "list-panes",
    ...(targetSession ? ["-t", targetSession] : ["-a"]),
    "-F",
      "#{session_name}\t#{window_index}\t#{window_name}\t#{pane_index}\t#{pane_id}\t#{?pane_active,1,0}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_start_command}\t#{alternate_on}",
  ];
  const out = await runTmux(args, { allowError: true });
  return parsePanes(out);
});

ipcMain.handle("tmux:select-pane", async (_event, payload = {}) => {
  const paneId = String(payload.paneId || "");
  const session = String(payload.session || "");
  const windowIndex = payload.windowIndex;

  if (session) {
    await runTmux(["switch-client", "-t", session], { allowError: true });
  }

  if (session && windowIndex !== undefined && windowIndex !== null) {
    await runTmux(["select-window", "-t", `${session}:${windowIndex}`], { allowError: true });
  }

  if (paneId) {
    await runTmux(["select-pane", "-t", paneId], { allowError: true });
  }

  return { ok: true };
});

ipcMain.handle("tmux:set-session-mouse", async (_event, payload = {}) => {
  const session = String(payload.session || "");
  if (!session) {
    return { ok: false, message: "No session provided" };
  }

  const value = payload.enabled ? "on" : "off";
  try {
    await applySessionClientOptions(session);
    await runTmux(["set-option", "-t", session, "mouse", value], { allowError: true });
    return { ok: true, value };
  } catch (error) {
    return { ok: false, message: String(error?.message || error || "Failed to set mouse option") };
  }
});

ipcMain.handle("tmux:send-keys", async (_event, payload = {}) => {
  const session = String(payload.session || "");
  const paneIdHint = String(payload.paneId || "");
  const enter = payload.enter !== false;

  const commands = Array.isArray(payload.commands)
    ? payload.commands.map((line) => String(line || "").trim()).filter(Boolean)
    : [String(payload.command || "").trim()].filter(Boolean);

  if (commands.length === 0) {
    return { ok: false, message: "No commands provided" };
  }

  let paneId = paneIdHint;
  if (!paneId && session) {
    paneId = await activePaneForSession(session);
  }

  if (!paneId) {
    return { ok: false, message: "No pane target available" };
  }

  for (const command of commands) {
    await runTmux(["send-keys", "-t", paneId, command], { allowError: true });
    if (enter) {
      await runTmux(["send-keys", "-t", paneId, "C-m"], { allowError: true });
    }
  }

  return { ok: true, paneId, sent: commands.length };
});

ipcMain.handle("tmux:copy-mode-command", async (_event, payload = {}) => {
  const session = String(payload.session || "");
  const command = String(payload.command || "");
  if (!session) {
    return { ok: false, message: "No active session" };
  }

  const pane = await activePaneForSession(session);
  if (!pane) {
    return { ok: false, message: "No active pane for session" };
  }

  try {
    if (command === "enter") {
      await runTmux(["copy-mode", "-t", pane], { allowError: true });
      return { ok: true };
    }

    if (command === "copy-line") {
      await runTmux(["copy-mode", "-t", pane], { allowError: true });
      await runTmux(["send-keys", "-t", pane, "-X", "copy-line"], { allowError: true });
      const text = await runTmux(["save-buffer", "-"], { allowError: true });
      return { ok: true, text };
    }

    if (command === "copy-selection") {
      await runTmux(["send-keys", "-t", pane, "-X", "copy-selection-and-cancel"], {
        allowError: true,
      });
      const text = await runTmux(["save-buffer", "-"], { allowError: true });
      return { ok: true, text };
    }

    if (command === "cancel") {
      await runTmux(["send-keys", "-t", pane, "-X", "cancel"], { allowError: true });
      return { ok: true };
    }

    return { ok: false, message: `Unknown copy mode command: ${command}` };
  } catch (error) {
    return { ok: false, message: String(error?.message || error || "copy mode failed") };
  }
});

ipcMain.handle("tmux:scroll-history", async (_event, payload = {}) => {
  const session = String(payload.session || "");
  const rawLines = Number(payload.lines || 0);
  const lines = Number.isFinite(rawLines) ? Math.trunc(rawLines) : 0;
  if (!session) {
    return { ok: false, message: "No active session" };
  }
  if (lines === 0) {
    return { ok: true, lines: 0 };
  }

  const paneInfo = await activePaneInfoForSession(session, payload.windowIndex);
  const pane = String(paneInfo?.paneId || "");
  if (!pane) {
    return { ok: false, message: "No active pane for session" };
  }
  if (paneInfo?.alternateOn) {
    return { ok: true, lines: 0, skipped: true, alternateOn: true };
  }

  const scrollCommand = lines < 0 ? "scroll-up" : "scroll-down";
  const repeatCount = String(Math.max(1, Math.min(20, Math.abs(lines))));

  try {
    if (!paneInfo?.inMode) {
      await runTmux(["copy-mode", "-e", "-t", pane], { allowError: true });
    }
    await runTmux(["send-keys", "-N", repeatCount, "-t", pane, "-X", scrollCommand], {
      allowError: true,
    });
    return { ok: true, paneId: pane, lines };
  } catch (error) {
    return { ok: false, message: String(error?.message || error || "scroll failed") };
  }
});

ipcMain.handle("pty:create", (event, payload = {}) => {
  const id = crypto.randomUUID();
  const session = payload.session;
  const cols = Number(payload.cols || 140);
  const rows = Number(payload.rows || 40);
  const sender = event.sender;

  function sendIfAlive(channel, payloadData) {
    if (!sender || sender.isDestroyed()) return;
    try {
      sender.send(channel, payloadData);
    } catch {
      // Ignore emits during app/window teardown.
    }
  }

  const proc = pty.spawn(
    "tmux",
    ["attach-session", "-t", session],
    {
      name: "xterm-256color",
      cols,
      rows,
      cwd: os.homedir(),
      env: process.env,
    },
  );

  proc.onData((data) => {
    sendIfAlive("pty:data", { id, data });
  });

  proc.onExit((exit) => {
    ptys.delete(id);
    sendIfAlive("pty:exit", { id, exitCode: exit.exitCode || 0 });
  });

  ptys.set(id, proc);
  void applySessionClientOptions(session).catch(() => {});
  return { id };
});

ipcMain.handle("pty:write", (_event, payload = {}) => {
  withPty(payload.id, (proc) => proc.write(payload.data || ""));
  return { ok: true };
});

ipcMain.handle("pty:resize", (_event, payload = {}) => {
  withPty(payload.id, (proc) => {
    const cols = Math.max(20, Number(payload.cols || 80));
    const rows = Math.max(8, Number(payload.rows || 24));
    proc.resize(cols, rows);
  });
  return { ok: true };
});

ipcMain.handle("pty:kill", (_event, payload = {}) => {
  withPty(payload.id, (proc) => proc.kill());
  ptys.delete(payload.id);
  return { ok: true };
});

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  for (const proc of ptys.values()) {
    proc.kill();
  }
  ptys.clear();
});
