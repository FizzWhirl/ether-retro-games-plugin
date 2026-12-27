// En-ROMs as a source (ADR-0091): a fan translation's file, from archive.org's En-ROMs collection.
//
// **What the collection holds** (measured 2026-12-17 on the Super Famicom collection). A platform's
// collection ZIP holds one TorrentZip per DAT `<machine>`, named `<machine>.zip`, which holds that
// machine's roms (the cartridge and any notes the DAT lists). archive.org's extractor serves a member
// of the collection ZIP alone, but only one level deep: the per-game ZIP is reachable at
// `/download/En-ROMs/En-ROMs/<collection>/<machine>.zip`, its `.sfc` inside is not.
//
// So the provider offers that per-game ZIP as a **wrapper**: the resolver downloads it (signed, like
// every BlobStore fetch when an account is saved), takes the member the DAT names and checks its SHA-1
// against the DAT. No search or index: the DAT names the file, and the machine is the file's name
// without its extension.
//
// **A name the extractor refuses.** A member stored under a name that is not UTF-8 (a CP437 or
// Latin-1 "é": 3 of the 532 Super Famicom machines, measured 2026-12-17) answers 503 from archive.org's
// extractor under every spelling. For a machine whose name is not ASCII, the per-game ZIP is offered a
// second time, read from the collection ZIP by range (`sources/ranged-zip.ts`), after the extractor's.
//
// **Which ZIP** (measured on every cartridge DAT, 2026-12-17). On most platforms the machine is the
// rom's name without its extension. Elsewhere it is not: an MSX machine adds `(Cartridge)` or
// `(Floppy)`, a floppy game's disks carry `(Disk 1)`, and some X68000 games keep their untranslated
// disks untagged. The game's title is the machine's name (`groupGames` takes it from the DAT), so the
// ZIP is named by the title first and by the rom second. A platform with several DATs (MSX, MSX2,
// MSX Turbo-R) is asked in each collection, since nothing stored says which DAT listed the game:
// archive.org answers a member a collection does not hold with a 503 in about a second.
//
// **Any file on a platform with an enabled collection**, tag or not: some En-ROMs machines carry no
// `[T-En` tag (a "Woolsey Uncensored Edition"), and the import lists every En-ROMs game as a fan
// translation whatever its name says (ADR-0091), so a name cannot tell which games the collection
// holds. A file it does not hold costs one refused request. Every other platform answers nothing.

import type { Candidate } from "./archiveorg.ts";
import { ENROMS_ITEM, enRomsCollectionUrl, enRomsDiscFileUrl, enRomsFileUrl, enRomsHoldingZip, enRomsMemberUrl, enRomsOf } from "../sources/enroms.ts";
import { ENROMS_DISC_FILES, type EnRomsDiscFile } from "../sources/enroms-disc-files.ts";

export const KEY = "enroms";

/** The collection's tag, which a DAT machine's name, and so a title taken from it, carries; two open it with a parenthesis (`(T-En by …`). */
const TAG = /[[(]T-En\b/;

/** Plain ASCII, which archive.org's extractor serves under any stored encoding. */
const ASCII = /^[\x20-\x7e]*$/;

export class EnRomsProvider {
  readonly key = KEY;
  readonly label = "En-ROMs (archive.org)";
  private readonly discFiles: Readonly<Record<string, readonly EnRomsDiscFile[]>>;

  constructor(options: { discFiles?: Readonly<Record<string, readonly EnRomsDiscFile[]>> } = {}) {
    this.discFiles = options.discFiles ?? ENROMS_DISC_FILES;
  }

  /**
   * A disc platform's file, by its SHA-1: the pinned file of that SHA-1 (`enroms-disc-files.ts`), with
   * its own size and checksums, when it is a loose file. The resolver downloads it signed and checks the
   * SHA-1. One in a ZIP is offered as that ZIP instead (`wrappers`).
   */
  async verified(_title: string, expected: { sha1: string; alt?: readonly string[] }, _options: object = {}): Promise<Candidate | null> {
    for (const sha1 of [expected.sha1, ...(expected.alt ?? [])]) {
      const found = enRomsDiscFileUrl(sha1, this.discFiles);
      if (found === null || enRomsHoldingZip(found.entry, found.file) !== null) continue;
      return { identifier: ENROMS_ITEM, name: found.file.name, url: found.url, size: found.file.size, sha1: found.file.sha1, md5: "", crc32: found.file.crc32 };
    }
    return null;
  }

  /** A platform with an enabled En-ROMs collection. */
  covers(platformSlug: string): boolean {
    return enRomsOf(platformSlug).length > 0;
  }

  /**
   * **A file the collection holds, which only a download reaches**: a disc platform's pinned file (by
   * name and CRC-32), or any fan translation on a platform of per-game ZIPs (a name cannot say which
   * games the collection holds, so the catalogue's kind does). Neither is in the set index a play reads,
   * and a play cannot download, so it answers pending and the job fetches the file (`play.ts`).
   * Measured live before: once Minerva's Xbox listings were fetched, nothing else was pending, and a
   * play of a translation's XISO answered 409 `no_source`.
   */
  holds(platformSlug: string, part: { rom: string; crc32: string; kind?: string }): boolean {
    for (const entry of enRomsOf(platformSlug)) {
      if (entry.layout === "zipped") {
        if (part.kind === "translation") return true;
        continue;
      }
      const file = this.discFiles[entry.dat]?.find((each) => each.name === part.rom);
      if (file !== undefined && (part.crc32 === "" || file.crc32.toLowerCase() === part.crc32.toLowerCase())) return true;
    }
    return false;
  }

  /** The per-game ZIPs that may hold `wanted`, when the platform has an En-ROMs collection. */
  async wrappers(title: string, options: { wanted?: string; platformSlug?: string } = {}): Promise<Candidate[]> {
    const { wanted, platformSlug } = options;
    if (wanted === undefined || platformSlug === undefined) return [];
    // The title names a machine only when it is the DAT's name, tag and all: a request's title is often
    // the plain game's ("3x3 Eyes"), which no ZIP is named after. The file always names one. One
    // machine's rom name has a space before its extension; the machine and its ZIP have none.
    const machines = new Set([...(TAG.test(title) ? [title.trim()] : []), wanted.replace(/\.[^.]+$/, "").trim()].filter((name) => name !== ""));
    const candidates: Candidate[] = [];
    // A disc platform's pinned file held in a ZIP: the file alone, taken out of that ZIP by the host
    // (ether#1618) and checked by its pinned CRC-32 and size, or SHA-1 when it has one.
    for (const entry of enRomsOf(platformSlug)) {
      if (entry.layout !== "discs") continue;
      const file = this.discFiles[entry.dat]?.find((each) => each.name === wanted);
      const zip = file === undefined ? null : enRomsHoldingZip(entry, file);
      if (file === undefined || zip === null) continue;
      candidates.push({
        identifier: ENROMS_ITEM,
        name: file.name,
        url: enRomsFileUrl(entry, file.at === "" ? file.name : file.at),
        size: file.size,
        sha1: file.sha1,
        md5: "",
        crc32: file.crc32,
        zipMember: { zip: zip.url, member: zip.member },
      });
    }
    for (const machine of machines) {
      const name = `${machine}.zip`;
      for (const entry of enRomsOf(platformSlug)) {
        if (entry.layout !== "zipped") continue;
        const url = enRomsMemberUrl(entry, name);
        candidates.push({ identifier: ENROMS_ITEM, name, url, size: null, sha1: "", md5: "", crc32: "" });
        if (!ASCII.test(name)) {
          const zip = enRomsCollectionUrl(entry);
          candidates.push({ identifier: ENROMS_ITEM, name, url: `${url}#by-range`, size: null, sha1: "", md5: "", crc32: "", inZip: { zip, member: name } });
        }
      }
    }
    return candidates;
  }
}
