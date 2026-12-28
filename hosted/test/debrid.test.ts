// Debrid availability: asking the operator's own backend instead of guessing.
//
// A magnet source is not verified — that trade is what the magnet list is — but "not verified" is
// not the same as "not available", and the difference decides whether a play starts now or waits
// for a debrid to fetch a torrent. Ether already computes it (`debrid_check` → `CheckCached`), so
// the only question is what this plugin does with a missing, denied or failed answer.
//
// The rule pinned here: **an answer we did not get is never read as "none cached."** Every
// unavailable path returns `checked: false` with a reason, so the caller says "unknown" rather than
// ranking on nothing.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cachedHashes, magnetInfoHash } from "../src/sources/debrid.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const A = "0123456789ABCDEF0123456789ABCDEF01234567";
const B = "89ABCDEF0123456789ABCDEF0123456789ABCDEF";

/** A host whose source backend answers with the given candidates. */
function hostAnswering(answer: unknown): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { sources: unknown }).sources = {
    resolve: async () => answer,
  };
  return host;
}

function hostRefusing(message: string): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { sources: unknown }).sources = {
    resolve: async () => {
      throw new Error(message);
    },
  };
  return host;
}

describe("the debrid check", () => {
  it("reports the hashes the backend says are cached", async () => {
    // Ether's answer is `core.SourceResolveResult`, an object holding the list.
    const host = hostAnswering({
      candidates: [
        { infoHash: A, cached: true },
        { infoHash: B, cached: false },
      ],
    });
    const availability = await cachedHashes(host, [A, B]);
    assert.equal(availability.checked, true);
    assert.deepEqual([...availability.cached], [A]);
    assert.equal(availability.reason, "");
  });

  it("reads a hash in either case, because the two sides spell it differently", async () => {
    // The magnet list upper-cases and so does this module, but the debrid echoes what it was
    // given; comparing raw strings would report a cached release as uncached.
    const host = hostAnswering({ candidates: [{ infoHash: A.toLowerCase(), cached: true }] });
    const availability = await cachedHashes(host, [A.toLowerCase()]);
    assert.deepEqual([...availability.cached], [A]);
  });

  it("asks once, with each hash only once", async () => {
    const seen: string[][] = [];
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { infoHashes: string[] }) => {
        seen.push(query.infoHashes);
        return { candidates: [] };
      },
    };
    await cachedHashes(host, [A, A.toLowerCase(), B]);
    assert.deepEqual(seen, [[A, B]]);
  });

  it("says it could not check when the host denies the call", async () => {
    // What a plugin without `permissions.sources: "search"` gets. It must not read as "nothing is
    // cached", which would warn the operator off a release that plays immediately.
    const availability = await cachedHashes(hostRefusing("permission denied: sources"), [A]);
    assert.equal(availability.checked, false);
    assert.equal(availability.cached.size, 0);
    assert.match(availability.reason, /permission denied/);
  });

  it("says it could not check when the host has no source backend", async () => {
    const availability = await cachedHashes(new MemoryHost(), [A]);
    assert.equal(availability.checked, false);
    assert.match(availability.reason, /cannot check debrid availability/);
  });

  it("treats an answer with no list as no answer, not as none cached", async () => {
    // A host field that changes shape is a thing this plugin cannot read, which is not evidence
    // about the release.
    const availability = await cachedHashes(hostAnswering({ cached: [A] }), [A]);
    assert.equal(availability.checked, true);
    assert.equal(availability.cached.size, 0);
  });

  it("does not ask about nothing", async () => {
    let asked = false;
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async () => {
        asked = true;
        return { candidates: [] };
      },
    };
    const availability = await cachedHashes(host, ["", "  "]);
    assert.equal(asked, false);
    assert.equal(availability.checked, false);
  });
});

describe("reading a hash out of a magnet", () => {
  it("takes the btih, upper-cased", () => {
    assert.equal(magnetInfoHash(`magnet:?xt=urn:btih:${A.toLowerCase()}&dn=Tetris`), A);
  });

  it("answers empty for a magnet with no btih, rather than a guess", () => {
    assert.equal(magnetInfoHash("magnet:?dn=Tetris"), "");
    assert.equal(magnetInfoHash(""), "");
  });
});

describe("releases offered to a viewer", () => {
  it("put the ones the debrid holds first, and still offer the rest (ether#708, #746)", async () => {
    const { rankByDebridCache } = await import("../src/intake/play.ts");
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async () => ({ candidates: [{ infoHash: "AA".repeat(20), cached: true }, { infoHash: "BB".repeat(20), cached: false }] }),
    };
    const source = (hash: string) => ({ id: hash, release: { infoHash: hash, file: "x.gb" } }) as never;
    const both = await rankByDebridCache(host, [source("BB".repeat(20)), source("AA".repeat(20))]);
    assert.deepEqual(both.sources.map((entry: { id: string }) => entry.id), ["AA".repeat(20), "BB".repeat(20)]);
    const none = await rankByDebridCache(host, [source("BB".repeat(20))]);
    assert.deepEqual(none.sources.map((entry: { id: string }) => entry.id), ["BB".repeat(20)]);
    assert.match(none.reasons[0]!, /this torrent is not known to be cached/);
  });

  it("put copies of one SHA-1 in one tier, ahead of the rest, so Ether can race them (ether#734)", async () => {
    const { sameTier } = await import("../src/intake/play.ts");
    const sha1 = "a".repeat(40);
    const sources = [
      { id: "debrid", pattern: "release", mime: "", sha1s: [sha1] },
      { id: "range", pattern: "range", mime: "" },
      // A source accepting another good dump as well is still a copy of this one.
      { id: "archive", pattern: "download", mime: "", sha1s: ["b".repeat(40), sha1] },
    ] as never[];
    const tiered = sameTier(sources, sha1.toUpperCase()) as Array<{ id: string; tier?: number }>;
    assert.deepEqual(tiered.map((entry) => [entry.id, entry.tier]), [["debrid", 0], ["archive", 0], ["range", undefined]]);
    assert.deepEqual(sameTier(sources.slice(0, 2), sha1), sources.slice(0, 2), "one copy has nothing to race");
  });
});
