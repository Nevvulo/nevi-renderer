// Sample card data shared by the render tests, goldens and scripts/test-render.ts.
// Emoji are written as \u{...} escapes so the source stays ASCII.
import type { BirdsEyeData, FarmData, PlotData, ProfileData, SlotData } from "../src";

export const E = {
  keyboard: "\u{2328}\u{fe0f}",
  money: "\u{1f4b0}",
  fire: "\u{1f525}",
  star: "\u{2b50}",
  corn: "\u{1f33d}",
  butterfly: "\u{1f98b}",
  heart: "\u{2764}\u{fe0f}",
  pink: "\u{1fa77}",
  trans: "\u{1f3f3}\u{fe0f}\u{200d}\u{26a7}\u{fe0f}",
  tomato: "\u{1f345}",
  carrot: "\u{1f955}",
} as const;

export function profile(imgBase: string, overrides: Partial<ProfileData> = {}): ProfileData {
  return {
    displayName: "Nevulo",
    roleColor: "#9074f2",
    roleName: "Super Legend II",
    avatarUrl: `${imgBase}avatar.png`,
    level: 42,
    currentXp: 3_720,
    xpForNext: 8_100,
    totalXp: 847_250,
    background: { type: "default" },
    equippedBadges: [
      { emoji: E.keyboard, level: 3, color: "#e53935" },
      { emoji: E.money, level: 2, color: "#fb8c00" },
      { emoji: E.fire, level: 1, color: "#43a047" },
    ],
    balance: 124_500,
    rank: 7,
    ...overrides,
  };
}

const CROPS = [E.corn, E.tomato, E.carrot];

export function slots(count: number, seed = 0): SlotData[] {
  return Array.from({ length: count }, (_, i) => {
    const state = (["empty", "growing", "ready"] as const)[(i + seed) % 3]!;
    return {
      slotNumber: i + 1,
      state,
      percentComplete: state === "growing" ? ((i + 1) * 23) % 100 : state === "ready" ? 100 : 0,
      ...(state === "empty" ? {} : { cropEmoji: CROPS[Math.floor((i + seed) / 3) % CROPS.length], cropName: "Crop" }),
    };
  });
}

export function plot(plotNumber: number, totalSlots: number, sprinklerPositions?: number[]): PlotData {
  return { plotNumber, totalSlots, slots: slots(totalSlots, plotNumber), ...(sprinklerPositions ? { sprinklerPositions } : {}) };
}

export function farm(totalSlots: number, overrides: Partial<FarmData> = {}): FarmData {
  return { plot: plot(1, totalSlots), username: "Nevulo", totalPlots: 3, ...overrides };
}

export function birdsEye(count: number): BirdsEyeData {
  const sizes = [4, 16, 36, 8, 24, 12];
  return { username: "Nevulo", plots: Array.from({ length: count }, (_, i) => plot(i + 1, sizes[i % sizes.length]!, i % 4 === 2 ? [1] : undefined)) };
}
