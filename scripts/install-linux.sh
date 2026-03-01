#!/usr/bin/env bash
set -euo pipefail

APP_NAME="Tmux Chrome"
APP_ID="tmux-chrome"
APP_CATEGORIES="System;Utility;TerminalEmulator;"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
HOME_DIR="${HOME}"

BIN_DIR="${HOME_DIR}/.local/bin"
APP_DIR="${HOME_DIR}/.local/share/applications"
ICON_DIR="${HOME_DIR}/.local/share/icons/hicolor/scalable/apps"
HYPR_DIR="${HOME_DIR}/.config/hypr"

WRAPPER_PATH="${BIN_DIR}/${APP_ID}"
DESKTOP_PATH="${APP_DIR}/${APP_ID}.desktop"
ICON_PATH="${ICON_DIR}/${APP_ID}.svg"
HYPR_INCLUDE_PATH="${HYPR_DIR}/${APP_ID}.conf"
HYPR_MAIN_CONF="${HYPR_DIR}/hyprland.conf"
HYPR_BINDINGS_CONF="${HYPR_DIR}/bindings.conf"

ENABLE_AUTOSTART="0"
if [[ "${1:-}" == "--enable-autostart" ]]; then
  ENABLE_AUTOSTART="1"
fi

mkdir -p "${BIN_DIR}" "${APP_DIR}" "${ICON_DIR}" "${HYPR_DIR}"

cat > "${WRAPPER_PATH}" <<WRAPPER
#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${PROJECT_DIR}"

if command -v electron >/dev/null 2>&1; then
  exec electron "\${APP_DIR}" "\$@"
fi

if [[ -x /usr/bin/electron ]]; then
  exec /usr/bin/electron "\${APP_DIR}" "\$@"
fi

if [[ -x "\${APP_DIR}/node_modules/.bin/electron" ]]; then
  exec "\${APP_DIR}/node_modules/.bin/electron" "\${APP_DIR}" "\$@"
fi

echo "Could not find Electron runtime. Install electron or run npm install in \${APP_DIR}." >&2
exit 1
WRAPPER
chmod +x "${WRAPPER_PATH}"

install -m 0644 "${PROJECT_DIR}/assets/${APP_ID}.svg" "${ICON_PATH}"

cat > "${DESKTOP_PATH}" <<DESKTOP
[Desktop Entry]
Type=Application
Version=1.0
Name=${APP_NAME}
Comment=Manage tmux sessions in a desktop UI
Exec=${WRAPPER_PATH} %U
Icon=${APP_ID}
Terminal=false
Categories=${APP_CATEGORIES}
StartupNotify=true
StartupWMClass=Tmux Chrome
Keywords=tmux;terminal;workspace;
DESKTOP
chmod 0644 "${DESKTOP_PATH}"

AUTOSTART_LINE="# exec-once = uwsm app -- ${WRAPPER_PATH}"
if [[ "${ENABLE_AUTOSTART}" == "1" ]]; then
  AUTOSTART_LINE="exec-once = uwsm app -- ${WRAPPER_PATH}"
fi

cat > "${HYPR_INCLUDE_PATH}" <<HYPR
# Managed by ${APP_ID} installer.
# Re-run scripts/install-linux.sh to refresh this file.

bindd = SUPER ALT, RETURN, ${APP_NAME}, exec, uwsm app -- ${WRAPPER_PATH}
${AUTOSTART_LINE}
HYPR
chmod 0644 "${HYPR_INCLUDE_PATH}"

if [[ -f "${HYPR_MAIN_CONF}" ]] && ! grep -Fq "source = \$HOME/.config/hypr/${APP_ID}.conf" "${HYPR_MAIN_CONF}"; then
  printf "\n# ${APP_NAME}\nsource = \$HOME/.config/hypr/${APP_ID}.conf\n" >> "${HYPR_MAIN_CONF}"
fi

if [[ -f "${HYPR_BINDINGS_CONF}" ]]; then
  sed -i '/bindd = SUPER ALT, RETURN, Tmux Chrome, exec, uwsm app -- .*tmux-chrome/d' "${HYPR_BINDINGS_CONF}"
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APP_DIR}" >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t "${HOME_DIR}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

if command -v hyprctl >/dev/null 2>&1 && [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]]; then
  hyprctl reload >/dev/null 2>&1 || true
fi

echo "Installed ${APP_NAME}:"
echo "  Launcher : ${DESKTOP_PATH}"
echo "  Icon     : ${ICON_PATH}"
echo "  Wrapper  : ${WRAPPER_PATH}"
echo "  Hypr cfg : ${HYPR_INCLUDE_PATH}"
echo
if [[ "${ENABLE_AUTOSTART}" == "1" ]]; then
  echo "Autostart is enabled in ${HYPR_INCLUDE_PATH}."
else
  echo "Autostart is disabled by default. Re-run with --enable-autostart to enable it."
fi
