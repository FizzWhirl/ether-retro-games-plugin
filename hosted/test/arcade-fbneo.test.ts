// Arcade's catalogue from the FinalBurn Neo full non-merged set r-Roms names (ADR-0099): archive.org's
// file list of the item gives each `<short name>.zip` and its SHA-1, and FinalBurn Neo's DAT names it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest, formatWanted } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { readSetTitles, itemSetRecord } from "../src/sources/item-files.ts";
import { SET_QUERY_REVISION, loosesOf, setQueryRevision, zipGames } from "../src/providers/collections.ts";
import { parseMetadata } from "../src/providers/archiveorg.ts";
import { memberOf, wholeFile } from "../src/providers/minerva.ts";
import { MINERVA_PAGE_SETS } from "../src/sources/minerva-digests.ts";
import type { DatRecord } from "../src/sources/dat.ts";

const ARCADE = PINNED_PLATFORMS.find((platform) => platform.slug === "arcade")!;

function filesXml(files: Array<{ name: string; size: number; sha1: string }>): string {
  const body = files
    .map((file) => `  <file name="${file.name}" source="original">\n    <size>${file.size}</size>\n    <crc32>00000000</crc32>\n    <sha1>${file.sha1}</sha1>\n    <format>ZIP</format>\n    <private>true</private>\n  </file>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<files>\n${body}\n</files>\n`;
}

/** FinalBurn Neo's DAT as it is written: a BIOS set marked `isbios`, a clone naming its parent and BIOS. */
const DAT = `<?xml version="1.0"?>
<datafile>
	<header><name>FinalBurn Neo - Arcade Games</name><version>1.0.0.03</version></header>
	<game name="ddtod" sourcefile="capcom/d_cps2.cpp">
		<description>Dungeons &amp; Dragons: Tower of Doom (Europe 940412)</description>
		<year>1993</year>
		<rom name="dadu.03a" size="524288" crc="ee4b8be4"/>
	</game>
	<game name="ddtodu" cloneof="ddtod" romof="ddtod" sourcefile="capcom/d_cps2.cpp">
		<description>Dungeons &amp; Dragons: Tower of Doom (USA 940125)</description>
		<rom name="dadu.03b" size="524288" crc="a519905f"/>
	</game>
	<game isbios="yes" name="neogeo" sourcefile="neogeo/d_neogeo.cpp">
		<description>Neo Geo</description>
		<rom name="sp-s2.sp1" size="131072" crc="9036d879"/>
	</game>
	<game name="mslug" romof="neogeo" sourcefile="neogeo/d_neogeo.cpp">
		<description>Metal Slug - Super Vehicle-001</description>
		<rom name="201-p1.p1" size="2097152" crc="08d8daa5"/>
	</game>
</datafile>
`;

const FILES = [
  { name: "arcade/ddtod.zip", size: 10_767_266, sha1: "9c21bc22787a75690cfd47cd15d84146b4a49e39" },
  { name: "arcade/ddtodu.zip", size: 10_700_000, sha1: "b".repeat(40) },
  { name: "arcade/neogeo.zip", size: 1_950_045, sha1: "cdbde4e73d49ed3a682b99f66c231eb3dfd90dc7" },
  { name: "arcade/mslug.zip", size: 15_115_413, sha1: "b61d7c25636d0c1267fa789bbd1b6ba824fe17a1" },
  { name: "arcade/gone.zip", size: 1_000, sha1: "c".repeat(40) },
  { name: "fbnarcade-fullnonmerged_meta.xml", size: 900, sha1: "d".repeat(40) },
];

describe("arcade's catalogue", () => {
  it("is pinned to the full non-merged set's file list, named by FinalBurn Neo's DAT", () => {
    assert.equal(ARCADE.format, "files");
    assert.equal(ARCADE.prefix, "arcade/");
    assert.match(ARCADE.url ?? "", /^https:\/\/archive\.org\/download\/fbnarcade-fullnonmerged\/fbnarcade-fullnonmerged_files\.xml$/);
    assert.match(ARCADE.titles?.url ?? "", /^https:\/\/raw\.githubusercontent\.com\/libretro\/FBNeo\/[0-9a-f]{40}\/dats\/FinalBurn%20Neo%20%28ClrMame%20Pro%20XML%2C%20Arcade%20only%29\.dat$/);
    assert.equal(ARCADE.names, "mame");
    assert.match(ARCADE.alternates?.url ?? "", /^https:\/\/archive\.org\/download\/arcade_arquivista\.exe\/arcade_arquivista\.exe_files\.xml$/);
    assert.equal(ARCADE.alternates?.prefix, "");
    assert.equal(zipGames("arcade"), true);
    assert.equal(formatWanted("arcade"), 42, "since its bootlegs are pirate copies");
  });

  it("reads each set's title, parent and whether it is a BIOS", async () => {
    const titles = await readSetTitles(DAT);
    assert.deepEqual(titles.get("ddtod"), { title: "Dungeons & Dragons: Tower of Doom (Europe 940412)", cloneOf: "", romOf: "", bios: false });
    assert.deepEqual(titles.get("ddtodu"), { title: "Dungeons & Dragons: Tower of Doom (USA 940125)", cloneOf: "ddtod", romOf: "ddtod", bios: false });
    assert.equal(titles.get("neogeo")?.bios, true);
    assert.equal(titles.get("mslug")?.romOf, "neogeo");
  });

  it("names a set's ZIP by its title and keeps its short name; a BIOS or an unlisted set is no game", async () => {
    const titles = await readSetTitles(DAT);
    const record = (name: string): DatRecord => ({ gameName: name, romName: name, size: 1, crc32: "", md5: "", sha1: "a".repeat(40), status: "", acceptable: true });
    const game = itemSetRecord(record("arcade/ddtodu.zip"), "arcade/", titles);
    assert.equal(game?.gameName, "Dungeons & Dragons: Tower of Doom (USA 940125)");
    assert.equal(game?.romName, "ddtodu.zip");
    assert.equal(game?.setName, "ddtodu");
    assert.equal(game?.cloneOf, "ddtod");
    assert.equal(itemSetRecord(record("arcade/neogeo.zip"), "arcade/", titles), null, "a BIOS");
    assert.equal(itemSetRecord(record("arcade/gone.zip"), "arcade/", titles), null, "not in the DAT");
    assert.equal(itemSetRecord(record("fbnarcade-fullnonmerged_meta.xml"), "arcade/", titles), null);
  });

  it("takes MAME's full set's ZIP of a BIOS game as another good copy, and of no other game", async () => {
    // The two sets agree byte for byte on most games; a Neo Geo game's ZIP differs only by the BIOS chips
    // each packs (FinalBurn Neo's 37, MAME's 33), and holds every chip of the game's own.
    const titles = await readSetTitles(DAT);
    const record = (name: string): DatRecord => ({ gameName: name, romName: name, size: 1, crc32: "", md5: "", sha1: "a".repeat(40), status: "", acceptable: true });
    const alternates = new Map([
      ["mslug", "d201c9755b73d1f336b0f8ec933649bfb79785c6"],
      ["ddtod", "e".repeat(40)],
    ]);
    assert.deepEqual(itemSetRecord(record("arcade/mslug.zip"), "arcade/", titles, alternates)?.altSha1, ["d201c9755b73d1f336b0f8ec933649bfb79785c6"]);
    assert.equal(itemSetRecord(record("arcade/ddtod.zip"), "arcade/", titles, alternates)?.altSha1, undefined, "no BIOS: another dump, not another packing");
    assert.equal(itemSetRecord(record("arcade/mslug.zip"), "arcade/", titles, new Map([["mslug", "a".repeat(40)]]))?.altSha1, undefined, "the same file");
  });

  it("imports each listed set as a game of its one ZIP, by archive.org's SHA-1", async () => {
    const host = new MemoryHost({
      network: {
        [ARCADE.url!]: { bytes: utf8Encode(filesXml(FILES)), contentType: "application/xml" },
        [ARCADE.titles!.url]: { bytes: utf8Encode(DAT), contentType: "text/plain" },
        [ARCADE.alternates!.url]: {
          bytes: utf8Encode(filesXml([
            { name: "mslug.zip", size: 15_024_703, sha1: "d201c9755b73d1f336b0f8ec933649bfb79785c6" },
            { name: "ddtod.zip", size: 10_769_898, sha1: "f".repeat(40) },
            { name: "Artwork/mslug.zip", size: 1, sha1: "1".repeat(40) },
          ])),
          contentType: "application/xml",
        },
      },
    });
    const store = new IndexStore(host.kv, host);
    const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
    const step = await ingest.platform("arcade");
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 3);
    const games = await store.games("arcade", 0, 10);
    assert.deepEqual(games.map((game) => game.title).sort(), [
      "Dungeons & Dragons: Tower of Doom (Europe 940412)",
      "Dungeons & Dragons: Tower of Doom (USA 940125)",
      "Metal Slug - Super Vehicle-001",
    ]);
    const hit = await store.bySha1("9c21bc22787a75690cfd47cd15d84146b4a49e39", ["arcade"]);
    assert.equal(hit?.part.rom, "ddtod.zip");
    assert.equal(hit?.part.size, 10_767_266);
    assert.equal(games.find((game) => game.parts[0]?.rom === "ddtod.zip")?.setName, "ddtod");
    assert.equal(await store.bySha1("cdbde4e73d49ed3a682b99f66c231eb3dfd90dc7", ["arcade"]), null, "the BIOS is firmware, not a game");
    const mslug = games.find((game) => game.parts[0]?.rom === "mslug.zip");
    assert.deepEqual(mslug?.parts[0]?.altSha1, ["d201c9755b73d1f336b0f8ec933649bfb79785c6"], "MAME's public ZIP of the Neo Geo game");
    assert.equal(hit && games.find((game) => game.parts[0]?.rom === "ddtod.zip")?.parts[0]?.altSha1, undefined);
  });
});

describe("the set's copies", () => {
  it("are the set's own ZIPs on archive.org, which a signed-in account downloads, and any set's ZIP of the same SHA-1", () => {
    // `private` marks a file of an item limited to signed-in users: measured 2026-12-19, one downloads
    // whole with an account's keys, SHA-1 the catalogue's.
    const files = parseMetadata({
      files: [
        { name: "arcade/ddtod.zip", size: "10767266", sha1: "9c21bc22787a75690cfd47cd15d84146b4a49e39", private: "true" },
        { name: "mslug.zip", size: "15024703", sha1: "d201c9755b73d1f336b0f8ec933649bfb79785c6" },
      ],
    });
    assert.deepEqual(files.map((file) => file.name), ["arcade/ddtod.zip", "mslug.zip"]);
    assert.deepEqual(loosesOf(files, "arcade").map(([name]) => name), ["arcade/ddtod.zip", "mslug.zip"]);
  });

  it("rebuild an arcade set index built before its ZIPs were games, so the digest buckets hold them", () => {
    // Measured 2026-12-19 on the test instance: arcade's index, built 2026-12-17 when its games were
    // MAME's Neo Geo list, held no fbnarcade-fullnonmerged ZIP by SHA-1, so one CPS2 set's ZIP was
    // looked up by name, found in MAME's set (other bytes), and the play had no source.
    assert.ok(setQueryRevision("arcade") > SET_QUERY_REVISION, "the arcade index is rebuilt to file its ZIPs by SHA-1");
  });

  it("come from Minerva's mirror, its ZIPs' SHA-1s harvested", () => {
    assert.deepEqual(MINERVA_PAGE_SETS.arcade, ["Internet Archive/chadmaster/fbnarcade-fullnonmerged/arcade/"]);
  });

  it("are served whole when the catalogue's file is the ZIP itself", () => {
    assert.equal(wholeFile("arcade", "ddtod.zip", "ddtod.zip"), true);
    assert.equal(wholeFile("arcade", "ddtod.zip", "ddtodu.zip"), false);
    assert.equal(wholeFile("gb", "Tetris (World).zip", "Tetris (World).zip"), false, "a cartridge's ZIP holds the game");
    assert.deepEqual(memberOf("Tetris (World).zip", "Tetris (World).zip"), { container: { format: "", volumes: [], memberIndex: 0 } });
  });
});
