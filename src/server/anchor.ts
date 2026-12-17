/** Where a thread's code is now. */
export type Anchored = { line: number; endLine: number; outdated: boolean };

/**
 * Find a thread's lines in the file's current text: in place, else the nearest place they moved to; when they are
 * nowhere, the thread is outdated (GitHub's word) and keeps its old place, inside the file. Trailing spaces are ignored.
 */
export function reanchor(t: { line: number; endLine: number; code: string }, text: string): Anchored {
  const lines = text.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const want = t.code.split("\n").map((l) => l.trimEnd());
  const at = (start: number) => want.every((w, k) => (lines[start - 1 + k] ?? null)?.trimEnd() === w);
  const span = t.endLine - t.line;
  if (at(t.line)) return { line: t.line, endLine: t.endLine, outdated: false };
  let best = 0;
  for (let i = 1; i + want.length - 1 <= lines.length; i++) {
    if (at(i) && (!best || Math.abs(i - t.line) < Math.abs(best - t.line))) best = i;
  }
  if (best) return { line: best, endLine: best + span, outdated: false };
  const line = Math.min(t.line, lines.length);
  return { line, endLine: Math.max(line, Math.min(t.endLine, lines.length)), outdated: true };
}

/** The text of lines line..endLine (1-based), the thing a thread is about. */
export const codeAt = (text: string, line: number, endLine: number) => text.split("\n").slice(line - 1, endLine).join("\n");

/**
 * Where a thread's code is now, and, for a resolved one, whether the code it was resolved on has changed since:
 * that code is looked for as the thread's own is (in place, else moved); gone means changed. A thread resolved on
 * code that was no longer its first code follows the code it was resolved on.
 */
export function follow(
  t: { line: number; endLine: number; code: string; resolvedCode?: string },
  text: string,
): Anchored & { codeChanged: boolean } {
  const now = reanchor(t, text);
  if (t.resolvedCode === undefined) return { ...now, codeChanged: false };
  const resolved = reanchor({ line: t.line, endLine: t.endLine, code: t.resolvedCode }, text);
  if (resolved.outdated) return { ...now, codeChanged: true };
  return now.outdated ? { ...resolved, outdated: true, codeChanged: false } : { ...now, codeChanged: false };
}
