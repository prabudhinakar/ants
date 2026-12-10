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
  document.documentElement.setAttribute('data-ants-ext', chrome.runtime.getManifest().version);   // the game now knows the extension is here
  chrome.runtime.sendMessage({ type: 'here' });             // the background now knows where the gallery is open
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
console.log('[ants] the ant is on this page');
let on = true, carry = null;                             // carry: { kind: 'word' | 'image' | 'text', text, img, w, h, src } (or an old plain word)
const label = c => !c ? null : typeof c === 'string' ? c : (c.text || (c.kind === 'image' ? '▧' : ''));
chrome.storage.local.get(['on', 'carry'], r => { on = r.on !== false; carry = r.carry || null; });
chrome.storage.onChanged.addListener(c => {
  if (c.on) on = c.on.newValue !== false;
  if (c.carry) carry = c.carry.newValue || null;
});
let takenAt = 0;
const setCarry = c => {
  if (c && !carry) takenAt = performance.now();
  carry = c; chrome.storage.local.set({ carry: c });
};

const cv = document.createElement('canvas');
Object.assign(cv.style, { position: 'fixed', left: '0', top: '0', width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: '2147483647' });
document.documentElement.appendChild(cv);
const g = cv.getContext('2d');
let VW = 0, VH = 0;
function fit() { const d = devicePixelRatio || 1; VW = innerWidth; VH = innerHeight; cv.width = VW * d; cv.height = VH * d; g.setTransform(d, 0, 0, d, 0, 0); }
fit(); addEventListener('resize', fit);

const ant = { x: innerWidth / 2, y: innerHeight / 2, a: -Math.PI / 2, step: 0, lock: true };
let mx = ant.x, my = ant.y, hover = null, frames = 0;
addEventListener('mousemove', e => { mx = e.clientX; my = e.clientY; turbo = e.shiftKey; }, true);
let turbo = false;                                       // Shift held: the ant runs (as in the gallery)
addEventListener('keydown', e => { if (e.key === 'Shift') turbo = true; }, true);
addEventListener('keyup', e => { if (e.key === 'Shift') turbo = false; }, true);
addEventListener('blur', () => turbo = false);
const AREA = 150 * 110;                                  // every image gets this surface in the gallery (whole, its own proportions)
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
  if (word && word.img) {                                // a cut-out: a word with its look, or a small image
    const b = bmpOf(word);
    if (b) {
      const k = word.kind === 'image' ? Math.min(1, 36 / Math.max(word.w, word.h)) : Math.min(1, 18 / word.h);
      g.shadowColor = 'rgba(0,0,0,0.35)'; g.shadowBlur = 3;
      g.drawImage(b, 15, -word.h * k / 2, word.w * k, word.h * k);
    }
  } else if (label(word)) {
    const t = label(word);
    g.font = '11px Helvetica, Arial, sans-serif'; g.textBaseline = 'middle';
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.strokeText(t, 17, 0);
    g.fillStyle = '#7a2e12'; g.fillText(t, 17, 0);
  }
  g.restore();
}

// a cut-out is kept as a data URL; it is decoded here without loading anything (so no page rule can block it)
const bmps = new Map();                                   // data URL -> decoded picture (null while decoding)
function bmpOf(c) {
  if (!bmps.has(c.img)) {
    bmps.set(c.img, null);
    if (bmps.size > 30) bmps.delete(bmps.keys().next().value);
    try {
      const bin = atob(c.img.split(',')[1]), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const src = c.img;
      createImageBitmap(new Blob([u], { type: c.img.slice(5, c.img.indexOf(';')) })).then(b => { if (bmps.has(src)) bmps.set(src, b); }).catch(() => {});
    } catch (e) {}
  }
  return bmps.get(c.img);
}

// ask the background; null if it could not (the reason goes to the console)
function ask(m) {
  return new Promise(res => {
    try {
      chrome.runtime.sendMessage({ vw: innerWidth, ...m }, r => {
        const err = chrome.runtime.lastError;
        if (err || !r || r.error) { console.warn('[ants] ' + m.type + ' failed:', err ? err.message : r && r.error); res(null); }
        else res(r);
      });
    } catch (e) { console.warn('[ants] ' + m.type + ' failed:', e.message); res(null); }
  });
}
// a photo of the visible page (without the ants), cut by the background
function cut(m) {
  return new Promise(res => {
    cv.style.visibility = 'hidden';
    requestAnimationFrame(() => requestAnimationFrame(() => ask({ type: 'cut', ...m }).then(r => { cv.style.visibility = ''; res(r); })));
  });
}

// ---------- the page's words ----------
const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|SELECT|OPTION)$/, WORDCH = /[\p{L}\p{N}'’-]/u;
const walker = () => document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT,
  { acceptNode: n => n.parentElement && !SKIP.test(n.parentElement.tagName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
const isTaken = n => !!(n.parentElement && n.parentElement.closest('[data-ant-taken]'));

// links, buttons, menus, search suggestions, fields... and anything showing the pointing hand
const CLICKABLE = 'a[href], button, input, select, textarea, label, summary, [contenteditable=""], [contenteditable="true"], [onclick], ' +
  '[role="button"], [role="link"], [role="option"], [role="listbox"], [role="menuitem"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"]';
function clickable(el) {
  if (el.closest(CLICKABLE)) return true;
  for (let e = el; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).cursor === 'pointer') return true;
  return false;
}
function wordAt(x, y) {                                  // the word under a point of the screen
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
  if (!r || !r.startContainer || r.startContainer.nodeType !== 3) return null;
  const n = r.startContainer, t = n.data;
  if (!n.parentElement || SKIP.test(n.parentElement.tagName) || isTaken(n)) return null;
  if (clickable(n.parentElement)) return null;           // what can be clicked stays clickable: its words cannot be taken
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

// ---------- taking: a word with its look, or a whole image the ant walked around ----------
let busy = false, shape = null;                          // shape: the image under the ant's head ({ el })

addEventListener('click', e => {                         // click: take the chosen image, or the word under the ant's head
  if (!on || carry || busy) return;
  const hx = ant.x + Math.cos(ant.a) * 9, hy = ant.y + Math.sin(ant.a) * 9;
  const f = fallenAt(hx, hy);
  if (f) { e.preventDefault(); e.stopPropagation(); fallen.splice(fallen.indexOf(f), 1); setCarry(f.c); return; }
  if (shape) { e.preventDefault(); e.stopPropagation(); takeShape(); return; }
  if (!hover) return;
  e.preventDefault(); e.stopPropagation();
  const h = hover, o = offsetOf(h.node, h.s), b = h.rect;
  hover = null; busy = true;
  const rect = { x: b.left - 3, y: b.top - 2, w: b.width + 6, h: b.height + 4 };
  cut({ rect, k: 2 }).then(c => c || drawnWord(h, rect)).then(c => {   // a photo of the word, or else the word redrawn in its own style
    hide(h.node, h.s, h.e - h.s);
    setCarry({ kind: c ? 'word' : 'text', text: h.text, ...(c || {}), src: location.href });
    pub('take', { o, w: h.text });
    busy = false;
  });
}, true);

// double-click while carrying: the piece falls where the ant's head is, and stays on the page (until the page is left).
// A single click still follows links, so the ant can carry its piece to another page.
const fallen = [];                                       // { c, x, y (in the page), t }
const shrink = c => c.img ? (c.kind === 'image' ? Math.min(1, 36 / Math.max(c.w, c.h)) : Math.min(1, 18 / c.h)) : 1;
function fallenBox(f) {                                  // where a fallen piece is on screen
  const c = f.c, k = shrink(c);
  let w = c.img ? c.w * k : (label(c) || '').length * 6.5, h = c.img ? c.h * k : 14;
  return { x: f.x - scrollX - w / 2, y: f.y - scrollY - h / 2, w, h };
}
function fallenAt(x, y) {
  for (let i = fallen.length - 1; i >= 0; i--) { const b = fallenBox(fallen[i]); if (x > b.x - 3 && x < b.x + b.w + 3 && y > b.y - 3 && y < b.y + b.h + 3) return fallen[i]; }
  return null;
}
addEventListener('dblclick', e => {
  if (!on || !carry || busy || performance.now() - takenAt < 700) return;   // not the second click of the click that took it
  e.preventDefault(); e.stopPropagation();
  const sel = getSelection(); if (sel) sel.removeAllRanges();
  fallen.push({ c: carry, x: ant.x + Math.cos(ant.a) * 9 + scrollX, y: ant.y + Math.sin(ant.a) * 9 + scrollY, t: performance.now() });
  setCarry(null);
}, true);
function drawFallen() {
  const now = performance.now();
  for (const f of fallen) {
    const b = fallenBox(f), p = Math.min(1, (now - f.t) / 300), dy = -(1 - p * p) * 16;   // it falls a little, then lies there
    if (b.y + b.h < -20 || b.y > VH + 20) continue;
    g.save(); g.translate(b.x + b.w / 2, b.y + b.h / 2 + dy); g.rotate((1 - p) * 0.4);
    if (f.c.img) { const bm = bmpOf(f.c); if (bm) { g.shadowColor = 'rgba(0,0,0,0.35)'; g.shadowBlur = 4; g.shadowOffsetY = 2; g.drawImage(bm, -b.w / 2, -b.h / 2, b.w, b.h); } }
    else {
      g.font = '11px Helvetica, Arial, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
      g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.strokeText(label(f.c), 0, 0); g.fillStyle = '#7a2e12'; g.fillText(label(f.c), 0, 0);
    }
    g.restore();
  }
}

// without a photo: the word drawn again with its font, size, colour and background
async function drawnWord(h, r) {
  try {
    const el = h.node.parentElement, cs = getComputedStyle(el);
    let bg = null;
    for (let e = el; e && !bg; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && !/rgba\(.*,\s*0\)$|transparent/.test(c)) bg = c; }
    const k = 2, c = new OffscreenCanvas(Math.round(r.w * k), Math.round(r.h * k)), x = c.getContext('2d');
    x.scale(k, k); x.fillStyle = bg || '#ffffff'; x.fillRect(0, 0, r.w, r.h);
    x.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; x.fillStyle = cs.color; x.textBaseline = 'middle';
    x.fillText(h.text, 3, r.h / 2 + 0.5);
    const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.85 });
    const img = await new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(blob); });
    return { img, w: Math.round(r.w), h: Math.round(r.h) };
  } catch (e) { return null; }
}

// images: as soon as the ant's head is on an image, it lights up (filled, dashed edge). Click: the ant takes the whole image.
// (An image that is also a link can still be taken; the link's text next to it still works.)
// on a list of suggestions, a menu, a drop-down or a window over the page: no image at all
const OVER = '[role="listbox"], [role="option"], [role="combobox"], [role="menu"], [role="menuitem"], [role="dialog"], [role="tooltip"], select, datalist';
function mediaAt(x, y) {                                 // the visible image under a point (not one hidden behind something)
  for (const el of document.elementsFromPoint(x, y)) {   // from the top layer down
    if (el === cv) continue;
    if (el.closest(OVER)) return null;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.9) continue;   // a whole-page background is not an image to take
    if (/^(IMG|VIDEO|CANVAS|svg)$/.test(el.tagName) || /url\(/.test(cs.backgroundImage)) return el;
    const bg = cs.backgroundColor.match(/[\d.]+/g);       // something with a solid background above: what is behind is hidden
    if (bg && (bg.length < 4 || +bg[3] > 0.5) && !/transparent/.test(cs.backgroundColor)) return null;
  }
  return null;
}

function hideImage(el) {                                 // the image is gone, its place stays (the page does not move)
  el.setAttribute('data-ant-taken', '1');
  if (/^(IMG|VIDEO|CANVAS|svg)$/.test(el.tagName)) el.style.visibility = 'hidden';
  else el.style.backgroundImage = 'none';
}
function hideImageBySrc(src) {                           // another ant on this page took this image
  for (const el of document.querySelectorAll('img, video, [style*="background"]')) {
    const bg = (getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/) || [])[1];
    if (el.currentSrc === src || el.src === src || bg === src) hideImage(el);
  }
}
function takeShape() {                                   // the whole image, made the gallery size (160 px on its longest side)
  const el = shape.el, er = el.getBoundingClientRect();
  shape = null;
  if (er.width < 8 || er.height < 8) return;
  const bgUrl = (getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/) || [])[1];
  const src = el.currentSrc || el.src || bgUrl;
  const full = { x: er.left, y: er.top, w: er.width, h: er.height };
  const x0 = Math.max(er.left, 0), y0 = Math.max(er.top, 0), x1 = Math.min(er.right, innerWidth), y1 = Math.min(er.bottom, innerHeight);
  const seen = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };   // the part on screen, for a photo
  busy = true;
  (src && typeof src === 'string' ? ask({ type: 'cutimg', src, el: full, rect: full, area: AREA }) : Promise.resolve(null))   // the picture file, whole
    .then(c => c || cut({ rect: seen, area: AREA, k: 1 }))   // or else a photo of the screen
    .then(c => {
      busy = false;
      if (!c) return;
      hideImage(el);                                     // an empty space stays, of the same size
      setCarry({ kind: 'image', text: '', ...c, src: location.href });
      if (src && typeof src === 'string') pub('takeimg', { s: src });
    });
}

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
let net = { sub() {}, pub() {} };                       // if this page refuses the relay, the ant still works alone
try { net = mqtt(BROKER, 'ant-' + ID, { topic: BASE + 'leave', payload: ID }, (topic, payload) => {
  const kind = topic.split('/').pop();
  if (kind === 'leave') { let id = payload; try { id = JSON.parse(payload).id || payload; } catch (e) {} delete others[id]; return; }
  let m; try { m = JSON.parse(payload); } catch (e) { return; }
  if (m.id === ID) return;
  if (kind === 'take') hideAt(m.o, m.w);
  if (kind === 'takeimg' && typeof m.s === 'string') hideImageBySrc(m.s);
  if (kind === 'state') {
    const o = others[m.id] || (others[m.id] = { x: m.x, y: m.y, a: m.a, step: 0 });
    Object.assign(o, { tx: m.x, ty: m.y, ta: m.a, c: m.c, last: Date.now() });
  }
}); net.sub(BASE + '#'); } catch (e) { console.warn('[ants] no relay on this page: alone here', e); }
function pub(kind, data) { net.pub(BASE + kind, JSON.stringify({ id: ID, ...data })); }
setInterval(() => { if (on) pub('state', { x: Math.round(ant.x + scrollX), y: Math.round(ant.y + scrollY), a: Math.round(ant.a * 100) / 100, c: label(carry) }); }, 100);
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
    const sp = turbo ? Math.min(d * 0.3, 11) : Math.min(d * 0.08, 3);   // turbo: catches the pointer almost at once, about 4 times faster
    ant.x += Math.cos(ant.a) * sp; ant.y += Math.sin(ant.a) * sp; ant.step += sp * 0.5;
  }
  const hx = ant.x + Math.cos(ant.a) * 9, hy = ant.y + Math.sin(ant.a) * 9;
  if (++frames % 3 === 0) {
    hover = carry || busy ? null : wordAt(hx, hy);
    const el = carry || busy || hover ? null : mediaAt(hx, hy);
    shape = el ? { el } : null;
  }
  if (shape) {                                           // the image under the ant's head, lit up: click to take it
    const r = shape.el.getBoundingClientRect();
    g.save(); g.setLineDash([5, 4]); g.strokeStyle = '#7a2e12'; g.lineWidth = 2; g.fillStyle = 'rgba(122,46,18,0.28)';
    g.fillRect(r.left, r.top, r.width, r.height); g.strokeRect(r.left, r.top, r.width, r.height); g.restore();
  }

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
  drawFallen();
  drawAnt(ant.x, ant.y, ant.a, ant.step, carry, 1);
}
requestAnimationFrame(frame);
})();
