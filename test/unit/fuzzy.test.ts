// The fuzzy matcher shared by Ctrl+P and the file-list filter.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fuzzy, rankInFolders } from "../../src/web/fuzzy";

describe("fuzzy", () => {
  test("matches the letters in order, gaps allowed, case and spaces ignored", () => {
    expect(fuzzy("shop/cart.py", "crtpy")).toBeGreaterThanOrEqual(0);
    expect(fuzzy("shop/cart.py", "Shop Cart")).toBeGreaterThanOrEqual(0);
    expect(fuzzy("shop/cart.py", "ytrc")).toBe(-1);
    expect(fuzzy("shop/order.py", "crtpy")).toBe(-1);
  });

  test("hits in the file name and runs of letters score higher; shorter paths win a tie", () => {
    expect(fuzzy("pkg/cart.py", "cart")).toBeGreaterThan(fuzzy("cart/pkg.py", "cart"));
    expect(fuzzy("pkg/cart.py", "cart")).toBeGreaterThan(fuzzy("pkg/cxaxrxt.py", "cart"));
    expect(fuzzy("a/util.py", "util")).toBeGreaterThan(fuzzy("abc/util.py", "util"));
  });

  test("the file list's order: folders by their best file, files by score inside, each folder once", () => {
    const files = ["pkg/extra.py", "pkg/main.py", "pkg/util.py", "shop/tax.py", "shop/total.py"];
    // best first alone would give tax, extra, total: shop, pkg, shop
    expect(rankInFolders(files, (f) => f, "ta")).toEqual(["shop/tax.py", "shop/total.py", "pkg/extra.py"]);
    expect(rankInFolders(files, (f) => f, "zzz")).toEqual([]);
    expect(rankInFolders(files, (f) => f, "  ")).toEqual(files); // empty: the order as given
  });

  test("the file list's filter goes through it, not a plain substring match (a merge can bring that back)", () => {
    const app = readFileSync(join(import.meta.dir, "../../src/web/app.ts"), "utf8");
    const render = app.slice(app.indexOf("function renderFiles"), app.indexOf("for (const f of files)", app.indexOf("function renderFiles")));
    expect(render).toContain("rankInFolders(state.files");
    expect(render).not.toContain(".includes(");
  });
});
