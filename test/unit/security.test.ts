// The security pass (docs/security.md): one test per finding or check.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { cookieName, startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

const TOKEN = "s3cret-token-0123456789abcdef";
const SECRET = "TOP-SECRET-OUTSIDE-THE-REPO";
const ROOT = join(import.meta.dir, "../..");

/** A request exactly as written: no client tidies the path first. */
function raw(port: number, path: string, headers = ""): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const c = connect(port, "127.0.0.1");
    let buf = "";
    c.on("connect", () => c.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n${headers}\r\n`));
    c.on("data", (d) => (buf += d.toString()));
    c.on("end", () => resolve({ status: Number(buf.split(" ")[1]), body: buf }));
    c.on("error", reject);
  });
}

/** Whether a WebSocket gets through, with the given headers. */
function wsOpens(url: string, headers: Record<string, string> = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers } as any);
    ws.onopen = () => (ws.close(), resolve(true));
    ws.onerror = () => resolve(false);
    ws.onclose = () => resolve(false);
  });
}

describe("security", async () => {
  const repo = makeFixture();
  const outside = mkdtempSync(join(tmpdir(), "geam-outside-"));
  writeFileSync(join(outside, "secret.txt"), SECRET);
  // a hostile branch can carry symlinks out of the repo
  symlinkSync(join(outside, "secret.txt"), join(repo, "leak.txt"));
  symlinkSync(outside, join(repo, "leakdir"));
  const state = mkdtempSync(join(tmpdir(), "geam-state-"));
  const site = join(mkdtempSync(join(tmpdir(), "geam-venv-")), "site-packages");
  mkdirSync(join(site, "lib1"), { recursive: true });
  writeFileSync(join(site, "lib1/__init__.py"), "def helper():\n    pass\n");
  const srv = await startServer({ repo, port: 0, token: TOKEN, stateDir: state, extraPaths: [site] });
  const port = srv.port as number;
  const url = `http://127.0.0.1:${port}`;
  const origin = url;
  const auth = { "x-geam-token": TOKEN, "content-type": "application/json" };
  const cookie = `${cookieName(TOKEN)}=${TOKEN}`;
  afterAll(() => srv.stop());

  const post = (path: string, body: unknown, headers: Record<string, string> = auth) =>
    fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

  test("every route needs the token; without it the answer holds no data", async () => {
    const gets = ["/", "/index.html", "/app.js", "/style.css", "/boot.js", "/ws", "/api/info", "/api/files", "/api/ls", "/api/search?q=def",
      "/api/content?path=pkg/main.py", "/api/file?path=pkg/main.py", "/api/threads", "/api/nope", "/nope"];
    const posts = ["/internal/reply", "/api/threads", "/api/finish", "/api/viewed", "/api/definition", "/api/references", "/api/hover",
      "/api/threads/T1/messages", "/api/threads/T1/status", "/api/threads/T1/dismiss", "/api/threads/T1/delete", "/api/threads/T1/send", "/api/threads/T1/messages/0"];
    const wrong: Record<string, string>[] = [{}, { "x-geam-token": "wrong" }, { cookie: `${cookieName(TOKEN)}=wrong` }, { cookie: `${cookieName("wrong")}=wrong` }];
    for (const h of wrong) {
      for (const p of gets) {
        const r = await fetch(`${url}${p}`, { headers: h });
        expect([p, r.status]).toEqual([p, 401]);
        expect(await r.text()).toBe("unauthorized");
      }
      for (const p of posts) expect([p, (await post(p, { id: "T1", text: "x", path: "pkg/main.py", line: 1 }, h)).status]).toEqual([p, 401]);
      expect((await fetch(`${url}/api/info?t=wrong`, { headers: h })).status).toBe(401);
    }
    expect((await fetch(`${url}/api/threads`, { headers: auth })).status).toBe(200);
    expect((await (await fetch(`${url}/api/threads`, { headers: auth })).json()).threads).toEqual([]); // nothing got in
  });

  test("public without the token: Monaco's, the fonts', the mascot's and the icon's files, and nothing above their folders", async () => {
    expect((await fetch(`${url}/vs/loader.js`)).status).toBe(200);
    expect((await fetch(`${url}/fonts/inter/400.css`)).status).toBe(200);
    expect((await fetch(`${url}/mascot/geam-32.png`)).status).toBe(200);
    expect((await fetch(`${url}/icon/geam.svg`)).status).toBe(200);
    const tries = [
      "/vs/../../package.json", "/vs/%2e%2e/%2e%2e/package.json", "/vs/..%2f..%2f..%2fpackage.json", "/vs/..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd",
      "/vs/%2e%2e%2f%2e%2e%2f%2e%2e%2fpackage.json", "/vs/....//....//package.json", "/vs//etc/passwd", "/vs/%00../package.json",
      "/fonts/../../../package.json", "/fonts/..%2f..%2f..%2fpackage.json", "/fonts/%2e%2e/%2e%2e/%2e%2e/package.json",
      "/fonts/inter/..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd", "/fonts/%2fetc%2fpasswd", "/fonts/..%5c..%5c..%5cpackage.json",
      `/fonts/..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2f${state.replace(/\//g, "%2f")}%2fthreads.json`,
      "/mascot/../../../package.json", "/mascot/..%2f..%2f..%2fpackage.json", "/mascot/%2e%2e/%2e%2e/%2e%2e/package.json", "/mascot/%2fetc%2fpasswd",
      `/mascot/..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2f${state.replace(/\//g, "%2f")}%2fthreads.json`,
      "/icon/../../../package.json", "/icon/..%2f..%2f..%2fpackage.json", "/icon/%2e%2e/%2e%2e/%2e%2e/package.json", "/icon/%2fetc%2fpasswd",
      `/icon/..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2f${state.replace(/\//g, "%2f")}%2fthreads.json`,
    ];
    for (const p of tries) {
      const r = await raw(port, p);
      expect([p, r.status === 200]).toEqual([p, false]);
      expect(r.body).not.toContain('"name": "geam"');
      expect(r.body).not.toContain("root:");
    }
  });

  test("paths: nothing outside the repo (and installed packages), by .., absolute path or symlink", async () => {
    expect((await fetch(`${url}/api/file?path=pkg/main.py`, { headers: auth })).status).toBe(200);
    expect((await fetch(`${url}/api/file?path=${encodeURIComponent(join(site, "lib1/__init__.py"))}`, { headers: auth })).status).toBe(200);
    const bad = ["../../etc/passwd", "/etc/passwd", "pkg/../../x", join(outside, "secret.txt"), "leak.txt", "leakdir/secret.txt", `${site}/../../x`, `${repo}/../x`, `${repo}2/x`];
    for (const p of bad) {
      const q = encodeURIComponent(p);
      for (const r of [
        await fetch(`${url}/api/file?path=${q}`, { headers: auth }),
        await fetch(`${url}/api/content?path=${q}`, { headers: auth }),
        await fetch(`${url}/api/content?path=pkg/main.py&oldPath=${q}`, { headers: auth }),
        await post("/api/viewed", { path: p, viewed: true }),
        await post("/api/hover", { path: p, line: 0, column: 0 }),
        await post("/api/threads", { path: p, line: 1, text: "x", send: false }),
      ]) {
        const body = await r.text();
        expect([p, r.status]).toEqual([p, 400]);
        expect(body).not.toContain(SECRET);
        expect(body).toContain("outside the repo");
      }
    }
    // a file the branch deleted is still asked for (its new side is empty), and is not refused
    expect((await fetch(`${url}/api/content?path=pkg/gone.py`, { headers: auth })).status).toBe(200);
  });

  test("the WebSocket needs the token", async () => {
    expect(await wsOpens(`ws://127.0.0.1:${port}/ws?t=${TOKEN}`)).toBe(true);
    expect(await wsOpens(`ws://127.0.0.1:${port}/ws`)).toBe(false);
    expect(await wsOpens(`ws://127.0.0.1:${port}/ws?t=wrong`)).toBe(false);
    expect(await wsOpens(`ws://127.0.0.1:${port}/ws`, { cookie: `${cookieName(TOKEN)}=wrong` })).toBe(false);
  });

  test("a page of another origin cannot use the review's cookie (another app on localhost is same-site)", async () => {
    const before = (await (await fetch(`${url}/api/threads`, { headers: auth })).json()).threads.length;
    for (const o of ["http://127.0.0.1:9999", "http://localhost:" + port, "http://evil.example", "null"]) {
      const r = await post("/api/threads", { path: "pkg/main.py", line: 1, text: "planted", send: false }, { cookie, origin: o, "content-type": "text/plain" });
      expect([o, r.status]).toEqual([o, 403]);
      expect(await wsOpens(`ws://127.0.0.1:${port}/ws`, { cookie, origin: o })).toBe(false);
      expect((await fetch(`${url}/api/files`, { headers: { cookie, origin: o } })).status).toBe(403);
    }
    expect((await (await fetch(`${url}/api/threads`, { headers: auth })).json()).threads.length).toBe(before);
    // the page itself (same origin) and the cli (no Origin, token in a header) still get in
    expect(await wsOpens(`ws://127.0.0.1:${port}/ws`, { cookie, origin })).toBe(true);
    const ok = await post("/api/threads", { path: "pkg/main.py", line: 1, text: "mine", send: false }, { cookie, origin, "content-type": "application/json" });
    expect(ok.status).toBe(200);
    await post(`/api/threads/${(await ok.json()).id}/delete`, {});
  });

  test("binds 127.0.0.1 only unless told otherwise", async () => {
    const others = Object.values(networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === "IPv4").map((i) => i!.address);
    for (const ip of others) {
      const reached = await fetch(`http://${ip}:${port}/vs/loader.js`).then(() => true, () => false);
      expect([ip, reached]).toEqual([ip, false]);
    }
    expect((await fetch(`${url}/vs/loader.js`)).status).toBe(200);
  });

  test("the page: a content security policy, no referrer, no framing, no sniffing", async () => {
    const r = await fetch(`${url}/?t=${TOKEN}`);
    const csp = r.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toMatch(/img-src 'self' data:(;|$)/); // no image from elsewhere: no way to carry data out in one
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    // no inline script, so the policy can forbid them
    expect(await r.text()).not.toMatch(/<script>(?!\s*<\/script>)/);
    expect((await fetch(`${url}/boot.js`, { headers: auth })).status).toBe(200);
  });

  test("nothing secret in the server's output", async () => {
    const p = Bun.spawn(["bun", "run", join(ROOT, "src/server/main.ts")], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GEAM_TOKEN: TOKEN, GEAM_REPO: repo, GEAM_PORT: "0", GEAM_HOST: "127.0.0.1", GEAM_STATE: mkdtempSync(join(tmpdir(), "geam-st-")) },
    });
    const out: string[] = [];
    const read = async (s: ReadableStream) => {
      for await (const c of s) out.push(new TextDecoder().decode(c));
    };
    void read(p.stdout);
    void read(p.stderr);
    for (let i = 0; i < 100 && !out.join("").includes("serving"); i++) await Bun.sleep(50);
    const at = /:(\d+)/.exec(out.join("").split("serving")[1] ?? "")?.[1];
    expect(at).toBeTruthy();
    const u = `http://127.0.0.1:${at}`;
    await fetch(`${u}/?t=${TOKEN}`);
    await fetch(`${u}/api/info?t=wrong`);
    await fetch(`${u}/api/file?path=/etc/passwd&t=${TOKEN}`);
    await fetch(`${u}/api/threads?t=${TOKEN}`, { method: "POST", body: JSON.stringify({ path: "pkg/main.py", line: 1, text: "x" }) });
    p.kill();
    await p.exited;
    expect(out.join("")).not.toContain(TOKEN);
  });
});

describe("bin/geam", () => {
  const script = readFileSync(join(ROOT, "bin/geam"), "utf8");
  const mounts = [...script.matchAll(/--mount "([^"]+)"/g)].map((m) => m[1]);

  test("the repo, its git folder and the venv are mounted read-only; only the state folders (the review's, the phone list's) and the two sockets to Claude (herdr's, the session's own) are writable", () => {
    const binds = mounts.filter((m) => m.startsWith("type=bind"));
    const writable = binds.filter((m) => !/,readonly$/.test(m));
    expect(binds.find((m) => m.includes("src=$repo,"))).toEndWith(",readonly");
    expect(binds.find((m) => m.includes("src=$common,"))).toEndWith(",readonly");
    expect(binds.find((m) => m.includes("src=$venv,"))).toEndWith(",readonly");
    expect(writable.map((m) => /dst=([^,]+)/.exec(m)?.[1]).sort()).toEqual(["$CLAUDE_CODE_MESSAGING_SOCKET", "$HERDR_SOCKET_PATH", "/state", "/state"]);
    expect(binds.find((m) => m.includes("src=$STATE_ROOT,"))).toEndWith(",readonly");
    // the terminal-browser pane mounts only herdr's socket
    expect(script.match(/--mount \\"[^"]*"/g)).toEqual(['--mount \\"type=bind,src=\\$HERDR_SOCKET_PATH,dst=\\$HERDR_SOCKET_PATH\\"']);
    // and no mount anywhere else (-v / --volume included)
    const code = script.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code.match(/--mount/g)?.length).toBe(mounts.length + 1);
    const run = code.slice(code.indexOf("local args=(run"), code.indexOf('docker "${args[@]}"'));
    for (const l of [run, ...code.split("\n").filter((x) => x.includes("docker run"))]) expect(/\s(-v|--volume)[ =]/.test(l)).toBe(false);
  });

  // what the commands really publish, for addresses of every kind: phone.test.ts
  test("ports are published on 127.0.0.1 (a review, the list) and the one address the user set (the phone's list) only", () => {
    const code = script.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    const published = [...code.matchAll(/\s(?:-p|--publish)[ =]"?([^"\s]+:[^"\s]+)/g)].map((m) => m[1]);
    expect(code).not.toMatch(/\s(-P|--publish-all)\s/);
    expect(published.sort()).toEqual(["$3:7778", "127.0.0.1:$2:7777", "127.0.0.1:$port:7777"]);
    expect(code.slice(code.indexOf("list_run() {"), code.indexOf("list_server() {"))).not.toContain("--network host");
    // what it publishes on was checked: read from the state folder, then the address, then the start
    const server = code.slice(code.indexOf("list_server() {"), code.indexOf("answers() {"));
    const checked = server.indexOf('is_ipv4 "${phone%:*}"');
    expect(checked).toBeGreaterThan(server.indexOf('phone=$(cat "$PHONE_DIR/origin")'));
    expect(checked).toBeLessThan(server.indexOf("list_run "));
  });

  test("the token file is the user's alone", () => {
    expect(script).toContain('chmod 600 "$dir/token"');
  });
});
