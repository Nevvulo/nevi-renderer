/** @jsxImportSource react */
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { defineCard, type CardContext, type CardDefinition } from "../core/card";
import { integer, text, type Warn } from "../core/sanitize";
import type { FarmData, SlotState } from "../types";
import { farmGrid, QUADRANT_ORDER, slotPosition, type FarmGrid } from "./farm-layout";
import { normalizePlot, type PlotModel, type SlotModel } from "./farm-model";

// The farm cards keep the look of 0.x on purpose; only the input handling changed. `minHeight: 0`
// on flex-grown boxes reproduces the old Yoga layout, where they could shrink below their content.

export const FARM_WIDTH = 600;
export const FARM_HEIGHT = 400;

export const SLOT_COLOR: Record<SlotState, string> = { empty: "#4a3c2a", growing: "#5c4a32", ready: "#2e6b1f" };
const EDGE = "rgba(255, 255, 255, 0.15)";
const SPRINKLER_BLUE = "rgba(59, 130, 246, 0.7)";
const LABEL = "rgba(255, 255, 255, 0.6)";
const TITLE: CSSProperties = { fontSize: 20, fontWeight: 700, color: "#ffffff" };
/** Single-line text that ends in an ellipsis instead of pushing the header off the card. */
export const ELLIPSIS: CSSProperties = { display: "block", minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
/** Emoji sat on the text the way the 0.x renderer drew them: centred in the line, no side margin. */
export const FARM_EMOJI = { margin: "0", verticalAlign: "-0.15em" };

/** "<name>'s Farm": only the name shrinks, so a long one keeps its suffix. */
export function OwnerTitle({ name, suffix, style }: { name: string; suffix: string; style: CSSProperties }): ReactElement {
  return (
    <div style={{ display: "flex", minWidth: 0, flexShrink: 1 }}>
      <span style={{ ...ELLIPSIS, ...style }}>{name}</span>
      <span style={{ ...style, flexShrink: 0 }}>{suffix}</span>
    </div>
  );
}

export interface FarmModel {
  username: string;
  totalPlots: number;
  plot: PlotModel;
  grid: FarmGrid;
}

function normalizeFarm(input: FarmData, warn: Warn): FarmModel {
  const data = (input ?? {}) as Partial<FarmData>;
  if (data.plot != null && (typeof data.plot !== "object" || Array.isArray(data.plot))) {
    warn("plot: expected an object, ignored");
    data.plot = undefined;
  }
  // Legacy flat shape: { slots, totalSlots } without `plot`.
  const plotInput = data.plot ?? { plotNumber: 1, slots: data.slots ?? [], totalSlots: data.totalSlots ?? 0 };
  const plot = normalizePlot(plotInput, warn);
  return {
    username: text(data.username, 32, "Farmer", "username", warn),
    totalPlots: integer(data.totalPlots, 1, 1, 9999, "totalPlots", warn),
    plot,
    grid: farmGrid(plot.columns, plot.rows),
  };
}

/** The green card both farm views share: gradient, a light shade and a hairline border. */
export function FarmShell({ children }: { children: ReactNode }): ReactElement {
  const layer: CSSProperties = { display: "flex", position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: FARM_WIDTH,
        height: FARM_HEIGHT,
        borderRadius: 16,
        overflow: "hidden",
        fontFamily: "Geist",
        // The 0.x renderer's "normal" line height for Geist (ascent + descent, no line gap), and
        // its unkerned text widths.
        lineHeight: 1.14,
        fontFeatureSettings: '"kern" 0',
        position: "relative",
        backgroundImage: "linear-gradient(135deg, #2d5016, #1a3309)",
      }}
    >
      <div style={{ ...layer, backgroundColor: "rgba(0, 0, 0, 0.1)" }} />
      <div style={{ ...layer, borderRadius: 16, border: `1px solid ${EDGE}` }} />
      <div style={{ display: "flex", flexDirection: "column", padding: "24px 30px", position: "relative", flex: 1, minHeight: 0 }}>{children}</div>
    </div>
  );
}

function Slot({ slot, size, src }: { slot: SlotModel; size: number; src: string | null }): ReactElement {
  const icon = Math.floor(size * 0.5);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        backgroundColor: SLOT_COLOR[slot.state],
        borderRadius: 8,
        border: `1px solid ${EDGE}`,
        position: "relative",
        overflow: "hidden",
      }}
    >
      {slot.state === "growing" && (
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 0,
            left: 0,
            bottom: 0,
            width: `${Math.max(slot.percent, 2)}%`,
            backgroundColor: "rgba(241, 196, 15, 0.25)",
          }}
        />
      )}
      {src ? (
        <img src={src} width={icon} height={icon} style={{ width: icon, height: icon, position: "relative" }} />
      ) : slot.emoji ? (
        <span style={{ fontSize: icon, lineHeight: 1, position: "relative" }}>{slot.emoji}</span>
      ) : null}
      {slot.state === "empty" && (
        <span style={{ fontSize: Math.floor(size * 0.25), color: "rgba(255, 255, 255, 0.3)", fontWeight: 700 }}>{slot.number}</span>
      )}
    </div>
  );
}

function Swatch({ color, label }: { color: string; label: string }): ReactElement {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <div style={{ display: "flex", width: 12, height: 12, backgroundColor: color, borderRadius: 3, border: `1px solid ${EDGE}` }} />
      <span style={{ fontSize: 11, color: LABEL }}>{label}</span>
    </div>
  );
}

function FarmCardView({ model, ctx }: { model: FarmModel; ctx: CardContext }): ReactElement {
  const { plot, grid } = model;
  const { tile, gap } = grid;
  return (
    <FarmShell>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 1, minWidth: 0 }}>
          <span style={{ fontSize: 28, position: "relative", top: 0.5 }}>🌻</span>
          <div style={{ display: "flex", minWidth: 0, flexShrink: 1, position: "relative", top: 1 }}>
            {model.totalPlots > 1 ? (
              <span style={{ ...ELLIPSIS, ...TITLE }}>{`Plot ${plot.number}`}</span>
            ) : (
              <OwnerTitle name={model.username} suffix="'s Farm" style={TITLE} />
            )}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", flexShrink: 0, backgroundColor: "rgba(255, 255, 255, 0.1)", borderRadius: 12, padding: "6px 12px" }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: "rgba(255, 255, 255, 0.8)" }}>{plot.totalSlots} slots</span>
        </div>
      </div>

      <div style={{ display: "flex", flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center" }}>
        <div style={{ display: "flex", position: "relative", width: grid.width, height: grid.height }}>
          {plot.slots.map((slot) => {
            const { row, col } = slotPosition(slot.number)!;
            return (
              <div key={slot.number} style={{ display: "flex", position: "absolute", left: col * (tile + gap), top: row * (tile + gap) }}>
                <Slot slot={slot} size={tile} src={slot.image ? (ctx.image(`crop:${slot.image}`)?.src ?? null) : null} />
              </div>
            );
          })}
          {plot.sprinklers.map((q) => {
            // A sprinkler sits where the four tiles of its quadrant meet.
            const [qr, qc] = QUADRANT_ORDER[q - 1]!;
            const size = 22;
            const x = qc * 2 * (tile + gap) + tile + gap / 2;
            const y = qr * 2 * (tile + gap) + tile + gap / 2;
            return (
              <div
                key={`sprinkler-${q}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  position: "absolute",
                  left: x - size / 2,
                  top: y - size / 2,
                  width: size,
                  height: size,
                  borderRadius: size / 2,
                  backgroundColor: SPRINKLER_BLUE,
                  border: "1px solid rgba(255, 255, 255, 0.3)",
                  fontSize: 12,
                }}
              >
                💦
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "center", gap: 24, marginTop: 16 }}>
        <Swatch color={SLOT_COLOR.empty} label="Empty" />
        <Swatch color={SLOT_COLOR.growing} label="Growing" />
        <Swatch color={SLOT_COLOR.ready} label="Ready" />
        {plot.sprinklers.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 12,
                height: 12,
                backgroundColor: SPRINKLER_BLUE,
                borderRadius: 6,
                fontSize: 8,
              }}
            >
              💦
            </div>
            <span style={{ fontSize: 11, color: LABEL }}>Sprinkler</span>
          </div>
        )}
      </div>
    </FarmShell>
  );
}

export const farmCard: CardDefinition<FarmData, FarmModel> = defineCard<FarmData, FarmModel>({
  name: "farm",
  width: FARM_WIDTH,
  height: FARM_HEIGHT,
  normalize: normalizeFarm,
  emojiStyle: FARM_EMOJI,
  images(model) {
    const images: Record<string, { url: string; width: number; height: number; fit: "contain"; animated: boolean }> = {};
    const size = Math.floor(model.grid.tile * 0.5);
    for (const slot of model.plot.slots) {
      if (slot.image) images[`crop:${slot.image}`] = { url: slot.image, width: size, height: size, fit: "contain", animated: true };
    }
    return images;
  },
  render: (model, ctx) => <FarmCardView model={model} ctx={ctx} />,
});
