'use strict';
// Ants Stealing the Web: the nest server (no dependencies).
// - Receives items that ants "ate" from websites (POST /api/eat), stores their original pixels as files
//   and places them in one big shared nest, clustered by website (one chamber per domain).
// - Presence: visitors report their ant (POST /api/act); everyone gets all ants live over SSE (/events).
// - Five resident bots wander the nest and now and then bring a word card, so the nest is never empty.
// - State lives in DATA_DIR (a separate volume): updating the code never wipes the nest.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = process.env.PUBLIC_DIR || path.join(__dirname, '..', 'public');
const ITEM_DIR = path.join(DATA_DIR, 'items');
const SAVE_FILE = path.join(DATA_DIR, 'state.json');
const PACE = +process.env.PACE_MS || 4 * 60 * 1000;           // average time between two bot cards (per bot)
const MAX_BYTES = 8 * 1024 * 1024;                              // per item
const MAX_BODY = 12 * 1024 * 1024;                              // base64 of 8 MB plus the rest
const SCENT_TTL = 60 * 60 * 1000, GHOST_TTL = 8 * 60 * 1000, IDLE_MS = 6000;

const WW = 7200, WH = 4800, CELL = 100, GW = WW / CELL, GH = WH / CELL;
const ENTRANCE = { x: WW / 2, y: 170 };                         // the shaft every tunnel leads to
const COLS = 6, ROWS = 4;

const widths = JSON.parse(fs.readFileSync(path.join(__dirname, 'widths.json'), 'utf8'));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? clamp(v, a, b) : d; };
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function tw(str, size, bold) { const t = bold ? widths.bold : widths.regular; let w = 0; for (const ch of str) w += t[ch] || 556; return w * size / 1000; }
function seeded(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- chambers: one per website, on a jittered grid, nearest the shaft first ----------
const SLOTS = (function () {
  const r = seeded(7), out = [];
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++)
    out.push({ x: Math.round((i + 0.5) * WW / COLS + (r() - 0.5) * 360), y: Math.round(520 + j * ((WH - 800) / (ROWS - 1)) * 0.98 + (r() - 0.5) * 300) });
  out.sort((a, b) => Math.hypot(a.x - ENTRANCE.x, a.y - ENTRANCE.y) - Math.hypot(b.x - ENTRANCE.x, b.y - ENTRANCE.y));
  return out;
})();

// ---------- state ----------
const items = new Map();            // id -> item
const domainSlot = {};              // domain -> slot index
let explored = new Uint8Array(GW * GH);
const scents = [];                  // { x, y, t, l }
const ghosts = new Map();           // ant id -> { id, x, y, a, l, ty, t }
const present = new Map();          // ant id -> { id, x, y, a, l, ty, s, seen, since }
const bots = [];
let dirty = false, newCells = [];
const grid = new Map();             // spatial hash of item rectangles
const GC = 400;

function gridKeys(it, m) { const ks = []; for (let cx = Math.floor((it.x - m) / GC); cx <= Math.floor((it.x + it.w + m) / GC); cx++) for (let cy = Math.floor((it.y - m) / GC); cy <= Math.floor((it.y + it.h + m) / GC); cy++) ks.push(cx + ',' + cy); return ks; }
function gridAdd(it) { for (const k of gridKeys(it, 0)) { let s = grid.get(k); if (!s) grid.set(k, s = new Set()); s.add(it.id); } }
function gridDel(it) { for (const k of gridKeys(it, 0)) { const s = grid.get(k); if (s) s.delete(it.id); } }
function overlaps(x, y, w, h, skip) {
  const probe = { x, y, w, h }, m = 14;
  for (const k of gridKeys(probe, m)) { const s = grid.get(k); if (!s) continue; for (const id of s) { if (id === skip) continue; const o = items.get(id); if (o && x < o.x + o.w + m && x + w + m > o.x && y < o.y + o.h + m && y + h + m > o.y) return true; } }
  return false;
}
function place(it, slot) {
  const c = SLOTS[slot];
  for (let rad = 0; rad < 5200; rad += 46) {
    const n = Math.max(1, Math.floor(Math.PI * 2 * rad / 70)), off = Math.random() * 6;
    for (let j = 0; j < n; j++) {
      const a = j / n * Math.PI * 2 + off;
      const x = clamp(c.x + Math.cos(a) * rad - it.w / 2, 20, WW - it.w - 20), y = clamp(c.y + Math.sin(a) * rad * 0.8 - it.h / 2, 20, WH - it.h - 20);
      if (Math.hypot(x + it.w / 2 - ENTRANCE.x, y + it.h / 2 - ENTRANCE.y) < 260 + Math.max(it.w, it.h) / 2) continue;   // keep the shaft free
      if (!overlaps(x, y, it.w, it.h, it.id)) { it.x = Math.round(x); it.y = Math.round(y); return; }
    }
  }
  it.x = Math.round(rnd(40, WW - it.w - 40)); it.y = Math.round(rnd(400, WH - it.h - 40));
}
function slotFor(domain) {
  if (domainSlot[domain] !== undefined) return domainSlot[domain];
  const used = new Set(Object.values(domainSlot));
  let s = 0; while (used.has(s) && s < SLOTS.length) s++;
  if (s >= SLOTS.length) s = parseInt(sha(domain).slice(0, 8), 16) % SLOTS.length;     // all chambers taken: share one
  domainSlot[domain] = s; return s;
}
const pub = it => ({ id: it.id, o: it.o, d: it.d, u: it.u, k: it.k, w: it.w, h: it.h, nw: it.nw, nh: it.nh, x: it.x, y: it.y, r: it.r, t: it.t, m: it.m, s: it.s });

// ---------- persistence ----------
function load() {
  fs.mkdirSync(ITEM_DIR, { recursive: true });
  try {
    const st = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'));
    for (const it of st.items || []) { items.set(it.id, it); gridAdd(it); }
    Object.assign(domainSlot, st.slots || {});
    if (st.explored) { const b = Buffer.from(st.explored, 'base64'); if (b.length === explored.length) explored = new Uint8Array(b); }
    for (const s of st.scents || []) if (Date.now() - s.t < SCENT_TTL) scents.push(s);
    console.log('loaded', items.size, 'items');
  } catch (e) { if (e.code !== 'ENOENT') console.error('load failed', e.message); }
}
let saving = false;
function save() {
  if (!dirty || saving) return; dirty = false; saving = true;
  const data = JSON.stringify({ v: 1, items: [...items.values()], slots: domainSlot, explored: Buffer.from(explored).toString('base64'), scents });
  const tmp = SAVE_FILE + '.tmp';
  fs.writeFile(tmp, data, err => { if (err) { saving = false; dirty = true; return console.error('save failed', err.message); } fs.rename(tmp, SAVE_FILE, e2 => { saving = false; if (e2) { dirty = true; console.error('rename failed', e2.message); } }); });
}
setInterval(save, 2500);
function saveNow() { if (!dirty) return; try { fs.writeFileSync(SAVE_FILE, JSON.stringify({ v: 1, items: [...items.values()], slots: domainSlot, explored: Buffer.from(explored).toString('base64'), scents })); } catch (e) { console.error(e.message); } }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveNow(); process.exit(0); });

// ---------- live stream ----------
const clients = new Set();
function send(res, ev, data) { res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n'); }
function broadcast(ev, data) { for (const c of clients) { try { send(c, ev, data); } catch (e) { clients.delete(c); } } }

function markExplored(x, y) {
  const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    if (dx * dx + dy * dy > 10) continue;
    const gx = cx + dx, gy = cy + dy; if (gx < 0 || gy < 0 || gx >= GW || gy >= GH) continue;
    const i = gy * GW + gx; if (!explored[i]) { explored[i] = 1; newCells.push(i); dirty = true; }
  }
}

// ---------- items ----------
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
function sniff(b) {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b.length > 6 && b.slice(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (b.length > 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
function addItem(it, bytes) {
  it.f = it.id + '.' + EXT[it.m];
  fs.writeFileSync(path.join(ITEM_DIR, it.f), bytes);
  it.r = +(rnd(-1.6, 1.6)).toFixed(2); it.t = Date.now();
  place(it, slotFor(it.d));
  items.set(it.id, it); gridAdd(it); dirty = true;
  broadcast('item', pub(it));
  return it;
}
function removeItem(it) {
  gridDel(it); items.delete(it.id); dirty = true;
  fs.unlink(path.join(ITEM_DIR, it.f), () => {});
  broadcast('gone', { id: it.id });
}
const cleanStyle = st => { const o = {}; if (st && typeof st === 'object') for (const k of Object.keys(st).slice(0, 40)) { const v = st[k]; if (typeof v === 'string' && /^[a-zA-Z-]{1,40}$/.test(k)) o[k] = v.slice(0, 300); } return o; };
const lastEat = new Map();
function eat(body) {
  if (typeof body.key !== 'string' || body.key.length < 16) return [403, { error: 'key' }];
  const me = sha(body.key).slice(0, 16);
  if (Date.now() - (lastEat.get(me) || 0) < 1200) return [429, { error: 'too fast' }];
  const bytes = Buffer.from(String(body.data || ''), 'base64');
  if (!bytes.length || bytes.length > MAX_BYTES) return [413, { error: 'size' }];
  const m = sniff(bytes); if (!m) return [415, { error: 'type' }];
  const u = String(body.url || '').slice(0, 2000); let host;
  try { const p = new URL(u); if (!/^https?:$/.test(p.protocol)) throw 0; host = p.hostname.replace(/^www\./, ''); } catch (e) { return [400, { error: 'url' }]; }
  lastEat.set(me, Date.now());
  const it = { id: crypto.randomBytes(6).toString('hex'), o: me, d: host, u, k: ['image', 'text', 'button', 'element'].includes(body.kind) ? body.kind : 'element', m,
    w: Math.round(num(body.w, 2, 4000, 100)), h: Math.round(num(body.h, 2, 4000, 100)), nw: Math.round(num(body.nw, 0, 20000, 0)), nh: Math.round(num(body.nh, 0, 20000, 0)),
    dpr: num(body.dpr, 0.5, 8, 1), s: cleanStyle(body.style), tx: String(body.text || '').slice(0, 2000), ti: String(body.title || '').slice(0, 200) };
  addItem(it, bytes);
  return [200, { ok: true, id: it.id, x: it.x, y: it.y }];
}

// ---------- bots ----------
const WORDS = ['ant', 'colony', 'soil', 'tunnel', 'pheromone', 'seed', 'root', 'mushroom', 'clay', 'sandstone', 'mycelium', 'fossil', 'amber', 'lantern', 'compass', 'harvest', 'crumb', 'honeydew', 'thread', 'moss', 'pebble', 'cartography', 'archive', 'echo', 'garden', 'map', 'bridge', 'window', 'ladder', 'salt', 'ink', 'paper', 'vinegar', 'ripple', 'orbit', 'meadow', 'kite', 'quilt', 'loom', 'atlas'];
const CARD_COLORS = [['#f6dfd2', '#5a3a2a'], ['#c8553d', '#fff3e6'], ['#d9a441', '#3b2a12'], ['#d98e9a', '#3a1b22'], ['#2f3a4a', '#f2e8d8'], ['#fffdf8', '#222'], ['#a8643a', '#fdf1e2'], ['#e8d9a8', '#4a3b17']];
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function botCard(bot) {
  const word = pick(WORDS), size = Math.round(rnd(16, 54)), bold = Math.random() < 0.4, [bg, fg] = pick(CARD_COLORS), padX = Math.round(size * 0.5), padY = Math.round(size * 0.35);
  const w = Math.ceil(tw(word, size, bold) * 1.12 + padX * 2), h = Math.ceil(size * 1.25 + padY * 2), btn = Math.random() < 0.3, rx = btn ? Math.round(h / 2) : pick([0, 3, 6]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${rx}" fill="${bg}"/><text x="${padX}" y="${Math.round(padY + size)}" font-family="Arial,Helvetica,sans-serif" font-size="${size}" font-weight="${bold ? 700 : 400}" fill="${fg}">${esc(word)}</text></svg>`;
  const domain = pick(['wikipedia.org', 'wikipedia.org', 'archive.org', 'wiktionary.org']);
  const it = { id: crypto.randomBytes(6).toString('hex'), o: bot.id, d: domain, u: 'https://en.' + domain + '/wiki/' + encodeURIComponent(word), k: btn ? 'button' : 'text', m: 'image/svg+xml', w, h, nw: 0, nh: 0, dpr: 1, s: { 'font-size': size + 'px' }, tx: word, ti: word, bot: 1 };
  addItem(it, Buffer.from(svg));
}
function makeBots() {
  for (let i = 0; i < 5; i++) {
    const s = pick(SLOTS);
    bots.push({ id: sha('bot' + i).slice(0, 16), x: s.x + rnd(-300, 300), y: s.y + rnd(-200, 200), a: rnd(0, 6.28), l: Math.floor(rnd(0, 360)), ty: pick(['scout', 'carrier', 'digger']), tx: s.x, ty2: s.y, wait: 0, next: Date.now() + rnd(0.2, 1.5) * PACE });
  }
}
function stepBots(dt) {
  const now = Date.now();
  for (const b of bots) {
    if (b.wait > 0) { b.wait -= dt; }
    else {
      const dx = b.tx - b.x, dy = b.ty2 - b.y, d = Math.hypot(dx, dy);
      if (d < 20) { b.wait = rnd(1, 7); const s = Math.random() < 0.7 ? pick(SLOTS) : { x: rnd(300, WW - 300), y: rnd(400, WH - 300) }; b.tx = clamp(s.x + rnd(-500, 500), 60, WW - 60); b.ty2 = clamp(s.y + rnd(-400, 400), 60, WH - 60); }
      else { const sp = (b.ty === 'scout' ? 95 : b.ty === 'carrier' ? 65 : 75) * dt, ta = Math.atan2(dy, dx); let da = ta - b.a; while (da > Math.PI) da -= 6.283; while (da < -Math.PI) da += 6.283; b.a += clamp(da, -3 * dt, 3 * dt); b.x += Math.cos(b.a) * sp; b.y += Math.sin(b.a) * sp; }
    }
    markExplored(b.x, b.y);
    if (now > b.next) { b.next = now + rnd(0.5, 1.5) * PACE; try { botCard(b); } catch (e) { console.error(e.message); } }
  }
}

// ---------- presence ----------
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now(), dt = Math.min(0.5, (now - lastTick) / 1000); lastTick = now;
  stepBots(dt);
  for (const [id, p] of present) if (now - p.seen > IDLE_MS) { present.delete(id); if (now - p.since > 8000) { const g = { id, x: Math.round(p.x), y: Math.round(p.y), a: p.a, l: p.l, ty: p.ty, t: now }; ghosts.set(id, g); broadcast('ghost', g); } }
  for (const [id, g] of ghosts) if (now - g.t > GHOST_TTL) { ghosts.delete(id); broadcast('ghostgone', { id }); }
  while (scents.length && now - scents[0].t > SCENT_TTL) scents.shift();
  if (clients.size) {
    const list = [];
    for (const p of present.values()) list.push({ i: p.id, x: Math.round(p.x), y: Math.round(p.y), a: +p.a.toFixed(2), l: p.l, y2: p.ty, s: p.s, c: p.c });
    for (const b of bots) list.push({ i: b.id, x: Math.round(b.x), y: Math.round(b.y), a: +b.a.toFixed(2), l: b.l, y2: b.ty, s: b.wait > 0 ? 'idle' : 'walk' });
    broadcast('ants', list);
    if (newCells.length) { broadcast('explored', newCells); newCells = []; }
  } else newCells = [];
}, 150);
setInterval(() => { for (const c of clients) { try { c.write(': ka\n\n'); } catch (e) { clients.delete(c); } } }, 20000);

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };
function readBody(req, cb) {
  let size = 0; const chunks = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { cb(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { cb(null); } });
}
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
const myId = key => (typeof key === 'string' && key.length >= 16) ? sha(key).slice(0, 16) : null;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' }); return res.end(); }

  if (req.method === 'GET' && p === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no', 'Access-Control-Allow-Origin': '*' });
    res.write('retry: 2000\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  if (req.method === 'GET' && p === '/api/world') {
    return json(res, 200, { ww: WW, wh: WH, cell: CELL, entrance: ENTRANCE, slots: SLOTS.map((s, i) => ({ x: s.x, y: s.y, d: Object.keys(domainSlot).find(k => domainSlot[k] === i) || null })),
      items: [...items.values()].map(pub), explored: Buffer.from(explored).toString('base64'), scents: scents.map(s => ({ x: s.x, y: s.y, l: s.l, t: s.t })), ghosts: [...ghosts.values()], now: Date.now() });
  }
  if (req.method === 'GET' && p === '/api/hello') {          // used by the extension's tunnel: who is in the nest, and who ate here today
    const d = (url.searchParams.get('d') || '').replace(/^www\./, ''); let seen = 0;
    if (d) for (const it of items.values()) if (it.d === d && !it.bot && Date.now() - it.t < 86400000) seen++;
    return json(res, 200, { here: present.size, seen });
  }
  let m;
  if (req.method === 'GET' && (m = p.match(/^\/i\/([a-f0-9]{12})$/))) {
    const it = items.get(m[1]); if (!it) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': it.m, 'Cache-Control': 'public, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
    return fs.createReadStream(path.join(ITEM_DIR, it.f)).on('error', () => res.end()).pipe(res);
  }
  if (req.method === 'POST' && p.startsWith('/api/')) {
    return readBody(req, body => {
      if (!body) return json(res, 400, { error: 'json' });
      const me = myId(body.key);
      if (p === '/api/join') { if (!me) return json(res, 403, { error: 'key' }); return json(res, 200, { me }); }
      if (p === '/api/eat') { const [c, o] = eat(body); return json(res, c, o); }
      if (!me) return json(res, 403, { error: 'key' });
      if (p === '/api/act') {
        const x = num(body.x, 0, WW, ENTRANCE.x), y = num(body.y, 0, WH, ENTRANCE.y), now = Date.now(); let pr = present.get(me);
        if (!pr) { pr = { id: me, since: now }; present.set(me, pr); if (ghosts.delete(me)) broadcast('ghostgone', { id: me }); }
        Object.assign(pr, { x, y, a: num(body.a, -10, 10, 0), l: Math.round(num(body.l, 0, 360, 30)), ty: ['scout', 'carrier', 'digger'].includes(body.ty) ? body.ty : 'scout', s: ['walk', 'idle', 'carry'].includes(body.s) ? body.s : 'idle', c: body.c ? String(body.c).slice(0, 12) : undefined, seen: now });
        markExplored(x, y); return json(res, 200, { ok: true });
      }
      if (p === '/api/pulse') { broadcast('pulse', { x: num(body.x, 0, WW, 0), y: num(body.y, 0, WH, 0), i: me }); return json(res, 200, { ok: true }); }
      if (p === '/api/scent') { const s = { x: num(body.x, 0, WW, 0), y: num(body.y, 0, WH, 0), l: Math.round(num(body.l, 0, 360, 30)), t: Date.now() }; scents.push(s); dirty = true; broadcast('scent', s); return json(res, 200, { ok: true }); }
      if ((m = p.match(/^\/api\/item\/([a-f0-9]{12})\/(move|eat)$/))) {
        const it = items.get(m[1]); if (!it) return json(res, 404, { error: 'gone' }); if (it.o !== me) return json(res, 403, { error: 'not yours' });
        if (m[2] === 'eat') { removeItem(it); return json(res, 200, { ok: true }); }
        gridDel(it); it.x = Math.round(clamp(num(body.x, 0, WW, it.x), 0, WW - it.w)); it.y = Math.round(clamp(num(body.y, 0, WH, it.y), 0, WH - it.h)); gridAdd(it); dirty = true;
        broadcast('move', { id: it.id, x: it.x, y: it.y }); return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'unknown' });
    });
  }
  // static files
  let f = decodeURIComponent(p); if (f === '/') f = '/index.html';
  const full = path.normalize(path.join(PUB, f));
  if (!full.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(data);
  });
});

load();
makeBots();
markExplored(ENTRANCE.x, ENTRANCE.y + 90); markExplored(ENTRANCE.x, ENTRANCE.y + 300);
if (!items.size) for (let i = 0; i < 12; i++) botCard(bots[i % bots.length]);
server.listen(PORT, () => console.log('ants nest on http://localhost:' + PORT));
