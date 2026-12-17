// The mascot: a sparrow carrying a pane of window glass. Its still is the page's logo (the app icon is separate:
// icon.test.ts); its walk is a sprite sheet the page plays while Claude is answering. Made by docs/media/mascot/make.py.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

const root = join(import.meta.dir, "../..");
const MASCOT = join(root, "src/web/mascot");

/** Width, height and colour type of a PNG, from its IHDR chunk. */
function png(file: string) {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colour: b[25] };
}

describe("mascot files", () => {
  test("the icon at 16, 32, 64, 128 and 256 px, square, with transparency", () => {
    for (const s of [16, 32, 64, 128, 256]) {
      const p = png(join(MASCOT, `geam-${s}.png`));
      expect([s, p.w, p.h, p.colour]).toEqual([s, s, s, 6]);
    }
  });

  test("the walk at 1x and 2x: eight square frames side by side", () => {
    for (const s of [32, 64]) {
      const p = png(join(MASCOT, `walk-${s}.png`));
      expect([s, p.w, p.h]).toEqual([s, 8 * s, s]);
    }
  });

  test("every file the build picks exists among the candidates kept", () => {
    const picked = JSON.parse(readFileSync(join(root, "docs/media/mascot/picked.json"), "utf8"));
    const files = [...Object.values(picked.still), ...Object.values(picked.walk).flat()].filter((f) => typeof f === "string");
    expect(files.length).toBeGreaterThan(10);
    for (const f of files as string[]) {
      expect(f).toStartWith("candidates/");
      expect([f, existsSync(join(root, "docs/media/mascot", f))]).toEqual([f, true]);
    }
  });
});

describe("the page", () => {
  const html = readFileSync(join(root, "src/web/index.html"), "utf8");
  const css = readFileSync(join(root, "src/web/style.css"), "utf8");

  test("the logo in the top bar is the still, with the walk in the same box", () => {
    const brand = html.match(/<span class="brand">[\s\S]*?geam<\/span>/)![0];
    expect(brand).toContain('id="mascot"');
    expect(brand).toContain('src="/mascot/geam-32.png"');
    expect(brand).toContain("/mascot/geam-64.png 2x");
    expect(brand).toContain('class="walk"');
  });

  test("the pixels stay square and the walk steps through its eight frames; reduced motion stops it", () => {
    expect(css).toContain("image-rendering: pixelated");
    expect(css).toMatch(/steps\(8\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[^}]*#mascot \.walk \{ animation: none/);
  });
});

describe("served", async () => {
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: mkdtempSync(join(tmpdir(), "geam-state-")) });
  const url = `http://127.0.0.1:${srv.port}`;
  afterAll(() => srv.stop());

  test("the mascot's files, without the token (a favicon is fetched on its own), as PNGs", async () => {
    for (const f of ["geam-16.png", "geam-32.png", "geam-256.png", "walk-32.png", "walk-64.png"]) {
      const r = await fetch(`${url}/mascot/${f}`);
      expect([f, r.status, r.headers.get("content-type")]).toEqual([f, 200, "image/png"]);
    }
  });

  // (fetch resolves a plain ../ itself, so that one asks for /package.json; security.test.ts sends it raw)
  test("and nothing outside their folder", async () => {
    for (const p of ["/mascot/..%2F..%2F..%2Fpackage.json", "/mascot/../../../package.json", "/mascot/%2e%2e/index.html", "/mascot/nope.png"]) {
      const r = await fetch(`${url}${p}`);
      expect([p, r.status === 200]).toEqual([p, false]);
      expect(await r.text()).not.toContain('"name": "geam"');
    }
  });
});
