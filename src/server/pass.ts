// A review under /r/<key>/ of a list server (the phone's, hub.ts; this machine's, desk.ts). The page itself is the list
// server's own, so it is one page for all reviews, whatever version of geam each one runs; only the data comes from the
// review's server, which gets the review's token here. The token never reaches the browser.
import type { ServerWebSocket } from "bun";
import { pageBuild, pageFile, secured } from "./page";
import { AS, gonePage, KEY, type Upstream } from "./reviews";

/** The live connection of a page to the review it shows. */
export type Live = { kind: "review"; to: string; token: string; build: string; up?: WebSocket };

/** What the page asks of a review's server (not /internal, which is the session's). */
const DATA = /^(ws|api\/.*)$/;
const text = (s: string, status: number) => secured(new Response(s, { status }));

export type PassOptions = {
  running: (key: string) => Promise<Upstream | null>;
  /** this machine's own window (desk.ts) */
  desk?: boolean;
};

export function passOn(o: PassOptions) {
  const own = pageBuild();

  /** The answer to a request for /r/…, from a browser that is let in; undefined once it is a live connection. */
  const answer = async (req: Request, srv: { upgrade(req: Request, o: { data: Live }): boolean }, url: URL, origin: string): Promise<Response | undefined> => {
    const m = /^\/r\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
    if (!m || !KEY.test(m[1])) return text("not found", 404);
    const [, key, rest] = m;
    if (rest === undefined) return secured(new Response(null, { status: 302, headers: { location: `/r/${key}/` } }));
    if (/%2f|%5c|%2e/i.test(rest)) return text("not found", 404);
    const page = pageFile(rest, origin, { desk: o.desk });
    if (!page && !DATA.test(rest)) return text("not found", 404);
    const u = await o.running(key);
    if (!u) return secured(gonePage(o.desk ? "/window.js" : ""));
    if (page) return secured(await page);
    const build = await own;
    if (rest === "ws") {
      const data: Live = { kind: "review", to: `ws://${u.at}/ws`, token: u.token, build };
      return srv.upgrade(req, { data }) ? undefined : text("websocket expected", 400);
    }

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
      // the page is of this server's version, not the review's
      if (rest === "api/info" && r.ok) return secured(Response.json({ ...((await r.json()) as object), build }));
      // only what the page needs: the review's own cookie holds its token
      return secured(new Response(r.body, { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" } }));
    } catch {
      return text("the review does not answer", 502);
    }
  };

  const open = (ws: ServerWebSocket<Live>) => {
    const { to, token, build } = ws.data;
    const up = new WebSocket(to, { headers: { ...AS, "x-geam-token": token } } as unknown as string[]);
    ws.data.up = up;
    up.onmessage = (m) => {
      const s = String(m.data);
      ws.send(s.startsWith('{"type":"hello"') ? JSON.stringify({ ...JSON.parse(s), build }) : s);
    };
    up.onclose = up.onerror = () => ws.close(); // the page connects again by itself
  };
  return { answer, open, close: (ws: ServerWebSocket<Live>) => ws.data.up?.close() };
}
