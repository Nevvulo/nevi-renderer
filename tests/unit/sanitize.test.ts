// Non-ASCII test strings are written as \u{...} escapes on purpose: invisible characters
// (bidi controls, ZWJ, variation selectors) must not depend on an editor preserving them.
import { describe, expect, test } from "bun:test";
import { discordEmojiUrl, finite, imageUrl, integer, list, oneOf, text } from "../../src/core/sanitize";

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const graphemes = (s: string) => [...segmenter.segment(s)].map((g) => g.segment);
const codepoints = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16));

function collect() {
  const warnings: string[] = [];
  return { warnings, warn: (m: string) => warnings.push(m) };
}

describe("text", () => {
  test("normalises to NFC", () => {
    expect(text("cafe\u{301}", 32)).toBe("caf\u{e9}");
    expect(text("n\u{303}", 32)).toBe("\u{f1}");
    expect(text("C\u{327}", 32)).toBe("\u{c7}");
  });

  test("strips controls and bidi overrides", () => {
    expect(text("a\u{0}b\u{7}c\u{1b}d\u{7f}e\u{85}f", 32)).toBe("abcdef");
    expect(text("user\u{202e}gnp.exe", 32)).toBe("usergnp.exe");
    expect(text("\u{2066}x\u{2069}\u{2067}y\u{2068}", 32)).toBe("xy");
    expect(text("a\u{200e}b\u{200f}c\u{61c}d", 32)).toBe("abcd");
    expect(text("zero\u{200b}width\u{feff}\u{2060}", 32)).toBe("zerowidth");
    expect(text("x\u{2028}y\u{2029}z", 32)).toBe("xyz");
  });

  test("keeps ZWJ and ZWNJ, which emoji and Indic scripts need", () => {
    const family = "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}";
    expect(text(family, 32)).toBe(family);
    expect(text("\u{915}\u{94d}\u{200c}\u{937}", 32)).toBe("\u{915}\u{94d}\u{200c}\u{937}");
  });

  test("collapses whitespace and trims", () => {
    expect(text("  a \n\t b\u{a0}\u{a0}c  ", 32)).toBe("a b c");
    expect(text("a\r\n\r\nb", 32)).toBe("a b");
  });

  test("falls back for empty, blank and non-string input", () => {
    expect(text(undefined, 8, "fb")).toBe("fb");
    expect(text(null, 8, "fb")).toBe("fb");
    expect(text("", 8, "fb")).toBe("fb");
    expect(text("   \u{200b}\u{202e} ", 8, "fb")).toBe("fb");
    expect(text({ toString: () => "evil" }, 8, "fb")).toBe("fb");
    expect(text(["a"], 8, "fb")).toBe("fb");
    expect(text(42, 8, "fb")).toBe("42");
  });

  test("truncates by grapheme with an ellipsis and warns", () => {
    const { warnings, warn } = collect();
    expect(text("abcdefghij", 5, "", "name", warn)).toBe("abcd\u{2026}");
    expect(warnings).toEqual(["name: truncated to 5 characters"]);
    expect(text("abcde", 5)).toBe("abcde");
    expect(text("abc   defgh", 5)).toBe("abc\u{2026}");
  });

  test("truncation never splits an emoji", () => {
    const family = "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}";
    const flags = "\u{1f1e6}\u{1f1fa}\u{1f1ef}\u{1f1f5}\u{1f1fa}\u{1f1f8}";
    const skin = "\u{1f44d}\u{1f3fd}";
    const trans = "\u{1f3f3}\u{fe0f}\u{200d}\u{26a7}\u{fe0f}";
    for (const [input, max] of [
      [family.repeat(6), 4],
      [`ab${family}cd`, 3],
      [`ab${family}cd`, 4],
      [flags, 2],
      [skin.repeat(9), 5],
      [trans.repeat(4), 3],
      ["\u{1f600}".repeat(40), 7],
    ] as const) {
      const out = text(input, max);
      expect(out.isWellFormed()).toBe(true);
      expect(out.endsWith("\u{2026}")).toBe(true);
      const parts = graphemes(out);
      expect(parts.length).toBeLessThanOrEqual(max);
      // Every grapheme kept is a whole grapheme of the input.
      const source = new Set(graphemes(input));
      for (const g of parts.slice(0, -1)) expect(source.has(g)).toBe(true);
    }
    expect(text(flags, 2)).toBe("\u{1f1e6}\u{1f1fa}\u{2026}");
  });

  test("caps Zalgo combining marks per grapheme", () => {
    const thai = "\u{e01}" + "\u{e34}".repeat(40);
    const out = text(thai, 8);
    expect(codepoints(out)).toEqual(["e01", "e34", "e34", "e34", "e34"]);

    const zalgo = ("Z" + "\u{301}\u{302}\u{303}\u{304}\u{306}\u{308}".repeat(10)).repeat(3);
    const z = text(zalgo, 32);
    expect(graphemes(z)).toHaveLength(3);
    for (const g of graphemes(z)) expect([...g].length).toBeLessThanOrEqual(5);
  });

  test("bounds work on huge input", () => {
    const started = performance.now();
    const out = text("a\u{301}".repeat(500_000), 32);
    expect(performance.now() - started).toBeLessThan(500);
    expect(graphemes(out).length).toBeLessThanOrEqual(32);
  });

  test("keeps generic combining marks only when Geist draws base and mark", () => {
    // NFD input composes back to precomposed letters.
    expect(text("cafe\u{301}", 32)).toBe("caf\u{e9}");
    // e + dot below + acute: NFC gives U+1EB9 + U+0301, which no font draws as one cluster.
    expect(codepoints(text("e\u{323}\u{301}", 32))).toEqual(["1eb9"]);
    // A combining mark with no base is dropped.
    expect(text("\u{301}abc", 32)).toBe("abc");
  });

  test("keeps keycap emoji", () => {
    expect(text("1\u{fe0f}\u{20e3}", 32)).toBe("1\u{fe0f}\u{20e3}");
    expect(text("#\u{fe0f}\u{20e3} and e\u{323}\u{301}", 32)).toBe("#\u{fe0f}\u{20e3} and \u{1eb9}");
  });

  test("leaves script-specific marks alone", () => {
    expect(text("\u{915}\u{94d}\u{937}\u{93f}", 32)).toBe("\u{915}\u{94d}\u{937}\u{93f}");
    expect(text("\u{645}\u{64e}\u{631}\u{652}", 32)).toBe("\u{645}\u{64e}\u{631}\u{652}");
  });
});

describe("finite / integer", () => {
  test("passes finite numbers and numeric strings", () => {
    expect(finite(12.5, 0)).toBe(12.5);
    expect(finite(" 42 ", 0)).toBe(42);
    expect(finite(-3, 0)).toBe(-3);
  });

  test("falls back on NaN, Infinity and junk, with a warning", () => {
    for (const bad of [NaN, Infinity, -Infinity, "abc", "1e400", {}, [], true]) {
      const { warnings, warn } = collect();
      expect(finite(bad, 7, 0, 100, "f", warn)).toBe(7);
      expect(warnings).toHaveLength(1);
    }
  });

  test("missing values fall back silently", () => {
    const { warnings, warn } = collect();
    expect(finite(undefined, 3, 0, 10, "f", warn)).toBe(3);
    expect(finite(null, 3, 0, 10, "f", warn)).toBe(3);
    expect(warnings).toEqual([]);
  });

  test("clamps to the range and warns", () => {
    const { warnings, warn } = collect();
    expect(finite(500, 0, 0, 100, "pct", warn)).toBe(100);
    expect(finite(-1, 0, 0, 100, "pct", warn)).toBe(0);
    expect(finite(1e308, 0, 0, 1e15, "xp", warn)).toBe(1e15);
    expect(warnings).toHaveLength(3);
  });

  test("integer truncates and clamps", () => {
    expect(integer(3.9, 0)).toBe(3);
    expect(integer(-3.9, 0)).toBe(-3);
    expect(integer(NaN, 1)).toBe(1);
    expect(integer(Infinity, 1)).toBe(1);
    expect(integer(1e20, 0, 0, 1e9)).toBe(1e9);
    expect(integer("12", 0)).toBe(12);
    expect(Number.isInteger(integer(Math.PI * 1e6, 0))).toBe(true);
  });
});

describe("list / oneOf", () => {
  test("caps arrays and warns", () => {
    const { warnings, warn } = collect();
    expect(list([1, 2, 3, 4], 2, "xs", warn)).toEqual([1, 2]);
    expect(warnings).toEqual(["xs: 4 items, only the first 2 are used"]);
  });

  test("non-arrays become empty", () => {
    const { warnings, warn } = collect();
    expect(list("abc", 5, "xs", warn)).toEqual([]);
    expect(list({ length: 3 }, 5, "xs", warn)).toEqual([]);
    expect(list(undefined, 5, "xs", warn)).toEqual([]);
    expect(list(null, 5, "xs", warn)).toEqual([]);
    expect(warnings).toHaveLength(2);
  });

  test("a huge array is capped without copying it all", () => {
    const huge = new Array(5_000_000).fill(0);
    expect(list(huge, 10)).toHaveLength(10);
  });

  test("oneOf", () => {
    const { warnings, warn } = collect();
    expect(oneOf("ready", ["empty", "ready"] as const, "empty", "state", warn)).toBe("ready");
    expect(oneOf("READY", ["empty", "ready"] as const, "empty", "state", warn)).toBe("empty");
    expect(oneOf(1, ["empty", "ready"] as const, "empty", "state", warn)).toBe("empty");
    expect(oneOf("__proto__", ["empty", "ready"] as const, "empty", "state", warn)).toBe("empty");
    expect(warnings).toHaveLength(3);
  });
});

describe("imageUrl", () => {
  test("accepts http(s) and normalises", () => {
    expect(imageUrl("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(imageUrl("  http://EXAMPLE.com/a b.png  ")).toBe("http://example.com/a%20b.png");
  });

  test("accepts base64 image data URIs", () => {
    const uri = "data:image/png;base64,iVBORw0KGgo=";
    expect(imageUrl(uri)).toBe(uri);
  });

  test("rejects other schemes and junk with a warning", () => {
    for (const bad of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ftp://example.com/a.png",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "//example.com/a.png",
      "not a url",
      42,
      {},
    ]) {
      const { warnings, warn } = collect();
      expect(imageUrl(bad, "img", warn)).toBeNull();
      expect(warnings).toHaveLength(1);
    }
  });

  test("rejects very long URLs", () => {
    const { warnings, warn } = collect();
    expect(imageUrl(`https://example.com/${"a".repeat(3000)}`, "img", warn)).toBeNull();
    expect(warnings).toEqual(["img: URL too long"]);
  });

  test("empty and missing mean no image, silently", () => {
    const { warnings, warn } = collect();
    expect(imageUrl(null, "img", warn)).toBeNull();
    expect(imageUrl(undefined, "img", warn)).toBeNull();
    expect(imageUrl("   ", "img", warn)).toBeNull();
    expect(warnings).toEqual([]);
  });
});

describe("discordEmojiUrl", () => {
  test("static and animated custom emoji", () => {
    expect(discordEmojiUrl("<:pepe:123456789012345678>")).toBe("https://cdn.discordapp.com/emojis/123456789012345678.png?size=96");
    expect(discordEmojiUrl(" <a:dance:123456789012345678> ")).toBe("https://cdn.discordapp.com/emojis/123456789012345678.gif?size=96");
  });

  test("rejects anything else", () => {
    for (const bad of [
      "<:x:123>",
      "<:a b:123456789012345678>",
      "<:pepe:123456789012345678>extra",
      "<:pepe:123456789012345678/../../x>",
      "<b:pepe:123456789012345678>",
      ":pepe:",
      "\u{1f600}",
      "",
    ]) {
      expect(discordEmojiUrl(bad)).toBeNull();
    }
  });
});
