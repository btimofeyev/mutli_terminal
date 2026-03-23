import { Terminal } from "./node_modules/@xterm/xterm/lib/xterm.mjs";
import { FitAddon } from "./node_modules/@xterm/addon-fit/lib/addon-fit.mjs";
import {
  paletteState,
  sheetState,
  primaryModifierLabel,
  initPalette,
  closePalette,
  openPalette,
  showSheet,
  closeSheet,
  showPromptSheet,
  showConfirmSheet,
  renderPaletteExternal,
  isPaletteOpen,
  getPaletteMode,
  runPaletteSelection,
  runPaletteSelectionBackground,
} from "./palette.js";
import {
  toSlug,
  basenameFromPath,
  normalizePath,
  directoryDisplayName,
  truncateMiddle,
  displaySessionName,
  relativeAge,
  parseCommandLines,
} from "./utils.js";

const api = window.tmuxChrome;

const sessionLabel = document.getElementById("sessionLabel");
const sessionCount = document.getElementById("sessionCount");
const sessionSearch = document.getElementById("sessionSearch");
const sessionList = document.getElementById("sessionList");
const windowTabs = document.getElementById("windowTabs");

const dockNewBtn = document.getElementById("dockNewBtn");
const dockCloseBtn = document.getElementById("dockCloseBtn");
const dockPaletteBtn = document.getElementById("dockPaletteBtn");

const statusLeft = document.getElementById("statusLeft");
const statusRight = document.getElementById("statusRight");

const closeBtn = document.getElementById("closeBtn");
const minimizeBtn = document.getElementById("minimizeBtn");
const maximizeBtn = document.getElementById("maximizeBtn");

// palette and sheet DOM elements are now in palette.js

const toastRoot = document.getElementById("toastRoot");

const terminalHost = document.getElementById("terminal");
const terminal = new Terminal({
  cursorBlink: true,
  cursorInactiveStyle: "bar",
  rightClickSelectsWord: true,
  fontFamily:
    "'JetBrainsMono Nerd Font', 'CaskaydiaMono Nerd Font', 'Fira Code', 'DejaVu Sans Mono', monospace",
  fontSize: 13,
  lineHeight: 1.24,
  convertEol: true,
  scrollback: 50000,
  theme: {
    background: "#09090c",
    foreground: "#e5e1d8",
    cursor: "#d5c6ae",
    selectionBackground: "#c5b28b3d",
    black: "#1c1a1b",
    red: "#cb8d95",
    green: "#90b39b",
    yellow: "#c3ab82",
    blue: "#9f9a92",
    magenta: "#b29d9a",
    cyan: "#9aaba0",
    white: "#dfd9cf",
    brightBlack: "#7c746b",
    brightRed: "#dd9ca3",
    brightGreen: "#a0c4ab",
    brightYellow: "#d2be9a",
    brightBlue: "#afa8a0",
    brightMagenta: "#c3afac",
    brightCyan: "#acc0b3",
    brightWhite: "#f0ebe0",
  },
});

const fitAddon = new FitAddon();
terminal.loadAddon(fitAddon);
terminal.open(terminalHost);
fitAddon.fit();

const defaultSettings = {
  pinnedSessions: [],
  presets: [],
  workingDirectories: [],
  directoryLastActiveSession: {},
  sessionRestoreSnapshots: [],
  sessionOrder: [],
  collapsedDirectories: [],
  lastSort: "manual",
  sessionRecency: {},
  sessionActions: {},
};

// primaryModifierLabel is now imported from palette.js

let settings = { ...defaultSettings };

let sessions = [];
let filteredSessions = [];
let activeSession = "";
let selectedDirectoryId = "";
let activePtyId = "";
let windows = [];

let uiMode = "Normal";
let busyCount = 0;
let busyLabel = "";

let settingsSaveTimer = null;
let switcherWindows = [];
let switcherPanes = [];
let switcherLoadPromise = null;
let switcherLoadedAt = 0;
let autoCopySelectionTimer = null;
let lastAutoCopiedSelection = "";
let switcherSessionMeta = new Map();
const sessionCwdByName = Object.create(null);
let unreadActivityInitialized = false;
const sessionUnreadCounts = Object.create(null);
const sessionActivityFlags = Object.create(null);
const selectedSessions = new Set();
const sessionRuntime = Object.create(null);
let selectionAnchorSession = "";
const expectedPtyExitIds = new Set();
const ptySessionById = new Map();
let healthRenderTimer = null;
let refreshInFlight = null;
let refreshQueued = false;
let startupRestoreAttempted = false;

// paletteState and sheetState are now imported from palette.js

function debounce(fn, ms = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function byName(name) {
  return sessions.find((s) => s.name === name);
}

function sessionIndex(name, arr = sessions) {
  return arr.findIndex((s) => s.name === name);
}

function getSessionUnreadCount(sessionName) {
  return Number(sessionUnreadCounts[sessionName] || 0);
}

function clearSessionUnread(sessionName) {
  if (!sessionName) return;
  delete sessionUnreadCounts[sessionName];
}

function sessionMetaForName(sessionName) {
  return switcherSessionMeta.get(sessionName) || null;
}

function sessionTooltipText(sessionName) {
  const info = sessionMetaForName(sessionName);
  if (!info) return sessionName;

  const lines = [sessionName];
  if (info.cwd) lines.push(`cwd: ${info.cwd}`);
  if (info.command) lines.push(`cmd: ${info.command}`);
  if (typeof info.windowIndex === "number") {
    lines.push(`window: ${info.windowIndex}${info.windowName ? ` (${info.windowName})` : ""}`);
  }
  return lines.join("\n");
}

function ensureSessionRuntime(name) {
  const key = String(name || "");
  if (!key) return null;
  if (!sessionRuntime[key]) {
    sessionRuntime[key] = {
      lastOutputAt: 0,
      errorReason: "",
      errorAt: 0,
    };
  }
  return sessionRuntime[key];
}

function markSessionOutput(name, options = {}) {
  const runtime = ensureSessionRuntime(name);
  if (!runtime) return;
  runtime.lastOutputAt = Date.now();
  if (options.clearError !== false) {
    runtime.errorReason = "";
    runtime.errorAt = 0;
  }
}

function markSessionError(name, reason) {
  const runtime = ensureSessionRuntime(name);
  if (!runtime) return;
  runtime.errorReason = String(reason || "session error");
  runtime.errorAt = Date.now();
}

function scheduleHealthRefresh() {
  if (healthRenderTimer) return;
  healthRenderTimer = setTimeout(() => {
    healthRenderTimer = null;
    renderSessions();
    updateStatusline();
    if (paletteState.open) renderPalette();
  }, 360);
}

function sessionHealthFor(session) {
  const name = String(session?.name || "");
  const runtime = ensureSessionRuntime(name);
  const now = Date.now();
  const lastOutputAt = Number(runtime?.lastOutputAt || 0);
  const outputAgeMs = lastOutputAt > 0 ? now - lastOutputAt : Number.POSITIVE_INFINITY;

  if (runtime?.errorReason) {
    return {
      state: "error",
      lastOutputAt,
      reason: runtime.errorReason,
    };
  }

  if (name && activeSession === name && activePtyId) {
    return {
      state: outputAgeMs < 15_000 ? "busy" : "running",
      lastOutputAt,
      reason: "",
    };
  }

  if (!session?.attached) {
    return {
      state: outputAgeMs < 20_000 ? "busy" : "detached",
      lastOutputAt,
      reason: "",
    };
  }

  if (outputAgeMs < 15_000) {
    return { state: "busy", lastOutputAt, reason: "" };
  }

  if (outputAgeMs < 300_000) {
    return { state: "running", lastOutputAt, reason: "" };
  }

  return { state: "idle", lastOutputAt, reason: "" };
}

function sessionFreshnessAge(sessionName, health) {
  const recencyTs = Number(settings.sessionRecency[sessionName] || 0);
  const outputTs = Number(health?.lastOutputAt || 0);
  const ts = Math.max(recencyTs, outputTs);
  return ts > 0 ? relativeAge(ts) : "";
}

function buildSessionRowMeta(session, health) {
  const parts = [health.state];
  if (health.reason && health.state === "error") {
    parts.push(truncateMiddle(health.reason, 22));
  }
  const age = sessionFreshnessAge(session.name, health);
  if (age) parts.push(age);
  return parts.join(" · ");
}

function buildSessionPaletteMeta(session, health, info, unread) {
  const command = String(info?.command || "").toLowerCase();
  const showCommand = command && !["bash", "zsh", "fish", "sh"].includes(command);
  const parts = [health.state];
  if (isSessionPinned(session.name)) parts.push("Pinned");
  if (unread > 0) parts.push(`${unread} new`);
  parts.push(`${session.windows} windows`);
  if (info?.cwd) parts.push(truncateMiddle(info.cwd, 30));
  if (showCommand) parts.push(info.command);
  const age = sessionFreshnessAge(session.name, health);
  if (age) parts.push(age);
  if (health.reason && health.state === "error") parts.push(truncateMiddle(health.reason, 32));
  return parts.join(" · ");
}

function orderedSelectedSessions() {
  const order = sessions.map((session) => session.name);
  return order.filter((name) => selectedSessions.has(name));
}

function isSessionSelected(name) {
  return selectedSessions.has(name);
}

function clearSessionSelection() {
  if (selectedSessions.size === 0) return;
  selectedSessions.clear();
  selectionAnchorSession = "";
  renderSessions();
  updateUiState();
  if (paletteState.open) renderPalette();
}

function setSingleSessionSelection(name) {
  selectedSessions.clear();
  if (name) selectedSessions.add(name);
  selectionAnchorSession = String(name || "");
  renderSessions();
  updateUiState();
  if (paletteState.open) renderPalette();
}

function toggleSessionSelection(name) {
  const key = String(name || "");
  if (!key) return;
  if (selectedSessions.has(key)) selectedSessions.delete(key);
  else selectedSessions.add(key);
  selectionAnchorSession = key;
  renderSessions();
  updateUiState();
  if (paletteState.open) renderPalette();
}

function selectSessionRange(name) {
  const key = String(name || "");
  if (!key) return;
  const names = sessions.map((session) => session.name);
  const end = names.indexOf(key);
  if (end < 0) return;

  let start = names.indexOf(selectionAnchorSession);
  if (start < 0) start = end;
  const [from, to] = start <= end ? [start, end] : [end, start];

  for (let idx = from; idx <= to; idx += 1) {
    selectedSessions.add(names[idx]);
  }
  selectionAnchorSession = key;
  renderSessions();
  updateUiState();
  if (paletteState.open) renderPalette();
}

function rebuildSessionMetaFromPanes(allPanes) {
  const next = new Map();
  const nextCwd = Object.create(null);
  for (const pane of Array.isArray(allPanes) ? allPanes : []) {
    const sessionName = String(pane?.session || "");
    if (!sessionName) continue;

    const current = next.get(sessionName);
    const priority = pane?.active ? 2 : 1;
    if (current && current.priority >= priority) continue;

    next.set(sessionName, {
      priority,
      cwd: String(pane?.cwd || ""),
      command: String(pane?.command || ""),
      windowName: String(pane?.windowName || ""),
      windowIndex: Number(pane?.windowIndex || 0),
      paneIndex: Number(pane?.paneIndex || 0),
    });
    if (pane?.cwd) {
      nextCwd[sessionName] = String(pane.cwd || "");
    }
  }
  switcherSessionMeta = next;
  for (const key of Object.keys(sessionCwdByName)) {
    delete sessionCwdByName[key];
  }
  Object.assign(sessionCwdByName, nextCwd);
}

function updateSessionUnreadFromWindows(allWindows) {
  const knownSessions = new Set(sessions.map((session) => session.name));
  if (knownSessions.size === 0) {
    unreadActivityInitialized = false;
    for (const key of Object.keys(sessionUnreadCounts)) delete sessionUnreadCounts[key];
    for (const key of Object.keys(sessionActivityFlags)) delete sessionActivityFlags[key];
    return false;
  }

  const activeBySession = Object.create(null);
  for (const win of Array.isArray(allWindows) ? allWindows : []) {
    const sessionName = String(win?.session || "");
    if (!sessionName || !knownSessions.has(sessionName)) continue;
    if (win?.activity) activeBySession[sessionName] = true;
  }

  for (const key of Object.keys(sessionUnreadCounts)) {
    if (!knownSessions.has(key)) delete sessionUnreadCounts[key];
  }
  for (const key of Object.keys(sessionActivityFlags)) {
    if (!knownSessions.has(key)) delete sessionActivityFlags[key];
  }

  if (!unreadActivityInitialized) {
    for (const name of knownSessions) {
      sessionActivityFlags[name] = Boolean(activeBySession[name]);
    }
    unreadActivityInitialized = true;
    return false;
  }

  let changed = false;
  for (const name of knownSessions) {
    const nextFlag = Boolean(activeBySession[name]);
    const prevFlag = Boolean(sessionActivityFlags[name]);
    sessionActivityFlags[name] = nextFlag;

    if (name === activeSession) {
      if (sessionUnreadCounts[name]) {
        delete sessionUnreadCounts[name];
        changed = true;
      }
      continue;
    }

    if (nextFlag && !prevFlag) {
      markSessionOutput(name);
      sessionUnreadCounts[name] = Math.min(99, getSessionUnreadCount(name) + 1);
      changed = true;
    }
  }

  return changed;
}

function normalizePresets(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const output = [];
  for (const preset of items) {
    const id = String(preset?.id || "").trim();
    const name = String(preset?.name || "").trim();
    const cwd = String(preset?.cwd || "").trim();
    const sessionName = String(preset?.sessionName || "").trim();
    const startupCommands = Array.isArray(preset?.startupCommands)
      ? preset.startupCommands.map((line) => String(line || "").trim()).filter(Boolean)
      : [];
    if (!id || !name || !cwd || seen.has(id)) continue;
    seen.add(id);
    output.push({ id, name, cwd, sessionName, startupCommands });
  }
  output.sort((a, b) => a.name.localeCompare(b.name));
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

function normalizeWorkingDirectories(items) {
  if (!Array.isArray(items)) return [];
  const seenIds = new Set();
  const seenPaths = new Set();
  const output = [];

  for (const entry of items) {
    const dirPath = normalizePath(entry?.path || "");
    if (!dirPath || seenPaths.has(dirPath)) continue;

    const rawName = String(entry?.name || "").trim();
    const name = rawName || directoryDisplayName(dirPath);
    const baseId = toSlug(entry?.id || name || dirPath);
    if (!baseId) continue;

    let id = baseId;
    let idx = 2;
    while (seenIds.has(id)) {
      id = `${baseId}-${idx}`;
      idx += 1;
    }

    seenIds.add(id);
    seenPaths.add(dirPath);
    output.push({ id, name, path: dirPath });
  }

  return output;
}

function directoryById(directoryId) {
  return settings.workingDirectories.find((entry) => entry.id === directoryId) || null;
}

function directoryByPath(pathValue) {
  const normalized = normalizePath(pathValue);
  if (!normalized) return null;
  return settings.workingDirectories.find((entry) => normalizePath(entry.path) === normalized) || null;
}

function setSelectedDirectory(directoryId) {
  if (!directoryId || !directoryById(directoryId)) {
    selectedDirectoryId = "";
    return;
  }
  selectedDirectoryId = directoryId;
}

function normalizedDirectoryLastActiveMap(rawMap) {
  const output = {};
  if (!rawMap || typeof rawMap !== "object") return output;
  const validPaths = new Set(
    settings.workingDirectories.map((entry) => normalizePath(entry.path)).filter(Boolean),
  );

  for (const [rawPath, rawSession] of Object.entries(rawMap)) {
    const pathKey = normalizePath(rawPath || "");
    const sessionName = String(rawSession || "").trim();
    if (!pathKey || !sessionName || !validPaths.has(pathKey)) continue;
    output[pathKey] = sessionName;
  }
  return output;
}

function setDirectoryLastActive(pathValue, sessionName) {
  const target = directoryByPath(pathValue);
  const session = String(sessionName || "").trim();
  if (!target || !session) return;
  const normalizedPath = normalizePath(target.path);
  if (!normalizedPath) return;
  if (settings.directoryLastActiveSession[normalizedPath] === session) return;
  settings.directoryLastActiveSession[normalizedPath] = session;
  scheduleSettingsWrite();
}

function clearSessionFromDirectoryLastActive(sessionName) {
  const target = String(sessionName || "");
  if (!target) return;
  let changed = false;
  for (const [pathKey, value] of Object.entries(settings.directoryLastActiveSession || {})) {
    if (value !== target) continue;
    delete settings.directoryLastActiveSession[pathKey];
    changed = true;
  }
  if (changed) scheduleSettingsWrite();
}

function isDirectoryCollapsed(directoryId) {
  return settings.collapsedDirectories.includes(directoryId);
}

function setDirectoryCollapsed(directoryId, collapsed) {
  if (!directoryId) return;
  const current = new Set(settings.collapsedDirectories);
  const hadDirectory = current.has(directoryId);
  if (collapsed) current.add(directoryId);
  else current.delete(directoryId);
  if (hadDirectory === current.has(directoryId)) return;
  settings.collapsedDirectories = [...current];
  scheduleSettingsWrite();
}

function nextWorkingDirectoryId(name) {
  const base = toSlug(name) || "directory";
  const existing = new Set(settings.workingDirectories.map((entry) => entry.id));
  if (!existing.has(base)) return base;
  let idx = 2;
  while (existing.has(`${base}-${idx}`)) idx += 1;
  return `${base}-${idx}`;
}

function pathInsideDirectory(dirPath, cwdPath) {
  if (!dirPath || !cwdPath) return false;
  if (dirPath === "/") return cwdPath.startsWith("/");
  if (cwdPath === dirPath) return true;
  return cwdPath.startsWith(`${dirPath}/`);
}

function matchedDirectoryIdForSession(sessionName) {
  const cwd = normalizePath(sessionCwdByName[sessionName] || "");
  if (!cwd) return "";
  let best = null;
  for (const entry of settings.workingDirectories) {
    const dirPath = normalizePath(entry.path);
    if (!dirPath || !pathInsideDirectory(dirPath, cwd)) continue;
    if (!best || dirPath.length > best.path.length) {
      best = { id: entry.id, path: dirPath };
    }
  }
  return best ? best.id : "";
}

function ensureSessionOrder(items) {
  const names = items.map((session) => session.name);
  const known = new Set(names);
  const ordered = settings.sessionOrder.filter((name) => known.has(name));
  for (const name of names) {
    if (!ordered.includes(name)) ordered.push(name);
  }
  const changed =
    ordered.length !== settings.sessionOrder.length ||
    ordered.some((name, idx) => settings.sessionOrder[idx] !== name);
  if (changed) {
    settings.sessionOrder = ordered;
    scheduleSettingsWrite();
  }
}

function isSessionPinned(name) {
  return settings.pinnedSessions.includes(name);
}

function toggleSessionPinned(name) {
  if (!name) return false;
  if (isSessionPinned(name)) {
    settings.pinnedSessions = settings.pinnedSessions.filter((item) => item !== name);
    scheduleSettingsWrite();
    return false;
  }
  settings.pinnedSessions = [...settings.pinnedSessions, name];
  scheduleSettingsWrite();
  return true;
}

function sessionActionConfig(name) {
  if (!name) return null;
  return normalizeSessionAction(settings.sessionActions?.[name]) || null;
}

function sessionActionCommands(name, action) {
  const config = sessionActionConfig(name);
  if (!config) return [];
  if (action === "start") return [...config.startCommands];
  if (action === "stop") return [...config.stopCommands];
  if (action === "restart") {
    if (config.restartCommands.length > 0) return [...config.restartCommands];
    if (config.stopCommands.length === 0 && config.startCommands.length === 0) return [];
    return [...config.stopCommands, ...config.startCommands];
  }
  return [];
}

function sessionQuickActionAvailability(name) {
  return {
    start: sessionActionCommands(name, "start").length > 0,
    stop: sessionActionCommands(name, "stop").length > 0,
    restart: sessionActionCommands(name, "restart").length > 0,
  };
}

function pruneSettingsToSessions(items) {
  const names = new Set(items.map((session) => session.name));
  const hasLiveSessions = names.size > 0;

  const nextPinned = hasLiveSessions
    ? settings.pinnedSessions.filter((name) => names.has(name))
    : [...settings.pinnedSessions];
  const pinChanged = nextPinned.length !== settings.pinnedSessions.length;
  settings.pinnedSessions = nextPinned;
  const directoryIds = new Set(settings.workingDirectories.map((entry) => entry.id));
  const nextCollapsed = (settings.collapsedDirectories || []).filter((directoryId) =>
    directoryIds.has(directoryId),
  );
  const collapsedChanged =
    nextCollapsed.length !== settings.collapsedDirectories.length ||
    nextCollapsed.some((directoryId, idx) => settings.collapsedDirectories[idx] !== directoryId);
  settings.collapsedDirectories = nextCollapsed;

  const nextOrder = hasLiveSessions
    ? (settings.sessionOrder || []).filter((name) => names.has(name))
    : [...(settings.sessionOrder || [])];
  if (hasLiveSessions) {
    for (const session of items) {
      if (!nextOrder.includes(session.name)) nextOrder.push(session.name);
    }
  }
  const orderChanged =
    nextOrder.length !== settings.sessionOrder.length ||
    nextOrder.some((name, idx) => settings.sessionOrder[idx] !== name);
  settings.sessionOrder = nextOrder;

  let recencyChanged = false;
  if (hasLiveSessions) {
    for (const key of Object.keys(settings.sessionRecency)) {
      if (!names.has(key)) {
        delete settings.sessionRecency[key];
        recencyChanged = true;
      }
    }
  }

  let actionsChanged = false;
  if (hasLiveSessions) {
    for (const key of Object.keys(settings.sessionActions || {})) {
      if (!names.has(key)) {
        delete settings.sessionActions[key];
        actionsChanged = true;
      }
    }
  }

  let directoryLastActiveChanged = false;
  const safeDirectoryLastActive = normalizedDirectoryLastActiveMap(settings.directoryLastActiveSession);
  if (hasLiveSessions) {
    for (const [pathKey, sessionName] of Object.entries(safeDirectoryLastActive)) {
      if (names.has(sessionName)) continue;
      delete safeDirectoryLastActive[pathKey];
      directoryLastActiveChanged = true;
    }
  }
  const previousDirectoryLastActive = settings.directoryLastActiveSession || {};
  if (!directoryLastActiveChanged) {
    const prevKeys = Object.keys(previousDirectoryLastActive);
    const nextKeys = Object.keys(safeDirectoryLastActive);
    if (prevKeys.length !== nextKeys.length) {
      directoryLastActiveChanged = true;
    } else {
      for (const key of nextKeys) {
        if (previousDirectoryLastActive[key] !== safeDirectoryLastActive[key]) {
          directoryLastActiveChanged = true;
          break;
        }
      }
    }
  }
  settings.directoryLastActiveSession = safeDirectoryLastActive;

  if (
    pinChanged ||
    recencyChanged ||
    orderChanged ||
    collapsedChanged ||
    actionsChanged ||
    directoryLastActiveChanged
  ) {
    scheduleSettingsWrite();
  }

  for (const key of Object.keys(sessionUnreadCounts)) {
    if (!names.has(key)) delete sessionUnreadCounts[key];
  }
  for (const key of Object.keys(sessionActivityFlags)) {
    if (!names.has(key)) delete sessionActivityFlags[key];
  }
  for (const key of Object.keys(sessionRuntime)) {
    if (!names.has(key)) delete sessionRuntime[key];
  }
  for (const key of [...selectedSessions]) {
    if (!names.has(key)) selectedSessions.delete(key);
  }
  if (selectionAnchorSession && !names.has(selectionAnchorSession)) {
    selectionAnchorSession = "";
  }
  for (const name of [...switcherSessionMeta.keys()]) {
    if (!names.has(name)) switcherSessionMeta.delete(name);
  }
  for (const key of Object.keys(sessionCwdByName)) {
    if (!names.has(key)) delete sessionCwdByName[key];
  }
  if (selectedDirectoryId && !directoryIds.has(selectedDirectoryId)) {
    selectedDirectoryId = "";
  }
  if (names.size === 0) {
    unreadActivityInitialized = false;
  }
}

function ensureRecencyFromSessions(items) {
  for (const s of items) {
    if (settings.sessionRecency[s.name]) continue;
    const created = Number(s.created || 0) * 1000;
    settings.sessionRecency[s.name] = created || Date.now();
  }
}

function sortSessions(items) {
  const sorted = [...items];
  const sortMode = settings.lastSort || "manual";

  if (sortMode === "manual") {
    const orderIndex = new Map();
    settings.sessionOrder.forEach((name, index) => {
      orderIndex.set(name, index);
    });
    return sorted.sort((a, b) => {
      const idxA = orderIndex.has(a.name) ? orderIndex.get(a.name) : Number.MAX_SAFE_INTEGER;
      const idxB = orderIndex.has(b.name) ? orderIndex.get(b.name) : Number.MAX_SAFE_INTEGER;
      if (idxA !== idxB) return idxA - idxB;
      return a.name.localeCompare(b.name);
    });
  }

  return sorted.sort((a, b) => {
    const pinA = isSessionPinned(a.name) ? 1 : 0;
    const pinB = isSessionPinned(b.name) ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;

    if (sortMode === "name") {
      return a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name);
  });
}

function markSessionRecent(name) {
  if (!name) return;
  settings.sessionRecency[name] = Date.now();
  scheduleSettingsWrite();
}

function sessionRestoreSnapshotsEqual(left, right) {
  if (left.length !== right.length) return false;
  for (let idx = 0; idx < left.length; idx += 1) {
    if (left[idx].name !== right[idx].name) return false;
    if (left[idx].cwd !== right[idx].cwd) return false;
  }
  return true;
}

function buildSessionRestoreSnapshots(items) {
  const output = [];
  const seen = new Set();
  for (const session of Array.isArray(items) ? items : []) {
    const name = String(session?.name || "").trim();
    if (!name || seen.has(name)) continue;
    let cwd = normalizePath(sessionCwdByName[name] || "");
    if (!cwd && settings.directoryLastActiveSession && typeof settings.directoryLastActiveSession === "object") {
      for (const [pathKey, sessionName] of Object.entries(settings.directoryLastActiveSession)) {
        if (String(sessionName || "").trim() !== name) continue;
        cwd = normalizePath(pathKey);
        if (cwd) break;
      }
    }
    seen.add(name);
    output.push({ name, cwd });
  }
  return output;
}

function syncSessionRestoreSnapshots(items) {
  if (!Array.isArray(items) || items.length === 0) return false;
  const next = normalizeSessionRestoreSnapshots(buildSessionRestoreSnapshots(items));
  const previous = normalizeSessionRestoreSnapshots(settings.sessionRestoreSnapshots);
  if (sessionRestoreSnapshotsEqual(previous, next)) return false;
  settings.sessionRestoreSnapshots = next;
  scheduleSettingsWrite();
  return true;
}

async function restoreSessionsFromSettings() {
  let snapshots = normalizeSessionRestoreSnapshots(settings.sessionRestoreSnapshots);
  if (snapshots.length === 0 && settings.directoryLastActiveSession) {
    snapshots = normalizeSessionRestoreSnapshots(
      Object.entries(settings.directoryLastActiveSession).map(([pathKey, sessionName]) => ({
        name: String(sessionName || "").trim(),
        cwd: normalizePath(pathKey || ""),
      })),
    );
  }
  if (snapshots.length === 0) return { restored: 0, failed: 0 };

  let restored = 0;
  let failed = 0;
  for (const snapshot of snapshots) {
    try {
      const created = await api.tmux.createSession({
        name: snapshot.name,
        cwd: snapshot.cwd || "",
      });
      if (created?.session) restored += 1;
      else failed += 1;
    } catch {
      failed += 1;
      if (!snapshot.cwd) continue;
      try {
        const retry = await api.tmux.createSession({
          name: snapshot.name,
        });
        if (retry?.session) {
          restored += 1;
          failed -= 1;
        }
      } catch {
        // Keep failure count from first attempt.
      }
    }
  }

  return { restored, failed };
}

function scheduleSettingsWrite() {
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => {
    api.app.writeSettings(settings).catch(() => {});
  }, 260);
}

function showToast(message, tone = "info") {
  const toast = document.createElement("div");
  toast.className = `toast ${tone}`;
  toast.textContent = message;
  toastRoot.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 2600);
}

function setMode(next) {
  uiMode = next;
  updateStatusline();
}

function updateStatusline() {
  const unreadTotal = Object.values(sessionUnreadCounts).reduce((sum, value) => sum + Number(value || 0), 0);
  const activitySuffix = unreadTotal > 0 ? ` · ${unreadTotal} new` : "";
  const summary = activeSession
    ? `${activeSession} · ${sessions.length} sessions${activitySuffix}`
    : `${sessions.length} sessions${activitySuffix}`;

  if (busyCount > 0 && busyLabel) {
    statusLeft.textContent = uiMode === "Normal" ? "" : uiMode;
    statusRight.textContent = `${busyLabel}...`;
    return;
  }

  statusLeft.textContent = uiMode === "Normal" ? "" : uiMode;
  statusRight.textContent = summary;
}

function updateUiState() {
  const disabledByBusy = busyCount > 0;
  sessionLabel.textContent = activeSession || "No Session";

  dockCloseBtn.disabled = disabledByBusy || !activeSession;
  dockNewBtn.disabled = disabledByBusy;
  dockPaletteBtn.disabled = disabledByBusy;

  updateStatusline();
}

async function runBusy(label, fn) {
  busyCount += 1;
  busyLabel = label;
  updateUiState();
  try {
    return await fn();
  } finally {
    busyCount = Math.max(0, busyCount - 1);
    if (busyCount === 0) busyLabel = "";
    updateUiState();
  }
}

function focusSearch() {
  sessionSearch.focus();
  sessionSearch.select();
}

function renderWindowTabs() {
  windowTabs.innerHTML = "";

  for (const win of windows) {
    const btn = document.createElement("button");
    btn.className = `tab ${win.active ? "active" : ""}`;
    btn.textContent = `${win.index} ${win.name || "window"} (${win.panes})`;
    btn.addEventListener("click", async () => {
      if (!activeSession) return;
      await api.tmux.selectWindow({ session: activeSession, index: win.index });
      await refreshWindows();
    });
    windowTabs.appendChild(btn);
  }
}

windowTabs.addEventListener(
  "wheel",
  (event) => {
    if (windowTabs.scrollWidth <= windowTabs.clientWidth) return;

    const dominantDelta =
      Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (dominantDelta === 0) return;

    event.preventDefault();
    windowTabs.scrollBy({ left: dominantDelta, behavior: "auto" });
  },
  { passive: false },
);

async function refreshWindows() {
  if (!activeSession) {
    windows = [];
    renderWindowTabs();
    return;
  }
  windows = await api.tmux.listWindows({ session: activeSession });
  renderWindowTabs();
}

async function loadSwitcherData(options = {}) {
  const force = Boolean(options.force);
  const stale = Date.now() - switcherLoadedAt > 1800;
  if (!force && !stale && (switcherWindows.length > 0 || switcherPanes.length > 0)) {
    return;
  }

  if (switcherLoadPromise) {
    return switcherLoadPromise;
  }

  switcherLoadPromise = (async () => {
    const [allWindows, allPanes] = await Promise.all([
      api.tmux.listAllWindows(),
      api.tmux.listPanes({}),
    ]);
    switcherWindows = Array.isArray(allWindows) ? allWindows : [];
    switcherPanes = Array.isArray(allPanes) ? allPanes : [];
    rebuildSessionMetaFromPanes(switcherPanes);
    const unreadChanged = updateSessionUnreadFromWindows(switcherWindows);
    if (unreadChanged) {
      renderSessions();
      updateStatusline();
      if (paletteState.open) renderPalette();
    }
    switcherLoadedAt = Date.now();
  })().finally(() => {
    switcherLoadPromise = null;
  });

  return switcherLoadPromise;
}

function showNoSessionTerminalState() {
  terminal.clear();
  terminal.write("\r\nNo tmux sessions yet.\r\n");
  terminal.write("Add a working directory, then create a session from its + button.\r\n\r\n");
}

async function openSessionContextMenuFlow(session, event) {
  if (!session?.name) return;
  event?.preventDefault?.();
  event?.stopPropagation?.();

  const result = await api.ui.sessionContextMenu({
    sessionName: session.name,
    pinned: isSessionPinned(session.name),
    quickActions: sessionQuickActionAvailability(session.name),
    x: event?.clientX,
    y: event?.clientY,
  });

  if (!result || result.action === "none") return;

  if (result.action === "rename") {
    await renameSessionFlow(session.name);
    return;
  }

  if (result.action === "quick-start") {
    await runSessionQuickActionFlow(session.name, "start");
    return;
  }

  if (result.action === "quick-restart") {
    await runSessionQuickActionFlow(session.name, "restart");
    return;
  }

  if (result.action === "quick-stop") {
    await runSessionQuickActionFlow(session.name, "stop");
    return;
  }

  if (result.action === "quick-edit") {
    await editSessionQuickActionsFlow(session.name);
    return;
  }

  if (result.action === "toggle-pin") {
    const nowPinned = toggleSessionPinned(session.name);
    sessions = sortSessions(sessions);
    renderSessions();
    if (paletteState.open) renderPalette();
    showToast(nowPinned ? `Pinned '${session.name}'` : `Unpinned '${session.name}'`, "success");
    return;
  }

  if (result.action === "close") {
    await closeSessionByNameFlow(session.name);
  }
}

function sessionMatchesQuery(session, queryLower) {
  if (!queryLower) return true;
  const name = String(session?.name || "").toLowerCase();
  const cwd = String(sessionCwdByName[session?.name] || "").toLowerCase();
  return name.includes(queryLower) || cwd.includes(queryLower);
}

function buildDirectoryGroups(query) {
  const queryLower = String(query || "").trim().toLowerCase();
  const groups = settings.workingDirectories.map((directory) => ({
    id: directory.id,
    name: directory.name,
    path: directory.path,
    directory,
    unassigned: false,
    sessions: [],
  }));
  const groupMap = new Map(groups.map((group) => [group.id, group]));
  const unassigned = {
    id: "",
    name: "Unassigned Sessions",
    path: "",
    directory: null,
    unassigned: true,
    sessions: [],
  };

  for (const session of sessions) {
    const directoryId = matchedDirectoryIdForSession(session.name);
    if (directoryId && groupMap.has(directoryId)) {
      groupMap.get(directoryId).sessions.push(session);
      continue;
    }
    unassigned.sessions.push(session);
  }

  if (!queryLower) {
    const output = [...groups];
    if (unassigned.sessions.length > 0) output.push(unassigned);
    return output;
  }

  const filtered = [];
  for (const group of groups) {
    const directoryMatch = `${group.name} ${group.path}`.toLowerCase().includes(queryLower);
    const matchingSessions = group.sessions.filter((session) => sessionMatchesQuery(session, queryLower));
    if (!directoryMatch && matchingSessions.length === 0) continue;
    filtered.push({
      ...group,
      sessions: directoryMatch ? group.sessions : matchingSessions,
    });
  }

  const matchingUnassigned = unassigned.sessions.filter((session) => sessionMatchesQuery(session, queryLower));
  if (matchingUnassigned.length > 0) {
    filtered.push({
      ...unassigned,
      sessions: matchingUnassigned,
    });
  }

  return filtered;
}

function directoryPrimarySession(group) {
  if (!group?.directory?.path) return "";
  const pathKey = normalizePath(group.directory.path);
  const preferred = String(settings.directoryLastActiveSession[pathKey] || "").trim();
  if (preferred && byName(preferred)) {
    return preferred;
  }
  if (Array.isArray(group.sessions) && group.sessions.length > 0) {
    return String(group.sessions[0].name || "");
  }
  return "";
}

async function activateDirectoryPrimaryFlow(group) {
  const directory = group?.directory;
  if (!directory) return;

  const targetSession = directoryPrimarySession(group);
  if (targetSession) {
    setSingleSessionSelection(targetSession);
    await openSession(targetSession);
    return;
  }

  await createSessionForDirectoryFlow(directory, { startCodex: false });
}

function renderSessionRow(session) {
  const pinned = isSessionPinned(session.name);
  const unreadCount = getSessionUnreadCount(session.name);
  const health = sessionHealthFor(session);
  const row = document.createElement("div");
  row.className = `session-row ${session.name === activeSession ? "active" : ""}`;
  row.dataset.session = session.name;

  const main = document.createElement("button");
  main.className = `session-item ${session.name === activeSession ? "active" : ""} ${pinned ? "pinned" : ""}`;
  const tooltip = [sessionTooltipText(session.name)];
  if (health.reason) tooltip.push(`error: ${health.reason}`);
  main.title = tooltip.filter(Boolean).join("\n");

  const dot = document.createElement("span");
  dot.className = `session-dot ${health.state}`;

  const name = document.createElement("span");
  name.className = "session-name";
  name.textContent = displaySessionName(session.name, 20);

  const unread = document.createElement("span");
  unread.className = "session-unread";
  if (unreadCount > 0) {
    unread.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
  } else {
    unread.hidden = true;
  }

  const meta = document.createElement("span");
  meta.className = "session-meta";
  meta.textContent = buildSessionRowMeta(session, health);

  main.appendChild(dot);
  main.appendChild(name);
  main.appendChild(unread);
  main.appendChild(meta);

  main.addEventListener("click", async () => {
    setSingleSessionSelection(session.name);
    await openSession(session.name);
  });

  main.addEventListener("dblclick", async (event) => {
    event.stopPropagation();
    try {
      await renameSessionFlow(session.name);
    } catch (error) {
      showToast(error.message || String(error), "error");
    }
  });

  row.addEventListener("contextmenu", (event) => {
    if (!isSessionSelected(session.name)) {
      setSingleSessionSelection(session.name);
    }
    openSessionContextMenuFlow(session, event).catch((error) => {
      showToast(error.message || String(error), "error");
    });
  });

  const close = document.createElement("button");
  close.className = "session-close";
  close.textContent = "×";
  close.setAttribute("aria-label", `Close ${session.name}`);
  close.addEventListener("click", async (event) => {
    event.stopPropagation();
    await closeSessionByNameFlow(session.name);
  });
  main.appendChild(close);

  row.appendChild(main);
  return row;
}

function renderSessions() {
  const query = sessionSearch.value.trim();
  filteredSessions = sessions.filter((session) => sessionMatchesQuery(session, query.toLowerCase()));
  sessionCount.textContent = String(settings.workingDirectories.length);
  sessionList.innerHTML = "";

  const groups = buildDirectoryGroups(query);

  if (groups.length === 0) {
    const empty = document.createElement("div");
    empty.className = "session-empty";
    empty.textContent = query ? "No matching directories or sessions" : "No directories yet";
    sessionList.appendChild(empty);
    return;
  }

  for (const group of groups) {
    const section = document.createElement("section");
    section.className = "folder-section";
    const collapsed = group.id ? isDirectoryCollapsed(group.id) : false;
    const selected = Boolean(group.id && group.id === selectedDirectoryId);

    const header = document.createElement("div");
    header.className =
      `folder-header${group.id ? "" : " static"}${collapsed ? " collapsed" : ""}` +
      `${selected ? " selected" : ""}`;

    const mainBtn = document.createElement("button");
    mainBtn.className = "folder-header-main";
    mainBtn.type = "button";
    mainBtn.title = group.path ? `${group.name}\n${group.path}` : group.name;

    const labelWrap = document.createElement("span");
    labelWrap.className = "folder-label";

    if (group.id) {
      const caret = document.createElement("span");
      caret.className = "folder-caret";
      caret.textContent = collapsed ? "▸" : "▾";
      labelWrap.appendChild(caret);
    }

    const label = document.createElement("span");
    label.className = "folder-name";
    label.textContent = group.name;
    labelWrap.appendChild(label);
    mainBtn.appendChild(labelWrap);

    const count = document.createElement("span");
    count.className = "folder-count";
    count.textContent = String(group.sessions.length);
    mainBtn.appendChild(count);

    mainBtn.addEventListener("click", () => {
      if (!group.id) return;
      setSelectedDirectory(group.id);
      setDirectoryCollapsed(group.id, !collapsed);
      renderSessions();
    });

    mainBtn.addEventListener("keydown", (event) => {
      if (!group.directory) return;
      if (event.key !== "Enter") return;
      event.preventDefault();
      setSelectedDirectory(group.id);
      activateDirectoryPrimaryFlow(group).catch((error) => {
        showToast(error.message || String(error), "error");
      });
    });

    mainBtn.addEventListener("dblclick", (event) => {
      if (!group.directory) return;
      event.preventDefault();
      setSelectedDirectory(group.id);
      activateDirectoryPrimaryFlow(group).catch((error) => {
        showToast(error.message || String(error), "error");
      });
    });

    header.appendChild(mainBtn);

    if (group.directory) {
      const actions = document.createElement("div");
      actions.className = "folder-row-actions";

      const addBtn = document.createElement("button");
      addBtn.className = "folder-head-btn";
      addBtn.type = "button";
      addBtn.title = `New shell session in ${group.name}`;
      addBtn.textContent = "+";
      addBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        setSelectedDirectory(group.id);
        createSessionForDirectoryFlow(group.directory, { startCodex: false }).catch((error) => {
          showToast(error.message || String(error), "error");
        });
      });
      actions.appendChild(addBtn);

      const codexBtn = document.createElement("button");
      codexBtn.className = "folder-head-btn";
      codexBtn.type = "button";
      codexBtn.title = `New codex session in ${group.name}`;
      codexBtn.textContent = "C";
      codexBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        setSelectedDirectory(group.id);
        createSessionForDirectoryFlow(group.directory, { startCodex: true }).catch((error) => {
          showToast(error.message || String(error), "error");
        });
      });
      actions.appendChild(codexBtn);

      const removeBtn = document.createElement("button");
      removeBtn.className = "folder-head-btn danger";
      removeBtn.type = "button";
      removeBtn.title = `Remove ${group.name}`;
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        removeWorkingDirectoryFlow(group.directory).catch((error) => {
          showToast(error.message || String(error), "error");
        });
      });
      actions.appendChild(removeBtn);

      header.appendChild(actions);
    }

    section.appendChild(header);

    if (collapsed) {
      sessionList.appendChild(section);
      continue;
    }

    const body = document.createElement("div");
    body.className = "folder-body";

    for (const session of group.sessions) {
      body.appendChild(renderSessionRow(session));
    }

    if (group.sessions.length === 0 && group.directory) {
      const empty = document.createElement("div");
      empty.className = "session-empty";
      empty.textContent = "No sessions in this directory yet";
      body.appendChild(empty);
    }

    section.appendChild(body);
    sessionList.appendChild(section);
  }
}

async function closeActivePty() {
  if (!activePtyId) return;
  const old = activePtyId;
  activePtyId = "";
  expectedPtyExitIds.add(old);
  updateUiState();
  await api.pty.kill({ id: old });
}

async function resizePty() {
  if (!activePtyId) return;
  fitAddon.fit();
  await api.pty.resize({ id: activePtyId, cols: terminal.cols, rows: terminal.rows });
}

async function openSession(name) {
  if (!name) return;
  if (activeSession === name && activePtyId) {
    const activeDirectoryId = matchedDirectoryIdForSession(name);
    if (activeDirectoryId) setSelectedDirectory(activeDirectoryId);
    else selectedDirectoryId = "";
    clearSessionUnread(name);
    renderSessions();
    return;
  }

  await closeActivePty();
  terminal.clear();

  activeSession = name;
  const activeDirectoryId = matchedDirectoryIdForSession(name);
  if (activeDirectoryId) {
    setSelectedDirectory(activeDirectoryId);
    const directory = directoryById(activeDirectoryId);
    if (directory?.path) {
      setDirectoryLastActive(directory.path, name);
    }
  } else {
    selectedDirectoryId = "";
  }
  clearSessionUnread(name);
  const runtime = ensureSessionRuntime(name);
  if (runtime) {
    runtime.errorReason = "";
    runtime.errorAt = 0;
  }
  updateUiState();
  renderSessions();

  fitAddon.fit();
  const created = await api.pty.create({
    session: name,
    cols: terminal.cols,
    rows: terminal.rows,
  });
  activePtyId = created.id;
  ptySessionById.set(created.id, name);

  // Keep drag-to-select behavior reliable in this app by disabling tmux mouse capture.
  await api.tmux.setSessionMouse({ session: name, enabled: false }).catch(() => {});

  await refreshWindows();
  void loadSwitcherData({ force: true }).catch(() => {});
  updateUiState();
}

async function refreshSessionsInternal() {
  const [raw, allPanes, allWindows] = await Promise.all([
    api.tmux.sessions(),
    api.tmux.listPanes({}),
    api.tmux.listAllWindows(),
  ]);
  ensureRecencyFromSessions(raw);
  ensureSessionOrder(raw);
  pruneSettingsToSessions(raw);
  sessions = sortSessions(raw);
  switcherPanes = Array.isArray(allPanes) ? allPanes : [];
  switcherWindows = Array.isArray(allWindows) ? allWindows : [];
  rebuildSessionMetaFromPanes(switcherPanes);
  syncSessionRestoreSnapshots(sessions);
  updateSessionUnreadFromWindows(switcherWindows);
  switcherLoadedAt = Date.now();

  if (sessions.length === 0) {
    switcherWindows = [];
    switcherPanes = [];
    switcherLoadedAt = 0;
    await closeActivePty();
    activeSession = "";
    windows = [];
    renderWindowTabs();
    renderSessions();
    updateUiState();
    showNoSessionTerminalState();
    scheduleSettingsWrite();
    return;
  }

  if (!activeSession || !byName(activeSession)) {
    await openSession(sessions[0].name);
    renderSessions();
    updateUiState();
    void loadSwitcherData({ force: true }).catch(() => {});
    scheduleSettingsWrite();
    return;
  }

  if (!activePtyId) {
    await openSession(activeSession);
    renderSessions();
    updateUiState();
    void loadSwitcherData({ force: true }).catch(() => {});
    scheduleSettingsWrite();
    return;
  }

  await refreshWindows();
  renderSessions();
  updateUiState();
  scheduleSettingsWrite();
}

async function refreshSessions() {
  if (refreshInFlight) {
    refreshQueued = true;
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    do {
      refreshQueued = false;
      await refreshSessionsInternal();
    } while (refreshQueued);
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

function hasDirectoryPath(pathValue, ignoreId = "") {
  const targetPath = normalizePath(pathValue);
  if (!targetPath) return false;
  return settings.workingDirectories.some(
    (entry) => entry.id !== ignoreId && normalizePath(entry.path) === targetPath,
  );
}

async function pickWorkingDirectoryPath(defaultPath = "") {
  const result = await api.app.pickDirectory({ defaultPath: normalizePath(defaultPath) || "" });
  if (!result || result.canceled) return "";
  if (!result.ok) {
    throw new Error(result.message || "Could not open directory picker");
  }
  const picked = normalizePath(result.path || "");
  if (!picked) {
    throw new Error("Invalid directory selected");
  }
  return picked;
}

async function createWorkingDirectoryFlow() {
  closePalette();

  const pathValue = await pickWorkingDirectoryPath("");
  if (!pathValue) return;
  if (hasDirectoryPath(pathValue)) {
    showToast(`Directory already added: ${pathValue}`, "error");
    return;
  }
  const name = directoryDisplayName(pathValue);

  const entry = {
    id: nextWorkingDirectoryId(name),
    name,
    path: pathValue,
  };

  settings.workingDirectories = normalizeWorkingDirectories([...settings.workingDirectories, entry]);
  settings.directoryLastActiveSession = normalizedDirectoryLastActiveMap(settings.directoryLastActiveSession);
  setSelectedDirectory(entry.id);
  scheduleSettingsWrite();
  renderSessions();
  showToast(`Added directory '${name}'`, "success");
}

async function removeWorkingDirectoryFlow(entry) {
  if (!entry?.id) return;
  const current = directoryById(entry.id);
  if (!current) return;
  closePalette();

  const ok = await showConfirmSheet(
    "Remove Working Directory",
    `Remove '${current.name}' from the sidebar? Running sessions will stay under Unassigned.`,
    "Remove",
  );
  if (!ok) return;

  settings.workingDirectories = settings.workingDirectories.filter((item) => item.id !== current.id);
  settings.collapsedDirectories = settings.collapsedDirectories.filter((id) => id !== current.id);
  const normalizedPath = normalizePath(current.path);
  if (normalizedPath) {
    delete settings.directoryLastActiveSession[normalizedPath];
  }
  if (selectedDirectoryId === current.id) {
    selectedDirectoryId = "";
  }
  scheduleSettingsWrite();
  renderSessions();
  showToast(`Removed directory '${current.name}'`, "success");
}

async function createSessionForDirectoryFlow(entry, options = {}) {
  const target = directoryById(entry?.id || "");
  if (!target) return;
  setSelectedDirectory(target.id);
  closePalette();
  const startCodex = Boolean(options.startCodex);

  let createdName = "";
  let codexFailure = "";
  await runBusy("Creating", async () => {
    const created = await api.tmux.createSession({
      cwd: target.path,
    });
    if (!created || !created.session) {
      throw new Error("Could not create session");
    }

    createdName = created.session;
    markSessionRecent(createdName);
    await refreshSessions();
    setSingleSessionSelection(createdName);
    await openSession(createdName);

    if (startCodex) {
      const codexStart = await api.tmux.sendKeys({
        session: createdName,
        command: "codex",
        enter: true,
      });
      if (!codexStart || codexStart.ok === false) {
        codexFailure = String(codexStart?.message || "command failed");
      }
    }
  });

  if (startCodex && codexFailure) {
    showToast(`Created '${createdName}', but codex failed: ${codexFailure}`, "error");
    return;
  }
  if (startCodex) {
    showToast(`Created '${createdName}' and started codex`, "success");
  } else {
    showToast(`Created '${createdName}'`, "success");
  }
}

async function broadcastToSelectedSessionsFlow() {
  const selected = orderedSelectedSessions();
  if (selected.length === 0) {
    showToast("Select sessions to broadcast", "error");
    return;
  }

  closePalette();
  const submitted = await showSheet({
    title: "Broadcast Command",
    text: `Send one command to ${selected.length} selected sessions.`,
    submitLabel: "Send",
    withInput: true,
    value: "",
    placeholder: "codex",
    validate: (raw) => (String(raw || "").trim() ? "" : "Command is required."),
  });

  if (!submitted || !submitted.ok) return;
  const command = String(submitted.value || "").trim();
  if (!command) return;

  let failures = 0;
  await runBusy("Broadcasting", async () => {
    for (const name of selected) {
      try {
        const result = await api.tmux.sendKeys({
          session: name,
          command,
          enter: true,
        });
        if (!result || result.ok === false) {
          failures += 1;
          continue;
        }
        markSessionRecent(name);
        markSessionOutput(name);
      } catch {
        failures += 1;
      }
    }
    await refreshSessions();
  });

  if (failures === 0) {
    showToast(`Broadcast sent to ${selected.length} sessions`, "success");
  } else {
    showToast(`Broadcast partial: ${selected.length - failures}/${selected.length}`, "error");
  }
}

function togglePinForSelectedSessionsFlow() {
  const selected = orderedSelectedSessions();
  if (selected.length === 0) {
    showToast("Select sessions first", "error");
    return;
  }

  const allPinned = selected.every((name) => isSessionPinned(name));
  if (allPinned) {
    settings.pinnedSessions = settings.pinnedSessions.filter((name) => !selected.includes(name));
    showToast(`Unpinned ${selected.length} sessions`, "success");
  } else {
    const next = new Set(settings.pinnedSessions);
    for (const name of selected) next.add(name);
    settings.pinnedSessions = [...next];
    showToast(`Pinned ${selected.length} sessions`, "success");
  }

  scheduleSettingsWrite();
  sessions = sortSessions(sessions);
  renderSessions();
  updateUiState();
  if (paletteState.open) renderPalette();
}

async function closeSelectedSessionsFlow() {
  const selected = orderedSelectedSessions();
  if (selected.length === 0) {
    showToast("Select sessions first", "error");
    return;
  }

  closePalette();
  const ok = await showConfirmSheet(
    "Close Selected Sessions",
    `Close ${selected.length} sessions? This stops all processes inside them.`,
    "Close",
  );
  if (!ok) return;

  let failures = 0;
  await runBusy("Closing", async () => {
    if (activeSession && selected.includes(activeSession)) {
      await closeActivePty();
      activeSession = "";
    }

    for (const name of selected) {
      try {
        const result = await api.tmux.killSession({ name });
        if (result && result.ok === false) {
          failures += 1;
          continue;
        }
        dropSessionLocalState(name);
      } catch {
        failures += 1;
      }
    }

    scheduleSettingsWrite();
    await refreshSessions();
  });

  if (failures === 0) {
    showToast(`Closed ${selected.length} sessions`, "success");
  } else {
    showToast(`Closed ${selected.length - failures}/${selected.length}`, "error");
  }
}

function quickActionLabel(action) {
  if (action === "start") return "Start";
  if (action === "restart") return "Restart";
  if (action === "stop") return "Stop";
  return "Run";
}

async function runSessionQuickActionFlow(sessionName, action) {
  const target = String(sessionName || "");
  if (!target) return false;

  const commands = sessionActionCommands(target, action);
  if (commands.length === 0) {
    showToast(`No ${quickActionLabel(action).toLowerCase()} action set for '${target}'`, "error");
    return false;
  }

  const actionLabel = quickActionLabel(action);
  await runBusy(actionLabel, async () => {
    const result = await api.tmux.sendKeys({
      session: target,
      commands,
      enter: true,
    });
    if (!result || result.ok === false) {
      throw new Error(result?.message || `${actionLabel} failed`);
    }
    markSessionRecent(target);
    markSessionOutput(target);
    scheduleHealthRefresh();
    renderSessions();
    if (paletteState.open) renderPalette();
  }).catch((error) => {
    markSessionError(target, error.message || String(error));
    scheduleHealthRefresh();
    throw error;
  });

  showToast(`${actionLabel} sent to '${target}'`, "success");
  return true;
}

async function editSessionQuickActionsFlow(sessionName = activeSession) {
  const target = String(sessionName || "");
  if (!target) {
    showToast("No active session", "error");
    return;
  }

  closePalette();
  const existing = sessionActionConfig(target) || {
    startCommands: [],
    stopCommands: [],
    restartCommands: [],
  };

  const startInput = await showSheet({
    title: `Quick Actions · ${target}`,
    text: "Start command(s). Use ';' to run multiple commands (optional).",
    submitLabel: "Next",
    withInput: true,
    value: existing.startCommands.join("; "),
    placeholder: "npm run dev",
    validate: () => "",
  });
  if (!startInput || !startInput.ok) return;

  const stopInput = await showSheet({
    title: `Quick Actions · ${target}`,
    text: "Stop command(s). Use ';' to run multiple commands (optional).",
    submitLabel: "Next",
    withInput: true,
    value: existing.stopCommands.join("; "),
    placeholder: "pkill -f vite",
    validate: () => "",
  });
  if (!stopInput || !stopInput.ok) return;

  const restartInput = await showSheet({
    title: `Quick Actions · ${target}`,
    text: "Restart command(s). Use ';' to run multiple commands (blank = stop then start).",
    submitLabel: "Save",
    withInput: true,
    value: existing.restartCommands.join("; "),
    placeholder: "npm run dev -- --force",
    validate: () => "",
  });
  if (!restartInput || !restartInput.ok) return;

  const normalized = normalizeSessionAction({
    startCommands: parseCommandLines(startInput.value),
    stopCommands: parseCommandLines(stopInput.value),
    restartCommands: parseCommandLines(restartInput.value),
  });

  if (!normalized) {
    delete settings.sessionActions[target];
    scheduleSettingsWrite();
    if (paletteState.open) renderPalette();
    showToast(`Cleared quick actions for '${target}'`, "success");
    return;
  }

  settings.sessionActions[target] = normalized;
  scheduleSettingsWrite();
  if (paletteState.open) renderPalette();
  showToast(`Saved quick actions for '${target}'`, "success");
}

function makePresetId() {
  return `preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function createPresetFromActiveFlow() {
  if (!activeSession) return;
  closePalette();

  const info = await api.tmux.activePaneInfo({ session: activeSession });
  const cwd = String(info?.cwd || "");
  if (!cwd) {
    showToast("Could not read current folder from tmux pane", "error");
    return;
  }

  const defaultName = basenameFromPath(cwd) || activeSession;
  const defaultSessionName = toSlug(defaultName) || activeSession;

  const named = await showSheet({
    title: "Save Workspace Preset",
    text: "Preset name",
    submitLabel: "Next",
    withInput: true,
    value: defaultName,
    placeholder: "project-name",
    validate: (raw) => (String(raw || "").trim() ? "" : "Preset name is required."),
  });
  if (!named || !named.ok) return;

  const startup = await showSheet({
    title: "Optional Startup Command",
    text: "Runs once when this preset creates a new session (leave blank to skip).",
    submitLabel: "Save Preset",
    withInput: true,
    value: "",
    placeholder: "npm run dev",
    validate: () => "",
  });
  if (!startup || !startup.ok) return;

  const name = String(named.value || "").trim();
  const startupCommand = String(startup.value || "").trim();
  const existing = settings.presets.find((preset) => preset.name.toLowerCase() === name.toLowerCase());

  if (existing) {
    const overwrite = await showConfirmSheet(
      "Preset Exists",
      `Replace existing preset '${existing.name}'?`,
      "Replace",
    );
    if (!overwrite) return;
  }

  const nextPreset = {
    id: existing?.id || makePresetId(),
    name,
    cwd,
    sessionName: defaultSessionName,
    startupCommands: startupCommand ? [startupCommand] : [],
  };

  settings.presets = normalizePresets([
    ...settings.presets.filter((preset) => preset.id !== nextPreset.id),
    nextPreset,
  ]);
  scheduleSettingsWrite();
  if (paletteState.open) renderPalette();
  showToast(`Saved preset '${name}'`, "success");
}

async function launchPresetFlow(preset) {
  if (!preset) return;
  closePalette();

  await runBusy("Launching", async () => {
    const suggestedName = toSlug(preset.sessionName || basenameFromPath(preset.cwd) || preset.name);
    const created = await api.tmux.createSession({
      name: suggestedName,
      cwd: preset.cwd,
    });

    if (!created || !created.session) {
      throw new Error("Could not start preset session");
    }

    markSessionRecent(created.session);
    await refreshSessions();
    setSingleSessionSelection(created.session);
    await openSession(created.session);

    if (created.created && Array.isArray(preset.startupCommands) && preset.startupCommands.length > 0) {
      const sent = await api.tmux.sendKeys({
        session: created.session,
        commands: preset.startupCommands,
        enter: true,
      });
      if (!sent || sent.ok === false) {
        throw new Error(sent?.message || "Failed to run startup command");
      }
    }
  });

  showToast(`Opened preset '${preset.name}'`, "success");
}

async function deletePresetFlow(preset) {
  if (!preset) return;
  closePalette();
  const ok = await showConfirmSheet(
    "Delete Preset",
    `Delete preset '${preset.name}'?`,
    "Delete",
  );
  if (!ok) return;

  settings.presets = settings.presets.filter((item) => item.id !== preset.id);
  scheduleSettingsWrite();
  if (paletteState.open) renderPalette();
  showToast(`Deleted preset '${preset.name}'`, "success");
}

async function switchToWindowFlow(win) {
  if (!win?.session) return;
  await openSession(win.session);
  await api.tmux.selectWindow({ session: win.session, index: win.index });
  markSessionRecent(win.session);
  await refreshWindows();
}

async function switchToPaneFlow(pane) {
  if (!pane?.session) return;
  await openSession(pane.session);
  await api.tmux.selectPane({
    session: pane.session,
    windowIndex: pane.windowIndex,
    paneId: pane.paneId,
  });
  markSessionRecent(pane.session);
  await refreshWindows();
}

async function createSessionFlow(options = {}) {
  closePalette();

  let nameHint = "";
  if (options.custom) {
    const submitted = await showSheet({
      title: "New Session",
      text: "Enter a session name. Leave blank to use directory name.",
      submitLabel: "Create",
      withInput: true,
      value: "",
      placeholder: "session-name",
      validate: (raw) => {
        if (!raw.trim()) return "";
        return toSlug(raw) ? "" : "Name must include letters or numbers.";
      },
    });

    if (!submitted || !submitted.ok) return;
    nameHint = toSlug(submitted.value || "");
  }

  await runBusy("Creating", async () => {
    const created = await api.tmux.createSession({
      name: nameHint,
      sourceSession: activeSession || "",
    });

    if (!created || !created.session) {
      throw new Error("Could not create session");
    }

    markSessionRecent(created.session);
    await refreshSessions();
    setSingleSessionSelection(created.session);
    await openSession(created.session);
    showToast(`Created '${created.session}'`, "success");
  });
}

function dropSessionLocalState(target) {
  if (!target) return;
  delete settings.sessionRecency[target];
  delete settings.sessionActions[target];
  settings.sessionRestoreSnapshots = normalizeSessionRestoreSnapshots(
    (settings.sessionRestoreSnapshots || []).filter(
      (entry) => String(entry?.name || "").trim() !== target,
    ),
  );
  clearSessionFromDirectoryLastActive(target);
  settings.pinnedSessions = settings.pinnedSessions.filter((name) => name !== target);
  settings.sessionOrder = settings.sessionOrder.filter((name) => name !== target);
  delete sessionUnreadCounts[target];
  delete sessionActivityFlags[target];
  delete sessionRuntime[target];
  delete sessionCwdByName[target];
  switcherSessionMeta.delete(target);
  selectedSessions.delete(target);
  if (selectionAnchorSession === target) selectionAnchorSession = "";
}

async function renameActiveSessionFlow() {
  if (!activeSession) return;
  await renameSessionFlow(activeSession);
}

function applySessionRenameInSettings(previous, next) {
  let settingsChanged = false;

  if (settings.pinnedSessions.includes(previous)) {
    settings.pinnedSessions = settings.pinnedSessions.map((name) => (name === previous ? next : name));
    settingsChanged = true;
  }

  const renamedPresets = settings.presets.map((preset) =>
    preset.sessionName === previous ? { ...preset, sessionName: next } : preset,
  );
  if (renamedPresets.some((preset, index) => preset.sessionName !== settings.presets[index].sessionName)) {
    settings.presets = normalizePresets(renamedPresets);
    settingsChanged = true;
  }

  if (settings.sessionRecency[previous]) {
    settings.sessionRecency[next] = settings.sessionRecency[previous];
    delete settings.sessionRecency[previous];
    settingsChanged = true;
  }

  if (settings.sessionActions[previous]) {
    settings.sessionActions[next] = settings.sessionActions[previous];
    delete settings.sessionActions[previous];
    settingsChanged = true;
  }

  if (settings.sessionOrder.includes(previous)) {
    settings.sessionOrder = settings.sessionOrder.map((name) => (name === previous ? next : name));
    settingsChanged = true;
  }

  const renamedRestoreSnapshots = normalizeSessionRestoreSnapshots(
    (settings.sessionRestoreSnapshots || []).map((entry) => {
      const sessionName = String(entry?.name || "").trim();
      if (sessionName !== previous) return entry;
      return { ...entry, name: next };
    }),
  );
  if (
    !sessionRestoreSnapshotsEqual(
      normalizeSessionRestoreSnapshots(settings.sessionRestoreSnapshots || []),
      renamedRestoreSnapshots,
    )
  ) {
    settings.sessionRestoreSnapshots = renamedRestoreSnapshots;
    settingsChanged = true;
  }

  for (const [pathKey, sessionName] of Object.entries(settings.directoryLastActiveSession || {})) {
    if (sessionName !== previous) continue;
    settings.directoryLastActiveSession[pathKey] = next;
    settingsChanged = true;
  }

  if (settingsChanged) {
    scheduleSettingsWrite();
  }

  if (sessionUnreadCounts[previous]) {
    sessionUnreadCounts[next] = sessionUnreadCounts[previous];
    delete sessionUnreadCounts[previous];
  }
  if (Object.prototype.hasOwnProperty.call(sessionActivityFlags, previous)) {
    sessionActivityFlags[next] = sessionActivityFlags[previous];
    delete sessionActivityFlags[previous];
  }
  if (Object.prototype.hasOwnProperty.call(sessionRuntime, previous)) {
    sessionRuntime[next] = sessionRuntime[previous];
    delete sessionRuntime[previous];
  }
  if (switcherSessionMeta.has(previous)) {
    switcherSessionMeta.set(next, switcherSessionMeta.get(previous));
    switcherSessionMeta.delete(previous);
  }
  if (sessionCwdByName[previous]) {
    sessionCwdByName[next] = sessionCwdByName[previous];
    delete sessionCwdByName[previous];
  }
  if (selectedSessions.has(previous)) {
    selectedSessions.delete(previous);
    selectedSessions.add(next);
  }
  if (selectionAnchorSession === previous) {
    selectionAnchorSession = next;
  }
}

async function renameSessionFlow(targetSession) {
  const from = String(targetSession || "");
  if (!from) return;
  closePalette();

  const submitted = await showPromptSheet(
    "Rename Session",
    "Use lowercase letters, numbers, and dashes.",
    from,
    "session-name",
  );

  if (!submitted || !submitted.ok) return;

  const clean = toSlug(submitted.value || "");
  if (!clean || clean === from) return;

  await runBusy("Renaming", async () => {
    const result = await api.tmux.renameSession({ from, to: clean });
    if (!result || result.ok === false) {
      if (result?.reason === "duplicate") {
        throw new Error(`Session '${clean}' already exists`);
      }
      if (result?.reason === "invalid_name") {
        throw new Error("Invalid session name");
      }
      throw new Error(result?.message || "Rename failed");
    }

    const renamed = result.to || clean;
    const wasActive = activeSession === from;
    if (wasActive) {
      activeSession = renamed;
    }

    applySessionRenameInSettings(from, renamed);

    await refreshSessions();
    if (wasActive) {
      await openSession(renamed);
    }

    showToast(`Renamed '${from}' to '${renamed}'`, "success");
  });
}

async function closeSessionByNameFlow(targetSession) {
  const target = String(targetSession || "");
  if (!target) return;

  closePalette();
  const ok = await showConfirmSheet(
    "Close Session",
    `Close session '${target}'? This will stop all processes inside it.`,
    "Close",
  );
  if (!ok) return;

  await runBusy("Closing", async () => {
    if (activeSession === target) {
      await closeActivePty();
      activeSession = "";
    }

    const result = await api.tmux.killSession({ name: target });
    if (result && result.ok === false) {
      throw new Error(result.message || "Failed to close session");
    }

    dropSessionLocalState(target);
    scheduleSettingsWrite();

    await refreshSessions();
  });

  showToast(`Closed '${target}'`, "success");
}

async function closeActiveSessionFlow() {
  if (!activeSession) return;
  await closeSessionByNameFlow(activeSession);
}

async function resetActiveWindowLayout() {
  if (!activeSession) return;
  closePalette();

  await runBusy("Resetting", async () => {
    await api.tmux.resetWindow({ session: activeSession });
    await refreshWindows();
  });

  showToast("Window layout reset", "success");
}

async function writeClipboardText(text) {
  const value = String(text || "");
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {}

  try {
    const fallback = await api.app.writeClipboard({ text: value });
    return Boolean(fallback?.ok);
  } catch {
    return false;
  }
}

async function readClipboardText() {
  try {
    return await navigator.clipboard.readText();
  } catch {}

  try {
    const fallback = await api.app.readClipboard();
    if (fallback?.ok) return String(fallback.text || "");
  } catch {}

  return "";
}

async function copySelectionFlow() {
  const text = terminal.getSelection() || "";
  if (!text) {
    showToast("Nothing selected", "error");
    return;
  }

  try {
    const ok = await writeClipboardText(text);
    if (!ok) throw new Error("Clipboard unavailable");
    lastAutoCopiedSelection = text;
    showToast("Copied selection", "success");
  } catch (error) {
    showToast(`Copy failed: ${error.message || error}`, "error");
  }
}

function autoCopySelectionToClipboard() {
  clearTimeout(autoCopySelectionTimer);
  autoCopySelectionTimer = setTimeout(async () => {
    const text = terminal.getSelection() || "";
    if (!text || text === lastAutoCopiedSelection) return;
    try {
      const ok = await writeClipboardText(text);
      if (ok) {
        lastAutoCopiedSelection = text;
      }
    } catch {
      // Clipboard may be temporarily unavailable; keep interaction uninterrupted.
    }
  }, 85);
}

async function pasteFlow() {
  if (!activePtyId) return;
  try {
    const text = await readClipboardText();
    if (!text) return;
    await api.pty.write({ id: activePtyId, data: text });
    showToast("Pasted", "success");
  } catch (error) {
    showToast(`Paste failed: ${error.message || error}`, "error");
  }
}

async function tmuxCopyModeFlow(command) {
  if (!activeSession) return;

  await runBusy("Copy Mode", async () => {
    const result = await api.tmux.copyModeCommand({ session: activeSession, command });
    if (!result || result.ok === false) {
      throw new Error(result?.message || "tmux copy command failed");
    }

    if (result.text) {
      const ok = await writeClipboardText(result.text);
      if (!ok) {
        throw new Error("Clipboard unavailable");
      }
      lastAutoCopiedSelection = result.text;
      showToast("Copied to clipboard", "success");
      return;
    }

    showToast(`tmux ${command} complete`, "success");
  });
}

function cycleSession(direction) {
  if (sessions.length === 0) return;
  const ordered = settings.sessionOrder
    .map((name) => byName(name))
    .filter(Boolean);
  for (const session of sessions) {
    if (!ordered.some((item) => item.name === session.name)) {
      ordered.push(session);
    }
  }
  if (ordered.length === 0) return;
  const idx = ordered.findIndex((session) => session.name === activeSession);
  if (idx < 0) return;
  const next = (idx + direction + ordered.length) % ordered.length;
  const target = ordered[next];
  if (target) {
    openSession(target.name).catch(() => {});
  }
}

terminal.onData((data) => {
  if (!activePtyId) return;
  api.pty.write({ id: activePtyId, data });
});

terminal.onSelectionChange(() => {
  autoCopySelectionToClipboard();
});

terminalHost.addEventListener("mouseup", () => {
  autoCopySelectionToClipboard();
});

function wheelDeltaToLineCount(event) {
  const deltaY = Number(event.deltaY || 0);
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return 0;
  }

  const unit = event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? Math.max(terminal.rows, 1) : 40;
  const scaled = Math.abs(deltaY) / unit;
  return Math.max(1, Math.min(20, Math.round(scaled) || 1)) * Math.sign(deltaY);
}

function shouldInterceptTerminalWheel(event) {
  if (!activeSession) return false;
  if (event.ctrlKey || event.metaKey) return false;

  const lines = wheelDeltaToLineCount(event);
  if (lines === 0) return false;

  event.preventDefault();
  event.stopPropagation();
  api.tmux.scrollHistory({ session: activeSession, lines }).catch(() => {});
  return true;
}

terminalHost.addEventListener(
  "wheel",
  (event) => {
    if (shouldInterceptTerminalWheel(event)) {
      event.stopImmediatePropagation();
    }
  },
  { passive: false, capture: true },
);

terminal.attachCustomWheelEventHandler((event) => {
  if (shouldInterceptTerminalWheel(event)) {
    return false;
  }
  return true;
});

terminal.attachCustomKeyEventHandler((event) => {
  if (event.type !== "keydown") return true;
  const cmdOrCtrl = event.metaKey || event.ctrlKey;
  const key = String(event.key || "").toLowerCase();

  if (cmdOrCtrl && event.shiftKey && key === "c") {
    event.preventDefault();
    copySelectionFlow().catch(() => {});
    return false;
  }

  if (cmdOrCtrl && event.shiftKey && key === "v") {
    event.preventDefault();
    pasteFlow().catch(() => {});
    return false;
  }

  return true;
});

api.pty.onData((payload) => {
  if (payload.id !== activePtyId) return;
  if (activeSession) {
    clearSessionUnread(activeSession);
    markSessionOutput(activeSession);
    scheduleHealthRefresh();
  }
  terminal.write(payload.data);
});

api.pty.onExit((payload) => {
  const ptyId = String(payload.id || "");
  const exitCode = Number(payload.exitCode || 0);
  const expected = expectedPtyExitIds.delete(ptyId);
  const ptySession = ptySessionById.get(ptyId) || "";
  if (ptyId) ptySessionById.delete(ptyId);

  if (ptyId === activePtyId) {
    activePtyId = "";
    updateUiState();
    terminal.write("\r\n[session detached]\r\n");
  }

  if (!expected && ptySession && exitCode !== 0) {
    markSessionError(ptySession, `PTY exited (${exitCode})`);
    scheduleHealthRefresh();
  }
});

sessionSearch.addEventListener("input", () => {
  renderSessions();
});

sessionSearch.addEventListener("focus", () => {
  setMode("Search");
  updateStatusline();
});

sessionSearch.addEventListener("blur", () => {
  if (!paletteState.open && !sheetState) {
    setMode("Normal");
    updateStatusline();
  }
});

paletteInput.addEventListener("input", () => {
  paletteState.query = paletteInput.value;
  paletteState.selected = 0;
  renderPalette();
});

palette.addEventListener("pointerdown", (event) => {
  if (event.target === palette) {
    closePalette();
  }
});

dockNewBtn.addEventListener("click", () => {
  openPalette("switch");
});

dockNewBtn.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  openPalette("new");
});

dockCloseBtn.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  runSessionQuickActionFlow(activeSession, "restart").catch((error) => {
    showToast(error.message || String(error), "error");
  });
});

dockCloseBtn.addEventListener("click", () => {
  closeActiveSessionFlow().catch((error) => {
    showToast(error.message || String(error), "error");
  });
});

dockPaletteBtn.addEventListener("click", () => {
  openPalette("all");
});

sheetCancelBtn.addEventListener("click", () => {
  closeSheet({ ok: false });
});

sheetOverlay.addEventListener("pointerdown", (event) => {
  if (event.target === sheetOverlay) {
    closeSheet({ ok: false });
  }
});

sheetForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!sheetState) return;

  if (sheetState.withInput) {
    const value = sheetInput.value;
    const error = sheetState.validate ? sheetState.validate(value) : "";
    if (error) {
      showToast(error, "error");
      return;
    }
    closeSheet({ ok: true, value });
    return;
  }

  closeSheet({ ok: true });
});

closeBtn.addEventListener("click", () => api.window.close());
minimizeBtn.addEventListener("click", () => api.window.minimize());
maximizeBtn.addEventListener("click", () => api.window.toggleMaximize());

window.addEventListener("resize", debounce(resizePty, 100));

window.addEventListener("pointerdown", (event) => {
  if (!paletteState.open) return;
  if (palette.contains(event.target)) return;
  closePalette();
});

window.addEventListener("keydown", async (event) => {
  if (event.defaultPrevented) return;
  const cmdOrCtrl = event.metaKey || event.ctrlKey;

  if (event.key === "Escape") {
    if (sheetState) {
      event.preventDefault();
      closeSheet({ ok: false });
      return;
    }

    if (paletteState.open) {
      event.preventDefault();
      closePalette();
      return;
    }
    return;
  }

  if (paletteState.open) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (paletteState.items.length > 0) {
        paletteState.selected = (paletteState.selected + 1) % paletteState.items.length;
        renderPalette();
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (paletteState.items.length > 0) {
        paletteState.selected =
          (paletteState.selected - 1 + paletteState.items.length) % paletteState.items.length;
        renderPalette();
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      if (cmdOrCtrl && paletteState.mode === "switch") {
        await runPaletteSelectionBackground();
      } else {
        await runPaletteSelection();
      }
      return;
    }
  }

  if (cmdOrCtrl && event.key.toLowerCase() === "k") {
    event.preventDefault();
    focusSearch();
    return;
  }

  if (cmdOrCtrl && event.key.toLowerCase() === "f") {
    event.preventDefault();
    focusSearch();
    return;
  }

  if (cmdOrCtrl && event.shiftKey && event.key.toLowerCase() === "p") {
    event.preventDefault();
    openPalette("all");
    return;
  }

  if (cmdOrCtrl && event.key.toLowerCase() === "j") {
    event.preventDefault();
    openPalette("switch");
    return;
  }

  if (event.altKey && event.shiftKey && event.key === "ArrowLeft") {
    event.preventDefault();
    cycleSession(-1);
    return;
  }

  if (event.altKey && event.shiftKey && event.key === "ArrowRight") {
    event.preventDefault();
    cycleSession(1);
    return;
  }

  if (event.key === "F2") {
    event.preventDefault();
    await renameActiveSessionFlow();
    return;
  }

  if (event.key === "Delete" && activeSession) {
    event.preventDefault();
    await closeActiveSessionFlow();
    return;
  }

  if (cmdOrCtrl && event.shiftKey && event.key.toLowerCase() === "n") {
    event.preventDefault();
    await createSessionFlow({ custom: false });
    return;
  }

  if (cmdOrCtrl && event.key.toLowerCase() === "n") {
    event.preventDefault();
    openPalette("new");
    return;
  }

}, true);

async function loadSettings() {
  try {
    const loaded = await api.app.readSettings();
    const safeRecency = normalizeSessionRecencyMap(loaded?.sessionRecency);
    const pinnedSessions = Array.isArray(loaded?.pinnedSessions)
      ? [...new Set(loaded.pinnedSessions.map((item) => String(item || "").trim()).filter(Boolean))]
      : [];
    const sessionActions = normalizeSessionActionsMap(loaded?.sessionActions);
    const legacyDirs = Array.isArray(loaded?.folders)
      ? loaded.folders.map((entry) => ({
          id: entry?.id,
          name: entry?.name,
          path: entry?.path,
        }))
      : [];
    const workingDirectories = normalizeWorkingDirectories(loaded?.workingDirectories || legacyDirs);
    const directoryIds = new Set(workingDirectories.map((entry) => entry.id));
    const directoryPaths = new Set(workingDirectories.map((entry) => normalizePath(entry.path)).filter(Boolean));
    const safeDirectoryLastActive = {};
    if (loaded?.directoryLastActiveSession && typeof loaded.directoryLastActiveSession === "object") {
      for (const [rawPath, rawSession] of Object.entries(loaded.directoryLastActiveSession)) {
        const pathKey = normalizePath(rawPath || "");
        const sessionName = String(rawSession || "").trim();
        if (!pathKey || !sessionName || !directoryPaths.has(pathKey)) continue;
        safeDirectoryLastActive[pathKey] = sessionName;
      }
    }

    settings = {
      ...defaultSettings,
      ...loaded,
      pinnedSessions,
      workingDirectories,
      directoryLastActiveSession: safeDirectoryLastActive,
      sessionRestoreSnapshots: normalizeSessionRestoreSnapshots(loaded?.sessionRestoreSnapshots),
      sessionOrder: Array.isArray(loaded?.sessionOrder)
        ? [...new Set(loaded.sessionOrder.map((name) => String(name || "").trim()).filter(Boolean))]
        : [],
      collapsedDirectories: Array.isArray(loaded?.collapsedDirectories || loaded?.collapsedFolders)
        ? [
            ...new Set(
              (loaded.collapsedDirectories || loaded.collapsedFolders)
                .map((id) => toSlug(id || ""))
                .filter((id) => directoryIds.has(id)),
            ),
          ]
        : [],
      presets: normalizePresets(loaded?.presets),
      sessionRecency: {
        ...defaultSettings.sessionRecency,
        ...safeRecency,
      },
      lastSort: loaded?.lastSort === "name" ? "name" : "manual",
      sessionActions,
    };
  } catch {
    settings = { ...defaultSettings };
  }
}

async function init() {
  await loadSettings();
  
  // Initialize palette module with DOM elements and state accessors
  initPalette({
    // DOM elements
    palette: document.getElementById("palette"),
    paletteInput: document.getElementById("paletteInput"),
    paletteList: document.getElementById("paletteList"),
    paletteHint: document.getElementById("paletteHint"),
    sheetOverlay: document.getElementById("sheetOverlay"),
    sheetTitle: document.getElementById("sheetTitle"),
    sheetText: document.getElementById("sheetText"),
    sheetForm: document.getElementById("sheetForm"),
    sheetInput: document.getElementById("sheetInput"),
    sheetCancelBtn: document.getElementById("sheetCancelBtn"),
    sheetSubmitBtn: document.getElementById("sheetSubmitBtn"),
    
    // State accessors
    getBusyCount: () => busyCount,
    getSessions: () => sessions,
    getSettings: () => settings,
    getActiveSession: () => activeSession,
    getActivePtyId: () => activePtyId,
    getSelectedDirectoryId: () => selectedDirectoryId,
    getSwitcherWindows: () => switcherWindows,
    getSwitcherPanes: () => switcherPanes,
    
    // Functions
    showToast,
    setMode,
    updateStatusline,
    renderSessions,
    updateUiState,
    byName,
    toSlug,
    directoryById,
    matchedDirectoryIdForSession,
    setSelectedDirectory,
    setSingleSessionSelection,
    sortSessions: () => {
      sessions = sortSessions(sessions);
    },
    sessionQuickActionAvailability,
    isSessionPinned,
    toggleSessionPinned,
    sessionMetaForName,
    getSessionUnreadCount,
    sessionHealthFor,
    loadSwitcherData,
    createSessionFlow,
    renameActiveSessionFlow,
    runSessionQuickActionFlow,
    editSessionQuickActionsFlow,
    closeActiveSessionFlow,
    resetActiveWindowLayout,
    refreshSessions,
    createWorkingDirectoryFlow,
    createPresetFromActiveFlow,
    copySelectionFlow,
    pasteFlow,
    tmuxCopyModeFlow,
    launchPresetFlow,
    deletePresetFlow,
    switchToWindowFlow,
    switchToPaneFlow,
    openSession,
  });
  
  setMode("Normal");
  updateUiState();

  if (!startupRestoreAttempted) {
    startupRestoreAttempted = true;
    try {
      const existing = await api.tmux.sessions();
      if (Array.isArray(existing) && existing.length === 0) {
        const restored = await restoreSessionsFromSettings();
        if (restored.restored > 0) {
          showToast(`Restored ${restored.restored} session${restored.restored === 1 ? "" : "s"}`, "success");
        } else if (restored.failed > 0) {
          showToast("Could not restore previous sessions", "error");
        }
      }
    } catch {
      // Ignore startup restore errors and continue with normal refresh.
    }
  }

  setInterval(() => {
    refreshSessions().catch(() => {});
  }, 2500);

  try {
    await refreshSessions();
  } catch (error) {
    terminal.write(`\r\n[tmux error] ${error.message}\r\n`);
    showToast(`tmux error: ${error.message}`, "error");
  }
}

init().catch((error) => {
  terminal.write(`\r\n[startup error] ${error.message}\r\n`);
});
