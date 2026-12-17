// The release docs (README, CHANGELOG, SECURITY, the media shot list) say what they must, point only at what
// exists, agree with the page's own controls, and carry nothing from one person's machine.
// The gifs themselves stay out of the image (.dockerignore); the recorder's list of what it makes stands in.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
const DOCS = ["README.md", "CHANGELOG.md", "SECURITY.md", "docs/media/README.md"];

/** Relative links and images of a markdown file: [x](target) and ![x](target), anchors and URLs left out. */
const localLinks = (md: string) =>
  [...md.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^(https?:|mailto:|#)/.test(t));

describe("README", () => {
  const readme = read("README.md");

  test("has every section the release plan asks for", () => {
    for (const h of ["Quick start", "How it works", "Keys", "How answers reach Claude", "Privacy", "Security", "Troubleshooting", "Uninstall"])
      expect(readme).toMatch(new RegExp(`^## ${h}`, "m"));
  });

  test("opens with a gif, says Linux only, and gives the plugin commands", () => {
    const first = readme.split("\n").findIndex((l) => l.startsWith("!["));
    const firstHeading = readme.split("\n").findIndex((l) => l.startsWith("## "));
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(firstHeading);
    expect(readme).toContain("Linux only");
    expect(readme).toContain("/plugin marketplace add");
    expect(readme).toContain("/plugin install geam@");
    expect(readme).toContain("review my branch");
    expect(readme).toContain("docs/security.md");
    expect(readme).toContain("geam uninstall");
  });

  // the commands the README gives are the ones install.sh and bin/geam really give
  const geam = read("bin/geam");
  const install = read("install.sh");
  const repo = geam.match(/^GEAM_GITHUB=(\S+)/m)![1];

  test("its install line is install.sh's own, for this repo", () => {
    const line = install.match(/curl -fsSL (\S+) \| sh/)!;
    const url = line[1].replace("<owner>/<repo>", repo);
    expect(url).toStartWith("https://github.com/");
    expect(readme).toContain(`curl -fsSL ${url} | sh`);
    expect(readme).not.toContain("raw.githubusercontent.com");
  });

  test("its /plugin lines are the ones install.sh prints and geam uninstall names", () => {
    const printed = [...install.matchAll(/echo "\s*(\/plugin [^"]+)"/g)].map((m) => m[1].replace("$GEAM_GITHUB", repo).trim());
    const uninstall = geam.slice(geam.indexOf("cmd_uninstall()"));
    const named = [...uninstall.matchAll(/(\/plugin (?:uninstall|marketplace remove) [\w@.-]+)/g)].map((m) => m[1]);
    expect(printed.length).toBe(2);
    expect(named.length).toBe(2);
    for (const c of [...printed, ...named]) expect(readme).toContain(c);
    for (const c of readme.match(/\/plugin [a-z]+(?: [a-z]+)? [\w@/.-]+/g)!) expect([...printed, ...named]).toContain(c);
  });

  test("every geam command it names is one bin/geam has", () => {
    const has = new Set([...geam.matchAll(/^  ([a-z|-]+)\)/gm)].flatMap((m) => m[1].split("|")));
    const named = new Set([...readme.matchAll(/`geam ([a-z]+)/g)].map((m) => m[1]));
    expect(named.size).toBeGreaterThan(5);
    for (const c of named) expect(has).toContain(c);
  });

  test("every key in its keys table is one the page's own ? help lists", () => {
    const help = read("src/web/app.ts").match(/const HELP[\s\S]*?\n\];/)![0];
    const table = readme.slice(readme.indexOf("## Keys"), readme.indexOf("\n## ", readme.indexOf("## Keys") + 1));
    const keys = [...table.matchAll(/<kbd>([^<]+)<\/kbd>/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(8);
    for (const k of keys) expect(help).toContain(`"${k}"`);
  });
});

describe("every doc", () => {
  // the gifs the recorder makes, by the names it gives them
  const recorded = [...read("docs/media/recorder/record.spec.ts").matchAll(/shot\("([a-z0-9-]+)"/g)].map((m) => `${m[1]}.gif`);
  const placeholders = [...read("docs/media/README.md").matchAll(/`([a-z0-9-]+\.(?:gif|mp4))`/g)].map((m) => m[1]);

  test("the recorder makes the page gifs, and the README shows each one", () => {
    const gifs = ["open-diff", "definition", "comment-selection", "thread-answer", "walk-fold", "answering", "since-viewed", "thread-fix"].map((g) => `${g}.gif`);
    expect([...recorded].sort()).toEqual([...gifs].sort());
    for (const g of recorded) expect(read("README.md")).toContain(`](docs/media/${g})`);
  });

  test("docs/media/README.md lists every gif the recorder makes", () => {
    const table = read("docs/media/README.md").split("## Recorded by hand")[0];
    for (const g of recorded) expect(table).toMatch(new RegExp(`^\\| \`${g}\` \\| \\S`, "m"));
  });

  for (const doc of DOCS)
    test(`${doc}: links point at files that exist, or at gifs the recorder makes or the shot list names`, () => {
      const dir = join(root, doc, "..");
      for (const target of localLinks(read(doc))) {
        const name = target.split("/").pop()!;
        if (/\.(gif|mp4)$/.test(name)) expect([...recorded, ...placeholders]).toContain(name);
        else expect(existsSync(join(dir, target.split("#")[0]))).toBe(true);
      }
    });

  for (const doc of DOCS)
    test(`${doc}: nothing from one machine (home folders, worktrees, e-mail addresses)`, () => {
      const text = read(doc);
      expect(text).not.toMatch(/\/home\/[a-z]/);
      expect(text).not.toMatch(/worktrees\//);
      expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
    });
});

// The user docs are the one place besides bin/geam that spells the GitHub repo (an install line must be one you
// can copy); package.test.ts allows them for that. Here they must all say what bin/geam's GEAM_GITHUB says.
const repoOf = () => read("bin/geam").match(/^GEAM_GITHUB=(\S+)/m)![1];
const repoMentions = (text: string) =>
  [...text.matchAll(/(?:github\.com|ghcr\.io)\/([\w.-]+\/[\w-]+)|marketplace add ([\w.-]+\/[\w.-]+)/g)].map((m) => m[1] ?? m[2]);

describe("the repo's address in the docs", () => {
  test("is GEAM_GITHUB everywhere (ghcr.io in lower case), so a rename fails here, naming each place", () => {
    const repo = repoOf().toLowerCase();
    const wrong: string[] = [];
    let seen = 0;
    for (const doc of ["README.md", "CHANGELOG.md", "SECURITY.md"])
      for (const r of repoMentions(read(doc))) {
        seen++;
        if (r.toLowerCase() !== repo) wrong.push(`${doc}: ${r}`);
      }
    expect(seen).toBeGreaterThan(3);
    expect(wrong).toEqual([]);
  });

  test("the check finds an address that is not GEAM_GITHUB", () => {
    expect(repoMentions("see https://github.com/someone/else/issues and ghcr.io/x/y; /plugin marketplace add a/b")).toEqual(["someone/else", "x/y", "a/b"]);
    expect(repoMentions("docs.docker.com/engine/install/")).toEqual([]);
  });
});

describe("CHANGELOG and SECURITY", () => {
  test("CHANGELOG follows Keep a Changelog, with 0.1.0", () => {
    const c = read("CHANGELOG.md");
    expect(c).toContain("keepachangelog.com");
    expect(c).toMatch(/^## \[Unreleased\]/m);
    expect(c).toMatch(/^## \[0\.1\.0\]/m);
    expect(c).toMatch(/^### Added/m);
  });

  test("SECURITY says to report through a private GitHub advisory, not an issue", () => {
    const s = read("SECURITY.md");
    expect(s).toContain("security/advisories/new");
    expect(s).toMatch(/private/i);
    expect(s).toContain("docs/security.md");
  });
});
