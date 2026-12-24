import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../../wasm-page/public/ppsspp-runtime.js', import.meta.url), 'utf8');
const shim = source.slice(source.indexOf('function makeScriptProcessorShim'), source.indexOf('async function installScriptProcessorPolyfill'));

// Drive the actual pump with a deterministic audio clock and ring read position.
async function setup({ worker = true, mixer = true, query = true, size = 2048, rate = 48000 } = {}) {
  let ctrl, pump, connectedFill, depth = 0;
  const audioDebug = { callbacks: 0, nonsilent: 0, deferredPulls: 0 };
  const Module = { hdDiscWorker: worker };
  if (query) Module._hdMixerReadyMs = () => depth;
  const ctx = {
    currentTime: 1, sampleRate: rate, state: 'running',
    createBuffer: (_, n) => ({ getChannelData: () => new Float32Array(n) }),
    createGain: () => ({ gain: {}, connect() {} }),
  };
  const create = vm.runInNewContext('(' + shim + ')', {
    window: { Module }, audioDebug, log() {}, ensureSpShimModule: () => true,
    setInterval(fn) { pump = fn; return 1; },
    AudioWorkletNode: class {
      constructor(_, name, options) { ctrl = new Int32Array(options.processorOptions.sab, 0, 8); }
      connect() { connectedFill = ctrl[0]; }
    },
  });
  const node = create(ctx, size, 0, 2);
  node.onaudioprocess = () => { if (mixer) audioDebug.mixerQueuedMs = depth; };
  node.connect({});
  await new Promise(resolve => setImmediate(resolve));
  const pending = () => (ctrl[0] - ctrl[1] + 32768) % 32768;
  return { audioDebug, connectedFill, pending, tick(frames, ms) {
    assert.ok(frames <= pending());
    depth = ms;
    ctx.currentTime += frames / ctx.sampleRate;
    ctrl[1] = (ctrl[1] + frames) % 32768;
    pump();
  } };
}

test('wait for mixer supply only while there is adequate ring audio', async () => {
  const { audioDebug, connectedFill, tick } = await setup();
  assert.equal(connectedFill, 2048);
  assert.equal(audioDebug.callbacks, 1);
  tick(0, 70);
  assert.equal(audioDebug.callbacks, 2);
  tick(2048, 20);
  assert.equal(audioDebug.callbacks, 2);
  tick(1664, 20);
  assert.equal(audioDebug.callbacks, 3);
});

test('classic, standalone and older cores still supply audio without the depth query', async () => {
  for (const options of [{ mixer: false }, { worker: false }, { query: false }]) {
    const { audioDebug } = await setup(options);
    assert.equal(audioDebug.callbacks, 2);
  }
});

test('sustained backlog trims gradually and low supply cancels trim', async () => {
  const { tick, audioDebug, pending } = await setup();
  tick(0, 170);
  for (let i = 0; i < 100; i++) {
    tick(2048, 170);
    assert.ok(audioDebug.queueTrim >= 0 && audioDebug.queueTrim <= 0.005);
  }
  assert.ok(audioDebug.queueTrim > 0.004);
  tick(pending(), 0);
  tick(pending(), 0);
  assert.equal(audioDebug.queueTrim, 0);
});

test('1024 samples at 44.1 kHz can resume after a deferred pull', async () => {
  const { audioDebug, tick, pending } = await setup({ size: 1024, rate: 44100 });
  assert.equal(pending(), 1024);
  tick(0, 30);
  assert.equal(pending(), 1024);
  tick(0, 50);
  assert.ok(pending() >= 2048);
  assert.ok(audioDebug.deferredPulls > 0);
  assert.equal(audioDebug.softwareQueuedMs, 50 + audioDebug.ringQueuedMs);
});

test('the core thread supplies disc games from wasm memory', async () => {
  const memory = new SharedArrayBuffer(4096 + 64 + 32768 * 8), ring = 4096, calls = [];
  const ctrl = new Int32Array(memory, ring, 16);
  const audioDebug = { callbacks: 0, nonsilent: 0 };
  let options, publish;
  const create = vm.runInNewContext('(' + shim + ')', {
    window: { wasmMemory: { buffer: memory }, Module: { hdDiscWorker: true, _hdAudioRing: () => ring,
      _hdAudioStart(...args) { calls.push(args); ctrl[13]++; }, _hdAudioStop() { calls.push('stop'); } } },
    audioDebug, log() {}, ensureSpShimModule: () => true, clearInterval() {}, setInterval(fn) { publish = fn; return 1; },
    AudioWorkletNode: class { constructor(_, name, o) { options = o.processorOptions; } connect() {} disconnect() {} },
  });
  const node = create({ sampleRate: 48000, currentTime: 1, state: 'running',
    createBuffer: (_, n) => ({ getChannelData: () => new Float32Array(n) }), createGain: () => ({ gain: {}, connect() {}, disconnect() {} }) }, 2048, 0, 2);
  node.onaudioprocess = () => assert.fail('the page must not mix as well');
  node.connect({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [[2048, 48000]]);
  assert.deepEqual([options.sab, options.ring, options.session], [memory, ring, 1]);
  ctrl.set([3, 9, 2, 5000, 72562, 29333, 4, 1, 800], 4);
  publish();
  assert.deepEqual([audioDebug.underruns, audioDebug.callbacks, audioDebug.queueTrim, audioDebug.mixerUnderruns], [3, 9, 0.005, 4]);
  assert.equal(audioDebug.softwareQueuedMs, 72.562 + 29.333);
  node.disconnect();
  assert.equal(calls.at(-1), 'stop');
});

test('worklet reads the shared ring, counts gaps and retires with its session', () => {
  const worklet = source.match(/const SP_SHIM_WORKLET = `([^]*?)`;/)[1];
  let Processor;
  vm.runInNewContext(worklet, { AudioWorkletProcessor: class {}, registerProcessor(_, c) { Processor = c; }, Atomics, Int32Array, Float32Array, Math });
  const sab = new SharedArrayBuffer(64 + 64 + 32768 * 8), ctrl = new Int32Array(sab, 64, 16);
  ctrl[13] = 7;
  new Float32Array(sab, 128).fill(0.5, 0, 200 * 2);
  ctrl[0] = 200;
  const shared = new Processor({ processorOptions: { sab, ring: 64, session: 7, cap: 32768, channels: 2 } });
  const block = () => [[new Float32Array(128), new Float32Array(128)]];
  const out = block();
  assert.equal(shared.process([], out), true);
  assert.deepEqual([out[0][0][0], out[0][1][127], ctrl[1], ctrl[4]], [0.5, 0.5, 128, 0]);
  shared.process([], block());
  assert.deepEqual([ctrl[1], ctrl[4]], [200, 1]);
  ctrl[13]++;
  assert.equal(shared.process([], block()), false);
});
