// Test server for the browser tests: the sample repo, a fake herdr that records prompts, and geam itself.
// Beside it, a second review (its own token, port E2E_PORT+1), as when two geam windows are open in one browser,
// and a control port (E2E_PORT+2) that restarts that second review under an open page, as a newer image would;
// its /up starts again what was closed.
// E2E_PORT+3 is the phone's list server, which has both reviews and answers as 192.0.2.1; the control port's /code
// gives a pairing code. E2E_PORT+4 is this machine's own list of the two (geam list). E2E_PORT+5 is a second phone's list server,
// as 127.0.0.1, for WebKit, which cannot be told where 192.0.2.1 is (its codes: /code5).
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { startDesk } from "../../src/server/desk";
import { startHub } from "../../src/server/hub";
import { newPairing } from "../../src/server/phone";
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
const states = [`${work}/state-${Date.now()}`, `${work}/state2-${Date.now()}`];
for (const dir of states) {
  mkdirSync(dir);
  writeFileSync(`${dir}/list`, `${port + 4}\n`); // where the list is, as geam start writes it
}
const first: Options = {
  repo: `${work}/repo`,
  port,
  host: "127.0.0.1",
  token: "e2e",
  stateDir: states[0],
  herdrSocket: sock,
  pane: "w1:p1",
  onStop: () => endOne(),
};
// a review that is closed in the window ends, as its container does; the control port's /up starts it again
let one: Awaited<ReturnType<typeof startServer>> | null = await startServer(first);
const endOne = () => (one?.stop(), (one = null));

const reviews = `${work}/reviews-${Date.now()}`;
const phone = `${reviews}/phone`;
const phone5 = `${reviews}/phone5`;
const second: Options = { repo: `${work}/repo2`, port: port + 1, host: "127.0.0.1", token: "e2e-two", stateDir: states[1], onStop: () => endTwo() };
let twoUp = true;
const endTwo = () => ((twoUp = false), two.stop());
let two = await startServer(second);
Bun.serve({
  port: port + 2,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/code") return new Response(newPairing(phone));
    if (url.pathname === "/code5") return new Response(newPairing(phone5));
    if (url.pathname === "/stop") return endTwo(), new Response("stopped"); // until the next /restart
    if (url.pathname === "/up") {
      one ??= await startServer(first);
      if (!twoUp) two = await startServer(second);
      twoUp = true;
      return new Response("up");
    }
    if (url.pathname !== "/restart") return new Response("not found", { status: 404 });
    // stopped for a moment, then up again at the same port and token, maybe as another build
    two.stop();
    await Bun.sleep(Number(url.searchParams.get("downMs") ?? 500));
    second.build = url.searchParams.get("build") ?? second.build; // the same build unless told otherwise
    two = await startServer(second);
    twoUp = true;
    return new Response("restarted");
  },
});

// phone access, as `geam phone` leaves it: the address in its state folder
mkdirSync(phone, { recursive: true });
writeFileSync(`${phone}/origin`, `http://192.0.2.1:${port + 3}\n`);
const both: Record<string, [number, string]> = { aaaaaaaaaaaa: [port, "e2e"], bbbbbbbbbbbb: [port + 1, "e2e-two"] };
for (const [key, [at, token]] of Object.entries(both)) {
  mkdirSync(`${reviews}/${key}`);
  writeFileSync(`${reviews}/${key}/token`, token);
  writeFileSync(`${reviews}/${key}/port`, `${at}\n`);
}
startHub({ port: port + 3, reviews, stateDir: phone, at: (key) => `127.0.0.1:${both[key][0]}` });
mkdirSync(phone5);
writeFileSync(`${phone5}/origin`, `http://127.0.0.1:${port + 5}\n`);
startHub({ port: port + 5, reviews, stateDir: phone5, at: (key) => `127.0.0.1:${both[key][0]}` });
mkdirSync(`${reviews}/list`);
writeFileSync(`${reviews}/list/token`, "e2e-list");
startDesk({ port: port + 4, reviews, at: (key) => `127.0.0.1:${both[key][0]}` });
console.log("e2e server ready");
