// The Hasheous dumps the catalogue build reads for ids alone, on platforms whose games come from
// elsewhere (`scripts/hasheous-ids.ts`).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { hasheousIdDumps } from "../scripts/hasheous-ids.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";

describe("Hasheous dumps read for ids", () => {
  it("name only platforms the build imports from MAME or libretro", () => {
    for (const platform of PINNED_PLATFORMS) {
      const dumps = hasheousIdDumps(platform.slug);
      if (dumps.length === 0) continue;
      assert.notEqual(platform.authority, "hasheous", `${platform.slug} already reads its own Hasheous dump`);
      assert.ok(platform.url !== null, `${platform.slug} is built`);
    }
  });

  it("are Hasheous's dump URLs, escaped", () => {
    assert.deepEqual(hasheousIdDumps("g-and-w"), ["https://hasheous.org/api/v1/Dumps/platforms/Nintendo%20Game%20%26%20Watch.zip"]);
    assert.deepEqual(hasheousIdDumps("snes"), []);
  });
});
