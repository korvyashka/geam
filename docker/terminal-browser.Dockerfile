# syntax=docker/dockerfile:1
# terminal-browser (Chromium drawn in the terminal with kitty graphics), for `geam start --in-herdr`.
# Same pinned tarball and checksum as its official installer (v0.19.0); telemetry off.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl libnss3 libgtk-3-0t64 libasound2t64 libgbm1 libxshmfence1 libdrm2 \
      fonts-dejavu-core fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*
ARG TB_URL=https://terminal-browser.sh/install/dl/stable/v0.19.0/terminal-browser-linux-x64.tar.gz
ARG TB_SHA256=9244661b7905c52df1d54a7b1e8647b316ac81e3173c8b2971b6579772d1da7b
RUN curl -fsSL --retry 3 "$TB_URL" -o /tmp/tb.tgz \
 && echo "$TB_SHA256  /tmp/tb.tgz" | sha256sum -c - \
 && mkdir -p /opt/terminal-browser && tar -xzf /tmp/tb.tgz -C /opt/terminal-browser --strip-components 1 \
 && rm /tmp/tb.tgz \
 && chown root:root /opt/terminal-browser/electron/chrome-sandbox && chmod 4755 /opt/terminal-browser/electron/chrome-sandbox \
 && (ldd /opt/terminal-browser/electron/pixel | grep 'not found' && exit 1 || true)
# Chromium's own sandbox needs namespaces that Docker's default profile forbids. The container is the
# boundary instead: unprivileged, your user id, and it only ever opens the local geam page.
ENV DO_NOT_TRACK=1 TERMINAL_BROWSER_NO_TELEMETRY=1 HOME=/tmp ELECTRON_DISABLE_SANDBOX=1
ENTRYPOINT ["/opt/terminal-browser/bin/terminal-browser"]
