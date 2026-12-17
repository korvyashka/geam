// A review window lives long: other geam windows open beside it in the same browser, its server is restarted
// under it (maybe as a newer build). It must keep opening files through all of that.
import { expect, test, type Page } from "@playwright/test";
import { appendFileSync } from "node:fs";

const port = Number(new URL(process.env.BASE_URL!).port);
const two = `http://127.0.0.1:${port + 1}`; // a second review: another repo, port and token
const ctl = `http://127.0.0.1:${port + 2}`; // restarts the second review (serve.ts)

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`CONSOLE: ${m.text()}`));
});

async function openFile(page: Page, name: string) {
  await page.locator("#files .file", { hasText: name }).click();
  await expect(page.locator("#filename")).toHaveText(`pkg/${name}`);
}

async function openSecond(page: Page) {
  await page.goto(`${two}/?t=e2e-two`);
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator("#conn")).toHaveText("live");
}

test("two geam windows in one browser: the first keeps opening files and its live connection", async ({ context, page, request }) => {
  await openSecond(page);
  await openFile(page, "util.py");
  // another review opens in the same browser (same cookies: they are per host, not per port)
  const other = await context.newPage();
  await other.goto(`/?t=e2e`);
  await expect(other.locator("#files .file")).toHaveCount(3);
  await openFile(page, "main.py");
  // and after its server restarts, the first window connects again
  await request.get(`${ctl}/restart?downMs=500`);
  await expect(page.locator("#conn")).toHaveText("live", { timeout: 10_000 });
  await openFile(page, "util.py");
  await openFile(other, "util.py");
});

test("a page whose server comes back as a newer build reloads itself, keeping the file and the drafts", async ({ page, request }) => {
  await openSecond(page);
  await openFile(page, "main.py");
  await page.locator(".editor.modified .line-numbers", { hasText: /^5$/ }).first().click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await draft.locator("textarea").fill("half a thought");
  await page.evaluate(() => ((window as any).oldPage = true));

  await request.get(`${ctl}/restart?build=newer-${Date.now()}&downMs=500`);
  await expect.poll(() => page.evaluate(() => (window as any).oldPage ?? false), { timeout: 15_000 }).toBe(false);
  await expect(page.locator("#conn")).toHaveText("live");
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await expect(page.locator(".geam-thread", { hasText: "New" }).locator("textarea")).toHaveValue("half a thought");
  await openFile(page, "util.py");
});

test("the same build back after a restart: no reload, and what changed meanwhile shows", async ({ page, request }) => {
  await openSecond(page);
  await openFile(page, "main.py");
  await page.evaluate(() => ((window as any).samePage = true));
  // the edit lands while the server is down, so no push announces it
  const restart = request.get(`${ctl}/restart?downMs=1500`);
  await page.waitForTimeout(300);
  appendFileSync("/work/repo2/pkg/main.py", "\n\ndef while_down() -> None:\n    pass\n");
  await restart;
  await expect(page.locator(".editor.modified")).toContainText("def while_down()", { timeout: 10_000 });
  expect(await page.evaluate(() => (window as any).samePage)).toBe(true);
});

test("a file that cannot be opened says why instead of doing nothing", async ({ page }) => {
  await openSecond(page);
  await page.route("**/api/content?*", (r) => r.fulfill({ status: 500, contentType: "text/plain", body: "boom" }));
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator(".toast.bad")).toContainText(/util\.py.*500/);
});
