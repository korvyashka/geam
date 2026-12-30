// One open review as a row of a list and as a tab (src/server/row.ts).
import { describe, expect, test } from "bun:test";
import { onBranch, reviewRow, reviewTab, tabNames, type Review } from "../../src/server/row";

const r = (over: Partial<Review> = {}): Review => ({ key: "aaaaaaaaaaaa", name: "shop", folder: "/home/me/src", branch: "feature", open: 2, waiting: 0, ...over });
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const title = (html: string) => /<a [^>]*title="([^"]*)"/.exec(html)![1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));

describe("a tab", () => {
  test("shows the folder's name alone; the folder, the branch and the open count are in its tooltip", () => {
    const tab = reviewTab(r(), "/r/aaaaaaaaaaaa/");
    expect(words(tab)).toBe("shop ×");
    expect(title(tab)).toBe("/home/me/src/shop, on feature, 2 open");
  });

  test("on a detached HEAD the tooltip names no branch", () => {
    expect(title(reviewTab(r({ branch: "HEAD" }), "/x"))).toBe("/home/me/src/shop, 2 open");
  });

  test("two of the same name are told apart by the parent folder, the others keep their short name", () => {
    const of = (...paths: string[]) => tabNames(paths.map((p) => r({ folder: p.slice(0, p.lastIndexOf("/")) || "/", name: p.slice(p.lastIndexOf("/") + 1) })));
    expect(of("/a/one/shop", "/a/two/shop", "/a/one/docs")).toEqual(["one/shop", "two/shop", "docs"]);
    // the parents are the same too: as many folders as it takes
    expect(of("/x/src/shop", "/y/src/shop", "/z/shop")).toEqual(["x/src/shop", "y/src/shop", "z/shop"]);
    expect(of("/shop", "/a/shop")).toEqual(["/shop", "a/shop"]);
    expect(words(reviewTab(r(), "/x", "one/shop"))).toBe("one/shop ×");
  });

  test("a name given with --name stands instead of the folder's; the tooltip still says where it is", () => {
    const named = r({ label: "Fix login" });
    expect(words(reviewTab(named, "/x"))).toBe("Fix login ×");
    expect(title(reviewTab(named, "/x"))).toBe("/home/me/src/shop, on feature, 2 open");
    expect(tabNames([named, r({ name: "docs" })])).toEqual(["Fix login", "docs"]);
    expect(tabNames([named, r({ name: "docs", label: "Fix login" })])).toEqual(["Fix login (shop)", "Fix login (docs)"]);
  });

  test("its × is a button of its own, beside the link, and names the review; nothing breaks out of the markup", () => {
    const tab = reviewTab(r({ name: '"><img src=x>' }), "/x");
    expect(tab).toMatch(/<\/a><button [^>]*data-close="aaaaaaaaaaaa"/);
    expect(tab).not.toContain("<img");
  });
});

describe("a row", () => {
  test("names the branch, but not a detached HEAD", () => {
    expect(words(reviewRow(r(), "/x"))).toBe("2 open shop feature /home/me/src");
    expect(words(reviewRow(r({ branch: "HEAD" }), "/x"))).toBe("2 open shop /home/me/src");
    expect([onBranch("feature"), onBranch("HEAD"), onBranch("")]).toEqual([true, false, false]);
  });

  test("has the name given with --name, and then the folder's name in its path", () => {
    expect(words(reviewRow(r({ label: "Fix <login>" }), "/x"))).toBe("2 open Fix &#60;login&#62; feature /home/me/src/shop");
  });

  test("has an × only where reviews can be closed", () => {
    expect(reviewRow(r(), "/x")).not.toContain("<button");
    expect(reviewRow(r(), "/x", true)).toMatch(/<\/a><button [^>]*data-close="aaaaaaaaaaaa"/);
  });
});
