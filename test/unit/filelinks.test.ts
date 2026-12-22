// File names in Claude's answers become links to the file in the review, when the file is in the tree.
import { describe, expect, test } from "bun:test";
import { fileIndex, fileRef, findFileRefs } from "../../src/web/filelinks";
import { md } from "../../src/web/markdown";

const tree = fileIndex(["src/app.ts", "src/x.py", "pkg/main.py", "pkg/util.py", "lib/util.py", "Dockerfile", "docs/a-b.md", "README.md"]);

describe("fileRef: a code span's text", () => {
  test("a path in the tree, with or without ./", () => {
    expect(fileRef("src/app.ts", tree)).toEqual({ path: "src/app.ts" });
    expect(fileRef("./src/app.ts", tree)).toEqual({ path: "src/app.ts" });
  });

  test("a line, a range, a line and column", () => {
    expect(fileRef("src/app.ts:153", tree)).toEqual({ path: "src/app.ts", line: 153 });
    expect(fileRef("src/app.ts:153-160", tree)).toEqual({ path: "src/app.ts", line: 153, endLine: 160 });
    expect(fileRef("src/app.ts:153:7", tree)).toEqual({ path: "src/app.ts", line: 153, column: 7 });
    expect(fileRef("./src/x.py:12", tree)).toEqual({ path: "src/x.py", line: 12 });
  });

  test("a range backwards or a line 0 keeps only what makes sense", () => {
    expect(fileRef("src/app.ts:160-153", tree)).toEqual({ path: "src/app.ts", line: 160 });
    expect(fileRef("src/app.ts:0", tree)).toEqual({ path: "src/app.ts" });
  });

  test("not in the tree: no link", () => {
    for (const s of ["src/nope.ts", "src/app.ts.bak", "/src/app.ts", "../src/app.ts", "src/../src/app.ts", "src", "src/", "app", "x = 1", ""])
      expect(fileRef(s, tree)).toBeNull();
  });

  test("a bare name links only when exactly one file has it", () => {
    expect(fileRef("app.ts", tree)).toEqual({ path: "src/app.ts" });
    expect(fileRef("main.py:3", tree)).toEqual({ path: "pkg/main.py", line: 3 });
    expect(fileRef("Dockerfile", tree)).toEqual({ path: "Dockerfile" });
    expect(fileRef("util.py", tree)).toBeNull(); // pkg/util.py and lib/util.py
  });
});

describe("findFileRefs: plain text", () => {
  const found = (s: string) => findFileRefs(s, tree).map((f) => [s.slice(f.start, f.end), f.ref]);

  test("finds paths among words, the end of a sentence left out", () => {
    expect(found("See src/app.ts:153 and ./pkg/main.py.")).toEqual([
      ["src/app.ts:153", { path: "src/app.ts", line: 153 }],
      ["./pkg/main.py", { path: "pkg/main.py" }],
    ]);
    expect(found("(src/x.py:12-14), docs/a-b.md; README.md")).toEqual([
      ["src/x.py:12-14", { path: "src/x.py", line: 12, endLine: 14 }],
      ["docs/a-b.md", { path: "docs/a-b.md" }],
      ["README.md", { path: "README.md" }],
    ]);
  });

  test("words that are not files stay text; in prose a bare name needs a dot", () => {
    expect(found("the src folder and/or Dockerfile, util.py, src/nope.ts, a.src/app.ts")).toEqual([]);
    expect(found("look at app.ts")).toEqual([["app.ts", { path: "src/app.ts" }]]);
  });

  test("an empty tree finds nothing", () => {
    expect(findFileRefs("src/app.ts", fileIndex([]))).toEqual([]);
  });
});

describe("md with the tree: file links", () => {
  const links = (h: string) => [...h.matchAll(/<a class="filelink"[^>]*data-path="([^"]+)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[1], m[2]]);

  test("in code spans and in plain text, with the line in data attributes", () => {
    const h = md("Look at `src/x.py:12` and src/app.ts:153-160, also `src/app.ts:3:7`.", tree);
    expect(links(h)).toEqual([
      ["src/x.py", "<code>src/x.py:12</code>"],
      ["src/app.ts", "src/app.ts:153-160"],
      ["src/app.ts", "<code>src/app.ts:3:7</code>"],
    ]);
    expect(h).toContain('data-line="12"');
    expect(h).toContain('data-line="153" data-end-line="160"');
    expect(h).toContain('data-line="3" data-column="7"');
  });

  test("inside bold, lists and headings too", () => {
    expect(links(md("**src/app.ts**\n\n- `pkg/main.py`\n\n## README.md", tree)).map((l) => l[0])).toEqual(["src/app.ts", "pkg/main.py", "README.md"]);
  });

  test("not in fenced code, not inside a real link, not without the tree", () => {
    expect(md("```\nsrc/app.ts:3\n```", tree)).not.toContain("filelink");
    const h = md("[src/app.ts](https://example.com/src/app.ts) and [`src/x.py`](src/x.py)", tree);
    expect(h).not.toContain("filelink");
    expect(h.match(/<a /g)?.length).toBe(2);
    expect(md("<https://example.com/src/app.ts>", tree)).not.toContain("filelink");
    expect(md("`src/app.ts`")).not.toContain("filelink");
  });

  test("a name not in the project stays plain text", () => {
    const h = md("`src/nope.ts:3` and lib/gone.py", tree);
    expect(h).not.toContain("filelink");
    expect(h).toContain("<code>src/nope.ts:3</code>");
  });

  test("raw HTML around a path is still shown as text", () => {
    const h = md("<b>src/app.ts</b> &amp; 'README.md'", tree);
    expect(h).not.toMatch(/<b>/);
    expect(links(h).map((l) => l[0])).toEqual(["src/app.ts", "README.md"]);
  });

  test("a hostile file name cannot break out of the link", () => {
    const evil = fileIndex([`a"b/x.py`, "c/<i>.py"]);
    // such names are not even found in text (quotes and brackets are no part of a path here); a code span is exact
    const h = md('`a"b/x.py` `c/<i>.py`', evil);
    expect(h).not.toMatch(/<i>/);
    expect(h).not.toMatch(/data-path="a"b/);
    expect(h).toContain('data-path="a&quot;b/x.py"');
  });
});
