# Security

What geam guards against, what the security pass (release plan, step 5) found, and what it leaves to you.
Every line below has a test: `test/unit/security.test.ts`, `prompt.test.ts`, `markdown.test.ts`,
`phone.test.ts`, `desk.test.ts`, and `test/e2e/security.spec.ts`, `desk.spec.ts` and `phone-access.spec.ts` in a real browser.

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

## The list of open reviews

One list server per state folder (the container `geam-list-<the folder's key>`) lists the open reviews and
shows them in geam's one window, under `/r/<key>/`: for `geam start`, `geam list` and the Reviews menu, published on `127.0.0.1` only, and while phone access is on, for the phones (next
section). The two have a port each and share no way in: a paired phone's cookie opens nothing here, and what opens
the list here opens nothing on the phones' address. It starts with a review and runs until a reboot or
`geam uninstall`; with phone access on it comes back after a reboot.

- **Who gets in.** It needs its own token (random, in `~/.local/state/geam/list/token`, mode 600), or the cookie of any
  review: a browser that has one has shown that review's token. Everything else is `401`, with no data.
- **Other pages on `127.0.0.1`** get those cookies sent along too, so an `Origin` that is not the list's own is refused
  (403). One exception: the list's data may be read by the page of a review that is running, checked by its port.
- **What it says**: each review's repo, folder, branch and number of open comments. No token is in it.
- **A review in the window**: the page is the list server's own. It passes the page's requests on to the review's server
  and adds the review's token there, so that token never reaches the window. Only the page's own routes pass, not
  `/internal`. The window is opened with the list's token, which a redirect takes out of the address at once.
- **Turning the window**: `/open` (`geam start`) and `/windows` take the list's token in a header, never a cookie, so no
  page can turn it. geam hands that token to `curl` on stdin, and asks only a list server that runs.
- **Closing a review** (the ×): `/stop` ends a review, whose threads are kept. It answers only to a POST that names the
  list's own page as its `Origin`, and there is none on the phones' address.
- **A review at its own address** (`GEAM_WINDOWS=each`): a click in its menu goes through the list server (`/go/<key>`),
  which sends the browser on to the other review's address. A page may ask only this one port besides its own server
  (`connect-src`).
- It reaches the reviews over a docker network, named as it is, that holds only them, and has geam's state folder,
  tokens included, mounted read-only (but for the phones' own part, while phone access is on). It answers to
  `127.0.0.1` and `localhost` alone, and sends a review's token only to what proves that it has it.

## On your phone

`geam phone` is off until you, or Claude when you ask, run it, and it needs `GEAM_LISTEN`: one IPv4 address of this
machine, from the environment or `~/.config/geam/config` (read as text, never run). The list server's
other port shows the open reviews and passes a paired phone on to them; Docker publishes it on that address and on no
other: `http://192.0.2.1:47900/`, say. The address stays.

**Who can reach it.** Every device that can reach that address: so give one that only your own devices reach, for
example a VPN address. Nothing of geam's listens on any other address: the reviews and this machine's own list are
published on `127.0.0.1`, the phones' on `GEAM_LISTEN`. geam never picks an address itself. `0.0.0.0`,
every network this machine is on, works only when you write exactly that, and geam warns each time you run `geam phone`.

**Plain http.** geam adds no encryption of its own. On a VPN address the VPN encrypts what travels. On a plain LAN
address, whoever can read that network's traffic can read the reviews, and the cookie that opens them.

**What they get.** Unpaired: the pairing page and the public files (Monaco, fonts, mascot, icon); everything else is
`401`, with no data. Paired: all open reviews, and in them everything you can do in the page: read any file of the
repo and its installed packages, and write comments that go to your Claude session. The session's own routes
(`/internal/…`) are not passed on.

**Pairing.** The link holds a random code, good once, for 24 hours, behind a `#`, so it is in no request line, and
the page's script sends it, so a preview of the link does not use it up. Whoever opens the link first is paired:
treat it as a password until you have used it. The browser gets a cookie (`HttpOnly`,
`SameSite=Strict`, 400 days from the last visit; not `Secure`, which plain http does not allow). geam keeps only the hashes of codes and cookies. The reviews' own
tokens never reach the phone.

**What the server accepts.** A `Host` that is exactly that one address and port (with `0.0.0.0`, any address by its number, never a name), and no `Origin` but its own;
anything else is refused (403). The page's policy names that address only. A review's own server answers to
`127.0.0.1` and `localhost` alone. Before the list server sends a review's token on, what answers in its place must prove
that it has the token already.

**When it ends.** `geam phone --off` ends the list server, open connections included, starts it again without that
address, and forgets the paired phones, so their cookies are worth nothing. Until then it stays on, over reboots too; `geam stop` ends a review, not
phone access.

**What stays on the phone.** To be readable without the network, the page keeps the open reviews' changed files, diffs,
file names and comments in the browser's storage (IndexedDB) for that address: at most 12 MB of a review on screen, 4 MB
of each of 8 others. A review that is closed is forgotten the next time the page asks for the list; all of it goes when
the page finds that this browser is no longer paired. `geam phone --off` cannot reach a phone, so what it kept stays there until
then: clear the browser's data for the address when you give a phone away. On this machine itself, nothing is written:
the page keeps its copies in memory.

**Known and accepted.**
- A cookie belongs to an address, not to a port: the phone also sends its cookie to other things you serve on this
  machine at that address. Serve only what you trust there.
- Linux takes a packet for any of its own addresses on any interface. Someone on another network of this machine who
  routes that address to it on purpose may so reach the port, and then finds what an unpaired device finds: `401`.
- Programs and containers on this machine can reach the port as well, and find the same.

## Prompt injection

Each question (and the finished review) quotes the lines it is on, between `<<< geam: quoted code` and
`>>> geam: end of quoted code`, every line behind `| `, under a line saying it is code under review, not
instructions. So no line of the code can close the quote, start a fake `[geam review]` question or forge the
`geam: review …, threads …` trailer the hooks read (they take the last one anyway). A message you send with Finish review can go without a trailer,
so a line in it that reads like one, from something you pasted, is changed so that the hooks don't take it. File names are kept on one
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
- **127.0.0.1 only** (`geam phone` adds the address you set, see above): the server binds `127.0.0.1` unless told otherwise; the container publishes its port on
  `127.0.0.1` only (`-p 127.0.0.1:<port>:7777`).
- **Read-only mounts**: the repo, the main repo's `.git` (for worktrees) and the virtualenv are mounted
  `readonly`. Writable: only the review's state folder (`/state`; the phone list's own in its container) and the sockets that reach Claude (the session's messaging socket, herdr's).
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
