#!/usr/bin/env node
// Drives the pause page in a real browser on the real WASM build, with homebrew.
// Usage: node pause-menu.mjs [scenario,...]   (same environment variables as run.mjs)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, canvasPixels, launch, root, sleep, startServer } from './lib.mjs';
import { diffPixels, readPng } from './images.mjs';

const demos = [join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(existsSync);
const out = join(root, 'artifacts/baseline', 'pause-menu');
mkdirSync(out, { recursive: true });
const cube = join(mkdtempSync(join(tmpdir(), 'ppsspp-fixtures-')), 'cube.iso');
execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [join(root, 'tests/baseline/fixtures.py'), join(demos, 'cube.pbp'), cube, '--id', 'TEST00002']);
const other = cube.replace('cube.iso', 'other.iso');
execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [join(root, 'tests/baseline/fixtures.py'), join(demos, 'cube.pbp'), other, '--id', 'TEST00003']);
const server = await startServer(Number(process.env.PORT || 8393));
const ini = { General: { FirstRun: 'False', Language: 'zh_TW' }, Graphics: { iShowStatusFlags: '0', FrameSkip: '0', InternalResolution: '2' } };
const only = process.argv[2]?.split(',');
let failures = 0;
const check = (condition, message) => { if (!condition) throw new Error(message); };

async function scenario(name, fn, prepare) {
  if (only && !only.includes(name)) return;
  const browser = await launch();
  const entry = { ok: false };
  let page;
  try {
    if (prepare) await browser.context.addInitScript(prepare);
    const booted = await boot(browser.context, server.url, { game: cube, ini });
    page = booted.page;
    await page.evaluate(() => setPanelOpen(false));
    await page.waitForFunction(() => Module._PPSSPP_PanelScreen?.() === 1 && !menuSuspended, null, { timeout: 30000 });
    await sleep(1500);
    Object.assign(entry, await fn(page), { ok: true });
    const errors = booted.errors.filter(e => !/404|favicon/.test(e));
    check(!errors.length, 'page errors: ' + errors.slice(0, 3).join(' | '));
  } catch (error) { entry.ok = false; entry.error = error.message; failures++; await page?.screenshot({ path: join(out, name + '-failed.png') }).catch(() => {}); }
  await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(entry)}`);
}

// Each reading asks the core for a fresh snapshot, so an answer also proves that commands run.
const core = page => page.evaluate(async () => {
  const read = () => JSON.parse(Module.ccall('PPSSPP_PanelState', 'string') || '{}'), before = read().serial || 0;
  Module.ccall('PPSSPP_PanelCommand', null, ['string', 'number'], ['refresh', 0]);
  for (const end = performance.now() + 5000; performance.now() < end;) { const now = read(); if (now.serial > before) return now; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('the core did not answer');
});
const until = async (page, test, what) => { for (let i = 0; i < 100; i++) { const s = await core(page); if (test(s)) return s; await sleep(80); } throw new Error('timed out: ' + what); };
const ui = page => page.evaluate(() => ({ open: PPSSPPImagePanel.open, pausing: PPSSPPImagePanel.pausing, held: gameIsHeld(), title: document.querySelector('#imagePanel strong')?.textContent, dashboard: document.body.classList.contains('panel-open'),
  focus: document.activeElement?.dataset?.key || document.activeElement?.id, audio: trackedAudioContexts.map(c => c.state).join(), screen: Module._PPSSPP_PanelScreen(), running: !!document.querySelector('[data-running]') }));
const standsStill = async (page, ms = 1200) => { const a = await until(page, s => s.paused, 'pause'); await sleep(ms); const b = await core(page); check(a.gameMs === b.gameMs, `the game moved ${b.gameMs - a.gameMs} ms while paused`); return b; };
const moves = async page => { const a = await until(page, s => !s.paused, 'resume'); await sleep(700); const b = await core(page); check(b.gameMs > a.gameMs, 'the game did not go on'); return b; };
const click = (page, key) => page.click(`#imagePanel [data-key="${key}"]`);
const iniText = page => page.evaluate(() => FS.readFile('/home/web_user/.config/ppsspp/PSP/SYSTEM/ppsspp.ini', { encoding: 'utf8' }));
const lit = png => { const p = readPng(png); let n = 0; for (let i = 0; i < p.data.length; i += p.bpp * 7) if (p.data[i] + p.data[i + 1] + p.data[i + 2] > 60) n++; return n; };
const canvasPng = async page => Buffer.from((await page.evaluate(() => document.getElementById('canvas').toDataURL('image/png'))).split(',')[1], 'base64');

await scenario('states', async page => {
  await page.keyboard.press('Backquote');
  let u = await ui(page);
  check(u.pausing && u.held && u.focus === 'resume' && u.screen === 1, 'the ` key did not open the pause page: ' + JSON.stringify(u));
  const paused = await standsStill(page), before = await canvasPng(page);
  check(lit(before) > 50, 'the paused picture is black');
  await page.screenshot({ path: join(out, 'pause.png') });
  await click(page, 'go-states'); await click(page, 'save.1');
  let s = await until(page, s => s.stateCount === 1, 'save');
  check(s.stateOk && s.slots[1].exists && s.gameMs === paused.gameMs, 'saving failed or moved the game: ' + JSON.stringify(s));
  await sleep(1800);
  s = await core(page);
  check(s.slots[1].shot, 'no thumbnail');
  check(await page.locator('#imagePanel .ip-slot img').count() === 1, 'the thumbnail is not on the page');
  await page.screenshot({ path: join(out, 'states.png') });
  const size = await page.evaluate(() => FS.stat('/home/web_user/.config/ppsspp/PSP/PPSSPP_STATE/TEST00002_1.00_1.ppst').size);
  check(diffPixels(before, await canvasPng(page), 0) === 0, 'the picture changed while paused');
  await page.keyboard.press('Escape'); check((await ui(page)).title === '暫停' && (await ui(page)).focus === 'go-states', 'Escape on a page did not go one step up');
  await page.keyboard.press('Escape');
  const later = await moves(page);
  // Overwrite, undo, and see that the first state is back.
  await page.keyboard.press('Backquote'); await click(page, 'go-states'); await click(page, 'save.1');
  await until(page, s => s.stateCount === 2 && s.undoSave, 'second save');
  await click(page, 'undoSave'); await sleep(300);
  await click(page, 'load.1');
  check(!(await ui(page)).open, 'loading did not return to the game');
  s = await until(page, s => s.stateCount === 3, 'load');
  check(s.stateOk && s.gameMs < later.gameMs && s.gameMs >= paused.gameMs, `load after undo went to ${s.gameMs}, saved at ${paused.gameMs}, later ${later.gameMs}`);
  await moves(page);
  await page.keyboard.press('Backquote'); await click(page, 'go-states'); await page.waitForSelector('[data-key="undoLoad"]:not(:disabled)'); await click(page, 'undoLoad');
  s = await until(page, s => s.stateCount === 4, 'undo load');
  check(s.stateOk && s.gameMs >= later.gameMs, 'undoing the load did not return to the later game');
  await moves(page);
  return { stateBytes: size, savedAtMs: paused.gameMs, playedToMs: later.gameMs, afterUndoLoadMs: s.gameMs };
});

await scenario('settings', async page => {
  await page.keyboard.press('Backquote'); await click(page, 'go-sound');
  await page.locator('[data-key="core.volume"]').fill('33');
  await until(page, s => s.volume === 33, 'volume');
  check(/^GameVolume = 33$/m.test(await iniText(page)), 'the volume was not stored');
  await page.keyboard.press('ArrowDown'); // Off the slider, not a volume step.
  check((await core(page)).volume === 33, 'arrow down changed the volume');
  await click(page, 'page-image');
  const before = await canvasPng(page);
  await page.selectOption('[data-key="core.resolution"]', '3'); await sleep(600);
  check((await core(page)).resolution === 3 && lit(await canvasPng(page)) > 50, 'changing the resolution blanked the paused picture');
  await click(page, 'color'); await page.locator('[data-key="color.temperature"]').fill('1'); await sleep(500);
  check(diffPixels(before, await canvasPng(page), 0) > 0, 'picture settings have no live effect while paused');
  await page.screenshot({ path: join(out, 'image.png') });
  await click(page, 'page-keys');
  // Enter starts the recording; the held key must not be what gets recorded.
  await page.focus('[data-key="bind.32768"]');
  await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await page.keyboard.up('Enter');
  await until(page, s => s.binding === 0x8000, 'recording');
  await page.keyboard.press('KeyG');
  // The core ends the recording a moment before it stores the key.
  let s = await until(page, s => s.binding === 0 && s.keys[0x8000].some(([kind, name]) => kind === 'key' && /G$/.test(name)), 'new key').catch(() => core(page));
  check(s.keys[0x8000].some(([kind, name]) => kind === 'key' && /G$/.test(name)), 'the key was not bound: ' + JSON.stringify(s.keys[0x8000]));
  await page.waitForFunction(() => document.activeElement?.dataset.key === 'bind.32768', null, { timeout: 5000 });
  await standsStill(page, 500);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await moves(page); await sleep(500);
  check(lit(await canvasPng(page)) > 50, 'black after resuming with a new resolution');
  return { sizes: Object.keys(await page.evaluate(() => __stats.fboSizes)) };
});

await scenario('toggle', async page => {
  let opened = 0;
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Backquote'); const a = await ui(page);
    if (i % 5 === 0) await standsStill(page, 200);
    await page.keyboard.press('Backquote'); const b = await ui(page);
    check(a.pausing && a.held && !b.open && !b.held, `round ${i + 1}: ${JSON.stringify([a, b])}`); opened++;
  }
  await moves(page); await sleep(300);
  let u = await ui(page);
  check(u.screen === 1 && !/suspended/.test(u.audio) && u.focus === 'canvas', 'not back in the game: ' + JSON.stringify(u));
  // Held Escape opens once; a held Enter on "resume" stays out of the game.
  await page.evaluate(() => { window.__seen = []; addEventListener('keydown', e => __seen.push(e.code)); });
  for (let i = 0; i < 6; i++) await page.keyboard.down('Backquote');
  await page.keyboard.up('Backquote'); u = await ui(page);
  check(u.pausing && /suspended/.test(u.audio), 'holding Backquote did not leave the page open: ' + JSON.stringify(u));
  for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  check(!(await ui(page)).open && !(await page.evaluate(() => __seen)).length, 'keys reached the game: ' + await page.evaluate(() => __seen.join()));
  await moves(page);
  return { opened };
});

await scenario('entries', async page => {
  // Header button, and back with it.
  await page.click('#panelToggleBtn'); check((await ui(page)).pausing, 'the menu button did not open the pause page');
  // Main menu from there and back: no step of the game in between, then play.
  const at = await standsStill(page, 200);
  await click(page, 'go-more'); await page.screenshot({ path: join(out, 'more.png') }); await click(page, 'dashboard');
  let u = await ui(page); check(u.dashboard && !u.open, 'no main menu');
  await page.keyboard.press('F1');
  await page.waitForFunction(() => !menuSuspended && !gameIsHeld(), null, { timeout: 5000 });
  const back = await moves(page);
  // F1 still opens the main menu directly.
  await page.keyboard.press('F1'); check((await ui(page)).dashboard, 'F1 changed');
  await page.keyboard.press('Escape'); await page.waitForFunction(() => !menuSuspended); await moves(page);
  // Home: settings beside the running game, as before.
  await page.keyboard.press('Home'); u = await ui(page);
  check(u.open && !u.pausing && !u.held, 'Home paused the game'); await moves(page);
  await page.keyboard.press('Escape'); check(!(await ui(page)).open, 'Escape did not close the settings');
  // The native menu stays reachable, and Escape works inside it.
  await page.keyboard.press('Backquote'); await click(page, 'go-more'); await click(page, 'nativeMenu');
  await page.waitForFunction(() => Module._PPSSPP_PanelScreen() === 0, null, { timeout: 5000 });
  await sleep(600); await page.screenshot({ path: join(out, 'native-pause.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => Module._PPSSPP_PanelScreen() === 1, null, { timeout: 5000 });
  check(!(await ui(page)).open, 'Escape in the native menu opened the page as well'); await moves(page);
  // Fullscreen: Escape leaves it first and opens nothing.
  await page.evaluate(() => togglePPSSPPFullscreen()); await sleep(700);
  check(!await page.isVisible('#fsMenuToggle') && !await page.isVisible('#fsExitBtn'), 'buttons still cover the fullscreen game');
  check(await page.evaluate(() => getComputedStyle(fullscreenHint).opacity) > 0.5, 'no fullscreen hint');
  await page.screenshot({ path: join(out, 'fullscreen.png') });
  await page.click('#canvas', { button: 'right', position: { x: 200, y: 200 } }); check((await ui(page)).pausing, 'right click did not open the pause page');
  await standsStill(page, 200); await sleep(3500); await page.screenshot({ path: join(out, 'fullscreen-pause.png') });
  check(await page.evaluate(() => getComputedStyle(fullscreenHint).opacity) < 0.1, 'the hint stays');
  await click(page, 'resume'); await moves(page);
  const full = await page.evaluate(() => document.fullscreenElement ? 'native' : document.body.classList.contains('immersive-fullscreen') ? 'immersive' : '');
  await page.keyboard.press('Escape'); await sleep(500);
  check(full && !await page.evaluate(() => isFullscreenActive()) && !(await ui(page)).open, 'Escape in fullscreen: ' + full);
  // In a window Escape only names the menu key; that key works in fullscreen too.
  await page.keyboard.press('Escape'); check(!(await ui(page)).open && (await page.textContent('#toast')).includes('`'), 'Escape still opens the menu');
  await page.evaluate(() => togglePPSSPPFullscreen()); await sleep(500);
  await page.keyboard.press('Backquote'); check((await ui(page)).pausing && await page.evaluate(() => isFullscreenActive()), 'the menu key in fullscreen'); await click(page, 'resume');
  await page.evaluate(() => togglePPSSPPFullscreen()); await sleep(500);
  await page.keyboard.press('Backquote'); check((await ui(page)).pausing, 'no pause page after leaving fullscreen');
  await page.keyboard.press('Escape');
  // Sharing or multiplayer: never stop, and say so.
  await page.evaluate(() => { window.__ppssppSharing = true; }); await page.keyboard.press('Backquote');
  await page.waitForFunction(() => trackedAudioContexts.every(c => c.state === 'running'), null, { timeout: 3000 });
  u = await ui(page); check(u.pausing && !u.held && u.running, 'online: ' + JSON.stringify(u)); await moves(page);
  return { full, slipMs: back.gameMs - at.gameMs };
});

await scenario('controller', async page => {
  const press = async (...buttons) => { await page.evaluate(b => __pad(b), buttons); await sleep(90); await page.evaluate(() => __pad([])); await sleep(120); };
  await press(16); let u = await ui(page);
  check(u.pausing && u.held && u.focus === 'resume', 'a PS tap did not open the pause page: ' + JSON.stringify(u));
  await press(13); await press(0); u = await ui(page); check(u.title === '即時存讀', 'down + A: ' + u.title);
  await press(5); await press(5); u = await ui(page); check(u.title === '聲音', 'RB twice: ' + u.title);
  await page.focus('[data-key="core.volume"]'); const was = (await core(page)).volume; await press(14);
  await until(page, s => s.volume === was - 5, 'volume by controller');
  // Record a controller button that also starts the recording.
  await press(5); await page.focus('[data-key="bind.4096"]'); await page.evaluate(() => __pad([0])); await sleep(400);
  check((await core(page)).binding === 0x1000, 'the held A button was recorded'); await page.evaluate(() => __pad([])); await sleep(200);
  await press(2); const s = await until(page, s => s.binding === 0, 'controller binding'); await sleep(150);
  await press(1); await press(1); check(!(await ui(page)).open, 'B twice did not return to the game'); await moves(page);
  for (let i = 0; i < 20; i++) { await press(16); check((await ui(page)).pausing, 'tap ' + i); await press(16); check(!(await ui(page)).open, 'tap back ' + i); }
  await page.evaluate(() => __pad([16])); await sleep(900); await page.evaluate(() => __pad([])); check((await ui(page)).dashboard, 'holding PS did not open the main menu');
  // The page ignores the pad until it has seen it at rest, which takes one frame after the menu opens.
  await page.waitForFunction(() => !__ppssppControllerDiagnostics.releaseGate, null, { polling: 20, timeout: 5000 });
  await press(16); u = await ui(page); check(u.pausing && !u.dashboard, 'PS from the main menu'); await standsStill(page, 400);
  await press(16); await moves(page);
  await press(10, 11); check((await ui(page)).dashboard, 'L3 + R3 changed');
  return { triangle: s.keys[0x1000] };
}, () => {
  let pressed = [];
  window.__pad = list => { pressed = list; };
  navigator.getGamepads = () => [{ id: 'Test pad', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(), axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), touched: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })) }];
  addEventListener('load', () => { const e = new Event('gamepadconnected'); e.gamepad = navigator.getGamepads()[0]; dispatchEvent(e); });
});

await scenario('session', async page => {
  const SLOT = '/home/web_user/.config/ppsspp/PSP/SAVEDATA/TEST00002A', system = '/home/web_user/.config/ppsspp/PSP/SYSTEM/';
  const more = async key => { await page.keyboard.press('Backquote'); await click(page, 'go-more'); if (key) await click(page, key); };
  const answer = text => page.click(`.console-dialog button:has-text("${text}")`);
  const save = text => page.evaluate(([dir, text]) => { FS.mkdirTree(dir); FS.writeFile(dir + '/DATA.BIN', text); }, [SLOT, text]);
  const stored = () => page.evaluate(async path => new TextDecoder().decode(await opfsRead(path)), SLOT + '/DATA.BIN').catch(() => null);
  const exists = file => page.evaluate(path => FS.analyzePath(path).exists, system + file);
  const loads = await page.evaluate(() => { window.__sameDocument = true; return performance.now(); });
  // Settings of its own: made from the shared ones, written to its own file, removed again.
  await more('gameConfig'); await until(page, s => s.perGame, 'own settings');
  check(await exists('TEST00002_ppsspp.ini'), 'no file for the game');
  await click(page, 'page-sound'); await page.locator('[data-key="core.volume"]').fill('21'); await until(page, s => s.volume === 21, 'own volume');
  check(!/^GameVolume = 21$/m.test(await iniText(page)), 'the shared volume changed as well');
  // Cancelling leaves everything as it was.
  await click(page, 'page-more'); await page.screenshot({ path: join(out, 'more.png') });
  await click(page, 'restart'); await page.screenshot({ path: join(out, 'restart-confirm.png') }); await answer('取消');
  let u = await ui(page); check(u.pausing && u.held && u.focus === 'restart', 'cancelling a restart: ' + JSON.stringify(u)); const at = await standsStill(page, 300);
  // A save the browser refuses keeps the game, with the reason; trying again works.
  await save('one'); await page.evaluate(() => { window.__write = liveSaves.write; liveSaves.write = async () => { throw new Error('disk full'); }; });
  await click(page, 'leave'); await answer('確定');
  await page.waitForFunction(() => /沒有結束遊戲/.test(document.querySelector('#imagePanel .ip-message')?.textContent), null, { timeout: 25000 });
  await page.screenshot({ path: join(out, 'leave-failed.png') });
  check((await core(page)).running && (await ui(page)).held && !await stored(), 'a failed save did not keep the game'); await standsStill(page, 300);
  await page.evaluate(() => { liveSaves.write = window.__write; });
  // Restart: saves are stored first, the game begins again and keeps its settings.
  await sleep(1500); await click(page, 'restart'); await answer('確定');
  await page.waitForFunction(() => !sessionLeaving && !PPSSPPImagePanel.open, null, { timeout: 30000 });
  let s = await moves(page); check(s.gameMs < at.gameMs + 3000 && await stored() === 'one', 'restart: ' + s.gameMs + ' after ' + at.gameMs + ', stored ' + await stored());
  check(s.perGame && s.volume === 21, 'the restarted game lost its settings');
  // Leave: title page, no session, the same document; saves stored; then the same game again.
  const rounds = [];
  for (const text of ['two', 'three', 'four']) {
    await save(text); await more('leave'); await answer('確定');
    await page.waitForFunction(() => gameEnded, null, { timeout: 30000 }); await sleep(700);
    const end = await page.evaluate(() => ({ started: document.body.classList.contains('emulator-started'), panel: document.body.classList.contains('panel-open'), dock: sessionDock.hidden, loop: menuSuspended, audio: trackedAudioContexts.map(c => c.state).join() }));
    check(!end.started && end.panel && end.dock && end.loop && !/running/.test(end.audio) && await stored() === text, 'title page: ' + JSON.stringify(end) + await stored());
    if (text === 'two') await page.screenshot({ path: join(out, 'title.png') });
    for (const key of ['Backquote', 'Escape', 'Home', 'F1']) await page.keyboard.press(key);
    check(await page.evaluate(() => document.body.classList.contains('panel-open') && !PPSSPPImagePanel.open), 'a key left the title page');
    await page.evaluate(async () => { await refreshLibrary(); });
    const name = await page.evaluate(async () => (await opfsWalk(OPFS_GAMES_DIR, '', false)).map(g => g.path).find(n => /cube/.test(n)));
    await page.evaluate(n => { void playOrMountStoredGame(n); }, name);
    await page.waitForFunction(() => !gameEnded && !sessionLeaving, null, { timeout: 40000 });
    s = await moves(page); u = await ui(page);
    check(s.volume === 21 && u.screen === 1 && !u.dashboard && !/suspended/.test(u.audio), 'second start: ' + JSON.stringify([s.volume, u]));
    // The player takes what the core's sound thread writes; starved counts its misses.
    const sound = await page.evaluate(async () => { const ring = new Int32Array(wasmMemory.buffer, Module._hdAudioRing(), 16), was = [ring[2], ring[4]]; await new Promise(r => setTimeout(r, 700)); return { played: ring[2] - was[0], starved: ring[4] - was[1] }; });
    check(sound.played > 15000, 'no sound after the second start: ' + JSON.stringify(sound));
    rounds.push({ sound, heapMB: await page.evaluate(() => wasmMemory.buffer.byteLength / 2 ** 20) });
  }
  check(lit(await canvasPng(page)) > 50, 'black after starting again');
  // Playing the running game goes back to it; the switch off needs a yes and restores the shared volume.
  await page.keyboard.press('F1'); await page.evaluate(() => { void playOrMountStoredGame(sessionGameName); }); await page.waitForFunction(() => !menuSuspended); check(!(await ui(page)).dashboard, 'the running game did not come back');
  // Another game from the library ends this one first and does not inherit its settings.
  await page.evaluate(async data => { await opfsPutGame('other.iso', new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'other.iso')); }, readFileSync(other).toString('base64'));
  const switchTo = async name => { await page.keyboard.press('F1'); await page.evaluate(n => { void playOrMountStoredGame(n); }, name); await answer('確定'); await page.waitForFunction(n => !gameEnded && !sessionLeaving && selectedStoredGame === n, name, { timeout: 60000 }); return moves(page); };
  s = await switchTo('other.iso'); check(!s.perGame && s.volume !== 21, 'the other game took the settings: ' + s.volume);
  s = await switchTo('cube.iso'); check(s.perGame && s.volume === 21, 'the first game lost its settings');
  await more('gameConfig'); await answer('取消'); check((await core(page)).perGame, 'own settings gone after a no');
  await click(page, 'gameConfig'); await answer('確定'); s = await until(page, s => !s.perGame, 'shared settings'); check(s.volume !== 21 && !await exists('TEST00002_ppsspp.ini'), 'the shared settings are not back');
  await click(page, 'resume').catch(() => page.keyboard.press('Backquote')); await moves(page);
  check(await page.evaluate(() => window.__sameDocument), 'the page was reloaded');
  return { rounds };
});

server.stop();
process.exit(failures ? 1 : 0);
