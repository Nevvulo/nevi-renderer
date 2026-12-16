/** @jsxImportSource react */
import type { ReactElement } from "react";
import { defineCard, type CardDefinition } from "../core/card";
import { list, text, type Warn } from "../core/sanitize";
import type { BirdsEyeData, PlotData } from "../types";
import { FARM_EMOJI, FARM_HEIGHT, FARM_WIDTH, FarmShell, OwnerTitle, SLOT_COLOR } from "./farm";
import { slotPosition } from "./farm-layout";
import { normalizePlot, type PlotModel } from "./farm-model";

export const BIRDS_WIDTH = FARM_WIDTH;
export const BIRDS_HEIGHT = FARM_HEIGHT;
/** Plots per row, and rows. Past ten plots the last card reads "+N more" instead. */
const PER_ROW = 5;
const MAX_SHOWN = PER_ROW * 2;

const MINI_GAP = 2;
/** Height of a full 6-row mini grid, so every mini card is the same height. */
const MINI_GRID_MAX = 6 * 12 + 5 * MINI_GAP;
const MINI_W = 105;
const MINI_H = 8 + 11 + 6 + MINI_GRID_MAX + 4 + 9 + 8;

export interface BirdsEyeModel {
  username: string;
  plots: PlotModel[];
  /** Plots not drawn, summarised by the last card. */
  hidden: number;
}

function normalizeBirdsEye(input: BirdsEyeData, warn: Warn): BirdsEyeModel {
  const data = (input ?? {}) as Partial<BirdsEyeData>;
  const all = list<PlotData>(data.plots, 100, "plots", warn).flatMap((p, i) => {
    if (p && typeof p === "object" && !Array.isArray(p)) return [normalizePlot(p, warn, `plots[${i}]`)];
    warn(`plots[${i}]: expected an object, skipped`);
    return [];
  });
  // "+N more" counts every plot sent, including those past the 100 read, less entries skipped.
  const sent = Array.isArray(data.plots) ? data.plots.length : 0;
  const skipped = Math.min(sent, 100) - all.length;
  const plots = all.length > MAX_SHOWN ? all.slice(0, MAX_SHOWN - 1) : all;
  return { username: text(data.username, 32, "Farmer", "username", warn), plots, hidden: Math.max(0, sent - skipped - plots.length) };
}

const miniCard = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  width: MINI_W,
  height: MINI_H,
  backgroundColor: "rgba(0, 0, 0, 0.2)",
  borderRadius: 8,
  border: "1px solid rgba(255, 255, 255, 0.12)",
  padding: "8px 6px",
} as const;

function MiniPlot({ plot }: { plot: PlotModel }): ReactElement {
  const square = Math.min(12, Math.floor(90 / Math.max(plot.columns, plot.rows)));
  const pitch = square + MINI_GAP;
  return (
    <div style={miniCard}>
      <span style={{ fontSize: 11, fontWeight: 700, color: "rgba(255, 255, 255, 0.8)", marginBottom: 6 }}>Plot {plot.number}</span>
      <div style={{ display: "flex", position: "relative", width: plot.columns * pitch - MINI_GAP, height: plot.rows * pitch - MINI_GAP }}>
        {plot.slots.map((slot) => {
          const { row, col } = slotPosition(slot.number)!;
          return (
            <div
              key={slot.number}
              style={{
                display: "flex",
                position: "absolute",
                left: col * pitch,
                top: row * pitch,
                width: square,
                height: square,
                backgroundColor: SLOT_COLOR[slot.state],
                borderRadius: 2,
              }}
            />
          );
        })}
      </div>
      <span style={{ fontSize: 9, color: "rgba(255, 255, 255, 0.5)", marginTop: "auto" }}>
        {plot.planted}/{plot.totalSlots}
      </span>
    </div>
  );
}

function Swatch({ color, label }: { color: string; label: string }): ReactElement {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <div style={{ display: "flex", width: 10, height: 10, backgroundColor: color, borderRadius: 2 }} />
      <span style={{ fontSize: 10, color: "rgba(255, 255, 255, 0.6)" }}>{label}</span>
    </div>
  );
}

function BirdsEyeView({ model }: { model: BirdsEyeModel }): ReactElement {
  const cards: ReactElement[] = model.plots.map((plot, i) => <MiniPlot key={`p${i}`} plot={plot} />);
  if (model.hidden > 0) {
    cards.push(
      <div key="more" style={{ ...miniCard, justifyContent: "center" }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: "rgba(255, 255, 255, 0.8)" }}>+{model.hidden} more</span>
      </div>,
    );
  }
  const top = cards.slice(0, PER_ROW);
  const bottom = cards.slice(PER_ROW);
  return (
    <FarmShell>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 20 }}>
        <span style={{ fontSize: 24, position: "relative", top: 0.5 }}>🏝️</span>
        <div style={{ display: "flex", minWidth: 0, flexShrink: 1, position: "relative", top: -0.5 }}>
          <OwnerTitle name={model.username} suffix="'s farm" style={{ fontSize: 18, fontWeight: 700, color: "#ffffff" }} />
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", gap: 10 }}>
        <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>{top}</div>
        {bottom.length > 0 && <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>{bottom}</div>}
      </div>

      <div style={{ display: "flex", justifyContent: "center", gap: 24, marginTop: 12 }}>
        <Swatch color={SLOT_COLOR.empty} label="Empty" />
        <Swatch color={SLOT_COLOR.growing} label="Growing" />
        <Swatch color={SLOT_COLOR.ready} label="Ready" />
      </div>
    </FarmShell>
  );
}

export const birdsEyeCard: CardDefinition<BirdsEyeData, BirdsEyeModel> = defineCard<BirdsEyeData, BirdsEyeModel>({
  name: "birds-eye",
  width: BIRDS_WIDTH,
  height: BIRDS_HEIGHT,
  normalize: normalizeBirdsEye,
  emojiStyle: FARM_EMOJI,
  render: (model) => <BirdsEyeView model={model} />,
});
