# 4-dec-nouria — Nouria's version (4 Dec 2026)

Nouria's p5.js + MQTT game (p5 and the broker come from the web, nothing to install) and her Chrome extension. All game text is in English.

## Files
- `index.html` — the whole game. AUTOMA (act 1: corporate site, belt of funny data, Ava the AI manager warns the ant) → stealing a word and walking into the crack = DATA BREACH, the ant falls into the Dark'Ant page → nest with pheromone traces. A third hole on the Dark'Ant page leads to a low-angle view of five towers: four invented sites to rob (FaceTok terms, The Daily Record, StockPulse, Gogol), each with a hole back, and "anywhere" (the real web, needs the extension).
- `ant.png` — Nouria's charcoal ant, cut into body / legs / antennae and animated in code.
- `extension/` — Chrome extension (MV3, no deps): the ant walks on any real site and takes real words (the blank stays, shared per page over the same MQTT broker); a hole bottom-right brings it back to the game with its word. Talks to the game page through `data-ants-game` / `data-ants-ext` and window messages.

## Run
- Game: serve the folder (VS Code Live Server, or `python3 -m http.server`) and open `index.html`. Opening the file directly does not load `ant.png`.
- Extension: Chrome → `chrome://extensions` → Developer mode → "Load unpacked" → choose `extension/`. Then in the game, go to the fifth tower ("anywhere") and wait on its door.

## Shared
MQTT broker `wss://broker.emqx.io:8084/mqtt`, room `head-mediadesign-ants/crit`.
