'use strict';
/*
 * Sudoku Together server: serves the static site and runs co-op rooms over WebSockets.
 * The server owns each room's game state (including the solution) and validates every move.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const Sudoku = require('./public/sudoku.js');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MAX_PLAYERS = 4;
const COLORS = ['#3d6fe0', '#e0533d', '#1f9d63', '#a447d6'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 2 * 60 * 60 * 1000; // empty rooms are kept 2h so players can come back

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

// ---- static files -----------------------------------------------------------
const server = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch { url = '/'; }
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(PUBLIC, url));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// ---- rooms ------------------------------------------------------------------
const rooms = new Map();

function makeCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 5; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  } while (rooms.has(code));
  return code;
}
const cleanName = n => String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 20) || 'Player';
const cleanId = id => (typeof id === 'string' && /^[a-z0-9_]{4,24}$/i.test(id) ? id : 'p_' + Math.random().toString(36).slice(2, 10));
const cleanDiff = d => (Sudoku.DIFFICULTIES[d] ? d : 'easy');

function playerList(room) {
  return [...room.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color, cell: p.cell, online: p.sockets > 0 }));
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room, msg) {
  const s = JSON.stringify(msg);
  for (const ws of room.sockets) if (ws.readyState === 1) ws.send(s);
}
const pub = room => Sudoku.publicState(room.state, Date.now());

function addPlayer(room, id, name) {
  let p = room.players.get(id);
  if (p) { p.name = name; return p; }
  const online = [...room.players.values()].filter(x => x.sockets > 0);
  if (online.length >= MAX_PLAYERS) return null;
  if (room.players.size >= MAX_PLAYERS) {
    const offline = [...room.players.values()].find(x => x.sockets === 0);
    if (offline) room.players.delete(offline.id);
  }
  const used = new Set([...room.players.values()].map(x => x.color));
  p = { id, name, color: COLORS.find(c => !used.has(c)) || COLORS[0], cell: -1, sockets: 0 };
  room.players.set(id, p);
  return p;
}

function attach(ws, room, p) {
  ws.room = room;
  ws.player = p;
  p.sockets++;
  room.sockets.add(ws);
  room.emptySince = null;
  send(ws, { t: 'joined', code: room.code, you: p.id, state: pub(room), players: playerList(room) });
  broadcast(room, { t: 'presence', id: p.id, name: p.name, joined: true, players: playerList(room) });
}

function leave(ws) {
  const room = ws.room;
  if (!room) return;
  const p = ws.player;
  ws.room = null;
  ws.player = null;
  room.sockets.delete(ws);
  p.sockets = Math.max(0, p.sockets - 1);
  if (p.sockets === 0) p.cell = -1;
  if (room.sockets.size === 0) {
    room.emptySince = Date.now();
    Sudoku.applyAction(room.state, { type: 'pause' }, 'server'); // don't let the clock run in an empty room
  } else {
    broadcast(room, { t: 'presence', id: p.id, name: p.name, joined: false, players: playerList(room) });
  }
}

// ---- websocket protocol -----------------------------------------------------
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    switch (m.t) {
      case 'create': {
        if (ws.room) leave(ws);
        const room = {
          code: makeCode(),
          state: Sudoku.createGame(cleanDiff(m.difficulty)),
          players: new Map(),
          sockets: new Set(),
          emptySince: null,
        };
        rooms.set(room.code, room);
        attach(ws, room, addPlayer(room, cleanId(m.playerId), cleanName(m.name)));
        break;
      }

      case 'join': {
        const room = rooms.get(String(m.code || '').toUpperCase().trim());
        if (!room) return send(ws, { t: 'error', code: 'no_room', message: 'Room not found — it may have expired.' });
        if (ws.room) leave(ws);
        const p = addPlayer(room, cleanId(m.playerId), cleanName(m.name));
        if (!p) return send(ws, { t: 'error', code: 'full', message: `Room is full (max ${MAX_PLAYERS} players).` });
        attach(ws, room, p);
        break;
      }

      case 'action': {
        const room = ws.room;
        if (!room) return;
        const r = Sudoku.applyAction(room.state, m.action, ws.player.id);
        if (r.changed) {
          const event = r.event && Object.assign(r.event, { by: ws.player.id, byName: ws.player.name });
          broadcast(room, { t: 'state', state: pub(room), event });
        }
        break;
      }

      case 'select': {
        const room = ws.room;
        if (!room) return;
        const c = m.cell;
        ws.player.cell = Number.isInteger(c) && c >= 0 && c < 81 ? c : -1;
        broadcast(room, { t: 'players', players: playerList(room) });
        break;
      }

      case 'newGame': {
        const room = ws.room;
        if (!room) return;
        const difficulty = cleanDiff(m.difficulty);
        room.state = Sudoku.createGame(difficulty);
        broadcast(room, {
          t: 'state',
          state: pub(room),
          event: { type: 'newGame', difficulty, by: ws.player.id, byName: ws.player.name },
        });
        break;
      }

      case 'chat': {
        const room = ws.room;
        if (!room) return;
        const text = String(m.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
        if (!text) return;
        broadcast(room, { t: 'chat', id: ws.player.id, name: ws.player.name, color: ws.player.color, text });
        break;
      }

      case 'leave':
        leave(ws);
        break;
    }
  });

  ws.on('close', () => leave(ws));
});

// Keep connections alive behind proxies and drop dead ones.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

// Forget rooms nobody has been in for a while.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) if (room.emptySince && now - room.emptySince > ROOM_TTL_MS) rooms.delete(code);
}, 5 * 60 * 1000);

server.listen(PORT, () => console.log(`Sudoku Together running at http://localhost:${PORT}`));
