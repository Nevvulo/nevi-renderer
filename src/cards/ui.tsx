/** @jsxImportSource react */
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { theme } from "./theme";

/** The card frame: size, rounded corners, background and hairline border in one layer. */
export function CardShell({
  width,
  height,
  background,
  children,
}: {
  width: number;
  height: number;
  background: CSSProperties;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        position: "relative",
        width,
        height,
        borderRadius: theme.radius.card,
        border: `1px solid ${theme.color.border}`,
        overflow: "hidden",
        fontFamily: theme.font,
        color: theme.color.text,
        ...background,
      }}
    >
      {children}
    </div>
  );
}

/** A full-bleed layer behind the content. */
export function Layer({ style, children }: { style?: CSSProperties; children?: ReactNode }): ReactElement {
  return <div style={{ display: "flex", position: "absolute", top: 0, left: 0, right: 0, bottom: 0, ...style }}>{children}</div>;
}

/** Single-line text that ends in an ellipsis when it does not fit its box. */
export function Ellipsis({ children, style }: { children: ReactNode; style?: CSSProperties }): ReactElement {
  return (
    <span
      style={{
        display: "block",
        minWidth: 0,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        ...style,
      }}
    >
      {children}
    </span>
  );
}

export function Label({ children, style }: { children: ReactNode; style?: CSSProperties }): ReactElement {
  return (
    <span
      style={{
        fontSize: theme.size.label,
        fontWeight: 600,
        letterSpacing: 0.8,
        textTransform: "uppercase",
        color: theme.color.textFaint,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

export function Pill({
  children,
  background = theme.color.panelStrong,
  border = theme.color.border,
  color = theme.color.text,
  style,
}: {
  children: ReactNode;
  background?: string;
  border?: string;
  color?: string;
  style?: CSSProperties;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        flexShrink: 0,
        padding: "4px 10px",
        borderRadius: theme.radius.pill,
        backgroundColor: background,
        border: `1px solid ${border}`,
        color,
        fontSize: theme.size.small,
        fontWeight: 600,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function ProgressBar({
  value,
  height = 10,
  fill,
  track = "rgba(255, 255, 255, 0.08)",
}: {
  value: number;
  height?: number;
  fill: string;
  track?: string;
}): ReactElement {
  const pct = Math.min(100, Math.max(0, value * 100));
  return (
    <div style={{ display: "flex", width: "100%", height, borderRadius: height / 2, backgroundColor: track }}>
      {pct > 0 && (
        <div
          style={{
            display: "flex",
            width: `${Math.max(pct, (height / 5.5) * 2)}%`,
            height: "100%",
            borderRadius: height / 2,
            backgroundImage: fill,
          }}
        />
      )}
    </div>
  );
}

export interface LegendItem {
  label: string;
  swatch: CSSProperties;
  icon?: string;
}

export function Legend({ items, size = 12 }: { items: LegendItem[]; size?: number }): ReactElement {
  return (
    <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 20 }}>
      {items.map((item) => (
        <div key={item.label} style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: size,
              height: size,
              borderRadius: 3,
              fontSize: size - 3,
              ...item.swatch,
            }}
          >
            {item.icon}
          </div>
          <span style={{ fontSize: theme.size.label, fontWeight: 500, color: theme.color.textMuted }}>{item.label}</span>
        </div>
      ))}
    </div>
  );
}

// Truncate, never round up: 999,999,999 is "999.9M", not "1B".
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1, roundingMode: "trunc" } as Intl.NumberFormatOptions);
const full = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** 12,345 up to a million, then 1.2M, 3.4B: never wider than the stat it sits in. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return Math.abs(n) < 1_000_000 ? full.format(n) : compact.format(n);
}
