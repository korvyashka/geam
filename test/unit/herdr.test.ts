import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promptAgent } from "../../src/server/herdr";

test("sends agent.prompt for the session's pane over the herdr socket", async () => {
  const sock = join(mkdtempSync(join(tmpdir(), "geam-")), "herdr.sock");
  const got: any[] = [];
  const srv = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      if (buf.includes("\n")) {
        const req = JSON.parse(buf.trim());
        got.push(req);
        c.end(JSON.stringify({ id: req.id, result: { type: "ok" } }) + "\n");
      }
    });
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  await promptAgent(sock, "w1:p2", "hello\nworld");
  srv.close();
  expect(got).toHaveLength(1);
  expect(got[0].method).toBe("agent.prompt");
  expect(got[0].params).toEqual({ target: "w1:p2", text: "hello\nworld" });
});

test("a pane herdr does not count as an agent gets the text typed in, then Enter", async () => {
  const sock = join(mkdtempSync(join(tmpdir(), "geam-")), "herdr.sock");
  const got: any[] = [];
  const srv = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      if (!buf.includes("\n")) return;
      const req = JSON.parse(buf.trim());
      got.push(req);
      const res =
        req.method === "agent.prompt"
          ? { id: req.id, error: { code: "agent_not_found", message: "agent w1:p2 is not an active named agent" } }
          : { id: req.id, result: { type: "ok" } };
      c.end(JSON.stringify(res) + "\n");
    });
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  await promptAgent(sock, "w1:p2", "hello");
  srv.close();
  expect(got.map((r) => r.method)).toEqual(["agent.prompt", "pane.send_input"]);
  expect(got[1].params).toEqual({ pane_id: "w1:p2", text: "hello", keys: ["Enter"] });
});
