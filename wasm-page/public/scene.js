// The moving background behind the menu: soft light shafts, silk-thin ribbons along the bottom
// and single cherry petals. Everything is drawn here with Canvas 2D; no game artwork.
//
// Two canvases share one requestAnimationFrame. Light is soft, so it is drawn at a quarter of the
// size and every other frame; ribbons and petals are drawn sharp. Textures, gradients and petals
// are made once per size, so a frame creates no objects and uses no blur filter.
// When a game runs, the tab is hidden or the menu closes, the loop is cancelled, not hidden.
window.PPSSPPScene = (() => {
  "use strict";
  const TAU = Math.PI * 2;
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);
  // Lingers where the petal faces us and turns quickly through its thin edge, as a falling petal does.
  const flip = a => a - .42 * Math.sin(2 * a);

  /* ── What to draw ─────────────────────────────────────────────── */
  // Shafts: place across the page (share of the slanted axis), width, strength, drift period in seconds.
  const SHAFT_TILT = 22 * Math.PI / 180;
  const SHAFTS = [
    { at: .375, width: .15, alpha: .10, period: 47, turn: 2.2, breathe: 31, color: [176, 150, 255] },
    { at: .62, width: .10, alpha: .12, period: 38, turn: 2.8, breathe: 43, color: [200, 162, 255] },
    { at: .86, width: .13, alpha: .15, period: 56, turn: 3.4, breathe: 37, color: [236, 178, 244] },
  ];
  const DEPTHS = [ // share of petals, size in px, opacity, seconds from top to bottom
    { share: .4, size: [4, 8], alpha: [.20, .35], fall: [24, 30], sway: 10 },
    { share: .5, size: [8, 14], alpha: [.40, .60], fall: [19, 25], sway: 20 },
    { share: .1, size: [14, 20], alpha: [.55, .75], fall: [15, 19], sway: 30 },
  ];
  // One petal each: pointed root at the bottom, wide end with the notch at the top, box -50..50.
  const PETALS = [
    "M1 48C-14 36-34 12-33-12C-32-32-20-45-9-47C-5-44-2-39 1-33C5-39 9-45 14-46C27-41 35-26 33-7C30 16 14 37 1 48Z",
    "M-3 48C-19 33-31 13-29-11C-28-29-19-43-7-48C-4-43-1-39 1-35C6-38 11-42 17-42C29-33 33-18 29-1C24 19 9 38-3 48Z",
    "M4 48C-8 39-31 18-35-7C-37-25-28-41-15-45C-10-43-6-38-4-32C1-39 6-46 12-48C25-42 32-25 31-8C29 15 16 35 4 48Z",
    "M0 48C-10 34-25 16-26-9C-26-28-17-44-7-49C-4-46-1-40 1-35C4-40 8-44 13-45C23-37 28-22 26-6C23 15 10 34 0 48Z",
    "M-5 47C-24 34-38 11-34-13C-31-30-20-42-8-44C-3-42 0-37 2-31C7-36 13-40 19-39C30-30 35-15 30 2C24 21 10 38-5 47Z",
  ];
  const TINTS = [ // light edge, body, root
    ["#ffe9f2", "#ffc4dc", "#f58cb9"],
    ["#fff3f7", "#ffd6e5", "#f7a5c8"],
    ["#f8e8ff", "#ecc4f0", "#d48fd8"],
  ];

  function canvas(width, height) {
    const el = document.createElement("canvas");
    el.width = Math.max(1, Math.round(width)); el.height = Math.max(1, Math.round(height));
    return el;
  }
  // Paints a texture from a function of (0..1, 0..1) that returns opacity 0..1.
  function texture(width, height, [r, g, b], alpha) {
    const el = canvas(width, height), ctx = el.getContext("2d"), image = ctx.createImageData(width, height), data = image.data;
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
      data[i + 3] = clamp(alpha((x + .5) / width, (y + .5) / height), 0, 1) * 255 + Math.random();
    }
    ctx.putImageData(image, 0, 0);
    return el;
  }
  // Feathered across, fading with distance, with faint streaks so it reads as light in air.
  const shaftTexture = (color, seed) => texture(128, 256, color, (x, y) => {
    const spread = mix(.62, 1, y), u = (x - .5) / spread;
    const across = Math.exp(-u * u * 22) * smooth(clamp((.5 - Math.abs(x - .5)) * 6, 0, 1));
    const streaks = .84 + .10 * Math.sin(u * 15 + seed * 2.1) + .06 * Math.sin(u * 27 + seed * 5.3 + y * 1.5);
    return across * streaks * smooth(clamp(y * 9, 0, 1)) * Math.pow(1 - y, 1.5);
  });
  const glowTexture = color => texture(128, 128, color, (x, y) => Math.pow(clamp(1 - Math.hypot(x - .5, y - .5) * 2, 0, 1), 2));

  function petalSprite(path, [edge, body, root], size, back) {
    const el = canvas(size, size), ctx = el.getContext("2d");
    ctx.setTransform(size / 104, 0, 0, size / 104, size / 2, size / 2);
    const fill = ctx.createLinearGradient(back ? 24 : -24, -46, 6, 48);
    fill.addColorStop(0, edge); fill.addColorStop(.5, body); fill.addColorStop(1, root);
    ctx.fillStyle = fill; ctx.fill(path);
    ctx.save(); ctx.clip(path);
    // The curl: one side of the thin sheet turns away from the light.
    const curl = ctx.createLinearGradient(-36, 0, 36, 0);
    curl.addColorStop(0, back ? "#7a3a8a66" : "#9a4a8a00"); curl.addColorStop(.55, "#9a4a8a00"); curl.addColorStop(1, back ? "#9a4a8a00" : "#9a4a8a4d");
    ctx.fillStyle = curl; ctx.fillRect(-52, -52, 104, 104);
    if (size > 24) {
      ctx.strokeStyle = "#e27fb026"; ctx.lineWidth = 1.6; ctx.beginPath();
      for (const [x, y, bend] of [[0, -30, 0], [-17, -32, -9], [18, -29, 10]]) { ctx.moveTo(0, 44); ctx.quadraticCurveTo(bend, 6, x, y); }
      ctx.stroke();
    }
    ctx.restore();
    if (back) { ctx.globalCompositeOperation = "source-atop"; ctx.fillStyle = "#5a2a7a24"; ctx.fillRect(-52, -52, 104, 104); }
    return el;
  }

  /* ── State ────────────────────────────────────────────────────── */
  let host, light, lightCtx, main, ctx, width = 0, height = 0, scale = 1, lightScale = .25, unit = 1;
  let shaftArt, glowViolet, glowRose, glint, ribbonPaint, veilPaint, petalArt;
  let petals = [], raf = 0, last = 0, clock = 0, speed = 0, lightTurn = 0, ready = false;
  let level = 0, slow = 0, sampled = 0, span = 0; // 0 full, 1 fewer petals and pixels, 2 also half rate
  let pointerX = 0, pointerY = 0, driftX = 0, driftY = 0;
  const POINTS = 49, xs = new Float32Array(POINTS), curves = [0, 1, 2, 3].map(() => new Float32Array(POINTS));
  const stats = { running: false, frames: 0, drawMs: 0, level: 0, petals: 0, pixels: 0 };
  const still = matchMedia("(prefers-reduced-motion: reduce)"), hover = matchMedia("(hover: hover) and (pointer: fine)");

  function makePetal(depth, anywhere) {
    const d = DEPTHS[depth], roll = Math.random(), pick = ([a, b]) => mix(a, b, Math.random());
    const petal = {
      depth, size: mix(d.size[0], d.size[1], roll) * unit, alpha: mix(d.alpha[0], d.alpha[1], roll), fall: pick(d.fall), sway: d.sway * unit * pick([.7, 1.3]),
      shape: Math.floor(Math.random() * PETALS.length), tint: Math.floor(Math.random() * TINTS.length),
      x: 0, y: 0, phase: Math.random() * TAU, beat: TAU / pick([4.5, 8]), wander: Math.random() * TAU,
      ax: Math.random() * TAU, ay: Math.random() * TAU, az: Math.random() * TAU,
      vx: pick([.35, .95]) * (Math.random() < .5 ? -1 : 1), vy: pick([.3, .8]) * (Math.random() < .5 ? -1 : 1), vz: pick([.12, .4]) * (Math.random() < .5 ? -1 : 1),
      lift: pick([4, 16]), lifting: 0,
    };
    petal.x = Math.random() * width * 1.1;
    petal.y = anywhere ? Math.random() * height : -petal.size * mix(1, 4, Math.random());
    return petal;
  }
  function fillPetals() {
    const target = Math.round(clamp(width * height / (1920 * 1080) * 26, 10, 32) * (level ? .6 : 1));
    const counts = [Math.round(target * DEPTHS[0].share), 0, Math.max(1, Math.round(target * DEPTHS[2].share))];
    counts[1] = target - counts[0] - counts[2];
    petals = counts.flatMap((count, depth) => Array.from({ length: count }, () => makePetal(depth, true)));
    stats.petals = petals.length;
  }

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    const sx = width ? w / width : 1, sy = height ? h / height : 1, first = !width;
    width = w; height = h; unit = clamp(Math.min(w / 1920, h / 1080), 1, 1.8);
    // Sharp enough for a petal's notch, but never more than about four million pixels.
    scale = Math.min(devicePixelRatio || 1, level ? 1 : 2, Math.sqrt((level ? 1.6e6 : 4.2e6) / (w * h)));
    main.width = Math.round(w * scale); main.height = Math.round(h * scale);
    lightScale = Math.min(.25, 640 / w);
    light.width = Math.round(w * lightScale); light.height = Math.round(h * lightScale);
    stats.pixels = main.width * main.height + light.width * light.height;
    ribbonPaint = ctx.createLinearGradient(0, 0, w, 0);
    for (const [at, color] of [[0, "#c8a2ff00"], [.14, "#c8a2ff"], [.45, "#dba0f2"], [.75, "#ff8ecf"], [.92, "#ffc6e4"], [1, "#ff8ecf55"]]) ribbonPaint.addColorStop(at, color);
    veilPaint = ctx.createLinearGradient(0, 0, w, 0);
    for (const [at, color] of [[0, "#59358c00"], [.3, "#8a5ac8"], [.8, "#ff8ecf"], [1, "#c8a2ff40"]]) veilPaint.addColorStop(at, color);
    const sprite = DEPTHS.map(d => Math.ceil(d.size[1] * unit * scale * 1.5));
    petalArt = sprite.map(size => PETALS.map(d => { const path = new Path2D(d); return TINTS.map(tint => [petalSprite(path, tint, size, false), petalSprite(path, tint, size, true)]); }));
    if (first || Math.abs(sx * sy - 1) > .5) fillPetals();
    else for (const p of petals) { p.x *= sx; p.y *= sy; }
  }

  /* ── Light: glow and shafts ───────────────────────────────── */
  function blob(image, x, y, w, h, alpha) { lightCtx.globalAlpha = alpha; lightCtx.drawImage(image, x - w / 2, y - h / 2, w, h); }
  function drawLight(t) {
    const c = lightCtx, w = width, h = height;
    c.setTransform(lightScale, 0, 0, lightScale, 0, 0); c.clearRect(0, 0, w, h);
    const px = driftX * 3, py = driftY * 3;
    blob(glowViolet, w * .9 + px, h * -.04 + py, w * 1.15, h * 1.5, .40 + .06 * Math.sin(t * TAU / 90));
    blob(glowRose, w * .98 + px, h * 1.02 + py, w * .75, h * .8, .15 + .04 * Math.sin(t * TAU / 73 + 2));
    const lx = driftX * 6, ly = driftY * 6;
    // The slanted axis and the places on it are those of the still shafts the page had before.
    const ax = Math.cos(SHAFT_TILT), ay = Math.sin(SHAFT_TILT), axis = w * ax + h * ay, length = h / ax * 1.12;
    for (let i = 0; i < SHAFTS.length; i++) {
      const s = SHAFTS[i], a = t * TAU / s.period + i * 2.4, wave = Math.sin(a) * .75 + Math.sin(a * .53 + i) * .25;
      const at = (s.at - .5) * axis + wave * w * .022, wide = s.width * axis * 1.9;
      const turn = SHAFT_TILT + (Math.sin(a * .81 + 1.3) * s.turn) * Math.PI / 180;
      // Pivot where the shaft enters at the top edge.
      const x = w / 2 + at * ax + (h / 2 + at * ay) * Math.tan(SHAFT_TILT) + lx, y = -h * .06 + ly;
      c.translate(x, y); c.rotate(turn);
      c.globalAlpha = s.alpha * 1.5 * (1 + .2 * Math.sin(t * TAU / s.breathe + i));
      c.drawImage(shaftArt[i], -wide / 2, 0, wide, length);
      c.setTransform(lightScale, 0, 0, lightScale, 0, 0);
    }
  }

  /* ── Ribbons ──────────────────────────────────────────────────── */
  // Long waves whose lengths and periods never line up, plus a crest at the lower right.
  // Stays between 72% and 98% of the height, below the reading area.
  function shapeRibbon(out, t, lane) {
    const p = lane * 1.9, crest = .79 + .025 * Math.sin(t * TAU / 67 + p), rise = .085 + .014 * Math.sin(t * TAU / 59 + p);
    for (let i = 0; i < POINTS; i++) {
      const x = i / (POINTS - 1), d = (x - crest) / .17;
      const waves = .022 * Math.sin(x * 5.1 - t * TAU / 61 + p) + .013 * Math.sin(x * 8.3 + t * TAU / 47 + p * 1.7) + .008 * Math.sin(x * 13.7 - t * TAU / 79 + p * .6);
      out[i] = clamp(.915 - x * .02 + waves * (1 + lane * .25) - rise * Math.exp(-d * d) + lane * .012, .72, .985) * height + driftY * 4;
    }
  }
  function trace(ys) {
    ctx.moveTo(xs[0], ys[0]);
    for (let i = 1; i < POINTS - 1; i++) ctx.quadraticCurveTo(xs[i], ys[i], (xs[i] + xs[i + 1]) / 2, (ys[i] + ys[i + 1]) / 2);
    ctx.lineTo(xs[POINTS - 1], ys[POINTS - 1]);
  }
  function stroke(ys, line, alpha) { ctx.globalAlpha = alpha; ctx.lineWidth = line * unit; ctx.beginPath(); trace(ys); ctx.stroke(); }
  function veil(a, b, alpha) {
    ctx.globalAlpha = alpha; ctx.beginPath(); trace(a);
    for (let i = POINTS - 1; i > 0; i--) ctx.quadraticCurveTo(xs[i], b[i], (xs[i] + xs[i - 1]) / 2, (b[i] + b[i - 1]) / 2);
    ctx.closePath(); ctx.fill();
  }
  function drawRibbons(t) {
    for (let i = 0; i < POINTS; i++) xs[i] = (i / (POINTS - 1) * 1.04 - .02) * width + driftX * 4.5;
    for (let lane = 0; lane < 4; lane++) shapeRibbon(curves[lane], t + lane * 37, lane);
    const breath = 1 + .12 * Math.sin(t * TAU / 43);
    ctx.fillStyle = veilPaint; veil(curves[0], curves[2], .07 * breath); veil(curves[1], curves[3], .05); veil(curves[0], curves[3], .035);
    ctx.strokeStyle = ribbonPaint; ctx.lineJoin = "round";
    // Bloom from a few wide, faint strokes instead of a blur filter.
    stroke(curves[0], 26, .018 * breath); stroke(curves[0], 14, .03 * breath); stroke(curves[0], 6, .055 * breath); stroke(curves[0], 1.3, .46 * breath);
    stroke(curves[1], .8, .24); stroke(curves[2], .7, .19); stroke(curves[3], .7, .14);
    // A short brighter stretch glides along each line.
    for (let i = 0; i < 4; i++) {
      const lane = i % 3, along = (t / (52 + i * 11) + i * .29) % 1, at = along * (POINTS - 2), k = at | 0, f = at - k, ys = curves[lane];
      const x = mix(xs[k], xs[k + 1], f), y = mix(ys[k], ys[k + 1], f), wide = (lane ? 90 : 150) * unit;
      ctx.globalAlpha = (lane ? .3 : .5) * Math.sin(along * Math.PI) * (.7 + .3 * Math.sin(t * TAU / 9 + i * 2));
      const turn = Math.atan2(ys[k + 1] - ys[k], xs[k + 1] - xs[k]), cos = Math.cos(turn) * scale, sin = Math.sin(turn) * scale;
      ctx.setTransform(cos, sin, -sin, cos, x * scale, y * scale);
      ctx.drawImage(glint, -wide / 2, -2.5 * unit, wide, 5 * unit);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    }
  }

  /* ── Petals ───────────────────────────────────────────────────── */
  function movePetal(p, t, dt) {
    // A breeze shared by all petals, felt a little later further down, and stronger on near ones.
    const u = p.y / height, near = .6 + p.depth * .3;
    const breeze = (-7 + 9 * Math.sin(t * TAU / 23 + u * 2) + 6 * Math.sin(t * TAU / 37 + u * 3 + 1)) * near * unit;
    const flutter = Math.sin(p.phase);
    p.phase += p.beat * dt * (1 + .35 * Math.sin(t * .31 + p.wander));
    p.lift -= dt;
    if (p.lift <= 0) { p.lifting = 1; p.lift = mix(9, 24, Math.random()); }
    p.lifting = Math.max(0, p.lifting - dt / 1.8);
    const up = Math.sin(p.lifting * Math.PI);
    // Broadside on, a petal floats; edge on, it slips down faster.
    const base = height / p.fall * 1.12, slip = 1 + .38 * Math.sin(p.phase * 2 + .6);
    p.x += (breeze + flutter * p.sway + 9 * unit * Math.sin(t * .23 + p.wander) + up * 16 * unit * Math.cos(p.wander)) * dt;
    p.y += (base * slip - up * base * 1.75) * dt;
    p.ax += (p.vx + .5 * flutter + up * 1.2) * dt; p.ay += (p.vy + .45 * Math.cos(p.phase * .7)) * dt; p.az += (p.vz + .5 * flutter) * dt;
    if (p.y > height + p.size) { Object.assign(p, { y: -p.size * mix(1, 4, Math.random()), x: Math.random() * width * 1.1, lifting: 0 }); }
    else if (p.x < -p.size * 2) p.x = width + p.size; else if (p.x > width + p.size * 2) p.x = -p.size;
  }
  function drawPetal(p) {
    const ax = flip(p.ax), ay = flip(p.ay), sx = Math.sin(ax), cx = Math.cos(ax), sy = Math.sin(ay), cy = Math.cos(ay), sz = Math.sin(p.az), cz = Math.cos(p.az);
    // Rz·Ry·Rx seen from the front; a bowed petal never gets thinner than a sliver.
    let a = cz * cy, b = sz * cy, c = cz * sy * sx - sz * cx, d = sz * sy * sx + cz * cx;
    const facing = cx * cy, area = Math.abs(facing);
    if (area < .3) {
      const grow = (.3 - area) * (facing < 0 ? -1 : 1), u = a * a + b * b, v = c * c + d * d;
      if (v > u) { a += d * grow / v; b -= c * grow / v; } else { const k = grow / u, up = a; c -= b * k; d += up * k; }
    }
    const size = p.size * scale;
    ctx.setTransform(a * size, b * size, c * size, d * size, p.x * scale, p.y * scale);
    ctx.globalAlpha = p.alpha * (.84 + .16 * area);
    ctx.drawImage(petalArt[p.depth][p.shape][p.tint][facing < 0 ? 1 : 0], -.52, -.52, 1.04, 1.04);
  }

  function draw(dt) {
    const start = performance.now();
    if ((lightTurn ^= 1) || !dt) drawLight(clock);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, main.width, main.height); ctx.setTransform(scale, 0, 0, scale, 0, 0);
    let i = 0;
    for (; i < petals.length && petals[i].depth === 0; i++) { if (dt) movePetal(petals[i], clock, dt); drawPetal(petals[i]); }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    drawRibbons(clock);
    for (; i < petals.length; i++) { if (dt) movePetal(petals[i], clock, dt); drawPetal(petals[i]); }
    ctx.globalAlpha = 1;
    stats.frames++; stats.drawMs += performance.now() - start;
  }

  /* ── One loop ─────────────────────────────────────────────────── */
  function tick(now) {
    raf = requestAnimationFrame(tick);
    const passed = now - last;
    if (passed < (level > 1 ? 31 : 15)) return; // at most 60 a second, whatever the screen does
    last = now;
    if (passed < 1000) watch(passed);
    const dt = Math.min(passed, 50) / 1000;
    speed = Math.min(1, speed + dt / 1.4); // eases in after a pause
    driftX += (pointerX - driftX) * Math.min(1, dt * 2.2); driftY += (pointerY - driftY) * Math.min(1, dt * 2.2);
    clock += dt * smooth(speed);
    draw(dt * smooth(speed));
  }
  // Steps down after about three seconds of missed frames; the choice lasts until the page is reloaded.
  function watch(passed) {
    if (level > 1) return;
    sampled++; span += passed; if (passed > 24) slow++;
    if (span < 3000) return; // three seconds of frames
    if (slow > sampled / 2) { stats.level = ++level; if (level === 1) { width = 0; resize(); } }
    sampled = slow = span = 0;
  }
  // The background may move only while the menu is on screen and no game is doing any work behind it.
  function wanted() {
    const on = document.body.classList;
    return on.contains("panel-open") && !document.hidden && !on.contains("menu-motion-off") && !still.matches
      && (!on.contains("emulator-started") || on.contains("session-suspended"));
  }
  function update() {
    if (!ready) return;
    const run = wanted();
    if (run === !!raf) return;
    stats.running = run;
    if (run) {
      if (hover.matches) window.addEventListener("pointermove", follow, { passive: true });
      speed = 0; sampled = slow = span = 0; last = performance.now(); raf = requestAnimationFrame(tick);
    } else { cancelAnimationFrame(raf); raf = 0; window.removeEventListener("pointermove", follow); }
  }
  function follow(event) {
    if (event.pointerType === "touch") return;
    pointerX = .5 - event.clientX / innerWidth; pointerY = .5 - event.clientY / innerHeight;
    pointerX *= 2; pointerY *= 2;
  }

  function start() {
    host = document.querySelector(".console-atmosphere");
    if (!host) return;
    light = host.querySelector(".scene-light"); main = host.querySelector(".scene-main");
    lightCtx = light?.getContext("2d"); ctx = main?.getContext("2d");
    if (!lightCtx || !ctx) return; // the still gradient behind them remains
    shaftArt = SHAFTS.map((s, i) => shaftTexture(s.color, i + 1));
    glowViolet = glowTexture([120, 78, 190]); glowRose = glowTexture([196, 60, 128]);
    glint = texture(128, 16, [255, 226, 242], (x, y) => Math.pow(Math.sin(x * Math.PI), 3) * Math.exp(-Math.pow((y - .5) * 5, 2)));
    ready = true;
    new ResizeObserver(() => { resize(); if (!raf && width) draw(0); }).observe(host);
    new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener("visibilitychange", update); still.addEventListener("change", update);
    resize(); if (width) draw(0);
    update();
  }
  start();
  return { stats, start: update };
})();
