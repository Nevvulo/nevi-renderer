// Regression tests for bugs found while writing the suite.
import { describe, expect, test } from "bun:test";
import { NeviRenderer, QueueFullError, plotShape, profileCard, sanitize } from "../src";
import { fixture, hermetic, IMAGE_ROUTES, IMG, imageFetch, stubResolve } from "./helpers";
import * as sample from "./samples";

describe("regressions", () => {
  test("text() never returns a lone surrogate when the pre-segmentation bound splits a pair", () => {
    const out = sanitize.text("\u{e01}" + "\u{e34}".repeat(30) + "\u{1f600}", 2);
    expect(out.isWellFormed()).toBe(true);
  });

  test("profile: '+N' counts only valid badges that did not fit, including past 64", () => {
    const many = sample.profile(IMG, { equippedBadges: Array.from({ length: 100 }, () => ({ emoji: "\u{1f525}", level: 1, color: "#fff" })) });
    expect(profileCard.normalize(many, () => {}).hiddenBadges).toBe(92);
    const invalid = sample.profile(IMG, { equippedBadges: [{ emoji: "\u{1f525}", level: 1, color: "#fff" }, { emoji: "", level: 1, color: "#fff" }] });
    expect(profileCard.normalize(invalid, () => {}).hiddenBadges).toBe(0);
  });

  test("an aborted render does not fail a concurrent render of the same image", async () => {
    const routes = {
      ...IMAGE_ROUTES,
      "/slow.png": (_url: URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(new Uint8Array(fixture("avatar.png")))), 150);
          init?.signal?.addEventListener("abort", () => (clearTimeout(timer), reject(init.signal!.reason)), { once: true });
        }),
    };
    const r = new NeviRenderer({ ...hermetic().options, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const controller = new AbortController();
    const data = sample.profile(IMG, { avatarUrl: `${IMG}slow.png` });
    const aborted = r.render(profileCard, data, { signal: controller.signal }).catch(() => null);
    const other = r.render(profileCard, data);
    setTimeout(() => controller.abort(), 20);
    await aborted;
    expect((await other).warnings).toEqual([]);
  });

  test("plotShape(NaN) returns a finite shape", () => {
    expect(Number.isFinite(plotShape(NaN).quadrants)).toBe(true);
  });

  test("the queue limit applies while images are still downloading", async () => {
    const routes = {
      ...IMAGE_ROUTES,
      "/slow.png": () => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(new Uint8Array(fixture("avatar.png")))), 100)),
    };
    const r = new NeviRenderer({ ...hermetic().options, concurrency: 1, maxQueue: 0, images: { fetch: imageFetch(routes).fetch, resolve: stubResolve } });
    const data = sample.profile(IMG, { avatarUrl: `${IMG}slow.png` });
    const first = r.render(profileCard, data);
    expect(r.stats().inFlight).toBe(1);
    await expect(r.render(profileCard, data)).rejects.toBeInstanceOf(QueueFullError);
    expect((await first).warnings).toEqual([]);
    expect(r.stats().inFlight).toBe(0);
  });
});
