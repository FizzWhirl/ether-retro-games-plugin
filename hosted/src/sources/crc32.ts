// CRC32, in the guest.
//
// The guest has no crypto module (QuickJS), so SHA-1 and MD5 are unavailable — but
// CRC32 needs no crypto at all: it is a table-driven checksum, and the catalogue
// carries a CRC32 for almost every record. That makes it the digest of choice when
// bytes are read *inside* the guest, which happens when verifying a member extracted
// from a provider's ZIP.
//
// It is a weak checksum and is treated as one: never accepted without a size that
// agrees, exactly as `sources/verify.ts` does for a downloaded file. This module only
// computes it; the corroboration rule lives in one place.

/** The IEEE polynomial, reflected, as the standard table builder writes it. */
const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * A running CRC32, so a large member can be checksummed in 1 MiB pieces.
 *
 * A whole-file `crc32(bytes)` would need the file in memory at once, which is the
 * thing ranged reads exist to avoid.
 */
export class Crc32 {
  private crc = 0xffffffff;

  update(bytes: Uint8Array): this {
    let crc = this.crc;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
    }
    this.crc = crc >>> 0;
    return this;
  }

  /** Lower-case 8 hex digits, the width No-Intro and Redump publish. */
  digest(): string {
    return ((this.crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
  }
}

/** One-shot CRC32, for bytes already in memory. */
export function crc32(bytes: Uint8Array): string {
  return new Crc32().update(bytes).digest();
}
