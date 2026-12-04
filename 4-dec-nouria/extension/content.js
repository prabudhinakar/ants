// Ants Playing the Web: the extension, in every page.
// On the game page it only passes messages between the game and the background.
// On any other page it draws the ant, lets it take the page's real words (a blank stays, for every ant on that page)
// and shows a hole (bottom right) back to the game. Ants on the same page see each other (same relay as the game).
(() => {
if (window.__ants) return;
window.__ants = true;
const BROKER = 'wss://broker.emqx.io:8084/mqtt', ROOM = 'head-mediadesign-ants/crit';

// ---------- ON THE GAME PAGE: a bridge ----------
if (document.documentElement.hasAttribute('data-ants-game')) {
  document.documentElement.setAttribute('data-ants-ext', '1');   // the game now knows the extension is here
  window.addEventListener('message', e => {
    if (e.source === window && e.data && e.data.antsGo) chrome.runtime.sendMessage({ type: 'go', ...e.data.antsGo, gameUrl: location.href });
  });
  chrome.runtime.onMessage.addListener(m => { if (m.type === 'back') window.postMessage({ antsBack: { carry: m.carry } }, '*'); });
  chrome.storage.local.get('pendingBack', r => {          // the game was reopened for an ant coming back
    if (r.pendingBack) { window.postMessage({ antsBack: r.pendingBack }, '*'); chrome.storage.local.remove('pendingBack'); }
  });
  return;
}

// ---------- ANYWHERE ELSE: the ant ----------
let on = true, carry = null;
chrome.storage.local.get(['on', 'carry'], r => { on = r.on !== false; carry = r.carry || null; });
chrome.storage.onChanged.addListener(c => {
  if (c.on) on = c.on.newValue !== false;
  if (c.carry) carry = c.carry.newValue || null;
});
const setCarry = c => { carry = c; chrome.storage.local.set({ carry: c }); };

const cv = document.createElement('canvas');
Object.assign(cv.style, { position: 'fixed', left: '0', top: '0', width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: '2147483647' });
document.documentElement.appendChild(cv);
const g = cv.getContext('2d');
let VW = 0, VH = 0;
function fit() { const d = devicePixelRatio || 1; VW = innerWidth; VH = innerHeight; cv.width = VW * d; cv.height = VH * d; g.setTransform(d, 0, 0, d, 0, 0); }
fit(); addEventListener('resize', fit);

const ant = { x: innerWidth / 2, y: innerHeight / 2, a: -Math.PI / 2, step: 0, lock: true };
let mx = ant.x, my = ant.y, hover = null, frames = 0;
addEventListener('mousemove', e => { mx = e.clientX; my = e.clientY; }, true);
const hole = () => ({ x: VW - 60, y: VH - 50 });

// ---------- the drawing: Nouria's charcoal ant, cut into body, legs and antennae (same as in the game) ----------
function cutAnt(w, h, px) {
  const A = new Uint8Array(w * h), cx = 0.494 * w, cy = 0.436 * h, headY = 0.367 * h;
  for (let i = 0; i < w * h; i++) A[i] = Math.max(0, Math.min(255, (255 - (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3) * 1.4));
  const isBody = (x, y) => x > 0.42 * w && x < 0.569 * w && y > 0.218 * h && y < 0.72 * h;
  const lab = new Int16Array(w * h).fill(-1), comps = [];
  for (let i = 0; i < w * h; i++) {
    const x0 = i % w, y0 = (i / w) | 0;
    if (A[i] < 20 || lab[i] !== -1 || isBody(x0, y0)) continue;
    const id = comps.length, list = [], st = [i]; lab[i] = id;
    while (st.length) {
      const j = st.pop(), x = j % w, y = (j / w) | 0; list.push(j);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, k = ny * w + nx;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || lab[k] !== -1 || A[k] < 20 || isBody(nx, ny)) continue;
        lab[k] = id; st.push(k);
      }
    }
    comps.push(list);
  }
  const parts = [];
  for (const list of comps) {
    if (list.length < 0.001 * w * h) continue;
    let best = list[0];
    for (const j of list) if (Math.abs(j % w - cx) < Math.abs(best % w - cx)) best = j;
    const p = { list, px: best % w, py: (best / w) | 0 };
    p.side = p.px < cx ? -1 : 1; p.antenna = p.py < headY;
    parts.push(p);
  }
  const used = new Set();
  for (const p of parts) for (const j of p.list) used.add(j);
  const body = [];
  for (let i = 0; i < w * h; i++) if (!used.has(i) && A[i] >= (isBody(i % w, (i / w) | 0) ? 8 : 20)) body.push(i);
  for (const s of [-1, 1]) parts.filter(p => !p.antenna && p.side === s).sort((a, b) => a.py - b.py)
    .forEach((p, i) => p.group = (i + (s < 0 ? 0 : 1)) % 2);
  return { w, h, cx, cy, A, body, parts };
}
let art = null;
fetch(chrome.runtime.getURL('ant.png')).then(r => r.blob()).then(createImageBitmap).then(bmp => {
  const h = 160, w = Math.round(bmp.width * h / bmp.height), c = new OffscreenCanvas(w, h), x = c.getContext('2d');
  x.drawImage(bmp, 0, 0, w, h);
  const r = cutAnt(w, h, x.getImageData(0, 0, w, h).data);
  const make = idx => {
    const cc = new OffscreenCanvas(w, h), cx = cc.getContext('2d'), im = cx.createImageData(w, h);
    for (const i of idx) { im.data[i * 4] = 25; im.data[i * 4 + 1] = 22; im.data[i * 4 + 2] = 20; im.data[i * 4 + 3] = r.A[i]; }
    cx.putImageData(im, 0, 0); return cc;
  };
  art = { cx: r.cx, cy: r.cy, k: 46 / h, body: make(r.body), parts: r.parts.map(p => ({ px: p.px, py: p.py, side: p.side, antenna: p.antenna, group: p.group, img: make(p.list) })) };
}).catch(() => {});                                      // without the drawing: a small oval

function drawAnt(x, y, a, step, word, alpha) {
  g.save(); g.translate(x, y); g.rotate(a); g.globalAlpha = alpha;
  if (art) {
    const s = Math.sin(step * 0.25) * 0.3, t = performance.now() / 450;
    g.save(); g.rotate(Math.PI / 2); g.scale(art.k, art.k); g.translate(-art.cx, -art.cy);
    g.shadowColor = 'rgba(255,255,255,0.9)'; g.shadowBlur = 4;   // a faint halo, so the ant shows on dark sites too
    g.drawImage(art.body, 0, 0);
    for (const p of art.parts) {
      const r = p.antenna ? 0.09 * Math.sin(t + p.side * 1.3) : p.side * (p.group ? s : -s);
      g.save(); g.translate(p.px, p.py); g.rotate(r); g.translate(-p.px, -p.py); g.drawImage(p.img, 0, 0); g.restore();
    }
    g.restore();
  } else { g.fillStyle = '#191614'; g.beginPath(); g.ellipse(0, 0, 7, 2.5, 0, 0, Math.PI * 2); g.fill(); }
  if (word) {
    g.font = '11px Helvetica, Arial, sans-serif'; g.textBaseline = 'middle';
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.strokeText(word, 17, 0);
    g.fillStyle = '#7a2e12'; g.fillText(word, 17, 0);
  }
  g.restore();
}

// ---------- the page's words ----------
const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|SELECT|OPTION)$/, WORDCH = /[\p{L}\p{N}'’-]/u;
const walker = () => document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT,
  { acceptNode: n => n.parentElement && !SKIP.test(n.parentElement.tagName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
const isTaken = n => !!(n.parentElement && n.parentElement.closest('[data-ant-taken]'));

function wordAt(x, y) {                                  // the word under a point of the screen
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
  if (!r || !r.startContainer || r.startContainer.nodeType !== 3) return null;
  const n = r.startContainer, t = n.data;
  if (!n.parentElement || SKIP.test(n.parentElement.tagName) || isTaken(n)) return null;
  let s = r.startOffset, e = s;
  while (s > 0 && WORDCH.test(t[s - 1])) s--;
  while (e < t.length && WORDCH.test(t[e])) e++;
  if (e <= s) return null;
  const rg = document.createRange(); rg.setStart(n, s); rg.setEnd(n, e);
  const b = rg.getBoundingClientRect();
  if (x < b.left - 1 || x > b.right + 1 || y < b.top - 1 || y > b.bottom + 1) return null;
  return { node: n, s, e, text: t.slice(s, e), rect: b };
}

// A word is found again by its place in all the text of the page (hiding a word does not change that text).
function offsetOf(node, s) {
  const w = walker(); let acc = 0, n;
  while ((n = w.nextNode())) { if (n === node) return acc + s; acc += n.data.length; }
  return -1;
}
function hide(n, s, len) {                               // the word stays in the page but is invisible: a blank of the same width
  if (isTaken(n)) return;
  const r = document.createRange(); r.setStart(n, s); r.setEnd(n, s + len);
  const sp = document.createElement('span'); sp.setAttribute('data-ant-taken', '1'); sp.style.visibility = 'hidden';
  try { r.surroundContents(sp); } catch (e) {}
}
function hideAt(o, word) {                               // another ant took a word: same place, or else the nearest same word
  const w = walker(), nodes = []; let acc = 0, n;
  while ((n = w.nextNode())) { nodes.push([n, acc]); acc += n.data.length; }
  for (const [n, a] of nodes) if (o >= a && o < a + n.data.length) {
    if (n.data.substr(o - a, word.length) === word) return hide(n, o - a, word.length);
    break;
  }
  let best = null, bd = 5000;
  for (const [n, a] of nodes) {
    if (isTaken(n)) continue;
    for (let i = n.data.indexOf(word); i >= 0; i = n.data.indexOf(word, i + 1)) { const d = Math.abs(a + i - o); if (d < bd) { bd = d; best = [n, i]; } }
  }
  if (best) hide(best[0], best[1], word.length);
}

addEventListener('click', e => {                         // click: take the word under the ant's head (instead of following a link)
  if (!on || carry || !hover) return;
  e.preventDefault(); e.stopPropagation();
  const h = hover, o = offsetOf(h.node, h.s);
  hide(h.node, h.s, h.e - h.s); setCarry(h.text); hover = null;
  pub('take', { o, w: h.text });
}, true);

// ---------- the other ants on this page (a tiny MQTT client: no library) ----------
function mqtt(url, id, will, onMsg) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  const pkt = (h, body) => { const L = []; let n = body.length; do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; L.push(d); } while (n); return new Uint8Array([h, ...L, ...body]); };
  const subs = []; let ws, ready = false, ping;
  function connect() {
    ws = new WebSocket(url, 'mqtt'); ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(pkt(0x10, [...str('MQTT'), 4, 0x06, 0, 60, ...str(id), ...str(will.topic), ...str(will.payload)]));
    ws.onmessage = e => {
      const b = new Uint8Array(e.data); let i = 0;
      while (i < b.length) {
        const head = b[i], type = head >> 4; let n = 0, m = 1, j = i + 1, d;
        do { d = b[j++]; n += (d & 127) * m; m *= 128; } while (d & 128);
        const body = b.subarray(j, j + n); i = j + n;
        if (type === 2) { ready = true; subs.forEach(s => ws.send(pkt(0x82, [0, 1, ...str(s), 0]))); ping = setInterval(() => ws.readyState === 1 && ws.send(new Uint8Array([0xc0, 0])), 30000); }
        if (type === 3) {
          const tl = (body[0] << 8) | body[1], q = (head >> 1) & 3;
          onMsg(dec.decode(body.subarray(2, 2 + tl)), dec.decode(body.subarray(2 + tl + (q ? 2 : 0))));
        }
      }
    };
    ws.onclose = () => { ready = false; clearInterval(ping); setTimeout(connect, 3000); };
  }
  connect();
  return {
    sub(t) { subs.push(t); if (ready) ws.send(pkt(0x82, [0, 1, ...str(t), 0])); },
    pub(t, p) { if (ready) ws.send(pkt(0x30, [...str(t), ...enc.encode(p)])); }
  };
}
const ID = Math.random().toString(36).slice(2, 8);
let key = 0; for (const c of location.host + location.pathname) key = (key * 31 + c.charCodeAt(0)) >>> 0;
const BASE = ROOM + '/w/' + key.toString(36) + '/', others = {};
const net = mqtt(BROKER, 'ant-' + ID, { topic: BASE + 'leave', payload: ID }, (topic, payload) => {
  const kind = topic.split('/').pop();
  if (kind === 'leave') { let id = payload; try { id = JSON.parse(payload).id || payload; } catch (e) {} delete others[id]; return; }
  let m; try { m = JSON.parse(payload); } catch (e) { return; }
  if (m.id === ID) return;
  if (kind === 'take') hideAt(m.o, m.w);
  if (kind === 'state') {
    const o = others[m.id] || (others[m.id] = { x: m.x, y: m.y, a: m.a, step: 0 });
    Object.assign(o, { tx: m.x, ty: m.y, ta: m.a, c: m.c, last: Date.now() });
  }
});
net.sub(BASE + '#');
function pub(kind, data) { net.pub(BASE + kind, JSON.stringify({ id: ID, ...data })); }
setInterval(() => { if (on) pub('state', { x: Math.round(ant.x + scrollX), y: Math.round(ant.y + scrollY), a: Math.round(ant.a * 100) / 100, c: carry }); }, 100);
addEventListener('pagehide', () => pub('leave', {}));

// ---------- every frame ----------
function frame() {
  requestAnimationFrame(frame);
  g.clearRect(0, 0, VW, VH);
  if (!on) return;
  const d = Math.hypot(mx - ant.x, my - ant.y);         // the ant follows the mouse, as in the game
  if (d > 3) {
    const t = Math.atan2(my - ant.y, mx - ant.x);
    ant.a += Math.atan2(Math.sin(t - ant.a), Math.cos(t - ant.a)) * 0.25;
    const sp = Math.min(d * 0.08, 3);
    ant.x += Math.cos(ant.a) * sp; ant.y += Math.sin(ant.a) * sp; ant.step += sp * 0.5;
  }
  const hx = ant.x + Math.cos(ant.a) * 9, hy = ant.y + Math.sin(ant.a) * 9;
  if (++frames % 3 === 0) hover = carry ? null : wordAt(hx, hy);

  const H = hole(), dh = Math.hypot(ant.x - H.x, ant.y - H.y);   // the hole back to the game
  if (dh > 34) ant.lock = false;
  if (!ant.lock && dh < 16) { ant.lock = true; chrome.runtime.sendMessage({ type: 'back', carry }); setCarry(null); }
  g.fillStyle = '#7a2e12'; g.beginPath(); g.arc(H.x, H.y, 18, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#000'; g.beginPath(); g.arc(H.x, H.y, 16, 0, Math.PI * 2); g.fill();

  for (const id in others) {                             // the others glide towards their last position
    const o = others[id];
    if (Date.now() - o.last > 5000) { delete others[id]; continue; }
    const nx = o.x + (o.tx - o.x) * 0.2, ny = o.y + (o.ty - o.y) * 0.2;
    o.step += Math.hypot(nx - o.x, ny - o.y) * 0.5; o.x = nx; o.y = ny;
    o.a += Math.atan2(Math.sin(o.ta - o.a), Math.cos(o.ta - o.a)) * 0.2;
    drawAnt(o.x - scrollX, o.y - scrollY, o.a, o.step, o.c, 0.5);
  }
  if (hover) {                                           // underline the word that can be taken
    const b = hover.rect; g.strokeStyle = '#7a2e12'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(b.left, b.bottom + 1); g.lineTo(b.right, b.bottom + 1); g.stroke();
  }
  drawAnt(ant.x, ant.y, ant.a, ant.step, carry, 1);
}
requestAnimationFrame(frame);
})();
