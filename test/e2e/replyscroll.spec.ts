// A thread taller than the window: sending a reply, or Claude's answer arriving, leaves its reply box on screen.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const H = { headers: { "x-geam-token": "e2e" } };
const long = (what: string, n = 60) => Array.from({ length: n }, (_, i) => `${what}, paragraph ${i + 1}.`).join("\n\n");
const made: string[] = [];

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`PAGE ERROR: ${e.message}`));
});
// the other specs share this server: leave no comments behind
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.post(`/api/threads/${id}/delete`, { ...H, data: {} });
});

async function thread(request: APIRequestContext, path: string, line: number, answer?: string) {
  const r = await request.post("/api/threads", { ...H, data: { path, side: "new", line, text: `why? ${Date.now()}`, send: false } });
  const id = (await r.json()).id as string;
  made.push(id);
  if (answer) await request.post("/internal/reply", { ...H, data: { id, text: answer } });
  return id;
}

async function open(page: Page, file: string) {
  await page.goto("/?t=e2e");
  await expect(page.locator("#files .file")).toHaveCount(3);
  await page.locator("#files .file", { hasText: file }).click();
  await expect(page.locator("#filename")).toHaveText(new RegExp(file));
}

/** Nothing scrolls or grows any more: the boxes have their heights. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    const g = (window as any).geam;
    const e = g.state.current.kind === "code" ? g.codeEditor() : g.diffEditor().getModifiedEditor();
    for (let last = "", same = 0; same < 20; ) {
      await new Promise(requestAnimationFrame);
      const now = `${e.getContentHeight()} ${e.getScrollTop()}`;
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });

const scrollBy = (page: Page, dy: number) =>
  page.evaluate((dy) => {
    const g = (window as any).geam;
    const e = g.state.current.kind === "code" ? g.codeEditor() : g.diffEditor().getModifiedEditor();
    e.setScrollTop(e.getScrollTop() + dy);
  }, dy);

const box = (page: Page, id: string) => page.locator(`.geam-thread[data-thread="${id}"]`);

/** Watch an element's place on screen, frame by frame, from now until the returned function is called. */
async function watch(page: Page, selector: string) {
  await page.evaluate((selector) => {
    const w = window as any;
    w.tops = [];
    w.watching = true;
    const look = () => {
      const r = document.querySelector(selector)?.getBoundingClientRect();
      // the box is being redrawn when it has no size: not a place
      w.tops.push(r && r.height ? Math.round(r.top) : null);
      if (w.watching) requestAnimationFrame(look);
    };
    look();
  }, selector);
  return () =>
    page.evaluate(() => {
      const w = window as any;
      w.watching = false;
      return w.tops as (number | null)[];
    });
}

/** It ended where it began, and was never drawn anywhere else on the way (nor missing for more than a frame or two). */
function stayed(tops: (number | null)[], slack = 3) {
  const seen = tops.filter((t): t is number => t !== null);
  const far = Math.max(...seen.map((t) => Math.abs(t - seen[0])));
  expect(far, `places on screen: ${[...new Set(tops)].join(", ")}`).toBeLessThanOrEqual(slack);
  expect(tops.at(-1)).not.toBeNull();
  expect(tops.length - seen.length).toBeLessThanOrEqual(2);
}

for (const [file, line, how] of [
  ["main.py", 4, "side by side"],
  ["extra.py", 1, "one column"],
] as const) {
  test(`a reply in a thread taller than the window keeps the reply box in place (${how})`, async ({ page, request }) => {
    const id = await thread(request, `pkg/${file}`, line, long("Because"));
    await open(page, file);
    await page.evaluate((id) => (window as any).geam.showThread(id), id);
    await settled(page);
    const reply = box(page, id).locator(".reply textarea");
    await scrollBy(page, (await reply.evaluate((el) => el.getBoundingClientRect().bottom)) - 700);
    await settled(page);
    await expect(reply).toBeInViewport({ ratio: 1 });
    await reply.click();
    await reply.fill("and then?");

    let done = await watch(page, `.geam-thread[data-thread="${id}"] .reply textarea`);
    await reply.press("Control+Enter");
    await expect(box(page, id).locator(".msg.you")).toHaveCount(2);
    await settled(page);
    stayed(await done());
    await expect(reply).toBeInViewport({ ratio: 1 });
    await expect(reply).toBeFocused();
    await expect(box(page, id).locator(".msg.you").last()).toBeInViewport();

    // the Send button, the same
    await reply.fill("one more");
    done = await watch(page, `.geam-thread[data-thread="${id}"] .reply textarea`);
    await box(page, id).locator('[data-act="send"]').click();
    await expect(box(page, id).locator(".msg.you")).toHaveCount(3);
    await settled(page);
    stayed(await done());

    // and Claude's answer, itself taller than the window
    done = await watch(page, `.geam-thread[data-thread="${id}"] .reply textarea`);
    await request.post("/internal/reply", { ...H, data: { id, text: long("Then") } });
    await expect(box(page, id).locator(".msg.claude")).toHaveCount(2);
    await settled(page);
    stayed(await done());
    await expect(reply).toBeInViewport({ ratio: 1 });
  });
}

test("reading the middle of a long answer: another comment above growing does not move it", async ({ page, request }) => {
  const above = await thread(request, "pkg/main.py", 1);
  const id = await thread(request, "pkg/main.py", 4, long("Because"));
  await open(page, "main.py");
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await settled(page);
  const middle = `.geam-thread[data-thread="${id}"] .msg.claude p:nth-of-type(30)`;
  await scrollBy(page, (await page.locator(middle).evaluate((el) => el.getBoundingClientRect().top)) - 400);
  await settled(page);
  const done = await watch(page, middle);
  await request.post("/internal/reply", { ...H, data: { id: above, text: long("Above", 20) } });
  await expect.poll(() => page.evaluate((id) => (window as any).geam.state.threads.get(id).messages.length, above)).toBe(2);
  await settled(page);
  stayed(await done());
});

test("a short thread stays under its line while it fits; an answer too long for the window leaves the reply box on screen", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 4);
  await open(page, "main.py");
  await settled(page);
  const reply = box(page, id).locator(".reply textarea");
  await reply.fill("short");
  let done = await watch(page, `.geam-thread[data-thread="${id}"] .head`);
  await reply.press("Control+Enter");
  await expect(box(page, id).locator(".msg.you")).toHaveCount(2);
  await settled(page);
  stayed(await done());
  await request.post("/internal/reply", { ...H, data: { id, text: long("Because") } });
  await expect(box(page, id).locator(".msg.claude")).toHaveCount(1);
  await settled(page);
  await expect(reply).toBeInViewport({ ratio: 1 });
});

test("a comment arriving between the code at the top and a thread below leaves the code in place", async ({ page, request }) => {
  await thread(request, "pkg/main.py", 4, long("Because"));
  await open(page, "main.py");
  await settled(page);
  const top = () => page.evaluate(() => (window as any).geam.diffEditor().getModifiedEditor().getScrollTop());
  expect(await top()).toBe(0);
  const id = await thread(request, "pkg/main.py", 2);
  await expect(box(page, id)).toBeVisible();
  await settled(page);
  expect(await top()).toBe(0);
});

/** The end of the thread — its last message's last line and the reply box with its buttons — is in the window. */
async function endInView(page: Page, id: string) {
  await expect(box(page, id).locator('[data-act="send"]')).toBeInViewport({ ratio: 1 });
  await expect(box(page, id).locator(".reply textarea")).toBeInViewport({ ratio: 1 });
  await expect(box(page, id).locator(".msg .text > :last-child").last()).toBeInViewport({ ratio: 1 });
}

test("t, Shift+T and the counter's arrows land on the end of a long thread, in this file and in another", async ({ page, request }) => {
  const a = await thread(request, "pkg/extra.py", 1, long("One"));
  const b = await thread(request, "pkg/main.py", 4, long("Two"));
  const c = await thread(request, "pkg/main.py", 5, long("Three"));
  await open(page, "extra.py");
  await settled(page);
  const lands = async (id: string) => {
    await expect(page.locator(".geam-thread.current")).toHaveAttribute("data-thread", id);
    await settled(page);
    await endInView(page, id);
  };
  await page.keyboard.press("t");
  await lands(a);
  await page.keyboard.press("t");
  await lands(b);
  await page.keyboard.press("t");
  await lands(c);
  await page.keyboard.press("Shift+T");
  await lands(b);
  await page.locator("#tnav-next").click();
  await lands(c);
  await page.locator("#tnav-prev").click();
  await lands(b);
});

test("showing a long thread shows its end; one that fits is shown whole", async ({ page, request }) => {
  const id = await thread(request, "pkg/main.py", 4, long("Because"));
  const short = await thread(request, "pkg/main.py", 8);
  await open(page, "main.py");
  await settled(page);
  await page.evaluate((id) => (window as any).geam.showThread(id), id);
  await settled(page);
  await endInView(page, id);
  await page.evaluate((id) => (window as any).geam.showThread(id), short);
  await settled(page);
  await endInView(page, short);
  await expect(box(page, short).locator(".head")).toBeInViewport({ ratio: 1 });
});

test("a file link to a line with a long thread under it shows the end of that thread", async ({ page, request }) => {
  const target = await thread(request, "pkg/main.py", 5, long("Because"));
  const from = await thread(request, "pkg/extra.py", 1, "see pkg/main.py:5");
  await open(page, "extra.py");
  await box(page, from).locator("a.filelink").click();
  await expect(page.locator("#filename")).toHaveText(/main\.py/);
  await expect(box(page, target)).toBeAttached();
  await settled(page);
  await endInView(page, target);
});
