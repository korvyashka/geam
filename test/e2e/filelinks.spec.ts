// File names in Claude's answer are links: a click opens the file in the review at the line it names.
import { expect, test, type Page } from "@playwright/test";

const H = { headers: { "x-geam-token": "e2e" } };

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
});

const position = (page: Page, which: "code" | "diff") =>
  page.evaluate((which) => {
    const g = (window as any).geam;
    const ed = which === "code" ? g.codeEditor() : g.diffEditor().getModifiedEditor();
    return ed.getPosition();
  }, which);

test("a file name with a line in Claude's answer opens that file at that line; a name not in the repo stays text", async ({ page, request }) => {
  const id = (await (await request.post("/api/threads", { ...H, data: { path: "pkg/util.py", side: "new", line: 3, text: `where? ${Date.now()}`, send: false } })).json()).id;
  await request.post("/internal/reply", {
    ...H,
    data: { id, text: "NAME is set in `pkg/config.py:2`, shout is pkg/main.py:4-5, and `pkg/nope.py:1` is not a file." },
  });
  await page.goto("/?t=e2e");
  await expect(page.locator("#files .file")).toHaveCount(3);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator("#filename")).toHaveText(/pkg\/util\.py/);
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  const box = page.locator(`.geam-thread[data-thread="${id}"]`);
  const links = box.locator(".msg.claude a.filelink");
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveText("pkg/config.py:2");
  await expect(box.locator(".msg.claude code", { hasText: "pkg/nope.py:1" })).toBeVisible();
  await expect(box.locator(".msg.claude a", { hasText: "pkg/nope.py" })).toHaveCount(0);

  // a file the branch does not change opens as it is, the caret on line 2, the line lit up
  await links.first().click();
  await expect(page.locator("#filename")).toHaveText(/pkg\/config\.py/);
  await expect.poll(() => position(page, "code")).toEqual({ lineNumber: 2, column: 1 });
  await expect(page.locator(".geam-goto-lines")).toHaveCount(1);

  // Back returns to the comment's file; a range in a changed file opens its diff at the range's first line
  await page.locator("#back").click();
  await expect(page.locator("#filename")).toHaveText(/pkg\/util\.py/);
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await links.nth(1).click();
  await expect(page.locator("#filename")).toHaveText(/pkg\/main\.py/);
  await expect.poll(() => position(page, "diff")).toEqual({ lineNumber: 4, column: 1 });
  await expect(page.locator(".editor.modified .geam-goto-lines")).toHaveCount(2);
});
