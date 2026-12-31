import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What a send did: the thread it is in, or how many threads a finished review sent; error: Claude did not get it. */
export type Sent = { thread?: string; count?: number; error: string | null };
type Entry = { id: string; sent: Sent };

const ID = /^[\w-]{1,64}$/;
const KEPT = 500;

/**
 * What the page sends (a comment, a reply, Finish review), one at a time, each once. The page gives a send an id and
 * repeats it when no answer came, which on a phone's connection does not mean that nothing arrived: a repeat is
 * not done again, it is told what the first one did. The ids are on disk, for a repeat after a restart.
 *
 * One at a time, because what is being delivered still counts as kept back: Finish review would send it too.
 */
export class SendLog {
  private done: Entry[] = [];
  private last: Promise<unknown> = Promise.resolve();

  constructor(private file: string) {
    if (existsSync(file)) {
      try {
        this.done = JSON.parse(readFileSync(file, "utf8"));
      } catch {}
    }
  }

  /** `run` throws when it refuses the request: that is not remembered, nor is one that left nothing behind (`undone`). */
  once(id: unknown, run: () => Promise<Sent & { undone?: boolean }>): Promise<Sent> {
    const turn = this.last.then(async () => {
      const known = typeof id === "string" && ID.test(id) ? id : null;
      const before = this.done.find((e) => e.id === known);
      if (before) return before.sent;
      const { undone, ...sent } = await run();
      if (known && !undone) {
        this.done = [...this.done, { id: known, sent }].slice(-KEPT);
        this.save();
      }
      return sent;
    });
    this.last = turn.catch(() => {});
    return turn;
  }

  /** Did a send with one of these ids get through? */
  did(ids: unknown): boolean {
    return Array.isArray(ids) && this.done.some((e) => ids.includes(e.id));
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.done));
    renameSync(tmp, this.file);
  }
}
