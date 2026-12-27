// `GET /api/collections/virtual`: RomM's automatic collections, which Argosy shows as its "Browse by
// Series" row (`getVirtualCollections("collection")`, synced as `CollectionType.SERIES`). Only the
// `collection` type is answered with content, from libretro's franchise lists, which the catalogue
// build reads into each platform's metadata file (`metadataFranchises`, ADR-0081); every other type is
// an empty list, which Argosy reads as "none" rather than as a failure.
//
// Argosy reads a name and the games; Grout keys each series on its `id` and shows it by its `rom_count`,
// so every field of RomM's `VirtualCollectionSchema` is sent.

import { gameExternalId } from "../intake/items.ts";
import { json, type Response } from "../http.ts";
import type { Host } from "../host.ts";
import { base64Encode, utf8Encode } from "../sources/bytes.ts";
import { metadataFranchises, type MetadataBlob } from "../sources/catalogue-metadata.ts";
import { IndexStore } from "../sources/store.ts";
import type { Context } from "./routes.ts";

export async function virtualCollections(ctx: Context): Promise<Response> {
  if ((ctx.query.get("type") ?? "") !== SERIES_TYPE) return json(200, []);
  const slugs = (await ctx.catalogue.platforms()).map((platform) => platform.slug);
  const { series, at } = await everySeries(ctx.host, new IndexStore(ctx.host.kv, ctx.host), slugs);
  // **Only the games this viewer is shown**: a franchise names every release, those 1G1R leaves out and those a
  // Rule hides too, and a shelf counted and named games that then answered 404.
  const listed = new Map<string, ReadonlySet<string> | null>();
  for (const slug of slugs) listed.set(slug, (await ctx.catalogue.listedIds?.(slug)) ?? null);
  const shown = series.map(({ name, games }) => ({
    name,
    ids: games.filter(({ slug, id }) => listed.get(slug)?.has(gameExternalId(slug, id)) ?? true).map(({ id }) => id),
  }));
  // A shelf of one is not a series to browse.
  return json(200, shown.filter(({ ids }) => ids.length > 1).map(({ name, ids }) => seriesPayload(name, ids, at)));
}

/** The one type served: RomM's name for a series. */
const SERIES_TYPE = "collection";

/** A franchise's releases on every platform, whoever may see them. */
interface Series {
  name: string;
  games: Array<{ slug: string; id: number }>;
}

/** RomM's `VirtualCollectionSchema`. */
function seriesPayload(name: string, romIds: number[], at: string) {
  return {
    id: virtualId(name),
    type: SERIES_TYPE,
    name,
    description: "",
    rom_ids: romIds,
    rom_count: romIds.length,
    path_cover_small: null,
    path_cover_large: null,
    path_covers_small: [] as string[],
    path_covers_large: [] as string[],
    is_public: false,
    is_favorite: false,
    is_virtual: true,
    is_smart: false,
    created_at: at,
    updated_at: at,
  };
}

/** RomM's id for a virtual collection (`VirtualCollection.id`): its name and type as Python writes them in JSON, in URL-safe base64. */
function virtualId(name: string): string {
  const ascii = JSON.stringify(name).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return base64Encode(utf8Encode(`{"name": ${ascii}, "type": "${SERIES_TYPE}"}`)).replace(/\+/g, "-").replace(/\//g, "_");
}

const merged = { key: "", series: [] as Series[], at: "" };

/**
 * Every platform's series, merged by name. Kept in the instance until a platform's metadata file changes,
 * so nothing of a viewer's goes in it.
 */
async function everySeries(host: Host, store: IndexStore, slugs: readonly string[]): Promise<{ series: Series[]; at: string }> {
  const blobs: Array<{ slug: string; blob: MetadataBlob }> = [];
  let latest = "";
  for (const slug of slugs) {
    const platform = await store.platform(slug).catch(() => null);
    if (platform?.metadata === undefined) continue;
    blobs.push({ slug, blob: platform.metadata });
    if (platform.builtAt > latest) latest = platform.builtAt;
  }
  const key = blobs.map(({ blob }) => blob.ref).concat(latest).join(",");
  if (key === merged.key) return merged;
  const bySeries = new Map<string, Series>();
  for (const { slug, blob } of blobs) {
    for (const [name, ids] of Object.entries((await metadataFranchises(host, blob)) ?? {})) {
      const fold = name.toLowerCase();
      const entry = bySeries.get(fold) ?? { name, games: [] };
      for (const id of ids) entry.games.push({ slug, id });
      bySeries.set(fold, entry);
    }
  }
  merged.key = key;
  merged.series = [...bySeries.values()].filter(({ games }) => games.length > 1).sort((a, b) => a.name.localeCompare(b.name));
  merged.at = latest;
  return merged;
}
