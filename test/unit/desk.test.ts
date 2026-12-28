// The open reviews on this machine: the list server on 127.0.0.1 (src/server/desk.ts: the home page of `geam list`,
// the menu in a review's page), then bin/geam, which starts it, against a stub `docker`.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
      for (const p of ["/", "/?t=", "/?t=wrong", "/reviews.json", `/go/${one.key}`, "/nope"]) {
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
    const items = [...html.matchAll(/<li([^>]*)><a href="\/go\/(\w+)">([\s\S]*?)<\/a>/g)].map((m) => [m[2], m[1].trim(), m[3].replace(/<[^>]+>/g, " ")]);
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
    for (const p of ["/", `/go/${two.key}`]) expect([p, (await ask(p, { cookie: one.cookie, origin: `http://127.0.0.1:${one.srv.port}` })).status]).toEqual([p, 403]);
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
  const f = { log: join(home, "log"), up: join(home, "up"), closed: join(home, "closed"), busy: join(home, "busy") };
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
  stub("curl", "");
  stub("google-chrome", "");
  const run = async (args: string[], env: Record<string, string> = {}, cwd = repo) => {
    rmSync(f.log, { force: true });
    const p = Bun.spawn(["bash", GEAM, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { PATH: `${bins}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, HOME: home, GEAM_NO_WINDOW: "1", ...env } });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const read = () => (existsSync(f.log) ? readFileSync(f.log, "utf8").trim().split("\n") : []);
    for (let i = 0; i < 100 && env.GEAM_NO_WINDOW === "" && !read().some((l) => l.startsWith("google-chrome ")); i++) await Bun.sleep(20);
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
