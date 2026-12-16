/** An sRGB colour with 0-255 channels and 0-1 alpha. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

// `#` is optional only when the value has a letter: an all-digit string is a Discord integer.
const HEX = /^(?:#|(?=[0-9]*[a-f]))([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const INT = /^\d{1,8}$/;
const NUM = "(-?\\d{1,3}(?:\\.\\d+)?%?)";
const FUNC = new RegExp(`^(rgba?|hsla?)\\(\\s*${NUM}[\\s,]+${NUM}[\\s,]+${NUM}(?:\\s*[,/]\\s*${NUM})?\\s*\\)$`, "i");

const NAMED: Record<string, string> = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff",
  yellow: "#ffff00", orange: "#ffa500", purple: "#800080", pink: "#ffc0cb", gray: "#808080",
  grey: "#808080", cyan: "#00ffff", magenta: "#ff00ff", gold: "#ffd700", transparent: "#00000000",
};

/**
 * Parses a colour from user data: `#rgb[a]`, `#rrggbb[aa]`, `rgb()/rgba()/hsl()/hsla()` with
 * plain numbers, a few names, or a Discord-style integer (also as a digit string). Anything else is rejected, so a
 * colour string can never smuggle other CSS (`url(...)`, extra gradient stops) into a card.
 */
export function parseColor(input: unknown): Rgba | null {
  if (typeof input === "number") {
    if (!Number.isInteger(input) || input < 0 || input > 0xffffff) return null;
    return { r: (input >> 16) & 0xff, g: (input >> 8) & 0xff, b: input & 0xff, a: 1 };
  }
  if (typeof input !== "string") return null;
  const text = input.trim().toLowerCase();
  if (text.length > 64) return null;
  const named = NAMED[text];
  if (named) return parseColor(named);
  // Discord colour integers often arrive as strings from JSON or a database ("16711680").
  if (INT.test(text)) return parseColor(Number(text));
  if (/^0x[0-9a-f]{1,6}$/.test(text)) return parseColor(parseInt(text.slice(2), 16));

  const hex = HEX.exec(text);
  if (hex) {
    let h = hex[1]!;
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const n = parseInt(h.slice(0, 6), 16);
    return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff, a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
  }

  const fn = FUNC.exec(text);
  if (!fn) return null;
  const kind = fn[1]!.startsWith("rgb") ? "rgb" : "hsl";
  const parts = [fn[2]!, fn[3]!, fn[4]!];
  const alpha = fn[5] === undefined ? 1 : unit(fn[5], 1);
  if (kind === "rgb") {
    const [r, g, b] = parts.map((p) => clamp(p.endsWith("%") ? (parseFloat(p) / 100) * 255 : parseFloat(p), 0, 255));
    return { r: Math.round(r!), g: Math.round(g!), b: Math.round(b!), a: alpha };
  }
  const hue = (((parseFloat(parts[0]!) % 360) + 360) % 360) / 360;
  const s = unit(parts[1]!, 100);
  const l = unit(parts[2]!, 100);
  return { ...hslToRgb(hue, s, l), a: alpha };
}

function unit(text: string, scale: number): number {
  const v = parseFloat(text);
  return clamp(text.endsWith("%") ? v / 100 : v / scale, 0, 1);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return { r: Math.round(f(h + 1 / 3) * 255), g: Math.round(f(h) * 255), b: Math.round(f(h - 1 / 3) * 255) };
}

export function toHex({ r, g, b, a }: Rgba): string {
  const hex = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}${a < 1 ? hex(a * 255) : ""}`;
}

export function rgba({ r, g, b }: Rgba, alpha: number): string {
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
}

/** WCAG relative luminance. */
export function luminance({ r, g, b }: Rgba): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t };
}

/** Composite a translucent colour over an opaque one. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  return { ...mix(bottom, { ...top, a: 1 }, top.a), a: 1 };
}

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

/**
 * Lightens `fg` towards white until it reaches `minRatio` contrast on `bg`, keeping its hue as
 * far as possible. Used for role colours on dark cards: a black or navy role stays legible.
 */
export function ensureContrast(fg: Rgba, bg: Rgba, minRatio = 4.5): Rgba {
  const solid = { ...fg, a: 1 };
  if (contrastRatio(solid, bg) >= minRatio) return solid;
  for (let t = 0.1; t <= 1.0001; t += 0.1) {
    const candidate = mix(solid, WHITE, t);
    if (contrastRatio(candidate, bg) >= minRatio) return candidate;
  }
  return WHITE;
}
