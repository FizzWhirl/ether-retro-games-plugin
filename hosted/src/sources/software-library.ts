// The Internet Archive's Software Library: one archive.org item per game, as a platform's copies
// (ADR-0077).
//
// archive.org holds TOSEC's home-computer dumps twice. Once as a pack, one zip of the whole platform
// (C64's is 19.7 GB, and its listing alone is 172 MB, far past what `packs.ts` can read), and once as
// the Software Library: an item per file, holding the original `.d64` or `.adf` and its SHA-1. The
// set index (`providers/collections.ts`) finds neither: its sets name their archives after the games,
// and a collection of 100,000 items is not a set.
//
// Reading the items is one `/metadata` call each, 102,322 for C64, so it is done once, in the build
// that makes the catalogue (`scripts/build-catalogue.ts`), and resumed there day by day. The build
// keeps the files whose SHA-1 the platform's catalogue holds and publishes them beside the platform's
// index as `<slug>.library.json`. An install reads that file into the platform's digest buckets
// (ADR-0032) while it builds its set index (`set-index-build.ts`), so a game the library holds plays
// from its own item by range, exactly as a loose file of a set does. Measured 2026-12-11, 40 matches
// a platform checked by SHA-1: C64 39, Amiga 38, Amstrad CPC 40.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { utf8Decode } from "./bytes.ts";
import { NotPrebuilt, prebuiltFile, prebuiltIndex } from "./prebuilt.ts";

/**
 * The Software Library collections read for a platform.
 *
 * Only where the library holds the catalogue's own dumps. Measured 2026-12-11 against the catalogue's
 * default kinds: C64 6,274 of 13,550 titles, Amstrad CPC 1,815 of 2,462, Amiga 1,893 of 12,019. Left
 * out because the hashes do not match: ZX Spectrum (the library holds `.z80` snapshots, the catalogue
 * `.tzx` tapes; 0 of 40), Atari ST (hard-disk installs, zipped), Sharp X68000 (other dumps). Atari
 * 8-bit and ZX81 already read TOSEC's packs (`PACK_PLATFORMS`).
 */
export const SOFTWARE_LIBRARY: Readonly<Record<string, readonly string[]>> = {
  c64: ["softwarelibrary_c64"],
  acpc: ["softwarelibrary_cpc"],
  amiga: ["softwarelibrary_amiga"],
};

/** One file of the library: its item, its name in that item, its size and SHA-1. */
export type LibraryFile = [identifier: string, name: string, size: number, sha1: string];

/** `<slug>.library.json`: the platform's library files whose SHA-1 its catalogue holds. */
export function prebuiltLibraryName(slug: string): string {
  return `${slug}.library.json`;
}

/** Where a set index build reads a platform's library files from. */
export interface LibrarySource {
  /** The platform's files, or null when it has no library. Throws when the files cannot be had. */
  files(slug: string): Promise<LibraryFile[] | null>;
}

/** A platform's library files from the built catalogue at `base`, checked by their hash. */
export function prebuiltLibrary(host: Host, base: string, format: number): LibrarySource {
  return {
    async files(slug) {
      if (SOFTWARE_LIBRARY[slug] === undefined) return null;
      const entry = (await prebuiltIndex(host, base, format)).platforms[slug]?.library;
      if (entry === undefined) throw new NotPrebuilt(`the built catalogue has no ${prebuiltLibraryName(slug)}`);
      const ref = await prebuiltFile(host, base, prebuiltLibraryName(slug), entry, `library-${slug}.json`);
      const blobs = new BlobStore(host, LIBRARY_KEY);
      try {
        return libraryFiles(utf8Decode(await blobs.read(ref)));
      } finally {
        // Read once, into the set index's own part: the download is not kept.
        await Promise.resolve(host.cache.delete(ref)).catch(() => undefined);
      }
    },
  };
}

/** The files of a library file's text, each checked for shape; a file in any other shape is none. */
export function libraryFiles(text: string): LibraryFile[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error("a library file is a list");
  return parsed.filter(
    (file): file is LibraryFile =>
      Array.isArray(file) &&
      typeof file[0] === "string" &&
      typeof file[1] === "string" &&
      typeof file[2] === "number" &&
      file[2] > 0 &&
      typeof file[3] === "string" &&
      /^[0-9a-f]{40}$/.test(file[3]),
  );
}
