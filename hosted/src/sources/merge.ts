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
// Multi-file games (discs, multi-disk floppies) are taken whole or not at all: a set that shares a file
// with one already listed is the same game, and one whose release is listed is left out rather than
// merged part by part.

import type { DatRecord } from "./dat.ts";
import { DISC_FILE, SHEET } from "./disc-files.ts";
import { foldUnicode, parentheticals, parseQualifiers, regionsIn, sequenceNumber } from "./titles.ts";
import { extensionSuffix } from "./names.ts";

/** Who named a record, best first. */
// `enroms` is archive.org's En-ROMs fan translations (`enroms.ts`), ranked last: a dump another
// authority lists is named by it. `rapatches` is RetroAchievements' patched games (`rapatches.ts`),
// files no DAT lists, made at play from a base and a patch; `romhacking` is Romhacking.net's (`romhacking.ts`),
// made the same way.
export type Authority = "nointro" | "redump" | "mame" | "tosec" | "libretro" | "enroms" | "rapatches" | "romhacking";

const RANK: Record<Authority, number> = { nointro: 0, redump: 1, mame: 2, tosec: 3, libretro: 4, enroms: 5, rapatches: 6, romhacking: 7 };

/** One provider's records for a platform. */
export interface ProviderRecords {
  authority: Authority;
  records: readonly DatRecord[];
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

const AUTHORITY_NAMES: Record<Authority, string> = { nointro: "No-Intro", redump: "Redump", mame: "MAME", tosec: "TOSEC", libretro: "libretro", enroms: "En-ROMs", rapatches: "RetroAchievements", romhacking: "Romhacking.net" };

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
function gamesOf(provider: ProviderRecords): DatRecord[][] {
  const tosec = provider.authority === "tosec";
  const games = new Map<string, DatRecord[]>();
  for (const source of provider.records) {
    const record = tosec || isTosecName(source.gameName) ? { ...source, gameName: tosecToNoIntro(source.gameName).name } : source;
    const bucket = games.get(record.gameName);
    if (bucket === undefined) games.set(record.gameName, [record]);
    else bucket.push(record);
  }
  const out: DatRecord[][] = [];
  for (const records of games.values()) {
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
    const alternate = (record: DatRecord): boolean => /\[a[0-9]*(?:\s[^\]]*)?\]/.test(record.romName);
    const byFile = new Map<string, DatRecord>();
    for (const record of records) {
      const key = fileKey(record);
      const held = byFile.get(key);
      if (held === undefined) {
        byFile.set(key, record);
        continue;
      }
      // The same file again: another good copy, unless it is the same dump listed twice. The one that
      // is not an alternate names it.
      const [kept, other] = alternate(held) && !alternate(record) ? [record, held] : [held, record];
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
export function mergeProviders(primary: ProviderRecords, others: readonly ProviderRecords[]): { records: DatRecord[]; report: MergeReport } {
  const report: MergeReport = { games: new Map(), alternates: 0, renamed: 0 };
  const listed: Listed[] = [];
  /** Every accepted digest, with the game that holds it. */
  const byDump = new Map<string, Listed>();
  /** One-file releases, by release key. */
  const byRelease = new Map<string, Listed>();
  /** Every release listed, one file or many. */
  const releases = new Set<string>();

  const add = (records: DatRecord[], authority: Authority): void => {
    const game: Listed = { records, authority };
    listed.push(game);
    for (const record of records) {
      byDump.set(dumpKey(record), game);
      for (const alt of record.altSha1 ?? []) byDump.set(alt.toLowerCase(), game);
    }
    const key = releaseKey(records[0]!.gameName);
    releases.add(key);
    if (records.length === 1 && !byRelease.has(key)) byRelease.set(key, game);
  };

  for (const records of gamesOf(primary)) add(records, records[0]!.authority ?? primary.authority);

  const ranked = [...others].sort((a, b) => RANK[a.authority] - RANK[b.authority]);
  for (const provider of ranked) {
    for (const records of gamesOf(provider)) {
      const known = records.map((record) => byDump.get(dumpKey(record)));
      if (known.some((game) => game !== undefined)) {
        // Listed already. A better authority names a one-file game it lists the same dump of.
        const owner = known[0];
        if (records.length === 1 && owner !== undefined && owner.records.length === 1 && RANK[provider.authority] < RANK[owner.authority]) {
          const held = owner.records[0]!;
          const better = records[0]!;
          if (dumpKey(held) === dumpKey(better) && held.gameName !== better.gameName) {
            owner.records[0] = { ...held, gameName: better.gameName, romName: better.romName, ...(better.cloneOf !== undefined ? { cloneOf: better.cloneOf } : {}) };
            owner.authority = provider.authority;
            report.renamed += 1;
          } else if (held.gameName !== better.gameName && better.sha1 !== "" && (held.altSha1 ?? []).some((alt) => alt.toLowerCase() === better.sha1.toLowerCase())) {
            // **A better authority's dump the game holds only as a copy** (a TOSEC `[a]` alternate that
            // is No-Intro's dump of the release): its name and file stand for the game, its region with them,
            // and the file the game was is kept as a copy. Left as a copy, the release lost the region
            // No-Intro names it by (C64's `Back to Reality (Europe)`), whichever dump listed it first.
            const copies = new Set([held.sha1, ...(held.altSha1 ?? []), ...(better.altSha1 ?? [])].map((alt) => alt.toLowerCase()));
            copies.delete(better.sha1.toLowerCase());
            owner.records[0] = { ...better, altSha1: [...copies].sort() };
            owner.authority = provider.authority;
            report.renamed += 1;
          }
        }
        // A file this provider lists beside a known one is another copy of it.
        for (const [at, record] of records.entries()) {
          const game = known[at];
          if (game === undefined || record.altSha1 === undefined) continue;
          for (const alt of record.altSha1) foldAlternate(game, record, alt, byDump);
        }
        continue;
      }
      const key = releaseKey(records[0]!.gameName);
      const release = byRelease.get(key);
      if (records.length === 1 && release !== undefined) {
        const record = records[0]!;
        for (const sha1 of [record.sha1, ...(record.altSha1 ?? [])]) {
          if (sha1 && foldAlternate(release, record, sha1, byDump)) report.alternates += 1;
        }
        continue;
      }
      if (releases.has(key)) continue;
      add(records, provider.authority);
      report.games.set(provider.authority, (report.games.get(provider.authority) ?? 0) + 1);
    }
  }
  // **A game only En-ROMs lists keeps its authority** on its records, so the import can mark it as one
  // only an archive.org account downloads (ADR-0091). Every other game's records are as they came.
  return { records: listed.flatMap((game) => (game.authority === "enroms" ? game.records.map((record) => ({ ...record, authority: game.authority })) : game.records)), report };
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
