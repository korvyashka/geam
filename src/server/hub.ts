// The reviews on a phone: one server at one fixed address, published on the one address the user set (`geam phone`).
//   /pair      pairs a phone, once per code; its cookie then opens everything below
//   /          the open reviews
//   /reviews.json  the same, for the page, which switches between them by itself
//   /r/<key>/  one review: the page, and its data from the review's own server (pass.ts)
import { publicFile, secured } from "./page";
import { passOn, type Live } from "./pass";
import { originFor, pair, paired } from "./phone";
import { html, listPage, openReviews } from "./reviews";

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
export const LIST_JS = `const main = document.querySelector("main");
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
addEventListener("reviews", look); // this machine's window hears of a change (desk.ts)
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
  const pass = passOn({ running });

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

      if (p === "/") return remember(listPage(await list(), (key) => `/r/${key}/`, false, "/list.js"), secret);
      if (p === "/list.js") return secured(new Response(LIST_JS, { headers: { "content-type": "text/javascript; charset=utf-8" } }));
      if (p === "/reviews.json") return secured(Response.json({ reviews: await list() }, { headers: { "cache-control": "no-store" } }));
      return pass.answer(req, srv, url, origin);
    },
    websocket: {
      open: pass.open,
      message() {}, // the page sends nothing
      close: pass.close,
    },
  });
  return { port: server.port as number, stop: () => void server.stop(true) };
}
