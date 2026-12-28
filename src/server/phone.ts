// The review on your phone (`geam phone`): `tailscale serve` puts it at https://<machine>.<tailnet>.ts.net:<port>,
// on the tailnet only. bin/geam writes that one address to `phone` in the review's state folder and deletes the
// file when phone access goes off; the server answers that name only while the file is there.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ADDRESS = /^https:\/\/([a-z0-9-]+\.)+ts\.net:\d{1,5}\n?$/;
const HERE = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/;

/** The address the phone uses, while phone access is on. */
export function phoneOrigin(stateDir: string): string | null {
  try {
    const text = readFileSync(join(stateDir, "phone"), "utf8");
    return ADDRESS.test(text) ? text.trim() : null;
  } catch {
    return null;
  }
}

/** The page's own origin for a request's Host; null for a name this review does not answer to. */
export function originFor(host: string | null, phone: () => string | null): string | null {
  if (!host) return null;
  if (HERE.test(host)) return `http://${host}`;
  const far = `https://${host}`;
  return far === phone() ? far : null;
}
