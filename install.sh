#!/bin/sh
# Install geam:   curl -fsSL https://github.com/<owner>/<repo>/releases/latest/download/install.sh | sh
#
# Puts the `geam` command in ~/.local/bin (GEAM_BIN_DIR picks another folder), pulls its Docker image, and
# prints the two commands that add the Claude Code plugin. `geam uninstall` undoes it.
#
# The copy attached to a release knows its repo and version (scripts/release.sh assets writes them below).
# This copy in the repo knows neither: set GEAM_GITHUB=<owner>/<repo> and it installs the latest release;
# GEAM_VERSION=X.Y.Z picks another.
#
# Everything is in one function called on the last line, so a download cut short runs nothing.
set -eu

GEAM_GITHUB=${GEAM_GITHUB:-}
GEAM_VERSION=${GEAM_VERSION:-}

geam_install() {
  say() { printf 'geam: %s\n' "$*"; }
  die() { printf 'geam: %s\n' "$*" >&2; exit 1; }

  os=$(uname -s)
  [ "$os" = Linux ] || die "geam runs on Linux only for now (this is $os)"
  [ -n "$GEAM_GITHUB" ] || die "which GitHub repo? Run the install.sh attached to a geam release, or set GEAM_GITHUB=<owner>/<repo>"
  command -v docker >/dev/null 2>&1 || die "geam runs in Docker, and there is no docker command here: install Docker first (https://docs.docker.com/engine/install/)"

  if [ -n "$GEAM_VERSION" ]; then url="https://github.com/$GEAM_GITHUB/releases/download/v$GEAM_VERSION/geam"
  else url="https://github.com/$GEAM_GITHUB/releases/latest/download/geam"; fi
  bindir=${GEAM_BIN_DIR:-$HOME/.local/bin}

  mkdir -p "$bindir"
  tmp=$(mktemp "$bindir/.geam.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 "$url" -o "$tmp" || die "could not download $url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$tmp" "$url" || die "could not download $url"
  else
    die "needs curl or wget to download $url"
  fi
  # what came is the geam command, not an error page
  if ! head -n 1 "$tmp" | grep -qx '#!/usr/bin/env bash' || ! grep -q '^GEAM_VERSION=' "$tmp"; then
    die "$url is not the geam command"
  fi
  chmod 755 "$tmp"
  mv -f "$tmp" "$bindir/geam"
  trap - EXIT
  say "installed $bindir/geam: $("$bindir/geam" version)"

  "$bindir/geam" pull >/dev/null ||
    die "could not pull geam's image (is Docker running, and can you use it without sudo?); geam start tries again"
  say "pulled its image"

  case ":$PATH:" in
    *":$bindir:"*) ;;
    *) say "$bindir is not on your PATH: add  export PATH=\"$bindir:\$PATH\"  to your shell's profile" ;;
  esac

  echo
  echo "Now add the Claude Code plugin (the geam skill and its hooks). In Claude Code, type:"
  echo
  echo "  /plugin marketplace add $GEAM_GITHUB"
  echo "  /plugin install geam@geam"
  echo
  echo "Then ask Claude to review a branch, or run  geam start  in a repo. To remove it all:  geam uninstall"
}

geam_install "$@"
