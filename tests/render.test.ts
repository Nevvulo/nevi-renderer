// End-to-end renders with a hermetic network: stub fetch for images and emoji, stub DNS, no font
// downloads. The real global fetch is replaced with one that fails the test if anything uses it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import sharp from "sharp";
import {
  birdsEyeCard,
  configureDefaultRenderer,
  createRenderer,
  farmCard,
  NeviRenderer,
  profileCard,
  QueueFullError,
  renderBirdsEyePNG,
  renderBirdsEyeSVG,
  renderFarmPNG,
  renderFarmSVG,
  renderProfilePNG,
  renderProfileSVG,
  RenderTimeoutError,
  type BirdsEyeData,
  type FarmData,
  type ProfileData,
  type RenderResult,
} from "../src";
import { forbidGlobalFetch, hermetic, IMG, INTERNAL, isGif, isJpeg, isPng, isWebp, pngSize, webpChunks } from "./helpers";
import * as sample from "./samples";

let restoreFetch: () => void;
beforeAll(() => {
  restoreFetch = forbidGlobalFetch();
});
afterAll(() => restoreFetch());

const h = hermetic();
const renderer = new NeviRenderer(h.options);

function expectPng(result: RenderResult, width: number, height: number) {
  expect(result.format).toBe("png");
  expect(result.mimeType).toBe("image/png");
  expect(isPng(result.buffer)).toBe(true);
  expect(pngSize(result.buffer)).toEqual({ width, height });
  expect(result.width).toBe(width);
  expect(result.height).toBe(height);
  expect(result.animated).toBe(false);
}

describe("built-in cards", () => {
  test("profile renders 1200x680 at the default scale", async () => {
    const result = await renderer.render(profileCard, sample.profile(IMG));
    expectPng(result, 1200, 680);
    expect(result.warnings).toEqual([]);
    expect(result.elapsedMs).toBeGreaterThan(0);
  });

  test("farm renders 1200x800", async () => {
    const result = await renderer.render(farmCard, sample.farm(16, { plot: sample.plot(1, 16, [1, 3]) }));
    expectPng(result, 1200, 800);
    expect(result.warnings).toEqual([]);
  });

  test("birds-eye renders 1200x800", async () => {
    const result = await renderer.render(birdsEyeCard, sample.birdsEye(6));
    expectPng(result, 1200, 800);
    expect(result.warnings).toEqual([]);
  });

  test("scale changes the pixel size", async () => {
    expectPng(await renderer.render(profileCard, sample.profile(IMG), { scale: 1 }), 600, 340);
    expectPng(await renderer.render(farmCard, sample.farm(4), { scale: 0.5 }), 300, 200);
  });

  test("emoji are fetched through the injected emoji fetch, images through the image fetch", async () => {
    const local = hermetic();
    const r = new NeviRenderer(local.options);
    await r.render(profileCard, sample.profile(IMG));
    expect(local.images.calls).toEqual([`${IMG}avatar.png`]);
    expect(local.emoji.calls.map((u) => u.split("/").pop()).sort()).toEqual(["1f4b0.svg", "1f525.svg", "2328.svg"]);
    // Cached: a second render fetches nothing.
    await r.render(profileCard, sample.profile(IMG));
    expect(local.images.calls).toHaveLength(1);
    expect(local.emoji.calls).toHaveLength(3);
    expect(r.stats()).toMatchObject({ rendered: 2, failed: 0, running: 0, queued: 0 });
  });

  test("emoji: false draws no emoji images and fetches nothing", async () => {
    const local = hermetic({ emoji: false });
    const result = await new NeviRenderer(local.options).render(profileCard, sample.profile(IMG));
    expectPng(result, 1200, 680);
    expect(local.emoji.calls).toEqual([]);
  });

  test("background images, WebP avatars and crop images load", async () => {
    const local = hermetic();
    const r = new NeviRenderer(local.options);
    const profile = await r.render(profileCard, sample.profile(IMG, { avatarUrl: `${IMG}avatar.webp`, background: { type: "image", imageUrl: `${IMG}background.jpg` } }));
    expect(profile.warnings).toEqual([]);
    const farm = await r.render(farmCard, { username: "x", totalPlots: 1, plot: { plotNumber: 1, totalSlots: 4, slots: [{ slotNumber: 1, state: "ready", percentComplete: 100, cropImage: `${IMG}crop.png` }] } });
    expect(farm.warnings).toEqual([]);
    expect(local.images.calls.sort()).toEqual([`${IMG}avatar.webp`, `${IMG}background.jpg`, `${IMG}crop.png`].sort());
  });

  test("data: URI avatars are accepted", async () => {
    const uri = `data:image/png;base64,${(await Bun.file(new URL("./fixtures/avatar.png", import.meta.url)).bytes()).toBase64()}`;
    const result = await renderer.render(profileCard, sample.profile(IMG, { avatarUrl: uri }));
    expect(result.warnings).toEqual([]);
  });
});

describe("hostile input", () => {
  const nasty = [NaN, Infinity, -Infinity, "NaN", "1e999", null, {}, []] as unknown as number[];
  const any = <T>(v: unknown) => v as T;

  test("profile: long names, 50 badges, non-finite numbers, CSS injection", async () => {
    const data = any<ProfileData>({
      displayName: "W".repeat(90) + "\u{202e}" + "a\u{301}\u{302}\u{303}\u{304}\u{305}\u{306}\u{307}".repeat(20),
      roleColor: "red; background:url(http://127.0.0.1/)",
      roleName: "R".repeat(500),
      avatarUrl: "javascript:alert(1)",
      level: NaN,
      currentXp: Infinity,
      xpForNext: -Infinity,
      totalXp: "1e999",
      progress: NaN,
      balance: Infinity,
      rank: -5,
      currencySymbol: "\u{0}\u{202e}ZZZZZZZZ",
      background: {
        type: "gradient",
        gradientFrom: "#000), url(http://127.0.0.1/)",
        gradientTo: "rgb(1,2,3) url(x)",
        gradientDirection: "to right, #000), url(http://127.0.0.1/)",
      },
      equippedBadges: Array.from({ length: 50 }, (_, i) => ({
        emoji: i % 5 === 0 ? "<:x:123456789012345678>" : i % 5 === 1 ? "" : sample.E.fire,
        level: nasty[i % nasty.length],
        color: i % 2 ? "url(x)" : 0x9074f2,
        imageUrl: i % 7 === 0 ? "http://169.254.169.254/latest/meta-data/" : undefined,
      })),
    });
    const result = await renderer.render(profileCard, data);
    expectPng(result, 1200, 680);
    const w = result.warnings.join("\n");
    expect(w).toContain("displayName: truncated");
    expect(w).toContain("roleColor: not a colour");
    expect(w).toContain("background.gradientFrom: not a colour");
    expect(w).toContain("background.gradientTo: not a colour");
    expect(w).toContain("background.gradientDirection: unsupported");
    expect(w).toContain("avatarUrl:");
    expect(w).toContain("currentXp:");
    expect(w).toContain("image badge0: blocked");

    // Nothing from the input reaches the layout as CSS.
    const svg = await renderer.renderSvg(profileCard, data);
    expect(svg).not.toContain("127.0.0.1");
    expect(svg).not.toContain("url(x)");
    expect(h.images.calls.some((u) => u.includes("127.0.0.1") || u.includes("169.254"))).toBe(false);
  });

  test("profile: completely wrong shapes", async () => {
    for (const data of [{}, { equippedBadges: "nope", background: "red" }, { background: { type: "image", imageUrl: 42 } }, null]) {
      const result = await renderer.render(profileCard, any<ProfileData>(data));
      expectPng(result, 1200, 680);
    }
  });

  test("farm: 40 slots, out-of-range and duplicate slots, NaN everywhere", async () => {
    const slots = [
      ...sample.slots(40),
      { slotNumber: 1, state: "ready", percentComplete: 100 },
      { slotNumber: Infinity, state: "ready", percentComplete: 100 },
      { slotNumber: 3, state: "exploded", percentComplete: NaN, cropEmoji: "\u{1f525}".repeat(50), cropImage: "file:///etc/passwd" },
    ];
    const data = any<FarmData>({
      username: "\u{202e}".repeat(10) + "F".repeat(200),
      totalPlots: NaN,
      plot: { plotNumber: Infinity, totalSlots: 1e9, slots, sprinklerPositions: [0, 10, NaN, 1, 1, 9] },
    });
    const result = await renderer.render(farmCard, data);
    expectPng(result, 1200, 800);
    const w = result.warnings.join("\n");
    expect(w).toContain("plot.totalSlots");
    expect(w).toContain("outside 1..36");
    expect(w).toContain("duplicate slot 1");
    expect(w).toContain("username: truncated");
    expect(w).toContain("totalPlots");
  });

  test("farm: legacy flat shape and empty input", async () => {
    expectPng(await renderer.render(farmCard, any<FarmData>({ username: "Old", totalPlots: 1, slots: sample.slots(8), totalSlots: 8 })), 1200, 800);
    expectPng(await renderer.render(farmCard, any<FarmData>({})), 1200, 800);
    expectPng(await renderer.render(farmCard, any<FarmData>({ plot: { totalSlots: 0, slots: [] } })), 1200, 800);
  });

  test("birds-eye: 40 plots, hostile plots", async () => {
    const plots = Array.from({ length: 40 }, (_, i) =>
      i % 4 === 0 ? { plotNumber: NaN, totalSlots: Infinity, slots: "x" } : i % 4 === 1 ? null : sample.plot(i + 1, (i * 7) % 37),
    );
    const result = await renderer.render(birdsEyeCard, any<BirdsEyeData>({ username: "B".repeat(100), plots }));
    expectPng(result, 1200, 800);
    expect(result.warnings.length).toBeGreaterThan(0);
    expectPng(await renderer.render(birdsEyeCard, any<BirdsEyeData>({ plots: [] })), 1200, 800);
    expectPng(await renderer.render(birdsEyeCard, any<BirdsEyeData>(undefined)), 1200, 800);
  });
});

describe("image safety", () => {
  const avatar = async (avatarUrl: string, extra = {}) => {
    const local = hermetic(extra);
    const result = await new NeviRenderer(local.options).render(profileCard, sample.profile(IMG, { avatarUrl, equippedBadges: [] }));
    expectPng(result, 1200, 680);
    return { result, calls: local.images.calls };
  };

  test("an avatar on a loopback address is blocked and the card still renders", async () => {
    const { result, calls } = await avatar("http://127.0.0.1/avatar.png");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toStartWith("image avatar: blocked:");
    expect(result.warnings[0]).toContain("127.0.0.1");
    expect(calls).toEqual([]);
  });

  test("cloud metadata, IPv6-mapped loopback, private DNS and redirects into them are blocked", async () => {
    for (const url of ["http://169.254.169.254/latest/meta-data/", "http://[::ffff:127.0.0.1]/a.png", `${INTERNAL}avatar.png`]) {
      const { result, calls } = await avatar(url);
      expect(result.warnings[0]).toStartWith("image avatar: blocked:");
      expect(calls).toEqual([]);
    }
    for (const url of [`${IMG}to-metadata`, `${IMG}to-internal`]) {
      const { result, calls } = await avatar(url);
      expect(result.warnings[0]).toStartWith("image avatar: blocked:");
      expect(calls).toEqual([url]);
    }
  });

  test("allowedHosts limits image hosts", async () => {
    const { result, calls } = await avatar(`${IMG}avatar.png`, { images: { allowedHosts: ["cdn.discordapp.com"] } });
    expect(result.warnings[0]).toContain("not in allowedHosts");
    expect(calls).toEqual([]);
  });

  test("an SVG served as an avatar is rejected", async () => {
    const { result } = await avatar(`${IMG}avatar.svg`);
    expect(result.warnings).toEqual(["image avatar: unsupported_format"]);
    expect((await avatar(`${IMG}html`)).result.warnings).toEqual(["image avatar: unsupported_format"]);
  });

  test("an SVG data: URI is rejected", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64");
    const { result } = await avatar(`data:image/svg+xml;base64,${svg}`);
    expect(result.warnings).toEqual(["image avatar: unsupported_format"]);
  });

  test("a decompression bomb is rejected by the pixel limit", async () => {
    const { result } = await avatar(`${IMG}bomb.png`);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("pixel limit");
  });

  test("maxInputPixels applies to ordinary images too", async () => {
    const { result } = await avatar(`${IMG}avatar.png`, { images: { maxInputPixels: 64 * 64 } });
    expect(result.warnings[0]).toContain("pixel limit");
  });

  test("an oversized download is rejected by maxBytes", async () => {
    const { result } = await avatar(`${IMG}avatar.png`, { images: { maxBytes: 1000 } });
    expect(result.warnings[0]).toStartWith("image avatar: too_large");
  });

  test("a 404 avatar falls back to initials", async () => {
    const { result } = await avatar(`${IMG}missing.png`);
    expect(result.warnings[0]).toStartWith("image avatar: http_status");
  });

  test("a hanging image download times out without failing the card", async () => {
    const started = performance.now();
    const { result } = await avatar(`${IMG}hang`, { images: { timeoutMs: 100 } });
    expect(result.warnings[0]).toStartWith("image avatar: timeout");
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("output formats", () => {
  const gifAvatar = sample.profile(IMG, { avatarUrl: `${IMG}anim.gif`, equippedBadges: [] });

  test("an animated GIF avatar produces animated WebP by default", async () => {
    const result = await renderer.render(profileCard, gifAvatar, { animated: true });
    expect(result.animated).toBe(true);
    expect(result.format).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(isWebp(result.buffer)).toBe(true);
    const chunks = webpChunks(result.buffer);
    expect(chunks).toContain("ANIM");
    expect(chunks.filter((c) => c === "ANMF").length).toBeGreaterThan(1);
    const meta = await sharp(result.buffer, { animated: true }).metadata();
    expect(meta.width).toBe(1200);
    expect(meta.pageHeight).toBe(680);
    expect(meta.pages).toBeGreaterThan(1);
  });

  test("animation.format gif produces an animated GIF", async () => {
    const local = hermetic({ animation: { format: "gif" } });
    const result = await new NeviRenderer(local.options).render(profileCard, gifAvatar, { animated: true });
    expect(result.animated).toBe(true);
    expect(result.format).toBe("gif");
    expect(result.mimeType).toBe("image/gif");
    expect(isGif(result.buffer)).toBe(true);
    const meta = await sharp(result.buffer, { animated: true }).metadata();
    expect(meta.pages).toBeGreaterThan(1);
    expect(meta.width).toBe(1200);
  });

  test("animatedFormat per render overrides the default", async () => {
    const result = await renderer.render(profileCard, gifAvatar, { animated: true, animatedFormat: "gif", scale: 1 });
    expect(result.format).toBe("gif");
    expect(isGif(result.buffer)).toBe(true);
  });

  test("an animated avatar without animated: true is a still PNG", async () => {
    const result = await renderer.render(profileCard, gifAvatar);
    expectPng(result, 1200, 680);
  });

  test("animated: true with only still images is a still PNG", async () => {
    const result = await renderer.render(profileCard, sample.profile(IMG), { animated: true });
    expectPng(result, 1200, 680);
  });

  test("static WebP", async () => {
    const result = await renderer.render(profileCard, sample.profile(IMG), { format: "webp" });
    expect(result.format).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(isWebp(result.buffer)).toBe(true);
    expect(webpChunks(result.buffer)).not.toContain("ANIM");
    const meta = await sharp(result.buffer).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 680]);
  });

  test("JPEG", async () => {
    const result = await renderer.render(farmCard, sample.farm(8), { format: "jpeg", quality: 60 });
    expect(result.format).toBe("jpeg");
    expect(result.mimeType).toBe("image/jpeg");
    expect(isJpeg(result.buffer)).toBe(true);
    const meta = await sharp(result.buffer).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 800]);
  });

  test("renderer-wide default format", async () => {
    const local = hermetic({ format: "webp" });
    const result = await new NeviRenderer(local.options).render(farmCard, sample.farm(4));
    expect(result.format).toBe("webp");
    expect(isWebp(result.buffer)).toBe(true);
  });
});

describe("cancellation and load shedding", () => {
  test("an abort signal rejects with its reason", async () => {
    const controller = new AbortController();
    const reason = new Error("interaction expired");
    const promise = renderer.render(profileCard, sample.profile(IMG, { avatarUrl: `${IMG}hang` }), { signal: controller.signal });
    setTimeout(() => controller.abort(reason), 20);
    await expect(promise).rejects.toBe(reason);
  });

  test("an already-aborted signal rejects", async () => {
    const controller = new AbortController();
    controller.abort();
    const error = await renderer.render(farmCard, sample.farm(4), { signal: controller.signal }).catch((e) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  test("timeoutMs rejects with RenderTimeoutError", async () => {
    const local = hermetic({ images: { timeoutMs: 10_000 } });
    const r = new NeviRenderer(local.options);
    const started = performance.now();
    const error = await r.render(profileCard, sample.profile(IMG, { avatarUrl: `${IMG}hang` }), { timeoutMs: 100 }).catch((e) => e);
    expect(error).toBeInstanceOf(RenderTimeoutError);
    expect((error as RenderTimeoutError).timeoutMs).toBe(100);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(r.stats().failed).toBe(1);
    // The aborted download is not cached as a failure: the next render can still use the URL.
    expect(r.stats().images.entries).toBe(0);
  });

  test("renderer-wide timeoutMs", async () => {
    const local = hermetic({ timeoutMs: 80, images: { timeoutMs: 10_000 } });
    const error = await new NeviRenderer(local.options).render(profileCard, sample.profile(IMG, { avatarUrl: `${IMG}hang` })).catch((e) => e);
    expect(error).toBeInstanceOf(RenderTimeoutError);
  });

  test("QueueFullError when more renders wait than maxQueue allows", async () => {
    const local = hermetic({ concurrency: 1, maxQueue: 1 });
    const r = new NeviRenderer(local.options);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => r.render(farmCard, sample.farm(36))));
    const rejected = results.filter((x) => x.status === "rejected") as PromiseRejectedResult[];
    const fulfilled = results.filter((x) => x.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(2);
    expect(rejected.length).toBeGreaterThan(0);
    for (const x of rejected) expect(x.reason).toBeInstanceOf(QueueFullError);
    expect(r.stats()).toMatchObject({ running: 0, queued: 0 });
  });
});

describe("one-call helpers", () => {
  beforeAll(() => configureDefaultRenderer(hermetic().options));

  test("renderProfilePNG / renderFarmPNG / renderBirdsEyePNG", async () => {
    const p = await renderProfilePNG(sample.profile(IMG));
    expect(Buffer.isBuffer(p)).toBe(true);
    expect(pngSize(p)).toEqual({ width: 1200, height: 680 });
    expect(pngSize(await renderFarmPNG(sample.farm(36)))).toEqual({ width: 1200, height: 800 });
    expect(pngSize(await renderBirdsEyePNG(sample.birdsEye(3)))).toEqual({ width: 1200, height: 800 });
  });

  test("helpers always return PNG, even with an animated avatar", async () => {
    const p = await renderProfilePNG(sample.profile(IMG, { avatarUrl: `${IMG}anim.gif` }), { animated: true, format: "webp" } as never);
    expect(isPng(p)).toBe(true);
  });

  test("renderProfileSVG and friends return SVG documents", async () => {
    for (const svg of [await renderProfileSVG(sample.profile(IMG)), await renderFarmSVG(sample.farm(8)), await renderBirdsEyeSVG(sample.birdsEye(2))]) {
      expect(svg).toStartWith("<svg");
      expect(svg.trimEnd()).toEndWith("</svg>");
    }
  });

  test("createRenderer returns a working renderer", async () => {
    const r = createRenderer(hermetic().options);
    expect(r).toBeInstanceOf(NeviRenderer);
    expectPng(await r.render(farmCard, sample.farm(4)), 1200, 800);
  });
});
