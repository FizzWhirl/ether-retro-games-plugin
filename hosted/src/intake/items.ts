// The library Ether's console reads: platform containers and game items.
//
// Everything up to here serves the **adapter**, which answers Grout directly from
// the packed index. Ether's own item store is a second representation, and it is
// the one the console browses, the facets count and the owner's rules filter. It
// stays empty until something upserts into it, which is what this module does.
//
// Two levels, because the kind declares two: a `platform` container and a `game`
// leaf whose `parentId` names its container. Ether derives sorts and facets from
// these, so the rules that matter are the ones it validates:
//
//   * `id` is the plugin's external id and must be **stable** across ingests, or
//     every rebuild looks like a delete plus an insert and owner edits (pins,
//     overrides) are lost. It is the packed record id modulo the platform, so
//     re-ingesting the same DAT produces the same ids.
//   * `parentId` must name a container declared in the same kind, and an item
//     whose parent is missing is a validation error rather than an orphan.
//   * `fields` must match the kind declaration exactly: `platformSlug`, `region`,
//     `format`, `language`, `genre`, `size`. A key the manifest does not declare
//     is rejected, and an indexed field the facets expect must actually be present
//     or the facet answers nothing for that item.
//   * `playable` is a leaf property, and a leaf with no bytes behind it must not
//     claim it — the resolver decides playability, not the catalogue.

import { utf8Encode } from "../sources/bytes.ts";
import { GAME_LEVEL } from "../library.ts";
import { resolvePlatform, setArchive } from "../sources/platforms.ts";
import type { PlatformMeta, StoredGame } from "../sources/store.ts";
import { utf8Length } from "../sources/bytes.ts";
import { SET_PARTS_BUDGET_BYTES, itemParts, type SetFile } from "../sources/zip-layout.ts";
import { chdFileName, type ChdSetDisc, type ChdSetHint } from "./chd-set.ts";
import { readsSoftwareList, softwareListNames } from "../providers/packs.ts";

/** One item as `kinds.upsert` accepts it. */
export interface KindItem {
  id: string;
  level: string;
  parentId?: string;
  index?: number;
  title: string;
  summary?: string;
  year?: number;
  /** The release date, in Unix seconds (`core.KindItem.Released`). */
  released?: number;
  /** The community rating on Ether's 0 to 10 scale (`core.KindItem.Rating`). */
  rating?: number;
  /**
   * Artwork roles for this item.
   *
   * Ether stores these in `plugin_item_art`, which is what the console's tiles read, so this is
   * the only way a published item can show a box. `poster` is a built-in role
   * (`core.BuiltinKindArtRoles`), so no manifest declaration is needed for it.
   */
  art?: Array<{ role: string; url: string }>;
  /**
   * Whether Ether may open this item's bytes.
   *
   * **Missing this made every download fail while the UI looked perfect.** Ether's
   * `KindResolver.OpenKind` reads `lv.Playable && item.Playable` before it will open a byte
   * source, and an item that is not playable is treated as a *container* — it looks for
   * playable children, finds none, and answers "no playable source". A game has no children,
   * so nothing was ever playable: measured on a live install, all 42,621 items had
   * `plugin_items.playable = 0` and every content request 404'd at the media route.
   *
   * The manifest already declares the level `playable: true`; this is the per-item half of the
   * same pair, and both are required.
   */
  playable?: boolean;
  /** Opaque to Ether: stored and handed back to the resolver verbatim. */
  hints?: unknown;
  fields?: Record<string, unknown>;
}

/**
 * The characters Ether allows in a plugin external id.
 *
 * `internal/plugins/host_kinds.go` validates `^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$` — spec §2.2,
 * "no ':' or '/'". Every id this module produced used a colon as its separator, so on a real
 * install **every platform's publish was refused**:
 *
 *   amiga: publish failed (plugins: kind item "platform:amiga": id must start with a letter or
 *                          digit and use letters, digits, dot, dash, underscore or tilde)
 *
 * The ingest was fine throughout; only the publish step failed, so the library stayed empty while
 * two dozen platforms sat ingested. A dot carries the same meaning with no escape needed, and a
 * slug is already lowercase alphanumerics and dashes (`platforms.ts`).
 */
const ID_SEPARATOR = ".";

/**
 * The external id of one game. Stable across ingests, because it is the record id.
 *
 * There is no container id any more. The kind declares a single playable level, so the library
 * lists games and the platform a game belongs to is a **field** — which is what an operator
 * expects to see and filter on. Two levels meant the library's front page was a list of consoles
 * and every game was one click down.
 */
export function gameItemId(slug: string, game: StoredGame): string {
  return gameExternalId(slug, game.id);
}

/**
 * The same id from the numeric value alone.
 *
 * The adapter knows a game's RomM id and its platform, but not the stored record; the external id
 * has to match what was published or Ether's `GetByRef` finds nothing. Kept next to `gameItemId` so
 * the two spellings cannot drift.
 */
export function gameExternalId(slug: string, id: number): string {
  return `game${ID_SEPARATOR}${slug}${ID_SEPARATOR}${id}`;
}

/**
 * Every field key `gameItem` can emit, in a stable order.
 *
 * Declared rather than observed, because the observed set varies by game: `region` is
 * absent on a game with no region and `format` on one whose name has no extension. A
 * fingerprint built from the observed set would therefore differ between platforms, and
 * one compared against a constant would never match, so every publish would rewrite
 * everything. This is the set the *mapper* can produce, which is what changes when a
 * plugin update adds a facet.
 *
 * `genre` and `language` joined it when OpenVGDB started filling them; without the change
 * the fingerprint would have matched and the new facets would have reached no install.
 *
 * `test/items.test.ts` holds it to the mapper: every key a game can produce must appear
 * here, so a field added to `gameItem` without this fails the gate instead of silently
 * reaching no install.
 */
export const ITEM_FIELDS = ["achievements", "art", "contentRating", "developer", "format", "genre", "language", "modes", "perspectives", "platform", "platformSlug", "playable", "players", "publisher", "region", "series", "size", "summary", "themes", "zip"].join(",");

/**
 * Which sources fill the values, bumped when one changes so every platform republishes once with
 * them: a key set that stays the same would otherwise match and the new values reach no install.
 *
 * | 2 | 2026-12-14: the year and genres fall back to LaunchBox's when OpenVGDB has none |
 * | 3 | 2026-12-14: release date, rating, developer, publisher, players, series, modes, themes and the
 * |   | content rating, from every source the catalogue holds (`itemMetadata`) |
 * | 4 | 2026-12-14: the achievement count at RetroAchievements |
 * | 5 | 2026-12-17: a game's parts carry its kind of release in the hints, so a play finds a copy of that
 * |   | kind (ADR-0091) |
 * | 6 | 2026-12-18: an X1, PC-98 or TIC-80 set's hints lay out its ZIP without a playlist (`setArchive`) |
 * | 7 | 2026-12-20: on a platform that reads a MAME software list, a game's parts carry its short names (ADR-0108) |
 */
export const ITEM_VALUES_REVISION = 7;

/** What a publish compares: the key set and the values' revision. */
// @full-only
export const ITEM_SHAPE = `${ITEM_FIELDS}|values${ITEM_VALUES_REVISION}`;
// @end-full
// @marketplace export const ITEM_SHAPE = `${ITEM_FIELDS}|values${ITEM_VALUES_REVISION}|marketplace`;

/** What the catalogue's built file can say about a game, by source (`sources/catalogue-metadata.ts`). */
export interface CatalogueSources {
  openvgdb?: { year?: number; genres?: string[] };
  launchbox?: {
    developer?: string;
    publisher?: string;
    genres?: string[];
    players?: number;
    cooperative?: boolean;
    rating?: number;
    esrb?: string;
    releaseDate?: string;
    releaseYear?: number;
    summary?: string;
  };
  retroachievements?: { achievements: number };
  igdb?: { gameModes?: string[]; themes?: string[]; ageRatings?: string[]; releaseDate?: number; genres?: string[]; rating?: number; developers?: string[]; publishers?: string[]; perspectives?: string[] };
  franchises?: string[];
}

/**
 * **Everything the catalogue knows about a game, on the item** (owner, 2026-12-14: connect every
 * source). Each value comes from the first source that has it: OpenVGDB, matched by checksum, then
 * LaunchBox, matched by title, then IGDB, matched by Hasheous's id. Before this the items carried
 * OpenVGDB's year and genres alone (2,706 of 100,772 games had a year), so a Rule on year, and
 * every facet the RomM API answered from LaunchBox, reached almost nothing in Ether.
 */
export function itemMetadata(found: CatalogueSources | undefined): GameMetadata {
  const lb = found?.launchbox;
  const igdb = found?.igdb;
  const released = releasedOf(lb?.releaseDate) ?? (igdb?.releaseDate !== undefined && igdb.releaseDate > 0 ? igdb.releaseDate : undefined);
  const yearOfReleased = released === undefined ? undefined : new Date(released * 1000).getUTCFullYear();
  const year = found?.openvgdb?.year ?? (lb?.releaseYear !== undefined && lb.releaseYear > 0 ? lb.releaseYear : undefined) ?? yearOfReleased;
  const genres = firstList(found?.openvgdb?.genres, lb?.genres, igdb?.genres);
  // LaunchBox rates 0 to 5 and IGDB 0 to 100; Ether's envelope rating is 0 to 10.
  const rating = lb?.rating !== undefined && lb.rating > 0 ? Math.round(lb.rating * 20) / 10 : igdb?.rating !== undefined && igdb.rating > 0 ? Math.round(igdb.rating) / 10 : undefined;
  const modes = firstList(igdb?.gameModes, modesOf(lb));
  const contentRating = contentRatingOf(lb?.esrb, igdb?.ageRatings);
  const developer = nonEmpty(lb?.developer) ?? igdb?.developers?.[0];
  const publisher = nonEmpty(lb?.publisher) ?? igdb?.publishers?.[0];
  return {
    ...(year !== undefined && year > 0 ? { year } : {}),
    ...(released !== undefined ? { released } : {}),
    ...(rating !== undefined ? { rating } : {}),
    ...(genres !== undefined ? { genres } : {}),
    ...(developer !== undefined ? { developer } : {}),
    ...(publisher !== undefined ? { publisher } : {}),
    ...(lb?.players !== undefined && lb.players > 0 ? { players: lb.players } : {}),
    ...(found?.franchises !== undefined && found.franchises.length > 0 ? { series: [...found.franchises] } : {}),
    ...(modes !== undefined ? { modes } : {}),
    ...(igdb?.themes !== undefined && igdb.themes.length > 0 ? { themes: [...igdb.themes] } : {}),
    ...(igdb?.perspectives !== undefined && igdb.perspectives.length > 0 ? { perspectives: [...igdb.perspectives] } : {}),
    ...(contentRating !== undefined ? { contentRating } : {}),
    ...(found?.retroachievements !== undefined && found.retroachievements.achievements > 0 ? { achievements: found.retroachievements.achievements } : {}),
  };
}

/**
 * IGDB's record without the fields LaunchBox already answers, for the catalogue build to keep (owner,
 * 2026-12-14: no bigger a build than needed). Every reader takes IGDB's value only where LaunchBox has
 * none ({@link itemMetadata}, `payload.ts` `igdbFallback`, which LaunchBox's `toMetadatum` overrides,
 * and `describedBy`), so a value it shadows is never shown and only takes space: IGDB's summaries
 * alone were 71 MB of a 313 MB build, most of them behind LaunchBox's text.
 */
export function unshadowedIgdb<T extends NonNullable<CatalogueSources["igdb"]> & { summary?: string }>(igdb: T, found: CatalogueSources | undefined): T {
  const lb = found?.launchbox;
  const out: T = { ...igdb };
  if (nonEmpty(lb?.summary) !== undefined) delete out.summary;
  // LaunchBox's genres only: the RomM API never answers OpenVGDB's, so IGDB's fill its gap there.
  if (firstList(lb?.genres) !== undefined) delete out.genres;
  if (nonEmpty(lb?.developer) !== undefined) delete out.developers;
  if (nonEmpty(lb?.publisher) !== undefined) delete out.publishers;
  if (lb?.rating !== undefined && lb.rating > 0) delete out.rating;
  if (releasedOf(lb?.releaseDate) !== undefined) delete out.releaseDate;
  return out;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}

function firstList(...lists: Array<readonly string[] | undefined>): string[] | undefined {
  const found = lists.find((list) => list !== undefined && list.length > 0);
  return found === undefined ? undefined : [...found];
}

/** LaunchBox's `YYYY-MM-DD` release date in Unix seconds; a bare year is not a date. */
function releasedOf(date: string | undefined): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? "");
  if (match === null) return undefined;
  const millis = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(millis) ? Math.floor(millis / 1000) : undefined;
}

/** IGDB's spellings for what LaunchBox's player count and co-op flag say, as the RomM API answers. */
function modesOf(lb: CatalogueSources["launchbox"]): string[] | undefined {
  if (lb === undefined) return undefined;
  const modes: string[] = [];
  if (lb.players !== undefined && lb.players >= 1) modes.push("Single player");
  if (lb.players !== undefined && lb.players > 1) modes.push("Multiplayer");
  if (lb.cooperative === true) modes.push("Co-operative");
  return modes.length > 0 ? modes : undefined;
}

/**
 * **The game's age rating, in the US film labels Ether's parental controls read** (`contentRating`,
 * `pluginitems.ItemContentRating`). Ether's rating tables know film and TV systems, not ESRB, and an
 * unrated item never passes a viewer's cap (`browse.go`, `MaxContentRating`), so every game was hidden
 * from a capped viewer. ESRB is mapped to its film equivalent: E and EC to G, E10+ to PG, T to PG-13,
 * M to R, AO to AO. LaunchBox's ESRB first, then IGDB's ESRB entry; a rating pending is none.
 */
export function contentRatingOf(esrb: string | undefined, ageRatings: readonly string[] | undefined): string | undefined {
  const film = (label: string): string | undefined => {
    const code = label.trim().toUpperCase().split(/\s+-\s+|\s+/)[0]!.replace(/^ESRB[:\s]*/, "");
    switch (code) {
      case "EC": case "E": case "K-A": return "G";
      case "E10": case "E10+": return "PG";
      case "T": return "PG-13";
      case "M": return "R";
      case "AO": return "AO";
      default: return undefined;
    }
  };
  if (esrb !== undefined && esrb.trim() !== "") {
    const mapped = film(esrb);
    if (mapped !== undefined) return mapped;
  }
  for (const rating of ageRatings ?? []) {
    const mapped = film(rating);
    if (mapped !== undefined) return mapped;
  }
  return undefined;
}

/**
 * What the resolver needs to find bytes for a game without re-reading the packed index: its parts
 * and their digests, in order.
 *
 * **A multi-file set is published as its stored ZIP** (`sources/zip-layout.ts`): a header part
 * before each file and a tail with the playlist and directory, which the resolver answers itself.
 * Ether streams a multi-part item's parts in order (v0.3.15, ether#576), so the whole item *is* the
 * ZIP a RomM client downloads, and Ether's console gets the same file. `zipName` is the set's name,
 * which the playlist is named after. A set the layout cannot describe keeps its files alone.
 */
export function gameHints(slug: string, game: StoredGame): { platformSlug: string; parts: unknown[]; zipName?: string; zipFlat?: boolean } {
  const files = catalogueFiles(game, readsSoftwareList(slug) ? softwareListNames(game) : []);
  // A kept-zipped set (arcade) is archived under its short name with no playlist (`setArchive`).
  const archive = setArchive(slug, game.title, game.setName);
  const published = itemParts(archive.name, files, archive.playlist);
  return { platformSlug: slug, ...published, ...(published.zipName !== undefined && !archive.playlist ? { zipFlat: true } : {}) };
}

/** The game's files as an item's hints carry them. */
function catalogueFiles(game: StoredGame, sets: readonly string[] = []): SetFile[] {
  const files: SetFile[] = [];
  for (const part of game.parts) {
    const file: SetFile = { rom: part.rom, sha1: part.sha1, crc32: part.crc32, size: part.size ?? 0 };
    if (part.altSha1 !== undefined && part.altSha1.length > 0) file.alt = part.altSha1;
    if (game.kind !== undefined) file.kind = game.kind;
    if (sets.length > 0) file.sets = [...sets];
    files.push(file);
  }
  return files;
}

/** The hints of a game published as its discs' CHDs (`intake/chd-set.ts`). */
export interface ChdSetHints {
  platformSlug: string;
  /** The stored ZIP of the CHDs and their playlist: what Ether streams, and Grout unpacks. */
  parts: unknown[];
  zipName: string;
  /** Each CHD part's disc, in disc order: which sheet it stands for and where it is fetched from. */
  chdSet: ChdSetHint[];
  /** The catalogue's own files, which a disc's own ticket (Argosy's) still names its disc by. */
  catalogue: SetFile[];
}

/**
 * **A multi-disc game published as its discs' CHDs** (ADR-0070, amended 2026-12-19): the item's parts
 * are the stored ZIP of the CHDs with `<title>.m3u`, laid out from each CHD's name, size and CRC-32, so
 * the whole item is the ZIP Grout unpacks. The catalogue's files ride beside them for the disc tickets.
 * Null, and the game keeps its own files, when the ZIP cannot be laid out or the hints would not fit.
 */
export function chdSetHints(slug: string, game: StoredGame, plan: readonly ChdSetDisc[]): ChdSetHints | null {
  const archive = setArchive(slug, game.title, game.setName);
  if (!archive.playlist) return null;
  const chds: SetFile[] = plan.map((disc) => ({ rom: chdFileName(disc), sha1: "", crc32: disc.crc32, size: disc.size }));
  const published = itemParts(archive.name, chds, true);
  if (published.zipName === undefined) return null;
  const hints: ChdSetHints = {
    platformSlug: slug,
    parts: published.parts,
    zipName: published.zipName,
    chdSet: plan.map(({ disc, sheet, sheetSha1, identifier, path }) => ({ disc, sheet, sheetSha1, identifier, path })),
    catalogue: catalogueFiles(game),
  };
  return utf8Length(JSON.stringify(hints)) <= SET_PARTS_BUDGET_BYTES ? hints : null;
}

/** The size of the ZIP a game published as its CHDs is: the sum of its parts. */
export function chdSetSize(hints: ChdSetHints): number {
  return (hints.parts as Array<{ size?: number }>).reduce((sum, part) => sum + Math.max(part.size ?? 0, 0), 0);
}

/**
 * One game, with the fields the manifest declares.
 *
 * Only declared keys appear. `region` is the majority region across the set's
 * parts, because a multi-disc set that spans regions is still one item and the
 * facet has to say something; `format` is left out rather than guessed from a
 * filename, since a wrong format is worse for a filter than a missing one.
 */
export function gameItem(
  slug: string,
  game: StoredGame,
  index: number,
  meta: GameMetadata = {},
  coverUrl?: string,
  summary?: string,
  /** The game published as its discs' CHDs (`chdSetHints`) in place of its own files. */
  chdSet?: ChdSetHints,
): KindItem {
  const regions = new Map<string, number>();
  let size = 0;
  for (const part of game.parts) {
    size += part.size ?? 0;
    // **`unknown` is not a region, and it must not become a filter value.** Hasheous publishes
    // `Country: Unknown` for records nobody has attributed, and passing it through put a literal
    // "unknown" in the console's Region list with 88 games behind it — a facet an operator cannot
    // act on, and one that reads like a bug in the library rather than a gap in the source.
    if (part.region && part.region.trim().toLowerCase() !== "unknown") {
      const region = part.region.trim();
      regions.set(region, (regions.get(region) ?? 0) + 1);
    }
  }
  // The most frequent, and the first seen among equals: what a stable sort by descending count put
  // first, without the copy and the comparator calls.
  let region: string | undefined;
  let most = 0;
  for (const [name, count] of regions) {
    if (count > most) {
      region = name;
      most = count;
    }
  }

  // **`platform` is the name a person reads; `platformSlug` is what resolves.** The filter used
  // to show the slug, so a dropdown of `gb`, `snes`, `3do` was the only way to narrow by
  // console. Both are kept: the slug matches exactly (and a rule can use it), the name is what
  // the console lists.
  const platform = resolvePlatform(slug)?.name ?? slug;
  // The format is the extension, which is the one thing a ROM's name always tells us.
  const first = game.parts[0]?.rom ?? "";
  const dot = first.lastIndexOf(".");
  const format = dot >= 0 ? first.slice(dot + 1).toLowerCase() : "";

  return {
    id: gameItemId(slug, game),
    level: GAME_LEVEL,
    index,
    // A game is the playable leaf: Ether opens its bytes directly, and without this it treats
    // the item as a container with no children and reports "no playable source".
    playable: true,
    title: game.title,
    // **The description belongs on the item, because the console reads items.** It comes from the
    // LaunchBox database, which is keyed by title rather than by checksum, so the publisher
    // resolves it and hands it over like `metadata` and the covers. Without it a library showed
    // titles and boxes and nothing else, while the ACME API had the text all along.
    ...(summary !== undefined && summary !== "" ? { summary } : {}),
    // **Ether owns the art table, and a published item is the only way to reach the console's
    // tiles.** `plugin_item_art` is filled from this field (`internal/pluginitems/store.go`
    // writes `it.Art`), and a role must be one Ether knows: `poster` is built in, so no manifest
    // change is needed. Without this the console browsed 6,982 games with no cover art at all,
    // while the RomM API showed boxes for the same titles — art was resolved on that route only.
    ...(coverUrl !== undefined && coverUrl !== "" ? { art: [{ role: "poster", url: coverUrl }] } : {}),
    // The hints are what the resolver needs to find bytes for this item without
    // re-reading the packed index: the parts and their digests, in order.
    hints: chdSet ?? gameHints(slug, game),
    // **`year` goes on the envelope, not into `fields`.** Ether rejects a *declared* field named
    // `year` because the envelope already owns that key ("collides with an item envelope key"),
    // and the envelope is what the console's year facet reads. Same for `rating`, which
    // OpenVGDB does not publish anyway.
    ...(meta.year !== undefined && meta.year > 0 ? { year: meta.year } : {}),
    ...(meta.released !== undefined ? { released: meta.released } : {}),
    ...(meta.rating !== undefined ? { rating: meta.rating } : {}),
    fields: {
      platform,
      platformSlug: slug,
      ...(region ? { region } : {}),
      ...(format !== "" ? { format } : {}),
      // Both are declared as `strings` in the manifest, so a list is the shape Ether validates.
      ...(meta.genres !== undefined && meta.genres.length > 0 ? { genre: meta.genres } : {}),
      ...(meta.languages !== undefined && meta.languages.length > 0
        ? { language: meta.languages }
        : {}),
      ...(meta.developer !== undefined ? { developer: meta.developer } : {}),
      ...(meta.publisher !== undefined ? { publisher: meta.publisher } : {}),
      ...(meta.players !== undefined ? { players: meta.players } : {}),
      ...(meta.series !== undefined ? { series: meta.series } : {}),
      ...(meta.modes !== undefined ? { modes: meta.modes } : {}),
      ...(meta.themes !== undefined ? { themes: meta.themes } : {}),
      ...(meta.perspectives !== undefined ? { perspectives: meta.perspectives } : {}),
      ...(meta.contentRating !== undefined ? { contentRating: meta.contentRating } : {}),
      // How many achievements RetroAchievements has for the game, so a Rule or a sort can find them.
      ...(meta.achievements !== undefined ? { achievements: meta.achievements } : {}),
      size,
    },
  };
}

/**
 * Every item for one platform.
 *
 * Just the games. The kind has one playable level, so there is no container to publish first —
 * and the old ordering comment ("a container has to arrive before its children in the same
 * upsert") no longer applies because nothing has a parent.
 */
export function platformItems(
  meta: PlatformMeta,
  games: readonly StoredGame[],
  metadata: ReadonlyMap<string, GameMetadata> = new Map(),
  covers: ReadonlyMap<number, string> = new Map(),
  summaries: ReadonlyMap<string, string> = new Map(),
): KindItem[] {
  return games.map((game, index) =>
    gameItem(
      meta.slug,
      game,
      index,
      metadata.get(metadataKey(game)) ?? {},
      // Keyed by game id. A game with no cover is published without art rather than withheld: a
      // missing box is decoration lost, an unpublished game is a title the library does not have.
      covers.get(game.id),
      summaries.get(game.title),
    ),
  );
}

/**
 * What a metadata source knows about one game, keyed for a lookup.
 *
 * Declared here rather than imported from a source so `items.ts` stays free of any source's
 * shape: the publisher resolves this and hands it over, which is also what keeps the item
 * mapping unit-testable without a network or a store.
 */
export interface GameMetadata {
  year?: number;
  /** Unix seconds. */
  released?: number;
  /** 0 to 10. */
  rating?: number;
  genres?: string[];
  languages?: string[];
  developer?: string;
  publisher?: string;
  players?: number;
  series?: string[];
  modes?: string[];
  themes?: string[];
  perspectives?: string[];
  contentRating?: string;
  /** RetroAchievements' achievement count, when it has any. */
  achievements?: number;
}

/** The CRC a record is looked up by, upper-cased to match the sources that publish them. */
export function metadataKey(game: StoredGame): string {
  return (game.parts[0]?.crc32 ?? "").toUpperCase();
}

/**
 * The most items one `kinds.upsert` call may carry.
 *
 * Ether rejects a batch over `MaxKindUpsertItems` (`internal/plugins/host_kinds.go`), and the
 * failure is a whole-platform failure: measured on a real install, every platform reported
 * `publish failed (plugins: kind upsert batch larger than 1000 items)` and the library stayed
 * empty while the ingest itself succeeded.
 *
 * The byte bound alone was not enough, and that is the bug this exists for. A batch of small
 * items — a Game Boy catalogue is mostly short titles with one part each — fits thousands inside
 * 512 KiB, so the byte limit never triggered and the host refused the call.
 */
export const MAX_UPSERT_ITEMS = 1000;

/**
 * The items one publish call sends (ADR-0027, amended 2026-12-25): exactly one of Ether's transactions.
 *
 * Ether writes the first 8 items of every `kinds.upsert` in one transaction (`upsertChunkFirst`,
 * `internal/pluginitems/upsert_chunk.go`), then sizes the rest of the call for 25 ms each. A transaction
 * of more than one new item has a fixed cost of about that, so the size falls to one to three items,
 * the dearest there is. A call that ends at 8 never gets there. Measured on Ether v0.4.2-beta.10 with
 * this plugin publishing Game Boy Advance, in ms a game: 8 a call 9.8, 4 a call 12.9, 16 a call 13.0,
 * 200 a call 22.7, one a call 35.1. It also holds Ether's one writer for the least time: well under
 * the 10 s another write waits before `database is locked`, even at the 242 ms an item once measured.
 */
export const UPSERT_BATCH_ITEMS = 8;

/**
 * The items one delete call sends: Ether deletes a call in one transaction, holding its one writer for
 * all of it, and other writes fail after waiting 10 s. 25 took about 6 s at the worst cost measured.
 */
export const DELETE_BATCH_ITEMS = 25;

/**
 * A short fingerprint of one item as `kinds.upsert` receives it, for publishing only what changed.
 *
 * Hashes the exact serialisation the host is sent, so any field, title, art or hint that moves
 * changes it. **`ITEM_SHAPE` is mixed in** so a plugin update that changes the declared field set
 * rewrites every item even where the serialisation did not move: a field the manifest did not
 * declare was dropped by Ether when it was last written, so the stored copy differs from ours even
 * though our bytes do not.
 *
 * **`index` is left out.** It is the game's position in the platform's list, so a DAT revision that
 * adds or drops one game — or 1G1R dropping a variant — moves the position of every game after it
 * while changing nothing about them. Hashing it would turn every such revision back into a rewrite
 * of most of the platform, which is the cost this exists to remove. Ether only orders by it (an
 * `index` sort, and across platforms it already interleaves, since each platform counts from 0), so
 * an unchanged item keeps the position it was last written with.
 *
 * A cyrb53-style hash (53 bits, two 32-bit lanes taking alternate characters), in base 36: about 11
 * characters. A collision only matters
 * for one item against its own previous version, so 2^-53 is more than enough, and it costs
 * nothing the guest cannot do (no host call, no `TextEncoder`).
 */
export function itemHash(item: KindItem, shape: string = ITEM_SHAPE): string {
  const { index: _position, ...content } = item;
  // The shape's lanes worked out once per shape rather than once per item, then the item's JSON as
  // UTF-8 bytes, four at a time (`absorbWords`).
  const [h1, h2] = prefixLanes(shape);
  const [w1, w2, length] = absorbWords(h1, h2, utf8Encode(JSON.stringify(content)));
  return finalise(w1, w2, length);
}

/**
 * Feed bytes through the lanes **a 32-bit word at a time**, the lanes taking alternate words.
 *
 * Measured in Ether's own runtime (QuickJS in WASM, v0.3.17) over 1,250 items of ~825 characters:
 * 860 ms a character at a time (`absorb`), 388 ms this way, the encoding to UTF-8 by Ether's native
 * `TextEncoder` included. A loop step is ~0.5 µs there, so the cost is the number of steps. The
 * finaliser mixes both lanes and the length into all 53 bits; a hash is only ever compared with the
 * same item's previous one. Changing it changed every stored hash once (`published-hashes.ts` v3).
 */
function absorbWords(h1: number, h2: number, bytes: Uint8Array): [number, number, number] {
  const count = bytes.length >> 2;
  const words =
    bytes.byteOffset % 4 === 0
      ? new Int32Array(bytes.buffer, bytes.byteOffset, count)
      : new Int32Array(bytes.slice(0, count << 2).buffer);
  const last = count - 1;
  let at = 0;
  for (; at < last; at += 2) {
    h1 = imul(h1 ^ words[at]!, LANE1);
    h2 = imul(h2 ^ words[at + 1]!, LANE2);
  }
  if (at < count) h1 = imul(h1 ^ words[at]!, LANE1);
  for (let tail = count << 2; tail < bytes.length; tail += 1) h2 = imul(h2 ^ bytes[tail]!, LANE2);
  return [h1, h2, bytes.length];
}

/** Both lanes and the length mixed into 53 bits, in base 36 (cyrb53's finaliser). */
function finalise(h1: number, h2: number, length: number): string {
  h1 = imul(h1 ^ length, LANE1);
  h1 = imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * The cost of this hash is the character loop, nothing else: measured on 3DS (9,389 games), hashing
 * was 127 s of a 227 s publish preparation in the guest, ~13.5 ms an item, because an item's JSON is
 * ~2 KB (a description, and eight parts for a multi-file set) and every character is a few
 * interpreted operations. The loop sheds interpreter overhead (`Math.imul` read once, int32
 * multipliers, the length read once, four characters per loop test) and puts each character through
 * one lane, not both (`absorb`). Measured in QuickJS: ~185 ns a character as cyrb53, ~105 ns now.
 */
const imul = Math.imul;
/** 2654435761 and 1597334677 as `Math.imul` reads them (ToInt32): the same products. */
const LANE1 = 2654435761 | 0;
const LANE2 = 1597334677 | 0;
const SEED1 = 0xdeadbeef | 0;
const SEED2 = 0x41c6ce57 | 0;

let prefixShape: string | null = null;
let prefixState: readonly [number, number] = [SEED1, SEED2];

/** cyrb53's two lanes after `${shape}\n`, remembered for the last shape asked about. */
function prefixLanes(shape: string): readonly [number, number] {
  if (prefixShape !== shape) {
    prefixState = absorb(SEED1, SEED2, `${shape}\n`);
    prefixShape = shape;
  }
  return prefixState;
}

/**
 * Feed `text` through the lanes from the given state: **one `imul` a character**, the lanes taking
 * alternate characters. cyrb53 proper puts every character through both lanes (two `imul`s); in the
 * guest each is ~45 ns of a ~185 ns character, so this measured ~105 ns, about 45% less. The finaliser
 * still mixes both lanes into all 53 bits, and a hash is only ever compared with the same item's
 * previous one, so the weaker per-lane mixing costs nothing that matters here. Changing the function
 * changed every stored hash once (`published-hashes.ts` record v2), while nothing used the plugin.
 */
function absorb(h1: number, h2: number, text: string): [number, number] {
  const length = text.length;
  const whole = length - (length & 3);
  let at = 0;
  for (; at < whole; at += 4) {
    h1 = imul(h1 ^ text.charCodeAt(at), LANE1);
    h2 = imul(h2 ^ text.charCodeAt(at + 1), LANE2);
    h1 = imul(h1 ^ text.charCodeAt(at + 2), LANE1);
    h2 = imul(h2 ^ text.charCodeAt(at + 3), LANE2);
  }
  for (; at < length; at += 1) {
    if ((at & 1) === 0) h1 = imul(h1 ^ text.charCodeAt(at), LANE1);
    else h2 = imul(h2 ^ text.charCodeAt(at), LANE2);
  }
  return [h1, h2];
}

/** The serialised size an upsert batch may reach: room under the request cap for the envelope. */
export const UPSERT_BATCH_BYTES = 512 * 1024;

/**
 * Split items into upsert batches.
 *
 * Two bounds. `kinds.upsert` carries the items in the call arguments, so one is serialised size
 * ({@link UPSERT_BATCH_BYTES}). The other is count, and it is set by how long Ether's writer may be
 * held rather than by the host's cap — {@link UPSERT_BATCH_ITEMS}. A 15k-game platform written whole
 * is therefore ~1,900 calls, which is why a publish sends only the items that changed (ADR-0027).
 */
export function batches(
  items: readonly KindItem[],
  maxBytes = UPSERT_BATCH_BYTES,
  maxCount = UPSERT_BATCH_ITEMS,
): KindItem[][] {
  const out: KindItem[][] = [];
  for (let at = 0; at < items.length; ) {
    const end = batchEnd(items, at, maxCount, maxBytes);
    out.push(items.slice(at, end));
    at = end;
  }
  return out;
}

/**
 * Where the batch starting at `from` ends (exclusive): at most `maxCount` items and `maxBytes`
 * serialised, and always at least one item.
 *
 * The one rule both {@link batches} and a publish cut by.
 */
export function batchEnd(
  items: readonly KindItem[],
  from: number,
  maxCount: number,
  maxBytes = UPSERT_BATCH_BYTES,
): number {
  let size = 0;
  let at = from;
  while (at < items.length) {
    // The serialised size is what the host sees; measuring per item keeps a single
    // oversized item from making the batch loop spin. `utf8Length` rather than encoding: an
    // ASCII item's byte count is its length, and encoding is a host call per item in the guest.
    const weight = utf8Length(JSON.stringify(items[at]));
    // Two independent limits, and both are required: bytes for a payload the host must parse,
    // count for the host's hard cap. Checking only the bytes is how a platform of small items
    // reached four figures in one call.
    if (at > from && (size + weight > maxBytes || at - from >= maxCount)) break;
    size += weight;
    at += 1;
  }
  return at;
}
