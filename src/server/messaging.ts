import { connect } from "node:net";

/**
 * Post a message to a Claude Code session's own messaging socket (CLAUDE_CODE_MESSAGING_SOCKET): it starts a
 * turn when the session is idle, and is read between tool calls when it is busy.
 *
 * The wire format is not documented beyond the auth line; it was found in Claude Code itself (2.1.348) and
 * proven on a live session: newline-delimited JSON, an optional `{"type":"auth","token":…}` first (required on
 * native Windows; on Linux and macOS it is what makes a sender outside the session's process tree — this
 * container — count as the session's own child), then one `{"type":"user","message":{"role":"user",
 * "content":…}}` per message. The socket answers nothing, so success means the line was written and taken.
 */
export function postMessage(socketPath: string, token: string | undefined, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = connect(socketPath);
    const lines = [
      ...(token ? [{ type: "auth", token }] : []),
      { type: "user", message: { role: "user", content: text } },
    ];
    let sent = false;
    // written and flushed is done: the socket never answers, and the session reads what is already in it
    c.on("connect", () => c.end(lines.map((l) => JSON.stringify(l) + "\n").join(""), () => ((sent = true), resolve())));
    c.on("error", (e) => reject(new Error(`Claude's messaging socket: ${e.message}`)));
    c.setTimeout(10_000, () => {
      c.destroy();
      if (!sent) reject(new Error("Claude's messaging socket did not take the message"));
    });
  });
}
