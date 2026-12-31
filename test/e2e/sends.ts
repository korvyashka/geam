// A send goes out once, however many times it is tapped on a slow connection. The same tests for both layouts:
// sends.spec.ts (desktop) and sends-phone.spec.ts (an iPhone's Safari).
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";

const H = { headers: { "x-geam-token": "e2e" } };
const LABELS = { send: "Send to Claude", fix: "Ask Claude to fix", note: "Comment only" };
type Act = keyof typeof LABELS;

export function sendTests(phone: boolean) {
  const deleteAll = async (request: APIRequestContext) => {
    for (const t of (await (await request.get("/api/threads", H)).json()).threads) await request.post(`/api/threads/${t.id}/delete`, { ...H, data: {} });
  };
  // review.spec leaves its comments behind, a very long one on the line used here: after a reload the draft below it
  // is off screen, where Monaco does not draw it and nothing can press its buttons
  test.beforeAll(({ request }) => deleteAll(request));
  test.beforeEach(async ({ page }) => {
    page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
    // what makes Monaco take its iOS way
    if (phone) await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "maxTouchPoints", { get: () => 5 }));
  });
  test.afterEach(({ request }) => deleteAll(request));

  const press = (l: Locator) => (phone ? l.tap() : l.click());
  const prompts = () => readFileSync("/work/prompts.jsonl", { encoding: "utf8", flag: "a+" }).split("\n").filter(Boolean).map((l) => JSON.parse(l).params.text as string);
  const promptsWith = (text: string) => prompts().filter((p) => p.includes(text)).length;
  const inThreads = async (page: Page, text: string) => {
    const { threads } = await (await page.request.get("/api/threads", H)).json();
    return threads.flatMap((t: any) => t.messages).filter((m: any) => m.text === text).length as number;
  };

  async function open(page: Page) {
    await page.goto("/?t=e2e");
    await expect(page.locator("#files .file")).toHaveCount(3);
    await expect(page.locator("#conn")).toHaveText("live");
    if (phone) await page.locator("#files-btn").tap();
    await press(page.locator("#files .file", { hasText: "util.py" }));
    await expect(page.locator("#filename")).toHaveText("pkg/util.py");
    await expect(page.locator(".editor.modified .view-lines")).toBeVisible();
  }
  async function draft(page: Page, text: string) {
    await page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().revealLineNearTop(1));
    await press(page.locator(".editor.modified .line-numbers", { hasText: /^1$/ }).first());
    const box = page.locator(".geam-thread", { hasText: "New" });
    await box.locator("textarea").fill(text);
    await page.waitForTimeout(500); // the new box has scrolled to its place
    return box;
  }
  const button = (box: Locator, act: Act) => box.locator(`[data-act="${act}"]`);
  const thread = (page: Page, text: string) => page.locator(".geam-thread[data-thread]", { hasText: text });

  /**
   * A slow connection: requests to `url` are held until `release`. "request": they have not reached the server yet;
   * "answer": the server has done them, and its answer is on the way.
   */
  async function slow(page: Page, url: RegExp, held: "request" | "answer") {
    const s = { count: 0, ids: [] as string[], release: () => {}, lose: false };
    const gate = new Promise<void>((r) => (s.release = r));
    await page.route(url, async (route: Route) => {
      if (route.request().method() !== "POST") return route.fallback();
      s.count++;
      s.ids.push(route.request().postDataJSON()?.sendId);
      const response = held === "answer" ? await route.fetch() : undefined;
      await gate;
      if (s.lose) return route.abort("connectionreset");
      return response ? route.fulfill({ response }) : route.continue();
    });
    return s;
  }
  /** Impatient: the finger comes down again where the button is, whatever the button says about it. */
  async function again(page: Page, b: Locator, times = 2) {
    for (let i = 0; i < times; i++) {
      const r = (await b.boundingBox())!;
      const at = [r.x + r.width / 2, r.y + r.height / 2] as const;
      await (phone ? page.touchscreen.tap(...at) : page.mouse.click(...at));
      await page.waitForTimeout(150);
    }
  }
  async function ctrlEnter(box: Locator) {
    await box.locator(".reply textarea").focus();
    await box.page().keyboard.press("Control+Enter");
    await box.page().waitForTimeout(150);
  }

  for (const act of ["send", "fix", "note"] as const)
    test(`a new comment, "${LABELS[act]}" tapped three times and Ctrl+Enter: one comment, sent once`, async ({ page }) => {
      const text = `once ${act} ${Date.now()}`;
      await open(page);
      const box = await draft(page, text);
      const net = await slow(page, /\/api\/threads$/, "request");
      await press(button(box, act));
      await again(page, button(box, act));
      await ctrlEnter(box);
      await expect(button(box, act)).toHaveText("Sending…");
      for (const b of ["send", "fix", "note"] as const) await expect(button(box, b)).toBeDisabled();
      expect(net.count).toBe(1);
      net.release();
      await expect(thread(page, text)).toHaveCount(1);
      await expect(box).toHaveCount(0);
      await page.waitForTimeout(300);
      expect(await inThreads(page, text)).toBe(1);
      expect(promptsWith(text)).toBe(act === "note" ? 0 : 1);
    });

  test("a reply whose answer is slow: the thread is drawn again meanwhile, and still sends once", async ({ page }) => {
    const text = `start ${Date.now()}`;
    const reply = `reply ${Date.now()}`;
    await open(page);
    await press(button(await draft(page, text), "note"));
    const box = thread(page, text);
    await box.locator(".reply textarea").fill(reply);
    await page.waitForTimeout(500);
    const net = await slow(page, /\/messages$/, "answer");
    await press(button(box, "send"));
    await expect(box.locator(".msg.you")).toHaveCount(2); // by the live connection
    await expect(button(box, "send")).toBeDisabled();
    await expect(button(box, "send")).toHaveText("Sending…");
    await again(page, button(box, "send"));
    await ctrlEnter(box);
    expect(net.count).toBe(1);
    // Claude is faster than the connection: the late answer to the send does not take its reply away
    const id = await box.getAttribute("data-thread");
    await page.request.post("/internal/reply", { ...H, data: { id, text: "quick" } });
    await expect(box.locator(".msg.claude")).toHaveCount(1);
    net.release();
    await expect(button(box, "send")).toBeEnabled();
    await expect(button(box, "send")).toHaveText("Send to Claude");
    await expect(box.locator(".reply textarea")).toHaveValue("");
    await expect(box.locator(".msg.claude")).toHaveCount(1);
    expect(await inThreads(page, reply)).toBe(1);
    expect(promptsWith(reply)).toBe(1);
  });

  test("a kept-back comment sent with an empty reply box goes once", async ({ page }) => {
    const text = `kept ${Date.now()}`;
    await open(page);
    await press(button(await draft(page, text), "note"));
    const box = thread(page, text);
    await expect(box).toContainText("Not sent yet");
    await page.waitForTimeout(500);
    const net = await slow(page, /\/send$/, "request");
    await press(button(box, "send"));
    await again(page, button(box, "send"));
    await ctrlEnter(box);
    expect(net.count).toBe(1);
    net.release();
    await expect(box).toContainText("Waiting for Claude");
    expect(promptsWith(text)).toBe(1);
  });

  const finishButton = (page: Page) => page.locator(phone ? '#touchbar [data-do="finish"]' : "#finish");
  const finishBox = (page: Page) => page.locator("#finish-box");
  const note = (page: Page) => page.locator("#finish-text");
  const go = (page: Page) => page.locator("#finish-go");
  async function openFinish(page: Page) {
    if (phone) await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await press(finishButton(page));
    await expect(note(page)).toBeFocused();
  }
  /** A comment kept back for Finish review. */
  async function keepBack(page: Page, text: string) {
    await press(button(await draft(page, text), "note"));
    await expect(thread(page, text)).toContainText("Not sent yet");
  }

  test("Finish review tapped three times finishes once", async ({ page }) => {
    const text = `finish ${Date.now()}`;
    await open(page);
    await keepBack(page, text);
    const had = promptsWith("Review finished");
    const net = await slow(page, /\/api\/finish$/, "request");
    await openFinish(page);
    await expect(page.locator("#finish-count")).toContainText("1 comment");
    await press(go(page));
    for (const b of [go(page), finishButton(page)]) {
      await expect(b).toBeDisabled();
      await expect(b).toHaveText("Sending…");
    }
    await again(page, go(page));
    await note(page).focus();
    await page.keyboard.press("Control+Enter");
    await page.waitForTimeout(150);
    expect(net.count).toBe(1);
    net.release();
    await expect(page.locator(".toast")).toHaveText("Sent 1 comment to Claude");
    await expect(finishBox(page)).toBeHidden();
    await expect(finishButton(page)).toBeEnabled();
    await expect(finishButton(page)).toHaveText("Finish review");
    expect(promptsWith("Review finished")).toBe(had + 1);
    expect(promptsWith(text)).toBe(1);
  });

  test("a message with Finish review: before the comments, line breaks kept, and gone from the box once sent", async ({ page }) => {
    const text = `with a note ${Date.now()}`;
    await open(page);
    await keepBack(page, text);
    await openFinish(page);
    await note(page).fill(`${text}: fine\n\nwhy so late?`);
    await page.screenshot({ path: `/results/finish-box-${phone ? "webkit" : "desktop"}.png` });
    await page.keyboard.press("Control+Enter");
    await expect(page.locator(".toast")).toHaveText("Sent 1 comment and your message to Claude");
    await expect(finishBox(page)).toBeHidden();
    const sent = prompts().filter((p) => p.includes(text));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`\n${text}: fine\n\nwhy so late?\n`);
    expect(sent[0].indexOf("why so late?")).toBeLessThan(sent[0].indexOf("pkg/util.py line 1"));
    await openFinish(page);
    await expect(note(page)).toHaveValue("");
  });

  test("Esc closes the Finish box and keeps the text, over a reload too; without comments the message goes alone", async ({ page }) => {
    const text = `alone ${Date.now()}`;
    await open(page);
    await openFinish(page);
    await note(page).fill(text);
    await page.keyboard.press("Escape");
    await expect(finishBox(page)).toBeHidden();
    await openFinish(page);
    await expect(note(page)).toHaveValue(text);
    await open(page);
    await openFinish(page);
    await expect(note(page)).toHaveValue(text);
    expect(promptsWith(text)).toBe(0);
    await page.keyboard.press(phone ? "Meta+Enter" : "Control+Enter");
    await expect(page.locator(".toast")).toHaveText("Sent your message to Claude");
    expect(promptsWith(text)).toBe(1);
  });

  test("the answer to Finish review is lost: trying again does not tell Claude twice, after a reload either", async ({ page }) => {
    const text = `finish lost ${Date.now()}`;
    await open(page);
    await keepBack(page, text);
    const had = promptsWith("Review finished");
    const net = await slow(page, /\/api\/finish$/, "answer");
    net.lose = true;
    net.release();
    await openFinish(page);
    await note(page).fill("my note");
    await press(go(page));
    await expect(page.locator(".toast.bad")).toBeVisible();
    await expect(thread(page, text)).not.toContainText("Not sent yet"); // by the live connection
    await expect(note(page)).toHaveValue("my note");
    await expect(go(page)).toBeEnabled();
    await open(page);
    await openFinish(page);
    await expect(note(page)).toHaveValue("my note");
    net.lose = false;
    await press(go(page));
    await expect(page.locator(".toast", { hasText: "to Claude" })).toBeVisible();
    expect(net.count).toBe(2);
    expect(net.ids[1]).toBe(net.ids[0]);
    expect(promptsWith("Review finished")).toBe(had + 1);
  });

  test("the answer to Finish review is lost and the message changed: the new one goes too", async ({ page }) => {
    const text = `note changed ${Date.now()}`;
    await open(page);
    const net = await slow(page, /\/api\/finish$/, "answer");
    net.lose = true;
    net.release();
    await openFinish(page);
    await note(page).fill(text);
    await press(go(page));
    await expect(page.locator(".toast.bad")).toBeVisible();
    await expect(go(page)).toBeEnabled();
    net.lose = false;
    await note(page).fill(`${text} and more`);
    await press(go(page));
    await expect(finishBox(page)).toBeHidden();
    expect(promptsWith(`${text} and more`)).toBe(1);
    expect(net.ids[1]).not.toBe(net.ids[0]);
  });

  test("the answer to Finish review is lost and a comment added: the comment goes, the message not again", async ({ page }) => {
    const text = `added ${Date.now()}`;
    await open(page);
    const net = await slow(page, /\/api\/finish$/, "answer");
    net.lose = true;
    net.release();
    await openFinish(page);
    await note(page).fill(`the note, ${text}`);
    await press(go(page));
    await expect(page.locator(".toast.bad")).toBeVisible();
    await page.keyboard.press("Escape");
    net.lose = false;
    await keepBack(page, text);
    await openFinish(page);
    await press(go(page));
    await expect(finishBox(page)).toBeHidden();
    expect(promptsWith(`the note, ${text}`)).toBe(1);
    expect(promptsWith(text)).toBe(2); // the note's, the comment's
  });

  test("a review that runs an older geam does not take the message: it says so, and the text stays", async ({ page }) => {
    await open(page);
    await page.route(/\/api\/finish$/, (r) => r.fulfill({ json: { count: 0, sendError: null } }));
    await openFinish(page);
    await note(page).fill("for nobody");
    await press(go(page));
    await expect(page.locator(".toast.bad")).toContainText("older geam");
    await expect(note(page)).toHaveValue("for nobody");
  });

  for (const [what, held] of [["the request", "request"], ["the answer", "answer"]] as const)
    test(`${what} is lost: the text stays, the button works again, and the retry does not double it`, async ({ page }) => {
      const text = `lost ${held} ${Date.now()}`;
      await open(page);
      const box = await draft(page, text);
      const net = await slow(page, /\/api\/threads$/, held);
      net.lose = true;
      net.release();
      await press(button(box, "send"));
      await expect(page.locator(".toast.bad")).toBeVisible();
      await expect(button(box, "send")).toBeEnabled();
      await expect(button(box, "send")).toHaveText("Send to Claude");
      await expect(box.locator("textarea")).toHaveValue(text);
      await expect(box.locator("textarea")).toBeEditable();
      net.lose = false;
      await page.waitForTimeout(300);
      await press(button(box, "send"));
      await expect(box).toHaveCount(0);
      await expect(thread(page, text)).toHaveCount(1);
      expect(net.ids[0]).toBeTruthy();
      expect(net.ids[1]).toBe(net.ids[0]);
      expect(await inThreads(page, text)).toBe(1);
      expect(promptsWith(text)).toBe(1);
    });

  test("the answer is lost and the page loaded again: the draft's retry is still the same send", async ({ page }) => {
    const text = `reloaded ${Date.now()}`;
    await open(page);
    const box = await draft(page, text);
    const net = await slow(page, /\/api\/threads$/, "answer");
    net.lose = true;
    net.release();
    await press(button(box, "send"));
    await expect(page.locator(".toast.bad")).toBeVisible();
    net.lose = false;
    await open(page);
    await expect(box.locator("textarea")).toHaveValue(text);
    await page.waitForTimeout(500);
    await press(button(box, "send"));
    await expect(box).toHaveCount(0);
    expect(await inThreads(page, text)).toBe(1);
    expect(promptsWith(text)).toBe(1);
  });

  test("the answer is lost and the text changed: that is another comment, not a repeat", async ({ page }) => {
    const text = `changed ${Date.now()}`;
    await open(page);
    const box = await draft(page, text);
    const net = await slow(page, /\/api\/threads$/, "answer");
    net.lose = true;
    net.release();
    await press(button(box, "send"));
    await expect(page.locator(".toast.bad")).toBeVisible();
    net.lose = false;
    await box.locator("textarea").fill(`${text} and more`);
    await page.waitForTimeout(300);
    await press(button(box, "send"));
    await expect(box).toHaveCount(0);
    expect(await inThreads(page, `${text} and more`)).toBe(1);
  });
}
