// One window for all reviews on this machine (src/server/desk.ts): `geam start` turns the open window to its review,
// the reviews that are open stand in a row above the files, and one that ends leaves it.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { A, B, box, clean, code, comment, NO_NET, reply } from "./offline";

const base = Number(new URL(process.env.BASE_URL!).port);
const hub = `http://127.0.0.1:${base + 4}`;
const ctl = `http://127.0.0.1:${base + 2}`;
/** What bin/geam does. */
const geam = async (request: APIRequestContext, key: string) =>
  (await request.post(`${hub}/open`, { headers: { "x-geam-token": "e2e-list" }, data: key })).text();
const tab = (page: Page, r: typeof A) => page.locator(`#tabs a[href="/r/${r.key}/"]`);
const samePage = (page: Page) => page.evaluate(() => (window as any).samePage === true);

async function openHub(page: Page, r: typeof A) {
  await page.goto(`${hub}/?t=e2e-list&open=${r.key}`);
  await expect(page).toHaveURL(`${hub}/r/${r.key}/`); // the token is not in the address
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator("#conn")).toHaveText("live");
  await expect(tab(page, r)).toHaveAttribute("aria-current", "page");
  await page.evaluate(() => ((window as any).samePage = true));
}

// a test that failed may have left the second review stopped
const tidy = async ({ request }: { request: APIRequestContext }) => {
  await request.get(`${B.at}/vs/loader.js`).catch(() => request.get(`${ctl}/restart?downMs=0`));
  await clean(request);
};
test.beforeEach(tidy);
test.afterEach(tidy);

test("geam start turns the open window to the new review, without loading the page; what was typed is there on the way back", async ({ page, request }) => {
  const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => ((window as any).__csp ??= []).push(`${e.violatedDirective} ${e.blockedURI}`)),
  );
  await openHub(page, A);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await box(page, id).locator(".reply textarea").fill("half a thought");
  expect(await geam(request, B.key)).toBe("shown");
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  await expect(page.locator("#conn")).toHaveText("live");
  await expect.poll(() => page.evaluate(() => (window as any).geam.state.repo)).toBe("/work/repo2");
  await expect(tab(page, B)).toHaveAttribute("aria-current", "page");
  // the review it shows already: nothing changes
  expect(await geam(request, B.key)).toBe("shown");
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  await page.screenshot({ path: "/results/hub.png" });
  await tab(page, A).click();
  await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await expect(box(page, id).locator(".reply textarea")).toHaveValue("half a thought");
  expect(await samePage(page)).toBe(true);
  expect(await page.evaluate(() => (window as any).__csp ?? [])).toEqual([]);
});

test("an answer in another review marks it in the row and in the window's title", async ({ page, request }) => {
  const id = await comment(request, B, "pkg/util.py", 1, "and here?");
  await openHub(page, A);
  await expect(page).toHaveTitle("geam reviews");
  await expect(tab(page, B)).not.toHaveClass(/waiting/);
  await reply(request, B, id, "because");
  await expect(tab(page, B)).toHaveClass(/waiting/, { timeout: 12_000 });
  await expect(page).toHaveTitle("(1) geam reviews");
  await page.screenshot({ path: "/results/hub-waiting.png" });
  await tab(page, B).click();
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(box(page, id)).toContainText("because");
});

test("a review that ends leaves the row and the open menu; the window showing it still turns to another", async ({ page, request }) => {
  await openHub(page, B);
  await expect(page.locator("#tabs a")).toHaveCount(2);
  await page.locator("#reviews-btn").click();
  await expect(page.locator("#reviews li")).toHaveCount(2);
  await request.get(`${ctl}/stop`);
  await expect(page.locator("#tabs a")).toHaveCount(1, { timeout: 12_000 });
  await expect(page.locator("#reviews li")).toHaveCount(1);
  await expect(page.locator("#net")).toContainText("This review does not answer");
  expect(await geam(request, B.key)).toBe("gone");
  expect(await geam(request, A.key)).toBe("shown");
  await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
  await expect(page.locator("#net")).toBeHidden();
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  expect(await code(page)).toContain("def wave()");
  expect(await samePage(page)).toBe(true);
  await request.get(`${ctl}/restart?downMs=0`);
  await expect(page.locator("#tabs a")).toHaveCount(2, { timeout: 12_000 });
});

test("reviews on another version of geam: the window turns to them and back without loading the page", async ({ page, request }) => {
  await request.get(`${ctl}/restart?downMs=100&build=older`);
  await openHub(page, A);
  let loads = 0;
  page.on("load", () => loads++);
  expect(await geam(request, B.key)).toBe("shown");
  await expect(page.locator("#conn")).toHaveText("live");
  await expect.poll(() => page.evaluate(() => (window as any).geam.state.repo)).toBe("/work/repo2");
  await tab(page, A).click();
  await expect.poll(() => page.evaluate(() => (window as any).geam.state.repo)).toBe("/work/repo");
  await page.waitForTimeout(1500);
  expect(loads).toBe(0);
});

test("geam list turns the window to the list, geam start from there to a review; a review that is gone is no dead end", async ({ page, request }) => {
  await openHub(page, A);
  expect(await geam(request, "")).toBe("shown");
  await expect(page.locator("#home li")).toHaveCount(2);
  await expect(page).toHaveURL(`${hub}/`);
  expect(await geam(request, B.key)).toBe("shown");
  await expect(page.locator("#home")).toBeHidden();
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  // the list and the "not open any more" page as the server draws them
  for (const at of [`${hub}/`, `${hub}/r/dddddddddddd/`]) {
    await page.goto(at);
    await expect(page).toHaveTitle(/geam reviews$/);
    await expect.poll(() => geam(request, A.key)).toBe("shown");
    await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
    await expect(page.locator("#conn")).toHaveText("live");
  }
});

test("Alt+← goes back in the review, never out of it", async ({ page }) => {
  await openHub(page, A);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await page.locator("#files .file", { hasText: "main.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await page.locator("#branch").click();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
  await expect(page.locator("#home")).toBeHidden();
});

test("cut off from geam: both reviews can be read, and the row turns between them", async ({ page, context }) => {
  await openHub(page, A);
  await expect.poll(() => page.evaluate(() => (window as any).geam?.kept() ?? []), { timeout: 20_000 }).toEqual(expect.arrayContaining([A.key, B.key]));
  await context.setOffline(true);
  await expect(page.locator("#net")).toHaveText(NO_NET);
  await tab(page, B).click();
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  expect(await code(page)).toContain("def wave()");
  await context.setOffline(false);
  await expect(page.locator("#net")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#conn")).toHaveText("live");
});

test("a narrow window: the row is left out, the drawer's Reviews has them", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await openHub(page, A);
  await expect(page.locator("#tabs")).toBeHidden();
  await page.locator("#files-btn").click();
  await page.locator("#reviews-btn").click();
  await expect(page.locator("#reviews li")).toHaveCount(2);
});
