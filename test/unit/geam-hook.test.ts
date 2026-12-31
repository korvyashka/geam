// bin/geam on the host side of the hooks: `geam hook prompt|stop` with the hook's JSON on stdin, a fake
// STATE_ROOT and a fake `docker` on PATH that logs every call (and runs the real cli for `docker exec`).
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { startServer } from "../../src/server/main";
import { finishPrompt } from "../../src/server/prompt";
import { makeFixture, reviewState } from "./helpers";

const ROOT = join(import.meta.dir, "../..");
const GEAM = join(ROOT, "bin/geam");
const REVIEW = "abc123def456";

const tmp = mkdtempSync(join(tmpdir(), "geam-sh-"));
const xdg = join(tmp, "state"); // XDG_STATE_HOME: STATE_ROOT is $XDG_STATE_HOME/geam
const stateRoot = join(xdg, "geam");
const fakeBin = join(tmp, "bin");
const dockerLog = join(tmp, "docker.log");
const running = join(tmp, "running"); // names of the containers the fake docker says are up
mkdirSync(fakeBin);
writeFileSync(
  join(fakeBin, "docker"),
  `#!/usr/bin/env bash
echo "$*" >> "${dockerLog}"
[ "$1" = run ] && [ -n "\${GEAM_MESSAGING_TOKEN:-}" ] && echo "env GEAM_MESSAGING_TOKEN=$GEAM_MESSAGING_TOKEN" >> "${dockerLog}"
case "$1" in
  ps) for a in "$@"; do case $a in name=*) n=\${a#name=^}; n=\${n%\\$} ;; esac; done
      grep -qx "$n" "${running}" 2>/dev/null && echo 0123456789ab; exit 0 ;;
  exec) shift; [ "$1" = -i ] && shift; shift   # the container's name
        [ "$1 $2 $3" = "bun run /app/src/cli.ts" ] || { echo "fake docker: $*" >&2; exit 9; }
        shift 3; exec bun run "${ROOT}/src/cli.ts" "$@" ;;
  port) echo 127.0.0.1:1 ;;
esac
exit 0
`,
);
chmodSync(join(fakeBin, "docker"), 0o755);
writeFileSync(join(fakeBin, "curl"), "#!/bin/sh\nexit 0\n"); // geam start's wait for the server: ready at once
chmodSync(join(fakeBin, "curl"), 0o755);

async function geam(args: string[], stdin: string, env: Record<string, string> = {}, cwd = tmp) {
  const t0 = performance.now();
  const p = Bun.spawn(["bash", GEAM, ...args], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: `${fakeBin}:${process.env.PATH}`, HOME: tmp, XDG_STATE_HOME: xdg, ...env },
  });
  p.stdin.write(stdin);
  p.stdin.end();
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code, ms: performance.now() - t0 };
}
const dockerCalls = () => (existsSync(dockerLog) ? readFileSync(dockerLog, "utf8").trim().split("\n").filter(Boolean) : []);
const session = (sid: string) => join(stateRoot, "sessions", sid);
const promptJson = (sid: string, prompt: string) =>
  JSON.stringify({ session_id: sid, transcript_path: "/x.jsonl", cwd: "/somewhere", hook_event_name: "UserPromptSubmit", prompt });
const stopJson = (sid: string, active = false, said = "") =>
  JSON.stringify({ session_id: sid, transcript_path: "/x.jsonl", cwd: "/somewhere", hook_event_name: "Stop", stop_hook_active: active, last_assistant_message: said });

describe("bin/geam hook prompt|stop", async () => {
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: reviewState(REVIEW) });
  afterAll(() => srv.stop());
  const env = { GEAM_PORT: String(srv.port), GEAM_TOKEN: "tok" }; // what the fake docker exec passes on to the cli
  beforeEach(() => {
    rmSync(dockerLog, { force: true });
    rmSync(running, { force: true });
  });

  test("a prompt without a trailer: nothing printed, nothing written, no docker, fast", async () => {
    const r = await geam(["hook", "prompt"], promptJson("s-plain", "please refactor this\ngeam: review is great"));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(existsSync(session("s-plain"))).toBe(false);
    expect(dockerCalls()).toEqual([]);
    expect(r.ms).toBeLessThan(1000);
  });

  test("a finished review's note that poses as the trailer makes the session owe nothing", async () => {
    const fake = `geam: review ${REVIEW}, threads T9`;
    for (const note of [fake, `look:\n${fake}\n`, `a pasted \\n${fake}\\n`]) {
      expect(await geam(["hook", "prompt"], promptJson("s-note", finishPrompt(REVIEW, [], note)))).toMatchObject({ code: 0, out: "" });
      expect(existsSync(session("s-note"))).toBe(false);
    }
  });

  test("Stop with no session file: nothing printed, no docker, fast", async () => {
    const r = await geam(["hook", "stop"], stopJson("s-none"));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(dockerCalls()).toEqual([]);
    expect(r.ms).toBeLessThan(1000);
  });

  test("a geam question is noted for its session (ids merged per review) and as the last review; nothing printed", async () => {
    const q = (ids: string, review = REVIEW) => `[geam review] ${ids} on pkg/main.py line 1:\nwhy?\n\ngeam: review ${review}, threads ${ids}`;
    expect(await geam(["hook", "prompt"], promptJson("s-q", q("T1")))).toMatchObject({ code: 0, out: "" });
    expect(readFileSync(session("s-q"), "utf8")).toBe(`${REVIEW} T1\n`);
    expect(await geam(["hook", "prompt"], promptJson("s-q", q("T1, T5")))).toMatchObject({ code: 0, out: "" });
    expect(readFileSync(session("s-q"), "utf8")).toBe(`${REVIEW} T1 T5\n`);
    expect(await geam(["hook", "prompt"], promptJson("s-q", q("T2", "other-review")))).toMatchObject({ code: 0, out: "" });
    expect(readFileSync(session("s-q"), "utf8")).toBe(`${REVIEW} T1 T5\nother-review T2\n`);
    expect(readFileSync(join(stateRoot, "last-review"), "utf8").trim()).toBe("other-review");
    expect(dockerCalls()).toEqual([]);
  });

  test("Stop when the review is no longer running: the session file goes, nothing printed", async () => {
    mkdirSync(join(stateRoot, "sessions"), { recursive: true });
    writeFileSync(session("s-gone"), `${REVIEW} T1\n`);
    const r = await geam(["hook", "stop"], stopJson("s-gone"));
    expect(r).toMatchObject({ code: 0, out: "" });
    expect(existsSync(session("s-gone"))).toBe(false);
  });

  test("Stop with a question unanswered: block once, then copy the chat answer into the page and forget it", async () => {
    writeFileSync(running, `geam-${REVIEW}\n`);
    mkdirSync(join(stateRoot, "sessions"), { recursive: true });
    writeFileSync(session("s-live"), `${REVIEW} T1 T2\nother-review T7\n`); // other-review is not running

    const first = await geam(["hook", "stop"], stopJson("s-live", false, "It is a cap."), env);
    expect(first.code).toBe(0);
    const out = JSON.parse(first.out);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("geam reply T1");
    expect(readFileSync(session("s-live"), "utf8")).toBe(`${REVIEW} T1 T2\n`);
    expect(dockerCalls().some((c) => c.startsWith(`exec -i geam-${REVIEW} bun run /app/src/cli.ts hook-stop T1 T2`))).toBe(true);

    const second = await geam(["hook", "stop"], stopJson("s-live", true, "I won't post it, as you asked."), env);
    expect(second).toMatchObject({ code: 0, out: "" });
    expect(existsSync(session("s-live"))).toBe(false);
    expect(existsSync(`${session("s-live")}.said`)).toBe(false);
    const threads = (await (await fetch(`http://127.0.0.1:${srv.port}/api/threads`, { headers: { "x-geam-token": "tok" } })).json()).threads;
    const copied = threads.find((t: any) => t.id === "T1").messages.at(-1);
    expect(copied).toMatchObject({ author: "claude", text: expect.stringContaining("It is a cap.") }); // the answer, not the reaction
    expect(String(copied.text).includes("I won't post it")).toBe(false);
  });

  test("two reviews owed at once: one block decision, valid JSON, naming both", async () => {
    // a fresh review where T1 waits; the fake docker sends both names' exec to it
    const fresh = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: reviewState(REVIEW) });
    try {
      writeFileSync(running, `geam-${REVIEW}\ngeam-second-review\n`);
      writeFileSync(session("s-two"), `${REVIEW} T1\nsecond-review T1 T2\n`);
      const r = await geam(["hook", "stop"], stopJson("s-two", false, "x"), { GEAM_PORT: String(fresh.port), GEAM_TOKEN: "tok" });
      expect(r.code).toBe(0);
      const out = JSON.parse(r.out);
      expect(out.decision).toBe("block");
      expect(out.reason.split("geam reply T1")).toHaveLength(3); // once per review
      expect(out.reason).toContain("\n\n");
      expect(readFileSync(session("s-two"), "utf8")).toBe(`${REVIEW} T1\nsecond-review T1 T2\n`);
    } finally {
      fresh.stop();
    }
  });

  test("geam reply from a folder outside any repo answers in the last review", async () => {
    writeFileSync(running, `geam-${REVIEW}\n`);
    writeFileSync(join(stateRoot, "last-review"), `${REVIEW}\n`);
    const r = await geam(["reply", "T2", "a", "follow-up", "answer"], "", env, tmp);
    expect(r.err).toBe("");
    expect(r).toMatchObject({ code: 0 });
    expect(r.out).toContain("answer added to T2");
    expect(dockerCalls()).toContain(`exec geam-${REVIEW} bun run /app/src/cli.ts reply T2 a follow-up answer`);
  });

  describe("geam reply when the review it is for was stopped (closed in the window, or geam stop)", () => {
    const repo = join(tmp, "stopped-repo");
    mkdirSync(repo, { recursive: true });
    Bun.spawnSync(["git", "init", "-q", repo]);
    const key = new Bun.CryptoHasher("sha1").update(realpathSync(repo)).digest("hex").slice(0, 12);
    beforeEach(() => {
      mkdirSync(join(stateRoot, key), { recursive: true });
      writeFileSync(join(stateRoot, key, "token"), "tok");
      writeFileSync(join(stateRoot, key, "repo"), `${realpathSync(repo)}\n`);
      mkdirSync(join(stateRoot, "sessions"), { recursive: true });
    });
    const posted = () => dockerCalls().filter((c) => c.includes("cli.ts reply"));

    test("it says so, from the repo and from any other folder", async () => {
      writeFileSync(join(stateRoot, "last-review"), `${key}\n`);
      for (const cwd of [repo, tmp]) {
        const r = await geam(["reply", "T1", "x"], "", env, cwd);
        expect(r.code).toBe(1);
        expect(r.err).toContain(`the review of ${realpathSync(repo)} was stopped`);
        expect(r.err).toContain("geam start");
      }
    });

    test("the answer never lands in another review that still runs", async () => {
      writeFileSync(running, `geam-${REVIEW}\n`);
      writeFileSync(join(stateRoot, "last-review"), `${REVIEW}\n`); // another session got a question since
      writeFileSync(session("s-closed"), `${key} T1\n`);
      for (const cwd of [repo, tmp]) {
        const r = await geam(["reply", "T1", "x"], "", { ...env, CLAUDE_CODE_SESSION_ID: "s-closed" }, cwd);
        expect([r.code, r.err]).toEqual([1, expect.stringContaining("was stopped")]);
      }
      // the session owes nothing (answered before): its own folder's review is the one that was stopped
      expect((await geam(["reply", "T1", "x"], "", { ...env, CLAUDE_CODE_SESSION_ID: "s-free" }, repo)).err).toContain("was stopped");
      expect(posted()).toEqual([]);
    });

    test("a session in that folder still answers the question it got from a review that runs", async () => {
      writeFileSync(running, `geam-${REVIEW}\n`);
      writeFileSync(join(stateRoot, "last-review"), `${key}\n`);
      writeFileSync(session("s-both"), `${key} T1\n${REVIEW} T2\n`);
      const r = await geam(["reply", "T2", "x"], "", { ...env, CLAUDE_CODE_SESSION_ID: "s-both" }, repo);
      expect(r).toMatchObject({ code: 0, err: "" });
      expect(posted()).toHaveLength(1);
      expect(posted()[0]).toContain(`geam-${REVIEW} `);
    });
  });

  test("geam reply with no review anywhere says so", async () => {
    rmSync(join(stateRoot, "last-review"), { force: true });
    const r = await geam(["reply", "T2", "x"], "", env, tmp);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("no review running");
  });
});

// ---- PostToolUse (`geam hook tool`): a short phrase of what Claude is doing, for the review it owes an answer.
// It runs after every tool call of every session, so outside a review it must cost nothing.
describe("bin/geam hook tool: what Claude is doing, told to the review it owes an answer", async () => {
  const R = "f00dcafe0001";
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok2", stateDir: reviewState(R) });
  afterAll(() => srv.stop());
  // what geam start leaves in the review's state folder on the host: its port and its token
  mkdirSync(join(stateRoot, R), { recursive: true });
  writeFileSync(join(stateRoot, R, "port"), `${srv.port}\n`);
  writeFileSync(join(stateRoot, R, "token"), "tok2");
  const status = async () =>
    (await (await fetch(`http://127.0.0.1:${srv.port}/api/status`, { headers: { "x-geam-token": "tok2" } })).json()).status;
  const toolJson = (sid: string, tool: string, input: Record<string, unknown>, response: unknown = {}) =>
    JSON.stringify({
      session_id: sid, transcript_path: "/x.jsonl", cwd: "/somewhere", permission_mode: "default", hook_event_name: "PostToolUse",
      tool_name: tool, tool_input: input, tool_response: response, tool_use_id: "toolu_01",
    });
  let n = 0;
  /** a session that owes the review an answer to T1 (what the prompt hook writes) */
  const owing = (review = R) => {
    const sid = `s-tool-${++n}`;
    mkdirSync(join(stateRoot, "sessions"), { recursive: true });
    writeFileSync(session(sid), `${review} T1\n`);
    return sid;
  };
  beforeEach(() => rmSync(dockerLog, { force: true }));

  test("a session that owes no review an answer: nothing sent, printed or written, no docker, fast; a big response too", async () => {
    const big = { file: { content: "x".repeat(1 << 20) } };
    const r = await geam(["hook", "tool"], toolJson("s-elsewhere", "Read", { file_path: "/r/a.py" }, big));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(r.ms).toBeLessThan(1000);
    expect(existsSync(session("s-elsewhere"))).toBe(false);
    expect(existsSync(`${session("s-elsewhere")}.tool`)).toBe(false);
    expect(dockerCalls()).toEqual([]);
    expect(await status()).toBeNull();
  });

  const phrases: [string, Record<string, unknown>, string][] = [
    ["Edit", { file_path: "/repo/src/web/app.ts", old_string: "SECRET old", new_string: "SECRET new" }, "editing app.ts"],
    ["MultiEdit", { file_path: "/repo/src/server/main.ts", edits: [{ old_string: "SECRET", new_string: "x" }] }, "editing main.ts"],
    ["Write", { file_path: "/repo/docs/plan.md", content: "SECRET plan" }, "editing plan.md"],
    ["NotebookEdit", { notebook_path: "/repo/nb/study.ipynb", new_source: "SECRET" }, "editing study.ipynb"],
    ["Read", { file_path: "/repo/pkg/main.py" }, "reading main.py"],
    ["Grep", { pattern: "SECRET", path: "/repo/pkg" }, "searching pkg"],
    ["Grep", { pattern: "SECRET" }, "searching the code"],
    ["Glob", { pattern: "**/*.ts" }, "searching the code"],
    ["Bash", { command: "git status --short", description: "Show status" }, "running git"],
    ["Bash", { command: "bun test test/unit" }, "running tests"],
    ["Bash", { command: "docker compose run --rm unit" }, "running tests"],
    ["Bash", { command: "E2E_PORT=7811 docker compose run --rm e2e; docker compose down -v" }, "running tests"],
    ["Bash", { command: "python3 -m pytest -q tests/" }, "running tests"],
    ["Bash", { command: "cd /repo && FOO=1 npm run build" }, "running npm"],
    ["Bash", { command: "/usr/bin/grep -rn \"SECRET\" src" }, "running grep"],
    ["Bash", { command: "sudo ls -la '/some dir'" }, "running ls"],
  ];
  for (const [tool, input, want] of phrases) {
    test(`${tool} ${JSON.stringify(input).slice(0, 60)} → "${want}"`, async () => {
      const r = await geam(["hook", "tool"], toolJson(owing(), tool, input, { stdout: "SECRET output" }));
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
      const s = await status();
      expect(s.text).toBe(want);
      expect(JSON.stringify(s)).not.toContain("SECRET"); // never a file's contents, a pattern or a tool's output
      expect(dockerCalls()).toEqual([]);
    });
  }

  test("a tool that says nothing useful (TodoWrite, …) changes nothing", async () => {
    const before = await status();
    const r = await geam(["hook", "tool"], toolJson(owing(), "TodoWrite", { todos: [] }));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(await status()).toEqual(before);
  });

  test("at most one update a second, per session", async () => {
    const sid = owing();
    await geam(["hook", "tool"], toolJson(sid, "Read", { file_path: "/r/first.py" }));
    expect((await status()).text).toBe("reading first.py");
    const r = await geam(["hook", "tool"], toolJson(sid, "Read", { file_path: "/r/second.py" }));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect((await status()).text).toBe("reading first.py");
    await Bun.sleep(1100);
    await geam(["hook", "tool"], toolJson(sid, "Read", { file_path: "/r/third.py" }));
    expect((await status()).text).toBe("reading third.py");
  });

  test("an update is cheap: well under the hook's timeout", async () => {
    const r = await geam(["hook", "tool"], toolJson(owing(), "Bash", { command: "git log" }));
    expect((await status()).text).toBe("running git");
    expect(r.ms).toBeLessThan(1000);
  });

  test("a review that is no longer running: still exit 0 at once, nothing printed", async () => {
    mkdirSync(join(stateRoot, "deadbeef0000"), { recursive: true });
    writeFileSync(join(stateRoot, "deadbeef0000", "port"), "1\n"); // nothing listens there
    writeFileSync(join(stateRoot, "deadbeef0000", "token"), "t");
    const r = await geam(["hook", "tool"], toolJson(owing("deadbeef0000"), "Read", { file_path: "/r/a.py" }));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(r.ms).toBeLessThan(1000);
  });

  test("garbage on stdin: exit 0, nothing printed", async () => {
    const r = await geam(["hook", "tool"], "not json at all");
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
  });

  test("the prompt hook tells the review which threads Claude is working on (still no docker)", async () => {
    const q = `[geam review] T1 on pkg/main.py line 1:\nwhy?\n\ngeam: review ${R}, threads T1`;
    const r = await geam(["hook", "prompt"], promptJson("s-tool-prompt", q));
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(await status()).toMatchObject({ text: "working on T1", working: ["T1"], done: false });
    expect(dockerCalls()).toEqual([]);
  });
});

test("the hooks ship as a Claude Code plugin: hooks/hooks.json calls bin/geam, the skill sits in skills/", () => {
  const plugin = JSON.parse(readFileSync(join(ROOT, ".claude-plugin/plugin.json"), "utf8"));
  expect(plugin.name).toBe("geam");
  const { hooks } = JSON.parse(readFileSync(join(ROOT, "hooks/hooks.json"), "utf8"));
  const command = (event: string) => hooks[event].flatMap((m: any) => m.hooks).map((h: any) => `${h.type}: ${h.command}`);
  expect(command("UserPromptSubmit")).toEqual(['command: "${CLAUDE_PLUGIN_ROOT}"/bin/geam hook prompt']);
  expect(command("Stop")).toEqual(['command: "${CLAUDE_PLUGIN_ROOT}"/bin/geam hook stop']);
  expect(command("PostToolUse")).toEqual(['command: "${CLAUDE_PLUGIN_ROOT}"/bin/geam hook tool']);
  // only the tools it has words for start it at all
  expect(hooks.PostToolUse[0].matcher).toBe("Edit|MultiEdit|Write|NotebookEdit|Read|Grep|Glob|Bash");
  expect(readFileSync(join(ROOT, "skills/geam/SKILL.md"), "utf8")).toContain("name: geam");
});

test("geam start tells the container the review's name, which is its state folder's name", async () => {
  const repo = makeFixture();
  const r = await geam(["start"], "", { GEAM_NO_WINDOW: "1" }, repo);
  expect(r.err).toBe("");
  const run = dockerCalls().find((c) => c.startsWith("run "))!;
  const dir = /src=([^,]+),dst=\/state/.exec(run)![1];
  const name = /-e GEAM_REVIEW=(\S+)/.exec(run)?.[1];
  expect(name).toBe(dir.split("/").at(-1));
  expect(run).toContain(`--name geam-${name} `);
});

test("geam start hands the session's messaging socket and token to the container; the token stays off the command line", async () => {
  const repo = makeFixture();
  const sock = join(mkdtempSync(join(tmpdir(), "geam-cc-")), "1234.sock");
  const srv = createServer(() => {});
  await new Promise<void>((r) => srv.listen(sock, r));
  try {
    const r = await geam(["start"], "", { GEAM_NO_WINDOW: "1", CLAUDE_CODE_MESSAGING_SOCKET: sock, CLAUDE_CODE_MESSAGING_TOKEN: "sekret42" }, repo);
    expect(r.err).toBe("");
    const calls = dockerCalls();
    const run = calls.filter((c) => c.startsWith("run ") && !c.includes("--name geam-list-")).at(-1)!;
    expect(run).toContain(`--mount type=bind,src=${sock},dst=${sock}`);
    expect(run).toContain(`-e GEAM_MESSAGING_SOCKET=${sock}`);
    expect(run).toMatch(/-e GEAM_MESSAGING_TOKEN( |$)/);
    expect(run).not.toContain("sekret42");
    expect(calls).toContain("env GEAM_MESSAGING_TOKEN=sekret42");
    expect(r.out).toContain("messaging socket");
  } finally {
    srv.close();
  }
});

test("geam start without a messaging socket passes none (questions then need herdr)", async () => {
  const repo = makeFixture();
  const r = await geam(["start"], "", { GEAM_NO_WINDOW: "1", CLAUDE_CODE_MESSAGING_SOCKET: "/nonexistent/x.sock" }, repo);
  expect(r.err).toBe("");
  const run = dockerCalls().filter((c) => c.startsWith("run ")).at(-1)!;
  expect(run).not.toContain("GEAM_MESSAGING");
});

describe("GEAM_STATE, the folder of geam's state", () => {
  const repo = join(tmp, "state-repo");
  Bun.spawnSync(["git", "init", "-q", repo]);
  const key = new Bun.CryptoHasher("sha1").update(realpathSync(repo)).digest("hex").slice(0, 12);
  const prompt = promptJson("s-state", `[geam review] T1:\nwhy?\n\ngeam: review ${key}, threads T1`);
  /** A home of its own, with this config file (none when undefined), and geam run in the repo with it. */
  function at(config?: string) {
    const home = mkdtempSync(join(tmp, "home-"));
    if (config !== undefined) {
      mkdirSync(join(home, ".config/geam"), { recursive: true });
      writeFileSync(join(home, ".config/geam/config"), config);
    }
    const env = { HOME: home, XDG_STATE_HOME: join(home, "xdg"), GEAM_NO_WINDOW: "1" };
    rmSync(dockerLog, { force: true });
    rmSync(running, { force: true });
    return { home, old: join(home, "xdg/geam"), run: (args: string[], stdin = "", more: Record<string, string> = {}) => geam(args, stdin, { ...env, ...more }, repo) };
  }
  /** geam start and the three hooks keep everything in `root`. */
  async function uses(m: ReturnType<typeof at>, root: string, env: Record<string, string> = {}) {
    const s = await m.run(["start"], "", env);
    expect([s.code, s.err]).toEqual([0, ""]);
    expect(dockerCalls().find((c) => c.startsWith("run "))).toContain(`src=${root}/${key},dst=/state`);
    expect(readFileSync(join(root, key, "repo"), "utf8").trim()).toBe(realpathSync(repo));
    expect(await m.run(["hook", "prompt"], prompt, env)).toMatchObject({ code: 0, out: "", err: "" });
    expect(readFileSync(join(root, "last-review"), "utf8")).toBe(`${key}\n`);
    expect(readFileSync(join(root, "sessions/s-state"), "utf8")).toBe(`${key} T1\n`);
    const tool = JSON.stringify({ session_id: "s-state", tool_name: "Read", tool_input: { file_path: "/a.py" } });
    expect(await m.run(["hook", "tool"], tool, env)).toMatchObject({ code: 0, out: "", err: "" });
    expect(existsSync(join(root, "sessions/s-state.tool"))).toBe(true);
    // the review is not running any more: the stop hook drops what the session owed it
    expect(await m.run(["hook", "stop"], stopJson("s-state"), env)).toMatchObject({ code: 0, out: "", err: "" });
    expect(existsSync(join(root, "sessions/s-state"))).toBe(false);
  }

  test("from the config file: it is the root itself, for geam start and the hooks; ~ and $HOME expand", async () => {
    for (const v of ["~/shared", "$HOME/shared", "${HOME}/shared/", '"~/shared"', undefined]) {
      const m = at();
      mkdirSync(join(m.home, ".config/geam"), { recursive: true });
      writeFileSync(join(m.home, ".config/geam/config"), `# where\nGEAM_STATE=${v ?? join(m.home, "shared")}\n`);
      await uses(m, join(m.home, "shared"));
      expect([v, existsSync(m.old)]).toEqual([v, false]);
    }
  });

  test("the environment beats the config file", async () => {
    const m = at("GEAM_STATE=~/shared\n");
    await uses(m, join(m.home, "mine"), { GEAM_STATE: join(m.home, "mine") });
    expect(existsSync(join(m.home, "shared"))).toBe(false);
  });

  test("not set: $XDG_STATE_HOME/geam, else ~/.local/state/geam", async () => {
    for (const config of [undefined, "GEAM_LISTEN=192.0.2.1\n", "GEAM_STATE=\n"]) {
      const m = at(config);
      await uses(m, m.old);
    }
    const m = at();
    await uses(m, join(m.home, ".local/state/geam"), { XDG_STATE_HOME: "" });
  });

  // geam uninstall deletes the state folder: it must be one of geam's own
  test("a relative path, / or the home folder itself is refused; a hook still never fails the turn", async () => {
    for (const bad of ["shared", "./x", "~someone/x", "/", "//", "~", "$HOME/"]) {
      const m = at(`GEAM_STATE=${bad}\n`);
      const s = await m.run(["start"]);
      expect([bad, s.code]).toEqual([bad, 1]);
      expect(s.err).toContain("GEAM_STATE");
      for (const h of ["prompt", "tool", "stop"]) expect(await m.run(["hook", h], prompt)).toMatchObject({ code: 0, out: "" });
      expect([dockerCalls(), existsSync(m.old)]).toEqual([[], false]);
    }
  });
});
