// Thread → its fix (experimental): under Claude's answer, the files it changed while answering, as a compact diff.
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

async function setExperimental(page: Page, on: boolean) {
  await page.locator("#settings-btn").click();
  const box = page.locator("#settings input#exp-thread-fix");
  await expect(box).toBeVisible();
  await box.setChecked(on);
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings")).toBeHidden();
}

/** What Claude does while answering: edit two files. */
function claudeEdits() {
  writeFileSync(files[0], saved[0].replace('"""Say hello."""', '"""Say hello, politely."""'));
  writeFileSync(files[1], saved[1] + "\n\ndef whisper(name: str) -> str:\n    return greet(name).lower()\n");
}

test("the setting is off by default, lives in the page's settings and is remembered", async ({ page }) => {
  await openMain(page);
  await page.locator("#settings-btn").click();
  await expect(page.locator("#settings")).toContainText("experimental");
  await expect(page.locator("#exp-thread-fix")).not.toBeChecked();
  await page.locator("#exp-thread-fix").check();
  await page.keyboard.press("Escape");
  await page.reload();
  await page.locator("#settings-btn").click();
  await expect(page.locator("#exp-thread-fix")).toBeChecked();
});

test("off: an answer shows no changed files", async ({ page, request }) => {
  await openMain(page);
  const thread = await comment(page, 5, "Off: change it?", "Send to Claude");
  const id = (await thread.getAttribute("data-thread"))!;
  claudeEdits();
  await request.post("/internal/reply", { ...H, data: { id, text: "changed" } });
  await expect(thread).toContainText("changed");
  await expect(thread.locator(".fix")).toHaveCount(0);
});

test("on: the answer shows the files Claude changed, folded, with a diff whose hunks jump to the code", async ({ page, request }) => {
  await openMain(page);
  await setExperimental(page, true);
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

  // turned off: the box goes, the answer stays
  await page.locator("#files .file", { hasText: "main.py" }).click();
  await setExperimental(page, false);
  await expect(thread.locator(".fix")).toHaveCount(0);
  await expect(thread).toContainText("Done: polite docstring");
});

test("questions sent together share the change, and each answer says so", async ({ page, request }) => {
  await openMain(page);
  await setExperimental(page, true);
  // both on line 1, the one line always drawn (other specs' edits can fold the rest of the file away)
  const a = await comment(page, 1, "Together one", "Comment only");
  const b = await comment(page, 1, "Together two", "Comment only");
  await page.locator("#finish").click();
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
