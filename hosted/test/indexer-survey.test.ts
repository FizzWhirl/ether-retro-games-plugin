// The checks the indexer survey makes (ADR-0044): a release names the game, and a listed release holds
// a file of the catalogue's exact size that Ether could stream.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { exactMatch, namesGame } from "../src/intake/indexer-survey.ts";

describe("an indexer's release", () => {
  it("names the game when it carries every word of its title", () => {
    assert.equal(namesGame("Uncharted.3.Drakes.Deception.USA.PS3-GROUP", "Uncharted 3 - Drake's Deception (USA)"), true, "an apostrophe is dropped");
    assert.equal(namesGame("Syphon.Filter.Dark.Mirror.USA.PSP-PLAYASiA", "Syphon Filter - Dark Mirror (USA)"), true);
    assert.equal(namesGame("Syphon.Filter.Logans.Shadow.USA.PSP", "Syphon Filter - Dark Mirror (USA)"), false);
  });

  it("is a proven candidate only for a file or stored member of the catalogue's exact size", () => {
    const size = 1_079_817_089;
    assert.match(exactMatch({ files: [{ path: "game.iso", size }] }, size), /^file game\.iso/);
    assert.match(exactMatch({ files: [{ path: "x.rar", size: 1, members: [{ path: "game.iso", size, stored: true }] }] }, size), /\(stored\)/);
    assert.match(exactMatch({ files: [{ path: "x.rar", size: 1, members: [{ path: "game.iso", size, stored: false }] }] }, size), /not streamable/);
    assert.equal(exactMatch({ files: [{ path: "game.iso", size: size - 1 }] }, size), "");
  });
});
