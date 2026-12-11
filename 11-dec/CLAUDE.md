# Ants — 11-dec (current work: Prabu + Nouria merged)

Chrome plugin + shared nest. Nouria's engine (endless gallery, ant that follows the pointer, hole, word/image cut-outs, charcoal ant)
with Prabu's server. The nest is the landing page. No dependencies; Node 22 server with its own WebSocket, zip and image code.
Live: https://ants.ichiokuberry.in (haki VPS, `~/ants`, docker `ants-ants-1`, volume `ants_ants_data`; `ssh -p 2222 haki@160.250.204.83`).

## Layout
- `server/server.js` — static pages, `/ants-extension.zip` (built on the fly; its `config.js` is replaced by the server's own address), `/api/info`,
  `POST /api/img` + `/img/<hash>` (original pictures kept as files, up to 8 MB, png/jpeg/webp), WebSocket `/ws?room=nest|w/<pagekey>&id=`.
  Nest pieces persist in `DATA_DIR/items.json`; page rooms (taken words/images, blocks) live in memory for 10 min. Unreferenced pictures are deleted after a day.
  **Three bots** (`bot-1..3`, resident ants): each brings 2 words + 2 pictures an hour from public news/art feeds (list in `FEEDS`); a piece stays 3 h, then goes. Only public addresses are fetched.
  Env: `PORT, DATA_DIR, PUBLIC_URL, ADMIN_KEY, BOT_FEEDS (comma list), BOT_HOUR_MS, BOT_LIFE_MS, BOT_ALLOW_PRIVATE (tests only)`.
- `public/index.html` — the nest (p5.js from jsDelivr). `public/soil.js` — soil texture tile (also used by `credits.html`). `public/ant.png` — small ant drawing.
- `public/credits.html` — credits sub-page. A page of the web like any other for the plugin (`data-ants-credits`): ants walk there, take its words and drawing, the corner hole leads back to the nest.
- `extension/` — MV3 plugin v1.2: `content.js` (ant, taking, blocks, auto mode, relay), `bg.js` (tabs, screenshots, picture upload), `popup.*` (controller), `defaults.js` (settings), `config.js`.
- `deploy/`, `Dockerfile` — Caddy → container, volume `ants_data`.

## Agreed design
- **Popup controller** (like an ad blocker): power, "off on this site", move = follow cursor | automatic, take with 1 click | 2 clicks | hold still, drop with 1 | 2 clicks, links leave alone | can take, take words / images, solid blocks, show other ants, share with the nest (off = private), hole corner, more (speed, appetite, mouse takes over, nest address, reset). Settings live in `chrome.storage.local.cfg`.
- One click takes, one click drops (a click on a link/button still works while carrying), one click picks a block up again. Auto mode: the ant picks a visible word/image, takes it, carries it to the hole; a piece it arrived with is first put down on the page.
- Pieces put down on a page are **blocks** (the ant pushes them; they slide, turn, stop against each other; shared with every ant on the page, 10 min).
- **Images keep their original pixels** (file on the server, 8 MB max). While carried they are small (preview); when put down in the nest they get their original size back. Words are cut at their real size, 2x sharp. Blocks on sites stay at carrying size.
- **Nest**: soil texture, ant always charcoal, no white edges. Standing **still** on a piece for 1 s (ring above the head fills) opens its site; moving resets it. Footprints (stride 20 px, max 1500, fade in 3 min, one fill per print). The **web hole shows only when the plugin is present**; the credits hole always.
- **Smoothness**: all movement is by time (dt), others' positions are sent 20x/s and shown ~110 ms late, interpolated; camera unrounded; image shadow is a cheap rect; originals load quietly near the ant (decode, preview stays until ready).
- **Shift** eases the nest view out to 60% (half-life 150 ms); release eases back. On phones: stick pushed to the end.
- **Holes**: no piece within 150 px of a hole (client pushes a placed piece out; server `clearOfHoles` enforces it for every piece, bots included).
- **Stillness**: the ant walks when the pointer is >12 px from its head and stops at 5; the 1 s timer restarts only if the head leaves a 14 px circle. Without the plugin the site opens in the same tab (Back restores the ant, `sessionStorage.antsAt`).
- Taking plain words redraws them at once (no screenshot, no flicker); fancy text (shadow, gradient, picture behind) still uses the screenshot.
- **Popup**: black and white, minimal.
- **Phones** (coarse pointer): nest only, joystick (default) or tilt; tap anywhere picks up / puts down. No plugin on phones, no web hole.
- Ant on a site: no glow, faint soft shadow. No stand-in ant is drawn while the real drawing loads.
- Leaving the nest through a hole with a piece deletes it from the nest (it travels with the ant). The ant comes out ~70 px from the hole and the hole stays shut for ~2 s.
- When an ant goes home the existing nest tab is reused (even asleep / on the credits page); a new tab only if none exists.
- Plugin is a zip (no Chrome Web Store). Safari / Firefox / phones: no plugin.

## Run locally
`cd 11-dec && node server/server.js` (port 8080). Load `extension/` unpacked (its `config.js` points at localhost:8080), or download the zip from the nest.

## Deploy
Copy `Dockerfile server public extension deploy` to `~/ants` on the VPS (it is not a git checkout), then `docker compose -f deploy/docker-compose.yml up -d --build`. Old world is backed up in `~/ants-old-world-2026-12-11`.

## Not done / ideas
- Credits page still has two "to complete" notes (school/year/tutors, helpers). Team roles on it are a guess.
- Pages whose CSP blocks WebSockets: the ant works alone there. Auto mode only runs in the visible tab. Tilt is untested on real hardware.
- Repo has root `README.md` + `logbook/`; code stays in version folders (no `code/` folder).
