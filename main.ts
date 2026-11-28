// png-squeeze-01: squeeze screenshots into the smallest PNG (Node 22,
// standard library only). For each instance under /input/<id>/ it reads
// image.png, decodes it to RGBA, and writes the same image losslessly, in
// as few bytes as it can, to /output/<id>/image.png.
//
// How it squeezes, in order:
//   - colour-type reduction: at most 256 distinct colours -> a palette
//     (colour type 3, ordered by luminance — a second order, by frequency,
//     is also tried — with tRNS only where needed);
//     every pixel grey -> grey or grey+alpha; every pixel opaque -> RGB;
//     otherwise RGBA. A fully transparent pixel's colour is kept, so the
//     decode is exact in every channel.
//   - per-row filter choice: several whole-image filter schemes are
//     tried for each candidate form (adaptive, entropy, brute force,
//     fewest-pairs, and fixed filters) and the smallest level-9
//     deflated stream wins; the winner is also tried with the filtered
//     strategy.
// The output holds only IHDR, PLTE, tRNS, IDAT and IEND, bit depth 8, no
// interlace — exactly what the contest's checker reads.
//
// Outside the grader's container, MAKEFUN_INPUT_DIR and
// MAKEFUN_OUTPUT_DIR stand in for /input and /output:
//   mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng } from "./png.ts";
import { squeezePng } from "./encode.ts";

const I = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const O = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

for (const id of readdirSync(I).sort()) {
  try {
    const image = decodePng(new Uint8Array(readFileSync(join(I, id, "image.png"))));
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, "image.png"), squeezePng(image.rgba, image.width, image.height));
  } catch (err) {
    console.error(`${id}: skipped (${err instanceof Error ? err.message : String(err)})`);
  }
}
