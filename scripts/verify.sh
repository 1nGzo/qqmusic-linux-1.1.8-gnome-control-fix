#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

command -v node >/dev/null || die "node is required"
node --check "$REPO_DIR/extension/extension.js"
node --check "$REPO_DIR/patch/patch-playmode.js"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' \
    "$REPO_DIR/extension/metadata.json"

grep -Fqx -- 'Exec=/opt/qqmusic/qqmusic --disable-gpu-sandbox %U' \
    "$REPO_DIR/launcher/qqmusic-compat.desktop" || die "compatibility launcher command mismatch"
grep -Fqx -- 'Hidden=true' "$REPO_DIR/launcher/qqmusic.desktop" || \
    die "original launcher mask is missing"
grep -Fqx -- 'X-QQMusic-Gnome-Controls-Managed=true' \
    "$REPO_DIR/launcher/qqmusic.desktop" || die "launcher management marker is missing"
grep -Fqx -- 'X-QQMusic-Gnome-Controls-Managed=true' \
    "$REPO_DIR/launcher/qqmusic-compat.desktop" || die "compatibility launcher marker is missing"

if command -v desktop-file-validate >/dev/null; then
    desktop-file-validate "$REPO_DIR"/launcher/*.desktop
else
    printf 'desktop-file-validate not installed; skipped.\n'
fi

[[ "$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).uuid)' "$REPO_DIR/extension/metadata.json")" == \
    "qqmusic-controls@local" ]] || die "extension UUID mismatch"

if find "$REPO_DIR" -path "$REPO_DIR/.git" -prune -o -type f \( -name '*.asar' -o -name '*.asar.*' \) -print -quit | grep -q .; then
    die "repository contains an ASAR artifact"
fi

if grep -RInE --exclude-dir=.git --exclude=.gitignore --exclude=verify.sh \
    '/home/[[:alnum:]_.-]+/' "$REPO_DIR"; then
    die "repository contains a personal absolute home path"
fi

if grep -RInE --exclude-dir=.git --exclude=.gitignore --exclude=verify.sh \
    '(^|[[:space:]])(Cookie:|Authorization:)|document\.cookie|([?&]|^)(access_?token|refresh_?token|session_?id)=' \
    "$REPO_DIR"; then
    die "repository contains credential or session data syntax"
fi

if command -v shellcheck >/dev/null; then
    shellcheck "$REPO_DIR"/patch/*.sh "$REPO_DIR"/scripts/*.sh
else
    printf 'shellcheck not installed; skipped.\n'
fi

printf 'Static verification passed.\n'
