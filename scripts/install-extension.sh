#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
EXTENSION_ID="qqmusic-controls@local"
SOURCE_DIR="$REPO_DIR/extension"
TARGET_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$EXTENSION_ID"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

for file in extension.js metadata.json stylesheet.css; do
    [[ -f "$SOURCE_DIR/$file" ]] || die "extension source is missing: $SOURCE_DIR/$file"
done

mkdir -p -- "$TARGET_DIR"
install -m 0644 -- "$SOURCE_DIR/extension.js" "$TARGET_DIR/extension.js"
install -m 0644 -- "$SOURCE_DIR/metadata.json" "$TARGET_DIR/metadata.json"
install -m 0644 -- "$SOURCE_DIR/stylesheet.css" "$TARGET_DIR/stylesheet.css"

if ! command -v gnome-extensions >/dev/null; then
    die "gnome-extensions command not found"
fi

gnome-extensions enable "$EXTENSION_ID"
printf 'Installed and enabled %s at %s\n' "$EXTENSION_ID" "$TARGET_DIR"
printf 'On GNOME Wayland, log out and back in if the new module is not hot-loaded.\n'
