#!/bin/sh
# Builds a small Python repo for tests at $1: a base commit on main, a feature branch with one commit,
# one uncommitted edit and one untracked file.
set -e
dir=$1
rm -rf "$dir" && mkdir -p "$dir/pkg" && cd "$dir"
git init -q -b main
git config user.email t@t && git config user.name t
: > pkg/__init__.py
cat > pkg/util.py <<'PY'
def greet(name: str) -> str:
    """Say hello."""
    return f"Hello, {name}"
PY
cat > pkg/main.py <<'PY'
from pkg.util import greet


def run() -> str:
    return greet("world")
PY
cat > pkg/config.py <<'PY'
# a file the branch does not change; greet lives in util
NAME = "world"
PY
git add -A && git commit -qm base
git checkout -qb feature
cat > pkg/main.py <<'PY'
from pkg.util import greet


def shout(name: str) -> str:
    return greet(name).upper()


def run() -> str:
    return shout("world")
PY
git commit -qam "shout"
cat >> pkg/util.py <<'PY'


def wave() -> str:
    return "o/"
PY
cat > pkg/extra.py <<'PY'
from pkg.util import wave

EXTRA = wave()
PY
