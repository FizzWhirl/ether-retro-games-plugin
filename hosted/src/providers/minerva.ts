// minerva-archive.org: a Myrient-style mirror whose sets are reachable only as torrents.
//
// ## Why this source cannot look like the others
//
// Every other provider here hands the resolver a **URL** that this plugin fetches and
// hashes. Minerva publishes none: `/rom?id=N` is an HTML detail page, not a file, and the
// same is true of every row on a listing. What it does publish is one magnet per
// **collection** — measured on `/browse/No-Intro/Nintendo - Nintendo 64 (BigEndian)/`,
// 1,193 rows with 1,193 distinct `/rom?id=` values and exactly **one** distinct infohash
// (`dn=Minerva_Myrient`). So the set is the torrent and a row is a member of it.
//
// That means a match here can only be answered as a `release` source with an explicit
// member selector: Ether hands the magnet to the operator's own debrid, which opens the
// torrent, picks `release.file` and streams it. The plugin never holds a byte, which is
// both why this works at all and why it must be opt-in — see `docs/providers.md`.
//
// ## Two shapes this file deliberately does not reuse
//
// 1. **`SetArchive`.** It is archive.org-shaped: `identifier` addresses an *item* and
//    `archiveUrl()` builds `archive.org/download/<identifier>/<name>`. Minerva has no
//    item and no per-file URL, and `intake/resolve.ts`'s `fromIndex` would build a URL
//    that downloads nothing. Shoehorning it in would also corrupt the meaning of the
//    existing index, so this file has its own `MinervaIndex` keyed the same way
//    (per platform, in KV, behind a `v1:` prefix).
// 2. **`parseListing` from `opendirectory`.** That parser reads anchors and builds a
//    download URL from each `href`; here the `href` is a detail page and the magnet is
//    what matters. Only the *size* text is shared, because it is the same `1.40 KB`
//    spelling and a second copy of that regex is a second thing to rot.
//
// ## What a listing actually looks like, and what breaks if you assume otherwise
//
//   <div class="entry" data-name="[BIOS] Nintendo 64 - PIF (Brazil).zip">
//       <a href="/rom?id=2804024" draggable="false">…</a>
//       <span>1.40 KB</span>
//       <a href="javascript:void(0)" onclick="downloadMagnet('magnet:?…&amp;dn=…')" …>
//
// Three measured traps, all guarded below:
//
// - The set URL **must** end in `/`. Without it the host answers a ~208-byte "Redirecting"
//   page, which parses as an empty listing. `cleanSetPath` appends the slash and an empty
//   parse is refused with that cause named rather than cached as "this set is empty".
// - The magnet is HTML-escaped (`&amp;`). Used un-unescaped it is a different URI with a
//   `dn` value of `amp;Minerva_Myrient`, and the tracker parameters are lost.
// - The magnet is a property of the **set**, not the row. Storing it per file would
//   duplicate one string across 1,193 records and invite the belief that it is per-file.

import { RATE_LIMIT_RETRIES, RATE_LIMIT_WAIT_MS, readFileDigests, readFilePage, type FileDigests } from "../sources/minerva-page.ts";
import { spinWait, type FetchManyAnswer, type Host, type HostFetchResponse } from "../host.ts";
import type { PlayableSource } from "../sources/verify.ts";
import type { PlaybackProvider } from "./registry.ts";
import { BlobStore, readCeiling } from "../sources/blob.ts";
import { toBytes, utf8Decode, utf8Encode } from "../sources/bytes.ts";
import { isGone, mayPass } from "../sources/retry-wait.ts";
import { readTorrentFiles } from "../sources/torrent.ts";
import { LIBRARY_KEY } from "../library.ts";
import { nameKey, nameScore, isZip, zipGames } from "./collections.ts";
import { httpParts } from "../qs.ts";
import { parseDat } from "../sources/dat.ts";
import { acceptedSha1s, declaredDigests, declaredFor } from "../sources/declared.ts";
import { confidentMatch, foreignRegions, trustedArchive, trustedMatch } from "../sources/trusted.ts";
import { bySlug } from "../sources/pinned.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
import type { MinervaDigest, MinervaDigestSource } from "../sources/minerva-digests.ts";
import { decodeEntities } from "../sources/reader.ts";

/** A size printed in a listing row (`1.2M`, `34 KiB`, `2048`), or null. Dates and clocks are ignored. */
export function parseListingSize(fragment: string): number | null {
  const text = fragment.replace(/\d{4}-\d{2}-\d{2}/g, " ").replace(/\d{1,2}:\d{2}(?::\d{2})?/g, " ");
  const unit = /(\d+(?:\.\d+)?)\s*([KMGTP])(?:i?B)?\b/i.exec(text);
  const multipliers: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 };
  if (unit !== null) {
    const amount = Number.parseFloat(unit[1] ?? "");
    const multiplier = multipliers[(unit[2] ?? "").toUpperCase()];
    return Number.isFinite(amount) && multiplier !== undefined ? Math.trunc(amount * multiplier) : null;
  }
  const bare = /(?<![\w.])(\d{4,})(?![\w.])/.exec(text);
  return bare === null ? null : Number.parseInt(bare[1] ?? "", 10);
}

/** The provider key, so an operator can find it in `settings.schema.json`. */
export const KEY = "minerva";

export const LABEL = "Minerva archive";

/**
 * Where a set is listed. The `/browse/` prefix is the host's, so it is the default
 * rather than a required field: a descriptor for 213 sets should name sets, not repeat
 * one constant 213 times. An operator running a mirror overrides it.
 */
export const DEFAULT_BASE = "https://minerva-archive.org/browse/";

/**
 * How long a parsed listing or a built index is trusted.
 *
 * A day: a No-Intro set is republished rarely, so a longer window would be defensible,
 * but a *wrong* listing (a mistyped set path that happens to exist) must not persist for
 * a week the way a box-art listing may. A stale index is still served when the refresh
 * cannot run — see `ensureIndex`.
 */
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long an index built while Minerva or a DAT server was failing is answered from before a job builds
 * it again. One 503 left a platform without a set, or a set without its checksums, for a day. The rest
 * is read back from storage, so a try costs the one request.
 */
export const UNREAD_RETRY_MS = 30 * 60 * 1000;

/**
 * How long a set's listing is used before it is fetched again. An index is put together again daily from
 * the listings held, which costs no fetch: a large listing takes Minerva up to a minute to send.
 */
export const LISTING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The longest one listing's download may take. The slowest measured was PlayStation 2's, 12.6 MB in 126 s
 * (2026-12-24); with its parse it stays inside maintenance's six-minute seat (`LEASE_TTL_MS`).
 */
export const LISTING_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The largest listing accepted, in bytes.
 *
 * The largest measured is PlayStation 2's, 12.6 MB (2026-12-24). The bound exists so a set path that
 * redirects to something else cannot pull an unbounded body into the guest.
 */
export const MAX_LISTING_BYTES = 32 << 20;

/**
 * Sets **fetched over the network** per platform per call.
 *
 * A platform's minerva coverage is a handful of sets, and a resolve has a 5 s budget. A
 * descriptor naming more than this still completes: listings already in KV are free, so
 * each call walks the cached ones and fetches the next few, and the build advances until
 * every set is covered. Counting cache hits here instead would have capped progress at
 * the first few sets for ever.
 */
export const MAX_SETS_PER_PLATFORM = 8;

/**
 * Sets whose DATs are fetched together (`http.fetchMany`, ether#703) as a build walks, so they do not cost
 * the sum of their latencies. **Small on purpose:** a hosted plugin's memory is not capped and an instance's
 * linear memory never shrinks from its high-water mark (`docs/upstream/contract.md`). A listing is
 * fetched alone, into the cache (`listingPage`).
 */
export const FETCH_WINDOW = 4;

/**
 * The time a set torrent is fetched within (`setTorrent`): the page naming it and the file itself.
 * Measured 2026-12-01 by `curl`: a file page in 1.2 s, the Wii set's 8,351,420-byte torrent in 1.4 s.
 */
export const TORRENT_FETCH_MS = 8_000;

/** File pages a play reads for their own SHA-1 (`pageVerified`), and the longest it waits for one. */
export const PAGE_READS = 2;
export const PAGE_READ_MS = 3_000;

/** Where one platform's sets are published. */
export interface MinervaDescriptor {
  baseUrl: string;
  /** Platform slug to set paths, as in `No-Intro/Nintendo - Game Boy/`. */
  platformSets: Record<string, string[]>;
  version: number;
}

function validBase(value: string): boolean {
  if (!value.endsWith("/")) return false;
  // `new URL` is a host API and absent in the guest; `httpParts` is the portable equivalent.
  const parts = httpParts(value);
  return parts !== null && (parts.protocol === "http:" || parts.protocol === "https:") && parts.hostname !== "";
}

/**
 * One relative set path, normalised, or null when it is not safe to use.
 *
 * The trailing slash is **added**, not required, because a set path without it is not a
 * different address — it is the same address answered with a redirect page. Normalising
 * the one spelling that silently produces an empty listing is worth more than refusing
 * it. Traversal and a scheme are refused instead of normalised: a typo and an intent
 * should not look the same.
 */
export function cleanSetPath(value: string): string | null {
  const path = (value ?? "").trim();
  if (path === "" || path.includes("://")) return null;
  const segments = path
    .replace(/^\/+/, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  if (segments.length === 0 || segments.includes("..")) return null;
  return `${segments.join("/")}/`;
}

/**
 * Validate a descriptor.
 *
 * A static mapping of platform to set paths, which tests use. In production the sets come from
 * the r-Roms indexer instead (`MinervaProvider`'s `sets` function); there is no bundled default.
 */
export function readDescriptor(raw: unknown): MinervaDescriptor {
  if (typeof raw !== "object" || raw === null) throw new Error("descriptor must be a mapping");
  const record = raw as Record<string, unknown>;
  const version = record.version ?? 1;
  if (version !== 1) throw new Error(`descriptor version ${String(version)} is not supported`);

  const givenBase = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
  const baseUrl = givenBase === "" ? DEFAULT_BASE : givenBase;
  if (!validBase(baseUrl)) {
    throw new Error(`descriptor baseUrl must be an absolute http(s) URL ending in '/': ${baseUrl}`);
  }

  const platformSets: Record<string, string[]> = {};
  const given = record.platformSets;
  if (given !== undefined) {
    if (typeof given !== "object" || given === null || Array.isArray(given)) {
      throw new Error("platformSets must be a mapping of platform slug to a list of set paths");
    }
    for (const [slug, value] of Object.entries(given as Record<string, unknown>)) {
      // A single string is accepted as well as a list: one set per platform is the common
      // case and requiring a one-element array for it reads as ceremony.
      const entries = Array.isArray(value) ? value : [value];
      const paths: string[] = [];
      for (const entry of entries) {
        const cleaned = cleanSetPath(String(entry ?? ""));
        if (cleaned === null) {
          throw new Error(`set path for ${slug} is not a relative set path: ${String(entry)}`);
        }
        if (!paths.includes(cleaned)) paths.push(cleaned);
      }
      if (paths.length > 0) platformSets[slug] = paths;
    }
  }

  return { baseUrl, platformSets, version: 1 };
}

/** One file a listing offered. */
export interface MinervaEntry {
  name: string;
  size: number | null;
  /** Its file page's id (`/rom?id=`), which names the file's own size and digests (`readFileDigests`). */
  id?: number;
}

/**
 * The files an archive.org item carries about itself, which every `Internet Archive/…` mirror lists
 * beside its content (measured 2026-12-18): the thumbnail, `<item>_files.xml`, `_meta.xml`,
 * `_meta.sqlite`, `_reviews.xml` and `_archive.torrent`. Never a game, so a mirror that lists only
 * these lists nothing.
 */
const ITEM_HOUSEKEEPING = /^_+ia_thumb\.jpg$|_(?:files|meta|reviews)\.(?:xml|sqlite)$|_archive\.torrent$/i;

/** What one listing page said. */
export interface ListingParse {
  files: MinervaEntry[];
  /** The set's torrent, entity-unescaped, or null when the page links none. */
  magnet: string | null;
  /** Every distinct infohash the page linked — normally exactly one. */
  infoHashes: string[];
  /**
   * The first file's `/rom?id=`: its page names the set's `.torrent` (`setTorrent`), which no listing
   * links. Null when the page links no file page.
   */
  romId: number | null;
}

const DATA_NAME = /\bdata-name="([^"]*)"/i;
const ROM_HREF = /<a\s[^>]*href="\/rom\?id=(\d+)"[^>]*>([\s\S]*?)<\/a>/i;
const SIZE_SPAN = /<span[^>]*>([\s\S]*?)<\/span>/i;
const MAGNET_INLINE = /magnet:\?[^'"<>\s)]+/gi;
const BTIH = /xt=urn:btih:([A-Za-z0-9]+)/i;
const TAG = /<[^>]+>/g;

/**
 * What each `<div … class="entry" …>` of a listing holds, up to its `</div>`. **Found by `indexOf`, not one
 * expression over the page**: Ether's engine steps through an expression a character at a time, and a page is
 * up to 10 MB. Measured there on 2.5 MB of Nintendo 3DS's: 0.16 s, where the expression took 0.95 s.
 */
function* entryBlocks(page: string): Generator<string> {
  for (let at = page.indexOf(ENTRY_CLASS); at >= 0; at = page.indexOf(ENTRY_CLASS, at)) {
    const open = page.indexOf(">", at);
    const close = open < 0 ? -1 : page.indexOf("</div>", open);
    if (close < 0) return;
    if (page.slice(page.lastIndexOf("<", at), at).startsWith("<div")) yield page.slice(open + 1, close);
    at = close;
  }
}
const ENTRY_CLASS = 'class="entry"';

/** The infohash a magnet names, upper-cased so two hex spellings compare equal. */
export function infoHashOf(magnet: string): string {
  const match = BTIH.exec(magnet);
  return (match?.[1] ?? "").toUpperCase();
}

/**
 * Files and the set magnet from one listing page.
 *
 * A row is kept only when it carries both a `data-name` and a `/rom?id=` link, which is
 * what separates content from the navigation the layout also wraps in anchors. No
 * checksum is produced, because the page has none: identity is settled by Ether's torrent
 * member list, not by anything parseable here — and this plugin never sees the bytes, so
 * it never pretends to have checked them.
 */
export function parseListing(document: string): ListingParse {
  const files: MinervaEntry[] = [];
  const seen = new Set<string>();
  let romId: number | null = null;
  for (const block of entryBlocks(document)) {
    const anchor = ROM_HREF.exec(block);
    if (anchor === null) continue;
    romId ??= Number.parseInt(anchor[1] ?? "", 10);

    // **The link's text, not `data-name`, where they agree but for case.** Since 2026-12-18 (measured
    // on the Virtual Boy and Wii U sets) `data-name` is lower-cased for the page's search box, while the
    // torrent spells `3-D Tetris (USA).zip`, and Ether's debrid selects a file by its exact name
    // (`ChooseFile`, `internal/debrid/provider.go`): the lower-cased name matched nothing. `data-name`
    // stays the name where the link holds something else (an icon, in the shape measured before).
    const attribute = decodeEntities(block.includes("data-name=") ? (DATA_NAME.exec(block)?.[1] ?? "") : "").trim();
    const link = anchor[2] ?? "";
    const text = decodeEntities(link.includes("<") ? link.replace(TAG, "") : link).trim();
    const name = text !== "" && (attribute === "" || text.toLowerCase() === attribute.toLowerCase()) ? text : attribute;
    if (name === "" || seen.has(name) || ITEM_HOUSEKEEPING.test(name)) continue;
    seen.add(name);

    const span = SIZE_SPAN.exec(block);
    const size = span === null ? null : parseListingSize(decodeEntities(span[1] ?? ""));
    const id = Number.parseInt(anchor[1] ?? "", 10);
    files.push({ name, size, ...(Number.isSafeInteger(id) ? { id } : {}) });
  }

  const magnets: string[] = [];
  const infoHashes: string[] = [];
  for (const raw of document.includes("magnet:?") ? (document.match(MAGNET_INLINE) ?? []) : []) {
    // The magnet sits inside an HTML attribute, so `&amp;` has to become `&` before the
    // URI is used. Skipped here rather than repaired later: a `dn` of `amp;Minerva` is a
    // valid-looking URI that names the wrong release.
    const magnet = decodeEntities(raw);
    const infoHash = infoHashOf(magnet);
    if (infoHash === "") continue;
    if (!infoHashes.includes(infoHash)) {
      infoHashes.push(infoHash);
      magnets.push(magnet);
    }
  }

  return { files, magnet: magnets[0] ?? null, infoHashes, romId: romId !== null && Number.isSafeInteger(romId) ? romId : null };
}

const FOLDER_HREF = /<a\s[^>]*href="\/browse\/([^"]+)\/"/i;

/** The folders one listing page links, by name: Minerva lists an item's folders as it lists a set's files. */
export function parseFolders(document: string): string[] {
  const folders: string[] = [];
  for (const block of entryBlocks(document)) {
    const path = FOLDER_HREF.exec(block)?.[1];
    const name = path === undefined ? "" : decodeURIComponent(decodeEntities(path.slice(path.lastIndexOf("/") + 1)));
    if (name !== "" && name !== ".." && !name.includes("/") && !folders.includes(name)) folders.push(name);
  }
  return folders;
}

/**
 * The folder of a set whose folders hold the games, or null for a set that lists its files itself.
 *
 * **A platform whose catalogue is an archive.org item's own file list** (`pinned.ts`, `prefix`) has its
 * games in that folder of the item, by year for DOS, and Minerva's mirror of the item keeps the folders:
 * its first page lists no file. Each folder is then read as a set of its own.
 */
export function gamesFolder(platformSlug: string, path: string): string | null {
  const source = bySlug(platformSlug);
  if (source?.format !== "files" || !source.prefix || !path.startsWith(ARCHIVE_MIRROR)) return null;
  const item = /\/download\/([^/]+)\//.exec(source.url ?? "")?.[1];
  return item !== undefined && path.endsWith(`/${item}/`) ? `${path}${source.prefix}` : null;
}

/** The KV key for the folders of a {@link gamesFolder}, kept as long as a listing is. */
export function foldersKey(path: string): string {
  return `minerva-folders:v1:${path}`;
}

/** One set, as the index remembers it. The magnet lives here and nowhere else. */
export interface MinervaSet {
  path: string;
  magnet: string;
  /** Usually one. More than one means the file-to-torrent mapping is ambiguous. */
  infoHashes: string[];
  files: number;
}

/** One file, addressed by the set that holds it and the name inside its torrent. */
export interface MinervaFile {
  /** The set path, which is the key into `MinervaIndex.sets`. */
  set: string;
  /** Exactly as the listing's link spells it, because that is what the torrent contains. */
  name: string;
  /** The listing's rounded size, or the torrent's exact length when `exact`. */
  size: number | null;
  /** Its file page's id (`/rom?id=`), whose `rom-data` names its exact size and SHA-1 (`readFileDigests`). */
  id?: number;
  /**
   * The size is the set torrent's own length for this file (`setTorrent`), to the byte: what a RomM
   * listing may declare for it (ADR-0071). Absent, the size is the listing's rounding.
   */
  exact?: true;
  /** A comparison key, so a lookup is one pass over a plain array. */
  key: string;
  /**
   * The roms the set's DAT lists for this file's game, when the DAT names it. Absent when the set
   * has no DAT at the pinned tag, the DAT could not be read, or the DAT does not list the game:
   * "unknown", which is not the same as "a different dump".
   */
  dat?: DatRom[];
  /**
   * Minerva's own SHA-1 of this loose file, as its page names it, harvested by the catalogue build
   * (`minerva-digests.ts`): a file whose SHA-1 the catalogue accepts is the catalogue's file, whatever
   * it is called. Absent when the build read no page for it.
   */
  sha1?: string;
}

/** One rom of a DAT game: exactly what a torrentzip of that game holds, and its digests. */
export interface DatRom {
  /** The member's name inside the zip, spelled as the DAT spells it (Ether matches it exactly). */
  name: string;
  size: number | null;
  /** Lower-case hex, or "". */
  crc32: string;
  sha1: string;
}

/** The digests the catalogue holds for the file a play asked for. */
export interface Expected {
  sha1?: string;
  crc32?: string;
  size?: number | null;
  /** Other good dumps' SHA-1s for the same file (`Part.alt`); a DAT entry with one is the file too. */
  alt?: readonly string[];
}

/** An index's files as lookups find them. */
interface Filed {
  files: number;
  at: Map<string, number[]>;
  /** Every key between spaces, a line each, and where each line starts. */
  text: string;
  starts: number[];
}

/** Made at an index's first lookup, and again once files were added to it or taken from it. */
const filed = new WeakMap<MinervaIndex, Filed>();

function filedOf(index: MinervaIndex): Filed {
  const known = filed.get(index);
  if (known !== undefined && known.files === index.files.length) return known;
  const made: Filed = { files: index.files.length, at: new Map(), text: "", starts: [] };
  const lines: string[] = [];
  let start = 0;
  for (const [position, { key }] of index.files.entries()) {
    (made.at.get(key) ?? made.at.set(key, []).get(key)!).push(position);
    made.starts.push(start);
    start += lines[lines.push(` ${key} `) - 1]!.length + 1;
  }
  made.text = lines.join("\n");
  filed.set(index, made);
  return made;
}

const inOrder = (index: MinervaIndex, positions: Iterable<number>): MinervaIndex["files"] => [...new Set(positions)].sort((a, b) => a - b).map((position) => index.files[position]!);

/** The files under any of these keys, in the index's order. */
function filedUnder(index: MinervaIndex, keys: ReadonlySet<string>): MinervaIndex["files"] {
  const { at } = filedOf(index);
  return inOrder(index, [...keys].flatMap((key) => at.get(key) ?? []));
}

/**
 * The files whose key holds every word of any of these lists, in the index's order. **One search of the whole text for
 * the longest word** rather than a look at each file, which took the guest tens of milliseconds a disc.
 */
function filedWith(index: MinervaIndex, sought: ReadonlyArray<readonly string[]>): MinervaIndex["files"] {
  const { text, starts } = filedOf(index);
  const found: number[] = [];
  for (const words of sought) {
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
    for (let hit = text.indexOf(longest); hit >= 0; ) {
      let low = 0;
      for (let high = starts.length - 1; low < high; ) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle]! <= hit) low = middle;
        else high = middle - 1;
      }
      const end = starts[low + 1] ?? text.length + 1;
      const line = text.slice(starts[low], end - 1);
      if (words.every((word) => line.includes(word))) found.push(low);
      hit = text.indexOf(longest, end);
    }
  }
  return inOrder(index, found);
}

/** What a built index holds for one platform. */
export interface MinervaIndex {
  platformSlug: string;
  sets: MinervaSet[];
  files: MinervaFile[];
  /** Sets that could not be read, with the cause, so a gap is visible rather than inferred. */
  unreadable: Array<{ set: string; reason: string }>;
  /**
   * Every set path the build tried, readable or not.
   *
   * This is what stops a mistyped path from being re-fetched on every resolve. Matching
   * on `sets` alone made an index that could never match its descriptor — the failed path
   * is absent from `sets` — so each answer retried it, and a failing request on a 5 s
   * viewer path is the worst place to put one. A build cut short by the deadline leaves
   * this shorter than the descriptor, which is the signal to continue on the next call.
   */
  attempted: string[];
  builtAt: string;
  /**
   * A listing, DAT, torrent or digest file could not be read for a reason that may pass (`mayPass`), so
   * the index lacks what it says: it is built again after {@link UNREAD_RETRY_MS}, not a day.
   */
  unread?: true;
}

/**
 * The KV key for one platform's index.
 *
 * Versioned like `collections:v1:` for the same reason: a shape change must read as "not
 * indexed" and rebuild, never as a half-parsed table of files that resolve to the wrong
 * member.
 */
export function minervaKey(platformSlug: string): string {
  // v5: each harvested file's page SHA-1 (`MinervaFile.sha1`); v4 names in the torrent's case and each
  // file's page id (`MinervaFile.id`); v3 added exact sizes (ADR-0071).
  return `minerva:v5:${platformSlug}`;
}

/**
 * Where the DATs for Minerva's sets are read: libretro-database at a pinned tag, the same one the
 * catalogue's own libretro DATs come from (`sources/pinned.ts`).
 *
 * **Minerva's sets are No-Intro's and Redump's own**, named exactly as their DATs are
 * (`No-Intro/Nintendo - Virtual Boy/`), and each file is that DAT game's torrentzip
 * (`Red Alarm (Japan).zip` holds `Red Alarm (Japan).vb`). So the DAT says which dump a file is
 * before a byte of it is read — the one check possible while Ether gives a plugin no way to read or
 * hash a release ([ether#642](https://github.com/braedonsaunders/ether/issues/642)).
 */
export const DAT_BASE = "https://raw.githubusercontent.com/libretro/libretro-database/v1.22.1/metadat/";

/** The largest DAT at the tag is 4.0 MB (Redump PlayStation 2). */
export const MAX_DAT_BYTES = 16 << 20;

/**
 * Minerva sets whose DAT libretro-database files under another name, and the variant each holds.
 *
 * **A variant set names the extension its roms have in libretro's DAT**, because libretro merges a
 * dump's variants into one game (`Super Mario 64 (USA)` lists both `.z64` and `.v64`), while Minerva
 * keeps each variant in its own set. Without the filter a byte-swapped file would match the
 * big-endian digest. A set left out here, or whose variant libretro does not carry (Nintendo DS
 * encrypted against decrypted, GameCube as RVZ), gets no DAT: unknown, never "another dump".
 * Measured at the tag: of the DATs Minerva's sets use, only these four merge variants.
 */
const DAT_NAMES: Record<string, { dat: string; exts?: string[] }> = {
  "No-Intro/Atari - Atari 2600/": { dat: "Atari - 2600" },
  "No-Intro/Atari - Atari 5200/": { dat: "Atari - 5200" },
  "No-Intro/Atari - Atari 7800 (BIN)/": { dat: "Atari - 7800", exts: ["bin"] },
  "No-Intro/NEC - PC Engine - TurboGrafx-16/": { dat: "NEC - PC Engine - TurboGrafx 16" },
  "No-Intro/Nintendo - Family Computer Disk System (FDS)/": { dat: "Nintendo - Family Computer Disk System", exts: ["fds"] },
  "No-Intro/Nintendo - Family Computer Disk System (QD)/": { dat: "Nintendo - Family Computer Disk System", exts: ["qd"] },
  "No-Intro/Nintendo - Nintendo 64 (BigEndian)/": { dat: "Nintendo - Nintendo 64", exts: ["z64"] },
  "No-Intro/Nintendo - Nintendo 64 (ByteSwapped)/": { dat: "Nintendo - Nintendo 64", exts: ["v64"] },
  "No-Intro/Nintendo - Nintendo Entertainment System (Headered)/": { dat: "Nintendo - Nintendo Entertainment System", exts: ["nes"] },
  "No-Intro/Nintendo - Nintendo Entertainment System (Headerless)/": { dat: "Nintendo - Nintendo Entertainment System", exts: ["unh"] },
  "Redump/Atari - Jaguar CD Interactive Multimedia System/": { dat: "Atari - Jaguar CD" },
  "Redump/Arcade - Sega - Naomi/": { dat: "Sega - Naomi" },
  "Redump/Arcade - Sega - Naomi 2/": { dat: "Sega - Naomi 2" },
  "Redump/NEC - PC Engine CD & TurboGrafx CD/": { dat: "NEC - PC Engine CD - TurboGrafx-CD" },
  "Redump/NEC - PC-98 series/": { dat: "NEC - PC-98" },
  "Redump/NEC - PC-FX & PC-FXGA/": { dat: "NEC - PC-FX" },
  "Redump/Panasonic - 3DO Interactive Multiplayer/": { dat: "The 3DO Company - 3DO" },
  "Redump/Sega - Mega CD & Sega CD/": { dat: "Sega - Mega-CD - Sega CD" },
};

/** The DAT for a set path and the rom extensions its files hold, or null when there is none. */
export function datSourceFor(setPath: string): { url: string; exts: string[] | null } | null {
  const match = /^(No-Intro|Redump)\/([^/]+)\/$/.exec(setPath);
  if (match === null) return null;
  const mapped = DAT_NAMES[setPath];
  const folder = match[1] === "No-Intro" ? "no-intro" : "redump";
  return { url: `${DAT_BASE}${folder}/${encodeURIComponent(mapped?.dat ?? match[2]!)}.dat`, exts: mapped?.exts ?? null };
}

/** The DAT URL for a set path, or null. */
export function datUrlFor(setPath: string): string | null {
  return datSourceFor(setPath)?.url ?? null;
}

/**
 * The roms of one DAT game that a file of this set holds, or undefined when that cannot be told.
 *
 * Filtered to the set's variant when it names one. A No-Intro game whose roms still differ only by
 * extension is a merged variant this set's name does not resolve, so it is unknown rather than
 * matched against roms the file may not hold. Redump's games are left whole: a disc's `.cue` and
 * single `.bin` share a stem and are both in its zip.
 */
export function romsFor(setPath: string, roms: DatRom[] | undefined, exts: string[] | null): DatRom[] | undefined {
  if (roms === undefined) return undefined;
  const ext = (name: string): string => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (exts !== null) {
    const kept = roms.filter((rom) => exts.includes(ext(rom.name)));
    return kept.length > 0 ? kept : undefined;
  }
  if (setPath.startsWith("No-Intro/")) {
    const stems = new Map<string, Set<string>>();
    for (const rom of roms) {
      const stem = rom.name.slice(0, rom.name.lastIndexOf("."));
      stems.set(stem, (stems.get(stem) ?? new Set()).add(ext(rom.name)));
    }
    if ([...stems.values()].some((set) => set.size > 1)) return undefined;
  }
  return roms;
}

/** The KV key for one set's parsed DAT. Pinned to a tag, so it never goes stale. */
export function datKey(setPath: string): string {
  return `minerva-dat:v1:${setPath}`;
}

/** A DAT's good dumps, by game name. A bad dump is left out: it is never the catalogue's file. */
export async function parseSetDat(text: string): Promise<Record<string, DatRom[]>> {
  const games: Record<string, DatRom[]> = {};
  await parseDat(text, {
    onRecord: (record) => {
      if (!record.acceptable || record.gameName === "" || record.romName === "") return;
      (games[record.gameName] ??= []).push({ name: record.romName, size: record.size, crc32: record.crc32, sha1: record.sha1 });
    },
  });
  return games;
}

/** A file's game name: its name without the archive extension, which is how Minerva names its zips. */
function gameOf(fileName: string): string {
  return fileName.replace(/\.(zip|7z)$/i, "");
}

/**
 * Which of a file's DAT roms is the catalogue's file.
 *
 * A rom when one matches, by any accepted SHA-1 or else by CRC32 (and size when both know it); `null` when the
 * DAT lists the game and none of its roms is the catalogue's file, so the file is a different dump;
 * `undefined` when this cannot be told (no DAT entry, or the catalogue has no digest).
 */
export function datMatch(file: MinervaFile, expected: Expected | undefined): DatRom | null | undefined {
  const sha1s = acceptedSha1s(expected);
  const crc32 = (expected?.crc32 ?? "").toLowerCase();
  if (file.dat === undefined || (sha1s.length === 0 && crc32 === "")) return undefined;
  const size = expected?.size ?? null;
  const found = file.dat.find((rom) =>
    sha1s.length > 0 && rom.sha1 !== ""
      ? sha1s.includes(rom.sha1)
      : crc32 !== "" && rom.crc32 === crc32 && (size === null || rom.size === null || rom.size === size),
  );
  return found ?? null;
}

/**
 * The KV key for one parsed listing, cached with a TTL.
 *
 * Both this and `minervaKey` hold a `blob:` pointer, not the JSON: a No-Intro listing parses to
 * ~280 KB (Game Boy Advance: 3,688 files) and a platform's index to more, which across the
 * platforms r-Roms names for Minerva would take tens of MB of the 50 MiB KV quota. An inline value
 * from before is still read, and replaced on the next write.
 */
export function listingKey(setPath: string): string {
  // v3: each file's name as its link spells it (the torrent's case) and its page id (`MinervaEntry.id`).
  return `minerva-list:v3:${setPath}`;
}

/**
 * The KV key for the exact length of each file of one set in a torrent, by the torrent's infohash and
 * the set's path (ADR-0071).
 *
 * Kept with no lifetime: a torrent's info dictionary is what its infohash hashes, so the lengths it
 * lists cannot change while the infohash stays. A set whose magnet names another infohash is read
 * anew under the new key; the old record is then read by nothing. **By set too**: an `Internet
 * Archive/<uploader>/` torrent holds every item of that uploader (one holds the Wii U disc and eShop
 * WUA sets and a PS Vita set), so two sets share one infohash and each keeps its own lengths.
 */
export function torrentKey(infoHash: string, setPath: string): string {
  return `minerva-torrent:v2:${infoHash.trim().toUpperCase()}:${setPath}`;
}

/**
 * Whether a set's files are given their torrent's exact sizes: a disc platform's set with no DAT at
 * the pinned tag (`games` null). Such a set's archive is served whole on a confident name match, so
 * a RomM listing names it, and a listing must declare the size served to the byte (ADR-0071). A set
 * with a DAT serves the catalogue's own file out of its archive, checked by the DAT's digest, and a
 * cartridge set is never served whole: neither needs the torrent read.
 */
export function wantsExactSizes(platformSlug: string, games: Record<string, DatRom[]> | null): boolean {
  return games === null && isDiscPlatform(platformSlug);
}


/**
 * A set's listing URL under a base. Parentheses stay literal, as in `opendirectory`: they are legal
 * sub-delimiters and appear in nearly every ROM set name, so encoding them produces a URL the host
 * does not serve.
 */
export function listingUrl(baseUrl: string, path: string): string {
  return (
    baseUrl +
    path
      .split("/")
      .map(encodeURIComponent)
      .join("/")
      .replace(/%28/g, "(")
      .replace(/%29/g, ")")
  );
}

/** Where the `.torrent` a file page names (`rom-data`'s `torrents`) is served. */
export function torrentAssetUrl(origin: string, torrent: string): string {
  return `${origin}/assets/${torrent.split("/").map(encodeURIComponent).join("/")}`;
}

/** `https://host` of a base URL. */
export function originOf(baseUrl: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i.exec(baseUrl)?.[0] ?? baseUrl.replace(/\/+$/, "");
}

/**
 * A file of a Minerva set served whole from the debrid, at its torrent's exact size (ADR-0071): what
 * a one-file game is listed and downloaded as when no archive.org copy is (`kind: "debrid"`), or the
 * debrid's copy of the trusted archive archive.org also holds under the same name and size.
 */
export interface DebridCopy {
  set: string;
  name: string;
  size: number;
  infoHash: string;
  magnet: string;
  fileCount: number;
  /** Its file page's id, which names its own SHA-1 (`withFileDigest`). */
  id?: number;
  /** Minerva's SHA-1 of the file, read from its page, which the served bytes must have. */
  sha1?: string;
}

/**
 * The library that mirrors archive.org uploads. **Its torrent is the uploader's, not the item's**:
 * one holds the Wii U disc and eShop WUA sets and a PS Vita set (5,454 files), so a file's base
 * name may be in more than one of them, and Ether's debrid refuses a bare name that matches more than
 * one file (`ChooseFile`, `internal/debrid/provider.go`). Such a file is selected by its path.
 */
const ARCHIVE_MIRROR = "Internet Archive/";

/**
 * What a release's `file` names for one file of a set: its path in the torrent for an archive.org
 * mirror (Ether matches a path that ends the torrent's own on a folder boundary, so the torrent's root
 * folder is not needed), its name otherwise, as it always was.
 */
export function torrentFile(file: { set: string; name: string }): string {
  return file.set.startsWith(ARCHIVE_MIRROR) ? `${file.set}${file.name}` : file.name;
}

/**
 * Formats a platform's game is listed and served as, whole and loose, from a Minerva set: a file the
 * platform's emulator opens as it is, which no DAT can verify.
 *
 * - **Wii U: a WUA** (Cemu's archive of a title with its update and DLC; owner's decision 2026-12-18,
 *   "a trusted set in a format Argosy launches"): Argosy 3.8.0's Wii U platform accepts `.wua` and
 *   hands it to Cemu. Listed before any other copy ({@link LOOSE_FIRST}).
 * - **Wii: a WBFS** (the three USA sets r-Roms links, 1,255 files): Argosy 3.8.0's Wii
 *   platform accepts `.wbfs` and hands it to Dolphin, which opens it as it is; Grout files Wii under
 *   `wii` for ROCKNIX and ArkOS, whose Dolphin does too. Listed only for a game with no other copy
 *   (`intake/listed-copy.ts`): archive.org's trusted ZIP loads without the debrid.
 */
export const LOOSE_WHOLE: Readonly<Record<string, readonly string[]>> = { wiiu: ["wua"], wii: ["wbfs"] };

/**
 * Platforms whose loose file ({@link LOOSE_WHOLE}) is listed before any other copy: Argosy launches a
 * Wii U game from a WUA and from nothing else the catalogue offers.
 */
export const LOOSE_FIRST: ReadonlySet<string> = new Set(["wiiu"]);

/** Whether a file is one of the platform's {@link LOOSE_WHOLE} formats. */
export function looseWhole(platformSlug: string, name: string): boolean {
  const extension = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  return (LOOSE_WHOLE[platformSlug] ?? []).includes(extension);
}

/**
 * The smallest loose file accepted. A Wii U title holds at least its code and meta folders: the
 * smallest in the two r-Roms WUA sets is 4.6 MB. A WBFS holds its own header, the disc's and its
 * blocks: the smallest of the 1,255 in those sets is 8 MiB (both measured 2026-12-18). A file
 * of a few KB is a stub or an error page.
 */
export const MIN_LOOSE_BYTES = 1 << 20;

/**
 * A loose file's name without its extension and what names no release: a WUA's `(DLC)` and `(v48)`,
 * which it bundles; a WBFS's disc ID (`wbfsName`).
 */
export function looseStem(name: string): string {
  if (/\.wbfs$/i.test(name)) return wbfsName(name)?.title ?? name.replace(/\.[^./\\]+$/, "").trim();
  return name
    .replace(/\.[^./\\]+$/, "")
    .replace(/\s*\((?:DLC|v\d+)\)/gi, "")
    .trim();
}

/**
 * A WBFS's title and Wii disc ID, as the r-Roms WBFS sets name them: `007 Quantum of Solace [RJ2E52].wbfs`,
 * and a few `{S2ME69}` or the bare ID last; underscores for spaces and `(R)` dropped. Null when the
 * name carries no disc ID, which is where its region is read from.
 */
export function wbfsName(name: string): { title: string; id: string } | null {
  const stem = name.replace(/\.wbfs$/i, "").replace(/_/g, " ");
  const found = /^(.*?)\s*(?:\[([A-Z0-9]{6})\]|\{([A-Z0-9]{6})\}|\b([A-Z0-9]{6}))\s*$/.exec(stem);
  if (found === null) return null;
  const title = found[1]!
    .replace(/\((?:R|TM|U|E|J)\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return title === "" ? null : { title, id: (found[2] ?? found[3] ?? found[4])! };
}

/**
 * The region a Wii disc ID's fourth character names, by Nintendo's codes; null for the rest (`X`, `Y`,
 * `Z`, `U` and the single-country codes), which the catalogue's region names do not map onto one to
 * one, so such a file is not matched.
 */
export function wiiRegion(id: string): string | null {
  return ({ E: "USA", P: "Europe", J: "Japan", K: "Korea" } as Record<string, string>)[id[3] ?? ""] ?? null;
}

/**
 * Whether a loose file's name is confidently the catalogued game's: null when it is, else why not.
 * What the file names that says nothing about which release it is goes first (`looseStem`); the
 * trusted match (`confidentMatch`, ADR-0049) then compares title, region, disc and special tags as for
 * any other copy. **A WBFS's region is its disc ID's** (`wiiRegion`): its name names none.
 */
export function confidentLoose(catalogue: { title: string; rom: string; platformSlug: string }, name: string): string | null {
  let stem = looseStem(name);
  if (/\.wbfs$/i.test(name)) {
    const parsed = wbfsName(name);
    const region = parsed === null ? null : wiiRegion(parsed.id);
    if (parsed === null || region === null) return `"${name}" names no disc ID of one region`;
    stem = `${parsed.title} (${region})`;
  }
  const [title, tags] = titleAndTags(stem);
  // **The disc's revision is not compared**: a WUA carries the newest update, which supersedes every
  // disc revision, so `Pikmin 3 (USA) (Rev 1)` and `Pikmin 3 (USA)` are both `PIKMIN 3 (USA) (DLC) (v96)`;
  // a WBFS's name names none, and any revision of the game in its region plays as the game.
  const own = { title: articleFirst(withoutRevision(catalogue.title)), rom: articleFirst(withoutRevision(catalogue.rom.replace(/\.[^./\\]+$/, ""))) };
  // **The title by its key**, case and punctuation folded: the WUA set spells titles as the console's
  // menu does (`TRANSFORMERS Rise of the Dark Spark`, `Tokyo Mirage Sessions #FE`, `World’s`), the WBFS
  // sets put `-` for `:` (`Kidz Sports- Basketball`), the catalogue as Redump does
  // (`Transformers - Rise of the Dark Spark`). The rest is compared as named.
  const same = [own.title, own.rom].map((text) => titleAndTags(text)[0]).find((text) => text !== "" && nameKey(text) === nameKey(title));
  if (same === undefined) return `"${name}" is not the same title`;
  const extension = /\.([^./\\]+)$/.exec(catalogue.rom)?.[1] ?? "iso";
  const why = confidentMatch({ ...own, platformSlug: "" }, `${same}${tags}.${extension}`);
  return why === null || / does not play$/.test(why) ? null : why.replace(`"${same}${tags}.${extension}"`, `"${name}"`);
}

/** A name's title and the tags after it, split at the first ` (`. */
function titleAndTags(text: string): [string, string] {
  const cut = text.indexOf(" (");
  return cut < 0 ? [text.trim(), ""] : [text.slice(0, cut).trim(), text.slice(cut)];
}

/**
 * A title with a trailing article put first, as the WUA set names it: Redump's `Legend of Zelda, The -
 * The Wind Waker HD` is the set's `The Legend of Zelda - The Wind Waker HD`.
 */
export function articleFirst(title: string): string {
  return title.replace(/^(.+?), (The|A|An)(?= - | \(|$)/, "$2 $1");
}

function withoutRevision(text: string): string {
  return text.replace(/\s*\(Rev [^)]*\)/gi, "");
}

/**
 * The release for a {@link DebridCopy}: the file whole (an archive's MIME and no `container`, so
 * Ether does not open a member; a loose image's bytes as they are), marked `cachedOnly` so a set torrent
 * of thousands of games is never queued at the debrid, and its exact size declared, with Minerva's own
 * SHA-1 of it when read (`withFileDigest`): Ether then refuses a truncated or substituted file.
 */
export function debridWholeSource(copy: DebridCopy, id: string, label: string): PlayableSource {
  const archive = /\.([^./\\]+)$/.exec(copy.name)?.[1]?.toLowerCase() ?? "";
  return {
    id,
    // Only a one-file game's listed archive is served this way (`intake/listed-copy.ts`, ADR-0071).
    origin: "listed",
    pattern: "release",
    mime:
      archive === "7z"
        ? "application/x-7z-compressed"
        : archive === "rar"
          ? "application/vnd.rar"
          : archive === "zip"
            ? "application/zip"
            : "application/octet-stream",
    size: copy.size,
    label,
    ...(copy.sha1 === undefined ? {} : { sha1s: [copy.sha1] }),
    release: {
      magnet: copy.magnet,
      infoHash: copy.infoHash,
      file: torrentFile(copy),
      ...(copy.fileCount > 0 ? { fileCount: copy.fileCount } : {}),
      cachedOnly: true,
    },
  };
}

/**
 * A debrid copy with Minerva's SHA-1 of it, read from its file page (`readFileDigests`): what the served
 * bytes are then checked against. The copy as it was when it has no page id or the page cannot be read
 * in `timeoutMs` (its exact size is still declared); **null when the page names another file or another
 * size**, which is not the file the listing names.
 */
export async function withFileDigest(host: Host, copy: DebridCopy, timeoutMs?: number): Promise<DebridCopy | null> {
  if (copy.id === undefined || copy.sha1 !== undefined) return copy;
  let digests: FileDigests;
  try {
    digests = await readFileDigests(host, originOf(DEFAULT_BASE), copy.id, timeoutMs);
  } catch {
    return copy;
  }
  if (digests.name !== copy.name || digests.size !== copy.size) return null;
  return { ...copy, sha1: digests.sha1 };
}

/** Name lookups of an index's whole-file candidates, built once per index read. */
interface WholeLookups {
  byKey: Map<string, MinervaFile[]>;
  byName: Map<string, MinervaFile>;
}
const wholeLookups = new WeakMap<MinervaIndex, WholeLookups>();

function lookupsOf(index: MinervaIndex): WholeLookups {
  let held = wholeLookups.get(index);
  if (held !== undefined) return held;
  const byKey = new Map<string, MinervaFile[]>();
  const byName = new Map<string, MinervaFile>();
  for (const file of index.files) {
    // Only a file whose size is the byte count served can be listed (ADR-0071).
    if (file.exact !== true || typeof file.size !== "number") continue;
    const loose = looseWhole(index.platformSlug, file.name);
    if (!loose && !/\.(zip|7z|rar)$/i.test(file.name)) continue;
    // A loose file is keyed without its extension and what it bundles, which `nameKey` would keep
    // (`007 Legends (USA).wua` → `007 legends wua`, matching no title).
    const key = loose ? nameKey(looseStem(file.name)) : file.key;
    const list = byKey.get(key);
    if (list === undefined) byKey.set(key, [file]);
    else list.push(file);
    if (!byName.has(file.name)) byName.set(file.name, file);
  }
  held = { byKey, byName };
  wholeLookups.set(index, held);
  return held;
}

function copyOf(index: MinervaIndex, file: MinervaFile): DebridCopy | null {
  const set = index.sets.find((candidate) => candidate.path === file.set);
  // One torrent per set, or which holds the file is ambiguous (`source`).
  if (set === undefined || set.infoHashes.length !== 1 || typeof file.size !== "number") return null;
  return {
    set: set.path,
    name: file.name,
    size: file.size,
    infoHash: set.infoHashes[0]!,
    magnet: set.magnet,
    fileCount: set.files,
    ...(file.id === undefined ? {} : { id: file.id }),
  };
}

/**
 * The archive of a set Minerva holds under exactly this name and at exactly this size, by its torrent
 * (ADR-0071): archive.org's trusted archive, held by the debrid too. Null otherwise.
 */
export function sameArchiveIn(index: MinervaIndex, name: string, size: number, sets: ReadonlySet<string>): DebridCopy | null {
  const file = lookupsOf(index).byName.get(name);
  if (file === undefined || file.size !== size || !sets.has(file.set)) return null;
  return copyOf(index, file);
}

/**
 * The archive of a set Minerva holds that is confidently this game by name, with its exact size
 * (ADR-0071): the best by `nameScore` of the files whose name key is the title's or the catalogue
 * file's, and which `trustedArchive` accepts. Null when there is none. `looseOnly` takes only a
 * file the platform's emulator opens loose (`LOOSE_WHOLE`): the catalogue's own No-Intro ZIP of a Wii U
 * download outscores its WUA by name, and Argosy launches only the WUA.
 */
export function wholeArchiveFor(
  index: MinervaIndex,
  catalogue: { title: string; rom: string; platformSlug: string },
  sets: ReadonlySet<string>,
  options: { looseOnly?: boolean } = {},
): DebridCopy | null {
  const { byKey } = lookupsOf(index);
  const keys = new Set([nameKey(catalogue.title), nameKey(catalogue.rom.replace(/\.[a-z0-9]{1,4}$/i, ""))]);
  // A loose file (a WUA) names no languages and no disc revision, which `nameKey` keeps: its key is
  // the title alone, so the catalogue's is looked up that way too (`Super Mario 3D World (USA) (En,Fr,Es)`).
  if (LOOSE_WHOLE[catalogue.platformSlug] !== undefined) {
    for (const text of [catalogue.title, catalogue.rom.replace(/\.[a-z0-9]{1,4}$/i, "")]) keys.add(nameKey(articleFirst(titleAndTags(text)[0])));
  }
  keys.delete("");
  const found: MinervaFile[] = [];
  for (const key of keys) for (const file of byKey.get(key) ?? []) if (!found.includes(file)) found.push(file);
  const names = [catalogue.title, catalogue.rom].filter((name) => name !== "");
  const confident = (file: MinervaFile): boolean =>
    looseWhole(catalogue.platformSlug, file.name)
      ? (file.size ?? 0) >= MIN_LOOSE_BYTES && confidentLoose(catalogue, file.name) === null
      : trustedArchive(catalogue, file.name) === null;
  const best = found
    .filter((file) => sets.has(file.set) && (options.looseOnly !== true || looseWhole(catalogue.platformSlug, file.name)) && confident(file))
    .map((file, position) => ({ file, position, score: nameScore(names, file.name) }))
    .sort((a, b) => b.score - a.score || a.position - b.position)[0];
  return best === undefined ? null : copyOf(index, best.file);
}

/** Parsed indexes by the content-addressed ref they were read from, so a listing parses each once. */
const parsedIndexes = new Map<string, MinervaIndex | null>();
const PARSED_INDEXES_KEPT = 4;

/**
 * A platform's stored index, with no fetch and no provider: what the one-file decision reads
 * (`oneFileDownload`, ADR-0071). A `blob:` ref names its bytes, so the parse of one is kept by the
 * ref for the next game on the page (and the next page) without a second read.
 */
export async function storedIndex(host: Host, platformSlug: string): Promise<MinervaIndex | null> {
  const ref = await host.kv.get(minervaKey(platformSlug));
  if (!ref || !ref.startsWith("blob:")) return null;
  if (parsedIndexes.has(ref)) return parsedIndexes.get(ref) ?? null;
  let index: MinervaIndex | null;
  try {
    index = readIndex(platformSlug, utf8Decode(await new BlobStore(host, LIBRARY_KEY).read(ref)));
  } catch {
    // Evicted: absent, which the next job rebuilds. Not kept, so that rebuild is seen.
    return null;
  }
  if (parsedIndexes.size >= PARSED_INDEXES_KEPT) parsedIndexes.delete(parsedIndexes.keys().next().value!);
  parsedIndexes.set(ref, index);
  return index;
}

/** For tests: forget the parsed indexes this instance holds. */
export function clearStoredIndexes(): void {
  parsedIndexes.clear();
}

/** An index's stored JSON, or null when it is not one. */
function readIndex(platformSlug: string, raw: string): MinervaIndex | null {
  try {
    const parsed = JSON.parse(raw) as Partial<MinervaIndex>;
    if (!Array.isArray(parsed.files) || !Array.isArray(parsed.sets)) return null;
    return {
      platformSlug,
      sets: parsed.sets.filter(
        (set): set is MinervaSet =>
          typeof (set as MinervaSet)?.path === "string" &&
          typeof (set as MinervaSet)?.magnet === "string" &&
          Array.isArray((set as MinervaSet).infoHashes),
      ),
      files: parsed.files.filter(
        (file): file is MinervaFile =>
          typeof (file as MinervaFile)?.set === "string" &&
          typeof (file as MinervaFile)?.name === "string" &&
          typeof (file as MinervaFile)?.key === "string",
      ),
      unreadable: Array.isArray(parsed.unreadable)
        ? parsed.unreadable.filter(
            (entry): entry is { set: string; reason: string } =>
              typeof (entry as { set?: unknown })?.set === "string",
          )
        : [],
      attempted: Array.isArray(parsed.attempted)
        ? parsed.attempted.filter((path): path is string => typeof path === "string")
        : [],
      builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : "",
      ...(parsed.unread === true ? { unread: true as const } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Which member of a set's archive to serve, as Ether's release+container composition takes it.
 *
 * **Without this Ether serves the archive itself.** At v0.3.16 a release whose selected file is an
 * archive is unwrapped only when the source carries a `container` (or a `fileHint`, which names the
 * member); with an `application/octet-stream` MIME and an explicit `file` it is served as is
 * (`kindstream.shouldAutoComposeReleaseArchive`). Measured live: a Virtual Boy game arrived as
 * the 397 KB torrentzip, not the 2 MB ROM inside it. `volumes` stays empty: the release is the volume.
 *
 * The catalogue's file name only for a member of a multi-file set (a disc's `… (Track 1).bin` inside
 * `….zip`, where Redump names match), otherwise the first member: a No-Intro torrentzip holds one ROM,
 * named in No-Intro's style rather than the catalogue's (`bound high (ju).bin` against `Bound High
 * (World) (Proto 2).vb`).
 *
 * **A named member must match exactly, case and extension included** (`kindstream.selectArchiveMember`),
 * or the open fails and Ether moves on to the next source without saying why. Measured live: a
 * `(Japan).zip` asked for the catalogue's `(japan).bin`, failed, and Ether served the USA file. So a
 * name is sent only when it extends the archive's base name with the same case, and a file whose
 * name is the archive's own (whatever its case or extension) takes member 0.
 */
export function memberOf(fileName: string, wanted: string): Pick<PlayableSource, "container"> {
  const archive = /\.(zip|7z)$/i.exec(fileName);
  if (archive === null) return {};
  const base = fileName.slice(0, archive.index);
  const target = wanted.trim();
  const stem = target.replace(/\.[^./\\]+$/, "");
  if (!/\.(zip|7z)$/i.test(target) && target.startsWith(base) && stem.length > base.length) {
    return { container: { format: "", volumes: [], member: target } };
  }
  return { container: { format: "", volumes: [], memberIndex: 0 } };
}

/**
 * Whether the catalogue's file is the archive itself, on a platform whose games are ZIPs (`zipGames`:
 * an arcade set's `ddtod.zip`, a DOS game's ZIP), so it is served whole, never a member of it.
 */
export function wholeFile(platformSlug: string, fileName: string, wanted: string): boolean {
  return zipGames(platformSlug) && /\.(zip|7z)$/i.test(fileName) && fileName.toLowerCase() === wanted.trim().toLowerCase();
}

/** Thrown by a listing read that may not fetch (a viewer call) and has nothing stored. */
class ListingNotFetched extends Error {}

/** Whether a provider instance is the minerva one, since the route must find it by key. */
export function isMinerva(provider: { key: string }): provider is MinervaProvider {
  return provider.key === KEY;
}

export class MinervaProvider implements PlaybackProvider {
  readonly key = KEY;
  readonly label = LABEL;
  private readonly host: Host;
  private readonly descriptor: MinervaDescriptor;
  /** Where a platform's set paths come from: the r-Roms index in production, a static mapping in tests. */
  private readonly lookup: (platformSlug: string) => Promise<string[]>;
  /** Every disc platform's set paths: one torrent often holds several (`setTorrent`). */
  private readonly discSets: () => Promise<string[]>;
  private readonly ttl: number;
  private readonly listingTtl: number;
  private readonly now: () => number;
  /** Where the catalogue build's harvested page SHA-1s are read (`minerva-digests.ts`), or null. */
  private readonly digestSource: MinervaDigestSource | null;
  /** Listings read in this instance, so one call does not re-read a KV value per set. */
  private readonly listings = new Map<string, ListingParse>();
  private readonly dats = new Map<string, Record<string, DatRom[]> | null>();
  /** Answers fetched ahead for the current window, by URL; each is removed when it is read. */
  private readonly prefetched = new Map<string, FetchManyAnswer>();

  /**
   * `sets` is either a function answering a platform's set paths — the r-Roms indexer, which is
   * how the plugin runs — or a static `{platformSets}` mapping, which tests use.
   */
  constructor(
    host: Host,
    sets: ((platformSlug: string) => Promise<string[]>) | unknown,
    options: { ttlMs?: number; now?: () => number; digests?: MinervaDigestSource; discSets?: () => Promise<string[]> } = {},
  ) {
    this.host = host;
    this.digestSource = options.digests ?? null;
    if (typeof sets === "function") {
      this.descriptor = readDescriptor({});
      const fn = sets as (platformSlug: string) => Promise<string[]>;
      this.lookup = async (slug) =>
        (await fn(slug)).map((path) => cleanSetPath(path)).filter((path): path is string => path !== null);
    } else {
      this.descriptor = readDescriptor(sets);
      this.lookup = async (slug) => this.descriptor.platformSets[slug] ?? [];
    }
    const discSets = options.discSets ?? (async () => Object.values(this.descriptor.platformSets).flat());
    this.discSets = async () => (await discSets().catch(() => [])).map((path) => cleanSetPath(path)).filter((path): path is string => path !== null);
    this.ttl = options.ttlMs ?? DEFAULT_TTL_MS;
    this.listingTtl = options.ttlMs ?? LISTING_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** The set paths for one platform. */
  async setsFor(platformSlug: string): Promise<string[]> {
    return this.lookup(platformSlug);
  }

  /**
   * The platform's sets, one holding its games in folders ({@link gamesFolder}) as a set for each folder.
   * Throws `ListingNotFetched` when the folders are not stored and it may not fetch.
   */
  private async setsWithFolders(platformSlug: string, fetch: boolean): Promise<string[]> {
    const sets: string[] = [];
    for (const path of await this.setsFor(platformSlug)) {
      const root = gamesFolder(platformSlug, path);
      if (root === null) sets.push(path);
      else for (const name of await this.foldersOf(root, fetch)) sets.push(`${root}${name}/`);
    }
    return sets;
  }

  private async foldersOf(root: string, fetch: boolean): Promise<string[]> {
    const raw = await this.host.kv.get(foldersKey(root));
    const stored = raw ? (JSON.parse(raw) as { fetchedAt: number; folders: string[] }) : null;
    // A viewer call answers from an old list, as it does from an old index.
    if (stored !== null && (!fetch || this.listingTtl <= 0 || this.now() - stored.fetchedAt < this.listingTtl)) return stored.folders;
    if (!fetch) throw new ListingNotFetched(root);
    try {
      const url = this.urlFor(root);
      const folders = parseFolders(await this.listingPage(url));
      if (folders.length === 0) throw new Error(`${url} listed no folders`);
      await this.host.kv.put(foldersKey(root), JSON.stringify({ fetchedAt: this.now(), folders }));
      return folders;
    } catch (caught) {
      if (stored !== null) return stored.folders;
      throw caught;
    }
  }

  /** The absolute URL for a set path. */
  urlFor(path: string): string {
    return listingUrl(this.descriptor.baseUrl, path);
  }

  /**
   * A listing, from this instance, from KV while fresh, or from the host.
   *
   * `fetched` distinguishes the one case that costs the host something, because the
   * per-call cap has to count network requests: a rebuild that starts with everything
   * cached must be able to finish rather than stopping after the same few sets each time.
   */
  private async listing(path: string, fetch = true): Promise<{ parsed: ListingParse; fetched: boolean; stale?: string }> {
    const held = this.listings.get(path);
    if (held !== undefined) return { parsed: held, fetched: false };

    const stored = await this.storedListing(path);
    // A listing whose page and file page gave no magnet cannot be downloaded from: read it again.
    if (stored !== null && stored.magnet !== null) {
      this.listings.set(path, stored);
      return { parsed: stored, fetched: false };
    }
    if (!fetch) throw new ListingNotFetched(path);
    try {
      return await this.fetchListing(path);
    } catch (caught) {
      // **A refresh that fails keeps the list it had**, as the index and a set's folders do: without it,
      // one bad answer on the day a listing expired took the set's every file out of the index.
      // A page gone from its address (`isGone`) is an answer: the set is no longer there.
      const old = isGone(caught) ? null : await this.storedListing(path, true);
      if (old === null || old.magnet === null) throw caught;
      this.listings.set(path, old);
      return { parsed: old, fetched: true, stale: caught instanceof Error ? caught.message : String(caught) };
    }
  }

  private async fetchListing(path: string): Promise<{ parsed: ListingParse; fetched: boolean }> {
    const url = this.urlFor(path);
    const began = Date.now();
    const page = await this.listingPage(url);
    const read = Date.now();
    let parsed = parseListing(page);
    console.log(`[minerva] ${path}: ${page.length} bytes in ${read - began} ms, ${parsed.files.length} files parsed in ${Date.now() - read} ms`);
    if (parsed.files.length === 0) {
      // The measured redirect page is ~208 bytes with no `.entry` rows, so this is the
      // shape a missing trailing slash produces. Refusing it by name is what stops it
      // from being stored as "this set has no games" and hiding a whole platform.
      throw new Error(
        `${url} listed no files; check the set path, which needs its trailing '/' ` +
          `(without it this host answers a redirect page rather than a listing)`,
      );
    }

    if (parsed.magnet === null && parsed.romId !== null) {
      const named = await readFilePage(this.host, originOf(this.descriptor.baseUrl), parsed.romId);
      const infoHash = infoHashOf(named.magnet);
      if (infoHash !== "") parsed = { ...parsed, magnet: named.magnet, infoHashes: [infoHash] };
    }

    this.listings.set(path, parsed);
    // Only a successful read is stored, so a transient failure cannot pin an empty
    // platform for the whole TTL. The same rule `romm/enrich.ts` applies to artwork.
    await this.writeStored(listingKey(path), "minerva-listing.json", JSON.stringify({ fetchedAt: this.now(), ...parsed }));
    return { parsed, fetched: true };
  }

  /**
   * A listing's page, downloaded into the cache and read from there. **Never by `http.fetch`**, which Ether
   * ends at 30 s, or 60 s when asked: Minerva sends a page about as fast as it writes it, and measured
   * 2026-12-24 Game Boy Color's took 19 s, Game Boy Advance's 37 s and NES's 63 s (7.4 MB), so the largest
   * platforms' lists were never read.
   */
  private async listingPage(url: string): Promise<string> {
    const blobs = new BlobStore(this.host, LIBRARY_KEY);
    let page: Awaited<ReturnType<BlobStore["text"]>>;
    try {
      page = await blobs.text(url, "minerva-listing.html", { timeoutMs: LISTING_TIMEOUT_MS });
    } catch (caught) {
      const message = String((caught as { message?: unknown })?.message ?? caught);
      const status = /fetchToCache HTTP (\d+)/.exec(message)?.[1];
      throw new Error(status === undefined ? message : `${url} answered ${status}`);
    }
    try {
      if (page.size > MAX_LISTING_BYTES) throw new Error(`${url} is larger than the ${MAX_LISTING_BYTES}-byte listing bound`);
      let text = "";
      for await (const chunk of page.text()) text += chunk;
      return text;
    } finally {
      await blobs.discard([page.blob], "a Minerva listing, read for its files").catch(() => []);
    }
  }

  /**
   * A set's DAT games, from this instance, from the blob cache, or from the host; null when the
   * pinned tag has no DAT for the set. Throws `ListingNotFetched` when it may not fetch.
   *
   * A 404 is stored as "no DAT", since the tag is pinned and will not gain one. Any other failure
   * is not stored, so the next build tries again.
   */
  private async datFor(path: string, fetch: boolean): Promise<{ games: Record<string, DatRom[]> | null; fetched: boolean }> {
    const url = datUrlFor(path);
    if (url === null) return { games: null, fetched: false };
    // Sets that share a DAT (a variant pair) share nothing else here: each set's copy is its own key.
    if (this.dats.has(path)) return { games: this.dats.get(path) ?? null, fetched: false };

    const raw = await this.readStored(datKey(path));
    if (raw !== null) {
      try {
        const record = JSON.parse(raw) as { games?: unknown; absent?: unknown };
        if (typeof record.absent === "string") {
          this.dats.set(path, null);
          return { games: null, fetched: false };
        }
        if (record.games !== null && typeof record.games === "object") {
          const games = record.games as Record<string, DatRom[]>;
          this.dats.set(path, games);
          return { games, fetched: false };
        }
      } catch {
        // Unreadable: fetched again below.
      }
    }
    if (!fetch) throw new ListingNotFetched(path);

    const response = await this.fetchOrPrefetched({ method: "GET", url, headers: { Accept: "text/plain" } });
    if (response.status === 404) {
      this.dats.set(path, null);
      await this.writeStored(datKey(path), "minerva-dat.json", JSON.stringify({ fetchedAt: this.now(), absent: `${url} answered 404` }));
      return { games: null, fetched: true };
    }
    if (response.status >= 400) throw new Error(`${url} answered ${response.status}`);
    if (response.body.length > MAX_DAT_BYTES) throw new Error(`${url} is larger than the ${MAX_DAT_BYTES}-byte DAT bound`);
    const games = await parseSetDat(response.body);
    this.dats.set(path, games);
    await this.writeStored(datKey(path), "minerva-dat.json", JSON.stringify({ fetchedAt: this.now(), games }));
    return { games, fetched: true };
  }

  /** A stored value: the blob a `blob:` pointer names. Null when gone, or not a pointer. */
  private async readStored(key: string): Promise<string | null> {
    const raw = await this.host.kv.get(key);
    if (!raw || !raw.startsWith("blob:")) return null;
    try {
      return utf8Decode(await new BlobStore(this.host, LIBRARY_KEY).read(raw));
    } catch {
      // Evicted: absent, which the next job rebuilds.
      return null;
    }
  }

  /** Store a value in the blob cache behind a KV pointer. */
  private async writeStored(key: string, name: string, text: string): Promise<void> {
    await this.host.kv.put(key, await new BlobStore(this.host, LIBRARY_KEY).put(name, utf8Encode(text)));
  }

  /** The window's prefetched answer for this request, or a fetch of its own; a failure throws as `fetch` would. */
  private async fetchOrPrefetched(request: { method: "GET"; url: string; headers: Record<string, string> }): Promise<HostFetchResponse> {
    const held = this.prefetched.get(request.url);
    if (held === undefined) return await this.host.http.fetch(request);
    this.prefetched.delete(request.url);
    // **A batch's failure is not this request's.** One batch answers at most 10 MiB in all; Ether then fails each request with the batch's reason,
    // though each fits a fetch of its own (10 MiB each). So a prefetch that failed is fetched alone,
    // and only that failure is the set's.
    if ("error" in held) return await this.host.http.fetch(request);
    return held;
  }

  /**
   * Fetch, all at once, the DATs the next `FETCH_WINDOW` sets from `start` need, for no more than
   * `allowance` sets whose listing is still to fetch. Nothing is fetched for one request alone; the walk does that itself.
   */
  private async prefetchWindow(paths: readonly string[], start: number, allowance: number, deadlineAt?: number): Promise<void> {
    this.prefetched.clear();
    const urls: string[] = [];
    let listings = 0;
    for (const path of paths.slice(start, start + FETCH_WINDOW)) {
      if (this.listings.has(path) || (await this.storedListing(path)) !== null) {
        // A stored listing still needs its DAT; it is read below with the others.
      } else if (listings < allowance) {
        listings += 1;
      } else {
        continue;
      }
      const dat = datUrlFor(path);
      if (dat !== null && !this.dats.has(path) && (await this.readStored(datKey(path))) === null && !urls.includes(dat)) {
        urls.push(dat);
      }
    }
    if (urls.length < 2) return;
    const timeoutMs = deadlineAt === undefined ? undefined : Math.max(1_000, deadlineAt - Date.now());
    let answers: FetchManyAnswer[];
    try {
      answers = await this.host.http.fetchMany(
        urls.map((url) => ({ method: "GET", url, headers: { Accept: "text/plain" }, ...(timeoutMs === undefined ? {} : { timeoutMs }) })),
        { concurrency: urls.length },
      );
    } catch {
      return; // Each set fetches its own, as before.
    }
    urls.forEach((url, i) => {
      const answer = answers[i];
      if (answer !== undefined) this.prefetched.set(url, answer);
    });
  }

  private async storedListing(path: string, expired = false): Promise<ListingParse | null> {
    const raw = await this.readStored(listingKey(path));
    if (!raw) return null;
    try {
      const record = JSON.parse(raw) as { fetchedAt?: unknown; files?: unknown; magnet?: unknown; infoHashes?: unknown; romId?: unknown };
      if (typeof record.fetchedAt !== "number") return null;
      if (!expired && this.listingTtl > 0 && this.now() - record.fetchedAt >= this.listingTtl) return null;
      if (!Array.isArray(record.files)) return null;
      const files = record.files.filter(
        (entry): entry is MinervaEntry =>
          typeof (entry as MinervaEntry)?.name === "string" &&
          ((entry as MinervaEntry).size === null || typeof (entry as MinervaEntry).size === "number") &&
          ((entry as MinervaEntry).id === undefined || Number.isSafeInteger((entry as MinervaEntry).id)),
      );
      if (files.length === 0) return null;
      const magnet = typeof record.magnet === "string" ? record.magnet : null;
      const infoHashes = Array.isArray(record.infoHashes)
        ? record.infoHashes.filter((hash): hash is string => typeof hash === "string")
        : magnet === null
          ? []
          : [infoHashOf(magnet)];
      const romId = typeof record.romId === "number" && Number.isSafeInteger(record.romId) ? record.romId : null;
      return { files, magnet, infoHashes, romId };
    } catch {
      // A value this build cannot read is treated as absent, which re-reads rather than
      // throwing on every resolve until someone notices.
      return null;
    }
  }

  /** The stored index for a platform, or null when it is missing or unreadable. */
  async load(platformSlug: string): Promise<MinervaIndex | null> {
    const raw = await this.readStored(minervaKey(platformSlug));
    return raw === null ? null : readIndex(platformSlug, raw);
  }

  /**
   * The index for a platform, rebuilt when it is absent, stale, or did not attempt every
   * set the descriptor names.
   *
   * The last part matters more than the TTL: an operator who adds a set should not have to
   * wait a day, or guess why the new set never answers. A build stopped by the deadline
   * leaves fewer attempted paths than the descriptor names, so the next call carries on
   * from the listings already in KV. A rebuild that fails returns the stored index
   * anyway — a stale file name inside a torrent is still usually the right file name, and
   * Ether's debrid refuses a selector that no longer exists rather than serving the wrong
   * one. Serving nothing because a refresh could not run would be worse than serving a
   * slightly old table.
   *
   * `advanced` is how much further a call that put the index together got: the sets it read from the
   * network or indexed. Absent when the stored index answered. A call that read a listing and had no
   * time for its DAT still got further.
   *
   * `mustAdvance` lets the call's first fetch be a torrent with less than `TORRENT_FETCH_MS` left. Where
   * every listing is stored, reading them back can use up that reserve on every call (PlayStation 3's
   * fourteen, 2026-12-24), so no call would ever fetch one.
   */
  async ensureIndex(
    platformSlug: string,
    options: { deadlineAt?: number; fetch?: boolean; mustAdvance?: boolean } = {},
  ): Promise<{ index: MinervaIndex | null; reasons: string[]; needsFetch?: true; advanced?: number }> {
    let paths: string[];
    try {
      paths = await this.setsWithFolders(platformSlug, options.fetch !== false);
    } catch (caught) {
      if (caught instanceof ListingNotFetched) {
        return { index: null, reasons: [`${KEY}: the listings for ${platformSlug} are fetched by a job before this can answer`], needsFetch: true };
      }
      return { index: null, reasons: [`${KEY}: ${caught instanceof Error ? caught.message : String(caught)}`] };
    }
    if (paths.length === 0) {
      return {
        index: null,
        reasons: [
          `${KEY}: the r-Roms index names no minerva set for ${platformSlug} ` +
            "(or the r-Roms source is turned off), so there is nothing to look in",
        ],
      };
    }

    const stored = await this.load(platformSlug);
    if (stored !== null && this.matches(stored, paths) && this.fresh(stored)) {
      return { index: stored, reasons: [] };
    }
    // **A viewer call never fetches a listing** (`fetch: false`). One is up to 8 MB and takes
    // up to a minute to download, so a playback resolve that started one overran its
    // 5 s deadline, which Ether counts as a crash. A stored index answers even when it is stale or
    // misses a newly named set — an old file name in a torrent is still usually right — and with
    // none the caller replies pending, so `prepare-item` builds it with a job's time.
    if (options.fetch === false) {
      if (stored !== null && stored.files.length > 0) {
        return { index: stored, reasons: [] };
      }
      const fromStored = await this.build(platformSlug, paths, { ...options, fetch: false });
      if (fromStored.missing.length === 0 && fromStored.index.files.length > 0) {
        return { index: fromStored.index, reasons: fromStored.reasons };
      }
      return {
        index: null,
        reasons: [`${KEY}: the listings for ${platformSlug} are fetched by a job before this can answer`],
        needsFetch: true,
      };
    }

    // **Carry on from a partial index** rather than rebuild it. A call cut short by its deadline
    // stores what it read, and the next one read every set again from the top: measured live on
    // 3DS, eleven sets whose first nine (cached listings and large DATs) took the whole 30 s slice,
    // so every call stopped before the tenth and the job looped for fifteen minutes. Only the sets
    // the stored index has not attempted are read now, and merged in the descriptor's order. Its
    // `builtAt` stays the oldest part's, so a stale part is still rebuilt on time.
    const prior =
      stored !== null && this.fresh(stored) && stored.attempted.every((path) => paths.includes(path)) ? stored : null;
    const todo = prior === null ? paths : paths.filter((path) => !prior.attempted.includes(path));
    const fresh = await this.build(platformSlug, todo, options);
    const built = prior === null ? fresh : { ...fresh, index: mergeIndexes(prior, fresh.index, paths) };
    const advanced = Math.max(fresh.fetched, fresh.index.attempted.length);
    // Nothing new to store: writing a large index again took longer than the reading did.
    if (prior !== null && fresh.index.attempted.length === 0) {
      return { index: prior, reasons: built.reasons, needsFetch: true, advanced };
    }
    if (built.index.files.length === 0 && (built.missing.length > 0 || built.index.attempted.length === 0)) {
      // **Sets left for a later call, not unreadable** (ADR-0071): a set whose torrent this call had no
      // time to fetch waits for the next slice, as one whose DAT it could not fetch does.
      return { index: stored, reasons: built.reasons, needsFetch: true, advanced };
    }
    if (built.index.files.length === 0) {
      // Not stored: an empty table is "we could not read it", and caching that would hide
      // the platform for a day after one bad answer.
      const reasons = [...built.reasons, `${KEY}: no set for ${platformSlug} could be read`];
      if (stored !== null && stored.files.length > 0) {
        reasons.push(`${KEY}: answering from the index built at ${stored.builtAt || "an unknown time"}`);
        return { index: stored, reasons };
      }
      return { index: null, reasons };
    }

    await this.writeStored(minervaKey(platformSlug), `minerva-${platformSlug}.json`, JSON.stringify(built.index));
    const complete = this.matches(built.index, paths);
    return { index: built.index, reasons: built.reasons, advanced, ...(complete ? {} : { needsFetch: true }) };
  }

  /**
   * Turn configured set paths into an index. No KV writes except the listing cache.
   *
   * A set that will not load is skipped and its cause recorded: one mistyped path must not
   * take a working platform out of service, and the reason is what turns "nothing found"
   * into something an operator can fix.
   */
  async build(
    platformSlug: string,
    paths: readonly string[],
    options: { deadlineAt?: number; fetch?: boolean; mustAdvance?: boolean } = {},
  ): Promise<{ index: MinervaIndex; reasons: string[]; missing: string[]; fetched: number }> {
    const sets: MinervaSet[] = [];
    const files: MinervaFile[] = [];
    const unreadable: Array<{ set: string; reason: string }> = [];
    const attempted: string[] = [];
    const reasons: string[] = [];
    const missing: string[] = [];
    let fetches = 0;
    const digests = options.fetch === false ? new Map<string, Map<string, string>>() : await this.pageDigests(platformSlug, reasons);

    for (const [position, path] of paths.entries()) {
      if (options.fetch !== false && position % FETCH_WINDOW === 0 && (options.deadlineAt === undefined || Date.now() < options.deadlineAt)) {
        await this.prefetchWindow(paths, position, MAX_SETS_PER_PLATFORM - fetches, options.deadlineAt);
      }
      if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
        reasons.push(
          `${KEY}: no time left in this call to read the remaining sets for ${platformSlug}`,
        );
        break;
      }
      if (fetches >= MAX_SETS_PER_PLATFORM) {
        reasons.push(
          `${KEY}: fetched ${fetches} of ${paths.length} sets for ${platformSlug} in this ` +
            `call; the rest are read on a later one`,
        );
        break;
      }

      let listed: Awaited<ReturnType<MinervaProvider["listing"]>>;
      try {
        listed = await this.listing(path, options.fetch !== false);
      } catch (caught) {
        if (caught instanceof ListingNotFetched) {
          // Not attempted: nothing was tried, so a later build must still read it.
          missing.push(path);
          continue;
        }
        const reason = caught instanceof Error ? caught.message : String(caught);
        attempted.push(path);
        fetches += 1;
        unreadable.push({ set: path, reason });
        reasons.push(`${KEY}: ${path}: ${reason}`);
        continue;
      }
      attempted.push(path);
      if (listed.fetched) fetches += 1;
      if (listed.stale !== undefined) reasons.push(`${KEY}: ${path}: its list could not be read again, so the last one is used: ${listed.stale}`);

      if (listed.parsed.magnet === null) {
        // Without a magnet the files exist and cannot be reached: this provider's only
        // output is a release whose torrent is that magnet.
        const reason = "the listing links no magnet, so its files cannot be streamed";
        unreadable.push({ set: path, reason });
        reasons.push(`${KEY}: ${path}: ${reason}`);
        continue;
      }

      // **The set's DAT, so a play can tell which dump each file is** (`datMatch`). Read in the
      // same slice as the listing when there is time; without it, the set waits for the next slice
      // rather than being indexed unchecked, since an index is kept for a day.
      let games: Record<string, DatRom[]> | null = null;
      const timeLeft = options.deadlineAt === undefined || Date.now() < options.deadlineAt;
      try {
        games = (await this.datFor(path, options.fetch !== false && timeLeft)).games;
      } catch (caught) {
        if (caught instanceof ListingNotFetched) {
          attempted.pop();
          missing.push(path);
          continue;
        }
        reasons.push(
          `${KEY}: ${path}: its DAT could not be read, so its files cannot be told apart from other ` +
            `dumps: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      }

      // **The torrent's exact sizes, for a set whose archives a RomM listing may name** (ADR-0071).
      // Read once per infohash and kept; without the time to fetch it, the set waits for the next
      // slice, as for its DAT. A torrent that cannot be read leaves the set's sizes rounded, so none
      // of its files is listed, and is tried again by the next build.
      let exact: Map<string, number> | null = null;
      if (wantsExactSizes(platformSlug, games)) {
        const reserve = options.mustAdvance === true && fetches === 0 ? 0 : TORRENT_FETCH_MS;
        const mayFetch = options.fetch !== false && (options.deadlineAt === undefined || Date.now() + reserve < options.deadlineAt);
        try {
          const read = await this.setTorrent(path, listed.parsed, mayFetch);
          exact = read.sizes;
          if (read.fetched) fetches += 1;
        } catch (caught) {
          if (caught instanceof ListingNotFetched) {
            attempted.pop();
            missing.push(path);
            continue;
          }
          reasons.push(`${KEY}: ${path}: its torrent could not be read, so its sizes are the listing's rounding: ${caught instanceof Error ? caught.message : String(caught)}`);
        }
      }

      sets.push({
        path,
        magnet: listed.parsed.magnet,
        infoHashes: listed.parsed.infoHashes,
        files: listed.parsed.files.length,
      });
      for (const entry of listed.parsed.files) {
        const key = nameKey(entry.name);
        if (key === "") continue;
        const roms = romsFor(path, games?.[gameOf(entry.name)], datSourceFor(path)?.exts ?? null);
        const length = exact?.get(entry.name);
        const sha1 = digests.get(path)?.get(entry.name);
        files.push({
          set: path,
          name: entry.name,
          size: length ?? entry.size,
          key,
          ...(entry.id === undefined ? {} : { id: entry.id }),
          ...(length === undefined ? {} : { exact: true as const }),
          ...(roms === undefined ? {} : { dat: roms }),
          ...(sha1 === undefined ? {} : { sha1 }),
        });
      }
    }

    this.prefetched.clear();
    return {
      index: {
        platformSlug,
        sets,
        files,
        unreadable,
        attempted,
        builtAt: new Date(this.now()).toISOString(),
        ...(reasons.some(mayPass) ? { unread: true as const } : {}),
      },
      reasons,
      missing,
      fetched: fetches,
    };
  }

  /**
   * The exact length of each of a set's files, from the set's own `.torrent` (ADR-0071), by name.
   *
   * No listing links the torrent; a file's page does (`/rom?id=N`, `romPageTorrent`), so the set's
   * first file's page is read for its path, and its magnet must name the set's infohash. The torrent
   * is cached as a temporary, its file list read from the front (`readTorrentFiles`), and deleted;
   * what is kept is each file's length, by infohash and set, for good (`torrentKey`), for every disc
   * platform's set the torrent holds: seventeen sets of four platforms share one uploader's torrent,
   * 44 s to read each time in a background job (2026-12-24). Throws
   * `ListingNotFetched` when nothing is stored and it may not fetch.
   */
  private async setTorrent(path: string, parsed: ListingParse, fetch: boolean): Promise<{ sizes: Map<string, number>; fetched: boolean }> {
    if (parsed.infoHashes.length !== 1) throw new Error(`the listing links ${parsed.infoHashes.length} torrents`);
    const infoHash = parsed.infoHashes[0]!;
    const raw = await this.readStored(torrentKey(infoHash, path));
    if (raw !== null) {
      try {
        const record = JSON.parse(raw) as { set?: unknown; files?: unknown };
        if (record.set === path && record.files !== null && typeof record.files === "object") {
          const sizes = new Map<string, number>();
          for (const [name, length] of Object.entries(record.files as Record<string, unknown>)) if (typeof length === "number") sizes.set(name, length);
          return { sizes, fetched: false };
        }
      } catch {
        // Unreadable: read again below.
      }
    }
    if (!fetch) throw new ListingNotFetched(path);
    if (parsed.romId === null) throw new Error("the listing links no file page, which is where the set's torrent is named");

    const origin = originOf(this.descriptor.baseUrl);
    const pageUrl = `${origin}/rom?id=${parsed.romId}`;
    const named = await readFilePage(this.host, origin, parsed.romId);
    if (infoHashOf(named.magnet) !== infoHash.toUpperCase()) {
      throw new Error(`${pageUrl} names the torrent ${infoHashOf(named.magnet) || "(none)"}, not the set's ${infoHash}`);
    }
    const url = torrentAssetUrl(origin, named.torrent);

    const blobs = new BlobStore(this.host, LIBRARY_KEY);
    let fetched: Awaited<ReturnType<BlobStore["fetch"]>>;
    for (let attempt = 0; ; attempt += 1) {
      try {
        fetched = await blobs.fetch(url, "minerva-set.torrent", { temporary: true });
        break;
      } catch (caught) {
        // Ether reports a non-2xx as `fetchToCache HTTP <n>`, without its headers.
        if (attempt >= RATE_LIMIT_RETRIES || !/HTTP 429/.test(String((caught as { message?: unknown })?.message ?? caught))) throw caught;
        spinWait(RATE_LIMIT_WAIT_MS);
      }
    }
    const bySet = new Map<string, Record<string, number>>([path, ...(await this.discSets())].map((set) => [set, {}]));
    const began = Date.now();
    try {
      const ceiling = await readCeiling(this.host);
      const files = await readTorrentFiles(async (range) => toBytes(await this.host.cache.read(fetched.blob, range)), fetched.size, ceiling);
      for (const file of files) {
        // A path is the set's folders and then the file, below the torrent's own folder.
        const lengths = bySet.get(`${file.path.slice(0, -1).join("/")}/`);
        if (lengths !== undefined) lengths[file.path[file.path.length - 1]!] = file.length;
      }
      console.log(`[minerva] ${path}: ${files.length} files in a torrent of ${fetched.size} bytes, read in ${Date.now() - began} ms`);
    } finally {
      await blobs.discard([fetched.blob], "a set torrent, read for its file lengths").catch(() => []);
    }
    const own = new Map(Object.entries(bySet.get(path)!));
    if (own.size === 0) throw new Error(`${url} lists none of the set's files`);
    for (const [set, files] of bySet) {
      if (Object.keys(files).length === 0) continue;
      await this.writeStored(torrentKey(infoHash, set), "minerva-torrent.json", JSON.stringify({ set, url, at: this.now(), files }));
    }
    return { sizes: own, fetched: true };
  }

  private fresh(index: MinervaIndex): boolean {
    if (this.ttl <= 0) return true;
    const built = Date.parse(index.builtAt);
    return Number.isFinite(built) && this.now() - built < (index.unread === true ? Math.min(UNREAD_RETRY_MS, this.ttl) : this.ttl);
  }

  /**
   * Whether an index was built from exactly the sets the descriptor names now.
   *
   * Compared against `attempted`, not `sets`: a path that failed to read is still
   * *attempted*, and retrying it on every resolve would put a failing request inside a 5 s
   * viewer budget for as long as the descriptor kept the typo. A build that stopped at the
   * deadline has attempted fewer paths than the descriptor names, which is what makes the
   * next call continue instead of answering from a half-built table.
   */
  private matches(index: MinervaIndex, paths: readonly string[]): boolean {
    if (index.attempted.length !== paths.length) return false;
    const built = new Set(index.attempted);
    return paths.every((path) => built.has(path));
  }

  /**
   * The indexed files whose name answers a title, best first.
   *
   * Deliberately the same lookup `CollectionIndexer.find` performs, and for the same
   * measured reason: `nameKey` drops the region tag, so a plain filter answered
   * `Street Fighter II Turbo (USA)` with the Europe file. `nameScore` chooses among the
   * survivors and the hash-free ranking is all this source can offer — Ether's torrent
   * member list, not this plugin, decides what a file contains.
   */
  find(index: MinervaIndex, title: string, wanted?: string): MinervaFile[] {
    const names = [title, ...(wanted ? [wanted] : [])].filter((name) => name !== "");
    // **The file's name without its extension**, which `nameKey` keeps unless it is an archive's: keyed
    // with it, `Kingdom Hearts - Re-coded (USA) (En,Fr,Es).nds` matched no zip, and the title's key
    // alone (`kingdom hearts re coded`) matched only the set's `(Japan).zip`, which names no language
    // (#2). Without it, it is the USA zip's key.
    const keys = new Set([title, ...(wanted ? [wanted.replace(/\.[a-z0-9]{1,4}$/i, "")] : [])].map(nameKey));
    keys.delete("");

    const exact = filedUnder(index, keys);
    const matches =
      exact.length > 0
        ? exact
        : (() => {
            // **Each name on its own, by its core title.** Requiring every word of the title *and*
            // the file name failed live on Virtual Boy: the catalogue says `Bound High! (Japan, USA,
            // prototype)` and its file `bound high (ju).bin`, so the words `prototype`, `ju` and
            // `bin` ruled out all three No-Intro `Bound High (…) (Proto)` entries. Tags and the
            // extension say which release, which `nameScore` weighs below; they do not say which game.
            const cores = names
              .map((name) => nameKey(name.replace(/\.[a-z0-9]{1,4}$/i, "").replace(/[([][^)\]]*[)\]]/g, " ")))
              .map((key) => key.split(" ").filter((word) => word !== ""))
              .filter((words) => words.length > 0);
            if (cores.length === 0) return [];
            // **A name of nothing but one- or two-letter words must match whole words**: as letters anywhere, a
            // set's `a.png` matched nearly every file of 3DS's 13,695, and scoring them all outlasted a play's 12 s,
            // so its client was never answered (2026-12-25). Any other word may be part of one: `Duck Tales` is the
            // set's `DuckTales`.
            const sought = cores.map((words) => (words.some((word) => word.length > 2) ? words : words.map((word) => ` ${word} `)));
            return filedWith(index, sought);
          })();

    // A known bad dump (`[b]`, `[b1]`) goes last whatever its score: measured live, a `(Proto 1) [b]`
    // was offered before the two good prototypes.
    const bad = (name: string): number => (/\[b\d*\]/i.test(name) ? 1 : 0);
    return matches
      .map((file, position) => ({ file, position, score: nameScore(names, file.name) }))
      .sort((a, b) => bad(a.file.name) - bad(b.file.name) || b.score - a.score || a.position - b.position)
      .map((entry) => entry.file);
  }

  /**
   * The ZIP of one disc in Minerva's sets, to serve whole as a multi-file game's download (ADR-0059):
   * the archive whose name is confidently the disc's, by its sheet's name. Stored index only unless
   * `fetch`; null when there is none, or the index is not held. A caller asking for a whole platform's
   * discs hands over its `index`, which is read again for each otherwise.
   */
  async discArchive(
    disc: { title: string; sheet: string; platformSlug: string },
    options: { deadlineAt?: number; fetch?: boolean; index?: MinervaIndex | null } = {},
  ): Promise<PlayableSource | null> {
    const index = options.index === undefined ? (await this.ensureIndex(disc.platformSlug, options)).index : options.index;
    if (index === null) return null;
    const catalogue = { title: disc.title, rom: disc.sheet, platformSlug: disc.platformSlug };
    const file = this.find(index, disc.title, disc.sheet).find((candidate) => isZip(candidate.name) && trustedArchive(catalogue, candidate.name) === null);
    if (file === undefined) return null;
    try {
      const { container: _container, ...source } = this.source(index, file, disc.sheet);
      return { ...source, mime: "application/zip", label: `${file.name}: the disc's own archive from a trusted r-Roms set, matched by name` };
    } catch {
      return null;
    }
  }

  /**
   * A file matched by name in a trusted set (ADR-0049): no checksum declared, since none is known to
   * match. Elsewhere than a disc platform the file inside an archive is served, as `source` does.
   *
   * **Null on a disc platform for a copy that is not the catalogue's file** (#5, ADR-0070): an archive,
   * which would be served whole (an RVZ inside, say), or a loose file of another format. The RomM
   * listing names the catalogue's file and its size, and a release is found by a search when the game
   * is played, which the listing cannot know; so it is not served under a listing that does not
   * describe it, and the play falls to the next source or is refused with the reason.
   */
  trustedSource(index: MinervaIndex, file: MinervaFile, wanted: string, platformSlug: string): PlayableSource | null {
    if (isDiscPlatform(platformSlug)) {
      const archive = /\.(zip|7z|rar)$/i.test(file.name);
      const extension = (name: string): string => (/\.([^./\\]+)$/.exec(name)?.[1] ?? "").toLowerCase();
      if (archive || extension(file.name) !== extension(wanted)) return null;
    }
    const base = this.source(index, file, wanted);
    return {
      ...base,
      id: `${base.id}:trusted`,
      origin: "trusted",
      label: `${file.name}: from a trusted r-Roms set, matched by name, not by the catalogue's checksum`,
    };
  }

  /**
   * The playable source for one indexed file.
   *
   * `release` and never `url`: verified at the v0.3.11 tag in
   * `adapters/kindresolver.go`, `openRelease` reads only `hint.Magnet`/`hint.InfoHash`, so
   * a magnet placed in `url` is dropped and the engine answers `ErrSourceUnavailable` —
   * a failure that reads as an unreachable release rather than a malformed source.
   *
   * **`fileHint` is deliberately absent, and that is not an oversight.** Re-read at the
   * tag in `internal/kindstream/kindstream.go`: `ReleaseHint` has both `file` and
   * `fileHint`, and they mean different things. `file` selects the file inside the
   * torrent; `fileHint` is the *archive member* name used when Ether composes a release
   * with a container. Because a No-Intro set ships per-game `.zip`s, Ether detects ZIP in
   * the selected file and composes automatically — so a `fileHint` equal to the file name
   * would send `selectArchiveMember` looking for a member called `Tetris (World).zip`
   * inside `Tetris (World).zip`, which fails with `archive member not found`. Left empty,
   * it takes the first non-directory member, which for a one-ROM zip is the ROM.
   *
   * `mime` stays `application/octet-stream` for the same reason: `application/zip` is an
   * archive MIME, and `openReleaseSource` skips the release+container composition when the
   * declared MIME is one, which would serve the zip rather than the ROM inside it.
   *
   * **The size and digests are the catalogue's, never the listing's** (`declaredFor`). The
   * listing prints a rounded `1.40 KB`, which is not the member's length; the catalogue's part
   * is the exact file the client asked for. They are what Ether checks the served member
   * against (ether#642), so a file that is not the catalogue's dump is refused and the next source
   * tried. A file with several good dumps declares every SHA-1 and no catalogue size (ADR-0075).
   * With no `expected`, nothing is declared.
   */
  source(index: MinervaIndex, file: MinervaFile, wanted = "", rom?: DatRom, expected?: Expected): PlayableSource {
    const set = index.sets.find((candidate) => candidate.path === file.set);
    if (set === undefined) {
      // An index whose file points at a set it does not carry is corrupt, and guessing the
      // magnet would stream whatever torrent happened to be first.
      throw new Error(`the index holds ${file.name} but not the set ${file.set}`);
    }
    if (set.infoHashes.length !== 1) {
      // Measured on a normal set: one infohash for every row. More than one means the page
      // aggregates several torrents and nothing here says which holds this file, so
      // emitting the first would select a member of the wrong torrent.
      throw new Error(
        `${set.path} links ${set.infoHashes.length} distinct torrents, so which one holds ` +
          `${file.name} is ambiguous`,
      );
    }
    const infoHash = set.infoHashes[0] ?? "";
    // **Redump: the DAT's rom name**, since a disc's zip holds several files and the DAT spells
    // each exactly as the zip does, which is the only spelling Ether accepts. **No-Intro: the first
    // member**, since its torrentzip holds one ROM and libretro's extension is not always No-Intro's
    // (`.a26` against `.bin` on Atari 2600; `.unh` is libretro's own for a headerless NES file).
    // **The catalogue's file is the archive** (`wholeFile`): served as it is, under its archive MIME so
    // Ether opens no member of it.
    const whole = wholeFile(index.platformSlug, file.name, wanted);
    const member: Pick<PlayableSource, "container"> = whole
      ? {}
      : rom !== undefined && /\.(zip|7z)$/i.test(file.name) && file.set.startsWith("Redump/")
        ? { container: { format: "", volumes: [], member: rom.name } }
        : memberOf(file.name, wanted);
    // The member is part of the id: Ether caches what a source id served, so an id that stayed the
    // same when the zip began to be unwrapped kept serving the zip.
    const inside = member.container === undefined ? "" : `#${member.container.member ?? member.container.memberIndex}`;
    return {
      id: `${KEY}:${infoHash}:${file.name}${inside}`,
      origin: "release",
      pattern: "release",
      mime: whole ? (/\.7z$/i.test(file.name) ? "application/x-7z-compressed" : "application/zip") : "application/octet-stream",
      label: file.name,
      // The magnet names the set, and `file` selects the member inside it. Both are
      // Ether's field names, not ours. **`infoHash` too**: Ether's debrid checks and acquires by
      // it and does not parse it out of the magnet, so a release without it failed live with
      // `has no info hash` (contract, playable sources).
      // Never `fileHint`: Ether reads it as a member inside the selected zip (below, in the tests).
      release: { magnet: set.magnet, infoHash, file: torrentFile(file), ...(set.files > 0 ? { fileCount: set.files } : {}) },
      ...member,
      ...declaredFor(expected, {}),
    };
  }

  /**
   * The catalogue build's harvested page SHA-1s for a platform (`minerva-digests.ts`), by set and file
   * name. Empty when there is no source or the platform has none; a file that cannot be had is said in
   * `reasons` and the index is built without them, as before the harvest.
   */
  private async pageDigests(platformSlug: string, reasons: string[]): Promise<Map<string, Map<string, string>>> {
    const bySet = new Map<string, Map<string, string>>();
    if (this.digestSource === null) return bySet;
    let digests: MinervaDigest[] | null;
    try {
      digests = await this.digestSource.digests(platformSlug);
    } catch (caught) {
      reasons.push(`${KEY}: the catalogue's page SHA-1s for ${platformSlug} could not be read: ${caught instanceof Error ? caught.message : String(caught)}`);
      return bySet;
    }
    for (const [set, name, , sha1] of digests ?? []) {
      (bySet.get(set) ?? bySet.set(set, new Map()).get(set)!).set(name, sha1);
    }
    return bySet;
  }

  /**
   * The loose files among a title's name candidates whose own SHA-1, as their Minerva page names it, is
   * one the catalogue accepts. At most {@link PAGE_READS} pages are read, only for a file no DAT covers
   * (a DAT's digest is the member's, read without a fetch) and served unopened (a page's SHA-1 is the
   * file's, not an archive member's; a DOS game is its ZIP, `wholeFile`), and only with {@link PAGE_READ_MS} to spare before the deadline.
   */
  private async pageVerified(platformSlug: string, found: readonly MinervaFile[], wanted: string, expected: Expected | undefined, deadlineAt?: number): Promise<MinervaFile[]> {
    const accepted = acceptedSha1s(expected);
    if (accepted.length === 0) return [];
    // A file whose SHA-1 the catalogue build harvested is known already (`byDigest`): its page says no more.
    const candidates = found
      .filter((file) => file.id !== undefined && file.dat === undefined && file.sha1 === undefined && (!/\.(zip|7z|rar)$/i.test(file.name) || wholeFile(platformSlug, file.name, wanted)))
      .slice(0, PAGE_READS);
    const verified: MinervaFile[] = [];
    for (const file of candidates) {
      const left = deadlineAt === undefined ? PAGE_READ_MS : deadlineAt - Date.now() - 500;
      if (left < 1_000) break;
      const digests = await readFileDigests(this.host, originOf(this.descriptor.baseUrl), file.id!, Math.min(PAGE_READ_MS, left)).catch(() => null);
      if (digests !== null && digests.name === file.name && accepted.includes(digests.sha1)) verified.push(file);
    }
    return verified;
  }

  /**
   * Release sources for a title on one platform, plus the reason when there are none.
   *
   * Every failure carries a sentence: "not enabled", "no set for this platform", "the set
   * could not be read" and "that title is not in these sets" are different answers, and a
   * bare empty list would make them indistinguishable to whoever is looking at a tap that
   * did nothing.
   */
  async release(
    request: { title: string; wanted?: string; platformSlug: string; expected?: Expected },
    options: { deadlineAt?: number; limit?: number; fetch?: boolean } = {},
  ): Promise<{ sources: PlayableSource[]; reasons: string[]; pending?: true }> {
    const title = (request.title ?? "").trim();
    const wanted = (request.wanted ?? "").trim();
    if (title === "" && wanted === "") {
      return { sources: [], reasons: [`${KEY}: no title to look for`] };
    }
    if (request.platformSlug === "") {
      return {
        sources: [],
        reasons: [`${KEY}: the item carries no platform, and this index is per platform`],
      };
    }

    const { index, reasons, needsFetch } = await this.ensureIndex(request.platformSlug, options);
    if (index === null) return { sources: [], reasons, ...(needsFetch === true && options.fetch === false ? { pending: true as const } : {}) };
    if (index.files.length === 0) {
      return {
        sources: [],
        reasons: [...reasons, `${KEY}: no files are indexed for ${request.platformSlug}`],
      };
    }

    const limit = Math.max(1, options.limit ?? 3);
    const sources: PlayableSource[] = [];
    const offer = (file: MinervaFile, rom?: DatRom): void => {
      try {
        sources.push(this.source(index, file, wanted, rom, request.expected));
      } catch (caught) {
        reasons.push(`${KEY}: ${file.name}: ${caught instanceof Error ? caught.message : String(caught)}`);
      }
    };
    // **What checks the bytes**: Ether, against what each source declares (ether#642).
    const checked =
      Object.keys(declaredDigests(request.expected)).length > 0
        ? "each declares the catalogue's digest and size, which Ether checks against the served file, " +
          "refusing a different dump and trying the next source"
        : "the catalogue has no digest to declare, so Ether cannot check the bytes";

    // **By the catalogue's digest first, whatever the file is called.** The DAT names the dump each
    // file holds, so a match is the catalogue's file under any title; measured on Virtual Boy, the
    // catalogue's `red alarm (japan).bin` is No-Intro's `Red Alarm (Japan).vb` byte for byte.
    const matched: Array<{ file: MinervaFile; rom: DatRom }> = [];
    for (const file of index.files) {
      const rom = datMatch(file, request.expected);
      if (rom) matched.push({ file, rom });
    }
    if (matched.length > 0) {
      for (const { file, rom } of matched.slice(0, limit)) offer(file, rom);
      if (sources.length > 0) {
        reasons.push(
          `${sources.length} minerva release source(s) whose DAT entry has the catalogue's digest; ` +
            `Ether's debrid streams them, and ${checked}`,
        );
        return { sources, reasons };
      }
    }

    // **By Minerva's own SHA-1 of a loose file, as the catalogue build harvested it** (`minerva-digests.ts`):
    // the catalogue's file under any name in any set, known with no page read, so a play spends nothing
    // on it. Ether checks the served bytes against the same SHA-1 again.
    const accepted = acceptedSha1s(request.expected);
    const harvested = accepted.length === 0 ? [] : index.files.filter((file) => file.sha1 !== undefined && accepted.includes(file.sha1));
    for (const file of harvested.slice(0, limit)) offer(file);
    if (sources.length > 0) {
      reasons.push(`${sources.length} minerva release source(s) whose own SHA-1, read from Minerva's file page by the catalogue build, is the catalogue's; Ether's debrid streams them, and ${checked}`);
      return { sources, reasons };
    }

    const found = this.find(index, title, wanted);

    // **By Minerva's own SHA-1 of a loose file**, read from its page (`readFileDigests`): a file the
    // catalogue's SHA-1 names is the catalogue's file whatever it is called or whichever set holds it,
    // so it is served on its checksum, which Ether checks again. Measured 2026-12-18: 18 of 20 sampled
    // ISOs of the two GameCube sets r-Roms links on Minerva are Redump's dumps byte for byte, most of
    // them named without a region (`Evolution Skateboarding.iso`), which the trusted match refuses.
    const byPage = await this.pageVerified(request.platformSlug, found, wanted, request.expected, options.deadlineAt);
    for (const file of byPage) offer(file);
    if (sources.length > 0) {
      reasons.push(`${sources.length} minerva release source(s) whose own SHA-1 on Minerva's file page is the catalogue's; Ether's debrid streams them, and ${checked}`);
      return { sources, reasons };
    }

    // **No checksum known to match, so a confident name match** (ADR-0049): every Minerva set comes
    // from r-Roms, which the owner trusts, so a file whose name is confidently the catalogued game's
    // is offered without the catalogue's checksum, which Ether would refuse it by. Known before a byte
    // is fetched: the DAT says whether a checksum matches, and a set it does not cover (Minerva's
    // GameCube and Wii sets are RVZ) is matched by name at once.
    const catalogue = { title, rom: wanted || title, platformSlug: request.platformSlug };
    const byName = found.filter((file) =>
      /\.(zip|7z|rar)$/i.test(file.name) ? trustedArchive(catalogue, file.name) === null : trustedMatch(catalogue, file.name) === null,
    );
    if (byName.length > 0) {
      const whole: string[] = [];
      for (const file of byName.slice(0, limit)) {
        try {
          const offered = this.trustedSource(index, file, wanted, request.platformSlug);
          if (offered === null) whole.push(file.name);
          else sources.push(offered);
        } catch (caught) {
          reasons.push(`${KEY}: ${file.name}: ${caught instanceof Error ? caught.message : String(caught)}`);
        }
      }
      if (whole.length > 0) {
        reasons.push(
          `${KEY}: ${whole.join(", ")} ${whole.length === 1 ? "matches" : "match"} by name in a set r-Roms names, but would be served ` +
            `as another file than ${wanted || title}, which the listing names, so ${whole.length === 1 ? "it is" : "they are"} not offered (ADR-0070)`,
        );
      }
      if (sources.length > 0) {
        reasons.push(
          `${sources.length} minerva release source(s) matched by name in a set r-Roms names, served without the ` +
            "catalogue's checksum: no DAT entry has it (ADR-0049)",
        );
        return { sources, reasons };
      }
    }

    // **A file the DAT says is another dump is never offered** under the catalogue's checksum. It is the same title, often the same
    // name but for a tag, and serving it as the catalogue's file is the near-match substitution the
    // matching rules forbid: measured live, a `(Proto 2)` was served for a catalogue
    // entry whose file is a different prototype. A file the DAT does not list stays a last resort.
    const other = found.filter((file) => datMatch(file, request.expected) === null);
    // **Nor a file named for another region** (#2): `find` keys names without their region, so a
    // `(Japan).zip` that names no language has the very key of the catalogue's `… (USA)`, and was
    // offered for it; Ether's digest check refused it, and the play ended in 503 rather than reach a
    // source that holds the catalogue's release. The region rule is the trusted match's.
    const elsewhere = found.filter((file) => datMatch(file, request.expected) !== null && foreignRegions(catalogue, file.name).length > 0);
    const unknown = found.filter((file) => datMatch(file, request.expected) !== null && !elsewhere.includes(file));
    if (other.length > 0) {
      reasons.push(
        `${KEY}: ${other.map((file) => file.name).join(", ")} ${other.length === 1 ? "is" : "are"} ` +
          "a different dump by the set's DAT, so not offered",
      );
    }
    if (elsewhere.length > 0) {
      reasons.push(
        `${KEY}: ${elsewhere.map((file) => file.name).join(", ")} ${elsewhere.length === 1 ? "names" : "name"} ` +
          "another region than the catalogue's, so not offered",
      );
    }
    if (unknown.length === 0) {
      return {
        sources: [],
        reasons: [
          ...reasons,
          found.length === 0
            ? `${KEY}: no file named ${title || wanted} among the ${index.files.length} file(s) ` +
              `indexed for ${request.platformSlug} from ${index.sets.length} set(s)`
            : `${KEY}: no file for ${title || wanted} is the catalogue's dump`,
        ],
      };
    }

    // **Still only when no file matched by digest.** An unknown file that declares the catalogue's
    // digest is safe to offer — a wrong dump is refused before a byte is served — but matched files
    // stay first: a fallback that opens after a digest mismatch is not saved as the item's
    // resolution, so a wrong file ahead of the right one would be re-tried on every play.
    for (const file of unknown.slice(0, limit)) offer(file);
    if (sources.length > 0) {
      // Said out loud: the operator's debrid resolves this torrent, the plugin never holds the
      // bytes, and no DAT entry says these are the catalogue's file.
      reasons.push(
        `${sources.length} minerva release source(s); these are streamed from a torrent by ` +
          `Ether's debrid, no DAT entry says they are the catalogue's file, and this plugin has NOT ` +
          `verified them: ${checked}`,
      );
    }
    return { sources, reasons };
  }
}

/** Two partial indexes as one, sets and files in the descriptor's order (`ensureIndex`). */
export function mergeIndexes(prior: MinervaIndex, next: MinervaIndex, paths: readonly string[]): MinervaIndex {
  const rank = (path: string): number => {
    const at = paths.indexOf(path);
    return at < 0 ? paths.length : at;
  };
  const sets = [...prior.sets, ...next.sets.filter((set) => !prior.attempted.includes(set.path))];
  sets.sort((a, b) => rank(a.path) - rank(b.path));
  const files = [...prior.files, ...next.files.filter((file) => !prior.attempted.includes(file.set))];
  // Stable: files keep their listing order within a set.
  files.sort((a, b) => rank(a.set) - rank(b.set));
  const attempted = [...prior.attempted, ...next.attempted.filter((path) => !prior.attempted.includes(path))];
  attempted.sort((a, b) => rank(a) - rank(b));
  return {
    ...next,
    sets,
    files,
    unreadable: [...prior.unreadable, ...next.unreadable.filter((entry) => !prior.attempted.includes(entry.set))],
    attempted,
    builtAt: prior.builtAt,
    ...(prior.unread === true || next.unread === true ? { unread: true as const } : {}),
  };
}
