#!/usr/bin/env bash

set -Eeuo pipefail

APP_NAME="Clipboard Manager"
APP_ID="com.user.clipboard-manager"
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="${HOME}/.local/bin"
INSTALL_BIN="${INSTALL_DIR}/clipboard-manager"
TOGGLE_HELPER="${INSTALL_DIR}/clipboard-manager-toggle"
APPLICATIONS_DIR="${HOME}/.local/share/applications"
AUTOSTART_DIR="${HOME}/.config/autostart"
ICON_DIR="${HOME}/.local/share/icons/hicolor/128x128/apps"
ICON_FILE="${ICON_DIR}/clipboard-manager.png"
DATA_DIR="${HOME}/.config/${APP_ID}"
SHORTCUT_PATH="/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/clipboard-manager/"
SHORTCUT_SCHEMA="org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:${SHORTCUT_PATH}"

info() { printf '\n==> %s\n' "$1"; }
fail() { printf 'Error: %s\n' "$1" >&2; exit 1; }

command -v npm >/dev/null 2>&1 || fail "npm is required. Install Node.js/npm and run this script again."
command -v gsettings >/dev/null 2>&1 || fail "gsettings is required (this installer targets GNOME/Ubuntu)."
command -v python3 >/dev/null 2>&1 || fail "python3 is required."

info "Building ${APP_NAME}"
cd "$PROJECT_DIR"
if [[ ! -d node_modules ]]; then
  npm ci
fi
npm run tauri -- build --no-bundle

BUILD_BIN="${PROJECT_DIR}/src-tauri/target/release/clipboard"
[[ -x "$BUILD_BIN" ]] || fail "Build completed, but ${BUILD_BIN} was not created."

info "Installing the application"
mkdir -p "$INSTALL_DIR" "$APPLICATIONS_DIR" "$AUTOSTART_DIR" "$ICON_DIR" "$DATA_DIR"
# Atomic replacement also works when an older installed version is running.
install -m 0755 "$BUILD_BIN" "${INSTALL_BIN}.new"
mv -f "${INSTALL_BIN}.new" "$INSTALL_BIN"
install -m 0644 "${PROJECT_DIR}/src-tauri/icons/128x128.png" "$ICON_FILE"

printf '%s\n' \
  '#!/usr/bin/env python3' \
  'import os' \
  'import socket' \
  'import subprocess' \
  'import time' \
  '' \
  'runtime_dir = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")' \
  'socket_path = os.path.join(runtime_dir, "clipboard-manager.sock")' \
  "app_path = ${INSTALL_BIN@Q}" \
  '' \
  'def toggle():' \
  '    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:' \
  '        client.connect(socket_path)' \
  '        client.sendall(b"toggle")' \
  '' \
  'try:' \
  '    toggle()' \
  'except (FileNotFoundError, ConnectionRefusedError):' \
  '    env = os.environ.copy()' \
  '    env["GDK_BACKEND"] = "x11"' \
  '    subprocess.Popen([app_path, "--silent"], env=env, start_new_session=True,' \
  '                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)' \
  '    for _ in range(30):' \
  '        time.sleep(0.1)' \
  '        try:' \
  '            toggle()' \
  '            break' \
  '        except (FileNotFoundError, ConnectionRefusedError):' \
  '            continue' > "$TOGGLE_HELPER"
chmod 755 "$TOGGLE_HELPER"

# The database is intentionally kept outside the project/build directories.
# Re-running this installer updates only the executable and never removes data.
chmod 700 "$DATA_DIR"

DESKTOP_FILE="${APPLICATIONS_DIR}/clipboard-manager.desktop"
AUTOSTART_FILE="${AUTOSTART_DIR}/clipboard-manager.desktop"

printf '%s\n' \
  '[Desktop Entry]' \
  'Version=1.0' \
  'Type=Application' \
  "Name=${APP_NAME}" \
  'Comment=Search and paste clipboard history' \
  "Exec=/usr/bin/env GDK_BACKEND=x11 ${INSTALL_BIN} --show" \
  'Icon=clipboard-manager' \
  'Terminal=false' \
  'Categories=Utility;' \
  'StartupNotify=false' > "$DESKTOP_FILE"

printf '%s\n' \
  '[Desktop Entry]' \
  'Version=1.0' \
  'Type=Application' \
  "Name=${APP_NAME}" \
  'Comment=Keep clipboard history available in the background' \
  "Exec=/usr/bin/env GDK_BACKEND=x11 ${INSTALL_BIN} --silent" \
  'Icon=clipboard-manager' \
  'Terminal=false' \
  'X-GNOME-Autostart-enabled=true' \
  'StartupNotify=false' > "$AUTOSTART_FILE"

chmod 644 "$DESKTOP_FILE" "$AUTOSTART_FILE"

info "Enabling the background Super+V hotkey"
CURRENT_PATHS="$(gsettings get org.gnome.settings-daemon.plugins.media-keys custom-keybindings)"
UPDATED_PATHS="$(python3 - "$CURRENT_PATHS" <<'PY'
import ast
import subprocess
import sys

raw = sys.argv[1]
paths = [] if raw.strip() == "@as []" else ast.literal_eval(raw)
filtered = []
schema = "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:"

for path in paths:
    binding = subprocess.check_output(
        ["gsettings", "get", schema + path, "binding"], text=True
    ).strip().strip("'").lower()
    # Remove older/conflicting Super+V bindings before installing ours.
    if binding == "<super>v":
        continue
    filtered.append(path)

print(repr(filtered))
PY
)"

FINAL_PATHS="$(python3 - "$UPDATED_PATHS" "$SHORTCUT_PATH" <<'PY'
import ast
import sys

paths = ast.literal_eval(sys.argv[1])
paths.append(sys.argv[2])
print(repr(paths))
PY
)"

gsettings set org.gnome.settings-daemon.plugins.media-keys custom-keybindings "$FINAL_PATHS"
gsettings set "$SHORTCUT_SCHEMA" name "$APP_NAME"
gsettings set "$SHORTCUT_SCHEMA" command "$TOGGLE_HELPER"
gsettings set "$SHORTCUT_SCHEMA" binding '<Super>v'

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPLICATIONS_DIR" >/dev/null 2>&1 || true
fi

# Restart the installed background instance so it always runs the newly built
# binary. Later logins use the autostart file.
RUNNING_PIDS="$(pgrep -f "^${INSTALL_BIN}( |$)" || true)"
if [[ -n "$RUNNING_PIDS" ]]; then
  while read -r pid; do
    kill "$pid" 2>/dev/null || true
  done <<< "$RUNNING_PIDS"
  sleep 0.5
fi
nohup /usr/bin/env GDK_BACKEND=x11 "$INSTALL_BIN" --silent >/dev/null 2>&1 &

info "Setup complete"
printf '%s\n' \
  "Shortcut: Super+V" \
  "Auto-start: enabled for your next login" \
  "Application: ${INSTALL_BIN}" \
  "Persistent data: ${DATA_DIR}/clipboard.db" \
  "Your clipboard database is preserved whenever this script is run again."
