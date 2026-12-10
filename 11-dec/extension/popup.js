// The popup: ants on/off, the two ways the ant works, and the nest's address.
const $ = id => document.getElementById(id);
const def = globalThis.ANTS_NEST || '';
$('v').textContent = 'version ' + chrome.runtime.getManifest().version;
$('nest').placeholder = def;
chrome.storage.local.get(['on', 'mode', 'nest'], r => {
  $('on').checked = r.on !== false;
  document.querySelector('input[name=mode][value=' + (r.mode === 'auto' ? 'auto' : 'follow') + ']').checked = true;
  $('nest').value = r.nest || '';
});
$('on').onchange = () => chrome.storage.local.set({ on: $('on').checked });
for (const r of document.querySelectorAll('input[name=mode]')) r.onchange = () => chrome.storage.local.set({ mode: r.value });
$('nest').onchange = () => { const v = $('nest').value.trim().replace(/\/+$/, ''); chrome.storage.local.set({ nest: /^https?:\/\//.test(v) ? v : '' }); };
$('open').onclick = e => { e.preventDefault(); chrome.storage.local.get('nest', r => chrome.tabs.create({ url: (r.nest || def) + '/' })); };
