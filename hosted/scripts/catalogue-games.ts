// A built catalogue's games of one platform, read offline from its release files (`<slug>.idx` and
// `<slug>.meta.json`, `sources/prebuilt.ts`): for a scan that ties its findings to the games a build
// lists, such as Romhacking.net's (`romhacking-scan.ts`).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { prebuiltBlobName, prebuiltMetaName, type PrebuiltPlatform } from "../src/sources/prebuilt.ts";
import { IndexStore, type StoredGame } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

/** The platform's games in the catalogue files under `dir`, or null when it has none there. */
export async function catalogueGames(dir: string, slug: string): Promise<StoredGame[] | null> {
  const metaPath = join(dir, prebuiltMetaName(slug));
  const blobPath = join(dir, prebuiltBlobName(slug));
  if (!existsSync(metaPath) || !existsSync(blobPath)) return null;
  const file = JSON.parse(readFileSync(metaPath, "utf8")) as PrebuiltPlatform;
  const host = new MemoryHost();
  const ref = await new BlobStore(host, LIBRARY_KEY).put(prebuiltBlobName(slug), new Uint8Array(readFileSync(blobPath)));
  if (ref !== file.meta.blob?.ref) throw new Error(`${prebuiltBlobName(slug)} is ${ref}, not ${file.meta.blob?.ref}`);
  const store = new IndexStore(host.kv, host);
  await store.adoptPlatform(file.meta, file.ids);
  return await store.games(slug, 0, file.meta.games);
}
