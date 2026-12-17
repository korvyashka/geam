import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postMessage } from "../../src/server/messaging";
import { transportFor } from "../../src/server/transport";

/** A stand-in for a Claude session's inbox: it records each line and, like the real one, answers nothing. */
async function fakeInbox(): Promise<{ sock: string; lines: () => any[]; srv: Server }> {
  const sock = join(mkdtempSync(join(tmpdir(), "geam-")), "cc.sock");
  const got: string[] = [];
  const srv = createServer((c) => {
    let buf = "";
    c.on("data", (d) => (buf += d.toString()));
    c.on("end", () => got.push(...buf.split("\n").filter(Boolean)));
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  return { sock, lines: () => got.map((l) => JSON.parse(l)), srv };
}

/** A fake herdr that records the requests it gets. */
async function fakeHerdr(): Promise<{ sock: string; got: any[]; srv: Server }> {
  const sock = join(mkdtempSync(join(tmpdir(), "geam-")), "herdr.sock");
  const got: any[] = [];
  const srv = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      if (!buf.includes("\n")) return;
      const req = JSON.parse(buf.trim());
      got.push(req);
      c.end(JSON.stringify({ id: req.id, result: { type: "ok" } }) + "\n");
    });
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  return { sock, got, srv };
}

const settle = () => Bun.sleep(50);

test("a message to the session's socket: the auth line, then one user message line", async () => {
  const inbox = await fakeInbox();
  await postMessage(inbox.sock, "tok123", "hello\nworld");
  await settle();
  inbox.srv.close();
  expect(inbox.lines()).toEqual([
    { type: "auth", token: "tok123" },
    { type: "user", message: { role: "user", content: "hello\nworld" } },
  ]);
});

test("without a token the message goes alone (Linux and macOS take it unauthenticated)", async () => {
  const inbox = await fakeInbox();
  await postMessage(inbox.sock, undefined, "hi");
  await settle();
  inbox.srv.close();
  expect(inbox.lines()).toEqual([{ type: "user", message: { role: "user", content: "hi" } }]);
});

test("a socket nobody listens on is an error, not a silent success", async () => {
  const dead = join(mkdtempSync(join(tmpdir(), "geam-")), "gone.sock");
  await expect(postMessage(dead, "t", "hi")).rejects.toThrow();
});

test("transport: the messaging socket when geam start got one, even with herdr there too", async () => {
  const inbox = await fakeInbox();
  const herdr = await fakeHerdr();
  const t = transportFor({ messagingSocket: inbox.sock, messagingToken: "k", herdrSocket: herdr.sock, pane: "w1:p1" });
  expect(t?.kind).toBe("socket");
  await t!.send("q");
  await settle();
  inbox.srv.close();
  herdr.srv.close();
  expect(inbox.lines().at(-1)).toEqual({ type: "user", message: { role: "user", content: "q" } });
  expect(herdr.got).toEqual([]);
});

test("transport: herdr when there is no messaging socket", async () => {
  const herdr = await fakeHerdr();
  const t = transportFor({ herdrSocket: herdr.sock, pane: "w1:p1" });
  expect(t?.kind).toBe("herdr");
  await t!.send("q");
  herdr.srv.close();
  expect(herdr.got.map((r) => r.method)).toEqual(["agent.prompt"]);
});

test("transport: none without a socket or a herdr pane", () => {
  expect(transportFor({})).toBeNull();
  expect(transportFor({ herdrSocket: "/x.sock" })).toBeNull();
  expect(transportFor({ messagingToken: "k" })).toBeNull();
});

test("transport: a dead messaging socket (the session restarted) falls back to herdr when it is there", async () => {
  const herdr = await fakeHerdr();
  const dead = join(mkdtempSync(join(tmpdir(), "geam-")), "gone.sock");
  const t = transportFor({ messagingSocket: dead, messagingToken: "k", herdrSocket: herdr.sock, pane: "w1:p1" });
  await t!.send("q");
  herdr.srv.close();
  expect(herdr.got.map((r) => r.method)).toEqual(["agent.prompt"]);
});

test("transport: a dead messaging socket without herdr says the session is gone", async () => {
  const dead = join(mkdtempSync(join(tmpdir(), "geam-")), "gone.sock");
  const t = transportFor({ messagingSocket: dead });
  await expect(t!.send("q")).rejects.toThrow(/Claude session/);
});

test("server: a question goes to the messaging socket, and /api/info names the transport for the page's pill", async () => {
  const { startServer } = await import("../../src/server/main");
  const { makeFixture } = await import("./helpers");
  const inbox = await fakeInbox();
  const stateDir = join(mkdtempSync(join(tmpdir(), "geam-")), "state");
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir, review: "r1", messagingSocket: inbox.sock, messagingToken: "k" });
  const headers = { "x-geam-token": "tok", "content-type": "application/json" };
  try {
    const info = await (await fetch(`http://127.0.0.1:${srv.port}/api/info`, { headers })).json();
    expect(info).toMatchObject({ attached: true, transport: "socket" });
    const r = await fetch(`http://127.0.0.1:${srv.port}/api/threads`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: "pkg/main.py", side: "new", line: 1, endLine: 1, text: "why?" }),
    });
    expect((await r.json()).sendError).toBeNull();
    await settle();
    const [auth, msg] = inbox.lines();
    expect(auth).toEqual({ type: "auth", token: "k" });
    expect(msg.message.content).toStartWith("[geam review] T1 on pkg/main.py line 1:\nwhy?");
    expect(msg.message.content.split("\n").at(-1)).toBe("geam: review r1, threads T1");
  } finally {
    srv.stop();
    inbox.srv.close();
  }
});

test("server: /api/info says herdr, or no transport at all", async () => {
  const { startServer } = await import("../../src/server/main");
  const { makeFixture } = await import("./helpers");
  const repo = makeFixture();
  for (const [extra, transport] of [[{ herdrSocket: "/x.sock", pane: "w1:p1" }, "herdr"], [{}, null]] as const) {
    const srv = await startServer({ repo, port: 0, token: "tok", stateDir: mkdtempSync(join(tmpdir(), "geam-")), ...extra });
    try {
      const info = await (await fetch(`http://127.0.0.1:${srv.port}/api/info`, { headers: { "x-geam-token": "tok" } })).json();
      expect(info).toMatchObject({ attached: transport !== null, transport });
    } finally {
      srv.stop();
    }
  }
});
