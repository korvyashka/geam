/**
 * File names in thread text become links that open the file in the review: `pkg/main.py`, `./pkg/main.py`,
 * `pkg/main.py:12`, `:12-20` (a range), `:12:5` (a column). Only names that are in the reviewed tree (the
 * server's /api/ls) are links; a bare name without a folder (`main.py`) only when exactly one file has it.
 */

export type FileRef = { path: string; line?: number; endLine?: number; column?: number };

export type FileIndex = { has(path: string): boolean; byName(name: string): string | undefined; size: number };

export function fileIndex(files: readonly string[]): FileIndex {
  const all = new Set(files);
  const names = new Map<string, string | null>(); // null: more than one file has this name
  for (const f of all) {
    const n = f.slice(f.lastIndexOf("/") + 1);
    names.set(n, names.has(n) ? null : f);
  }
  return { has: (p) => all.has(p), byName: (n) => names.get(n) ?? undefined, size: all.size };
}

const POS = /:(\d+)(?:-(\d+)|:(\d+))?$/;

/**
 * A whole string (a code span's text) as a reference to a file in the tree, or null. A name without a folder
 * matches a file of that name when it is the only one; in prose it must also look like a file name (have a dot).
 */
export function fileRef(s: string, idx: FileIndex, prose = false): FileRef | null {
  let p = s.trim();
  const pos = POS.exec(p);
  if (pos) p = p.slice(0, pos.index);
  if (p.startsWith("./")) p = p.slice(2);
  if (!p || p.startsWith("/") || p.split("/").some((part) => part === ".." || part === ".")) return null;
  // in prose a name without a folder must look like a file name, or a root file named like a word links every such word
  if (prose && !p.includes("/") && !/.\.[A-Za-z0-9]/.test(p)) return null;
  const path = idx.has(p) ? p : p.includes("/") ? undefined : idx.byName(p);
  if (!path) return null;
  const ref: FileRef = { path };
  if (pos) {
    const line = Number(pos[1]);
    if (line < 1) return ref;
    ref.line = line;
    if (pos[2] && Number(pos[2]) >= line) ref.endLine = Number(pos[2]);
    if (pos[3] && Number(pos[3]) >= 1) ref.column = Number(pos[3]);
  }
  return ref;
}

// a run of characters a path is made of, with an optional :line, :line-line or :line:col after it
const CANDIDATE = /(?<![\w./~@+-])(?:\.\/)?[\w@+~-][\w./@+~-]*(?::\d+(?:-\d+|:\d+)?)?/g;

export type Found = { start: number; end: number; ref: FileRef };

/** References to files in plain text: where each one is, so the text around it stays as it was. */
export function findFileRefs(text: string, idx: FileIndex): Found[] {
  const out: Found[] = [];
  if (!idx.size) return out;
  for (const m of text.matchAll(CANDIDATE)) {
    let s = m[0];
    // the end of a sentence is not part of the name: "see pkg/main.py." (a line suffix keeps its digits)
    while (/[.~-]$/.test(s) && !idx.has(s)) s = s.slice(0, -1);
    const ref = fileRef(s, idx, true);
    if (ref) out.push({ start: m.index, end: m.index + s.length, ref });
  }
  return out;
}
