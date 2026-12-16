/**
 * Coercion helpers for card data. Card data comes from a bot that may forward user-controlled
 * strings (display names, custom backgrounds), so nothing reaches layout unchecked: numbers are
 * finite and clamped, strings are bounded by grapheme and stripped of controls, arrays are capped.
 * Each helper reports what it changed through `warn`, so callers can see bad upstream data.
 */
import { GEIST_COVERAGE } from "../fonts/fallback-manifest";

export type Warn = (message: string) => void;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

// C0/C1 controls, bidi embeddings/overrides/isolates (which can reorder a whole card's text),
// line/paragraph separators, and other invisible format characters, except ZWJ/ZWNJ (emoji, Indic).
// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g;
// Halfwidth (semi-)voiced sound marks attach to the character before them. After anything but a
// halfwidth kana (kaomoji put U+FF9F after brackets as decoration) they would form a cluster no single
// font draws, so they become their spacing forms U+309B/U+309C, which look the same.
const STRAY_KANA_MARKS = /(^|[^\u{FF66}-\u{FF9D}])([\u{FF9E}\u{FF9F}]+)/gu;
const COMBINING = /\p{M}/u;
/** Most combining marks kept per grapheme: enough for any real script, not for Zalgo text. */
const MAX_MARKS = 4;

// Script-neutral combining blocks: diacriticals, extended, supplement, marks for symbols, half
// marks. NFC has already folded every pair with a precomposed letter, so what is left is mostly
// decoration. The renderer cannot fall back for a cluster whose base and mark come from different
// fonts, and one such cluster drops fallback for the rest of the text run, so these marks are kept
// only when Geist draws both the base and the mark. The keycap (U+20E3) is emoji and always kept.
const GENERIC_MARKS: readonly [number, number][] = [
  [0x300, 0x36f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x20d0, 0x20ff],
  [0xfe20, 0xfe2f],
];
const KEYCAP = 0x20e3;
const HAS_GENERIC_MARK = new RegExp(
  `[${GENERIC_MARKS.map(([a, b]) => `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`).join("")}]`,
  "u",
);
const GEIST = GEIST_COVERAGE.split(",").map((part) => {
  const [a, b] = part.split("-");
  const start = parseInt(a!, 16);
  return [start, b ? parseInt(b, 16) : start] as const;
});

function geistHas(cp: number): boolean {
  let lo = 0;
  let hi = GEIST.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = GEIST[mid]!;
    if (cp < a) hi = mid - 1;
    else if (cp > b) lo = mid + 1;
    else return true;
  }
  return false;
}

function isGenericMark(cp: number): boolean {
  return cp !== KEYCAP && GENERIC_MARKS.some(([a, b]) => cp >= a && cp <= b);
}

/**
 * A short description of an untrusted value for a warning. Never calls the value's own
 * `toString`/`valueOf`: JSON like `{"toString": 1}` makes String() throw.
 */
export function describe(value: unknown): string {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return String(value).slice(0, 32);
  return Array.isArray(value) ? "[array]" : "[object]";
}

/** A number from a number or a numeric string; NaN for anything else (objects are never coerced). */
export function toNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/gu;
const LETTER = /\p{L}/gu;

/**
 * "rtl" when most letters of `value` are from right-to-left scripts, so an ellipsis cuts the end
 * of the name rather than its start. A mostly-Latin name with one Arabic word stays "ltr".
 */
export function textDirection(value: string): "rtl" | "ltr" {
  const rtl = value.match(RTL_LETTER)?.length ?? 0;
  if (rtl === 0) return "ltr";
  const all = value.match(LETTER)?.length ?? 0;
  return rtl > all - rtl ? "rtl" : "ltr";
}

export function finite(input: unknown, fallback: number, min = -Infinity, max = Infinity, field = "number", warn?: Warn): number {
  const value = typeof input === "string" && input.trim() !== "" ? Number(input) : input;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    if (input !== undefined && input !== null) warn?.(`${field}: expected a finite number, got ${describe(input)}`);
    return fallback;
  }
  if (value < min || value > max) {
    warn?.(`${field}: ${value} clamped to [${min}, ${max}]`);
    return Math.min(max, Math.max(min, value));
  }
  return value;
}

export function integer(input: unknown, fallback: number, min = -Infinity, max = Infinity, field = "integer", warn?: Warn): number {
  return Math.trunc(finite(input, fallback, min, max, field, warn));
}

/**
 * A display string: NFC, controls and bidi overrides removed, whitespace collapsed, excess
 * combining marks dropped, and cut to `maxGraphemes` whole grapheme clusters (an emoji or an
 * accented letter is never split).
 */
export function text(input: unknown, maxGraphemes: number, fallback = "", field = "text", warn?: Warn): string {
  if (input === undefined || input === null) return fallback;
  const raw = typeof input === "string" ? input : typeof input === "number" ? String(input) : "";
  if (!raw) return fallback;
  // Bound work before segmenting: no card shows more than a few hundred characters.
  const limit = maxGraphemes * 16;
  const cut = raw.length > limit;
  let bounded = cut ? raw.slice(0, limit) : raw;
  // Never leave half a surrogate pair at the cut.
  if (cut && /[\ud800-\udbff]$/.test(bounded)) bounded = bounded.slice(0, -1);
  const cleaned = bounded
    .normalize("NFC")
    .replace(STRIP, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(STRAY_KANA_MARKS, (_, before: string, marks: string) => before + marks.replace(/\u{FF9E}/gu, "\u{309B}").replace(/\u{FF9F}/gu, "\u{309C}"));
  const generic = HAS_GENERIC_MARK.test(cleaned);
  const out: string[] = [];
  let truncated = cut;
  for (const { segment } of segmenter.segment(cleaned)) {
    if (out.length >= maxGraphemes) {
      truncated = true;
      break;
    }
    const kept = limitMarks(segment, generic);
    if (kept) out.push(kept);
  }
  if (truncated && out.length) {
    warn?.(`${field}: truncated to ${maxGraphemes} characters`);
    return `${out.slice(0, Math.max(1, maxGraphemes - 1)).join("").trimEnd()}…`;
  }
  const result = out.join("");
  return result || fallback;
}

function limitMarks(grapheme: string, generic: boolean): string {
  if (!generic && grapheme.length <= 3) return grapheme;
  let base = -1;
  let marks = 0;
  let out = "";
  for (const ch of grapheme) {
    const cp = ch.codePointAt(0)!;
    if (generic && isGenericMark(cp) && (base === -1 || !geistHas(base) || !geistHas(cp))) continue;
    if (base === -1) base = cp;
    else if (COMBINING.test(ch) && ++marks > MAX_MARKS) continue;
    out += ch;
  }
  return out;
}

export function list<T>(input: unknown, max: number, field = "list", warn?: Warn): T[] {
  if (!Array.isArray(input)) {
    if (input !== undefined && input !== null) warn?.(`${field}: expected an array`);
    return [];
  }
  if (input.length > max) warn?.(`${field}: ${input.length} items, only the first ${max} are used`);
  return input.slice(0, max) as T[];
}

export function oneOf<T extends string>(input: unknown, options: readonly T[], fallback: T, field = "value", warn?: Warn): T {
  if (typeof input === "string" && (options as readonly string[]).includes(input)) return input as T;
  if (input !== undefined && input !== null) warn?.(`${field}: unknown value ${describe(input)}`);
  return fallback;
}

/** An image reference: an http(s) URL or a base64 data:image URI, else null. */
export function imageUrl(input: unknown, field = "image", warn?: Warn): string | null {
  if (typeof input !== "string") {
    if (input !== undefined && input !== null) warn?.(`${field}: expected a URL string`);
    return null;
  }
  const value = input.trim();
  if (!value) return null;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) return value;
  if (value.length > 2048) {
    warn?.(`${field}: URL too long`);
    return null;
  }
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    // fall through
  }
  warn?.(`${field}: not an http(s) or data:image URL`);
  return null;
}

/** Discord custom emoji markup (`<:name:id>` / `<a:name:id>`), as a CDN image URL. */
export function discordEmojiUrl(input: string): string | null {
  const match = /^<(a?):[\w~]{1,64}:(\d{15,21})>$/.exec(input.trim());
  if (!match) return null;
  return `https://cdn.discordapp.com/emojis/${match[2]}.${match[1] ? "gif" : "png"}?size=96`;
}
