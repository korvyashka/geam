// The app icon for the desktop's dock / taskbar: when bin/geam opens a window it puts the icon and the desktop
// entries that name the window into the user's data folder, and `geam uninstall` takes exactly those away.
// Stub commands stand in for the browser, docker and the cache tools; HOME is a fake one.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const GEAM = join(ROOT, "bin/geam");
const ICON = join(ROOT, "src/web/icon");
const SYS_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const SIZES = [16, 32, 48, 64, 128, 192, 256, 512];
const ICONS = [...SIZES.map((s) => `icons/hicolor/${s}x${s}/apps/geam.png`), "icons/hicolor/scalable/apps/geam.svg"];
const ENTRIES = ["applications/geam.desktop", "applications/geam-wayland.desktop"];
const FILES = [...ICONS, ...ENTRIES].sort();
const sourceOf = (f: string) => join(ICON, f.endsWith(".svg") ? "geam.svg" : `geam-${f.match(/(\d+)x/)![1]}.png`);

/** One fake machine: a home, a repo with a running review, and stubs that log what they are asked. */
function machine() {
  const home = mkdtempSync(join(tmpdir(), "geam-dock-"));
  const bins = join(home, "stubs");
  const log = join(home, "log");
  const repo = join(home, "repo");
  mkdirSync(bins);
  Bun.spawnSync(["git", "init", "-q", repo]);
  const top = Bun.spawnSync(["git", "-C", repo, "rev-parse", "--show-toplevel"]).stdout.toString().trim();
  const review = join(home, ".local/state/geam", createHash("sha1").update(top).digest("hex").slice(0, 12));
  mkdirSync(review, { recursive: true });
  writeFileSync(join(review, "token"), "tok");
  const stub = (name: string, body = "") => {
    writeFileSync(join(bins, name), `#!/usr/bin/env bash\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(join(bins, name), 0o755);
  };
  // `docker run … tar` gives the image's icons, as the real image does; image.id is the image's id
  writeFileSync(join(home, "image.id"), "sha256:one\n");
  const image = join(home, "image");
  cpSync(ICON, image, { recursive: true });
  stub(
    "docker",
    `case "$1" in
  ps) case "$*" in *--format*) ;; *) echo 0123456789ab ;; esac ;;
  port) echo 127.0.0.1:47123 ;;
  image) cat "${home}/image.id" ;;
  run) [[ "$*" != *geam-list-* ]] || exit 0; tar -C "${image}" -c . ;;
esac`,
  );
  stub("google-chrome");
  const data = join(home, ".local/share");
  const run = async (args: string[], env: Record<string, string> = {}, script = GEAM) => {
    rmSync(log, { force: true });
    const p = Bun.spawn(["bash", script, ...args], {
      cwd: repo,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: `${bins}:${SYS_PATH}`, HOME: home, ...env },
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { out, err, code };
  };
  /** What the stubs were asked; the browser runs detached, so wait for its line when one is expected. */
  const asked = async (wait = "") => {
    for (let i = 0; i < 100 && wait && !(existsSync(log) && readFileSync(log, "utf8").includes(wait)); i++) await Bun.sleep(20);
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  /** bin/geam as install.sh puts it: one file, with no repo around it. */
  const installed = join(home, ".local/bin/geam");
  mkdirSync(dirname(installed), { recursive: true });
  cpSync(GEAM, installed);
  return { home, data, image, stub, run, asked, installed };
}

const files = (dir: string) =>
  existsSync(dir) ? [...new Bun.Glob("**/*").scanSync({ cwd: dir, dot: true, onlyFiles: true })].sort() : [];
const keys = (file: string) =>
  Object.fromEntries(readFileSync(file, "utf8").trim().split("\n").slice(1).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const stamps = (dir: string) => files(dir).map((f) => [f, statSync(join(dir, f)).ino, statSync(join(dir, f)).mtimeMs]);

function expectIcons(data: string) {
  for (const f of ICONS) expect([f, readFileSync(join(data, f)).equals(readFileSync(sourceOf(f)))]).toEqual([f, true]);
}

describe("opening a window", () => {
  test("puts the icon at every size and the desktop entries in ~/.local/share, and nothing else", async () => {
    const m = machine();
    const r = await m.run(["open"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(files(m.data)).toEqual(FILES);
    expectIcons(m.data);
    for (const f of FILES) expect([f, statSync(join(m.data, f)).mode & 0o777]).toEqual([f, 0o644]);
  });

  test("the entries name the window: geam (X11's class), and the app id Chrome gives it on Wayland", async () => {
    const m = machine();
    await m.run(["open"]);
    const x11 = readFileSync(join(m.data, ENTRIES[0]), "utf8");
    expect(x11.startsWith("[Desktop Entry]\n")).toBe(true);
    const k = keys(join(m.data, ENTRIES[0]));
    // Exec: a click on a pinned icon runs it; it must be a command that exists, or GLib drops the whole entry
    expect(k).toMatchObject({ Type: "Application", Name: "geam", Icon: "geam", StartupWMClass: "geam", NoDisplay: "true", Exec: "true" });
    expect(keys(join(m.data, ENTRIES[1]))).toEqual({ ...k, StartupWMClass: "chrome-127.0.0.1__-Default" });
    // the class the entry names is the one the window is opened with
    expect((await m.asked("google-chrome")).find((l) => l.startsWith("google-chrome"))).toContain("--class=geam");
  });

  test("XDG_DATA_HOME, when set, is where they go", async () => {
    const m = machine();
    const xdg = join(m.home, "my data");
    await m.run(["open"], { XDG_DATA_HOME: xdg });
    expect(files(xdg)).toEqual(FILES);
    expect(files(m.data)).toEqual([]);
  });

  test("a second time writes nothing; a missing or changed file is put back, alone", async () => {
    const m = machine();
    await m.run(["open"]);
    const before = stamps(m.data);
    await m.run(["open"]);
    expect(stamps(m.data)).toEqual(before);
    rmSync(join(m.data, ICONS[3]));
    writeFileSync(join(m.data, ENTRIES[0]), "old");
    await m.run(["open"]);
    expectIcons(m.data);
    expect(keys(join(m.data, ENTRIES[0])).Icon).toBe("geam");
    const same = (s: ReturnType<typeof stamps>) => s.filter(([f]) => f !== ICONS[3] && f !== ENTRIES[0]);
    expect(same(stamps(m.data))).toEqual(same(before));
  });

  test("no window, no files: GEAM_NO_WINDOW=1, or no browser", async () => {
    const m = machine();
    await m.run(["open"], { GEAM_NO_WINDOW: "1" });
    await m.run(["open"], { GEAM_BROWSER: "no-such-browser" });
    expect(files(m.data)).toEqual([]);
  });

  test("a data folder that cannot be written: the window opens all the same, with no noise", async () => {
    const m = machine();
    writeFileSync(join(m.home, "file"), "");
    const r = await m.run(["open"], { XDG_DATA_HOME: join(m.home, "file") });
    expect([r.code, r.err]).toEqual([0, ""]);
    expect((await m.asked("google-chrome")).some((l) => l.startsWith("google-chrome "))).toBe(true);
  });
});

describe("the desktop's caches", () => {
  const CACHES = ["icons/hicolor/icon-theme.cache", "applications/mimeinfo.cache"];
  const tools = (m: ReturnType<typeof machine>, body = "") => ["gtk-update-icon-cache", "update-desktop-database"].forEach((t) => m.stub(t, body));
  const refreshes = async (m: ReturnType<typeof machine>) => (await m.asked("google-chrome")).filter((l) => /^(gtk-|update-)/.test(l));

  test("ones that are there are refreshed, only when something changed", async () => {
    const m = machine();
    tools(m);
    for (const c of CACHES) {
      mkdirSync(dirname(join(m.data, c)), { recursive: true });
      writeFileSync(join(m.data, c), "");
    }
    await m.run(["open"]);
    const r = await refreshes(m);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatch(/^gtk-update-icon-cache .*-t.* \S+\/icons\/hicolor$/);
    expect(r[1]).toMatch(/^update-desktop-database .*\/applications$/);
    await m.run(["open"]);
    expect(await refreshes(m)).toEqual([]);
  });

  // a new icon cache would hide the icons other programs add later without refreshing it
  test("none is made where there was none", async () => {
    const m = machine();
    tools(m);
    await m.run(["open"]);
    expect(await refreshes(m)).toEqual([]);
  });

  test("a tool that fails does not matter", async () => {
    const m = machine();
    tools(m, "echo broken >&2; exit 1");
    for (const c of CACHES) {
      mkdirSync(dirname(join(m.data, c)), { recursive: true });
      writeFileSync(join(m.data, c), "");
    }
    const r = await m.run(["open"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(await refreshes(m)).toHaveLength(2);
  });
});

describe("an installed geam (one file, no repo): the icons come from its image", () => {
  const runs = (l: string[]) => l.filter((x) => x.startsWith("docker run ") && !x.includes("--name geam-list-"));

  test("once; again only for another image or a missing file", async () => {
    const m = machine();
    const r = await m.run(["open"], {}, m.installed);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(files(m.data)).toEqual(FILES);
    expectIcons(m.data);
    const first = runs(await m.asked("google-chrome"));
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("--rm");
    expect(first[0]).toContain("--network none");

    await m.run(["open"], {}, m.installed);
    expect(runs(await m.asked("google-chrome"))).toEqual([]);

    rmSync(join(m.data, ICONS[0]));
    await m.run(["open"], {}, m.installed);
    expect(runs(await m.asked("google-chrome"))).toHaveLength(1);
    expectIcons(m.data);

    writeFileSync(join(m.home, "image.id"), "sha256:two\n");
    writeFileSync(join(m.image, "geam.svg"), "<svg new/>");
    await m.run(["open"], {}, m.installed);
    expect(readFileSync(join(m.data, "icons/hicolor/scalable/apps/geam.svg"), "utf8")).toBe("<svg new/>");
  });

  test("geam pull (install.sh runs it) puts them there before the first window", async () => {
    const m = machine();
    const r = await m.run(["pull"], {}, m.installed);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(files(m.data)).toEqual(FILES);
  });

  test("an image without icons (an older one): no files, no noise, and the window opens", async () => {
    const m = machine();
    rmSync(m.image, { recursive: true });
    const r = await m.run(["open"], {}, m.installed);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(files(m.data)).toEqual([]);
    expect((await m.asked("google-chrome")).some((l) => l.startsWith("google-chrome "))).toBe(true);
  });
});

describe("geam uninstall", () => {
  test("removes exactly these files, whatever the answer about the reviews", async () => {
    const m = machine();
    await m.run(["open"]);
    const theirs = ["applications/other.desktop", "icons/hicolor/48x48/apps/other.png"];
    for (const f of theirs) writeFileSync(join(m.data, f), "theirs");
    const r = await m.run(["uninstall"]);
    expect(r.code).toBe(0);
    expect(files(m.data)).toEqual(theirs);
    expect(r.out).toContain("icon");
  });

  test("nothing to remove: nothing made, nothing said about it", async () => {
    const m = machine();
    const r = await m.run(["uninstall"]);
    expect(r.code).toBe(0);
    expect(existsSync(m.data)).toBe(false);
    expect(r.out).not.toContain("icon");
  });

  test("XDG_DATA_HOME; and an install after it works again", async () => {
    const m = machine();
    const env = { XDG_DATA_HOME: join(m.home, "xdg") };
    await m.run(["open"], env, m.installed);
    cpSync(m.installed, join(m.home, "geam-copy"));
    await m.run(["uninstall"], env, m.installed);
    expect(files(env.XDG_DATA_HOME)).toEqual([]);
    cpSync(join(m.home, "geam-copy"), m.installed);
    await m.run(["open"], env, m.installed);
    expect(files(env.XDG_DATA_HOME)).toEqual(FILES);
  });
});
