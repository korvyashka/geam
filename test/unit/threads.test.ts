import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadStore } from "../../src/server/threads";

test("threads get short ids, keep messages and survive a restart", () => {
  const file = join(mkdtempSync(join(tmpdir(), "geam-")), "threads.json");
  const a = new ThreadStore(file);
  const t1 = a.create({ path: "pkg/main.py", side: "new", line: 5, endLine: 5 }, "why upper?");
  const t2 = a.create({ path: "pkg/util.py", side: "new", line: 1, endLine: 3 }, "ok");
  expect([t1.id, t2.id]).toEqual(["T1", "T2"]);
  a.addMessage("T1", "claude", "so callers can shout");
  const b = new ThreadStore(file);
  expect(b.get("T1")?.messages.map((m) => [m.author, m.text])).toEqual([
    ["you", "why upper?"],
    ["claude", "so callers can shout"],
  ]);
  expect(b.create({ path: "x", side: "new", line: 1, endLine: 1 }, "q").id).toBe("T3");
});

test("comments kept back are collected once for Finish review, then count as sent", () => {
  const s = new ThreadStore(join(mkdtempSync(join(tmpdir(), "geam-")), "threads.json"));
  s.create({ path: "a.py", side: "new", line: 1, endLine: 1 }, "rename this", { sent: false });
  s.create({ path: "b.py", side: "new", line: 2, endLine: 2 }, "asked already", { sent: true });
  s.addMessage("T2", "you", "and this too", { sent: false });
  expect(s.unsent().map(({ thread, messages }) => [thread.id, messages.map((m) => m.text)])).toEqual([
    ["T1", ["rename this"]],
    ["T2", ["and this too"]],
  ]);
  s.markSent();
  expect(s.unsent()).toEqual([]);
});

test("your own messages can be edited, Claude's cannot; a thread can be deleted", () => {
  const s = new ThreadStore(join(mkdtempSync(join(tmpdir(), "geam-")), "threads.json"));
  s.create({ path: "a.py", side: "new", line: 1, endLine: 1 }, "typo hre");
  s.addMessage("T1", "claude", "answer");
  expect(s.editMessage("T1", 0, "typo here").messages[0]).toMatchObject({ text: "typo here", edited: true });
  expect(() => s.editMessage("T1", 1, "not mine")).toThrow();
  s.delete("T1");
  expect(s.get("T1")).toBeUndefined();
});

test("an old unanswered message with no sent mark counts as not sent, so it is not 'waiting' for ever", () => {
  const file = join(mkdtempSync(join(tmpdir(), "geam-")), "threads.json");
  writeFileSync(
    file,
    JSON.stringify([
      { id: "T1", path: "a.py", side: "new", line: 1, endLine: 1, status: "open", createdAt: "x", messages: [{ author: "you", text: "lost", at: "x" }] },
      {
        id: "T2", path: "b.py", side: "new", line: 1, endLine: 1, status: "open", createdAt: "x",
        messages: [{ author: "you", text: "asked", at: "x" }, { author: "claude", text: "answered", at: "x" }],
      },
    ]),
  );
  const s = new ThreadStore(file);
  expect(s.get("T1")!.messages[0].sent).toBe(false);
  expect(s.get("T2")!.messages[0].sent).toBe(true);
});

test("resolving keeps the code under the thread; a change after it is marked until resolved again, dismissed or reopened", () => {
  const s = new ThreadStore(join(mkdtempSync(join(tmpdir(), "geam-")), "threads.json"));
  s.create({ path: "a.py", side: "new", line: 1, endLine: 1 }, "hm", { code: "x = 1" });
  expect(s.setStatus("T1", "resolved", "x = 1")).toMatchObject({ status: "resolved", resolvedCode: "x = 1" });
  expect(s.codeChanged("T1").changedSinceResolved).toBeString();
  expect(s.setStatus("T1", "resolved", "x = 2")).toMatchObject({ resolvedCode: "x = 2" });
  expect(s.get("T1")!.changedSinceResolved).toBeUndefined();
  s.codeChanged("T1");
  expect(s.dismissChange("T1", "x = 3")).toMatchObject({ status: "resolved", resolvedCode: "x = 3" });
  expect(s.get("T1")!.changedSinceResolved).toBeUndefined();
  s.codeChanged("T1");
  const open = s.setStatus("T1", "open");
  expect(open.resolvedCode).toBeUndefined();
  expect(open.changedSinceResolved).toBeUndefined();
  // a reply of yours reopens it, and the mark goes with that too
  s.setStatus("T1", "resolved", "x = 3");
  s.codeChanged("T1");
  expect(s.addMessage("T1", "you", "again").changedSinceResolved).toBeUndefined();
});
