import { availableParallelism } from "node:os";
import { Renderer as Takumi } from "@takumi-rs/core";
import { fromJsx } from "@takumi-rs/helpers/jsx";
import { createElement } from "react";
import type { CardContext, CardDefinition, CardImage } from "./card";
import { parseColor, toHex } from "./color";
import { EmojiStore, findEmoji, isEmoji, TWEMOJI_BASE } from "./emoji";
import { FontSet, type CustomFont } from "./fonts";
import { ImageStore, type ResolvedImage } from "./images";
import { Limiter, QueueFullError } from "./limiter";
import { untilAborted } from "./lru";
import type { FetchPolicy } from "./net";

export type StaticFormat = "png" | "webp" | "jpeg";
export type AnimatedFormat = "gif" | "webp" | "apng";

export interface RendererOptions {
  /** Output pixels per CSS pixel. 2 gives crisp cards on high-DPI screens. @default 2 */
  scale?: number;
  /** Default format for still images. @default "png" */
  format?: StaticFormat;
  /** Lossy quality (0-100) for WebP and JPEG output. @default 90 */
  quality?: number;
  /** Renders running at once. @default the number of CPU cores */
  concurrency?: number;
  /** Renders allowed to wait beyond `concurrency` (counted from the moment `render` is called, downloads included); past that `render` rejects at once with `QueueFullError`. @default 256 */
  maxQueue?: number;
  /** Deadline for one render, downloads included. 0 or Infinity means none. @default 15000 */
  timeoutMs?: number;
  /** Network policy for images in card data (avatars, backgrounds, crops). */
  images?: Partial<Pick<FetchPolicy, "timeoutMs" | "maxBytes" | "maxRedirects" | "allowPrivateNetwork" | "allowedHosts" | "fetch" | "resolve">> & {
    /** Bytes of resampled images kept in memory. @default 64 MiB */
    cacheBytes?: number;
    /** How long a downloaded image is reused. @default 1 hour */
    cacheTtlMs?: number;
    /** How long a failed image URL is not retried. @default 60 s */
    negativeTtlMs?: number;
    /** Largest decoded size accepted, in pixels per frame. @default 25 megapixels */
    maxInputPixels?: number;
    /** Most frames kept from an animated image. @default 120 */
    maxFrames?: number;
  };
  /**
   * Emoji images, or `false` to draw emoji with fonts only. `baseUrl` points at a Twemoji SVG mirror
   * (file names like `1f525.svg`); it is operator-controlled, so a custom one may be on a private
   * network.
   */
  emoji?: false | { baseUrl?: string; timeoutMs?: number; fetch?: typeof fetch; resolve?: FetchPolicy["resolve"] };
  fonts?: {
    /** Download Noto fonts on demand for non-Latin text. @default true */
    fallbacks?: boolean;
    /** Keep downloaded fallback fonts in this directory across restarts. */
    cacheDir?: string;
    /** Extra fonts, e.g. self-hosted fonts for offline use. */
    custom?: CustomFont[];
    fetch?: typeof fetch;
    resolve?: FetchPolicy["resolve"];
  };
  animation?: {
    /**
     * Animated WebP is animated by Discord (all clients since late 2024) and Fluxer, and is far
     * smaller and cheaper to encode than GIF. Use "gif" for very old clients. APNG is not
     * animated by Discord. @default "webp"
     */
    format?: AnimatedFormat;
    /** @default 15 */
    fps?: number;
    /** Longest animation produced; longer sources are cut. @default 4000 */
    maxDurationMs?: number;
    /**
     * Largest animation returned. A bigger one is replaced by a still PNG with a warning, so an
     * upload never fails on Discord's limit (10 MiB on servers without boosts). @default 8 MiB
     */
    maxBytes?: number;
  };
  /**
   * Colour behind the card's rounded corners where transparency is lost: JPEG, and animated
   * WebP/GIF (takumi's lossy animated WebP drops alpha; GIF has 1-bit alpha). Discord's dark
   * theme by default. @default "#313338"
   */
  matte?: string;
  /** Memory the native renderer keeps for decoded fonts, images and glyphs. @default 128 MiB */
  rendererCacheBytes?: number;
}

export interface RenderOptions {
  format?: StaticFormat;
  /** Produce an animation when the card has animated images (e.g. an animated avatar). */
  animated?: boolean;
  animatedFormat?: AnimatedFormat;
  scale?: number;
  quality?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface RenderResult {
  buffer: Buffer;
  /** File extension of `buffer`. */
  format: StaticFormat | AnimatedFormat;
  mimeType: string;
  width: number;
  height: number;
  animated: boolean;
  /** Problems with the input that were worked around (bad numbers, failed images...). */
  warnings: string[];
  /** Wall time of the whole render. */
  elapsedMs: number;
}

export interface RendererStats {
  running: number;
  queued: number;
  /** Renders accepted and not finished, including those still downloading images. */
  inFlight: number;
  rendered: number;
  failed: number;
  images: { entries: number; bytes: number };
  emoji: { entries: number; bytes: number };
}

const MIME: Record<StaticFormat | AnimatedFormat, string> = {
  png: "image/png",
  webp: "image/webp",
  jpeg: "image/jpeg",
  gif: "image/gif",
  apng: "image/apng",
};

const EMOJI_HOSTS = ["cdn.jsdelivr.net"];

/** Most warnings kept per render; a hostile payload should not cost more to report than to draw. */
const MAX_WARNINGS = 50;

/**
 * Renders cards. Create one per process and share it: it owns the font, image and emoji caches,
 * and limits how many renders run at once. Layout and rasterisation run on native threads, so
 * rendering does not block the event loop (a bot's gateway heartbeat keeps beating).
 */
export class NeviRenderer {
  private readonly takumi: Takumi;
  private readonly fonts: FontSet;
  private readonly images: ImageStore;
  private readonly emoji: EmojiStore | null;
  private readonly limiter: Limiter;
  private readonly options: Required<Pick<RendererOptions, "scale" | "format" | "quality" | "timeoutMs" | "matte">> & {
    animation: Required<NonNullable<RendererOptions["animation"]>>;
  };
  private rendered = 0;
  /** Renders accepted and not yet settled, at any stage (downloads included). */
  private admitted = 0;
  private failed = 0;

  constructor(options: RendererOptions = {}) {
    this.options = {
      scale: num(options.scale, 2, 0.25, 4),
      format: pick(options.format, STATIC_FORMATS, "png"),
      quality: Math.round(num(options.quality, 90, 1, 100)),
      timeoutMs: ms(options.timeoutMs, 15_000),
      matte: toHex({ ...(parseColor(options.matte) ?? { r: 0x31, g: 0x33, b: 0x38 }), a: 1 }),
      animation: {
        format: pick(options.animation?.format, ANIMATED_FORMATS, "webp"),
        fps: Math.round(num(options.animation?.fps, 15, 1, 50)),
        maxDurationMs: num(options.animation?.maxDurationMs, 4000, 100, 20_000),
        maxBytes: Math.floor(num(options.animation?.maxBytes, 8 * 1024 * 1024, 1024, 1024 * 1024 * 1024)),
      },
    };
    this.takumi = new Takumi({ cache: { maxBytes: Math.floor(num(options.rendererCacheBytes, 128 * 1024 * 1024, 0, Number.MAX_SAFE_INTEGER)) } });
    this.limiter = new Limiter(
      Math.floor(num(options.concurrency, availableParallelism(), 1, 1024)),
      Math.floor(num(options.maxQueue, 256, 0, 1_000_000)),
    );

    const img = options.images ?? {};
    this.images = new ImageStore({
      policy: {
        timeoutMs: ms(img.timeoutMs, 5000),
        maxBytes: Math.floor(num(img.maxBytes, 10 * 1024 * 1024, 1, 1024 * 1024 * 1024)),
        maxRedirects: Math.floor(num(img.maxRedirects, 3, 0, 20)),
        allowPrivateNetwork: img.allowPrivateNetwork ?? false,
        allowedHosts: img.allowedHosts,
        fetch: img.fetch,
        resolve: img.resolve,
      },
      cacheBytes: num(img.cacheBytes, 64 * 1024 * 1024, 0, Number.MAX_SAFE_INTEGER),
      cacheTtlMs: ms(img.cacheTtlMs, 60 * 60 * 1000),
      negativeTtlMs: ms(img.negativeTtlMs, 60 * 1000),
      maxInputPixels: Math.floor(num(img.maxInputPixels, 25_000_000, 1, 1_000_000_000)),
      maxFrames: Math.floor(num(img.maxFrames, 120, 1, 1000)),
      maxDurationMs: this.options.animation.maxDurationMs,
    });

    this.emoji =
      options.emoji === false
        ? null
        : new EmojiStore({
            baseUrl: options.emoji?.baseUrl ?? TWEMOJI_BASE,
            negativeTtlMs: 5 * 60 * 1000,
            policy: {
              timeoutMs: ms(options.emoji?.timeoutMs, 4000),
              maxBytes: 256 * 1024,
              maxRedirects: 2,
              allowPrivateNetwork: options.emoji?.baseUrl !== undefined,
              allowedHosts: options.emoji?.baseUrl ? undefined : EMOJI_HOSTS,
              fetch: options.emoji?.fetch,
              resolve: options.emoji?.resolve,
            },
          });

    this.fonts = new FontSet({
      fallbacks: options.fonts?.fallbacks ?? true,
      cacheDir: options.fonts?.cacheDir,
      custom: options.fonts?.custom ?? [],
      negativeTtlMs: 5 * 60 * 1000,
      policy: {
        timeoutMs: 10_000,
        maxBytes: 16 * 1024 * 1024,
        maxRedirects: 2,
        allowPrivateNetwork: false,
        allowedHosts: EMOJI_HOSTS,
        fetch: options.fonts?.fetch,
        resolve: options.fonts?.resolve,
      },
    });
  }

  stats(): RendererStats {
    return {
      running: this.limiter.running,
      queued: this.limiter.queued,
      inFlight: this.admitted,
      rendered: this.rendered,
      failed: this.failed,
      images: this.images.stats,
      emoji: this.emoji?.stats ?? { entries: 0, bytes: 0 },
    };
  }

  async render<Input, Model>(card: CardDefinition<Input, Model>, input: Input, options: RenderOptions = {}): Promise<RenderResult> {
    // Shed load before doing any work: the limiter below only bounds rasterising, and a burst
    // would otherwise download and decode every image before the first QueueFullError.
    const capacity = this.limiter.concurrency + this.limiter.maxQueue;
    if (this.admitted >= capacity) throw new QueueFullError(this.admitted - this.limiter.concurrency);
    this.admitted++;
    try {
      return await this.renderAdmitted(card, input, options);
    } finally {
      this.admitted--;
    }
  }

  private async renderAdmitted<Input, Model>(card: CardDefinition<Input, Model>, input: Input, options: RenderOptions): Promise<RenderResult> {
    const started = performance.now();
    const warnings: string[] = [];
    let dropped = 0;
    const warn = (message: string): void => {
      if (warnings.length < MAX_WARNINGS) warnings.push(message);
      else dropped++;
    };
    const timeoutMs = ms(options.timeoutMs, this.options.timeoutMs);
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const scale = num(options.scale, this.options.scale, 0.25, 4);
    const quality = Math.round(num(options.quality, this.options.quality, 1, 100));
    const wantAnimated = options.animated === true;

    try {
      const model = card.normalize(input, warn);
      const width = Math.round(resolveSize(card.width, model));
      const height = Math.round(resolveSize(card.height, model));

      // 1. Images, in parallel, through the vetted loader.
      const requests = Object.entries(card.images?.(model) ?? {});
      const resolved = new Map<string, ResolvedImage>();
      await Promise.all(
        requests.map(async ([key, request]) => {
          if (!request.url) return;
          const outcome = await this.images.load(request, scale, wantAnimated, signal);
          if (outcome.ok) resolved.set(key, outcome.image);
          // Keys can hold a whole data: URI; a warning names it, it does not repeat megabytes of it.
          else warn(`image ${key.length > 96 ? `${key.slice(0, 93)}...` : key}: ${outcome.reason}`);
        }),
      );
      signal.throwIfAborted();

      const animatedImages = [...resolved.values()].filter((i) => i.animated);
      const animate = wantAnimated && animatedImages.length > 0;
      const context: CardContext = {
        animated: animate,
        image: (key): CardImage | null => {
          const image = resolved.get(key);
          return image ? { src: image.src, animated: image.animated } : null;
        },
      };

      const format = animate
        ? pick(options.animatedFormat, ANIMATED_FORMATS, this.options.animation.format)
        : pick(options.format, STATIC_FORMATS, this.options.format);

      // 2. Layout tree. Where the format loses transparency, the rounded corners sit on a matte
      // instead of turning black or jagged.
      let element = card.render(model, context);
      if (format === "jpeg" || (animate && format !== "apng")) {
        element = createElement("div", { style: { display: "flex", width, height, backgroundColor: this.options.matte } }, element);
      }
      const { node } = await fromJsx(element, { defaultStyles: false });

      // 3. Emoji in the tree's text, drawn as images.
      const texts: string[] = [];
      collectText(node, (text) => texts.push(text));
      let graphemeImages: Record<string, string> = {};
      let emojiSources: Array<{ src: string; data: Uint8Array }> = [];
      if (this.emoji) {
        const found = new Set<string>();
        for (const text of texts) findEmoji(text, found);
        if (found.size > 0) {
          const loaded = await this.emoji.loadAll(found, signal);
          graphemeImages = loaded.graphemeImages;
          emojiSources = loaded.sources;
          if (loaded.missing.length) warn(`emoji not found: ${loaded.missing.join(" ")}`);
        }
      }
      signal.throwIfAborted();

      const { tree, dropped: undrawable, needed } = finishTree(node, graphemeImages, this.fonts, card.emojiStyle);
      if (undrawable) warn(`text: dropped ${undrawable} character${undrawable === 1 ? "" : "s"} no font or emoji image draws`);

      const sources = [...[...resolved.values()].map((i) => ({ src: i.src, data: i.data })), ...emojiSources];
      const outW = Math.round(width * scale);
      const outH = Math.round(height * scale);
      const layout = {
        width: outW,
        height: outH,
        devicePixelRatio: scale,
        // Lazy fallback fonts stop being awaited when this render's signal aborts.
        fonts: this.fonts.entriesFor(signal) as never,
        // The renderer never downloads anything itself: every image was fetched above.
        images: { sources, allowUrl: () => false, throwOnError: false },
        signal,
      };

      // 4. Fallback faces this text needs, downloaded and held by the renderer before prepare.
      await untilAborted(this.fonts.pinFallbacks(this.takumi, needed), signal);

      // Prepare (font downloads and image decoding happen here), outside the concurrency
      // slot, so a slow font CDN delays only the renders that need that font.
      // Bounded by the deadline too: prepare shares native threads with image decoding.
      const prepared = await untilAborted(animate
        ? this.takumi.prepareAnimation({
            ...layout,
            scenes: [{ node: tree, durationMs: clamp(Math.max(...animatedImages.map((i) => i.durationMs)) || 1000, 100, this.options.animation.maxDurationMs) }],
            fps: this.options.animation.fps,
            format,
            ...(format === "webp" ? { quality } : {}),
          } as never)
        : this.takumi.prepare(tree as never, layout as never), signal);
      signal.throwIfAborted();

      // 5. Rasterise, bounded by the concurrency limit. The deadline rejects at once; the slot
      // stays taken until the native job really finishes, so `concurrency` stays honest.
      const release = await this.limiter.acquire(signal);
      let job: Promise<Buffer>;
      try {
        job = animate
          ? this.takumi.renderAnimation(prepared as never, { signal })
          : this.takumi.render(prepared as never, { format, ...(format === "png" ? {} : { quality }), signal } as never);
      } catch (error) {
        release();
        throw error;
      }
      job.then(release, release);
      let buffer = await untilAborted(job, signal);
      signal.throwIfAborted();

      // 6. An animation over budget would fail to upload: send the still card instead.
      let outFormat: StaticFormat | AnimatedFormat = format;
      let animated = animate;
      if (animate && buffer.byteLength > this.options.animation.maxBytes) {
        warn(`animation: ${buffer.byteLength} bytes is over the ${this.options.animation.maxBytes} byte budget, rendered still`);
        // Rebuilt without the matte: PNG keeps the rounded corners transparent.
        const { node: stillNode } = await fromJsx(card.render(model, { ...context, animated: false }), { defaultStyles: false });
        const stillTree = finishTree(stillNode, graphemeImages, this.fonts, card.emojiStyle);
        const still = await untilAborted(this.takumi.prepare(stillTree.tree as never, layout as never), signal);
        const releaseStill = await this.limiter.acquire(signal);
        let stillJob: Promise<Buffer>;
        try {
          stillJob = this.takumi.render(still as never, { format: "png", signal } as never);
        } catch (error) {
          releaseStill();
          throw error;
        }
        stillJob.then(releaseStill, releaseStill);
        buffer = await untilAborted(stillJob, signal);
        signal.throwIfAborted();
        outFormat = "png";
        animated = false;
      }

      this.rendered++;
      return {
        buffer,
        format: outFormat,
        mimeType: MIME[outFormat],
        width: outW,
        height: outH,
        animated,
        warnings: dropped ? [...warnings, `${dropped} more warnings not shown`] : warnings,
        elapsedMs: performance.now() - started,
      };
    } catch (error) {
      this.failed++;
      if (deadline.aborted && !options.signal?.aborted) {
        throw new RenderTimeoutError(timeoutMs, error);
      }
      throw error;
    }
  }

  /** Renders a card to an SVG document (text as paths). Mostly useful for debugging layouts. */
  async renderSvg<Input, Model>(card: CardDefinition<Input, Model>, input: Input): Promise<string> {
    const model = card.normalize(input, () => {});
    const width = Math.round(resolveSize(card.width, model));
    const height = Math.round(resolveSize(card.height, model));
    const { node } = await fromJsx(card.render(model, { animated: false, image: () => null }), { defaultStyles: false });
    const { tree, needed } = finishTree(node, {}, this.fonts, card.emojiStyle);
    const signal = AbortSignal.timeout(this.options.timeoutMs);
    try {
      await untilAborted(this.fonts.pinFallbacks(this.takumi, needed), signal);
      const prepared = await untilAborted(
        this.takumi.prepare(tree as never, { width, height, fonts: this.fonts.entriesFor(signal), images: { sources: [], allowUrl: () => false, throwOnError: false }, signal } as never),
        signal,
      );
      return await untilAborted(this.takumi.renderSvg(prepared as never, { signal } as never), signal);
    } catch (error) {
      if (signal.aborted) throw new RenderTimeoutError(this.options.timeoutMs, error);
      throw error;
    }
  }
}

export class RenderTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    override readonly cause?: unknown,
  ) {
    super(`Render did not finish within ${timeoutMs} ms`);
    this.name = "RenderTimeoutError";
  }
}

type TreeNode = { type?: string; text?: string; children?: unknown; style?: unknown; tagName?: unknown };

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Joiners, variation selectors, tags and spaces: never drawn by themselves. */
const INVISIBLE = /[\s\p{M}\p{Cf}]/u;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * Removes what nothing can draw: emoji without an image, and graphemes no listed font covers.
 * Left in, takumi draws a NO GLYPH box and, worse, stops font fallback for the rest of that text
 * run, so one stray character turns its covered neighbours into boxes too. Returns how many
 * graphemes were dropped.
 */
function dropUndrawable(node: unknown, images: Record<string, string>, fonts: FontSet, needed: Set<number>, depth = 0): number {
  if (!node || typeof node !== "object" || depth > 256) return 0;
  const n = node as TreeNode;
  let dropped = 0;
  // Printable ASCII is all Geist: nothing to drop, no fallback face to list.
  if (typeof n.text === "string" && n.text && !PRINTABLE_ASCII.test(n.text)) {
    const original = n.text;
    let out = "";
    for (const { segment } of graphemes.segment(original)) {
      if (images[segment]) {
        out += segment;
        continue;
      }
      let drawable = !isEmoji(segment);
      if (drawable) {
        for (const ch of segment) {
          const cp = ch.codePointAt(0)!;
          if (!INVISIBLE.test(ch) && !fonts.covers(cp)) {
            drawable = false;
            break;
          }
        }
      }
      if (drawable) {
        out += segment;
        // Upper case too: labels draw their text with `textTransform: uppercase`.
        for (const ch of segment + segment.toUpperCase()) {
          const cp = ch.codePointAt(0)!;
          if (cp >= 0x80 && fonts.needsFallback(cp)) needed.add(cp);
        }
      } else dropped++;
    }
    if (dropped) {
      out = out.replace(/\s{2,}/g, " ");
      if (!/^\s/.test(original)) out = out.trimStart();
      if (!/\s$/.test(original)) out = out.trimEnd();
      if (out) n.text = out;
      else {
        // fromJsx folds `<div style>{emoji}</div>` into one styled text node: keep the box
        // (a sprinkler badge, an avatar disc) by turning it into an empty container.
        delete n.text;
        n.type = "container";
        n.children = [];
      }
    }
  }
  if (Array.isArray(n.children)) for (const child of n.children) dropped += dropUndrawable(child, images, fonts, needed, depth + 1);
  return dropped;
}

/**
 * The tree takumi lays out: undrawable text dropped, emoji turned into inline images, and the
 * codepoints that take a fallback face. Emoji go in as `<img>` nodes rather than takumi's
 * `graphemeImages`, which (as of 2.23.2) leaks native memory on every render that uses it.
 */
function finishTree(
  node: unknown,
  images: Record<string, string>,
  fonts: FontSet,
  emojiStyle?: CardDefinition<unknown, unknown>["emojiStyle"],
): { tree: unknown; dropped: number; needed: Set<number> } {
  const needed = new Set<number>();
  const dropped = dropUndrawable(node, images, fonts, needed);
  const tree = Object.keys(images).length > 0 ? inlineEmoji(node, images, emojiStyle ? { ...EMOJI_STYLE, ...emojiStyle } : EMOJI_STYLE) : node;
  return { tree, dropped, needed };
}

const EMOJI_STYLE = { display: "inline", width: "1em", height: "1em", margin: "0 0.05em", verticalAlign: "-0.1em" };

function inlineEmoji(node: unknown, images: Record<string, string>, style: object, depth = 0): unknown {
  if (!node || typeof node !== "object" || depth > 256) return node;
  const n = node as TreeNode;
  if (typeof n.text === "string") {
    if (PRINTABLE_ASCII.test(n.text)) return node;
    const children: unknown[] = [];
    let run = "";
    let found = false;
    for (const { segment } of graphemes.segment(n.text)) {
      const src = images[segment];
      if (!src) {
        run += segment;
        continue;
      }
      found = true;
      if (run) children.push({ type: "text", text: run, style: { display: "inline" } });
      run = "";
      children.push({ type: "image", src, style });
    }
    if (!found) return node;
    if (run) children.push({ type: "text", text: run, style: { display: "inline" } });
    // The text node's own box (size, padding, flex centring, ellipsis) stays on the container.
    return { type: "container", ...(n.tagName === undefined ? {} : { tagName: n.tagName }), style: n.style, children };
  }
  if (Array.isArray(n.children)) return { ...n, children: n.children.map((child) => inlineEmoji(child, images, style, depth + 1)) };
  return node;
}

function collectText(node: unknown, visit: (text: string) => void, depth = 0): void {
  if (!node || typeof node !== "object" || depth > 256) return;
  const n = node as TreeNode;
  if (typeof n.text === "string") visit(n.text);
  if (Array.isArray(n.children)) for (const child of n.children) collectText(child, visit, depth + 1);
}

function resolveSize<M>(size: number | ((model: M) => number), model: M): number {
  return typeof size === "function" ? size(model) : size;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
}

/** A finite number in [lo, hi], or `fallback` for anything else (NaN, strings, undefined). */
function num(value: unknown, fallback: number, lo: number, hi: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : fallback;
}

/** Longest delay timers accept; `Infinity` means "no timeout" and maps here. */
const MAX_MS = 2_147_483_647;

/** A timeout: Infinity, 0 or less mean "none" (the longest timer); NaN and non-numbers mean `fallback`. */
function ms(value: unknown, fallback: number): number {
  if (value === Infinity || (typeof value === "number" && value <= 0)) return MAX_MS;
  return Math.round(num(value, fallback, 1, MAX_MS));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

const STATIC_FORMATS: readonly StaticFormat[] = ["png", "webp", "jpeg"];
const ANIMATED_FORMATS: readonly AnimatedFormat[] = ["webp", "gif", "apng"];
