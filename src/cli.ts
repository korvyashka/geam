// Runs inside the geam container (via `docker exec`), talking to the review's server:
//   reply <id> [text]     a session's answer into thread <id> (text from stdin when omitted)
//   hook-stop <ids…>      the Stop hook: the hook's JSON on stdin; prints a block decision, posts the chat
//                         answer, or prints nothing (see src/server/hook.ts); then tells the page Claude is done
//   pair                  in the phone list's container: a one-time pairing link for a phone
import { awaiting, stopDecision } from "./server/hook";
import { newPairing, phoneOrigin } from "./server/phone";

const server = `http://127.0.0.1:${process.env.GEAM_PORT ?? 7777}`;
const headers = { "content-type": "application/json", "x-geam-token": process.env.GEAM_TOKEN ?? "" };

async function post(id: string, text: string) {
  const r = await fetch(`${server}/internal/reply`, { method: "POST", headers, body: JSON.stringify({ id, text: text.trim() }) });
  if (!r.ok) throw new Error(`${id}: ${(await r.json().catch(() => ({}))).error ?? r.statusText}`);
}

async function reply(id: string | undefined, rest: string[]) {
  if (!id) {
    console.error("usage: geam reply <thread id> [text]   (text from stdin when omitted)");
    process.exit(2);
  }
  const text = rest.length ? rest.join(" ") : await new Response(Bun.stdin.stream()).text();
  if (!text.trim()) {
    console.error("geam reply: empty answer");
    process.exit(2);
  }
  await post(id, text).catch((e) => {
    console.error(`geam reply: ${(e as Error).message}`);
    process.exit(1);
  });
  console.log(`geam: answer added to ${id}`);
}

async function hookStop(ids: string[]) {
  // the Stop hook's JSON, or after a block {"before": <the stop that was blocked>, "now": <this stop>}
  const given = JSON.parse((await new Response(Bun.stdin.stream()).text()) || "{}");
  const input = given.now ?? given;
  const r = await fetch(`${server}/api/threads`, { headers });
  if (!r.ok) throw new Error(`the review answered ${r.status}`);
  const { threads } = await r.json();
  const d = stopDecision({
    pending: awaiting(threads, ids),
    stopHookActive: Boolean(input.stop_hook_active),
    lastMessage: String(input.last_assistant_message ?? ""),
    answerBefore: given.before ? String(given.before.last_assistant_message ?? "") : undefined,
  });
  if (d.kind === "block") console.log(JSON.stringify({ decision: "block", reason: d.reason }));
  if (d.kind === "post") for (const id of awaiting(threads, ids)) await post(id, d.text);
  // Claude may stop: the page's status line says done (or which threads it answered). Not while it is kept going.
  if (d.kind !== "block")
    await fetch(`${server}/internal/status`, { method: "POST", headers, body: JSON.stringify({ done: true, ids }) }).catch(() => {});
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "reply") await reply(args[0], args.slice(1));
else if (cmd === "hook-stop")
  await hookStop(args).catch((e) => {
    console.error(`geam hook stop: ${(e as Error).message}`);
    process.exit(1);
  });
else if (cmd === "pair") {
  const dir = process.env.GEAM_STATE ?? "/state";
  const origin = phoneOrigin(dir);
  if (!origin) {
    console.error("geam: phone access is not on");
    process.exit(1);
  }
  console.log(`${origin}/pair#${newPairing(dir)}`);
} else {
  console.error("usage: geam reply <thread id> [text]   (text from stdin when omitted)");
  process.exit(2);
}

export {};
