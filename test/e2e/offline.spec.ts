// Without the network, in a wide window: at the phones' address (plain http on a private address, so no service worker),
// and on the machine geam runs on, whose server stays when the internet goes.
import { expect, test } from "@playwright/test";
import { A, B, box, clean, code, comment, kept, NO_NET, offlineTests } from "./offline";

const base = Number(new URL(process.env.BASE_URL!).port);
test.use({ launchOptions: { args: ["--host-resolver-rules=MAP 192.0.2.* 127.0.0.1"] } });

test.describe("at the phones' address", () => {
  offlineTests({ phone: false, origin: `http://192.0.2.1:${base + 3}`, code: "/code" });

  test("this is what a phone gets: not a secure context", async ({ page }) => {
    await page.goto(`http://192.0.2.1:${base + 3}/pair`);
    expect(await page.evaluate(() => [isSecureContext, "serviceWorker" in navigator, "caches" in window, "indexedDB" in window])).toEqual([false, false, false, true]);
  });

  test("the list that was loaded first stays when the network goes, and says so", async ({ page, context }) => {
    await page.goto(`http://192.0.2.1:${base + 3}/pair#${await (await fetch(`http://127.0.0.1:${base + 2}/code`)).text()}`);
    await expect(page.locator("li")).toHaveCount(2);
    await context.setOffline(true);
    await page.locator(`a[href="/r/${A.key}/"]`).click();
    await expect(page.locator("#say")).toBeVisible();
    await expect(page.locator("li")).toHaveCount(2);
    await context.setOffline(false);
    await page.locator(`a[href="/r/${A.key}/"]`).click();
    await expect(page.locator("#conn")).toHaveText("live");
  });
});

test("to a review whose server is another version of geam: that version's page is loaded, once, and Back works", async ({ page, request }) => {
  const ctl = `http://127.0.0.1:${base + 2}`;
  await clean(request);
  try {
    await request.get(`${ctl}/restart?downMs=100&build=another`);
    await page.goto(`http://192.0.2.1:${base + 3}/pair#${await (await fetch(`${ctl}/code`)).text()}`);
    await page.locator(`a[href="/r/${A.key}/"]`).click();
    await expect(page.locator("#conn")).toHaveText("live");
    await page.locator("#files .file", { hasText: "util.py" }).click();
    await expect(page.locator("#filename")).toHaveText("pkg/util.py");
    await page.goBack();
    let loads = 0;
    page.on("load", () => loads++);
    await page.locator(`#home a[href="/r/${B.key}/"]`).click();
    await expect.poll(() => loads).toBe(1);
    await expect(page.locator("#conn")).toHaveText("live");
    await expect(page.locator("#files .file")).toHaveCount(3);
    await page.waitForTimeout(1500);
    expect(loads).toBe(1);
    await page.goBack();
    await expect(page.locator("a[href^='/r/']")).toHaveCount(2);
    // the first one is loaded again too, at the file it was left at
    await page.locator(`a[href="/r/${A.key}/"]`).click();
    await expect.poll(() => loads).toBeGreaterThan(1);
    await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  } finally {
    await clean(request);
  }
});

test.describe("on this machine", () => {
  test.beforeEach(({ request }) => clean(request));
  test.afterEach(({ request }) => clean(request));

  test("no internet, geam itself still there: all works but asking Claude; a comment can be written down", async ({ page, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => !(window as any).noNet }));
    await page.goto("/?t=e2e");
    await expect(page.locator("#conn")).toHaveText("live");
    await page.locator("#files .file", { hasText: "util.py" }).click();
    const flag = (off: boolean) => page.evaluate((off) => ((window as any).noNet = off, dispatchEvent(new Event(off ? "offline" : "online"))), off);
    await flag(true);
    await expect(page.locator("#net")).toHaveText(NO_NET);
    const act = (name: string) => box(page, id).locator(`[data-act="${name}"]`);
    await expect(act("send")).toBeDisabled();
    await expect(act("fix")).toBeDisabled();
    await expect(page.locator("#finish")).toBeDisabled();
    await box(page, id).locator(".reply textarea").fill("for later");
    await act("note").click();
    await expect(box(page, id).locator(".msg.you")).toHaveCount(2);
    await expect(page.locator("#conn")).toHaveText("live");
    await flag(false);
    await expect(page.locator("#net")).toBeHidden();
    await expect(act("send")).toBeEnabled();
    await flag(true);
    await page.locator("#reviews-btn").click();
    await page.locator("#reviews li:not(.here) a").click();
    await expect(page).toHaveURL(new RegExp(`^${B.at}/`));
  });

  test("cut off from geam too: every changed file and the threads can be read", async ({ page, context, request }) => {
    const id = await comment(request, A, "pkg/util.py", 2, "why hello?", "because");
    await page.goto("/?t=e2e");
    await kept(page, "");
    await context.setOffline(true);
    await expect(page.locator("#net")).toHaveText(NO_NET);
    for (const [file, text] of [["extra.py", "EXTRA"], ["main.py", "from pkg.util"], ["util.py", "def wave()"]]) {
      await page.locator("#files .file", { hasText: file }).click();
      await expect(page.locator("#filename")).toHaveText(`pkg/${file}`);
      expect(await code(page)).toContain(text);
    }
    await expect(box(page, id)).toContainText("because");
    // nothing of the code is left on this machine's disk by the browser
    expect(await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).not.toContain("geam");
    await context.setOffline(false);
    await expect(page.locator("#net")).toBeHidden({ timeout: 15_000 });
  });
});
