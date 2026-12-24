import assert from 'node:assert/strict';
import test from 'node:test';
import { workers } from './worker-profile.mjs';

test('IR self time excludes nested drawing and waiting, including across chunks', () => {
  const profile = (name, args, tid = 2) => ({ pid: 1, tid, id: 3, name, args });
  const node = (id, functionName, parent) => ({ id, parent, callFrame: { functionName } });
  const chunks = [
    profile('thread_name', { name: 'DedicatedWorker thread' }),
    profile('Profile', {}),
    profile('ProfileChunk', { data: { cpuProfile: { samples: [1,2,3,4,5,6] },
      timeDeltas: [1000, 2000, 3000, 4000, 5000, 1000] } }),
    profile('ProfileChunk', { data: { cpuProfile: { nodes: [
      node(1, 'MIPSComp::IRJit::RunLoopUntil(unsigned long long)'),
      node(2, 'IRInterpret(MIPSState*, IRInst*)', 1),
      node(3, 'Draw()', 2), node(4, '_do_futex_wait', 7),
      node(5, 'Atomics.wait', 2), node(6, '(program)'), node(7, 'GLRenderManager::FlushSync()', 3),
    ] } } }),
  ];
  const [worker] = workers(chunks);
  assert.equal(worker.irPct, 50);
  assert.equal(worker.irTotalPct, 18.8);
  assert.equal(worker.waitMs, 9);
  assert.equal(worker.unknownMs, 1);
  assert.ok(worker.waitSites.some(([name, ms]) => name.includes('FlushSync') && ms === 4));
  chunks[0].args.name = 'CrRendererMain';
  assert.deepEqual(workers(chunks), []);
});
