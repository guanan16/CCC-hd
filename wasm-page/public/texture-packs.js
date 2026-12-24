/* Replacement texture packs. Immutable generations + atomic manifest publication. */
(() => {
  'use strict';
  const MAX_BYTES = 512 * 1024 * 1024, MAX_FILES = 20000;
  // Optional file at the ZIP root: replaces game text in memory when the game is loaded.
  const TEXT_PATCH = 'text-patch.json', MAX_TEXT_PATCH = 8 * 1024 * 1024;
  function gameID(value) {
    const id = String(value).trim().toUpperCase();
    if (!/^[A-Z]{4}[0-9]{5}$/.test(id)) throw new Error('Enter a PSP game ID, for example ULUS10567.');
    return id;
  }
  function path(value) {
    globalThis.PPSSPPDemos.safePath(value);
    if (value.length > 1024 || value.split('/').some(p => !p || p.length > 255)) throw new Error('Invalid texture path');
    return value;
  }
  // ZIP64 entry counts are common in HD packs. The wasm32 build is kept below
  // 2 GiB per file, so individual offsets and sizes must still fit in 32 bits.
  async function inspectZip(file) {
    const invalid = () => { throw new Error('材質 ZIP 目錄損壞或格式不支援'); };
    const tail = new DataView(await file.slice(-65557).arrayBuffer());
    let end = tail.byteLength - 22;
    while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
    if (end < 0 || tail.getUint32(end + 4, true)) invalid();
    let count = tail.getUint16(end + 10, true);
    if (count !== tail.getUint16(end + 8, true)) invalid();
    const length = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
    const boundary = file.size - tail.byteLength + end;
    if (count === 65535) {
      const z = new DataView(await file.slice(boundary - 76, boundary).arrayBuffer());
      if (boundary < 76 || z.getUint32(0, true) !== 0x06064b50 || z.getUint32(56, true) !== 0x07064b50 ||
          z.getBigUint64(16, true) || z.getBigUint64(64, true) !== BigInt(boundary - 76) ||
          z.getBigUint64(40, true) !== BigInt(length) || z.getBigUint64(48, true) !== BigInt(start) ||
          z.getBigUint64(24, true) !== z.getBigUint64(32, true)) invalid();
      count = Number(z.getBigUint64(32, true));
    }
    if (!count || count > 250000 || length > 64 * 1024 * 1024 || start + length > boundary) invalid();
    const dir = new DataView(await file.slice(start, start + length).arrayBuffer());
    const decoder = new TextDecoder('utf-8', { fatal: true }), seen = new Set();
    let offset = 0, total = 0, files = 0;
    const wanted = {};
    for (let i = 0; i < count; i++) {
      if (offset + 46 > length || dir.getUint32(offset, true) !== 0x02014b50) invalid();
      const u16 = n => dir.getUint16(offset + n, true), u32 = n => dir.getUint32(offset + n, true);
      const next = offset + 46 + u16(28) + u16(30) + u16(32);
      total += u32(24);
      if (next > length || (u16(8) & 1) || ![0, 8].includes(u16(10)) || u16(34) ||
          u32(42) + 30 + u32(20) > start || u32(24) > 128 * 1024 * 1024 || total > 8 * 1024 ** 3) invalid();
      const name = decoder.decode(new Uint8Array(dir.buffer, offset + 46, u16(28)));
      const key = path(name.replace(/\/$/, '')).toLowerCase();
      if (seen.has(key)) invalid();
      seen.add(key);
      if (!name.endsWith('/')) files++;
      if ((name === 'textures.ini' || name === TEXT_PATCH) && u32(24)) {
        wanted[name] = { local: u32(42), size: u32(24), compressed: u32(20), method: u16(10), crc: u32(16) };
      }
      offset = next;
    }
    if (offset !== length) invalid();
    if (!wanted['textures.ini']) throw new Error('大型材質包需要在 ZIP 根目錄放置 textures.ini');
    // Verify the index before replacing a working generation. Textures stay compressed.
    async function extract(name) {
      const entry = wanted[name], head = 30 + name.length;
      const header = new DataView(await file.slice(entry.local, entry.local + head).arrayBuffer());
      const dataAt = entry.local + head + header.getUint16(28, true);
      if (header.getUint32(0, true) !== 0x04034b50 || header.getUint16(26, true) !== name.length ||
          decoder.decode(new Uint8Array(header.buffer, 30)) !== name ||
          header.getUint16(8, true) !== entry.method || dataAt + entry.compressed > start) invalid();
      let stream = file.slice(dataAt, dataAt + entry.compressed).stream();
      if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
      const data = new Uint8Array(entry.size);
      let written = 0;
      for await (const chunk of stream) {
        if (written + chunk.length > data.length) invalid();
        data.set(chunk, written);
        written += chunk.length;
      }
      if (written !== entry.size || globalThis.PPSSPPDemos.crc32(data) !== entry.crc) invalid();
      return data;
    }
    await extract('textures.ini');
    if (wanted[TEXT_PATCH]?.size > MAX_TEXT_PATCH) invalid();
    return { files, textPatch: wanted[TEXT_PATCH] ? await extract(TEXT_PATCH) : null };
  }

  // Native PPSSPP reads textures.zip through synchronous libc file operations.
  // Keep only 32 MiB of compressed blocks, independent of the WASM heap.
  async function mountZip(FS, target, file) {
    const blockSize = 256 * 1024, cache = new Map();
    // The core reads the whole directory first. Fetch it in one go instead of block by block.
    const tail = new DataView(await file.slice(-22).arrayBuffer());
    const from = tail.byteLength === 22 && tail.getUint32(0, true) === 0x06054b50 ? tail.getUint32(16, true) : file.size;
    if (from < file.size && file.size - from < 100 * blockSize) {
      const first = from - from % blockSize, bytes = new Uint8Array(await file.slice(first).arrayBuffer());
      for (let at = 0; at < bytes.length; at += blockSize) cache.set(first + at, bytes.subarray(at, at + blockSize));
    }
    function block(start) {
      let bytes = cache.get(start);
      if (bytes) cache.delete(start);
      else {
        const slice = file.slice(start, start + blockSize);
        const url = URL.createObjectURL(slice);
        try {
          const req = new XMLHttpRequest();
          req.open('GET', url, false);
          req.overrideMimeType('text/plain; charset=x-user-defined');
          req.send();
          const text = req.responseText;
          if (req.status !== 200 || text.length !== slice.size) throw new Error('材質包讀取失敗');
          bytes = new Uint8Array(text.length);
          for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
        } finally { URL.revokeObjectURL(url); }
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
      }
      cache.set(start, bytes);
      return bytes;
    }
    const node = FS.create(target, 0o444);
    node.usedBytes = file.size;
    node.stream_ops = {
      llseek: node.stream_ops.llseek,
      read(stream, buffer, offset, length, position) {
        let done = 0;
        while (done < length && position < file.size) {
          const within = position % blockSize;
          const bytes = block(position - within);
          const count = Math.min(bytes.length - within, length - done);
          buffer.set(bytes.subarray(within, within + count), offset + done);
          done += count;
          position += count;
        }
        return done;
      },
    };
  }

  function prepare(files, selectedID, archive = false) {
    const id = gameID(selectedID), seen = new Set();
    let total = 0;
    const entries = files.filter(f => !/(^|\/)__MACOSX\//.test(f.name) && !/(^|\/)\.DS_Store$/.test(f.name)).map(file => {
      const parts = path(file.name).split('/');
      const textures = parts.findIndex(p => p.toUpperCase() === 'TEXTURES');
      const game = parts.findIndex(p => /^[A-Z]{4}[0-9]{5}$/i.test(p));
      let start = 0;
      if (textures >= 0) {
        if (parts[textures + 1]?.toUpperCase() !== id) throw new Error('The texture folder does not match the selected game ID.');
        start = textures + 2;
      } else if (game >= 0) {
        if (parts[game].toUpperCase() !== id) throw new Error('The texture folder does not match the selected game ID.');
        start = game + 1;
      }
      const name = path(parts.slice(start).join('/'));
      const key = name.toLowerCase();
      if (seen.has(key)) throw new Error('Duplicate texture path: ' + name);
      seen.add(key);
      const size = file.data?.byteLength ?? file.file?.size;
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid texture file size');
      total += size;
      return { ...file, name, size };
    });
    if (archive) {
      if (entries.length !== 1 || entries[0].name !== 'textures.zip' || total <= 0 || total >= 2 ** 31)
        throw new Error('直接掛載需要單一小於 2 GiB 的材質 ZIP');
      return { id, entries, bytes: total, archive: true };
    }
    if (!entries.length || entries.length > MAX_FILES || total > MAX_BYTES) throw new Error('Texture packs support up to 20,000 files and 512 MiB.');
    // Ambiguous named wrappers must be removed by selecting the actual game folder.
    if (!entries.some(f => /^(textures\.ini|[^/]+\.(png|dds|ktx2|zip))$/i.test(f.name))) throw new Error('Select the game ID folder or a ZIP containing textures.ini or texture images at its root.');
    for (const { name } of entries) {
      const parts = name.split('/');
      parts.pop();
      while (parts.length) {
        if (seen.has(parts.join('/').toLowerCase())) throw new Error('Texture file/directory conflict');
        parts.pop();
      }
    }
    return { id, entries, bytes: total };
  }
  async function write(dir, name, data, progress) {
    const handle = await dir.getFileHandle(name, { create: true });
    const stream = await handle.createWritable();
    try {
      if (progress) {
        const chunk = 8 * 1024 * 1024;
        for (let pos = 0; pos < data.size; pos += chunk) {
          const end = Math.min(pos + chunk, data.size);
          await stream.write(data.slice(pos, end));
          await progress(end, data.size);
        }
      } else await stream.write(data);
      await stream.close();
    } catch (error) { try { await stream.abort(); } catch (_) {} throw error; }
  }
  async function read(dir, name) { return (await dir.getFileHandle(name)).getFile(); }
  async function manifest(dir, id) {
    const text = await (await read(dir, 'manifest.json')).text();
    // A crash before the first atomic close may leave an empty placeholder.
    if (!text) throw Object.assign(new Error('Uncommitted texture pack'), { name: 'NotFoundError' });
    const m = JSON.parse(text);
    if (m.id !== id || !/^[a-z0-9-]+$/.test(m.generation) || !Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES) throw new Error('Invalid texture manifest for ' + id);
    if (m.archive !== undefined && m.archive !== true) throw new Error('Invalid texture manifest type');
    const plan = prepare(m.files.map(f => ({ name: f.name, file: { size: f.size } })), id, m.archive === true);
    if (plan.bytes !== m.bytes) throw new Error('Invalid texture manifest size');
    return m;
  }
  async function list(root) {
    const packs = [];
    for await (const [id, dir] of root.entries()) {
      if (dir.kind !== 'directory' || !/^[A-Z]{4}[0-9]{5}$/.test(id)) continue;
      try { packs.push(await manifest(dir, id)); }
      catch (error) { if (error.name !== 'NotFoundError') throw error; }
    }
    return packs.sort((a, b) => a.id.localeCompare(b.id));
  }
  async function clean(dir, keep) {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory' && name !== keep) await dir.removeEntry(name, { recursive: true });
    }
  }
  async function install(root, plan, progress = () => {}) {
    // Revalidate callers and bound total startup memory across installed packs.
    plan = prepare(plan.entries, plan.id, plan.archive === true);
    const { files: fileCount, textPatch } = plan.archive ? await inspectZip(plan.entries[0].file) : { files: plan.entries.length };
    const installed = await list(root);
    const resident = installed.filter(p => p.id !== plan.id && !p.archive).reduce((n, p) => n + p.bytes, 0);
    if (!plan.archive && resident + plan.bytes > MAX_BYTES) throw new Error('Installed texture packs exceed the 512 MiB browser limit. Remove another pack first.');
    const dir = await root.getDirectoryHandle(plan.id, { create: true });
    const old = installed.find(p => p.id === plan.id);
    await clean(dir, old?.generation);
    const generation = 'g-' + crypto.randomUUID();
    const stage = await dir.getDirectoryHandle(generation, { create: true });
    let committed = false;
    try {
      let completed = 0;
      for (const entry of plan.entries) {
        const parts = entry.name.split('/'), name = parts.pop();
        let target = stage;
        for (const part of parts) target = await target.getDirectoryHandle(part, { create: true });
        if (plan.archive) {
          await write(target, name, entry.file, progress);
          continue;
        }
        const data = entry.data || new Uint8Array(await entry.file.arrayBuffer());
        if (data.byteLength !== entry.size) throw new Error('Texture file changed during import');
        await write(target, name, data);
        await progress(++completed, plan.entries.length);
      }
      // Kept beside the archive, outside the manifest, so startup need not scan the ZIP.
      if (plan.archive) await write(stage, TEXT_PATCH, new Blob([textPatch || 'null']));
      const m = { id: plan.id, generation, bytes: plan.bytes, files: plan.entries.map(({ name, size }) => ({ name, size })) };
      if (plan.archive) Object.assign(m, { archive: true, fileCount });
      await write(dir, 'manifest.json', JSON.stringify(m));
      committed = true;
      return m;
    } finally {
      // Cleanup errors cannot turn a successful commit into an apparent failure.
      try { if (committed) await clean(dir, generation); else await dir.removeEntry(generation, { recursive: true }); } catch (_) {}
    }
  }
  async function remove(root, id) {
    const dir = await root.getDirectoryHandle(gameID(id));
    await dir.removeEntry('manifest.json');
    try { await clean(dir); } catch (_) {}
  }
  async function restore(root, FS, memstick) {
    const packs = await list(root);
    if (packs.filter(p => !p.archive).reduce((n, p) => n + p.bytes, 0) > MAX_BYTES) throw new Error('Installed textures exceed the browser memory limit');
    for (const pack of packs) {
      const dir = await (await root.getDirectoryHandle(pack.id)).getDirectoryHandle(pack.generation);
      if (pack.archive) {
        try { pack.textPatch = JSON.parse(await (await read(dir, TEXT_PATCH)).text()); }
        catch (error) {
          if (error.name !== 'NotFoundError') throw error;
          // Imported by a version that ignored the patch: scan the ZIP once and remember the result.
          const { textPatch } = await inspectZip(await read(dir, pack.files[0].name));
          await write(dir, TEXT_PATCH, new Blob([textPatch || 'null']));
          pack.textPatch = textPatch && JSON.parse(new TextDecoder().decode(textPatch));
        }
      }
      for (const entry of pack.files) {
        const parts = entry.name.split('/'), name = parts.pop();
        let source = dir;
        for (const part of parts) source = await source.getDirectoryHandle(part);
        const file = await read(source, name);
        if (file.size !== entry.size) throw new Error('Incomplete texture pack: ' + pack.id);
        const target = memstick + '/PSP/TEXTURES/' + pack.id + '/' + entry.name;
        FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
        if (pack.archive) await mountZip(FS, target, file);
        else FS.writeFile(target, new Uint8Array(await file.arrayBuffer()));
      }
    }
    return packs;
  }
  globalThis.PPSSPPTextures = { gameID, prepare, install, list, remove, restore, MAX_BYTES };
})();
