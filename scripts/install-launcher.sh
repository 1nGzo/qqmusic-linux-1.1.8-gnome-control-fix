#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
SOURCE_DIR="$REPO_DIR/launcher"
TARGET_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
EXPECTED_VERSION="1.1.8"
QQMUSIC_EXECUTABLE="/opt/qqmusic/qqmusic"
MANAGED_MARKER="X-QQMusic-Gnome-Controls-Managed=true"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

command -v dpkg-query >/dev/null || die "dpkg-query is required"
[[ -x "$QQMUSIC_EXECUTABLE" ]] || die "QQMusic executable not found: $QQMUSIC_EXECUTABLE"

version="$(dpkg-query -W -f='${Version}' qqmusic 2>/dev/null || true)"
[[ "$version" == "$EXPECTED_VERSION" ]] || \
    die "expected QQMusic $EXPECTED_VERSION, found ${version:-not installed}"

for name in qqmusic.desktop qqmusic-compat.desktop; do
    source_file="$SOURCE_DIR/$name"
    target_file="$TARGET_DIR/$name"
    [[ -f "$source_file" ]] || die "launcher source is missing: $source_file"
    [[ ! -L "$target_file" ]] || die "refusing to overwrite symlink: $target_file"
    if [[ -e "$target_file" ]]; then
        grep -Fqx -- "$MANAGED_MARKER" "$target_file" 2>/dev/null || \
            die "refusing to overwrite unmanaged launcher: $target_file"
    fi
done

mkdir -p -- "$TARGET_DIR"
install -m 0644 -- "$SOURCE_DIR/qqmusic.desktop" "$TARGET_DIR/qqmusic.desktop"
install -m 0644 -- "$SOURCE_DIR/qqmusic-compat.desktop" "$TARGET_DIR/qqmusic-compat.desktop"

if command -v update-desktop-database >/dev/null; then
    update-desktop-database "$TARGET_DIR"
fi

printf 'Installed QQMusic compatibility launcher in %s\n' "$TARGET_DIR"
printf 'Open "QQ Music (compatibility mode)" from the application menu.\n'
