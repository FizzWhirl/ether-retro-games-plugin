// A disc's track sheet whose track names a collection changed, put back to the catalogue's bytes.
//
// The live case: `rr-example-playstation-u` replaced `&` in file names with a space, so the `.cue`
// inside its 7z names `Spyro 2 - Ripto's Rage!   Crash Team Racing …` and matches no Redump SHA-1
// while both `.bin` tracks verify. A repair is accepted only when its digest is the catalogue's.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { sha1, zipBuild } from "../src/testing/digest.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { verifyInArchive } from "../src/sources/verify.ts";
import { repairSheet } from "../src/sources/sheet-repair.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const GAME = "Spyro 2 - Ripto's Rage! & Crash Team Racing (USA) (Demo)";
const RENAMED = "Spyro 2 - Ripto's Rage!   Crash Team Racing (USA) (Demo)";
const TRACK1 = `${GAME} (Track 1).bin`;
const TRACK2 = `${GAME} (Track 2).bin`;
const CUE = `${GAME}.cue`;
const SIBLINGS = [TRACK1, TRACK2, CUE];

function cue(name: string, eol: string): string {
  return [
    `FILE "${name} (Track 1).bin" BINARY`,
    "  TRACK 01 MODE2/2352",
    "    INDEX 01 00:00:00",
    `FILE "${name} (Track 2).bin" BINARY`,
    "  TRACK 02 AUDIO",
    "    INDEX 00 00:00:00",
    "    INDEX 01 00:02:00",
    "",
  ].join(eol);
}

const REDUMP = utf8Encode(cue(GAME, "\r\n"));
const ZIP_URL = "https://archive.org/download/rr-example-playstation-u/usa/game.zip";

function archiveWith(sheet: string): Uint8Array {
  return zipBuild([
    { name: `${RENAMED} (Track 1).bin`, data: utf8Encode("track one") },
    { name: `${RENAMED} (Track 2).bin`, data: utf8Encode("track two") },
    { name: `${RENAMED}.cue`, data: utf8Encode(sheet) },
  ]);
}

describe("repairSheet", () => {
  it("rewrites only the FILE names, to the DAT's, and offers the CRLF form", () => {
    const repaired = repairSheet(`${RENAMED}.cue`, utf8Encode(cue(RENAMED, "\n")), SIBLINGS);
    assert.ok(repaired.some((bytes) => sha1(bytes) === sha1(REDUMP)));
  });

  it("maps by track number, not by the order the parts are listed in", () => {
    const repaired = repairSheet(`${RENAMED}.cue`, utf8Encode(cue(RENAMED, "\r\n")), [CUE, TRACK2, TRACK1]);
    assert.ok(repaired.some((bytes) => sha1(bytes) === sha1(REDUMP)));
  });

  it("offers nothing when the parts do not account for every track", () => {
    assert.deepEqual(repairSheet(`${RENAMED}.cue`, utf8Encode(cue(RENAMED, "\r\n")), [TRACK1, CUE]), []);
  });

  it("rewrites a .gdi's track lines the same way", () => {
    const name = "Game & Co (Japan)";
    const gdi = (stem: string) =>
      [`2`, `1 0 4 2352 "${stem} (Track 1).bin" 0`, `2 600 0 2352 "${stem} (Track 2).raw" 0`, ""].join("\r\n");
    const repaired = repairSheet("x.gdi", utf8Encode(gdi("Game   Co (Japan)")), [`${name} (Track 1).bin`, `${name} (Track 2).raw`]);
    assert.ok(repaired.some((bytes) => sha1(bytes) === sha1(utf8Encode(gdi(name)))));
  });
});

describe("verifyInArchive repairs a renamed track sheet", () => {
  for (const eol of ["\r\n", "\n"]) {
    it(`serves the repaired cue when its sha1 is the catalogue's (archive uses ${JSON.stringify(eol)})`, async () => {
      const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: archiveWith(cue(RENAMED, eol)) } } });
      const blobs = new BlobStore(host, LIBRARY_KEY);
      const verdict = await verifyInArchive(blobs, { sha1: sha1(REDUMP), crc32: "", size: REDUMP.length }, ZIP_URL, {
        name: "game.zip",
        member: CUE,
        siblings: SIBLINGS,
      });
      assert.ok(verdict.ok, verdict.ok ? "" : verdict.reason);
      assert.equal(verdict.size, REDUMP.length);
      assert.equal(verdict.crc32, crc32(REDUMP));
      // The served bytes are the catalogue's, not the archive's.
      assert.equal(sha1(await blobs.read(verdict.blob)), sha1(REDUMP));
      assert.equal(verdict.source.blobRef, verdict.blob);
    });
  }

  it("serves nothing when the repair does not reproduce the catalogue's digest", async () => {
    // A sheet that differs in more than its names (another track mode) must stay unmatched.
    const different = cue(RENAMED, "\r\n").replace("MODE2/2352", "MODE1/2352");
    const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: archiveWith(different) } } });
    const verdict = await verifyInArchive(new BlobStore(host, LIBRARY_KEY), { sha1: sha1(REDUMP), crc32: "", size: REDUMP.length }, ZIP_URL, {
      name: "game.zip",
      member: CUE,
      siblings: SIBLINGS,
    });
    assert.equal(verdict.ok, false);
    assert.match(verdict.ok ? "" : verdict.reason, /matches sha1/);
  });

  it("does not repair without the item's part names", async () => {
    const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: archiveWith(cue(RENAMED, "\r\n")) } } });
    const verdict = await verifyInArchive(new BlobStore(host, LIBRARY_KEY), { sha1: sha1(REDUMP), crc32: "", size: REDUMP.length }, ZIP_URL, {
      name: "game.zip",
      member: CUE,
    });
    assert.equal(verdict.ok, false);
  });
});
