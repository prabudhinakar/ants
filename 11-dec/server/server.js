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
const dns = require('dns').promises;

const PORT = +process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = process.env.PUBLIC_DIR || path.join(__dirname, '..', 'public');
const EXT = process.env.EXT_DIR || path.join(__dirname, '..', 'extension');
const ADMIN_KEY = process.env.ADMIN_KEY || '';           // "clear all" in the nest needs ?admin=KEY (or a connection from this machine)
const ITEMS_FILE = path.join(DATA_DIR, 'items.json');
const IMG_DIR = path.join(DATA_DIR, 'img');
const MAX_ITEMS = 1500, MAX_IMG = 400000, MAX_FRAME = 1 << 20, TTL = 10 * 60 * 1000;
const MAX_UP = 8 * 1024 * 1024, MAX_DISK = 1.5 * 1024 * 1024 * 1024;       // one picture, and all the pictures together
const FULL_OK = /^\/img\/[\w.-]{1,64}$/;

const num = (v, a, b, d) => { v = +v; return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
const ID_OK = /^[\w-]{1,64}$/, IMG_OK = /^data:image\/(png|jpeg|webp);base64,/;

// ---------- pieces of the nest ----------
const items = new Map();                                 // id -> piece
// no piece lies within 150 px of a hole (the ant needs room to walk in): a piece there is pushed out, away from the hole
const HOLES = [{ x: 0, y: 0 }, { x: -560, y: -340 }], CLEAR = 150;
function clearOfHoles(it) {
  const w = it.kind === 'text' ? Math.max(20, it.text.length * 6.2 + 4) : it.w, h = it.kind === 'text' ? 14 : it.h;
  let x = it.x, y = it.y;
  for (let pass = 0; pass < 2; pass++) for (const H of HOLES) {
    for (let n = 0; n < 600; n++) {
      if (Math.hypot(Math.max(Math.abs(x - H.x) - w / 2, 0), Math.max(Math.abs(y - H.y) - h / 2, 0)) >= CLEAR) break;
      let dx = x - H.x, dy = y - H.y; const m = Math.hypot(dx, dy);
      if (m < 1) { dx = 0; dy = 1; }
      x += dx / (m < 1 ? 1 : m) * 5; y += dy / (m < 1 ? 1 : m) * 5;
    }
  }
  it.x = Math.round(x); it.y = Math.round(y);
}
function cleanItem(r) {
  if (!r || typeof r !== 'object' || !ID_OK.test(r.id) || !isFinite(r.x) || !isFinite(r.y)) return null;
  const it = { id: r.id, kind: r.kind === 'image' ? 'image' : r.kind === 'word' ? 'word' : 'text',
    text: String(r.text || '').slice(0, 60), x: num(r.x, -1e6, 1e6, 0), y: num(r.y, -1e6, 1e6, 0), t: +r.t || Date.now(), m: +r.m || Date.now() };
  if (it.kind !== 'text') {
    const okImg = typeof r.img === 'string' && IMG_OK.test(r.img) && r.img.length <= MAX_IMG;
    const okFull = it.kind === 'image' && typeof r.full === 'string' && FULL_OK.test(r.full);
    if (!okImg && !okFull) it.kind = 'text';
    else {
      if (okImg) it.img = r.img;
      if (okFull) it.full = r.full;
      it.w = num(r.w, 1, 20000, 20); it.h = num(r.h, 1, 20000, 14);
    }
  }
  if (typeof r.src === 'string' && /^https?:\/\//.test(r.src)) it.src = r.src.slice(0, 2000);
  if (it.kind === 'text' && !it.text) return null;
  clearOfHoles(it);
  return it;
}
try { for (const r of JSON.parse(fs.readFileSync(ITEMS_FILE, 'utf8'))) { const it = cleanItem(r); if (it) { if (r.bot) { it.bot = true; it.exp = +r.exp || 0; } items.set(it.id, it); } } } catch (e) {}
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
  clearOfHoles(it);                                      // whoever put it here (an ant, a bot): never over a hole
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
  const okImg = typeof b.c.img === 'string' && IMG_OK.test(b.c.img) && b.c.img.length <= MAX_IMG;
  const okFull = c.kind === 'image' && typeof b.c.full === 'string' && FULL_OK.test(b.c.full);
  if (okImg || okFull) {
    if (okImg) c.img = b.c.img;
    if (okFull) c.full = b.c.full;
    c.w = num(b.c.w, 1, 20000, 20); c.h = num(b.c.h, 1, 20000, 14);
  } else if (b.c.img !== undefined || !c.text) return null;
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

// ---------- pictures: the original pixels, kept as files ----------
function dims(b) {                                       // [w, h, ext] of a png / jpeg / webp, or null
  try {
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20), 'png'];
    if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5), 'jpg'];
        i += 2 + b.readUInt16BE(i + 2);
      }
      return null;
    }
    if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const k = b.toString('ascii', 12, 16);
      if (k === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff, 'webp'];
      if (k === 'VP8L') return [1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0xf) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)), 'webp'];
      if (k === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3), 'webp'];
    }
  } catch (e) {}
  return null;
}
let diskUsed = 0;
function diskScan() { diskUsed = 0; try { for (const f of fs.readdirSync(IMG_DIR)) diskUsed += fs.statSync(path.join(IMG_DIR, f)).size; } catch (e) {} }
function storeImage(buf) {                               // -> { full, w, h } or null
  const d = dims(buf);
  if (!d || !d[0] || !d[1] || d[0] > 20000 || d[1] > 20000 || buf.length > MAX_UP || diskUsed + buf.length > MAX_DISK) return null;
  const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24) + '.' + d[2], file = path.join(IMG_DIR, name);
  try { fs.mkdirSync(IMG_DIR, { recursive: true }); if (!fs.existsSync(file)) { fs.writeFileSync(file, buf); diskUsed += buf.length; } else fs.utimesSync(file, new Date(), new Date()); }
  catch (e) { return null; }
  return { full: '/img/' + name, w: d[0], h: d[1] };
}
function gcImages() {                                    // pictures no piece or block refers to, older than a day, are deleted
  const used = new Set();
  for (const it of items.values()) if (it.full) used.add(path.basename(it.full));
  for (const r of rooms.values()) for (const b of r.blocks.values()) if (b.c.full) used.add(path.basename(b.c.full));
  try { for (const f of fs.readdirSync(IMG_DIR)) { const p = path.join(IMG_DIR, f); if (!used.has(f) && Date.now() - fs.statSync(p).mtimeMs > 24 * 3600 * 1000) fs.unlinkSync(p); } } catch (e) {}
  diskScan();
}
diskScan();
setInterval(gcImages, 3600 * 1000).unref();
const upl = new Map();                                   // ip -> [times of uploads]
function uploadOk(ip) {
  const now = Date.now(), l = (upl.get(ip) || []).filter(t => now - t < 3600 * 1000);
  if (l.length >= 60) { upl.set(ip, l); return false; }
  l.push(now); upl.set(ip, l); return true;
}

// ---------- the three bots: resident ants that bring words and pictures from news and blog feeds ----------
// Each bot brings 2 words and 2 pictures an hour; what it brings stays in the nest 3 hours, then goes (so the nest never fills up).
// Every piece links to the article it came from. Only public pages are read (no private addresses), politely, with a timeout.
const HOUR = +process.env.BOT_HOUR_MS || 3600 * 1000, LIFE = +process.env.BOT_LIFE_MS || 3 * 3600 * 1000;
const FEEDS = (process.env.BOT_FEEDS ? process.env.BOT_FEEDS.split(',') : [
  'https://feeds.bbci.co.uk/news/rss.xml', 'https://www.theguardian.com/world/rss', 'https://feeds.npr.org/1001/rss.xml',
  'https://www.aljazeera.com/xml/rss/all.xml', 'https://www.wired.com/feed/rss', 'https://www.theverge.com/rss/index.xml',
  'https://feeds.kottke.org/main', 'https://boingboing.net/feed', 'https://www.thisiscolossal.com/feed/',
  'https://hyperallergic.com/feed/', 'https://www.itsnicethat.com/rss/']).map(x => x.trim()).filter(Boolean);
const STOP = new Set('about after again also because been before being between both could does doing down during each from have having here into just like more most much must only other over said says same should since some such than that their them then there these they this those through under until very want were what when where which while will with would your says amid'.split(' '));
const UA = 'AntsNestBot/1.0 (+https://ants.ichiokuberry.in; art project, reads public feeds)';

function privateIp(ip) {
  if (/^::ffff:/i.test(ip)) ip = ip.slice(7);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) { const [a, b] = ip.split('.').map(Number); return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127); }
  return ip === '::1' || ip === '::' || /^f[cd]/i.test(ip) || /^fe[89ab]/i.test(ip);
}
async function safeFetch(u, { maxBytes = 2e6, timeout = 9000, accept = '*/*' } = {}) {
  let url = new URL(u);
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https?:$/.test(url.protocol)) throw new Error('protocol');
    if (!process.env.BOT_ALLOW_PRIVATE) for (const a of await dns.lookup(url.hostname, { all: true })) if (privateIp(a.address)) throw new Error('private address');
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(url, { redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': UA, accept } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), url); continue; }
      if (!r.ok) throw new Error('http ' + r.status);
      const chunks = []; let n = 0;
      for await (const c of r.body) { n += c.length; if (n > maxBytes) { ctl.abort(); throw new Error('too big'); } chunks.push(c); }
      return { buf: Buffer.concat(chunks), type: r.headers.get('content-type') || '', url: url.href };
    } finally { clearTimeout(timer); }
  }
  throw new Error('too many redirects');
}
const unesc = t => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const tag = (x, n) => { const m = x.match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>', 'i')); return m ? m[1] : ''; };
function parseFeed(xml) {
  const out = [];
  for (const part of xml.split(/<item[\s>]|<entry[\s>]/i).slice(1, 40)) {
    const title = unesc(tag(part, 'title')).replace(/<[^>]*>/g, '').trim();
    let link = unesc(tag(part, 'link')).trim();
    if (!/^https?:/.test(link)) { const m = part.match(/<link[^>]+href=["']([^"']+)["']/i); link = m ? unesc(m[1]) : ''; }
    const body = unesc(tag(part, 'description') || tag(part, 'summary') || tag(part, 'content:encoded') || tag(part, 'content'));
    let img = '';
    const m = part.match(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["']/i) || part.match(/<enclosure[^>]+type=["']image[^>]+url=["']([^"']+)["']/i)
      || part.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]+type=["']image/i) || body.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (m) img = unesc(m[1]);
    if (/^https?:/.test(link) && title) out.push({ title, link, text: body.replace(/<[^>]*>/g, ' '), img: /^https?:/.test(img) ? img : '' });
  }
  return out;
}
async function feedItems() {                             // items of a random feed (others are tried when it fails)
  const list = FEEDS.slice().sort(() => Math.random() - 0.5);
  for (const f of list.slice(0, 4)) {
    try { const r = await safeFetch(f, { maxBytes: 3e6, accept: 'application/rss+xml,application/atom+xml,text/xml,*/*' }); const it = parseFeed(r.buf.toString('utf8')); if (it.length) return it; }
    catch (e) { console.log('bot: feed', f, e.message); }
  }
  return [];
}
const pickOne = a => a[Math.floor(Math.random() * a.length)];
async function wordPiece() {
  const items_ = await feedItems(); if (!items_.length) return null;
  for (let k = 0; k < 8; k++) {
    const a = pickOne(items_), words = (a.title + ' ' + a.text).match(/\p{L}[\p{L}'’-]*\p{L}/gu) || [];   // whole words only
    const ok = words.filter(w => w.length >= 4 && w.length <= 14 && !STOP.has(w.toLowerCase()));
    if (ok.length) return { kind: 'text', text: pickOne(ok), src: a.link };
  }
  return null;
}
async function imagePiece() {
  const items_ = await feedItems(); if (!items_.length) return null;
  for (const a of items_.sort(() => Math.random() - 0.5).slice(0, 6)) {
    try {
      let u = a.img;
      if (!u) {                                          // no picture in the feed: the article's own preview picture
        const r = await safeFetch(a.link, { maxBytes: 600000, accept: 'text/html' }), h = r.buf.toString('utf8');
        const m = h.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || h.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
        if (!m) continue; u = new URL(unesc(m[1]), r.url).href;
      }
      const r = await safeFetch(u, { maxBytes: MAX_UP, accept: 'image/png,image/jpeg,image/webp' }), st = storeImage(r.buf);
      if (st && st.w >= 80 && st.h >= 60) return { kind: 'image', full: st.full, w: st.w, h: st.h, text: '', src: a.link };
    } catch (e) { console.log('bot: image', e.message); }
  }
  return null;
}
const bots = [1, 2, 3].map(i => ({ id: 'bot-' + i, x: (Math.random() - 0.5) * 600, y: (Math.random() - 0.5) * 600, a: Math.random() * 6.28, tx: 0, ty: 0, retarget: 0, jobs: [], carry: null, working: false, drop: null }));
function planHour(b, from) {                             // 2 words and 2 pictures somewhere in the hour starting at `from`
  for (const kind of ['word', 'word', 'image', 'image']) b.jobs.push({ kind, due: from + Math.random() * HOUR });
}
const t0 = Date.now();
for (const b of bots) { planHour(b, t0); b.jobs.push({ kind: 'word', due: t0 + 20000 + Math.random() * 90000 }, { kind: 'image', due: t0 + 60000 + Math.random() * 120000 }); b.nextHour = t0 + HOUR; }
function botSpot(w = 60, h = 14) {                         // a place where the whole piece (a big picture too) keeps clear of both holes
  const far = Math.max(w, h) / 2;
  for (let n = 0; n < 400; n++) {
    const a = Math.random() * 6.28, r = 190 + Math.random() * (650 + far), x = Math.cos(a) * r, y = Math.sin(a) * r * 0.8;
    if (HOLES.every(H => Math.hypot(Math.max(Math.abs(x - H.x) - w / 2, 0), Math.max(Math.abs(y - H.y) - h / 2, 0)) >= CLEAR + 20)) return { x, y };
  }
  return { x: 0, y: 1400 + far };
}
async function botJob(b, kind) {
  b.working = true;
  try {
    const p = kind === 'word' ? await wordPiece() : await imagePiece();
    if (p) { b.drop = botSpot(p.kind === 'image' ? p.w : Math.max(20, (p.text || '').length * 6.2 + 4), p.kind === 'image' ? p.h : 14); b.piece = p; b.carry = p.kind === 'text' ? p.text : '▧'; }
    else b.jobs.push({ kind, due: Date.now() + 5 * 60 * 1000 });   // nothing found: try again later
  } catch (e) { console.log('bot job', e.message); b.jobs.push({ kind, due: Date.now() + 5 * 60 * 1000 }); }
  b.working = false;
}
function botPlace(b) {
  const p = b.piece, now = Date.now(), it = { id: b.id + '-' + now.toString(36), kind: p.kind, text: p.text || '', x: Math.round(b.x + Math.cos(b.a) * 9), y: Math.round(b.y + Math.sin(b.a) * 9), t: now, m: now, src: p.src, bot: true, exp: now + LIFE };
  if (p.kind === 'image') { it.full = p.full; it.w = p.w; it.h = p.h; }
  upsertItem(it); cast(room('nest'), { t: 'item', item: it });
  b.piece = null; b.carry = null; b.drop = null;
}
setInterval(() => {                                      // twenty times a second: walk, bring, put down
  const now = Date.now(), r = room('nest');
  for (const b of bots) {
    if (now > b.nextHour) { planHour(b, b.nextHour); b.nextHour += HOUR; }
    if (!b.working && !b.piece) { const i = b.jobs.findIndex(j => j.due <= now); if (i >= 0) botJob(b, b.jobs.splice(i, 1)[0].kind); }
    let tx = b.tx, ty = b.ty;
    if (b.drop) { tx = b.drop.x; ty = b.drop.y; }
    else if (now > b.retarget || Math.hypot(tx - b.x, ty - b.y) < 12) { const s = botSpot(); b.tx = tx = s.x; b.ty = ty = s.y; b.retarget = now + 6000 + Math.random() * 9000; }
    const d = Math.hypot(tx - b.x, ty - b.y);
    if (b.drop && d < 14) { botPlace(b); continue; }
    const want = Math.atan2(ty - b.y, tx - b.x); let da = want - b.a; da = Math.atan2(Math.sin(da), Math.cos(da));
    b.a += da * 0.16;
    const sp = b.working && !b.piece ? 0 : 2.75;           // it waits where it stands while it is fetching
    b.x += Math.cos(b.a) * sp; b.y += Math.sin(b.a) * sp;
    if (r.conns.size) cast(r, { t: 'state', id: b.id, x: Math.round(b.x), y: Math.round(b.y), a: Math.round(b.a * 100) / 100, c: b.carry });
  }
}, 50).unref();
setInterval(() => {                                      // what the bots brought goes after 3 hours
  const now = Date.now(), r = room('nest');
  for (const [id, it] of items) if (it.bot && it.exp && it.exp < now) { items.delete(id); saveSoon(); cast(r, { t: 'del', id }); }
}, 30000).unref();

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
  if (u.pathname === '/api/img' && req.method === 'POST') {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
    if (!uploadOk(ip)) { res.writeHead(429, cors); return res.end('{"error":"slow down"}'); }
    const chunks = []; let n = 0, dead = false;
    req.on('data', c => { n += c.length; if (n > MAX_UP) { dead = true; res.writeHead(413, cors); res.end('{"error":"too big"}'); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (dead) return; const st = storeImage(Buffer.concat(chunks)); res.writeHead(st ? 200 : 400, cors); res.end(JSON.stringify(st || { error: 'not a usable picture' })); });
    return;
  }
  if (u.pathname === '/api/img') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': '*' }); return res.end(); }
  if (u.pathname.startsWith('/img/')) {
    const f = path.join(IMG_DIR, path.basename(u.pathname));
    return fs.readFile(f, (e, data) => {
      if (e) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }[path.extname(f).slice(1)] || 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*' });
      res.end(data);
    });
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
