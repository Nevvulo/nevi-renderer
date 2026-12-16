// Regression tests for bugs found while writing the suite.
import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { createElement } from "react";
import { NeviRenderer, QueueFullError, RenderTimeoutError, birdsEyeCard, defineCard, farmCard, formatNumber, parseColor, plotShape, profileCard, sanitize, toHex } from "../src";
import { asEmoji } from "../src/core/emoji";
import { ImageStore } from "../src/core/images";
import { fixture, hermetic, IMAGE_ROUTES, IMG, imageFetch, isJpeg, isWebp, stubResolve, webpChunks } from "./helpers";
import * as sample from "./samples";

describe("regressions", () => {
  test("text() never returns a lone surrogate when the pre-segmentation bound splits a pair", () => {
    const out = sanitize.text("\u{e01}" + "\u{e34}".repeat(30) + "\u{1f600}", 2);
    expect(out.isWellFormed()).toBe(true);
  });

  test("profile: '+N' counts only valid badges that did not fit, including past 64", () => {
    const many = sample.profile(IMG, { equippedBadges: Array.from({ length: 100 }, () => ({ emoji: "\u{1f525}", level: 1, color: "#fff" })) });
    expect(profileCard.normalize(many, () => {}).hiddenBadges).toBe(92);
    const invalid = sample.profile(IMG, { equippedBadges: [{ emoji: "\u{1f525}", level: 1, color: "#fff" }, { emoji: "", level: 1, color: "#fff" }] });
    expect(profileCard.normalize(invalid, () => {}).hiddenBadges).toBe(0);
  });

  test("an aborted render does not fail a concurrent render of the same image", async () => {
    const routes = {
      ...IMAGE_ROUTES,
      "/slow.png": (_url: URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(new Uint8Array(fixture("avatar.png")))), 150);
          init?.signal?.addEventListener("abort", () => (clearTimeout(timer), reject(init.signal!.reason)), { once: true });
        }),
    };
    const r = new NeviRenderer({ ...hermetic().options, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const controller = new AbortController();
    const data = sample.profile(IMG, { avatarUrl: `${IMG}slow.png` });
    const aborted = r.render(profileCard, data, { signal: controller.signal }).catch(() => null);
    const other = r.render(profileCard, data);
    setTimeout(() => controller.abort(), 20);
    await aborted;
    expect((await other).warnings).toEqual([]);
  });

  test("plotShape(NaN) returns a finite shape", () => {
    expect(Number.isFinite(plotShape(NaN).quadrants)).toBe(true);
  });

  test("the queue limit applies while images are still downloading", async () => {
    const routes = {
      ...IMAGE_ROUTES,
      "/slow.png": () => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(new Uint8Array(fixture("avatar.png")))), 100)),
    };
    const r = new NeviRenderer({ ...hermetic().options, concurrency: 1, maxQueue: 0, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const data = sample.profile(IMG, { avatarUrl: `${IMG}slow.png` });
    const first = r.render(profileCard, data);
    expect(r.stats().inFlight).toBe(1);
    await expect(r.render(profileCard, data)).rejects.toBeInstanceOf(QueueFullError);
    expect((await first).warnings).toEqual([]);
    expect(r.stats().inFlight).toBe(0);
  });
});

async function animatedGif(width: number, height: number, frames: number): Promise<Buffer> {
  const pngs = await Promise.all(
    Array.from({ length: frames }, (_, i) =>
      sharp({ create: { width, height, channels: 3, background: { r: (i * 53) % 256, g: (i * 97) % 256, b: (i * 151) % 256 } } }).png().toBuffer(),
    ),
  );
  return sharp(pngs, { join: { animated: true } }).gif({ delay: 50, loop: 0, effort: 1 }).toBuffer();
}

function served(bytes: Buffer, type = "image/gif") {
  return () => new Response(new Uint8Array(bytes), { headers: { "content-type": type } });
}

describe("review fixes", () => {
  test("animated non-square background and avatar survive animated: true", async () => {
    const wide = await animatedGif(480, 270, 3);
    const tall = await animatedGif(100, 160, 3);
    const routes = { ...IMAGE_ROUTES, "/wide.gif": served(wide), "/tall.gif": served(tall) };
    const r = new NeviRenderer({ ...hermetic().options, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const data = sample.profile(IMG, { avatarUrl: `${IMG}tall.gif`, background: { type: "image", imageUrl: `${IMG}wide.gif`, animated: true } });
    const result = await r.render(profileCard, data, { animated: true });
    expect(result.warnings).toEqual([]);
    expect(result.animated).toBe(true);
    expect(isWebp(result.buffer) && webpChunks(result.buffer).includes("ANIM")).toBe(true);
  });

  test("the pixel limit is per frame: a 512x512 avatar with many frames still loads", async () => {
    const gif = await animatedGif(512, 512, 100);
    expect((await sharp(gif).metadata()).pages).toBeGreaterThan(50);
    const routes = { ...IMAGE_ROUTES, "/many.gif": served(gif) };
    const r = new NeviRenderer({ ...hermetic().options, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const data = sample.profile(IMG, { avatarUrl: `${IMG}many.gif` });
    expect((await r.render(profileCard, data)).warnings).toEqual([]);
    const animated = await r.render(profileCard, data, { animated: true });
    expect(animated.warnings).toEqual([]);
    expect(animated.animated).toBe(true);
  });

  test("Discord colour integers as digit strings", () => {
    const hex = (v: unknown) => {
      const c = parseColor(v);
      return c ? toHex(c) : null;
    };
    expect(hex("16711680")).toBe("#ff0000");
    expect(hex("5793266")).toBe("#5865f2");
    expect(hex("255")).toBe("#0000ff");
    expect(hex("ff0000")).toBe("#ff0000");
    expect(hex("#123")).toBe("#112233");
  });

  test("rank 0 or below means unranked", () => {
    for (const rank of [0, -1, "0"]) {
      expect(profileCard.normalize(sample.profile(IMG, { rank: rank as number }), () => {}).rank).toBeNull();
    }
    expect(profileCard.normalize(sample.profile(IMG, { rank: 3 }), () => {}).rank).toBe(3);
  });

  test("bad renderer and render options fall back instead of failing every render", async () => {
    const r = new NeviRenderer({ ...hermetic().options, concurrency: Number.NaN, maxQueue: Number.NaN, timeoutMs: Infinity, quality: Number.NaN, scale: Number.NaN });
    const data = sample.profile(IMG);
    const a = await r.render(profileCard, data, { format: "jpg" as never, quality: -5, timeoutMs: Number.NaN, scale: Number.NaN });
    expect(a.format).toBe("png");
    expect([a.width, a.height]).toEqual([1200, 680]);
    const b = await r.render(profileCard, data, { format: "webp", quality: Number.NaN, scale: 1.1 });
    expect([b.width, b.height]).toEqual([660, 374]);
  });

  test("JPEG corners sit on the matte, not black", async () => {
    const r = new NeviRenderer({ ...hermetic().options, matte: "#ffffff" });
    const result = await r.render(profileCard, sample.profile(IMG), { format: "jpeg" });
    expect(isJpeg(result.buffer)).toBe(true);
    const { data } = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });
    expect(Math.min(data[0]!, data[1]!, data[2]!)).toBeGreaterThan(240);
  });

  test("a hung fallback-font download times out only the renders that need it", async () => {
    const hang = (async (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))) as typeof fetch;
    // Several rounds: a concurrent Latin render once made takumi skip the CJK face about half
    // the time (different font lists on one native renderer), drawing NO GLYPH boxes instead.
    for (let round = 0; round < 4; round++) {
      const r = new NeviRenderer({ ...hermetic().options, concurrency: 1, fonts: { fallbacks: true, fetch: hang, resolve: stubResolve } });
      const started = performance.now();
      const cjk = r.render(profileCard, sample.profile(IMG, { displayName: "\u{65e5}\u{672c}\u{8a9e}" }), { timeoutMs: 300 });
      const latin = r.render(profileCard, sample.profile(IMG, { displayName: "latin" }));
      await expect(cjk).rejects.toBeInstanceOf(RenderTimeoutError);
      expect((await latin).warnings).toEqual([]);
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });
});

describe("security review fixes", () => {
  test("an SVG disguised as AVIF is rejected before decoding", async () => {
    const polyglot = '<!--ftypavif--><svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000"><rect width="100%" height="100%" fill="red"/></svg>';
    const routes = { ...IMAGE_ROUTES, "/poly.avif": () => new Response(polyglot, { headers: { "content-type": "image/avif" } }) };
    const r = new NeviRenderer({ ...hermetic().options, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const result = await r.render(profileCard, sample.profile(IMG, { background: { type: "image", imageUrl: `${IMG}poly.avif` } }));
    expect(result.warnings.some((w) => w.includes("unsupported_format"))).toBe(true);
    const dataUri = `data:image/avif;base64,${Buffer.from(polyglot).toString("base64")}`;
    const viaData = await r.render(profileCard, sample.profile(IMG, { avatarUrl: dataUri }));
    expect(viaData.warnings.some((w) => w.includes("unsupported_format"))).toBe(true);
  });

  test("JSON values with toString/valueOf keys warn instead of throwing", async () => {
    const trap = JSON.parse('{"toString": 1, "valueOf": 2}');
    const r = new NeviRenderer(hermetic().options);
    const profile = await r.render(profileCard, sample.profile(IMG, { level: trap, rank: trap, balance: trap }));
    expect(profile.warnings.length).toBeGreaterThan(0);
    const plot = { plotNumber: trap, totalSlots: trap, slots: [{ slotNumber: trap, state: trap, percentComplete: trap }], sprinklerPositions: [trap] };
    await r.render(farmCard, { plot, username: trap, totalPlots: trap } as never);
    await r.render(birdsEyeCard, { plots: [plot, trap], username: trap } as never);
  });

  test("a tiny GIF with many frames as an animated background is bounded in frames", async () => {
    const gif = await animatedGif(4, 2, 120);
    const store = new ImageStore({
      policy: { timeoutMs: 1000, maxBytes: 1 << 20, maxRedirects: 0, allowPrivateNetwork: false },
      cacheBytes: 1 << 26, cacheTtlMs: 60_000, negativeTtlMs: 1000, maxInputPixels: 25_000_000, maxFrames: 120, maxDurationMs: 4000,
    });
    const url = `data:image/gif;base64,${gif.toString("base64")}`;
    const outcome = await store.load({ url, width: 600, height: 340, fit: "cover", animated: true }, 2, true);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const pages = (await sharp(Buffer.from(outcome.image.data), { animated: true }).metadata()).pages ?? 1;
    // 24 MP of output frames at 1200x680 is 29 frames, not 120.
    expect(pages).toBeGreaterThan(1);
    expect(pages).toBeLessThanOrEqual(30);
  });
});

describe("visual review fixes", () => {
  test("text no font draws is dropped with a warning instead of drawn as boxes", async () => {
    const r = new NeviRenderer({ ...hermetic().options, emoji: false });
    const result = await r.render(profileCard, sample.profile(IMG, { displayName: "Nev \u{1F33B}" }));
    expect(result.warnings.some((w) => w.startsWith("text: dropped"))).toBe(true);
  });

  test("a lone pictograph in an emoji field gets emoji presentation", () => {
    const model = profileCard.normalize(sample.profile(IMG, { equippedBadges: [{ emoji: "\u2764", level: 1, color: "#e53935" }] }), () => {});
    expect(model.badges[0]!.kind).toBe("emoji");
  });

  test("numbers never round up past what they show", () => {
    expect(formatNumber(999_999_999)).toBe("999.9M");
    expect(formatNumber(999_999_999_999_999)).toBe("999.9T");
  });

  test("stray halfwidth sound marks become their spacing forms; real ones stay attached", () => {
    expect(sanitize.text("(\u{FF9F}\u{FF61}", 8)).toBe("(\u{309C}\u{FF61}");
    expect(sanitize.text("\u{FF8A}\u{FF9F}", 8)).toBe("\u{FF8A}\u{FF9F}");
  });

  test("RTL names are detected so the ellipsis keeps their start", () => {
    expect(sanitize.textDirection("\u0645\u062D\u0645\u062F abc")).toBe("rtl");
    expect(sanitize.textDirection("(\u05E9\u05DC\u05D5\u05DD)")).toBe("rtl");
    expect(sanitize.textDirection("Nev \u0645")).toBe("ltr");
    // Majority rule: one Arabic word in a mostly Latin name keeps it left to right.
    expect(sanitize.textDirection("\u0645\u0631 Nevulo")).toBe("ltr");
    expect(sanitize.textDirection("\u0645\u062D\u0645\u062F\u0645 ab")).toBe("rtl");
  });

  test("a box whose only text cannot be drawn keeps its box", async () => {
    const box = defineCard<null, null>({
      name: "box",
      width: 40,
      height: 40,
      normalize: () => null,
      render: () =>
        createElement("div", { style: { display: "flex", width: 40, height: 40, backgroundColor: "#ff0000" } }, "\u{10FFFD}"),
    });
    const r = new NeviRenderer({ ...hermetic().options, emoji: false });
    const result = await r.render(box, null);
    expect(result.warnings.some((w) => w.startsWith("text: dropped"))).toBe(true);
    const { data } = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2], data[3]]).toEqual([255, 0, 0, 255]);
  });

  test("emoji-presentation characters are left alone; text-default ones get FE0F", () => {
    expect(asEmoji("\u231A")).toBe("\u231A");
    expect(asEmoji("\u2764")).toBe("\u2764\uFE0F");
  });

  test("an animation over the byte budget comes back as a still PNG with a warning", async () => {
    const r = new NeviRenderer({ ...hermetic().options, animation: { maxBytes: 2048 } });
    const result = await r.render(profileCard, sample.profile(IMG, { avatarUrl: `${IMG}anim.gif` }), { animated: true });
    expect(result.animated).toBe(false);
    expect(result.format).toBe("png");
    expect(result.warnings.some((w) => w.startsWith("animation:"))).toBe(true);
    // The still has no matte: the rounded corner is transparent.
    const { data } = await sharp(result.buffer).raw().toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
  });

  test("animated backgrounds are opt-in", async () => {
    const r = new NeviRenderer(hermetic().options);
    const off = await r.render(profileCard, sample.profile(IMG, { avatarUrl: null, background: { type: "image", imageUrl: `${IMG}anim.gif` } }), { animated: true });
    expect(off.animated).toBe(false);
    const on = await r.render(profileCard, sample.profile(IMG, { avatarUrl: null, background: { type: "image", imageUrl: `${IMG}anim.gif`, animated: true } }), { animated: true });
    expect(on.animated).toBe(true);
  });
});

describe("farm cards as in 0.x", () => {
  const plot = (n: number, total = 4) => ({ plotNumber: n, totalSlots: total, slots: [] });

  test("plot 0 keeps its number, and a crop emoji string is cut without an ellipsis", () => {
    const warnings: string[] = [];
    const model = farmCard.normalize(
      { username: "a", totalPlots: 2, plot: { plotNumber: 0, totalSlots: 4, slots: [{ slotNumber: 1, state: "ready", percentComplete: 100, cropEmoji: "\u{1F33D}\u{1F33D}\u{1F33D}" }] } },
      (w) => warnings.push(w),
    );
    expect(model.plot.number).toBe(0);
    expect(model.plot.slots[0]!.emoji).toBe("\u{1F33D}\u{1F33D}");
    expect(warnings).toEqual([]);
  });

  test("bird's-eye counts every plot sent in \"+N more\", and skips entries that are not plots", () => {
    const many = birdsEyeCard.normalize({ username: "a", plots: Array.from({ length: 150 }, (_, i) => plot(i + 1)) }, () => {});
    expect(many.plots.length).toBe(9);
    expect(many.hidden).toBe(141);
    const warnings: string[] = [];
    const mixed = birdsEyeCard.normalize({ username: "a", plots: [null, 7, "x", plot(2)] as never }, (w) => warnings.push(w));
    expect(mixed.plots.map((p) => p.number)).toEqual([2]);
    expect(mixed.hidden).toBe(0);
    expect(warnings.filter((w) => w.includes("expected an object")).length).toBe(3);
    const farmWarnings: string[] = [];
    farmCard.normalize({ username: "a", totalPlots: 1, plot: "garbage" } as never, (w) => farmWarnings.push(w));
    expect(farmWarnings).toContain("plot: expected an object, ignored");
  });

  test("an image warning names a data URI without repeating all of it", async () => {
    const huge = `data:image/png;base64,${"A".repeat(200_000)}`;
    const r = new NeviRenderer(hermetic().options);
    const result = await r.render(farmCard, { username: "a", totalPlots: 1, plot: { plotNumber: 1, totalSlots: 4, slots: [{ slotNumber: 1, state: "ready", percentComplete: 100, cropImage: huge }] } });
    const warning = result.warnings.find((w) => w.startsWith("image crop:"));
    expect(warning).toBeDefined();
    expect(warning!.length).toBeLessThan(200);
  });
});

