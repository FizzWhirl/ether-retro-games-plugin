// The collection index: archive.org's No-Intro and Redump sets, addressed by name.
//
// **Why this exists, measured rather than assumed.** A set is indexed under *its own*
// name — "Sega - Master System - Mark III No-Intro 2024-03-08" — not the names of the
// thousand games inside it. So searching for "20 em 1" cannot find the set that holds
// it, and no amount of query tuning changes that: the game title is not in the set's
// indexed metadata at all. Searching and indexing are therefore not alternatives; a
// set member is unreachable by search *by construction*.
//
// What makes it cheap is that a set names its per-game archives after the games. So the
// index is built from `/metadata` alone — no downloads — and a lookup is name-based.
// The archive itself is then verified by CRC32 and size before anything is served, so a
// name collision costs a download, never a wrong file.
//
// **Format coverage is the limit, and it varies wildly per platform.** Measured across
// the sets that describe five platforms:
//
//   platform         zip      7z    rar
//   Super Nintendo  13,533     94  3,988
//   NES             13,482      2  8,507
//   Nintendo 64      1,869      7  1,038
//   Mega Drive          12  2,801  2,577
//   Game Boy             4  1,892      5
//
// Until Ether v0.3.12 `archive.open` read ZIP and nothing else, so the index was worth
// building for the ZIP-majority platforms and dropped a quarter of a real set. v0.3.12 adds
// 7z and RAR (#502) by signature, so all three are indexed now. That is recorded rather than
// worked around: indexing 1,892 `.7z` files
// we cannot open would be a table of things that do not work.

import type { Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { utf8Decode } from "../sources/bytes.ts";
import { BlobStore } from "../sources/blob.ts";
import { inspectable, servable } from "./archiveorg.ts";
import { RememberedParse, RememberedUpTo, latelyMany } from "../remembered.ts";
import { parseQualifiers } from "../sources/titles.ts";
// @marketplace import { nameRegions } from "../sources/titles.ts";
import { DAT_PACKS, PACK_PLATFORMS, inPack, memberBase, packZipMember, softwareListArchive, type PackMember } from "./packs.ts";
// @full-only
import { SOFTWARE_LIBRARY } from "../sources/software-library.ts";
// @end-full
import { releaseKind, type ReleaseKind } from "../sources/release-kinds.ts";
import { isXiso, xisoStem } from "../sources/xiso.ts";
import { TOSEC_ISO_FOLDERS } from "../sources/rroms.ts";
import { bySlug } from "../sources/pinned.ts";
// @full-only
import { isRomhackingName } from "../sources/romhacking.ts";
// @end-full

/** Whether a platform's catalogue files are ZIPs an item holds as they are: its source is an item's file list. */
export function zipGames(slug: string): boolean {
  return bySlug(slug)?.format === "files";
}

/** One archive in a set, as the index remembers it. */
export interface SetArchive {
  /** The archive.org item that holds it. */
  identifier: string;
  /** The file's name inside that item, which is how the download URL is built. */
  name: string;
  size: number;
  /** A comparison key derived from the name, so a lookup is one map hit. */
  key: string;
  /**
   * The title alone (`looseKey`), when it differs from `key`. The archive is also filed in this key's
   * bucket, so a name whose tags another convention writes differently is still found.
   */
  loose?: string;
  /**
   * The set's build date, newest first, so the freshest copy is preferred.
   *
   * A set is republished when its authority re-dumps a game or corrects a hash, so the
   * same title can exist in a 2024 pack and a 2026 one. Serving the older archive is not
   * a verification failure — the digest still decides — but it is the wrong build to
   * prefer, and an old pack is exactly where a superseded dump lingers.
   */
  published: string;
}

/** What a built index holds for one platform. */
export interface CollectionIndex {
  platformSlug: string;
  /** The sets it was built from, so the provenance is visible. */
  sets: string[];
  archives: SetArchive[];
  /**
   * Archives skipped because `archive.open` could not read their format.
   *
   * `other` exists so an unopenable format is *counted* rather than silently dropped.
   * Measured 2026-11-16 across three real sets (7,318 archive files): zip 5,421,
   * 7z 1,892, rar 5, and **zero** tar, gzip or tgz — so the three named formats are the
   * whole corpus today. If a set ever ships `.tar`, this bucket makes it visible
   * instead of leaving the index quietly smaller than the source.
   */
  skipped: { zip: number; sevenZip: number; rar: number; other: number };
  builtAt: string;
}

export function collectionKey(platformSlug: string): string {
  return `collections:v1:${platformSlug}`;
}

/**
 * How many pieces the per-key lookup is split into.
 *
 * 16 is a compromise measured against the two things it trades: a playback request parses
 * 1/16 of the platform (~18 KB for the biggest index seen, against 289 KB whole), while a build
 * writes 16 small blobs per platform instead of one. Bigger would mean more writes per rebuild
 * for little gain; smaller would leave a lookup parsing enough to matter under CPU pressure.
 */
export const LOOKUP_BUCKETS = 16;

/**
 * A bucket's parsed entries, by the content-addressed ref it was read from, for this instance.
 *
 * **A listing reads every bucket of the platform.** Choosing which copy a game's listing names asks each
 * game's name bucket and digest bucket, so a page of 100 games opened and parsed all 32 of SNES's (5.4 MB of
 * JSON, PS2's 10 MB) on every request: measured 7–10 s a page in the guest, and a page of 500 passed Ether's
 * 30 s deadline (2026-12-10). A ref names its bytes, so a parsed bucket is never stale; a rebuilt index has
 * new refs. Kept to a budget of source bytes, oldest first out, so one platform's buckets fit and a scroll
 * through several platforms does not hold them all. **Read-only**: callers share the entries.
 *
 * **The budget holds the largest disc platform's**, whose pages ask name, image and digest buckets: 20.7 MB
 * on PlayStation (2026-12-26). At 12 MB it read about 27 of them again on every page. **And Commodore 64's name
 * and digest buckets**, 29.7 MB (2026-12-31): at 24 MB one game in five read a digest bucket again, some 4 games a
 * second in the guest. Amiga, C64, Atari ST and ZX Spectrum have more in all, but a cartridge or computer game's
 * listing asks digests first and seldom a name or a pack.
 */
const PARSED_BUCKET_BYTES = 32_000_000;
const parsedBuckets = new RememberedUpTo<unknown>(PARSED_BUCKET_BYTES);

async function parsedBucket(blobs: BlobStore, ref: string): Promise<unknown> {
  const kept = parsedBuckets.get(ref);
  if (kept !== undefined) return kept;
  const bytes = await blobs.read(ref);
  const entries: unknown = JSON.parse(utf8Decode(bytes));
  parsedBuckets.set(ref, entries, bytes.length);
  return entries;
}

/**
 * A parsed bucket's entries by one of their fields, in the bucket's order, for as long as the bucket is
 * held: a page asks each bucket about many games, and walked all of it for each. The entries are shared.
 */
const groupedBuckets = new WeakMap<readonly unknown[], Map<string, Map<string, unknown[]>>>();

function entriesOf<T>(bucket: readonly T[], field: "key" | "loose" | "sha1", value: string, of: (entry: T) => string | undefined): readonly T[] {
  let fields = groupedBuckets.get(bucket);
  if (fields === undefined) groupedBuckets.set(bucket, (fields = new Map()));
  let groups = fields.get(field) as Map<string, T[]> | undefined;
  if (groups === undefined) {
    groups = new Map();
    for (const entry of bucket) {
      const named = of(entry);
      if (named === undefined) continue;
      const group = groups.get(named);
      if (group === undefined) groups.set(named, [entry]);
      else group.push(entry);
    }
    fields.set(field, groups);
  }
  return groups.get(value) ?? [];
}

const keyOf = (entry: { key: string } | null): string | undefined => entry?.key;
const looseOf = (archive: SetArchive | null): string | undefined => archive?.loose ?? archive?.key;
const sha1Of = (entry: DigestEntry | null): string | undefined => entry?.sha1;

/**
 * The disc images last listed whole (`allDiscImages`), by the refs of the buckets they came from, for this
 * instance: the same refs answer the same list, so a caller can keep what it makes of one. One platform's.
 */
let listedImages: { refs: string; images: readonly DiscImage[] } | null = null;

/** For tests: forget the parsed buckets this instance holds. */
export function clearParsedBuckets(): void {
  parsedBuckets.clear();
  listedImages = null;
}

/** Each platform's lookup record, by its stored text: a page reads it once for every game it holds. */
const lookupRecords = new RememberedParse(parseLookupRecord);

/** A stored lookup record, or null when it is not in the current shape. Read-only: callers share it. */
function parseLookupRecord(raw: string): LookupRecord | null {
  try {
    const record = JSON.parse(raw) as Partial<LookupRecord> | null;
    if (record === null || typeof record !== "object" || record.v !== 2 || !Array.isArray(record.refs)) return null;
    const refsOf = (refs: unknown): string[] => (Array.isArray(refs) ? refs.map((ref) => (typeof ref === "string" ? ref : "")) : []);
    return {
      v: 2,
      query: typeof record.query === "number" ? record.query : 0,
      refs: record.refs.filter((ref): ref is string => typeof ref === "string"),
      builtAt: typeof record.builtAt === "string" ? record.builtAt : "",
      partial: record.partial === true,
      archives: typeof record.archives === "number" ? record.archives : -1,
      digests: refsOf(record.digests),
      images: refsOf(record.images),
      packed: refsOf(record.packed),
      packedNames: refsOf(record.packedNames),
      without: refsOf(record.without) as BuiltWithout[],
      // @marketplace trusted: refsOf(record.trusted),
    };
  } catch {
    return null;
  }
}

function lookupRefsKey(platformSlug: string): string {
  return `collections:lookup:v1:${platformSlug}`;
}

/**
 * The keys to try for one title, in order: the plain key, then the same name with a leading
 * article moved or dropped.
 *
 * **Sets and catalogues disagree about `The`.** Measured on the Game Boy index: the record is
 * `The Addams Family (USA)` and the archive is `Addams Family, The (USA).7z`, so the keys were
 * `addams family` against `addams family the` and the item was reported as not indexed at all.
 * That is a naming convention, not a near match — the two spellings name the same game — so it is
 * matched exactly after one deterministic rewriting rather than by any similarity score.
 *
 * Bounded on purpose: a playback request has five seconds at most, and each variant is a `kv.get` plus
 * possibly a blob read.
 */
export function titleKeys(text: string): string[] {
  const plain = nameKey(text);
  if (plain === "") return [];
  const keys = [plain];
  const leading = /^(the|a|an) (.+)$/.exec(plain);
  if (leading) keys.push(`${leading[2]} ${leading[1]}`);
  const trailing = /^(.+),? (the|a|an)$/.exec(plain);
  if (trailing) keys.push(`${trailing[2]} ${trailing[1]}`);
  return [...new Set(keys)].slice(0, 3);
}

/**
 * Which of the archives matching one key to answer with: **the best-named, then the smallest**.
 *
 * **Region first.** `nameKey` drops the region tag, so `Captain Quazar (USA)`, `(Europe)`,
 * `(Japan)` and `(Korea)` all share the key `captain quazar`. Choosing among them by size alone
 * answered the USA catalogue entry with the Japan disc, because it happened to be 14 MB smaller —
 * measured on the live 3DO index, where `prepare-item` then failed with "no member … matches
 * sha1" while two USA sets were indexed. The catalogue's own names carry the region the copy must
 * have, so {@link nameScore} ranks them, exactly as {@link CollectionIndexer.find} does.
 *
 * **Size breaks ties.** A set can list the same game twice — once as a per-game archive and once
 * inside a multi-game collection — and the two cost wildly different amounts. The whole archive is
 * what has to be fetched before a compressed member can play, so a 2 KiB per-game ZIP answers
 * immediately while a 215 MB collection has to download first and can outlast the host's read
 * timeout. Measured on one 3DO game: three indexed archives at 215 MB, 177 MB and 217 MB, and
 * the collection among them was the one that failed to stream.
 *
 * Identity is unaffected: this picks *which copy to try*, and the bytes are still hashed.
 */
function best(matches: readonly SetArchive[], names: readonly string[], zipFirst = false, kind: ReleaseKind | null = null): SetArchive | null {
  // What the wanted names say is read once for every archive: a page asks this of all its games.
  const wantedKind = kind ?? releaseKind(names);
  const fits = matches.filter((archive) => (wantedKind === null || ofWantedKind(names, archive.name, wantedKind)) && !otherFormatFolder(names, archive.name));
  if (fits.length < 2) return fits[0] ?? null;
  const wanted = names.map((name) => readName(name));
  let chosen: SetArchive | null = null;
  let chosenScore = -Infinity;
  for (const archive of fits) {
    const score = scoreOf(wanted, archive.name);
    // **A game's own archive before a pack's member** at the same score (ADR-0041): a per-game set
    // is the platform's canonical copy and streams by range, where a pack member is extracted by
    // archive.org on each request. A pack never displaces a per-file set; it fills what none holds.
    // Between two packs, the newer upload: `example-pet-tosec-pack-2000`'s members are refused by
    // archive.org's extractor and read by range instead (`packs.ts`), which costs more requests, and
    // `example-pet-tosec-pack-20100101` holds the same games.
    const packOrder =
      chosen === null
        ? 0
        : Number(inPack(archive.name)) - Number(inPack(chosen.name)) ||
          (inPack(archive.name) ? byNewest(archive, chosen) : 0);
    // **For a file of a multi-file set, a ZIP before a 7z** at the same score (ADR-0059): a set's
    // files are taken out one by one, and Ether decodes a solid 7z from its start for each. Measured
    // live: 375 s and 258 s for two 98-byte cue sheets from the smaller 7z, with the disc's ZIP in the
    // same index. A lone file keeps the smaller archive, which is the quicker download.
    const zipOrder = zipFirst && chosen !== null ? Number(isZip(chosen.name)) - Number(isZip(archive.name)) : 0;
    if (
      chosen === null ||
      score > chosenScore ||
      (score === chosenScore && (packOrder < 0 || (packOrder === 0 && (zipOrder < 0 || (zipOrder === 0 && archive.size < chosen.size)))))
    ) {
      chosen = archive;
      chosenScore = score;
    }
  }
  return chosen;
}

/** A disc's sheet, which names no image format of its own. */
const DISC_SHEETS = new Set(["cue", "gdi", "ccd", "toc"]);

/**
 * A TOSEC format folder in an archive's path: `Games/[TZX]/`, `Games/[ATR] (TOSEC-v2011-08-24_CM)/`,
 * `Atari 8bit - Demos - [XEX] (TOSEC-v2010-08-15_CM)/`.
 */
const FORMAT_FOLDER = /\/(?:[^/]* - )?\[([A-Z0-9]{2,4})\](?: \([^/]*\))?\//i;

/**
 * Whether an archive sits in a TOSEC format folder of another format than the wanted file's. TOSEC
 * files one game under several (`Games/[TZX]/`, `[TAP]/`, `[Z80]/` on ZX Spectrum), each a different
 * dump, and a name match alone picked a snapshot for a tape: measured 2026-12-18 on ten one-file ZX
 * Spectrum games, the member chosen held the catalogue's CRC-32 for 3, a `[TZX]` member of the same
 * title for 8. A wanted name with no extension compares nothing, and nor does a disc's sheet: a
 * TOSEC-ISO disc's `.cue` sits in its image's folder (`Saturn/Games/[ISO]/`), so measured live on
 * 0.60.164 every Saturn TOSEC-ISO set was refused at its cue, the file a set's play reads first.
 */
export function otherFormatFolder(names: readonly string[], archive: string): boolean {
  const folder = FORMAT_FOLDER.exec(archive)?.[1]?.toLowerCase();
  if (folder === undefined) return false;
  const extensions = names
    .map((name) => /\.([a-z0-9]{2,4})$/i.exec(name)?.[1]?.toLowerCase())
    .filter((ext) => ext !== undefined && !DISC_SHEETS.has(ext));
  return extensions.length > 0 && !extensions.includes(folder);
}

export function isZip(name: string): boolean {
  return /\.zip$/i.test(name);
}

/**
 * Which bucket a lookup key belongs to.
 *
 * A cheap string hash rather than the key's first letter, because a set's names cluster — most
 * Game Boy titles start with a digit or a handful of letters — and a letter bucket would make
 * one lookup parse half the platform while the rest stayed empty.
 */
export function lookupBucket(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % LOOKUP_BUCKETS;
}

/**
 * The bracketed and parenthesised tags in a ROM name, lowercased.
 *
 * Both delimiters, because they carry different disqualifiers: `(USA)` and `(Rev 1)` are
 * parenthesised while a translation hack is bracketed — `[T-Pt by denim & spyblack v1.0]`.
 * Read back out of the raw name because `nameKey` deliberately discards them all: they are
 * noise for *matching* and the whole signal for *choosing*.
 */
export function dumpTags(name: string): string[] {
  const tags: string[] = [];
  for (const match of name.matchAll(/[([]([^)\]]*)[)\]]/g)) {
    const tag = (match[1] ?? "").trim().toLowerCase();
    if (tag !== "") tags.push(tag);
  }
  return tags;
}

/** A region marker — the tag that decides whether a copy is the right one at all. */
const REGIONS = new Set([
  "usa",
  "europe",
  "japan",
  "world",
  "korea",
  "brazil",
  "australia",
  "canada",
  "china",
  "taiwan",
  "asia",
  "germany",
  "france",
  "spain",
  "italy",
  "netherlands",
  "sweden",
  "russia",
  "uk",
  "hong kong",
  "latin america",
]);

/**
 * A tag meaning the file is not a finished release.
 *
 * A beta is a genuinely different dump from the retail game, so it can never satisfy a
 * catalogue entry for the retail one. Ranked last rather than excluded: if it is the only
 * copy indexed, verification still gets the final word.
 */
const UNFINISHED = new Set(["beta", "proto", "prototype", "sample", "demo", "pre-release", "kiosk", "unl"]);

/**
 * A tag meaning the file is a re-release or a hack rather than the cartridge dump.
 *
 * These matter because they tie with the original on region alone: measured on the SNES
 * set, `Super Metroid (Japan, USA)` tied with `(Virtual Console, Switch Online)` and with
 * a `[T-Pt]` fan translation, all at region-match, so file order decided and a re-release
 * was served. A Virtual Console copy is a differently-wrapped dump and a translation is
 * patched, so neither can satisfy a catalogue entry for the original.
 */
const DERIVED = new Set([
  "virtual console",
  "switch online",
  "classic mini",
  "wii",
  "wii u",
  "3ds",
  "aftermarket",
  "pirate",
]);

/**
 * A tag list split into single terms.
 *
 * A tag can name several terms at once — `(Japan, USA)` and `(Virtual Console, Switch
 * Online)` are both ordinary No-Intro spellings — so a comma-joined tag has to be split
 * before it can match anything. Left whole it matched nothing, which cost the scoring
 * entirely and let file order decide: `Super Metroid (Japan, USA)` came back as the
 * `(Europe)` file, and a `(Virtual Console, Switch Online)` copy kept its full score.
 */
function termsOf(tags: readonly string[]): string[] {
  return tags
    .flatMap((tag) => tag.split(","))
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/** The terms that are neither a region nor a revision, as bare words: `Time & Fun` and `Time _ Fun` agree. */
function otherTerms(terms: readonly string[]): string[] {
  return terms
    .filter((term) => !REGIONS.has(term) && !term.startsWith("rev"))
    .map((term) => term.replace(/[^0-9a-z]+/g, " ").trim())
    .filter((term) => term !== "");
}

/** The regions a tag list names. */
function regionsOf(tags: readonly string[]): string[] {
  return termsOf(tags).filter((part) => REGIONS.has(part));
}

/**
 * How well a candidate filename answers a wanted name.
 *
 * Only the tags that distinguish two otherwise identical names are scored, because
 * everything else was already stripped by `nameKey`. Region agreement is the big one: the
 * wrong region is the same game by name and a different file by digest.
 */
export function nameScore(wanted: readonly string[], named: string): number {
  return scoreOf(wanted.map((name) => readName(name)), named);
}

/** What {@link nameScore} reads of a wanted name. */
interface ReadName {
  regions: string[];
  terms: string[];
  words: ReadonlySet<string>;
  bare: string;
}

const readName = latelyMany((name: string): ReadName => {
  const tags = dumpTags(name);
  const terms = termsOf(tags);
  return { regions: regionsOf(tags), terms, words: new Set(otherTerms(terms)), bare: bareName(name) };
});

/** What {@link scoreOf} reads of a candidate. */
const readCandidate = latelyMany((named: string) => {
  // A pack member is scored by its own name: its folders carry the pack's tags (`[TOSEC]`, `[D64]`),
  // which say nothing about the dump.
  const candidate = memberBase(named);
  const tags = [...new Set(dumpTags(candidate))];
  const terms = termsOf(tags);
  return {
    candidateRegions: regionsOf(tags),
    candidateTerms: terms,
    candidateUnfinished: terms.some((tag) => UNFINISHED.has(tag)),
    // A translation hack is bracketed as `[T-Pt ...]`, so it is recognised by its prefix.
    candidateDerived: terms.some((tag) => DERIVED.has(tag) || /^t-[a-z]{2}\b/.test(tag)),
    candidateWords: otherTerms(terms),
    candidateBare: bareName(candidate),
  };
});

function scoreOf(wanted: readonly ReadName[], named: string): number {
  const { candidateRegions, candidateTerms, candidateUnfinished, candidateDerived, candidateWords, candidateBare } = readCandidate(named);
  let score = 0;

  for (const { regions: wantRegions, terms: wantTerms, words: wantWords, bare: wantBare } of wanted) {

    // A catalogue entry usually names one region; a `(World)` file satisfies any of them,
    // which is why World is a match for everything without outranking an exact region.
    if (wantRegions.length > 0) {
      if (wantRegions.some((region) => candidateRegions.includes(region))) score += 4;
      else if (candidateRegions.includes("world")) score += 3;
      else if (candidateRegions.length > 0) score -= 2;
    }

    if (!wantTerms.some((tag) => UNFINISHED.has(tag)) && candidateUnfinished) score -= 5;

    // A re-release or hack loses to the original even though the region agrees.
    if (!wantTerms.some((tag) => DERIVED.has(tag)) && candidateDerived) score -= 3;

    // A revision suffix is a real distinction: `(Rev 1)` is a different dump from the
    // original, so the one the catalogue asked for is preferred and a mismatch is not.
    const wantRevision = wantTerms.find((tag) => tag.startsWith("rev"));
    const candidateRevision = candidateTerms.find((tag) => tag.startsWith("rev"));
    if (wantRevision !== undefined && wantRevision === candidateRevision) score += 2;
    else if (wantRevision !== undefined && candidateRevision !== undefined) score -= 1;

    // **The other words in brackets tell two variants of one title apart** (measured 2026-11-26:
    // `Chicky Woggy (VTech, Arcade Time & Fun).zip` against `(VTech, Electronic Tini-Arcade)` for
    // `Chicky Woggy (Arcade Time _ Fun).mgw`). A word the catalogue names counts for a point; one it
    // does not costs a hundredth, which only breaks a tie: an entry with no tags is the variant that
    // adds the least. Regions and revisions are scored above.
    for (const word of candidateWords) score += wantWords.has(word) ? 1 : -0.01;

    // The catalogue named this exact file, tags and all.
    if (wantBare === candidateBare) score += 8;
  }

  return score;
}

/**
 * Whether a candidate can be the wanted release at all (ADR-0091): when the catalogue names a release of
 * some kind — a fan translation, a hack, a bad dump — only a copy of that same kind can be it.
 *
 * `nameKey` drops the `[T-En by …]` tag, so `3x3 Eyes - Juuma Houkan (Japan) [T-En by Atomizer_Zero
 * v1.01]` shares its key with No-Intro's untranslated `(Japan).zip`, and region agreement made that a
 * confident answer: the play offered it as a stream Ether refused and the job tried it
 * before En-ROMs, ending in 409 no_source. A plain game is left to {@link nameScore}, which ranks a
 * derived copy below the original rather than refusing it.
 *
 * `stored` is the kind the catalogue stored for the game, which outranks its name: an En-ROMs entry
 * named without any tag (`Final Fantasy IV (USA) (Rev 1) [Namingway Edition …] [n]`) is a translation,
 * and the play of such a game was offered No-Intro's untranslated `(Japan) (Rev 1).rar`. The catalogue's
 * own file name is a copy of its own kind whatever it says. A release of some kind is also refused
 * from another region: a translation of the Japan release is not the USA one's.
 */
export function ofWantedKind(wanted: readonly string[], candidate: string, stored: ReleaseKind | null = null): boolean {
  const kind = stored ?? releaseKind(wanted);
  if (kind === null) return true;
  const base = memberBase(candidate);
  // **The file's own archive**: TOSEC zips each file under its own name, so `Crack Intro Moonstone
  // (1991)(Crystal).zip` is the `.exe` of that name whatever kind its category made it (a demo, measured
  // on Amiga's packs, 2026-12-20, where nothing in the name says so).
  const own = bareName(base);
  if (wanted.some((name) => bareName(name) === own || bareName(name).replace(/\.[a-z0-9]{1,4}$/, "") === own)) return true;
  if (releaseKind([base]) !== kind) return false;
  const wantRegions = new Set(wanted.flatMap((name) => regionsOf(dumpTags(name))));
  const theirs = regionsOf(dumpTags(base));
  return wantRegions.size === 0 || theirs.length === 0 || theirs.some((region) => region === "world" || wantRegions.has(region));
}

/** A stored counter, or 0 when the field is absent or not a number. */
function numberOr(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** A name without its archive extension, for comparing two spellings. */
function bareName(text: string): string {
  return text.replace(/\.(zip|7z|rar)$/i, "").trim().toLowerCase();
}

/**
 * A lookup key from a file or game name.
 *
 * Region, revision and dump tags are removed because a set and a DAT spell them
 * differently — `Tetris (World) (Rev 1)` against `Tetris (World).zip` — and the digest
 * settles identity anyway. Everything else is reduced to lower-case words.
 */
export const nameKey = latelyMany((text: string): string => {
  // **The basename, not the path.** A set stores its games in folders — measured on one Atari 2600
  // set's index, every name is `Atari 2600/Combat ~ Tank-Plus (USA).zip` —
  // and keying the whole path put the folder's words into the key (`2600 atari combat plus tank`),
  // so no catalogue title could ever equal it. That made every folder-organised set invisible to
  // the resolver while looking perfectly indexed.
  const base = text.slice(Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1);
  // Both the extension and any bracketed dump tag must go **before** `titleKey`, which
  // strips qualifiers but treats `.zip` as part of the name and normalises `[h2C]` to a
  // word rather than removing it — keying afterwards left "tetris zip" and "tetris h2c"
  // against a catalogue's "tetris", so nothing ever matched.
  const stem = base.replace(/\.(zip|7z|rar)$/i, "").replace(/\[[^\]]*\]/g, " ");
  // `titleKey(stem)`, without the passes that cannot change its answer: after lower-casing and
  // folding every run of other characters to one space, collapsing spaces and lower-casing again
  // are no-ops. Every file of every set is keyed here, so each pass is paid ~25,000 times a platform.
  return parseQualifiers(stem).base.toLowerCase().replace(/[^0-9a-z]+/g, " ").trim();
});

/**
 * A name's title with **every** bracketed tag removed: region, languages, status, TOSEC's year and
 * publisher, dump flags. `nameKey` keeps the tags that tell dumps apart, which is right when the
 * catalogue and the set follow one convention, and misses when they do not: No-Intro writes
 * `(En,Fr,De)` in one DAT version and not another, and TOSEC names `Aploon (1984)(Takara)` what
 * No-Intro names `Aploon (Japan)`. Which copy is the catalogue's is then `nameScore`'s choice, and the
 * bytes are Ether's: every source declares the catalogue's digests, and a wrong dump is refused.
 */
export const looseKey = latelyMany((text: string): string => {
  const base = text.slice(Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) + 1);
  return base
    .replace(/\.[A-Za-z0-9]{1,4}$/, "")
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .toLowerCase()
    .replace(/[^0-9a-z]+/g, " ")
    .trim();
});

/**
 * A build date from wherever a set records one.
 *
 * Two sources, because archive.org sets record the date inconsistently: an identifier
 * often embeds it (`example_snes_no-intro_2024-04-20`, `nointro-gb-example-20260731`) and
 * `publicdate` is metadata. The embedded date wins when both exist, because it names the
 * *authority's* build rather than when the item happened to be uploaded.
 *
 * Returns an ISO-like `YYYY-MM-DD` string, or "" when there is nothing to read. Sorting
 * on "" naturally puts an undated set last without a special case.
 */
export function setDate(identifier: string, publicDate: string | null): string {
  const embedded = /(\d{4})-(\d{2})-(\d{2})/.exec(identifier) ?? /(\d{4})(\d{2})(\d{2})/.exec(identifier);
  if (embedded) {
    const [, year, month, day] = embedded;
    // Reject a year that cannot be a build date: `example_sms_No-Intro_2024-03-08` is real,
    // but a version like `v1.20240101` in an identifier is not a publication date.
    const asYear = Number(year);
    if (asYear >= 1990 && asYear <= 2100) return `${year}-${month}-${day}`;
  }
  return (publicDate ?? "").slice(0, 10);
}

/** Newest first. An undated set sorts last rather than first. */
function byNewest(a: { published: string }, b: { published: string }): number {
  if (a.published === b.published) return 0;
  if (a.published === "") return 1;
  if (b.published === "") return -1;
  return b.published.localeCompare(a.published);
}

function readable(name: string): boolean {
  return inspectable(name);
}

/**
 * The archive format of a name, or null when it is not an archive at all.
 *
 * `"other"` is any archive suffix that is not one Ether can open. Counting it is the
 * point: a format this build cannot read should show up in the census, not vanish into
 * the same bucket as a `.txt`.
 */
function classify(name: string): "zip" | "sevenZip" | "rar" | "other" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".7z")) return "sevenZip";
  if (lower.endsWith(".rar")) return "rar";
  if (/\.(tar|gz|tgz|tbz2?|txz|bz2|xz|tar\.gz|tar\.bz2|tar\.xz)$/.test(lower)) return "other";
  return null;
}

/** The archive-format census of a set: what the host could not open, by format. */
export interface SkipCensus {
  zip: number;
  sevenZip: number;
  rar: number;
  other: number;
}

/**
 * One indexed archive as a set's part stores it: name, size, `nameKey(name)` and its lookup bucket.
 *
 * A tuple, because a part is written once per set and read once at assembly, and the key and
 * bucket are computed here, once, rather than again at every assembly and every lookup.
 */
export type ArchiveTuple = [name: string, size: number, key: string, bucket: number];

/**
 * One loose (unarchived) file of a set whose SHA-1 archive.org publishes: name, size, SHA-1.
 *
 * Kept for the digest buckets (ADR-0032): a catalogue file whose SHA-1 equals one of these is the
 * file, and Ether can stream it by range with nothing downloaded.
 */
export type LooseTuple = [name: string, size: number, sha1: string, crc32?: string];

/** One loose file in a platform's digest buckets. */
export interface DigestEntry {
  identifier: string;
  name: string;
  size: number;
  sha1: string;
  published: string;
}

/**
 * One loose member of a pack ZIP (ADR-0100): `<zip>/<member>` as {@link packZipMember} splits it, its
 * size, and the CRC-32 its pack's directory gives it, eight lower-case hex digits.
 */
export type PackedTuple = [name: string, size: number, crc32: string];

/** One loose pack member in a platform's packed buckets, found by its CRC-32 and size. */
export interface PackedEntry {
  identifier: string;
  name: string;
  size: number;
  crc32: string;
  published: string;
}

/**
 * **One packed bucket as stored** (ADR-0109): its ZIPs once, and a row per member, `[zip, size, crc32]`, its
 * zip an index into `zips` (`[identifier, published, zip path]`). The members' names are a blob of their
 * own (`PackedNames`), in the rows' order, read only by a play: `holdings` needs a member's CRC-32 and size
 * alone, and the names were most of the bytes. Measured 2026-12-20 on C64 with every TOSEC DAT: 550,000
 * members took 139.3 MB as one object each (`identifier`, `published`, the ZIP's path and the member's,
 * per member).
 */
interface PackedBucket {
  zips: Array<[identifier: string, published: string, zip: string]>;
  rows: Array<[zip: number, size: number, crc32: string]>;
}

/**
 * A packed bucket's member names, in its rows' order, each its path inside its ZIP. A member in a folder
 * named as the file without its extension, as TOSEC files every game (`Game (1986)(Pub)/Game
 * (1986)(Pub).tzx`), is kept as `/` and the file's name (`packedName`), which halves TOSEC's names.
 */
type PackedNames = string[];

/** A member's path inside its ZIP as a packed bucket's names keep it: `/<file>` for `<file's stem>/<file>`. */
export function packedName(member: string): string {
  const slash = member.indexOf("/");
  if (slash <= 0 || member.indexOf("/", slash + 1) >= 0) return member;
  const file = member.slice(slash + 1);
  return unpackedName(`/${file}`) === member ? `/${file}` : member;
}

/** A member's path inside its ZIP from {@link packedName}'s form. */
export function unpackedName(stored: string): string {
  if (!stored.startsWith("/")) return stored;
  const file = stored.slice(1);
  const dot = file.lastIndexOf(".");
  return `${dot > 0 ? file.slice(0, dot) : file}/${file}`;
}

/** Whether a parsed blob is a packed bucket in the shape {@link PackedBucket} describes. */
function isPackedBucket(value: unknown): value is PackedBucket {
  const bucket = value as Partial<PackedBucket> | null;
  return typeof bucket === "object" && bucket !== null && Array.isArray(bucket.zips) && Array.isArray(bucket.rows);
}

/** One bucket's entries in the stored shape: the bucket, and its member names in the rows' order. */
function packedBucket(entries: readonly PackedEntry[]): { bucket: PackedBucket; names: PackedNames } {
  const bucket: PackedBucket = { zips: [], rows: [] };
  const names: PackedNames = [];
  const zipAt = new Map<string, number>();
  for (const entry of entries) {
    const split = packZipMember(entry.name);
    const zip = split?.zip ?? "";
    const key = `${entry.identifier}\n${entry.published}\n${zip}`;
    let at = zipAt.get(key);
    if (at === undefined) {
      at = bucket.zips.length;
      zipAt.set(key, at);
      bucket.zips.push([entry.identifier, entry.published, zip]);
    }
    bucket.rows.push([at, entry.size, entry.crc32]);
    names.push(split === null ? entry.name : packedName(split.member));
  }
  return { bucket, names };
}

/** A CRC-32 as the packed buckets hold it, or "" for no CRC-32. Its bucket is its first hex digit (`digestBucket`). */
function crcHex(crc32: string): string {
  const hex = crc32.trim().toLowerCase();
  return /^[0-9a-f]{1,8}$/.test(hex) ? hex.padStart(8, "0") : "";
}

/** A loose pack member as {@link CollectionIndexer.exactMatches} asks for it, or "" with no CRC-32. */
export function packedKey(crc32: string, size: number): string {
  const hex = crcHex(crc32);
  return hex === "" ? "" : `${hex}:${size}`;
}

/** A platform's {@link Holdings} being read ({@link CollectionIndexer.openHoldings}). */
export interface HoldingsRead {
  /** Read on until `late`, at least one bucket: the holdings once whole, false while there is more, null when a bucket is gone. */
  read(late: () => boolean): Promise<Holdings | false | null>;
}

/** A complete index held in memory ({@link CollectionIndexer.holdings}): its digests, and its name lookup. */
export interface Holdings {
  digest(sha1: string): boolean;
  /** The set holding a loose file with this SHA-1, or null: which set a digest match is from. */
  digestSet(sha1: string): string | null;
  /** `skip` names sets to answer nothing from: those limited to signed-in users. */
  named(title: string, wanted: string, kind: ReleaseKind | null, skip?: ReadonlySet<string>): SetArchive | null;
  /** A MAME software list's per-game ZIP for one of a game's short names (`softwareListArchive`, ADR-0108), or null. */
  softwareList(names: readonly string[], skip?: ReadonlySet<string>): SetArchive | null;
}

/** A game asked about by name ({@link CollectionIndexer.namedMatches}): `short` its software list names, asked first. */
export interface NamedAsk {
  title: string;
  wanted: string;
  kind: ReleaseKind | null;
  short: readonly string[];
}

/** The lookups that may name a game's archive, best first: its exact keys, then its titles alone. */
function nameLookups(title: string, wanted: string): Array<{ field: "key" | "loose"; value: string }> {
  const names = [title, wanted].filter((name) => name !== "");
  const loose = titleAloneMayAnswer(names) ? new Set(names.map((name) => looseKey(name)).filter((value) => value !== "")) : [];
  return [
    ...[...new Set(wantedKeys(title, wanted))].map((value) => ({ field: "key" as const, value })),
    ...[...loose].map((value) => ({ field: "loose" as const, value })),
  ];
}

/** One set's contribution to an index, read and keyed. */
export interface SetPart {
  identifier: string;
  /** `setDate` of the set, newest first at assembly. */
  published: string;
  archives: ReadonlyArray<ArchiveTuple>;
  skipped: SkipCensus;
  /** Its loose files with a published SHA-1 (`loosesOf`). Absent for a set with none. */
  loose?: ReadonlyArray<LooseTuple>;
  /** Its packs' loose members, by CRC-32 and size (ADR-0100). Absent for a set with none. */
  packed?: ReadonlyArray<PackedTuple>;
}

/**
 * Platforms whose index may hold packed buckets (ADR-0100): the pack platforms, those reading a
 * multi-system item's DAT ZIPs, and the platforms of the named pack sets (`PACK_SETS`).
 */
const PACKED_PLATFORMS: ReadonlySet<string> = new Set([...PACK_PLATFORMS, ...Object.keys(DAT_PACKS), "videopac", "genesis"]);

/**
 * The revision of the set search (`setQuery`) an index was built with. Raise it when the search
 * finds different sets, and every index built before reads as due for a rebuild (`builtAt`).
 *
 * | 2 | 2026-11-23: Game Boy Color no longer excludes itself; Central Arquivista and No-Intro
 * |   | identifiers count as authorities; a platform's other titles are asked for (`SET_TITLES`) |
 * | 3 | each archive is also filed under its title alone (`looseKey`, `lookupLoose`) |
 */
export const SET_QUERY_REVISION = 3;

/**
 * Platforms whose own search changed after the last global revision, so only their index rebuilds.
 *
 * | 64dd | 4 | its sets by identifier, `64 DD`, and no longer excluded by the Nintendo 64 rule |
 * | `PACK_PLATFORMS` | 4 | TOSEC uploads are asked for, and a pack's members indexed (ADR-0041) |
 * | g-and-w | 4 | repinned to libretro's .mgw DAT; its set by identifier and `Game and Watch` |
 * | `SOFTWARE_LIBRARY` | 5 | the platform's Software Library copies read from the built catalogue (ADR-0077) |
 * | psx | 6 | its sets' loose CHDs filed by name (`discImages`), which a disc game is listed as (ADR-0070) |
 * | acpc, atari-st, sharp-x68000, vic-20 | 7 | made pack platforms (ADR-0041): TOSEC uploads asked for, packs read |
 * | saturn, dc, turbografx-cd, neo-geo-cd, 3do | 8 | made CHD platforms (ADR-0070): their sets' loose CHDs filed by name |
 * | videopac-g7400, nes, genesis | 9 | made pack platforms, each with a named set asked for by identifier alone |
 * | xbox | 7 | the owner's XISO sets read (`XISO_SETS`), their images filed by name (`discImages`), which a game is listed as (ADR-0070) |
 * | `TOSEC_ISO_FOLDERS`' platforms | 10 | the TOSEC-ISO items r-Roms names read, each for the platform's own folder (`FoundSet.folder`); on `psp` also its trusted CHD sets, now listed (ADR-0070) |
 * | videopac | 11 | two items holding loose carts of MAME's Videopac list by SHA-1, asked for by identifier |
 * | videopac-g7400 | 11 | two Videopac+ sets that hold all 32 games asked for by identifier: No-Intro's zips uploaded in one, TOSEC's pack |
 * | psx, saturn, dc, turbografx-cd, neo-geo-cd, 3do | 11 | each loose CHD's CRC-32 kept, so a multi-disc game's CHDs can be zipped for Grout (ADR-0070, `CHD_SET_PLATFORMS`) |
 * | videopac | 12 | `nongoodvpac-finale` asked for by identifier and read as a pack, its loose carts held by CRC-32 and size (ADR-0100) |
 * | amiga | 13 | made a pack platform (ADR-0041): TOSEC uploads asked for, its two TOSEC packs read member by member; above its Software Library's 5 |
 * | arcade | 4 | its games are its sets' ZIPs (`zipGames`, ADR-0099), filed in the digest buckets by archive.org's SHA-1 |
 * | `DAT_PACKS`' platforms | 14 | a multi-system item's DAT ZIPs read as packs, and MAME 0.202's software lists (ADR-0108) |
 * | `PACKED_PLATFORMS` | 15 | packed buckets stored as rows, their members' names in a blob of their own (`PackedBucket`, ADR-0109); C64 reads every TOSEC DAT |
 * | amiga | 16 | TOSEC's 2025 Amiga update pack read per DAT ZIP (`AMIGA_TOSEC_2025`, ADR-0041, ADR-0108) |
 */
const SET_QUERY_REVISIONS: Readonly<Record<string, number>> = {
  "64dd": 4,
  "g-and-w": 4,
  ...Object.fromEntries([...PACK_PLATFORMS].map((slug) => [slug, 4])),
  // @full-only
  ...Object.fromEntries(Object.keys(SOFTWARE_LIBRARY).map((slug) => [slug, 5])),
  // @end-full
  psx: 6,
  ...Object.fromEntries(["acpc", "atari-st", "sharp-x68000", "vic-20"].map((slug) => [slug, 7])),
  ...Object.fromEntries(["saturn", "dc", "turbografx-cd", "neo-geo-cd", "3do"].map((slug) => [slug, 8])),
  ...Object.fromEntries(["videopac-g7400", "nes", "genesis"].map((slug) => [slug, 9])),
  xbox: 7,
  ...Object.fromEntries(Object.values(TOSEC_ISO_FOLDERS).flatMap((byFolder) => Object.values(byFolder)).map((slug) => [slug, 10])),
  videopac: 12,
  arcade: 4,
  "videopac-g7400": 11,
  ...Object.fromEntries(["psx", "saturn", "dc", "turbografx-cd", "neo-geo-cd", "3do"].map((slug) => [slug, 11])),
  ...Object.fromEntries(Object.keys(DAT_PACKS).map((slug) => [slug, 14])),
  ...Object.fromEntries([...PACKED_PLATFORMS].map((slug) => [slug, 15])),
  amiga: 16,
};

/** The search revision a platform's index must have been built with. */
export function setQueryRevision(platformSlug: string): number {
  return Math.max(SET_QUERY_REVISION, SET_QUERY_REVISIONS[platformSlug] ?? 0);
}

/**
 * What `collections:lookup:v1:<slug>` holds: the bucket refs, and what a caller would otherwise load
 * the whole index to learn — when it was built, whether it is partial (ADR-0023), and how many
 * archives it has. A record in any other shape is no record: the platform's index is built again.
 */
interface LookupRecord {
  v: 2;
  /** `setQueryRevision` at the build. */
  query: number;
  refs: string[];
  builtAt: string;
  partial: boolean;
  archives: number;
  /**
   * The digest buckets' refs (ADR-0032), by the first hex digit of the SHA-1, `""` for an empty
   * bucket. Empty when no set read has a loose file with a published SHA-1, so a lookup reads no blob.
   */
  digests: string[];
  /**
   * The disc-image buckets' refs (ADR-0070, a disc's CHD), by lookup bucket, `""` for an empty one.
   * Empty when no set read has a loose CHD, so a lookup reads no blob.
   */
  images: string[];
  /**
   * The packed buckets' refs (ADR-0100, a pack's loose members), by the first hex digit of the CRC-32,
   * `""` for an empty one. Empty when no pack read has a loose member, so a lookup reads no blob.
   */
  packed: string[];
  /** Each packed bucket's member names (`PackedNames`), by the same position, `""` beside an empty one. */
  packedNames: string[];
  without?: readonly BuiltWithout[];
  // @marketplace /** The sets trusted by what they hold ({@link namesAsDumped}). */
  // @marketplace trusted: string[];
}

// @marketplace /**
// @marketplace  * Whether a set's files are named as the dumping groups name theirs, each with its region: twenty at least, and four in
// @marketplace  * five. The Marketplace edition names no set to trust, so this says whose copies a confident name match may serve.
// @marketplace  */
// @marketplace export function namesAsDumped({ archives, loose = [] }: SetPart): boolean {
// @marketplace   const names = [...archives.map(([name]) => name), ...loose.map(([name]) => name)].map((name) => name.slice(name.lastIndexOf("/") + 1));
// @marketplace   const regional = names.filter((name) => nameRegions(name).length > 0).length;
// @marketplace   return regional >= 20 && regional >= names.length * 0.8;
// @marketplace }

/** What a build went without: the search, which did not answer, or the sets only an account may read, with none saved. */
export type BuiltWithout = "search" | "account";

/** An index built without its search is due again a day later, not a week. */
const WITHOUT_SEARCH_MS = 6 * 24 * 60 * 60 * 1000;

/**
 * One loose CHD or XISO of a set, filed under its name (`nameKey`): a disc image a trusted set holds
 * whole, which a disc game may be listed and served as (ADR-0070, amended 2026-12-17 and 2026-12-18).
 * Its SHA-1 is the image's own, which no catalogue file has, so a name is the only way to find it.
 */
export interface DiscImage {
  identifier: string;
  /** Its path in the set. */
  name: string;
  size: number;
  key: string;
  published: string;
  /** The image's own SHA-1 as its set publishes it: an XISO's, which its download is checked by. */
  sha1?: string;
  /** Its CRC-32 as its set publishes it, eight lower-case hex digits, when it does: a stored ZIP's header needs it. */
  crc32?: string;
}

/** Whether a set's file is a disc image the index files by name: a CHD, or an XISO of the owner's sets. */
export function isDiscImage(name: string, identifier = ""): boolean {
  return /\.chd$/i.test(name) || isXiso(identifier, name);
}

/** A disc image's name without its extension, as it is keyed. */
function imageStem(name: string): string {
  return /\.chd$/i.test(name) ? name.replace(/\.chd$/i, "") : xisoStem(name);
}

/** Files archive.org derives for an item, never a game: metadata, thumbnails, torrents, checksums. */
const IA_DERIVED = /(_meta\.xml|_files\.xml|_meta\.sqlite|_reviews\.xml|\.torrent|__ia_thumb\.jpg|\.(xml|sqlite|txt|nfo|jpg|jpeg|png|gif|json|md5|sfv|sha1|pdf|htm|html))$/i;

/**
 * A set's loose files that a catalogue SHA-1 could match (ADR-0032): not an archive, not one of
 * archive.org's derived files, with a size and a 40-digit SHA-1. A listing without digests (a test
 * fake, a set read through a source that keeps none) gives none.
 *
 * **A ZIP counts on a platform whose games are ZIPs** (`zipGames`, DOS: ADR-0096). Its catalogue file
 * is the item's ZIP itself, by archive.org's SHA-1, so the ZIP is the loose file a play streams. On any
 * other platform an archive holds the game and is read for it by name, never matched whole.
 */
export function loosesOf(files: ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>, slug = ""): LooseTuple[] {
  const zips = zipGames(slug);
  const loose: LooseTuple[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const sha1 = (file.sha1 ?? "").trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(sha1)) continue;
    const zip = zips && classify(file.name) === "zip";
    if (!zip && (!servable(file.name) || classify(file.name) !== null)) continue;
    if (IA_DERIVED.test(file.name)) continue;
    const size = file.size ?? 0;
    if (size <= 0 || seen.has(sha1)) continue;
    seen.add(sha1);
    // A disc image's CRC-32 too, which a stored ZIP's header needs (a multi-disc game's CHDs zipped
    // for Grout, `intake/chd-set.ts`).
    const crc32 = (file.crc32 ?? "").trim().toLowerCase();
    loose.push(isDiscImage(file.name) && /^[0-9a-f]{8}$/.test(crc32) ? [file.name, size, sha1, crc32] : [file.name, size, sha1]);
  }
  return loose;
}

/** How many digest buckets a platform has: one per leading hex digit of the SHA-1. */
export const DIGEST_BUCKETS = 16;

/** The digest bucket a SHA-1 falls in. */
export function digestBucket(sha1: string): number {
  const digit = Number.parseInt(sha1.slice(0, 1), 16);
  return Number.isFinite(digit) ? digit : 0;
}

/**
 * The indexable archives of one set's file list, keyed, and the census of what was skipped.
 *
 * **Every readable archive is listed, whatever its size** — see {@link CollectionIndexer}. A file
 * with no published size is not listed: nothing can be range-read or verified against an unknown
 * length, so it would be a promise the resolver cannot keep.
 */
export function archivesOf(
  files: ReadonlyArray<{ name: string; size: number | null }>,
  maxBytes: number = Number.POSITIVE_INFINITY,
): { archives: ArchiveTuple[]; skipped: SkipCensus } {
  const archives: ArchiveTuple[] = [];
  const skipped: SkipCensus = { zip: 0, sevenZip: 0, rar: 0, other: 0 };
  const seen = new Set<string>();
  for (const file of files) {
    const kind = classify(file.name);
    if (kind === null) continue;
    if (!readable(file.name)) {
      skipped[kind] += 1;
      continue;
    }
    const size = file.size ?? 0;
    if (size <= 0 || size > maxBytes) continue;
    if (seen.has(file.name)) continue;
    const key = nameKey(file.name);
    if (key === "") continue;
    seen.add(file.name);
    archives.push([file.name, size, key, lookupBucket(key)]);
  }
  return { archives, skipped };
}

/**
 * Whether an archive is a copy a play's index build may stop reading at (ADR-0023).
 *
 * A name match alone is not enough. `nameKey` drops every tag, so the first set read may hold the
 * game only as a re-release: measured on Super Nintendo, the first set the search returned was a
 * Wii U Virtual Console pack, and `Super Metroid (Japan, USA)` matched its `SUPER METROID […][USA].7z`
 * — a different dump, which verification then rejects, while the No-Intro copy sat two sets later.
 * So the copy must score as the right one (`nameScore`): its region agreeing with a catalogue name
 * that has one, and no penalty for being a beta, a re-release or a hack.
 */
export function likelyCopy(names: readonly string[], candidate: string): boolean {
  const regional = names.filter((name) => regionsOf(dumpTags(name)).length > 0).length;
  return ofWantedKind(names, candidate) && nameScore(names, candidate) >= 3 * regional;
}

/**
 * Every lookup key a catalogue item can be found under: each spelling of its title and of the
 * file it wants (`titleKeys`). The resolver looks these up; a play's index build stops reading sets
 * when one of them appears (ADR-0023). One function, so the two cannot disagree.
 */
export function wantedKeys(title: string, wanted: string): string[] {
  const keys = new Set<string>();
  // The wanted file is a ROM, named with its extension — `some game (usa).gb` — which `nameKey`
  // strips only for an archive. Kept, it keyed as `some game gb` and could never equal an archive.
  for (const name of [title, wanted.replace(/\.[a-z][a-z0-9]{0,3}$/i, "")]) {
    if (name === "") continue;
    for (const key of titleKeys(name)) keys.add(key);
  }
  return [...keys];
}

/** One set's files, as `/metadata` reports them. The indexer needs nothing else. */
export interface SetListing {
  identifier: string;
  files: ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>;
  publicDate?: string | null;
}

/**
 * The provider methods a set index build needs (`set-index-build.ts`).
 *
 * Narrow on purpose: it is what lets a test drive the build with a fake that answers for
 * three items instead of reaching archive.org.
 */
export interface SetSource {
  files(identifier: string): Promise<ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>>;
  /** Several sets' files at once (`http.fetchMany`); optional so a fake can omit it. */
  filesMany?(identifiers: readonly string[]): Promise<Map<string, ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }> | Error>>;
  /** `rows` is how many search results to ask for; the provider decides its default. */
  sets(label: string, options?: { rows?: number }): Promise<SetListing[]>;
  /**
   * The same search, identifiers and dates only: no `/metadata` read per set. The resumable build
   * (`set-index-build.ts`) reads the sets itself, a few per call. Optional so a fake can omit it.
   */
  setIds?(label: string, options?: { rows?: number }): Promise<Array<{ identifier: string; publicDate?: string | null; filesCount?: number | null }>>;
  /** How many files each item holds, for sets that arrived without a search row. Optional. */
  fileCounts?(identifiers: readonly string[]): Promise<Map<string, number>>;
  /**
   * The members of one archive of an item, without downloading it (`packs.ts`, ADR-0041). Read for a
   * pack platform's sets of at most `PACK_ARCHIVES_PER_SET` archives. Optional so a fake can omit it.
   */
  members?(identifier: string, archive: string): Promise<readonly PackMember[]>;
  /**
   * The members of one ZIP of an item from the ZIP's own directory, read by range, each with its CRC-32:
   * a DAT ZIP of a multi-system item (`DAT_PACKS`, ADR-0108). Optional so a fake can omit it.
   */
  directory?(identifier: string, archive: string): Promise<readonly PackMember[]>;
  /** Several of one item's at once (`http.fetchMany`), null for one that could not be read; optional so a fake can omit it. */
  directories?(identifier: string, archives: readonly string[]): Promise<ReadonlyArray<readonly PackMember[] | null>>;
}

/**
 * Community sets read per platform per call.
 *
 * Sized from the list rather than guessed: the largest platform in the community
 * catalogue is PlayStation 3 at 70 sets, and PlayStation's search alone matches 132, so the cap
 * matches `SEARCH_ROWS`; 200 `/metadata` calls is a minute or two inside a job that has hours. The cap exists so a future
 * list of a thousand entries for one platform degrades into a reported partial build
 * instead of a call that never returns.
 */
// @full-only
export const MAX_COMMUNITY_SETS = 200;
// @end-full
// @marketplace export const MAX_COMMUNITY_SETS = 500;

/**
 * How many search rows discovery asks for.
 *
 * Ten was the old fallback's ceiling and it silently truncated a platform that has more
 * sets than that; the largest r-Roms list for one platform is 87 (PlayStation 3). A hundred cut
 * PlayStation too: measured 2026-11-21, its query matches 132 sets once the PlayStation 2, 3,
 * Portable and Vita sets are excluded (`siblingNames`). 200 is the most `searchUrl` asks for.
 */
// @full-only
export const SEARCH_ROWS = 200;
// @end-full
// @marketplace export const SEARCH_ROWS = 500;

/**
 * Build an index from one platform's sets.
 *
 * `sets` are discovered by the caller (`set-index-build.ts`), which holds the query; this turns their
 * metadata into a table.
 *
 * **Every readable archive is listed, whatever its size.** The index used to drop anything over
 * 32 MiB, on the reasoning that "a whole-set archive cannot be fetched to look inside it". That
 * conflated *cannot look inside within a viewer's budget* with *never worth recording*, and the
 * cost was measured: `redump.example_3do` is **532 files, 95% of them over 32 MiB** (median
 * 364 MB), so the 3DO index held 110 small demo archives and matched **0 of 5** catalogue games.
 * `acpc` was 7 files against 22,892 games. A disc platform's index was empty by construction.
 *
 * It also contradicted the resolver, whose own note says disc images "need prefetching, which is
 * what `/ether/job/prefetch` is for" — prefetch resolves with `downloadLimit: Infinity` and can
 * fetch a 364 MB archive, but it can only choose among archives the index lists. Dropping them
 * here meant prefetch was never offered one.
 *
 * So the ceiling moves to where the budget actually lives: `resolveItem` takes `downloadLimit`
 * per call, ~2.5 MiB on a 5 s viewer route and unbounded on the prefetch job. Recording a file
 * costs its name and size; refusing to record it costs the whole platform.
 */
export class CollectionIndexer {
  private readonly kv: KvService;
  private readonly blobs: BlobStore | undefined;
  private readonly maxBytes: number;

  constructor(kv: KvService, options: { maxBytes?: number; blobs?: BlobStore } = {}) {
    this.kv = kv;
    // **The index payload goes in the blob cache; KV holds only the reference.** Measured on a
    // real install: 41 platform indexes were **9.07 MiB of a 50 MiB KV**, against 26.40 MiB of
    // signature index and 8.38 MiB of metadata — 49.36 MiB in total, 0.64 MiB of headroom. That
    // is not a slow leak but a deadlock: `/ether/job/index-collections` died with
    // `plugins: storage quota exceeded`, so the job that needs room to build the collection
    // indexes could never get it, and every resolution that consults an index declined. Deleting
    // those 41 keys made the same job produce immediately (`3do: 110 archives from 12 set(s)`).
    //
    // The precedent is the signature dumps, which were moved to the blob cache for the same reason:
    // bulk, rebuildable data does not belong in a 50 MiB key-value store shared with the catalogue.
    this.blobs = options.blobs;
    // Unbounded by default — see the class note. Kept as an option so a caller that genuinely
    // cannot handle a large archive can still bound it.
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
  }

  /**
   * Turn fetched set metadata into an index and store it.
   *
   * `sets` is `{ identifier, files }` as `/metadata` reports them, so this method does
   * no I/O — the caller decides how to fetch, which keeps the parsing testable. The resumable
   * build (`set-index-build.ts`) reads the same sets one at a time through {@link archivesOf} and
   * finishes through {@link publish}, so the two cannot disagree about what an index holds.
   */
  async build(
    platformSlug: string,
    sets: ReadonlyArray<{
      identifier: string;
      files: ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>;
      /** When the set was published, if the caller read it from the search result. */
      publicDate?: string | null;
    }>,
    options: { now?: () => Date } = {},
  ): Promise<CollectionIndex> {
    const parts = sets.map((set) => {
      const read = archivesOf(set.files, this.maxBytes);
      return {
        identifier: set.identifier,
        published: setDate(set.identifier, set.publicDate ?? null),
        archives: read.archives,
        skipped: read.skipped,
        loose: loosesOf(set.files, platformSlug),
      };
    });
    return await this.publish(platformSlug, parts, { builtAt: (options.now?.() ?? new Date()).toISOString() });
  }

  /**
   * Store an index assembled from sets already read, newest set first.
   *
   * `partial` publishes only the lookup buckets, marked as partial: what a play needs to answer
   * from the sets read so far (ADR-0023). The whole-index blob — the record of a *finished* build,
   * whose `builtAt` decides when it is rebuilt — is written only when every set has been read.
   */
  async publish(
    platformSlug: string,
    parts: ReadonlyArray<SetPart>,
    options: { builtAt: string; partial?: boolean; without?: readonly BuiltWithout[] },
  ): Promise<CollectionIndex> {
    const archives: SetArchive[] = [];
    const buckets: SetArchive[][] = Array.from({ length: LOOKUP_BUCKETS }, () => []);
    const skipped = { zip: 0, sevenZip: 0, rar: 0, other: 0 };
    const seen = new Set<string>();
    const digests: DigestEntry[][] = Array.from({ length: DIGEST_BUCKETS }, () => []);
    const seenDigests = new Set<string>();
    const images: DiscImage[][] = Array.from({ length: LOOKUP_BUCKETS }, () => []);
    const packed: PackedEntry[][] = Array.from({ length: DIGEST_BUCKETS }, () => []);
    const seenPacked = new Set<string>();

    // Newest build first: a republished set supersedes the one before it, so a title in
    // both should resolve to the current dump rather than whichever was read first.
    const ordered = [...parts].sort(byNewest);
    for (const set of ordered) {
      skipped.zip += set.skipped.zip;
      skipped.sevenZip += set.skipped.sevenZip;
      skipped.rar += set.skipped.rar;
      skipped.other += set.skipped.other;
      for (const [name, size, key, bucket] of set.archives) {
        // The same archive can appear in two sets. The newest set was read first, so the
        // copy kept is the fresher one — which is the point of ordering them.
        const identity = `${set.identifier}/${name}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        const loose = looseKey(name);
        const archive: SetArchive = { identifier: set.identifier, name, size, key, published: set.published, ...(loose !== "" && loose !== key ? { loose } : {}) };
        archives.push(archive);
        buckets[bucket]!.push(archive);
        // Filed under its title too, unless that is the same bucket.
        if (archive.loose !== undefined && lookupBucket(archive.loose) !== bucket) buckets[lookupBucket(archive.loose)]!.push(archive);
      }
      // One entry per SHA-1, from the newest set that has it: the bytes are the same wherever they sit.
      for (const [name, size, sha1, crc32] of set.loose ?? []) {
        // A CHD or an XISO is also filed under its name: its own SHA-1 is no catalogue file's.
        const xiso = isXiso(set.identifier, name);
        const imageKey = isDiscImage(name, set.identifier) ? nameKey(imageStem(name)) : "";
        if (imageKey !== "") {
          images[lookupBucket(imageKey)]!.push({ identifier: set.identifier, name, size, key: imageKey, published: set.published, ...(xiso ? { sha1 } : {}), ...(crc32 === undefined ? {} : { crc32 }) });
        }
        if (seenDigests.has(sha1)) continue;
        seenDigests.add(sha1);
        digests[digestBucket(sha1)]!.push({ identifier: set.identifier, name, size, sha1, published: set.published });
      }
      // One entry per CRC-32 and size, from the newest set that has it (ADR-0100).
      for (const [name, size, crc] of set.packed ?? []) {
        const crc32 = crcHex(crc);
        if (crc32 === "" || seenPacked.has(`${crc32}:${size}`)) continue;
        seenPacked.add(`${crc32}:${size}`);
        packed[digestBucket(crc32)]!.push({ identifier: set.identifier, name, size, crc32, published: set.published });
      }
    }

    const index: CollectionIndex = {
      platformSlug,
      sets: ordered.map((set) => set.identifier),
      archives,
      skipped,
      builtAt: options.builtAt,
    };
    const partial = options.partial === true;
    if (this.blobs) {
      // **Handed to the cache as text** (`putText`): `put` takes bytes and base64-encodes them in a
      // guest loop, which measured as a third of a whole build's guest time on `arcade` (2.4 MB of
      // index plus the same again in buckets).
      if (!partial) {
        // Content-addressed, so rebuilding an unchanged index costs a reference and no new bytes.
        const ref = await this.blobs.putText(`collections-${platformSlug}.json`, JSON.stringify(index));
        await this.kv.put(collectionKey(platformSlug), ref);
      }
      await this.writeBuckets(platformSlug, buckets, digests, images, packed, { builtAt: index.builtAt, partial, archives: archives.length, without: options.without ?? [],
        // @marketplace trusted: ordered.filter(namesAsDumped).map(({ identifier }) => identifier),
      });
      return index;
    }
    if (!partial) await this.kv.put(collectionKey(platformSlug), JSON.stringify(index));
    return index;
  }

  /**
   * Write the small per-bucket lookup blobs a playback request reads.
   *
   * **Why buckets, and not one blob.** A resolve has five seconds (about one before v0.3.15; see
   * `intake/budget.ts`), and reading the whole index to answer one question did not fit:
   * measured, a cold `atari2600` lookup took **5.7 s** on a busy server against **25 ms** warm,
   * because the only cache was a module-level map that a fresh or previously-failed guest does
   * not have. Bounded to 1/`LOOKUP_BUCKETS` of the platform, a lookup parses tens of kilobytes
   * instead of hundreds.
   *
   * **Why the blob cache and not KV rows.** One row per archive was the obvious fix and it is
   * the wrong one: a measured install had only 0.64 MiB of KV headroom in a 50 MiB quota, and
   * 150k rows would have re-created the `storage quota exceeded` deadlock that made the
   * collection job unable to build at all. Blobs are cheap and evictable; KV is neither.
   *
   * The refs go in **one** small KV entry, so the read path is a `kv.get` plus one blob read. That
   * entry also says when the index was built and whether it is partial (`LookupRecord`), so asking
   * "is this platform indexed, and how old is it" never loads the index itself.
   */
  private async writeBuckets(
    platformSlug: string,
    buckets: ReadonlyArray<readonly SetArchive[]>,
    digests: ReadonlyArray<readonly DigestEntry[]>,
    images: ReadonlyArray<readonly DiscImage[]>,
    packed: ReadonlyArray<readonly PackedEntry[]>,
    // @full-only
    meta: { builtAt: string; partial: boolean; archives: number; without: readonly BuiltWithout[] },
    // @end-full
    // @marketplace meta: { builtAt: string; partial: boolean; archives: number; without: readonly BuiltWithout[]; trusted: readonly string[] },
  ): Promise<void> {
    if (this.blobs === undefined) return;
    const refs: string[] = [];
    for (let i = 0; i < buckets.length; i += 1) {
      refs.push(await this.blobs.putText(`collections-${platformSlug}-b${i}.json`, JSON.stringify(buckets[i])));
    }
    // Only when some set read has a loose file with a digest: most sets are all archives, and a
    // platform with none spends no blob on them and no bytes on the lookup record.
    const digestRefs: string[] = [];
    if (digests.some((bucket) => bucket.length > 0)) {
      for (let i = 0; i < digests.length; i += 1) {
        digestRefs.push(digests[i]!.length === 0 ? "" : await this.blobs.putText(`collections-${platformSlug}-d${i}.json`, JSON.stringify(digests[i])));
      }
    }
    const imageRefs: string[] = [];
    if (images.some((bucket) => bucket.length > 0)) {
      for (let i = 0; i < images.length; i += 1) {
        imageRefs.push(images[i]!.length === 0 ? "" : await this.blobs.putText(`collections-${platformSlug}-i${i}.json`, JSON.stringify(images[i])));
      }
    }
    const packedRefs: string[] = [];
    const packedNameRefs: string[] = [];
    if (packed.some((bucket) => bucket.length > 0)) {
      for (let i = 0; i < packed.length; i += 1) {
        if (packed[i]!.length === 0) {
          packedRefs.push("");
          packedNameRefs.push("");
          continue;
        }
        const { bucket, names } = packedBucket(packed[i]!);
        packedRefs.push(await this.blobs.putText(`collections-${platformSlug}-p${i}.json`, JSON.stringify(bucket)));
        packedNameRefs.push(await this.blobs.putText(`collections-${platformSlug}-n${i}.json`, JSON.stringify(names)));
      }
    }
    const record: LookupRecord = {
      v: 2,
      query: setQueryRevision(platformSlug),
      refs,
      builtAt: meta.builtAt,
      partial: meta.partial,
      archives: meta.archives,
      digests: digestRefs,
      images: imageRefs,
      packed: packedRefs,
      packedNames: packedNameRefs,
      ...(meta.without.length > 0 ? { without: meta.without } : {}),
      // @marketplace trusted: meta.trusted,
    };
    await this.kv.put(lookupRefsKey(platformSlug), JSON.stringify(record));
  }

  // @marketplace /** The platform's sets a confident name match may serve from. */
  // @marketplace async trusted(platformSlug) { return new Set((await this.lookupRecord(platformSlug))?.trusted ?? []); }

  /** The lookup record, or null when there is none in the current shape. */
  private async lookupRecord(platformSlug: string): Promise<LookupRecord | null> {
    const raw = await this.kv.get(lookupRefsKey(platformSlug));
    return raw ? lookupRecords.of(platformSlug, raw) : null;
  }

  /**
   * How far this platform's index is: `none`, `partial` (buckets from some of its sets, published
   * for a play that found its title before the build finished — ADR-0023), or `complete`.
   */
  async readiness(platformSlug: string): Promise<"none" | "partial" | "complete"> {
    const record = await this.lookupRecord(platformSlug);
    if (record === null) return "none";
    return record.partial ? "partial" : "complete";
  }

  /** The published index's build time, whether it is partial and how many archives it holds; null with none. */
  async summary(platformSlug: string): Promise<{ builtAt: string; partial: boolean; archives: number } | null> {
    const record = await this.lookupRecord(platformSlug);
    return record === null ? null : { builtAt: record.builtAt, partial: record.partial, archives: record.archives };
  }

  /** How many archives the published index holds: 0 with none, -1 when the record does not say. */
  async archiveCount(platformSlug: string): Promise<number> {
    const record = await this.lookupRecord(platformSlug);
    return record === null ? 0 : record.archives;
  }

  /**
   * When the complete index was built, in milliseconds, or null when there is none.
   *
   * Read from the lookup record — one small `kv.get` — rather than the whole index, which every
   * maintenance tick used to load for every imported platform just to read this one field (2.4 MB
   * for `arcade`). A partial index is not built yet, and no record means no index.
   */
  async builtAt(platformSlug: string): Promise<number | null> {
    const record = await this.lookupRecord(platformSlug);
    if (record === null || record.partial) return null;
    // Built by an older search: as old as can be, so it is rebuilt next, and kept serving until then.
    if (record.query < setQueryRevision(platformSlug)) return 0;
    const at = Date.parse(record.builtAt);
    return Number.isFinite(at) ? at : 0;
  }

  /**
   * {@link builtAt} for telling whether it is due again: sooner for one built without its search, and at once for one
   * built with no account when `signedIn` now. Either was kept a week while a platform missed whole sets.
   */
  async agedFrom(platformSlug: string, signedIn: () => Promise<boolean>): Promise<number | null> {
    const at = await this.builtAt(platformSlug);
    const without = at === null ? [] : ((await this.lookupRecord(platformSlug))?.without ?? []);
    if (without.includes("account") && (await signedIn())) return 0;
    return at !== null && without.includes("search") ? at - WITHOUT_SEARCH_MS : at;
  }

  // @full-only
  /** What the published index says, by its pieces: the same for one built again from sets that did not change. */
  async contents(platformSlug: string): Promise<string> {
    const { query, refs, digests, images, packed, packedNames } = (await this.lookupRecord(platformSlug)) ?? {};
    return JSON.stringify([query, refs, digests, images, packed, packedNames]);
  }
  // @end-full

  /**
   * The archive this platform's index holds for one lookup key, from its bucket blob.
   *
   * `names` are the catalogue's own names for the item (its title, the wanted file). Every
   * region of a game shares one key, so they are what decides between `(USA)` and `(Japan)`;
   * see {@link best}. Without them the smallest match is returned.
   *
   * Returns null when the platform has no index or no such key. An evicted or unreadable bucket of
   * a complete index is answered from the whole index instead, which is slow but correct.
   */
  async lookup(
    platformSlug: string,
    key: string,
    blobs: BlobStore,
    names: readonly string[] = [],
    /** The item is a file of a multi-file set: a ZIP is preferred to a 7z (`best`). */
    zipFirst = false,
    /** The kind of release the catalogue stored for the item, which outranks its names (`ofWantedKind`). */
    kind: ReleaseKind | null = null,
  ): Promise<SetArchive | null> {
    if (key === "") return null;
    const record = await this.lookupRecord(platformSlug);
    if (record === null) return null;
    const ref = record.refs[lookupBucket(key)];
    if (typeof ref !== "string") return record.partial ? null : this.scan(platformSlug, key, names, zipFirst, kind);
    let bucket: unknown;
    try {
      bucket = await parsedBucket(blobs, ref);
    } catch (caught) {
      // An evicted bucket: the whole index answers instead, and if it is gone too, `load` drops both
      // pointers so the platform is rebuilt.
      await this.dropEvicted(platformSlug, caught);
      return record.partial ? null : this.scan(platformSlug, key, names, zipFirst, kind);
    }
    if (!Array.isArray(bucket)) return record.partial ? null : this.scan(platformSlug, key, names, zipFirst, kind);
    // A bucket's `key` is `nameKey` of the name, written by the build, so it is compared as stored:
    // recomputing it cost a `nameKey` per entry of the bucket on every playback request.
    return best(entriesOf(bucket as SetArchive[], "key", key, keyOf), names, zipFirst, kind);
  }

  /**
   * Every archive the index holds under one lookup key, from its bucket: the callers that choose by
   * their own rule rather than {@link best} (a whole trusted set archive, ADR-0059). Bucket-only, so
   * an index without buckets or with this one evicted answers none.
   */
  async candidates(platformSlug: string, key: string, blobs: BlobStore): Promise<readonly SetArchive[]> {
    if (key === "") return [];
    const record = await this.lookupRecord(platformSlug);
    const ref = record?.refs[lookupBucket(key)];
    if (record === null || typeof ref !== "string") return [];
    try {
      const bucket: unknown = await parsedBucket(blobs, ref);
      return Array.isArray(bucket) ? entriesOf(bucket as SetArchive[], "key", key, keyOf) : [];
    } catch (caught) {
      await this.dropEvicted(platformSlug, caught);
      return [];
    }
  }

  /**
   * Every loose CHD or XISO the index files under one lookup key (`DiscImage`), from its bucket: the
   * caller chooses by its own rule (a disc's CHD, `intake/disc-chd.ts`; an Xbox game's XISO,
   * `intake/listed-copy.ts`). None when no set read holds one, or the bucket was evicted.
   */
  async discImages(platformSlug: string, key: string, blobs: BlobStore): Promise<DiscImage[]> {
    if (key === "") return [];
    const record = await this.lookupRecord(platformSlug);
    const ref = record?.images[lookupBucket(key)];
    if (typeof ref !== "string" || ref === "") return [];
    try {
      const bucket: unknown = await parsedBucket(blobs, ref);
      return Array.isArray(bucket) ? entriesOf(bucket as DiscImage[], "key", key, keyOf).filter((image) => typeof image.name === "string" && typeof image.size === "number") : [];
    } catch (caught) {
      // **An evicted bucket drops the record**, as `lookup` does, so maintenance builds the index again:
      // left in place, every disc game would be listed as its ZIP until the weekly rebuild.
      await this.dropEvicted(platformSlug, caught);
      return [];
    }
  }

  /** Every disc image a complete index files for the platform, each once; none while it is partial or unreadable. */
  async allDiscImages(platformSlug: string, blobs: BlobStore): Promise<readonly DiscImage[]> {
    const record = await this.lookupRecord(platformSlug);
    if (record === null || record.partial) return [];
    const refs = record.images.join(" ");
    if (listedImages?.refs === refs) return listedImages.images;
    const out = new Map<string, DiscImage>();
    for (const ref of record.images) {
      if (typeof ref !== "string" || ref === "") continue;
      const bucket: unknown = await parsedBucket(blobs, ref).catch(async (caught: unknown) => {
        await this.dropEvicted(platformSlug, caught);
        return null;
      });
      if (!Array.isArray(bucket)) return [];
      for (const image of bucket as DiscImage[]) {
        if (typeof image?.name === "string" && typeof image.size === "number") out.set(`${image.identifier}/${image.name}`, image);
      }
    }
    const images = [...out.values()];
    listedImages = { refs, images };
    return images;
  }

  /**
   * The best archive whose title alone is `loose` (`looseKey`), for a name the exact key missed.
   * Bucket-only: an index without buckets answers null here, and its next build writes them.
   */
  async lookupLoose(platformSlug: string, loose: string, blobs: BlobStore, names: readonly string[] = [], zipFirst = false, kind: ReleaseKind | null = null): Promise<SetArchive | null> {
    if (loose === "") return null;
    const record = await this.lookupRecord(platformSlug);
    const ref = record?.refs[lookupBucket(loose)];
    if (record === null || typeof ref !== "string") return null;
    try {
      const bucket: unknown = await parsedBucket(blobs, ref);
      if (!Array.isArray(bucket)) return null;
      return best(entriesOf(bucket as SetArchive[], "loose", loose, looseOf), names, zipFirst, kind);
    } catch (caught) {
      await this.dropEvicted(platformSlug, caught);
      return null;
    }
  }

  /**
   * **Every name and digest bucket of a complete index, read once**, for a caller that asks about a whole
   * platform's games (the health census). The same answers as
   * {@link indexedArchive} and {@link lookupDigest}, but each question is a map hit: asked one at a time,
   * each lookup read the lookup record and walked a bucket, 30 to 130 ms a game in the guest (live, 3DS and
   * Amiga). Null for a partial index or none, or a bucket the cache evicted.
   */
  async holdings(platformSlug: string, blobs: BlobStore): Promise<Holdings | null> {
    return (await (await this.openHoldings(platformSlug, blobs))?.read(() => false)) || null;
  }

  /**
   * {@link holdings}, read a bucket at a time: for a caller with a deadline, which keeps it between calls.
   * A SHA-1 in several sets is credited to one outside `closed` where there is one.
   */
  async openHoldings(platformSlug: string, blobs: BlobStore, options: { closed?: ReadonlySet<string> } = {}): Promise<HoldingsRead | null> {
    const record = await this.lookupRecord(platformSlug);
    if (record === null || record.partial) return null;
    const byKey = new Map<string, SetArchive[]>();
    const byLoose = new Map<string, SetArchive[]>();
    const digests = new Map<string, string>();
    const addNames = (bucket: readonly SetArchive[]): void => {
      for (const archive of bucket) {
        // An archive is filed under its title's bucket too; each is counted once per key.
        const same = byKey.get(archive.key);
        if (same === undefined) byKey.set(archive.key, [archive]);
        else if (same.some((held) => held.name === archive.name && held.identifier === archive.identifier)) continue;
        else same.push(archive);
        const loose = archive.loose ?? archive.key;
        (byLoose.get(loose) ?? byLoose.set(loose, []).get(loose)!).push(archive);
      }
    };
    const addDigests = (bucket: readonly DigestEntry[]): void => {
      for (const entry of bucket) {
        if (typeof entry?.sha1 !== "string") continue;
        const identifier = String(entry.identifier ?? "");
        if (digests.has(entry.sha1) && options.closed?.has(identifier) === true) continue;
        digests.set(entry.sha1, identifier);
      }
    };
    const buckets = [
      ...record.refs.map((ref) => ({ ref, add: addNames as (bucket: readonly never[]) => void })),
      ...record.digests.map((ref) => ({ ref, add: addDigests as (bucket: readonly never[]) => void })),
    ].filter(({ ref }) => typeof ref === "string" && ref !== "");
    let next = 0;
    const open = (archives: SetArchive[] = [], skip?: ReadonlySet<string>): SetArchive[] =>
      skip === undefined ? archives : archives.filter((archive) => !skip.has(archive.identifier));
    const holdings: Holdings = {
      digest: (sha1) => digests.has(sha1.trim().toLowerCase()),
      digestSet: (sha1) => digests.get(sha1.trim().toLowerCase()) ?? null,
      softwareList: (names, skip) => {
        for (const name of names) {
          const found = open(byKey.get(nameKey(name)), skip).find((archive) => softwareListArchive(archive, [name]));
          if (found !== undefined) return found;
        }
        return null;
      },
      named: (title, wanted, kind, skip) => {
        const names = [title, wanted].filter((name) => name !== "");
        for (const { field, value } of nameLookups(title, wanted)) {
          const found = best(open((field === "key" ? byKey : byLoose).get(value), skip), names, false, kind);
          if (found !== null) return found;
        }
        return null;
      },
    };
    return {
      read: async (late) => {
        try {
          for (let read = 0; next < buckets.length; read += 1) {
            if (read > 0 && late()) return false;
            const { ref, add } = buckets[next]!;
            const bucket = await parsedBucket(blobs, ref);
            if (!Array.isArray(bucket)) return null;
            add(bucket as never[]);
            next += 1;
          }
        } catch {
          return null;
        }
        return holdings;
      },
    };
  }

  /**
   * Which of these files the index holds by checksum, from digest and packed bucket number `at` on: each
   * bucket is read once for every file asked about, and none that could hold no file asked about. `packedIn`
   * is the item each of `packed` is in, by the same position. `next` is
   * the bucket to go on from once `late` says to stop (at least one bucket is read), or null after the
   * last. Null for a partial index or none, or a bucket the cache evicted.
   *
   * **Files are looked for in the buckets, not buckets kept to look files up in**: C64's hold 558,645 pack
   * members, and a set of them all, made in every call, was most of the 20 s a call took live.
   */
  async exactMatches(
    platformSlug: string,
    blobs: BlobStore,
    wanted: { sha1: ReadonlySet<string>; packed: ReadonlySet<string> },
    at: number,
    late: () => boolean,
  ): Promise<{ next: number | null; sha1: string[]; packed: string[]; packedIn: string[] } | null> {
    const record = await this.lookupRecord(platformSlug);
    if (record === null || record.partial) return null;
    const buckets = [
      ...record.digests.map((ref, bucket) => ({ ref, asked: [...wanted.sha1].filter((sha1) => digestBucket(sha1) === bucket), packed: false })),
      ...record.packed.map((ref, bucket) => ({ ref, asked: [...wanted.packed].filter((key) => digestBucket(key) === bucket), packed: true })),
    ];
    const found = { sha1: [] as string[], packed: [] as string[], packedIn: [] as string[] };
    let read = 0;
    try {
      for (let index = at; index < buckets.length; index += 1) {
        const { ref, asked, packed } = buckets[index]!;
        if (typeof ref !== "string" || ref === "" || asked.length === 0) continue;
        if (read > 0 && late()) return { next: index, ...found };
        read += 1;
        const bucket = await parsedBucket(blobs, ref);
        const names = new Set(asked);
        if (packed) {
          if (!isPackedBucket(bucket)) return null;
          const crcs = new Set(asked.map((key) => key.slice(0, 8)));
          for (const row of bucket.rows) {
            if (!crcs.has(row[2]) || !names.has(packedKey(row[2], row[1]))) continue;
            found.packed.push(packedKey(row[2], row[1]));
            found.packedIn.push(bucket.zips[row[0]]?.[0] ?? "");
          }
        } else {
          if (!Array.isArray(bucket)) return null;
          for (const entry of bucket as DigestEntry[]) if (names.has(entry?.sha1)) found.sha1.push(entry.sha1);
        }
      }
    } catch {
      return null;
    }
    return { next: null, ...found };
  }

  /**
   * What {@link Holdings} would find by name for each of these games, from name bucket number `at` on: each
   * bucket is read once for every game asked about, as {@link exactMatches} reads the checksums. `answer` is told each
   * archive found and the place of the lookup that found it, and **the lowest place a game is told is its
   * answer**, known once every bucket was read (`next` null). Null as `exactMatches`.
   *
   * **The whole name lookup in memory was the cost**: PlayStation's took 15 s to make and Amiga's 60 to 80 s, in
   * every 20 s call, for a few hundred answers (2026-12-25).
   */
  async namedMatches<K>(
    platformSlug: string,
    blobs: BlobStore,
    asked: ReadonlyMap<K, NamedAsk>,
    at: number,
    late: () => boolean,
    /** Whether an answer from this place would still count: scoring a name's archives is the slow part. */
    wants: (game: K, place: number) => boolean,
    answer: (game: K, place: number, archive: SetArchive, listed: boolean) => void,
  ): Promise<{ next: number | null } | null> {
    const record = await this.lookupRecord(platformSlug);
    if (record === null || record.partial) return null;
    const lookups: Array<Array<{ game: K; ask: NamedAsk; place: number; field: "short" | "key" | "loose"; value: string }>> = Array.from({ length: LOOKUP_BUCKETS }, () => []);
    for (const [game, ask] of asked) {
      const short = ask.short.map((value) => ({ field: "short" as const, value }));
      [...short, ...nameLookups(ask.title, ask.wanted)].forEach(({ field, value }, place) => {
        lookups[lookupBucket(field === "short" ? nameKey(value) : value)]!.push({ game, ask, place, field, value });
      });
    }
    let read = 0;
    try {
      for (let index = at; index < LOOKUP_BUCKETS; index += 1) {
        const ref = record.refs[index];
        if (typeof ref !== "string" || ref === "" || lookups[index]!.length === 0) continue;
        if (read > 0 && late()) return { next: index };
        read += 1;
        const bucket = await parsedBucket(blobs, ref);
        if (!Array.isArray(bucket)) return null;
        // Only what is asked for is filed: a bucket of Amiga's holds 10,000 archives, and is read once.
        const byKey = new Map<string, SetArchive[]>();
        const byLoose = new Map<string, SetArchive[]>();
        for (const { field, value } of lookups[index]!) (field === "loose" ? byLoose : byKey).set(field === "short" ? nameKey(value) : value, []);
        for (const archive of bucket as SetArchive[]) {
          byKey.get(archive.key)?.push(archive);
          byLoose.get(looseOf(archive)!)?.push(archive);
        }
        // A game's lookups stand best first, and its title alone is mostly its key again: the same archives,
        // scored once. Without the check PS2's 2,449 games scored 5,067 times, 4.5 s in Ether's engine.
        for (const { game, ask, place, field, value } of lookups[index]!) {
          if (!wants(game, place)) continue;
          const found =
            field === "short"
              ? byKey.get(nameKey(value))!.find((archive) => softwareListArchive(archive, [value]))
              : best((field === "key" ? byKey : byLoose).get(value)!, [ask.title, ask.wanted].filter((name) => name !== ""), false, ask.kind);
          if (found !== undefined && found !== null) answer(game, place, found, field === "short");
        }
      }
    } catch {
      return null;
    }
    return { next: null };
  }

  /** Whether a platform's index holds packs' loose files, by CRC-32 and size (`exactMatches`). */
  async hasPacked(platformSlug: string): Promise<boolean> {
    return (await this.lookupRecord(platformSlug))?.packed.some((ref) => ref !== "") ?? false;
  }

  /**
   * The loose file this platform's sets publish with this SHA-1, from its digest bucket (ADR-0032).
   *
   * One `kv.get` for the lookup record and, only when the platform has a non-empty bucket for this
   * digit, one blob read. Null for every miss — no digest buckets (sets with no loose files), an
   * evicted bucket, no such SHA-1 — because this is an extra way to
   * answer, never the only one: the name lookup still runs after it.
   */
  async lookupDigest(platformSlug: string, sha1: string, blobs: BlobStore): Promise<DigestEntry | null> {
    const wanted = sha1.trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(wanted)) return null;
    const record = await this.lookupRecord(platformSlug);
    const ref = record?.digests[digestBucket(wanted)];
    if (typeof ref !== "string" || ref === "") return null;
    try {
      const bucket: unknown = await parsedBucket(blobs, ref);
      if (!Array.isArray(bucket)) return null;
      const found = entriesOf(bucket as DigestEntry[], "sha1", wanted, sha1Of)[0];
      return found !== undefined && typeof found.identifier === "string" && typeof found.name === "string" && typeof found.size === "number" ? found : null;
    } catch {
      return null;
    }
  }

  /**
   * The loose pack member this platform's sets hold with this CRC-32 and size (ADR-0100), from its packed
   * bucket: one blob read, and none on a platform whose packs hold no loose member. Null for every miss.
   */
  async lookupPacked(platformSlug: string, crc32: string, size: number, blobs: BlobStore): Promise<PackedEntry | null> {
    return (await this.lookupPackedAll(platformSlug, crc32, size, blobs))[0] ?? null;
  }

  /**
   * Every loose pack member this platform's sets hold with this CRC-32 and size, in the bucket's order:
   * two packs may hold the same file under different names, of which only one may be the game's by
   * name (`intake/early-pack.ts`). Empty for every miss, an evicted bucket included. `stillHeld`, when
   * given, is asked of the bucket's blob first: a bucket parsed before is answered from memory, which an
   * eviction does not reach, and a play that serves on this evidence believes only an index still held.
   */
  async lookupPackedAll(platformSlug: string, crc32: string, size: number, blobs: BlobStore, stillHeld?: (ref: string) => Promise<boolean>): Promise<PackedEntry[]> {
    const wanted = crcHex(crc32);
    if (wanted === "" || !(size > 0)) return [];
    const record = await this.lookupRecord(platformSlug);
    const ref = record?.packed[digestBucket(wanted)];
    const namesRef = record?.packedNames[digestBucket(wanted)];
    if (typeof ref !== "string" || ref === "" || typeof namesRef !== "string" || namesRef === "") return [];
    if (stillHeld !== undefined && !(await stillHeld(ref).catch(() => false))) return [];
    try {
      const bucket: unknown = await parsedBucket(blobs, ref);
      if (!isPackedBucket(bucket)) return [];
      const rows = bucket.rows.flatMap((row, at) => (row[2] === wanted && row[1] === size ? [at] : []));
      if (rows.length === 0) return [];
      // The names only for a member found: a play that serves on them believes only names still held.
      if (stillHeld !== undefined && !(await stillHeld(namesRef).catch(() => false))) return [];
      const names: unknown = await parsedBucket(blobs, namesRef);
      if (!Array.isArray(names) || names.length !== bucket.rows.length) return [];
      return rows.flatMap((at) => {
        const zip = bucket.zips[bucket.rows[at]![0]];
        const stored = names[at];
        if (zip === undefined || typeof stored !== "string") return [];
        const [identifier, published, path] = zip;
        return [{ identifier, published, name: path === "" ? stored : `${path}/${unpackedName(stored)}`, size, crc32: wanted }];
      });
    } catch {
      return [];
    }
  }

  /** The slow path: the whole index, for one key, when its bucket cannot be read. See {@link lookup}. */
  private async scan(platformSlug: string, key: string, names: readonly string[], zipFirst = false, kind: ReleaseKind | null = null): Promise<SetArchive | null> {
    const index = await this.load(platformSlug);
    if (index === null) return null;
    return best(index.archives.filter((archive) => archive.key === key), names, zipFirst, kind);
  }

  /**
   * Drop a platform's lookup record when one of its buckets was evicted, whichever read found it, so
   * maintenance builds the index again: left in place it says "indexed" and answers nothing for ever.
   */
  private async dropEvicted(platformSlug: string, caught: unknown): Promise<void> {
    if (blobGone(caught)) await Promise.resolve(this.kv.delete(lookupRefsKey(platformSlug))).catch(() => undefined);
  }

  /** Forget a platform's index when the cache holds only part of it, so that it is built again. */
  async dropPartlyEvicted(platformSlug: string, blobs: BlobStore): Promise<void> {
    const record = await this.lookupRecord(platformSlug);
    for (const ref of [...(record?.refs ?? []), ...(record?.digests ?? []), ...(record?.packed ?? [])].filter(Boolean)) {
      try {
        await blobs.touch(ref);
      } catch (caught) {
        if (blobGone(caught)) return await this.forgetEvicted(platformSlug);
      }
    }
  }

  /** Drop a platform's set-index pointers whose blob the cache evicted, so the next build makes one. */
  private async forgetEvicted(platformSlug: string): Promise<void> {
    await Promise.resolve(this.kv.delete(collectionKey(platformSlug))).catch(() => undefined);
    await Promise.resolve(this.kv.delete(lookupRefsKey(platformSlug))).catch(() => undefined);
  }

  async load(platformSlug: string): Promise<CollectionIndex | null> {
    const raw = await this.kv.get(collectionKey(platformSlug));
    if (!raw) return null;
    // A blob ref when the indexer has a blob store (always, in the plugin), inline JSON when it was
    // built without one (tests).
    let text = raw;
    if (raw.startsWith("blob:")) {
      if (!this.blobs) return null;
      try {
        text = utf8Decode(await this.blobs.read(raw));
      } catch (caught) {
        // A pruned or missing blob means "not indexed", which falls back to search. **An evicted one
        // also drops its pointers**, so maintenance sees a platform with no set index and builds one
        // (`builds an index for a published platform that has none`). Left in place, the pointer
        // said "indexed" for ever and every play of the platform answered no source: measured live,
        // GBA's index and all 16 of its lookup buckets were evicted with the catalogue's.
        if (blobGone(caught)) await this.forgetEvicted(platformSlug);
        return null;
      }
    }
    try {
      const parsed = JSON.parse(text) as Partial<CollectionIndex>;
      if (!Array.isArray(parsed.archives)) return null;
      return {
        platformSlug,
        sets: Array.isArray(parsed.sets) ? parsed.sets.filter((id): id is string => typeof id === "string") : [],
        archives: parsed.archives.filter(
          (archive): archive is SetArchive =>
            typeof (archive as SetArchive)?.identifier === "string" &&
            typeof (archive as SetArchive)?.name === "string" &&
            typeof (archive as SetArchive)?.key === "string",
        ),
        skipped: {
          zip: numberOr(parsed.skipped?.zip),
          sevenZip: numberOr(parsed.skipped?.sevenZip),
          rar: numberOr(parsed.skipped?.rar),
          other: numberOr(parsed.skipped?.other),
        },
        builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : "",
      };
    } catch {
      // An unreadable index means "not indexed", which falls back to search rather
      // than serving from a table that cannot be trusted.
      return null;
    }
  }

  /**
   * The archives whose name matches a game, best first.
   *
   * An exact key first — a set and a DAT usually agree once tags are stripped — then a
   * containment pass, because a set may call a file `Tetris (World) (Rev 1).zip` where
   * the catalogue says `Tetris (World)`. Both are *candidates*: the resolver still has
   * to verify the member's CRC32. Returning a near-miss is cheap; serving one is not.
   *
   * The result is ranked rather than merely filtered, because `nameKey` drops the region
   * tag along with every other qualifier: `(USA)`, `(Europe)` and `(Japan)` all collapse
   * to one key, so a plain filter answered `Street Fighter II Turbo (USA)` with the
   * Europe file and `Yoshi's Island (USA)` with a Japan *Beta* — measured over 8 of 20
   * SNES titles. Those are confident wrong answers: verification then rejects the member
   * and the whole resolve fails while the correct file was already indexed. The
   * catalogue's own name carries the region the copy must have, so it is used to choose.
   */
  find(index: CollectionIndex, title: string, wanted?: string): SetArchive[] {
    const names = [title, ...(wanted ? [wanted] : [])].filter((name) => name !== "");
    const keys = new Set(names.map(nameKey));
    keys.delete("");

    const exact = index.archives.filter((archive) => keys.has(archive.key));
    const matches =
      exact.length > 0
        ? exact
        : (() => {
            // Containment: every word of the wanted key appears in the archive's key.
            const words = [...keys].flatMap((key) => key.split(" ")).filter((word) => word !== "");
            if (words.length === 0) return [];
            return index.archives.filter((archive) => words.every((word) => archive.key.includes(word)));
          })();

    // A stable sort on the score keeps the newest-first index order as the tie-break, so
    // two equally good candidates still resolve to the fresher build.
    return matches
      .filter((archive) => ofWantedKind(names, archive.name))
      .map((archive, position) => ({ archive, position, score: nameScore(names, archive.name) }))
      .sort((a, b) => b.score - a.score || a.position - b.position)
      .map((entry) => entry.archive);
  }

  /** Every platform with an index, so a caller can report what is ready. */
  async platforms(): Promise<string[]> {
    const keys = await this.kv.list("collections:v1:");
    return keys.map((key) => key.slice("collections:v1:".length)).sort();
  }
}

/** The download URL for one archive in a set. */
export function archiveUrl(archive: SetArchive): string {
  return itemFileUrl(archive.identifier, archive.name);
}

/** The download URL of the file `name` (folders and all) of the archive.org item `identifier`. */
export function itemFileUrl(identifier: string, name: string): string {
  const escape = (segment: string): string => encodeURIComponent(segment).replace(/%2F/g, "/");
  return `https://archive.org/download/${escape(identifier)}/${escape(name)}`;
}

/** Ether's answer for a blob that is not in the cache (evicted or never written), not a transient fault. */
export function blobGone(caught: unknown): boolean {
  return /not found/i.test(String((caught as { message?: unknown } | null)?.message ?? caught));
}

/**
 * Whether a game may be answered by an archive of its title alone (`looseKey`). Not a Romhacking.net
 * result: its name is the scan's, and a set's archive of the same title is another translation or
 * version (live, 0.60.177: `[T-En by Phil v1.0]` for one of a different SHA-1, a 6.9 MB `[T-Pt …]` for
 * an English 4 MB one), which Ether refuses, so the play answered 503 where the job would have patched
 * the file (ADR-0105). Its own name key and its SHA-1 still find a set's copy of the same file.
 */
function titleAloneMayAnswer(names: readonly string[]): boolean {
  // @full-only
  return !names.some(isRomhackingName);
  // @end-full
  // @marketplace return names.length > 0;
}

/**
 * The best archive in the platform's index for this item.
 *
 * **The newest build usually wins**, which is the index's own order, because a set republished after
 * a re-dump is the one whose hashes the catalogue agrees with. A `.zip` used to be preferred
 * outright, on the belief that only ZIP could be opened; that stopped being true in Ether v0.3.12
 * (#502), so the preference is gone and the freshest archive is taken as-is.
 */
export async function indexedArchive(
  host: Host,
  platformSlug: string,
  title: string,
  wanted: string,
  /** Asked before each bucket read; `false` stops with `"out-of-time"` rather than start one. */
  mayRead: () => boolean = () => true,
  /** The file is one of a multi-file set's: its archive is a ZIP before a 7z (`best`, ADR-0059). */
  ofSet = false,
  /** The kind of release the catalogue stored for the game (`StoredGame.kind`), absent for a plain game. */
  kind: ReleaseKind | null = null,
  /** The game's MAME short names (`softwareListNames`), on a platform that reads a software list (ADR-0108). */
  setNames: readonly string[] = [],
): Promise<{ identifier: string; name: string; url: string; size: number } | "out-of-time" | null> {
  if (!platformSlug) return null;

  // **A software list's per-game ZIP by the game's short name** (ADR-0108): its identity in the list,
  // which no title matches (`animllnd.zip` for `Animal Land (Japan)`). The bytes are checked as any copy's.
  for (const name of setNames) {
    if (!mayRead()) return "out-of-time";
    const indexer = new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
    const found = (await indexer.candidates(platformSlug, nameKey(name), new BlobStore(host, LIBRARY_KEY))).find((archive) => softwareListArchive(archive, [name]));
    if (found !== undefined) return { identifier: found.identifier, name: found.name, url: archiveUrl(found), size: found.size };
  }

  // **The file's own name first.** A TOSEC-named disc (`World Series Baseball v1.003 (1995)(Sega)(US)
  // [!][SATURN81109 P1H].cue`) keys apart from its title, and the title's key also files every
  // Redump copy of the game: on 0.60.164 the title found a 1G1R set's `… (USA).zip`, whose
  // cue is not TOSEC's, and the set was refused without the TOSEC-ISO
  // archive named exactly like the file being tried. Where the two keys agree nothing changes. A
  // track's TOSEC tag (`(Track 1 of 2)`) is dropped, since the archive is named for the disc.
  const own = wantedKeys("", wanted.replace(/\s*\(Track \d+ of \d+\)/i, ""));
  const keys = new Set([...own, ...wantedKeys(title, wanted)]);

  // **One bucket read per key, not the whole index.** A resolve has a few seconds of guest
  // budget, and loading the platform's entire index to answer one question did not fit: measured
  // cold at **5.7 s** for `atari2600`, against 25 ms once the parse was cached. The bucket holds
  // 1/16 of the platform, so this path stays comfortably inside the budget even on a server that
  // is busy rebuilding its catalogue.
  const indexer = new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
  // The names go with the key because every region of a game shares it: without them the lookup
  // cannot tell `Captain Quazar (USA)` from `(Japan)`, and answered with whichever was smaller.
  const names = [title, wanted].filter((name) => name !== "");
  for (const key of keys) {
    if (!mayRead()) return "out-of-time";
    const found = await indexer.lookup(platformSlug, key, new BlobStore(host, LIBRARY_KEY), names, ofSet, kind);
    if (found !== null) {
      return { identifier: found.identifier, name: found.name, url: archiveUrl(found), size: found.size };
    }
  }
  // **Then by title alone** (`looseKey`): the same game under another convention's tags, a TOSEC name
  // against a No-Intro set, or a DAT version that writes languages the catalogue's does not. Which
  // copy is `nameScore`'s choice, and Ether refuses a wrong dump by the declared digest.
  if (!titleAloneMayAnswer(names)) return null;
  for (const loose of new Set(names.map((name) => looseKey(name)))) {
    if (loose === "") continue;
    if (!mayRead()) return "out-of-time";
    const found = await indexer.lookupLoose(platformSlug, loose, new BlobStore(host, LIBRARY_KEY), names, ofSet, kind);
    if (found !== null) {
      return { identifier: found.identifier, name: found.name, url: archiveUrl(found), size: found.size };
    }
  }
  if (keys.size > 0) {
    // Buckets answered "no". That is a real miss: `writeBuckets` runs on every build, so there is
    // no key the bucket scan could have missed. Nothing more to try without loading the whole
    // index, which is what this function exists to avoid.
    return null;
  }
  return null;
}
