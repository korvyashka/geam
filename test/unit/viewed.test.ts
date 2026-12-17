import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedSince, fingerprint, ViewedStore } from "../../src/server/viewed";

const file = (...lines: string[]) => lines.join("\n") + "\n";

test("nothing changed since the look: no lines", () => {
  expect(changedSince(file("a", "b", "c"), file("a", "b", "c"))).toEqual([]);
});

test("a changed line and added lines are marked, as ranges of the file now (1-based)", () => {
  expect(changedSince(file("a", "b", "c"), file("a", "B", "c"))).toEqual([[2, 2]]);
  expect(changedSince(file("a", "b", "c"), file("a", "b", "x", "y", "c"))).toEqual([[3, 4]]);
  expect(changedSince(file("a", "b", "c"), file("top", "a", "b", "c", "end"))).toEqual([[1, 1], [5, 5]]);
});

test("unchanged lines that only moved down are not marked", () => {
  const before = file("def f():", "    return 1", "", "def g():", "    return 2");
  const after = file("import x", "", "def f():", "    return 1", "", "def g():", "    return 2");
  expect(changedSince(before, after)).toEqual([[1, 2]]);
});

test("lines removed since the look mark the line that now stands where they were", () => {
  expect(changedSince(file("a", "b", "c"), file("a", "c"))).toEqual([[2, 2]]);
  // removed at the end: the last line of the file
  expect(changedSince(file("a", "b", "c"), file("a", "b"))).toEqual([[2, 2]]);
});

test("a huge rewrite does not hang: the middle that differs is marked whole", () => {
  const before = Array.from({ length: 5000 }, (_, i) => `old ${i}`).join("\n");
  const after = Array.from({ length: 5000 }, (_, i) => `new ${i}`).join("\n");
  const t = performance.now();
  expect(changedSince("same\n" + before, "same\n" + after)).toEqual([[2, 5001]]);
  expect(performance.now() - t).toBeLessThan(2000);
});

test("the store keeps the text a file had when it was marked viewed, and forgets it when unmarked", () => {
  const f = join(mkdtempSync(join(tmpdir(), "geam-")), "viewed.json");
  const s = new ViewedStore(f);
  s.set("a.py", fingerprint("x = 1\n"), "x = 1\n");
  const again = new ViewedStore(f);
  expect(again.seen("a.py")).toBe("x = 1\n");
  expect(again.state("a.py", fingerprint("x = 2\n"))).toEqual({ viewed: false, changedSinceViewed: true });
  again.set("a.py", null);
  expect(again.seen("a.py")).toBeUndefined();
});

test("marks saved before the text was kept still load (no lines then, only the badge)", () => {
  const f = join(mkdtempSync(join(tmpdir(), "geam-")), "viewed.json");
  writeFileSync(f, JSON.stringify({ "a.py": fingerprint("x = 1\n") }));
  const s = new ViewedStore(f);
  expect(s.state("a.py", fingerprint("x = 1\n"))).toEqual({ viewed: true, changedSinceViewed: false });
  expect(s.state("a.py", fingerprint("x = 2\n"))).toEqual({ viewed: false, changedSinceViewed: true });
  expect(s.seen("a.py")).toBeUndefined();
});
