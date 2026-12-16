// Emoji are written as \u{...} escapes so variation selectors and ZWJ are visible in review.
import { describe, expect, test } from "bun:test";
import { EmojiStore, findEmoji, isEmoji, twemojiName } from "../../src/core/emoji";
import { EMOJI_BASE, emojiFetch } from "../helpers";

describe("twemojiName", () => {
  const cases: Array<[string, string, string]> = [
    ["transgender flag (ZWJ keeps FE0F)", "\u{1f3f3}\u{fe0f}\u{200d}\u{26a7}\u{fe0f}", "1f3f3-fe0f-200d-26a7-fe0f"],
    ["red heart (FE0F dropped)", "\u{2764}\u{fe0f}", "2764"],
    ["heart on fire", "\u{2764}\u{fe0f}\u{200d}\u{1f525}", "2764-fe0f-200d-1f525"],
    ["keycap #", "#\u{fe0f}\u{20e3}", "23-20e3"],
    ["keycap 1", "1\u{fe0f}\u{20e3}", "31-20e3"],
    ["flag AU", "\u{1f1e6}\u{1f1fa}", "1f1e6-1f1fa"],
    ["England tag flag", "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}", "1f3f4-e0067-e0062-e0065-e006e-e0067-e007f"],
    ["thumbs up, medium skin", "\u{1f44d}\u{1f3fd}", "1f44d-1f3fd"],
    ["man running", "\u{1f3c3}\u{200d}\u{2642}\u{fe0f}", "1f3c3-200d-2642-fe0f"],
    ["family", "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}", "1f468-200d-1f469-200d-1f467-200d-1f466"],
    ["keyboard", "\u{2328}\u{fe0f}", "2328"],
    ["pink heart", "\u{1fa77}", "1fa77"],
    ["corn", "\u{1f33d}", "1f33d"],
  ];
  for (const [name, input, expected] of cases) test(name, () => expect(twemojiName(input)).toBe(expected));
});

describe("isEmoji", () => {
  test("emoji presentation and emoji sequences", () => {
    for (const e of [
      "\u{1f600}",
      "\u{1fa77}",
      "\u{2764}\u{fe0f}",
      "\u{263a}\u{fe0f}",
      "\u{a9}\u{fe0f}",
      "1\u{fe0f}\u{20e3}",
      "#\u{20e3}",
      "\u{1f1e6}\u{1f1fa}",
      "\u{1f44d}\u{1f3fd}",
      "\u{1f3f3}\u{fe0f}\u{200d}\u{26a7}\u{fe0f}",
      "\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}",
    ]) {
      expect(isEmoji(e)).toBe(true);
    }
  });

  test("text presentation is not emoji", () => {
    for (const t of [
      "\u{2764}\u{fe0e}", // VS15
      "\u{1f600}\u{fe0e}",
      "\u{2764}", // text-default without VS16
      "\u{263a}",
      "\u{a9}",
      "\u{ae}",
      "\u{2122}",
      "1",
      "#",
      "*",
      "a",
      "\u{e9}",
      "\u{4e2d}",
      "\u{1f1e6}", // lone regional indicator
    ]) {
      expect(isEmoji(t)).toBe(false);
    }
  });
});

describe("findEmoji", () => {
  test("finds each emoji once", () => {
    const found = findEmoji("hi \u{1f600} there \u{1f600} \u{1f1e6}\u{1f1fa} level 12 #1 \u{2764}\u{fe0e} \u{1fa77}");
    expect([...found].sort()).toEqual(["\u{1f1e6}\u{1f1fa}", "\u{1f600}", "\u{1fa77}"].sort());
  });

  test("plain text has none", () => {
    expect(findEmoji("Level 12 \u{b7} 2,450 / 5,000 XP").size).toBe(0);
    expect(findEmoji("caf\u{e9} \u{4e2d}\u{6587}").size).toBe(0);
    expect(findEmoji("").size).toBe(0);
  });

  test("accumulates into a given set", () => {
    const into = new Set<string>(["x"]);
    findEmoji("\u{1f525}", into);
    expect([...into]).toEqual(["x", "\u{1f525}"]);
  });
});

describe("EmojiStore", () => {
  const policy = (fetch: typeof globalThis.fetch) => ({ timeoutMs: 1000, maxBytes: 64 * 1024, maxRedirects: 0, allowPrivateNetwork: false, fetch });

  test("loads, caches and de-duplicates", async () => {
    const stub = emojiFetch();
    const store = new EmojiStore({ baseUrl: EMOJI_BASE, negativeTtlMs: 1000, policy: policy(stub.fetch) });
    const [a, b] = await Promise.all([store.load("\u{1f33d}"), store.load("\u{1f33d}")]);
    expect(a.ok && b.ok).toBe(true);
    await store.load("\u{1f33d}");
    expect(stub.calls).toEqual([`${EMOJI_BASE}1f33d.svg`]);
    const all = await store.loadAll(["\u{2764}\u{fe0f}", "\u{1f33d}"]);
    expect(Object.keys(all.graphemeImages).sort()).toEqual(["\u{1f33d}", "\u{2764}\u{fe0f}"].sort());
    expect(all.missing).toEqual([]);
    expect(stub.calls).toEqual([`${EMOJI_BASE}1f33d.svg`, `${EMOJI_BASE}2764.svg`]);
  });

  test("a 404 or a non-SVG body is missing, and remembered", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string) => {
      calls.push(String(input));
      return String(input).includes("1f600") ? new Response("<html>", { status: 200 }) : new Response("no", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const store = new EmojiStore({ baseUrl: EMOJI_BASE, negativeTtlMs: 60_000, policy: policy(fetch) });
    const result = await store.loadAll(["\u{1f600}", "\u{1fae8}"]);
    expect(result.missing.sort()).toEqual(["\u{1f600}", "\u{1fae8}"].sort());
    await store.loadAll(["\u{1f600}", "\u{1fae8}"]);
    expect(calls).toHaveLength(2);
  });
});
