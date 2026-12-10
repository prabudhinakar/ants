// Ants Playing the Web: the plugin's background.
// "go": the nest hands over the ant and what it carries, a new tab opens on the real site.
// "back": the ant went into the hole on a site; the nest tab comes back to the front with it, the site tab closes.
// "cut": a photo of the visible page, cut to a word (with its look) or to an image.
importScripts('config.js');

const nestUrl = async () => ((await chrome.storage.local.get('nest')).nest || globalThis.ANTS_NEST || '') + '/';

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

async function back(carry, fromTab) {
  const { game } = await chrome.storage.local.get('game');
  try {
    await chrome.tabs.sendMessage(game.tab, { type: 'back', carry });
    const t = await chrome.tabs.update(game.tab, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
  } catch (e) {                                          // the nest tab is gone (or is on the credits page): open it again, it picks the ant up
    await chrome.storage.local.set({ pendingBack: { carry } });
    await chrome.tabs.create({ url: (game && game.url) || await nestUrl() });
  }
  chrome.tabs.remove(fromTab);
}

// m.rect: the part of the screen (CSS px), m.vw: the page width (CSS px), m.poly: the shape to keep (optional),
// m.area: the surface in the nest (CSS px², optional: natural size), m.k: pixels per CSS px in the result.
async function cut(m, windowId) {                        // from a photo of the visible page
  const shot = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const bmp = await createImageBitmap(await (await fetch(shot)).blob());
  const d = bmp.width / m.vw, r = m.rect;
  return crop(bmp, { x: r.x * d, y: r.y * d, w: r.w * d, h: r.h * d }, m, Math.min(m.k || 1, d));
}
async function cutImg(m) {                               // from the picture file itself (m.el: where the picture is on screen)
  const bmp = await createImageBitmap(await (await fetch(m.src)).blob());
  const fx = bmp.width / m.el.w, fy = bmp.height / m.el.h, r = m.rect;
  return crop(bmp, { x: (r.x - m.el.x) * fx, y: (r.y - m.el.y) * fy, w: r.w * fx, h: r.h * fy }, m, 1);
}
async function crop(bmp, from, m, k) {
  const r = m.rect, s = m.area ? Math.sqrt(m.area / (r.w * r.h)) : 1;
  const w = Math.max(1, Math.round(r.w * s)), h = Math.max(1, Math.round(r.h * s));
  const c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), x = c.getContext('2d');
  x.drawImage(bmp, from.x, from.y, from.w, from.h, 0, 0, c.width, c.height);
  const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 0.8 })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return { img: 'data:image/webp;base64,' + btoa(bin), w, h };
}

const badge = on => chrome.action.setBadgeText({ text: on === false ? 'off' : '' });
chrome.storage.local.get('on', r => badge(r.on));
chrome.storage.onChanged.addListener(c => { if (c.on) badge(c.on.newValue); });
