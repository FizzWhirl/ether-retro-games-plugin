// RomM's item payload, built from one catalogue game.
//
// The field names are the contract and are not negotiable: Grout's structs carry
// JSON tags (`fs_size_bytes`, `has_multiple_files`, `url_cover`), and a payload
// that "looks about right" leaves a client silently blank. Two of these were
// learned the hard way in the Python adapter and are recorded here so the port
// does not relearn them:
//
//   * `fs_size_bytes` is the key Grout reads. Sending only `size` gave every
//     game a size of 0, and Grout hides the row when it is 0.
//   * `metadatum` is where RomM puts genre, companies, rating and release date.
//     Grout reads `summary` at the top level and everything else from there.
//
// Nothing here is a measured claim about a client; the shapes come from
// `docs/romm-api-surface.md`, which was checked against Grout v5.4.1.0.

import { clientFileName } from "../index-catalogue.ts";
import type { Game } from "../catalogue.ts";
import type { GameMedia } from "../sources/launchbox.ts";
import type { IgdbExtras } from "../sources/igdb.ts";
import { badgeUrl, type RaAchievement } from "../sources/retroachievements.ts";
import { boxFrontUrl, mediaFields } from "./media.ts";
import { emptyRomUser, type RomUser } from "../intake/rom-user.ts";

// The id scheme belongs to the catalogue, not to this adapter: `sources/ids.ts` derives game ids
// from it, and the catalogue must not import the RomM layer. Re-exported so the adapter's own
// callers read naturally.
import { platformId } from "../sources/ids.ts";
import { itemParts } from "../sources/zip-layout.ts";
import { displayName, rommSlug, setArchive } from "../sources/platforms.ts";
import type { ListedArchive } from "../intake/listed-copy.ts";
import { numericId, type GameMetadata } from "../sources/catalogue-metadata.ts";
import type { MetadataServices } from "../sources/integrations.ts";
import { launchboxOf } from "./enrich.ts";
import type { ReleaseKind } from "../sources/release-kinds.ts";
import { argosySafe, fileSafe, misreadAsRelease, sameFileName, withoutTags } from "./names.ts";
import { isRegionTag, languageCode, regionsIn } from "../sources/titles.ts";
export { regionsIn };
export { platformId };

/**
 * The id of a game's `index`-th file: the game's own id plus the index, in the positive 31-bit range.
 *
 * RomM numbers files from its own table, and two clients depend on that number differently:
 *
 *   * **Argosy stores a game's files by it** (`game_files.rommFileId`) and downloads a disc of a
 *     folder set by it (`GET /api/roms/{fileId}/files/content/{name}`), so it must be unique across
 *     the library and lead back to the game. Numbering each game's files from 0, as this payload
 *     once did, gave every game a file 0, and Argosy then moved that row from game to game.
 *   * **Grout decodes it into a Go `int`**, which is 32 bits on its `386` build, so it must stay
 *     below 2^31. A wider encoding (game id times a stride) would fail Grout's whole listing there.
 *
 * A single-file game's file therefore has the game's own id, which is unique by construction
 * (`assignIds`). A set's later files follow it, so an id leads back to its game by subtracting an
 * index, which `fileOwnerCandidates` tries. That is not collision-free: a set's second file can land
 * on another game's id. The odds are about one in ten thousand per extra file, and the cost is that
 * Argosy files the two under one row ([ADR-0026](../../../docs/adr/0026-argosy-compatibility.md)).
 */
export function romFileId(gameId: number, index: number): number {
  return ((gameId - 1 + index) % FILE_ID_SPACE) + 1;
}

/** The ids in the positive 31-bit range: 1 to 2^31 - 1. */
const FILE_ID_SPACE = 0x7fffffff;

/** The most files a set may have and still be found from one of its file ids. */
export const MAX_FILE_INDEX = 255;

/** Each `(gameId, index)` whose `romFileId` is `fileId`, lowest index first. */
export function fileOwnerCandidates(fileId: number): Array<{ gameId: number; index: number }> {
  const out: Array<{ gameId: number; index: number }> = [];
  if (!Number.isSafeInteger(fileId) || fileId < 1 || fileId > FILE_ID_SPACE) return out;
  for (let index = 0; index <= MAX_FILE_INDEX; index += 1) {
    const gameId = ((((fileId - 1 - index) % FILE_ID_SPACE) + FILE_ID_SPACE) % FILE_ID_SPACE) + 1;
    out.push({ gameId, index });
  }
  return out;
}

export function slugOf(fsName: string): string {
  return fsName.toLowerCase().replace(/\s+/g, "-");
}

export interface ItemPayloadOptions {
  coverUrl?: string;
  /** LaunchBox's screenshot, background, box back, spine, 3D box and logo, when known. */
  media?: GameMedia;
  /**
   * Fields a metadata source knows and the catalogue does not.
   *
   * Merged *over* the catalogue's own metadatum, because a source that has a description and a
   * release date is better evidence than a filename-derived year — but only for the keys it
   * actually has, so an absent field is left as the catalogue computed it rather than blanked.
   */
  metadatum?: Record<string, unknown>;
  /**
   * The game's updates and DLC (ADR-0042), each listed as RomM lists a file in a category folder: an
   * extra, never something to launch (Argosy `RomMGameFileSync`, Grout `notPlayable`), downloaded by
   * itself through `GET /api/roms/{fileId}/files/content/{name}`.
   */
  extras?: ReadonlyArray<{ name: string; size: number; kind: "update" | "dlc" }>;
  /** The user's own data for the game (`intake/rom-user.ts`); absent, it is RomM's empty row. */
  romUser?: RomUser | null;
  /** The asking viewer's RomM user (`intake/viewer.ts`), which a stored row is reported under. */
  userId?: number;
  /**
   * The trusted set's archive a one-file game is served as (`intake/listed-copy.ts`, ADR-0070): listed by
   * its own name and size, so the client is told the file it gets.
   */
  served?: ListedArchive;
  /** A disc set's download is its trusted set's own archive, of this size (`wholeSizes`, ADR-0059). */
  wholeSize?: number;
  /** The platform's name as the platform listing gives it (`Catalogue.platformName`). */
  platformName?: string;
  /**
   * What the built catalogue's metadata file holds for the game (`sources/catalogue-metadata.ts`),
   * LaunchBox's text and images included (`launchboxOf`).
   */
  metadata?: GameMetadata;
  /** The metadata services the owner has on: LaunchBox's images are carried only while it is. All, absent. */
  services?: MetadataServices;
  /** IGDB's screenshots, artwork and trailers, for an opened game with the IGDB card on (`sources/igdb.ts`). */
  igdb?: IgdbExtras;
  /** RetroAchievements' achievement list, for an opened game with the card on (`sources/retroachievements.ts`). */
  achievements?: readonly RaAchievement[];
  /** Grout's listing (`wantsFullTitles`): `name` is the full title (`nameOf`). */
  fullTitle?: boolean;
}

/**
 * The size of a multi-file game's stored ZIP (`sources/zip-layout.ts`), or null when the set cannot
 * be laid out as one: a file with no size or CRC-32, or too many files for an item's hints.
 */
export function zipSizeOf(game: Game): number | null {
  const archive = setArchive(game.platformSlug, game.title, game.setName);
  const published = itemParts(
    archive.name,
    game.parts.map((part) => ({ rom: part.romName, sha1: part.sha1, crc32: part.crc32, size: part.size })),
    archive.playlist,
  );
  if (published.zipName === undefined) return null;
  return (published.parts as Array<{ size?: number | null }>).reduce((sum, part) => sum + Math.max(part.size ?? 0, 0), 0);
}

/**
 * A 3DS cartridge's other name. `.3ds` and `.cci` are one format, as `.z3ds` and `.zcci` are, and
 * Argosy asks for the one its emulator prefers whatever the listing says
 * (`DownloadGameUseCase.applyExtensionPreference`); RomM reads no name at all.
 */
function otherCartridgeName(name: string): string[] {
  const swap: Record<string, string> = { "3ds": "cci", cci: "3ds", z3ds: "zcci", zcci: "z3ds" };
  const dot = name.lastIndexOf(".");
  const other = swap[name.slice(dot + 1).toLowerCase()];
  return dot <= 0 || other === undefined ? [] : [`${name.slice(0, dot)}.${other}`];
}

/** One-file names, a 3DS cartridge's other names after them. */
function withOtherName(game: Game, names: string[]): string[] {
  return [...new Set(game.platformSlug === "3ds" ? [...names, ...names.flatMap(otherCartridgeName)] : names)];
}

/** A folder-set archive's `fs_name`: its own name without `.zip`. */
function folderName(served: ListedArchive): string {
  return fileSafe(served.name.replace(/\.zip$/i, ""));
}

/**
 * The names a game's download answers to, the listed one first.
 *
 * - One file: its own name, and the `fs_name` it is advertised under.
 * - A set: `<fs_name>.zip`, the one file it lists and what Argosy asks for, and `fs_name`, which
 *   Grout asks for.
 * - A set kept zipped (arcade, `setArchive`): `<short name>.zip` only. It is listed as a one-file
 *   game, so no client unpacks it.
 */
export function downloadNames(game: Game, served?: ListedArchive): string[] {
  // **A game served as its quicker trusted archive answers to that archive's name alone** (ADR-0070):
  // the catalogue's file name would be a download of other bytes than the ones listed.
  // So does a disc game listed as one CHD (ADR-0070, amended 2026-12-17): it is a game of one file.
  // Listed to Grout as a folder set (`asFolderFor`), it also answers to its `fs_name`, the archive's
  // name without `.zip`, which is what Grout asks a set's download by.
  if (served !== undefined) return served.folder === true ? [fileSafe(served.name), folderName(served)] : withOtherName(game, [fileSafe(served.name)]);
  if (game.parts.length <= 1) return withOtherName(game, [game.fsName, game.parts[0]?.romName ?? game.fsName]);
  const archive = setArchive(game.platformSlug, game.title, game.setName);
  return archive.keptZipped ? [`${archive.name}.zip`] : [`${game.fsName}.zip`, game.fsName];
}

/** Whether a client's file name is one the game's download answers to (`sameFileName`). */
export function answersTo(game: Game, served: ListedArchive | undefined, asked: string): boolean {
  return downloadNames(game, served).some((name) => sameFileName(asked, name));
}

export function itemPayload(game: Game, given: ItemPayloadOptions = {}): Record<string, unknown> {
  // LaunchBox's text, always, and its images while it is on, from the game's record in the metadata file.
  const options: ItemPayloadOptions = { ...given, ...launchboxOf(given.metadata, given.services) };
  // **A disc game listed as one CHD is a game of one file** (ADR-0070, amended 2026-12-17): its CHD is
  // listed as a one-file game's archive is, and nothing is unpacked.
  const multi = game.parts.length > 1 && options.served === undefined;
  // **A trusted ZIP listed to Grout as a folder set** (`asFolderFor`): `has_multiple_files`, so it is
  // unpacked, under the archive's own name and size.
  const servedFolder = options.served?.folder === true;
  // **A set kept zipped is listed as a one-file game** named `<short name>.zip` (arcade, ADR-0058):
  // `has_multiple_files` is what makes a client unpack, and an emulator opens this set as the archive.
  const kept = multi && setArchive(game.platformSlug, game.title, game.setName).keptZipped;
  // **One file served as a trusted set's archive is listed as that archive** (ADR-0070): its name, its
  // size, and no checksum, since the catalogue's are the file inside's, in another format perhaps.
  const served = options.served;
  const fsName = kept ? downloadNames(game)[0]! : served !== undefined ? (servedFolder ? folderName(served) : fileSafe(served.name)) : game.fsName;
  const folderSet = (multi && !kept) || servedFolder;
  // **A game lists one file to download** (ADR-0058). A multi-file game's is its stored ZIP, named
  // `<fs_name>.zip` and sized as the archive: its discs, tracks or chips are never listed, so a client
  // has nothing to choose between (Argosy shows a file picker for any game listing two). A set that
  // cannot be laid out still lists the one file, at the sum of its files, and its download says why
  // it is refused.
  const zipBytes = multi ? zipSizeOf(game) : null;
  const totalSize = served !== undefined ? served.size : (zipBytes === null ? null : options.wholeSize) ?? zipBytes ?? game.parts.reduce((sum, part) => sum + Math.max(part.size, 0), 0);
  const listed = multi
    ? [{ romName: downloadNames(game)[0]!, size: totalSize, crc32: "", md5: "", sha1: "" }]
    : served !== undefined
      ? [{ romName: fileSafe(served.name), size: served.size, crc32: "", md5: "", sha1: "" }]
      : game.parts;
  const single = !multi && served === undefined ? game.parts[0] : undefined;
  const payload: Record<string, unknown> = {
    id: game.id,
    name: nameOf(game, options),
    // **The top-level summary is what Grout renders, and the catalogue rarely has one.**
    // `game.description` is carried by the catalogue only when a source supplied it; the
    // LaunchBox text arrives through the enrichment and was landing in `metadatum.summary`.
    // Measured on a live install: the detail route answered `summary: ''` for a game whose
    // description it had just read out of the store. Prefer the catalogue, fall back to the
    // source, so a client that reads only `summary` is not shown nothing.
    summary: summaryOf(game, options),
    // IGDB's slug where the build had IGDB's record of the game, as RomM's is.
    slug: options.metadata?.igdb?.slug ?? slugOf(game.fsName),
    fs_name: fsName,
    // **A set's `fs_name` is its title, not a file**, so it has no extension to strip: cutting at the
    // last dot turned "Dr. Mario (USA)" into "Dr", and Grout unpacks a set into a folder named this.
    // RomM's own sets are folders, whose name has no extension either.
    fs_name_no_ext: folderSet || !fsName.includes(".") ? fsName : fsName.replace(/\.[^.]+$/, ""),
    // RomM's `fs_name_no_tags`: the file's name without its extension and trailing tags.
    fs_name_no_tags: withoutTags(fsName, !folderSet),
    platform_id: platformId(game.platformSlug),
    // The platform's `slug`, as `/api/platforms` serves it: Argosy's spelling where it differs.
    platform_slug: rommSlug(game.platformSlug),
    // **Grout files a game by `platform_fs_slug`**: its ROM folder, artwork, the platform a collection
    // groups it under and the folder save sync reads all key on it, so a game opened from a
    // collection had none. The platform's own `fs_slug` is its slug.
    platform_fs_slug: game.platformSlug,
    platform_display_name: options.platformName ?? displayName(game.platformSlug),
    // Every region the title names, not just the first: `(USA, Europe)` is one
    // cart sold in both, and reporting one would mislabel it.
    regions: regionsIn(game.title),
    // The rest of the title's tags (`Beta`, `Proto`, `Unl`, …), as RomM reports them, and the kind of
    // release the catalogue classed it as: Argosy's sync filters and its hack and translation classes
    // read them (docs/client-landscape.md, "Argosy's sync filters"), and a client showing only the
    // clean name still knows what the release is.
    tags: tagsIn(game.title, game.kind),
    // The languages the title's `(En,Fr,De)` group names, as RomM reads them from a file name: Grout
    // shows and filters by them, and Argosy keeps them.
    languages: languagesOf(game),
    // RomM 5.5's two tags, each `null` when the name has none: `(Rev 1)` is revision `1`, `(v1.1)` version `1.1`.
    ...releaseOf(game),
    fs_size_bytes: totalSize,
    size: totalSize,
    has_multiple_files: folderSet,
    // RomM's other two layouts: one file at the platform's top level, or one file in a folder. Every
    // game here is the first or a folder set, so the second is never claimed (Grout offers a version
    // picker for it).
    has_simple_single_file: !folderSet,
    has_nested_single_file: false,
    // **The game's own checksums are its one file's**, as RomM states them: Argosy matches a game
    // already on the device to this one by them (`LocalGameMatcher`). A set's archive and a trusted
    // archive served instead have none published, so none is claimed.
    crc_hash: single?.crc32 || null,
    md5_hash: single?.md5 || null,
    sha1_hash: single?.sha1 || null,
    // Every game here was identified by its checksum against a DAT; RomM's flags say so, and Grout
    // filters by them.
    is_identified: true,
    is_unidentified: false,
    // **The game's ids elsewhere, as Hasheous matched them by checksum** (ADR-0081): Argosy links a
    // game to its achievements by `ra_id`, and Grout writes it into the gamelists it exports. Null,
    // as RomM answers an unmatched game, where the build had none.
    ra_id: numericId(options.metadata, "RetroAchievements"),
    igdb_id: numericId(options.metadata, "IGDB"),
    has_cover: Boolean(options.coverUrl ?? boxFrontUrl(options.media)),
    // libretro's cover, else LaunchBox's box front: with neither, Argosy shows the box back.
    url_cover: options.coverUrl ?? boxFrontUrl(options.media) ?? "",
    // IGDB's fields under LaunchBox's: LaunchBox wins where both have one (ADR-0081).
    metadatum: { ...igdbFallback(options.metadata), ...metadatum(game), ...igdbMetadatum(options.metadata), ...(options.metadatum ?? {}) },
    // IGDB's other names for the game, which Argosy and Grout keep; RomM sorts them.
    alternative_names: [...(options.metadata?.igdb?.alternativeNames ?? [])].sort(),
    // **Every key Argosy's `RomMRomFile` declares non-null is here**: `id`, `rom_id`, `file_name`,
    // `file_path`, `file_size_bytes`, `full_path`. Argosy decodes with Moshi codegen, which throws
    // on a missing non-null key, and one bad file fails the whole page — so a listing without
    // `rom_id` was a library sync that imported nothing. The id is unique across the library
    // (`romFileId`), because Argosy stores files by it and two games sharing one take each
    // other's rows.
    files: listed.map((part, index) => {
      // RomM's own layout: a single file sits in the platform folder, a set in a folder of its own.
      // Every file of one game has the same path, which Argosy reads as "all at the top level", so
      // none is mistaken for a nested extra.
      const filePath = folderSet ? `roms/${game.platformSlug}/${servedFolder ? fsName : game.fsName}` : `roms/${game.platformSlug}`;
      // A one-file game whose file has no extension the platform uses (a MAME chip name) carries the
      // name the client is given instead (`clientFileName`).
      const renamed = !multi && served === undefined && clientFileName(game.platformSlug, game.title, part.romName) !== part.romName;
      const fileName = renamed ? game.fsName : part.romName;
      return {
        id: romFileId(game.id, index),
        rom_id: game.id,
        file_name: fileName,
        file_path: filePath,
        full_path: `${filePath}/${fileName}`,
        file_size_bytes: part.size,
        crc_hash: part.crc32 || null,
        md5_hash: part.md5 || null,
        sha1_hash: part.sha1 || null,
        // Every file listed is one a download serves; none is a record of a file gone from a disk.
        missing_from_fs: false,
      };
    }),
  };
  // Each extra after the game's own files, in its category's folder under the game's: Argosy files a
  // nested file by the `category` it carries and Grout leaves `update` and `dlc` out of a download.
  const files = payload.files as Array<Record<string, unknown>>;
  const folder = `roms/${game.platformSlug}/${folderSet || !fsName.includes(".") ? fsName : fsName.replace(/\.[^.]+$/, "")}`;
  (options.extras ?? []).forEach((extra, at) => {
    const index = game.parts.length + at;
    if (index > MAX_FILE_INDEX) return;
    files.push({
      id: romFileId(game.id, index),
      rom_id: game.id,
      file_name: extra.name,
      file_path: `${folder}/${extra.kind}`,
      full_path: `${folder}/${extra.kind}/${extra.name}`,
      file_size_bytes: extra.size,
      category: extra.kind,
      crc_hash: null,
      md5_hash: null,
      sha1_hash: null,
      missing_from_fs: false,
    });
  });
  // RomM 5.5: a game that is a js-dos bundle, a `.jsdos` among its own files at the top. Neither client
  // reads it; RomM's web player does.
  payload.has_jsdos_bundle = files.some((file) => file.category === undefined && /\.jsdos$/i.test(String(file.file_name)));
  // LaunchBox's images, then IGDB's, in the fields each client reads them from (`media.ts`). Never in
  // `merged_screenshots`: Grout reads that first and joins it onto the host. IGDB's are the owner's
  // card's for an opened game, else the ones the catalogue build found.
  const builtIgdb = options.metadata?.igdb;
  const igdbImages =
    options.igdb ??
    (builtIgdb?.screenshots !== undefined || builtIgdb?.artworks !== undefined
      ? { screenshots: builtIgdb.screenshots ?? [], artworks: builtIgdb.artworks ?? [], videos: [] }
      : undefined);
  Object.assign(payload, mediaFields(options.media, igdbImages));
  // IGDB's first trailer, a YouTube id, which Argosy plays on the game's page: the owner's IGDB card's,
  // else the one the catalogue build found at IGDB, else LaunchBox's YouTube link.
  const trailer = options.igdb?.videos[0] ?? options.metadata?.igdb?.video ?? options.metadata?.launchbox?.video;
  if (trailer !== undefined) payload.youtube_video_id = trailer;
  // RetroAchievements' list in RomM's `merged_ra_metadata`: Argosy shows a RomM game's achievements
  // only from here (`AchievementDelegate.kt`), matched to the player's progress by `badge_id`.
  if (options.achievements !== undefined && options.achievements.length > 0) {
    payload.merged_ra_metadata = {
      achievements: options.achievements.map((achievement) => ({
        ra_id: achievement.id,
        title: achievement.title,
        description: achievement.description,
        points: achievement.points,
        num_awarded: achievement.awarded,
        num_awarded_hardcore: achievement.awardedHardcore,
        badge_id: achievement.badge,
        badge_url: badgeUrl(achievement.badge, false),
        badge_url_lock: badgeUrl(achievement.badge, true),
        badge_path: null,
        badge_path_lock: null,
        display_order: achievement.order,
        type: achievement.type,
      })),
    };
  }
  // RomM sends `rom_user` on every game, an empty one when the user never touched it, and Argosy
  // applies it whole on each sync (`intake/rom-user.ts`).
  payload.rom_user = romUserPayload(options.romUser ?? null, options.userId ?? 0);
  // IGDB's record, where the build had one, in RomM's `igdb_metadata` names: the themes reach a client
  // only here.
  const igdb = options.metadata?.igdb;
  if (igdb !== undefined) {
    payload.igdb_metadata = {
      themes: igdb.themes ?? [],
      game_modes: igdb.gameModes ?? [],
      alternative_names: payload.alternative_names,
      genres: igdb.genres ?? [],
      companies: [...(igdb.developers ?? []), ...(igdb.publishers ?? [])].filter((name, at, all) => all.indexOf(name) === at),
      // RomM's `IGDBMetadata.total_rating` is a string.
      ...(igdb.rating !== undefined ? { total_rating: String(igdb.rating) } : {}),
    };
    // IGDB's times to beat in RomM's `hltb_metadata` names, in seconds: Argosy shows the main story's
    // beside the time played (`RomMGameMetadata.kt`).
    const time = igdb.timeToBeat;
    if (time !== undefined) {
      payload.hltb_metadata = {
        main_story: time.hastily ?? null,
        main_plus_extra: time.normally ?? null,
        completionist: time.completely ?? null,
      };
    }
  }
  // **The times `updated_after` filters on** (ADR-0074): the platform's last import and its last
  // import or publish. From the game itself, so the listing, the detail and the filter cannot differ.
  if (game.createdAt !== undefined) payload.created_at = game.createdAt;
  if (game.updatedAt !== undefined) payload.updated_at = game.updatedAt;
  return payload;
}

/**
 * RomM's `RomUserSchema`. A game nobody touched answers RomM's placeholder (`rom_user_schema_factory`:
 * ids of -1, every field empty); a stored row has the game's id as its own, and the asking viewer's
 * RomM user (`intake/viewer.ts`).
 */
export function romUserPayload(row: RomUser | null, userId: number, now: number = Date.now()): Record<string, unknown> {
  const user = row ?? emptyRomUser(-1, now);
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    id: row === null ? -1 : row.romId,
    user_id: row === null ? -1 : userId,
    rom_id: user.romId,
    created_at: iso(user.createdAt),
    updated_at: iso(user.updatedAt),
    last_played: user.lastPlayed === null ? null : iso(user.lastPlayed),
    is_main_sibling: user.isMainSibling,
    backlogged: user.backlogged,
    now_playing: user.nowPlaying,
    hidden: user.hidden,
    rating: user.rating,
    difficulty: user.difficulty,
    completion: user.completion,
    status: user.status,
    pinned_media: user.pinnedMedia,
  };
}

/**
 * The description a client will actually read.
 *
 * The catalogue's own `description` wins because it is the one that travelled with the record. When
 * it is absent the enrichment's text is used, which is where a LaunchBox description lands. Both
 * are absent on a library whose descriptions step has not run, and that is answered as an empty
 * string rather than as the text "undefined".
 */
function summaryOf(game: Game, options: ItemPayloadOptions): string {
  if (game.description !== undefined && game.description !== "") return game.description;
  const enriched = options.metadatum?.summary;
  if (typeof enriched === "string" && enriched !== "") return enriched;
  return options.metadata?.igdb?.summary ?? "";
}

/**
 * IGDB's genres, companies, rating and release date, under everything else: a game OpenVGDB and
 * LaunchBox know keeps their values, and one only IGDB knows still answers them.
 */
function igdbFallback(metadata: GameMetadata | undefined): Record<string, unknown> {
  const igdb = metadata?.igdb;
  if (igdb === undefined) return {};
  const meta: Record<string, unknown> = {};
  if (igdb.genres !== undefined && igdb.genres.length > 0) meta.genres = igdb.genres;
  const companies = [...(igdb.developers ?? []), ...(igdb.publishers ?? [])].filter((name, at, all) => all.indexOf(name) === at);
  if (companies.length > 0) meta.companies = companies;
  if (igdb.developers !== undefined && igdb.developers.length > 0) meta.developers = igdb.developers;
  if (igdb.publishers !== undefined && igdb.publishers.length > 0) meta.publishers = igdb.publishers;
  if (igdb.rating !== undefined) meta.average_rating = igdb.rating;
  // Milliseconds, as `metadatum` answers it.
  if (igdb.releaseDate !== undefined) meta.first_release_date = igdb.releaseDate * 1000;
  return meta;
}

/**
 * The `metadatum` fields the built catalogue's series and IGDB fill, empty where they have nothing, as
 * RomM answers an unmatched game: Argosy's "Game modes" and series rows and its age filter read them.
 * RomM sorts the franchises.
 */
function igdbMetadatum(metadata: GameMetadata | undefined): Record<string, unknown> {
  return {
    franchises: [...(metadata?.franchises ?? [])].sort(),
    game_modes: metadata?.igdb?.gameModes ?? [],
    age_ratings: metadata?.igdb?.ageRatings ?? [],
    collections: metadata?.igdb?.collections ?? [],
  };
}

function metadatum(game: Game): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  if (game.genres && game.genres.length > 0) {
    meta.genres = game.genres;
  }
  if (game.developer || game.publisher) {
    meta.companies = [game.developer, game.publisher].filter((name): name is string => Boolean(name));
  }
  if (game.rating !== undefined) {
    meta.average_rating = game.rating;
  }
  if (game.year !== undefined) {
    // Milliseconds, as Argosy and Grout read it (`toMetadatum`).
    meta.first_release_date = Date.UTC(game.year, 0, 1);
  }
  meta.player_count = game.players ?? "";
  return meta;
}

/**
 * A game's release tags, in order: each part of its title's `(…)` and `[…]` groups that is not a region, a
 * language or a revision (`Beta`, `Proto`, `Unl`, `!`, `a1`, a date, a credit), a group split at its commas
 * as RomM splits it, so `(NTSC, prototype)` is `NTSC` and `prototype`. A fan translation's tag is
 * `Translation`, as RomM reports it. A part Argosy would misread as a release it is not (`Pirate
 * Software Ltd`, `Unlimited Lives`, `misreadAsRelease`) is left out: the title and `fs_name` still carry
 * it. Then the tag of the catalogue's kind of release ({@link KIND_TAGS}), unless one is already there:
 * an arcade bootleg is of the pirate kind (`release-kinds.ts`), so it is also `Pirate`, the word
 * Argosy's Exclude Unlicensed reads.
 */
export function tagsIn(title: string, kind?: ReleaseKind): string[] {
  const out: string[] = [];
  const add = (tag: string): void => {
    if (!out.some((held) => held.toLowerCase() === tag.toLowerCase())) out.push(tag);
  };
  for (const match of title.matchAll(/\(([^()]*)\)|\[([^[\]]*)\]/g)) {
    const group = (match[1] ?? match[2] ?? "").trim();
    if (TRANSLATION_GROUP.test(group)) {
      add("Translation");
      continue;
    }
    for (const part of group.split(",")) {
      const tag = part.trim();
      if (tag === "" || isRegionTag(tag) || languagesOfTag(tag).length > 0 || /^[A-Z][a-z](-[A-Z][a-z])?$/.test(tag)) continue;
      if (/^(Rev\s*[\w.]+|v\d[\w.]*)$/i.test(tag)) continue;
      if (misreadAsRelease(tag)) continue;
      add(tag);
    }
  }
  const told = kind === undefined ? undefined : KIND_TAGS[kind];
  if (told !== undefined) add(told);
  return out;
}

/**
 * A fan translation's group, as GoodTools (`T+Eng1.1_RPGe`, `T-Ger`), En-ROMs (`T-En by …`), TOSEC
 * (`tr fr`) and plainer sets (`Translation`) write it: RomM's `TRANSLATION_TAG_REGEX` (5.5.2). A trainer
 * is `t…` in lower case, so case matters for the first form.
 */
const TRANSLATION_GROUP = /^(?:T[+-][A-Za-z]{2,3}.*|tr(?:\s+[a-z]{2,3}.*)?|translat(?:ed|ion))$/i;

/**
 * A game's `name`. **RomM's for an identified game**: RomM names a game a provider matched by the
 * provider's name, the bare game, and the build has IGDB's id but not its name, so the title without its
 * trailing tags stands for it (`withoutTags`, RomM's own rule for a game no provider named). Argosy
 * groups a game's releases by that id and shows the group by this name, each release by its file name.
 * **The title for a game no metadata identifies**: Argosy shows each such release as its own row by
 * name alone, and Grout keys downloads by it, so the title keeps two releases apart. **The title for
 * Grout always** (`fullTitle`): it strips the `(…)` groups and adds the regions itself, and its
 * details, saves and downloads use `name` as it comes. Either way a group Argosy misreads is written in
 * the other brackets (`argosySafe`).
 */
export function nameOf(game: Game, options: Pick<ItemPayloadOptions, "metadata" | "fullTitle"> = {}): string {
  if (options.fullTitle === true) return game.title;
  const identified = numericId(options.metadata, "IGDB") !== null;
  return argosySafe(identified ? withoutTags(game.title) : game.title, game.kind, true);
}

/**
 * The tag each kind of release is told by, for the kinds a client reads a tag for. The title does not
 * always say it: RetroAchievements names its hacks and translations without, TOSEC writes a hack
 * `[h FLT - Zombie Boys]`, and No-Intro a kiosk build `(Kiosk)`. Argosy's sync drops a rom with a tag
 * containing `hack` (Exclude ROM Hacks), starting `demo` (Exclude Demo) or `pirate` (Exclude
 * Unlicensed), and files one tagged `Translation` or `Hack` as that kind of variant
 * (`RomMSiblingIdentity`, mirroring RomM's own tags). Its bad-dump rule reads the name alone, so the
 * other kinds are left to the title.
 */
const KIND_TAGS: Partial<Record<ReleaseKind, string>> = {
  hack: "Hack",
  translation: "Translation",
  demo: "Demo",
  pirate: "Pirate",
};

/** The files RomM keys a save channel to first: a disc set's sheet before its tracks (`LOADER_EXTENSIONS`). */
const LOADER_EXTENSIONS = new Set(["cue", "gdi", "ccd", "mds", "toc"]);

/**
 * RomM 5.5's save-channel fields of a game's detail (`DetailedRomSchema`). This serves no channels and
 * no snapshots, so the viewer has none and no save belongs to one. `channel_file_id` is the file a new
 * channel would key to, picked as RomM's `sync_file` does: of the game's own files (not an extra), a
 * loader sheet first, else the first by name.
 */
export function channelFields(files: ReadonlyArray<Record<string, unknown>>): {
  user_channels: never[];
  channel_file_id: number | null;
  snapshot_save_ids: number[];
} {
  const games = files
    .filter((file) => file.category === undefined || file.category === null || file.category === "game")
    .map((file) => ({ file, key: String(file.file_name).toLowerCase() }))
    // By code point, as Python sorts strings.
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ file }) => file);
  const loaders = games.filter((file) => LOADER_EXTENSIONS.has(String(file.file_name).split(".").pop()!.toLowerCase()));
  const chosen = (loaders.length > 0 ? loaders : games)[0];
  return { user_channels: [], channel_file_id: typeof chosen?.id === "number" ? chosen.id : null, snapshot_save_ids: [] };
}

const VERSION_TAG =/^(?:version|ver|v)(?:[\s._-](.*)|([.\d].*))/i;
const REVISION_TAG = /^rev(?:[\s|-](.*)|(\d.*))$/i;

/**
 * A title's revision and version as RomM 5.5 reads them from a file name (`roms_handler.py`, the
 * `VERSION_TAG_REGEX` and `REVISION_TAG_REGEX` passes over every `(…)` and `[…]` tag): `(Rev 1)` is
 * revision `1`, `(v1.1)` version `1.1`, and each is `null` when the name has none, where 5.4 sent `""`.
 */
export function revisionAndVersion(title: string): { revision: string | null; version: string | null } {
  let revision = "";
  let version = "";
  for (const match of title.matchAll(/\(([^)]+)\)|\[([^\]]+)\]/g)) {
    for (const chunk of (match[1] ?? match[2] ?? "").split(",")) {
      const tag = chunk.trim();
      const asVersion = VERSION_TAG.exec(tag);
      if (asVersion !== null) {
        version = (asVersion[1] ?? asVersion[2] ?? "").trim();
        continue;
      }
      const asRevision = REVISION_TAG.exec(tag);
      if (asRevision !== null) revision = asRevision[1] ?? asRevision[2] ?? "";
    }
  }
  return { revision: revision || null, version: version || null };
}

/** RomM's `LANGUAGES` (`handler/filesystem/base_handler.py`, 5.5.2): a file-name code and its name. */
const LANGUAGES: Record<string, string> = {
  Ar: "Arabic", Da: "Danish", De: "German", El: "Greek", En: "English", Es: "Spanish", Fi: "Finnish",
  Fr: "French", It: "Italian", Ja: "Japanese", Ko: "Korean", Nl: "Dutch", No: "Norwegian", Pl: "Polish",
  Pt: "Portuguese", "Pt-BR": "Brazilian Portuguese", Ru: "Russian", Sr: "Serbian", Sv: "Swedish", Zh: "Chinese",
};
const LANGUAGE_BY_TAG = new Map(Object.entries(LANGUAGES).flatMap(([code, name]) => [[code.toLowerCase(), name], [name.toLowerCase(), name]]));

/** RomM's region codes that differ from a language's only by case: `NL` is the country, `Nl` the language. */
const REGION_NOT_LANGUAGE = new Set(["NL", "NO"]);

/** The two-letter codes only a translation tag uses, beside the ISO ones (RomM's `_TRANSLATION_LANGUAGE_ALIASES`). */
const TRANSLATION_CODES: Record<string, string> = { ge: "De", sp: "Es", gr: "El", du: "Nl", jp: "Ja" };

/** The languages one tag names, by RomM's names: `En`, `English`, TOSEC's `fr` and `en-fr`; none when any part is no language. */
function languagesOfTag(tag: string): string[] {
  if (REGION_NOT_LANGUAGE.has(tag)) return [];
  const whole = LANGUAGE_BY_TAG.get(tag.toLowerCase());
  if (whole !== undefined) return [whole];
  if (!/^[a-z]{2}(?:-[a-z]{2})+$/i.test(tag)) return [];
  const parts = tag.toLowerCase().split("-").map((part) => LANGUAGE_BY_TAG.get(part));
  return parts.every((name) => name !== undefined) ? parts : [];
}

/** The language a fan translation's tag says it is in (`T-En by …`, `T+Pt-BR1.1`, `tr fr`), or null. */
function translatedInto(group: string): string | null {
  const match = /^(?:T[+-]|tr\s+)([a-z]{2,3})(-BR(?![a-z]))?/i.exec(group);
  if (match === null) return null;
  const code = TRANSLATION_CODES[match[1]!.toLowerCase()] ?? languageCode(match[1]!);
  return code === null ? null : (LANGUAGES[code + (match[2] ?? "").toUpperCase()] ?? LANGUAGES[code] ?? null);
}

/**
 * The languages a name says a game is in, in order and deduplicated, as RomM 5.5 reads them from a file
 * name's `(…)` and `[…]` tags: a code or a language's name in any case, TOSEC's joined codes, and the
 * language a fan translation is in. A tag naming none (a region) is left out.
 */
export function languagesIn(name: string): string[] {
  const found = new Set<string>();
  for (const match of name.matchAll(/\(([^()]*)\)|\[([^[\]]*)\]/g)) {
    const group = (match[1] ?? match[2] ?? "").trim();
    if (TRANSLATION_GROUP.test(group)) {
      const language = translatedInto(group);
      if (language !== null) found.add(language);
      continue;
    }
    for (const token of group.split(",")) for (const language of languagesOfTag(token.trim())) found.add(language);
  }
  return [...found];
}

/** The first file's own name, which carries tags a title leaves out (`(En,Fr)`, `(Rev 1)`). RomM reads no other name. */
function fileTags(game: Game): string {
  return game.parts[0]?.romName ?? "";
}

/** A game's languages: its title's, else its file's. */
function languagesOf(game: Game): string[] {
  const titled = languagesIn(game.title);
  return titled.length > 0 ? titled : languagesIn(fileTags(game));
}

/** A game's revision and version, each its title's, else its file's. */
function releaseOf(game: Game): { revision: string | null; version: string | null } {
  const titled = revisionAndVersion(game.title);
  const filed = revisionAndVersion(fileTags(game));
  return { revision: titled.revision ?? filed.revision, version: titled.version ?? filed.version };
}
