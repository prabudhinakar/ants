# Ants Playing the Web

Ants walk on the real web. Your ant takes the words and images of any site, carries them down a hole in the corner of the page and brings them to a shared nest, where everybody's ants meet, push each other's pieces and walk back to the sites the pieces came from. Theme: **co-presence**, being on the same page as strangers, only through traces.

By Prabu and Nouria Da Ros.

## Try it
- The nest (landing page): https://ants.ichiokuberry.in (download the plugin there, desktop Chrome / Edge / Brave / Opera).
- Plugin: unzip, open `chrome://extensions`, turn on Developer mode, **Load unpacked**, choose the folder.
- In the popup: the ant either **follows your pointer** or **eats by itself**.

## Where things are
- `11-dec/` — **the code** (current version): `server/` (Node, no dependencies), `public/` (nest + credits page), `extension/` (the plugin), `deploy/`. See `11-dec/CLAUDE.md`.
- `logbook/` — notes on the research and the process.
- `3-dec/`, `4-dec-nouria/`, `10-dec-nouria/`, `25-nov/` — earlier versions, kept for reference.

## Run locally
`cd 11-dec && node server/server.js`, then open http://localhost:8080.

## Credits
- Charcoal ant drawing and the first gallery and plugin: Nouria Da Ros.
- [p5.js](https://p5js.org/) 1.9.4 (LGPL) for the nest. Everything else is plain HTML, CSS, JavaScript and Node.js.
- Type: the visitor's system Helvetica / Arial.
- Words and images in the nest belong to the sites they were taken from; each piece links back.
- Code written with help from Claude Code (Anthropic).
