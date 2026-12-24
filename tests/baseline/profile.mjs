// node profile.mjs <iso> [seconds]: CPU profile of every thread of the page, by function.
import { startServer, launch, boot, sleep } from './lib.mjs';
const [iso, seconds = '4', res = '1'] = process.argv.slice(2);
const server = await startServer(+(process.env.PORT || 8395)); const { context, close } = await launch();
const { page } = await boot(context, server.url, { game: iso, ini: { Graphics: { SoftwareSkinning: process.env.SKIN || 'True', InternalResolution: res } } });
await sleep(9000);
const cdp = await context.newCDPSession(page), events = [];
cdp.on('Tracing.dataCollected', e => events.push(...e.value));
await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['disabled-by-default-v8.cpu_profiler', '__metadata'] } });
await sleep(+seconds * 1000);
const done = new Promise(r => cdp.once('Tracing.tracingComplete', r)); await cdp.send('Tracing.end'); await done;
const names = {}, threads = {};
for (const e of events) if (e.name === 'thread_name') names[e.pid + ':' + e.tid] = e.args.name;
for (const e of events.filter(e => e.name === 'Profile')) threads[e.pid + ':' + e.id] = { tid: e.tid, nodes: new Map(), self: new Map(), total: 0 };
for (const e of events.filter(e => e.name === 'ProfileChunk')) {
  const t = threads[e.pid + ':' + e.id]; if (!t) continue; const c = e.args.data.cpuProfile || {}, dt = e.args.data.timeDeltas || [];
  for (const n of c.nodes || []) t.nodes.set(n.id, { name: n.callFrame.functionName || '(anon)', parent: n.parent });
  (c.samples || []).forEach((id, i) => { t.self.set(id, (t.self.get(id) || 0) + dt[i]); t.total += dt[i]; });
}
for (const t of Object.values(threads)) {
  const by = {}, incl = {};
  for (const [id, us] of t.self) { const n = t.nodes.get(id); if (!n) continue; by[n.name] = (by[n.name] || 0) + us; const seen = new Set(); for (let k = id; k != null; k = t.nodes.get(k)?.parent) { const m = t.nodes.get(k)?.name; if (m && !seen.has(m)) { seen.add(m); incl[m] = (incl[m] || 0) + us; } } }
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]); const busy = top.filter(([n]) => !/idle|program/.test(n)).reduce((s, x) => s + x[1], 0);
  if (busy / t.total < 0.03) continue;
  console.log(`== tid ${t.tid} ${(t.total / 1000).toFixed(0)} ms, busy ${(100 * busy / t.total).toFixed(0)}%`);
  for (const [n, us] of top.slice(0, +(process.env.TOP || 14))) console.log((100 * us / t.total).toFixed(1).padStart(6) + '%  ' + n.slice(0, 110));
  if (process.env.INCL) { console.log(' -- inclusive'); for (const [n, us] of Object.entries(incl).sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log((100 * us / t.total).toFixed(1).padStart(6) + '%  ' + n.slice(0, 110)); }
}
await close(); server.stop(); process.exit(0);
