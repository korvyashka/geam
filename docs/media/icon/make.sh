#!/bin/sh
# geam's app icon, from hand-written SVG, in Docker (rsvg-convert, ImageMagick):
#   docker compose run --rm icon build    src/web/icon from the candidate named in picked.txt
#   docker compose run --rm icon sheet    candidates.png: every candidate at 16, 32, 128 and 512 px, on dark and light
set -eu
cd "$(dirname "$0")"
OUT=../../../src/web/icon
SIZES="16 32 48 64 128 192 256 512"

render() { rsvg-convert -w "$2" -h "$2" "$1" -o "$3"; }

build() {
  pick=$(tr -d '[:space:]' < picked.txt)
  mkdir -p "$OUT"
  cp "candidates/$pick.svg" "$OUT/geam.svg"
  for s in $SIZES; do render "$OUT/geam.svg" "$s" "$OUT/geam-$s.png"; done
  # the 16 px may have its own, simpler drawing: candidates/<pick>-16.svg
  [ -f "candidates/$pick-16.svg" ] && render "candidates/$pick-16.svg" 16 "$OUT/geam-16.png"
  ls -l "$OUT"
}

# one panel: the sizes at 1:1, and 16 and 32 blown up 4x (nearest) to see their pixels
panel() { # svg bg out
  p=$(mktemp -d)
  for s in 16 32 128 512; do render "$1" "$s" "$p/$s.png"; done
  small=${1%.svg}-16.svg; [ -f "$small" ] && render "$small" 16 "$p/16.png"
  magick "$p/16.png" -filter point -resize 400% "$p/16z.png"
  magick "$p/32.png" -filter point -resize 400% "$p/32z.png"
  magick -background "$2" "$p/16.png" "$p/32.png" "$p/16z.png" "$p/32z.png" "$p/128.png" "$p/512.png" \
    -bordercolor "$2" -border 20x0 -gravity center +append -border 0x20 "$3"
  rm -r "$p"
}

sheet() {
  t=$(mktemp -d); rows=""
  for f in candidates/*.svg; do
    case $f in *-16.svg) continue ;; esac
    n=$(basename "$f" .svg)
    panel "$f" "#1b1e23" "$t/$n-d.png"
    panel "$f" "#f5f4f0" "$t/$n-l.png"
    magick -background white -fill "#222" -font DejaVu-Sans -pointsize 26 label:"$n" -gravity center -extent 260x552 "$t/$n-t.png"
    magick "$t/$n-t.png" "$t/$n-d.png" "$t/$n-l.png" -gravity center +append "$t/$n.png"
    rows="$rows $t/$n.png"
  done
  magick $rows -background white -append candidates.png
  rm -r "$t"; ls -l candidates.png
}

"${1:-build}"
