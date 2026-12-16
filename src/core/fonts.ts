import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FALLBACK_FACES, GEIST_COVERAGE } from "../fonts/fallback-manifest";
import { GEIST_FACES } from "../fonts/geist-data";
import { Lru, untilAborted } from "./lru";
import { safeFetch, type FetchPolicy } from "./net";

/** A font as the renderer's `fonts` option takes it: eager bytes or a lazy loader. */
export interface FontEntry {
  name: string;
  key: string;
  weight: number;
  style: "normal";
  data: Uint8Array | (() => Promise<Uint8Array>);
  unicodeRange?: [number, number][];
  optional?: boolean;
}

/** A font the caller adds, e.g. a self-hosted CJK font, or a brand display face. */
export interface CustomFont {
  name: string;
  data: Uint8Array | ArrayBuffer;
  weight?: number;
  /** Codepoints the font should serve. Leave out to make it a full fallback for everything. */
  unicodeRange?: [number, number][];
}

export interface FontSetOptions {
  policy: FetchPolicy;
  /** Download Noto fonts for scripts Geist does not cover. */
  fallbacks: boolean;
  /** Directory where downloaded fallback fonts are kept across restarts. */
  cacheDir?: string;
  /** How long a fallback font that failed to download is skipped before retrying. */
  negativeTtlMs: number;
  /** Extra fonts, tried after Geist and before the Noto fallbacks. */
  custom: readonly CustomFont[];
}

export const PRIMARY_FAMILY = "Geist";

export function decodeRanges(text: string): [number, number][] {
  return text.split(",").map((part) => {
    const dash = part.indexOf("-");
    const start = parseInt(dash === -1 ? part : part.slice(0, dash), 16);
    const end = dash === -1 ? start : parseInt(part.slice(dash + 1), 16);
    return [start, end];
  });
}

/**
 * The fonts every render lists, in fallback order. Geist is embedded, so Latin text needs no
 * network at all. Each Noto fallback carries only the codepoints no earlier font covers, so the
 * renderer downloads one (once per process, or never again with `cacheDir`) only when a card's
 * text contains that script: a Japanese name pulls in Noto Sans JP and nothing else.
 */
export class FontSet {
  readonly entries: readonly FontEntry[];
  private readonly failedUntil = new Map<string, number>();
  private readonly pending = new Map<string, Promise<Uint8Array>>();
  /** Recently downloaded files, so faces sharing a file (400 and 700 aliases) fetch it once. */
  private readonly recent = new Lru<Uint8Array>({
    maxEntries: 32,
    maxBytes: 48 * 1024 * 1024,
    ttlMs: 10 * 60 * 1000,
    sizeOf: (b) => b.byteLength,
  });

  /** Sorted, merged codepoint ranges some listed font draws; null when a font covers everything. */
  private readonly coverage: [number, number][] | null;

  constructor(private readonly options: FontSetOptions) {
    const entries: FontEntry[] = GEIST_FACES.map((face) => ({
      name: PRIMARY_FAMILY,
      key: `geist-${face.weight}`,
      weight: face.weight,
      style: "normal",
      data: new Uint8Array(Buffer.from(face.base64, "base64")),
    }));

    options.custom.forEach((font, i) => {
      entries.push({
        name: font.name,
        key: `custom-${i}-${font.name}-${font.weight ?? 400}`,
        weight: font.weight ?? 400,
        style: "normal",
        data: font.data instanceof Uint8Array ? font.data : new Uint8Array(font.data),
        ...(font.unicodeRange ? { unicodeRange: font.unicodeRange } : {}),
      });
    });

    if (options.fallbacks) {
      for (const face of FALLBACK_FACES) {
        entries.push({
          name: face.family,
          key: face.key,
          weight: face.weight,
          style: "normal",
          unicodeRange: decodeRanges(face.ranges),
          optional: true,
          data: () => this.loadFallback(face.url),
        });
      }
    }
    this.entries = entries;

    const ranges: [number, number][] = [...decodeRanges(GEIST_COVERAGE)];
    let everything = false;
    for (const font of options.custom) {
      if (font.unicodeRange) ranges.push(...font.unicodeRange);
      else everything = true;
    }
    if (options.fallbacks) for (const face of FALLBACK_FACES) ranges.push(...decodeRanges(face.ranges));
    this.coverage = everything ? null : mergeRanges(ranges);
  }

  /** Whether some listed font draws `codepoint` (downloaded or not yet). */
  covers(codepoint: number): boolean {
    const ranges = this.coverage;
    if (!ranges) return true;
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [a, b] = ranges[mid]!;
      if (codepoint < a) hi = mid - 1;
      else if (codepoint > b) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /**
   * The entries for one render: lazy fallbacks stop being awaited once `signal` aborts, while the
   * shared download carries on for other renders that need the same font.
   */
  entriesFor(signal: AbortSignal): readonly FontEntry[] {
    return this.entries.map((entry) =>
      typeof entry.data === "function" ? { ...entry, data: ((load) => () => untilAborted(load(), signal))(entry.data) } : entry,
    );
  }

  private loadFallback(url: string): Promise<Uint8Array> {
    const until = this.failedUntil.get(url);
    if (until !== undefined && until > Date.now()) {
      return Promise.reject(new Error(`Fallback font ${url} unavailable (recent failure)`));
    }
    const recent = this.recent.get(url);
    if (recent) return Promise.resolve(recent);
    const existing = this.pending.get(url);
    if (existing) return existing;
    const promise = this.download(url)
      .then((bytes) => {
        this.failedUntil.delete(url);
        this.recent.set(url, bytes);
        return bytes;
      })
      .catch((error) => {
        this.failedUntil.set(url, Date.now() + this.options.negativeTtlMs);
        throw error;
      })
      .finally(() => this.pending.delete(url));
    this.pending.set(url, promise);
    return promise;
  }

  private async download(url: string): Promise<Uint8Array> {
    const dir = this.options.cacheDir;
    const file = dir ? join(dir, `${createHash("sha256").update(url).digest("hex").slice(0, 32)}.ttf`) : undefined;
    if (file) {
      const cached = await readFile(file).catch(() => null);
      if (cached && isFont(cached)) return new Uint8Array(cached);
    }
    const { bytes } = await safeFetch(url, this.options.policy);
    if (!isFont(bytes)) throw new Error(`Fallback font ${url} is not a TrueType/OpenType file`);
    if (file && dir) {
      // Best effort, atomic: a crash mid-write never leaves a truncated font behind.
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await mkdir(dir, { recursive: true })
        .then(() => writeFile(tmp, bytes))
        .then(() => rename(tmp, file))
        .catch(() => {});
    }
    return bytes;
  }
}

function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function isFont(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const tag = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  // TrueType 1.0, 'true', 'OTTO' (CFF), 'ttcf'.
  return tag === 0x00010000 || tag === 0x74727565 || tag === 0x4f54544f || tag === 0x74746366;
}
