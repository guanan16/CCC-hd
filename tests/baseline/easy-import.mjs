#!/usr/bin/env node
// Drops real files on the page in a real browser and plays the result, with homebrew and synthetic packs.
// Usage: node easy-import.mjs [scenario,...]   (same environment variables as run.mjs)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { canvasPixels, launch, root, sleep, startServer } from './lib.mjs';
import { countPixels, solidPng } from './images.mjs';
import { makeZip } from '../../wasm-page/tests/zip-fixture.mjs';

const demos = [join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(existsSync);
const out = join(root, 'artifacts/baseline', 'easy-import-' + new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'ppsspp-import-'));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const iso = (name, ...args) => { execFileSync(python, [join(root, 'tests/baseline/fixtures.py'), join(demos, 'cube.pbp'), join(dir, name), ...args]); return join(dir, name); };
const file = (name, data) => { const path = join(dir, name); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, data); return path; };
const zip = (name, entries, method = 8) => file(name, makeZip({ crc32: data => crc32(data) >>> 0 }, Object.entries(entries), method));
const MEM = '/home/web_user/.config/ppsspp/PSP/';
const bundle = files => JSON.stringify({ version: 1, files: Object.entries(files).map(([path, data]) => ({ path: MEM + path, data: Buffer.from(data).toString('base64') })) });

const cube = iso('方塊.iso', '--id', 'TEST00002', '--title', '測試方塊', '--cso', join(dir, 'cube.cso'));
const other = iso('other.iso', '--id', 'TEST00009', '--title', 'Other');
const cube2 = iso('cube-v2.iso', '--id', 'TEST00002', '--title', '測試方塊', '--filler-mb', '1');
const ini = (id, hashes = []) => `[options]\nversion = 1\nhash = quick\n[games]\n${id ? id + ' = textures.ini\n' : ''}[hashes]\n` + hashes.map(h => `${h} = tex/solid.png`).join('\n') + '\n';
const solid = solidPng(256, 256, [255, 0, 255, 255]);
const pack = (id, hashes, extra = {}) => ({ 'textures.ini': ini(id, hashes), 'tex/solid.png': solid, ...extra });

const server = await startServer(Number(process.env.PORT || 8393));
const only = process.argv[2]?.split(',');
let failures = 0;
const check = (condition, message) => { if (!condition) throw new Error(message); };

async function open(context, before) {
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  if (before) await page.addInitScript(before);
  await page.goto(server.url);
  await page.waitForFunction(() => window.crossOriginIsolated && window.PPSSPPImport, null, { timeout: 30000 });
  await sleep(500);
  return { page, errors };
}
// A real operating-system style drop, folders included.
async function drop(page, paths, at = [640, 400]) {
  await page.evaluate(() => { document.getElementById('easyImport').dataset.state = 'waiting'; });
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: at[0], y: at[1], data });
}
const settled = (page, states = ['done', 'asking', 'idle']) => page.waitForFunction(list => list.includes(document.getElementById('easyImport').dataset.state), states, { timeout: 60000 }).then(() => sleep(200));
const rows = page => page.locator('.ei-row').evaluateAll(list => list.map(r => [r.querySelector('.ei-kind').textContent, r.querySelector('strong').textContent, r.querySelector('.ei-copy span').textContent, r.querySelector('.ei-badge').textContent, r.querySelector('.ei-ask')?.innerText || ''].join('|')));
const failure = page => page.locator('.ei-failure').textContent({ timeout: 5000 });
const games = page => page.evaluate(() => opfsWalk('games', '', false).then(l => l.map(g => g.path).sort()));
const packs = page => page.evaluate(() => textureOperation(r => PPSSPPTextures.list(r)).then(l => l.map(p => [p.id, p.fileCount ?? p.files.length, p.bytes])));
const save = (page, path) => page.evaluate(p => opfsRead(p).then(d => new TextDecoder().decode(d), () => null), MEM + path);
const dropAndWait = async (page, paths) => { await drop(page, paths); await sleep(150); await settled(page); return rows(page); };
const playing = page => page.waitForFunction(() => runtimeReady || runtimeFailed, null, { timeout: 120000 }).then(() => page.evaluate(() => !runtimeFailed));

async function scenario(name, fn) {
  if (only && !only.includes(name)) return;
  const browser = await launch();
  let entry = { ok: false };
  try { entry = { ok: true, ...await fn(browser.context) }; }
  catch (error) { entry.error = error.message; failures++; const page = browser.context.pages().at(-1); await page?.screenshot({ path: join(out, name + '-failed.png') }).catch(() => {}); }
  await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(entry)}`);
}

// Game, pack and backup in one drop, one click, and the replaced texture must be on screen.
await scenario('one-drop', async context => {
  let { page } = await open(context);
  await page.screenshot({ path: join(out, 'empty.png') });
  await page.evaluate(() => opfsPut('/home/web_user/.config/ppsspp/PSP/SYSTEM/ppsspp.ini', new TextEncoder().encode('[General]\nFirstRun = False\n[Graphics]\nSaveNewTextures = True\nReplaceTextures = True\n')));
  await dropAndWait(page, [cube]);
  await page.click('.ei-play'); check(await playing(page), 'the game did not start'); await sleep(5000);
  const hashes = await page.evaluate(() => {
    const found = [], walk = d => { for (const n of FS.readdir(d)) if (n[0] !== '.') { const p = d + '/' + n; FS.isDir(FS.stat(p).mode) ? walk(p) : found.push(p); } };
    walk('/home/web_user/.config/ppsspp/PSP/TEXTURES'); return [...new Set(found.map(n => n.match(/([0-9a-f]{24})\.png$/i)?.[1]).filter(Boolean))];
  });
  check(hashes.length, 'no texture was dumped');
  await page.evaluate(() => opfsClearAll()); await page.close();

  let errors; ({ page, errors } = await open(context));
  const list = await dropAndWait(page, [cube, zip('材質.zip', pack('TEST00002', hashes)), file('my.ppsspp', bundle({ 'SAVEDATA/TEST00002DATA/DATA.BIN': 'progress', 'SYSTEM/ppsspp.ini': 'evil' }))]);
  await page.screenshot({ path: join(out, 'done.png') });
  check(list.length === 3 && list.every(r => r.includes('|完成|')), 'not everything was installed: ' + list.join(' / '));
  check((await games(page)).join() === 'TEST00002.iso', 'unexpected stored name: ' + await games(page));
  check(await save(page, 'SYSTEM/ppsspp.ini') === null, 'a backup changed the settings');
  await page.click('.ei-play'); check(await playing(page), 'the game did not start'); await sleep(6000);
  const shot = await canvasPixels(page); writeFileSync(join(out, 'played.png'), shot);
  const magenta = countPixels(shot, (r, g, b) => r > 180 && g < 150 && b > 180); // the cube tints some faces
  check(magenta > 5000, 'the texture pack is not visible: ' + magenta);
  check(await page.evaluate(p => new TextDecoder().decode(FS.readFile(p)), MEM + 'SAVEDATA/TEST00002DATA/DATA.BIN') === 'progress', 'the save is missing');

  // While it runs: another pack, then restart into the same game with one confirmation.
  await dropAndWait(page, [zip('材質2.zip', pack('TEST00002', hashes, { 'more.png': solid }))]);
  check((await rows(page))[0].includes('換成這包'), 'no question before replacing: ' + await rows(page));
  await page.screenshot({ path: join(out, 'asking.png') });
  await page.click('.ei-work .primary'); await settled(page, ['done']);
  await page.click('.ei-play'); await page.click('.console-dialog-card button.primary, .console-dialog-card button:has-text("確定")');
  await page.waitForFunction(() => window.PPSSPPImport && !started && document.querySelector('.ei-play'), null, { timeout: 30000 });
  await page.click('.ei-play'); check(await playing(page), 'the game did not start after the reload');
  check((await packs(page))[0][1] === 3, 'the new pack was not installed');
  return { list, magenta, errors };
});

await scenario('formats', async context => {
  const { page } = await open(context);
  let list = await dropAndWait(page, [join(dir, 'cube.cso')]);
  check(list[0].startsWith('遊戲|測試方塊|CSO'), 'CSO title: ' + list);
  list = await dropAndWait(page, [cube]);
  check(list[0].includes('兩個都留'), 'the same game in another format needs a question: ' + list);
  await page.click('.ei-work button:not(.primary)');
  await page.evaluate(() => opfsClearAll());
  // Everything in one ZIP, with a stored pack inside, as people share them.
  const inner = zip('inner.zip', pack('TEST00002', []));
  list = await dropAndWait(page, [zip('全部.zip', { '遊戲/方塊.iso': readFileSync(cube), '遊戲/textures.zip': readFileSync(inner), '存檔/TEST00002DATA/PARAM.SFO': 'x', '存檔/TEST00002DATA/DATA.BIN': 'zip', '說明.txt': 'hi' })]);
  check(list.length === 3 && list.every(r => r.includes('|完成|')), 'combined ZIP: ' + list.join(' / '));
  check(await save(page, 'SAVEDATA/TEST00002DATA/DATA.BIN') === 'zip', 'save from the ZIP is missing');
  await page.evaluate(() => opfsClearAll());
  // The same as a folder, with loose textures. The pack names no game except by its folder.
  file('資料夾/game.iso', readFileSync(cube)); file('資料夾/PSP/TEXTURES/TEST00002/textures.ini', ini('')); file('資料夾/PSP/TEXTURES/TEST00002/tex/solid.png', solid);
  file('資料夾/PSP/SAVEDATA/TEST00002A/PARAM.SFO', 'x'); file('資料夾/PSP/SAVEDATA/TEST00002A/D.BIN', 'folder'); file('資料夾/readme.txt', 'x');
  list = await dropAndWait(page, [join(dir, '資料夾')]);
  check(list.length === 3 && list.every(r => r.includes('|完成|')), 'folder: ' + list.join(' / '));
  check(JSON.stringify((await packs(page))[0].slice(0, 2)) === '["TEST00002",2]', 'folder pack: ' + JSON.stringify(await packs(page)));
  await page.click('.ei-play'); check(await playing(page), 'the folder game did not start');
  await page.close();
  // Homebrew with companion files, and a wrapped pack that has no ID at all.
  const { page: next } = await open(context);
  await next.evaluate(() => opfsClearAll());
  list = await dropAndWait(next, [zip('home.zip', { 'GAME/Cube/EBOOT.PBP': readFileSync(join(demos, 'cube.pbp')), 'GAME/Cube/data.bin': 'companion' })]);
  check(list[0].includes('|完成|') && (await games(next)).join() === 'Cube.pbp', 'EBOOT ZIP: ' + list);
  await next.click('.ei-play'); check(await playing(next), 'homebrew did not start');
  check(await next.evaluate(() => FS.analyzePath('/games/Cube.package/data.bin').exists), 'companion file missing');
  return {};
});

await scenario('matching', async context => {
  const { page } = await open(context);
  let list = await dropAndWait(page, [zip('nameless.zip', pack(''))]);
  check(list[0].includes('請把遊戲一起拖進來'), 'unknown pack: ' + list);
  list = await dropAndWait(page, [zip('early.zip', pack('TEST00002'))]);
  check(list[0].includes('還缺這款遊戲（TEST00002）') && !await page.isVisible('.ei-play'), 'pack before its game: ' + list);
  list = await dropAndWait(page, [cube]);
  check(await page.isVisible('.ei-play'), 'the game that arrived later cannot be played');
  list = await dropAndWait(page, [cube, join(dir, 'early.zip')]);
  check(list.every(r => r.includes('|已經有了|')) && await page.isVisible('.ei-play'), 'second import of the same files: ' + list);
  await dropAndWait(page, [other]);
  list = await dropAndWait(page, [join(dir, 'nameless.zip')]);
  check(list[0].includes('這是哪一款遊戲的材質包') && await page.isDisabled('.ei-work .primary'), 'two candidates: ' + list);
  await page.selectOption('.ei-ask select', 'TEST00009'); await page.click('.ei-work .primary'); await settled(page, ['done']);
  check((await packs(page)).map(p => p[0]).join() === 'TEST00002,TEST00009', 'chosen game: ' + JSON.stringify(await packs(page)));
  // Two packs for one game: only the newest is preselected.
  const a = zip('older.zip', pack('TEST00002', [], { 'a.png': solid })), b = zip('newer.zip', pack('TEST00002', [], { 'b.png': solid, 'c.png': solid }));
  utimesSync(a, 1000, 1000);
  await dropAndWait(page, [a, b]);
  check((await page.locator('.ei-ask select').evaluateAll(l => l.map(s => s.value))).sort().join() === 'install,skip', 'rival packs');
  await page.click('.ei-work .primary'); await settled(page, ['done']);
  check((await packs(page))[0][1] === 4, 'the newest pack was not used');
  return {};
});

// Nothing already in the browser may be lost, whatever is dropped.
await scenario('existing-data', async context => {
  const { page } = await open(context);
  const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`t/${i}.png`, solid]));
  await dropAndWait(page, [cube, zip('full.zip', pack('TEST00002', [], big)), file('old.ppsspp', bundle({ 'SAVEDATA/TEST00002DATA/DATA.BIN': 'mine', 'SAVEDATA/TEST00002DATA/PARAM.SFO': 'p1' }))]);
  const before = JSON.stringify([await games(page), await packs(page)]);
  // A partial pack and an older save default to keeping what is there; the new slot still arrives.
  let list = await dropAndWait(page, [zip('part.zip', pack('TEST00002')), file('new.ppsspp', bundle({ 'SAVEDATA/TEST00002DATA/DATA.BIN': 'theirs', 'SAVEDATA/TEST00002DATA/PARAM.SFO': 'p2', 'SAVEDATA/TEST00002SLOT2/DATA.BIN': 'slot2' }))]);
  check(list[0].includes('可能只是一部分'), 'no hint about a partial pack: ' + list);
  await page.click('.ei-work .primary'); await settled(page, ['done']);
  check(JSON.stringify([await games(page), await packs(page)]) === before, 'the installed pack changed');
  check(await save(page, 'SAVEDATA/TEST00002DATA/DATA.BIN') === 'mine' && await save(page, 'SAVEDATA/TEST00002DATA/PARAM.SFO') === 'p1' && await save(page, 'SAVEDATA/TEST00002SLOT2/DATA.BIN') === 'slot2', 'existing save was touched');
  // Replacing a save downloads a backup first.
  await dropAndWait(page, [join(dir, 'new.ppsspp')]);
  await page.selectOption('.ei-ask select', 'replace');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('.ei-work .primary')]); await settled(page, ['done']);
  check(readFileSync(await download.path(), 'utf8').includes(Buffer.from('mine').toString('base64')), 'the backup lacks the old save');
  check(await save(page, 'SAVEDATA/TEST00002DATA/DATA.BIN') === 'theirs', 'the save was not replaced');
  // Another version of the game: keep both, then replace.
  await dropAndWait(page, [cube2]); await page.click('.ei-work .primary'); await settled(page, ['done']);
  check((await games(page)).join() === 'TEST00002.iso,cube-v2.iso', 'both versions: ' + await games(page));
  // Quota failure halfway: message in Chinese, the old pack stays.
  await page.evaluate(() => { const w = FileSystemWritableFileStream.prototype, real = w.write; let n = 0; w.write = function (...a) { if (n++ > 0) throw new DOMException('Quota exceeded', 'QuotaExceededError'); return real.apply(this, a); }; window.__restore = () => { w.write = real; }; });
  await dropAndWait(page, [zip('replacement.zip', pack('TEST00002', [], { ...big, 'x.png': solid })), other]); await page.click('.ei-work .primary'); await settled(page, ['done']);
  list = await rows(page); await page.evaluate(() => __restore());
  check(list.some(r => r.includes('空間不足') && r.includes('失敗')), 'quota message: ' + list);
  check(JSON.stringify(await packs(page)) === JSON.stringify(JSON.parse(before)[1]), 'a failed import lost the old pack');
  await page.reload(); await page.waitForFunction(() => window.PPSSPPImport); await sleep(500);
  check((await games(page)).length <= 3 && JSON.stringify(await packs(page)) === JSON.stringify(JSON.parse(before)[1]), 'state after reload');
  // Not enough space is noticed before anything is written.
  await page.evaluate(() => { navigator.storage.estimate = async () => ({ quota: 1000, usage: 500 }); });
  await dropAndWait(page, [zip('replacement2.zip', pack('TEST00002', [], { ...big, 'y.png': solid }))]); await page.click('.ei-work .primary'); await settled(page, ['done']);
  const space = await failure(page);
  check(/空間不足：需要 .+，瀏覽器只剩 500 B/.test(space), 'space message: ' + space);
  return { space };
});

await scenario('wrong-files', async context => {
  const { page } = await open(context);
  const raw = readFileSync(cube), broken = Buffer.from(raw); broken.fill(0, 32768, 34816);
  const good = readFileSync(zip('good.zip', pack('TEST00002')));
  const encrypted = Buffer.from(good); encrypted[encrypted.indexOf(Buffer.from('504b0102', 'hex')) + 8] |= 1;
  const cases = {
    'a.rar': ['Rar!\x1a\x07\x00aaaa', 'RAR 要先解壓縮'], 'b.7z': [Buffer.from('377abcaf271c0000', 'hex'), '7z 要先解壓縮'], 'c.iso': [broken, '不是有效的 PSP'],
    'd.iso.crdownload': [raw, '還沒下載完'], 'e.iso': ['', '空的檔案'], 'f.zip': [good.subarray(0, good.length - 40), 'ZIP 不完整'], 'g.zip': [encrypted, 'ZIP 有密碼'],
    'h.zip': [makeZip({ crc32: d => crc32(d) >>> 0 }, [['a.txt', 'x']]), 'ZIP 裡沒有'], 'i.docx.txt': ['hello', '不是 PSP 遊戲'], 'j.ppsspp': ['{oops', '存檔備份已損壞'], 'k.cso': [readFileSync(join(dir, 'cube.cso')).subarray(0, 9000), '不完整'],
  };
  const paths = Object.entries(cases).map(([name, [data]]) => file(name, data));
  const list = await dropAndWait(page, [...paths, cube]);
  await page.screenshot({ path: join(out, 'wrong-files.png') });
  for (const [name, [, message]] of Object.entries(cases)) check(list.some(r => r.startsWith('無法匯入|' + name + '|') && r.includes(message)), name + ' → ' + list.find(r => r.includes(name)));
  check(list[0].includes('|完成|') && await page.isVisible('.ei-play'), 'the good file was held back');
  return { messages: list.length };
});

// Large compressed ZIP: unpacked through a temporary file, with progress, and cancellable.
await scenario('large', async context => {
  const big = iso('big.iso', '--id', 'TEST00007', '--title', 'Big', '--filler-mb', process.env.LARGE_MB || '300');
  const packed = join(dir, 'big.zip');
  execFileSync(python, ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED,compresslevel=1).write(sys.argv[2],"big.iso")', packed, big]);
  const { page } = await open(context);
  await page.evaluate(() => { window.__seen = new Set(); new MutationObserver(() => { const t = document.querySelector('.ei-status')?.textContent; if (t) __seen.add(t.split('　')[0] + (t.includes(' / ') ? ' %' : '')); }).observe(document.getElementById('easyImport'), { childList: true, subtree: true, characterData: true }); });
  await drop(page, [packed]); await page.waitForFunction(() => document.querySelector('.ei-status')?.textContent.includes('解壓縮')); await page.screenshot({ path: join(out, 'progress.png') });
  await page.click('.ei-work button'); await settled(page, ['idle']);
  check(await failure(page) === '已取消。' && !(await games(page)).length, 'cancel left something behind');
  const t0 = Date.now(), list = await dropAndWait(page, [packed]), ms = Date.now() - t0;
  check(list[0].includes('Big') && list[0].includes('|完成|'), 'large ZIP: ' + list);
  const left = await page.evaluate(async () => { const names = []; for await (const [n] of (await opfsRoot()).entries()) names.push(n); return names; });
  check(!left.includes('import-temp'), 'temporary files were left behind');
  return { ms, seen: await page.evaluate(() => [...__seen]) };
});

console.log('Results:', out);
server.stop();
process.exit(failures ? 1 : 0);
