import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** A place in a file, 1-based. `path` is relative to the repo when the file is inside it. */
export type Loc = { path: string; line: number; column: number; endLine: number; endColumn: number };

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

/**
 * A small client for basedpyright's language server: just what a reviewer needs
 * (definition, hover, references), with files read from disk so uncommitted edits count.
 */
export class PythonLsp {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = Buffer.alloc(0);
  private opened = new Map<string, { version: number; text: string }>();
  private ready: Promise<void> | null = null;

  constructor(
    private repo: string,
    private extraPaths: string[] = [],
    private command: string[] = ["basedpyright-langserver", "--stdio"],
  ) {}

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.proc = Bun.spawn(this.command, { cwd: this.repo, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    this.readLoop(this.proc.stdout as ReadableStream<Uint8Array>);
    const root = pathToFileURL(this.repo).href;
    this.ready = this.request("initialize", {
      processId: process.pid,
      rootUri: root,
      workspaceFolders: [{ uri: root, name: "repo" }],
      capabilities: {
        textDocument: {
          definition: { linkSupport: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          references: {},
          synchronization: { didSave: false },
        },
        workspace: { configuration: true, workspaceFolders: true },
      },
    }).then(() => this.notify("initialized", {}));
    return this.ready;
  }

  private settings(section: string | undefined): unknown {
    const analysis = {
      extraPaths: this.extraPaths,
      autoSearchPaths: true,
      diagnosticMode: "openFilesOnly",
      typeCheckingMode: "off",
    };
    const all: Record<string, unknown> = {
      python: { analysis },
      "python.analysis": analysis,
      basedpyright: { analysis },
      "basedpyright.analysis": analysis,
    };
    return section ? (all[section] ?? null) : all;
  }

  private async readLoop(stream: ReadableStream<Uint8Array>) {
    for await (const chunk of stream) {
      this.buf = Buffer.concat([this.buf, Buffer.from(chunk)]);
      for (;;) {
        const sep = this.buf.indexOf("\r\n\r\n");
        if (sep < 0) break;
        const header = this.buf.subarray(0, sep).toString();
        const m = /Content-Length: (\d+)/i.exec(header);
        if (!m) throw new Error(`bad LSP header: ${header}`);
        const len = Number(m[1]);
        if (this.buf.length < sep + 4 + len) break;
        const body = this.buf.subarray(sep + 4, sep + 4 + len).toString();
        this.buf = this.buf.subarray(sep + 4 + len);
        this.onMessage(JSON.parse(body));
      }
    }
  }

  private onMessage(msg: any) {
    if (msg.id !== undefined && msg.method) {
      // a request from the server
      let result: unknown = null;
      if (msg.method === "workspace/configuration") {
        result = (msg.params?.items ?? []).map((it: any) => this.settings(it.section));
      }
      this.send({ jsonrpc: "2.0", id: msg.id, result });
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    }
  }

  private send(msg: unknown) {
    const body = Buffer.from(JSON.stringify(msg));
    const sink = this.proc!.stdin as import("bun").FileSink;
    sink.write(`Content-Length: ${body.length}\r\n\r\n`);
    sink.write(body);
    sink.flush();
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private abs(path: string) {
    return isAbsolute(path) ? path : join(this.repo, path);
  }

  /** Make the server's copy of every opened file match the disk. */
  private async sync(path: string) {
    await this.start();
    const paths = new Set([...this.opened.keys(), this.abs(path)]);
    for (const p of paths) {
      const text = await readFile(p, "utf8").catch(() => "");
      const uri = pathToFileURL(p).href;
      const cur = this.opened.get(p);
      if (!cur) {
        this.opened.set(p, { version: 1, text });
        this.notify("textDocument/didOpen", { textDocument: { uri, languageId: "python", version: 1, text } });
      } else if (cur.text !== text) {
        cur.version++;
        cur.text = text;
        this.notify("textDocument/didChange", {
          textDocument: { uri, version: cur.version },
          contentChanges: [{ text }],
        });
      }
    }
  }

  private toLoc(uri: string, range: any): Loc {
    const file = fileURLToPath(uri);
    const rel = relative(this.repo, file);
    const path = rel.startsWith("..") || isAbsolute(rel) ? file : rel;
    return {
      path,
      line: range.start.line + 1,
      column: range.start.character + 1,
      endLine: range.end.line + 1,
      endColumn: range.end.character + 1,
    };
  }

  private position(path: string, line: number, column: number) {
    return {
      textDocument: { uri: pathToFileURL(this.abs(path)).href },
      position: { line: line - 1, character: column - 1 },
    };
  }

  private locs(result: any): Loc[] {
    if (!result) return [];
    const list = Array.isArray(result) ? result : [result];
    return list.map((l: any) =>
      l.targetUri ? this.toLoc(l.targetUri, l.targetSelectionRange ?? l.targetRange) : this.toLoc(l.uri, l.range),
    );
  }

  async definition(path: string, line: number, column: number): Promise<Loc[]> {
    await this.sync(path);
    return this.locs(await this.request("textDocument/definition", this.position(path, line, column)));
  }

  async references(path: string, line: number, column: number): Promise<Loc[]> {
    await this.sync(path);
    return this.locs(
      await this.request("textDocument/references", {
        ...this.position(path, line, column),
        context: { includeDeclaration: false },
      }),
    );
  }

  async hover(path: string, line: number, column: number): Promise<string> {
    await this.sync(path);
    const r = await this.request("textDocument/hover", this.position(path, line, column));
    if (!r) return "";
    const c = r.contents;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.map((x) => (typeof x === "string" ? x : x.value)).join("\n\n");
    return c.value ?? "";
  }

  stop() {
    if (!this.proc) return;
    try {
      this.proc.kill();
    } catch {}
    this.proc = null;
  }
}
