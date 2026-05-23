import { basenameFromPath, normalizePath, truncateMiddle } from "./utils.js";

const SHELL_COMMANDS = new Set(["bash", "zsh", "fish", "sh", "tmux"]);

function pathInsideDirectory(dirPath, cwdPath) {
  if (!dirPath || !cwdPath) return false;
  if (dirPath === "/") return cwdPath.startsWith("/");
  if (cwdPath === dirPath) return true;
  return cwdPath.startsWith(`${dirPath}/`);
}

function matchedDirectoryId(cwd, workingDirectories) {
  const normalizedCwd = normalizePath(cwd || "");
  if (!normalizedCwd) return "";

  let best = null;
  for (const entry of Array.isArray(workingDirectories) ? workingDirectories : []) {
    const dirPath = normalizePath(entry?.path || "");
    if (!dirPath || !pathInsideDirectory(dirPath, normalizedCwd)) continue;
    if (!best || dirPath.length > best.path.length) {
      best = { id: entry.id, path: dirPath };
    }
  }

  return best ? best.id : "";
}

function activePaneMeta(sessionName, panes) {
  const matching = (Array.isArray(panes) ? panes : []).filter((pane) => pane?.session === sessionName);
  const active = matching.find((pane) => pane?.active) || matching[0] || null;
  return {
    pane: active,
    paneCount: matching.length,
  };
}

function latestNotificationFor(sessionName, notifications) {
  const items = (Array.isArray(notifications) ? notifications : [])
    .filter((item) => item?.sessionName === sessionName && !item?.readAt)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  return items[0] || null;
}

function unreadNotificationCount(sessionName, notifications) {
  return (Array.isArray(notifications) ? notifications : []).filter(
    (item) => item?.sessionName === sessionName && !item?.readAt,
  ).length;
}

function displayCommand(command) {
  const clean = String(command || "").trim();
  if (!clean || SHELL_COMMANDS.has(clean.toLowerCase())) return "";
  return clean;
}

export function buildWorkspaces({
  sessions = [],
  windows = [],
  panes = [],
  settings = {},
  healthFor = () => ({ state: "idle" }),
  unreadFor = () => 0,
  selectedSessions = new Set(),
  activeSession = "",
} = {}) {
  const notificationItems = Array.isArray(settings.notifications) ? settings.notifications : [];
  const metadataCache = settings.workspaceMetadataCache || {};
  const windowCounts = new Map();
  const activeWindowBySession = new Map();

  for (const win of Array.isArray(windows) ? windows : []) {
    const sessionName = String(win?.session || "");
    if (!sessionName) continue;
    windowCounts.set(sessionName, Math.max(windowCounts.get(sessionName) || 0, Number(win?.panes || 0)));
    if (win?.active) {
      activeWindowBySession.set(sessionName, Number(win?.index || 0));
    }
  }

  return (Array.isArray(sessions) ? sessions : []).map((session) => {
    const sessionName = String(session?.name || "");
    const { pane, paneCount } = activePaneMeta(sessionName, panes);
    const cwd = normalizePath(pane?.cwd || "");
    const metadata = cwd ? metadataCache[cwd] || {} : {};
    const latestNotification = latestNotificationFor(sessionName, notificationItems);
    const tmuxUnread = Number(unreadFor(sessionName) || 0);
    const notificationUnread = unreadNotificationCount(sessionName, notificationItems);
    const health = healthFor(session) || { state: "idle" };
    const title = sessionName || basenameFromPath(cwd) || "workspace";

    return {
      id: sessionName,
      sessionName,
      title,
      cwd,
      cwdLabel: cwd ? truncateMiddle(cwd, 42) : "cwd unavailable",
      directoryId: matchedDirectoryId(cwd, settings.workingDirectories),
      gitBranch: String(metadata.gitBranch || ""),
      gitDirty: Boolean(metadata.gitDirty),
      activeCommand: displayCommand(pane?.command || ""),
      windows: Number(session?.windows || 0),
      panes: paneCount || Number(windowCounts.get(sessionName) || 0),
      activeWindowIndex: activeWindowBySession.has(sessionName)
        ? activeWindowBySession.get(sessionName)
        : Number(pane?.windowIndex || 0),
      activePaneId: String(pane?.paneId || ""),
      pinned: Array.isArray(settings.pinnedSessions) && settings.pinnedSessions.includes(sessionName),
      selected: selectedSessions.has(sessionName),
      active: activeSession === sessionName,
      health,
      unreadCount: Math.max(tmuxUnread, notificationUnread),
      latestNotification,
      lastActiveAt: Number(settings.sessionRecency?.[sessionName] || 0),
      createdAt: Number(session?.created || 0) * 1000,
      session,
    };
  });
}
