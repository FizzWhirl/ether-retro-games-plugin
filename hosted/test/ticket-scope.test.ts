// The scope a stream ticket carries (`sources/ticket-scope.ts`): what the RomM routes mint is what the
// resolve and its job read back, and a string this plugin did not mint is the unscoped game.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { QUICKER_SOURCE, WHOLE_SOURCE, readScope, scopeSource, type TicketScope } from "../src/sources/ticket-scope.ts";

describe("a ticket's scope", () => {
  it("reads back as the scope it was minted for", () => {
    const scopes: Array<Exclude<TicketScope, { kind: "game" }>> = [
      { kind: "quicker", size: null },
      { kind: "quicker", size: 324_600_000 },
      { kind: "whole", disc: null },
      { kind: "whole", disc: 2 },
      { kind: "extra", at: 0 },
      { kind: "extra", at: 12 },
    ];
    for (const scope of scopes) assert.deepEqual(readScope(scopeSource(scope)), scope, scopeSource(scope));
  });

  it("keeps the strings Ether already holds in tickets", () => {
    assert.equal(scopeSource({ kind: "quicker", size: null }), "quicker");
    assert.equal(QUICKER_SOURCE, "quicker");
    assert.equal(scopeSource({ kind: "whole", disc: null }), "archive");
    assert.equal(WHOLE_SOURCE, "archive");
    assert.equal(scopeSource({ kind: "whole", disc: 3 }), "archive:3");
    assert.equal(scopeSource({ kind: "extra", at: 4 }), "extra:4");
  });

  it("is the unscoped game for no source or one this plugin did not mint", () => {
    for (const source of [undefined, null, 7, "", "archive:", "archive:x", "quick", "something"]) {
      assert.deepEqual(readScope(source), { kind: "game" }, String(source));
    }
  });

  it("is an extra the resolve refuses when it names no number", () => {
    assert.deepEqual(readScope("extra:"), { kind: "extra", at: null });
    assert.deepEqual(readScope("extra:one"), { kind: "extra", at: null });
  });
});
