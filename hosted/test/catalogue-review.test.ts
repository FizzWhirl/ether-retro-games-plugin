// What a new catalogue build gives Claude Code or a person to look at (scripts/catalogue-review.ts).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Change } from "../scripts/catalogue-guard.ts";
import { changes, isSuspicious } from "../scripts/catalogue-review.ts";
import type { StoredGame } from "../src/sources/store.ts";

const game = (title: string, sha1: string, altSha1: string[] = []): StoredGame => ({
  id: 1,
  title,
  parts: [{ rom: `${title}.bin`, size: 1, sha1, crc32: "00000000", region: "", revision: "", altSha1 }],
});
const change = (field: string, before: number | null, after: number | null, regression = false): Change => ({ slug: "nes", field, before, after, regression, accepted: false });

describe("the platforms to look at", () => {
  it("are those a quarter of the way to the guard's threshold, and those past it", () => {
    assert.equal(isSuspicious(change("games", 1000, 987)), true, "13 gone, 1.3%");
    assert.equal(isSuspicious(change("games", 1000, 995)), false, "5 gone");
    assert.equal(isSuspicious(change("games", 1000, 1015)), true, "15 more");
    assert.equal(isSuspicious(change("games", 1000, 1010)), false, "10 more");
    assert.equal(isSuspicious(change("labels missing", 10, 13)), true);
    assert.equal(isSuspicious(change("platform", 3, null, true)), true);
    assert.equal(isSuspicious(change("En-ROMs", 0, 400)), false, "a source the last build did not have");
  });

  it("show what became of each file", () => {
    const before = [game("Kept (USA)", "a"), game("Lost (USA)", "b"), game("Twin (Europe)", "c"), game("Old Name", "d")];
    const after = [game("Kept (USA)", "a", ["c"]), game("New Name", "d"), game("Fresh (Japan)", "e")];
    assert.deepEqual(changes(before, after), {
      gone: ["Lost (USA)"],
      joined: ["Twin (Europe) -> Kept (USA)"],
      renamed: ["Old Name -> New Name"],
      new: ["Fresh (Japan)"],
    });
  });
});
