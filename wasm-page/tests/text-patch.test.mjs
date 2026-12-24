import assert from 'node:assert/strict';
import test from 'node:test';
import '../public/demo-library.js';
import '../public/text-patch.js';

const crc32 = globalThis.PPSSPPDemos.crc32;
const bytes = Uint8Array.from({ length: 64 }, (_, i) => i * 7);

function patch(change = {}) {
  const old = bytes.slice(8, 24), next = old.slice();
  next.set([0xaa, 0xbb], 3);
  return { format: 'ccc-zh-tw-text-1', isoSize: 64,
    files: [{ at: 8, size: 16, old: crc32(old), new: crc32(next), bytes: [[3, 'aabb']], ...change }] };
}

test('listed bytes are replaced and everything else is kept', async () => {
  const source = new Blob([bytes]);
  const out = new Uint8Array(await (await globalThis.CccTextPatch.apply(patch(), source)).arrayBuffer());
  const expected = bytes.slice();
  expected.set([0xaa, 0xbb], 11);
  assert.deepEqual(out, expected);
  assert.deepEqual(await globalThis.CccTextPatch.read(patch(), source), expected);
  assert.deepEqual(new Uint8Array(await source.arrayBuffer()), bytes);
});

test('a different game, version or result is rejected', async () => {
  const { apply } = globalThis.CccTextPatch;
  await assert.rejects(apply(patch(), new Blob([bytes, 'x'])), /大小/);
  await assert.rejects(apply(patch({ old: 1 }), new Blob([bytes])), /版本/);
  await assert.rejects(apply(patch({ new: 1 }), new Blob([bytes])), /核對/);
  await assert.rejects(apply({ ...patch(), format: 'other' }, new Blob([bytes])), /格式/);
});
