// Packaging (release plan steps 6–7): which image `geam` uses (a source checkout builds it, an installed geam
// pulls the release's), install.sh in a fake HOME, `geam uninstall`, scripts/release.sh, and the workflows'
// shape. Stub `docker`, `curl` and `uname` on PATH stand in for the real ones: nothing is pulled or built.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const SYS_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const read = (f: string) => readFileSync(f, "utf8");
const GITHUB = read(join(ROOT, "bin/geam")).match(/^GEAM_GITHUB=(\S+)/m)?.[1] ?? "";
const OWNER = GITHUB.split("/")[0].toLowerCase();
const REGISTRY = `ghcr.io/${OWNER}`;

const tmp = mkdtempSync(join(tmpdir(), "geam-pkg-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const dockerLog = join(tmp, "docker.log");
const curlLog = join(tmp, "curl.log");
const have = join(tmp, "have"); // the images the stub docker has, one per line
const running = join(tmp, "running"); // the containers it runs, one per line
const download = join(tmp, "download"); // what the stub curl serves for any -o download

function bin(name: string, files: Record<string, string>): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  for (const [f, body] of Object.entries(files)) {
    writeFileSync(join(dir, f), body);
    chmodSync(join(dir, f), 0o755);
  }
  return dir;
}
const dockerBin = bin("docker-bin", {
  docker: `#!/usr/bin/env bash
echo "$*" >> "${dockerLog}"
case "$1" in
  image) [ "$2" = inspect ] && { grep -qxF "$3" "${have}" 2>/dev/null; exit; } ;;
  images) cat "${have}" 2>/dev/null; exit 0 ;;
  ps) case "$*" in *--format*) cat "${running}" 2>/dev/null ;; esac; exit 0 ;;
  port) echo 127.0.0.1:47123 ;;
esac
exit 0
`,
});
const curlBin = bin("curl-bin", {
  curl: `#!/usr/bin/env bash
out=""; url=""
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; http*) url=$1 ;; esac; shift; done
case $out in ""|/dev/null) exit 0 ;; esac   # geam start waiting for its server: ready at once
echo "$url" >> "${curlLog}"
[ -f "${download}" ] || { echo "curl: (22) The requested URL returned error: 404" >&2; exit 22; }
cp "${download}" "$out"
`,
});
const macBin = bin("mac-bin", { uname: "#!/bin/sh\necho Darwin\n" });

const lines = (f: string) => (existsSync(f) ? read(f).trim().split("\n").filter(Boolean) : []);
const dockerCalls = () => lines(dockerLog);

async function run(cmd: string[], opts: { env?: Record<string, string>; cwd?: string; stdin?: string; path?: string } = {}) {
  const p = Bun.spawn(cmd, {
    cwd: opts.cwd ?? tmp,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: opts.path ?? `${dockerBin}:${curlBin}:${SYS_PATH}`, HOME: home, ...opts.env },
  });
  p.stdin.write(opts.stdin ?? "");
  p.stdin.end();
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

/** A copy of the project files a release touches, so bump and assets can run without changing this one. */
function releaseTree(): string {
  const dir = mkdtempSync(join(tmp, "tree-"));
  for (const f of ["bin/geam", "install.sh", "scripts/release.sh", ".claude-plugin/plugin.json", "CHANGELOG.md"])
    cpSync(join(ROOT, f), join(dir, f), { recursive: true });
  return dir;
}
const release = (tree: string, ...args: string[]) => run(["bash", join(tree, "scripts/release.sh"), ...args]);

/** The two files a release attaches, for VERSION: made by the real scripts/release.sh. */
async function assets(version: string): Promise<string> {
  const tree = releaseTree();
  expect((await release(tree, "bump", version)).code).toBe(0);
  const out = join(tree, "out");
  const r = await release(tree, "assets", version, out);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return out;
}

let home = "";
const repo = join(tmp, "repo");
mkdirSync(repo);
Bun.spawnSync(["git", "init", "-q", repo]);

beforeEach(() => {
  home = mkdtempSync(join(tmp, "home-"));
  for (const f of [dockerLog, curlLog, have, running, download]) rmSync(f, { force: true });
});

/** A source checkout of geam: its bin/geam beside a Dockerfile and a .git. */
function checkout(): string {
  const dir = mkdtempSync(join(tmp, "checkout-"));
  cpSync(join(ROOT, "bin/geam"), join(dir, "bin/geam"));
  cpSync(join(ROOT, "Dockerfile"), join(dir, "Dockerfile"));
  cpSync(join(ROOT, "docker"), join(dir, "docker"), { recursive: true });
  mkdirSync(join(dir, ".git"));
  return join(dir, "bin/geam");
}

/** geam as install.sh leaves it: the release's file alone in ~/.local/bin. */
async function installed(version = "0.3.1"): Promise<string> {
  const out = await assets(version);
  const dir = join(home, ".local/bin");
  mkdirSync(dir, { recursive: true });
  cpSync(join(out, "geam"), join(dir, "geam"));
  chmodSync(join(dir, "geam"), 0o755);
  return join(dir, "geam");
}

const start = (geam: string, env: Record<string, string> = {}) =>
  run(["bash", geam, "start"], { cwd: repo, env: { XDG_STATE_HOME: join(home, ".local/state"), GEAM_NO_WINDOW: "1", ...env } });
const runImage = () => dockerCalls().find((c) => c.startsWith("run "))?.split(" ").at(-1);

describe("which image geam uses", () => {
  test("from a source checkout it builds geam:latest from the checkout, and never pulls", async () => {
    const geam = checkout();
    const r = await start(geam);
    expect(r.code).toBe(0);
    const calls = dockerCalls();
    expect(calls.some((c) => c.startsWith("build ") && c.includes("--target app -t geam:latest"))).toBe(true);
    expect(calls.some((c) => c.startsWith("pull "))).toBe(false);
    expect(runImage()).toBe("geam:latest");
  });

  test("installed, it pulls the image of its own version from the registry, and never builds", async () => {
    const geam = await installed("0.3.1");
    const r = await start(geam);
    expect(r.code).toBe(0);
    const calls = dockerCalls();
    expect(calls).toContain(`pull ${REGISTRY}/geam:0.3.1`);
    expect(calls.some((c) => c.startsWith("build "))).toBe(false);
    expect(runImage()).toBe(`${REGISTRY}/geam:0.3.1`);
  });

  test("installed, with the image already there: no pull", async () => {
    const geam = await installed("0.3.1");
    writeFileSync(have, `${REGISTRY}/geam:0.3.1\n`);
    await start(geam);
    expect(dockerCalls().some((c) => c.startsWith("pull "))).toBe(false);
    expect(runImage()).toBe(`${REGISTRY}/geam:0.3.1`);
  });

  test("a copy with no checkout around it and no release version takes :latest", async () => {
    const dir = join(home, "plain");
    mkdirSync(dir);
    cpSync(join(ROOT, "bin/geam"), join(dir, "geam"));
    writeFileSync(join(dir, "geam"), read(join(dir, "geam")).replace(/^GEAM_VERSION=\S+/m, "GEAM_VERSION=dev"));
    await start(join(dir, "geam"));
    expect(dockerCalls()).toContain(`pull ${REGISTRY}/geam:latest`);
  });

  test("GEAM_IMAGE wins, installed or not", async () => {
    await start(await installed(), { GEAM_IMAGE: "mine:1" });
    expect(dockerCalls()).toContain("pull mine:1");
    expect(runImage()).toBe("mine:1");
    rmSync(dockerLog);
    await start(checkout(), { GEAM_IMAGE: "mine:2" });
    expect(dockerCalls().some((c) => c.includes("--target app -t mine:2"))).toBe(true);
    expect(runImage()).toBe("mine:2");
  });

  test("geam build needs a checkout; installed it says to use geam pull and builds nothing", async () => {
    const r = await run(["bash", await installed(), "build"]);
    expect(r.code).not.toBe(0);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("geam pull");
    expect(dockerCalls().some((c) => c.startsWith("build "))).toBe(false);
  });

  test("geam pull: installed it pulls its image; from a checkout it says to build", async () => {
    let r = await run(["bash", await installed("0.3.1"), "pull"]);
    expect(r.code).toBe(0);
    // the one image, and nothing else fetched: what follows reads the window's icon out of it
    expect(dockerCalls()[0]).toBe(`pull ${REGISTRY}/geam:0.3.1`);
    expect(dockerCalls().filter((c) => c.startsWith("pull "))).toHaveLength(1);
    r = await run(["bash", checkout(), "pull"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("geam build");
  });

  test("geam version says which version, installed or a checkout, and the image", async () => {
    let r = await run(["bash", await installed("0.3.1"), "version"]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(`geam 0.3.1 (installed; image ${REGISTRY}/geam:0.3.1)`);
    const co = checkout();
    r = await run(["bash", co, "version"]);
    expect(r.out).toContain("source checkout");
    expect(r.out).toContain("image geam:latest");
  });

  describe("--in-herdr: the terminal-browser image", () => {
    const sock = join(tmp, "h.sock");
    const server = createServer().listen(sock);
    afterAll(() => server.close());
    const herdr = bin("herdr-bin", { herdr: `#!/bin/sh\n[ "$2" = split ] && echo '{"pane":{"pane_id":"p9"}}'\nexit 0\n` });
    const env = { GEAM_IMAGE: "x", HERDR_PANE_ID: "p1", HERDR_SOCKET_PATH: sock, HERDR_BIN_PATH: join(herdr, "herdr") };

    test("installed: pulled from the registry, in the same version", async () => {
      writeFileSync(have, "x\n");
      const geam = await installed("0.3.1");
      const r = await run(["bash", geam, "start", "--in-herdr"], { cwd: repo, env: { XDG_STATE_HOME: join(home, ".local/state"), ...env } });
      expect(r.code).toBe(0);
      expect(dockerCalls()).toContain(`pull ${REGISTRY}/geam-tb:0.3.1`);
    });

    test("from a checkout: built, as before", async () => {
      writeFileSync(have, "x\n");
      const r = await run(["bash", checkout(), "start", "--in-herdr"], { cwd: repo, env: { XDG_STATE_HOME: join(home, ".local/state"), ...env } });
      expect(r.code).toBe(0);
      expect(dockerCalls().some((c) => c.startsWith("build ") && c.includes("-t geam-tb:latest"))).toBe(true);
    });
  });
});

describe("install.sh", () => {
  const bindir = () => join(home, ".local/bin");
  async function released(version = "0.3.1") {
    const out = await assets(version);
    cpSync(join(out, "geam"), download);
    return join(out, "install.sh");
  }

  test("the release's install.sh: geam in ~/.local/bin, its image pulled, the two /plugin commands printed", async () => {
    const r = await run(["sh", await released("0.3.1")]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const geam = join(bindir(), "geam");
    expect(lstatSync(geam).mode & 0o111).toBeTruthy();
    expect(read(geam)).toMatch(/^GEAM_VERSION=0\.3\.1$/m);
    expect(lines(curlLog)).toEqual([`https://github.com/${GITHUB}/releases/download/v0.3.1/geam`]);
    // the one image, and nothing else fetched: what follows reads the window's icon out of it
    expect(dockerCalls()[0]).toBe(`pull ${REGISTRY}/geam:0.3.1`);
    expect(dockerCalls().filter((c) => c.startsWith("pull "))).toHaveLength(1);
    expect(r.out).toContain(`/plugin marketplace add ${GITHUB}\n`);
    expect(r.out).toContain("/plugin install geam@geam\n");
    expect(r.out.indexOf("/plugin marketplace add")).toBeLessThan(r.out.indexOf("/plugin install"));
  });

  test("curl | sh: it runs from stdin", async () => {
    const script = read(await released());
    const r = await run(["sh"], { stdin: script });
    expect(r.code).toBe(0);
    expect(existsSync(join(bindir(), "geam"))).toBe(true);
  });

  test("says how to put ~/.local/bin on PATH only when it is not there", async () => {
    const sh = await released();
    let r = await run(["sh", sh]);
    expect(r.out).toContain(`${bindir()} is not on your PATH`);
    r = await run(["sh", sh], { path: `${bindir()}:${dockerBin}:${curlBin}:${SYS_PATH}` });
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("not on your PATH");
  });

  test("a second run replaces the command (an upgrade)", async () => {
    await run(["sh", await released("0.3.1")]);
    const r = await run(["sh", await released("0.4.0")]);
    expect(r.code).toBe(0);
    expect(read(join(bindir(), "geam"))).toMatch(/^GEAM_VERSION=0\.4\.0$/m);
    expect(dockerCalls()).toContain(`pull ${REGISTRY}/geam:0.4.0`);
  });

  test("no docker: one clear line, nothing installed", async () => {
    const r = await run(["sh", await released()], { path: `${curlBin}:${SYS_PATH}` });
    expect(r.code).not.toBe(0);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("Docker");
    expect(existsSync(bindir())).toBe(false);
  });

  test("not Linux: refused, nothing installed", async () => {
    const r = await run(["sh", await released()], { path: `${macBin}:${dockerBin}:${curlBin}:${SYS_PATH}` });
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("Linux");
    expect(existsSync(bindir())).toBe(false);
  });

  test("a download that fails leaves nothing behind", async () => {
    const sh = await released();
    rmSync(download);
    const r = await run(["sh", sh]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("could not download");
    expect(existsSync(bindir()) ? Bun.spawnSync(["ls", "-A", bindir()]).stdout.toString() : "").toBe("");
  });

  test("a download that is not geam is refused", async () => {
    const sh = await released();
    writeFileSync(download, "<html>Not Found</html>\n");
    const r = await run(["sh", sh]);
    expect(r.code).not.toBe(0);
    expect(existsSync(join(bindir(), "geam"))).toBe(false);
  });

  test("the copy in the repo knows no repo: it says to use the release's, unless GEAM_GITHUB names one", async () => {
    let r = await run(["sh", join(ROOT, "install.sh")]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("GEAM_GITHUB");
    cpSync(join(await assets("0.3.1"), "geam"), download);
    r = await run(["sh", join(ROOT, "install.sh")], { env: { GEAM_GITHUB: "someone/geam" } });
    expect(r.code).toBe(0);
    expect(lines(curlLog)).toEqual(["https://github.com/someone/geam/releases/latest/download/geam"]);
  });

  test("GEAM_BIN_DIR picks another folder", async () => {
    const r = await run(["sh", await released()], { env: { GEAM_BIN_DIR: join(home, "tools") } });
    expect(r.code).toBe(0);
    expect(existsSync(join(home, "tools/geam"))).toBe(true);
  });
});

describe("geam uninstall", () => {
  const state = () => join(home, ".local/state/geam");
  async function setup() {
    const geam = await installed("0.3.1");
    mkdirSync(join(state(), "abc123"), { recursive: true });
    writeFileSync(join(state(), "abc123/threads.json"), "[]");
    writeFileSync(running, "geam-abc123\ngeam-abc123-tb\n");
    writeFileSync(have, [`${REGISTRY}/geam:0.3.1`, `${REGISTRY}/geam:0.2.0`, `${REGISTRY}/geam-tb:0.3.1`, "geam:latest", "geam-tb:latest", "postgres:16", "geamish:1"].join("\n") + "\n");
    return geam;
  }
  const uninstall = (geam: string, stdin: string) => run(["bash", geam, "uninstall"], { stdin, env: { XDG_STATE_HOME: join(home, ".local/state") } });

  test("stops the reviews, removes geam's images and the command; asked, keeps the state", async () => {
    const geam = await setup();
    const r = await uninstall(geam, "n\n");
    expect(r.code).toBe(0);
    const calls = dockerCalls();
    const stop = calls.findIndex((c) => c.startsWith("stop ") && c.includes("geam-abc123") && c.includes("geam-abc123-tb"));
    const rmi = calls.findIndex((c) => c.startsWith("rmi "));
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(rmi).toBeGreaterThan(stop); // a running review holds its image
    const removed = calls[rmi].split(" ").slice(1);
    expect(removed.sort()).toEqual([`${REGISTRY}/geam-tb:0.3.1`, `${REGISTRY}/geam:0.2.0`, `${REGISTRY}/geam:0.3.1`, "geam-tb:latest", "geam:latest"].sort());
    expect(existsSync(geam)).toBe(false);
    expect(r.out).toContain(state()); // it asked about this folder
    expect(existsSync(join(state(), "abc123/threads.json"))).toBe(true);
    expect(r.out).toContain("/plugin uninstall geam@geam");
  });

  test("answered yes, the state goes too", async () => {
    const r = await uninstall(await setup(), "y\n");
    expect(r.code).toBe(0);
    expect(existsSync(state())).toBe(false);
  });

  test("no answer at all (nothing on stdin) keeps the state", async () => {
    const r = await uninstall(await setup(), "");
    expect(r.code).toBe(0);
    expect(existsSync(state())).toBe(true);
  });

  test("from a checkout: the link in ~/.local/bin goes, the checkout stays", async () => {
    const geam = checkout();
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    symlinkSync(geam, join(home, ".local/bin/geam"));
    const r = await uninstall(geam, "n\n");
    expect(r.code).toBe(0);
    expect(existsSync(join(home, ".local/bin/geam"))).toBe(false);
    expect(existsSync(geam)).toBe(true);
  });
});

describe("scripts/release.sh", () => {
  test("vars: the repo and the image names, from bin/geam's one variable", async () => {
    const r = await release(ROOT, "vars");
    expect(r.code).toBe(0);
    expect(r.out).toBe(`github=${GITHUB}\nimage=${REGISTRY}/geam\ntb_image=${REGISTRY}/geam-tb\n`);
  });

  test("bump: the plugin's version and bin/geam's", async () => {
    const tree = releaseTree();
    const r = await release(tree, "bump", "1.2.3");
    expect(r.code).toBe(0);
    expect(JSON.parse(read(join(tree, ".claude-plugin/plugin.json"))).version).toBe("1.2.3");
    expect(read(join(tree, "bin/geam"))).toMatch(/^GEAM_VERSION=1\.2\.3$/m);
    // again, over a version already there
    expect((await release(tree, "bump", "1.2.4")).code).toBe(0);
    expect(JSON.parse(read(join(tree, ".claude-plugin/plugin.json"))).version).toBe("1.2.4");
    // the rest of plugin.json is kept
    const before = JSON.parse(read(join(ROOT, ".claude-plugin/plugin.json")));
    expect({ ...JSON.parse(read(join(tree, ".claude-plugin/plugin.json"))), version: undefined }).toEqual({ ...before, version: undefined });
  });

  test("a version that is not X.Y.Z (or X.Y.Z-pre) is refused and changes nothing", async () => {
    const tree = releaseTree();
    for (const v of ["v1.2.3", "1.2", "1.2.3; rm -rf /", "", "1.2.3\n4"]) {
      const r = await release(tree, "bump", v);
      expect(r.code).not.toBe(0);
    }
    expect(read(join(tree, "bin/geam"))).toBe(read(join(ROOT, "bin/geam")));
    expect(read(join(tree, ".claude-plugin/plugin.json"))).toBe(read(join(ROOT, ".claude-plugin/plugin.json")));
    expect((await release(tree, "bump", "1.0.0-rc.1")).code).toBe(0);
  });

  test("notes: the version's own section of CHANGELOG.md, and nothing past it", async () => {
    const tree = releaseTree();
    writeFileSync(
      join(tree, "CHANGELOG.md"),
      "# Changelog\n\n## Unreleased\n\n- soon\n\n## 0.2.0 — 2026-12-20\n\n- Two\n- More\n\n## [0.1.0] - 2026-12-18\n\n- One\n",
    );
    let r = await release(tree, "notes", "0.2.0");
    expect(r.code).toBe(0);
    expect(r.out).toBe("- Two\n- More\n");
    r = await release(tree, "notes", "0.1.0");
    expect(r.out).toBe("- One\n");
    r = await release(tree, "notes", "0.3.0");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("## 0.3.0");
    // check: the same rule, before anything is built
    expect((await release(tree, "check", "0.2.0")).code).toBe(0);
    expect((await release(tree, "check", "0.3.0")).code).not.toBe(0);
    expect((await release(tree, "check", "0.2")).code).not.toBe(0);
  });

  test("assets: install.sh knowing the repo and version, and geam; only after bump", async () => {
    const tree = releaseTree();
    let r = await release(tree, "assets", "0.5.0", join(tree, "out"));
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("bump");
    const out = await assets("0.5.0");
    const sh = read(join(out, "install.sh"));
    expect(sh).toContain(`GEAM_GITHUB=\${GEAM_GITHUB:-${GITHUB}}`);
    expect(sh).toContain("GEAM_VERSION=${GEAM_VERSION:-0.5.0}");
    expect(read(join(out, "geam"))).toMatch(/^GEAM_VERSION=0\.5\.0$/m);
  });
});

describe("the owner/repo is written once", () => {
  // Besides bin/geam, only the user docs spell it: an install line has to be one you can copy. docs.test.ts
  // holds every mention there to GEAM_GITHUB, so a rename still fails a test, naming each place.
  const USER_DOCS = new Set(["README.md", "CHANGELOG.md", "SECURITY.md"]);
  test("bin/geam's GEAM_GITHUB is the only place in the project (the user docs aside)", async () => {
    expect(GITHUB).toMatch(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
    const files = [...new Bun.Glob("**/*").scanSync({ cwd: ROOT, dot: true })].filter(
      (f) => !/^(node_modules|dist|test-results|\.git)\//.test(f) && !f.includes("/node_modules/") && f !== ".git",
    );
    const hits: string[] = [];
    for (const f of files) {
      const text = await Bun.file(join(ROOT, f)).text();
      text.split("\n").forEach((l, i) => l.toLowerCase().includes(GITHUB.toLowerCase()) && hits.push(`${f}:${i + 1}`));
    }
    const code = hits.filter((h) => !USER_DOCS.has(h.split(":")[0]));
    expect(code).toHaveLength(1);
    expect(code[0]).toMatch(/^bin\/geam:\d+$/);
  });
});

describe("the workflows: on demand only", () => {
  const wf = (f: string) => Bun.YAML.parse(read(join(ROOT, ".github/workflows", f))) as any;

  test("no workflow runs on push, pull request, schedule or anything but a button (or another workflow)", () => {
    const all = [...new Bun.Glob("*.{yml,yaml}").scanSync({ cwd: join(ROOT, ".github/workflows") })];
    expect(all.sort()).toEqual(["release.yml", "test.yml"]);
    for (const f of all) for (const on of Object.keys(wf(f).on)) expect(["workflow_dispatch", "workflow_call"]).toContain(on);
  });

  test("test: type check, unit and browser tests in Docker, as locally, and the containers always removed", () => {
    const steps = JSON.stringify(wf("test.yml").jobs);
    expect(steps).toContain("docker compose run --rm unit");
    expect(steps).toContain("docker compose run --rm e2e");
    expect(steps).toContain("docker compose down -v");
  });

  test("release: asks for a version, runs the tests first, then multi-arch images and the Release", () => {
    const r = wf("release.yml");
    expect(r.on.workflow_dispatch.inputs.version.required).toBe(true);
    expect(r.jobs.test.uses).toBe("./.github/workflows/test.yml");
    const jobs = Object.entries(r.jobs).filter(([k]) => k !== "test") as [string, any][];
    for (const [, j] of jobs) expect([j.needs].flat()).toContain("test");
    const text = JSON.stringify(r.jobs);
    expect(text).toContain("linux/amd64,linux/arm64");
    for (const step of ["release.sh check", "release.sh bump", "release.sh notes", "release.sh assets", "gh release create"]) expect(text).toContain(step);
  });
});
