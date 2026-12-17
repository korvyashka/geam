// The server's side of "thread → its fix": questions sent with track keep a snapshot; the answer carries the fix.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

describe("thread fix on the server", async () => {
  const repo = makeFixture();
  const state = mkdtempSync(join(tmpdir(), "geam-state-"));
  const srv = await startServer({ repo, port: 0, token: "tok", stateDir: state });
  const url = `http://127.0.0.1:${srv.port}`;
  afterAll(() => srv.stop());
  const post = async (path: string, body: unknown) =>
    (await fetch(`${url}${path}`, { method: "POST", headers: { "x-geam-token": "tok", "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const ask = (text: string, track: boolean, line = 1) => post("/api/threads", { path: "pkg/config.py", side: "new", line, endLine: line, text, track });
  const reply = (id: string, text: string) => post("/internal/reply", { id, text });
  const thread = async (id: string) => (await (await fetch(`${url}/api/threads`, { headers: { "x-geam-token": "tok" } })).json()).threads.find((t: any) => t.id === id);
  const answer = async (id: string) => (await thread(id)).messages.at(-1);

  test("asked with the experimental setting on: the answer carries the files changed meanwhile", async () => {
    const t = await ask("rename it?", true);
    writeFileSync(join(repo, "pkg/config.py"), 'NAME = "moon"\n');
    await reply(t.id, "done");
    const m = await answer(t.id);
    expect(m).toMatchObject({ author: "claude", text: "done" });
    expect(m.fix.files.map((f: any) => [f.path, f.status])).toEqual([["pkg/config.py", "M"]]);
    expect(m.fix.files[0].hunks[0].lines).toContain('+NAME = "moon"');
  });

  test("asked with it off: no snapshot, no fix", async () => {
    const t = await ask("and this?", false, 2);
    writeFileSync(join(repo, "pkg/config.py"), 'NAME = "sun"\n');
    await reply(t.id, "done");
    expect((await answer(t.id)).fix).toBeUndefined();
  });

  test("a follow-up (and Send on a kept-back comment) takes a new snapshot", async () => {
    const t = await ask("first", true, 3);
    await reply(t.id, "nothing to change");
    expect((await answer(t.id)).fix).toBeUndefined();
    await post(`/api/threads/${t.id}/messages`, { text: "now change it", track: true });
    writeFileSync(join(repo, "pkg/util.py"), "def greet(n):\n    return n\n");
    await reply(t.id, "changed");
    expect((await answer(t.id)).fix.files.map((f: any) => f.path)).toEqual(["pkg/util.py"]);

    await post(`/api/threads/${t.id}/messages`, { text: "kept back", send: false });
    await post(`/api/threads/${t.id}/send`, { track: true });
    writeFileSync(join(repo, "pkg/extra.py"), "EXTRA = 2\n");
    await reply(t.id, "again");
    expect((await answer(t.id)).fix.files.map((f: any) => f.path)).toEqual(["pkg/extra.py"]);
  });

  test("Finish review sends several at once: each answer says which threads share the change", async () => {
    const a = await post("/api/threads", { path: "pkg/main.py", side: "new", line: 1, endLine: 1, text: "one", send: false });
    const b = await post("/api/threads", { path: "pkg/main.py", side: "new", line: 2, endLine: 2, text: "two", send: false });
    await post("/api/finish", { track: true });
    writeFileSync(join(repo, "pkg/main.py"), "print('both')\n");
    await reply(a.id, "did both");
    await reply(b.id, "see the other");
    // (Finish also sends the earlier questions of this file: no session is attached here, so they stayed unsent)
    const withA = (await answer(a.id)).fix.together;
    const withB = (await answer(b.id)).fix.together;
    expect(withA).toContain(b.id);
    expect(withA).not.toContain(a.id);
    expect(withB).toContain(a.id);
    expect(withB).not.toContain(b.id);
  });

  test("a reply never moves a fix onto another message, and a thread's fix survives a restart", async () => {
    const t = await ask("persist?", true, 4);
    writeFileSync(join(repo, "pkg/config.py"), 'NAME = "stars"\n');
    await reply(t.id, "done");
    srv.stop();
    const again = await startServer({ repo, port: 0, token: "tok", stateDir: state });
    const r = await fetch(`http://127.0.0.1:${again.port}/api/threads`, { headers: { "x-geam-token": "tok" } });
    const saved = (await r.json()).threads.find((x: any) => x.id === t.id);
    again.stop();
    expect(saved.messages.at(-1).fix.files.map((f: any) => f.path)).toEqual(["pkg/config.py"]);
    expect(saved.messages[0].fix).toBeUndefined();
  });
});
