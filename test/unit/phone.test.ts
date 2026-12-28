// `geam phone`: the review on your phone, over your tailnet only. First the server's side (which Host and Origin it
// answers, the cookie, the policy), then bin/geam's: the tailscale commands it runs, against a stub `tailscale`
// that keeps a serve config as the real one does.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieName, startServer } from "../../src/server/main";
import { originFor, phoneOrigin } from "../../src/server/phone";
import { qrText } from "../../src/server/qr";
import { makeFixture, runCli } from "./helpers";

const GEAM = join(import.meta.dir, "../../bin/geam");
const TOKEN = "ph0ne-token-0123456789abcdef";
const HOST = "box.example.ts.net:47123";
const PHONE = `https://${HOST}`;

describe("which hosts are the page's own", () => {
  test("this machine always, the phone's name only while it is on, nothing else", () => {
    for (const phone of [null, PHONE]) {
      expect(originFor("127.0.0.1:47123", () => phone)).toBe("http://127.0.0.1:47123");
      expect(originFor("localhost:47123", () => phone)).toBe("http://localhost:47123");
      for (const h of [null, "", "evil.example", "example.ts.net:47123", "other.example.ts.net:47123", "box.example.ts.net", "box.example.ts.net:443",
        "x.box.example.ts.net:47123", "box.example.ts.net:47123.evil.example", "127.0.0.1.evil.example", "127.0.0.1:1@evil.example"])
        expect([h, originFor(h, () => phone)]).toEqual([h, null]);
    }
    expect(originFor(HOST, () => PHONE)).toBe(PHONE);
    expect(originFor(HOST, () => null)).toBe(null);
  });

  test("the phone's address is read from the review's state folder, and only an exact ts.net one counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "geam-phone-"));
    expect(phoneOrigin(dir)).toBe(null);
    writeFileSync(join(dir, "phone"), PHONE + "\n");
    expect(phoneOrigin(dir)).toBe(PHONE);
    for (const bad of ["", "*", "https://*.example.ts.net:47123", "https://.ts.net:47123", "http://box.example.ts.net:47123", "https://box.example.ts.net", "https://evil.example:47123",
      "https://box.example.ts.net:47123/x", `${PHONE}\nhttps://evil.example:1`]) {
      writeFileSync(join(dir, "phone"), bad);
      expect([bad, phoneOrigin(dir)]).toEqual([bad, null]);
    }
  });
});

describe("the server", async () => {
  const state = mkdtempSync(join(tmpdir(), "geam-state-"));
  const srv = await startServer({ repo: makeFixture(), port: 0, token: TOKEN, stateDir: state });
  afterAll(() => srv.stop());
  const url = `http://127.0.0.1:${srv.port}`;
  const on = () => writeFileSync(join(state, "phone"), PHONE + "\n");
  const off = () => rmSync(join(state, "phone"), { force: true });
  const cookie = `${cookieName(TOKEN)}=${TOKEN}`;
  const get = (path: string, headers: Record<string, string> = {}) => fetch(url + path, { headers });

  test("the phone's name works only while phone access is on, and still needs the token", async () => {
    off();
    expect((await get(`/?t=${TOKEN}`, { host: HOST })).status).toBe(403);
    expect((await get("/vs/loader.js", { host: HOST })).status).toBe(403);
    on();
    expect((await get(`/?t=${TOKEN}`, { host: HOST })).status).toBe(200);
    expect((await get("/", { host: HOST })).status).toBe(401);
    expect((await get("/api/files", { host: HOST, cookie })).status).toBe(200);
    expect((await get(`/?t=${TOKEN}`, { host: "other.example.ts.net:47123" })).status).toBe(403);
    expect((await get(`/?t=${TOKEN}`, { host: "evil.example" })).status).toBe(403);
    off();
    expect((await get("/api/files", { host: HOST, cookie })).status).toBe(403);
    expect((await get(`/?t=${TOKEN}`)).status).toBe(200); // this machine is never affected
  });

  test("Origin: over the phone's name only that https origin, on this machine only its own", async () => {
    on();
    const status = async (host: string, origin: string) => (await get("/api/files", { host, origin, cookie })).status;
    const local = `127.0.0.1:${srv.port}`;
    expect(await status(HOST, PHONE)).toBe(200);
    expect(await status(local, `http://${local}`)).toBe(200);
    for (const o of [`http://${HOST}`, "https://box.example.ts.net", "https://box.example.ts.net:47124", "https://other.example.ts.net:47123", `http://${local}`, "null"])
      expect([o, await status(HOST, o)]).toEqual([o, 403]);
    expect(await status(local, PHONE)).toBe(403);
  });

  test("over HTTPS the cookie is Secure and the policy names that host alone; here both stay as they were", async () => {
    on();
    const far = await get(`/?t=${TOKEN}`, { host: HOST });
    expect(far.headers.get("set-cookie")).toBe(`${cookie}; HttpOnly; SameSite=Strict; Path=/; Secure`);
    const csp = far.headers.get("content-security-policy")!;
    expect(csp).toContain(`script-src 'self' ${PHONE};`);
    expect(csp).toContain(`connect-src 'self' wss://${HOST};`);
    expect(csp).not.toContain("http://");
    expect(csp).not.toContain("*");
    const near = await get(`/?t=${TOKEN}`);
    expect(near.headers.get("set-cookie")).toBe(`${cookie}; HttpOnly; SameSite=Strict; Path=/`);
    expect(near.headers.get("content-security-policy")).toContain(`connect-src 'self' ws://127.0.0.1:${srv.port};`);
  });

  test("a phone's open connection hears nothing more once phone access is off", async () => {
    on();
    const heard: string[] = [];
    const ws = new WebSocket(`${url.replace("http", "ws")}/ws`, { headers: { host: HOST, origin: PHONE, cookie } } as any);
    const closed = new Promise<void>((r) => (ws.onclose = () => r()));
    await new Promise<void>((r, no) => ((ws.onopen = () => r()), (ws.onerror = () => no(new Error("refused")))));
    ws.onmessage = (m) => heard.push(String(m.data));
    const say = (text: string) =>
      fetch(`${url}/internal/status`, { method: "POST", headers: { "x-geam-token": TOKEN }, body: JSON.stringify({ text }) });
    await say("while on");
    for (let i = 0; i < 100 && !heard.join().includes("while on"); i++) await Bun.sleep(10);
    expect(heard.join()).toContain("while on");
    off();
    await say("after off");
    await closed;
    expect(heard.join()).not.toContain("after off");
  });
});

describe("the QR code", () => {
  const addr = `${PHONE}/?t=${"0123456789abcdef".repeat(3)}`;
  /** The modules back from the text: each character is two, one above the other; true is dark. */
  const modules = (text: string) =>
    text.trimEnd().split("\n").flatMap((l) => {
      const chars = [...l];
      return [chars.map((c) => c === " " || c === "▄"), chars.map((c) => c === " " || c === "▀")];
    });

  test("is square, with its three corner marks inside a quiet edge of four", () => {
    const m = modules(qrText(addr));
    const n = m[0].length - 8;
    expect((n - 17) % 4).toBe(0);
    for (const row of m) expect(row.length).toBe(n + 8);
    for (let i = 0; i < n + 8; i++) for (const e of [0, 1, 2, 3]) expect([m[e][i], m[i][e], m[i][n + 7 - e], m[n + 4 + e]?.[i] ?? false]).toEqual([false, false, false, false]);
    for (const [y, x] of [[4, 4], [4, n - 3], [n - 3, 4]])
      for (let a = 0; a < 7; a++) for (let b = 0; b < 7; b++) {
        const ring = Math.max(Math.abs(a - 3), Math.abs(b - 3));
        expect(m[y + a][x + b]).toBe(ring !== 2);
      }
  });

  test("in colour it sets black on white itself, so the terminal's theme does not matter", () => {
    for (const l of qrText(addr, true).trimEnd().split("\n")) {
      expect(l).toStartWith("\x1b[38;5;231;48;5;16m");
      expect(l).toEndWith("\x1b[0m");
    }
  });

  test("the cli draws the address it reads on stdin", async () => {
    const r = await runCli(["qr"], addr + "\n", {});
    expect([r.code, r.err, r.out]).toEqual([0, "", qrText(addr)]);
  });
});

/** One fake machine: a repo with a review that runs, a stub docker and a tailscale that keeps its serve config. */
function machine(port = 47123) {
  const home = mkdtempSync(join(tmpdir(), "geam-phone-"));
  const bins = join(home, "stubs");
  const repo = join(home, "repo");
  mkdirSync(bins);
  Bun.spawnSync(["git", "init", "-q", repo]);
  const top = Bun.spawnSync(["git", "-C", repo, "rev-parse", "--show-toplevel"]).stdout.toString().trim();
  const root = join(home, ".local/state/geam");
  const dir = join(root, createHash("sha1").update(top).digest("hex").slice(0, 12));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "token"), TOKEN);
  const files = { log: join(home, "log"), serve: join(home, "serve.json"), mode: join(home, "mode"), stopped: join(home, "stopped"), qr: join(home, "qr") };
  writeFileSync(files.serve, "{}");
  const stub = (name: string, body: string) => {
    writeFileSync(join(bins, name), body);
    chmodSync(join(bins, name), 0o755);
  };
  stub(
    "docker",
    `#!/usr/bin/env bash
echo "docker $*" >> "${files.log}"
case "$1" in
  ps) case "$*" in *"${"geam-" + dir.split("/").pop()}"*) [ -e "${files.stopped}" ] || echo 0123456789ab ;; esac ;;
  port) echo 127.0.0.1:${port} ;;
  exec) cat > "${files.qr}"; [ -e "${home}/old-image" ] && exit 2; echo "<the qr code>" ;;
  stop) touch "${files.stopped}" ;;
esac
exit 0
`,
  );
  stub("curl", `#!/usr/bin/env bash\necho "curl $*" >> "${files.log}"\n`);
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
  const run = async (...args: string[]) => {
    rmSync(files.log, { force: true });
    const p = Bun.spawn(["bash", GEAM, ...args], {
      cwd: repo,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: `${bins}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, HOME: home, GEAM_NO_WINDOW: "1" },
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const log = existsSync(files.log) ? readFileSync(files.log, "utf8").trim().split("\n") : [];
    // the commands that change something, not the ones that ask
    const changes = log.filter((l) => l.startsWith("tailscale ") && !/^tailscale (serve )?status /.test(l));
    return { out, err, code, log, changes };
  };
  const serve = () => JSON.parse(readFileSync(files.serve, "utf8"));
  const phone = () => (existsSync(join(dir, "phone")) ? readFileSync(join(dir, "phone"), "utf8").trim() : null);
  return { home, bins, root, dir, files, run, serve, phone };
}

const ON = "tailscale serve --bg --yes --https=47123 http://127.0.0.1:47123";
const OFF = "tailscale serve --https=47123 --set-path=/ off";
/** What someone serves besides geam. */
const OTHERS = {
  TCP: { "443": { HTTPS: true }, "8443": { HTTPS: true } },
  Web: { "box.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } }, "box.example.ts.net:8443": { Handlers: { "/x": { Path: "/srv/x" } } } },
};

describe("geam phone", () => {
  test("serves the review's own port over HTTPS on the tailnet, and prints the address and its QR code", async () => {
    const m = machine();
    writeFileSync(m.files.serve, JSON.stringify(OTHERS));
    const r = await m.run("phone");
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.changes).toEqual([ON]);
    expect(m.phone()).toBe(PHONE);
    expect(r.out).toContain(`${PHONE}/?t=${TOKEN}`);
    expect(r.out).toContain("<the qr code>");
    expect(readFileSync(m.files.qr, "utf8").trim()).toBe(`${PHONE}/?t=${TOKEN}`);
    // the token is on no command line, where ps would show it
    expect(r.log.join("\n")).not.toContain(TOKEN);
    // again: the same address, nothing to change
    const again = await m.run("phone");
    expect([again.code, again.changes]).toEqual([0, []]);
    expect(again.out).toContain(`${PHONE}/?t=${TOKEN}`);
    // off: what else is served stays exactly as it was
    const off = await m.run("phone", "--off");
    expect([off.code, off.err, off.changes]).toEqual([0, "", [OFF]]);
    expect([m.serve(), m.phone()]).toEqual([OTHERS, null]);
    expect((await m.run("phone", "--off")).changes).toEqual([]);
  });

  test("a port that already serves something else is left alone", async () => {
    for (const web of [{ Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } }, { Handlers: { "/x": { Path: "/srv" } } }]) {
      const m = machine();
      const cfg = { TCP: { "47123": { HTTPS: true } }, Web: { "box.example.ts.net:47123": web } };
      writeFileSync(m.files.serve, JSON.stringify(cfg));
      const r = await m.run("phone");
      expect([r.code, r.changes, m.phone()]).toEqual([1, [], null]);
      expect(r.err).toContain("47123");
      // nor does --off take it away when it came to geam's port later
      writeFileSync(join(m.dir, "phone"), PHONE);
      expect((await m.run("phone", "--off")).changes).toEqual([]);
      expect([m.serve(), m.phone()]).toEqual([cfg, null]);
    }
  });

  test("without operator rights: the one command to run, and nothing left on", async () => {
    const m = machine();
    writeFileSync(m.files.mode, "denied");
    const r = await m.run("phone");
    expect([r.code, m.phone()]).toEqual([1, null]);
    expect(r.err).toContain("sudo tailscale set --operator=$USER");
    expect(r.err).not.toContain("sudo tailscale serve");
    expect(r.log.some((l) => l.includes("sudo"))).toBe(false);
  });

  test("serve not enabled on the tailnet: the link that enables it, at once (tailscale itself would wait)", async () => {
    const m = machine();
    writeFileSync(m.files.mode, "disabled");
    const t0 = Date.now();
    const r = await m.run("phone");
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect([r.code, m.phone()]).toEqual([1, null]);
    expect(r.err).toContain("https://login.tailscale.com/f/serve?node=n0de");
  });

  test("tailscale down or missing, no review, an older image, a wrong flag: says so and changes nothing", async () => {
    const m = machine();
    writeFileSync(m.files.mode, "down");
    let r = await m.run("phone");
    expect([r.code, r.changes]).toEqual([1, []]);
    expect(r.err).toContain("tailscale up");
    rmSync(m.files.mode);
    writeFileSync(join(m.home, "old-image"), "");
    r = await m.run("phone");
    expect([r.code, r.changes, m.phone()]).toEqual([1, [], null]);
    expect(r.err).toContain("geam stop");
    rmSync(join(m.home, "old-image"));
    r = await m.run("phone", "--of");
    expect([r.code, r.changes]).toEqual([1, []]);
    writeFileSync(m.files.stopped, "");
    r = await m.run("phone");
    expect([r.code, r.changes]).toEqual([1, []]);
    expect(r.err).toContain("no review running");
    rmSync(m.files.stopped);
    rmSync(join(m.bins, "tailscale"));
    r = await m.run("phone");
    expect(r.code).toBe(1);
    expect(r.err).toContain("tailscale");
  });

  test("geam stop turns it off too, and never calls tailscale for a review that was not on", async () => {
    const m = machine();
    writeFileSync(m.files.serve, JSON.stringify(OTHERS));
    await m.run("phone");
    const r = await m.run("stop");
    expect([r.code, r.changes, m.phone(), m.serve()]).toEqual([0, [OFF], null, OTHERS]);
    expect(r.out).toContain("stopped");
    rmSync(m.files.stopped);
    expect((await m.run("stop")).log.filter((l) => l.startsWith("tailscale"))).toEqual([]);
  });

  test("when tailscale refuses to turn it off, the review stops answering the phone and geam tries again later", async () => {
    const m = machine();
    await m.run("phone");
    writeFileSync(m.files.mode, "denied");
    const r = await m.run("phone", "--off");
    expect([r.code, m.phone()]).toEqual([1, null]);
    expect(r.err).toContain("sudo tailscale set --operator=$USER");
    rmSync(m.files.mode);
    expect((await m.run("phone", "--off")).changes).toEqual([OFF]);
    expect(m.serve()).toEqual({});
  });

  test("an entry left by a review that is gone (a reboot, docker stop) goes at the next geam phone or stop", async () => {
    const m = machine();
    const gone = join(m.root, "feedfacecafe");
    mkdirSync(gone);
    writeFileSync(join(gone, "phone"), "https://box.example.ts.net:47555\n");
    writeFileSync(m.files.serve, JSON.stringify({ TCP: { "47555": { HTTPS: true } }, Web: { "box.example.ts.net:47555": { Handlers: { "/": { Proxy: "http://127.0.0.1:47555" } } } } }));
    const r = await m.run("phone");
    expect([r.code, r.changes]).toEqual([0, ["tailscale serve --https=47555 --set-path=/ off", ON]]);
    expect(existsSync(join(gone, "phone"))).toBe(false);
    expect(Object.keys(m.serve().Web)).toEqual([HOST]);
  });

  test("bin/geam never funnels, never resets the serve config, never runs sudo", () => {
    const code = readFileSync(GEAM, "utf8").split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(code).not.toMatch(/tailscale"? (funnel|serve reset|set)\b(?! --operator=\\\$USER)/);
    expect(code).not.toMatch(/^\s*sudo /m);
  });
});
