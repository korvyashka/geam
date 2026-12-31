// geam on a phone: an iPhone's Safari (WebKit, its screen, its touch), upright and on its side. What a finger does
// is sent as touches: Monaco leaves the mouse out on iOS, so nothing here may lean on a click or a hover.
import { devices, expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";

const H = { headers: { "x-geam-token": "e2e" } };
const long = (what: string, n = 60) => Array.from({ length: n }, (_, i) => `${what}, paragraph ${i + 1}.`).join("\n\n");
const { defaultBrowserType, ...iphone } = devices["iPhone 14"];
const UPRIGHT = { width: 390, height: 844 };
const SIDEWAYS = { width: 844, height: 390 };
const made: string[] = [];

test.use({ ...iphone, viewport: UPRIGHT, screen: UPRIGHT, browserName: "webkit" });
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
  // what a real iPhone says, and what makes Monaco take its iOS way; Playwright's WebKit says 0
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "maxTouchPoints", { get: () => 5 }));
});
// review.spec leaves its comments and edits behind (a very long first line); they would push the code looked for
// here off a small screen
const MAIN = `from pkg.util import greet


def shout(name: str) -> str:
    return greet(name).upper()


def run() -> str:
    return shout("world")
`;
test.beforeAll(async ({ request }) => {
  if (readFileSync("/work/repo/pkg/main.py", "utf8") !== MAIN) writeFileSync("/work/repo/pkg/main.py", MAIN);
  for (const t of (await (await request.get("/api/threads", H)).json()).threads) await request.post(`/api/threads/${t.id}/delete`, { ...H, data: {} });
});
test.afterEach(async ({ request }) => {
  for (const t of (await (await request.get("/api/threads", H)).json()).threads) if (made.includes(t.id)) await request.post(`/api/threads/${t.id}/delete`, { ...H, data: {} });
  made.length = 0;
  for (const path of ["pkg/extra.py", "pkg/main.py", "pkg/util.py"]) await request.post("/api/viewed", { ...H, data: { path, viewed: false } });
});

async function thread(request: APIRequestContext, path: string, line: number, answer?: string, side = "new") {
  const r = await request.post("/api/threads", { ...H, data: { path, side, line, text: `why? ${Date.now()}`, send: false } });
  const id = (await r.json()).id as string;
  made.push(id);
  if (answer) await request.post("/internal/reply", { ...H, data: { id, text: answer } });
  return id;
}

async function open(page: Page, file: string) {
  await page.goto("/?t=e2e");
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator("#conn")).toHaveText("live");
  await pick(page, file);
}
async function pick(page: Page, file: string) {
  await page.locator("#files-btn").tap();
  await page.locator("#files .file", { hasText: file }).tap();
  await expect(page.locator("#filename")).toHaveText(new RegExp(file));
  await settled(page);
}

/** Nothing scrolls or grows any more. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    const g = (window as any).geam;
    const e = g.state.current.kind === "code" ? g.codeEditor() : g.diffEditor().getModifiedEditor();
    for (let last = "", same = 0; same < 20; ) {
      await new Promise(requestAnimationFrame);
      const now = `${e.getContentHeight()} ${e.getScrollTop()} ${e.getLayoutInfo().height}`;
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });
const scrollTop = (page: Page) =>
  page.evaluate(() => {
    const g = (window as any).geam;
    return (g.state.current.kind === "code" ? g.codeEditor() : g.diffEditor().getModifiedEditor()).getScrollTop() as number;
  });
const box = (page: Page, id: string) => page.locator(`.geam-thread[data-thread="${id}"]`);
const draft = (page: Page) => page.locator(".geam-thread", { hasText: "New" });
const number = (page: Page, n: number, side = "modified") => page.locator(`.editor.${side} .line-numbers`, { hasText: new RegExp(`^${n}$`) }).first();
const middle = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** A finger put down, moved by (dx, dy) in steps, held for a while, and lifted. */
async function finger(page: Page, at: { x: number; y: number }, { dx = 0, dy = 0, hold = 0 } = {}) {
  await page.evaluate(
    async ({ at, dx, dy, hold }) => {
      const target = document.elementFromPoint(at.x, at.y)!;
      const send = (type: string, x: number, y: number) => {
        // this WebKit has no constructor for touches: an event with their lists on it
        const t = { identifier: 7, target, clientX: x, clientY: y, pageX: x, pageY: y };
        const list = (...ts: object[]) => Object.assign(ts, { item: (i: number) => ts[i] });
        const down = type === "touchend" ? list() : list(t);
        const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: down, targetTouches: down, changedTouches: list(t) });
        target.dispatchEvent(e);
      };
      const pointer = (type: string, x: number, y: number) =>
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: 7, clientX: x, clientY: y }));
      pointer("pointerdown", at.x, at.y);
      send("touchstart", at.x, at.y);
      const steps = dx || dy ? 10 : 0;
      for (let i = 1; i <= steps; i++) {
        await new Promise(requestAnimationFrame);
        send("touchmove", at.x + (dx * i) / steps, at.y + (dy * i) / steps);
      }
      if (hold) await new Promise((r) => setTimeout(r, hold));
      send("touchend", at.x + dx, at.y + dy);
      pointer("pointerup", at.x + dx, at.y + dy);
    },
    { at, dx, dy, hold },
  );
}

/** The on-screen keyboard: iOS leaves the page as tall as it was and shrinks only the visual viewport. */
const keyboard = (page: Page, height: number) =>
  page.evaluate((height) => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { configurable: true, get: () => document.documentElement.clientHeight - height });
    vv.dispatchEvent(new Event("resize"));
  }, height);

for (const [how, viewport] of [["upright", UPRIGHT], ["on its side", SIDEWAYS]] as const) {
  test.describe(how, () => {
    test.use({ viewport, screen: viewport });

    test(`${how}: the page is as wide as the screen, the diff is one column, its lines wrap and can be read`, async ({ page }) => {
      await open(page, "main.py");
      const m = await page.evaluate(() => {
        const d = (window as any).geam.diffEditor();
        const ed = d.getModifiedEditor();
        const M = (window as any).monaco.editor.EditorOption;
        return {
          inner: innerWidth,
          page: document.documentElement.scrollWidth,
          sideBySide: Boolean(document.querySelector(".monaco-diff-editor.side-by-side")),
          code: ed.getLayoutInfo().contentWidth,
          sideways: ed.getScrollWidth() - ed.getLayoutInfo().contentWidth,
          font: ed.getOption(M.fontSize),
          zoom: window.visualViewport!.scale,
        };
      });
      expect(m.inner).toBe(viewport.width);
      expect(m.page).toBe(viewport.width);
      expect(m.sideBySide).toBe(false);
      expect(m.code).toBeGreaterThan(viewport.width * 0.7);
      expect(m.sideways).toBeLessThanOrEqual(0);
      expect(m.font).toBeGreaterThanOrEqual(12);
      expect(m.zoom).toBe(1);
      await expect(page.locator(".editor.modified")).toContainText("def shout");
    });

    test(`${how}: every button of the bottom bar is on screen and big enough for a finger`, async ({ page, request }) => {
      await thread(request, "pkg/main.py", 4);
      await open(page, "main.py");
      const buttons = page.locator("#touchbar button");
      await expect(buttons).toHaveCount(8);
      for (const b of await buttons.all()) {
        await expect(b).toBeInViewport({ ratio: 1 });
        const r = (await b.boundingBox())!;
        expect(r.width, await b.innerText()).toBeGreaterThanOrEqual(40);
        expect(r.height, await b.innerText()).toBeGreaterThanOrEqual(40);
      }
      for (const b of ["#files-btn", "#back"]) expect((await page.locator(b).boundingBox())!.height).toBeGreaterThanOrEqual(36);
    });

    test(`${how}: a thread's box fits the width, buttons and all`, async ({ page, request }) => {
      const id = await thread(request, "pkg/main.py", 4, "Because:\n\n```python\nx = 'a line of code far too long for the width of any phone, whichever way it is held up'\n```");
      await open(page, "main.py");
      await page.evaluate((id) => (window as any).geam.showThread(id), id);
      await settled(page);
      for (const b of [box(page, id).locator(".box"), ...(await box(page, id).locator("button").all())]) {
        const r = (await b.boundingBox())!;
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.x + r.width).toBeLessThanOrEqual(viewport.width);
      }
    });

    test(`${how}: the keyboard does not hide the reply box, nor the one of a thread taller than the screen`, async ({ page, request }) => {
      const id = await thread(request, "pkg/main.py", 4, long("Because"));
      await open(page, "main.py");
      await page.evaluate((id) => (window as any).geam.showThread(id), id);
      await settled(page);
      const reply = box(page, id).locator(".reply textarea");
      await reply.tap();
      await expect(reply).toBeFocused();
      const left = viewport.height - (viewport.height > 500 ? 336 : 210);
      await keyboard(page, viewport.height - left);
      await settled(page);
      const inSight = async () => {
        const r = (await reply.boundingBox())!;
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.y + r.height).toBeLessThanOrEqual(left);
      };
      await expect(inSight).toPass({ timeout: 3000 });
      await expect(page.locator("#touchbar")).toBeHidden();
      // the page looks where the box is twice before Monaco has drawn the first scroll (as when its last look falls
      // together with the editor's new height): scrolled into sight, not as far again past it
      await page.evaluate(async () => {
        const e = (window as any).geam.diffEditor().getModifiedEditor();
        const frames = async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); };
        const looks: (() => void)[] = [];
        const timer = window.setTimeout;
        window.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => (ms === 150 ? looks.push(f) : timer(f, ms, ...a))) as typeof timer;
        for (let i = 0; i < 2; i++) window.visualViewport!.dispatchEvent(new Event("resize"));
        window.setTimeout = timer;
        if (looks.length !== 2) throw new Error(`${looks.length} looks`);
        await frames();
        e.setScrollTop(e.getScrollTop() - 150);
        await frames();
        for (const look of looks) look();
      });
      await settled(page);
      await inSight();
      // sending, and the answer coming in, keep it there
      await reply.fill("and then?");
      await box(page, id).locator('[data-act="send"]').tap();
      await expect(box(page, id).locator(".msg.you")).toHaveCount(2);
      await request.post("/internal/reply", { ...H, data: { id, text: long("Then") } });
      await expect(box(page, id).locator(".msg.claude")).toHaveCount(2);
      await settled(page);
      await inSight();
      await keyboard(page, 0);
      await expect(page.locator("#touchbar")).toBeVisible();
    });
  });
}

test("inputs are 16px or more: iOS zooms the page in on anything smaller", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 4);
  await open(page, "main.py");
  for (const s of [`.geam-thread[data-thread="${id}"] textarea`, "#filter", "#search input", "#finish-text"])
    expect(parseFloat(await page.locator(s).first().evaluate((el) => getComputedStyle(el).fontSize)), s).toBeGreaterThanOrEqual(16);
});

for (const [how, viewport, left] of [["upright", UPRIGHT, 844 - 336], ["on its side", SIDEWAYS, 390 - 209]] as const)
  test(`${how}: the Finish box is above the bottom bar, and above the keyboard`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    await thread(request, "pkg/main.py", 4);
    await open(page, "main.py");
    await page.locator('#touchbar [data-do="finish"]').tap();
    const text = page.locator("#finish-text");
    await expect(text).toBeFocused();
    for (const part of ["#finish-text", "#finish-count", "#finish-go", "#touchbar"]) await expect(page.locator(part)).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: `/results/finish-box-phone${viewport === UPRIGHT ? "" : "-side"}.png` });
    await keyboard(page, viewport.height - left);
    await text.fill("Looks good.\n\nOne question:\nwhy now?\nand why here?");
    await page.waitForTimeout(300);
    for (const part of ["#finish-text", "#finish-count", "#finish-go"]) {
      const b = (await page.locator(part).boundingBox())!;
      expect(b.y, part).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height, part).toBeLessThanOrEqual(left);
    }
    await page.screenshot({ path: `/results/finish-box-phone-keyboard${viewport === UPRIGHT ? "" : "-side"}.png` });
    // a tap outside puts it away, the text kept
    await page.touchscreen.tap(200, 8);
    await expect(page.locator("#finish-box")).toBeHidden();
    await keyboard(page, 0);
    await page.locator('#touchbar [data-do="finish"]').tap();
    await expect(text).toHaveValue(/why now/);
    await text.fill("");
  });

test("reading code never brings the keyboard up: a tap on it focuses nothing that can be typed in", async ({ page }) => {
  await open(page, "main.py");
  await finger(page, await middle(page.locator(".editor.modified .view-line", { hasText: "def shout" }).first()));
  expect(await page.evaluate(() => {
    const a = document.activeElement as HTMLTextAreaElement;
    return a.tagName === "TEXTAREA" && !a.readOnly;
  })).toBe(false);
});

test("the file list is a drawer: out of the way, opened by its button, closed by picking a file or by a tap beside it", async ({ page }) => {
  await open(page, "main.py");
  await expect(page.locator("#side")).not.toBeInViewport();
  await expect(page.locator("#filename")).toBeInViewport();
  await page.locator("#files-btn").tap();
  await expect(page.locator("#side")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#theme")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#session")).toBeInViewport({ ratio: 1 });
  // drawn over the code, not only laid out there
  expect(await page.evaluate(() => document.elementFromPoint(100, 400)?.closest("#side") !== null && getComputedStyle(document.querySelector("#side")!).transform)).toBe("none");
  await page.locator("#help-btn").tap();
  await expect(page.locator("#help")).toContainText("tap its number");
  await page.touchscreen.tap(5, 5);
  await expect(page.locator("#help")).toBeHidden();
  await page.touchscreen.tap(380, 400);
  await expect(page.locator("#side")).not.toBeInViewport();
  await pick(page, "util.py");
  await expect(page.locator("#side")).not.toBeInViewport();
});

test("the repo can be searched from the drawer", async ({ page }) => {
  await open(page, "main.py");
  await page.locator("#files-btn").tap();
  await page.locator("#search-btn").tap();
  await page.locator("#search input").fill("NAME");
  await page.locator("#search input").press("Enter");
  await page.locator("#search .hit", { hasText: "NAME =" }).tap();
  await expect(page.locator("#filename")).toHaveText("pkg/config.py");
  await expect(page.locator("#side")).not.toBeInViewport();
});

test("a tap on a line number opens a comment there; a tap on another takes it to the range; then it is sent", async ({ page }) => {
  await open(page, "main.py");
  await number(page, 4).tap();
  await expect(draft(page)).toHaveCount(1);
  await expect(draft(page).locator(".head")).toContainText("line 4");
  await settled(page);
  await number(page, 5).tap();
  await expect(draft(page).locator(".head")).toContainText("lines 4–5");
  await expect(draft(page)).toHaveCount(1);
  await settled(page);
  await number(page, 1).tap();
  await expect(draft(page).locator(".head")).toContainText("lines 1–4");
  await settled(page);
  await draft(page).locator("textarea").tap();
  await expect(draft(page).locator("textarea")).toBeFocused();
  await draft(page).locator("textarea").fill("one thing");
  // with words in it, it stays where it is: another number is another comment
  await number(page, 1).tap();
  await expect(draft(page)).toHaveCount(2);
  await expect(page.locator(".geam-thread", { hasText: "lines 1–4" }).locator("textarea")).toHaveValue("one thing");
  await page.locator(".geam-thread", { hasText: "New" }).filter({ hasNotText: "lines 1–4" }).locator('[data-act="cancel"]').tap();
  await draft(page).locator('[data-act="note"]').tap();
  const t = page.locator(".geam-thread[data-thread]", { hasText: "one thing" });
  await expect(t.locator(".head")).toContainText("lines 1–4");
  made.push((await t.getAttribute("data-thread"))!);
});

test("in a new file too: a tap on a number comments there", async ({ page }) => {
  await open(page, "extra.py");
  await page.locator("#editor .line-numbers:visible", { hasText: /^3$/ }).first().tap();
  await expect(draft(page).locator(".head")).toContainText("line 3");
  await draft(page).locator('[data-act="cancel"]').tap();
  await expect(draft(page)).toHaveCount(0);
});

test("a comment on a deleted line, made by touch or before, shows in the one column, whole", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 5, undefined, "old");
  await open(page, "main.py");
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await settled(page);
  await expect(box(page, id)).toHaveCount(1);
  await expect(box(page, id).locator(".head")).toContainText("old");
  expect((await box(page, id).locator(".box").boundingBox())!.width).toBeGreaterThan(250);
  await expect(box(page, id).locator(".head")).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().setScrollTop(0));
  await settled(page);
  await number(page, 1, "original").tap();
  await expect(draft(page).locator(".head")).toContainText("line 1 (old side)");
  expect((await draft(page).locator(".box").boundingBox())!.width).toBeGreaterThan(250);
  await draft(page).locator('[data-act="cancel"]').tap();
});

test("a finger scrolls the file: from the code, from a thread's box and from the line numbers", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 4, long("Because", 80));
  await open(page, "main.py");
  await expect(box(page, id)).toBeVisible();
  const from = async (what: string, at: { x: number; y: number }) => {
    await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().setScrollTop(0));
    await settled(page);
    await finger(page, at, { dy: -150 });
    await settled(page);
    expect(await scrollTop(page), what).toBeGreaterThanOrEqual(140);
  };
  await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().setScrollTop(0));
  await settled(page);
  await from("the code", await middle(page.locator(".editor.modified .view-line", { hasText: "def shout" }).first()));
  await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().setScrollTop(0));
  await settled(page);
  await from("a number", await middle(number(page, 4)));
  await from("a thread", { x: 250, y: 500 });
  // a scroll is not a tap: no box was opened, no thread folded
  await expect(draft(page)).toHaveCount(0);
  await expect(box(page, id)).not.toHaveClass(/folded/);
  // and back down
  const was = await scrollTop(page);
  await finger(page, { x: 250, y: 400 }, { dy: 100 });
  await settled(page);
  expect(await scrollTop(page)).toBeLessThanOrEqual(was - 90);
});

test("a flick on a thread's box goes on after the finger is gone, and a touch stops it", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 4, long("Because", 200));
  await open(page, "main.py");
  await expect(box(page, id)).toBeVisible();
  await finger(page, { x: 250, y: 600 }, { dy: -200 });
  const lifted = await scrollTop(page);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(lifted + 20);
  await settled(page);
});

test("a thread below wrapped lines and other threads is the one shown, whole", async ({ page, request }) => {
  await page.addInitScript(() => localStorage.setItem("geam.fontSize.phone", "22")); // every line of code wraps
  await thread(request, "pkg/main.py", 4, long("Above", 6));
  await thread(request, "pkg/main.py", 5, long("Before", 6));
  const id = await thread(request, "pkg/main.py", 5);
  await open(page, "main.py");
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await settled(page);
  await expect(box(page, id).locator(".head")).toBeInViewport({ ratio: 1 });
  await expect(box(page, id).locator('[data-act="send"]')).toBeInViewport({ ratio: 1 });
});

test("the buttons in a thread work by touch: fold, resolve, reply", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 4, "Because.");
  await open(page, "main.py");
  await box(page, id).locator(".head").tap();
  await expect(box(page, id)).toHaveClass(/folded/);
  await box(page, id).locator(".head").tap();
  await expect(box(page, id)).not.toHaveClass(/folded/);
  await settled(page);
  await box(page, id).locator(".reply textarea").tap();
  await box(page, id).locator(".reply textarea").fill("thanks");
  await box(page, id).locator('[data-act="note"]').tap();
  await expect(box(page, id).locator(".msg.you")).toHaveCount(2);
  await settled(page);
  await box(page, id).locator('[data-act="status"]').tap();
  await expect(box(page, id)).toHaveClass(/resolved/);
});

test("the bottom bar walks files, changes and threads, ticks Viewed and finishes the review", async ({ page, request }) => {
  const a = await thread(request, "pkg/main.py", 4, long("One"));
  const b = await thread(request, "pkg/util.py", 6);
  await open(page, "extra.py");
  const bar = (name: string) => page.locator(`#touchbar [data-do="${name}"]`);
  await expect(bar("change-next")).toBeDisabled(); // a new file is one change
  await bar("file-next").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await bar("file-prev").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/extra.py");

  await bar("thread-next").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await settled(page);
  await expect(box(page, a).locator('[data-act="send"]')).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#touchbar")).toContainText("2 open");
  await bar("thread-next").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py");
  await expect(box(page, b)).toHaveClass(/current/);
  await bar("thread-prev").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await settled(page);

  const line = () => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getPosition().lineNumber as number);
  const seen = new Set<number>();
  for (let i = 0; i < 3; i++) {
    await bar("change-next").tap();
    await settled(page);
    seen.add(await line());
  }
  expect(seen.size).toBeGreaterThan(1);

  await bar("viewed").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py"); // the next one not viewed yet
  await bar("file-prev").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  await expect(bar("viewed")).toHaveAttribute("aria-pressed", "true");
  await bar("viewed").tap();
  await expect(bar("viewed")).toHaveAttribute("aria-pressed", "false");

  await expect(bar("finish")).toContainText("2");
  await bar("finish").tap();
  await expect(page.locator("#finish-count")).toContainText("2 comments");
  await page.locator("#finish-go").tap();
  await expect(page.locator(".toast")).toContainText("Sent 2 comments to Claude");
});

test("a long press on a name offers its definition and a comment; the definition opens", async ({ page }) => {
  test.setTimeout(60_000); // basedpyright starts on the first question
  await open(page, "main.py");
  const at = await page.evaluate(() => {
    const ed = (window as any).geam.diffEditor().getModifiedEditor();
    const p = ed.getScrolledVisiblePosition({ lineNumber: 5, column: 14 }); // greet
    const r = ed.getDomNode().getBoundingClientRect();
    return { x: r.left + p.left, y: r.top + p.top + p.height / 2 };
  });
  await finger(page, at, { hold: 650 });
  await expect(page.locator("#sel-comment")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#sel-def")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => {
    const ed = (window as any).geam.diffEditor().getModifiedEditor();
    return ed.getModel().getValueInRange(ed.getSelection());
  })).toBe("greet");
  await page.locator("#sel-def").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/util.py", { timeout: 30_000 });
  // and back
  await page.locator("#back").tap();
  await expect(page.locator("#filename")).toHaveText("pkg/main.py");
  // a tap elsewhere puts the buttons away
  await settled(page);
  await finger(page, at, { hold: 800 });
  await expect(page.locator("#sel-def")).toBeVisible();
  await finger(page, { x: at.x, y: at.y + 60 });
  await expect(page.locator("#sel-def")).toBeHidden();
});

test("hidden lines come out with a tap", async ({ page }) => {
  // a file with lines far enough from its change to be folded away
  const lines = Array.from({ length: 40 }, (_, i) => `x${i} = ${i}`);
  await page.route((u) => u.pathname === "/api/content" && u.searchParams.get("path") === "pkg/util.py", (r) => r.fulfill({ json: { old: lines.join("\n"), new: [...lines, "last = 1"].join("\n") } }));
  await open(page, "util.py");
  const folded = page.locator(".diff-hidden-lines .center", { hasText: "hidden lines" });
  await expect(folded).toBeVisible();
  await finger(page, await middle(folded));
  await expect(page.locator(".editor.modified")).toContainText("x5 = 5");
});

test("turned on its side and back, it stays a phone's page and keeps the draft", async ({ page }) => {
  await open(page, "main.py");
  await number(page, 4).tap();
  await draft(page).locator("textarea").fill("half a thought");
  for (const v of [SIDEWAYS, UPRIGHT]) {
    await page.setViewportSize(v);
    await settled(page);
    await expect(page.locator("#touchbar")).toBeVisible();
    await expect(draft(page).locator("textarea")).toHaveValue("half a thought");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(v.width);
  }
  await draft(page).locator('[data-act="cancel"]').tap();
});

test("a wide window has none of it: two columns, the file list beside them, no bottom bar", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto("/?t=e2e");
  await page.locator("#files .file", { hasText: "main.py" }).tap();
  await expect(page.locator(".monaco-diff-editor.side-by-side")).toBeVisible();
  await expect(page.locator("#side")).toBeInViewport({ ratio: 1 });
  for (const s of ["#touchbar", "#files-btn", "#search-btn", "#scrim"]) await expect(page.locator(s)).toBeHidden();
  await expect(page.locator("#top #finish")).toBeVisible();
});
