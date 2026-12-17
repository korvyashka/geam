/**
 * A thread's fix (experimental): the code Claude changed while answering it.
 *
 * When a question is sent, the working tree's changed files (what git sees as changed against the review's base,
 * plus the thread's own file) are kept as they are: a snapshot. A file not in it was then as it is at the base.
 * When Claude's answer arrives, every file that differs from the snapshot is that answer's fix, with a short diff.
 * Questions sent together (Finish review) share one snapshot, so they share the change: the fix says so.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { blobAt, changedFiles } from "./git";

/** a line of a hunk: " " kept, "-" removed, "+" added, then the line */
export type Hunk = { oldStart: number; newStart: number; /** the new side's line to jump to */ at: number; lines: string[] };
export type FixFile = {
  path: string;
  status: "A" | "M" | "D";
  additions: number;
  deletions: number;
  hunks: Hunk[];
  /** lines not shown: a binary file, or one too large to keep */
  skipped?: "binary" | "large";
  /** more lines changed than are shown */
  truncated?: boolean;
};
/** together: the other threads sent in the same message; meanwhile: others waiting for Claude at the same time */
export type Fix = { files: FixFile[]; together: string[]; meanwhile: string[] };

/** a file as it was: its hash, and its text when it is text and not too large; null when it did not exist */
type Entry = { hash: string; text?: string; binary?: true; large?: true } | null;
export type Snapshot = { base: string; files: Record<string, Entry> };

const MAX_BYTES = 512 * 1024;
const MAX_LINES_SHOWN = 300;
const CONTEXT = 2;

// ---------- the line diff (Myers) ----------
type Op = "=" | "-" | "+";

const splitLines = (s: string) => (s === "" ? [] : (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n"));

/** The shortest edit script from a to b; past `limit` differences, the middle is taken as replaced whole. */
function editScript(a: string[], b: string[], limit = 2000): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const keep = (k: number): Op[] => Array(k).fill("=");
  const n = A.length;
  const m = B.length;
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let mid: Op[] | null = null;
  outer: for (let d = 0; d <= Math.min(max, limit); d++) {
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) x++, y++;
      v[off + k] = x;
      if (x >= n && y >= m) {
        mid = backtrack(trace, n, m);
        break outer;
      }
    }
  }
  if (!mid) mid = [...Array(n).fill("-"), ...Array(m).fill("+")];
  return [...keep(pre), ...mid, ...keep(suf)];
}

function backtrack(trace: Int32Array[], n: number, m: number): Op[] {
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]; // the furthest x on each diagonal before step d, diagonal k at index k + d
    const at = (k: number) => v[k + d];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(prevK);
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push("=");
      x--, y--;
    }
    if (d > 0) ops.push(x === prevX ? "+" : "-");
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

/** The changes from before to after as hunks with `context` lines around them, numbered as git does. */
export function lineDiff(before: string, after: string, context = CONTEXT): Hunk[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const ops = editScript(a, b);
  // every op with the lines of each side used before it
  const rows: { op: Op; text: string; o: number; n: number }[] = [];
  let o = 0;
  let n = 0;
  for (const op of ops) {
    rows.push({ op, text: op === "+" ? b[n] : a[o], o, n });
    if (op !== "+") o++;
    if (op !== "-") n++;
  }
  const changed = rows.map((r, i) => (r.op === "=" ? -1 : i)).filter((i) => i >= 0);
  const hunks: Hunk[] = [];
  for (let g = 0; g < changed.length; ) {
    let last = g;
    while (last + 1 < changed.length && changed[last + 1] - changed[last] - 1 <= 2 * context) last++;
    const from = Math.max(0, changed[g] - context);
    const to = Math.min(rows.length - 1, changed[last] + context);
    const part = rows.slice(from, to + 1);
    const hasOld = part.some((r) => r.op !== "+");
    const hasNew = part.some((r) => r.op !== "-");
    const first = rows[changed[g]];
    const adds = part.some((r) => r.op === "+");
    hunks.push({
      oldStart: rows[from].o + (hasOld ? 1 : 0),
      newStart: rows[from].n + (hasNew ? 1 : 0),
      at: first.n + (adds ? 1 : 0),
      lines: part.map((r) => (r.op === "=" ? " " : r.op) + r.text),
    });
    g = last + 1;
  }
  return hunks;
}

// ---------- snapshot and compare ----------
function entryOf(bytes: Uint8Array | null): Entry {
  if (!bytes) return null;
  const hash = Bun.hash(bytes).toString(36);
  if (bytes.includes(0)) return { hash, binary: true };
  if (bytes.length > MAX_BYTES) return { hash, large: true };
  return { hash, text: new TextDecoder().decode(bytes) };
}

const workingEntry = async (repo: string, path: string) => entryOf(await readFile(join(repo, path)).catch(() => null));

/** The working tree's changed files (against base) and `extra` (a thread's own file), as they are now. */
export async function takeSnapshot(repo: string, base: string, extra: string[]): Promise<Snapshot> {
  const paths = new Set<string>();
  for (const f of await changedFiles(repo, base)) {
    paths.add(f.path);
    if (f.oldPath) paths.add(f.oldPath);
  }
  for (const p of extra) if (p && !isAbsolute(p)) paths.add(p);
  const files: Record<string, Entry> = {};
  for (const p of [...paths].sort()) files[p] = await workingEntry(repo, p);
  return { base, files };
}

/** Every file that differs now from the snapshot, with its diff. */
export async function changesSince(repo: string, snap: Snapshot): Promise<FixFile[]> {
  const paths = new Set(Object.keys(snap.files));
  for (const f of await changedFiles(repo, snap.base)) {
    paths.add(f.path);
    if (f.oldPath) paths.add(f.oldPath);
  }
  const out: FixFile[] = [];
  for (const path of [...paths].sort()) {
    const before = path in snap.files ? snap.files[path] : entryOf(await blobAt(repo, snap.base, path));
    const after = await workingEntry(repo, path);
    if (before?.hash === after?.hash) continue;
    const status = before === null ? "A" : after === null ? "D" : "M";
    const f: FixFile = { path, status, additions: 0, deletions: 0, hunks: [] };
    const odd = [before, after].find((e) => e && (e.binary || e.large));
    if (odd) f.skipped = odd.binary ? "binary" : "large";
    else {
      const hunks = lineDiff(before?.text ?? "", after?.text ?? "");
      let shown = 0;
      for (const h of hunks) {
        for (const l of h.lines) {
          if (l[0] === "+") f.additions++;
          if (l[0] === "-") f.deletions++;
        }
        if (shown < MAX_LINES_SHOWN) f.hunks.push(h);
        else f.truncated = true;
        shown += h.lines.length;
      }
    }
    out.push(f);
  }
  return out;
}

// ---------- which question each answer belongs to, kept on disk ----------
type Asked = { at: number; threads: string[]; snapshot: Snapshot };
type Saved = { seq: number; snapshots: Record<string, Asked>; latest: Record<string, string>; answered: Record<string, number> };

const num = (id: string) => Number(id.replace(/\D/g, "")) || 0;
const byId = (a: string, b: string) => num(a) - num(b) || a.localeCompare(b);

export class FixTracker {
  private s: Saved = { seq: 0, snapshots: {}, latest: {}, answered: {} };

  constructor(private repo: string, private file: string) {
    if (existsSync(file)) {
      try {
        this.s = { ...this.s, ...JSON.parse(readFileSync(file, "utf8")) };
      } catch {}
    }
  }

  /** Questions on these threads are being sent (in one message): keep the working tree as it is now. */
  async asked(threads: string[], base: string, extra: string[]) {
    if (!threads.length) return;
    const snapshot = await takeSnapshot(this.repo, base, extra);
    const at = ++this.s.seq;
    const id = `S${at}`;
    this.s.snapshots[id] = { at, threads: [...threads], snapshot };
    for (const t of threads) {
      this.s.latest[t] = id;
      delete this.s.answered[t];
    }
    this.prune();
    this.save();
  }

  /** Claude answered this thread: what changed since it was asked, or null when nothing did (or it never was). */
  async answered(thread: string): Promise<Fix | null> {
    const asked = this.s.snapshots[this.s.latest[thread] ?? ""];
    if (!asked) return null;
    const now = ++this.s.seq;
    this.s.answered[thread] ??= now;
    this.save();
    const files = await changesSince(this.repo, asked.snapshot);
    if (!files.length) return null;
    const together = asked.threads.filter((t) => t !== thread).sort(byId);
    const meanwhile = Object.entries(this.s.latest)
      .filter(([t, sid]) => t !== thread && !asked.threads.includes(t) && this.s.snapshots[sid])
      .filter(([t]) => (this.s.answered[t] ?? Infinity) > asked.at)
      .map(([t]) => t)
      .sort(byId);
    return { files, together, meanwhile };
  }

  /** A deleted thread: nothing more to say about it. */
  forget(thread: string) {
    delete this.s.latest[thread];
    delete this.s.answered[thread];
    this.prune();
    this.save();
  }

  private prune() {
    const used = new Set(Object.values(this.s.latest));
    for (const id of Object.keys(this.s.snapshots)) if (!used.has(id)) delete this.s.snapshots[id];
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.s));
    renameSync(tmp, this.file);
  }
}
