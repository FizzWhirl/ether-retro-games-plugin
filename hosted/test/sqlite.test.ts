// The read-only SQLite reader, checked against a database SQLite wrote.
//
// A fixture built by `node:sqlite` and read back through `ByteSource` is the only test that can
// catch the format mistakes that matter: page 1's header sitting 100 bytes in, the rowid-alias
// column being NULL in the record, local payload versus overflow, and signed widths. A
// hand-written fixture would only prove the reader agrees with itself.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import {
  looksLikeSqlite,
  SqliteFileError,
  SqliteReader,
  type ByteSource,
} from "../scripts/sqlite.ts";

/** The host caps every range read at 1 MiB. */
const MAX_READ = 1 << 20;

/** Big enough that at 512 bytes per page it cannot fit locally and needs an overflow chain. */
const BIG_TEXT = "x".repeat(50 * 1024);

let dir = "";
let file = new Uint8Array(0);

function sourceOf(bytes: Uint8Array): ByteSource {
  return (offset, length) => {
    if (offset < 0 || length <= 0) throw new Error(`bad range ${offset}+${length}`);
    if (length > MAX_READ) throw new Error(`read of ${length} bytes exceeds the host cap`);
    return bytes.subarray(offset, offset + length);
  };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "ether-sqlite-"));
  const path = join(dir, "fixture.sqlite");
  const db = new DatabaseSync(path);
  try {
    // 512 is the smallest legal page size; every table then spans several pages, so interior
    // b-tree pages appear in a fixture small enough to read.
    db.exec("PRAGMA page_size = 512");
    db.exec(`CREATE TABLE mixed (
      id INTEGER PRIMARY KEY,
      name TEXT,
      score REAL,
      note TEXT,
      small INTEGER,
      negative INTEGER,
      huge INTEGER,
      four INTEGER,
      data BLOB
    )`);
    db.prepare(
      `INSERT INTO mixed (id, name, score, note, small, negative, huge, four, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      1,
      "Tetris",
      0.75,
      null,
      300,
      -70000,
      5_000_000_000_000,
      2_000_000_000,
      Uint8Array.from([0, 1, 2, 255]),
    );

    db.exec("CREATE TABLE many (id INTEGER PRIMARY KEY, label TEXT)");
    const insert = db.prepare("INSERT INTO many (label) VALUES (?)");
    db.exec("BEGIN");
    for (let i = 0; i < 3000; i += 1) insert.run(`row-${i}`);
    db.exec("COMMIT");

    db.exec("CREATE TABLE big (id INTEGER PRIMARY KEY, body TEXT)");
    db.prepare("INSERT INTO big (body) VALUES (?)").run(BIG_TEXT);

    db.exec("CREATE TABLE empty (a TEXT, b INTEGER)");
  } finally {
    db.close();
  }
  file = await readFile(path);
});

after(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

describe("opening a database", () => {
  it("reads the header, page size and schema", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    assert.equal(looksLikeSqlite(file.subarray(0, 100)), true);
    assert.equal(reader.pageSize, 512);
    assert.equal(reader.usableSize, 512);
    assert.ok(reader.pageCount > 10, "3000 rows cannot fit in a handful of 512-byte pages");
    assert.deepEqual((await reader.tables()).sort(), ["big", "empty", "many", "mixed"]);
  });

  it("rejects a file that is not SQLite, with a named error", async () => {
    const junk = new Uint8Array(4096).fill(0x41);
    await assert.rejects(
      SqliteReader.open(sourceOf(junk)),
      (error: unknown) =>
        error instanceof SqliteFileError && /SQLite format 3/.test(error.message),
    );
  });

  it("rejects a file that ends in the middle of page 1", async () => {
    const truncated = file.subarray(0, 150);
    await assert.rejects(
      async () => {
        const reader = await SqliteReader.open(sourceOf(truncated));
        await reader.tables();
      },
      (error: unknown) => error instanceof SqliteFileError && /truncated/.test(error.message),
    );
  });

  it("names a missing table instead of returning no rows", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    await assert.rejects(
      reader.columns("nope"),
      (error: unknown) => error instanceof SqliteFileError && /no such table/.test(error.message),
    );
  });
});

describe("reading records", () => {
  it("decodes TEXT, INTEGER, REAL, NULL and BLOB values", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    const [row] = await reader.scan("mixed");
    assert.ok(row);

    // `id` is `INTEGER PRIMARY KEY`: SQLite stores NULL in the record and the rowid is the value.
    assert.equal(row["id"], 1);
    assert.equal(row["name"], "Tetris");
    assert.equal(row["score"], 0.75);
    assert.equal(row["note"], null);
    assert.equal(row["small"], 300); // 2-byte signed
    assert.equal(row["negative"], -70000); // 3-byte signed, sign-extended
    assert.equal(row["huge"], 5_000_000_000_000); // 6-byte signed
    assert.equal(row["four"], 2_000_000_000); // 4-byte signed
    assert.deepEqual(row["data"], Uint8Array.from([0, 1, 2, 255]));
  });

  it("walks interior pages and keeps rowid order", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    const rows = await reader.scan("many");
    assert.equal(rows.length, 3000);
    assert.equal(rows[0]?.["id"], 1);
    assert.equal(rows[0]?.["label"], "row-0");
    assert.equal(rows[2999]?.["id"], 3000);
    assert.equal(rows[2999]?.["label"], "row-2999");
  });

  it("reassembles a payload from its overflow chain", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    const [row] = await reader.scan("big");
    assert.ok(row);
    assert.equal(row["body"], BIG_TEXT);
  });

  it("reads an empty table as zero rows with its columns intact", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    assert.deepEqual(await reader.columns("empty"), ["a", "b"]);
    assert.deepEqual(await reader.scan("empty"), []);
  });

  it("matches a table name case-insensitively, as SQLite does", async () => {
    const reader = await SqliteReader.open(sourceOf(file));
    assert.deepEqual(await reader.columns("MIXED"), [
      "id",
      "name",
      "score",
      "note",
      "small",
      "negative",
      "huge",
      "four",
      "data",
    ]);
  });
});

describe("page caching", () => {
  it("reads each page once, so a second scan costs no host call", async () => {
    let reads = 0;
    const counting: ByteSource = (offset, length) => {
      reads += 1;
      return sourceOf(file)(offset, length);
    };
    const reader = await SqliteReader.open(counting);
    await reader.scan("mixed");
    const afterFirst = reads;
    assert.ok(afterFirst > 1);
    await reader.scan("mixed");
    assert.equal(reads, afterFirst, "the pages a scan already read must come from the cache");
  });
});
