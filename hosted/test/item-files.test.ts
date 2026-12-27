// DOS's catalogue from archive.org's file list of the Total DOS Collection (ADR-0096): the `files`
// dialect, which files are games and what each is called, the import, 1G1R over the collection's
// names, and the digest buckets that serve the ZIP itself.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { parseDat, type DatRecord } from "../src/sources/dat.ts";
import { itemFileRecord, itemGameName } from "../src/sources/item-files.ts";
import { loosesOf, zipGames } from "../src/providers/collections.ts";
import { oneGameOneRom, selectionFrom } from "../src/intake/one-game-one-rom.ts";
import { releaseKind } from "../src/sources/release-kinds.ts";

const DOS = PINNED_PLATFORMS.find((platform) => platform.slug === "dos")!;

/** A file list as archive.org writes `<item>_files.xml`: digests as child elements, entities escaped. */
function filesXml(files: Array<{ name: string; size: number; crc32: string; sha1: string }>): string {
  const body = files
    .map(
      (file) =>
        `  <file name="${file.name.replace(/&/g, "&amp;")}" source="original">\n` +
        `    <mtime>1555889037</mtime>\n    <size>${file.size}</size>\n    <md5>${"0".repeat(32)}</md5>\n` +
        `    <crc32>${file.crc32}</crc32>\n    <sha1>${file.sha1}</sha1>\n    <format>ZIP</format>\n  </file>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<files>\n${body}\n</files>\n`;
}

const FILES = [
  { name: "Games/Files/1988/Cabal (1988)(Capcom U.S.A., Inc.) [Action].zip", size: 120_000, crc32: "11111111", sha1: "a".repeat(40) },
  { name: "Games/Files/1988/Cabal (De) (1988)(Capcom U.S.A., Inc.) [Action].zip", size: 121_000, crc32: "22222222", sha1: "b".repeat(40) },
  { name: "Games/Files/1988/Cabal [a1] (1988)(Capcom U.S.A., Inc.) [Action].zip", size: 119_000, crc32: "33333333", sha1: "c".repeat(40) },
  { name: "Games/Files/1988/Serve & Volley (1988)(Accolade, Inc.) [Sports].zip", size: 90_000, crc32: "44444444", sha1: "d".repeat(40) },
  { name: "Games/Files/1983/Mouser (PCjr) [DC] (1983)(IBM) [Action].jrc.zip", size: 50_000, crc32: "55555555", sha1: "e".repeat(40) },
  { name: "Games/Cheats/Cabal Trainer.zip", size: 1_000, crc32: "66666666", sha1: "f".repeat(40) },
  { name: "ANSi/TDC9.ans", size: 4_000, crc32: "77777777", sha1: "1".repeat(40) },
  { name: "Total_DOS_Collection_Release_16_March_2019_meta.xml", size: 900, crc32: "88888888", sha1: "2".repeat(40) },
];

describe("archive.org's file list", () => {
  it("reads one record per file, its digests from child elements", async () => {
    const records: DatRecord[] = [];
    await parseDat(filesXml(FILES), { onRecord: (record) => records.push(record) });
    assert.equal(records.length, FILES.length);
    const first = records[0]!;
    assert.equal(first.romName, FILES[0]!.name);
    assert.equal(first.size, 120_000);
    assert.equal(first.crc32, "11111111");
    assert.equal(first.sha1, "a".repeat(40));
    assert.equal(records[3]!.romName, "Games/Files/1988/Serve & Volley (1988)(Accolade, Inc.) [Sports].zip", "entities decoded");
  });
});

describe("a collection file as a game", () => {
  it("is named without its genre list, image form and extension", () => {
    assert.equal(itemGameName("Cabal (1988)(Capcom U.S.A., Inc.) [Action].zip"), "Cabal (1988)(Capcom U.S.A., Inc.)");
    assert.equal(itemGameName("Gateway to the Savage Frontier (Installer) (1991)(SSI) [Adventure, Role-Playing (RPG)].zip"), "Gateway to the Savage Frontier (Installer) (1991)(SSI)");
    assert.equal(itemGameName("Money Bags [DC] (1988)(Cosmi Corporation) [Simulation].img.zip"), "Money Bags [DC] (1988)(Cosmi Corporation)");
    assert.equal(itemGameName("Mouser (PCjr) [DC] (1983)(IBM) [Action].jrc.zip"), "Mouser (PCjr) [DC] (1983)(IBM)");
  });

  it("keeps a dump flag a name ends with: only a genre list is dropped", () => {
    assert.equal(itemGameName("Game (1990)(Pub)[a1].zip"), "Game (1990)(Pub)[a1]");
    assert.equal(itemGameName("Game (1990)(Pub) [SW].zip"), "Game (1990)(Pub) [SW]");
  });

  it("is a ZIP under the pinned folder; the file keeps its own name", () => {
    const record = (name: string): DatRecord => ({ gameName: name, romName: name, size: 1, crc32: "", md5: "", sha1: "a".repeat(40), status: "", acceptable: true });
    const game = itemFileRecord(record(FILES[0]!.name), "Games/Files/");
    assert.equal(game?.gameName, "Cabal (1988)(Capcom U.S.A., Inc.)");
    assert.equal(game?.romName, "Cabal (1988)(Capcom U.S.A., Inc.) [Action].zip");
    assert.equal(itemFileRecord(record("Games/Cheats/Cabal Trainer.zip"), "Games/Files/"), null);
    assert.equal(itemFileRecord(record("Games/Files/readme.txt"), "Games/Files/"), null);
  });

  it("reads its TOSEC flags as the release kinds do", () => {
    assert.equal(releaseKind([itemGameName("Dino Wars [h1] (1990)(Digitek) [Action].zip")]), "hack");
    assert.equal(releaseKind([itemGameName("Dino Wars [b1] (1990)(Digitek) [Action].zip")]), "bad");
    assert.equal(releaseKind([itemGameName("Dino Wars [tr Ru] (1990)(Digitek) [Action].zip")]), "translation");
    assert.equal(releaseKind([itemGameName("Dino Wars [SW] (1990)(Digitek) [Action].zip")]), null);
  });
});

describe("DOS's catalogue", () => {
  it("is pinned to the Total DOS Collection's file list", () => {
    assert.equal(DOS.format, "files");
    assert.equal(DOS.prefix, "Games/Files/");
    assert.match(DOS.url ?? "", /^https:\/\/archive\.org\/download\/Total_DOS_Collection_Release_16_March_2019\/Total_DOS_Collection_Release_16_March_2019_files\.xml$/);
    assert.equal(zipGames("dos"), true);
    assert.equal(zipGames("snes"), false);
  });

  it("imports each game ZIP as a game of that one file, and nothing else of the item", async () => {
    const host = new MemoryHost({ network: { [DOS.url!]: { bytes: utf8Encode(filesXml(FILES)), contentType: "application/xml" } } });
    const store = new IndexStore(host.kv, host);
    const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
    const step = await ingest.platform("dos");
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 5);
    const games = await store.games("dos", 0, 10);
    const titles = games.map((game) => game.title).sort();
    assert.deepEqual(titles, [
      "Cabal (1988)(Capcom U.S.A., Inc.)",
      "Cabal (De) (1988)(Capcom U.S.A., Inc.)",
      "Cabal [a1] (1988)(Capcom U.S.A., Inc.)",
      "Mouser (PCjr) [DC] (1983)(IBM)",
      "Serve & Volley (1988)(Accolade, Inc.)",
    ]);
    const hit = await store.bySha1("e".repeat(40), ["dos"]);
    assert.equal(hit?.part.rom, "Mouser (PCjr) [DC] (1983)(IBM) [Action].jrc.zip");
    assert.equal(hit?.part.size, 50_000);
    assert.equal(await store.bySha1("f".repeat(40), ["dos"]), null, "a cheat is not a game");
  });

  it("keeps the English original over its German release and its alternate dump under 1G1R", () => {
    const candidates = [
      { id: 3, title: "Cabal [a1] (1988)(Capcom U.S.A., Inc.)" },
      { id: 2, title: "Cabal (De) (1988)(Capcom U.S.A., Inc.)" },
      { id: 1, title: "Cabal (1988)(Capcom U.S.A., Inc.)" },
      { id: 4, title: "Commander Keen 1 v1.31 (Installer) (1990)(Apogee Software)" },
      { id: 5, title: "Commander Keen 1 v1.31 (1990)(Apogee Software)" },
    ];
    const kept = oneGameOneRom(candidates, selectionFrom({ oneGameOneRom: { enabled: true } })).map((game) => game.id).sort();
    assert.deepEqual(kept, [1, 5]);
  });
});

describe("the digest buckets of a platform whose games are ZIPs", () => {
  it("hold the item's ZIPs there, and only there", () => {
    const files = [
      { name: "Games/Files/1988/Cabal (1988)(Capcom U.S.A., Inc.) [Action].zip", size: 120_000, sha1: "a".repeat(40) },
      { name: "Total_DOS_Collection_Release_16_March_2019_meta.xml", size: 900, sha1: "2".repeat(40) },
      { name: "Games/Files/1988/Other.7z", size: 10, sha1: "3".repeat(40) },
    ];
    assert.deepEqual(loosesOf(files, "dos"), [[files[0]!.name, 120_000, "a".repeat(40)]]);
    assert.deepEqual(loosesOf(files, "snes"), []);
  });
});
