// geam page: GitHub-style diff in Monaco, Ctrl+click navigation, threads under the line, live updates.
import { escapeHtml, md } from "./markdown";
import { fuzzy, rankInFolders } from "./fuzzy";
import { fileIndex as treeIndex, type FileIndex } from "./filelinks";
import { applyTheme, THEMES } from "./themes";
import { PYTHON, registerPython } from "./python";
import { wireTouch } from "./touch";
import { contentPath, filePath, Keeper } from "./keep";
import { watchNet } from "./net";
import { onBranch, reviewRow, reviewTab, tabNames, type Review } from "../server/row";
import { statusLine, type Status } from "../server/status";

declare const monaco: any;

type ChangedFile = {
  path: string;
  oldPath?: string;
  status: "A" | "M" | "D" | "R";
  additions: number;
  deletions: number;
  binary: boolean;
  /** of its text now */
  print?: string;
  viewed?: boolean;
  changedSinceViewed?: boolean;
};
/** the code Claude changed while answering: see src/server/fix.ts */
type Hunk = { oldStart: number; newStart: number; at: number; lines: string[] };
type FixFile = { path: string; status: "A" | "M" | "D"; additions: number; deletions: number; hunks: Hunk[]; skipped?: "binary" | "large"; truncated?: boolean };
type Fix = { files: FixFile[]; together: string[]; meanwhile: string[] };
type Message = { author: "you" | "claude"; text: string; at: string; sent?: boolean; edited?: boolean; fix?: Fix };
type Thread = {
  id: string;
  path: string;
  side: "old" | "new";
  line: number;
  endLine: number;
  status: "open" | "resolved";
  messages: Message[];
  outdated?: boolean;
  /** set when the code under a resolved comment changed after it was resolved */
  changedSinceResolved?: string;
};
/** endLine, column, mark: from a file link in a thread (`pkg/main.py:3-5`, `pkg/main.py:3:7`); mark lights the lines up */
type Nav = { path: string; line?: number; endLine?: number; column?: number; mark?: boolean };
type Side = "old" | "new";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;


// The review's token, from the address: every request carries it, so the page never depends on a cookie that
// another geam window on the same host could replace.
const token = new URLSearchParams(location.search).get("t") ?? "";
const auth: Record<string, string> = token ? { "x-geam-token": token } : {};

/**
 * At /r/<key>/, on a phone (src/server/hub.ts) and in this machine's one window (src/server/desk.ts), the page shows the
 * other reviews by itself. A review's own server has it at /.
 */
const underPath = /^\/r\/([0-9a-f]+)\//.exec(location.pathname)?.[1];
/** This machine's one window, which `geam start` turns to its review. */
const desk = document.documentElement.dataset.desk !== undefined;
/** The review shown: its key, "" at a review's own server. */
let review = underPath ?? "";
/** Goes up when the page turns to another review: what was asked for the one before is dropped when it arrives. */
let epoch = 0;
/** All reviews share one address there, so what the browser keeps for one review carries its key. */
const ownKey = (key: string) => (review ? `${key}:${review}` : key);

// ---------- requests; without the network, what was kept (keep.ts) ----------
// On this machine the server stays reachable without the internet: nothing needs to go on the disk.
const keeper = new Keeper(Boolean(underPath) && !desk);
keeper.hold(review);
/** Files opened that are not in the branch's changes, and those opened before they were kept. */
const opened = new Map<string, unknown>();
/** No answer: not the server's refusal, which is an Error of its own. */
class NoNet extends Error {}
class TooLarge extends Error {}
/** Not to be had without the network; its message is for the reader. */
class Unavailable extends Error {}

const at = (id: string, path: string) => (id ? `/r/${id}${path}` : path);
const net = watchNet({
  local: !underPath || desk,
  name: underPath ? "This review" : "geam",
  // with no review open (closed below) it is the list that must answer
  ask: (signal) => fetch(review || !underPath ? at(review, "/api/status") : "/reviews.json", { headers: auth, cache: "no-store", signal }),
  changed: () => {
    renderNet();
    if (net.down()) for (const giveUp of [...waiting]) giveUp();
  },
  back: () => (review || !underPath ? reconnect() : net.up()),
  refused: () => void keeper.clear(), // phone access was taken back: the code goes too
});

/** One request to a review's server. */
async function ask(id: string, path: string, body?: unknown, signal?: AbortSignal): Promise<any> {
  let r: Response;
  let j: any;
  try {
    r = await fetch(
      at(id, path),
      body === undefined
        ? { headers: auth, signal }
        : { method: "POST", signal, headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    const text = await r.text(); // the network can go halfway through
    try {
      j = JSON.parse(text);
    } catch {
      if (r.ok) throw new Error("not from geam"); // a Wi-Fi's sign-in page
      j = {};
    }
  } catch (e) {
    throw new NoNet((e as Error).message, { cause: e });
  }
  if (r.status === 401) throw new Error("401: this window is no longer let in (reopen it with geam open)");
  if (r.status === 413) throw new TooLarge(j.error);
  if (r.status === 502 && id) throw new NoNet("the review does not answer");
  if (!r.ok) throw new Error(j.error ?? `${r.status} ${r.statusText}`);
  return j;
}

/** The answers kept as they come; the changed files are kept by keepAll, which knows when they are out of date. */
const KEPT = ["/api/info", "/api/files", "/api/threads", "/api/ls"];
/** This review as it is shown now came from the copies, at least in part. */
let fromCopies = false;

async function copyOf(path: string): Promise<any> {
  const copy = (await keeper.get(review, path)) ?? opened.get(review + path);
  if (copy === undefined) throw new Unavailable(`${net.text().split(" — ")[0]}, and this was not kept on this device`);
  fromCopies = true;
  return copy;
}

async function read(path: string, signal?: AbortSignal): Promise<any> {
  if (net.down()) return copyOf(path);
  const id = review;
  const answer = ask(id, path, undefined, signal);
  try {
    // no answer for a while: the network may have gone without a word
    if (id) {
      let timer = 0;
      const slow = new Promise<"slow">((r) => (timer = window.setTimeout(() => r("slow"), 2000)));
      const first = await Promise.race([answer, slow]).finally(() => clearTimeout(timer));
      if (first === "slow") {
        await net.probe();
        if (net.down()) {
          answer.catch(() => {});
          return copyOf(path);
        }
      }
    }
    const j = await answer;
    if (KEPT.includes(path)) void keeper.put(id, path, j);
    else if (/^\/api\/(content|file)\?/.test(path)) {
      opened.delete(id + path);
      opened.set(id + path, j);
      if (opened.size > 40) opened.delete(opened.keys().next().value!);
    }
    return j;
  } catch (e) {
    if (!(e instanceof NoNet)) throw e;
    void net.probe();
    return copyOf(path);
  }
}

/** Requests that only Claude can answer. */
const forClaude = (path: string, body: any) => path === "/api/finish" || path.endsWith("/send") || (/^\/api\/threads(\/T\d+\/messages)?$/.test(path) && body.send !== false);

/**
 * Comments whose answer did not arrive: each may have reached the server all the same. Once the network is back and
 * the threads are here, the draft of one that did is forgotten, so it does not go twice.
 */
type Unsure = { review: string; draft: string; text: string; arrived: () => boolean };
let unsure: Unsure[] = [];
function maybeSent(path: string, body: any): Unsure | null {
  const id = /^\/api\/threads\/(T\d+)\/messages$/.exec(path)?.[1];
  if (!id && path !== "/api/threads") return null;
  const count = () =>
    id
      ? (state.threads.get(id)?.messages ?? []).filter((m) => m.author === "you" && m.text === body.text).length
      : [...state.threads.values()].filter((t) => t.path === body.path && t.side === body.side && t.messages[0]?.text === body.text).length;
  const before = count();
  return { review, draft: id ? `reply:${id}` : newKey(body), text: body.text, arrived: () => count() > before };
}
function settleUnsure() {
  for (const u of unsure.filter((u) => u.review === review && u.arrived())) {
    if ((draftTexts.get()[u.draft] ?? "").trim() !== u.text) continue; // changed since: a comment of its own
    forgetText(u.draft);
    newDrafts.set(newDrafts.get().filter((d) => newKey(d) !== u.draft));
    if (u.draft.startsWith("reply:")) stale.add(u.draft.slice(6));
  }
  unsure = unsure.filter((u) => u.review !== review);
}

const writing = new Set<Promise<unknown>>();
/** Each write under way: called when the network is gone, for a dead connection may keep it waiting for minutes. */
const waiting = new Set<() => void>();
async function write(path: string, body: any, signal?: AbortSignal): Promise<any> {
  if (net.down() || (net.why() && forClaude(path, body))) throw new Unavailable(net.text());
  const mine = maybeSent(path, body);
  if (mine) unsure = [...unsure.filter((u) => u.review !== mine.review || u.draft !== mine.draft), mine];
  const from = epoch;
  let giveUp = () => {};
  const gone = new Promise<never>((_, no) => (giveUp = () => no(new NoNet("the network is gone"))));
  const answer = Promise.race([ask(review, path, body, signal), gone]);
  waiting.add(giveUp);
  writing.add(answer);
  try {
    const j = await answer;
    if (from === epoch) unsure = unsure.filter((u) => u !== mine); // the caller forgets the draft now
    return j;
  } catch (e) {
    if (!(e instanceof NoNet)) {
      unsure = unsure.filter((u) => u !== mine);
      throw e;
    }
    void net.probe();
    if ((e.cause as Error | undefined)?.name === "TimeoutError") throw e.cause; // the sender says it in its own words
    throw new Unavailable("No answer: the connection may be gone. Try again when it is back.");
  } finally {
    writing.delete(answer);
    waiting.delete(giveUp);
  }
}

/** Ask this review's server. An answer that comes when the page shows another review never arrives at the caller. */
async function api(path: string, body?: unknown, signal?: AbortSignal): Promise<any> {
  const from = epoch;
  const never = () => new Promise<never>(() => {});
  try {
    const j = await (body === undefined ? read(path, signal) : write(path, body, signal));
    return from === epoch ? j : never();
  } catch (e) {
    if (from !== epoch) return never();
    throw e;
  }
}

const state = {
  repo: "",
  build: "",
  attached: false,
  files: [] as ChangedFile[],
  threads: new Map<string, Thread>(),
  current: null as null | { kind: "diff" | "code"; path: string; side?: Side },
  history: [] as Nav[],
  forward: [] as Nav[],
  collapsed: new Set<string>(),
  filter: "",
  repoFiles: null as null | string[],
  /** the tree's files, for the file names in threads that become links (null until /api/ls answered) */
  tree: null as null | FileIndex,
  sendErrors: new Map<string, string>(),
  /** what Claude is doing, from the hooks (src/server/status.ts) */
  status: null as Status | null,
};

let diffEditor: any;
let codeEditor: any;
const diffHost = document.createElement("div");
const codeHost = document.createElement("div");

// ---------- models ----------
const fileUri = (path: string) => monaco.Uri.file(path.startsWith("/") ? path : `${state.repo}/${path}`);
const baseUri = (path: string) => monaco.Uri.parse(`geam-base:/${path}`);
/** Repo-relative for files in the repo; absolute for installed packages. */
const relPath = (uri: any) =>
  uri.scheme !== "file" ? uri.path.replace(/^\//, "") : uri.path.startsWith(state.repo + "/") ? uri.path.slice(state.repo.length + 1) : uri.path;
/** How a path is shown: packages by their name inside site-packages. */
const shown = (path: string) => path.replace(/^.*\/site-packages\//, "📦 ");

function langFor(path: string): string {
  if (/\.pyi?$/.test(path)) return PYTHON;
  const l = monaco.languages.getLanguages().find((l: any) => l.extensions?.some((e: string) => path.endsWith(e)));
  return l?.id ?? "plaintext";
}

function upsertModel(uri: any, text: string, path: string) {
  const m = monaco.editor.getModel(uri);
  if (!m) return monaco.editor.createModel(text, langFor(path), uri);
  if (m.getValue() !== text) m.setValue(text);
  return m;
}

async function fileModel(path: string) {
  const { text } = await api(filePath(path));
  return upsertModel(fileUri(path), text, path);
}

// ---------- file tree ----------
function renderFiles() {
  const nav = $("#files");
  nav.innerHTML = "";
  // as fuzzy as Ctrl+P, over the changed files only; best match first, the normal order when empty
  const files = rankInFolders(state.files, (f) => f.path, state.filter);
  let lastDir: string | null = null;
  for (const f of files) {
    const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    if (dir !== lastDir) {
      const d = document.createElement("div");
      const folded = state.collapsed.has(dir);
      d.className = "dir" + (folded ? " folded" : "");
      d.innerHTML = `<span class="caret">${folded ? "▸" : "▾"}</span>${escapeHtml(dir || "/")}`;
      d.onclick = () => {
        if (folded) state.collapsed.delete(dir);
        else state.collapsed.add(dir);
        renderFiles();
      };
      nav.append(d);
      lastDir = dir;
    }
    const open = [...state.threads.values()].filter((t) => t.path === f.path && t.status === "open").length;
    const el = document.createElement("div");
    el.className = "file" + (state.current?.path === f.path ? " active" : "") + (f.viewed ? " viewed" : "");
    if (state.collapsed.has(dir)) el.style.display = "none";
    el.title = (f.oldPath ? `${f.oldPath} → ${f.path}` : f.path) + (f.changedSinceViewed ? " (changed since you viewed it)" : "");
    el.innerHTML = `<span class="st ${f.status}">${f.status}</span><span class="name">${escapeHtml(f.path.slice(dir ? dir.length + 1 : 0))}</span>${
      f.changedSinceViewed ? `<span class="since" title="changed since you viewed it">changed</span>` : ""
    }${open ? `<span class="badge">${open}</span>` : ""}<span class="num"><span class="a">+${f.additions}</span> <span class="d">−${f.deletions}</span></span>`;
    el.onclick = () => open_({ path: f.path });
    nav.append(el);
  }
  $("#viewcount").textContent = `${state.files.filter((f) => f.viewed).length} / ${state.files.length} viewed`;
  const cur = state.files.find((f) => f.path === state.current?.path);
  $("#viewed-box").style.display = cur ? "" : "none";
  $<HTMLInputElement>("#viewed").checked = Boolean(cur?.viewed);
  renderTouchbar();
  if (net.down()) $<HTMLInputElement>("#viewed").disabled = true;
}

/** Tick Viewed: remember it, then move on to the next file not yet viewed, as GitHub folds the file away. */
async function setViewed(viewed: boolean) {
  const path = state.current?.path;
  if (!path) return;
  await api("/api/viewed", { path, viewed });
  state.files = (await api("/api/files")).files;
  if (viewed) {
    const i = state.files.findIndex((f) => f.path === path);
    const next = [...state.files.slice(i + 1), ...state.files.slice(0, i)].find((f) => !f.viewed);
    if (next) return open_({ path: next.path });
  }
  renderFiles();
}

// ---------- Ctrl+P: any file of the repo ----------
async function openPalette() {
  const box = $("#palette");
  const input = box.querySelector("input") as HTMLInputElement;
  const list = box.querySelector(".list") as HTMLElement;
  // open and take typing at once; the repo's file list fills in when it arrives
  if (box.style.display === "block") return input.focus();
  input.value = "";
  box.style.display = "block";
  input.focus();
  const changed = new Set(state.files.map((f) => f.path));
  let items: string[] = [];
  let sel = 0;
  const draw = () => {
    const q = input.value.trim();
    const all = [...new Set([...state.files.map((f) => f.path), ...(state.repoFiles ?? [])])];
    items = q
      ? all
          .map((p) => [p, fuzzy(p, q)] as const)
          .filter(([, sc]) => sc >= 0)
          .map(([p, sc]) => [p, sc + (changed.has(p) ? 2 : 0)] as const)
          .sort((a, b) => b[1] - a[1])
          .map(([p]) => p)
      : all;
    items = items.slice(0, 60);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.innerHTML = "";
    items.forEach((p, i) => {
      const el = document.createElement("div");
      el.className = "item" + (i === sel ? " sel" : "");
      const f = state.files.find((x) => x.path === p);
      el.innerHTML = `${f ? `<span class="st ${f.status}">${f.status}</span>` : `<span class="st"></span>`}<span>${escapeHtml(p)}</span>`;
      el.onmousedown = (e) => {
        e.preventDefault();
        pick(i);
      };
      list.append(el);
    });
    list.children[sel]?.scrollIntoView({ block: "nearest" });
  };
  const close = () => {
    box.style.display = "none";
    input.onkeydown = input.oninput = null;
  };
  const pick = (i: number) => {
    const p = items[i];
    close();
    if (p) open_({ path: p });
  };
  sel = 0;
  input.oninput = () => {
    sel = 0;
    draw();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Escape") close();
    else if (e.key === "Enter") pick(sel);
    else if (e.key === "ArrowDown") sel = Math.min(items.length - 1, sel + 1);
    else if (e.key === "ArrowUp") sel = Math.max(0, sel - 1);
    else return;
    e.preventDefault();
    if (box.style.display !== "none") draw();
  };
  input.onblur = close;
  draw();
  if (!state.repoFiles) {
    await loadTree();
    if (box.style.display === "block") draw();
  }
}

/**
 * The tree's files, from the server (behind the token like every route): the palette lists them, and a file
 * name in a thread is a link only when it is one of them. Comments are drawn again when the list changed.
 */
let treeLoad: Promise<void> | null = null;
/** goes up each time the list changes, so the comments' boxes are drawn again with it */
let treeVersion = 0;
function loadTree(): Promise<void> {
  treeLoad ??= api("/api/ls").then(
    ({ files }) => {
      const before = state.repoFiles?.join("\0");
      state.repoFiles = files as string[];
      state.tree = treeIndex(state.repoFiles);
      if (files.join("\0") === before) return;
      treeVersion++;
      if (state.current) renderThreads();
    },
    (e) => {
      treeLoad = null;
      throw e;
    },
  );
  return treeLoad;
}

// ---------- Ctrl+Shift+F: search the repo ----------
function showSearch(on: boolean) {
  $("#search").style.display = on ? "flex" : "none";
  $("#files").style.display = on ? "none" : "";
  $("#sidehead").style.display = on ? "none" : "";
  if (on) {
    const input = $("#search input") as HTMLInputElement;
    input.focus();
    input.select();
  }
}

async function runSearch(q: string) {
  const out = $("#search .results");
  out.innerHTML = `<div class="note">Searching…</div>`;
  if (net.down()) return void (out.innerHTML = `<div class="note">${escapeHtml(net.text().split(" — ")[0])}: search is not available now</div>`);
  const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
  out.innerHTML = results.length ? "" : `<div class="note">Nothing found</div>`;
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig");
  // the branch's own files first, in file-tree order; the rest of the repo after
  const order = new Map(state.files.map((f, i) => [f.path, i]));
  const rank = (p: string) => order.get(p) ?? state.files.length;
  const sorted = (results as { path: string; line: number; text: string }[])
    .map((r, i) => ({ r, i }))
    .sort((a, b) => rank(a.r.path) - rank(b.r.path) || a.i - b.i)
    .map(({ r }) => r);
  // a long line starts a little before the match, so the match is on screen
  const snippet = (text: string) => {
    const t = text.trim();
    const at = t.toLowerCase().indexOf(q.toLowerCase());
    return at > 30 ? "…" + t.slice(at - 20) : t;
  };
  let group = "";
  for (const r of sorted) {
    if (r.path !== group) {
      group = r.path;
      if (!order.has(r.path) && !out.querySelector(".rest") && out.children.length) {
        out.insertAdjacentHTML("beforeend", `<div class="note rest">Elsewhere in the repo</div>`);
      }
      const g = document.createElement("div");
      g.className = "group";
      g.textContent = `${r.path} (${results.filter((x: any) => x.path === r.path).length})`;
      out.append(g);
    }
    const el = document.createElement("div");
    el.className = "hit";
    el.innerHTML = `<span class="ln">${r.line}</span><span class="tx">${escapeHtml(snippet(r.text)).replace(re, (m) => `<mark>${m}</mark>`)}</span>`;
    el.onclick = () => open_({ path: r.path, line: r.line });
    out.append(el);
  }
  if (results.length >= 300) out.insertAdjacentHTML("beforeend", `<div class="note">First 300 hits shown</div>`);
}

// ---------- navigation ----------
function here(): Nav | null {
  if (!state.current) return null;
  const ed = state.current.kind === "diff" ? diffEditor.getModifiedEditor() : codeEditor;
  return { path: state.current.path, line: ed.getVisibleRanges()[0]?.startLineNumber };
}

/** Counts the files asked for: what arrives for an earlier one than the last is not shown any more. */
let asked = 0;
/** The last file asked for, on its way or shown. */
let opening: Promise<void> = Promise.resolve();

/** Show a file (its diff when it changed); if it cannot be shown, say why instead of doing nothing. */
function open_(nav: Nav, push = true): Promise<void> {
  const mine = ++asked;
  return (opening = show(nav, push, () => mine === asked).catch((e) => toast(`Could not open ${nav.path}: ${(e as Error).message}`, true)));
}

/** `ready` is asked once the file's text is here, just before it is shown: false leaves everything as it is. */
async function show(nav: Nav, push: boolean, ready: () => boolean) {
  hideSelButton();
  if (push) showDrawer(false);
  if (push && state.current) {
    state.history.push(here()!);
    state.forward = [];
  }
  const f = state.files.find((x) => x.path === nav.path);
  const done =
    f && !f.binary && f.status === "A" ? await showWhole(f, "new", ready)
    : f && !f.binary && f.status === "D" ? await showWhole(f, "old", ready)
    : f && !f.binary ? await showDiff(f, ready)
    : await showCode(nav.path, ready);
  if (!done) return;
  if (nav.line) {
    const ed = state.current!.kind === "diff" ? diffEditor.getModifiedEditor() : codeEditor;
    const end = Math.max(nav.line, nav.endLine ?? nav.line);
    if (end > nav.line) ed.revealRangeInCenter(new monaco.Range(nav.line, 1, end, 1));
    else ed.revealLineInCenter(nav.line);
    ed.setPosition({ lineNumber: nav.line, column: nav.column ?? 1 });
    if (nav.mark) {
      highlight(ed, nav.line, end);
      // a link to lines under discussion lands on their open comment
      const side = sideOf(ed);
      const t = threadOrder().find((t) => t.status === "open" && t.path === nav.path && t.side === side && t.line <= end && t.endLine >= nav.line!);
      if (t) showThread(t.id);
    }
    ed.focus();
  }
  ($("#back") as HTMLButtonElement).disabled = state.history.length === 0;
  renderFiles();
}

/** The lines a file link pointed at, marked for a few seconds (a click elsewhere would hide a selection). */
let gotoMark: { decos: any; timer: number } | null = null;
function highlight(ed: any, line: number, endLine: number) {
  if (gotoMark) {
    gotoMark.decos.clear();
    clearTimeout(gotoMark.timer);
  }
  const decos = ed.createDecorationsCollection([
    { range: new monaco.Range(line, 1, endLine, 1), options: { isWholeLine: true, className: "geam-goto-lines" } },
  ]);
  gotoMark = { decos, timer: window.setTimeout(() => decos.clear(), 4000) };
}

/** A file name in a thread's text (markdown.ts made it a link): open that file there, as Ctrl+click does. */
function wireFileLinks(el: HTMLElement) {
  el.querySelectorAll<HTMLAnchorElement>("a.filelink").forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const n = (k: string) => (a.dataset[k] ? Number(a.dataset[k]) : undefined);
      open_({ path: a.dataset.path!, line: n("line"), endLine: n("endLine"), column: n("column"), mark: true });
    };
  });
}

function back() {
  const nav = state.history.pop();
  if (!nav) return;
  const cur = here();
  if (cur) state.forward.push(cur);
  open_(nav, false);
}

function forward() {
  const nav = state.forward.pop();
  if (!nav) return;
  const cur = here();
  if (cur) state.history.push(cur);
  open_(nav, false);
}

// ---------- theme, remembered ----------
let theme = localStorage.getItem("geam.theme") ?? "dusk";
function setTheme(name: string) {
  theme = applyTheme(monaco, name);
  localStorage.setItem("geam.theme", theme);
  $<HTMLSelectElement>("#theme").value = theme;
}

// what an earlier version kept for its ⚙ setting: the fix under an answer is always shown now
localStorage.removeItem("geam.threadFix");

// ---------- ? : the controls ----------
const HELP: [string, [string, string][]][] = [
  ["Reading", [["Next change", "n"], ["Previous change", "p"], ["Next file", "]"], ["Previous file", "["], ["Go to definition", "Ctrl+click"], ["Signature and docs", "~hover the name"], ["Every use of a name", "Shift+F12"], ["Back", "Alt+←"], ["Forward", "Alt+→"], ["Back / forward by mouse", "~the side buttons"]]],
  ["Finding", [["Open any file", "Ctrl+P"], ["Search the repo", "Ctrl+Shift+F"], ["Filter the file list, as fuzzily as Ctrl+P", "~the box above the files"]]],
  ["Comments", [["Next comment", "t"], ["Previous comment", "Shift+T"], ["Walk open only / all", "~click the count in ‹ N open ›"], ["Fold / unfold a comment", "~click its header"], ["Fold / unfold all in the file", "z"], ["Comment on the selection", "c"], ["…or", "~the Comment button beside it"], ["Comment on a line", "~click its number"], ["On several lines", "~drag over the numbers"], ["Send what you typed", "Ctrl+Enter"], ["Finish review: send from its box", "Ctrl+Enter"], ["Close a new comment, or that box", "Esc"]]],
  ["View", [["Bigger text", "Ctrl+="], ["Smaller text", "Ctrl+−"], ["Mark a file read", "~Viewed, top right"], ["Open reviews: switch to another", "r"], ...(desk ? [["Close a review", "~× on its tab, or a middle click"] as [string, string]] : []), ["These controls", "?"]]],
];
/** On a phone these come first. */
const TOUCH: (typeof HELP)[number] = ["By touch", [["Comment on a line", "~tap its number"], ["On several lines", "~then tap the last one's number"], ["Go to definition, comment on a name", "~press it for a moment"], ["Files, search, theme, text size", "~☰"], ["Show hidden lines", "~tap their row"], ["Fold / unfold a comment", "~tap its header"]]];
function showHelp(on: boolean) {
  const el = $("#help");
  const built = phone ? "phone" : "wide";
  if (el.dataset.built !== built) {
    el.dataset.built = built;
    el.innerHTML = `<div class="card"><h2>Controls</h2><div class="cols">${(phone ? [TOUCH, ...HELP] : HELP).map(
      ([group, rows]) =>
        `<h3>${group}</h3>` +
        rows
          .map(([what, keys]) => {
            // "~text" is a description, not a key
            const how = keys.startsWith("~")
              ? `<span class="how">${escapeHtml(keys.slice(1))}</span>`
              : keys.split(" / ").map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(" ");
            return `<div class="row"><span>${what}</span><span>${how}</span></div>`;
          })
          .join(""),
    ).join("")}</div><div class="foot">${phone ? "A tap outside closes this." : "Esc or a click outside closes this."}</div></div>`;
    el.onclick = (e) => {
      if (e.target === el) showHelp(false);
    };
  }
  el.hidden = !on;
}

// ---------- the open reviews: this window switches to the one you click (src/server/desk.ts) ----------
/** The list's address, by the name this page uses for this machine; "" where this page has the list (listReviews). */
let listAt = "";
let hasList = false;
function wireReviews(port: number | null) {
  if (hasList || (!port && !underPath)) return;
  hasList = true;
  if (!underPath) listAt = `http://${location.hostname}:${port}`;
  const btn = $("#reviews-btn");
  btn.hidden = false;
  btn.onclick = () => showReviews($("#reviews").hidden);
  window.addEventListener("pointerdown", (e) => {
    if (!(e.target as HTMLElement).closest?.("#reviews, #reviews-btn")) showReviews(false);
  }, true);
  if (desk) drawTabs();
  $("#reviews").onkeydown = (e) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const rows = [...$("#reviews").querySelectorAll<HTMLElement>("a")];
    rows[(rows.indexOf(document.activeElement as HTMLElement) + step + rows.length) % rows.length]?.focus();
  };
}
function showReviews(on: boolean) {
  const el = $("#reviews");
  if (!hasList || el.hidden === !on) return;
  const btn = $("#reviews-btn");
  btn.setAttribute("aria-expanded", String(on));
  el.hidden = !on;
  if (!on) return;
  el.innerHTML = `<p>Looking…</p>`;
  const place = () => {
    const b = btn.getBoundingClientRect();
    el.style.top = `${b.bottom + 6}px`;
    el.style.left = `${Math.max(8, Math.min(b.left, innerWidth - el.offsetWidth - 8))}px`;
  };
  place();
  void fillReviews(place);
}
/** The menu's rows, from the server; again while it is open when they change. */
async function fillReviews(place: () => void) {
  const el = $("#reviews");
  const list = async () => {
    if (underPath) return listReviews();
    // the browser's cookie for this review lets it in
    const r = await fetch(`${listAt}/reviews.json`, { credentials: "include" });
    if (!r.ok) throw new Error(`${r.status}`);
    return ((await r.json()) as { reviews: Review[] }).reviews;
  };
  await list()
    .then((reviews) => {
      const on = (document.activeElement as HTMLElement | null)?.closest("#reviews a")?.getAttribute("href");
      el.innerHTML = `<ul>${reviews.map((r) => reviewRow(r, r.here ? "#" : underPath ? `/r/${r.key}/` : `${listAt}/go/${r.key}`, desk)).join("")}</ul>${reviews.length < 2 ? "<p>No other review is open.</p>" : ""}`;
      const here = el.querySelector<HTMLElement>(".here a");
      if (here) here.onclick = (e) => {
        e.preventDefault();
        showReviews(false);
      };
      const before = [...el.querySelectorAll<HTMLElement>("a")].find((a) => a.getAttribute("href") === on);
      if (!el.hidden) (before ?? el.querySelector<HTMLElement>("li:not(.here) a") ?? here)?.focus();
    })
    .catch(() => (el.innerHTML = "<p>The list does not answer. Run <code>geam list</code> to start it again.</p>"))
    .finally(place);
}

/** Single keys work only while reading: never while typing in a box. */
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  if (t.classList?.contains("inputarea")) return false; // Monaco's own hidden input: that is reading
  return t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable;
}

function stepFile(dir: 1 | -1) {
  const i = state.files.findIndex((f) => f.path === state.current?.path);
  const next = state.files[(i + dir + state.files.length) % state.files.length];
  if (next) open_({ path: next.path });
}

// ---------- a phone: one column, the file list in a drawer, buttons at the bottom (style.css, html.phone) ----------
const smallScreen = matchMedia("(max-width: 700px), (max-width: 1000px) and (max-height: 500px)");
let phone = smallScreen.matches;
/** What the editors do otherwise on a phone; the second list is what they do on a wide window. */
const PHONE_CODE = { glyphMargin: false, lineNumbersMinChars: 3, lineDecorationsWidth: 12, wordWrap: "on", stickyScroll: { enabled: false }, scrollbar: { verticalScrollbarSize: 6, horizontalScrollbarSize: 6 }, contextmenu: false, folding: false, domReadOnly: true };
const WIDE_CODE = { glyphMargin: true, lineNumbersMinChars: 5, lineDecorationsWidth: 10, wordWrap: "off", stickyScroll: { enabled: true }, scrollbar: { verticalScrollbarSize: 14, horizontalScrollbarSize: 12 }, contextmenu: true, folding: true, domReadOnly: false };

function showDrawer(on: boolean) {
  document.documentElement.classList.toggle("drawer", on);
  if (!on && $("#side").contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
}
/** The page's parts for the screen it is on; the top bar is the head of the drawer on a phone. */
function layPage() {
  document.documentElement.classList.toggle("phone", phone);
  showDrawer(false);
  if (phone) $("#side").prepend($("#top"));
  else document.body.prepend($("#top"));
}
layPage();
function layEditors() {
  const split = $<HTMLInputElement>("#split").checked;
  const how = phone ? PHONE_CODE : WIDE_CODE;
  codeEditor.updateOptions(how);
  diffEditor.updateOptions({ ...how, renderSideBySide: split && !phone, renderOverviewRuler: !phone, diffWordWrap: phone ? "on" : "inherit" });
}
smallScreen.addEventListener("change", () => {
  phone = smallScreen.matches;
  layPage();
  fontSize = savedFont();
  if (!codeEditor) return;
  layEditors();
  applyFont();
  renderThreads();
});

/** The bottom bar's own buttons, as they stand. */
function renderTouchbar() {
  const button = (name: string) => $<HTMLButtonElement>(`#touchbar [data-do="${name}"]`);
  const cur = state.files.find((f) => f.path === state.current?.path);
  for (const b of ["change-prev", "change-next"]) button(b).disabled = state.current?.kind !== "diff"; // a new file is one change
  button("viewed").disabled = !cur || net.down();
  button("viewed").setAttribute("aria-pressed", String(Boolean(cur?.viewed)));
}
function wireTouchbar() {
  const does: Record<string, () => void> = {
    "change-prev": () => diffEditor.goToDiff("previous"),
    "change-next": () => diffEditor.goToDiff("next"),
    "file-prev": () => stepFile(-1),
    "file-next": () => stepFile(1),
    "thread-prev": () => stepThread(-1),
    "thread-next": () => stepThread(1),
    viewed: () => setViewed(!state.files.find((f) => f.path === state.current?.path)?.viewed),
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>("#touchbar button")) b.onclick = does[b.dataset.do!] ?? null; // Finish review: wireFinish
  $("#files-btn").onclick = () => showDrawer(true);
  $("#scrim").onclick = () => showDrawer(false);
  $("#search-btn").onclick = () => showSearch(true);
}

/**
 * The on-screen keyboard covers the page's lower half and leaves the page as tall as it was (iOS): the page takes
 * the part still seen instead, and the box being typed in is scrolled into it.
 */
function fitKeyboard() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (!vv || !phone || vv.scale > 1.05) return; // zoomed in by the reader: leave it
  const keyboard = root.clientHeight - vv.height > 120 && (typingBox() || ["#side", "#finish-box"].some((s) => $(s).contains(document.activeElement)));
  root.classList.toggle("typing", Boolean(keyboard));
  if (keyboard) {
    root.style.setProperty("--seen", `${vv.height}px`);
    root.style.setProperty("--seen-top", `${vv.offsetTop}px`);
  } else for (const p of ["--seen", "--seen-top"]) root.style.removeProperty(p);
  requestAnimationFrame(showTyping);
  setTimeout(showTyping, 150); // once the editor has its new height
}
const typingBox = () => (document.activeElement as HTMLElement | null)?.closest?.<HTMLTextAreaElement>(".geam-thread textarea") ?? null;
/** The box being typed in, with its buttons when they fit, on screen above the keyboard. */
function showTyping() {
  const ta = typingBox();
  const editor = ta && editorsInView().find((v) => v.editor.getDomNode().contains(ta))?.editor;
  if (!editor || !document.documentElement.classList.contains("typing")) return;
  // Where they are in the editor's scroll, not on screen: after a scroll Monaco moves them only at the next draw, and
  // this may run again before it.
  const zone = [...zoneMap(editor).values()].find((e) => e.dom.contains(ta));
  const at = zone && zoneSpan(editor, zone);
  const drawn = zone?.dom.getBoundingClientRect();
  if (!at || !drawn?.height) return;
  const start = at.top + ta.getBoundingClientRect().top - drawn.top;
  const end = at.top + (ta.parentElement ?? ta).getBoundingClientRect().bottom - drawn.top;
  const from = editor.getScrollTop();
  const to = Math.min(Math.max(from, end + 6 - editor.getDomNode().getBoundingClientRect().height), start - 6);
  if (Math.abs(to - from) >= 1) scrollEditor(editor, to);
}
window.visualViewport?.addEventListener("resize", fitKeyboard);
window.visualViewport?.addEventListener("scroll", fitKeyboard);
for (const ev of ["focusin", "focusout"]) document.addEventListener(ev, () => phone && setTimeout(fitKeyboard, 0));

// ---------- font size (A−/A+, Ctrl+−/Ctrl+=), remembered in this browser, a phone's apart ----------
const fontKey = () => (phone ? "geam.fontSize.phone" : "geam.fontSize");
const savedFont = () => Number(localStorage.getItem(fontKey())) || (phone ? 13 : 15);
let fontSize = savedFont();
function applyFont() {
  fontSize = Math.min(28, Math.max(10, fontSize));
  localStorage.setItem(fontKey(), String(fontSize));
  document.documentElement.style.setProperty("--ui", `${phone ? fontSize + 2 : fontSize}px`);
  for (const ed of [diffEditor, codeEditor]) ed?.updateOptions({ fontSize });
}

async function showDiff(f: ChangedFile, ready: () => boolean) {
  const c = await api(contentPath(f));
  if (!ready()) return false;
  const original = upsertModel(baseUri(f.oldPath ?? f.path), c.old, f.path);
  const modified = upsertModel(fileUri(f.path), c.new, f.path);
  if (state.current?.kind !== "diff" || diffEditor.getModel()?.modified !== modified) diffEditor.setModel({ original, modified });
  markSince(diffEditor.getModifiedEditor(), c.since);
  state.current = { kind: "diff", path: f.path };
  diffHost.style.display = "block";
  codeHost.style.display = "none";
  $("#filename").textContent = f.oldPath ? `${f.oldPath} → ${f.path}` : f.path;
  $("#filestat").innerHTML = `<span class="num"><span class="a">+${f.additions}</span> <span class="d">−${f.deletions}</span></span>`;
  renderThreads();
  return true;
}

/** The lines changed since the file was ticked Viewed (the server's since): a thin bar beside their numbers. */
const sinceDecos = new WeakMap<any, any>();
function markSince(editor: any, ranges: [number, number][] = []) {
  sinceDecos.get(editor)?.clear();
  sinceDecos.set(
    editor,
    editor.createDecorationsCollection(
      ranges.map(([a, b]) => ({ range: new monaco.Range(a, 1, b, 1), options: { isWholeLine: true, lineNumberClassName: "geam-since-line" } })),
    ),
  );
}

/** A new or deleted file, as GitHub shows it: one column, every line marked added (or removed). */
const wholeDecos = new WeakMap<any, any>();
async function showWhole(f: ChangedFile, side: Side, ready: () => boolean) {
  const c = await api(contentPath(f));
  if (!ready()) return false;
  const m = side === "new" ? upsertModel(fileUri(f.path), c.new, f.path) : upsertModel(baseUri(f.path), c.old, f.path);
  codeEditor.setModel(m);
  markSince(codeEditor, side === "new" ? c.since : []);
  state.current = { kind: "code", path: f.path, side };
  diffHost.style.display = "none";
  codeHost.style.display = "block";
  $("#filename").textContent = f.path;
  $("#filestat").innerHTML = side === "new" ? `<span class="num"><span class="a">+${f.additions}</span> new file</span>` : `<span class="num"><span class="d">−${f.deletions}</span> deleted</span>`;
  // the empty line after a final newline is not a line of the file (GitHub does not count it)
  const n = Math.max(1, m.getLineCount() - (m.getLineCount() > 1 && m.getLineContent(m.getLineCount()) === "" ? 1 : 0));
  const cls = side === "new" ? "geam-added-line" : "geam-removed-line";
  wholeDecos.get(codeEditor)?.clear();
  wholeDecos.set(
    codeEditor,
    codeEditor.createDecorationsCollection([
      { range: new monaco.Range(1, 1, n, 1), options: { isWholeLine: true, className: cls, linesDecorationsClassName: `${cls}-sign` } },
    ]),
  );
  renderThreads();
  return true;
}

async function showCode(path: string, ready: () => boolean) {
  const m = await fileModel(path);
  if (!ready()) return false;
  wholeDecos.get(codeEditor)?.clear();
  markSince(codeEditor, []);
  codeEditor.setModel(m);
  state.current = { kind: "code", path, side: "new" };
  diffHost.style.display = "none";
  codeHost.style.display = "block";
  $("#filename").textContent = shown(path);
  $("#filestat").textContent = path.startsWith("/") ? "(installed package, read-only)" : "(unchanged)";
  renderThreads();
  return true;
}

// ---------- threads under the line ----------
type ZoneEntry = { zoneId: string; zone: any; dom: HTMLElement; key: string; draft?: boolean; off?: () => void; sig?: string; model?: any };
const zones = new WeakMap<any, Map<string, ZoneEntry>>();
const decorations = new WeakMap<any, any>();

function editorsInView(): { editor: any; side: Side }[] {
  if (!state.current) return [];
  if (state.current.kind === "code") return [{ editor: codeEditor, side: state.current.side ?? "new" }];
  return [
    { editor: diffEditor.getOriginalEditor(), side: "old" },
    { editor: diffEditor.getModifiedEditor(), side: "new" },
  ];
}

/**
 * On a phone the diff is one column, and Monaco keeps of the old side only its line numbers: comments on that
 * side go under the matching line of the new one.
 */
const oneColumn = () => phone && state.current?.kind === "diff";
/** The editor a side's comments are drawn in. */
function boxEditor(side: Side) {
  if (oneColumn()) return diffEditor.getModifiedEditor();
  const views = editorsInView();
  return (views.find((v) => v.side === side) ?? views[0])?.editor;
}
/** The line a box goes under in boxEditor(side): its own, or for the old side in one column, where that line went. */
function boxLine(side: Side, line: number): number {
  if (side === "new" || !oneColumn()) return line;
  let moved = 0;
  for (const c of diffEditor.getLineChanges() ?? []) {
    // an end of 0: nothing on that side, and the start is the line before
    const gone = c.originalEndLineNumber ? c.originalEndLineNumber - c.originalStartLineNumber + 1 : 0;
    const came = c.modifiedEndLineNumber ? c.modifiedEndLineNumber - c.modifiedStartLineNumber + 1 : 0;
    if (line < c.originalStartLineNumber + (gone ? 0 : 1)) break;
    if (gone && line <= c.originalEndLineNumber) return came ? c.modifiedEndLineNumber : c.modifiedStartLineNumber;
    moved += came - gone;
  }
  return line + moved;
}

function zoneMap(editor: any) {
  let m = zones.get(editor);
  if (!m) zones.set(editor, (m = new Map()));
  return m;
}

function stopKeys(el: HTMLElement) {
  // keep Monaco's shortcuts out of the thread's text boxes
  for (const ev of ["keydown", "keypress", "keyup", "mousedown", "wheel"] as const) {
    el.addEventListener(ev, (e) => e.stopPropagation());
  }
}

/** The comment last clicked or typed in: the one whose place on screen matters most. */
let lastTouched: string | null = null;

/** Where a box starts and ends in its editor's scroll, from Monaco's layout (its element moves only at the next draw). */
function zoneSpan(editor: any, e: ZoneEntry) {
  const all = editor.getWhitespaces();
  const i = all.findIndex((w: any) => w.id === e.zoneId);
  if (i < 0) return null;
  let top = editor.getBottomForLineNumber(e.zone.afterLineNumber);
  // the ones above it under the same line. Lines are compared with each other only: these count as drawn (a wrapped
  // line is several, a hidden one none), the zone's own as in the file
  for (const w of all.slice(0, i)) if (w.afterLineNumber === all[i].afterLineNumber) top += w.height;
  return { top, bottom: top + all[i].height };
}

/**
 * Scroll an editor. The two sides of a diff scroll together, and Monaco makes the side without the box as long
 * as the other only a moment later: until then that side stops short, and pulls this one back with it. So
 * this side does not listen to the other one until both are long enough.
 */
function scrollEditor(editor: any, top: number) {
  const sides = [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor()];
  const other = sides[1 - sides.indexOf(editor)];
  const short = () => editor.getScrollTop() + other.getLayoutInfo().height > other.getScrollHeight();
  const paired = sides.includes(editor) && top + other.getLayoutInfo().height > other.getScrollHeight();
  if (paired && !Object.hasOwn(editor, "setScrollTop")) {
    editor.setScrollTop = () => {}; // what the diff calls to follow the other side
    let tries = 0;
    const release = () => {
      if (short() && ++tries < 20) return setTimeout(release, 10);
      delete editor.setScrollTop;
      other.setScrollTop(editor.getScrollTop());
    };
    setTimeout(release, 0); // after Monaco's own, set when the box changed
  }
  Object.getPrototypeOf(editor).setScrollTop.call(editor, Math.max(0, top), monaco.editor.ScrollType.Immediate);
}

/**
 * Do something that adds, removes or resizes boxes, and leave the view where it was. What keeps its place is
 * the box last touched, if it is in view, else what is at the top of the window (a box, or a line of code).
 * A box keeps its top while that is on screen, else its end (the reply box), else the text being read; and the
 * reply box of the one last touched stays on screen when the box outgrows the window.
 */
let holding = false;
function holdView(editor: any, change: () => void) {
  if (holding) return change();
  const view = () => ({ from: editor.getScrollTop(), to: editor.getScrollTop() + editor.getLayoutInfo().height });
  const was = view();
  const inView = [...zoneMap(editor).values()]
    .flatMap((e) => {
      const at = e.model && e.model !== editor.getModel() ? null : zoneSpan(editor, e);
      return at && at.bottom > was.from && at.top < was.to ? [{ key: e.key, ...at }] : [];
    })
    .sort((a, b) => a.top - b.top);
  const touched = inView.find((b) => b.key === lastTouched);
  const box = touched ?? inView.find((b) => b.top <= was.from);
  const line = editor.getVisibleRanges()[0]?.startLineNumber;
  const lineTop = line && editor.getTopForLineNumber(line);
  holding = true;
  try {
    change();
  } finally {
    holding = false;
  }
  const entry = box && zoneMap(editor).get(box.key);
  const now = entry && zoneSpan(editor, entry);
  let top = was.from;
  if (box && now) {
    const topSeen = box.top >= was.from;
    const endSeen = box.bottom <= was.to;
    top += !topSeen && endSeen ? now.bottom - box.bottom : now.top - box.top;
    if (touched && topSeen && endSeen) top = Math.max(top, now.bottom - (was.to - was.from));
    if (now.bottom <= top) top = now.top - 48; // it shrank (folded) to somewhere above the window
  } else if (line) top += editor.getTopForLineNumber(line) - lineTop;
  if (Math.abs(top - editor.getScrollTop()) < 1) return;
  scrollEditor(editor, top);
}

function addZone(editor: any, key: string, afterLine: number, dom: HTMLElement, draft = false, last = false) {
  const map = zoneMap(editor);
  const wrap = document.createElement("div");
  wrap.className = "geam-thread-zone";
  wrap.append(dom);
  pauseButtons(wrap);
  stopKeys(wrap);
  // as iOS does by itself: a tap on Send leaves the caret in the box, and the keyboard up
  wrap.addEventListener("mousedown", (e) => phone && (e.target as Element).closest("button, .sending") && e.preventDefault());
  for (const ev of ["focusin", "mousedown"]) wrap.addEventListener(ev, () => (lastTouched = key));
  const zone = { afterLineNumber: afterLine, heightInPx: 120, domNode: wrap, suppressMouseDown: false, ...(last && { ordinal: 20000 }) }; // last: below the deleted code
  let zoneId = "";
  editor.changeViewZones((acc: any) => (zoneId = acc.addZone(zone)));
  const entry: ZoneEntry = { zoneId, zone, dom: wrap, key, draft };
  map.set(key, entry);
  const fit = () => {
    const h = Math.ceil(dom.getBoundingClientRect().height) + 4;
    if (h > 4 && Math.abs(h - zone.heightInPx) > 1) {
      zone.heightInPx = h;
      holdView(editor, () => editor.changeViewZones((acc: any) => acc.layoutZone(zoneId)));
    }
  };
  new ResizeObserver(fit).observe(dom);
  // The zone is as wide as the longest code line; the box takes the visible width of its pane instead, and
  // stays put when the code scrolls sideways (as GitHub's comments do).
  const place = () => {
    const li = editor.getLayoutInfo();
    dom.style.width = `${Math.max(240, Math.min(900, li.contentWidth - li.verticalScrollbarWidth - (phone ? 2 : 16)))}px`;
    dom.style.transform = `translateX(${editor.getScrollLeft()}px)`;
  };
  place();
  // its real height from the start (Monaco keeps the box undrawn until the next frame): a box that begins
  // small and grows back would lose the scroll position
  const { display } = wrap.style;
  wrap.style.display = "block";
  fit();
  wrap.style.display = display;
  requestAnimationFrame(fit);
  const subs = [editor.onDidLayoutChange(place), editor.onDidScrollChange(place)];
  entry.off = () => subs.forEach((d) => d.dispose());
  return entry;
}

function removeZone(editor: any, key: string) {
  const map = zoneMap(editor);
  const e = map.get(key);
  if (!e) return;
  editor.changeViewZones((acc: any) => acc.removeZone(e.zoneId));
  e.off?.();
  map.delete(key);
}

// ---------- drafts: what you are typing survives refreshes, file switches and reloads ----------
type NewDraft = { path: string; side: Side; line: number; endLine: number };
const store = <T,>(key: string, empty: T) => ({
  get: (): T => JSON.parse(localStorage.getItem(ownKey(key)) ?? "null") ?? structuredClone(empty), // the caller changes what it gets
  set: (v: T) => localStorage.setItem(ownKey(key), JSON.stringify(v)),
});
const draftTexts = store<Record<string, string>>("geam.drafts", {});
const newDrafts = store<NewDraft[]>("geam.newDrafts", []);
const newKey = (d: NewDraft) => `new:${d.path}:${d.side}:${d.line}:${d.endLine}`;

/** Keep a textarea's text under a key, and put it back. */
function keepText(ta: HTMLTextAreaElement, key: string) {
  ta.dataset.draft = key;
  ta.value = draftTexts.get()[key] ?? "";
  ta.addEventListener("input", () => {
    const all = draftTexts.get();
    if (ta.value) all[key] = ta.value;
    else {
      delete all[key];
      forgetSend(key); // given up: the same words typed again are a new comment
    }
    draftTexts.set(all);
  });
}
function forgetText(key: string) {
  const all = draftTexts.get();
  delete all[key];
  draftTexts.set(all);
  forgetSend(key);
}

// ---------- sending: once, however often it is tapped, also when the answer to it is lost ----------
type Act = "send" | "fix" | "note";
/** The boxes being sent now, by draft key, and the button that did it. */
const sending = new Map<string, Act>();
const SEND_TIMEOUT = 60_000; // a dead connection may never say so
/**
 * The id each send without an answer went out with, and what it sent. The same again is a retry and takes the same
 * id: the server knows whether the first one arrived (src/server/sends.ts). Kept over a reload, as the drafts are.
 */
const sendIds = store<Record<string, { what: string; id: string }>>("geam.sendIds", {});
function forgetSend(key: string) {
  const all = sendIds.get();
  if (!all[key]) return;
  delete all[key];
  sendIds.set(all);
}
/** Not crypto.randomUUID: a phone gets the page over plain http, where browsers do not have it. */
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Post a send with its id. A failure leaves the id for the retry; an answer, whatever it says, ends it. */
async function postSend(key: string, path: string, body: object, what = JSON.stringify([path, body])): Promise<any> {
  const all = sendIds.get();
  if (all[key]?.what !== what) sendIds.set({ ...all, [key]: { what, id: newId() } });
  const { id } = sendIds.get()[key];
  try {
    const r = await api(path, { ...body, sendId: id }, AbortSignal.timeout(SEND_TIMEOUT));
    forgetSend(key);
    return r;
  } catch (e) {
    if ((e as Error).name === "TimeoutError") throw new Unavailable("No answer from geam. Your text is kept: send it again");
    throw e;
  }
}

/** The buttons of the boxes with this draft, as they stand: while it is being sent none sends, and the one pressed says so. */
function showSending(key: string, root: ParentNode = document) {
  const act = sending.get(key);
  for (const ta of root.querySelectorAll<HTMLTextAreaElement>(`textarea[data-draft="${CSS.escape(key)}"]`)) {
    ta.readOnly = Boolean(act); // not disabled: that would close a phone's keyboard
    const actions = ta.parentElement!.querySelector(".actions")!;
    actions.classList.toggle("sending", Boolean(act));
    for (const b of actions.querySelectorAll<HTMLButtonElement>("button:is([data-act=send], [data-act=fix], [data-act=note], [data-act=cancel])")) {
      b.disabled = Boolean(act) || isPaused(b);
      b.dataset.label ??= b.textContent!;
      b.textContent = act === b.dataset.act ? "Sending…" : b.dataset.label;
    }
  }
}
/** Send a box's text, unless it is being sent already. A box drawn again meanwhile shows it too (threadDom, draftDom). */
async function whileSending(key: string, act: Act, send: () => Promise<void>) {
  if (sending.has(key)) return;
  sending.set(key, act);
  showSending(key);
  try {
    await send();
  } finally {
    sending.delete(key);
    showSending(key);
  }
}

// ---------- folding: a comment shrinks to its header line (click it; z for every comment in the file) ----------
const foldChoices = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(ownKey("geam.folded")) ?? "{}");
  } catch {
    return {};
  }
};
/** Folded if you folded it; otherwise resolved comments are folded (unless their code changed since) and open ones are not. */
const isFolded = (t: Thread) => foldChoices()[t.id] ?? (t.status === "resolved" && !t.changedSinceResolved);
/** A resolved comment whose code just changed unfolds, once for each change, whatever you chose before. */
function unfoldOnChange(t: Thread) {
  if (!t.changedSinceResolved) return;
  const seen: Record<string, string> = JSON.parse(localStorage.getItem(ownKey("geam.unfoldedFor")) ?? "{}");
  if (seen[t.id] === t.changedSinceResolved) return;
  seen[t.id] = t.changedSinceResolved;
  localStorage.setItem(ownKey("geam.unfoldedFor"), JSON.stringify(seen));
  const c = foldChoices();
  delete c[t.id];
  localStorage.setItem(ownKey("geam.folded"), JSON.stringify(c));
}
function setFolded(ids: string[], folded: boolean) {
  const c = foldChoices();
  for (const id of ids) {
    c[id] = folded;
    for (const el of document.querySelectorAll(`.geam-thread[data-thread="${id}"]`)) el.classList.toggle("folded", folded);
  }
  localStorage.setItem(ownKey("geam.folded"), JSON.stringify(c));
}
/** z: fold every comment of the file in view, or unfold them all when all are folded already. */
function toggleFoldAll() {
  const here = [...state.threads.values()].filter((t) => t.path === state.current?.path);
  if (here.length) setFolded(here.map((t) => t.id), here.some((t) => !isFolded(t)));
}
/** The first line of a message, as plain text, for a folded header. */
function preview(text: string) {
  const line = text.split("\n").map((l) => l.replace(/^[#>*\-\s`]+/, "").trim()).find(Boolean) ?? "";
  return line.length > 140 ? line.slice(0, 140) + "…" : line;
}

/** Claude owes this thread an answer: your last message in it went to the attached session, and it is open. */
function waitingForClaude(t: Thread) {
  const last = t.messages[t.messages.length - 1];
  return !state.sendErrors.has(t.id) && last?.author === "you" && last.sent !== false && state.attached && t.status === "open";
}

/** The mascot in the top bar walks while any thread waits for Claude, and stands still otherwise. */
function renderMascot() {
  const answering = [...state.threads.values()].some(waitingForClaude);
  document.body.classList.toggle("claude-answering", answering);
  $("#mascot").title = answering ? "Claude is answering…" : "geam";
  renderStatus();
}

/** Beside the mascot: Claude's status, then the other threads waiting for it as queued; it fades once done. */
function renderStatus() {
  const waiting = [...state.threads.values()].filter(waitingForClaude).map((t) => t.id);
  waiting.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const line = statusLine(state.status, waiting);
  const el = $("#status");
  if (el.textContent !== line) el.textContent = line;
  el.title = line;
  el.classList.toggle("done", Boolean(state.status?.done));
}

// ---------- a thread's fix: the files Claude changed while answering, under its answer ----------
/** Which fix boxes are unfolded (thread:message), so a redraw keeps them as they were. */
const fixOpen = new Set<string>();
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const idList = (ids: string[]) => ids.join(", ");
function fixHtml(id: string, i: number, fix: Fix): string {
  const add = fix.files.reduce((n, f) => n + f.additions, 0);
  const del = fix.files.reduce((n, f) => n + f.deletions, 0);
  const notes = [
    fix.together.length ? `Sent together with ${idList(fix.together)}: they share this change.` : "",
    fix.meanwhile.length ? `${idList(fix.meanwhile)} ${fix.meanwhile.length === 1 ? "was" : "were"} also waiting for Claude: some of this may be for ${fix.meanwhile.length === 1 ? "it" : "them"}.` : "",
  ].filter(Boolean);
  const files = fix.files
    .map((f, fi) => {
      const body = f.skipped
        ? `<div class="fnote">${f.skipped === "binary" ? "Binary file" : "Too large to show"}</div>`
        : f.hunks
            .map(
              (h, hi) =>
                `<div class="hunk" data-f="${fi}" data-h="${hi}" title="Go to this change"><div class="hh">line ${h.at || 1}</div>${h.lines
                  .map((l) => `<div class="${l[0] === "+" ? "add" : l[0] === "-" ? "del" : "ctx"}">${escapeHtml(l.slice(1)) || " "}</div>`)
                  .join("")}</div>`,
            )
            .join("") + (f.truncated ? `<div class="fnote">More changes not shown</div>` : "");
      return `<div class="ffile"><div class="fhead"><span class="st ${f.status}">${f.status}</span><span class="fpath">${escapeHtml(f.path)}</span><span class="num"><span class="a">+${f.additions}</span> <span class="d">−${f.deletions}</span></span></div>${body}</div>`;
    })
    .join("");
  const open = fixOpen.has(`${id}:${i}`) ? " open" : "";
  return `<details class="fix" data-i="${i}"${open}><summary>Changed ${plural(fix.files.length, "file")} <span class="num"><span class="a">+${add}</span> <span class="d">−${del}</span></span></summary>${
    notes.map((n) => `<div class="shared">${escapeHtml(n)}</div>`).join("")
  }${files}</details>`;
}
function wireFix(el: HTMLElement, t: Thread) {
  el.querySelectorAll<HTMLDetailsElement>("details.fix").forEach((d) => {
    const key = `${t.id}:${d.dataset.i}`;
    const fix = t.messages[Number(d.dataset.i)]?.fix;
    d.ontoggle = () => (d.open ? fixOpen.add(key) : fixOpen.delete(key));
    d.querySelectorAll<HTMLElement>(".hunk").forEach((h) => {
      h.onclick = () => {
        const f = fix?.files[Number(h.dataset.f)];
        const hunk = f?.hunks[Number(h.dataset.h)];
        // a deleted file is shown as it was: its lines are the old side's
        if (f && hunk) open_({ path: f.path, line: f.status === "D" ? Math.max(1, hunk.oldStart) : Math.max(1, hunk.at) });
      };
    });
  });
}

function threadDom(t: Thread): HTMLElement {
  const el = document.createElement("div");
  el.className =
    "geam-thread" + (t.status === "resolved" ? " resolved" : "") + (t.id === tcurrent ? " current" : "") + (isFolded(t) ? " folded" : "");
  el.dataset.thread = t.id;
  el.style.position = "relative";
  const where = (t.line === t.endLine ? `line ${t.line}` : `lines ${t.line}–${t.endLine}`) + (t.side === "old" && oneColumn() ? " (old side)" : "");
  const last = t.messages[t.messages.length - 1];
  const err = state.sendErrors.get(t.id);
  const marked = t.status === "resolved" && Boolean(t.changedSinceResolved);
  el.innerHTML = `
    <div class="box">
      <div class="head" title="Click to fold or unfold (z: every comment in this file)"><span class="chev"></span><span class="id">${t.id}</span><span>${where}</span>${
        t.outdated ? `<span class="outdated" title="The code this was about has changed">Outdated</span>` : ""
      }${
        marked
          ? `<span class="code-changed" title="The code under this comment changed after you resolved it">Code changed after you resolved this<button class="link" data-act="dismiss" title="The code as it is now is fine: drop the mark">Dismiss</button></span>`
          : ""
      }<span class="preview">${escapeHtml(preview(t.messages[0]?.text ?? ""))}${
        t.messages.length > 1 ? ` <span class="count">· ${t.messages.length} messages</span>` : ""
      }</span><span class="spacer"></span><span>${t.status}</span></div>
      ${t.messages
        .map(
          (m, i) =>
            `<div class="msg ${m.author}" data-i="${i}"><div class="who">${m.author === "you" ? "You" : "Claude"}${
              m.edited ? ` <span class="edited">edited</span>` : ""
            }${m.sent === false ? ` <span class="unsent" title="Goes to Claude with Finish review">Not sent yet</span>` : ""}${
              m.author === "you" ? `<button class="link" data-edit="${i}">Edit</button>` : ""
            }</div><div class="text">${md(m.text, state.tree)}</div>${m.fix ? fixHtml(t.id, i, m.fix) : ""}</div>`,
        )
        .join("")}
      ${
        err
          ? `<div class="error">Not sent: ${escapeHtml(err)}</div>`
          : waitingForClaude(t)
            ? `<div class="waiting">Waiting for Claude…</div>`
            : ""
      }
      <div class="reply">
        <textarea placeholder="Reply or ask a follow-up…${phone ? "" : " (Ctrl+Enter sends to Claude)"}"></textarea>
        <div class="actions">
          <button data-act="delete" class="quiet">Delete</button>
          <span class="spacer"></span>
          <button data-act="status">${t.status === "open" ? "Resolve" : "Reopen"}</button>${
            marked ? `<button data-act="resolve-again" title="Resolved on the code as it is now">Resolve again</button>` : ""
          }
          <button data-act="note">Comment only</button>
          <button data-act="fix">Ask Claude to fix</button>
          <button data-act="send" class="primary">Send to Claude</button>
        </div>
      </div>
    </div>`;
  wireFix(el, t);
  wireFileLinks(el);
  (el.querySelector(".head") as HTMLElement).onclick = (e) => {
    if ((e.target as HTMLElement).closest("button, a")) return;
    setFolded([t.id], !el.classList.contains("folded"));
  };
  const ta = el.querySelector(".reply textarea") as HTMLTextAreaElement;
  const key = `reply:${t.id}`;
  keepText(ta, key);
  showSending(key, el);
  const post = (act: Act) =>
    whileSending(key, act, async () => {
      const send = act !== "note";
      const fix = act === "fix";
      const text = ta.value.trim();
      let r: any;
      if (text) {
        r = await postSend(key, `/api/threads/${t.id}/messages`, { text, send, fix });
        forgetText(key);
        // this box, and the one drawn in its place when the comment came over the live connection first
        for (const x of [ta, ...document.querySelectorAll<HTMLTextAreaElement>(`textarea[data-draft="${key}"]`)]) x.value = "";
      } else {
        // nothing typed: send what this thread kept back, or say what to do
        const kept = t.messages.flatMap((m, i) => (m.author === "you" && m.sent === false ? [i] : []));
        if (!send || !kept.length) {
          ta.focus();
          return toast("Type a reply first");
        }
        const path = `/api/threads/${t.id}/send`;
        r = await postSend(`kept:${t.id}`, path, { fix }, JSON.stringify([path, fix, kept]));
      }
      if (r.sendError) state.sendErrors.set(t.id, r.sendError);
      else state.sendErrors.delete(t.id);
      onSent(r);
    });
  for (const act of ["send", "fix", "note"] as const) el.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!.onclick = () => post(act);
  el.querySelector<HTMLButtonElement>('[data-act="delete"]')!.onclick = async () => {
    if (!confirm(`Delete thread ${t.id}?`)) return;
    await api(`/api/threads/${t.id}/delete`, {});
    onThreadDeleted(t.id);
  };
  el.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.edit);
      const box = el.querySelector(`.msg[data-i="${i}"] .text`) as HTMLElement;
      box.innerHTML = `<textarea></textarea><div class="actions"><button data-x="cancel">Cancel</button><button data-x="save" class="primary">Save</button></div>`;
      const eta = box.querySelector("textarea")!;
      eta.value = t.messages[i].text;
      eta.focus();
      (box.querySelector('[data-x="cancel"]') as HTMLButtonElement).onclick = () => rebuild(t.id);
      (box.querySelector('[data-x="save"]') as HTMLButtonElement).onclick = async () =>
        onThread(await api(`/api/threads/${t.id}/messages/${i}`, { text: eta.value.trim() }));
    };
  });
  el.querySelector<HTMLButtonElement>('[data-act="status"]')!.onclick = async () =>
    onThread(await api(`/api/threads/${t.id}/status`, { status: t.status === "open" ? "resolved" : "open" }));
  const again = el.querySelector<HTMLButtonElement>('[data-act="resolve-again"]');
  if (again) again.onclick = async () => onThread(await api(`/api/threads/${t.id}/status`, { status: "resolved" }));
  const dismiss = el.querySelector<HTMLButtonElement>('[data-act="dismiss"]');
  if (dismiss) dismiss.onclick = async () => onThread(await api(`/api/threads/${t.id}/dismiss`, {}));
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) post("send");
  });
  return el;
}

function draftDom(editor: any, side: Side, path: string, line: number, endLine: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "geam-thread";
  el.style.position = "relative";
  const where = line === endLine ? `line ${line}` : `lines ${line}–${endLine}`;
  el.innerHTML = `
    <div class="box">
      <div class="head"><span class="id">New</span><span>${where}${side === "old" ? " (old side)" : ""}</span><span class="hint">Tap another number for a range</span></div>
      <div class="reply">
        <textarea placeholder="Comment or ask Claude about this code…${phone ? "" : " (Ctrl+Enter sends to Claude)"}"></textarea>
        <div class="actions">
          <button data-act="cancel">Cancel</button>
          <span class="spacer"></span>
          <button data-act="note">Comment only</button>
          <button data-act="fix">Ask Claude to fix</button>
          <button data-act="send" class="primary">Send to Claude</button>
        </div>
      </div>
    </div>`;
  const ta = el.querySelector("textarea")!;
  const d: NewDraft = { path, side, line, endLine };
  const key = newKey(d);
  keepText(ta, key);
  showSending(key, el);
  const close = () => {
    newDrafts.set(newDrafts.get().filter((x) => newKey(x) !== key));
    forgetText(key);
    removeZone(editor, key);
  };
  const post = (act: Act) =>
    whileSending(key, act, async () => {
      const text = ta.value.trim();
      if (!text) {
        ta.focus();
        return toast("Type a comment first");
      }
      const t = await postSend(key, "/api/threads", { path, side, line, endLine, text, send: act !== "note", fix: act === "fix" });
      if (t.sendError) state.sendErrors.set(t.id, t.sendError);
      close();
      onSent(t);
      // the saved comment keeps its place on screen (it can sit below other comments on the same line)
      requestAnimationFrame(() => revealZone(editor, t.id));
      setTimeout(() => revealZone(editor, t.id), 150);
    });
  el.querySelector<HTMLButtonElement>('[data-act="cancel"]')!.onclick = close;
  for (const act of ["send", "fix", "note"] as const) el.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!.onclick = () => post(act);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) post("send");
    if (e.key === "Escape" && !sending.has(key)) close();
  });
  if (!phone && fingerDraft?.key !== key) setTimeout(() => ta.focus(), 0);
  return el;
}

/** The comment last opened by a tap on a line number, until something is typed in it: a second tap makes it a range. */
let fingerDraft: { key: string; path: string; side: Side; line: number } | null = null;
/** No caret in it yet: the keyboard would come up over the lines still to be tapped. */
function tapNumber(side: Side, line: number) {
  const path = state.current?.path;
  if (!path) return;
  const from = fingerDraft;
  const again = from && from.path === path && from.side === side && !draftTexts.get()[from.key] && newDrafts.get().some((d) => newKey(d) === from.key);
  const start = again ? from.line : line;
  if (again) newDrafts.set(newDrafts.get().filter((d) => newKey(d) !== from.key));
  const [a, b] = [Math.min(start, line), Math.max(start, line)];
  fingerDraft = { key: newKey({ path, side, line: a, endLine: b }), path, side, line: start };
  openDraft(boxEditor(side), side, a, b, false);
}

function openDraft(editor: any, side: Side, line: number, endLine: number, focus = true) {
  if (!state.current) return;
  const d: NewDraft = { path: state.current.path, side, line, endLine };
  if (!newDrafts.get().some((x) => newKey(x) === newKey(d))) newDrafts.set([...newDrafts.get(), d]);
  renderThreads();
  // the new box sits below any threads already on that line: scroll until its bottom is on screen
  // (thread boxes reach their real height a moment after they are drawn, so look again once they have)
  const reveal = () => revealZone(editor, newKey(d));
  requestAnimationFrame(reveal);
  setTimeout(reveal, 150);
  setTimeout(() => {
    reveal();
    if (focus) (document.querySelector(`textarea[data-draft="${CSS.escape(newKey(d))}"]`) as HTMLElement | null)?.focus();
  }, 350);
}

// ---------- comment on a selection: the c key, or the Comment button beside it ----------
let lastEditor: any = null;
function sideOf(editor: any): Side {
  if (editor === diffEditor?.getOriginalEditor()) return "old";
  if (editor === codeEditor) return state.current?.side ?? "new";
  return "new";
}
/** The selected lines (or the cursor's line) of the editor last used, as a new comment. */
function commentOnSelection(editor: any = lastEditor) {
  if (!editor || !state.current) return;
  const sel = editor.getSelection();
  if (!sel) return;
  const start = sel.startLineNumber;
  // a selection that ends at column 1 does not take that last line
  const end = sel.endColumn === 1 && sel.endLineNumber > start ? sel.endLineNumber - 1 : sel.endLineNumber;
  hideSelButton();
  openDraft(editor, sideOf(editor), start, end);
}
function hideSelButton() {
  $("#sel-comment").style.display = "none";
  $("#sel-def").style.display = "none";
}
/** A long press: the name under the finger is selected, with its definition and a comment on offer. */
function holdOnCode(editor: any, x: number, y: number) {
  const at = editor.getTargetAtClientPoint(x, y)?.position;
  const model = editor.getModel();
  if (!at || !model) return;
  const word = model.getWordAtPosition(at);
  lastEditor = editor;
  editor.setSelection(
    word
      ? new monaco.Range(at.lineNumber, word.startColumn, at.lineNumber, word.endColumn)
      : new monaco.Range(at.lineNumber, 1, at.lineNumber, model.getLineMaxColumn(at.lineNumber)),
  );
  if (!word || model.getLanguageId() !== PYTHON || model.uri.scheme !== "file") return;
  const def = $("#sel-def");
  def.style.display = "block";
  def.onmousedown = (e) => {
    e.preventDefault();
    hideSelButton();
    editor.focus();
    editor.trigger("geam", "editor.action.revealDefinition"); // a command of the editor with the focus
  };
  placeSelButton(editor);
}
/** Show the Comment button at the end of a selection, while there is one. */
function placeSelButton(editor: any) {
  const sel = editor.getSelection();
  const btn = $("#sel-comment");
  if (!sel || sel.isEmpty() || lastEditor !== editor) return hideSelButton();
  lastEditor = editor;
  const pos = editor.getScrolledVisiblePosition({ lineNumber: sel.endLineNumber, column: sel.endColumn });
  if (!pos) return hideSelButton();
  const ed = editor.getDomNode().getBoundingClientRect();
  const view = $("#view").getBoundingClientRect();
  const def = $("#sel-def");
  const both = def.style.display !== "none";
  const top = ed.top + pos.top + pos.height + 4 - view.top;
  btn.style.left = `${Math.max(phone ? 4 : -Infinity, Math.min(ed.right - (both ? 290 : 120), ed.left + pos.left + 8) - view.left)}px`;
  btn.style.top = `${phone ? Math.min(top, view.height - 48) : top}px`;
  btn.style.display = "flex";
  if (both) {
    def.style.left = `${btn.offsetLeft + btn.offsetWidth + 6}px`;
    def.style.top = btn.style.top;
  }
  btn.onmousedown = (e) => {
    e.preventDefault(); // keep the selection
    commentOnSelection(editor);
  };
}
function wireSelection(editor: any) {
  editor.onDidFocusEditorText(() => (lastEditor = editor));
  const place = () => placeSelButton(editor);
  editor.onDidChangeCursorSelection((e: any) => {
    if (e.source !== "api" || editor.hasTextFocus()) lastEditor = editor; // a selection you made
    $("#sel-def").style.display = "none"; // it was for the name held before
    place();
  });
  // scrolling moves the button along, but never brings it back once it was put away
  // (the two sides of a diff scroll together: only the side holding the selection moves it)
  editor.onDidScrollChange(() => lastEditor === editor && $("#sel-comment").style.display !== "none" && place());
}
// a click outside the code (file list, a thread box…) puts the button away
document.addEventListener("mousedown", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest?.("#sel-comment, #sel-def") && (!t.closest?.(".monaco-editor") || t.closest?.(".geam-thread"))) hideSelButton();
}, true);

/** Redraw every thread and open draft of the file in view; the text being typed keeps its place and focus. */
type Focus = { key: string; at: number } | null;
/** Which draft has the caret, so a redraw can give it back. */
function draftFocus(): Focus {
  const a = document.activeElement as HTMLTextAreaElement | null;
  return a?.dataset?.draft ? { key: a.dataset.draft, at: a.selectionStart } : null;
}
function restoreFocus(f: Focus) {
  if (!f) return;
  // now, and again after Monaco has redrawn its zones (which drops focus); never over a focus you moved
  const go = () => {
    const a = document.activeElement;
    if (a && a !== document.body && !(a as HTMLElement).dataset?.draft) return;
    const ta = document.querySelector(`textarea[data-draft="${CSS.escape(f.key)}"]`) as HTMLTextAreaElement | null;
    if (!ta) return;
    if (a !== ta) {
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(f.at, f.at);
    }
    if (phone) showTyping(); // above the keyboard, whatever the thread grew by
  };
  go();
  requestAnimationFrame(go);
  setTimeout(go, 150);
}

/** Scroll so a box is on screen: all of it when it fits, else its end (the last message and the reply box). */
function revealZone(editor: any, key: string) {
  const e = zoneMap(editor).get(key);
  const at = e && zoneSpan(editor, e);
  if (!at) return;
  lastTouched = key;
  const from = editor.getScrollTop();
  const height = editor.getLayoutInfo().height;
  const end = at.bottom - height + 24;
  if (at.bottom - at.top > height - 72) scrollEditor(editor, end);
  else if (at.top < from) scrollEditor(editor, at.top - 48);
  else if (at.bottom > from + height) scrollEditor(editor, end);
}

// ---------- walking the comments: t / Shift+T, or ‹ N open › in the top bar (click N for open only / all) ----------
let tmode: "open" | "all" = localStorage.getItem("geam.tmode") === "all" ? "all" : "open";
let tcurrent: string | null = null;
const fileIndex = (path?: string) => {
  const i = state.files.findIndex((f) => f.path === path);
  return i < 0 ? state.files.length : i;
};
/** The comments to walk, in file order (the list on the left), then line. */
function threadOrder(): Thread[] {
  const num = (id: string) => Number(id.slice(1));
  return [...state.threads.values()]
    .filter((t) => tmode === "all" || t.status === "open")
    .sort((a, b) => fileIndex(a.path) - fileIndex(b.path) || a.path.localeCompare(b.path) || a.endLine - b.endLine || num(a.id) - num(b.id));
}
function renderTnav() {
  const n = threadOrder().length;
  $("#tnav-mode").textContent = `${n} ${tmode}`;
  $("#touch-threads").textContent = `${n} ${tmode}`;
  for (const b of ["thread-prev", "thread-next"]) $<HTMLButtonElement>(`#touchbar [data-do="${b}"]`).disabled = n === 0;
  $("#tnav-mode").title = tmode === "open" ? "Walking the open comments: click to walk all of them" : "Walking all comments: click to walk only the open ones";
  for (const b of ["#tnav-prev", "#tnav-next"]) ($(b) as HTMLButtonElement).disabled = n === 0;
}
async function stepThread(dir: 1 | -1) {
  const list = threadOrder();
  if (!list.length) return toast(tmode === "open" ? "No open comments" : "No comments");
  let i = list.findIndex((t) => t.id === tcurrent);
  if (i >= 0 && list[i].path === state.current?.path) i = (i + dir + list.length) % list.length;
  else {
    // from where you are: the first comment at or after the cursor (going back: the last one before it)
    const shown = editorsInView().map((v) => v.editor);
    const ed = shown.includes(lastEditor) ? lastEditor : shown[0];
    const here = [fileIndex(state.current?.path), ed?.getPosition()?.lineNumber ?? 0];
    const cmp = (t: Thread) => fileIndex(t.path) - here[0] || t.endLine - here[1];
    i = list.findIndex((t) => cmp(t) >= 0);
    if (dir === -1) i = (i < 0 ? list.length : i) - 1; // the one just before
    if (i < 0) i = dir === 1 ? 0 : list.length - 1;
  }
  const t = list[i];
  tcurrent = t.id;
  if (state.current?.path !== t.path) await open_({ path: t.path });
  for (const el of document.querySelectorAll(".geam-thread.current")) el.classList.remove("current");
  for (const el of document.querySelectorAll(`.geam-thread[data-thread="${t.id}"]`)) el.classList.add("current");
  const ed = boxEditor(t.side);
  if (!ed) return;
  lastEditor = ed;
  ed.setPosition({ lineNumber: boxLine(t.side, t.endLine), column: 1 });
  revealZone(ed, t.id);
  setTimeout(() => revealZone(ed, t.id), 150); // once the box has its real height
}

/** Scroll the file in view to a comment's box. */
function showThread(id: string) {
  const t = state.threads.get(id);
  const ed = t && boxEditor(t.side);
  if (!ed) return;
  revealZone(ed, t.id);
  setTimeout(() => revealZone(ed, t.id), 150); // once the boxes have their real height
}

/** Draw a comment's box again even though the comment did not change (to undo a half-done edit). */
const stale = new Set<string>();
function rebuild(id: string) {
  stale.add(id);
  renderThreads();
}

function renderThreads(focused: Focus = draftFocus()) {
  for (const { editor } of editorsInView()) {
    const here = (x: { path: string; side: Side }) => x.path === state.current!.path && boxEditor(x.side) === editor && (oneColumn() || sideOf(editor) === x.side);
    const want = [...state.threads.values()].filter(here);
    const drafts = newDrafts.get().filter(here);
    const map = zoneMap(editor);
    const model = editor.getModel();
    // A box whose comment did not change is kept as it is: rebuilding it would drop a click in progress,
    // an edit being typed, or the scroll inside it (updates arrive all the time while Claude works).
    const sigs = new Map<string, string>();
    want.forEach(unfoldOnChange);
    for (const t of want)
      sigs.set(t.id, JSON.stringify([t, isFolded(t), t.id === tcurrent, state.sendErrors.get(t.id) ?? null, state.attached, boxLine(t.side, t.endLine), oneColumn(), treeVersion]));
    for (const d of drafts) sigs.set(newKey(d), `draft:${boxLine(d.side, d.endLine)}`);
    holdView(editor, () => {
      for (const [key, e] of [...map.entries()]) if (sigs.get(key) !== e.sig || e.model !== model || stale.has(key)) removeZone(editor, key);
      for (const t of want) {
        if (map.has(t.id)) continue;
        const e = addZone(editor, t.id, boxLine(t.side, t.endLine), threadDom(t), false, oneColumn() && t.side === "old");
        Object.assign(e, { sig: sigs.get(t.id), model });
      }
      for (const d of drafts) {
        if (map.has(newKey(d))) continue;
        const e = addZone(editor, newKey(d), boxLine(d.side, d.endLine), draftDom(editor, d.side, d.path, d.line, d.endLine), true, oneColumn() && d.side === "old");
        Object.assign(e, { sig: sigs.get(newKey(d)), model });
      }
    });
    for (const t of want) stale.delete(t.id);
    // the old side's lines are not in the one column's text: nothing to light up there
    const inText = <T extends { side: Side }>(xs: T[]) => xs.filter((x) => !oneColumn() || x.side === "new");
    const tapped = phone ? inText(drafts).map((d) => ({ range: new monaco.Range(d.line, 1, d.endLine, 1), options: { isWholeLine: true, className: "geam-thread-lines" } })) : [];
    const decos = inText(want).flatMap<object>((t) => [
      { range: new monaco.Range(t.line, 1, t.endLine, 1), options: { isWholeLine: true, className: "geam-thread-lines" } },
      { range: new monaco.Range(t.endLine, 1, t.endLine, 1), options: { glyphMarginClassName: "geam-thread-glyph" } },
    ]);
    const prev = decorations.get(editor);
    if (prev) prev.clear();
    decorations.set(editor, editor.createDecorationsCollection([...decos, ...tapped]));
  }
  restoreFocus(focused);
}

function onThreadDeleted(id: string) {
  state.threads.delete(id);
  keepThreads();
  forgetText(`reply:${id}`);
  renderThreads();
  renderFiles();
  renderFinish();
}

function onThread(t: Thread) {
  state.threads.set(t.id, t);
  keepThreads();
  if (state.current?.path === t.path) renderThreads();
  renderFiles();
  renderFinish();
}

/** The answer to a send. On a slow connection the live one can be ahead of it, with Claude's reply: that stays. */
function onSent(t: Thread) {
  const now = state.threads.get(t.id);
  onThread(now && now.messages.length > t.messages.length ? now : t);
}

// ---------- Finish review: every comment kept back goes to Claude in one message ----------
const FINISH_BUTTONS = '#finish, #touchbar [data-do="finish"]';
function renderFinish() {
  renderTnav();
  renderMascot();
  const n = [...state.threads.values()].reduce((k, t) => k + t.messages.filter((m) => m.author === "you" && m.sent === false).length, 0);
  for (const b of document.querySelectorAll<HTMLButtonElement>(`${FINISH_BUTTONS}, #finish-go`)) {
    b.textContent = finishing ? "Sending…" : b.id === "finish-go" ? "Finish" : n ? `Finish review (${n})` : "Finish review";
    b.disabled = finishing || isPaused(b);
  }
  $("#finish").title = n ? `Send the ${n} comment${n === 1 ? "" : "s"} not sent yet to Claude, in one message` : "Tell Claude the review is done";
  if (isPaused($("#finish"))) {
    $("#finish").dataset.paused = $("#finish").title;
    $("#finish").title = net.text();
  }
  $("#finish-count").textContent = n ? `${n} comment${n === 1 ? "" : "s"} not sent yet go${n === 1 ? "es" : ""} with it` : "No unsent comments";
  $<HTMLTextAreaElement>("#finish-text").readOnly = finishing;
  placeFinish();
}

/** The box under the button: what goes with Finish review. Its text is a draft like the others, one for each review. */
const FINISH = "finish";
function showFinish(on: boolean) {
  const el = $("#finish-box");
  if (el.hidden === !on) return;
  const ta = $<HTMLTextAreaElement>("#finish-text");
  if (!on && el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  el.hidden = !on;
  $("#finish").setAttribute("aria-expanded", String(on));
  if (!on) return;
  ta.value = draftTexts.get()[FINISH] ?? "";
  renderFinish();
  ta.focus();
}
/** Under the button, by its right edge; on a phone it is a row above the bottom bar (style.css). */
function placeFinish() {
  const el = $("#finish-box");
  if (el.hidden || phone) return;
  const b = $("#finish").getBoundingClientRect();
  el.style.top = `${b.bottom + 6}px`;
  el.style.right = `${Math.max(8, document.documentElement.clientWidth - b.right)}px`;
}
function wireFinish() {
  const el = $("#finish-box");
  keepText($<HTMLTextAreaElement>("#finish-text"), FINISH);
  for (const b of document.querySelectorAll<HTMLButtonElement>(FINISH_BUTTONS)) b.onclick = () => showFinish(el.hidden);
  $("#finish-go").onclick = finishReview;
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    void finishReview();
  });
  // as in a comment's box: a tap on the button leaves the caret, and a phone's keyboard, where they are
  el.addEventListener("mousedown", (e) => phone && (e.target as Element).closest("button") && e.preventDefault());
  window.addEventListener("pointerdown", (e) => {
    if (!(e.target as HTMLElement).closest?.(`#finish-box, ${FINISH_BUTTONS}`)) showFinish(false);
  }, true);
  window.addEventListener("resize", placeFinish);
}

let finishing = false;
/**
 * A finish without an answer, kept over a reload as its text is: its id, and the comments and the text it was for.
 * before: the ids of earlier tries with the same text, for the server to tell whether one of them got through.
 */
const unfinished = store<{ id: string; kept: string[]; text: string; before: string[] } | null>("geam.unfinished", null);
async function finishReview() {
  if (finishing) return;
  finishing = true;
  renderFinish();
  try {
    const text = $<HTMLTextAreaElement>("#finish-text").value.trim();
    const kept = [...state.threads.values()].flatMap((t) => t.messages.flatMap((m, i) => (m.author === "you" && m.sent === false ? [`${t.id}:${i}`] : [])));
    // a retry when nothing was added since (fewer: the first one arrived, and the live connection said so)
    let mine = unfinished.get();
    if (!mine || mine.text !== text || kept.some((k) => !mine!.kept.includes(k))) {
      mine = { id: newId(), kept, text, before: mine && text && mine.text === text ? [...mine.before, mine.id] : [] };
      unfinished.set(mine);
    }
    const r = await api("/api/finish", { sendId: mine.id, text, before: mine.before }, AbortSignal.timeout(SEND_TIMEOUT));
    unfinished.set(null);
    if (r.sendError) return toast(`Not sent: ${r.sendError}`, true);
    const comments = r.count ? `${r.count} comment${r.count === 1 ? "" : "s"}` : "";
    // the list server hands out this page for reviews that still run an older geam too
    const lost = Boolean(text) && !r.note;
    if (!lost) {
      forgetText(FINISH);
      $<HTMLTextAreaElement>("#finish-text").value = "";
      showFinish(false);
    }
    for (const t of (await api("/api/threads", undefined, AbortSignal.timeout(SEND_TIMEOUT))).threads) state.threads.set(t.id, t);
    renderThreads();
    if (lost) return toast(`${comments ? `Sent ${comments}, but not your message` : "Your message was not sent"}: this review runs an older geam (geam stop, then geam start)`, true);
    const what = [comments, text && "your message"].filter(Boolean).join(" and ");
    toast(what ? `Sent ${what} to Claude` : "Told Claude the review is finished");
  } catch (e) {
    throw (e as Error).name === "TimeoutError" ? new Unavailable("No answer from geam: try Finish review again") : e;
  } finally {
    finishing = false;
    renderFinish();
  }
}

function toast(text: string, bad = false) {
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

/** Gutter: hover shows "+", click (or drag over line numbers, then release) opens a new thread. */
function wireGutter(editor: any, side: () => Side) {
  let hoverDeco: any = null;
  editor.onMouseMove((e: any) => {
    const T = monaco.editor.MouseTargetType;
    const inGutter = e.target.type === T.GUTTER_GLYPH_MARGIN || e.target.type === T.GUTTER_LINE_NUMBERS;
    if (hoverDeco) hoverDeco.clear();
    hoverDeco = null;
    if (inGutter && e.target.position) {
      const l = e.target.position.lineNumber;
      hoverDeco = editor.createDecorationsCollection([
        { range: new monaco.Range(l, 1, l, 1), options: { glyphMarginClassName: "geam-comment-glyph" } },
      ]);
    }
  });
  editor.onMouseLeave(() => {
    if (hoverDeco) hoverDeco.clear();
    hoverDeco = null;
  });
  // Decided by where the press began: Monaco may scroll a half-hidden line into view on mouse down, so the
  // release can land on a thread box instead of the gutter.
  let downLine = 0;
  let downOnNumbers = false;
  editor.onMouseDown((e: any) => {
    const T = monaco.editor.MouseTargetType;
    const inGutter = e.target.type === T.GUTTER_GLYPH_MARGIN || e.target.type === T.GUTTER_LINE_NUMBERS;
    downLine = inGutter && e.target.position ? e.target.position.lineNumber : 0;
    downOnNumbers = e.target.type === T.GUTTER_LINE_NUMBERS;
  });
  editor.onMouseUp(() => {
    if (!downLine) return;
    const l = downLine;
    downLine = 0;
    // a click or drag on line numbers selects whole lines, ending at column 1 of the line after
    const sel = editor.getSelection();
    let start = l;
    let end = l;
    if (downOnNumbers && sel) {
      start = sel.startLineNumber;
      end = sel.endColumn === 1 && sel.endLineNumber > start ? sel.endLineNumber - 1 : sel.endLineNumber;
    }
    openDraft(editor, side(), start, end);
  });
}

// ---------- language features (Python via basedpyright) ----------
async function toLocations(locs: any[]) {
  const out = [];
  for (const l of locs) {
    await fileModel(l.path);
    out.push({ uri: fileUri(l.path), range: new monaco.Range(l.line, l.column, l.endLine, l.endColumn) });
  }
  return out;
}

function registerLanguageFeatures() {
  registerPython(monaco);
  /** Ask the language server; without the network say so (once, however often Monaco asks) and answer null. */
  let told = 0;
  const lookup = async (what: string, path: string, w: object, quiet = false) => {
    if (!net.down()) {
      try {
        return await api(path, w);
      } catch (e) {
        await net.probe();
        if (!net.down()) throw e;
      }
    }
    if (!quiet && Date.now() - told > 4000) {
      told = Date.now();
      toast(`${net.text().split(" — ")[0]}: ${what} is not available now`, true);
    }
    // the toast says why; Monaco's own "No definition found" would be wrong
    if (!quiet) for (const ed of [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor(), codeEditor]) setTimeout(() => ed.getContribution("editor.contrib.messageController")?.closeMessage(), 50);
    return null;
  };
  const where = (model: any, pos: any) =>
    model.uri.scheme === "file" ? { path: relPath(model.uri), line: pos.lineNumber, column: pos.column } : null;
  monaco.languages.registerDefinitionProvider(PYTHON, {
    provideDefinition: async (model: any, pos: any) => {
      const w = where(model, pos);
      return w ? toLocations((await lookup("go to definition", "/api/definition", w))?.locations ?? []) : null;
    },
  });
  monaco.languages.registerReferenceProvider(PYTHON, {
    provideReferences: async (model: any, pos: any) => {
      const w = where(model, pos);
      return w ? toLocations((await lookup("the list of uses", "/api/references", w))?.locations ?? []) : null;
    },
  });
  monaco.languages.registerHoverProvider(PYTHON, {
    provideHover: async (model: any, pos: any) => {
      const w = where(model, pos);
      if (!w) return null;
      const { text } = (await lookup("", "/api/hover", w, true)) ?? { text: `${net.text().split(" — ")[0]}: signatures and docs are not available now` };
      return text ? { contents: [{ value: text }] } : null;
    },
  });
  // Ctrl+click into another file: show it here (its diff when it changed), with Back to return
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source: any, resource: any, sel: any) {
      if (resource.scheme !== "file") return false;
      open_({ path: relPath(resource), line: sel?.startLineNumber ?? sel?.lineNumber });
      return true;
    },
  });
}


// ---------- live connection ----------
let connectedBefore = false;
let socket: { ws: WebSocket; since: number } | null = null;
let connectSoon = 0;
function connect() {
  clearTimeout(connectSoon);
  const old = socket;
  socket = null; // so its end is not taken for a loss
  old?.ws.close();
  const ws = new WebSocket(new URL(`${at(review, "/ws")}?t=${encodeURIComponent(token)}`, location.href.replace(/^http/, "ws")));
  socket = { ws, since: Date.now() };
  const current = () => socket?.ws === ws;
  ws.onopen = () => current() && showLive(true);
  ws.onclose = () => {
    if (!current()) return;
    disconnect();
    void net.probe();
    connectSoon = window.setTimeout(connect, 1500);
  };
  ws.onmessage = async (e) => {
    if (!current()) return;
    const m = JSON.parse(e.data);
    if (m.type === "hello") {
      // a status follows the hello while Claude is working; none means it was done meanwhile
      state.status = null;
      renderStatus();
      return onHello(m.build);
    }
    if (m.type === "status") {
      state.status = m.status;
      renderStatus();
    }
    if (m.type === "thread") onThread(m.thread);
    if (m.type === "thread-deleted") onThreadDeleted(m.id);
    if (m.type === "files-changed") await refresh();
  };
}
function disconnect() {
  const old = socket;
  socket = null;
  clearTimeout(connectSoon);
  old?.ws.close();
  showLive(false);
}
function showLive(on: boolean) {
  $("#conn").textContent = on ? "live" : "reconnecting…";
  $("#conn").className = `pill ${on ? "ok" : "bad"}`;
  document.documentElement.classList.toggle("offline", !on);
}
/** The server answers again. A connection from before may be dead and not know it: a new one, unless one is on its way. */
let triedAt = 0;
function reconnect() {
  if (socket && socket.since === triedAt && Date.now() - triedAt < 8000) return;
  disconnect();
  connect();
  triedAt = socket!.since;
}

/**
 * Each connection starts with the server's build. Another build means the server was restarted on a newer
 * version than this page's code: reload (drafts are in localStorage; the file in view comes back). The same
 * build after a reconnect: fetch what changed while the connection was down.
 */
async function onHello(build: string) {
  const again = connectedBefore || fromCopies || net.down();
  connectedBefore = true;
  if (build && state.build && build !== state.build) {
    if (state.current) sessionStorage.setItem("geam.reopen", state.current.path);
    location.reload();
    return;
  }
  if (!again) return;
  const from = epoch;
  let threads: Thread[];
  try {
    threads = (await ask(review, "/api/threads")).threads; // the server's, not the copy
  } catch {
    if (from === epoch) void net.probe(); // gone again: the next connection catches up
    return;
  }
  if (from !== epoch) return;
  state.threads = new Map(threads.map((t) => [t.id, t]));
  keepThreads();
  settleUnsure();
  fromCopies = false;
  if (filesOf !== review) return net.up(), loadReview(lastFile.get(review)); // it could not be loaded before
  net.up(); // only now: what was sent just before the network went is known
  renderThreads();
  renderFinish();
  await refresh();
}

async function refresh() {
  await loadFiles();
  keepSoon();
  // files may have come or gone: ask again (the file names in threads follow; the palette uses it too)
  treeLoad = null;
  loadTree().catch(() => {});
  renderFiles();
  // a file that was asked for comes first; one asked for while this one's text is fetched wins, and is fresh itself
  await opening;
  if (!state.current) return;
  const at = asked;
  let restore = () => {};
  const ready = () => {
    if (at !== asked) return false;
    // as it is now, not as it was before the fetch: you may have scrolled or moved the cursor meanwhile
    const ed = state.current!.kind === "diff" ? diffEditor : codeEditor;
    const view = ed.saveViewState();
    const focus = draftFocus(); // swapping the models drops the zones, and the caret with them
    restore = () => {
      ed.restoreViewState(view);
      restoreFocus(focus);
    };
    return true;
  };
  try {
    await show({ path: state.current.path }, false, ready);
  } catch (e) {
    toast(`Could not open ${state.current.path}: ${(e as Error).message}`, true);
  }
  restore();
}

// Monaco cancels a pending lookup (hover, definition) when the file is switched; that is not an error.
// Anything else that failed is said, never swallowed: a click that silently does nothing is the worst outcome.
window.addEventListener("unhandledrejection", (e) => {
  if (e.reason?.name === "Canceled" || e.reason?.message === "Canceled") return e.preventDefault();
  // without the network Monaco fails to load parts of its own (TypeScript's checks): nothing the reader asked for
  if (net.down() && !(e.reason instanceof Unavailable)) return;
  toast(String(e.reason?.message ?? e.reason), true);
});

/** Show the review that `review` names: from its server, or from what was kept of it. */
async function loadReview(reopen?: string | null) {
  const info = await api("/api/info");
  if (state.build && info.build && info.build !== state.build && !net.down()) {
    if (reopen) sessionStorage.setItem("geam.reopen", reopen);
    return location.reload(); // another version's page
  }
  state.repo = info.repo;
  state.build ||= info.build ?? "";
  state.attached = info.attached;
  $("#branch").hidden = !onBranch(info.branch); // a detached HEAD has no name to show
  $("#branch").textContent = `${info.branch} ← ${info.base.slice(0, 8)}`;
  const s = $("#session");
  // how questions reach the session: its own messaging socket, or typing into its herdr pane
  s.textContent = info.transport === "socket" ? "Claude attached · socket" : info.transport === "herdr" ? "Claude attached · herdr" : info.attached ? "Claude attached" : "no Claude session";
  s.title = info.transport === "socket" ? "Questions go to the session over Claude Code's messaging socket" : info.transport === "herdr" ? "Questions are typed into the session's herdr pane" : "";
  s.className = "pill " + (info.attached ? "ok" : "bad");
  wireReviews(info.list ?? null);

  state.threads = new Map((await api("/api/threads")).threads.map((t: Thread) => [t.id, t]));
  if (!net.down()) settleUnsure();
  loadTree().catch((e) => toast(`Could not list the repo's files: ${e.message}`, true));
  renderFinish();
  await loadFiles();
  renderFiles();
  const first = state.files.find((f) => f.path === reopen)?.path ?? reopen ?? state.files[0]?.path;
  if (first) await open_({ path: first }, false);
  connect();
  keepSoon();
}

// ---------- without the network ----------
/** What the banner, the buttons and the boxes say, as things stand. */
function renderNet() {
  const why = net.why();
  const el = $("#net");
  el.hidden = !why;
  el.textContent = why && net.text(why);
  const root = document.documentElement;
  root.classList.toggle("no-net", Boolean(why));
  root.style.setProperty("--net", JSON.stringify(el.textContent));
  root.style.setProperty("--net-height", `${why ? el.offsetHeight : 0}px`);
  pauseButtons(document.body);
  showLive(!net.down() && socket?.ws.readyState === WebSocket.OPEN); // a socket can look open long after the network went
  $<HTMLInputElement>("#viewed").disabled = net.down();
  renderTouchbar();
}
window.addEventListener("resize", () => net.why() && renderNet());

const ASKS_CLAUDE = '#finish, #finish-go, [data-do="finish"], .geam-thread [data-act="send"], .geam-thread [data-act="fix"]';
const NEEDS_SERVER = '.geam-thread :is([data-act="note"], [data-act="status"], [data-act="resolve-again"], [data-act="dismiss"], [data-act="delete"], [data-edit])';
/** Off for want of the network, whatever else a button is off for (a send under way: showSending, renderFinish). */
const isPaused = (b: HTMLElement) => b.dataset.paused !== undefined;
const isSending = (b: HTMLElement) => (b.closest(".geam-thread") ? ["send", "fix", "note"].includes(b.dataset.act ?? "") && Boolean(b.closest(".actions.sending")) : finishing);
/** Buttons that cannot work now are off, with the reason. */
function pauseButtons(root: HTMLElement) {
  const pause = (sel: string, off: boolean) => {
    for (const b of root.querySelectorAll<HTMLButtonElement>(sel)) {
      if (off) {
        b.dataset.paused ??= b.title;
        b.title = net.text();
        b.disabled = true;
      } else if (isPaused(b)) {
        b.title = b.dataset.paused!;
        delete b.dataset.paused;
        b.disabled = isSending(b);
      }
    }
  };
  pause(ASKS_CLAUDE, Boolean(net.why()));
  pause(NEEDS_SERVER, Boolean(net.why()) && net.down());
}

let fileBase = "";
/** the review state.files is of; null while another one is on its way */
let filesOf: string | null = null;
async function loadFiles() {
  const list = await api("/api/files");
  state.files = list.files;
  fileBase = list.base;
  filesOf = review;
}
function keepThreads() {
  void keeper.put(review, "/api/threads", { threads: [...state.threads.values()] });
}

/** The reviews whose files are all kept, as far as they fit. */
const keptAll = new Set<string>();
const OTHERS = 8;
let keepTimer = 0;
let keeping: Promise<void> = Promise.resolve();
let othersAt = 0;
/** In a moment, and one at a time: fetch what is new of this review, then of the other open ones. */
function keepSoon() {
  clearTimeout(keepTimer);
  keepTimer = window.setTimeout(() => (keeping = keeping.then(keepAll).catch((e) => void (e instanceof NoNet && net.probe()))), 300);
}
async function keepAll() {
  const id = review;
  if (net.down() || filesOf !== id) return;
  const getter = (id: string) => (path: string) =>
    ask(id, path).catch((e) => {
      if (e instanceof TooLarge) return null;
      throw e;
    });
  // Monaco loads a language's colours with its first file
  const colours = async (files: ChangedFile[]) => {
    for (const lang of new Set(files.map((f) => langFor(f.path)))) await monaco.editor.colorize("", lang, {});
  };
  const mine = state.files;
  await keeper.files(id, { base: fileBase, files: mine }, getter(id));
  await colours(mine);
  keptAll.add(id);
  if (!id || Date.now() - othersAt < 45_000) return;
  othersAt = Date.now();
  const list = await askReviews();
  await keeper.only(["", id, ...list.map((r) => r.key)]);
  for (const { key } of list.filter((r) => r.key !== id).slice(0, OTHERS)) {
    try {
      const [info, threads, files] = await Promise.all(["/api/info", "/api/threads", "/api/files"].map((p) => ask(key, p)));
      if (key === review) continue; // turned to meanwhile: its own page keeps it now
      const before = JSON.stringify(await keeper.get(key, "/api/files"));
      await keeper.put(key, "/api/info", info);
      await keeper.put(key, "/api/threads", threads);
      if (before !== JSON.stringify(files)) await keeper.put(key, "/api/ls", await ask(key, "/api/ls"));
      await keeper.files(key, files, getter(key));
      await colours(files.files);
      await keeper.put(key, "/api/files", files);
      keptAll.add(key);
    } catch (e) {
      if (e instanceof NoNet) await net.probe(); // that review may have stopped, or the network
      if (net.down()) return;
    }
  }
}
if (underPath) setInterval(() => document.hidden || net.down() || keepSoon(), 60_000);

// ---------- at /r/<key>/: from one review to another, and the list, without loading the page again ----------
/** The open reviews, from the server. */
async function askReviews(): Promise<Review[]> {
  const { reviews } = await ask("", "/reviews.json");
  await keeper.put("", "/reviews.json", reviews);
  return reviews;
}
/** …or as they were. */
async function listReviews(): Promise<Review[]> {
  const kept = async () => ((await keeper.get("", "/reviews.json")) ?? []) as Review[];
  let list: Review[];
  if (net.down() && net.cause() !== "server") list = await kept(); // else it may be this review alone that has ended
  else {
    const slow = new Promise<null>((r) => setTimeout(() => r(null), 4000));
    list = (await Promise.race([askReviews(), slow]).catch(() => null)) ?? (void net.probe(), await kept());
  }
  return list.map((r) => ({ ...r, here: r.key === review }));
}

/** The file last in view in each review; kept over the load of another version's page. */
const lastFile = {
  get: (key: string) => sessionStorage.getItem(`geam.lastFile:${key}`),
  set: (key: string, path: string) => sessionStorage.setItem(`geam.lastFile:${key}`, path),
};
/** Does another review answer, where the one shown does not? It may have ended, and the network be fine. */
const answers = (key: string) =>
  ask(key, "/api/status", undefined, AbortSignal.timeout(3000)).then(
    () => true,
    () => false,
  );
/** Only what was kept of this review is to be had. */
const cutOff = async (key: string) => net.down() && !(net.cause() === "server" && (await answers(key)));
let turning = 0;
/** Turn the page to another review. False when it is not to be had. */
async function turnTo(key: string): Promise<boolean> {
  const mine = ++turning;
  if (key === review) return true;
  const cut = await cutOff(key);
  if (cut && !(await keeper.get(key, "/api/files"))) return false;
  // a comment on its way: a moment for its answer (it is looked for later if there is none, see Unsure)
  if (writing.size) await Promise.race([Promise.allSettled([...writing]), new Promise((r) => setTimeout(r, 4000))]);
  await new Promise((r) => setTimeout(r, 0));
  if (mine !== turning) return true;
  leave();
  review = key;
  keeper.hold(key);
  if (!cut) net.up(); // it was the review before that did not answer
  if (desk) drawTabs();
  try {
    await loadReview(lastFile.get(key));
  } catch (e) {
    toast(`Could not open the review: ${(e as Error).message}`, true);
    connect(); // it may only be restarting
    fromCopies = true;
  }
  return true;
}
/** Nothing of this review stays on the page. */
function leave() {
  epoch++;
  asked++;
  filesOf = null;
  opening = Promise.resolve();
  if (state.current) lastFile.set(review, state.current.path);
  disconnect();
  connectedBefore = fromCopies = false;
  const editors = [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor(), codeEditor];
  for (const ed of editors) {
    for (const key of [...zoneMap(ed).keys()]) removeZone(ed, key);
    decorations.get(ed)?.clear();
    wholeDecos.get(ed)?.clear();
    markSince(ed);
  }
  diffEditor.setModel(null);
  codeEditor.setModel(null);
  for (const m of monaco.editor.getModels()) if (["file", "geam-base"].includes(m.uri.scheme)) m.dispose();
  Object.assign(state, { repo: "", files: [], threads: new Map(), current: null, history: [], forward: [], collapsed: new Set(), filter: "", repoFiles: null, tree: null, sendErrors: new Map(), status: null });
  treeLoad = null;
  treeVersion++;
  fixOpen.clear();
  stale.clear();
  // the next review's threads have the same ids; a send without an answer keeps its draft and its id (postSend)
  sending.clear();
  finishing = false;
  showFinish(false);
  tcurrent = lastTouched = lastEditor = fingerDraft = null;
  $<HTMLInputElement>("#filter").value = "";
  $("#search .results").innerHTML = "";
  $("#filename").textContent = $("#filestat").textContent = "";
  showSearch(false);
  hideSelButton();
  renderFiles();
  renderFinish();
}

/** The list as a page of its own, where Back leads from a review. */
function showHome(on: boolean) {
  $("#home").hidden = !on;
  if (!on) return;
  showFinish(false);
  showDrawer(false);
  (document.activeElement as HTMLElement | null)?.blur();
  void drawHome();
}
async function drawHome() {
  const reviews = await listReviews();
  const rows = reviews.map((r) => reviewRow({ ...r, here: false }, `/r/${r.key}/`, desk)).join("");
  const body = rows ? `<ul>${rows}</ul>` : "<p>No review is open. Ask Claude to open one: this page shows it by itself.</p>";
  const el = $("#home main");
  if (el.dataset.drawn !== body) el.innerHTML = el.dataset.drawn = body;
}
/** Go to a review from a list; `replace` when a review, not the list, is what Back would lead to. */
async function goReview(key: string, replace = false) {
  if (key !== review && (await cutOff(key)) && !(await keeper.get(key, "/api/files"))) return toast(`${net.text().split(" — ")[0]}, and that review was not kept on this device`, true);
  history[replace ? "replaceState" : "pushState"]({ geam: true }, "", `/r/${key}/`);
  showHome(false);
  showDrawer(false);
  await turnTo(key);
}
/** Close a review from this machine's window: it ends as with `geam stop`. The server says what to ask first. */
const closing = new Set<string>();
async function closeReview(key: string) {
  if (closing.has(key)) return;
  closing.add(key);
  try {
    const drafts = JSON.parse(localStorage.getItem(`geam.drafts:${key}`) ?? "null") ?? {};
    const typed = Object.values<string>(drafts).filter((t) => t.trim()).length;
    const stop = (sure: boolean) => fetch("/stop", { method: "POST", body: JSON.stringify({ key, typed, sure }) });
    let r = await stop(false);
    if (r.status === 409) {
      if (!confirm(await r.text())) return;
      r = await stop(true);
    }
    if (!r.ok && r.status !== 404) return toast(await r.text(), true); // 404: it had ended already
    await closed(key);
  } catch {
    toast("geam does not answer. Run geam list to start it again.", true);
  } finally {
    closing.delete(key);
  }
}
/** The review is gone: the window turns to the one beside it, or to the list when none is left. */
async function closed(key: string) {
  const i = openNow.findIndex((r) => r.key === key);
  openNow = openNow.filter((r) => r.key !== key);
  drawTabs();
  if (key === review) {
    const next = openNow[Math.min(Math.max(i, 0), openNow.length - 1)];
    if (next && $("#home").hidden) await goReview(next.key, true);
    else {
      // nothing of it stays, and nothing asks its server any more
      turning++;
      leave();
      review = "";
      net.up();
      if ($("#home").hidden) {
        history.replaceState({ geam: true }, "", "/");
        showHome(true);
      }
    }
  }
  if (!$("#home").hidden) void drawHome();
  if (!$("#reviews").hidden) void fillReviews(() => {});
}
/** A tap on a row of either list, or on a tab. */
function wireRows(el: HTMLElement, replace: boolean) {
  el.addEventListener("click", (e) => {
    const close = (e.target as HTMLElement).closest<HTMLElement>("[data-close]")?.dataset.close;
    if (close) return void closeReview(close);
    const key = /^\/r\/(\w+)\/$/.exec((e.target as HTMLElement).closest?.("a")?.getAttribute("href") ?? "")?.[1];
    if (!key || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    showReviews(false);
    void goReview(key, replace);
  });
}
function wireHome() {
  // the list goes in the history before the review, as part of this page: Back needs no network
  if (!history.state?.geam) {
    const here = location.href;
    history.replaceState({ geam: true }, "", "/");
    history.pushState({ geam: true }, "", here);
  }
  window.addEventListener("popstate", async () => {
    const key = /^\/r\/([0-9a-f]+)\//.exec(location.pathname)?.[1];
    if (key && (await turnTo(key))) return showHome(false);
    if (key) history.replaceState({ geam: true }, "", "/");
    showHome(true);
  });
  wireRows($("#home"), false);
  wireRows($("#reviews"), true);
  wireRows($("#tabs"), true);
  // the middle button closes a tab, as in a browser; it would open the link in a window of its own
  const middle = (e: MouseEvent) => {
    const key = e.button === 1 ? (e.target as HTMLElement).closest(".tab")?.querySelector<HTMLElement>("[data-close]")?.dataset.close : undefined;
    if (!key) return;
    e.preventDefault();
    if (e.type === "auxclick") void closeReview(key);
  };
  for (const type of ["mousedown", "auxclick"] as const) $("#tabs").addEventListener(type, middle);
  setInterval(() => $("#home").hidden || document.hidden || void drawHome(), 15_000);
}

// ---------- this machine's one window (src/server/desk.ts): its own connection, and the open reviews in a row ----------
let openNow: Review[] = [];
function drawTabs() {
  const names = tabNames(openNow);
  const row = openNow.map((r, i) => reviewTab({ ...r, here: r.key === review }, `/r/${r.key}/`, names[i])).join("");
  document.documentElement.classList.add("tabs"); // also with one review: it can be closed there
  const el = $("#tabs");
  if (el.dataset.drawn === row) return;
  el.innerHTML = el.dataset.drawn = row;
  el.querySelector(".here")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
/** Which reviews are open, and which one to show, are heard here, whatever becomes of the review shown. */
function wireWindow() {
  const ws = new WebSocket(new URL("/ws", location.href.replace(/^http/, "ws")));
  const used = () => ws.readyState === WebSocket.OPEN && ws.send('{"focus":true}'); // of two windows, the one used last turns
  window.addEventListener("focus", used);
  ws.onopen = () => document.hasFocus() && used();
  ws.onclose = () => {
    window.removeEventListener("focus", used);
    setTimeout(wireWindow, 1500);
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "reviews") {
      openNow = m.reviews;
      const answered = openNow.reduce((n, r) => n + r.waiting, 0);
      document.title = `${answered ? `(${answered}) ` : ""}geam reviews`; // bin/geam finds the window by it
      drawTabs();
      if (!$("#home").hidden) void drawHome();
      if (!$("#reviews").hidden) void fillReviews(() => {});
    }
    if (m.type !== "open") return;
    ws.send(JSON.stringify({ opened: m.n }));
    window.focus(); // where the browser lets it
    showReviews(false);
    if (m.key) return void goReview(m.key, $("#home").hidden);
    if (!$("#home").hidden) return;
    history.pushState({ geam: true }, "", "/");
    showHome(true);
  };
}

// ---------- start ----------
// Monaco's AMD loader; called through window so the bundler does not treat it as CommonJS require
(window as any)["require"](["vs/editor/editor.main"], async () => {
  registerLanguageFeatures();
  const host = $("#editor");
  for (const h of [diffHost, codeHost]) {
    h.style.height = "100%";
    host.append(h);
  }
  codeHost.style.display = "none";
  const common = {
    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
    readOnly: true,
    automaticLayout: true,
    glyphMargin: true,
    fontSize,
    scrollBeyondLastLine: false,
    minimap: { enabled: false },
    renderLineHighlight: "line",
    definitionLinkOpensInPeek: false,
  };
  diffEditor = monaco.editor.createDiffEditor(diffHost, {
    ...common,
    originalEditable: false,
    renderSideBySide: true,
    useInlineViewWhenSpaceIsLimited: false,
    ignoreTrimWhitespace: false,
    renderMarginRevertIcon: false,
    renderOverviewRuler: true,
    hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
  });
  codeEditor = monaco.editor.create(codeHost, common);
  if (phone) layEditors();
  wireTouchbar();
  // in one column the old side's comments sit by where the diff says their lines went: known a moment later
  diffEditor.onDidUpdateDiff(() => oneColumn() && renderThreads());
  wireTouch(host, {
    editorOf: (el) => editorsInView().find((v) => v.editor.getDomNode().contains(el))?.editor,
    code(editor, x, y) {
      const at = editor.getTargetAtClientPoint(x, y)?.position;
      lastEditor = editor;
      if (at) editor.setPosition(at); // and nothing selected any more
      hideSelButton();
      if (!typingBox()) return;
      typingBox()!.blur(); // done typing: the keyboard goes
    },
    number(editor, x, y) {
      const T = monaco.editor.MouseTargetType;
      const at = editor.getTargetAtClientPoint(x, y);
      if (at?.position && [T.GUTTER_GLYPH_MARGIN, T.GUTTER_LINE_NUMBERS, T.GUTTER_LINE_DECORATIONS].includes(at.type)) tapNumber(sideOf(editor), at.position.lineNumber);
    },
    hidden(row) {
      // Monaco has two halves of the row, one for each side, and the button that opens it in one of them
      const y = row.getBoundingClientRect().top;
      const near = [...diffHost.querySelectorAll<HTMLElement>(".diff-hidden-lines a[role=button]")].sort((a, b) => Math.abs(a.getBoundingClientRect().top - y) - Math.abs(b.getBoundingClientRect().top - y));
      near[0]?.click();
    },
    hold: holdOnCode,
  });
  wireGutter(diffEditor.getOriginalEditor(), () => "old");
  wireGutter(diffEditor.getModifiedEditor(), () => "new");
  wireGutter(codeEditor, () => state.current?.side ?? "new");
  for (const ed of [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor(), codeEditor]) wireSelection(ed);
  for (const ed of [diffEditor.getModifiedEditor(), codeEditor]) ed.onDidLayoutChange(() => phone && requestAnimationFrame(showTyping));
  for (const ed of [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor(), codeEditor]) {
    ed.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow, back);
  }
  ($("#back") as HTMLButtonElement).onclick = back;
  for (const ed of [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor(), codeEditor]) {
    ed.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.RightArrow, forward);
  }
  const sel = $<HTMLSelectElement>("#theme");
  sel.innerHTML = Object.entries(THEMES).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join("");
  sel.onchange = () => setTheme(sel.value);
  setTheme(theme);
  $("#help-btn").onclick = () => showHelp(true);
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && !$("#help").hidden) return showHelp(false);
    if (e.key === "Escape" && !$("#reviews").hidden) return showReviews(false);
    if (e.key === "Escape" && !$("#finish-box").hidden && $("#palette").style.display !== "block") {
      e.stopImmediatePropagation(); // that one alone, not the search or a new comment behind it
      return showFinish(false);
    }
    if (typing(e) || $("#palette").style.display === "block" || !$("#home").hidden) return;
    const k = e.key;
    if (k === "?") showHelp(true);
    else if ((k === "n" || k === "p") && state.current?.kind === "diff") diffEditor.goToDiff(k === "n" ? "next" : "previous");
    else if (k === "c") commentOnSelection();
    else if (k === "t" || k === "T") stepThread(k === "t" ? 1 : -1);
    else if (k === "z") toggleFoldAll();
    else if (k === "r" && hasList) showReviews($("#reviews").hidden);
    else if (k === "]") stepFile(1);
    else if (k === "[") stepFile(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  $("#font-up").onclick = () => { fontSize++; applyFont(); };
  $("#tnav-prev").onclick = () => stepThread(-1);
  $("#tnav-next").onclick = () => stepThread(1);
  $("#tnav-mode").onclick = () => {
    tmode = tmode === "open" ? "all" : "open";
    localStorage.setItem("geam.tmode", tmode);
    renderTnav();
  };
  $("#font-down").onclick = () => { fontSize--; applyFont(); };
  applyFont();
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === "=" || e.key === "+") { e.preventDefault(); fontSize++; applyFont(); }
    if (e.key === "-") { e.preventDefault(); fontSize--; applyFont(); }
  }, true);
  // mouse side buttons: back (3) and forward (4), as in an IDE; the window itself never navigates
  for (const type of ["mousedown", "mouseup", "auxclick"]) {
    window.addEventListener(type, (e) => {
      const b = (e as MouseEvent).button;
      if (b !== 3 && b !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      if (type === "mouseup") (b === 3 ? back : forward)();
    }, true);
  }
  ($("#back") as HTMLButtonElement).disabled = true;
  $<HTMLInputElement>("#viewed").onchange = (e) => setViewed((e.target as HTMLInputElement).checked);
  $<HTMLInputElement>("#filter").oninput = (e) => {
    state.filter = (e.target as HTMLInputElement).value;
    renderFiles();
  };
  const searchInput = $("#search input") as HTMLInputElement;
  searchInput.onkeydown = (e) => {
    if (e.key === "Enter") runSearch(searchInput.value);
  };
  $("#search .close").onclick = () => showSearch(false);
  window.addEventListener("keydown", (e) => {
    const inThread = (e.target as HTMLElement)?.closest?.(".geam-thread, #palette");
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && !e.shiftKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      e.stopPropagation();
      openPalette();
    } else if (ctrl && e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      e.stopPropagation();
      showSearch(true);
    } else if (e.key === "Escape" && !inThread && $("#search").style.display === "flex") {
      showSearch(false);
    }
  }, true);
  $<HTMLInputElement>("#split").onchange = (e) =>
    diffEditor.updateOptions({ renderSideBySide: (e.target as HTMLInputElement).checked && !phone });
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault(); // the browser's own Back would leave the review
    if (e.key === "ArrowLeft") back();
    else forward();
  });

  wireFinish();
  if (underPath) wireHome();
  net.tell();
  // after a reload for a newer build, the file that was in view; otherwise the first one
  const reopen = sessionStorage.getItem("geam.reopen");
  sessionStorage.removeItem("geam.reopen");
  if (desk) document.title = "geam reviews";
  try {
    await loadReview(reopen);
  } finally {
    if (desk) wireWindow(); // also when this review cannot be shown: another one can
  }
  // a browser fetches a font when it first draws with it: the + and − beside a diff's lines, bold text
  for (const f of ["16px codicon", "700 16px 'JetBrains Mono'", "400 16px Inter", "500 16px Inter", "600 16px Inter"]) document.fonts.load(f).catch(() => {});
  // the bundled fonts arrive after Monaco measured its text; measure again so the cursor lines up
  document.fonts.ready.then(() => monaco.editor.remeasureFonts());
  (window as any).geam = { lang: langFor, showThread, state, diffEditor: () => diffEditor, codeEditor: () => codeEditor, open: open_, kept: () => [...keptAll], net };
});
