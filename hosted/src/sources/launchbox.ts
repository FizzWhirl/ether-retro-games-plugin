// LaunchBox's games database, as an install serves it (ADR-0081, spec #11).
//
// The catalogue build reads LaunchBox's `Metadata.xml` (`scripts/launchbox-xml.ts`,
// `scripts/catalogue-launchbox.ts`) and writes each matched game's text, images and other names into
// its platform's metadata file (`catalogue-metadata.ts`). An install reads that record and answers it in
// RomM's shape (`toMetadatum`, `mediaOf`); a client fetches the images from LaunchBox's image host
// (`imageUrl`), and is handed them only while the owner has LaunchBox on (`integrations.ts`). An install
// contacts no LaunchBox host itself.

/** Where an image is served from. The metadata file names the file; this host answers it. */
export const IMAGE_ROOT = "https://images.launchbox-app.com";

/** `c` box front, `s` screenshot, `l` clear logo, `b` box back, `p` spine, `d` 3D box, `f` background. */
export type MediaCode = "c" | "s" | "l" | "b" | "p" | "d" | "f";

/** The URL a client fetches. The bytes are LaunchBox's to serve. */
export function imageUrl(filename: string): string {
  return `${IMAGE_ROOT}/${encodeURIComponent(filename)}`;
}

// ---------------------------------------------------------------------------------------------
// What the catalogue carries, and RomM's shape
// ---------------------------------------------------------------------------------------------

/** One image a game has: the file name on LaunchBox's image host, and its region token or "". */
export interface MediaImage {
  file: string;
  region: string;
}

/** The images one game shows, by kind (one each, picked for the game's region by the build). */
export type GameMedia = Partial<Record<MediaCode, MediaImage>>;

/**
 * One game's LaunchBox record, as the build writes it into the platform's metadata file
 * (`catalogue-metadata.ts`). Field names follow RomM's `metadatum`, not the source; a field the
 * record lacks is left out, to keep the file small.
 */
export interface LaunchBoxGame {
  /** LaunchBox's `DatabaseID`: which regional variants are one LaunchBox game. */
  id: string;
  summary?: string;
  developer?: string;
  publisher?: string;
  genres?: string[];
  players?: number;
  cooperative?: boolean;
  /** Community rating, 0 to 5. */
  rating?: number;
  esrb?: string;
  releaseDate?: string;
  releaseYear?: number;
  /** The YouTube id of LaunchBox's `VideoURL`, where it is a YouTube link. */
  video?: string;
  /** The images the game shows, by kind; an image with no region is written without one. */
  images?: Partial<Record<MediaCode, { file: string; region?: string }>>;
}

/** A record's images as the payload takes them. */
export function mediaOf(game: LaunchBoxGame | undefined): GameMedia | undefined {
  if (game?.images === undefined) return undefined;
  const out: GameMedia = {};
  for (const [code, image] of Object.entries(game.images) as Array<[MediaCode, { file: string; region?: string }]>) {
    out[code] = { file: image.file, region: image.region ?? "" };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * RomM's `metadatum` shape, from a LaunchBox record.
 *
 * `first_release_date` is Unix **milliseconds**: Argosy reads it as `firstReleaseDateMillis` and Grout
 * divides it by 1,000 (`ui/game_details.go`). Sent as seconds, every dated game showed 1970 in both
 * (measured live in Argosy, 2026-11-25: 1,502 of 1,983 PS3 games). `average_rating` is 0-100.
 */
export function toMetadatum(record: LaunchBoxGame): Record<string, unknown> {
  const found = {
    genres: record.genres ?? [],
    developer: record.developer ?? "",
    publisher: record.publisher ?? "",
    players: record.players ?? 0,
    cooperative: record.cooperative === true,
    esrb: record.esrb ?? "",
    rating: record.rating ?? 0,
    releaseYear: record.releaseYear ?? 0,
    releaseDate: record.releaseDate ?? "",
    summary: record.summary ?? "",
  };
  const metadatum: Record<string, unknown> = {};
  if (found.genres.length > 0) metadatum.genres = found.genres;

  const companies = [found.developer, found.publisher].filter((company) => company !== "");
  if (companies.length > 0) {
    // RomM keeps developer and publisher in one list, so a client that only shows "companies"
    // still gets both.
    metadatum.companies = [...new Set(companies)];
  }

  // RomM 5.3 reports the two roles apart, and Argosy names the developer from `developers` first.
  if (found.developer !== "") metadatum.developers = [found.developer];
  if (found.publisher !== "") metadatum.publishers = [found.publisher];

  // IGDB's spellings, which a RomM server sends and Argosy's "Game modes" row groups by. A game with
  // a known player count is playable alone: leaving "Single player" out kept most of a library off
  // that row.
  const modes: string[] = [];
  if (found.players >= 1) modes.push("Single player");
  if (found.players > 1) modes.push("Multiplayer");
  if (found.cooperative) modes.push("Co-operative");
  if (modes.length > 0) metadatum.game_modes = modes;
  if (found.players >= 1) metadatum.player_count = found.players > 1 ? `1-${found.players}` : "1";

  if (found.esrb !== "") metadatum.age_ratings = [found.esrb];
  if (found.rating !== 0) metadatum.average_rating = Math.round(found.rating * 200) / 10;
  if (found.releaseYear !== 0) {
    let stamp = 0;
    if (/^\d{4}-\d{2}-\d{2}$/.test(found.releaseDate)) {
      const [year, month, day] = found.releaseDate.split("-").map((part) => Number.parseInt(part, 10));
      const millis = Date.UTC(year!, month! - 1, day!);
      if (Number.isFinite(millis)) stamp = millis;
    }
    if (stamp === 0) stamp = Date.UTC(found.releaseYear, 0, 1);
    metadatum.first_release_date = stamp;
  }
  if (found.summary !== "") metadatum.summary = found.summary;
  return metadatum;
}
