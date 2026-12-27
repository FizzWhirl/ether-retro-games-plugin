// The packed index format, and the binary search over it.
//
// The format is fixed-width and sorted so a lookup is a binary search
// over a few KV values, measured at two `kv.get` calls and 10 units:
//
//     sha1 table   20 B sha1 + 4 B size + 4 B recordId = 28 B, big-endian
//     crc32 table   4 B crc  + 4 B size + 4 B recordId = 12 B, big-endian
//
// The size field is `0xFFFFFFFF` when the DAT
// carries no size, which is truthy-but-unknown — a lookup must then match on the
// hash alone rather than treat it as a 4 GiB file.
//
// Record ids are indices into the caller's record list. The list itself is the
// caller's problem: this module answers "which record is this hash", not "what
// is that record", so the identity rules stay in one place.

export const SHA1_ENTRY_BYTES = 28;
export const CRC32_ENTRY_BYTES = 12;
export const UNKNOWN_SIZE = 0xffffffff;

export interface HashLookup {
  /** Index into the table the entry came from, for error messages and ordering. */
  entry: number;
  /** The record id the packer assigned, i.e. an index into the caller's records. */
  recordId: number;
  /** Declared size, or null when the DAT did not publish one. */
  size: number | null;
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error(`odd-length hex: ${hex}`);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) throw new Error(`non-hex byte in ${hex}`);
    out[i] = byte;
  }
  return out;
}

const HEX_ONLY = /^[0-9a-f]*$/;

/**
 * `hex`'s bytes written at `offset`, eight digits (one `setUint32`) at a time.
 *
 * **The same bytes `bytes.set(hexToBytes(hex), offset)` writes, at a quarter of the calls.** Packing
 * ran a `slice` and a `parseInt` per byte — 20 of each for every SHA-1 — and that was the whole cost
 * of packing a large platform in the guest. A key that is not plain lower-case hex of a whole number
 * of words takes the per-byte path, so it fails (or packs) exactly as it always did.
 */
function writeHex(bytes: Uint8Array, view: DataView, offset: number, hex: string): void {
  if (hex.length % 8 !== 0 || !HEX_ONLY.test(hex)) {
    bytes.set(hexToBytes(hex), offset);
    return;
  }
  for (let at = 0; at < hex.length; at += 8) {
    view.setUint32(offset + at / 2, Number.parseInt(hex.slice(at, at + 8), 16), false);
  }
}

function compareBytes(a: Uint8Array, b: Uint8Array, length: number): number {
  for (let i = 0; i < length; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left - right;
  }
  return 0;
}

/**
 * A sorted, immutable view over one packed table.
 *
 * `bytes` is the whole table as stored in KV. Splitting it across several values
 * is the caller's job; a lookup then needs one get per step, which is why the
 * probe reports gets-per-lookup rather than bytes alone.
 */
export class PackedIndex {
  private readonly view: DataView;
  private readonly sha1Table: boolean;

  constructor(bytes: Uint8Array, kind: "sha1" | "crc32") {
    this.sha1Table = kind === "sha1";
    const entry = this.sha1Table ? SHA1_ENTRY_BYTES : CRC32_ENTRY_BYTES;
    if (bytes.byteLength % entry !== 0) {
      throw new Error(
        `${kind} table is ${bytes.byteLength} bytes, which is not a multiple of ${entry}; ` +
          "the packer and this reader disagree about the format",
      );
    }
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    const entry = this.sha1Table ? SHA1_ENTRY_BYTES : CRC32_ENTRY_BYTES;
    return this.view.byteLength / entry;
  }

  /** Look up by lowercase hex SHA-1. Returns null on a miss, never a near match. */
  get(sha1Hex: string): HashLookup | null {
    if (!this.sha1Table) throw new Error("this table is keyed by CRC32, not SHA-1");
    const wanted = hexToBytes(sha1Hex.toLowerCase());
    if (wanted.length !== 20) throw new Error(`not a SHA-1: ${sha1Hex}`);
    return this.search(wanted, 20, SHA1_ENTRY_BYTES);
  }

  /** Look up by uppercase or lowercase hex CRC32. */
  getByCrc32(crcHex: string): HashLookup | null {
    if (this.sha1Table) throw new Error("this table is keyed by SHA-1, not CRC32");
    const wanted = hexToBytes(crcHex.toLowerCase());
    if (wanted.length !== 4) throw new Error(`not a CRC32: ${crcHex}`);
    return this.search(wanted, 4, CRC32_ENTRY_BYTES);
  }

  private search(wanted: Uint8Array, keyBytes: number, entryBytes: number): HashLookup | null {
    let low = 0;
    let high = this.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const offset = mid * entryBytes;
      const key = new Uint8Array(
        this.view.buffer,
        this.view.byteOffset + offset,
        keyBytes,
      );
      const order = compareBytes(key, wanted, keyBytes);
      if (order === 0) {
        const tail = offset + keyBytes;
        const size = readU32(this.view, tail);
        return {
          entry: mid,
          recordId: readU32(this.view, tail + 4),
          size: size === UNKNOWN_SIZE ? null : size,
        };
      }
      if (order < 0) low = mid + 1;
      else high = mid - 1;
    }
    return null;
  }
}

export interface PackedRecord {
  sha1: string;
  crc32?: string;
  size: number | null;
}

/**
 * Pack records into the two tables, in the order the reader expects.
 *
 * Keys are sorted as **fixed-width lowercase hex**, which orders identically to
 * raw byte comparison: every key in a table has the same length, so lexicographic
 * order on the hex is the same as unsigned byte order. The entries themselves are
 * written as bytes, so the reader compares 20-byte or 4-byte keys and never
 * allocates a string per step.
 *
 * Duplicate hashes keep the first record: two DAT records that claim one hash are
 * a disagreement to surface, not a lookup to answer twice. The counts are returned
 * so a caller can report it rather than let it pass silently.
 */
export function packRecords(records: PackedRecord[]): {
  sha1: Uint8Array;
  crc32: Uint8Array;
  sha1Duplicates: number;
  crc32Duplicates: number;
} {
  const bySha = new Map<string, { size: number | null; id: number }>();
  const byCrc = new Map<string, { size: number | null; id: number }>();
  let withCrc = 0;
  records.forEach((record, id) => {
    const sha = record.sha1.toLowerCase();
    if (!bySha.has(sha)) bySha.set(sha, { size: record.size, id });
    const crc = record.crc32?.toLowerCase();
    if (crc) {
      withCrc += 1;
      if (!byCrc.has(crc)) byCrc.set(crc, { size: record.size, id });
    }
  });

  const shaKeys = [...bySha.keys()].sort();
  const crcKeys = [...byCrc.keys()].sort();

  const shaBytes = new Uint8Array(shaKeys.length * SHA1_ENTRY_BYTES);
  const shaView = new DataView(shaBytes.buffer);
  shaKeys.forEach((hex, entry) => {
    const offset = entry * SHA1_ENTRY_BYTES;
    writeHex(shaBytes, shaView, offset, hex);
    const value = bySha.get(hex);
    const size = value?.size == null ? UNKNOWN_SIZE : value.size;
    shaView.setUint32(offset + 20, size, false);
    shaView.setUint32(offset + 24, value?.id ?? 0, false);
  });

  const crcBytes = new Uint8Array(crcKeys.length * CRC32_ENTRY_BYTES);
  const crcView = new DataView(crcBytes.buffer);
  crcKeys.forEach((hex, entry) => {
    const offset = entry * CRC32_ENTRY_BYTES;
    writeHex(crcBytes, crcView, offset, hex);
    const value = byCrc.get(hex);
    const size = value?.size == null ? UNKNOWN_SIZE : value.size;
    crcView.setUint32(offset + 4, size, false);
    crcView.setUint32(offset + 8, value?.id ?? 0, false);
  });

  return {
    sha1: shaBytes,
    crc32: crcBytes,
    sha1Duplicates: records.length - shaKeys.length,
    crc32Duplicates: withCrc - crcKeys.length,
  };
}
