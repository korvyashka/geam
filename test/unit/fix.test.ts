import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changesSince, FixTracker, lineDiff, takeSnapshot } from "../../src/server/fix";
import { defaultBase } from "../../src/server/git";
import { makeFixture } from "./helpers";

const lines = (n: number, f = (i: number) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join("\n") + "\n";

describe("lineDiff", () => {
  test("nothing changed: no hunks", () => {
    expect(lineDiff("a\nb\n", "a\nb\n")).toEqual([]);
  });

  test("one line changed: a hunk with the lines around it, numbered on both sides", () => {
    const before = lines(10);
    const after = before.replace("line 5\n", "LINE FIVE\n");
    const h = lineDiff(before, after, 2);
    expect(h).toEqual([
      { oldStart: 3, newStart: 3, at: 5, lines: [" line 3", " line 4", "-line 5", "+LINE FIVE", " line 6", " line 7"] },
    ]);
  });

  test("changes far apart are separate hunks; close ones merge", () => {
    const before = lines(40);
    const after = before.replace("line 2\n", "two\n").replace("line 5\n", "five\n").replace("line 30\n", "thirty\n");
    const h = lineDiff(before, after, 2);
    expect(h.length).toBe(2);
    expect(h[0].lines.filter((l) => l[0] !== " ")).toEqual(["-line 2", "+two", "-line 5", "+five"]);
    expect(h[1]).toMatchObject({ oldStart: 28, newStart: 28, at: 30 });
  });

  test("lines added and removed: the new side's numbers follow", () => {
    const before = lines(8);
    const after = "line 1\nline 2\nnew a\nnew b\nline 3\nline 4\nline 5\nline 7\nline 8\n";
    const h = lineDiff(before, after, 1);
    expect(h[0]).toEqual({ oldStart: 2, newStart: 2, at: 3, lines: [" line 2", "+new a", "+new b", " line 3"] });
    // a deletion points at the line just above where the lines were
    expect(h[1]).toEqual({ oldStart: 5, newStart: 7, at: 7, lines: [" line 5", "-line 6", " line 7"] });
  });

  test("a new file and a deleted one", () => {
    expect(lineDiff("", "a\nb\n")).toEqual([{ oldStart: 0, newStart: 1, at: 1, lines: ["+a", "+b"] }]);
    expect(lineDiff("a\nb\n", "")).toEqual([{ oldStart: 1, newStart: 0, at: 0, lines: ["-a", "-b"] }]);
  });
});

function git(repo: string, ...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", repo, ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

describe("snapshot and compare", () => {
  test("only what changed since the snapshot: edits, new files, deleted files; earlier changes left out", async () => {
    const repo = makeFixture();
    const base = await defaultBase(repo);
    const snap = await takeSnapshot(repo, base, ["pkg/config.py"]);
    // the branch's changed files (vs the base) and the thread's own file, nothing else
    expect(Object.keys(snap.files).sort()).toEqual(["pkg/config.py", "pkg/extra.py", "pkg/main.py", "pkg/util.py"]);
    expect(await changesSince(repo, snap)).toEqual([]);

    // Claude answers: changes a file that was unchanged, one already changed, adds one, deletes one
    writeFileSync(join(repo, "pkg/config.py"), '# a file the branch does not change; greet lives in util\nNAME = "moon"\n');
    writeFileSync(join(repo, "pkg/util.py"), (await Bun.file(join(repo, "pkg/util.py")).text()).replace('"o/"', '"\\\\o/"'));
    writeFileSync(join(repo, "pkg/new.py"), "X = 1\n");
    rmSync(join(repo, "pkg/extra.py"));
    const fix = await changesSince(repo, snap);
    expect(fix.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ["pkg/config.py", "M", 1, 1],
      ["pkg/extra.py", "D", 0, 3],
      ["pkg/new.py", "A", 1, 0],
      ["pkg/util.py", "M", 1, 1],
    ]);
    const cfg = fix.find((f) => f.path === "pkg/config.py")!;
    expect(cfg.hunks[0].lines).toContain('+NAME = "moon"');
    expect(cfg.hunks[0].at).toBe(2);
  });

  test("a commit in between changes nothing; a file put back as it was is not a change", async () => {
    const repo = makeFixture();
    const base = await defaultBase(repo);
    const before = await Bun.file(join(repo, "pkg/main.py")).text();
    const snap = await takeSnapshot(repo, base, []);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "wip");
    expect(await changesSince(repo, snap)).toEqual([]);
    writeFileSync(join(repo, "pkg/main.py"), "changed\n");
    writeFileSync(join(repo, "pkg/main.py"), before);
    expect(await changesSince(repo, snap)).toEqual([]);
  });

  test("a binary or very large file is listed without its lines", async () => {
    const repo = makeFixture();
    const base = await defaultBase(repo);
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    const snap = await takeSnapshot(repo, base, []);
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2, 4]));
    writeFileSync(join(repo, "big.txt"), "x".repeat(600_000));
    const fix = await changesSince(repo, snap);
    expect(fix.map((f) => [f.path, f.status, f.hunks.length, f.skipped])).toEqual([
      ["big.txt", "A", 0, "large"],
      ["blob.bin", "M", 0, "binary"],
    ]);
  });
});

describe("FixTracker", () => {
  const setup = async () => {
    const repo = makeFixture();
    const base = await defaultBase(repo);
    const state = mkdtempSync(join(tmpdir(), "geam-fix-"));
    return { repo, base, state, file: join(state, "fixes.json"), tracker: new FixTracker(repo, join(state, "fixes.json")) };
  };

  test("the reply to a question gets the files changed since it was asked; a thread never asked gets nothing", async () => {
    const { repo, base, tracker } = await setup();
    await tracker.asked(["T1"], base, ["pkg/config.py"]);
    writeFileSync(join(repo, "pkg/config.py"), "NAME = 1\n");
    const fix = await tracker.answered("T1");
    expect(fix?.files.map((f) => f.path)).toEqual(["pkg/config.py"]);
    expect(fix?.together).toEqual([]);
    expect(await tracker.answered("T9")).toBeNull();
  });

  test("an answer that changed no code gets nothing", async () => {
    const { base, tracker } = await setup();
    await tracker.asked(["T1"], base, []);
    expect(await tracker.answered("T1")).toBeNull();
  });

  test("threads sent together share the change and say so; one asked later does not reach back", async () => {
    const { repo, base, tracker } = await setup();
    await tracker.asked(["T1", "T2"], base, []);
    writeFileSync(join(repo, "pkg/config.py"), "NAME = 1\n");
    await tracker.asked(["T3"], base, []);
    writeFileSync(join(repo, "pkg/util.py"), "def greet(n):\n    return n\n");
    const one = await tracker.answered("T1");
    expect(one?.files.map((f) => f.path)).toEqual(["pkg/config.py", "pkg/util.py"]);
    expect(one?.together).toEqual(["T2"]);
    // T3 was open while T1's change was made: said, apart from the ones sent with it
    expect(one?.meanwhile).toEqual(["T3"]);
    const three = await tracker.answered("T3");
    expect(three?.files.map((f) => f.path)).toEqual(["pkg/util.py"]);
    expect(three?.together).toEqual([]);
    expect(three?.meanwhile).toEqual(["T1", "T2"]);
  });

  test("a thread answered before another was asked is not counted as open meanwhile", async () => {
    const { repo, base, tracker } = await setup();
    await tracker.asked(["T1"], base, []);
    writeFileSync(join(repo, "pkg/config.py"), "NAME = 1\n");
    expect((await tracker.answered("T1"))?.meanwhile).toEqual([]);
    await tracker.asked(["T2"], base, []);
    writeFileSync(join(repo, "pkg/config.py"), "NAME = 2\n");
    expect((await tracker.answered("T2"))?.meanwhile).toEqual([]);
  });

  test("kept on disk: a restarted review still knows what was asked; old snapshots are dropped", async () => {
    const { repo, base, file, tracker } = await setup();
    await tracker.asked(["T1"], base, []);
    await tracker.asked(["T1"], base, []); // asked again: the first snapshot is no use any more
    writeFileSync(join(repo, "pkg/config.py"), "NAME = 1\n");
    const again = new FixTracker(repo, file);
    expect((await again.answered("T1"))?.files.map((f) => f.path)).toEqual(["pkg/config.py"]);
    expect(Object.keys(JSON.parse(await Bun.file(file).text()).snapshots)).toHaveLength(1);
    expect(existsSync(file)).toBe(true);
  });
});

describe("lineDiff on random edits", () => {
  test("the hunks hold exactly the old lines and the new lines, whatever was changed", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let round = 0; round < 300; round++) {
      const a = Array.from({ length: rnd(30) }, () => `l${rnd(6)}`);
      const b = [...a];
      for (let e = rnd(8); e > 0; e--) {
        const at = rnd(b.length + 1);
        if (rnd(2) && b.length) b.splice(Math.min(at, b.length - 1), 1);
        else b.splice(at, 0, `n${rnd(6)}`);
      }
      const text = (x: string[]) => x.map((l) => l + "\n").join("");
      const hunks = lineDiff(text(a), text(b), 10_000); // context covering everything: one hunk, the whole file
      if (text(a) === text(b)) {
        expect(hunks).toEqual([]);
        continue;
      }
      expect(hunks).toHaveLength(1);
      const ls = hunks[0].lines;
      expect(ls.filter((l) => l[0] !== "+").map((l) => l.slice(1))).toEqual(a);
      expect(ls.filter((l) => l[0] !== "-").map((l) => l.slice(1))).toEqual(b);
    }
  });
});
