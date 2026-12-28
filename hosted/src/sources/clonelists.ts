import type { KvService } from "../host.ts";
import { originalTitle } from "./release-kinds.ts";
import { utf8Decode, utf8Encode } from "./bytes.ts";
import { languagesIn, regionsIn } from "./titles.ts";

// Retool's clone lists: hand-curated regional groupings, per platform.
//
// **Why these and not DAT-o-MATIC.** DAT-o-MATIC is authoritative and its licence permits reuse,
// but fetching it needs a CSRF token, a multipart POST, and a ZIP the guest cannot inflate — and
// exceeding its declared one-request-per-five-seconds rate earns a **three-day ban on the whole
// network**. That last part is disqualifying for a feature that runs inside other people's homes.
// `unexpectedpanda/retool-clonelists-metadata` is a **plain JSON file per platform on GitHub**, so
// one GET replaces the whole dance: no session, no rate ceiling we can plausibly hit, no archive to
// open. It is BSD-3-Clause, which is compatible with this plugin's MIT.
//
// **What it is not.** These lists are curation, not the DAT's parent field: they exist because
// No-Intro's sets have no parent/clone data at all, so humans wrote down the groups worth merging.
// The Amiga list has two groups; the Atari 2600 list has hundreds. That is the honest coverage, and
// it is exactly the shape of the gap — the platforms our MAME softlists do not cover.
//
// Schema (validated against the real files, not from prose):
//
//   { "description": { "name": "Atari - Atari 2600 (No-Intro)", "lastUpdated": … },
//     "variants": [ { "group": "Air Raiders",
//                     "titles": [ { "searchTerm": "Air Raiders" },
//                                 { "searchTerm": "Bogey Blaster", "priority": 2 } ] } ] }
//
// A `group` is the canonical name; every `searchTerm` in it names the same game. `priority` is
// retool's own ordering hint, kept because it says which of several names the curator prefers.
//
// Two more parts of a list are read (retool's `docs/contribute-clone-lists-variants-filters.md`):
//
// - A title's `filters` state exceptions: `Adventures of Lolo` released in Japan is `Adventures of
//   Lolo 2` elsewhere ({@link CloneRule}).
// - A variant's `supersets` name the releases that hold all of the game and more, such as a complete
//   edition ({@link CloneEdition}). They are other games unless the owner prefers them (`preferComplete`).
//
// Its `compilations` are not read: a collection never stands for the games in it.

/** Attribution and provenance, rendered where the plugin states its sources. */
export const CLONE_LIST_SOURCE = {
  repo: "unexpectedpanda/retool-clonelists-metadata",
  licence: "BSD-3-Clause",
  /**
   * The commit read when the built catalogue names none ({@link cloneListRef}). **Never `main`**: a list
   * decides which releases are one game, so an upstream edit must not reorganise every install's games
   * overnight. The catalogue build tries a newer commit on the games it just built, and names it once it
   * passes (`scripts/catalogue-clone-lists.ts`, ADR-0124).
   */
  ref: "28a2f0da4e615fd7daa541b5cff346f5d1daefc2",
} as const;

/**
 * How a `searchTerm` should be compared, per retool's own vocabulary.
 *
 * **Measured across eight real lists (10,207 titles): 10,198 are `short`, 6 are `regex`, 3 are
 * `regionFree`, 0 are `full`.** So `short` is the default and the others are rare — but rare is not
 * harmless: comparing a `regex` term as a literal silently fails to match, and the group quietly
 * loses a member. That is the class of error worth spending a few lines on.
 */
export type NameType = "full" | "regex" | "regionFree" | "short";

export interface CloneVariant {
  /** The canonical name every member of the group belongs to. */
  group: string;
  /** The names that mean this game, with the curator's priority and name type where given. */
  titles: readonly CloneTitle[];
  /** The releases that hold all of this game and more (retool's `supersets`). */
  editions?: readonly CloneEdition[];
}

/** One name of a game, and the exceptions stated for it. */
export interface CloneTitle {
  term: string;
  priority: number | null;
  nameType: NameType;
  rules?: readonly CloneRule[];
}

/**
 * An exception to a title's group (retool's `filters`): a release of this name that meets **every**
 * condition given is another game, or this game's complete edition.
 *
 * Only what grouping needs is read. A filter on the owner's region order only moves a `priority` or a
 * disc number, and local names and categories are not used here, so those filters are dropped whole.
 */
export interface CloneRule {
  /** The release names all of these regions. */
  regions?: readonly string[];
  /** The release is in all of these languages. */
  languages?: readonly string[];
  /** Its full name matches this pattern somewhere. */
  pattern?: string;
  /** The group it belongs to instead. */
  group?: string;
  /** It holds all of its group's other releases and more. */
  superset?: true;
}

/** A complete edition: 1 is the curator's first choice among a game's editions. */
export interface CloneEdition {
  term: string;
  nameType: NameType;
  priority: number;
}

export interface CloneList {
  name: string;
  lastUpdated: string;
  groups: ReadonlyArray<CloneVariant>;
  /**
   * The languages of each release, from retool's metadata (`metadata/<list>.json`), by its full
   * No-Intro or Redump name: `Pooyan (Japan)` is `Ja`. 1G1R reads it to tell whether an official
   * release already carries a preferred language its name does not tag (ADR-0075, the translation rule).
   */
  languages?: Readonly<Record<string, string>>;
  /** The releases RetroAchievements supports, as {@link parseSupported} writes them. */
  supported?: readonly string[];
}

/** The folders of retool's repository a platform's lists are read from. */
export type CloneListFolder = "clonelists" | "metadata" | "retroachievements";

/** Where one file of a commit lives. One GET, no session. */
export function cloneListUrl({ folder, name }: CloneListFile, ref: string): string {
  return `https://raw.githubusercontent.com/${CLONE_LIST_SOURCE.repo}/${ref}/${folder}/${encodeURIComponent(name)}.json`;
}

/**
 * Retool's metadata as each release's languages, joined by commas. Its shape, read from the NES file
 * (2026-12-09): `{ "<full name>": { "languages": ["En"], "localName"?: "…" } }`.
 */
export function parseLanguageMetadata(json: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof json !== "object" || json === null) return out;
  for (const [title, entry] of Object.entries(json as Record<string, unknown>)) {
    const languages = (entry as { languages?: unknown } | null)?.languages;
    if (!Array.isArray(languages)) continue;
    const codes = languages.filter((code): code is string => typeof code === "string" && code !== "");
    if (codes.length > 0) out[title] = codes.join(",");
  }
  return out;
}

/** How much of a SHA-1 is kept to tell a supported file: 64 bits, over at most a few thousand files. */
const SHA1_KEPT = 16;
/** A disc's own tag. The catalogue lists a game's discs as one release. */
const DISC_TAG = /\s*\((?:disc|disk|cd|dvd)\b[^()]*\)/gi;

/**
 * The releases RetroAchievements supports, from retool's copy of its lists: `{ "retroachievements":
 * [ { "name": "7th Saga, The (USA)", "crc", "md5", "sha1" } ] }`, read 2026-12-28. Each is kept as its
 * file's SHA-1, shortened, and as its name without a disc number: a disc's SHA-1 there is of a form no
 * dump list publishes (none of PlayStation's match), so a disc is known by its name.
 */
export function parseSupported(json: unknown): string[] {
  const entries = (json as { retroachievements?: unknown } | null)?.retroachievements;
  if (!Array.isArray(entries)) return [];
  const out = new Set<string>();
  for (const entry of entries as Array<{ name?: unknown; sha1?: unknown } | null>) {
    if (typeof entry?.sha1 === "string" && /^[0-9a-f]{40}$/i.test(entry.sha1)) out.add(entry.sha1.slice(0, SHA1_KEPT).toLowerCase());
    if (typeof entry?.name === "string" && entry.name !== "") out.add(entry.name.replace(DISC_TAG, ""));
  }
  return [...out];
}

/** A release's languages from its list's metadata, by its full name; empty when unknown. */
export type ReleaseLanguages = (fullName: string) => string[];

/** Parse one list. Throws on a shape it does not recognise rather than returning a silent empty. */
export function parseCloneList(json: unknown): CloneList {
  if (typeof json !== "object" || json === null) throw new Error("a clone list must be an object");
  const root = json as { description?: unknown; variants?: unknown };
  const description = (root.description ?? {}) as { name?: unknown; lastUpdated?: unknown };
  if (!Array.isArray(root.variants)) throw new Error("a clone list must have a `variants` array");

  const groups: CloneVariant[] = [];
  for (const entry of root.variants) {
    if (typeof entry !== "object" || entry === null) continue;
    const variant = entry as { group?: unknown; titles?: unknown; supersets?: unknown };
    const group = typeof variant.group === "string" ? variant.group.trim() : "";
    if (group === "") continue;

    const titles = termsIn(variant.titles).map(({ term, nameType, priority, filters }): CloneTitle => {
      const rules = rulesIn(filters);
      return { term, priority, nameType, ...(rules.length > 0 ? { rules } : {}) };
    });
    const editions = termsIn(variant.supersets).map(({ term, nameType, priority }): CloneEdition => ({ term, nameType, priority: priority ?? 1 }));
    // A variant that names no title is the game its group is named for.
    if (titles.length === 0 && editions.length > 0) titles.push({ term: group, priority: null, nameType: "short" });
    // A group of one, with no exception and no edition, states nothing a title comparison would not
    // already find.
    if (titles.length > 1 || editions.length > 0 || titles.some((title) => title.rules !== undefined)) {
      groups.push({ group, titles, ...(editions.length > 0 ? { editions } : {}) });
    }
  }

  return {
    name: typeof description.name === "string" ? description.name : "",
    lastUpdated: typeof description.lastUpdated === "string" ? description.lastUpdated : "",
    groups,
  };
}

/** The named releases of a variant's `titles` or `supersets`. */
function termsIn(value: unknown): Array<{ term: string; nameType: NameType; priority: number | null; filters: unknown }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: { searchTerm?: unknown; priority?: unknown; nameType?: unknown; filters?: unknown } | null) => {
    const term = typeof item?.searchTerm === "string" ? item.searchTerm.trim() : "";
    if (term === "") return [];
    const priority = typeof item!.priority === "number" && Number.isFinite(item!.priority) ? item!.priority : null;
    return [{ term, nameType: nameTypeOf(item!.nameType), priority, filters: item!.filters }];
  });
}

/** A title's filters that move a release to another group or mark an edition ({@link CloneRule}). */
function rulesIn(filters: unknown): CloneRule[] {
  if (!Array.isArray(filters)) return [];
  const rules: CloneRule[] = [];
  for (const filter of filters as Array<{ conditions?: Record<string, unknown>; results?: Record<string, unknown> } | null>) {
    const conditions = filter?.conditions ?? {};
    // A condition not known here can't be taken as met, so its filter is not read.
    if (Object.keys(conditions).some((name) => name !== "matchRegions" && name !== "matchLanguages" && name !== "matchString")) continue;
    const regions = stringsIn(conditions.matchRegions);
    const languages = stringsIn(conditions.matchLanguages);
    const pattern = typeof conditions.matchString === "string" ? conditions.matchString : "";
    if (regions.length === 0 && languages.length === 0 && pattern === "") continue;
    const group = typeof filter?.results?.group === "string" ? filter.results.group.trim() : "";
    const superset = filter?.results?.superset === true;
    if (group === "" && !superset) continue;
    rules.push({
      ...(regions.length > 0 ? { regions } : {}),
      ...(languages.length > 0 ? { languages } : {}),
      ...(pattern !== "" ? { pattern } : {}),
      ...(group !== "" ? { group } : {}),
      ...(superset ? { superset: true as const } : {}),
    });
  }
  return rules;
}

function stringsIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry !== "") : [];
}

/** Retool writes `nameType` in camelCase; anything unrecognised is the default, `short`. */
function nameTypeOf(value: unknown): NameType {
  if (value === "full" || value === "regex" || value === "regionFree" || value === "short") return value;
  // A typo must not silently become an exact match — `short` is the documented default.
  return "short";
}

/**
 * The grouping as a lookup: every name in a group resolves to that group's canonical name.
 *
 * Keys are normalised by `groupingKey` rather than by the caller, so one spelling of a title cannot
 * miss because it differs only in punctuation or case.
 */
export function groupLookup(list: CloneList): Map<string, string> {
  // The `short` tier, which is everything a real list uses in practice. Kept as a map because it is
  // the hot path; the rare types are consulted by `cloneMatcher`.
  const lookup = new Map<string, string>();
  for (const group of list.groups) {
    const key = shortName(group.group);
    lookup.set(key, key);
    for (const title of group.titles) {
      if (title.nameType !== "short") continue;
      lookup.set(shortName(title.term), key);
    }
  }
  return lookup;
}

/**
 * Retool's *short name*: strip every parenthetical group, then fold case and spacing.
 *
 * **Stripping the parentheticals is the whole point.** A list writes `Bogey Blaster`; the catalogue
 * says `Bogey Blaster (USA)`. Folding punctuation alone leaves `bogey blaster usa`, which matches
 * nothing — found by the test, after the first implementation did exactly that. Retool normalises
 * disc designators and keeps them; this approximates by dropping every group, which is safe here
 * because both sides of the comparison go through the identical transform.
 */
export function shortName(name: string): string {
  return groupingKey(name.replace(/\([^()]*\)/g, " "));
}

/**
 * A matcher over one list, honouring each title's own `nameType`.
 *
 * **Four comparisons, per retool's vocabulary**, and the difference is not cosmetic: comparing a
 * `regex` term as a literal silently matches nothing, and comparing a `full` term through the short
 * transform would match names it must not. Measured across eight lists, 9 of 10,207 titles use a
 * non-default type — small, but each one is a group that would otherwise quietly lose a member.
 *
 * Specificity decides between candidates, most specific first: an exact literal, then `regionFree`,
 * then `regex`, then `short` — because `short` is the fold that collapses distinct names together in
 * the first place, so anything more precise deserves to win. Ties prefer the longer term, then file
 * order, which makes the result deterministic without depending on object key order.
 */
export function cloneMatcher(list: CloneList): CloneMatcher {
  const shortKeys = groupLookup(list);
  // **Prepared once, not per title.** Each title used to walk every non-`short` term, compiling a
  // `regex` term and stripping the title's region tags (`regionFreeName`) again for each one: Ether
  // measured 85 s to choose NES's 7,360 records (13 `regionFree` and 5 `regex` terms) where Game Boy,
  // with none, took 3 s (2026-11-24). Literal and `regionFree` terms are now map lookups, the region
  // strip runs once per title, and each pattern is compiled once.
  type Entry = { group: string; term: string; rank: number; order: number };
  const literal = new Map<string, Entry[]>();
  const regionFree = new Map<string, Entry[]>();
  const patterns: Array<Entry & { pattern: RegExp }> = [];
  let order = 0;
  const add = (map: Map<string, Entry[]>, key: string, entry: Entry): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [entry]);
    else list.push(entry);
  };
  for (const group of list.groups) {
    const key = groupingKey(group.group);
    for (const title of group.titles) {
      if (title.nameType === "short") continue;
      const entry = { group: key, term: title.term, rank: title.nameType === "regionFree" ? 1 : title.nameType === "regex" ? 2 : 0, order: order++ };
      // A literal or `regionFree` term matches its own text exactly, and an exact match is tier 0
      // whatever the type; a `regex` term is exact only when its pattern also matches (below).
      if (title.nameType !== "regex") add(literal, title.term, { ...entry, rank: 0 });
      if (title.nameType === "regionFree") add(regionFree, title.term, entry);
      if (title.nameType === "regex") {
        try {
          patterns.push({ ...entry, pattern: new RegExp(`^(?:${title.term})$`) });
        } catch {
          // A malformed pattern matches nothing, rather than throwing at publish time.
        }
      }
    }
  }

  const matcher: CloneMatcher = (fullName: string): string | null => {
    let best: { group: string; rank: number; length: number; order: number } | null = null;
    const consider = (entry: Entry, rank: number): void => {
      const length = entry.term.length;
      if (
        best === null ||
        rank < best.rank ||
        (rank === best.rank && (length > best.length || (length === best.length && entry.order < best.order)))
      ) {
        best = { group: entry.group, rank, length, order: entry.order };
      }
    };

    for (const entry of literal.get(fullName) ?? []) consider(entry, 0);
    if (regionFree.size > 0) for (const entry of regionFree.get(regionFreeName(fullName)) ?? []) consider(entry, entry.rank);
    for (const entry of patterns) if (entry.pattern.test(fullName)) consider(entry, fullName === entry.term ? 0 : entry.rank);

    const shortKey = shortKeys.get(shortName(fullName));
    if (shortKey !== undefined && (best === null || (best as { rank: number }).rank > 3)) best = { group: shortKey, rank: 3, length: 0, order: Number.MAX_SAFE_INTEGER };

    return best === null ? null : (best as { group: string }).group;
  };
  if (list.languages !== undefined) {
    const known = new Map(Object.entries(list.languages));
    matcher.languagesOf = (fullName) => known.get(fullName)?.split(",") ?? [];
  }
  if (list.supported !== undefined && list.supported.length > 0) {
    const known = new Set(list.supported);
    matcher.supports = (names, sha1s) => names.some((name) => known.has(name.replace(DISC_TAG, ""))) || sha1s.some((sha1) => known.has(sha1.slice(0, SHA1_KEPT).toLowerCase()));
  }
  const rules = new TermIndex<CloneRule>();
  const editions = new TermIndex<{ group: string; lesser: string[] }>();
  for (const { group, titles, editions: named = [] } of list.groups) {
    for (const title of titles) for (const rule of title.rules ?? []) rules.add(title, rule);
    for (const edition of named) {
      editions.add(edition, { group: shortName(group), lesser: named.filter((other) => other.priority > edition.priority).map((other) => other.term) });
    }
  }
  const met = (fullName: string): CloneRule[] => rules.of(fullName).filter((rule) => meets(fullName, rule, matcher.languagesOf));
  if (rules.size > 0) {
    matcher.movedTo = (fullName) => {
      const name = met(fullName).find((rule) => rule.group !== undefined)?.group;
      if (name === undefined) return null;
      // **A group named with a tag is not the game of that name**: `King's Field (Japan)` is the game
      // released there alone, and shares nothing with the `King's Field` other regions had.
      const tagged = name.includes("(");
      return { group: tagged ? groupingKey(name) : shortName(name), name: tagged ? null : name };
    };
  }
  if (editions.size > 0 || rules.size > 0) {
    matcher.completes = (fullName) => {
      const found = editions.of(fullName);
      if (found.length === 0 && !met(fullName).some((rule) => rule.superset === true)) return null;
      return { groups: [...new Set(found.map((entry) => entry.group))], names: [...new Set(found.flatMap((entry) => entry.lesser))] };
    };
  }
  return matcher;
}

/** A fan work's name as the release it is of, which is the one a list names. */
function officialName(fullName: string): string {
  return (originalTitle(fullName) ?? fullName).replace(/\[Undub\b[^\]]*\]/i, " ").trim();
}

/** The tags a name carries, folded, without the disc numbers a merged game does not. */
function tagsOf(name: string): string[] {
  return [...name.matchAll(/\(([^()]*)\)/g)].map((tag) => tag[1]!).filter((tag) => !/\b(?:disc|disk|cd|dvd)\b/i.test(tag)).map(groupingKey);
}

/**
 * What a list says of some of its names, found by a release's full name. A `short` term that carries a
 * tag (`Toy Story 3 (Toy Box Special Edition)`) names only the releases that carry it too: stripped of
 * it, the edition and the plain release are one name.
 */
class TermIndex<T> {
  private readonly byShort = new Map<string, Array<{ tags: string[]; value: T }>>();
  private readonly others: Array<{ matches: (fullName: string) => boolean; value: T }> = [];

  get size(): number {
    return this.byShort.size + this.others.length;
  }

  add({ term, nameType }: { term: string; nameType: NameType }, value: T): void {
    if (nameType === "short") {
      const key = shortName(term);
      const held = this.byShort.get(key) ?? [];
      held.push({ tags: tagsOf(term), value });
      this.byShort.set(key, held);
    } else if (nameType === "regex") {
      const pattern = patternOf(`^(?:${term})$`);
      if (pattern !== null) this.others.push({ matches: (fullName) => pattern.test(fullName), value });
    } else {
      const strip = nameType === "regionFree" ? regionFreeName : (name: string) => name;
      this.others.push({ matches: (fullName) => fullName === term || strip(fullName) === term, value });
    }
  }

  of(fullName: string): T[] {
    const name = officialName(fullName);
    const named = this.byShort.get(shortName(name)) ?? [];
    const tags = named.some((entry) => entry.tags.length > 0) ? tagsOf(name) : [];
    const found = named.filter((entry) => entry.tags.every((tag) => tags.includes(tag))).map((entry) => entry.value);
    for (const entry of this.others) if (entry.matches(name)) found.push(entry.value);
    return found;
  }
}

/** Whether a release meets every condition of a rule. */
function meets(fullName: string, rule: CloneRule, languagesOf?: ReleaseLanguages): boolean {
  if (rule.regions !== undefined) {
    const named = regionsIn(fullName).map((region) => region.toLowerCase());
    if (!rule.regions.every((region) => named.includes(region.toLowerCase()))) return false;
  }
  if (rule.languages !== undefined) {
    const tagged = languagesIn(fullName);
    const known = (tagged.length > 0 ? tagged : (languagesOf?.(fullName) ?? [])).map((code) => code.toLowerCase());
    if (!rule.languages.every((code) => known.includes(code.toLowerCase()))) return false;
  }
  return rule.pattern === undefined || patternOf(rule.pattern)?.test(fullName) === true;
}

const patterns = new Map<string, RegExp | null>();
/** A list's pattern, compiled once; null for a malformed one, which matches nothing. */
function patternOf(source: string): RegExp | null {
  let pattern = patterns.get(source);
  if (pattern === undefined) {
    try {
      pattern = new RegExp(source);
    } catch {
      pattern = null;
    }
    patterns.set(source, pattern);
  }
  return pattern;
}

/**
 * Whether one tag token is a region or a language, remembered: the same few tokens (`USA`, `En`,
 * `Rev 1`) recur across a platform's thousands of titles, and each answer costs two parses.
 */
const regionOrLanguage = new Map<string, boolean>();
function isRegionOrLanguage(token: string): boolean {
  let known = regionOrLanguage.get(token);
  if (known === undefined) {
    known = languagesIn(`(${token})`).length === 1 || regionsIn(`(${token})`).length === 1;
    if (regionOrLanguage.size < 10_000) regionOrLanguage.set(token, known);
  }
  return known;
}

/**
 * A name with only its region and language groups removed, everything else kept.
 *
 * Unlike `groupingKey` this preserves revision, disc and edition tags — retool's `regionFree` exists
 * to state "the same game in another region", not "any name that folds together".
 */
function regionFreeName(name: string): string {
  return name
    .replace(/\(([^()]*)\)/g, (whole, group: string) => {
      const tokens = group.split(",").map((token) => token.trim()).filter((token) => token !== "");
      if (tokens.length === 0) return whole;
      const onlyRegionOrLanguage = tokens.every(isRegionOrLanguage);
      return onlyRegionOrLanguage ? " " : whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The key a title is compared under: case, punctuation and spacing folded away.
 *
 * Region and revision tags are deliberately **kept**: a list names `Air Raiders` and the catalogue
 * says `Air Raiders (USA)`, so the caller strips qualifiers with `parseQualifiers` before asking,
 * and folding them again here would collapse `Tetris (World)` onto `Tetris 2`.
 */
export function groupingKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^0-9a-z]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * The list that covers each of our platform slugs.
 *
 * **Every platform retool has a list for**, the names on the right being the repository's own file
 * names, checked against its directory listing (97 lists, 2026-11-23) rather than guessed. Grouping
 * reads a DAT's own `cloneof` (a MAME softlist's) alone where a record has one, so a list only joins
 * the releases that publish no parent field. Thirteen were mapped before; Game Boy was not, and its
 * `Super Mario Land 2 - 6 Golden Coins` and `6-tsu no Kinka`, which the list joins, stayed two.
 *
 * Absent because retool has no list for them: `acpc`, `arduboy`, `atari-st`, `atari800`, `c128`,
 * `c16`, `cpet`, `enterprise`, `galaksija`, `mega-duck-slash-cougar-boy`, `neo-geo-cd`,
 * `neo-geo-pocket`, `pc-8000`, `sharp-x68000`, `x1`, `zx81`, `zxs`, and the arcade and engine slugs.
 */
export const CLONE_LISTS: Readonly<Record<string, string>> = {
  "3do": "Panasonic - 3DO Interactive Multiplayer (Redump)",
  "3ds": "Nintendo - Nintendo 3DS (No-Intro)",
  "64dd": "Nintendo - Nintendo 64DD (No-Intro)",
  amiga: "Commodore - Amiga (No-Intro)",
  atari2600: "Atari - Atari 2600 (No-Intro)",
  atari5200: "Atari - Atari 5200 (No-Intro)",
  atari7800: "Atari - Atari 7800 (No-Intro)",
  c64: "Commodore - 64 (PP) (No-Intro)",
  colecovision: "Coleco - ColecoVision (No-Intro)",
  dc: "Sega - Dreamcast (Redump)",
  "fairchild-channel-f": "Fairchild - Channel F (No-Intro)",
  famicom: "Nintendo - Nintendo Entertainment System (No-Intro)",
  fds: "Nintendo - Family Computer Disk System (No-Intro)",
  "g-and-w": "Nintendo - Game & Watch (No-Intro)",
  gamegear: "Sega - Game Gear (No-Intro)",
  gb: "Nintendo - Game Boy (No-Intro)",
  gba: "Nintendo - Game Boy Advance (No-Intro)",
  gbc: "Nintendo - Game Boy Color (No-Intro)",
  genesis: "Sega - Mega Drive - Genesis (No-Intro)",
  intellivision: "Mattel - Intellivision (No-Intro)",
  jaguar: "Atari - Atari Jaguar (No-Intro)",
  lynx: "Atari - Atari Lynx (No-Intro)",
  mac: "Apple - Macintosh (Redump)",
  msx: "Microsoft - MSX (No-Intro)",
  n64: "Nintendo - Nintendo 64 (No-Intro)",
  nds: "Nintendo - Nintendo DS (No-Intro)",
  "neo-geo-pocket-color": "SNK - NeoGeo Pocket Color (No-Intro)",
  nes: "Nintendo - Nintendo Entertainment System (No-Intro)",
  ngc: "Nintendo - GameCube (Redump)",
  odyssey: "Magnavox - Odyssey 2 (No-Intro)",
  "pc-9800-series": "NEC - PC-98 series (Redump)",
  "pc-fx": "NEC - PC-FX & PC-FXGA (Redump)",
  "philips-cd-i": "Philips - CD-i (Redump)",
  "pokemon-mini": "Nintendo - Pokemon Mini (No-Intro)",
  ps2: "Sony - PlayStation 2 (Redump)",
  ps3: "Sony - PlayStation 3 (Redump)",
  psp: "Sony - PlayStation Portable (Redump)",
  psx: "Sony - PlayStation (Redump)",
  saturn: "Sega - Saturn (Redump)",
  sega32: "Sega - 32X (No-Intro)",
  segacd: "Sega - Mega CD & Sega CD (Redump)",
  sfam: "Nintendo - Super Nintendo Entertainment System (No-Intro)",
  sg1000: "Sega - SG-1000 (No-Intro)",
  sms: "Sega - Master System - Mark III (No-Intro)",
  snes: "Nintendo - Super Nintendo Entertainment System (No-Intro)",
  supervision: "Watara - SuperVision (No-Intro)",
  tg16: "NEC - PC Engine - TurboGrafx-16 (No-Intro)",
  "turbografx-cd": "NEC - PC Engine CD & TurboGrafx CD (Redump)",
  vectrex: "GCE - Vectrex (No-Intro)",
  videopac: "Magnavox - Odyssey 2 (No-Intro)",
  virtualboy: "Nintendo - Virtual Boy (No-Intro)",
  wii: "Nintendo - Wii (Redump)",
  wiiu: "Nintendo - Wii U (Redump)",
  "videopac-g7400": "Philips - Videopac+ (No-Intro)",
  wonderswan: "Bandai - WonderSwan (No-Intro)",
  "wonderswan-color": "Bandai - WonderSwan Color (No-Intro)",
  xbox: "Microsoft - Xbox (Redump)",
};

/**
 * Further lists read with a platform's own, where retool splits what one of our platforms lists: the
 * merged catalogue (ADR-0075) holds a platform's every provider, so `3ds` lists New 3DS and eShop
 * releases and `msx` MSX2 cartridges. Their groups are joined into one stored list.
 */
export const MORE_CLONE_LISTS: Readonly<Record<string, readonly string[]>> = {
  "3ds": ["Nintendo - New Nintendo 3DS (No-Intro)", "Nintendo - Nintendo 3DS (Digital) (No-Intro)"],
  amiga: ["Commodore - Amiga CD (Redump)", "Commodore - Amiga CD32 (Redump)"],
  gba: ["Nintendo - Game Boy Advance (Multiboot) (No-Intro)"],
  msx: ["Microsoft - MSX2 (No-Intro)"],
  n64: ["iQue - iQue (No-Intro)"],
  nds: ["Nintendo - Nintendo DSi (No-Intro)"],
  psp: ["Non-Redump - Sony - PlayStation Portable (No-Intro)"],
};

/** Every list read for a platform, its own first; empty when retool has none. */
export function cloneListsFor(slug: string): string[] {
  const own = CLONE_LISTS[slug];
  return own === undefined ? [] : [own, ...(MORE_CLONE_LISTS[slug] ?? [])];
}

/**
 * Retool's copy of RetroAchievements' lists that covers each platform with a clone list. They are named by
 * system, not by dump list, so by hand; read from the repository's `retroachievements/` folder.
 */
export const SUPPORTED_LISTS: Readonly<Record<string, readonly string[]>> = {
  "3do": ["Panasonic - 3DO Interactive Multiplayer"],
  atari2600: ["Atari - Atari 2600"],
  atari7800: ["Atari - Atari 7800"],
  colecovision: ["ColecoVision"],
  dc: ["Sega - Dreamcast"],
  "fairchild-channel-f": ["Fairchild - Channel F"],
  famicom: ["Nintendo - Nintendo Entertainment System"],
  fds: ["Nintendo Famicom Disk System"],
  gamegear: ["Sega - Game Gear"],
  gb: ["Nintendo - Game Boy"],
  gba: ["Nintendo - Game Boy Advance"],
  gbc: ["Nintendo - Game Boy Color"],
  genesis: ["Sega - Mega Drive - Genesis"],
  intellivision: ["Mattel - Intellivision"],
  jaguar: ["Atari - Atari Jaguar"],
  lynx: ["Atari - Atari Lynx"],
  msx: ["Microsoft - MSX", "Microsoft - MSX2"],
  n64: ["Nintendo - Nintendo 64"],
  nds: ["Nintendo - Nintendo DS", "Nintendo - Nintendo DSi"],
  "neo-geo-pocket-color": ["SNK - NeoGeo Pocket"],
  nes: ["Nintendo - Nintendo Entertainment System"],
  ngc: ["Nintendo - GameCube"],
  odyssey: ["Magnavox - Odyssey 2"],
  "pc-fx": ["NEC - PC-FX & PC-FXGA"],
  "pokemon-mini": ["Nintendo - Pokemon Mini"],
  ps2: ["Sony PlayStation 2"],
  psp: ["Sony PlayStation Portable"],
  psx: ["Sony PlayStation"],
  saturn: ["Sega - Saturn"],
  sega32: ["Sega - 32X"],
  segacd: ["Sega - Mega CD & Sega CD"],
  sfam: ["Nintendo - Super Nintendo Entertainment System"],
  sg1000: ["Sega - SG-1000"],
  sms: ["Sega - Master System - Mark III"],
  snes: ["Nintendo - Super Nintendo Entertainment System"],
  supervision: ["Watara - Supervision"],
  tg16: ["NEC - PC Engine - TurboGrafx-16", "NEC - PC Engine SuperGrafx"],
  "turbografx-cd": ["NEC - PC Engine CD & TurboGrafx CD"],
  vectrex: ["GCE - Vectrex"],
  videopac: ["Magnavox - Odyssey 2"],
  virtualboy: ["Nintendo - Virtual Boy"],
  wii: ["Nintendo Wii"],
  wonderswan: ["Bandai WonderSwan"],
  "wonderswan-color": ["Bandai WonderSwan"],
};

/** Several lists as one: their groups side by side, named by the first. */
export function joinCloneLists(lists: readonly CloneList[]): CloneList {
  const languages: Record<string, string> = {};
  for (const list of lists) Object.assign(languages, list.languages ?? {});
  const supported = [...new Set(lists.flatMap((list) => list.supported ?? []))];
  return {
    name: lists.map((list) => list.name).join(" + "),
    lastUpdated: lists.map((list) => list.lastUpdated).sort().slice(-1)[0] ?? "",
    groups: lists.flatMap((list) => list.groups),
    ...(Object.keys(languages).length > 0 ? { languages } : {}),
    ...(supported.length > 0 ? { supported } : {}),
  };
}

/**
 * Where a fetched list is cached: the **blob cache**, keyed by platform slug.
 *
 * Not KV. The store was measured at 49.26 MiB of a 50 MiB budget, and a list can be 11 KiB — twenty
 * of those is a rounding error there and a meaningful win against the quota here, for data that is
 * rebuildable and content-addressed. The KV key holds only the `blob:` reference, as the collection
 * index does.
 */
export function cloneListKey(slug: string): string {
  return `clonelists:v2:${slug}`;
}

/**
 * Read a cached list as a grouping, or null when none has been fetched.
 *
 * **A failure returns null, never an empty map.** An empty map and a missing list mean different
 * things to a caller deciding whether to retry, and conflating them turns a broken fetch into
 * "this platform has no clones" — permanently.
 */
export async function loadCloneGroups(
  kv: { get(key: string): string | null | Promise<string | null> },
  blobs: { read(blob: string): Promise<Uint8Array> } | undefined,
  slug: string,
): Promise<CloneMatcher | null> {
  const ref = await Promise.resolve(kv.get(cloneListKey(slug)));
  if (ref === null || ref === "" || blobs === undefined) return null;
  try {
    // **What is cached is our own `CloneList`, not the upstream document.** It is stored after
    // parsing, so this reads that shape directly — re-running `parseCloneList` on it would look for
    // `variants` and find `groups`, and return null for a list that saved perfectly. Found by the
    // round-trip test, which is why the round trip is the test rather than the fetch.
    const stored = JSON.parse(utf8Decode(await blobs.read(ref))) as CloneList;
    return Array.isArray(stored.groups) ? cloneMatcher(stored) : null;
  } catch {
    return null;
  }
}

/**
 * What a caller needs from a list: the group key for a full title, or null.
 *
 * A function rather than a map because the non-`short` name types compare against the **full** name —
 * a `regex` or `regionFree` term cannot be served from a pre-folded key.
 */
export type CloneMatcher = ((fullName: string) => string | null) & {
  /** The release's languages from retool's metadata, when the stored list carries them. */
  languagesOf?: ReleaseLanguages;
  /**
   * The group a rule moves this release to (`CloneRule.group`), or null when none does. `name` is the
   * game that group is named for, which a release no list names is joined by; null when it is the
   * release alone.
   */
  movedTo?: (fullName: string) => MovedRelease | null;
  /**
   * What a complete edition holds: the groups of the games in it, and the names of the editions the
   * curator puts behind it. Null for a release that is not one. Empty for one that only its own group's
   * other releases are held by.
   */
  completes?: (fullName: string) => { groups: string[]; names: string[] } | null;
  /** Whether RetroAchievements supports a release, by any of its names or its files' SHA-1s. */
  supports?: (names: readonly string[], sha1s: readonly string[]) => boolean;
};

export interface MovedRelease {
  group: string;
  name: string | null;
}

/** Store a fetched list and return the reference written. */
export async function saveCloneList(
  kv: { put(key: string, value: string): void | Promise<void> },
  blobs: { put(name: string, data: Uint8Array): Promise<string> },
  slug: string,
  list: CloneList,
): Promise<string> {
  const ref = await blobs.put(`clonelist-${slug}.json`, utf8Encode(JSON.stringify(list)));
  await Promise.resolve(kv.put(cloneListKey(slug), ref));
  return ref;
}

/** When a platform's list is next asked for (epoch ms), after a fetch that failed. */
export function cloneListDueKey(slug: string): string {
  return `clonelists:v2:${slug}:due`;
}

/** What was fetched for a platform: {@link cloneListVersion} at that time. */
export function cloneListFetchedKey(slug: string): string {
  return `clonelists:v2:${slug}:fetched`;
}

/**
 * What a platform's stored list is made from: the commit, then the lists read, joined by `|`. A commit's
 * files never change, so a stored list of the same version is never asked for again.
 */
export function cloneListVersion(slug: string, ref: string): string {
  return `${ref} ${cloneListsFor(slug).join("|")}`;
}

/** The commit of retool's lists the installed catalogue names. */
const CLONE_LIST_REF_KEY = "clonelist-ref:v1";
const COMMIT = /^[0-9a-f]{40}$/;

/** The commit every list is read from: the installed catalogue's, or this plugin's own. */
export async function cloneListRef(kv: KvService): Promise<string> {
  const named = await kv.get(CLONE_LIST_REF_KEY);
  return named !== null && COMMIT.test(named) ? named : CLONE_LIST_SOURCE.ref;
}

/** Keep the commit a built catalogue names. One that names none (an older build) leaves what is held. */
export async function keepCloneListRef(kv: KvService, published: unknown): Promise<void> {
  if (typeof published !== "string" || !COMMIT.test(published) || (await kv.get(CLONE_LIST_REF_KEY)) === published) return;
  await kv.put(CLONE_LIST_REF_KEY, published);
}

/** The keys 1.0.3 and earlier kept lists under, deleted once a list is stored again. */
export const FORMER_CLONE_LISTS = "clonelists:v1:";

/** One file of retool's repository. */
export interface CloneListFile {
  folder: CloneListFolder;
  name: string;
}

/** Every file a platform's list is read from; none for a platform without a clone list upstream. */
export function cloneListFiles(slug: string): CloneListFile[] {
  const names = cloneListsFor(slug);
  if (names.length === 0) return [];
  return [
    ...names.flatMap((name): CloneListFile[] => [{ folder: "clonelists", name }, { folder: "metadata", name }]),
    ...(SUPPORTED_LISTS[slug] ?? []).map((name): CloneListFile => ({ folder: "retroachievements", name })),
  ];
}

/**
 * A platform's lists as one: the groups, each release's languages, and the releases RetroAchievements
 * supports. `read` answers a file's JSON, or null when there is none; a platform with no clone list upstream
 * throws, and the other two are additions a list does without.
 */
export function readCloneLists(slug: string, read: (file: CloneListFile) => unknown): CloneList {
  const lists = cloneListsFor(slug).map((name): CloneList => {
    const list = parseCloneList(read({ folder: "clonelists", name }));
    const metadata = read({ folder: "metadata", name });
    return metadata === null ? list : { ...list, languages: parseLanguageMetadata(metadata) };
  });
  return { ...joinCloneLists(lists), supported: (SUPPORTED_LISTS[slug] ?? []).flatMap((name) => parseSupported(read({ folder: "retroachievements", name }))) };
}
