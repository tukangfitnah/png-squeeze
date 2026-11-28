// The squeeze: colour-type reduction, per-row filter choice and the
// smallest of two zlib level-9 streams. Written for the contest's drawn
// screenshots — flat colours, rich colour, transparent backgrounds and
// grey, in turn — so each theme gets the representation that fits it.
//
// Reduction, in order:
//   - at most 256 distinct colours -> palette (colour type 3), palette
//     ordered by colour value so similar colours take nearby indices,
//     tRNS only for the entries that are not opaque;
//   - every pixel grey (R = G = B) -> grey (type 0) or grey+alpha (type 4);
//   - every pixel opaque -> RGB (type 2);
//   - otherwise RGBA (type 6).
// A fully transparent pixel's colour is kept: it counts as a colour, and
// the palette carries its RGB, so the decode is exact in every channel.
//
// Filters: each row is tried with all five PNG filters and the one with
// the smallest sum of absolute signed filtered bytes wins (the classic
// minimum-sum-of-absolute-differences heuristic). The filtered stream is
// then deflated twice — default strategy and filtered strategy, both at
// level 9, memLevel 9 — and the smaller stream is kept.

import { deflateSync, constants as zlibConstants } from "node:zlib";
import { writePng } from "./png.ts";

interface Reduced {
  colourType: 0 | 2 | 3 | 4 | 6;
  channels: number;
  samples: Uint8Array; // height * width * channels
  palette: Uint8Array | null;
  trns: Uint8Array | null;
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

export function reduce(rgba: Uint8Array, width: number, height: number): Reduced {
  const n = width * height;
  const seen = new Set<number>();
  let grey = true;
  let opaque = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) opaque = false;
    if (seen.size <= 256) seen.add((r << 24) | (g << 16) | (b << 8) | a);
  }

  if (seen.size <= 256) {
    // Palette, ordered by colour value (not frequency): similar colours
    // take nearby indices, so the row filters see small differences
    // between neighbouring pixels instead of scrambled jumps. Frequency
    // ordering was tried first and cost the grey practice instance
    // dearly (its 232 greys map to indices 0..231 by value, which is
    // what the filters want).
    const counts = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const keys = [...counts.keys()].sort((a, b) => {
      const la = (((a >>> 24) & 0xff) * 299 + ((a >>> 16) & 0xff) * 587 + ((a >>> 8) & 0xff) * 114) << 8 | (a & 0xff);
      const lb = (((b >>> 24) & 0xff) * 299 + ((b >>> 16) & 0xff) * 587 + ((b >>> 8) & 0xff) * 114) << 8 | (b & 0xff);
      return la - lb;
    });
    const index = new Map<number, number>();
    const palette = new Uint8Array(keys.length * 3);
    const alphas = new Uint8Array(keys.length);
    keys.forEach((key, i) => {
      index.set(key, i);
      palette[i * 3] = (key >>> 24) & 0xff;
      palette[i * 3 + 1] = (key >>> 16) & 0xff;
      palette[i * 3 + 2] = (key >>> 8) & 0xff;
      alphas[i] = key & 0xff;
    });
    let trns: Uint8Array | null = null;
    let lastOpaque = keys.length - 1;
    while (lastOpaque >= 0 && alphas[lastOpaque] === 255) lastOpaque--;
    if (lastOpaque >= 0) trns = alphas.subarray(0, lastOpaque + 1);
    const samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
      samples[i] = index.get(key) ?? 0;
    }
    return { colourType: 3, channels: 1, samples, palette, trns };
  }

  if (grey) {
    if (opaque) {
      const samples = new Uint8Array(n);
      for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
      return { colourType: 0, channels: 1, samples, palette: null, trns: null };
    }
    const samples = new Uint8Array(n * 2);
    for (let i = 0; i < n; i++) {
      samples[i * 2] = rgba[i * 4];
      samples[i * 2 + 1] = rgba[i * 4 + 3];
    }
    return { colourType: 4, channels: 2, samples, palette: null, trns: null };
  }

  if (opaque) {
    const samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return { colourType: 2, channels: 3, samples, palette: null, trns: null };
  }

  return { colourType: 6, channels: 4, samples: rgba, palette: null, trns: null };
}

// Filter every row, choosing the filter with the smallest sum of absolute
// signed filtered bytes. Returns the filtered stream (filter byte + row).
// mode "adaptive" picks per row by that sum; mode "entropy" picks per row
// by the Shannon entropy of the filtered row's byte distribution (it
// favours filters that skew the bytes toward a few values, which is what
// deflate actually rewards); mode "fixed" uses one filter for all rows.
export function filterRows(samples: Uint8Array, width: number, height: number, channels: number, mode: "adaptive" | "entropy" | number = "adaptive"): Uint8Array {
  const stride = width * channels;
  const out = new Uint8Array(height * (stride + 1));
  const row = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const cand = new Uint8Array(stride);
  const counts = new Uint32Array(256);
  for (let y = 0; y < height; y++) {
    const src = samples.subarray(y * stride, (y + 1) * stride);
    const filters = typeof mode === "number" ? [mode] : [0, 1, 2, 3, 4];
    let bestFilter = filters[0];
    let bestScore = Infinity;
    for (const f of filters) {
      let score = 0;
      if (mode === "entropy") {
        counts.fill(0);
        for (let x = 0; x < stride; x++) {
          const a = x >= channels ? src[x - channels] : 0;
          const b = prev[x];
          const c = x >= channels ? prev[x - channels] : 0;
          let v: number;
          if (f === 0) v = src[x];
          else if (f === 1) v = src[x] - a;
          else if (f === 2) v = src[x] - b;
          else if (f === 3) v = src[x] - ((a + b) >> 1);
          else v = src[x] - paeth(a, b, c);
          const byte = v & 0xff;
          cand[x] = byte;
          counts[byte]++;
        }
        for (let i = 0; i < 256; i++) {
          const c = counts[i];
          if (c) score -= c * Math.log2(c / stride);
        }
      } else {
        for (let x = 0; x < stride; x++) {
          const a = x >= channels ? src[x - channels] : 0;
          const b = prev[x];
          const c = x >= channels ? prev[x - channels] : 0;
          let v: number;
          if (f === 0) v = src[x];
          else if (f === 1) v = src[x] - a;
          else if (f === 2) v = src[x] - b;
          else if (f === 3) v = src[x] - ((a + b) >> 1);
          else v = src[x] - paeth(a, b, c);
          const sv = (v & 0xff) > 127 ? (v & 0xff) - 256 : v & 0xff;
          cand[x] = v & 0xff;
          score += sv < 0 ? -sv : sv;
        }
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
        row.set(cand);
      }
    }
    out[y * (stride + 1)] = bestFilter;
    out.set(row, y * (stride + 1) + 1);
    prev.set(src);
  }
  return out;
}

const ZLIB_OPTS = { level: 9, memLevel: 9, windowBits: 15 };

function deflateBest(data: Uint8Array): Uint8Array {
  const a = deflateSync(data, { ...ZLIB_OPTS, strategy: zlibConstants.Z_DEFAULT_STRATEGY });
  const b = deflateSync(data, { ...ZLIB_OPTS, strategy: zlibConstants.Z_FILTERED });
  return a.length <= b.length ? a : b;
}

// Encode one RGBA image to a PNG as small as this program can make it.
// Several whole-image filter schemes are tried (the adaptive per-row
// choice, and one fixed filter for every row) and the smallest deflated
// stream wins: the scale compressor does the same, and on some images a
// fixed filter beats the adaptive choice.
export function squeezePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const red = reduce(rgba, width, height);
  const schemes: ("adaptive" | "entropy" | number)[] = ["adaptive", "entropy", 4, 1, 2, 3, 0];
  let best: Uint8Array | null = null;
  let bestDeflated: Uint8Array | null = null;
  let bestLen = Infinity;
  for (const scheme of schemes) {
    const filtered = filterRows(red.samples, width, height, red.channels, scheme);
    const deflated = deflateSync(filtered, { ...ZLIB_OPTS, strategy: zlibConstants.Z_DEFAULT_STRATEGY });
    if (deflated.length < bestLen) {
      bestLen = deflated.length;
      best = filtered;
      bestDeflated = deflated;
    }
  }
  // The winning scheme is also tried with the filtered strategy.
  const alt = deflateSync(best!, { ...ZLIB_OPTS, strategy: zlibConstants.Z_FILTERED });
  const stream = alt.length < bestDeflated!.length ? alt : bestDeflated!;
  return writePng(width, height, red.colourType, best!, red.palette, red.trns, () => stream);
}
