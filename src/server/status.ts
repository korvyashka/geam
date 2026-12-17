/**
 * Claude's status in a review: one short line the page shows beside the mascot while Claude works on a
 * question ("working on T3, T5 queued", "editing app.ts", "running tests", "done"). The hooks send it:
 * UserPromptSubmit the threads of the question, PostToolUse a phrase from the tool (bin/geam makes it from the
 * tool's input; never its contents), Stop that Claude is done. The server keeps the last one per review.
 * No node imports: the page uses statusLine too.
 */
export type Status = {
  text: string;
  /** the threads of the question Claude is working on, until it is done */
  working: string[];
  done: boolean;
  at: string;
};

const MAX = 80;

/** One short line: whitespace runs and control characters become one space, at most 80 characters. */
export function oneLine(s: unknown): string {
  if (typeof s !== "string") return "";
  const t = s.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return t.length > MAX ? t.slice(0, MAX - 1) + "…" : t;
}

export const workingOn = (ids: string[]) => `working on ${ids.join(", ")}`;
export const finished = (answered: string[]) => (answered.length ? `answered ${answered.join(", ")}` : "done");

/** What the page shows: the status, then the other threads still waiting for Claude, as queued. */
export function statusLine(s: Status | null, waiting: string[]): string {
  if (!s) return "";
  if (s.done) return s.text;
  const queued = waiting.filter((id) => !s.working.includes(id));
  return queued.length ? `${s.text}, ${queued.join(", ")} queued` : s.text;
}
