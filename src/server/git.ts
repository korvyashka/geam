import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export type FileStatus = "A" | "M" | "D" | "R";

export type ChangedFile = {
  path: string;
  oldPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
};

async function git(repo: string, args: string[], allowFail = false): Promise<string> {
  const p = Bun.spawn(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0) {
    if (allowFail) return "";
    throw new Error(`git ${args.join(" ")} failed: ${err.trim()}`);
  }
  return out;
}

/**
 * The commit the review compares against: where this branch left the closest main line.
 * origin/HEAD is not trusted on its own: a repo whose default is master can branch everything off dev.
 */
export async function defaultBase(repo: string): Promise<string> {
  const candidates: string[] = [];
  const originHead = (await git(repo, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], true)).trim();
  if (originHead) candidates.push(originHead);
  candidates.push("origin/dev", "origin/develop", "origin/main", "origin/master", "dev", "develop", "main", "master");
  let best: { mb: string; ahead: number } | null = null;
  for (const ref of candidates) {
    const mb = (await git(repo, ["merge-base", "HEAD", ref], true)).trim();
    if (!mb) continue;
    const ahead = Number((await git(repo, ["rev-list", "--count", `${mb}..HEAD`])).trim());
    if (!best || ahead < best.ahead) best = { mb, ahead };
  }
  return best?.mb ?? (await git(repo, ["rev-parse", "HEAD"])).trim();
}

export async function resolveRef(repo: string, ref: string): Promise<string> {
  return (await git(repo, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
}

/** The base for a named branch or commit: where this branch left it (GitHub's three-dot diff). */
export async function baseFor(repo: string, ref: string): Promise<string> {
  const commit = await resolveRef(repo, ref);
  return (await git(repo, ["merge-base", "HEAD", commit])).trim();
}

export async function branchName(repo: string): Promise<string> {
  return (await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"], true)).trim() || "HEAD";
}

/** Everything that differs between the base commit and the working tree, untracked files included. */
export async function changedFiles(repo: string, base: string): Promise<ChangedFile[]> {
  const files = new Map<string, ChangedFile>();

  // name-status: "M\0path\0" or "R100\0old\0new\0"
  const ns = (await git(repo, ["diff", "--name-status", "-z", "-M", base])).split("\0");
  for (let i = 0; i < ns.length - 1; ) {
    const code = ns[i++];
    if (!code) continue;
    const kind = code[0] as string;
    if (kind === "R" || kind === "C") {
      const oldPath = ns[i++];
      const path = ns[i++];
      files.set(path, { path, oldPath, status: "R", additions: 0, deletions: 0, binary: false });
    } else {
      const path = ns[i++];
      const status: FileStatus = kind === "A" ? "A" : kind === "D" ? "D" : "M";
      files.set(path, { path, status, additions: 0, deletions: 0, binary: false });
    }
  }

  // numstat: "add\tdel\tpath\0" or, for renames, "add\tdel\t\0old\0new\0"
  const nm = (await git(repo, ["diff", "--numstat", "-z", "-M", base])).split("\0");
  for (let i = 0; i < nm.length - 1; ) {
    const head = nm[i++];
    if (!head) continue;
    const [add, del, p] = head.split("\t");
    let path = p;
    if (!p) {
      i++; // old path
      path = nm[i++];
    }
    const f = files.get(path);
    if (!f) continue;
    if (add === "-") f.binary = true;
    else {
      f.additions = Number(add);
      f.deletions = Number(del);
    }
  }

  const untracked = (await git(repo, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
  for (const path of untracked) {
    const text = await readFile(join(repo, path), "utf8").catch(() => "");
    const lines = text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    files.set(path, { path, status: "A", additions: lines, deletions: 0, binary: text.includes("\0") });
  }

  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** A file's text at a commit, or in the working tree when ref is null. Missing files read as "". */
export async function fileAt(repo: string, ref: string | null, path: string): Promise<string> {
  if (ref === null) return readFile(isAbsolute(path) ? path : join(repo, path), "utf8").catch(() => "");
  return git(repo, ["show", `${ref}:${path}`], true);
}

/** A file's bytes at a commit, or null when it is not there (unlike fileAt, an empty file is not "missing"). */
export async function blobAt(repo: string, ref: string, path: string): Promise<Uint8Array | null> {
  const p = Bun.spawn(["git", "-C", repo, "cat-file", "blob", `${ref}:${path}`], { stdout: "pipe", stderr: "ignore" });
  const [out, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), p.exited]);
  return code === 0 ? new Uint8Array(out) : null;
}

/** Every file of the working tree that git would see: tracked plus untracked, ignored files left out. */
export async function listFiles(repo: string): Promise<string[]> {
  const out = await git(repo, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  return [...new Set(out.split("\0").filter(Boolean))].sort();
}

export type SearchHit = { path: string; line: number; text: string };

/** Plain-text, case-insensitive search of the working tree (untracked files too), at most `max` hits. */
export async function searchRepo(repo: string, query: string, max = 300): Promise<SearchHit[]> {
  if (!query.trim()) return [];
  // -z: "path\0line\0text\n", so paths with ':' stay intact; exit 1 means no match
  const out = await git(repo, ["grep", "-n", "-I", "-i", "-F", "-z", "--untracked", "--no-color", "-e", query], true);
  const hits: SearchHit[] = [];
  for (const row of out.split("\n")) {
    if (!row) continue;
    const [path, line, ...rest] = row.split("\0");
    hits.push({ path, line: Number(line), text: rest.join("\0").slice(0, 400) });
    if (hits.length >= max) break;
  }
  return hits;
}
