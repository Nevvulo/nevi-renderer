export class QueueFullError extends Error {
  constructor(readonly queued: number) {
    super(`Render queue is full (${queued} waiting)`);
    this.name = "QueueFullError";
  }
}

/**
 * A counting semaphore with a bounded wait queue: at most `concurrency` holders at once, at most
 * `maxQueue` waiting. Past that, `acquire` rejects at once so callers can shed load instead of
 * piling up memory and latency.
 */
export class Limiter {
  private active = 0;
  private readonly waiting: Array<{ resolve: () => void; reject: (e: unknown) => void; signal?: AbortSignal; onAbort?: () => void }> = [];

  constructor(
    readonly concurrency: number,
    readonly maxQueue: number,
  ) {}

  get running(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiting.length;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.active < this.concurrency) {
      this.active++;
      return this.releaser();
    }
    if (this.waiting.length >= this.maxQueue) throw new QueueFullError(this.waiting.length);
    await new Promise<void>((resolve, reject) => {
      const entry: (typeof this.waiting)[number] = { resolve, reject, signal };
      if (signal) {
        entry.onAbort = () => {
          const i = this.waiting.indexOf(entry);
          if (i !== -1) this.waiting.splice(i, 1);
          reject(signal.reason);
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      this.waiting.push(entry);
    });
    return this.releaser();
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) {
        if (next.onAbort) next.signal?.removeEventListener("abort", next.onAbort);
        // The slot passes straight to the next waiter.
        next.resolve();
      } else {
        this.active--;
      }
    };
  }
}
