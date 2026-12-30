// A file of a set's torrent served whole through the owner's debrid (ADR-0071).

import type { Host } from "../host.ts";
// @full-only
import { MINERVA_SITE } from "./extras-sources.ts";
import { readFileDigests, type FileDigests } from "./minerva-page.ts";
// @end-full
import type { PlayableSource } from "./verify.ts";

/**
 * A file of a Minerva set served whole from the debrid, at its torrent's exact size (ADR-0071): what
 * a one-file game is listed and downloaded as when no archive.org copy is (`kind: "debrid"`), or the
 * debrid's copy of the trusted archive archive.org also holds under the same name and size.
 */
export interface DebridCopy {
  set: string;
  name: string;
  size: number;
  infoHash: string;
  magnet: string;
  fileCount: number;
  /** Its file page's id, which names its own SHA-1 (`withFileDigest`). */
  id?: number;
  /** Minerva's SHA-1 of the file, read from its page, which the served bytes must have. */
  sha1?: string;
  /** Its path in the torrent, where a source plugin gave it (`torrentFile`). */
  file?: string;
}

// @full-only
/**
 * The library that mirrors archive.org uploads. **Its torrent is the uploader's, not the item's**:
 * one holds the Wii U disc and eShop WUA sets and a PS Vita set (5,454 files), so a file's base
 * name may be in more than one of them, and Ether's debrid refuses a bare name that matches more than
 * one file (`ChooseFile`, `internal/debrid/provider.go`). Such a file is selected by its path.
 */
export const ARCHIVE_MIRROR = "Internet Archive/";
// @end-full

/**
 * What a release's `file` names for one file of a set: its path in the torrent for an archive.org
 * mirror (Ether matches a path that ends the torrent's own on a folder boundary, so the torrent's root
 * folder is not needed), its name otherwise, as it always was.
 */
export function torrentFile(file: { set: string; name: string; file?: string }): string {
  // @full-only
  return file.set.startsWith(ARCHIVE_MIRROR) ? `${file.set}${file.name}` : file.name;
  // @end-full
  // @marketplace return file.file ?? file.name;
}

/**
 * The release for a {@link DebridCopy}: the file whole (an archive's MIME and no `container`, so
 * Ether does not open a member; a loose image's bytes as they are), marked `cachedOnly` so a set torrent
 * of thousands of games is never queued at the debrid, and its exact size declared, with Minerva's own
 * SHA-1 of it when read (`withFileDigest`): Ether then refuses a truncated or substituted file.
 */
export function debridWholeSource(copy: DebridCopy, id: string, label: string): PlayableSource {
  const archive = /\.([^./\\]+)$/.exec(copy.name)?.[1]?.toLowerCase() ?? "";
  return {
    id,
    // Only a one-file game's listed archive is served this way (`intake/listed-copy.ts`, ADR-0071).
    origin: "listed",
    pattern: "release",
    mime:
      archive === "7z"
        ? "application/x-7z-compressed"
        : archive === "rar"
          ? "application/vnd.rar"
          : archive === "zip"
            ? "application/zip"
            : "application/octet-stream",
    size: copy.size,
    label,
    ...(copy.sha1 === undefined ? {} : { sha1s: [copy.sha1] }),
    release: {
      magnet: copy.magnet,
      infoHash: copy.infoHash,
      file: torrentFile(copy),
      ...(copy.fileCount > 0 ? { fileCount: copy.fileCount } : {}),
      cachedOnly: true,
    },
  };
}

// @full-only
/**
 * A debrid copy with Minerva's SHA-1 of it, read from its file page (`readFileDigests`): what the served
 * bytes are then checked against. The copy as it was when it has no page id or the page cannot be read
 * in `timeoutMs` (its exact size is still declared); **null when the page names another file or another
 * size**, which is not the file the listing names.
 */
export async function withFileDigest(host: Host, copy: DebridCopy, timeoutMs?: number): Promise<DebridCopy | null> {
  if (copy.id === undefined || copy.sha1 !== undefined) return copy;
  let digests: FileDigests;
  try {
    digests = await readFileDigests(host, MINERVA_SITE, copy.id, timeoutMs);
  } catch {
    return copy;
  }
  if (digests.name !== copy.name || digests.size !== copy.size) return null;
  return { ...copy, sha1: digests.sha1 };
}
// @end-full
// @marketplace export { withFileDigest } from "../editions/stock-refresh.ts";
