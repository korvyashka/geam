# geam — the plan for a public release

Status 2026-12-16. Everything here runs in Docker; the host gets one command and, optionally, a Claude Code
plugin.

## Decisions (made 2026-12-16)

| | decision | why |
|---|---|---|
| **Name** | **geam** (Romanian for window glass, said "jam") | short; the first name was already a well-known app's; no "Claude" in it (Anthropic's trademark) |
| **License** | **MIT** (`LICENSE`, copyright korvyashka 2026) | short and permissive |
| **History** | **a fresh, single-commit public history** | simplest |
| **Platforms for v1** | **Linux only** | macOS is untested |
| **Going public** | **2026-12-17, with v0.1.0** | |

## How it fits together (the design)

```
 reviewer ── Chrome window (or herdr pane) ── page (Monaco) ─┐ WebSocket + HTTP, 127.0.0.1 + token
                                                             │
                         geam-<review> container: Bun server ─┼─ git (repo mounted read-only)
                                                             ├─ basedpyright (venv mounted read-only)
                                                             │
  question ──► Claude session:  1. Claude Code messaging socket (default, no herdr needed)
                                 2. herdr pane typing (fallback)
  answer   ◄── `geam reply Tn` (CLI → container) ── made reliable by the hooks below
```

### Reliable answers
- Every question ends with `geam: review <name>, threads T3`.
- **UserPromptSubmit hook** notes which comments this session owes an answer.
- **Stop hook**: if any is still unanswered when Claude stops, it keeps Claude going once with the exact
  `geam reply` command; if Claude stops again, it copies Claude's chat answer into the comment. The page never
  waits for ever. Sessions with no geam question pay one file check.
- `geam reply` works from any folder.

### Questions without herdr
Claude Code gives every session a local messaging socket (`CLAUDE_CODE_MESSAGING_SOCKET`/`_TOKEN`, exported
to commands the session runs). `geam start`, run by Claude, passes them to the container, and questions go
there. The message format is undocumented, so step one is a spike: post a message, see it arrive as a turn.
If it works: the default transport. herdr stays as the fallback and the `--in-herdr` view.

Done (`feat/messaging-socket`). The format, found in Claude Code 2.1.348 and proven live: newline-delimited
JSON, `{"type":"auth","token":"…"}` first (optional on Linux and macOS, required on native Windows), then
`{"type":"user","message":{"role":"user","content":"…"}}`. The socket answers nothing. An idle session starts a
turn; it shows as "Another Claude session sent a message", and UserPromptSubmit gets the raw text (the trailer
too, so the hooks work as with herdr). Proven live on Linux: from the container to a Sonnet session in auto
and in manual mode, answered in the page. Also seen: Linux delivers without the token, and with a wrong one,
in both modes; geam sends it anyway. A dead socket (the session restarted) falls back to herdr when there is a
pane. Not tested: a busy session (the docs say it reads the message between tool calls), macOS, Windows.

## Steps, in order

1. **Fix what is open** — the stuck window; the page also reloads itself when its server was restarted on a
   newer version. Done.
2. **Reliable answers** — the hooks. Done, see above.
3. **Messaging-socket transport** — spike, then build; herdr becomes optional. Done, see above.
4. **Make it portable** (done) — `bin/geam` opens the window with the first of google-chrome, chromium,
   chromium-browser, microsoft-edge, brave-browser it finds (`GEAM_BROWSER` overrides); builds use Docker's own
   network (`GEAM_BUILD_NETWORK` picks another).
5. **Security pass**
   - Code from a reviewed PR goes into the Claude session as part of each question: quote it as data, and
     say so in the README (a hostile PR could hide instructions in code).
   - Re-check: token on every route, 127.0.0.1 only, path checks, markdown escaping, read-only mounts.
6. **Package** (built, `feat/package`; nothing published yet)
   - Images on ghcr.io (amd64 + arm64), tagged by version; `geam` pulls instead of building.
   - One install script: puts `geam` in `~/.local/bin`, pulls the image; `geam uninstall` removes both.
   - **Claude Code plugin** in the same repo: the skill and the hooks
     (`/plugin marketplace add <owner>/<repo>`, then `/plugin install geam@geam`). No symlinks by hand.
7. **CI and releases (GitHub Actions)** (built, `feat/package`; validated with actionlint, never run on GitHub)
   - **Tests on demand only** (a button in Actions; no runs on every push, to save Actions minutes) —
     and always as the first step of a release.
   - **Release, on demand** (`workflow_dispatch`, you type the version): tests → multi-arch images → GitHub
     Release with notes and the install script → plugin version bumped.

### How packaging works (steps 6–7)
- **One variable**: `GEAM_GITHUB=<owner>/<repo>` near the top of `bin/geam` is the only place the repo is
  written (a test keeps it so). It already names the repo as it will be called after the rename
  (owner/geam): the old name may not appear in the project (`no-old-name.test.ts`). The release workflow refuses to run while it differs from
  the repo it runs in, so a release before the rename stops at its first step; a different final name is a
  one-line change. The workflows themselves take the repo from GitHub.
- **Checkout or installed**: `bin/geam` beside a `Dockerfile` and a `.git` is a source checkout and builds
  `geam:latest` as before. Anywhere else (installed, or the plugin's own copy) it pulls
  `ghcr.io/<owner>/geam:<GEAM_VERSION>` (`:latest` when the copy has no release version). `--in-herdr` does the
  same with `geam-tb`, which is amd64 only (terminal-browser ships no arm64 build). `geam version`, `geam pull`.
- **install.sh** (POSIX sh, for `curl | sh`): Linux and Docker checked first, then `geam` from the same release
  into `~/.local/bin` (checked to be the geam script, replaced atomically), `geam pull`, a PATH hint when needed,
  and the two `/plugin` commands. The copy in the repo knows no repo or version; the release's copy has both
  written in (`scripts/release.sh assets`).
- **`geam uninstall`**: stops running reviews, removes every geam image (local builds and the registry's) and
  `~/.local/bin/geam` (a link to a checkout too; the checkout stays), then asks before deleting
  `~/.local/state/geam`. It prints the `/plugin uninstall` command.
- **The image** makes its JavaScript on the build machine (`--platform=$BUILDPLATFORM`), so the arm64 image,
  built under QEMU on an x86-64 runner, never runs Bun emulated; only apt, npm (basedpyright) and git run there.
- **Workflows**, `workflow_dispatch` only (and `workflow_call`, for the release): `test.yml` runs actionlint,
  the type check and unit tests, and the browser tests with `docker compose`, then `docker compose down -v`.
  `release.yml` (input: version) calls `test.yml`, checks the version (X.Y.Z or X.Y.Z-pre, new, a section in
  `CHANGELOG.md`), commits "Release vX.Y.Z" with the plugin's and `bin/geam`'s version, builds and pushes the
  images (a pre-release does not move `latest`), pushes the commit and tag, and creates the GitHub Release with
  the notes, `install.sh` and `geam`. `scripts/release.sh` holds those steps, so they are tested locally.
- **Proven** (in Docker): the unit tests for all of the above, with stub docker/curl and a fake HOME; the
  browser tests on the new Dockerfile; actionlint (`docker compose run --rm actionlint`) on both workflows.
- **Not proven before the first release**: anything on GitHub; the arm64 image; pulling from ghcr.io; the plugin installed through `/plugin`.
- **Before the first release**: the repo renamed (or `GEAM_GITHUB` set to its name); a `## X.Y.Z` section in
  `CHANGELOG.md`; the release job pushes its commit to `main` with the Actions token, so branch protection must
  let it. After it: packages pushed from a private repo start private, so make `geam` and `geam-tb` public in
  the package settings when the repo goes public.
8. **README and media**
   - Top gif, 30-second quick start, the diagram above, keys table, privacy (local only, read-only, no
     telemetry), troubleshooting, uninstall.
   - **I record** page-only gifs automatically (Playwright on a demo repo, re-runnable when the look changes).
9. **Repo hygiene**: LICENSE (done: MIT), CHANGELOG, a short SECURITY note (where to report a vulnerability).
10. **Go public**: a fresh single-commit history, make the repo public, cut v0.1.0.

## Next features (agreed 2026-12-16)
Use case: building a complex feature with Claude in rounds, reviewing in geam instead of the chat.
- Since last look: margin bar + file badge for what changed since you marked a file viewed.
- Thread → its fix (experimental): the code Claude changed while answering a thread, under the answer.
- Flag a resolved thread when the code under it changes later. (with "since last look")
- Claude's status at the top ("working on T3", "editing app.ts", "running tests"), from the hooks, beside the
  mascot. (after the mascot)
- Languages chosen in settings: go to definition for TypeScript, Go, …, only the language servers you pick.
