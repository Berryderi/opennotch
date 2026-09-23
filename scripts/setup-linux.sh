#!/usr/bin/env bash
# Sets up jev-launcher on Ubuntu (GNOME). Safe to run more than once.
#   scripts/setup-linux.sh             full setup (asks for your password once, for Electron's sandbox)
#   scripts/setup-linux.sh --no-sudo   skip the sandbox step
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ELECTRON="$REPO/node_modules/electron/dist/electron"
SANDBOX="$REPO/node_modules/electron/dist/chrome-sandbox"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
MEDIA_KEYS="org.gnome.settings-daemon.plugins.media-keys"
BINDING_PATH="/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/jev-launcher/"
MIN_NODE_MAJOR=20

use_sudo=1
for arg in "$@"; do
  case "$arg" in
    --no-sudo) use_sudo=0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }

step "Checking Node.js ($MIN_NODE_MAJOR or newer)"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Ubuntu's own package is too old; install the current LTS with nvm:"
  echo "  https://github.com/nvm-sh/nvm#installing-and-updating   then:  nvm install --lts"
  exit 1
fi
node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$node_major" -lt "$MIN_NODE_MAJOR" ]; then
  echo "Found Node $node_major; need $MIN_NODE_MAJOR or newer (nvm install --lts)."
  exit 1
fi
echo "Node $(node --version)"

step "Installing dependencies and building"
cd "$REPO"
npm ci
npm run build
# Electron 44 downloads its binary on first use, not at install; fetch it now so the paths below exist.
node node_modules/electron/install.js
if [ ! -x "$ELECTRON" ] || [ ! -f "$SANDBOX" ]; then
  echo "Electron's binary is missing from node_modules/electron/dist. Delete node_modules and run this script again."
  exit 1
fi

step "Electron sandbox"
# Ubuntu 24.04's AppArmor blocks the unprivileged namespaces Electron normally sandboxes with, so
# Electron's setuid helper must be owned by root with mode 4755. npm ci reinstalls it, so this
# step runs again on every setup.
if [ "$(stat -c '%U %a' "$SANDBOX")" = "root 4755" ]; then
  echo "Already set up."
elif [ "$use_sudo" -eq 0 ]; then
  echo "Skipped (--no-sudo). If the launcher won't start, run this script again without --no-sudo."
else
  echo "Making chrome-sandbox root-owned and setuid; this asks for your password:"
  sudo chown root:root "$SANDBOX"
  sudo chmod 4755 "$SANDBOX"
fi

step "Keyboard shortcut: Ctrl+Alt+Space"
toggle_command="\"$ELECTRON\" \"$REPO\" --toggle"
if command -v gsettings >/dev/null 2>&1 && gsettings list-schemas | grep -qx "$MEDIA_KEYS"; then
  current="$(gsettings get "$MEDIA_KEYS" custom-keybindings)"
  if [[ "$current" != *"$BINDING_PATH"* ]]; then
    if [[ "$current" == "@as []" || "$current" == "[]" ]]; then
      updated="['$BINDING_PATH']"
    else
      updated="${current%]}, '$BINDING_PATH']"
    fi
    gsettings set "$MEDIA_KEYS" custom-keybindings "$updated"
  fi
  binding="$MEDIA_KEYS.custom-keybinding:$BINDING_PATH"
  # Values are GVariant text, so each string is wrapped in single quotes.
  gsettings set "$binding" name "'Jev Launcher'"
  gsettings set "$binding" command "'$toggle_command'"
  gsettings set "$binding" binding "'<Control><Alt>space'"
  echo "Added under Settings > Keyboard > Custom Shortcuts (your other shortcuts are untouched)."
else
  echo "GNOME's settings aren't available. Bind this command to Ctrl+Alt+Space in your desktop's keyboard settings:"
  echo "  $toggle_command"
fi

step "Start at login"
autostart="$CONFIG_HOME/autostart/jev-launcher.desktop"
mkdir -p "$(dirname "$autostart")"
cat > "$autostart" <<EOF
[Desktop Entry]
Type=Application
Name=Jev Launcher
Comment=Hotkey launcher (Ctrl+Alt+Space)
Exec="$ELECTRON" "$REPO"
X-GNOME-Autostart-enabled=true
EOF
echo "Wrote $autostart (switch it off from the tray icon: Start at login)."

step "TypeSafe API key (for Jev)"
key_file="$CONFIG_HOME/environment.d/typesafe.conf"
if systemctl --user show-environment 2>/dev/null | grep -q '^TYPESAFE_API_KEY='; then
  echo "Already available to desktop apps."
elif [ -f "$key_file" ]; then
  echo "Saved in $key_file; it applies after you log out and back in."
else
  key=""
  read -rsp "Paste your key from console.typesafe.ai (hidden; press Enter to skip): " key || key=""
  echo
  if [ -n "$key" ]; then
    mkdir -p "$(dirname "$key_file")"
    (umask 077 && printf 'TYPESAFE_API_KEY=%s\n' "$key" > "$key_file")
    unset key
    echo "Saved to $key_file (readable only by you). It applies after you log out and back in."
  else
    echo "Skipped. Without a key the launcher uses local name matching only."
  fi
fi

step "Done"
echo "Log out and back in (the launcher then starts by itself), or start it now with:"
echo "  \"$ELECTRON\" \"$REPO\" &"
echo "Then press Ctrl+Alt+Space."
