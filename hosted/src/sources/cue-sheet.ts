// A disc's cue sheet, written out instead of fetched.
//
// **Why this exists.** A set's cue sheet sits in the same archive as its image, and where that
// archive is a solid 7z Ether decodes it from the start for every member it extracts
// (`archive.extract` takes one member a call). Measured live (2026-11-28): a PlayStation disc's 98-byte
// sheet took 375 s, as long as its 747 MB image.
//
// A Redump sheet for a disc with one track is three fixed lines naming the image, so its text can be
// guessed: a handful of track modes and line endings. **A guess is only ever used when its SHA-1 is
// the catalogue's**, so a wrong guess costs nothing and a right one is the exact file.

import { utf8Encode } from "./bytes.ts";
import { sha1Hex } from "./sha1.ts";

/** A sheet longer than this is not guessed at: it names many tracks, whose gaps cannot be known. */
const MAX_SHEET_BYTES = 512;

/** Track modes Redump writes for a disc's only track, most common first. */
const MODES = ["MODE2/2352", "MODE1/2352", "AUDIO", "MODE1/2048", "MODE2/2336"];

/**
 * The bytes of the cue sheet `rom`, if it describes one image among `siblings` and one of the usual
 * forms has the SHA-1 `wanted.sha1`. Null when it cannot be told: the caller then fetches the file.
 */
export function writtenCueSheet(rom: string, siblings: readonly string[], wanted: { sha1?: string; size?: number | null }): Uint8Array | null {
  if (!/\.cue$/i.test(rom) || !wanted.sha1 || !wanted.size || wanted.size > MAX_SHEET_BYTES) return null;
  const base = rom.slice(0, -4);
  // The image a one-track sheet names is its own name with the image's extension.
  const images = siblings.filter((name) => name !== rom && name.slice(0, name.lastIndexOf(".")) === base && /\.(bin|img|iso)$/i.test(name));
  const sha1 = wanted.sha1.toLowerCase();
  for (const image of images) {
    for (const mode of MODES) {
      const lines = [`FILE "${image}" BINARY`, `  TRACK 01 ${mode}`, "    INDEX 01 00:00:00"];
      for (const text of [`${lines.join("\r\n")}\r\n`, `${lines.join("\n")}\n`, lines.join("\r\n"), lines.join("\n")]) {
        const bytes = utf8Encode(text);
        if (bytes.length === wanted.size && sha1Hex(bytes) === sha1) return bytes;
      }
    }
  }
  return null;
}

/**
 * The files a cue sheet names (`FILE "name" BINARY`), in order. A sheet is the disc's own account of
 * what it is made of, which the checksum lists a catalogue is built from do not always match: a
 * track with the same bytes as another release's is filed once, under one of them.
 */
export function sheetFiles(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const quoted = /^\s*FILE\s+"([^"]+)"/i.exec(line);
    const bare = quoted ?? /^\s*FILE\s+(\S+)\s+\S+\s*$/i.exec(line);
    if (bare !== null) names.push(bare[1]!);
  }
  return names;
}

/** The files `sheet` names that are not among `have`, compared without case. */
export function absentFromSet(sheet: string, have: readonly string[]): string[] {
  const held = new Set(have.map((name) => name.toLowerCase()));
  return sheetFiles(sheet).filter((name) => !held.has(name.toLowerCase()));
}
