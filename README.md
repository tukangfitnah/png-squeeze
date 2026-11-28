# png-squeeze-01-run-20261127

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/tukangfitnah/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/tukangfitnah/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG squeezer for 1280×720 screenshots. For each screenshot it tries several colour forms (palette by luminance, palette by frequency, grey, grey+alpha, RGB, RGBA) and several per-row filter schemes (adaptive, entropy, brute force, fewest-pairs, fixed filters), keeps the smallest zlib level-9 stream, and retries the winner with the filtered strategy. The output is exactly the chunks the contest's checker reads, bit depth 8, no interlace — and every pixel decodes exactly, including a fully transparent pixel's colour.

## Run it

```sh
# On the kit's practice set:
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT. See [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/bounty/png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
