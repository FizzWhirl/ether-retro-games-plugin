// A pack's archive member found by name is judged by its own file name, not its path in the pack.
//
// What this file pins: the set index names a pack member `<zip>/<folders>/<member>`, and a copy the
// name lookup finds there is this game when the member's own name is (`memberBase`), the same for
// 1G1R's `heldByName` and the health census. Judged by the whole path, every pack member read as
// another title and pack-held games counted as unsourced.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gameSources } from "../src/intake/health-census.ts";
import { heldByName } from "../src/intake/sourced.ts";
import type { Holdings, SetArchive } from "../src/providers/collections.ts";
import type { StoredGame } from "../src/sources/store.ts";

const SET = "tosec-main-atari-st";
const PACKED = "Atari ST - Games - [STX] (TOSEC-v2019).zip/Atari ST - Games - [STX] (TOSEC-v2019)/Barbarian (1987)(Palace).zip";

/** A set index whose name lookup answers one archive, and that holds nothing by checksum. */
function holdingsNaming(name: string): Holdings {
  const archive = { identifier: SET, name, size: 123_456, key: "barbarian" } as SetArchive;
  return {
    digest: () => false,
    digestSet: () => null,
    named: () => archive,
    softwareList: () => null,
  };
}

const GAME = {
  title: "Barbarian (1987)(Palace)",
  parts: [{ rom: "Barbarian (1987)(Palace).stx", sha1: "", crc32: "", size: null }],
} as unknown as StoredGame;

describe("a pack member found by name", () => {
  it("is this game when its own name is, for 1G1R and the census alike", () => {
    const holdings = holdingsNaming(PACKED);
    assert.ok(heldByName(holdings, "atari-st", GAME, GAME.parts[0]!));
    assert.deepEqual(gameSources("atari-st", GAME, { holdings, minerva: new Set(), nps: false }), ["TOSEC"]);
  });

  it("is still another game when its own name is", () => {
    const holdings = holdingsNaming(PACKED.replace("Barbarian (1987)(Palace)", "Barbarian II (1988)(Palace)"));
    assert.equal(heldByName(holdings, "atari-st", GAME, GAME.parts[0]!), null);
    assert.deepEqual(gameSources("atari-st", GAME, { holdings, minerva: new Set(), nps: false }), []);
  });

  it("is judged as before when it is no pack member", () => {
    const holdings = holdingsNaming("Barbarian (1987)(Palace).zip");
    assert.ok(heldByName(holdings, "atari-st", GAME, GAME.parts[0]!));
  });
});
