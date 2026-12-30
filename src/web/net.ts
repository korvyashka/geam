// Is the network there? navigator.onLine alone does not say: a phone claims to be online on a train with no signal, and
// its live connection can hang open for minutes after the network went. So a small request asks, whenever something
// failed or changed, and now and then while the page is in view.

/** Why Claude cannot be asked: no network; the review's server is silent; this browser is let in no more. */
export type Why = "" | "internet" | "server" | "out";

const EVERY = 15_000; // while all is well (a phone only)
const AGAIN = 2_000; // while it is not
const PATIENCE = 4_000;
/** A server that restarts is back by then: nothing is said of it. */
const GRACE = 3_000;

export type NetOptions = {
  /** the server is on this machine: it is there without the internet too, but Claude is not */
  local: boolean;
  /** what does not answer when the server is silent */
  name: string;
  /** a small request to the review's server */
  ask(signal: AbortSignal): Promise<Response>;
  /** why() changed */
  changed(): void;
  /** it answers again: connect and catch up, then call up(). Called again until then. */
  back(): void;
  /** the server refused this browser */
  refused(): void;
};

export function watchNet(o: NetOptions) {
  let down: Why = "";
  let since = 0;
  let said: Why = "";
  let timer = 0;
  let asking: Promise<void> | null = null;

  const why = (): Why => {
    if (down && (down !== "server" || Date.now() - since >= GRACE)) return down;
    return o.local && !navigator.onLine ? "internet" : "";
  };
  const tell = () => {
    if (why() === said) return;
    said = why();
    o.changed();
  };
  const set = (now: Why) => {
    if (now && !down) since = Date.now();
    down = now;
    if (now === "server") setTimeout(tell, GRACE + 10);
    tell();
  };

  /** Ask the server once; done when it is known whether it answers. */
  const probe = (): Promise<void> =>
    (asking ??= (async () => {
      clearTimeout(timer);
      let now: Why;
      try {
        const r = await o.ask(AbortSignal.timeout(PATIENCE));
        // a hotel's sign-in page answers everything too, but not with our JSON
        const ours = r.headers.get("content-type")?.includes("json");
        now = r.status === 401 ? "out" : !r.ok ? "server" : ours ? "" : "internet";
      } catch {
        now = o.local && navigator.onLine ? "server" : "internet";
      }
      asking = null;
      if (now === "out" && down !== "out") o.refused();
      if (now) set(now);
      else if (down) o.back(); // still down until it has caught up
      if (now || down) timer = window.setTimeout(probe, AGAIN);
      tell();
    })());

  for (const e of ["online", "offline", "pageshow"]) window.addEventListener(e, () => (tell(), void probe()));
  document.addEventListener("visibilitychange", () => document.hidden || void probe());
  if (!o.local) setInterval(() => document.hidden || down || void probe(), EVERY);

  return {
    probe,
    why,
    /** what is wrong, also before it is said */
    cause: () => down,
    /** requests are of no use now */
    down: () => down !== "",
    up: () => set(""),
    tell,
    text: (w: Why = why() || down || "internet") =>
      `${{ "": "", internet: "No internet", server: `${o.name} does not answer`, out: "This browser is no longer let in" }[w]} — Claude is not available now`,
  };
}
