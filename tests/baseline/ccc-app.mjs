// The page as one game's own window (?ccc=...), with homebrew that carries the game's ID.
// The title screen is faked in the game's memory at the addresses that the core looks at, so the
// title state is really made, stored, checked and loaded. The real game is tested on the player's PC.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, root, sleep, startServer } from './lib.mjs';

const demos = [process.env.DEMOS, join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(dir => dir && existsSync(dir));
const out = join(root, 'artifacts/baseline', 'ccc-app');
mkdirSync(out, { recursive: true });
const cube = join(mkdtempSync(join(tmpdir(), 'ppsspp-fixtures-')), 'ccc.iso');
execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [join(root, 'tests/baseline/fixtures.py'), join(demos, 'cube.pbp'), cube, '--id', 'NPJH50505']);
const server = await startServer(Number(process.env.PORT || 8397));
const only = process.argv[2]?.split(',');
let failures = 0;
const check = (condition, message) => { if (!condition) throw new Error(message); };

async function scenario(name, fn, { game = true } = {}) {
  if (only && !only.includes(name)) return;
  const browser = await launch(), errors = [], entry = {};
  const open = async query => {
    const page = await browser.context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.logs = [];
    page.on('console', m => page.logs.push(m.text()));
    await page.goto(server.url + query);
    return page;
  };
  let page;
  try {
    page = await open('');
    await page.waitForFunction(() => window.crossOriginIsolated && window.PPSSPPImport, null, { timeout: 30000 });
    if (game) {
      await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'testGame'; document.body.append(i); });
      await page.setInputFiles('#testGame', cube);
      await page.evaluate(() => opfsPutGame('ccc.iso', document.getElementById('testGame').files[0]));
    }
    await page.evaluate(() => localStorage.setItem('ppsspp_verbose_console', '1'));
    await page.close();
    Object.assign(entry, await fn(open, browser.context, p => { page = p; }), { ok: true });
    check(!errors.length, 'page errors: ' + errors.slice(0, 3).join(' | '));
  } catch (error) { entry.ok = false; entry.error = error.message; failures++; await page?.screenshot({ path: join(out, name + '-failed.png') }).catch(() => {}); entry.tail = page?.logs?.filter(l => /title|ccc|error|fail/i.test(l)).slice(-8); }
  await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(entry)}`);
}

const TITLE = 'Fate/EXTRA CCC';
const look = page => page.evaluate(() => ({ title: document.title, cover: document.documentElement.classList.contains('ccc-cover'), app: document.documentElement.classList.contains('ccc-app'),
  held: gameIsHeld(), open: PPSSPPImagePanel.open, pausing: PPSSPPImagePanel.pausing, running: runtimeReady, screen: runtimeReady ? Module._PPSSPP_PanelScreen() : -1, core: runtimeReady ? Module._PPSSPP_TitleState() : -1,
  seen: [...document.querySelectorAll('header, #loadOverlay, #stageMini, #fpsBadge, #fullscreenHint, .fullscreen-toolbar, #sidePanel, #toast.visible')].filter(e => e.getClientRects().length).map(e => e.id || e.className || e.tagName) }));
const inGame = page => page.waitForFunction(() => runtimeReady && Module._PPSSPP_PanelScreen() === 1, null, { timeout: 60000 });
const ready = (page, timeout = 60000) => page.waitForFunction(title => document.title === title, TITLE, { timeout });
// Writes the title screen's object. The homebrew's own code tells where PSP memory begins.
const fake = (page, step = 20, cursor = 1) => page.evaluate(async ([step, cursor]) => {
  const heap = new Uint32Array((Module.wasmMemory || wasmMemory).buffer); // The views kept by the runtime may be older than the memory.
  if (!window.__psp) {
    // cube.pbp's first words and their address. The core marks compiled blocks, so some differ. The file itself is in memory too, below the PSP.
    const code = [0xafbf0014, null, 0, null, 0, null, 0x03e00008], at = 0x0890001c;
    for (let i = heap.length - 8; i > 0 && !window.__psp; i--) if (heap[i] === code[0] && code.every((word, k) => word === null || heap[i + k] === word)) window.__psp = i * 4 - at;
    if (!window.__psp) throw new Error('PSP memory not found');
  }
  const put = (address, value) => { heap[(window.__psp + address) >>> 2] = value; };
  const object = 0x09800000;
  put(0x08a2cb84, 0x088b4d28); put(0x08a2cb8c, 0x088b5c08);
  put(object + 0x44, 0x08a2cb78); put(object + 0x48, 0); put(object + 0x4c, step); put(object + 0x90, cursor);
  put(0x08a291f8, object);
}, [step, cursor]);


const log = (page, pattern) => page.logs.filter(line => pattern.test(line)).map(line => line.replace(/^.*?(Title state)/, '$1'));
const stored = page => page.evaluate(async () => { try { const f = await (await opfsRoot()).getDirectoryHandle('title-state'); const names = []; for await (const [name, h] of f.entries()) names.push(name + ':' + (await h.getFile()).size); return names.sort().join(); } catch (e) { return e.name; } });
const answer = async (page, yes) => { page.setDefaultTimeout(10000); const dialog = page.locator('.console-dialog'); await dialog.waitFor({ timeout: 5000 }); const text = await dialog.innerText(); await dialog.locator('button', { hasText: yes ? /^(確定|是)/ : /取消|否/ }).first().click(); return text; };
const press = async (page, key) => { await page.keyboard.press(key); await sleep(400); };
// The first start: nothing stored yet, the title is reached and kept.
async function first(open, use) {
  const page = await open('?ccc=quick'); use(page);
  await inGame(page); await sleep(800);
  const before = await look(page); // The core writes its own window titles, which must not show.
  check(before.title === TITLE + ' · 開場' && !before.cover && !before.seen.length, 'the opening should be in view alone: ' + JSON.stringify(before));
  await fake(page);
  await ready(page);
  check(/title\.json:\d+,title\.ppst:\d+/.test(await stored(page)), 'no title state was stored: ' + await stored(page));
  return page;
}
const again = async (open, use) => { const page = await open('?ccc=quick'); use(page); page.t0 = Date.now(); return page; };

await scenario('state', async (open, context, use) => {
  let page = await first(open, use);
  const files = await page.evaluate(async () => (await opfsWalk(OPFS_PERSIST_DIR, '', false)).filter(f => /STATE/.test(f.path)).length);
  check(files === 0, 'the title state must not be among the player\'s states');
  await page.close({ runBeforeUnload: false });
  page = await again(open, use);
  await ready(page);
  const ms = Date.now() - page.t0, now = await look(page), ways = log(page, /Title state|title-state/);
  check((now.core & 0x4f) === 0x4b, 'the stored title did not load: ' + JSON.stringify({ now, ways }));
  check(!ways.some(l => /normal way|not used/.test(l)), ways.join());
  const clock = await page.evaluate(() => Date.now());
  return { ms, now, ways };
});

for (const [name, spoil] of Object.entries({
  damaged: async f => { const h = await f.getFileHandle('title.ppst'), w = await h.createWritable({ keepExistingData: true }); await w.write({ type: 'write', position: 5000, data: new Uint8Array(64) }); await w.close(); },
  // Passes the page's own checks but not the core's, like a state of another build would.
  broken: async f => { const h = await f.getFileHandle('title.ppst'), old = new Uint8Array(await (await h.getFile()).arrayBuffer()), half = old.slice(0, old.length >> 1), note = await f.getFileHandle('title.json'), info = JSON.parse(await (await note.getFile()).text());
    info.sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', half)), b => b.toString(16).padStart(2, '0')).join('');
    for (const [handle, data] of [[h, half], [note, JSON.stringify(info)]]) { const w = await handle.createWritable(); await w.write(data); await w.close(); } },
  outdated: async f => { const note = await f.getFileHandle('title.json'), info = JSON.parse(await (await note.getFile()).text()); info.key = 'another'; const w = await note.createWritable(); await w.write(JSON.stringify(info)); await w.close(); },
})) await scenario(name, async (open, context, use) => {
  let page = await first(open, use);
  await page.evaluate(`(async () => { const f = await (await opfsRoot()).getDirectoryHandle('title-state'); await (${spoil})(f); })()`);
  await page.close({ runBeforeUnload: false });
  page = await again(open, use);
  await page.waitForFunction(t => document.title === t, TITLE + ' · 開場', { timeout: 60000 });
  await sleep(500);
  check(!(await look(page)).cover, 'the opening is hidden');
  await fake(page); await ready(page);
  return { ways: log(page, /Title state/) };
});

await scenario('keys', async (open, context, use) => {
  const page = await first(open, use), steps = [];
  const expect = async (what, test) => { const now = await look(page); check(test(now), what + ': ' + JSON.stringify(now)); steps.push(what); };
  await press(page, 'Escape'); await expect('Esc opens the pause page', s => s.pausing && s.held);
  const items = await page.evaluate(() => [...document.querySelectorAll('.ip-menu button')].map(b => b.textContent));
  check(items.join() === '繼續遊戲,即時存讀檔,畫質設定,聲音設定,控制設定,返回遊戲標題,重新啟動遊戲,結束遊戲', items.join());
  await page.screenshot({ path: join(out, 'pause.png') });
  await press(page, 'Escape'); await expect('Esc closes it', s => !s.open && !s.held);
  await press(page, 'Backquote'); await expect('` opens it', s => s.pausing);
  await press(page, 'Backquote'); await expect('` closes it', s => !s.open);
  await press(page, 'F1'); await expect('F1 opens the pause page, not the emulator\'s menu', s => s.pausing && !s.seen.length);
  await press(page, 'Escape');
  await press(page, 'Home'); await expect('Home opens the settings, the game goes on', s => s.open && !s.pausing && !s.held);
  const tabs = await page.evaluate(() => [...document.querySelectorAll('.ip-tabs button')].map(b => b.textContent).join());
  check(tabs === '存讀,畫質,聲音,控制', tabs);
  await press(page, 'Escape'); await expect('Esc closes the settings', s => !s.open);
  await page.evaluate(() => { window.__f11 = 0; for (const t of ['keydown', 'keyup']) document.getElementById('canvas').addEventListener(t, e => { if (e.key === 'F11') __f11++; }); });
  await page.evaluate(() => { for (const t of ['keydown', 'keyup']) { const e = new KeyboardEvent(t, { key: 'F11', code: 'F11', bubbles: true, cancelable: true }); document.getElementById('canvas').dispatchEvent(e); if (e.defaultPrevented) __f11 += 10; } });
  check(await page.evaluate(() => __f11) === 0, 'F11 must be left to the browser');
  await press(page, 'F10'); await expect('F10 changes nothing', s => s.app && !s.open);
  await page.mouse.move(300, 300); await page.mouse.move(320, 300);
  const cursor = () => page.evaluate(() => getComputedStyle(document.getElementById('canvas')).cursor);
  const shown = await cursor(); await sleep(2300); const hidden = await cursor();
  check(shown !== 'none' && hidden === 'none', `cursor ${shown} then ${hidden}`);
  return { steps: steps.length };
});

await scenario('title', async (open, context, use) => {
  const page = await first(open, use), at = async () => ((await look(page)).core & 7);
  const count = async () => (await look(page)).core >> 8;
  await fake(page, 99); await sleep(300); check(await at() !== 3, 'left the menu');
  await press(page, 'Escape'); await page.click('[data-key="toTitle"]');
  const question = await answer(page, false); await sleep(300);
  check(await at() !== 3 && (await look(page)).pausing, 'saying no keeps the game where it was');
  const n = await count();
  await page.click('[data-key="toTitle"]'); await answer(page, true); await ready(page); await page.waitForFunction(() => !PPSSPPImagePanel.open && !document.documentElement.classList.contains('ccc-cover'), null, { timeout: 20000 });
  check(await at() === 3 && await count() === n + 1, 'the menu came from the title state');
  check(!(await look(page)).held, 'the game runs');
  // Without a usable state the game starts over.
  await page.evaluate(() => FS.unlink('/title-state/title.ppst')); await fake(page, 99);
  await press(page, 'Escape'); await page.click('[data-key="toTitle"]'); await answer(page, true);
  await page.waitForFunction(t => document.title === t, TITLE + ' · 開場', { timeout: 60000 });
  await sleep(500); await fake(page); await ready(page);
  const end = await look(page); check(!end.open && !end.held && !end.cover, JSON.stringify(end));
  return { question };
});

await scenario('restart', async (open, context, use) => {
  const page = await first(open, use);
  await press(page, 'Escape'); await page.click('[data-key="restart"]'); await answer(page, true);
  await page.waitForFunction(() => !sessionIsLeaving() && !PPSSPPImagePanel.open && Module._PPSSPP_PanelScreen() === 1, null, { timeout: 60000 }); await sleep(500);
  const now = await look(page); check((now.core & 7) === 0 && !now.held && !now.seen.length, JSON.stringify(now));
  return {};
});

for (const way of ['menu', 'altf4']) await scenario('quit-' + way, async (open, context, use) => {
  let page = await first(open, use);
  await page.evaluate(() => { FS.mkdirTree('/home/web_user/.config/ppsspp/PSP/SAVEDATA/NPJH50505DATA00'); FS.writeFile('/home/web_user/.config/ppsspp/PSP/SAVEDATA/NPJH50505DATA00/DATA.BIN', new Uint8Array([1, 2, 3])); });
  if (way === 'menu') { await press(page, 'Escape'); await page.click('[data-key="quit"]'); }
  else await page.keyboard.press('Alt+F4');
  await sleep(300); check((await look(page)).held, 'the game waits during the question');
  await answer(page, false); await sleep(300); check((await look(page)).held === (way === 'menu'), 'saying no goes back');
  if (way === 'menu') await page.click('[data-key="quit"]'); else await page.keyboard.press('Alt+F4');
  // A tab opened by the test may not close itself; the launcher then closes the window that says so.
  await answer(page, true); await page.waitForFunction(t => document.title === t, TITLE + ' · 結束', { timeout: 15000 });
  const gone = page.waitForEvent('close', { timeout: 5000 }); await page.close({ runBeforeUnload: true }); await gone;
  page = await open(''); use(page); await page.waitForFunction(() => window.PPSSPPImport);
  const saved = await page.evaluate(async () => [...await opfsRead('/home/web_user/.config/ppsspp/PSP/SAVEDATA/NPJH50505DATA00/DATA.BIN').catch(() => [])].join());
  check(saved === '1,2,3', 'the save was not stored: ' + saved);
  return {};
});

await scenario('second', async (open, context, use) => {
  const page = await first(open, use), other = await open('?ccc=quick'); use(other);
  await other.waitForFunction(t => document.title === t, TITLE + ' · 需要處理', { timeout: 20000 });
  const now = await look(other); check(!now.running && !now.app && !now.cover, JSON.stringify(now));
  return { toast: await other.evaluate(() => document.getElementById('toast').textContent), still: (await look(page)).running };
});

await scenario('missing', async (open, context, use) => {
  const page = await open('?ccc=quick'); use(page);
  await page.waitForFunction(t => document.title === t, TITLE + ' · 需要處理', { timeout: 20000 });
  await sleep(700); await page.screenshot({ path: join(out, 'missing.png') });
  const now = await look(page); check(!now.cover && !now.app && now.seen.includes('sidePanel'), JSON.stringify(now));
  return { toast: await page.evaluate(() => document.getElementById('toast').textContent) };
}, { game: false });

await scenario('normal', async (open, context, use) => {
  let page = await open('?ccc=normal'); use(page); await ready(page); await sleep(500);
  const now = await look(page); check(now.screen === 1 && !(now.core & 0x30) && !now.seen.length && !now.cover, JSON.stringify(now));
  check(await stored(page) === 'NotFoundError', 'normal must not store a title state'); await page.close({ runBeforeUnload: false });
  page = await open('?ccc=dev&dev=1'); use(page); await inGame(page); await sleep(500);
  const dev = await look(page); check(!dev.app && dev.seen.some(n => /HEADER/.test(n)), JSON.stringify(dev));
  return {};
});
server.stop();
process.exit(failures ? 1 : 0);
