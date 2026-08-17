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
        this._playMode = null;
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
        this._playMode = null;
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
            playMode: this._playMode,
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
        this._sendPlayModeCommand('CyclePlayMode', {
            onSuccess: mode => this._publishPlayMode(mode),
            onFailure: () => this._clearPlayMode(),
        });
    }

    refreshPlayMode() {
        this._sendPlayModeCommand('GetPlayMode', {
            onSuccess: mode => this._publishPlayMode(mode),
            onFailure: () => this._clearPlayMode(),
        });
    }

    _startPlayModeProbe() {
        const generation = ++this._playModeProbeGeneration;
        const delays = [0, 300, 700, 1500];
        console.log('[QQMusic Controls] play-mode probe start');

        const attempt = index => {
            if (this._stopped || generation !== this._playModeProbeGeneration ||
                this._playMode !== null || index >= delays.length)
                return;

            GLib.timeout_add(GLib.PRIORITY_DEFAULT, delays[index], () => {
                if (this._stopped || generation !== this._playModeProbeGeneration ||
                    this._playMode !== null)
                    return GLib.SOURCE_REMOVE;

                this._sendPlayModeCommand('GetPlayMode', {
                    onSuccess: mode => this._publishPlayMode(mode),
                    onFailure: () => {
                        if (index + 1 < delays.length) {
                            attempt(index + 1);
                            return;
                        }

                        console.log('[QQMusic Controls] GetPlayMode unavailable; hiding Loop');
                        this._clearPlayMode();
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

        this._playMode = mode;
        this._sync();
    }

    _clearPlayMode() {
        if (this._playMode === null)
            return;

        this._playMode = null;
        this._sync();
    }

    _sendPlayModeCommand(method, {onSuccess = null, onFailure = null} = {}) {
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
                const request = new TextEncoder().encode(
                    `${JSON.stringify({method})}\n`);
                writer.write_all(request, cancellable);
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

function controlButton(iconName, tooltip, callback) {
    const button = new St.Button({
        style_class: 'qqmusic-control-button',
        can_focus: true,
        reactive: true,
        track_hover: true,
        child: icon(iconName),
    });
    button.accessible_name = tooltip;
    button.tooltip_text = tooltip;
    button.connect('clicked', callback);
    return button;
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
        this._loopButton = controlButton(
            'media-playlist-repeat-symbolic',
            'Playback mode',
            () => this._activePlayer?.cyclePlayMode());

        this._panelBox.add_child(this._panelIcon);
        this._panelBox.add_child(this._panelTitle);
        this._panelBox.add_child(this._previousButton);
        this._panelBox.add_child(this._playPauseButton);
        this._panelBox.add_child(this._nextButton);
        this._panelBox.add_child(this._loopButton);
        this.add_child(this._panelBox);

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
        this._updatePlayModeButton(state.playMode);
        this._buildMenu();
    }

    _setNoPlayerState() {
        this.visible = DEBUG_ALWAYS_VISIBLE;
        this._panelTitle.text = DEBUG_ALWAYS_VISIBLE ? 'QQMusic ?' : '';
        this._previousButton.visible = false;
        this._playPauseButton.visible = false;
        this._nextButton.visible = false;
        this._loopButton.visible = false;
        this.menu.close();
        this._buildMenu();
    }

    _updatePlayModeButton(mode) {
        const presentation = playModePresentation(mode);
        this._loopButton.visible = presentation !== null;
        if (!presentation)
            return;

        this._loopButton.child = icon(presentation.icon);
        this._loopButton.accessible_name = presentation.label;
        this._loopButton.tooltip_text = presentation.label;
    }

    _buildMenu() {
        this.menu.removeAll();

        if (!this._state)
            return;

        const title = this._state.title || this._state.artist;
        if (title) {
            const infoItem = new PopupMenu.PopupBaseMenuItem({
                reactive: false,
                can_focus: false,
                style_class: 'qqmusic-info-item',
            });
            const infoBox = new St.BoxLayout({ vertical: true });
            infoBox.add_child(new St.Label({
                text: this._state.title || '',
                style_class: 'qqmusic-popup-title',
            }));
            if (this._state.artist) {
                infoBox.add_child(new St.Label({
                    text: this._state.artist,
                    style_class: 'qqmusic-popup-artist',
                }));
            }
            infoItem.add_child(infoBox);
            this.menu.addMenuItem(infoItem);
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        const controlsItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'qqmusic-popup-controls',
        });
        const controlsBox = new St.BoxLayout({ style_class: 'qqmusic-controls-box' });
        controlsItem.add_child(controlsBox);
        controlsBox.add_child(controlButton(
            'media-skip-backward-symbolic',
            'Previous',
            () => this._activePlayer?.previous()));
        controlsBox.add_child(controlButton(
            this._state.status === 'Playing' ?
                'media-playback-pause-symbolic' : 'media-playback-start-symbolic',
            this._state.status === 'Playing' ? 'Pause' : 'Play',
            () => this._activePlayer?.playPause()));
        controlsBox.add_child(controlButton(
            'media-skip-forward-symbolic',
            'Next',
            () => this._activePlayer?.next()));
        const modeButton = controlButton(
            'media-playlist-repeat-symbolic',
            'Playback mode',
            () => this._activePlayer?.cyclePlayMode());
        const presentation = playModePresentation(this._state.playMode);
        modeButton.visible = presentation !== null;
        if (presentation) {
            modeButton.child = icon(presentation.icon);
            modeButton.accessible_name = presentation.label;
            modeButton.tooltip_text = presentation.label;
        }
        controlsBox.add_child(modeButton);

        this.menu.addMenuItem(controlsItem);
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
