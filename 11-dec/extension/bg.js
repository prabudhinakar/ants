// Ants Playing the Web: the plugin's background.
// "go": the nest hands over the ant and what it carries, a new tab opens on the real site.
// "back": the ant went into the hole on a site; the nest tab comes back to the front with it, the site tab closes.
// "cut" / "cutimg": a word as a photo; an image with its original pixels (kept on the nest's server), with a small preview for the ant's mandibles.
importScripts('config.js');

const nestBase = async () => ((await chrome.storage.local.get('nest')).nest || globalThis.ANTS_NEST || '').replace(/\/+$/, '');
const MAX_UP = 8 * 1024 * 1024;

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'go') {
    chrome.storage.local.set({ carry: m.carry || null, game: { tab: sender.tab.id, url: m.gameUrl }, on: true });
    chrome.tabs.create({ url: m.url, openerTabId: sender.tab.id });
  }
  if (m.type === 'here') chrome.storage.local.set({ game: { tab: sender.tab.id, url: sender.tab.url } });   // the nest was opened
  if (m.type === 'back') back(m.carry || null, sender.tab.id);
  if (m.type === 'cut') { cut(m, sender.tab.windowId).then(reply, e => reply({ error: String(e && e.message || e) })); return true; }
  if (m.type === 'cutimg') { cutImg(m).then(reply, e => reply({ error: String(e && e.message || e) })); return true; }
});

async function back(carry, fromTab) {                    // the ant comes home: the nest tab you already have is used, a new one only if there is none
  const { game } = await chrome.storage.local.get('game'), base = await nestBase();
  try {
    await chrome.tabs.sendMessage(game.tab, { type: 'back', carry });
    const t = await chrome.tabs.update(game.tab, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
  } catch (e) {                                          // that tab is asleep, on another page, or gone
    await chrome.storage.local.set({ pendingBack: { carry } });
    let tab = null;
    try { tab = await chrome.tabs.get(game.tab); } catch (err) {}
    if (!tab || !tab.url || !tab.url.startsWith(base)) tab = (await chrome.tabs.query({ url: base + '/*' }))[0];
    if (tab) { await chrome.tabs.update(tab.id, { active: true, url: base + '/' }); await chrome.windows.update(tab.windowId, { focused: true }); }
    else await chrome.tabs.create({ url: (game && game.url) || base + '/' });
  }
  if (fromTab) chrome.tabs.remove(fromTab).catch(() => {});
}

async function upload(blob) {                            // the original pixels go to the nest's server once; the piece only carries their address
  try {
    const r = await fetch((await nestBase()) + '/api/img', { method: 'POST', headers: { 'content-type': blob.type || 'application/octet-stream' }, body: blob });
    return r.ok ? await r.json() : null;
  } catch (e) { return null; }
}
const dataUrl = async blob => { const b = new Uint8Array(await blob.arrayBuffer()); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000)); return 'data:' + blob.type + ';base64,' + btoa(bin); };
async function preview(bmp, side) {                      // a small picture, for the ant's mandibles
  const k = Math.min(1, side / Math.max(bmp.width, bmp.height)), c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return dataUrl(await c.convertToBlob({ type: 'image/webp', quality: 0.8 }));
}
async function asWebp(bmp) {                             // for what is not png / jpeg / webp, or is too big: the same pixels as webp, smaller steps until it fits
  let k = 1;
  for (let i = 0; i < 6; i++, k *= 0.75) {
    const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const b = await c.convertToBlob({ type: 'image/webp', quality: 0.92 });
    if (b.size <= MAX_UP) return b;
  }
  return null;
}
async function finish(blob, bmp) {                       // blob: the picture as it is kept; bmp: the same, decoded
  const up = await upload(blob), img = await preview(bmp, 72);
  if (up) return { img, full: up.full, w: up.w, h: up.h };
  const small = await dataUrl(await (async () => { let k = 1; for (let i = 0; i < 8; i++, k *= 0.7) { const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k))); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); const b = await c.convertToBlob({ type: 'image/webp', quality: 0.8 }); if (b.size < 250000) return b; } return null; })() || new Blob());
  return { img: small, w: bmp.width, h: bmp.height };   // the server could not be reached: a smaller copy travels instead
}

async function cutImg(m) {                               // the picture file itself, with its original pixels
  let blob = await (await fetch(m.src)).blob();
  const bmp = await createImageBitmap(blob);             // (fails for what cannot be decoded: the page then falls back to a photo of the screen)
  if (!/^image\/(png|jpeg|webp)$/.test(blob.type) || blob.size > MAX_UP) { blob = await asWebp(bmp); if (!blob) throw new Error('too big'); }
  return finish(blob, bmp);
}
// m.rect: the part of the screen (CSS px), m.vw: the page width (CSS px), m.k: pixels per CSS px wanted; m.image: keep it as a picture (original pixels, kept on the server)
async function cut(m, windowId) {                        // from a photo of the visible page
  const shot = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const bmp = await createImageBitmap(await (await fetch(shot)).blob());
  const d = bmp.width / m.vw, r = m.rect, k = Math.min(m.k || 1, d);
  const c = new OffscreenCanvas(Math.max(1, Math.round(r.w * k)), Math.max(1, Math.round(r.h * k)));
  c.getContext('2d').drawImage(bmp, r.x * d, r.y * d, r.w * d, r.h * d, 0, 0, c.width, c.height);
  if (m.image) { const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.92 }); return finish(blob, await createImageBitmap(blob)); }
  const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.8 });
  return { img: await dataUrl(blob), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) };
}

const badge = on => chrome.action.setBadgeText({ text: on === false ? 'off' : '' });
chrome.storage.local.get('on', r => badge(r.on));
chrome.storage.onChanged.addListener(c => { if (c.on) badge(c.on.newValue); });
