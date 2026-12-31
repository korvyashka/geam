// A send goes out once: the page gives each send an id, and the server does a repeat of it (a second tap, a retry
// after a lost answer) not again, and answers it as it answered the first.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

const repo = makeFixture();
const stops: (() => unknown)[] = [];
afterEach(() => stops.splice(0).forEach((stop) => stop()));

/** A session's herdr that takes its time over each prompt and keeps it; `down` refuses them. */
async function session(slowMs = 100) {
  const s = { sock: join(mkdtempSync(join(tmpdir(), "geam-")), "herdr.sock"), prompts: [] as string[], down: false };
  const srv: Server = createServer((c) => {
    let buf = "";
    c.on("data", async (d) => {
      buf += d.toString();
      if (!buf.includes("\n")) return;
      const req = JSON.parse(buf.trim());
      await Bun.sleep(slowMs);
      if (!s.down) s.prompts.push(req.params.text);
      c.end(JSON.stringify(s.down ? { id: req.id, error: { message: "pane is gone" } } : { id: req.id, result: {} }) + "\n");
    });
  });
  await new Promise<void>((r) => srv.listen(s.sock, r));
  stops.push(() => srv.close());
  return s;
}

async function review(sock: string, stateDir = mkdtempSync(join(tmpdir(), "geam-state-"))) {
  const srv = await startServer({ repo, port: 0, token: "tok", stateDir, herdrSocket: sock, pane: "w1:p1" });
  stops.push(() => srv.stop());
  const headers = { "x-geam-token": "tok", "content-type": "application/json" };
  const url = `http://127.0.0.1:${srv.port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const threads = async () => (await (await fetch(`${url}/api/threads`, { headers })).json()).threads as any[];
  return { post, threads, stateDir, stop: () => srv.stop() };
}
const comment = (text: string, extra: object = {}) => ({ path: "pkg/main.py", side: "new", line: 5, endLine: 5, text, ...extra });

test("a new thread posted three times at once with one id is one thread and one prompt", async () => {
  const s = await session();
  const r = await review(s.sock);
  const all = await Promise.all([1, 2, 3].map(() => r.post("/api/threads", comment("why?", { sendId: "new-thread-1" }))));
  expect(all.map((a) => [a.status, a.body.id, a.body.sendError])).toEqual(Array(3).fill([200, "T1", null]));
  expect(await r.threads()).toHaveLength(1);
  expect(s.prompts).toHaveLength(1);
});

test("a reply repeated after its answer was lost is one message, and the repeat gets the thread as it is now", async () => {
  const s = await session(0);
  const r = await review(s.sock);
  await r.post("/api/threads", comment("why?", { sendId: "reply-start" }));
  const reply = { text: "and then?", send: true, sendId: "reply-1" };
  await r.post("/api/threads/T1/messages", reply);
  await r.post("/internal/reply", { id: "T1", text: "because" });
  const again = await r.post("/api/threads/T1/messages", reply);
  expect(again.status).toBe(200);
  expect(again.body.sendError).toBeNull();
  expect(again.body.messages.map((m: any) => m.text)).toEqual(["why?", "and then?", "because"]);
  expect(s.prompts).toHaveLength(2);
});

test("Comment only, Send on a kept-back comment and Finish review, each repeated, happen once", async () => {
  const s = await session();
  const r = await review(s.sock);
  const twice = (path: string, body: unknown) => Promise.all([r.post(path, body), r.post(path, body)]);
  await twice("/api/threads", comment("kept", { send: false, sendId: "note-1" }));
  await twice("/api/threads/T1/messages", { text: "kept too", send: false, sendId: "note-2" });
  expect((await r.threads()).map((t) => t.messages.length)).toEqual([2]);
  expect(s.prompts).toHaveLength(0);

  const sent = await twice("/api/threads/T1/send", { sendId: "send-kept-1" });
  expect(sent.map((x) => [x.status, x.body.id, x.body.sendError])).toEqual(Array(2).fill([200, "T1", null]));
  expect(s.prompts).toHaveLength(1);

  await r.post("/api/threads", comment("for the end", { send: false, sendId: "note-3" }));
  const done = await twice("/api/finish", { sendId: "finish-1" });
  done.push(await r.post("/api/finish", { sendId: "finish-1" }));
  expect(done.map((x) => x.body)).toEqual(Array(3).fill({ count: 1, sendError: null }));
  expect(s.prompts).toHaveLength(2);
});

test("the ids outlive a restart of the server", async () => {
  const s = await session(0);
  const first = await review(s.sock);
  await first.post("/api/threads", comment("why?", { sendId: "before-restart" }));
  first.stop();
  const second = await review(s.sock, first.stateDir);
  expect((await second.post("/api/threads", comment("why?", { sendId: "before-restart" }))).body.id).toBe("T1");
  expect(await second.threads()).toHaveLength(1);
  expect(s.prompts).toHaveLength(1);
});

test("a finish that did not reach Claude runs again under the same id; a comment that was stored is not stored twice", async () => {
  const s = await session(0);
  const r = await review(s.sock);
  s.down = true;
  const kept = comment("why?", { sendId: "while-down" });
  expect((await r.post("/api/threads", kept)).body.sendError).toContain("pane is gone");
  expect((await r.post("/api/threads", kept)).body.sendError).toContain("pane is gone");
  expect(await r.threads()).toHaveLength(1);
  expect((await r.post("/api/finish", { sendId: "finish-down" })).body.sendError).toContain("pane is gone");
  s.down = false;
  expect((await r.post("/api/finish", { sendId: "finish-down" })).body).toEqual({ count: 1, sendError: null });
  expect(s.prompts).toHaveLength(1);
});

test("a request that was refused is not remembered; one without an id, or with another, is a send of its own", async () => {
  const s = await session(0);
  const r = await review(s.sock);
  const bad = { ...comment("x", { sendId: "refused-1" }), path: "../../etc/passwd" };
  expect((await r.post("/api/threads", bad)).status).toBe(400);
  expect((await r.post("/api/threads", comment("same", { sendId: "refused-1" }))).status).toBe(200);
  await r.post("/api/threads", comment("same", { sendId: "another-1" }));
  await r.post("/api/threads", comment("same"));
  await r.post("/api/threads", comment("same"));
  await r.post("/api/threads", comment("same", { sendId: { not: "an id" } }));
  expect(await r.threads()).toHaveLength(5);
  expect(s.prompts).toHaveLength(5);
  // an id is kept, the text is not
  expect(readFileSync(join(r.stateDir, "sends.json"), "utf8")).not.toContain("same");
});

test("the repeat of a comment deleted meanwhile does not bring it back", async () => {
  const s = await session(0);
  const r = await review(s.sock);
  await r.post("/api/threads", comment("why?", { sendId: "deleted-1" }));
  await r.post("/api/threads/T1/delete", {});
  expect((await r.post("/api/threads", comment("why?", { sendId: "deleted-1" }))).status).toBe(404);
  expect(await r.threads()).toHaveLength(0);
});

test("Finish review while a comment is on its way to Claude does not send that comment too", async () => {
  const s = await session(200);
  const r = await review(s.sock);
  const sent = r.post("/api/threads", comment("on its way", { sendId: "on-its-way" }));
  while (!(await r.threads()).length) await Bun.sleep(5);
  const done = await r.post("/api/finish", { sendId: "finish-meanwhile" });
  expect((await sent).body.sendError).toBeNull();
  expect(done.body).toEqual({ count: 0, sendError: null });
  expect(s.prompts.filter((p) => p.includes("on its way"))).toHaveLength(1);
});

test("the message sent with Finish review goes once, in the one prompt with the comments, or alone", async () => {
  const s = await session();
  const r = await review(s.sock);
  await r.post("/api/threads", comment("for the end", { send: false }));
  const body = { sendId: "note-1", text: "  Nice.\nShip it?  " };
  const done = [...(await Promise.all([r.post("/api/finish", body), r.post("/api/finish", body)])), await r.post("/api/finish", body)];
  expect(done.map((x) => x.body)).toEqual(Array(3).fill({ count: 1, sendError: null, note: true }));
  expect(s.prompts).toHaveLength(1);
  expect(s.prompts[0]).toContain("\nNice.\nShip it?\n");
  expect(s.prompts[0]).toContain("for the end");
  await r.post("/api/finish", { sendId: "note-2", text: "one more thing" });
  expect(s.prompts).toHaveLength(2);
  expect(s.prompts[1]).toContain("one more thing");
  // blank: as without one
  expect((await r.post("/api/finish", { sendId: "note-3", text: " \n" })).body).toEqual({ count: 0, sendError: null });
  expect(s.prompts[2]).toBe("[geam review] Review finished: no further comments.");
});

test("a finish tried again with comments added since: the message goes only if it had not arrived", async () => {
  const s = await session(0);
  const r = await review(s.sock);
  const text = "overall: fine";
  await r.post("/api/finish", { sendId: "try-1", text }); // arrived, its answer was lost
  await r.post("/api/threads", comment("added since", { send: false }));
  expect((await r.post("/api/finish", { sendId: "try-2", text, before: ["try-1"] })).body).toEqual({ count: 1, sendError: null, note: true });
  expect(s.prompts).toHaveLength(2);
  expect(s.prompts[1]).toContain("added since");
  expect(s.prompts[1]).not.toContain(text);
  // a first try that never arrived, and one Claude did not get
  s.down = true;
  await r.post("/api/finish", { sendId: "try-3", text });
  s.down = false;
  await r.post("/api/finish", { sendId: "try-5", text, before: ["try-3", "try-4"] });
  expect(s.prompts).toHaveLength(3);
  expect(s.prompts[2]).toContain(text);
});
