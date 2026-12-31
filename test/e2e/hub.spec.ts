// One window for all reviews on this machine (src/server/desk.ts): `geam start` turns the open window to its review,
// the reviews that are open stand in a row above the files, and one that ends leaves it.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

// a test may have left a review stopped
const tidy = async ({ request }: { request: APIRequestContext }) => {
  await request.get(`${ctl}/up`);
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

test("the message for Finish review is kept for each review", async ({ page }) => {
  await openHub(page, A);
  const note = page.locator("#finish-text");
  await page.locator("#finish").click();
  await note.fill("for the first");
  await tab(page, B).click();
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  await expect(page.locator("#conn")).toHaveText("live");
  await expect(page.locator("#finish-box")).toBeHidden();
  await page.locator("#finish").click();
  await expect(note).toHaveValue("");
  await note.fill("for the second");
  await tab(page, A).click();
  await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#finish").click();
  await expect(note).toHaveValue("for the first");
  const before = readFileSync("/work/prompts.jsonl", { encoding: "utf8", flag: "a+" }).length;
  await page.locator("#finish-go").click();
  await expect(page.locator("#finish-box")).toBeHidden();
  const sent = readFileSync("/work/prompts.jsonl", "utf8").slice(before);
  expect(sent).toContain("for the first");
  expect(sent).not.toContain("for the second");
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

const runs = (request: APIRequestContext, r: typeof A) => request.get(`${r.at}/vs/loader.js`).then(() => true, () => false);
const x = (page: Page, r: typeof A) => page.locator(`#tabs [data-close="${r.key}"]`);
/** What the page asks, each time answered by `yes`. */
const asked = (page: Page, yes: boolean) => {
  const said: string[] = [];
  page.on("dialog", (d) => (said.push(d.message()), void (yes ? d.accept() : d.dismiss())));
  return said;
};

test("× on a tab ends that review and asks nothing when nothing is open; the window turns to the next, then to an empty list", async ({ page, request }) => {
  const said = asked(page, true);
  await openHub(page, A);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await page.screenshot({ path: "/results/hub-close.png" });
  await x(page, A).click();
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  await expect(page.locator("#conn")).toHaveText("live");
  await expect.poll(() => page.evaluate(() => (window as any).geam.state.repo)).toBe("/work/repo2");
  expect(await runs(request, A)).toBe(false);
  expect(await runs(request, B)).toBe(true);
  // the row stays with one review, so that one can be closed too
  await expect(page.locator("#tabs a")).toHaveCount(1);
  await expect(page.locator("#tabs")).toBeVisible();
  await x(page, B).click();
  await expect(page.locator("#home")).toBeVisible();
  await expect(page.locator("#home")).toContainText("No review is open");
  await expect(page).toHaveURL(`${hub}/`);
  expect(await runs(request, B)).toBe(false);
  // it stays so: no banner about a review that does not answer, no error
  await page.waitForTimeout(6000);
  await expect(page.locator("#net")).toBeHidden();
  await expect(page.locator(".toast.bad")).toHaveCount(0);
  await page.screenshot({ path: "/results/hub-none.png" });
  expect(said).toEqual([]);
  expect(await samePage(page)).toBe(true);
  // the same review again: it opens in this window, live
  await request.get(`${ctl}/up`);
  expect(await geam(request, B.key)).toBe("shown");
  await expect(page.locator("#home")).toBeHidden();
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator("#conn")).toHaveText("live");
});

test("open threads and typed text are asked about: no keeps the review, yes closes it and keeps them", async ({ page, request }) => {
  const id = await comment(request, A, "pkg/util.py", 2, "why hello?");
  let yes = false;
  const said: string[] = [];
  page.on("dialog", (d) => (said.push(d.message()), void (yes ? d.accept() : d.dismiss())));
  await openHub(page, A);
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await box(page, id).locator(".reply textarea").fill("half a thought");
  await x(page, A).click();
  await expect.poll(() => said.length).toBe(1);
  expect(said[0]).toContain("1 open thread,");
  expect(said[0]).toContain("1 text typed");
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
  expect(await runs(request, A)).toBe(true);
  yes = true;
  await x(page, A).click();
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  expect(await runs(request, A)).toBe(false);
  await request.get(`${ctl}/up`);
  expect(await geam(request, A.key)).toBe("shown");
  await expect(box(page, id).locator(".reply textarea")).toHaveValue("half a thought");
});

test("a middle click closes a tab; the review shown stays, and no window opens", async ({ page, context, request }) => {
  await openHub(page, A);
  await expect(tab(page, B)).toBeVisible();
  await tab(page, B).click({ button: "middle" });
  await expect(page.locator("#tabs a")).toHaveCount(1);
  expect(await runs(request, B)).toBe(false);
  await expect(page).toHaveURL(`${hub}/r/${A.key}/`);
  await expect(page.locator("#conn")).toHaveText("live");
  expect(context.pages()).toHaveLength(1);
});

test("the Reviews menu, the list in the window and the list as a page close a review too", async ({ page, request }) => {
  const said = asked(page, true);
  await openHub(page, A);
  await page.locator("#reviews-btn").click();
  await page.screenshot({ path: "/results/hub-close-menu.png" });
  await page.locator(`#reviews [data-close="${B.key}"]`).click();
  await expect(page.locator("#reviews li")).toHaveCount(1);
  expect(await runs(request, B)).toBe(false);
  await request.get(`${ctl}/up`);
  expect(await geam(request, "")).toBe("shown");
  await expect(page.locator("#home li")).toHaveCount(2);
  await page.screenshot({ path: "/results/hub-close-list.png" });
  await page.locator(`#home [data-close="${A.key}"]`).click(); // the review behind the list
  await expect(page.locator("#home li")).toHaveCount(1);
  await page.locator("#home li a").click();
  await expect(page).toHaveURL(`${hub}/r/${B.key}/`);
  await expect(page.locator("#conn")).toHaveText("live");
  expect(said).toEqual([]);

  await request.get(`${ctl}/up`);
  await comment(request, A, "pkg/util.py", 2, "why hello?");
  await page.goto(`${hub}/`);
  await expect(page.locator("li")).toHaveCount(2);
  await page.screenshot({ path: "/results/hub-close-page.png" });
  await page.locator(`[data-close="${A.key}"]`).click();
  await expect(page.locator("li")).toHaveCount(1);
  expect(said).toEqual([expect.stringContaining("1 open thread")]);
  await page.locator(`[data-close="${B.key}"]`).click();
  await expect(page.locator("main")).toContainText("No review is open");
  expect([await runs(request, A), await runs(request, B)]).toEqual([false, false]);
});

test("a tab says the folder's name, or the one given with --name; the rest is in its tooltip", async ({ page }) => {
  const dir = readdirSync("/work").filter((d) => d.startsWith("reviews-")).sort().at(-1);
  const name = `/work/${dir}/${B.key}/name`;
  try {
    await openHub(page, A);
    await expect(tab(page, B)).toHaveText("repo2");
    await expect(tab(page, B)).toHaveAttribute("title", "/work/repo2, on feature, 0 open");
    writeFileSync(name, "Fix login\n");
    await expect(tab(page, B)).toHaveText("Fix login", { timeout: 12_000 });
    await page.locator("#reviews-btn").click();
    await expect(page.locator("#reviews li:not(.here)")).toContainText("Fix login");
  } finally {
    rmSync(name, { force: true });
  }
});

test("the header names the branch; on a detached HEAD it has no chip, nor do the lists say HEAD", async ({ page }) => {
  const head = "/work/repo2/.git/HEAD";
  const before = readFileSync(head, "utf8");
  writeFileSync(head, readFileSync("/work/repo2/.git/refs/heads/feature", "utf8"));
  try {
    await openHub(page, B);
    await expect(page.locator("#branch")).toBeHidden();
    await page.locator("#reviews-btn").click();
    await expect(page.locator("#reviews li.here")).toContainText("repo2");
    await expect(page.locator("#reviews")).not.toContainText("HEAD");
    await page.keyboard.press("Escape");
    await tab(page, A).click();
    await expect(page.locator("#branch")).toContainText("feature ←");
  } finally {
    writeFileSync(head, before);
  }
});
