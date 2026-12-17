// The app icon: a sparrow peeking over a pane of window glass, drawn as SVG (docs/media/icon/make.sh renders
// its PNGs). It is the favicon, the app window's icon and the README's header; the top bar keeps the pixel
// mascot (mascot.test.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../src/server/main";
import { makeFixture } from "./helpers";

const root = join(import.meta.dir, "../..");
const ICON = join(root, "src/web/icon");
const SRC = join(root, "docs/media/icon");
const SIZES = [16, 32, 48, 64, 128, 192, 256, 512];

/** Width, height and colour type of a PNG, from its IHDR chunk. */
function png(file: string) {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colour: b[25] };
}

/** Hand-written vector only: a viewBox, and no bitmap, script, style sheet or anything fetched from elsewhere. */
function cleanSvg(file: string) {
  const s = readFileSync(file, "utf8");
  expect([file, s.startsWith("<svg ")]).toEqual([file, true]);
  expect(s).toMatch(/viewBox="0 0 (16 16|64 64)"/);
  for (const bad of ["<image", "data:", "<script", "<style", "<foreignObject", "http://", "https://"].map((b) => b.toLowerCase()))
    expect([file, bad, s.toLowerCase().replace('xmlns="http://www.w3.org/2000/svg"', "").includes(bad)]).toEqual([file, bad, false]);
  expect(/\son\w+=/i.test(s)).toBe(false);
}

describe("icon files", () => {
  test("the SVG, and PNGs from it at 16 to 512 px, square, with transparency", () => {
    cleanSvg(join(ICON, "geam.svg"));
    for (const s of SIZES) {
      const p = png(join(ICON, `geam-${s}.png`));
      expect([s, p.w, p.h, p.colour]).toEqual([s, s, s, 6]);
    }
  });

  test("the candidates are kept, the picked one is the served SVG, and the comparison sheet is there", () => {
    const pick = readFileSync(join(SRC, "picked.txt"), "utf8").trim();
    const cands = readdirSync(join(SRC, "candidates")).filter((f) => f.endsWith(".svg") && !f.endsWith("-16.svg"));
    expect(cands.length).toBeGreaterThanOrEqual(3);
    expect(cands).toContain(`${pick}.svg`);
    for (const f of readdirSync(join(SRC, "candidates"))) cleanSvg(join(SRC, "candidates", f));
    expect(readFileSync(join(ICON, "geam.svg"), "utf8")).toBe(readFileSync(join(SRC, "candidates", `${pick}.svg`), "utf8"));
    expect(existsSync(join(SRC, "candidates.png"))).toBe(true);
  });
});

describe("the page", () => {
  const html = readFileSync(join(root, "src/web/index.html"), "utf8");
  const head = html.slice(0, html.indexOf("</head>"));

  test("the favicon is the app icon: the SVG first, PNGs behind it (the app window takes the big ones)", () => {
    expect(head).toContain('<link rel="icon" type="image/svg+xml" sizes="any" href="/icon/geam.svg" />');
    for (const s of [16, 32, 192, 512]) expect(head).toContain(`<link rel="icon" type="image/png" sizes="${s}x${s}" href="/icon/geam-${s}.png" />`);
    expect(head).not.toContain("/mascot/");
  });

  test("the top bar keeps the pixel mascot", () => {
    const brand = html.match(/<span class="brand">[\s\S]*?geam<\/span>/)![0];
    expect(brand).toContain('src="/mascot/geam-32.png"');
    expect(brand).not.toContain("/icon/");
  });
});

describe("served", async () => {
  const srv = await startServer({ repo: makeFixture(), port: 0, token: "tok", stateDir: mkdtempSync(join(tmpdir(), "geam-state-")) });
  const url = `http://127.0.0.1:${srv.port}`;
  afterAll(() => srv.stop());

  test("the icon's files, without the token (a favicon is fetched on its own), as SVG and PNGs", async () => {
    const r = await fetch(`${url}/icon/geam.svg`);
    expect([r.status, r.headers.get("content-type")?.split(";")[0]]).toEqual([200, "image/svg+xml"]);
    for (const s of SIZES) {
      const f = `geam-${s}.png`;
      const p = await fetch(`${url}/icon/${f}`);
      expect([f, p.status, p.headers.get("content-type")]).toEqual([f, 200, "image/png"]);
    }
  });

  test("and nothing outside their folder", async () => {
    for (const p of ["/icon/..%2F..%2F..%2Fpackage.json", "/icon/../../../package.json", "/icon/%2e%2e/index.html", "/icon/..%2fmascot%2fgeam-32.png", "/icon/nope.png"]) {
      const r = await fetch(`${url}${p}`);
      expect([p, r.status === 200]).toEqual([p, false]);
      expect(await r.text()).not.toContain('"name": "geam"');
    }
  });
});

test("the README opens with the app icon", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const head = readme.slice(0, readme.indexOf("# geam"));
  expect(head).toMatch(/<img src="src\/web\/icon\/geam-128\.png" width="128" height="128" alt="[^"]+"/);
});
