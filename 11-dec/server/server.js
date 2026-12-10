'use strict';
// Ants Playing the Web: the nest server (no dependencies).
// - Serves the nest (the landing page), the credits page and the plugin as a zip (built on the fly, pointing back at this server).
// - One WebSocket endpoint /ws?room=...&id=...:
//     room "nest"      the shared gallery: pieces (kept on disk), ants, who is where
//     room "w/<key>"   one real web page: the other ants there, the words and images taken, the blocks put down (kept 10 min, in memory)
// - State lives in DATA_DIR (a separate volume): updating the code never wipes the nest.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = +process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = process.env.PUBLIC_DIR || path.join(__dirname, '..', 'public');
const EXT = process.env.EXT_DIR || path.join(__dirname, '..', 'extension');
const ADMIN_KEY = process.env.ADMIN_KEY || '';           // "clear all" in the nest needs ?admin=KEY (or a connection from this machine)
const ITEMS_FILE = path.join(DATA_DIR, 'items.json');
const MAX_ITEMS = 1500, MAX_IMG = 400000, MAX_FRAME = 1 << 20, TTL = 10 * 60 * 1000;

const num = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
const ID_OK = /^[\w-]{1,64}$/, IMG_OK = /^data:image\/(png|jpeg|webp);base64,/;

// ---------- pieces of the nest ----------
const items = new Map();                                 // id -> piece
function cleanItem(r) {
  if (!r || typeof r !== 'object' || !ID_OK.test(r.id) || !isFinite(r.x) || !isFinite(r.y)) return null;
  const it = { id: r.id, kind: r.kind === 'image' ? 'image' : r.kind === 'word' ? 'word' : 'text',
    text: String(r.text || '').slice(0, 60), x: num(r.x, -1e6, 1e6, 0), y: num(r.y, -1e6, 1e6, 0), t: +r.t || Date.now(), m: +r.m || Date.now() };
  if (it.kind !== 'text') {
    if (typeof r.img !== 'string' || !IMG_OK.test(r.img) || r.img.length > MAX_IMG) it.kind = 'text';
    else { it.img = r.img; it.w = num(r.w, 2, 400, 20); it.h = num(r.h, 2, 400, 14); }
  }
  if (typeof r.src === 'string' && /^https?:\/\//.test(r.src)) it.src = r.src.slice(0, 2000);
  if (it.kind === 'text' && !it.text) return null;
  return it;
}
try { for (const r of JSON.parse(fs.readFileSync(ITEMS_FILE, 'utf8'))) { const it = cleanItem(r); if (it) items.set(it.id, it); } } catch (e) {}
let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(ITEMS_FILE + '.tmp', JSON.stringify([...items.values()])); fs.renameSync(ITEMS_FILE + '.tmp', ITEMS_FILE); }
    catch (e) { console.error('save failed', e.message); }
  }, 2000);
}
function upsertItem(it) {
  const cur = items.get(it.id);
  if (cur && cur.m >= it.m) return false;
  items.delete(it.id); items.set(it.id, it);              // the last moved piece lies on top
  while (items.size > MAX_ITEMS) items.delete(items.keys().next().value);
  saveSoon();
  return true;
}

// ---------- rooms ----------
const rooms = new Map();                                 // name -> { conns:Set, taken:[], blocks:Map }
const room = name => { let r = rooms.get(name); if (!r) rooms.set(name, r = { name, conns: new Set(), taken: [], blocks: new Map() }); return r; };
const ROOM_OK = /^(nest|w\/[a-z0-9]{1,12})$/;

function cleanBlock(b) {
  if (!b || !ID_OK.test(b.id) || !b.c || typeof b.c !== 'object') return null;
  const c = { kind: b.c.kind === 'image' ? 'image' : b.c.kind === 'word' ? 'word' : 'text', text: String(b.c.text || '').slice(0, 60) };
  if (b.c.img !== undefined) {
    if (typeof b.c.img !== 'string' || !IMG_OK.test(b.c.img) || b.c.img.length > MAX_IMG) return null;
    c.img = b.c.img; c.w = num(b.c.w, 2, 400, 20); c.h = num(b.c.h, 2, 400, 14);
  } else if (!c.text) return null;
  if (typeof b.c.src === 'string' && /^https?:\/\//.test(b.c.src)) c.src = b.c.src.slice(0, 2000);
  return { id: b.id, c, x: num(b.x, -1e6, 1e6, 0), y: num(b.y, -1e6, 1e6, 0), r: num(b.r, -10, 10, 0), t: Date.now() };
}

// ---------- the WebSocket (RFC 6455, text frames only) ----------
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function frame(op, data) {
  const p = Buffer.isBuffer(data) ? data : Buffer.from(data), n = p.length;
  const h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
  return Buffer.concat([h, p]);
}
const send = (c, m) => { if (!c.sock.destroyed) c.sock.write(frame(1, JSON.stringify(m))); };
const cast = (r, m, except) => { const f = frame(1, JSON.stringify(m)); for (const c of r.conns) if (c !== except && !c.sock.destroyed) c.sock.write(f); };
let total = 0;
const perIp = new Map();

function onUpgrade(req, sock) {
  const u = new URL(req.url, 'http://x');
  const name = u.searchParams.get('room') || '';
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (u.pathname !== '/ws' || !ROOM_OK.test(name) || !req.headers['sec-websocket-key'] || total > 800 || (perIp.get(ip) || 0) >= 30) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
  let id = u.searchParams.get('id') || '';
  if (!/^[\w-]{3,16}$/.test(id)) id = crypto.randomBytes(4).toString('hex');
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  const loopback = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '') && !req.headers['x-forwarded-for'];
  const r = room(name), c = { sock, id, room: r, buf: Buffer.alloc(0), frag: null, tokens: 60, last: Date.now(), admin: loopback, alive: true };
  total++; perIp.set(ip, (perIp.get(ip) || 0) + 1);
  for (const o of r.conns) if (o.id === id) o.sock.destroy();   // the same id came back: the old connection is stale
  r.conns.add(c);
  const hello = { t: 'hello', id, n: r.conns.size };
  if (name === 'nest') hello.items = [...items.values()]; else { hello.taken = r.taken; hello.blocks = [...r.blocks.values()]; }
  send(c, hello);
  let closed = false;
  const close = () => { if (closed) return; closed = true; total--; perIp.set(ip, Math.max(0, (perIp.get(ip) || 1) - 1)); if (r.conns.delete(c)) cast(r, { t: 'leave', id }); };
  sock.on('close', close); sock.on('error', () => { sock.destroy(); close(); });
  sock.on('data', d => {
    c.buf = Buffer.concat([c.buf, d]);
    if (c.buf.length > MAX_FRAME * 2) { sock.destroy(); return; }
    for (;;) {                                           // one or more complete frames
      const b = c.buf;
      if (b.length < 2) return;
      const op = b[0] & 15, fin = !!(b[0] & 128), masked = !!(b[1] & 128);
      let n = b[1] & 127, o = 2;
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); o = 4; }
      else if (n === 127) { if (b.length < 10) return; n = Number(b.readBigUInt64BE(2)); o = 10; }
      if (n > MAX_FRAME || !masked) { sock.destroy(); return; }
      if (b.length < o + 4 + n) return;
      const mask = b.subarray(o, o + 4), p = Buffer.from(b.subarray(o + 4, o + 4 + n));
      for (let i = 0; i < n; i++) p[i] ^= mask[i & 3];
      c.buf = b.subarray(o + 4 + n);
      if (op === 8) { sock.end(frame(8, Buffer.alloc(0))); return; }
      if (op === 9) { sock.write(frame(10, p)); continue; }
      if (op === 10) { c.alive = true; continue; }
      if (op === 1 || op === 0) {
        c.frag = op === 1 ? [p] : (c.frag || []).concat([p]);
        if (c.frag.length > 1 && Buffer.concat(c.frag).length > MAX_FRAME) { sock.destroy(); return; }
        if (fin) { const text = Buffer.concat(c.frag).toString('utf8'); c.frag = null; onMessage(c, text); }
      }
    }
  });
}

function onMessage(c, text) {
  const now = Date.now();
  c.tokens = Math.min(60, c.tokens + (now - c.last) / 1000 * 60); c.last = now;   // 60 messages a second at most
  if (c.tokens < 1) return;
  c.tokens--;
  let m; try { m = JSON.parse(text); } catch (e) { return; }
  if (!m || typeof m.t !== 'string') return;
  const r = c.room;
  if (m.t === 'state') {
    cast(r, { t: 'state', id: c.id, x: num(m.x, -1e7, 1e7, 0), y: num(m.y, -1e7, 1e7, 0), a: num(m.a, -10, 10, 0),
      c: typeof m.c === 'string' ? m.c.slice(0, 60) : null, h: typeof m.h === 'string' && ID_OK.test(m.h) ? m.h : undefined }, c);
    return;
  }
  if (r.name === 'nest') {
    if (m.t === 'item') { const it = cleanItem(m.item); if (it && upsertItem(it)) cast(r, { t: 'item', item: it }, c); }
    else if (m.t === 'del' && ID_OK.test(m.id)) { if (items.delete(m.id)) { saveSoon(); cast(r, { t: 'del', id: m.id }, c); } }
    else if ((m.t === 'clear' || m.t === 'traces') && (c.admin || (ADMIN_KEY && m.key === ADMIN_KEY))) {
      if (m.t === 'clear') { items.clear(); saveSoon(); }
      cast(r, { t: m.t === 'clear' ? 'cleared' : 'traces' });
    }
    return;
  }
  // a page of the real web
  if (m.t === 'take' && typeof m.w === 'string' && isFinite(m.o)) {
    const e = { o: num(m.o, 0, 1e8, 0), w: m.w.slice(0, 60), t: now };
    r.taken.push(e); if (r.taken.length > 300) r.taken.shift();
    cast(r, { t: 'take', id: c.id, o: e.o, w: e.w }, c);
  } else if (m.t === 'takeimg' && typeof m.s === 'string') {
    const e = { s: m.s.slice(0, 2000), t: now };
    r.taken.push(e); if (r.taken.length > 300) r.taken.shift();
    cast(r, { t: 'takeimg', id: c.id, s: e.s }, c);
  } else if (m.t === 'block') {
    const b = cleanBlock(m.b);
    if (b && (r.blocks.has(b.id) || r.blocks.size < 60)) { r.blocks.set(b.id, b); cast(r, { t: 'block', b }, c); }
  } else if (m.t === 'bmove' && ID_OK.test(m.id)) {
    const b = r.blocks.get(m.id);
    if (b) { b.x = num(m.x, -1e6, 1e6, b.x); b.y = num(m.y, -1e6, 1e6, b.y); b.r = num(m.r, -10, 10, b.r); b.t = now; cast(r, { t: 'bmove', id: b.id, x: b.x, y: b.y, r: b.r }, c); }
  } else if (m.t === 'unblock' && ID_OK.test(m.id)) {
    if (r.blocks.delete(m.id)) cast(r, { t: 'unblock', id: m.id }, c);
  }
}

setInterval(() => {                                      // forget old takes and blocks; keep the sockets alive
  const now = Date.now();
  for (const [name, r] of rooms) {
    r.taken = r.taken.filter(e => now - e.t < TTL);
    for (const [id, b] of r.blocks) if (now - b.t > TTL) { r.blocks.delete(id); cast(r, { t: 'unblock', id }); }
    for (const c of r.conns) { if (!c.alive) { c.sock.destroy(); continue; } c.alive = false; if (!c.sock.destroyed) c.sock.write(frame(9, Buffer.alloc(0))); }
    if (!r.conns.size && !r.taken.length && !r.blocks.size && name !== 'nest') rooms.delete(name);
  }
}, 25000).unref();

// ---------- the plugin as a zip (stored in memory, rebuilt when a file changes) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function walk(dir, base = '') {
  let out = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name.startsWith('.')) continue;
    if (f.isDirectory()) out = out.concat(walk(path.join(dir, f.name), base + f.name + '/'));
    else out.push(base + f.name);
  }
  return out;
}
function makeZip(origin) {
  const files = walk(EXT).sort(), parts = [], central = [];
  let off = 0;
  const d = new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)), dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate());
  for (const f of files) {
    const data = f === 'config.js' ? Buffer.from("globalThis.ANTS_NEST = '" + origin + "';\n") : fs.readFileSync(path.join(EXT, f));   // the zip points back at the server it came from
    const comp = zlib.deflateRawSync(data), name = Buffer.from('ants-extension/' + f), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8); lh.writeUInt16LE(dt, 10); lh.writeUInt16LE(dd, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    parts.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt16LE(dt, 12); ch.writeUInt16LE(dd, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, name);
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
const version = () => { try { return JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version; } catch (e) { return '0'; } };
const originOf = req => process.env.PUBLIC_URL || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host);

// ---------- pages ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/info') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ version: version(), ants: rooms.has('nest') ? rooms.get('nest').conns.size : 0, items: items.size })); }
  if (u.pathname === '/ants-extension.zip') {
    const z = makeZip(originOf(req));
    res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="ants-extension-' + version() + '.zip"', 'content-length': z.length, 'cache-control': 'no-store' });
    return res.end(z);
  }
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html'; else if (p === '/credits') p = '/credits.html';
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB + path.sep) && f !== PUB) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, data) => {
    if (e) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});
server.on('upgrade', onUpgrade);
server.listen(PORT, () => console.log('ants: nest on http://localhost:' + PORT + '  (plugin ' + version() + ', ' + items.size + ' pieces)'));
