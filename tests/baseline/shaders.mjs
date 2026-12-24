// First and second start of the same program in one browser profile: how long the main thread waits for new shaders, and when.
import { startServer, launch, boot, sleep, emulatorLogs } from './lib.mjs';
const iso = process.argv[2]; const server = await startServer(+(process.env.PORT || 8397)); const { context, close } = await launch();
await context.addInitScript(() => { const P = WebGL2RenderingContext.prototype, L = window.__links = []; for (const k of ['getProgramParameter', 'getShaderParameter']) { const o = P[k]; P[k] = function (...a) { const t = performance.now(), r = o.apply(this, a); L.push([k, t, performance.now() - t]); return r; }; } });
for (const keep of [false, true]) {
  const { page, logs, errors } = await boot(context, server.url, { game: iso, keep, ini: { Graphics: { InternalResolution: 1 } } });
  await sleep(keep ? 8000 : 22000);
  const r = await page.evaluate(() => { const L = window.__links, groups = []; for (const [k, t, d] of L) { const g = groups.at(-1); if (g && t - g.end < 5) { g.end = t + d; g.n++; g.wait += d; } else groups.push({ at: Math.round(t), end: t + d, n: 1, wait: d }); } return groups.filter(g => g.wait > 2).map(g => [g.at, g.n, +g.wait.toFixed(1), +(g.end - g.at).toFixed(1)]); });
  console.log(keep ? 'second' : 'first ', '[at ms, queries, wait ms, span ms]', JSON.stringify(r));
  console.log((await emulatorLogs(page)).filter(l => /recompil|shader cache|glshader/i.test(l)).slice(0, 6).join('\n'));
  await page.evaluate(() => persistFiles(window.FS, 'test')); await sleep(500);
  console.log(await page.evaluate(async () => (await opfsWalk()).map(e => e.path).filter(p => /CACHE/i.test(p))));
  await page.close();
}
await close(); server.stop(); process.exit(0);
