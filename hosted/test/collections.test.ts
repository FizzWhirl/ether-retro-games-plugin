// The collection index: name lookup, storage, and the platform trap.
//
// The trap is the reason this file leads with query tests. `title:("Game Boy")` matches
// the *Game Boy Advance* set, which offers 3,555 `.zip` files where the Game Boy sets
// offer 4. A set query without the sibling exclusion therefore succeeds while
// describing the wrong console entirely — and an index built from it would look
// healthy and serve nothing.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { verifyInArchive } from "../src/sources/verify.ts";
import {
  CollectionIndexer,
  clearParsedBuckets,
  archiveUrl,
  collectionKey,
  dumpTags,
  indexedArchive,
  nameKey,
  nameScore,
  setQueryRevision,
  SET_QUERY_REVISION,
  setDate,
} from "../src/providers/collections.ts";
import { setQuery, siblingNames } from "../src/providers/archiveorg.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { offered, placesOf } from "../src/intake/offered.ts";

const ROM = utf8Encode("the catalogued bytes");

describe("the set query", () => {
  it("excludes sibling platforms, because the label is not a unique key", () => {
    const query = setQuery("Game Boy");
    // Without these, the Game Boy Advance set answers and the index describes the wrong
    // console: 3,555 archives of the wrong platform instead of 4 of the right one.
    assert.match(query, /-title:\("Game Boy Advance"\)/);
    assert.match(query, /-title:\("Game Boy Color"\)/);
    assert.match(query, /-title:\("GBA"\)/);
  });

  it("does not exclude Game Boy Color from its own search", () => {
    // Measured 2026-11-23: the Game Boy rule matched "Game Boy Color" too, so its query excluded
    // `title:("Game Boy Color")` and found 1 archive where IA has a Game Boy Color item's 1,929.
    assert.deepEqual(siblingNames("Game Boy Color"), ["Game Boy Advance", "GBA"]);
    assert.doesNotMatch(setQuery("Game Boy Color"), /-title:\("Game Boy Color"\)/);
  });

  it("asks for the other titles a platform's sets go by, and the archivists that upload them", () => {
    // `[No-Intro] Magnavox - Odyssey2`, and `Watara - Supervision` from Central Arquivista.
    const odyssey = setQuery("Magnavox Odyssey 2 / Videopac");
    assert.match(odyssey, /title:\("Magnavox Odyssey 2 \/ Videopac" OR "Odyssey2" OR "Odyssey 2"\)/);
    assert.match(setQuery("Watara Supervision"), /identifier:\(\*Arquivista\*\)/);
    assert.match(setQuery("Watara Supervision"), /title:\("Watara Supervision"\)/);
  });

  it("finds the 64DD sets, which spell it `64 DD` or carry no No-Intro marker", () => {
    // Measured 2026-11-23: `nintendo-64-dd-romset` and `64dd-betas-protos-and-demos` hold the 64DD
    // games one zip each under No-Intro names, and neither title says No-Intro; the 64DD index was empty.
    const query = setQuery("Nintendo 64DD");
    assert.match(query, /"64 DD"/);
    assert.doesNotMatch(query, /-title:\("64DD"\)/, "not excluded from its own search");
    assert.match(query, /identifier:\(nintendo-64-dd-romset\)/);
    assert.match(query, /identifier:\(64dd-betas-protos-and-demos\)/);
    assert.doesNotMatch(setQuery("Nintendo 64"), /nintendo-64-dd-romset/, "only the platform that names them");
  });

  it("finds the Game & Watch .mgw set, titled `Game and Watch` with no authority's name", () => {
    // Measured 2026-11-26: `game-and-watch-mgw` holds one zip per game of libretro's Handheld
    // Electronic Game DAT, each .mgw matching the DAT's SHA-1; the Game & Watch index was empty.
    const query = setQuery("Game & Watch");
    assert.match(query, /"Game and Watch"/);
    assert.match(query, /identifier:\(game-and-watch-mgw\)/);
    assert.doesNotMatch(setQuery("Nintendo 64DD"), /game-and-watch-mgw/, "only the platform that names it");
  });

  it("asks for a named set by identifier alone, whatever its title and mediatype", () => {
    // Measured 2026-12-18: the complete Videopac pack is filed as `data`, and `NES/FDS TOSEC Collection`
    // does not say `Nintendo Entertainment System`; both are read only for members on the catalogue's checksum.
    assert.match(setQuery("Videopac G7400"), /\) OR identifier:\(magnavox-odyssey-2-philips-[^)]*-games-complete\)$/);
    assert.match(setQuery("Nintendo Entertainment System"), /^\(mediatype:software AND .*\) OR identifier:\(NESFDSTosec\)$/);
  });

  it("asks for the two Videopac+ sets that hold all 32 G7400 games, and rebuilds that index", () => {
    // Measured 2026-12-19: the complete Videopac pack holds 17 of the 32 under a name the lookup finds.
    // A No-Intro-named upload (one zip of per-game zips) and TOSEC's Videopac+ pack each hold all 32 on
    // No-Intro's CRC-32; neither is titled the way the search asks.
    const query = setQuery("Videopac G7400");
    assert.match(query, /identifier:\(philips-videopac_202103\)/);
    assert.match(query, /identifier:\(Philips_Videopac_Plus_TOSEC_2012_04_23\)/);
    assert.ok(setQueryRevision("videopac-g7400") >= 11, "the G7400 index is rebuilt to read them");
  });

  it("asks for the two items whose loose files are Videopac carts by MAME's SHA-1, and rebuilds that index", () => {
    // Measured 2026-12-19, of about 800 Videopac and Odyssey 2 items: only these publish the SHA-1 of a
    // cart MAME's list alone holds (`vp_48.bin`, Backgammon; Amok in a per-file set).
    const query = setQuery("Videopac");
    assert.match(query, /identifier:\(vp_48\)/);
    assert.match(query, /identifier:\(gamelist_20200803\)/);
    assert.doesNotMatch(setQuery("Videopac G7400"), /vp_48/);
    assert.ok(setQueryRevision("videopac") > SET_QUERY_REVISION, "the Videopac index is rebuilt to read them");
  });

  it("does not exclude a name that is the platform itself", () => {
    // "Game Boy Advance" has no siblings to remove, and excluding its own name would
    // return nothing at all.
    assert.deepEqual(siblingNames("Game Boy Advance"), []);
    assert.doesNotMatch(setQuery("Game Boy Advance"), /-title:\("Game Boy Advance"\)/);
  });

  it("knows the other consoles' siblings", () => {
    assert.ok(siblingNames("Super Nintendo").includes("Super Famicom"));
    assert.ok(siblingNames("Nintendo Entertainment System").includes("Famicom"));
    assert.ok(siblingNames("Mega Drive / Genesis").includes("Master System"));
    assert.deepEqual(siblingNames("Nintendo 64"), ["64DD"]);
  });

  it("excludes every listed platform whose name extends this one", () => {
    // Measured: about 60 of the PlayStation query's 100 rows were PlayStation 2, 3, Portable or
    // Vita sets, so the PS1 index read twelve PS3 Redump parts.
    const query = setQuery("PlayStation");
    for (const sibling of ["PlayStation 2", "PlayStation 3", "PlayStation Portable", "PlayStation Vita"]) {
      assert.match(query, new RegExp(`-title:\\("${sibling}"\\)`));
    }
    assert.deepEqual(siblingNames("Wii"), ["Wii U"]);
    assert.deepEqual(siblingNames("WonderSwan"), ["WonderSwan Color"]);
    assert.deepEqual(siblingNames("Neo Geo Pocket"), ["Neo Geo Pocket Color"]);
  });

  it("does not exclude a maker's name for the same machine, or the platform itself", () => {
    // "Microsoft Xbox" is the Xbox; excluding it would empty the search.
    assert.deepEqual(siblingNames("Microsoft Xbox"), ["Xbox 360", "Xbox One", "Xbox Series"]);
    // "Magnavox Odyssey 2 / Videopac" names the Videopac too.
    assert.ok(!siblingNames("Videopac").some((name) => name.includes("Odyssey")));
    assert.deepEqual(siblingNames("PlayStation 2"), []);
    assert.deepEqual(siblingNames("Wii U"), []);
  });

  it("searches the two authoritative collections and no others", () => {
    const query = setQuery("Super Nintendo");
    assert.match(query, /title:\(No-Intro\)/);
    assert.match(query, /collection:\(softwarecapsules_consoles\)/);
    assert.match(query, /collection:\(redump\)/);
  });
});

describe("the name key", () => {
  it("strips region and revision so a set and a DAT agree", () => {
    assert.equal(nameKey("Tetris (World) (Rev 1)"), nameKey("Tetris (World).zip"));
  });

  it("strips a dump tag in square brackets", () => {
    assert.equal(nameKey("Tetris (World) [h2C].zip"), nameKey("Tetris (World)"));
  });

  it("keeps distinct titles distinct", () => {
    assert.notEqual(nameKey("Tetris"), nameKey("Tetris 2"));
  });
});

describe("building an index", () => {
  const sets = [
    {
      identifier: "example_sms_No-Intro_2024",
      files: [
        { name: "20 em 1 (Brazil).zip", size: 61368 },
        { name: "Aerial Assault (World).zip", size: 102400 },
        // The format the host cannot open — counted, never listed.
        { name: "Wonder Boy (World).7z", size: 4096 },
        { name: "Rare Pack (World).rar", size: 8192 },
        // Metadata, ignored entirely.
        { name: "example_sms_No-Intro_2024_files.xml", size: 512 },
        // A disc-sized archive. **Listed, not dropped** — see the class note: 95% of
        // `redump.example_3do`'s 532 files are over 32 MiB, and dropping them left the 3DO
        // index matching 0 of its 5 catalogue games.
        { name: "Everything (World).zip", size: 500 * 1024 * 1024 },
        // No published size: cannot be ranged or verified, so it is not a promise we can keep.
        { name: "Unsized (World).zip", size: null },
      ],
    },
  ];

  it("indexes the readable per-game archives and counts the rest", async () => {
    const host = new MemoryHost();
    const index = await new CollectionIndexer(host.kv).build("sms", sets);

    assert.deepEqual(
      index.archives.map((archive) => archive.name).sort(),
      [
        "20 em 1 (Brazil).zip",
        "Aerial Assault (World).zip",
        "Everything (World).zip",
        "Rare Pack (World).rar",
        "Wonder Boy (World).7z",
      ],
    );
    // The census is the useful part: it says why a platform is not covered. Nothing is skipped
    // here any more, because v0.3.12 reads 7z and RAR.
    assert.deepEqual(index.skipped, { zip: 0, sevenZip: 0, rar: 0, other: 0 });
    assert.deepEqual(index.sets, ["example_sms_No-Intro_2024"]);
  });

  it("round-trips through KV", async () => {
    const host = new MemoryHost();
    const built = await new CollectionIndexer(host.kv).build("sms", sets);
    const loaded = await new CollectionIndexer(host.kv).load("sms");
    assert.ok(loaded);
    assert.deepEqual(loaded.archives, built.archives);
    assert.deepEqual(loaded.skipped, built.skipped);
    assert.equal(await host.kv.get(collectionKey("sms")), JSON.stringify(built));
  });

  it("keeps the payload in the blob cache and only a reference in KV", async () => {
    // Measured on a real install: 41 inline indexes were 9.07 MiB of a 50 MiB KV, and the job
    // that rebuilds them was dying with `plugins: storage quota exceeded`. The reference must be
    // a `blob:` pointer, not the JSON, or the move has not happened.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "collection-test");
    const built = await new CollectionIndexer(host.kv, { blobs }).build("sms", sets);

    const stored = await host.kv.get(collectionKey("sms"));
    assert.ok(stored);
    assert.match(stored, /^blob:[0-9a-f]{64}$/, `KV must hold a reference, got ${stored?.slice(0, 40)}`);
    assert.ok((stored?.length ?? 0) < 80, "a reference is tens of bytes, not kilobytes");

    const loaded = await new CollectionIndexer(host.kv, { blobs }).load("sms");
    assert.ok(loaded);
    assert.deepEqual(loaded.archives, built.archives);
    assert.deepEqual(loaded.skipped, built.skipped);
  });

  it("reads an index stored inline, as an indexer without a blob store writes it", async () => {
    const host = new MemoryHost();
    const written = await new CollectionIndexer(host.kv).build("sms", sets);
    assert.ok((await host.kv.get(collectionKey("sms")))?.startsWith("{"));

    const loaded = await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, "collection-test") }).load("sms");
    assert.ok(loaded, "the inline form must still load once a blob store is in the picture");
    assert.deepEqual(loaded.archives, written.archives);
  });

  it("treats a reference with no readable blob as absent, so search still happens", async () => {
    const host = new MemoryHost();
    await host.kv.put(collectionKey("sms"), `blob:${"0".repeat(64)}`);
    assert.equal(await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, "collection-test") }).load("sms"), null);
  });

  it("bounds the listing only when the caller asks for a bound", async () => {
    const host = new MemoryHost();
    const index = await new CollectionIndexer(host.kv, { maxBytes: 1024 * 1024 }).build("sms", sets);
    assert.ok(!index.archives.some((archive) => archive.name === "Everything (World).zip"));
    assert.ok(index.archives.some((archive) => archive.name === "Aerial Assault (World).zip"));
  });

  it("treats a corrupt index as absent, so search still happens", async () => {
    const host = new MemoryHost();
    await host.kv.put(collectionKey("sms"), "{not json");
    assert.equal(await new CollectionIndexer(host.kv).load("sms"), null);
  });

  it("reports which platforms have an index", async () => {
    const host = new MemoryHost();
    const indexer = new CollectionIndexer(host.kv);
    await indexer.build("sms", sets);
    await indexer.build("gb", []);
    assert.deepEqual(await indexer.platforms(), ["gb", "sms"]);
  });
});

describe("looking an archive up", () => {
  const sets = [
    {
      identifier: "set-1",
      files: [{ name: "Tetris (World) (Rev 1).zip", size: 65536 }],
    },
  ];

  async function index() {
    const host = new MemoryHost();
    const indexer = new CollectionIndexer(host.kv);
    return { host, indexer, built: await indexer.build("gb", sets) };
  }

  it("finds a set archive from a catalogue title that spells it differently", async () => {
    const { indexer, built } = await index();
    const found = indexer.find(built, "Tetris (World)", "tetris.gb");
    assert.equal(found.length, 1);
    assert.equal(found[0]?.name, "Tetris (World) (Rev 1).zip");
  });

  it("falls back to containment when the exact key misses", async () => {
    const { indexer, built } = await index();
    // A set that adds a qualifier the catalogue does not carry.
    const found = indexer.find(built, "Tetris");
    assert.equal(found.length, 1);
  });

  it("returns nothing for a game the index does not hold", async () => {
    const { indexer, built } = await index();
    assert.deepEqual(indexer.find(built, "Sonic the Hedgehog"), []);
  });

  it("builds a download URL that survives spaces in the name", () => {
    assert.equal(
      archiveUrl({ identifier: "set-1", name: "Tetris (World).zip", size: 1, key: "tetris", published: "" }),
      "https://archive.org/download/set-1/Tetris%20(World).zip",
    );
  });
});

describe("newest build wins", () => {
  const file = { name: "Tetris (World).zip", size: 65536 };

  it("reads a date embedded in the identifier, which names the authority's build", () => {
    // The preference that matters: the identifier date is when the set was *built*, while
    // publicdate is when it happened to be uploaded.
    assert.equal(setDate("example_snes_no-intro_2024-04-20", "2025-05-08T00:00:00Z"), "2024-04-20");
    assert.equal(setDate("nointro-gb-example-20260731", null), "2026-07-31");
  });

  it("falls back to publicdate when the identifier carries no date", () => {
    assert.equal(setDate("no-intro_snes_example", "2024-12-23T02:17:53Z"), "2024-12-23");
    assert.equal(setDate("no-intro_snes_example", null), "");
  });

  it("ignores a year that cannot be a build date", () => {
    // A version fragment is not a publication date.
    assert.equal(setDate("set-v1.18000101", null), "");
  });

  it("orders a republished game newest first", async () => {
    const host = new MemoryHost();
    const index = await new CollectionIndexer(host.kv).build("snes", [
      { identifier: "old_set_2023-01-01", files: [file] },
      { identifier: "new_set_2026-07-14", files: [file] },
      { identifier: "undated_set", files: [file] },
    ]);

    assert.deepEqual(index.sets, ["new_set_2026-07-14", "old_set_2023-01-01", "undated_set"]);
    // The lookup returns the freshest copy, so a stale dump is not the one served.
    assert.equal(index.archives[0]?.published, "2026-07-14");
    assert.equal(index.archives[0]?.identifier, "new_set_2026-07-14");
  });

  it("reads the newest set from a search result's publicdate when identifiers are undated", async () => {
    const host = new MemoryHost();
    const index = await new CollectionIndexer(host.kv).build("snes", [
      { identifier: "set_a", files: [file], publicDate: "2024-12-23T02:17:53Z" },
      { identifier: "set_b", files: [file], publicDate: "2026-07-14T20:48:22Z" },
    ]);
    assert.equal(index.archives[0]?.identifier, "set_b");
  });
});

describe("an indexed archive verifies before it is served", () => {
  it("serves the member whose crc32 and size match, whatever the archive is called", async () => {
    const zip = zipBuild([{ name: "tetris.gb", data: ROM }]);
    const url = "https://archive.org/download/set-1/Unrelated Name (World).zip";
    const host = new MemoryHost({ network: { [url]: { bytes: zip } } });
    const blobs = new BlobStore(host, LIBRARY_KEY);

    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: crc32(ROM), size: ROM.length }, url, {
      name: "Unrelated Name (World).zip",
    });

    // A name collision in the index costs a download; it never serves a wrong file.
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.equal(verdict.member, "tetris.gb");
      // The member's own blob, so the archive's format stops mattering — see
      // `verifyInArchive`'s note on 7z/RAR and `kindstream`'s ZIP-only `ExtractMember`.
      assert.equal(verdict.source.pattern, "download");
    }
  });

  it("refuses an indexed archive that does not hold the record", async () => {
    const zip = zipBuild([{ name: "other.gb", data: utf8Encode("not ours") }]);
    const url = "https://archive.org/download/set-1/Tetris (World).zip";
    const host = new MemoryHost({ network: { [url]: { bytes: zip } } });
    const blobs = new BlobStore(host, LIBRARY_KEY);

    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: crc32(ROM), size: ROM.length }, url, {
      name: "Tetris (World).zip",
    });
    assert.equal(verdict.ok, false);
  });
});

describe("choosing between equally-named archives", () => {
  // `nameKey` drops the region tag along with every other qualifier, so `(USA)`,
  // `(Europe)` and `(Japan)` all collapse to one key. A plain filter therefore answered
  // `Street Fighter II Turbo (USA)` with the Europe file and `Yoshi's Island (USA)` with
  // a Japan Beta — measured on 8 of 20 SNES titles. Verification then rejects the member
  // and the resolve fails while the correct file was already indexed, so the choice has
  // to be ranked rather than taken in file order.
  const wanted = ["Super Metroid (Japan, USA)"];

  it("reads both kinds of tag, because a translation is bracketed", () => {
    assert.deepEqual(dumpTags("Tetris (World) (Rev 1).zip"), ["world", "rev 1"]);
    assert.deepEqual(dumpTags("Tetris (World) [T-Pt by someone].zip"), ["world", "t-pt by someone"]);
  });

  it("prefers the region the catalogue named", () => {
    const usa = nameScore(["Street Fighter II Turbo (USA)"], "Street Fighter II Turbo (USA).zip");
    const europe = nameScore(["Street Fighter II Turbo (USA)"], "Street Fighter II Turbo (Europe).zip");
    assert.ok(usa > europe, "the USA file must outrank the Europe one");
  });

  it("splits a shared region tag instead of ignoring it", () => {
    // `(Japan, USA)` left whole matched no region at all, which skipped region scoring
    // and returned the `(Europe)` file.
    const shared = nameScore(wanted, "Super Metroid (Japan, USA) (En,Ja).zip");
    const europe = nameScore(wanted, "Super Metroid (Europe) (En,Fr,De).zip");
    assert.ok(shared > europe);
  });

  it("prefers a finished dump to a beta of the same game", () => {
    const retail = nameScore(["Yoshi's Island (USA)"], "Super Mario World 2 - Yoshi's Island (USA) (Rev 1).zip");
    const beta = nameScore(["Yoshi's Island (USA)"], "Super Mario - Yoshi Island (Japan) (Beta) (1995-07-10).zip");
    assert.ok(retail > beta);
  });

  it("prefers the variant whose words the catalogue names, when two share a title", () => {
    // Measured 2026-11-26 on `game-and-watch-mgw`: each zip adds the maker, and two Chicky Woggy
    // handhelds share the loose key. The Tini-Arcade zip was served for the Arcade Time & Fun entry.
    const wantArcade = ["Chicky Woggy (Arcade Time _ Fun).mgw"];
    assert.ok(
      nameScore(wantArcade, "Game and Watch/Chicky Woggy (VTech, Arcade Time & Fun).zip") >
        nameScore(wantArcade, "Game and Watch/Chicky Woggy (VTech, Electronic Tini-Arcade).zip"),
    );
    // An entry with no tags is the variant that adds the least: the DAT's `Donkey Kong Jr..mgw` is Coleco's.
    const wantBare = ["Donkey Kong Jr..mgw"];
    const coleco = nameScore(wantBare, "Game and Watch/Donkey Kong Jr. (Coleco).zip");
    for (const other of ["Game and Watch/Donkey Kong Jr. (Nintendo, Panorama Screen).zip", "Game and Watch/Donkey Kong Jr. (Nintendo, Table Top).zip"]) {
      assert.ok(coleco > nameScore(wantBare, other), `Coleco's must outrank ${other}`);
    }
  });

  it("prefers the cartridge dump to a re-release or a fan translation", () => {
    // Both tied with the original on region alone, so file order decided and a Virtual
    // Console copy was served.
    const original = nameScore(wanted, "Super Metroid (Japan, USA) (En,Ja).zip");
    for (const derived of [
      "Super Metroid (Japan) (En,Ja) (Virtual Console, Switch Online).zip",
      "Super Metroid (USA, Europe) (En,Ja) (Virtual Console, Classic Mini, Switch Online).zip",
      "Super Metroid (Japan, USA) (En,Ja) [T-Pt by denim & spyblack v1.0].zip",
    ]) {
      assert.ok(original > nameScore(wanted, derived), `the original must outrank ${derived}`);
    }
  });

  it("returns the best candidate first, so a caller taking [0] gets the right file", async () => {
    const host = new MemoryHost();
    const indexer = new CollectionIndexer(host.kv);
    const index = await indexer.build("snes", [
      {
        identifier: "snes_set",
        files: [
          { name: "Super Metroid (Europe) (En,Fr,De).zip", size: 1024 },
          { name: "Super Metroid (Japan) (En,Ja) (Virtual Console, Switch Online).zip", size: 1024 },
          { name: "Super Metroid (Japan, USA) (En,Ja).zip", size: 1024 },
        ],
      },
    ]);

    const [first] = indexer.find(index, "Super Metroid (Japan, USA)");
    assert.equal(first?.name, "Super Metroid (Japan, USA) (En,Ja).zip");
  });

  it("keeps every set, because older ones hold titles the newest lacks", async () => {
    // Measured on the real SNES sets: the newest build holds 3,168 titles while all four
    // together hold 7,647. Newest-first is a tie-break, never a filter.
    const host = new MemoryHost();
    const indexer = new CollectionIndexer(host.kv);
    const index = await indexer.build("snes", [
      { identifier: "set_2026-04-02", files: [{ name: "Common Game (USA).zip", size: 512 }] },
      { identifier: "set_2024-12-23", files: [{ name: "Only In The Old Set (USA).zip", size: 512 }] },
    ]);

    const [common] = indexer.find(index, "Common Game (USA)");
    assert.equal(common?.identifier, "set_2026-04-02", "a duplicate resolves to the newest build");
    assert.equal(indexer.find(index, "Only In The Old Set (USA)")[0]?.identifier, "set_2024-12-23");
  });
});

describe("the skipped census", () => {
  it("indexes every format the host can open, and counts the rest", async () => {
    // Measured 2026-11-16 across three real sets (7,318 archive files): zip 5,421, 7z 1,892,
    // rar 5, and zero tar or gzip. Until Ether v0.3.12 only the zip was readable, so 26% of a
    // real set was indexed-but-dropped; v0.3.12 added 7z and RAR (#502) and the host sniffs the
    // signature, so all three are now indexed.
    //
    // A format that is still unreadable must stay **visible** — a silently smaller index looks
    // like a source that simply has fewer games.
    const host = new MemoryHost();
    const index = await new CollectionIndexer(host.kv).build("gb", [
      {
        identifier: "set",
        files: [
          { name: "Good (World).zip", size: 1024 },
          { name: "Old (World).7z", size: 1024 },
          { name: "Packed (World).rar", size: 1024 },
          { name: "Weird (World).tar", size: 1024 },
          { name: "Weird (World).tar.gz", size: 1024 },
          { name: "Notes.txt", size: 12 },
        ],
      },
    ]);
    assert.equal(index.archives.length, 3, "zip, 7z and rar are all readable now");
    assert.deepEqual(index.skipped, { zip: 0, sevenZip: 0, rar: 0, other: 2 });
  });

  it("reads a missing skip counter as zero rather than refusing the index", async () => {
    const host = new MemoryHost();
    await host.kv.put(
      collectionKey("gb"),
      JSON.stringify({
        platformSlug: "gb",
        sets: ["set"],
        archives: [{ identifier: "set", name: "A (World).zip", size: 1, key: "a", published: "" }],
        skipped: { zip: 0, sevenZip: 3, rar: 1 },
        builtAt: "2026-11-16T00:00:00Z",
      }),
    );
    const loaded = await new CollectionIndexer(host.kv).load("gb");
    assert.equal(loaded?.skipped.sevenZip, 3);
    assert.equal(loaded?.skipped.other, 0);
  });
});

describe("looking one item up", () => {
  it("answers from a bucket, so a playback request need not parse the index", async () => {
    // A resolve has about a second of guest budget, and loading the whole platform index to answer
    // one question did not fit it: measured cold at 5.7 s for `atari2600` against 25 ms once
    // parsed, which the host killed with `governance budget exceeded`.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "collection-test");
    const one = [{ identifier: "set-sonic", files: [{ name: "Sonic the Hedgehog (USA, Europe).zip", size: 524_288 }] }];
    await new CollectionIndexer(host.kv, { blobs }).build("sms", one);
    assert.ok(await host.kv.get("collections:lookup:v1:sms"), "the build must write bucket refs");

    const found = await new CollectionIndexer(host.kv, { blobs }).lookup(
      "sms",
      nameKey("Sonic the Hedgehog (USA, Europe).zip"),
      blobs,
    );
    assert.ok(found, "a key the index holds must be found through a bucket");
    assert.match(found.name, /Sonic/i);
  });

  it("reads a folder-organised name through its basename", async () => {
    // Measured on one Atari 2600 set's live index: every name is
    // `Atari 2600/Combat ~ Tank-Plus (USA).zip`, and keying the whole path put the folder's words
    // into the key, so no catalogue title could ever equal it. The resolver then answered
    // "nothing in the atari2600 index is named like …" for an item it held.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "collection-test");
    const nested = [{ identifier: "set-nested", files: [{ name: "Atari 2600/Combat ~ Tank-Plus (USA).zip", size: 1941 }] }];
    await new CollectionIndexer(host.kv, { blobs }).build("a2600", nested);

    const found = await new CollectionIndexer(host.kv, { blobs }).lookup(
      "a2600",
      nameKey("Combat - Tank-Plus"),
      blobs,
    );
    assert.ok(found, "the folder must not be part of the key");
    assert.equal(found.name, "Atari 2600/Combat ~ Tank-Plus (USA).zip");
  });

  it("prefers the smallest archive when a set lists the same game twice", async () => {
    // The whole archive has to be fetched before a compressed member can play, so a per-game ZIP
    // answers immediately while a multi-game collection downloads first — measured on one 3DO game,
    // indexed at 215 MB, 177 MB and 217 MB, where the collection was the one that failed.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "collection-test");
    const sizes = [
      { identifier: "big", files: [{ name: "Cowboy Casino (USA).zip", size: 215_297_794 }] },
      { identifier: "bigger", files: [{ name: "3DO/Cowboy Casino (USA).zip", size: 216_673_446 }] },
      { identifier: "small", files: [{ name: "Cowboy Casino (USA).zip", size: 1_941 }] },
    ];
    await new CollectionIndexer(host.kv, { blobs }).build("3do", sizes);

    const found = await new CollectionIndexer(host.kv, { blobs }).lookup("3do", nameKey("Cowboy Casino (USA).zip"), blobs);
    assert.ok(found);
    assert.equal(found.size, 1_941, "the cheapest copy that still names the game");
  });

  it("prefers the catalogue's region over a smaller copy from another region", async () => {
    // Measured on the live 3DO index: every region of a game shares one key, and
    // picking by size alone answered the USA entry with the Japan disc
    // (549 MB against 563 MB), so `prepare-item` failed "no member … matches sha1" while two USA
    // sets were indexed. Names and sizes are the live index's.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "collection-test");
    const regions = [
      {
        identifier: "example_3do_set",
        files: [
          { name: "Captain Quazar (Europe).zip", size: 562_858_907 },
          { name: "Captain Quazar (Japan).zip", size: 549_170_232 },
          { name: "Captain Quazar (Korea).zip", size: 562_848_523 },
          { name: "Captain Quazar (USA).zip", size: 562_858_959 },
        ],
      },
      {
        identifier: "redump.example_3do",
        files: [
          { name: "Captain Quazar (Japan).zip", size: 550_267_461 },
          { name: "Captain Quazar (USA).zip", size: 564_163_560 },
        ],
      },
    ];
    const indexer = new CollectionIndexer(host.kv, { blobs });
    await indexer.build("3do", regions);

    const key = nameKey("Captain Quazar (USA)");
    const found = await indexer.lookup("3do", key, blobs, ["Captain Quazar (USA)", "Captain Quazar (USA).cue"]);
    assert.ok(found);
    assert.equal(found.name, "Captain Quazar (USA).zip", "the region the catalogue names");
    assert.equal(found.size, 562_858_959, "and the smaller of the two USA copies");

    // The whole-index fallback, for a bucket the cache evicted, must choose the same way.
    const record = JSON.parse((await host.kv.get("collections:lookup:v1:3do"))!) as { refs: string[] };
    record.refs = record.refs.map(() => `blob:${"0".repeat(64)}`);
    await host.kv.put("collections:lookup:v1:3do", JSON.stringify(record));
    const scanned = await indexer.lookup("3do", key, blobs, ["Captain Quazar (USA)"]);
    assert.equal(scanned?.name, "Captain Quazar (USA).zip");
  });
});

describe("a listing's bucket reads", () => {
  it("parse each bucket once per instance, so the next page reads none", async () => {
    clearParsedBuckets();
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    await indexer.build("snes", [{ identifier: "snes-set", files: [{ name: "Game (USA).zip", size: 10, sha1: "a".repeat(40) }] }] as never);
    const opened: string[] = [];
    const open = host.cache.open.bind(host.cache);
    host.cache.open = (ref: string) => (opened.push(ref), open(ref));
    for (let round = 0; round < 3; round += 1) assert.equal((await indexer.lookup("snes", nameKey("Game (USA)"), blobs))?.name, "Game (USA).zip");
    assert.equal(opened.length, 1, "one bucket, read once");
  });
});

describe("a TOSEC-named disc's own archive", () => {
  // Measured live on 0.60.164: the title's key found the Redump 1G1R set's archive, whose cue is not
  // TOSEC's, and the set was refused without the TOSEC-ISO archive named exactly like the file.
  it("is found before a Redump copy filed under the title", async () => {
    const host = new MemoryHost();
    const tosec = "Saturn/Games/[ISO]/World Series Baseball v1.003 (1995)(Sega)(US)[!][SATURN81109 P1H].zip";
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("saturn", [
      { identifier: "saturn-1g1r", files: [{ name: "Sega - Saturn/World Series Baseball (USA).zip", size: 70_000_000 }] },
      { identifier: "example-tosec-iso-sega-part2", files: [{ name: tosec, size: 71_426_559 }] },
    ]);
    const title = "World Series Baseball (USA) (v1.003) [SATURN81109 P1H]";
    for (const rom of ["World Series Baseball v1.003 (1995)(Sega)(US)[!][SATURN81109 P1H].cue", "World Series Baseball v1.003 (1995)(Sega)(US)(Track 1 of 2)[!][SATURN81109 P1H].iso"]) {
      const found = await indexedArchive(host, "saturn", title, rom, () => true, true);
      assert.equal(found !== null && found !== "out-of-time" ? found.name : found, tosec, rom);
    }
    const redump = await indexedArchive(host, "saturn", "World Series Baseball (USA)", "World Series Baseball (USA).cue", () => true, true);
    assert.equal(redump !== null && redump !== "out-of-time" ? redump.name : redump, "Sega - Saturn/World Series Baseball (USA).zip");
  });
});

describe("a fan translation by name (#57)", () => {
  // `3x3 Eyes - Juuma Houkan (Japan) [T-En by Atomizer_Zero v1.01]` shares its name
  // key with No-Intro's untranslated `3x3 Eyes - Juuma Houkan (Japan).zip`, so the play offered that
  // archive (a stream Ether refused) and the job tried it before En-ROMs, ending in 409 no_source.
  const TITLE = "3x3 Eyes - Juuma Houkan (Japan) [T-En by Atomizer_Zero v1.01]";
  const ROM_NAME = `${TITLE}.sfc`;
  const UNTRANSLATED = { name: "3x3 Eyes - Juuma Houkan (Japan).zip", size: 1_200_000 };

  async function indexOf(files: { name: string; size: number }[]): Promise<MemoryHost> {
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("snes", [{ identifier: "nointro-snes", files }]);
    return host;
  }

  it("is never answered with a release of another kind", async () => {
    const host = await indexOf([UNTRANSLATED]);
    assert.equal(await indexedArchive(host, "snes", TITLE, ROM_NAME), null);
  });

  it("is still answered with a translation", async () => {
    const host = await indexOf([UNTRANSLATED, { name: `${TITLE}.zip`, size: 1_300_000 }]);
    const found = await indexedArchive(host, "snes", TITLE, ROM_NAME);
    assert.equal(found !== null && found !== "out-of-time" ? found.name : found, `${TITLE}.zip`);
  });

  it("leaves a plain game's lookup as it was", async () => {
    const host = await indexOf([UNTRANSLATED]);
    const found = await indexedArchive(host, "snes", "3x3 Eyes - Juuma Houkan (Japan)", "3x3 Eyes - Juuma Houkan (Japan).sfc");
    assert.equal(found !== null && found !== "out-of-time" ? found.name : found, UNTRANSLATED.name);
  });

  // Measured live on 0.60.117: an En-ROMs entry whose name carries no `[T-En` tag is still stored as a
  // translation (ADR-0091), and the play offered No-Intro's untranslated Japan archive for it.
  const NAMINGWAY = "Final Fantasy IV (USA) (Rev 1) [Namingway Edition by Rodimus Primal v1.99] [n]";
  const JAPAN = { name: "Final Fantasy IV (Japan) (Rev 1).rar", size: 649_452 };

  it("judges an untagged translation by its stored kind, not its name", async () => {
    const host = await indexOf([JAPAN]);
    assert.equal(await indexedArchive(host, "snes", NAMINGWAY, `${NAMINGWAY}.sfc`, undefined, false, "translation"), null);
  });

  it("answers an untagged translation with its own file", async () => {
    const host = await indexOf([JAPAN, { name: `${NAMINGWAY}.zip`, size: 700_000 }]);
    const found = await indexedArchive(host, "snes", NAMINGWAY, `${NAMINGWAY}.sfc`, undefined, false, "translation");
    assert.equal(found !== null && found !== "out-of-time" ? found.name : found, `${NAMINGWAY}.zip`);
  });

  it("never answers a translation with one for another region", async () => {
    const host = await indexOf([{ name: "3x3 Eyes - Juuma Houkan (Europe) [T-En by Atomizer_Zero v1.01].zip", size: 1_300_000 }]);
    assert.equal(await indexedArchive(host, "snes", TITLE, ROM_NAME), null);
  });
});

describe("a Romhacking.net file by name", () => {
  // Measured live on 0.60.177 with `catalogue-43`: Argosy's first download of three of five SNES
  // Romhacking.net translations answered 503. The play offered No-Intro's archive of the same title found
  // by title alone (another translator's `[T-En by …]`, and for one a `[T-Pt …]` of 6.9 MB), which
  // Ether refused, and the job that patches the file was started only by the next request.
  const TITLE = "Fire Emblem - Seisen no Keifu (Japan) (En) (v1.0) (RHDN 2803)";
  const ROM_NAME = `${TITLE}.sfc`;
  const files = [
    { name: "Fire Emblem - Seisen no Keifu (Japan) [T-Pt by Escribas da Espada v1.13].zip", size: 3_309_038 },
    { name: "Fire Emblem - Seisen no Keifu (Japan) [T-En by Project Naga v1.0].zip", size: 3_100_000 },
  ];

  it("is not answered with another archive of its title, by the index or the holdings", async () => {
    clearParsedBuckets();
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    await indexer.build("snes", [{ identifier: "no-intro_snes", files }]);
    assert.equal(await indexedArchive(host, "snes", TITLE, ROM_NAME, undefined, false, "translation"), null);
    assert.equal((await indexer.holdings("snes", blobs))?.named(TITLE, ROM_NAME, "translation") ?? null, null);
  });

  it("leaves a translation of the same title without the scan's name found by title", async () => {
    clearParsedBuckets();
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("snes", [{ identifier: "no-intro_snes", files }]);
    const other = "Fire Emblem - Seisen no Keifu (Japan) (En)";
    const found = await indexedArchive(host, "snes", other, `${other}.sfc`, undefined, false, "translation");
    assert.notEqual(found, null);
  });

  it("is offered to the library as a job's to patch, without the archive named like it", async () => {
    clearParsedBuckets();
    const host = new MemoryHost();
    const name = "Example Quest (USA)";
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("snes", [{ identifier: "translations", files: [{ name: `${name}.zip`, size: 900_000 }] }]);
    const ask = { platform: "snes", title: name, part: { rom: `${name}.sfc`, sha1: "", crc32: "0a1b2c3d", size: 1_048_576, kind: "hack" as const } };
    assert.equal((await placesOf(host, ask)).length, 1);
    assert.deepEqual(await offered(host, ask, Date.now() + 8_000), { torrents: [], places: [], preparable: true });
  });
});

describe("a platform's holdings in memory", () => {
  it("answers as each lookup does, for names and digests", async () => {
    clearParsedBuckets();
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    const files = [
      { name: "Popeye (Japan).zip", size: 33_000 },
      { name: "Galaxian (Japan) (En) (Rev 1).7z", size: 9_000 },
      { name: "Zoop (USA, Europe).zip", size: 33_100 },
      { name: "Loose (USA).gb", size: 65_536, sha1: "b".repeat(40) },
    ];
    await indexer.build("gb", [{ identifier: "nointro-gb", files }] as never);
    const holdings = await indexer.holdings("gb", blobs);
    assert.ok(holdings !== null);
    const games: Array<[string, string]> = [
      ["Popeye (Japan)", "Popeye (Japan).gb"],
      ["Popeye (USA)", "Popeye (USA).gb"],
      ["Galaxian (Japan) (En) (Rev 1)", "Galaxian (Japan) (En) (Rev 1).nes"],
      ["Zoop (Europe)", "Zoop (Europe).gb"],
      ["Nothing (World)", "Nothing (World).gb"],
    ];
    for (const [title, rom] of games) {
      const one = await indexedArchive(host, "gb", title, rom);
      assert.equal(holdings.named(title, rom, null)?.name ?? null, one !== null && one !== "out-of-time" ? one.name : null, title);
    }
    assert.equal(holdings.digest("B".repeat(40)), (await indexer.lookupDigest("gb", "b".repeat(40), blobs)) !== null);
    assert.equal(holdings.digest("c".repeat(40)), false);
  });
});
