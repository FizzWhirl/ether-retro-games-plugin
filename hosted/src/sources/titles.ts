// Title parsing: region, revision, and the key two titles share.
//
// The rules that matter:
//
//   * An unrecognised qualifier stays in the base title. Losing text from a title
//     is worse than carrying an annotation, and guessing a region would mislabel
//     the item.
//   * A region token outside the known set stays *out*: a wrong region is worse
//     than a missing one, because the client renders it.
//   * Title matching strips qualifiers, case, and punctuation, which is what
//     groups "Disc 1" and "Disc 2" under one game.

import { latelyMany } from "../remembered.ts";

/** Published region tokens. Extending this is a one-line change when a DAT shows one. */
export const REGION_TOKENS = new Set([
  "world", "usa", "europe", "japan", "australia", "asia", "brazil",
  "canada", "china", "france", "germany", "italy", "korea",
  "netherlands", "spain", "sweden", "taiwan", "uk", "russia", "unknown",
  "hong kong", "worldwide",
]);

const REVISION = /^(?:rev(?:ision)?\s+[0-9a-z]+|v[0-9]+(?:\.[0-9]+)*)$/i;

export interface Qualifiers {
  base: string;
  region: string;
  revision: string;
}

/**
 * Split a published title into base, region and revision, conservatively.
 *
 * `"Pokemon Red (Japan) (Rev 1)"` -> `{base: "Pokemon Red", region: "Japan",
 * revision: "Rev 1"}`. An all-qualifier title keeps its original form rather
 * than becoming empty, because an empty name cannot be matched at all.
 */
export const parseQualifiers = latelyMany((title: string): Readonly<Qualifiers> => {
  if (!title) return { base: "", region: "", revision: "" };
  // No parenthesis, no qualifier: the loop below would find nothing to consume. Most names are
  // like this, and in the guest `matchAll` alone costs more than the rest of the call.
  if (title.indexOf("(") < 0) {
    return { base: title.replace(/\s+/g, " ").trim() || title, region: "", revision: "" };
  }
  let region = "";
  let revision = "";
  const consumed = new Set<string>();

  for (const group of parentheticals(title)) {
    for (const raw of group.split(",")) {
      const token = raw.trim();
      if (!token) continue;
      if (!region && REGION_TOKENS.has(token.toLowerCase())) {
        region = token;
        consumed.add(group);
        continue;
      }
      if (!revision && REVISION.test(token)) {
        revision = token;
        consumed.add(group);
      }
    }
  }

  let base = title;
  for (const group of consumed) base = base.replace(`(${group})`, "");
  base = base.replace(/\s+/g, " ").trim();
  return { base: base || title, region, revision };
});

/**
 * The text inside each innermost `(…)` of a title, in order: what `title.matchAll(/\(([^()]*)\)/g)`
 * captures, found with `indexOf`.
 *
 * **`matchAll` is the expensive way to ask in the guest** — an iterator, a match object and a
 * capture per group, for a question that is "where are the next `(` and `)`". Every game of every
 * import asks it at least once (`groupGames`, `bareTitle`), so the scan is by index. The regex
 * matches at a `(` exactly when the next parenthesis after it is a `)`, and resumes after that `)`;
 * this does the same.
 */
export function parentheticals(title: string): string[] {
  const groups: string[] = [];
  let at = 0;
  for (;;) {
    const open = title.indexOf("(", at);
    if (open < 0) break;
    const close = title.indexOf(")", open + 1);
    // No `)` after this `(` means none after any later `(` either.
    if (close < 0) break;
    const nested = title.indexOf("(", open + 1);
    if (nested >= 0 && nested < close) {
      at = nested;
      continue;
    }
    groups.push(title.slice(open + 1, close));
    at = close + 1;
  }
  return groups;
}

/**
 * Every region a title may name, by the name No-Intro and Redump give it, keyed lower-case. Wider than
 * {@link REGION_TOKENS}, which titles are grouped by and the owner ranks: Argosy lets a rom naming no
 * region through any region filter, so a Polish release read as region-less was kept by an "include
 * USA" filter.
 */
const REGIONS: ReadonlyMap<string, string> = new Map(
  [
    "World", "USA", "Europe", "Japan", "Australia", "Asia", "Brazil", "Canada", "China", "France",
    "Germany", "Italy", "Korea", "Netherlands", "Spain", "Sweden", "Taiwan", "UK", "Russia", "Unknown",
    "Hong Kong", "Worldwide", "Argentina", "Austria", "Belgium", "Bulgaria", "Chile", "Croatia", "Czech",
    "Czech Republic", "Denmark", "Finland", "Greece", "Hungary", "India", "Ireland", "Israel", "Latin America",
    "Latvia", "Luxembourg", "Mexico", "New Zealand", "Norway", "Peru", "Poland", "Portugal", "Scandinavia",
    "Singapore", "Slovakia", "South Africa", "South Korea", "Switzerland", "Turkey", "United Kingdom",
  ].map((name) => [name.toLowerCase(), name]),
);

/**
 * The short names MAME and FinalBurn Neo give a region in an arcade set's title, and the region each
 * is: `Street Fighter II (US)`, `Final Fight (Euro 900613)`, `Alien vs. Predator (Hispanic 940520)`
 * (Capcom's Latin American sets).
 */
const SHORT_REGIONS: ReadonlyMap<string, string> = new Map([
  ["us", "USA"],
  ["euro", "Europe"],
  ["hispanic", "Latin America"],
]);

/** A tag that leads with a region's name or short name, longest first, and the rest after it. */
const LEADING_REGION = new RegExp(
  `^(${[...REGIONS.keys(), ...SHORT_REGIONS.keys()]
    .sort((a, b) => b.length - a.length)
    .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})(?![a-z0-9])(.*)$`,
  "i",
);

/**
 * What MAME and FinalBurn Neo write after a set's region, measured on catalogue-41's arcade titles: a
 * date, version or player count (`USA 940125`, `Europe 1.0`, `US 4 Players`), doubt (`World?`), a set,
 * version, revision or prototype (`US set 1`, `Japan ver 1.05`, `World revision 3`, `US Rev.A`), a board
 * code (`Asia TW 940412`, `World FX version`), another region (`USA and Canada`, `USA + Canada`), or one
 * of the words `Japan Resale Ver.`, `World old version`, `US location test`, `USA 941007 Phoenix
 * Edition` begin with. Anything else is a name that begins with a region's: TOSEC's publishers `(US
 * Gold)`, `(World Wide Expressive)`, `(Euro-Byte)`, and `(World Cup)`.
 */
const AFTER_REGION =
  /^(?:\?|\s+(?:\d|v\d|\+|\?|(?:set|ver|version|rev|revision|proto|prototype|bootleg|location|alt|old|new|resale|release|rent|phoenix|and)\b))/i;

/** A board code after a region (`TW`, `FX`): two capitals, so the case matters. */
const BOARD_CODE = /^\s+[A-Z]{2}\b/;

/** The region a tag leads with, and whether it is the whole tag but for a set's date. */
function leadingRegion(tag: string): { region: string; whole: boolean } | null {
  const match = LEADING_REGION.exec(tag.trim());
  if (match === null) return null;
  const rest = match[2]!;
  const whole = /^(?:\s+\d{6})?$/.test(rest);
  if (!whole && !AFTER_REGION.test(rest) && !BOARD_CODE.test(rest)) return null;
  const name = match[1]!;
  const region = REGIONS.has(name.toLowerCase()) ? name : SHORT_REGIONS.get(name.toLowerCase())!;
  return { region, whole };
}

/**
 * The region one tag of a title names, by the region's own name, or null. **The one rule for reading
 * a region** (1G1R's ranks, the RomM payload's `regions`, source matching): a tag that leads with a
 * region's name, or with one of the short names arcade sets use ({@link SHORT_REGIONS}), and nothing
 * after it but what MAME and FinalBurn Neo write there ({@link AFTER_REGION}): `USA 940125`, `US set 1`,
 * `Japan ver 1.05`, `Asia TW 940412`, `World?`. The name must end at a word's end, so `Chilean` or
 * `USAF` is no region; a tag whose region is not its first word (`Midway set 2`) is not read. A
 * region's name is spelled as the title spells it, a short name as the region's own.
 */
export function regionOf(tag: string): string | null {
  return leadingRegion(tag)?.region ?? null;
}

/** Whether a tag is a region and nothing else but a set's date (`Europe`, `USA 940125`; not `US set 1`). */
export function isRegionTag(tag: string): boolean {
  return leadingRegion(tag)?.whole === true;
}

/**
 * Every region a title names ({@link regionOf}), in order and deduplicated: each comma-separated part of
 * each group, and each part of one split at a slash, as MAME writes a set of two (`World/US`, `US /
 * Japan`).
 */
export function regionsIn(title: string): string[] {
  const found: string[] = [];
  // No parenthesis, no group: the common case, and `parentheticals` rather than `matchAll` for the
  // rest, for the reason its docstring gives. Cover matching asks this of every box it picks.
  if (title.indexOf("(") < 0) return found;
  const seen = new Set<string>();
  for (const group of parentheticals(title)) {
    for (const raw of group.split(/[,/]/)) {
      const region = regionOf(raw);
      if (region !== null && !seen.has(region.toLowerCase())) {
        seen.add(region.toLowerCase());
        found.push(region);
      }
    }
  }
  return found;
}

/**
 * The languages a title declares, in the order it lists them.
 *
 * No-Intro and Redump tag a release like `Virtuoso (Europe) (En,Fr,De)`, and that tag is the only
 * language information a DAT publishes — it is also what igir's `--prefer-language` reads. A
 * group of comma-separated two-letter codes is a language list; anything else in parentheses is
 * not, so `(USA)` and `(Rev 1)` are ignored.
 *
 * **Codes are matched against a whitelist rather than by shape**, because two-letter *region*
 * tokens exist — Acorn and Amiga sets use `(UK)` — and treating that as Ukrainian would rank a
 * British release as if it were foreign. Only the capitalised forms No-Intro actually emits are
 * accepted, and an unknown code is simply not a language.
 */
export const LANGUAGE_TOKENS = new Set([
  "Af", "Ar", "Bg", "Ca", "Cs", "Cy", "Da", "De", "El", "En", "Es", "Et", "Eu", "Fa", "Fi", "Fr",
  "Ga", "Gl", "He", "Hi", "Hr", "Hu", "Id", "Is", "It", "Ja", "Ko", "Lt", "Lv", "Ms", "Nl", "No",
  "Pl", "Pt", "Ro", "Ru", "Sk", "Sl", "Sq", "Sr", "Sv", "Sw", "Th", "Tr", "Uk", "Vi", "Zh", "Zu",
]);

export function languagesIn(title: string): string[] {
  const found: string[] = [];
  if (title.indexOf("(") < 0) return found;
  const seen = new Set<string>();
  for (const group of parentheticals(title)) {
    const tokens = group.split(",").map((raw) => raw.trim());
    // Every token must be a known language, or this group is something else entirely — a region
    // list (`Europe, USA`), a revision, a dump flag.
    if (tokens.length === 0 || !tokens.every((token) => LANGUAGE_TOKENS.has(token))) continue;
    for (const token of tokens) {
      if (!seen.has(token)) {
        seen.add(token);
        found.push(token);
      }
    }
  }
  return found;
}

/**
 * A language code as a translation tag writes it (`Eng`, `Fr`, `ESP`), as a DAT writes it in a
 * language list (`En`), or null. **The one table of translation codes**: 1G1R's `[T+Eng]` and a patch
 * file's `(Unl T+Fr)` are read by it.
 */
export function languageCode(code: string): string | null {
  const lower = code.toLowerCase();
  // Any two letters: a translation tag's code is an ISO one, Esperanto's `eo` among them.
  if (lower.length === 2) return lower.charAt(0).toUpperCase() + lower.charAt(1);
  return THREE_LETTER[lower] ?? null;
}

const THREE_LETTER: Record<string, string> = {
  eng: "En", fre: "Fr", fra: "Fr", ger: "De", deu: "De", spa: "Es", esp: "Es", ita: "It", por: "Pt", bra: "Pt", rus: "Ru",
  chi: "Zh", pol: "Pl", swe: "Sv", dut: "Nl", gre: "El", kor: "Ko", jap: "Ja", fin: "Fi", nor: "No", dan: "Da",
  hun: "Hu", tur: "Tr", cat: "Ca", ara: "Ar", heb: "He", cze: "Cs", vie: "Vi", ind: "Id", rom: "Ro",
};

/**
 * The three-letter codes read standing alone in a file's name (`FOTNS_ENG`, `[GER 1.2.2]`): those no
 * word of a name is (`rom`, `por`, `cat`, `ind` are), and not `jap`, which names the base a patch was
 * made for (`sd3_jap_ita`) as often as a language.
 */
const LONE_CODES = new Set(["eng", "fre", "fra", "ger", "deu", "spa", "esp", "ita", "rus"]);

/** A language's own name, English or its own, accents folded, as a file names it. */
const LANGUAGE_NAMES: Record<string, string> = {
  english: "En", french: "Fr", francais: "Fr", german: "De", deutsch: "De", spanish: "Es", espanol: "Es",
  italian: "It", italiano: "It", portuguese: "Pt", portugues: "Pt", russian: "Ru", dutch: "Nl", polish: "Pl",
  swedish: "Sv", chinese: "Zh", korean: "Ko", japanese: "Ja", greek: "El", turkish: "Tr", catalan: "Ca",
  indonesian: "Id", finnish: "Fi", norwegian: "No", danish: "Da", hungarian: "Hu", czech: "Cs", arabic: "Ar",
  hebrew: "He", vietnamese: "Vi", romanian: "Ro", galician: "Gl", basque: "Eu", estonian: "Et", ukrainian: "Uk",
  bulgarian: "Bg", croatian: "Hr", serbian: "Sr", slovak: "Sk", slovenian: "Sl", lithuanian: "Lt", latvian: "Lv",
  icelandic: "Is", persian: "Fa", thai: "Th", malay: "Ms", albanian: "Sq", afrikaans: "Af", welsh: "Cy",
};

/**
 * The words after a language's name that make it something other than the game's text: its voices
 * (`Japanese Voice`), its sprites or its title screen (`Korean Sprite Hack`).
 */
const NOT_THE_TEXT = new Set(["voice", "voices", "audio", "dub", "dubbed", "sprite", "sprites", "title", "logo", "graphics", "gfx", "font"]);

/** A translation tag: `T+Eng`, `T-Fr`, `t+eng 1.1`, `[T+Ger_1.00_Poe]`, in any brackets or none. */
const TRANSLATION_TAG = /(?:^|[^a-z0-9])t\s?[+-]\s?([a-z]{2,3})(?![a-z])/gi;

/**
 * The one language a name says it is in, or null: a patch file's name, as an archive of several
 * names each (`Magic Madness (Unl T+Fr).ips`). A translation tag decides when it names one language;
 * else a language's name (`(French)`, `Español Latino`), a lone three-letter code (`FOTNS_ENG`) or a
 * language list (`(Fr)`), when they agree on one. A name saying two (`sd3_eng_ita`, from English to
 * Italian) says none for certain, and a bare two-letter word (`akimw_it_patch`) is no language.
 */
export function languageNamed(name: string): string | null {
  const spoken = foldUnicode(name).replace(/_+/g, " ");
  const one = (codes: ReadonlyArray<string | null>): string | null => {
    const found = new Set(codes.filter((code): code is string => code !== null));
    return found.size === 1 ? [...found][0]! : null;
  };
  const tagged = [...spoken.matchAll(TRANSLATION_TAG)].map((match) => languageCode(match[1]!));
  if (tagged.some((code) => code !== null)) return one(tagged);
  const words = spoken.toLowerCase().split(/[^a-z]+/).filter((word) => word !== "");
  return one([
    ...words.map((word, at) => (NOT_THE_TEXT.has(words[at + 1] ?? "") ? null : (LANGUAGE_NAMES[word] ?? (LONE_CODES.has(word) ? languageCode(word) : null)))),
    ...languagesIn(spoken),
  ]);
}

/** The key two titles share when they are the same game. */
export function titleKey(title: string): string {
  return parseQualifiers(title)
    .base.toLowerCase()
    .replace(/[^0-9a-z]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const ASCII_ONLY = /^[\x00-\x7f]*$/;

/**
 * Canonicalise characters that mean the same letter, and never guess.
 *
 * `Alien³` and `Alien 3` are one game written two ways; so are `A-mazing` and `Amazing`.
 * Compatibility decomposition turns the superscript into the digit and drops the accents,
 * which is a rewriting rule rather than a similarity score — the two names still have to
 * agree exactly afterwards.
 *
 * This was missing from the first version of the port, and the difference it made was the
 * case this function's own docstring names: `Alien³ (USA)` keyed as `alien` instead of
 * `alien3`, so the box art for a landmark game matched nothing.
 */
export function foldUnicode(text: string): string {
  // ASCII has nothing to decompose and no marks, and is nearly every title.
  if (ASCII_ONLY.test(text)) return text;
  return text.normalize("NFKD").replace(/\p{M}/gu, "");
}

/** Words a title may write differently or leave out: `The Legend of Zelda` is `Legend of Zelda, The`, and `&` is `and`. */
const LOOSE_WORDS = new Set(["the", "a", "an", "and"]);

/**
 * The words a title or a search is found by: folded, lower-case, without punctuation, articles or "and".
 * `"The Legend of Zelda: Ocarina of Time"` and `"Legend of Zelda, The - Ocarina of Time"` have the same ones.
 */
export function searchWords(text: string): string[] {
  return foldUnicode(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "" && !LOOSE_WORDS.has(word));
}

/**
 * A title compared without punctuation or separators at all.
 *
 * The most forgiving tier: `Alien³` folds to `Alien3` while the other side says `Alien 3`,
 * so removing the spaces is what makes them one string. Callers **must refuse to resolve
 * when a loose key spans more than one title**, because this form is forgiving enough to
 * merge two different games.
 */
export function looseTitle(name: string): string {
  return looseOfBare(bareTitle(name));
}

/**
 * `titleKey(bare)` without its separators — which is `bare`'s letters and digits, in order.
 *
 * `bareTitle` only returns once `parseQualifiers` has nothing left to consume, and lower-cases and
 * squeezes the result, so `titleKey` would hand `bare` back with its punctuation turned into
 * spaces, and the spaces go next. Doing that directly skips a second qualifier parse per title.
 */
export function looseOfBare(bare: string): string {
  return bare.replace(/[^0-9a-z]/g, "");
}

/** `squashedTitle` from an already-bare name. */
export function squashedOfBare(bare: string): string {
  let stem = bare.indexOf("(") >= 0 ? bare.replace(TRAILING_GROUPS, "") : bare;
  // A version tail ends in a digit or a dot (`v1.03`, `Rev 2`), so only such a title can have one.
  const last = stem.charCodeAt(stem.length - 1);
  if ((last >= 48 && last <= 57) || last === 46 || last === 32) stem = stem.replace(VERSION_TAIL, "");
  return stem.replace(/[^0-9a-z]/g, "");
}

/** `tokenTitle` from an already-bare name. `bareTitle` lower-cases, so the words are matched as they stand. */
export function tokenOfBare(bare: string): string[] {
  return bare.match(/[0-9a-z]+/g)?.sort() ?? [];
}

/** Every matching tier's key for one name. */
export interface TitleForms {
  bare: string;
  loose: string;
  squashed: string;
  /** {@link tokenTitle}'s words, joined by one space. */
  token: string;
}

/**
 * All four tier keys at once, folding and stripping the name **once**.
 *
 * Each tier function starts from `bareTitle`, so asking for all four separately did that work four
 * times. That is the difference between an index that is cheap to build and one that is not: the
 * LaunchBox store builds one key set per stored game, and in the guest any repeated string work
 * is paid in microseconds per character.
 */
export function titleForms(name: string): TitleForms {
  const bare = bareTitle(name);
  return {
    bare,
    loose: looseOfBare(bare),
    squashed: squashedOfBare(bare),
    token: tokenOfBare(bare).join(" "),
  };
}

/** Any parenthetical group, eagerly. Only used to build the most forgiving tier. */
const TRAILING_GROUPS = /\([^)]*\)/g;
/**
 * A trailing version marker: `v10`, `v1.03`, `Rev 2`, `version 3`. Requires a digit, so a
 * title ending in the letter `V` is untouched.
 */
const VERSION_TAIL = /\s+(?:v|rev\.?|version)\s*\d[\d.]*\s*$/i;

/**
 * The bare title with *every* parenthetical group removed and squeezed.
 *
 * The last-resort tier, for names whose qualifiers a DAT vocabulary does not know.
 * MAME-derived lists are full of them: `A Mind Forever Voyaging (R77)`,
 * `Buddy System 128 v10`, `Some Game (Set 1)`. `parseQualifiers` keeps those in the title on
 * purpose — it will not guess that `(R77)` means nothing — so a LaunchBox entry called plain
 * `A Mind Forever Voyaging` would never match it.
 *
 * Forgiving enough to merge two genuinely different releases, so callers **must refuse to
 * answer when one key has more than one owner**.
 */
export function squashedTitle(name: string): string {
  return squashedOfBare(bareTitle(name));
}

/**
 * A title as its words, in any order.
 *
 * Every other tier keeps word order, and databases disagree about it constantly for numbered
 * titles: No-Intro files `007 - GoldenEye (USA)` where LaunchBox and libretro both say
 * `GoldenEye 007`, so the two never meet and a landmark game is left with no art and no
 * description. Sorting the words is a rewriting rule, not a similarity score — the two names
 * must still contain exactly the same words, counted the same number of times.
 *
 * Measured over 109,260 LaunchBox keys, only 0.2% gain a second owner under this form, and
 * callers refuse to answer when that happens.
 */
export function tokenTitle(name: string): string[] {
  return tokenOfBare(bareTitle(name));
}

/**
 * A trailing file extension: a dot then up to five letters and digits, at least one a letter, and
 * nothing after. `.zip`, `.7z`, `.u1` and `.chd` are; the dot in `Dr. Mario (USA)`, `Super Mario Bros.
 * 3`, `(USA, rev. 1)` and `v1.1` is not.
 */
const EXTENSION = /\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{1,5}$/;

/**
 * A name without its file extension, when it has one.
 *
 * It used to cut at the last dot whatever followed, so a title was cut at any dot in it: `Dr. Mario
 * (USA)` keyed as `dr` and `Super Mario Bros. 3 (USA)` as `super mario bros`, the first game's key.
 * Measured on box art: `Advance Wars (USA, rev. 1)` keyed as `advance wars (usa, rev` and found
 * nothing. A search built from it asked archive.org for "dr".
 */
export function withoutExtension(name: string): string {
  const match = EXTENSION.exec(name);
  return match !== null && match.index > 0 ? name.slice(0, match.index) : name;
}

/**
 * A file's name without its extension, hash tail or qualifiers.
 *
 * `"Tetris (World) (Rev 1).gb"` -> `"tetris"`. Used to recognise the same dump
 * published under two spellings, never to serve something unverified.
 */
export const bareTitle = latelyMany((name: string): string => {
  // Folded first, so every tier that builds on this inherits it: `Alien³` and `Alien 3`
  // must key the same, and a superscript is otherwise stripped rather than read.
  name = foldUnicode(name);
  const stem = withoutExtension(name);
  let current = stem.indexOf("[") >= 0 ? stem.replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, "") : stem;
  for (;;) {
    const { base } = parseQualifiers(current);
    if (base === current) break;
    current = base;
    // A base with no `(` left is already a fixed point: `parseQualifiers` would only squeeze its
    // whitespace, which it has just done. Most names stop here, one parse sooner.
    if (current.indexOf("(") < 0) break;
  }
  return current.replace(/\s+/g, " ").trim().toLowerCase();
});

/** TOSEC's date group: `1986`, `19xx`, `198x`, `1986-05`, `1986-05-12`, `1986-xx-xx`. */
const TOSEC_DATE = /^(?:19|20)[0-9x]{2}(?:-[0-9x]{2}(?:-[0-9x]{2})?)?$/i;

/** A name split as TOSEC writes one: the title (a version and `(demo)` included), and the publisher. */
export interface TosecName {
  /** Everything before the date group, trimmed: `Tetris v1.1`, `10th Frame`. */
  title: string;
  /** The group right after the date, `-` when TOSEC does not know it. */
  publisher: string;
  /** Everything after the publisher's group: system, video, country, language, status, media, flags. */
  rest: string;
}

/**
 * A name in TOSEC's convention, `Title version (demo) (Date)(Publisher)(System)…[flags]`, split into its
 * title and publisher, or null when it has no date group followed at once by another group, which is how
 * TOSEC alone writes a name. A No-Intro, Redump or libretro name has neither: `(1986)` alone after a title
 * is not enough, since a title may end in a year.
 */
export function tosecName(name: string): TosecName | null {
  if (name.indexOf("(") < 0) return null;
  for (let at = name.indexOf("("); at >= 0; at = name.indexOf("(", at + 1)) {
    const close = name.indexOf(")", at);
    if (close < 0) return null;
    if (!TOSEC_DATE.test(name.slice(at + 1, close)) || name[close + 1] !== "(") continue;
    const end = name.indexOf(")", close + 1);
    if (end < 0) return null;
    const title = name.slice(0, at).trim();
    return title === "" ? null : { title, publisher: name.slice(close + 2, end).trim(), rest: name.slice(end + 1) };
  }
  return null;
}

/** TOSEC's country codes (ISO 3166, `EU` for Europe), by the region name {@link regionsIn} gives each. */
const TOSEC_COUNTRIES: ReadonlyMap<string, string> = new Map([
  ["US", "USA"], ["JP", "Japan"], ["EU", "Europe"], ["GB", "UK"], ["DE", "Germany"], ["FR", "France"], ["ES", "Spain"],
  ["IT", "Italy"], ["NL", "Netherlands"], ["SE", "Sweden"], ["AU", "Australia"], ["BR", "Brazil"], ["CA", "Canada"],
  ["CN", "China"], ["KR", "Korea"], ["TW", "Taiwan"], ["RU", "Russia"], ["HK", "Hong Kong"], ["AT", "Austria"],
  ["BE", "Belgium"], ["BG", "Bulgaria"], ["CL", "Chile"], ["HR", "Croatia"], ["CZ", "Czech"], ["DK", "Denmark"],
  ["FI", "Finland"], ["GR", "Greece"], ["HU", "Hungary"], ["IN", "India"], ["IE", "Ireland"], ["IL", "Israel"],
  ["MX", "Mexico"], ["NZ", "New Zealand"], ["NO", "Norway"], ["PE", "Peru"], ["PL", "Poland"], ["PT", "Portugal"],
  ["SG", "Singapore"], ["SK", "Slovakia"], ["ZA", "South Africa"], ["CH", "Switzerland"], ["TR", "Turkey"],
]);

/**
 * Every region a name gives, as {@link regionsIn} reads it and, for a TOSEC name ({@link tosecName}), its
 * country group after the publisher too (`(JP)`, `(EU-US)`), which TOSEC writes as upper-case ISO codes
 * and `regionsIn` does not read: `Bomber Man Special (1986)(Hudson Soft)(JP)` is MSX's `(Japan)` release.
 * Asked by name matching, never by the regions a client is shown.
 */
export function nameRegions(name: string): string[] {
  const found = regionsIn(name);
  const tosec = tosecName(name);
  if (tosec === null) return found;
  const seen = new Set(found.map((region) => region.toLowerCase()));
  for (const group of parentheticals(tosec.rest)) {
    if (!/^[A-Z]{2}(?:-[A-Z]{2})*$/.test(group)) continue;
    for (const code of group.split("-")) {
      const region = TOSEC_COUNTRIES.get(code);
      if (region !== undefined && !seen.has(region.toLowerCase())) {
        seen.add(region.toLowerCase());
        found.push(region);
      }
    }
  }
  return found;
}

const DISC = /(?:disc|disk|side|face|tape)\s*([0-9]+|[a-d])/i;

/**
 * The disc number a file name carries, when it carries one.
 *
 * A multi-part set is only ordered into a playlist when every part is numbered.
 * A cartridge split into `u1` and `u2` chips is not a multi-disc set, and sorting
 * it as one produces a playlist that opens on the character ROM — a real defect
 * the Python side shipped once.
 */
export function discNumber(name: string): number | null {
  const match = DISC.exec(name);
  if (!match) return null;
  const raw = (match[1] ?? "").toLowerCase();
  if (/^[0-9]+$/.test(raw)) return Number(raw);
  if (/^[a-d]$/.test(raw)) return raw.charCodeAt(0) - 96;
  return null;
}

// ---------------------------------------------------------------------------
// Grouping keys
// ---------------------------------------------------------------------------

/**
 * The disc qualifier in a published game name.
 *
 * Multi-disc games are published as separate records — "Game (Disc 1)" and
 * "Game (Disc 2)" — not as one record with two roms, so grouping on the
 * published name turns one game into three.
 */
// A disc, disk, tape, part or side of one game: Redump's `(Disc 2)`, No-Intro's `(Disk 1)` (FDS's two-disk
// games were listed as two games until 0.60.47), TOSEC's `(Part 1 of 3)`, `(Tape 2 of 2)` and `(Side B)`.
// A lettered disc (`(Disc A)`) is not one: PC-FX lists the game beside its lettered discs, so which
// records are the pieces is not known from the name.
const DISC_QUALIFIER = /\(\s*(?:(?:disc|disk)\s*(?:[0-9]+|[ivx]+)(?:\s+of\s+[0-9]+)?|(?:part|tape)\s*[0-9]+\s+of\s+[0-9]+|side\s*[ab])\s*\)/gi;

/**
 * No-Intro's CDN dumps list one file per variant, each with its hash in the
 * name: "Bird Hunt [f47b167f]". Eight hex digits only: No-Intro's own flags
 * (`[!]`, `[b]`, `[T+Eng]`) are different releases and must stay.
 */
const DUMP_HASH = /\s*\[[0-9a-fA-F]{8}\]\s*$/;

const ROMAN: Record<string, number> = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8,
};

/** A game name without its disc qualifier or its dump hash: the title a person reads. */
export function baseName(gameName: string): string {
  let name = gameName;
  if (name.endsWith("]")) {
    const match = DUMP_HASH.exec(name);
    if (match) name = name.slice(0, match.index);
  }
  return discFree(name);
}

/**
 * The name that decides which records are one game: the disc qualifier goes, the dump hash stays.
 *
 * **The hash tail is an identity, not decoration.** `hasheous.ts` `disambiguate` appends it to
 * keep two alternate dumps of one game apart, and grouping on `baseName` stripped exactly that
 * tail — so the split was undone and two complete files became one "two-part" game, which the
 * resolver then refused. Measured on six live dumps: 355 of 2,490 games, every multi-part game
 * those dumps produced. Only the disc qualifier joins records, because only discs are pieces.
 */
export function groupName(gameName: string): string {
  return discFree(gameName);
}

function discFree(name: string): string {
  const lowered = name.toLowerCase();
  if (!/dis[ck]|part|tape|side/.test(lowered) && !name.includes("  ")) return name.trim();
  return name.replace(DISC_QUALIFIER, "").replace(/\s+/g, " ").trim();
}

/**
 * Sequential media markers: a disc, disk, face or side.
 *
 * Two shapes, because both are published: the qualified `(Disk 1 of 2)` that
 * TOSEC writes, and the bare `Disc 1` that Redump's cue files use. A `.prg` and
 * a `.chr` are not sequential media; they are the two chips inside one cartridge.
 */
const MEDIA_MARKER =
  /\(\s*(?:disc|disk|face|side)\s*([0-9]+|[ivx]+|[a-d])\s*(?:of\s*[0-9]+)?\s*\)|\[\s*(?:disc|disk|face|side)\s*([0-9]+|[a-d])\s*\]|\b(?:disc|disk|face|side)[ _-]*(?:([0-9]+)([a-d])?|([a-d]))\b/i;

const LETTERS: Record<string, number> = { a: 1, b: 2, c: 3, d: 4 };

/**
 * Which piece of sequential media this name is, or 0 when it is not one.
 *
 * Distinct from `discNumber`, which only knows discs and is used for grouping.
 * This answers the question assembly asks: is a playlist meaningful here? A
 * sub-lettered face — `(face 1a)` — takes its number from the digit, so face 1a
 * and face 2a are not the same piece.
 */
export function sequenceNumber(name: string): number {
  const lowered = name.toLowerCase();
  if (!["disc", "disk", "face", "side"].some((word) => lowered.includes(word))) return 0;
  const match = MEDIA_MARKER.exec(name);
  if (!match) return 0;
  const raw = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "").toLowerCase();
  if (!raw) return 0;
  if (/^[0-9]+$/.test(raw)) return Number(raw);
  return ROMAN[raw] ?? LETTERS[raw] ?? 0;
}

/** The order a set's parts are handed over in: media piece, then disc, then name. */
export function partOrder(names: string[]): number[] {
  // **One name is the common case, and its order is the given one.** Every record of a game usually
  // carries the game's name (a 3DS title is eight files under one name), and equal keys keep their
  // order in a stable sort, so there is nothing to compute. Otherwise each distinct name's keys are
  // worked out once: they are regex walks, and the comparator used to be the only caller.
  const first = names[0];
  if (names.every((name) => name === first)) return names.map((_, index) => index);
  const keys = new Map<string, readonly [number, number]>();
  const keyOf = (name: string): readonly [number, number] => {
    let key = keys.get(name);
    if (key === undefined) {
      key = [sequenceNumber(name), discNumber(name) ?? 0];
      keys.set(name, key);
    }
    return key;
  };
  return names
    .map((name, index) => ({ index, name, key: keyOf(name) }))
    .sort((a, b) => {
      for (let i = 0; i < 2; i += 1) {
        if (a.key[i] !== b.key[i]) return a.key[i]! - b.key[i]!;
      }
      // Equal strings compare equal; `localeCompare` is only asked about different ones.
      return a.name === b.name ? 0 : a.name.localeCompare(b.name);
    })
    .map((entry) => entry.index);
}
