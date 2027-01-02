// The trusted set's own ZIP of one disc, from the platform's set index (ADR-0059).

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
// @marketplace import { stockDiscArchive } from "../editions/stock-list.ts";
// @marketplace import { told } from "../editions/stock-record.ts";
import { CollectionIndexer, archiveUrl, isZip, wantedKeys, type SetArchive } from "../providers/collections.ts";
import { BlobStore } from "./blob.ts";
import { beyondAccount } from "./restricted.ts";
import { trustedArchive, trustedSets } from "./trusted.ts";

export interface WholeCandidate {
  identifier: string;
  name: string;
  size: number;
  url: string;
}

/** The trusted set's ZIP of the disc this sheet belongs to: one disc of a game, by the sheet's own name. */
export async function discArchive(host: Host, disc: { platformSlug: string; title: string; sheet: string }): Promise<WholeCandidate | null> {
  // @marketplace if (await told(host, disc.platformSlug)) return await stockDiscArchive(host, disc);
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const names = { title: disc.title, rom: disc.sheet, platformSlug: disc.platformSlug };
  let trusted: ReadonlySet<string> | null = null;
  let chosen: SetArchive | null = null;
  for (const key of wantedKeys(disc.title, disc.sheet)) {
    for (const archive of await indexer.candidates(disc.platformSlug, key, blobs).catch(() => [])) {
      if (!isZip(archive.name) || !(archive.size > 0)) continue;
      if (trustedArchive(names, archive.name) !== null) continue;
      trusted ??= await trustedSets(host, disc.platformSlug);
      if (!trusted.has(archive.identifier)) continue;
      // An item only signed-in users may download, with no account saved: its fetch would end in a 401.
      if (await beyondAccount(host, archive.identifier)) continue;
      if (chosen === null || archive.published > chosen.published) chosen = archive;
    }
    if (chosen !== null) break;
  }
  return chosen === null ? null : { identifier: chosen.identifier, name: chosen.name, size: chosen.size, url: archiveUrl(chosen) };
}
