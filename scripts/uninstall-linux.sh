#!/usr/bin/env bash
set -euo pipefail

APP_ID="tmux-chrome"
HOME_DIR="${HOME}"

WRAPPER_PATH="${HOME_DIR}/.local/bin/${APP_ID}"
DESKTOP_PATH="${HOME_DIR}/.local/share/applications/${APP_ID}.desktop"
ICON_PATH="${HOME_DIR}/.local/share/icons/hicolor/scalable/apps/${APP_ID}.svg"
HYPR_INCLUDE_PATH="${HOME_DIR}/.config/hypr/${APP_ID}.conf"
HYPR_MAIN_CONF="${HOME_DIR}/.config/hypr/hyprland.conf"

rm -f "${WRAPPER_PATH}" "${DESKTOP_PATH}" "${ICON_PATH}" "${HYPR_INCLUDE_PATH}"

if [[ -f "${HYPR_MAIN_CONF}" ]]; then
  sed -i '/^# Tmux Chrome$/d;/^source = \$HOME\/\.config\/hypr\/tmux-chrome\.conf$/d' "${HYPR_MAIN_CONF}"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${HOME_DIR}/.local/share/applications" >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t "${HOME_DIR}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

if command -v hyprctl >/dev/null 2>&1 && [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]]; then
  hyprctl reload >/dev/null 2>&1 || true
fi

echo "Uninstalled Tmux Chrome launcher integration." 
