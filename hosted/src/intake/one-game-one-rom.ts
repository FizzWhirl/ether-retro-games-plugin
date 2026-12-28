// 1G1R: one game, one ROM — collapse a platform's regional variants to one entry.
//
// ## Why this lives in publish and not in ingest
//
// Hiding a record at ingest would make it unresolvable, and undoing the choice would mean
// rebuilding the index. Publish is the reversible boundary: the stored record survives, only
// what the console sees changes, and turning the setting off restores the full set on the next
// publish. That is the same reasoning that already put the availability gate here.
//
// ## Why the grouping key is the title, not a DAT field
//
// The 1G1R lists the launch sets publish are per-region releases of No-Intro sets, and No-Intro
// carries no parent/child relation — the region lives in the title's parenthetical. MAME-style
// DATs do have `cloneof`/`romof`, and OpenVGDB has `romParent`, but neither covers No-Intro,
// which is the bulk of this catalogue. So grouping uses `parseQualifiers`, which already
// strips `(USA)` / `(Rev 1)` / `(En,Fr)` to a bare title and returns the region — the same
// function the catalogue already uses to record regions, so the two cannot disagree.
//
// ## Why an unmatched group still keeps one member
//
// If every member of a group names a region outside the operator's list, dropping the group
// would delete games from a library over a region nobody thought about. Keeping the best of an
// unwanted region is the smaller failure, so a group is never emptied.

import { lately } from "../remembered.ts";
import * as titles from "../sources/titles.ts";
import type { CloneMatcher, MovedRelease } from "../sources/clonelists.ts";
import { HASHEOUS_GROUP } from "../sources/hasheous.ts";
import { FIRMWARE_RULE_REVISION } from "./firmware.ts";
import { DEFAULT_LISTED, EVERY_KIND, listedFingerprint, type ReleaseKind } from "../sources/release-kinds.ts";

// One game's keys and rank ask the same few names again and again: its title's languages five times, its
// file's name folded twice. A third of the time 1G1R took to read a game.
const languagesIn: (title: string) => readonly string[] = lately(titles.languagesIn);
const regionsIn: (title: string) => readonly string[] = lately(titles.regionsIn);
const parseQualifiers = lately(titles.parseQualifiers);

/** A parenthetical group, matching `titles.ts`. */
const PARENTHETICAL = /\(([^()]*)\)/g;

/** Variants that are a different product rather than a different regional pressing. */
// `Trial` and its Japanese `Taikenban` are demos: measured on NDS (2026-11-26), `Ace Attorney
// Investigations - Miles Edgeworth - Trial Edition` was kept over the game.
const NOT_A_RELEASE = /\b(proto|prototype|beta|demo|sample|preview|kiosk|trial|taikenban)\b/i;
/** A dated build Hasheous names without its `(Beta)`; TOSEC's date is a release's, its publisher against it. */
const DATED_BUILD = /\(\d{4}-\d{2}-\d{2}\)(?!\()/;

/**
 * Where a dump's own quality marker places it: verified first, then good, then everything else.
 *
 * **ADR-0012 specified this tie-break and the code never implemented it**, so a `baddump` could win
 * over a `verified` copy of the same region — the DAT states which dump is trustworthy and we
 * ignored it.
 *
 * It ranks *below* region on purpose, unlike igir, which puts verified/good above language and
 * region. The operator's region list says which release they want; the status says whether that
 * release's file is a sound dump. Promoting status above region would let a verified Japanese dump
 * beat the USA one they asked for, which is the one promise this setting must not break.
 *
 * An absent status ranks with `good` rather than after it: most No-Intro records carry no status at
 * all and are not suspect, so treating silence as bad would reorder almost every catalogue.
 */
function statusRank(status: string | undefined): number {
  const value = (status ?? "").trim().toLowerCase();
  if (value === "verified") return 0;
  if (value === "baddump" || value === "nodump" || value === "bad") return 2;
  return 1;
}

/**
 * Every region, in the default order: the English-speaking ones first, then Japan and the rest. The
 * setting starts with all of them, so the owner only reorders; a list missing some gets the rest
 * appended in this order (`selectionFrom`), so no region is left to tie.
 *
 * `World` is not first: a `(World)` release is usually the same bytes as the USA one, so preferring
 * it would pick an equivalent file with a less familiar label. Against any other region it ranks just
 * behind the first preference (`rankOf`), wherever it sits here.
 */
export const DEFAULT_REGIONS = [
  "USA", "Europe", "World", "UK", "Australia", "Canada", "Japan", "Worldwide", "Asia", "Korea", "China",
  "Hong Kong", "Taiwan", "France", "Germany", "Spain", "Italy", "Netherlands", "Sweden", "Brazil", "Russia", "Unknown",
] as const;

/** What the setting resolves to for one publish. */
export interface OneGameOneRom {
  /** False when the operator has not turned it on, which is the default. */
  enabled: boolean;
  /** Region names in the operator's preference order, already trimmed and de-duplicated. */
  regions: readonly string[];
  /**
   * Language codes in the operator's preference order, capitalised as a DAT writes them (`En`).
   *
   * **Empty means no language preference, and that is the default.** The rank only applies when an
   * operator asks for it, because a preferred language outranks region: a `(USA)` release with no
   * language tag loses to a `(Europe) (En)` one. That is the right answer for someone who asked for
   * English and a surprise for someone who did not, so it never happens unasked.
   */
  languages: readonly string[];
  /**
   * Leave out a game whose kept release is known not to suit the owner (`readable`): no release, and no
   * fan translation, in their regions or languages. Off by default; a game whose language nothing
   * states stays listed.
   */
  readableOnly?: boolean;
  /**
   * **Between an official release and a fan translation (an undub included) in a language the owner
   * reads, the official one wins** (`translationRank`). On unless the owner turns it off; off, the fan
   * work wins instead. Either way a release in a language the owner reads beats one in a language
   * they do not, a translation of more discs stands beside the release kept (`fullerTranslations`),
   * and absent means on.
   */
  preferOfficial?: boolean;
  /**
   * **A complete edition stands for the games it holds** (`preferEditions`): a release retool's list says
   * has all of a game and more replaces it. Off by default, since the two are sold as different games and
   * an owner looking for the original would find it gone.
   */
  preferComplete?: boolean;
  /**
   * The kinds of release the owner lists (`release-kinds.ts`). The catalogue holds every kind; a game
   * of another kind is left out of the publish before 1G1R chooses, with 1G1R on or off (ADR-0076).
   * Absent means a fresh install's choice.
   */
  listed?: ReadonlySet<ReleaseKind>;
}

/** The kinds a selection lists: the owner's choice, or a fresh install's. */
export function listedOf(selection: OneGameOneRom): ReadonlySet<ReleaseKind> {
  return selection.listed ?? DEFAULT_LISTED;
}

/** Where `rankOf` puts `translationRank`, which `readable` reads. */
const SUITS_AT = 2;
/** Where `rankOf` puts whether a release is a complete edition; what comes before it, an edition must match. */
const EDITION_AT = 4;

/** Whether a kept release, by its rank, may stay listed when the owner keeps only what they can read. */
export function readable(rank: readonly number[]): boolean {
  return (rank[SUITS_AT] ?? 0) < 2;
}

/** Read the setting, tolerating every way it can be absent or malformed. */
export function selectionFrom(value: unknown): OneGameOneRom {
  const off: OneGameOneRom = { enabled: false, regions: DEFAULT_REGIONS, languages: [], readableOnly: false };
  if (typeof value !== "object" || value === null) return off;
  const block = value as { oneGameOneRom?: unknown };
  const raw = block.oneGameOneRom;
  if (typeof raw !== "object" || raw === null) return off;

  const { enabled, regions, languages, readableOnly, preferOfficial, preferComplete, listed } = raw as {
    enabled?: unknown;
    regions?: unknown;
    languages?: unknown;
    readableOnly?: unknown;
    preferOfficial?: unknown;
    preferComplete?: unknown;
    listed?: unknown;
  };
  // The kinds listed hold whether or not 1G1R is on: they say which games exist for the owner at all.
  const kinds: ReadonlySet<ReleaseKind> = Array.isArray(listed)
    ? new Set(listed.filter((kind): kind is ReleaseKind => typeof kind === "string" && EVERY_KIND.has(kind as ReleaseKind)))
    : DEFAULT_LISTED;
  if (enabled !== true) return { ...off, listed: kinds };

  const list: string[] = [];
  // The owner's order first, then every region they left out in the default order.
  const given = Array.isArray(regions) ? [...regions, ...DEFAULT_REGIONS] : [...DEFAULT_REGIONS];
  {
    for (const entry of given) {
      if (typeof entry !== "string") continue;
      const region = entry.trim();
      // Case-insensitive de-duplication: `usa` and `USA` are one preference, and keeping both
      // would make the rank of the second unreachable.
      if (region !== "" && !list.some((seen) => seen.toLowerCase() === region.toLowerCase())) {
        list.push(region);
      }
    }
  }
  const langs: string[] = [];
  if (Array.isArray(languages)) {
    for (const entry of languages) {
      if (typeof entry !== "string") continue;
      const code = entry.trim();
      // Case-insensitive dedupe, same as regions: `en` and `En` are one preference.
      if (code !== "" && !langs.some((seen) => seen.toLowerCase() === code.toLowerCase())) {
        langs.push(code.charAt(0).toUpperCase() + code.slice(1).toLowerCase());
      }
    }
  }
  return {
    enabled: true,
    regions: list,
    languages: langs,
    readableOnly: readableOnly === true,
    preferOfficial: preferOfficial !== false,
    preferComplete: preferComplete === true,
    listed: kinds,
  };
}

/** A stable fingerprint of the selection, for the "nothing changed" check in publish. */
export function selectionFingerprint(selection: OneGameOneRom): string {
  // The firmware rule (`firmware.ts`) also decides which games are published, with 1G1R on or off.
  // And the kinds of release listed (ADR-0076), with 1G1R on or off.
  const kinds = `:kinds=${listedFingerprint(listedOf(selection))}`;
  if (!selection.enabled) return `off:fw${FIRMWARE_RULE_REVISION}${kinds}`;
  const regions = selection.regions.map((region) => region.toLowerCase()).join("|");
  const languages = selection.languages.map((code) => code.toLowerCase()).join("|");
  // Part of the fingerprint or changing it would not republish: the publisher skips a platform
  // whose selection fingerprint is unchanged, so an added input that is not hashed here is an input
  // that silently does nothing.
  return `on:r${RANKING_REVISION}:${regions}:lang:${languages}${selection.readableOnly === true ? ":readable" : ""}${selection.preferOfficial === false ? ":fan" : ""}${selection.preferComplete === true ? ":complete" : ""}:fw${FIRMWARE_RULE_REVISION}${kinds}`;
}

/**
 * The revision of the ranking and grouping rules (`rankOf`, `groupKeysOf`): part of the fingerprint,
 * so a change to how releases rank or group republishes the platforms chosen under the old rules.
 *
 * | 2 | 2026-11-23: a World release ranks just behind the first preference |
 * | 3 | 2026-11-23: any of the curated list, Hasheous's game and the folded title joins two releases |
 * | 4 | 2026-11-24: a prototype, beta or demo ranks behind every real release |
 * | 5 | 2026-11-24: the newest revision ranks first, not the first release |
 * | 6 | 2026-11-25: editions, TOSEC dumps and spellings of a game group together; sound dumps and plain |
 * |   | releases rank first (`groupKey`, `dumpFlagRank`, `editionTags`) |
 * | 7 | 2026-11-26: a DAT's sets join on their titles too, a game groups by its file's name as well, one |
 * |   | disc two dump lists name apart joins by size, and a plus sign is kept (`groupKeysOf`, `sameDisc`) |
 * | 8 | 2026-11-26: `&` reads as `and` (`fold`) |
 * | 9 | 2026-11-26: a same-sized disc whose name goes on with a number is a sequel (`SEQUEL`) |
 * | 10 | 2026-11-26: articles, Roman numerals, possessives and brands fold away (`wordsIn`); more version |
 * |    | spellings (`TOSEC_VERSION`, `REV_SUFFIX`); a DAT's set joins on its file's name and size |
 * | 11 | 2026-11-26: a size shared by more than two discs joins nothing (`sameDisc`); among equals the |
 * |    | release named as its own file ranks first (`namedAsFile`) |
 * | 12 | 2026-11-26: `A` and `An` fold away at the start of any part of a name (`wordsIn`) |
 * | 13 | 2026-11-26: a possessive with or without its apostrophe, every version in a name, and an |
 * |    | edition written as the name's last part (`POSSESSIVE`, `VERSIONS`, `EDITION_SUFFIX`); a trial is a demo |
 * | 14 | 2026-11-26: a person a name leads with (`NAMED_FOR`), and a file name of two letters is a key |
 * | 15 | 2026-11-26: `Ver. 1.6` is a version, and so is a bare one ending a name with no tags (`BARE_VERSION`) |
 * | 16 | 2026-12-09: a fan translation stands for a game only when no official release suits, judged with |
 * |    | retool's language metadata (`translationRank`, at `SUITS_AT`) |
 * | 17 | 2026-12-10: only a number, letter or numeral makes a part (`PART`): FDS's `(Disk Writer)` is a rewrite |
 * | 18 | 2026-12-14: the region order decides, and a language the owner reads only breaks a tie within it |
 * | 19 | 2026-12-18: a translation of more discs than the official release kept stands beside it |
 * |    | (`fullerTranslations`): Ace Combat 3 (USA) is one disc, the translated Japanese release two |
 * | 20 | 2026-12-18: a release whose title names no region or language is judged by its file's name |
 * |    | (`languageTitle`); an undub is a fan work in English (`fanLanguage`); the owner may prefer fan |
 * |    | work to an official release in a language they read (`preferOfficial`) |
 * | 21 | 2026-12-18: a re-release (Evercade, Virtual Console, a collection) ranks behind the original in a |
 * |    | language the owner reads, before region (`reissueRank`) |
 * | 22 | 2026-12-18: a release's own language tags decide whether it suits also for an owner who listed no |
 * |    | language (their first region's is read): `(Europe) (Fr,De)` no longer suits an English reader by |
 * |    | region and beat `(Japan) [T+Eng]` (`suitsSelection`, `translationRank`) |
 * | 23 | 2026-12-19: an arcade set's region with what MAME and FinalBurn Neo write after it (`USA |
 * |    | 940125`, `US set 1`, `Asia TW 940412`), their short names (`US`, `Euro`, `Hispanic`) and a set of |
 * |    | two (`World/US`) are regions (`regionOf` in `titles.ts`): arcade kept Tower of Doom's Japan set |
 * |    | over its USA ones, its regions read as none |
 * | 24 | 2026-12-20: a pack member the set index finds by name is held when its own name is this game's |
 * |    | (`heldByName` in `sourced.ts`): judged by its path in the pack, none was, so `preferSourced` swapped |
 * |    | no release for a pack-held sibling |
 * | 25 | 2026-12-20: a TOSEC name is held for a catalogue of another convention when its title, publisher and |
 * |    | country agree (`confidentMatch` in `trusted.ts`): read whole, its year and publisher made it another |
 * |    | title, so no ZX Spectrum game was held by name |
 * | 26 | 2026-12-20: a TOSEC-ISO archive is judged by its own name, not its folders (now `ownName` in |
 * |    | `trusted.ts`): read with `Saturn/Games/[ISO]/` as part of its title, none was held by name |
 * | 27 | 2026-12-20: an archive in its system's set folder (`Sega - 32X/`) is judged by its own name too |
 * |    | (`ownName` in `trusted.ts`): 39 more 32X games held by name |
 * | 28 | 2026-12-24: a dated build with no `(Beta)` ranks as one (`DATED_BUILD`): `Doom (1994-09-09)` |
 * | 29 | 2026-12-25: a disc whose files are fewer than its tracks ranks behind every whole one (`lacksTracks`) |
 * | 30 | 2026-12-28: a release the curated list makes an exception of joins the game it is, not the one it |
 * |    | is named for (`movedTo`); among equals in language and region, the release RetroAchievements |
 * |    | supports ranks first (`supports`) |
 */
export const RANKING_REVISION = 30;

/**
 * The group a candidate belongs to: the DAT's own set name when it has one, else the title.
 *
 * A clone names its parent by **set name** (`cloneof="addfam"`), and the parent's own row has no
 * `cloneOf` — so the two only meet if the parent contributes its set name too. That is why the
 * record carries both: `setName` is the parent's identity and `cloneOf` is the clone's pointer to
 * it, and the bucket is the set either way.
 *
 * Titles remain the fallback because No-Intro and Redump publish no set names at all.
 */
export function groupKeysOf(candidate: OneGameOneRomCandidate, cloneGroups?: CloneMatcher, parsed?: Parsed): string[] {
  const set = candidate.cloneOf !== undefined && candidate.cloneOf !== "" ? candidate.cloneOf : candidate.setName;
  const fromDat = set !== undefined && set !== "" && !set.startsWith(HASHEOUS_GROUP);

  // **Every naming convention gets a say, and any one of them joins two releases.** A DAT's own parent
  // link (MAME's `cloneof`) joins its clones, but it is not the only say: measured live (2026-11-26),
  // MAME's softlists file one game as two parent sets (`Othello (Japan, Pony Canyon)` and `(Japan,
  // Sony, alt)`, `C-64 Diagnostic` and `C64 Diagnostic`), each listed twice while the set was alone. The
  // curated list states the relation where the title only implies it (no amount of parsing
  // connects `Baby T-Rex` to `Agro Soar`); Hasheous files a game's dumps together under its own
  // name; the folded title catches the rest. Measured 2026-11-23: ranking Hasheous's grouping ahead
  // of the curated list, as an authority, split `Super Mario Land 2 - 6 Golden Coins` from
  // `6-tsu no Kinka`, which Hasheous keeps as two games and retool's list joins. The list is given
  // the full title, because its non-`short` name types compare against exactly that.
  //
  // **Except where the curated list says a release is another game than its name** (`movedTo`): `Adventures of
  // Lolo (Japan)` is the game sold elsewhere as `Adventures of Lolo 2`. Everything below reads the name, or
  // comes from a source that did, so none of it may join the release back to the game it is not.
  const moved = cloneGroups?.movedTo?.(candidate.title) ?? movedByFile(candidate, cloneGroups);
  if (moved !== null && moved !== undefined) return [`group:${moved.group}`, ...(moved.name === null ? [] : [groupKey(parseQualifiers(moved.name).base)])];

  const base = (parsed ?? parseQualifiers(candidate.title)).base;
  const keys = [groupKey(base)];
  // **A possessive is written with and without its apostrophe**: `Brian Clough's Football Fortunes`
  // beside `Brian Cloughs`, `The People's Party` beside `The Peoples Party`, while `Carol Vorderman's
  // Sudoku` sits beside `Carol Vorderman Sudoku`. Both readings are keys.
  if (POSSESSIVE.test(base)) keys.push(groupKey(base, true));
  // **A bare version after a name with no tags at all** (`Hothelp 3.1`, `MS-DOS 5.0A`) is a version.
  // With any tag the title came from a dump list, where the same shape names another game:
  // `Tantei Opera Milky Holmes 1.5 (Japan)` is not `Milky Holmes`.
  if (!/[([]/.test(candidate.title) && BARE_VERSION.test(base)) keys.push(groupKey(base.replace(BARE_VERSION, "")));
  const group = cloneGroups?.(candidate.title);
  if (group !== null && group !== undefined) keys.push(`group:${group}`);
  if (set !== undefined && set !== "") keys.push(`set:${set.trim().toLowerCase()}`);
  // **The file's own name, when it names the game.** A record's title can come from a source that
  // shortens it (`Rockman Dash 2`) while its file carries the dump list's full name (`RockMan Dash 2 -
  // Episode 2 Ooinaru Isan (Japan)`), which is what another list's copy of the disc folds to. A DAT
  // with sets names its files by chip (`dmg-n5e-0.u1`), which says nothing about the game.
  //
  // **A DAT's set file counts only with its size.** MAME's softlists name most files by chip
  // (`rex9510.bin`, shared by `Speed-Tape` and `Turbo-Disk`), and a title-like file name can still be
  // wrong (`Picture Painter` ships `picture puzzle (japan).rom`). The same name *and* size is one game:
  // `Zanac A.I. - 2nd Version` and `Zanac A.I.`, both `zanac (japan)…` at 32,768 bytes.
  const part = candidate.parts?.[0];
  const rom = part?.rom;
  if (rom !== undefined && rom !== "" && (!fromDat || /[ (]/.test(rom))) {
    const romBase = parseQualifiers(stripExtension(rom)).base;
    const sized = (key: string) => (fromDat ? `${key}@${part?.size ?? "?"}` : key);
    const key = sized(groupKey(romBase));
    // A short key is a name only when the file reads as a title (`Disney-Pixar Up (USA).iso` folds to
    // `up`); a terse one like `pp2.fdi` joined `PP Disk No. 02` to an unrelated game.
    if ((key.length >= 4 || /[ (]/.test(rom)) && key !== keys[0]) keys.push(key);
    if (POSSESSIVE.test(romBase)) keys.push(sized(groupKey(romBase, true)));
  }
  return keys;
}

/**
 * `movedTo` by its file's name, for a release whose title names no language: a record's title can leave the tags
 * out that its file carries (`Junior Brain Trainer (Europe)`, whose file says `(Fr,Nl,Sv,No,Da,Fi)`).
 */
function movedByFile(candidate: OneGameOneRomCandidate, cloneGroups?: CloneMatcher): MovedRelease | null {
  const rom = candidate.parts?.[0]?.rom;
  if (rom === undefined || languagesIn(candidate.title).length > 0) return null;
  return cloneGroups?.movedTo?.(stripExtension(rom)) ?? null;
}

/** The smallest file one disc of a game is: below it, sizes repeat across games (cartridges are powers of two). */
const DISC_BYTES = 64 * 1024 * 1024;

/** A word that numbers a game in its series: `2`, `III`. */
const SEQUEL = /^(?:[0-9]+|i{1,3}|iv|vi{0,3}|ix|x)$/;

/** A title's words: lower case, a plus sign spelled out, brackets dropped (`groupKey`'s reading). */
function wordsOf(text: string): string[] {
  return wordsIn(stripTags(parseQualifiers(text).base));
}

/** A file name without its extension: `Game (USA).iso` → `Game (USA)`. */
function stripExtension(name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, "");
}

/**
 * Whether two same-sized discs are one game that two dump lists name apart: one name's words begin the
 * other's. Measured live on PSP (2026-11-26): No-Intro's `Need for Speed - Carbon (USA)` and Redump's
 * `Need for Speed - Carbon - Own the City (USA)` are the same 894,173,184-byte disc under two names, and
 * the two lists' SHA-1s differ, so nothing but the size and the name connects them.
 */
function sameDisc(left: readonly string[][], right: readonly string[][]): boolean {
  for (const a of left) {
    for (const b of right) {
      const [short, long] = a.length <= b.length ? [a, b] : [b, a];
      if (short.length < 2 || !short.every((word, at) => long[at] === word)) continue;
      // **A number after the shared words is a sequel, not a subtitle.** Measured on PSP: the PC Engine
      // ports `PC Genjin`, `PC Genjin 2` and `PC Genjin 3` are each exactly 110,985,216 bytes.
      const next = long[short.length];
      if (next === undefined || !SEQUEL.test(next)) return true;
    }
  }
  return false;
}

/** A title's `parseQualifiers` answer, computed once per game. */
type Parsed = ReturnType<typeof parseQualifiers>;

/** The group key from a title's base (`parseQualifiers(title).base`). */
function groupKey(base: string, keepPossessive = false): string {
  return keepPossessive ? foldedName(base, true) : plainKey(base);
}

const plainKey = lately((base) => foldedName(base, false));

function foldedName(base: string, keepPossessive: boolean): string {
  // **A language tag is a property of a pressing, not of which game this is**, and the same holds
  // for an edition, a TOSEC year, publisher and dump flag. Measured over the published catalogue
  // (2026-11-25): editions beside their game kept 570 PS2, 194 PSX and 190 PSP titles listed twice
  // (`(Genteiban)`, `(Controller Set)`, `(Rerelease)`, `(3D Compatible)`, `(Minis)`), and TOSEC's
  // `(year)(publisher)[flags]` kept every alternate dump, crack, hack and trainer of a computer game
  // as a game of its own (7,304 Amiga titles, 925 Amstrad CPC, 714 VIC-20). So every parenthetical
  // and bracket goes, **except a part marker**: the discs or tapes of one game are never versions of it.
  //
  // **Then punctuation and case are folded**, because two naming groups spell one game apart:
  // `Panzer Dragoon II - Zwei` and `Panzer Dragoon II Zwei`, `Vol.1` and `Vol. 1`.
  if (base.indexOf("(") < 0 && base.indexOf("[") < 0) return fold(stripVersion(base), keepPossessive);
  return fold(stripTags(base), keepPossessive) + partMarkers(base);
}

/** A name's part markers (`(Disc 2)`), folded, or "" for a game in one part. */
function partMarkers(name: string): string {
  let parts = "";
  for (const match of name.matchAll(PARENTHETICAL)) {
    const group = (match[1] ?? "").trim();
    if (PART.test(group)) parts += `|${fold(group)}`;
  }
  return parts;
}

/**
 * A title with every bracket and parenthetical removed, and anything after one left open: a TOSEC name
 * with a typo, `K-razy Antiks (1982)(CBS)(PAL][6000]`, otherwise kept `PAL` as part of the game's name.
 */
function stripTags(base: string): string {
  return base
    .replace(/\[[^\]]*\]/g, " ")
    .replace(PARENTHETICAL, " ")
    .replace(/[([].*$/, " ")
    .replace(VERSIONS, " ")
    .replace(REVISIONS, " ")
    .replace(EDITION_SUFFIX, " ");
}

/** A possessive `'s`, which some lists write without its apostrophe. */
const POSSESSIVE = /['\u2019]s\b/;

/**
 * An edition written as the name's last part rather than a tag: `Dragon Ball Z - Budokai 3 -
 * Collector's Edition`, `NBA 2K12 - Game of the Year Edition`, `Tales of Phantasia - Full Voice Edition`.
 *
 * **Only editions that repackage the same game.** Any `- … Edition` was measured on PS2 to join
 * different games: `Who Wants to Be a Millionaire - 2nd Edition` and `- Party Edition`, `Monster Trux
 * Extreme - Offroad Edition` and `- Arena Edition`, and `Street Fighter II' - Champion Edition`.
 */
const EDITION_SUFFIX =
  /\s+-\s+(?:collector['\u2019]?s|limited|special|deluxe|premium|game of the year|goty|platinum|complete|definitive|black|trial|full voice)\s+edition\s*$/i;

/** A title without a version written after it (`TOSEC_VERSION`, `REV_SUFFIX`). */
function stripVersion(text: string): string {
  return text.replace(VERSIONS, " ").replace(REVISIONS, " ").replace(EDITION_SUFFIX, " ");
}

/** Accents removed, only when there are any: normalising every ASCII title was most of the key's cost. */
function foldAccents(text: string): string {
  return /[^\x00-\x7f]/.test(text) ? text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "") : text;
}

/** A part of a multi-part game, never another version of it: `(Disc 2)`, `(Tape 1 of 4)`, `(Side B)`. */
// A number, a letter or a Roman numeral, never a word: FDS's `(Disk Writer)` is a kiosk rewrite of the
// game, and read as a part it kept 20 games listed twice (measured 2026-12-10).
const PART = /^(?:disc|disk|tape|side|part|cd|card)\s*(?:[0-9]+[a-z]?|[a-z]|[ivx]+)(?:\s+of\s+[0-9]+)?$/i;

/** A TOSEC-style version after the title: `Little Wizards v1.0 (1991)…`. */
//
// **A dot is required**, so `The Last V8` keeps its name, and anything may follow the number:
// `Octet Night v1.0r1`, `Sparta DOS X v4.39rc`.
const TOSEC_VERSION = /\s+v([0-9]+(?:\.[0-9]+)+)[a-z0-9]*(?=\s|$)/i;

/**
 * A revision written into the name rather than as a tag: `C128 Diagnostic rev 1.4`, `God Eater - Extra
 * Mission Ver. 1.6`. A `Ver.` needs a dotted number: `Ichitaro Ver.5` names the fifth Ichitaro.
 */
const REV_SUFFIX = /\s+(?:rev\.?\s*[0-9]+(?:\.[0-9]+)*|ver\.?\s*[0-9]+(?:\.[0-9]+)+)[a-z]?(?=\s|$)/i;

/** A version as the last word of a name: `Hothelp 3.3`, `MS-DOS 5.0A`. */
const BARE_VERSION = /\s+[0-9]+\.[0-9]+[a-z]?\s*$/i;

/**
 * Every version in a name, not the first: `Quarterback v5.12 & Quarterback Tools v2.0.6`. Separate
 * from the patterns above, whose `exec` must stay stateless for `rankOf`.
 */
const VERSIONS = new RegExp(TOSEC_VERSION.source, "gi");
const REVISIONS = new RegExp(REV_SUFFIX.source, "gi");

/**
 * Lower-case letters and digits only, accents removed, `&` read as `and` (`SanSan HanaHana & SanSan
 * Oasis` beside `Sansan Hanahana And Sansan Oasis`), and a plus sign spelled out: `Turbo C++` is not
 * `Turbo C`, and `Adventure +` is a different cartridge from `Adventure`.
 */
function fold(text: string, keepPossessive = false): string {
  return wordsIn(text, keepPossessive).join("");
}

/** Roman numerals a series counts with, as digits. `I` and `X` are left: `X` names games (`Mega Man X`). */
const ROMAN: Record<string, string> = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9" };

/** Publishers and studios a release's name may lead with: `Nickelodeon`, `Disney/Pixar's`. */
const BRANDS = new Set(["disney", "pixar", "disneypixar", "dreamworks", "nickelodeon"]);

/** People a release's name may lead with, as words: `Sid Meier's Civilization` beside `Civilization`. */
const NAMED_FOR = [
  ["sid", "meier"],
  ["tom", "clancy"],
];

/**
 * A name's words as the groups compare them. Measured on the published catalogue (2026-11-26), the
 * same game was listed twice for each of these: an article moved or dropped (`Eye of Typhoon, The`), a
 * Roman numeral (`Mega Man II (UK)` beside `Mega Man 2 (USA)`), a possessive (`Carol Vorderman's
 * Sudoku`), a brand in front (`Nickelodeon Teenage Mutant Ninja Turtles`), `vs.` written out, and
 * `Idolm@ster`.
 */
function wordsIn(text: string, keepPossessive = false): string[] {
  const lower = foldAccents(text)
    .toLowerCase()
    .replace(/['\u2019]s\b/g, keepPossessive ? "s" : "")
    .replace(/\+/g, " plus ")
    .replace(/&/g, " and ")
    .replace(/@/g, "a")
    // `A` and `An` open a name or a part of one, and a list may move them behind a comma: `Visit to
    // Sesame Street, A - Numbers`, `Moonbase - A Lunar Colony Simulator` beside `- Lunar Colony Simulator`.
    .replace(/(^|,|\s-\s|:)\s*an?(?=\s|$|\s*-)/g, "$1 ");
  const words: string[] = [];
  for (const raw of lower.split(/[^a-z0-9]+/)) {
    if (raw === "" || raw === "the") continue;
    words.push(ROMAN[raw] ?? (raw === "vs" ? "versus" : raw));
  }
  while (words.length > 1 && BRANDS.has(words[0]!)) words.shift();
  for (const name of NAMED_FOR) {
    if (words.length > name.length && name.every((word, at) => words[at] === word || words[at] === `${word}s`)) {
      words.splice(0, name.length);
    }
  }
  return words;
}

/**
 * How sound a TOSEC dump's flags say it is (TOSEC naming convention, "Dump info flags"): `[!]`
 * verified first, then none, then an alternate dump, then one changed from the original (fixed,
 * trained, cracked), then hacked, modified or pirated, then an overdump, then a bad dump.
 */
function dumpFlagRank(title: string): number {
  let verified = false;
  let worst = 1;
  for (const match of title.matchAll(/\[([^\]]*)\]/g)) {
    const flag = (match[1] ?? "").trim().toLowerCase();
    if (flag === "!") verified = true;
    else if (/^b[0-9]*(\s|$)/.test(flag)) worst = Math.max(worst, 6);
    else if (/^o[0-9]*(\s|$)/.test(flag)) worst = Math.max(worst, 5);
    else if (/^(h|m|p)[0-9]*(\s|$)/.test(flag)) worst = Math.max(worst, 4);
    else if (/^(cr|t|f)[0-9]*(\s|$)/.test(flag)) worst = Math.max(worst, 3);
    else if (/^a[0-9]*(\s|$)/.test(flag)) worst = Math.max(worst, 2);
  }
  return verified && worst === 1 ? 0 : worst;
}

/** A disc lacking tracks: worse than any dump {@link dumpFlagRank} knows, since even a bad one is whole. */
const LACKS_TRACKS = 7;

/** TOSEC's track number, which says how many the disc has: `(Track 01 of 19)`. */
const TRACK_OF = /\(track ([0-9]+) of ([0-9]+)\)/i;

/**
 * Whether the game has fewer track files than its own names count. TOSEC's dumps on Hasheous often list a
 * disc's data track and sheet without its audio, so no download can be made whole; read as `v1.001`, newer
 * than the plain release, such a disc hid the complete one (Saturn, 488 of 2,987 games).
 */
function lacksTracks({ parts = [] }: OneGameOneRomCandidate): boolean {
  const discs = new Map<string, { of: number; tracks: Set<number> }>();
  for (const { rom } of parts) {
    const track = TRACK_OF.exec(rom);
    if (track === null) continue;
    const number = NUMBERED_DISC.exec(rom)?.[1] ?? "";
    const disc = discs.get(number) ?? { of: Number(track[2]), tracks: new Set<number>() };
    disc.tracks.add(Number(track[1]));
    discs.set(number, disc);
  }
  return [...discs.values()].some(({ of, tracks }) => tracks.size < of);
}

/**
 * **A re-release: an original game sold again inside something else** (a collection, a mini console, a
 * download service or a reissue label). No-Intro dumps it apart from the cartridge, often as `(World)`,
 * and the dump sets that hold the cartridge often lack it: NES `Galaxian (World) (Rev 1) (Evercade)`
 * outranked `Galaxian (Japan) (En) (Rev 1)` on its region and had no source (2026-12-18). It ranks
 * behind the original in a language the owner reads, before region; on its own it is still kept.
 * `Sierra Online` is a publisher, so only a named service's `Online` counts.
 */
const REISSUE =
  /^(?:.*\b(?:virtual console|collection|anthology|compilation|museum|archives|mini|classics?|classic games)\b.*|(?:nintendo )?switch online|evercade|retro-bit|limited run games|iam8bit|sega channel|capcom town|lodgenet|np|steam|gog|gamecube|arcade archives|ps2 classic)$/i;

/** 1 for a re-release ({@link REISSUE}), 0 for the original. */
export function reissueRank(title: string): number {
  for (const match of title.matchAll(PARENTHETICAL)) {
    for (const token of (match[1] ?? "").split(",")) if (REISSUE.test(token.trim())) return 1;
  }
  return 0;
}

/**
 * How many tags a title's base (`parseQualifiers`) carries beyond its languages and parts: an edition, a
 * re-release, a bundle, a TOSEC publisher and year. Among a game's releases in one region, the plain
 * one is the game; `(Genteiban)` and `(Controller Set)` are that game with something added.
 */
function editionTags(base: string): number {
  // An edition written as the name's last part counts as one, so the plain release ranks first.
  let count = EDITION_SUFFIX.test(base.replace(PARENTHETICAL, " ").trim()) ? 1 : 0;
  if (base.indexOf("(") < 0) return count;
  for (const match of base.matchAll(PARENTHETICAL)) {
    const group = (match[1] ?? "").trim();
    if (group === "" || PART.test(group) || isLanguageGroup(group) || NOT_A_RELEASE.test(group)) continue;
    count += 1;
  }
  return count;
}

/**
 * How new a revision is, so the newest ranks first: 0 for none (the first release), `Rev 2` → 2,
 * `Rev A` → 1, `v1.1` → 1.001. The owner chose newest first (2026-11-24), as retool does: a revision
 * usually fixes the release before it. Before that the first release won, so Game Boy kept
 * `Link's Awakening (Europe)` over `(USA, Europe) (Rev 2)`.
 */
export function revisionNumber(revision: string): number {
  const rev = /^rev(?:ision)?\s+([0-9a-z]+)$/i.exec(revision.trim());
  if (rev !== null) {
    const token = rev[1]!;
    if (/^[0-9]+$/.test(token)) return Number(token);
    if (/^[a-z]$/i.test(token)) return token.toLowerCase().charCodeAt(0) - 96;
    return 0;
  }
  const version = /^v([0-9]+(?:\.[0-9]+)*)$/i.exec(revision.trim());
  if (version === null) return 0;
  let value = 0;
  let scale = 1;
  for (const part of version[1]!.split(".").slice(0, 3)) {
    value += Number(part) * scale;
    scale /= 1000;
  }
  return value;
}

/** True when every token in a parenthetical group is a language code (`En,Fr,De`). */
function isLanguageGroup(group: string): boolean {
  // Language codes are two letters each, with a script at most (`En`, `En,Fr,De`, `Zh-Hant`): anything
  // else is not one, cheaply.
  if (!/^[A-Za-z]{2}(-[A-Za-z]+)?(\s*[,+]\s*[A-Za-z]{2}(-[A-Za-z]+)?)*$/.test(group.trim())) return false;
  const tokens = group.split(",").map((token) => token.trim());
  if (tokens.length === 0) return false;
  // Reuse the title parser's own reading, so the two cannot disagree about what a language is.
  return tokens.every((token) => languagesIn(`(${token})`).length === 1);
}

/** A fan translation's language, as a DAT writes it in a 1G1R language list (`En`), or null. */
const TRANSLATION = /\[T[+-]([A-Za-z]{2,3})[^\]]*\]|\[tr\s+([a-z]{2})\b[^\]]*\]/;
export function translationLanguage(title: string): string | null {
  const match = TRANSLATION.exec(title);
  if (match === null) return null;
  return titles.languageCode(match[1] ?? match[2] ?? "");
}

/** The language a region's releases are in, for an owner who listed regions and no languages. */
const REGION_LANGUAGE: Record<string, string> = {
  usa: "En", europe: "En", world: "En", uk: "En", australia: "En", canada: "En", "new zealand": "En",
  japan: "Ja", germany: "De", france: "Fr", spain: "Es", italy: "It", brazil: "Pt", portugal: "Pt",
  korea: "Ko", china: "Zh", taiwan: "Zh", "hong kong": "Zh", russia: "Ru", netherlands: "Nl", sweden: "Sv",
};

/**
 * The languages the owner reads: theirs, else the language of their first region that has one
 * (`USA` first is English). Every region is in the order, so the order says which comes first, not
 * which are wanted; what the owner can read is taken from the top of it.
 */
function preferredLanguages(selection: OneGameOneRom): readonly string[] {
  let known = preferred.get(selection);
  if (known === undefined) preferred.set(selection, (known = languagesRead(selection)));
  return known;
}

const preferred = new WeakMap<OneGameOneRom, readonly string[]>();

function languagesRead(selection: OneGameOneRom): readonly string[] {
  if (selection.languages.length > 0) return selection.languages.map((code) => code.toLowerCase());
  for (const region of selection.regions) {
    const code = REGION_LANGUAGE[region.toLowerCase()];
    if (code !== undefined) return [code.toLowerCase()];
  }
  return [];
}

/** The owner's regions whose releases are in a language they read, in their order: what a model is told. */
export function readableRegions(selection: OneGameOneRom): string[] {
  const reads = preferredLanguages(selection);
  return selection.regions.filter((region) => {
    const code = REGION_LANGUAGE[region.toLowerCase()];
    return code !== undefined && reads.includes(code.toLowerCase());
  });
}

/** Regions whose releases suit any owner: they name every region, or none in particular. */
const ANY_REGION = new Set(["world", "worldwide", "unknown"]);

/** An undub: an English release with its original voices put back, a fan work in English. */
const UNDUB = /\[Undub\b[^\]]*\]/i;

/** A fan work's language: a translation's, English for an undub; null for an official release. */
export function fanLanguage(title: string): string | null {
  return translationLanguage(title) ?? (UNDUB.test(title) ? "En" : null);
}

/**
 * The name a release's language is read from: its title, or its file's name when the title names no
 * region and no language. A record titled from another list can be bare (`Monster Hunter XX - Double
 * Cross`, served as `Monster Hunter XX - Double Cross (Japan).3ds`): read as naming no region it
 * suited every owner, and the Japanese release outranked the game's English translation.
 */
function languageTitle(candidate: OneGameOneRomCandidate): string {
  const names = (name: string) => languagesIn(name).length > 0 || regionsNamed(name).length > 0;
  if (names(candidate.title)) return candidate.title;
  const rom = candidate.parts?.[0]?.rom;
  if (rom === undefined || rom === "") return candidate.title;
  const file = stripExtension(rom);
  return names(file) ? file : candidate.title;
}

/**
 * **Language first: a release in a language the owner reads beats one they cannot read, whatever its
 * region** (DAT study, owner's decision 7; owner, 2026-12-18). An official release with no language
 * tag is in its region's language (`REGION_LANGUAGE`): every region is in the owner's order only to
 * order them, so a Japan release does not suit an owner who reads English. 0 and 1, a release in a
 * language the owner reads: the official one first, or the fan work first when the owner turned
 * `preferOfficial` off; 2, an official release that does not suit; 3, a fan work in another language.
 * So `Mother (Japan) [T+Eng]` is kept over `Mother (Japan)` for an owner who reads English, and by
 * default a game with a USA release does not show its translation.
 */
function translationRank(candidate: OneGameOneRomCandidate, selection: OneGameOneRom, languagesOf?: (fullName: string) => string[]): number {
  const official = selection.preferOfficial === false ? 1 : 0;
  const fan = fanLanguage(candidate.title);
  if (fan !== null) return preferredLanguages(selection).includes(fan.toLowerCase()) ? 1 - official : 3;
  const title = languageTitle(candidate);
  if (suitsSelection(title, selection)) {
    // A release whose name tags no language is judged by region; its metadata can still say it is in
    // none of the languages the owner reads (theirs, or their first region's).
    const tagged = languagesIn(title);
    const known = tagged.length === 0 ? (languagesOf?.(candidate.title) ?? []) : [];
    const reads = preferredLanguages(selection);
    if (reads.length === 0 || known.length === 0) return official;
    return known.some((code) => reads.includes(code.toLowerCase())) ? official : 2;
  }
  // Its name names a region the owner did not list, but its metadata may say it is in their language.
  const known = languagesIn(title).length > 0 ? [] : (languagesOf?.(candidate.title) ?? []);
  const wanted = preferredLanguages(selection);
  return known.some((code) => wanted.includes(code.toLowerCase())) ? official : 2;
}

/** The minimum a candidate needs to be ranked. Kept structural so a test needs no store. */
export interface OneGameOneRomCandidate {
  id: number;
  title: string;
  /**
   * The set the DAT filed this under, when it published one.
   *
   * **This is the authoritative grouping, when it exists.** A clone's parent is the set the DAT
   * itself considers the same game — measured on `gameboy.xml` at `mame0289`, `addfamj` (Japan)
   * and `addfamu` (USA) are both `cloneof="addfam"` — so it beats parsing the title. No-Intro and
   * Redump publish none, which is why the title fallback stays.
   */
  cloneOf?: string;
  /** The set's own name in the DAT, which is what a clone's `cloneOf` refers to. */
  setName?: string;
  /** The DAT's quality marker for the file that would be served: `verified`, `good`, `baddump`. */
  status?: string;
  /** The game's files, the first being the one served: its name and size join the dump lists' names. */
  parts?: readonly { rom: string; size: number | null; sha1?: string; altSha1?: readonly string[] }[];
}

/**
 * Every region a title declares. `regionsIn` splits a combined tag, but it matches an allowlist, so a
 * region No-Intro does not publish is dropped there; the single parse (`parseQualifiers`) is kept as
 * a fallback so an unfamiliar name still counts rather than silently ranking last.
 */
function regionsNamed(title: string, parsedRegion: string = parseQualifiers(title).region): string[] {
  const named = [...regionsIn(title)];
  if (parsedRegion !== "" && !named.some((name) => name.toLowerCase() === parsedRegion.toLowerCase())) named.push(parsedRegion);
  return named;
}

/**
 * Whether a release suits the owner's 1G1R choice, ruled as `rankOf` ranks: **language before
 * region**. What the owner reads is their languages, else their first region's (`preferredLanguages`).
 * A release tagged with languages suits only when it is in one they read, whatever its region
 * (`(Europe) (Fr,De)` does not suit an English reader, though they listed Europe, whether they listed
 * English or USA first). A release with no language tag is judged by its region's language against
 * what the owner reads, or names every region (World). A title that names no region (TOSEC-style, or language tags alone) suits. With 1G1R off, every release does.
 *
 * 1G1R keeps the best of a game's releases even when none suits (a group is never emptied), so a
 * Japan-only game can be the release chosen for an owner who did not list Japan: a themed shelf
 * leaves it out rather than recommend a game they cannot read.
 */
export function suitsSelection(title: string, selection: OneGameOneRom): boolean {
  if (!selection.enabled) return true;
  const languages = languagesIn(title).map((code) => code.toLowerCase());
  const reads = preferredLanguages(selection);
  // **A release's own language tags decide**, also when the owner listed no language and reads their
  // first region's: judged by its region, `Galaxian (Japan) (En)` was Japanese and lost to the game's
  // Evercade re-release, and `Foo (Europe) (Fr,De)` was English and beat `Foo (Japan) [T+Eng]`.
  if (languages.length > 0 && reads.length > 0) return languages.some((code) => reads.includes(code));
  const regions = regionsNamed(title).map((name) => name.toLowerCase());
  if (regions.length === 0) return true;
  // Judged by the language a region's releases are in, against what the owner reads.
  return regions.some((name) => ANY_REGION.has(name) || (REGION_LANGUAGE[name] !== undefined && reads.includes(REGION_LANGUAGE[name]!.toLowerCase())));
}

/**
 * How much this candidate is wanted: lower is better.
 *
 * Order, per the ADR: the operator's region rank, then a release over a revision, then a real
 * release over a prototype, then the earlier record. The id tiebreak matters more than it
 * looks: without it a rebuild could pick a different winner from an unordered set and the
 * published id would change on every pass.
 */
export function rankOf(candidate: OneGameOneRomCandidate, selection: OneGameOneRom, parsed?: Parsed, cloneGroups?: CloneMatcher): number[] {
  // Parsed once per game by the caller: a plan ranks tens of thousands of titles in one call.
  const { base, region, revision } = parsed ?? parseQualifiers(candidate.title);
  // **Every region the title declares, not just the first.** `parseQualifiers` answers one name,
  // and for a combined tag it answers the *first*: `(Japan, USA)` came back as `Japan` alone, so a
  // release that also covers the preferred region ranked as if it were Japan-only and lost to
  // Europe. Measured on real SNES data: three groups kept a Europe copy while a `(Japan, USA)` one
  // existed and USA was the first preference — `Mario Paint`, `Super Metroid`, `X Zone`.
  //
  const named = regionsNamed(candidate.title, region);

  let regionRank = selection.regions.length;
  for (const name of named) {
    const at = selection.regions.findIndex((wanted) => wanted.toLowerCase() === name.toLowerCase());
    if (at >= 0 && at < regionRank) regionRank = at;
  }
  // **A World release covers every region**, so it ranks just behind the first preference: the same
  // game under that more familiar label still wins, and a release for one other region does not.
  // Ranked by its place in the list alone, `Tetris (Japan)` beat `Tetris (World)` under the default
  // order (measured live, Game Boy, 2026-11-23).
  if (named.some((name) => name.toLowerCase() === "world")) regionRank = Math.min(regionRank, 0.5);

  // **A release in a language the owner reads comes first (`translationRank`), then the region
  // order, then the language again within a region** (owner, 2026-12-14). So a Japan release ranked
  // above USA loses to the USA one for an English reader, and between two Europe releases the one
  // tagged in a language they read wins; a release with no language tag is not held back.
  const tagged = languagesIn(languageTitle(candidate)).map((code) => code.toLowerCase());
  const reads = preferredLanguages(selection);
  const languageRank = tagged.length === 0 || tagged.some((code) => reads.includes(code)) ? 0 : 1;

  // **A prototype, beta or demo loses to any real release first**, before language and region: it
  // is kept only when the game has nothing else. Ranked after the revision, a `(Proto)` with no
  // revision beat a retail `(Rev 2)`: measured live on Game Boy (2026-11-23), where retool's list
  // groups `Link's Awakening` with its DX prototype and the prototype was the one published.
  // A TOSEC title carries its version in the name (`v1.0`), not as a `(Rev 1)` tag.
  const version = revision !== "" ? revisionNumber(revision) : revisionNumber(`v${TOSEC_VERSION.exec(base)?.[1] ?? "0"}`);

  return [
    NOT_A_RELEASE.test(candidate.title) || DATED_BUILD.test(candidate.title) ? 1 : 0,
    // A bad, hacked or cracked dump never stands for a game a sound one exists of.
    // Nor does a disc the catalogue has only some tracks of.
    lacksTracks(candidate) ? LACKS_TRACKS : dumpFlagRank(candidate.title),
    translationRank(candidate, selection, cloneGroups?.languagesOf),
    reissueRank(candidate.title),
    // An edition named as its game with a tag is in the game's own group; one with a name of its own
    // stands for it in `preferEditions`.
    selection.preferComplete === true && (cloneGroups?.completes?.(candidate.title) ?? null) === null ? 1 : 0,
    regionRank,
    languageRank,
    // **The release RetroAchievements supports, among equals in language and region**: achievements work
    // only with the files it lists, often a game's first pressing and not its newest revision.
    cloneGroups?.supports === undefined || supported(candidate, cloneGroups.supports) ? 0 : 1,
    editionTags(base),
    statusRank(candidate.status),
    -version,
    // **Among equals, the release named as its own file is.** A record titled from another list can
    // carry a translated or shortened name: GameCube kept `Call of Duty - Le Jour de Gloire (USA)`
    // for the disc filed as `Call of Duty - Finest Hour (USA).iso`.
    namedAsFile(candidate, base) ? 0 : 1,
    candidate.id,
  ];
}

/** Whether RetroAchievements supports a release, by its title, its first file's name or any file's SHA-1. */
function supported(candidate: OneGameOneRomCandidate, supports: NonNullable<CloneMatcher["supports"]>): boolean {
  const parts = candidate.parts ?? [];
  const names = [candidate.title, ...(parts[0] === undefined ? [] : [stripExtension(parts[0].rom)])];
  return supports(names, parts.flatMap((part) => [...(part.sha1 ? [part.sha1] : []), ...(part.altSha1 ?? [])]));
}

/** Whether a candidate's title names the same game as its served file, or it has no file to compare. */
function namedAsFile(candidate: OneGameOneRomCandidate, base: string): boolean {
  const rom = candidate.parts?.[0]?.rom;
  if (rom === undefined || rom === "") return true;
  return groupKey(base) === groupKey(parseQualifiers(stripExtension(rom)).base);
}

/** Whether rank `left` is preferred to `right` (lower wins, position by position). */
export function better(left: readonly number[], right: readonly number[]): boolean {
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
}

/**
 * Keep one game per title, chosen by region preference.
 *
 * The result keeps the input order of the winners, so a publish is deterministic and the packed
 * index's `index` field does not churn. Set `limit` to stop early when a caller only needs the
 * count.
 */
export function oneGameOneRom<T extends OneGameOneRomCandidate>(
  games: readonly T[],
  selection: OneGameOneRom,
  cloneGroups?: CloneMatcher,
): T[] {
  if (!selection.enabled) return [...games];
  const parsedOf = games.map((game) => parseQualifiers(game.title));
  const keysOf = games.map((game, at) => groupKeysOf(game, cloneGroups, parsedOf[at]));
  const rankAt = (at: number) => rankOf(games[at]!, selection, parsedOf[at], cloneGroups);
  const groups = selection.preferComplete === true ? new Map<number, number[]>() : undefined;
  let chosen = chooseOneGameOneRom(keysOf, (at) => discOf(games[at]!), rankAt, (at) => discsOf(games[at]!) ?? undefined, (at) => fanLanguage(games[at]!.title) !== null, groups);
  if (groups !== undefined) {
    chosen = preferEditions(chosen, groups, (at) => ({ keys: keysOf[at]!, rank: rankAt(at), ...completesOf(games[at]!, selection, cloneGroups) }), () => null);
  }
  return (selection.readableOnly === true ? chosen.filter((at) => readable(rankAt(at))) : chosen).map((at) => games[at]!);
}

/**
 * What 1G1R needs of one game, worked out from that game alone: its group keys and its rank. This is
 * nearly all of 1G1R's cost (measured in Ether's QuickJS on 3DS's 5,290 games: 3.3 s of keys and
 * 3.6 s of ranks, against 7.1 s for the whole), so a publish works it out in pieces across calls
 * (`intake/publish.ts`) and makes the choice once every piece is in ({@link chooseOneGameOneRom}).
 */
export interface OneGameOneRomFacts {
  keys: string[];
  rank: number[];
  /** A one-file game of a disc's size: what {@link sameDisc} compares. */
  disc?: DiscFacts;
  /** How many numbered discs the game is, when more than one (`discsOf`). */
  discs?: number;
  /** A fan work: a translation or an undub (`fanLanguage`). */
  fan?: true;
  /** The group keys of the games a complete edition holds, for an owner who prefers those (`preferEditions`). */
  completes?: string[];
}

/** A one-file game of a disc's size, as the same-disc join reads it. */
export interface DiscFacts {
  size: number;
  title: string;
  rom: string;
}

/** {@link OneGameOneRomFacts} for one game; ranked whether or not its group turns out to need it. */
export function oneGameOneRomFacts(game: OneGameOneRomCandidate, selection: OneGameOneRom, cloneGroups?: CloneMatcher): OneGameOneRomFacts {
  const parsed = parseQualifiers(game.title);
  const disc = discOf(game);
  const discs = discsOf(game);
  return {
    keys: groupKeysOf(game, cloneGroups, parsed),
    rank: rankOf(game, selection, parsed, cloneGroups),
    ...(disc === null ? {} : { disc }),
    ...(discs === null ? {} : { discs }),
    ...(fanLanguage(game.title) === null ? {} : { fan: true as const }),
    ...completesOf(game, selection, cloneGroups),
  };
}

/** {@link OneGameOneRomFacts.completes} for one game; nothing when the owner has not asked for editions. */
function completesOf(game: OneGameOneRomCandidate, selection: OneGameOneRom, cloneGroups?: CloneMatcher): Pick<OneGameOneRomFacts, "completes"> {
  const held = selection.preferComplete === true ? (cloneGroups?.completes?.(game.title) ?? null) : null;
  if (held === null) return {};
  return { completes: [...held.groups.map((group) => `group:${group}`), ...held.names.map((name) => groupKey(parseQualifiers(name).base))] };
}

/** A disc number a file's name gives (`(Disc 2)`, `(CD 1)`). */
const NUMBERED_DISC = /\((?:disc|disk|cd)\s*([0-9]+)/i;

/** How many numbered discs a game's files are, when more than one; null for one disc, or none named. */
function discsOf(game: OneGameOneRomCandidate): number | null {
  const numbers = new Set<string>();
  for (const part of game.parts ?? []) {
    const number = NUMBERED_DISC.exec(part.rom)?.[1];
    if (number !== undefined) numbers.add(String(Number(number)));
  }
  return numbers.size > 1 ? numbers.size : null;
}

function discOf(game: OneGameOneRomCandidate): DiscFacts | null {
  const parts = game.parts;
  const size = parts?.length === 1 ? parts[0]!.size : null;
  if (size === null || size === undefined || size < DISC_BYTES) return null;
  return { size, title: game.title, rom: parts![0]!.rom };
}

/**
 * The choice itself, from each game's keys, disc and rank: the positions (in `keysOf`'s order) of the
 * one release kept per game, in order. **The one implementation of the choice**: {@link oneGameOneRom}
 * calls it with ranks worked out as needed, a publish with the ranks its pieces stored.
 */
export function chooseOneGameOneRom(
  keysOf: readonly (readonly string[])[],
  discAt: (at: number) => DiscFacts | null | undefined,
  rankAt: (at: number) => number[],
  discsAt: (at: number) => number | undefined = () => undefined,
  fanAt: (at: number) => boolean = () => false,
  /** Filled, when given, with each kept release's group of two or more: its members, best rank first. */
  groupsOut?: Map<number, number[]>,
): number[] {
  // Every key a game carries joins its group (union-find): two releases sharing any one key are one
  // game, and so is a chain of them.
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    let at = key;
    for (let up = parent.get(at); up !== undefined && up !== at; up = parent.get(at)) at = up;
    let walk = key;
    while (walk !== at) {
      const next = parent.get(walk)!;
      parent.set(walk, at);
      walk = next;
    }
    return at;
  };
  for (const keys of keysOf) {
    for (const key of keys) if (!parent.has(key)) parent.set(key, key);
    const first = root(keys[0]!);
    for (const key of keys.slice(1)) {
      const other = root(key);
      if (other !== first) parent.set(other, first);
    }
  }

  // **One disc two dump lists name apart** (`sameDisc`): only discs, compared within one size.
  const bySize = new Map<number, number[]>();
  for (let at = 0; at < keysOf.length; at += 1) {
    const disc = discAt(at);
    if (disc === null || disc === undefined) continue;
    const held = bySize.get(disc.size);
    if (held === undefined) bySize.set(disc.size, [at]);
    else held.push(at);
  }
  for (const members of bySize.values()) {
    // **A size shared by more than two images is the medium's, not the game's.** GameCube, Wii and
    // Xbox images are padded to one size per disc type, so there every pair would compare, and
    // `Resident Evil` began `Resident Evil Code Veronica X`: measured, GameCube went from 930 games to
    // 848 that way. Two images of one size is the dump lists' case (`Need for Speed - Carbon`).
    if (members.length !== 2) continue;
    const discs = members.map((at) => discAt(at)!);
    const names = discs.map((disc) => [wordsOf(disc.title), wordsOf(stripExtension(disc.rom))]);
    // The discs of one game are often the same size: a part marker must agree, or two discs would join.
    const partsOf = discs.map((disc) => partMarkers(disc.rom) + partMarkers(disc.title));
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        if (partsOf[i] !== partsOf[j] || !sameDisc(names[i]!, names[j]!)) continue;
        const a = root(keysOf[members[i]!]![0]!);
        const b = root(keysOf[members[j]!]![0]!);
        if (a !== b) parent.set(b, a);
      }
    }
  }

  // Every join is made, so each game's group is looked up once for all that follows.
  const groupOf = keysOf.map((keys) => root(keys[0]!));

  // **Ranked only where there is a choice.** Most games are alone in their group, and ranking parses
  // the title again: a group's first game is ranked when a second arrives, not before.
  const winners = new Map<string, { rank: number[] | null; at: number }>();
  for (let at = 0; at < keysOf.length; at += 1) {
    const key = groupOf[at]!;
    const held = winners.get(key);
    if (held === undefined) {
      winners.set(key, { rank: null, at });
      continue;
    }
    held.rank ??= rankAt(held.at);
    const rank = rankAt(at);
    if (better(rank, held.rank)) winners.set(key, { rank, at });
  }

  const kept = [...winners.values()].map((entry) => entry.at);
  if (groupsOut !== undefined) {
    const members = new Map<string, number[]>();
    for (let at = 0; at < keysOf.length; at += 1) {
      const key = groupOf[at]!;
      const held = members.get(key);
      if (held === undefined) members.set(key, [at]);
      else held.push(at);
    }
    for (const [key, group] of members) {
      if (group.length < 2) continue;
      const ranked = group.map((at) => ({ at, rank: rankAt(at) }));
      ranked.sort((a, b) => (better(a.rank, b.rank) ? -1 : better(b.rank, a.rank) ? 1 : 0));
      ranked.forEach((member, index) => (group[index] = member.at));
      groupsOut.set(winners.get(key)!.at, group);
    }
  }
  for (const at of fullerTranslations(groupOf, winners, rankAt, discsAt, fanAt)) kept.push(at);
  return kept.sort((a, b) => a - b);
}

/**
 * **A kept release no source holds gives way to its best sibling one does** (owner, 2026-12-18): Galaxian's
 * Evercade re-release outranked a cartridge dump in English, and Popeye's USA release, which no set holds,
 * a Japanese one that is. The sibling must be as much a release as the kept one (no prototype or worse
 * dump for a retail one) and in a language the owner reads, or no further from it. `hasSource` answers
 * null when it cannot say (a set of several files, no time left), and nothing changes then.
 */
export async function preferSourced(
  kept: readonly number[],
  groups: ReadonlyMap<number, readonly number[]>,
  rankAt: (at: number) => number[],
  hasSource: (at: number) => Promise<boolean | null>,
): Promise<number[]> {
  const out = new Set(kept);
  for (const [winner, group] of groups) {
    if (!out.has(winner) || (await hasSource(winner)) !== false) continue;
    const held = rankAt(winner);
    for (const at of group) {
      if (at === winner || out.has(at)) continue;
      const rank = rankAt(at);
      if (rank[0]! > held[0]! || rank[1]! > held[1]! || !(readable(rank) || rank[SUITS_AT]! <= held[SUITS_AT]!)) continue;
      if ((await hasSource(at)) !== true) continue;
      out.delete(winner);
      out.add(at);
      break;
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * **A kept complete edition takes the place of the games it holds** (`preferComplete`). Decided after every
 * game has its release, not by joining the two: an edition often holds several games, and joined, one
 * that does not suit the owner would leave only one of them.
 *
 * The edition must be no worse than the game it replaces in anything that comes before region (a sound release, in
 * a language the owner reads). `hasSource` must not say that nothing holds it, nor be unsure of it while it
 * knows of a copy of the game.
 */
export function preferEditions(
  kept: readonly number[],
  groups: ReadonlyMap<number, readonly number[]>,
  factsAt: (at: number) => Pick<OneGameOneRomFacts, "keys" | "rank" | "completes">,
  hasSource: (at: number) => boolean | null,
): number[] {
  const facts = new Map(kept.map((at) => [at, factsAt(at)]));
  const editions = kept.filter((at) => (facts.get(at)!.completes?.length ?? 0) > 0 && hasSource(at) !== false);
  if (editions.length === 0) return [...kept];

  const groupOf = new Map<number, readonly number[]>();
  for (const group of groups.values()) for (const at of group) groupOf.set(at, group);
  const byKey = new Map<string, Set<number>>();
  for (const at of kept) {
    for (const member of groupOf.get(at) ?? [at]) {
      for (const key of (facts.get(member) ?? factsAt(member)).keys) byKey.set(key, (byKey.get(key) ?? new Set()).add(at));
    }
  }

  /** Each game replaced, and the edition standing for it. */
  const replacedBy = new Map<number, number>();
  for (const edition of editions) {
    const { rank, completes = [] } = facts.get(edition)!;
    for (const game of completes.flatMap((key) => [...(byKey.get(key) ?? [])])) {
      if (game === edition || replacedBy.has(game) || (groupOf.has(game) && groupOf.get(game) === groupOf.get(edition))) continue;
      const replaced = facts.get(game)!.rank;
      // Each by itself: compared in order, an unreadable edition stood for a prototype the owner could read.
      if (rank.slice(0, EDITION_AT).some((value, index) => value > replaced[index]!)) continue;
      if (hasSource(game) === true && hasSource(edition) !== true) continue;
      // Two lists' editions that hold each other must not both go.
      let standing: number | undefined = edition;
      while (standing !== undefined && standing !== game) standing = replacedBy.get(standing);
      if (standing === undefined) replacedBy.set(game, edition);
    }
  }
  return kept.filter((at) => !replacedBy.has(at));
}

/**
 * **A translation of more discs than the official release kept for its game stands beside it**: the
 * localization left out what the translation keeps. Ace Combat 3 - Electrosphere (USA) is one disc
 * with most of the story cut; the translated Japanese release is two, and ranked as a translation it
 * lost to the USA one (`translationRank`), leaving only its AppenDisc, a game of its own, listed. One
 * per group, the best of the translations into a language the owner reads that are sound releases.
 */
function fullerTranslations(
  groupOf: readonly string[],
  winners: ReadonlyMap<string, { rank: number[] | null; at: number }>,
  rankAt: (at: number) => number[],
  discsAt: (at: number) => number | undefined,
  fanAt: (at: number) => boolean,
): number[] {
  const fuller = new Map<string, { rank: number[]; at: number }>();
  for (let at = 0; at < groupOf.length; at += 1) {
    const discs = discsAt(at);
    if (discs === undefined) continue;
    const key = groupOf[at]!;
    const kept = winners.get(key)!;
    if (kept.at === at || discs <= (discsAt(kept.at) ?? 1)) continue;
    if (fanAt(kept.at) || !fanAt(at)) continue;
    const rank = rankAt(at);
    if (rank[0] !== 0 || rank[1]! > 1 || !readable(rank)) continue;
    const held = fuller.get(key);
    if (held === undefined || better(rank, held.rank)) fuller.set(key, { rank, at });
  }
  return [...fuller.values()].map((entry) => entry.at);
}
