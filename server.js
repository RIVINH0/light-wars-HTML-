/**
 * LIGHT WARS — servidor de salas (HTTP estático + WebSocket)
 * ---------------------------------------------------------
 * Serve o index.html e o endpoint /health que o jogo verifica,
 * e mantém as salas online no /ws.
 *
 *   npm install
 *   npm start          -> http://localhost:8080
 *
 * Protocolo (o cliente já fala isso, não mude sem mudar o HTML):
 *   cliente -> servidor : {action:'create', mode, profile}
 *                         {action:'join',   code, profile}
 *                         {action:'to',     target, data}   (anfitrião -> convidado)
 *                         {action:'kick',   target}          (anfitrião)
 *                         {action:'message',data}            (convidado -> anfitrião)
 *                         {action:'leave'}                   (convidado)
 *                         {action:'status', status}          (anfitrião: lobby|playing|finished)
 *   servidor -> cliente : {type:'created', code, id, mode}
 *                         {type:'joined',  id, hostId, mode, code}
 *                         {type:'guestJoined', id}
 *                         {type:'guestLeft',   id}
 *                         {type:'guestMessage',from, data}
 *                         {type:'hostMessage', data}
 *                         {type:'roomClosed'}
 *                         {type:'error', code}
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const ROOT = __dirname;

// Limite de jogadores por modo (o anfitrião conta como 1)
const CAPS = { '1v1': 2, '2v2': 4, '3v3': 6, '4v4': 8, FFA: 8 };
// Alfabeto sem caracteres ambíguos (I, O, 0, 1)
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const rooms = new Map(); // code -> { code, mode, status, hostId, host, guests: Map<id, socket> }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

/* ------------------------------------------------------------------ util */
function newCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  } while (rooms.has(code));
  return code;
}
const newId = () => crypto.randomBytes(8).toString('hex');

function send(socket, payload) {
  try {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(payload));
  } catch (err) {
    /* socket morto: o evento close cuida da limpeza */
  }
}

/* --------------------------------------------------------------- HTTP */
const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }

  // Preflight para o caso de o HTML estar em outro domínio (Netlify + Render)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,OPTIONS',
      'access-control-allow-headers': '*',
    });
    return res.end();
  }

  if (url.pathname === '/health') {
    const body = JSON.stringify({
      ok: true,
      service: 'light-wars-ar',
      transport: 'websocket',
      rooms: rooms.size,
      players: [...rooms.values()].reduce((n, r) => n + 1 + r.guests.size, 0),
      uptime: Math.round(process.uptime()),
    });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    });
    return res.end(body);
  }

  // Arquivos estáticos (o próprio jogo)
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(ROOT, path.normalize(rel));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('não encontrado: ' + rel);
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(buf);
  });
});

/* ---------------------------------------------------------- WebSocket */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 128 * 1024 });

wss.on('connection', (socket) => {
  socket.id = newId();
  socket.roomCode = null;
  socket.role = null; // 'host' | 'guest'
  socket.isAlive = true;

  socket.on('pong', () => { socket.isAlive = true; });
  socket.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    try { handle(socket, msg); } catch (err) { console.error('handle()', err); }
  });
  socket.on('close', () => cleanup(socket));
  socket.on('error', () => cleanup(socket));
});

function handle(socket, msg) {
  switch (msg.action) {
    case 'create': return createRoom(socket, msg);
    case 'join': return joinRoom(socket, msg);
  }

  const room = socket.roomCode ? rooms.get(socket.roomCode) : null;
  if (!room) return send(socket, { type: 'error', code: 'NOT_IN_ROOM' });

  if (msg.action === 'status') {
    if (socket.role !== 'host') return send(socket, { type: 'error', code: 'NOT_HOST' });
    const st = String(msg.status || 'lobby');
    if (['lobby', 'playing', 'finished'].includes(st)) room.status = st;
    return;
  }

  if (msg.action === 'to' || msg.action === 'kick') {
    if (socket.role !== 'host') return send(socket, { type: 'error', code: 'NOT_HOST' });
    const guest = room.guests.get(String(msg.target || ''));
    if (!guest) return;
    if (msg.action === 'to') {
      send(guest, { type: 'hostMessage', data: msg.data });
    } else {
      room.guests.delete(guest.id);
      send(guest, { type: 'roomClosed' });
      setTimeout(() => { try { guest.close(); } catch {} }, 40);
      send(room.host, { type: 'guestLeft', id: guest.id });
    }
    return;
  }

  if (msg.action === 'message') {
    if (socket.role !== 'guest') return;
    send(room.host, { type: 'guestMessage', from: socket.id, data: msg.data });
    return;
  }

  if (msg.action === 'leave') {
    if (socket.role === 'guest' && room.guests.has(socket.id)) {
      room.guests.delete(socket.id);
      socket.roomCode = null;
      socket.role = null;
      send(room.host, { type: 'guestLeft', id: socket.id });
    }
    return;
  }
}

function createRoom(socket, msg) {
  if (socket.roomCode) return send(socket, { type: 'error', code: 'ALREADY_IN_ROOM' });
  const mode = Object.keys(CAPS).includes(String(msg.mode)) ? String(msg.mode) : '2v2';
  const code = newCode();
  rooms.set(code, { code, mode, status: 'lobby', hostId: socket.id, host: socket, guests: new Map() });
  socket.roomCode = code;
  socket.role = 'host';
  send(socket, { type: 'created', code, id: socket.id, mode });
  console.log(`[sala ${code}] criada (${mode}) — ${rooms.size} sala(s) ativa(s)`);
}

function joinRoom(socket, msg) {
  if (socket.roomCode) return send(socket, { type: 'error', code: 'ALREADY_IN_ROOM' });
  const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (code.length !== 6) return send(socket, { type: 'error', code: 'BAD_CODE' });

  const room = rooms.get(code);
  if (!room) return send(socket, { type: 'error', code: 'ROOM_NOT_FOUND' });
  if (room.status !== 'lobby' && room.status !== 'finished') {
    return send(socket, { type: 'error', code: 'ROOM_STARTED' });
  }
  const cap = CAPS[room.mode] || 8;
  if (room.guests.size + 1 >= cap) return send(socket, { type: 'error', code: 'ROOM_FULL' });

  socket.roomCode = code;
  socket.role = 'guest';
  room.guests.set(socket.id, socket);

  send(socket, { type: 'joined', id: socket.id, hostId: room.hostId, mode: room.mode, code });
  send(room.host, { type: 'guestJoined', id: socket.id });
  console.log(`[sala ${code}] entrou ${socket.id.slice(0, 6)} — ${1 + room.guests.size}/${cap}`);
}

function cleanup(socket) {
  const code = socket.roomCode;
  if (!code) return;
  socket.roomCode = null;
  const room = rooms.get(code);
  if (!room) return;

  if (room.host === socket) {
    rooms.delete(code);
    for (const guest of room.guests.values()) {
      send(guest, { type: 'roomClosed' });
      setTimeout(() => { try { guest.close(); } catch {} }, 40);
    }
    room.guests.clear();
    console.log(`[sala ${code}] encerrada (anfitrião saiu)`);
  } else if (room.guests.has(socket.id)) {
    room.guests.delete(socket.id);
    send(room.host, { type: 'guestLeft', id: socket.id });
    console.log(`[sala ${code}] saiu ${socket.id.slice(0, 6)} — ${1 + room.guests.size} na sala`);
  }
}

// Ping periódico: mantém a conexão viva atrás de proxy/CDN e derruba socket morto
setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.isAlive === false) { try { socket.terminate(); } catch {} continue; }
    socket.isAlive = false;
    try { socket.ping(); } catch {}
  }
}, 25000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`LIGHT WARS room server ouvindo em http://0.0.0.0:${PORT}`);
  console.log(`  /health  -> status do serviço`);
  console.log(`  /ws      -> WebSocket das salas`);
  console.log(`  /        -> o jogo (index.html)`);
});
