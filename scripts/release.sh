#!/usr/bin/env bash
# The steps of a release that are more than a line, for .github/workflows/release.yml (and to try locally):
#
#   release.sh vars                 github=, image=, tb_image= for $GITHUB_OUTPUT, from bin/geam's GEAM_GITHUB
#   release.sh check VERSION        VERSION is X.Y.Z (or X.Y.Z-pre) and CHANGELOG.md has a section for it
#   release.sh notes VERSION        that section: the release notes
#   release.sh bump VERSION         the plugin's version (.claude-plugin/plugin.json) and bin/geam's set to it
#   release.sh assets VERSION DIR   the files a release attaches: DIR/install.sh (knowing the repo and the
#                                   version) and DIR/geam (bin/geam, bumped first)
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
die() { echo "release: $*" >&2; exit 1; }

github() {
  local g
  g=$(sed -n 's/^GEAM_GITHUB=\([^[:space:]]*\).*/\1/p' "$ROOT/bin/geam" | head -1)
  [[ $g =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || die "bin/geam has no GEAM_GITHUB=<owner>/<repo>"
  echo "$g"
}

version_ok() {
  [[ ${1:-} =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || die "a version is X.Y.Z or X.Y.Z-pre (no v): '${1:-}'"
}

# The section under `## VERSION` (also `## [VERSION]`, `## VERSION — date`), up to the next `## `, without
# the blank lines around it ($(…) drops the ones after).
notes() {
  local text
  text=$(awk -v v="$1" '
    /^## / { if (on) exit; h = $0; sub(/^## +\[?v?/, "", h); split(h, a, /[] \t]/); on = (a[1] == v); next }
    on' "$ROOT/CHANGELOG.md" 2>/dev/null | sed -e '/./,$!d')
  [ -n "$text" ] || die "CHANGELOG.md has no section '## $1' (or it is empty): write the release notes there first"
  printf '%s\n' "$text"
}

bump() {
  local v=$1 plugin="$ROOT/.claude-plugin/plugin.json"
  if grep -q '^  "version": ' "$plugin"; then
    sed -i "s/^  \"version\": \"[^\"]*\"/  \"version\": \"$v\"/" "$plugin"
  else
    sed -i "0,/^  \"name\": .*,\$/s//&\n  \"version\": \"$v\",/" "$plugin"
  fi
  grep -q "^  \"version\": \"$v\"" "$plugin" || die "could not set the version in $plugin"
  sed -i "s/^GEAM_VERSION=.*/GEAM_VERSION=$v/" "$ROOT/bin/geam"
  grep -qx "GEAM_VERSION=$v" "$ROOT/bin/geam" || die "could not set GEAM_VERSION in bin/geam"
}

assets() {
  local v=$1 dir=$2 g
  grep -qx "GEAM_VERSION=$v" "$ROOT/bin/geam" || die "bin/geam is not at $v: release.sh bump $v first"
  g=$(github)
  mkdir -p "$dir"
  cp "$ROOT/bin/geam" "$dir/geam"
  sed -e "s|^GEAM_GITHUB=\${GEAM_GITHUB:-}\$|GEAM_GITHUB=\${GEAM_GITHUB:-$g}|" \
      -e "s|^GEAM_VERSION=\${GEAM_VERSION:-}\$|GEAM_VERSION=\${GEAM_VERSION:-$v}|" "$ROOT/install.sh" > "$dir/install.sh"
  if ! grep -qxF "GEAM_GITHUB=\${GEAM_GITHUB:-$g}" "$dir/install.sh" || ! grep -qxF "GEAM_VERSION=\${GEAM_VERSION:-$v}" "$dir/install.sh"; then
    die "install.sh: could not write the repo and version into it"
  fi
  chmod 755 "$dir/geam" "$dir/install.sh"
}

case "${1:-}" in
  vars)
    g=$(github)
    owner=$(printf '%s' "${g%%/*}" | tr '[:upper:]' '[:lower:]')
    printf 'github=%s\nimage=ghcr.io/%s/geam\ntb_image=ghcr.io/%s/geam-tb\n' "$g" "$owner" "$owner" ;;
  check) version_ok "${2:-}"; notes "$2" >/dev/null ;;
  notes) version_ok "${2:-}"; notes "$2" ;;
  bump) version_ok "${2:-}"; bump "$2" ;;
  assets) version_ok "${2:-}"; [ -n "${3:-}" ] || die "usage: release.sh assets VERSION DIR"; assets "$2" "$3" ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
