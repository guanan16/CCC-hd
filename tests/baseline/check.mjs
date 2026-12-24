import { startServer, launch, boot, sleep } from './lib.mjs'; import { writeFileSync, mkdirSync } from 'node:fs';
const [iso, out] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const server = await startServer(+(process.env.PORT || 8393)); const { context, close } = await launch();
const { page } = await boot(context, server.url, { game: iso, ini: { Graphics: { SoftwareSkinning: process.env.SKIN || 'True', InternalResolution: 1 } } });
const get = n => page.evaluate(n => { try { let s = ''; const d = FS.readFile('/home/web_user/.config/ppsspp/' + n); for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768)); return btoa(s); } catch { return null; } }, n);
for (let i = 0; i < 60 && !await get('crowd.txt'); i++) await sleep(500);
for (const n of ['check.txt', 'check0.raw', 'check1.raw', 'check2.raw']) { const d = await get(n); if (d) writeFileSync(out + '/' + n, Buffer.from(d, 'base64')); else console.log('missing', n); }
await close(); server.stop(); process.exit(0);
