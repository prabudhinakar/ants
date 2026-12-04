// Ants Playing the Web: the extension's background.
// "go": the game hands over the ant and its word, a new tab opens on the real site.
// "back": the ant went into the hole on a site; the game tab comes back to the front with the word, the site tab closes.
// The toolbar button turns the ants on and off (when off, the web works as usual).
const GAME = 'https://nouriakiwi-glitch.github.io/ants-playing-the-web/';   // used if the game tab was closed

chrome.runtime.onMessage.addListener((m, sender) => {
  if (m.type === 'go') {
    chrome.storage.local.set({ carry: m.carry || null, game: { tab: sender.tab.id, url: m.gameUrl }, on: true });
    chrome.tabs.create({ url: m.url, openerTabId: sender.tab.id });
  }
  if (m.type === 'back') back(m.carry || null, sender.tab.id);
});

async function back(carry, fromTab) {
  const { game } = await chrome.storage.local.get('game');
  try {
    await chrome.tabs.sendMessage(game.tab, { type: 'back', carry });
    const t = await chrome.tabs.update(game.tab, { active: true });
    await chrome.windows.update(t.windowId, { focused: true });
  } catch (e) {                                          // the game tab is gone: open the game again, it picks the word up
    await chrome.storage.local.set({ pendingBack: { carry } });
    await chrome.tabs.create({ url: (game && game.url) || GAME });
  }
  chrome.tabs.remove(fromTab);
}

chrome.action.onClicked.addListener(async () => {
  const { on } = await chrome.storage.local.get('on');
  const now = on === false;                              // toggle
  await chrome.storage.local.set({ on: now });
  chrome.action.setBadgeText({ text: now ? '' : 'off' });
});
