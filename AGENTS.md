# Tmux Chrome: Agent Guide

## What This App Is
Tmux Chrome is a Linux desktop app (Electron + xterm + node-pty + tmux) for managing tmux sessions with a polished GUI.

It provides:
- A T3-style project sidebar: click a folder to open or create its terminal session
- Quick session controls (new, close, pin, rename)
- Per-session quick actions (start, restart, stop) with editable command sets
- Window tabs for the active session
- A global switcher across sessions/windows/panes
- Workspace presets (save cwd + optional startup commands)
- Integrated clipboard workflows (auto-copy on selection, paste shortcuts)

## Product Goal
Make tmux feel as fast and practical as a modern terminal manager, while keeping tmux as the execution engine.

Design goals:
- Fast switching between many running contexts
- Stable project list (no recency restacking)
- Minimal chrome: folder list, terminals, optional split
- Keyboard-first workflows
- Linux-first behavior and shortcuts

## How It Works

### Process model
- `main.js` (Electron main process):
  - Owns IPC handlers
  - Executes tmux commands via `execFile("tmux", ...)`
  - Spawns PTYs via `node-pty` for `tmux attach-session`
  - Persists app settings in userData JSON
- `preload.js`:
  - Exposes a safe API bridge as `window.tmuxChrome`
- `renderer.js`:
  - Renders UI and state
  - Uses xterm for terminal display/input
  - Calls IPC APIs for tmux/session actions
- `styles.css` + `index.html`:
  - App layout and visual system

### Session model
- tmux remains source of truth for sessions/windows/panes.
- Renderer polls/refreshes tmux state and keeps UI state in sync.
- Active terminal view is a PTY attached to the active tmux session.

### Settings model
Persisted fields include:
- `pinnedSessions`
- `presets`
- `workingDirectories`
- `hiddenDirectories` (removed sidebar folders stay hidden from auto-discover)
- `sessionActions`
- `lastSort`
- `sessionRecency`

## Important Behaviors
- On session open, app disables tmux mouse capture for that session to preserve drag selection UX.
- Clipboard logic uses browser clipboard first, then Electron clipboard fallback.
- PTY events are guarded to avoid sending to destroyed webContents during app shutdown.

## Key User Flows
- `Ctrl+Shift+P`: command palette
- `Ctrl+J`: global switcher (sessions/windows/panes)
- `Ctrl+K`: focus session search
- `Alt+Shift+Left/Right`: previous/next session
- `F2`: rename session
- `Delete`: close session
- `Ctrl+Shift+C/V`: copy/paste
- Drag-select text: auto-copy to clipboard

## Linux Integration
- Launcher script: `~/.local/bin/tmux-chrome`
- Desktop entry: `~/.local/share/applications/tmux-chrome.desktop`
- Hyprland include: `~/.config/hypr/tmux-chrome.conf`
- Default launch hotkey: `Super + Alt + Return`

## Editing Notes For Future Agents
- Keep tmux as backend authority; avoid duplicating terminal state in renderer.
- Prefer additive IPC methods in `main.js` + `preload.js` rather than renderer-only hacks.
- Preserve Linux-focused shortcuts and labels (avoid macOS-only UX text on Linux builds).
- Validate both:
  - runtime behavior (session/switch/copy/paste flows)
  - shutdown behavior (no main-process exceptions on close)
