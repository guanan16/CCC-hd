/* Versioned save backups. One immutable file per version, written before the live save is touched. */
(() => {
  'use strict';
  const MAGIC = 'PSVB', PENDING = 'pending';
  const KEEP_RECENT = 10, KEEP_DAYS = 7, KEEP_STATES = 3, MAX_BYTES = 768 * 1024 * 1024;
  const missing = error => error.name === 'NotFoundError';

  // A save folder, or a save state with its picture. PPSSPP's own undo copies are not worth versions.
  function keyOf(path) {
    const [, folder, state] = path.match(/\/PSP\/(?:SAVEDATA\/([^/]+)\/[^/]+|PPSSPP_STATE\/([^/]+)\.(?:ppst|sst|jpe?g|png))$/i) || [];
    if (folder) return 'data-' + folder;
    return state && !/undo$/i.test(state) ? 'state-' + state : '';
  }
  const isState = key => key.startsWith('state-');
  function group(files) {
    const slots = new Map();
    for (const file of files) {
      const key = keyOf(file.path);
      if (!key) continue;
      if (!slots.has(key)) slots.set(key, []);
      slots.get(key).push(file);
    }
    return slots;
  }

  async function sha(data) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), b => b.toString(16).padStart(2, '0')).join('');
  }
  const describe = files => Promise.all(files.map(async ({ path, data }) => ({ path, size: data.byteLength, hash: await sha(data) })))
    .then(list => list.sort((a, b) => a.path < b.path ? -1 : 1));
  const picture = file => /\.(jpe?g|png)$/i.test(file.path);
  const same = (a, b) => a.length === b.length && a.every((file, i) => file.path === b[i].path && file.hash === b[i].hash);

  async function write(dir, name, data) {
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    try { await writable.write(data); await writable.close(); }
    catch (error) {
      try { await writable.abort(); } catch (_) {}
      throw error;
    }
  }
  async function readHeader(file) {
    const start = new DataView(await file.slice(0, 8).arrayBuffer());
    if (start.byteLength < 8 || String.fromCharCode(...new Uint8Array(start.buffer, 0, 4)) !== MAGIC) throw new Error('備份檔損壞');
    const length = start.getUint32(4, true);
    const header = JSON.parse(await file.slice(8, 8 + length).text());
    if (file.size !== 8 + length + header.files.reduce((n, f) => n + f.size, 0)) throw new Error('備份檔損壞');
    return { header, body: 8 + length };
  }

  // Newest first. A damaged file is left alone and not offered.
  async function versions(root, key) {
    const list = [];
    let dir;
    try { dir = await root.getDirectoryHandle(key); } catch (error) { if (missing(error)) return list; throw error; }
    for await (const [name, handle] of dir.entries()) {
      if (!name.endsWith('.bak')) continue;
      try {
        const file = await handle.getFile(), { header } = await readHeader(file);
        list.push({ ...header, key, name, bytes: file.size });
      } catch (_) {}
    }
    return list.sort((a, b) => b.time - a.time);
  }
  async function index(root) {
    const all = new Map();
    for await (const [key, handle] of root.entries()) {
      if (handle.kind !== 'directory') continue;
      const list = await versions(root, key);
      if (list.length) all.set(key, list);
    }
    return all;
  }

  // Returns the version's files, checked against their hashes, or only those `wanted` accepts.
  async function open(root, key, name, wanted = () => true) {
    const file = await (await (await root.getDirectoryHandle(key)).getFileHandle(name)).getFile();
    const { header, body } = await readHeader(file);
    const files = [];
    let at = body;
    for (const { path, size, hash } of header.files) {
      const from = at;
      at += size;
      if (!wanted({ path, size })) continue;
      const data = new Uint8Array(await file.slice(from, at).arrayBuffer());
      if (await sha(data) !== hash) throw new Error('備份檔損壞');
      files.push({ path, data });
    }
    return files;
  }

  function expired(list, key) {
    if (isState(key)) return list.slice(KEEP_STATES);
    const days = new Set();
    return list.filter((version, i) => {
      const day = new Date(version.time).toDateString(), first = !days.has(day);
      days.add(day);
      return i >= KEEP_RECENT && !(first && days.size <= KEEP_DAYS);
    });
  }
  async function drop(root, version) {
    await (await root.getDirectoryHandle(version.key)).removeEntry(version.name);
  }
  // Frees space, save states and old versions first. The newest version of a slot always stays.
  async function trim(root, { limit = MAX_BYTES, free = 0 } = {}) {
    const all = [...(await index(root)).values()];
    let total = all.flat().reduce((n, v) => n + v.bytes, 0);
    if (free) limit = Math.max(0, total - free);
    const spare = all.flatMap(list => list.slice(1)).sort((a, b) => isState(b.key) - isState(a.key) || a.time - b.time);
    for (const version of spare) {
      if (total <= limit) break;
      await drop(root, version);
      total -= version.bytes;
    }
  }

  // Saves the slot as a new version, or finds the one that already holds exactly these files.
  async function snapshot(root, key, files, info = {}, time = Date.now()) {
    const listing = await describe(files), known = await versions(root, key);
    const twin = known.find(version => same(version.files, listing));
    if (twin) return twin;
    if (known.length) time = Math.max(time, known[0].time + 1);
    const header = { time, ...info, files: listing };
    const text = new TextEncoder().encode(JSON.stringify(header));
    const start = new Uint8Array(8);
    start.set(new TextEncoder().encode(MAGIC));
    new DataView(start.buffer).setUint32(4, text.length, true);
    const byPath = new Map(files.map(f => [f.path, f.data]));
    const blob = new Blob([start, text, ...listing.map(f => byPath.get(f.path))]);
    const dir = await root.getDirectoryHandle(key, { create: true }), name = String(time).padStart(14, '0') + '.bak';
    try { await write(dir, name, blob); }
    catch (error) {
      if (error.name !== 'QuotaExceededError') throw error;
      await trim(root, { free: blob.size * 2 });
      await write(dir, name, blob);
    }
    const version = { ...header, key, name, bytes: blob.size };
    // A state's picture arrives a moment after the state itself: that is one version, not two.
    const bare = list => list.filter(f => !picture(f));
    if (isState(key) && known[0] && same(bare(known[0].files), bare(listing))) await drop(root, known.shift()).catch(() => {});
    for (const old of expired([version, ...known], key)) await drop(root, old).catch(() => {});
    return version;
  }

  const unmark = dir => dir.removeEntry(PENDING).catch(error => { if (!missing(error)) throw error; });
  // `live` holds the saves the emulator loads: write(path, data), remove(path), list(key).
  // The marker makes the slot recoverable as a whole when the page dies between two files.
  async function replace(root, version, files, live) {
    const dir = await root.getDirectoryHandle(version.key);
    // Without room for the marker the save is still written, only unmarked.
    await write(dir, PENDING, version.name).catch(() => unmark(dir));
    const keep = new Set(files.map(f => f.path));
    for (const { path, data } of files) await live.write(path, data);
    for (const path of await live.list(version.key)) if (!keep.has(path)) await live.remove(path);
    await unmark(dir);
  }
  async function commit(root, key, files, info, live) {
    let version = null;
    try { version = await snapshot(root, key, files, info); await replace(root, version, files, live); }
    catch (error) {
      if (version) throw error;
      // No room for a backup must never stop the save itself. An older marker would undo it later.
      try { await unmark(await root.getDirectoryHandle(key)); } catch (e) { if (!missing(e)) throw e; }
      for (const { path, data } of files) await live.write(path, data);
      return error;
    }
    return null;
  }
  async function restore(root, key, name, live) {
    const files = await open(root, key, name);
    await replace(root, { key, name }, files, live);
    return files;
  }
  // Finishes whatever was being written when the page last died. Returns the repaired slots.
  async function recover(root, live) {
    const repaired = [];
    for await (const [key, dir] of root.entries()) {
      if (dir.kind !== 'directory') continue;
      let name;
      try { name = await (await (await dir.getFileHandle(PENDING)).getFile()).text(); }
      catch (error) { if (missing(error)) continue; throw error; }
      if (name) try { await restore(root, key, name, live); repaired.push(key); continue; }
      catch (error) { if (!missing(error) && error.message !== '備份檔損壞') throw error; }
      await unmark(dir);
    }
    return repaired;
  }

  globalThis.PPSSPPSaves = { keyOf, isState, group, describe, same, versions, index, open, snapshot, commit, restore, recover, trim, drop, expired };
})();
