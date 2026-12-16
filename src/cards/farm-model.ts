import { asEmoji } from "../core/emoji";
import { describe, finite, imageUrl, integer, list, oneOf, text, toNumber, type Warn } from "../core/sanitize";
import type { PlotData, SlotData, SlotState } from "../types";
import { MAX_SLOTS, plotShape, slotPosition } from "./farm-layout";

export interface SlotModel {
  number: number;
  state: SlotState;
  emoji: string;
  image: string | null;
  name: string;
  percent: number;
}

export interface PlotModel {
  number: number;
  totalSlots: number;
  quadrants: number;
  columns: number;
  rows: number;
  /** Indexed by slot number - 1; always `totalSlots` long. */
  slots: SlotModel[];
  sprinklers: number[];
  ready: number;
  planted: number;
}

const STATES: readonly SlotState[] = ["empty", "growing", "ready"];
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The first `n` graphemes, cut without an ellipsis: the tile clips a crop like 0.x did. */
function firstGraphemes(value: string, n: number): string {
  let out = "";
  let count = 0;
  for (const { segment } of graphemes.segment(value)) {
    if (count++ === n) break;
    out += segment;
  }
  return out;
}

/**
 * Validates a plot: slot numbers must be unique and inside the plot, states known, percentages
 * finite, sprinklers on quadrants the plot has. Bad entries are dropped with a warning instead of
 * corrupting the grid (previously slot 37 silently replaced slot 1).
 */
export function normalizePlot(input: PlotData | undefined, warn: Warn, path = "plot"): PlotModel {
  const data = (input ?? {}) as Partial<PlotData>;
  const totalSlots = integer(data.totalSlots, 0, 0, MAX_SLOTS, `${path}.totalSlots`, warn);
  const shape = plotShape(totalSlots);

  const slots: SlotModel[] = Array.from({ length: totalSlots }, (_, i) => ({
    number: i + 1,
    state: "empty",
    emoji: "",
    image: null,
    name: "",
    percent: 0,
  }));
  const seen = new Set<number>();
  for (const [i, raw] of list<SlotData>(data.slots, MAX_SLOTS * 2, `${path}.slots`, warn).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const number = toNumber(raw.slotNumber);
    if (!slotPosition(number) || number > totalSlots) {
      warn(`${path}.slots[${i}]: slot ${describe(raw.slotNumber)} is outside 1..${totalSlots}, dropped`);
      continue;
    }
    if (seen.has(number)) {
      warn(`${path}.slots[${i}]: duplicate slot ${number}, dropped`);
      continue;
    }
    seen.add(number);
    const state = oneOf(raw.state, STATES, "empty", `${path}.slots[${i}].state`, warn);
    slots[number - 1] = {
      number,
      state,
      emoji: asEmoji(firstGraphemes(text(raw.cropEmoji, 16, "", `${path}.slots[${i}].cropEmoji`, warn), 2)),
      image: imageUrl(raw.cropImage, `${path}.slots[${i}].cropImage`, warn),
      name: text(raw.cropName, 24, "", `${path}.slots[${i}].cropName`, warn),
      percent: state === "ready" ? 100 : finite(raw.percentComplete, 0, 0, 100, `${path}.slots[${i}].percentComplete`, warn),
    };
  }

  const sprinklers: number[] = [];
  for (const raw of list<number>(data.sprinklerPositions, 9, `${path}.sprinklerPositions`, warn)) {
    const q = toNumber(raw);
    if (!Number.isInteger(q) || q < 1 || q > shape.quadrants) {
      warn(`${path}.sprinklerPositions: quadrant ${describe(raw)} is not in this plot, dropped`);
      continue;
    }
    if (!sprinklers.includes(q)) sprinklers.push(q);
  }

  return {
    number: integer(data.plotNumber, 1, 0, 9999, `${path}.plotNumber`, warn),
    totalSlots,
    ...shape,
    slots,
    sprinklers,
    ready: slots.filter((s) => s.state === "ready").length,
    planted: slots.filter((s) => s.state !== "empty").length,
  };
}
