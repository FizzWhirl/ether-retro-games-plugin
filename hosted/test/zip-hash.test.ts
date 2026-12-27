// A ZIP save's content hash, against RomM's rule (`assets_handler.py`, `hash_zip_contents`).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { saveStore } from "../src/intake/keepsakes.ts";
import { MAX_HASHED_MEMBERS, zipHash } from "../src/intake/zip-hash.ts";
import { md5, sha256, zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { SIGNED_IN } from "./signed-in.ts";

const text = (value: string) => new TextEncoder().encode(value);
const FILES = [
  { name: "ULUS10041/", data: text("") },
  { name: "ULUS10041/b.bin", data: text("two") },
  { name: "ULUS10041/PARAM.SFO", data: text("one") },
  { name: "ULUS10041/empty", data: text("") },
  { name: "ULUS10041/\u{1F3AE}.bin", data: text("astral") },
  { name: "ULUS10041/\uFF21.bin", data: text("wide") },
];
/** RomM's answer, worked out here the long way. */
const EXPECTED = createHash("md5")
  .update(
    FILES.filter((file) => !file.name.endsWith("/"))
      .sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))
      .map((file) => `${file.name}:${md5(file.data)}`)
      .join("\n"),
  )
  .digest("hex");

describe("an uploaded ZIP's hash", () => {
  it("is RomM's, whatever order or compression it was zipped with, and leaves nothing in the cache", async () => {
    const host = new MemoryHost();
    for (const files of [FILES, [...FILES].reverse(), FILES.map((file) => ({ ...file, method: "store" as const }))]) {
      assert.equal(await zipHash(host, host.stage(zipBuild(files))), EXPECTED);
    }
    for (const file of FILES) await assert.rejects(async () => await host.cache.stat(`blob:${sha256(file.data)}`), /not found/, file.name);
  });

  it("is the same of small files, read together, and of large ones, which Ether hashes", async () => {
    const host = new MemoryHost();
    const files = Array.from({ length: 200 }, (_, at) => ({ name: `S/${String(at).padStart(3, "0")}`, data: new Uint8Array(at % 50 === 0 ? 40_000 : 30_000).fill(at) }));
    let extracted = 0;
    let read = 0;
    const { extract, read: readAll } = host.archive;
    host.archive.extract = (...args) => ((extracted += 1), extract.apply(host.archive, args));
    host.archive.read = (...args) => ((read += 1), readAll.apply(host.archive, args));
    const expected = createHash("md5").update(files.map((file) => `${file.name}:${md5(file.data)}`).join("\n")).digest("hex");
    assert.equal(await zipHash(host, host.stage(zipBuild(files))), expected);
    // 139 of the small ones are the 4 MiB hashed here.
    assert.deepEqual([read, extracted], [1, 200 - 139]);
  });

  it("is not taken of one with an encrypted member, which Ether will not list", async () => {
    const host = new MemoryHost();
    const zip = zipBuild(FILES);
    for (let at = 0; at < zip.length - 4; at += 1) if (zip[at] === 0x50 && zip[at + 1] === 0x4b && zip[at + 2] === 1 && zip[at + 3] === 2) zip[at + 8]! |= 1;
    const staged = host.stage(zip);
    await assert.rejects(async () => await host.archive.list(staged.ref), /encrypted or unsupported/);
    assert.equal(await zipHash(host, staged), null);
  });

  it("is not taken of a file that only ends in a ZIP, is no ZIP, is damaged, or holds too many files", async () => {
    const host = new MemoryHost();
    const zip = zipBuild(FILES);
    const after = new Uint8Array([...text("an emulator's own state"), ...zip]);
    const many = zipBuild(Array.from({ length: MAX_HASHED_MEMBERS + 1 }, (_, at) => ({ name: `${at}`, data: text("x") })));
    for (const bytes of [after, text("a plain battery save, no archive"), zip.subarray(0, 60), many]) {
      assert.equal(await zipHash(host, host.stage(bytes)), null);
    }
  });

  it("makes the same folder zipped again the save already held, and replaced bytes carry it too", async () => {
    const host = new MemoryHost();
    const saves = saveStore(host, SIGNED_IN);
    const put = (files: typeof FILES) => saves.put({ romId: 7, fileName: "save.zip", slot: "autosave", staged: host.stage(zipBuild(files)) });
    const first = await put(FILES);
    assert.equal(first.contentHash, EXPECTED);
    assert.equal((await put(FILES.map((file) => ({ ...file, method: "store" as const })))).id, first.id);
    assert.equal((await saves.list()).length, 1);
    assert.equal((await saves.replace(first.id, { staged: host.stage(zipBuild(FILES)) }))?.contentHash, EXPECTED);
  });
});
