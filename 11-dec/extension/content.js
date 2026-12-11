// Ants Playing the Web: the plugin, in every page.
// On the nest page it only passes messages between the nest and the background.
// On any other page it draws the ant and lets it take the page's real words and images (a blank stays, for every ant on that page).
// Settings (popup): the ant follows the pointer or eats by itself; clicks to take and to drop; what it may take; blocks; sharing; the hole's corner.
// What an ant puts down on a page becomes a block: ants can push it around and pick it up again.
// A hole in the bottom right corner leads back to the nest. Ants on the same page see each other (the nest's server relays them).
(() => {
if (window.__ants) return;
window.__ants = true;

// ---------- ON THE NEST PAGE: a bridge ----------
if (document.documentElement.hasAttribute('data-ants-game')) {
  document.documentElement.setAttribute('data-ants-ext', chrome.runtime.getManifest().version);   // the nest now knows the plugin is here
  chrome.runtime.sendMessage({ type: 'here' });             // the background now knows where the nest is open
  window.addEventListener('message', e => {
    if (e.source === window && e.data && 'antsCarry' in e.data) chrome.storage.local.set({ carry: e.data.antsCarry || null });   // going to the credits page
    if (e.source === window && e.data && e.data.antsGo) chrome.runtime.sendMessage({ type: 'go', ...e.data.antsGo, gameUrl: location.href });
  });
  chrome.runtime.onMessage.addListener(m => { if (m.type === 'back') window.postMessage({ antsBack: { carry: m.carry } }, '*'); });
  chrome.storage.local.get('pendingBack', r => {          // the nest was reopened for an ant coming back
    if (r.pendingBack) { window.postMessage({ antsBack: r.pendingBack }, '*'); chrome.storage.local.remove('pendingBack'); }
  });
  return;
}

// ---------- ANYWHERE ELSE: the ant ----------
const DEF = globalThis.ANTS_DEFAULTS || {};
let masterOn = true, on = true, cfg = { ...DEF }, carry = null, nestBase = '';   // carry: { kind: 'word' | 'image' | 'text', text, img (preview), full (the original, on the server), w, h, src }
const isCredits = document.documentElement.hasAttribute('data-ants-credits');   // the credits page is a page like any other, but its hole leads straight back to the nest
const label = c => !c ? null : typeof c === 'string' ? c : (c.text || (c.kind === 'image' ? '▧' : ''));
function recalc() {                                      // on: the ants are on, and not off on this site
  on = masterOn && !(cfg.offSites || []).includes(location.hostname);
  if (isCredits) { if (on) document.documentElement.setAttribute('data-ants-ext', chrome.runtime.getManifest().version); else document.documentElement.removeAttribute('data-ants-ext'); }
  plan = null;
  if (on && cfg.share) connectNet(); else if (ws) { try { ws.close(); } catch (e) {} }
}
chrome.storage.local.get(['on', 'cfg', 'carry', 'nest'], r => {
  masterOn = r.on !== false; cfg = { ...DEF, ...(r.cfg || {}) }; carry = r.carry || null;
  nestBase = (r.nest || globalThis.ANTS_NEST || '').replace(/\/+$/, '');
  recalc();
});
chrome.storage.onChanged.addListener(c => {
  if (c.on) masterOn = c.on.newValue !== false;
  if (c.cfg) cfg = { ...DEF, ...(c.cfg.newValue || {}) };
  if (c.on || c.cfg) recalc();
  if (c.carry) carry = c.carry.newValue || null;
});
let takenAt = 0, takenHere = false;                      // takenHere: the piece the ant carries was taken on this page
const setCarry = c => {
  if (c && !carry) takenAt = performance.now();
  carry = c; chrome.storage.local.set({ carry: c });
};
const plainOf = c => ({ kind: c.kind || 'text', text: c.text || '', img: c.img, full: c.full, w: c.w, h: c.h, src: c.src });
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const cv = document.createElement('canvas');
Object.assign(cv.style, { position: 'fixed', left: '0', top: '0', width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: '2147483647' });
document.documentElement.appendChild(cv);
const g = cv.getContext('2d');
let VW = 0, VH = 0;
function fit() { const d = devicePixelRatio || 1; VW = innerWidth; VH = innerHeight; cv.width = VW * d; cv.height = VH * d; g.setTransform(d, 0, 0, d, 0, 0); }
fit(); addEventListener('resize', fit);

const ant = { x: innerWidth / 2, y: innerHeight / 2, a: -Math.PI / 2, step: 0, lock: true, alert: 0, moved: 0 };
let mx = ant.x, my = ant.y, mouseAt = 0, hover = null, frames = 0, turbo = false, pushing = false, stillKey = null, stillT = 0;
let plan = null;
addEventListener('mousemove', e => { if (Math.hypot(e.clientX - mx, e.clientY - my) > 2) mouseAt = performance.now(); mx = e.clientX; my = e.clientY; turbo = e.shiftKey; }, true);
addEventListener('keydown', e => { if (e.key === 'Shift') turbo = true; }, true);
addEventListener('keyup', e => { if (e.key === 'Shift') turbo = false; }, true);
addEventListener('blur', () => turbo = false);
const hole = () => ({ x: cfg.corner && cfg.corner.includes('l') ? 60 : VW - 60, y: cfg.corner && cfg.corner.includes('t') ? 50 : VH - 50 });   // the hole, in the chosen corner
const SPD = () => ({ slow: 0.6, normal: 1, fast: 1.6 })[cfg.speed] || 1, PF = () => ({ calm: 2.5, normal: 1, busy: 0.3 })[cfg.appetite] || 1;
const headOf = () => ({ x: ant.x + Math.cos(ant.a) * 9, y: ant.y + Math.sin(ant.a) * 9 });

// ---------- the drawing: Nouria's charcoal ant, cut into body, legs and antennae (same as in the nest) ----------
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

function drawAnt(x, y, a, step, word, alpha, alert) {    // alert (0..1): the antennae search faster when something is close
  if (!art) return;                                      // no stand-in ant: it appears when its drawing is ready
  g.save(); g.translate(x, y); g.rotate(a); g.globalAlpha = alpha;
  if (art) {
    const s = Math.sin(step * 0.25) * 0.3, t = performance.now() / (450 - 220 * (alert || 0));
    g.save(); g.rotate(Math.PI / 2); g.scale(art.k, art.k); g.translate(-art.cx, -art.cy);
    g.shadowColor = 'rgba(0,0,0,0.25)'; g.shadowBlur = 3; g.shadowOffsetY = 1.5;   // a faint soft shadow, as if it stood on the page
    g.drawImage(art.body, 0, 0);
    for (const p of art.parts) {
      const r = p.antenna ? (0.09 + 0.2 * (alert || 0)) * Math.sin(t + p.side * 1.3) : p.side * (p.group ? s : -s);
      g.save(); g.translate(p.px, p.py); g.rotate(r); g.translate(-p.px, -p.py); g.drawImage(p.img, 0, 0); g.restore();
    }
    g.restore();
  }
  g.shadowColor = 'transparent';
  if (word && word.img) {                                // a cut-out: a word with its look, or a small image
    const b = bmpOf(word);
    if (b) {
      const k = shrink(word);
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
const shrink = c => c.img ? (c.kind === 'image' ? Math.min(1, 36 / Math.max(c.w, c.h)) : Math.min(1, 18 / c.h)) : 1;   // size in the mandibles

// a cut-out is kept as a data URL; it is decoded here without loading anything (so no page rule can block it)
const bmps = new Map();                                   // data URL -> decoded picture (null while decoding)
function bmpOf(c) {
  if (!c.img) return null;
  if (!bmps.has(c.img)) {
    bmps.set(c.img, null);
    if (bmps.size > 60) bmps.delete(bmps.keys().next().value);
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
function cut(m) {                                        // a photo of the visible page (without the ants), cut by the background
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
  if (cfg.takeWords === false) return null;
  const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
  if (!r || !r.startContainer || r.startContainer.nodeType !== 3) return null;
  const n = r.startContainer, t = n.data;
  if (!n.parentElement || SKIP.test(n.parentElement.tagName) || isTaken(n)) return null;
  if (cfg.links !== 'take' && clickable(n.parentElement)) return null;   // what can be clicked stays clickable: its words cannot be taken (unless you chose so)
  let s = r.startOffset, e = s;
  while (s > 0 && WORDCH.test(t[s - 1])) s--;
  while (e < t.length && WORDCH.test(t[e])) e++;
  if (e <= s) return null;
  const rg = document.createRange(); rg.setStart(n, s); rg.setEnd(n, e);
  const b = rg.getBoundingClientRect();
  if (x < b.left - 1 || x > b.right + 1 || y < b.top - 1 || y > b.bottom + 1) return null;
  return { node: n, s, e, text: t.slice(s, e), rect: b };
}
function offsetOf(node, s) {                             // a word is found again by its place in all the text of the page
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

// ---------- images ----------
// on a list of suggestions, a menu, a drop-down or a window over the page: no image at all
const OVER = '[role="listbox"], [role="option"], [role="combobox"], [role="menu"], [role="menuitem"], [role="dialog"], [role="tooltip"], select, datalist';
function mediaAt(x, y) {                                 // the visible image under a point (not one hidden behind something)
  if (cfg.takeImages === false) return null;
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

// ---------- taking ----------
let busy = false, shape = null;                          // shape: the image under the ant's head ({ el })
function takeWord(h) {                                   // a word with its look
  const o = offsetOf(h.node, h.s), b = h.rect;
  hover = null; busy = true;
  const rect = { x: b.left - 3, y: b.top - 2, w: b.width + 6, h: b.height + 4 };
  (plainLook(h.node.parentElement) ? drawnWord(h, rect) : cut({ rect, k: 2 }).then(c => c || drawnWord(h, rect))).then(c => {   // plain text: redrawn at once (no screenshot, the ant stays, no flicker); fancy text: a photo of it
    hide(h.node, h.s, h.e - h.s);
    setCarry({ kind: c ? 'word' : 'text', text: h.text, ...(c || {}), src: location.href });
    takenHere = true;
    pub('take', { o, w: h.text });
    busy = false;
  });
}
function takeShape() {                                   // the whole image, with its own pixels
  const el = shape.el, er = el.getBoundingClientRect();
  shape = null;
  if (er.width < 8 || er.height < 8) return;
  const bgUrl = (getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/) || [])[1];
  const src = el.currentSrc || el.src || bgUrl;
  const full = { x: er.left, y: er.top, w: er.width, h: er.height };
  const x0 = Math.max(er.left, 0), y0 = Math.max(er.top, 0), x1 = Math.min(er.right, innerWidth), y1 = Math.min(er.bottom, innerHeight);
  const seen = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };   // the part on screen, for a photo
  busy = true;
  (src && typeof src === 'string' ? ask({ type: 'cutimg', src }) : Promise.resolve(null))   // the picture file, with its original pixels
    .then(c => c || cut({ rect: seen, k: 4, image: true }))   // or else a photo of the screen, at the screen's own sharpness
    .then(c => {
      busy = false;
      if (!c) return;
      hideImage(el);
      setCarry({ kind: 'image', text: '', ...c, src: location.href });
      takenHere = true;
      if (src && typeof src === 'string') pub('takeimg', { s: src });
    });
}
function plainLook(el) {                                 // ordinary text: one colour, no shadow, stroke, gradient, filter or picture behind it
  try {
    const cs = getComputedStyle(el);
    if (cs.textShadow !== 'none' || cs.filter !== 'none' || parseFloat(cs.webkitTextStrokeWidth) > 0 || /rgba\(.*,\s*0\)|transparent/.test(cs.color)) return false;
    if (cs.webkitBackgroundClip === 'text' || cs.backgroundClip === 'text') return false;
    for (let e = el, i = 0; e && e !== document.documentElement && i < 5; e = e.parentElement, i++) if (getComputedStyle(e).backgroundImage !== 'none') return false;
    return true;
  } catch (e) { return false; }
}
async function drawnWord(h, r) {                         // without a photo: the word drawn again with its font, size, colour and background
  try {
    const el = h.node.parentElement, cs = getComputedStyle(el);
    let bg = null;
    for (let e = el; e && !bg; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && !/rgba\(.*,\s*0\)$|transparent/.test(c)) bg = c; }
    const k = 2, c = new OffscreenCanvas(Math.round(r.w * k), Math.round(r.h * k)), x = c.getContext('2d');
    x.scale(k, k); x.fillStyle = bg || '#ffffff'; x.fillRect(0, 0, r.w, r.h);
    x.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; x.fillStyle = cs.color; x.textBaseline = 'middle';
    if (cs.letterSpacing && cs.letterSpacing !== 'normal') try { x.letterSpacing = cs.letterSpacing; } catch (e) {}
    const tt = cs.textTransform, txt = tt === 'uppercase' ? h.text.toUpperCase() : tt === 'lowercase' ? h.text.toLowerCase() : tt === 'capitalize' ? h.text.replace(/^./, m => m.toUpperCase()) : h.text;
    x.fillText(txt, 3, r.h / 2 + 0.5);
    const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.85 });
    const img = await new Promise(res => { const f = new FileReader(); f.onload = () => res(f.result); f.readAsDataURL(blob); });
    return { img, w: Math.round(r.w), h: Math.round(r.h) };
  } catch (e) { return null; }
}

// ---------- BLOCKS: what an ant puts down on a page is a thing that can be pushed ----------
// Pieces are solid: the ant does not pass through them, it pushes them (they slide a little, turn a little when pushed off-centre,
// stop against each other). Click on a piece: the ant picks it up again. Double-click while carrying: the ant puts its piece down.
const blocks = new Map();                                // id -> { id, c, x, y, r, vx, vy, av, w, h, born, local, touched, sentAt, sx, sy, sr, tx, ty, tr }
const dust = [];                                         // { x, y, vx, vy, t, life, s } (page coordinates)
const newId = () => ID + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
function blockSize(c) {
  const k = shrink(c);
  if (c.img) return { w: c.w * k, h: c.h * k };
  g.font = '11px Helvetica, Arial, sans-serif';
  return { w: g.measureText(label(c) || '').width + 4, h: 14 };
}
function addBlock(id, c, x, y, r, fresh) {
  if (blocks.has(id)) return blocks.get(id);
  const s = blockSize(c), now = performance.now();
  const b = { id, c, x, y, r, vx: 0, vy: 0, av: 0, w: s.w, h: s.h, born: fresh ? now : now - 1000, local: 0, touched: 0, sentAt: 0, sx: x, sy: y, sr: r };
  blocks.set(id, b);
  return b;
}
function puff(x, y, n) { for (let i = 0; i < n; i++) dust.push({ x, y, vx: rand(-0.7, 0.7), vy: rand(-0.7, 0.2), t: performance.now(), life: rand(350, 650), s: rand(1.2, 2.6) }); }
function dropPiece() {                                   // put the carried piece down just in front of the ant
  const c = plainOf(carry), s = blockSize(c), reach = Math.max(s.w, s.h) / 2 + 14;
  const x = ant.x + scrollX + Math.cos(ant.a) * reach, y = ant.y + scrollY + Math.sin(ant.a) * reach, r = rand(-0.25, 0.25);
  const b = addBlock(newId(), c, x, y, r, true);
  puff(x, y + s.h / 2, 7);
  pub('block', { b: { id: b.id, c, x: Math.round(x), y: Math.round(y), r } });
  takenHere = false;
  setCarry(null);
}
function blockAt(x, y) {                                 // the block under a point of the screen (the one on top first)
  const list = [...blocks.values()];
  for (let i = list.length - 1; i >= 0; i--) {
    const b = list[i], dx = x + scrollX - b.x, dy = y + scrollY - b.y;
    if (Math.abs(dx) < b.w / 2 + 3 && Math.abs(dy) < b.h / 2 + 3) return b;
  }
  return null;
}
function stepBlocks() {
  const now = performance.now(), R = 8, list = [...blocks.values()];
  const docW = Math.max(document.documentElement.scrollWidth, innerWidth), docH = Math.max(document.documentElement.scrollHeight, innerHeight);
  const ax = ant.x + scrollX + Math.cos(ant.a) * 3, ay = ant.y + scrollY + Math.sin(ant.a) * 3;
  let near = 1e9, push = false;
  for (const b of list) {
    if (b.tx !== undefined && now - b.local > 400) { b.x += (b.tx - b.x) * 0.3; b.y += (b.ty - b.y) * 0.3; b.r += (b.tr - b.r) * 0.3; }   // pushed by another ant: follow it
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const b of cfg.blocks === false ? [] : list) {   // the ant is a small disc: it cannot pass through, it pushes
      const hw = b.w / 2, hh = b.h / 2, dx = ax - b.x, dy = ay - b.y, cx = clamp(dx, -hw, hw), cy = clamp(dy, -hh, hh);
      let nx = dx - cx, ny = dy - cy, d = Math.hypot(nx, ny);
      if (pass === 0) near = Math.min(near, d);
      if (d >= R) continue;
      if (d < 1e-6) { const ox = hw - Math.abs(dx), oy = hh - Math.abs(dy); if (ox < oy) { nx = Math.sign(dx) || 1; ny = 0; d = -ox; } else { nx = 0; ny = Math.sign(dy) || 1; d = -oy; } }
      else { nx /= d; ny /= d; }
      const pen = R - d;
      b.x -= nx * pen; b.y -= ny * pen; b.vx -= nx * pen * 0.25; b.vy -= ny * pen * 0.25;
      b.av += (cx * -ny - cy * -nx) * pen * 0.0009;      // pushed off-centre: it turns a little
      b.local = b.touched = now; push = true;
    }
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {   // pieces do not lie on each other
      const a = list[i], b = list[j], ox = (a.w + b.w) / 2 - Math.abs(a.x - b.x), oy = (a.h + b.h) / 2 - Math.abs(a.y - b.y);
      if (ox <= 0 || oy <= 0) continue;
      if (ox < oy) { const s = Math.sign(a.x - b.x) || 1; a.x += s * ox / 2; b.x -= s * ox / 2; const t = a.vx; a.vx = b.vx * 0.6; b.vx = t * 0.6; }
      else { const s = Math.sign(a.y - b.y) || 1; a.y += s * oy / 2; b.y -= s * oy / 2; const t = a.vy; a.vy = b.vy * 0.6; b.vy = t * 0.6; }
      a.touched = b.touched = Math.max(a.touched, b.touched);
    }
  }
  for (const b of list) {                                // slide to a stop
    b.x += b.vx; b.y += b.vy; b.r += b.av;
    b.vx *= 0.86; b.vy *= 0.86; b.av *= 0.9;
    if (Math.abs(b.vx) < 0.02) b.vx = 0;
    if (Math.abs(b.vy) < 0.02) b.vy = 0;
    b.x = clamp(b.x, b.w / 2, docW - b.w / 2); b.y = clamp(b.y, b.h / 2, docH - b.h / 2);
    if (now - b.touched < 1500 && now - b.sentAt > 100 && (Math.hypot(b.x - b.sx, b.y - b.sy) > 0.3 || Math.abs(b.r - b.sr) > 0.01)) {   // tell the others where it went
      b.sentAt = now; b.sx = b.x; b.sy = b.y; b.sr = b.r;
      pub('bmove', { id: b.id, x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, r: Math.round(b.r * 100) / 100 });
    }
  }
  pushing = push;
  ant.alert += ((near < 18 ? 1 : 0) - ant.alert) * 0.15;   // the antennae search faster near a piece
  if (push && frames % 7 === 0 && Math.abs(ant.step - (stepBlocks.last || 0)) > 0.5) puff(ax + Math.cos(ant.a) * 8, ay + Math.sin(ant.a) * 8, 1);
  stepBlocks.last = ant.step;
}
function drawBlocks() {
  const now = performance.now(), head = headOf();
  const under = !carry && !busy ? blockAt(head.x, head.y) : null;
  for (const b of blocks.values()) {
    const sx = b.x - scrollX, sy = b.y - scrollY;
    if (sx + b.w < -40 || sx - b.w > VW + 40 || sy + b.h < -40 || sy - b.h > VH + 40) continue;
    const land = Math.max(0, 1 - (now - b.born) / 260);  // it settles when put down
    g.save(); g.translate(sx, sy - land * 6); g.rotate(b.r); g.scale(1 + land * 0.12, 1 + land * 0.12);
    g.shadowColor = 'rgba(0,0,0,0.38)'; g.shadowBlur = 4 + land * 6; g.shadowOffsetY = 2 + land * 4;
    if (b.c.img) { const bm = bmpOf(b.c); if (bm) g.drawImage(bm, -b.w / 2, -b.h / 2, b.w, b.h); }
    else { g.font = '11px Helvetica, Arial, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.strokeText(label(b.c), 0, 0); g.fillStyle = '#7a2e12'; g.fillText(label(b.c), 0, 0); }
    g.shadowColor = 'transparent';
    if (b === under) { g.setLineDash([4, 3]); g.strokeStyle = '#7a2e12'; g.lineWidth = 1.5; g.strokeRect(-b.w / 2 - 3, -b.h / 2 - 3, b.w + 6, b.h + 6); }   // it can be picked up
    g.restore();
  }
  for (let i = dust.length - 1; i >= 0; i--) {
    const p = dust[i], k = (now - p.t) / p.life;
    if (k >= 1) { dust.splice(i, 1); continue; }
    p.x += p.vx; p.y += p.vy; p.vx *= 0.96; p.vy *= 0.96;
    g.globalAlpha = 0.45 * (1 - k); g.fillStyle = '#8a7660'; g.beginPath(); g.arc(p.x - scrollX, p.y - scrollY, p.s * (1 + k), 0, 7); g.fill();
  }
  g.globalAlpha = 1;
}

function doTake() {                                      // take what is lit under the ant's head: the image, or the word
  if (shape) { takeShape(); return true; }
  if (hover) { takeWord(hover); return true; }
  return false;
}
addEventListener('click', e => {
  if (!on || busy) return;
  if (carry) {                                           // one click puts the piece down, unless the click is meant for a link or a button
    if (cfg.dropClicks !== 2 && performance.now() - takenAt > 350 && !clickable(e.target)) { e.preventDefault(); e.stopPropagation(); dropPiece(); }
    return;
  }
  const hd = headOf(), b = blockAt(hd.x, hd.y);
  if (b) { e.preventDefault(); e.stopPropagation(); blocks.delete(b.id); pub('unblock', { id: b.id }); takenHere = true; puff(b.x, b.y, 4); setCarry(plainOf(b.c)); return; }   // one click picks a piece up again
  if (cfg.takeClicks === 1 && (shape || hover)) { e.preventDefault(); e.stopPropagation(); doTake(); }
}, true);
addEventListener('dblclick', e => {
  if (!on || busy) return;
  if (carry) {
    if (cfg.dropClicks === 2 && performance.now() - takenAt > 700) { e.preventDefault(); e.stopPropagation(); const sel = getSelection(); if (sel) sel.removeAllRanges(); dropPiece(); }
    return;
  }
  if (cfg.takeClicks === 2 && (shape || hover)) { e.preventDefault(); e.stopPropagation(); const sel = getSelection(); if (sel) sel.removeAllRanges(); doTake(); }
}, true);

// ---------- the other ants on this page (the nest's server) ----------
const ID = Math.random().toString(36).slice(2, 8);
let key = 0; for (const c of location.host + location.pathname) key = (key * 31 + c.charCodeAt(0)) >>> 0;
const others = {};
let ws = null, wsOpen = false, fails = 0;
function connectNet() {
  if (ws || !nestBase || fails >= 3 || !on || !cfg.share) return;
  try { ws = new WebSocket(nestBase.replace(/^http/, 'ws') + '/ws?room=w/' + key.toString(36).slice(0, 12) + '&id=' + ID); } catch (e) { ws = null; fails = 3; return; }
  const mine = ws;
  mine.onopen = () => { wsOpen = true; fails = 0; };
  mine.onclose = () => { if (ws === mine) { const was = wsOpen; ws = null; wsOpen = false; fails = was ? 0 : fails + 1; setTimeout(connectNet, 4000 * Math.max(1, fails)); } };   // a page that refuses the relay: the ant works alone
  mine.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.t === 'hello') {
      for (const t of m.taken || []) { if (t.w !== undefined) hideAt(t.o, t.w); else if (t.s) hideImageBySrc(t.s); }
      for (const b of m.blocks || []) addBlock(b.id, b.c, b.x, b.y, b.r, false);
    }
    else if (m.t === 'leave') delete others[m.id];
    else if (m.t === 'take') hideAt(m.o, m.w);
    else if (m.t === 'takeimg' && typeof m.s === 'string') hideImageBySrc(m.s);
    else if (m.t === 'block' && m.b) addBlock(m.b.id, m.b.c, m.b.x, m.b.y, m.b.r, true);
    else if (m.t === 'bmove') { const b = blocks.get(m.id); if (b) { b.tx = m.x; b.ty = m.y; b.tr = m.r; } }
    else if (m.t === 'unblock') { const b = blocks.get(m.id); if (b) { puff(b.x, b.y, 3); blocks.delete(m.id); } }
    else if (m.t === 'state') {
      const o = others[m.id] || (others[m.id] = { x: m.x, y: m.y, a: m.a, step: 0, buf: [] });
      o.buf.push({ t: performance.now(), x: m.x, y: m.y, a: m.a }); if (o.buf.length > 12) o.buf.shift();
      Object.assign(o, { c: m.c, last: Date.now() });
    }
  };
}
function pub(t, data) { if (ws && wsOpen) ws.send(JSON.stringify({ t, ...data })); }
setInterval(() => { if (on && cfg.share) pub('state', { x: Math.round(ant.x + scrollX), y: Math.round(ant.y + scrollY), a: Math.round(ant.a * 100) / 100, c: label(carry) }); }, 50);
addEventListener('pagehide', () => { try { ws && ws.close(); } catch (e) {} });

// ---------- EATING BY ITSELF (mode "auto") ----------
// The ant looks at what is on the screen, chooses a word or an image, walks to it, takes it and carries it to the hole.
// A piece it arrived with (from the nest) it first puts down somewhere on the page. Moving the mouse takes over for a moment.
let pauseUntil = performance.now() + 1200;
const steering = () => cfg.mode !== 'auto' || (cfg.steer !== false && performance.now() - mouseAt < 1800);
function choosePlan() {
  const now = performance.now(), words = [], pics = [];
  for (let i = 0; i < 70; i++) { const w = wordAt(rand(24, VW - 24), rand(24, VH - 24)); if (w && w.text.length >= 3) words.push(w); }
  for (const el of document.querySelectorAll('img, video, canvas, svg')) {
    if (el.closest('[data-ant-taken]') || el === cv) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40 || r.right < 0 || r.bottom < 0 || r.left > VW || r.top > VH) continue;
    const cx = clamp(r.left + r.width / 2, 2, VW - 2), cy = clamp(r.top + r.height / 2, 2, VH - 2);
    if (mediaAt(cx, cy) === el) pics.push(el);
  }
  if (pics.length && (!words.length || Math.random() < 0.35)) return { kind: 'image', el: pics[Math.floor(Math.random() * pics.length)], until: now + 15000 };
  if (words.length) { const w = words[Math.floor(Math.random() * words.length)]; return { kind: 'word', node: w.node, s: w.s, e: w.e, text: w.text, until: now + 15000 }; }
  return { kind: 'wander', x: rand(40, VW - 40), y: rand(40, VH - 40), until: now + 5000 };
}
function autoTarget() {                                  // where the ant walks now (null: it waits)
  const now = performance.now(), hd = headOf();
  if (busy) return null;
  if (carry) {
    if (takenHere) { plan = null; return hole(); }       // it took something here: down the hole
    if (!plan || plan.kind !== 'drop') plan = { kind: 'drop', x: rand(0.15, 0.8) * VW, y: rand(0.2, 0.75) * VH, until: now + 9000 };
    if (Math.hypot(hd.x - plan.x, hd.y - plan.y) < 14 || now > plan.until) { plan = null; pauseUntil = now + 1500 * PF(); dropPiece(); return null; }
    return plan;
  }
  if (plan && plan.kind === 'drop') plan = null;         // the piece it meant to put down is gone (put down some other way)
  if (now < pauseUntil) return null;
  if (!plan || now > plan.until) plan = choosePlan();
  if (plan.kind === 'wander') { if (Math.hypot(hd.x - plan.x, hd.y - plan.y) < 10) { plan = null; pauseUntil = now + 600 * PF(); return null; } return plan; }
  let x, y;
  if (plan.kind === 'word') {
    if (!plan.node.isConnected || isTaken(plan.node)) { plan = null; return null; }
    const rg = document.createRange(); rg.setStart(plan.node, plan.s); rg.setEnd(plan.node, plan.e);
    const b = rg.getBoundingClientRect();
    x = b.left + b.width / 2; y = b.top + b.height / 2;
    if (b.width === 0 || y < 0 || y > VH || x < 0 || x > VW) { plan = null; return null; }
    if (Math.hypot(hd.x - x, hd.y - y) < 6) {
      const w = wordAt(x, y), p = plan; plan = null; pauseUntil = now + 500 * PF();
      if (w && w.text === p.text) takeWord(w);
      return null;
    }
  } else {
    const el = plan.el;
    if (!el.isConnected || el.closest('[data-ant-taken]')) { plan = null; return null; }
    const r = el.getBoundingClientRect();
    x = clamp(r.left + r.width / 2, 4, VW - 4); y = clamp(r.top + r.height / 2, 4, VH - 4);
    if (r.width < 8 || r.height < 8 || r.right < 0 || r.bottom < 0 || r.left > VW || r.top > VH) { plan = null; return null; }
    if (Math.hypot(hd.x - x, hd.y - y) < 8) { plan = null; pauseUntil = now + 500 * PF(); if (mediaAt(x, y) === el) { shape = { el }; takeShape(); } return null; }
  }
  return { x, y };
}

// ---------- every frame ----------
let lastF = performance.now(), dt = 1, stillAt = { x: 0, y: 0 };
function frame() {
  requestAnimationFrame(frame);
  const nowF = performance.now(); dt = Math.min(3, Math.max(0.25, (nowF - lastF) / 16.667)); lastF = nowF;   // movement by time: the same on every screen
  g.clearRect(0, 0, VW, VH);
  if (!on) return;
  const manual = steering(), px0 = ant.x, py0 = ant.y;
  let tgt = null;
  if (manual) tgt = { x: mx, y: my }; else if (document.visibilityState === 'visible') tgt = autoTarget();
  if (tgt) {
    const d = Math.hypot(tgt.x - ant.x, tgt.y - ant.y);
    const hh = headOf(), dh = Math.hypot(hh.x - tgt.x, hh.y - tgt.y);   // measured from the head: it comes to rest with its head on the pointer
    if (manual) { if (ant.go ? dh < 5 : dh > 12) ant.go = !ant.go; } else ant.go = d > 3;   // follows from 12 px away and stops at 5: a trembling hand does not move (or turn) the ant
    if (ant.go) {
      const t = Math.atan2(tgt.y - ant.y, tgt.x - ant.x);
      ant.a += Math.atan2(Math.sin(t - ant.a), Math.cos(t - ant.a)) * (1 - Math.pow(0.75, dt));
      let sp = manual ? (turbo ? Math.min(d * 0.3, 11) : Math.min(d * 0.08, 3)) : Math.min(2.2, d * 0.12 + 0.6);   // turbo: catches the pointer almost at once
      sp *= SPD();
      if (pushing) sp *= 0.6;                            // pushing a piece is slower
      sp = Math.min(sp * dt, d);
      ant.x += Math.cos(ant.a) * sp; ant.y += Math.sin(ant.a) * sp; ant.step += sp * 0.5;
    }
  }
  ant.moved = Math.hypot(ant.x - px0, ant.y - py0);
  const hd = headOf();
  if (++frames % 3 === 0) {
    hover = carry || busy || !manual ? null : wordAt(hd.x, hd.y);
    const el = carry || busy || hover || !manual ? null : mediaAt(hd.x, hd.y);
    shape = el ? { el } : null;
  }
  stepBlocks();
  if (cfg.takeClicks === 0 && manual && !carry && !busy && (hover || shape)) {   // "hold still": the ant takes what it stands on after a second
    const now = performance.now(), k = hover ? hover.text + Math.round(hover.rect.left) + Math.round(hover.rect.top) : shape.el;
    if (stillKey !== k) { stillKey = k; stillT = now; stillAt = { x: hd.x, y: hd.y }; }
    if (Math.hypot(hd.x - stillAt.x, hd.y - stillAt.y) > 14) { stillT = now; stillAt = { x: hd.x, y: hd.y }; }   // a trembling hand is fine: only leaving a small circle starts over
    const p = Math.min(1, (now - stillT) / 1000);
    g.lineWidth = 2.5; g.lineCap = 'round'; g.strokeStyle = 'rgba(122,46,18,0.25)'; g.beginPath(); g.arc(hd.x, hd.y - 24, 8, 0, 7); g.stroke();
    g.strokeStyle = '#7a2e12'; g.beginPath(); g.arc(hd.x, hd.y - 24, 8, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2); g.stroke();
    if (p >= 1) { stillKey = null; doTake(); }
  } else stillKey = null;
  if (shape) {                                           // the image under the ant's head, lit up: click to take it
    const r = shape.el.getBoundingClientRect();
    g.save(); g.setLineDash([5, 4]); g.strokeStyle = '#7a2e12'; g.lineWidth = 2; g.fillStyle = 'rgba(122,46,18,0.28)';
    g.fillRect(r.left, r.top, r.width, r.height); g.strokeRect(r.left, r.top, r.width, r.height); g.restore();
  }

  const H = hole(), dh = Math.hypot(ant.x - H.x, ant.y - H.y);   // the hole back to the nest
  if (dh > 34) ant.lock = false;
  if (!ant.lock && dh < 16) {
    ant.lock = true; const c = carry; setCarry(null); takenHere = false;
    if (isCredits) chrome.storage.local.set({ pendingBack: { carry: c, credits: true } }, () => { location.href = '/'; });   // the credits page is the nest's own: the ant walks straight back
    else chrome.runtime.sendMessage({ type: 'back', carry: c });
  }
  g.fillStyle = '#7a2e12'; g.beginPath(); g.arc(H.x, H.y, 18, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#000'; g.beginPath(); g.arc(H.x, H.y, 16, 0, Math.PI * 2); g.fill();

  for (const id in others) {                             // the others glide towards their last position
    const o = others[id];
    if (Date.now() - o.last > 5000) { delete others[id]; continue; }
    const rt = performance.now() - 110, bf = o.buf; let i = 0;   // shown a little in the past, gliding between two real positions
    while (i + 1 < bf.length && bf[i + 1].t <= rt) i++;
    const p = bf[i], q = bf[i + 1]; let nx = p.x, ny = p.y, na = p.a;
    if (q && rt > p.t) { const f = Math.min(1, (rt - p.t) / Math.max(1, q.t - p.t)); nx = p.x + (q.x - p.x) * f; ny = p.y + (q.y - p.y) * f; na = p.a + Math.atan2(Math.sin(q.a - p.a), Math.cos(q.a - p.a)) * f; }
    if (i > 0) bf.splice(0, i);
    o.step += Math.hypot(nx - o.x, ny - o.y) * 0.5; o.x = nx; o.y = ny; o.a = na;
    if (cfg.ghosts !== false) drawAnt(o.x - scrollX, o.y - scrollY, o.a, o.step, o.c, 0.5, 0);
  }
  if (hover) {                                           // underline the word that can be taken
    const b = hover.rect; g.strokeStyle = '#7a2e12'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(b.left, b.bottom + 1); g.lineTo(b.right, b.bottom + 1); g.stroke();
  }
  drawBlocks();
  drawAnt(ant.x, ant.y, ant.a, ant.step, carry, 1, ant.alert);
}
requestAnimationFrame(frame);
})();
