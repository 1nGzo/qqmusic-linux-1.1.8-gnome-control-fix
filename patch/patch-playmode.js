#!/usr/bin/env node
'use strict';

const fs = require('fs');

const BRIDGE_SOURCE = `
const QQMUSIC_PLAY_MODE_VALUES = new Set([1, 2, 3, 4]);
const QQMUSIC_LOOP_MODE_ORDER = [2, 4, 3];

class QQMusicPlayModeBridge {
  constructor(player) {
    this.player = player;
    this.server = null;
    this.clients = new Set();
    this.socketPath = null;
  }

  start() {
    if (process.platform !== 'linux' || this.server)
      return;

    let net;
    let fsModule;
    try {
      net = require('net');
      fsModule = require('fs');
    } catch (_error) {
      return;
    }

    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const runtimeDir = process.env.XDG_RUNTIME_DIR || \`/run/user/\${uid}\`;
    this.socketPath = \`\${runtimeDir}/qqmusic-playmode.sock\`;

    try {
      const stat = fsModule.lstatSync(this.socketPath);
      if (!stat.isSocket())
        throw new Error('play-mode bridge path is not a socket');
      fsModule.unlinkSync(this.socketPath);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error(\`[QQMusic] play-mode bridge unavailable: \${error.message}\`);
        this.socketPath = null;
        return;
      }
    }

    this.server = net.createServer(socket => this._accept(socket));
    this.server.on('error', error => {
      console.error(\`[QQMusic] play-mode bridge error: \${error.message}\`);
      this.server = null;
    });
    this.server.listen(this.socketPath, () => {
      try {
        fsModule.chmodSync(this.socketPath, 0o600);
      } catch (error) {
        console.error(\`[QQMusic] play-mode bridge permissions failed: \${error.message}\`);
        this.stop();
        return;
      }
      console.log('[QQMusic] play-mode bridge ready');
    });
    process.once('exit', () => this.stop());
  }

  stop() {
    for (const client of this.clients)
      client.destroy();
    this.clients.clear();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    if (this.socketPath) {
      try {
        require('fs').unlinkSync(this.socketPath);
      } catch (_error) {
        // The socket may already be gone during process shutdown.
      }
    }
  }

  notify(mode) {
    if (!QQMUSIC_PLAY_MODE_VALUES.has(mode))
      return;
    this._broadcast({event: 'PlayModeChanged', mode});
  }

  _accept(socket) {
    socket.setEncoding('utf8');
    this.clients.add(socket);
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 8192) {
        this._reply(socket, {ok: false, error: 'request_too_large'});
        socket.destroy();
        return;
      }
      let newline;
      while ((newline = buffer.indexOf('\\n')) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line)
          this._handle(socket, line);
      }
    });
    socket.on('close', () => this.clients.delete(socket));
    socket.on('error', () => this.clients.delete(socket));
    this._reply(socket, {event: 'PlayModeChanged', mode: this.player.mode});
  }

  _handle(socket, line) {
    let request;
    try {
      request = JSON.parse(line);
    } catch (_error) {
      this._reply(socket, {ok: false, error: 'invalid_request'});
      return;
    }

    try {
      if (!request || typeof request.method !== 'string')
        throw new Error('invalid_request');

      if (request.method === 'GetPlayMode') {
        this._reply(socket, {ok: true, mode: this.player.mode});
        return;
      }

      if (request.method === 'SetPlayMode') {
        const mode = request.mode;
        if (!Number.isInteger(mode) || !QQMUSIC_PLAY_MODE_VALUES.has(mode))
          throw new Error('invalid_mode');
        this.player.setMode(mode);
        this._reply(socket, {ok: true, mode: this.player.mode});
        return;
      }

      if (request.method === 'CyclePlayMode') {
        const current = this.player.mode;
        const index = QQMUSIC_LOOP_MODE_ORDER.indexOf(current);
        const next = index === -1 ? QQMUSIC_LOOP_MODE_ORDER[0] :
          QQMUSIC_LOOP_MODE_ORDER[(index + 1) % QQMUSIC_LOOP_MODE_ORDER.length];
        this.player.setMode(next);
        this._reply(socket, {ok: true, mode: this.player.mode});
        return;
      }

      throw new Error('method_not_allowed');
    } catch (error) {
      this._reply(socket, {ok: false, error: error.message === 'invalid_mode' ?
        'invalid_mode' : error.message === 'method_not_allowed' ?
        'method_not_allowed' : 'request_failed'});
    }
  }

  _reply(socket, value) {
    if (!socket.destroyed)
      socket.write(JSON.stringify({...value, pid: process.pid, ownerPid: process.ppid}) + '\\n');
  }

  _broadcast(value) {
    const message = JSON.stringify({...value, pid: process.pid, ownerPid: process.ppid}) + '\\n';
    for (const client of this.clients) {
      if (!client.destroyed)
        client.write(message);
    }
  }
}
`;

const PREVIOUS_BROKEN = String.raw`setActionHandler('previoustrack', () => {\n      this.playNext();\n    });`;
const PREVIOUS_FIXED = String.raw`setActionHandler('previoustrack', () => {\n      this.playPrev();\n    });`;
const CONSTRUCTOR_MARKER = String.raw`this.index = 0;\n    this.getLocalPlayerData();\n    this.bindMediaSessionEvent();`;
const MODE_UPDATE_MARKER = String.raw`    local_database.updateLocalData('mode', {\n      mode\n    });`;
const CLASS_MARKER = 'class Player {';

function fail(message) {
  throw new Error(message);
}

function count(source, marker) {
  return source.split(marker).length - 1;
}

function validateCombined(source) {
  if (count(source, PREVIOUS_BROKEN) !== 0 || count(source, PREVIOUS_FIXED) !== 1)
    fail('Previous handler is not the validated playPrev() form');
  if (count(source, 'class QQMusicPlayModeBridge {') !== 1 ||
      count(source, "request.method === 'GetPlayMode'") !== 1 ||
      count(source, "request.method === 'CyclePlayMode'") !== 1)
    fail('PlayMode bridge markers are missing or duplicated');
  if (!source.includes('this.playModeBridge = new QQMusicPlayModeBridge(this);') ||
      !source.includes('this.playModeBridge.start();') ||
      !source.includes('this.playModeBridge.notify(mode);'))
    fail('PlayMode bridge is not attached to Player');
  return true;
}

function patch(source) {
  if (source.includes('QQMusicPlayModeBridge'))
    fail('input already contains the PlayMode bridge');

  const brokenCount = count(source, PREVIOUS_BROKEN);
  const fixedCount = count(source, PREVIOUS_FIXED);
  if (brokenCount === 1 && fixedCount === 0)
    source = source.replace(PREVIOUS_BROKEN, PREVIOUS_FIXED);
  else if (brokenCount !== 0 || fixedCount !== 1)
    fail('Previous handler pattern is missing or ambiguous');

  if (count(source, CLASS_MARKER) !== 1)
    fail('unexpected Player class marker count');
  if (count(source, CONSTRUCTOR_MARKER) !== 1)
    fail('unexpected Player constructor marker count');
  if (count(source, MODE_UPDATE_MARKER) !== 1)
    fail('unexpected setMode persistence marker count');

  const encodedBridge = JSON.stringify(BRIDGE_SOURCE).slice(1, -1);
  source = source.replace(CLASS_MARKER, `${encodedBridge}\\n${CLASS_MARKER}`);
  source = source.replace(CONSTRUCTOR_MARKER,
    'this.index = 0;\\n    this.playModeBridge = new QQMusicPlayModeBridge(this);\\n' +
    '    this.playModeBridge.start();\\n    this.getLocalPlayerData();\\n' +
    '    this.bindMediaSessionEvent();');
  source = source.replace(MODE_UPDATE_MARKER,
    `${MODE_UPDATE_MARKER}\\n    if (this.playModeBridge)\\n      this.playModeBridge.notify(mode);`);

  validateCombined(source);
  return source;
}

function usage() {
  console.error('Usage: patch-playmode.js --input FILE --output FILE');
  console.error('       patch-playmode.js --check FILE');
  process.exitCode = 2;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') args.check = argv[++i];
    else if (arg === '--input') args.input = argv[++i];
    else if (arg === '--output') args.output = argv[++i];
    else if (arg === '--help') return null;
    else fail(`unknown argument: ${arg}`);
  }
  return args;
}

try {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    usage();
  } else if (args.check) {
    validateCombined(fs.readFileSync(args.check, 'utf8'));
    console.log(`validated ${args.check}`);
  } else if (args.input && args.output) {
    const patched = patch(fs.readFileSync(args.input, 'utf8'));
    fs.writeFileSync(args.output, patched);
    console.log(`patched ${args.output}`);
  } else {
    usage();
  }
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
