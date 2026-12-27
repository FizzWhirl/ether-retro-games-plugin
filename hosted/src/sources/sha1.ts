// SHA-1, computed inside the guest.
//
// ## Why this exists when the host already hashes
//
// `http.hash` takes a **URL** and hashes what that URL serves. That is exactly right for a DAT,
// and useless for a member of an archive: a pack of files is one zip, the file to verify is
// inside it, and asking the host to hash "member 91 of a cached blob" is not something it
// offers. `archive.open` hands back at most 1 MiB of a member per call, so verification has to
// run over several chunks — which needs a hasher that can be fed incrementally rather than a
// one-shot function.
//
// The alternative was trusting the pack. That is the one thing this plugin's identity rule does
// not allow: a wrong BIOS does not fail loudly, it corrupts whatever runs on it, so a file is
// admitted only when its bytes match the manifest.
//
// SHA-1 is the digest RomM's BIOS manifest publishes, so it is the one that decides. It is used
// here as a content address, not as a security primitive: nothing is authenticated by it, and a
// collision only means a file was already present under another name.

/** FIPS 180-1 little-endian-free SHA-1 state, fed a chunk at a time. */
export class Sha1 {
  private h0 = 0x67452301;
  private h1 = 0xefcdab89;
  private h2 = 0x98badcfe;
  private h3 = 0x10325476;
  private h4 = 0xc3d2e1f0;
  /** Bytes not yet part of a 64-byte block. */
  private readonly buffer = new Uint8Array(64);
  private buffered = 0;
  private length = 0;
  private readonly pending = new Uint32Array(80);
  private finished = false;

  /** Feed the next chunk. Order is the whole contract; sizes may vary. */
  update(chunk: Uint8Array): this {
    if (this.finished) throw new Error("Sha1: update after digest");
    this.length += chunk.length;
    let offset = 0;

    // Top up a partial block first, so every full block after this runs straight from `chunk`.
    if (this.buffered > 0) {
      const want = Math.min(64 - this.buffered, chunk.length);
      this.buffer.set(chunk.subarray(0, want), this.buffered);
      this.buffered += want;
      offset = want;
      if (this.buffered < 64) return this;
      this.block(this.buffer, 0);
      this.buffered = 0;
    }

    while (offset + 64 <= chunk.length) {
      this.block(chunk, offset);
      offset += 64;
    }

    if (offset < chunk.length) {
      this.buffer.set(chunk.subarray(offset), 0);
      this.buffered = chunk.length - offset;
    }
    return this;
  }

  /** The 40-character lower-case hex digest. Finalises, so call it once. */
  digest(): string {
    if (this.finished) throw new Error("Sha1: digest called twice");
    this.finished = true;

    // Padding: 0x80, then zeros to 56 mod 64, then the bit length big-endian.
    const tail = new Uint8Array(this.buffered < 56 ? 64 : 128);
    tail.set(this.buffer.subarray(0, this.buffered), 0);
    tail[this.buffered] = 0x80;
    const bitsHigh = Math.floor(this.length / 0x20000000);
    const bitsLow = (this.length * 8) >>> 0;
    const end = tail.length;
    tail[end - 8] = (bitsHigh >>> 24) & 0xff;
    tail[end - 7] = (bitsHigh >>> 16) & 0xff;
    tail[end - 6] = (bitsHigh >>> 8) & 0xff;
    tail[end - 5] = bitsHigh & 0xff;
    tail[end - 4] = (bitsLow >>> 24) & 0xff;
    tail[end - 3] = (bitsLow >>> 16) & 0xff;
    tail[end - 2] = (bitsLow >>> 8) & 0xff;
    tail[end - 1] = bitsLow & 0xff;

    for (let offset = 0; offset < tail.length; offset += 64) this.block(tail, offset);

    let out = "";
    for (const word of [this.h0, this.h1, this.h2, this.h3, this.h4]) {
      out += (word >>> 0).toString(16).padStart(8, "0");
    }
    return out;
  }

  /** One 64-byte block, as sixteen big-endian words expanded to eighty. */
  private block(bytes: Uint8Array, offset: number): void {
    const w = this.pending;
    for (let i = 0; i < 16; i += 1) {
      const at = offset + i * 4;
      w[i] =
        ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
    }
    for (let i = 16; i < 80; i += 1) {
      const x = w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!;
      w[i] = ((x << 1) | (x >>> 31)) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;

    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]!) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
  }
}

/** SHA-1 of a whole buffer, in one call. */
export function sha1Hex(bytes: Uint8Array): string {
  return new Sha1().update(bytes).digest();
}
