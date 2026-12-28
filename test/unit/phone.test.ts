// `geam phone`: the open reviews on your phone, at one fixed address, over your tailnet only. First the list server
// (src/server/hub.ts: pairing, the list, passing a paired phone on to a review), then bin/geam: the tailscale and
// docker commands it runs, against a stub `tailscale` that keeps a serve config as the real one does.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startHub } from "../../src/server/hub";
import { startServer } from "../../src/server/main";
import { newPairing, pair, paired, phoneOrigin } from "../../src/server/phone";
import { makeFixture, runCli } from "./helpers";

const GEAM = join(import.meta.dir, "../../bin/geam");
const HOST = "box.example.ts.net:47900";
const PHONE = `https://${HOST}`;

test("the phone's address: only an exact ts.net one counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "geam-phone-"));
  expect(phoneOrigin(dir)).toBe(null);
  writeFileSync(join(dir, "origin"), PHONE + "\n");
  expect(phoneOrigin(dir)).toBe(PHONE);
  for (const bad of ["", "*", "https://*.example.ts.net:47900", "https://.ts.net:47900", "http://box.example.ts.net:47900", "https://box.example.ts.net", "https://evil.example:47900",
    "https://box.example.ts.net:47900/x", `${PHONE}\nhttps://evil.example:1`]) {
    writeFileSync(join(dir, "origin"), bad);
    expect([bad, phoneOrigin(dir)]).toEqual([bad, null]);
  }
});

describe("pairing", () => {
  test("a code works once, for ten minutes; pairing ends the other codes; devices stay paired side by side", () => {
    const dir = mkdtempSync(join(tmpdir(), "geam-phone-"));
    expect(pair(dir, "")).toBe(null);
    const other = newPairing(dir, 1000);
    const code = newPairing(dir, 1000);
    const older = newPairing(dir, 1000);
    const a = pair(dir, code, 1001)!;
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    for (const c of [code, other, older]) expect(pair(dir, c, 1002)).toBe(null);
    // geam start prints a link each time: until one is used, an earlier one still works
    const first = newPairing(dir, 1000);
    newPairing(dir, 2000);
    expect(pair(dir, first, 2001)).not.toBe(null);
    expect(pair(dir, newPairing(dir, 1000), 1000 + 10 * 60_000 + 1)).toBe(null);
    const b = pair(dir, newPairing(dir))!;
    expect([paired(dir, a), paired(dir, b), paired(dir, "x"), paired(dir, "")]).toEqual([true, true, false, false]);
    // a leak of the file gives no way in
    const kept = readFileSync(join(dir, "devices.json"), "utf8");
    expect(kept.includes(a) || kept.includes(b)).toBe(false);
    rmSync(join(dir, "devices.json"));
    expect(paired(dir, a)).toBe(false);
  });
});

describe("the list server", async () => {
  const root = mkdtempSync(join(tmpdir(), "geam-reviews-"));
  const state = join(root, "phone");
  mkdirSync(state);
  const review = async (key: string) => {
    const dir = join(root, key);
    mkdirSync(dir);
    const token = `token-of-${key}`;
    const repo = makeFixture();
    const srv = await startServer({ repo, port: 0, token, stateDir: dir });
    writeFileSync(join(dir, "token"), token);
    writeFileSync(join(dir, "port"), `${srv.port}\n`);
    return { key, token, srv, repo, dir };
  };
  const one = await review("aaaaaaaaaaaa");
  const two = await review("bbbbbbbbbbbb");
  // a review that was stopped, whose port something else has taken since
  const got: string[] = [];
  const squatter = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (got.push(req.url + JSON.stringify([...req.headers])), Response.json({ repo: "/x/squat", branch: "b", threads: [] })) });
  mkdirSync(join(root, "cccccccccccc"));
  writeFileSync(join(root, "cccccccccccc/token"), "token-of-cccccccccccc");
  writeFileSync(join(root, "cccccccccccc/port"), String(squatter.port));
  const hub = startHub({ port: 0, reviews: root, stateDir: state });
  const url = `http://127.0.0.1:${hub.port}`;
  afterAll(() => (hub.stop(), one.srv.stop(), two.srv.stop(), void squatter.stop(true)));
  let cookie = "";
  beforeEach(() => {
    writeFileSync(join(state, "origin"), PHONE + "\n");
    cookie = `__Host-geam_phone=${pair(state, newPairing(state))}`;
  });
  const ask = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) => fetch(url + path, { redirect: "manual", ...init, headers: { host: HOST, ...headers } });

  test("answers only to the phone's address, with its own Origin or none, and only while phone access is on", async () => {
    expect((await ask("/", { cookie })).status).toBe(200);
    expect((await ask("/", { cookie, origin: PHONE })).status).toBe(200);
    for (const h of [`127.0.0.1:${hub.port}`, "localhost", "other.example.ts.net:47900", "box.example.ts.net", "box.example.ts.net:47901", "evil.example"])
      for (const p of ["/", "/vs/loader.js", "/pair"]) expect([h, p, (await ask(p, { host: h, cookie })).status]).toEqual([h, p, 403]);
    for (const o of ["null", `http://${HOST}`, "https://box.example.ts.net", "https://box.example.ts.net:8443", "https://other.example.ts.net:47900"])
      for (const p of ["/", `/r/${one.key}/api/threads`]) expect([o, p, (await ask(p, { cookie, origin: o })).status]).toEqual([o, p, 403]);
    rmSync(join(state, "origin"));
    expect((await ask("/", { cookie })).status).toBe(403);
  });

  test("unpaired: 401 and no data anywhere; a review's own token does not help", async () => {
    for (const c of ["", "__Host-geam_phone=", "__Host-geam_phone=wrong", `__Host-geam_phone=${one.token}`])
      for (const p of ["/", `/r/${one.key}/`, `/r/${one.key}/?t=${one.token}`, `/r/${one.key}/api/files`, `/r/${one.key}/api/files?t=${one.token}`, `/r/${one.key}/app.js`, `/r/${one.key}/ws`, "/r/dddddddddddd/", "/nope"]) {
        const r = await ask(p, { cookie: c, "x-geam-token": one.token });
        expect([c, p, r.status]).toEqual([c, p, 401]);
        expect(await r.text()).not.toContain(basename(one.repo));
      }
    // library code and art only: Monaco's workers and a home screen icon are fetched without the cookie
    for (const p of ["/vs/loader.js", "/fonts/inter/400.css", "/icon/geam-192.png", "/mascot/geam-32.png"]) expect([p, (await ask(p)).status]).toEqual([p, 200]);
    expect((await ask("/vs/..%2f..%2f..%2fpackage.json")).status).toBe(404);
  });

  test("the pairing page uses the code up only by its script, and gives a long-lived cookie for this address", async () => {
    const code = newPairing(state);
    const page = await ask("/pair");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<script src="/pair.js">');
    expect((await ask("/pair.js")).headers.get("content-type")).toContain("javascript");
    const post = (c: string, headers = {}) => ask("/pair", { origin: PHONE, ...headers }, { method: "POST", body: c });
    expect((await post(code, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("wrong")).status).toBe(401);
    const r = await post(code);
    expect(r.status).toBe(200);
    const set = r.headers.get("set-cookie")!;
    expect(set).toMatch(/^__Host-geam_phone=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=34560000$/);
    const mine = set.split(";")[0];
    expect((await post(code)).status).toBe(401);
    // an old link tapped on a phone that is paired already just goes on to the list
    expect((await post(code, { cookie: mine })).status).toBe(200);
    const list = await ask("/", { cookie: mine });
    expect(list.status).toBe(200);
    expect(list.headers.get("set-cookie")).toBe(set); // every visit starts its time again
    rmSync(join(state, "devices.json")); // what geam phone --off does
    expect((await ask("/", { cookie: mine })).status).toBe(401);
  });

  test("lists the reviews that run: repo, branch, open threads; nothing secret, and no token to a stranger on an old port", async () => {
    const auth = { "x-geam-token": one.token };
    const base = `http://127.0.0.1:${one.srv.port}`;
    const ids: string[] = [];
    for (const line of [1, 2, 3]) ids.push((await (await fetch(`${base}/api/threads`, { method: "POST", headers: auth, body: JSON.stringify({ path: "pkg/main.py", line, text: "x", send: false }) })).json()).id);
    await fetch(`${base}/api/threads/${ids[0]}/status`, { method: "POST", headers: auth, body: JSON.stringify({ status: "resolved" }) });
    const r = await ask("/", { cookie });
    const html = await r.text();
    const items = [...html.matchAll(/<a href="\/r\/(\w+)\/">([\s\S]*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()]);
    const branch = Bun.spawnSync(["git", "-C", one.repo, "branch", "--show-current"]).stdout.toString().trim();
    expect(items.map((i) => i[0])).toEqual([one.key, two.key]);
    expect(items[0][1]).toContain(basename(one.repo));
    expect(items[0][1]).toContain(branch);
    expect(items[0][1]).toContain("2 open");
    expect(items[1][1]).toContain("0 open");
    expect(html).not.toContain("token-of-");
    expect(html).not.toContain("squat");
    expect(got.length).toBeGreaterThan(0); // it was asked who it is …
    expect(got.join()).not.toContain("token-of-"); // … and told nothing
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  });

  test("a review opens under its own path: no token reaches the phone, and its policy names the phone's address", async () => {
    expect((await ask(`/r/${one.key}`, { cookie })).headers.get("location")).toBe(`/r/${one.key}/`);
    const page = await ask(`/r/${one.key}/`, { cookie });
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBe(null);
    const csp = page.headers.get("content-security-policy")!;
    expect(csp).toContain(`script-src 'self' ${PHONE};`);
    expect(csp).toContain(`connect-src 'self' wss://${HOST};`);
    expect(csp).not.toContain("127.0.0.1");
    expect(JSON.stringify([...page.headers]) + (await page.text())).not.toContain(one.token);
    for (const f of ["app.js", "boot.js", "style.css"]) expect([f, (await ask(`/r/${one.key}/${f}`, { cookie })).status]).toEqual([f, 200]);
    expect((await (await ask(`/r/${two.key}/api/info`, { cookie })).json()).repo).toBe(two.repo);
    const file = await ask(`/r/${one.key}/api/file?path=pkg%2Fmain.py`, { cookie });
    expect((await file.json()).path).toBe("pkg/main.py");
    // writes go through, to that review alone
    const n = async (r: typeof one) => (await (await fetch(`http://127.0.0.1:${r.srv.port}/api/threads`, { headers: { "x-geam-token": r.token } })).json()).threads.length;
    const before = [await n(one), await n(two)];
    expect((await ask(`/r/${two.key}/api/threads`, { cookie, origin: PHONE }, { method: "POST", body: JSON.stringify({ path: "pkg/main.py", line: 1, text: "from the phone", send: false }) })).status).toBe(200);
    expect([await n(one), await n(two)]).toEqual([before[0], before[1] + 1]);
  });

  test("only the page's own routes pass, and only to a review that runs", async () => {
    for (const p of ["internal/reply", "internal/status", "proof?n=00", "api/../internal/status", "..%2finternal/status", "nope"])
      expect([p, (await ask(`/r/${one.key}/${p}`, { cookie }, { method: "POST", body: "{}" })).status]).toEqual([p, 404]);
    for (const k of ["cccccccccccc", "dddddddddddd"]) expect([k, (await ask(`/r/${k}/`, { cookie })).status]).toEqual([k, 502]);
    for (const k of ["phone", "..", "%2e%2e", "AAAAAAAAAAAA"]) expect([k, (await ask(`/r/${k}/x`, { cookie })).status]).toEqual([k, 404]);
  });

  test("the live connection passes through, with the cookie and the right Origin only", async () => {
    const open = (headers: Record<string, string>) => {
      const ws = new WebSocket(`${url.replace("http", "ws")}/r/${one.key}/ws?t=`, { headers: { host: HOST, ...headers } } as any);
      const heard: string[] = [];
      ws.onmessage = (m) => heard.push(String(m.data));
      const closed = new Promise<void>((r) => (ws.onclose = () => r()));
      return { ws, heard, closed };
    };
    for (const h of [{}, { cookie, origin: "https://evil.example" }] as Record<string, string>[]) {
      const no = open(h);
      await no.closed;
      expect(no.heard).toEqual([]);
    }
    const yes = open({ cookie, origin: PHONE });
    const wait = async (s: string) => {
      for (let i = 0; i < 200 && !yes.heard.join().includes(s); i++) await Bun.sleep(10);
      expect(yes.heard.join()).toContain(s);
    };
    await wait('"hello"');
    await fetch(`http://127.0.0.1:${one.srv.port}/internal/status`, { method: "POST", headers: { "x-geam-token": one.token }, body: JSON.stringify({ text: "editing app.ts" }) });
    await wait("editing app.ts");
    yes.ws.close();
  });
});

describe("a review itself", async () => {
  const token = "s3cret";
  const srv = await startServer({ repo: makeFixture(), port: 0, token, stateDir: mkdtempSync(join(tmpdir(), "geam-state-")) });
  afterAll(() => srv.stop());

  test("answers to this machine's own names alone, never to a ts.net one", async () => {
    const status = async (host: string) => (await fetch(`http://127.0.0.1:${srv.port}/?t=${token}`, { headers: { host } })).status;
    for (const h of [`127.0.0.1:${srv.port}`, `localhost:${srv.port}`]) expect([h, await status(h)]).toEqual([h, 200]);
    for (const h of [HOST, "evil.example", "127.0.0.1.evil.example", "127.0.0.1:1.evil.example"]) expect([h, await status(h)]).toEqual([h, 403]);
  });

  test("proves it is the review without the token leaving it", async () => {
    const at = `http://127.0.0.1:${srv.port}/proof?n=`;
    const n = "ab".repeat(16);
    const r = await (await fetch(at + n)).text();
    expect(r).toBe(new Bun.CryptoHasher("sha256", token).update(`geam-proof:${n}`).digest("hex"));
    expect((await fetch(at + "x")).status).toBe(400);
  });
});

test("the cli makes a pairing link: one short line, to tap in a phone's terminal; only the code's hash is kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "geam-pair-"));
  const none = await runCli(["pair"], "", { GEAM_STATE: dir });
  expect([none.code, none.out]).toEqual([1, ""]); // phone access is not on
  writeFileSync(join(dir, "origin"), PHONE + "\n");
  const r = await runCli(["pair"], "", { GEAM_STATE: dir });
  expect(r.out).toMatch(/^https:\/\/box\.example\.ts\.net:47900\/pair#[a-z2-7]{12}\n$/);
  const code = r.out.trim().split("#")[1];
  expect(readFileSync(join(dir, "pairing.json"), "utf8")).not.toContain(code);
  expect(pair(dir, code)).not.toBe(null);
});

/** One fake machine: a stub docker, whose list server runs or not, and a tailscale that keeps its serve config. */
function machine() {
  const home = mkdtempSync(join(tmpdir(), "geam-phone-"));
  const bins = join(home, "stubs");
  const repo = join(home, "repo");
  mkdirSync(bins);
  Bun.spawnSync(["git", "init", "-q", repo]);
  const root = join(home, ".local/state/geam");
  const dir = join(root, "phone");
  const files = { log: join(home, "log"), serve: join(home, "serve.json"), mode: join(home, "mode"), hub: join(home, "hub"), closed: join(home, "closed") };
  writeFileSync(files.serve, "{}");
  const stub = (name: string, body: string) => {
    writeFileSync(join(bins, name), body);
    chmodSync(join(bins, name), 0o755);
  };
  stub(
    "docker",
    `#!/usr/bin/env bash
echo "docker $*" >> "${files.log}"
case "$1 $2" in
  "image inspect") echo sha256:new ;;
  "inspect "*) [ -e "${files.hub}" ] && cat "${files.hub}" || exit 1 ;;
  "run "*) echo "true sha256:new" > "${files.hub}" ;;
  "rm "*) rm -f "${files.hub}" ;;
  "exec "*) echo "${PHONE}/pair#c0de" ;;
  "ps "*) [ -e "${files.closed}" ] || echo 0123456789ab ;;
  "port "*) echo 127.0.0.1:47123 ;;
esac
exit 0
`,
  );
  // something answers at geam's port exactly when the list server runs
  stub("curl", `#!/usr/bin/env bash\necho "curl $*" >> "${files.log}"\n[ -e "${files.hub}" ]\n`);
  stub(
    "tailscale",
    `#!/usr/bin/env bun
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync("${files.log}", "tailscale " + args.join(" ") + "\\n");
const mode = fs.existsSync("${files.mode}") ? fs.readFileSync("${files.mode}", "utf8") : "";
const fail = (s) => { console.error(s); process.exit(1); };
if (args[0] === "status") {
  console.log(JSON.stringify({ BackendState: mode === "down" ? "Stopped" : "Running", Self: { HostName: "Box", DNSName: "box.example.ts.net." }, MagicDNSSuffix: "example.ts.net" }, null, 2));
  process.exit(0);
}
if (args[0] !== "serve") fail("unexpected");
const cfg = JSON.parse(fs.readFileSync("${files.serve}", "utf8"));
if (args[1] === "status") { console.log(JSON.stringify(cfg, null, 2)); process.exit(0); }
if (mode === "denied") fail("sending serve config: Access denied: serve config denied\\n\\nUse 'sudo tailscale serve'.\\nTo not require root, use 'sudo tailscale set --operator=$USER' once.");
if (mode === "disabled") { console.log("Serve is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/serve?node=n0de\\n"); await new Promise((r) => setTimeout(r, 60000)); }
const port = args.find((a) => a.startsWith("--https="))?.slice(8);
const key = "box.example.ts.net:" + port;
if (args.at(-1) === "off") {
  const h = cfg.Web?.[key]?.Handlers;
  if (!h?.["/"]) fail("error: failed to remove web serve: handler does not exist");
  delete h["/"];
  if (!Object.keys(h).length) { delete cfg.Web[key]; delete cfg.TCP[port]; }
  for (const k of ["Web", "TCP"]) if (!Object.keys(cfg[k]).length) delete cfg[k];
} else {
  (cfg.TCP ??= {})[port] = { HTTPS: true };
  ((cfg.Web ??= {})[key] ??= { Handlers: {} }).Handlers["/"] = { Proxy: args.at(-1) };
}
fs.writeFileSync("${files.serve}", JSON.stringify(cfg));
`,
  );
  const run = async (...given: (string | Record<string, string>)[]) => {
    const args = given.filter((a) => typeof a === "string");
    const env = Object.assign({}, ...given.filter((a) => typeof a !== "string"));
    rmSync(files.log, { force: true });
    const p = Bun.spawn(["bash", GEAM, ...args], {
      cwd: repo,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: `${bins}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, HOME: home, GEAM_NO_WINDOW: "1", ...env },
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const log = existsSync(files.log) ? readFileSync(files.log, "utf8").trim().split("\n") : [];
    // the commands that change something, not the ones that ask
    const changes = log.filter((l) => l.startsWith("tailscale ") && !/^tailscale (serve )?status /.test(l));
    return { out, err, code, log, changes };
  };
  const serve = () => JSON.parse(readFileSync(files.serve, "utf8"));
  /** The files of phone access that are there, the port's aside (it stays, so the address does). */
  const on = () => ["origin", "origin.off", "pairing.json", "devices.json"].filter((f) => existsSync(join(dir, f)));
  const hub = () => existsSync(files.hub);
  return { home, bins, root, dir, files, run, serve, on, hub };
}

const ON = "tailscale serve --bg --yes --https=47900 http://127.0.0.1:47900";
const OFF = "tailscale serve --https=47900 --set-path=/ off";
/** What someone serves besides geam. */
const OTHERS = {
  TCP: { "443": { HTTPS: true }, "8443": { HTTPS: true } },
  Web: { "box.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } }, "box.example.ts.net:8443": { Handlers: { "/x": { Path: "/srv/x" } } } },
};

describe("geam phone", () => {
  test("one address, one entry: serves the list, prints the pairing link on a line of its own; --off undoes it all", async () => {
    const m = machine();
    writeFileSync(m.files.serve, JSON.stringify(OTHERS));
    const r = await m.run("phone");
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.changes).toEqual([ON]);
    expect(readFileSync(join(m.dir, "origin"), "utf8")).toBe(PHONE + "\n");
    expect(r.out.split("\n")).toContain(`${PHONE}/pair#c0de`);
    // the list server listens on this machine alone, and comes back after a reboot
    const start = r.log.find((l) => l.startsWith("docker run"))!;
    expect(start).toContain("--name geam-phone");
    expect(start).toContain("-e GEAM_HOST=127.0.0.1 -e GEAM_PORT=47900");
    expect(start).toContain("--restart unless-stopped");
    expect(start).toContain(`src=${m.root},dst=/reviews,readonly`);
    // again, with a phone paired: the list's address; nothing is started or served twice
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    const again = await m.run("phone");
    expect([again.code, again.changes, again.log.filter((l) => l.startsWith("docker run"))]).toEqual([0, [], []]);
    expect(m.on()).toEqual(["origin", "devices.json"]);
    expect(again.out.split("\n")).toContain(`${PHONE}/`);
    expect(again.out).not.toContain("/pair#");
    // another phone (or another browser on it) pairs beside the first
    const more = await m.run("phone", "--pair");
    expect([more.code, more.changes, m.on()]).toEqual([0, [], ["origin", "devices.json"]]);
    expect(more.out.split("\n")).toContain(`${PHONE}/pair#c0de`);
    // off: the phones' cookies are revoked, and what else is served stays exactly as it was
    const off = await m.run("phone", "--off");
    expect([off.code, off.err, off.changes]).toEqual([0, "", [OFF]]);
    expect([m.serve(), m.on(), m.hub()]).toEqual([OTHERS, [], false]);
    expect((await m.run("phone", "--off")).changes).toEqual([]);
  });

  test("geam start and geam open print the link too, while phone access is on: pairing first, then the list", async () => {
    const m = machine();
    for (const c of ["start", "open"]) expect([c, (await m.run(c)).out.includes("ts.net")]).toEqual([c, false]);
    await m.run("phone");
    for (const c of ["start", "open"]) {
      const r = await m.run(c);
      expect([c, r.code, r.out.split("\n").filter((l) => l.includes("ts.net"))]).toEqual([c, 0, [`${PHONE}/pair#c0de`]]);
    }
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    for (const c of ["start", "open"]) expect([c, (await m.run(c)).out.split("\n").filter((l) => l.includes("ts.net"))]).toEqual([c, [`${PHONE}/`]]);
    // the first start of a review as well
    writeFileSync(m.files.closed, "");
    const first = await m.run("start");
    expect([first.code, first.out.split("\n").filter((l) => l.includes("ts.net"))]).toEqual([0, [`${PHONE}/`]]);
    // with no browser on this machine geam open still gives the link
    rmSync(m.files.closed);
    const r = await m.run("open", { GEAM_NO_WINDOW: "", GEAM_BROWSER: "no-such-browser" });
    expect([r.code, r.out.includes(`${PHONE}/`)]).toEqual([0, true]);
    await m.run("phone", "--off");
    expect((await m.run("start")).out).not.toContain("ts.net");
  });

  test("the address stays: across geam stop, geam start, off and on again", async () => {
    const m = machine();
    await m.run("phone");
    const stop = await m.run("stop");
    expect([stop.code, stop.changes, m.on(), m.hub()]).toEqual([0, [], ["origin"], true]);
    // a list server of an older image, or one that is gone, is started anew by the next geam start
    for (const was of ["true sha256:old\n", "false sha256:new\n", null]) {
      if (was) writeFileSync(m.files.hub, was);
      else rmSync(m.files.hub);
      const start = await m.run("start");
      expect([was, start.log.filter((l) => l.startsWith("docker run") && l.includes("--name geam-phone")).length, start.changes]).toEqual([was, 1, []]);
    }
    expect((await m.run("start")).log.filter((l) => l.startsWith("docker run"))).toEqual([]);
    await m.run("phone", "--off");
    expect((await m.run("start")).log.filter((l) => l.includes("geam-phone"))).toEqual([]);
    expect((await m.run("phone")).changes).toEqual([ON]);
  });

  test("another entry on geam's port is left alone", async () => {
    for (const web of [{ Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } }, { Handlers: { "/x": { Path: "/srv" } } }]) {
      const m = machine();
      const cfg = { TCP: { "47900": { HTTPS: true } }, Web: { [HOST]: web } };
      writeFileSync(m.files.serve, JSON.stringify(cfg));
      // the first time geam takes the next port, and keeps it
      const r = await m.run("phone");
      expect([r.code, r.changes]).toEqual([0, [ON.replaceAll("47900", "47901")]]);
      expect(m.serve().Web[HOST]).toEqual(web);
      await m.run("phone", "--off");
      expect(m.serve()).toEqual(cfg);
      // once the port is geam's the address must not move: say so instead
      writeFileSync(join(m.dir, "port"), "47900\n");
      const no = await m.run("phone");
      expect([no.code, no.changes, m.on(), m.hub()]).toEqual([1, [], [], false]);
      expect(no.err).toContain("47900");
    }
  });

  test("without operator rights: the one command to run, and nothing left on", async () => {
    const m = machine();
    writeFileSync(m.files.mode, "denied");
    const r = await m.run("phone");
    expect([r.code, m.on(), m.hub()]).toEqual([1, [], false]);
    expect(r.err).toContain("sudo tailscale set --operator=$USER");
    expect(r.err).not.toContain("sudo tailscale serve");
    expect(r.out).not.toContain("/pair#");
  });

  test("serve not enabled on the tailnet: the link that enables it, at once (tailscale itself would wait)", async () => {
    const m = machine();
    writeFileSync(m.files.mode, "disabled");
    const t0 = Date.now();
    const r = await m.run("phone");
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect([r.code, m.on(), m.hub()]).toEqual([1, [], false]);
    expect(r.err).toContain("https://login.tailscale.com/f/serve?node=n0de");
  });

  test("tailscale down or missing, a wrong flag: says so and changes nothing", async () => {
    const m = machine();
    writeFileSync(m.files.mode, "down");
    let r = await m.run("phone");
    expect([r.code, r.changes, m.hub()]).toEqual([1, [], false]);
    expect(r.err).toContain("tailscale up");
    rmSync(m.files.mode);
    r = await m.run("phone", "--of");
    expect([r.code, r.changes, m.hub()]).toEqual([1, [], false]);
    rmSync(join(m.bins, "tailscale"));
    r = await m.run("phone");
    expect([r.code, m.hub()]).toEqual([1, false]);
    expect(r.err).toContain("tailscale");
  });

  test("when tailscale refuses to turn it off, the list is gone and the phones are unpaired; geam tries again later", async () => {
    const m = machine();
    await m.run("phone");
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    writeFileSync(m.files.mode, "denied");
    const r = await m.run("phone", "--off");
    expect([r.code, m.on(), m.hub()]).toEqual([1, ["origin.off"], false]);
    expect(r.err).toContain("sudo tailscale set --operator=$USER");
    rmSync(m.files.mode);
    expect((await m.run("start")).changes).toEqual([OFF]);
    expect([m.serve(), m.on()]).toEqual([{}, []]);
    // turned on again meanwhile: the old attempt is forgotten, and does not end it later
    await m.run("phone");
    writeFileSync(m.files.mode, "denied");
    await m.run("phone", "--off");
    expect((await m.run("phone")).code).toBe(0);
    rmSync(m.files.mode);
    expect((await m.run("start")).changes).toEqual([]);
    expect([m.on(), m.hub()]).toEqual([["origin"], true]);
  });

  test("a phone that is paired stays so when geam phone fails", async () => {
    const m = machine();
    await m.run("phone");
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    writeFileSync(m.files.serve, "{}"); // someone reset the serve config
    writeFileSync(m.files.mode, "denied");
    expect((await m.run("phone")).code).toBe(1);
    expect([m.on(), m.hub()]).toEqual([["origin", "devices.json"], true]);
  });

  test("geam uninstall ends it first", async () => {
    const m = machine();
    writeFileSync(m.files.serve, JSON.stringify(OTHERS));
    await m.run("phone");
    expect((await m.run("uninstall")).changes).toEqual([OFF]);
    expect([m.serve(), m.on(), m.hub()]).toEqual([OTHERS, [], false]);
  });

  test("bin/geam never funnels, never resets the serve config, never runs sudo", () => {
    const code = readFileSync(GEAM, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).not.toMatch(/tailscale"? (funnel|serve reset|set)\b(?! --operator=\\\$USER)/);
    expect(code).not.toMatch(/^\s*sudo /m);
  });
});

test("the skill has Claude give the phone link", () => {
  const skill = readFileSync(join(import.meta.dir, "../../skills/geam/SKILL.md"), "utf8");
  expect(skill).toContain("geam phone");
  expect(skill).toMatch(/on your phone/);
});
