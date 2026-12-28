// Digest and ZIP helpers for the in-memory host.
//
// Nothing here runs in the guest. It exists so `MemoryHost` can answer
// `fetchToCache` and `archive.open` the way Ether does, which is the only way a
// test can prove the plugin compares the right bytes.
//
// Node is the right place for this: the guest has no crypto module, which is
// exactly why the plugin no longer hashes anything it downloads.

import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync, zstdCompressSync, zstdDecompressSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC32 IEEE, lowercase 8 hex digits — the width No-Intro and Redump use. */
export function crc32(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

export function md5(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

export function sha1(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("hex");
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
  /** The name as stored, when it is not UTF-8 (a CP437 or Latin-1 name, no UTF-8 flag); `name` otherwise. */
  rawName?: Uint8Array;
  /** Deflate unless the caller asks for another, so tests cover each path. */
  method?: "store" | "deflate" | "zstd";
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;

/** Build a ZIP in memory, for fixtures. Deflate by default. */
export function zipBuild(entries: ZipEntryInput[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    const nameBytes = entry.rawName ?? new TextEncoder().encode(entry.name);
    const stored = entry.method === "store" ? entry.data : entry.method === "zstd" ? zstdCompressSync(entry.data) : deflateRawSync(entry.data);
    const method = entry.method === "store" ? 0 : entry.method === "zstd" ? 93 : 8;
    const crc = Number.parseInt(crc32(entry.data), 16);

    const local = new Uint8Array(30 + nameBytes.length + stored.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, LOCAL_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, stored.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(stored, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, CENTRAL_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, stored.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length;
    void index;
  });

  const dirSize = centrals.reduce((sum, part) => sum + part.length, 0);
  // Past 65,535 members the end record says 0xffff and the ZIP64 records, which precede it, say the rest.
  const big = entries.length >= 0xffff;
  const zip64 = new Uint8Array(big ? 56 + 20 : 0);
  if (big) {
    const zv = new DataView(zip64.buffer);
    zv.setUint32(0, ZIP64_EOCD_SIG, true);
    zv.setBigUint64(4, 44n, true);
    zv.setUint16(12, 45, true);
    zv.setUint16(14, 45, true);
    zv.setBigUint64(24, BigInt(entries.length), true);
    zv.setBigUint64(32, BigInt(entries.length), true);
    zv.setBigUint64(40, BigInt(dirSize), true);
    zv.setBigUint64(48, BigInt(offset), true);
    zv.setUint32(56, ZIP64_LOCATOR_SIG, true);
    zv.setBigUint64(64, BigInt(offset + dirSize), true);
    zv.setUint32(72, 1, true);
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(8, big ? 0xffff : entries.length, true);
  ev.setUint16(10, big ? 0xffff : entries.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + dirSize + zip64.length + eocd.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of [...locals, ...centrals, zip64, eocd]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

interface CentralRecord {
  encrypted: boolean;
  name: string;
  crc: number;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

/**
 * Each archive's parsed directory, by its bytes. **The catalogue build reads a dump through this
 * double one member at a time**, and parsing the directory again for each was quadratic: C64's
 * 80,000-member dump spent 714 of its 877 seconds here (profiled 2026-12-14), most of the
 * catalogue workflow's hour. Archive bytes are not changed once stored.
 */
const DIRECTORIES = new WeakMap<Uint8Array, CentralRecord[]>();
const NAMES = new TextDecoder();

/** Parse the central directory. Store and Deflate only, as Ether allows. */
export function zipDirectory(bytes: Uint8Array): CentralRecord[] {
  const known = DIRECTORIES.get(bytes);
  if (known !== undefined) return known;
  const records = parseDirectory(bytes);
  DIRECTORIES.set(bytes, records);
  return records;
}

function parseDirectory(bytes: Uint8Array): CentralRecord[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIG && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip: no end-of-central-directory record");
  let count = view.getUint16(eocd + 10, true);
  let dirOffset = view.getUint32(eocd + 16, true);
  // A directory of 65,535 members or more (Hasheous's C64 dump has 169,300) keeps its true count and offset
  // in the ZIP64 record before the end record; reading only the 16-bit count dropped every member past
  // 65,535, and which ones those were followed the order the source listed them in.
  if ((count === 0xffff || dirOffset === 0xffffffff) && eocd >= 20 && view.getUint32(eocd - 20, true) === ZIP64_LOCATOR_SIG) {
    const record = Number(view.getBigUint64(eocd - 20 + 8, true));
    if (view.getUint32(record, true) !== ZIP64_EOCD_SIG) throw new Error("zip: bad ZIP64 end-of-central-directory record");
    count = Number(view.getBigUint64(record + 32, true));
    dirOffset = Number(view.getBigUint64(record + 48, true));
  }
  const records: CentralRecord[] = [];
  let pos = dirOffset;
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(pos, true) !== CENTRAL_SIG) throw new Error("zip: bad central directory header");
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = NAMES.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    records.push({ encrypted: (view.getUint16(pos + 8, true) & 1) !== 0, name, crc: view.getUint32(pos + 16, true), method, compressedSize, uncompressedSize, localOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return records;
}

/** One member's uncompressed bytes, inflated from its local record. */
export function zipMemberBytes(bytes: Uint8Array, index: number): Uint8Array {
  const records = zipDirectory(bytes);
  const record = records[index];
  if (!record) throw new Error(`zip: member ${index} out of range`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(record.localOffset, true) !== LOCAL_SIG) throw new Error("zip: bad local header");
  const nameLen = view.getUint16(record.localOffset + 26, true);
  const extraLen = view.getUint16(record.localOffset + 28, true);
  const start = record.localOffset + 30 + nameLen + extraLen;
  const stored = bytes.subarray(start, start + record.compressedSize);
  let out: Uint8Array;
  if (record.method === 0) out = stored;
  else if (record.method === 8) out = new Uint8Array(inflateRawSync(stored));
  else if (record.method === 93) out = new Uint8Array(zstdDecompressSync(stored));
  else throw new Error(`zip: unsupported method ${record.method}`);
  // Checked as Ether checks it (`dataZIPChecksum`), so a copy that moved the wrong bytes fails here.
  if (record.crc !== 0 && Number.parseInt(crc32(out), 16) !== record.crc) throw new Error("zip: checksum error");
  return out;
}
