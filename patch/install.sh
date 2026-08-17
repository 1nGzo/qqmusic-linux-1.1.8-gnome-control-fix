#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
TARGET="/opt/qqmusic/resources/app.asar"
QQMUSIC_EXECUTABLE="/opt/qqmusic/qqmusic"
EXPECTED_VERSION="1.1.8"
ORIGINAL_SHA="dd14cf14b0cecf7d97cf928bee1bb24c7be74b511356fca2237d6a918e89a059"
PREVIOUS_SHA="418e56d552da6f29b2c3eb79d9a97330e14755ca08406850030aa825e94aab36"
PLAYMODE_SHA="2157e8022de0f4ec717c3ca804f92ea8fd36663f8278cf5c81ea2e6a8e511732"
ASAR_BIN="${ASAR_BIN:-asar}"
BACKUP_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/qqmusic-gnome-controls/backups"
BACKUP="$BACKUP_ROOT/app.asar.original"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

sha256() {
    sha256sum -- "$1" | awk '{print $1}'
}

[[ -f "$TARGET" ]] || die "QQMusic archive not found: $TARGET"
[[ -x "$QQMUSIC_EXECUTABLE" ]] || die "QQMusic executable not found: $QQMUSIC_EXECUTABLE"
command -v "$ASAR_BIN" >/dev/null || die "asar CLI not found; install @electron/asar and retry"
command -v node >/dev/null || die "node is required"

version="$(dpkg-query -W -f='${Version}' qqmusic 2>/dev/null || true)"
[[ "$version" == "$EXPECTED_VERSION" ]] || die "QQMusic package version is '$version', expected '$EXPECTED_VERSION'"

current_sha="$(sha256 "$TARGET")"
if [[ "$current_sha" == "$PLAYMODE_SHA" ]]; then
    printf 'The validated PlayMode patch is already installed.\n'
    exit 0
fi
[[ "$current_sha" == "$ORIGINAL_SHA" || "$current_sha" == "$PREVIOUS_SHA" ]] || \
    die "installed archive is not the recorded QQMusic 1.1.8 original or Previous patch: $current_sha"

if [[ "$current_sha" == "$ORIGINAL_SHA" ]]; then
    mkdir -p -- "$BACKUP_ROOT"
    if [[ -e "$BACKUP" ]]; then
        [[ "$(sha256 "$BACKUP")" == "$ORIGINAL_SHA" ]] || die "local original backup hash mismatch: $BACKUP"
    else
        install -m 0644 -- "$TARGET" "$BACKUP"
    fi
else
    [[ -f "$BACKUP" ]] || die "local original backup is missing: $BACKUP"
    [[ "$(sha256 "$BACKUP")" == "$ORIGINAL_SHA" ]] || die "local original backup hash mismatch: $BACKUP"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/qqmusic-gnome-controls.XXXXXX")"
cleanup() {
    rm -rf -- "$TMP_DIR"
    if [[ -n "${install_tmp:-}" ]]; then
        sudo rm -f -- "$install_tmp" 2>/dev/null || true
    fi
}
trap cleanup EXIT

EXTRACT_DIR="$TMP_DIR/extracted"
OUTPUT_ASAR="$TMP_DIR/app.asar"
VERIFY_DIR="$TMP_DIR/verified"

"$ASAR_BIN" extract "$TARGET" "$EXTRACT_DIR"
SOURCE="$EXTRACT_DIR/349.js"
[[ -f "$SOURCE" ]] || die "QQMusic module 349.js was not found in the archive"

node "$SCRIPT_DIR/patch-playmode.js" --input "$SOURCE" --output "$SOURCE"

mapfile -t unpack_files < <(
    "$ASAR_BIN" list --is-pack "$TARGET" |
        awk '$1 == "unpack" {
            path = $3;
            sub(/^\//, "", path);
            print path;
        }' |
        while IFS= read -r path; do
            [[ -f "$EXTRACT_DIR/$path" ]] && printf '%s\n' "$path"
        done |
        sort -u
)

pack_args=()
if (( ${#unpack_files[@]} > 0 )); then
    unpack_pattern="**/{${unpack_files[*]}}"
    unpack_pattern="${unpack_pattern// /,}"
    pack_args+=(--unpack "$unpack_pattern")
    printf 'Preserving ASAR external files: %s\n' "${#unpack_files[@]}"
fi

"$ASAR_BIN" pack "${pack_args[@]}" "$EXTRACT_DIR" "$OUTPUT_ASAR"

"$ASAR_BIN" extract "$OUTPUT_ASAR" "$VERIFY_DIR"
node "$SCRIPT_DIR/patch-playmode.js" --check "$VERIFY_DIR/349.js"

if [[ -d "$OUTPUT_ASAR.unpacked" ]]; then
    [[ -d "$TARGET.unpacked" ]] || die "target ASAR external directory is missing: $TARGET.unpacked"
    while IFS= read -r -d '' external_file; do
        relative_file="${external_file#"$OUTPUT_ASAR.unpacked/"}"
        [[ -f "$TARGET.unpacked/$relative_file" ]] ||
            die "target ASAR external file is missing: $TARGET.unpacked/$relative_file"
        cmp -s -- "$external_file" "$TARGET.unpacked/$relative_file" ||
            die "target ASAR external file differs: $relative_file"
    done < <(find "$OUTPUT_ASAR.unpacked" -type f -print0)
fi

owner_uid="$(stat -c '%u' "$TARGET")"
owner_gid="$(stat -c '%g' "$TARGET")"
mode="$(stat -c '%a' "$TARGET")"
target_dir="$(dirname -- "$TARGET")"
install_tmp="$target_dir/.app.asar.qqmusic-gnome-controls.$$.$RANDOM"

sudo install -o "$owner_uid" -g "$owner_gid" -m "$mode" -- "$OUTPUT_ASAR" "$install_tmp"
sudo mv -f -- "$install_tmp" "$TARGET"
install_tmp=""

installed_sha="$(sha256 "$TARGET")"
[[ "$installed_sha" == "$PLAYMODE_SHA" ]] || \
    printf 'Installed generated archive with SHA256 %s (tool-version-dependent packing is allowed).\n' "$installed_sha"
installed_owner="$(stat -c '%u:%g' "$TARGET")"
installed_mode="$(stat -c '%a' "$TARGET")"
[[ "$installed_owner" == "$owner_uid:$owner_gid" ]] || die "post-install ownership mismatch: $installed_owner"
[[ "$installed_mode" == "$mode" ]] || die "post-install mode mismatch: $installed_mode"

printf 'Installed QQMusic 1.1.8 compatibility patch.\n'
printf 'Target: %s\nSHA256: %s\n' "$TARGET" "$installed_sha"
printf 'Restart QQMusic normally before testing.\n'
