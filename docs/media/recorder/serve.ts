// The server the gifs are recorded against: geam itself on a fresh demo repo, with a stand-in for the Claude
// session's messaging socket (it takes each question and says nothing; the recorder answers through the API,
// as `geam reply` would). Run by `docker compose run --rm media`, never on the host.
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { startServer } from "../../../src/server/main";

const work = "/work";
mkdirSync(work, { recursive: true });
const r = Bun.spawnSync(["sh", `${import.meta.dir}/demo-repo.sh`, `${work}/shop`]);
if (r.exitCode !== 0) throw new Error(r.stderr.toString());

const sock = `${work}/claude.sock`;
rmSync(sock, { force: true });
createServer((c) => c.on("data", () => {})).listen(sock);

const state = `${work}/state`;
rmSync(state, { recursive: true, force: true });
await startServer({
  repo: `${work}/shop`,
  port: Number(process.env.E2E_PORT ?? 7777),
  host: "127.0.0.1",
  token: "demo",
  stateDir: state,
  review: "shop",
  messagingSocket: sock,
});
console.log("media server ready");
