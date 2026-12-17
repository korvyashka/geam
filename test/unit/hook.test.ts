import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/server/main";
import { makeFixture, reviewState, runCli } from "./helpers";
import { awaiting, parseTrailer, stopDecision, trailer } from "../../src/server/hook";

const you = (sent = true) => ({ author: "you", text: "q", at: "", sent });
const claude = () => ({ author: "claude", text: "a", at: "" });

describe("hooks: making sure a geam question gets its answer in the page", () => {
  test("a question names its review and comments on a last line the hook can read", () => {
    const line = trailer("0123456789ab", ["T3", "T12"]);
    expect(line).toBe("geam: review 0123456789ab, threads T3, T12");
    expect(parseTrailer(`[geam review] T3 …\nWhy?\n\n${line}`)).toEqual({ review: "0123456789ab", ids: ["T3", "T12"] });
    expect(parseTrailer("an ordinary prompt")).toBeNull();
  });

  test("waiting for Claude: the last message is yours and was sent", () => {
    const threads = [
      { id: "T1", messages: [you(), claude()] },
      { id: "T2", messages: [you(), claude(), you()] },
      { id: "T3", messages: [you(false)] },
      { id: "T4", messages: [you()] },
    ];
    expect(awaiting(threads, ["T1", "T2", "T3", "T4", "T9"])).toEqual(["T2", "T4"]);
  });

  test("Stop: nothing owed → done; owed → block once with how to answer; still owed → copy the chat answer", () => {
    expect(stopDecision({ pending: [], stopHookActive: false, lastMessage: "x" })).toEqual({ kind: "done" });
    const block = stopDecision({ pending: ["T3"], stopHookActive: false, lastMessage: "x" });
    expect(block.kind).toBe("block");
    expect((block as any).reason).toContain("geam reply T3");
    const post = stopDecision({ pending: ["T3"], stopHookActive: true, lastMessage: "It is passed as settings." });
    expect(post.kind).toBe("post");
    expect((post as any).text).toContain("It is passed as settings.");
    expect((post as any).text).toContain("copied");
  });

  test("the copy is the answer given before the block, not Claude's reaction to the hook", () => {
    const post = stopDecision({ pending: ["T3"], stopHookActive: true, lastMessage: "I won't post it, as you asked.", answerBefore: "Nothing imports it." });
    expect((post as any).text).toContain("Nothing imports it.");
    expect((post as any).text).not.toContain("I won't post it");
    const none = stopDecision({ pending: ["T3"], stopHookActive: true, lastMessage: "Only now.", answerBefore: "  " });
    expect((none as any).text).toContain("Only now.");
  });
});

// ---- the container side of the Stop hook: `bun run src/cli.ts hook-stop <ids>` against a running review


describe("cli hook-stop: what the Stop hook does inside the review's container", async () => {
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: reviewState() });
  afterAll(() => srv.stop());
  const env = { GEAM_PORT: String(srv.port), GEAM_TOKEN: "tok" };
  const stop = (active: boolean, said = "") =>
    JSON.stringify({ session_id: "s1", hook_event_name: "Stop", stop_hook_active: active, last_assistant_message: said });
  const thread = async (id: string) =>
    (await (await fetch(`http://127.0.0.1:${srv.port}/api/threads`, { headers: { "x-geam-token": "tok" } })).json()).threads.find((t: any) => t.id === id);

  test("a thread still waiting keeps Claude going, with how to answer it", async () => {
    const r = await runCli(["hook-stop", "T1", "T2", "T3"], stop(false, "It is passed as settings."), env);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("geam reply T1");
    expect(out.reason).not.toContain("T2");
    expect((await thread("T1")).messages).toHaveLength(1); // nothing posted yet
  });

  test("stopping again without answering: Claude's chat answer is copied into the page", async () => {
    const r = await runCli(["hook-stop", "T1", "T2", "T3"], stop(true, "It is passed as settings."), env);
    expect(r).toMatchObject({ code: 0, out: "" });
    const last = (await thread("T1")).messages.at(-1);
    expect(last.author).toBe("claude");
    expect(last.text).toContain("It is passed as settings.");
    expect(last.text).toContain("copied");
    expect((await thread("T3")).messages).toHaveLength(1); // kept back: not Claude's to answer
  });

  test("nothing waiting: no output, so Claude stops", async () => {
    const r = await runCli(["hook-stop", "T1", "T2", "T3"], stop(false, "anything"), env);
    expect(r).toMatchObject({ code: 0, out: "" });
  });

  test("a review it cannot reach fails without a block (the hook must never trap Claude)", async () => {
    const r = await runCli(["hook-stop", "T1"], stop(false), { GEAM_PORT: "1", GEAM_TOKEN: "tok" });
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
  });
});

test("the question names the review by its name on the host (the container only sees /state)", async () => {
  const sock = join(mkdtempSync(join(tmpdir(), "geam-")), "herdr.sock");
  const prompts: string[] = [];
  const herdr = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      if (!buf.includes("\n")) return;
      const req = JSON.parse(buf.trim());
      prompts.push(req.params.text);
      c.end(JSON.stringify({ id: req.id, result: { type: "ok" } }) + "\n");
    });
  });
  await new Promise<void>((r) => herdr.listen(sock, r));
  const stateDir = join(mkdtempSync(join(tmpdir(), "geam-")), "state"); // as in the container
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir, review: "ba9876543210", herdrSocket: sock, pane: "w1:p1" });
  try {
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/threads`, {
      method: "POST",
      headers: { "x-geam-token": "tok", "content-type": "application/json" },
      body: JSON.stringify({ path: "pkg/main.py", side: "new", line: 1, endLine: 1, text: "why?" }),
    });
    expect((await r.json()).sendError).toBeNull();
    expect(prompts.at(-1)!.split("\n").at(-1)).toBe("geam: review ba9876543210, threads T1");
  } finally {
    srv.stop();
    herdr.close();
  }
});

test("cli hook-stop after a block: bin/geam sends the stop before it too, and that answer is the one copied", async () => {
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: reviewState() }); // T1 waits
  try {
    const stop = (active: boolean, said: string) => ({ session_id: "s1", stop_hook_active: active, last_assistant_message: said });
    const wrapped = JSON.stringify({ before: stop(false, "Nothing imports it."), now: stop(true, "I won't post it, as you asked.") });
    const r = await runCli(["hook-stop", "T1"], wrapped, { GEAM_PORT: String(srv.port), GEAM_TOKEN: "tok" });
    expect(r).toMatchObject({ code: 0, out: "" });
    const { threads } = await (await fetch(`http://127.0.0.1:${srv.port}/api/threads`, { headers: { "x-geam-token": "tok" } })).json();
    const text = threads.find((t: any) => t.id === "T1").messages.at(-1).text;
    expect(text).toContain("Nothing imports it.");
    expect(text).not.toContain("I won't post it");
  } finally {
    srv.stop();
  }
});
