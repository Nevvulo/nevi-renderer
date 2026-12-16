import { InFlight, Lru, untilAborted } from "./lru";
import { FetchError, safeFetch, type FetchPolicy } from "./net";

/**
 * Twemoji is maintained at jdecked/twemoji since Twitter stopped (twitter/twemoji ends at 14.0).
 * Pinned so a render never changes under a deploy.
 */
export const TWEMOJI_BASE = "https://cdn.jsdelivr.net/gh/jdecked/twemoji@17.0.3/assets/svg/";

const ZWJ = "\u200d";
const VS15 = "\ufe0e";
const VS16 = "\ufe0f";
const EXTENDED_PICTOGRAPHIC = /^\p{Extended_Pictographic}/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}/u;
const MODIFIED = /^\p{Emoji_Modifier_Base}\p{Emoji_Modifier}/u;
const FLAG = /^\p{Regional_Indicator}{2}$/u;
const KEYCAP = /^[#*0-9]\ufe0f?\u20e3$/u;
const TAG_FLAG = /^\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}$/u;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Whether a grapheme cluster is an emoji to draw as an image (rather than a text symbol). */
export function isEmoji(grapheme: string): boolean {
  if (grapheme.includes(VS15)) return false;
  if (FLAG.test(grapheme) || KEYCAP.test(grapheme) || TAG_FLAG.test(grapheme)) return true;
  if (!EXTENDED_PICTOGRAPHIC.test(grapheme)) return false;
  return grapheme.includes(VS16) || grapheme.includes(ZWJ) || EMOJI_PRESENTATION.test(grapheme) || MODIFIED.test(grapheme);
}

/** The emoji graphemes in `text`, each once. */
/**
 * For fields that hold an emoji by definition (badges, crops): a lone pictograph without FE0F,
 * such as the U+2764 heart typed in source code, gets emoji presentation so it draws as Twemoji
 * rather than as a small text glyph.
 */
export function asEmoji(value: string): string {
  return /^(?!\p{Emoji_Presentation})\p{Extended_Pictographic}$/u.test(value) ? value + "\u{FE0F}" : value;
}

export function findEmoji(text: string, into: Set<string> = new Set()): Set<string> {
  // Fast path: most text has no astral or symbol characters at all.
  if (!/[\u00a9\u00ae\u2000-\u3299\ud83c-\ud83e#*0-9]/.test(text)) return into;
  for (const { segment } of segmenter.segment(text)) if (isEmoji(segment)) into.add(segment);
  return into;
}

/**
 * The Twemoji file name for an emoji, following Twemoji's own rule: FE0F is kept only in
 * sequences that contain a ZWJ (e.g. 🏃‍♂️ is 1f3c3-200d-2642-fe0f, ⌨️ is 2328).
 */
export function twemojiName(grapheme: string): string {
  const text = grapheme.includes(ZWJ) ? grapheme : grapheme.replaceAll(VS16, "");
  return [...text].map((c) => c.codePointAt(0)!.toString(16)).join("-");
}

export interface EmojiStoreOptions {
  policy: FetchPolicy;
  baseUrl: string;
  /** How long a missing emoji is remembered as missing. */
  negativeTtlMs: number;
}

type Outcome = { ok: true; src: string; data: Uint8Array } | { ok: false };

/**
 * Loads emoji SVGs with caching, de-duplication and negative caching. An emoji that fails to load
 * is drawn by the fonts instead, never failing the render.
 */
export class EmojiStore {
  private readonly cache = new Lru<Outcome>({
    maxEntries: 4096,
    maxBytes: 24 * 1024 * 1024,
    sizeOf: (o) => (o.ok ? o.data.byteLength + 128 : 64),
  });
  private readonly inflight = new InFlight<Outcome>();

  constructor(private readonly options: EmojiStoreOptions) {}

  get stats(): { entries: number; bytes: number } {
    return { entries: this.cache.size, bytes: this.cache.totalBytes };
  }

  /** Loads every emoji in `graphemes`; returns the renderer's `graphemeImages` and image sources. */
  async loadAll(
    graphemes: Iterable<string>,
    signal?: AbortSignal,
  ): Promise<{ graphemeImages: Record<string, string>; sources: Array<{ src: string; data: Uint8Array }>; missing: string[] }> {
    const graphemeImages: Record<string, string> = {};
    const sources = new Map<string, Uint8Array>();
    const missing: string[] = [];
    await Promise.all(
      [...graphemes].map(async (grapheme) => {
        const outcome = await this.load(grapheme, signal);
        if (outcome.ok) {
          graphemeImages[grapheme] = outcome.src;
          sources.set(outcome.src, outcome.data);
        } else {
          missing.push(grapheme);
        }
      }),
    );
    return { graphemeImages, sources: [...sources].map(([src, data]) => ({ src, data })), missing };
  }

  load(grapheme: string, signal?: AbortSignal): Promise<Outcome> {
    const name = twemojiName(grapheme);
    const cached = this.cache.get(name);
    if (cached) return Promise.resolve(cached);
    // Shared by every render waiting on this emoji: no single caller's signal cancels it.
    const shared = this.inflight.run(name, async () => {
      let url = `${this.options.baseUrl}${name}.svg`;
      let outcome: Outcome;
      try {
        let bytes: Uint8Array;
        try {
          ({ bytes } = await safeFetch(url, this.options.policy));
        } catch (error) {
          // A few ZWJ sequences are filed without FE0F (eye in speech bubble): try that once.
          const stripped = name.replace(/-fe0f/g, "");
          if (!(error instanceof FetchError && error.status === 404) || stripped === name) throw error;
          url = `${this.options.baseUrl}${stripped}.svg`;
          ({ bytes } = await safeFetch(url, this.options.policy));
        }
        const head = new TextDecoder().decode(bytes.subarray(0, 256));
        outcome = /<svg[\s>]/i.test(head) ? { ok: true, src: url, data: bytes } : { ok: false };
      } catch (error) {
        // A 404 is permanent for this pinned version; other failures are retried sooner.
        const permanent = error instanceof FetchError && error.status === 404;
        const transient = error instanceof FetchError && (error.code === "timeout" || error.code === "network");
        outcome = { ok: false };
        this.cache.set(name, outcome, permanent ? 24 * 60 * 60 * 1000 : transient ? Math.min(5_000, this.options.negativeTtlMs) : this.options.negativeTtlMs);
        return outcome;
      }
      this.cache.set(name, outcome, outcome.ok ? Number.POSITIVE_INFINITY : this.options.negativeTtlMs);
      return outcome;
    });
    return untilAborted(shared, signal).catch((): Outcome => ({ ok: false }));
  }
}
