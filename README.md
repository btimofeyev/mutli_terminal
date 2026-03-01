# Tmux Chrome

Linux desktop chrome for managing tmux sessions with:

- Left working-directory sidebar with search
- Pin/unpin sessions so important ones stay on top
- One-click close buttons for sessions
- Top window tabs per session
- Embedded terminal pane (xterm + node-pty) attached to tmux
- Reset active window layout to remove accidental split panes
- Directory-scoped session creation (`dirname`, `dirname-2`, ...)
- Workspace presets (save cwd + optional startup command)
- Per-session quick actions (`Start` / `Restart` / `Stop`) with editable command lists
- Global quick switcher across sessions, windows, and panes
- Managed working directories with `Unassigned Sessions` fallback
- Per-directory session launch with automatic `codex` start
- Auto-copy on text selection (`Shift+drag` or mouse-select copies immediately)
- Quick copy/paste (`Ctrl+Shift+C/V`)
- Quick session cycling

## Run

```bash
cd ~/tmux-chrome
npm start
```

## Install (Linux Packaging)

Installs:
- `~/.local/bin/tmux-chrome` launcher wrapper
- `~/.local/share/applications/tmux-chrome.desktop`
- `~/.local/share/icons/hicolor/scalable/apps/tmux-chrome.svg`
- `~/.config/hypr/tmux-chrome.conf` (dedicated Hypr include for hotkey/autostart)

```bash
cd ~/tmux-chrome
./scripts/install-linux.sh
```

Enable autostart on login:

```bash
cd ~/tmux-chrome
./scripts/install-linux.sh --enable-autostart
```

Remove integration:

```bash
cd ~/tmux-chrome
./scripts/uninstall-linux.sh
```

## Key Flows

- `Ctrl + K`: focus session search
- `Ctrl + Shift + P`: open command palette
- `Ctrl + J`: open global switcher (sessions/windows/panes)
- `Alt + Shift + Left/Right`: previous/next session
- `Add Working Directory` action in palette: pick a folder and auto-name from its final path segment
- Directory row actions: create shell session (`+`), create codex session (`C`), remove (`×`)
- Pin button (`★`) beside a session: pin/unpin
- `F2`: rename active session
- `Delete`: kill active session
- Right-click session row: run or edit quick actions for that session

Preset flow:

- Open palette (`Ctrl + Shift + P`)
- Run `Preset: Save Active Workspace`
- Launch from `Preset: <name>`
- Delete from `Delete Preset: <name>`

## Hotkeys (Hypr)

- `Super + Alt + Return`: launch Tmux Chrome
- `Super + Alt + Shift + Return`: launch raw tmux manager terminal
