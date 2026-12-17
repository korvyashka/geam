// Claude's status in the review: one short line the page shows beside the mascot ("working on T3, T5 queued",
// "editing app.ts", "done"). The hooks send it (bin/geam, src/cli.ts); the server keeps the last one and
// pushes it to the page.
import { afterAll, describe, expect, test } from "bun:test";
import { startServer } from "../../src/server/main";
import { finished, oneLine, statusLine, workingOn } from "../../src/server/status";
import { makeFixture, reviewState, runCli } from "./helpers";

describe("the words", () => {
  test("working on the threads of the prompt; done, or which were answered", () => {
    expect(workingOn(["T3"])).toBe("working on T3");
    expect(workingOn(["T3", "T4"])).toBe("working on T3, T4");
    expect(finished([])).toBe("done");
    expect(finished(["T3"])).toBe("answered T3");
    expect(finished(["T3", "T5"])).toBe("answered T3, T5");
  });

  test("a status is one short line: no newlines or control characters, at most 80 characters", () => {
    expect(oneLine("running\n tests\t now\u0007")).toBe("running tests now");
    expect(oneLine("x".repeat(200))).toHaveLength(80);
    expect(oneLine("x".repeat(200)).endsWith("…")).toBe(true);
    expect(oneLine(42 as unknown as string)).toBe("");
  });

  test("the page's line: the status, then the other threads still waiting as queued; nothing queued once done", () => {
    const s = { text: "working on T3", working: ["T3"], done: false, at: "" };
    expect(statusLine(s, ["T3", "T5"])).toBe("working on T3, T5 queued");
    expect(statusLine(s, ["T3", "T5", "T6"])).toBe("working on T3, T5, T6 queued");
    expect(statusLine({ ...s, text: "editing app.ts" }, ["T3", "T5"])).toBe("editing app.ts, T5 queued");
    expect(statusLine(s, ["T3"])).toBe("working on T3");
    expect(statusLine({ ...s, text: "done", working: [], done: true }, ["T7"])).toBe("done");
    expect(statusLine(null, ["T3"])).toBe("");
  });
});

describe("the server keeps the last status and pushes it to the page", async () => {
  // reviewState: T1 waits for Claude, T2 is answered, T3 was kept back
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: reviewState() });
  afterAll(() => srv.stop());
  const url = `http://127.0.0.1:${srv.port}`;
  const H = { "x-geam-token": "tok", "content-type": "application/json" };
  const say = (body: unknown, headers: Record<string, string> = H) =>
    fetch(`${url}/internal/status`, { method: "POST", headers, body: JSON.stringify(body) });
  const now = async () => (await (await fetch(`${url}/api/status`, { headers: H })).json()).status;
  const socket = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?t=tok`);
    const got: any[] = [];
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)));
    await new Promise((r) => (ws.onopen = r));
    await Bun.sleep(50);
    return { ws, got, statuses: () => got.filter((m) => m.type === "status").map((m) => m.status) };
  };

  test("none to begin with", async () => {
    expect(await now()).toBeNull();
  });

  test("only with the review's token", async () => {
    expect((await say({ text: "x" }, { "content-type": "application/json" })).status).toBe(401);
    expect(await now()).toBeNull();
  });

  test("a prompt: working on its threads, pushed to every open page", async () => {
    const { ws, statuses } = await socket();
    expect((await say({ working: ["T1"] })).status).toBe(200);
    await Bun.sleep(50);
    ws.close();
    expect(statuses()).toEqual([expect.objectContaining({ text: "working on T1", working: ["T1"], done: false })]);
    expect(await now()).toMatchObject({ text: "working on T1", working: ["T1"], done: false });
  });

  test("a tool's phrase keeps the threads being worked on; it is cleaned to one short line", async () => {
    await say({ text: "editing\napp.ts" });
    expect(await now()).toMatchObject({ text: "editing app.ts", working: ["T1"], done: false });
    expect((await say({ text: "" })).status).toBe(400);
    expect((await say({ nonsense: 1 })).status).toBe(400);
    expect((await now()).text).toBe("editing app.ts");
  });

  test("a page that connects gets the status at once, after the hello", async () => {
    const { ws, got } = await socket();
    ws.close();
    expect(got.map((m) => m.type)).toEqual(["hello", "status"]);
    expect(got[1].status.text).toBe("editing app.ts");
  });

  test("done: which of the threads have Claude's answer now; a page that connects later is not told", async () => {
    await say({ done: true, ids: ["T1", "T2"] });
    expect(await now()).toMatchObject({ text: "answered T2", working: [], done: true });
    await say({ done: true, ids: ["T1"] });
    expect(await now()).toMatchObject({ text: "done", done: true });
    const { ws, got } = await socket();
    ws.close();
    expect(got.map((m) => m.type)).toEqual(["hello"]);
  });
});

test("cli hook-stop: when Claude may stop, the review is told it is done; not while it is kept going", async () => {
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: reviewState() }); // T1 waits
  try {
    const env = { GEAM_PORT: String(srv.port), GEAM_TOKEN: "tok" };
    const now = async () => (await (await fetch(`http://127.0.0.1:${srv.port}/api/status`, { headers: { "x-geam-token": "tok" } })).json()).status;
    const stop = (active: boolean) => JSON.stringify({ session_id: "s1", stop_hook_active: active, last_assistant_message: "It is a cap." });
    await runCli(["hook-stop", "T1", "T2"], stop(false), env); // blocked: Claude goes on
    expect(await now()).toBeNull();
    await runCli(["hook-stop", "T1", "T2"], stop(true), env); // the chat answer is copied: T1 and T2 answered
    expect(await now()).toMatchObject({ text: "answered T1, T2", done: true });
  } finally {
    srv.stop();
  }
});
