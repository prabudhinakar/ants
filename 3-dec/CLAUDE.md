# Ants Stealing the Web — co-presence (Prabu + Nouria Da Ros)

A Chrome extension plus one shared nest. On any website you right-click and choose **Eat**: an ant comes out of a tunnel at the nearest screen edge, takes the word / button / image / element, and carries it to the shared nest. The thing is gone from the page (in your own tab) and comes back by fading in after 10 minutes. In the nest everyone walks as ants and sees everyone; every stolen object is a link back to the page it came from.

Live (planned): https://ants.ichiokuberry.in

## Layout
- `extension/` — Chrome MV3 extension (load unpacked; a copy sits on Prabu's Desktop as "Ants Extension").
  - `background.js` menu entry, capture (original image bytes, or screen pixels at device resolution), upload.
  - `content.js` tunnel, ant animation (canvas in a closed shadow root), removal + fade-in, persistence across reloads, presence on pages, identity hand-over to the nest page.
  - `popup.html/js` nest address (default `http://localhost:8080`), quiet mode, ant code export/import.
  - `antsprite.js` the charcoal ant cut into pieces (body, 6 legs, 2 antennae) as one data-URL atlas; same file in `public/`.
- `server/server.js` — Node, no deps: items + files, chambers per domain, presence (SSE `/events`, POST `/api/act`), 5 bots, persistence. `widths.json` = font widths for bot cards.
- `public/index.html` — the nest (plain canvas): light warm soil, fog of dust, objects at 1:1 pixels, ants, arrows to your own objects.
- The previous version (article-page world with portals and marketplace, plus Nouria's original prototype) is in `../25-nov/`, untouched.
- `Dockerfile`, `deploy/` — container, compose file, Caddy snippet.

## Run locally
From this folder (`3-dec/`): `node server/server.js` (PORT 8080, state in `server/data/`, git-ignored), open http://localhost:8080. Load `extension/` at chrome://extensions (Developer mode → Load unpacked). Env: `PORT`, `DATA_DIR`, `PACE_MS` (bot card pace). To go live, set the nest address in the extension popup (or change `DEFAULT_NEST` in `background.js`).

## Deploy
Docker on a VPS, from `3-dec/`: `docker compose -f deploy/docker-compose.yml up -d --build`. State lives in the `ants_data` volume. The nest starts fresh (old word-world data is not migrated).

## Agreed design
- Menu: right-click → **Eat**. Targets: selected text or the word under the cursor, buttons, images, any element/icon/badge. Password/payment/form fields can never be eaten. No tokens, no marketplace, no accounts, no moderation.
- Fidelity: images keep their original bytes (plain `<img>`) or the page pixels at screen resolution; text/buttons/elements are pixel captures (background, font, size, shape) plus computed styles. Shown 1:1 in CSS px in the nest, no rim, soft shadow only. Cap 8 MB per item. Only png/jpeg/gif/webp accepted (magic-byte check); no scripts ever stored.
- Item = link: click/Enter in the nest opens the source page (with `#id` anchor if known). A button's own script/link is never kept.
- On the page: the tunnel appears only after you eat on that site (per origin), stays, is draggable to another edge, click = open the nest. Ant comes out of the tunnel, walks (wobble), inspects (antennae tap), bites (crumbs), takes it, returns, tunnel puffs. Words leave a gap (opacity 0), elements go opacity 0; both fade back after 10 min, also if the page is reloaded meanwhile (records in chrome.storage). Removal is local to your tab only.
- Failure beats: can't capture / too big / form field → ant sniffs, shakes head, page untouched.
- Nest: top-down, warm and cosy, light soil, ants always dark (your charcoal drawing, cut into pieces, small leg and antenna movements only). Fog of dust over unexplored earth (shared, persistent). One chamber per website domain. Arrows (closest 2) to your own objects when off-screen; small marker on your own objects.
- Co-presence: everyone sees everyone live; courier ant carries a new object from the shaft to its place (thump, dust, pulse); call pulse (Q), scent marks (F, fade 1 h), follow (G), antennae turn toward a nearby ant, sleeping-ant shape for 8 min after leave, soft push. On pages: tunnel glows when ants are in the nest; a faint ghost ant crosses the page edge if others ate on this domain in the last day. Quiet mode turns the page presence off.
- Identity: anonymous key in the extension, handed to the nest page by the content script (postMessage, only on the configured nest origin); without the extension you are a guest. Ant code export/import in the popup.
- Controls: WASD/arrows or hold mouse, Shift boost, Space carry/drop own object, E eat own object, Enter open link, Q call, F scent, G follow; touch buttons on phones.

## Open items / risks
- Real Chrome on the Desktop still to test (Windows Chrome reaching WSL `localhost:8080`), plus real sites (iframes are not supported yet).
- Not built yet: two ants carrying the same element together, gifting an item, joint digging, same-item flash, "waiting ant".
- Sites with strict canvas/overlay behaviour or shadow-DOM-heavy pages may fail to capture; the ant then declines.
- Bots only add word cards (wikipedia/archive links), not real web pages.

## Working conventions
- Don't build or change anything until the user says "GO"; until then we only discuss.
- Keep it minimal. No dependencies unless unavoidable. Never commit secrets.
