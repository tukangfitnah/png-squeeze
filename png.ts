// PNG reading and writing for png-squeeze-01 (Node 22, standard library
// only). The decoder reads any non-interlaced 8-bit PNG of colour type 0,
// 2, 3, 4 or 6 into RGBA8; the writer emits exactly the chunks the
// contest's checker accepts (IHDR, PLTE, tRNS, IDAT, IEND) with correct
// CRCs. Written from the PNG specification, not from the kit's codec.

import { inflateSync } from "node:zlib";

export interface Image {
  width: number;
  height: number;
  rgba: Uint8Array; // width * height * 4, row-major
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = -1;
  for (let i = start; i < end; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ bytes[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Decode a PNG file's bytes to RGBA8. Throws on anything it cannot read.
export function decodePng(bytes: Uint8Array): Image {
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) throw new Error("not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: number[] = [];
  while (pos + 8 <= bytes.length) {
    const len = (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    const crc = (bytes[pos + 8 + len] << 24) | (bytes[pos + 9 + len] << 16) | (bytes[pos + 10 + len] << 8) | bytes[pos + 11 + len];
    if (crc32(bytes, pos + 4, pos + 8 + len) !== (crc >>> 0)) throw new Error(`bad CRC in ${type}`);
    if (type === "IHDR") {
      width = (data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3];
      height = (data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7];
      bitDepth = data[8];
      colourType = data[9];
      if (bitDepth !== 8) throw new Error(`bit depth ${bitDepth}`);
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) throw new Error("unsupported PNG method/interlace");
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      trns = data;
    } else if (type === "IDAT") {
      for (let i = 0; i < data.length; i++) idat.push(data[i]);
    } else if (type === "IEND") {
      break;
    } else {
      throw new Error(`unexpected chunk ${type}`);
    }
    pos += 12 + len;
  }
  if (!width || !height) throw new Error("no IHDR");
  const channels = CHANNELS[colourType as keyof typeof CHANNELS];
  if (!channels) throw new Error(`colour type ${colourType}`);
  const raw = inflateSync(new Uint8Array(idat));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error(`inflated size ${raw.length}`);
  const rgba = new Uint8Array(width * height * 4);
  const row = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const trnsGrey = trns && trns.length === 2 ? trns[1] : -1;
  const trnsRgb = trns && trns.length === 6 ? (trns[1] << 16) | (trns[3] << 8) | trns[5] : -1;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const bpp = channels;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = src[x];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) v = (v + paeth(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`filter ${filter}`);
      row[x] = v;
    }
    const out = rgba.subarray(y * width * 4, (y + 1) * width * 4);
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      const d = x * 4;
      if (colourType === 0) {
        out[d] = out[d + 1] = out[d + 2] = row[s];
        out[d + 3] = row[s] === trnsGrey ? 0 : 255;
      } else if (colourType === 2) {
        out[d] = row[s];
        out[d + 1] = row[s + 1];
        out[d + 2] = row[s + 2];
        out[d + 3] = ((row[s] << 16) | (row[s + 1] << 8) | row[s + 2]) === trnsRgb ? 0 : 255;
      } else if (colourType === 3) {
        const idx = row[s];
        if (!palette || idx * 3 + 2 >= palette.length) throw new Error("palette index out of range");
        out[d] = palette[idx * 3];
        out[d + 1] = palette[idx * 3 + 1];
        out[d + 2] = palette[idx * 3 + 2];
        out[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (colourType === 4) {
        out[d] = out[d + 1] = out[d + 2] = row[s];
        out[d + 3] = row[s + 1];
      } else {
        out[d] = row[s];
        out[d + 1] = row[s + 1];
        out[d + 2] = row[s + 2];
        out[d + 3] = row[s + 3];
      }
    }
    prev.set(row);
  }
  return { width, height, rgba };
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

// Write a PNG from already-filtered scanlines (each row: filter byte +
// samples). colourType 0/2/3/4/6, bit depth 8, no interlace.
export function writePng(
  width: number,
  height: number,
  colourType: 0 | 2 | 3 | 4 | 6,
  filtered: Uint8Array,
  palette: Uint8Array | null,
  trns: Uint8Array | null,
  deflate: (data: Uint8Array) => Uint8Array,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  const parts: Uint8Array[] = [Uint8Array.from(SIGNATURE), chunk("IHDR", ihdr)];
  if (palette) parts.push(chunk("PLTE", palette));
  if (trns) parts.push(chunk("tRNS", trns));
  parts.push(chunk("IDAT", deflate(filtered)));
  parts.push(chunk("IEND", new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
