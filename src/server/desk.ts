// The open reviews on this machine: one server on 127.0.0.1 (bin/geam starts it), whose window shows them all.
//   /              the list, a page of its own; with ?open=<key>, on to that review: how geam opens the window
//   /r/<key>/      a review: the page, and its data from the review's own server (pass.ts)
//   /ws            the window's own connection: it hears which reviews are open, and which one to show
//   /open          `geam start`: show this review in the window that is open. The answer says whether one did
//   /stop          the window's ×: end a review, as `geam stop` does; answers with a question first when it has open work
//   /windows       how many windows are open, for a geam that is about to start this server anew
//   /reviews.json  the list, also for the Reviews menu in the page of a review at its own address
//   /go/<key>      on to that review's own address, for that menu
// Whoever asks needs the list's token (<reviews>/list/token), or the cookie of any review: a browser sends its
// 127.0.0.1 cookies to every port, so a window that shows a review has shown its token already.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { LIST_JS } from "./hub";
import { cookieName, HERE, publicFile, secured } from "./page";
import { passOn, type Live } from "./pass";
import { gonePage, html, KEY, listPage, openReviews } from "./reviews";

export type DeskOptions = {
  port: number;
  host?: string;
  /** the folder of the reviews' state folders; each one's `port` file has its port on this machine */
  reviews: string;
  /** where a review's server is, as host:port, from here */
  at: (key: string) => string;
  /** a window was open at the server before this one: it connects again in a moment */
  windowOpen?: boolean;
};

type Data = Live | { kind: "window" };
type Window = ServerWebSocket<Data>;

/** How often the reviews are asked what is new, while a window is open. */
const LOOK = 4_000;
/** A window on its way (it was just opened, or connects again) is there by then. */
const COMING = 8_000;
/** A window that is alive answers by then. */
const PATIENCE = 3_000;

// The window at the list, or at a review that is gone. The page of a review does the same itself (web/app.ts).
const WINDOW_JS = `const connect = () => {
  const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws");
  const focus = () => ws.readyState === 1 && ws.send('{"focus":true}');
  addEventListener("focus", focus);
  ws.onopen = () => document.hasFocus() && focus();
  ws.onclose = () => (removeEventListener("focus", focus), setTimeout(connect, 1500));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "reviews") {
      const n = m.reviews.reduce((n, r) => n + r.waiting, 0);
      document.title = (n ? "(" + n + ") " : "") + "geam reviews";
      dispatchEvent(new Event("reviews"));
    }
    if (m.type !== "open") return;
    ws.send(JSON.stringify({ opened: m.n }));
    const to = m.key ? "/r/" + m.key + "/" : "/";
    if (to !== location.pathname) location.replace(to);
  };
};
document.title = "geam reviews";
connect();
document.addEventListener("click", async (e) => {
  const key = e.target.closest("[data-close]")?.dataset.close;
  if (!key) return;
  let typed = 0;
  try {
    typed = Object.values(JSON.parse(localStorage.getItem("geam.drafts:" + key)) ?? {}).filter((t) => t.trim()).length;
  } catch {}
  const stop = (sure) => fetch("/stop", { method: "POST", body: JSON.stringify({ key, typed, sure }) });
  try {
    let r = await stop(false);
    if (r.status === 409) {
      if (!confirm(await r.text())) return;
      r = await stop(true);
    }
    if (!r.ok && r.status !== 404) alert(await r.text());
  } catch {
    alert("geam does not answer. Run geam list to start it again.");
  }
  dispatchEvent(new Event("reviews"));
});
`;

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

/** The open windows, the one used last at the end. */
function openWindows(list: () => Promise<unknown[]>, windowOpen: boolean) {
  let windows: Window[] = [];
  let coming = windowOpen ? Date.now() + COMING : 0;
  let asked = 0;
  const waiting = new Map<number, () => void>();
  let said = "";
  let looking = false;

  const look = async () => {
    if (looking || !windows.length) return;
    looking = true;
    try {
      const now = JSON.stringify({ type: "reviews", reviews: await list() });
      if (now === said) return;
      said = now;
      for (const ws of windows) ws.send(now);
    } catch {
      // the state folder is gone, or a review is: the next look says
    } finally {
      looking = false;
    }
  };
  const timer = setInterval(look, LOOK);

  /** True once the window has said that it shows the review. */
  const tell = (ws: Window, key: string) =>
    new Promise<boolean>((done) => {
      const n = ++asked;
      const end = (ok: boolean) => (clearTimeout(late), waiting.delete(n), done(ok));
      const late = setTimeout(() => end(false), PATIENCE);
      waiting.set(n, () => end(true));
      ws.send(JSON.stringify({ type: "open", key, n }));
    });

  return {
    count: () => windows.length,
    add(ws: Window) {
      windows.push(ws);
      coming = 0;
      if (said) ws.send(said);
      void look();
    },
    remove: (ws: Window) => void (windows = windows.filter((w) => w !== ws)),
    heard(ws: Window, message: string) {
      let m: { opened?: unknown; focus?: unknown };
      try {
        m = JSON.parse(message) ?? {};
      } catch {
        return;
      }
      if (typeof m.opened === "number") waiting.get(m.opened)?.();
      if (m.focus && windows.includes(ws)) windows = [...windows.filter((w) => w !== ws), ws];
    },
    /** Show a review ("" for the list) in one window. False when none did: then geam opens one. */
    async show(key: string): Promise<boolean> {
      while (!windows.length && Date.now() < coming) await Bun.sleep(50);
      for (const ws of [...windows].reverse())
        if (await tell(ws, key)) {
          void look(); // the review may be new
          return true;
        }
      coming = Date.now() + COMING;
      return false;
    },
    /** The reviews changed: say so now. */
    look,
    stop: () => clearInterval(timer),
  };
}

export function startDesk(o: DeskOptions) {
  const { running, list, tokens, stop } = openReviews(o.reviews, o.at);
  const portOf = (key: string) => read(join(o.reviews, key, "port"));
  const pass = passOn({ running, desk: true });
  const windows = openWindows(list, Boolean(o.windowOpen));

  const server = Bun.serve<Data>({
    port: o.port,
    hostname: o.host ?? "127.0.0.1",
    idleTimeout: 120, // a first definition can take a while
    async fetch(req, srv) {
      const text = (s: string, status: number) => secured(new Response(s, { status }));
      const host = req.headers.get("host") ?? "";
      if (!HERE.test(host)) return text("forbidden", 403);
      const url = new URL(req.url);
      const p = url.pathname;
      const open = await publicFile(p);
      if (open) return open;

      const own = read(join(o.reviews, "list/token"));
      const geam = own !== "" && req.headers.get("x-geam-token") === own;
      const byAddress = own !== "" && url.searchParams.get("t") === own;
      const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/);
      const known = geam || byAddress || [own, ...tokens()].some((t) => t !== "" && cookies.includes(`${cookieName(t)}=${t}`));
      if (!known) return secured(html("<p>This window is not let in. Run <code>geam list</code>.</p>", 401));

      // Every app on 127.0.0.1 gets those cookies sent too: only this server's pages may use them, and for the
      // menu the page of a review that runs.
      const from = req.headers.get("origin");
      const origin = `http://${host}`;
      const outside = from !== null && from !== origin;
      if (p === "/reviews.json") {
        const reviews = (await list()).map((r) => ({ ...r, here: from === `http://${host.split(":")[0]}:${portOf(r.key)}` }));
        if (outside && !reviews.some((r) => r.here)) return text("forbidden", 403);
        const res = Response.json({ reviews }, { headers: { "cache-control": "no-store", vary: "origin" } });
        if (outside) {
          res.headers.set("access-control-allow-origin", from);
          res.headers.set("access-control-allow-credentials", "true");
        }
        return secured(res);
      }
      if (outside) return text("forbidden", 403);

      if (p === "/open" || p === "/windows") {
        if (!geam) return text("forbidden", 403); // bin/geam alone
        if (p === "/windows") return text(String(windows.count()), 200);
        if (req.method !== "POST") return text("not found", 404);
        const key = (await req.text()).trim();
        if (key && !(KEY.test(key) && (await running(key)))) return text("gone", 404);
        return text((await windows.show(key)) ? "shown" : "none", 200);
      }
      if (p === "/stop" && req.method === "POST") {
        if (from !== origin) return text("forbidden", 403); // the window's own page: a browser names it with every POST
        const ask = await req.json().catch(() => null);
        if (!KEY.test(String(ask?.key))) return text("not found", 404);
        const done = await stop(String(ask.key), Math.max(0, Math.trunc(Number(ask.typed) || 0)), ask.sure === true);
        if (done.status === 200) void windows.look();
        return text(done.text, done.status);
      }
      if (p === "/ws") return srv.upgrade(req, { data: { kind: "window" } }) ? undefined : text("websocket expected", 400);
      if (p === "/") {
        const key = url.searchParams.get("open") ?? "";
        // by way of /: a desktop on Wayland knows the window, and its icon, by the address it was opened with (bin/geam)
        const res = KEY.test(key)
          ? new Response(null, { status: 302, headers: { location: `/r/${key}/`, "cache-control": "no-store" } })
          : listPage(await list(), (key) => `/r/${key}/`, true, "/list.js", "/window.js");
        if (byAddress) res.headers.set("set-cookie", `${cookieName(own)}=${own}; HttpOnly; SameSite=Strict; Path=/`);
        return secured(res);
      }
      const js = { "/list.js": LIST_JS, "/window.js": WINDOW_JS }[p];
      if (js) return secured(new Response(js, { headers: { "content-type": "text/javascript; charset=utf-8" } }));
      if (p.startsWith("/r/")) return pass.answer(req, srv, url, origin);
      const key = /^\/go\/([^/]+)$/.exec(p)?.[1] ?? "";
      if (!KEY.test(key)) return text("not found", 404);
      const u = await running(key);
      const port = portOf(key);
      if (!u || !/^\d+$/.test(port)) return secured(gonePage("/window.js"));
      return secured(new Response(null, { status: 302, headers: { location: `http://${host.split(":")[0]}:${port}/?t=${u.token}`, "cache-control": "no-store" } }));
    },
    websocket: {
      open: (ws) => (ws.data.kind === "window" ? windows.add(ws) : pass.open(ws as ServerWebSocket<Live>)),
      message: (ws, m) => (ws.data.kind === "window" ? windows.heard(ws, String(m)) : undefined), // a review's page sends nothing
      close: (ws) => (ws.data.kind === "window" ? windows.remove(ws) : pass.close(ws as ServerWebSocket<Live>)),
    },
  });
  return { port: server.port as number, stop: () => (windows.stop(), void server.stop(true)) };
}
