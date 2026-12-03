'use strict';
// Ants extension: content script. The tunnel, the ant, and the removal / fade-in of what was eaten.
(() => {
  if (window.__antsExt) return; window.__antsExt = true;
  const TEN_MIN = 10 * 60 * 1000, TUNNEL_FRAC = 0.5;
  const send = m => new Promise(res => { try { chrome.runtime.sendMessage(m, r => { void chrome.runtime.lastError; res(r); }); } catch (e) { res(null); } });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frames = n => new Promise(r => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const angDiff = (a, b) => { let d = b - a; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; };
  const store = { get: k => new Promise(r => { try { chrome.storage.local.get(k, v => r(v || {})); } catch (e) { r({}); } }), set: o => new Promise(r => { try { chrome.storage.local.set(o, () => r()); } catch (e) { r(); } }) };

  let S = null;                                       // { ident, nest, quiet }
  let resolveReady; const ready = new Promise(r => resolveReady = r);
  const dims = () => ({ w: document.documentElement.clientWidth || innerWidth, h: document.documentElement.clientHeight || innerHeight });
  const pageKey = () => location.origin + location.pathname + location.search;

  // ---------- messages from the menu ----------
  try {
    chrome.runtime.onMessage.addListener(m => {
      if (m && m.type === 'eat') ready.then(() => S && eat(m.info || {}));
      else if (m && m.type === 'refuse') ready.then(() => S && toast(m.why));
    });
  } catch (e) { return; }

  // ---------- what was right-clicked ----------
  let ctxInfo = null;
  document.addEventListener('contextmenu', e => {
    const sel = getSelection(); let range = null;
    if (sel && !sel.isCollapsed && sel.rangeCount && sel.toString().trim()) range = sel.getRangeAt(0).cloneRange();
    ctxInfo = { t: (e.composedPath && e.composedPath()[0]) || e.target, x: e.clientX, y: e.clientY, time: Date.now(), range, selText: sel ? sel.toString() : '' };
  }, true);

  // ---------- overlay: shadow root with the tunnel, the canvas and the toast ----------
  let host = null, root = null, cvs = null, c2 = null, tunnelEl = null, toastEl = null, tunnel = null;
  const CSS_TEXT = `
    :host{all:initial}
    canvas{position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none}
    .tun{position:fixed;pointer-events:auto;cursor:pointer;box-shadow:0 0 0 3px #b99763,0 0 10px rgba(60,35,10,.5);transition:filter .2s}
    .tun:hover{filter:brightness(1.35)}
    .tun.bottom{bottom:0;width:46px;height:23px;border-radius:46px 46px 0 0;background:radial-gradient(ellipse at 50% 100%,#160b04 0,#160b04 40%,#3a2412 72%,#7a5530 100%);transform-origin:50% 100%}
    .tun.top{top:0;width:46px;height:23px;border-radius:0 0 46px 46px;background:radial-gradient(ellipse at 50% 0,#160b04 0,#160b04 40%,#3a2412 72%,#7a5530 100%);transform-origin:50% 0}
    .tun.left{left:0;width:23px;height:46px;border-radius:0 46px 46px 0;background:radial-gradient(ellipse at 0 50%,#160b04 0,#160b04 40%,#3a2412 72%,#7a5530 100%);transform-origin:0 50%}
    .tun.right{right:0;width:23px;height:46px;border-radius:46px 0 0 46px;background:radial-gradient(ellipse at 100% 50%,#160b04 0,#160b04 40%,#3a2412 72%,#7a5530 100%);transform-origin:100% 50%}
    .tun.dig{animation:dig .7s ease-out}
    .tun.puff{animation:puff .6s ease-out}
    .tun.alive{animation:glow 3.2s ease-in-out infinite}
    @keyframes dig{from{transform:scale(0)}60%{transform:scale(1.25)}to{transform:scale(1)}}
    @keyframes puff{50%{transform:scale(1.18)}}
    @keyframes glow{50%{box-shadow:0 0 0 3px #d8a95a,0 0 18px 5px rgba(230,170,70,.6)}}
    .toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);font:12px/1.3 system-ui,sans-serif;color:#fff3e0;background:rgba(70,44,22,.9);padding:6px 13px;border-radius:14px;opacity:0;transition:opacity .4s;pointer-events:none;white-space:nowrap}
    .toast.on{opacity:1}`;
  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('div'); host.id = 'ants-ext-host'; host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
    root = host.attachShadow({ mode: 'closed' });
    const st = document.createElement('style'); st.textContent = CSS_TEXT; root.appendChild(st);
    toastEl = document.createElement('div'); toastEl.className = 'toast'; root.appendChild(toastEl);
    tunnelEl = null; cvs = null;
    (document.documentElement || document.body).appendChild(host);
    if (tunnel) buildTunnel(false);
  }
  const hostVisible = v => { if (host) host.style.visibility = v ? 'visible' : 'hidden'; };
  let toastT = 0;
  function toast(text) { ensureHost(); toastEl.textContent = text; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), 2400); }

  // ---------- the tunnel (stays on this site once something was eaten here) ----------
  function mouth(tn) {
    const { w, h } = dims();
    return tn.edge === 'bottom' ? { x: tn.t * w, y: h, dx: 0, dy: -1 } : tn.edge === 'top' ? { x: tn.t * w, y: 0, dx: 0, dy: 1 } : tn.edge === 'left' ? { x: 0, y: tn.t * h, dx: 1, dy: 0 } : { x: w, y: tn.t * h, dx: -1, dy: 0 };
  }
  function placeTunnel() {
    if (!tunnelEl || !tunnel) return; const m = mouth(tunnel); tunnelEl.className = 'tun ' + tunnel.edge + (tunnelEl.dataset.alive ? ' alive' : '');
    tunnelEl.style.left = tunnelEl.style.top = tunnelEl.style.right = tunnelEl.style.bottom = '';
    if (tunnel.edge === 'bottom' || tunnel.edge === 'top') tunnelEl.style.left = (m.x - 23) + 'px'; else tunnelEl.style.top = (m.y - 23) + 'px';
  }
  function buildTunnel(dig) {
    ensureHost(); if (tunnelEl) tunnelEl.remove();
    tunnelEl = document.createElement('div'); tunnelEl.title = 'the nest'; root.appendChild(tunnelEl); placeTunnel();
    if (dig) { tunnelEl.classList.add('dig'); setTimeout(() => tunnelEl && tunnelEl.classList.remove('dig'), 800); }
    let drag = null;
    tunnelEl.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); tunnelEl.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, moved: false }; });
    tunnelEl.addEventListener('pointermove', e => {
      if (!drag) return; if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true; if (!drag.moved) return;
      const { w, h } = dims(), d = { left: e.clientX, right: w - e.clientX, top: e.clientY, bottom: h - e.clientY }, edge = Object.keys(d).sort((a, b) => d[a] - d[b])[0];
      tunnel.edge = edge; tunnel.t = clamp((edge === 'top' || edge === 'bottom' ? e.clientX / w : e.clientY / h), 0.04, 0.96); placeTunnel();
    });
    tunnelEl.addEventListener('pointerup', async e => { if (!drag) return; const moved = drag.moved; drag = null; if (moved) saveTunnel(); else send({ type: 'openNest' }); });
    tunnelEl.addEventListener('contextmenu', e => e.stopPropagation());
  }
  async function saveTunnel() { const o = (await store.get('tunnels')).tunnels || {}; o[location.origin] = tunnel; await store.set({ tunnels: o }); }
  addEventListener('resize', () => { placeTunnel(); if (cvs) sizeCanvas(); });

  // ---------- the ant, drawn from the same charcoal cut-outs as the nest ----------
  const SP = {}; ANT_SPRITE.pieces.forEach(p => SP[p.n] = p);
  const atlas = new Image(); atlas.src = ANT_SPRITE.atlas; const atlasReady = new Promise(r => { atlas.onload = r; atlas.onerror = r; });
  const TYPE = { scout: { sc: 0.3, wide: 0.94, speed: 360 }, carrier: { sc: 0.37, wide: 1.06, speed: 270 }, digger: { sc: 0.33, wide: 1.2, speed: 310 } };
  const LEG_GROUP = { legL0: 0, legR1: 0, legL2: 0, legR0: Math.PI, legL1: Math.PI, legR2: Math.PI };
  const LEG_AMP = { legL0: 0.2, legR0: 0.2, legL1: 0.17, legR1: 0.17, legL2: 0.22, legR2: 0.22 };
  function drawAnt(c, o) {
    const tp = TYPE[o.ty] || TYPE.scout, sc = tp.sc * (o.size || 1), t = o.t;
    c.save(); c.globalAlpha = o.alpha == null ? 1 : o.alpha;
    c.fillStyle = 'rgba(40,25,10,.18)'; c.beginPath(); c.ellipse(o.x + 3, o.y + 5, 9 * sc / .33, 21 * sc / .33, o.a + Math.PI / 2, 0, 6.283); c.fill();
    c.translate(o.x, o.y); c.rotate(o.a + Math.PI / 2); c.scale(sc * tp.wide, sc); c.translate(0, o.moving ? Math.sin(o.phase * 2) * 0.8 : 0);
    const draw = (p, ang) => { c.save(); c.translate(p.px, p.py); c.rotate(ang); c.drawImage(atlas, p.sx, p.sy, p.w, p.h, p.dx - p.px, p.dy - p.py, p.w, p.h); c.restore(); };
    for (const n in LEG_GROUP) { const p = SP[n]; if (!p) continue; const side = n[3] === 'L' ? 1 : -1; draw(p, (o.moving ? Math.sin(o.phase + LEG_GROUP[n]) * LEG_AMP[n] : Math.sin(t * 0.9 + p.py) * 0.012) * side); }
    for (const n of ['antL', 'antR']) { const p = SP[n]; if (!p) continue; const side = n[3] === 'L' ? 1 : -1, k = side * 1.7; let a = Math.sin(t * 1.35 + k) * 0.06 + Math.pow(Math.max(0, Math.sin(t * 0.8 + k * 2.1)), 8) * 0.2; if (o.tap) a += Math.sin(t * 22 + k) * 0.16; draw(p, a * side * -1); }
    const b = SP.body; c.drawImage(atlas, b.sx, b.sy, b.w, b.h, b.dx, b.dy, b.w, b.h);
    if (o.hue != null) { c.fillStyle = `hsla(${o.hue},62%,52%,.85)`; c.beginPath(); c.ellipse(0, 24, 3.4, 4.4, 0, 0, 6.283); c.fill(); }
    c.restore();
  }
  let actors = [], raf = 0, lastT = 0, dpr = 1;
  function sizeCanvas() { const { w, h } = dims(); dpr = Math.min(2, devicePixelRatio || 1); cvs.width = Math.round(w * dpr); cvs.height = Math.round(h * dpr); }
  function addActor(a) {
    ensureHost(); if (!cvs) { cvs = document.createElement('canvas'); root.insertBefore(cvs, root.firstChild); c2 = cvs.getContext('2d'); sizeCanvas(); }
    actors.push(a); if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(loop); }
  }
  function loop(now) {
    raf = 0; const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now; const { w, h } = dims();
    c2.setTransform(dpr, 0, 0, dpr, 0, 0); c2.clearRect(0, 0, w, h);
    actors = actors.filter(a => a.step(dt, now, c2) !== false);
    if (actors.length) raf = requestAnimationFrame(loop); else if (cvs) { cvs.remove(); cvs = null; }
  }

  // ---------- choosing what to eat ----------
  const BLOCK = 'input,textarea,select,[contenteditable=""],[contenteditable="true"],[autocomplete^="cc-"]';
  function cssPath(el) {
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.documentElement) {
      if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) { parts.unshift('#' + CSS.escape(el.id)); break; }
      let i = 1, s = el; while ((s = s.previousElementSibling)) if (s.tagName === el.tagName) i++;
      parts.unshift(el.tagName.toLowerCase() + ':nth-of-type(' + i + ')'); el = el.parentElement;
    }
    return parts.join('>');
  }
  function wordAt(x, y) {
    let node, off;
    if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); if (p) { node = p.offsetNode; off = p.offset; } }
    else if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); if (r) { node = r.startContainer; off = r.startOffset; } }
    if (!node || node.nodeType !== 3) return null;
    const s = node.data; let a = off, b = off;
    while (a > 0 && /\S/.test(s[a - 1])) a--; while (b < s.length && /\S/.test(s[b])) b++;
    while (a < b && /[.,;:!?"'“”‘’()\[\]{}]/.test(s[a])) a++; while (b > a && /[.,;:!?"'“”‘’()\[\]{}]/.test(s[b - 1])) b--;
    if (a >= b) return null;
    const r = document.createRange(); r.setStart(node, a); r.setEnd(node, b); const rc = r.getBoundingClientRect();
    if (x < rc.left - 3 || x > rc.right + 3 || y < rc.top - 3 || y > rc.bottom + 3) return null;
    return r;
  }
  const STYLE_KEYS = ['font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'line-height', 'text-transform', 'color', 'background-color', 'background-image', 'background-size', 'background-position', 'border', 'border-radius', 'padding', 'box-shadow', 'opacity', 'object-fit'];
  function styleOf(el) { const cs = getComputedStyle(el), o = {}; for (const k of STYLE_KEYS) { let v = cs.getPropertyValue(k); if (v && v !== 'none' && v !== 'normal' && v !== '0px') o[k] = v.slice(0, 280); } return o; }
  const anchorOf = el => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) if (e.id && /^[\w-]{1,60}$/.test(e.id)) return '#' + e.id; return ''; };
  const unionRect = r => r.getBoundingClientRect();

  function resolve(info) {
    const cx = ctxInfo && Date.now() - ctxInfo.time < 60000 ? ctxInfo : null; if (!cx) return { why: "the ant didn't see where you clicked" };
    const T = cx.t instanceof Element ? cx.t : (cx.t && cx.t.parentElement);
    if (!T || T === document.documentElement || T === document.body && !cx.range) return { why: "nothing here to eat" };
    if (T.closest(BLOCK)) return { why: "ants leave form fields alone" };
    // 1) selected text, if the click was on it
    if (cx.range) {
      const near = [...cx.range.getClientRects()].some(r => cx.x >= r.left - 12 && cx.x <= r.right + 12 && cx.y >= r.top - 12 && cx.y <= r.bottom + 12);
      const ce = cx.range.commonAncestorContainer; const cel = ce.nodeType === 1 ? ce : ce.parentElement;
      if (near && cel && !cel.closest(BLOCK)) return textTarget(cx.range, cx.selText.trim());
    }
    // 2) images (and things that are really pictures)
    const img = T.closest('img') || (T.tagName === 'IMG' ? T : null);
    if (img || info.mediaType === 'image') { const el = img || T; return imageTarget(el, info.srcUrl); }
    if (T.closest('svg,canvas,video,picture')) { const el = T.closest('svg,canvas,video,picture'); return elTarget(el, 'element'); }
    // 3) buttons
    const btn = T.closest('button,[role="button"],input[type="button"],input[type="submit"],a.button,a.btn');
    if (btn) return elTarget(btn, 'button');
    // 4) the word under the pointer
    const w = wordAt(cx.x, cx.y); if (w) return textTarget(w, w.toString());
    // 5) CSS background pictures and other small things
    const cs = getComputedStyle(T);
    if (cs.backgroundImage && cs.backgroundImage !== 'none' && !T.textContent.trim()) return elTarget(T, 'image', true);
    return elTarget(T, 'element');
  }
  function textTarget(range, text) {
    const par = (range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement) || document.body;
    return { ok: true, kind: 'text', mode: 'pixel', text: text.slice(0, 2000), style: styleOf(par), anchor: anchorOf(par), range, rect: () => unionRect(range), scroll: () => par.scrollIntoView({ block: 'center', inline: 'nearest' }) };
  }
  function elTarget(el, kind, pixel) {
    const r = el.getBoundingClientRect(), { w, h } = dims();
    if (r.width < 2 || r.height < 2) return { why: 'too small for an ant' };
    if (r.width * r.height > w * h * 0.7) return { why: "that's too big for one ant" };
    return { ok: true, kind, mode: 'pixel', text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('alt') || '').trim().slice(0, 500), style: styleOf(el), anchor: anchorOf(el), el, rect: () => el.getBoundingClientRect(), scroll: () => el.scrollIntoView({ block: 'center', inline: 'center' }) };
  }
  function imageTarget(el, srcUrl) {
    const t = elTarget(el, 'image'); if (!t.ok) return t;
    const src = (el.currentSrc || el.src || srcUrl || ''), cs = getComputedStyle(el);
    const plain = el.tagName === 'IMG' && src && cs.objectFit === 'fill' && cs.filter === 'none' && cs.transform === 'none' && cs.opacity === '1' && /^0(px)?( 0(px)?)*$/.test(cs.borderRadius) && el.naturalWidth > 0;
    if (plain) { t.mode = 'bytes'; t.imgSrc = src; t.text = el.alt || t.text; }
    return t;
  }

  // ---------- removing and bringing back ----------
  function hideEl(el) {
    const prev = { o: el.style.getPropertyValue('opacity'), op: el.style.getPropertyPriority('opacity'), p: el.style.getPropertyValue('pointer-events'), pp: el.style.getPropertyPriority('pointer-events'), t: el.style.getPropertyValue('transition'), tp: el.style.getPropertyPriority('transition') };
    el.style.setProperty('transition', 'none', 'important'); el.style.setProperty('opacity', '0', 'important'); el.style.setProperty('pointer-events', 'none', 'important');
    return () => {
      el.style.setProperty('transition', 'opacity 1.6s ease', 'important'); void el.offsetWidth;
      if (prev.o) el.style.setProperty('opacity', prev.o, prev.op); else el.style.removeProperty('opacity');
      if (prev.p) el.style.setProperty('pointer-events', prev.p, prev.pp); else el.style.removeProperty('pointer-events');
      setTimeout(() => { if (prev.t) el.style.setProperty('transition', prev.t, prev.tp); else el.style.removeProperty('transition'); }, 1800);
    };
  }
  function hideRange(range) {
    const nodes = [], rt = range.commonAncestorContainer;
    if (rt.nodeType === 3) nodes.push(rt); else { const w = document.createTreeWalker(rt, NodeFilter.SHOW_TEXT); while (w.nextNode()) if (range.intersectsNode(w.currentNode)) nodes.push(w.currentNode); }
    const spans = [];
    for (const n of nodes) {
      let s = 0, e = n.data.length; if (n === range.startContainer) s = range.startOffset; if (n === range.endContainer) e = range.endOffset;
      if (e <= s || !n.data.slice(s, e).trim()) continue;
      let mid = n; if (s > 0) mid = n.splitText(s); if (e - s < mid.data.length) mid.splitText(e - s);
      const sp = document.createElement('span'); sp.setAttribute('data-ants', '1'); sp.style.cssText = 'opacity:0!important;transition:none!important;';
      mid.parentNode.insertBefore(sp, mid); sp.appendChild(mid); spans.push(sp);
    }
    if (!spans.length) return null;
    return () => { for (const sp of spans) { sp.style.cssText = 'opacity:0;transition:opacity 1.6s ease;'; void sp.offsetWidth; sp.style.opacity = '1'; setTimeout(() => { if (sp.parentNode) { const p = sp.parentNode; sp.replaceWith(...sp.childNodes); p.normalize(); } }, 1900); } };
  }
  // what is saved so a reload keeps the thing gone until its ten minutes are up
  function recordFor(t) {
    const pk = pageKey(), until = Date.now() + TEN_MIN;
    if (t.el) return { pk, until, type: 'el', sel: cssPath(t.el) };
    const r = t.range, ce = r.commonAncestorContainer, cel = ce.nodeType === 1 ? ce : ce.parentElement, nodes = []; const w = document.createTreeWalker(cel, NodeFilter.SHOW_TEXT); while (w.nextNode()) nodes.push(w.currentNode);
    return { pk, until, type: 'text', sel: cssPath(cel), si: nodes.indexOf(r.startContainer), so: r.startOffset, ei: nodes.indexOf(r.endContainer), eo: r.endOffset, text: r.toString() };
  }
  async function addRecord(rec) { const list = ((await store.get('eaten')).eaten || []).filter(r => r.until > Date.now()); list.push(rec); await store.set({ eaten: list.slice(-300) }); }
  async function dropRecord(rec) { const list = ((await store.get('eaten')).eaten || []).filter(r => !(r.pk === rec.pk && r.until === rec.until && r.sel === rec.sel)); await store.set({ eaten: list }); }
  function scheduleBack(rec, restore) { setTimeout(() => { try { restore(); } catch (e) {} dropRecord(rec); }, Math.max(0, rec.until - Date.now())); }
  async function reapply() {
    const list = (await store.get('eaten')).eaten || [], now = Date.now(), pk = pageKey(), fresh = list.filter(r => r.until > now);
    if (fresh.length !== list.length) store.set({ eaten: fresh });
    for (const rec of fresh.filter(r => r.pk === pk)) tryApply(rec, 0);
  }
  function tryApply(rec, n) {
    let restore = null;
    try {
      const el = document.querySelector(rec.sel);
      if (el && rec.type === 'el') restore = hideEl(el);
      else if (el && rec.type === 'text') {
        const nodes = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); while (w.nextNode()) nodes.push(w.currentNode);
        if (nodes[rec.si] && nodes[rec.ei]) { const r = document.createRange(); r.setStart(nodes[rec.si], rec.so); r.setEnd(nodes[rec.ei], rec.eo); if (r.toString() === rec.text) restore = hideRange(r); }
      }
    } catch (e) { /* selector no longer valid */ }
    if (restore) scheduleBack(rec, restore); else if (n < 16) setTimeout(() => tryApply(rec, n + 1), 600);
  }

  // ---------- the eating ----------
  let busy = 0;
  async function eat(info) {
    const t = resolve(info);
    if (!t.ok) return refuse(t.why);
    if (busy >= 4) return toast('the ants are busy');
    busy++;
    try {
      const { w: vw, h: vh } = dims(); let rc = t.rect();
      if (rc.bottom < 0 || rc.top > vh || rc.right < 0 || rc.left > vw || rc.height > vh - 8) { t.scroll(); await sleep(160); rc = t.rect(); }
      const x0 = clamp(rc.left, 0, vw), y0 = clamp(rc.top, 0, vh), x1 = clamp(rc.right, 0, vw), y1 = clamp(rc.bottom, 0, vh);
      if (x1 - x0 < 2 || y1 - y0 < 2) return refuse("the ant couldn't see it");
      hostVisible(false); await frames(2);
      const cap = await send({ type: 'capture', mode: t.mode, imgSrc: t.imgSrc, rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, vw, vh, dpr: devicePixelRatio || 1, kind: t.kind, url: location.href.split('#')[0] + t.anchor, title: document.title.slice(0, 200), text: t.text, style: t.style });
      hostVisible(true);
      if (!cap || !cap.ok) return refuse(cap && cap.error === 'toobig' ? 'too heavy for one ant' : "the ant couldn't carry that");
      const upload = send({ type: 'upload', upId: cap.upId });
      const fresh = !tunnel;
      if (!tunnel) {
        const d = { top: y0 + (y1 - y0) / 2, bottom: vh - (y0 + (y1 - y0) / 2), left: x0 + (x1 - x0) / 2, right: vw - (x0 + (x1 - x0) / 2) };
        const edge = Object.keys(d).sort((a, b) => d[a] - d[b])[0], cxm = (x0 + x1) / 2 / vw, cym = (y0 + y1) / 2 / vh;
        tunnel = { edge, t: clamp(edge === 'top' || edge === 'bottom' ? cxm : cym, 0.1, 0.9) }; buildTunnel(true); saveTunnel();
      }
      await atlasReady;
      await runEat(t, cap, upload, fresh);
    } finally { busy--; hostVisible(true); }
  }
  async function refuse(why) {
    ensureHost(); toast(why);
    if (tunnel) { await atlasReady; const m = mouth(tunnel); runSniff(m); }
  }
  function runSniff(m) {   // an ant peeks out, shakes its head and goes back
    const tp = TYPE[S.ident.ty] || TYPE.scout; let t0 = 0, t = 0;
    const base = Math.atan2(m.dy, m.dx);
    addActor({ step(dt, now, c) { t += dt; const out = Math.sin(clamp(t / 1.4, 0, 1) * Math.PI) * 46, a = base + Math.sin(t * 9) * 0.5 * (t > 0.3 && t < 1 ? 1 : 0);
      if (t > 1.4) return false; drawAnt(c, { x: m.x - m.dx * 24 + m.dx * out, y: m.y - m.dy * 24 + m.dy * out, a, ty: S.ident.ty, hue: S.ident.look.hue, size: S.ident.look.size, t, phase: t * 14, moving: t < 0.3 || t > 1 }); } });
  }

  function runEat(t, cap, upload, fresh) {
    return new Promise(done => {
      const id = S.ident, tp = TYPE[id.ty] || TYPE.scout, m = mouth(tunnel), thumb = new Image(); thumb.src = cap.thumb;
      const crumbColor = '#9b7b50'; const parts = [];
      const A = { x: m.x - m.dx * 26, y: m.y - m.dy * 26, a: Math.atan2(m.dy, m.dx), phase: 0, t: 0, moving: true, tap: false };
      let phase = fresh ? 'dig' : 'out', pt = 0, result = null, carry = false, hid = null, lunge = 0, nextCrumb = 0;
      upload.then(r => result = r || { ok: false });
      const target = () => { const r = t.rect(); const cx = clamp(m.x, r.left, r.right), cy = clamp(m.y, r.top, r.bottom); let dx = m.x - cx, dy = m.y - cy, d = Math.hypot(dx, dy) || 1; if (d < 2) { dx = -m.dx; dy = -m.dy; d = 1; } return { px: cx + dx / d * 22, py: cy + dy / d * 22, fx: cx, fy: cy, r }; };
      const puffCrumbs = (x, y, n, c) => { for (let i = 0; i < n; i++) parts.push({ x: x + (Math.random() - 0.5) * 12, y: y + (Math.random() - 0.5) * 12, vx: (Math.random() - 0.5) * 90, vy: (Math.random() - 0.7) * 70, t: 0, life: 0.5 + Math.random() * 0.6, r: 1.3 + Math.random() * 2.2, c }); };
      const goto = (dt, px, py, speed, wob) => {
        const dx = px - A.x, dy = py - A.y, d = Math.hypot(dx, dy); if (d < 6) { A.x = px; A.y = py; return true; }
        const ux = dx / d, uy = dy / d, w = wob ? Math.sin(pt * 7) * 0.45 * Math.min(1, d / 90) : 0;   // side-to-side wobble that fades out near the target
        const s = Math.min(d, speed * dt); A.x += (ux - uy * w) * s; A.y += (uy + ux * w) * s;
        A.a += angDiff(A.a, Math.atan2(dy, dx) + w * 0.6) * Math.min(1, dt * 14); A.phase += dt * 15; A.moving = true; return false;
      };
      const finish = () => { if (carry) { toast('carried to the nest'); if (tunnelEl) { tunnelEl.classList.add('puff'); setTimeout(() => tunnelEl && tunnelEl.classList.remove('puff'), 700); } } done(); return false; };
      addActor({ step(dt, now, c) {
        pt += dt; A.t += dt; const g = target();
        if (phase === 'dig') { if (pt < 0.4 && Math.random() < 0.6) puffCrumbs(m.x + (Math.random() - 0.5) * 30 * Math.abs(m.dy), m.y + (Math.random() - 0.5) * 30 * Math.abs(m.dx), 1, '#6b4a2a'); if (pt > 0.75) { phase = 'out'; pt = 0; } }
        else if (phase === 'out') { if (goto(dt, g.px, g.py, tp.speed, true) || pt > 7) { phase = 'inspect'; pt = 0; A.moving = false; } }
        else if (phase === 'inspect') {
          A.a += angDiff(A.a, Math.atan2(g.fy - A.y, g.fx - A.x)) * Math.min(1, dt * 9); A.moving = false; A.tap = true;
          if (pt > 0.9 && result) { A.tap = false; if (result.ok) { phase = 'bite'; pt = 0; } else { phase = 'sniff'; pt = 0; toast("the ant couldn't carry that"); } }
          else if (pt > 8) { A.tap = false; phase = 'sniff'; pt = 0; toast("the ant gave up"); }
        }
        else if (phase === 'sniff') { A.a = Math.atan2(g.fy - A.y, g.fx - A.x) + Math.sin(pt * 12) * 0.5; if (pt > 0.9) { phase = 'back'; pt = 0; } }
        else if (phase === 'bite') {
          A.moving = false; lunge = Math.max(0, Math.sin(pt * 16)); const ux = Math.cos(A.a), uy = Math.sin(A.a); A.x += ux * lunge * dt * 26; A.y += uy * lunge * dt * 26;
          if (pt > nextCrumb) { nextCrumb = pt + 0.07; puffCrumbs(g.fx + (Math.random() - 0.5) * (g.r.width * 0.5 + 4), g.fy + (Math.random() - 0.5) * (g.r.height * 0.5 + 4), 2, crumbColor); }
          if (pt > 0.85) { // gone from the page, for ten minutes
            let rec = null; try { rec = recordFor(t); } catch (e) { rec = null; }
            try { hid = t.el ? hideEl(t.el) : hideRange(t.range); } catch (e) { hid = null; }
            if (hid) { carry = true; if (rec) { addRecord(rec); scheduleBack(rec, hid); } else setTimeout(hid, TEN_MIN); puffCrumbs(g.fx, g.fy, 10, crumbColor); }
            else toast("the ant couldn't pull it off the page");
            phase = 'back'; pt = 0;
          }
        }
        else if (phase === 'back') { if (goto(dt, m.x - m.dx * 30, m.y - m.dy * 30, tp.speed * (carry ? 0.85 : 1), true) || pt > 9) return finish(); }
        // draw: outline, crumbs, ant, carried piece
        if (phase === 'inspect' || phase === 'bite' || phase === 'sniff') { const r = g.r; c.save(); c.strokeStyle = 'rgba(110,64,22,.65)'; c.lineWidth = 1.5; c.setLineDash([4, 4]); c.lineDashOffset = -pt * 14; c.strokeRect(r.left - 3, r.top - 3, r.width + 6, r.height + 6); c.restore(); }
        for (let i = parts.length - 1; i >= 0; i--) { const q = parts[i]; q.t += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 140 * dt; if (q.t > q.life) { parts.splice(i, 1); continue; } c.globalAlpha = 1 - q.t / q.life; c.fillStyle = q.c; c.beginPath(); c.arc(q.x, q.y, q.r, 0, 6.283); c.fill(); }
        c.globalAlpha = 1;
        drawAnt(c, { x: A.x, y: A.y, a: A.a, ty: id.ty, hue: id.look.hue, size: id.look.size, t: A.t, phase: A.phase, moving: A.moving, tap: A.tap });
        if (carry && thumb.complete) { const k = Math.min(1, 40 / Math.max(thumb.naturalWidth, thumb.naturalHeight)), w = thumb.naturalWidth * k, h = thumb.naturalHeight * k; c.save(); c.translate(A.x + Math.cos(A.a) * 28, A.y + Math.sin(A.a) * 28); c.rotate(A.a + Math.PI / 2); c.shadowColor = 'rgba(40,25,10,.35)'; c.shadowBlur = 6; c.drawImage(thumb, -w / 2, -h / 2, w, h); c.restore(); }
      } });
    });
  }

  // ---------- co-presence on the page: the tunnel glows when ants are in the nest, ghosts cross if others ate here ----------
  async function presence() {
    if (!tunnel || S.quiet) return;
    const r = await send({ type: 'hello', d: location.hostname.replace(/^www\./, '') }); if (!r) return;
    if (tunnelEl) { if (r.here > 0) { tunnelEl.dataset.alive = '1'; tunnelEl.classList.add('alive'); } else { delete tunnelEl.dataset.alive; tunnelEl.classList.remove('alive'); } }
    if (r.seen > 0 && !presence.shown) {
      presence.shown = true; await atlasReady; await sleep(3000 + Math.random() * 5000);
      const { w, h } = dims(), top = Math.random() < 0.5, y = top ? 22 : h - 22, dirx = Math.random() < 0.5 ? 1 : -1; let x = dirx > 0 ? -30 : w + 30, t = 0;
      addActor({ step(dt, now, c) { t += dt; x += dirx * 70 * dt; if (x < -60 || x > w + 60) return false; drawAnt(c, { x, y: y + Math.sin(t * 2) * 5, a: dirx > 0 ? 0 : Math.PI, ty: 'scout', hue: null, size: 0.8, t, phase: t * 12, moving: true, alpha: 0.32 }); } });
    }
  }

  // ---------- the nest page itself: hand over the identity so your ant is yours ----------
  function bridge() {
    const post = () => window.postMessage({ ants: 'identity', key: S.ident.key, look: S.ident.look, ty: S.ident.ty }, location.origin);
    window.addEventListener('message', e => { if (e.source === window && e.data && e.data.ants === 'hello') post(); });
    post();
  }

  // ---------- start ----------
  (async () => {
    S = await send({ type: 'ident' }); if (!S || !S.ident) return resolveReady();
    let nestOrigin = ''; try { nestOrigin = new URL(S.nest).origin; } catch (e) {}
    if (location.origin === nestOrigin) { bridge(); return resolveReady(); }
    const tunnels = (await store.get('tunnels')).tunnels || {};
    if (tunnels[location.origin]) { tunnel = tunnels[location.origin]; buildTunnel(false); presence(); setInterval(() => { if (!document.hidden) presence(); }, 60000); }
    resolveReady();
    reapply();
  })();
})();
