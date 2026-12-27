// LaunchBox's games database, read once by the catalogue build and joined to each platform's games
// (spec #11, ADR-0081): what goes into the platform's metadata file as each game's `launchbox`
// record, and the search aliases its other names give.
//
// An install used to do all of this itself: download the 110 MB archive, read the 520 MB XML in the
// guest in resumable slices, keep a title index and an image table per platform, and join them to the
// catalogue in maintenance. Node reads the same XML in seconds, and the result is the same on every
// install, so the build does it and an install reads the answer from the file it adopts.
//
// **Matched by title, as the install matched it.** A catalogue game's title goes through the same
// four tiers (`locate`), against the LaunchBox platform that owns its rows (`launchboxSlug`: a Super
// Game Boy title is a Game Boy title). Hasheous's `LaunchBox` id is not used yet, so a game keeps the
// text it had.
//
// **Images are picked per game** (`pickMedia`): one of each kind, in the game's own region where
// LaunchBox has one. **Aliases** come from `<GameAlternateName>` (ADR-0036): each matched game is
// searched by its LaunchBox game's other names, and a game whose title is one of those other names
// (and names one LaunchBox game on the platform) by the main name too.
import { inflateRawSync } from "node:zlib";

import { zipDirectory } from "../src/testing/digest.ts";
import { launchboxNames, launchboxSlug, resolvePlatform, verifiable } from "../src/sources/platforms.ts";
import { titleForms } from "../src/sources/titles.ts";
import type { LaunchBoxGame, MediaCode, MediaImage } from "../src/sources/launchbox.ts";
import { bySlug } from "../src/sources/pinned.ts";
import { collectionTitle, collectionYear } from "../src/sources/item-files.ts";
import { MEDIA_TYPES, MEMBER, MetadataScanner, indexEntries, locate, splitGenres, yearOf, type TitleIndex } from "./launchbox-xml.ts";

/** One image row: `[kind, region, file]`. */
type Row = [MediaCode, string, string];

/** The video id of a YouTube watch, short or embed link; undefined for anything else. */
export function youtubeId(url: string | undefined): string | undefined {
  const match = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/.exec((url ?? "").trim());
  return match?.[1];
}

/** What one platform's games got from LaunchBox. */
export interface LaunchBoxMatch {
  /** Each matched game's record, by game id. */
  games: Map<number, LaunchBoxGame>;
  /** `<game id>\t<lower-case alias>` lines. */
  aliases: string[];
}

interface Platform {
  entries: LaunchBoxGame[];
  /** Each entry's main name. */
  names: string[];
  index?: TitleIndex;
}

/** A text chunk handed to the scanner: what one push decodes. */
const CHUNK = 4 << 20;

export class LaunchBoxSource {
  private readonly platforms = new Map<string, Platform>();
  /** Other names by `DatabaseID`. */
  private readonly alternates = new Map<string, string[]>();
  /** Images by `DatabaseID`: one file per kind and region, the first by name. */
  private readonly images = new Map<string, Map<string, string>>();

  /** Read `Metadata.zip` as LaunchBox publishes it. */
  static fromArchive(zip: Uint8Array): LaunchBoxSource {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const record = zipDirectory(zip).find((entry) => entry.name.toLowerCase() === MEMBER.toLowerCase());
    if (record === undefined) throw new Error(`the LaunchBox archive has no ${MEMBER}`);
    const start = record.localOffset + 30 + view.getUint16(record.localOffset + 26, true) + view.getUint16(record.localOffset + 28, true);
    const stored = zip.subarray(start, start + record.compressedSize);
    const xml = record.method === 0 ? stored : inflateRawSync(stored);
    return LaunchBoxSource.fromXml(xml);
  }

  /** Read `Metadata.xml`'s bytes, a chunk at a time: the real one is longer than a string may be. */
  static fromXml(xml: Uint8Array): LaunchBoxSource {
    const source = new LaunchBoxSource();
    const wanted = Object.fromEntries(Object.entries(launchboxNames()).filter(([, slug]) => verifiable(resolvePlatform(slug))));
    const ids = new Set<string>();
    const scanner = new MetadataScanner({
      platforms: wanted,
      onGame: (slug, fields) => {
        const platform = source.platforms.get(slug) ?? { entries: [], names: [] };
        source.platforms.set(slug, platform);
        const id = fields.DatabaseID ?? "";
        const players = Math.trunc(Number.parseFloat(fields.MaxPlayers ?? "")) || 0;
        const rating = Number.parseFloat(fields.CommunityRating ?? "") || 0;
        const year = yearOf(fields.ReleaseYear, fields.ReleaseDate);
        const genres = splitGenres(fields.Genres ?? "");
        const entry: LaunchBoxGame = {
          id,
          ...(fields.Overview ? { summary: fields.Overview } : {}),
          ...(fields.Developer ? { developer: fields.Developer } : {}),
          ...(fields.Publisher ? { publisher: fields.Publisher } : {}),
          ...(genres.length > 0 ? { genres } : {}),
          ...(players !== 0 ? { players } : {}),
          ...((fields.Cooperative ?? "").toLowerCase() === "true" ? { cooperative: true } : {}),
          ...(rating !== 0 ? { rating } : {}),
          ...(fields.ESRB ? { esrb: fields.ESRB } : {}),
          ...(fields.ReleaseDate ? { releaseDate: fields.ReleaseDate } : {}),
          ...(year !== 0 ? { releaseYear: year } : {}),
          ...(youtubeId(fields.VideoURL) !== undefined ? { video: youtubeId(fields.VideoURL)! } : {}),
        };
        platform.entries.push(entry);
        platform.names.push(fields.Name!);
        if (id !== "") ids.add(id);
      },
      onAlternateName: (row) => {
        const name = row.name.replace(/[\t\n\r]+/g, " ").trim();
        if (name === "" || !/^[0-9]+$/.test(row.databaseId)) return;
        const held = source.alternates.get(row.databaseId);
        if (held === undefined) source.alternates.set(row.databaseId, [name]);
        else held.push(name);
      },
      onImage: (image) => {
        const code = MEDIA_TYPES[image.type];
        if (code === undefined || !ids.has(image.databaseId)) return;
        let kinds = source.images.get(image.databaseId);
        if (kinds === undefined) source.images.set(image.databaseId, (kinds = new Map()));
        const key = `${code}\t${image.region}`;
        const held = kinds.get(key);
        if (held === undefined || image.filename < held) kinds.set(key, image.filename);
      },
    });
    const decoder = new TextDecoder();
    for (let at = 0; at < xml.length; at += CHUNK) scanner.pushText(decoder.decode(xml.subarray(at, at + CHUNK), { stream: true }));
    scanner.pushText(decoder.decode());
    scanner.end();
    return source;
  }

  /** What LaunchBox has for these games of a platform: their records, and their search aliases. */
  match(slug: string, games: ReadonlyArray<{ id: number; title: string }>): LaunchBoxMatch {
    const out: LaunchBoxMatch = { games: new Map(), aliases: [] };
    const platform = this.platforms.get(launchboxSlug(slug));
    if (platform === undefined) return out;
    platform.index ??= indexEntries(platform.names.map((name) => titleForms(name)));
    const index = platform.index;
    const reverse = this.reverse(platform);
    // **A collection's game is asked again by its title alone** (`item-files.ts`, DOS): its name carries
    // dump flags, a version and `(Installer)` the tiers keep, so `Cabal [a1] (1988)(Capcom)` found
    // nothing. Title-only is forgiving, so the year its name gives must be LaunchBox's too.
    const collection = bySlug(slug)?.format === "files";
    for (const game of games) {
      let position = locate(index, game.title);
      if (position === null && collection) {
        const again = locate(index, collectionTitle(game.title));
        const year = collectionYear(game.title);
        if (again !== null && year !== null && platform.entries[again]?.releaseYear === year) position = again;
      }
      const entry = position === null ? undefined : platform.entries[position];
      if (entry !== undefined) {
        const images = this.imagesFor(entry.id, titleRegions(game.title));
        out.games.set(game.id, images === undefined ? entry : { ...entry, images });
      }
      // The aliases: by the matched entry, or by an alternate name the title is.
      const own = game.title.toLowerCase();
      const seen = new Set<string>([own]);
      const add = (name: string): void => {
        const lower = name.toLowerCase().replace(/[\t\n\r]+/g, " ").trim();
        if (lower === "" || seen.has(lower) || own.includes(lower)) return;
        seen.add(lower);
        out.aliases.push(`${game.id}\t${lower}`);
      };
      const id = entry?.id || reverse.byName.get(looseKey(game.title));
      if (!id) continue;
      for (const name of this.alternates.get(id) ?? []) add(name);
      // Found by an alternate name, the main name is the alias that matters most.
      if (entry === undefined) add(reverse.mainName.get(id) ?? "");
    }
    return out;
  }

  /** The platform's entries reachable by an alternate name that names only one of them. */
  private reverse(platform: Platform): { byName: Map<string, string>; mainName: Map<string, string> } {
    const byName = new Map<string, string>();
    const ambiguous = new Set<string>();
    const mainName = new Map<string, string>();
    platform.entries.forEach((entry, position) => {
      if (entry.id === "") return;
      mainName.set(entry.id, platform.index!.names[position] ?? "");
      for (const name of this.alternates.get(entry.id) ?? []) {
        const loose = looseKey(name);
        if (loose === "" || ambiguous.has(loose)) continue;
        const other = byName.get(loose);
        if (other !== undefined && other !== entry.id) {
          byName.delete(loose);
          ambiguous.add(loose);
        } else byName.set(loose, entry.id);
      }
    });
    return { byName, mainName };
  }

  private imagesFor(id: string, regions: readonly string[]): LaunchBoxGame["images"] {
    const kinds = this.images.get(id);
    if (kinds === undefined) return undefined;
    const rows: Row[] = [];
    for (const [key, file] of kinds) {
      const tab = key.indexOf("\t");
      rows.push([key.slice(0, tab) as MediaCode, key.slice(tab + 1), file]);
    }
    const picked = pickMedia(rows, regions);
    const out: NonNullable<LaunchBoxGame["images"]> = {};
    for (const [code, image] of Object.entries(picked) as Array<[MediaCode, MediaImage]>) {
      out[code] = image.region === "" ? { file: image.file } : { file: image.file, region: image.region };
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
}

/**
 * The image of each kind a game shows: one in the game's own region when there is one, else one with
 * no region, else the first by region and name. A Japanese cartridge showing the American box back
 * is a small lie a viewer notices; a screenshot or a logo rarely carries a region at all.
 */
export function pickMedia(rows: readonly Row[], regions: readonly string[]): Partial<Record<MediaCode, MediaImage>> {
  const out: Partial<Record<MediaCode, MediaImage>> = {};
  const wanted = new Set(regions);
  const rank = (region: string): number => (wanted.has(region) ? 0 : region === "" ? 1 : 2);
  for (const [code, region, file] of rows) {
    const held = out[code];
    if (
      held === undefined ||
      rank(region) < rank(held.region) ||
      (rank(region) === rank(held.region) && `${region}\t${file}` < `${held.region}\t${held.file}`)
    ) {
      out[code] = { file, region };
    }
  }
  return out;
}

/**
 * The region tokens a title names, lower-cased, in the form LaunchBox's regions are stored in
 * (`regionKey`): `Tetris (USA, Europe)` is `usa` and `europe`.
 */
export function titleRegions(title: string): string[] {
  const out: string[] = [];
  for (const match of title.matchAll(/\(([^()]*)\)/g)) {
    for (const token of (match[1] ?? "").split(",")) {
      const cleaned = token.trim().toLowerCase();
      if (cleaned !== "") out.push(cleaned);
    }
  }
  return out;
}

/** A title reduced for matching against alternate names: lower case, tags and punctuation gone. */
export function looseKey(title: string): string {
  return title
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
