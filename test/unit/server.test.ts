import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieName, startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

describe("server", async () => {
  const repo = makeFixture();
  const state = mkdtempSync(join(tmpdir(), "geam-state-"));
  const site = join(mkdtempSync(join(tmpdir(), "geam-venv-")), "site-packages");
  mkdirSync(join(site, "lib1"), { recursive: true });
  writeFileSync(join(site, "lib1/__init__.py"), "def helper():\n    pass\n");
  const srv = await startServer({ repo, port: 0, token: "tok", stateDir: state, extraPaths: [site] });
  const url = `http://127.0.0.1:${srv.port}`;
  const auth = { headers: { "x-geam-token": "tok" } };
  afterAll(() => srv.stop());

  test("refuses requests without the token", async () => {
    expect((await fetch(`${url}/api/files`)).status).toBe(401);
  });

  test("the cookie is the review's own: another review on the same host does not overwrite it", async () => {
    const page = await fetch(`${url}/?t=tok`);
    const set = page.headers.get("set-cookie") ?? "";
    expect(set).toStartWith(`${cookieName("tok")}=tok;`);
    expect(cookieName("tok")).not.toBe(cookieName("other"));
    const withCookie = (c: string) => fetch(`${url}/api/info`, { headers: { cookie: c } });
    // the browser sends both reviews' cookies to either port
    expect((await withCookie(`${cookieName("other")}=other; ${cookieName("tok")}=tok`)).status).toBe(200);
    expect((await withCookie(`${cookieName("other")}=other`)).status).toBe(401);
    // named after the tool, and only the review's own name lets in (no shared fallback name)
    expect(cookieName("tok")).toMatch(/^geam_[0-9a-f]{12}$/);
    expect((await withCookie(`geam_token=tok`)).status).toBe(401);
  });

  test("tells the page its build, in /api/info and in the hello on every connection", async () => {
    const info = await (await fetch(`${url}/api/info`, auth)).json();
    expect(info.build).toBeTruthy();
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?t=tok`);
    const hello = await new Promise<any>((resolve) => (ws.onmessage = (e) => resolve(JSON.parse(String(e.data)))));
    ws.close();
    expect(hello).toEqual({ type: "hello", build: info.build });
  });

  test("lists files and serves both sides", async () => {
    const files = await (await fetch(`${url}/api/files`, auth)).json();
    expect(files.files.map((f: any) => f.path)).toContain("pkg/main.py");
    const c = await (await fetch(`${url}/api/content?path=pkg/main.py`, auth)).json();
    expect(c.old).toContain("greet(\"world\")");
    expect(c.new).toContain("shout(\"world\")");
  });

  test("the list has a print of each file's text, for the copies a page keeps; a file past max is refused", async () => {
    const { files } = await (await fetch(`${url}/api/files`, auth)).json();
    for (const f of files) expect(f.print).toMatch(/^([0-9a-f]{40}|deleted)$/);
    expect((await fetch(`${url}/api/content?path=pkg/main.py&max=100000`, auth)).status).toBe(200);
    for (const p of ["content", "file"]) expect([p, (await fetch(`${url}/api/${p}?path=pkg/main.py&max=20`, auth)).status]).toEqual([p, 413]);
  });

  test("reads installed packages too, but nothing else outside the repo", async () => {
    const ok = await fetch(`${url}/api/file?path=${encodeURIComponent(join(site, "lib1/__init__.py"))}`, auth);
    expect(ok.status).toBe(200);
    expect((await ok.json()).text).toContain("def helper");
    expect((await fetch(`${url}/api/file?path=/etc/passwd`, auth)).status).toBe(400);
    expect((await fetch(`${url}/api/file?path=${encodeURIComponent("../../etc/passwd")}`, auth)).status).toBe(400);
  });

  test("a reply from the session lands in the thread and is pushed to the page", async () => {
    const created = await (
      await fetch(`${url}/api/threads`, {
        method: "POST",
        headers: { "x-geam-token": "tok", "content-type": "application/json" },
        body: JSON.stringify({ path: "pkg/main.py", side: "new", line: 5, endLine: 5, text: "why?" }),
      })
    ).json();
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?t=tok`);
    const pushed = new Promise<any>((resolve) => {
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type === "thread" && m.thread.messages.length === 2) resolve(m);
      };
    });
    await new Promise((r) => (ws.onopen = r));
    const r = await fetch(`${url}/internal/reply`, {
      method: "POST",
      headers: { "x-geam-token": "tok", "content-type": "application/json" },
      body: JSON.stringify({ id: created.id, text: "because" }),
    });
    expect(r.status).toBe(200);
    const m = await pushed;
    expect(m.thread.messages[1]).toMatchObject({ author: "claude", text: "because" });
    ws.close();
  });

  test("a file edit tells the page to refresh", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?t=tok`);
    const changed = new Promise<any>((resolve) => {
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type === "files-changed") resolve(m);
      };
    });
    await new Promise((r) => (ws.onopen = r));
    appendFileSync(join(repo, "pkg/main.py"), "\n# edited\n");
    const m = await Promise.race([changed, Bun.sleep(5000).then(() => null)]);
    expect(m).not.toBeNull();
    ws.close();
  });

  const post = (path: string, body: unknown) =>
    fetch(`${url}${path}`, { method: "POST", headers: { "x-geam-token": "tok", "content-type": "application/json" }, body: JSON.stringify(body) });
  const fileInfo = async (path: string) => (await (await fetch(`${url}/api/files`, auth)).json()).files.find((f: any) => f.path === path);

  test("Viewed sticks to a file until the file changes, like GitHub", async () => {
    expect((await fileInfo("pkg/util.py")).viewed).toBe(false);
    expect((await post("/api/viewed", { path: "pkg/util.py", viewed: true })).status).toBe(200);
    expect(await fileInfo("pkg/util.py")).toMatchObject({ viewed: true, changedSinceViewed: false });
    appendFileSync(join(repo, "pkg/util.py"), "\n# later edit\n");
    expect(await fileInfo("pkg/util.py")).toMatchObject({ viewed: false, changedSinceViewed: true });
    await post("/api/viewed", { path: "pkg/util.py", viewed: true });
    await post("/api/viewed", { path: "pkg/util.py", viewed: false });
    expect(await fileInfo("pkg/util.py")).toMatchObject({ viewed: false, changedSinceViewed: false });
  });

  test("lists every file of the repo for Ctrl+P, untracked included, .git not", async () => {
    const { files } = await (await fetch(`${url}/api/ls`, auth)).json();
    expect(files).toContain("pkg/util.py");
    expect(files).toContain("pkg/extra.py");
    expect(files.some((f: string) => f.startsWith(".git/"))).toBe(false);
  });

  test("searches the repo as plain text, case-insensitive, with line numbers", async () => {
    const { results } = await (await fetch(`${url}/api/search?q=${encodeURIComponent("GREET(")}`, auth)).json();
    expect(results).toContainEqual({ path: "pkg/main.py", line: expect.any(Number), text: expect.stringContaining("greet(") });
    expect(results.every((r: any) => r.text.toLowerCase().includes("greet("))).toBe(true);
    const none = await (await fetch(`${url}/api/search?q=${encodeURIComponent("no such text anywhere")}`, auth)).json();
    expect(none.results).toEqual([]);
  });

  test("a thread follows its code on disk, and is marked outdated when the code goes", async () => {
    writeFileSync(join(repo, "pkg/anchor.py"), "a = 1\nb = 2\n");
    const t = await (await post("/api/threads", { path: "pkg/anchor.py", side: "new", line: 2, endLine: 2, text: "why 2?", send: false })).json();
    const thread = async () => (await (await fetch(`${url}/api/threads`, auth)).json()).threads.find((x: any) => x.id === t.id);
    writeFileSync(join(repo, "pkg/anchor.py"), "# top\na = 1\nb = 2\n");
    await Bun.sleep(700);
    expect(await thread()).toMatchObject({ line: 3, outdated: false });
    writeFileSync(join(repo, "pkg/anchor.py"), "# top\na = 1\nb = 3\n");
    await Bun.sleep(700);
    expect(await thread()).toMatchObject({ line: 3, outdated: true });
  });

  test("a viewed file keeps its text then: the lines changed since come with its content; never-viewed files get none", async () => {
    writeFileSync(join(repo, "pkg/since.py"), "a = 1\nb = 2\nc = 3\n");
    await post("/api/viewed", { path: "pkg/since.py", viewed: true });
    const content = async (p: string) => (await fetch(`${url}/api/content?path=${p}`, auth)).json();
    expect((await content("pkg/since.py")).since).toEqual([]);
    writeFileSync(join(repo, "pkg/since.py"), "a = 1\nb = 20\nc = 3\nd = 4\n");
    expect((await content("pkg/since.py")).since).toEqual([[2, 2], [4, 4]]);
    expect(await fileInfo("pkg/since.py")).toMatchObject({ viewed: false, changedSinceViewed: true });
    expect((await content("pkg/main.py")).since).toEqual([]);
    // ticked again: a new look, nothing since
    await post("/api/viewed", { path: "pkg/since.py", viewed: true });
    expect((await content("pkg/since.py")).since).toEqual([]);
    // unticked: the look is forgotten
    writeFileSync(join(repo, "pkg/since.py"), "changed\n");
    await post("/api/viewed", { path: "pkg/since.py", viewed: false });
    expect((await content("pkg/since.py")).since).toEqual([]);
  });

  test("a resolved thread whose code changes afterwards is marked; dismissing or resolving again clears it", async () => {
    writeFileSync(join(repo, "pkg/resolved.py"), "a = 1\nb = 2\n");
    const t = await (await post("/api/threads", { path: "pkg/resolved.py", side: "new", line: 2, endLine: 2, text: "ok?", send: false })).json();
    const thread = async () => (await (await fetch(`${url}/api/threads`, auth)).json()).threads.find((x: any) => x.id === t.id);
    expect(await (await post(`/api/threads/${t.id}/status`, { status: "resolved" })).json()).toMatchObject({ resolvedCode: "b = 2" });
    // moved down, not changed: no mark
    writeFileSync(join(repo, "pkg/resolved.py"), "# top\na = 1\nb = 2\n");
    await Bun.sleep(700);
    expect((await thread()).changedSinceResolved).toBeUndefined();
    writeFileSync(join(repo, "pkg/resolved.py"), "# top\na = 1\nb = 3\n");
    await Bun.sleep(700);
    expect(await thread()).toMatchObject({ status: "resolved", line: 3, changedSinceResolved: expect.any(String) });
    expect((await post(`/api/threads/${t.id}/dismiss`, {})).status).toBe(200);
    expect(await thread()).toMatchObject({ status: "resolved", resolvedCode: "b = 3" });
    expect((await thread()).changedSinceResolved).toBeUndefined();
    writeFileSync(join(repo, "pkg/resolved.py"), "# top\na = 1\nb = 4\n");
    await Bun.sleep(700);
    expect((await thread()).changedSinceResolved).toBeString();
    await post(`/api/threads/${t.id}/status`, { status: "resolved" });
    expect(await thread()).toMatchObject({ status: "resolved", resolvedCode: "b = 4" });
    expect((await thread()).changedSinceResolved).toBeUndefined();
  });

  test("Finish review without a session says so and keeps the comments", async () => {
    await post("/api/threads", { path: "pkg/main.py", side: "new", line: 1, endLine: 1, text: "kept back", send: false });
    const r = await (await post("/api/finish", {})).json();
    expect(r.sendError).toContain("no Claude session");
    expect((await (await fetch(`${url}/api/threads`, auth)).json()).unsent).toBeGreaterThan(0);
  });

  test("sending one thread's kept-back comment: without a session it says so; with nothing kept back it refuses", async () => {
    const t = await (await post("/api/threads", { path: "pkg/main.py", side: "new", line: 1, endLine: 1, text: "kept back too", send: false })).json();
    const r = await (await post(`/api/threads/${t.id}/send`, {})).json();
    expect(r.sendError).toContain("no Claude session");
    const none = await post(`/api/threads/T999/send`, {});
    expect(none.status).toBe(404);
  });

  test("serves the bundled fonts without the token, and nothing outside them", async () => {
    const css = await fetch(`${url}/fonts/jetbrains-mono/400.css`);
    expect(css.status).toBe(200);
    const woff = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(await css.text())![1];
    expect((await fetch(`${url}/fonts/jetbrains-mono/files/${woff}`)).status).toBe(200);
    expect((await fetch(`${url}/fonts/inter/400.css`)).status).toBe(200);
    expect((await fetch(`${url}/fonts/..%2F..%2Fpackage.json`)).status).toBe(404);
  });
});
