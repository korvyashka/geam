// bin/geam on any Linux: which browser opens the window, and which network builds use. Stub commands on
// PATH stand in for the browsers and for `docker`; the test image has no real browser.
import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const GEAM = join(ROOT, "bin/geam");
const SYS_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const BROWSERS = ["google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"];

const tmp = mkdtempSync(join(tmpdir(), "geam-portable-"));
const xdg = join(tmp, "state");
const stateRoot = join(xdg, "geam");
const dockerBin = join(tmp, "docker-bin");
const dockerLog = join(tmp, "docker.log");
const browserLog = join(tmp, "browser.log");
const repo = join(tmp, "repo");

mkdirSync(dockerBin);
writeFileSync(
  join(dockerBin, "docker"),
  `#!/usr/bin/env bash
echo "$*" >> "${dockerLog}"
case "$1" in
  ps) echo 0123456789ab ;;   # every review is running
  port) echo 127.0.0.1:47123 ;;
esac
exit 0
`,
);
chmodSync(join(dockerBin, "docker"), 0o755);

/** A folder holding a stub for each named command: it logs its name and arguments. */
function stubs(...names: string[]): string {
  const dir = mkdtempSync(join(tmp, "bin-"));
  for (const n of names) {
    writeFileSync(join(dir, n), `#!/bin/sh\necho "${n} $*" >> "${browserLog}"\n`);
    chmodSync(join(dir, n), 0o755);
  }
  return dir;
}

async function geam(args: string[], env: Record<string, string> = {}, bins = stubs(), script = GEAM) {
  rmSync(browserLog, { force: true });
  rmSync(dockerLog, { force: true });
  const p = Bun.spawn(["bash", script, ...args], {
    cwd: repo,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: `${bins}:${dockerBin}:${SYS_PATH}`, HOME: tmp, XDG_STATE_HOME: xdg, ...env },
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

/** The browser runs detached: wait for its line. */
async function launched(): Promise<string> {
  for (let i = 0; i < 100 && !existsSync(browserLog); i++) await Bun.sleep(20);
  await Bun.sleep(20);
  return existsSync(browserLog) ? readFileSync(browserLog, "utf8").trim() : "";
}

let url = "";
beforeAll(() => {
  // no real browser hides behind the stubs
  for (const b of BROWSERS) expect(Bun.which(b, { PATH: SYS_PATH })).toBeNull();
  mkdirSync(repo);
  Bun.spawnSync(["git", "init", "-q", repo]);
  const top = Bun.spawnSync(["git", "-C", repo, "rev-parse", "--show-toplevel"]).stdout.toString().trim();
  const key = createHash("sha1").update(top).digest("hex").slice(0, 12);
  mkdirSync(join(stateRoot, key), { recursive: true });
  writeFileSync(join(stateRoot, key, "token"), "tok");
  url = "http://127.0.0.1:47123/?t=tok";
});

describe("geam open: the window", () => {
  test("Google Chrome first, in its own profile, as an app window", async () => {
    const r = await geam(["open"], {}, stubs(...BROWSERS));
    expect(r.code).toBe(0);
    const line = await launched();
    expect(line.startsWith("google-chrome ")).toBe(true);
    expect(line).toContain(`--app=${url}`);
    expect(line).toContain(`--user-data-dir=${stateRoot}/chrome`);
  });

  test("the first one found wins, in the order google-chrome, chromium, chromium-browser, microsoft-edge, brave-browser", async () => {
    for (let i = 1; i < BROWSERS.length; i++) {
      await geam(["open"], {}, stubs(...BROWSERS.slice(i)));
      const line = await launched();
      expect(line.split(" ")[0]).toBe(BROWSERS[i]);
      expect(line).toContain(`--app=${url}`);
      // each browser its own profile folder: one browser's profile can confuse another
      expect(line).toContain(`--user-data-dir=${stateRoot}/${BROWSERS[i]}`);
    }
  });

  test("GEAM_BROWSER overrides the search", async () => {
    await geam(["open"], { GEAM_BROWSER: "my-browser" }, stubs("my-browser", "google-chrome", "chromium"));
    const line = await launched();
    expect(line.split(" ")[0]).toBe("my-browser");
    expect(line).toContain(`--app=${url}`);
  });

  test("GEAM_BROWSER naming a missing command: one clear line, nothing opened", async () => {
    const r = await geam(["open"], { GEAM_BROWSER: "no-such-browser" }, stubs("google-chrome"));
    expect(r.code).not.toBe(0);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("no-such-browser");
    expect(await launched()).toBe("");
  });

  test("no browser at all: one clear line that says what to do", async () => {
    const r = await geam(["open"]);
    expect(r.code).not.toBe(0);
    const lines = r.err.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^geam: no browser found/);
    expect(lines[0]).toContain("GEAM_BROWSER");
    expect(lines[0]).toContain(url);
    expect(await launched()).toBe("");
  });

  test("GEAM_NO_WINDOW=1 opens nothing and says nothing", async () => {
    const r = await geam(["open"], { GEAM_NO_WINDOW: "1" }, stubs(...BROWSERS));
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(await launched()).toBe("");
  });
});

describe("geam build: the network", () => {
  const builds = () => readFileSync(dockerLog, "utf8").trim().split("\n").filter((l) => l.startsWith("build "));
  // geam builds only from a source checkout (its bin/geam beside a Dockerfile and a .git); the test image has
  // no .git, so make one
  const checkout = join(tmp, "checkout");
  mkdirSync(join(checkout, ".git"), { recursive: true });
  mkdirSync(join(checkout, "bin"));
  writeFileSync(join(checkout, "Dockerfile"), readFileSync(join(ROOT, "Dockerfile")));
  writeFileSync(join(checkout, "bin/geam"), readFileSync(GEAM));
  const build = (env: Record<string, string> = {}) => geam(["build"], env, stubs(), join(checkout, "bin/geam"));

  test("Docker's own network by default", async () => {
    const r = await build();
    expect(r.code).toBe(0);
    expect(builds()).toHaveLength(2);
    for (const b of builds()) expect(b).not.toContain("--network");
  });

  test("GEAM_BUILD_NETWORK=host builds on the host network", async () => {
    await build({ GEAM_BUILD_NETWORK: "host" });
    expect(builds()).toHaveLength(2);
    for (const b of builds()) expect(b).toContain("--network host");
  });
});

describe("nothing of one machine's network setup in the project", () => {
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

  test("no resolver of its own: builds use the one Docker gives them", () => {
    expect(existsSync(join(ROOT, "docker/resolv.conf"))).toBe(false);
    for (const f of ["Dockerfile", "docker/terminal-browser.Dockerfile"]) expect(read(f)).not.toContain("resolv.conf");
  });

  test("compose: no fixed host network or DNS server; GEAM_BUILD_NETWORK chooses", () => {
    const c = read("compose.yaml");
    expect(c).not.toMatch(/\bnetwork(_mode)?:\s*["']?host\b/);
    expect(c).not.toMatch(/^\s*dns:/m);
    expect(c).toContain("${GEAM_BUILD_NETWORK:-");
  });

  test("bin/geam builds on no fixed network", () => {
    for (const l of read("bin/geam").split("\n")) if (/docker build/.test(l)) expect(l).not.toContain("--network host");
  });
});
