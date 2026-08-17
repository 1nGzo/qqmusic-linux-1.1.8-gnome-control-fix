# QQMusic compatibility patch

This directory contains the public patch generator for QQMusic Linux 1.1.8.
It does not contain QQMusic binaries, an ASAR archive, or a copy of the
original Webpack bundle.

## Requirements

- QQMusic Linux 1.1.8 installed at `/opt/qqmusic/`
- Node.js
- the `asar` CLI from `@electron/asar` 4.x

Install the CLI separately if needed:

```bash
npm install --global @electron/asar
```

## Install

Run as the normal user:

```bash
./patch/install.sh
```

The script checks the package version and known archive state, stores the
original archive in `$HOME/.local/share/qqmusic-gnome-controls/backups/`,
extracts the user's local archive into a temporary directory, applies the
validated Previous and PlayMode changes to `/349.js`, repacks it, verifies
the generated contents, preserves the source archive's ASAR external-directory
layout, and atomically installs it with the original target ownership and mode.
It never stops QQMusic.

The installer accepts the recorded original archive or the recorded
Previous-only archive. It refuses unknown versions and unknown archive
hashes.

## Restore

```bash
./patch/restore.sh
```

This restores the local original backup, ownership, permissions, and hash.

## Public patch scope

The generator changes only:

- the broken MPRIS `previoustrack` handler to call `playPrev()`;
- the minimal local PlayMode bridge used by the GNOME extension.

It does not modify authentication, tokens, cookies, refresh logic, user
profiles, Inspector/CDP state, or arbitrary application code.
