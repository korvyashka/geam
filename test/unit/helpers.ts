import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function makeFixture(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "geam-")), "repo");
  const r = Bun.spawnSync(["sh", join(import.meta.dir, "../fixtures/make-fixture.sh"), dir]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return dir;
}

const CLI = join(import.meta.dir, "../../src/cli.ts");

/** A review whose threads are already on disk: T1 waits for Claude, T2 is answered, T3 was kept back. */
export function reviewState(name = "abc123def456"): string {
  const dir = join(mkdtempSync(join(tmpdir(), "geam-hook-")), name);
  mkdirSync(dir);
  const at = "2026-12-16T00:00:00.000Z";
  const thread = (id: string, messages: unknown[]) => ({ id, path: "pkg/main.py", side: "new", line: 1, endLine: 1, status: "open", createdAt: at, messages });
  writeFileSync(
    join(dir, "threads.json"),
    JSON.stringify([
      thread("T1", [{ author: "you", text: "why?", at, sent: true }]),
      thread("T2", [{ author: "you", text: "and this?", at, sent: true }, { author: "claude", text: "because", at }]),
      thread("T3", [{ author: "you", text: "later", at, sent: false }]),
    ]),
  );
  return dir;
}

/** Run the cli as `docker exec -i` would: the hook's JSON on stdin, the review's port and token in the env. */
export async function runCli(args: string[], stdin: string, env: Record<string, string>) {
  const p = Bun.spawn(["bun", "run", CLI, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  p.stdin.write(stdin);
  p.stdin.end();
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
