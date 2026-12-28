// Hasheous platform dumps: a ZIP of per-game JSON, turned into DAT records.
//
// A dump is not a DAT. Each member is one game with its ROM signatures nested
// under `Attributes[].Value[]`, and one dump can carry No-Intro, Redump and TOSEC
// evidence for the same title.
//
// Four rules, each of which was a bug once:
//
//   1. **One signature source per dump**, chosen by preference rather than
//      requirement. The PS2 dump carries Redump and no No-Intro, because Redump is
//      who documents discs; demanding No-Intro would refuse a platform that has
//      excellent evidence.
//   2. **Deduplicate by identity.** A dump often carries the same bytes twice
//      under two names. Those are one file, and treating them as two parts invents
//      a set out of a duplicate.
//   3. **Disambiguate the name.** Several records share one game name, differing by
//      region or revision. Emitting them under one name groups them into a single
//      item, and an item with several parts is served as a ZIP — which turned 27%
//      of Game Boy games into archives of regional variants. They are alternatives,
//      not discs.
//   4. **Normalise the region.** The dump says "Worldwide"; a DAT says "World".
//      The qualifier we append has to be one the title parser recognises, or the
//      region silently becomes part of the title.

import type { DatRecord } from "./dat.ts";
import { FLUX_TRACK, SHEET } from "./disc-files.ts";
import { authorityOfLabel, type Authority, type ProviderRecords } from "./merge.ts";
import { foldUnicode, parseQualifiers, regionsIn, sequenceNumber } from "./titles.ts";
import { utf8Decode } from "./bytes.ts";
import { KIND_FLAGS, isKept, releaseKind, type KindFacts, type ReleaseKind } from "./release-kinds.ts";
import { text } from "../text.ts";

/** The prefix of a dump's `cloneOf` that names Hasheous's game, not a DAT's set (`intake/one-game-one-rom.ts`). */
export const HASHEOUS_GROUP = "hasheous:";

/** Sources trusted enough to define identity, most preferred first. */
export const SIGNATURE_SOURCES = ["NoIntros", "Redump", "TOSEC", "MAMERedump"] as const;

export class HasheousError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HasheousError";
  }
}

/** One ROM signature from one game. */
export interface RomSignature {
  gameName: string;
  romName: string;
  /** Declared size, or -1 when the dump published none. */
  size: number;
  crc32: string;
  md5: string;
  sha1: string;
  sha256: string;
  /** Which authority this record came from: NoIntros, Redump, TOSEC… */
  source: string;
  /** Full region name as the dump writes it, or "". */
  region: string;
  /** What kind of release it is beyond a plain game (`sources/release-kinds.ts`); absent for a game. */
  kind?: ReleaseKind;
}

/**
 * Full region names as the short token a DAT would use.
 *
 * A region we do not map is passed through unchanged: an unusual label is still
 * better evidence than none, and `parseQualifiers` will recognise the common
 * tokens it knows.
 */
const REGION_TOKENS: Record<string, string> = {
  "united states": "USA",
  worldwide: "World",
  "great britain": "UK",
  "united kingdom": "UK",
  korea: "Korea",
};

export function regionToken(label: string): string {
  const cleaned = (label ?? "").trim();
  if (!cleaned) return "";
  return REGION_TOKENS[cleaned.toLowerCase()] ?? cleaned;
}

interface HasheousRom {
  Name?: unknown;
  Size?: unknown;
  Crc?: unknown;
  Md5?: unknown;
  Sha1?: unknown;
  Sha256?: unknown;
  SignatureSource?: unknown;
  Country?: unknown;
  Status?: unknown;
  /** TOSEC's flags as keys (`b`, `h`, `cr`…) and its `categories`; No-Intro's `file.bad`. */
  Attributes?: unknown;
}

interface HasheousAttribute {
  attributeName?: unknown;
  Value?: unknown;
}

interface HasheousGame {
  Name?: unknown;
  Attributes?: unknown;
}

/**
 * Lower-case hex of exactly `length` digits, or "" — the same rule as a DAT.
 *
 * The first two lines answer the common cases (an empty field, a clean digest) without trimming or
 * lower-casing first; anything else takes the general rule. Same answers, fewer string copies on a
 * path that runs four times per ROM.
 */
function hex(value: unknown, length: number): string {
  if (value === "") return "";
  if (typeof value === "string" && value.length === length && /^[0-9a-fA-F]+$/.test(value)) return value.toLowerCase();
  const cleaned = text(value).toLowerCase();
  return cleaned.length === length && /^[0-9a-f]+$/.test(cleaned) ? cleaned : "";
}

/**
 * The region a ROM carries, from its structured `Country` field.
 *
 * The field is an object of `{code: fullName}`. A dump names several countries
 * for one file ("United States, Europe"), so the names are sorted and the first
 * taken: a stable choice beats a first-in-object choice that a re-serialisation
 * could reorder.
 */
function regionOf(value: HasheousRom): string {
  const country = value.Country;
  if (!country || typeof country !== "object") return "";
  // The smallest, which is the first of the sorted names without sorting them.
  let first = "";
  for (const value of Object.values(country as Record<string, unknown>)) {
    const name = text(value);
    if (name !== "" && (first === "" || name < first)) first = name;
  }
  return first;
}

/** A signature is usable when it names a file and carries at least one hash of that file. */
function usable(record: RomSignature): boolean {
  return (record.sha1 !== "" || record.crc32 !== "" || record.md5 !== "") && record.romName !== "" && !isChdHash(record) && !FLUX_TRACK.test(record.romName);
}

/**
 * A MAMERedump `.chd` record: MAME's hash of a CHD's contents, which no file has (ADR-0018).
 *
 * Measured over the nine disc dumps: all 26,086 MAMERedump records are `.chd` with size 0. Kept,
 * they gave ~990 games an identity nothing could be checked against; dropped, a game with Redump
 * or TOSEC records gets those instead, and one with only a CHD hash is not listed.
 */
function isChdHash(record: RomSignature): boolean {
  return record.source === "MAMERedump" && record.romName.toLowerCase().endsWith(".chd");
}

/**
 * The ROM records one game carries.
 *
 * They live under `Attributes[].Value[]`, each with its own `SignatureSource`,
 * which is why one dump holds several authorities for one title.
 */
export function signaturesIn(game: unknown): RomSignature[] {
  if (!game || typeof game !== "object") return [];
  const source = game as HasheousGame;
  const gameName = text(source.Name);
  if (!Array.isArray(source.Attributes)) return [];

  const out: RomSignature[] = [];
  for (const attribute of source.Attributes as HasheousAttribute[]) {
    if (!attribute || typeof attribute !== "object") continue;
    if (Array.isArray(attribute.Value)) signaturesOfValues(gameName, attribute.Value, out);
  }
  return trustedOnly(out);
}

/** What a ROM's own fields say for {@link releaseKind}. */
function kindFacts(value: HasheousRom, source: string): KindFacts {
  const status = text(value.Status).toLowerCase();
  const attributes = value.Attributes;
  if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) {
    return { source, bad: status === "baddump" || status === "nodump" };
  }
  const fields = attributes as Record<string, unknown>;
  const flags: string[] = [];
  for (const key of Object.keys(fields)) if (KIND_FLAGS.has(key)) flags.push(key);
  const categories = Array.isArray(fields.categories) ? fields.categories.filter((item): item is string => typeof item === "string") : undefined;
  return {
    source,
    flags,
    ...(categories === undefined ? {} : { categories }),
    bad: status === "baddump" || status === "nodump" || "file.bad" in fields,
  };
}

/**
 * A member's signatures without what no import uses: a record from a source that names nothing
 * (ScreenScraper, RetroAchievements, FBNeo…) is kept only when a trusted record of the same member
 * has its SHA-1, which is when its name can stand in for one Hasheous left untagged (`taggedName`).
 * Measured on NES (DAT study, 2026-12-09): 1,078,022 of the dump's 1,143,013 records are
 * ScreenScraper's, 17,638 distinct files.
 */
function trustedOnly(out: RomSignature[]): RomSignature[] {
  const trusted = new Set<string>(SIGNATURE_SOURCES);
  const named = new Set<string>();
  for (const record of out) if (trusted.has(record.source) && record.sha1 !== "") named.add(record.sha1);
  return out.filter((record) => trusted.has(record.source) || (record.sha1 !== "" && named.has(record.sha1)));
}

/** The usable signatures in one attribute's `Value` list, appended to `out`, each with its kind of release. */
function signaturesOfValues(gameName: string, values: readonly unknown[], out: RomSignature[]): void {
  for (const value of values as HasheousRom[]) {
    if (!value || typeof value !== "object") continue;
    const size = value.Size;
    const record: RomSignature = {
      gameName,
      romName: text(value.Name),
      size: typeof size === "number" && Number.isFinite(size) ? size : -1,
      crc32: hex(value.Crc, 8),
      md5: hex(value.Md5, 32),
      sha1: hex(value.Sha1, 40),
      sha256: hex(value.Sha256, 64),
      source: text(value.SignatureSource),
      region: regionOf(value),
    };
    if (!usable(record)) continue;
    // The game's name too: Hasheous names a BIOS `[BIOS] Kickstart` and its files `Kickstart (A500).rom`,
    // so 21 BIOS sets (Amiga Kickstart, DS firmware, Wii NANDs) were listed (library audit, 2026-12-10).
    const kind = releaseKind([record.romName, gameName], kindFacts(value, record.source));
    if (kind !== null) record.kind = kind;
    out.push(record);
  }
}

/**
 * {@link signaturesIn} of one dump member's bytes, decoding and parsing only the parts that hold
 * signatures.
 *
 * **Why not decode and `JSON.parse` the member.** A member is ~40 KiB of indented JSON whose ROM
 * lists are a fifth of it; the rest is metadata, a platform description repeated in every member,
 * tags and an AI-written blurb. Measured live on 3DO, decoding the whole member, parsing it and
 * walking the tree cost ~22 ms a member of a ~44 ms read, for values nothing here looks at.
 *
 * **How the parts are found without a loop over characters.** Every guest-side loop over
 * characters runs at ~5 µs a character, so a hand scanner over 40 KiB would cost more than the
 * parse — and so, measured under QuickJS, does locating the parts with `indexOf` on the decoded
 * text, because the attribute list they sit in is most of the member. Bytes are cheaper: Hasheous
 * writes its members indented by two spaces, one key per line, and JSON never puts a raw newline
 * inside a string, so a line that starts with exactly N spaces and a quote *is* a key at depth N/2.
 * Every list that matters opens with a `[` byte, of which a member has ~25, and native
 * `Uint8Array.indexOf` finds each one; a few byte comparisons tell what it opens:
 *
 * - `\n  "Attributes": [` opens the attribute list (a depth-1 key), and the first `]` on a line
 *   indented by two spaces closes it;
 * - inside it, `\n      "Value": [` opens an attribute's list (depth 3 is an attribute's own key),
 *   and the first `]` on a line indented by six closes that. Each list is decoded and handed to
 *   `JSON.parse` on its own;
 * - the member's `Name` is a depth-1 key, so it is outside the attribute list: it is read from the
 *   text after the list, or failing that before it. A key written twice is read as `JSON.parse`
 *   reads it, the last one winning.
 *
 * **Anything else falls back to decoding and parsing the whole member**, so the answer never
 * depends on the shortcut: a member not laid out that way, a `Name` that is not a one-line scalar,
 * a list closed on its opening line, a second `Attributes` key after the list, or a member that
 * does not end in `}` (the shape of a truncated one, which the full parse rejects as unreadable).
 * The difference left is deliberate: a member malformed *outside* its name and ROM lists is now
 * read rather than counted unreadable. Measured over all 133,008 members of the 34 pinned dumps,
 * the two agree exactly and the shortcut answered every one.
 */
export function signaturesInMember(bytes: Uint8Array): RomSignature[] {
  return signaturesInLayout(bytes) ?? signaturesIn(JSON.parse(utf8Decode(bytes)));
}

const NEWLINE = 0x0a;
const RETURN = 0x0d;
const SPACE = 0x20;
const OPEN_LIST = 0x5b;
const CLOSE_LIST = 0x5d;

function ascii(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0));
}

const ATTRIBUTES_KEY = ascii('\n  "Attributes": ');
const VALUE_KEY = ascii('\n      "Value": ');

/** Whether the bytes just before `at` are `pattern`, compared from the end so a miss is quick. */
function preceded(bytes: Uint8Array, at: number, pattern: readonly number[]): boolean {
  const from = at - pattern.length;
  if (from < 0) return false;
  for (let index = pattern.length - 1; index >= 0; index -= 1) {
    if (bytes[from + index] !== pattern[index]) return false;
  }
  return true;
}

/** Whether a list opened at `at` continues on the next line, as the indented layout writes it. */
function opensLines(bytes: Uint8Array, at: number): boolean {
  const next = bytes[at + 1];
  return next === NEWLINE || (next === RETURN && bytes[at + 2] === NEWLINE);
}

/** The first `]` after `from` that starts a line indented by exactly `indent` spaces, or -1. */
function closingLine(bytes: Uint8Array, from: number, indent: number): number {
  for (let at = bytes.indexOf(CLOSE_LIST, from); at >= 0; at = bytes.indexOf(CLOSE_LIST, at + 1)) {
    if (bytes[at - indent - 1] !== NEWLINE) continue;
    let spaces = true;
    for (let index = at - indent; index < at; index += 1) {
      if (bytes[index] !== SPACE) {
        spaces = false;
        break;
      }
    }
    if (spaces) return at;
  }
  return -1;
}

/** The shortcut of {@link signaturesInMember}, or null when the member is not laid out for it. */
export function signaturesInLayout(bytes: Uint8Array): RomSignature[] | null {
  if (bytes[0] !== 0x7b || !opensLines(bytes, 0)) return null;
  let last = bytes.length - 1;
  while (last > 0 && (bytes[last] === NEWLINE || bytes[last] === RETURN || bytes[last] === SPACE)) last -= 1;
  if (bytes[last] !== 0x7d) return null;

  // Every list in the member, sorted into the attribute lists and the attributes' value lists.
  let open = -1;
  const values: number[] = [];
  for (let at = bytes.indexOf(OPEN_LIST); at >= 0; at = bytes.indexOf(OPEN_LIST, at + 1)) {
    if (preceded(bytes, at, VALUE_KEY)) values.push(at);
    else if (preceded(bytes, at, ATTRIBUTES_KEY)) open = at;
  }
  if (open < 0) return null;
  const empty = bytes[open + 1] === CLOSE_LIST;
  if (!empty && !opensLines(bytes, open)) return null;
  const close = empty ? open + 1 : closingLine(bytes, open, 2);
  if (close < 0) return null;

  // The name, and proof that no later `Attributes` key replaces this list.
  const after = utf8Decode(bytes.subarray(close + 1));
  if (after.includes('\n  "Attributes": ')) return null;
  if (empty) return [];
  const gameName =
    topLevelScalar(after, "Name") ?? topLevelScalar(utf8Decode(bytes.subarray(0, open - ATTRIBUTES_KEY.length + 1)), "Name");
  if (gameName === null) return null;

  const out: RomSignature[] = [];
  for (const at of values) {
    if (at < open || at > close) continue;
    if (bytes[at + 1] === CLOSE_LIST) continue;
    if (!opensLines(bytes, at)) return null;
    const end = closingLine(bytes, at, 6);
    if (end < 0 || end > close) return null;
    const list = JSON.parse(utf8Decode(bytes.subarray(at, end + 1))) as unknown;
    if (!Array.isArray(list)) return null;
    signaturesOfValues(gameName, list, out);
  }
  return trustedOnly(out);
}

/**
 * A top-level key's value as {@link text} reads it, from its own line; null when the key is absent
 * or its value does not fit on the line. The last occurrence, as `JSON.parse` would keep.
 */
function topLevelScalar(document: string, key: string): string | null {
  const needle = `\n  "${key}": `;
  const at = document.lastIndexOf(needle);
  if (at < 0) return null;
  const start = at + needle.length;
  let end = document.indexOf("\n", start);
  if (end < 0) end = document.length;
  let line = document.slice(start, end).trimEnd();
  if (line.endsWith(",")) line = line.slice(0, -1);
  const first = line.charAt(0);
  if (first === "{" || first === "[") return null;
  return text(JSON.parse(line));
}

/** How many records each signature source contributed. */
export function sourcesIn(records: readonly RomSignature[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    const key = record.source || "(unlabelled)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map([...counts].sort((a, b) => b[1] - a[1]));
}

/**
 * **On a disc platform Redump comes first.** No-Intro catalogues some discs too (PSP's UMDs), under
 * the same names and sizes as Redump but with other checksums: Soulcalibur - Broken Destiny (USA) is
 * `dc5ee536…` to No-Intro and `77273152…` to Redump. Every copy this plugin can fetch of a disc is a
 * Redump dump (Minerva's Redump sets, r-roms, archive.org), so a No-Intro identity refused every one
 * (measured live, 2026-11-25: the r-roms copy, 900,923,392 bytes, rejected for its SHA-1).
 */
export const DISC_SIGNATURE_SOURCES = ["Redump", "NoIntros", "TOSEC", "MAMERedump"] as const;

/**
 * The SHA-1s other trusted sources give each file of a game, keyed by lower-cased name and size,
 * where they differ from `chosen`'s (`DatRecord.altSha1`). Only sources in {@link SIGNATURE_SOURCES}:
 * a file is accepted under another dump group's checksum, never under an untrusted one.
 */
function alternatesOf(game: readonly RomSignature[], chosen: string): (rom: RomSignature) => string[] | undefined {
  const trusted = new Set<string>(SIGNATURE_SOURCES);
  const byFile = new Map<string, Set<string>>();
  for (const record of game) {
    if (record.source === chosen || !trusted.has(record.source) || !record.sha1) continue;
    const key = `${record.romName.toLowerCase()}|${record.size}`;
    const held = byFile.get(key);
    if (held === undefined) byFile.set(key, new Set([record.sha1.toLowerCase()]));
    else held.add(record.sha1.toLowerCase());
  }
  return (rom) => {
    if (byFile.size === 0) return undefined;
    const others = byFile.get(`${rom.romName.toLowerCase()}|${rom.size}`);
    if (others === undefined) return undefined;
    const alt = [...others].filter((sha1) => sha1 !== rom.sha1.toLowerCase()).sort();
    return alt.length > 0 ? alt : undefined;
  };
}

/** The most trusted source actually present, or null. */
export function bestSource(records: readonly RomSignature[], disc = false): string | null {
  // Presence is all this asks, so no counts and no sort: it runs once per game of a dump.
  const present = new Set<string>();
  for (const record of records) present.add(record.source);
  for (const candidate of disc ? DISC_SIGNATURE_SOURCES : SIGNATURE_SOURCES) {
    if (present.has(candidate)) return candidate;
  }
  return null;
}

/**
 * One record per distinct file.
 *
 * Keyed on SHA-1 where there is one, because the same bytes under two names is
 * still one file. Without a SHA-1 the name joins the key, since CRC32 and size
 * alone collide across a platform.
 */
export function dedupe(records: readonly RomSignature[]): RomSignature[] {
  const at = new Map<string, number>();
  const out: RomSignature[] = [];
  for (const record of records) {
    const key = record.sha1 || `${record.crc32}:${record.size}:${record.romName}`;
    const held = at.get(key);
    if (held === undefined) {
      at.set(key, out.length);
      out.push(record);
      continue;
    }
    const kept = out[held]!;
    const best = namesBetter(record, kept) ? record : kept;
    // The region of either: a file listed twice may have its country in one listing only.
    const region = record.region === "" || (kept.region !== "" && kept.region < record.region) ? kept.region : record.region;
    out[held] = best.region === region ? best : { ...best, region };
  }
  // Hasheous gives some files no country (Redump's `(Korea)` ones, 2026-12-22): the name says it.
  return out.map((record) => {
    if (record.region !== "" || (record.source !== "Redump" && record.source !== "NoIntros")) return record;
    const region = regionsIn(record.romName)[0];
    return region === undefined ? record : { ...record, region };
  });
}

/**
 * Whether one record names a file better than another of the same bytes: with a region, then with more
 * tags, then the first by spelling. **Never by the dump's order**, which moves: on 2026-12-22 Hasheous
 * listed No-Intro's 32X betas as `Tempo (1994-12-21)` and `Tempo` ahead of `Tempo (Japan, USA) (En)
 * (Beta 1)`, and taking the first renamed or joined 603 games that had a region (ADR-0116).
 */
function namesBetter(record: RomSignature, held: RomSignature): boolean {
  if (record.romName === held.romName) return false;
  const score = (name: string): number => (hasRegion(name) ? 100 : 0) + (name.match(/\(/g)?.length ?? 0);
  const by = score(record.romName) - score(held.romName);
  return by !== 0 ? by > 0 : record.romName < held.romName;
}

/** Whether the title already carries a region qualifier. */
function hasRegion(name: string): boolean {
  return parseQualifiers(name).region !== "";
}

/** Whether the title already names a disc, in which case leave it alone. */
function discNumberFree(name: string): boolean {
  return !/\(\s*disc\s*[0-9ivx]+\s*\)/i.test(name);
}

/**
 * Give every record a name that identifies it alone — or, for the pieces of one set, a shared one.
 *
 * The region becomes a qualifier when it is known and the title does not already carry one. Then
 * every name still shared by several records is one of two things, and the two need opposite
 * answers:
 *
 * - **Alternate dumps** of one game: `ArduSaver.hex` twice with different bytes, or
 *   `Spider-Man (Europe).iso` beside `Spider-Man (Europe) (Rev 1).iso`. Each is a complete file
 *   and must become its own item; grouped, they look like a two-part set and the resolver refuses
 *   to play either.
 * - **The pieces of one set** filed under one game: `ArduGolf.hex` with its `fxdata.bin`, or
 *   `Resident Evil - Code - Veronica X (Europe) (Disc 1).rvz` and `(Disc 2)` under an undated
 *   title. Split, each piece would be listed as a game of its own.
 *
 * Measured on six live dumps (Arduboy, Commodore PET, 64DD, GameCube, Supervision), so the rule
 * is the conservative reading of what they contain: a shared name is **alternates** only when
 * every file's name extends the game's own name and none marks a disc, side or track. Alternates
 * take their own file's name when it is theirs alone, and a hash tail otherwise. Anything else is
 * read as releases (`splitReleases` below: several releases of one title, or on a disc platform of
 * full names, are each a game of their own pieces) and otherwise keeps the shared name as one set —
 * including the one PET member that carries 1,261 other platforms' signatures, which stays a single
 * unplayable entry rather than becoming 1,261 junk ones.
 */
export function disambiguate(
  records: readonly RomSignature[],
  options: DisambiguateOptions = {},
): Array<{ name: string; record: RomSignature; split?: true }> {
  const disc = options.disc === true;
  const forms = (options.forms ?? []).map((extension) => extension.toLowerCase());
  // **Per name, not per record.** Whether a name already carries a region or a disc is a regex walk
  // (`parseQualifiers` is a `matchAll`), and every record of one game has the same name — eight
  // records a game on 3DS — so it is asked once per distinct name. Likewise a file's stem is worked
  // out once, and the folded game name once per name. The rules below are unchanged.
  //
  // One record — most games of a floppy or cartridge dump — has nothing to tell apart: its name is
  // the qualified one, which is what the general path below arrives at.
  if (records.length === 1) {
    const record = records[0]!;
    const title = unnumbered(record.gameName);
    const name = record.region && !hasRegion(title) && discNumberFree(title)
      ? `${title} (${regionToken(record.region)})`
      : title;
    const own = releaseStem(trackFree(fileStem(record.romName)));
    if (unnamedStatus(name, own)) return [{ name: own, record, split: true }];
    return [{ name, record }];
  }
  const qualifiable = new Map<string, boolean>();
  const qualify = (name: string, record: RomSignature): string => {
    if (!record.region) return name;
    let open = qualifiable.get(name);
    if (open === undefined) {
      open = !hasRegion(name) && discNumberFree(name);
      qualifiable.set(name, open);
    }
    return open ? `${name} (${regionToken(record.region)})` : name;
  };
  const folded = new Map<string, string>();
  const foldedName = (name: string): string => {
    let value = folded.get(name);
    if (value === undefined) {
      value = foldUnicode(name).toLowerCase();
      folded.set(name, value);
    }
    return value;
  };

  const count = records.length;
  /** The name each record is filed under before any renaming. */
  const qualified: string[] = new Array<string>(count);
  /** Each record's file stem, as written and lower-cased. */
  const stems: string[] = new Array<string>(count);
  const lowerStems: string[] = new Array<string>(count);
  const groups = new Map<string, number[]>();
  for (let index = 0; index < count; index += 1) {
    const record = records[index]!;
    const name = qualify(unnumbered(record.gameName), record);
    qualified[index] = name;
    // **A track is part of its disc, not a piece of the game.** A multi-track disc is a sheet and a
    // `(Track n)` file per track, so the track marker comes off and the disc's files share one stem,
    // as a `.bin` and its `.cue` do. With it on, every file read as "a piece", and a game filed with
    // its demo and beta discs stayed one set of all their tracks (PlayStation's Dead or Alive: 81).
    const stem = trackFree(fileStem(record.romName));
    stems[index] = stem;
    lowerStems[index] = stem.toLowerCase();
    const group = groups.get(name);
    if (group) group.push(index);
    else groups.set(name, [index]);
  }

  const named: string[] = qualified.slice();
  // **A version is a file stem, not a file.** A disc dump is a `.bin` and a `.cue` with one stem;
  // counting files made every disc look like two versions of itself, and each file became a game of
  // its own. Files that share a stem stay together. A repeated file name is another version only
  // when the whole stem repeats (two `Tetris.gb`, or two complete `.bin` and `.cue` pairs); a lone
  // repeat is an alternative copy of one file (Redump lists some discs with two `.cue` sheets), and
  // only its first copy is kept, because a set cannot hold two parts with one name. In a game with
  // no sheet a version is its group's: one file in two groups (a 3DS demo's dump with its region,
  // another without) is two versions, which renamed alike take hash tails rather than join as one
  // game of both. A disc's are not: there an image apart from its sheet would be no game at all.
  const sheeted = disc || records.some((record) => SHEET.test(record.romName));
  const versionKey: string[] = new Array<string>(count);
  const dropped = new Set<number>();
  for (const [group, members] of groups) {
    const scope = sheeted ? "" : `${group}\u0000`;
    const byStem = new Map<string, number[]>();
    for (const index of members) {
      const stem = lowerStems[index]!;
      const list = byStem.get(stem);
      if (list) list.push(index);
      else byStem.set(stem, [index]);
    }
    // **One form of a file** (not on a disc platform, whose `.bin` and `.cue` are one disc): a
    // computer dump files one program as `.d64`, `.t64`, `.prg`, `.p00` or a zipcode's `1!` to `4!`
    // `.z64` pieces under one stem, alternatives of which a player opens one, so only the form
    // `forms` ranks first is kept, and a form it does not rank goes where one it ranks is there.
    // Listed together, the game was a set no source holds whole (C64's `Kraftwerk (1988)(Triad)`:
    // `.d64`, `.prg` and `.t64`). A stem with a sheet (`.cue`) is a disc and left as it is.
    if (!disc && forms.length > 0 && members.length > 1) {
      const byForm = new Map<string, number[]>();
      for (const index of members) {
        const key = lowerStems[index]!.replace(ZIPCODE_PIECE, "");
        const list = byForm.get(key);
        if (list) list.push(index);
        else byForm.set(key, [index]);
      }
      const rank = (index: number): number => forms.indexOf(extensionOfName(records[index]!.romName));
      for (const list of byForm.values()) {
        if (list.length < 2 || list.some((index) => SHEET.test(records[index]!.romName))) continue;
        const ranked = list.filter((index) => rank(index) >= 0);
        if (ranked.length === 0) continue;
        const best = ranked.reduce((least, index) => Math.min(least, rank(index)), Number.MAX_SAFE_INTEGER);
        for (const index of list) if (rank(index) !== best) dropped.add(index);
      }
    }
    for (const [stem, list] of byStem) {
      const lowerRoms = list.map((index) => records[index]!.romName.toLowerCase());
      const counts = new Map<string, number>();
      for (const romName of lowerRoms) counts.set(romName, (counts.get(romName) ?? 0) + 1);
      const repeats = new Set(counts.values());
      const wholeRepeats = repeats.size === 1;
      const seen = new Map<string, number>();
      list.forEach((index, at) => {
        const romName = lowerRoms[at]!;
        const occurrence = seen.get(romName) ?? 0;
        seen.set(romName, occurrence + 1);
        if (wholeRepeats) versionKey[index] = `${scope}${stem}#${occurrence}`;
        else {
          versionKey[index] = `${scope}${stem}#0`;
          if (occurrence > 0) dropped.add(index);
        }
      });
    }
  }
  const versionOf = (index: number): string => versionKey[index] ?? String(index);
  /** What files must be found together: a version, or for a group split by release, the release. */
  const unitKey: string[] = new Array<string>(count);
  const unitOf = (index: number): string => unitKey[index] ?? versionOf(index);

  const splitIndexes = new Set<number>();
  /**
   * **Releases, not pieces.** A group the rule below leaves whole may still be several releases, each
   * of its own pieces: Amiga's `Fatman (Europe) (AGA) (Disk 1)` to `(Disk 3)` beside the `(ECS)`
   * disks, a C64 program's cracks, a disc game's regions under a name none carries (Xbox's
   * `Gunvalkyrie`). A file's release is its stem without the tag that marks a piece and the labels
   * after it ({@link releaseStem}). Two releases or more are split, each named by its release, when
   * every release names one title before its tags; on a disc platform also when the titles differ but
   * every release is named in full (`Title (Region)`, as Redump names every disc), since Redump marks
   * every piece and Hasheous joins unrelated discs (PlayStation's `Galaxy Fight` with three other
   * games). A floppy's unmarked pieces (PC-98's `mrcry2sy.d88`, `mrcry2da.d88`) name no shared title
   * and stay one game.
   */
  const splitReleases = (members: readonly number[]): void => {
    const release = new Map<number, string>();
    for (const index of members) if (!dropped.has(index)) release.set(index, releaseStem(stems[index]!));
    const keys = new Map<string, string>();
    for (const name of release.values()) if (!keys.has(name.toLowerCase())) keys.set(name.toLowerCase(), name);
    if (keys.size < 2) return;
    // A version is a whole stem; two versions of one stem are the hash-tailed case, never this (a
    // dump's several `Mega-CD.md` BIOS files under one game stay as they were).
    const versionsOfKey = new Map<string, Set<string>>();
    const stemsOfKey = new Map<string, Set<string>>();
    for (const [index, name] of release) {
      const key = name.toLowerCase();
      const versions = versionsOfKey.get(key) ?? new Set<string>();
      versions.add(versionOf(index));
      versionsOfKey.set(key, versions);
      const stemSet = stemsOfKey.get(key) ?? new Set<string>();
      stemSet.add(lowerStems[index]!);
      stemsOfKey.set(key, stemSet);
    }
    for (const [key, versions] of versionsOfKey) if (versions.size !== stemsOfKey.get(key)!.size) return;
    const titles = new Set([...keys.values()].map(titleOf));
    // **A title under a label is the same title**: Hasheous files some 3DS games under a numbered
    // name (`x040 - Legend of Zelda, The - Majora's Mask 3D`) that one file carries too, and the
    // release and its Rev 1 stayed one game of two 1 GiB files.
    const shortest = [...titles].reduce((least, title) => (title.length < least.length ? title : least));
    const sameTitle = shortest !== "" && [...titles].every((title) => title === shortest || title.endsWith(` - ${shortest}`));
    const fullNames = disc && [...keys.values()].every((name) => /\([^()]+\)/.test(name) && titleOf(name) !== "");
    if (!sameTitle && !fullNames) return;
    // **Only a whole release is split out.** TOSEC flags a disk on its own (`Asterix chez Rahazade
    // (1987)(Infogrames)(FR)(Disk 1 of 2)[don't work with TOS 1.06 or later]` beside a plain `(Disk 2
    // of 2)`), so a release whose numbered pieces are not one to its count stays with the rest.
    const numbers = new Map<string, { of: Set<number>; at: Set<number> }>();
    for (const [index, name] of release) {
      const key = name.toLowerCase();
      const entry = numbers.get(key) ?? { of: new Set<number>(), at: new Set<number>() };
      const counted = PIECE_OF.exec(stems[index]!);
      if (counted) {
        entry.at.add(Number(counted[1]));
        entry.of.add(Number(counted[2]));
      }
      numbers.set(key, entry);
    }
    const whole = (key: string): boolean => {
      const { of, at } = numbers.get(key)!;
      if (of.size === 0) return true;
      const count = [...of][0]!;
      if (of.size !== 1 || at.size !== count) return false;
      for (let piece = 1; piece <= count; piece += 1) if (!at.has(piece)) return false;
      return true;
    };
    if (![...keys.keys()].some(whole)) return;
    for (const [index, name] of release) {
      if (!whole(name.toLowerCase())) continue;
      unitKey[index] = `release#${name.toLowerCase()}`;
      named[index] = qualify(name, records[index]!);
      splitIndexes.add(index);
    }
  };
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const versions = new Set<string>();
    for (const index of members) versions.add(versionOf(index));
    if (versions.size < 2) continue;
    const alternates = members.every((index) => {
      const stem = stems[index]!;
      // Folded, because a dump spells one title two ways: `Pokemon Colosseum` over `Pokémon …`.
      return foldUnicode(stem).toLowerCase().startsWith(foldedName(unnumbered(records[index]!.gameName))) && !marksPiece(stem);
    });
    if (!alternates) {
      splitReleases(members);
      continue;
    }

    // A stem only one version uses names it; a stem several versions share needs the hash tail.
    const versionsPerStem = new Map<string, Set<string>>();
    for (const index of members) {
      const stem = lowerStems[index]!;
      const set = versionsPerStem.get(stem) ?? new Set<string>();
      set.add(versionOf(index));
      versionsPerStem.set(stem, set);
    }
    const firstOfVersion = new Map<string, RomSignature>();
    for (const index of members) if (!firstOfVersion.has(versionOf(index))) firstOfVersion.set(versionOf(index), records[index]!);
    for (const index of members) {
      const record = records[index]!;
      // Two dumps of one prototype share a stem: the tail goes on a name that still says `(Proto)`.
      const own = releaseStem(stems[index]!);
      named[index] =
        (versionsPerStem.get(lowerStems[index]!)?.size ?? 0) === 1
          ? qualify(stems[index]!, record)
          : withTail(unnamedStatus(qualified[index]!, own) ? own : qualified[index]!, firstOfVersion.get(versionOf(index)) ?? record);
    }
  }

  // **A prototype is not the release it is filed as.** Hasheous names Saturn's `Bedlam (USA) (Proto)
  // (1997-08-11)` disc `Bedlam (USA)`, the retail disc's name, so a lookup by the name found the retail
  // ZIP (247 MB) for a 20 MB listing. Where one release's file carries a status (`(Proto)`, `(Beta)`,
  // `(Demo)`, `(Sample)`) its name lacks, the release is named by its file.
  for (const members of groups.values()) {
    const live = members.filter((index) => !dropped.has(index) && !splitIndexes.has(index) && named[index] === qualified[index]);
    if (live.length !== members.filter((index) => !dropped.has(index)).length || live.length === 0) continue;
    const own = releaseStem(stems[live[0]!]!);
    if (!live.every((index) => releaseStem(stems[index]!).toLowerCase() === own.toLowerCase())) continue;
    if (!unnamedStatus(qualified[live[0]!]!, own)) continue;
    for (const index of live) {
      named[index] = own;
      splitIndexes.add(index);
    }
  }

  // A file-derived name can still meet another version's name; a hash tail settles that, taken from
  // the version's first file so its files stay together. Names left shared on purpose (a set's
  // pieces) are not touched.
  const versionsByName = new Map<string, Set<string>>();
  const firstOf = new Map<string, RomSignature>();
  for (let index = 0; index < count; index += 1) {
    const name = named[index]!;
    const set = versionsByName.get(name);
    if (set) set.add(unitOf(index));
    else versionsByName.set(name, new Set([unitOf(index)]));
    const key = `${name}\u0000${unitOf(index)}`;
    if (!firstOf.has(key)) firstOf.set(key, records[index]!);
  }
  const out: Array<{ name: string; record: RomSignature; split?: true }> = [];
  for (let index = 0; index < count; index += 1) {
    if (dropped.has(index)) continue;
    const name = named[index]!;
    const record = records[index]!;
    const renamed = name !== qualified[index];
    const clash = renamed && (versionsByName.get(name)?.size ?? 0) > 1;
    const first = clash ? (firstOf.get(`${name}\u0000${unitOf(index)}`) ?? record) : record;
    // A release split out is marked, so the dump keeps it apart from another game's of the same name.
    out.push({ name: clash && !HASH_TAIL.test(name) ? withTail(name, first) : name, record, ...(splitIndexes.has(index) ? { split: true as const } : {}) });
  }
  return out;
}

const HASH_TAIL = /\[[0-9a-f]{8}\]$/i;

/** A release number Hasheous writes before some 3DS games' titles: `x040 - `, `z175 - `. */
const RELEASE_NUMBER = /^[a-z][0-9]{3} - (?=\S)/i;

/**
 * A game's name without the release number in front of its title. Its files are named by the title
 * alone (`x040 - Legend of Zelda, The - Majora's Mask 3D` holds `Legend of Zelda, The - Majora's Mask
 * 3D (USA) (En,Fr,Es).3ds`), and with the number on they did not read as the game's alternates: the
 * release and its Rev 1 were one game of two 1 GiB files.
 */
function unnumbered(name: string): string {
  return RELEASE_NUMBER.test(name) ? name.replace(RELEASE_NUMBER, "") : name;
}

/** A file name without its directory or extension. */
function fileStem(romName: string): string {
  // By index rather than by `split` and an end-anchored regex: the same cut (after the last `/` or
  // `\\`, before a last `.` that has something after it), without the allocations, once a record.
  let base = romName;
  const slash = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\"));
  if (slash >= 0) base = base.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  if (dot >= 0 && dot < base.length - 1) base = base.slice(0, dot);
  return base.trim();
}

/** A file stem without its `(Track n)` marker: the stem of the disc the track belongs to. */
function trackFree(stem: string): string {
  return stem.includes("rack") ? stem.replace(/\s*\(Track\s*[0-9]+\)/i, "").trim() : stem;
}

/** A tag that marks one piece of several: `(Disk 1 of 3)`, `(Disc 2)`, `(Side B)`, `(Data Disk)`, `(Tape 2 of 2)`. */
const PIECE_TAG = /\s*\((?=[^()]*\b(?:dis[ck]s?|side|tape|part|face|cassette)\b)[^()]*\)/i;
/** A development status a file name carries: a prototype, beta, demo, sample or kiosk build. */
const STATUS_TAG = /\((?:[^()]*\b)?(proto(?:type)?|beta|alpha|demo|sample|kiosk|debug|preview|taikenban)\b[^()]*\)/gi;

/**
 * Whether a file's release carries a development status its game's name does not: `Bedlam (USA)
 * (Proto) (1997-08-11)` filed as `Bedlam (USA)`. Only a name of the same title, so a collection's
 * name over its own files is left alone.
 */
function unnamedStatus(name: string, own: string): boolean {
  if (titleOf(name) !== titleOf(own)) return false;
  const lowerName = name.toLowerCase();
  for (const match of own.matchAll(STATUS_TAG)) if (!lowerName.includes(match[1]!.toLowerCase())) return true;
  return false;
}

/** A numbered piece of a counted set: `(Disk 2 of 3)`. */
const PIECE_OF = /\((?:dis[ck]|side|tape|part)\s*([0-9]+)\s*of\s*([0-9]+)/i;
/** A zipcode piece's prefix: a C64 disk packed as `1!Name.z64` to `4!Name.z64`. */
const ZIPCODE_PIECE = /^[1-9]!/;
/** A tag a release carries beside its pieces' own: a revision or version. */
const RELEASE_TAG = /^\((?:rev|v(?:er(?:sion)?)?\.?)\s*[0-9a-z.]+\)$/i;

/**
 * The release a file stem is a piece of: the stem without its piece tag and the labels after it up to
 * the first flag (`[cr ONS]`), keeping a revision (`(Rev 1)`). TOSEC writes a disk's label after its
 * number (`SimAnt (1992)(Ocean)(Disk 2 of 3)(High-Res Data)`), so the label goes with the number. A
 * stem with no piece tag is its own release.
 */
export function releaseStem(piece: string): string {
  const stem = piece.replace(ZIPCODE_PIECE, "");
  const match = PIECE_TAG.exec(stem);
  if (!match) return stem;
  const before = stem.slice(0, match.index).trim();
  let rest = stem.slice(match.index + match[0].length);
  const kept: string[] = [];
  for (;;) {
    const label = /^\s*(\([^()]*\))/.exec(rest);
    if (!label) break;
    if (RELEASE_TAG.test(label[1]!)) kept.push(label[1]!);
    rest = rest.slice(label[0].length);
  }
  const flags = rest.trim();
  return `${[before, ...kept].join(" ")}${flags}`.trim();
}

/** A stem's title: what comes before its first tag, folded and lower-cased. */
function titleOf(stem: string): string {
  const at = stem.search(/[([]/);
  return foldUnicode(at < 0 ? stem : stem.slice(0, at)).replace(/[\s_]+/g, " ").trim().toLowerCase();
}

/** Whether a file name says it is one piece of several: a disc, disk, side or track. */
function marksPiece(stem: string): boolean {
  return sequenceNumber(stem) > 0 || /\btrack\s*[0-9]+/i.test(stem);
}

/** A name kept apart by the first eight hex digits of the record's digest. */
function withTail(name: string, record: RomSignature): string {
  const tail = (record.sha1 || record.crc32 || "").slice(0, 8);
  return tail ? `${name} [${tail}]` : name;
}

/**
 * Files a digital store sells, which no disc set holds: a PSN `.pkg` with its `.rap` licence, an
 * `.edat` content file, a PSP `EBOOT.PBP`.
 *
 * No-Intro catalogues these in its digital sets, and Hasheous files them under the console they run
 * on, so the PlayStation dump carries 1,521 `.pkg` and 1,198 `.rap` records beside Redump's discs.
 */
const DIGITAL_EXTENSION = /^(pkg|rap|edat|pbp)$/i;

/**
 * Whether a record is a store download rather than a piece of a disc.
 *
 * The extension is cut off first and tested alone: the same answer as testing the whole name for
 * `\.(pkg|rap|edat|pbp)$`, but a regex anchored at the end is tried from every position of the
 * name, and every signature of a disc platform passes through here.
 */
export function isDigitalOnly(record: RomSignature): boolean {
  const name = record.romName;
  const dot = name.lastIndexOf(".");
  return dot >= 0 && name.length - dot <= 5 && DIGITAL_EXTENSION.test(name.slice(dot + 1));
}

/**
 * A Nintendo title's download contents, by file name: what the update server (NUS) hands a Wii or
 * Wii U console for an eShop or WiiWare title, an update or a DLC, rather than a disc.
 *
 * No-Intro catalogues these per title as a folder of numbered contents (`00000000`, `00000001.app`),
 * Wii U hash trees (`00000003.h3`), the title's metadata (`tmd.0`, `tmd.16`, one per version) and
 * ticket (`cetk`, `title.tik`), and for Wii the key files a downloader writes (`titleKey.bin`,
 * `titlePass.txt`). Hasheous files every version, update and DLC of a title under the game's name,
 * so one Wii U game carried about 94 of them, and the same `00000000` several times over: served as
 * a set, the first copy of each name wins and the result is no title's contents.
 *
 * Measured on the dumps pinned on 2026-11-20: 368,929 of Wii U's 381,886 signatures match (all
 * No-Intro's but eight ScreenScraper `title.tmd`, an untrusted source anyway) and 80,067 of Wii's
 * 123,457. On the other disc platforms the only match is one Wii U title, Dragon Quest X's 9,042
 * contents, which Hasheous filed under PS3's Army of Two and a PSP LittleBigPlanet DLC; on PS3 it had
 * displaced Army of Two's Redump discs, which come back.
 */
const TITLE_CONTENT =
  /^(?:[0-9a-f]{8}(?:\.(?:app|h3))?|(?:tmd|cetk)(?:\.[0-9]+)?|title\.(?:tmd|tik|cert)|titlekey\.bin|titlepass\.txt)$/i;

/** A file under a PlayStation product id's folder: `NPUG80293\\…`, `UCES01290/…`. */
const PLAYSTATION_CONTENT = /^[A-Z]{4}\d{5}[\\/]/;

/**
 * Whether a record is one file of a console's download of a title (see {@link TITLE_CONTENT}).
 *
 * Only the file's own name is tested, after its last `/` or `\`; a name shorter or longer than any
 * of those is answered without the regex, since every signature of a disc platform passes through here.
 */
export function isTitleContent(record: RomSignature): boolean {
  const name = record.romName;
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const length = name.length - slash - 1;
  return length >= 3 && length <= 16 && TITLE_CONTENT.test(slash < 0 ? name : name.slice(slash + 1));
}

/**
 * A 3DS SpotPass download as No-Intro names it: `Title (Region) (<16 letters and digits>).zip`, or the
 * sixteen characters alone. Data a console fetches for a game it already has (Hasheous category
 * "Add-Ons", set `Nintendo 3DS (Digital) (SpotPass)`), so it is no game, and its ID made each pack of
 * one game a title of its own: measured 2026-11-24, 644 records over 337 titles in the 3DS dump, 194
 * published, `Inazuma Eleven 3 (Europe)` six times. ScreenScraper's ordinary `.zip` games are left alone.
 */
const SPOTPASS = /(?:\([A-Za-z0-9]{16}\)|^[A-Za-z0-9]{16})\.zip$/;

export function isSpotPass(record: RomSignature): boolean {
  return record.source === "NoIntros" && record.romName.endsWith(".zip") && SPOTPASS.test(record.romName);
}

/**
 * A 3DS install package (`.cia`, and Azahar's compressed `.zcia`/`.bcia`): no client can launch one,
 * since Azahar boots no CIA (`GetFileLoader` has no CIA case) and installs them only from its own menu.
 * As a game it is a Play button that fails; a 3DS update or DLC arrives as an extra instead
 * (ADR-0042). Measured 2026-11-24: about 200 in the 3DS dump, eShop games, updates, system apps and
 * homebrew tools, every one published under a `.3ds` name.
 */
export function isCia(record: RomSignature): boolean {
  const name = record.romName.toLowerCase();
  return name.endsWith(".cia") || name.endsWith(".zcia") || name.endsWith(".bcia");
}

/**
 * A DS Download Play beacon (`.bcn`, No-Intro's `Nintendo DS (Download Play)`): the 856-byte
 * announcement a host cartridge broadcasts to nearby consoles, which no emulator loads. Alone it was
 * a game with nothing to play; beside the `.nds` it announces, it made that game a two-file set.
 * Measured 2026-12-17 on the NDS dump: 548 games held one, 342 nothing else.
 */
export function isBeacon(record: RomSignature): boolean {
  return record.romName.toLowerCase().endsWith(".bcn");
}

/** How {@link disambiguate} reads a game's files. */
export interface DisambiguateOptions {
  /** The platform's games are discs: a stem's several files are one disc, and Redump marks every piece. */
  disc?: boolean;
  /** The extensions a player opens, best first: of one file in several forms, the first is kept. */
  forms?: readonly string[];
}

export interface ConvertOptions {
  /**
   * A floppy or tape platform's extensions, best first: of one program in several forms under one
   * stem, only the first is kept ({@link DisambiguateOptions.forms}). Not on a cartridge platform,
   * where a DS Download Play title's `.bin` is the file its set holds beside the `.nds`.
   */
  forms?: readonly string[];
  /** Take only this source's records, rather than each game's best. */
  source?: string;
  /**
   * The records are part of a dump whose pin was checked against the whole of it (`convertKinds`):
   * a part with no record of the pinned source converts to its other sources' records, not an error.
   */
  partOfDump?: boolean;
  /**
   * Keep only files with one of these extensions, in a game that has any (lower case, no dot), in
   * order of preference: with `oneFilePerGame`, the first of two forms of one file wins.
   *
   * **For a platform whose source lists one ROM in two forms.** No-Intro's NES set comes as a
   * headered `.nes` and a headerless `.unh` of the same cartridge, and Hasheous carries both under one
   * game, so a game converted to a two-file set of one ROM. Emulators and archive.org's sets use the
   * headered file. Set only where measured, because filtering changes a platform's records.
   */
  extensions?: readonly string[];
  /**
   * Each file is its own game, named by the file (with its CRC-32 when two files share a name), and
   * a game with none of `extensions` is left out.
   *
   * **For a cartridge platform, where a game is one file.** Hasheous groups releases by its own idea
   * of a game, so NES's `McDonaldland` held the USA *M.C. Kids* and the European and French carts as
   * one three-file set, which no client can play; 206 of 12,224 games were such groups.
   */
  oneFilePerGame?: boolean;
  /**
   * The platform's games are discs (`media: "optical"`), so store downloads ({@link isDigitalOnly})
   * and a console's title downloads ({@link isTitleContent}: Wii and Wii U eShop titles, updates and
   * DLC) are left out.
   *
   * **Before the source is chosen, not after.** No-Intro outranks Redump, and 694 PlayStation games
   * carry both a PSN `.pkg` from No-Intro and Redump's `.bin`/`.cue`: choosing first gave them the
   * package and discarded the disc. Filtering first gives them the disc, and the 268 games that are
   * only a package have nothing left and are not listed. They could not be played: archive.org's
   * disc sets do not hold them, and the platform's emulators take disc images.
   *
   * Title downloads likewise: No-Intro outranks Redump, so on Wii U 2,380 of 2,607 games were a
   * folder of NUS contents and only 227 Redump's disc image; the contents also made the dump ~94
   * records a game, and its import the slowest of all.
   */
  disc?: boolean;
  /**
   * Leave out files a PlayStation download keeps under its product id (`NPUG80293\\PARAM.PBP`, `.EDAT`
   * data), for a platform that is not a PlayStation. Measured 2026-12-11: the Commodore 64 and PET dumps
   * each filed a PSN game's 1,261 files under `Rastan`, which then listed them as one C64 game.
   */
  notPlayStation?: boolean;
  /**
   * The file extensions the platform plays. A record its game's chosen source did not supply is
   * returned in `others` only in one of them: Hasheous files other systems' dumps under a game.
   */
  played?: readonly string[];
}

export interface ConvertedDump {
  records: DatRecord[];
  /** The header the import records as its provenance, naming the sources actually used. */
  header: { name: string; version: string; date: string };
  /** Games emitted per signature source, most first. */
  gamesBySource: Map<string, number>;
  /**
   * The trusted records each game's chosen source did not supply (No-Intro, Redump and TOSEC, not
   * MAME's CHDs), by authority, for `mergeProviders` to add as further games or further good copies.
   */
  others: ProviderRecords[];
}

/** A record's authority field, from its Hasheous label. */
function authorityOf(label: string): { authority?: Authority } {
  const authority = authorityOfLabel(label);
  return authority === null ? {} : { authority };
}

/** A track named by its number alone, as TOSEC names a GDI's (`track01`). */
const TRACK_ONLY = /^track\s*[0-9]+$/i;

/**
 * **A TOSEC disc's game is its sheet's**, when its source lists one sheet for the game: TOSEC names a
 * GDI's tracks `track01.bin`, `track02.raw`, which as games of their own left the sheet alone, and
 * 468 Dreamcast games were listed as a GDI with no track (`catalogue-30`). Null when the source lists
 * no sheet or several for the game (several discs or versions, whose tracks cannot be told apart).
 */
function discSheetOf(game: readonly RomSignature[], record: RomSignature): string | null {
  const sheets = game.filter((other) => other.source === record.source && SHEET.test(other.romName));
  return sheets.length === 1 ? otherGameName(sheets[0]!.romName) : null;
}

/** A file's name without its extension or Redump's track marker: the disc or file it belongs to. */
function otherGameName(romName: string): string {
  const slash = Math.max(romName.lastIndexOf("/"), romName.lastIndexOf("\\"));
  const base = romName.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).replace(/\s*\(Track [0-9]+\)$/i, "").trim();
}

/** A file name's extension, lower case, without the dot; "" when it has none. */
function extensionOfName(name: string): string {
  return name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
}

/**
 * A name in No-Intro's shape, or null: a title, then parenthesised tags the first of which names a
 * region, and no GoodTools `[!]`-style flags or TOSEC `(1992)(Publisher)` year. Only such a name is
 * trusted to stand in for one Hasheous left untagged.
 */
function taggedName(base: string): string | null {
  if (/\[/.test(base)) return null;
  const firstTags = /\(([^()]*)\)/.exec(base);
  if (firstTags === null) return null;
  if (/^\d{4}(-\d\d)?(-\d\d)?$/.test(firstTags[1]!.trim())) return null;
  return hasRegion(base) ? base : null;
}

/** A file name without its extension. */
function baseOfName(name: string): string {
  return name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
}

/** A converted record carries its signature's kind (ADR-0076). */
function kindOf(record: RomSignature): { kind?: ReleaseKind } {
  return record.kind === undefined || record.kind === null ? {} : { kind: record.kind };
}

/**
 * A dump's records as DAT records, filtered to one signature source **per game**.
 *
 * Filtering is not tidiness: a dump that mixed No-Intro and Redump records for one game would put
 * two identities for one title into one index, and the packed table would answer whichever sorted
 * first. So within a game, exactly one source wins, by priority.
 *
 * **Across games, each game uses whatever it has.** That distinction is not academic. Choosing one
 * source for the whole dump means a single record can discard every other record in it, and it
 * happened: the Commodore PET dump has one member (`Cross Chase`) carrying **2,561** signatures for
 * other platforms tagged `NoIntros`, while the other 244 members carry **390** `TOSEC` signatures
 * forming **239** games. `NoIntros` outranks `TOSEC`, so the whole platform collapsed to one bogus
 * game with 1,261 parts and the actual PET library vanished — 1,261 records, 1 game, measured on a
 * live install and reproducible offline from the cached dump.
 *
 * Per game the rule is unchanged, so a title that has both sources still gets one identity.
 */
export function convertDump(records: readonly RomSignature[], options: ConvertOptions = {}): ConvertedDump {
  const { source } = options;
  // An explicit pin is still validated against the whole dump: a pin naming a source the dump does
  // not carry is an operator mistake, not a quiet no-op.
  if (source !== undefined && options.partOfDump !== true && !records.some((record) => record.source === source)) {
    const present = [...sourcesIn(records).keys()].sort();
    throw new HasheousError(
      `the pin asks for ${source} records but this dump has none; available: ${
        present.length > 0 ? present.join(", ") : "nothing"
      }`,
    );
  }

  // Group by game first, on the raw name: the source decision belongs to the game, and the
  // disambiguation below needs a game's own records to count duplicates.
  //
  // **Duplicates are removed after the source is chosen, not before.** A dump often lists one file
  // twice, once from ScreenScraper and once from Redump. Removing duplicates across every source kept
  // whichever came first, and the per-game filter below then dropped the ScreenScraper copy as an
  // untrusted source: measured on the 3DO dump, Captain Quazar (USA)'s retail disc vanished that way.
  const byGame = new Map<string, RomSignature[]>();
  for (const record of records) {
    // A console's download contents and a SpotPass download are no game on any platform; a store
    // download is left out only where the games are discs, which is what it stands beside.
    if (isTitleContent(record) || isSpotPass(record) || isCia(record) || isBeacon(record)) continue;
    if (options.notPlayStation === true && PLAYSTATION_CONTENT.test(record.romName)) continue;
    // A BIOS file or a program is never a game. Every other kind is converted: the import converts
    // each kind on its own (`Ingest`), so one kind's records never choose another's source or name.
    if (!isKept(record.kind)) continue;
    if (options.disc && isDigitalOnly(record)) continue;
    const bucket = byGame.get(record.gameName);
    if (bucket) bucket.push(record);
    else byGame.set(record.gameName, [record]);
  }

  const out: DatRecord[] = [];
  const gamesBySource = new Map<string, number>();
  const others = new Map<Authority, DatRecord[]>();
  const played = new Set((options.played ?? []).map((extension) => extension.toLowerCase()));
  /** The game's trusted records its chosen source did not supply, kept for the merge. */
  const keepOthers = (game: readonly RomSignature[], wanted: string): void => {
    const bySource = new Map<string, RomSignature[]>();
    for (const record of game) {
      if (record.source === wanted || !record.sha1) continue;
      const listed = bySource.get(record.source);
      if (listed === undefined) bySource.set(record.source, [record]);
      else listed.push(record);
    }
    for (const record of [...bySource.values()].flatMap(dedupe)) {
      const authority = authorityOfLabel(record.source);
      if (authority === null || authority === "mame") continue;
      const disc = options.disc === true && TRACK_ONLY.test(otherGameName(record.romName)) ? discSheetOf(game, record) : null;
      // A disc's track is kept in whatever form its sheet names (`track02.raw`): the sheet is the
      // file a player opens, and a track left out makes the disc unplayable.
      if (disc === null && played.size > 0 && !played.has(extensionOfName(record.romName))) continue;
      const bucket = others.get(authority) ?? [];
      if (bucket.length === 0) others.set(authority, bucket);
      bucket.push({ gameName: disc ?? otherGameName(record.romName), romName: record.romName, size: record.size >= 0 ? record.size : null, crc32: record.crc32, md5: record.md5, sha1: record.sha1, status: "", acceptable: true, ...kindOf(record) });
    }
  };
  /** `oneFilePerGame`: each name given so far, with the file that took it. */
  const fileGames = new Map<string, string>();
  /** The games of several files or none of the one-file rule, named, before they are written. */
  const planned: Array<{
    name: string;
    roms: RomSignature[];
    split: boolean;
    /** Hasheous's game the files came from. */
    owner: string;
    wanted: string;
    alternates: (rom: RomSignature) => string[] | undefined;
  }> = [];
  for (const game of byGame.values()) {
    const wanted = source ?? bestSource(game, options.disc === true);
    if (wanted === null) continue;
    keepOthers(game, wanted);
    const alternates = alternatesOf(game, wanted);
    let matching = dedupe(game.filter((record) => record.source === wanted));
    const extensions = options.extensions;
    if (extensions !== undefined && extensions.length > 0) {
      const usable = matching.filter((record) => extensions.includes(extensionOfName(record.romName)));
      if (usable.length > 0) matching = usable;
      else if (options.oneFilePerGame === true) continue;
    }
    if (options.oneFilePerGame === true) {
      // One form of a file wins over another of the same name, by the order of `extensions`
      // (`.lnx` over `.lyx`, `.z64` over `.v64`): they are one cartridge, dumped two ways.
      const rank = (record: RomSignature): number => {
        const at = (extensions ?? []).indexOf(extensionOfName(record.romName));
        return at < 0 ? Number.MAX_SAFE_INTEGER : at;
      };
      const best = new Map<string, number>();
      // A BIOS (`[BIOS] Nintendo 64 - PIF`, 19 across the cartridge dumps) is never listed
      // (`isKept`), left out above.
      // **A name with no region tag gets its record's region.** Hasheous strips the tags from some
      // No-Intro names: Game Boy's `Tetris 2.gb` is three dumps, USA and Europe, Europe, and USA.
      // Without the region the three were told apart only by CRC, and a lookup by the bare name found
      // another dump's archive, which Ether then rightly refused.
      // **Another source's name for the same dump, when it is shaped as No-Intro's** (`taggedName`).
      // Hasheous strips No-Intro's tags from some names, revision and all: Game Boy's
      // `Super Mario Land 2 - 6 Golden Coins.gb` is three dumps, which ScreenScraper's records in the
      // same game name `(USA, Europe)`, `(USA, Europe) (Rev A)` and `(USA, Europe) (Rev 2)` by SHA-1.
      const tagged = new Map<string, string>();
      for (const record of game) {
        if (record.source === wanted || !record.sha1) continue;
        const base = taggedName(baseOfName(record.romName));
        const held = tagged.get(record.sha1);
        if (base !== null && (held === undefined || base.length > held.length || (base.length === held.length && base < held))) tagged.set(record.sha1, base);
      }
      const nameOf = (rom: RomSignature): string => {
        const base = baseOfName(rom.romName);
        if (hasRegion(base) || !discNumberFree(base)) return base;
        const other = rom.sha1 ? tagged.get(rom.sha1) : undefined;
        if (other !== undefined && other.toLowerCase().startsWith(`${base.toLowerCase()} (`)) return other;
        return rom.region ? `${base} (${regionToken(rom.region)})` : base;
      };
      for (const rom of matching) {
        const base = nameOf(rom);
        best.set(base, Math.min(best.get(base) ?? Number.MAX_SAFE_INTEGER, rank(rom)));
      }
      for (const rom of matching) {
        const base = nameOf(rom);
        if (rank(rom) !== best.get(base)) continue;
        const held = fileGames.get(base);
        if (held !== undefined && held === rom.sha1) continue;
        const name = held === undefined ? base : `${base} [${rom.crc32 || rom.sha1.slice(0, 8)}]`;
        if (held === undefined) fileGames.set(base, rom.sha1);
        gamesBySource.set(wanted, (gamesBySource.get(wanted) ?? 0) + 1);
        // A name given its region names the file too: the archive's member is `Tetris 2 (Europe).gb`,
        // and Ether looks the member up by this name (measured: `"Tetris 2.gb" not found`).
        const romName = base === baseOfName(rom.romName) ? rom.romName : `${base}${rom.romName.slice(baseOfName(rom.romName).length)}`;
        // **One clone group per Hasheous game.** Hasheous files a game's dumps together whatever
        // their titles (`6 Golden Coins` and `6-tsu no Kinka`); read one file to a game, that grouping
        // is the only thing joining them, so it travels as the DAT's parent link for 1G1R.
        const cloneOf = `${HASHEOUS_GROUP}${rom.gameName.trim().toLowerCase()}`;
        const alt = alternates(rom);
        out.push({ gameName: name, romName, size: rom.size >= 0 ? rom.size : null, crc32: rom.crc32, md5: rom.md5, sha1: rom.sha1, status: "", acceptable: true, cloneOf, ...(alt === undefined ? {} : { altSha1: alt }), ...authorityOf(wanted), ...kindOf(rom) });
      }
      continue;
    }
    if (matching.length === 0) continue;

    // Group by the disambiguated name and keep the first record's order, so a multi-part set lists
    // its files in the order the dump did.
    const games = new Map<string, { roms: RomSignature[]; split: boolean }>();
    const forms = options.forms ?? [];
    for (const { name, record, split } of disambiguate(matching, { disc: options.disc === true, forms })) {
      const bucket = games.get(name);
      if (bucket) bucket.roms.push(record);
      else games.set(name, { roms: [record], split: split === true });
    }

    for (const [name, { roms, split }] of games) {
      // **A cue sheet alone is not a game.** It describes a disc's tracks and holds none of its data.
      // A dump lists some discs with only a sheet, or with a second sheet whose tracks it already
      // listed under other names; either way the result could never be played.
      if (roms.every((rom) => SHEET.test(rom.romName))) continue;
      planned.push({ name, roms, split, owner: roms[0]!.gameName, wanted, alternates });
    }
  }

  // **A release split out keeps out of another game's name** (`disambiguate`). Hasheous may file
  // another dump of the same release under a game of its own: PSP's `Cube (Europe)` is Redump's
  // `Cube (Europe) (En,Fr,De,Es,It).iso` and, in the game `Cube - 3d Puzzle Mayhem`, a `Cube
  // (Europe).iso` of other bytes. Split out under the same name, the two would join as one game of
  // two files; the split one takes its hash tail instead, which the merge reads as another dump of
  // the release.
  const owners = new Map<string, Set<string>>();
  for (const { name, owner } of planned) {
    const set = owners.get(name);
    if (set) set.add(owner);
    else owners.set(name, new Set([owner]));
  }
  {
    // **A file listed under one name once.** Hasheous files some games twice, under the title and
    // under a numbered one (`unnumbered`), and both name a dump alike: kept twice, the game was the
    // one file twice over.
    const emitted = new Set<string>();
    for (const { name: plannedName, roms: all, split, wanted, alternates } of planned) {
      const shared = split && (owners.get(plannedName)?.size ?? 0) > 1 && !HASH_TAIL.test(plannedName);
      const name = shared ? withTail(plannedName, all[0]!) : plannedName;
      const roms = all.filter((rom) => {
        const key = `${name}\u0000${rom.romName}\u0000${rom.sha1 || rom.crc32}`;
        if (emitted.has(key)) return false;
        emitted.add(key);
        return true;
      });
      if (roms.length === 0) continue;
      gamesBySource.set(wanted, (gamesBySource.get(wanted) ?? 0) + 1);
      for (const rom of roms) {
        const alt = alternates(rom);
        out.push({
          gameName: name,
          romName: rom.romName,
          size: rom.size >= 0 ? rom.size : null,
          crc32: rom.crc32,
          md5: rom.md5,
          sha1: rom.sha1,
          status: "",
          acceptable: true,
          ...(alt === undefined ? {} : { altSha1: alt }),
          ...authorityOf(wanted),
          ...kindOf(rom),
        });
      }
    }
  }

  if (out.length === 0) {
    const present = [...sourcesIn(records).keys()].sort();
    throw new HasheousError(
      `no trusted signature source in this dump; found ${present.length > 0 ? present.join(", ") : "nothing"}`,
    );
  }
  const ranked = new Map([...gamesBySource].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  return {
    records: out,
    header: dumpHeader(ranked),
    gamesBySource: ranked,
    others: [...others].map(([authority, records]) => ({ authority, records: inFormOrder(records, options.forms ?? []) })),
  };
}

/**
 * A floppy platform's trusted records of the other sources, each game's files in the order of the
 * platform's own forms (`.d64` before `.tap`), the games where they were.
 *
 * The merge (`gamesOf`) takes a game's files of one name in several forms for one file and its copies, and
 * names it by the first listed. Left in the dump's order, a TOSEC game's `.tap` listed ahead of its `.d64`
 * was the one a player got, and the dump's order moves between builds (C64's `Cyborg (1986)(CRL)`).
 */
export function inFormOrder(records: readonly DatRecord[], forms: readonly string[]): DatRecord[] {
  if (forms.length === 0) return [...records];
  const first = new Map<string, number>();
  for (const record of records) if (!first.has(record.gameName)) first.set(record.gameName, first.size);
  const rank = (record: DatRecord): number => {
    const at = forms.indexOf(extensionOfName(record.romName));
    return at < 0 ? forms.length : at;
  };
  return [...records].sort((a, b) => first.get(a.gameName)! - first.get(b.gameName)! || rank(a) - rank(b));
}

/** {@link convertDump}'s records alone. */
export function dumpRecords(records: readonly RomSignature[], options: ConvertOptions = {}): DatRecord[] {
  return convertDump(records, options).records;
}

/**
 * The header an import records for its provenance: the sources its games came from, with counts.
 *
 * **What the import holds, not the best source the dump carries.** The header used to name the most
 * trusted source present anywhere in the dump, so 3DO read "Hasheous - NoIntros" when two of its 823
 * games came from No-Intro (two Nintendo DS ROMs Hasheous filed under `PO'ed`) and the rest from
 * Redump and TOSEC. It now reads "Hasheous - Redump 692, TOSEC 129, NoIntros 2": most games first,
 * ties alphabetically.
 */
export function dumpHeader(gamesBySource: ReadonlyMap<string, number>): { name: string; version: string; date: string } {
  const parts = [...gamesBySource].map(([source, games]) => `${source} ${games}`);
  return { name: `Hasheous - ${parts.length > 0 ? parts.join(", ") : "unknown"}`, version: "", date: "" };
}
