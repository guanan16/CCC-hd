#!/usr/bin/env node
// Drives the picture panel in a real browser on the real WASM build, with homebrew.
// Usage: node image-panel.mjs   (same environment variables as run.mjs)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, canvasPixels, launch, measure, root, sleep, startServer, stats } from './lib.mjs';
import { diffPixels, readPng } from './images.mjs';

const demos = [join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(existsSync);
const out = join(root, 'artifacts/baseline', 'image-panel-' + new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(out, { recursive: true });
const cube = join(mkdtempSync(join(tmpdir(), 'ppsspp-fixtures-')), 'cube.iso');
execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [join(root, 'tests/baseline/fixtures.py'), join(demos, 'cube.pbp'), cube, '--id', 'TEST00002']);
const server = await startServer(Number(process.env.PORT || 8392));
const ini = { Graphics: { iShowStatusFlags: '0', FrameSkip: '0', InternalResolution: '2' } };
const only = process.argv[2]?.split(',');
const report = {};
let failures = 0;
const check = (condition, message) => { if (!condition) throw new Error(message); };

async function scenario(name, fn) {
  if (only && !only.includes(name)) return;
  const browser = await launch();
  const entry = report[name] = { ok: false };
  try { Object.assign(entry, await fn(browser.context), { ok: true }); }
  catch (error) { entry.error = error.message; failures++; }
  await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(entry)}`);
}
// Reads the canvas itself, so the panel and divider drawn above it do not count.
async function picture(page, label) {
  const data = await page.evaluate(() => document.getElementById('canvas').toDataURL('image/png'));
  const png = Buffer.from(data.split(',')[1], 'base64');
  if (label) writeFileSync(join(out, label + '.png'), png);
  return png;
}
const settle = page => page.waitForFunction(() => { const p = PPSSPPImagePanel.pipeline; return p && !p.dirty && (!p.wanted().length || p.redirect && p.stats.frames > 2); }, null, { timeout: 20000 }).then(() => sleep(300));
const toggleEffect = async (page, id) => { await page.click(`[data-key="${id}"]`); await settle(page); };
const glErrors = logs => logs.filter(l => /GL_INVALID|WebGL: INVALID|Image effects disabled|shader failed/i.test(l));
const halfDiff = (a, b, from, to) => {
  const x = readPng(a), y = readPng(b); let n = 0;
  for (let row = 0; row < x.h; row++) for (let col = Math.round(x.w * from); col < Math.round(x.w * to); col++) {
    const i = (row * x.w + col) * x.bpp; if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) n++;
  }
  return n;
};

await scenario('effects', async context => {
  const { page, logs } = await boot(context, server.url, { game: join(demos, 'controller.elf'), ini });
  await sleep(4000);
  const original = await picture(page, 'original'), changed = {};
  check(!await page.evaluate(() => Object.hasOwn(document.getElementById('canvas').__ppssppStreamContext, 'bindFramebuffer')), 'hooks installed while every effect is off');
  await page.keyboard.press('Home');
  check(await page.isVisible('#imagePanel'), 'Home did not open the panel');
  for (const id of ['fxaa', 'cas', 'bloom']) {
    await toggleEffect(page, id);
    // Thin text stays below the default glow threshold on purpose.
    if (id === 'bloom') { await page.locator('[data-key="bloom.threshold"]').fill('0.2'); await settle(page); }
    changed[id] = diffPixels(original, await picture(page, id), 0);
    await toggleEffect(page, id);
    check(diffPixels(original, await picture(page), 0) === 0, id + ' did not switch off cleanly');
  }
  await toggleEffect(page, 'color');
  changed.colorNeutral = diffPixels(original, await picture(page), 3);
  await page.locator('[data-key="color.temperature"]').fill('1'); await settle(page);
  changed.color = diffPixels(original, await picture(page, 'color'), 0);
  for (const id of ['fxaa', 'cas', 'deband', 'bloom']) await toggleEffect(page, id);
  const all = await picture(page, 'all');
  await page.screenshot({ path: join(out, 'panel.png') });
  // Left of the divider must be the untouched picture, bit for bit.
  await page.click('[data-key="compare"]');
  const box = await page.locator('#canvas').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 300); await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.2, box.y + 300, { steps: 4 }); await page.mouse.up(); await settle(page);
  const at = await page.evaluate(() => PPSSPPImagePanel.pipeline.compare);
  check(Math.abs(at - 0.2) < 0.01, 'the divider did not follow the mouse: ' + at);
  const split = await picture(page, 'compare');
  await page.screenshot({ path: join(out, 'panel-compare.png') });
  check(halfDiff(original, split, 0, at) === 0 && halfDiff(all, split, 0, at) > 0, 'left side is not the original');
  check(halfDiff(all, split, at, 1) === 0 && halfDiff(original, split, at, 1) > 0, 'right side is not the processed picture');
  await page.click('[data-key="restore"]'); await settle(page);
  check(diffPixels(original, await picture(page, 'restored'), 0) === 0, 'restore did not return the original picture');
  check(Object.entries(changed).every(([id, n]) => id === 'colorNeutral' ? n === 0 : n > 0), 'an effect did nothing: ' + JSON.stringify(changed));
  const s = await stats(page);
  check(s.readPixels === 0, 'pixels were read back');
  check(!glErrors(logs).length, glErrors(logs).join(' | '));
  return { changed };
});

await scenario('settings', async context => {
  let { page } = await boot(context, server.url, { game: join(demos, 'controller.elf'), ini });
  await sleep(2000);
  await page.evaluate(() => { window.__keys = []; document.getElementById('canvas').addEventListener('keydown', e => __keys.push(e.code)); document.getElementById('canvas').focus(); });
  await page.keyboard.press('Home');
  await page.selectOption('[data-key="preset"]', 'clear'); await settle(page);
  await page.click('[data-key="page-keys"]'); await page.click('[data-key="hotkey"]');
  await page.keyboard.press('KeyZ');
  check(await page.evaluate(() => PPSSPPImagePanel.parseStore(localStorage.ppsspp_image_settings).hotkey) === 'Home', 'a game key was accepted as hotkey');
  await page.keyboard.press('F9');
  await page.click('[data-key="page-image"]'); await page.click('[data-key="saveAs"]'); await page.fill('[data-key="name"]', '我的組合'); await page.click('[data-key="saveNow"]');
  await page.keyboard.press('Escape');
  check(!await page.isVisible('#imagePanel'), 'Escape did not close the panel');
  check((await page.evaluate(() => __keys)).length === 0, 'panel keys reached the game');
  await page.close();
  // Another game starts from the original picture; the first keeps its own settings.
  ({ page } = await boot(context, server.url, { game: join(demos, 'polyphonic.elf'), keep: true })); await sleep(1500);
  const other = await page.evaluate(() => Object.values(PPSSPPImagePanel.settings.fx).filter(f => f.on).length);
  await page.close();
  ({ page } = await boot(context, server.url, { game: join(demos, 'controller.elf'), keep: true })); await sleep(1500);
  await page.keyboard.press('F9');
  const again = await page.evaluate(() => ({ id: PPSSPPImagePanel.gameId, on: Object.entries(PPSSPPImagePanel.settings.fx).filter(([, f]) => f.on).map(([id]) => id), options: [...document.querySelector('[data-key="preset"]').options].map(o => o.textContent) }));
  check(other === 0, 'settings leaked to another game');
  check(again.on.join() === 'cas,deband' && again.options.includes('我的組合'), 'settings did not survive a reload: ' + JSON.stringify(again));
  return again;
});

const core = page => page.evaluate(() => JSON.parse(Module.ccall('PPSSPP_PanelState', 'string') || 'null'));
const coreWhen = async (page, test, arg) => { await page.waitForFunction(([source, arg]) => { const s = JSON.parse(Module.ccall('PPSSPP_PanelState', 'string') || 'null'); return s && (0, eval)(source)(s, arg); }, [String(test), arg], { timeout: 20000 }); return core(page); };
const iniValue = (page, file, key) => page.evaluate(([file, key]) => FS.readFile('/home/web_user/.config/ppsspp/PSP/SYSTEM/' + file, { encoding: 'utf8' }).match(new RegExp('^' + key + ' = (.*)$', 'm'))?.[1].trim(), [file, key]);

await scenario('core', async context => {
  const { page, logs } = await boot(context, server.url, { game: cube, ini });
  await sleep(3000);
  await page.evaluate(() => {
    const gl = document.getElementById('canvas').__ppssppStreamContext; window.__sizes = new Set();
    for (const [name, at] of [['texImage2D', 3], ['texStorage2D', 3], ['renderbufferStorage', 2]]) { const native = gl[name]; gl[name] = function (...a) { __sizes.add(a[at] + 'x' + a[at + 1]); return native.apply(gl, a); }; }
  });
  await page.keyboard.press('Home');
  await coreWhen(page, s => s.running && s.resolution === 2);
  await page.waitForSelector('[data-key="core.resolution"]:not([disabled])');
  await page.selectOption('[data-key="core.resolution"]', '3');
  await page.waitForFunction(() => [...__sizes].some(size => size === '1440x816' || size === '1536x816'), null, { timeout: 20000 }).catch(() => {});
  const sizes = await page.evaluate(() => [...__sizes]);
  const skinning = (await core(page)).skinning;
  await page.click('[data-key="core.skinning"]'); await coreWhen(page, (s, was) => s.skinning === !was, skinning);
  await page.click('[data-key="page-sound"]');
  await page.locator('[data-key="core.volume"]').fill('40'); await coreWhen(page, s => s.volume === 40);
  await page.click('[data-key="core.sound"]'); await coreWhen(page, s => !s.sound);
  await page.click('[data-key="page-states"]');
  await page.click('[data-key="save.1"]'); await coreWhen(page, s => s.slots[1].exists && s.slot === 1);
  await page.waitForSelector('.ip-slot:has([data-key="save.1"]) img', { timeout: 20000 });
  await page.locator('#imagePanel').screenshot({ path: join(out, 'states.png') });
  await sleep(1500);
  await page.click('[data-key="load.1"]'); await coreWhen(page, s => s.undoLoad);
  await sleep(1000);
  const frames = (await stats(page)).frames ?? 0; await sleep(1000);
  const saved = { resolution: await iniValue(page, 'ppsspp.ini', 'InternalResolution'), skinning: await iniValue(page, 'ppsspp.ini', 'SoftwareSkinning'), volume: await iniValue(page, 'ppsspp.ini', 'GameVolume'), sound: await iniValue(page, 'ppsspp.ini', 'Enable') };
  check(sizes.some(s => /^1[45]\d\dx8/.test(s)), 'no 3x render target appeared: ' + sizes);
  check(saved.resolution === '3' && saved.skinning === (skinning ? 'False' : 'True') && saved.volume === '40' && saved.sound === 'False', 'settings were not written: ' + JSON.stringify(saved));
  check(!glErrors(logs).length, glErrors(logs)[0]);
  await sleep(6000); await page.close();
  const again = await boot(context, server.url, { game: cube, keep: true });
  await sleep(2000); await again.page.keyboard.press('Home');
  const kept = await coreWhen(again.page, s => s.running);
  check(kept.resolution === 3 && kept.volume === 40 && kept.slots[1].exists, 'settings or the saved state did not survive a reload: ' + JSON.stringify({ ...kept, keys: 0 }));
  return { sizes: sizes.filter(s => /^1[45]\d\dx8/.test(s)), saved, frames };
});

await scenario('keys', async context => {
  await context.addInitScript(() => {
    window.__pad = { id: 'Test pad (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: 0, connected: true, mapping: 'standard', timestamp: 1, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
    Object.defineProperty(Navigator.prototype, 'getGamepads', { configurable: true, value: () => [window.__pad, null, null, null] });
    window.__press = (i, on) => { __pad.buttons[i] = { pressed: on, touched: on, value: +on }; __pad.timestamp = performance.now(); };
    addEventListener('load', () => dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: __pad })));
  });
  const { page } = await boot(context, server.url, { game: join(demos, 'controller.elf'), ini });
  await sleep(3000);
  const held = async key => { await page.evaluate(() => document.getElementById('canvas').focus()); await page.keyboard.down(key); await sleep(700); const shot = await picture(page); await page.keyboard.up(key); await sleep(700); return shot; };
  const idle = await picture(page), before = diffPixels(idle, await held('p'), 0);
  await page.keyboard.press('Home'); await page.click('[data-key="page-keys"]');
  await page.waitForSelector('[data-key="bind.16384"]');
  const pads = (await core(page)).keys['16384'].filter(k => k[0] === 'pad');
  await page.click('[data-key="bind.16384"]'); await coreWhen(page, s => s.binding === 16384);
  await page.keyboard.press('Escape'); await coreWhen(page, s => s.binding === 0);
  check(await page.isVisible('#imagePanel'), 'Escape closed the panel instead of cancelling');
  await page.click('[data-key="bind.16384"]'); await coreWhen(page, s => s.binding === 16384);
  await page.keyboard.press('p');
  const state = await coreWhen(page, s => s.binding === 0 && s.keys['16384'].some(k => k[1] === 'kbd.P'));
  await page.locator('#imagePanel').screenshot({ path: join(out, 'keys.png') });
  await page.keyboard.press('Home');
  const after = diffPixels(await picture(page), await held('p'), 0);
  check(before === 0 && after > 0, `the new key does not reach the game: ${before}/${after}`);
  check(JSON.stringify(state.keys['16384'].filter(k => k[0] === 'pad')) === JSON.stringify(pads), 'rebinding a key changed the controller');
  const file = await page.evaluate(() => FS.readFile('/home/web_user/.config/ppsspp/PSP/SYSTEM/controls.ini', { encoding: 'utf8' }).match(/^Cross = (.*)$/m)?.[1]);
  await page.keyboard.press('Home'); await page.click('[data-key="page-keys"]'); await page.click('[data-key="defaultKeys"]');
  await coreWhen(page, s => !s.keys['16384'].some(k => k[1] === 'kbd.P'));
  // Controller: put □ on the standard B button; the keyboard key for □ stays.
  await page.click('[data-key="bind.32768"]'); await coreWhen(page, s => s.binding === 32768);
  await page.evaluate(() => __press(1, true)); await sleep(400); await page.evaluate(() => __press(1, false));
  const pad = (await coreWhen(page, s => s.binding === 0)).keys['32768'];
  check(pad.some(k => k[1].endsWith('.b3')) && pad.some(k => k[1] === 'kbd.A'), 'the controller button was not recorded: ' + JSON.stringify(pad));
  return { before, after, cross: state.keys['16384'], file, pad };
});

await scenario('fallback', async context => {
  const { page } = await boot(context, server.url, { game: join(demos, 'controller.elf'), ini });
  await sleep(4000);
  const original = await picture(page);
  await page.keyboard.press('Home');
  await page.evaluate(() => { PPSSPPImageEffects.SHADERS.cas = 'void main() { broken }'; });
  await page.click('[data-key="cas"]'); await sleep(1500);
  check(await page.isDisabled('[data-key="cas"]'), 'a broken shader stayed selectable');
  check(diffPixels(original, await picture(page), 0) === 0, 'a broken shader changed the picture');
  await toggleEffect(page, 'fxaa');
  check(diffPixels(original, await picture(page), 0) > 0, 'other effects stopped working');
  // One broken effect inside a joined pass is found and left out; the rest join up again.
  await page.evaluate(() => { PPSSPPImageEffects.SHADERS.color = 'broken'; });
  await page.selectOption('[data-key="preset"]', 'glow'); await settle(page);
  const plan = await page.evaluate(() => PPSSPPImagePanel.pipeline.plan.map(pass => pass.name).join());
  check(plan === 'deband+bloom' && await page.isDisabled('[data-key="color"]') && !await page.isDisabled('[data-key="deband"]'), 'wrong passes after a broken effect: ' + plan);
  await page.evaluate(() => { PPSSPPImagePanel.pipeline.render = () => { throw new Error('test'); }; }); await sleep(1000);
  const alert = await page.textContent('#imagePanel [role="alert"]');
  check(diffPixels(original, await picture(page), 0) === 0, 'a runtime failure did not return the original picture');
  return { alert };
});

// Known input, so the filters can be checked against what they should do.
await scenario('shaders', async context => {
  const page = await context.newPage();
  await page.goto(server.url); await page.waitForFunction(() => window.PPSSPPImageEffects);
  const result = await page.evaluate(async () => {
    const { Pipeline, defaults } = PPSSPPImageEffects;
    const W = 512, H = 64, canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: true, stencil: true, preserveDrawingBuffer: true });
    // Left: a gradient with one step every 24 pixels. Right: flat grey with a one-pixel lighter line.
    const input = new Uint8Array(W * H * 4), ideal = x => 40 + x / 24;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = x < 384 ? Math.floor(ideal(x)) : x === 448 ? 180 : 90; input.set([v, v, v, 255], (y * W + x) * 4);
    }
    const upload = gl.createTexture(), source = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, upload); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, input);
    gl.bindFramebuffer(gl.FRAMEBUFFER, source); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, upload, 0);
    const pipeline = new Pipeline(gl), out = {};
    const run = async (id, values) => {
      const settings = defaults(); if (id) Object.assign(settings.fx[id], { on: true }, values);
      pipeline.configure(settings);
      for (let i = 0; i < 200; i++) {
        pipeline.beforeTick();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
        gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        pipeline.afterTick();
        if (id ? pipeline.stats.frames > 2 : !pipeline.redirect) break;
        await new Promise(r => setTimeout(r, 20));
      }
      if (pipeline.failed) throw new Error(pipeline.failed);
      const flat = Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('2d');
      flat.drawImage(canvas, 0, 0);
      const data = flat.getImageData(0, 0, W, H).data;
      return (x, y) => data[(y * W + x) * 4];
    };
    // Error of each column's average against the smooth gradient, away from the ends.
    const banding = px => { let sum = 0; for (let x = 48; x < 336; x++) { let c = 0; for (let y = 0; y < H; y++) c += px(x, y); sum += Math.abs(c / H - ideal(x) + 0.5); } return sum / 288; };
    const plain = await run(null);
    out.bandingBefore = banding(plain);
    const deband = await run('deband', { grain: 0 });
    out.bandingAfter = banding(deband); out.lineAfterDeband = [447, 448, 449].map(x => deband(x, 32));
    const cas = await run('cas', { sharpness: 1, amount: 1 });
    out.lineAfterCas = [440, 447, 448, 449].map(x => cas(x, 32));
    const neutral = await run('color', {});
    out.neutral = [100, 448, 500].every(x => neutral(x, 10) === plain(x, 10));
    const warm = await run('color', { brightness: 1.2 }); out.brighter = warm(500, 10);
    return out;
  });
  check(result.bandingAfter < result.bandingBefore * 0.6, 'deband did not smooth the gradient: ' + JSON.stringify(result));
  check(result.lineAfterDeband.join() === '90,180,90', 'deband damaged a sharp line: ' + result.lineAfterDeband);
  check(result.lineAfterCas[0] === 90 && result.lineAfterCas[1] < 90 && result.lineAfterCas[2] > 180, 'unexpected CAS result: ' + result.lineAfterCas);
  check(result.neutral && Math.abs(result.brighter - 108) <= 1, 'unexpected colour result');
  return result;
});

// ISO games emulate on a worker while GL stays on this thread, as CCC does.
await scenario('iso-cost', async context => {
  const { page, logs } = await boot(context, server.url, { game: cube, ini });
  await sleep(5000);
  const rows = { off: await measure(page, 6) };
  await page.keyboard.press('Home');
  await page.selectOption('[data-key="preset"]', 'glow'); await settle(page);
  await sleep(2000);
  rows.on = await measure(page, 6);
  rows.onPasses = await page.evaluate(() => PPSSPPImagePanel.pipeline.stats);
  await page.screenshot({ path: join(out, 'iso.png') });
  // With the loop paused, changes must still show on the same frame.
  await page.evaluate(() => { (Module.runtimeKeepalivePush || runtimeKeepalivePush)(); Module.pauseMainLoop(); }); await sleep(500);
  const processed = await picture(page, 'paused-on');
  await page.click('[data-key="enabled"]'); await sleep(500);
  await page.evaluate(() => PPSSPPImagePanel.pipeline.afterTick());
  const plain = await picture(page, 'paused-off');
  check(diffPixels(processed, plain, 0) > 1000, 'no change while paused');
  await page.click('[data-key="enabled"]'); await page.evaluate(() => { Module.resumeMainLoop(); (Module.runtimeKeepalivePop || runtimeKeepalivePop)(); }); await settle(page);
  await page.setViewportSize({ width: 1600, height: 900 }); await sleep(2500);
  const size = await page.evaluate(() => { const c = document.getElementById('canvas'), t = PPSSPPImagePanel.pipeline.targets.scene; return [c.width, c.height, t.w, t.h]; });
  check(size[0] === size[2] && size[1] === size[3], 'resize was not followed: ' + size);
  // PPSSPP's own menu must still draw through the effects.
  await page.keyboard.press('Escape'); await settle(page);
  await page.evaluate(() => openNativeMenu()); await sleep(2000);
  writeFileSync(join(out, 'native-menu.png'), await canvasPixels(page));
  check(!glErrors(logs).length, glErrors(logs).join(' | '));
  return { ...rows, size };
});

writeFileSync(join(out, 'results.json'), JSON.stringify(report, null, 2));
console.log('Results:', out);
server.stop();
process.exit(failures ? 1 : 0);
