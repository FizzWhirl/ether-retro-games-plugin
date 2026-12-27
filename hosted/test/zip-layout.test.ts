// The stored-ZIP layout of a multi-file set. Checked by assembling real ZIPs from the segments and
// reading them back the way an unzip tool does: end record → central directory → local headers →
// data, with every CRC recomputed.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32 as zlibCrc32 } from "node:zlib";

import { canLayOut, playlistFiles, setLayout, setLayoutSizes, storedZipLayout, type ZipFileEntry, type ZipLayout } from "../src/sources/zip-layout.ts";

function file(name: string, fill: number, size: number): { entry: ZipFileEntry; bytes: Uint8Array } {
  const bytes = new Uint8Array(size).fill(fill);
  return { entry: { name, size, crc32: zlibCrc32(bytes).toString(16).padStart(8, "0") }, bytes };
}

function assemble(layout: ZipLayout, contents: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(layout.size);
  let at = 0;
  for (const segment of layout.segments) {
    const bytes = segment.kind === "bytes" ? segment.bytes : contents[segment.index]!;
    if (segment.kind === "file") assert.equal(bytes.length, segment.size);
    out.set(bytes, at);
    at += bytes.length;
  }
  assert.equal(at, layout.size, "the segments add up to the declared size");
  return out;
}

/** What an unzip tool sees: each entry's name and data, located through the central directory. */
function readZip(zip: Uint8Array): Array<{ name: string; data: Uint8Array }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, "end of central directory at the end");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out: Array<{ name: string; data: Uint8Array }> = [];
  for (let i = 0; i < count; i += 1) {
    assert.equal(view.getUint32(at, true), 0x02014b50, "central entry signature");
    assert.equal(view.getUint16(at + 10, true), 0, "stored");
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    assert.equal(view.getUint32(local, true), 0x04034b50, `local header for ${name}`);
    assert.equal(view.getUint32(local + 14, true), crc, "local and central CRC agree");
    const localName = view.getUint16(local + 26, true);
    const localExtra = view.getUint16(local + 28, true);
    const start = local + 30 + localName + localExtra;
    const data = zip.subarray(start, start + size);
    assert.equal(zlibCrc32(data) >>> 0, crc, `CRC of ${name}`);
    out.push({ name, data });
    at += 46 + nameLength + extraLength;
  }
  return out;
}

describe("a stored ZIP laid out as parts", () => {
  it("reads back every file intact, with headers between the files", () => {
    const a = file("Game (Disc 1).bin", 1, 5000);
    const b = file("Game (Disc 2).bin", 2, 3000);
    const layout = storedZipLayout([a.entry, b.entry]);
    assert.deepEqual(
      layout.segments.map((segment) => segment.kind),
      ["bytes", "file", "bytes", "file", "bytes"],
      "a header before each file, one tail",
    );
    const entries = readZip(assemble(layout, [a.bytes, b.bytes]));
    assert.deepEqual(entries.map((entry) => entry.name), ["Game (Disc 1).bin", "Game (Disc 2).bin"]);
    assert.deepEqual(entries[0]!.data, a.bytes);
    assert.deepEqual(entries[1]!.data, b.bytes);
  });

  it("adds the playlist RomM adds, listing discs in order", () => {
    const d2 = file("FF7 (USA) (Disc 2).cue", 3, 100);
    const d1 = file("FF7 (USA) (Disc 1).cue", 4, 100);
    const track = file("FF7 (USA) (Disc 1) (Track 1).bin", 5, 4000);
    const layout = setLayout("FF7 (USA)", [d2.entry, d1.entry, track.entry])!;
    const entries = readZip(assemble(layout, [d2.bytes, d1.bytes, track.bytes]));
    const playlist = entries.find((entry) => entry.name === "FF7 (USA).m3u")!;
    assert.equal(new TextDecoder().decode(playlist.data), "FF7 (USA) (Disc 1).cue\nFF7 (USA) (Disc 2).cue", "sheets, not their tracks");
  });

  it("adds no playlist when the set has one", () => {
    const list = file("Game.m3u", 6, 20);
    const disc = file("Game (Disc 1).chd", 7, 50);
    const layout = setLayout("Game", [list.entry, disc.entry])!;
    assert.equal(readZip(assemble(layout, [list.bytes, disc.bytes])).length, 2);
  });

  it("is the same bytes every time, so publisher, resolver and route agree without storing it", () => {
    const a = file("x.bin", 1, 10);
    assert.deepEqual(storedZipLayout([a.entry]), storedZipLayout([a.entry]));
  });

  it("refuses a set it cannot describe: a file with no CRC-32 or no size", () => {
    assert.equal(canLayOut([{ name: "a.bin", size: 10, crc32: "" }]), false);
    assert.equal(canLayOut([{ name: "a.bin", size: 0, crc32: "deadbeef" }]), false);
    assert.equal(setLayout("x", [{ name: "a.bin", size: 10, crc32: "" }]), null);
  });

  it("switches to ZIP64 for a file of 4 GiB or more", () => {
    const big: ZipFileEntry = { name: "Game (Disc 1).iso", size: 4_700_000_000, crc32: "0badf00d" };
    const layout = storedZipLayout([big]);
    const header = (layout.segments[0] as { bytes: Uint8Array }).bytes;
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    assert.equal(view.getUint16(4, true), 45, "version needed 4.5");
    assert.equal(view.getUint32(18, true), 0xffffffff, "32-bit size saturated");
    const extraAt = 30 + view.getUint16(26, true);
    assert.equal(view.getUint16(extraAt, true), 0x0001, "ZIP64 extra field");
    assert.equal(Number(view.getBigUint64(extraAt + 4, true)), 4_700_000_000);
    const tail = (layout.segments[2] as { bytes: Uint8Array }).bytes;
    const t = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    assert.equal(t.getUint32(tail.length - 22, true), 0x06054b50);
    assert.equal(t.getUint32(tail.length - 22 - 20, true), 0x07064b50, "ZIP64 locator before the end record");
    assert.equal(layout.size, layout.segments.reduce((sum, s) => sum + (s.kind === "bytes" ? s.bytes.length : s.size), 0));
  });
});

describe("the playlist rule", () => {
  it("orders numbered discs first, then the rest by name", () => {
    assert.deepEqual(playlistFiles(["b (Disc 2).chd", "a.chd", "b (Disc 1).chd"]), ["b (Disc 1).chd", "b (Disc 2).chd", "a.chd"]);
  });
});

describe("a set kept zipped", () => {
  it("is laid out with its files and no playlist, the sizes agreeing with the bytes", () => {
    // An emulator opens an arcade set as the archive (ADR-0058): a playlist in it is one file more
    // than the set has.
    const files: ZipFileEntry[] = [
      { name: "040-p1.p1", size: 1048576, crc32: "6dde02c2" },
      { name: "040-s1.s1", size: 131072, crc32: "cd9802a3" },
    ];
    const flat = setLayout("sengoku2", files, false)!;
    const listed = setLayout("sengoku2", files)!;
    assert.ok(flat.size < listed.size, "no sengoku2.m3u");
    const tail = flat.segments.slice(-1)[0] as { kind: "bytes"; bytes: Uint8Array };
    assert.ok(!new TextDecoder("latin1").decode(tail.bytes).includes(".m3u"));
    assert.deepEqual(
      setLayoutSizes("sengoku2", files, false)!.map((segment) => segment.size),
      flat.segments.map((segment) => (segment.kind === "bytes" ? segment.bytes.length : segment.size)),
    );
  });
});
