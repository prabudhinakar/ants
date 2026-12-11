// The popup: a small controller (power, this site, how the ant moves, takes and drops, what it can do). Every change applies at once.
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const DEF = globalThis.ANTS_DEFAULTS, nestDef = globalThis.ANTS_NEST || '';
let cfg = { ...DEF }, on = true, nest = '', host = '';
$('#v').textContent = 'v' + chrome.runtime.getManifest().version;
$('#nest').placeholder = nestDef;

const save = () => chrome.storage.local.set({ cfg });
function paint() {
  $('#power').classList.toggle('off', !on);
  const site = cfg.offSites.includes(host);
  $('#status').textContent = !on ? 'Off everywhere' : site ? 'Off on ' + host : (cfg.mode === 'auto' ? 'On, eating by themselves' : 'On, following the cursor');
  $('#site').classList.toggle('on', site);
  $('#siteLabel').textContent = host ? 'Off on ' + host : 'Off on this site';
  $('#site').style.opacity = host ? 1 : 0.35;
  for (const seg of $$('.seg')) for (const b of $$('button', seg)) b.classList.toggle('on', String(cfg[seg.dataset.key]) === b.dataset.v);
  for (const t of $$('.tg[data-key]')) t.classList.toggle('on', !!cfg[t.dataset.key]);
  for (const i of $$('#corner i')) i.classList.toggle('on', i.dataset.v === cfg.corner);
  $('#nest').value = nest;
}
chrome.storage.local.get(['on', 'cfg', 'nest'], r => {
  on = r.on !== false; cfg = { ...DEF, ...(r.cfg || {}) }; nest = r.nest || '';
  chrome.tabs.query({ active: true, currentWindow: true }, tabs => { try { const u = new URL(tabs[0].url); if (/^https?:$/.test(u.protocol)) host = u.hostname; } catch (e) {} paint(); });
  paint();
});
$('#power').onclick = () => { on = !on; chrome.storage.local.set({ on }); paint(); };
$('#site').onclick = () => { if (!host) return; cfg.offSites = cfg.offSites.includes(host) ? cfg.offSites.filter(h => h !== host) : [...cfg.offSites, host]; save(); paint(); };
for (const seg of $$('.seg')) for (const b of $$('button', seg)) b.onclick = () => { cfg[seg.dataset.key] = 'num' in seg.dataset ? +b.dataset.v : b.dataset.v; save(); paint(); };
for (const t of $$('.tg[data-key]')) t.onclick = () => { cfg[t.dataset.key] = !cfg[t.dataset.key]; save(); paint(); };
for (const i of $$('#corner i')) i.onclick = () => { cfg.corner = i.dataset.v; save(); paint(); };
$('#nest').onchange = () => { const v = $('#nest').value.trim().replace(/\/+$/, ''); nest = /^https?:\/\//.test(v) ? v : ''; chrome.storage.local.set({ nest }); paint(); };
$('#reset').onclick = e => { e.preventDefault(); cfg = { ...DEF, offSites: cfg.offSites }; save(); paint(); };
$('#open').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: (nest || nestDef) + '/' }); };
