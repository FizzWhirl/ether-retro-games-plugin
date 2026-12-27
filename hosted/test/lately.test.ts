import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { lately } from "../src/remembered.ts";

describe("lately", () => {
  it("answers the last few names without reading again, and reads one it has let go", () => {
    const read: string[] = [];
    const upper = lately((name) => (read.push(name), name.toUpperCase()), 2);
    assert.deepEqual(["a", "b", "a", "b"].map(upper), ["A", "B", "A", "B"]);
    assert.deepEqual(read, ["a", "b"]);
    assert.deepEqual(["c", "b", "a"].map(upper), ["C", "B", "A"]);
    assert.deepEqual(read, ["a", "b", "c", "a"]);
  });
});
