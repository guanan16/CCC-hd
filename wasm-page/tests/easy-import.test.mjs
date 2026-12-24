import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { deflateRawSync } from 'node:zlib';
import { makeZip } from './zip-fixture.mjs';

const source = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const runtime = source('ppsspp-runtime.js');
const pick = name => runtime.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))[0];
const node = () => ({ dataset: {}, style: {}, hidden: false, addEventListener() {}, append() {}, replaceChildren() {}, setAttribute() {}, querySelector: node });
export function load() {
  const context = vm.createContext({ Uint8Array, Uint32Array, BigUint64Array, DataView, TextDecoder, TextEncoder, Blob, DecompressionStream, console, setTimeout, clearTimeout, performance, atob,
    navigator: {}, sessionStorage: { getItem: () => null, removeItem() {} }, document: { addEventListener() {}, getElementById: node, createElement: node }, hasOPFS: () => false, formatBytes: String, log() {} });
  context.window = context;
  vm.runInContext(source('demo-library.js') + source('texture-packs.js') + 'const GAME_FILE_EXT_RE = /\\.(iso|cso|chd|pbp|elf|prx)$/i;'
    + ['readIsoDirRecord', 'isoFindBlobEntry', 'parsePsfString', 'parsePsfTitle', 'extractPbpMetadata', 'extractIsoMetadata', 'prettyGameName', 'stripGameExtension', 'base64ToBytes'].map(pick).join('\n') + source('easy-import.js'), context);
  return context;
}
const api = load().PPSSPPImport, ctx = { check() {}, progress() {} };
const plain = value => JSON.parse(JSON.stringify(value));
const entry = path => ({ path, size: 1, blob: async () => new Blob(['x']) });

test('a mixed folder is split into textures, saves, homebrew and loose files', () => {
  const { roots, files } = api.group(['a/game.iso', 'a/TEXTURES/ULUS10567/textures.ini', 'a/TEXTURES/ULUS10567/x/1.png', 'a/SAVEDATA/ULUS10567S0/PARAM.SFO', 'a/SAVEDATA/ULUS10567S0/D.BIN', 'a/GAME/demo/EBOOT.PBP', 'a/GAME/demo/data/1.bin'].map(entry));
  assert.deepEqual(plain(roots.map(r => [r.kind, r.root, r.entries.length]).sort()), [['package', 'a/GAME/demo', 2], ['save', 'a/SAVEDATA/ULUS10567S0', 2], ['textures', 'a/TEXTURES/ULUS10567', 2]]);
  assert.deepEqual(plain(files.map(f => f.path)), ['a/game.iso']);
});
test('files picked one by one are not swallowed by an EBOOT or a texture index beside them', () => {
  assert.equal(api.group(['EBOOT.PBP', 'game.iso'].map(entry)).files.length, 2);
  assert.deepEqual(plain(api.group(['textures.ini', '1.png', 'game.iso'].map(entry)).files.map(f => f.path)), ['game.iso']);
});
test('a pack finds its game by its own IDs, then by its text patch, then by being the only one', () => {
  const games = [{ id: 'ULUS10567', size: 10 }, { id: 'NPJH50505', size: 20 }];
  assert.deepEqual(plain(api.packHints('[games]\r\n# note\r\nULES00001 = textures.ini\r\nNPJH50505 = textures.ini\r\n[hashes]\r\nABCD12345 = x.png')), ['ULES00001', 'NPJH50505']);
  assert.equal(api.matchPack({ hints: ['ULES00001', 'NPJH50505'] }, games), 'NPJH50505');
  assert.equal(api.matchPack({ hints: [], isoSize: 20 }, games), 'NPJH50505');
  assert.equal(api.matchPack({ hints: [] }, games), '');
  assert.equal(api.matchPack({ hints: [] }, games.slice(0, 1)), 'ULUS10567');
  assert.equal(api.matchPack({ hints: ['ULES00001'] }, games), 'ULES00001');
});
test('CSO blocks are read at random, with padding after the compressed data', async () => {
  const raw = Buffer.alloc(2048 * 3 + 500, 0).map((_, i) => (i * 7) & 255), align = 4, index = [], parts = [];
  let at = 24 + 5 * 4; at += (16 - at % 16) % 16;
  const head = Buffer.alloc(at);
  for (let n = 0; n < 4; n++) {
    const block = raw.subarray(n * 2048, (n + 1) * 2048), packed = n === 1 ? block : deflateRawSync(block);
    index.push((at >> align | (n === 1 ? 0x80000000 : 0)) >>> 0);
    const padded = Buffer.alloc(Math.ceil(packed.length / 16) * 16); packed.copy(padded); parts.push(padded); at += padded.length;
  }
  index.push(at >> align);
  head.write('CISO'); head.writeUInt32LE(24, 4); head.writeBigUInt64LE(BigInt(raw.length), 8); head.writeUInt32LE(2048, 16); head[20] = 1; head[21] = align;
  index.forEach((v, i) => head.writeUInt32LE(v, 24 + i * 4));
  const disc = await api.openDisc(new Blob([head, ...parts]));
  assert.equal(disc.size, raw.length);
  assert.deepEqual(Buffer.from(await disc.slice(1000, 6500).arrayBuffer()), raw.subarray(1000, 6500));
  assert.deepEqual(Buffer.from(await disc.slice(6000, 9999).arrayBuffer()), raw.subarray(6000));
});
test('a backup only ever yields save files', async () => {
  const data = Buffer.from('x').toString('base64');
  const file = new Blob([JSON.stringify({ files: ['/root/.config/ppsspp/PSP/SAVEDATA/NPJH50505A/D.BIN', '/x/PSP/SYSTEM/ppsspp.ini', '/x/PSP/SAVEDATA/../D.BIN', '/x/PSP/PPSSPP_STATE/NPJH50505_1.00_0.ppst'].map(path => ({ path, data })) })]);
  const [item] = await api.readEntries([{ path: 'b.ppsspp', size: file.size, blob: async () => file }], { name: '' }, ctx);
  assert.deepEqual(plain(item.files.map(f => f.path)), ['PSP/SAVEDATA/NPJH50505A/D.BIN', 'PSP/PPSSPP_STATE/NPJH50505_1.00_0.ppst']);
});
test('ZIPs with unsafe paths are refused', async () => {
  const demos = load().PPSSPPDemos;
  await assert.rejects(api.zipEntries(new Blob([makeZip(demos, [['../a.iso', 'x']])]), ctx), /不安全/);
  const [item] = await api.readEntries([{ path: 'a.zip', size: 1, blob: async () => new Blob([makeZip(demos, [['textures.ini', '[games]\nULUS10567 = textures.ini'], ['1.png', 'x']])]) }], { name: '' }, ctx);
  assert.deepEqual(plain([item.kind, item.hints, item.count, !!item.archive]), ['pack', ['ULUS10567'], 2, true]);
});
