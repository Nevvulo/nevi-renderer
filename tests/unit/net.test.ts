import { afterAll, describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { FetchError, hostMatches, isPublicAddress, safeFetch, type FetchPolicy } from "../../src/core/net";
import { PUBLIC_IP } from "../helpers";

describe("isPublicAddress", () => {
  const blocked = [
    // IPv4
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "127.0.0.1", "127.1.2.3",
    "169.254.169.254", "169.254.0.1", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.255",
    "100.64.0.1", "100.127.255.254", "192.0.0.1", "192.0.2.1", "198.18.0.1", "198.19.255.1", "198.51.100.7", "203.0.113.9",
    "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    // IPv6
    "::", "::1", "0:0:0:0:0:0:0:1", "fc00::1", "fd12:3456:789a::1", "fe80::1", "fe80::1%eth0", "febf::1",
    "ff02::1", "2001:db8::1",
    // IPv4 embedded in IPv6
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::127.0.0.1",
    "64:ff9b::7f00:1", "64:ff9b::127.0.0.1", "64:ff9b::a9fe:a9fe",
    "2002:7f00:1::", "2002:c0a8:101::1", "2002:a00:1::1",
    // not addresses
    "", "localhost", "example.com", "1.2.3", "::ffff:999.0.0.1", "1:2:3:4:5:6:7:8:9",
  ];
  const allowed = [
    "8.8.8.8", "1.1.1.1", PUBLIC_IP, "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1",
    "169.253.1.1", "192.169.0.1", "223.255.255.254",
    "2606:4700:4700::1111", "2001:4860:4860::8888", "2a00:1450:4001::200e",
    "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1",
  ];
  for (const address of blocked) test(`blocks ${JSON.stringify(address)}`, () => expect(isPublicAddress(address)).toBe(false));
  for (const address of allowed) test(`allows ${address}`, () => expect(isPublicAddress(address)).toBe(true));
});

describe("hostMatches", () => {
  test("exact match, case-insensitive pattern", () => {
    expect(hostMatches("example.com", "example.com")).toBe(true);
    expect(hostMatches("example.com", "EXAMPLE.COM")).toBe(true);
    expect(hostMatches("www.example.com", "example.com")).toBe(false);
    expect(hostMatches("example.com.evil.net", "example.com")).toBe(false);
  });
  test("wildcards match subdomains only", () => {
    expect(hostMatches("cdn.example.com", "*.example.com")).toBe(true);
    expect(hostMatches("a.b.example.com", "*.example.com")).toBe(true);
    expect(hostMatches("example.com", "*.example.com")).toBe(false);
    expect(hostMatches("evilexample.com", "*.example.com")).toBe(false);
    expect(hostMatches("example.com.evil.net", "*.example.com")).toBe(false);
  });
});

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function stub(handler: Handler, extra: Partial<FetchPolicy> = {}) {
  const calls: string[] = [];
  const resolved: string[] = [];
  const policy: FetchPolicy = {
    timeoutMs: 1000,
    maxBytes: 1024,
    maxRedirects: 3,
    allowPrivateNetwork: false,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      return handler(url, init ?? {});
    }) as typeof fetch,
    resolve: async (host) => {
      resolved.push(host);
      if (host.startsWith("internal")) return ["10.1.2.3"];
      if (host.startsWith("rebind")) return [PUBLIC_IP, "::1"];
      if (host.startsWith("empty")) return [];
      if (host.startsWith("nx")) throw new Error("ENOTFOUND");
      return [PUBLIC_IP];
    },
    ...extra,
  };
  return { policy, calls, resolved };
}

const ok = (body: ConstructorParameters<typeof Response>[0] = "hello", headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": "image/png", ...headers } });

async function fetchError(promise: Promise<unknown>): Promise<FetchError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FetchError);
    return error as FetchError;
  }
  throw new Error("expected a FetchError");
}

describe("safeFetch", () => {
  test("fetches a public URL", async () => {
    const { policy, calls, resolved } = stub(() => ok("abc"));
    const res = await safeFetch("https://cdn.example.com/a.png", policy);
    expect(new TextDecoder().decode(res.bytes)).toBe("abc");
    expect(res.contentType).toBe("image/png");
    expect(res.url).toBe("https://cdn.example.com/a.png");
    expect(calls).toEqual(["https://cdn.example.com/a.png"]);
    expect(resolved).toEqual(["cdn.example.com"]);
  });

  test("blocks hosts that resolve to private addresses, before fetching", async () => {
    const { policy, calls } = stub(() => ok());
    expect((await fetchError(safeFetch("https://internal.corp/x.png", policy))).code).toBe("blocked");
    // One public and one private record is still blocked (DNS rebinding).
    expect((await fetchError(safeFetch("https://rebind.example/x.png", policy))).code).toBe("blocked");
    expect(calls).toEqual([]);
  });

  test("blocks private IP literals without resolving", async () => {
    const { policy, calls, resolved } = stub(() => ok());
    for (const url of [
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[64:ff9b::7f00:1]/",
      "http://2130706433/", // decimal 127.0.0.1
      "http://0x7f.1/",
      "http://0/",
    ]) {
      expect((await fetchError(safeFetch(url, policy))).code).toBe("blocked");
    }
    expect(calls).toEqual([]);
    expect(resolved).toEqual([]);
  });

  test("allowPrivateNetwork lets private addresses through", async () => {
    const { policy } = stub(() => ok("x"), { allowPrivateNetwork: true });
    expect((await safeFetch("http://127.0.0.1/a", policy)).bytes.byteLength).toBe(1);
  });

  test("DNS failures are network errors", async () => {
    const { policy } = stub(() => ok());
    expect((await fetchError(safeFetch("https://nx.example/a", policy))).code).toBe("network");
    expect((await fetchError(safeFetch("https://empty.example/a", policy))).code).toBe("network");
  });

  test("re-checks every redirect hop", async () => {
    const { policy, calls } = stub((url) =>
      url.includes("start") ? new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }) : ok(),
    );
    expect((await fetchError(safeFetch("https://cdn.example.com/start", policy))).code).toBe("blocked");
    expect(calls).toEqual(["https://cdn.example.com/start"]);

    const viaDns = stub((url) => (url.includes("start") ? new Response(null, { status: 301, headers: { location: "https://internal.corp/x" } }) : ok()));
    expect((await fetchError(safeFetch("https://cdn.example.com/start", viaDns.policy))).code).toBe("blocked");
    expect(viaDns.calls).toHaveLength(1);
  });

  test("follows relative redirects", async () => {
    const { policy, calls } = stub((url) => (url.endsWith("/a") ? new Response(null, { status: 307, headers: { location: "/b" } }) : ok("b")));
    const res = await safeFetch("https://cdn.example.com/a", policy);
    expect(res.url).toBe("https://cdn.example.com/b");
    expect(calls).toEqual(["https://cdn.example.com/a", "https://cdn.example.com/b"]);
  });

  test("caps redirects", async () => {
    let n = 0;
    const { policy, calls } = stub(() => new Response(null, { status: 302, headers: { location: `/r${++n}` } }), { maxRedirects: 2 });
    expect((await fetchError(safeFetch("https://cdn.example.com/r0", policy))).code).toBe("too_many_redirects");
    expect(calls).toHaveLength(3);
  });

  test("redirects to other protocols are rejected", async () => {
    const { policy } = stub(() => new Response(null, { status: 302, headers: { location: "file:///etc/passwd" } }));
    expect((await fetchError(safeFetch("https://cdn.example.com/a", policy))).code).toBe("invalid_url");
  });

  test("rejects non-http(s) URLs and junk", async () => {
    const { policy, calls } = stub(() => ok());
    for (const url of ["file:///etc/passwd", "ftp://example.com/a", "data:image/png;base64,AAAA", "javascript:alert(1)", "gopher://x/", "not a url", ""]) {
      expect((await fetchError(safeFetch(url, policy))).code).toBe("invalid_url");
    }
    expect(calls).toEqual([]);
  });

  test("rejects URLs with credentials", async () => {
    const { policy, calls } = stub(() => ok());
    expect((await fetchError(safeFetch("https://user:pass@cdn.example.com/a", policy))).code).toBe("blocked");
    expect((await fetchError(safeFetch("https://user@cdn.example.com/a", policy))).code).toBe("blocked");
    expect(calls).toEqual([]);
  });

  test("enforces allowedHosts", async () => {
    const { policy } = stub(() => ok("x"), { allowedHosts: ["*.jsdelivr.net", "example.org"] });
    expect((await safeFetch("https://cdn.jsdelivr.net/x", policy)).bytes.byteLength).toBe(1);
    expect((await safeFetch("https://EXAMPLE.org/x", policy)).bytes.byteLength).toBe(1);
    expect((await fetchError(safeFetch("https://evil.net/x", policy))).code).toBe("blocked");
    expect((await fetchError(safeFetch("https://jsdelivr.net.evil.net/x", policy))).code).toBe("blocked");
  });

  test("HTTP errors carry the status", async () => {
    const { policy } = stub(() => new Response("nope", { status: 404 }));
    const error = await fetchError(safeFetch("https://cdn.example.com/a", policy));
    expect(error.code).toBe("http_status");
    expect(error.status).toBe(404);
  });

  test("rejects a declared Content-Length over maxBytes without reading the body", async () => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(512));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { policy } = stub(() => new Response(body, { headers: { "content-length": "999999" } }));
    expect((await fetchError(safeFetch("https://cdn.example.com/a", policy))).code).toBe("too_large");
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(1);
  });

  test("enforces maxBytes on a streamed body with no Content-Length, and stops reading", async () => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(300));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { policy } = stub(() => new Response(body));
    expect((await fetchError(safeFetch("https://cdn.example.com/a", policy))).code).toBe("too_large");
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  test("a lying Content-Length does not lift the limit", async () => {
    const big = new Uint8Array(4096);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big);
        controller.close();
      },
    });
    const { policy } = stub(() => new Response(body, { headers: { "content-length": "10" } }));
    expect((await fetchError(safeFetch("https://cdn.example.com/a", policy))).code).toBe("too_large");
  });

  test("a body of exactly maxBytes is accepted", async () => {
    const { policy } = stub(() => ok(new Uint8Array(new ArrayBuffer(1024))));
    expect((await safeFetch("https://cdn.example.com/a", policy)).bytes.byteLength).toBe(1024);
  });

  test("times out a request that never answers", async () => {
    const { policy } = stub(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        }),
      { timeoutMs: 50 },
    );
    const started = performance.now();
    expect((await fetchError(safeFetch("https://cdn.example.com/slow", policy))).code).toBe("timeout");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("times out a body that stalls mid-stream", async () => {
    const { policy } = stub(
      (_url, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(10));
            // Like a real fetch, the request's signal errors the body stream.
            init.signal?.addEventListener("abort", () => controller.error(init.signal!.reason), { once: true });
          },
        });
        return new Response(body);
      },
      { timeoutMs: 50 },
    );
    expect((await fetchError(safeFetch("https://cdn.example.com/stall", policy))).code).toBe("timeout");
  });

  test("a caller abort rejects with the caller's reason", async () => {
    const { policy } = stub(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        }),
      { timeoutMs: 5000 },
    );
    const controller = new AbortController();
    const reason = new Error("caller gave up");
    const promise = safeFetch("https://cdn.example.com/slow", policy, controller.signal);
    setTimeout(() => controller.abort(reason), 10);
    await expect(promise).rejects.toBe(reason);
  });

  test("fetch failures are network errors", async () => {
    const { policy } = stub(() => {
      throw new TypeError("connection reset");
    });
    const error = await fetchError(safeFetch("https://cdn.example.com/a", policy));
    expect(error.code).toBe("network");
    expect(error.message).toContain("connection reset");
  });
});

// The built-in transport (no policy.fetch) against a local server. Hermetic: the stub resolver
// points every host at 127.0.0.1, and nothing leaves the machine.
describe("safeFetch built-in transport", () => {
  let hits = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      hits++;
      const path = new URL(req.url).pathname;
      if (path === "/gzip-bomb") return new Response(gzipSync(new Uint8Array(1 << 20)), { headers: { "content-encoding": "gzip" } });
      if (path === "/gzip") return new Response(gzipSync(Buffer.from("compressed")), { headers: { "content-encoding": "gzip" } });
      if (path === "/hang") return new Promise<Response>(() => {});
      if (path === "/redirect") return new Response(null, { status: 302, headers: { location: "/ok" } });
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    },
  });
  const url = (path: string) => `http://local.test:${server.port}${path}`;
  const policy = (extra: Partial<FetchPolicy> = {}): FetchPolicy => ({
    timeoutMs: 1000,
    maxBytes: 4096,
    maxRedirects: 2,
    allowPrivateNetwork: true,
    resolve: async () => ["127.0.0.1"],
    ...extra,
  });

  afterAll(() => server.stop(true));

  test("blocks a host whose DNS answer is private at connect time", async () => {
    const before = hits;
    const error = await fetchError(safeFetch(url("/ok"), policy({ allowPrivateNetwork: false })));
    expect(error.code).toBe("blocked");
    expect(hits).toBe(before);
  });

  test("fetches, follows redirects and decodes gzip", async () => {
    expect(new TextDecoder().decode((await safeFetch(url("/ok"), policy())).bytes)).toBe("ok");
    const redirected = await safeFetch(url("/redirect"), policy());
    expect(redirected.url).toBe(url("/ok"));
    expect(new TextDecoder().decode((await safeFetch(url("/gzip"), policy())).bytes)).toBe("compressed");
  });

  test("caps the decoded size of a compressed body", async () => {
    expect((await fetchError(safeFetch(url("/gzip-bomb"), policy()))).code).toBe("too_large");
  });

  test("times out a server that never answers", async () => {
    expect((await fetchError(safeFetch(url("/hang"), policy({ timeoutMs: 100 })))).code).toBe("timeout");
  });
});
