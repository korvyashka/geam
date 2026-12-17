import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { PythonLsp } from "../../src/server/lsp";
import { makeFixture } from "./helpers";

describe("basedpyright", () => {
  const repo = makeFixture();
  const lsp = new PythonLsp(repo);
  afterAll(() => lsp.stop());

  test("finds a definition in another file", async () => {
    // pkg/main.py line 5 (1-based) is `    return greet(name).upper()`; `greet` starts at column 12 (1-based)
    const locs = await lsp.definition("pkg/main.py", 5, 12);
    expect(locs).toEqual([{ path: "pkg/util.py", line: 1, column: 5, endLine: 1, endColumn: 10 }]);
  }, 60_000);

  test("hover gives the signature", async () => {
    const h = await lsp.hover("pkg/main.py", 5, 12);
    expect(h).toContain("def greet(name: str) -> str");
  }, 60_000);

  test("sees uncommitted edits on disk", async () => {
    // pkg/extra.py line 3 `EXTRA = wave()`: wave exists only in the uncommitted util.py
    const locs = await lsp.definition("pkg/extra.py", 3, 9);
    expect(locs[0]?.path).toBe("pkg/util.py");
    expect(locs[0]?.line).toBe(6); // util.py: 3 lines, 2 blank, then `def wave`
  }, 60_000);
});
