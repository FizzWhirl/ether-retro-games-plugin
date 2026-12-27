// Matching a platform's games to libretro-thumbnails' box art, for the catalogue build (ADR-0081).
//
// Ported from `providers/artwork.py`. One request per platform returns every filename that platform
// has, so artwork is a **string match rather than a search**. What an install does with the match is
// `src/sources/artwork.ts`.
//
// Measured on the live Game Boy set: 1,647 boxarts against 2,340 catalogue items, **58%**
// matched by title, and most of the remainder is genuinely absent (prototypes, pirate
// multicarts, titles No-Intro renamed).
//
// ## Who reads the listing (ADR-0081)
//
// **The catalogue build, not an install.** The build (`scripts/catalogue-build.ts`) asks GitHub for
// each platform's listing, matches every game against it here, and writes each game's box-art file
// name into the platform's metadata file (`GameMetadata.art`). An install reads that name and makes
// the URL (`coverUrlOf`); it never fetches a listing and keeps no cover map.
//
// ## Where the tiers come from
//
// Our records carry a bare title plus a region derived from the dump's `Country`, where RomM
// matches on a ROM's file name — so the qualifier is re-attached and the region *set* is
// compared rather than the exact string. Four tiers, each for a case the one before it misses:
//
// 1. the name as given, and as libretro scrubs it;
// 2. the same base title, with a region preference among variants;
// 3. the loose form, which merges `Alien³` and `Alien 3` — **refused** when it spans more
//    than one title, because it is forgiving enough to merge two different games;
// 4. the same words in another order, because No-Intro files `007 - GoldenEye (USA)` where
//    libretro files the box as `GoldenEye 007 (USA)`.

import { LANGUAGE_TOKENS, bareTitle, looseOfBare, parentheticals, regionsIn, tokenOfBare, withoutExtension } from "../src/sources/titles.ts";
import { ART_REF, artUrl, repoFor, systemFor } from "../src/sources/artwork.ts";

/** Where the per-platform listing is asked for. */
export const LISTING_API_ROOT = "https://api.github.com/repos/libretro-thumbnails";
const IMAGE = /\.(?:png|jpg|jpeg|webp)$/i;
/** Characters libretro replaces when it stores a name. */
const UNSAFE_CHARS = /[&*/:`<>?\\|"]/g;
/** A hash tail this plugin invented for a duplicate dump; never part of a name upstream. */
const HASH_TAIL = /\s*\[[0-9a-f]{6,}\]\s*$/i;

/** The GitHub API call answering one system's `Named_Boxarts` file list. */
export function listingUrl(system: string): string {
  return `${LISTING_API_ROOT}/${repoFor(system)}/git/trees/${ART_REF}:Named_Boxarts`;
}

/**
 * Every image filename in a GitHub tree answer, in tree order.
 *
 * Throws on a body that is not a tree, so a misdirected answer is a failure rather than an empty
 * listing. `truncated` is passed on: GitHub cuts a tree at 100,000 entries or 7 MB, far above the
 * largest measured (13,896 entries, 4.27 MB).
 */
export function parseTree(text: string): { files: string[]; truncated: boolean } {
  const parsed = JSON.parse(text) as { tree?: unknown; truncated?: unknown };
  if (parsed === null || !Array.isArray(parsed.tree)) throw new Error("answered something that is not a tree");
  const files: string[] = [];
  for (const entry of parsed.tree as unknown[]) {
    if (entry === null || typeof entry !== "object") continue;
    const { path, type } = entry as { path?: unknown; type?: unknown };
    if (type !== "blob" || typeof path !== "string" || !IMAGE.test(path)) continue;
    files.push(path);
  }
  return { files, truncated: parsed.truncated === true };
}

/** A name as libretro would have stored it. */
export function scrub(name: string): string {
  return name.replace(UNSAFE_CHARS, "_");
}

/** Every region token a name carries, normalised for comparison. */
function regionsOf(name: string): Set<string> {
  const stem = HASH_TAIL.test(name) ? name.replace(HASH_TAIL, "") : withoutExtension(name);
  return new Set(regionsIn(stem).map((token) => token.toLowerCase()));
}

/** A title without its extension or hash tail, for the exact tier. */
function stemOf(name: string): string {
  return withoutExtension(name.replace(HASH_TAIL, ""));
}

/**
 * Resolves a catalogue title to one filename in a platform's listing.
 *
 * Built once per platform listing so a page of results is not a scan of every filename each
 * time.
 */
export class Matcher {
  private readonly exact = new Map<string, string>();
  private readonly byBare = new Map<string, string[]>();
  private readonly byLoose = new Map<string, string[]>();
  private readonly byTokens = new Map<string, string[]>();
  private readonly byStripped = new Map<string, string[]>();
  /**
   * Each filename's bare key (`bareTitle(withoutLanguages(filename))`), which the forgiving tiers
   * compare their candidates by. Worked out once here rather than again for every candidate of
   * every title that reaches those tiers.
   */
  private readonly bareOf = new Map<string, string>();
  private readonly count: number;

  constructor(filenames: readonly string[]) {
    for (const filename of filenames) {
      const stem = stemOf(filename).toLowerCase();
      if (!this.exact.has(stem)) this.exact.set(stem, filename);
      // One `bareTitle` per filename, not one per tier: the loose and token keys are both derived
      // from it (`looseTitle` and `tokenTitle` are exactly that), and it is the costly step.
      const bare = bareTitle(withoutLanguages(filename));
      this.bareOf.set(filename, bare);
      push(this.byBare, bare, filename);
      push(this.byLoose, looseOfBare(bare), filename);
      push(this.byTokens, tokenOfBare(bare).join(" "), filename);
      push(this.byStripped, strippedTitle(filename), filename);
    }
    this.count = filenames.length;
  }

  get size(): number {
    return this.count;
  }

  /**
   * The best filename for a title, or null when nothing agrees.
   *
   * Preference order: the name as given, then the name as libretro would have scrubbed it,
   * then the same base title, and within that a candidate sharing a region token. A base
   * title that matches but shares no region is still used when it is the only candidate —
   * that is the difference between a European release borrowing the American box and showing
   * none.
   */
  match(name: string): string | null {
    const stem = stemOf(name);
    const hit = this.exact.get(stem.toLowerCase());
    if (hit !== undefined) return hit;
    const scrubbed = scrub(stem);
    if (scrubbed !== stem) {
      const scrubbedHit = this.exact.get(scrubbed.toLowerCase());
      if (scrubbedHit !== undefined) return scrubbedHit;
    }

    // Keyed without a language list, on both sides (`withoutLanguages`). One `bareTitle` serves all
    // three tiers, as in the constructor.
    const key = bareTitle(withoutLanguages(name));
    const bare = this.byBare.get(key);
    if (bare !== undefined && bare.length > 0) return this.pick(bare, name);

    const loose = this.byLoose.get(looseOfBare(key));
    if (loose !== undefined && loose.length > 0) {
      // The loose form is forgiving enough to merge different titles, so it is only trusted
      // when every candidate is a variant of the same one. The refusal is final: a coarser
      // key would meet the same collision.
      if (!this.oneTitle(loose)) return null;
      return this.pick(loose, name);
    }

    const tokens = this.byTokens.get(tokenOfBare(key).join(" "));
    if (tokens !== undefined && tokens.length > 0) {
      if (!this.oneTitle(tokens)) return null;
      return this.pick(tokens, name);
    }

    // **Every tag stripped, on both sides.** `bareTitle` drops region and revision groups but keeps
    // the rest, so `Adventures of Lolo (Europe)` never met `… (Europe) (SGB Enhanced)`, nor a TOSEC
    // `Abracadabra! (1983)(TG Software)(US)`, nor `Andre Agassi Tennis (prototype)` its `(USA) (Beta)`.
    // Measured 2026-11-22 over 24,196 games sampled from every platform: 12,312 had no cover, the
    // three tiers above found none of them, and 2,248 had exactly one title here (62 more matched
    // several different titles, which is refused). Last, because it is the coarsest key.
    const stripped = strippedTitle(name);
    const loosest = stripped === "" ? undefined : this.byStripped.get(stripped);
    if (loosest === undefined || loosest.length === 0) return null;
    if (new Set(loosest.map(titleHead)).size !== 1) return null;
    // **Not across publishers.** On computer platforms one short title is several games (`Breakout`
    // by J.K. Greye and by CDS on the ZX81): a candidate naming a different publisher is refused.
    const publisher = publisherOf(name);
    const agreeing = publisher === null ? loosest : loosest.filter((candidate) => {
      const theirs = publisherOf(candidate);
      return theirs === null || theirs === publisher;
    });
    if (agreeing.length === 0) return null;
    return this.pickPlainest(agreeing, name);
  }

  /** {@link pick}, preferring the variant with the fewest tags: the retail box over a hack's or a demo's. */
  private pickPlainest(candidates: readonly string[], name: string): string | null {
    if (candidates.length === 1) return candidates[0] ?? null;
    const wanted = regionsOf(name);
    const sharing = wanted.size === 0 ? [] : candidates.filter((candidate) => [...regionsOf(candidate)].some((region) => wanted.has(region)));
    const pool = sharing.length > 0 ? sharing : candidates;
    return [...pool].sort((a, b) => tagCount(a) - tagCount(b) || (a < b ? -1 : a > b ? 1 : 0))[0] ?? null;
  }

  /** Whether every candidate has one bare key: variants of a single title, not two titles merged. */
  private oneTitle(candidates: readonly string[]): boolean {
    const first = this.bareOf.get(candidates[0]!);
    for (let at = 1; at < candidates.length; at += 1) {
      if (this.bareOf.get(candidates[at]!) !== first) return false;
    }
    return true;
  }

  /** The best of several variants of one title. */
  private pick(candidates: readonly string[], name: string): string | null {
    if (candidates.length === 1) return candidates[0] ?? null;
    const wanted = regionsOf(name);
    if (wanted.size > 0) {
      for (const candidate of candidates) {
        const regions = regionsOf(candidate);
        for (const region of wanted) {
          if (regions.has(region)) return candidate;
        }
      }
    }
    // Deterministic rather than arbitrary: a stable pick keeps the same art across
    // re-ingests, which matters more than which variant it is.
    return [...candidates].sort()[0] ?? null;
  }
}

/**
 * A name without its language lists: `Bermuda Triangle (Europe) (En,Fr,De,Es,It)` as `Bermuda Triangle
 * (Europe)`.
 *
 * `bareTitle` drops region and revision groups but keeps a language list, so a multilingual libretro
 * file never met a catalogue title that has none. Measured on the v0.3.17 preview: 295 of 478 DS
 * games, 159 of 275 GBA and 91 of 440 PS2 in a 1,000-game sample had no cover only for this. A group
 * counts as a language list only when every token is a known code (`LANGUAGE_TOKENS`), so `(UK)`,
 * `(Europe, USA)` and `(Rev 1)` stay.
 */
export function withoutLanguages(name: string): string {
  if (name.indexOf("(") < 0) return name;
  let out = name;
  for (const group of parentheticals(name)) {
    const tokens = group.split(",").map((raw) => raw.trim());
    if (tokens.length > 0 && tokens.every((token) => LANGUAGE_TOKENS.has(token))) out = out.replace(`(${group})`, "");
  }
  return out === name ? name : out.replace(/\s+/g, " ").replace(/\s+\./, ".").trim();
}

/** A name with every `(…)` and `[…]` group removed, lower-cased, punctuation folded to spaces. */
export function strippedTitle(name: string): string {
  // An English article at either end is dropped: No-Intro writes `Blobbers, The` where a catalogue
  // writes `The Blobbers` (measured: about one in ten of the near names this tier still missed).
  return stemOf(name)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/ the$/, "");
}

/** The text before a name's first tag, folded the same way: two candidates with one head are one title. */
function titleHead(name: string): string {
  return stemOf(name).split(/[([]/)[0]!.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/^the /, "").replace(/ the$/, "");
}

/**
 * The publisher a name carries, folded, or null: TOSEC's `(1983)(TG Software)` after a year, or a
 * libretro name's lone `(Imagineer)` / `(CDS Micro Systems)` group that is not a region, language,
 * version, disk or status tag.
 */
function publisherOf(name: string): string | null {
  const stem = stemOf(name);
  const tosec = /\((?:19|20)[0-9x]{2}(?:-[0-9x]{2}){0,2}\)\(([^)]+)\)/i.exec(stem);
  const fold = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (tosec !== null) return tosec[1]!.trim() === "-" ? null : fold(tosec[1]!);
  for (const group of stem.match(/\(([^)]+)\)/g) ?? []) {
    const inner = group.slice(1, -1).trim();
    const tokens = inner.split(",").map((token) => token.trim()).filter((token) => token !== "");
    if (regionsOf(group).size > 0 || (tokens.length > 0 && tokens.every((token) => LANGUAGE_TOKENS.has(token)))) continue;
    if (/^(?:disk|disc|side|tape|part|vol|v\d|rev|beta|proto|prototype|demo|sample|alt|unl|pirate|hack|ntsc|pal|aftermarket|[0-9])/i.test(inner)) continue;
    if (/^[A-Z][\w&.' -]+$/.test(inner) && inner.split(" ").length <= 4) return fold(inner);
  }
  return null;
}

function tagCount(name: string): number {
  return (stemOf(name).match(/\([^)]*\)|\[[^\]]*\]/g) ?? []).length;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const rows = map.get(key);
  if (rows === undefined) map.set(key, [value]);
  else rows.push(value);
}

/** One resolved piece of artwork. */
export interface Artwork {
  system: string;
  filename: string;
  url: string;
  source: "libretro";
  region: string;
  matchedAt: number;
}

/**
 * Resolve a title to artwork for a platform, or null when nothing matches.
 *
 * Returns the **URL**, not the bytes: the client loads the image itself.
 */
export function resolveArtwork(
  platformSlug: string,
  title: string,
  matcher: Matcher,
  options: { now?: number; fileName?: string } = {},
): Artwork | null {
  const system = systemFor(platformSlug);
  if (system === null) return null;
  // **The file name first, then the title.** The file name is the dump's own No-Intro or Redump
  // name, which is what libretro names its boxes after; a catalogue title from another source
  // ("Advance Wars (USA, rev. 1)", "Raven Project, The (Europe)") often is not. Measured over five
  // platforms: +2,579 covers (74% -> 79%), and where the two disagree the file name is the more
  // exact box (a Japanese game's own cover, a Rev 1's, a beta's).
  const filename = (options.fileName ? matcher.match(options.fileName) : null) ?? matcher.match(title);
  if (filename === null) return null;
  const [region = ""] = [...regionsOf(filename)];
  return {
    system,
    filename,
    url: artUrl(system, filename),
    source: "libretro",
    region,
    matchedAt: options.now ?? Math.floor(Date.now() / 1000),
  };
}

/**
 * A game's file name, the key the build matches its cover by: `fsName` when the caller has one (the
 * RomM API's `Game`), else the one part's ROM name, else the title, the same rule `index-catalogue.ts`
 * names a game's file by.
 */
export function coverKey(game: { title: string; fsName?: string; parts?: ReadonlyArray<{ rom: string }> }): string {
  if (game.fsName) return game.fsName;
  if (game.parts?.length === 1 && game.parts[0]?.rom) return game.parts[0].rom;
  return game.title;
}

/**
 * The box-art file name the build matched for one game against its platform's listing, or null when
 * the listing has none for it. The build's half of covers: `coverUrlOf` is the install's.
 */
export function boxArtFor(platformSlug: string, game: { title: string; fsName?: string; parts?: ReadonlyArray<{ rom: string }> }, matcher: Matcher): string | null {
  const key = coverKey(game);
  return resolveArtwork(platformSlug, game.title, matcher, key !== game.title ? { fileName: key } : {})?.filename ?? null;
}

