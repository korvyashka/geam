// The open reviews on this machine: the list server on 127.0.0.1 (src/server/desk.ts: the home page of `geam list`,
// the menu in a review's page), then bin/geam, which starts it, against a stub `docker`.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pageBuild } from "../../src/server/page";
import { startDesk } from "../../src/server/desk";
import { cookieName, startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

const GEAM = join(import.meta.dir, "../../bin/geam");

describe("the list server", async () => {
  const root = mkdtempSync(join(tmpdir(), "geam-desk-"));
  mkdirSync(join(root, "list"));
  writeFileSync(join(root, "list/token"), "list-token");
  const review = async (key: string) => {
    const dir = join(root, key);
    mkdirSync(dir);
    const token = `token-of-${key}`;
    const repo = makeFixture();
    const srv = await startServer({ repo, port: 0, token, stateDir: dir });
    writeFileSync(join(dir, "token"), token);
    writeFileSync(join(dir, "port"), `${srv.port}\n`);
    return { key, token, srv, repo, dir, cookie: `${cookieName(token)}=${token}` };
  };
  const one = await review("aaaaaaaaaaaa");
  const two = await review("bbbbbbbbbbbb");
  // a review that was stopped, whose port something else has taken since
  const got: string[] = [];
  const squatter = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (got.push(req.url + JSON.stringify([...req.headers])), Response.json({ repo: "/x/squat", branch: "b", threads: [] })) });
  mkdirSync(join(root, "cccccccccccc"));
  writeFileSync(join(root, "cccccccccccc/token"), "token-of-cccccccccccc");
  writeFileSync(join(root, "cccccccccccc/port"), String(squatter.port));
  const desk = startDesk({ port: 0, reviews: root, at: (key) => `127.0.0.1:${readFileSync(join(root, key, "port"), "utf8").trim()}` });
  const url = `http://127.0.0.1:${desk.port}`;
  afterAll(() => (desk.stop(), one.srv.stop(), two.srv.stop(), void squatter.stop(true)));
  const ask = (path: string, headers: Record<string, string> = {}) => fetch(url + path, { redirect: "manual", headers });
  const post = (r: typeof one, path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${r.srv.port}${path}`, { method: "POST", headers: { "x-geam-token": r.token }, body: JSON.stringify(body) }).then((x) => x.json());
  const mine = { cookie: `${cookieName("list-token")}=list-token` };

  test("without a token: 401 and no data anywhere", async () => {
    const wrong: Record<string, string>[] = [{}, { cookie: `${cookieName(one.token)}=wrong` }, { cookie: `${cookieName("x")}=x` }, { cookie: `geam_phone=${one.token}` }, { "x-geam-token": "wrong" }, { origin: `http://127.0.0.1:${one.srv.port}` }];
    for (const h of wrong)
      for (const p of ["/", "/?t=", "/?t=wrong", `/?t=wrong&open=${one.key}`, "/reviews.json", `/go/${one.key}`, `/r/${one.key}/`, `/r/${one.key}/api/files`, `/r/${one.key}/app.js`, "/ws", "/windows", "/open", "/nope"]) {
        const r = await ask(p, h);
        expect([h, p, r.status]).toEqual([h, p, 401]);
        const said = JSON.stringify([...r.headers]) + (await r.text());
        for (const s of [basename(one.repo), "token-of-", String(one.srv.port)]) expect(said).not.toContain(s);
      }
    expect((await ask("/icon/geam-192.png")).status).toBe(200);
  });

  test("answers to this machine's own names only", async () => {
    for (const host of ["192.0.2.1:47901", "evil.example", "127.0.0.1.evil.example"]) expect([host, (await ask("/", { ...mine, host })).status]).toEqual([host, 403]);
    expect((await ask("/", { ...mine, host: `localhost:${desk.port}` })).status).toBe(200);
  });

  test("the home page: its own token opens it and leaves a cookie; the reviews that run, those with an answer marked", async () => {
    const a = await post(one, "/api/threads", { path: "pkg/main.py", line: 1, text: "x", send: false });
    const b = await post(one, "/api/threads", { path: "pkg/main.py", line: 2, text: "x", send: false });
    const c = await post(one, "/api/threads", { path: "pkg/main.py", line: 3, text: "x", send: false });
    await post(one, "/internal/reply", { id: a.id, text: "because" });
    await post(one, "/internal/reply", { id: c.id, text: "because" });
    await post(one, `/api/threads/${c.id}/status`, { status: "resolved" }); // answered and done with
    expect(b.id).toBeTruthy();
    const r = await ask("/?t=list-token");
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toBe(`${mine.cookie}; HttpOnly; SameSite=Strict; Path=/`);
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await r.text();
    const items = [...html.matchAll(/<li([^>]*)><a href="\/r\/(\w+)\/">([\s\S]*?)<\/a>/g)].map((m) => [m[2], m[1].trim(), m[3].replace(/<[^>]+>/g, " ")]);
    expect(items.map((i) => [i[0], i[1]])).toEqual([[one.key, 'class="waiting"'], [two.key, ""]]);
    expect(items[0][2]).toContain(basename(one.repo));
    expect(items[0][2]).toContain("2 open");
    expect(items[0][2]).toContain("1 answered");
    expect(items[1][2]).not.toContain("answered");
    for (const s of ["token-of-", "squat"]) expect(html).not.toContain(s);
    expect(got.length).toBeGreaterThan(0);
    expect(got.join()).not.toContain("token-of-");
    expect((await ask("/", mine)).status).toBe(200);
  });

  test("a review's page gets the list with its own cookie; it is marked, and no token is in it", async () => {
    const origin = `http://127.0.0.1:${one.srv.port}`;
    const r = await ask("/reviews.json", { cookie: one.cookie, origin });
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe(origin);
    expect(r.headers.get("access-control-allow-credentials")).toBe("true");
    const text = await r.text();
    expect(text).not.toContain("token-of-");
    const { reviews } = JSON.parse(text);
    expect(reviews.map((x: any) => [x.key, x.name, x.open, x.waiting, x.here])).toEqual([
      [one.key, basename(one.repo), 2, 1, true],
      [two.key, basename(two.repo), 0, 0, false],
    ]);
  });

  test("no other page can read it, also with the cookie: only a review that runs", async () => {
    for (const origin of ["null", "https://evil.example", "http://127.0.0.1:1", `http://127.0.0.1:${squatter.port}`, `http://localhost:${one.srv.port}`, `https://127.0.0.1:${one.srv.port}`]) {
      const r = await ask("/reviews.json", { cookie: one.cookie, origin });
      expect([origin, r.status, r.headers.get("access-control-allow-origin")]).toEqual([origin, 403, null]);
    }
    // and the rest is for no other page at all
    for (const p of ["/", `/go/${two.key}`, `/r/${two.key}/`, `/r/${two.key}/api/files`, "/ws", "/windows"]) expect([p, (await ask(p, { cookie: one.cookie, origin: `http://127.0.0.1:${one.srv.port}` })).status]).toEqual([p, 403]);
  });

  test("a click goes on to the review, by the name the browser uses for this machine", async () => {
    const r = await ask(`/go/${two.key}`, { cookie: one.cookie });
    expect([r.status, r.headers.get("location")]).toEqual([302, `http://127.0.0.1:${two.srv.port}/?t=${two.token}`]);
    const l = await ask(`/go/${two.key}`, { cookie: one.cookie, host: `localhost:${desk.port}` });
    expect(l.headers.get("location")).toBe(`http://localhost:${two.srv.port}/?t=${two.token}`);
    for (const k of ["cccccccccccc", "dddddddddddd"]) {
      const gone = await ask(`/go/${k}`, mine);
      expect([k, gone.status, gone.headers.get("location")]).toEqual([k, 502, null]);
    }
    for (const k of ["list", "..%2flist", "AAAAAAAAAAAA"]) expect([k, (await ask(`/go/${k}`, mine)).status]).toEqual([k, 404]);
  });

  test("a review's page knows where the list is, and may ask it, only once geam wrote it down", async () => {
    const at = `http://127.0.0.1:${two.srv.port}`;
    const read = async () => {
      const h = { "x-geam-token": two.token };
      return [(await (await fetch(`${at}/api/info`, { headers: h })).json()).list, /connect-src[^;]*/.exec((await fetch(`${at}/`, { headers: h })).headers.get("content-security-policy")!)![0]];
    };
    const own = `connect-src 'self' ws://127.0.0.1:${two.srv.port}`;
    expect(await read()).toEqual([null, own]);
    writeFileSync(join(two.dir, "list"), "47901; x\n");
    expect(await read()).toEqual([null, own]);
    writeFileSync(join(two.dir, "list"), "47901\n");
    expect(await read()).toEqual([47901, `${own} http://127.0.0.1:47901`]);
  });

  test("the window opens on a review: the cookie comes with the way there, the token stays out of the address", async () => {
    const r = await ask(`/?t=list-token&open=${two.key}`);
    expect([r.status, r.headers.get("location")]).toEqual([302, `/r/${two.key}/`]);
    expect(r.headers.get("set-cookie")).toBe(`${mine.cookie}; HttpOnly; SameSite=Strict; Path=/`);
    for (const bad of ["//evil.example", "list", ""]) expect([bad, (await ask(`/?t=list-token&open=${bad}`)).status]).toEqual([bad, 200]);
  });

  test("a review under /r/<key>/: the page is this server's own, the data its review's; no token in either", async () => {
    const page = await ask(`/r/${two.key}/`, mine);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("data-desk");
    expect(page.headers.get("content-security-policy")).toContain(`connect-src 'self' ws://127.0.0.1:${desk.port};`);
    expect(JSON.stringify([...page.headers]) + html).not.toContain("token-of-");
    for (const f of ["app.js", "boot.js", "style.css"]) expect([f, (await ask(`/r/${two.key}/${f}`, mine)).status]).toEqual([f, 200]);
    expect((await (await ask(`/r/${two.key}/api/info`, mine)).json()).repo).toBe(two.repo);
    for (const p of ["internal/reply", "proof?n=00", "nope"]) expect([p, (await ask(`/r/${two.key}/${p}`, mine)).status]).toEqual([p, 404]);
    const gone = await ask("/r/cccccccccccc/", mine);
    expect(gone.status).toBe(502);
    expect(await gone.text()).toContain('src="/window.js"'); // geam start can still turn that window to a review
  });

  test("a review on an older image: the window keeps this server's page, and never sees the other version", async () => {
    const dir = join(root, "eeeeeeeeeeee");
    mkdirSync(dir);
    const old = await startServer({ repo: makeFixture(), port: 0, token: "token-of-old", stateDir: dir, build: "older" });
    writeFileSync(join(dir, "token"), "token-of-old");
    writeFileSync(join(dir, "port"), `${old.port}\n`);
    try {
      const build = await pageBuild();
      const info = async (key: string) => (await (await ask(`/r/${key}/api/info`, mine)).json()).build;
      expect([await info("eeeeeeeeeeee"), await info(one.key)]).toEqual([build, build]);
      const ws = new WebSocket(`${url.replace("http", "ws")}/r/eeeeeeeeeeee/ws`, { headers: mine } as any);
      const hello = await new Promise<string>((r) => (ws.onmessage = (m) => r(String(m.data))));
      expect(JSON.parse(hello)).toEqual({ type: "hello", build });
      ws.close();
    } finally {
      old.stop();
      rmSync(dir, { recursive: true });
    }
  });

  describe("the window", () => {
    /** One open window: what it heard, and whether it answers. */
    const win = async (answers = true, headers: Record<string, string> = mine) => {
      const ws = new WebSocket(`${url.replace("http", "ws")}/ws`, { headers } as any);
      const heard: any[] = [];
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data));
        heard.push(msg);
        if (msg.type === "open" && answers) ws.send(JSON.stringify({ opened: msg.n }));
      };
      await new Promise<void>((ok, no) => ((ws.onopen = () => ok()), (ws.onclose = () => no(new Error("refused")))));
      const opens = () => heard.filter((m) => m.type === "open").map((m) => m.key);
      const close = async () => {
        ws.close();
        for (let i = 0; i < 100 && (await count()) !== 0; i++) await Bun.sleep(10);
      };
      return { ws, heard, opens, close };
    };
    const geam = { "x-geam-token": "list-token" };
    const count = async () => Number(await (await ask("/windows", geam)).text());
    const open = async (key: string, headers: Record<string, string> = geam) => {
      const r = await fetch(`${url}/open`, { method: "POST", body: key, headers });
      return [r.status, await r.text()];
    };

    test("geam start turns the open window to the review; with none open it is told so", async () => {
      expect(await count()).toBe(0);
      const w = await win();
      expect(await count()).toBe(1);
      expect(await open(two.key)).toEqual([200, "shown"]);
      expect(await open("")).toEqual([200, "shown"]); // the list
      expect(w.opens()).toEqual([two.key, ""]);
      expect(await open("cccccccccccc")).toEqual([404, "gone"]);
      expect(w.opens().length).toBe(2);
      await w.close();
      expect(await open(two.key)).toEqual([200, "none"]);
      // geam opens one now: a second geam start waits for it instead of opening another
      const second = open(one.key);
      await Bun.sleep(100);
      const late = await win();
      expect(await second).toEqual([200, "shown"]);
      await late.close();
    });

    test("only geam itself may turn it: not a cookie, not another page", async () => {
      const w = await win();
      expect((await open(two.key, mine))[0]).toBe(403);
      expect((await open(two.key, { ...geam, origin: "http://127.0.0.1:1" }))[0]).toBe(403);
      expect(w.opens()).toEqual([]);
      await expect(win(true, { ...mine, origin: "http://127.0.0.1:1" })).rejects.toThrow();
      await w.close();
    });

    test("one that does not answer does not count; of two, the one used last turns", async () => {
      const a = await win();
      const b = await win();
      a.ws.send(JSON.stringify({ focus: true }));
      await Bun.sleep(50);
      expect(await open(one.key)).toEqual([200, "shown"]);
      expect([a.opens(), b.opens()]).toEqual([[one.key], []]);
      a.ws.close();
      await b.close();
      const dead = await win(false);
      expect(await open(one.key)).toEqual([200, "none"]);
      await dead.close();
    }, 15_000);

    test("hears which reviews are open: an answer, and one that ends", async () => {
      const dir = join(root, "ffffffffffff");
      mkdirSync(dir);
      const srv = await startServer({ repo: makeFixture(), port: 0, token: "token-of-f", stateDir: dir });
      writeFileSync(join(dir, "token"), "token-of-f");
      writeFileSync(join(dir, "port"), `${srv.port}\n`);
      const w = await win();
      const last = () => w.heard.filter((m) => m.type === "reviews").at(-1)?.reviews.find((r: any) => r.key === "ffffffffffff");
      const until = async (ok: () => boolean) => {
        for (let i = 0; i < 1000 && !ok(); i++) await Bun.sleep(10);
        expect(ok()).toBe(true);
      };
      try {
        await until(() => last()?.waiting === 0);
        const headers = { "x-geam-token": "token-of-f" };
        const at = `http://127.0.0.1:${srv.port}`;
        const t = await (await fetch(`${at}/api/threads`, { method: "POST", headers, body: JSON.stringify({ path: "pkg/main.py", line: 1, text: "x", send: false }) })).json();
        await fetch(`${at}/internal/reply`, { method: "POST", headers, body: JSON.stringify({ id: t.id, text: "because" }) });
        await until(() => last()?.waiting === 1);
        srv.stop();
        await until(() => last() === undefined);
        expect(JSON.stringify(w.heard)).not.toContain("token-of-");
      } finally {
        srv.stop();
        await w.close();
        rmSync(dir, { recursive: true });
      }
    }, 25_000);
  });

  describe("closing a review from the window", () => {
    /** A review that can be closed; `stopped` once its server was told to end, as its container would. */
    const closable = async (key: string) => {
      const dir = join(root, key);
      mkdirSync(dir);
      const token = `token-of-${key}`;
      const s = { stopped: 0 };
      const srv = await startServer({ repo: makeFixture(), port: 0, token, stateDir: dir, onStop: () => (s.stopped++, srv.stop()) });
      writeFileSync(join(dir, "token"), token);
      writeFileSync(join(dir, "port"), `${srv.port}\n`);
      const call = (path: string, body: unknown, headers: Record<string, string> = { "x-geam-token": token }) =>
        fetch(`http://127.0.0.1:${srv.port}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
      return { key, s, srv, call, comment: (send = false) => call("/api/threads", { path: "pkg/main.py", line: 1, text: "x", send }).then((r) => r.json()), end: () => (srv.stop(), rmSync(dir, { recursive: true })) };
    };
    const stop = async (body: unknown, headers: Record<string, string> = { ...mine, origin: url }) => {
      const r = await fetch(`${url}/stop`, { method: "POST", headers, body: JSON.stringify(body) });
      return [r.status, await r.text()] as const;
    };

    test("one with nothing open ends at once and leaves the list; its threads stay on the disk", async () => {
      const c = await closable("111111111111");
      try {
        const t = await c.comment();
        await c.call(`/api/threads/${t.id}/status`, { status: "resolved" });
        await c.call("/api/finish", {}); // no session: not sent
        const [status, said] = await stop({ key: c.key });
        expect([status, said, c.s.stopped]).toEqual([409, expect.stringContaining("1 comment not sent"), 0]); // resolved, but Claude never got it
        expect(await stop({ key: c.key, sure: true })).toEqual([200, "stopped"]);
        expect(c.s.stopped).toBe(1);
        expect(await (await ask("/", mine)).text()).not.toContain(c.key);
        expect(readFileSync(join(root, c.key, "threads.json"), "utf8")).toContain('"T1"');
        expect((await stop({ key: c.key }))[0]).toBe(404); // it is gone already
      } finally {
        c.end();
      }
      const quiet = await closable("222222222222");
      try {
        expect(await stop({ key: quiet.key })).toEqual([200, "stopped"]);
        expect(quiet.s.stopped).toBe(1);
      } finally {
        quiet.end();
      }
    });

    test("open threads, comments not sent and text typed in the window are asked about first", async () => {
      const c = await closable("333333333333");
      try {
        const typed = await stop({ key: c.key, typed: 1 });
        expect(typed).toEqual([409, expect.stringMatching(/^Close the review of repo \(feature\)\?[^]*1 text typed/)]);
        await c.comment();
        await c.comment();
        const [status, said] = await stop({ key: c.key, typed: 0 });
        expect(status).toBe(409);
        expect(said).toContain("2 open threads");
        expect(said).toContain("2 comments not sent");
        expect(said).not.toContain("typed");
        expect(said).toContain("geam start");
        expect(c.s.stopped).toBe(0);
      } finally {
        c.end();
      }
    });

    test("only the window's own page may: no other page, no GET, nobody without a cookie; a review ends for its token alone", async () => {
      const c = await closable("444444444444");
      try {
        for (const h of [{ ...mine, origin: `http://127.0.0.1:${c.srv.port}` }, { ...mine, origin: "null" }, mine]) expect((await stop({ key: c.key, sure: true }, h as Record<string, string>))[0]).toBe(403);
        expect((await stop({ key: c.key, sure: true }, { origin: url }))[0]).toBe(401);
        expect((await ask("/stop", { ...mine, origin: url })).status).toBe(404);
        for (const key of ["list", "../list", "", null, 7]) expect((await stop({ key, sure: true }))[0]).toBe(404);
        expect((await ask(`/r/${c.key}/internal/stop`, mine)).status).toBe(404);
        expect((await c.call("/internal/stop", {}, {})).status).toBe(401);
        expect((await fetch(`http://127.0.0.1:${c.srv.port}/internal/stop`, { headers: { "x-geam-token": `token-of-${c.key}` } })).status).toBe(404);
        expect(c.s.stopped).toBe(0);
      } finally {
        c.end();
      }
    });

    test("a review on a geam from before this cannot be closed here: it says how", async () => {
      // startServer without onStop answers as such a one: it does not know the request
      const [status, said] = await stop({ key: two.key, sure: true });
      expect(status).toBe(502);
      expect(said).toContain("geam stop");
      expect((await ask(`/r/${two.key}/`, mine)).status).toBe(200);
    });

    test("the name given with --name is in the list and in the question, as plain short text", async () => {
      const c = await closable("555555555555");
      const label = async () => (await (await ask("/reviews.json", mine)).json()).reviews.find((r: any) => r.key === c.key).label;
      try {
        expect(await label()).toBeUndefined();
        writeFileSync(join(root, c.key, "name"), "Fix\tlogin  flow\n");
        expect(await label()).toBe("Fix login flow");
        expect((await stop({ key: c.key, typed: 1 }))[1]).toContain("Close the review of Fix login flow (feature)?");
        writeFileSync(join(root, c.key, "name"), "x".repeat(500));
        expect((await label()).length).toBe(60);
        writeFileSync(join(root, c.key, "name"), " \n");
        expect(await label()).toBeUndefined();
      } finally {
        c.end();
      }
    });

    test("the list as a page has an × in each row", async () => {
      const html = await (await ask("/", mine)).text();
      expect([...html.matchAll(/data-close="(\w+)"/g)].map((m) => m[1])).toEqual([one.key, two.key]);
    });
  });
});

/** One fake machine: a stub docker that remembers whether the list server runs, and one running review. */
function machine() {
  const home = mkdtempSync(join(tmpdir(), "geam-desk-"));
  const bins = join(home, "stubs");
  const repo = join(home, "repo");
  mkdirSync(bins);
  Bun.spawnSync(["git", "init", "-q", repo]);
  const root = join(home, ".local/state/geam");
  const sha = (s: string) => new Bun.CryptoHasher("sha1").update(s).digest("hex").slice(0, 12);
  const key = sha(realpathSync(repo));
  const name = `geam-list-${sha(root)}`;
  mkdirSync(join(root, key), { recursive: true });
  writeFileSync(join(root, key, "token"), "tok");
  const f = { log: join(home, "log"), up: join(home, "up"), closed: join(home, "closed"), says: join(home, "says"), busy: join(home, "busy") };
  const stub = (n: string, body: string) => {
    writeFileSync(join(bins, n), `#!/usr/bin/env bash\necho "${n} $*" >> "${f.log}"\n${body}\n`);
    chmodSync(join(bins, n), 0o755);
  };
  stub(
    "docker",
    `case "$1 $2" in
  "image inspect") echo sha256:new ;;
  "inspect "*) cat "${f.up}" 2>/dev/null || exit 1 ;;
  "run "*) if [[ "$*" == *"--name ${name}"* ]]; then
      [ ! -e "${f.busy}" ] || exit 125
      re=' -p ([0-9.]+:[0-9]+):'; [[ "$*" =~ $re ]] && echo "true sha256:new \${BASH_REMATCH[1]}" > "${f.up}"
    fi ;;
  "rm "*) rm -f "${f.up}" ;;
  "ps "*) [ -e "${f.closed}" ] || echo "geam-${key}"; [[ "$*" != *"{12}"* ]] || echo geam-ffffffffffff ;;
  "port "*) echo 127.0.0.1:47123 ;;
esac
exit 0`,
  );
  // the list server's answer to geam: what the open window did
  stub("curl", `cat >/dev/null; [[ "$*" != */open* ]] || cat "${f.says}" 2>/dev/null; [[ "$*" != */windows* ]] || echo 1; exit 0`);
  stub("google-chrome", "");
  stub("wmctrl", `[ "$1" != -lx ] || printf '%s\\n' '0x01  0 geam.geam  host geam' '0x02  0 x.Firefox  host geam reviews' '0x03  0 127.0.0.1.geam  host (2) geam reviews'`);
  const run = async (args: string[], env: Record<string, string> = {}, cwd = repo) => {
    rmSync(f.log, { force: true });
    const p = Bun.spawn(["bash", GEAM, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { PATH: `${bins}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, HOME: home, GEAM_NO_WINDOW: "1", ...env } });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const read = () => (existsSync(f.log) ? readFileSync(f.log, "utf8").trim().split("\n") : []);
    for (let i = 0; i < 100 && env.GEAM_NO_WINDOW === "" && !existsSync(f.says) && !read().some((l) => l.startsWith("google-chrome ")); i++) await Bun.sleep(20);
    const log = read();
    return { out, err, code, log, starts: log.filter((l) => l.startsWith("docker run") && l.includes(name)), window: log.find((l) => l.startsWith("google-chrome ")) ?? "" };
  };
  return { home, root, key, name, f, run };
}

describe("geam list", () => {
  test("starts the list on 127.0.0.1 alone, reaching this state folder's reviews, and opens its page", async () => {
    const m = machine();
    const r = await m.run(["list"], { GEAM_NO_WINDOW: "" }, m.home); // from any folder
    expect([r.code, r.err, r.starts.length]).toEqual([0, "", 1]);
    const [, port] = / -p 127\.0\.0\.1:(\d+):7777 /.exec(r.starts[0])!;
    expect([...r.starts[0].matchAll(/ (?:-p|--publish)[ =]/g)].length).toBe(1);
    expect(Number(port)).toBeGreaterThan(47900);
    const token = readFileSync(join(m.root, "list/token"), "utf8");
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    expect(statSync(join(m.root, "list/token")).mode & 0o777).toBe(0o600);
    expect(r.starts[0]).not.toContain(token);
    expect(r.starts[0]).toContain(`src=${m.root},dst=/reviews,readonly`);
    expect(r.starts[0]).toContain(`--network ${m.name} `);
    expect(r.log.filter((l) => l.startsWith("docker network connect"))).toEqual([`docker network connect ${m.name} geam-${m.key}`]);
    expect(r.window).toContain(`--app=http://127.0.0.1:${port}/?t=${token} `);
    expect(r.out).toContain(`http://127.0.0.1:${port}/?t=${token}\n`);
    expect(readFileSync(join(m.root, m.key, "list"), "utf8")).toBe(`${port}\n`); // so the review's page finds it
    // again: the same address, nothing started twice
    const again = await m.run(["list"]);
    expect([again.starts, again.out]).toEqual([[], r.out]);
    // of an older image: started anew, at the same address
    writeFileSync(m.f.up, `true sha256:old 127.0.0.1:${port}\n`);
    const newer = await m.run(["list"]);
    expect([newer.starts.length, newer.out]).toEqual([1, r.out]);
  });

  test("geam start and geam open have it ready for the page's menu; a list that cannot start is no reason to fail", async () => {
    for (const c of ["start", "open"]) {
      const m = machine();
      const r = await m.run([c]);
      expect([c, r.code, r.starts.length, existsSync(join(m.root, m.key, "list"))]).toEqual([c, 0, 1, true]);
      const bad = machine();
      writeFileSync(bad.f.busy, "");
      const no = await bad.run([c]);
      expect([c, no.code, existsSync(join(bad.root, bad.key, "list"))]).toEqual([c, 0, false]);
      expect(no.err).toContain("list of open reviews");
    }
    const first = machine();
    writeFileSync(first.f.closed, "");
    expect((await first.run(["start"])).starts.length).toBe(1);
  });

  test("geam open with no review here, or outside a repo, opens the list", async () => {
    const m = machine();
    writeFileSync(m.f.closed, "");
    for (const cwd of [join(m.home, "repo"), m.home]) {
      const r = await m.run(["open"], { GEAM_NO_WINDOW: "" }, cwd);
      expect(r.code).toBe(0);
      expect(r.window).toMatch(/--app=http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]{48} /);
      expect(r.out).toContain("no review running here");
    }
  });

  test("geam list that cannot start says so", async () => {
    const m = machine();
    writeFileSync(m.f.busy, "");
    const r = await m.run(["list"]);
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err).toContain("list of open reviews");
  });

  test("geam uninstall takes it away", async () => {
    const m = machine();
    await m.run(["list"]);
    const r = await m.run(["uninstall"]);
    expect(r.log).toContain(`docker rm -f ${m.name}`);
    expect(r.log).toContain(`docker network rm ${m.name}`);
  });
});

describe("one window for all reviews", () => {
  const WINDOW = { GEAM_NO_WINDOW: "" };
  const own = "http://127.0.0.1:47123/?t=tok";

  test("none open: geam start opens it on this review, at the list's own address", async () => {
    for (const c of ["start", "open"]) {
      const m = machine();
      writeFileSync(m.f.says, "none");
      const r = await m.run([c], WINDOW);
      for (let i = 0; i < 100 && !readFileSync(m.f.log, "utf8").includes("google-chrome "); i++) await Bun.sleep(20);
      const line = readFileSync(m.f.log, "utf8").split("\n").find((l) => l.startsWith("google-chrome "))!;
      const token = readFileSync(join(m.root, "list/token"), "utf8");
      const port = readFileSync(join(m.root, "list/port"), "utf8").trim();
      // the path is / : Chrome names the window after it on Wayland, and the icon goes by that name
      expect([c, r.code]).toEqual([c, 0]);
      expect(line).toContain(`--app=http://127.0.0.1:${port}/?t=${token}&open=${m.key} `);
      expect(r.log.join("\n").split("\n").filter((l) => l.startsWith("curl")).join()).not.toContain(token);
    }
  });

  test("it is open: it turns to the review, comes to the front where that is possible, and no other opens", async () => {
    for (const c of ["start", "open", "list"]) {
      const m = machine();
      writeFileSync(m.f.says, "shown");
      const r = await m.run([c], WINDOW);
      await Bun.sleep(200);
      const log = readFileSync(m.f.log, "utf8");
      expect([c, r.code, log.includes("google-chrome ")]).toEqual([c, 0, false]);
      expect(log).toContain("wmctrl -i -a 0x03\n"); // not the window of one review, nor another program's
      expect(r.out).toContain("the geam window");
    }
  });

  test("the list cannot show the review (its image is older): a window of its own", async () => {
    for (const says of ["gone", "", "<html>"]) {
      const m = machine();
      writeFileSync(m.f.says, says);
      await m.run(["open"], WINDOW);
      for (let i = 0; i < 100 && !readFileSync(m.f.log, "utf8").includes("google-chrome "); i++) await Bun.sleep(20);
      expect(readFileSync(m.f.log, "utf8")).toContain(`--app=${own} `);
    }
  });

  test("GEAM_WINDOWS=each keeps a window for each review; any other value is refused", async () => {
    const m = machine();
    writeFileSync(m.f.says, "shown");
    await m.run(["open"], { ...WINDOW, GEAM_WINDOWS: "each" });
    for (let i = 0; i < 100 && !readFileSync(m.f.log, "utf8").includes("google-chrome "); i++) await Bun.sleep(20);
    const log = readFileSync(m.f.log, "utf8");
    expect(log).toContain(`--app=${own} `);
    expect(log).not.toContain("/open");
    const bad = await m.run(["open"], { ...WINDOW, GEAM_WINDOWS: "two" });
    expect(bad.err).toContain("GEAM_WINDOWS");
  });

  test("GEAM_NO_WINDOW leaves an open window alone too", async () => {
    const m = machine();
    writeFileSync(m.f.says, "shown");
    expect((await m.run(["open"])).log.join()).not.toContain("/open");
  });

  test("a list server started anew is told that a window was open, so it waits for it", async () => {
    const m = machine();
    const first = await m.run(["list"]);
    expect(first.starts[0]).not.toContain("GEAM_WINDOW_OPEN");
    expect(first.log.join()).not.toContain("/windows"); // the port may be another program's: no token for it
    writeFileSync(m.f.up, "true sha256:old 127.0.0.1:47901\n");
    expect((await m.run(["list"])).starts[0]).toContain("-e GEAM_WINDOW_OPEN=1");
  });
});

describe("geam start --name", () => {
  const nameOf = (m: ReturnType<typeof machine>) => (existsSync(join(m.root, m.key, "name")) ? readFileSync(join(m.root, m.key, "name"), "utf8") : null);

  test("is kept with the review over geam stop and start, until a new one is given; the base still counts", async () => {
    const m = machine();
    writeFileSync(m.f.closed, "");
    const first = await m.run(["start", "--name", "  Fix\nlogin  flow ", "origin/dev"]);
    expect([first.code, nameOf(m)]).toEqual([0, "Fix login flow\n"]);
    expect(first.log.find((l) => l.includes("GEAM_BASE="))).toContain("GEAM_BASE=origin/dev ");
    rmSync(m.f.closed);
    expect((await m.run(["stop"])).code).toBe(0);
    writeFileSync(m.f.closed, "");
    await m.run(["start"]);
    expect(nameOf(m)).toBe("Fix login flow\n");
    await m.run(["start", "origin/dev", "--name=Coupons"]);
    expect(nameOf(m)).toBe("Coupons\n");
  });

  test("names a review that runs already, with geam open too; an empty one takes it back", async () => {
    const m = machine();
    for (const [args, name] of [[["start", "--name", "One"], "One\n"], [["open", "--name", "Two"], "Two\n"], [["open"], "Two\n"], [["open", "--name", ""], null]] as const) {
      const r = await m.run([...args]);
      expect([args, r.code, nameOf(m)]).toEqual([args, 0, name]);
    }
  });

  test("without its value, or an option that is none: said, and nothing starts", async () => {
    for (const args of [["start", "--name"], ["open", "--name"], ["start", "--nmae", "x"], ["open", "x"]]) {
      const m = machine();
      const r = await m.run(args);
      expect([args, r.code, nameOf(m), r.log.some((l) => l.startsWith("docker run"))]).toEqual([args, 1, null, false]);
      expect(r.err).toContain("usage: geam ");
    }
  });
});
