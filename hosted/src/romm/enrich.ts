// Box art and LaunchBox's text and images for a browse, on the request path.
//
// `artwork.ts` matches a title to a box, the platform's metadata file (`catalogue-metadata.ts`) holds
// LaunchBox's record of each game, and `payload.ts` takes `coverUrl`, `media` and `metadatum`. This
// connects them to the routes.
//
// ## Covers come with the catalogue
//
// Each game's box-art file was matched by the catalogue build against libretro's listing and ships
// in the platform's metadata file (ADR-0081); the route reads it (`gameMetadata`) and this turns it
// into a URL. No listing is fetched on a browse, and a platform the install imported itself has none.
//
// ## LaunchBox
//
// LaunchBox's text and images ship in the built catalogue (ADR-0081), so a page reads them from the
// shards of the metadata file its games are in (`gameMetadata`) and nothing is matched here
// (`launchboxOf`, which `itemPayload` applies to the record it is handed). The text is always served; the images only while the owner has LaunchBox on,
// because the client fetches them from LaunchBox's host (ADR-0079).

import { coverUrlOf } from "../sources/artwork.ts";
import type { GameMetadata } from "../sources/catalogue-metadata.ts";
import { mediaOf, toMetadatum, type GameMedia } from "../sources/launchbox.ts";
import { ALL_SERVICES, type MetadataServices } from "../sources/integrations.ts";
import type { Game } from "../catalogue.ts";

/** Box art for one item, its LaunchBox images, and its text metadata. */
export interface Enrichment {
  coverUrl?: string;
  media?: GameMedia;
  metadatum?: Record<string, unknown>;
}

/**
 * LaunchBox's part of one game's decoration, from its record in the metadata file: its text in RomM's
 * `metadatum` shape, always, and its images while LaunchBox is on.
 *
 * `summaryOf` in `payload.ts` prefers `game.description` and falls back to `metadatum.summary`, which
 * is where the description reaches the top-level `summary`. The listing and the detail both come
 * through here, so a client sees the same genres, year and companies in each.
 */
export function launchboxOf(metadata: GameMetadata | undefined, services: MetadataServices = ALL_SERVICES): Enrichment {
  const record = metadata?.launchbox;
  if (record === undefined) return {};
  const out: Enrichment = {};
  const metadatum = toMetadatum(record);
  if (Object.keys(metadatum).length > 0) out.metadatum = metadatum;
  const media = services.launchbox ? mediaOf(record) : undefined;
  if (media !== undefined) out.media = media;
  return out;
}

/**
 * Cover URLs for a page of games, keyed by item id. The covers are what the
 * catalogue build matched (`metadata`, by game id), the same the detail route and publishing read.
 */
export async function enrichList(
  metadata: ReadonlyMap<number, GameMetadata>,
  games: readonly Game[],
  services: MetadataServices = ALL_SERVICES,
): Promise<Map<number, Enrichment>> {
  const out = new Map<number, Enrichment>();
  const byPlatform = new Map<string, Game[]>();
  for (const game of games) {
    const group = byPlatform.get(game.platformSlug);
    if (group === undefined) byPlatform.set(game.platformSlug, [game]);
    else group.push(game);
  }

  for (const [slug, group] of byPlatform) {
    if (!services.art) continue;
    for (const game of group) {
      const coverUrl = coverUrlOf(slug, metadata.get(game.id));
      if (coverUrl !== undefined) out.set(game.id, { ...out.get(game.id), coverUrl });
    }
  }
  return out;
}

/** Box art for a detail page; LaunchBox's part is {@link launchboxOf}'s. */
export async function enrichDetail(
  metadata: GameMetadata | undefined,
  game: Game,
  services: MetadataServices = ALL_SERVICES,
): Promise<Enrichment> {
  const out: Enrichment = {};

  // A service turned off adds nothing (ADR-0079).
  if (services.art) {
    const coverUrl = coverUrlOf(game.platformSlug, metadata);
    if (coverUrl !== undefined) out.coverUrl = coverUrl;
  }

  return out;
}
