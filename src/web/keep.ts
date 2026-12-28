// What the page keeps of each review, to read without the network: the answers to its own GETs, in IndexedDB (plain
// http has it; the Cache API and service workers need https), and the review on screen in memory too. All in memory
// where IndexedDB is not to be had, or not wanted (`disk` false).

type Tag = { tag: string; size: number };
type Entry = Tag & { data: unknown };

/** In characters of JSON. The server refuses a file past FILE_MAX before it is sent (`max=`). */
export const FILE_MAX = 1_000_000;
const HELD_MAX = 12_000_000; // the review on screen
const OTHER_MAX = 4_000_000; // each other one

const all = (id: string) => IDBKeyRange.bound([id], [id, []]);
const done = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

export class Keeper {
  private memory = new Map<string, Map<string, Entry>>();
  private db: Promise<IDBDatabase> | null = null;
  private held = "";
  /** a copy did not fit on the disk, or there is none */
  private failed = false;

  constructor(private disk: boolean) {}

  private async tx<T>(mode: IDBTransactionMode, work: (data: IDBObjectStore, tags: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    if (!this.disk || typeof indexedDB === "undefined") throw new Error("no IndexedDB");
    for (let again = false; ; again = true) {
      this.db ??= new Promise((ok, no) => {
        const r = indexedDB.open("geam", 1);
        r.onupgradeneeded = () => ["data", "tags"].forEach((s) => r.result.createObjectStore(s));
        r.onsuccess = () => ok(r.result);
        r.onerror = r.onblocked = () => no(r.error);
      });
      try {
        const t = (await this.db).transaction(["data", "tags"], mode);
        const over = new Promise<void>((ok, no) => {
          t.oncomplete = () => ok();
          t.onabort = t.onerror = () => no(t.error); // a full disk shows here, not on the request
        });
        const [result] = await Promise.all([done(work(t.objectStore("data"), t.objectStore("tags"))), over]);
        return result;
      } catch (e) {
        this.db = null; // iOS closes it under a page that was in the background
        if (again) throw e;
      }
    }
  }

  /** The review on screen: its copies stay in memory; those of the one before are on the disk. */
  hold(id: string) {
    if (this.held !== id && this.disk && !this.failed) this.memory.delete(this.held);
    this.held = id;
  }

  async get(id: string, path: string): Promise<any> {
    const e = this.memory.get(id)?.get(path) ?? (await this.tx("readonly", (data) => data.get([id, path])).catch(() => undefined));
    return e?.data;
  }

  async put(id: string, path: string, data: unknown, tag = "") {
    const e: Entry = { data, tag, size: JSON.stringify(data).length };
    const inMemory = () => {
      if (!this.memory.has(id)) this.memory.set(id, new Map());
      this.memory.get(id)!.set(path, e);
    };
    if (id === this.held) inMemory();
    else this.memory.get(id)?.delete(path); // an older copy
    try {
      await this.tx("readwrite", (d, tags) => (d.put(e, [id, path]), tags.put({ tag, size: e.size }, [id, path])));
    } catch {
      this.failed = true;
      inMemory();
    }
  }

  /** What is kept of a review: each path with its tag and size. */
  async tags(id: string): Promise<Map<string, Tag>> {
    const out = new Map<string, Tag>();
    try {
      const keys: IDBValidKey[] = [];
      const values = await this.tx("readonly", (_, tags) => {
        tags.getAllKeys(all(id)).onsuccess = (e) => keys.push(...(e.target as IDBRequest<IDBValidKey[]>).result);
        return tags.getAll(all(id));
      });
      keys.forEach((k, i) => out.set((k as string[])[1], values[i]));
    } catch {}
    for (const [path, { tag, size }] of this.memory.get(id) ?? []) out.set(path, { tag, size });
    return out;
  }

  private async drop(id: string, path: string) {
    this.memory.get(id)?.delete(path);
    await this.tx("readwrite", (data, tags) => (data.delete([id, path]), tags.delete([id, path]))).catch(() => {});
  }

  /** Forget every review that is not one of these. */
  async only(ids: string[]) {
    for (const id of [...this.memory.keys()]) if (!ids.includes(id)) this.memory.delete(id);
    const keys = await this.tx("readonly", (_, tags) => tags.getAllKeys()).catch(() => []);
    for (const id of new Set((keys as string[][]).map((k) => k[0])))
      if (!ids.includes(id)) await this.tx("readwrite", (data, tags) => (data.delete(all(id)), tags.delete(all(id)))).catch(() => {});
  }

  async clear() {
    this.memory.clear();
    await this.tx("readwrite", (data, tags) => (data.clear(), tags.clear())).catch(() => {});
  }

  /**
   * Fetch what is new of a review's changed files, in the list's order while there is room, and forget the files that
   * are no longer in it. `get` answers null for a file that is too large.
   */
  async files(id: string, list: { base: string; files: Listed[] }, get: (path: string) => Promise<unknown>) {
    const have = await this.tags(id);
    let room = id === this.held ? HELD_MAX : OTHER_MAX;
    const wanted = new Set<string>();
    const queue = [...list.files];
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const path = contentPath(f);
        const tag = tagOf(list.base, f);
        const old = have.get(path);
        if (old?.tag !== tag) {
          if (room <= 0) continue;
          const data = await get(`${path}&max=${FILE_MAX}`);
          if (data === null) continue;
          await this.put(id, path, data, tag);
          room -= JSON.stringify(data).length;
        } else if ((room -= old.size) < 0) continue;
        wanted.add(path);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    for (const path of have.keys()) if (/^\/api\/(content|file)\?/.test(path) && !wanted.has(path)) await this.drop(id, path);
  }
}

export type Listed = { path: string; oldPath?: string; status: string; binary: boolean; additions: number; deletions: number; print?: string; viewed?: boolean; changedSinceViewed?: boolean };

/** What the page asks for to show a changed file. */
export const contentPath = (f: Pick<Listed, "path" | "oldPath" | "binary">) =>
  f.binary ? filePath(f.path) : `/api/content?path=${encodeURIComponent(f.path)}${f.oldPath ? `&oldPath=${encodeURIComponent(f.oldPath)}` : ""}`;
export const filePath = (path: string) => `/api/file?path=${encodeURIComponent(path)}`;

/** Changes whenever the answer to contentPath may (a server of an earlier version gives no print). */
const tagOf = (base: string, f: Listed) => [base, f.status, f.print ?? `${f.additions}+${f.deletions}`, f.viewed, f.changedSinceViewed].join(" ");
