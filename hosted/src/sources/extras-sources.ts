// Where an extras set's facts come from on Minerva (ADR-0042), as pure readers.
//
// - **The set's torrent** names every file and its exact length; Minerva's listing rounds sizes
//   ("16.45 MB"), and a ZIP's headers need the exact one.
// - **The set's listing** links each file's page (`/rom?id=`).
// - **A file's page** gives that file's CRC-32 and SHA-1 — of the zip, not its content (checked:
//   `Tetris (World) (Rev 1).zip` is `3f70da8f`, the cartridge inside `46df91ad`).

import { utf8Decode } from "./bytes.ts";

export const MINERVA_SITE = "https://minerva-archive.org";

/** The torrent Minerva publishes for one set: `Minerva_Myrient - <set path with " - " for "/">.torrent`. */
export function setTorrentUrl(setPath: string): string {
  const name = `Minerva_Myrient - ${setPath.replace(/\/+$/, "").split("/").join(" - ")}.torrent`;
  return `${MINERVA_SITE}/assets/Minerva_Myrient_v0.3/${encodeURIComponent(name)}`;
}

/** A set's listing page. */
export function setListingUrl(setPath: string): string {
  return `${MINERVA_SITE}/browse/${setPath.replace(/\/+$/, "").split("/").map(encodeURIComponent).join("/")}/`;
}

/**
 * Every file of a multi-file torrent: its path (joined with `/`) and exact length.
 *
 * Read by searching for each file entry's `6:lengthi…e4:pathl…e` rather than decoding the whole
 * dictionary: a set's torrent is up to 6 MB, most of it piece hashes nothing here needs, and a byte
 * loop over it runs at guest speed. Entries are found with the engine's own `indexOf`.
 *
 * **Throws when the bytes are no whole list of files** (an error page answered as 200, a download cut
 * short), as the full parser does (`readTorrentFiles`): read as "no files", a page emptied a platform's
 * updates and DLC for a week. `pieces` follows `files`, since the keys are sorted (BEP 3), so a
 * torrent holding all its piece hashes holds its whole list.
 */
export function torrentFiles(bytes: Uint8Array): Array<{ path: string; size: number }> {
  // **One byte a character, made by the engine.** A byte loop, or a UTF-8 decode of each name in guest
  // code, took 36 s for PS3's 23,433 files (measured live, 2026-11-25). As Latin-1 every bencoded
  // length is a character count, entries are found by the engine's own `indexOf`, and only the names
  // are turned into UTF-8, natively.
  const text = latin1(bytes);
  if (!text.startsWith("d")) throw new Error("not a torrent: it does not start with a dictionary");
  let end = 0;
  const out: Array<{ path: string; size: number }> = [];
  let at = text.indexOf("6:lengthi");
  while (at >= 0) {
    const lengthEnd = text.indexOf("e", at + 9);
    const length = Number(text.slice(at + 9, lengthEnd));
    if (lengthEnd < 0 || !Number.isInteger(length)) break;
    // `path` follows `length` in a file's dictionary (keys are sorted; `md5sum` would come between).
    const path = text.indexOf("4:pathl", lengthEnd);
    if (path < 0 || path > lengthEnd + 128) {
      at = text.indexOf("6:lengthi", lengthEnd);
      continue;
    }
    const pieces: string[] = [];
    let cursor = path + 7;
    while (cursor < text.length && text.charCodeAt(cursor) !== 0x65 /* e */) {
      const colon = text.indexOf(":", cursor);
      const size = Number(text.slice(cursor, colon));
      if (colon < 0 || !Number.isInteger(size)) break;
      pieces.push(fromLatin1Utf8(text.slice(colon + 1, colon + 1 + size)));
      cursor = colon + 1 + size;
    }
    if (pieces.length > 0) out.push({ path: pieces.join("/"), size: length });
    end = cursor;
    at = text.indexOf("6:lengthi", cursor);
  }
  if (out.length === 0) throw new Error("the torrent lists no files");
  const hashes = text.indexOf("6:pieces", end);
  const colon = hashes < 0 ? -1 : text.indexOf(":", hashes + 8);
  const length = colon < 0 ? Number.NaN : Number(text.slice(hashes + 8, colon));
  if (!Number.isInteger(length) || colon + 1 + length > text.length) throw new Error("the torrent ends before its piece hashes do");
  return out;
}

/** Bytes as a string of one character each, built by the engine a chunk at a time. */
function latin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(at, at + 8192) as unknown as number[]));
  }
  return parts.join("");
}

/** UTF-8 bytes held one a character, as the text they encode. */
function fromLatin1Utf8(raw: string): string {
  if (!/[\x80-\xff]/.test(raw)) return raw;
  try {
    return decodeURIComponent(escape(raw));
  } catch {
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return utf8Decode(bytes);
  }
}
