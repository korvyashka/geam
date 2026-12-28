// What the page keeps to read without the network: which files are fetched again, and how much is kept.
import { describe, expect, test } from "bun:test";
import { contentPath, FILE_MAX, Keeper, type Listed } from "../../src/web/keep";

const file = (path: string, print: string, more: Partial<Listed> = {}): Listed => ({ path, status: "M", binary: false, additions: 1, deletions: 0, print, ...more });

// no IndexedDB here: the copies are in memory, as in a private window that has none
describe("the copies of a review", () => {
  function setup(size = 10) {
    const asked: string[] = [];
    const k = new Keeper(true);
    k.hold("one");
    const get = async (path: string) => {
      asked.push(path);
      return path.includes("huge") ? null : { text: "x".repeat(size) };
    };
    return { k, asked, get, files: (files: Listed[], id = "one", base = "b") => k.files(id, { base, files }, get) };
  }

  test("each changed file is fetched once, and again only when its text, its Viewed mark or the base changed", async () => {
    const { asked, k, files } = setup();
    await files([file("a", "1"), file("b", "1")]);
    expect(asked).toEqual([`/api/content?path=a&max=${FILE_MAX}`, `/api/content?path=b&max=${FILE_MAX}`]);
    expect(await k.get("one", contentPath(file("a", "")))).toEqual({ text: "x".repeat(10) });
    asked.length = 0;
    await files([file("a", "1"), file("b", "1")]);
    expect(asked).toEqual([]);
    await files([file("a", "2"), file("b", "1")]);
    expect(asked).toEqual([`/api/content?path=a&max=${FILE_MAX}`]);
    asked.length = 0;
    await files([file("a", "2"), file("b", "1", { viewed: true })]);
    expect(asked).toEqual([`/api/content?path=b&max=${FILE_MAX}`]);
    asked.length = 0;
    await files([file("a", "2"), file("b", "1", { viewed: true })], "one", "another base");
    expect(asked).toHaveLength(2);
  });

  test("a file that left the branch's changes is forgotten; what is not a file stays", async () => {
    const { k, files } = setup();
    await k.put("one", "/api/threads", { threads: [] });
    await files([file("a", "1"), file("b", "1")]);
    await files([file("b", "1")]);
    expect(await k.get("one", contentPath(file("a", "")))).toBeUndefined();
    expect(await k.get("one", contentPath(file("b", "")))).toBeDefined();
    expect(await k.get("one", "/api/threads")).toEqual({ threads: [] });
  });

  test("bounded: a file that is too large is left out, and past a review's share the rest of its files", async () => {
    const { k, asked, files } = setup(900_000);
    const many = Array.from({ length: 40 }, (_, i) => file(`f${i}`, "1"));
    await files([file("huge", "1"), ...many]);
    const size = async (id: string) => [...(await k.tags(id)).values()].reduce((n, t) => n + t.size, 0);
    expect(await k.get("one", contentPath(file("huge", "")))).toBeUndefined();
    expect(await size("one")).toBeGreaterThan(10_000_000);
    expect(await size("one")).toBeLessThan(15_000_000);
    await files(many, "two"); // not on screen: a smaller share
    expect(await size("two")).toBeLessThan(7_000_000);
    asked.length = 0;
    await files([file("huge", "1"), ...many]);
    expect(asked.length).toBeLessThan(4); // what is kept counts, and is not fetched again
  });

  test("reviews that are closed are forgotten", async () => {
    const { k } = setup();
    for (const id of ["one", "two", "three"]) await k.put(id, "/api/files", { id });
    await k.only(["one", "three"]);
    expect([await k.get("one", "/api/files"), await k.get("two", "/api/files"), await k.get("three", "/api/files")]).toEqual([{ id: "one" }, undefined, { id: "three" }]);
    await k.clear();
    expect(await k.get("one", "/api/files")).toBeUndefined();
  });
});
