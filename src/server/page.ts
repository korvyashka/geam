// What a review's server and the list servers (hub.ts, desk.ts) share: the public files, the page's policy, the cookie.
import { join, normalize, resolve } from "node:path";

export const APP = resolve(import.meta.dir, "../..");
const MONACO = join(APP, "node_modules/monaco-editor/min");
const ART = [
  ["/fonts/", join(APP, "node_modules/@fontsource")],
  ["/mascot/", join(APP, "src/web/mascot")],
  // a browser fetches the favicon on its own, without the cookie
  ["/icon/", join(APP, "src/web/icon")],
] as const;

/** The names this machine's own browser uses. A phone comes through the list server (hub.ts), which uses them too. */
export const HERE = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/;

/**
 * The cookie that carries a review's token is named after the token: cookies belong to a host, not to a port,
 * so two reviews on 127.0.0.1 sharing one name overwrote each other and the older window lost its access.
 */
export const cookieName = (token: string) => `geam_${new Bun.CryptoHasher("sha256").update(token).digest("hex").slice(0, 12)}`;

/** Library code and art, which need no token; null when the path is none of theirs. It must stay in their folder. */
export async function publicFile(p: string): Promise<Response | null> {
  const notFound = () => new Response("not found", { status: 404 });
  if (p.startsWith("/vs/")) {
    const f = Bun.file(join(MONACO, normalize(p).replace(/^\/+/, "")));
    return (await f.exists()) ? new Response(f) : notFound();
  }
  for (const [prefix, dir] of ART) {
    if (!p.startsWith(prefix)) continue;
    const abs = resolve(dir, decodeURIComponent(p.slice(prefix.length)));
    const f = Bun.file(abs);
    return abs.startsWith(dir + "/") && (await f.exists()) ? new Response(f) : notFound();
  }
  return null;
}

/**
 * The page's policy: scripts, styles, fonts, images and connections from this server only. Above all no image
 * from elsewhere (a reply steered by the code under review could carry data out in its address), no inline
 * script, no framing. Monaco's workers start from a data: URL and load their code from this host by name.
 * `origin` is the page's own; `list` the port of this machine's list of open reviews, which the page's menu asks.
 */
export const policy = (origin: string, list: number | null = null) =>
  [
    "default-src 'self'",
    `script-src 'self' ${origin}`,
    "worker-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data:",
    `connect-src 'self' ${origin.replace(/^http/, "ws")}${list ? ` ${origin.replace(/:\d+$/, "")}:${list}` : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

export function secured(res: Response): Response {
  res.headers.set("x-content-type-options", "nosniff");
  res.headers.set("referrer-policy", "no-referrer");
  return res;
}

/** Which version of the page this server hands out: its files change exactly when an open page would be out of date. */
export async function pageBuild(): Promise<string> {
  let h = 0n;
  for (const f of ["dist/web/app.js", "src/web/boot.js", "src/web/index.html", "src/web/style.css"]) {
    const file = Bun.file(join(APP, f));
    if (await file.exists()) h = Bun.hash(await file.arrayBuffer(), h) as bigint;
  }
  return h.toString(36);
}

const FILES: Record<string, string> = { "app.js": "dist/web/app.js", "boot.js": "src/web/boot.js", "style.css": "src/web/style.css" };
/**
 * A file of the page by its name, "" for the page itself; null when it is none of them. `list` as for policy();
 * `desk` tells the page that it is this machine's one window (desk.ts).
 */
export function pageFile(name: string, origin: string, o: { list?: number | null; desk?: boolean } = {}): Promise<Response> | null {
  if (Object.hasOwn(FILES, name)) return Promise.resolve(new Response(Bun.file(join(APP, FILES[name]))));
  if (name !== "" && name !== "index.html") return null;
  return (async () => {
    const html = await Bun.file(join(APP, "src/web/index.html")).text();
    return new Response(o.desk ? html.replace("<html ", "<html data-desk ") : html, {
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy(origin, o.list) },
    });
  })();
}
