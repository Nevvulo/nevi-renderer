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

export interface TileGrid {
  tile: number;
  /** Gap between tiles inside a quadrant. */
  gap: number;
  /** Gap between quadrants. */
  quadrantGap: number;
  width: number;
  height: number;
  columns: number;
  rows: number;
}

/** Largest tile size that fits `columns x rows` tiles in the box, with quadrant gutters. */
export function fitTiles(columns: number, rows: number, maxWidth: number, maxHeight: number, maxTile = 72): TileGrid {
  const gap = 5;
  const quadrantGap = 12;
  const span = (n: number) => (n / 2) * gap + Math.max(0, n / 2 - 1) * quadrantGap;
  const tile = Math.max(8, Math.floor(Math.min(maxTile, (maxWidth - span(columns)) / columns, (maxHeight - span(rows)) / rows)));
  return {
    tile,
    gap,
    quadrantGap,
    columns,
    rows,
    width: columns * tile + span(columns),
    height: rows * tile + span(rows),
  };
}

/** Top-left pixel of a tile in a grid laid out by `fitTiles`. */
export function tileOffset(index: number, grid: TileGrid): number {
  const quadrant = Math.floor(index / 2);
  return index * grid.tile + quadrant * (grid.gap + grid.quadrantGap) + (index % 2) * grid.gap;
}
