<p align="center"><img src="src/web/icon/geam-128.png" width="128" height="128" alt="geam's icon: a sparrow peeking over a pane of window glass" /></p>

# geam

![Ask about a line in the page; Claude's answer appears under it](docs/media/thread-answer.gif)

Code review in one window, with Claude Code beside you. A GitHub-style diff, Ctrl+click to definitions, and
comment threads under the line that go to the Claude session doing the work, and come back answered.

*geam* is Romanian for window glass; say it "jam". Linux only for v1. MIT licensed.

## Quick start

You need Docker, git, Claude Code, and a Chromium-based browser (Chrome, Chromium, Edge or Brave).

1. Install the `geam` command. It goes to `~/.local/bin` and pulls the image:

   ```sh
   curl -fsSL https://github.com/korvyashka/geam/releases/latest/download/install.sh | sh
   ```

2. Add the plugin in Claude Code (the skill, and the hooks that keep answers in the page). install.sh prints
   these two lines too:

   ```
   /plugin marketplace add korvyashka/geam
   /plugin install geam@geam
   ```

3. In a repo, on your branch, ask Claude: **"review my branch"**.

The window opens on your branch's diff against its base. Read, click a line number, ask. Claude answers in
the thread. When Claude changes the code, the page refreshes by itself.

More on installing:

- `GEAM_BIN_DIR=<folder>` puts `geam` somewhere else than `~/.local/bin`.
- The image is `ghcr.io/korvyashka/geam`, for linux/amd64 and linux/arm64.
- `geam version` says which version you have. To upgrade, run a newer release's install line again.
- From a source checkout (`bin/geam` beside the `Dockerfile` and `.git`), geam builds its images instead of
  pulling them: `geam build`, or the first `geam start`.

## How it works

```
 you ── browser window ── page ──┐  127.0.0.1 only, with a token
                                 │
        geam container (Docker) ─┼─ git: your repo, mounted read-only
                                 └─ basedpyright: definitions and hover
                                 │
 question ──► your Claude session (its messaging socket)
 answer   ◄── geam reply T3  (Claude runs it; the page shows it)
```

Claude runs `geam start` from its own session, so geam knows which session to ask.
Everything runs in Docker. The only thing on your machine is `geam`, a small script that calls `docker`.

| | |
|---|---|
| ![Open a review: the files, a side-by-side diff, Viewed](docs/media/open-diff.gif) | ![Ctrl+click goes to the definition; Alt+← comes back](docs/media/definition.gif) |
| Open a review, read the diff, tick Viewed. | Ctrl+click a name to jump to its definition. |
| ![Select lines, press c, write a comment](docs/media/comment-selection.gif) | ![t walks the comments, z folds them](docs/media/walk-fold.gif) |
| Select lines, press <kbd>c</kbd>, comment. | <kbd>t</kbd> walks the comments; <kbd>z</kbd> folds them. |
| ![The sparrow walks and a short line says what Claude is doing, then the answer appears](docs/media/answering.gif) | ![A viewed file changes: a badge in the file list, bars beside the changed lines](docs/media/since-viewed.gif) |
| The sparrow walks while Claude works; the line beside it says on what. | A file you viewed changed? A badge says so, and bars mark the new lines. |

Comments can go to Claude at once (**Send to Claude**), wait for the end (**Comment only**, then **Finish
review**, with a message of your own if you like), or ask for a change (**Ask Claude to fix**).

Resolved a comment, and its code changed later? The comment unfolds and says so.

A file name in Claude's answer (`pkg/main.py:12`, `:12-20`, `./pkg/main.py`) is a link: click it to open the file there, at that line.

Under Claude's answer, the files it changed while answering, as a short diff. Click a change to go there.

![Claude's answer with its "Changed 1 file" box unfolded: a short diff](docs/media/thread-fix.gif)

Several reviews open? One window shows them all: they stand in a row above the files, and the ones where Claude
answered are marked. Click one and the window switches to it; what you typed in the other stays. A new review shows
up in the window that is open, and one that ends leaves the row. **Reviews** in the top bar (or <kbd>r</kbd>) lists them
with their open comments, and `geam list` shows the list as a page. Prefer a window for each review? Set
`GEAM_WINDOWS=each` ([Configuration](#configuration)).

Go-to-definition, hover and references work for Python (basedpyright). Other languages get the diff,
search and comments.

## On your phone

All you need is a phone: an SSH app for the terminal, its browser, and a way to reach the machine geam runs on.
Tell geam which of that machine's addresses to listen on, once, in `~/.config/geam/config`. Take one that only
your own devices can reach, for example a VPN address:

```sh
GEAM_LISTEN=192.0.2.1
```

Then tell Claude "I'm on my phone", or run it yourself:

```sh
geam phone
```

It prints a link. Tap it: the browser is paired and shows your open reviews, with their branch and open comments.
Tap one to open it. The address never changes, so put it on your home screen; it needs no link again.

- While phone access is on, `geam start` and `geam open` print the link too, and Claude gives it to you.
- The first link pairs one browser, once, within 24 hours. For another one (the home screen or another app may
  not share the browser's cookie): `geam phone --pair`.
- `geam phone --off` ends it and forgets the paired phones. `geam stop` ends only the review.
- The port is 47900; `GEAM_PHONE_PORT=48000` in the same file picks another. After a change there, run `geam phone`
  again. Both can also be set in the environment, which wins.
- When the network goes, the page that is open stays readable: every changed file, the comments, the list and the other
  open reviews. It says that Claude is not available, keeps what you type, and catches up when the network is back. Keep
  the tab open: over plain http a browser cannot load a closed page again without the network. Very large files, and the
  end of a very large branch, are not kept.
- It is plain http: use an address whose network is encrypted or your own.
- No answer after a reboot? Docker may have started before the address was there: `geam phone` (or `geam start`)
  starts it again.

What this exposes, and to whom: [docs/security.md](docs/security.md#on-your-phone).

## Keys

Press <kbd>?</kbd> in the page for the full list.

| Key | Does |
|---|---|
| <kbd>n</kbd> / <kbd>p</kbd> | next / previous change |
| <kbd>]</kbd> / <kbd>[</kbd> | next / previous file |
| <kbd>Ctrl+click</kbd> | go to definition |
| <kbd>Shift+F12</kbd> | every use of a name |
| <kbd>Alt+←</kbd> / <kbd>Alt+→</kbd> | back / forward |
| <kbd>Ctrl+P</kbd> | open any file |
| <kbd>Ctrl+Shift+F</kbd> | search the repo |
| <kbd>c</kbd> | comment on the selection |
| <kbd>Ctrl+Enter</kbd> | send what you typed |
| <kbd>t</kbd> / <kbd>Shift+T</kbd> | next / previous comment |
| <kbd>z</kbd> | fold / unfold all comments in the file |
| <kbd>r</kbd> | the open reviews: switch to another |
| <kbd>Ctrl+=</kbd> / <kbd>Ctrl+−</kbd> | bigger / smaller text |
| <kbd>Esc</kbd> | close a new comment |

On a small screen (a phone) there is one column and a bar of buttons instead: tap a line number to comment, tap
another for a range, press a name for a moment to go to its definition; ☰ has the files and the search.

## How answers reach Claude

- **The messaging socket (default).** Claude Code gives each session a local socket. `geam start` passes it to
  the container, and each question arrives in the session as a new message. No extra tools needed.
- **herdr (optional).** Inside the herdr terminal multiplexer, geam can type the question into the session's
  pane instead. It is the fallback when the socket is gone. `geam start --in-herdr` shows the page in a herdr
  pane.
- **The answer** goes back with `geam reply`. The plugin's hooks make sure it does: if Claude answers in the
  chat instead, the Stop hook nudges it once, then copies the chat answer into the thread.
- **What Claude is doing** shows in one short line beside the mascot while it works: "working on T3, T5
  queued", "editing app.ts", "running tests", then "answered T3", which fades. The hooks send it: a file's or
  a program's name, never what is in them.

The pill at the top of the page says which way is in use: "Claude attached · socket", "· herdr", or "no
Claude session".

## Configuration

geam reads `~/.config/geam/config`: lines of `NAME=value`, never run as a script. The same names in the environment
win.

| Setting | What it sets |
| --- | --- |
| `GEAM_LISTEN` | the address `geam phone` listens on ([On your phone](#on-your-phone)) |
| `GEAM_PHONE_PORT` | its port, 47900 when not set |
| `GEAM_STATE` | the folder geam keeps its state in: the reviews' threads, the paired phones, the window's browser profile. `$XDG_STATE_HOME/geam` when not set, which is usually `~/.local/state/geam` |
| `GEAM_WINDOWS` | `one`: a single window shows every review (also when not set). `each`: every review gets a window of its own |

`GEAM_STATE=~/geam-state` is that folder itself, with nothing added to it. Give the full path (it may start with `~`
or `$HOME`) of a folder only geam uses: `geam uninstall` offers to delete it. Environments that name the same folder
share their reviews and one list of them. geam does not move what the old folder holds: stop the reviews, move it
yourself, then start them again.

## Privacy

- **Local only.** The page listens on `127.0.0.1`, and every request needs the review's random token. So does the
  list of open reviews, a small server of its own that runs from the first review on. Only
  `geam phone`, which you run yourself, listens on one more address, the one you set.
- **Read-only.** Your repo, its `.git` and your virtualenv are mounted read-only. geam writes only to its own
  state folder, `~/.local/state/geam` unless [`GEAM_STATE`](#configuration) names another.
- **No telemetry.** geam sends nothing anywhere. Questions go to your own Claude session, and nowhere else.

## Security

The code under review is not trusted. Each question quotes the lines it is about, and a hostile branch could
hide instructions in them. geam quotes that code as data, but no quoting stops a model for sure. Review an
untrusted branch with a Claude session that has no secrets and careful permissions, and read what it proposes
before you accept it.

The threat model and what was checked: [docs/security.md](docs/security.md). To report a vulnerability:
[SECURITY.md](SECURITY.md).

## Commands

Claude runs these for you. You can too.

| Command | Does |
|---|---|
| `geam start [BASE]` | review the current branch (base: the PR's base, else the main line) |
| `geam start --name "Fix login"` | the same, with that name in the window's tabs and lists; `geam open --name` renames it |
| `geam open` / `geam url` | show the review in the window again (no review here: the list) / print the review's own address |
| `geam list` | the list of open reviews, in the window |
| `geam reply T3 "text"` | answer thread T3 |
| `geam phone` / `geam phone --off` | the open reviews on your phone, at the address you set / stop that |
| `geam status` | list running reviews |
| `geam stop` | end the review (threads are kept); so does the × on its tab in the window |
| `geam version` | this geam's version, and the image it uses |
| `geam pull` / `geam build` | fetch the image (installed) / build it (source checkout) |

## Troubleshooting

- **The pill says "no Claude session".** geam was started outside Claude. Ask Claude to start it, so it can
  pass its socket: `geam stop`, then "review my branch" in Claude.
- **No window opens.** geam looks for google-chrome, chromium, chromium-browser, microsoft-edge and
  brave-browser. Set `GEAM_BROWSER=<command>`, or open the address from `geam url`.
- **A new review shows in the open window, but the window stays behind the others.** Most desktops let no program
  raise a window. On X11, install `wmctrl` and geam uses it.
- **The dock shows a blurry or a plain browser icon.** geam installs its icon when it opens a window; a
  desktop may notice only at the next one. Close the window and run `geam open`. On Wayland this is set up for
  Chrome and Chromium only.
- **There is no Reviews button, or its list does not answer.** Run `geam list`: it starts the list's server again (it
  ends with a reboot). A review that was open before you upgraded geam may open in a window of its own until `geam stop`
  and `geam start`.
- **Ctrl+click does nothing.** Definitions need the project's virtualenv. geam finds `.venv` and poetry
  environments; set `GEAM_VENV=<path>` for another one.
- **`permission denied` from Docker.** Your user needs to run `docker` without sudo (the `docker` group).
- **"the Claude session that started this review is gone".** That session was restarted, so it has a new
  socket. `geam stop`, then ask Claude to start the review again.
- **"could not pull geam's image".** Docker is not running, or your user cannot use it without sudo.
  Fix that, then `geam pull` (or just `geam start`) tries again.
- **A build from source fails to download.** `GEAM_BUILD_NETWORK=host` builds on the host network.

## Uninstall

```sh
geam uninstall
```

It stops running reviews and removes the images, the `geam` command and the window's icon (`geam.png`,
`geam.svg`, `geam.desktop` and `geam-wayland.desktop` in `~/.local/share`). Then it asks before it deletes
its state folder, `~/.local/state/geam` or the one `GEAM_STATE` names (every review's threads, and the window's
browser profile).

Then remove the plugin in Claude Code:

```
/plugin uninstall geam@geam
/plugin marketplace remove geam
```

## License

MIT, see [LICENSE](LICENSE). Changes: [CHANGELOG.md](CHANGELOG.md).
