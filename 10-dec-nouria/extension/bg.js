// Ants Playing the Web (gallery): the extension's background.
// "go": the gallery hands over the ant and what it carries, a new tab opens on the real site.
// "back": the ant went into the hole on a site; the gallery tab comes back to the front with it, the site tab closes.
// "cut": a photo of the visible page, cut to a word (with its look) or to the shape the ant drew around an image.
// The toolbar button turns the ants on and off (when off, the web works as usual).
const GAME = 'http://127.0.0.1:5500/galerie/';           // used if no gallery was ever opened (change it once the gallery is online)

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.type === 'go') {
    chrome.storage.local.set({ carry: m.carry || null, game: { tab: sender.tab.id, url: m.gameUrl }, on: true });
    chrome.tabs.create({ url: m.url, openerTabId: sender.tab.id });
  }
  if (m.type === 'here') chrome.storage.local.set({ game: { tab: sender.tab.id, url: sender.tab.url } });   // a gallery page was opened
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
  } catch (e) {                                          // the gallery tab is gone: open it again, it picks the ant up
    await chrome.storage.local.set({ pendingBack: { carry } });
    await chrome.tabs.create({ url: (game && game.url) || GAME });
  }
  chrome.tabs.remove(fromTab);
}

// m.rect: the part of the screen (CSS px), m.vw: the page width (CSS px), m.poly: the shape to keep (optional),
// m.area: the surface in the gallery (CSS px², optional: natural size; every image gets the same surface), m.k: pixels per CSS px in the result.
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
  if (m.poly) {                                          // keep only what is inside the ant's path
    x.beginPath();
    m.poly.forEach((p, i) => { const px = (p.x - r.x) * c.width / r.w, py = (p.y - r.y) * c.height / r.h; i ? x.lineTo(px, py) : x.moveTo(px, py); });
    x.closePath(); x.clip();
  }
  x.drawImage(bmp, from.x, from.y, from.w, from.h, 0, 0, c.width, c.height);
  const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/webp', quality: 0.8 })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return { img: 'data:image/webp;base64,' + btoa(bin), w, h };
}

chrome.action.onClicked.addListener(async () => {
  const { on } = await chrome.storage.local.get('on');
  const now = on === false;                              // toggle
  await chrome.storage.local.set({ on: now });
  chrome.action.setBadgeText({ text: now ? '' : 'off' });
});
