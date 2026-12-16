import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FALLBACK_FAMILIES } from "../fonts/fallback-manifest";
import { GEIST_FACES } from "../fonts/geist-data";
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

function decodeRanges(text: string): [number, number][] {
  return text.split(",").map((part) => {
    const dash = part.indexOf("-");
    const start = parseInt(dash === -1 ? part : part.slice(0, dash), 16);
    const end = dash === -1 ? start : parseInt(part.slice(dash + 1), 16);
    return [start, end];
  });
}

/**
 * The fonts every render lists. Geist is embedded, so Latin text needs no network at all. Each
 * Noto fallback carries only the codepoints no earlier font covers, so the renderer downloads one
 * (once per process, or never with `cacheDir`) only when a card contains that script.
 */
export class FontSet {
  readonly entries: readonly FontEntry[];
  private readonly failedUntil = new Map<string, number>();
  private readonly pending = new Map<string, Promise<Uint8Array>>();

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
      for (const family of FALLBACK_FAMILIES) {
        for (const weight of family.weights) {
          for (const face of family.faces) {
            const url = `https://cdn.jsdelivr.net/fontsource/fonts/${family.id}@${family.version}/${face.subset}-${weight}-normal.ttf`;
            const key = `${family.id}@${family.version}-${face.subset}-${weight}`;
            entries.push({
              name: family.family,
              key,
              weight,
              style: "normal",
              unicodeRange: decodeRanges(face.ranges),
              optional: true,
              data: () => this.loadFallback(key, url),
            });
          }
        }
      }
    }
    this.entries = entries;
  }

  private loadFallback(key: string, url: string): Promise<Uint8Array> {
    const until = this.failedUntil.get(key);
    if (until !== undefined && until > Date.now()) {
      return Promise.reject(new Error(`Fallback font ${key} unavailable (recent failure)`));
    }
    const existing = this.pending.get(key);
    if (existing) return existing;
    const promise = this.download(key, url)
      .then((bytes) => {
        this.failedUntil.delete(key);
        return bytes;
      })
      .catch((error) => {
        this.failedUntil.set(key, Date.now() + this.options.negativeTtlMs);
        throw error;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }

  private async download(key: string, url: string): Promise<Uint8Array> {
    const dir = this.options.cacheDir;
    const file = dir ? join(dir, `${key}.ttf`) : undefined;
    if (file) {
      const cached = await readFile(file).catch(() => null);
      if (cached && isFont(cached)) return new Uint8Array(cached);
    }
    const { bytes } = await safeFetch(url, this.options.policy);
    if (!isFont(bytes)) throw new Error(`Fallback font ${key} is not a TrueType/OpenType file`);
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

function isFont(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const tag = (bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!;
  // TrueType 1.0, 'true', 'OTTO' (CFF), 'ttcf'.
  return tag === 0x00010000 || tag === 0x74727565 || tag === 0x4f54544f || tag === 0x74746366;
}
