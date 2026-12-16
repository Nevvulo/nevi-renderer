import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import sharp from "sharp";
import { Limiter } from "./limiter";
import { InFlight, Lru, untilAborted } from "./lru";
import { FetchError, safeFetch, type FetchPolicy } from "./net";

/** How a card wants an image delivered. */
export interface ImageRequest {
  /** http(s) URL or `data:image/...;base64,` URI. Empty or null means "no image". */
  url: string | null | undefined;
  /** Box the image is drawn in, in CSS pixels. It is resampled to this times the render scale. */
  width: number;
  height: number;
  /** `cover` crops to fill the box, `contain` fits inside it on a transparent background. */
  fit: "cover" | "contain";
  /** Keep animation frames when the source is animated and the render is animated. */
  animated?: boolean;
}

/** An image ready for the renderer: re-encoded, bounded in size, safe to decode. */
export interface ResolvedImage {
  src: string;
  data: Uint8Array;
  width: number;
  height: number;
  animated: boolean;
  /** Length of one loop of the animation, when animated. */
  durationMs: number;
}

export interface ImageStoreOptions {
  policy: FetchPolicy;
  /** Bytes of normalised images kept in memory. */
  cacheBytes: number;
  /** How long a normalised image is reused. */
  cacheTtlMs: number;
  /** How long a failed URL is remembered as failed, so it is not retried on every render. */
  negativeTtlMs: number;
  /** Largest decoded image accepted, in pixels per frame. */
  maxInputPixels: number;
  /** Most animation frames kept. */
  maxFrames: number;
  /** Longest animation the renderer plays; frames past it are not decoded. */
  maxDurationMs: number;
}

type Outcome = { ok: true; image: ResolvedImage } | { ok: false; reason: string };

const RASTER_MAGIC: Array<[string, (b: Uint8Array) => boolean]> = [
  ["png", (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ["jpeg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ["gif", (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38],
  ["webp", (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP"],
  // An ftyp box is 16 + 4n bytes; checking its size as libvips does keeps text like
  // `<!--ftypavif-->` (an SVG in disguise) from passing as AVIF.
  ["avif", (b) => ftypSize(b) && ascii(b, 4, 8) === "ftyp" && /^(avif|avis|mif1|msf1)$/.test(ascii(b, 8, 12))],
];

function ftypSize(b: Uint8Array): boolean {
  const size = ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0;
  return size >= 16 && size <= 64 && size % 4 === 0;
}

/** The format sharp must report for each sniffed format, so the decoder is the one we vetted. */
const DECODER: Record<string, string> = { png: "png", jpeg: "jpeg", gif: "gif", webp: "webp", avif: "heif" };

function ascii(b: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...b.subarray(start, end));
}

/** The raster format of `bytes`, or null for anything else (SVG, PDF, HTML error pages...). */
export function sniffRaster(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  for (const [name, test] of RASTER_MAGIC) if (test(bytes)) return name;
  return null;
}

const DATA_URI = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i;

/**
 * Downloads, validates and resamples images for cards, with caching. Every image a card draws
 * goes through here, so the renderer itself never touches the network or an unvetted decoder.
 */
export class ImageStore {
  private readonly cache: Lru<Outcome>;
  private readonly inflight = new InFlight<Outcome>();
  /**
   * Decodes run on libvips' threads, which Bun shares with the renderer. Leave one core free
   * so hostile images can slow other images down but never stall rasterising.
   */
  private readonly decodes = new Limiter(Math.max(1, availableParallelism() - 1), 1024);

  constructor(private readonly options: ImageStoreOptions) {
    this.cache = new Lru<Outcome>({
      maxEntries: 4096,
      maxBytes: options.cacheBytes,
      ttlMs: options.cacheTtlMs,
      sizeOf: (o) => (o.ok ? o.image.data.byteLength + 256 : 128),
    });
  }

  get stats(): { entries: number; bytes: number } {
    return { entries: this.cache.size, bytes: this.cache.totalBytes };
  }

  /**
   * Resolves `request` for drawing at `scale`. Returns null with a reason when there is no
   * usable image; callers draw a fallback instead of failing the card.
   */
  async load(request: ImageRequest, scale: number, wantAnimated: boolean, signal?: AbortSignal): Promise<Outcome> {
    const url = request.url?.trim();
    if (!url) return { ok: false, reason: "missing" };
    const animated = wantAnimated && request.animated === true;
    const w = Math.max(1, Math.round(request.width * scale));
    const h = Math.max(1, Math.round(request.height * scale));
    // data: URIs can be megabytes long; key them by content hash, not by the text itself.
    const id = url.startsWith("data:") ? `data:${createHash("sha256").update(url).digest("base64url")}` : url;
    const key = `${id}|${w}x${h}|${request.fit}|${animated ? "a" : "s"}`;

    const cached = this.cache.get(key);
    if (cached) return cached;
    // The download is shared by every render waiting on this key, so it runs without any one
    // caller's signal (the fetch timeout still bounds it); each caller stops waiting on its own.
    const shared = this.inflight.run(key, async () => {
      const outcome = await this.fetchAndNormalise(url, key, w, h, request.fit, animated);
      // A slow or unreachable host may be fine a moment later: remember that only briefly.
      const transient = !outcome.ok && /^(timeout|network|busy)/.test(outcome.reason);
      const ttl = outcome.ok ? this.options.cacheTtlMs : transient ? Math.min(5_000, this.options.negativeTtlMs) : this.options.negativeTtlMs;
      this.cache.set(key, outcome, ttl);
      return outcome;
    });
    return untilAborted(shared, signal).catch((): Outcome => ({ ok: false, reason: "aborted" }));
  }

  private async fetchAndNormalise(
    url: string,
    key: string,
    w: number,
    h: number,
    fit: "cover" | "contain",
    animated: boolean,
  ): Promise<Outcome> {
    let bytes: Uint8Array;
    try {
      bytes = url.startsWith("data:") ? decodeDataUri(url, this.options.policy.maxBytes) : (await safeFetch(url, this.options.policy)).bytes;
    } catch (error) {
      return { ok: false, reason: error instanceof FetchError ? `${error.code}: ${error.message}` : String(error) };
    }

    const format = sniffRaster(bytes);
    if (!format) return { ok: false, reason: "unsupported_format" };

    let release: () => void;
    try {
      release = await this.decodes.acquire();
    } catch {
      return { ok: false, reason: "busy: too many images decoding" };
    }
    try {
      // Without `animated`, the probe checks the pixel limit per frame and still reports the
      // page count and delays.
      const probe = await sharp(bytes, { limitInputPixels: this.options.maxInputPixels }).metadata();
      // libvips picks its loader by content; make sure it picked the one the sniff vetted (a
      // polyglot could otherwise reach the SVG loader).
      if (probe.format !== DECODER[format] || (format === "avif" && probe.compression !== "av1")) {
        return { ok: false, reason: "unsupported_format" };
      }
      const frameW = probe.width ?? 0;
      const frameH = probe.pageHeight ?? probe.height ?? 0;
      if (!frameW || !frameH) return { ok: false, reason: "decode_failed: no dimensions" };
      const perFrame = frameW * frameH;
      const pages = probe.pages ?? 1;
      // Every frame is decoded at once and then upscaled to the box, so bound input pixels,
      // output pixels and frame count, and skip frames past the longest animation played.
      let playable = 0;
      for (let t = 0; playable < pages && t < this.options.maxDurationMs; playable++) {
        const d = probe.delay?.[playable];
        t += d && d >= 20 ? d : 100;
      }
      const frames =
        animated && pages > 1
          ? Math.max(1, Math.min(
              pages,
              playable,
              this.options.maxFrames,
              Math.floor(ANIMATION_PIXEL_BUDGET / perFrame),
              Math.max(2, Math.floor(OUTPUT_PIXEL_BUDGET / (w * h))),
            ))
          : 1;
      const isAnimated = frames > 1;
      const pipeline = sharp(bytes, {
        limitInputPixels: isAnimated ? perFrame * frames : this.options.maxInputPixels,
        animated: isAnimated,
        pages: frames,
        failOn: "error",
      })
        // Bounds the raster decoders; the format check above keeps the others out.
        .timeout({ seconds: 5 })
        .rotate()
        // sharp's attention crop does not support multi-page images.
        .resize(w, h, { fit, position: isAnimated ? "centre" : "attention", background: { r: 0, g: 0, b: 0, alpha: 0 } });

      const out = isAnimated
        ? await pipeline.webp({ quality: 90, effort: 0, loop: 0 }).toBuffer({ resolveWithObject: true })
        : !probe.hasAlpha && fit === "cover"
          ? // Opaque photos cache as JPEG: ~30x smaller than a level-1 PNG, so a 64 MiB cache
            // holds hundreds of backgrounds instead of ~30, and it encodes faster too.
            await pipeline.jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toBuffer({ resolveWithObject: true })
          : await pipeline.png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });

      const delays = isAnimated ? (probe.delay ?? []).slice(0, frames) : [];
      // Browsers treat tiny GIF delays as 100 ms; do the same so durations are realistic.
      const durationMs = delays.reduce((sum, d) => sum + (d && d >= 20 ? d : 100), 0);
      return {
        ok: true,
        image: {
          src: `nevi-image:${key}`,
          data: new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength),
          width: w,
          height: h,
          animated: isAnimated,
          durationMs,
        },
      };
    } catch (error) {
      return { ok: false, reason: `decode_failed: ${(error as Error).message}` };
    } finally {
      release();
    }
  }
}

/** Decoded pixels allowed across all frames of one animated image (~128 MB of RGBA). */
const ANIMATION_PIXEL_BUDGET = 32_000_000;
/** Output pixels across all frames of one resampled animation (about 29 frames of a 2x background). */
const OUTPUT_PIXEL_BUDGET = 24_000_000;

function decodeDataUri(uri: string, maxBytes: number): Uint8Array {
  // Base64 is 4/3 the size of its bytes; refuse before decoding anything huge.
  if (uri.length > maxBytes * 1.4 + 64) throw new FetchError("data URI too large", "too_large");
  const match = DATA_URI.exec(uri);
  if (!match) throw new FetchError("Only base64 data:image URIs are supported", "invalid_url");
  return new Uint8Array(Buffer.from(match[1]!.replace(/\s+/g, ""), "base64"));
}
