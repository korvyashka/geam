// The fuzzy match of Ctrl+P and of the file-list filter: one function, so both find the same files.

/** Subsequence match, -1 for none; higher is better: hits in the file name, runs of letters, short paths. */
export function fuzzy(path: string, q: string): number {
  const p = path.toLowerCase();
  const nameAt = p.lastIndexOf("/") + 1;
  let score = 0, at = -1, run = 0;
  for (const ch of q.toLowerCase().replace(/\s+/g, "")) {
    const i = p.indexOf(ch, at + 1);
    if (i < 0) return -1;
    run = i === at + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (i >= nameAt ? 3 : 0);
    at = i;
  }
  return score - p.length / 100;
}
