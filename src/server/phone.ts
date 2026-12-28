// Phone access (`geam phone`): what its state folder holds, for the list server (hub.ts) and the cli.
//   origin        the one address, https://<machine>.<tailnet>.ts.net:<port>, while phone access is on (bin/geam)
//   pairing.json  the hashes of the one-time codes in the links geam printed
//   devices.json  the hashes of the paired phones' cookies; bin/geam deletes it to revoke them all
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ADDRESS = /^https:\/\/([a-z0-9-]+\.)+ts\.net:\d{1,5}\n?$/;
const CODE_LIFE = 10 * 60_000;

const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** The phone's address, while phone access is on. */
export function phoneOrigin(dir: string): string | null {
  const file = join(dir, "origin");
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  return ADDRESS.test(text) ? text.trim() : null;
}

function load<T>(file: string): T[] {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}
function save(file: string, v: unknown) {
  writeFileSync(`${file}.tmp`, JSON.stringify(v), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

type Code = { hash: string; until: number };
type Device = { hash: string; at: string };

/** A one-time code, for ten minutes. Short (60 bits), so that its link fits a phone's terminal. */
export function newPairing(dir: string, now = Date.now()): string {
  const code = [...bytes(12)].map((b) => "abcdefghijklmnopqrstuvwxyz234567"[b & 31]).join("");
  const file = join(dir, "pairing.json");
  save(file, [...load<Code>(file).filter((c) => c.until >= now), { hash: sha(code), until: now + CODE_LIFE }]);
  return code;
}

/** Pair a phone with a code: the secret for its cookie, or null. A code that worked ends all the others too. */
export function pair(dir: string, code: string, now = Date.now()): string | null {
  const file = join(dir, "pairing.json");
  if (!load<Code>(file).some((c) => c.hash === sha(code) && c.until >= now)) return null;
  rmSync(file, { force: true });
  const secret = Buffer.from(bytes(32)).toString("hex");
  const devices = join(dir, "devices.json");
  save(devices, [...load<Device>(devices), { hash: sha(secret), at: new Date(now).toISOString() }]);
  return secret;
}

export const paired = (dir: string, secret: string) => load<Device>(join(dir, "devices.json")).some((d) => d.hash === sha(secret));

/** What only a server that has the token can answer to `nonce`. */
export const proof = (token: string, nonce: string) => new Bun.CryptoHasher("sha256", token).update(`geam-proof:${nonce}`).digest("hex");
