// Minimal PNG/DDS writers and a PNG reader, so the tests need no image library.
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export function solidPng(w, h, [r, g, b, a]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + w * 4);
  for (let x = 0; x < w; x++) row.set([r, g, b, a], 1 + x * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

// DXT1 with a full mip chain, single RGB565 colour.
export function solidDxt1(w, h, rgb565) {
  const levels = Math.log2(Math.max(w, h)) + 1;
  const head = Buffer.alloc(128); head.write('DDS ', 0);
  const u = (o, v) => head.writeUInt32LE(v >>> 0, o);
  u(4, 124); u(8, 0xA1007); u(12, h); u(16, w); u(20, w * h / 2); u(28, levels); u(76, 32); u(80, 4); head.write('DXT1', 84); u(108, 0x401008);
  const block = Buffer.alloc(8); block.writeUInt16LE(rgb565, 0); block.writeUInt16LE(rgb565, 2);
  let blocks = 0;
  for (let i = 0; i < levels; i++) blocks += Math.ceil(Math.max(1, w >> i) / 4) * Math.ceil(Math.max(1, h >> i) / 4);
  return Buffer.concat([head, ...Array(blocks).fill(block)]);
}

export function readPng(buf) {
  let pos = 8, w, h, type; const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), name = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]; }
    if (name === 'IDAT') idat.push(data);
    pos += len + 12;
  }
  const bpp = { 2: 3, 6: 4 }[type], raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(stride * h);
  if (!bpp) throw new Error('Unsupported PNG colour type ' + type);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[y * stride + i - bpp] : 0, b = y ? out[(y - 1) * stride + i] : 0, c = y && i >= bpp ? out[(y - 1) * stride + i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      out[y * stride + i] = raw[y * (stride + 1) + 1 + i] + pred;
    }
  }
  return { w, h, bpp, data: out };
}

export function countPixels(png, test) {
  const { data, bpp } = readPng(png); let n = 0;
  for (let i = 0; i < data.length; i += bpp) if (test(data[i], data[i + 1], data[i + 2])) n++;
  return n;
}

export function diffPixels(a, b, threshold = 12) {
  const x = readPng(a), y = readPng(b); let n = 0;
  if (x.w !== y.w || x.h !== y.h) return -1;
  for (let i = 0; i < x.data.length; i += x.bpp)
    if (Math.abs(x.data[i] - y.data[i]) + Math.abs(x.data[i + 1] - y.data[i + 1]) + Math.abs(x.data[i + 2] - y.data[i + 2]) > threshold) n++;
  return n;
}
