// Minerva's own SHA-1 of its loose files, harvested by the catalogue build and published beside each
// platform's index as `<slug>.minerva.json`.
//
// A Minerva file page (`/rom?id=N`) names the size and SHA-1 of the file the set's torrent holds
// (`romPageDigests`), and no listing or endpoint names them in bulk, so a play could read at most two
// pages in its time (`PAGE_READS`). The build reads every page of the sets below once, keeps what it
// read (`scripts/catalogue-minerva.ts`, re-reading only a row that is new or changed), and publishes
// the files whose SHA-1 the platform's catalogue holds. An install folds them into its Minerva index
// (`MinervaProvider.build`), so such a file is the catalogue's file before a byte is fetched: the
// resolver serves it on its checksum, and 1G1R counts it as a copy the install holds.
//
// **Only loose files.** A ZIP's page names the ZIP's SHA-1, never the ROM inside, which a DAT already
// names (`datMatch`); on a platform whose games are ZIPs (`zipGames`: arcade, DOS) the ZIP is the file.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { utf8Decode } from "./bytes.ts";
import { NotPrebuilt, prebuiltFile, prebuiltIndex } from "./prebuilt.ts";

/**
 * The Minerva sets whose pages the build reads, by platform: the r-Roms sets whose loose files are the
 * catalogue's dumps. Measured 2026-12-18 by sampling 20 pages a set against the catalogue's SHA-1s
 * (ADR-0095): Ghostware's European GameCube ISOs 17 of 20, its Asian ones 20 of 20; Wii's WBFS sets,
 * the CHD sets, NKit and the WUAs 0 of 20, and every No-Intro and Redump set on Minerva is zipped. Each
 * row's page is read once, and again only when the listing changes it.
 */
export const MINERVA_PAGE_SETS: Readonly<Record<string, readonly string[]>> = {
  ngc: ["Internet Archive/kodi_amp_spmc_canada/EuropeanGamecubeCollectionByGhostware/", "Internet Archive/kodi_amp_spmc_canada/AsiaGamecubeCollectionByGhostware/"],
  // FinalBurn Neo's full non-merged set (ADR-0099): each ZIP is an arcade game whole. archive.org serves
  // it to a signed-in account; Minerva's mirror is a further copy. Its SHA-1s come in one read of the
  // mirrored item; 9 sampled pages named the item's SHA-1 (2026-12-19).
  arcade: ["Internet Archive/chadmaster/fbnarcade-fullnonmerged/arcade/"],
};

/** One harvested file: its set, its name in the torrent, its exact size and Minerva's SHA-1 of it. */
export type MinervaDigest = [set: string, name: string, size: number, sha1: string];

/** `<slug>.minerva.json`: the platform's harvested files whose SHA-1 its catalogue holds. */
export function prebuiltMinervaName(slug: string): string {
  return `${slug}.minerva.json`;
}

/** Where a Minerva index build reads a platform's harvested digests from. */
export interface MinervaDigestSource {
  /** The platform's digests, or null when it has none. Throws when they cannot be had. */
  digests(slug: string): Promise<MinervaDigest[] | null>;
}

/** A platform's harvested digests from the built catalogue at `base`, checked by their hash. */
export function prebuiltMinervaDigests(host: Host, base: string, format: number): MinervaDigestSource {
  return {
    async digests(slug) {
      if (MINERVA_PAGE_SETS[slug] === undefined) return null;
      const entry = (await prebuiltIndex(host, base, format)).platforms[slug]?.minerva;
      if (entry === undefined) throw new NotPrebuilt(`the built catalogue has no ${prebuiltMinervaName(slug)}`);
      const ref = await prebuiltFile(host, base, prebuiltMinervaName(slug), entry, `minerva-${slug}.json`);
      const blobs = new BlobStore(host, LIBRARY_KEY);
      try {
        return minervaDigests(utf8Decode(await blobs.read(ref)));
      } finally {
        // Read once, into the Minerva index: the download is not kept.
        await Promise.resolve(host.cache.delete(ref)).catch(() => undefined);
      }
    },
  };
}

/** The digests of a `<slug>.minerva.json`'s text, each checked for shape; any other entry is dropped. */
export function minervaDigests(text: string): MinervaDigest[] {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error("a Minerva digest file is a list");
  return parsed.filter(
    (entry): entry is MinervaDigest =>
      Array.isArray(entry) &&
      typeof entry[0] === "string" &&
      typeof entry[1] === "string" &&
      typeof entry[2] === "number" &&
      Number.isSafeInteger(entry[2]) &&
      entry[2] > 0 &&
      typeof entry[3] === "string" &&
      /^[0-9a-f]{40}$/.test(entry[3]),
  );
}
