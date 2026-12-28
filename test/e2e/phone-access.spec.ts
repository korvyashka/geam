// The page as a phone gets it: over plain http at the address the user set (Chromium is told that it is here).
import { expect, test } from "@playwright/test";

const base = Number(new URL(process.env.BASE_URL!).port);
const phone = `http://192.0.2.1:${base + 3}`;
const code = async () => (await fetch(`http://127.0.0.1:${base + 2}/code`)).text();

test.use({
  launchOptions: { args: ["--host-resolver-rules=MAP 192.0.2.* 127.0.0.1"] },
});

test("tap the link: paired, the list; tap a review: the whole page works; later the bare address is enough", async ({ page, context }) => {
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => ((window as any).__csp ??= []).push(`${e.violatedDirective} ${e.blockedURI}`)),
  );
  const csp = () => page.evaluate(() => (window as any).__csp ?? []);
  const link = `${phone}/pair#${await code()}`;
  await page.goto(link);
  await expect(page).toHaveURL(`${phone}/`);
  await expect(page.locator("li")).toHaveCount(2);
  await expect(page.locator("li", { hasText: "repo2" })).toContainText(/\d+ open/);
  expect(await csp()).toEqual([]);
  const cookies = await context.cookies(phone);
  expect(cookies.map((c) => [c.name, c.secure, c.httpOnly, c.sameSite])).toEqual([["geam_phone", false, true, "Strict"]]);
  expect(cookies[0].expires).toBeGreaterThan(Date.now() / 1000 + 300 * 24 * 3600);

  await page.locator("li a", { hasText: "repo2" }).click();
  await expect(page).toHaveURL(`${phone}/r/bbbbbbbbbbbb/`);
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#files .file", { hasText: "main.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  // a comment, kept back: written from the phone, shown by the live connection; a draft is this review's alone
  await page.locator(".editor.modified .line-numbers", { hasText: /^5$/ }).first().click();
  await page.locator(".geam-thread", { hasText: "New" }).locator("textarea").fill("half a thought");
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => /drafts/i.test(k)));
  expect(keys.length).toBeGreaterThan(0);
  for (const k of keys) expect(k).toMatch(/:bbbbbbbbbbbb$/);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator(".editor.modified")).toContainText("def greet(name: str) -> str:"); // the diff worker ran
  expect(await csp()).toEqual([]);
  // and a comment sent from there: plain http, where browsers have no crypto.randomUUID for its id
  await page.locator("#files .file", { hasText: "main.py" }).click();
  const box = page.locator(".geam-thread", { hasText: "New" });
  await box.locator("textarea").fill("a whole thought");
  await box.locator('[data-act="note"]').click();
  const kept = page.locator(".geam-thread[data-thread]", { hasText: "a whole thought" });
  await expect(kept).toHaveCount(1);
  page.once("dialog", (d) => d.accept());
  await kept.locator('[data-act="delete"]').click();
  await expect(kept).toHaveCount(0);

  // the other review beside it, without that draft
  await page.goto(`${phone}/r/aaaaaaaaaaaa/`);
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#files .file", { hasText: "main.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await expect(page.locator(".geam-thread", { hasText: "New" })).toHaveCount(0);

  // the bookmark, and an old link tapped again
  await page.goto(phone);
  await expect(page.locator("li")).toHaveCount(2);
  await page.goto(link);
  await expect(page).toHaveURL(`${phone}/`);
});

test("a browser that is not paired gets nothing, a used link says what to do", async ({ page }) => {
  expect((await page.goto(`${phone}/`))!.status()).toBe(401);
  await expect(page.locator("body")).toContainText("geam phone --pair");
  expect((await page.goto(`${phone}/r/aaaaaaaaaaaa/?t=e2e`))!.status()).toBe(401);
  await page.goto(`${phone}/pair#aaaaaaaaaaaa`);
  await expect(page.locator("#say")).toContainText("geam phone --pair");
  expect((await page.goto(`http://192.0.2.2:${base + 3}/`))!.status()).toBe(403);
});
