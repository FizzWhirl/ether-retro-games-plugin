// Updates and DLC, and the game each belongs to (ADR-0042).
//
// No-Intro names an extra after its game: `<base title> - <extra> (<region>) (…) (DLC|Update)`, and a
// PS3 or PSP update for the disc release also says `(Disc)`. Minerva mirrors each of No-Intro's
// extras sets as one torrent of `.zip` files, one per extra. This module reads those names and finds
// the catalogue game each extra belongs to; fetching and storing them is maintenance's.

import { regionsIn } from "./titles.ts";

export type ExtraKind = "update" | "dlc";

/** One extras file as a set lists it. */
export interface ExtraFile {
  /** The file's name in the set, `.zip` included. */
  name: string;
  /** The set's path on Minerva, as `providers/minerva.ts` names sets. */
  set: string;
  /** Exact length, or 0 when not yet known. */
  size: number;
}

/** What a name says about the extra. */
export interface ParsedExtra {
  kind: ExtraKind;
  /** The title before the first bracketed tag: the game's title, then the extra's own name. */
  base: string;
  regions: string[];
  /** `(Disc)`: an update for the disc release, not the download one. */
  disc: boolean;
  /** `v1.20` from `(v1.20)` or `(v4.1, v7280)`, or "". */
  version: string;
}

/**
 * Where each platform's extras are, as Minerva set paths, and which an emulator a client launches
 * can install (ADR-0042's table). Wii U is absent: its extras are encrypted CDN folders.
 */
export const EXTRAS_SETS: Readonly<Record<string, readonly string[]>> = {
  // @full-only
  ps3: ["No-Intro/Sony - PlayStation 3 (PSN) (Updates)/", "No-Intro/Sony - PlayStation 3 (PSN) (DLC)/"],
  wii: ["No-Intro/Unofficial - Nintendo - Wii (Digital) (Split DLC) (Deprecated) (WAD)/"],
  psp: ["No-Intro/Sony - PlayStation Portable (PSN) (Decrypted)/"],
  "3ds": ["No-Intro/Unofficial - Nintendo - Nintendo 3DS (Digital) (Updates and DLC) (Decrypted)/"],
  // @end-full
  // A source plugin reads the sets and lists their files.
  // @marketplace ps3: [], wii: [], psp: [], "3ds": [],
};

/**
 * Platforms where an update must say `(Disc)` to apply to the disc release the catalogue holds: a
 * PS3 update without it is the download release's, another title id. PSP is not one: No-Intro tags
 * `(Disc N)` only on a game of several UMDs, and 109 of its 111 updates carry no disc tag at all.
 */
const DISC_UPDATES = new Set(["ps3"]);

const KIND_TAG = /\((DLC|Update|Embedded Update)\)/i;
const VERSION_TAG = /\(v(\d[0-9A-Za-z.]*)(?:,[^)]*)?\)/;

/**
 * What an extras file's name says, or null when it is not an update or DLC (a game, theme, avatar,
 * demo or system update in the same set).
 */
export function parseExtra(name: string): ParsedExtra | null {
  if (name.startsWith("[BIOS]")) return null;
  const tag = KIND_TAG.exec(name);
  if (tag === null) return null;
  const stem = name.replace(/\.zip$/i, "");
  const base = titleBeforeTags(stem);
  if (base === "") return null;
  return {
    kind: /dlc/i.test(tag[1]!) ? "dlc" : "update",
    base,
    regions: regionsIn(stem),
    // `(Disc)`, or `(Disc 1)` for a game on two UMDs (PSP).
    disc: /\(Disc(?: \d+)?\)/.test(stem),
    version: VERSION_TAG.exec(stem)?.[1] ?? "",
  };
}

/** A name up to its first bracketed tag: the same cut for a game's title and an extra's name. */
export function titleBeforeTags(name: string): string {
  const open = name.indexOf(" (");
  return (open < 0 ? name : name.slice(0, open)).trim();
}

/** The key a game's title and an extra's base are compared under: case and punctuation folded. */
export function extrasKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^0-9a-z]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** An extra matched to its game, with what its name said. */
export interface MatchedExtra extends ExtraFile, ParsedExtra {}

/** Whether a game in `gameRegions` can take an extra for `extraRegions`; the game's are in lower case. */
function regionsMeet(gameRegions: readonly string[], extraRegions: readonly string[]): boolean {
  if (extraRegions.length === 0 || gameRegions.length === 0 || gameRegions.includes("world")) return true;
  return extraRegions.some((region) => region.toLowerCase() === "world" || gameRegions.includes(region.toLowerCase()));
}

/**
 * A platform's games by title key: plain JSON, so a step can store it. A title's regions are read only
 * when an extra names it, since reading them for every game costs more than the match.
 */
export type TitleIndex = Record<string, Array<[id: number, title: string]>>;

export function titleIndexOf(games: ReadonlyArray<{ id: number; title: string }>): TitleIndex {
  const out: TitleIndex = Object.create(null) as TitleIndex;
  for (const game of games) {
    const key = extrasKey(titleBeforeTags(game.title));
    if (key !== "") (out[key] ??= []).push([game.id, game.title]);
  }
  return out;
}

/**
 * The games one extra belongs to, with what its name says, or null for none.
 *
 * An extra belongs to the game whose title is the **longest** `" - "`-separated prefix of the extra's
 * base, so `Uncharted 3 - Drake's Deception - Map Pack` finds `Uncharted 3 - Drake's Deception` before
 * a game called `Uncharted 3`, and in a region the extra names. Every release of that title in such a
 * region gets it: 1G1R decides later which release is shown. An update must say
 * `(Disc)` on PS3, since a download's update there is for another title id.
 */
export function ownersOf(slug: string, name: string, titles: TitleIndex): { parsed: ParsedExtra; ids: number[] } | null {
  const parsed = parseExtra(name);
  if (parsed === null || (parsed.kind === "update" && DISC_UPDATES.has(slug) && !parsed.disc)) return null;
  const pieces = parsed.base.split(" - ");
  for (let length = pieces.length; length >= 1; length -= 1) {
    const key = extrasKey(pieces.slice(0, length).join(" - "));
    const candidates = Object.prototype.hasOwnProperty.call(titles, key) ? titles[key]! : [];
    const ids = candidates.filter(([, title]) => regionsMeet(regionsIn(title).map((region) => region.toLowerCase()), parsed.regions)).map(([id]) => id);
    if (ids.length > 0) return { parsed, ids };
  }
  return null;
}

/**
 * One of each extra that is the same file under two names: No-Intro lists some updates once per
 * language tag set (`Folklore (USA) (v1.10) (Disc) (Update).zip` and `Folklore (USA)
 * (En,Fr,De,Es,It) (v1.10) ...`, the same 9,419,121 bytes, the same SHA-1). An update of the same version and
 * size is taken as the same file; the first, in `extraOrder`, is kept.
 */
export function distinctExtras<T extends Pick<MatchedExtra, "kind" | "version" | "size">>(extras: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const extra of extras) {
    // Updates only: DLC carries no version, and two packs can be the same size (licence-only DLC).
    if (extra.kind !== "update" || extra.version === "") {
      out.push(extra);
      continue;
    }
    const key = `${extra.version}|${extra.size}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(extra);
  }
  return out;
}

type OrderedExtra = Pick<MatchedExtra, "kind" | "version" | "name">;

/** Updates first, oldest version first; then DLC by name. */
export function extraOrder(a: OrderedExtra, b: OrderedExtra): number {
  if (a.kind !== b.kind) return a.kind === "update" ? -1 : 1;
  if (a.kind === "update") {
    const byVersion = compareVersions(a.version, b.version);
    if (byVersion !== 0) return byVersion;
  }
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** `1.9` before `1.10`; a missing version first. */
function compareVersions(a: string, b: string): number {
  const left = a.split(/[.]/);
  const right = b.split(/[.]/);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i] ?? "";
    const y = right[i] ?? "";
    const nx = Number.parseInt(x, 10);
    const ny = Number.parseInt(y, 10);
    if (Number.isFinite(nx) && Number.isFinite(ny) && nx !== ny) return nx - ny;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
