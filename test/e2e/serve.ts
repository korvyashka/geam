// Test server for the browser tests: the sample repo, a fake herdr that records prompts, and geam itself.
// Beside it, a second review (its own token, port E2E_PORT+1), as when two geam windows are open in one browser,
// and a control port (E2E_PORT+2) that restarts that second review under an open page, as a newer image would.
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { startServer, type Options } from "../../src/server/main";

const work = "/work";
mkdirSync(work, { recursive: true });
const r = Bun.spawnSync(["sh", `${import.meta.dir}/../fixtures/make-fixture.sh`, `${work}/repo`]);
if (r.exitCode !== 0) throw new Error(r.stderr.toString());
const r2 = Bun.spawnSync(["sh", `${import.meta.dir}/../fixtures/make-fixture.sh`, `${work}/repo2`]);
if (r2.exitCode !== 0) throw new Error(r2.stderr.toString());

const sock = `${work}/herdr.sock`;
Bun.spawnSync(["rm", "-f", sock, `${work}/prompts.jsonl`]);
createServer((c) => {
  let buf = "";
  c.on("data", (d) => {
    buf += d.toString();
    const nl = buf.indexOf("\n");
    if (nl < 0) return;
    const req = JSON.parse(buf.slice(0, nl));
    appendFileSync(`${work}/prompts.jsonl`, JSON.stringify(req) + "\n");
    c.end(JSON.stringify({ id: req.id, result: { type: "ok" } }) + "\n");
  });
}).listen(sock);

const port = Number(process.env.E2E_PORT ?? 7777);
await startServer({
  repo: `${work}/repo`,
  port,
  host: "127.0.0.1",
  token: "e2e",
  stateDir: `${work}/state-${Date.now()}`,
  herdrSocket: sock,
  pane: "w1:p1",
});

const second: Options = { build: "first", repo: `${work}/repo2`, port: port + 1, host: "127.0.0.1", token: "e2e-two", stateDir: `${work}/state2-${Date.now()}` };
let two = await startServer(second);
Bun.serve({
  port: port + 2,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname !== "/restart") return new Response("not found", { status: 404 });
    // stopped for a moment, then up again at the same port and token, maybe as another build
    two.stop();
    await Bun.sleep(Number(url.searchParams.get("downMs") ?? 500));
    second.build = url.searchParams.get("build") ?? second.build; // the same build unless told otherwise
    two = await startServer(second);
    return new Response("restarted");
  },
});
console.log("e2e server ready");
