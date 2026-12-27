// Freshness checks.
//
// The property that makes a scheduled sync affordable is that this costs one HEAD
// per source and downloads nothing. The properties that keep it honest are the two
// refusals: an absent validator is `unknown` (and so re-ingested), and a fingerprint
// is only stored after the ingest it describes succeeded.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import {
  CHECK_CONCURRENCY,
  Refresher,
  compare,
  fingerprintKey,
  fingerprintOf,
  recalled,
  remember,
  type Fingerprint,
} from "../src/sources/refresh.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const PRINT: Fingerprint = { etag: '"abc"', lastModified: "", size: 1234 };

describe("reading a fingerprint", () => {
  it("takes the server's etag and drops the weak prefix", () => {
    assert.equal(fingerprintOf({ etag: 'W/"abc"' }).etag, '"abc"');
  });

  it("keeps an absent validator absent rather than inventing one", () => {
    const print = fingerprintOf({ "content-length": "10" });
    assert.equal(print.etag, "");
    assert.equal(print.lastModified, "");
    assert.equal(print.size, 10);
  });

  it("ignores a content-length that is not a number", () => {
    assert.equal(fingerprintOf({ "content-length": "chunked" }).size, null);
  });
});

describe("deciding whether a source moved", () => {
  it("treats a platform that was never ingested as changed", () => {
    assert.equal(compare(null, PRINT), "changed");
  });

  it("uses a strong etag as decisive", () => {
    assert.equal(compare(PRINT, { ...PRINT }), "unchanged");
    assert.equal(compare(PRINT, { ...PRINT, etag: '"def"' }), "changed");
  });

  it("falls back to last-modified plus length only when both exist", () => {
    const dated: Fingerprint = { etag: "", lastModified: "Fri, 06 Nov 2026 11:51:28 GMT", size: 10 };
    assert.equal(compare(dated, { ...dated }), "unchanged");
    assert.equal(compare(dated, { ...dated, size: 11 }), "changed");
    assert.equal(compare(dated, { etag: "", lastModified: dated.lastModified, size: null }), "unknown");
  });

  it("says unknown rather than unchanged when there is nothing to compare", () => {
    // The failure this prevents: a source that stops sending an ETag being read as
    // "no change" for the rest of the install's life.
    assert.equal(compare(PRINT, { etag: "", lastModified: "", size: null }), "unknown");
  });
});

describe("asking the sources", () => {
  function host(network: Record<string, { bytes: Uint8Array; contentType?: string }>) {
    return new MemoryHost({ network });
  }

  it("asks for headers only, so a check never downloads the dump", async () => {
    const h = host({ "https://example.test/a.zip": { bytes: utf8Encode("x") } });
    const calls: Array<{ method?: string }> = [];
    const original = h.http.fetch.bind(h.http);
    h.http.fetch = (request) => {
      calls.push({ method: request.method });
      return original(request);
    };
    await new Refresher(h).print("https://example.test/a.zip");
    assert.equal(calls[0]?.method, "HEAD");
  });

  it("reports a source it cannot check instead of assuming it is current", async () => {
    const h = host({});
    const answer = await new Refresher(h).print("https://example.test/missing");
    assert.ok("detail" in answer);
    if ("detail" in answer) assert.match(answer.detail, /404/);
  });

  it("reports a reachable server with no validator as unknown", async () => {
    const h = host({});
    h.http.fetch = () => ({ status: 200, headers: {}, body: "" });
    const answer = await new Refresher(h).print("https://example.test/bare");
    assert.ok("detail" in answer);
    if ("detail" in answer) assert.match(answer.detail, /no etag or last-modified/);
  });

  it("checks every platform, and one failure does not stop the rest", async () => {
    const h = host({ "https://example.test/good": { bytes: utf8Encode("x") } });
    const original = h.http.fetch.bind(h.http);
    h.http.fetch = (request) =>
      request.url.endsWith("good")
        ? { status: 200, headers: { etag: '"one"' }, body: "" }
        : original(request);

    const stored = new Map<string, Fingerprint>([["good", { etag: '"one"', lastModified: "", size: null }]]);
    const checks = await new Refresher(h).changed(
      [
        { slug: "good", url: "https://example.test/good" },
        { slug: "broken", url: "https://example.test/missing" },
        { slug: "fresh", url: "https://example.test/good" },
      ],
      async (slug) => stored.get(slug) ?? null,
    );

    assert.deepEqual(
      checks.map((check) => [check.slug, check.freshness]),
      [
        ["good", "unchanged"],
        ["broken", "unknown"],
        ["fresh", "changed"],
      ],
    );
  });
});

describe("remembering what was ingested", () => {
  it("round-trips through KV", async () => {
    const h = new MemoryHost();
    await remember(h.kv, "gb", PRINT);
    assert.equal(await h.kv.get(fingerprintKey("gb")), JSON.stringify(PRINT));
    assert.deepEqual(await recalled(h.kv, "gb"), PRINT);
  });

  it("treats a platform with no record as never ingested", async () => {
    const h = new MemoryHost();
    assert.equal(await recalled(h.kv, "ps2"), null);
  });

  it("treats a corrupt record as unknown, so the platform is re-ingested", async () => {
    const h = new MemoryHost();
    await h.kv.put(fingerprintKey("ps2"), "{not json");
    assert.equal(await recalled(h.kv, "ps2"), null);
  });
});

describe("the sweep fits the route's 30 s budget", () => {
  // Measured 2026-11-15 against live archive.org: one HEAD averages 418 ms and 73
  // platforms have a source, so a sequential sweep projects to 30.5 s against
  // `/ether/sync`'s 30 s. The budget would be spent before any ingest happened.
  const sources = Array.from({ length: 40 }, (_, i) => ({
    slug: `p${i}`,
    url: `https://example.test/p${i}`,
  }));

  it("preserves pinned order, so the caller re-ingests in order", async () => {
    const h = new MemoryHost();
    // Deliberately reverse the latencies: a naive completion-order collect would
    // return p39 first.
    h.http.fetch = async (request) => {
      const n = Number(/(\d+)$/.exec(request.url)?.[1] ?? 0);
      await new Promise((resolve) => setTimeout(resolve, (40 - n) % 7));
      return { status: 200, headers: { etag: `"${n}"` }, body: "" };
    };
    const checks = await new Refresher(h).changed(sources, async () => null);
    assert.deepEqual(
      checks.map((check) => check.slug),
      sources.map((source) => source.slug),
    );
  });

  it("keeps the number of in-flight checks bounded", async () => {
    const h = new MemoryHost();
    let inFlight = 0;
    let peak = 0;
    h.http.fetch = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return { status: 200, headers: { etag: '"x"' }, body: "" };
    };
    await new Refresher(h).changed(sources, async () => null);
    // Bounded matters: these are 40 requests to one host, and the platform survey
    // already saw rate-limiting. Unbounded would be `Promise.all`.
    assert.ok(peak <= CHECK_CONCURRENCY, `peak concurrency was ${peak}`);
    assert.ok(peak > 1, "the sweep must actually be concurrent");
  });

  it("runs faster than sequential on a slow host", async () => {
    const h = new MemoryHost();
    h.http.fetch = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { status: 200, headers: { etag: '"x"' }, body: "" };
    };
    const started = performance.now();
    await new Refresher(h).changed(sources, async () => null);
    const elapsed = performance.now() - started;
    // 40 sources at 10 ms sequentially is 400 ms; 8-way should be well under that.
    assert.ok(elapsed < 300, `took ${elapsed.toFixed(0)} ms, which is close to sequential`);
  });

  it("does not lose the others when one check throws", async () => {
    const h = new MemoryHost();
    const original = h.http.fetch.bind(h.http);
    h.http.fetch = (request) => {
      if (request.url.endsWith("p7")) return Promise.reject(new Error("boom"));
      return original(request);
    };
    // The provider converts a transport failure into a detail rather than throwing;
    // either way one bad platform must not shorten the list.
    const checks = await new Refresher(h).changed(sources.slice(0, 10), async () => null);
    assert.equal(checks.length, 10);
    assert.ok(checks.every((check) => check.slug !== undefined));
  });
});
