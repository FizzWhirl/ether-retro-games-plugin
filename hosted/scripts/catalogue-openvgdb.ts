// OpenVGDB, read once by the catalogue build and joined to each platform's games by CRC-32 (spec #11,
// ADR-0081): what goes into the platform's metadata file as each game's `openvgdb` record, the year and
// genre published items carry.
//
// An install used to download the 8.7 MB release ZIP, scan its 42 MB SQLite member in the guest and keep
// a 15 MB sharded KV index. The answer is the same on every install, so the build reads it in Node and
// an install reads it from the file it adopts.
//
// **Keyed by the CRC-32** a No-Intro or Redump DAT publishes, the one the catalogue matches on: a game
// is looked up by its first part's CRC, lower case as the catalogue stores it.
//
// **Release rows are merged first-non-empty.** A ROM usually has one RELEASES row per region, and a
// later blank row must not erase a year an earlier one gave; any fixed preference among regions would
// be a choice this data cannot justify. Of duplicate dumps (one CRC, several ROM rows) the first wins.
import { zipDirectory, zipMemberBytes } from "../src/testing/digest.ts";
import { rowNumber, rowText, SqliteReader } from "./sqlite.ts";
import type { OpenVgdbGame } from "../src/sources/catalogue-metadata.ts";

/** The release the database is cut from. Bump this together with the URL. */
export const VGDB_TAG = "v29.0";

export const VGDB_URL = `https://github.com/OpenVGDB/OpenVGDB/releases/download/${VGDB_TAG}/openvgdb.zip`;

/** A four-digit year at the start of `releaseDate`; OpenVGDB also stores full dates. */
function yearOf(value: string): number | undefined {
  const match = /^(\d{4})(?:\D|$)/.exec(value.trim());
  const year = match === null ? 0 : Number(match[1]);
  return year > 0 ? year : undefined;
}

/** `releaseGenre` is comma-separated; keep the order, drop blanks and repeats. */
function genresOf(value: string): string[] {
  const out: string[] = [];
  for (const part of value.split(",")) {
    const genre = part.trim();
    if (genre !== "" && !out.includes(genre)) out.push(genre);
  }
  return out;
}

/** A lower-case 8-digit CRC, as the catalogue stores it, or null. Accepts a leading `0x` and surrounding space. */
function normaliseCrc(value: string): string | null {
  const cleaned = value.trim().replace(/^0x/i, "").toLowerCase();
  return /^[0-9a-f]{8}$/.test(cleaned) ? cleaned : null;
}

/** Each CRC's year and genre, from the release ZIP; a ROM with neither is left out. */
export async function readOpenVgdb(zip: Uint8Array): Promise<Map<string, OpenVgdbGame>> {
  const at = zipDirectory(zip)
    .map((record, index) => ({ name: record.name, index }))
    // The release also holds macOS's resource fork, `__MACOSX/._openvgdb.sqlite`, which is no database.
    .filter((record) => /\.sqlite$/i.test(record.name) && !record.name.startsWith("__MACOSX/"))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0];
  if (at === undefined) throw new Error("the OpenVGDB archive holds no .sqlite member");
  const database = zipMemberBytes(zip, at.index);
  const reader = await SqliteReader.open(async (offset, length) => database.subarray(offset, offset + length));

  const releases = new Map<number, OpenVgdbGame>();
  await reader.each("RELEASES", (row) => {
    const romId = rowNumber(row, "romID");
    if (romId === null) return;
    const info = releases.get(romId) ?? {};
    const year = yearOf(rowText(row, "releaseDate"));
    if (info.year === undefined && year !== undefined) info.year = year;
    const genres = genresOf(rowText(row, "releaseGenre"));
    if (info.genres === undefined && genres.length > 0) info.genres = genres;
    releases.set(romId, info);
  });

  const out = new Map<string, OpenVgdbGame>();
  await reader.each("ROMs", (row) => {
    const crc = normaliseCrc(rowText(row, "romHashCRC"));
    const romId = rowNumber(row, "romID");
    if (crc === null || romId === null || out.has(crc)) return;
    const release = releases.get(romId);
    if (release !== undefined && (release.year !== undefined || release.genres !== undefined)) out.set(crc, release);
  });
  return out;
}
