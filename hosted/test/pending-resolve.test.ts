// Deferring a resolve, and the job that answers it.
//
// A viewer call has about a second of guest budget (see `intake/budget.ts`), so a resolve cannot
// build a platform's collection index — which is the one thing that makes a *second* call cheap.
// Ether v0.3.13 added the supported way out (#533): `/resolve` may answer
// `{pending: true, retryInMs, job}`, and the host runs the named job and asks again, 250–5000 ms
// later, within a 25 s Play attempt, without counting any of it as a failure.
//
// The rules this file pins:
//
//   * a *viewer* call defers (it is the one with the small budget and the retries);
//   * a *job* call does not defer, because it has the time to do the work;
//   * the deferral names the platform, because the job receives the resolve *reply* as its
//     payload and has no other way to know which platform to build;
//   * nothing else in the answer is lost — a configured release provider is still asked first.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { bodyOf } from "./body.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { indexerSources } from "../src/providers/indexers.ts";import { PENDING_RETRY_MS } from "../src/intake/play.ts";


const ROM = utf8Encode("a ROM that must never be fetched to answer");
const ITEM = {
  id: "game.gb.42",
  title: "Some Game (USA)",
  hints: {
    platformSlug: "gb",
    parts: [{ rom: "some game (usa).gb", sha1: sha1Hex(ROM), crc32: "00000000", size: ROM.length }],
  },
};

async function resolve(host: MemoryHost, body: unknown = ITEM): Promise<Record<string, unknown>> {
  configure({ host });
  const response = await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body });
  return bodyOf(response) as Record<string, unknown>;
}

describe("deferring a resolve", () => {
  it("asks to be called back, naming the platform to build", async () => {
    const answer = await resolve(new MemoryHost());
    assert.equal(answer.pending, true);
    // 250–5000 is Ether's clamp; anything in it is a hint, not a promise.
    assert.ok((answer.retryInMs as number) >= 250 && (answer.retryInMs as number) <= 5000);
    assert.equal(answer.retryInMs, PENDING_RETRY_MS.index, "the index is built in moments: asked again soon");
    assert.equal(answer.label, "Finding a copy of Some Game (USA) to play", "named on the owner's Background jobs card (#974)");
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(answer.platformSlug, "gb");
    // `sources` is part of the reply shape, so a client reading only that sees an empty answer
    // rather than `undefined`.
    assert.deepEqual(answer.sources, []);
  });

  it("lets Ether play a copy whose name it reads as 3D video", async () => {
    // "(1997)(3D Realms)" and "(1985)(Tab Books)" read as stereo tags, which a play leaves out by default.
    assert.equal((await resolve(new MemoryHost())).allowStereo, true);
  });

  it("still says nothing was found, so the reasons are not lost to the deferral", async () => {
    const answer = await resolve(new MemoryHost());
    assert.ok((answer.reasons as string[]).length > 0);
  });
});

describe("the job a deferral names", () => {
  it("builds the platform from the original request, which is what the host passes", async () => {
    // **Not the reply.** Ether reads the job name out of the resolve response and then hands the
    // job `req.Body` — the *original request* (`internal/plugins/action_jobs.go`,
    // `startResolverJob`). Measured: a job expecting a top-level `platformSlug` answered
    // "no platform named" in 7 ms while Ether retried the resolve seven times, so this test feeds
    // the request shape deliberately.
    const host = new MemoryHost();
    configure({ host });
    const response = await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: ITEM });
    const answer = bodyOf(response) as { done?: boolean; progress?: string };
    assert.equal(response.status, 200);
    assert.equal(answer.done, true, "a job that cannot build must still hand the resolve back");
    // Named in the progress, because "nothing happened" and "gb is not a platform we index" are
    // different answers and an operator debugging a play needs to tell them apart.
    assert.match(answer.progress ?? "", /gb/);
  });

  it("still accepts the reply shape, which is what the reply documents", async () => {
    const host = new MemoryHost();
    configure({ host });
    const response = await dispatch({
      method: "POST",
      path: "/ether/job/prepare-item",
      body: { pending: true, job: "/ether/job/prepare-item", platformSlug: "gb" },
    });
    const answer = bodyOf(response) as { progress?: string };
    assert.match(answer.progress ?? "", /gb/);
  });

  it("says so when it was not told a platform, rather than guessing one", async () => {
    const host = new MemoryHost();
    configure({ host });
    const response = await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: {} });
    const answer = bodyOf(response) as { progress?: string };
    assert.equal(response.status, 200);
    // With nothing to work from it says exactly that, rather than inventing a platform and
    // building the wrong index — which would cost minutes and help nobody.
    assert.match(answer.progress ?? "", /^Nothing to prepare\.$/);
  });
});

describe("a play on a platform whose set index is not built (ADR-0023)", () => {
  /** archive.org with three Game Boy sets; only the middle-sized one holds the item. */
  function archiveHost(): { host: MemoryHost; listed: string[] } {
    const host = new MemoryHost();
    const listed: string[] = [];
    const sets: Record<string, string[]> = {
      "gb-big": ["Alpha (USA).zip", "Bravo (USA).zip", "Charlie (USA).zip"],
      "gb-mid": ["Some Game (USA).zip", "Delta (USA).zip"],
      "gb-small": ["Echo (USA).zip"],
    };
    const original = host.http.fetch.bind(host.http);
    host.http.fetch = (request) => {
      if (request.url.startsWith("https://archive.org/advancedsearch.php")) {
        // The set query only; a game search (the verification half's other tiers) finds nothing.
        const setQuery = decodeURIComponent(request.url).includes("No-Intro");
        const docs = setQuery ? Object.entries(sets).map(([identifier, files]) => ({ identifier, files_count: files.length })) : [];
        return { status: 200, headers: {}, body: JSON.stringify({ response: { docs } }) };
      }
      const metadata = /^https:\/\/archive\.org\/metadata\/([^/?]+)$/.exec(request.url);
      if (metadata) {
        const id = decodeURIComponent(metadata[1]!);
        listed.push(id);
        const files = (sets[id] ?? []).map((name) => ({ name, size: "4096" }));
        return { status: 200, headers: {}, body: JSON.stringify({ files }) };
      }
      return original(request);
    };
    return { host, listed };
  }

  it("reads sets only until one holds the item, and leaves the rest for later", async () => {
    const { host, listed } = archiveHost();
    configure({ host });
    const response = await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: ITEM });
    const answer = bodyOf(response) as { progress?: string };
    // The file lists are fetched together (`filesMany`), so the third set's list may arrive with the
    // others; what matters is that it is not indexed: the read stops at the set holding the item.
    // The multi-system TOSEC item's file list is read once at discovery (`DAT_PACKS`, ADR-0108); its
    // ZIPs (none in this fake) would be read last.
    assert.deepEqual(listed.filter((id) => id.startsWith("gb-")).slice(0, 2), ["gb-big", "gb-mid"], "the largest sets are read first");
    assert.match(answer.progress ?? "", /^No copy found\. .*found in set 2 of 3/);
    const indexer = new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
    assert.equal(await indexer.readiness("gb"), "partial");
  });

  it("answers a play for another item with 'pending', not 'not found', while the index is partial", async () => {
    const { host } = archiveHost();
    configure({ host });
    await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: ITEM });
    // Echo is in the set not read yet: a partial index cannot say it is absent.
    const other = { ...ITEM, id: "game.gb.43", title: "Echo (USA)", hints: { ...ITEM.hints, parts: [{ ...ITEM.hints.parts[0]!, rom: "echo (usa).gb" }] } };
    const answer = await resolve(host, other);
    assert.equal(answer.pending, true);
    assert.match((answer.reasons as string[]).join(" "), /still being built/);
  });
});

describe("with the Internet Archive source turned off", () => {
  // Measured live: with it off, NoPayStation alone kept a provider searchable and a Virtual Boy game
  // was still streamed out of an archive.org 7z through the set index.
  function hostWith(sources: Record<string, boolean>): MemoryHost {
    const host = new MemoryHost();
    host.settings.get = () => ({ sourceArchiveOrg: false, sourceRRoms: false, sourceMinerva: false, sourceNoPayStation: false, ...sources });
    return host;
  }

  it("does not answer from the archive.org set index", async () => {
    const host = hostWith({ sourceNoPayStation: true });
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gb", [
      { identifier: "gb-set", files: [{ name: "Some Game (USA).zip", size: 1024 }] },
    ]);
    const answer = await resolve(host);
    assert.deepEqual(answer.sources, []);
    assert.equal(answer.pending, undefined, "gb is not a NoPayStation platform, so there is no job to run");
    assert.equal(host.requests.length, 0, "nothing fetched from archive.org");
  });

  it("does not read archive.org's sets in the job either", async () => {
    const host = hostWith({ sourceNoPayStation: true });
    configure({ host });
    const response = await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: ITEM });
    const answer = bodyOf(response) as { progress?: string };
    assert.match(answer.progress ?? "", /Internet Archive source is off/);
    assert.equal(host.requests.filter((request) => request.url.includes("archive.org")).length, 0);
  });

  it("hands a platform another enabled source covers to the job", async () => {
    const host = hostWith({ sourceNoPayStation: true });
    const answer = await resolve(host, { ...ITEM, hints: { ...ITEM.hints, platformSlug: "ps3" } });
    assert.equal(answer.pending, true, JSON.stringify(answer.reasons));
    assert.match(String((answer.reasons as string[])[0]), /Internet Archive source is off/);
  });
});

describe("a pending resolve with indexer copies (Ether v0.3.23, ether#853)", () => {
  const torrentHost = (listing: Record<string, unknown>, release: Record<string, unknown>) => {
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string }) => {
        if (query.kind === "debrid") return { enabled: true, cachedOnly: false };
        if (query.kind === "indexer_search") return { candidates: [release] };
        if (query.kind === "usenet_check") return { candidates: [{ usenetCheck: { available: true, checked: 1, missing: 0 } }] };
        return { candidates: [listing] };
      },
    };
    return host;
  };
  const part = ITEM.hints.parts[0]!;
  const remember = (host: MemoryHost) =>
    indexerSources(host, { title: ITEM.title, platformSlug: "gb", part: { rom: part.rom, sha1: part.sha1, size: part.size } }, Date.now() + 10_000, {
      list: true,
      indexers: { skip: [], uncached: true },
    });

  it("offers the torrents and stays pending, so archive.org's copy is prepared if Ether refuses them", async () => {
    const host = torrentHost({ cached: true, files: [{ index: 0, path: "game.gb", size: ROM.length }] }, { title: "Some Game USA GB", infoHash: "abc", seeders: 2, category: 1000 });
    const found = await remember(host);
    assert.equal(found.sources.length, 1, JSON.stringify(found));
    const answer = await resolve(host);
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal((answer.sources as Array<{ id: string }>)[0]?.id.startsWith("torrent:"), true);
  });

  it("answers sources alone when one is a Usenet copy, whose failure would end the play unprepared", async () => {
    const host = torrentHost({ files: [{ path: "game.gb", size: ROM.length }] }, { title: "Some Game USA GB", nzbRef: "nzb1", category: 1000 });
    const found = await remember(host);
    assert.equal(found.sources.length, 1, JSON.stringify(found));
    const answer = await resolve(host);
    assert.equal(answer.pending, undefined, JSON.stringify(answer));
    assert.equal((answer.sources as Array<{ id: string }>)[0]?.id.startsWith("usenet:"), true);
  });
});

describe("a cold play of a file En-ROMs holds in a per-game ZIP (ADR-0091)", () => {
  // Measured live: once Minerva's Xbox listings were fetched, nothing else was pending, and a play of
  // a translation's XISO answered 409 `no_source`: the set index does not list En-ROMs' ZIPs, and a play
  // cannot download one. The job can, so the play must start it on its own.
  const TOUGE = {
    id: "game.xbox.1",
    title: "Touge R (Japan) [T-En by MrRichard999 v1.0]",
    hints: {
      platformSlug: "xbox",
      parts: [{ rom: "Touge R (Japan) [T-En by MrRichard999 v1.0].iso", sha1: "7ae537933bcda33ef9d6b4662d182b4b33562f3e", crc32: "0c583bd7", size: 734265344, kind: "translation" }],
    },
  };
  async function coldHost(): Promise<MemoryHost> {
    const host = new MemoryHost();
    // archive.org on, nothing else to wait for: no Minerva, no r-Roms sets, no debrid.
    host.settings.get = () => ({ sourceArchiveOrg: true, sourceRRoms: false, sourceMinerva: false, sourceNoPayStation: false });
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("xbox", [
      { identifier: "xbox-set", files: [{ name: "Another Game (USA).zip", size: 1024 }] },
    ]);
    return host;
  }

  it("starts the job that downloads the ZIP, with nothing else pending", async () => {
    const host = await coldHost();
    const answer = await resolve(host, TOUGE);
    assert.equal(answer.pending, true, JSON.stringify(answer.reasons));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(answer.retryInMs, PENDING_RETRY_MS.download);
    assert.match((answer.reasons as string[]).join(" "), /held in an archive a job downloads/);
    assert.equal(host.requests.length, 0, "the play itself fetches nothing");
  });

  it("does not hold up a file the collection does not hold", async () => {
    const host = await coldHost();
    const other = { ...TOUGE, title: "Some Game (USA)", hints: { ...TOUGE.hints, parts: [{ ...TOUGE.hints.parts[0]!, rom: "Some Game (USA).iso", crc32: "12345678", kind: undefined }] } };
    const answer = await resolve(host, other);
    assert.notEqual(answer.pending, true, JSON.stringify(answer.reasons));
  });
});

describe("a fantasy console's cart, which a job downloads from its source", () => {
  // Measured live on 2026-12-18: a play of a PICOwesome cart answered 409 `no_source`, since no set
  // index lists the carts and only a job may download one.
  for (const [platformSlug, rom, sources] of [
    ["pico-8", "Celeste (v1.0).p8", { sourceArchiveOrg: true }],
    ["tic-80", "12 Paces Joe.tic", { sourceArchiveOrg: true, sourceTic80: true }],
  ] as const) {
    it(`starts the job on ${platformSlug}, and the play fetches nothing`, async () => {
      const host = new MemoryHost();
      host.settings.get = () => ({ sourceRRoms: false, sourceMinerva: false, sourceNoPayStation: false, sourceTic80: false, ...sources });
      const answer = await resolve(host, { id: `game.${platformSlug}.1`, title: rom.replace(/\.[a-z0-9]+$/, ""), hints: { platformSlug, parts: [{ rom, sha1: "", crc32: "0c583bd7", size: 2_000 }] } });
      assert.equal(answer.pending, true, JSON.stringify(answer.reasons));
      assert.equal(answer.job, "/ether/job/prepare-item");
      assert.equal(host.requests.length, 0);
    });
  }
});
