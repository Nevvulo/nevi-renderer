// Shared test helpers: fixtures, a hermetic network (stub fetch + stub DNS), and format sniffers.
import { existsSync, readFileSync } from "node:fs";
import type { RendererOptions } from "../src";

export const FIXTURES = new URL("./fixtures/", import.meta.url).pathname;
export const fixture = (name: string): Buffer => readFileSync(FIXTURES + name);

/** Images are served from this host; the stub resolver maps it to a public address. */
export const IMG = "https://img.example.test/";
/** A host the stub resolver maps to a private address (DNS rebinding / internal service). */
export const INTERNAL = "https://internal.example.test/";
/**
 * Emoji base URL. An IP literal, because the emoji policy has no `resolve` hook: with a host
 * name, safeFetch would do a real DNS lookup even though `fetch` is stubbed.
 */
export const EMOJI_BASE = "https://93.184.215.14/twemoji/";
export const PUBLIC_IP = "93.184.216.34";

export const stubResolve = async (host: string): Promise<string[]> => {
  if (host.startsWith("internal.")) return ["10.0.0.5"];
  if (host.startsWith("rebind.")) return [PUBLIC_IP, "127.0.0.1"];
  if (host.startsWith("nxdomain.")) throw new Error("ENOTFOUND");
  return [PUBLIC_IP];
};

const SVG_AVATAR = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="red"/></svg>`;

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

const file = (name: string, type: string): Handler => () =>
  new Response(new Uint8Array(fixture(name)), { headers: { "content-type": type, "content-length": String(fixture(name).byteLength) } });

/** Routes for the image stub, by path under IMG. */
export const IMAGE_ROUTES: Record<string, Handler> = {
  "/avatar.png": file("avatar.png", "image/png"),
  "/avatar.webp": file("avatar.webp", "image/webp"),
  "/anim.gif": file("anim.gif", "image/gif"),
  "/background.jpg": file("background.jpg", "image/jpeg"),
  "/bomb.png": file("bomb.png", "image/png"),
  "/crop.png": file("avatar.png", "image/png"),
  // An SVG labelled as PNG: must be rejected by magic-byte sniffing, not trusted by content-type.
  "/avatar.svg": () => new Response(SVG_AVATAR, { headers: { "content-type": "image/png" } }),
  "/html": () => new Response("<html>error</html>", { headers: { "content-type": "text/html" } }),
  "/missing.png": () => new Response("not found", { status: 404 }),
  "/to-metadata": () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }),
  "/to-internal": () => new Response(null, { status: 302, headers: { location: `${INTERNAL}avatar.png` } }),
  "/hang": (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
};

export interface StubFetch {
  fetch: typeof fetch;
  /** Every URL requested, in order. */
  calls: string[];
}

/** A fetch that serves IMAGE_ROUTES (any host) and 404s everything else. Never touches the network. */
export function imageFetch(routes: Record<string, Handler> = IMAGE_ROUTES): StubFetch {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.href);
    const handler = routes[url.pathname];
    return handler ? handler(url, init) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

/** Deterministic Twemoji stand-ins: a fixture SVG when there is one, else a coloured disc. */
export function emojiFetch(): StubFetch {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.href);
    const name = url.pathname.split("/").pop()!.replace(/\.svg$/, "");
    const path = `${FIXTURES}emoji/${name}.svg`;
    const body = existsSync(path) ? readFileSync(path) : genericEmoji(name);
    return new Response(body, { headers: { "content-type": "image/svg+xml" } });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

function genericEmoji(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><circle cx="18" cy="18" r="17" fill="hsl(${hue}, 70%, 55%)"/><circle cx="18" cy="18" r="8" fill="#fff" fill-opacity="0.6"/></svg>`;
}

export interface Hermetic {
  options: RendererOptions;
  images: StubFetch;
  emoji: StubFetch;
}

/** Renderer options with no real network: stub fetch for images and emoji, stub DNS, no font downloads. */
export function hermetic(extra: RendererOptions = {}): Hermetic {
  const images = imageFetch();
  const emoji = emojiFetch();
  return {
    images,
    emoji,
    options: {
      concurrency: 2,
      ...extra,
      images: { fetch: images.fetch, resolve: stubResolve, ...extra.images },
      emoji: extra.emoji === false ? false : { baseUrl: EMOJI_BASE, fetch: emoji.fetch, ...(extra.emoji ?? {}) },
      fonts: { fallbacks: false, ...extra.fonts },
    },
  };
}

/** Fails any use of the real global fetch while a hermetic suite runs. */
export function forbidGlobalFetch(): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    throw new Error(`hermetic test used the real network: ${String((input as Request)?.url ?? input)}`);
  }) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = real;
  };
}

export const isPng = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
export const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
export const isGif = (b: Uint8Array) => Buffer.from(b.subarray(0, 6)).toString("latin1").startsWith("GIF8");
export const isWebp = (b: Uint8Array) =>
  Buffer.from(b.subarray(0, 4)).toString("latin1") === "RIFF" && Buffer.from(b.subarray(8, 12)).toString("latin1") === "WEBP";

/** RIFF chunk FourCCs of a WebP file (VP8X, ANIM, ANMF, VP8L...). */
export function webpChunks(b: Uint8Array): string[] {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const out: string[] = [];
  let p = 12;
  while (p + 8 <= buf.length) {
    const id = buf.toString("latin1", p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    out.push(id);
    p += 8 + size + (size & 1);
  }
  return out;
}

export function pngSize(b: Uint8Array): { width: number; height: number } {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
