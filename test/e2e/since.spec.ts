// "What changed since I last looked": lines changed since a file was ticked Viewed, and resolved comments whose
// code changed afterwards. Both edit pkg/util.py on disk and put it back, so the other specs see the usual repo.
import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";

const token = "e2e";
const H = { headers: { "x-geam-token": token } };
const UTIL = "/work/repo/pkg/util.py";

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
});

async function openFile(page: Page, name: string) {
  await page.locator("#files .file", { hasText: name }).click();
  await expect(page.locator("#filename")).toHaveText(new RegExp(name));
}

/** The text the page shows for the file in view (other specs leave long comments here: the end can be off screen). */
const shownText = (page: Page) => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getValue() as string);
/**
 * Scroll the new side to a line and say whether its number has the bar. The comments' boxes get their heights
 * after they are drawn, and can push the line off the screen again: so poll this, it scrolls each time.
 */
const barAt = (page: Page, line: number) =>
  page.evaluate(async (line) => {
    (window as any).geam.diffEditor().getModifiedEditor().revealLineInCenter(line);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const number = [...document.querySelectorAll(".editor.modified .line-numbers")].find((e) => e.textContent === String(line));
    return number ? (number.classList.contains("geam-since-line") ? "bar" : "no bar") : "not drawn";
  }, line);

/** The colour a CSS variable of the page resolves to, as the browser writes it (rgb(...)). */
const cssColor = (page: Page, v: string) =>
  page.evaluate((v) => {
    const d = document.createElement("div");
    d.style.color = `var(${v})`;
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  }, v);

test("a file changed since you viewed it: a bar beside each changed line, a badge in the list; quiet otherwise", async ({ page, request }) => {
  const orig = readFileSync(UTIL, "utf8");
  try {
    await page.goto(`/?t=${token}`);
    await openFile(page, "util.py");
    const bars = page.locator(".editor.modified .line-numbers.geam-since-line");
    const badge = (name: string) => page.locator("#files .file", { hasText: name }).locator(".since");
    // never viewed: nothing, even after an edit
    writeFileSync(UTIL, orig + "\n# an edit before any look\n");
    await expect.poll(() => shownText(page)).toContain("an edit before any look");
    await expect(bars).toHaveCount(0);
    await expect(page.locator("#files .since")).toHaveCount(0);

    await openFile(page, "util.py");
    await page.locator("#viewed").check();
    await expect(page.locator("#files .file.viewed")).toHaveText(/util\.py/);
    // viewed and unchanged: still nothing
    await openFile(page, "util.py");
    await expect(bars).toHaveCount(0);
    await expect(badge("util.py")).toHaveCount(0);

    // Claude edits line 2: the file says it changed since you looked, and line 2 gets the bar
    writeFileSync(UTIL, (orig + "\n# an edit before any look\n").replace('"""Say hello."""', '"""Say hello, loudly."""'));
    await expect(badge("util.py")).toBeVisible();
    await expect(badge("util.py")).toHaveAttribute("title", /changed since you viewed it/);
    await expect(page.locator("#files .since")).toHaveCount(1);
    await expect.poll(() => barAt(page, 2)).toBe("bar");
    await expect(bars).toHaveCount(1);
    await expect(bars).toHaveText("2");
    await page.screenshot({ path: "/results/since-viewed.png" });

    // its own colour, not the diff's added or removed one, in a dark and a light theme
    for (const theme of ["dusk", "light"]) {
      await page.locator("#theme").selectOption(theme);
      const since = await cssColor(page, "--since");
      await expect.poll(() => bars.evaluate((e) => getComputedStyle(e).boxShadow)).toContain(since);
      expect(since).not.toBe(await cssColor(page, "--add"));
      expect(since).not.toBe(await cssColor(page, "--del"));
      await expect.poll(() => badge("util.py").evaluate((e) => getComputedStyle(e).color)).toBe(since);
    }
    await page.locator("#theme").selectOption("dusk");

    // a file never viewed shows no bars
    await openFile(page, "main.py");
    await expect(page.locator(".editor.modified .view-lines")).toBeVisible();
    await expect(page.locator(".geam-since-line")).toHaveCount(0);

    // tick it again: a new look, the bars and the badge go
    await openFile(page, "util.py");
    await expect.poll(() => barAt(page, 2)).toBe("bar");
    await expect(bars).toHaveCount(1);
    await page.locator("#viewed").check();
    await expect(page.locator("#files .since")).toHaveCount(0);
    await openFile(page, "util.py");
    await expect.poll(() => shownText(page)).toContain("Say hello, loudly.");
    await expect.poll(() => barAt(page, 2)).toBe("no bar");
    await expect(bars).toHaveCount(0);
  } finally {
    writeFileSync(UTIL, orig);
    await request.post("/api/viewed", { ...H, data: { path: "pkg/util.py", viewed: false } });
  }
});

test("a resolved comment whose code changes afterwards unfolds and says so; Dismiss or Resolve again clears it", async ({ page, request }) => {
  const orig = readFileSync(UTIL, "utf8");
  // line 7, return "o/": a line no other spec comments on, so this box is the only one there
  const t = await (await request.post("/api/threads", { ...H, data: { path: "pkg/util.py", side: "new", line: 7, text: "Fine as it is", send: false } })).json();
  try {
    await request.post(`/api/threads/${t.id}/status`, { ...H, data: { status: "resolved" } });
    await page.goto(`/?t=${token}`);
    await openFile(page, "util.py");
    const box = page.locator(`.geam-thread[data-thread="${t.id}"]`);
    const mark = box.locator(".code-changed");
    await expect(box).toHaveClass(/folded/);
    await expect(mark).toHaveCount(0);

    // a change elsewhere in the file leaves it alone
    writeFileSync(UTIL, orig + "\n# elsewhere\n");
    await expect.poll(() => shownText(page)).toContain("# elsewhere");
    await expect(mark).toHaveCount(0);
    await expect(box).toHaveClass(/folded/);

    // the code under it changes: it unfolds and says so, and stays resolved
    writeFileSync(UTIL, orig.replace('return "o/"', 'return "\\o/"'));
    await expect(mark).toHaveText(/Code changed after you resolved this/);
    await expect(box).not.toHaveClass(/folded/);
    await page.evaluate((id) => (window as any).geam.showThread(id), t.id);
    await expect(box.locator(".msg").first()).toBeVisible();
    await expect(box.locator(".head")).toContainText("resolved");
    await page.screenshot({ path: "/results/changed-after-resolve.png" });

    // Dismiss: the mark goes, the comment stays resolved; across a reload too
    await mark.locator("button", { hasText: "Dismiss" }).click();
    await expect(mark).toHaveCount(0);
    await expect(box.locator(".head")).toContainText("resolved");
    await page.reload();
    await openFile(page, "util.py");
    await expect(box).toBeAttached();
    await expect(mark).toHaveCount(0);
    await expect(box).toHaveClass(/folded/); // settled again: back to how resolved comments start

    // changed again (while folded by hand): unfolds again; Resolve again clears it
    await page.evaluate((id) => (window as any).geam.showThread(id), t.id);
    await box.locator(".head").click();
    await expect(box).not.toHaveClass(/folded/);
    await box.locator(".head").click();
    await expect(box).toHaveClass(/folded/);
    writeFileSync(UTIL, orig.replace('return "o/"', 'return "o/ o/"'));
    await expect(mark).toHaveCount(1);
    await expect(box).not.toHaveClass(/folded/);
    await page.evaluate((id) => (window as any).geam.showThread(id), t.id);
    await box.locator("button", { hasText: "Resolve again" }).click();
    await expect(mark).toHaveCount(0);
    await expect(box.locator(".head")).toContainText("resolved");
  } finally {
    writeFileSync(UTIL, orig);
    await request.post(`/api/threads/${t.id}/delete`, { ...H, data: {} });
  }
});
