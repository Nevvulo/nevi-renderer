/** @jsxImportSource react */
import type { ReactElement } from "react";
import { defineCard, type CardContext, type CardDefinition } from "../core/card";
import { integer, text, type Warn } from "../core/sanitize";
import type { FarmData } from "../types";
import { fitTiles, QUADRANT_ORDER, tileOffset, type TileGrid } from "./farm-layout";
import { normalizePlot, type PlotModel, type SlotModel } from "./farm-model";
import { theme } from "./theme";
import { CardShell, Ellipsis, Legend, Pill, type LegendItem } from "./ui";

export const FARM_WIDTH = 600;
export const FARM_HEIGHT = 400;
const PAD_X = 30;
const GRID_MAX_W = FARM_WIDTH - PAD_X * 2;
const GRID_MAX_H = 268;

export interface FarmModel {
  username: string;
  totalPlots: number;
  plot: PlotModel;
  grid: TileGrid;
}

function normalizeFarm(input: FarmData, warn: Warn): FarmModel {
  const data = (input ?? {}) as Partial<FarmData>;
  // Legacy flat shape: { slots, totalSlots } without `plot`.
  const plotInput = data.plot ?? { plotNumber: 1, slots: data.slots ?? [], totalSlots: data.totalSlots ?? 0 };
  const plot = normalizePlot(plotInput, warn);
  return {
    username: text(data.username, 32, "Farmer", "username", warn),
    totalPlots: integer(data.totalPlots, 1, 1, 9999, "totalPlots", warn),
    plot,
    grid: fitTiles(plot.columns, plot.rows, GRID_MAX_W, GRID_MAX_H),
  };
}

export const farmLegend = (sprinklers: boolean): LegendItem[] => [
  { label: "Empty", swatch: { backgroundColor: theme.color.soil, border: `1px solid ${theme.color.border}` } },
  { label: "Growing", swatch: { backgroundColor: theme.color.growing, border: `1px solid ${theme.color.border}` } },
  { label: "Ready", swatch: { backgroundImage: `linear-gradient(135deg, ${theme.color.readyFrom}, ${theme.color.readyTo})`, border: `1px solid ${theme.color.gold}` } },
  ...(sprinklers ? [{ label: "Watered", swatch: { backgroundColor: theme.color.waterSoft, border: `1px solid ${theme.color.waterBorder}` } }] : []),
];

function Tile({ slot, size, src }: { slot: SlotModel; size: number; src: string | null }): ReactElement {
  const icon = Math.round(size * (slot.state === "ready" ? 0.58 : 0.5));
  const bar = Math.max(3, Math.round(size * 0.09));
  const showNumber = slot.state === "empty" || size >= 46;
  const crop = src ? (
    <img src={src} width={icon} height={icon} style={{ width: icon, height: icon, opacity: slot.state === "growing" ? 0.9 : 1 }} />
  ) : slot.emoji ? (
    <span style={{ fontSize: icon, lineHeight: 1, opacity: slot.state === "growing" ? 0.9 : 1 }}>{slot.emoji}</span>
  ) : null;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        width: size,
        height: size,
        borderRadius: theme.radius.tile,
        ...(slot.state === "ready"
          ? { backgroundImage: `linear-gradient(135deg, ${theme.color.readyFrom}, ${theme.color.readyTo})`, border: `2px solid ${theme.color.gold}` }
          : { backgroundColor: slot.state === "growing" ? theme.color.growing : theme.color.soil, border: `1px solid ${theme.color.soilEdge}` }),
      }}
    >
      {slot.state !== "empty" && crop}
      {showNumber && (
        <span
          style={
            slot.state === "empty"
              ? { fontSize: Math.max(9, Math.round(size * 0.28)), fontWeight: 700, color: theme.color.textGhost }
              : { position: "absolute", top: 3, left: 5, fontSize: Math.max(8, Math.round(size * 0.17)), fontWeight: 700, color: "rgba(255, 255, 255, 0.55)" }
          }
        >
          {slot.number}
        </span>
      )}
      {slot.state === "growing" && (
        <div
          style={{
            display: "flex",
            position: "absolute",
            left: 4,
            right: 4,
            bottom: 4,
            height: bar,
            borderRadius: bar / 2,
            backgroundColor: "rgba(0, 0, 0, 0.38)",
          }}
        >
          <div style={{ display: "flex", width: `${Math.max(slot.percent, 4)}%`, height: bar, borderRadius: bar / 2, backgroundColor: theme.color.growFill }} />
        </div>
      )}
      {slot.state === "ready" && size >= 30 && (
        <div style={{ display: "flex", position: "absolute", top: 4, right: 4, width: 7, height: 7, borderRadius: 4, backgroundColor: theme.color.gold }} />
      )}
    </div>
  );
}

/** The tiles of one plot, absolutely positioned so layout never depends on wrap rounding. */
export function PlotGrid({ plot, grid, ctx }: { plot: PlotModel; grid: TileGrid; ctx: CardContext }): ReactElement {
  const pad = 5;
  return (
    <div style={{ display: "flex", position: "relative", width: grid.width, height: grid.height }}>
      {plot.sprinklers.map((q) => {
        const [qr, qc] = QUADRANT_ORDER[q - 1]!;
        const x = tileOffset(qc * 2, grid);
        const y = tileOffset(qr * 2, grid);
        const span = grid.tile * 2 + grid.gap;
        return (
          <div
            key={`water-${q}`}
            style={{
              display: "flex",
              position: "absolute",
              left: x - pad,
              top: y - pad,
              width: span + pad * 2,
              height: span + pad * 2,
              borderRadius: theme.radius.tile + 4,
              backgroundColor: theme.color.waterSoft,
              border: `1px solid ${theme.color.waterBorder}`,
            }}
          />
        );
      })}
      {plot.slots.map((slot) => {
        const index = slot.number - 1;
        const quadrant = Math.floor(index / 4);
        const within = index % 4;
        const [qr, qc] = QUADRANT_ORDER[quadrant]!;
        const col = qc * 2 + (within % 2);
        const row = qr * 2 + Math.floor(within / 2);
        return (
          <div key={slot.number} style={{ display: "flex", position: "absolute", left: tileOffset(col, grid), top: tileOffset(row, grid) }}>
            <Tile slot={slot} size={grid.tile} src={slot.image ? (ctx.image(`crop:${slot.image}`)?.src ?? null) : null} />
          </div>
        );
      })}
      {plot.sprinklers.map((q) => {
        const [qr, qc] = QUADRANT_ORDER[q - 1]!;
        const size = Math.max(18, Math.min(26, Math.round(grid.tile * 0.42)));
        const cx = tileOffset(qc * 2, grid) + grid.tile + grid.gap / 2;
        const cy = tileOffset(qr * 2, grid) + grid.tile + grid.gap / 2;
        return (
          <div
            key={`sprinkler-${q}`}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              position: "absolute",
              left: cx - size / 2,
              top: cy - size / 2,
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: theme.color.water,
              border: "2px solid rgba(255, 255, 255, 0.85)",
              fontSize: Math.round(size * 0.55),
            }}
          >
            💧
          </div>
        );
      })}
    </div>
  );
}

function FarmCardView({ model, ctx }: { model: FarmModel; ctx: CardContext }): ReactElement {
  const { plot } = model;
  return (
    <CardShell width={FARM_WIDTH} height={FARM_HEIGHT} background={{ backgroundImage: `linear-gradient(135deg, ${theme.color.farmFrom}, ${theme.color.farmTo})` }}>
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, padding: `22px ${PAD_X}px 18px` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, height: 32 }}>
          <span style={{ fontSize: 26, lineHeight: 1 }}>🌻</span>
          <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
            <Ellipsis style={{ fontSize: theme.size.title, fontWeight: 700 }}>{`${model.username}'s Farm`}</Ellipsis>
          </div>
          {model.totalPlots > 1 && <Pill>Plot {plot.number} of {model.totalPlots}</Pill>}
          {plot.ready > 0 && (
            <Pill background="rgba(246, 201, 69, 0.18)" border="rgba(246, 201, 69, 0.55)" color={theme.color.gold}>
              {plot.ready} ready
            </Pill>
          )}
          <Pill>
            {plot.planted}/{plot.totalSlots} planted
          </Pill>
        </div>

        <div style={{ display: "flex", flexGrow: 1, alignItems: "center", justifyContent: "center" }}>
          {plot.totalSlots === 0 ? (
            <span style={{ fontSize: theme.size.body, color: theme.color.textMuted }}>This plot has no slots yet</span>
          ) : (
            <PlotGrid plot={plot} grid={model.grid} ctx={ctx} />
          )}
        </div>

        <Legend items={farmLegend(plot.sprinklers.length > 0)} />
      </div>
    </CardShell>
  );
}

export const farmCard: CardDefinition<FarmData, FarmModel> = defineCard<FarmData, FarmModel>({
  name: "farm",
  width: FARM_WIDTH,
  height: FARM_HEIGHT,
  normalize: normalizeFarm,
  images(model) {
    const images: Record<string, { url: string; width: number; height: number; fit: "contain"; animated: boolean }> = {};
    const size = Math.round(model.grid.tile * 0.58);
    for (const slot of model.plot.slots) {
      if (slot.image && slot.state !== "empty") images[`crop:${slot.image}`] = { url: slot.image, width: size, height: size, fit: "contain", animated: true };
    }
    return images;
  },
  render: (model, ctx) => <FarmCardView model={model} ctx={ctx} />,
});
