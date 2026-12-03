'use strict';
// Ants extension: service worker. Menu entry, capturing (original pixels), uploading to the nest.
// The nest address defaults to a local test server; change it in the popup (live: https://ants.ichiokuberry.in).
const DEFAULT_NEST = 'http://localhost:8080';
const MAX_BYTES = 8 * 1024 * 1024;
const pending = new Map();                       // upId -> payload waiting for upload

const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n))).map(b => b.toString(16).padStart(2, '0')).join('');
async function state() {
  const s = await chrome.storage.local.get(['ident', 'nest', 'quiet']);
  if (!s.ident) { s.ident = { key: hex(16), look: { hue: Math.floor(Math.random() * 360), size: +(0.92 + Math.random() * 0.16).toFixed(2) }, ty: ['scout', 'carrier', 'digger'][Math.floor(Math.random() * 3)] }; await chrome.storage.local.set({ ident: s.ident }); }
  return { ident: s.ident, nest: (s.nest || DEFAULT_NEST).replace(/\/+$/, ''), quiet: !!s.quiet };
}
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => chrome.contextMenus.create({ id: 'ants-eat', title: 'Eat', contexts: ['all'] }));
  state();
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'ants-eat' || !tab) return;
  const msg = info.frameId ? { type: 'refuse', why: "ants can't eat inside frames yet" } : { type: 'eat', info: { srcUrl: info.srcUrl || '', mediaType: info.mediaType || '', selectionText: info.selectionText || '' } };
  chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => {});
});

const blobToB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
const blobToUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(blob); });
async function thumb(bitmap) {
  const k = Math.min(1, 72 / Math.max(bitmap.width, bitmap.height)), w = Math.max(1, Math.round(bitmap.width * k)), h = Math.max(1, Math.round(bitmap.height * k));
  const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  return blobToUrl(await c.convertToBlob({ type: 'image/png' }));
}
async function capture(req, sender) {
  // 1) original bytes for plain images
  if (req.mode === 'bytes' && req.imgSrc) {
    try {
      const r = await fetch(req.imgSrc, { credentials: 'include' }); if (!r.ok) throw 0;
      const blob = await r.blob(); const type = (blob.type || '').split(';')[0];
      if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) throw 0;
      if (blob.size > MAX_BYTES) return { error: 'toobig' };
      const bmp = await createImageBitmap(blob);
      return { blob, nw: bmp.width, nh: bmp.height, thumb: await thumb(bmp) };
    } catch (e) { /* fall back to the screen pixels */ }
  }
  // 2) the pixels as the page shows them, at the screen's own resolution
  let shot;
  try { shot = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' }); } catch (e) { return { error: 'capture' }; }
  const bmp = await createImageBitmap(await (await fetch(shot)).blob());
  const sx = bmp.width / req.vw, sy = bmp.height / req.vh, r = req.rect;
  const x = Math.max(0, Math.round(r.x * sx)), y = Math.max(0, Math.round(r.y * sy)), w = Math.min(bmp.width - x, Math.round(r.w * sx)), h = Math.min(bmp.height - y, Math.round(r.h * sy));
  if (w < 2 || h < 2) return { error: 'capture' };
  const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(bmp, x, y, w, h, 0, 0, w, h);
  const blob = await c.convertToBlob({ type: 'image/png' });
  if (blob.size > MAX_BYTES) return { error: 'toobig' };
  return { blob, nw: w, nh: h, dpr: +sx.toFixed(3), thumb: await thumb(await createImageBitmap(blob)) };
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    if (m.type === 'ident') return reply(await state());
    if (m.type === 'openNest') { const s = await state(); chrome.tabs.create({ url: s.nest + '/' }); return reply({ ok: true }); }
    if (m.type === 'hello') { const s = await state(); try { const r = await fetch(s.nest + '/api/hello?d=' + encodeURIComponent(m.d || '')); return reply(await r.json()); } catch (e) { return reply({ here: 0, seen: 0 }); } }
    if (m.type === 'capture') {
      const got = await capture(m, sender); if (got.error) return reply({ ok: false, error: got.error });
      const upId = hex(6);
      pending.set(upId, { blob: got.blob, body: { kind: m.kind, url: m.url, title: m.title, w: m.rect.w, h: m.rect.h, nw: got.nw, nh: got.nh, dpr: got.dpr || m.dpr || 1, text: m.text, style: m.style } });
      setTimeout(() => pending.delete(upId), 120000);
      return reply({ ok: true, upId, thumb: got.thumb });
    }
    if (m.type === 'upload') {
      const p = pending.get(m.upId); if (!p) return reply({ ok: false });
      pending.delete(m.upId);
      try {
        const s = await state();
        const r = await fetch(s.nest + '/api/eat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ key: s.ident.key, data: await blobToB64(p.blob) }, p.body)) });
        const j = await r.json(); return reply({ ok: !!j.ok, error: j.error });
      } catch (e) { return reply({ ok: false, error: 'offline' }); }
    }
    reply(null);
  })();
  return true;
});
