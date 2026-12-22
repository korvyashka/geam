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

const folder = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * The file list's order for a query: matches only, folders by their best file, files by score inside each,
 * so each folder heading shows once. An empty query keeps the order as given.
 */
export function rankInFolders<T>(items: T[], path: (item: T) => string, q: string): T[] {
  if (!q.trim()) return items;
  const hits = items
    .map((item) => ({ item, dir: folder(path(item)), score: fuzzy(path(item), q) }))
    .filter((h) => h.score >= 0)
    .sort((a, b) => b.score - a.score);
  const best = new Map<string, number>();
  for (const h of hits) if (!best.has(h.dir)) best.set(h.dir, best.size);
  return hits.sort((a, b) => best.get(a.dir)! - best.get(b.dir)!).map((h) => h.item);
}
