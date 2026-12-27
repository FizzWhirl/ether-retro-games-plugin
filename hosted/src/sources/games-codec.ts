// Packed encoding for the per-platform game shards (blob sections, ADR-0024).
//
// **Why this exists, measured.** The shards were JSON, and on a real install that was
// **19.84 MiB for 69,363 games — 300 bytes a game**, making them 74.8% of a 26.5 MiB
// signature index and the single largest thing in a 50 MiB KV. The redundancy was visible
// in one record:
//
//   {"id":1855669238,"title":"Captain Quazar (USA)","parts":[{"rom":"captain quazar (usa)",
//    "size":null,"sha1":"89614a3d…","crc32":"","region":"USA","revision":""}]}
//
//   * `sha1` repeats as 40 hex characters a digest the packed `sha` table already holds,
//     and the same digest in binary is 20 bytes.
//   * `rom` is overwhelmingly the title lowercased, so it can be a flag.
//   * `"size":null` and `"crc32":""` are field names plus absent values.
//
// So the fields are the same and the bytes are not. This encoding keeps every field —
// nothing is derived that was not stored — and writes them as: varints for numbers, raw
// bytes for a recognised digest, a flag for a `rom` that is the lowercased title, and
// length-prefixed UTF-8 for everything else.
//
// The value starts with `PACKED_PREFIX`. A change to the layout changes the prefix and bumps
// `INGEST_FORMAT`, so every platform is re-imported in the new layout rather than read at the
// wrong offsets.

import { base64Decode, base64Encode, isAscii, utf8Decode, utf8Encode } from "./bytes.ts";
import type { ReleaseKind } from "./release-kinds.ts";
import type { StoredGame, StoredPart } from "./store.ts";

/** Marks a packed shard, and names its layout. */
export const PACKED_PREFIX = "gp3:";

const FLAG_ROM_IS_TITLE = 1;
const FLAG_ALT_SHA1 = 2;

export function packGames(games: ReadonlyArray<StoredGame>): string {
  // **Written into one growing byte buffer, a string at a time.** The first version pushed every
  // byte of every name onto a `number[]` and copied the array at the end, and a SHA-1 cost 20
  // `slice`s and `parseInt`s: per-byte work is what the guest charges most for, and the shards of a
  // 9,000-game platform are megabytes. The bytes are the same; only the number of operations changed.
  // Every longer text the shard holds, in write order, so it is encoded in one host call.
  const texts: string[] = [];
  for (const game of games) {
    if (game.title !== "") texts.push(game.title);
    if ((game.cloneOf ?? "") !== "") texts.push(game.cloneOf!);
    if ((game.setName ?? "") !== "") texts.push(game.setName!);
    const lowerTitle = game.title.toLowerCase();
    for (const part of game.parts) if (part.rom !== lowerTitle && part.rom !== "") texts.push(part.rom);
  }
  const out = new ByteWriter(new TextBatch(texts));
  // Region, revision and status are a handful of distinct values repeated across a platform.
  const short = new Map<string, Uint8Array>();
  const writeShort = (text: string): void => {
    if (text === "") {
      out.byte(0);
      return;
    }
    let encoded = short.get(text);
    if (encoded === undefined) {
      encoded = utf8Encode(text);
      short.set(text, encoded);
    }
    out.encoded(encoded);
  };
  out.varint(games.length);
  for (const game of games) {
    out.varint(game.id);
    out.string(game.title);
    // Absent and empty are the same thing for these two; `""` reads back as absent, which
    // is what `StoredGame`'s optional fields mean.
    out.string(game.cloneOf ?? "");
    out.string(game.setName ?? "");
    writeShort(game.status ?? "");
    // The kind of release (`release-kinds.ts`), which the publish filters by the owner's choice.
    writeShort(game.kind ?? "");
    out.varint(game.parts.length);
    const lowerTitle = game.title.toLowerCase();
    for (const part of game.parts) {
      const romIsTitle = part.rom === lowerTitle;
      const alt = part.altSha1 ?? [];
      // Bit 0: `rom` is the lowercased title. Bit 1: other sources' SHA-1s follow the part
      // (`StoredPart.altSha1`), a count and then each digest; a part without them is as before.
      out.byte((romIsTitle ? FLAG_ROM_IS_TITLE : 0) | (alt.length > 0 ? FLAG_ALT_SHA1 : 0));
      if (!romIsTitle) out.string(part.rom);
      // size + 1, so 0 is an unambiguous "unknown" and every other value survives.
      out.varint(part.size === null ? 0 : part.size + 1);
      out.digest(part.sha1, 20);
      out.digest(part.crc32, 4);
      writeShort(part.region);
      writeShort(part.revision);
      writeShort(part.status ?? "");
      if (alt.length > 0) {
        out.varint(alt.length);
        for (const sha1 of alt) out.digest(sha1, 20);
      }
    }
  }
  return PACKED_PREFIX + base64Encode(out.done());
}

export function unpackGames(raw: string): StoredGame[] {
  const games: StoredGame[] = [];
  decodeShard(raw, null, (_index, game) => games.push(game));
  return games;
}

/**
 * Some games of a packed shard, by position: each the same game {@link unpackGames} answers there,
 * without building the others. A position past the shard's end is absent from the answer.
 *
 * **A page of search results needs a few games a shard**, and decoding a whole shard of 256 for each
 * cost 75 ms of guest time: a 20-item search paid 1.5 s to build 5,100 games and keep 20. The games
 * between are stepped over by their lengths, and the walk stops after the last one asked for.
 */
export function unpackGamesAt(raw: string, positions: readonly number[]): Map<number, StoredGame> {
  const out = new Map<number, StoredGame>();
  const wanted = positions.filter((position) => Number.isSafeInteger(position) && position >= 0);
  if (wanted.length === 0) return out;
  decodeShard(raw, new Set(wanted), (index, game) => out.set(index, game));
  return out;
}

/** {@link unpackGamesAt} for one position: the game there, or null past the shard's end. */
export function unpackGameAt(raw: string, position: number): StoredGame | null {
  return unpackGamesAt(raw, [position]).get(position) ?? null;
}

/** Every game of a shard to `emit` when `only` is null, else just the positions it holds. */
function decodeShard(raw: string, only: ReadonlySet<number> | null, emit: (index: number, game: StoredGame) => void): void {
  if (!raw.startsWith(PACKED_PREFIX)) {
    throw new Error(`a game shard is not in this build's layout (${PACKED_PREFIX}); the platform needs re-importing`);
  }
  const bytes = base64Decode(raw.slice(PACKED_PREFIX.length));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const need = (count: number): void => {
    if (at + count > bytes.length) throw new Error("a packed game shard ended early");
  };
  const readVarint = (): number => {
    // One byte is nearly every number here (lengths, part counts), so it skips the loop.
    if (at < bytes.length && bytes[at]! < 0x80) return bytes[at++]!;
    let value = 0;
    let shift = 0;
    for (;;) {
      need(1);
      const byte = bytes[at]!;
      at += 1;
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
      shift += 7;
      if (shift > 49) throw new Error("a packed game shard has an overlong number");
    }
  };
  // The shard's bytes as one Latin-1 string, so an ASCII text is a `slice` of it rather than a decode
  // (a host call in the guest) of its own. Text that is not ASCII is decoded from the bytes as before.
  // A few games need only their own texts, so they convert just those bytes.
  const latin1 = only === null ? binaryString(bytes) : null;
  const readString = (): string => {
    const length = readVarint();
    if (length === 0) return "";
    need(length);
    const text = latin1 !== null ? latin1.slice(at, at + length) : binaryString(bytes.subarray(at, at + length));
    const start = at;
    at += length;
    return isAscii(text) ? text : utf8Decode(bytes.subarray(start, at));
  };
  const skipString = (): void => {
    const length = readVarint();
    need(length);
    at += length;
  };
  const skipDigest = (bytesPerDigest: number): void => {
    need(1);
    const kind = bytes[at]!;
    at += 1;
    if (kind === 1) {
      need(bytesPerDigest);
      at += bytesPerDigest;
    } else if (kind !== 0) {
      skipString();
    }
  };
  const readDigest = (bytesPerDigest: number): string => {
    need(1);
    const kind = bytes[at]!;
    at += 1;
    if (kind === 0) return "";
    if (kind === 1) {
      need(bytesPerDigest);
      // A word at a time: both widths are whole words, and a byte at a time was 20 conversions.
      let hex = "";
      for (let i = 0; i < bytesPerDigest; i += 4) hex += view.getUint32(at + i, false).toString(16).padStart(8, "0");
      at += bytesPerDigest;
      return hex;
    }
    return readString();
  };

  const skipGame = (): void => {
    readVarint();
    for (let text = 0; text < 5; text += 1) skipString();
    const partCount = readVarint();
    for (let p = 0; p < partCount; p += 1) {
      need(1);
      const flags = bytes[at]!;
      at += 1;
      if ((flags & FLAG_ROM_IS_TITLE) === 0) skipString();
      readVarint();
      skipDigest(20);
      skipDigest(4);
      for (let text = 0; text < 3; text += 1) skipString();
      if ((flags & FLAG_ALT_SHA1) !== 0) {
        const alternates = readVarint();
        for (let a = 0; a < alternates; a += 1) skipDigest(20);
      }
    }
  };

  const count = readVarint();
  let last = count - 1;
  if (only !== null) {
    last = -1;
    for (const position of only) if (position > last) last = Math.min(position, count - 1);
  }
  for (let g = 0; g <= last; g += 1) {
    if (only !== null && !only.has(g)) {
      skipGame();
      continue;
    }
    const id = readVarint();
    const title = readString();
    const cloneOf = readString();
    const setName = readString();
    const status = readString();
    const kind = readString();
    const partCount = readVarint();
    const parts: StoredPart[] = [];
    let lowerTitle: string | null = null;
    for (let p = 0; p < partCount; p += 1) {
      need(1);
      const flags = bytes[at]!;
      at += 1;
      const rom = (flags & FLAG_ROM_IS_TITLE) !== 0 ? (lowerTitle ??= title.toLowerCase()) : readString();
      const sizeValue = readVarint();
      const sha1 = readDigest(20);
      const crc32 = readDigest(4);
      const region = readString();
      const revision = readString();
      const partStatus = readString();
      // Optional keys assigned, not spread: the same keys in the same order, one object fewer.
      const part: StoredPart = { rom, size: sizeValue === 0 ? null : sizeValue - 1, sha1, crc32, region, revision };
      if (partStatus !== "") part.status = partStatus;
      if ((flags & FLAG_ALT_SHA1) !== 0) {
        const alternates = readVarint();
        const altSha1: string[] = [];
        for (let a = 0; a < alternates; a += 1) altSha1.push(readDigest(20));
        part.altSha1 = altSha1;
      }
      parts.push(part);
    }
    const game: StoredGame = { id, title, parts };
    if (cloneOf !== "") game.cloneOf = cloneOf;
    if (setName !== "") game.setName = setName;
    if (status !== "") game.status = status;
    if (kind !== "") game.kind = kind as ReleaseKind;
    emit(g, game);
  }
  if (only === null && at !== bytes.length) throw new Error("a packed game shard has trailing bytes");
}

const HEX_DIGEST = /^[0-9a-f]+$/;

/**
 * A shard's texts as UTF-8, encoded together and handed out in order.
 *
 * **Encoding is a host call in the guest** (Ether's `TextEncoder` wraps a Go function), and a shard
 * has one or more texts a game. They are joined and encoded once; an all-ASCII shard knows each
 * text's byte length from its character length, and any other is joined with a separator that no
 * text contains and cut at the separators. A text asked for out of turn, or a shard whose texts
 * contain the separator, is encoded on its own — the bytes are the same either way.
 */
class TextBatch {
  private readonly texts: readonly string[];
  private readonly bytes: Uint8Array | null;
  private readonly ascii: boolean;
  private next = 0;
  private at = 0;

  constructor(texts: readonly string[]) {
    this.texts = texts;
    const joined = texts.join("");
    this.ascii = isAscii(joined);
    if (this.ascii) this.bytes = utf8Encode(joined);
    else if (joined.indexOf(SEPARATOR) < 0) this.bytes = utf8Encode(texts.join(SEPARATOR));
    else this.bytes = null;
  }

  /** `text`'s bytes, from the batch when it is the next one there. */
  take(text: string): Uint8Array {
    if (this.bytes === null || this.texts[this.next] !== text) return utf8Encode(text);
    this.next += 1;
    const start = this.at;
    const end = this.ascii ? start + text.length : this.bytes.indexOf(SEPARATOR_BYTE, start);
    const stop = end < 0 ? this.bytes.length : end;
    this.at = this.ascii ? stop : stop + 1;
    return this.bytes.subarray(start, stop);
  }
}

/** Joins a non-ASCII shard's texts: a control character no title or file name has been seen to carry. */
const SEPARATOR = "\u0001";
const SEPARATOR_BYTE = 1;

/** A byte buffer that doubles as it fills: the encoder's only output. */
class ByteWriter {
  private bytes = new Uint8Array(64 * 1024);
  private view = new DataView(this.bytes.buffer);
  private at = 0;
  private readonly batch: TextBatch | null;

  constructor(batch: TextBatch | null = null) {
    this.batch = batch;
  }

  private room(count: number): void {
    if (this.at + count <= this.bytes.length) return;
    let size = this.bytes.length * 2;
    while (size < this.at + count) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(this.bytes.subarray(0, this.at));
    this.bytes = grown;
    this.view = new DataView(grown.buffer);
  }

  byte(value: number): void {
    this.room(1);
    this.bytes[this.at++] = value;
  }

  varint(value: number): void {
    if (!Number.isFinite(value) || value < 0) throw new Error(`cannot pack ${value} as a number`);
    let rest = Math.floor(value);
    this.room(8);
    while (rest >= 0x80) {
      this.bytes[this.at++] = (rest % 0x80) | 0x80;
      rest = Math.floor(rest / 0x80);
    }
    this.bytes[this.at++] = rest;
  }

  /** Length-prefixed UTF-8. */
  string(text: string): void {
    if (text === "") {
      this.byte(0);
      return;
    }
    this.encoded(this.batch === null ? utf8Encode(text) : this.batch.take(text));
  }

  encoded(encoded: Uint8Array): void {
    this.varint(encoded.length);
    this.room(encoded.length);
    this.bytes.set(encoded, this.at);
    this.at += encoded.length;
  }

  /**
   * A digest as raw bytes when it is a hex string of the expected width, else as text.
   *
   * The `kind` byte keeps this lossless: a digest that is not valid hex, or not the width the
   * field expects, is written as a string and reads back exactly. An empty digest costs one
   * byte, which is the case that matters — most records have no CRC32.
   */
  digest(value: string, bytesPerDigest: number): void {
    if (value === "") {
      this.byte(0);
      return;
    }
    if (value.length === bytesPerDigest * 2 && HEX_DIGEST.test(value)) {
      this.byte(1);
      this.room(bytesPerDigest);
      // Eight hex digits a word: both widths (20 and 4 bytes) are whole words.
      for (let i = 0; i < bytesPerDigest; i += 4) {
        this.view.setUint32(this.at + i, Number.parseInt(value.slice(i * 2, i * 2 + 8), 16), false);
      }
      this.at += bytesPerDigest;
      return;
    }
    this.byte(2);
    this.encoded(utf8Encode(value));
  }

  done(): Uint8Array {
    return this.bytes.subarray(0, this.at);
  }
}

/** Bytes as a string of the same length, one character a byte, built in blocks. */
function binaryString(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) {
    pieces.push(String.fromCharCode.apply(null, bytes.subarray(at, at + 8192) as unknown as number[]));
  }
  return pieces.join("");
}
