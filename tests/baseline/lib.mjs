// Shared helpers: local server, browser launch, PPSSPP boot and measurements.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

export const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const MEMSTICK = '/home/web_user/.config/ppsspp';

export async function startServer(port) {
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const child = spawn(python, ['-u', 'scripts/hd/serve.py', '--bind', '127.0.0.1', '--port', String(port), ...(process.env.WASM_ROOT ? ['--wasm-root', process.env.WASM_ROOT] : [])], { cwd: root, stdio: 'ignore' });
  let exited = false;
  child.once('exit', () => { exited = true; });
  child.once('error', () => { exited = true; });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error('The local server exited; check the Python installation and that the port is free');
    try { if ((await fetch(url)).ok) return { url, stop: () => child.kill() }; } catch { /* not up yet */ }
    await sleep(100);
  }
  child.kill();
  throw new Error('Server did not start');
}

// Runs before page scripts. Counts WebGL work without changing any result.
function instrument() {
  const stats = window.__stats = {
    contextLost: false, draws: 0, presents: 0, readPixels: 0, readPixelsBytes: 0, readSizes: {}, getBufferSubData: 0, compressedUploads: 0,
    programs: 0, linkFailures: 0, fboSizes: {}, loops: [], audioPeak: 0,
  };
  window.addEventListener('webglcontextlost', () => { stats.contextLost = true; }, true);
  const P = WebGL2RenderingContext.prototype;
  let drawFb = null, drewToScreen = false;
  const texSize = new WeakMap(), bound = {};
  const wrap = (name, before, after) => {
    const original = P[name];
    P[name] = function (...args) {
      before?.call(this, args);
      const result = original.apply(this, args);
      after?.call(this, args, result);
      return result;
    };
  };
  wrap('bindFramebuffer', ([target, fb]) => { if (target !== 0x8CA8) drawFb = fb; });
  wrap('bindTexture', ([target, tex]) => { bound[target] = tex; });
  wrap('texImage2D', args => { if (args.length >= 9 && args[1] === 0 && bound[args[0]]) texSize.set(bound[args[0]], args[3] + 'x' + args[4]); });
  wrap('texStorage2D', args => { if (bound[args[0]]) texSize.set(bound[args[0]], args[3] + 'x' + args[4]); });
  wrap('framebufferTexture2D', ([, attachment, , tex]) => {
    if (attachment === 0x8CE0 && tex) { const s = texSize.get(tex) || 'unknown'; stats.fboSizes[s] = (stats.fboSizes[s] || 0) + 1; }
  });
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'])
    wrap(name, () => { stats.draws++; if (!drawFb) drewToScreen = true; });
  wrap('readPixels', args => {
    const size = args[2] + 'x' + args[3];
    stats.readSizes[size] = (stats.readSizes[size] || 0) + 1;
    stats.readPixels++;
    stats.readPixelsBytes += args[2] * args[3] * 4;
  });
  wrap('getBufferSubData', () => { stats.getBufferSubData++; });
  wrap('compressedTexImage2D', () => { stats.compressedUploads++; });
  wrap('compressedTexSubImage2D', () => { stats.compressedUploads++; });
  wrap('getProgramParameter', null, ([, pname], result) => {
    if (pname === 0x8B82) { stats.programs++; if (!result) stats.linkFailures++; }
  });
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode && !window.__analyser) {
      const analyser = window.__analyser = this.context.createAnalyser();
      analyser.fftSize = 2048;
      connect.call(this, analyser);
      const samples = new Float32Array(2048);
      setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        for (const v of samples) stats.audioPeak = Math.max(stats.audioPeak, Math.abs(v));
      }, 40);
    }
    return connect.call(this, dest, ...rest);
  };
  // Called by the emulator loop hooks once the runtime is up.
  window.__hookLoop = () => {
    const loop = window.MainLoop;
    if (!loop || window.__hooked) return !!window.__hooked;
    let t0 = 0, last = 0;
    const add = (key, fn) => {
      const old = loop[key];
      if (Array.isArray(old)) old.push(fn);
      else return false;
      return true;
    };
    window.__hooked = add('preMainLoop', () => { t0 = performance.now(); drewToScreen = false; })
      && add('postMainLoop', () => {
        const now = performance.now();
        if (drewToScreen) {
          stats.presents++;
          if (last) stats.loops.push([now - t0, now - last]);
          last = now;
        }
      });
    return window.__hooked;
  };
}

export async function launch({ headless = process.env.HEADED !== '1' } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'ppsspp-web-hd-'));
  const executablePath = process.env.BROWSER_PATH || undefined;
  if (executablePath && !existsSync(executablePath)) throw new Error('BROWSER_PATH does not exist: ' + executablePath);
  const args = ['--autoplay-policy=no-user-gesture-required', ...(process.env.BROWSER_ARGS || '').split(' ').filter(Boolean)];
  const context = await chromium.launchPersistentContext(profile, {
    headless, executablePath, channel: executablePath ? undefined : process.env.BROWSER_CHANNEL || 'chrome',
    viewport: { width: 1280, height: 720 }, args,
  });
  await context.addInitScript(instrument);
  return { context, async close() { await context.close(); await rm(profile, { recursive: true, force: true }).catch(() => {}); } };
}

// ini: { Section: { Key: value } }, files: { 'PSP/...': Buffer }, textures: { name: Buffer } installed for `gameId`.
export async function boot(context, url, { game, ini = {}, files = {}, textures, gameId, timeout = 120000, keep = false } = {}) {
  const page = await context.newPage();
  const errors = [], logs = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { logs.push(m.text()); if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.crossOriginIsolated && typeof start === 'function', null, { timeout: 30000 });
  await page.waitForTimeout(500);
  if (!keep) await page.evaluate(() => opfsClearAll());
  const text = Object.entries({ General: { FirstRun: 'False' }, ...ini })
    .map(([s, kv]) => `[${s}]\n` + Object.entries(kv).map(([k, v]) => `${k} = ${v}`).join('\n')).join('\n') + '\n';
  if (!keep) files = { 'PSP/SYSTEM/ppsspp.ini': Buffer.from(text), ...files };
  for (const [name, data] of Object.entries(files)) {
    await page.evaluate(([path, b64]) => opfsPut(path, base64ToBytes(b64)), [`${MEMSTICK}/${name}`, Buffer.from(data).toString('base64')]);
  }
  if (textures) {
    await page.evaluate(async ([id, list]) => {
      const plan = PPSSPPTextures.prepare(list.map(([name, b64]) => ({ name, data: base64ToBytes(b64) })), id);
      await textureOperation(root => PPSSPPTextures.install(root, plan));
    }, [gameId, Object.entries(textures).map(([n, d]) => [n, d.toString('base64')])]);
  }
  if (game) {
    // Same code path as picking a file: assign selectedGame, then launch.
    await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'testGame'; document.body.append(i); });
    await page.setInputFiles('#testGame', game);
    await page.evaluate(() => { selectedGame = document.getElementById('testGame').files[0]; });
  }
  const t0 = Date.now();
  await page.evaluate(() => { start(); });
  await page.waitForFunction(() => runtimeReady || runtimeFailed, null, { timeout });
  const bootMs = Date.now() - t0;
  const status = await page.evaluate(() => ({ failed: runtimeFailed, status: statusEl?.textContent }));
  if (status.failed) throw new Error('Runtime failed: ' + status.status);
  await page.waitForFunction(() => window.__hookLoop(), null, { timeout: 10000 });
  return { page, errors, logs, bootMs };
}

const pct = (sorted, p) => sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(2) : null;

// Samples `seconds` of play. Presents = loop iterations that drew to the canvas.
export async function measure(page, seconds = 5) {
  await page.evaluate(() => {
    const s = window.__stats;
    Object.assign(s, { draws: 0, presents: 0, readPixels: 0, readPixelsBytes: 0, readSizes: {}, getBufferSubData: 0, loops: [] });
    s.start = performance.now();
  });
  await sleep(seconds * 1000);
  const raw = await page.evaluate(() => {
    const s = window.__stats, c = document.getElementById('canvas');
    return { ...s, elapsed: performance.now() - s.start, canvas: c.width + 'x' + c.height, wasmHeap: window.wasmMemory?.buffer.byteLength ?? window.HEAPU8?.byteLength ?? null };
  });
  const cpu = raw.loops.map(l => l[0]).sort((a, b) => a - b), gap = raw.loops.map(l => l[1]).sort((a, b) => a - b);
  const mean = a => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : null;
  return {
    presentsPerSecond: +(raw.presents * 1000 / raw.elapsed).toFixed(1),
    frameIntervalMs: { avg: mean(gap), p95: pct(gap, 0.95), p99: pct(gap, 0.99) },
    mainThreadLoopMs: { avg: mean(cpu), p95: pct(cpu, 0.95), p99: pct(cpu, 0.99) },
    drawsPerFrame: raw.presents ? +(raw.draws / raw.presents).toFixed(1) : null,
    readPixels: raw.readPixels, readSizes: raw.readSizes, readPixelsBytes: raw.readPixelsBytes, getBufferSubData: raw.getBufferSubData,
    canvas: raw.canvas, wasmHeapMB: raw.wasmHeap ? raw.wasmHeap / 1048576 : 'N/A',
  };
}

export async function memory(page) {
  const bytes = await page.evaluate(async () => {
    try { return (await performance.measureUserAgentSpecificMemory()).bytes; } catch { return null; }
  });
  return bytes === null ? 'N/A' : Math.round(bytes / 1048576);
}

export const emulatorLogs = page => page.evaluate(() => [...logLines, ...pendingLines].map(l => l.raw));
export const stats = page => page.evaluate(() => { const { loops, ...s } = window.__stats; return s; });

export async function canvasPixels(page) {
  // The page keeps preserveDrawingBuffer on, so an element screenshot is stable.
  return page.locator('#canvas').screenshot();
}
