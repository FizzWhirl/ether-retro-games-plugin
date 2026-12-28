// A ZIP of 65,535 members or more keeps its count in the ZIP64 records. Hasheous's C64 dump has 169,300
// members, and the build read only the first 65,535 of them, which ones following the order the source
// listed them in: games lost their ids at IGDB and the rest between two builds of the same files.
import assert from "node:assert/strict";
import { test } from "node:test";

import { zipBuild, zipDirectory, zipMemberBytes } from "../src/testing/digest.ts";

test("a directory past 65,535 members is read whole", () => {
  const entries = Array.from({ length: 70_000 }, (_, at) => ({ name: `member ${at}.json`, data: new Uint8Array([at % 251]), method: "store" as const }));
  const zip = zipBuild(entries);
  const records = zipDirectory(zip);
  assert.equal(records.length, 70_000);
  assert.equal(records[69_999]!.name, "member 69999.json");
  assert.deepEqual([...zipMemberBytes(zip, 69_999)], [69_999 % 251]);
});

test("a directory under 65,535 members is unchanged", () => {
  const zip = zipBuild([{ name: "a.json", data: new Uint8Array([1]) }]);
  assert.equal(zipDirectory(zip).length, 1);
});
