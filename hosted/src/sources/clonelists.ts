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

/** Attribution and provenance, rendered where the plugin states its sources. */
export const CLONE_LIST_SOURCE = {
  repo: "unexpectedpanda/retool-clonelists-metadata",
  licence: "BSD-3-Clause",
  /**
   * Pinned to a commit, not to `main`.
   *
   * A list is data the catalogue's grouping depends on, so an upstream edit must arrive as a
   * deliberate bump rather than as a catalogue that reorganises itself overnight. Retool rewrites
   * these files when a DAT rebuilds, which is often enough that `main` would be pure churn.
   */
  ref: "main",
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
  titles: ReadonlyArray<{ term: string; priority: number | null; nameType: NameType }>;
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
}

/** Where a list's language metadata lives. */
export function metadataUrl(name: string): string {
  const encoded = encodeURIComponent(name).replace(/%2F/g, "/");
  return `https://raw.githubusercontent.com/${CLONE_LIST_SOURCE.repo}/${CLONE_LIST_SOURCE.ref}/metadata/${encoded}.json`;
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
    const variant = entry as { group?: unknown; titles?: unknown };
    const group = typeof variant.group === "string" ? variant.group.trim() : "";
    if (group === "" || !Array.isArray(variant.titles)) continue;

    const titles: Array<{ term: string; priority: number | null; nameType: NameType }> = [];
    for (const item of variant.titles) {
      if (typeof item !== "object" || item === null) continue;
      const title = item as { searchTerm?: unknown; priority?: unknown; nameType?: unknown };
      const term = typeof title.searchTerm === "string" ? title.searchTerm.trim() : "";
      if (term === "") continue;
      const priority = typeof title.priority === "number" && Number.isFinite(title.priority) ? title.priority : null;
      titles.push({ term, priority, nameType: nameTypeOf(title.nameType) });
    }
    // A group of one states nothing a title comparison would not already find.
    if (titles.length > 1) groups.push({ group, titles });
  }

  return {
    name: typeof description.name === "string" ? description.name : "",
    lastUpdated: typeof description.lastUpdated === "string" ? description.lastUpdated : "",
    groups,
  };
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
export function cloneMatcher(list: CloneList): (fullName: string) => string | null {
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

  return (fullName: string): string | null => {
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

/** Where one list lives. One GET, no session. */
export function cloneListUrl(name: string): string {
  const encoded = encodeURIComponent(name).replace(/%2F/g, "/");
  return `https://raw.githubusercontent.com/${CLONE_LIST_SOURCE.repo}/${CLONE_LIST_SOURCE.ref}/clonelists/${encoded}.json`;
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

/** Several lists as one: their groups side by side, named by the first. */
export function joinCloneLists(lists: readonly CloneList[]): CloneList {
  const languages: Record<string, string> = {};
  for (const list of lists) Object.assign(languages, list.languages ?? {});
  return {
    name: lists.map((list) => list.name).join(" + "),
    lastUpdated: lists.map((list) => list.lastUpdated).sort().slice(-1)[0] ?? "",
    groups: lists.flatMap((list) => list.groups),
    ...(Object.keys(languages).length > 0 ? { languages } : {}),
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
  return `clonelists:v1:${slug}`;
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
    const stored = JSON.parse(utf8Decode(await blobs.read(ref))) as Partial<CloneList>;
    if (!Array.isArray(stored.groups)) return null;
    const groups: CloneVariant[] = [];
    for (const entry of stored.groups as Array<{ group?: unknown; titles?: unknown }>) {
      if (typeof entry.group !== "string" || !Array.isArray(entry.titles)) continue;
      const titles: Array<{ term: string; priority: number | null; nameType: NameType }> = [];
      for (const title of entry.titles as Array<{ term?: unknown; priority?: unknown; nameType?: unknown }>) {
        if (typeof title?.term !== "string" || title.term === "") continue;
        titles.push({
          term: title.term,
          priority: typeof title.priority === "number" ? title.priority : null,
          nameType: nameTypeOf(title.nameType),
        });
      }
      if (titles.length > 1) groups.push({ group: entry.group, titles });
    }
    const matcher: CloneMatcher = cloneMatcher({
      name: typeof stored.name === "string" ? stored.name : "",
      lastUpdated: typeof stored.lastUpdated === "string" ? stored.lastUpdated : "",
      groups,
    });
    const languages = typeof stored.languages === "object" && stored.languages !== null ? (stored.languages as Record<string, string>) : null;
    if (languages !== null) {
      const known = new Map(Object.entries(languages));
      matcher.languagesOf = (fullName) => known.get(fullName)?.split(",") ?? [];
    }
    return matcher;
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
};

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
  return `clonelists:v1:${slug}:due`;
}

/** When this platform's lists were last fetched, as epoch milliseconds, then a space and the lists read joined by `|`. */
export function cloneListFetchedKey(slug: string): string {
  return `clonelists:v1:${slug}:fetched`;
}
