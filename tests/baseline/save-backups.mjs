#!/usr/bin/env node
// Save protection in a real browser: quick writes, versions, crashes between two files, restore and delete.
// Usage: node save-backups.mjs [scenario,...]   (same environment variables as run.mjs)
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { boot, launch, root, sleep, startServer } from './lib.mjs';

const game = join([join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(existsSync), 'cube.pbp');
const out = join(root, 'artifacts/baseline', 'save-backups-' + new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(out, { recursive: true });
const only = process.argv[2]?.split(','), PSP = '/home/web_user/.config/ppsspp/PSP/', SLOT = PSP + 'SAVEDATA/TEST00001A/';
const server = await startServer(Number(process.env.PORT || 8397));
const check = (condition, message) => { if (!condition) throw new Error(message); };
let failures = 0;

// PARAM.SFO with the texts a save list shows.
function sfo(fields) {
  const keys = Object.keys(fields), values = keys.map(k => Buffer.from(fields[k] + '\0')), names = Buffer.from(keys.join('\0') + '\0');
  const head = Buffer.alloc(20 + keys.length * 16);
  head.write('\0PSF', 0, 'latin1'); head.writeUInt32LE(0x101, 4); head.writeUInt32LE(head.length, 8); head.writeUInt32LE(head.length + names.length, 12); head.writeUInt32LE(keys.length, 16);
  let name = 0, data = 0;
  keys.forEach((key, i) => {
    const at = 20 + i * 16;
    head.writeUInt16LE(name, at); head.writeUInt16LE(0x204, at + 2); head.writeUInt32LE(values[i].length, at + 4); head.writeUInt32LE(values[i].length, at + 8); head.writeUInt32LE(data, at + 12);
    name += key.length + 1; data += values[i].length;
  });
  return Buffer.concat([head, names, ...values]);
}
const saved = n => ({ 'PARAM.SFO': sfo({ TITLE: '測試方塊', SAVEDATA_TITLE: '第 1 格', SAVEDATA_DETAIL: '第 ' + n + ' 章' }), 'DATA.BIN': Buffer.from('progress ' + n) });
const encode = files => Object.entries(files).map(([name, data]) => [name, data.toString('base64')]);
// What the game does when the player saves.
const play = (page, n) => page.evaluate(([dir, files]) => { fsMkdirP(FS, dir.slice(0, -1)); for (const [name, b64] of files) FS.writeFile(dir + name, base64ToBytes(b64)); }, [SLOT, encode(saved(n))]);
const stored = page => page.evaluate(async dir => {
  const read = async name => new TextDecoder().decode(await opfsRead(dir + name).catch(() => new Uint8Array()));
  return [(await read('PARAM.SFO')).match(/第 (\d+) 章/)?.[1], (await read('DATA.BIN')).split(' ')[1]].join('/');
}, SLOT);
const until = async (page, value, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await stored(page) === value) return Date.now() - t; await sleep(50); } throw new Error(`stored ${await stored(page)}, expected ${value}`); };
const versions = page => page.evaluate(() => withSaveBackups(async r => (await PPSSPPSaves.versions(r, 'data-TEST00001A')).map(v => v.detail)));
async function open(context) {
  const page = await context.newPage();
  await page.goto(server.url);
  await page.waitForFunction(() => window.crossOriginIsolated && window.PPSSPPImport, null, { timeout: 30000 });
  await page.evaluate(() => persistQueue);
  return page;
}
async function crash(context, page) {
  const gone = new Promise(resolve => page.once('crash', resolve)), cdp = await context.newCDPSession(page);
  cdp.send('Page.crash').catch(() => {});
  await gone;
  await page.close().catch(() => {});
}
async function openSaves(page) {
  await page.evaluate(() => { setPanelOpen(true); activatePanelTab('saves'); return refreshSavesTab(); });
  await page.click('[data-save-game]');
  if (!await page.locator('.save-slot').first().evaluate(d => d.open)) await page.click('.save-slot summary');
  await sleep(500);
}
const confirm = page => page.click('.console-dialog-card button.primary, .console-dialog-card button:has-text("確定")');

async function scenario(name, fn) {
  if (only && !only.includes(name)) return;
  const browser = await launch();
  let entry;
  try { entry = { ok: true, ...await fn(browser.context) }; }
  catch (error) { entry = { ok: false, error: error.message }; failures++; await browser.context.pages().at(-1)?.screenshot({ path: join(out, name + '-failed.png'), timeout: 5000 }).catch(() => {}); }
  await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(entry)}`);
}

await Promise.all([
  scenario('crash', async context => {
    let { page } = await boot(context, server.url, { game });
    await play(page, 1);
    const ms = await until(page, '1/1');
    // The tab dies right after a save reached the disk.
    await crash(context, page);
    page = await open(context);
    check(await stored(page) === '1/1', 'the save was lost in a crash');
    await page.close();
    // It dies between the two files of the next save.
    ({ page } = await boot(context, server.url, { game, keep: true }));
    check(await page.evaluate(p => FS.analyzePath(p).exists, SLOT + 'DATA.BIN'), 'the save was not loaded');
    await page.evaluate(() => { const put = opfsPut; let n = 0; liveSaves.write = async (...a) => { if (n++) { window.torn = true; await new Promise(() => {}); } await put(...a); }; });
    await play(page, 2);
    await page.waitForFunction(() => window.torn, null, { timeout: 8000 });
    const torn = await stored(page);
    check(torn === '1/2' || torn === '2/1', 'the save was not half written: ' + torn);
    await crash(context, page);
    page = await open(context);
    check(await stored(page) === '2/2', 'the half-written save was not completed: ' + await stored(page));
    check((await page.evaluate(() => toastEl.textContent)).includes('已修復'), 'no message about the repair');
    return { savedAfterMs: ms, torn, versions: await versions(page) };
  }),
  scenario('restore', async context => {
    let { page, errors } = await boot(context, server.url, { game });
    for (const n of [1, 2, 3]) { await play(page, n); await until(page, `${n}/${n}`); }
    check((await versions(page)).join() === '第 3 章,第 2 章,第 1 章', 'versions: ' + await versions(page));
    await openSaves(page);
    await page.screenshot({ path: join(out, 'versions.png') });
    const rows = await page.locator('.slot-versions li').allInnerTexts();
    check(rows.length === 2 && rows[1].includes('第 1 章'), 'version list: ' + rows);
    await page.locator('.slot-versions li button').nth(1).click(); await confirm(page);
    await until(page, '1/1');
    // The running game gets it a moment after the disk does.
    await page.waitForFunction(p => new TextDecoder().decode(FS.readFile(p)) === 'progress 1', SLOT + 'DATA.BIN', { timeout: 3000 });
    await sleep(2500);
    check((await versions(page)).length === 3, 'restoring lost a version');
    // Deleting is undoable from the same page, also after a reload.
    await page.click('[data-save-action="delete-slot"]'); await confirm(page);
    await until(page, '/');
    await sleep(2500); await page.close();
    page = await open(context);
    await openSaves(page);
    await page.screenshot({ path: join(out, 'deleted.png') });
    check((await page.locator('.slot-name').first().innerText()) === '第 1 格', 'the deleted save lost its name');
    check((await page.locator('.slot-meta').first().innerText()).includes('已刪除'), 'the deleted save is not listed');
    await page.locator('.slot-versions li button').first().click(); await confirm(page);
    await until(page, '3/3');
    await page.evaluate(() => closeSaveInfo());
    // A save made before this version existed gets a backup as soon as the page opens.
    await page.evaluate(async () => { await (await opfsRoot()).removeEntry('save-backups', { recursive: true }); });
    await page.close(); page = await open(context);
    check((await versions(page)).join() === '第 3 章', 'an existing save was not backed up on opening');
    check(!errors.filter(e => !/404/.test(e)).length, 'page errors: ' + errors);
    return { rows };
  }),
  scenario('states', async context => {
    const { page } = await boot(context, server.url, { game });
    await sleep(3000);
    const times = [];
    for (let i = 0; i < 4; i++) {
      await page.evaluate(() => Module.ccall('PPSSPP_PanelCommand', null, ['string', 'number'], ['save', 0]));
      await sleep(4500);
      times.push(await page.evaluate(() => withSaveBackups(async r => [...await PPSSPPSaves.index(r)].map(([k, l]) => [k, l.length, l[0].files.length, l[0].bytes]))));
    }
    const last = times.at(-1);
    check(last.length === 1 && last[0][1] === 3 && last[0][2] === 2, 'state versions: ' + JSON.stringify(times));
    await openSaves(page); await page.screenshot({ path: join(out, 'states.png') });
    check(await page.locator('.slot-versions li img').count() === 2, 'state pictures are missing');
    return { last };
  }),
]);
server.stop();
console.log('Pictures: ' + out);
process.exit(failures ? 1 : 0);
