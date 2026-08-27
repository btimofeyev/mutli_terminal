/**
 * Palette and Switcher Module
 * Handles command palette (Ctrl+Shift+P), global switcher (Ctrl+J),
 * new session launcher (Ctrl+N), and sheet/dialog system.
 */

import {
  truncateMiddle,
  displaySessionName,
  fuzzyScore,
  relativeAge,
  shortenLabel,
} from "./utils.js";

// State
export const paletteState = {
  open: false,
  mode: "all",
  query: "",
  items: [],
  selected: 0,
};

export let sheetState = null;

// Platform detection
const isMac = navigator.platform.toLowerCase().includes("mac");
export const primaryModifierLabel = isMac ? "Cmd" : "Ctrl";

// Dependencies injected from renderer (includes DOM elements and state accessors)
let deps = {};

/**
 * Initialize palette module with dependencies from renderer
 * @param {Object} dependencies - Object containing DOM elements and state accessors
 */
export function initPalette(dependencies) {
  deps = dependencies;
  setupEventListeners();
}

function setupEventListeners() {
  const { paletteInput, palette, sheetForm, sheetInput, sheetCancelBtn, sheetOverlay } = deps;
  
  if (paletteInput) {
    // Palette input handling
    paletteInput.addEventListener("input", () => {
      paletteState.query = paletteInput.value;
      paletteState.selected = 0;
      renderPalette();
    });

    paletteInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        runPaletteSelection();
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (paletteState.items.length > 0) {
          paletteState.selected = (paletteState.selected + 1) % paletteState.items.length;
          renderPalette();
          scrollToSelectedPaletteItem();
        }
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (paletteState.items.length > 0) {
          paletteState.selected = (paletteState.selected - 1 + paletteState.items.length) % paletteState.items.length;
          renderPalette();
          scrollToSelectedPaletteItem();
        }
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        closePalette();
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        runPaletteSelectionBackground();
        return;
      }
    });
  }

  if (sheetForm) {
    // Sheet form handling
    sheetForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (sheetState && sheetState.withInput) {
        const value = sheetInput?.value || "";
        if (sheetState.validate) {
          const error = sheetState.validate(value);
          if (error) {
            deps.showToast?.(error, "error");
            return;
          }
        }
        closeSheet({ ok: true, value });
      } else {
        closeSheet({ ok: true });
      }
    });
  }

  if (sheetCancelBtn) {
    sheetCancelBtn.addEventListener("click", () => {
      closeSheet({ ok: false, canceled: true });
    });
  }

  // Close palette when clicking overlay
  if (palette) {
    palette.addEventListener("click", (event) => {
      if (event.target === palette) {
        closePalette();
      }
    });
  }

  if (sheetOverlay) {
    sheetOverlay.addEventListener("click", (event) => {
      if (event.target === sheetOverlay) {
        closeSheet({ ok: false, canceled: true });
      }
    });
  }
}

function scrollToSelectedPaletteItem() {
  const { paletteList } = deps;
  if (paletteList) {
    const selected = paletteList.querySelector(".palette-item.active");
    if (selected) {
      selected.scrollIntoView({ block: "nearest" });
    }
  }
}

/**
 * Close the palette
 */
export function closePalette() {
  const { palette, paletteInput } = deps;
  if (!paletteState.open) return;
  paletteState.open = false;
  if (palette) palette.hidden = true;
  if (paletteInput) paletteInput.value = "";
  paletteState.items = [];
  paletteState.query = "";
  paletteState.selected = 0;
  if (!sheetState) deps.setMode?.("Normal");
  deps.updateStatusline?.();
}

/**
 * Open the palette with specified mode
 */
export function openPalette(mode = "all") {
  const { palette, paletteInput } = deps;
  if ((deps.getBusyCount?.() || 0) > 0 || sheetState) return;
  if (paletteState.open && paletteState.mode === mode) {
    if (paletteInput) {
      paletteInput.focus();
      paletteInput.select();
    }
    return;
  }
  paletteState.open = true;
  paletteState.mode = mode;
  paletteState.query = "";
  paletteState.selected = 0;

  if (palette) palette.hidden = false;
  if (paletteInput) {
    if (mode === "switch") {
      paletteInput.placeholder = "Jump to session, window, or pane...";
    } else if (mode === "new") {
      paletteInput.placeholder = "Create blank session or launch template...";
    } else {
      paletteInput.placeholder = "Run action, preset, or switch session...";
    }
  }
  if (mode === "switch") deps.setMode?.("Switcher");
  else if (mode === "new") deps.setMode?.("New");
  else deps.setMode?.("Palette");
  renderPalette();

  if (mode === "switch") {
    deps.loadSwitcherData?.({ force: true })
      .then(() => {
        if (paletteState.open && paletteState.mode === "switch") {
          renderPalette();
        }
      })
      .catch(() => {});
  }

  queueMicrotask(() => {
    if (paletteInput) {
      paletteInput.focus();
      paletteInput.select();
    }
  });
}

/**
 * Run the selected palette item
 */
export async function runPaletteSelection() {
  const picked = paletteState.items[paletteState.selected];
  if (!picked) return;
  closePalette();

  try {
    await picked.run();
  } catch (error) {
    deps.showToast?.(error.message || String(error), "error");
  }
}

/**
 * Run selection in background (for sessions/windows/panes)
 */
export async function runPaletteSelectionBackground() {
  const picked = paletteState.items[paletteState.selected];
  if (!picked) return;
  const supportsBackgroundSelect = picked.type === "session" || picked.type === "window" || picked.type === "pane";
  if (!supportsBackgroundSelect) {
    await runPaletteSelection();
    return;
  }

  closePalette();
  const targetSession = String(picked.sessionName || "");
  if (!targetSession || !deps.byName?.(targetSession)) return;
  deps.setSingleSessionSelection?.(targetSession);
  const directoryId = deps.matchedDirectoryIdForSession?.(targetSession);
  if (directoryId) deps.setSelectedDirectory?.(directoryId);
  deps.renderSessions?.();
  deps.updateUiState?.();
  deps.showToast?.(`Selected '${targetSession}'`, "success");
}

/**
 * Show a sheet/dialog
 */
export async function showSheet(config) {
  const { sheetTitle, sheetText, sheetSubmitBtn, sheetCancelBtn, sheetInput, sheetOverlay } = deps;
  if (sheetState) return null;

  const {
    title,
    text,
    submitLabel = "OK",
    cancelLabel = "Cancel",
    withInput = false,
    value = "",
    placeholder = "",
    validate,
  } = config;

  if (sheetTitle) sheetTitle.textContent = title || "Dialog";
  if (sheetText) sheetText.textContent = text || "";
  if (sheetSubmitBtn) sheetSubmitBtn.textContent = submitLabel;
  if (sheetCancelBtn) sheetCancelBtn.textContent = cancelLabel;

  if (sheetInput) {
    sheetInput.hidden = !withInput;
    sheetInput.value = withInput ? value : "";
    sheetInput.placeholder = placeholder;
  }

  deps.setMode?.("Dialog");
  if (sheetOverlay) sheetOverlay.hidden = false;

  return new Promise((resolve) => {
    sheetState = {
      resolve,
      withInput,
      validate,
    };

    if (withInput) {
      queueMicrotask(() => {
        if (sheetInput) {
          sheetInput.focus();
          sheetInput.select();
        }
      });
    } else {
      queueMicrotask(() => {
        if (sheetSubmitBtn) sheetSubmitBtn.focus();
      });
    }
  });
}

/**
 * Close a sheet/dialog
 */
export function closeSheet(result) {
  const { sheetOverlay } = deps;
  if (!sheetState) return;
  const pending = sheetState;
  sheetState = null;
  if (sheetOverlay) sheetOverlay.hidden = true;
  if (paletteState.open) {
    if (paletteState.mode === "switch") deps.setMode?.("Switcher");
    else if (paletteState.mode === "new") deps.setMode?.("New");
    else deps.setMode?.("Palette");
  } else {
    deps.setMode?.("Normal");
  }
  deps.updateStatusline?.();
  pending.resolve(result);
}

/**
 * Show a prompt sheet with input
 */
export async function showPromptSheet(title, text, value, placeholder) {
  return showSheet({
    title,
    text,
    submitLabel: "Save",
    withInput: true,
    value,
    placeholder,
    validate: (raw) => {
      const slug = deps.toSlug?.(raw) || raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      if (!slug) return "Name must include letters or numbers.";
      return "";
    },
  });
}

/**
 * Show a confirmation sheet
 */
export async function showConfirmSheet(title, text, submitLabel = "Confirm") {
  const result = await showSheet({
    title,
    text,
    submitLabel,
    withInput: false,
  });
  return Boolean(result && result.ok);
}

// Helper functions
function recentSessionNames(limit = 2) {
  const sessions = deps.getSessions?.() || [];
  const settings = deps.getSettings?.() || {};
  return [...sessions]
    .sort((a, b) => {
      const recA = Number(settings.sessionRecency?.[a.name] || 0);
      const recB = Number(settings.sessionRecency?.[b.name] || 0);
      return recB - recA;
    })
    .slice(0, limit)
    .map((session) => shortenLabel(session.name, 10));
}

function sectionTitleForType(type) {
  if (type === "action") return "App Commands";
  if (type === "notification") return "Notifications";
  if (type === "new-session") return "New";
  if (type === "template") return "Templates";
  if (type === "preset") return "Presets";
  if (type === "preset-delete") return "Preset Admin";
  if (type === "session-action") return "Quick Actions";
  if (type === "session") return "Workspaces";
  if (type === "window") return "Windows";
  if (type === "pane") return "Panes";
  return type;
}

function typeOrderForMode(mode) {
  if (mode === "new") {
    return {
      "new-session": 0,
      template: 1,
    };
  }

  if (mode === "switch") {
    return {
      session: 0,
      window: 1,
      pane: 2,
    };
  }
  return {
    notification: 0,
    action: 1,
    "session-action": 2,
    preset: 3,
    "preset-delete": 4,
    session: 5,
  };
}

function sessionOrderLookup() {
  const settings = deps.getSettings?.() || {};
  const index = new Map();
  (settings.sessionOrder || []).forEach((name, idx) => index.set(name, idx));
  return index;
}

function switcherCurrentDirectoryId() {
  const selectedDirectoryId = deps.getSelectedDirectoryId?.() || "";
  const activeSession = deps.getActiveSession?.() || "";
  if (selectedDirectoryId && deps.directoryById?.(selectedDirectoryId)) {
    return selectedDirectoryId;
  }
  if (!activeSession) return "";
  return deps.matchedDirectoryIdForSession?.(activeSession) || "";
}

function switcherItemDirectoryId(item) {
  const sessionName = String(item?.sessionName || "");
  if (!sessionName) return "";
  return deps.matchedDirectoryIdForSession?.(sessionName) || "";
}

function switcherMatchKind(item, queryLower) {
  if (!queryLower) return "none";
  const sessionName = String(item?.sessionName || "").toLowerCase();
  const hay = `${item?.label || ""} ${item?.meta || ""}`.toLowerCase();
  if ((sessionName && sessionName.includes(queryLower)) || hay.includes(queryLower)) {
    return "exact";
  }
  return Number(item?.score || -1) >= 0 ? "fuzzy" : "none";
}

function switcherBucket(item, queryLower, currentDirectoryId) {
  const directoryId = switcherItemDirectoryId(item);
  const inCurrent = Boolean(currentDirectoryId && directoryId && directoryId === currentDirectoryId);
  const unassigned = !directoryId;
  const matchKind = switcherMatchKind(item, queryLower);
  const exact = matchKind === "exact";

  if (inCurrent && exact) return 0;
  if (inCurrent) return 1;
  if (!unassigned && exact) return 2;
  if (!unassigned) return 3;
  return 4;
}

function compareSwitchItems(a, b, query, orderIndex) {
  const queryLower = String(query || "").trim().toLowerCase();
  const currentDirectoryId = switcherCurrentDirectoryId();
  const bucketA = switcherBucket(a, queryLower, currentDirectoryId);
  const bucketB = switcherBucket(b, queryLower, currentDirectoryId);
  if (bucketA !== bucketB) return bucketA - bucketB;

  const typeOrder = { session: 0, window: 1, pane: 2 };
  const typeA = typeOrder[a.type] ?? 99;
  const typeB = typeOrder[b.type] ?? 99;
  if (typeA !== typeB) return typeA - typeB;

  const activeOrderIndex = orderIndex || sessionOrderLookup();
  const idxA = activeOrderIndex.has(a.sessionName)
    ? activeOrderIndex.get(a.sessionName)
    : Number.MAX_SAFE_INTEGER;
  const idxB = activeOrderIndex.has(b.sessionName)
    ? activeOrderIndex.get(b.sessionName)
    : Number.MAX_SAFE_INTEGER;
  if (idxA !== idxB) return idxA - idxB;

  if (a.type === "window" && b.type === "window") {
    const wa = Number(a.windowIndex || 0);
    const wb = Number(b.windowIndex || 0);
    if (wa !== wb) return wa - wb;
  }

  if (a.type === "pane" && b.type === "pane") {
    const wa = Number(a.windowIndex || 0);
    const wb = Number(b.windowIndex || 0);
    if (wa !== wb) return wa - wb;
    const pa = Number(a.paneIndex || 0);
    const pb = Number(b.paneIndex || 0);
    if (pa !== pb) return pa - pb;
  }

  if (a.score !== b.score) return b.score - a.score;
  return a.label.localeCompare(b.label);
}

// Item builder functions
function getActionItems() {
  const activeSession = deps.getActiveSession?.() || "";
  const selectedDirectoryId = deps.getSelectedDirectoryId?.() || "";
  const activeQuick = activeSession ? deps.sessionQuickActionAvailability?.(activeSession) : null;
  const settings = deps.getSettings?.() || {};
  const isSessionPinned = deps.isSessionPinned || (() => false);
  const actions = [
    {
      type: "notification",
      id: "notifications-open",
      label: "Notifications: Open Panel",
      meta: "Ctrl+Shift+N",
      run: async () => deps.openNotificationPanelFlow?.(),
    },
    {
      type: "notification",
      id: "notifications-jump-unread",
      label: "Notifications: Jump to Latest Unread",
      meta: "Ctrl+Shift+U",
      run: async () => deps.jumpToLatestUnreadFlow?.(),
    },
    {
      type: "notification",
      id: "notifications-clear-active",
      label: "Notifications: Clear Active Workspace",
      meta: activeSession ? activeSession : "No active workspace",
      run: async () => deps.clearNotificationsFlow?.(activeSession),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "new",
      label: "Workspace: New...",
      meta: `${primaryModifierLabel}+N`,
      run: async () => openPalette("new"),
    },
    {
      type: "action",
      id: "new-custom",
      label: "Workspace: Quick Named",
      meta: "Skip template picker",
      run: async () => deps.createSessionFlow?.({ custom: true }),
    },
    {
      type: "action",
      id: "rename",
      label: "Workspace: Rename",
      meta: "F2",
      run: async () => deps.renameActiveSessionFlow?.(),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "quick-start-active",
      label: "Quick Action: Start Active Session",
      meta: "Run configured start commands",
      run: async () => deps.runSessionQuickActionFlow?.(activeSession, "start"),
      disabled: !activeSession || !activeQuick?.start,
    },
    {
      type: "action",
      id: "quick-restart-active",
      label: "Quick Action: Restart Active Session",
      meta: "Run restart or stop+start commands",
      run: async () => deps.runSessionQuickActionFlow?.(activeSession, "restart"),
      disabled: !activeSession || !activeQuick?.restart,
    },
    {
      type: "action",
      id: "quick-stop-active",
      label: "Quick Action: Stop Active Session",
      meta: "Run configured stop commands",
      run: async () => deps.runSessionQuickActionFlow?.(activeSession, "stop"),
      disabled: !activeSession || !activeQuick?.stop,
    },
    {
      type: "action",
      id: "quick-edit-active",
      label: "Quick Action: Edit Active Session",
      meta: "Set start/restart/stop commands",
      run: async () => deps.editSessionQuickActionsFlow?.(activeSession),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "toggle-pin",
      label: activeSession && isSessionPinned(activeSession) ? "Workspace: Unpin Active" : "Workspace: Pin Active",
      meta: "Keep workspace on top",
      run: async () => {
        if (!activeSession) return;
        const nowPinned = deps.toggleSessionPinned?.(activeSession);
        deps.sortSessions?.();
        deps.renderSessions?.();
        deps.showToast?.(nowPinned ? `Pinned '${activeSession}'` : `Unpinned '${activeSession}'`, "success");
      },
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "close",
      label: "Workspace: Close",
      meta: "Delete",
      run: async () => deps.closeActiveSessionFlow?.(),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "reset",
      label: "Reset Window Layout",
      meta: "Close accidental side panes",
      run: async () => deps.resetActiveWindowLayout?.(),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "refresh",
      label: "Refresh Sessions",
      meta: "Sync from tmux",
      run: async () => deps.refreshSessions?.(),
    },
    {
      type: "action",
      id: "toggle-theme",
      label: "Toggle Light/Dark Mode",
      meta: "Ctrl+Shift+T",
      run: async () => deps.toggleAppearanceTheme?.(),
    },
    {
      type: "action",
      id: "folder-create",
      label: "Add Project Folder",
      meta: "Add to sidebar",
      run: async () => deps.createWorkingDirectoryFlow?.(),
    },
    {
      type: "action",
      id: "folder-remove",
      label: "Remove Project Folder",
      meta: "Hide from sidebar",
      run: async () => {
        const selectedDirectoryId = deps.getSelectedDirectoryId?.() || "";
        const entry = selectedDirectoryId ? deps.directoryById?.(selectedDirectoryId) : null;
        if (!entry) return;
        await deps.removeWorkingDirectoryFlow?.(entry);
      },
      disabled: !selectedDirectoryId,
    },
    {
      type: "action",
      id: "preset-create",
      label: "Preset: Save Active Workspace",
      meta: "Store cwd + optional startup command",
      run: async () => deps.createPresetFromActiveFlow?.(),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "copy-native",
      label: "Copy Selection",
      meta: "Native selection to clipboard",
      run: async () => deps.copySelectionFlow?.(),
    },
    {
      type: "action",
      id: "paste",
      label: "Paste",
      meta: "Clipboard to terminal",
      run: async () => deps.pasteFlow?.(),
      disabled: !deps.getActivePtyId?.(),
    },
    {
      type: "action",
      id: "copy-mode-enter",
      label: "TMUX: Enter Copy Mode",
      meta: "Start tmux copy mode",
      run: async () => deps.tmuxCopyModeFlow?.("enter"),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "copy-mode-line",
      label: "TMUX: Copy Current Line",
      meta: "Copy tmux line to system clipboard",
      run: async () => deps.tmuxCopyModeFlow?.("copy-line"),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "copy-mode-selection",
      label: "TMUX: Copy Selection",
      meta: "Copy tmux selection to system clipboard",
      run: async () => deps.tmuxCopyModeFlow?.("copy-selection"),
      disabled: !activeSession,
    },
    {
      type: "action",
      id: "copy-mode-cancel",
      label: "TMUX: Exit Copy Mode",
      meta: "Cancel tmux copy mode",
      run: async () => deps.tmuxCopyModeFlow?.("cancel"),
      disabled: !activeSession,
    },
  ];

  return actions;
}

function getNewSessionItems() {
  const activeSession = deps.getActiveSession?.() || "";
  const sourceHint = activeSession ? `Use ${activeSession} cwd` : "Use home directory";
  const settings = deps.getSettings?.() || {};
  return [
    {
      type: "new-session",
      id: "new-session:blank",
      label: "Blank Session",
      meta: sourceHint,
      run: async () => deps.createSessionFlow?.({ custom: false }),
    },
    {
      type: "new-session",
      id: "new-session:named",
      label: "Blank Session (Named)",
      meta: "Pick your own session name",
      run: async () => deps.createSessionFlow?.({ custom: true }),
    },
    ...(settings.presets || []).map((preset) => ({
      type: "template",
      id: `template:${preset.id}`,
      label: `Template: ${preset.name}`,
      meta: `${truncateMiddle(preset.cwd, 44)}${preset.startupCommands.length ? " · startup cmd" : ""}`,
      run: async () => deps.launchPresetFlow?.(preset),
    })),
  ];
}

function getSessionItems() {
  const sessions = deps.getSessions?.() || [];
  return sessions.map((session) => {
    const unread = deps.getSessionUnreadCount?.(session.name) || 0;
    const info = deps.sessionMetaForName?.(session.name);
    const health = deps.sessionHealthFor?.(session) || { state: "idle" };
    const isSessionPinned = deps.isSessionPinned || (() => false);
    const settings = deps.getSettings?.() || {};

    return {
      type: "session",
      id: `session:${session.name}`,
      sessionName: session.name,
      label: `Workspace: ${displaySessionName(session.name, 34)}`,
      meta: buildSessionPaletteMeta(session, health, info, unread),
      unread,
      pinned: isSessionPinned(session.name),
      recency: Number(settings.sessionRecency?.[session.name] || 0),
      run: async () => deps.openSession?.(session.name),
    };
  });
}

export function buildSessionPaletteMeta(session, health, info, unread) {
  const workspace = (deps.getWorkspaces?.() || []).find((item) => item.sessionName === session.name);
  const command = String(info?.command || "").toLowerCase();
  const showCommand = command && !["bash", "zsh", "fish", "sh"].includes(command);
  const isSessionPinned = deps.isSessionPinned || (() => false);
  const parts = [health.state];
  if (isSessionPinned(session.name)) parts.push("Pinned");
  if (unread > 0) parts.push(`${unread} new`);
  parts.push(`${session.windows} windows`);
  if (workspace?.gitBranch) parts.push(`${workspace.gitBranch}${workspace.gitDirty ? "*" : ""}`);
  if (info?.cwd) parts.push(truncateMiddle(info.cwd, 30));
  if (showCommand) parts.push(info.command);
  if (workspace?.latestNotification?.body) parts.push(truncateMiddle(workspace.latestNotification.body, 32));
  const age = sessionFreshnessAge(session.name, health);
  if (age) parts.push(age);
  if (health.reason && health.state === "error") parts.push(truncateMiddle(health.reason, 32));
  return parts.join(" · ");
}

export function sessionFreshnessAge(sessionName, health) {
  const settings = deps.getSettings?.() || {};
  const recencyTs = Number(settings.sessionRecency?.[sessionName] || 0);
  const outputTs = Number(health?.lastOutputAt || 0);
  const ts = Math.max(recencyTs, outputTs);
  return ts > 0 ? relativeAge(ts) : "";
}

function getSessionQuickActionItems() {
  const sessions = deps.getSessions?.() || [];
  const items = [];

  for (const session of sessions) {
    const name = session.name;
    const availability = deps.sessionQuickActionAvailability?.(name) || {};

    if (availability.start) {
      items.push({
        type: "session-action",
        id: `session-action:start:${name}`,
        sessionName: name,
        label: `Start: ${displaySessionName(name, 30)}`,
        meta: "Quick action",
        run: async () => deps.runSessionQuickActionFlow?.(name, "start"),
      });
    }

    if (availability.restart) {
      items.push({
        type: "session-action",
        id: `session-action:restart:${name}`,
        sessionName: name,
        label: `Restart: ${displaySessionName(name, 30)}`,
        meta: "Quick action",
        run: async () => deps.runSessionQuickActionFlow?.(name, "restart"),
      });
    }

    if (availability.stop) {
      items.push({
        type: "session-action",
        id: `session-action:stop:${name}`,
        sessionName: name,
        label: `Stop: ${displaySessionName(name, 30)}`,
        meta: "Quick action",
        run: async () => deps.runSessionQuickActionFlow?.(name, "stop"),
      });
    }

    if (availability.start || availability.restart || availability.stop || name === deps.getActiveSession?.()) {
      items.push({
        type: "session-action",
        id: `session-action:edit:${name}`,
        sessionName: name,
        label: `Edit Quick Actions: ${displaySessionName(name, 27)}`,
        meta: "Set start/restart/stop commands",
        run: async () => deps.editSessionQuickActionsFlow?.(name),
      });
    }
  }

  return items;
}

function getPresetItems() {
  const settings = deps.getSettings?.() || {};
  return (settings.presets || []).map((preset) => ({
    type: "preset",
    id: `preset:${preset.id}`,
    label: `Preset: ${preset.name}`,
    meta: `${truncateMiddle(preset.cwd, 44)}${preset.startupCommands.length ? " · startup cmd" : ""}`,
    run: async () => deps.launchPresetFlow?.(preset),
  }));
}

function getPresetDeleteItems() {
  const settings = deps.getSettings?.() || {};
  return (settings.presets || []).map((preset) => ({
    type: "preset-delete",
    id: `preset-delete:${preset.id}`,
    label: `Delete Preset: ${preset.name}`,
    meta: truncateMiddle(preset.cwd, 42),
    run: async () => deps.deletePresetFlow?.(preset),
  }));
}

function getWindowItems() {
  const switcherWindows = deps.getSwitcherWindows?.() || [];
  return switcherWindows.map((win) => ({
    type: "window",
    id: `window:${win.session}:${win.index}`,
    sessionName: win.session,
    windowIndex: Number(win.index || 0),
    label: `Window: ${win.session}:${win.index} ${win.name || "window"}`,
    meta: `${win.panes} panes${win.active ? " · active" : ""}`,
    run: async () => deps.switchToWindowFlow?.(win),
  }));
}

function getPaneItems() {
  const switcherPanes = deps.getSwitcherPanes?.() || [];
  return switcherPanes.map((pane) => ({
    type: "pane",
    id: `pane:${pane.paneId}`,
    sessionName: pane.session,
    windowIndex: Number(pane.windowIndex || 0),
    paneIndex: Number(pane.paneIndex || 0),
    label: `Pane: ${pane.session}:${pane.windowIndex}.${pane.paneIndex} ${pane.command || "shell"}`,
    meta: truncateMiddle(pane.cwd || pane.windowName || "", 44),
    run: async () => deps.switchToPaneFlow?.(pane),
  }));
}

function buildPaletteItems() {
  const query = paletteState.query.trim();
  const source =
    paletteState.mode === "switch"
      ? [...getSessionItems(), ...getWindowItems(), ...getPaneItems()]
      : paletteState.mode === "new"
        ? [...getNewSessionItems()]
        : [
            ...getActionItems(),
            ...getSessionQuickActionItems(),
            ...getPresetItems(),
            ...getPresetDeleteItems(),
            ...getSessionItems(),
          ];

  const typeOrder = typeOrderForMode(paletteState.mode);
  const isSessionPinned = deps.isSessionPinned || (() => false);
  const settings = deps.getSettings?.() || {};
  const activeSession = deps.getActiveSession?.() || "";

  const withScore = source
    .map((item) => {
      const score = fuzzyScore(`${item.label} ${item.meta || ""}`, query);
      return { ...item, score };
    })
    .filter((item) => item.score >= 0 && !item.disabled);

  const switchOrderIndex = paletteState.mode === "switch" ? sessionOrderLookup() : null;
  withScore.sort((a, b) => {
    if (paletteState.mode === "switch") {
      return compareSwitchItems(a, b, query, switchOrderIndex);
    }

    const orderA = typeOrder[a.type] ?? 99;
    const orderB = typeOrder[b.type] ?? 99;
    if (orderA !== orderB) return orderA - orderB;

    if (a.type === "session" && b.type === "session") {
      const pinA = isSessionPinned(a.sessionName) ? 1 : 0;
      const pinB = isSessionPinned(b.sessionName) ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;

      const recA = Number(settings.sessionRecency?.[a.sessionName] || 0);
      const recB = Number(settings.sessionRecency?.[b.sessionName] || 0);
      if (recA !== recB) return recB - recA;
    }

    if (a.type === "window" && b.type === "window") {
      const activeA = a.sessionName === activeSession ? 1 : 0;
      const activeB = b.sessionName === activeSession ? 1 : 0;
      if (activeA !== activeB) return activeB - activeA;
    }

    if (a.type === "pane" && b.type === "pane") {
      const activeA = a.sessionName === activeSession ? 1 : 0;
      const activeB = b.sessionName === activeSession ? 1 : 0;
      if (activeA !== activeB) return activeB - activeA;
    }

    if (a.score !== b.score) return b.score - a.score;
    return a.label.localeCompare(b.label);
  });

  paletteState.items = withScore;
  if (paletteState.selected >= withScore.length) {
    paletteState.selected = Math.max(0, withScore.length - 1);
  }
}

function renderPalette() {
  const { paletteList, paletteHint } = deps;
  buildPaletteItems();
  
  if (paletteList) {
    paletteList.innerHTML = "";

    if (paletteState.items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "palette-empty";
      if (paletteState.mode === "switch") {
        empty.textContent = "No matching sessions, windows, or panes";
      } else if (paletteState.mode === "new") {
        empty.textContent = "No matching templates";
      } else {
        empty.textContent = "No matching actions, presets, or sessions";
      }
      paletteList.appendChild(empty);
      return;
    }

    let lastType = "";
    paletteState.items.forEach((item, index) => {
      if (item.type !== lastType) {
        lastType = item.type;
        const section = document.createElement("div");
        section.className = "palette-section";
        section.textContent = sectionTitleForType(item.type);
        paletteList.appendChild(section);
      }

      const row = document.createElement("button");
      row.className = `palette-item ${index === paletteState.selected ? "active" : ""}`;
      row.type = "button";

      const label = document.createElement("span");
      label.className = "label";
      label.textContent = item.label;

      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = item.meta || "";

      row.appendChild(label);
      row.appendChild(meta);

      row.addEventListener("click", async () => {
        paletteState.selected = index;
        await runPaletteSelection();
      });

      paletteList.appendChild(row);
    });
  }

  if (paletteHint) {
    const recent = recentSessionNames();
    const recentText = recent.length > 0 ? ` · Recent ${recent.join(" / ")}` : "";

    if (paletteState.mode === "switch") {
      paletteHint.textContent =
        `Global switcher · Enter jump · ${primaryModifierLabel}+Enter select · Esc close · ` +
        `${primaryModifierLabel}+J open${recentText}`;
      return;
    }

    if (paletteState.mode === "new") {
      paletteHint.textContent = `New session launcher · Enter create · Esc close · ${primaryModifierLabel}+N open`;
      return;
    }

    paletteHint.textContent = `Command palette · Enter run · Esc close · ${primaryModifierLabel}+Shift+P open${recentText}`;
  }
}

/**
 * Re-render palette (for external state changes)
 */
export function renderPaletteExternal() {
  if (paletteState.open) {
    renderPalette();
  }
}

/**
 * Check if palette is open
 */
export function isPaletteOpen() {
  return paletteState.open;
}

/**
 * Get current palette mode
 */
export function getPaletteMode() {
  return paletteState.mode;
}
