#!/usr/bin/env node
// Shows the system's save list with homebrew saves, without and with a texture pack that supplies the icon and [dialogtext].
// Usage: node savedialog.mjs savedlg.iso icon-hd.png ICONHASH outdir   (PORT, WASM_ROOT as in run.mjs)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { boot, launch, sleep, startServer } from './lib.mjs';

const [iso, iconFile, iconHash, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const server = await startServer(Number(process.env.PORT || 8393)), browser = await launch();
const table = { '学': '學', '时间': '時間', '测试': '測試', '总': '總', '小时': '小時' };
const pack = {
  'textures.ini': Buffer.from(`[options]\nversion = 1\nhash = xxh64\n[hashes]\n${iconHash} = dialog/icon.png\n[dialogtext]\n${Object.entries(table).map(e => e.join(' = ')).join('\n')}\n`),
  'dialog/icon.png': readFileSync(iconFile),
};
const saves = page => page.evaluate(() => {
  const dir = '/home/web_user/.config/ppsspp/PSP/SAVEDATA', files = {};
  for (const slot of FS.readdir(dir).filter(n => n[0] !== '.').sort()) for (const name of FS.readdir(dir + '/' + slot).filter(n => n[0] !== '.').sort())
    files[slot + '/' + name] = btoa(String.fromCharCode(...FS.readFile(dir + '/' + slot + '/' + name)));
  return files;
});
let failed = false;
for (const [label, textures, resolution] of [['plain', null, 8], ['pack', pack, 8], ['pack-1x', pack, 1]]) {
  const { page, errors, logs } = await boot(browser.context, server.url, {
    game: iso, gameId: 'TEST00050', textures,
    ini: { General: { FirstRun: 'False', Language: 'zh_TW' }, Graphics: { InternalResolution: resolution, ReplaceTextures: 'True' } },
  });
  await sleep(6000);
  const png = await page.evaluate(() => new Promise(done => { const c = document.getElementById('canvas'); requestAnimationFrame(function grab() { const d = c.toDataURL('image/png'); d.length > 20000 ? done(d) : requestAnimationFrame(grab); }); })).catch(() => null);
  if (png) writeFileSync(`${out}/${label}.png`, Buffer.from(png.split(',')[1], 'base64'));
  await page.screenshot({ path: `${out}/${label}-page.png` });
  const files = await saves(page), titles = Buffer.from(Object.entries(files).find(([n]) => n.endsWith('PARAM.SFO'))[1], 'base64');
  const untouched = titles.includes(Buffer.from('学院生活')) && titles.includes(Buffer.from('总PLAY时间'));
  failed ||= !untouched;
  console.log(label, JSON.stringify({ files: Object.keys(files).length, savesStaySimplified: untouched, icon: createHash('md5').update(Object.entries(files).find(([n]) => n.endsWith('ICON0.PNG'))[1]).digest('hex'), errors: errors.slice(0, 3), gl: logs.filter(l => /GL_INVALID|WebGL.*error/i.test(l)).length }));
  await page.close();
}
await Promise.race([browser.close(), sleep(5000)]);
server.stop();
process.exit(failed ? 1 : 0);
