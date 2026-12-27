// The file list of a `.torrent`, read from the front of the cached file and nothing more.
//
// A torrent's metainfo is a bencoded dictionary whose `info` dictionary lists every file with its
// exact `length` (BEP 3). Its keys are sorted, so `files` comes before `pieces`, and `pieces` is
// nearly all of the file: Minerva's Wii set torrent is 8,351,420 bytes, of which the 3,847 files take
// about 500 KB and the piece hashes 7,847,220 (measured 2026-12-01). So the list is read from the
// front, a chunk at a time, and the parse stops at the end of `files`: the piece hashes are never read.
//
// The info dictionary is content-addressed by the infohash, so the lengths a torrent lists are fixed
// for as long as its infohash is: a set's sizes read once are good until the set's magnet changes.

import { utf8Decode } from "./bytes.ts";

/** One file the torrent holds: its path below the torrent's own folder, and its exact length. */
export interface TorrentFile {
  path: string[];
  length: number;
}

/** The first chunk read, and how much each further read adds. */
export const TORRENT_READ_CHUNK = 1 << 20;

/** Thrown when the bytes held end before the file list does: read more and parse again. */
class Truncated extends Error {}

/**
 * The files a cached `.torrent` lists, reading it from the front in chunks of at most `ceiling`
 * bytes (the host's per-call read limit) until the list is whole. Throws when the file is not a
 * multi-file torrent, or is not bencode.
 */
export async function readTorrentFiles(
  read: (range: { offset: number; length: number }) => Promise<Uint8Array>,
  size: number,
  ceiling: number,
): Promise<TorrentFile[]> {
  const step = Math.max(1, Math.min(TORRENT_READ_CHUNK, ceiling));
  let held = new Uint8Array(0);
  // **The parse goes on from the last whole file**, not from the front: an archive.org mirror's torrent lists
  // its uploader's every file (46,012 in 5 MB for one), and reading them all again with each chunk took minutes.
  const progress: Progress = { at: 0, files: null };
  while (true) {
    if (held.length < size) {
      const length = Math.min(step, size - held.length);
      const chunk = await read({ offset: held.length, length });
      if (chunk.length === 0) throw new Error(`the torrent ended at ${held.length} of its ${size} bytes`);
      const grown = new Uint8Array(held.length + chunk.length);
      grown.set(held, 0);
      grown.set(chunk, held.length);
      held = grown;
    }
    try {
      return parseFiles(held, progress);
    } catch (caught) {
      if (!(caught instanceof Truncated)) throw caught;
      if (held.length >= size) throw new Error("the torrent ends inside its file list");
    }
  }
}

/** How far a parse got: the files read whole, and where the next begins; no files before the list is reached. */
interface Progress {
  at: number;
  files: TorrentFile[] | null;
}

/** The file list of a torrent's bytes, or `Truncated` when they end before it does. */
export function torrentFiles(bytes: Uint8Array): TorrentFile[] {
  return parseFiles(bytes, { at: 0, files: null });
}

function parseFiles(bytes: Uint8Array, progress: Progress): TorrentFile[] {
  const reader = new Reader(bytes);
  if (progress.files !== null) {
    reader.at = progress.at;
    return reader.files(progress);
  }
  if (reader.peek() !== D) throw new Error("not a torrent: it does not start with a dictionary");
  reader.at += 1;
  while (reader.peek() !== E) {
    const key = reader.text();
    if (key !== "info") {
      reader.skip();
      continue;
    }
    if (reader.peek() !== D) throw new Error("the torrent's info is not a dictionary");
    reader.at += 1;
    while (reader.peek() !== E) {
      const field = reader.text();
      if (field === "files") return reader.files(progress);
      // Keys are sorted (BEP 3): past `files` with none seen, this is a one-file torrent.
      if (field > "files") throw new Error("the torrent holds one file, not a set");
      reader.skip();
    }
    throw new Error("the torrent's info lists no files");
  }
  throw new Error("the torrent has no info dictionary");
}

const D = 0x64; // d
const L = 0x6c; // l
const I = 0x69; // i
const E = 0x65; // e
const COLON = 0x3a;
const NOT_ASCII = /[^\x00-\x7f]/;

class Reader {
  at = 0;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  peek(): number {
    if (this.at >= this.bytes.length) throw new Truncated();
    return this.bytes[this.at]!;
  }

  /** A byte string's length and where its bytes start; the reader is left after it. */
  private span(): { start: number; length: number } {
    let length = 0;
    let digits = 0;
    while (this.peek() !== COLON) {
      const digit = this.bytes[this.at]! - 0x30;
      if (digit < 0 || digit > 9 || digits > 15) throw new Error(`not bencode at byte ${this.at}`);
      length = length * 10 + digit;
      digits += 1;
      this.at += 1;
    }
    if (digits === 0) throw new Error(`not bencode at byte ${this.at}`);
    this.at += 1;
    const start = this.at;
    this.at += length;
    if (this.at > this.bytes.length) throw new Truncated();
    return { start, length };
  }

  text(): string {
    const { start, length } = this.span();
    // Short ASCII, nearly every key and name, is read here: the host's decoder is a call out of the engine,
    // and a large torrent has hundreds of thousands of them.
    if (length <= 512) {
      const text = String.fromCharCode.apply(null, this.bytes.subarray(start, start + length) as unknown as number[]);
      if (!NOT_ASCII.test(text)) return text;
    }
    return utf8Decode(this.bytes.subarray(start, start + length));
  }

  integer(): number {
    if (this.peek() !== I) throw new Error(`expected an integer at byte ${this.at}`);
    this.at += 1;
    let value = 0;
    let negative = false;
    if (this.peek() === 0x2d) {
      negative = true;
      this.at += 1;
    }
    while (this.peek() !== E) {
      const digit = this.bytes[this.at]! - 0x30;
      if (digit < 0 || digit > 9) throw new Error(`not bencode at byte ${this.at}`);
      value = value * 10 + digit;
      this.at += 1;
    }
    this.at += 1;
    if (!Number.isSafeInteger(value)) throw new Error(`an integer past 2^53 at byte ${this.at}`);
    return negative ? -value : value;
  }

  /** Step over one value of any kind. A byte string is stepped over by its length, never read. */
  skip(): void {
    const kind = this.peek();
    if (kind === I) {
      this.integer();
    } else if (kind === L || kind === D) {
      this.at += 1;
      while (this.peek() !== E) {
        if (kind === D) this.span();
        this.skip();
      }
      this.at += 1;
    } else {
      this.span();
    }
  }

  /** `info.files`: a list of `{length, path}` dictionaries. Each file read whole is noted in `progress`. */
  files(progress: Progress): TorrentFile[] {
    if (progress.files === null) {
      if (this.peek() !== L) throw new Error("the torrent's files are not a list");
      this.at += 1;
      progress.at = this.at;
      progress.files = [];
    }
    const out = progress.files;
    while (this.peek() !== E) {
      if (this.peek() !== D) throw new Error(`a torrent file entry is not a dictionary at byte ${this.at}`);
      this.at += 1;
      let length = -1;
      let path: string[] | null = null;
      while (this.peek() !== E) {
        const key = this.text();
        if (key === "length") {
          length = this.integer();
        } else if (key === "path") {
          if (this.peek() !== L) throw new Error(`a torrent file's path is not a list at byte ${this.at}`);
          this.at += 1;
          const parts: string[] = [];
          while (this.peek() !== E) parts.push(this.text());
          this.at += 1;
          path = parts;
        } else {
          this.skip();
        }
      }
      this.at += 1;
      if (length < 0 || path === null || path.length === 0) throw new Error(`a torrent file entry lacks its length or path near byte ${this.at}`);
      out.push({ path, length });
      progress.at = this.at;
    }
    this.at += 1;
    return out;
  }
}
