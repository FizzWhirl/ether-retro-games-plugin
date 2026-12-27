// The set index, built a set at a time (ADR-0023).
//
// What this file pins:
//
//   * a build resumes from its record across calls, reading at least one set per call, and what it
//     publishes at the end is exactly what the one-call `build` publishes from the same sets;
//   * sets are read biggest first, a set too big to list last;
//   * a play's build stops at a set holding a *confident* copy of its title and publishes a partial
//     index the resolver can answer from — and a re-release found first does not stop it;
//   * a failed search publishes nothing, while a search with no rows is a real, empty index;
//   * a part evicted between calls is read again, and another job's parts are kept, not erased.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { CollectionIndexer, likelyCopy, looseKey, nameKey, wantedKeys, type SetSource } from "../src/providers/collections.ts";
import { BUILD_STALE_MS, advanceSetIndex, buildInProgress, buildKey } from "../src/providers/set-index-build.ts";

type Files = Array<{ name: string; size: number | null }>;

/** Three sets of different sizes; the search returns them smallest first. */
const SETS: Record<string, { files: Files; date: string }> = {
  "small-pack": { date: "2020-01-01", files: [{ name: "Alpha (USA).zip", size: 10 }] },
  "nointro-2024-04-20": {
    date: "2024-04-20",
    files: [
      { name: "Alpha (USA).zip", size: 11 },
      { name: "Bravo (Europe).zip", size: 12 },
      { name: "Charlie (Japan).7z", size: 13 },
    ],
  },
  "redump-part": {
    date: "2023-01-01",
    files: [
      { name: "Delta (USA).zip", size: 14 },
      { name: "Echo (USA).zip", size: 15 },
    ],
  },
};

/** A fake archive.org: the search, the per-set listing and the file counts, with every read logged. */
function source(sets = SETS, options: { failSearch?: boolean } = {}): SetSource & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    async sets() {
      throw new Error("the resumable build uses setIds");
    },
    async setIds() {
      if (options.failSearch === true) throw new Error("advancedsearch answered 503");
      return Object.entries(sets).map(([identifier, set]) => ({ identifier, publicDate: set.date, filesCount: set.files.length }));
    },
    async files(identifier: string) {
      reads.push(identifier);
      const set = sets[identifier];
      if (set === undefined) throw new Error(`${identifier} answered 404`);
      return set.files;
    },
    async fileCounts(ids: readonly string[]) {
      return new Map(ids.filter((id) => sets[id] !== undefined).map((id) => [id, sets[id]!.files.length]));
    },
  };
}

function tools(host: MemoryHost) {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  return { blobs, indexer: new CollectionIndexer(host.kv, { blobs }) };
}

/** A clock that has always run out, so each call reads exactly the one set it must. */
const SPENT = { deadlineAt: 0 };

describe("a set index built a set at a time", () => {
  it("resumes across calls and publishes what a one-call build publishes", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const provider = source();
    const states: string[] = [];
    for (let call = 0; call < 5; call += 1) {
      const step = await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", ...SPENT });
      states.push(step.state);
      if (step.state === "complete") break;
    }
    assert.deepEqual(states, ["partial", "partial", "complete"], "one set per call when the slice is spent");
    assert.equal(provider.reads.length, 3, "no set is read twice");
    assert.equal(await host.kv.get(buildKey("gb")), null, "a finished build leaves no record");

    const resumed = await indexer.load("gb");
    const reference = new MemoryHost();
    const once = await tools(reference).indexer.build(
      "gb",
      Object.entries(SETS).map(([identifier, set]) => ({ identifier, files: set.files, publicDate: set.date })),
    );
    assert.ok(resumed);
    assert.deepEqual(resumed.archives, once.archives);
    assert.deepEqual(resumed.skipped, once.skipped);
    assert.equal(await indexer.readiness("gb"), "complete");
  });

  it("reads a curated item of several systems for this platform's folder alone (a TOSEC-ISO item)", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const sets = {
      "example-tosec-iso-sega-part2": {
        date: "",
        files: [
          { name: "Saturn/Games/[ISO]/Golf (1995)(Sega)(US).zip", size: 30 },
          { name: "Mega-CD & Sega CD/CD/Games/[ISO]/Golf (1993)(Sega)(US).zip", size: 31 },
          { name: "NAOMI/Games/Golf (2000)(Sega).zip", size: 32 },
        ],
      },
    };
    const provider = source(sets);
    const curated = {
      key: "rroms",
      label: "r-Roms",
      async setsFor(slug: string) {
        return slug === "saturn" ? [{ host: "archive_org" as const, id: "example-tosec-iso-sega-part2", label: "[TOSEC-ISO] Sega Part 2", folder: "Saturn/" }] : [];
      },
    };
    for (let call = 0; call < 3; call += 1) {
      if ((await advanceSetIndex(host, "saturn", { provider, blobs, label: "Sega Saturn", curated, ...SPENT })).state === "complete") break;
    }
    const index = await indexer.load("saturn");
    assert.deepEqual(index?.archives.map((archive) => archive.name), ["Saturn/Games/[ISO]/Golf (1995)(Sega)(US).zip"]);
  });

  it("reads the biggest set first", async () => {
    const host = new MemoryHost();
    const provider = source();
    await advanceSetIndex(host, "gb", { provider, ...tools(host), label: "Game Boy", ...SPENT });
    assert.deepEqual(provider.reads, ["nointro-2024-04-20"]);
  });

  it("reads a set too large to list last, however many files it has", async () => {
    const host = new MemoryHost();
    const huge: Record<string, { files: Files; date: string }> = {
      ...SETS,
      "everything-complete": { date: "", files: Array.from({ length: 30_001 }, (_, i) => ({ name: `x${i}.txt`, size: 1 })) },
    };
    const provider = source(huge);
    for (let call = 0; call < 4; call += 1) await advanceSetIndex(host, "gb", { provider, ...tools(host), label: "Game Boy", ...SPENT });
    assert.equal(provider.reads.slice(-1)[0], "everything-complete");
  });

  it("stops at the set holding the play's title, with a partial index the resolver can read", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const provider = source();
    const want = { keys: wantedKeys("Delta (USA)", ""), names: ["Delta (USA)"] };
    const step = await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", deadlineAt: Infinity, want });

    assert.equal(step.state, "found");
    // Biggest first: the No-Intro set, then the Redump part that holds Delta. The small pack is left.
    assert.deepEqual(provider.reads, ["nointro-2024-04-20", "redump-part"]);
    assert.equal(await indexer.readiness("gb"), "partial");
    const found = await indexer.lookup("gb", nameKey("Delta (USA)"), blobs, ["Delta (USA)"]);
    assert.equal(found?.identifier, "redump-part");
    assert.equal(await indexer.builtAt("gb"), null, "a partial index is not built yet");
    assert.ok(await buildInProgress(host.kv, "gb"), "the rest of the build is still to do");

    // The next call — the Build's, or maintenance's — reads the rest and replaces the partial index.
    const rest = await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", deadlineAt: Infinity });
    assert.equal(rest.state, "complete");
    assert.deepEqual(provider.reads, ["nointro-2024-04-20", "redump-part", "small-pack"]);
    assert.equal(await indexer.readiness("gb"), "complete");
    assert.ok((await indexer.builtAt("gb")) !== null);
  });

  it("does not stop at a re-release of the title, only at a confident copy", async () => {
    // Measured: the first Super Nintendo set the search returned was a Wii U Virtual Console pack,
    // and `Super Metroid (Japan, USA)` matched it by key while the No-Intro copy was sets later.
    assert.equal(likelyCopy(["Super Metroid (Japan, USA)"], "Super Metroid (Japan, USA) (Virtual Console).zip"), false);
    assert.equal(likelyCopy(["Super Metroid (Japan, USA)"], "Super Metroid (Japan, USA).zip"), true);
    assert.equal(likelyCopy(["Super Metroid (Japan, USA)"], "Super Metroid (Japan) (Beta).zip"), false);
    assert.equal(likelyCopy(["Super Metroid"], "Super Metroid (Europe).zip"), true, "no region asked, any region will do");

    const host = new MemoryHost();
    const sets: Record<string, { files: Files; date: string }> = {
      "vc-pack": { date: "", files: [1, 2, 3].map((n) => ({ name: `Other ${n} (USA).zip`, size: 9 })).concat([{ name: "Delta (USA) (Virtual Console).zip", size: 9 }]) },
      "nointro": { date: "", files: [{ name: "Delta (USA).zip", size: 9 }] },
    };
    const provider = source(sets);
    const step = await advanceSetIndex(host, "gb", {
      provider,
      ...tools(host),
      label: "Game Boy",
      deadlineAt: Infinity,
      want: { keys: wantedKeys("Delta (USA)", ""), names: ["Delta (USA)"] },
    });
    assert.deepEqual(provider.reads, ["vc-pack", "nointro"], "the re-release did not end the read");
    // The last set was the one that held it, so the build simply completed.
    assert.equal(step.state, "complete");
  });

  it("leaves a complete index in place while a rebuild finds the title", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    await indexer.build("gb", [{ identifier: "old", files: [{ name: "Delta (USA).zip", size: 1 }] }]);
    const step = await advanceSetIndex(host, "gb", {
      provider: source(),
      blobs,
      label: "Game Boy",
      deadlineAt: Infinity,
      want: { keys: wantedKeys("Delta (USA)", ""), names: ["Delta (USA)"] },
    });
    assert.equal(step.state, "found");
    assert.equal(await indexer.readiness("gb"), "complete", "a rebuild does not swap a complete index for a partial one");
  });

  it("publishes nothing when the search fails, so an outage is not an empty platform", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const step = await advanceSetIndex(host, "gb", { provider: source(SETS, { failSearch: true }), blobs, label: "Game Boy", deadlineAt: Infinity });
    assert.equal(step.state, "failed");
    assert.equal(await indexer.readiness("gb"), "none");
    assert.equal(await host.kv.get(buildKey("gb")), null);
  });

  it("publishes an empty index when the search answers with no sets", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const step = await advanceSetIndex(host, "gb", { provider: source({}), blobs, label: "Game Boy", deadlineAt: Infinity });
    assert.equal(step.state, "complete");
    assert.equal(await indexer.readiness("gb"), "complete");
  });

  it("reads again a set whose stored part was evicted between calls", async () => {
    const host = new MemoryHost();
    const { blobs } = tools(host);
    const provider = source();
    await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", ...SPENT });
    const record = JSON.parse((await host.kv.get(buildKey("gb")))!) as { sets: Array<{ id: string; ref?: string }> };
    record.sets[0]!.ref = `blob:${"0".repeat(64)}`;
    await host.kv.put(buildKey("gb"), JSON.stringify(record));

    let step;
    for (let call = 0; call < 6; call += 1) {
      step = await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", ...SPENT });
      if (step.state === "complete") break;
    }
    assert.equal(step?.state, "complete");
    assert.equal(provider.reads.filter((id) => id === "nointro-2024-04-20").length, 2, "the evicted set was read again");
  });

  it("keeps the parts another job wrote while this one was reading", async () => {
    const host = new MemoryHost();
    const { blobs } = tools(host);
    const provider = source();
    // First call: discovery and the first set.
    await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", ...SPENT });
    // Another job reads `redump-part` while this one reads it too: simulated by settling it in KV
    // from inside this call's read.
    const reading = provider.files.bind(provider);
    provider.files = async (identifier: string) => {
      const files = await reading(identifier);
      const record = JSON.parse((await host.kv.get(buildKey("gb")))!) as { sets: Array<{ id: string; ref?: string; archives?: number }> };
      for (const entry of record.sets) if (entry.id === "small-pack") Object.assign(entry, { ref: "", archives: 0 });
      await host.kv.put(buildKey("gb"), JSON.stringify(record));
      return files;
    };
    const step = await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", ...SPENT });
    // The other job's set was merged in rather than erased, so this call's set was the last one.
    assert.equal(step.state, "complete");
    assert.ok(!provider.reads.includes("small-pack"), "this job did not read the set the other one had");
  });

  it("starts over a build left for more than a day", async () => {
    const host = new MemoryHost();
    const { blobs } = tools(host);
    const provider = source();
    let clock = Date.parse("2026-11-01T00:00:00Z");
    await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", deadlineAt: 0, now: () => clock });
    clock += BUILD_STALE_MS + 1;
    await advanceSetIndex(host, "gb", { provider, blobs, label: "Game Boy", deadlineAt: 0, now: () => clock });
    assert.deepEqual(provider.reads, ["nointro-2024-04-20", "nointro-2024-04-20"], "the stale list was discovered again");
  });
});

describe("the lookup record", () => {
  it("does not read buckets written as a bare array, before the record carried a date: the index is built again", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    await indexer.build("gb", [{ identifier: "set", files: [{ name: "Atari 2600/Combat (USA).zip", size: 1 }] }]);
    const record = JSON.parse((await host.kv.get("collections:lookup:v1:gb"))!) as { refs: string[] };
    await host.kv.put("collections:lookup:v1:gb", JSON.stringify(record.refs));
    assert.equal(await indexer.readiness("gb"), "none");
    assert.equal(await indexer.lookup("gb", nameKey("Combat (USA)"), blobs), null);
    assert.equal(await indexer.builtAt("gb"), null, "so maintenance builds it");
  });

  it("answers the build date without reading the whole index", async () => {
    const host = new MemoryHost();
    const { indexer } = tools(host);
    const at = new Date("2026-11-10T00:00:00Z");
    await indexer.build("gb", [{ identifier: "set", files: [{ name: "Alpha (USA).zip", size: 1 }] }], { now: () => at });
    await host.kv.delete("collections:v1:gb");
    assert.equal(await indexer.builtAt("gb"), at.getTime());
  });

  it("reads an index built by an older set search as due for a rebuild", async () => {
    const host = new MemoryHost();
    const { indexer, blobs } = tools(host);
    await indexer.build("gb", [{ identifier: "set", files: [{ name: "Alpha (USA).zip", size: 1 }] }], { now: () => new Date("2026-11-21T00:00:00Z") });
    const record = JSON.parse((await host.kv.get("collections:lookup:v1:gb"))!) as Record<string, unknown>;
    delete record.query;
    await host.kv.put("collections:lookup:v1:gb", JSON.stringify(record));
    assert.equal(await indexer.builtAt("gb"), 0);
    assert.equal((await indexer.lookup("gb", nameKey("Alpha (USA)"), blobs))?.name, "Alpha (USA).zip", "it still answers until then");
  });
});

describe("a set search changed for one platform", () => {
  it("rebuilds that platform's index only", async () => {
    const { setQueryRevision } = await import("../src/providers/collections.ts");
    const host = new MemoryHost();
    const { indexer } = tools(host);
    for (const slug of ["64dd", "snes"]) {
      await indexer.build(slug, [{ identifier: "set", files: [{ name: "A (Japan).zip", size: 1 }] }]);
      const record = JSON.parse((await host.kv.get(`collections:lookup:v1:${slug}`))!) as Record<string, unknown>;
      record.query = 3;
      await host.kv.put(`collections:lookup:v1:${slug}`, JSON.stringify(record));
    }
    assert.ok(setQueryRevision("64dd") > 3);
    assert.equal(await indexer.builtAt("64dd"), 0, "due");
    assert.ok((await indexer.builtAt("snes"))! > 0, "not due");
  });
});

describe("a lookup across naming conventions", () => {
  // Measured 2026-11-23: the Game Boy Color index held 1,934 No-Intro archives and matched 805 of the
  // catalogue's 2,382 titles, because the key keeps tags such as `(En,Fr,De)` and `(Unl)`, which one
  // DAT version writes and another does not. TOSEC names (`Aploon (1984)(Takara)`) never matched at all.
  async function indexed(names: string[]) {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    await indexer.build("gbc", [{ identifier: "set", files: names.map((name, i) => ({ name, size: 100 + i })) }]);
    return { blobs, indexer };
  }

  it("keys a name by its title alone, whatever tags either convention writes", () => {
    assert.equal(looseKey("Warriors of Might and Magic (USA, Europe) (En,Fr,De).7z"), "warriors of might and magic");
    assert.equal(looseKey("Aploon (1984)(Takara).d88"), "aploon");
    assert.equal(looseKey("Sets/Tetris [!].zip"), "tetris");
  });

  it("finds a copy whose tags differ, when the exact key finds none", async () => {
    const { blobs, indexer } = await indexed(["Warriors of Might and Magic (USA, Europe) (En,Fr,De).7z", "Other (USA).7z"]);
    const names = ["Warriors of Might and Magic (USA)"];
    assert.equal(await indexer.lookup("gbc", nameKey("Warriors of Might and Magic (USA)"), blobs, names), null, "the exact key misses");
    const found = await indexer.lookupLoose("gbc", looseKey("Warriors of Might and Magic (USA)"), blobs, names);
    assert.equal(found?.name, "Warriors of Might and Magic (USA, Europe) (En,Fr,De).7z");
  });

  it("finds by title a name whose exact key is already its title", async () => {
    // `Tetris (USA)` keys as `tetris` both ways; the copy is `Tetris (World) (En,Ja)`, keyed `tetris en ja`.
    const { blobs, indexer } = await indexed(["Tetris (World) (En,Ja).7z"]);
    assert.equal(await indexer.lookup("gbc", nameKey("Tetris (USA)"), blobs, ["Tetris (USA)"]), null);
    assert.equal((await indexer.lookupLoose("gbc", looseKey("Tetris (USA)"), blobs, ["Tetris (USA)"]))?.name, "Tetris (World) (En,Ja).7z");
  });

  it("prefers the copy whose region and status agree, and leaves the bytes to the digest check", async () => {
    const { blobs, indexer } = await indexed(["Aploon (Japan) (Proto).zip", "Aploon (Japan).zip", "Aploon (Europe).zip"]);
    const found = await indexer.lookupLoose("gbc", looseKey("Aploon (1984)(Takara)(Japan).d88"), blobs, ["Aploon (1984)(Takara)(Japan)"]);
    assert.equal(found?.name, "Aploon (Japan).zip");
  });
});

describe("a platform's Software Library in its set index (ADR-0077)", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const LIBRARY = [
    ["Alpha_1985_Somebody", "Alpha (1985)(Somebody).d64", 174848, A],
    ["Bravo_1986_Other", "Bravo (1986)(Other).d64", 174848, B],
  ] as const;
  const library = (answer: () => Promise<Array<[string, string, number, string]> | null>) => ({ files: async () => await answer() });

  it("files each library file in the digest buckets under its own item", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const provider = source();
    const step = await advanceSetIndex(host, "c64", {
      provider,
      blobs,
      label: "Commodore 64",
      deadlineAt: Infinity,
      library: library(async () => LIBRARY.map((file) => [...file])),
    });
    assert.equal(step.state, "complete");
    assert.match(step.summary, /2 Software Library file\(s\)/);
    assert.ok(!provider.reads.some((id) => id.startsWith("softwarelibrary:")), "the library is not asked of archive.org");
    assert.deepEqual(await indexer.lookupDigest("c64", B, blobs), { identifier: "Bravo_1986_Other", name: "Bravo (1986)(Other).d64", size: 174848, sha1: B, published: "" });
  });

  it("prefers a set's own copy of the same file", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const sets = { "tosec-c64-2016": { date: "2016-11-11", files: [{ name: "Alpha (1985)(Somebody).d64", size: 174848, sha1: A }] } };
    await advanceSetIndex(host, "c64", { provider: source(sets), blobs, label: "Commodore 64", deadlineAt: Infinity, library: library(async () => LIBRARY.map((file) => [...file])) });
    assert.equal((await indexer.lookupDigest("c64", A, blobs))?.identifier, "tosec-c64-2016");
    assert.equal((await indexer.lookupDigest("c64", B, blobs))?.identifier, "Bravo_1986_Other");
  });

  it("finishes the index without the library when the build has none", async () => {
    const host = new MemoryHost();
    const { blobs, indexer } = tools(host);
    const step = await advanceSetIndex(host, "c64", {
      provider: source(),
      blobs,
      label: "Commodore 64",
      deadlineAt: Infinity,
      library: library(async () => {
        throw new Error("the built catalogue has no c64.library.json");
      }),
    });
    assert.equal(step.state, "complete");
    assert.equal(await indexer.readiness("c64"), "complete");
    assert.equal(await indexer.lookupDigest("c64", A, blobs), null);
  });

  it("reads no library for a platform without one", async () => {
    const host = new MemoryHost();
    let asked = 0;
    await advanceSetIndex(host, "gb", {
      provider: source(),
      ...tools(host),
      label: "Game Boy",
      deadlineAt: Infinity,
      library: library(async () => {
        asked += 1;
        return null;
      }),
    });
    assert.equal(asked, 0);
  });
});
