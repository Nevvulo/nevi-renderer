import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { Limiter, QueueFullError } from "../../src/core/limiter";
import { InFlight, Lru } from "../../src/core/lru";

describe("Lru", () => {
  afterEach(() => setSystemTime());

  test("evicts least recently used entries past the byte budget", () => {
    const lru = new Lru<string>({ maxEntries: 100, maxBytes: 100, sizeOf: (v) => v.length });
    lru.set("a", "x".repeat(40));
    lru.set("b", "x".repeat(40));
    expect(lru.get("a")).toBeDefined(); // a is now most recent
    lru.set("c", "x".repeat(40));
    expect(lru.has("b")).toBe(false);
    expect(lru.has("a")).toBe(true);
    expect(lru.has("c")).toBe(true);
    expect(lru.totalBytes).toBe(80);
  });

  test("evicts past the entry limit", () => {
    const lru = new Lru<number>({ maxEntries: 2 });
    lru.set("a", 1);
    lru.set("b", 2);
    lru.set("c", 3);
    expect(lru.size).toBe(2);
    expect(lru.has("a")).toBe(false);
  });

  test("a value bigger than the whole budget is not cached", () => {
    const lru = new Lru<string>({ maxEntries: 10, maxBytes: 10, sizeOf: (v) => v.length });
    lru.set("small", "abc");
    lru.set("big", "x".repeat(11));
    expect(lru.has("big")).toBe(false);
    expect(lru.has("small")).toBe(true);
    expect(lru.totalBytes).toBe(3);
  });

  test("replacing a key updates the byte count", () => {
    const lru = new Lru<string>({ maxEntries: 10, maxBytes: 100, sizeOf: (v) => v.length });
    lru.set("a", "x".repeat(50));
    lru.set("a", "x".repeat(10));
    expect(lru.totalBytes).toBe(10);
    lru.delete("a");
    expect(lru.totalBytes).toBe(0);
    expect(lru.size).toBe(0);
  });

  test("entries expire after their TTL", () => {
    setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const lru = new Lru<string>({ maxEntries: 10, maxBytes: 100, ttlMs: 1000, sizeOf: (v) => v.length });
    lru.set("default", "aa");
    lru.set("short", "bb", 100);
    lru.set("forever", "cc", Infinity);
    setSystemTime(new Date("2026-01-01T00:00:00.500Z"));
    expect(lru.get("short")).toBeUndefined();
    expect(lru.get("default")).toBe("aa");
    setSystemTime(new Date("2026-01-01T00:00:02Z"));
    expect(lru.get("default")).toBeUndefined();
    setSystemTime(new Date("2099-01-01T00:00:00Z"));
    expect(lru.get("forever")).toBe("cc");
    expect(lru.totalBytes).toBe(2);
  });
});

describe("InFlight", () => {
  test("shares one load per key while it runs", async () => {
    const inflight = new InFlight<number>();
    let loads = 0;
    const load = async () => {
      loads++;
      await Bun.sleep(5);
      return 42;
    };
    expect(await Promise.all([inflight.run("k", load), inflight.run("k", load), inflight.run("other", load)])).toEqual([42, 42, 42]);
    expect(loads).toBe(2);
    await inflight.run("k", load);
    expect(loads).toBe(3);
  });

  test("a failed load is not kept", async () => {
    const inflight = new InFlight<number>();
    await expect(inflight.run("k", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await inflight.run("k", async () => 1)).toBe(1);
  });
});

describe("Limiter", () => {
  test("runs at most `concurrency` at once and hands slots over in order", async () => {
    const limiter = new Limiter(2, 10);
    const r1 = await limiter.acquire();
    const r2 = await limiter.acquire();
    const order: number[] = [];
    const p3 = limiter.acquire().then((r) => (order.push(3), r));
    const p4 = limiter.acquire().then((r) => (order.push(4), r));
    await Bun.sleep(1);
    expect(limiter.running).toBe(2);
    expect(limiter.queued).toBe(2);
    expect(order).toEqual([]);
    r1();
    const r3 = await p3;
    expect(order).toEqual([3]);
    r2();
    const r4 = await p4;
    expect(order).toEqual([3, 4]);
    r3();
    r4();
    expect(limiter.running).toBe(0);
    expect(limiter.queued).toBe(0);
  });

  test("rejects with QueueFullError when the queue is full", async () => {
    const limiter = new Limiter(1, 1);
    const r1 = await limiter.acquire();
    const queued = limiter.acquire();
    const error = await limiter.acquire().catch((e) => e);
    expect(error).toBeInstanceOf(QueueFullError);
    expect((error as QueueFullError).queued).toBe(1);
    r1();
    (await queued)();
    expect(limiter.running).toBe(0);
  });

  test("maxQueue 0 sheds load at once", async () => {
    const limiter = new Limiter(1, 0);
    const r1 = await limiter.acquire();
    await expect(limiter.acquire()).rejects.toBeInstanceOf(QueueFullError);
    r1();
  });

  test("an abort while queued leaves the queue and does not leak a slot", async () => {
    const limiter = new Limiter(1, 5);
    const r1 = await limiter.acquire();
    const controller = new AbortController();
    const reason = new Error("gave up");
    const waiting = limiter.acquire(controller.signal);
    const behind = limiter.acquire();
    expect(limiter.queued).toBe(2);
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    expect(limiter.queued).toBe(1);
    r1();
    const r3 = await behind;
    expect(limiter.running).toBe(1);
    r3();
    expect(limiter.running).toBe(0);
  });

  test("an already-aborted signal rejects at once", async () => {
    const limiter = new Limiter(4, 4);
    const controller = new AbortController();
    controller.abort(new Error("early"));
    await expect(limiter.acquire(controller.signal)).rejects.toThrow("early");
    expect(limiter.running).toBe(0);
  });

  test("releasing twice is harmless", async () => {
    const limiter = new Limiter(1, 1);
    const r1 = await limiter.acquire();
    r1();
    r1();
    expect(limiter.running).toBe(0);
    const r2 = await limiter.acquire();
    expect(limiter.running).toBe(1);
    r2();
  });

  test("an abort after the slot was granted does not affect it", async () => {
    const limiter = new Limiter(1, 1);
    const r1 = await limiter.acquire();
    const controller = new AbortController();
    const next = limiter.acquire(controller.signal);
    r1();
    const r2 = await next;
    controller.abort();
    expect(limiter.running).toBe(1);
    r2();
    expect(limiter.running).toBe(0);
  });
});
