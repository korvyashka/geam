# Security

What geam guards against, what the security pass (release plan, step 5) found, and what it leaves to you.
Every line below has a test: `test/unit/security.test.ts`, `prompt.test.ts`, `markdown.test.ts`,
`phone.test.ts`, and `test/e2e/security.spec.ts` and `phone.spec.ts` in a real browser.

## The model

- The **reviewer** (you) and the **Claude session** are trusted; the **branch under review** is not: its code,
  file names and symlinks can be hostile.
- Anything else on the machine is not trusted either: other local users, other containers, and every other web
  page your browser has open, including other apps on `127.0.0.1`.
- The review's **token** (random, 24 bytes, in `~/.local/state/geam/<key>/token`, mode 600) is what lets anyone
  in. It travels in the window's address (`?t=`), in a cookie named after it, or in the `x-geam-token` header.

## Fixed in this pass

| Finding | Risk | Fix |
|---|---|---|
| Another page on `127.0.0.1` (any port: a dev server, the branch's own app) could POST to the review with your cookie. Every localhost port is the same *site*, so `SameSite=Strict` did not stop it. Proven in a browser. | Plant comments and send them to Claude: prompt injection from any local page. | A request that carries an `Origin` other than the page's own is refused (403), WebSocket included. The cli sends none and uses the header. |
| Markdown links with `javascript:` (and `vbscript:`, `data:`) went through `marked` untouched. | A reply from Claude, steered by the code under review, runs script in the page on a click. | Links only to `http(s)`, `mailto` or relative addresses; others become plain text. `rel="noopener noreferrer"`. |
| Images in replies loaded from any host. | A steered reply carries data out in an image address. | Images are never loaded: they become a link to open by hand. The page's CSP also allows images from itself only. |
| No Content-Security-Policy; an inline script in the page. | Any HTML that got through would run. | CSP: scripts, styles, fonts, images and connections from this server only, no inline script (it moved to `/boot.js`), no framing, no plugins. Plus `nosniff` and `Referrer-Policy: no-referrer` (the address holds the token). |
| A symlink in the branch was followed out of the repo (`leak.txt -> /state/token`, `/proc/self/environ`, …). | The page shows files outside the repo. | `safePath` resolves symlinks: the real path must be inside the repo or an installed-packages folder. |
| The code a comment is on was not in the question; once in, hostile code could address Claude or forge geam's own lines. | Prompt injection. | Quoted as data, see below. |

## On your phone

`geam phone` is off until you run it. It asks `tailscale serve` to put the review at
`https://<machine>.<tailnet>.ts.net:<port>`, the review's own port.

**Who can reach it.** Every device your tailnet's access rules let connect to this machine on that port: yours, and
other people's if you share the tailnet or the machine. Not the internet: geam never uses `tailscale funnel`, and
Funnel cannot use these ports (47100 to 47899). The server still listens on `127.0.0.1` only; tailscale passes the
requests on.

**What they get.** Without the token: `401`, and only the public files (Monaco, fonts, mascot, icon). With it,
everything you can do in the page: read any file of the repo and its installed packages, and write comments that
go to your Claude session. The address and the QR code hold the token, so treat them as a password: they are in
the terminal, and then in the phone's history.

**What the server accepts.** A request must name `127.0.0.1`, `localhost` or, while phone access is on, exactly
that one `ts.net` name and port as its `Host`; anything else is refused (403). An `Origin` must be the same address, https on the
phone's. The cookie is `Secure` there, and the page's policy names that address only.

**When it ends.** `geam phone --off` and `geam stop` first make the server refuse the name (a page still open on
the phone hears nothing more), then remove geam's own entry from tailscale; other entries are not touched. An entry
left by a reboot goes at the next `geam start`, `phone` or `stop`; until then it leads to a port of this machine on which nothing of
geam's listens. The token stays the same when the review starts again: to change it, stop the review and delete
`~/.local/state/geam/<key>/token`.

**Your machine's name becomes public.** For HTTPS, tailscale gets a certificate from Let's Encrypt, and every
certificate's name is listed in public logs. The name says nothing about the review and leads nowhere outside the tailnet.

## Prompt injection

Each question (and the finished review) quotes the lines it is on, between `<<< geam: quoted code` and
`>>> geam: end of quoted code`, every line behind `| `, under a line saying it is code under review, not
instructions. So no line of the code can close the quote, start a fake `[geam review]` question or forge the
`geam: review …, threads …` trailer the hooks read (they take the last one anyway). File names are kept on one
line. The skill tells Claude the same.

This lowers the risk; it cannot remove it. A model can still be talked into things by what it reads, and Claude
also reads the branch's files by itself. Review an untrusted branch with a session that has no secrets and
careful permissions, and read what it proposes before you accept it.

## Checked, nothing to fix

- **Token on every route**: every page, script, API call, `/internal/reply`, `/internal/status` and the WebSocket answer `401
  unauthorized` without it (wrong header, query or cookie alike), with no data. Public without the token: only
  Monaco's files (`/vs/`) and the bundled fonts (`/fonts/`), library code with no data.
- **Path traversal**: `..`, absolute paths, `%2e%2e`, `%2f`, `%5c` on `/api/file`, `/api/content` (both sides),
  `/api/viewed`, `/api/hover`, new threads, `/vs/` and `/fonts/` stay inside their folders.
- **127.0.0.1 only** (`geam phone` puts tailscale in front of it, see above): the server binds `127.0.0.1` unless told otherwise; the container publishes its port on
  `127.0.0.1` only (`-p 127.0.0.1:<port>:7777`).
- **Read-only mounts**: the repo, the main repo's `.git` (for worktrees) and the virtualenv are mounted
  `readonly`. Writable: only the review's state folder (`/state`) and the sockets that reach Claude (the session's messaging socket, herdr's).
- **Escaping**: raw HTML in thread text and replies is shown as text; file names, previews, errors and search
  hits are escaped. Hover text from basedpyright goes through Monaco's own (untrusted) markdown renderer.
- **File links in replies**: a file name in a reply becomes a link only when it is in the repo's file list
  (`/api/ls`, behind the token like every route). The link carries the path in an escaped attribute and goes
  nowhere by itself (`href="#"`); a click opens the file through `/api/file`, so `safePath` still decides.
- **Logs**: the server prints no token, whatever it is asked.
- **The status hook** (PostToolUse, `geam hook tool`) runs after Claude's tool calls but does nothing in a session
  that owes no review an answer. In one that does, it sends the review one phrase made of a file's name (Edit,
  Write, Read, Grep's folder) or a program's name (Bash's first word): never a file's contents, a command's
  arguments, a search pattern or a tool's output. It reads only the start of the hook's input, and sends to
  `127.0.0.1` with the token from the review's state folder. The server keeps the phrase as one line of at most
  80 characters, and the page shows it as text.

## Known and accepted

- `geam start` prints the window's address, token included, to the terminal of the session that ran it: that
  is how you (or Claude) open it. Anyone who can read your terminal or run `docker inspect` (the token is in the
  container's environment) can already act as you.
- Inside its container the server listens on all interfaces, so other containers on Docker's default bridge
  can reach its port. They need the token, and to ask for it as `127.0.0.1`.
- The container holds herdr's socket, which can type into any herdr pane. The server only ever prompts the one
  pane that started the review.
- A search for `amp` or `lt` highlights inside an escaped `&amp;` / `&lt;` and shows it oddly. Cosmetic only:
  the highlight adds `<mark>` tags and nothing else.
