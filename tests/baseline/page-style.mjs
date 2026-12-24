#!/usr/bin/env node
// The everyday page: three tabs, Traditional Chinese, developer pages behind one switch.
// Usage: node page-style.mjs   (same environment variables as run.mjs)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, root, sleep, startServer } from './lib.mjs';

const out = join(root, 'artifacts/baseline', 'page-style-' + new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(out, { recursive: true });
const demos = [join(root, 'deps/ppsspp-wasm/pspautotests/demos'), join(root, 'runtime/homebrew')].find(existsSync);
const dir = mkdtempSync(join(tmpdir(), 'ppsspp-style-')), cube = join(dir, 'cube.iso'), saves = join(dir, 'saves.ppsspp');
execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [join(root, 'tests/baseline/fixtures.py'), join(demos, 'cube.pbp'), cube, '--id', 'TEST00002', '--title', '測試方塊']);
writeFileSync(saves, JSON.stringify({ version: 1, files: [{ path: '/home/web_user/.config/ppsspp/PSP/SAVEDATA/TEST00002DATA/DATA.BIN', data: 'YQ==' }] }));
const server = await startServer(Number(process.env.PORT || 8394));
const check = (condition, message) => { if (!condition) throw new Error(message); };
const browser = await launch();
let code = 0;
try {
  const page = await browser.context.newPage();
  await page.setViewportSize({ width: 1600, height: 900 });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  const ready = () => page.waitForFunction(() => window.crossOriginIsolated && window.PPSSPPImport, null, { timeout: 30000 }).then(() => sleep(500));
  const tabs = () => page.locator('.tab:visible').allTextContents().then(list => list.map(t => t.trim()));
  const shot = name => page.screenshot({ path: join(out, name + '.png') });
  await page.goto(server.url); await ready();
  check((await tabs()).join() === '遊戲庫,存檔,關於', 'everyday tabs: ' + await tabs());
  check(!await page.locator('#demoSection').isVisible() && await page.locator('.console-hints').isVisible(), 'button hints stay in view, demos do not');
  await page.setInputFiles('#libraryImportFile', [cube, saves]);
  await page.waitForFunction(() => document.getElementById('easyImport').dataset.state === 'done', null, { timeout: 30000 });
  await sleep(500); await shot('imported');
  await page.reload(); await ready();
  // Frames drawn by the background within half a second: it must stop working, not only disappear.
  const moving = async () => { const frames = () => page.evaluate(() => PPSSPPScene.stats.frames); const before = await frames(); await sleep(500); return await frames() - before > 2; };
  check(await moving(), 'the background moves on the menu');
  await page.evaluate(() => { document.body.classList.add('menu-motion-off'); }); check(!await moving(), 'the animation switch stops it');
  await page.evaluate(() => { document.body.classList.remove('menu-motion-off'); }); check(await moving(), 'and starts it again');
  await page.emulateMedia({ reducedMotion: 'reduce' }); await sleep(100); check(!await moving(), 'reduced motion stops it');
  await page.emulateMedia({ reducedMotion: 'no-preference' }); await sleep(100);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  check(!await moving(), 'a hidden tab stops it');
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); }); check(await moving(), 'a visible tab resumes it');
  // Names that stay as they are; everything else on the everyday pages is Chinese.
  const allowed = /PPSSPP(\.org| Web)?|ppsspp-wasm|root-hunter|Henrik Rydgård|TEST00002(?:DATA)?|cube\.iso|ISO|Hz|MB|KB|BIOS|PSP|\bPS\b|WEB|PlayDreamCreate|ZIP|LB \/ RB|A–Z|Z–A/g;
  const chinese = async where => {
    const text = (await page.locator('body').innerText()).replace(allowed, '');
    check(!/[A-Za-z]{2,}/.test(text), where + ' still has English: ' + text.match(/.*[A-Za-z]{2,}.*/g));
  };
  for (const tab of ['library', 'saves', 'about']) {
    await page.click(`.tab[data-tab="${tab}"]`); await sleep(400); await shot(tab);
    await chinese(tab);
  }
  for (const [tab, tile, close] of [['library', '#libraryGrid .collection-tile', '#gameInfoCloseBtn'], ['saves', '#savesList .collection-tile', '#saveInfoCloseBtn']]) {
    await page.click(`.tab[data-tab="${tab}"]`); await page.click(tile); await sleep(500); await shot(tab + '-details');
    if (tab === 'saves') await page.click('.save-slot summary');
    await chinese(tab + ' details'); await page.click(close);
  }
  // Errors can still send people to a developer page while the switch is off.
  await page.evaluate(() => activatePanelTab('storage'));
  check((await tabs()).join() === '遊戲庫,存檔,儲存空間,關於', 'an opened developer page shows its tab');
  await page.click('.tab[data-tab="about"]');
  check((await tabs()).length === 3, 'and leaves again');
  await page.click('#devModeToggle');
  check((await tabs()).length === 11, 'developer mode shows all pages');
  await page.reload(); await ready();
  check((await tabs()).length === 11, 'developer mode is remembered');
  for (const tab of ['network', 'shared', 'server', 'drive', 'storage', 'achievements', 'info', 'log']) { await page.click(`.tab[data-tab="${tab}"]`); await sleep(350); await shot('dev-' + tab); }
  await page.click('.tab[data-tab="about"]'); await page.click('#devModeToggle');
  check((await tabs()).length === 3, 'developer mode turns off');
  await page.click('.tab[data-tab="library"]'); await page.click('#libraryGrid .collection-tile'); await page.click('#gameInfoPlayBtn');
  await sleep(150); await shot('loading');
  check(!await moving(), 'the background stops as soon as a game is launched');
  await page.waitForFunction(() => runtimeReady || runtimeFailed, null, { timeout: 120000 }); await sleep(2500); await shot('playing');
  check(!await moving(), 'the background does nothing while a game runs');
  await page.keyboard.press('F1'); await sleep(900); await shot('session'); await chinese('a paused session');
  check(await moving(), 'the background returns with the menu while the game is paused');
  await page.evaluate(() => document.body.classList.remove('session-suspended'));
  check(!await moving(), 'it stays still while a game keeps running behind the menu');
  await page.evaluate(() => document.body.classList.add('session-suspended'));
  await page.setViewportSize({ width: 390, height: 800 }); await page.click('.tab[data-tab="library"]'); await sleep(400); await shot('phone');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll on a phone');
  check(!errors.length, errors.join());
  console.log('PASS page-style ' + out);
} catch (error) { code = 1; console.log('FAIL page-style ' + error.message + ' ' + out); }
await Promise.race([browser.close().catch(() => {}), sleep(5000)]);
server.stop();
process.exit(code);
