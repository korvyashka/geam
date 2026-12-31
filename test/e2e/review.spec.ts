import { expect, test, type Page } from "@playwright/test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const token = "e2e";

// browser errors go to the test log, so a broken page says why
test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`CONSOLE: ${m.text()}`));
  page.on("requestfailed", (r) => console.log(`REQUEST FAILED: ${r.url()} ${r.failure()?.errorText}`));
});

async function openReview(page: Page) {
  await page.goto(`/?t=${token}`);
  await expect(page.locator("#files .file")).toHaveCount(3);
}

async function openFile(page: Page, name: string) {
  await page.locator("#files .file", { hasText: name }).click();
  await expect(page.locator("#filename")).toHaveText(new RegExp(name));
  await expect(page.locator(".editor.modified .view-lines")).toBeVisible();
}

/** Wait until the comments' boxes have their heights (measured after they are drawn): the code below them moves until then. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    const e = (window as any).geam.diffEditor().getModifiedEditor();
    for (let last = -1, same = 0; same < 20; ) {
      await new Promise(requestAnimationFrame);
      const h = e.getContentHeight();
      same = h === last ? same + 1 : 0;
      last = h;
    }
  });

/** Screen point of a 1-based line/column on the new side, from Monaco itself (tokens merge, so text search is unreliable). */
async function pointAt(page: Page, line: number, column: number) {
  return page.evaluate(
    ([line, column]) => {
      const ed = (window as any).geam.diffEditor().getModifiedEditor();
      ed.revealLine(line);
      const p = ed.getScrolledVisiblePosition({ lineNumber: line, column });
      const r = ed.getDomNode().getBoundingClientRect();
      return { x: r.left + p.left + 3, y: r.top + p.top + p.height / 2 };
    },
    [line, column],
  );
}

test("the pill says how questions reach Claude: herdr here, nothing for a review started outside a session", async ({ page }) => {
  await openReview(page);
  await expect(page.locator("#session")).toHaveText("Claude attached · herdr");
  await expect(page.locator("#session")).toHaveClass(/ok/);
  const two = `http://127.0.0.1:${Number(new URL(process.env.BASE_URL!).port) + 1}`;
  await page.goto(`${two}/?t=e2e-two`);
  await expect(page.locator("#session")).toHaveText("no Claude session");
  await expect(page.locator("#session")).toHaveClass(/bad/);
});

// Monaco marks view zones aria-hidden, so thread buttons are found by text, not by role
const button = (scope: import("@playwright/test").Locator, name: string) => scope.locator("button", { hasText: name });

/** The line-number cell of a 1-based line on the new side. */
const newLineNumber = (page: Page, n: number) =>
  page.locator(".editor.modified .line-numbers", { hasText: new RegExp(`^${n}$`) }).first();

test("shows the changed files and a GitHub-style diff", async ({ page }) => {
  await openReview(page);
  await expect(page.locator("#files")).toContainText("main.py");
  await expect(page.locator("#files .file", { hasText: "extra.py" }).locator(".st")).toHaveText("A");
  await openFile(page, "main.py");
  await expect(page.locator(".editor.modified")).toContainText("def shout(name: str) -> str:");
  await expect(page.locator(".editor.original")).toContainText('return greet("world")');
  await page.screenshot({ path: "/results/diff.png" });
});

test("a new file shows as one column, like GitHub; a changed file side by side", async ({ page }) => {
  await openReview(page);
  await page.locator("#files .file", { hasText: "extra.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/extra.py");
  await expect(page.locator(".monaco-diff-editor")).toBeHidden();
  await expect(page.locator(".geam-added-line")).toHaveCount(3);
  await expect(page.locator(".geam-removed-line")).toHaveCount(0);
  await page.screenshot({ path: "/results/new-file.png" });
  await openFile(page, "main.py");
  await expect(page.locator(".editor.original")).toBeVisible();
});

test("a question goes to the Claude pane and the answer appears under the line", async ({ page, request }) => {
  await openReview(page);
  await openFile(page, "main.py");
  await newLineNumber(page, 5).click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await expect(draft).toBeVisible();
  await draft.locator("textarea").fill("Why upper() here?");
  await button(draft, "Send to Claude").click();

  const thread = page.locator(".geam-thread[data-thread]");
  await expect(thread).toContainText("Why upper() here?");
  await expect(thread).toContainText("Waiting for Claude");

  // the thread sits right under line 5
  const lineBox = (await newLineNumber(page, 5).boundingBox())!;
  const threadBox = (await thread.boundingBox())!;
  expect(threadBox.y).toBeGreaterThanOrEqual(lineBox.y + lineBox.height - 2);
  expect(threadBox.y).toBeLessThan(lineBox.y + lineBox.height + 30);

  // the fake herdr got an agent.prompt for the session's pane
  const id = await thread.getAttribute("data-thread");
  const prompts = readFileSync("/work/prompts.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const last = prompts[prompts.length - 1];
  expect(last.method).toBe("agent.prompt");
  expect(last.params.target).toBe("w1:p1");
  expect(last.params.text).toContain(`${id} on pkg/main.py line 5`);
  expect(last.params.text).toContain("Why upper() here?");
  expect(last.params.text).toContain(`geam reply ${id}`);

  // Claude answers through geam reply; the page shows it without a reload
  const r = await request.post(`/internal/reply`, {
    headers: { "x-geam-token": token },
    data: { id, text: "So callers get **shouting**:\n\n```python\nshout('x') == 'HELLO, X'\n```" },
  });
  expect(r.ok()).toBe(true);
  await expect(thread).toContainText("Claude");
  await expect(thread.locator("strong")).toHaveText("shouting");
  await expect(thread).not.toContainText("Waiting for Claude");

  // and a follow-up continues the same thread
  await thread.locator("textarea").fill("Is that tested?");
  await thread.locator("textarea").press("Control+Enter");
  await expect(thread).toContainText("Is that tested?");
  await page.screenshot({ path: "/results/thread.png" });
});

test("the favicon is the vector app icon with PNGs behind it, all loading without the token; the top bar keeps the pixel mascot", async ({ page, browser }) => {
  await openReview(page);
  const icons = await page.locator('link[rel="icon"]').evaluateAll((ls) => ls.map((l) => ({ type: l.getAttribute("type"), href: (l as HTMLLinkElement).href })));
  expect(icons[0]).toEqual({ type: "image/svg+xml", href: expect.stringMatching(/\/icon\/geam\.svg$/) });
  expect(icons.map((i) => i.href.replace(/.*\/icon\//, ""))).toEqual(["geam.svg", "geam-16.png", "geam-32.png", "geam-192.png", "geam-512.png"]);
  // a browser fetches the favicon on its own, without the review's cookie: a fresh context has none
  const fresh = await browser.newContext();
  for (const i of icons) {
    const r = await fresh.request.get(i.href);
    expect([i.href, r.status(), r.headers()["content-type"]?.split(";")[0]]).toEqual([i.href, 200, i.type]);
  }
  await fresh.close();
  // the SVG draws (a broken one would load with no size)
  const size = await page.evaluate(async (href) => {
    const img = new Image();
    img.src = href;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, icons[0].href);
  expect(size).toEqual([64, 64]);
  await expect(page.locator("#mascot img")).toHaveAttribute("src", "/mascot/geam-32.png");
});

test("the mascot walks in the top bar while Claude is answering, and stands still otherwise", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  // Claude answers whatever earlier tests left waiting, so nothing is pending to begin with
  for (const t of (await (await request.get(`/api/threads`, H)).json()).threads) {
    const last = t.messages[t.messages.length - 1];
    if (t.status === "open" && last?.author === "you" && last.sent !== false)
      await request.post(`/internal/reply`, { ...H, data: { id: t.id, text: "answered" } });
  }
  await openReview(page);
  await openFile(page, "main.py");
  const still = page.locator("#mascot img");
  const walk = page.locator("#mascot .walk");
  const animation = () => walk.evaluate((el) => getComputedStyle(el).animationName);
  await expect(still).toBeVisible();
  await expect(walk).toBeHidden();
  // the still is the 32px drawing, drawn at its own size
  expect(await still.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.width, getComputedStyle(el).imageRendering])).toEqual([32, 32, "pixelated"]);
  const bar = async () => ({ brand: await page.locator("#top .brand").boundingBox(), branch: await page.locator("#branch").boundingBox() });
  const before = await bar();

  // a question goes to Claude: the bird picks up the glass and walks
  await newLineNumber(page, 7).click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await draft.locator("textarea").fill("Does the mascot walk?");
  await button(draft, "Send to Claude").click();
  const thread = page.locator(".geam-thread[data-thread]", { hasText: "Does the mascot walk?" });
  await expect(thread).toContainText("Waiting for Claude");
  await expect(walk).toBeVisible();
  await expect(still).toBeHidden();
  expect(await animation()).toBe("geam-walk");
  expect(await walk.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("/mascot/walk-32.png");
  await expect(page.locator("#mascot")).toHaveAttribute("title", "Claude is answering…");
  expect(await bar()).toEqual(before); // nothing in the top bar moves
  await page.locator("#top").screenshot({ path: "/results/mascot-walking.png" });

  // with reduced motion it stands still, still saying Claude is answering
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animation()).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await animation()).toBe("geam-walk");

  // the answer arrives: the walk stops
  const id = await thread.getAttribute("data-thread");
  await request.post(`/internal/reply`, { ...H, data: { id, text: "It does." } });
  await expect(thread).not.toContainText("Waiting for Claude");
  await expect(walk).toBeHidden();
  await expect(still).toBeVisible();
  await expect(page.locator("#mascot")).toHaveAttribute("title", "geam");
  expect(await bar()).toEqual(before);
  await request.post(`/api/threads/${id}/delete`, { ...H, data: {} }); // later tests count main.py's threads
});

test("Claude's status shows beside the mascot, the other waiting threads queued, and fades once done; nothing moves", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  for (const t of (await (await request.get(`/api/threads`, H)).json()).threads) {
    const last = t.messages[t.messages.length - 1];
    if (t.status === "open" && last?.author === "you" && last.sent !== false)
      await request.post(`/internal/reply`, { ...H, data: { id: t.id, text: "answered" } });
  }
  const say = async (data: unknown) => expect((await request.post(`/internal/status`, { ...H, data })).ok()).toBe(true);
  await say({ done: true, ids: [] }); // whatever an earlier test left is over
  await openReview(page);
  await openFile(page, "main.py");
  const status = page.locator("#status");
  const opacity = () => status.evaluate((el) => getComputedStyle(el).opacity);
  await expect(status).toHaveText("");
  const box = (sel: string) => page.locator(sel).boundingBox();
  const bar = async () => ({ brand: await box("#top .brand"), branch: await box("#branch"), finish: await box("#finish"), conn: await box("#conn") });
  const before = await bar();

  // two questions go to Claude; it starts on the first
  const ask = async (line: number, text: string) =>
    (await (await request.post(`/api/threads`, { ...H, data: { path: "pkg/main.py", side: "new", line, endLine: line, text } })).json()).id;
  const a = await ask(3, "Status: first?");
  const b = await ask(5, "Status: second?");
  await say({ working: [a] });
  await expect(status).toHaveText(`working on ${a}, ${b} queued`);
  await expect(page.locator("body")).toHaveClass(/claude-answering/);
  expect(await opacity()).toBe("1");
  expect(await bar()).toEqual(before);

  // a tool's phrase; a long one is cut, and the bar still does not move
  await say({ text: "editing app.ts" });
  await expect(status).toHaveText(`editing app.ts, ${b} queued`);
  await page.locator("#top").screenshot({ path: "/results/status.png" });
  await say({ text: "running " + "x".repeat(70) });
  await expect(status).toContainText("running xxx");
  expect(await status.getAttribute("title")).toContain("queued");
  expect(await bar()).toEqual(before);

  // the answer to the first comes: it is no longer queued nor worked on; the second is still queued
  await request.post(`/internal/reply`, { ...H, data: { id: a, text: "First." } });
  await say({ text: "running tests" });
  await expect(status).toHaveText(`running tests, ${b} queued`);

  // done: what Claude answered, then it fades away (the space stays)
  await request.post(`/internal/reply`, { ...H, data: { id: b, text: "Second." } });
  await say({ done: true, ids: [a, b] });
  await expect(status).toHaveText(`answered ${a}, ${b}`);
  await expect.poll(opacity, { timeout: 15_000 }).toBe("0");
  expect(await bar()).toEqual(before);

  // a new status after it brings it back
  await say({ text: "reading main.py" });
  await expect(status).toHaveText("reading main.py");
  await expect.poll(opacity).toBe("1");
  await say({ done: true, ids: [] });
  await expect(status).toHaveText("done");

  // a page opened once Claude is done shows nothing
  await page.reload();
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(status).toHaveText("");
  for (const id of [a, b]) await request.post(`/api/threads/${id}/delete`, { ...H, data: {} });
});

test("Ctrl+click jumps to the definition in another file, Alt+Left comes back", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  // line 5 is `    return greet(name).upper()`; `greet` starts at column 12
  const p = await pointAt(page, 5, 13);
  await page.mouse.move(p.x, p.y);
  await page.keyboard.down("Control");
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up("Control");
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await expect(page.locator(".editor.modified")).toContainText("def greet(name: str) -> str:");
  await page.screenshot({ path: "/results/definition.png" });
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
});

test("hover shows the signature", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const p = await pointAt(page, 5, 13);
  await page.mouse.move(p.x - 2, p.y);
  await page.mouse.move(p.x, p.y);
  const hover = page.locator(".monaco-hover:visible");
  await expect(hover).toBeVisible({ timeout: 15_000 });
  await expect(hover).toContainText(/def[\s\u00a0]+greet\(name:[\s\u00a0]*str\)/);
  await page.screenshot({ path: "/results/hover.png" });
});

test("an edit on disk refreshes the open diff by itself", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  appendFileSync("/work/repo/pkg/main.py", "\n\ndef live_edit() -> None:\n    pass\n");
  await expect(page.locator(".editor.modified")).toContainText("def live_edit()", { timeout: 10_000 });
});

test("font size: bigger by default, A+/A− change it, and it is remembered", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const size = () => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getOption(52 /* fontSize */));
  const start = await size();
  expect(start).toBeGreaterThanOrEqual(15);
  await page.locator("#font-up").click();
  await page.locator("#font-up").click();
  expect(await size()).toBe(start + 2);
  await page.reload();
  await expect(page.locator("#files .file")).toHaveCount(3);
  await openFile(page, "main.py");
  expect(await size()).toBe(start + 2);
  await page.locator("#font-down").click();
  await page.locator("#font-down").click();
  expect(await size()).toBe(start);
});

test("mouse back/forward buttons go back and forward, like in an IDE", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  const side = (button: number) =>
    page.evaluate((button) => {
      const el = document.querySelector(".editor.modified .view-lines")!;
      for (const type of ["mousedown", "mouseup"]) el.dispatchEvent(new MouseEvent(type, { button, bubbles: true, cancelable: true }));
    }, button);
  await side(3); // back
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await side(4); // forward
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  expect(page.url()).toContain("/?t="); // the window itself did not navigate
});

test("Viewed: tick it, the next unviewed file opens, the count goes up, and it survives a reload", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  await expect(page.locator("#viewcount")).toHaveText("0 / 3 viewed");
  await page.locator("#viewed").check();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await expect(page.locator("#files .file.viewed")).toHaveText(/main\.py/);
  await expect(page.locator("#viewcount")).toHaveText("1 / 3 viewed");
  await page.reload();
  await expect(page.locator("#files .file.viewed")).toHaveCount(1);
  await openFile(page, "main.py");
  await expect(page.locator("#viewed")).toBeChecked();
  await page.locator("#viewed").uncheck();
  await expect(page.locator("#viewcount")).toHaveText("0 / 3 viewed");
});

test("file tree: a folder folds, and the filter narrows the list", async ({ page }) => {
  await openReview(page);
  await page.locator("#files .dir", { hasText: "pkg" }).click();
  await expect(page.locator("#files .file:visible")).toHaveCount(0);
  await page.locator("#files .dir", { hasText: "pkg" }).click();
  await expect(page.locator("#files .file:visible")).toHaveCount(3);
  await page.locator("#filter").fill("util");
  await expect(page.locator("#files .file:visible")).toHaveCount(1);
  await expect(page.locator("#files .file:visible")).toHaveText(/util\.py/);
});

test("the filter matches as fuzzily as Ctrl+P, best match first, and clearing it brings the order back", async ({ page }) => {
  await openReview(page);
  const names = page.locator("#files .file:visible .name");
  await expect(names).toHaveText(["extra.py", "main.py", "util.py"]);
  await page.locator("#filter").fill("xtpy"); // letters of e*xt*ra.*py*, not a substring
  await expect(names).toHaveText(["extra.py"]);
  await page.locator("#filter").fill("tpy"); // both match; the shorter path scores higher, as in Ctrl+P
  await expect(names).toHaveText(["util.py", "extra.py"]);
  await page.locator("#filter").fill("");
  await expect(names).toHaveText(["extra.py", "main.py", "util.py"]);
});

test("the filter keeps each folder together: folders by their best match, each heading once", async ({ page }) => {
  mkdirSync("/work/repo/shop", { recursive: true });
  writeFileSync("/work/repo/shop/tax.py", "RATE = 0.2\n");
  writeFileSync("/work/repo/shop/total.py", "TOTAL = 0\n");
  try {
    await page.goto(`/?t=${token}`);
    await expect(page.locator("#files .file")).toHaveCount(5);
    // best first alone: tax.py, extra.py, total.py — shop, pkg, shop
    await page.locator("#filter").fill("ta");
    await expect(page.locator("#files .dir")).toHaveText([/shop$/, /pkg$/]);
    await expect(page.locator("#files .file:visible .name")).toHaveText(["tax.py", "total.py", "extra.py"]);
  } finally {
    rmSync("/work/repo/shop", { recursive: true, force: true });
  }
  await page.reload();
  await expect(page.locator("#files .file")).toHaveCount(3);
});

test("Ctrl+P opens any file of the repo, unchanged ones too", async ({ page }) => {
  await openReview(page);
  await page.keyboard.press("Control+p");
  await expect(page.locator("#palette input")).toBeFocused();
  await page.keyboard.type("cnf");
  await expect(page.locator("#palette .item").first()).toHaveText(/pkg\/config\.py/);
  await expect(page.locator("#palette .item")).toHaveCount(1); // changed files that do not match stay out
  await page.keyboard.press("Enter");
  await expect(page.locator("#palette")).toBeHidden();
  await expect(page.locator("#filename")).toHaveText(/pkg\/config\.py/);
  await expect(page.locator(".monaco-editor .view-lines:visible")).toContainText("NAME");
});

test("Ctrl+Shift+F searches the repo; a hit opens at its line", async ({ page }) => {
  await openReview(page);
  await page.keyboard.press("Control+Shift+F");
  await expect(page.locator("#search input")).toBeFocused();
  await page.keyboard.type("return greet");
  await page.keyboard.press("Enter");
  const hit = page.locator("#search .hit", { hasText: "return greet" }).first();
  await expect(hit).toBeVisible();
  await expect(page.locator("#search .group", { hasText: "pkg/main.py" })).toBeVisible();
  await hit.click();
  await expect(page.locator("#filename")).toHaveText(/pkg\/(main|util)\.py/);
  const line = await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getPosition().lineNumber);
  expect(line).toBeGreaterThan(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("#files")).toBeVisible();
});

test("Ctrl+P takes typing at once, even while the file list is still loading", async ({ page }) => {
  await page.route("**/api/ls", async (r) => {
    await new Promise((ok) => setTimeout(ok, 700));
    await r.continue();
  });
  await openReview(page);
  await page.keyboard.press("Control+p");
  await page.keyboard.type("pkg conf");
  await expect(page.locator("#palette .item").first()).toHaveText(/pkg\/config\.py/);
});

test("search lists the branch's changed files first, and shows the match even on a long line", async ({ page }) => {
  await openReview(page);
  await page.keyboard.press("Control+Shift+F");
  await page.keyboard.type("greet");
  await page.keyboard.press("Enter");
  const groups = page.locator("#search .group");
  await expect(groups.last()).toHaveText(/pkg\/config\.py/);
  await expect(groups.first()).toHaveText(/pkg\/(main|util)\.py/);
  await expect(page.locator("#search .hit mark").first()).toBeVisible();
});

test("comments kept back go to Claude together with Finish review", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const finish = page.locator("#finish");
  const before = Number((await finish.textContent())!.match(/\d+/)?.[0] ?? 0);
  await newLineNumber(page, 2).click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await draft.locator("textarea").fill("Rename shout to yell");
  await button(draft, "Comment only").click();
  const thread = page.locator(".geam-thread[data-thread]", { hasText: "Rename shout to yell" });
  await expect(thread).toContainText("Not sent yet");
  await expect(thread).not.toContainText("Waiting for Claude");
  await expect(finish).toHaveText(`Finish review (${before + 1})`);

  await finish.click();
  await page.locator("#finish-go").click();
  await expect(finish).toHaveText("Finish review");
  await expect(thread).not.toContainText("Not sent yet");
  await expect(thread).toContainText("Waiting for Claude");
  const prompts = readFileSync("/work/prompts.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const text = prompts[prompts.length - 1].params.text;
  expect(text).toContain("Review finished");
  expect(text).toContain("pkg/main.py line 2");
  expect(text).toContain("Rename shout to yell");
});

test("a thread whose line is rewritten on disk is marked Outdated", async ({ page }) => {
  await openReview(page);
  await page.locator("#files .file", { hasText: "extra.py" }).click();
  await expect(page.locator("#filename")).toHaveText("pkg/extra.py");
  await page.evaluate(() =>
    fetch("/api/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "pkg/extra.py", side: "new", line: 3, endLine: 3, text: "Is EXTRA used?", send: false }),
    }),
  );
  const thread = page.locator(".geam-thread[data-thread]", { hasText: "Is EXTRA used?" });
  await expect(thread).toBeVisible();
  await expect(thread).not.toContainText("Outdated");
  const file = "/work/repo/pkg/extra.py";
  writeFileSync(file, readFileSync(file, "utf8").replace("EXTRA = wave()", "EXTRA = wave() * 2"));
  await expect(thread).toContainText("Outdated");
});

/** A comment-only thread made through the API, as the page would. */
const makeThread = (page: Page, path: string, line: number, text: string) =>
  page.evaluate(
    ([path, line, text]) =>
      fetch("/api/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path, side: "new", line, endLine: line, text, send: false }),
      }).then((r) => r.json()),
    [path, line, text] as const,
  );

test("a half-typed reply survives a live refresh and a reload", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  await makeThread(page, "pkg/main.py", 3, "Draft keeper");
  const thread = page.locator(".geam-thread[data-thread]", { hasText: "Draft keeper" });
  await thread.locator("textarea").fill("half typed");
  appendFileSync("/work/repo/pkg/main.py", "\n# poke\n");
  await page.waitForTimeout(1500); // the refresh redraws every thread
  await expect(thread.locator("textarea")).toHaveValue("half typed");
  await expect(thread.locator("textarea")).toBeFocused();
  await page.reload();
  await openFile(page, "main.py");
  await expect(page.locator(".geam-thread[data-thread]", { hasText: "Draft keeper" }).locator("textarea")).toHaveValue("half typed");
});

test("a new comment being written survives going to another file and back", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  await newLineNumber(page, 4).click();
  await page.locator(".geam-thread", { hasText: "New" }).locator("textarea").fill("still writing");
  await openFile(page, "util.py");
  await openFile(page, "main.py");
  await expect(page.locator(".geam-thread", { hasText: "New" }).locator("textarea")).toHaveValue("still writing");
  await button(page.locator(".geam-thread", { hasText: "New" }), "Cancel").click();
  await openFile(page, "util.py");
  await openFile(page, "main.py");
  await expect(page.locator(".geam-thread", { hasText: "New" })).toHaveCount(0);
});

test("edit your own message, delete a thread", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const made = await makeThread(page, "pkg/main.py", 2, "Typo hre");
  const thread = page.locator(`.geam-thread[data-thread="${made.id}"]`);
  await button(thread, "Edit").click();
  await thread.locator(".msg textarea").fill("Typo here");
  await button(thread, "Save").click();
  const fixed = thread;
  await expect(fixed).toContainText("Typo here");
  await expect(fixed).toContainText("edited");
  page.once("dialog", (d) => d.accept());
  await button(fixed, "Delete").click();
  await expect(fixed).toHaveCount(0);
});

test("Ask Claude to fix sends a request for a change, not a question", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  await newLineNumber(page, 5).click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await draft.locator("textarea").fill("Use casefold() instead");
  await button(draft, "Ask Claude to fix").click();
  await expect(page.locator(".geam-thread[data-thread]", { hasText: "casefold" })).toBeVisible();
  const prompts = readFileSync("/work/prompts.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const text = prompts[prompts.length - 1].params.text;
  expect(text).toContain("Use casefold() instead");
  expect(text).toContain("Make this change");
});

test("Shift+F12 lists the references of a name", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const p = await pointAt(page, 1, 23); // greet in "from pkg.util import greet"
  await page.mouse.click(p.x, p.y);
  await page.keyboard.press("Shift+F12");
  const peek = page.locator(".peekview-widget");
  await expect(peek).toBeVisible();
  await expect(peek).toContainText("util.py");
});

test("themes: pick one from the menu, the code takes its colours, and it is remembered", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const editorBg = () =>
    page.locator(".editor.modified .lines-content.monaco-editor-background").evaluate((e) => getComputedStyle(e).backgroundColor);
  const bodyBg = () => page.locator("body").evaluate((e) => getComputedStyle(e).backgroundColor);
  const names = await page.locator("#theme option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  expect(names.length).toBeGreaterThanOrEqual(4);
  await page.locator("#theme").selectOption("light");
  await expect.poll(editorBg).toBe("rgb(255, 255, 255)");
  for (const name of names) {
    await page.locator("#theme").selectOption(name);
    await expect(page.locator("html")).toHaveAttribute("data-theme", name);
    // page and code share one background in every theme (the page fades over, so wait for it)
    await expect.poll(async () => (await editorBg()) === (await bodyBg())).toBe(true);
  }
  await page.locator("#theme").selectOption("paper");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "paper");
  await openFile(page, "main.py");
  await expect.poll(async () => (await editorBg()) === (await bodyBg())).toBe(true);
});

test("clicking a line number low on the screen opens a comment there, even when the editor scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 420 });
  await openReview(page);
  await openFile(page, "main.py");
  await settled(page);
  // leave the last visible line half cut off: Monaco scrolls it into view on mouse down
  await page.evaluate(() => {
    const e = (window as any).geam.diffEditor().getModifiedEditor();
    e.setScrollTop(e.getScrollTop() + 9);
  });
  // the lowest number on the screen; Monaco reuses its rows, so the last one in the page can be any of them
  const numbers = page.locator(".editor.modified .line-numbers");
  const lowest = await numbers.evaluateAll((els) => {
    const tops = els.map((e) => e.getBoundingClientRect().top);
    return tops.indexOf(Math.max(...tops));
  });
  await numbers.nth(lowest).click();
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await expect(draft).toBeVisible();
  await button(draft, "Cancel").click();
});

test("? shows the controls; Esc hides them", async ({ page }) => {
  await openReview(page);
  await page.keyboard.press("Shift+Slash");
  const help = page.locator("#help");
  await expect(help).toBeVisible();
  await expect(help).toContainText("Ctrl+P");
  await expect(help).toContainText("Next change");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await page.locator("#help-btn").click();
  await expect(help).toBeVisible();
});

test("n / p walk the changes, ] / [ the files, from the keyboard", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const p = await pointAt(page, 1, 1);
  await page.mouse.click(p.x + 40, p.y);
  const line = () => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getPosition().lineNumber);
  const start = await line();
  await page.keyboard.press("n");
  await expect.poll(line).not.toBe(start);
  await page.keyboard.press("]");
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await page.keyboard.press("[");
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  // typing in a comment box is typing, not navigation
  await newLineNumber(page, 2).click();
  const ta = page.locator(".geam-thread", { hasText: "New" }).locator("textarea");
  await ta.pressSequentially("n]");
  await expect(ta).toHaveValue("n]");
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
});

test("select code, then c (or the Comment button) opens a comment on those lines", async ({ page }) => {
  await openReview(page);
  await openFile(page, "main.py");
  const select = (a: number, b: number) =>
    page.evaluate(
      ([a, b]) => {
        const e = (window as any).geam.diffEditor().getModifiedEditor();
        e.focus();
        e.setScrollTop(e.getTopForLineNumber(b) - 60); // comments already on these lines can push the end off screen
        e.setSelection({ startLineNumber: a, startColumn: 1, endLineNumber: b, endColumn: 4 });
      },
      [a, b],
    );
  await select(2, 4);
  await page.keyboard.press("c");
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await expect(draft).toContainText("lines 2–4");
  await expect(draft.locator("textarea")).toBeFocused();
  await button(draft, "Cancel").click();

  await select(3, 5);
  const btn = page.locator("#sel-comment");
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(page.locator(".geam-thread", { hasText: "New" })).toContainText("lines 3–5");
  await expect(btn).toBeHidden();
  await button(page.locator(".geam-thread", { hasText: "New" }), "Cancel").click();

  // no selection: c comments on the cursor's line
  await page.evaluate(() => {
    const e = (window as any).geam.diffEditor().getModifiedEditor();
    e.focus();
    e.setPosition({ lineNumber: 2, column: 3 });
  });
  await expect(btn).toBeHidden();
  await page.keyboard.press("c");
  await expect(page.locator(".geam-thread", { hasText: "New" })).toContainText("line 2");
  await button(page.locator(".geam-thread", { hasText: "New" }), "Cancel").click();

  // the old side too
  await page.evaluate(() => {
    const e = (window as any).geam.diffEditor().getOriginalEditor();
    e.focus();
    e.setSelection({ startLineNumber: 4, startColumn: 1, endLineNumber: 5, endColumn: 3 });
  });
  await expect(btn).toBeVisible();
  await page.keyboard.press("c");
  await expect(page.locator(".geam-thread", { hasText: "New" })).toContainText("lines 4–5 (old side)");
});

test("a thread box fits inside its side of a narrow split view", async ({ page }) => {
  // a long changed line, so the code is wider than the pane (this runs last: it shifts main.py)
  const f = "/work/repo/pkg/main.py";
  writeFileSync(f, `# ${"a long line ".repeat(30)}\n` + readFileSync(f, "utf8"));
  await page.setViewportSize({ width: 1000, height: 700 });
  await openReview(page);
  await openFile(page, "main.py");
  await makeThread(page, "pkg/main.py", 2, "A comment long enough to fill the box from one side to the other, and then some more words");
  const box = page.locator(".geam-thread[data-thread] .box", { hasText: "long enough" });
  await expect(box).toBeVisible();
  const pane = (await page.locator(".editor.modified").boundingBox())!;
  const scrollWidth = () => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getScrollWidth());
  await expect.poll(scrollWidth).toBeGreaterThan(pane.width); // the long line is measured
  await page.waitForTimeout(300);
  const b = (await box.boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(pane.x + pane.width - 10);
});

test("python highlighting: f-strings, docstrings and prefixes do not leak into the code around them", async ({ page }) => {
  await openReview(page);
  await page.waitForFunction(() => (window as any).geam?.lang);
  const kinds = await page.evaluate(() => {
    const src = [
      "def items(shop: str) -> list[Item]:", // 0
      '    """Lines of the price list as `Item`s, in shelf order."""', // 1
      '    text = f"""', // 2
      "SELECT {cols} AS name", // 3
      '"""', // 4
      "    found = []", // 5
      "    x = rb'\\d' + F'{a!r:>{w}}' + 'it''s'", // 6
      "@dataclass", // 7
      "class Item(Base):", // 8
      "    return None  # done", // 9
    ].join("\n");
    const lang = (window as any).geam.lang("x.py");
    const lines = (window as any).monaco.editor.tokenize(src, lang);
    const rows = src.split("\n");
    // the token type at a column (0-based) of a line
    const at = (l: number, text: string, nth = 0) => {
      let col = -1;
      for (let i = 0; i <= nth; i++) col = rows[l].indexOf(text, col + 1);
      const toks = lines[l];
      let t = toks[0];
      for (const k of toks) if (k.offset <= col) t = k;
      return t.type;
    };
    return {
      def: at(0, "def"),
      fn: at(0, "items"),
      docAs: at(1, "as"),
      docIn: at(1, " in"),
      select: at(3, "SELECT"),
      cols: at(3, "cols"),
      close: at(4, '"""'),
      found: at(5, "found"),
      raw: at(6, "\\d"),
      fexpr: at(6, "a!r"),
      plain: at(6, "it"),
      deco: at(7, "dataclass"),
      cls: at(8, "Item"),
      none: at(9, "None"),
      comment: at(9, "# done"),
    };
  });
  expect(kinds.def).toMatch(/^keyword/);
  expect(kinds.fn).toMatch(/^function/);
  expect(kinds.docAs).toMatch(/^string/);
  expect(kinds.docIn).toMatch(/^string/);
  expect(kinds.select).toMatch(/^string/);
  expect(kinds.cols).not.toMatch(/^string/);
  expect(kinds.close).toMatch(/^string/);
  expect(kinds.found).not.toMatch(/^string/);
  expect(kinds.raw).toMatch(/^string/);
  expect(kinds.fexpr).not.toMatch(/^string/);
  expect(kinds.plain).toMatch(/^string/);
  expect(kinds.deco).toMatch(/^tag/);
  expect(kinds.cls).toMatch(/^type/);
  expect(kinds.none).toMatch(/^constant/);
  expect(kinds.comment).toMatch(/^comment/);
});

test("t / Shift+T walk the comments across files; the counter switches open only / all", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  // comments in two files, on both sides, and one resolved, so "open" and "all" differ
  const add = async (path: string, line: number, side = "new") =>
    (await (await request.post(`/api/threads`, { ...H, data: { path, side, line, text: `walk ${path}:${line}`, send: false } })).json()).id;
  await add("pkg/main.py", 1);
  const gone = await add("pkg/main.py", 2);
  await add("pkg/main.py", 1, "old");
  await add("pkg/util.py", 1);
  await request.post(`/api/threads/${gone}/status`, { ...H, data: { status: "resolved" } });
  let { threads } = await (await request.get(`/api/threads`, H)).json();
  ({ threads } = await (await request.get(`/api/threads`, H)).json());
  const files = (await (await request.get(`/api/files`, H)).json()).files.map((f: any) => f.path);
  const at = (p: string) => (files.includes(p) ? files.indexOf(p) : files.length);
  const order = (list: any[]) =>
    [...list]
      // files the branch changes first, in the list's order; comments on other files after them
      .sort((a, b) => at(a.path) - at(b.path) || a.path.localeCompare(b.path) || a.endLine - b.endLine || a.id.localeCompare(b.id, "en", { numeric: true }))
      .map((t) => t.id);
  const all = order(threads);
  const open = order(threads.filter((t: any) => t.status === "open"));
  expect(open.length).toBeLessThan(all.length);

  await openReview(page);
  await page.waitForFunction(() => (window as any).geam?.open);
  const counter = page.locator("#tnav-mode");
  await expect(counter).toHaveText(`${open.length} open`);
  const current = () => page.locator(".geam-thread.current").getAttribute("data-thread");

  const walk = async (n: number, key: string) => {
    const seen: string[] = [];
    for (let i = 0; i < n; i++) {
      await page.keyboard.press(key);
      await expect(page.locator(".geam-thread.current")).toBeVisible();
      await expect(page.locator(".geam-thread.current")).toBeInViewport();
      seen.push((await current())!);
    }
    return seen;
  };
  await page.locator("#files .file").first().click();
  await expect(page.locator("#filename")).toHaveText(/extra\.py/);
  expect(await walk(open.length + 1, "t")).toEqual([...open, open[0]]); // and round again
  expect(await walk(2, "Shift+T")).toEqual([open[open.length - 1], open[open.length - 2]]);

  await counter.click();
  await expect(counter).toHaveText(`${all.length} all`);
  await page.locator("#files .file").first().click();
  await expect(page.locator("#filename")).toHaveText(/extra\.py/);
  expect(await walk(all.length, "t")).toEqual(all);
  await page.locator("#tnav-prev").click();
  await expect(page.locator(".geam-thread.current")).toHaveAttribute("data-thread", all[all.length - 2]);
  await page.locator("#tnav-next").click();
  await expect(page.locator(".geam-thread.current")).toHaveAttribute("data-thread", all[all.length - 1]);
});

test("comments fold to one line: click the header, or z for all in the file; resolved ones start folded", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  const add = async (line: number, text: string) =>
    (await (await request.post(`/api/threads`, { ...H, data: { path: "pkg/util.py", side: "new", line, text, send: false } })).json()).id;
  const big = await add(1, "A long one.\n\n" + "Lots of words here. ".repeat(80));
  const done = await add(2, "Already settled");
  await request.post(`/api/threads/${done}/status`, { ...H, data: { status: "resolved" } });

  await openReview(page);
  await openFile(page, "util.py");
  const box = (id: string) => page.locator(`.geam-thread[data-thread="${id}"]`);
  const height = async (id: string) => (await box(id).locator(".box").boundingBox())!.height;

  // open comments start open, resolved ones folded
  await expect(box(big).locator(".msg").first()).toBeVisible();
  await expect(box(done).locator(".msg")).toBeHidden();
  await expect(box(done).locator(".head")).toContainText("Already settled");

  const tall = await height(big);
  await box(big).locator(".head").click();
  await expect(box(big).locator(".msg").first()).toBeHidden();
  await expect(box(big).locator(".reply")).toBeHidden();
  await expect(box(big).locator(".head")).toContainText("A long one.");
  await expect.poll(() => height(big)).toBeLessThan(60);
  expect(tall).toBeGreaterThan(200);

  // remembered
  await page.reload();
  await openFile(page, "util.py");
  await expect(box(big).locator(".msg").first()).toBeHidden();
  await box(big).locator(".head").click();
  await expect(box(big).locator(".msg").first()).toBeVisible();

  // z: fold every comment in the file, then unfold them all
  await page.locator("#filename").click();
  await page.keyboard.press("z");
  await expect(box(big)).toHaveClass(/folded/);
  await expect(box(done)).toHaveClass(/folded/);
  await page.keyboard.press("z");
  await expect(box(big)).not.toHaveClass(/folded/);
  await expect(box(done)).not.toHaveClass(/folded/);
});

test("a comment made with c still takes clicks after scrolling away and back", async ({ page }) => {
  const f = "/work/repo/pkg/extra.py";
  if (!readFileSync(f, "utf8").includes("ROW_0")) appendFileSync(f, Array.from({ length: 160 }, (_, i) => `ROW_${i} = ${i}\n`).join(""));
  const words = `help me understand these ${Date.now()}`;
  await openReview(page);
  await page.locator("#files .file", { hasText: "extra.py" }).click();
  await expect(page.locator("#filename")).toHaveText(/extra\.py/);
  await expect.poll(() => page.evaluate(() => (window as any).geam.codeEditor().getModel()?.getLineCount())).toBeGreaterThan(150);
  await page.evaluate(() => {
    const e = (window as any).geam.codeEditor();
    e.revealLineNearTop(35);
    e.focus();
    e.setSelection({ startLineNumber: 37, startColumn: 1, endLineNumber: 40, endColumn: 5 });
  });
  await page.keyboard.press("c");
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await expect(draft.locator("textarea")).toBeFocused();
  await page.keyboard.type(words);
  await button(draft, "Comment only").click();
  const box = page.locator(".geam-thread[data-thread]", { hasText: words });
  await expect(box).toBeVisible();

  // away with the wheel, and back
  const ed = (await page.locator("#editor").boundingBox())!;
  await page.mouse.move(ed.x + ed.width / 2, ed.y + ed.height / 2);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(300);
  const id = (await box.getAttribute("data-thread"))!;
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await page.waitForTimeout(300);

  const ta = box.locator(".reply textarea");
  await expect(ta).toBeInViewport();
  await ta.click();
  await expect(ta).toBeFocused();
  await page.keyboard.type("more");
  await expect(ta).toHaveValue("more");
  await box.locator("[data-edit]").first().click();
  await expect(box.locator(".msg textarea")).toBeVisible();
});

test("Send to Claude with an empty reply box sends the comment that was kept back (and Ask Claude to fix too)", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  const mk = async (line: number, text: string) =>
    (await (await request.post(`/api/threads`, { ...H, data: { path: "pkg/extra.py", side: "new", line, text, send: false } })).json()).id;
  const a = await mk(120, "is this passed as settings?");
  const b = await mk(150, "make it shorter");
  await openReview(page);
  await page.locator("#files .file", { hasText: "extra.py" }).click();
  await expect(page.locator("#filename")).toHaveText(/extra\.py/);
  const show = async (id: string) => {
    await page.evaluate((id) => (window as any).geam.showThread(id), id);
    await page.waitForTimeout(400);
  };
  await show(a);
  const last = () => {
    const prompts = readFileSync("/work/prompts.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    return prompts[prompts.length - 1].params.text as string;
  };

  const boxA = page.locator(`.geam-thread[data-thread="${a}"]`);
  await expect(boxA).toContainText("Not sent yet");
  await button(boxA, "Send to Claude").click();
  await expect(boxA).not.toContainText("Not sent yet");
  await expect(boxA).toContainText("Waiting for Claude");
  expect(last()).toContain("is this passed as settings?");
  expect(last()).toMatch(new RegExp(`\\ngeam: review [0-9a-z-]+, threads ${a}$`)); // for the hooks
  expect(last()).not.toContain("Make this change");

  await show(b);
  const boxB = page.locator(`.geam-thread[data-thread="${b}"]`);
  await button(boxB, "Ask Claude to fix").click();
  await expect(boxB).not.toContainText("Not sent yet");
  expect(last()).toContain("make it shorter");
  expect(last()).toContain("Make this change");

  // nothing kept back and nothing typed: it says what to do instead of doing nothing
  await show(a);
  await button(boxA, "Send to Claude").click();
  await expect(page.locator(".toast")).toContainText("Type a reply");
  await expect(boxA.locator(".reply textarea")).toBeFocused();
});

test("a click on a comment survives an update arriving mid-click (boxes that did not change are kept)", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  const mk = async (line: number, text: string) =>
    (await (await request.post(`/api/threads`, { ...H, data: { path: "pkg/util.py", side: "new", line, text, send: false } })).json()).id;
  const mine = await mk(3, `resolve me ${Date.now()}`);
  const other = await mk(4, `busy one ${Date.now()}`);
  await openReview(page);
  await openFile(page, "util.py");
  await page.evaluate((id) => (window as any).geam.showThread(id), mine);
  await page.waitForTimeout(400);
  const box = page.locator(`.geam-thread[data-thread="${mine}"]`);
  const resolve = box.locator('[data-act="status"]');
  await expect(resolve).toHaveText("Resolve");
  const bb = (await resolve.boundingBox())!;
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  // Claude answers another comment in this file while the button is held
  await request.post(`/internal/reply`, { ...H, data: { id: other, text: "an answer arriving" } });
  await expect(page.locator(`.geam-thread[data-thread="${other}"]`)).toContainText("an answer arriving");
  await page.mouse.up();
  await expect(box).toHaveClass(/resolved/);
});

test("Edit, then Cancel, puts the message back as it was", async ({ page, request }) => {
  const H = { headers: { "x-geam-token": token } };
  const text = `keep me ${Date.now()}`;
  const id = (await (await request.post(`/api/threads`, { ...H, data: { path: "pkg/util.py", side: "new", line: 3, text, send: false } })).json()).id;
  await openReview(page);
  await openFile(page, "util.py");
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await page.waitForTimeout(400);
  const box = page.locator(`.geam-thread[data-thread="${id}"]`);
  await box.locator("[data-edit]").first().click();
  await expect(box.locator(".msg textarea")).toBeVisible();
  await box.locator('[data-x="cancel"]').click();
  await expect(box.locator(".msg textarea")).toHaveCount(0);
  await expect(box.locator(".msg .text").first()).toHaveText(text);
});
