// Items of one ZIP per DAT across many machines, read as packs per platform (ADR-0108).
//
// What this file pins:
//
//   * a multi-system item's DAT ZIPs whose names begin with one of the platform's prefixes are each read
//     as a pack from their own directory, whatever the item's archive count; its other ZIPs, and every
//     ZIP on a platform it is not listed for, are not read;
//   * their loose members are held by CRC-32 and size (ADR-0100);
//   * a MAME software list's per-game ZIPs are found by the game's MAME short name (its own, then its
//     parent's), which no title matches, and only in the lists named for the platform;
//   * the short names ride in a game's hints on a platform with a software list, and a play's part reads them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CollectionIndexer, indexedArchive, setQueryRevision, type SetSource } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import { AMIGA_TOSEC_2025, DAT_PACKS, EF_TOSEC, SOFTWARE_LIST_ITEM, TOSEC_MAIN, type PackMember } from "../src/providers/packs.ts";
import type { SetFinder } from "../src/providers/roles.ts";
import { XISO_SETS } from "../src/sources/xiso.ts";
import { gameHints } from "../src/intake/items.ts";
import { heldInIndex } from "../src/testing/held.ts";
import { toPart } from "../src/routes/kinds.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

/** A fake archive.org whose search finds nothing, holding the items given with their files and ZIP directories. */
function source(items: Record<string, Array<{ name: string; size: number }>>, directories: Record<string, PackMember[]>): SetSource & { read: string[] } {
  const read: string[] = [];
  return {
    read,
    async sets() {
      throw new Error("the resumable build uses setIds");
    },
    async setIds() {
      return [];
    },
    async files(identifier: string) {
      const files = items[identifier];
      if (files === undefined) throw new Error(`no item ${identifier}`);
      return files;
    },
    async members() {
      throw new Error("a DAT ZIP is read from its directory, not archive.org's listing");
    },
    async directory(identifier: string, archive: string) {
      read.push(`${identifier}/${archive}`);
      return directories[archive] ?? [];
    },
  };
}

async function build(slug: string, provider: SetSource, curated?: SetFinder) {
  const host = new MemoryHost();
  const blobs = new BlobStore(host, LIBRARY_KEY);
  for (let call = 0; call < 50; call += 1) {
    const step = await advanceSetIndex(host, slug, { provider, blobs, label: slug, ...(curated ? { curated } : {}), deadlineAt: Number.POSITIVE_INFINITY });
    if (step.state === "complete") return { host, blobs, indexer: new CollectionIndexer(host.kv, { blobs }) };
    assert.notEqual(step.state, "failed", step.summary);
  }
  throw new Error("the build did not finish");
}

function game(title: string, part: { rom: string; crc32: string; size: number }, names: { setName?: string; cloneOf?: string } = {}): StoredGame {
  return { title, parts: [{ ...part, sha1: "" }], ...names } as unknown as StoredGame;
}

describe("a multi-system item of one ZIP per DAT", () => {
  it("reads its ZIPs' directories together, and alone one the batch could not read", async () => {
    const item = DAT_PACKS.c64![0]!;
    const zips = Array.from({ length: 30 }, (_, n) => `${item.zips[0]}Games - Part ${n}.zip`);
    const provider = source(
      { [item.id]: zips.map((name) => ({ name, size: 5_000 })) },
      Object.fromEntries(zips.map((name, n) => [name, [{ name: `Game ${n}.d64`, size: 1_000 + n, crc32: n.toString(16).padStart(8, "0") }]])),
    );
    const one = provider.directory!.bind(provider);
    const batches: number[] = [];
    provider.directories = async (identifier, archives) => {
      batches.push(archives.length);
      const answers = await Promise.all(archives.map((archive) => (archive === zips[3] ? null : one(identifier, archive))));
      provider.read.length = 0;
      return answers;
    };
    const { indexer, blobs } = await build("c64", provider);
    assert.deepEqual(batches, [12, 12, 6]);
    for (const n of [0, 3, 29]) assert.equal((await indexer.lookupPacked("c64", n.toString(16).padStart(8, "0"), 1_000 + n, blobs))?.name, `${zips[n]}/Game ${n}.d64`);
  });

  it("starts no batch it has no time for, and keeps what a batch read past one it could not", async () => {
    const item = DAT_PACKS.c64![0]!;
    const zips = Array.from({ length: 30 }, (_, n) => `${item.zips[0]}Games - Part ${n}.zip`);
    const provider = source({ [item.id]: zips.map((name) => ({ name, size: 5_000 })) }, {});
    let clock = 0;
    const ends: number[] = [];
    provider.directories = async (_identifier, archives) => {
      clock += 9_900;
      ends.push(clock);
      return archives.map((archive) => (archive === zips[3] ? null : [{ name: `${archive}.d64`, size: 1_000, crc32: "0000abcd" }]));
    };
    const host = new MemoryHost();
    const step = await advanceSetIndex(host, "c64", { provider, blobs: new BlobStore(host, LIBRARY_KEY), label: "c64", deadlineAt: 15_000, now: () => clock });
    assert.equal(step.state, "partial");
    assert.deepEqual(ends, [9_900], "a second batch would have ended at 19.8 s of 15");
    assert.match(step.summary, /11 of 30/, "the eleven it read, without the one it could not");
  });

  const c64 = DAT_PACKS.c64?.find((pack) => pack.id !== SOFTWARE_LIST_ITEM);
  it("is listed for C64, every DAT of it (ADR-0109)", () => {
    assert.ok(c64 !== undefined);
    assert.deepEqual(c64.zips, ["Commodore C64 - "]);
  });

  it("reads the platform's DAT ZIPs as packs, each from its directory, and holds their loose members by CRC-32", async () => {
    const id = c64!.id;
    const games = `${c64!.zips[0]}Games - Adventure - [D64] (TOSEC-v2024-04-12).zip`;
    const demos = "Commodore C64 - Demos - [D64] (TOSEC-v2024-04-12).zip";
    const other = "Atari ST - Games - [STX] (TOSEC-v2024-01-01).zip";
    const files = [
      { name: games, size: 1_161_005_814 },
      { name: demos, size: 5_000_000 },
      { name: other, size: 7_000_000 },
      { name: `${c64!.zips[0]}Games - Adventure - [D64] (TOSEC-v2024-04-12).7z`, size: 900 },
      ...Array.from({ length: 40 }, (_, i) => ({ name: `Some Machine - Games - [BIN] ${i}.zip`, size: 100 })),
    ];
    const member = "Zork I (1982)(Infocom)/Zork I (1982)(Infocom).d64";
    const provider = source({ [id]: files }, { [games]: [{ name: member, size: 174_848, crc32: "1234abcd" }] });
    const { indexer, blobs, host } = await build("c64", provider);
    assert.deepEqual(provider.read.sort(), [`${id}/${demos}`, `${id}/${games}`], "only the platform's DAT ZIPs, never the 7z");

    const found = await indexer.lookupPacked("c64", "1234abcd", 174_848, blobs);
    assert.equal(found?.identifier, id);
    assert.equal(found?.name, `${games}/${member}`);
    assert.equal(await heldInIndex(host, "c64", game("Zork I (1982)(Infocom)", { rom: "Zork I (1982)(Infocom).d64", crc32: "1234abcd", size: 174_848 })), true);
  });

  it("reads the public backup before TOSEC 2025, and TOSEC 2025 only with an archive.org account", async () => {
    const packs = DAT_PACKS.c64!;
    assert.equal(packs[0]?.id, EF_TOSEC, "the public item first, so a member both hold is served from it");
    assert.ok(packs.some((pack) => pack.id === TOSEC_MAIN && pack.account === true));
    const zip = `Commodore/C64/Games/Commodore C64 - Games - Adventure - [D64] (TOSEC-v2025-03-01).zip`;
    const provider = source({ [EF_TOSEC]: [], [TOSEC_MAIN]: [{ name: zip, size: 10 }] }, {});
    const { indexer } = await build("c64", provider);
    assert.deepEqual(provider.read, [], "no account: the signed-in users' item is not read");
    const builtAt = await indexer.builtAt("c64");
    assert.equal(await indexer.agedFrom("c64", async () => false), builtAt);
    assert.equal(await indexer.agedFrom("c64", async () => true), 0, "an account since: due at once");
  });

  it("is due again in a day when the search did not answer", async () => {
    const provider = source({ [XISO_SETS.xbox![0]!]: [{ name: "Example (USA).zip", size: 10 }] }, {});
    const seeded = { setsFor: async () => [{ id: XISO_SETS.xbox![0]! }] } as never;
    const { indexer } = await build("xbox", { ...provider, setIds: async () => Promise.reject(new Error("HTTP 503")) }, seeded);
    assert.equal((await indexer.builtAt("xbox"))! - (await indexer.agedFrom("xbox", async () => true))!, 6 * 24 * 60 * 60 * 1000);
  });

  it("is not read on a platform it is not listed for", async () => {
    const provider = source({ [c64!.id]: [{ name: `${c64!.zips[0]}Arcade - [D64] (x).zip`, size: 10 }] }, {});
    await build("gb", provider);
    assert.deepEqual(provider.read, []);
  });

  it("lists TOSEC's 2025 Amiga update pack as public DAT ZIPs and bumps amiga's search revision", async () => {
    const amiga = DAT_PACKS.amiga;
    assert.deepEqual(amiga, [{ id: AMIGA_TOSEC_2025, zips: ["Commodore Amiga - "] }]);
    assert.equal(AMIGA_TOSEC_2025, "tosec-2025-03-13-update-pack-commodore-amiga");
    assert.equal(setQueryRevision("amiga"), 16);

    const games = "Commodore Amiga - Games - [ADF] (TOSEC-v2025-01-30_CM).zip";
    const other = "Atari ST - Games - [STX] (TOSEC-v2025-01-01).zip";
    const member = "Amegas (1987)(Pandora).zip";
    const provider = source(
      {
        [AMIGA_TOSEC_2025]: [
          { name: games, size: 246_760_677 },
          { name: other, size: 1_000 },
          { name: "Commodore Amiga - Games - [ADF] (TOSEC-v2025-01-30_CM).7z", size: 900 },
        ],
      },
      { [games]: [{ name: member, size: 247_756, crc32: "aabbccdd" }] },
    );
    const { host } = await build("amiga", provider);
    assert.deepEqual(provider.read, [`${AMIGA_TOSEC_2025}/${games}`], "only matching Amiga DAT ZIPs, never the 7z");
    assert.equal(await heldInIndex(host, "amiga", game("Amegas (1987)(Pandora)", { rom: "Amegas (1987)(Pandora).adf", crc32: "11111111", size: 901_120 })), true);
  });
});

describe("a MAME software list", () => {
  const msx = DAT_PACKS.msx?.find((pack) => pack.id === SOFTWARE_LIST_ITEM);
  const PART = { rom: "animal land (japan).rom", crc32: "15a0f98a", size: 131_072 };

  async function msxIndex() {
    const lists = [
      { name: "msx1_cart.zip", size: 31_920_926 },
      { name: "nes.zip", size: 90_000_000 },
    ];
    const directories = {
      "msx1_cart.zip": [
        { name: "msx1_cart/animllnd.zip", size: 54_804, crc32: "0343bd53" },
        { name: "msx1_cart/albatros.zip", size: 40_000, crc32: "11111111" },
      ],
      "nes.zip": [{ name: "nes/animllnd.zip", size: 1_000, crc32: "22222222" }],
    };
    const provider = source({ [SOFTWARE_LIST_ITEM]: lists }, directories);
    return { provider, ...(await build("msx", provider)) };
  }

  it("is read for MSX, only its own lists", async () => {
    assert.ok(msx?.zips.includes("msx1_cart.zip"));
    const { provider } = await msxIndex();
    assert.deepEqual(provider.read, [`${SOFTWARE_LIST_ITEM}/msx1_cart.zip`]);
  });

  it("finds a game's per-game ZIP by its MAME short name, or its parent's, where no title matches", async () => {
    const { host } = await msxIndex();
    assert.equal(await heldInIndex(host, "msx", game("Animal Land (Japan)", PART)), false, "no title names it");
    assert.equal(await heldInIndex(host, "msx", game("Animal Land (Japan)", PART, { setName: "animllnd" })), true);
    assert.equal(await heldInIndex(host, "msx", game("Albatross (Japan, alt)", PART, { setName: "albatrosa", cloneOf: "albatros" })), true, "a clone in its parent's ZIP");
    assert.equal(await heldInIndex(host, "msx", game("Nothing (Japan)", PART, { setName: "nothing" })), false);

    const found = await indexedArchive(host, "msx", "Animal Land (Japan)", PART.rom, () => true, false, null, ["animllnd"]);
    assert.ok(found !== null && found !== "out-of-time");
    assert.equal(found.identifier, SOFTWARE_LIST_ITEM);
    assert.equal(found.name, "msx1_cart.zip/msx1_cart/animllnd.zip");
  });

  it("puts the short names in a game's hints on a platform with a software list, and a play's part reads them", () => {
    const stored = { title: "Albatross (Japan, alt)", setName: "albatrosa", cloneOf: "albatros", parts: [{ rom: "a.rom", sha1: "", crc32: "1", size: 1 }] } as unknown as StoredGame;
    const hints = gameHints("msx", stored) as { parts: Array<{ sets?: string[] }> };
    assert.deepEqual(hints.parts[0]?.sets, ["albatrosa", "albatros"]);
    assert.deepEqual(toPart(hints.parts[0]).sets, ["albatrosa", "albatros"]);
    const elsewhere = gameHints("arcade", { ...stored, parts: stored.parts } as StoredGame) as { parts: Array<{ sets?: string[] }> };
    assert.equal(elsewhere.parts[0]?.sets, undefined, "not on a platform without a software list");
  });
});
