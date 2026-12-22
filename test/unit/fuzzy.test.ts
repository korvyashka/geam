// The fuzzy matcher shared by Ctrl+P and the file-list filter.
import { describe, expect, test } from "bun:test";
import { fuzzy } from "../../src/web/fuzzy";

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
});
