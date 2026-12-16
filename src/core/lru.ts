/**
 * A least-recently-used map bounded by entry count and by an approximate byte budget, with a
 * per-entry time to live. Used for decoded images, emoji and font bytes, and negative results.
 */
export interface LruOptions<V> {
  /** Most entries kept. */
  maxEntries: number;
  /** Most bytes kept, as counted by `sizeOf`. */
  maxBytes?: number;
  /** Default time to live in milliseconds. `Infinity` keeps entries until evicted. */
  ttlMs?: number;
  /** Approximate size of a value in bytes. Defaults to 1, which makes `maxBytes` an entry count. */
  sizeOf?: (value: V) => number;
}

interface Entry<V> {
  value: V;
  bytes: number;
  expires: number;
}

export class Lru<V> {
  private readonly map = new Map<string, Entry<V>>();
  private bytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly sizeOf: (value: V) => number;

  constructor(options: LruOptions<V>) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    this.ttlMs = options.ttlMs ?? Number.POSITIVE_INFINITY;
    this.sizeOf = options.sizeOf ?? (() => 1);
  }

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.remove(key, entry);
      return undefined;
    }
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  set(key: string, value: V, ttlMs: number = this.ttlMs): void {
    const existing = this.map.get(key);
    if (existing) this.remove(key, existing);
    const bytes = Math.max(0, this.sizeOf(value));
    // A single value larger than the whole budget is not worth caching.
    if (bytes > this.maxBytes) return;
    this.map.set(key, { value, bytes, expires: Date.now() + ttlMs });
    this.bytes += bytes;
    this.evict();
  }

  delete(key: string): void {
    const entry = this.map.get(key);
    if (entry) this.remove(key, entry);
  }

  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.map.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }

  private remove(key: string, entry: Entry<V>): void {
    this.map.delete(key);
    this.bytes -= entry.bytes;
  }

  private evict(): void {
    for (const [key, entry] of this.map) {
      if (this.map.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
      this.remove(key, entry);
    }
  }
}

/**
 * Runs `load` once per key at a time: concurrent callers for the same key share one promise.
 */
/**
 * Settles like `promise`, or rejects with the signal's reason as soon as `signal` aborts. Used for
 * shared work: one caller giving up must not cancel the download other callers are waiting on.
 */
export function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export class InFlight<V> {
  private readonly pending = new Map<string, Promise<V>>();

  run(key: string, load: () => Promise<V>): Promise<V> {
    const existing = this.pending.get(key);
    if (existing) return existing;
    const promise = load().finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
}
