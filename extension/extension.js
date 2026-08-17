import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const DBUS = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_ROOT = 'org.mpris.MediaPlayer2';
const MPRIS_PLAYER = 'org.mpris.MediaPlayer2.Player';
const QQMUSIC_EXECUTABLE = '/opt/qqmusic/qqmusic';
const DEBUG_ALWAYS_VISIBLE = false;
const PLAY_MODE = Object.freeze({
    RANDOM: 1,
    SEQUENTIAL: 2,
    SINGLE_CYCLE: 3,
    LIST_CYCLE: 4,
});
const PLAY_MODE_SOCKET = GLib.build_filenamev([
    GLib.get_user_runtime_dir(),
    'qqmusic-playmode.sock',
]);

function playModePresentation(mode) {
    switch (mode) {
    case PLAY_MODE.SEQUENTIAL:
        return {
            icon: 'media-playlist-no-repeat-symbolic',
            label: '顺序播放（不循环）',
        };
    case PLAY_MODE.LIST_CYCLE:
        return {
            icon: 'media-playlist-repeat-symbolic',
            label: '列表循环',
        };
    case PLAY_MODE.SINGLE_CYCLE:
        return {
            icon: 'media-playlist-repeat-song-symbolic',
            label: '单曲循环',
        };
    case PLAY_MODE.RANDOM:
        return {
            icon: 'media-playlist-shuffle-symbolic',
            label: '随机播放',
        };
    default:
        return null;
    }
}

function playModeName(mode) {
    switch (mode) {
    case PLAY_MODE.RANDOM:
        return 'RANDOM';
    case PLAY_MODE.SEQUENTIAL:
        return 'SEQUENTIAL';
    case PLAY_MODE.SINGLE_CYCLE:
        return 'SINGLE_CYCLE';
    case PLAY_MODE.LIST_CYCLE:
        return 'LIST_CYCLE';
    default:
        return 'UNKNOWN';
    }
}

function loopModePresentation(mode) {
    switch (mode) {
    case PLAY_MODE.SEQUENTIAL:
        return {
            icon: 'media-playlist-no-repeat-symbolic',
            label: '顺序播放（不循环）',
        };
    case PLAY_MODE.RANDOM:
        return {
            icon: 'media-playlist-no-repeat-symbolic',
            label: '随机播放（不循环）',
        };
    case PLAY_MODE.LIST_CYCLE:
        return {
            icon: 'media-playlist-repeat-symbolic',
            label: '列表循环',
        };
    case PLAY_MODE.SINGLE_CYCLE:
        return {
            icon: 'media-playlist-repeat-song-symbolic',
            label: '单曲循环',
        };
    default:
        return null;
    }
}

function unpack(value) {
    if (value === null || value === undefined)
        return value;

    try {
        return value instanceof GLib.Variant ? value.deep_unpack() : value;
    } catch (_error) {
        return undefined;
    }
}

function textValue(value) {
    value = unpack(value);

    if (typeof value === 'string')
        return value.trim();

    if (Array.isArray(value))
        return value.map(item => textValue(item)).filter(Boolean).join(', ');

    return '';
}

function metadataValue(metadata, key) {
    if (!metadata || typeof metadata !== 'object')
        return '';

    return textValue(metadata[key]);
}

function inspectMprisBus(busName) {
    const details = {
        busName,
        owner: '',
        pid: 0,
        executable: '',
        accepted: false,
    };

    try {
        const ownerResult = Gio.DBus.session.call_sync(
            DBUS,
            DBUS_PATH,
            DBUS,
            'GetNameOwner',
            new GLib.Variant('(s)', [busName]),
            new GLib.VariantType('(s)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null);
        [details.owner] = ownerResult.deep_unpack();

        const pidResult = Gio.DBus.session.call_sync(
            DBUS,
            DBUS_PATH,
            DBUS,
            'GetConnectionUnixProcessID',
            new GLib.Variant('(s)', [details.owner]),
            new GLib.VariantType('(u)'),
            Gio.DBusCallFlags.NONE,
            1000,
            null);
        [details.pid] = pidResult.deep_unpack();

        const procExe = Gio.File.new_for_path(`/proc/${details.pid}/exe`);
        const info = procExe.query_info(
            'standard::symlink-target',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null);
        details.executable = info.get_symlink_target() ?? '';
        details.accepted = details.executable === QQMUSIC_EXECUTABLE ||
            details.executable.endsWith('/qqmusic');
    } catch (error) {
        console.error(`[QQMusic Controls] MPRIS inspect failed for ${busName}: ${error.message}`);
    }

    console.log(`[QQMusic Controls] MPRIS bus=${details.busName} ` +
        `owner=${details.owner || '-'} pid=${details.pid || '-'} ` +
        `exe=${details.executable || '-'} accepted=${details.accepted}`);
    return details;
}

class MprisPlayer {
    constructor(busName, pid, changedCallback) {
        this.busName = busName;
        this._pid = pid;
        this._changedCallback = changedCallback;
        this._rootProxy = null;
        this._playerProxy = null;
        this._currentPlayMode = null;
        this._lastNonRandomMode = null;
        this._bridgeAvailable = false;
        this._playModeProbeGeneration = 0;
        this._stopped = false;
        this._state = {
            title: '',
            artist: '',
            status: 'Stopped',
            canPlay: false,
            canPause: false,
            canNext: false,
            canPrevious: false,
            identity: '',
            playMode: null,
            playModeBridgeAvailable: false,
        };
    }

    start() {
        this._stopped = false;
        try {
            this._rootProxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.NONE,
                null,
                this.busName,
                MPRIS_PATH,
                MPRIS_ROOT,
                null);
            this._playerProxy = Gio.DBusProxy.new_for_bus_sync(
                Gio.BusType.SESSION,
                Gio.DBusProxyFlags.NONE,
                null,
                this.busName,
                MPRIS_PATH,
                MPRIS_PLAYER,
                null);

            this._rootProxy.connect('g-properties-changed', () => this._sync());
            this._playerProxy.connect('g-properties-changed', () => this._sync());
            this._startPlayModeProbe();
            this._sync();
            return true;
        } catch (error) {
            console.error(`[QQMusic Controls] Could not connect to ${this.busName}: ${error.message}`);
            this.stop();
            return false;
        }
    }

    stop() {
        this._stopped = true;
        this._playModeProbeGeneration += 1;
        this._currentPlayMode = null;
        this._lastNonRandomMode = null;
        this._bridgeAvailable = false;
        this._rootProxy = null;
        this._playerProxy = null;
    }

    _property(proxy, name) {
        if (!proxy)
            return undefined;

        try {
            return unpack(proxy.get_cached_property(name));
        } catch (_error) {
            return undefined;
        }
    }

    _sync() {
        const metadata = this._property(this._playerProxy, 'Metadata');
        const status = textValue(this._property(this._playerProxy, 'PlaybackStatus'));

        this._state = {
            title: metadataValue(metadata, 'xesam:title'),
            artist: metadataValue(metadata, 'xesam:artist'),
            status: status || 'Stopped',
            canPlay: this._property(this._playerProxy, 'CanPlay') === true,
            canPause: this._property(this._playerProxy, 'CanPause') === true,
            canNext: this._property(this._playerProxy, 'CanGoNext') === true,
            canPrevious: this._property(this._playerProxy, 'CanGoPrevious') === true,
            identity: textValue(this._property(this._rootProxy, 'Identity')),
            playMode: this._currentPlayMode,
            playModeBridgeAvailable: this._bridgeAvailable,
        };

        this._changedCallback(this);
    }

    snapshot() {
        return {
            busName: this.busName,
            ...this._state,
        };
    }

    _call(method) {
        if (!this._playerProxy)
            return;

        this._playerProxy.call(
            method,
            null,
            Gio.DBusCallFlags.NONE,
            1000,
            null,
            (proxy, result) => {
                try {
                    proxy.call_finish(result);
                } catch (error) {
                    console.error(`[QQMusic Controls] MPRIS ${method} failed: ${error.message}`);
                }
            });
    }

    playPause() {
        this._call('PlayPause');
    }

    next() {
        this._call('Next');
    }

    previous() {
        this._call('Previous');
    }

    cyclePlayMode() {
        if (this._currentPlayMode === PLAY_MODE.RANDOM) {
            this.setPlayMode(this._lastNonRandomMode ?? PLAY_MODE.LIST_CYCLE);
            return;
        }

        this._sendPlayModeCommand('CyclePlayMode', {
            onSuccess: mode => this._publishPlayMode(mode),
            onFailure: () => this._markBridgeUnavailable(),
        });
    }

    toggleRandomMode() {
        if (this._currentPlayMode === null)
            return;

        const mode = this._currentPlayMode === PLAY_MODE.RANDOM ?
            this._lastNonRandomMode ?? PLAY_MODE.LIST_CYCLE : PLAY_MODE.RANDOM;
        this.setPlayMode(mode);
    }

    setPlayMode(mode) {
        if (!Number.isInteger(mode) || !playModePresentation(mode))
            return;

        this._sendPlayModeCommand('SetPlayMode', {
            request: {mode},
            onSuccess: () => {
                this._markBridgeAvailable();
                this.refreshPlayMode();
            },
            onFailure: () => this._markBridgeUnavailable(),
        });
    }

    refreshPlayMode() {
        this._sendPlayModeCommand('GetPlayMode', {
            onSuccess: mode => this._publishPlayMode(mode),
            onFailure: () => this._markBridgeUnavailable(),
        });
    }

    _startPlayModeProbe() {
        const generation = ++this._playModeProbeGeneration;
        const delays = [0, 300, 700, 1500];
        console.log('[QQMusic Controls] play-mode probe start');

        const attempt = index => {
            if (this._stopped || generation !== this._playModeProbeGeneration ||
                this._currentPlayMode !== null || index >= delays.length)
                return;

            GLib.timeout_add(GLib.PRIORITY_DEFAULT, delays[index], () => {
                if (this._stopped || generation !== this._playModeProbeGeneration ||
                    this._currentPlayMode !== null)
                    return GLib.SOURCE_REMOVE;

                this._sendPlayModeCommand('GetPlayMode', {
                    onSuccess: mode => this._publishPlayMode(mode),
                    onFailure: () => {
                        if (index + 1 < delays.length) {
                            attempt(index + 1);
                            return;
                        }

                        console.log('[QQMusic Controls] GetPlayMode unavailable; hiding Loop and Shuffle');
                        this._markBridgeUnavailable();
                    },
                });
                return GLib.SOURCE_REMOVE;
            });
        };

        attempt(0);
    }

    _publishPlayMode(mode) {
        if (this._stopped || !Number.isInteger(mode) || !playModePresentation(mode))
            return;

        if (this._currentPlayMode !== mode)
            console.log(`[QQMusic Controls] playmode = ${playModeName(mode)}`);

        if (mode !== PLAY_MODE.RANDOM && this._lastNonRandomMode !== mode) {
            this._lastNonRandomMode = mode;
            console.log(`[QQMusic Controls] last non-random = ${playModeName(mode)}`);
        }
        this._bridgeAvailable = true;
        this._currentPlayMode = mode;
        this._sync();
    }

    _markBridgeAvailable() {
        if (this._bridgeAvailable)
            return;

        this._bridgeAvailable = true;
        this._sync();
    }

    _markBridgeUnavailable() {
        if (!this._bridgeAvailable && this._currentPlayMode === null)
            return;

        this._bridgeAvailable = false;
        this._currentPlayMode = null;
        this._sync();
    }

    _sendPlayModeCommand(method, {
        request = {},
        onSuccess = null,
        onFailure = null,
    } = {}) {
        if (this._stopped)
            return;

        console.log(`[QQMusic Controls] ${method} connect`);
        const client = new Gio.SocketClient();
        const cancellable = new Gio.Cancellable();
        const address = Gio.UnixSocketAddress.new(PLAY_MODE_SOCKET);
        let connection = null;
        let timeoutId = 0;
        let settled = false;

        const finish = (success, value) => {
            if (settled)
                return;
            settled = true;

            if (timeoutId) {
                GLib.source_remove(timeoutId);
                timeoutId = 0;
            }

            try {
                connection?.close(null);
            } catch (_error) {
                // The peer may already have closed the local socket.
            }

            if (success) {
                console.log(`[QQMusic Controls] ${method} => ${value}`);
                onSuccess?.(value);
            } else {
                console.log(`[QQMusic Controls] ${method} failed: ${value}`);
                onFailure?.(value);
            }
        };

        const readResponse = reader => {
            reader.read_line_async(GLib.PRIORITY_DEFAULT, cancellable,
                (stream, result) => {
                    if (settled)
                        return;

                    try {
                        const [line] = stream.read_line_finish(result);
                        if (!line) {
                            finish(false, 'connection_closed_before_response');
                            return;
                        }

                        const message = JSON.parse(new TextDecoder().decode(line));
                        if (message.ok === false) {
                            finish(false, message.error || 'request_failed');
                            return;
                        }

                        if (message.ok === true) {
                            if (message.ownerPid !== this._pid ||
                                !Number.isInteger(message.mode) ||
                                !playModePresentation(message.mode)) {
                                finish(false, 'invalid_bridge_response');
                                return;
                            }
                            finish(true, message.mode);
                            return;
                        }

                        readResponse(reader);
                    } catch (error) {
                        finish(false, error.message);
                    }
                });
        };

        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            timeoutId = 0;
            cancellable.cancel();
            finish(false, 'request_timeout');
            return GLib.SOURCE_REMOVE;
        });

        client.connect_async(address, cancellable, (source, result) => {
            if (settled)
                return;

            try {
                connection = source.connect_finish(result);
                const reader = Gio.DataInputStream.new(connection.get_input_stream());
                const writer = connection.get_output_stream();
                const encodedRequest = new TextEncoder().encode(
                    `${JSON.stringify({method, ...request})}\n`);
                writer.write_all(encodedRequest, cancellable);
                readResponse(reader);
            } catch (error) {
                finish(false, error.message);
            }
        });
    }
}

class MprisManager {
    constructor(changedCallback) {
        this._changedCallback = changedCallback;
        this._players = new Map();
        this._checking = new Set();
        this._sequence = 0;
        this._nameOwnerSignal = 0;
        this._stopped = false;
    }

    start() {
        this._stopped = false;
        this._nameOwnerSignal = Gio.DBus.session.signal_subscribe(
            DBUS,
            DBUS,
            'NameOwnerChanged',
            DBUS_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_connection, _sender, _path, _interface, _signal, parameters) => {
                const [name, _oldOwner, newOwner] = parameters.deep_unpack();
                if (!name.startsWith(MPRIS_PREFIX))
                    return;

                if (newOwner) {
                    console.log(`[QQMusic Controls] MPRIS bus appeared: ${name} owner=${newOwner}`);
                    this._consider(name);
                } else {
                    console.log(`[QQMusic Controls] MPRIS bus disappeared: ${name}`);
                    this._remove(name);
                }
            });

        this._discoverExistingPlayers();
    }

    stop() {
        this._stopped = true;

        if (this._nameOwnerSignal) {
            Gio.DBus.session.signal_unsubscribe(this._nameOwnerSignal);
            this._nameOwnerSignal = 0;
        }

        for (const busName of this._players.keys())
            this._remove(busName, false);

        this._checking.clear();
        this._notify();
    }

    _discoverExistingPlayers() {
        try {
            const result = Gio.DBus.session.call_sync(
                DBUS,
                DBUS_PATH,
                DBUS,
                'ListNames',
                null,
                new GLib.VariantType('(as)'),
                Gio.DBusCallFlags.NONE,
                1000,
                null);
            const [names] = result.deep_unpack();
            for (const name of names) {
                if (name.startsWith(MPRIS_PREFIX)) {
                    console.log(`[QQMusic Controls] MPRIS bus existing: ${name}`);
                    this._consider(name);
                }
            }
        } catch (error) {
            console.error(`[QQMusic Controls] Could not list MPRIS players: ${error.message}`);
        }
    }

    _consider(busName) {
        if (this._stopped || this._checking.has(busName))
            return;

        this._checking.add(busName);
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._checking.delete(busName);

            if (this._stopped)
                return GLib.SOURCE_REMOVE;

            const details = inspectMprisBus(busName);
            if (details.accepted) {
                this._remove(busName, false);
                const player = new MprisPlayer(busName, details.pid, changedPlayer => {
                    if (this._players.get(busName) === changedPlayer)
                        this._notify();
                });

                if (player.start()) {
                    console.log(`[QQMusic Controls] QQMusic found: ${busName}`);
                    player.sequence = ++this._sequence;
                    this._players.set(busName, player);
                    this._notify();
                }
            }

            return GLib.SOURCE_REMOVE;
        });
    }

    _remove(busName, notify = true) {
        const player = this._players.get(busName);
        if (!player)
            return;

        player.stop();
        this._players.delete(busName);
        if (notify)
            this._notify();
    }

    _activePlayer() {
        const players = [...this._players.values()];
        players.sort((left, right) => {
            const leftPlaying = left.snapshot().status === 'Playing';
            const rightPlaying = right.snapshot().status === 'Playing';
            if (leftPlaying !== rightPlaying)
                return rightPlaying - leftPlaying;
            return right.sequence - left.sequence;
        });
        return players[0] ?? null;
    }

    _notify() {
        const player = this._activePlayer();
        this._changedCallback(player ? player.snapshot() : null, player);
    }
}

function icon(name) {
    return new St.Icon({
        icon_name: name,
        style_class: 'system-status-icon',
    });
}

function controlButton(iconActor, tooltip, callback) {
    const button = new St.Button({
        style_class: 'qqmusic-control-button',
        can_focus: true,
        reactive: true,
        track_hover: true,
        child: typeof iconActor === 'string' ? icon(iconActor) : iconActor,
    });
    button.accessible_name = tooltip;
    button.tooltip_text = tooltip;
    button.connect('clicked', callback);
    return button;
}

const ACTIVE_OPACITY = 255;
const INACTIVE_OPACITY = 128;

function logPlayModeUIState(mode, loopButton, shuffleButton, loopIcon, shuffleIcon) {
    console.log(`[QQMusic Controls] actor-state mode=${mode} ` +
        `loop.visible=${loopButton.visible} loop.reactive=${loopButton.reactive} ` +
        `loop.opacity=${loopIcon.opacity} ` +
        `shuffle.visible=${shuffleButton.visible} shuffle.reactive=${shuffleButton.reactive} ` +
        `shuffle.opacity=${shuffleIcon.opacity}`);
}

const QQMusicIndicator = GObject.registerClass(
class QQMusicIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'QQMusic Controls', false);

        this._activePlayer = null;
        this._state = null;

        this._panelBox = new St.BoxLayout({
            style_class: 'qqmusic-panel-box',
        });
        this._panelIcon = icon('audio-x-generic-symbolic');
        this._panelTitle = new St.Label({
            style_class: 'qqmusic-panel-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelTitle.clutter_text.single_line_mode = true;
        this._panelTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this._previousButton = controlButton(
            'media-skip-backward-symbolic',
            'Previous',
            () => this._activePlayer?.previous());
        this._playPauseButton = controlButton(
            'media-playback-start-symbolic',
            'Play',
            () => this._activePlayer?.playPause());
        this._nextButton = controlButton(
            'media-skip-forward-symbolic',
            'Next',
            () => this._activePlayer?.next());
        this._loopIcon = icon('media-playlist-repeat-symbolic');
        this._loopButton = controlButton(
            this._loopIcon,
            'Playback mode',
            () => this._activePlayer?.cyclePlayMode());
        this._shuffleIcon = icon('media-playlist-shuffle-symbolic');
        this._shuffleButton = controlButton(
            this._shuffleIcon,
            '随机播放',
            () => this._activePlayer?.toggleRandomMode());

        this._panelBox.add_child(this._panelIcon);
        this._panelBox.add_child(this._panelTitle);
        this._panelBox.add_child(this._previousButton);
        this._panelBox.add_child(this._playPauseButton);
        this._panelBox.add_child(this._nextButton);
        this._panelBox.add_child(this._loopButton);
        this._panelBox.add_child(this._shuffleButton);
        this.add_child(this._panelBox);

        this._menuBuilt = false;
        this._menuInfoItem = null;
        this._menuInfoTitle = null;
        this._menuInfoArtist = null;
        this._menuSeparator = null;
        this._menuControlsItem = null;
        this._menuPreviousButton = null;
        this._menuPlayPauseButton = null;
        this._menuNextButton = null;
        this._menuLoopButton = null;
        this._menuShuffleButton = null;
        this._menuLoopIcon = null;
        this._menuShuffleIcon = null;
        this._lastPlayModeUIKey = '';

        this._buildMenu();
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._activePlayer?.refreshPlayMode();
        });
        this._setNoPlayerState();
    }

    setPlayer(player, state) {
        this._activePlayer = player;
        this._state = state;

        if (!player || !state) {
            this._setNoPlayerState();
            return;
        }

        this.visible = true;

        this._panelTitle.text = state.title || state.artist || '';
        this._previousButton.visible = state.canPrevious;
        this._nextButton.visible = state.canNext;
        this._playPauseButton.visible = state.canPlay || state.canPause;

        const playing = state.status === 'Playing';
        this._playPauseButton.child = icon(
            playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        this._playPauseButton.accessible_name = playing ? 'Pause' : 'Play';
        this._playPauseButton.tooltip_text = playing ? 'Pause' : 'Play';
        this._updatePlayModeUI(
            state.playMode,
            state.playModeBridgeAvailable);
        this._buildMenu();
    }

    _setNoPlayerState() {
        this.visible = DEBUG_ALWAYS_VISIBLE;
        this._panelTitle.text = DEBUG_ALWAYS_VISIBLE ? 'QQMusic ?' : '';
        this._previousButton.visible = false;
        this._playPauseButton.visible = false;
        this._nextButton.visible = false;
        this._updatePlayModeUI(null, false);
        this.menu.close();
        this._buildMenu();
    }

    _updatePlayModeUI(
        mode,
        bridgeAvailable,
        loopButton = this._loopButton,
        shuffleButton = this._shuffleButton) {
        const controlsVisible = bridgeAvailable === true;
        const validMode = playModePresentation(mode) ? mode : PLAY_MODE.SEQUENTIAL;
        const loopIcon = loopButton === this._loopButton ?
            this._loopIcon : this._menuLoopIcon;
        const shuffleIcon = shuffleButton === this._shuffleButton ?
            this._shuffleIcon : this._menuShuffleIcon;
        loopButton.visible = controlsVisible;
        loopButton.reactive = controlsVisible;
        shuffleButton.visible = controlsVisible;
        shuffleButton.reactive = controlsVisible;

        const effectiveLoopPresentation = loopModePresentation(validMode);
        if (effectiveLoopPresentation) {
            loopIcon.icon_name = effectiveLoopPresentation.icon;
            loopButton.accessible_name = effectiveLoopPresentation.label;
            loopButton.tooltip_text = effectiveLoopPresentation.label;
        }

        loopIcon.opacity = ACTIVE_OPACITY;
        shuffleIcon.opacity = ACTIVE_OPACITY;
        if (validMode === PLAY_MODE.RANDOM)
            loopIcon.opacity = INACTIVE_OPACITY;
        else if (validMode === PLAY_MODE.SEQUENTIAL ||
            validMode === PLAY_MODE.SINGLE_CYCLE ||
            validMode === PLAY_MODE.LIST_CYCLE)
            shuffleIcon.opacity = INACTIVE_OPACITY;
        const randomMode = controlsVisible && validMode === PLAY_MODE.RANDOM;
        shuffleButton.accessible_name = randomMode ?
            '随机播放（已启用）' : '随机播放';
        shuffleButton.tooltip_text = shuffleButton.accessible_name;

        logPlayModeUIState(validMode, loopButton, shuffleButton, loopIcon, shuffleIcon);

        const uiKey = `${controlsVisible}:${validMode}`;
        if (this._lastPlayModeUIKey === uiKey)
            return;

        this._lastPlayModeUIKey = uiKey;
        console.log(`[QQMusic Controls] playmode=${playModeName(validMode)}`);
        console.log(`[QQMusic Controls] loop visible=${controlsVisible}`);
        console.log(`[QQMusic Controls] shuffle visible=${controlsVisible}`);
    }

    _buildMenu() {
        if (!this._menuBuilt) {
            this.menu.removeAll();

            this._menuInfoItem = new PopupMenu.PopupBaseMenuItem({
                reactive: false,
                can_focus: false,
                style_class: 'qqmusic-info-item',
            });
            const infoBox = new St.BoxLayout({ vertical: true });
            this._menuInfoTitle = new St.Label({
                style_class: 'qqmusic-popup-title',
                text: '',
            });
            this._menuInfoArtist = new St.Label({
                style_class: 'qqmusic-popup-artist',
                text: '',
            });
            infoBox.add_child(this._menuInfoTitle);
            infoBox.add_child(this._menuInfoArtist);
            this._menuInfoItem.add_child(infoBox);
            this._menuSeparator = new PopupMenu.PopupSeparatorMenuItem();

            this._menuControlsItem = new PopupMenu.PopupBaseMenuItem({
                reactive: false,
                can_focus: false,
                style_class: 'qqmusic-popup-controls',
            });
            const controlsBox = new St.BoxLayout({ style_class: 'qqmusic-controls-box' });
            this._menuControlsItem.add_child(controlsBox);
            this._menuPreviousButton = controlButton(
                'media-skip-backward-symbolic',
                'Previous',
                () => this._activePlayer?.previous());
            this._menuPlayPauseButton = controlButton(
                'media-playback-start-symbolic',
                'Play',
                () => this._activePlayer?.playPause());
            this._menuNextButton = controlButton(
                'media-skip-forward-symbolic',
                'Next',
                () => this._activePlayer?.next());
            this._menuLoopIcon = icon('media-playlist-repeat-symbolic');
            this._menuLoopButton = controlButton(
                this._menuLoopIcon,
                'Playback mode',
                () => this._activePlayer?.cyclePlayMode());
            this._menuShuffleIcon = icon('media-playlist-shuffle-symbolic');
            this._menuShuffleButton = controlButton(
                this._menuShuffleIcon,
                '随机播放',
                () => this._activePlayer?.toggleRandomMode());
            controlsBox.add_child(this._menuPreviousButton);
            controlsBox.add_child(this._menuPlayPauseButton);
            controlsBox.add_child(this._menuNextButton);
            controlsBox.add_child(this._menuLoopButton);
            controlsBox.add_child(this._menuShuffleButton);

            this.menu.addMenuItem(this._menuInfoItem);
            this.menu.addMenuItem(this._menuSeparator);
            this.menu.addMenuItem(this._menuControlsItem);
            this._menuBuilt = true;
        }

        this._updateMenu();
    }

    _updateMenu() {
        const state = this._state;
        const hasPlayer = Boolean(this._activePlayer && state);
        const hasInfo = hasPlayer && Boolean(state.title || state.artist);

        this._menuInfoItem.visible = hasInfo;
        this._menuSeparator.visible = hasInfo;
        this._menuControlsItem.visible = hasPlayer;

        if (!hasPlayer) {
            this._updatePlayModeUI(
                null,
                false,
                this._menuLoopButton,
                this._menuShuffleButton);
            return;
        }

        this._menuInfoTitle.text = state.title || '';
        this._menuInfoTitle.visible = Boolean(state.title);
        this._menuInfoArtist.text = state.artist || '';
        this._menuInfoArtist.visible = Boolean(state.artist);

        this._menuPreviousButton.visible = state.canPrevious;
        this._menuNextButton.visible = state.canNext;
        this._menuPlayPauseButton.visible = state.canPlay || state.canPause;
        const playing = state.status === 'Playing';
        this._menuPlayPauseButton.child = icon(
            playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic');
        this._menuPlayPauseButton.accessible_name = playing ? 'Pause' : 'Play';
        this._menuPlayPauseButton.tooltip_text = playing ? 'Pause' : 'Play';
        this._updatePlayModeUI(
            state.playMode,
            state.playModeBridgeAvailable,
            this._menuLoopButton,
            this._menuShuffleButton);
    }
});

export default class QQMusicControlsExtension extends Extension {
    enable() {
        console.log('[QQMusic Controls] enable');
        this._indicator = new QQMusicIndicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
        console.log('[QQMusic Controls] indicator added to panel');
        this._manager = new MprisManager((state, player) =>
            this._indicator?.setPlayer(player, state));
        this._manager.start();
    }

    disable() {
        this._manager?.stop();
        this._manager = null;
        this._indicator?.destroy();
        this._indicator = null;
    }
}
