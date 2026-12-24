// node crowd.mjs <iso> [seconds]; WASM_ROOT picks the core.
import { startServer, launch, boot, measure, sleep, emulatorLogs } from './lib.mjs';
const [iso, seconds = '20', res = '2'] = process.argv.slice(2);
const server = await startServer(+(process.env.PORT || 8391));
const { context, close } = await launch();
const ini = { Graphics: { SoftwareSkinning: process.env.SKIN || 'True', InternalResolution: res, VSyncInterval: 'False', FrameSkip: 0, iShowStatusFlags: 0 } };
await context.addInitScript(() => { const s = window.__sizes = {}, o = WebGL2RenderingContext.prototype.readPixels; WebGL2RenderingContext.prototype.readPixels = function (...a) { const k = a[2] + 'x' + a[3] + (typeof a[6] === 'number' ? ' pbo' : ''); s[k] = (s[k] || 0) + 1; return o.apply(this, a); }; });
const { page, logs, errors } = await boot(context, server.url, { game: iso, ini });
const read = () => page.evaluate(() => { const find = d => { try { return JSON.parse(FS.readFile(d, { encoding: 'utf8' })); } catch { return null; } }; return find('/home/web_user/.config/ppsspp/crowd.txt') || find('/home/web_user/.config/ppsspp/PSP/../crowd.txt'); });
for (let i = 0; i < 60 && !(await read())?.frame; i++) await sleep(500);
await sleep(4000);
// The program reports every 60 frames, so time whole reports.
const next = async () => { const f = (await read()).frame; for (;;) { await sleep(15); const n = await read(); if (n && n.frame !== f) return [n, Date.now()]; } };
const [a, t0] = await next();
const m = await measure(page, +seconds);
const [b, t1] = await next(), dt = (t1 - t0) / 1000;
if (process.env.LOGS) console.log((await emulatorLogs(page)).concat(logs).filter(l => new RegExp(process.env.LOGS, "i").test(l)).slice(0, 30).join("\n"));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
console.log(JSON.stringify({ core: process.env.WASM_ROOT, iso, skin: ini.Graphics.SoftwareSkinning, fps: a && b && +((b.frame - a.frame) / dt).toFixed(1), result: b, mainLoop: m.mainThreadLoopMs, presents: m.presentsPerSecond, readPixels: m.readPixels, sizes: await page.evaluate(() => window.__sizes), getBufferSubData: m.getBufferSubData, errors: errors.slice(0, 5), gl: logs.filter(l => /GL_INVALID|WebGL:/i.test(l)).slice(0, 3), fsKeys: b ? undefined : await page.evaluate(() => { try { return FS.readdir('/home/web_user/.config/ppsspp'); } catch (e) { return String(e); } }) }));
await close(); server.stop(); process.exit(0);
