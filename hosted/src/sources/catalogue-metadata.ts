// A platform's metadata in the built catalogue: `<slug>.metadata.json`, beside its index and meta
// (ADR-0081).
//
// The build (`scripts/catalogue-build.ts`) writes it, the catalogue's manifest names its SHA-256, and
// an install adopts it with the index (`prebuilt.ts`), into the blob cache, named by the platform's
// meta (`PlatformMeta.metadata`). A platform the install imports itself has none, and every field it
// would carry answers empty.
//
// **The layout is read by range, so a page of games reads a few KiB.** The file is JSON lines:
//
//   line 0     the header: `{"version":1,"games":N,"platform":{…},"shards":[[offset,length],…]}`
//   line 1…    one shard each: `{"<game id>":{…},…}` in id order, a game in shard `id % shards.length`;
//              a reader finds a game by halves without decoding the rest (`entriesIn`)
//   then       optional, the platform's search aliases: one JSON string of `<game id>\t<alias>` lines,
//              which the header's `aliases` span names (`metadataAliases`)
//   then       optional, the platform's series: `{"<series>":[game id,…],…}`, which the header's
//              `franchises` span names (`metadataFranchises`)
//
// Offsets count bytes from the first byte after the header's newline, so the header does not depend
// on its own length. A game's entry and the header's `platform` are open records: a later source adds
// its own key to them (`GameMetadata`, `PlatformMetadata`) and no reader changes shape. A game with no
// entry has nothing from any source.

import type { Host } from "../host.ts";
import type { LaunchBoxGame } from "./launchbox.ts";
import { readCeiling } from "./blob.ts";
import { toBytes, utf8Decode, utf8Length } from "./bytes.ts";
import { RememberedUpTo } from "../remembered.ts";
import type { IndexStore } from "./store.ts";

/** The layout's version: a change is one an older reader cannot read. */
export const METADATA_FILE_VERSION = 1;

/** How many games a shard holds, about: what one page's read decodes per game it wants. */
export const GAMES_PER_SHARD = 256;

/** `<slug>.metadata.json`. */
export function metadataFileName(slug: string): string {
  return `${slug}.metadata.json`;
}

/**
 * Everything the build knows about one game. Each source adds its own key; absent means the source
 * had nothing for the game.
 */
export interface GameMetadata {
  /**
   * The game's ids at other databases, by Hasheous's name for each (`IGDB`, `RetroAchievements`,
   * `LaunchBox`, `TheGamesDb`, `SteamGridDb`, `GiantBomb`…), as Hasheous matched them by checksum.
   */
  ids?: Record<string, string>;
  /**
   * The game's box-art file in its platform's libretro thumbnail listing (`Named_Boxarts`), as the
   * build matched it (`artwork.ts`); the install makes the URL from it (`coverUrlOf`).
   */
  art?: string;
  /**
   * LaunchBox's record of the game, matched by title (`scripts/catalogue-launchbox.ts`): its text,
   * always served, and its images, served while the owner has LaunchBox on.
   */
  launchbox?: LaunchBoxGame;
  /**
   * OpenVGDB's release year and genres, matched by the game's CRC-32 (`scripts/catalogue-openvgdb.ts`):
   * what published items carry as their year and genre.
   */
  openvgdb?: OpenVgdbGame;
  /**
   * The series the game is in: libretro's franchise list's and IGDB's together, as the platform's
   * series section holds them (`scripts/catalogue-build.ts`); RomM's `metadatum.franchises`.
   */
  franchises?: string[];
  /**
   * IGDB's record of the game, fetched by the build with the project's keys by the IGDB id Hasheous
   * matched (`scripts/catalogue-igdb.ts`); absent when the build had no keys or IGDB had nothing.
   */
  igdb?: IgdbGame;
  /**
   * How many achievements RetroAchievements has for the game, by the id Hasheous matched
   * (`scripts/catalogue-retroachievements.ts`); absent when it has none or the build had no key.
   */
  retroachievements?: { achievements: number };
}

/** What IGDB knows of one game, in IGDB's own names; absent fields it had nothing for. */
export interface IgdbGame {
  /** IGDB's url-safe name, RomM's `slug`. */
  slug?: string;
  gameModes?: string[];
  themes?: string[];
  /** Each rating's text in its organisation's scale (`E`, `7`), as RomM's `metadatum.age_ratings` lists them. */
  ageRatings?: string[];
  alternativeNames?: string[];
  /** The first release, in Unix seconds (IGDB's `first_release_date`). */
  releaseDate?: number;
  genres?: string[];
  summary?: string;
  /** IGDB's `total_rating`, 0 to 100. */
  rating?: number;
  developers?: string[];
  publishers?: string[];
  /** IGDB's player perspectives (`Side view`, `First person`). */
  perspectives?: string[];
  /** IGDB's series (`collections`), RomM's `metadatum.collections`. */
  collections?: string[];
  /** IGDB's first video, a YouTube id: the trailer Argosy plays. */
  video?: string;
  /** IGDB's first screenshots' image ids (`sources/igdb.ts` `imageUrl`), at most {@link IGDB_SCREENSHOTS}. */
  screenshots?: string[];
  /** IGDB's first artworks' image ids, at most {@link IGDB_ARTWORKS}: a client's background. */
  artworks?: string[];
  /** IGDB's times to beat (`game_time_to_beats`), in seconds; absent when IGDB has none. */
  timeToBeat?: IgdbTimeToBeat;
}

/** How long IGDB's players took, in seconds: the main story, with extras, and to 100%. */
export interface IgdbTimeToBeat {
  hastily?: number;
  normally?: number;
  completely?: number;
}

/** How many of IGDB's screenshots the build keeps for a game: enough for a client's gallery. */
export const IGDB_SCREENSHOTS = 6;
/** How many of IGDB's artworks the build keeps for a game. */
export const IGDB_ARTWORKS = 3;

/** What OpenVGDB knows of one game; absent fields it had nothing for. */
export interface OpenVgdbGame {
  year?: number;
  genres?: string[];
}

/** Everything the build knows about the platform itself. Each source adds its own key. */
export type PlatformMetadata = Record<string, never>;

type Span = [offset: number, length: number];

/** The sections after the shards: each one JSON value on its own line, which the header's span of its name finds. */
interface Sections {
  /** The platform's search aliases: `<game id>\t<lower-case alias>` lines. */
  aliases: string;
  /** The platform's series: each series' game ids. */
  franchises: Record<string, number[]>;
}

interface Header {
  version: number;
  /** Games with an entry. */
  games: number;
  platform: PlatformMetadata;
  shards: Span[];
  /** Where the platform's search aliases are, when it has any. */
  aliases?: Span;
  /** Where the platform's series are, when it has any. */
  franchises?: Span;
}

/** What the file holds besides each game's record. */
export interface MetadataExtras {
  /** The other names games are searched by: `<game id>\t<lower-case alias>` lines, as the title search lines. */
  aliases?: readonly string[];
  /** The platform's series, from libretro's franchise lists: each series' game ids. */
  franchises?: Readonly<Record<string, readonly number[]>>;
}

/** What a reader finds a game by (`keyFrom`), inside a game's own entry. */
const NUMERIC_KEY = /[{,]"\d+":\{/;

/** The file's text, for the build: `games` by game id, and the platform's {@link MetadataExtras}. */
export function metadataFileText(platform: PlatformMetadata, games: ReadonlyMap<number, GameMetadata>, extras: MetadataExtras = {}): string {
  const aliases = extras.aliases ?? [];
  const count = Math.max(1, Math.ceil(games.size / GAMES_PER_SHARD));
  const shards: Array<Record<string, GameMetadata>> = Array.from({ length: count }, () => ({}));
  for (const id of [...games.keys()].sort((a, b) => a - b)) {
    const entry = games.get(id)!;
    if (NUMERIC_KEY.test(JSON.stringify(entry))) throw new Error(`game ${id}: a metadata entry may not hold an object under a number, which a reader takes for the next game (entriesIn)`);
    shards[id % count]![String(id)] = entry;
  }
  const lines: string[] = [];
  let offset = 0;
  /** One value as the next line, and the span the header finds it by. */
  const writeSection = (value: unknown): Span => {
    const line = JSON.stringify(value);
    const span: Span = [offset, utf8Length(line)];
    lines.push(line);
    offset += span[1] + 1;
    return span;
  };
  const header: Header = { version: METADATA_FILE_VERSION, games: games.size, platform, shards: shards.map(writeSection) };
  if (aliases.length > 0) header.aliases = writeSection(aliases.join("\n"));
  if (extras.franchises !== undefined && Object.keys(extras.franchises).length > 0) header.franchises = writeSection(extras.franchises);
  return [JSON.stringify(header), ...lines].join("\n") + "\n";
}

/** Where a platform's file was adopted: its blob, which the platform's meta names. */
export interface MetadataBlob {
  ref: string;
  bytes: number;
  /** Games with an entry, as the catalogue names them: what the owner page counts. */
  games: number;
}

interface Opened {
  header: Header;
  /** Byte offset of shard offsets' zero. */
  body: number;
  /** The sections read so far. */
  sections: Partial<Sections>;
}

/** Files opened by this instance, by blob ref: a browse reads the same platform page after page. */
const opened = new Map<string, Opened>();
const OPENED_MAX = 8;

/**
 * The bytes of the shards read by this instance, by blob ref and shard. **Bytes, not the parsed shard**:
 * a page's games are spread over nearly as many shards as it has games, and decoding and parsing 256
 * games to serve one was the largest part of a large platform's page (2026-12-25). Bounded, where every
 * shard of every open file was held parsed before.
 */
const SHARD_BYTES_HELD = 24 * 1024 * 1024;
const shards = new RememberedUpTo<Uint8Array>(SHARD_BYTES_HELD);

/** Forget the opened files, for tests. */
export function clearOpenedMetadata(): void {
  opened.clear();
  shards.clear();
}

/** Ether could not read a metadata file, as opposed to a file that holds nothing usable. */
class MetadataUnread extends Error {}

async function readRange(host: Host, ref: string, offset: number, length: number): Promise<Uint8Array> {
  const ceiling = await readCeiling(host);
  const parts: Uint8Array[] = [];
  let done = 0;
  while (done < length) {
    const want = Math.min(ceiling, length - done);
    let part: Uint8Array;
    try {
      part = toBytes(await host.cache.read(ref, { offset: offset + done, length: want }));
    } catch (caught) {
      throw new MetadataUnread(caught instanceof Error ? caught.message : String(caught));
    }
    if (part.length !== want) throw new Error(`read ${part.length} of ${want} bytes of ${ref}`);
    parts.push(part);
    done += want;
  }
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const NEWLINE = 0x0a;

async function open(host: Host, blob: MetadataBlob): Promise<Opened> {
  const held = opened.get(blob.ref);
  if (held !== undefined) return held;
  // The header is the first line; it is small, so one read finds it, and a second reads the rest.
  let head = await readRange(host, blob.ref, 0, Math.min(blob.bytes, 64 * 1024));
  let end = head.indexOf(NEWLINE);
  if (end < 0 && head.length < blob.bytes) {
    head = await readRange(host, blob.ref, 0, blob.bytes);
    end = head.indexOf(NEWLINE);
  }
  if (end < 0) throw new Error(`${blob.ref} has no header line`);
  const header = JSON.parse(utf8Decode(head.subarray(0, end))) as Header;
  if (header.version !== METADATA_FILE_VERSION) throw new Error(`${blob.ref} is metadata version ${header.version}, not ${METADATA_FILE_VERSION}`);
  const file: Opened = { header, body: end + 1, sections: {} };
  if (opened.size >= OPENED_MAX) opened.delete(opened.keys().next().value!);
  opened.set(blob.ref, file);
  return file;
}

async function shardOf(host: Host, blob: MetadataBlob, file: Opened, index: number): Promise<Uint8Array> {
  const name = `${blob.ref}:${index}`;
  const held = shards.get(name);
  if (held !== undefined) return held;
  const [offset, length] = file.header.shards[index]!;
  const shard = await readRange(host, blob.ref, file.body + offset, length);
  shards.set(name, shard, shard.length);
  return shard;
}

/** From about this many games of one shard, parsing it whole costs less than finding each. */
const PARSE_WHOLE_FROM = 32;

/** These games' entries in a shard; one with none is left out. */
export function entriesIn(shard: Uint8Array, ids: readonly number[]): Map<number, GameMetadata> {
  const out = new Map<number, GameMetadata>();
  if (ids.length >= PARSE_WHOLE_FROM) {
    const all = JSON.parse(utf8Decode(shard)) as Record<string, GameMetadata>;
    for (const id of ids) {
      const entry = all[String(id)];
      if (entry !== undefined) out.set(id, entry);
    }
    return out;
  }
  for (const id of ids) {
    const key = findKey(shard, id);
    if (key === null) continue;
    // Up to the next game's key, or the shard's closing brace.
    const end = keyFrom(shard, key.end, shard.length)?.at ?? shard.length - 1;
    out.set(id, JSON.parse(utf8Decode(shard.subarray(key.end, end))) as GameMetadata);
  }
  return out;
}

/** A game's key in a shard: `,"<id>":`, from its comma (the first one's from the brace) to its entry. */
interface ShardKey {
  id: number;
  at: number;
  end: number;
}

const [QUOTE, COLON, COMMA, OPEN, ZERO] = [0x22, 0x3a, 0x2c, 0x7b, 0x30];

/**
 * The first game's key at or after `from` and before `to`, or null: a brace after `"<digits>":`, itself
 * after a comma or the shard's own brace, as {@link metadataFileText} writes it. Nothing else in a shard
 * reads so, wherever a search lands: a quote inside a string is escaped, one that ends a string is not
 * followed by a digit, and no entry has a numeric key of its own ({@link NUMERIC_KEY}). The braces are
 * found natively; decoding what lies between was most of the search.
 */
function keyFrom(shard: Uint8Array, from: number, to: number): ShardKey | null {
  for (let brace = shard.indexOf(OPEN, from); brace >= 0; brace = shard.indexOf(OPEN, brace + 1)) {
    if (shard[brace - 1] !== COLON || shard[brace - 2] !== QUOTE) continue;
    let id = 0;
    let at = brace - 3;
    for (let unit = 1; ; unit *= 10, at -= 1) {
      const digit = (shard[at] ?? 0) - ZERO;
      if (digit < 0 || digit > 9) break;
      id += digit * unit;
    }
    if (at === brace - 3 || shard[at] !== QUOTE || (shard[at - 1] !== COMMA && shard[at - 1] !== OPEN)) continue;
    if (at - 1 < from) continue;
    return at - 1 < to ? { id, at: at - 1, end: brace } : null;
  }
  return null;
}

/** About one entry's bytes. */
const LAST_STRETCH = 2048;

/** The key of game `id`, or null when the shard has none: by halves, since a shard is in id order. */
function findKey(shard: Uint8Array, id: number): ShardKey | null {
  let low = 0;
  let high = shard.length;
  while (low < high) {
    // The last stretch from its start: halving within one entry would find the same key again.
    const middle = high - low <= LAST_STRETCH ? low : (low + high) >>> 1;
    const key = keyFrom(shard, middle, high);
    if (key?.id === id) return key;
    if (key !== null && key.id < id) low = key.end;
    else if (middle === low) return null;
    else high = middle;
  }
  return null;
}

/**
 * The metadata of these games, by game id; a game whose platform has no file, or whose file has no
 * entry for it, is left out. Never throws: a file that cannot be read answers nothing, and the games
 * are served without it.
 *
 * `strict` is for a caller that stores what it gets: Ether failing to read the file throws, so that a busy
 * database or an evicted file is not kept as "these games have none".
 */
export async function gameMetadata(
  host: Host,
  store: IndexStore,
  games: ReadonlyArray<{ id: number; platformSlug: string }>,
  options: { strict?: boolean } = {},
): Promise<Map<number, GameMetadata>> {
  const out = new Map<number, GameMetadata>();
  const bySlug = new Map<string, number[]>();
  for (const game of games) (bySlug.get(game.platformSlug) ?? bySlug.set(game.platformSlug, []).get(game.platformSlug)!).push(game.id);
  for (const [slug, ids] of bySlug) {
    try {
      const blob = (await store.platform(slug))?.metadata;
      if (blob === undefined) continue;
      const file = await open(host, blob);
      const count = file.header.shards.length;
      const byShard = new Map<number, number[]>();
      for (const id of ids) (byShard.get(id % count) ?? byShard.set(id % count, []).get(id % count)!).push(id);
      const found = new Map<number, GameMetadata>();
      for (const [index, held] of byShard) for (const [id, entry] of entriesIn(await shardOf(host, blob, file, index), held)) found.set(id, entry);
      // In the games' own order, as the callers walk them.
      for (const id of ids) if (found.has(id)) out.set(id, found.get(id)!);
    } catch (caught) {
      if (options.strict === true && caught instanceof MetadataUnread) throw new Error(`its metadata file could not be read: ${caught.message}`);
      console.log(`[metadata] ${slug}: served without its metadata file (${caught instanceof Error ? caught.message : String(caught)})`);
    }
  }
  return out;
}

/**
 * One section of the platform's file, or null when the file has none or it cannot be read (logged as
 * `without`). Read once per file and instance. Never throws.
 */
async function readSection<K extends keyof Sections>(host: Host, blob: MetadataBlob | undefined, name: K, without: string): Promise<Sections[K] | null> {
  if (blob === undefined) return null;
  try {
    const file = await open(host, blob);
    const span = file.header[name];
    if (span === undefined) return null;
    const held = file.sections[name];
    if (held !== undefined) return held;
    const value = JSON.parse(utf8Decode(await readRange(host, blob.ref, file.body + span[0], span[1]))) as Sections[K];
    file.sections[name] = value;
    return value;
  } catch (caught) {
    console.log(`[metadata] ${blob.ref}: ${without} (${caught instanceof Error ? caught.message : String(caught)})`);
    return null;
  }
}

/**
 * The platform's search aliases (`<game id>\t<lower-case alias>` lines) and what identifies them, or
 * null when its file has none; `IndexStore.matches` scans them beside the title lines. Never throws.
 */
export async function metadataAliases(host: Host, blob: MetadataBlob | undefined): Promise<{ ref: string; text: string } | null> {
  const text = await readSection(host, blob, "aliases", "searched without its aliases");
  return text === null || blob === undefined ? null : { ref: blob.ref, text };
}

/** The platform's series (`{series: game ids}`), or null when its file has none. Never throws. */
export async function metadataFranchises(host: Host, blob: MetadataBlob | undefined): Promise<Record<string, number[]> | null> {
  return readSection(host, blob, "franchises", "served without its series");
}

/** A game's id at one source as a number, as RomM's `*_id` fields carry it; null when it has none. */
export function numericId(metadata: GameMetadata | undefined, source: string): number | null {
  const text = metadata?.ids?.[source];
  if (text === undefined || !/^\d+$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
