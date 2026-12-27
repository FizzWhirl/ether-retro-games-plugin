// PlayStation 3's PSN games: No-Intro's package records that NoPayStation's games catalogue serves,
// each with its licence (ADR-0090).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RomSignature } from "../src/sources/hasheous.ts";
import { parseCatalogue, psnGames, rapBytes } from "../src/sources/psn.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { ADD_ONS_TSV, TSV } from "./nps-fixture.ts";

function signature(gameName: string, romName: string, sha1: string, source = "NoIntros"): RomSignature {
  return { gameName, romName, size: 1000, crc32: "00000000", md5: "", sha1, sha256: "", source, region: "" };
}

const ROWS = parseCatalogue(TSV);
const ADD_ONS = parseCatalogue(ADD_ONS_TSV);

describe("PSN games", () => {
  it("are the packages the games catalogue serves, each with its licence", () => {
    const records = psnGames(
      [
        signature("1942 - Joint Strike", "AbCdEf.pkg", "a".repeat(40)),
        signature("1942 - Joint Strike", "UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap", "b".repeat(40)),
        signature("Some Add-on", "NotInCatalogue.pkg", "c".repeat(40)),
        signature("A Disc", "A Disc.iso", "d".repeat(40), "Redump"),
      ],
      ROWS,
    );
    assert.deepEqual(records.map((record) => [record.gameName, record.romName]), [
      ["1942 - Joint Strike (USA) (PSN)", "AbCdEf.pkg"],
      ["1942 - Joint Strike (USA) (PSN)", "UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap"],
    ]);
    const licence = records[1]!;
    assert.equal(licence.size, 16);
    assert.equal(licence.sha1, sha1Hex(rapBytes("1763B2473C1553028847437992400021")), "the licence the plugin writes");
    assert.equal(records[0]!.sha1, "a".repeat(40), "the package keeps No-Intro's checksum");
  });

  it("include a free game alone, and leave out a paid one whose key the catalogue lacks", () => {
    const records = psnGames(
      [signature("Free Game", "Free.pkg", "e".repeat(40)), signature("Big Adventure", "abc.pkg", "f".repeat(40))],
      ROWS,
    );
    assert.deepEqual(records.map((record) => [record.gameName, record.romName]), [["Free Game (Europe) (PSN)", "Free.pkg"]]);
  });

  it("take the catalogue's title, never the game Hasheous filed the package under", () => {
    // Measured: Armored Core's package sat in a Hasheous game named after an Oreshika avatar.
    const [record] = psnGames([signature("Some Avatar", "AbCdEf.pkg", "a".repeat(40))], ROWS);
    assert.equal(record?.gameName, "1942 - Joint Strike (USA) (PSN)");
  });

  it("make a free trial the full game when its unlock is served: the trial, the unlock and its licence", () => {
    // Measured 2026-12-17: one game's free package is the trial; its "Full Game Unlock" is a 6 KB add-on.
    const records = psnGames(
      [
        signature("Free Game", "Free.pkg", "e".repeat(40)),
        signature("Free Game Unlock", "Unlock.pkg", "1".repeat(40)),
        signature("Free Game Pack", "Pack.pkg", "2".repeat(40)),
      ],
      ROWS,
      ADD_ONS,
    );
    assert.deepEqual(records.map((record) => [record.gameName, record.romName]), [
      ["Free Game (Europe) (PSN)", "Free.pkg"],
      ["Free Game (Europe) (PSN)", "Unlock.pkg"],
      ["Free Game (Europe) (PSN)", "EP0001-NPEB00001_00-FREEGAMEFULL0000.rap"],
    ]);
    assert.equal(records[1]!.sha1, "1".repeat(40), "the unlock keeps No-Intro's checksum");
    assert.equal(records[2]!.sha1, sha1Hex(rapBytes("AF521789F9BA4E167962F953BFA04100")));
  });

  it("leave a trial as it is when No-Intro has no record of its unlock, and add nothing to a paid game", () => {
    const records = psnGames(
      [signature("Free Game", "Free.pkg", "e".repeat(40)), signature("1942", "AbCdEf.pkg", "a".repeat(40)), signature("Maps", "Maps.pkg", "3".repeat(40))],
      ROWS,
      ADD_ONS,
    );
    assert.deepEqual(records.map((record) => record.romName), ["Free.pkg", "AbCdEf.pkg", "UP0102-NPUB30024_00-1942JOINTSTRIKE0.rap"]);
  });
});
