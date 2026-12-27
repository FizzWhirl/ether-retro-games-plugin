// The metadata services an install contacts, as Ether's enrichment integrations (ADR-0079, ADR-0081).
//
// LaunchBox's images and the libretro box art describe games; neither lists one. Each is declared
// in the manifest's `contributes.integrations`, so the owner finds it under Settings › Integrations ›
// Metadata, beside TMDB, with an on/off switch and a status badge. Ether keeps the switch in the
// settings document as `integration.<key>.enabled` and answers it on every settings read, true by
// default (`runtimeContentSettings`, contract.md "In the pin since `d4e67b45d`").
//
// **Off means not fetched and not shown.** A service turned off is not downloaded or refreshed, and
// nothing it supplied reaches an item or a RomM answer: published items lose it at the next publish,
// because the switches are part of the decoration fingerprint (`decoration`). What it downloaded
// before stays in the cache until Ether evicts it, so turning it back on shows it again at once.
//
// **A card exists only for what an install contacts** (ADR-0081). LaunchBox's text ships in the built
// catalogue and is always on; its card covers the images a client fetches from LaunchBox's host, which
// no published item carries, so its switch is not part of the fingerprint.
//
// The badge reads the plugin's own KV key `integration.<key>.status` (`integration-status.ts`).

import type { SettingsDocument } from "../settings.ts";
import { readSettings } from "../settings.ts";
import { ART_SOURCE } from "./artwork.ts";
import { ART_INTEGRATION, IGDB_INTEGRATION, LAUNCHBOX_INTEGRATION, RA_INTEGRATION } from "./integration-status.ts";

export {
  ART_INTEGRATION,
  IGDB_INTEGRATION,
  LAUNCHBOX_INTEGRATION,
  RA_INTEGRATION,
  statusKey,
  writeStatus,
  type IntegrationStatus,
} from "./integration-status.ts";

/** Which metadata services the owner has on. */
export interface MetadataServices {
  /** Images from LaunchBox's image host: screenshots, logos, box backs and sides, 3D boxes, fanart. */
  launchbox: boolean;
  /** Box art from the libretro thumbnail sets. */
  art: boolean;
  /**
   * Screenshots, artwork and trailers from IGDB for an opened game, with the owner's Twitch keys
   * (`igdb.ts`). Ether answers the switch off while either key is empty (`runtimeContentSettings`).
   */
  igdb: boolean;
  /**
   * A game's achievement list from RetroAchievements when it is opened, with the owner's web API key
   * (`retroachievements.ts`). Ether answers the switch off while the key is empty.
   */
  retroachievements: boolean;
}

export const ALL_SERVICES: MetadataServices = { launchbox: true, art: true, igdb: true, retroachievements: true };

/** The settings key Ether answers a switch under. */
export function enabledKey(key: string): string {
  return `integration.${key}.enabled`;
}

/** The switches in a settings document. Only an explicit `false` is off: Ether answers every switch. */
export function servicesOf(document: SettingsDocument): MetadataServices {
  return {
    launchbox: document[enabledKey(LAUNCHBOX_INTEGRATION)] !== false,
    art: document[enabledKey(ART_INTEGRATION)] !== false,
    igdb: document[enabledKey(IGDB_INTEGRATION)] !== false,
    retroachievements: document[enabledKey(RA_INTEGRATION)] !== false,
  };
}

export async function readServices(host: { settings?: { get(): unknown } }): Promise<MetadataServices> {
  return servicesOf(await readSettings(host));
}

/**
 * What published items' decoration was built from (`Published.art`, `Wanted.art`): the cover source,
 * and which of the services whose data items carry were off. LaunchBox is not one: items carry its
 * description, which ships in the catalogue, and none of its images.
 *
 * With every service on it is `ART_SOURCE` itself, so the switches cost an install that never touches
 * them nothing. A switch moved changes it, and maintenance republishes every platform; the per-item hash
 * then writes only the items whose decoration changed (ADR-0027).
 */
export function decoration(services: MetadataServices): string {
  return services.art ? ART_SOURCE : "no-art";
}
