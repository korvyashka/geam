# Media

The README's gifs, recorded automatically.

## Page gifs

```sh
sh docs/media/recorder/record.sh                # all of them
sh docs/media/recorder/record.sh since-viewed   # one of them
```

It runs in Docker: geam on a demo repo the recorder makes itself (`recorder/demo-repo.sh`, a tiny Python shop
with a `coupons` branch), a browser driven by Playwright (`recorder/record.spec.ts`), and ffmpeg. Claude
is faked: its answers and its status line go through the routes `geam reply` and the hooks use, and its edits are
written to the demo repo. Every gif starts from a clean review, so each can be recorded alone. Run it again
whenever the page's look changes. Each gif must stay under 2 MB; the run fails otherwise. `E2E_PORT` and
`GEAM_BUILD_NETWORK` work as for the tests.

| Gif | Shows |
|---|---|
| `open-diff.gif` | the review opens, a file's side-by-side diff, Viewed opens the next file |
| `definition.gif` | Ctrl+click a name to its definition in another file, Alt+← back |
| `comment-selection.gif` | drag over two lines, press c, write a comment, Comment only |
| `thread-answer.gif` | click a line number, ask, Send to Claude, the sparrow walks, the answer appears (the README's top gif) |
| `walk-fold.gif` | t walks the comments across files, z folds and unfolds them |
| `answering.gif` | Ask Claude to fix on a line: the sparrow walks, the status line says "working on T1", then "editing cart.py", the diff refreshes, the answer appears |
| `since-viewed.gif` | a file is marked Viewed, then its code changes: the "changed" badge in the list, the bars beside the changed lines |
| `thread-fix.gif` | the experimental setting turned on, then Claude's answer with its "Changed 1 file" box unfolded |

The gifs are kept out of the Docker image (`.dockerignore`).

## The mascot

A sparrow carrying a pane of window glass (*geam*), drawn by PixelLab. It is the one pixel-art thing in geam:
the page's logo in the top bar, and the walk there while Claude is answering. (The favicon, the window's icon and
the README's header are the app icon below: pixel art that small and that big looks poor.) `make.py` makes it, in Docker:

```sh
docker compose run --rm mascot build                          # src/web/mascot from picked.json; no network
PIXELLAB_API_TOKEN=… docker compose run --rm mascot candidates 64 7   # a grid of new stills (size, seed)
PIXELLAB_API_TOKEN=… docker compose run --rm mascot small <still> 32  # a still redrawn at 32 or 16 px
PIXELLAB_API_TOKEN=… docker compose run --rm mascot animate <still>   # its walk, 8 frames
```

Every candidate PixelLab gave is kept in `mascot/candidates/` (`sheet-*.png` shows a run at a glance).
`picked.json` names the ones in use; to swap the mascot, point it at others and run `build`. In use:

| Size | From | Why |
|---|---|---|
| 64 (and 128, 256: each pixel a 2×2 or 4×4 block) | `still-64-s7-04` | The clearest of both grids: a plain sparrow (no hat), eye and beak readable, the glass with a clean shine, wing tips on its edges, feet mid-step. |
| 32 | `small32-still-64-s7-04-s7-00`, a PixelLab redraw of the 64 | A plain downscale breaks the outline; this redraw keeps the eye and the beak. |
| 16 | the 32, halved by `build` (outline kept) | PixelLab's 16 px redraws came out blurred, with no outline. |
| walk | `walk-still-64-s7-04-s7-01…08` and `walk-small32-…-01…08` | Frame 00 is the still it started from; 01 to 08 loop. `build` holds the glass still across frames. |

The candidates cost 42 generations of the PixelLab plan: 10 for each of the four grids (stills at 32 and 64 px, redraws at 32 and 16 px), 1 for each of the two walks.

## The app icon

The favicon, the app window's icon (Chrome's `--app` window takes it from the favicon) and the README's header:
the mascot's theme drawn again as flat vector shapes, a sparrow peeking over a pane of window glass, so it reads at
16 px and looks clean at 512. Hand-written SVG in `icon/candidates/`; `icon/make.sh` renders it, in Docker:

```sh
docker compose run --rm icon build   # src/web/icon: geam.svg and PNGs at 16 to 512 px, from picked.txt
docker compose run --rm icon sheet   # icon/candidates.png: every candidate at 16, 32 and 128 px (16 and 32 also 4x), and 512, on dark and light
```

To swap the icon, put another candidate's name in `picked.txt` and run `build`. A candidate may have its own
16 px drawing beside it (`<name>-16.svg`, on the 16 px grid); `build` uses it for `geam-16.png`.

| Candidate | What | Verdict |
|---|---|---|
| `a-peek-tile` | The sparrow's head over a pane that fills the bottom of a deep-teal rounded square, rimmed in the glass's edge colour; a 16 px redraw | **In use.** Reads at 16 px on dark and light (the tile gives it one solid outline on any background), the head is big, the beak and the shine survive; looks like an app at 512. |
| `d-peek-bare` | The same sparrow and pane, no background | The runner-up: as clear, but with nothing behind it the dark outline vanishes on dark backgrounds. |
| `c-carry` | The mascot in flat shapes: the pane held in front, head above, feet below | Charming, but wide and thin: small at 16 px. |
| `e-perched` | The sparrow sitting on the pane's top edge | The bird is too small to read at 16 px. |
| `b-behind-glass` | The pane is the icon; the sparrow sits behind it, tinted | Washed out, and mush at 16 px. |

