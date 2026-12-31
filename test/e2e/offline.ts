// The network goes while reviews are open: they can still be read, and it says that Claude is not available. The same
// tests for a phone and a wide window (offline-phone.spec.ts, offline.spec.ts), at the address phones use.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const base = Number(new URL(process.env.BASE_URL!).port);
export const A = { key: "aaaaaaaaaaaa", at: `http://127.0.0.1:${base}`, headers: { "x-geam-token": "e2e" } };
export const B = { key: "bbbbbbbbbbbb", at: `http://127.0.0.1:${base + 1}`, headers: { "x-geam-token": "e2e-two" } };
type Review = typeof A;
export const NO_NET = "No internet — Claude is not available now";
const prompts = () => readFileSync("/work/prompts.jsonl", { encoding: "utf8", flag: "a+" });

export async function clean(request: APIRequestContext) {
  // window.spec leaves the second review as another build: turning to it would load that build's page
  const [a, b] = await Promise.all([A, B].map(async (r) => (await (await request.get(`${r.at}/api/info`, r)).json()).build));
  if (a !== b) await request.get(`http://127.0.0.1:${base + 2}/restart?downMs=100&build=${a}`);
  for (const r of [A, B])
    for (const t of (await (await request.get(`${r.at}/api/threads`, r)).json()).threads) await request.post(`${r.at}/api/threads/${t.id}/delete`, { headers: r.headers, data: {} });
}
export async function comment(request: APIRequestContext, r: Review, path: string, line: number, text: string, answer?: string) {
  const t = await (await request.post(`${r.at}/api/threads`, { headers: r.headers, data: { path, side: "new", line, endLine: line, text, send: false } })).json();
  if (answer) await reply(request, r, t.id, answer);
  return t.id as string;
}
export const reply = (request: APIRequestContext, r: Review, id: string, text: string) => request.post(`${r.at}/internal/reply`, { headers: r.headers, data: { id, text } });
const threadsOf = async (request: APIRequestContext, r: Review) => (await (await request.get(`${r.at}/api/threads`, r)).json()).threads as any[];

export const kept = (page: Page, ...keys: string[]) =>
  expect.poll(() => page.evaluate(() => (window as any).geam?.kept() ?? []), { timeout: 20_000 }).toEqual(expect.arrayContaining(keys));
export const box = (page: Page, id: string) => page.locator(`.geam-thread[data-thread="${id}"]`);
export const code = (page: Page) =>
  page.evaluate(() => {
    const g = (window as any).geam;
    return (g.state.current.kind === "code" ? g.codeEditor() : g.diffEditor().getModifiedEditor()).getModel().getValue() as string;
  });

export function offlineTests(o: { phone: boolean; origin: string; code: string }) {
  const press = (page: Page, sel: string, hasText?: string) => {
    const l = page.locator(sel, hasText ? { hasText } : {}).first();
    return o.phone ? l.tap() : l.click();
  };
  async function open(page: Page, r: Review) {
    await page.goto(`${o.origin}/pair#${await (await fetch(`http://127.0.0.1:${base + 2}${o.code}`)).text()}`);
    await expect(page.locator("li")).toHaveCount(2);
    await press(page, `a[href="/r/${r.key}/"]`);
    await expect(page).toHaveURL(`${o.origin}/r/${r.key}/`);
    await expect(page.locator("#conn")).toHaveText("live");
    await page.evaluate(() => ((window as any).samePage = true));
  }
  async function pick(page: Page, file: string) {
    if (o.phone) await page.locator("#files-btn").tap();
    await press(page, "#files .file", file);
    await expect(page.locator("#filename")).toHaveText(new RegExp(file));
  }
  const samePage = (page: Page) => page.evaluate(() => (window as any).samePage === true);
  const banner = (page: Page) => page.locator("#net");

  test.beforeEach(async ({ page, request }) => {
    page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
    if (o.phone) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "maxTouchPoints", { get: () => 5 }));
    await clean(request);
  });
  test.afterEach(async ({ context, request }) => {
    await context.setOffline(false);
    await clean(request);
  });

  test("offline: every changed file, the threads, the list and the other review can be read", async ({ page, context, request }) => {
    const a = await comment(request, A, "pkg/util.py", 2, "why hello?", "because it is polite");
    const b = await comment(request, B, "pkg/util.py", 1, "and here?", "the other review's answer");
    await open(page, A);
    await kept(page, A.key, B.key);
    await context.setOffline(true);
    await expect(banner(page)).toHaveText(NO_NET);
    for (const [file, text] of [["extra.py", "EXTRA = wave()"], ["main.py", "from pkg.util"], ["util.py", "def wave()"]]) {
      await pick(page, file);
      expect(await code(page)).toContain(text);
    }
    await expect(box(page, a)).toContainText("because it is polite");
    await expect(page.locator("#conn")).not.toHaveText("live");
    // drawn in full: the added lines marked, the keywords coloured
    await expect(page.locator(".editor.modified .line-insert").first()).toBeAttached();
    const colour = (word: string) => page.locator(".editor.modified .view-line span span", { hasText: new RegExp(`^\\s*${word}\\s*$`) }).first().evaluate((s) => getComputedStyle(s).color);
    await expect.poll(async () => (await colour("def")) !== (await colour("wave"))).toBe(true);
    await page.screenshot({ path: `/results/offline-${o.phone ? "phone" : "wide"}.png` });

    // Back leads to the list, a tap to the other review
    await page.goBack();
    await expect(page.locator("#home li")).toHaveCount(2);
    await expect(banner(page)).toBeInViewport();
    await page.screenshot({ path: `/results/offline-list-${o.phone ? "phone" : "wide"}.png` });
    await press(page, `#home a[href="/r/${B.key}/"]`);
    await expect(page).toHaveURL(`${o.origin}/r/${B.key}/`);
    await expect(page.locator("#home")).toBeHidden();
    await expect(page.locator("#files .file")).toHaveCount(3);
    await pick(page, "util.py");
    await expect(box(page, b)).toContainText("the other review's answer");
    await expect(page.locator(".geam-thread", { hasText: "because it is polite" })).toHaveCount(0);
    // and by the menu back to the first, at the file it was left at
    if (o.phone) await page.locator("#files-btn").tap();
    await press(page, "#reviews-btn");
    await expect(page.locator("#reviews li.here")).toContainText("repo2");
    await press(page, `#reviews a[href="/r/${A.key}/"]`);
    await expect(page).toHaveURL(`${o.origin}/r/${A.key}/`);
    await expect(page.locator("#filename")).toHaveText("pkg/util.py");
    await expect(box(page, a)).toContainText("because it is polite");
    // the menu's switch took the review's place: Back is the list
    await page.goBack();
    await expect(page.locator("#home li")).toHaveCount(2);
    await page.goForward();
    await expect(page.locator("#home")).toBeHidden();
    await expect(page.locator(".toast.bad")).toHaveCount(0);
    expect(await samePage(page)).toBe(true);

    await context.setOffline(false);
    await expect(banner(page)).toBeHidden({ timeout: 15_000 });
    await expect(page.locator("#conn")).toHaveText("live");
  });

  test("offline: the first diff is worked out and a new language has its colours, though Monaco loads both late", async ({ page, context, request }) => {
    const made = { "/work/repo/pkg/page.ts": "export const answer: number = 42;\n", "/work/repo/pkg/data.json": '{ "a": 1 }\n' };
    for (const [f, text] of Object.entries(made)) writeFileSync(f, text);
    try {
      await open(page, A);
      await expect(page.locator("#files .file")).toHaveCount(5);
      await expect(page.locator("#filename")).toHaveText("pkg/data.json"); // new: no diff yet
      await kept(page, A.key);
      await context.setOffline(true);
      await expect(banner(page)).toHaveText(NO_NET);
      await pick(page, "util.py");
      await expect.poll(() => page.evaluate(() => (window as any).geam.diffEditor().getLineChanges()?.length ?? 0)).toBe(1);
      expect(await page.evaluate(() => [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "codicon").map((f) => f.status))).toEqual(["loaded"]); // its + and −
      await pick(page, "page.ts");
      await expect.poll(() => page.locator(".view-line", { hasText: "answer" }).last().evaluate((l) => new Set([...l.querySelectorAll("span span")].map((s) => s.className)).size)).toBeGreaterThan(2);
      await page.waitForTimeout(1000);
      await expect(page.locator(".toast.bad")).toHaveCount(0);
    } finally {
      for (const f of Object.keys(made)) rmSync(f, { force: true });
    }
  });

  test("back online: replies, threads and edits made meanwhile show, without a reload", async ({ page, context, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
    await open(page, A);
    await pick(page, "util.py");
    await kept(page, A.key);
    await context.setOffline(true);
    await expect(banner(page)).toHaveText(NO_NET);
    const before = readFileSync("/work/repo/pkg/util.py", "utf8");
    try {
      appendFileSync("/work/repo/pkg/util.py", "\n\ndef meanwhile() -> None:\n    pass\n");
      await reply(request, A, id, "an answer meanwhile");
      const other = await comment(request, A, "pkg/util.py", 1, "from the desktop");
      await page.waitForTimeout(800);
      await context.setOffline(false);
      await expect(banner(page)).toBeHidden({ timeout: 15_000 });
      await expect(box(page, id)).toContainText("an answer meanwhile");
      await expect(box(page, other)).toContainText("from the desktop");
      await expect.poll(() => code(page)).toContain("def meanwhile()");
      expect(await samePage(page)).toBe(true);
      // and what was kept follows: offline again, it is the new text
      await page.waitForTimeout(1500);
      await context.setOffline(true);
      await expect(banner(page)).toHaveText(NO_NET);
      await pick(page, "main.py");
      await pick(page, "util.py");
      expect(await code(page)).toContain("def meanwhile()");
    } finally {
      writeFileSync("/work/repo/pkg/util.py", before);
    }
  });

  test("offline: sending is off and says why, what is typed stays, over a reload too, and goes once", async ({ page, context, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
    await open(page, A);
    await pick(page, "util.py");
    await kept(page, A.key);
    const act = (name: string) => box(page, id).locator(`[data-act="${name}"]`);
    const finish = page.locator(o.phone ? '#touchbar [data-do="finish"]' : "#finish");
    await expect(act("send")).toBeEnabled();
    await context.setOffline(true);
    for (const b of ["send", "fix", "note"]) await expect(act(b)).toBeDisabled();
    await expect(finish).toBeDisabled();
    await expect(act("send")).toHaveAttribute("title", NO_NET);
    const text = `typed on a train ${Date.now()}`;
    const ta = box(page, id).locator(".reply textarea");
    await ta.fill(text);
    await ta.press("Control+Enter");
    await expect(page.locator(".toast.bad")).toContainText(NO_NET);
    await expect(ta).toHaveValue(text);
    // a box drawn while offline is no different
    await pick(page, "main.py");
    await pick(page, "util.py");
    await expect(act("send")).toBeDisabled();
    await expect(ta).toHaveValue(text);

    await context.setOffline(false);
    await expect(act("send")).toBeEnabled({ timeout: 15_000 });
    await expect(finish).toBeEnabled();
    await expect(act("send")).not.toHaveAttribute("title", NO_NET);
    await page.reload();
    await expect(page.locator("#conn")).toHaveText("live");
    await pick(page, "util.py");
    await expect(ta).toHaveValue(text);
    expect(prompts()).not.toContain(text);
    await page.waitForTimeout(400);
    if (o.phone) await act("send").tap();
    else await act("send").click();
    await expect(box(page, id).locator(".msg.you", { hasText: text })).toHaveCount(1);
    await expect(ta).toHaveValue("");
    expect((await threadsOf(request, A)).flatMap((t) => t.messages).filter((m) => m.text === text)).toHaveLength(1);
    expect(prompts().split(text)).toHaveLength(2);
  });

  test("offline with the Finish box open: it says why it cannot go, keeps the text, and sends it once the network is back", async ({ page, context }) => {
    const text = `note on a train ${Date.now()}`;
    await open(page, A);
    await kept(page, A.key);
    await press(page, o.phone ? '#touchbar [data-do="finish"]' : "#finish");
    const note = page.locator("#finish-text");
    const go = page.locator("#finish-go");
    await note.fill(text);
    await context.setOffline(true);
    await expect(go).toBeDisabled();
    await expect(go).toHaveAttribute("title", NO_NET);
    await note.press("Control+Enter");
    await expect(page.locator(".toast.bad")).toContainText(NO_NET);
    await expect(note).toHaveValue(text);
    await context.setOffline(false);
    await expect(go).toBeEnabled({ timeout: 15_000 });
    await expect(note).toHaveValue(text);
    expect(prompts()).not.toContain(text);
    await press(page, "#finish-go");
    await expect(page.locator("#finish-box")).toBeHidden();
    expect(prompts().split(text)).toHaveLength(2);
  });

  test("the network goes while a comment is on its way: if it had arrived, it is not there to send again", async ({ page, context, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
    await open(page, A);
    await pick(page, "util.py");
    await kept(page, A.key);
    const text = `answer lost ${Date.now()}`;
    const lost = `never arrived ${Date.now()}`;
    const ta = box(page, id).locator(".reply textarea");
    const send = box(page, id).locator('[data-act="send"]');
    let reaches = true;
    await page.route(/\/messages$/, async (r) => {
      if (reaches) await request.post(`${A.at}/api/threads/${id}/messages`, { headers: A.headers, data: r.request().postDataJSON() });
      await context.setOffline(true);
      await r.abort("connectionreset").catch(() => {});
    });
    for (const t of [text, lost]) {
      await ta.fill(t);
      await page.waitForTimeout(300);
      if (o.phone) await send.tap();
      else await send.click();
      await expect(banner(page)).toHaveText(NO_NET);
      await expect(ta).toHaveValue(t);
      await context.setOffline(false);
      await expect(banner(page)).toBeHidden({ timeout: 15_000 });
      await expect(ta).toHaveValue(t === text ? "" : lost); // one arrived; the other is still there to send
      reaches = false;
    }
    expect((await threadsOf(request, A)).flatMap((t) => t.messages).filter((m) => [text, lost].includes(m.text)).map((m) => m.text)).toEqual([text]);
  });

  test("typed offline, sent once back online: goes out exactly once, however often it is tapped", async ({ page, context, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
    await open(page, A);
    await pick(page, "util.py");
    await kept(page, A.key);
    await context.setOffline(true);
    await expect(banner(page)).toHaveText(NO_NET);
    const text = `once back ${Date.now()}`;
    const ta = box(page, id).locator(".reply textarea");
    const send = box(page, id).locator('[data-act="send"]');
    await ta.fill(text);
    await expect(send).toBeDisabled();
    await context.setOffline(false);
    await expect(send).toBeEnabled({ timeout: 15_000 });
    await expect(ta).toHaveValue(text);
    let posts = 0;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await page.route(/\/messages$/, async (r) => (posts++, await gate, r.continue()));
    await page.waitForTimeout(300);
    await (o.phone ? send.tap() : send.click());
    await expect(send).toHaveText("Sending…");
    const at = (await send.boundingBox())!;
    for (let i = 0; i < 2; i++) await (o.phone ? page.touchscreen.tap(at.x + 20, at.y + 10) : page.mouse.click(at.x + 20, at.y + 10));
    await ta.press("Control+Enter");
    release();
    await expect(ta).toHaveValue("");
    await expect(box(page, id).locator(".msg.you", { hasText: text })).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(posts).toBe(1);
    expect((await threadsOf(request, A)).flatMap((t) => t.messages).filter((m) => m.text === text)).toHaveLength(1);
    expect(prompts().split(text)).toHaveLength(2);
  });

  test("sent as the network goes, and it arrives late: sending the draft again is the same send", async ({ page, context, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
    await open(page, A);
    await pick(page, "util.py");
    await kept(page, A.key);
    const text = `late ${Date.now()}`;
    const ta = box(page, id).locator(".reply textarea");
    const send = box(page, id).locator('[data-act="send"]');
    const bodies: any[] = [];
    // the first one hangs, as on a dead connection
    await page.route(/\/messages$/, (r) => (bodies.push(r.request().postDataJSON()) === 1 ? undefined : r.continue()));
    await ta.fill(text);
    await page.waitForTimeout(300);
    await (o.phone ? send.tap() : send.click());
    await expect(send).toHaveText("Sending…");
    await context.setOffline(true);
    await expect(banner(page)).toHaveText(NO_NET);
    // given up, and off for want of the network: not on again because the send ended
    await expect(send).toHaveText("Send to Claude");
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute("title", NO_NET);
    await context.setOffline(false);
    await expect(send).toBeEnabled({ timeout: 15_000 });
    await expect(ta).toHaveValue(text);
    await request.post(`${A.at}/api/threads/${id}/messages`, { headers: A.headers, data: bodies[0] });
    await expect(box(page, id).locator(".msg.you", { hasText: text })).toHaveCount(1);
    await expect(ta).toHaveValue(text);
    await page.waitForTimeout(300);
    await (o.phone ? send.tap() : send.click());
    await expect(ta).toHaveValue("");
    expect(bodies).toHaveLength(2);
    expect(bodies[1].sendId).toBe(bodies[0].sendId);
    expect((await threadsOf(request, A)).flatMap((t) => t.messages).filter((m) => m.text === text)).toHaveLength(1);
    expect(prompts().split(text)).toHaveLength(2);
  });

  test("a send under way in one review does not hold up the same thread id in another", async ({ page, request }) => {
    const a = await comment(request, A, "pkg/util.py", 2, "of the first");
    const b = await comment(request, B, "pkg/util.py", 2, "of the second");
    expect(b).toBe(a);
    await open(page, A);
    await pick(page, "util.py");
    await page.route(new RegExp(`${A.key}/.*/messages$`), () => {}); // no answer
    await box(page, a).locator(".reply textarea").fill("on its way");
    await page.waitForTimeout(300);
    const send = box(page, a).locator('[data-act="send"]');
    await (o.phone ? send.tap() : send.click());
    await expect(send).toHaveText("Sending…");
    await page.goBack();
    await press(page, `#home a[href="/r/${B.key}/"]`);
    await expect(page.locator("#branch")).toBeAttached();
    await expect.poll(() => page.evaluate(() => (window as any).geam.state.repo), { timeout: 10_000 }).toBe("/work/repo2");
    await pick(page, "util.py");
    await expect(box(page, b)).toContainText("of the second");
    await expect(send).toHaveText("Send to Claude");
    await expect(send).toBeEnabled();
    await expect(box(page, b).locator(".reply textarea")).toBeEditable();
    // back in the first, the text is still there to send
    await page.goBack();
    await press(page, `#home a[href="/r/${A.key}/"]`);
    await expect(box(page, a).locator(".reply textarea")).toHaveValue("on its way");
    await expect(send).toBeEnabled();
  });

  test("the network goes without a word, and the browser says it is online: noticed all the same", async ({ page }) => {
    await open(page, A);
    await kept(page, A.key);
    let gone = true;
    await page.route(/\/(api\/|reviews\.json)/, (r) => (gone ? undefined : r.fallback())); // requests hang: no error, no answer
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);
    await page.locator("#files .file", { hasText: "util.py" }).evaluate((f: HTMLElement) => f.click());
    await expect(page.locator("#filename")).toHaveText("pkg/util.py", { timeout: 10_000 });
    expect(await code(page)).toContain("def wave()");
    await expect(banner(page)).toHaveText(NO_NET, { timeout: 15_000 });
    gone = false;
    await expect(banner(page)).toBeHidden({ timeout: 20_000 });
    expect(await samePage(page)).toBe(true);
  });

  test("online, the reviews switch without loading the page, each with its own drafts and threads", async ({ page, request }) => {
    const a = await comment(request, A, "pkg/util.py", 2, "of the first");
    const b = await comment(request, B, "pkg/util.py", 2, "of the second"); // maybe with the same id
    await open(page, A);
    await pick(page, "util.py");
    await page.locator(".geam-thread[data-thread] .reply textarea").fill("a draft of the first");
    await page.goBack();
    await press(page, `#home a[href="/r/${B.key}/"]`);
    await pick(page, "util.py");
    await expect(page.locator(".geam-thread[data-thread]")).toHaveCount(1);
    await expect(page.locator(".geam-thread[data-thread]")).toContainText("of the second");
    await expect(page.locator(".geam-thread[data-thread] .reply textarea")).toHaveValue("");
    await expect(page.locator("#conn")).toHaveText("live");
    await reply(request, B, b, "live in the second"); // its live connection, not the first's
    await expect(page.locator(".geam-thread[data-thread]")).toContainText("live in the second");
    await reply(request, A, a, "not here");
    await page.goBack();
    await press(page, `#home a[href="/r/${A.key}/"]`);
    await expect(page.locator("#filename")).toHaveText("pkg/util.py");
    await expect(page.locator(".geam-thread[data-thread]")).toContainText("not here");
    await expect(page.locator(".geam-thread[data-thread] .reply textarea")).toHaveValue("a draft of the first");
    expect(await samePage(page)).toBe(true);
  });

  test("offline: a definition is said to be unavailable, without errors", async ({ page, context }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await open(page, A);
    await kept(page, A.key);
    await pick(page, "extra.py");
    await context.setOffline(true);
    await expect(banner(page)).toHaveText(NO_NET);
    const at = (action: string) =>
      page.evaluate((action) => {
        const e = (window as any).geam.codeEditor();
        e.focus();
        e.setPosition({ lineNumber: 3, column: 10 }); // wave
        e.trigger("test", action, {});
      }, action);
    await at("editor.action.showHover");
    await expect(page.locator(".monaco-hover:visible")).toContainText("not available now");
    await at("editor.action.revealDefinition");
    await expect(page.locator(".toast")).toHaveText("No internet: go to definition is not available now");
    await expect(page.locator("#filename")).toHaveText("pkg/extra.py");
    expect(errors).toEqual([]);
  });
}
