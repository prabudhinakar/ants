'use strict';
const $ = id => document.getElementById(id), msg = t => { $('msg').textContent = t; setTimeout(() => $('msg').textContent = '', 2500); };
const atlas = new Image(); atlas.src = ANT_SPRITE.atlas;
function paint(id) {
  const c = $('a').getContext('2d'); c.clearRect(0, 0, 120, 120); c.save(); c.translate(60, 62); const sc = 0.62 * (id.look.size || 1); c.scale(sc, sc);
  for (const p of ANT_SPRITE.pieces) c.drawImage(atlas, p.sx, p.sy, p.w, p.h, p.dx, p.dy, p.w, p.h);
  c.fillStyle = `hsla(${id.look.hue},62%,52%,.85)`; c.beginPath(); c.ellipse(0, 24, 3.4, 4.4, 0, 0, 6.283); c.fill(); c.restore();
}
chrome.runtime.sendMessage({ type: 'ident' }, s => {
  if (!s) return; $('nest').value = s.nest; $('quiet').checked = s.quiet;
  atlas.onload = () => paint(s.ident); if (atlas.complete) paint(s.ident);
  $('exp').onclick = async () => { const code = btoa(JSON.stringify(s.ident)); try { await navigator.clipboard.writeText(code); msg('ant code copied'); } catch (e) { $('code').value = code; $('code').select(); msg('copy it from the box'); } };
});
$('go').onclick = () => chrome.runtime.sendMessage({ type: 'openNest' }, () => window.close());
$('quiet').onchange = () => chrome.storage.local.set({ quiet: $('quiet').checked });
$('nest').onchange = () => { let v = $('nest').value.trim().replace(/\/+$/, ''); if (!/^https?:\/\//.test(v)) v = 'https://' + v; chrome.storage.local.set({ nest: v }); $('nest').value = v; msg('saved. reload open pages'); };
$('imp').onclick = () => {
  try { const o = JSON.parse(atob($('code').value.trim())); if (!o.key || o.key.length < 16 || !o.look || !o.ty) throw 0; chrome.storage.local.set({ ident: { key: String(o.key), look: { hue: +o.look.hue || 0, size: +o.look.size || 1 }, ty: ['scout', 'carrier', 'digger'].includes(o.ty) ? o.ty : 'scout' } }, () => { paint({ look: o.look }); msg('your ant is back'); }); }
  catch (e) { msg('that code does not look right'); }
};
