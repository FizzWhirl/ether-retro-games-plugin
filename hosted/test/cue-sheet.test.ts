// A one-track cue sheet written out and proved by its SHA-1, instead of extracted from an archive.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { absentFromSet, sheetFiles, writtenCueSheet } from "../src/sources/cue-sheet.ts";

// Redump's own checksums for these sheets, as the catalogue holds them.
const FF7 = { rom: "Final Fantasy VII (USA) (Disc 1).cue", sha1: "c8df949f13d990d325ac3b8d6eb835c440380e52", size: 98 };
const SAMPLER = { rom: "Final Fantasy VII (USA) (Interactive Sampler CD).cue", sha1: "4560dcc4a55f9c7feb2635e7e4ea446282fced1f", size: 114 };
const ICEBREAKER = { rom: "Icebreaker (USA).cue", sha1: "97983c2d2f6950b48c958890d7c167ddf842b905", size: 105 };
const SIBLINGS = [
  "Final Fantasy VII (USA) (Disc 1).bin",
  FF7.rom,
  "Final Fantasy VII (USA) (Disc 2).bin",
  "Final Fantasy VII (USA) (Interactive Sampler CD).bin",
  SAMPLER.rom,
];

describe("a one-track cue sheet", () => {
  it("is written out exactly as Redump's", () => {
    const sheet = writtenCueSheet(FF7.rom, SIBLINGS, FF7);
    assert.equal(
      new TextDecoder().decode(sheet!),
      'FILE "Final Fantasy VII (USA) (Disc 1).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n',
    );
    assert.ok(writtenCueSheet(SAMPLER.rom, SIBLINGS, SAMPLER) !== null);
  });

  it("is not guessed when no form has the catalogue's checksum", () => {
    assert.equal(writtenCueSheet(FF7.rom, SIBLINGS, { ...FF7, sha1: "0".repeat(40) }), null);
    assert.equal(writtenCueSheet(FF7.rom, SIBLINGS, { size: 98 }), null, "no checksum, nothing to prove it by");
    // A real 3DO sheet in some other form: 105 bytes where the usual three lines are 82.
    assert.equal(writtenCueSheet(ICEBREAKER.rom, ["Icebreaker (USA).bin", ICEBREAKER.rom], ICEBREAKER), null);
  });

  it("is left to be fetched when it is not a one-image sheet", () => {
    assert.equal(writtenCueSheet(FF7.rom, [FF7.rom], FF7), null, "no image beside it");
    assert.equal(writtenCueSheet("Dead or Alive (USA).cue", ["Dead or Alive (USA) (Track 01).bin"], { sha1: "1c320642".padEnd(40, "0"), size: 3600 }), null);
    assert.equal(writtenCueSheet("Final Fantasy VII (USA) (Disc 1).bin", SIBLINGS, FF7), null);
  });
});

describe("the files a cue sheet names", () => {
  const sheet = [
    'FILE "Dead or Alive (USA) (Track 01).bin" BINARY',
    "  TRACK 01 MODE2/2352",
    "    INDEX 01 00:00:00",
    'FILE "Dead or Alive (USA) (Track 02).bin" BINARY',
    "  TRACK 02 AUDIO",
    "    INDEX 00 00:00:00",
    "    INDEX 01 00:02:00",
  ].join("\r\n");

  it("are read in order, quoted or bare", () => {
    assert.deepEqual(sheetFiles(sheet), ["Dead or Alive (USA) (Track 01).bin", "Dead or Alive (USA) (Track 02).bin"]);
    assert.deepEqual(sheetFiles("FILE game.bin BINARY\n  TRACK 01 MODE1/2352\n"), ["game.bin"]);
  });

  it("are compared with the set's without case, naming what it lacks", () => {
    // Measured live, 2026-11-28: the catalogue held Track 01 and the sheet of a 29-track disc.
    assert.deepEqual(absentFromSet(sheet, ["dead or alive (usa) (track 01).bin", "Dead or Alive (USA).cue"]), ["Dead or Alive (USA) (Track 02).bin"]);
    assert.deepEqual(absentFromSet(sheet, ["Dead or Alive (USA) (Track 01).bin", "Dead or Alive (USA) (Track 02).bin"]), []);
  });
});
