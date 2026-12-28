# syntax=docker/dockerfile:1
# geam: one image with Bun (server), Node (for basedpyright), git and basedpyright.
# The JavaScript (packages and the page's bundle) is the same on every machine, so it is made once on the
# machine that builds (BUILDPLATFORM): an arm64 image built on x86-64 never runs Bun under emulation.
FROM --platform=$BUILDPLATFORM oven/bun:1-debian AS js
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

# the target machine's own bun
FROM oven/bun:1-debian AS bun

FROM node:22-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN npm install -g basedpyright@1 && npm cache clean --force
# Repos are mounted read-only and owned by the host user; git must not refuse them.
RUN git config --system --add safe.directory '*'
ENV HOME=/tmp
WORKDIR /app
COPY --from=js /app /app

# dev: same image plus the tests (used by compose for unit and e2e runs)
FROM base AS dev
# openssl makes the browser tests' certificate (HTTPS, as a phone sees the page)
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

FROM base AS app
ENTRYPOINT ["bun", "run", "/app/src/server/main.ts"]
