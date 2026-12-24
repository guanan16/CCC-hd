#!/usr/bin/env node
// Phase 1 baseline: drives the real WASM build in a real browser with homebrew.
// Usage: node run.mjs [--only a,b] [--large] [--soak MINUTES]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { boot, canvasPixels, emulatorLogs, launch, measure, memory, root, sleep, startServer, stats } from './lib.mjs';
import { countPixels, diffPixels, solidDxt1, solidPng } from './images.mjs';

const argv = process.argv.slice(2);
const option = name => { const i = argv.indexOf('--' + name); return i < 0 ? null : argv[i + 1]; };
const only = option('only')?.split(',');
const soakMinutes = Number(option('soak') || 0);
const demos = [join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(existsSync);
if (!demos) throw new Error('No homebrew test programs found');
const work = mkdtempSync(join(tmpdir(), 'ppsspp-fixtures-'));
const out = join(root, 'artifacts/baseline', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(out, { recursive: true });
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const fixture = (demo, name, ...extra) => {
  const target = join(work, name);
  execFileSync(python, [join(root, 'tests/baseline/fixtures.py'), join(demos, demo), target, ...extra]);
  return target;
};
const cube = fixture('cube.pbp', 'cube.iso', '--id', 'TEST00002', '--cso', join(work, 'cube.cso'));
const hidden = { Graphics: { iShowStatusFlags: '0' } };
const graphics = extra => ({ Graphics: { iShowStatusFlags: '0', FrameSkip: '0', ...extra } });
const report = { date: new Date().toISOString(), host: { os: `${platform()} ${release()}`, cpu: cpus()[0].model, threads: cpus().length, ramGB: Math.round(totalmem() / 2 ** 30) }, results: {} };
const server = await startServer(Number(process.env.PORT || 8391));
let failures = 0;

// Each scenario gets its own browser profile, so storage never leaks across.
async function scenario(name, fn, limitSeconds = 180) {
  if (only && !only.includes(name)) return;
  const browser = await launch();
  const entry = report.results[name] = { ok: false };
  const run = async options => {
    const session = await boot(browser.context, server.url, options);
    session.shot = async label => { const png = await canvasPixels(session.page); writeFileSync(join(out, `${name}${label ? '-' + label : ''}.png`), png); return png; };
    return session;
  };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  try {
    // A hung main thread never answers evaluate(), so enforce a limit from outside.
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer after ${limitSeconds} s: the page main thread is probably hung`)), limitSeconds * 1000); });
    try { Object.assign(entry, await Promise.race([fn({ run, check, context: browser.context }), limit]), { ok: true }); }
    finally { clearTimeout(timer); }
  } catch (error) {
    entry.error = error.message; failures++;
  } finally { await Promise.race([browser.close().catch(() => {}), sleep(5000)]); }
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(entry)}`);
}

// Errors that are not evidence of a broken emulator.
const relevant = errors => errors.filter(e => !/favicon|status of 404/.test(e));

await scenario('environment', async ({ run, check }) => {
  const { page, errors } = await run({ ini: hidden });
  const env = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2'), dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      browser: navigator.userAgent, crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer,
      wasmMemoryIsShared: window.wasmMemory ? wasmMemory.buffer instanceof SharedArrayBuffer : 'N/A',
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), maxSamples: gl.getParameter(gl.MAX_SAMPLES),
      extensions: gl.getSupportedExtensions(), webgpu: !!navigator.gpu,
      pthreads: typeof PThread !== 'undefined' && PThread.unusedWorkers ? { idle: PThread.unusedWorkers.length, running: PThread.runningWorkers?.length } : 'N/A',
    };
  });
  report.environment = env;
  check(env.crossOriginIsolated && env.sharedArrayBuffer === 'function', 'not cross-origin isolated');
  check(env.wasmMemoryIsShared !== false, 'WASM memory is not shared');
  check(!relevant(errors).length, 'console errors: ' + relevant(errors).join(' | '));
  return { wasmMemoryIsShared: env.wasmMemoryIsShared, pthreads: env.pthreads, renderer: env.renderer, maxTextureSize: env.maxTextureSize, maxSamples: env.maxSamples };
});

// Replay a late worker wake after SDL has already serviced the sync.
// Use the callback from the actual Emscripten build, including its pause guard.
if (only?.includes('readback-wake')) await scenario('readback-wake', async ({ run, check }) => {
  const { page, errors } = await run({ game: cube, ini: {
    ...graphics({ InternalResolution: 16 }), PostShaderList: { PostShader1: 'FXAA' },
  } });
  await sleep(4000);
  const calls = await page.evaluate(async () => {
    const wake = Object.values(ASM_CONSTS).find(fn => String(fn).includes('_hdDrainReadback'));
    if (!wake || !Module.hdDiscWorker || !MainLoop.scheduler) throw Error('Missing threaded wake path');
    const drain = Module._hdDrainReadback, scheduler = MainLoop.scheduler, calls = [];
    MainLoop.preMainLoop.push(() => { calls.push('pre'); });
    MainLoop.postMainLoop.push(() => { calls.push('post'); });
    Module._hdDrainReadback = () => { calls.push('drain'); drain(); };
    try {
      wake();
      calls.push('return');
      await Promise.resolve();
      MainLoop.scheduler = null;
      wake();
      await Promise.resolve();
      MainLoop.scheduler = scheduler;
      Module.hdDiscWorker = false;
      wake();
      await Promise.resolve();
    } finally {
      Module.hdDiscWorker = true;
      MainLoop.scheduler = scheduler;
      Module._hdDrainReadback = drain;
      MainLoop.preMainLoop.pop();
      MainLoop.postMainLoop.pop();
    }
    return calls;
  });
  const s = await stats(page);
  check(calls.join() === 'return,pre,drain,post', 'unexpected wake order: ' + calls);
  check(s.fboSizes['7680x4352'] && !s.contextLost && !s.linkFailures, '16x or shader failure');
  check(!relevant(errors).length, 'browser errors: ' + relevant(errors).join(' | '));
  return { calls };
});

if (only?.includes('worker-profile')) await scenario('worker-profile', async ({ run, check }) => {
  const { capture } = await import('./worker-profile.mjs');
  const game = fixture('polyphonic.elf', 'worker.iso', '--id', 'TEST00003');
  const { page, errors } = await run({ game, ini: graphics({ InternalResolution: 16 }) });
  await sleep(5000);
  const report = await capture(page);
  writeFileSync(join(out, 'worker.json'), JSON.stringify(report));
  const { frames, audioDelta } = report.summary;
  check(report.before.worker && report.after.worker, 'disc worker not active');
  check(report.summary.visible, 'tab hidden during sampling');
  check(report.summary.threads.length > 0, 'missing IR worker samples, link with --profiling-funcs');
  check(report.summary.queueMs.samples > 0 && audioDelta.mixerUnderruns !== null, 'missing mixer diagnostics');
  check(frames.presentsPerSecond > 0 && audioDelta.callbacks > 0, 'presentation or audio stopped');
  check(!report.after.lost && !relevant(errors).length, 'context loss or browser error');
  return report.summary;
});

await scenario('homebrew-iso', async ({ run, check }) => {
  const { page, errors, shot, bootMs } = await run({ game: cube, ini: hidden });
  await sleep(4000);
  const first = await shot('a'), result = await measure(page, 10), second = await shot('b');
  check(diffPixels(first, second) > 1000, 'the cube is not animating');
  check((await stats(page)).linkFailures === 0, 'shader link failure');
  check(!relevant(errors).length, 'console errors: ' + relevant(errors).join(' | '));
  return { bootMs, ...result, pageMemoryMB: await memory(page) };
});

await scenario('homebrew-cso', async ({ run, check }) => {
  const { page, shot } = await run({ game: join(work, 'cube.cso'), ini: hidden });
  await sleep(4000);
  const a = await shot('a'); await sleep(1000);
  check(diffPixels(a, await shot('b')) > 1000, 'the cube is not animating');
  return measure(page, 3);
});

await scenario('audio', async ({ run, check }) => {
  const { page } = await run({ game: join(demos, 'polyphonic.elf'), ini: hidden });
  await sleep(5000);
  const s = await stats(page);
  const audio = await page.evaluate(() => ({ ...audioDebug }));
  check(s.audioPeak > 0.001, 'output stayed silent, peak ' + s.audioPeak);
  return { peak: +s.audioPeak.toFixed(4), underruns: audio.underruns ?? 'N/A', mixerUnderruns: audio.mixerUnderruns, mixerOverruns: audio.mixerOverruns, note: 'signal reaches AudioDestinationNode; audible quality was not judged' };
});

// Exercise the threaded disc path without a commercial game or player save.
await scenario('audio-disc', async ({ run, check }) => {
  const game = fixture('polyphonic.elf', 'polyphonic.iso', '--id', 'TEST00003');
  const { page, errors } = await run({ game, ini: hidden });
  await sleep(5000);
  const audio = await page.evaluate(() => ({ ...audioDebug }));
  check((await stats(page)).audioPeak > 0.001, 'disc output stayed silent');
  const { softwareQueuedMs, mixerQueuedMs, ringQueuedMs, queueTrim } = audio;
  check(Number.isFinite(softwareQueuedMs) && softwareQueuedMs === mixerQueuedMs + ringQueuedMs,
    'missing or inconsistent pre-transfer queue measurements');
  check(queueTrim >= 0 && queueTrim <= 0.005, 'audio correction outside safe range');
  check(!relevant(errors).length, 'console errors: ' + relevant(errors).join(' | '));
  return { softwareQueuedMs, mixerQueuedMs, ringQueuedMs, queueTrim };
});

// Opt in with --only audio-jitter,audio-jitter-disc. Stall only the isolated Homebrew tab.
for (const name of ['audio-jitter', 'audio-jitter-disc']) if (only?.includes(name)) await scenario(name, async ({ run, check }) => {
  const game = name === 'audio-jitter' ? join(demos, 'polyphonic.elf') : fixture('polyphonic.elf', 'jitter.iso', '--id', 'TEST00003');
  const { page, errors } = await run({ game, ini: hidden });
  await sleep(5000);
  const sample = () => page.evaluate(() => ({ underruns: audioDebug.underruns, mixerUnderruns: audioDebug.mixerUnderruns, mixerOverruns: audioDebug.mixerOverruns, callbacks: audioDebug.callbacks, nonsilent: audioDebug.nonsilent }));
  const before = await sample(), samples = [];
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => {
      const start = performance.now();
      while (performance.now() - start < 120) { /* simulate a long render task */ }
    });
    await sleep(4000);
    samples.push(await sample());
  }
  const last = samples.at(-1);
  check(!relevant(errors).length && last.nonsilent > before.nonsilent, 'audio stopped or browser error');
  const extraUnderruns = last.underruns - before.underruns;
  if (name === 'audio-jitter-disc') check(extraUnderruns === 0, 'a busy page starved the output: ' + extraUnderruns);
  return { before, samples, extraUnderruns };
});

await scenario('menu-preview', async ({ run, check }) => {
  const { page, errors } = await run({ game: cube, ini: graphics({}) });
  await page.evaluate(() => {
    window.reads = 0;
    const read = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) { if (args[2] === 320 && args[3] === 180) window.reads++; return read.apply(this, args); };
  });
  await sleep(5000);
  const playing = await page.evaluate(() => window.reads);
  const opened = await page.evaluate(async () => {
    setPanelOpen(true);
    await new Promise(resolve => setTimeout(resolve, 500));
    const preview = document.getElementById('sessionPreview'), at = window.reads;
    const pixels = preview.getContext('2d').getImageData(0, 0, 319, 180).data;
    let lit = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 36) lit++;
    return { reads: at, shown: !preview.hidden, lit };
  });
  check(playing === 0, 'the page read frames back during play: ' + playing);
  check(opened.reads === 1 && opened.shown && opened.lit > 700, 'no menu preview: ' + JSON.stringify(opened));
  check(!relevant(errors).length, 'console errors: ' + relevant(errors).join(' | '));
  return { playing, ...opened };
});

await scenario('keyboard', async ({ run, check }) => {
  const { page, shot } = await run({ game: join(demos, 'controller.elf'), ini: hidden });
  await sleep(4000);
  await page.locator('#canvas').focus();
  const before = await shot('idle');
  await page.keyboard.down('ArrowUp'); await page.keyboard.down('z'); await sleep(700);
  const during = await shot('pressed');
  await page.keyboard.up('ArrowUp'); await page.keyboard.up('z');
  const changed = diffPixels(before, during);
  check(changed > 50, 'the program did not react to the keyboard');
  return { changedPixels: changed };
});

await scenario('internal-resolution', async ({ run, check }) => {
  const rows = {};
  for (const scale of [1, 2, 4, 6, 8, 10]) {
    const { page, shot } = await run({ game: cube, ini: graphics({ InternalResolution: scale }) });
    await sleep(3000);
    const m = await measure(page, 5), s = await stats(page), want = `${480 * scale}x${272 * scale}`;
    await shot(scale + 'x');
    rows[scale + 'x'] = { target: want, allocated: !!s.fboSizes[want], presentsPerSecond: m.presentsPerSecond, frameIntervalMs: m.frameIntervalMs };
    await page.close();
  }
  check(Object.values(rows).every(r => r.allocated), 'a scale was not allocated: ' + JSON.stringify(rows));
  return { rows };
});

await scenario('postshader', async ({ run, check }) => {
  const shots = {}, rows = {}, compiled = [];
  for (const [label, names] of Object.entries({ none: [], fxaa: ['FXAA'], sharpen: ['Sharpen'], chain: ['FXAA', 'Sharpen', 'Vignette'] })) {
    // sprite/controller output is static, so differences come from the shaders.
    const { page, shot } = await run({
      game: join(demos, 'controller.elf'),
      ini: { ...graphics({ InternalResolution: 4 }), PostShaderList: Object.fromEntries(names.map((n, i) => ['PostShader' + (i + 1), n])) },
    });
    await sleep(4000);
    const m = await measure(page, 3), s = await stats(page);
    shots[label] = await shot(label);
    rows[label] = { drawsPerFrame: m.drawsPerFrame, readPixels: m.readPixels, linkFailures: s.linkFailures, changedVsNone: diffPixels(shots.none, shots[label], 3) };
    await page.close();
  }
  // Every bundled single-pass shader must at least compile and keep presenting.
  for (const name of ['CRT', 'Natural', 'Bloom', 'Scanlines', 'Cartoon', '4xHqGLSL', 'AAColor', 'UpscaleSpline36', '5xBR-lv2', 'VideoSmoothingAA', 'SSAA(Gauss)', 'ColorCorrection', 'FSR-EASU', 'FSR-RCAS']) {
    const { page } = await run({ game: cube, ini: { ...graphics({ InternalResolution: 1 }), PostShaderList: { PostShader1: name } } });
    await sleep(1500);
    const m = await measure(page, 1.5), s = await stats(page);
    check(m.presentsPerSecond > 0 && s.linkFailures === 0, `${name} did not run`);
    compiled.push(name);
    await page.close();
  }
  check(rows.fxaa.changedVsNone > 0 && rows.sharpen.changedVsNone > 0 && rows.chain.changedVsNone > 1000, 'a shader had no effect: ' + JSON.stringify(rows));
  check(Object.values(rows).every(r => r.readPixels === 0 && r.linkFailures === 0), 'readback or link failure: ' + JSON.stringify(rows));
  return { rows, compiled };
}, 400);

await scenario('texture-replacement', async ({ run, check }) => {
  const magenta = (r, g, b) => r > 180 && g < 90 && b > 180;
  let s = await run({ game: cube, ini: graphics({ SaveNewTextures: 'True', ReplaceTextures: 'True' }) });
  await sleep(5000);
  const names = await s.page.evaluate(() => {
    const found = [], walk = dir => { for (const n of FS.readdir(dir)) { if (n === '.' || n === '..') continue; const p = dir + '/' + n; FS.isDir(FS.stat(p).mode) ? walk(p) : found.push(p); } };
    try { walk('/home/web_user/.config/ppsspp/PSP/TEXTURES'); } catch { /* nothing dumped */ }
    return found;
  });
  const before = countPixels(await s.shot('original'), magenta);
  await s.page.close();
  const hashes = [...new Set(names.map(n => n.match(/([0-9a-f]{24})\.png$/i)?.[1]).filter(Boolean))];
  check(hashes.length, 'no texture was dumped: ' + names.join(', '));
  const formats = {};
  for (const [ext, data] of [['png', solidPng(256, 256, [255, 0, 255, 255])], ['dds', solidDxt1(256, 256, 0xF81F)]]) {
    const ini = '[options]\nversion = 1\nhash = quick\n[hashes]\n' + hashes.map(h => `${h} = tex/solid.${ext}`).join('\n') + '\n';
    s = await run({ game: cube, gameId: 'TEST00002', textures: { 'textures.ini': Buffer.from(ini), [`tex/solid.${ext}`]: data }, ini: { ...graphics({}), Log: { TexReplacementEnabled: 'True', TexReplacementLevel: 4 } } });
    await sleep(5000);
    const pixels = countPixels(await s.shot(ext), magenta);
    const warnings = (await emulatorLogs(s.page)).filter(l => /format not supported|formats not supported/.test(l)).slice(0, 2);
    formats[ext] = { replaced: pixels > 5000, magentaPixels: pixels, compressedUploads: (await stats(s.page)).compressedUploads, warnings };
    await s.page.close();
  }
  check(formats.png.replaced && before < 100, 'PNG replacement did not show: ' + JSON.stringify(formats));
  return { dumped: hashes.length, formats };
});

await scenario('persistence', async ({ run, check }) => {
  let s = await run({ game: cube, ini: hidden });
  await sleep(3000);
  await s.page.evaluate(async () => {
    FS.mkdirTree('/home/web_user/.config/ppsspp/PSP/SAVEDATA/TEST00002DATA');
    FS.writeFile('/home/web_user/.config/ppsspp/PSP/SAVEDATA/TEST00002DATA/DATA.BIN', new Uint8Array([1, 2, 3, 250]));
    await persistFiles(FS, 'test');
  });
  await s.page.close();
  s = await run({ keep: true });
  const data = await s.page.evaluate(() => [...FS.readFile('/home/web_user/.config/ppsspp/PSP/SAVEDATA/TEST00002DATA/DATA.BIN')]);
  check(data.join() === '1,2,3,250', 'save did not survive: ' + data);
  return { survivedReload: true, note: 'synthetic SAVEDATA file; no real game save was tested' };
});

if (argv.includes('--large')) await scenario('large-iso', async ({ run, check }) => {
  const big = fixture('cube.pbp', 'large.iso', '--id', 'TEST00003', '--filler-mb', option('large-mb') || '1700');
  const { page, shot, bootMs } = await run({ game: big, ini: hidden, timeout: 300000 });
  await sleep(5000);
  const a = await shot('a'); await sleep(1000);
  check(diffPixels(a, await shot('b')) > 1000, 'the cube is not animating');
  const mount = (await emulatorLogs(page)).filter(l => /mounted/i.test(l)).slice(-1)[0];
  return { bootMs, mount, ...await measure(page, 5), pageMemoryMB: await memory(page) };
}, 600);

if (soakMinutes) await scenario('soak', async ({ run, check }) => {
  const { page, errors } = await run({ game: cube, ini: hidden });
  await sleep(5000);
  const samples = [];
  for (let i = 0; i <= soakMinutes; i++) {
    const m = await measure(page, 10);
    samples.push({ minute: i, presentsPerSecond: m.presentsPerSecond, p99: m.frameIntervalMs.p99, wasmHeapMB: m.wasmHeapMB, jsHeapMB: await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 'N/A') });
    if (i < soakMinutes) await sleep(50000);
  }
  check(!relevant(errors).length, 'console errors: ' + relevant(errors).join(' | '));
  return { samples };
}, soakMinutes * 60 + 180);

server.stop();
report.failures = failures;
writeFileSync(join(out, 'results.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`${failures ? failures + ' failed' : 'All passed'}. Results: ${out}`);
process.exit(failures ? 1 : 0);
