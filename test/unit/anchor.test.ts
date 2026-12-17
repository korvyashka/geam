import { expect, test } from "bun:test";
import { follow, reanchor } from "../../src/server/anchor";

const file = (...lines: string[]) => lines.join("\n") + "\n";

test("a thread stays put while its code does", () => {
  expect(reanchor({ line: 2, endLine: 2, code: "b = 2" }, file("a = 1", "b = 2", "c = 3"))).toEqual({ line: 2, endLine: 2, outdated: false });
});

test("a thread follows its code when lines are added above", () => {
  const text = file("# new", "# lines", "a = 1", "b = 2", "c = 3");
  expect(reanchor({ line: 2, endLine: 3, code: "b = 2\nc = 3" }, text)).toEqual({ line: 4, endLine: 5, outdated: false });
});

test("with the code in several places, the nearest one wins", () => {
  const text = file("x = 0", "pass", "y = 0", "y = 0", "pass");
  expect(reanchor({ line: 4, endLine: 4, code: "pass" }, text)).toEqual({ line: 5, endLine: 5, outdated: false });
});

test("a thread whose code is gone is outdated and keeps its place", () => {
  expect(reanchor({ line: 2, endLine: 2, code: "b = 2" }, file("a = 1", "b = 22", "c = 3"))).toEqual({ line: 2, endLine: 2, outdated: true });
  expect(reanchor({ line: 9, endLine: 10, code: "gone" }, file("a = 1"))).toEqual({ line: 1, endLine: 1, outdated: true });
});

test("trailing spaces do not count as a change", () => {
  expect(reanchor({ line: 1, endLine: 1, code: "a = 1" }, file("a = 1   "))).toEqual({ line: 1, endLine: 1, outdated: false });
});

// A resolved thread also keeps the code it was resolved on: if that code changes, it says so.
test("a resolved thread whose code is untouched (or only moved) is not flagged", () => {
  const t = { line: 2, endLine: 2, code: "b = 2", resolvedCode: "b = 2" };
  expect(follow(t, file("a = 1", "b = 2"))).toEqual({ line: 2, endLine: 2, outdated: false, codeChanged: false });
  expect(follow(t, file("# top", "a = 1", "b = 2"))).toEqual({ line: 3, endLine: 3, outdated: false, codeChanged: false });
});

test("a resolved thread whose code changed after it was resolved is flagged", () => {
  const t = { line: 2, endLine: 2, code: "b = 2", resolvedCode: "b = 2" };
  expect(follow(t, file("a = 1", "b = 3"))).toEqual({ line: 2, endLine: 2, outdated: true, codeChanged: true });
});

test("resolved on code that had already changed: it follows that code, not the first one", () => {
  // opened on b = 2, Claude made it b = 3, then you resolved it
  const t = { line: 2, endLine: 2, code: "b = 2", resolvedCode: "b = 3" };
  expect(follow(t, file("# top", "a = 1", "b = 3"))).toEqual({ line: 3, endLine: 3, outdated: true, codeChanged: false });
  expect(follow(t, file("# top", "a = 1", "b = 4"))).toMatchObject({ codeChanged: true });
});

test("a thread with no resolved code is never flagged", () => {
  expect(follow({ line: 1, endLine: 1, code: "a" }, file("b"))).toEqual({ line: 1, endLine: 1, outdated: true, codeChanged: false });
});
