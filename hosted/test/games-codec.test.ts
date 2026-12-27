// Round-trip tests for the packed game shard.
//
// A codec like this fails in one of two ways: it loses a field, or it corrupts one that only
// appears rarely (a unicode title, a size above 4 GiB, a part whose name is not the title).
// Both are catastrophic and silent — a wrong digest sends the resolver after the wrong file —
// so the cases below deliberately cover the awkward end rather than the happy path.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PACKED_PREFIX, packGames, unpackGames } from "../src/sources/games-codec.ts";
import type { StoredGame } from "../src/sources/store.ts";

const SHA1 = "89614a3d92d839e50d2f49586a500a7e87550870";

function game(overrides: Partial<StoredGame> = {}): StoredGame {
  return {
    id: 1855669238,
    title: "Captain Quazar (USA)",
    parts: [
      {
        rom: "captain quazar (usa)",
        size: 131072,
        sha1: SHA1,
        crc32: "deadbeef",
        region: "USA",
        revision: "",
      },
    ],
    ...overrides,
  };
}

describe("the packed game shard", () => {
  it("round-trips a record exactly", () => {
    const games = [game()];
    assert.deepEqual(unpackGames(packGames(games)), games);
  });

  it("round-trips other sources' checksums, and reads a part without them as before", () => {
    const withAlt: StoredGame = game({ id: 9, title: "Soulcalibur - Broken Destiny (USA)" });
    withAlt.parts = [{ ...withAlt.parts[0]!, altSha1: ["dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a", "a".repeat(40)] }];
    const games = [withAlt, game({ id: 10, title: "Plain (USA)" })];
    assert.deepEqual(unpackGames(packGames(games)), games);
  });

  it("round-trips the awkward fields", () => {
    const games: StoredGame[] = [
      // A title that is not ASCII, and one that is not even single-codepoint.
      game({ id: 1, title: "Pokémon - Versione Gialla (Italy) 🎮" }),
      // Every optional-ish field absent at once.
      {
        id: 2,
        title: "No Digests",
        parts: [{ rom: "no digests", size: null, sha1: "", crc32: "", region: "", revision: "" }],
      },
      // A part whose name is NOT the lowercased title, which is the flag's whole point.
      game({
        id: 3,
        title: "Arcade Set",
        parts: [
          { rom: "sns-y5-0.u1", size: 524288, sha1: SHA1, crc32: "", region: "Japan", revision: "Rev 1" },
          { rom: "second.bin", size: 0, sha1: "", crc32: "00000000", region: "", revision: "" },
        ],
      }),
      // Above 4 GiB, so a 32-bit field would silently truncate it.
      game({ id: 4294967296, parts: [{ rom: "disc.iso", size: 8 * 1024 * 1024 * 1024, sha1: SHA1, crc32: "", region: "USA", revision: "" }] }),
      // The DAT parent fields, present and absent.
      game({ id: 5, cloneOf: "addfam", setName: "addfamu" }),
      game({ id: 6, cloneOf: "addfam" }),
      game({ id: 7, setName: "pokeyell" }),
      // A digest that is not hex of the right width must survive verbatim.
      game({ id: 8, parts: [{ rom: "odd.bin", size: 1, sha1: "not-a-sha1", crc32: "xyz", region: "", revision: "" }] }),
    ];
    assert.deepEqual(unpackGames(packGames(games)), games);
  });

  it("round-trips an empty shard", () => {
    assert.deepEqual(unpackGames(packGames([])), []);
  });

  it("is much smaller than the JSON it replaced", () => {
    // The reason this exists: measured at 300 B/game in JSON across a real 69,363-game
    // catalogue. A single-dimensional test would pass on a bad codec, so hold it to a
    // floor that a regression would break.
    const games = Array.from({ length: 200 }, (_, i) => game({ id: 1000 + i }));
    const packed = packGames(games).length;
    const json = JSON.stringify(games).length;
    const perGame = packed / games.length;
    // The floor that matters is bytes per game: the real catalogue measured **300 B/game** in
    // JSON, and the fixture here is kinder to JSON than reality (short, repetitive titles), so
    // the ratio is only a sanity bound.
    assert.ok(packed < json / 2, `packed ${packed} vs json ${json}`);
    assert.ok(perGame < 130, `${perGame.toFixed(0)} B/game, expected well under the 300 B JSON cost`);
  });

  it("carries the DAT's status on the group and on each part", () => {
    const games: StoredGame[] = [
      {
        id: 1,
        title: "Tetris (USA)",
        status: "verified",
        parts: [{ rom: "tetris (usa).gb", size: 1024, sha1: SHA1, crc32: "", region: "USA", revision: "", status: "baddump" }],
      },
    ];
    assert.deepEqual(unpackGames(packGames(games)), games);
  });

  it("refuses a value that is not in this build's layout", () => {
    // A layout change bumps `INGEST_FORMAT`, which re-imports every platform; reading an old value
    // at the new offsets would decode garbage, so it is refused by name instead.
    assert.throws(() => unpackGames(JSON.stringify([game()])), /not in this build's layout/);
  });

  it("refuses a truncated shard rather than returning half a catalogue", () => {
    const packed = packGames([game(), game({ id: 2 })]);
    const cut = packed.slice(0, packed.length - 8);
    assert.throws(() => unpackGames(cut), /ended early|trailing bytes/);
  });

  it("marks what it writes, so the two forms cannot be confused", () => {
    assert.ok(packGames([game()]).startsWith(PACKED_PREFIX));
    assert.ok(!JSON.stringify([game()]).startsWith(PACKED_PREFIX));
  });
});
