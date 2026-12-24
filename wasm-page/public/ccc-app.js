/*
 * The page as Fate/EXTRA CCC alone: opened by the Windows launcher with ?ccc=quick, normal or dev.
 * It finds the imported game, starts it, and brings it to its own title menu with LOAD selected.
 *
 * The shortcut is a save state of that menu, made on this computer by the player's own game. It has
 * its own folder in the browser's storage, away from the player's slots and saves, and it is used only
 * while core, game, text patch, installed data and system settings are the ones it was made with.
 * Anything else, or any failure, starts the game the normal way and makes a new one at the title.
 *
 * The window title tells the launcher how far it is; index.html sets the first one.
 */
(() => {
  "use strict";
  const app = window.CCC_APP;
  if (!app) return;
  const GAME_ID = "NPJH50505", TITLE = "Fate/EXTRA CCC", STATE_DIR = "title-state", STATE = "/title-state/title.ppst";
  const html = document.documentElement, body = document.body;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const say = (way = "") => { app.title(way ? TITLE + " · " + way : TITLE); };
  let game = null, stateReady = "", quitting = false;

  /* ── What the player sees ─────────────────────────────────────── */
  function cover(on) { html.classList.toggle("ccc-cover", on); }
  // Back to the ordinary page, which knows how to import games and explain failures.
  function problem(message) {
    app.immersive = false;
    html.classList.remove("ccc-app", "ccc-cover");
    body.classList.remove("immersive-fullscreen");
    syncFullscreenOverlays();
    scheduleRuntimeResize(true);
    if (message) { activatePanelTab("library"); showToast(message, 20000); }
    say("需要處理");
  }
  app.failed = () => problem();
  function reveal() {
    cover(false);
    canvas.focus({ preventScroll: true });
    say();
  }

  /* ── The title state ──────────────────────────────────────────── */
  const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
  const digest = async data => hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
  const stateFolder = async () => (await opfsRoot()).getDirectoryHandle(STATE_DIR, { create: true });
  const readText = (FS, path) => { try { return new TextDecoder().decode(FS.readFile(path)); } catch (_) { return ""; } };
  async function stateKey(FS) {
    const memstick = detectMemstickDir(FS), system = []; // What the console tells a game when it starts.
    for (const name of ["ppsspp.ini", GAME_ID + "_ppsspp.ini"])
      system.push(readText(FS, memstick + "/PSP/SYSTEM/" + name).match(/^\s*(Language|ButtonPreference|DateFormat|TimeFormat|TimeZone|DayLightSavings)\s*=.*$/gm)?.map(line => line.replace(/\s/g, "")).sort() || []);
    // Data the game installed itself is the only thing it opens before the title.
    const installed = [];
    try {
      const dir = memstick + "/PSP/SAVEDATA/" + GAME_ID + "USERID";
      for (const name of FS.readdir(dir)) if (!name.startsWith(".")) installed.push([name, await digest(FS.readFile(dir + "/" + name))]);
    } catch (_) { /* Nothing installed. */ }
    return digest(JSON.stringify([1, BUILD_STAMP, game.name, game.size, game.lastModified, await digest(JSON.stringify(textPatches)), installed.sort(), system]));
  }
  // Runs after the game file is mounted and before the core starts. Writes the state where the core looks for it.
  app.prepare = async FS => {
    FS.mkdirTree("/" + STATE_DIR);
    if (app.mode === "normal") return;
    try {
      const folder = await stateFolder(), read = async name => (await folder.getFileHandle(name)).getFile();
      const made = JSON.parse(await (await read("title.json")).text());
      if (made.key !== await stateKey(FS)) return log("Title state: made for something else, not used.", "info");
      const data = new Uint8Array(await (await read("title.ppst")).arrayBuffer());
      if (await digest(data) !== made.sha256) return log("Title state: damaged, not used.", "warn");
      FS.writeFile(STATE, data);
      stateReady = made.key;
    } catch (error) { if (error.name !== "NotFoundError") log("Title state: " + error.message, "warn"); }
  };
  async function dropState() {
    stateReady = "";
    try { window.FS.unlink(STATE); } catch (_) {}
    try { await (await stateFolder()).removeEntry("title.json"); } catch (_) {}
  }
  async function makeState() {
    try {
      stateReady = "";
      if (!await request("titleSave")) throw new Error("the core did not save it");
      await persistFiles(window.FS, "title"); // The next start compares with the settings it finds in storage.
      const data = window.FS.readFile(STATE), key = await stateKey(window.FS), folder = await stateFolder();
      // The note is written last, so an interrupted write leaves no valid state.
      try { await folder.removeEntry("title.json"); } catch (_) {}
      await writeOpfsHandle(await folder.getFileHandle("title.ppst", { create: true }), data);
      await writeOpfsHandle(await folder.getFileHandle("title.json", { create: true }), JSON.stringify({ key, sha256: await digest(data) }));
      stateReady = key;
      log("Title state: stored, " + formatBytes(data.length) + ".", "ok");
    } catch (error) { log("Title state: not stored, " + error.message, "warn"); }
  }

  /* ── The way to the title ─────────────────────────────────────── */
  const MENU_LOAD = 8, DRIVING = 16, ARRIVED = 32, WORKED = 64; // See PPSSPP_TitleState in the core.
  const core = () => window.Module._PPSSPP_TitleState();
  const canDrive = () => typeof window.Module?._PPSSPP_TitleState === "function";
  const inGame = () => window.Module._PPSSPP_PanelScreen() === 1;
  async function until(test, ms) {
    for (const end = performance.now() + ms; !test();) {
      if (runtimeFailed) throw new Error("the emulator stopped");
      if (performance.now() > end) return false;
      await sleep(15);
    }
    return true;
  }
  async function request(name) {
    const count = core() >> 8;
    sendCore(name);
    return await until(() => core() >> 8 !== count, 8000) && !!(core() & WORKED);
  }
  // Resolves once the menu rests on LOAD. False when the game shows something this page does not know.
  async function arrive(ms) {
    await until(() => !(core() & DRIVING), ms);
    if (core() & ARRIVED && core() & MENU_LOAD) return true;
    sendCore("titleDrive", 0);
    return false;
  }
  async function loadTitle() {
    if (!stateReady || !(await coreAnswers(() => true))?.statesAllowed || !await request("titleLoad")) return false;
    holdGame(false);
    return arrive(4000);
  }
  // Skips what can be skipped. The game's own opening is a proper picture, so nothing is covered.
  async function driveToTitle() {
    if (!await until(inGame, 60000)) return false;
    sendCore("titleDrive", 1);
    if (!await coreAnswers(() => true)) return false;
    say("開場");
    cover(false);
    const there = await arrive(90000);
    if (there) await makeState();
    return there;
  }
  async function restartGame() {
    sendCore("restart");
    await sleep(200); // As in leaveGame: the old game counts as running until the core gets to it.
    return !!await coreAnswers(state => state.running && inGame(), 60000);
  }
  async function bootToTitle() {
    if (!await until(inGame, 60000) || !canDrive() || app.mode === "normal") return;
    if (stateReady) {
      say("讀取標題");
      if (await loadTitle()) return;
      log("Title state: did not lead to the title, starting the normal way.", "warn");
      await dropState();
      // A state that broke half-way makes the core restart by itself; one that led elsewhere needs asking.
      if (!await restartGame()) return;
    }
    await driveToTitle();
  }

  /* ── Leaving the game ─────────────────────────────────────────── */
  async function leave(question, text, run) {
    if (sessionLeaving || quitting || document.querySelector(".console-dialog")) return;
    const panel = window.PPSSPPImagePanel;
    holdGame(true);
    if (!await confirmUI(question + "\n還沒存檔的進度會消失。") || sessionLeaving || quitting) { if (!panel.pausing) holdGame(false); return; }
    sessionLeaving = true;
    try {
      panel.leaving("正在保存存檔…");
      if (runtimeReady && !runtimeFailed) {
        if (!await coreAnswers(() => true)) throw new Error("模擬器沒有回應");
        await storeSavesBeforeLeaving();
      }
      await run();
    } catch (error) {
      sessionLeaving = false;
      quitting = false;
      cover(false); say();
      log(text + "失敗：" + error.message, "err");
      const message = text + "失敗：" + error.message + "。可以再試一次。";
      if (panel.pausing) panel.leaving("", message); else { holdGame(false); showToast(message, 8000); }
    }
  }
  function closePanel() { sessionLeaving = false; window.PPSSPPImagePanel.toggle(false); holdGame(false); }
  app.toTitle = () => leave("回到遊戲標題？", "回到標題", async () => {
    cover(true);
    await sleep(250); // The fade.
    if (stateReady && stateReady === await stateKey(window.FS) && await loadTitle()) { closePanel(); return reveal(); }
    await dropState();
    if (!await restartGame()) throw new Error("遊戲沒有重新啟動");
    closePanel();
    await driveToTitle();
    reveal();
  });
  app.quit = () => leave("結束遊戲？", "結束遊戲", async () => {
    quitting = true;
    cover(true);
    await sleep(250);
    say("結束"); // The launcher closes the window if the browser does not let the page do it.
    window.close();
    await sleep(8000);
    throw new Error("視窗沒有關閉");
  });
  // Closing the window in any other way asks first. Saves on their way to storage are written either way.
  window.addEventListener("beforeunload", event => { if (app.immersive && !quitting && runtimeReady && !runtimeFailed) event.preventDefault(); });

  /* ── Window ───────────────────────────────────────────────────── */
  if (app.immersive) {
    body.classList.add("immersive-fullscreen");
    syncFullscreenOverlays();
    // Before the emulator and the browser see them. Chrome itself still handles F11.
    window.addEventListener("keydown", event => {
      if (!app.immersive) return;
      if (event.key === "F11") event.stopImmediatePropagation();
      if (event.key === "F4" && event.altKey) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.repeat && runtimeReady && !runtimeFailed) void app.quit(); else if (!event.repeat) window.close();
      }
    }, true);
    window.addEventListener("keyup", event => { if (app.immersive && event.key === "F11") event.stopImmediatePropagation(); }, true);
    let still = 0;
    const show = () => {
      if (!app.immersive) return;
      body.classList.remove("fs-cursor-hidden");
      clearTimeout(still);
      still = setTimeout(() => body.classList.add("fs-cursor-hidden"), 2000);
    };
    body.classList.add("fs-cursor-hidden");
    for (const type of ["mousemove", "pointerdown"]) window.addEventListener(type, event => { if (event.movementX || event.movementY || type === "pointerdown") show(); }, { passive: true });
  }

  /* ── Start ────────────────────────────────────────────────────── */
  // The copy imported last, in case an older one is still in the library.
  async function findGame() {
    let best = null;
    for (const { path } of await opfsWalk(OPFS_GAMES_DIR, "", false)) {
      if ((await ensureGameMetadata(path)).discId?.replace("-", "") !== GAME_ID) continue;
      const { size, lastModified } = await opfsGetGameFile(path);
      if (size && !(best?.lastModified > lastModified)) best = { name: path, size, lastModified };
    }
    return best;
  }
  async function begin() {
    if (!hasOPFS()) return problem("這個瀏覽器不能儲存遊戲，請改用 Google Chrome。");
    game = await findGame();
    if (!game) return problem("還沒有匯入 CCC。把遊戲 ISO 拖進這個畫面，匯入後按「開始遊戲」。");
    if (!await holdPlayLock(game.name)) return problem("CCC 已經在另一個視窗開著。先關掉那個視窗，再重新啟動。");
    await playOrMountStoredGame(game.name);
    if (!await until(() => runtimeReady, 125000)) return;
    // The frame rate and speed that a developer left on the picture.
    if (app.immersive && await coreAnswers(() => true) && JSON.parse(window.Module.ccall("PPSSPP_PanelState", "string")).status) sendCore("status", 0);
    await bootToTitle();
    reveal();
  }
  begin().catch(error => {
    log("CCC start: " + (error.stack || error), "err");
    if (!runtimeFailed) problem("CCC 沒有啟動：" + error.message);
  });
})();
