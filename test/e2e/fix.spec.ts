// Thread → its fix: always on, under Claude's answer, the files it changed while answering, as a compact diff.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";

const token = "e2e";
const H = { headers: { "x-geam-token": token } };

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`CONSOLE: ${m.text()}`));
});

// the other specs share this review: the files changed here are put back and the threads made here deleted
const files = ["/work/repo/pkg/util.py", "/work/repo/pkg/main.py"];
let saved: string[] = [];
let before = new Set<string>();
const threadIds = async (request: APIRequestContext) =>
  ((await (await request.get("/api/threads", H)).json()).threads as { id: string }[]).map((t) => t.id);
test.beforeEach(async ({ request }) => {
  saved = files.map((f) => readFileSync(f, "utf8"));
  before = new Set(await threadIds(request));
});
test.afterEach(async ({ request }) => {
  files.forEach((f, i) => writeFileSync(f, saved[i]));
  for (const id of await threadIds(request)) if (!before.has(id)) await request.post(`/api/threads/${id}/delete`, { ...H, data: {} });
});

async function openMain(page: Page) {
  await page.goto(`/?t=${token}`);
  await expect(page.locator("#files .file")).toHaveCount(3);
  await page.locator("#files .file", { hasText: "main.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await expect(page.locator(".editor.modified .view-lines")).toBeVisible();
}

const lineNumber = (page: Page, n: number) => page.locator(".editor.modified .line-numbers", { hasText: new RegExp(`^${n}$`) }).first();

/** A new comment on a line of main.py; returns its thread. */
async function comment(page: Page, line: number, text: string, how: "Send to Claude" | "Comment only") {
  // other specs' threads on this file can push the line off screen, where Monaco does not draw it
  await page.evaluate((l) => (window as any).geam.diffEditor().getModifiedEditor().revealLineNearTop(l), line);
  await lineNumber(page, line).click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await draft.locator("textarea").fill(text);
  await draft.locator("button", { hasText: how }).click();
  const thread = page.locator(".geam-thread[data-thread]", { hasText: text });
  await expect(thread).toBeVisible();
  return thread;
}

/** What Claude does while answering: edit two files. */
function claudeEdits() {
  writeFileSync(files[0], saved[0].replace('"""Say hello."""', '"""Say hello, politely."""'));
  writeFileSync(files[1], saved[1] + "\n\ndef whisper(name: str) -> str:\n    return greet(name).lower()\n");
}

test("nothing to turn on: no settings button, no experimental tag", async ({ page }) => {
  await openMain(page);
  await expect(page.locator("#settings-btn")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/experimental/i);
});

test("an answer that changed nothing shows no changed files", async ({ page, request }) => {
  await openMain(page);
  const thread = await comment(page, 5, "Just explain it", "Send to Claude");
  const id = (await thread.getAttribute("data-thread"))!;
  await request.post("/internal/reply", { ...H, data: { id, text: "it is fine as it is" } });
  await expect(thread).toContainText("it is fine as it is");
  await expect(thread.locator(".fix")).toHaveCount(0);
});

test("an old saved setting that had it off does not hide it", async ({ page, request }) => {
  await page.goto(`/?t=${token}`);
  await page.evaluate(() => localStorage.setItem("geam.threadFix", "0"));
  await openMain(page);
  const thread = await comment(page, 5, "Old setting: change it?", "Send to Claude");
  const id = (await thread.getAttribute("data-thread"))!;
  claudeEdits();
  await request.post("/internal/reply", { ...H, data: { id, text: "changed" } });
  await expect(thread.locator(".fix summary")).toContainText("Changed 2 files");
  await expect(thread.locator(".fix")).not.toContainText(/experimental/i);
});

test("the answer shows the files Claude changed, folded, with a diff whose hunks jump to the code", async ({ page, request }) => {
  await openMain(page);
  const thread = await comment(page, 5, "Make it polite", "Send to Claude");
  const id = (await thread.getAttribute("data-thread"))!;
  claudeEdits();
  await request.post("/internal/reply", { ...H, data: { id, text: "Done: polite docstring, and a whisper" } });

  const fix = thread.locator(".fix");
  await expect(fix).toBeVisible();
  await expect(fix.locator("summary")).toContainText("Changed 2 files");
  // folded until clicked
  await expect(fix.locator(".hunk").first()).toBeHidden();
  await fix.locator("summary").click();
  await expect(fix.locator(".ffile")).toHaveCount(2);
  await expect(fix.locator(".ffile", { hasText: "pkg/util.py" })).toContainText('"""Say hello, politely."""');
  await expect(fix.locator(".ffile", { hasText: "pkg/main.py" }).locator(".add")).toContainText(["def whisper(name: str) -> str:"]);
  await expect(fix).not.toContainText("Sent together");
  await page.screenshot({ path: "/results/thread-fix.png" });

  // a hunk takes you to its change
  await fix.locator(".ffile", { hasText: "pkg/util.py" }).locator(".hunk").first().click();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await expect
    .poll(() => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getPosition()?.lineNumber))
    .toBe(2);
});

test("questions sent together share the change, and each answer says so", async ({ page, request }) => {
  await openMain(page);
  // both on line 1, the one line always drawn (other specs' edits can fold the rest of the file away)
  const a = await comment(page, 1, "Together one", "Comment only");
  const b = await comment(page, 1, "Together two", "Comment only");
  await page.locator("#finish").click();
  await page.locator("#finish-go").click();
  await expect(a).not.toContainText("Not sent yet", { timeout: 15_000 });
  const [ia, ib] = [(await a.getAttribute("data-thread"))!, (await b.getAttribute("data-thread"))!];
  claudeEdits();
  await request.post("/internal/reply", { ...H, data: { id: ia, text: "did both" } });
  await request.post("/internal/reply", { ...H, data: { id: ib, text: "see the other" } });
  // Finish sends every comment held back in the review, other specs' too (on a server they ran on first):
  // the note names them all, so look for the other thread among the names, not right after "with"
  const names = (id: string) => new RegExp(`Sent together with [^:]*\\b${id}\\b[^:]*: they share this change`);
  await expect(a.locator(".fix .shared").first()).toContainText(names(ib), { timeout: 15_000 });
  await expect(b.locator(".fix .shared").first()).toContainText(names(ia));
  await expect(a.locator(".fix .shared").first()).not.toContainText(new RegExp(`\\b${ia}\\b`));
});

test("a file opened while the one in view is being refreshed stays, with its own cursor", async ({ page }) => {
  await openMain(page);
  const at = () => page.evaluate(() => [document.querySelector("#filename")!.textContent, (window as any).geam.diffEditor().getModifiedEditor().getPosition()?.lineNumber]);
  await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().setPosition({ lineNumber: 6, column: 1 }));
  // the refresh after an edit on disk asks for main.py again: hold its answer back
  let asked = () => {};
  let release = () => {};
  const isAsked = new Promise<void>((r) => (asked = r));
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/api\/content\?path=pkg%2Fmain\.py/, async (route) => {
    asked();
    await held;
    await route.continue();
  });
  claudeEdits();
  await isAsked;
  await page.evaluate(() => (window as any).geam.open({ path: "pkg/util.py", line: 2 }));
  expect(await at()).toEqual(["pkg/util.py", 2]);
  const answered = page.waitForResponse(/\/api\/content\?path=pkg%2Fmain\.py/);
  release();
  await answered;
  await page.waitForTimeout(300);
  expect(await at()).toEqual(["pkg/util.py", 2]);
});
