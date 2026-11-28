// The squeeze: colour-type reduction, per-row filter choice and the
// smallest zlib level-9 stream. Written for the contest's drawn
// screenshots — flat colours, rich colour, transparent backgrounds and
// grey, in turn — so each theme gets the representation that fits it.
//
// Reduction: every candidate form is tried — palette ordered by colour
// value and palette ordered by frequency (colour type 3, tRNS only for
// the entries that are not opaque); grey (type 0) or grey+alpha (type 4);
// grey or RGB keyed by a single transparent value through tRNS; RGB
// (type 2); RGBA (type 6) — and the smallest deflated stream wins.
// A fully transparent pixel's colour is kept: it counts as a colour,
// and the palette carries its RGB, so the decode is exact in every
// channel.
//
// Filters: several whole-image filter schemes are tried for each
// candidate form — adaptive per-row choice, entropy, brute force (each
// row's trials deflated at level 4 after the 32 KiB written before it),
// fewest distinct neighbouring-byte pairs, and fixed filters — and the
// smallest level-9 deflated stream wins; the winner is also tried with
// the filtered strategy.

import { deflateSync, constants as zlibConstants } from "node:zlib";
import { writePng } from "./png.ts";

interface Reduced {
  colourType: 0 | 2 | 3 | 4 | 6;
  channels: number;
  samples: Uint8Array; // height * width * channels
  palette: Uint8Array | null;
  trns: Uint8Array | null;
  paletteOrder: "luminance" | "count" | null;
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

function greyForm(rgba: Uint8Array, n: number, opaque: boolean): Reduced {
  if (opaque) {
    const samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
    return { colourType: 0, channels: 1, samples, palette: null, trns: null, paletteOrder: null };
  }
  const samples = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    samples[i * 2] = rgba[i * 4];
    samples[i * 2 + 1] = rgba[i * 4 + 3];
  }
  return { colourType: 4, channels: 2, samples, palette: null, trns: null, paletteOrder: null };
}

// The one fully transparent value (grey or RGB) the image may key by tRNS
// instead of an alpha channel: every non-opaque pixel is that exact value
// at alpha 0, and no opaque pixel has the same value. -1 when there is none.
function transparentKey(rgba: Uint8Array, grey: boolean): number {
  let key = -1;
  const n = rgba.length / 4;
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 255) continue;
    if (a !== 0) return -1;
    const v = grey ? rgba[i * 4] : (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    if (key === -1) key = v;
    else if (key !== v) return -1;
  }
  if (key === -1) return -1;
  for (let i = 0; i < n; i++) {
    if (rgba[i * 4 + 3] !== 255) continue;
    const v = grey ? rgba[i * 4] : (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    if (v === key) return -1;
  }
  return key;
}

function trnsKeyForm(rgba: Uint8Array, n: number, grey: boolean, key: number): Reduced {
  if (grey) {
    const samples = new Uint8Array(n);
    for (let i = 0; i < n; i++) samples[i] = rgba[i * 4];
    return { colourType: 0, channels: 1, samples, palette: null, trns: Uint8Array.of(0, key), paletteOrder: null };
  }
  const samples = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    samples[i * 3] = rgba[i * 4];
    samples[i * 3 + 1] = rgba[i * 4 + 1];
    samples[i * 3 + 2] = rgba[i * 4 + 2];
  }
  return { colourType: 2, channels: 3, samples, palette: null, trns: Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff), paletteOrder: null };
}

type PaletteOrder = "luminance" | "count";

function paletteForm(
  rgba: Uint8Array,
  n: number,
  counts: Map<number, number>,
  order: PaletteOrder,
): Reduced {
  const keys = [...counts.keys()].sort((a, b) => {
    if (order === "count") {
      const ca = counts.get(a) ?? 0;
      const cb = counts.get(b) ?? 0;
      if (cb !== ca) return cb - ca;
      return (a >>> 0) - (b >>> 0);
    }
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
  return { colourType: 3, channels: 1, samples, palette, trns, paletteOrder: order };
}

export function reduceAll(rgba: Uint8Array, width: number, height: number): Reduced[] {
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
    const counts = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const key = (rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const forms: Reduced[] = [
      paletteForm(rgba, n, counts, "luminance"),
      paletteForm(rgba, n, counts, "count"),
    ];
    if (grey) {
      // E1: gambar grey dengan <=256 warna juga dicoba sebagai grey
      // (type 0/4, tanpa chunk PLTE), bukan hanya sebagai palette.
      forms.push(greyForm(rgba, n, opaque));
      const key = opaque ? -1 : transparentKey(rgba, true);
      if (key !== -1) forms.push(trnsKeyForm(rgba, n, true, key));
    }
    return forms;
  }

  if (grey) {
    const forms: Reduced[] = [greyForm(rgba, n, opaque)];
    const key = opaque ? -1 : transparentKey(rgba, true);
    if (key !== -1) forms.push(trnsKeyForm(rgba, n, true, key));
    return forms;
  }

  if (opaque) {
    const samples = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return [{ colourType: 2, channels: 3, samples, palette: null, trns: null, paletteOrder: null }];
  }

  const key = transparentKey(rgba, false);
  if (key !== -1) return [trnsKeyForm(rgba, n, false, key)];
  return [{ colourType: 6, channels: 4, samples: rgba, palette: null, trns: null, paletteOrder: null }];
}

/** How many bytes written before a row brute force compresses its trials after. */
const BRUTE_CONTEXT = 32768;
/** The zlib level brute force weighs a row's trials at. */
const BRUTE_LEVEL = 4;

/** Filter one row of samples into `cand` (same math as before, factored out so every mode shares it). */
function filterInto(f: number, src: Uint8Array, prev: Uint8Array, channels: number, cand: Uint8Array): void {
  for (let x = 0; x < src.length; x++) {
    const a = x >= channels ? src[x - channels] : 0;
    const b = prev[x];
    const c = x >= channels ? prev[x - channels] : 0;
    let v: number;
    if (f === 0) v = src[x];
    else if (f === 1) v = src[x] - a;
    else if (f === 2) v = src[x] - b;
    else if (f === 3) v = src[x] - ((a + b) >> 1);
    else v = src[x] - paeth(a, b, c);
    cand[x] = v & 0xff;
  }
}

/** The fewest-distinct-pairs heuristic's cost: how many distinct pairs of neighbouring bytes a filtered row holds. */
function pairsOf(row: Uint8Array, seen: Uint32Array, stamp: number): number {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

// Filter every row, choosing the filter with the smallest score for the
// mode. Returns the filtered stream (filter byte + row).
// mode "adaptive" picks per row by the sum of absolute signed filtered
// bytes; mode "entropy" picks per row by the Shannon entropy of the
// filtered row's byte distribution; mode "pairs" picks per row by the
// fewest distinct pairs of neighbouring bytes; mode "brute" picks per row
// by the row's own deflate size at level 4 after the 32 KiB written
// before it (like the kit's scale compressor); mode "fixed" (a number)
// uses one filter for all rows.
export function filterRows(samples: Uint8Array, width: number, height: number, channels: number, mode: "adaptive" | "entropy" | "brute" | "pairs" | number = "adaptive"): Uint8Array {
  const stride = width * channels;
  const out = new Uint8Array(height * (stride + 1));
  const row = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const cand = new Uint8Array(stride);
  const counts = new Uint32Array(256);
  const seen = new Uint32Array(65536);
  let stamp = 0;
  const trial = new Uint8Array(stride + 1);
  for (let y = 0; y < height; y++) {
    const src = samples.subarray(y * stride, (y + 1) * stride);
    const filters = typeof mode === "number" ? [mode] : [0, 1, 2, 3, 4];
    let bestFilter = filters[0];
    let bestScore = Infinity;
    for (const f of filters) {
      filterInto(f, src, prev, channels, cand);
      let score: number;
      if (mode === "entropy") {
        counts.fill(0);
        for (let x = 0; x < stride; x++) counts[cand[x]]++;
        score = 0;
        for (let i = 0; i < 256; i++) {
          const c = counts[i];
          if (c) score -= c * Math.log2(c / stride);
        }
      } else if (mode === "pairs") {
        score = pairsOf(cand, seen, ++stamp);
      } else if (mode === "brute") {
        trial[0] = f;
        trial.set(cand, 1);
        const at = y * (stride + 1);
        const before = out.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
        score = deflateSync(
          trial,
          before.length === 0
            ? { level: BRUTE_LEVEL, memLevel: 9 }
            : { level: BRUTE_LEVEL, memLevel: 9, dictionary: before },
        ).length;
      } else {
        score = 0;
        for (let x = 0; x < stride; x++) {
          const sv = cand[x] > 127 ? cand[x] - 256 : cand[x];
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

// The bytes a form's PLTE and tRNS chunks take in its file (each 12 bytes
// of length, type and CRC around its data) — the winner is weighed by its
// whole file, not by its deflated stream alone, or a palette form would
// beat a grey form whose stream is longer by less than the PLTE chunk
// (measured on i008: palette-by-count stream 24.810 beats grey's 24.843,
// but its file is 25.464 against grey's 24.900).
function chunkBytes(form: Reduced): number {
  return (form.palette === null ? 0 : 12 + form.palette.length) + (form.trns === null ? 0 : 12 + form.trns.length);
}

// Schemes tried per form, following the kit's screen (scale.mjs FILTERS):
// palette by luminance: fixed 0, adaptive, entropy, brute force (the kit
// tries 0, minsum, brute; entropy is kept because the baseline already
// tried it). Palette by count: fixed 0 and brute force (the kit tries it
// unfiltered only; brute force can only help — it is one more candidate
// under the same minimum — and costs ~2 s over the set; drop it first if
// the wall gets tight). Other forms (grey, RGB, RGBA): the kit's channels
// list, plus entropy.
function schemesFor(form: Reduced): ("adaptive" | "entropy" | "brute" | "pairs" | number)[] {
  if (form.colourType === 3) {
    return form.paletteOrder === "count" ? [0, "brute"] : [0, "adaptive", "entropy", "brute"];
  }
  return [0, 1, 2, 4, "adaptive", "entropy", "pairs", "brute"];
}

// Encode one RGBA image to a PNG as small as this program can make it.
// Every candidate form (palette by luminance, palette by count, grey,
// tRNS-key, RGB, RGBA — see reduceAll) is tried with its filter schemes,
// each deflated at zlib level 9, and the smallest deflated stream wins;
// the winner is also tried with the filtered strategy.
export function squeezePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const forms = reduceAll(rgba, width, height);
  let best: Uint8Array | null = null;
  let bestDeflated: Uint8Array | null = null;
  let bestForm: Reduced | null = null;
  let bestLen = Infinity;
  for (const form of forms) {
    for (const scheme of schemesFor(form)) {
      const filtered = filterRows(form.samples, width, height, form.channels, scheme);
      const deflated = deflateSync(filtered, { ...ZLIB_OPTS, strategy: zlibConstants.Z_DEFAULT_STRATEGY });
      const bytes = deflated.length + chunkBytes(form);
      if (bytes < bestLen) {
        bestLen = bytes;
        best = filtered;
        bestDeflated = deflated;
        bestForm = form;
      }
    }
  }
  // The winning scheme is also tried with the filtered strategy.
  const alt = deflateSync(best!, { ...ZLIB_OPTS, strategy: zlibConstants.Z_FILTERED });
  const stream = alt.length < bestDeflated!.length ? alt : bestDeflated!;
  return writePng(width, height, bestForm!.colourType, best!, bestForm!.palette, bestForm!.trns, () => stream);
}
