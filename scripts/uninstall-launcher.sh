#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
MANAGED_MARKER="X-QQMusic-Gnome-Controls-Managed=true"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

for name in qqmusic.desktop qqmusic-compat.desktop; do
    target_file="$TARGET_DIR/$name"
    [[ ! -L "$target_file" ]] || die "refusing to remove symlink: $target_file"
    if [[ -e "$target_file" ]]; then
        grep -Fqx -- "$MANAGED_MARKER" "$target_file" 2>/dev/null || \
            die "refusing to remove unmanaged launcher: $target_file"
    fi
done

for name in qqmusic.desktop qqmusic-compat.desktop; do
    target_file="$TARGET_DIR/$name"
    if [[ -e "$target_file" ]]; then
        rm -f -- "$target_file"
    fi
done

if command -v update-desktop-database >/dev/null && [[ -d "$TARGET_DIR" ]]; then
    update-desktop-database "$TARGET_DIR"
fi

printf 'Removed the QQMusic compatibility launcher from %s\n' "$TARGET_DIR"
