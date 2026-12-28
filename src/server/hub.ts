// The reviews on a phone: one server at one fixed address, published on the one address the user set (`geam phone`).
//   /pair      pairs a phone, once per code; its cookie then opens everything below
//   /          the open reviews
//   /r/<key>/  one review, passed on to its own server. The review's token is added here and
//              never reaches the phone.
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { policy, publicFile, secured } from "./page";
import { originFor, pair, paired, proof } from "./phone";

export type HubOptions = {
  port: number;
  host?: string;
  /** the folder of the reviews' state folders */
  reviews: string;
  /** phone access's own */
  stateDir: string;
  /** where a review's server is, as host:port */
  at: (key: string) => string;
};

type Upstream = { at: string; token: string };
type Live = { to: string; token: string; up?: WebSocket };

const KEY = /^[0-9a-f]{12}$/;
/** The routes of a review the page itself uses (not /internal, which is the session's). */
const PAGE = /^(|index\.html|app\.js|boot\.js|style\.css|ws|api\/.*)$/;
const COOKIE = "geam_phone"; // plain http: no Secure, so no __Host- either
/** The name a review's own server answers to, wherever it is reached. */
const AS = { host: "127.0.0.1" };
const YEARLONG = 400 * 24 * 3600; // the longest browsers keep a cookie; every visit starts it again

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const html = (body: string, status = 200, head = "") =>
  new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>geam</title><link rel="icon" href="/icon/geam-192.png" /><link rel="apple-touch-icon" href="/icon/geam-192.png" />${head}
<style>
:root { color-scheme: light dark; }
body { font: 17px/1.4 system-ui, sans-serif; margin: 0 auto; max-width: 40rem; padding: 1rem; }
h1 { font-size: 1.3rem; }
ul { list-style: none; margin: 0; padding: 0; }
a { display: block; padding: .9rem 1rem; margin: 0 0 .7rem; border: 1px solid #8886; border-radius: .7rem; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
small { display: block; opacity: .7; }
.open { float: right; margin-left: 1rem; }
</style></head><body><h1>geam</h1>
${body}
</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    },
  );

// The code is behind the # so that it is in no request line, and the script sends it, so that a preview of the
// link does not use it up.
const PAIR_JS = `const say = (t) => (document.querySelector("#say").textContent = t);
fetch("/pair", { method: "POST", body: location.hash.slice(1) }).then(
  (r) => (r.ok ? location.replace("/") : say("This link was used already, or is older than ten minutes. Run geam phone --pair for a new one.")),
  () => say("No connection. Load the page again."),
);
`;

export function startHub(o: HubOptions) {
  const upstream = (key: string): Upstream | null => {
    try {
      return { at: o.at(key), token: readFileSync(join(o.reviews, key, "token"), "utf8").trim() };
    } catch {
      return null;
    }
  };
  /** The review, if it runs: whatever answers there must prove that it has the token before it is sent. */
  const running = async (key: string): Promise<Upstream | null> => {
    const u = upstream(key);
    if (!u) return null;
    const n = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
    try {
      const r = await fetch(`http://${u.at}/proof?n=${n}`, { headers: AS, redirect: "manual", signal: AbortSignal.timeout(3000) });
      return (await r.text()) === proof(u.token, n) ? u : null;
    } catch {
      return null;
    }
  };

  const list = async () => {
    const rows = await Promise.all(
      readdirSync(o.reviews).filter((k) => KEY.test(k)).map(async (key) => {
        const u = await running(key);
        if (!u) return null;
        const get = async (p: string) =>
          (await fetch(`http://${u.at}${p}`, { headers: { ...AS, "x-geam-token": u.token }, signal: AbortSignal.timeout(5000) })).json();
        try {
          const [info, t] = await Promise.all([get("/api/info"), get("/api/threads")]);
          const open = t.threads.filter((x: { status: string }) => x.status === "open").length;
          return { key, name: basename(info.repo), folder: dirname(info.repo), branch: info.branch, open };
        } catch {
          return null;
        }
      }),
    );
    const items = rows
      .filter((r) => r !== null)
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .map((r) => `<li><a href="/r/${r.key}/"><span class="open">${r.open} open</span><b>${esc(r.name)}</b> ${esc(r.branch)}<small>${esc(r.folder)}</small></a></li>`);
    return html(items.length ? `<ul>${items.join("\n")}</ul>` : "<p>No review is open. Ask Claude to open one: this page shows it by itself.</p>", 200, '<meta http-equiv="refresh" content="15" />');
  };

  const server = Bun.serve<Live>({
    port: o.port,
    hostname: o.host ?? "127.0.0.1",
    idleTimeout: 120, // a first definition can take a while
    async fetch(req, srv) {
      const text = (s: string, status: number) => secured(new Response(s, { status }));
      const origin = originFor(o.stateDir, req.headers.get("host"));
      if (!origin) return text("forbidden", 403);
      const from = req.headers.get("origin");
      if (from !== null && from !== origin) return text("forbidden", 403);
      const url = new URL(req.url);
      const p = url.pathname;
      const open = await publicFile(p);
      if (open) return open;

      const secret = (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
      const known = paired(o.stateDir, secret);
      const remember = (res: Response, s: string) => {
        res.headers.set("set-cookie", `${COOKIE}=${s}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${YEARLONG}`);
        return secured(res);
      };
      if (p === "/pair.js") return secured(new Response(PAIR_JS, { headers: { "content-type": "text/javascript; charset=utf-8" } }));
      if (p === "/pair" && req.method === "POST") {
        const s = known ? secret : pair(o.stateDir, (await req.text()).slice(0, 100));
        return s ? remember(new Response("paired"), s) : text("unauthorized", 401);
      }
      if (p === "/pair") return secured(html('<p id="say">Pairing this phone…</p><script src="/pair.js"></script>'));
      if (!known) return secured(html("<p>This browser is not paired. Run <code>geam phone --pair</code> and open the link it prints here.</p>", 401));

      if (p === "/") return remember(await list(), secret);
      const m = /^\/r\/([^/]+)(?:\/(.*))?$/.exec(p);
      if (!m || !KEY.test(m[1])) return text("not found", 404);
      const [, key, rest] = m;
      if (rest === undefined) return secured(new Response(null, { status: 302, headers: { location: `/r/${key}/` } }));
      if (!PAGE.test(rest) || /%2f|%5c|%2e/i.test(rest)) return text("not found", 404);
      const u = await running(key);
      if (!u) return secured(html('<p>This review is not open any more.</p><a href="/">The open reviews</a>', 502));
      if (rest === "ws")
        return srv.upgrade(req, { data: { to: `ws://${u.at}/ws`, token: u.token } }) ? undefined : text("websocket expected", 400);

      const headers: Record<string, string> = { ...AS, "x-geam-token": u.token };
      const type = req.headers.get("content-type");
      if (type) headers["content-type"] = type;
      try {
        const r = await fetch(`http://${u.at}/${rest}${url.search}`, {
          method: req.method,
          headers,
          body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
          redirect: "manual",
        });
        // only what the page needs: the review's own cookie holds its token
        const res = new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" } });
        if (r.headers.has("content-security-policy")) res.headers.set("content-security-policy", policy(origin));
        return secured(res);
      } catch {
        return text("the review does not answer", 502);
      }
    },
    websocket: {
      open(ws) {
        const up = new WebSocket(ws.data.to, { headers: { ...AS, "x-geam-token": ws.data.token } } as unknown as string[]);
        ws.data.up = up;
        up.onmessage = (m) => void ws.send(String(m.data));
        up.onclose = up.onerror = () => ws.close(); // the page connects again by itself
      },
      message() {}, // the page sends nothing
      close: (ws) => ws.data.up?.close(),
    },
  });
  return { port: server.port as number, stop: () => void server.stop(true) };
}

if (import.meta.main) {
  const env = process.env;
  // in its container, on the docker network it shares with the reviews' containers
  const hub = startHub({
    port: Number(env.GEAM_PORT),
    host: "0.0.0.0",
    reviews: env.GEAM_REVIEWS ?? "/reviews",
    stateDir: env.GEAM_STATE ?? "/state",
    at: (key) => `geam-${key}:7777`,
  });
  console.log(`geam: the phone's list on :${hub.port}`);
}
