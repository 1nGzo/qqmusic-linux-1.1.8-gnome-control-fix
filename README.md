# QQMusic GNOME Controls

An unofficial GNOME Shell extension and compatibility patch for QQMusic
Linux 1.1.8. It provides native-style top-bar media controls and a small
local bridge for QQMusic playback modes.

Validated environment:

- Ubuntu 24.04
- GNOME Shell 46
- Wayland
- QQMusic Linux 1.1.8

Other versions may work, but have not been tested.

## Features

- Track title and artist
- Previous, Play/Pause, and Next
- Sequential playback
- List cycle
- Single-track cycle
- QQMusic-only MPRIS detection
- Chrome MPRIS isolation

QQMusic has a separate Random mode internally. The top-bar Loop button does
not include Random in its cycle and does not present a Shuffle control.

## Why the compatibility patch exists

QQMusic Linux 1.1.8 contains two gaps in its Chromium MPRIS integration.

First, its `previoustrack` MediaSession handler calls the next-track method.
The patch changes that handler to call the existing previous-track method.

Second, QQMusic does not expose MPRIS `LoopStatus` or `Shuffle`, even though
its internal player supports playback modes. The patch adds a restricted
local Unix socket bridge to that player controller.

QQMusic / QQ音乐 is a product of Tencent. This project is unofficial and is
not affiliated with Tencent. No QQMusic application binaries or proprietary
bundles are distributed by this repository.

## Install

### Optional startup compatibility launcher

QQMusic 1.1.8 bundles Electron 8.2.1. On some current Linux graphics stacks,
its GPU subprocess can repeatedly crash until Electron exits with `The display
compositor is frequently crashing`. Installing the optional user-level launcher
passes `--disable-gpu-sandbox`, which is also required by the
[Flathub package](https://github.com/flathub/com.qq.QQmusic/blob/master/com.qq.QQmusic.yml):

```bash
./scripts/install-launcher.sh
```

Open **QQ Music (compatibility mode)** from the application menu afterwards.
The installer validates the Debian package version, creates a distinct desktop
application ID to avoid stale desktop-menu caches, and masks the original menu
entry only for the current user. It does not modify `/opt/qqmusic/` or any
system desktop file.

This workaround weakens isolation for the Electron GPU subprocess. Use it only
when the normal launcher crashes, and remove it after upgrading to a version
that starts without the flag.

### GNOME controls and playback-mode patch

Install the ASAR CLI separately if needed:

```bash
npm install --global @electron/asar
```

From a checkout of this repository:

```bash
./scripts/install-extension.sh
./patch/install.sh
```

The extension installer copies only this project's three extension files to
the user's local GNOME extension directory. The patch installer reads the
user's local QQMusic archive, validates QQMusic 1.1.8 and the known source
patterns, builds a patched archive in a temporary directory, verifies it, and
installs it atomically. It does not stop QQMusic.

Restart QQMusic normally after the patch is installed. If GNOME Wayland does
not hot-load an updated extension module, log out and back in normally; the
installer never logs out automatically.

## Restore and uninstall

Restore the original QQMusic archive from the local backup created by the
patch installer:

```bash
./patch/restore.sh
```

Remove only this extension:

```bash
./scripts/uninstall-extension.sh
```

Remove the optional startup compatibility launcher and restore the original
application-menu entry:

```bash
./scripts/uninstall-launcher.sh
```

Restoring the QQMusic archive does not modify the user's authentication data,
profile, or media history.

## Architecture

See [docs/architecture.md](docs/architecture.md) for the MPRIS and bridge
design. Troubleshooting notes are in
[docs/troubleshooting.md](docs/troubleshooting.md).

## Scope and privacy

This project modifies only the MPRIS Previous handler and the playback-mode
bridge. It does not modify QQMusic authentication, credential data, refresh
behavior, or user profile data. The bridge does not expose arbitrary JavaScript
evaluation, login interfaces, generic file operations, or general-purpose IPC.

Run the read-only repository checks with:

```bash
./scripts/verify.sh
```
