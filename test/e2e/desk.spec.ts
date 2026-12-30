// The open reviews on this machine: the Reviews menu in the top bar, and the home page (`geam list`).
import { expect, test } from "@playwright/test";

const one = process.env.BASE_URL!;
const base = Number(new URL(one).port);
const two = `http://127.0.0.1:${base + 1}`;
const list = `http://127.0.0.1:${base + 4}`;
const headers = { "x-geam-token": "e2e-two" };

test("the menu lists both reviews, marks this one and the one with an answer; a click switches this window", async ({ page, request }) => {
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => ((window as any).__csp ??= []).push(`${e.violatedDirective} ${e.blockedURI}`)),
  );
  const t = await (await request.post(`${two}/api/threads`, { headers, data: { path: "pkg/util.py", side: "new", line: 1, endLine: 1, text: "why?", send: false } })).json();
  await request.post(`${two}/internal/reply`, { headers, data: { id: t.id, text: "because" } });
  try {
    await page.goto(`${one}/?t=e2e`);
    await expect(page.locator("#files .file")).toHaveCount(3);
    const menu = page.locator("#reviews");
    await expect(menu).toBeHidden();
    await page.locator("#reviews-btn").click();
    await expect(menu.locator("li")).toHaveCount(2);
    const mine = menu.locator("li.here");
    await expect(mine).toHaveCount(1);
    await expect(mine).toContainText("this window");
    const other = menu.locator("li", { hasText: "repo2" });
    await expect(other).toHaveClass(/waiting/);
    await expect(other).toContainText(/\d+ open/);
    await expect(other).toContainText("1 answered");
    await page.screenshot({ path: "/results/desk-menu.png" });
    // Esc and a click elsewhere close it
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.locator("#reviews-btn").click();
    await expect(menu.locator("li")).toHaveCount(2);
    await page.locator("#branch").click();
    await expect(menu).toBeHidden();

    await page.locator("#reviews-btn").click();
    await other.locator("a").click();
    await expect(page).toHaveURL(`${two}/?t=e2e-two`);
    await expect(page.locator("#conn")).toHaveText("live");
    expect(await page.evaluate(() => (window as any).__csp ?? [])).toEqual([]);
    // and back, by the keyboard: r opens it on the other review, Enter goes there
    await page.keyboard.press("r");
    await expect(page.locator("#reviews li.here")).toContainText("repo2");
    await expect(page.locator("#reviews li:not(.here) a")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#reviews li.here a")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${one}/?t=e2e`);
    // this review's own row only closes the menu
    await expect(page.locator("#conn")).toHaveText("live");
    await page.locator("#reviews-btn").click();
    await page.locator("#reviews li.here a").click();
    await expect(page.locator("#reviews")).toBeHidden();
    await expect(page).toHaveURL(`${one}/?t=e2e`);
    await page.keyboard.press("?");
    await expect(page.locator("#help")).toContainText("Open reviews");
  } finally {
    await request.post(`${two}/api/threads/${t.id}/delete`, { headers });
  }
});

test("the home page lists both and a click opens one; without a token there is no list", async ({ page }) => {
  for (const p of ["/", "/reviews.json", "/go/aaaaaaaaaaaa"]) expect([p, (await page.goto(list + p))!.status()]).toEqual([p, 401]);
  await page.goto(`${list}/?t=e2e-list`);
  await expect(page.locator("li")).toHaveCount(2);
  await page.screenshot({ path: "/results/desk-home.png" });
  await page.goto(list); // the cookie is enough now
  await page.locator("li a", { hasText: "repo2" }).click();
  await expect(page).toHaveURL(`${list}/r/bbbbbbbbbbbb/`);
  await expect(page.locator("#files .file")).toHaveCount(3);
});

test("another page on localhost cannot read the list with the browser's cookies", async ({ page }) => {
  await page.goto(`${one}/?t=e2e`);
  await expect(page.locator("#files .file")).toHaveCount(3);
  await page.goto(`http://127.0.0.1:${base + 2}/nothing-here`);
  expect(await page.evaluate((u) => fetch(u, { credentials: "include" }).then((r) => r.text(), () => "refused"), `${list}/reviews.json`)).toBe("refused");
});

test("a narrow window has the menu too, on screen", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await page.goto(`${one}/?t=e2e`);
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#files-btn").click();
  await page.locator("#reviews-btn").click();
  await expect(page.locator("#reviews li")).toHaveCount(2);
  const box = (await page.locator("#reviews").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(600);
  await page.locator("#reviews li:not(.here) a").click();
  await expect(page).toHaveURL(`${two}/?t=e2e-two`);
});
