// Soil: a seamless tile of earth (grain, soft patches, pebbles, thin cracks), made once in the browser. No image file.
// makeSoil(base) -> canvas.  Used by the nest (as a pattern that scrolls with the ground) and the credits page (as a background).
function makeSoil(base, T) {
  T = T || 512;
  let seed = 7;
  const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const c = document.createElement('canvas'); c.width = c.height = T;
  const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, T, T);
  const wrap = (x, y, r, draw) => { for (const dx of [-T, 0, T]) for (const dy of [-T, 0, T]) if (x + dx > -r && x + dx < T + r && y + dy > -r && y + dy < T + r) draw(x + dx, y + dy); };
  for (let i = 0; i < 28; i++) {                         // soft patches, a little lighter or darker
    const x = rnd() * T, y = rnd() * T, r = 50 + rnd() * 110, dark = rnd() < 0.55;
    wrap(x, y, r, (px, py) => { const gr = g.createRadialGradient(px, py, 0, px, py, r); gr.addColorStop(0, dark ? 'rgba(70,40,15,0.13)' : 'rgba(255,225,180,0.12)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(px - r, py - r, r * 2, r * 2); });
  }
  for (let i = 0; i < 7000; i++) {                       // grain
    const x = rnd() * T, y = rnd() * T, s = 0.4 + rnd() * 1.2, light = rnd() < 0.45;
    g.fillStyle = light ? 'rgba(255,230,190,' + (0.06 + rnd() * 0.14) + ')' : 'rgba(60,30,10,' + (0.07 + rnd() * 0.16) + ')';
    wrap(x, y, s, (px, py) => g.fillRect(px, py, s, s));
  }
  for (let i = 0; i < 9; i++) {                          // thin cracks
    let x = rnd() * T, y = rnd() * T, a = rnd() * 6.28;
    g.strokeStyle = 'rgba(55,28,10,0.16)'; g.lineWidth = 0.7;
    const pts = [[x, y]]; for (let k = 0; k < 9; k++) { a += (rnd() - 0.5) * 0.9; x += Math.cos(a) * (6 + rnd() * 9); y += Math.sin(a) * (6 + rnd() * 9); pts.push([x, y]); }
    for (const dx of [-T, 0, T]) for (const dy of [-T, 0, T]) { g.beginPath(); pts.forEach((p, k) => k ? g.lineTo(p[0] + dx, p[1] + dy) : g.moveTo(p[0] + dx, p[1] + dy)); g.stroke(); }
  }
  for (let i = 0; i < 70; i++) {                         // pebbles: a shadow below, the stone, a highlight on top
    const x = rnd() * T, y = rnd() * T, rx = 1.6 + rnd() * 4.2, ry = rx * (0.6 + rnd() * 0.4), rot = rnd() * 3, tone = 150 + rnd() * 60;
    wrap(x, y, rx + 3, (px, py) => {
      g.fillStyle = 'rgba(40,20,5,0.22)'; g.beginPath(); g.ellipse(px + 0.9, py + 1.3, rx, ry, rot, 0, 7); g.fill();
      g.fillStyle = 'rgb(' + (tone + 10) + ',' + (tone - 25) + ',' + (tone - 65) + ')'; g.beginPath(); g.ellipse(px, py, rx, ry, rot, 0, 7); g.fill();
      g.fillStyle = 'rgba(255,240,215,0.28)'; g.beginPath(); g.ellipse(px - rx * 0.25, py - ry * 0.3, rx * 0.5, ry * 0.4, rot, 0, 7); g.fill();
    });
  }
  return c;
}
