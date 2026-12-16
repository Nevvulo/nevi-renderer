/** @jsxImportSource react */
import type { ReactElement } from "react";
import { defineCard, type CardDefinition } from "../core/card";
import { list, text, type Warn } from "../core/sanitize";
import type { BirdsEyeData, PlotData } from "../types";
import { farmLegend } from "./farm";
import { QUADRANT_ORDER } from "./farm-layout";
import { normalizePlot, type PlotModel } from "./farm-model";
import { theme } from "./theme";
import { CardShell, Ellipsis, Legend, Pill } from "./ui";

export const BIRDS_WIDTH = 600;
export const BIRDS_HEIGHT = 400;
const PAD_X = 30;
const AREA_W = BIRDS_WIDTH - PAD_X * 2;
const AREA_H = 272;
const GAP = 10;
/** Plots drawn; more are summarised in a "+N more" tile. */
const MAX_SHOWN = 15;

export interface BirdsEyeModel {
  username: string;
  plots: PlotModel[];
  hidden: number;
  totalReady: number;
  totalPlanted: number;
  totalSlots: number;
  rows: number;
  perRow: number;
  cardW: number;
  cardH: number;
}

function normalizeBirdsEye(input: BirdsEyeData, warn: Warn): BirdsEyeModel {
  const data = (input ?? {}) as Partial<BirdsEyeData>;
  const all = list<PlotData>(data.plots, 500, "plots", warn).map((p, i) => normalizePlot(p, warn, `plots[${i}]`));
  const overflow = all.length > MAX_SHOWN;
  const plots = overflow ? all.slice(0, MAX_SHOWN - 1) : all;
  const tiles = plots.length + (overflow ? 1 : 0);
  // Balanced rows: 6 plots are 3+3, not 5+1.
  const rows = tiles <= 5 ? 1 : tiles <= 10 ? 2 : 3;
  const perRow = Math.max(1, Math.ceil(tiles / rows));
  const cardW = Math.min(104, Math.floor((AREA_W - (perRow - 1) * GAP) / perRow));
  const cardH = Math.min(132, Math.floor((AREA_H - (rows - 1) * GAP) / rows));
  return {
    username: text(data.username, 32, "Farmer", "username", warn),
    plots,
    hidden: overflow ? all.length - plots.length : 0,
    totalReady: all.reduce((n, p) => n + p.ready, 0),
    totalPlanted: all.reduce((n, p) => n + p.planted, 0),
    totalSlots: all.reduce((n, p) => n + p.totalSlots, 0),
    rows,
    perRow,
    cardW,
    cardH,
  };
}

const STATE_COLOR = { empty: theme.color.soil, growing: theme.color.growing, ready: theme.color.readyFrom } as const;

function MiniPlot({ plot, width, height }: { plot: PlotModel; width: number; height: number }): ReactElement {
  const compact = height < 100;
  const chrome = compact ? 34 : 44;
  const gap = compact ? 1 : 2;
  const square = Math.max(3, Math.min(12, Math.floor(Math.min((width - 14 - 5 * gap) / 6, (height - chrome - 5 * gap) / 6))));
  const pitch = square + gap;
  const gridW = plot.columns * pitch - gap;
  const gridH = plot.rows * pitch - gap;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        width,
        height,
        padding: compact ? "5px 6px" : "8px 6px",
        borderRadius: theme.radius.panel - 2,
        backgroundColor: "rgba(0, 0, 0, 0.22)",
        border: `1px solid ${plot.ready > 0 ? "rgba(246, 201, 69, 0.55)" : theme.color.border}`,
      }}
    >
      <span style={{ fontSize: compact ? 10 : 11, fontWeight: 700, color: "rgba(255, 255, 255, 0.85)" }}>Plot {plot.number}</span>
      <div style={{ display: "flex", flexGrow: 1, alignItems: "center", justifyContent: "center" }}>
        {plot.totalSlots === 0 ? (
          <span style={{ fontSize: 9, color: theme.color.textFaint }}>empty</span>
        ) : (
          <div style={{ display: "flex", position: "relative", width: gridW, height: gridH }}>
            {plot.slots.map((slot) => {
              const index = slot.number - 1;
              const [qr, qc] = QUADRANT_ORDER[Math.floor(index / 4)]!;
              const col = qc * 2 + (index % 2);
              const row = qr * 2 + Math.floor((index % 4) / 2);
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
                    borderRadius: Math.max(1, Math.round(square / 5)),
                    backgroundColor: STATE_COLOR[slot.state],
                  }}
                />
              );
            })}
          </div>
        )}
      </div>
      <span style={{ fontSize: compact ? 9 : 10, fontWeight: 500, color: plot.ready > 0 ? theme.color.gold : theme.color.textFaint }}>
        {plot.ready > 0 ? `${plot.ready} ready · ` : ""}
        {plot.planted}/{plot.totalSlots}
      </span>
    </div>
  );
}

function BirdsEyeView({ model }: { model: BirdsEyeModel }): ReactElement {
  const tiles: ReactElement[] = model.plots.map((plot, i) => <MiniPlot key={`p${i}`} plot={plot} width={model.cardW} height={model.cardH} />);
  if (model.hidden > 0) {
    tiles.push(
      <div
        key="more"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: model.cardW,
          height: model.cardH,
          borderRadius: theme.radius.panel - 2,
          border: `1px dashed ${theme.color.border}`,
          color: theme.color.textMuted,
          fontSize: 14,
          fontWeight: 700,
        }}
      >
        +{model.hidden} more
      </div>,
    );
  }
  const rows: ReactElement[][] = [];
  for (let i = 0; i < tiles.length; i += model.perRow) rows.push(tiles.slice(i, i + model.perRow));

  return (
    <CardShell width={BIRDS_WIDTH} height={BIRDS_HEIGHT} background={{ backgroundImage: `linear-gradient(135deg, ${theme.color.farmFrom}, ${theme.color.farmTo})` }}>
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, padding: `22px ${PAD_X}px 18px` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, height: 32 }}>
          <span style={{ fontSize: 24, lineHeight: 1 }}>🏝️</span>
          <div style={{ display: "flex", flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
            <Ellipsis style={{ fontSize: 19, fontWeight: 700 }}>{`${model.username}'s Farm`}</Ellipsis>
          </div>
          {model.totalReady > 0 && (
            <Pill background="rgba(246, 201, 69, 0.18)" border="rgba(246, 201, 69, 0.55)" color={theme.color.gold}>
              {model.totalReady} ready
            </Pill>
          )}
          <Pill>
            {model.plots.length + model.hidden} {model.plots.length + model.hidden === 1 ? "plot" : "plots"}
          </Pill>
        </div>

        <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, alignItems: "center", justifyContent: "center", gap: GAP }}>
          {tiles.length === 0 ? (
            <span style={{ fontSize: theme.size.body, color: theme.color.textMuted }}>No plots yet</span>
          ) : (
            rows.map((row, i) => (
              <div key={i} style={{ display: "flex", gap: GAP, justifyContent: "center" }}>
                {row}
              </div>
            ))
          )}
        </div>

        <Legend items={farmLegend(false)} size={10} />
      </div>
    </CardShell>
  );
}

export const birdsEyeCard: CardDefinition<BirdsEyeData, BirdsEyeModel> = defineCard<BirdsEyeData, BirdsEyeModel>({
  name: "birds-eye",
  width: BIRDS_WIDTH,
  height: BIRDS_HEIGHT,
  normalize: normalizeBirdsEye,
  render: (model) => <BirdsEyeView model={model} />,
});
