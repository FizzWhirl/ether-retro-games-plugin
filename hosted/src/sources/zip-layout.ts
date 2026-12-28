// A stored ZIP of a multi-file set, laid out as parts Ether can stream in order.
//
// **Why this exists.** A RomM client downloads a multi-file game as one ZIP of the set: Grout fetches
// the game's `fs_name` and hands the reply to `archive.Unzip` (`download/extract.go`), and real RomM
// builds that ZIP on the fly with nginx `mod_zip`, adding `<fs_name>.m3u` when the set has no
// playlist (`backend/endpoints/roms/__init__.py`, RomM 5.4.1). Ether has no archive writer, but it
// does stream a multi-part item's parts in order as one byte-rangeable stream (v0.3.15, ether#576).
//
// A *stored* (uncompressed) ZIP is exactly such a sequence: a local header, the file's bytes, the
// next header, the next file, …, then a central directory. Every header byte is computable from what
// the DAT already says — each file's name, size and CRC-32 — so the plugin writes only the headers
// (a few hundred bytes) and Ether streams the files from wherever they resolve. No game byte passes
// through the guest, and the whole download keeps Range support.
//
// The layout is deterministic: a fixed timestamp, UTF-8 names, ZIP64 only where a size, an offset or
// the entry count needs it. Recomputing it anywhere gives the same bytes, which is what lets the
// publisher, the resolver and the RomM route agree without storing it.

import { utf8Encode, utf8Length } from "./bytes.ts";
import type { ReleaseKind } from "./release-kinds.ts";
import { extensionOf } from "./names.ts";

/** One file of the set, as the DAT describes it. */
export interface ZipFileEntry {
  name: string;
  size: number;
  /** The DAT's CRC-32, as eight hex digits. */
  crc32: string;
}

/** One part of the stream: bytes the plugin supplies, or a file of the set. */
export type ZipSegment = { kind: "bytes"; bytes: Uint8Array } | { kind: "file"; index: number; size: number };

export interface ZipLayout {
  segments: ZipSegment[];
  /** The ZIP's total size. */
  size: number;
}

/** A playlist added to the set, as RomM does when the set carries none. */
export interface ZipExtra {
  name: string;
  bytes: Uint8Array;
}

const U32_MAX = 0xffffffff;
const U16_MAX = 0xffff;
/** 1980-01-01 00:00, the earliest DOS date: fixed, so the bytes never depend on when they were built. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
/** Bit 11: the name is UTF-8. */
const FLAG_UTF8 = 0x0800;
/** A regular file, mode 0644, in the high half of the external attributes (Unix host). */
const EXTERNAL_ATTR = (0o100644 << 16) >>> 0;
const VERSION_MADE_BY_UNIX = 3 << 8;

/** Eight hex digits. Hoisted: a literal in the loop is a new `RegExp` object per evaluation. */
const CRC32_TEXT = /^[0-9a-fA-F]{8}$/;

/** Whether a set can be laid out: every file has a name, a size and a CRC-32 to put in its header. */
export function canLayOut(files: ReadonlyArray<ZipFileEntry>): boolean {
  if (files.length === 0) return false;
  for (const file of files) {
    if (!(file.name !== "" && file.size > 0 && CRC32_TEXT.test(file.crc32))) return false;
  }
  return true;
}

/**
 * The stored ZIP of `files` (and `extra`, appended last), as segments in stream order.
 *
 * Adjacent byte segments are merged, so a set of n files is n file segments and n + 1 byte segments:
 * a header before each file, and one tail holding the playlist, the central directory and the end
 * records.
 */
export function storedZipLayout(files: ReadonlyArray<ZipFileEntry>, extra?: ZipExtra): ZipLayout {
  if (!canLayOut(files)) throw new Error("every file needs a name, a size and a CRC-32 to be laid out");
  const segments: ZipSegment[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  let pending: Uint8Array[] = [];

  const flushBytes = (): void => {
    if (pending.length === 0) return;
    segments.push({ kind: "bytes", bytes: concat(pending) });
    pending = [];
  };

  files.forEach((file, index) => {
    const name = utf8Encode(file.name);
    const crc = parseInt(file.crc32, 16) >>> 0;
    const header = localHeader(name, crc, file.size);
    central.push(centralEntry(name, crc, file.size, offset));
    pending.push(header);
    offset += header.length;
    flushBytes();
    segments.push({ kind: "file", index, size: file.size });
    offset += file.size;
  });

  if (extra !== undefined) {
    const name = utf8Encode(extra.name);
    const crc = crc32(extra.bytes);
    const header = localHeader(name, crc, extra.bytes.length);
    central.push(centralEntry(name, crc, extra.bytes.length, offset));
    pending.push(header, extra.bytes);
    offset += header.length + extra.bytes.length;
  }

  const directory = concat(central);
  const count = central.length;
  pending.push(directory);
  const directoryOffset = offset;
  offset += directory.length;
  const zip64 = count >= U16_MAX || directory.length >= U32_MAX || directoryOffset >= U32_MAX;
  if (zip64) {
    const recordOffset = offset;
    const record = zip64EndRecord(count, directory.length, directoryOffset);
    pending.push(record, zip64Locator(recordOffset));
    offset += record.length + 20;
  }
  const end = endRecord(count, directory.length, directoryOffset, zip64);
  pending.push(end);
  offset += end.length;
  flushBytes();
  return { segments, size: offset };
}

function localHeader(name: Uint8Array, crc: number, size: number): Uint8Array {
  const big = size >= U32_MAX;
  const extra = big ? zip64Extra([size, size]) : new Uint8Array(0);
  const out = new Writer(30 + name.length + extra.length);
  out.u32(0x04034b50);
  out.u16(big ? 45 : 20); // version needed: 4.5 for ZIP64, else 2.0
  out.u16(FLAG_UTF8);
  out.u16(0); // stored
  out.u16(DOS_TIME);
  out.u16(DOS_DATE);
  out.u32(crc);
  out.u32(big ? U32_MAX : size); // compressed size
  out.u32(big ? U32_MAX : size); // uncompressed size
  out.u16(name.length);
  out.u16(extra.length);
  out.bytes(name);
  out.bytes(extra);
  return out.done();
}

function centralEntry(name: Uint8Array, crc: number, size: number, offset: number): Uint8Array {
  const bigSize = size >= U32_MAX;
  const bigOffset = offset >= U32_MAX;
  // ZIP64 extra fields appear in this order, and only those whose 32-bit field is saturated.
  const fields: number[] = [];
  if (bigSize) fields.push(size, size);
  if (bigOffset) fields.push(offset);
  const extra = fields.length > 0 ? zip64Extra(fields) : new Uint8Array(0);
  const version = bigSize || bigOffset ? 45 : 20;
  const out = new Writer(46 + name.length + extra.length);
  out.u32(0x02014b50);
  out.u16(VERSION_MADE_BY_UNIX | version);
  out.u16(version);
  out.u16(FLAG_UTF8);
  out.u16(0);
  out.u16(DOS_TIME);
  out.u16(DOS_DATE);
  out.u32(crc);
  out.u32(bigSize ? U32_MAX : size);
  out.u32(bigSize ? U32_MAX : size);
  out.u16(name.length);
  out.u16(extra.length);
  out.u16(0); // comment
  out.u16(0); // disk number start
  out.u16(0); // internal attributes
  out.u32(EXTERNAL_ATTR);
  out.u32(bigOffset ? U32_MAX : offset);
  out.bytes(name);
  out.bytes(extra);
  return out.done();
}

function zip64Extra(values: number[]): Uint8Array {
  const out = new Writer(4 + values.length * 8);
  out.u16(0x0001);
  out.u16(values.length * 8);
  for (const value of values) out.u64(value);
  return out.done();
}

function zip64EndRecord(count: number, directorySize: number, directoryOffset: number): Uint8Array {
  const out = new Writer(56);
  out.u32(0x06064b50);
  out.u64(44); // size of the rest of this record
  out.u16(VERSION_MADE_BY_UNIX | 45);
  out.u16(45);
  out.u32(0); // this disk
  out.u32(0); // disk with the directory
  out.u64(count);
  out.u64(count);
  out.u64(directorySize);
  out.u64(directoryOffset);
  return out.done();
}

function zip64Locator(recordOffset: number): Uint8Array {
  const out = new Writer(20);
  out.u32(0x07064b50);
  out.u32(0);
  out.u64(recordOffset);
  out.u32(1); // total disks
  return out.done();
}

function endRecord(count: number, directorySize: number, directoryOffset: number, zip64: boolean): Uint8Array {
  const out = new Writer(22);
  out.u32(0x06054b50);
  out.u16(0);
  out.u16(0);
  out.u16(zip64 ? U16_MAX : count);
  out.u16(zip64 ? U16_MAX : count);
  out.u32(zip64 ? U32_MAX : directorySize);
  out.u32(zip64 ? U32_MAX : directoryOffset);
  out.u16(0); // comment
  return out.done();
}

/** Little-endian writer for a buffer of known size. */
class Writer {
  private readonly buffer: Uint8Array;
  private at = 0;

  constructor(size: number) {
    this.buffer = new Uint8Array(size);
  }

  u16(value: number): void {
    this.buffer[this.at++] = value & 0xff;
    this.buffer[this.at++] = (value >>> 8) & 0xff;
  }

  u32(value: number): void {
    this.u16(value & 0xffff);
    this.u16((value >>> 16) & 0xffff);
  }

  /** A size or offset up to 2^53, written as two 32-bit halves. */
  u64(value: number): void {
    this.u32(value % 0x100000000);
    this.u32(Math.floor(value / 0x100000000));
  }

  bytes(data: Uint8Array): void {
    this.buffer.set(data, this.at);
    this.at += data.length;
  }

  done(): Uint8Array {
    if (this.at !== this.buffer.length) throw new Error(`zip writer: wrote ${this.at} of ${this.buffer.length} bytes`);
    return this.buffer;
  }
}

function concat(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of a small buffer (the playlist): the set's files carry theirs from the DAT. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------------------------
// The playlist, as RomM writes it (`backend/utils/m3u.py`, RomM 5.4.1).

/** Sheets that describe a disc made of tracks. */
const DESCRIPTOR_EXTENSIONS = new Set(["cue", "gdi", "ccd", "mds"]);
/** The tracks a sheet points at: not discs on their own when a sheet is present. */
const COMPANION_EXTENSIONS = new Set(["bin", "raw", "img", "sub", "mdf", "wav", "ogg", "flac", "mp3"]);
const DISC_TAG = /\((?:disc|disk|cd|disque)(?:\s*([0-9]+)[a-z]?|\s+([a-z]))(?:\s+of\s+[0-9]+)?\)/i;

/** The disc a playlist orders a file by: RomM's rule, which reads `(CD 2)` and `(Disc A)` but no tape or side (`discNumber` in `titles.ts` reads those). */
function playlistDisc(name: string): number | null {
  const match = DISC_TAG.exec(name);
  if (!match) return null;
  if (match[1] !== undefined) return Number(match[1]);
  return match[2]!.toLowerCase().charCodeAt(0) - 96;
}

/** The files a playlist lists: discs only, numbered discs first and in order (`playlist_files`). */
export function playlistFiles(names: ReadonlyArray<string>): string[] {
  // Each name's disc number is worked out once, not inside the comparator: a sort asks for it
  // O(n log n) times, and a set of thousands of files (Hasheous files some under one title) made
  // that the largest single cost of publishing its platform.
  return playlistDiscs(names)
    .map((name) => ({ name, disc: playlistDisc(name) }))
    .sort((left, right) => {
      const na = left.disc;
      const nb = right.disc;
      if ((na === null) !== (nb === null)) return na === null ? 1 : -1;
      if (na !== nb) return (na ?? 0) - (nb ?? 0);
      const a = left.name;
      const b = right.name;
      return a < b ? -1 : a > b ? 1 : 0;
    })
    .map((entry) => entry.name);
}

/** The files a playlist lists, in the order given: `playlistFiles` before its sort. */
function playlistDiscs(names: ReadonlyArray<string>): string[] {
  const extensions = names.map(extensionOf);
  const listed = names.map((_, at) => at).filter((at) => extensions[at] !== "m3u");
  const sheeted = listed.some((at) => DESCRIPTOR_EXTENSIONS.has(extensions[at]!));
  return (sheeted ? listed.filter((at) => !COMPANION_EXTENSIONS.has(extensions[at]!)) : listed).map((at) => names[at]!);
}

/**
 * The stored ZIP RomM would serve for a set: its files, plus `<setName>.m3u` listing the discs when
 * the set has no playlist of its own. Null when a file lacks what its header needs.
 */
export function setLayout(setName: string, files: ReadonlyArray<ZipFileEntry>, playlist = true): ZipLayout | null {
  if (!canLayOut(files)) return null;
  const names = files.map((file) => file.name);
  // `playlist` false: a set an emulator loads as the archive itself (ADR-0058), which wants no file
  // in it but the set's own.
  const hasPlaylist = !playlist || names.some((name) => extensionOf(name) === "m3u");
  // A character a device cannot save, or a folder it would unpack into, one for one so the size stays.
  const listName = `${setName.replace(/[\\/:*?"<>|]/g, "-")}.m3u`;
  const extra = hasPlaylist ? undefined : { name: listName, bytes: utf8Encode(playlistFiles(names).join("\n")) };
  return storedZipLayout(files, extra);
}

// ---------------------------------------------------------------------------------------------
// The published parts of a multi-file item: its files, with the ZIP's own bytes between them.

/** One file of a set, as an item's hints carry it. */
export interface SetFile {
  rom: string;
  sha1: string;
  crc32: string;
  size: number;
  /** Other trusted sources' SHA-1s for this file (`StoredPart.altSha1`); a copy matching one verifies. */
  alt?: string[];
  /**
   * The kind of release the game is (`StoredGame.kind`), absent for a plain game: a copy found by name
   * must be of this kind, whatever the file's name says (ADR-0091).
   */
  kind?: ReleaseKind;
  /**
   * The game's MAME short names, its own then its parent's, on a platform that reads a MAME software
   * list: its per-game ZIP there is found by them (ADR-0108).
   */
  sets?: string[];
}

/** A part the plugin answers itself: the `zip`-th run of ZIP bytes (headers, playlist, directory). */
export interface ZipBytesPart {
  size: number;
  zip: number;
}

export type SetPart = SetFile | ZipBytesPart;

export function isZipBytesPart(part: unknown): part is ZipBytesPart {
  return typeof (part as ZipBytesPart | null)?.zip === "number";
}

/**
 * The most bytes the parts may take in an item's hints. Ether refuses hints over 16 KiB
 * (`MaxKindHintsBytes`); the rest of the hints and some margin come out of the difference.
 */
export const SET_PARTS_BUDGET_BYTES = 15_000;

/**
 * A multi-file set's published parts, laid out as the stored ZIP RomM would serve: a header before
 * each file, and one tail with the playlist and the directory.
 *
 * Null — publish the files alone — for a single file, a set whose files lack a size or a CRC-32,
 * or one whose parts would not fit the hints. The publisher and the RomM content route both call
 * this, so they agree on which part is which file without storing anything.
 */
export function setParts(setName: string, files: ReadonlyArray<SetFile>, playlist = true): SetPart[] | null {
  if (files.length < 2) return null;
  // Plain loops rather than `map` callbacks: a 3DS game is eight files, nearly every game of the
  // platform takes this path at every publish, and a callback is the costly part in the guest.
  const entries: ZipFileEntry[] = [];
  for (const file of files) entries.push({ name: file.rom, size: file.size, crc32: file.crc32 });
  const sizes = setLayoutSizes(setName, entries, playlist);
  if (sizes === null) return null;
  let run = 0;
  const parts: SetPart[] = [];
  for (const segment of sizes) {
    parts.push(segment.kind === "file" ? { ...files[segment.index]! } : { size: segment.size, zip: run++ });
  }
  return fitsHints(parts) ? parts : null;
}

/**
 * {@link setLayout}'s segments with only their sizes, worked out without writing a byte.
 *
 * **A published item needs the ZIP's shape, not its bytes.** `setParts` used to build every header,
 * the directory and the playlist's CRC-32 — a byte at a time — to read back their lengths, for every
 * multi-file game of a platform at every publish: most of what publishing a 3DS-sized platform cost
 * in the guest. Every length here is the one `storedZipLayout` writes (`zip-layout.test.ts` holds the
 * two to each other, ZIP64 cases included); the resolver still builds the real bytes (`zipBytes`).
 */
export function setLayoutSizes(
  setName: string,
  files: ReadonlyArray<ZipFileEntry>,
  playlist = true,
): Array<{ kind: "bytes"; size: number } | { kind: "file"; index: number; size: number }> | null {
  if (!canLayOut(files)) return null;
  const segments: Array<{ kind: "bytes"; size: number } | { kind: "file"; index: number; size: number }> = [];
  let offset = 0;
  let directory = 0;
  const entry = (nameBytes: number, size: number): number => {
    const bigSize = size >= U32_MAX;
    const fields = (bigSize ? 2 : 0) + (offset >= U32_MAX ? 1 : 0);
    directory += 46 + nameBytes + (fields > 0 ? 4 + fields * 8 : 0);
    return 30 + nameBytes + (bigSize ? 20 : 0);
  };
  // Loops, and each name's extension and encoded length worked out once: the playlist's length is
  // the same names' lengths again. See `setParts` for why callbacks are avoided here.
  const extensions: string[] = [];
  const nameBytes: number[] = [];
  let hasPlaylist = !playlist;
  let sheeted = false;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]!;
    const extension = extensionOf(file.name);
    extensions.push(extension);
    if (extension === "m3u") hasPlaylist = true;
    else if (DESCRIPTOR_EXTENSIONS.has(extension)) sheeted = true;
    const bytes = utf8Length(file.name);
    nameBytes.push(bytes);
    const header = entry(bytes, file.size);
    segments.push({ kind: "bytes", size: header });
    offset += header;
    segments.push({ kind: "file", index, size: file.size });
    offset += file.size;
  }
  let tail = 0;
  let count = files.length;
  if (!hasPlaylist) {
    // Only the playlist's length matters here, and order does not change it, so it is not sorted:
    // `utf8Length(playlistDiscs(names).join("\n"))`, from the lengths already known. With no `m3u`
    // in the set every file is listed, less the companions when a sheet is present.
    let playlist = 0;
    let listed = 0;
    for (let index = 0; index < files.length; index += 1) {
      if (sheeted && COMPANION_EXTENSIONS.has(extensions[index]!)) continue;
      playlist += nameBytes[index]!;
      listed += 1;
    }
    if (listed > 1) playlist += listed - 1;
    const header = entry(utf8Length(`${setName}.m3u`), playlist);
    tail += header + playlist;
    offset += header + playlist;
    count += 1;
  }
  const directoryOffset = offset;
  const zip64 = count >= U16_MAX || directory >= U32_MAX || directoryOffset >= U32_MAX;
  tail += directory + (zip64 ? 56 + 20 : 0) + 22;
  segments.push({ kind: "bytes", size: tail });
  return segments;
}

function fitsHints(parts: ReadonlyArray<unknown>): boolean {
  const json = JSON.stringify(parts);
  // No code unit encodes to more than three bytes, so a short enough text fits without measuring.
  return json.length * 3 <= SET_PARTS_BUDGET_BYTES || utf8Length(json) <= SET_PARTS_BUDGET_BYTES;
}

/**
 * The parts an item publishes, and its ZIP name when it is served as one. Every tier fits Ether's
 * 16 KiB hints, because **one item over it fails the whole platform's publish**: measured live, a
 * Commodore PET title whose files alone were too large left the platform unpublished, and every
 * maintenance slice spent itself retrying it.
 *
 * 1. the stored ZIP's parts (`setParts`);
 * 2. the files alone, each served by name;
 * 3. the files without CRC-32 where a SHA-1 identifies them, which is what verification uses first;
 * 4. no parts: the item is listed but cannot be played through Ether, and the resolver says why.
 *
 * The publisher and the RomM content route both call this, so they agree on which part is which.
 */
export function itemParts(
  setName: string,
  files: ReadonlyArray<SetFile>,
  playlist = true,
): { parts: Array<SetPart | Partial<SetFile>>; zipName?: string } {
  const zipped = setParts(setName, files, playlist);
  if (zipped !== null) return { parts: zipped, zipName: setName };
  if (fitsHints(files)) return { parts: [...files] };
  const slim = files.map((file) => (file.sha1 ? { rom: file.rom, sha1: file.sha1, size: file.size, ...(file.alt === undefined ? {} : { alt: file.alt }), ...(file.kind === undefined ? {} : { kind: file.kind }) } : { ...file }));
  if (fitsHints(slim)) return { parts: slim };
  return { parts: [] };
}

/** The bytes of the `zip`-th run of a set's ZIP, recomputed from its files. */
export function zipBytes(setName: string, files: ReadonlyArray<SetFile>, run: number, playlist = true): Uint8Array | null {
  const layout = setLayout(
    setName,
    files.map((file) => ({ name: file.rom, size: file.size, crc32: file.crc32 })),
    playlist,
  );
  if (layout === null) return null;
  const runs = layout.segments.filter((segment): segment is { kind: "bytes"; bytes: Uint8Array } => segment.kind === "bytes");
  return runs[run]?.bytes ?? null;
}
