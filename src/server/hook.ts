/**
 * Claude Code hooks that make a geam question get its answer in the review page, instead of trusting the
 * model to remember `geam reply`:
 *
 * - every question geam sends ends with a trailer line naming the review and the comments;
 * - UserPromptSubmit (`geam hook prompt`) reads that line and notes what the session owes;
 * - Stop (`geam hook stop`) asks the review what is still unanswered: the first time it keeps Claude going
 *   with how to answer; if Claude stops again without answering, it copies Claude's chat answer into the page.
 */
type Msg = { author: string; sent?: boolean };
type T = { id: string; messages: Msg[] };

export function trailer(review: string, ids: string[]): string {
  return `geam: review ${review}, threads ${ids.join(", ")}`;
}

/** The last trailer line: geam puts its own at the very end, so one written higher up does not count. */
export function parseTrailer(prompt: string): { review: string; ids: string[] } | null {
  const m = [...prompt.matchAll(/^geam: review ([0-9a-z-]+), threads (T\d+(?:, T\d+)*)\s*$/gm)].at(-1);
  return m ? { review: m[1], ids: m[2].split(", ") } : null;
}

/** The comments among ids still waiting for Claude: their last message is yours, and it was sent. */
export function awaiting(threads: T[], ids: string[]): string[] {
  return ids.filter((id) => {
    const last = threads.find((t) => t.id === id)?.messages.at(-1);
    return last?.author === "you" && last.sent !== false;
  });
}

export type Decision = { kind: "done" } | { kind: "block"; reason: string } | { kind: "post"; text: string };

/**
 * answerBefore: Claude's last message at the stop that was blocked. When it stops again without `geam reply`,
 * that is the answer to copy: what it says after the block is a reaction to the hook ("I won't post it…").
 */
export function stopDecision(o: { pending: string[]; stopHookActive: boolean; lastMessage: string; answerBefore?: string }): Decision {
  if (!o.pending.length) return { kind: "done" };
  if (!o.stopHookActive) {
    const list = o.pending.join(", ");
    return {
      kind: "block",
      reason: [
        `geam: ${list} ${o.pending.length === 1 ? "has" : "have"} no answer in the review page yet — the reviewer is waiting there, not in this chat.`,
        `Answer each with: geam reply ${o.pending[0]} <<'GEAM'`,
        "<the answer, markdown is fine>",
        "GEAM",
        "If you already answered in the chat, send that same answer with geam reply.",
      ].join("\n"),
    };
  }
  const said = o.answerBefore?.trim() || o.lastMessage.trim();
  return {
    kind: "post",
    text: (said || "(Claude stopped without an answer.)") + "\n\n_Claude answered in the chat; geam copied it here._",
  };
}
