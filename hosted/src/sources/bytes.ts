// UTF-8 and base64, implemented rather than assumed.
//
// The hosted runtime is QuickJS in a wazero sandbox with its std modules
// disabled. Since Ether v0.3.14 the guest has native `TextDecoder` and
// `TextEncoder` (ether#556, `internal/plugins/wasm/js.go`), and they are used
// whenever present. The hand-written decoders below are the fallback for an
// older Ether without them, and the streaming case.
// Two consequences worth knowing:
//
//   * `Utf8Decoder` carries a partial character across a chunk boundary. A
//     ranged fetch can split a multi-byte sequence, and Ether returns such a
//     chunk as base64 precisely because it is not valid UTF-8 on its own.
//   * `utf8Decode` replaces an invalid sequence rather than throwing. A DAT that
//     is mostly ASCII with one bad byte should not fail to load.

type GlobalCodec = {
  TextEncoder?: new () => { encode(input: string): Uint8Array };
  TextDecoder?: new (label?: string, options?: { fatal?: boolean }) => {
    decode(input?: Uint8Array, options?: { stream?: boolean }): string;
  };
  atob?: (input: string) => string;
  btoa?: (input: string) => string;
  /**
   * Ether's own base64 decoder, defined by the guest prelude on the wasm runtime.
   *
   * **This is the difference between 200 ms and 0.2 ms per call.** `internal/plugins/wasm/js.go`
   * installs `__ether_b64_decode` (Go decoding into an `ArrayBuffer`) and the comment there says
   * why: it exists to "avoid multi-megabyte JSON.parse + base64 copies inside QuickJS on wazero".
   * A JavaScript loop over a 49 KiB string costs ~100 ms in that engine, which is what made a
   * batched dump read still cost 200 ms per member.
   */
  __ether_b64_decode?: (input: string) => ArrayBuffer;
  /**
   * A host call that hands binary back **without** going through JSON.
   *
   * `archive.read` through this returns `{metaJson, buffer}`: one contiguous `ArrayBuffer` with
   * every member concatenated plus a small offsets array. The alternative — the JSON envelope —
   * base64-encodes megabytes and then re-parses them in the guest, which is the cost this avoids.
   */
  __ether_host_binary?: (name: string, argsJson: string) => unknown;
};

const globalCodec = globalThis as unknown as GlobalCodec;

/**
 * Coerce whatever a host data service handed back into bytes.
 *
 * **The guest prelude does not return byte arrays.** `servicePrelude`
 * (`internal/plugins/wasm/js.go`) defines `cache.open`, `cache.read` and `archive.open` as thin
 * `call(...)` wrappers, and the Go side answers a data range with
 * `{bodyBase64, size}` — deliberately, because base64 has a predictable JSON envelope below the
 * 4 MiB host-result limit. So the value that arrives is an **object**, while this plugin's
 * `Host` interface promises a `Uint8Array`.
 *
 * Treating that object as a byte array is silent: `value.length` is `undefined`, `undefined === 0`
 * is false, and the decoder then produces the empty string — so a 410 KB DAT parsed as
 * "the file is empty" on a real Ether instance while every test passed under Node, where the
 * memory host really does return bytes.
 *
 * Everything that reads a blob therefore goes through here, and an unrecognised shape is an
 * error rather than an empty result: an empty answer from a byte service is the failure mode
 * that looks like "no data" instead of "we could not read it".
 */
export function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value !== null && typeof value === "object") {
    const shaped = value as { bodyBase64?: unknown; body?: unknown; size?: unknown };
    if (typeof shaped.bodyBase64 === "string") return base64Decode(shaped.bodyBase64);
    // A text body from `http.fetch`; `cache.*` never uses this, but the same envelope appears
    // there and coercing it is better than throwing on a shape the host legitimately sends.
    if (typeof shaped.body === "string") return utf8Encode(shaped.body);
  }
  throw new Error(
    `a host data call returned ${value === null ? "null" : typeof value}, which is not bytes; ` +
      "the guest envelope is {bodyBase64, size} and this caller did not convert it",
  );
}

/**
 * One native encoder and decoder, kept rather than built per call.
 *
 * Both are stateless outside streaming, and a per-game publish or pack encodes several strings a
 * game: constructing an object for each was most of what a short string cost. Keyed on the
 * constructor, so a runtime (or a test) that swaps the global gets a fresh one.
 */
let encoderOf: { ctor: unknown; encoder: { encode(input: string): Uint8Array } } | null = null;
let decoderOf: { ctor: unknown; decoder: { decode(input?: Uint8Array): string } } | null = null;

export function utf8Encode(text: string): Uint8Array {
  const Encoder = globalCodec.TextEncoder;
  if (Encoder) {
    if (encoderOf === null || encoderOf.ctor !== Encoder) encoderOf = { ctor: Encoder, encoder: new Encoder() };
    return encoderOf.encoder.encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.codePointAt(i)!;
    if (code > 0xffff) i += 1; // surrogate pair consumed by codePointAt
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

const NON_ASCII = /[^\x00-\x7f]/;

/** Whether every code unit of `text` is ASCII, so its UTF-8 is one byte a character. */
export function isAscii(text: string): boolean {
  return !NON_ASCII.test(text);
}

/**
 * How many bytes `text` takes as UTF-8, without encoding it when it is ASCII.
 *
 * **Encoding is a host call in the guest.** Ether's `TextEncoder` is a JavaScript wrapper around a
 * Go function (`__ether_text_encode`, `internal/plugins/wasm/js.go`), so asking for a length by
 * encoding crosses into the host and allocates the bytes, once per item at every publish. An ASCII
 * string's length is its byte count; anything else is still encoded, so the answer never differs.
 */
export function utf8Length(text: string): number {
  return NON_ASCII.test(text) ? utf8Encode(text).length : text.length;
}

/**
 * UTF-8 to text, replacing an invalid or truncated sequence with U+FFFD.
 *
 * The native `TextDecoder` answers when the guest has one, which it does from Ether v0.3.14
 * (ether#556). The rest is the fallback for a runtime without it, and its shape matters there.
 *
 * **Batching the ASCII is the whole trick.** Two earlier versions were slow for the same reason:
 * they touched every byte individually (`out += String.fromCharCode(b)` first, then a per-byte
 * array `push`). A JSON member from a Hasheous dump is almost entirely ASCII with a few accented
 * titles in it, so the right shape is to find the non-ASCII bytes, convert each run between them in
 * one `String.fromCharCode.apply`, and only decode the multi-byte sequences one at a time.
 *
 * Measured before v0.3.14: **356 ms per 37 KiB member** with the per-byte form, which made one
 * 240-member slice take 85 seconds of pure decoding. The runs are capped so a single `apply` never
 * gets a huge argument list.
 *
 * A four-byte sequence is emitted as a surrogate pair, because the runs are UTF-16 code units.
 */
export function utf8Decode(bytes: Uint8Array): string {
  const Decoder = globalCodec.TextDecoder;
  if (Decoder) {
    try {
      if (decoderOf === null || decoderOf.ctor !== Decoder) decoderOf = { ctor: Decoder, decoder: new Decoder("utf-8") };
      return decoderOf.decoder.decode(bytes);
    } catch {
      // fall through to the local decoder
    }
  }

  const total = bytes.length;
  const RUN = 8192;
  let out = "";
  // Start of the current run of plain ASCII bytes, or -1 when the previous byte ended a sequence.
  let runStart = 0;
  let i = 0;

  const flushAscii = (from: number, to: number): void => {
    for (let at = from; at < to; at += RUN) {
      const end = at + RUN < to ? at + RUN : to;
      out += String.fromCharCode.apply(null, bytes.subarray(at, end) as unknown as number[]);
    }
  };

  while (i < total) {
    if (bytes[i]! < 0x80) {
      i += 1;
      continue;
    }

    if (i > runStart) flushAscii(runStart, i);

    const byte = bytes[i]!;
    let code = 0;
    let needed = 0;
    if ((byte & 0xe0) === 0xc0) {
      code = byte & 0x1f;
      needed = 1;
    } else if ((byte & 0xf0) === 0xe0) {
      code = byte & 0x0f;
      needed = 2;
    } else if ((byte & 0xf8) === 0xf0) {
      code = byte & 0x07;
      needed = 3;
    } else {
      out += "\uFFFD";
      i += 1;
      runStart = i;
      continue;
    }

    let consumed = 1;
    let valid = true;
    for (let k = 1; k <= needed; k += 1) {
      const continuation = bytes[i + k];
      if (continuation === undefined || (continuation & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      code = (code << 6) | (continuation & 0x3f);
      consumed += 1;
    }

    if (!valid) {
      // One replacement for the whole malformed sequence, not one per byte: a truncated character
      // is one error, and this keeps the two paths interchangeable.
      out += "\uFFFD";
    } else if (code > 0xffff) {
      const astral = code - 0x10000;
      out += String.fromCharCode(0xd800 + (astral >> 10), 0xdc00 + (astral & 0x3ff));
    } else {
      out += String.fromCharCode(code);
    }
    i += consumed;
    runStart = i;
  }

  if (runStart < total) flushAscii(runStart, total);
  return out;
}

/**
 * A UTF-8 decoder that survives chunk boundaries.
 *
 * `decode` with `final: true` flushes, replacing an incomplete tail with U+FFFD
 * rather than holding it forever.
 */
export class Utf8Decoder {
  private carry: Uint8Array = new Uint8Array(0);

  decode(chunk: Uint8Array, final = false): string {
    let bytes = chunk;
    if (this.carry.length > 0) {
      const joined = new Uint8Array(this.carry.length + chunk.length);
      joined.set(this.carry, 0);
      joined.set(chunk, this.carry.length);
      bytes = joined;
      this.carry = new Uint8Array(0);
    }
    if (!final) {
      const hold = incompleteTail(bytes);
      if (hold > 0) {
        this.carry = bytes.slice(bytes.length - hold);
        bytes = bytes.slice(0, bytes.length - hold);
      }
    }
    return utf8Decode(bytes);
  }
}

/** How many trailing bytes form an incomplete multi-byte sequence (at most 3). */
function incompleteTail(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back]!;
    if ((byte & 0xc0) === 0x80) continue; // continuation, keep looking
    if (byte < 0x80) return 0;
    const needed =
      (byte & 0xe0) === 0xc0 ? 1 : (byte & 0xf0) === 0xe0 ? 2 : (byte & 0xf8) === 0xf0 ? 3 : 0;
    if (needed === 0) return 0; // invalid lead byte: let the decoder replace it
    return needed >= back ? back : 0;
  }
  return 0;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** The alphabet as character codes, for building a block of output with one `fromCharCode`. */
const B64_CODES: readonly number[] = Array.from(B64_ALPHABET, (char) => char.charCodeAt(0));
/** Every 12-bit value as its two base64 characters, so a whole 3-byte group is two lookups. */
const B64_PAIRS: readonly string[] = Array.from({ length: 4096 }, (_, value) => B64_ALPHABET[value >> 6]! + B64_ALPHABET[value & 63]!);
const B64_INDEX = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/**
 * Base64 to bytes, in one linear pass.
 *
 * **The obvious implementation is the slow one inside QuickJS, and it dominated a whole dump
 * ingest.** `for (const char of text)` allocates a string per character, and Ether's own SDK was
 * measured at **157.9 ms per 37 KiB member** for exactly that reason before they replaced it with
 * an indexed loop. Our copy had the same shape, so a batched `archive.read` was still reporting
 * ~212 ms per member on a live install — the host was fast and this function was not.
 *
 * Two changes: `charCodeAt(i)` by index instead of a string iterator, and no `replace()` copy of
 * the input (the lookup table already answers -1 for `=`, whitespace and anything else). Padding is
 * handled by producing no byte for a 6-bit group that never completes, which is what the bit
 * counter already does.
 */
export function base64Decode(text: string): Uint8Array {
  const native = globalCodec.__ether_b64_decode;
  if (typeof native === "function") {
    try {
      return new Uint8Array(native(text));
    } catch {
      // A host that refuses the input still has to produce an answer, and the loop below is a
      // correct one.
    }
  }
  const length = text.length;
  // Four characters per three bytes, and `+3` so a partial final group cannot overrun.
  const out = new Uint8Array(((length * 3) >> 2) + 3);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let at = 0; at < length; at += 1) {
    const code = text.charCodeAt(at);
    // Anything outside ASCII cannot be a base64 digit; skipping avoids an out-of-range table read.
    if (code > 127) continue;
    const value = B64_INDEX[code]!;
    if (value < 0) continue;
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex] = (buffer >> bits) & 0xff;
      outIndex += 1;
    }
  }
  return out.subarray(0, outIndex);
}

/**
 * Bytes to base64, in chunks so the string is not rebuilt once per byte.
 *
 * `binary += String.fromCharCode(byte)` in a loop is quadratic-ish string building, and this runs
 * over a 287 KiB platform blob and any `cache.put`. `String.fromCharCode.apply` over 8 KiB pieces
 * is the same output with a sane cost.
 *
 * The runtime's own `btoa` is used when it exists, because it is faster still.
 */
export function base64Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  // **Encoded in blocks and joined once.** Appending to one string — a character at a time, or in
  // 8 KiB pieces before `btoa` — copies the whole string on every append under QuickJS, which is
  // quadratic: measured live, writing one LaunchBox platform blob took minutes. Each block here is
  // built as an array and joined once, and the blocks are joined at the end.
  //
  // **Twelve bits a lookup.** Each whole group of three bytes is two entries of a 4,096-entry table
  // of character pairs, with no per-byte branch; only the last one or two bytes take the padded
  // path. Every SHA-1 table and game shard a platform writes passes through here, so the per-group
  // work is what a large import pays for, and this is about half of what it was.
  const BLOCK = 3 * 4096; // a multiple of three, so only the last block carries padding
  const pieces: string[] = [];
  const whole = bytes.length - (bytes.length % 3);
  const pairs = new Array<string>(2 * 4096);
  for (let at = 0; at < whole; at += BLOCK) {
    const end = Math.min(at + BLOCK, whole);
    let n = 0;
    for (let i = at; i < end; i += 3) {
      const group = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
      pairs[n++] = B64_PAIRS[group >>> 12]!;
      pairs[n++] = B64_PAIRS[group & 4095]!;
    }
    if (n < pairs.length) pairs.length = n;
    pieces.push(pairs.join(""));
  }
  if (whole < bytes.length) {
    const a = bytes[whole]!;
    const hasB = whole + 1 < bytes.length;
    const b = hasB ? bytes[whole + 1]! : 0;
    pieces.push(
      String.fromCharCode(
        B64_CODES[a >> 2]!,
        B64_CODES[((a & 3) << 4) | (b >> 4)]!,
        hasB ? B64_CODES[(b & 15) << 2]! : 61, // '='
        61,
      ),
    );
  }
  return pieces.join("");
}
