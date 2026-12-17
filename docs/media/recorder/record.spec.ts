// Records the README's page-only gifs on the demo repo (demo-repo.sh), in a real browser.
// Run: sh docs/media/recorder/record.sh [name]   (Docker only; it writes docs/media/<name>.gif)
//
// Each shot() is one gif. Frames come from Chromium's own screencast (crisper than a video), each with its
// time, and ffmpeg turns them into a gif. A drawn cursor and a key caption stand in for the real ones, which
// a headless browser does not show. Every shot starts from a clean review: no comments (so the first one is T1),
// nothing Viewed, the demo repo's files as demo-repo.sh made them. Claude is played by claude() below: its edits
// are written to the demo repo, its status and answers sent by the routes the hooks and `geam reply` use.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";

const token = "demo";
const H = { headers: { "x-geam-token": token } };
const REPO = "/work/shop";
const OUT = "/out";
const MAX_BYTES = 2 * 1024 * 1024;

test.use({ bypassCSP: true }); // the drawn cursor and caption are page elements the page's own policy would refuse

/** The drawn cursor (an arrow with a ring on press) and the key caption at the bottom. */
function overlay() {
  addEventListener("DOMContentLoaded", () => {
    const ns = "http://www.w3.org/2000/svg";
    const cursor = document.createElement("div");
    Object.assign(cursor.style, { position: "fixed", left: "0", top: "0", zIndex: "2147483647", pointerEvents: "none", transform: "translate(-100px,-100px)" });
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "22");
    svg.setAttribute("viewBox", "0 0 22 22");
    const arrow = document.createElementNS(ns, "path");
    arrow.setAttribute("d", "M2 1 L2 17 L6.5 13 L9.5 20 L12.5 18.7 L9.6 12 L15.5 12 Z");
    arrow.setAttribute("fill", "#fff");
    arrow.setAttribute("stroke", "#000");
    arrow.setAttribute("stroke-width", "1.3");
    svg.appendChild(arrow);
    const ring = document.createElement("div");
    Object.assign(ring.style, { position: "absolute", left: "-9px", top: "-9px", width: "20px", height: "20px", borderRadius: "50%", border: "2px solid #f0b429", opacity: "0", transition: "opacity .15s" });
    cursor.append(ring, svg);
    document.body.appendChild(cursor);
    addEventListener("mousemove", (e) => (cursor.style.transform = `translate(${e.clientX}px,${e.clientY}px)`), true);
    addEventListener("mousedown", () => (ring.style.opacity = "1"), true);
    addEventListener("mouseup", () => setTimeout(() => (ring.style.opacity = "0"), 200), true);

    const cap = document.createElement("div");
    Object.assign(cap.style, {
      position: "fixed", left: "50%", bottom: "22px", transform: "translateX(-50%)", zIndex: "2147483646", pointerEvents: "none",
      font: "600 17px Inter, system-ui, sans-serif", color: "#fff", background: "rgba(20,22,30,.88)", border: "1px solid #555",
      borderRadius: "8px", padding: "7px 14px", opacity: "0", transition: "opacity .2s",
    });
    document.body.appendChild(cap);
    (window as any).__caption = (text: string) => {
      if (text) cap.textContent = text; // the old words stay while it fades
      cap.style.opacity = text ? "1" : "0";
    };
  });
}

async function caption(page: Page, text: string, ms = 900) {
  await page.evaluate((t) => (window as any).__caption(t), text);
  await page.waitForTimeout(ms);
}

/** Chromium's screencast, frame by frame with times, into a gif at /out/<name>.gif. */
async function recorder(page: Page, name: string) {
  const dir = `/tmp/frames/${name}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  cdp.on("Page.screencastFrame", async (f) => {
    const file = `${dir}/${String(frames.length).padStart(5, "0")}.png`;
    frames.push({ file, at: f.metadata.timestamp ?? Date.now() / 1000 });
    writeFileSync(file, Buffer.from(f.data, "base64"));
    await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  return {
    start: () => cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 }),
    async finish(holdSeconds = 2) {
      await page.waitForTimeout(300);
      await cdp.send("Page.stopScreencast");
      expect(frames.length).toBeGreaterThan(5);
      // the concat demuxer: every frame for as long as it was on screen; the last one held, and listed twice
      const lines = frames.flatMap((f, i) => [`file '${f.file}'`, `duration ${((frames[i + 1]?.at ?? f.at + holdSeconds) - f.at).toFixed(3)}`]);
      lines.push(`file '${frames[frames.length - 1].file}'`);
      writeFileSync(`${dir}/list.txt`, lines.join("\n") + "\n");
      const gif = `${OUT}/${name}.gif`;
      const encode = (fps: number, colors: number) =>
        execFileSync("ffmpeg", [
          "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", `${dir}/list.txt`,
          "-vf", `fps=${fps},split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
          "-loop", "0", gif,
        ]);
      encode(12, 160);
      if (statSync(gif).size >= MAX_BYTES) encode(8, 96); // a long shot: fewer frames and colours
      const size = statSync(gif).size;
      console.log(`${name}.gif: ${(size / 1024).toFixed(0)} KiB, ${frames.length} frames`);
      expect(size).toBeLessThan(MAX_BYTES);
    },
  };
}

const FILES = ["shop/cart.py", "shop/coupons.py", "tests/test_cart.py"];
const asMade = new Map<string, string>();
/** What an earlier shot did to the review, undone. */
async function cleanReview(request: APIRequestContext) {
  for (const f of FILES) {
    if (!asMade.has(f)) asMade.set(f, readFileSync(`${REPO}/${f}`, "utf8"));
    writeFileSync(`${REPO}/${f}`, asMade.get(f)!);
    await request.post("/api/viewed", { ...H, data: { path: f, viewed: false } });
  }
  for (const t of (await (await request.get("/api/threads", H)).json()).threads) await request.post(`/api/threads/${t.id}/delete`, { ...H, data: {} });
}
test.beforeAll(async ({ request }) => {
  await cleanReview(request);
  // basedpyright takes a moment to start: ask it once before any shot
  await expect
    .poll(async () => JSON.stringify(await (await request.post("/api/definition", { ...H, data: { path: "shop/cart.py", line: 36, column: 21 } })).json()), { timeout: 60_000 })
    .toContain("coupons.py");
});
test.afterEach(async ({ request }) => cleanReview(request));

/** Claude's part: what its tools, the plugin's hooks and `geam reply` would do. */
function claude(request: APIRequestContext) {
  const post = async (route: string, data: object) => expect((await request.post(route, { ...H, data })).ok()).toBe(true);
  return {
    status: (text: string) => post("/internal/status", { text }),
    working: (id: string) => post("/internal/status", { working: [id] }),
    edit(path: string, from: string, to: string) {
      const text = readFileSync(`${REPO}/${path}`, "utf8");
      expect(text).toContain(from);
      writeFileSync(`${REPO}/${path}`, text.replace(from, to));
    },
    async reply(id: string, text: string) {
      await post("/internal/reply", { id, text });
      await post("/internal/status", { done: true, ids: [id] });
    },
  };
}

type Ctx = { page: Page; request: APIRequestContext; rec: Awaited<ReturnType<typeof recorder>> };
/** One gif: what runs before rec.start() is not in it. */
function shot(name: string, body: (c: Ctx) => Promise<void>) {
  test(name, async ({ page, request }) => {
    await page.addInitScript(overlay);
    const rec = await recorder(page, name);
    await body({ page, request, rec });
    await rec.finish();
  });
}

async function openReview(page: Page) {
  await page.goto(`/?t=${token}`);
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator(".view-lines").first()).toBeVisible();
  await page.mouse.move(600, 340);
}

/** Screen point of a 1-based line/column in the editor shown (the diff's new side, or a new file's one column). */
async function pointAt(page: Page, line: number, column: number) {
  return page.evaluate(
    ([line, column]) => {
      const g = (window as any).geam;
      const code = g.codeEditor();
      const ed = code && code.getDomNode()?.offsetParent ? code : g.diffEditor().getModifiedEditor();
      ed.revealLineInCenterIfOutsideViewport(line);
      const p = ed.getScrolledVisiblePosition({ lineNumber: line, column });
      const r = ed.getDomNode().getBoundingClientRect();
      return { x: r.left + p.left + 2, y: r.top + p.top + p.height / 2 };
    },
    [line, column],
  );
}

async function glide(page: Page, to: { x: number; y: number }, steps = 18) {
  await page.mouse.move(to.x, to.y, { steps });
  await page.waitForTimeout(150);
}

async function openFile(page: Page, path: string) {
  const f = page.locator(`#files .file[title="${path}"]`);
  const b = (await f.boundingBox())!;
  await glide(page, { x: b.x + 40, y: b.y + b.height / 2 });
  await f.click();
  await expect(page.locator("#filename")).toHaveText(path);
  await page.waitForTimeout(700);
}

/** Scroll the diff's new side smoothly until a line stands this far down the editor. */
async function scrollTo(page: Page, line: number, top: number) {
  await page.evaluate(
    async ([line, top]) => {
      const ed = (window as any).geam.diffEditor().getModifiedEditor();
      const from = ed.getScrollTop();
      const by = ed.getTopForLineNumber(line) - top - from;
      for (let i = 1; i <= 20; i++) {
        ed.setScrollTop(from + (by * i) / 20);
        await new Promise((r) => setTimeout(r, 30));
      }
    },
    [line, top],
  );
}

/** Drag from one point in the code to another. */
async function select(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await glide(page, from, 20);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/** Open a comment on a line of the new side, type it, press a button; returns its thread and id. */
async function ask(page: Page, on: { number: number } | { line: number; from: number; to: number }, text: string, how: string) {
  if ("number" in on) {
    await clickOn(page, page.locator(".editor.modified .line-numbers", { hasText: new RegExp(`^${on.number}$`) }).first());
  } else {
    await select(page, await pointAt(page, on.line, on.from), await pointAt(page, on.line, on.to));
    await page.keyboard.press("c");
  }
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await expect(draft.locator("textarea")).toBeFocused();
  await page.keyboard.type(text, { delay: 40 });
  await page.waitForTimeout(300);
  await clickOn(page, button(draft, how));
  const thread = page.locator(".geam-thread[data-thread]", { hasText: text });
  await expect(thread).toContainText("Waiting for Claude");
  // let go of the selection, as a click elsewhere would: the page offers to comment on it again at each refresh
  await page.evaluate(() => {
    const g = (window as any).geam;
    for (const ed of [g.codeEditor(), g.diffEditor().getModifiedEditor()]) ed?.getPosition() && ed.setPosition(ed.getPosition());
  });
  return { thread, id: (await thread.getAttribute("data-thread"))! };
}

const button = (scope: import("@playwright/test").Locator, name: string) => scope.locator("button", { hasText: name });

async function clickOn(page: Page, el: import("@playwright/test").Locator) {
  const b = (await el.boundingBox())!;
  await glide(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
  await el.click();
}

shot("open-diff", async ({ page, rec }) => {
  await openReview(page);
  await rec.start();
  await page.waitForTimeout(600);
  await openFile(page, "shop/cart.py");
  await page.waitForTimeout(1200);
  const p = await pointAt(page, 36, 9);
  await glide(page, p, 25);
  await page.waitForTimeout(900);
  await clickOn(page, page.locator("#viewed"));
  await expect(page.locator("#filename")).toHaveText(/coupons\.py/);
  await page.waitForTimeout(1500);
});

shot("definition", async ({ page, rec }) => {
  await openReview(page);
  await openFile(page, "shop/cart.py");
  await rec.start();
  // line 36: `        amount = apply_coupon(amount, self.coupon)`, the name from column 18
  const p = await pointAt(page, 36, 21);
  await glide(page, p, 25);
  await page.keyboard.down("Control");
  await caption(page, "Ctrl + click", 700);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up("Control");
  await expect(page.locator("#filename")).toHaveText("shop/coupons.py");
  await page.waitForTimeout(1800);
  await caption(page, "Alt + ←", 500);
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("#filename")).toHaveText("shop/cart.py");
  await page.waitForTimeout(1000);
  await caption(page, "", 200);
});

shot("comment-selection", async ({ page, rec }) => {
  await openReview(page);
  await openFile(page, "shop/coupons.py");
  await rec.start();
  // drag over lines 15–16: the range check and its raise
  const from = await pointAt(page, 15, 5);
  const to = await pointAt(page, 16, 51);
  await select(page, from, to);
  await caption(page, "c", 600);
  await page.keyboard.press("c");
  const draft = page.locator(".geam-thread", { hasText: "New" });
  await expect(draft.locator("textarea")).toBeFocused();
  await caption(page, "", 100);
  await page.keyboard.type("A 100% coupon makes the cart free. Intended?", { delay: 40 });
  await page.waitForTimeout(400);
  await clickOn(page, button(draft, "Comment only"));
  await expect(page.locator(".geam-thread[data-thread]", { hasText: "100% coupon" })).toContainText("Not sent yet");
  await page.waitForTimeout(1500);
});

shot("thread-answer", async ({ page, request, rec }) => {
  await openReview(page);
  await openFile(page, "shop/cart.py");
  await rec.start();
  const { thread, id } = await ask(page, { number: 37 }, "Why round after the coupon, not before?", "Send to Claude");
  const c = claude(request);
  await page.waitForTimeout(400);
  await c.working(id);
  await page.waitForTimeout(1000);
  await c.status("reading money.py");
  await page.waitForTimeout(1000);
  await c.reply(
    id,
    "So it rounds once, on the final amount: `apply_coupon` returns an exact `Decimal`, and `to_cents` rounds halves up.\n\n0.35 with 10% off is 0.315, which becomes **32** cents.",
  );
  await expect(thread).not.toContainText("Waiting for Claude");
  await page.waitForTimeout(3500);
});

shot("walk-fold", async ({ page, request, rec }) => {
  // four comments over the three files, two of them answered, so there is something to walk
  const add = async (path: string, line: number, endLine: number, text: string, answer?: string) => {
    const { id } = await (await request.post("/api/threads", { ...H, data: { path, side: "new", line, endLine, text, send: Boolean(answer) } })).json();
    if (answer) await claude(request).reply(id, answer);
  };
  await add("shop/cart.py", 23, 23, "remove() drops every item with that name. Should it drop one?");
  await add("shop/cart.py", 37, 37, "Why round after the coupon, not before?", "So it rounds once, on the final amount: `apply_coupon` returns an exact `Decimal`.");
  await add("shop/coupons.py", 15, 16, "A 100% coupon makes the cart free. Intended?");
  await add("tests/test_cart.py", 16, 16, "Add a test for a 100% coupon?", "Yes: `test_free_cart` in the next commit.");

  await openReview(page);
  await openFile(page, "shop/cart.py");
  await page.locator("#filename").click();
  await rec.start();
  await page.waitForTimeout(500);
  for (let i = 0; i < 4; i++) {
    await caption(page, "t  next comment", 250);
    await page.keyboard.press("t");
    await page.waitForTimeout(1100);
  }
  await caption(page, "z  fold all", 300);
  await page.keyboard.press("z");
  await page.waitForTimeout(1300);
  await caption(page, "z  unfold all", 300);
  await page.keyboard.press("z");
  await page.waitForTimeout(1200);
  await caption(page, "", 100);
});

shot("answering", async ({ page, request, rec }) => {
  await openReview(page);
  await openFile(page, "shop/cart.py");
  await rec.start();
  const { thread, id } = await ask(page, { line: 23, from: 5, to: 41 }, "Drop only the first match, not all.", "Ask Claude to fix");
  const c = claude(request);
  await page.waitForTimeout(400);
  await c.working(id);
  // the eye goes where the cursor goes: the sparrow and the line beside it
  const b = (await page.locator("#status").boundingBox())!;
  await glide(page, { x: b.x + 40, y: b.y + b.height + 14 }, 25);
  await page.waitForTimeout(1300);
  await c.status("editing cart.py");
  await page.waitForTimeout(1600);
  c.edit("shop/cart.py", "                self.items.remove(item)\n", "                self.items.remove(item)\n                return\n");
  await expect.poll(() => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getValue())).toContain("return\n\n    def subtotal");
  await page.waitForTimeout(150);
  await c.reply(id, "Done: `remove()` now returns after the first match, so two teas lose one.");
  await expect(thread).toContainText("Done:");
  await expect(page.locator("#status")).toHaveText(`answered ${id}`);
  await page.waitForTimeout(1800);
  // down to the line Claude added, under the answer
  await scrollTo(page, 27, 580);
  await expect(page.locator(".editor.modified .view-line", { hasText: /^\s*return\s*$/ })).toBeInViewport();
  await page.waitForTimeout(1500);
});

shot("since-viewed", async ({ page, request, rec }) => {
  await openReview(page);
  await openFile(page, "shop/cart.py");
  await rec.start();
  await page.waitForTimeout(500);
  await clickOn(page, page.locator("#viewed"));
  await expect(page.locator("#filename")).toHaveText("shop/coupons.py");
  await page.waitForTimeout(900);
  await caption(page, "Claude edits cart.py…", 900);
  const c = claude(request);
  c.edit("shop/cart.py", "                self.items.remove(item)\n", "                self.items.remove(item)\n                return\n");
  c.edit("shop/cart.py", "        amount = self.subtotal()\n        amount = apply_coupon(amount, self.coupon)\n", "        amount = apply_coupon(self.subtotal(), self.coupon)\n");
  await expect(page.locator('#files .file[title^="shop/cart.py"] .since')).toBeVisible();
  await page.waitForTimeout(1200);
  await caption(page, "", 200);
  await clickOn(page, page.locator('#files .file[title^="shop/cart.py"]'));
  await expect(page.locator("#filename")).toHaveText("shop/cart.py");
  const bars = page.locator(".editor.modified .line-numbers.geam-since-line");
  await expect(bars).toHaveCount(2);
  await page.waitForTimeout(700);
  // point at each bar, from its line's number
  for (const i of [0, 1]) {
    const b = (await bars.nth(i).boundingBox())!;
    await glide(page, { x: b.x + b.width - 8, y: b.y + b.height / 2 }, 20);
    await page.waitForTimeout(900);
  }
  await page.waitForTimeout(600);
});

shot("thread-fix", async ({ page, request, rec }) => {
  await openReview(page);
  await openFile(page, "shop/coupons.py");
  await rec.start();
  // the setting is off until you turn it on
  await clickOn(page, page.locator("#settings-btn"));
  await page.waitForTimeout(500);
  await clickOn(page, page.locator("#exp-thread-fix"));
  await page.waitForTimeout(700);
  await page.keyboard.press("Escape");
  const { thread, id } = await ask(page, { line: 15, from: 5, to: 42 }, "Say what is wrong with the percentage.", "Ask Claude to fix");
  const c = claude(request);
  await page.waitForTimeout(300);
  await c.working(id);
  await page.waitForTimeout(700);
  await c.status("editing coupons.py");
  c.edit("shop/coupons.py", 'f"bad coupon {coupon.code}"', 'f"{coupon.code}: {coupon.percent_off}% is not 1 to 100"');
  await page.waitForTimeout(1200);
  await c.reply(id, "Done: the error gives the percentage and the range.");
  const fix = thread.locator(".fix");
  await expect(fix.locator("summary")).toContainText("Changed 1 file");
  await page.waitForTimeout(900);
  await clickOn(page, fix.locator("summary"));
  await expect(fix.locator(".hunk").first()).toBeVisible();
  await page.waitForTimeout(3000);
});
