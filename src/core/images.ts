import { createHash } from "node:crypto";
import sharp from "sharp";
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
}

type Outcome = { ok: true; image: ResolvedImage } | { ok: false; reason: string };

const RASTER_MAGIC: Array<[string, (b: Uint8Array) => boolean]> = [
  ["png", (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ["jpeg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ["gif", (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38],
  ["webp", (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP"],
  ["avif", (b) => ascii(b, 4, 8) === "ftyp" && /^(avif|avis|mif1|msf1|heic|heix)$/.test(ascii(b, 8, 12))],
];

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
      this.cache.set(key, outcome, outcome.ok ? this.options.cacheTtlMs : this.options.negativeTtlMs);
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

    try {
      // Without `animated`, the probe checks the pixel limit per frame and still reports the
      // page count and delays.
      const probe = await sharp(bytes, { limitInputPixels: this.options.maxInputPixels }).metadata();
      const frameW = probe.width ?? 0;
      const frameH = probe.pageHeight ?? probe.height ?? 0;
      if (!frameW || !frameH) return { ok: false, reason: "decode_failed: no dimensions" };
      const perFrame = frameW * frameH;
      const pages = probe.pages ?? 1;
      // Every frame is decoded at once, so bound the total pixels as well as the frame count.
      const frames = animated && pages > 1 ? Math.min(pages, this.options.maxFrames, Math.floor(ANIMATION_PIXEL_BUDGET / perFrame)) : 1;
      const isAnimated = frames > 1;
      const pipeline = sharp(bytes, {
        limitInputPixels: isAnimated ? perFrame * frames : this.options.maxInputPixels,
        animated: isAnimated,
        pages: frames,
        failOn: "error",
      })
        .rotate()
        // sharp's attention crop does not support multi-page images.
        .resize(w, h, { fit, position: isAnimated ? "centre" : "attention", background: { r: 0, g: 0, b: 0, alpha: 0 } });

      const out = isAnimated
        ? await pipeline.webp({ quality: 90, effort: 0, loop: 0 }).toBuffer({ resolveWithObject: true })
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
    }
  }
}

/** Decoded pixels allowed across all frames of one animated image (~128 MB of RGBA). */
const ANIMATION_PIXEL_BUDGET = 32_000_000;

function decodeDataUri(uri: string, maxBytes: number): Uint8Array {
  // Base64 is 4/3 the size of its bytes; refuse before decoding anything huge.
  if (uri.length > maxBytes * 1.4 + 64) throw new FetchError("data URI too large", "too_large");
  const match = DATA_URI.exec(uri);
  if (!match) throw new FetchError("Only base64 data:image URIs are supported", "invalid_url");
  return new Uint8Array(Buffer.from(match[1]!.replace(/\s+/g, ""), "base64"));
}
