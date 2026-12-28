// The page as a phone gets it: over HTTPS at the machine's tailnet name (serve.ts stands in for tailscale serve).
import { expect, test } from "@playwright/test";

const port = Number(new URL(process.env.BASE_URL!).port) + 3;
const phone = `https://box.example.ts.net:${port}`;

test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ["--host-resolver-rules=MAP *.example.ts.net 127.0.0.1"] },
});

test("the whole page works at the phone's address: cookie, policy, live connection, Monaco's workers", async ({ page, context }) => {
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) => ((window as any).__csp ??= []).push(`${e.violatedDirective} ${e.blockedURI}`)),
  );
  await page.goto(`${phone}/?t=e2e`);
  await expect(page.locator("#files .file")).toHaveCount(3);
  await expect(page.locator("#conn")).toHaveText("live");
  await page.locator("#files .file", { hasText: "util.py" }).click();
  await expect(page.locator(".editor.modified")).toContainText("def greet(name: str) -> str:"); // the diff worker ran
  const cookies = (await context.cookies(phone)).filter((c) => c.name.startsWith("geam_"));
  expect(cookies.map((c) => [c.secure, c.httpOnly, c.sameSite, c.domain])).toEqual([[true, true, "Strict", "box.example.ts.net"]]);
  // the cookie alone lets the page post, from its own origin
  const status = await page.evaluate(async () => (await fetch("/api/viewed", { method: "POST", body: JSON.stringify({ path: "pkg/util.py", viewed: false }) })).status);
  expect(status).toBe(200);
  expect(await page.evaluate(() => (window as any).__csp ?? [])).toEqual([]);
});

test("without the token, or by another name of the tailnet, the phone gets nothing", async ({ page }) => {
  expect((await page.goto(`${phone}/`))!.status()).toBe(401);
  expect((await page.goto(`https://other.example.ts.net:${port}/?t=e2e`))!.status()).toBe(403);
});
