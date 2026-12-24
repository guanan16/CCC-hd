import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { webcrypto } from 'node:crypto';

const context = vm.createContext({ Uint8Array, TextDecoder, TextEncoder, DataView, Blob, crypto: webcrypto, Date });
vm.runInContext(readFileSync(new URL('../public/save-backups.js', import.meta.url), 'utf8'), context);
const saves = context.PPSSPPSaves;
const missing = () => Object.assign(new Error('Missing'), { name: 'NotFoundError' });
const quota = () => Object.assign(new Error('Full'), { name: 'QuotaExceededError' });

// OPFS writes become visible only at close, matching createWritable's commit contract.
class Directory {
  kind = 'directory';
  children = new Map();
  constructor(control = {}) { this.control = control; }
  async getDirectoryHandle(name, { create = false } = {}) {
    if (!this.children.has(name) && create) this.children.set(name, new Directory(this.control));
    const found = this.children.get(name);
    if (!found) throw missing();
    return found;
  }
  async getFileHandle(name, { create = false } = {}) {
    if (!this.children.has(name)) {
      if (!create) throw missing();
      const { control } = this;
      this.children.set(name, {
        kind: 'file', blob: new Blob([]),
        async getFile() { return this.blob; },
        async createWritable() {
          let staged;
          return { write: async data => { staged = new Blob([data]); }, close: async () => { if (control.fail?.(name, staged)) throw quota(); this.blob = staged; }, abort: async () => {} };
        },
      });
    }
    return this.children.get(name);
  }
  async removeEntry(name) { if (!this.children.delete(name)) throw missing(); }
  async *entries() { yield* [...this.children]; }
}
const MEM = '/home/web_user/.config/ppsspp/PSP/';
const text = data => new TextDecoder().decode(data), bytes = data => new TextEncoder().encode(data);
const slot = (sfo, data, extra = {}) => Object.entries({ 'PARAM.SFO': sfo, 'DATA.BIN': data, ...extra }).map(([name, value]) => ({ path: MEM + 'SAVEDATA/TEST00001A/' + name, data: bytes(value) }));
function disk(limit = Infinity) {
  const files = new Map();
  let writes = 0;
  return {
    files, set limit(n) { limit = n; writes = 0; },
    async write(path, data) { if (++writes > limit) throw new Error('page died'); files.set(path, text(data)); },
    async remove(path) { files.delete(path); },
    async list(key) { return [...files.keys()].filter(path => saves.keyOf(path) === key); },
  };
}
const KEY = 'data-TEST00001A';
const now = live => [...live.files.values()].join();

test('groups a save folder and a state with its picture, and leaves other files alone', () => {
  assert.equal(saves.keyOf(MEM + 'SAVEDATA/TEST00001A/DATA.BIN'), KEY);
  assert.equal(saves.keyOf(MEM + 'PPSSPP_STATE/TEST00001_1.00_0.ppst'), 'state-TEST00001_1.00_0');
  assert.equal(saves.keyOf(MEM + 'PPSSPP_STATE/TEST00001_1.00_0.jpg'), 'state-TEST00001_1.00_0');
  for (const other of ['PPSSPP_STATE/TEST00001_1.00_0.undo.ppst', 'PPSSPP_STATE/load_undo.ppst', 'SYSTEM/ppsspp.ini', 'SAVEDATA/loose.bin']) assert.equal(saves.keyOf(MEM + other), '');
});

test('keeps earlier versions, skips unchanged ones and restores any of them', async () => {
  const root = new Directory(), live = disk();
  for (const [sfo, data] of [['a', '1'], ['b', '2'], ['b', '2'], ['c', '3']]) assert.equal(await saves.commit(root, KEY, slot(sfo, data), { detail: data }, live), null);
  const list = await saves.versions(root, KEY);
  assert.deepEqual(Array.from(list, v => v.detail), ['3', '2', '1']);
  await saves.commit(root, KEY, slot('d', '4', { 'EXTRA.BIN': 'x' }), {}, live);
  await saves.restore(root, KEY, list[2].name, live);
  assert.equal(now(live), 'a,1');
});

test('a page that dies between two files leaves a save that recovery completes', async () => {
  const root = new Directory(), live = disk();
  await saves.commit(root, KEY, slot('old', 'old', { 'GONE.BIN': 'x' }), {}, live);
  live.limit = 1;
  await assert.rejects(saves.commit(root, KEY, slot('new', 'new'), {}, live), /died/);
  assert.equal(now(live), 'new,old,x');
  live.limit = Infinity;
  assert.deepEqual([...await saves.recover(root, live)], [KEY]);
  assert.equal(now(live), 'new,new');
  assert.equal((await saves.recover(root, live)).length, 0);
});

test('a full disk drops old versions first, and never blocks the save itself', async () => {
  const control = {}, root = new Directory(control), live = disk();
  for (const n of '12345') await saves.commit(root, KEY, slot(n, n), {}, live);
  let refused = false;
  control.fail = name => name.endsWith('.bak') && !refused && (refused = true);
  assert.equal(await saves.commit(root, KEY, slot('6', '6'), {}, live), null);
  const left = await saves.versions(root, KEY);
  assert.ok(left.length >= 2 && left.length < 6, 'versions left: ' + left.length);
  // A marker left behind must not bring the older save back over one written without a backup.
  live.limit = 1;
  await assert.rejects(saves.commit(root, KEY, slot('7', '7'), {}, live));
  live.limit = Infinity;
  control.fail = name => name.endsWith('.bak');
  assert.equal((await saves.commit(root, KEY, slot('8', '8'), {}, live)).name, 'QuotaExceededError');
  await saves.recover(root, live);
  assert.equal(now(live), '8,8');
});

test('a damaged backup is refused and the current save stays', async () => {
  const root = new Directory(), live = disk();
  await saves.commit(root, KEY, slot('a', '1'), {}, live);
  const [version] = await saves.versions(root, KEY), file = root.children.get(KEY).children.get(version.name);
  const raw = new Uint8Array(await file.blob.arrayBuffer()); raw[raw.length - 1] ^= 1; file.blob = new Blob([raw]);
  await assert.rejects(saves.restore(root, KEY, version.name, live), /損壞/);
  assert.equal(now(live), 'a,1');
  file.blob = file.blob.slice(0, 20);
  assert.equal((await saves.versions(root, KEY)).length, 0);
});

test('keeps ten recent versions plus one a day, and three of a state', () => {
  const day = 864e5, at = Date.UTC(2026, 0, 20, 4);
  const list = Array.from({ length: 60 }, (_, i) => ({ time: at - i * day / 4 }));
  const gone = new Set(saves.expired(list, KEY)), kept = list.filter(v => !gone.has(v));
  assert.ok(kept.length > 10 && kept.length <= 17);
  assert.equal(new Set(kept.map(v => new Date(v.time).toDateString())).size, 7);
  assert.equal(saves.expired(list, 'state-x').length, 57);
});

test('a state and its later picture count as one version', async () => {
  const root = new Directory(), live = disk(), key = 'state-TEST00001_1.00_0', path = MEM + 'PPSSPP_STATE/TEST00001_1.00_0.';
  await saves.commit(root, key, [{ path: path + 'ppst', data: bytes('s') }], {}, live);
  await saves.commit(root, key, [{ path: path + 'ppst', data: bytes('s') }, { path: path + 'jpg', data: bytes('p') }], {}, live);
  const list = await saves.versions(root, key);
  assert.equal(list.length, 1); assert.equal(list[0].files.length, 2);
  assert.deepEqual(Array.from(await saves.open(root, key, list[0].name, f => f.path.endsWith('jpg')), f => text(f.data)), ['p']);
});

test('trimming removes states before saves and always leaves the newest version', async () => {
  const root = new Directory(), live = disk(), key = 'state-TEST00001_1.00_0', path = MEM + 'PPSSPP_STATE/TEST00001_1.00_0.ppst';
  for (const n of '123') { await saves.commit(root, KEY, slot(n, n), {}, live); await saves.commit(root, key, [{ path, data: bytes(n.repeat(500)) }], {}, live); }
  await saves.trim(root, { limit: 2100 });
  assert.equal((await saves.versions(root, key)).length, 1); assert.equal((await saves.versions(root, KEY)).length, 3);
  await saves.trim(root, { limit: 0 });
  assert.equal((await saves.versions(root, KEY)).length, 1);
});
