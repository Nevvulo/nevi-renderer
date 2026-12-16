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
  /** Embedded and custom fonts, listed in every render. */
  private readonly base: readonly FontEntry[];
  /** Lazy fallback faces, with their sorted ranges and file. */
  private readonly lazy: ReadonlyArray<{ entry: FontEntry; ranges: [number, number][]; url: string }>;
  /** What Geist and custom fonts with ranges draw; anything else takes a fallback face. */
  private readonly primary: [number, number][];
  /** Fallback faces registered on the native renderer for good, by key. */
  private readonly pinned = new Map<string, Promise<void>>();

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

    this.base = [...entries];

    const lazy: Array<{ entry: FontEntry; ranges: [number, number][]; url: string }> = [];
    const lazyRanges: [number, number][] = [];
    if (options.fallbacks) {
      for (const face of FALLBACK_FACES) {
        const ranges = mergeRanges(decodeRanges(face.ranges));
        const entry: FontEntry = {
          name: face.family,
          key: face.key,
          weight: face.weight,
          style: "normal",
          unicodeRange: ranges,
          optional: true,
          data: () => this.loadFallback(face.url),
        };
        entries.push(entry);
        lazy.push({ entry, ranges, url: face.url });
        lazyRanges.push(...ranges);
      }
    }
    this.entries = entries;
    this.lazy = lazy;

    const primary: [number, number][] = [...decodeRanges(GEIST_COVERAGE)];
    let everything = false;
    for (const font of options.custom) {
      if (font.unicodeRange) primary.push(...font.unicodeRange);
      else everything = true;
    }
    this.primary = mergeRanges(primary);
    this.coverage = everything ? null : mergeRanges([...this.primary, ...lazyRanges]);
  }

  /** Whether some listed font draws `codepoint` (downloaded or not yet). */
  covers(codepoint: number): boolean {
    return !this.coverage || inRanges(this.coverage, codepoint);
  }

  /** Whether drawing `codepoint` takes a lazy fallback face. */
  needsFallback(codepoint: number): boolean {
    return this.lazy.length > 0 && !inRanges(this.primary, codepoint);
  }

  /**
   * Downloads the fallback faces that draw `codepoints` and registers each on `renderer` once, for
   * good, before the render's prepare. takumi 2.23.2 races when concurrent prepares load the same
   * face cold and now and then draws NO GLYPH boxes; a face it already holds never loads there.
   * A face that fails to download is left to the render's own (optional) load.
   */
  pinFallbacks(renderer: { registerFont(font: never): Promise<unknown> }, codepoints: ReadonlySet<number>): Promise<void> {
    if (codepoints.size === 0) return Promise.resolve();
    const jobs: Promise<void>[] = [];
    for (const { entry, ranges, url } of this.lazy) {
      let hit = false;
      for (const cp of codepoints) {
        if (inRanges(ranges, cp)) {
          hit = true;
          break;
        }
      }
      if (!hit) continue;
      const key = entry.key!;
      let job = this.pinned.get(key);
      if (!job) {
        job = this.loadFallback(url)
          .then((data) => renderer.registerFont({ ...entry, data } as never))
          .then(
            () => {},
            () => {
              this.pinned.delete(key);
            },
          );
        this.pinned.set(key, job);
      }
      jobs.push(job);
    }
    return Promise.all(jobs).then(() => {});
  }

  /**
   * The entries for one render: the embedded and custom fonts, then every fallback face. Lazy
   * faces stop being awaited once `signal` aborts, while the shared download carries on for other
   * renders.
   *
   * Every render lists the same faces on purpose. With takumi 2.23.2, concurrent prepares that
   * list different fonts (or run on a second renderer instance) sometimes skip loading a face the
   * text needs and draw NO GLYPH boxes; see the regression tests.
   */
  entriesFor(signal: AbortSignal): readonly FontEntry[] {
    if (this.lazy.length === 0) return this.base;
    return [
      ...this.base,
      ...this.lazy.map(({ entry }) => {
        const load = entry.data as () => Promise<Uint8Array>;
        return { ...entry, data: () => untilAborted(load(), signal) };
      }),
    ];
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

function inRanges(ranges: readonly [number, number][], codepoint: number): boolean {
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
