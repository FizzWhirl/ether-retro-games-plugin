// A platform meta whose metadata file names box art for some games, as the catalogue build writes it
// (`sources/catalogue-metadata.ts`), for tests whose store is a double.
import { BlobStore } from "../src/sources/blob.ts";
import { metadataFileText, type GameMetadata } from "../src/sources/catalogue-metadata.ts";
import { utf8Length } from "../src/sources/bytes.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import type { Host } from "../src/host.ts";
import type { PlatformMeta } from "../src/sources/store.ts";

/** `meta` with a metadata file in `host`'s cache giving each game id in `art` that box-art file. */
export async function withBoxArt(host: Host, meta: PlatformMeta, art: Record<number, string>): Promise<PlatformMeta> {
  return await withMetadata(host, meta, Object.fromEntries(Object.entries(art).map(([id, file]) => [id, { art: file }])));
}

/** `meta` with a metadata file in `host`'s cache holding these games' records. */
export async function withMetadata(host: Host, meta: PlatformMeta, records: Record<number, GameMetadata>): Promise<PlatformMeta> {
  const games = new Map<number, GameMetadata>(Object.entries(records).map(([id, record]) => [Number(id), record]));
  const text = metadataFileText({}, games);
  const ref = await new BlobStore(host, LIBRARY_KEY).putText(`${meta.slug}.metadata.json`, text);
  return { ...meta, metadata: { ref, bytes: utf8Length(text), games: games.size } };
}
