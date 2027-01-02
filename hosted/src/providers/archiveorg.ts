// Candidate discovery: archive.org direct downloads.
//
// This is the provider the plan measured most thoroughly (docs/archive-search.md),
// and the measurements are the design:
//
//   * A **game** query is `title:(<tokens>) AND mediatype:software AND
//     -format:(7z OR zip OR rar)`, with **no platform clause**. Adding the console
//     name dropped recall from 10/10 to 3/10, because the console is not in the
//     title.
//   * The wrapper exclusion is the single biggest win: direct servable ROMs live in
//     the redump and softwarecapsules families, and `subject:no-intro` items are
//     100% `.7z`/`.zip` wrappers.
//   * Optical platforms run twice, `format:(iso OR cue OR bin)` first, and
//     interleave. Only those three format terms are indexed — `chd`, `pbp`, `gdi`,
//     `cdi` and `cso` all return zero.
//   * `fl[]` selection can change one item at the page tail, so the title is
//     requested too and a row without it is kept rather than dropped.
//
// Search is a hint, never an authority. Every candidate this module produces has to
// survive `sources/verify.ts` before it is served, which is what makes an imperfect
// query acceptable: a wrong hit is rejected on its digest, not trusted on its name.

import { acceptedSha1s } from "../sources/declared.ts";
import type { FetchManyAnswer, Host } from "../host.ts";
import { archiveAuthHeaders, withArchiveAccount } from "../sources/archive-account.ts";
import { isRestrictedMetadata, noteRestriction } from "../sources/restricted.ts";
import { bareTitle } from "../sources/titles.ts";
import { Query } from "../qs.ts";
import { utf8Decode } from "../sources/bytes.ts";
import { rangedZipFiles, rangedZipsFiles } from "../sources/ranged-zip.ts";
import { FilesCache } from "./files-cache.ts";
import { baseOf } from "../sources/names.ts";
import { PINNED_PLATFORMS } from "../sources/pinned.ts";
import { PACK_LISTING_MS, PACK_PLATFORMS, looseMember, parseArchiveListing, type PackMember } from "./packs.ts";

/** The advancedsearch endpoint, which hard-caps at 10,000 rows. */
export const SEARCH_URL = "https://archive.org/advancedsearch.php";
/** The metadata endpoint, which lists an item's files. */
export const METADATA_URL = "https://archive.org/metadata";

/** `/metadata` reads sent together: Ether runs at most 6 requests to one origin at a time (ether#703). */
export const METADATA_BATCH = 6;
/** The download prefix for a member of an item. */
export const DOWNLOAD_URL = "https://archive.org/download";

/** Disc formats, in the order the optical pass prefers them. */
export const OPTICAL_FORMATS = ["iso", "cue", "bin"] as const;

/**
 * The largest archive worth downloading just to look inside it.
 *
 * Beyond this a retrieve does not fit a viewer request, so a
 * wrapper is only useful if it is small enough to fetch and inspect in one call.
 * Measured: per-game No-Intro archives are well under it — median 11 KiB in one set,
 * 324 KiB in another, 100% under the limit.
 */
export const MAX_INSPECT_BYTES = 32 * 1024 * 1024;

/** One file inside one item: what a candidate URL is built from. */
export interface ArchiveFile {
  name: string;
  size: number | null;
  format: string;
  /**
   * The digests archive.org publishes for this file, lowered and normalised, or ""
   * when it publishes none.
   *
   * These are the digests of the **stored bytes** — the same bytes a download
   * returns — which is what makes them usable as verification rather than as a
   * hint. `/metadata/{identifier}` reports them for most data files; derivatives
   * like `.xml` and `.sqlite` usually have none.
   */
  sha1: string;
  md5: string;
  crc32: string;
}

/** One item that might hold the file. */
export interface ArchiveItem {
  identifier: string;
  title: string;
}

/** A candidate: a URL, the name the catalogue expects at it, and its published digests. */
export interface Candidate {
  url: string;
  name: string;
  identifier: string;
  /** The file's declared size, or null when archive.org did not report one. */
  size: number | null;
  sha1: string;
  md5: string;
  crc32: string;
  /**
   * For an archive offered as a wrapper: it is `member` of the ZIP at `zip`, read by HTTP range
   * (`sources/ranged-zip.ts`), because archive.org's extractor will not serve it. `url` then only names it.
   */
  inZip?: { zip: string; member: string };
  /**
   * The file itself, the member `member` (its exact stored name) of the remote ZIP at `zip`, which the
   * host takes out alone in a job (ether#1618, `BlobStore.fetch` with `member`). `url` then only names it.
   */
  zipMember?: { zip: string; member: string };
}

export class ArchiveOrgError extends Error {
  /**
   * Whether the same request had a fair chance of succeeding a moment later.
   *
   * Carried on the error rather than inferred from the message, so a caller that decides
   * to retry is reading a fact about the failure instead of matching a string.
   */
  readonly transient: boolean;

  constructor(message: string, transient = false) {
    super(message);
    this.name = "ArchiveOrgError";
    this.transient = transient;
  }
}

/**
 * Tokens for a search query: the title with its qualifiers removed.
 *
 * Region and revision tokens must not reach the query. Measured against live
 * archive.org, `title:(Clay Fighter USA)` returns **0** results where
 * `title:(Clay Fighter)` returns 4 — the item is titled "Clay Fighter (U) [h2C]", and
 * "USA" appears nowhere in it. Since the match is settled by digest anyway, the
 * query only has to *find* candidates, and a narrower query that finds nothing is
 * strictly worse than a broad one whose hits are checked.
 *
 * `bareTitle` is the existing parser for exactly this (it already strips `(World)`,
 * `(Rev 1)` and a trailing hash tag), so there is no second implementation to keep
 * in step with it.
 */
export function searchTokens(title: string): string[] {
  // `bareTitle` strips `(World)` and a trailing hash tag; it leaves square-bracket
  // groups like `[Rev 1]` and `[h2C]`, and leaves the parentheses when a title is
  // *nothing but* a qualifier. Both are removed here, then punctuation is collapsed.
  const bare = bareTitle(title)
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ");
  return bare
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token !== "");
}

/**
 * The advancedsearch query for a title.
 *
 * Quoted as one `title:(…)` clause so Lucene treats the tokens as a phrase-ish
 * group, which is what the measured recall figures were taken with.
 */
export function gameQuery(title: string): string {
  const tokens = searchTokens(title);
  if (tokens.length === 0) throw new ArchiveOrgError(`no searchable tokens in ${JSON.stringify(title)}`);
  return `mediatype:software AND title:(${tokens.join(" ")}) AND -format:(7z OR zip OR rar)`;
}

/** The narrower query the optical pass runs first. */
export function opticalQuery(title: string): string {
  const tokens = searchTokens(title);
  if (tokens.length === 0) throw new ArchiveOrgError(`no searchable tokens in ${JSON.stringify(title)}`);
  return `${gameQuery(title)} AND format:(${OPTICAL_FORMATS.join(" OR ")})`;
}

/** The query for archives that might contain the file, rather than the file itself. */
export function wrappedQuery(title: string): string {
  const tokens = searchTokens(title);
  if (tokens.length === 0) throw new ArchiveOrgError(`no searchable tokens in ${JSON.stringify(title)}`);
  return `mediatype:software AND title:(${tokens.join(" ")}) AND format:(zip)`;
}

/**
 * Sibling platform names, so a set for one platform is not confused with another's.
 *
 * This is not a nicety: `title:("Game Boy")` matches the *Game Boy Advance* set, which
 * offers 3,555 `.zip` files where the Game Boy sets offer 4. A set query without the
 * exclusion therefore "succeeds" while describing the wrong platform entirely, which is
 * worse than returning nothing. The repo measured the same effect for direct downloads
 * (`docs/archive-search.md` §9) and the Python provider carries the same list.
 */
export function siblingNames(label: string): string[] {
  const lower = label.toLowerCase();
  // Word boundaries matter: "GeNESis" contains "nes", so a plain substring test sent
  // the Mega Drive query looking for Famicom siblings.
  const has = (word: string): boolean => new RegExp(`\\b${word}\\b`).test(lower);

  const named = ((): string[] => {
    if (lower.includes("game boy advance") || has("gba")) return [];
    // Before the Game Boy rule, which would exclude this platform's own name.
    if (lower.includes("game boy color") || has("gbc")) return ["Game Boy Advance", "GBA"];
    if (lower.includes("game boy")) return ["Game Boy Advance", "Game Boy Color", "Super Game Boy", "GBA", "GBC"];
    if (lower.includes("mega drive") || lower.includes("genesis")) {
      return ["Master System", "Game Gear", "32X", "Sega CD", "Mega-CD"];
    }
    if (lower.includes("super nintendo") || has("snes")) return ["Super Famicom", "Satellaview", "Sufami"];
    // Before the Nintendo 64 rule, which would exclude this platform's own name.
    if (lower.includes("64dd")) return [];
    if (lower.includes("nintendo 64") || has("n64")) return ["64DD"];
    if (lower.includes("entertainment system") || has("nes")) return ["Famicom", "Famicom Disk"];
    return [];
  })();
  const out = [...named];
  for (const longer of [...longerLabels(label), ...(UNLISTED_SIBLINGS[lower] ?? [])]) {
    if (!out.some((name) => name.toLowerCase() === longer.toLowerCase())) out.push(longer);
  }
  return out;
}

/**
 * Platforms with no slug here whose names extend a slug's own label. `title:("Microsoft Xbox")` answers
 * Xbox 360 sets just as `title:("PlayStation")` answers PlayStation Vita ones.
 */
const UNLISTED_SIBLINGS: Readonly<Record<string, readonly string[]>> = {
  playstation: ["PlayStation Vita", "PS Vita"],
  "microsoft xbox": ["Xbox 360", "Xbox One", "Xbox Series"],
  famicom: ["Super Famicom"],
};

/**
 * Every other platform label that starts with this one and goes on: "PlayStation 2" for
 * "PlayStation", "Wii U" for "Wii", "WonderSwan Color" for "WonderSwan".
 *
 * Measured 2026-11-21: the PlayStation search answered 100 rows of which about 60 were
 * PlayStation 2, 3, Portable or Vita sets, so the PS1 index read twelve PS3 Redump parts and the
 * PS1 sets they displaced were never read. A qualifier in brackets is dropped ("Super Famicom
 * (MSU1)" excludes "Super Famicom"), and a label that names the same machine twice ("Magnavox
 * Odyssey 2 / Videopac") is skipped, since excluding it would exclude the platform itself.
 */
function longerLabels(label: string): string[] {
  const own = label.toLowerCase().trim();
  if (own.length === 0) return [];
  // Only words *after* the name make another machine: "PlayStation 2", "Wii U". Words before it
  // are a maker ("Microsoft Xbox" is the Xbox), so a prefix is not a sibling.
  const pattern = new RegExp(`^${own.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+\\S`);
  const out: string[] = [];
  for (const { label: other } of PINNED_PLATFORMS) {
    const parts = other.split(" / ").map((part) => part.trim().toLowerCase());
    if (parts.includes(own)) continue;
    const bare = other.replace(/\s*\([^)]*\)/g, "").trim();
    if (bare.toLowerCase() === own || !pattern.test(bare.toLowerCase())) continue;
    if (!out.includes(bare)) out.push(bare);
  }
  return out;
}

/**
 * The query that finds the *sets* describing a platform.
 *
 * A set's indexed title is the set name, so this is the only way to reach one. `sources`
 * narrows to the two authorities whose per-game structure we can index.
 */
// @full-only
export function setQuery(label: string): string {
  const exclusions = siblingNames(label)
    .map((sibling) => ` AND -title:("${sibling}")`)
    .join("");
  const titles = [label, ...(SET_TITLES[label.toLowerCase()] ?? [])].map((title) => `"${title}"`).join(" OR ");
  // A named set is asked for by identifier alone: it was measured, and neither its title nor its
  // mediatype need say what it is (the complete Videopac pack is filed as `data`;
  // `NES/FDS TOSEC Collection` names no platform as the label does).
  const named = (SET_IDENTIFIERS[label.toLowerCase()] ?? []).map((identifier) => ` OR identifier:(${identifier})`).join("");
  const packs = packLabels().has(label.toLowerCase()) ? ` OR ${PACK_AUTHORITY}` : "";
  return `(mediatype:software AND (${SET_AUTHORITIES}${packs}) AND title:(${titles})${exclusions})${named}`;
}
// @end-full
// @marketplace export function setQuery(label) {
// @marketplace   // Only the machine is named: what its largest items hold is what the index reads.
// @marketplace   const names = [...label.replace(/\s*\([^)]*\)/g, "").split(" / "), ...(SET_TITLES[label.toLowerCase()] ?? []), ...(MACHINE_TITLES[label.toLowerCase()] ?? [])];
// @marketplace   const exclusions = siblingNames(label).map((sibling) => ` AND -title:("${sibling}")`).join("");
// @marketplace   return `mediatype:software AND title:(${[...new Set(names)].map((name) => `"${name}"`).join(" OR ")})${exclusions}`;
// @marketplace }

/**
 * Who uploads sets the index can read: one file per game, named as a DAT names it.
 *
 * No-Intro's own uploads are titled `[No-Intro] …` or identified `No-Intro_…`/`nointro…`, and the
 * Central Arquivista series (identifiers naming `Arquivista`) carries No-Intro
 * names under titles like `Game Boy - Color`. Measured 2026-11-23: without the last two, Game Boy
 * Color, Odyssey², Supervision, Mega Duck and PC-88 found none of the per-file sets IA holds. A set
 * whose names are not the catalogue's costs a read and matches nothing; the lookup is by name.
 */
// @full-only
const SET_AUTHORITIES =
  "title:(No-Intro) OR title:(nointro) OR identifier:(nointro*) OR identifier:(No-Intro*) OR identifier:(*Arquivista*) " +
  "OR collection:(softwarecapsules_consoles) OR collection:(redump)";
// @end-full

/**
 * TOSEC's uploads, asked for only on a platform whose games archive.org holds as one TOSEC zip per
 * machine (`PACK_PLATFORMS`, ADR-0041). Every pack measured is titled `TOSEC: <machine> (2012-04-23)`
 * or `TOSEC (2016-11-11) - <machine>`. Kept off every other platform: a TOSEC pack is read member by
 * member only there, and elsewhere it would be one more set to read that matches nothing.
 */
// @full-only
const PACK_AUTHORITY = "title:(TOSEC)";
// @end-full

// @full-only
let packLabelSet: ReadonlySet<string> | null = null;
// @end-full

/** The lower-cased labels of the pack platforms. */
// @full-only
function packLabels(): ReadonlySet<string> {
  packLabelSet ??= new Set(PINNED_PLATFORMS.filter((platform) => PACK_PLATFORMS.has(platform.slug)).map((platform) => platform.label.toLowerCase()));
  return packLabelSet;
}
// @end-full

/**
 * Other titles a platform's sets are filed under, keyed by the lower-cased label. The label is
 * phrased as one string, and IA's set titles spell some machines another way (measured 2026-11-23).
 */
const SET_TITLES: Readonly<Record<string, readonly string[]>> = {
  // The TOSEC packs' own spellings (ADR-0041): `Commodore C128`, `Videoton TV-Computer`,
  // `Enterprise 64 and 128`. A phrase does not match across the `C` or the `and`.
  "commodore 128": ["Commodore C128"],
  "videoton tvc": ["TV-Computer"],
  "enterprise 64/128": ["Enterprise 64 and 128"],
  "magnavox odyssey 2 / videopac": ["Odyssey2", "Odyssey 2"],
  "neo geo pocket": ["Neo-Geo Pocket", "NeoGeo Pocket"],
  "neo geo pocket color": ["Neo-Geo Pocket Color", "NeoGeo Pocket Color", "NeoGeo Pocket"],
  "commodore 16": ["Plus-4", "Plus 4"],
  "pc-8000 / pc-8800": ["PC-88", "PC 88", "PC-8801"],
  "atari 8-bit computer": ["Atari 8-bit", "8-bit Family"],
  "atari st / ste / tt": ["Atari ST"],
  "nintendo 64dd": ["64DD", "64 DD", "Nintendo 64 DD"],
  "game & watch": ["Game and Watch"],
};

/**
 * Per-file sets that carry no authority's name, by label: asked for by identifier beside the
 * authorities. Only where measured: the 64DD games are on archive.org one zip each, under No-Intro
 * names, in items titled `Nintendo 64DD romset` and `64DD (Betas, Protos and Demos)` (2026-11-23),
 * while No-Intro's own 64DD item is one 358 MB zip the index cannot read inside.
 */
// @full-only
const SET_IDENTIFIERS: Readonly<Record<string, readonly string[]>> = {
  "nintendo 64dd": ["nintendo-64-dd-romset", "64dd-betas-protos-and-demos"],
  // The .mgw files of libretro's Handheld Electronic Game DAT, one zip each, the zip named with the
  // maker added (`Banana (VTech, Time & Fun).zip` for `Banana (Time _ Fun).mgw`): found by its
  // loose key, the .mgw inside checked by SHA-1 (measured 2026-11-26).
  "game & watch": ["game-and-watch-mgw"],
  // Sets whose untrusted members serve only on the catalogue's checksum (ADR-0049's first rule),
  // measured 2026-12-18. The complete Odyssey 2 / Videopac pack holds the 28 Videopac+ games, one zip
  // each (16 of 17 sampled held No-Intro's CRC-32). TOSEC's NES pack (13,003 zips) and Myrient's Mega
  // Drive upload (TOSEC's 7,307 zips beside No-Intro's) hold the TOSEC translations, hacks and bad
  // dumps the catalogue lists. That pack's names reach 17 of the 32 G7400 games; two Videopac+ sets
  // hold all 32 on No-Intro's CRC-32 (every member checked, 2026-12-19) under names the lookup finds:
  // an upload of No-Intro's per-game zips in one zip, and TOSEC's pack, titled `Videopac+`.
  "videopac g7400": [
    "philips-videopac_202103",
    "Philips_Videopac_Plus_TOSEC_2012_04_23",
    "magnavox-odyssey-2-philips-odyssey-2philips-videopac-g7000videopac-plus-g7400-games-complete",
  ],
  // Of about 800 Videopac and Odyssey 2 items read (2026-12-19), only these two publish the SHA-1 of a
  // cart MAME's Videopac list alone holds, each a loose file: `vp_48.bin` (Backgammon) and Amok.
  // `nongoodvpac-finale` holds 16 more as loose files of one ZIP, by CRC-32 (`PACK_SETS`, ADR-0100).
  videopac: ["vp_48", "gamelist_20200803", "nongoodvpac-finale"],
  "nintendo entertainment system": ["NESFDSTosec"],
  "mega drive / genesis": ["sega-mega-drive-genesis-no-intro_202603"],
};
// @end-full
// @marketplace /** Shorter names people title a machine's items with. */
// @marketplace const MACHINE_TITLES: Readonly<Record<string, readonly string[]>> = { "nintendo ds": ["NDS", "DSi", "DS"], "nintendo 3ds": ["3DS", "N3DS"] };

/**
 * The search that finds whole-system fullsets.
 *
 * This is the "index of collections": rather than asking archive.org to find one game by
 * name, ask it for the No-Intro or Redump packs for a whole console, then read each pack's
 * file list. One search plus one `/metadata` per set buys the location of every game on
 * that platform, which is why a title that search cannot find by name is still reachable.
 */
export function setUrl(label: string, rows = 10): string {
  // @full-only
  return searchUrl(setQuery(label), rows);
  // @end-full
  // @marketplace // The largest first: a whole machine's games are, and one game is not.
  // @marketplace return searchUrl(setQuery(label), rows, "item_size desc");
}

/** The most rows one search asks for. */
// @full-only
const SEARCH_MOST = 200;
// @end-full
// @marketplace const SEARCH_MOST = 500;

/**
 * A search URL for one query.
 *
 * Built with `Query` rather than `URLSearchParams`: the latter is a host API and the guest has
 * none, so this would throw `ReferenceError` on the only runtime it ships to. Note `fl[]` — the
 * brackets are significant to archive.org, so the key is appended verbatim rather than through
 * anything that might re-encode it.
 */
export function searchUrl(query: string, rows: number, sort = ""): string {
  const params = new Query();
  params.set("q", query);
  for (const field of ["identifier", "title", "format", "size", "publicdate", "addeddate", "files_count"]) {
    params.append("fl[]", field);
  }
  params.set("rows", String(Math.max(1, Math.min(rows, SEARCH_MOST))));
  if (sort !== "") params.append("sort[]", sort);
  params.set("page", "1");
  params.set("output", "json");
  return `${SEARCH_URL}?${params.toString()}`;
}

interface SearchDoc {
  identifier?: unknown;
  title?: unknown;
  publicdate?: unknown;
  files_count?: unknown;
}

/** An item plus the dates the index needs to prefer the newest build. */
export interface DatedItem extends ArchiveItem {
  /** `publicdate` as archive.org reports it, or "" when the row omits it. */
  publicDate: string;
  /** `files_count`: how many files the item holds, or null when the row omits it. */
  filesCount: number | null;
}

/**
 * Items from an advancedsearch response, keeping each one's publication date.
 *
 * Separate from `parseSearch` rather than widening it, because a caller that only wants
 * identifiers should not have to carry a field it never reads.
 */
export function parseSearchDetailed(body: unknown): DatedItem[] {
  const response = body as { response?: { docs?: unknown } } | null;
  const docs = response?.response?.docs;
  if (!Array.isArray(docs)) return [];
  const items: DatedItem[] = [];
  for (const doc of docs as SearchDoc[]) {
    const identifier = typeof doc.identifier === "string" ? doc.identifier.trim() : "";
    if (!identifier) continue;
    items.push({
      identifier,
      title: typeof doc.title === "string" ? doc.title.trim() : "",
      publicDate: typeof doc.publicdate === "string" ? doc.publicdate.trim() : "",
      filesCount: typeof doc.files_count === "number" && Number.isFinite(doc.files_count) ? doc.files_count : null,
    });
  }
  return items;
}

/**
 * Items from an advancedsearch response.
 *
 * A row without an identifier is useless and dropped; a row without a title is kept,
 * because `fl[]` truncation is a known behaviour and losing the item would lose the
 * only copy of a real file.
 */
export function parseSearch(body: unknown): ArchiveItem[] {
  const response = body as { response?: { docs?: unknown } } | null;
  const docs = response?.response?.docs;
  if (!Array.isArray(docs)) return [];
  const items: ArchiveItem[] = [];
  for (const doc of docs as SearchDoc[]) {
    const identifier = typeof doc.identifier === "string" ? doc.identifier.trim() : "";
    if (!identifier) continue;
    items.push({ identifier, title: typeof doc.title === "string" ? doc.title.trim() : "" });
  }
  return items;
}

/** An item's files, from the metadata endpoint. */
export function parseMetadata(body: unknown): ArchiveFile[] {
  const response = body as { files?: unknown } | null;
  if (!Array.isArray(response?.files)) return [];
  const files: ArchiveFile[] = [];
  for (const raw of response.files as Array<Record<string, unknown>>) {
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!name) continue;
    const size = typeof raw.size === "string" ? Number.parseInt(raw.size, 10) : raw.size;
    files.push({
      name,
      size: typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : null,
      format: typeof raw.format === "string" ? raw.format : "",
      sha1: hex(raw.sha1, 40),
      md5: hex(raw.md5, 32),
      crc32: hex(raw.crc32, 8),
    });
  }
  return files;
}

/**
 * A digest exactly as wide as it must be, lowered, or "".
 *
 * Width and hex-only are both checked because archive.org reports these as opaque
 * strings: a truncated or `UNKNOWN` value must become "absent", not a digest that
 * silently fails every comparison.
 */
function hex(value: unknown, width: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().toLowerCase();
  return cleaned.length === width && /^[0-9a-f]+$/.test(cleaned) ? cleaned : "";
}

/** The download URL for one file of one item, path-escaped per segment. */
export function downloadUrl(identifier: string, name: string): string {
  const escape = (segment: string): string => encodeURIComponent(segment).replace(/%2F/g, "/");
  return `${DOWNLOAD_URL}/${escape(identifier)}/${escape(name)}`;
}

/** Whether a name is a direct (unwrapped) ROM rather than an archive. */
export function servable(name: string): boolean {
  return !/\.(7z|zip|rar|gz|tar)$/i.test(name);
}

/**
 * Whether a name is a wrapper `archive.open` can read.
 *
 * ZIP only until Ether v0.3.12, which added 7z and RAR (#502) — detection is by signature, so the
 * extension is only a filter on what to bother fetching. Measured before the change: 4,037 of the
 * files the r-Roms sets list (7%) were 7z or RAR and therefore indexed-but-unreadable, which is
 * the difference between "we cover this platform" and "we cover most of it".
 *
 * Multi-volume RAR is still refused by the host rather than half-listed, so a `.part1.rar` fails
 * loudly instead of contributing a partial set.
 */
export function inspectable(name: string): boolean {
  return wrapped(name);
}

/** Whether a name is an archive at all. */
export function wrapped(name: string): boolean {
  return /\.(7z|zip|rar)$/i.test(name);
}

/**
 * Candidate discovery over archive.org.
 *
 * The two calls are separate because a search row does not list an item's files, and
 * guessing a filename from a title is how a wrong file gets served. Both are small
 * JSON documents, so this fits comfortably in a viewer-path budget — what does not fit
 * is downloading the file, which is why verification decides what happens next.
 */
export class ArchiveOrgProvider {
  /**
   * The provider key, matching the Python build's spelling so operator settings and logs
   * mean the same thing in both.
   */
  readonly key = "archive_org";
  readonly label = "Internet Archive";

  private readonly host: Host;
  private readonly rows: number;

  constructor(host: Host, options: { rows?: number } = {}) {
    this.host = host;
    this.rows = options.rows ?? 10;
  }

  /**
   * A JSON document, retried once when the refusal looked temporary.
   *
   * `advancedsearch.php` answers `404` while archive.org is busy and serves the identical
   * query a moment later — measured on the Super Nintendo set query, which 404ed once and
   * then returned 200 on three consecutive attempts. Without the retry a single busy
   * second reports a platform as unindexable for a reason unrelated to the platform.
   *
   * A `404` on a `/metadata` path is not retried: the item is gone, so a second attempt
   * only spends the budget again to learn the same thing.
   *
   * The retry is immediate because the guest has no timer to wait on. That is weaker than
   * a backoff, but it still covers the busy-but-alive case this exists for.
   */
  private async json(url: string, options: { retryTransient?: boolean } = {}): Promise<unknown> {
    const attempts = options.retryTransient === true ? 2 : 1;
    const search = url.startsWith(SEARCH_URL);
    let last: unknown = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await this.fetchJson(url, search);
      } catch (caught) {
        last = caught;
        if (!(caught instanceof ArchiveOrgError) || !caught.transient) throw caught;
      }
    }
    throw last;
  }

  private async fetchJson(url: string, search: boolean): Promise<unknown> {
    // The operator's account, when there is one, signs the request (keys and cookies). It is
    // resolved per request rather than in the constructor because it lives in settings, and a
    // provider is built per request. `withArchiveAccount` only ever signs an archive.org URL, so
    // a credential cannot end up on a request to anywhere else, and a 401/403 while signed in is
    // retried once after a fresh sign-in and then without the account.
    const response = await withArchiveAccount(
      this.host,
      url,
      async (auth) =>
        await this.host.http.fetch({
          method: "GET",
          url,
          headers: { Accept: "application/json", ...auth },
        }),
      (answer) => (answer.status === 401 || answer.status === 403 ? answer.status : null),
    );
    if (response.status >= 400) {
      // 403/429 are archive.org asking to slow down and 5xx is it failing to answer at all.
      // On the search endpoint `404` belongs in the same group: it is how a busy
      // `advancedsearch.php` declines, not a statement that the query is invalid.
      const busy =
        response.status === 403 ||
        response.status === 429 ||
        response.status >= 500 ||
        (search && response.status === 404);
      throw new ArchiveOrgError(`${url} answered ${response.status}`, busy);
    }
    const text = response.bodyBase64 ? utf8Decode(decode(response.bodyBase64)) : response.body;
    try {
      return JSON.parse(text);
    } catch {
      throw new ArchiveOrgError(`${url} did not return JSON`);
    }
  }

  /** Items whose titles match, optical-first when the platform is a disc one. */
  async search(title: string, options: { optical?: boolean } = {}): Promise<ArchiveItem[]> {
    if (!options.optical) return parseSearch(await this.json(searchUrl(gameQuery(title), this.rows), { retryTransient: true }));

    // Two passes, interleaved so the preferred formats lead without starving the
    // general hits that the first pass missed.
    const [strong, broad] = await Promise.all([
      this.json(searchUrl(opticalQuery(title), this.rows), { retryTransient: true }).catch(() => null),
      this.json(searchUrl(gameQuery(title), this.rows), { retryTransient: true }).catch(() => null),
    ]);
    const merged: ArchiveItem[] = [];
    const seen = new Set<string>();
    for (const item of [...parseSearch(strong), ...parseSearch(broad)]) {
      if (seen.has(item.identifier)) continue;
      seen.add(item.identifier);
      merged.push(item);
    }
    return merged;
  }

  /** An item's files. */
  async files(identifier: string): Promise<ArchiveFile[]> {
    const cached = await this.readFilesCache(identifier);
    if (cached) return cached;
    const body = await this.json(`${METADATA_URL}/${encodeURIComponent(identifier)}`);
    const parsed = parseMetadata(body);
    // Whether only signed-in users may download it, remembered for the resolver
    // (`sources/restricted.ts`): the same read, so the flag is built with the set index.
    await noteRestriction(this.host.kv, identifier, isRestrictedMetadata(body));
    await this.writeFilesCache(identifier, parsed);
    return parsed;
  }

  /**
   * Several items' files, answered for each identifier: its files, or the error reading it.
   *
   * **At once** (`http.fetchMany`, ether#703). A search answers up to ten
   * items and each `/metadata` read was 175–700 ms one after another (measured: about 30 reads in
   * 13.6 s); in batches of {@link METADATA_BATCH}, archive.org's per-origin limit in Ether, they wait
   * together. Cached lists are answered first. An item the batch could not read as an ordinary success
   * (a refusal, a busy answer, a transport error, a batch over Ether's size cap) goes through
   * {@link files} on its own, which signs in again and retries as it always did.
   */
  async filesMany(identifiers: readonly string[]): Promise<Map<string, ArchiveFile[] | Error>> {
    const out = new Map<string, ArchiveFile[] | Error>();
    const missing: string[] = [];
    for (const identifier of identifiers) {
      if (out.has(identifier) || missing.includes(identifier)) continue;
      const cached = await this.readFilesCache(identifier);
      if (cached) out.set(identifier, cached);
      else missing.push(identifier);
    }
    const one = async (identifier: string): Promise<void> => {
      try {
        out.set(identifier, await this.files(identifier));
      } catch (caught) {
        out.set(identifier, caught instanceof Error ? caught : new Error(String(caught)));
      }
    };
    if (missing.length < 2) {
      for (const identifier of missing) await one(identifier);
      return out;
    }
    for (let at = 0; at < missing.length; at += METADATA_BATCH) {
      const batch = missing.slice(at, at + METADATA_BATCH);
      const urls = batch.map((identifier) => `${METADATA_URL}/${encodeURIComponent(identifier)}`);
      const auth = await archiveAuthHeaders(this.host, urls[0]!).catch(() => ({}));
      let answers: FetchManyAnswer[] | null = null;
      try {
        answers = await this.host.http.fetchMany(
          urls.map((url) => ({ method: "GET", url, headers: { Accept: "application/json", ...auth } })),
          { concurrency: batch.length },
        );
      } catch {
        answers = null; // the batch as a whole was refused (its size cap): each one alone
      }
      for (let index = 0; index < batch.length; index += 1) {
        const identifier = batch[index]!;
        const answer = answers?.[index];
        if (answer === undefined || "error" in answer || answer.status === 401 || answer.status === 403 || answer.status === 429 || answer.status >= 500) {
          await one(identifier);
          continue;
        }
        if (answer.status >= 400) {
          out.set(identifier, new ArchiveOrgError(`${urls[index]} answered ${answer.status}`, false));
          continue;
        }
        try {
          const text = answer.bodyBase64 ? utf8Decode(decode(answer.bodyBase64)) : answer.body;
          const body = JSON.parse(text) as unknown;
          const parsed = parseMetadata(body);
          await noteRestriction(this.host.kv, identifier, isRestrictedMetadata(body));
          await this.writeFilesCache(identifier, parsed);
          out.set(identifier, parsed);
        } catch {
          await one(identifier);
        }
      }
    }
    return out;
  }

  /**
   * {@link filesMany} a batch at a time, starting no batch once `deadlineAt` has passed: the same
   * guard the item-by-item loops had, now per batch of {@link METADATA_BATCH}.
   */
  private async filesUntil(identifiers: readonly string[], deadlineAt?: number): Promise<Map<string, ArchiveFile[] | Error>> {
    const out = new Map<string, ArchiveFile[] | Error>();
    for (let at = 0; at < identifiers.length; at += METADATA_BATCH) {
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) break;
      for (const [identifier, files] of await this.filesMany(identifiers.slice(at, at + METADATA_BATCH))) out.set(identifier, files);
    }
    return out;
  }

  /**
   * A cached file list, when there is one.
   *
   * `/metadata/{id}` returns the whole item — measured at **523 KB for 1,905 files** — and an item's
   * file list is effectively immutable between publications, so asking twice in a day is wasted.
   * The cache keeps the four fields matching needs, in the blob store under a fixed set of KV keys
   * (`files-cache.ts` says why it is not one KV key per item any more).
   *
   * A hit is filled back out to a full `ArchiveFile` (`format` and `md5` empty), so a cached answer
   * has the same shape as a fresh one.
   */
  private async readFilesCache(identifier: string): Promise<ArchiveFile[] | null> {
    const cached = await new FilesCache(this.host).get(identifier);
    if (cached === null) return null;
    return cached.map((file): ArchiveFile => ({ ...file, format: "", md5: "" }));
  }

  private async writeFilesCache(identifier: string, files: readonly ArchiveFile[]): Promise<void> {
    await new FilesCache(this.host).put(identifier, files);
  }

  /**
   * A file that **is** the catalogued one, found by digest rather than by name.
   *
   * This exists because names do not agree. A MAME softlist calls a file
   * `choume_no_tama.bin` and an archive.org item calls the same bytes
   * `Choume no Tama (Japan).gb`; matching on the name finds nothing, which is what a
   * live sample showed immediately. A digest match has no such problem — it is
   * decisive on its own, and it is the difference between tier 1 working on obscure
   * titles or only on the ones whose naming happens to coincide.
   *
   * A name match is preferred among digest matches, because Ether derives the
   * Content-Disposition from the source and a client that saves under a different
   * name than the catalogue lists may decide it never downloaded the file.
   */
  async verified(
    title: string,
    expected: { sha1: string; crc32: string; size: number | null; alt?: readonly string[] },
    options: { optical?: boolean; wanted?: string; deadlineAt?: number } = {},
  ): Promise<Candidate | null> {
    const wanted = options.wanted ? baseOf(options.wanted).toLowerCase() : "";
    const matches: Candidate[] = [];

    const items = await this.search(title, options);
    // See `wrappers`: a metadata read is up to 700 ms and this route has five seconds.
    const read = await this.filesUntil(items.map((item) => item.identifier), options.deadlineAt);
    for (const item of items) {
      const files = read.get(item.identifier);
      if (files === undefined || files instanceof Error) continue; // unread, or unreachable
      for (const file of files) {
        if (!servable(file.name)) continue;
        if (!file.sha1 && !file.crc32) continue;
        if (!digestMatches(expected, file)) continue;
        matches.push({
          url: downloadUrl(item.identifier, file.name),
          name: baseOf(file.name),
          identifier: item.identifier,
          size: file.size,
          sha1: file.sha1,
          md5: file.md5,
          crc32: file.crc32,
        });
      }
    }

    if (matches.length === 0) return null;
    // Prefer the one whose name agrees with the catalogue; otherwise take the first,
    // because the bytes are provably right even if the label is not.
    return matches.find((candidate) => candidate.name.toLowerCase() === wanted) ?? matches[0]!;
  }

  /**
   * The sets describing a platform, with each one's file list.
   *
   * Used to build the collection index. It costs one search plus one `/metadata` per
   * set and downloads nothing, which is why the index can be built at ingest rather
   * than paid for on a playback request.
   */
  async sets(
    label: string,
    options: { rows?: number } = {},
  ): Promise<Array<{ identifier: string; files: ArchiveFile[]; publicDate: string }>> {
    const body = await this.json(setUrl(label, options.rows ?? 10), { retryTransient: true });
    const out: Array<{ identifier: string; files: ArchiveFile[]; publicDate: string }> = [];
    const items = parseSearchDetailed(body);
    const read = await this.filesUntil(items.map((item) => item.identifier));
    for (const item of items) {
      const files = read.get(item.identifier);
      if (files === undefined || files instanceof Error) continue; // one unreachable set does not stop the others
      out.push({ identifier: item.identifier, files, publicDate: item.publicDate });
    }
    return out;
  }

  /**
   * The sets describing a platform, without their file lists: the search alone.
   *
   * The resumable index build (`set-index-build.ts`) records this list once and then reads the
   * sets a few per call, so a call never has to finish a hundred `/metadata` reads.
   */
  async setIds(
    label: string,
    options: { rows?: number } = {},
  ): Promise<Array<{ identifier: string; publicDate: string; filesCount: number | null }>> {
    const body = await this.json(setUrl(label, options.rows ?? 10), { retryTransient: true });
    return parseSearchDetailed(body).map((item) => ({ identifier: item.identifier, publicDate: item.publicDate, filesCount: item.filesCount }));
  }

  /**
   * How many files each named item holds, in one search: `identifier:("a" OR "b" …)`.
   *
   * For the sets a curated list names, which arrive without a search row. The resumable index build
   * reads the biggest sets first (`set-index-build.ts`), so it needs the count before the read.
   */
  async fileCounts(identifiers: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (identifiers.length === 0) return out;
    const quoted = identifiers.map((id) => `"${id.replace(/["\\]/g, "")}"`).join(" OR ");
    const body = await this.json(searchUrl(`identifier:(${quoted})`, identifiers.length), { retryTransient: true });
    for (const item of parseSearchDetailed(body)) {
      if (item.filesCount !== null) out.set(item.identifier, item.filesCount);
    }
    return out;
  }

  /**
   * The members of one zip of an item, from archive.org's listing of it (`packs.ts`, ADR-0041):
   * `/download/<id>/<zip>/`, which redirects to the storage server's `view_archive.php`. Signed for
   * an item only signed-in users may download; Ether keeps the account on that redirect (#688).
   * Throws on a refusal or a failed read.
   */
  async members(identifier: string, archive: string, { checksums = true } = {}): Promise<PackMember[]> {
    const url = `${downloadUrl(identifier, archive)}/`;
    let response: Awaited<ReturnType<Host["http"]["fetch"]>>;
    try {
      response = await withArchiveAccount(
        this.host,
        url,
        async (auth) =>
          await this.host.http.fetch({ method: "GET", url, headers: { Accept: "text/html", ...auth }, timeoutMs: PACK_LISTING_MS }),
        (answer) => (answer.status === 401 || answer.status === 403 ? answer.status : null),
      );
    } catch (error) {
      // **A listing too large to fetch** (over `http.fetch`'s 10 MiB, or slower than the listing's
      // time): the ZIP's own directory names the same members, read by range (`rangedZipFiles`).
      try {
        return await rangedZipFiles(this.host, downloadUrl(identifier, archive));
      } catch {
        throw error;
      }
    }
    if (response.status >= 400) throw new ArchiveOrgError(`${url} answered ${response.status}`, response.status === 429 || response.status >= 500);
    const listed = parseArchiveListing(response.bodyBase64 ? utf8Decode(decode(response.bodyBase64)) : response.body);
    // **A pack of loose files is listed from its ZIP's directory** (ADR-0100): such a member is a copy
    // only by its CRC-32, which the listing does not give. One ranged read of the directory more; a pack
    // of per-game archives, every other pack measured, is not read again. Unread, the listing stands.
    if (!checksums || !listed.some((member) => looseMember(member.name))) return listed;
    try {
      return await rangedZipFiles(this.host, downloadUrl(identifier, archive));
    } catch {
      return listed;
    }
  }

  /**
   * The members of one ZIP of an item from its own directory, read by range (`rangedZipFiles`), signed
   * where the item needs the account: a DAT ZIP of a multi-system item (`DAT_PACKS`, ADR-0108), whose
   * loose members are copies only by the CRC-32 archive.org's listing does not give.
   */
  async directory(identifier: string, archive: string): Promise<PackMember[]> {
    return await rangedZipFiles(this.host, downloadUrl(identifier, archive));
  }

  /** {@link directory} of several ZIPs of one item, read together; null for one that could not be read. */
  async directories(identifier: string, archives: readonly string[]): Promise<Array<PackMember[] | null>> {
    return await rangedZipsFiles(this.host, archives.map((archive) => downloadUrl(identifier, archive)));
  }

  /**
   * Archives that might *contain* the catalogued file.
   *
   * The main search excludes wrappers, which was a measured win for direct downloads
   * and is exactly wrong here: one `No-Intro` collection ships one game per `.zip`, and
   * excluding those discards the item holding the bytes we want. This runs the same
   * query with the exclusion inverted.
   *
   * Only `.zip` is offered. `archive.open` reads ZIP and nothing else, so a `.7z` could
   * be served by Ether but not verified by us — and serving unverified bytes is the one
   * thing this plugin does not do.
   */
  async wrappers(
    title: string,
    options: { optical?: boolean; deadlineAt?: number } = {},
  ): Promise<Candidate[]> {
    void options.optical;
    const body = await this.json(searchUrl(wrappedQuery(title), this.rows), { retryTransient: true });
    const out: Candidate[] = [];

    // **One metadata read per search row, and a row can take 700 ms.** Resolve has five seconds, so
    // a deadline is not advisory here: without it a search that returns ten rows spends the whole
    // budget before the first candidate is offered, and the host kills the call with nothing to show.
    // Measured: ~30 reads in 13.6 s against a 5 s deadline. Read in batches where the host can.
    const rows = parseSearch(body);
    const read = await this.filesUntil(rows.map((item) => item.identifier), options.deadlineAt);
    for (const item of rows) {
      const files = read.get(item.identifier);
      if (files === undefined || files instanceof Error) continue;
      for (const file of files) {
        if (!inspectable(file.name)) continue;
        // A wrapper larger than the inline limit cannot be downloaded inside a viewer
        // request, so there is no point offering it.
        if (file.size !== null && file.size > MAX_INSPECT_BYTES) continue;
        out.push({
          url: downloadUrl(item.identifier, file.name),
          name: baseOf(file.name),
          identifier: item.identifier,
          size: file.size,
          sha1: file.sha1,
          md5: file.md5,
          crc32: file.crc32,
        });
      }
    }
    return out;
  }

  /**
   * Candidate URLs for one wanted file name.
   *
   * Used by prefetch, which must download the bytes and therefore needs a player the
   * resolver already agreed to. Tier 1 does not use it — see `verified`.
   */
  async candidates(
    title: string,
    wanted: string,
    options: { optical?: boolean; deadlineAt?: number } = {},
  ): Promise<Candidate[]> {
    const target = baseOf(wanted).toLowerCase();
    const out: Candidate[] = [];
    const items = await this.search(title, options);
    // See `wrappers`: a metadata read is up to 700 ms and this route has five seconds.
    const read = await this.filesUntil(items.map((item) => item.identifier), options.deadlineAt);
    for (const item of items) {
      const files = read.get(item.identifier);
      if (files === undefined || files instanceof Error) continue; // unread, or unreachable
      for (const file of files) {
        if (!servable(file.name)) continue;
        if (baseOf(file.name).toLowerCase() !== target) continue;
        out.push({
          url: downloadUrl(item.identifier, file.name),
          name: baseOf(file.name),
          identifier: item.identifier,
          size: file.size,
          sha1: file.sha1,
          md5: file.md5,
          crc32: file.crc32,
        });
      }
    }
    return out;
  }
}

/**
 * Whether a published file is the catalogued one.
 *
 * SHA-1 when both sides have it, because that is decisive. A CRC32 needs its size to
 * agree: 32 bits collides by accident across a platform, and by design against
 * anyone who wants to. A file with no digest published is never a match — "nothing to
 * compare" is not agreement.
 */
export function digestMatches(
  expected: { sha1: string; crc32: string; size: number | null; alt?: readonly string[] },
  file: { sha1: string; crc32: string; size: number | null },
): boolean {
  // The record's SHA-1 or another trusted source's for the same file (`Expected.alt`).
  const sha1s = acceptedSha1s(expected);
  if (sha1s.length > 0) return sha1s.includes(file.sha1.toLowerCase());

  const crc32 = expected.crc32.trim().toLowerCase();
  if (!crc32) return false;
  if (file.crc32.toLowerCase() !== crc32) return false;
  return expected.size !== null && file.size !== null && expected.size === file.size;
}

/** Base64 decode without depending on the guest having `atob`. */
function decode(text: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let at = 0;
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at] = (buffer >> bits) & 0xff;
      at += 1;
    }
  }
  return out.subarray(0, at);
}
