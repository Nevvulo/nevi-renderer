import { availableParallelism } from "node:os";
import { Renderer as Takumi } from "@takumi-rs/core";
import { fromJsx } from "@takumi-rs/helpers/jsx";
import type { CardContext, CardDefinition, CardImage } from "./card";
import { EmojiStore, findEmoji, TWEMOJI_BASE } from "./emoji";
import { FontSet, type CustomFont } from "./fonts";
import { ImageStore, type ResolvedImage } from "./images";
import { Limiter, QueueFullError } from "./limiter";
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
  /** Deadline for one render, downloads included. @default 15000 */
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
  };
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

/**
 * Renders cards. Create one per process and share it: it owns the font, image and emoji caches,
 * and limits how many renders run at once. Layout and rasterisation run on native threads, so
 * rendering does not block the event loop (a bot's gateway heartbeat keeps beating).
 */
/** Most warnings kept per render; a hostile payload should not cost more to report than to draw. */
const MAX_WARNINGS = 50;

export class NeviRenderer {
  private readonly takumi: Takumi;
  private readonly fonts: FontSet;
  private readonly images: ImageStore;
  private readonly emoji: EmojiStore | null;
  private readonly limiter: Limiter;
  private readonly options: Required<Pick<RendererOptions, "scale" | "format" | "quality" | "timeoutMs">> & {
    animation: Required<NonNullable<RendererOptions["animation"]>>;
  };
  private rendered = 0;
  /** Renders accepted and not yet settled, at any stage (downloads included). */
  private admitted = 0;
  private failed = 0;

  constructor(options: RendererOptions = {}) {
    this.options = {
      scale: clamp(options.scale ?? 2, 0.25, 4),
      format: options.format ?? "png",
      quality: clamp(options.quality ?? 90, 1, 100),
      timeoutMs: options.timeoutMs ?? 15_000,
      animation: {
        format: options.animation?.format ?? "webp",
        fps: clamp(options.animation?.fps ?? 15, 1, 50),
        maxDurationMs: clamp(options.animation?.maxDurationMs ?? 4000, 100, 20_000),
      },
    };
    this.takumi = new Takumi({ cache: { maxBytes: options.rendererCacheBytes ?? 128 * 1024 * 1024 } });
    this.limiter = new Limiter(Math.max(1, options.concurrency ?? availableParallelism()), Math.max(0, options.maxQueue ?? 256));

    const img = options.images ?? {};
    this.images = new ImageStore({
      policy: {
        timeoutMs: img.timeoutMs ?? 5000,
        maxBytes: img.maxBytes ?? 10 * 1024 * 1024,
        maxRedirects: img.maxRedirects ?? 3,
        allowPrivateNetwork: img.allowPrivateNetwork ?? false,
        allowedHosts: img.allowedHosts,
        fetch: img.fetch,
        resolve: img.resolve,
      },
      cacheBytes: img.cacheBytes ?? 64 * 1024 * 1024,
      cacheTtlMs: img.cacheTtlMs ?? 60 * 60 * 1000,
      negativeTtlMs: img.negativeTtlMs ?? 60 * 1000,
      maxInputPixels: img.maxInputPixels ?? 25_000_000,
      maxFrames: img.maxFrames ?? 120,
    });

    this.emoji =
      options.emoji === false
        ? null
        : new EmojiStore({
            baseUrl: options.emoji?.baseUrl ?? TWEMOJI_BASE,
            negativeTtlMs: 5 * 60 * 1000,
            policy: {
              timeoutMs: options.emoji?.timeoutMs ?? 4000,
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
    const deadline = AbortSignal.timeout(options.timeoutMs ?? this.options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const scale = clamp(options.scale ?? this.options.scale, 0.25, 4);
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
          else warn(`image ${key}: ${outcome.reason}`);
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

      // 2. Layout tree.
      const { node } = await fromJsx(card.render(model, context), { defaultStyles: false });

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

      const sources = [...[...resolved.values()].map((i) => ({ src: i.src, data: i.data })), ...emojiSources];
      const shared = {
        width: width * scale,
        height: height * scale,
        devicePixelRatio: scale,
        fonts: this.fonts.entries as never,
        graphemeImages,
        // The renderer never downloads anything itself: every image was fetched above.
        images: { sources, allowUrl: () => false, throwOnError: false },
        signal,
      };

      // 4. Rasterise, bounded by the concurrency limit.
      const release = await this.limiter.acquire(signal);
      let buffer: Buffer;
      let format: StaticFormat | AnimatedFormat;
      try {
        if (animate) {
          format = options.animatedFormat ?? this.options.animation.format;
          const longest = Math.max(...animatedImages.map((i) => i.durationMs));
          const durationMs = clamp(longest || 1000, 100, this.options.animation.maxDurationMs);
          buffer = await this.takumi.renderAnimation({
            ...shared,
            scenes: [{ node, durationMs }],
            fps: this.options.animation.fps,
            format,
            ...(format === "webp" ? { quality: options.quality ?? this.options.quality } : {}),
          } as never);
        } else {
          format = options.format ?? this.options.format;
          buffer = await this.takumi.render(node, {
            ...shared,
            format,
            ...(format === "png" ? {} : { quality: options.quality ?? this.options.quality }),
          } as never);
        }
      } finally {
        release();
      }

      this.rendered++;
      return {
        buffer,
        format,
        mimeType: MIME[format],
        width: width * scale,
        height: height * scale,
        animated: animate,
        warnings: dropped ? [...warnings, `${dropped} more warnings not shown`] : warnings,
        elapsedMs: performance.now() - started,
      };
    } catch (error) {
      this.failed++;
      if (deadline.aborted && !options.signal?.aborted) {
        throw new RenderTimeoutError(options.timeoutMs ?? this.options.timeoutMs, error);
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
    return this.takumi.renderSvg(node, { width, height, fonts: this.fonts.entries as never, images: { sources: [], allowUrl: () => false, throwOnError: false } } as never);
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

type TreeNode = { type?: string; text?: string; children?: unknown };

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
