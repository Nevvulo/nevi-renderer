import type { CSSProperties } from "react";
import { luminance, mix, parseColor, toHex, type Rgba } from "../core/color";
import { imageUrl, type Warn } from "../core/sanitize";
import type { BackgroundConfig } from "../types";

const DIRECTIONS = new Set([
  "to right", "to left", "to top", "to bottom",
  "to top right", "to top left", "to bottom right", "to bottom left",
  "to right top", "to left top", "to right bottom", "to left bottom",
]);

export interface ResolvedBackground {
  /** Styles for the card shell. */
  style: CSSProperties;
  /** Image to draw full-bleed, if any. */
  imageUrl: string | null;
  /** A darkening layer so white text stays readable, or null if the background is dark enough. */
  scrim: string | null;
  /** Colour behind the text in the worst (lightest) spot, for contrast decisions. */
  approx: Rgba;
  /** Whether an animated image background may animate (opt-in: it is costly and large). */
  animated: boolean;
}

/** Validated gradient direction: a keyword or an angle, never free text. */
export function gradientDirection(input: unknown, fallback: string, warn?: Warn): string {
  if (typeof input !== "string") return fallback;
  const value = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (DIRECTIONS.has(value)) return value;
  const angle = /^(-?\d{1,4}(?:\.\d+)?)deg$/.exec(value);
  if (angle) return `${Number(angle[1]) % 360}deg`;
  warn?.(`background.gradientDirection: unsupported value ${value.slice(0, 32)}`);
  return fallback;
}

/**
 * Turns a user background into safe styles. Colours are parsed strictly and re-serialised, so
 * nothing from the input is ever spliced into CSS as text. Light backgrounds get a scrim so the
 * white text on top stays legible.
 */
export function resolveBackground(input: BackgroundConfig | undefined, defaults: { from: string; to: string }, warn: Warn): ResolvedBackground {
  const from = parseColor(defaults.from)!;
  const to = parseColor(defaults.to)!;
  const fallback: ResolvedBackground = {
    style: { backgroundImage: `linear-gradient(135deg, ${toHex(from)}, ${toHex(to)})` },
    imageUrl: null,
    scrim: null,
    approx: mix(from, to, 0.5),
    animated: false,
  };
  if (!input || typeof input !== "object") return fallback;

  const color = (value: unknown, field: string): Rgba | null => {
    if (value === undefined || value === null || value === "") return null;
    const parsed = parseColor(value);
    if (!parsed) warn(`background.${field}: not a colour, ignored`);
    return parsed && { ...parsed, a: 1 };
  };

  switch (input.type) {
    case "solid": {
      const c = color(input.color, "color");
      if (!c) return fallback;
      return withScrim({ ...fallback, style: { backgroundColor: toHex(c) }, approx: c });
    }
    case "gradient": {
      const a = color(input.gradientFrom, "gradientFrom") ?? from;
      const b = color(input.gradientTo, "gradientTo") ?? to;
      const dir = gradientDirection(input.gradientDirection, "to bottom right", warn);
      // Text can sit over either end, so judge legibility by the lighter stop.
      return withScrim({
        ...fallback,
        style: { backgroundImage: `linear-gradient(${dir}, ${toHex(a)}, ${toHex(b)})` },
        approx: luminance(a) >= luminance(b) ? a : b,
      });
    }
    case "image": {
      const url = imageUrl(input.imageUrl, "background.imageUrl", warn);
      if (!url) return fallback;
      // Image backgrounds always get a scrim, a little lighter on the right so the art still
      // shows. It is strong enough that text stays legible over a white image, and `approx` is
      // that worst case (white under the lightest part of the scrim).
      return {
        ...fallback,
        imageUrl: url,
        scrim: "linear-gradient(90deg, rgba(8, 8, 12, 0.84), rgba(8, 8, 12, 0.74) 60%, rgba(8, 8, 12, 0.70))",
        approx: { r: 82, g: 82, b: 86, a: 1 },
        animated: input.animated === true,
      };
    }
    default:
      return fallback;
  }
}

function withScrim(bg: ResolvedBackground): ResolvedBackground {
  const lum = luminance(bg.approx);
  if (lum <= 0.18) return bg;
  // Enough black over the colour to bring it near the luminance of the default card.
  const alpha = Math.min(0.86, 0.3 + lum * 0.6);
  return {
    ...bg,
    scrim: `rgba(6, 6, 10, ${alpha.toFixed(2)})`,
    approx: mix(bg.approx, { r: 6, g: 6, b: 10, a: 1 }, alpha),
  };
}
