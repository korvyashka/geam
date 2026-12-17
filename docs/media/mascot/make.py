#!/usr/bin/env python3
"""geam's mascot: a small bird carrying a pane of window glass (geam = window glass in Romanian).

Run in Docker (see docs/media/mascot/README.md):  docker compose run --rm mascot <stage>

Stages
  candidates   ask PixelLab for still candidates      (spends generations; needs PIXELLAB_API_TOKEN)
  small        ask PixelLab to redraw a still at 32 or 16px, the still as reference (for the small icons)
  animate      ask PixelLab to animate the picked still (spends generations; needs PIXELLAB_API_TOKEN)
  build        make every shipped file from the picked still and walk frames (no network, no spend)

Everything PixelLab returns is kept under candidates/; `build` reads only picked.json, so swapping the mascot is
editing that file and running `build` again. It writes src/web/mascot/: geam-<size>.png (the still, the icon at
16, 32, 64, 128 and 256) and walk-<size>.png (the walk, frames side by side, for 1x and 2x screens).
"""
import base64
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
CAND = os.path.join(HERE, "candidates")
REPO = os.path.abspath(os.path.join(HERE, "../../.."))
API = "https://api.pixellab.ai/v2"

STILL_PROMPT = (
    "tiny cute pixel art bird, a little sparrow, walking to the right while carrying a big upright pane of clear "
    "window glass in front of its body, like a glazier carrying a sheet of glass across the street. The glass "
    "faces the viewer and hides almost all of the bird: only its round head and beak poke out above the top edge, "
    "two thin orange legs and feet stick out below the bottom edge, and the wing tips grip the two side edges. "
    "Pale blue see-through glass with two white diagonal shine streaks. Simple bold shapes, dark outline, "
    "readable as a small icon, transparent background."
)
WALK_ACTION = (
    "the little bird walks to the right in place, small steps with its orange feet under the glass pane, "
    "its head bobbing gently; the glass pane stays upright and the same size"
)


def token():
    t = os.environ.get("PIXELLAB_API_TOKEN", "")
    if not t:
        sys.exit("PIXELLAB_API_TOKEN is not set")
    return t


def call(method, path, body=None):
    req = urllib.request.Request(
        API + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path}: HTTP {e.code} {e.read()[:400]!r}")


def balance():
    b = call("GET", "/balance")
    return b.get("subscription", {}).get("generations")


def wait(job_id):
    while True:
        j = call("GET", f"/background-jobs/{job_id}")
        if j.get("status") == "completed":
            return j
        if j.get("status") == "failed":
            sys.exit(f"job {job_id} failed: {json.dumps(j)[:400]}")
        time.sleep(5)


def decode(img, size=None):
    """PixelLab images come as a PNG in base64, or as raw RGBA bytes ("rgba_bytes") that need the size."""
    raw = base64.b64decode(img["base64"])
    if img.get("type") == "rgba_bytes":
        w = img.get("width") or size[0]
        h = img.get("height") or size[1]
        return Image.frombytes("RGBA", (w, h), raw)
    return Image.open(io.BytesIO(raw)).convert("RGBA")


def b64png(im):
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return {"type": "base64", "base64": base64.b64encode(buf.getvalue()).decode(), "format": "png"}


def contact_sheet(paths, out, scale=4, cols=8):
    ims = [Image.open(p).convert("RGBA") for p in paths]
    w = max(i.width for i in ims) * scale
    h = max(i.height for i in ims) * scale
    rows = (len(ims) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * (w + 8), rows * (h + 8)), (236, 240, 244, 255))
    for n, im in enumerate(ims):
        big = im.resize((im.width * scale, im.height * scale), Image.NEAREST)
        sheet.alpha_composite(big, ((n % cols) * (w + 8) + 4, (n // cols) * (h + 8) + 4))
    sheet.save(out)


def stage_candidates(size, seed):
    os.makedirs(CAND, exist_ok=True)
    before = balance()
    job = call("POST", "/generate-image-v2", {
        "description": STILL_PROMPT,
        "image_size": {"width": size, "height": size},
        "seed": seed,
        "no_background": True,
    })
    done = wait(job["background_job_id"])
    imgs = done["last_response"]["images"]
    paths = []
    for n, img in enumerate(imgs):
        p = os.path.join(CAND, f"still-{size}-s{seed}-{n:02d}.png")
        decode(img, (size, size)).save(p)
        paths.append(p)
    contact_sheet(paths, os.path.join(CAND, f"sheet-still-{size}-s{seed}.png"), scale=max(1, 128 // size))
    after = balance()
    print(f"{len(paths)} candidates at {size}px; generations {before} -> {after}")


def stage_small(still, size, seed):
    """A downscaled sprite loses its outline; a redraw at the small size, guided by the still, keeps it."""
    im = Image.open(os.path.join(HERE, still)).convert("RGBA")
    before = balance()
    job = call("POST", "/generate-image-v2", {
        "description": STILL_PROMPT + f" Very small {size}x{size} icon: fewest pixels, bold outline, no tiny details.",
        "image_size": {"width": size, "height": size},
        "seed": seed,
        "no_background": True,
        "reference_images": [{"image": b64png(im), "size": {"width": im.width, "height": im.height},
                              "usage_description": "the same bird and glass pane, same pose and colours, redrawn smaller"}],
    })
    done = wait(job["background_job_id"])
    stem = os.path.splitext(os.path.basename(still))[0]
    paths = []
    for n, img in enumerate(done["last_response"]["images"]):
        p = os.path.join(CAND, f"small{size}-{stem}-s{seed}-{n:02d}.png")
        decode(img, (size, size)).save(p)
        paths.append(p)
    contact_sheet(paths, os.path.join(CAND, f"sheet-small{size}-{stem}-s{seed}.png"), scale=max(1, 128 // size))
    print(f"{len(paths)} {size}px redraws of {still}; generations {before} -> {balance()}")


def stage_animate(still, frames, seed):
    os.makedirs(CAND, exist_ok=True)
    im = Image.open(os.path.join(HERE, still)).convert("RGBA")
    before = balance()
    job = call("POST", "/animate-with-text-v3", {
        "first_frame": b64png(im),
        "action": WALK_ACTION,
        "frame_count": frames,
        "seed": seed,
        "no_background": True,
    })
    done = wait(job["background_job_id"])
    imgs = done["last_response"]["images"]
    stem = os.path.splitext(os.path.basename(still))[0]
    paths = []
    for n, img in enumerate(imgs):
        p = os.path.join(CAND, f"walk-{stem}-s{seed}-{n:02d}.png")
        decode(img, im.size).save(p)
        paths.append(p)
    contact_sheet(paths, os.path.join(CAND, f"sheet-walk-{stem}-s{seed}.png"), scale=max(1, 128 // im.width), cols=len(paths))
    after = balance()
    print(f"{len(paths)} walk frames for {still}; generations {before} -> {after}")


# ---------- build: the shipped files, from picked.json only ----------

def glass_left(im):
    """Left edge of the glass (its pale see-through blue): the walk frames are aligned on it."""
    px = im.load()
    xs = [x for y in range(im.height) for x in range(im.width)
          if px[x, y][3] > 127 and px[x, y][2] > 200 and px[x, y][1] > 200 and px[x, y][0] < 215]
    return min(xs)


def solid(im):
    """Every pixel fully drawn or fully clear: a half-transparent edge pixel blurs a small icon."""
    im = im.copy()
    im.putalpha(im.getchannel("A").point(lambda a: 255 if a > 127 else 0))
    return im


def halve(im):
    """Half the size, each 2x2 block one pixel: the outline where at least two of the four are outline (so the
    small icon keeps its edge), else the block's most common colour; clear where most of it is clear."""
    from collections import Counter
    dark = lambda p: 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2] < 50
    px = im.load()
    out = Image.new("RGBA", (im.width // 2, im.height // 2), (0, 0, 0, 0))
    o = out.load()
    for y in range(out.height):
        for x in range(out.width):
            drawn = [p for p in (px[2 * x + i, 2 * y + j] for j in (0, 1) for i in (0, 1)) if p[3] > 127]
            if len(drawn) < 2:
                continue
            outline = [p for p in drawn if dark(p)]
            if len(outline) >= 2:
                o[x, y] = outline[0]
            else:
                fill = [p for p in drawn if not dark(p)]
                o[x, y] = Counter(p[:3] for p in fill).most_common(1)[0][0] + (255,)
    return out


def walk_sheet(still, frames):
    """The frames side by side, each moved sideways so its glass stays where the still's is (the walk bobs, the
    glass does not drift)."""
    at = glass_left(still)
    sheet = Image.new("RGBA", (still.width * len(frames), still.height), (0, 0, 0, 0))
    for n, f in enumerate(frames):
        f = solid(f)
        moved = Image.new("RGBA", f.size, (0, 0, 0, 0))
        moved.alpha_composite(f, (at - glass_left(f), 0))
        sheet.alpha_composite(moved, (n * still.width, 0))
    return sheet


def stage_build():
    picked = json.load(open(os.path.join(HERE, "picked.json")))
    load = lambda f: solid(Image.open(os.path.join(HERE, f)).convert("RGBA"))
    out = os.path.join(REPO, "src/web/mascot")
    os.makedirs(out, exist_ok=True)
    # a still is a file, or {"halve": <size>}: the drawing at that size, halved
    stills = {int(k): load(v) for k, v in picked["still"].items() if isinstance(v, str)}
    for k, v in picked["still"].items():
        if isinstance(v, dict):
            stills[int(k)] = halve(stills[v["halve"]])
    for size, im in stills.items():
        assert im.size == (size, size), f"{picked['still'][str(size)]} is {im.size}, not {size}px"
        im.save(os.path.join(out, f"geam-{size}.png"))
    # the bigger icons: the 64px drawing, each pixel made a whole 2x2 or 4x4 block
    for size in (128, 256):
        stills[64].resize((size, size), Image.NEAREST).save(os.path.join(out, f"geam-{size}.png"))
    for size, frames in picked["walk"].items():
        sheet = walk_sheet(stills[int(size)], [Image.open(os.path.join(HERE, f)).convert("RGBA") for f in frames])
        sheet.save(os.path.join(out, f"walk-{size}.png"))
    print("built src/web/mascot: geam-16/32/64/128/256.png, walk-" + "/".join(picked["walk"]) + ".png")


if __name__ == "__main__":
    a = sys.argv[1:] or ["build"]
    if a[0] == "balance":
        print(balance())
    elif a[0] == "candidates":
        stage_candidates(int(a[1]) if len(a) > 1 else 32, int(a[2]) if len(a) > 2 else 7)
    elif a[0] == "small":
        stage_small(a[1], int(a[2]), int(a[3]) if len(a) > 3 else 7)
    elif a[0] == "animate":
        stage_animate(a[1], int(a[2]) if len(a) > 2 else 8, int(a[3]) if len(a) > 3 else 7)
    elif a[0] == "build":
        stage_build()
    else:
        sys.exit(__doc__)
