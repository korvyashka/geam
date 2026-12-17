import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Fix } from "./fix";

export type Author = "you" | "claude";
/** sent: false for a comment kept back for Finish review (or whose send failed); absent on older threads. */
/** fix: on an answer, the code Claude changed since the question was sent (experimental, only when asked for) */
export type Message = { author: Author; text: string; at: string; sent?: boolean; edited?: boolean; fix?: Fix };
export type Anchor = { path: string; side: "old" | "new"; line: number; endLine: number };
export type Thread = Anchor & {
  id: string;
  status: "open" | "resolved";
  messages: Message[];
  createdAt: string;
  /** the lines the thread was opened on, to find them again when the file changes */
  code?: string;
  outdated?: boolean;
  /** the code under a resolved thread when it was resolved (or the mark was dismissed) */
  resolvedCode?: string;
  /** when that code was found changed: the page marks the thread until it is resolved again or the mark dismissed */
  changedSinceResolved?: string;
};

function reopen(t: Thread) {
  t.status = "open";
  delete t.resolvedCode;
  delete t.changedSinceResolved;
}
function settle(t: Thread, code?: string) {
  if (code === undefined) delete t.resolvedCode;
  else t.resolvedCode = code;
  delete t.changedSinceResolved;
}

/** Review threads, saved to one JSON file after every change so nothing is lost if the window closes. */
export class ThreadStore {
  private threads = new Map<string, Thread>();

  constructor(private file: string) {
    if (existsSync(file)) {
      for (const t of JSON.parse(readFileSync(file, "utf8")) as Thread[]) {
        // threads from before messages carried a sent mark: answered means it arrived, unanswered means it may not have
        t.messages.forEach((m, i) => {
          if (m.author === "you" && m.sent === undefined) m.sent = t.messages.slice(i + 1).some((x) => x.author === "claude");
        });
        this.threads.set(t.id, t);
      }
    }
  }

  list(): Thread[] {
    return [...this.threads.values()];
  }

  get(id: string): Thread | undefined {
    return this.threads.get(id);
  }

  create(anchor: Anchor, text: string, opts: { sent?: boolean; code?: string } = {}): Thread {
    const n = Math.max(0, ...this.list().map((t) => Number(t.id.slice(1)))) + 1;
    const now = new Date().toISOString();
    const msg: Message = { author: "you", text, at: now, ...(opts.sent === undefined ? {} : { sent: opts.sent }) };
    const t: Thread = {
      ...anchor,
      id: `T${n}`,
      status: "open",
      messages: [msg],
      createdAt: now,
      ...(opts.code === undefined ? {} : { code: opts.code, outdated: false }),
    };
    this.threads.set(t.id, t);
    this.save();
    return t;
  }

  addMessage(id: string, author: Author, text: string, opts: { sent?: boolean; fix?: Fix | null } = {}): Thread {
    const t = this.threads.get(id);
    if (!t) throw new Error(`no thread ${id}`);
    t.messages.push({
      author,
      text,
      at: new Date().toISOString(),
      ...(opts.sent === undefined ? {} : { sent: opts.sent }),
      ...(opts.fix ? { fix: opts.fix } : {}),
    });
    if (author === "you") reopen(t);
    this.save();
    return t;
  }

  /** Resolving keeps the code under the thread now (code: absent for threads that do not follow their code). */
  setStatus(id: string, status: Thread["status"], code?: string): Thread {
    const t = this.threads.get(id);
    if (!t) throw new Error(`no thread ${id}`);
    if (status === "open") reopen(t);
    else {
      t.status = "resolved";
      settle(t, code);
    }
    this.save();
    return t;
  }

  /** The code under a resolved thread changed after it was resolved. */
  codeChanged(id: string): Thread {
    const t = this.threads.get(id);
    if (!t) throw new Error(`no thread ${id}`);
    t.changedSinceResolved = new Date().toISOString();
    this.save();
    return t;
  }

  /** Dismiss that mark: the code as it is now becomes the code the thread was resolved on. */
  dismissChange(id: string, code?: string): Thread {
    const t = this.threads.get(id);
    if (!t) throw new Error(`no thread ${id}`);
    settle(t, code);
    this.save();
    return t;
  }

  /** Change one of your own messages (Claude's answers are not yours to edit). */
  editMessage(id: string, index: number, text: string): Thread {
    const t = this.threads.get(id);
    const m = t?.messages[index];
    if (!t || !m || m.author !== "you") throw new Error(`no message ${index} of yours in ${id}`);
    m.text = text;
    m.edited = true;
    this.save();
    return t;
  }

  delete(id: string) {
    this.threads.delete(id);
    this.save();
  }

  /** Move a thread to where its code is now. */
  update(id: string, patch: Partial<Pick<Thread, "line" | "endLine" | "outdated">>): Thread {
    const t = this.threads.get(id);
    if (!t) throw new Error(`no thread ${id}`);
    Object.assign(t, patch);
    this.save();
    return t;
  }

  /** Your messages not yet delivered to Claude, by thread, oldest thread first. */
  unsent(): { thread: Thread; messages: Message[] }[] {
    return this.list()
      .map((thread) => ({ thread, messages: thread.messages.filter((m) => m.author === "you" && m.sent === false) }))
      .filter((x) => x.messages.length);
  }

  /** Count every kept-back message as delivered: all of them (Finish review), or one thread's. */
  markSent(id?: string) {
    for (const t of this.list()) {
      if (id && t.id !== id) continue;
      for (const m of t.messages) if (m.sent === false) m.sent = true;
    }
    this.save();
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2));
    renameSync(tmp, this.file);
  }
}
