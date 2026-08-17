#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TARGET="/opt/qqmusic/resources/app.asar"
EXPECTED_VERSION="1.1.8"
ORIGINAL_SHA="dd14cf14b0cecf7d97cf928bee1bb24c7be74b511356fca2237d6a918e89a059"
PREVIOUS_SHA="418e56d552da6f29b2c3eb79d9a97330e14755ca08406850030aa825e94aab36"
PLAYMODE_SHA="2157e8022de0f4ec717c3ca804f92ea8fd36663f8278cf5c81ea2e6a8e511732"
ASAR_BIN="${ASAR_BIN:-asar}"
BACKUP_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/qqmusic-gnome-controls/backups"
BACKUP="$BACKUP_ROOT/app.asar.original"
ORIGINAL_UID="0"
ORIGINAL_GID="0"
ORIGINAL_MODE="664"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

sha256() {
    sha256sum -- "$1" | awk '{print $1}'
}

[[ -f "$TARGET" ]] || die "QQMusic archive not found: $TARGET"
[[ -f "$BACKUP" ]] || die "local original backup is missing: $BACKUP"
command -v sudo >/dev/null || die "sudo is required for the final restore"
command -v node >/dev/null || die "node is required"

version="$(dpkg-query -W -f='${Version}' qqmusic 2>/dev/null || true)"
[[ "$version" == "$EXPECTED_VERSION" ]] || die "QQMusic package version is '$version', expected '$EXPECTED_VERSION'"
[[ "$(sha256 "$BACKUP")" == "$ORIGINAL_SHA" ]] || die "local original backup hash mismatch: $BACKUP"

current_sha="$(sha256 "$TARGET")"
if [[ "$current_sha" == "$ORIGINAL_SHA" ]]; then
    printf 'The original QQMusic archive is already restored.\n'
    exit 0
fi

if [[ "$current_sha" != "$PREVIOUS_SHA" && "$current_sha" != "$PLAYMODE_SHA" ]]; then
    command -v "$ASAR_BIN" >/dev/null || die "asar CLI not found; cannot validate generated patch"
    TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/qqmusic-gnome-controls-restore.XXXXXX")"
    cleanup_tmp() {
        rm -rf -- "$TMP_DIR"
    }
    trap cleanup_tmp EXIT
    "$ASAR_BIN" extract "$TARGET" "$TMP_DIR/extracted"
    node "$SCRIPT_DIR/patch-playmode.js" --check "$TMP_DIR/extracted/349.js" >/dev/null || \
        die "installed archive is not a validated compatibility patch: $current_sha"
    trap - EXIT
    cleanup_tmp
fi

target_dir="$(dirname -- "$TARGET")"
install_tmp="$target_dir/.app.asar.qqmusic-gnome-controls-restore.$$.$RANDOM"
cleanup() {
    if [[ -n "${install_tmp:-}" ]]; then
        sudo rm -f -- "$install_tmp" 2>/dev/null || true
    fi
}
trap cleanup EXIT

sudo install -o "$ORIGINAL_UID" -g "$ORIGINAL_GID" -m "$ORIGINAL_MODE" -- "$BACKUP" "$install_tmp"
sudo mv -f -- "$install_tmp" "$TARGET"
install_tmp=""

restored_sha="$(sha256 "$TARGET")"
[[ "$restored_sha" == "$ORIGINAL_SHA" ]] || die "post-restore SHA256 mismatch: $restored_sha"
restored_owner="$(stat -c '%u:%g' "$TARGET")"
restored_mode="$(stat -c '%a' "$TARGET")"
[[ "$restored_owner" == "$ORIGINAL_UID:$ORIGINAL_GID" ]] || die "post-restore ownership mismatch: $restored_owner"
[[ "$restored_mode" == "$ORIGINAL_MODE" ]] || die "post-restore mode mismatch: $restored_mode"

printf 'Restored original QQMusic archive.\n'
printf 'Target: %s\nSHA256: %s\n' "$TARGET" "$restored_sha"
printf 'Restart QQMusic normally if it was running with the patch.\n'
