import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A fingerprint of a file as the review shows it; Viewed holds only while it stays the same. */
export const fingerprint = (text: string) => createHash("sha1").update(text).digest("hex");

/** A mark: the fingerprint the file had when it was ticked, and its text then (marks from older versions: the fingerprint alone). */
type Mark = string | { print: string; text?: string };
const printOf = (m: Mark | undefined) => (typeof m === "object" ? m.print : m);

/** Files marked Viewed, each with the fingerprint and text it had then, saved beside the threads. */
export class ViewedStore {
  private marks: Record<string, Mark> = {};

  constructor(private file: string) {
    if (existsSync(file)) this.marks = JSON.parse(readFileSync(file, "utf8"));
  }

  /** viewed: marked and unchanged since; changedSinceViewed: marked, then the file changed (GitHub's wording). */
  state(path: string, print: string) {
    const mark = printOf(this.marks[path]);
    return { viewed: mark === print, changedSinceViewed: mark !== undefined && mark !== print };
  }

  /** The text the file had when it was last marked Viewed, if it is marked and that text was kept. */
  seen(path: string): string | undefined {
    const m = this.marks[path];
    return typeof m === "object" ? m.text : undefined;
  }

  set(path: string, print: string | null, text?: string) {
    if (print === null) delete this.marks[path];
    else this.marks[path] = text === undefined ? { print } : { print, text };
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify(this.marks, null, 2));
    renameSync(this.file + ".tmp", this.file);
  }
}

/** Past this many line pairs to compare, the part that differs is marked whole rather than diffed line by line. */
const MAX_CELLS = 4_000_000;

/**
 * The lines of `after` that are new or changed since `before`, as [first, last] ranges (1-based, the lines of the
 * file now). Lines that were only removed mark the line that now stands where they were (the last line, at the end).
 */
export function changedSince(before: string, after: string): [number, number][] {
  const a = before.split("\n");
  const b = after.split("\n");
  // a final newline leaves an empty last item: not a line of the file
  const content = b.length - (b.length > 1 && b[b.length - 1] === "" ? 1 : 0);
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
  let ea = a.length;
  let eb = b.length;
  while (ea > lo && eb > lo && a[ea - 1] === b[eb - 1]) ea--, eb--;
  const marked = new Set<number>(); // 0-based lines of b
  const n = ea - lo;
  const m = eb - lo;
  /** Removed lines just before b's line i: mark that line, or the last line when it is past the content. */
  const removedAt = (i: number) => marked.add(Math.max(0, Math.min(i, content - 1)));
  if (n === 0 && m === 0) return [];
  if (n * m > MAX_CELLS || n === 0 || m === 0) {
    for (let i = lo; i < eb; i++) marked.add(i);
    if (m === 0) removedAt(lo);
  } else {
    // longest common subsequence of the middle, from the end: lcs[i][j] for a[lo+i..], b[lo+j..]
    const w = m + 1;
    const lcs = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i * w + j] = a[lo + i] === b[lo + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    // between two kept lines, a run of removed and added lines; a run that only removed marks where it was
    let i = 0;
    let j = 0;
    let added = false;
    let removed = false;
    const endRun = () => {
      if (removed && !added) removedAt(lo + j);
      added = removed = false;
    };
    while (i < n || j < m) {
      if (i < n && j < m && a[lo + i] === b[lo + j]) {
        endRun();
        i++, j++;
      } else if (j < m && (i === n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) {
        marked.add(lo + j);
        added = true;
        j++;
      } else {
        removed = true;
        i++;
      }
    }
    endRun();
  }
  const lines = [...marked].filter((x) => x < content).sort((x, y) => x - y);
  const out: [number, number][] = [];
  for (const x of lines) {
    const last = out[out.length - 1];
    if (last && last[1] === x) last[1] = x + 1;
    else out.push([x + 1, x + 1]);
  }
  return out;
}
