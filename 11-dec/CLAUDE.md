# Ants — 11-dec (current work: Prabu + Nouria merged)

Chrome plugin + shared nest. Nouria's engine (endless gallery, ant that follows the pointer, hole, word/image cut-outs, charcoal ant)
with Prabu's server. The nest is the landing page. No dependencies; Node 22 server with its own WebSocket and zip code.

## Layout
- `server/server.js` — static pages, `/ants-extension.zip` (built on the fly; its `config.js` is replaced by the server's own address), `/api/info`,
  WebSocket `/ws?room=nest|w/<pagekey>&id=`. Nest pieces persist in `DATA_DIR/items.json`. Page rooms (taken words/images, blocks) live in memory, 10 min.
- `public/index.html` — the nest (p5.js from jsDelivr). Holes: the web (middle), credits (top left). Download banner (desktop Chromium only, shows the 3 "load unpacked" steps).
  `?admin=KEY` shows "clear all / clear traces" (needs `ADMIN_KEY` on the server, or a local connection).
- `public/credits.html` — credits sub-page (`data-ants-skip`: the plugin does nothing there). Has two "to complete" placeholders (school/year/tutors, helpers).
- `extension/` — MV3 plugin v1.0: `content.js` (ant, taking, blocks, auto mode, page relay), `bg.js` (tabs, screenshots), `popup.*` (on/off, mode, nest address), `config.js`.
- `deploy/`, `Dockerfile` — same VPS setup as `3-dec/` (Caddy → container, volume `ants_data`).

## Agreed design
- Plugin modes (popup): **follow** (ant follows pointer; click word/image to take it; double-click to put down) or **auto** (ant picks a visible word/image, takes it, carries it to the corner hole; moving the mouse steers for ~2 s; a piece it arrived with from the nest is first put down on the page).
- Hole bottom-right of every page = back to the nest (site tab closes, nest tab comes to front).
- Pieces put down on a page are **blocks**: the ant pushes them (slides, turns, stops against others, dust, antennae twitch near them, slower when pushing); click picks up. Shared with every ant on that page, kept 10 min.
- Nest: earth background, ant always charcoal, no white edges on pieces. Standing on a piece for **1 s** lights it and fills a ring; staying opens its site. Traces = footprints (fade 10 min).
- Leaving the nest through the hole with a piece deletes it from the nest (it travels with the ant); putting it down again re-creates it.
- Plugin is a zip (no Chrome Web Store). Safari/Firefox/mobile: no plugin (nest still viewable).

## Run locally
`cd 11-dec && node server/server.js` (port 8080; `PORT`, `DATA_DIR`, `PUBLIC_URL`, `ADMIN_KEY` optional). Load `extension/` unpacked (its `config.js` points at localhost:8080), or download the zip from the nest.

## Not done / ideas
- Not deployed yet (VPS still serves the old world). Repo has no root README / `code/` / `logbook/` yet (course brief asks for them).
- Pages whose CSP blocks WebSockets: the ant works alone there. Auto mode only runs in the visible tab.
- Other ants don't collide with blocks locally; they only push by their `bmove` messages.
