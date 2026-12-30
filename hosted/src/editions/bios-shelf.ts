// The source plugin's BIOS files (ADR-0128): one release lists every file it can get, with the platform and
// checksums each is known by, and each file is a release of its own, opened at its address (`sources/bios-file.ts`).

import type { Copy } from "../intake/offered.ts";
import { firmwareManifest } from "../romm/firmware.ts";
import { biosAvailable, biosUrl } from "../sources/bios-file.ts";
import { splitKey, type BiosEntry } from "../sources/firmware.ts";

/** The release that lists them; a file's own is `bios.<sha1>`. */
const LIST = "bios.list";

export const isBiosRelease = (id: string): boolean => id.startsWith("bios.");

interface Row {
  slug: string;
  name: string;
  entry: BiosEntry;
}

function rows(): Row[] {
  return [...firmwareManifest()].flatMap(([key, entry]) => {
    const parts = splitKey(key);
    return parts === null || !biosAvailable(entry) ? [] : [{ ...parts, entry }];
  });
}

const rowOf = (sha1: string): Row | undefined => rows().find(({ entry }) => entry.sha1.toLowerCase() === sha1.toLowerCase());
const sizeOf = ({ entry }: Row): { size?: number } => (Number(entry.size) > 0 ? { size: Number(entry.size) } : {});

/** The answer to a `bios` lookup: the list, or the one file whose SHA-1 it names. */
export function biosStreams(name: string, sha1: string): object[] {
  if (sha1 === "") return [{ name, ether: { lazy: true, id: LIST, releaseName: "BIOS files" } }];
  const row = rowOf(sha1);
  return row === undefined ? [] : [{ name, ether: { lazy: true, id: `bios.${row.entry.sha1.toLowerCase()}`, releaseName: row.name, ...sizeOf(row) } }];
}

/** The list's rows are `<platform>|<file name>|<crc32>|<md5>|<sha1>`. */
export function biosFiles(id: string): Array<{ path: string; size?: number }> {
  if (id === LIST) return rows().map((row) => ({ path: [row.slug, row.name, row.entry.crc, row.entry.md5, row.entry.sha1].join("|"), ...sizeOf(row) }));
  const row = rowOf(id.slice("bios.".length));
  return row === undefined ? [] : [{ path: row.name, ...sizeOf(row) }];
}

export function biosUrlOf(id: string): Copy | null {
  const row = rowOf(id.slice("bios.".length));
  const url = row === undefined ? null : biosUrl(row.entry);
  return url === null ? null : { path: row!.name, url };
}
