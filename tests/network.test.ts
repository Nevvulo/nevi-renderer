// Network smoke test: real Twemoji from jsDelivr and real Noto fallback fonts.
// Skipped unless NEVI_NETWORK_TESTS=1, so the default suite stays hermetic.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { farmCard, NeviRenderer, profileCard, type ProfileData } from "../src";
import { pngSize } from "./helpers";

const enabled = process.env.NEVI_NETWORK_TESTS === "1";

const data = (displayName: string, roleName: string): ProfileData => ({
  displayName,
  roleName,
  roleColor: "#9074f2",
  avatarUrl: null,
  level: 7,
  currentXp: 10,
  xpForNext: 100,
  totalXp: 1000,
  background: { type: "default" },
  equippedBadges: [
    { emoji: "\u{1f3f3}\u{fe0f}\u{200d}\u{26a7}\u{fe0f}", level: 2, color: "#5bcefa" },
    { emoji: "\u{1fa77}", level: 1, color: "#f5a9b8" },
    { emoji: "\u{2764}\u{fe0f}\u{200d}\u{1f525}", level: 3, color: "#e53935" },
  ],
});

describe.skipIf(!enabled)("network", () => {
  test("CJK, Arabic and Devanagari text with real Twemoji", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "nevi-fonts-"));
    try {
      const online = new NeviRenderer({ fonts: { cacheDir } });
      const offline = new NeviRenderer({ fonts: { fallbacks: false }, emoji: false });
      for (const [name, role] of [
        ["\u{65e5}\u{672c}\u{8a9e}\u{306e}\u{540d}\u{524d} \u{d55c}\u{ad6d}\u{c5b4}", "\u{4e2d}\u{6587}\u{89d2}\u{8272}"],
        ["\u{645}\u{631}\u{62d}\u{628}\u{627} \u{628}\u{627}\u{644}\u{639}\u{627}\u{644}\u{645}", "\u{645}\u{634}\u{631}\u{641}"],
        ["\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} \u{926}\u{941}\u{928}\u{93f}\u{92f}\u{93e}", "\u{938}\u{926}\u{938}\u{94d}\u{92f}"],
      ]) {
        const result = await online.render(profileCard, data(name!, role!), { timeoutMs: 60_000 });
        expect(result.warnings).toEqual([]);
        expect(pngSize(result.buffer)).toEqual({ width: 1200, height: 680 });
        // Without fallback fonts and Twemoji the same card must look different (tofu, text emoji).
        const bare = await offline.render(profileCard, data(name!, role!));
        expect(Buffer.compare(result.buffer, bare.buffer)).not.toBe(0);
      }
      expect(online.stats().emoji.entries).toBeGreaterThanOrEqual(3);
      // Fallback fonts were downloaded and kept.
      expect(readdirSync(cacheDir).filter((f) => f.endsWith(".ttf")).length).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }, 120_000);

  test("concurrent cold renders that need the same fallback face all draw it", async () => {
    const name = "\u{65e5}\u{672c}\u{8a9e}\u{30e6}\u{30fc}\u{30b6}\u{30fc}";
    const reference = new NeviRenderer({ emoji: false });
    await reference.render(profileCard, data(name, "role"), { timeoutMs: 60_000 });
    const expected = (await reference.render(profileCard, data(name, "role"))).buffer;
    // takumi once drew NO GLYPH boxes for about one in a hundred of these (a cold-load race).
    for (let round = 0; round < 4; round++) {
      const r = new NeviRenderer({ emoji: false });
      const results = await Promise.all(
        Array.from({ length: 16 }, (_, i) => r.render(profileCard, data(i % 2 ? `latin ${i}` : name, "role"), { timeoutMs: 60_000 })),
      );
      for (let i = 0; i < results.length; i += 2) expect(Buffer.compare(results[i]!.buffer, expected)).toBe(0);
    }
  }, 120_000);

  test("farm crops as real Twemoji", async () => {
    const r = new NeviRenderer({ fonts: { fallbacks: false } });
    const result = await r.render(farmCard, {
      username: "net",
      totalPlots: 1,
      plot: {
        plotNumber: 1,
        totalSlots: 4,
        slots: [
          { slotNumber: 1, state: "ready", percentComplete: 100, cropEmoji: "\u{1f33d}" },
          { slotNumber: 2, state: "growing", percentComplete: 40, cropEmoji: "\u{1f955}" },
        ],
      },
    }, { timeoutMs: 30_000 });
    expect(result.warnings).toEqual([]);
  }, 60_000);
});
