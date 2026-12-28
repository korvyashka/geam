// The reviews on a phone: one server at one fixed address, published on the one address the user set (`geam phone`).
//   /pair      pairs a phone, once per code; its cookie then opens everything below
//   /          the open reviews
//   /reviews.json  the same, for the page, which switches between them by itself
//   /r/<key>/  one review, passed on to its own server. The review's token is added here and
//              never reaches the phone.
import { policy, publicFile, secured } from "./page";
import { originFor, pair, paired } from "./phone";
import { AS, gonePage, html, KEY, listPage, openReviews } from "./reviews";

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

type Live = { to: string; token: string; up?: WebSocket };

/** The routes of a review the page itself uses (not /internal, which is the session's). */
const PAGE = /^(|index\.html|app\.js|boot\.js|style\.css|ws|api\/.*)$/;
const COOKIE = "geam_phone"; // plain http: no Secure, so no __Host- either
const YEARLONG = 400 * 24 * 3600; // the longest browsers keep a cookie; every visit starts it again

// The code is behind the # so that it is in no request line, and the script sends it, so that a preview of the
// link does not use it up.
const PAIR_JS = `const say = (t) => (document.querySelector("#say").textContent = t);
fetch("/pair", { method: "POST", body: location.hash.slice(1) }).then(
  (r) => (r.ok ? location.replace("/") : say("This link was used already, or is older than 24 hours. Run geam phone --pair for a new one.")),
  () => say("No connection. Load the page again."),
);
`;

// The list keeps itself true, and stays when the network goes: loading the page then would leave the browser's error in
// its place. A review takes the list's place in the history: its page brings a list of its own (web/app.ts).
const LIST_JS = `const main = document.querySelector("main");
const say = document.querySelector("#say");
const get = (url) => fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) }).then(
  (r) => ((say.hidden = true), r),
  () => ((say.hidden = false), null),
);
const look = async () => {
  const r = document.hidden ? null : await get("/");
  if (!r) return;
  const page = new DOMParser().parseFromString(await r.text(), "text/html");
  const now = (page.querySelector("main") ?? page.body).innerHTML;
  if (now !== main.innerHTML) main.innerHTML = now;
};
setInterval(look, 15000);
document.addEventListener("visibilitychange", look);
addEventListener("online", look);
addEventListener("offline", look);
addEventListener("click", async (e) => {
  const a = e.target.closest("a");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  if (await get(a.href)) location.replace(a.href);
});
`;

export function startHub(o: HubOptions) {
  const { running, list } = openReviews(o.reviews, o.at);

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

      if (p === "/") return remember(listPage(await list(), (key) => `/r/${key}/`, "/list.js"), secret);
      if (p === "/list.js") return secured(new Response(LIST_JS, { headers: { "content-type": "text/javascript; charset=utf-8" } }));
      if (p === "/reviews.json") return secured(Response.json({ reviews: await list() }, { headers: { "cache-control": "no-store" } }));
      const m = /^\/r\/([^/]+)(?:\/(.*))?$/.exec(p);
      if (!m || !KEY.test(m[1])) return text("not found", 404);
      const [, key, rest] = m;
      if (rest === undefined) return secured(new Response(null, { status: 302, headers: { location: `/r/${key}/` } }));
      if (!PAGE.test(rest) || /%2f|%5c|%2e/i.test(rest)) return text("not found", 404);
      const u = await running(key);
      if (!u) return secured(gonePage());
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
