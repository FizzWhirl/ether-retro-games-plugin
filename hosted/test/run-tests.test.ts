// The shares CI runs the tests in (scripts/run-tests.ts): a file in none of them would never be run.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { shares, testFiles } from "../scripts/run-tests.ts";

describe("the tests in shares", () => {
  it("hold every file once, one with no time yet too", () => {
    const files = testFiles();
    assert.ok(files.includes("test/run-tests.test.ts"));
    for (const count of [1, 3, 5]) {
      const held = shares(files, { [files[0]!]: 500 }, count);
      assert.equal(held.length, count);
      assert.ok(held.every((share) => share.length > 0), "an empty share would run every file Node finds");
      assert.deepEqual(held.flat().sort(), files);
    }
  });

  it("take about as long as each other", () => {
    assert.deepEqual(shares(["a", "b", "c", "d"], { a: 10, b: 9, c: 5, d: 4 }, 2), [["a", "d"], ["b", "c"]]);
  });
});
