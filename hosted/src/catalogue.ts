// The catalogue: what exists, and how a hash finds it.
//
// The interface and its records. Two implementations:
//
//   IndexCatalogue     `index-catalogue.ts`, over the KV index ingest writes. What ships.
//   InMemoryCatalogue  `testing/fixture-catalogue.ts`, four demo games with no I/O, for tests
//                      and the dev server. Never in the bundle.
//
// Nothing here fetches, verifies or serves bytes. Those are resolution's job and
// they happen after an item is already identified — the same split the removed Python sidecar
// drew between its DAT module and its resolution module.

import type { ReleaseKind } from "./sources/release-kinds.ts";

export interface Part {
  romName: string;
  size: number;
  crc32: string;
  md5: string;
  sha1: string;
  /** Disc number for a multi-disc set, when the name carries one. */
  disc?: number;
}

export interface Game {
  /** Stable across restarts and re-ingests, because clients store it. */
  id: number;
  platformSlug: string;
  title: string;
  /** The name a file has on disk, which is what Grout's file list shows. */
  fsName: string;
  /** The DAT's own name for the set (MAME's short name), where it has one. */
  setName?: string;
  region: string;
  revision: string;
  parts: Part[];
  /**
   * The kind of release the catalogue classed the game as (`release-kinds.ts`), absent for a plain
   * game: a hack, a fan translation, a demo. A client is told it in the game's `tags`, since the title
   * does not always say it (a RetroAchievements hack is named by RetroAchievements).
   */
  kind?: ReleaseKind;
  description?: string;
  developer?: string;
  publisher?: string;
  genres?: string[];
  players?: string;
  rating?: number;
  year?: number;
  /**
   * When the game's platform was last imported, as an ISO time; RomM's `created_at`.
   *
   * Absent where the catalogue keeps none. See {@link updatedAt}.
   */
  createdAt?: string;
  /**
   * When what a client is shown of this game last changed, as an ISO time: its platform's last import
   * or publish, whichever is later (ADR-0074). RomM's `updated_at`, and what `updated_after` filters on,
   * so a listing never shows a game whose time contradicts its own filter.
   */
  updatedAt?: string;
}

export interface Platform {
  slug: string;
  name: string;
  records: number;
}

export interface Page {
  items: Game[];
  total: number;
}

/**
 * What the routes need. Every method may be a promise: the fixture catalogue is
 * synchronous, and the KV-backed one is not, and a route should not have to know
 * which it was given.
 */
export interface Catalogue {
  platforms(): Maybe<Platform[]>;
  page(options: {
    platformSlug?: string;
    /**
     * Several platforms at once, which is what a real client asks for.
     *
     * `platform_ids` is the plural, comma-separated form every RomM client except Grout sends,
     * and honouring only the singular one meant a client filtering to one platform paged the
     * **entire** library: measured live, `/api/roms?platform_ids=<snes>` answered
     * `total: 46932` with items from `3do`. A client paging 100 at a time therefore needs ~470
     * requests per platform, and the filter it set appears to do nothing.
     */
    platformSlugs?: readonly string[];
    search?: string;
    /**
     * Only games whose {@link Game.updatedAt} is after this time, in epoch milliseconds: Argosy's
     * changes pass (`updated_after`, ADR-0074). A game with no time is kept, because leaving out
     * a game that may have changed is the direction that loses it.
     */
    updatedAfter?: number;
    offset: number;
    limit: number;
  }): Maybe<Page>;
  item(id: number): Maybe<Game | null>;
  bySha1(sha1: string): Maybe<Game | null>;
  byCrc32(crc32: string, size?: number): Maybe<Game | null>;
  /**
   * Whether publish made this game an Ether item, which is what a download is minted against. A game
   * found by id can be a 1G1R variant publish left out: it opens, and has nothing to stream.
   *
   * Optional because the fixture catalogue has no notion of publishing; absent, every game counts.
   */
  isPublished?(game: Game): Maybe<boolean>;
  /**
   * Every external id a client should hold for one platform.
   *
   * Optional because the fixture catalogue has no notion of publishing — the adapter then
   * reads the published records itself. A catalogue that *is* the published view answers
   * from the same place `page` does, so the two can never disagree: a platform that never
   * published must contribute its whole index to both, or a client is told to delete a
   * platform it was just shown.
   */
  externalIds?(platformSlug: string): Promise<string[]>;
  /** The external ids this viewer is shown of a platform, or null when that is not known and any may be. Optional as {@link externalIds} is. */
  listedIds?(platformSlug: string): Promise<ReadonlySet<string> | null>;
  /**
   * The slug of the platform with this RomM id (`platformId`), without applying the viewer's Rules;
   * null when the catalogue holds none.
   *
   * Optional; a caller falls back to `platforms()`. It exists because `platforms()` is the
   * viewer's view, and working that out costs a pass over every platform (ADR-0025), which a
   * request that only needs to turn a `platform_id` into a slug should not pay.
   */
  slugOf?(id: number): Maybe<string | null>;
  /**
   * A platform's name as `platforms()` lists it, before two equal names are told apart, without the
   * pass over every platform `platforms()` costs: a game's payload names its platform with it.
   *
   * Optional; a caller falls back to `displayName` (`sources/platforms.ts`).
   */
  platformName?(platformSlug: string): Maybe<string | null>;
  /**
   * The platforms whose games cannot be read now (their index is lost and not yet imported again),
   * sorted. `platforms()` leaves them out and `page` lists none of their games; the routes answer
   * 503 where only such a platform could answer, and `/api/roms/identifiers` answers 503 while any
   * is listed here, so no client deletes a library that is being rebuilt (ADR-0073).
   *
   * Optional: the fixture catalogue never loses a platform.
   */
  unavailable?(): Promise<string[]>;
}

export type Maybe<T> = T | Promise<T>;

/**
 * The catalogue cannot answer for these platforms right now: their index blob was evicted from the
 * cache and maintenance has not imported them again yet (ADR-0024, ADR-0028).
 *
 * Thrown where a wrong answer would cost a client data — a delete list that omits a platform, or a
 * 404 for a game that exists — so the route can answer 503 instead. A listing does not throw: it
 * leaves the platforms out of both `total` and `items`, so the two agree.
 */
export class CatalogueUnavailable extends Error {
  readonly slugs: readonly string[];

  constructor(slugs: readonly string[]) {
    super(`the index of ${slugs.join(", ")} is being rebuilt; ask again later`);
    this.name = "CatalogueUnavailable";
    this.slugs = slugs;
  }
}
