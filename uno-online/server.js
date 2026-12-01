// Server-authoritative UNO. Clients only send intents; the server validates everything
// and sends each player a personalised view (never other players' hands).
const express = require('express'), http = require('http'), crypto = require('crypto');
const { Server } = require('socket.io');
const app = express();
app.use(express.static(__dirname + '/public'));
app.get('/health', (q, r) => r.send('ok'));
app.get('/r/:code', (q, r) => r.redirect('/?room=' + encodeURIComponent(q.params.code)));
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 15000 });

const rooms = new Map(), COLORS = ['R', 'Y', 'G', 'B'];
const NAMES = { R: 'Red', Y: 'Yellow', G: 'Green', B: 'Blue' };
const rid = n => crypto.randomBytes(n).toString('hex');
const clean = (s, n) => String(s || '').replace(/[<>]/g, '').trim().slice(0, n);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function newDeck() {
  const d = []; let i = 0; const add = (c, v) => d.push({ id: i++, c, v });
  for (const c of COLORS) {
    add(c, '0');
    for (let n = 1; n <= 9; n++) { add(c, '' + n); add(c, '' + n); }
    for (const v of ['S', 'R', 'D2']) { add(c, v); add(c, v); }
  }
  for (let k = 0; k < 4; k++) { add('W', 'W'); add('W', 'W4'); }
  return shuffle(d); // 108 cards
}
const label = (c, col) => c.c === 'W' ? (c.v === 'W4' ? 'Wild Draw Four' : 'Wild') + ' → ' + NAMES[col]
  : NAMES[c.c] + ' ' + ({ S: 'Skip', R: 'Reverse', D2: 'Draw Two' }[c.v] || c.v);
const log = (r, t) => { r.history.push({ t }); if (r.history.length > 100) r.history.shift(); };
const cur = r => r.players[r.turn];
const find = (r, pid) => r.players.find(p => p.pid === pid);
const adv = (r, k = 1) => { const n = r.players.length; r.turn = ((r.turn + r.dir * k) % n + n) % n; };
const top = r => r.discard[r.discard.length - 1];

function draw(r, p, n) {
  for (let k = 0; k < n; k++) {
    if (!r.deck.length) { const t = r.discard.pop(); r.deck = shuffle(r.discard); r.discard = [t]; if (!r.deck.length) break; }
    p.hand.push(r.deck.pop());
  }
}
function legal(r, p, c) {
  if (r.drawn != null && r.drawn !== c.id) return false; // after drawing, only the drawn card may be played
  if (c.v === 'W') return true;
  if (c.v === 'W4') return !p.hand.some(x => x.c === r.color); // standard restriction
  return c.c === r.color || c.v === top(r).v;
}
function startGame(r) {
  r.deck = newDeck(); r.discard = []; r.dir = 1; r.drawn = null; r.exposed = null; r.winner = null;
  r.players.forEach(p => { p.hand = []; p.pre = false; draw(r, p, 7); });
  let c; while (true) { c = r.deck.pop(); if (/^\d$/.test(c.v)) break; r.deck.unshift(c); } // start card is always a number
  r.discard.push(c); r.color = c.c; r.turn = crypto.randomInt(r.players.length); r.phase = 'playing';
  log(r, `Game started — ${cur(r).name} goes first`);
}
function play(r, p, cardId, color) {
  if (r.phase !== 'playing' || cur(r) !== p) return 'Not your turn';
  const i = p.hand.findIndex(c => c.id === cardId); if (i < 0) return 'You do not have that card';
  const c = p.hand[i];
  if (!legal(r, p, c)) return c.v === 'W4' ? 'Wild Draw Four is only allowed when you have no card of the current colour' : 'That card does not match';
  if (c.c === 'W' && !COLORS.includes(color)) return 'Choose a colour';
  p.hand.splice(i, 1); r.discard.push(c); r.color = c.c === 'W' ? color : c.c; r.drawn = null;
  r.exposed = null; log(r, `${p.name} played ${label(c, r.color)}`);
  if (p.hand.length === 1) { if (p.pre) log(r, `${p.name} called UNO!`); else r.exposed = p.pid; }
  p.pre = false;
  if (!p.hand.length) { r.phase = 'ended'; r.winner = p.pid; p.wins++; log(r, `🏆 ${p.name} wins!`); return; }
  const n = r.players.length;
  if (c.v === 'R') { r.dir *= -1; adv(r, n === 2 ? 2 : 1); }
  else if (c.v === 'S') { adv(r, 2); log(r, `${r.players[((r.turn - r.dir) % n + n) % n].name} was skipped`); }
  else if (c.v === 'D2' || c.v === 'W4') {
    adv(r); const v = cur(r), k = c.v === 'D2' ? 2 : 4; draw(r, v, k); log(r, `${v.name} draws ${k} and loses a turn`); adv(r);
  } else adv(r);
}
function drawAction(r, p) {
  if (r.phase !== 'playing' || cur(r) !== p) return 'Not your turn';
  if (r.drawn != null) return 'You already drew — play that card or pass';
  r.exposed = null; p.pre = false; const before = p.hand.length; draw(r, p, 1);
  const c = p.hand[p.hand.length - 1];
  log(r, `${p.name} drew a card`);
  if (p.hand.length > before && legal(r, p, c)) r.drawn = c.id; else adv(r);
}
function removePlayer(r, p) {
  const i = r.players.indexOf(p); if (i < 0) return; clearTimeout(p.gone);
  const wasCur = r.phase === 'playing' && r.turn === i;
  r.players.splice(i, 1);
  if (!r.players.length) { clearTimeout(r.afk); clearTimeout(r.idle); rooms.delete(r.code); return; }
  log(r, `${p.name} left`);
  if (r.phase === 'playing') {
    r.deck.push(...p.hand); shuffle(r.deck);
    if (i < r.turn || (i === r.turn && r.dir < 0)) r.turn--;
    r.turn = (r.turn + r.players.length) % r.players.length;
    if (wasCur) r.drawn = null;
    if (r.exposed === p.pid) r.exposed = null;
    if (r.players.length < 2) { r.phase = 'ended'; r.winner = r.players[0].pid; r.players[0].wins++; log(r, `🏆 ${r.players[0].name} wins (everyone else left)`); }
  }
  if (r.host === p.pid) { r.host = (r.players.find(x => x.sid) || r.players[0]).pid; log(r, `${find(r, r.host).name} is now the host`); }
  broadcast(r);
}
function view(r, me) {
  const cu = r.phase === 'playing' ? cur(r).pid : null;
  return {
    code: r.code, name: r.name, phase: r.phase, host: r.host, me: me.pid, turn: cu, dir: r.dir, color: r.color,
    top: r.discard.length ? top(r) : null, deck: r.deck.length, drawn: r.drawn, exposed: r.exposed, winner: r.winner,
    players: r.players.map(p => ({ pid: p.pid, name: p.name, ready: p.ready, on: !!p.sid, n: p.hand.length, wins: p.wins })),
    hand: r.phase === 'lobby' ? [] : me.hand.map(c => ({ ...c, ok: cu === me.pid && legal(r, me, c) })),
    history: r.history.slice(-40).map(h => h.t)
  };
}
function broadcast(r) {
  r.players.forEach(p => { if (p.sid) io.to(p.sid).emit('state', view(r, p)); });
  clearTimeout(r.afk);
  if (r.phase === 'playing') { // auto-play for a disconnected player whose turn it is
    const c = cur(r);
    if (!c.sid) r.afk = setTimeout(() => {
      if (r.phase === 'playing' && cur(r) === c && !c.sid) {
        if (r.drawn == null) drawAction(r, c);
        if (r.drawn != null && cur(r) === c) { r.drawn = null; adv(r); }
        log(r, `${c.name} timed out (disconnected)`); broadcast(r);
      }
    }, 20000);
  }
}
const mkPlayer = name => ({ pid: rid(3), token: rid(16), name, ready: false, hand: [], sid: null, wins: 0, pre: false });
const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => Array.from({ length: 5 }, () => CODE[crypto.randomInt(CODE.length)]).join('');

io.on('connection', s => {
  let R = null, P = null;
  const attach = (r, p) => { R = r; P = p; p.sid = s.id; clearTimeout(p.gone); clearTimeout(r.idle); s.join(r.code); };
  s.on('create', (d, ack) => {
    const name = clean(d && d.name, 16); if (!name) return ack({ error: 'Enter a username first' });
    let code; do { code = genCode(); } while (rooms.has(code));
    const r = { code, name: clean(d.room, 28) || name + "'s room", players: [], phase: 'lobby', history: [], deck: [], discard: [], dir: 1, turn: 0, drawn: null, exposed: null };
    rooms.set(code, r); const p = mkPlayer(name); r.players.push(p); r.host = p.pid;
    attach(r, p); log(r, `${name} created the room`); ack({ code, token: p.token }); broadcast(r);
  });
  s.on('join', (d, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    const r = rooms.get(String(d && d.code || '').toUpperCase().trim());
    if (!r) return ack({ error: 'Room not found' });
    const ex = d.token && r.players.find(p => p.token === d.token);
    if (ex) { attach(r, ex); log(r, `${ex.name} reconnected`); ack({ code: r.code, token: ex.token }); return broadcast(r); }
    const name = clean(d.name, 16); if (!name) return ack({ error: 'Enter a username first' });
    if (r.phase !== 'lobby') return ack({ error: 'This game has already started' });
    if (r.players.length >= 10) return ack({ error: 'Room is full (10 players max)' });
    const p = mkPlayer(name); r.players.push(p); attach(r, p); log(r, `${name} joined`);
    ack({ code: r.code, token: p.token }); broadcast(r);
  });
  const act = (ev, fn) => s.on(ev, d => { if (!R || !P || !rooms.has(R.code)) return; const e = fn(d || {}); if (e) s.emit('err', e); if (rooms.has(R.code)) broadcast(R); });
  act('ready', () => { if (R.phase !== 'lobby' || R.host === P.pid) return; P.ready = !P.ready; });
  act('kick', d => {
    if (R.host !== P.pid || R.phase !== 'lobby') return; const t = find(R, d.pid); if (!t || t === P) return;
    if (t.sid) { io.to(t.sid).emit('kicked'); const so = io.sockets.sockets.get(t.sid); so && so.leave(R.code); t.sid = null; }
    removePlayer(R, t);
  });
  act('start', () => {
    if (R.host !== P.pid || R.phase !== 'lobby') return;
    if (R.players.length < 2) return 'You need at least 2 players';
    if (R.players.some(p => p !== P && !p.ready)) return 'Everyone must be ready';
    startGame(R);
  });
  act('play', d => play(R, P, d.id, d.color));
  act('draw', () => drawAction(R, P));
  act('pass', () => { if (R.phase !== 'playing' || cur(R) !== P || R.drawn == null) return 'Nothing to pass'; R.drawn = null; P.pre = false; adv(R); log(R, `${P.name} passed`); });
  act('uno', () => {
    if (R.phase !== 'playing') return;
    if (R.exposed && R.exposed !== P.pid) { const v = find(R, R.exposed); R.exposed = null; if (v) { draw(R, v, 2); log(R, `${P.name} caught ${v.name} without UNO — draws 2`); } return; }
    if (R.exposed === P.pid) { R.exposed = null; log(R, `${P.name} called UNO!`); return; }
    if (cur(R) === P && P.hand.length === 2) { P.pre = true; return; }
    return 'Nothing to call right now';
  });
  act('rematch', () => {
    if (R.host !== P.pid || R.phase !== 'ended') return;
    R.players = R.players.filter(p => p.sid); // drop players who disconnected
    if (R.players.length < 2) { R.phase = 'lobby'; R.players.forEach(p => p.ready = false); return 'Not enough connected players — back to lobby'; }
    startGame(R);
  });
  act('lobby', () => { if (R.host !== P.pid || R.phase !== 'ended') return; R.phase = 'lobby'; R.players.forEach(p => { p.ready = false; p.hand = []; }); });
  s.on('leave', () => { if (!R || !P) return; const r = R, p = P; s.leave(r.code); p.sid = null; R = P = null; removePlayer(r, p); });
  s.on('disconnect', () => {
    if (!R || !P || P.sid !== s.id) return; const r = R, p = P; p.sid = null;
    if (r.phase === 'lobby') p.gone = setTimeout(() => { if (!p.sid) removePlayer(r, p); }, 15000);
    if (r.players.every(x => !x.sid)) r.idle = setTimeout(() => { if (r.players.every(x => !x.sid)) { clearTimeout(r.afk); rooms.delete(r.code); } }, 30 * 60000);
    broadcast(r);
  });
});
server.listen(process.env.PORT || 3000, () => console.log('UNO server on :' + (process.env.PORT || 3000)));
