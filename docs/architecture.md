# Architecture

The project has two intentionally separate control paths:

```text
QQMusic Linux
│
├── Chromium MPRIS
│   ├── Metadata
│   ├── Previous
│   ├── PlayPause
│   └── Next
│
└── PlayMode bridge
    └── Player.setMode()
             │
             ▼
       Unix domain socket
             │
             ▼
GNOME Shell Extension
```

The extension sends Previous, Play/Pause, and Next through standard MPRIS.
Only the Loop button uses the local bridge.

## QQMusic identification

QQMusic's Linux MPRIS name resembles:

```text
org.mpris.MediaPlayer2.chromium.instanceXXXXX
```

The name and Identity value are not sufficient to distinguish QQMusic from
Google Chrome. The extension resolves the MPRIS bus owner to a process ID,
then accepts it only when `/proc/<pid>/exe` resolves to the QQMusic executable
at `/opt/qqmusic/qqmusic`.

This avoids controlling unrelated Chrome MPRIS players. Process IDs and bus
instance identifiers are intentionally not recorded in this repository.

## PlayMode bridge

The bridge listens at:

```text
$XDG_RUNTIME_DIR/qqmusic-playmode.sock
```

The socket is created with mode `0600`. Its newline-delimited JSON commands
are:

```text
GetPlayMode
SetPlayMode { mode: 1..4 }
CyclePlayMode
```

The Loop cycle is:

```text
SEQUENTIAL    2
      ↓
LIST_CYCLE    4
      ↓
SINGLE_CYCLE  3
      ↓
SEQUENTIAL    2
```

Random mode is `1` and remains outside this Loop cycle.

The bridge response contains only command results and renderer/owner process
identifiers. It does not expose arbitrary JavaScript evaluation, login
interfaces, credential data, or general file operations.

## One-shot client lifecycle

The extension does not retain a long-lived play-mode writer or connection.
Each command:

```text
Create Gio.SocketClient
        ↓
Connect to the Unix socket
        ↓
Send one command
        ↓
Read the result
        ↓
Close the connection
```

When QQMusic's MPRIS name appears, `GetPlayMode` is attempted at finite
delays of `0ms`, `300ms`, `700ms`, and `1500ms`. The first successful result
shows the Loop button; if all attempts fail, the button stays hidden. There is
no permanent polling loop.

When QQMusic exits, the extension clears the current mode and hides Loop. A
new MPRIS appearance starts the finite probe again. Opening the top-bar menu
also performs one fresh `GetPlayMode` request.
