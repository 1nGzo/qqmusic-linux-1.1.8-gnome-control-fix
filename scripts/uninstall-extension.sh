#!/usr/bin/env bash
set -euo pipefail

EXTENSION_ID="qqmusic-controls@local"
TARGET_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$EXTENSION_ID"

if command -v gnome-extensions >/dev/null; then
    gnome-extensions disable "$EXTENSION_ID" 2>/dev/null || true
fi

if [[ -d "$TARGET_DIR" ]]; then
    rm -rf -- "$TARGET_DIR"
    printf 'Removed %s\n' "$TARGET_DIR"
else
    printf '%s is not installed\n' "$EXTENSION_ID"
fi
