import { describe, expect, test } from "bun:test";
import { baseFor, changedFiles, defaultBase, fileAt } from "../../src/server/git";
import { makeFixture } from "./helpers";

test("base is the closest main line, not origin/HEAD's (a branch off dev, while main is far behind)", async () => {
  const repo = makeFixture();
  const g = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, ...a]).stdout.toString().trim();
  g("checkout", "-q", "main");
  g("checkout", "-qb", "dev");
  for (const n of ["a", "b", "c"]) {
    Bun.write(`${repo}/${n}.txt`, n);
    g("add", "-A");
    g("commit", "-qm", n);
  }
  const devTip = g("rev-parse", "dev");
  g("checkout", "-qb", "topic");
  Bun.write(`${repo}/t.txt`, "t");
  g("add", "-A");
  g("commit", "-qm", "t");
  expect(await defaultBase(repo)).toBe(devTip);
});

test("a named base means where this branch left it, as on GitHub, not that branch's tip", async () => {
  const repo = makeFixture();
  const g = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, ...a]).stdout.toString().trim();
  const forkPoint = g("merge-base", "feature", "main");
  g("stash", "-u");
  g("checkout", "-q", "main");
  Bun.write(`${repo}/later-on-main.txt`, "x");
  g("add", "-A");
  g("commit", "-qm", "later on main");
  g("checkout", "-q", "feature");
  g("stash", "pop");
  const base = await baseFor(repo, "main");
  expect(base).toBe(forkPoint);
  expect((await changedFiles(repo, base)).map((f) => f.path)).not.toContain("later-on-main.txt");
});

describe("git", () => {
  const repo = makeFixture();

  test("base is the merge-base with main when there is no origin", async () => {
    const base = await defaultBase(repo);
    const main = Bun.spawnSync(["git", "-C", repo, "rev-parse", "main"]).stdout.toString().trim();
    expect(base).toBe(main);
  });

  test("lists committed, uncommitted and untracked changes against the base", async () => {
    const files = await changedFiles(repo, await defaultBase(repo));
    const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(["pkg/extra.py", "pkg/main.py", "pkg/util.py"]);
    expect(byPath["pkg/main.py"].status).toBe("M");
    expect(byPath["pkg/extra.py"].status).toBe("A");
    expect(byPath["pkg/util.py"].additions).toBe(4);
    expect(byPath["pkg/util.py"].deletions).toBe(0);
  });

  test("old side comes from the base, new side from the working tree", async () => {
    const base = await defaultBase(repo);
    expect(await fileAt(repo, base, "pkg/main.py")).toContain('return greet("world")');
    expect(await fileAt(repo, null, "pkg/main.py")).toContain('return shout("world")');
    expect(await fileAt(repo, base, "pkg/extra.py")).toBe("");
  });
});
