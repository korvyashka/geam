// The open reviews on this machine: one server on 127.0.0.1 (`geam list`, bin/geam).
//   /              the list, a page of its own
//   /reviews.json  the list for the Reviews menu in a review's page
//   /go/<key>      on to that review's own address
// Whoever asks needs the list's token (<reviews>/list/token), or the cookie of any review: a browser sends its
// 127.0.0.1 cookies to every port, so a window that shows a review has shown its token already.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cookieName, HERE, publicFile, secured } from "./page";
import { gonePage, html, KEY, listPage, openReviews } from "./reviews";

export type DeskOptions = {
  port: number;
  host?: string;
  /** the folder of the reviews' state folders; each one's `port` file has its port on this machine */
  reviews: string;
  /** where a review's server is, as host:port, from here */
  at: (key: string) => string;
};

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

export function startDesk(o: DeskOptions) {
  const { running, list, tokens } = openReviews(o.reviews, o.at);
  const portOf = (key: string) => read(join(o.reviews, key, "port"));

  const server = Bun.serve({
    port: o.port,
    hostname: o.host ?? "127.0.0.1",
    async fetch(req) {
      const text = (s: string, status: number) => secured(new Response(s, { status }));
      const host = req.headers.get("host") ?? "";
      if (!HERE.test(host)) return text("forbidden", 403);
      const url = new URL(req.url);
      const p = url.pathname;
      const open = await publicFile(p);
      if (open) return open;

      const own = read(join(o.reviews, "list/token"));
      const byAddress = own !== "" && url.searchParams.get("t") === own;
      const cookies = (req.headers.get("cookie") ?? "").split(/;\s*/);
      const known = byAddress || [own, ...tokens()].some((t) => t !== "" && cookies.includes(`${cookieName(t)}=${t}`));
      if (!known) return secured(html("<p>This window is not let in. Run <code>geam list</code>.</p>", 401));

      // Every app on 127.0.0.1 gets those cookies sent too: only this server's pages may use them, and for the
      // menu the page of a review that runs.
      const from = req.headers.get("origin");
      const outside = from !== null && from !== `http://${host}`;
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

      if (p === "/") {
        const res = listPage(await list(), (key) => `/go/${key}`);
        if (byAddress) res.headers.set("set-cookie", `${cookieName(own)}=${own}; HttpOnly; SameSite=Strict; Path=/`);
        return secured(res);
      }
      const key = /^\/go\/([^/]+)$/.exec(p)?.[1] ?? "";
      if (!KEY.test(key)) return text("not found", 404);
      const u = await running(key);
      const port = portOf(key);
      if (!u || !/^\d+$/.test(port)) return secured(gonePage());
      return secured(new Response(null, { status: 302, headers: { location: `http://${host.split(":")[0]}:${port}/?t=${u.token}`, "cache-control": "no-store" } }));
    },
  });
  return { port: server.port as number, stop: () => void server.stop(true) };
}

if (import.meta.main) {
  // in its container, on the docker network it shares with the reviews' containers
  const desk = startDesk({
    port: Number(process.env.GEAM_PORT),
    host: "0.0.0.0",
    reviews: process.env.GEAM_REVIEWS ?? "/reviews",
    at: (key) => `geam-${key}:7777`,
  });
  console.log(`geam: the list of open reviews on :${desk.port}`);
}
