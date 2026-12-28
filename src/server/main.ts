import { realpathSync, watch } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { baseFor, branchName, changedFiles, defaultBase, fileAt, listFiles, searchRepo, type ChangedFile } from "./git";
import { codeAt, follow } from "./anchor";
import { transportFor } from "./transport";
import { finishPrompt, questionPrompt } from "./prompt";
import { PythonLsp } from "./lsp";
import { ThreadStore, type Thread } from "./threads";
import { FixTracker } from "./fix";
import { changedSince, fingerprint, ViewedStore } from "./viewed";
import { originFor, phoneOrigin } from "./phone";
import { finished, oneLine, workingOn, type Status } from "./status";

export type Options = {
  repo: string;
  port: number;
  token: string;
  stateDir: string;
  /** the review's name on the host (its state folder's name; geam-<name> its container), for the hooks */
  review?: string;
  host?: string;
  base?: string;
  /** the session's messaging socket (CLAUDE_CODE_MESSAGING_SOCKET) and token: questions go there when given */
  messagingSocket?: string;
  messagingToken?: string;
  /** else its herdr pane */
  herdrSocket?: string;
  pane?: string;
  extraPaths?: string[];
  /** Which version of the page this server hands out; a page that sees another one after a reconnect reloads. */
  build?: string;
};

const APP = resolve(import.meta.dir, "../..");
const MONACO = join(APP, "node_modules/monaco-editor/min");
const FONTS = join(APP, "node_modules/@fontsource");
const MASCOT = join(APP, "src/web/mascot");
const ICON = join(APP, "src/web/icon");
/** The page's own files: they change exactly when an open page would be out of date. */
async function pageBuild(): Promise<string> {
  let h = 0n;
  for (const f of ["dist/web/app.js", "src/web/boot.js", "src/web/index.html", "src/web/style.css"]) {
    const file = Bun.file(join(APP, f));
    if (await file.exists()) h = Bun.hash(await file.arrayBuffer(), h) as bigint;
  }
  return h.toString(36);
}

/**
 * The cookie that carries a review's token is named after the token: cookies belong to a host, not to a port,
 * so two reviews on 127.0.0.1 sharing one name overwrote each other and the older window lost its access.
 */
export const cookieName = (token: string) => `geam_${new Bun.CryptoHasher("sha256").update(token).digest("hex").slice(0, 12)}`;

/**
 * The page's policy: scripts, styles, fonts, images and connections from this server only. Above all no image
 * from elsewhere (a reply steered by the code under review could carry data out in its address), no inline
 * script, no framing. Monaco's workers start from a data: URL and load their code from this host by name.
 * `origin` is the page's own: http here, https on the phone's address.
 */
const policy = (origin: string) =>
  [
    "default-src 'self'",
    `script-src 'self' ${origin}`,
    "worker-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data:",
    `connect-src 'self' ${origin.replace(/^http/, "ws")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

/** Where a path really leads, symlinks followed: the real path of its nearest part that exists, then the rest. */
function realOf(abs: string): string {
  let head = abs;
  let tail = "";
  for (;;) {
    try {
      return tail ? join(realpathSync(head), tail) : realpathSync(head);
    } catch {}
    const up = dirname(head);
    if (up === head) return abs;
    tail = tail ? join(basename(head), tail) : basename(head);
    head = up;
  }
}

/** A page's live connection, with the address it came by. */
type Client = { origin: string };

const IGNORED = /(^|\/)(\.git|node_modules|__pycache__|\.mypy_cache|\.ruff_cache|\.pytest_cache|\.venv)(\/|$)/;

export async function startServer(o: Options) {
  if (!o.token) throw new Error("a token is required");
  const repo = resolve(o.repo);
  const build = o.build ?? (await pageBuild());
  const cookie = cookieName(o.token);
  const base = o.base ? await baseFor(repo, o.base) : await defaultBase(repo);
  const review = o.review ?? basename(resolve(o.stateDir)); // in the container the state folder is /state
  const threads = new ThreadStore(join(o.stateDir, "threads.json"));
  const viewed = new ViewedStore(join(o.stateDir, "viewed.json"));
  // what the working tree looked like when each question was sent, for the answer's fix
  const fixes = new FixTracker(repo, join(o.stateDir, "fixes.json"));
  // what the review shows for a file: its new text, or the fact that it was deleted
  const printOf = async (f: Pick<ChangedFile, "path" | "status">) =>
    f.status === "D" ? "deleted" : fingerprint(await fileAt(repo, null, f.path));
  /** The code under a thread now, for those that follow their code (new side). */
  const codeUnder = async (t: Thread) =>
    t.side === "new" && t.code !== undefined ? codeAt(await fileAt(repo, null, t.path), t.line, t.endLine) : undefined;
  const lsp = new PythonLsp(repo, o.extraPaths ?? []);
  const sockets = new Set<ServerWebSocket<Client>>();
  /** Claude's last status in this review (src/server/status.ts), from the hooks */
  let status: Status | null = null;

  /** The page's own origin for a Host this review answers to: this machine, and the phone's address while it is on. */
  const ownOrigin = (host: string | null) => originFor(host, () => phoneOrigin(o.stateDir));

  const broadcast = (msg: unknown) => {
    const s = JSON.stringify(msg);
    for (const ws of sockets) {
      // a phone that was connected when phone access went off hears nothing more
      if (ownOrigin(new URL(ws.data.origin).host)) ws.send(s);
      else ws.close();
    }
  };

  // live refresh: any edit in the worktree tells the page to reload what it shows
  let pendingPaths = new Set<string>();
  let timer: Timer | null = null;
  const watcher = watch(repo, { recursive: true }, (_ev, name) => {
    if (!name || IGNORED.test(String(name))) return;
    pendingPaths.add(String(name));
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const paths = [...pendingPaths];
      pendingPaths = new Set();
      await reanchorAll(new Set(paths)).catch(() => {});
      broadcast({ type: "files-changed", paths });
    }, 250);
  });

  /**
   * Threads on the new side follow their lines through edits; lines that are gone make the thread outdated.
   * A resolved thread whose code changed after it was resolved is marked so.
   */
  async function reanchorAll(paths?: Set<string>) {
    for (const t of threads.list()) {
      if (t.side !== "new" || t.code === undefined || (paths && !paths.has(t.path))) continue;
      const text = await fileAt(repo, null, t.path);
      const { codeChanged, ...now } = follow({ line: t.line, endLine: t.endLine, code: t.code, resolvedCode: t.resolvedCode }, text);
      let changed = false;
      if (now.line !== t.line || now.endLine !== t.endLine || now.outdated !== Boolean(t.outdated)) {
        threads.update(t.id, now);
        changed = true;
      }
      if (t.status === "resolved" && t.resolvedCode === undefined) {
        // resolved before geam kept the code under it: what is there now is what you resolved
        threads.dismissChange(t.id, codeAt(text, t.line, t.endLine));
      } else if (t.status === "resolved" && codeChanged && !t.changedSinceResolved) {
        threads.codeChanged(t.id);
        changed = true;
      }
      if (changed) broadcast({ type: "thread", thread: t });
    }
  }
  await reanchorAll(); // edits made while the review was closed

  const authed = (req: Request, url: URL) => {
    const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/);
    return (
      req.headers.get("x-geam-token") === o.token ||
      url.searchParams.get("t") === o.token ||
      cookies.includes(`${cookie}=${o.token}`)
    );
  };

  /**
   * A path the page may read: repo-relative and inside the repo, or absolute and inside an installed-packages
   * folder (for definitions in libraries). Nothing else on the machine is reachable — not by a symlink either:
   * the branch under review can commit one that points anywhere (/state/token, /proc/self/environ, …).
   */
  const roots = (o.extraPaths ?? []).map((r) => resolve(r));
  const realDirs = [repo, ...roots].map(realOf);
  const inside = (abs: string, dirs: string[]) => dirs.some((d) => abs === d || abs.startsWith(d + "/"));
  const lexical = (p: string) => {
    if (isAbsolute(p)) {
      const abs = resolve(p);
      if (abs.startsWith(repo + "/")) return relative(repo, abs);
      if (inside(abs, roots)) return abs;
      throw new Error("path outside the repo");
    }
    const rel = relative(repo, resolve(repo, normalize(p)));
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("path outside the repo");
    return rel;
  };
  const safePath = (p: string | null) => {
    if (!p) throw new Error("path required");
    const path = lexical(p);
    if (!inside(realOf(isAbsolute(path) ? path : join(repo, path)), realDirs)) throw new Error("path outside the repo");
    return path;
  };

  const json = (v: unknown, status = 200) => Response.json(v, { status });

  const transport = transportFor(o);
  const deliver = async (prompt: string) => {
    if (!transport) return "no Claude session is attached to this review";
    try {
      await transport.send(prompt);
      return null;
    } catch (e) {
      return String((e as Error).message);
    }
  };
  /**
   * Ask Claude now; on success the thread's kept-back messages count as delivered. First the working tree is kept
   * as it is, so the answer can show what Claude changed for it.
   */
  const send = async (t: Thread, text: string, fix = false) => {
    await fixes.asked([t.id], base, [t.path]).catch(() => {}); // never in the way of the question
    const error = await deliver(questionPrompt(review, t, text, fix));
    if (!error) threads.markSent(t.id);
    return error;
  };

  const api = async (req: Request, url: URL): Promise<Response> => {
    const p = url.pathname;
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    if (p === "/api/info")
      return json({ repo, base, build, branch: await branchName(repo), attached: Boolean(transport), transport: transport?.kind ?? null });
    if (p === "/api/files") {
      const files = await changedFiles(repo, base);
      return json({ base, files: await Promise.all(files.map(async (f) => ({ ...f, ...viewed.state(f.path, await printOf(f)) }))) });
    }
    if (p === "/api/viewed" && req.method === "POST") {
      const path = safePath(body.path);
      const f = (await changedFiles(repo, base)).find((x) => x.path === path);
      // the text then, so the lines that change afterwards can be shown
      const text = f && f.status !== "D" ? await fileAt(repo, null, path) : undefined;
      viewed.set(path, body.viewed && f ? await printOf(f) : null, body.viewed ? text : undefined);
      return json({ ok: true });
    }
    if (p === "/api/ls") return json({ files: await listFiles(repo) });
    if (p === "/api/search") return json({ results: await searchRepo(repo, url.searchParams.get("q") ?? "") });
    if (p === "/api/content") {
      const path = safePath(url.searchParams.get("path"));
      const oldPath = url.searchParams.get("oldPath") ? safePath(url.searchParams.get("oldPath")) : path;
      const now = await fileAt(repo, null, path);
      // since: the lines changed since the file was marked Viewed (none if it never was)
      const seen = viewed.seen(path);
      return json({ old: await fileAt(repo, base, oldPath), new: now, since: seen === undefined ? [] : changedSince(seen, now) });
    }
    if (p === "/api/file") {
      const path = safePath(url.searchParams.get("path"));
      return json({ path, text: await fileAt(repo, null, path) });
    }
    if (p === "/api/definition") return json({ locations: await lsp.definition(safePath(body.path), body.line, body.column) });
    if (p === "/api/references") return json({ locations: await lsp.references(safePath(body.path), body.line, body.column) });
    if (p === "/api/hover") return json({ text: await lsp.hover(safePath(body.path), body.line, body.column) });

    if (p === "/api/status") return json({ status });
    if (p === "/api/threads" && req.method === "GET")
      return json({ threads: threads.list(), unsent: threads.unsent().reduce((n, x) => n + x.messages.length, 0) });
    if (p === "/api/finish" && req.method === "POST") {
      const items = threads.unsent();
      await fixes.asked(items.map((i) => i.thread.id), base, items.map((i) => i.thread.path)).catch(() => {});
      const error = await deliver(finishPrompt(review, items));
      if (!error) {
        threads.markSent();
        for (const { thread } of items) broadcast({ type: "thread", thread });
      }
      return json({ count: items.length, sendError: error });
    }
    if (p === "/api/threads" && req.method === "POST") {
      const anchor = { path: safePath(body.path), side: (body.side === "old" ? "old" : "new") as "old" | "new", line: body.line, endLine: body.endLine ?? body.line };
      const text0 = await fileAt(repo, anchor.side === "old" ? base : null, anchor.path);
      const t = threads.create(anchor, String(body.text ?? ""), { sent: false, code: codeAt(text0, anchor.line, anchor.endLine) });
      const error = body.send === false ? null : await send(t, String(body.text ?? ""), Boolean(body.fix));
      broadcast({ type: "thread", thread: t });
      return json({ ...t, sendError: error });
    }
    const em = /^\/api\/threads\/(T\d+)\/messages\/(\d+)$/.exec(p);
    if (em && req.method === "POST") {
      const t = threads.editMessage(em[1], Number(em[2]), String(body.text ?? ""));
      broadcast({ type: "thread", thread: t });
      return json(t);
    }
    // Dismiss "code changed after you resolved this": the code as it is now counts as seen
    const xm = /^\/api\/threads\/(T\d+)\/dismiss$/.exec(p);
    if (xm && req.method === "POST") {
      const t0 = threads.get(xm[1]);
      if (!t0) return json({ error: "no such thread" }, 404);
      const t = threads.dismissChange(t0.id, await codeUnder(t0));
      broadcast({ type: "thread", thread: t });
      return json(t);
    }
    const dm = /^\/api\/threads\/(T\d+)\/delete$/.exec(p);
    if (dm && req.method === "POST") {
      threads.delete(dm[1]);
      fixes.forget(dm[1]);
      broadcast({ type: "thread-deleted", id: dm[1] });
      return json({ ok: true });
    }
    // Send to Claude with nothing typed: send what this thread kept back (made with Comment only)
    const sm = /^\/api\/threads\/(T\d+)\/send$/.exec(p);
    if (sm && req.method === "POST") {
      const t = threads.get(sm[1]);
      if (!t) return json({ error: "no such thread" }, 404);
      const kept = threads.unsent().find((u) => u.thread.id === t.id)?.messages ?? [];
      if (!kept.length) return json({ error: "nothing to send" }, 400);
      const error = await send(t, kept.map((m) => m.text).join("\n\n"), Boolean(body.fix));
      broadcast({ type: "thread", thread: t });
      return json({ ...t, sendError: error });
    }
    const m = /^\/api\/threads\/(T\d+)\/(messages|status)$/.exec(p);
    if (m && req.method === "POST") {
      const [, id, what] = m;
      if (what === "status") {
        const t0 = threads.get(id);
        if (!t0) return json({ error: "no such thread" }, 404);
        const t = body.status === "resolved" ? threads.setStatus(id, "resolved", await codeUnder(t0)) : threads.setStatus(id, "open");
        broadcast({ type: "thread", thread: t });
        return json(t);
      }
      const t = threads.addMessage(id, "you", String(body.text ?? ""), { sent: false });
      const error = body.send === false ? null : await send(t, String(body.text ?? ""), Boolean(body.fix));
      broadcast({ type: "thread", thread: t });
      return json({ ...t, sendError: error });
    }
    return json({ error: "not found" }, 404);
  };

  /** What a request with the token gets. */
  const route = async (req: Request, url: URL, origin: string, srv: Server<Client>): Promise<Response | undefined> => {
    const p = url.pathname;
    if (p === "/ws") {
      return srv.upgrade(req, { data: { origin } }) ? undefined : new Response("websocket expected", { status: 400 });
    }
    if (p === "/" || p === "/index.html") {
      return new Response(Bun.file(join(APP, "src/web/index.html")), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": `${cookie}=${o.token}; HttpOnly; SameSite=Strict; Path=/${origin.startsWith("https:") ? "; Secure" : ""}`,
          "content-security-policy": policy(origin),
        },
      });
    }
    if (p === "/app.js") return new Response(Bun.file(join(APP, "dist/web/app.js")));
    if (p === "/boot.js") return new Response(Bun.file(join(APP, "src/web/boot.js")));
    if (p === "/style.css") return new Response(Bun.file(join(APP, "src/web/style.css")));
    if (p === "/internal/reply" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      if (!threads.get(body.id)) return json({ error: `no thread ${body.id}` }, 404);
      // the code changed since the question was sent
      const fix = await fixes.answered(body.id).catch(() => null);
      const t = threads.addMessage(body.id, "claude", String(body.text ?? ""), { fix });
      broadcast({ type: "thread", thread: t });
      return json({ ok: true });
    }
    // from the hooks: {working: ids} (a question came), {text} (a tool's phrase), {done: true, ids} (Claude stopped)
    if (p === "/internal/status" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^T\d+$/.test(x)) : []);
      const at = new Date().toISOString();
      if (body.done === true) {
        const answered = ids(body.ids).filter((id) => threads.get(id)?.messages.at(-1)?.author === "claude");
        status = { text: finished(answered), working: [], done: true, at };
      } else if (ids(body.working).length) {
        status = { text: workingOn(ids(body.working)), working: ids(body.working), done: false, at };
      } else if (oneLine(body.text)) {
        status = { text: oneLine(body.text), working: status && !status.done ? status.working : [], done: false, at };
      } else return json({ error: "a status needs working, text or done" }, 400);
      broadcast({ type: "status", status });
      return json({ ok: true });
    }
    if (p.startsWith("/api/")) {
      try {
        return await api(req, url);
      } catch (e) {
        return json({ error: String((e as Error).message) }, 400);
      }
    }
    return new Response("not found", { status: 404 });
  };

  const server = Bun.serve<Client>({
    port: o.port,
    hostname: o.host ?? "127.0.0.1",
    async fetch(req, srv) {
      const url = new URL(req.url);
      const p = url.pathname;
      // Only by the names this review is served at, whatever else is asked.
      const origin = ownOrigin(req.headers.get("host"));
      if (!origin) return new Response("forbidden", { status: 403 });

      // Monaco's own files are public library code, the fonts and the mascot public art; everything else needs
      // the review's token.
      if (p.startsWith("/vs/")) {
        const f = Bun.file(join(MONACO, normalize(p).replace(/^\/+/, "")));
        return (await f.exists()) ? new Response(f) : new Response("not found", { status: 404 });
      }
      // the bundled fonts are public too; the path must stay inside their folder
      if (p.startsWith("/fonts/")) {
        const abs = resolve(FONTS, decodeURIComponent(p.slice("/fonts/".length)));
        const f = Bun.file(abs);
        return abs.startsWith(FONTS + "/") && (await f.exists()) ? new Response(f) : new Response("not found", { status: 404 });
      }
      // and the mascot and the app icon (the favicon: a browser fetches it on its own, without the cookie)
      for (const [prefix, dir] of [["/mascot/", MASCOT], ["/icon/", ICON]] as const) {
        if (!p.startsWith(prefix)) continue;
        const abs = resolve(dir, decodeURIComponent(p.slice(prefix.length)));
        const f = Bun.file(abs);
        return abs.startsWith(dir + "/") && (await f.exists()) ? new Response(f) : new Response("not found", { status: 404 });
      }
      if (!authed(req, url)) return new Response("unauthorized", { status: 401 });
      // The browser sends the review's cookie with requests from any page of the same site, and every app on
      // 127.0.0.1 is the same site: only the page itself may use it. (The cli sends no Origin.)
      const from = req.headers.get("origin");
      if (from !== null && from !== origin) return new Response("forbidden", { status: 403 });
      const res = await route(req, url, origin, srv);
      res?.headers.set("x-content-type-options", "nosniff");
      res?.headers.set("referrer-policy", "no-referrer");
      return res;
    },
    websocket: {
      open: (ws) => {
        sockets.add(ws);
        ws.send(JSON.stringify({ type: "hello", build }));
        // what Claude is doing now; once it is done, a page that opens later has nothing to show
        if (status && !status.done) ws.send(JSON.stringify({ type: "status", status }));
      },
      close: (ws) => void sockets.delete(ws),
      message: () => {},
    },
  });

  return {
    port: server.port,
    stop() {
      watcher.close();
      lsp.stop();
      server.stop(true);
    },
  };
}

if (import.meta.main) {
  const env = process.env;
  if (!env.GEAM_TOKEN) throw new Error("GEAM_TOKEN is required");
  const srv = await startServer({
    repo: env.GEAM_REPO ?? process.cwd(),
    port: Number(env.GEAM_PORT ?? 7777),
    host: env.GEAM_HOST ?? "0.0.0.0",
    token: env.GEAM_TOKEN ?? "",
    stateDir: env.GEAM_STATE ?? "/state",
    review: env.GEAM_REVIEW || undefined,
    base: env.GEAM_BASE || undefined,
    messagingSocket: env.GEAM_MESSAGING_SOCKET || undefined,
    messagingToken: env.GEAM_MESSAGING_TOKEN || undefined,
    herdrSocket: env.GEAM_HERDR_SOCKET || undefined,
    pane: env.GEAM_PANE || undefined,
    extraPaths: (env.GEAM_EXTRA_PATHS ?? "").split(":").filter(Boolean),
  });
  console.log(`geam: serving ${env.GEAM_REPO} on :${srv.port}`);
}
