/**
 * Farm plots grow in 2x2 quadrants, filled in this order inside a 3x3 quadrant grid:
 *
 *   Q1  Q2  Q5
 *   Q3  Q4  Q6
 *   Q7  Q8  Q9
 *
 * so a plot grows 2x2 -> 4x2 -> 4x4 -> 6x4 -> 6x6 tiles. Slots fill each quadrant left to right,
 * top to bottom. Sprinkler positions are quadrant numbers (1-9) in this same order.
 */
export const QUADRANT_ORDER: ReadonlyArray<readonly [row: number, col: number]> = [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 1],
  [0, 2],
  [1, 2],
  [2, 0],
  [2, 1],
  [2, 2],
];

export const MAX_SLOTS = QUADRANT_ORDER.length * 4;

/** Grid cell of a 1-based slot number, or null when the slot is outside 1..36. */
export function slotPosition(slot: number): { row: number; col: number; quadrant: number } | null {
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_SLOTS) return null;
  const quadrant = Math.floor((slot - 1) / 4);
  const within = (slot - 1) % 4;
  const [qr, qc] = QUADRANT_ORDER[quadrant]!;
  return { row: qr * 2 + Math.floor(within / 2), col: qc * 2 + (within % 2), quadrant: quadrant + 1 };
}

/** Quadrants in use and the tile grid they span for a plot with `totalSlots` slots. */
export function plotShape(totalSlots: number): { quadrants: number; columns: number; rows: number } {
  const slots = Number.isNaN(totalSlots) ? 0 : Math.min(MAX_SLOTS, Math.max(0, Math.floor(totalSlots)));
  const quadrants = Math.ceil(slots / 4);
  let maxRow = 0;
  let maxCol = 0;
  for (let i = 0; i < quadrants; i++) {
    const [r, c] = QUADRANT_ORDER[i]!;
    maxRow = Math.max(maxRow, r);
    maxCol = Math.max(maxCol, c);
  }
  return { quadrants, columns: (maxCol + 1) * 2, rows: (maxRow + 1) * 2 };
}

/** The farm card's tile grid: square tiles 8 px apart, up to 72 px, fitted to 540 x 280. */
export interface FarmGrid {
  tile: number;
  gap: number;
  columns: number;
  rows: number;
  width: number;
  height: number;
}

export function farmGrid(columns: number, rows: number): FarmGrid {
  columns = Math.min(6, Math.max(1, Math.trunc(columns) || 1));
  rows = Math.min(6, Math.max(1, Math.trunc(rows) || 1));
  const gap = 8;
  const tile = Math.min(72, Math.floor(Math.min((540 - gap * (columns - 1)) / columns, (280 - gap * (rows - 1)) / rows)));
  return { tile, gap, columns, rows, width: columns * tile + (columns - 1) * gap, height: rows * tile + (rows - 1) * gap };
}
