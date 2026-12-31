# Changelog

What changed in each release of geam. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

A release takes its notes from the section named after its version (`## 0.1.0`, `## [0.1.0] - 2026-12-20` or
`## 0.1.0 — 2026-12-20`): write it before running the release, and put the date in its heading.

## [Unreleased]

### Changed

- A tab says only the folder's name; the folder it is in, the branch and the open threads are in its tooltip. Two of the
  same name have the parent folder too. On a detached HEAD the top bar and the lists name no branch, instead of "HEAD".
- `geam reply` for a review that was stopped says so, and never adds the answer to another review.
- One geam window shows every review, as on the phone. `geam start` and `geam open` switch the window that is open to the
  review instead of opening another, and bring it to the front where the desktop allows it (X11 with `wmctrl`). The open
  reviews stand in a row above the files: those where Claude answered are marked, one that ends leaves the row.
  `GEAM_WINDOWS=each` (in the environment or `~/.config/geam/config`) keeps a window for each review. The window has an
  address of its own, so theme and text size start anew there, and a draft typed in an old window stays at that
  review's own address (`geam url`).
- The list servers hand out the page themselves, so a review that still runs an older geam opens in the same page, on
  the phone too.
- The filter above the file list matches as fuzzily as Ctrl+P (`crtpy` finds `shop/cart.py`), still only over
  the changed files, with the best match first; an empty filter keeps the normal order.
- Thread → its fix is a regular feature now, always on: under Claude's answer, the files it changed while
  answering. The ⚙ setting that turned it on is gone, with the ⚙ button; a setting saved as off no longer hides
  it.
- Going to a thread (`t` / `Shift+T`, the counter's arrows, a file link to a line with an open thread) shows its
  end when it is taller than the window: the last message and the reply box, not its top.

### Added

- A message with **Finish review**: the button opens a small box for it. Claude gets it as your note on the whole
  review, before the comments, and answers it in the chat. It is optional: click, then Ctrl+Enter, finishes as before.
- Close a review from the window: the × on its tab, a middle click on the tab, or the × beside it in **Reviews** and in
  the list. It ends as with `geam stop`; with open threads, or comments not sent, it asks first, and all of them are
  kept. The window turns to the next review, or to the list when none is left. The row of tabs now shows with a single
  review too.
- `geam start --name "Fix login"` (and `geam open --name`): the name a review has in its tab and in the lists instead
  of its folder's. It is kept over `geam stop` and `geam start` until you give another; an empty one takes it back.
- geam stays readable when the network goes, on the phone above all: the changed files, diffs and threads of the
  open reviews are kept on the device while the page is open, and you can go through them, the list and from one review
  to another. A banner says "No internet — Claude is not available now"; sending is off meanwhile, what you type stays,
  and the page catches up by itself once the network is back. On the phone the page switches between reviews without
  loading again, and has the Reviews button too. A page closed while offline does not open again until the
  network is back.
- **Reviews** in the top bar (`r`): the open reviews, with repo, branch and open comments, this window's marked and those
  where Claude answered standing out. A click switches the window to that review. `geam list` opens the same list
  as a page, and so does `geam open` where no review runs. The list on the phone marks answered reviews too.
- The page works on a phone: on a small screen the diff is one column with wrapped lines, the file list is a
  drawer (☰), and a bar at the bottom has buttons for the next / previous change, file and comment, Viewed and
  Finish review. Tap a line number to comment on it, then another to take in the lines between; press a name for
  a moment to go to its definition. The on-screen keyboard leaves the box you type in on screen. A wide window
  is as it was.
- `geam phone`: your open reviews on your phone, at one address that stays, `http://<address>:47900/`. `GEAM_LISTEN`
  sets the address (in the environment or `~/.config/geam/config`): one of this machine's that your own devices can
  reach, a VPN's for example. geam listens there and on no other; `GEAM_PHONE_PORT` picks
  another port. Tap the link it prints: the browser is paired and lists the reviews; tap one to open it. While it is
  on, `geam start` and `geam open` print the link too. `geam phone --off` ends it and forgets the paired phones.
- `GEAM_STATE` (in the environment or `~/.config/geam/config`) sets the folder geam keeps its state in, for every
  command and the Claude Code hooks. Not set, it stays `$XDG_STATE_HOME/geam`, else `~/.local/state/geam`.
- File names in a thread's text are links when the file is in the repo: a click opens it in the review, at
  the line (`pkg/main.py:12`), the range (`:12-20`) or the column (`:12:5`) it names, lit up for a moment.
  Paths from the repo's root, with or without `./`, in code spans and in plain text; a bare name (`main.py`)
  only when one file has it. Not inside fenced code or real links.

### Security

- A review's server answers only requests for `127.0.0.1` or `localhost`; any other `Host` is refused.

### Fixed

- A send goes out once, however many times it is tapped on a slow connection: a comment, a reply, a kept-back comment
  and Finish review. The button says "Sending…" and waits for the answer, and so does Ctrl+Enter. When no answer comes
  the text stays, and sending it again does not double what had arrived after all.
- Opening another file while the page refreshes after an edit on disk keeps that file and its cursor: the refresh no
  longer brings the old file, or its cursor, back.
- On a phone, the reply box no longer scrolls out of sight above the screen when the keyboard opens.
- Sending a reply in a thread taller than the window no longer slides the thread out of view: the reply box
  stays where it was, also when Claude's answer arrives and when another thread in the file grows.
- Going to a thread lands on it also when lines above it are wrapped or hidden and other threads share its line.

## [0.1.0] - 2026-12-17

The first public version. Linux only.

### Added

- A review window for the current branch: a GitHub-style diff against the PR's base (or the closest main line),
  side by side or in one column, with a file tree, a filter, and Viewed marks that survive a reload.
- Python code intelligence from basedpyright: Ctrl+click to the definition, hover, every use of a name
  (Shift+F12), back and forward (Alt+←/→ and the mouse's side buttons).
- Ctrl+P opens any file of the repo; Ctrl+Shift+F searches it, the branch's files first.
- Comment threads under the line, on one line or a selection: send to Claude at once, keep back until
  Finish review, or ask Claude to fix. Edit, delete, resolve, fold (z), walk them across files (t / Shift+T).
  Threads whose code changed are marked Outdated.
- Questions reach the Claude session that started the review over Claude Code's own messaging socket; typing
  into its herdr pane is the fallback. Claude answers with `geam reply`, and the page shows it at once.
- A Claude Code plugin: the `geam` skill, and hooks that make sure every question asked in the page gets its
  answer there.
- The page refreshes when the code changes on disk, and reloads itself after an update.
- Themes, font size, and a `?` card with every control.
- Everything runs in Docker; `geam` on the host is a small script. Any Chromium-based browser opens the window.
- Install with one line: `install.sh` puts `geam` in `~/.local/bin` and pulls its image (linux/amd64 and
  linux/arm64, on ghcr.io). `geam version`, `geam pull`, and `geam uninstall` to remove it all.
- On-demand GitHub workflows: tests, and a release (tests, images, the GitHub Release with `install.sh`, the
  plugin's version).
- An app icon: a sparrow peeking over a pane of window glass, as hand-drawn SVG with PNGs from 16 to 512 px
  (`src/web/icon/`). It is the favicon, the app window's icon and the README's header.
- A sharp icon in the Linux dock / taskbar: opening a window (or `geam pull`) puts the app icon and two hidden
  desktop entries that name the window into `~/.local/share` (`XDG_DATA_HOME`); `geam uninstall` removes them.
- A mascot: a pixel-art sparrow carrying a pane of window glass (*geam*). It is the page's logo; it walks in the top bar while Claude is answering a thread, and stands
  still otherwise (and always, with reduced motion).
- Experimental, off by default (⚙ settings): under Claude's answer, the files it changed while answering, as a
  folded compact diff whose changes jump to the code. Questions sent together say they share the change.
- Claude's status beside the mascot: one short line while Claude works on your questions ("working on T3, T5
  queued", "editing app.ts", "running tests", "reading main.py"), then "answered T3" or "done", which fades.
  A new PostToolUse hook (`geam hook tool`) sends it, at most once a second and only in a session that owes a
  review an answer; it sends a file's or a program's name, never contents.
- Changed since you last looked: a file ticked Viewed keeps its text then; when it changes afterwards, the file
  list shows a "changed" badge on it and each line changed since gets a thin bar beside its number.
- A resolved comment whose code changes afterwards unfolds and says "Code changed after you resolved this"; it
  stays resolved, and the mark goes with Dismiss or Resolve again.

### Security

- Code under review is quoted to Claude as data, so it cannot pose as geam's own text.
- Every route needs the review's token; requests from other origins are refused; a Content-Security-Policy;
  links only to http(s), mailto or relative addresses; images in replies are never loaded; symlinks cannot
  lead out of the repo. Details in [docs/security.md](docs/security.md).

[Unreleased]: https://github.com/korvyashka/geam/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/korvyashka/geam/releases/tag/v0.1.0
