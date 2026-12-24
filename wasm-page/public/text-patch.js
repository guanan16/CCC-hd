// 遊戲文字修正：載入遊戲時換掉記憶體裡的部分區塊，不改使用者的 ISO 檔。
// apply 回傳新的 Blob；沒改到的部分直接沿用原檔，不複製。先核對全部區塊，任何一塊不符就不套用。
(function (root) {
  "use strict";
  const TABLE = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  const hex = s => Uint8Array.from(s.match(/../g) || [], x => parseInt(x, 16));

  // CRILAYLA 的位元流從資料尾端往前讀；先倒過來，就能照順序複製位元。
  function applyBits(raw, csz, segments) {
    const src = raw.slice(16, 16 + csz).reverse(), out = new Uint8Array(csz + 8);
    let at = 0;
    const copy = (from, start, count) => {
      while (count > 0) {
        const n = Math.min(count, 8 - (at & 7)), p = start >> 3;
        const v = ((from[p] << 8 | (from[p + 1] || 0)) >> (16 - (start & 7) - n)) & ((1 << n) - 1);
        out[at >> 3] |= v << (8 - (at & 7) - n);
        at += n; start += n; count -= n;
        if (at >> 3 > csz) return;
      }
    };
    let p = 0;
    for (const [start, count, bits, data] of segments) {
      copy(src, p, start - p);
      copy(hex(data.length & 1 ? data + "0" : data), 0, bits);
      p = start + count;
    }
    copy(src, p, csz * 8 - p);
    const result = raw.slice();
    result.set(out.subarray(0, csz).reverse(), 16);
    return result;
  }

  // 換好一個區塊並核對前後的 CRC。
  async function piece(f, file) {
    const raw = new Uint8Array(await file.slice(f.at, f.at + f.size).arrayBuffer());
    if (crc32(raw) !== f.old) throw new Error("遊戲檔版本不符");
    let out;
    if (f.bits) out = applyBits(raw, f.csz, f.bits);
    else { out = raw.slice(); for (const [o, data] of f.bytes) out.set(hex(data), o); }
    if (crc32(out) !== f.new) throw new Error("文字修正結果核對失敗");
    return out;
  }
  // 區塊很多時分給幾個執行緒做。執行緒開不起來就回傳 null，由呼叫的人自己做。
  const script = root.document?.currentScript?.src;
  function spread(files, file) {
    const count = Math.min(4, (root.navigator?.hardwareConcurrency || 2) - 1, files.length >> 2);
    if (!script || typeof Worker !== "function" || count < 2) return null;
    const workers = [], out = [];
    let next = 0, left = files.length;
    return new Promise((done, fail) => {
      const feed = worker => { if (next < files.length) worker.postMessage([next, files[next++], file]); };
      for (let i = 0; i < count; i++) {
        const worker = new Worker(script);
        workers.push(worker);
        worker.onerror = event => { event.preventDefault(); done(null); };
        worker.onmessage = ({ data: [index, result, error] }) => {
          if (error) return fail(new Error(error));
          out[index] = result;
          if (--left) feed(worker); else done(out);
        };
        feed(worker);
      }
    }).finally(() => workers.forEach(worker => worker.terminate()));
  }
  if (typeof WorkerGlobalScope === "function" && root instanceof WorkerGlobalScope) {
    root.onmessage = async ({ data: [index, f, file] }) => {
      try { const out = await piece(f, file); root.postMessage([index, out], [out.buffer]); }
      catch (error) { root.postMessage([index, null, error.message]); }
    };
    return;
  }

  // 回傳換好的區塊 [位移, 資料]，依位移由小到大排列。
  async function pieces(patch, file) {
    if (patch.format !== "ccc-zh-tw-text-1") throw new Error("不支援的文字修正包格式");
    if (file.size !== patch.isoSize) throw new Error("遊戲檔大小不符");
    let end = 0;
    for (const f of patch.files) {
      if (f.at < end) throw new Error("文字修正包的區塊重疊");
      end = f.at + f.size;
    }
    let out = await spread(patch.files, file);
    if (!out) { out = []; for (const f of patch.files) out.push(await piece(f, file)); }
    return out.map((data, i) => [patch.files[i].at, data]);
  }
  async function apply(patch, file) {
    const parts = [];
    let end = 0;
    for (const [at, data] of await pieces(patch, file)) { parts.push(file.slice(end, at), data); end = at + data.length; }
    return new Blob([...parts, file.slice(end)]);
  }
  // 直接要整份內容時用這個：原檔和修正同時進行，不用先組成 Blob 再讀一次。
  async function read(patch, file) {
    const [whole, changed] = await Promise.all([file.arrayBuffer(), pieces(patch, file)]);
    const bytes = new Uint8Array(whole);
    for (const [at, data] of changed) bytes.set(data, at);
    return bytes;
  }
  root.CccTextPatch = { apply, read };
})(globalThis);
