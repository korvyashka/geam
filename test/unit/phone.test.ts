// `geam phone`: the open reviews on your phone, at one fixed address of your choice. First the list server
// (src/server/hub.ts: pairing, the list, passing a paired phone on to a review), then bin/geam: the docker commands
// it runs, against a stub `docker`.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startHub } from "../../src/server/hub";
import { startServer } from "../../src/server/main";
import { newPairing, pair, paired, phoneOrigin } from "../../src/server/phone";
import { makeFixture, runCli } from "./helpers";

const GEAM = join(import.meta.dir, "../../bin/geam");
const IP = "192.0.2.1";
const HOST = `${IP}:47900`;
const PHONE = `http://${HOST}`;

test("the phone's address: only plain http at one IPv4 address and port counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "geam-phone-"));
  expect(phoneOrigin(dir)).toBe(null);
  for (const good of [PHONE, "http://10.0.0.1:1024", "http://0.0.0.0:65535"]) {
    writeFileSync(join(dir, "origin"), good + "\n");
    expect(phoneOrigin(dir)).toBe(good);
  }
  for (const bad of ["", "*", "http://192.0.2.1", "http://192.0.2.1.evil.example:47900", "http://192.0.2:47900", `https://${HOST}`, "http://evil.example:47900", `${PHONE}/x`, `${PHONE}\nhttp://evil.example:1`]) {
    writeFileSync(join(dir, "origin"), bad);
    expect([bad, phoneOrigin(dir)]).toEqual([bad, null]);
  }
});

describe("pairing", () => {
  test("a code works once, for 24 hours; pairing ends the other codes; devices stay paired side by side", () => {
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
    const day = 24 * 60 * 60_000;
    expect(pair(dir, newPairing(dir, 1000), 1000 + day)).not.toBe(null);
    expect(pair(dir, newPairing(dir, 1000), 1000 + day + 1)).toBe(null);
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
    return { key, token, srv, repo, dir };
  };
  const one = await review("aaaaaaaaaaaa");
  const two = await review("bbbbbbbbbbbb");
  // a review that was stopped, whose port something else has taken since
  const got: string[] = [];
  const squatter = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (got.push(req.url + JSON.stringify([...req.headers])), Response.json({ repo: "/x/squat", branch: "b", threads: [] })) });
  mkdirSync(join(root, "cccccccccccc"));
  writeFileSync(join(root, "cccccccccccc/token"), "token-of-cccccccccccc");
  const ports: Record<string, number> = { [one.key]: one.srv.port!, [two.key]: two.srv.port!, cccccccccccc: squatter.port! };
  const hub = startHub({ port: 0, reviews: root, stateDir: state, at: (key) => `127.0.0.1:${ports[key] ?? 1}` });
  const url = `http://127.0.0.1:${hub.port}`;
  afterAll(() => (hub.stop(), one.srv.stop(), two.srv.stop(), void squatter.stop(true)));
  let cookie = "";
  beforeEach(() => {
    writeFileSync(join(state, "origin"), PHONE + "\n");
    cookie = `geam_phone=${pair(state, newPairing(state))}`;
  });
  const ask = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) => fetch(url + path, { redirect: "manual", ...init, headers: { host: HOST, ...headers } });

  test("answers only to the phone's address, with its own Origin or none, and only while phone access is on", async () => {
    expect((await ask("/", { cookie })).status).toBe(200);
    expect((await ask("/", { cookie, origin: PHONE })).status).toBe(200);
    for (const h of [`127.0.0.1:${hub.port}`, "localhost", "192.0.2.2:47900", IP, `${IP}:47901`, "198.51.100.2:47900", "0.0.0.0:47900", "evil.example"])
      for (const p of ["/", "/vs/loader.js", "/pair"]) expect([h, p, (await ask(p, { host: h, cookie })).status]).toEqual([h, p, 403]);
    for (const o of ["null", `https://${HOST}`, `http://${IP}`, `http://${IP}:8443`, "http://192.0.2.2:47900"])
      for (const p of ["/", `/r/${one.key}/api/threads`]) expect([o, p, (await ask(p, { cookie, origin: o })).status]).toEqual([o, p, 403]);
    rmSync(join(state, "origin"));
    expect((await ask("/", { cookie })).status).toBe(403);
  });

  test("on every address (0.0.0.0): any address by its number, never a name; the Origin must be that same one", async () => {
    writeFileSync(join(state, "origin"), "http://0.0.0.0:47900\n");
    for (const h of [HOST, "198.51.100.2:47900"]) {
      const page = await ask(`/r/${one.key}/`, { host: h, cookie, origin: `http://${h}` });
      expect([h, page.status]).toEqual([h, 200]);
      expect(page.headers.get("content-security-policy")).toContain(`script-src 'self' http://${h};`);
    }
    for (const h of ["evil.example:47900", "192.0.2.1.evil.example:47900", IP, `${IP}:47901`]) expect([h, (await ask("/", { host: h, cookie })).status]).toEqual([h, 403]);
    expect((await ask("/", { cookie, origin: "http://198.51.100.2:47900" })).status).toBe(403);
    expect((await ask("/")).status).toBe(401);
  });

  test("unpaired: 401 and no data anywhere; a review's own token does not help", async () => {
    for (const c of ["", "geam_phone=", "geam_phone=wrong", `geam_phone=${one.token}`])
      for (const p of ["/", `/r/${one.key}/`, `/r/${one.key}/?t=${one.token}`, `/r/${one.key}/api/files`, `/r/${one.key}/api/files?t=${one.token}`, `/r/${one.key}/app.js`, `/r/${one.key}/ws`, "/r/dddddddddddd/", "/reviews.json", "/list.js", "/nope"]) {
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
    expect(await (await ask("/pair.js")).text()).toContain("older than 24 hours");
    expect((await ask("/pair.js")).headers.get("content-type")).toContain("javascript");
    const post = (c: string, headers = {}) => ask("/pair", { origin: PHONE, ...headers }, { method: "POST", body: c });
    expect((await post(code, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("wrong")).status).toBe(401);
    const r = await post(code);
    expect(r.status).toBe(200);
    const set = r.headers.get("set-cookie")!;
    expect(set).toMatch(/^geam_phone=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=34560000$/);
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

  test("the list as data, for the page that switches by itself; the list page never loads itself again (offline that would end it)", async () => {
    const r = await ask("/reviews.json", { cookie });
    expect(r.headers.get("cache-control")).toBe("no-store");
    const text = await r.text();
    expect(JSON.parse(text).reviews.map((x: any) => x.key)).toEqual([one.key, two.key]);
    expect(text).not.toContain("token-of-");
    const page = await (await ask("/", { cookie })).text();
    expect(page).not.toContain("http-equiv");
    expect(page).toContain('<script src="/list.js">');
    expect((await ask("/list.js", { cookie })).headers.get("content-type")).toContain("javascript");
  });

  test("a review opens under its own path: no token reaches the phone, and its policy names the phone's address", async () => {
    expect((await ask(`/r/${one.key}`, { cookie })).headers.get("location")).toBe(`/r/${one.key}/`);
    const page = await ask(`/r/${one.key}/`, { cookie });
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBe(null);
    const csp = page.headers.get("content-security-policy")!;
    expect(csp).toContain(`script-src 'self' ${PHONE};`);
    expect(csp).toContain(`connect-src 'self' ws://${HOST};`);
    expect(csp).not.toContain("127.0.0.1");
    const html = await page.text();
    expect(JSON.stringify([...page.headers]) + html).not.toContain(one.token);
    expect(html).not.toContain("data-desk"); // this machine's own window alone hears of geam start
    expect((await ask("/ws", { cookie })).status).toBe(404);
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

  test("answers to this machine's own names alone, never to the phone's address", async () => {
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
  expect(r.out).toMatch(/^http:\/\/192\.0\.2\.1:47900\/pair#[a-z2-7]{12}\n$/);
  const code = r.out.trim().split("#")[1];
  expect(readFileSync(join(dir, "pairing.json"), "utf8")).not.toContain(code);
  expect(pair(dir, code)).not.toBe(null);
});

/** One fake machine: a stub docker, whose list server runs or not, and a config file that names the address. */
function machine(state = ".local/state/geam") {
  const home = mkdtempSync(join(tmpdir(), "geam-phone-"));
  const bins = join(home, "stubs");
  const repo = join(home, "repo");
  mkdirSync(bins);
  Bun.spawnSync(["git", "init", "-q", repo]);
  const root = join(home, state);
  const dir = join(root, "phone");
  const key = new Bun.CryptoHasher("sha1").update(realpathSync(repo)).digest("hex").slice(0, 12);
  const files = { log: join(home, "log"), hub: join(home, "hub"), net: join(home, "net"), closed: join(home, "closed"), busy: join(home, "busy"), old: join(home, "old"), config: join(home, ".config/geam/config") };
  mkdirSync(join(home, ".config/geam"), { recursive: true });
  writeFileSync(files.config, `# geam\nGEAM_LISTEN=${IP}\n`);
  const stub = (name: string, body: string) => {
    writeFileSync(join(bins, name), body);
    chmodSync(join(bins, name), 0o755);
  };
  // geam-ffffffffffff is a review of another state folder (another user's, a test's)
  stub(
    "docker",
    `#!/usr/bin/env bash
echo "docker $*" >> "${files.log}"
case "$1 $2" in
  "image inspect") echo sha256:new ;;
  "network inspect") [ -e "${files.net}" ] || exit 1; echo "geam-${key} " ;;
  "network create") touch "${files.net}" ;;
  "network rm") rm -f "${files.net}" ;;
  "inspect "*)
    if [[ "$*" == *geam-phone ]]; then [ ! -e "${files.old}" ] || echo "${root}"
    else [ -e "${files.hub}" ] && cat "${files.hub}" || exit 1; fi ;;
  "run "*)
    if [[ "$*" == *"--name geam-list-"* ]]; then
      [[ "$*" != *":7778 "* ]] || [ ! -e "${files.busy}" ] || { echo "docker: listen tcp4: address already in use" >&2; exit 125; }
      echo "true sha256:new$(grep -oE ' -p [0-9.]+:[0-9]+' <<< "$*" | sed 's/ -p//' | tr -d '\\n')" > "${files.hub}"
    fi ;;
  "rm "*) case "$*" in *geam-phone) rm -f "${files.old}" ;; *geam-list-*) rm -f "${files.hub}" ;; esac ;;
  "exec "*) echo "$(cat "${dir}/origin")/pair#c0de" ;;
  "ps "*)
    if [[ "$*" == *"{12}"* ]]; then echo "geam-${key}"; echo geam-ffffffffffff
    else [ -e "${files.closed}" ] || echo 0123456789ab; fi ;;
  "port "*) echo 127.0.0.1:47123 ;;
esac
exit 0
`,
  );
  // something answers at the phone's address exactly when the list server runs
  stub("curl", `#!/usr/bin/env bash\necho "curl $*" >> "${files.log}"\n[ -e "${files.hub}" ]\n`);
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
    /** the list server's starts, and every address a port was published on but the list's on this machine (desk.test.ts) */
    const starts = log.filter((l) => l.startsWith("docker run") && l.includes("--name geam-list-"));
    const published = log
      .filter((l) => l.startsWith("docker run"))
      .flatMap((l) => [...l.matchAll(/ (?:-p|--publish)[ =](\S+)/g)].map((m) => m[1]).filter((at) => !(starts.includes(l) && at.startsWith("127.0.0.1:"))));
    return { out, err, code, log, starts, published, links: out.split("\n").filter((l) => /^http:\/\/[0-9.]+:\d+\//.test(l)) };
  };
  /** The files of phone access that are there, the port's aside (it stays, so the address does). */
  const on = () => ["origin", "pairing.json", "devices.json"].filter((f) => existsSync(join(dir, f)));
  /** whether the list server is published for phones */
  const hub = () => existsSync(files.hub) && readFileSync(files.hub, "utf8").trim().split(" ").length > 3;
  return { home, bins, root, dir, key, files, run, on, hub };
}

describe("geam phone", () => {
  test("publishes the list on the given address alone, prints the pairing link on a line of its own; --off undoes it all", async () => {
    const m = machine();
    mkdirSync(join(m.root, m.key), { recursive: true });
    const r = await m.run("phone");
    expect([r.code, r.err, r.links]).toEqual([0, "", [`${PHONE}/pair#c0de`]]);
    expect(readFileSync(join(m.dir, "origin"), "utf8")).toBe(PHONE + "\n");
    expect(r.published).toEqual([`${HOST}:7778`]);
    expect(r.starts.length).toBe(1);
    expect(r.starts[0]).toContain("--restart unless-stopped"); // it comes back after a reboot
    const list = /--name (geam-list-[0-9a-f]{12}) /.exec(r.starts[0])![1];
    expect(r.starts[0]).toContain(`--network ${list} `);
    // the one list server of this state folder: this machine's own list is in it too
    expect(r.starts[0]).toMatch(/ -p 127\.0\.0\.1:\d+:7777 /);
    expect(r.starts[0]).toContain(`src=${m.root},dst=/reviews,readonly`);
    // it reaches the reviews over a docker network of their own, and only this state folder's
    expect(r.log.filter((l) => l.startsWith("docker network connect"))).toEqual([`docker network connect ${list} geam-${m.key}`]);
    // again, with a phone paired: the list's address; nothing is started twice
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    const again = await m.run("phone");
    expect([again.code, again.starts, again.links, m.on()]).toEqual([0, [], [`${PHONE}/`], ["origin", "devices.json"]]);
    // another phone (or another browser on it) pairs beside the first
    const more = await m.run("phone", "--pair");
    expect([more.code, more.starts, more.links, m.on()]).toEqual([0, [], [`${PHONE}/pair#c0de`], ["origin", "devices.json"]]);
    // off: nothing is left, and the phones' cookies are revoked
    const off = await m.run("phone", "--off");
    expect([off.code, off.err, m.on(), m.hub()]).toEqual([0, "", [], false]);
    // the list on this machine goes on, without the phones' address and state
    expect([off.starts.length, off.published]).toEqual([1, []]);
    expect(off.starts[0]).toContain(" --rm ");
    expect(off.starts[0]).not.toContain(m.dir);
    expect((await m.run("phone", "--off")).log).toEqual([]);
  });

  test("geam start and geam open print the link too, while phone access is on: pairing first, then the list", async () => {
    const m = machine();
    for (const c of ["start", "open"]) expect([c, (await m.run(c)).links]).toEqual([c, []]);
    await m.run("phone");
    for (const c of ["start", "open"]) {
      const r = await m.run(c);
      expect([c, r.code, r.links]).toEqual([c, 0, [`${PHONE}/pair#c0de`]]);
    }
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    for (const c of ["start", "open"]) expect([c, (await m.run(c)).links]).toEqual([c, [`${PHONE}/`]]);
    // the first start of a review as well: the list server is let through to it, its own port stays on this machine
    writeFileSync(m.files.closed, "");
    const first = await m.run("start");
    expect([first.code, first.links]).toEqual([0, [`${PHONE}/`]]);
    expect(first.log.some((l) => /^docker network connect geam-list-\w+ /.test(l) && l.endsWith(` geam-${m.key}`))).toBe(true);
    expect(first.published.length).toBe(1);
    expect(first.published[0]).toMatch(/^127\.0\.0\.1:\d+:7777$/);
    // with no browser on this machine geam open still gives the link
    rmSync(m.files.closed);
    const r = await m.run("open", { GEAM_NO_WINDOW: "", GEAM_BROWSER: "no-such-browser" });
    expect([r.code, r.links]).toEqual([0, [`${PHONE}/`]]);
    await m.run("phone", "--off");
    expect((await m.run("start")).links).toEqual([]);
  });

  test("the address stays: across geam stop, geam start, off and on again", async () => {
    const m = machine();
    await m.run("phone");
    const stop = await m.run("stop");
    expect([stop.code, m.on(), m.hub()]).toEqual([0, ["origin"], true]);
    // a list server of an older image, one published elsewhere or not at all, or one that is gone, is started anew by
    // the next geam start
    const here = "127.0.0.1:47901";
    for (const was of [`true sha256:old ${here} ${HOST}\n`, `false sha256:new ${here} ${HOST}\n`, `true sha256:new ${here}\n`, `true sha256:new ${here} 192.0.2.9:47900\n`, null]) {
      if (was) writeFileSync(m.files.hub, was);
      else rmSync(m.files.hub);
      const start = await m.run("start");
      expect([was, start.starts.length, start.published]).toEqual([was, 1, [`${HOST}:7778`]]);
    }
    expect((await m.run("start")).starts).toEqual([]);
    await m.run("phone", "--off");
    expect([(await m.run("start")).published, m.hub()]).toEqual([[], false]);
    expect((await m.run("phone")).links).toEqual([`${PHONE}/pair#c0de`]);
  });

  test("GEAM_PHONE_PORT picks another port, and it is kept", async () => {
    const m = machine();
    const r = await m.run("phone", { GEAM_PHONE_PORT: "48123" });
    expect([r.code, r.published, r.links]).toEqual([0, [`${IP}:48123:7778`], [`http://${IP}:48123/pair#c0de`]]);
    expect((await m.run("phone")).links).toEqual([`http://${IP}:48123/pair#c0de`]);
    // from the config file too; the environment wins
    writeFileSync(m.files.config, `GEAM_LISTEN=${IP}\nGEAM_PHONE_PORT=48125\n`);
    expect((await m.run("phone")).published).toEqual([`${IP}:48125:7778`]);
    const moved = await m.run("phone", { GEAM_PHONE_PORT: "48124" });
    expect([moved.code, moved.published]).toEqual([0, [`${IP}:48124:7778`]]);
    for (const bad of ["x", "0", "80", "70000", "1:2", "0.0.0.0:48000"]) {
      const no = await m.run("phone", { GEAM_PHONE_PORT: bad });
      expect([bad, no.code, no.published]).toEqual([bad, 1, []]);
      expect(no.err).toContain("GEAM_PHONE_PORT");
    }
  });

  test("GEAM_STATE: the list shows the reviews of that folder, whatever XDG_STATE_HOME says", async () => {
    const m = machine("shared");
    writeFileSync(m.files.config, `GEAM_LISTEN=${IP}\nGEAM_STATE=~/shared\n`);
    const first = await m.run("start", { XDG_STATE_HOME: join(m.home, "one") });
    expect([first.code, first.links]).toEqual([0, []]);
    const r = await m.run("phone", { XDG_STATE_HOME: join(m.home, "two") });
    expect([r.code, r.err, r.links, m.on()]).toEqual([0, "", [`${PHONE}/pair#c0de`], ["origin"]]);
    expect(r.starts[0]).toContain(`src=${m.root},dst=/reviews,readonly`);
    expect(r.starts[0]).toContain(`src=${m.dir},dst=/state`);
    // the one list server serves both environments
    const other = await m.run("open", { XDG_STATE_HOME: join(m.home, "one") });
    expect([other.starts, other.links]).toEqual([[], [`${PHONE}/pair#c0de`]]);
    for (const d of ["one", "two", ".local/state"]) expect([d, existsSync(join(m.home, d))]).toEqual([d, false]);
  });

  test("GEAM_LISTEN: from the environment, else from the config file, which is read and never run", async () => {
    const m = machine();
    writeFileSync(m.files.config, `# my address\nOTHER=$(touch ${m.home}/ran)\n GEAM_LISTEN = "192.0.2.7" \r\n$(touch ${m.home}/ran)`);
    expect((await m.run("phone")).published).toEqual(["192.0.2.7:47900:7778"]);
    expect((await m.run("phone", { GEAM_LISTEN: "192.0.2.8" })).published).toEqual(["192.0.2.8:47900:7778"]);
    expect(existsSync(join(m.home, "ran"))).toBe(false);
    rmSync(m.files.config);
    mkdirSync(join(m.home, "xdg/geam"), { recursive: true });
    writeFileSync(join(m.home, "xdg/geam/config"), "GEAM_LISTEN=192.0.2.9");
    expect((await m.run("phone", { XDG_CONFIG_HOME: join(m.home, "xdg") })).published).toEqual(["192.0.2.9:47900:7778"]);
  });

  test("without GEAM_LISTEN, or with anything but one IPv4 address: says so and changes nothing", async () => {
    const m = machine();
    const fails = async (why: string, args: string[], env: Record<string, string>) => {
      const r = await m.run("phone", ...args, env);
      expect([why, env, r.code, r.published, r.links, m.on(), m.hub()]).toEqual([why, env, 1, [], [], [], false]);
      expect(r.err).toContain(why);
    };
    await fails("usage", ["--of"], {});
    for (const bad of ["*", "::", "localhost", "192.0.2", "192.0.2.1.5", "192.0.2.256", "192.0.2.1:80", "00.0.0.0", "0", "192.0.2.1 -p 0.0.0.0"]) await fails("GEAM_LISTEN", [], { GEAM_LISTEN: bad });
    rmSync(m.files.config);
    await fails(".config/geam/config", [], {});
  });

  test("every address only when 0.0.0.0 is written out, and then with a warning", async () => {
    const m = machine();
    const one = await m.run("phone");
    expect([one.err, one.published]).toEqual(["", [`${HOST}:7778`]]);
    const all = await m.run("phone", { GEAM_LISTEN: "0.0.0.0" });
    expect([all.code, all.published]).toEqual([0, ["0.0.0.0:47900:7778"]]);
    expect(all.err).toContain("every network");
    // a link that can be tapped: one of this machine's own addresses
    expect(all.links.length).toBe(1);
    expect(all.links[0]).not.toContain("0.0.0.0");
  });

  test("a saved address that is damaged is not published on", async () => {
    const m = machine();
    mkdirSync(m.dir, { recursive: true });
    for (const bad of ["", "http://:47900", "http://47900", "https://box.example:47900", "http://192.0.2.1:"]) {
      writeFileSync(join(m.dir, "origin"), bad + "\n");
      const start = await m.run("start");
      expect([bad, start.published, start.links]).toEqual([bad, [], []]);
      expect(start.err).toContain("geam phone");
    }
  });

  test("a port something else holds: says so; nothing is left on, and what was on stays as it was", async () => {
    const m = machine();
    writeFileSync(m.files.busy, "");
    const r = await m.run("phone");
    expect([r.code, r.links, m.on(), m.hub()]).toEqual([1, [], [], false]);
    expect(r.err).toContain("GEAM_PHONE_PORT");
    expect(existsSync(m.files.hub)).toBe(true); // the list on this machine runs all the same
    rmSync(m.files.busy);
    await m.run("phone");
    writeFileSync(join(m.dir, "devices.json"), "[{}]");
    writeFileSync(m.files.busy, "");
    expect((await m.run("phone", { GEAM_PHONE_PORT: "48123" })).code).toBe(1);
    expect([m.on(), readFileSync(join(m.dir, "origin"), "utf8")]).toEqual([["origin", "devices.json"], PHONE + "\n"]);
    rmSync(m.files.busy);
    expect((await m.run("start")).links).toEqual([`${PHONE}/`]);
  });

  test("an address that is gone (a VPN not up yet) does not take the list on this machine along; the next geam start tries again", async () => {
    const m = machine();
    await m.run("phone");
    rmSync(m.files.hub);
    writeFileSync(m.files.busy, "");
    const r = await m.run("start");
    expect([r.code, r.links, m.on(), m.hub(), existsSync(m.files.hub)]).toEqual([0, [], ["origin"], false, true]);
    expect(r.err).toContain("GEAM_LISTEN");
    rmSync(m.files.busy);
    expect((await m.run("start")).links).toEqual([`${PHONE}/pair#c0de`]);
    expect(m.hub()).toBe(true);
  });

  test("the phones' own server of an earlier build goes, as it holds the address", async () => {
    const m = machine();
    await m.run("phone");
    rmSync(m.files.hub);
    writeFileSync(m.files.old, "");
    const r = await m.run("start");
    expect([r.links, existsSync(m.files.old)]).toEqual([[`${PHONE}/pair#c0de`], false]);
    expect(r.log.indexOf("docker rm -f geam-phone")).toBeLessThan(r.log.indexOf(r.starts[0]));
  });

  test("geam uninstall ends it first", async () => {
    const m = machine();
    await m.run("phone");
    expect((await m.run("uninstall")).code).toBe(0);
    expect([m.on(), m.hub(), existsSync(m.files.net)]).toEqual([[], false, false]);
  });

  test("bin/geam never runs sudo", () => {
    const code = readFileSync(GEAM, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).not.toMatch(/^\s*sudo /m);
  });
});

test("the skill has Claude give the phone link", () => {
  const skill = readFileSync(join(import.meta.dir, "../../skills/geam/SKILL.md"), "utf8");
  expect(skill).toContain("geam phone");
  expect(skill).toMatch(/on your phone/);
});
