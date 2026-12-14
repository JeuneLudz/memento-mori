// Memento Mori : serveur de jeu (HTTP + WebSocket).
// Il sert la page du jeu et relaie les parties en temps réel entre les joueurs.
// Les parties vivent en mémoire : si le serveur redémarre, les parties en cours sont perdues.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const HTML = fs.readFileSync(path.join(__dirname, 'index.html'));
const HTML_GZ = zlib.gzipSync(HTML);

// ---------- limites ----------
const MAX_MSG = 256 * 1024;        // taille max d'un message
const MAX_STATE = 150 * 1024;      // taille max de l'état d'une partie
const MAX_ROOMS = 300;
const MAX_CONNS = 1500;
const TURN_MS = Number(process.env.TURN_MS) || 120000;  // durée d'un tour (doit être la même que dans le jeu)
const ROOM_TTL = 4 * 3600 * 1000;  // une salle inactive 4 h est supprimée
const MAPS = new Set(['clairiere', 'bosquet']);
const CHARS = new Set(['baba', 'hero', 'junkie', 'math']);
const STATUS = new Set(['lobby', 'place', 'play', 'closed']);

// ---------- stockage ----------
const docs = new Map();            // chemin -> { data }
const colls = new Map();           // chemin de collection -> Set(ids)
const docSubs = new Map();         // chemin -> Set({ws,sid})
const collSubs = new Map();        // chemin de collection -> Set({ws,sid})
const tokens = new Map();          // jeton -> uid
const lastActivity = new Map();    // code -> timestamp
const turnEnd = new Map();         // code -> heure (serveur) à laquelle le tour en cours expire

const RE = {
  room: /^games\/([A-Z0-9]{4})$/,
  player: /^games\/([A-Z0-9]{4})\/players\/([a-z0-9]{8,32})$/,
  place: /^games\/([A-Z0-9]{4})\/place\/([a-z0-9]{8,32})$/,
  state: /^games\/([A-Z0-9]{4})\/state\/s$/,
  collPlayers: /^games\/([A-Z0-9]{4})\/players$/,
  collPlace: /^games\/([A-Z0-9]{4})\/place$/,
};
const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));
const idOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const rid = (n) => crypto.randomBytes(n).toString('hex').slice(0, n);

function getData(p) { const d = docs.get(p); return d ? d.data : undefined; }
function listColl(cp) {
  const ids = colls.get(cp) || new Set();
  return [...ids].map((id) => ({ id, data: getData(cp + '/' + id) }));
}
function send(ws, o) { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }

function notify(p) {
  const d = getData(p);
  for (const s of docSubs.get(p) || []) send(s.ws, { t: 'snap', sid: s.sid, exists: d !== undefined, data: d });
  const cp = parentOf(p);
  const cs = collSubs.get(cp);
  if (cs && cs.size) { const l = listColl(cp); for (const s of cs) send(s.ws, { t: 'csnap', sid: s.sid, docs: l }); }
}
function putDoc(p, data) {
  docs.set(p, { data });
  const cp = parentOf(p);
  if (!colls.has(cp)) colls.set(cp, new Set());
  colls.get(cp).add(idOf(p));
  touch(p);
  notify(p);
}
function removeDoc(p) {
  docs.delete(p);
  const s = colls.get(parentOf(p)); if (s) s.delete(idOf(p));
  touch(p);
  notify(p);
}
function touch(p) { const m = /^games\/([A-Z0-9]{4})/.exec(p); if (m) lastActivity.set(m[1], Date.now()); }
function roomCount() { let n = 0; for (const k of docs.keys()) if (RE.room.test(k)) n++; return n; }

// ---------- règles d'écriture ----------
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const playersOf = (code) => listColl(`games/${code}/players`).map((x) => x.id);

function checkWrite(uid, op, p, data) {
  let m;
  // --- salle ---
  if ((m = RE.room.exec(p))) {
    const code = m[1], room = getData(p);
    if (op === 'delete') return 'interdit';
    if (op === 'set') {
      if (room) return 'la salle existe déjà';
      if (!isObj(data) || data.host !== uid || data.status !== 'lobby') return 'création invalide';
      if (!MAPS.has(data.map) || !['duel', 'ffa'].includes(data.mode) || data.max !== (data.mode === 'duel' ? 2 : 4)) return 'paramètres invalides';
      if (roomCount() >= MAX_ROOMS) return 'serveur plein, réessaie plus tard';
      return null;
    }
    if (!room) return 'salle introuvable';
    if (!isObj(data)) return 'données invalides';
    const keys = Object.keys(data);
    if (keys.some((k) => !['status', 'order', 'rid', 'pd', 'host'].includes(k))) return 'champ interdit';
    if ('status' in data && !STATUS.has(data.status)) return 'statut invalide';
    if (uid === room.host) {
      if ('host' in data && data.host !== uid) return 'changement d\'hôte interdit';
      if (data.status === 'place' && playersOf(code).length < 2) return 'il faut 2 joueurs';
      return null;
    }
    // un joueur de la salle peut relancer une partie terminée (rejouer)
    const st = getData(`games/${code}/state/s`);
    const over = !st || st.win;
    if (playersOf(code).includes(uid) && over && keys.every((k) => ['status', 'host'].includes(k)) && data.status === 'lobby' && data.host === uid) return null;
    return 'réservé à l\'hôte';
  }
  // --- joueur dans la salle ---
  if ((m = RE.player.exec(p))) {
    const [, code, id] = m, room = getData(`games/${code}`);
    if (id !== uid) return 'ce n\'est pas ton emplacement';
    if (!room) return 'salle introuvable';
    if (op === 'delete') return null;
    if (!isObj(data) || typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 24 || !CHARS.has(data.perso)) return 'joueur invalide';
    const ids = playersOf(code);
    if (!ids.includes(uid)) { if (room.status !== 'lobby') return 'la partie a déjà commencé'; if (ids.length >= room.max) return 'salle complète'; }
    return null;
  }
  // --- choix de case de départ ---
  if ((m = RE.place.exec(p))) {
    const [, code, id] = m;
    if (id !== uid) return 'ce n\'est pas ton emplacement';
    if (!getData(`games/${code}`)) return 'salle introuvable';
    if (op === 'delete') return null;
    if (!isObj(data) || !Number.isInteger(data.c) || data.c < 0 || data.c > 2 || ![0, 1].includes(data.r)) return 'choix invalide';
    return null;
  }
  // --- état de la partie ---
  if ((m = RE.state.exec(p))) {
    const code = m[1], room = getData(`games/${code}`), cur = getData(p);
    if (!room) return 'salle introuvable';
    if (op === 'delete') {
      if (!cur) return null;
      if (uid === room.host) return null;
      return cur.win && cur.players.some((q) => q.id === uid) ? null : 'interdit';
    }
    if (op !== 'set' || !isObj(data) || !Array.isArray(data.players)) return 'état invalide';
    if (JSON.stringify(data).length > MAX_STATE) return 'état trop gros';
    if (!cur) { // lancement de la partie : seul l'hôte, pendant la phase de préparation
      if (uid !== room.host || room.status !== 'place') return 'seul l\'hôte lance la partie';
      if (data.players.length < 2 || data.players.length > 4) return 'joueurs invalides';
      const ids = playersOf(code);
      if (data.players.some((q) => !ids.includes(q.id))) return 'joueurs invalides';
      return null;
    }
    if (cur.win) return 'partie terminée';
    if (!(data.v > cur.v)) return 'version périmée';
    if (data.players.length !== cur.players.length || data.players.some((q, i) => q.id !== cur.players[i].id)) return 'les joueurs ne peuvent pas changer';
    if (data.size !== cur.size) return 'taille du terrain modifiée';
    const turner = cur.players[cur.turn];
    if (turner && turner.id === uid) return null;           // le joueur dont c'est le tour
    const end = turnEnd.get(code) || 0, now = Date.now();
    if (uid === room.host && now >= end - 2000) return null;   // l'hôte peut passer le tour d'un absent, une fois le temps écoulé
    if (playersOf(code).includes(uid) && now >= end + 5000) return null;   // n'importe quel joueur, 5 s plus tard
    const i = data.players.findIndex((q) => q.id === uid);    // un joueur peut quitter (il se déclare mort)
    if (i >= 0 && data.players[i].dead === 1 && data.players[i].hp <= 0) return null;
    return 'ce n\'est pas ton tour';
  }
  return 'chemin interdit';
}

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/' || url === '/index.html') {
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      ...(gz ? { 'Content-Encoding': 'gzip' } : {}),
    });
    return res.end(gz ? HTML_GZ : HTML);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Introuvable');
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MSG });
let conns = 0;

wss.on('connection', (ws, req) => {
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return ws.close(1008, 'origine refusée'); } catch (e) { return ws.close(1008); } }
  if (conns >= MAX_CONNS) return ws.close(1013, 'serveur plein');
  conns++;
  ws.isAlive = true; ws.uid = null; ws.mySubs = new Map(); ws.bucket = 80; ws.bt = Date.now();
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('close', () => {
    conns--;
    for (const [sid, s] of ws.mySubs) (s.c ? collSubs : docSubs).get(s.path)?.delete(s.ref);
  });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    ws.isAlive = true;
    const now = Date.now();
    ws.bucket = Math.min(80, ws.bucket + (now - ws.bt) / 1000 * 40); ws.bt = now;   // 40 msg/s, rafale de 80
    if (--ws.bucket < 0) return ws.close(1008, 'trop de messages');
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!isObj(m)) return;
    handle(ws, m);
  });
});

function reply(ws, id, ok, extra) { send(ws, { t: 'res', id, ok: ok ? 1 : 0, ...extra }); }

function handle(ws, m) {
  if (m.t === 'ping') return;
  if (m.t === 'hello') {
    let uid = typeof m.token === 'string' ? tokens.get(m.token) : null, token = m.token;
    if (!uid) { uid = rid(16); token = rid(32); tokens.set(token, uid); }
    ws.uid = uid;
    return send(ws, { t: 'hello', uid, token });
  }
  if (!ws.uid) return reply(ws, m.id, false, { err: 'non identifié' });
  const p = typeof m.path === 'string' ? m.path : '';
  switch (m.t) {
    case 'get': {
      if (!RE.room.test(p) && !RE.player.test(p) && !RE.place.test(p) && !RE.state.test(p)) return reply(ws, m.id, false, { err: 'chemin interdit' });
      const d = getData(p); return reply(ws, m.id, true, { exists: d !== undefined, data: d });
    }
    case 'getc': {
      if (!RE.collPlayers.test(p) && !RE.collPlace.test(p)) return reply(ws, m.id, false, { err: 'chemin interdit' });
      return reply(ws, m.id, true, { docs: listColl(p) });
    }
    case 'set': case 'update': case 'delete': {
      if (m.t !== 'delete' && !isObj(m.data)) return reply(ws, m.id, false, { err: 'données invalides' });
      const err = checkWrite(ws.uid, m.t, p, m.data);
      if (err) return reply(ws, m.id, false, { err });
      if (m.t === 'delete') { if (docs.has(p)) removeDoc(p); }
      else if (m.t === 'set') {
        const sm = RE.state.exec(p);
        if (sm) { const cur = getData(p); if (!cur || m.data.dl !== cur.dl) turnEnd.set(sm[1], Date.now() + TURN_MS); }
        putDoc(p, m.data);
      }
      else { const cur = getData(p); if (!cur) return reply(ws, m.id, false, { err: 'introuvable' }); putDoc(p, { ...cur, ...m.data }); }
      return reply(ws, m.id, true, {});
    }
    case 'sub': case 'subc': {
      const c = m.t === 'subc', sid = m.sid;
      if (!Number.isInteger(sid) || ws.mySubs.size >= 30) return;
      const okPath = c ? (RE.collPlayers.test(p) || RE.collPlace.test(p)) : (RE.room.test(p) || RE.state.test(p) || RE.player.test(p) || RE.place.test(p));
      if (!okPath) return send(ws, { t: 'res', id: -1, ok: 0, err: 'chemin interdit' });
      if (ws.mySubs.has(sid)) { const o = ws.mySubs.get(sid); (o.c ? collSubs : docSubs).get(o.path)?.delete(o.ref); }
      const ref = { ws, sid }, map = c ? collSubs : docSubs;
      if (!map.has(p)) map.set(p, new Set());
      map.get(p).add(ref); ws.mySubs.set(sid, { c, path: p, ref });
      if (c) send(ws, { t: 'csnap', sid, docs: listColl(p) });
      else { const d = getData(p); send(ws, { t: 'snap', sid, exists: d !== undefined, data: d }); }
      return;
    }
    case 'unsub': {
      const o = ws.mySubs.get(m.sid);
      if (o) { (o.c ? collSubs : docSubs).get(o.path)?.delete(o.ref); ws.mySubs.delete(m.sid); }
      return;
    }
  }
}

// ---------- entretien ----------
setInterval(() => {           // garde les connexions vivantes et ferme celles qui ne répondent plus
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch (e) {} }
}, 25000);
setInterval(() => {           // supprime les salles abandonnées
  const now = Date.now();
  for (const [code, t] of lastActivity) {
    if (now - t < ROOM_TTL) continue;
    for (const p of [...docs.keys()]) if (p === `games/${code}` || p.startsWith(`games/${code}/`)) removeDoc(p);
    lastActivity.delete(code); turnEnd.delete(code);
  }
}, 10 * 60 * 1000);

server.listen(PORT, () => console.log('Memento Mori : serveur prêt sur le port ' + PORT));
process.on('SIGTERM', () => { wss.close(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000); });
