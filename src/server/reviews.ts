// The open reviews, for the two servers that list them: the phone's (hub.ts) and this machine's own (desk.ts).
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { proof } from "./phone";
import { onBranch, reviewRow, type Review } from "./row";

export const KEY = /^[0-9a-f]{12}$/;
/** The name a review's own server answers to, wherever it is reached. */
export const AS = { host: "127.0.0.1" };

export type Upstream = { at: string; token: string };
type Thread = { status: string; messages: { author: string }[] };

/** `reviews` is the folder of the reviews' state folders; `at` says where a review's server is, as host:port. */
export function openReviews(reviews: string, at: (key: string) => string) {
  const upstream = (key: string): Upstream | null => {
    try {
      return { at: at(key), token: readFileSync(join(reviews, key, "token"), "utf8").trim() };
    } catch {
      return null;
    }
  };
  const keys = () => readdirSync(reviews).filter((k) => KEY.test(k)).sort();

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

  /** The name given with `geam start --name`, which bin/geam keeps in the state folder. */
  const labelOf = (key: string) => {
    try {
      return readFileSync(join(reviews, key, "name"), "utf8").replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, 60) || undefined;
    } catch {
      return undefined;
    }
  };

  const one = async (key: string): Promise<Review | null> => {
    const u = await running(key);
    if (!u) return null;
    const get = async (p: string) =>
      (await fetch(`http://${u.at}${p}`, { headers: { ...AS, "x-geam-token": u.token }, signal: AbortSignal.timeout(5000) })).json();
    try {
      const [info, t] = await Promise.all([get("/api/info"), get("/api/threads")]);
      const open = (t.threads as Thread[]).filter((x) => x.status === "open");
      const waiting = open.filter((x) => x.messages.at(-1)?.author === "claude");
      return { key, name: basename(info.repo), folder: dirname(info.repo), label: labelOf(key), branch: info.branch, open: open.length, waiting: waiting.length };
    } catch {
      return null;
    }
  };

  /**
   * End a review as `geam stop` does: its server exits, and its container with it. What is open in it is asked about
   * first, unless `sure`; `typed` is how many texts wait in the window's boxes, which only the window knows.
   */
  const stop = async (key: string, typed: number, sure: boolean): Promise<{ status: number; text: string }> => {
    const u = await running(key);
    const r = u && (await one(key));
    if (!u || !r) return { status: 404, text: "This review is not open any more." };
    const headers = { ...AS, "x-geam-token": u.token };
    try {
      if (!sure) {
        const { unsent } = await (await fetch(`http://${u.at}/api/threads`, { headers, signal: AbortSignal.timeout(5000) })).json();
        const has = [
          r.open && `${r.open} open thread${r.open === 1 ? "" : "s"}`,
          unsent && `${unsent} comment${unsent === 1 ? "" : "s"} not sent to Claude`,
          typed && `${typed} text${typed === 1 ? "" : "s"} typed but not added`,
        ].filter(Boolean);
        const what = `${r.label ?? r.name}${onBranch(r.branch) ? ` (${r.branch})` : ""}`;
        if (has.length) return { status: 409, text: `Close the review of ${what}?\n\nIt has ${has.join(", ")}. They are kept: geam start opens the review again.` };
      }
      const res = await fetch(`http://${u.at}/internal/stop`, { method: "POST", headers, signal: AbortSignal.timeout(5000) });
      if (res.status === 404) return { status: 502, text: "This review runs an older geam, which cannot be closed here. Run geam stop in its folder." };
    } catch {
      // no answer: it may have ended before it could give one
    }
    for (const until = Date.now() + 5000; Date.now() < until; await Bun.sleep(50)) if (!(await running(key))) return { status: 200, text: "stopped" };
    return { status: 502, text: "The review did not stop. Run geam stop in its folder." };
  };

  return {
    running,
    stop,
    list: async () => (await Promise.all(keys().map(one))).filter((r) => r !== null),
    /** the tokens of all reviews, the stopped ones' too */
    tokens: () => keys().map((k) => upstream(k)?.token).filter((t): t is string => Boolean(t)),
  };
}

/** A small page of its own: the list, or a line that says why there is none. */
export const html = (body: string, status = 200) =>
  new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>geam</title><link rel="icon" href="/icon/geam-192.png" /><link rel="apple-touch-icon" href="/icon/geam-192.png" />
<style>
:root { color-scheme: light dark; }
body { font: 17px/1.4 system-ui, sans-serif; margin: 0 auto; max-width: 40rem; padding: 1rem; }
h1 { font-size: 1.3rem; }
ul { list-style: none; margin: 0; padding: 0; }
a { display: block; padding: .9rem 1rem; margin: 0 0 .7rem; border: 1px solid #8886; border-radius: .7rem; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
a:hover, a:focus-visible { border-color: #7b6cf0; outline: none; }
li:has(> .close) { display: flex; align-items: flex-start; gap: .4rem; }
li:has(> .close) > a { flex: 1; min-width: 0; }
.close { flex: none; width: 2.2rem; height: 2.2rem; margin-top: .7rem; border: 0; border-radius: .5rem; background: none; color: inherit; font-size: 1.3rem; line-height: 1; opacity: .7; cursor: pointer; }
.close:hover, .close:focus-visible { background: #8884; opacity: 1; outline: none; }
small { display: block; opacity: .7; }
.open { float: right; margin-left: 1rem; }
.waiting a { border-color: #7b6cf0; box-shadow: inset 4px 0 0 #7b6cf0; }
.answered { background: #6353d9; color: #fff; border-radius: 1rem; padding: .1rem .6rem; font-size: .85em; font-weight: 600; }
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

const scripts = (urls: string[]) => urls.map((u) => `<script src="${u}"></script>`).join("");

/** The page that lists them, each with an × where the window may close it (`closes`); its scripts keep it true, also when the network goes. */
export const listPage = (reviews: Review[], href: (key: string) => string, closes: boolean, ...js: string[]) => {
  const body = reviews.length ? `<ul>${reviews.map((r) => reviewRow(r, href(r.key), closes)).join("\n")}</ul>` : "<p>No review is open. Ask Claude to open one: this page shows it by itself.</p>";
  return html(`<p id="say" role="status" hidden>No internet. The list may be old.</p><main>${body}</main>${scripts(js)}`);
};

export const gonePage = (...js: string[]) => html(`<p>This review is not open any more.</p><a href="/">The open reviews</a>${scripts(js.filter(Boolean))}`, 502);
