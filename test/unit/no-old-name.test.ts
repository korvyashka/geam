// The project was renamed to geam: its old name must not survive anywhere, in a file's text or in its path.
// The old name is spelled from pieces so this file does not contain it. A word is letters only, so the
// old name inside an identifier like OLD_TOKEN, old_<hash> or old-thread is found too.
import { expect, test } from "bun:test";

const OLD = ["l", "e", "n", "s"].join("");
const WORD = new RegExp(`(?<![a-z])${OLD}(?![a-z])`, "i");
// an escape written out in code (\\n, \\t) ends the word before it, as in the regex "\\nOLD: review"
const has = (s: string) => WORD.test(s.replace(/\\[nrt]/g, " "));

test("the old name appears in no file of the project, nor in any path", async () => {
  // every file of the project as built (the test image has no .git, so walk the folder)
  const root = import.meta.dir + "/../..";
  const files = [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true })].filter(
    (f) => !/^(node_modules|dist|test-results|\.git)\//.test(f) && !f.includes("/node_modules/") && f !== ".git",
  );
  expect(files.length).toBeGreaterThan(20); // it really looked
  const hits: string[] = [];
  for (const f of files) {
    if (has(f)) hits.push(`${f}: in the path`);
    const file = Bun.file(root + "/" + f);
    if (!(await file.exists())) continue;
    const lines = (await file.text()).split("\n");
    lines.forEach((l, i) => has(l) && hits.push(`${f}:${i + 1}: ${l.trim().slice(0, 120)}`));
  }
  expect(hits).toEqual([]);
});

test("the check finds the old name where it hides", () => {
  for (const s of [OLD, OLD.toUpperCase() + "_TOKEN", `${OLD}_abc123`, `.${OLD}-thread`, `\\n${OLD}: review`, "Le" + "ns"])
    expect(has(s)).toBe(true);
  for (const s of ["lenses", "calendar", "ge" + "am"]) expect(has(s)).toBe(false);
});
