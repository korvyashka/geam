import { connect } from "node:net";

/** One request over a herd's socket; resolves with the result, rejects with herdr's error. */
function call(socketPath: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = connect(socketPath);
    let buf = "";
    const id = `geam-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    c.on("connect", () => c.write(JSON.stringify({ id, method, params }) + "\n"));
    c.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      c.end();
      const res = JSON.parse(buf.slice(0, nl));
      if (res.error) reject(new Error(res.error.message ?? JSON.stringify(res.error)));
      else resolve(res.result);
    });
    c.on("error", reject);
    c.setTimeout(10_000, () => {
      c.destroy();
      reject(new Error("herdr did not answer"));
    });
  });
}

/**
 * Hand a question to the session in a herdr pane. agent.prompt is how herdr submits to a running agent
 * (Claude); a pane herdr does not see as an agent gets the text typed in and Enter pressed instead.
 */
export async function promptAgent(socketPath: string, paneId: string, text: string): Promise<void> {
  try {
    await call(socketPath, "agent.prompt", { target: paneId, text });
  } catch (e) {
    if (!/not an active named agent|agent_not_found/i.test(String((e as Error).message))) {
      throw new Error(`herdr: ${(e as Error).message}`);
    }
    await call(socketPath, "pane.send_input", { pane_id: paneId, text, keys: ["Enter"] });
  }
}
