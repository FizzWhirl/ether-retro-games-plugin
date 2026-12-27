/**
 * Numbers written for a person (`src/numbers.ts`).
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { grouped, sizeWords } from "../src/numbers.ts";

describe("a number written for a person", () => {
  it("has thousands separators without the host's locale data", () => {
    assert.equal(grouped(22419), "22,419");
    assert.equal(grouped(1_000_000), "1,000,000");
    assert.equal(grouped(999), "999");
    assert.equal(grouped(0), "0");
    assert.equal(grouped(-1234), "-1,234");
  });

  it("gives a size in the unit a person reads", () => {
    assert.equal(sizeWords(15_405_154_304), "14.35 GiB");
    assert.equal(sizeWords(20 * 1024 * 1024), "20.0 MiB");
  });

  it("is never left to the engine's locale data, which Ether's guest does not have", () => {
    // Node formats by locale and QuickJS does not, so no message test can see the difference: seen
    // 2026-12-01 as "read 20300 of 22419 members" in the plugin log (`docs/upstream/contract.md`,
    // `toLocaleString`). The whole `toLocale…` family and `Intl` read the same missing data.
    const banned = /\.toLocale(?:String|DateString|TimeString|UpperCase|LowerCase)\(|\bIntl\./;
    const root = new URL("../src/", import.meta.url);
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => readFileSync(new URL(file, root), "utf8").split("\n").some((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && banned.test(line)));
    assert.deepEqual(offenders, [], "format it in src/numbers.ts instead");
  });
});
