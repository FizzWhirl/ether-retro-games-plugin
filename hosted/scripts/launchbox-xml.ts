// LaunchBox's games database, read by the catalogue build (ADR-0081, spec #11).
//
// LaunchBox publishes its whole games database as one archive at
// `gamesdb.launchbox-app.com/Metadata.zip`. No key, no account, no rate limit. Measured
// 2026-11-16: 109,633,201 bytes that expand to a 520,275,915-byte `Metadata.xml` holding
// 190,590 games across 190 platforms. An install used to download it and read it in the guest, about
// 75 to 100 times slower than Node; the build reads it now (`catalogue-launchbox.ts`), and each game's
// text, images and other names ship in its platform's metadata file. What an install does with them is
// `src/sources/launchbox.ts`.
//
// What it adds over a DAT: a description, developer, publisher, genres, player count,
// community rating, ESRB rating and release date, matched to a catalogue game by title.
//
// This module holds the reading the build does: a forward scan of the XML that keeps only what is
// stored, and the title index a catalogue game is matched through.

import { bareTitle, looseOfBare, squashedOfBare, tokenOfBare, withoutExtension, type TitleForms } from "../src/sources/titles.ts";
import type { MediaCode } from "../src/sources/launchbox.ts";

export const DB_URL = "https://gamesdb.launchbox-app.com/Metadata.zip";
export const MEMBER = "Metadata.xml";

// Only the elements in `GAME_ORDER` are read from a `<Game>`; everything else (artwork paths, video
// URLs and dozens of fields no client asks for) is dropped at scan time. `Platform` is read first and
// on its own: it decides which slug owns the row, so a game nobody stores costs one lookup and no more.

/** The two image fields a `<GameImage>` names. */
const IMAGE_FIELDS = ["Type", "Region", "FileName", "DatabaseID"] as const;

/**
 * The image types kept, and the code each is stored under in a game's `images`.
 *
 * Read by the image pass only, never with the games. Covers are libretro's (ADR-0029, ADR-0035);
 * **LaunchBox's box front is kept as the cover of a game libretro has none for.** Without it, Argosy's
 * cover fallback ends at `ss_metadata.box2d_back_path`, so such a game showed the back of its box
 * (measured live, 2026-11-25: God of War - Ascension and most of PS3, whose libretro covers are few).
 * Grout renders a gameplay screenshot (`ArtScreenshotPreview`), a logo, a box back and fanart;
 * Argosy caches screenshots, backgrounds, box backs, spines and 3D boxes. `Screenshot - Game Title`
 * is deliberately **not** kept: Grout has a `GetTitleScreenURL` but nothing calls it.
 */
export const MEDIA_TYPES: Readonly<Record<string, MediaCode>> = {
  "Box - Front": "c",
  "Screenshot - Gameplay": "s",
  "Clear Logo": "l",
  "Box - Back": "b",
  "Box - Spine": "p",
  "Box - 3D": "d",
  "Fanart - Background": "f",
};


export const STORED_TYPES: ReadonlySet<string> = new Set<string>(Object.keys(MEDIA_TYPES));

/**
 * LaunchBox region names mapped to the short token a DAT uses.
 *
 * A name that is not here is still a usable image; it simply cannot claim a region match.
 */
const REGION_TOKENS: Readonly<Record<string, string>> = {
  "north america": "usa",
  "united states": "usa",
  "united kingdom": "uk",
  "great britain": "uk",
  "the netherlands": "netherlands",
  worldwide: "world",
  "south america": "",
  oceania: "australia",
};

/**
 * XML entity references, which the document uses and a hand-written scanner must resolve.
 *
 * Skipping this is silent and platform-wide, not cosmetic: `Nintendo Game & Watch` is written
 * `Nintendo Game &amp; Watch`, so a scan that leaves the reference alone routes all 338
 * Game & Watch games to no platform at all and reports a clean zero for a console that exists.
 * An XML parser does this for free, which is exactly why a hand-written scanner has to say so.
 */
const ENTITY = /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;

/** Resolve the entity references in a value, as an XML parser would. */
export function unescapeXml(text: string): string {
  if (text.indexOf("&") < 0) return text;
  return text.replace(ENTITY, (whole, decimal, hex, named) => {
    if (decimal !== undefined) return String.fromCodePoint(Number.parseInt(decimal, 10));
    if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
    switch (named) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      default: return whole;
    }
  });
}

/** A LaunchBox region name as the token a DAT would use, or "". */
export function regionKey(label: string | null | undefined): string {
  const cleaned = (label ?? "").trim().toLowerCase();
  if (cleaned === "") return "";
  const mapped = REGION_TOKENS[cleaned];
  return mapped === undefined ? cleaned : mapped;
}

/** The first four-digit year among the candidates, or 0. */
export function yearOf(...candidates: Array<string | undefined>): number {
  for (const value of candidates) {
    const match = /(\d{4})/.exec(value ?? "");
    if (match) return Number.parseInt(match[1]!, 10);
  }
  return 0;
}

/** Separators LaunchBox uses inside a single `<Genres>` element. */
export function splitGenres(value: string): string[] {
  return value.split(/\s*[;,]\s*/).filter((genre) => genre !== "");
}

// ---------------------------------------------------------------------------------------------
// The scanner
// ---------------------------------------------------------------------------------------------

/** One `<Game>`, with only the kept fields that were present and non-empty. */
export type GameFields = Record<string, string>;

/** One `<GameImage>` for a type this plugin stores. */
export interface ImageRecord {
  databaseId: string;
  type: string;
  region: string;
  filename: string;
}

export interface ScannerHooks {
  /** LaunchBox platform name to the slug that stores its rows. */
  platforms: Readonly<Record<string, string>>;
  onGame(slug: string, fields: GameFields): void;
  onImage(image: ImageRecord): void;
  /** When set, each `<GameAlternateName>` is parsed and handed over (ADR-0036). */
  onAlternateName?(row: AlternateNameRow): void;
}

/** One `<GameAlternateName>`: another title LaunchBox knows a game by, and where. */
export interface AlternateNameRow {
  databaseId: string;
  name: string;
  region: string;
}

/**
 * The kept game fields **in the order the document writes them**, measured over all 190,845 games
 * of the 2026-11-19 file. Searching in this order lets each search start where the last field
 * ended, so a block is read about once rather than once per field. The order is a speed-up, not an
 * assumption: a field found out of order is still found (see {@link fieldOf}).
 */
const GAME_ORDER: readonly string[] = [
  "Name", "ReleaseDate", "ReleaseYear", "Overview", "MaxPlayers", "ReleaseType", "Cooperative",
  "DatabaseID", "CommunityRating", "ESRB", "Genres", "Developer", "Publisher",
];
const GAME_TAGS: readonly string[] = GAME_ORDER.map((key) => `<${key}>`);
const IMAGE_TAGS: readonly string[] = IMAGE_FIELDS.map((key) => `<${key}>`);
/** `<Game` less one character: the most of an opening tag a chunk boundary can split. */
const TAG_TAIL = 4;

/**
 * XML's end-of-line rule for a whole chunk at once: CRLF becomes LF.
 *
 * One native call per chunk instead of a check per value. `replaceAll` is ES2021; the fallback is
 * for an engine without it, and still a constant number of calls.
 */
function normaliseNewlines(text: string): string {
  if (text.indexOf("\r") < 0) return text;
  const native = (text as { replaceAll?: (from: string, to: string) => string }).replaceAll;
  return native !== undefined ? native.call(text, "\r\n", "\n") : text.split("\r\n").join("\n");
}

/**
 * A single forward pass over `Metadata.xml`, extracting games and the images this plugin
 * stores.
 *
 * **Counted in calls, because in the guest that is what costs.** Profiled in QuickJS: every string
 * method call costs about a quarter of a microsecond whatever it does, while the characters an
 * `indexOf` steps over inside one call are close to free. The first version handled every line
 * — slice it, trim it, find its tag, decide it was not wanted, normalise its line ending — so a
 * game cost a few hundred calls, and the live pass spent 8.5 s scanning each 4 MiB chunk, about
 * seven of its ten minutes. This one makes a fixed, small number per game:
 *
 *   * CRLF is normalised once per chunk, not once per value;
 *   * each `<Game>…</Game>` is found with two `indexOf` calls and sliced out once;
 *   * `Platform` is read first, and a game on a platform nobody stores costs nothing more;
 *   * each kept field is then one `indexOf` for its tag and, when present, one for its end, each
 *     search starting where the previous field ended (see {@link GAME_ORDER});
 *   * entity references are resolved only in a block that contains an `&` at all.
 *
 * What an XML parser did for free is still done: entity references resolved, a self-closing
 * `<Genres />` present and empty, a body that spans lines keeping its blank lines and its
 * continuation lines' indentation, and a body ending where its end tag begins (a literal `<` in
 * text would have to be escaped, so the first `<` after an opening tag is always an end tag).
 * The document writes each field once per game; were one repeated, the first would be kept.
 *
 * Only the block in hand is ever a separate string, and an incomplete block at the end of a
 * chunk is carried into the next one. A real XML parser would need the whole document
 * resident, which it can never be.
 */
export class MetadataScanner {
  private carry = "";
  private games = 0;
  private images = 0;
  /** Images seen before any `<Game>` — always zero if the document keeps its order. A non-zero
   *  count means images were skipped. */
  private imagesBeforeGames = 0;
  private sawGame = false;
  /** Set once `<GameAlternateName>` is reached — the end of the games region. */
  reachedAlternateNames = false;
  /** The push in which the first `<GameAlternateName>` was seen: where that region can be re-read from. */
  alternatePush: number | null = null;
  /** Set once `<GameImage>` is reached — the end of the alternate names. */
  reachedImages = false;
  /** The push in which the first `<GameImage>` was seen: where the image pass starts. */
  imagesPush: number | null = null;
  /** How many times {@link pushText} has been called, less one: the push being scanned. */
  private push = -1;
  /**
   * The push in which the game being handed to `onGame` began. A resumable reader maps it back to
   * the chunk to re-read from: a block can span any number of small chunks.
   */
  blockPush = 0;
  /** The push in which the carried, unfinished text began: where nothing unread is earlier. */
  carryPush = 0;

  private readonly hooks: ScannerHooks;

  constructor(hooks: ScannerHooks) {
    this.hooks = hooks;
  }

  /** Feed decoded text, split anywhere: inside a tag, a value, a line or a CRLF pair. */
  pushText(text: string): void {
    this.push += 1;
    const carried = this.carry.length;
    const carriedFrom = carried === 0 ? this.push : this.carryPush;
    let buffer = carried === 0 ? text : this.carry + text;
    this.carry = "";
    // A CR at the very end may be half of a CRLF pair whose LF is in the next chunk.
    let heldCr = "";
    if (buffer.charCodeAt(buffer.length - 1) === 13) {
      heldCr = "\r";
      buffer = buffer.slice(0, -1);
    }
    buffer = normaliseNewlines(buffer);
    let pos = 0;
    for (;;) {
      const open = buffer.indexOf("<Game", pos);
      if (open < 0) {
        // Keep what could be the front of a tag the boundary split, and nothing already read.
        this.keep(buffer, Math.max(pos, buffer.length - TAG_TAIL), heldCr, carried, carriedFrom);
        return;
      }
      const gt = buffer.indexOf(">", open + 5);
      if (gt < 0) {
        this.keep(buffer, open, heldCr, carried, carriedFrom);
        return;
      }
      if (gt === open + 5) {
        const close = buffer.indexOf("</Game>", gt);
        if (close < 0) {
          this.keep(buffer, open, heldCr, carried, carriedFrom);
          return;
        }
        this.sawGame = true;
        // Normalising CRLF only shortens the text, so a block that starts inside the carried text
        // in the normalised buffer started inside it in the original too.
        this.blockPush = open < carried ? carriedFrom : this.push;
        this.game(buffer.slice(gt + 1, close));
        pos = close + 7;
        continue;
      }
      const tag = buffer.slice(open + 1, gt);
      if (tag === "GameImage") {
        if (!this.reachedImages) this.imagesPush = open < carried ? carriedFrom : this.push;
        this.reachedImages = true;
        const close = buffer.indexOf("</GameImage>", gt);
        if (close < 0) {
          this.keep(buffer, open, heldCr, carried, carriedFrom);
          return;
        }
        if (!this.sawGame) this.imagesBeforeGames += 1;
        this.image(buffer.slice(gt + 1, close));
        pos = close + 12;
        continue;
      }
      // The games region is over: games, then alternate names, then images. Recorded as the
      // scan reaches it, so a chunk boundary inside the tag cannot hide it.
      if (tag === "GameAlternateName") {
        if (!this.reachedAlternateNames) this.alternatePush = open < carried ? carriedFrom : this.push;
        this.reachedAlternateNames = true;
        if (this.hooks.onAlternateName !== undefined) {
          const close = buffer.indexOf("</GameAlternateName>", gt);
          if (close < 0) {
            this.keep(buffer, open, heldCr, carried, carriedFrom);
            return;
          }
          this.alternate(buffer.slice(gt + 1, close));
          pos = close + 20;
          continue;
        }
      }
      pos = gt + 1;
    }
  }

  /** Carry `buffer` from `from` into the next push, remembering which push that text began in. */
  private keep(buffer: string, from: number, heldCr: string, carried: number, carriedFrom: number): void {
    this.carry = buffer.slice(from) + heldCr;
    this.carryPush = from < carried ? carriedFrom : this.push;
  }

  /** The end of the input. An incomplete block is dropped, as a truncated element would be. */
  end(): void {
    this.carry = "";
  }

  get counts(): { games: number; images: number; imagesBeforeGames: number } {
    return { games: this.games, images: this.images, imagesBeforeGames: this.imagesBeforeGames };
  }

  private game(block: string): void {
    const entities = block.indexOf("&") >= 0;
    const platform = fieldOf(block, "<Platform>", 0, entities);
    if (platform === undefined) return;
    const slug = this.hooks.platforms[platform];
    if (slug === undefined) return;
    const record: GameFields = Object.create(null);
    fieldEnd = 0;
    for (let index = 0; index < GAME_TAGS.length; index += 1) {
      const value = fieldOf(block, GAME_TAGS[index]!, fieldEnd, entities);
      if (value !== undefined) record[GAME_ORDER[index]!] = value;
    }
    if (record.Name === undefined) return;
    record.Platform = platform;
    this.games += 1;
    this.hooks.onGame(slug, record);
  }

  private alternate(block: string): void {
    const entities = block.indexOf("&") >= 0;
    fieldEnd = 0;
    const name = fieldOf(block, "<AlternateName>", 0, entities);
    const databaseId = fieldOf(block, "<DatabaseID>", fieldEnd, entities);
    const region = fieldOf(block, "<Region>", fieldEnd, entities) ?? "";
    if (name === undefined || databaseId === undefined) return;
    this.hooks.onAlternateName?.({ databaseId, name, region });
  }

  private image(block: string): void {
    const entities = block.indexOf("&") >= 0;
    const record: Record<string, string> = Object.create(null);
    fieldEnd = 0;
    for (let index = 0; index < IMAGE_TAGS.length; index += 1) {
      const value = fieldOf(block, IMAGE_TAGS[index]!, fieldEnd, entities);
      if (value !== undefined) record[IMAGE_FIELDS[index]!] = value;
    }
    const type = record.Type ?? "";
    const filename = record.FileName ?? "";
    const databaseId = record.DatabaseID ?? "";
    if (!STORED_TYPES.has(type) || filename === "" || databaseId === "") return;
    this.images += 1;
    this.hooks.onImage({ databaseId, type, region: regionKey(record.Region), filename });
  }
}

/** Where the last field {@link fieldOf} found in order ended: the next search starts there. */
let fieldEnd = 0;

/**
 * One element's text inside a block, as an XML parser would hand it over, or undefined when it
 * is absent, self-closing or blank. The block's line endings are already normalised.
 *
 * Searched from `from` first, which is where the previous field ended. Not found there, it is
 * looked for *before* `from` with `lastIndexOf`, so a field the document wrote out of order is
 * still read and only an absent field costs a full pass over the block. A field found in order
 * moves {@link fieldEnd} on; one found out of order leaves it where it was.
 */
function fieldOf(block: string, tag: string, from: number, entities: boolean): string | undefined {
  let open = block.indexOf(tag, from);
  const inOrder = open >= 0;
  if (!inOrder) {
    open = from > 0 ? block.lastIndexOf(tag, from) : -1;
    if (open < 0) return undefined;
  }
  const start = open + tag.length;
  const end = block.indexOf("<", start);
  const stop = end < 0 ? block.length : end;
  if (inOrder) fieldEnd = stop;
  let value = block.slice(start, stop);
  if (entities) value = unescapeXml(value);
  value = value.trim();
  return value === "" ? undefined : value;
}

/**
 * Scan a document already in memory. Used by tests and by a pre-extracted file; the ingest
 * uses {@link MetadataScanner} directly so nothing has to be resident.
 */
export function scanMetadata(text: string, hooks: ScannerHooks): MetadataScanner {
  const scanner = new MetadataScanner(hooks);
  scanner.pushText(text);
  scanner.end();
  return scanner;
}

// ---------------------------------------------------------------------------------------------
// Matching a catalogue title
// ---------------------------------------------------------------------------------------------

/** An own property of a parsed JSON object, so a title called `constructor` is not a function. */
function own<V>(map: Record<string, V>, key: string): V | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function sameTitle(names: readonly string[], candidates: readonly number[]): number | null {
  // More than one distinct bare key means a forgiving form merged two different games.
  // Returning either would put one game's description on another, which is worse than an
  // empty answer — and a refusal here is final: trying a coarser tier next would just find
  // the same collision under another name and pick one of them anyway.
  const distinct = new Set(candidates.map((position) => names[position]));
  return distinct.size > 1 ? null : candidates[0] ?? null;
}

/**
 * A platform's LaunchBox names keyed for lookup: each entry's four tier keys (`titleForms`), and its
 * bare key, which {@link sameTitle} compares.
 */
export interface TitleIndex {
  names: string[];
  bare: Record<string, number>;
  loose: Record<string, number[]>;
  squashed: Record<string, number[]>;
  token: Record<string, number[]>;
}

/**
 * The position of the entry a catalogue title resolves to, by every tier in order, or null.
 *
 * Each forgiving tier refuses when its key has more than one owner, and once it refuses the search
 * stops rather than falling through: a coarser form would find the same collision under another
 * name and pick one of them anyway.
 */
export function locate(index: TitleIndex, name: string): number | null {
  const found = locateBare(index, bareTitle(name));
  if (found !== null) return found;
  // A title with a dot that is not an extension is asked again up to its last dot, as titles were
  // keyed before `withoutExtension`; `test/same-output.test.ts` holds it to the reference.
  const dot = name.lastIndexOf(".");
  return dot > 0 && withoutExtension(name) === name ? locateBare(index, bareTitle(name.slice(0, dot))) : null;
}

/**
 * {@link titleForms}' tiers in order, each key worked out only when the tier before it missed.
 *
 * Most titles a publish asks about resolve on the bare key or on none, so building all four keys up
 * front (as `titleForms` does, for the index) spent three regex passes and a sort per title for
 * nothing. The keys are the same ones: `titleForms` derives each from the bare key with these
 * functions.
 */
function locateBare(index: TitleIndex, bare: string): number | null {
  const exact = own(index.bare, bare);
  if (exact !== undefined) return exact;
  let candidates = own(index.loose, looseOfBare(bare));
  if (candidates === undefined) candidates = own(index.squashed, squashedOfBare(bare));
  if (candidates === undefined) candidates = own(index.token, tokenOfBare(bare).join(" "));
  return candidates === undefined ? null : sameTitle(index.names, candidates);
}

/** The four tier keys of every entry, keyed for lookup. Last bare key wins, as it always has. Exported for tests. */
export function indexEntries(forms: readonly TitleForms[]): TitleIndex {
  const index: TitleIndex = {
    names: forms.map((form) => form.bare),
    bare: Object.create(null) as Record<string, number>,
    loose: Object.create(null) as Record<string, number[]>,
    squashed: Object.create(null) as Record<string, number[]>,
    token: Object.create(null) as Record<string, number[]>,
  };
  forms.forEach((form, position) => {
    index.bare[form.bare] = position;
    push(index.loose, form.loose, position);
    push(index.squashed, form.squashed, position);
    push(index.token, form.token, position);
  });
  return index;
}

function push(map: Record<string, number[]>, key: string, position: number): void {
  const list = map[key];
  if (list === undefined) map[key] = [position];
  else list.push(position);
}
