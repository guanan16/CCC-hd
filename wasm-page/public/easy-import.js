/** One-drop import (Traditional Chinese): works out what each file is, pairs packs with games,
 *  installs everything and offers one button to play. Nothing leaves this browser. */
(() => {
  "use strict";
  const ID = /(?<![A-Z0-9])[A-Z]{4}[0-9]{5}(?![0-9])/, ID_ONLY = /^[A-Z]{4}[0-9]{5}$/;
  const GB = 1024 ** 3, MB = 1024 ** 2, CHUNK = 8 * MB;
  const MAX_WALK = 60000, MAX_DEPTH = 2;
  const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;
  const DISC = /\.(iso|cso|chd|ppsspp)$/i;
  const TEXTURE = /\.(png|dds|ktx2|zim)$/i;
  // Errors made with say() are already written for the player; anything else goes through explain().
  const say = message => Object.assign(new Error(message), { plain: true });
  const decode = bytes => new TextDecoder().decode(bytes);
  const bytesOf = async (blob, from = 0, to = blob.size) => new Uint8Array(await blob.slice(from, to).arrayBuffer());
  const baseName = path => path.split("/").pop();
  const parentName = path => path.split("/").slice(-2, -1)[0] || "";

  /* ── Disc images ──────────────────────────────────────────────── */
  async function inflateBlock(bytes, size) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const out = new Uint8Array(size);
    let at = 0;
    try {
      while (at < size) {
        const { value, done } = await reader.read();
        if (done) break;
        const part = value.subarray(0, size - at);
        out.set(part, at); at += part.length;
      }
    } catch (error) { if (at < size) throw error; } // Alignment padding may follow the data.
    finally { reader.cancel().catch(() => {}); }
    if (at !== size) throw new Error("Truncated CSO block");
    return out;
  }
  // Presents a CSO as the ISO inside it, reading only the blocks that are asked for.
  async function openCso(file) {
    const head = new DataView((await bytesOf(file, 0, 24)).buffer);
    const size = Number(head.getBigUint64(8, true)), block = head.getUint32(16, true), version = head.getUint8(20), shift = head.getUint8(21);
    const blocks = Math.ceil(size / block), indexEnd = 24 + (blocks + 1) * 4;
    if (!size || block < 2048 || block > MB || (block & (block - 1)) || version > 1 || shift > 16) throw say("這種 CSO 格式不支援，請改用 ISO。");
    if (indexEnd > file.size) throw say("檔案不完整，可能沒有下載或複製完。");
    const index = new DataView((await bytesOf(file, 24, indexEnd)).buffer);
    const offset = n => (index.getUint32(n * 4, true) & 0x7fffffff) * 2 ** shift;
    if (offset(blocks) > file.size) throw say("檔案不完整，可能沒有下載或複製完。");
    const read = async (from, to) => {
      const out = new Uint8Array(Math.max(0, Math.min(to, size) - from));
      for (let n = Math.floor(from / block); n * block < from + out.length; n++) {
        const raw = await bytesOf(file, offset(n), offset(n + 1)), want = Math.min(block, size - n * block);
        const data = index.getUint32(n * 4, true) & 0x80000000 ? raw.subarray(0, want) : await inflateBlock(raw, want);
        const start = Math.max(from, n * block), end = Math.min(from + out.length, n * block + want);
        out.set(data.subarray(start - n * block, end - n * block), start - from);
      }
      return out;
    };
    return { size, slice: (from, to) => ({ arrayBuffer: async () => (await read(from, to)).buffer }) };
  }
  const openDisc = async file => decode(await bytesOf(file, 0, 4)) === "CISO" ? openCso(file) : file;

  async function readDisc(disc) {
    const head = await bytesOf(disc, 32768, 32768 + 2048).catch(() => new Uint8Array());
    if (decode(head.subarray(1, 6)) !== "CD001") return null;
    let sfo = null;
    try { sfo = await isoFindBlobEntry(disc, "PSP_GAME/PARAM.SFO"); } catch (_) {}
    if (!sfo) throw say("這是光碟映像檔，但不是 PSP 遊戲，或檔案已損壞。");
    const sectors = new DataView(head.buffer, head.byteOffset).getUint32(80, true);
    return { id: gameId(parsePsfString(sfo, "DISC_ID")), title: parsePsfString(sfo, "TITLE"), short: sectors * 2048 > disc.size };
  }
  const gameId = text => String(text || "").toUpperCase().replace(/^([A-Z]{4})-/, "$1").match(ID)?.[0] || "";

  /* ── ZIP directory ────────────────────────────────────────────── */
  const CRC = Uint32Array.from({ length: 256 }, (_, v) => { for (let i = 0; i < 8; i++) v = v >>> 1 ^ (v & 1 ? 0xedb88320 : 0); return v >>> 0; });
  const crcStep = (crc, bytes) => { for (let i = 0; i < bytes.length; i++) crc = crc >>> 8 ^ CRC[(crc ^ bytes[i]) & 255]; return crc; };

  async function zipEntries(file, ctx) {
    const broken = () => say("ZIP 不完整或已損壞，請重新下載。");
    const tail = new DataView((await bytesOf(file, Math.max(0, file.size - 65557))).buffer);
    let end = tail.byteLength - 22;
    while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 || end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
    if (end < 0) throw broken();
    if (tail.getUint16(end + 4, true)) throw say("這是分割壓縮檔的其中一份，請先解壓縮。");
    const length = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
    if (start === 0xffffffff) throw say("ZIP 超過 4 GB，請先解壓縮。");
    if (length > 64 * MB || start + length > file.size) throw broken();
    const dir = await bytesOf(file, start, start + length), view = new DataView(dir.buffer), entries = [];
    for (let at = 0; at < length;) {
      if (at + 46 > length || view.getUint32(at, true) !== 0x02014b50) throw broken();
      const u16 = n => view.getUint16(at + n, true), u32 = n => view.getUint32(at + n, true);
      const raw = dir.subarray(at + 46, at + 46 + u16(28));
      let path;
      try { path = new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch (_) { path = new TextDecoder("gb18030").decode(raw); }
      path = path.replaceAll("\\", "/");
      const entry = { path, size: u32(24), flags: u16(8), method: u16(10), crc: u32(16), packed: u32(20), local: u32(42) };
      at += 46 + u16(28) + u16(30) + u16(32);
      if (path.endsWith("/") || JUNK.test(path)) continue;
      try { PPSSPPDemos.safePath(path); } catch (_) { throw say("ZIP 裡有不安全的路徑，已停止匯入。"); }
      entry.blob = () => zipBlob(file, entry, ctx);
      entries.push(entry);
    }
    if (entries.some(e => e.flags & 1)) throw say("ZIP 有密碼，請先解壓縮。");
    if (entries.some(e => ![0, 8].includes(e.method))) throw say("ZIP 的壓縮方式不支援，請先解壓縮。");
    return entries;
  }
  // Stored entries are read in place. Large compressed ones go through a temporary browser file.
  async function zipBlob(file, entry, ctx) {
    const broken = () => say("ZIP 內的「" + baseName(entry.path) + "」已損壞，請重新下載。");
    const head = new DataView((await bytesOf(file, entry.local, entry.local + 30)).buffer);
    if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw broken();
    const at = entry.local + 30 + head.getUint16(26, true) + head.getUint16(28, true), data = file.slice(at, at + entry.packed);
    if (data.size !== entry.packed) throw broken();
    if (entry.method === 0) return data;
    const large = entry.size > 64 * MB;
    let target = null, sink = null;
    if (large) {
      await needSpace(entry.size);
      target = await (await tempDir(true)).getFileHandle(crypto.randomUUID(), { create: true });
      sink = await target.createWritable();
    }
    const parts = [], reader = data.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    let crc = 0xffffffff, done = 0;
    try {
      for (;;) {
        ctx.check();
        const part = await reader.read().catch(() => { throw broken(); });
        if (part.done) break;
        done += part.value.length;
        if (done > entry.size) throw broken();
        crc = crcStep(crc, part.value);
        if (large) { await sink.write(part.value); ctx.progress("正在解壓縮 " + baseName(entry.path), done, entry.size); }
        else parts.push(part.value);
      }
      if (done !== entry.size || (crc ^ 0xffffffff) >>> 0 !== entry.crc) throw broken();
      if (!large) return new Blob(parts);
      await sink.close();
      return await target.getFile();
    } catch (error) {
      reader.cancel().catch(() => {});
      await sink?.abort().catch(() => {});
      throw error;
    }
  }
  async function tempDir(create) { return (await opfsRoot()).getDirectoryHandle("import-temp", { create }); }
  async function clearTemp() { try { await (await opfsRoot()).removeEntry("import-temp", { recursive: true }); } catch (_) {} }

  /* ── Recognition ──────────────────────────────────────────────── */
  // Sorts paths into texture folders, save folders, EBOOT folders and single files.
  function group(entries, zipped = false) {
    const dirs = new Map();
    for (const entry of entries) {
      const parts = entry.path.split("/"); parts.pop();
      const dir = parts.join("/");
      if (!dirs.has(dir)) dirs.set(dir, []);
      dirs.get(dir).push(entry);
    }
    const names = dir => dirs.get(dir).map(e => baseName(e.path).toLowerCase());
    const roots = [];
    const inside = (path, root) => root === "" || path === root || path.startsWith(root + "/");
    const claim = (kind, root) => { if (!roots.some(r => inside(root, r.root))) roots.push({ kind, root, entries: [] }); };
    const ordered = [...dirs.keys()].sort((a, b) => a.length - b.length);
    // Files picked one by one share no folder, so an EBOOT.PBP among them stands alone.
    for (const dir of ordered) {
      const list = names(dir), name = baseName(dir), parent = parentName(dir);
      if (list.includes("textures.ini")) claim("textures", dir);
      else if (list.includes("param.sfo") && ID.test(name.toUpperCase().slice(0, 9))) claim("save", dir);
      else if (list.includes("eboot.pbp") && (dir || zipped)) claim("package", dir);
      else if (ID_ONLY.test(name.toUpperCase()) && (list.some(n => TEXTURE.test(n)) || (parent.toUpperCase() === "TEXTURES" && !list.includes("textures.zip")))) claim("textures", dir);
    }
    const files = [];
    for (const entry of entries) {
      const root = !DISC.test(entry.path) && roots.find(r => inside(entry.path, r.root));
      if (root) root.entries.push(entry); else files.push(entry);
    }
    return { roots, files };
  }

  function packHints(text) {
    const section = text.match(/^\s*\[games\]\s*$([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/mi)?.[1] || "";
    return [...section.matchAll(/^\s*([A-Z]{4}[0-9]{5})\s*=/gmi)].map(m => m[1].toUpperCase());
  }
  const relative = (root, path) => root ? path.slice(root.length + 1) : path;

  async function readPack(root, source) {
    const entries = root.entries.map(e => ({ ...e, name: relative(root.root, e.path) }));
    const size = entries.reduce((n, e) => n + e.size, 0), ini = entries.find(e => e.name.toLowerCase() === "textures.ini");
    const item = { kind: "pack", name: source.name, size, count: entries.length, modified: source.modified || 0,
      hints: [gameId(baseName(root.root)), ...(ini ? packHints(await (await ini.blob()).text()) : []), gameId(source.name)].filter(Boolean) };
    // PPSSPP reads a ZIP with textures.ini at its root directly, whatever its size.
    if (source.zip && root.root === "" && ini?.name === "textures.ini") {
      if (source.zip.size >= 2 * GB) throw say("材質包超過 2 GB，瀏覽器版放不下。");
      Object.assign(item, { archive: source.zip, size: source.zip.size });
      const patch = entries.find(e => e.name === "text-patch.json");
      if (patch) try { item.isoSize = JSON.parse(await (await patch.blob()).text()).isoSize; } catch (_) {}
    } else {
      if (source.zip && root.root && size > PPSSPPTextures.MAX_BYTES) throw say("材質包超過 512 MB 而且外面多包了一層資料夾。請解壓縮後，進到有 textures.ini 的那一層，全選再重新壓成 ZIP。");
      if (size > PPSSPPTextures.MAX_BYTES || entries.length > 20000) throw say("材質資料夾太大。請進到有 textures.ini 的那一層，全選壓成一個 ZIP（要小於 2 GB）再拖進來。");
      item.entries = entries;
    }
    return item;
  }

  async function readSaves(roots, source) {
    const files = [];
    let title = "";
    const ids = new Set();
    for (const root of roots) {
      const slot = baseName(root.root);
      ids.add(gameId(slot.slice(0, 9)));
      for (const entry of root.entries) {
        const name = relative(root.root, entry.path);
        if (name.includes("/")) continue;
        const data = await bytesOf(await entry.blob());
        if (/^param\.sfo$/i.test(name)) title ||= parsePsfString(data, "TITLE");
        files.push({ path: "PSP/SAVEDATA/" + slot + "/" + name, data });
      }
    }
    return { kind: "save", name: source.name, title, ids: [...ids], files, size: files.reduce((n, f) => n + f.data.length, 0) };
  }
  // The emulator's own backup. Only saves are taken from it, never settings or other paths.
  function readBundle(bundle, name) {
    const files = [], ids = new Set();
    for (const { path, data } of bundle.files) {
      const clean = String(path).match(/(?:^|\/)PSP\/(SAVEDATA\/[^/\\]+\/[^/\\]+|PPSSPP_STATE\/[^/\\]+)$/i)?.[1];
      if (!clean || typeof data !== "string" || clean.split("/").some(p => p === "." || p === "..")) continue;
      files.push({ path: "PSP/" + clean, data: base64ToBytes(data) });
      const id = gameId(clean.split("/")[1].slice(0, 9)); if (id) ids.add(id);
    }
    if (!files.length) throw say("這個備份裡沒有遊戲存檔。");
    return { kind: "save", name, title: "", ids: [...ids], files, size: files.reduce((n, f) => n + f.data.length, 0) };
  }

  async function readPackage(root, source) {
    const boot = root.entries.find(e => /^eboot\.pbp$/i.test(relative(root.root, e.path)));
    const size = root.entries.reduce((n, e) => n + e.size, 0);
    if (size > 512 * MB && root.entries.length > 1) throw say("EBOOT 資料夾超過 512 MB，請只拖入 EBOOT.PBP。");
    const item = await readPbp(await boot.blob(), baseName(root.root) || source.name);
    if (root.entries.length > 1) item.companions = root.entries.map(e => ({ ...e, name: relative(root.root, e.path) }));
    return Object.assign(item, { size });
  }
  async function readPbp(file, name) {
    const view = new DataView((await bytesOf(file, 0, 40)).buffer);
    if (view.byteLength < 40 || view.getUint32(36, true) > file.size) throw say("檔案不完整，可能沒有下載或複製完。");
    const disc = decode(await bytesOf(file, view.getUint32(36, true), view.getUint32(36, true) + 8));
    if (/^PS(ISO|TITLE)IMG/.test(disc) || /^PSISO|^PSTITLE/.test(disc)) throw say("這是 PS1 遊戲，PPSSPP 只能玩 PSP 遊戲。");
    const meta = await extractPbpMetadata(name, file);
    return { kind: "game", file, size: file.size, ext: "pbp", id: gameId(meta.discId), title: meta.title, name };
  }

  async function readFile(file, path, ctx, depth) {
    const name = baseName(path), source = { name, modified: file.lastModified };
    if (/\.(crdownload|part|partial|download|opdownload)$/i.test(name)) throw say("還沒下載完，請等下載結束。");
    if (/\.(z\d\d|r\d\d|part\d+\.rar|\d{3})$/i.test(name)) throw say("這是分割壓縮檔的其中一份，請先解壓縮。");
    if (!file.size) throw say("這是空的檔案，可能沒有下載完。");
    const head = await bytesOf(file, 0, 8), magic = String.fromCharCode(...head);
    if (magic.startsWith("PK")) return readZip(file, path, ctx, depth);
    if (magic.startsWith("Rar!") || magic.startsWith("7z\xbc\xaf")) throw say((magic[0] === "R" ? "RAR" : "7z") + " 要先解壓縮，再把裡面的檔案拖進來。");
    if (magic.startsWith("ZISO") || magic.startsWith("DAX") || magic.startsWith("JISO")) throw say("這種壓縮光碟格式不支援，請改用 ISO 或 CSO。");
    if (magic.startsWith("\0PBP")) return [await readPbp(file, /^eboot\.pbp$/i.test(name) ? parentName(path) || name : name)];
    if (magic === "MComprHD") return [{ kind: "game", file, size: file.size, ext: "chd", id: "", title: prettyGameName(name), name }];
    if (magic.startsWith("\x7fELF") || magic.startsWith("~PSP")) return [{ kind: "game", file, size: file.size, ext: magic[0] === "~" ? "prx" : "elf", id: "", title: prettyGameName(name), name }];
    const cso = magic.startsWith("CISO"), disc = await readDisc(await openDisc(file));
    if (disc) return [{ kind: "game", file, size: file.size, ext: cso ? "cso" : "iso", ...disc, title: disc.title || prettyGameName(name), name }];
    if (/\.(iso|cso)$/i.test(name)) throw say("不是有效的 PSP 光碟映像檔，可能沒有下載完或已損壞。");
    if (/\.(ppsspp|json)$/i.test(name)) {
      let bundle = null;
      try { bundle = JSON.parse(await file.text()); } catch (_) {}
      if (Array.isArray(bundle?.files)) return [readBundle(bundle, name)];
      if (/\.ppsspp$/i.test(name)) throw say("存檔備份已損壞。");
    }
    return [];
  }
  async function readZip(file, path, ctx, depth) {
    const entries = await zipEntries(file, ctx);
    const items = await readEntries(entries, { name: baseName(path), zip: file, modified: file.lastModified, prefix: path.replace(/\.zip$/i, "") + "/" }, ctx, depth + 1);
    if (!items.length) throw say("ZIP 裡沒有 PSP 遊戲、材質包或存檔。");
    return items;
  }

  async function readEntries(entries, source, ctx, depth = 0) {
    const { roots, files } = group(entries, !!source.zip), items = [];
    const attempt = async (name, run) => {
      ctx.check();
      try { items.push(...[await run()].flat()); }
      catch (error) { if (error.cancelled) throw error; items.push({ kind: "bad", name, error: explain(error) }); }
    };
    for (const root of roots) {
      const from = { ...source, name: baseName(root.root) || source.name };
      if (root.kind === "textures") await attempt(from.name, () => readPack(root, from));
      if (root.kind === "package") await attempt(from.name, () => readPackage(root, from));
    }
    const saves = roots.filter(r => r.kind === "save");
    if (saves.length) await attempt(source.name, () => readSaves(saves, { ...source, name: saves.length === 1 ? baseName(saves[0].root) : source.name }));
    // Inside an archive only files that can matter are unpacked; loose files are all looked at.
    const wanted = files.filter(f => !source.zip || /\.(iso|cso|chd|pbp|elf|prx|zip|ppsspp)$/i.test(f.path));
    for (const entry of wanted) {
      if (depth >= MAX_DEPTH && /\.zip$/i.test(entry.path)) continue;
      const before = items.length;
      ctx.progress("正在辨識 " + baseName(entry.path));
      // The folder or ZIP around a file often carries the game ID, so keep it in the path.
      await attempt(baseName(entry.path), async () => readFile(await entry.blob(), (source.prefix || "") + entry.path, ctx, depth));
      for (const item of items.slice(before)) if (item.kind === "pack") item.hints.push(...[gameId(parentName(entry.path))].filter(Boolean));
      if (items.length === before && !source.zip && !entry.path.includes("/")) items.push({ kind: "bad", name: baseName(entry.path), error: "不是 PSP 遊戲、材質包或存檔。" });
    }
    return items;
  }

  /* ── Plan: compare with what is installed ─────────────────────── */
  async function sameContent(a, b, ctx, label) {
    if (a.size !== b.size) return false;
    for (let at = 0; at < a.size; at += CHUNK) {
      ctx.check();
      ctx.progress("正在比對 " + label, at, a.size);
      const [x, y] = await Promise.all([bytesOf(a, at, at + CHUNK), bytesOf(b, at, at + CHUNK)]);
      const n = x.length & ~7, p = new BigUint64Array(x.buffer, 0, n / 8), q = new BigUint64Array(y.buffer, 0, n / 8);
      for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
      for (let i = n; i < x.length; i++) if (x[i] !== y[i]) return false;
    }
    return true;
  }
  // Which game a texture pack belongs to: its own IDs first, then the disc its text patch was made for,
  // then the only game there is. Returns "" when the player has to say.
  function matchPack(pack, games) {
    const known = pack.hints.find(id => games.some(g => g.id === id));
    if (known || pack.hints.length) return known || pack.hints[0];
    const sized = games.filter(g => g.id && g.size === pack.isoSize);
    if (sized.length === 1) return sized[0].id;
    const ids = [...new Set(games.map(g => g.id).filter(Boolean))];
    return ids.length === 1 ? ids[0] : "";
  }
  const slotOf = path => path.split("/").slice(0, path.startsWith("PSP/SAVEDATA/") ? 3 : 4).join("/");
  const memstick = () => window.FS ? detectMemstickDir(window.FS) : PERSIST_ROOTS[0];
  async function currentSave(path) {
    const full = memstick() + "/" + path;
    try { if (window.FS) return window.FS.readFile(full); } catch (_) {}
    try { return await opfsRead(full); } catch (error) { if (error.name === "NotFoundError") return null; throw error; }
  }
  const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  async function plan(items, ctx) {
    const library = [];
    for (const { path, size } of await opfsWalk(OPFS_GAMES_DIR, "", false)) {
      if (!size) continue; // Left behind by an interrupted copy.
      const meta = await ensureGameMetadata(path);
      library.push({ stored: path, size, id: gameId(meta.discId), title: meta.title || prettyGameName(path) });
    }
    const unique = [];
    for (const item of items) {
      if (item.kind === "game") {
        const file = item.file;
        const twin = unique.find(o => o.kind === "game" && o.file.size === file.size);
        if (twin && await sameContent(twin.file, file, ctx, item.title)) continue;
        for (const game of library.filter(g => g.size === file.size)) {
          if (await sameContent(await opfsGetGameFile(game.stored), file, ctx, item.title)) { item.same = true; item.stored = game.stored; item.title = game.title; break; }
        }
        const old = !item.same && item.id && library.find(g => g.id === item.id);
        if (old) {
          item.replaces = old.stored;
          item.ask = { text: "遊戲庫已有同一款遊戲的另一個版本。", options: [["add", "兩個都留"], ["replace", "換掉舊的"]] };
          item.choice = "add";
        }
      }
      unique.push(item);
    }
    const games = [...library, ...unique.filter(i => i.kind === "game" && !i.same)];
    const installed = await textureOperation(root => PPSSPPTextures.list(root));
    for (const item of unique.filter(i => i.kind === "pack")) {
      item.id = matchPack(item, games);
      if (!item.id) {
        const options = games.filter((g, i) => g.id && games.findIndex(o => o.id === g.id) === i)
          .map(g => [g.id, g.title + (installed.some(p => p.id === g.id) ? "（會換掉現有的材質包）" : "")]);
        if (!options.length) { Object.assign(item, { kind: "bad", error: games.length ? "讀不出遊戲編號，無法配對這個材質包。" : "看不出是哪款遊戲的材質包，請把遊戲一起拖進來。" }); continue; }
        item.ask = { text: "這是哪一款遊戲的材質包？", options: [["", "請選擇"], ...options] };
        item.choice = "";
      }
    }
    // Two packs cannot be active for one game: keep the newest unless the player says otherwise.
    for (const item of unique.filter(i => i.kind === "pack" && i.id)) {
      item.game = games.find(g => g.id === item.id)?.title || "";
      const rivals = unique.filter(i => i.kind === "pack" && i.id === item.id);
      const old = installed.find(p => p.id === item.id);
      if (old?.archive && item.archive && old.bytes === item.archive.size
        && await sameContent(await textureOperation(root => storedArchive(root, old)), item.archive, ctx, "材質包")) { item.same = true; continue; }
      const oldCount = old ? old.fileCount ?? old.files.length : 0;
      if (rivals.length > 1) {
        const newest = rivals.reduce((a, b) => b.modified > a.modified ? b : a);
        item.ask = { text: "有 " + rivals.length + " 個材質包是給同一款遊戲的，只能用一個。", options: [["install", "用這個"], ["skip", "不用"]], one: item.id };
        item.choice = item === newest ? "install" : "skip";
      } else if (old) {
        const partial = item.count * 4 < oldCount;
        item.ask = { text: partial ? `這包只有 ${item.count.toLocaleString()} 個檔案，已安裝的有 ${oldCount.toLocaleString()} 個，可能只是一部分。` : "這款遊戲已經有材質包。",
          options: [["install", "換成這包"], ["skip", "保留原來的"]] };
        item.choice = partial ? "skip" : "install";
      }
    }
    for (const item of unique.filter(i => i.kind === "save")) {
      const slots = new Map();
      for (const file of item.files) {
        const slot = slotOf(file.path), old = await currentSave(file.path);
        const state = old === null ? "new" : equal(old, file.data) ? "same" : "differs";
        if (!slots.has(slot)) slots.set(slot, []);
        slots.get(slot).push(state);
      }
      // Files of one slot belong together, so a slot is taken or left as a whole.
      const all = [...slots];
      item.slots = all.length;
      item.clash = all.filter(([, s]) => s.some(v => v !== "new") && s.some(v => v !== "same")).map(([slot]) => slot);
      item.fresh = all.filter(([, s]) => s.every(v => v === "new")).map(([slot]) => slot);
      item.same = !item.clash.length && !item.fresh.length;
      item.game = item.ids.map(id => games.find(g => g.id === id)?.title).find(Boolean) || item.title || item.ids[0] || "";
      if (item.clash.length) {
        item.ask = { text: `有 ${item.clash.length} 個存檔和現在的進度不同。`, options: [["keep", "保留現在的進度"], ["replace", "換成匯入的（先下載備份）"]] };
        item.choice = "keep";
      }
    }
    const order = { game: 0, pack: 1, save: 2, bad: 3 };
    return unique.sort((a, b) => order[a.kind] - order[b.kind]);
  }
  async function storedArchive(root, pack) {
    const dir = await (await root.getDirectoryHandle(pack.id)).getDirectoryHandle(pack.generation);
    return (await dir.getFileHandle(pack.files[0].name)).getFile();
  }

  /* ── Install ──────────────────────────────────────────────────── */
  async function needSpace(bytes) {
    let estimate;
    try { estimate = await navigator.storage.estimate(); } catch (_) { return; }
    const free = (estimate.quota || 0) - (estimate.usage || 0);
    if (estimate.quota && bytes > free) throw say(`空間不足：需要 ${formatBytes(bytes)}，瀏覽器只剩 ${formatBytes(Math.max(0, free))}。請清出硬碟空間，或刪掉不玩的遊戲。`);
  }
  const willRun = item => item.kind !== "bad" && !item.same && item.choice !== "skip"
    && !(item.kind === "save" && !item.fresh.length && item.choice !== "replace");

  async function storeName(item) {
    const taken = new Set((await opfsWalk(OPFS_GAMES_DIR, "", false)).filter(g => g.size).map(g => g.path));
    // Characters outside ASCII are not kept in stored names, so prefer the game ID for those.
    const plain = item.name.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9._-]/g, "_");
    const stem = /[^\x20-\x7e]/.test(item.name) || !/[a-zA-Z0-9]/.test(plain) || /^eboot$/i.test(plain) ? item.id || plain.replace(/_+/g, "_") : plain;
    for (let n = 1; ; n++) { const name = stem + (n > 1 ? "_" + n : "") + "." + item.ext; if (!taken.has(name)) return name; }
  }
  async function installGame(item, progress) {
    const name = await storeName(item);
    try {
      if (item.companions) {
        const files = [];
        for (const entry of item.companions) files.push({ name: entry.name, data: await bytesOf(await entry.blob()) });
        await installGameArchive({ name, files }, name, event => event.total && progress(event.completed, event.total));
      } else await opfsPutGame(name, item.file, progress);
    } catch (error) {
      try { await opfsDeleteGame(name); } catch (_) {}
      throw error;
    }
    if (item.choice === "replace") {
      if (isPreloadFavorite(item.replaces)) setPreloadFavorite(name, true);
      setPreloadFavorite(item.replaces, false);
      await opfsDeleteGame(item.replaces);
    }
    item.stored = name;
  }
  async function installPack(item, progress) {
    const id = item.id || item.choice;
    const entries = item.archive ? [{ name: "textures.zip", file: item.archive }]
      : await Promise.all(item.entries.map(async e => ({ name: e.name, file: await e.blob() })));
    const ready = PPSSPPTextures.prepare(entries, id, !!item.archive);
    await textureOperation(root => PPSSPPTextures.install(root, ready, progress));
    item.id = id;
    item.game ||= item.ask?.options.find(([value]) => value === id)?.[1] || "";
  }
  async function installSave(item, progress) {
    const slots = new Set([...item.fresh, ...(item.choice === "replace" ? item.clash : [])]);
    const files = item.files.filter(f => slots.has(slotOf(f.path)));
    if (item.choice === "replace") await exportSaves();
    await protectSavesNow();
    let done = 0;
    for (const { path, data } of files) {
      const full = memstick() + "/" + path;
      await opfsPut(full, data);
      if (window.FS) { fsMkdirP(window.FS, dirname(full)); window.FS.writeFile(full, data); }
      progress(done += data.length, item.size);
    }
  }

  function explain(error) {
    if (error.plain) return error.message;
    const text = error.message || "";
    if (error.name === "QuotaExceededError" || /quota/i.test(text)) return "空間不足，請清出硬碟空間，或刪掉不玩的遊戲。";
    if (error.name === "NotReadableError" || error.name === "NotFoundError") return "讀不到檔案。它可能被移動、刪除，或正被其他程式使用。";
    if (/512 MiB browser limit/.test(text)) return "已安裝的小型材質包合計超過 512 MB，請先在「關於」開啟開發者模式，再到「儲存空間」移除一個。";
    if (/ZIP|zip/.test(text)) return "ZIP 已損壞或格式不支援。";
    if (/texture/i.test(text)) return "材質包的檔案結構不正確。";
    return "匯入失敗：" + (text || "原因不明");
  }

  /* ── Screen ───────────────────────────────────────────────────── */
  const PLAY_AFTER_RELOAD = "ppsspp_easy_play";
  const KIND = { game: "遊戲", pack: "材質包", save: "存檔", bad: "無法匯入" };
  let items = [], state = "idle", status = "", percent = null, cancelled = false, play = null, failure = "";
  const box = () => document.getElementById("easyImport");
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  };
  const busy = () => state === "reading" || state === "installing";

  function describe(item) {
    if (item.kind === "bad") return [item.name, item.error];
    const size = formatBytes(item.size);
    if (item.kind === "game") return [item.title, item.ext.toUpperCase() + " · " + size + (item.short ? " · 檔案似乎少了一截，若不能玩請重新下載" : "")];
    if (item.kind === "pack") {
      const missing = item.id && !item.game ? " · 還缺這款遊戲（" + item.id + "）" : "";
      return [item.game || item.name, item.count.toLocaleString() + " 個檔案 · " + size + missing];
    }
    return [item.game || item.name, item.slots + " 個存檔 · " + size];
  }
  function badge(item) {
    if (item.failed) return ["失敗", "bad"];
    if (item.kind === "bad") return ["", "bad"];
    if (item.done) return ["完成", "ok"];
    if (item.same) return ["已經有了", "ok"];
    if (state === "done") return ["略過", ""];
    if (item.active) return ["匯入中", "run"];
    return ["", ""];
  }
  function row(item) {
    const [title, detail] = describe(item), [text, tone] = badge(item);
    const node = el("li", { className: "ei-row" + (tone ? " is-" + tone : "") },
      el("span", { className: "ei-kind", textContent: KIND[item.kind] }),
      el("div", { className: "ei-copy" }, el("strong", { textContent: title }), el("span", { textContent: item.failed || detail })),
      el("span", { className: "ei-badge", textContent: text }));
    if (item.ask && state === "asking") {
      const select = el("select", { onchange: () => {
        item.choice = select.value;
        if (item.ask.one && item.choice === "install") for (const other of items) if (other !== item && other.ask?.one === item.ask.one) other.choice = "skip";
        render();
      } }, ...item.ask.options.map(([value, label]) => el("option", { value, textContent: label })));
      select.setAttribute("aria-label", item.ask.text);
      select.value = item.choice;
      node.append(el("div", { className: "ei-ask" }, el("span", { textContent: item.ask.text }), select));
    }
    return node;
  }
  function render() {
    const root = box();
    if (!root) return;
    root.dataset.state = state;
    root.querySelector(".ei-drop").hidden = busy() || state === "asking";
    const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className });
    const actions = [];
    if (busy()) actions.push(button(cancelled ? "正在停止…" : "取消", () => { cancelled = true; render(); }));
    if (state === "asking") actions.push(
      Object.assign(button("開始匯入", () => install(), "primary"), { disabled: items.some(i => i.choice === "" && !i.id) }),
      button("取消", () => reset()));
    if (state === "done" && play) actions.push(button("開始遊戲", startGame, "primary ei-play"));
    if (state === "done") actions.push(button("清除列表", () => reset()));
    const bar = el("progress", { max: 100, hidden: !busy() });
    if (percent !== null) bar.value = percent;
    bar.setAttribute("aria-label", "匯入進度");
    root.querySelector(".ei-work").replaceChildren(
      ...(items.length ? [el("ul", { className: "ei-list" }, ...items.map(row))] : []),
      ...(failure ? [el("p", { className: "ei-failure", textContent: failure })] : []),
      ...(status ? [el("p", { className: "ei-status", textContent: status })] : []), bar,
      ...(actions.length ? [el("div", { className: "ei-actions" }, ...actions)] : []));
  }
  function focusAction(selector) {
    const target = box().querySelector(".ei-work " + selector);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  let painted = 0;
  const ctx = {
    check() { if (cancelled) throw Object.assign(say("已取消。"), { cancelled: true }); },
    progress(text, done, total) {
      const now = performance.now();
      if (total && done < total && now - painted < 100) return;
      painted = now;
      percent = total ? done / total * 100 : null;
      status = text + (total ? "　" + formatBytes(done) + " / " + formatBytes(total) : "");
      const line = box().querySelector(".ei-status"), bar = box().querySelector("progress");
      if (!line || !bar || (percent === null) !== !bar.hasAttribute("value")) return render();
      line.textContent = status;
      if (percent !== null) bar.value = percent;
    },
  };
  function set(next, text = "") { state = next; status = text; percent = null; render(); }
  function reset() { items = []; play = null; failure = ""; set("idle"); clearTemp(); }

  const LOCK = "ppsspp-easy-import";
  async function exclusive(run) {
    if (!navigator.locks?.request) return run();
    return navigator.locks.request(LOCK, { ifAvailable: true }, lock => {
      if (!lock) throw say("另一個分頁正在匯入，請等它完成。");
      return run();
    });
  }

  async function add(entries, name = "") {
    if (busy()) { showToast("正在匯入，請等這次完成。"); return; }
    if (!hasOPFS()) { failure = "這個瀏覽器不能儲存遊戲，請改用最新版 Chrome 或 Edge，並關閉無痕模式。"; set("idle"); return; }
    cancelled = false; items = []; play = null; failure = "";
    set("reading", "正在辨識檔案…");
    try {
      await exclusive(async () => {
        await clearTemp();
        const list = (typeof entries === "function" ? await entries() : entries).filter(e => !JUNK.test(e.path));
        items = await plan(await readEntries(list, { name }, ctx), ctx);
      });
      ctx.check();
      if (!items.length) failure = "沒有找到 PSP 遊戲、材質包或存檔。";
    } catch (error) {
      items = [];
      failure = explain(error);
      log("Import: " + (error.stack || error), "warn");
    }
    if (failure) { await clearTemp(); return set("idle"); }
    if (items.some(i => i.ask)) { set("asking"); return focusAction(".primary"); }
    await install();
  }

  async function install() {
    failure = "";
    const jobs = items.filter(willRun), warn = event => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    set("installing", "準備中…");
    try {
      await exclusive(async () => {
        while (textureBusy) await new Promise(r => setTimeout(r, 200));
        // Keeps the browser from clearing games by itself when the disk is nearly full.
        try { await navigator.storage.persist(); } catch (_) {}
        await needSpace(jobs.reduce((n, i) => n + i.size, 0));
        for (const item of jobs) {
          ctx.check();
          item.active = true; render();
          const label = "正在存入" + KIND[item.kind] + " " + describe(item)[0];
          const progress = (done, total) => { ctx.check(); ctx.progress(label, done / (total || 1) * item.size, item.size); };
          // The same queue the emulator waits for at startup, so a game never starts on half a pack.
          const task = persistQueue.then(() => ({ game: installGame, pack: installPack, save: installSave })[item.kind](item, progress));
          persistQueue = task.catch(() => {});
          try { await task; item.done = true; log("Imported " + item.kind + ": " + describe(item)[0], "ok"); }
          catch (error) {
            if (error.cancelled) throw error;
            item.failed = explain(error);
            log("Import failed: " + (error.stack || error), "err");
          } finally { item.active = false; }
        }
      });
    } catch (error) { failure = explain(error); if (!error.cancelled) log("Import: " + (error.stack || error), "warn"); }
    finally { window.removeEventListener("beforeunload", warn); await clearTemp(); }
    await Promise.allSettled([refreshLibrary(), refreshTexturePacks(), refreshSavesTab(), updateStorageInfo()]);
    play = await playable();
    set("done", failure || items.some(i => i.failed) ? "" : play ? "可以開始玩了。" : "");
    focusAction(".ei-play");
  }
  async function playable() {
    const game = items.find(i => i.kind === "game" && i.stored);
    if (game) return { stored: game.stored, title: game.title };
    const ids = items.filter(i => i.done || i.same).flatMap(i => i.ids || [i.id]);
    return libraryGame(async record => ids.includes(gameId((await ensureGameMetadata(record.path)).discId)));
  }
  async function libraryGame(test) {
    for (const record of await opfsWalk(OPFS_GAMES_DIR, "", false))
      if (record.size && await test(record)) return { stored: record.path, title: (await ensureGameMetadata(record.path)).title };
    return null;
  }
  async function startGame() {
    const { stored } = play;
    if (!started && window.CCC_APP) { location.reload(); return; } // From the top, now that the game is there.
    if (!started) { reset(); return playOrMountStoredGame(stored); }
    // Packs and discs are attached when the emulator starts, so a running one has to restart.
    if (!gameEnded && !await confirmUI("要離開目前的遊戲嗎？還沒在遊戲裡存檔的進度會消失。")) return;
    try { await persistFiles(window.FS, "manual"); } catch (_) {}
    sessionStorage.setItem(PLAY_AFTER_RELOAD, stored);
    location.reload();
  }

  /* ── Input: drop anywhere, or pick files or a folder ──────────── */
  const fromFile = (file, path = file.webkitRelativePath || file.name) => ({ path, size: file.size, blob: async () => file });
  async function walk(roots) {
    const found = [];
    const visit = async (entry, path) => {
      ctx.check();
      if (entry.isFile) {
        found.push(fromFile(await new Promise((ok, no) => entry.file(ok, no)), path));
        if (found.length > MAX_WALK) throw say("資料夾裡的檔案太多，請只拖入遊戲、材質包 ZIP 和存檔。");
        if (found.length % 500 === 0) ctx.progress("正在讀取資料夾　" + found.length.toLocaleString() + " 個檔案");
        return;
      }
      const reader = entry.createReader();
      for (;;) { // Chrome returns at most 100 entries a time.
        const part = await new Promise((ok, no) => reader.readEntries(ok, no));
        if (!part.length) break;
        await Promise.all(part.map(child => visit(child, path + "/" + child.name)));
      }
    };
    for (const root of roots) await visit(root, root.name);
    return found;
  }
  function drop(transfer) {
    const roots = [...transfer.items].filter(i => i.kind === "file").map(i => i.webkitGetAsEntry?.()).filter(Boolean);
    const files = [...transfer.files];
    if (!roots.length && !files.length) return;
    activatePanelTab("library");
    box().scrollIntoView({ block: "nearest" });
    void add(roots.length ? () => walk(roots) : files.map(f => fromFile(f)), roots.length === 1 ? roots[0].name : "");
  }
  let hideCurtain = 0;
  const carriesFiles = event => [...event.dataTransfer?.types || []].includes("Files");
  document.addEventListener("dragover", event => {
    if (!carriesFiles(event)) return;
    event.preventDefault(); // Otherwise a missed drop makes the browser leave the page.
    event.dataTransfer.dropEffect = "copy";
    document.body.classList.add("is-dropping");
    clearTimeout(hideCurtain);
    hideCurtain = setTimeout(() => document.body.classList.remove("is-dropping"), 250);
  });
  document.addEventListener("drop", event => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    document.body.classList.remove("is-dropping");
    drop(event.dataTransfer);
  });

  function setup() {
    for (const id of ["libraryImportFile", "libraryImportFolder"]) document.getElementById(id)?.addEventListener("change", event => {
      const files = [...event.target.files];
      event.target.value = "";
      if (files.length) void add(files.map(f => fromFile(f)), files[0].webkitRelativePath?.split("/")[0] || "");
    });
    let resume = null;
    try { resume = sessionStorage.getItem(PLAY_AFTER_RELOAD); sessionStorage.removeItem(PLAY_AFTER_RELOAD); } catch (_) {}
    if (resume) void libraryGame(record => record.path === resume).then(game => { if (game) { play = game; set("done", game.title); } });
    if (hasOPFS() && navigator.locks) void navigator.locks.request(LOCK, { ifAvailable: true }, lock => lock && clearTemp());
    render();
  }
  window.PPSSPPImport = { add, openDisc, zipEntries, group, readEntries, matchPack, packHints, explain, fromFile, plan };
  setup();
})();
