import { describe, expect, test } from "bun:test";
import { farmGrid, MAX_SLOTS, plotShape, QUADRANT_ORDER, slotPosition } from "../../src/cards/farm-layout";
import { normalizePlot } from "../../src/cards/farm-model";
import type { PlotData } from "../../src/types";

function collect() {
  const warnings: string[] = [];
  return { warnings, warn: (m: string) => warnings.push(m) };
}

describe("farm layout", () => {
  test("MAX_SLOTS is 36 and quadrants are distinct", () => {
    expect(MAX_SLOTS).toBe(36);
    expect(new Set(QUADRANT_ORDER.map(([r, c]) => `${r},${c}`)).size).toBe(9);
  });

  test("slot positions are unique and inside the plot shape for every size 1..36", () => {
    for (let total = 1; total <= 36; total++) {
      const shape = plotShape(total);
      expect(shape.quadrants).toBe(Math.ceil(total / 4));
      const seen = new Set<string>();
      for (let slot = 1; slot <= total; slot++) {
        const pos = slotPosition(slot)!;
        expect(pos).not.toBeNull();
        expect(pos.row).toBeGreaterThanOrEqual(0);
        expect(pos.col).toBeGreaterThanOrEqual(0);
        expect(pos.row).toBeLessThan(shape.rows);
        expect(pos.col).toBeLessThan(shape.columns);
        expect(pos.quadrant).toBeLessThanOrEqual(shape.quadrants);
        seen.add(`${pos.row},${pos.col}`);
      }
      expect(seen.size).toBe(total);
    }
  });

  test("quadrants fill 2x2 -> 4x2 -> 4x4 -> 6x4 -> 6x6", () => {
    expect([4, 8, 16, 24, 36].map((n) => plotShape(n)).map((s) => `${s.columns}x${s.rows}`)).toEqual(["2x2", "4x2", "4x4", "6x4", "6x6"]);
    expect(slotPosition(1)).toEqual({ row: 0, col: 0, quadrant: 1 });
    expect(slotPosition(4)).toEqual({ row: 1, col: 1, quadrant: 1 });
    expect(slotPosition(5)).toEqual({ row: 0, col: 2, quadrant: 2 });
    expect(slotPosition(36)).toEqual({ row: 5, col: 5, quadrant: 9 });
  });

  test("slots outside 1..36 have no position", () => {
    for (const bad of [0, -1, 37, 1.5, NaN, Infinity, 1e9]) expect(slotPosition(bad)).toBeNull();
  });

  test("plotShape clamps sizes", () => {
    expect(plotShape(0)).toEqual({ quadrants: 0, columns: 2, rows: 2 });
    expect(plotShape(-5)).toEqual({ quadrants: 0, columns: 2, rows: 2 });
    expect(plotShape(1e9)).toEqual({ quadrants: 9, columns: 6, rows: 6 });
    expect(plotShape(Infinity)).toEqual({ quadrants: 9, columns: 6, rows: 6 });
  });

  // plotShape(NaN): see tests/regressions.test.ts.

  test("tile grids fit the box, with the original tile sizes", () => {
    for (const total of [1, 4, 5, 8, 9, 16, 17, 24, 25, 36]) {
      const { columns, rows } = plotShape(total);
      const grid = farmGrid(columns, rows);
      expect(grid.width).toBeLessThanOrEqual(540);
      expect(grid.height).toBeLessThanOrEqual(280);
      expect(grid.width).toBe(columns * grid.tile + (columns - 1) * grid.gap);
    }
    expect(farmGrid(2, 2).tile).toBe(72);
    expect(farmGrid(4, 4).tile).toBe(64);
    expect(farmGrid(6, 6).tile).toBe(40);
  });
});

describe("normalizePlot", () => {
  test("out-of-range, non-integer and duplicate slots are dropped with warnings", () => {
    const { warnings, warn } = collect();
    const plot = normalizePlot(
      {
        plotNumber: 1,
        totalSlots: 8,
        slots: [
          { slotNumber: 1, state: "ready", percentComplete: 100, cropEmoji: "a" },
          { slotNumber: 1, state: "growing", percentComplete: 10 },
          { slotNumber: 9, state: "ready", percentComplete: 100 },
          { slotNumber: 37, state: "ready", percentComplete: 100 },
          { slotNumber: 0, state: "ready", percentComplete: 100 },
          { slotNumber: -1, state: "ready", percentComplete: 100 },
          { slotNumber: 2.5, state: "ready", percentComplete: 100 },
          { slotNumber: NaN, state: "ready", percentComplete: 100 },
          { slotNumber: "3" as unknown as number, state: "growing", percentComplete: 40 },
          null as unknown as PlotData["slots"][number],
        ],
      },
      warn,
    );
    expect(plot.slots).toHaveLength(8);
    expect(plot.slots.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(plot.slots[0]!.state).toBe("ready");
    expect(plot.slots[2]).toMatchObject({ state: "growing", percent: 40 });
    expect(plot.ready).toBe(1);
    expect(plot.planted).toBe(2);
    expect(warnings.filter((w) => w.includes("duplicate"))).toHaveLength(1);
    expect(warnings.filter((w) => w.includes("outside"))).toHaveLength(6);
  });

  test("states and percentages are validated", () => {
    const { warnings, warn } = collect();
    const plot = normalizePlot(
      {
        plotNumber: 1,
        totalSlots: 4,
        slots: [
          { slotNumber: 1, state: "burning" as "ready", percentComplete: 50 },
          { slotNumber: 2, state: "growing", percentComplete: NaN },
          { slotNumber: 3, state: "growing", percentComplete: 1e9 },
          { slotNumber: 4, state: "ready", percentComplete: -5 },
        ],
      },
      warn,
    );
    expect(plot.slots.map((s) => [s.state, s.percent])).toEqual([
      ["empty", 50],
      ["growing", 0],
      ["growing", 100],
      ["ready", 100],
    ]);
    expect(warnings.length).toBeGreaterThanOrEqual(3);
  });

  test("hostile totalSlots clamp quickly", () => {
    for (const [input, expected] of [
      [Infinity, 0],
      [-Infinity, 0],
      [NaN, 0],
      [1e9, 36],
      [Number.MAX_SAFE_INTEGER, 36],
      [-3, 0],
      [7.9, 7],
      ["12", 12],
      [undefined, 0],
    ] as const) {
      const started = performance.now();
      const plot = normalizePlot({ plotNumber: 1, totalSlots: input as number, slots: [] }, () => {});
      expect(performance.now() - started).toBeLessThan(50);
      expect(plot.totalSlots).toBe(expected);
      expect(plot.slots).toHaveLength(expected);
      expect(Number.isFinite(plot.quadrants)).toBe(true);
    }
  });

  test("huge slot lists are capped", () => {
    const { warnings, warn } = collect();
    const slots = Array.from({ length: 100_000 }, (_, i) => ({ slotNumber: (i % 36) + 1, state: "ready" as const, percentComplete: 100 }));
    const started = performance.now();
    const plot = normalizePlot({ plotNumber: 1, totalSlots: 36, slots }, warn);
    expect(performance.now() - started).toBeLessThan(200);
    expect(plot.ready).toBe(36);
    expect(warnings.some((w) => w.includes("only the first 72"))).toBe(true);
  });

  test("sprinklers only on quadrants the plot has", () => {
    const { warnings, warn } = collect();
    const plot = normalizePlot({ plotNumber: 1, totalSlots: 8, slots: [], sprinklerPositions: [1, 2, 2, 3, 9, 0, 1.5, NaN, -1] }, warn);
    expect(plot.quadrants).toBe(2);
    expect(plot.sprinklers).toEqual([1, 2]);
    expect(warnings.filter((w) => w.includes("sprinkler"))).toHaveLength(6);

    const full = normalizePlot({ plotNumber: 1, totalSlots: 36, slots: [], sprinklerPositions: [1, 5, 9] }, () => {});
    expect(full.sprinklers).toEqual([1, 5, 9]);
    const none = normalizePlot({ plotNumber: 1, totalSlots: 0, slots: [], sprinklerPositions: [1] }, () => {});
    expect(none.sprinklers).toEqual([]);
  });

  test("missing input gives an empty plot", () => {
    const plot = normalizePlot(undefined, () => {});
    expect(plot).toMatchObject({ number: 1, totalSlots: 0, slots: [], sprinklers: [], ready: 0, planted: 0 });
  });
});
