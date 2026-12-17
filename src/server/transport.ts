import { promptAgent } from "./herdr";
import { postMessage } from "./messaging";

export type Attachment = {
  /** the session's own messaging socket and token, from CLAUDE_CODE_MESSAGING_SOCKET/_TOKEN at `geam start` */
  messagingSocket?: string;
  messagingToken?: string;
  /** the herd's socket and the session's pane, when it runs in herdr */
  herdrSocket?: string;
  pane?: string;
};

export type Transport = { kind: "socket" | "herdr"; send: (text: string) => Promise<void> };

/**
 * How a question reaches the Claude session that started the review: its messaging socket when `geam start`
 * got one, else typing into its herdr pane, else nothing. A socket that has gone (the session was restarted,
 * so it has a new one) falls back to the pane when there is one.
 */
export function transportFor(a: Attachment): Transport | null {
  const herdr = a.herdrSocket && a.pane ? (text: string) => promptAgent(a.herdrSocket!, a.pane!, text) : null;
  if (a.messagingSocket) {
    const sock = a.messagingSocket;
    return {
      kind: "socket",
      send: async (text) => {
        try {
          await postMessage(sock, a.messagingToken, text);
        } catch (e) {
          if (herdr) return herdr(text);
          throw new Error(`the Claude session that started this review is gone (${(e as Error).message}); geam stop, then geam start from the session`);
        }
      },
    };
  }
  return herdr ? { kind: "herdr", send: herdr } : null;
}
