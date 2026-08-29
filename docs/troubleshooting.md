# Troubleshooting

These commands are read-only unless explicitly described otherwise.

## Window closes immediately after launch

Run QQMusic from a terminal with logging enabled:

```bash
ELECTRON_ENABLE_LOGGING=1 /opt/qqmusic/qqmusic --enable-logging=stderr
```

If the output reports repeated GPU-process crashes followed by `The display
compositor is frequently crashing`, install the optional compatibility
launcher:

```bash
./scripts/install-launcher.sh
```

This launcher disables only the Electron GPU-process sandbox. It is narrower
than `--no-sandbox`, but still reduces process isolation; see the security note
in the main README.

## Extension not visible

```bash
gnome-extensions info qqmusic-controls@local
```

Look for extension messages and JavaScript errors:

```bash
journalctl -b -o cat /usr/bin/gnome-shell --no-pager \
  | grep -Ei 'qqmusic-controls|QQMusic Controls|JS ERROR|TypeError|ReferenceError'
```

On GNOME Wayland, a normal logout/login may be needed after installing a new
extension module. The installer does not perform that action automatically.

## PlayMode socket

```bash
ls -l "$XDG_RUNTIME_DIR/qqmusic-playmode.sock"
ss -xlpn | grep -F qqmusic-playmode.sock
```

The expected socket mode is `0600`. The bridge is owned by the QQMusic
renderer, while the extension opens short-lived client connections for each
command.

The extension logs connection and result events such as:

```text
[QQMusic Controls] GetPlayMode connect
[QQMusic Controls] GetPlayMode => 2
[QQMusic Controls] CyclePlayMode => 4
```

## Previous behaves like Next

QQMusic Linux 1.1.8 has an original MediaSession mapping bug where
`previoustrack` invokes the next-track behavior. Run the compatibility patch
installer and restart QQMusic normally. The patcher refuses unknown package
versions and source layouts.

## Static repository verification

```bash
./scripts/verify.sh
```

This checks JavaScript syntax, extension metadata, the extension UUID, absence
of ASAR artifacts, and public-repository path/sensitive-data boundaries. If
ShellCheck is installed, the repository scripts are checked with it as well.
