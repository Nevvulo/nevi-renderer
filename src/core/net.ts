import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * How the renderer may reach the network. Every download the library makes (avatars,
 * backgrounds, crop images, emoji, fallback fonts) goes through `safeFetch` with one of these.
 */
export interface FetchPolicy {
  /** Total time for the request, redirects and body. */
  timeoutMs: number;
  /** Largest body accepted, checked against Content-Length and while streaming. */
  maxBytes: number;
  /** Redirects followed; each hop is checked again. */
  maxRedirects: number;
  /**
   * Allow loopback, private, link-local and other non-public addresses. Off by default, so a
   * user-supplied URL cannot reach the bot's host or internal network (SSRF).
   */
  allowPrivateNetwork: boolean;
  /**
   * Restrict downloads to these hosts. Entries match the host exactly, or any subdomain when
   * written as `*.example.com`. Unset allows any public host.
   */
  allowedHosts?: readonly string[];
  /** The fetch implementation. Defaults to `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Resolves a hostname to addresses, for the private-network check. Defaults to DNS. */
  resolve?: (hostname: string) => Promise<string[]>;
}

export class FetchError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid_url"
      | "blocked"
      | "timeout"
      | "too_large"
      | "http_status"
      | "too_many_redirects"
      | "network",
    readonly status?: number,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

export interface FetchedBytes {
  bytes: Uint8Array;
  contentType: string;
  url: string;
}

const defaultResolve = async (hostname: string): Promise<string[]> => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
};

/** Fetches `url` as bytes under `policy`. Throws a `FetchError` on any failure. */
export async function safeFetch(url: string, policy: FetchPolicy, signal?: AbortSignal): Promise<FetchedBytes> {
  const timeout = AbortSignal.timeout(policy.timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const doFetch = policy.fetch ?? globalThis.fetch;

  let current = url;
  try {
    for (let hop = 0; ; hop++) {
      const target = await checkUrl(current, policy);
      const res = await doFetch(target.href, {
        redirect: "manual",
        signal: combined,
        headers: { accept: "image/*,font/*,*/*;q=0.5" },
      });

      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        await res.body?.cancel().catch(() => {});
        if (hop >= policy.maxRedirects) throw new FetchError(`Too many redirects for ${url}`, "too_many_redirects");
        current = new URL(res.headers.get("location")!, target).href;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new FetchError(`HTTP ${res.status} for ${target.href}`, "http_status", res.status);
      }
      const bytes = await readLimited(res, policy.maxBytes);
      return { bytes, contentType: res.headers.get("content-type") ?? "", url: target.href };
    }
  } catch (error) {
    if (error instanceof FetchError) throw error;
    if (timeout.aborted) throw new FetchError(`Timed out after ${policy.timeoutMs} ms fetching ${url}`, "timeout");
    if (signal?.aborted) throw signal.reason ?? new FetchError("Aborted", "timeout");
    throw new FetchError(`Failed to fetch ${url}: ${(error as Error)?.message ?? error}`, "network");
  }
}

async function readLimited(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new FetchError(`Body of ${declared} bytes exceeds ${maxBytes}`, "too_large");
  }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new FetchError(`Body exceeds ${maxBytes} bytes`, "too_large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function checkUrl(raw: string, policy: FetchPolicy): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError(`Invalid URL: ${raw.slice(0, 200)}`, "invalid_url");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new FetchError(`Unsupported protocol ${url.protocol}`, "invalid_url");
  }
  if (url.username || url.password) throw new FetchError("Credentials in URLs are not allowed", "blocked");

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (policy.allowedHosts && !policy.allowedHosts.some((pattern) => hostMatches(host, pattern))) {
    throw new FetchError(`Host ${host} is not in allowedHosts`, "blocked");
  }
  if (policy.allowPrivateNetwork) return url;

  const addresses = isIP(host) ? [host] : await (policy.resolve ?? defaultResolve)(host).catch(() => {
    throw new FetchError(`Could not resolve ${host}`, "network");
  });
  if (addresses.length === 0) throw new FetchError(`Could not resolve ${host}`, "network");
  for (const address of addresses) {
    if (!isPublicAddress(address)) throw new FetchError(`${host} resolves to a non-public address`, "blocked");
  }
  return url;
}

export function hostMatches(host: string, pattern: string): boolean {
  const p = pattern.toLowerCase();
  if (p.startsWith("*.")) return host.endsWith(p.slice(1)) && host.length > p.length - 1;
  return host === p;
}

/** Whether `address` (IPv4 or IPv6 text) is a globally routable unicast address. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return isPublicV4(parseV4(address));
  if (kind === 6) return isPublicV6(address);
  return false;
}

function parseV4(address: string): number[] {
  return address.split(".").map(Number);
}

function isPublicV4([a, b, c]: number[]): boolean {
  if (a === undefined || b === undefined || c === undefined) return false;
  if (a === 0 || a === 10 || a === 127) return false; // this network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function expandV6(address: string): number[] | null {
  let text = address.toLowerCase();
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  // Embedded IPv4 tail, e.g. ::ffff:127.0.0.1
  const v4Match = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Match) {
    const [a, b, c, d] = parseV4(v4Match[1]!);
    text = text.slice(0, -v4Match[1]!.length) + `${((a! << 8) | b!).toString(16)}:${((c! << 8) | d!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  const groups = [...head, ...Array(Math.max(0, missing)).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function isPublicV6(address: string): boolean {
  const g = expandV6(address);
  if (!g) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const v4 = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  if (g.every((x) => x === 0)) return false; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return false; // ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) return isPublicV4(v4); // mapped / compatible
  if (g0 === 0x64 && g1 === 0xff9b) return isPublicV4(v4); // NAT64
  if (g0 === 0x2002) return isPublicV4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]); // 6to4
  if ((g0 & 0xfe00) === 0xfc00) return false; // unique local
  if ((g0 & 0xffc0) === 0xfe80) return false; // link-local
  if ((g0 & 0xff00) === 0xff00) return false; // multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // documentation
  if (g0 === 0x2001 && g1 < 0x200) return false; // Teredo and other IETF special use
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return false; // discard
  return true;
}
