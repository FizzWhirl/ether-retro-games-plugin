// What this install's set indexes hold of a disc game, asked by the CHD copies (`disc-chd.ts`, `chd-set.ts`) and a set's
// own archive (`whole.ts`). The Marketplace version, which keeps no index, answers the same from a source plugin's list
// (`editions/stock-list.ts`).

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, itemFileUrl, wantedKeys, type DiscImage } from "../providers/collections.ts";
// @full-only
import { isMinerva } from "../providers/minerva.ts";
import { loadProviders } from "../providers/registry.ts";
// @end-full
// @marketplace import { stockBuiltAt, stockChd, stockChds, stockDebridDisc } from "../editions/stock-list.ts";
// @marketplace import { stockRecord, told } from "../editions/stock-record.ts";
import { BlobStore } from "../sources/blob.ts";
import { baseOf } from "../sources/names.ts";
import { beyondAccount } from "../sources/restricted.ts";
import { trustedSets } from "../sources/trusted.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { providerOptions } from "./provider-options.ts";

export { itemFileUrl };

/** A CHD as a source lists it. */
export type IndexedChd = Pick<DiscImage, "identifier" | "name" | "size" | "crc32" | "published">;

/** Whether the set indexes are consulted: they are archive.org's, so not with that source off. */
export async function setsOn(host: Host): Promise<boolean> {
  // @marketplace if ((await stockRecord(host)) !== null) return true;
  const { enabled } = await providerOptions(host);
  return enabled === undefined || enabled === null || enabled.includes("archive_org");
}

const indexerOf = (host: Host, blobs: BlobStore): CollectionIndexer => new CollectionIndexer(host.kv, { blobs });

/** When the platform's index was built, or null with none. */
export async function indexBuiltAt(host: Host, platformSlug: string): Promise<number | null> {
  // @marketplace if (await told(host, platformSlug)) return await stockBuiltAt(host, platformSlug);
  return await indexerOf(host, new BlobStore(host, LIBRARY_KEY)).builtAt(platformSlug).catch(() => null);
}

/** The newest trusted set's CHD named exactly `stem` (lower case), for the disc `file` names, or null. */
export async function indexedChd(host: Host, disc: { platformSlug: string; title: string; file: string; stem: string }): Promise<IndexedChd | null> {
  // @marketplace if (await told(host, disc.platformSlug)) return await stockChd(host, disc);
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = indexerOf(host, blobs);
  let trusted: ReadonlySet<string> | null = null;
  let chosen: DiscImage | null = null;
  for (const key of wantedKeys(disc.title, disc.file)) {
    for (const image of await indexer.discImages(disc.platformSlug, key, blobs).catch(() => [])) {
      // **Exactly the release's name**: a Redump CHD set names each disc as Redump does, so a preview,
      // a hack or another region under the same title is never it.
      if (baseOf(image.name).replace(/\.chd$/i, "").toLowerCase() !== disc.stem || !(image.size > 0)) continue;
      trusted ??= await trustedSets(host, disc.platformSlug);
      if (!trusted.has(image.identifier)) continue;
      // An item only signed-in users may download, with no account saved: a job's fetch would end in
      // a 401 on every retry while the device waits, so another set's CHD, or the game's files, instead.
      if (await beyondAccount(host, image.identifier)) continue;
      if (chosen === null || image.published > chosen.published) chosen = image;
    }
    if (chosen !== null) break;
  }
  return chosen;
}

/** A platform's CHDs from trusted sets, by their file name without `.chd`, lower-cased. */
export type ChdsByStem = ReadonlyMap<string, readonly IndexedChd[]>;

/**
 * CHDs by their file name, by the list they came from. **A publish asks for them at every window of games**, and
 * naming PlayStation's 23,201 took 1.0 s each time (2026-12-25): most of its preparing, and on a busy Mac, with
 * windows cut to 25 games, 170 to 190 ms a game.
 */
const stemsOf = new WeakMap<readonly DiscImage[], ChdsByStem>();

function chdsByStem(images: readonly DiscImage[]): ChdsByStem {
  const made = stemsOf.get(images);
  if (made !== undefined) return made;
  const byStem = new Map<string, DiscImage[]>();
  for (const image of images) {
    if (!/\.chd$/i.test(image.name)) continue;
    const stem = baseOf(image.name).slice(0, -".chd".length).toLowerCase();
    const same = byStem.get(stem);
    if (same === undefined) byStem.set(stem, [image]);
    else same.push(image);
  }
  stemsOf.set(images, byStem);
  return byStem;
}

/** The platform's CHDs by name, and which of their sets are trusted. */
export async function indexedChds(host: Host, platformSlug: string): Promise<{ byStem: ChdsByStem; trusted: { has(identifier: string): boolean } }> {
  // @marketplace if (await told(host, platformSlug)) return await stockChds(host, platformSlug);
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const byStem = chdsByStem(await indexerOf(host, blobs).allDiscImages(platformSlug, blobs).catch(() => []));
  return { byStem, trusted: byStem.size === 0 ? new Set() : await trustedSets(host, platformSlug) };
}

/** The disc's ZIP in a torrent of Minerva's, from the stored index alone, or null. */
export async function debridDisc(host: Host, disc: { title: string; sheet: string; platformSlug: string }, deadlineAt: number): Promise<PlayableSource | null> {
  // @full-only
  const minerva = loadProviders(host, await providerOptions(host)).providers.find(isMinerva);
  return minerva === undefined ? null : await minerva.discArchive(disc, { deadlineAt, fetch: false });
  // @end-full
  // @marketplace return (await told(host, disc.platformSlug)) ? await stockDebridDisc(host, disc) : null;
}
