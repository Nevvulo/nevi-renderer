// Golden image tests. Each case is rendered with a hermetic network (fixture images, stub Twemoji
// SVGs, no fallback font downloads) and compared with tests/goldens/<name>.png using pixelmatch.
// On failure the render and a diff go to tests/output/. Regenerate with UPDATE_GOLDENS=1 bun test.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { birdsEyeCard, farmCard, NeviRenderer, profileCard, type CardDefinition } from "../src";
import { forbidGlobalFetch, hermetic, IMG } from "./helpers";
import * as sample from "./samples";

const GOLDENS = new URL("./goldens/", import.meta.url).pathname;
const OUTPUT = new URL("./output/", import.meta.url).pathname;
const UPDATE = !!process.env.UPDATE_GOLDENS;
/** Share of pixels allowed to differ (anti-aliasing noise across CPUs and library versions). */
const MAX_DIFF_RATIO = 0.002;

let restoreFetch: () => void;
beforeAll(() => {
  restoreFetch = forbidGlobalFetch();
  mkdirSync(GOLDENS, { recursive: true });
});
afterAll(() => restoreFetch());

const h = hermetic();
const renderer = new NeviRenderer(h.options);

const badges = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    emoji: [sample.E.keyboard, sample.E.money, sample.E.fire, sample.E.star, sample.E.butterfly, sample.E.heart, sample.E.pink, sample.E.trans][i % 8]!,
    level: i % 6,
    color: ["#e53935", "#fb8c00", "#43a047", "#1e88e5", "#8e24aa"][i % 5]!,
  }));

// biome-ignore lint: heterogeneous card table
const cases: Array<[name: string, card: CardDefinition<any, any>, input: unknown]> = [
  ["profile-default", profileCard, sample.profile(IMG)],
  // Emoji inside text: their spacing and baseline in a name and a role.
  ["profile-emoji-text", profileCard, sample.profile(IMG, { displayName: "\u{1F525} Nevulo \u{1F525}\u2B50", roleName: "\u{1F33B} Mod \u{1F4B0}" })],
  [
    "profile-gradient",
    profileCard,
    sample.profile(IMG, {
      roleColor: 0x2b2d31,
      background: { type: "gradient", gradientFrom: "#1a1a2e", gradientTo: "#e94560", gradientDirection: "to bottom right" },
      rank: undefined,
    }),
  ],
  ["profile-image-bg", profileCard, sample.profile(IMG, { avatarUrl: `${IMG}avatar.webp`, background: { type: "image", imageUrl: `${IMG}background.jpg` } })],
  ["profile-light-bg", profileCard, sample.profile(IMG, { roleColor: "#ffd700", background: { type: "solid", color: "#f4f1ea" }, balance: undefined })],
  ["profile-many-badges", profileCard, sample.profile(IMG, { equippedBadges: badges(12), avatarUrl: null })],
  [
    "profile-long-name",
    profileCard,
    sample.profile(IMG, {
      displayName: "Maximilian Alexander Wolfeschlegelsteinhausenbergerdorff the Third",
      roleName: "Grand Supreme Overseer of the Eternal Midnight Garden Council",
      currentXp: 9_999_999,
      xpForNext: 10_000_000,
      totalXp: 123_456_789_012,
      balance: -42,
      rank: 1_234_567,
    }),
  ],
  ["farm-4", farmCard, sample.farm(4)],
  ["farm-16", farmCard, sample.farm(16, { plot: sample.plot(2, 16, [1, 4]) })],
  [
    "farm-36",
    farmCard,
    sample.farm(36, {
      plot: {
        ...sample.plot(3, 36, [1, 5, 9]),
        slots: [...sample.slots(35, 3), { slotNumber: 36, state: "ready", percentComplete: 100, cropImage: `${IMG}crop.png` }],
      },
      totalPlots: 9,
    }),
  ],
  ["birds-eye-1", birdsEyeCard, sample.birdsEye(1)],
  ["birds-eye-6", birdsEyeCard, sample.birdsEye(6)],
  ["birds-eye-18", birdsEyeCard, sample.birdsEye(18)],
];

function compare(name: string, actual: Buffer): void {
  const goldenPath = `${GOLDENS}${name}.png`;
  if (UPDATE || !existsSync(goldenPath)) {
    writeFileSync(goldenPath, actual);
    if (!UPDATE) console.warn(`golden ${name}.png was missing and has been written; review it`);
    return;
  }
  const expected = PNG.sync.read(readFileSync(goldenPath));
  const got = PNG.sync.read(actual);
  expect(`${got.width}x${got.height}`).toBe(`${expected.width}x${expected.height}`);
  const diff = new PNG({ width: expected.width, height: expected.height });
  const differing = pixelmatch(expected.data, got.data, diff.data, expected.width, expected.height, { threshold: 0.1 });
  const ratio = differing / (expected.width * expected.height);
  if (ratio > MAX_DIFF_RATIO) {
    mkdirSync(OUTPUT, { recursive: true });
    writeFileSync(`${OUTPUT}${name}.actual.png`, actual);
    writeFileSync(`${OUTPUT}${name}.diff.png`, PNG.sync.write(diff));
  }
  expect(ratio).toBeLessThanOrEqual(MAX_DIFF_RATIO);
}

describe("goldens", () => {
  for (const [name, card, input] of cases) {
    test(name, async () => {
      const result = await renderer.render(card, input);
      expect(result.format).toBe("png");
      // Goldens must be fully specified: no failed images or missing emoji.
      expect(result.warnings.filter((w) => !w.startsWith("displayName: truncated") && !w.startsWith("roleName: truncated"))).toEqual([]);
      compare(name, result.buffer);
    });
  }
});
