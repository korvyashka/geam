// What a review's server and the phone's list server (hub.ts) both hand out: the public files, the page's policy.
import { join, normalize, resolve } from "node:path";

export const APP = resolve(import.meta.dir, "../..");
const MONACO = join(APP, "node_modules/monaco-editor/min");
const ART = [
  ["/fonts/", join(APP, "node_modules/@fontsource")],
  ["/mascot/", join(APP, "src/web/mascot")],
  // a browser fetches the favicon on its own, without the cookie
  ["/icon/", join(APP, "src/web/icon")],
] as const;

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
 * `origin` is the page's own.
 */
export const policy = (origin: string) =>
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

export function secured(res: Response): Response {
  res.headers.set("x-content-type-options", "nosniff");
  res.headers.set("referrer-policy", "no-referrer");
  return res;
}
