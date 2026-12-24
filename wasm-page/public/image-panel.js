/** In-game pause menu and settings panel (Traditional Chinese); needs image-effects.js.
 *  The ` key, the PS button and the menu button pause the game and open it at the pause page.
 *  Home opens the settings beside the running game. */
(() => {
  "use strict";
  const { EFFECTS, PRESETS, Pipeline, defaults, normalize, sameLook } = window.PPSSPPImageEffects;
  const STORE = "ppsspp_image_settings";
  const MEMSTICK = "/home/web_user/.config/ppsspp";
  // Keys the emulator and browser leave free, so rebinding cannot steal a game button.
  const HOTKEYS = /^(Home|End|Insert|Delete|PageUp|PageDown|Backquote|Pause|ScrollLock|F[2-46-9]|F10)$/;
  const KEY_NAMES = { Backquote: "`", PageUp: "Page Up", PageDown: "Page Down", ScrollLock: "Scroll Lock" };

  const keyName = code => KEY_NAMES[code] || code;

  /* ── Stored settings ──────────────────────────────────────────── */
  function parseStore(text) {
    let raw = null;
    try { raw = JSON.parse(text); } catch (_) {}
    const entries = value => value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
    const menuKey = HOTKEYS.test(raw?.menuKey) ? raw.menuKey : "Backquote";
    const hotkey = HOTKEYS.test(raw?.hotkey) && raw.hotkey !== menuKey ? raw.hotkey : menuKey === "Home" ? "End" : "Home";
    return {
      version: 1,
      hotkey, menuKey,
      games: Object.fromEntries(entries(raw?.games).map(([id, settings]) => [id, normalize(settings)])),
      presets: Object.fromEntries(entries(raw?.presets).map(([name, settings]) => [name.slice(0, 40), normalize(settings)])),
    };
  }
  let memory = null;
  const readStore = () => { try { return localStorage.getItem(STORE) ?? memory; } catch (_) { return memory; } };
  const store = parseStore(readStore());
  let saveTimer = 0;
  function save(now = false) {
    clearTimeout(saveTimer);
    const write = () => {
      store.games[gameId] = settings;
      memory = JSON.stringify(store);
      try { localStorage.setItem(STORE, memory); } catch (_) { say("瀏覽器不允許儲存設定。"); }
    };
    if (now) write(); else saveTimer = setTimeout(write, 250);
  }
  window.addEventListener("pagehide", () => { if (gameId) save(true); });

  // PSP game IDs identify a game even if its file is renamed.
  let gameId = "", gameTitle = "", settings = defaults(), pipeline = null, gameVersion = 0;
  function useGame(id, title) {
    if (gameId) save(true);
    gameId = id; gameTitle = title;
    settings = store.games[id] || normalize(PRESETS.original.make());
    pipeline?.configure(settings);
    render();
  }
  async function setGame(file) {
    const version = ++gameVersion;
    if (!file) return;
    let meta = null;
    try { meta = await window.ensureGameMetadata?.(file); } catch (_) {}
    if (version === gameVersion) useGame(meta?.discId || file, meta?.title || file);
  }

  // Post effects switched on in PPSSPP's own menu run first and add to these.
  function coreEffects(text) {
    const section = text.match(/^\[PostShaderList\]\s*$([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] || "";
    return [...section.matchAll(/^\s*PostShader\w*\s*=\s*(\S.*?)\s*$/gm)].map(m => m[1]).filter(name => name !== "Off");
  }
  function readCoreEffects() {
    for (const name of [gameId + "_ppsspp.ini", "ppsspp.ini"]) {
      try { return coreEffects(window.FS.readFile(`${MEMSTICK}/PSP/SYSTEM/${name}`, { encoding: "utf8" })); } catch (_) { /* Try the global file. */ }
    }
    return [];
  }

  /* ── Panel ────────────────────────────────────────────────────── */
  // Layout and spacing follow Apple's interface, with small corners and hairlines in place of cards.
  // The background keeps the colours of the Fate/EXTRA CCC title screen: indigo night, violet light
  // shafts, crimson rings and falling petals. Drawn here; no game artwork.
  const svg = (box, body) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box}">${body}</svg>`)}")`;
  const blossom = (petal, line, core) => svg("100 100", [0, 72, 144, 216, 288].map(turn =>
    `<path transform="rotate(${turn} 50 50)" d="M50 47C36 40 29 22 39 5L50 14L61 5C71 22 64 40 50 47Z" fill="${petal}" stroke="${line}" stroke-width="4" stroke-linejoin="round"/>`).join("")
    + `<circle cx="50" cy="50" r="8" fill="${core}"/>`);
  // An open C: dark rim, crimson band, thin highlight, with shards breaking off its upper end.
  const letterC = (x, y, r, width) => [["#ff4f9e", width + 4, 0], ["#a00551", width, 0], ["#e0157f", width * .4, width * .15], ["#ffb3d9", 1.5, width * .3]].map(([color, w, inset]) => {
    const R = r - inset, dx = R * .77, dy = R * .64;
    return `<path d="M${x + dx} ${y - dy}A${R} ${R} 0 1 0 ${x + dx} ${y + dy}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
  }).join("");
  const shards = [[262, 62, 20], [280, 78, 65], [272, 98, 110], [292, 104, 15], [288, 128, 80]].map(([x, y, turn]) => `<path transform="translate(${x} ${y}) rotate(${turn})" d="M-8-3L7-5L4 5L-6 4Z" fill="#6d0a3e" stroke="#e0157f" stroke-width="1.5"/>`).join("");
  const LOGO = svg("320 300", `<g opacity=".3">${letterC(96, 170, 48, 13) + letterC(140, 176, 48, 13) + letterC(200, 130, 80, 20) + shards}</g>`);
  const PETAL = svg("20 20", `<path transform="translate(10 11)" d="M0 8C-7 2-6-7-2-9L0-6L2-9C6-7 7 2 0 8Z" fill="#f6bdf7"/>`);
  const line = body => svg("24 24", `<g fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</g>`);
  const ICONS = {
    resume: line(`<path d="M8 5.5v13l10-6.5Z"/>`),
    states: line(`<path d="M12 3v11M8 10l4 4 4-4M4 15v3a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3"/>`),
    image: line(`<path d="M3 7h9M18 7h3M3 17h3M12 17h9"/><circle cx="15" cy="7" r="3"/><circle cx="9" cy="17" r="3"/>`),
    sound: line(`<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>`),
    keys: line(`<path d="M8 6h8c3 0 4.5 3 5 8 .3 3-2.5 4-4.5 2L15 14.500H9L7.5 16C5.5 18 2.7 17 3 14 3.5 9 5 6 8 6ZM8 9v3M6.5 10.500h3M15.5 9.500h.01M17 11.500h.01"/>`),
    more: line(`<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>`),
    developer: line(`<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14"/>`),
    title: line(`<path d="M4 11.500l8-7 8 7M6.500 10v9h11v-9"/>`), restart: line(`<path d="M20 12a8 8 0 1 1-2.500-5.800M20 4v4.500h-4.500"/>`), quit: line(`<path d="M12 4v8M7.500 7a7 7 0 1 0 9 0"/>`),
    next: line(`<path d="M9.5 6l6 6-6 6"/>`), back: line(`<path d="M14.5 5.500L8 12l6.5 6.5"/>`), close: line(`<path d="M7 7l10 10M17 7L7 17"/>`),
    up: line(`<path d="M6 14.500l6-6 6 6"/>`), down: line(`<path d="M6 9.500l6 6 6-6"/>`),
  };
  const PICK = svg("24 24", `<path d="M8 10l4-4 4 4M8 14l4 4 4-4" fill="none" stroke="#ff9fd2" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`);
  const CSS = `
#imagePanel, #imageSplit { --ip-tint: #ff9fd2; --ip-fill: #d61a80; --ip-text: #fff; --ip-dim: #ebe0ffb8; --ip-press: #ffffff1a; --ip-hair: #ffffff24; --ip-ease: cubic-bezier(.25, .8, .25, 1);
  font: 15px/1.4 -apple-system, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei UI", "Microsoft JhengHei", system-ui, sans-serif; color: var(--ip-text); }
#imagePanel { position: absolute; z-index: 60; top: 12px; right: 12px; bottom: 12px; width: min(372px, calc(100% - 24px)); display: flex; flex-direction: column; overflow: hidden;
  border-radius: 8px; box-shadow: 0 12px 36px #0008; animation: ip-in 280ms var(--ip-ease);
  background: linear-gradient(#0c013fa6, #0c013fa6), ${LOGO} right -30px bottom 0 / 240px no-repeat, linear-gradient(112deg, transparent 44%, #a057c455 46% 52%, transparent 56% 64%, #a057c433 66% 69%, transparent 73%), radial-gradient(120% 45% at 20% 0, #8a4bc0, transparent), linear-gradient(#3a1770, #1b0648 45%, #0c013f); }
@keyframes ip-in { from { transform: translateX(32px) scale(.98); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { #imagePanel { animation: none; } #imagePanel * { transition: none !important; } .ip-petals i, .ip-petals i::before { animation-play-state: paused; } }
#imagePanel button { min-height: 34px; padding: 5px 12px; font-size: 13px; font-weight: 400; border: 1px solid #ffffff40; border-radius: 4px; background: none; color: inherit; transition: background 120ms, border-color 120ms; }
#imagePanel button:hover:not(:disabled, [aria-pressed="true"]) { background: var(--ip-press); }
#imagePanel button:active:not(:disabled) { background: #ffffff2e; }
#imagePanel button[aria-pressed="true"] { background: var(--ip-fill); border-color: transparent; color: #fff; }
#imagePanel button:disabled { opacity: .35; }
#imagePanel :focus-visible, #imageSplit:focus-visible { outline: 2px solid #ffb8de; outline-offset: -2px; }
#imagePanel select, #imagePanel input:not([type]) { min-height: 34px; padding: 5px 10px; font-size: 14px; border: 0; border-radius: 4px; color: inherit; }
#imagePanel input:not([type]) { background: #0003; } #imagePanel input:not([type])::placeholder { color: var(--ip-dim); }
#imagePanel select { appearance: none; width: auto; max-width: 62%; margin-right: -8px; padding-right: 26px; text-align: right; text-align-last: right; text-overflow: ellipsis; color: var(--ip-tint); background: ${PICK} right 2px center / 22px no-repeat; cursor: pointer; }
#imagePanel select option { background: #26104f; color: #fff; }
#imagePanel input[type="checkbox"] { appearance: none; width: 30px; height: 30px; flex: none; border: 0; cursor: pointer; background: ${blossom("#1b0648", "#9a72cc", "#9a72cc")} center / 26px no-repeat; transition: filter 200ms; }
#imagePanel input[type="checkbox"]:hover:not(:disabled) { filter: drop-shadow(0 0 3px #c79aff); }
#imagePanel input[type="checkbox"]:checked { background-image: ${blossom("#ffc4ee", "#ff4fb0", "#c0086a")}; filter: drop-shadow(0 0 3px #ff4fb0) drop-shadow(0 0 8px #ff4fb0) !important; }
#imagePanel input[type="checkbox"]:disabled { opacity: .4; cursor: not-allowed; }
#imagePanel input[type="checkbox"]:focus-visible { outline-offset: 1px; border-radius: 4px; }
#imagePanel input[type="range"] { appearance: none; width: 100%; min-height: 28px; margin: 0; padding: 0; border: 0; border-radius: 0; background: linear-gradient(90deg, #c0086a, #ff7cc4) 0 50% / var(--fill, 50%) 2px no-repeat, linear-gradient(#ffffff30, #ffffff30) 0 50% / 100% 2px no-repeat; cursor: pointer; }
#imagePanel input[type="range"]::-webkit-slider-thumb { appearance: none; width: 10px; height: 10px; border-radius: 1px; background: #fff; box-shadow: 0 0 6px #ff4fb0; transform: rotate(45deg); transition: transform 140ms var(--ip-ease); }
#imagePanel input[type="range"]:is(:hover, :active)::-webkit-slider-thumb { transform: rotate(45deg) scale(1.3); }
#imagePanel input[type="range"]::-moz-range-thumb { width: 10px; height: 10px; border: 0; border-radius: 1px; background: #fff; box-shadow: 0 0 6px #ff4fb0; transform: rotate(45deg); }
#imagePanel p { margin: 0; color: var(--ip-dim); font-size: 13px; }
.ip-view { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
/* Only transforms move, so the browser's compositor does the work, not the game's thread. */
.ip-petals { position: absolute; inset: 0; container-type: size; overflow: hidden; pointer-events: none; }
.ip-petals i { position: absolute; top: -20px; left: var(--x); opacity: var(--o); animation: ip-fall var(--t) linear var(--d) infinite; }
.ip-petals i::before { content: ""; display: block; width: var(--s); height: var(--s); background: ${PETAL} center / contain no-repeat; animation: ip-sway calc(var(--t) / 3) ease-in-out var(--d) infinite alternate; }
@keyframes ip-fall { to { transform: translate(-70px, calc(100cqh + 40px)); } }
@keyframes ip-sway { from { transform: translateX(-14px) rotate(-50deg); } to { transform: translateX(14px) rotate(110deg) rotateY(50deg); } }
.ip-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px 10px 18px; }
.ip-head.ip-sub { padding-left: 10px; }
.ip-head div { flex: 1; min-width: 0; } .ip-head strong { display: block; font-size: 18px; font-weight: 500; line-height: 1.3; }
.ip-head p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#imagePanel .ip-round { flex: none; width: 34px; min-height: 34px; padding: 0; border-color: transparent; }
.ip-round::before, .ip-menu button[style*="--icon"]::before, .ip-menu button::after { content: ""; width: 22px; height: 22px; flex: none; background: currentColor; -webkit-mask: var(--icon) center / contain no-repeat; mask: var(--icon) center / contain no-repeat; }
.ip-body { flex: 1; min-height: 0; overflow-y: auto; padding: 0 0 24px; mask: linear-gradient(#000 calc(100% - 24px), transparent); scrollbar-width: thin; scrollbar-color: #ffffff40 transparent; }
.ip-block { border-bottom: 1px solid var(--ip-hair); padding-block: 4px; } .ip-block:last-child { border: 0; }
.ip-block > * { margin-inline: 18px !important; padding-block: 7px !important; }
.ip-title { padding: 14px 18px 0; font-size: 12px; color: var(--ip-dim); display: flex; justify-content: space-between; align-items: center; }
#imagePanel .ip-title button { min-height: 28px; margin: -6px -10px -6px 0; padding: 2px 10px; border: 0; background: none; color: var(--ip-tint); font-size: 13px; }
#imagePanel .ip-note { padding: 8px 18px 10px; font-size: 12px; }
.ip-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 44px; }
.ip-row > label, .ip-effect > label:not(.ip-slider) { flex: 1; min-height: 32px; display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 14px; cursor: pointer; }
.ip-pair > button, .ip-row > input:not([type]) { flex: 1; width: auto; }
#imagePanel .ip-act { justify-content: flex-start; min-height: 40px; margin: 0 !important; padding: 7px 18px !important; width: 100%; border: 0; border-radius: 0; background: none; color: var(--ip-tint); font-size: 14px; }
#imagePanel .ip-act:hover:not(:disabled) { background: #ffffff14; } #imagePanel .ip-act.ip-delete { color: #ff8f8f; }
#imagePanel .ip-warn { color: #ffd6a0; }
.ip-effect + .ip-effect { border-top: 1px solid #ffffff14; } .ip-effect > label > span { flex: 1; } .ip-effect { display: flex; flex-wrap: wrap; align-items: center; gap: 0 6px; } .ip-effect > .ip-slider, .ip-effect > p { flex: 0 0 100%; }
.ip-slider { display: grid; grid-template-columns: 60px 1fr 40px; align-items: center; gap: 12px; font-size: 13px; } .ip-slider output { text-align: right; font-variant-numeric: tabular-nums; color: var(--ip-dim); }
.ip-tabs { display: flex; padding: 0 12px; border-bottom: 1px solid var(--ip-hair); }
#imagePanel .ip-tabs button { flex: 1; min-width: 0; min-height: 36px; padding: 4px 0; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: none; color: var(--ip-dim); white-space: nowrap; }
#imagePanel .ip-tabs button:hover { color: #fff; } #imagePanel .ip-tabs button[aria-pressed="true"] { color: #fff; border-bottom-color: #ff7cc4; }
#imagePanel .ip-message { padding: 9px 18px; color: var(--ip-tint); border-bottom: 1px solid var(--ip-hair); }
.ip-slot { display: grid; grid-template-columns: 124px 1fr; align-items: center; gap: 14px; } .ip-slot img, .ip-noshot { display: block; width: 124px; aspect-ratio: 480 / 272; object-fit: cover; border-radius: 4px; }
.ip-noshot { display: grid; place-items: center; color: var(--ip-dim); font-size: 12px; border: 1px solid var(--ip-hair); } .ip-slot strong { font-size: 14px; font-weight: 500; }
.ip-slot > div:last-child > div { display: flex; gap: 8px; margin-top: 6px; } #imagePanel .ip-slot button { flex: 1; min-height: 30px; padding: 3px 0; } .ip-current img, .ip-current .ip-noshot { box-shadow: 0 0 0 1px var(--ip-tint), 0 0 8px #ff4fb080; }
.ip-keyhead, #imagePanel .ip-keys > button { display: grid; grid-template-columns: 92px 1fr 1fr; gap: 8px; text-align: left; align-items: center; } .ip-keyhead { color: var(--ip-dim); font-size: 13px; }
#imagePanel .ip-keys > button:not(.ip-act) { width: 100%; margin: 0 !important; padding-inline: 18px; min-height: 36px; border: 0; border-radius: 0; background: none; }
#imagePanel .ip-keys > button:hover { background: #ffffff14 !important; } .ip-keys b { font-weight: 500; } .ip-keys > button span { overflow-wrap: anywhere; color: var(--ip-dim); } .ip-keys > button .ip-clash { color: #ffc46b; }
.ip-bind { display: flex; align-items: center; gap: 8px; margin: 0 !important; padding-inline: 18px 10px; background: var(--ip-fill); font-size: 13px; } .ip-bind span { flex: 1; }
.ip-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; } .ip-stats span { display: block; color: var(--ip-dim); font-size: 12px; } .ip-stats b { font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
#imageSplit { position: absolute; z-index: 50; width: 36px; margin-left: -18px; cursor: ew-resize; touch-action: none; }
#imageSplit::before { content: ""; position: absolute; left: 17px; top: 0; bottom: 0; width: 2px; background: #ffffffd0; box-shadow: 0 0 6px #0008; }
#imageSplit::after { content: ""; position: absolute; left: 11px; top: calc(50% - 7px); width: 14px; height: 14px; border-radius: 1px; background: #fff; box-shadow: 0 0 8px #ff4fb0; transform: rotate(45deg); }
#imageSplit span { position: absolute; top: 12px; padding: 3px 10px; border-radius: 4px; background: #1b0648cc; font-size: 12px; white-space: nowrap; pointer-events: none; }
#imageSplit span:first-child { right: 28px; } #imageSplit span:last-child { left: 28px; }
header .ip-open { min-height: 36px; padding: 8px 12px; font-size: 12px; }
body.emulator-started header button:not(.badge) { border: 1px solid #ffffff33; border-radius: 4px; background: none; } body.emulator-started header button:not(.badge):hover { background: #ffffff1a; }
body:not(.emulator-started) .ip-open { display: none !important; }
#pauseShade { position: absolute; inset: 0; z-index: 55; }
#pauseShade.ip-dark { background: #0c013f99; }
.ip-menu { border-top: 1px solid var(--ip-hair); }
#imagePanel .ip-menu button { width: 100%; min-height: 46px; padding: 6px 14px 6px 18px; gap: 14px; justify-content: flex-start; font-size: 15px; background: none; border: 0; border-bottom: 1px solid var(--ip-hair); border-radius: 0; }
.ip-menu button[style*="--icon"]::before { color: var(--ip-tint); } .ip-menu button::after { --icon: ${ICONS.next}; width: 18px; height: 18px; margin-left: auto; opacity: .5; }
#imagePanel .ip-menu button:hover { background: var(--ip-press); } #imagePanel .ip-menu button:focus { background: linear-gradient(90deg, #d61a8088, #d61a8022); outline: 0; box-shadow: inset 2px 0 #ff9fd2; }
.ip-menu .ip-resume::after { display: none; }
.ip-hint { display: flex; justify-content: center; gap: 16px; padding: 9px 16px 11px; font-size: 12px; border-top: 1px solid var(--ip-hair); color: var(--ip-dim); }
.ip-hint kbd { color: #fff; font: inherit; font-weight: 600; }
body.console-controller .ip-hint .ip-key, body:not(.console-controller) .ip-hint .ip-pad { display: none; }`;

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key in node) node[key] = value; else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  };
  let panel = null, view = null, split = null, shade = null, open = false, pausing = false, binding = false, lastBind = 0, naming = false, ordering = false, comparing = false, splitAt = 0.5, message = "", statsTimer = 0, coreList = [];
  const canvas = () => document.getElementById("canvas");
  const say = text => { message = text; render(); };

  function change(mutate) {
    mutate(settings);
    message = "";
    pipeline?.configure(settings);
    save();
  }
  function apply(next) { // Replaces the look but keeps the object the pipeline holds.
    Object.assign(settings, normalize(next), { enabled: true });
    message = ""; naming = false;
    pipeline?.retry(); pipeline?.configure(settings);
    save(); render();
  }
  const currentPreset = () => Object.keys(PRESETS).find(id => sameLook(PRESETS[id].make(), settings))
    ?? Object.keys(store.presets).map(name => "user:" + name).find(id => sameLook(store.presets[id.slice(5)], settings)) ?? "";

  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ type: "ppsspp-image-preset", version: 1, settings }, null, 2)], { type: "application/json" }));
    el("a", { href: url, download: `畫質設定-${gameId.replace(/[^\w.-]+/g, "_")}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function upload(event) {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 65536) throw new Error();
      const data = JSON.parse(await file.text());
      if (data?.type !== "ppsspp-image-preset" || !data.settings?.fx) throw new Error();
      apply(data.settings);
      say("已匯入設定。");
    } catch (_) { say("這不是畫質設定檔。"); }
  }

  function effectBlock(id, index) {
    const effect = EFFECTS.find(e => e.id === id), values = settings.fx[id];
    const failed = pipeline?.effectState(id) === "failed";
    const move = by => { change(s => s.order.splice(index + by, 0, ...s.order.splice(index, 1))); render(); panel.querySelector(`[data-key="${id}${by}"]`)?.focus(); };
    const block = el("div", { className: "ip-effect" },
        el("label", { title: effect.note }, el("span", { textContent: effect.name }),
          ...(ordering ? [round("up", effect.name + "提早套用", id + "-1", () => move(-1), { disabled: index === 0 }), round("down", effect.name + "延後套用", id + "1", () => move(1), { disabled: index === EFFECTS.length - 1 })] : []),
          el("input", { type: "checkbox", checked: values.on && !failed, disabled: failed, "aria-label": effect.name, "data-key": id,
            onchange: e => { change(s => { s.fx[id].on = e.target.checked; if (e.target.checked) s.enabled = true; }); render(); } })),
      ...(failed ? [el("p", { className: "ip-warn", textContent: "這台電腦不支援，已停用。" })] : []));
    if (values.on && !failed) for (const p of effect.params) {
      const digits = (String(p.step).split(".")[1] || "").length, output = el("output", { textContent: values[p.key].toFixed(digits) });
      const range = el("input", { type: "range", min: p.min, max: p.max, step: p.step, "aria-label": effect.name + p.name, "data-key": id + "." + p.key, title: "按兩下還原預設值" });
      range.value = values[p.key];
      const fill = () => range.style.setProperty("--fill", (range.value - p.min) / (p.max - p.min) * 100 + "%");
      fill();
      const set = value => { fill(); change(s => { s.fx[id][p.key] = value; }); output.textContent = value.toFixed(digits); syncPreset(); };
      range.addEventListener("input", () => set(Number(range.value)));
      range.addEventListener("dblclick", () => { range.value = p.def; set(p.def); });
      block.append(el("label", { className: "ip-slider" }, p.name, range, output));
    }
    return block;
  }

  function presetSelect() {
    const select = el("select", { "aria-label": "預設組合", "data-key": "preset", onchange: e => {
      const id = e.target.value;
      if (id) apply(id.startsWith("user:") ? store.presets[id.slice(5)] : PRESETS[id].make());
    } }, el("option", { value: "", textContent: "自訂（未儲存）", disabled: true, hidden: true }),
    ...Object.entries(PRESETS).map(([id, p]) => el("option", { value: id, textContent: p.name })),
    ...Object.keys(store.presets).map(name => el("option", { value: "user:" + name, textContent: name })));
    select.value = currentPreset();
    return select;
  }
  function syncPreset() {
    const select = panel?.querySelector('[data-key="preset"]'), remove = panel?.querySelector('[data-key="remove"]');
    if (select) select.value = currentPreset();
    if (remove) remove.disabled = !currentPreset().startsWith("user:");
  }

  // Each page returns the sections of its body. Tabs appear once there is more than one.
  const ROOT = { id: "pause", name: "暫停", build: pausePage };
  // As one game's own window the panel is the only menu, without the emulator's pages.
  const single = !!window.CCC_APP?.immersive;
  const LONG_NAMES = { states: "即時存讀檔", image: "畫質設定", sound: "聲音設定", keys: "控制設定" };
  const PAGES = [
    { id: "states", name: "存讀", title: "即時存讀", build: statesPage }, { id: "image", name: "畫質", build: imagePage },
    { id: "sound", name: "聲音", build: soundPage }, { id: "keys", name: "控制", build: keysPage }, ...(single ? [] : [{ id: "more", name: "更多", build: morePage }]),
    ...(!single && developer() ? [{ id: "developer", name: "開發者", build: developerPage }] : []),
  ];
  let page = PAGES[1], settingsPage = page;
  function show(next) {
    page = next; message = ""; stopBinding();
    if (page !== ROOT) settingsPage = page;
    render();
    if (pausing) focusPage();
  }
  // Keyboard and controller start on the page's first control, or on the entry just left.
  function focusPage(key) {
    const target = key && panel.querySelector(`[data-key="${key}"]`)
      || panel.querySelector(".ip-body :is(button, input, select):not(:disabled)") || panel.querySelector('[data-key="close"]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  // One step up: page, pause page, game.
  function back() {
    if (pausing && page !== ROOT) { const from = page; show(ROOT); focusPage("go-" + from.id); }
    else toggle(false);
  }
  function section(step) {
    if (!open || page === ROOT) return;
    show(PAGES[(PAGES.indexOf(page) + step + PAGES.length) % PAGES.length]);
  }
  const button = (textContent, key, onclick, extra = {}) => el("button", { type: "button", textContent, "data-key": key, onclick, ...extra });
  const round = (icon, name, key, onclick, extra) => button("", key, onclick, { className: "ip-round", style: "--icon:" + ICONS[icon], title: name, "aria-label": name, ...extra });
  const action = (text, key, onclick, extra) => button(text, key, onclick, { className: "ip-act", ...extra });
  const icon = id => ICONS[id] ? { style: "--icon:" + ICONS[id] } : {};

  function render() {
    if (!panel || !open) return;
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const scroll = panel.querySelector(".ip-body")?.scrollTop || 0;
    view.replaceChildren(
      el("div", { className: "ip-head" + (page !== ROOT && pausing ? " ip-sub" : "") }, ...(page !== ROOT && pausing ? [round("back", "返回", "close", back)] : []), el("div", {}, el("strong", { textContent: page === ROOT && !held() ? "選單" : page.title || page.name }), el("p", { textContent: gameTitle || "尚未載入遊戲", title: gameTitle })),
        ...(page !== ROOT && !pausing ? [round("close", "關閉", "close", back)] : [])),
      ...(page === ROOT ? [] : [el("nav", { className: "ip-tabs" }, ...PAGES.map(p => button(p.name, "page-" + p.id, () => show(p), { "aria-pressed": String(p === page) })))]),
      ...(pausing && !held() ? [el("p", { className: "ip-message", "data-running": "", textContent: "遊戲沒有暫停，連線會保持。", role: "status" })] : []),
      ...(message || leavingText ? [el("p", { className: "ip-message", textContent: leavingText || message, role: "status" })] : []),
      el("div", { className: "ip-body", inert: !!leavingText }, ...page.build()),
      ...(pausing ? [hints()] : []));
    shade.classList.toggle("ip-dark", page !== PAGES[1]); // Picture settings need a clear view.
    panel.querySelector(".ip-body").scrollTop = scroll;
    if (focus) panel.querySelector(`[data-key="${focus}"]`)?.focus({ preventScroll: true });
    if (modal() && !panel.contains(document.activeElement) && !document.querySelector(".console-dialog")) focusPage("bind." + lastBind);
    updateStats();
  }

  /* ── Pause menu ───────────────────────────────────────────────── */
  // False as soon as the core reports that it did not stop.
  const held = () => !!window.gameIsHeld?.();
  function hints() {
    const hint = (key, pad, text) => el("span", {}, el("kbd", { className: "ip-key", textContent: key }), el("kbd", { className: "ip-pad", textContent: pad }), " " + text);
    return el("footer", { className: "ip-hint" }, hint("↑ ↓", "十字鍵", "移動"), hint("Enter", "A / ×", "選擇"), hint("Esc", "B / ○", page === ROOT ? "回遊戲" : "返回"),
      ...(page === ROOT ? [] : [el("span", { className: "ip-pad" }, el("kbd", { textContent: "LB / RB" }), " 分頁")]));
  }
  function pausePage() {
    return [el("div", { className: "ip-menu" }, button("繼續遊戲", "resume", () => toggle(false), { className: "ip-resume", ...icon("resume") }),
      ...PAGES.map(p => button(single && LONG_NAMES[p.id] || p.title || p.name, "go-" + p.id, () => show(p), icon(p.id))),
      ...(single ? [button("返回遊戲標題", "toTitle", () => window.CCC_APP.toTitle(), icon("title")), button("重新啟動遊戲", "restart", () => window.leaveGame(true), icon("restart")), button("結束遊戲", "quit", () => window.CCC_APP.quit(), icon("quit"))] : []))];
  }
  // Progress of leaving the game, which locks the page, or the reason why it stayed.
  let leavingText = "";
  function leaving(text, failure = "") { leavingText = text; message = failure; render(); }
  function gameConfigSwitch() {
    const own = !!core?.perGame;
    return el("section", { className: "ip-block" }, el("div", { className: "ip-row" }, el("label", {}, "這個遊戲用專用設定", el("input", { type: "checkbox", checked: own, disabled: !core?.running, "data-key": "gameConfig",
      onchange: async () => {
        if (own && !await window.confirmUI("刪除這個遊戲的專用設定？\n會改回共用設定。")) { render(); return; }
        send("gameConfig", Number(!own));
        render();
      } }))), el("p", { className: "ip-note", textContent: "解析度、聲音和按鍵只套用在這個遊戲。" }));
  }
  function morePage() {
    const canLeave = window.canLeaveGame?.();
    return [el("div", { className: "ip-menu" },
      button("主選單", "dashboard", () => window.setPanelOpen(true), { title: "遊戲庫、遊戲存檔和較早的備份" }),
      button(document.fullscreenElement || document.body.classList.contains("immersive-fullscreen") ? "離開全螢幕" : "全螢幕", "fullscreen", async () => { await window.togglePPSSPPFullscreen(); render(); }),
      ...(canLeave ? [button("重新開始", "restart", () => window.leaveGame(true)), button("回到標題", "leave", () => window.leaveGame())] : []),
      button("PPSSPP 原生選單", "nativeMenu", () => { toggle(false); window.openNativeMenu(); }, { title: "其他進階設定" })),
    ...(canLeave ? [gameConfigSwitch()] : [el("p", { className: "ip-note", textContent: "重新開始和結束遊戲在原生選單。" })])];
  }

  function imagePage() {
    const ready = !!pipeline;
    const warning = pipeline?.failed ? "效果出錯，已退回原始畫面。"
      : !ready ? "遊戲開始繪圖後才能調整。" : "";
    const file = el("input", { type: "file", accept: ".json,application/json", onchange: upload });
    const nameInput = el("input", { placeholder: "組合名稱", maxLength: 40, "aria-label": "組合名稱", "data-key": "name" });
    const saveNamed = () => {
      const name = nameInput.value.trim();
      if (!name) return;
      store.presets[name] = normalize(settings); naming = false; save(true); say(`已儲存「${name}」。`);
    };
    nameInput.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) saveNamed(); });
    const sections = [
      el("section", { className: "ip-block" },
        ...(warning ? [el("p", { className: "ip-warn", textContent: warning, role: "alert" })] : []),
        el("div", { className: "ip-row" }, el("label", {}, "套用效果", el("input", { type: "checkbox", checked: settings.enabled, disabled: !ready, "data-key": "enabled", onchange: e => { change(s => { s.enabled = e.target.checked; }); render(); } }))),
        el("div", { className: "ip-row" }, "預設組合", presetSelect()),
        el("div", { className: "ip-row ip-pair" },
          button("左右比較", "compare", () => { comparing ? stopCompare() : startCompare(); render(); }, { "aria-pressed": String(comparing), disabled: !ready }), holdButton(ready)),
        action("還原原始畫面", "restore", () => { stopCompare(); apply(PRESETS.original.make()); })),
      ...(coreList.length ? [el("p", { className: "ip-note", textContent: `模擬器選單也開了 ${coreList.join("、")}` })] : []),
      el("section", { className: "ip-block" }, ...coreWarning(),
        el("div", { className: "ip-row" }, "解析度", resolutionSelect()),
        coreSwitch("skinning", "軟體除皮", "由 CPU 合併骨架模型。人多的場景掉格時可以關掉試試。")),
      ...(held() ? [el("p", { className: "ip-note", textContent: "這兩項在回到遊戲後生效。" })] : []),
      el("div", { className: "ip-title" }, "效果", button(ordering ? "完成" : "調整順序", "order", () => { ordering = !ordering; render(); })),
      el("section", { className: "ip-block" }, ...settings.order.map(effectBlock)),
      el("section", { className: "ip-block" },
        naming ? el("div", { className: "ip-row" }, nameInput, button("儲存", "saveNow", saveNamed))
          : action("另存為組合", "saveAs", () => { naming = true; render(); panel.querySelector('[data-key="name"]')?.focus(); }),
        action("匯出設定", "export", download), action("匯入設定", "import", () => file.click()),
        action("刪除這個組合", "remove", () => { delete store.presets[currentPreset().slice(5)]; save(true); say("已刪除。"); }, { className: "ip-act ip-delete", disabled: !currentPreset().startsWith("user:") })),
      el("section", { className: "ip-block" },
        el("div", { className: "ip-stats" }, ...["每秒畫面", "GPU 耗時", "CPU 耗時"].map((name, i) => el("div", {}, el("span", { textContent: name }), el("b", { "data-stat": i, textContent: "N/A" }))))),
    ];
    if (!ready) for (const section of sections) for (const input of section.querySelectorAll(".ip-effect :is(input, button)")) input.disabled = true;
    return sections;
  }

  /* ── Emulator settings, through the core's WasmPanel.cpp ──────── */
  let core = null, coreText = "", dragging = false, stateCount = null;
  const coreReady = () => typeof window.Module?._PPSSPP_PanelCommand === "function";
  function send(name, value = 0) {
    if (!coreReady()) return;
    const before = core?.serial;
    window.Module.ccall("PPSSPP_PanelCommand", null, ["string", "number"], [name, value]);
    let tries = 0;
    const wait = setInterval(() => { readCore(); if (core?.serial !== before || ++tries > 60) clearInterval(wait); }, 50);
  }
  function readCore() {
    if (!coreReady() || dragging) return;
    const text = window.Module.ccall("PPSSPP_PanelState", "string");
    if (!text || text === coreText) return;
    const look = state => JSON.stringify({ ...state, serial: 0, gameMs: 0 }), old = look(core);
    coreText = text; core = JSON.parse(text);
    if (core.stateCount !== stateCount) {
      // The core's own words, so a failed save never looks like a finished one.
      if (stateCount !== null && core.stateText) message = core.stateText;
      stateCount = core.stateCount;
    }
    window.gameHoldChanged?.(core);
    if (look(core) !== old) render();
  }
  const coreWarning = () => coreReady() ? [] : [el("p", { className: "ip-warn", textContent: "這些設定需要新版模擬器核心。" })];
  function coreSwitch(name, label, title = "") {
    return el("div", { className: "ip-row" }, el("label", { title }, label, el("input", { type: "checkbox", checked: !!core?.[name], disabled: !core, "data-key": "core." + name,
      onchange: e => { core[name] = e.target.checked; send(name, Number(e.target.checked)); render(); } })));
  }
  function resolutionSelect() {
    const select = el("select", { "aria-label": "解析度", "data-key": "core.resolution", disabled: !core, onchange: e => { core.resolution = Number(e.target.value); send("resolution", core.resolution); } },
      el("option", { value: 0, textContent: "自動" }), ...Array.from({ length: 16 }, (_, i) => el("option", { value: i + 1, textContent: `${i + 1}x（${480 * (i + 1)}×${272 * (i + 1)}）` })));
    select.value = core?.resolution ?? "";
    return select;
  }

  const shots = new Map(); // Slot number to { date, url } of its thumbnail.
  function shotUrl(slot, index) {
    if (!slot.shot) return "";
    const known = shots.get(index);
    if (known?.date === slot.date) return known.url;
    if (known) URL.revokeObjectURL(known.url);
    try {
      const url = URL.createObjectURL(new Blob([window.FS.readFile(slot.shot)], { type: "image/jpeg" }));
      shots.set(index, { date: slot.date, url });
      return url;
    } catch (_) { return ""; }
  }
  function statesPage() {
    if (!core) return [el("section", { className: "ip-block" }, ...coreWarning())];
    const slots = core.slots || [], locked = !core.statesAllowed;
    const saveTo = index => {
      send("save", index);
      say("儲存中…");
      setTimeout(() => { shots.delete(index); coreText = ""; core = { ...core, slots: [] }; send("refresh"); }, 1500); // The thumbnail arrives after the state.
    };
    return [
      ...(locked || !slots.length ? [el("section", { className: "ip-block" }, el("p", { className: "ip-warn", textContent: locked ? "連線或成就硬核模式中不能即時存讀。" : "遊戲開始後才能存讀。" }))] : []),
      ...(slots.length ? [el("section", { className: "ip-block" }, ...slots.map((slot, index) => {
        const url = slot.exists ? shotUrl(slot, index) : "";
        return el("div", { className: "ip-slot" + (index === core.slot ? " ip-current" : "") },
          url ? el("img", { src: url, alt: "" }) : el("div", { className: "ip-noshot", textContent: slot.exists ? "無縮圖" : "空" }),
          el("div", {}, el("strong", { textContent: `存檔 ${index + 1}` }), el("p", { textContent: slot.date || "尚未使用" }),
            el("div", {}, button("存檔", "save." + index, () => saveTo(index), { disabled: locked, "aria-label": `存到存檔 ${index + 1}` }),
              button("讀取", "load." + index, () => loadState("load", index), { disabled: locked || !slot.exists, "aria-label": `讀取存檔 ${index + 1}` }))));
      })), el("p", { className: "ip-note", textContent: `和遊戲裡的存檔分開保存。較早的版本在${single ? "遊戲庫的「存檔」，按住 Shift 再開遊戲就能進去" : "主選單的「存檔」"}。` })] : []),
      el("section", { className: "ip-block" },
        action("復原上次讀取", "undoLoad", () => loadState("undoLoad"), { disabled: locked || !core.undoLoad }),
        action("復原上次存檔", "undoSave", () => { shots.clear(); send("undoSave"); }, { disabled: locked || !core.undoSave })),
    ];
  }

  // A loaded state has no picture until the game runs again, so go straight back to it.
  function loadState(name, index = 0) { send(name, index); if (pausing) toggle(false); }

  let volumeTimer = 0;
  function soundPage() {
    const output = el("output", { textContent: core ? core.volume : "" });
    const range = el("input", { type: "range", min: 0, max: 100, step: 1, disabled: !core, "aria-label": "遊戲音量", "data-key": "core.volume" });
    range.value = core?.volume ?? 100;
    range.style.setProperty("--fill", range.value + "%");
    range.addEventListener("input", () => {
      core.volume = Number(range.value); output.textContent = range.value; range.style.setProperty("--fill", range.value + "%");
      const volume = core.volume;  // readCore may replace the snapshot before the debounce fires.
      clearTimeout(volumeTimer); volumeTimer = setTimeout(() => send("volume", volume), 80);
    });
    return [el("section", { className: "ip-block" }, ...coreWarning(), coreSwitch("sound", "開啟聲音"), el("label", { className: "ip-slider" }, "遊戲音量", range, output))];
  }

  // PSP button codes from the core's sceCtrl.h and KeyMap.h.
  const BUTTONS = [[0x4000, "✕"], [0x2000, "○"], [0x8000, "□"], [0x1000, "△"], [0x10, "十字鍵 上"], [0x40, "十字鍵 下"], [0x80, "十字鍵 左"], [0x20, "十字鍵 右"],
    [0x40000004, "類比 上"], [0x40000002, "類比 下"], [0x40000001, "類比 左"], [0x40000003, "類比 右"], [0x100, "L"], [0x200, "R"], [0x8, "START"], [0x1, "SELECT"],
    [0x4000000e, "即時存檔"], [0x4000000f, "即時讀取"], [0x40000006, "快轉（按住）"]];
  // The core names controller buttons by number; show what is printed on a standard one.
  const PAD_NAMES = { b1: "Y", b2: "A", b3: "B", b4: "X", b7: "LB", b8: "RB", b9: "View", b10: "Menu", TriggerL: "LT", "TriggerL+": "LT", TriggerR: "RT", "TriggerR+": "RT", ThumbL: "左搖桿按下", ThumbR: "右搖桿按下",
    "X Axis-": "左搖桿 ←", "X Axis+": "左搖桿 →", "Y Axis-": "左搖桿 ↑", "Y Axis+": "左搖桿 ↓", "Z Axis-": "右搖桿 ←", "Z Axis+": "右搖桿 →", "RZ Axis-": "右搖桿 ↑", "RZ Axis+": "右搖桿 ↓" };
  const ARROWS = { Up: "↑", Down: "↓", Left: "←", Right: "→" };
  // Buttons held now must not act on what comes next, be it the page, the game or a key recording.
  const releaseButtons = () => document.dispatchEvent(new CustomEvent("consolevisibilitychange", { detail: { open } }));
  // The page takes the keys back the moment the core has recorded one.
  // The core starts recording a moment after it is asked, so wait to see that first.
  function watchBinding(seen = false, tries = 0) {
    readCore(); seen ||= !!core?.binding && tries > 0;
    if (open && (core?.binding || !seen && tries < 50)) setTimeout(watchBinding, 40, seen, tries + 1);
  }
  function stopBinding() { binding = false; if (core?.binding) { core.binding = 0; send("bind", 0); } }
  function keysPage() {
    const names = (code, kind) => (core?.keys[code] || []).filter(([k]) => k === kind).map(([, name]) => name);
    const plain = name => { const short = name.replace(/^(kbd|pad\d+)\./, ""); return ARROWS[short] || name.startsWith("pad") && PAD_NAMES[short] || short; };
    const used = new Map();
    for (const [code, label] of BUTTONS) for (const [kind, name] of core?.keys[code] || []) used.set(kind + name, [...used.get(kind + name) || [], label]);
    const cell = (code, kind) => {
      const list = names(code, kind), clash = list.flatMap(name => used.get(kind + name)).length > list.length;
      return el("span", { className: clash ? "ip-clash" : "", title: clash ? "和其他按鍵重複" : "", textContent: list.map(plain).join("、") || "－" });
    };
    return [
      el("section", { className: "ip-block" }, ...coreWarning(),
        ...[["menuKey", "開啟選單"], ["hotkey", "直接開啟設定"]].map(([name, label]) => el("div", { className: "ip-row" }, label,
          button(binding === name ? "請按一個鍵…" : keyName(store[name]), name, () => { const next = binding !== name && name; stopBinding(); binding = next; render(); }, { "aria-label": label, "aria-pressed": String(binding === name) })))),
      ...(core ? [el("section", { className: "ip-block ip-keys" },
        el("div", { className: "ip-keyhead" }, el("span", { textContent: "PSP" }), el("span", { textContent: "鍵盤" }), el("span", { textContent: "手把" })),
        ...BUTTONS.flatMap(([code, label]) => core.binding === code
          ? [el("div", { className: "ip-bind" }, el("b", { textContent: label }), el("span", { textContent: "請按鍵盤或手把" }),
              button("清除", "clear", () => { core.binding = 0; send("bind", 0); send("clearKey", code); send("clearPad", code); }), button("取消", "cancel", () => { stopBinding(); render(); }))]
          : [button("", "bind." + code, () => { stopBinding(); core.binding = lastBind = code; send("bind", code); watchBinding(); releaseButtons(); render(); canvas().focus({ preventScroll: true }); }, { "aria-label": "更改" + label })]
              .map(row => { row.append(el("b", { textContent: label }), cell(code, "key"), cell(code, "pad")); return row; })),
        action("還原預設按鍵", "defaultKeys", () => send("defaultKeys")))] : []),
    ];
  }

  // Players of a published page do not see this tab. ?dev=1 turns it on for good, ?dev=0 off.
  function developer() {
    const asked = new URLSearchParams(location.search).get("dev");
    try {
      if (asked !== null) localStorage.setItem("ppsspp_developer", asked === "1" ? "1" : "0");
      const saved = localStorage.getItem("ppsspp_developer");
      if (saved !== null) return saved === "1";
    } catch (_) {}
    return ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  }
  function developerPage() {
    const FPS = 1 << 1, SPEED = 1 << 2;
    return [el("section", { className: "ip-block" }, ...coreWarning(),
      el("div", { className: "ip-row" }, el("label", {}, "畫面顯示影格率", el("input", { type: "checkbox", checked: !!(core?.status & FPS), disabled: !core, "data-key": "core.status",
        onchange: e => { core.status = e.target.checked ? core.status | FPS | SPEED : core.status & ~(FPS | SPEED); send("status", core.status); render(); } }))),
      action("PPSSPP 原生選單", "native", () => { toggle(false); window.openNativeMenu(); }),
      action("匯出診斷報告", "report", () => window.exportDiagnosticReport())),
      el("p", { className: "ip-note", textContent: `${gameId}${core ? core.perGame ? "・使用這個遊戲的專用設定" : "・使用共用設定" : ""}` })];
  }

  function holdButton(ready) {
    const show = on => { pipeline?.setShowOriginal(on); redraw(); };
    const node = el("button", { type: "button", textContent: "按住看原圖", "data-key": "hold", disabled: !ready });
    node.addEventListener("pointerdown", e => { node.setPointerCapture(e.pointerId); show(true); });
    for (const type of ["pointerup", "pointercancel", "blur"]) node.addEventListener(type, () => show(false));
    node.addEventListener("keydown", e => { if (e.key === " " && !e.repeat) show(true); });
    node.addEventListener("keyup", e => { if (e.key === " ") show(false); });
    return node;
  }

  let lastFrames = null;
  function updateStats() {
    if (!open || !pipeline) return;
    const { frames, gpuMs, cpuMs } = pipeline.stats, now = performance.now(), active = pipeline.redirect;
    const rate = active && lastFrames && frames >= lastFrames[0] && now - lastFrames[1] > 500 ? (frames - lastFrames[0]) * 1000 / (now - lastFrames[1]) : null;
    if (!lastFrames || now - lastFrames[1] > 500) lastFrames = [frames, now];
    const show = (i, value, digits, unit) => { const node = panel.querySelector(`[data-stat="${i}"]`); if (node) node.textContent = value === null ? "N/A" : value.toFixed(digits) + unit; };
    show(0, rate, 0, ""); show(1, active ? gpuMs : null, 2, " ms"); show(2, active ? cpuMs : null, 2, " ms");
  }

  /* ── Compare ──────────────────────────────────────────────────── */
  function placeSplit() {
    if (!comparing || !split) return;
    const box = canvas().getBoundingClientRect(), parent = split.offsetParent;
    if (!parent) return;
    const outer = parent.getBoundingClientRect(), scale = outer.width / parent.offsetWidth || 1;
    split.style.left = (box.left - outer.left + box.width * splitAt) / scale + "px";
    split.style.top = (box.top - outer.top) / scale + "px"; split.style.height = box.height / scale + "px";
    split.setAttribute("aria-valuenow", Math.round(splitAt * 100));
  }
  function setSplit(value) { splitAt = Math.min(1, Math.max(0, value)); pipeline?.setCompare(splitAt); placeSplit(); redraw(); }
  function startCompare() { comparing = true; split.hidden = false; setSplit(splitAt); }
  function stopCompare() { comparing = false; if (split) split.hidden = true; pipeline?.setCompare(null); redraw(); }

  // A paused emulator loop never ticks, so draw the kept frame again.
  let redrawQueued = false;
  function redraw() {
    if (redrawQueued || !pipeline) return;
    redrawQueued = true;
    requestAnimationFrame(() => { redrawQueued = false; if (pipeline.dirty) pipeline.afterTick(); });
  }

  // The runtime holds the game; a multiplayer game goes on behind the page.
  function pause() { if (open) toggle(false); else toggle(true, true); }
  function toggle(next = !open, asPause = false) {
    if (window.sessionIsLeaving?.()) return;
    if (next && (!document.body.classList.contains("emulator-started") || document.body.classList.contains("panel-open"))) return;
    if (next === open) return;
    build();
    if (next) { binding = false; pausing = asPause; page = pausing ? ROOT : settingsPage; }
    open = next; naming = false; message = leavingText = "";
    panel.hidden = !open;
    shade.hidden = !open || !pausing;
    if (pausing) {
      if (open) window.holdGame(true);
      else if (!document.body.classList.contains("panel-open")) window.holdGame(false); // The main menu keeps the hold.
      if (!open) pausing = false;
      releaseButtons();
    }
    if (pipeline) pipeline.measuring = open;
    clearInterval(statsTimer);
    if (open) { coreList = readCoreEffects(); lastFrames = null; statsTimer = setInterval(() => { updateStats(); readCore(); }, 1000); render(); send("refresh"); if (pausing) focusPage(); }
    else { stopBinding(); pipeline?.setShowOriginal(false); stopCompare(); canvas()?.focus({ preventScroll: true }); }
  }

  function build() {
    if (panel) return;
    document.head.append(el("style", { textContent: CSS }));
    panel = el("aside", { id: "imagePanel", hidden: true, "aria-label": "遊戲設定面板" });
    const petals = el("div", { className: "ip-petals", "aria-hidden": "true" }, ...Array.from({ length: 12 }, (_, i) => {
      const petal = el("i"), time = 9 + i * 5 % 8; // Negative delays start the petals spread over the whole height.
      for (const [key, value] of Object.entries({ x: i * 37 % 100 + 6 + "%", s: 9 + i % 3 * 3 + "px", o: 0.45 + i % 3 * 0.15, t: time + "s", d: -time * (i * 7 % 12) / 12 + "s" })) petal.style.setProperty("--" + key, value);
      return petal;
    }));
    view = el("div", { className: "ip-view" }); // Rebuilt by render(); the petals beside it keep falling.
    panel.append(petals, view);
    split = el("div", { id: "imageSplit", hidden: true, tabIndex: 0, role: "slider", "aria-label": "比較位置", "aria-valuemin": "0", "aria-valuemax": "100" },
      el("span", { textContent: "原始" }), el("span", { textContent: "調整後" }));
    split.addEventListener("pointerdown", e => { split.setPointerCapture(e.pointerId); e.preventDefault(); });
    split.addEventListener("pointermove", e => { if (split.hasPointerCapture(e.pointerId)) { const box = canvas().getBoundingClientRect(); setSplit((e.clientX - box.left) / box.width); } });
    split.addEventListener("keydown", e => { const by = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]; if (by) { e.preventDefault(); setSplit(splitAt + by); } });
    panel.addEventListener("pointerdown", e => { dragging = e.target.matches('input[type="range"]'); });
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, () => { dragging = false; }, true);
    // Mouse adjustments hand the keyboard straight back to the game.
    panel.addEventListener("pointerup", e => { if (!pausing && e.target.matches('input[type="range"], input[type="checkbox"]')) setTimeout(() => canvas()?.focus({ preventScroll: true }), 0); });
    shade = el("div", { id: "pauseShade", hidden: true });
    canvas().closest(".stage").append(shade, split, panel);
    new ResizeObserver(placeSplit).observe(canvas());
  }

  // Registered before the runtime's own listeners, so the hotkey never reaches the game.
  let swallowed = "", menuKey = "", leftFullscreen = -Infinity;
  window.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) leftFullscreen = performance.now(); });
  const typing = event => event.target.closest?.("input:not([type=range]):not([type=checkbox]), textarea");
  // The game has the keyboard: no menu, dialog, text field or remote player wants the key.
  const gameHasKeys = event => !window.__ppssppNativeMenuKey && !window.__ppssppRemoteKey && !typing(event)
    && !["panel-open", "shared-playing"].some(name => document.body.classList.contains(name))
    && document.body.classList.contains("emulator-started") && !document.querySelector(".console-dialog, #gameInfoModal.visible, #saveInfoModal.visible")
    && document.getElementById("fsMenuToggle")?.getAttribute("aria-expanded") !== "true";
  window.addEventListener("keydown", event => {
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
    // A key still held from the pause page must not start acting on the game, or the other way round.
    if (event.repeat && (event.code === swallowed || event.code === menuKey && !modal())) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    menuKey = modal() ? event.code : "";
    if (open && core?.binding) readCore(); // The previous key may just have been recorded.
    const take = () => { event.preventDefault(); event.stopImmediatePropagation(); swallowed = event.code; };
    if (binding && open) {
      take();
      if (event.code === "Escape") binding = false;
      else if (event.code === store[binding === "hotkey" ? "menuKey" : "hotkey"]) message = "這個鍵已經用在另一項。";
      else if (HOTKEYS.test(event.code)) { store[binding] = event.code; binding = false; save(true); message = ""; }
      else message = "這個鍵不能用，請換一個。";
      render();
    } else if (open && core?.binding) {
      // Everything else goes on to the emulator, which records it.
      if (event.code === "Escape") { take(); stopBinding(); render(); }
      else if (event.code === store.hotkey || event.code === store.menuKey) { take(); message = "這個鍵用來開關面板。"; render(); canvas().focus({ preventScroll: true }); }
    } else if (event.code === "Escape" && document.querySelector(".console-dialog")) {
      return; // The dialog closes first.
    } else if (event.code === "Escape" && open && !document.body.classList.contains("panel-open") && !window.__ppssppNativeMenuKey && !window.__ppssppRemoteKey) {
      take();
      if (document.fullscreenElement) void document.exitFullscreen(); else back();
    } else if (event.code === "Escape" && window.CCC_APP?.immersive && gameHasKeys(event)) {
      take();
      if (!event.repeat && window.canPauseGame?.()) window.openPauseMenu();
    } else if (event.code === "Escape" && !document.body.classList.contains("immersive-fullscreen") && gameHasKeys(event) && window.canPauseGame?.()) {
      take(); // Only leaves fullscreen. In a window it names the menu key, which used to be this one.
      if (document.fullscreenElement) void document.exitFullscreen();
      else if (!event.repeat && performance.now() - leftFullscreen > 400) window.showToast(`按 ${keyName(store.menuKey)} 開選單`);
    } else if (event.code === store.menuKey && gameHasKeys(event)) {
      take();
      if (event.repeat || window.sessionIsLeaving?.()) return;
      if (open && !pausing) toggle(false);
      window.openPauseMenu();
    } else if (event.code === store.hotkey && document.body.classList.contains("emulator-started") && !document.body.classList.contains("panel-open")
      && !typing(event) && !document.querySelector(".console-dialog")) {
      take();
      if (!event.repeat) toggle();
    }
  }, true);
  window.addEventListener("keyup", event => { if (event.code === swallowed) { event.preventDefault(); event.stopImmediatePropagation(); swallowed = ""; } if (event.code === menuKey) menuKey = ""; }, true);

  /* ── Runtime hooks ────────────────────────────────────────────── */
  function attach(loop) {
    if (!Array.isArray(loop?.preMainLoop) || !Array.isArray(loop?.postMainLoop)) { console.warn("Picture panel: emulator loop hooks are missing"); return; }
    loop.preMainLoop.push(() => { pipeline?.beforeTick(); });
    loop.postMainLoop.unshift(() => {
      if (!pipeline) {
        const gl = canvas()?.__ppssppStreamContext;
        if (!(gl instanceof WebGL2RenderingContext)) return;
        pipeline = new Pipeline(gl, () => setTimeout(render, 0));
        pipeline.measuring = open;
        pipeline.configure(settings);
        render();
      }
      pipeline.afterTick();
    });
    const button = (before, className) => before?.before(el("button", { type: "button", className: className + " ip-open", textContent: "設定", title: "遊戲設定面板", onclick: () => { window.setFullscreenMenuOpen?.(false, false); window.setPanelOpen?.(false); toggle(); } }));
    button(document.getElementById("panelToggleBtn"), "panel-btn");
    button(document.getElementById("fsPanelBtn"), "");
  }

  // The pause page owns keyboard and controller, except while the core or panel records a key.
  const modal = () => open && pausing && !binding && !core?.binding;

  window.PPSSPPImagePanel = { attach, setGame, toggle, pause, back, section, leaving, get menuKeyName() { return keyName(store.menuKey); }, get open() { return open; }, get pausing() { return open && pausing; }, get modal() { return modal(); }, parseStore, coreEffects, get pipeline() { return pipeline; }, get settings() { return settings; }, get gameId() { return gameId; } };
})();
