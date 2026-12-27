// The packed index format, pinned to frozen bytes.
//
// `golden/packed.json` was produced by the Python packer this plugin was ported from
// (deleted with the sidecar, ADR-0009). It is no longer regenerated: it is a frozen
// record of the on-disk format, so an install's existing index stays readable. This
// test packs the same fixture and compares base64.
//
// A failure means the format changed. If that was intended, existing installs need a
// re-import, and the golden must be rewritten from `packRecords` deliberately.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PackedIndex, packRecords } from "../src/packed.ts";

interface Golden {
  entryBytes: { sha1: number; crc32: number };
  records: Array<{ sha1: string; crc32: string | null; size: number | null }>;
  sha1Base64: string;
  crc32Base64: string;
  sha1Records: number;
  crc32Records: number;
  sha1Duplicates: number;
}

const golden = JSON.parse(
  readFileSync(new URL("./golden/packed.json", import.meta.url), "utf8"),
) as Golden;

test("the golden pins the entry sizes of the stored format", () => {
  assert.equal(golden.entryBytes.sha1, 28);
  assert.equal(golden.entryBytes.crc32, 12);
});

test("packing the same records produces the frozen bytes", () => {
  const packed = packRecords(
    golden.records.map((record) => ({
      sha1: record.sha1,
      crc32: record.crc32 ?? undefined,
      size: record.size,
    })),
  );
  const sha1 = Buffer.from(packed.sha1).toString("base64");
  const crc32 = Buffer.from(packed.crc32).toString("base64");
  assert.equal(sha1, golden.sha1Base64, "sha1 table differs from the Python packer");
  assert.equal(crc32, golden.crc32Base64, "crc32 table differs from the Python packer");
});

test("the reader agrees with Python about counts and duplicates", () => {
  const packed = packRecords(
    golden.records.map((record) => ({
      sha1: record.sha1,
      crc32: record.crc32 ?? undefined,
      size: record.size,
    })),
  );
  assert.equal(new PackedIndex(packed.sha1, "sha1").length, golden.sha1Records);
  assert.equal(new PackedIndex(packed.crc32, "crc32").length, golden.crc32Records);
  assert.equal(packed.sha1Duplicates, golden.sha1Duplicates);
});

test("a table written by Python is readable here", () => {
  // The reverse direction: decode the golden rather than a locally packed table,
  // so the reader is exercised against bytes it did not produce.
  const sha = new PackedIndex(new Uint8Array(Buffer.from(golden.sha1Base64, "base64")), "sha1");
  const crc = new PackedIndex(new Uint8Array(Buffer.from(golden.crc32Base64, "base64")), "crc32");

  const unknownSize = sha.get("ff".repeat(20));
  assert.ok(unknownSize, "a record packed by Python must be findable here");
  assert.equal(unknownSize.size, null, "0xFFFFFFFF must decode as unknown, not as 4 GiB");

  const byCrc = crc.getByCrc32("00000001");
  assert.ok(byCrc);
  assert.equal(byCrc.size, null);
});
