// One catalogue from every provider that lists a platform (DAT study, 2026-12-09, stage 2).
//
// An import reads its platform's primary source (a Hasheous dump, a DAT or a MAME list) and then
// every other source pinned for it (`also` in `dat-sources.json`): the No-Intro or Redump DAT libretro
// mirrors, a MAME software list, and the trusted records of a Hasheous dump that its conversion did not
// choose. Each arrives as DAT records already cut to the kinds the owner lists; this module merges them.
//
// ## The rules
//
// - **A dump is one file hash** (SHA-1, else CRC-32 and size). A dump already in the catalogue adds
//   nothing, whoever lists it again; when a better authority lists it, that authority names it
//   (No-Intro, then Redump, MAME, TOSEC, libretro), so a MAME-named Atari 2600 cartridge takes
//   No-Intro's name and tags.
// - **A release is a title with its regions, revision and other tags** (`releaseKey`). A new dump of a
//   one-file release already listed is another good copy of it: its SHA-1 joins the release's accepted
//   checksums (`altSha1`) rather than listing the game twice. A TOSEC `[a]` alternate is the same.
// - **Anything else is a new game**, named in No-Intro's shape when it came from TOSEC
//   (`tosecToNoIntro`), so 1G1R and the clients' tag filters see one convention.
//
// - **On a home computer a release has a publisher too, and its files a form** (ADR-0126): see `MergeOptions`.
//
// Multi-file games (discs, multi-disk floppies) are taken whole or not at all: a set that shares a file
// with one already listed is the same game, and one whose release is listed is left out rather than
// merged part by part.

import type { DatRecord } from "./dat.ts";
import { DISC_FILE, SHEET } from "./disc-files.ts";
import { foldUnicode, groupName, parentheticals, parseQualifiers, regionsIn, sequenceNumber } from "./titles.ts";
import { extensionSuffix } from "./names.ts";

/** Who named a record, best first. */
// `enroms` is archive.org's En-ROMs fan translations (`enroms.ts`), ranked last: a dump another
// authority lists is named by it. `rapatches` is RetroAchievements' patched games (`rapatches.ts`),
// files no DAT lists, made at play from a base and a patch; `romhacking` is Romhacking.net's (`romhacking.ts`),
// made the same way.
export type Authority = "nointro" | "redump" | "mame" | "tosec" | "libretro" | "enroms" | "rapatches" | "romhacking";

// @full-only
const RANK: Record<Authority, number> = { nointro: 0, redump: 1, mame: 2, tosec: 3, libretro: 4, enroms: 5, rapatches: 6, romhacking: 7 };
// @end-full
// @marketplace const RANK = { nointro: 0, redump: 1, mame: 2, tosec: 3, libretro: 4 };

/** One provider's records for a platform. */
export interface ProviderRecords {
  authority: Authority;
  records: readonly DatRecord[];
}

/** How a merge reads its platform. */
export interface MergeOptions {
  /**
   * A floppy or tape computer's extensions, best first. With them (ADR-0126) TOSEC's releases of one title
   * by different publishers are games of their own, a game of several forms is listed as the first, and
   * a better authority can name a game whose file it lists only as a copy.
   */
  forms?: readonly string[];
}

/** What a merge added, for the import's header and log. */
export interface MergeReport {
  /** New games, by the authority that listed them. */
  games: Map<Authority, number>;
  /** Dumps added as another good copy of a listed release. */
  alternates: number;
  /** Listed games renamed by a better authority. */
  renamed: number;
  /** A homebrew's older development builds left out (`foldBuilds`). */
  folded?: number;
}

/** A homebrew, by the tags No-Intro gives it. */
const HOMEBREW = /\((?:Aftermarket|Homebrew)\)/i;
/** A development build's own tags: a version, a dated build, a numbered prototype or beta. */
const BUILD_TAG = /\s*\((v[0-9][^)]*|[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{8}|Proto(?:\s+[0-9]+)?|Beta(?:\s+[0-9]+)?|Alt(?:\s+[0-9]+)?)\)/gi;

/** How new a build is: a release before any prototype or beta, then the highest version, number and date. */
function buildRank(gameName: string): (number | string)[] {
  const tags = [...gameName.matchAll(BUILD_TAG)].map((match) => match[1]!);
  const development = tags.some((tag) => /^(proto|beta)/i.test(tag));
  const version = tags.find((tag) => /^v[0-9]/i.test(tag))?.slice(1).split(/[^0-9]+/).filter((part) => part !== "").map(Number) ?? [];
  const numbered = Number(tags.map((tag) => /^(?:proto|beta)\s+([0-9]+)$/i.exec(tag)?.[1]).find((n) => n !== undefined) ?? 0);
  const dated = tags.find((tag) => /^[0-9]{4}-?[0-9]{2}-?[0-9]{2}$/.test(tag))?.replace(/-/g, "") ?? "";
  return [development ? 1 : 0, ...[0, 1, 2, 3].map((at) => -(version[at] ?? 0)), -numbered, dated];
}

function newer(left: (number | string)[], right: (number | string)[]): boolean {
  for (let at = 0; at < left.length; at += 1) {
    const a = left[at]!;
    const b = right[at]!;
    if (a === b) continue;
    // A date is compared as text, the later first; an undated build is older than a dated one.
    if (typeof a === "string" && typeof b === "string") return a !== "" && (b === "" || a > b);
    return (a as number) < (b as number);
  }
  return false;
}

/**
 * **A homebrew's development builds are one entry** (DAT study, owner's decision 6): the builds No-Intro
 * lists of an aftermarket game (`Black Box Challenge (World) (Beta 1)` to `(Beta 7)`, `The Void` and
 * `(v1.1)`) fold to the newest, a release before any prototype or beta. Measured on the merged NES
 * catalogue (2026-12-09): 1,680 homebrew entries are 1,188 games.
 */
export function foldBuilds(records: readonly DatRecord[]): { records: DatRecord[]; folded: number } {
  const best = new Map<string, { name: string; rank: (number | string)[] }>();
  const keyOf = (name: string) => name.replace(BUILD_TAG, "").replace(/\s+/g, " ").trim().toLowerCase();
  for (const record of records) {
    if (!HOMEBREW.test(record.gameName)) continue;
    const key = keyOf(record.gameName);
    const held = best.get(key);
    if (held?.name === record.gameName) continue;
    const rank = buildRank(record.gameName);
    if (held === undefined || newer(rank, held.rank)) best.set(key, { name: record.gameName, rank });
  }
  const dropped = new Set<string>();
  const out = records.filter((record) => {
    if (!HOMEBREW.test(record.gameName) || best.get(keyOf(record.gameName))!.name === record.gameName) return true;
    dropped.add(record.gameName);
    return false;
  });
  return { records: out, folded: dropped.size };
}

/**
 * **One cartridge, one form** (ADR-0039), for the platforms that read one file to a game: where a game
 * lists one file in several forms, the same name with another extension (Jaguar's `Zoop (USA,
 * Europe).j64` and `.rom`, Lynx's `.lnx` and `.lyx`, Atari 7800's `.a78` and `.bin`), only the form
 * `extensions` ranks first is kept. The Hasheous conversion already chooses so (`oneFilePerGame`); a DAT
 * merged beside it (libretro's No-Intro DAT lists each form as its own entry under one game name) did
 * not, so its game was one set of every form, which the play refused unless every form was found: on
 * the test instance (2026-12-18) one answered `no_source`, "the set cannot be whole without" the second
 * form. Files of other names (a disc's tracks, dated builds) are left as they are, and so is a
 * form `extensions` does not name when none of the game's forms is named.
 */
export function oneFormPerFile(records: readonly DatRecord[], extensions: readonly string[]): DatRecord[] {
  const order = extensions.map((extension) => extension.toLowerCase());
  const rank = (record: DatRecord): number => {
    const dot = record.romName.lastIndexOf(".");
    const at = dot < 0 ? -1 : order.indexOf(record.romName.slice(dot + 1).toLowerCase());
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const best = new Map<string, number>();
  /**
   * **A file named twice in different case is one file.** A dump that lists `Rock n' Roll Racing (USA)`
   * and `Rock N' Roll Racing (USA)`, two dumps of one cart, made two games the grouping then joined
   * (it compares names without case) into one set of both: no play makes it whole. The first listed
   * is kept and the other is another good copy of it, as the merge treats a further source's.
   */
  const fileOf = (record: DatRecord): string => `${record.gameName.toLowerCase()}\u0000${stem(record.romName).toLowerCase()}`;
  for (const record of records) {
    const key = fileOf(record);
    best.set(key, Math.min(best.get(key) ?? Number.MAX_SAFE_INTEGER, rank(record)));
  }
  const kept = new Map<string, number>();
  const out: DatRecord[] = [];
  for (const record of records) {
    const key = fileOf(record);
    if (rank(record) !== best.get(key)) continue;
    const at = kept.get(key);
    if (at === undefined) {
      kept.set(key, out.length);
      out.push(record);
      continue;
    }
    const held = out[at]!;
    if (held.size !== null && record.size !== null && held.size !== record.size) continue;
    const alternates = new Set([...(held.altSha1 ?? []), ...(record.altSha1 ?? [])]);
    if (record.sha1) alternates.add(record.sha1.toLowerCase());
    alternates.delete(held.sha1.toLowerCase());
    if (alternates.size > 0) out[at] = { ...held, altSha1: [...alternates].sort() };
  }
  return out;
}

/** No cartridge of any platform here is larger (NES's largest multicart is 128 MiB). */
const LARGEST_CARTRIDGE = 128 * 1024 * 1024;

/**
 * **A cartridge platform lists cartridges.** A dump files the odd disc under its cartridge system: Genesis
 * held Pier Solar's 594 MB soundtrack CD and a PlayStation 2 karaoke disc, 32X a Sega CD 32X game, and
 * Jaguar 32 Jaguar CD games (catalogue-32), none of which its emulators open. A game with a disc's file,
 * or a file larger than any cartridge, is left out.
 */
export function cartridgesOnly(records: readonly DatRecord[]): DatRecord[] {
  const discs = new Set<string>();
  for (const record of records) {
    if (DISC_FILE.test(record.romName) || (record.size ?? 0) > LARGEST_CARTRIDGE) discs.add(record.gameName);
  }
  return discs.size === 0 ? [...records] : records.filter((record) => !discs.has(record.gameName));
}

/**
 * The records of games another platform lists, left out: a game is dropped when any of its files is a
 * dump `others` holds. MAME's Videopac list holds every Odyssey 2 cart and every Videopac+ one, which
 * the platforms of those names list, so Videopac listed 132 of Odyssey 2's 136 games again.
 */
export function withoutOthers(records: readonly DatRecord[], others: readonly DatRecord[]): DatRecord[] {
  const held = new Set<string>();
  for (const record of others) {
    held.add(dumpKey(record));
    if (record.crc32) held.add(`${record.crc32.toLowerCase()}:${record.size ?? ""}`);
  }
  const elsewhere = new Set<string>();
  for (const record of records) {
    if (held.has(dumpKey(record)) || (record.crc32 !== "" && held.has(`${record.crc32.toLowerCase()}:${record.size ?? ""}`))) elsewhere.add(record.gameName);
  }
  return elsewhere.size === 0 ? [...records] : records.filter((record) => !elsewhere.has(record.gameName));
}

// @full-only
const AUTHORITY_NAMES: Record<Authority, string> = { nointro: "No-Intro", redump: "Redump", mame: "MAME", tosec: "TOSEC", libretro: "libretro", enroms: "En-ROMs", rapatches: "RetroAchievements", romhacking: "Romhacking.net" };
// @end-full
// @marketplace const AUTHORITY_NAMES = { nointro: "No-Intro", redump: "Redump", mame: "MAME", tosec: "TOSEC", libretro: "libretro" };

/** The import's header with what the merge added: `… + 120 games (No-Intro 100, TOSEC 20), 300 more copies`. */
export function mergedHeader(header: string, report: MergeReport): string {
  const added = [...report.games].sort((a, b) => b[1] - a[1]);
  const total = added.reduce((sum, [, count]) => sum + count, 0);
  const parts: string[] = [];
  if (total > 0) parts.push(`${total} games from ${added.map(([authority, count]) => `${AUTHORITY_NAMES[authority]} ${count}`).join(", ")}`);
  if (report.alternates > 0) parts.push(`${report.alternates} more good copies`);
  if (report.renamed > 0) parts.push(`${report.renamed} renamed`);
  if ((report.folded ?? 0) > 0) parts.push(`${report.folded} older homebrew builds folded`);
  return parts.length > 0 ? `${header} + ${parts.join(", ")}` : header;
}

/** A Hasheous signature label as an authority, or null for one that names nothing. */
export function authorityOfLabel(label: string): Authority | null {
  switch (label) {
    case "NoIntros":
      return "nointro";
    case "Redump":
      return "redump";
    case "MAMERedump":
      return "mame";
    case "TOSEC":
      return "tosec";
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// TOSEC names in No-Intro's shape
// ---------------------------------------------------------------------------------------------

/** TOSEC's country codes, as the region No-Intro writes. */
const TOSEC_COUNTRIES: Record<string, string> = {
  AE: "United Arab Emirates", AS: "Asia", AT: "Austria", AU: "Australia", BE: "Belgium", BR: "Brazil",
  CA: "Canada", CH: "Switzerland", CN: "China", CZ: "Czech", DE: "Germany", DK: "Denmark", ES: "Spain",
  EU: "Europe", FI: "Finland", FR: "France", GB: "UK", GR: "Greece", HK: "Hong Kong", HU: "Hungary",
  IT: "Italy", JP: "Japan", KR: "Korea", NL: "Netherlands", NO: "Norway", PL: "Poland", PT: "Portugal",
  RU: "Russia", SE: "Sweden", TW: "Taiwan", US: "USA",
};

const DEV_STATUS: Record<string, string> = { alpha: "Alpha", beta: "Beta", preview: "Preview", "pre-release": "Beta", proto: "Proto" };

/** A TOSEC media marker, `(Disk 1 of 2)`, `(Side A)`: the file's place in its set, not the game's name. */
const TOSEC_MEDIA = /^(?:disk|disc|side|tape|part|file|cart)\s+[0-9a-z]+(?:\s+of\s+[0-9]+)?$/i;

/** A TOSEC date: `1985`, `198x`, `1985-03`, `1985-03-12`. */
const TOSEC_DATE = /^(?:19|20)[0-9x]{2}(?:-[0-9x]{2}(?:-[0-9x]{2})?)?$/i;

/**
 * Whether a name is in TOSEC's shape: a date as the first parenthetical, or `(-)` standing for one.
 * TOSEC writes the publisher against the date; a full date with none is No-Intro's mark of a dated
 * build (`Tempo (1994-12-21)`), and read as TOSEC's it was dropped, joining 14 betas as one file.
 */
export function isTosecName(name: string): boolean {
  const first = /\(([^()]*)\)(\()?/.exec(name);
  if (first === null) return false;
  const token = first[1]!.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(token) && first[2] === undefined) return false;
  return TOSEC_DATE.test(token) || token === "-";
}

/**
 * A TOSEC name in No-Intro's shape, and the media marker it carried.
 *
 * `Turrican v1.1 (1990)(Rainbow Arts)(DE)(Disk 1 of 2)[a][cr Fairlight]` becomes
 * `Turrican (Germany) (v1.1) [cr Fairlight]` with the media `(Disk 1 of 2)`: the date and publisher
 * go, countries become regions (`(PAL)` stands for Europe and `(NTSC)` for USA when no country is
 * given), a development status becomes `(Beta)` or `(Proto)`, and the `[a]` and `[!]` flags go, since
 * an alternate is a copy of the same release. Other flags stay: a fix or a translation is a release.
 */
export function tosecToNoIntro(name: string): { name: string; media: string } {
  const open = name.indexOf(" (");
  if (open < 0) return { name: name.replace(/\s*\[(?:a[0-9]*|!)\]/g, "").trim(), media: "" };
  let title = name.slice(0, open).trim();
  const rest = name.slice(open);
  let version = "";
  const versioned = /\s+(v[0-9][0-9a-z.]*|rev\s+[0-9a-z]+)$/i.exec(title);
  if (versioned !== null) {
    const raw = versioned[1]!;
    if (!raw.toLowerCase().startsWith("rev")) version = raw;
    else {
      // TOSEC's `Rev PRG1` is No-Intro's `Rev 1`, and `Rev PRG0` the first release, which No-Intro leaves unmarked.
      const number = raw.slice(3).trim().replace(/^PRG/i, "");
      version = number === "0" ? "" : `Rev ${number}`;
    }
    title = title.slice(0, versioned.index).trim();
  }
  const regions: string[] = [];
  let video = "";
  let status = "";
  let media = "";
  for (const group of parentheticals(rest)) {
    const token = group.trim();
    if (TOSEC_MEDIA.test(token)) {
      media = `(${token})`;
      continue;
    }
    const countries = token.split("-");
    if (countries.length > 0 && countries.every((code) => TOSEC_COUNTRIES[code] !== undefined)) {
      for (const code of countries) if (!regions.includes(TOSEC_COUNTRIES[code]!)) regions.push(TOSEC_COUNTRIES[code]!);
      continue;
    }
    if (/^(?:PAL|NTSC|PAL-60|SECAM)(?:-NTSC|-PAL)?$/i.test(token)) {
      video ||= token.toUpperCase().startsWith("NTSC") ? "USA" : "Europe";
      continue;
    }
    const dev = DEV_STATUS[token.toLowerCase().replace(/\s+[0-9a-z.]+$/i, "")];
    if (dev !== undefined) status ||= dev;
    // A date, a publisher, a language, a copyright or a media label: none is part of the release.
  }
  if (regions.length === 0 && video !== "") regions.push(video);
  const flags = (rest.match(/\[[^\]]*\]/g) ?? []).filter((flag) => !/^\[(?:a[0-9]*(?:\s[^\]]*)?|!)\]$/.test(flag));
  const parts = [title];
  if (regions.length > 0) parts.push(`(${regions.join(", ")})`);
  if (version !== "") parts.push(`(${version})`);
  if (status !== "") parts.push(`(${status})`);
  return { name: [parts.join(" "), ...flags].join(" ").trim(), media };
}

/** Words a publisher is written with and without: `Hewson` and `Hewson Consultants`, `Cascade Games` and `Cascade`. */
const COMPANY_WORDS = new Set(["the", "software", "games", "game", "co", "corp", "inc", "ltd", "limited", "company"]);

/** TOSEC's copyright marks, which follow the date where a name gives no publisher. */
const TOSEC_COPYRIGHT = /^(?:CW|FW|GW|LW|PD|SW)(?:-R)?$/;

/** The date and publisher a TOSEC name gives, `null` for a publisher it does not know (`-`) or does not give. */
export function tosecPublisher(name: string): { date: string; publisher: string } | null {
  const found = /\(((?:19|20)[0-9x]{2}(?:-[0-9x]{2}){0,2}|-)\)\s?\(((?:[^()]|\([^()]*\))+)\)/i.exec(name);
  const publisher = found?.[2]!.replace(/[()]/g, "").replace(/\s+/g, " ").trim() ?? "";
  return publisher === "" || /^(?:-|unknown)$/i.test(publisher) || TOSEC_COPYRIGHT.test(publisher) ? null : { date: found![1] === "-" ? "unknown" : found![1]!.toLowerCase(), publisher };
}

/** The companies a publisher's name lists (`Firebird - Odin`, `DesignWare+Spinnaker`), each as its telling words. */
function companiesOf(publisher: string): string[][] {
  return publisher.split(/\s+-\s+|\+/).map((company) => {
    const words = foldUnicode(company).toLowerCase().replace(/[.'!]/g, "").split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
    const telling = words.filter((word) => !COMPANY_WORDS.has(word));
    return telling.length > 0 ? telling : words;
  }).filter((words) => words.length > 0);
}

/** Whether two spellings are one publisher: a company of one begins with the whole of a company of the other. */
export function samePublisher(left: string, right: string): boolean {
  const theirs = companiesOf(right);
  return companiesOf(left).some((a) => theirs.some((b) => {
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.every((word, at) => word === long[at]) || a.join("") === b.join("");
  }));
}

/**
 * **One title by several publishers is several games** on a home computer, where TOSEC's `Battle` is seven
 * programs that share nothing else and `tosecToNoIntro` leaves out what tells them apart. Taken as copies
 * of one, a download of one could be any of them. Answers the name of a TOSEC record's release: the publisher
 * with the earliest release (of two, the one with more files) keeps the plain name and each other adds its
 * own (`Battle (Cascade Games)`), chosen from every provider's records at once, so no order of theirs
 * changes it. A release of no known publisher keeps the plain name.
 */
function releaseNames(providers: readonly ProviderRecords[]): (gameName: string) => string {
  // By release, not by name, which `Wargames` and `WarGames` share.
  const keys = new Map<string, string>();
  const keyOf = (gameName: string): string => {
    const held = keys.get(gameName);
    if (held !== undefined) return held;
    const key = releaseKey(gameName);
    keys.set(gameName, key);
    return key;
  };
  const dates = new Map<string, Map<string, { date: string; files: number }>>();
  for (const { records } of providers) {
    for (const { gameName } of records) {
      if (!isTosecName(gameName)) continue;
      const known = tosecPublisher(gameName);
      if (known === null) continue;
      const release = keyOf(gameName);
      const publishers = dates.get(release) ?? new Map<string, { date: string; files: number }>();
      if (publishers.size === 0) dates.set(release, publishers);
      const held = publishers.get(known.publisher);
      if (held === undefined) publishers.set(known.publisher, { date: known.date, files: 1 });
      else {
        held.files += 1;
        if (known.date < held.date) held.date = known.date;
      }
    }
  }
  /** The publisher each release adds to its name, by release and spelling. */
  const named = new Map<string, Map<string, string>>();
  for (const [release, publishers] of dates) {
    if (publishers.size < 2) continue;
    // Shortest first, so `Hewson` gathers `Hewson Consultants` whichever a source lists first.
    const spellings = [...publishers.keys()].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const groups: Array<{ label: string; date: string; files: number; spellings: string[] }> = [];
    for (const spelling of spellings) {
      const { date, files } = publishers.get(spelling)!;
      const group = groups.find(({ spellings: held }) => held.some((other) => samePublisher(other, spelling)));
      if (group === undefined) groups.push({ label: spelling, date, files, spellings: [spelling] });
      else {
        group.spellings.push(spelling);
        group.files += files;
        if (date < group.date) group.date = date;
      }
    }
    if (groups.length < 2) continue;
    groups.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.files - a.files || (a.label < b.label ? -1 : 1)));
    const labels = new Map<string, string>();
    for (const { label, spellings: held } of groups.slice(1)) {
      // A publisher that reads as a part of a set (`Side B`) would join it to another game.
      if (groupName(`x (${label})`) !== `x (${label})`) continue;
      for (const spelling of held) labels.set(spelling, label);
    }
    named.set(release, labels);
  }
  return (gameName) => {
    const { name } = tosecToNoIntro(gameName);
    const label = named.get(keyOf(gameName))?.get(tosecPublisher(gameName)?.publisher ?? "");
    if (label === undefined) return name;
    const flags = name.indexOf(" [");
    return flags < 0 ? `${name} (${label})` : `${name.slice(0, flags)} (${label})${name.slice(flags)}`;
  };
}

// ---------------------------------------------------------------------------------------------
// Release identity
// ---------------------------------------------------------------------------------------------

/** A dump-hash tail `disambiguate` adds to keep two dumps of one name apart: not part of the release. */
const HASH_TAIL = /\s*\[[0-9a-f]{8,40}\]\s*$/i;

/**
 * The release a game name stands for: its title and every tag but its languages and `(Unl)`, with the
 * regions as a set and the revision normalised, so `Game (USA, Europe)` and `Game (Europe, USA)` are one release and
 * `Game (USA) (Rev 1)` another. An `[a]` or `[!]` flag is not part of it; other flags are.
 */
export function releaseKey(name: string): string {
  let text = foldUnicode(name).replace(HASH_TAIL, "");
  if (isTosecName(text)) text = tosecToNoIntro(text).name;
  text = text.replace(/\s*\[(?:a[0-9]*|!)\]/gi, "");
  const regions = regionsIn(text).map((region) => region.toLowerCase()).sort();
  const { revision } = parseQualifiers(text);
  let rest = text;
  for (const group of parentheticals(text)) {
    const tokens = group.split(",").map((token) => token.trim().toLowerCase());
    // Regions are compared as a set, and a language list or `(Unl)` does not tell two releases apart:
    // No-Intro tags `Pooyan (Japan) (En)` and `Robodemons (USA) (Unl)` where TOSEC writes neither.
    const languages = group.split(",").map((token) => token.trim());
    const isLanguages = languages.every((token) => /^[A-Z][a-z](?:-[A-Z][a-z])?$/.test(token));
    if (tokens.every((token) => regions.includes(token)) || group.trim() === revision || isLanguages || tokens[0] === "unl") {
      rest = rest.replace(`(${group})`, "");
    }
  }
  const title = rest.toLowerCase().replace(/[^0-9a-z\[\]()+-]+/g, " ").replace(/\s+/g, " ").trim();
  return `${title}|${regions.join(",")}|${revision.toLowerCase()}`;
}

// ---------------------------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------------------------

/** A dump's identity: its SHA-1, else its CRC-32 and size. */
function dumpKey(record: { sha1: string; crc32: string; size: number | null }): string {
  return record.sha1 ? record.sha1.toLowerCase() : `${record.crc32.toLowerCase()}:${record.size ?? ""}`;
}

/** A file's place in the order of a platform's forms; one it does not name comes last. */
function formRank(romName: string, forms: readonly string[]): number {
  const at = forms.indexOf(extensionSuffix(romName).slice(1).toLowerCase());
  return at < 0 ? forms.length : at;
}

/** Whether a file is one side, disk or tape of several, so never a whole game by itself. */
function isPart(romName: string): boolean {
  const name = stem(romName);
  return sequenceNumber(name) > 0 || groupName(name) !== name.trim();
}

/** A file's name without its extension. */
function stem(romName: string): string {
  const slash = Math.max(romName.lastIndexOf("/"), romName.lastIndexOf("\\"));
  const base = romName.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

interface Listed {
  records: DatRecord[];
  authority: Authority;
}

/**
 * One provider's records as games, TOSEC game names rewritten: records grouped by game, and within a
 * game by file, a file listed twice (a TOSEC `[a]`) being one file with another good copy. A file keeps
 * its own name, which is what an archive's member is called.
 */
function gamesOf(provider: ProviderRecords, nameOf: (gameName: string) => string, forms: readonly string[]): DatRecord[][] {
  const tosec = provider.authority === "tosec";
  const games = new Map<string, DatRecord[]>();
  for (const source of provider.records) {
    const record = tosec || isTosecName(source.gameName) ? { ...source, gameName: nameOf(source.gameName) } : source;
    const bucket = games.get(record.gameName);
    if (bucket === undefined) games.set(record.gameName, [record]);
    else bucket.push(record);
  }
  const out: DatRecord[][] = [];
  for (const records of games.values()) {
    const alternate = (record: DatRecord): boolean => /\[a[0-9]*(?:\s[^\]]*)?\]/.test(record.romName);
    // The best form names a file of several, a disk before a tape, and of one form one that is no alternate, then
    // the first by name: never the one a source happened to list first, which moves between its builds. A disc's
    // files, and a set of raw chips, are parts of one thing and stay as they came.
    const ordered = forms.length > 0 && !records.some((record) => SHEET.test(record.romName)) && records.some((record) => formRank(record.romName, forms) < forms.length);
    if (ordered) {
      records.sort((a, b) => formRank(a.romName, forms) - formRank(b.romName, forms) || Number(alternate(a)) - Number(alternate(b)) || (a.romName < b.romName ? -1 : a.romName > b.romName ? 1 : a.sha1 < b.sha1 ? -1 : 1));
    }
    /**
     * **A disc's files are told apart by their extension** when the game has a sheet. A TOSEC disc's
     * sheet and image share a name (`X.ccd`, `X.img`, `X.sub`; `X.cue`, `X.bin`), and without the
     * extension the image was taken for another copy of the sheet, so the game was listed as its sheet
     * alone: 1,322 games across seven disc platforms in `catalogue-30`. Elsewhere one name in several
     * forms (`Klax (1990)(Domark).bin`, `.cpr`, `.dsk`) stays one file with the others as its copies.
     */
    const disc = records.some((record) => SHEET.test(record.romName));
    /** A file's identity in its set: its name with TOSEC's alternate and verified flags taken off. */
    const fileKey = (record: DatRecord): string => {
      const name = stem(record.romName);
      if (!isTosecName(name)) return record.romName.toLowerCase();
      const file = tosecToNoIntro(name);
      return `${file.name} ${file.media}${disc ? extensionSuffix(record.romName) : ""}`.toLowerCase();
    };
    const byFile = new Map<string, DatRecord>();
    for (const record of records) {
      const key = fileKey(record);
      const held = byFile.get(key);
      if (held === undefined) {
        byFile.set(key, record);
        continue;
      }
      // The same file again: another good copy, unless it is the same dump listed twice. The one that
      // is not an alternate names it, unless the forms have ordered them.
      const [kept, other] = !ordered && alternate(held) && !alternate(record) ? [record, held] : [held, record];
      const alt = new Set([...(kept.altSha1 ?? []), ...(other.altSha1 ?? [])]);
      if (other.sha1 && other.sha1.toLowerCase() !== kept.sha1.toLowerCase()) alt.add(other.sha1.toLowerCase());
      alt.delete(kept.sha1.toLowerCase());
      byFile.set(key, alt.size > 0 ? { ...kept, altSha1: [...alt].sort() } : kept);
    }
    const parts = [...byFile.values()];
    // **A game of sheets alone is not listed**: a sheet names a disc's tracks and holds none of their
    // data, so its download could never boot. Hasheous files hundreds of TOSEC GDIs under one
    // unrelated game, their `trackNN` files beside them with nothing to say whose they are, so each
    // came here as its sheet alone: 265 of 2,236 Dreamcast games served as a ZIP of `.gdi` files.
    if (parts.every((part) => SHEET.test(part.romName))) continue;
    if (parts.length > 1 && parts.every((part) => sequenceNumber(part.romName) > 0)) {
      parts.sort((a, b) => sequenceNumber(a.romName) - sequenceNumber(b.romName));
    }
    out.push(parts);
  }
  return out;
}

/**
 * Every provider's games as one list: the first provider's games as they are, then each further
 * provider's, best authority first, added by the rules at the top of this file.
 */
export function mergeProviders(primary: ProviderRecords, others: readonly ProviderRecords[], options: MergeOptions = {}): { records: DatRecord[]; report: MergeReport } {
  const forms = (options.forms ?? []).map((form) => form.toLowerCase());
  const nameOf = forms.length > 0 ? releaseNames([primary, ...others]) : (gameName: string): string => tosecToNoIntro(gameName).name;
  const report: MergeReport = { games: new Map(), alternates: 0, renamed: 0 };
  const listed: Listed[] = [];
  /** Every accepted digest, with the game that holds it. */
  const byDump = new Map<string, Listed>();
  /** One-file releases, by release key. */
  const byRelease = new Map<string, Listed>();
  /** Every release listed, one file or many. */
  const releases = new Set<string>();
  /** Every listed game's name as the grouping compares it: a game given another's name would join it. */
  const names = new Set<string>();
  const nameKey = (gameName: string): string => groupName(gameName).toLowerCase();

  const add = (records: DatRecord[], authority: Authority): void => {
    const game: Listed = { records, authority };
    listed.push(game);
    for (const record of records) {
      byDump.set(dumpKey(record), game);
      for (const alt of record.altSha1 ?? []) byDump.set(alt.toLowerCase(), game);
    }
    names.add(nameKey(records[0]!.gameName));
    const key = releaseKey(records[0]!.gameName);
    releases.add(key);
    if (records.length === 1 && !byRelease.has(key)) byRelease.set(key, game);
  };

  /**
   * **A better authority names a game it lists another file of** (`forms`): a copy (No-Intro's dump is
   * TOSEC's `[a]` alternate) or one side of a set. Its name brings the region TOSEC does not give. Its file
   * stands for the game only when it is as good a form as the game's own, so a disk is not replaced by a tape; the
   * other stays a copy. A name that says more than a region (`(Budget)`, `(Side 2)` of a one-file game) is
   * that file's alone, and one another game has would join the two.
   */
  const nameByCopy = (owner: Listed, better: DatRecord, authority: Authority): void => {
    const held = owner.records[0]!;
    const gameName = owner.records.length > 1 ? groupName(better.gameName) : better.gameName;
    if (better.sha1 === "" || !regionOnly(gameName) || names.has(nameKey(gameName))) return;
    if (owner.records.length === 1 && !isPart(better.romName) && formRank(better.romName, forms) <= formRank(held.romName, forms)) {
      owner.records[0] = withCopies({ ...better, gameName }, [held.sha1, ...(held.altSha1 ?? []), ...(better.altSha1 ?? [])]);
    } else owner.records = owner.records.map((record) => ({ ...record, gameName }));
    owner.authority = authority;
    names.add(nameKey(gameName));
    const key = releaseKey(gameName);
    releases.add(key);
    if (owner.records.length === 1 && !byRelease.has(key)) byRelease.set(key, owner);
    report.renamed += 1;
  };

  /** Sets to name, once every game is listed: a set given a name a later lone disk has would take the disk in. */
  const setNames: Array<() => void> = [];

  /**
   * **A new one-file game with a copy that is another game's own file is that game** (`forms`), under the better
   * authority's name: No-Intro lists the tape, and TOSEC the tape beside its disk. The better form stands for it. A
   * game whose name says more than a region is that file's alone, and so keeps the file to itself.
   */
  const joinByCopy = (record: DatRecord): boolean => {
    const owners = (record.altSha1 ?? []).map((sha1) => byDump.get(sha1.toLowerCase())).filter((game): game is Listed => game !== undefined && game.records.length === 1 && regionOnly(game.records[0]!.gameName));
    const owner = owners.sort((a, b) => (a.records[0]!.gameName < b.records[0]!.gameName ? -1 : 1))[0];
    if (owner === undefined || isPart(record.romName)) return false;
    const held = owner.records[0]!;
    const own = [record.sha1, ...(record.altSha1 ?? [])].map((sha1) => sha1.toLowerCase()).filter((sha1) => sha1 !== "" && (byDump.get(sha1) ?? owner) === owner);
    const best = formRank(record.romName, forms) < formRank(held.romName, forms) ? { ...record, gameName: held.gameName } : held;
    owner.records[0] = withCopies(best, [held.sha1, ...(held.altSha1 ?? []), ...own]);
    for (const sha1 of own) byDump.set(sha1, owner);
    return true;
  };

  for (const records of gamesOf(primary, nameOf, forms)) add(records, records[0]!.authority ?? primary.authority);

  const ranked = [...others].sort((a, b) => RANK[a.authority] - RANK[b.authority]);
  for (const provider of ranked) {
    for (let records of gamesOf(provider, nameOf, forms)) {
      let known = records.map((record) => byDump.get(dumpKey(record)));
      if (forms.length > 0 && known.some((game) => game !== undefined)) {
        // A set beside a whole-game file that is listed already (two disk sides and a tape) is still a set.
        const rest = records.filter((_, at) => known[at] === undefined);
        if (rest.length > 1 && rest.every((record) => isPart(record.romName)) && records.every((record, at) => known[at] === undefined || !isPart(record.romName))) {
          records = rest;
          known = rest.map(() => undefined);
        }
      }
      if (known.some((game) => game !== undefined)) {
        // Listed already. A better authority names a one-file game it lists the same dump of.
        const owner = known[0];
        if (records.length === 1 && owner !== undefined && owner.records.length === 1 && RANK[provider.authority] < RANK[owner.authority]) {
          const held = owner.records[0]!;
          const better = records[0]!;
          const free = forms.length === 0 || nameKey(held.gameName) === nameKey(better.gameName) || !names.has(nameKey(better.gameName));
          if (dumpKey(held) === dumpKey(better) && held.gameName !== better.gameName && free) {
            owner.records[0] = { ...held, gameName: better.gameName, romName: better.romName, ...(better.cloneOf !== undefined ? { cloneOf: better.cloneOf } : {}) };
            owner.authority = provider.authority;
            names.add(nameKey(better.gameName));
            report.renamed += 1;
          } else if (forms.length > 0 && held.gameName !== better.gameName) nameByCopy(owner, better, provider.authority);
        } else if (forms.length > 0 && records.length === 1 && owner !== undefined && owner.records.length > 1 && RANK[provider.authority] < RANK[owner.authority]) {
          const better = records[0]!;
          setNames.push(() => {
            if (RANK[provider.authority] < RANK[owner.authority]) nameByCopy(owner, better, provider.authority);
          });
        }
        // A file this provider lists beside a known one is another copy of it.
        for (const [at, record] of records.entries()) {
          const game = known[at];
          if (game === undefined || record.altSha1 === undefined) continue;
          for (const alt of record.altSha1) foldAlternate(game, record, alt, byDump);
        }
        continue;
      }
      if (forms.length > 0 && records.length === 1 && joinByCopy(records[0]!)) {
        report.alternates += 1;
        continue;
      }
      const key = releaseKey(records[0]!.gameName);
      const release = byRelease.get(key);
      if (records.length === 1 && release !== undefined) {
        const record = records[0]!;
        // MAME names a chip's publisher in its file's name only, and one of another's game is no copy.
        if (forms.length > 0 && publishersDiffer(release.records[0]!.romName, record.romName)) continue;
        for (const sha1 of [record.sha1, ...(record.altSha1 ?? [])]) {
          if (sha1 && foldAlternate(release, record, sha1, byDump)) report.alternates += 1;
        }
        // A listed file in no form the platform names (`.nib`) gives way to one that is.
        const held = release.records[0]!;
        if (formRank(held.romName, forms) === forms.length && formRank(record.romName, forms) < forms.length && release.records.length === 1 && !isPart(record.romName)) {
          release.records[0] = withCopies({ ...record, gameName: held.gameName }, [held.sha1, ...(held.altSha1 ?? []), ...(record.altSha1 ?? [])]);
          for (const sha1 of [record.sha1, ...(record.altSha1 ?? [])]) if (sha1) byDump.set(sha1.toLowerCase(), release);
        }
        continue;
      }
      if (releases.has(key)) continue;
      // A file that is a listed game's own is not another's copy too.
      if (forms.length > 0) records = records.map((record) => (record.altSha1?.some((sha1) => byDump.has(sha1.toLowerCase())) ? withCopies(record, record.altSha1.filter((sha1) => !byDump.has(sha1.toLowerCase()))) : record));
      add(records, provider.authority);
      report.games.set(provider.authority, (report.games.get(provider.authority) ?? 0) + 1);
    }
  }
  for (const name of setNames) name();
  // **A game only En-ROMs lists keeps its authority** on its records, so the import can mark it as one
  // only an archive.org account downloads (ADR-0091). Every other game's records are as they came.
  // @full-only
  return { records: listed.flatMap((game) => (game.authority === "enroms" ? game.records.map((record) => ({ ...record, authority: game.authority })) : game.records)), report };
  // @end-full
  // @marketplace return { records: listed.flatMap((game) => game.records), report };
}

/** Whether two files' own names give two publishers that are not one. */
function publishersDiffer(left: string, right: string): boolean {
  const [a, b] = [tosecPublisher(left), tosecPublisher(right)];
  return a !== null && b !== null && !samePublisher(a.publisher, b.publisher);
}

/** Whether a name says nothing of its release but its regions and languages, with one region at least. */
function regionOnly(gameName: string): boolean {
  const [title, regions, revision] = releaseKey(gameName).split("|");
  return regions !== "" && revision === "" && !/[()[\]]/.test(title!);
}

/** A record with these digests as its other good copies, its own aside. */
function withCopies(record: DatRecord, sha1s: readonly string[]): DatRecord {
  const copies = new Set(sha1s.filter((sha1) => sha1 !== "").map((sha1) => sha1.toLowerCase()));
  copies.delete(record.sha1.toLowerCase());
  const { altSha1: _, ...own } = record;
  return copies.size > 0 ? { ...own, altSha1: [...copies].sort() } : own;
}

/**
 * Add `sha1` as another good copy of a one-file game's file, when it is not already accepted. Only a
 * one-file game takes one: which part of a set a lone file is cannot be known from its name alone.
 */
function foldAlternate(game: Listed, record: DatRecord, sha1: string, byDump: Map<string, Listed>): boolean {
  if (game.records.length !== 1) return false;
  const key = sha1.toLowerCase();
  const held = game.records[0]!;
  if (byDump.has(key) || held.sha1.toLowerCase() === key) return false;
  // A copy of another size is another file, not another dump of this one.
  if (held.size !== null && record.size !== null && held.size !== record.size) return false;
  game.records[0] = { ...held, altSha1: [...new Set([...(held.altSha1 ?? []), key])].sort() };
  byDump.set(key, game);
  return true;
}
