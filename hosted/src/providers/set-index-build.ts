// A platform's set index, built a set at a time and resumed across calls (ADR-0023).
//
// **Why resumable.** A set index is one archive.org search plus one `/metadata` read per set, and
// Ether's host calls are synchronous (`internal/plugins/wasm/js.go`, `servicePrelude`: every service
// is `__ether_host(name, args)`), so those reads cannot overlap. Measured from here against the real
// archive.org: `arcade` is 35 searched sets plus 22 from r-Roms, 41 s of metadata reads one after
// another before any guest work; PlayStation is 100 sets and 62 s. Built in one call, that held a
// job seat for the whole of it — inside a play's preparation, while the viewer waited on
// "preparing". Built here, any job can take a slice of it: the Build right after it publishes a
// platform, maintenance, the owner's Index action, or a play.
//
// **A play stops at its title.** The index is keyed by name, so whether a set holds a game is known
// the moment that set is read. A play's preparation reads sets in order until one holds its title,
// then publishes the lookup buckets of what it has read as a *partial* index (`publish` with
// `partial`), and the resolver answers from those. Building only the bucket the title hashes to
// would not help: which archives fall in that bucket is only known after reading every set, so the
// reads — the cost — would be the same. Stopping at the first set that holds the title is what cuts
// the reads.
//
// **State.** One KV record per platform (`buildKey`) holds the set list, discovered once, and for
// each set read either the blob of its keyed archives or why it could not be read. Each set's part
// is its own blob, written once; the record is rewritten after each set (a few kilobytes). The parts
// are assembled when the last set is read, and the record is deleted. Two jobs may advance the same
// platform at once (a play does not wait for a claim); each merges the other's parts before it
// writes, so the worst case is a set read twice.

import type { Host, KvService } from "../host.ts";
import { utf8Decode } from "../sources/bytes.ts";
import type { BlobStore } from "../sources/blob.ts";
import {
  CollectionIndexer,
  MAX_COMMUNITY_SETS,
  SEARCH_ROWS,
  archivesOf,
  likelyCopy,
  isZip,
  loosesOf,
  type LooseTuple,
  type PackedTuple,
  setDate,
  type ArchiveTuple,
  type BuiltWithout,
  type SetPart,
  type SetSource,
  type SkipCensus,
} from "./collections.ts";
import type { SetFinder } from "./roles.ts";
// @full-only
import { SOFTWARE_LIBRARY } from "../sources/software-library.ts";
// @end-full
import type { LibraryFile, LibrarySource } from "../sources/software-library.ts";
import { XISO_SETS } from "../sources/xiso.ts";
import { inFolder } from "./roles.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { DAT_PACKS, PACK_ARCHIVES_PER_SET, PACK_LISTING_MS, PACK_PLATFORMS, PACK_SETS, UNOPENED_PACKS, datPackZips, looseMember, type PackMember } from "./packs.ts";


/**
 * How long a build in progress is resumed rather than started over.
 *
 * The set list is the search's answer at the time it began, so a build left for a day is begun
 * again: a set republished since would otherwise be read under its old identifier. A day matches
 * how long a file listing is trusted (`files-cache.ts`).
 */
export const BUILD_STALE_MS = 24 * 60 * 60 * 1000;

const BUILD_PREFIX = "collections:build:v1:";

export function buildKey(slug: string): string {
  return `${BUILD_PREFIX}${slug}`;
}

/** One set of the list, and what reading it left. */
interface SetEntry {
  id: string;
  /** `publicdate` from the search row; "" for a set the search did not return. */
  date: string;
  /** `files_count`, when archive.org reported one: the read order is biggest first. */
  files?: number;
  /** The one folder of an item of several systems that is this platform's (`RRomsSet.folder`): only its files are read. */
  folder?: string;
  /**
   * One DAT ZIP of a multi-system item (`DAT_PACKS`, ADR-0108), and its size: this entry reads that ZIP
   * alone, as a pack. An item holds hundreds, so each is its own entry and the build resumes between them.
   */
  zip?: string;
  zipSize?: number;
  /** The blob of its keyed archives (`PartBlob`), "" when it had none worth indexing. */
  ref?: string;
  archives?: number;
  skipped?: SkipCensus;
  /** Why it could not be read. Not retried in this build: the item is gone or too large. */
  failed?: string;
  /** How many of its archives were packs read member by member (ADR-0041). */
  packs?: number;
  /**
   * The platform's Software Library (ADR-0077), read from the built catalogue rather than archive.org:
   * its part holds files of many items. The number of files once read.
   */
  library?: number;
}

/**
 * Where a platform's set list came from: archive.org's search, the search and the r-Roms list, or the list
 * alone when the search returned nothing. The last is the one that goes stale.
 */
type SetOrigin = "search" | "search+seed" | "seed";

interface BuildRecord {
  v: 1;
  startedAt: number;
  origin: SetOrigin;
  /** Sets the r-Roms list named past `MAX_COMMUNITY_SETS`; non-zero means the index is incomplete. */
  capped: number;
  sets: SetEntry[];
  without?: BuiltWithout[];
}

/** A part blob: one set's archives, as `archivesOf` keyed them, and its loose files with digests. */
interface PartBlob {
  archives: ArchiveTuple[];
  /** `loosesOf` (ADR-0032). Absent for a set with none. */
  loose?: LooseTuple[];
  /** Its packs' loose members, by CRC-32 and size (ADR-0100). Absent for a set with none. */
  packed?: PackedTuple[];
  /** A Software Library part's files, each in its own item (ADR-0077). */
  items?: LibraryFile[];
}

/** What one call of {@link advanceSetIndex} did. */
export type IndexAdvance =
  /** Every set is read and the index is published whole. */
  | { state: "complete"; archives: number; sets: number; summary: string }
  /** A wanted title was found; a partial index with it is published, and the build goes on later. */
  | { state: "found"; read: number; total: number; summary: string }
  /** Out of time with sets left to read; the next call resumes. */
  | { state: "partial"; read: number; total: number; summary: string }
  /** Nothing to build from: the search failed and no curated list answered. Nothing is published. */
  | { state: "failed"; summary: string };

export interface AdvanceOptions {
  provider: SetSource;
  blobs: BlobStore;
  /** The platform's label, which the set search phrases. */
  label: string;
  /** Stop starting new set reads at this time. At least one set is read per call. */
  deadlineAt: number;
  /**
   * Stop when a set holds a confident copy of this item (`likelyCopy`), and publish what was
   * read. `keys` are its lookup keys (`wantedKeys`); `names` the catalogue's names for it.
   */
  want?: { keys: readonly string[]; names: readonly string[] };
  /** The r-Roms index, when the operator has it on. */
  curated?: SetFinder;
  /** The platform's Software Library copies (ADR-0077), from the built catalogue. */
  library?: LibrarySource;
  now?: () => number;
  /** Called after each set read, so a long slice can renew its lease and claim. */
  onSet?: () => Promise<void>;
}

function readRecord(raw: string | null): BuildRecord | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BuildRecord>;
    if (parsed.v !== 1 || typeof parsed.startedAt !== "number" || !Array.isArray(parsed.sets)) return null;
    return {
      v: 1,
      startedAt: parsed.startedAt,
      origin: parsed.origin === "seed" || parsed.origin === "search+seed" ? parsed.origin : "search",
      capped: typeof parsed.capped === "number" ? parsed.capped : 0,
      sets: parsed.sets.filter((entry): entry is SetEntry => typeof (entry as SetEntry)?.id === "string"),
    };
  } catch {
    return null;
  }
}

/** An entry's identity in the list: its item, and its DAT ZIP when it reads one. */
function entryKey(entry: SetEntry): string {
  return entry.zip === undefined ? entry.id : `${entry.id}/${entry.zip}`;
}

function settled(entry: SetEntry): boolean {
  return entry.ref !== undefined || entry.failed !== undefined;
}

/** A build in progress for `slug`, or null. */
export async function buildInProgress(kv: KvService, slug: string): Promise<{ read: number; total: number; startedAt: number } | null> {
  const record = readRecord(await kv.get(buildKey(slug)));
  if (record === null) return null;
  return { read: record.sets.filter(settled).length, total: record.sets.length, startedAt: record.startedAt };
}

/**
 * The sets to read for a platform: archive.org's search for its collections, then the r-Roms list.
 *
 * Identifiers only, so the reads can be spread over calls. The search leads because it is current; the list
 * adds what no query phrases (about 19% of its sets, measured). `null` when the search failed and
 * no curated list answered — an outage must not be recorded as a platform with no sets.
 */
async function discover(
  provider: SetSource,
  slug: string,
  label: string,
  curated: SetFinder | undefined,
  library: LibrarySource | undefined,
  inline: Map<string, ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>>,
  /** Whether the install has an archive.org account, without which a signed-in users' item is not read. */
  account = false,
): Promise<{ sets: SetEntry[]; origin: SetOrigin; capped: number; without: BuiltWithout[] } | null> {
  const sets: SetEntry[] = [];
  const seen = new Set<string>();
  let searchFailed = false;
  let searched = 0;
  try {
    if (provider.setIds !== undefined) {
      for (const item of await provider.setIds(label, { rows: SEARCH_ROWS })) {
        if (seen.has(item.identifier)) continue;
        seen.add(item.identifier);
        sets.push({ id: item.identifier, date: item.publicDate ?? "", ...(typeof item.filesCount === "number" ? { files: item.filesCount } : {}) });
      }
    } else {
      // A source without an identifier-only search (a test's fake) answers with file lists; they
      // are kept for this call rather than fetched again.
      for (const item of await provider.sets(label, { rows: SEARCH_ROWS })) {
        if (seen.has(item.identifier)) continue;
        seen.add(item.identifier);
        inline.set(item.identifier, item.files);
        sets.push({ id: item.identifier, date: item.publicDate ?? "" });
      }
    }
  } catch {
    searchFailed = true;
  }
  searched = sets.length;
  if (sets.length > MAX_COMMUNITY_SETS) sets.length = MAX_COMMUNITY_SETS;

  let capped = 0;
  let curatedAnswered = false;
  if (curated !== undefined) {
    try {
      const named = await curated.setsFor(slug, "archive_org");
      curatedAnswered = true;
      let added = 0;
      for (const entry of named) {
        if (seen.has(entry.id)) {
          // The search found the item too: it is still read for this platform's folder alone.
          const found = sets.find((set) => set.id === entry.id);
          if (found !== undefined && entry.folder !== undefined) found.folder = entry.folder;
          continue;
        }
        if (added >= MAX_COMMUNITY_SETS) {
          capped += 1;
          continue;
        }
        seen.add(entry.id);
        sets.push({ id: entry.id, date: "", ...(entry.folder === undefined ? {} : { folder: entry.folder }) });
        added += 1;
      }
    } catch {
      // An unreadable r-Roms index must not fail the platform: the search still contributes.
    }
  }
  // **The owner's XISO sets** (`XISO_SETS`, ADR-0070 amended 2026-12-18): trusted though r-Roms names
  // none of them, and two of them no search finds.
  for (const id of XISO_SETS[slug] ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    sets.push({ id, date: "" });
  }
  if (searchFailed && !(curatedAnswered && sets.length > 0)) return null;
  // **Multi-system items' DAT ZIPs** (`DAT_PACKS`, ADR-0108): each of the platform's ZIPs an entry of its
  // own, read as a pack. The item's whole-item entry, if a search found it, would only read it as archives.
  // Only a source that reads a ZIP's directory can open them, so no other lists them.
  const without: BuiltWithout[] = searchFailed ? ["search"] : [];
  for (const pack of provider.directory === undefined ? [] : (DAT_PACKS[slug] ?? [])) {
    if (pack.account === true && !account) {
      if (!without.includes("account")) without.push("account");
      continue;
    }
    let files: ReadonlyArray<{ name: string; size: number | null }>;
    try {
      files = await provider.files(pack.id);
    } catch {
      continue; // gone or unreachable: the rest of the platform still builds
    }
    const whole = sets.findIndex((entry) => entry.id === pack.id && entry.zip === undefined);
    if (whole >= 0) sets.splice(whole, 1);
    for (const file of datPackZips(pack, files)) {
      if (!(file.size !== null && file.size > 0)) continue;
      sets.push({ id: pack.id, date: "", files: 1, zip: file.name, zipSize: file.size });
    }
  }
  // Read like a set, last: its copies are proven by SHA-1 alone, and a set's own copy of a game is
  // preferred (`publish` keeps the first file of each SHA-1, dated sets first).
  // @full-only
  if (library !== undefined && SOFTWARE_LIBRARY[slug] !== undefined) sets.push({ id: libraryId(slug), date: "", files: 0 });
  // @end-full

  // The curated sets arrive without a search row, so their sizes are asked for in one search.
  const uncounted = sets.filter((entry) => entry.files === undefined).map((entry) => entry.id);
  if (uncounted.length > 0 && provider.fileCounts !== undefined) {
    try {
      const counts = await provider.fileCounts(uncounted);
      for (const entry of sets) {
        const count = counts.get(entry.id);
        if (entry.files === undefined && count !== undefined) entry.files = count;
      }
    } catch {
      // Unordered is still correct; only a play's early stop comes later.
    }
  }
  return {
    sets: readOrder(sets),
    origin: searched === 0 ? "seed" : sets.length > searched ? "search+seed" : "search",
    capped,
    without,
  };
}

/**
 * The most files a set's `/metadata` can list and still fit `http.fetch`'s 10 MiB.
 *
 * Measured: a listing costs about 320 bytes a file (`example-mame-merged`, 14,782 files in 4.06 MB), and
 * `example-mame-chds` lists 60,149 files in 19.5 MB, which the host refuses after
 * downloading 10 MiB of it. Such a set is read last, so a play does not wait for it first.
 */
const LISTABLE_FILES = 30_000;

/**
 * The order sets are read in: **biggest first**, a set too big to list last, unknown sizes between.
 *
 * Only a play's early stop depends on it (the published index orders sets newest first whatever
 * order they were read in). A full No-Intro or Redump set holds most of a platform, so reading it
 * first both finds a title soonest and finds it in the canonical set: measured on the captured
 * Super Nintendo search, the first row was a 93-file Wii U pack and the No-Intro sets of 4,000 files
 * were rows 2, 4 and 6.
 */
function readOrder(sets: SetEntry[]): SetEntry[] {
  const rank = (entry: SetEntry): number =>
    entry.files === undefined ? 0.5 : entry.files > LISTABLE_FILES ? -1 : entry.files;
  return sets
    .map((entry, position) => ({ entry, position }))
    .sort((a, b) => rank(b.entry) - rank(a.entry) || a.position - b.position)
    .map((item) => item.entry);
}

/**
 * Write this call's record, keeping any part another job wrote meanwhile.
 *
 * KV has no compare-and-swap, so two jobs advancing one platform each read the record, read a set,
 * and write. Merging the other's parts first means neither erases the other's work; at worst both
 * read the same set. A record the other job already finished and deleted is not brought back.
 */
async function saveRecord(kv: KvService, slug: string, mine: BuildRecord, finished: boolean): Promise<BuildRecord> {
  const theirs = readRecord(await kv.get(buildKey(slug)));
  if (theirs !== null && theirs.startedAt === mine.startedAt) {
    const byId = new Map(theirs.sets.map((entry) => [entryKey(entry), entry]));
    for (let i = 0; i < mine.sets.length; i += 1) {
      const other = byId.get(entryKey(mine.sets[i]!));
      if (!settled(mine.sets[i]!) && other !== undefined && settled(other)) mine.sets[i] = other;
    }
  }
  if (!finished) await kv.put(buildKey(slug), JSON.stringify(mine));
  return mine;
}

/** Sets whose file lists are fetched together: Ether's per-origin limit (ether#703). */
const SET_BATCH = 6;

/**
 * DAT ZIPs whose directories are read together: two rounds of Ether's six requests to one origin, so one
 * slow answer holds up few others. At 128 KiB each, far under `http.fetchMany`'s 10 MiB for all answers.
 */
const DAT_ZIP_BATCH = 12;

/**
 * A pack's archives replaced by their members (ADR-0041), each named `<pack>/<member>` and keyed by its
 * own name, so `archiveUrl` is archive.org's extraction of that one member. A pack whose listing
 * fails, or lists no archive, stays indexed as itself, as before. Mutates `entry` and `skipped`.
 *
 * **A loose member is a copy by its CRC-32 and size** (ADR-0100): a ZIP of loose carts holds no
 * per-game archive to find by name, and its files are named however the uploader named them, so each
 * with the CRC-32 its pack's directory gives is kept in `packed`, which a play reads out of the pack
 * by range. A ZIP pack only: a member of a 7z or RAR pack cannot be read by range.
 */
async function openPacks(
  entry: SetEntry,
  archives: readonly ArchiveTuple[],
  skipped: SkipCensus,
  members: (identifier: string, archive: string) => Promise<readonly PackMember[]>,
): Promise<{ archives: ArchiveTuple[]; packed: PackedTuple[] }> {
  const out: ArchiveTuple[] = [];
  const packed: PackedTuple[] = [];
  for (const archive of archives) {
    let listed: readonly PackMember[] = [];
    try {
      listed = await members(entry.id, archive[0]);
    } catch {
      listed = []; // unlisted: the pack itself stays
    }
    const loose = isZip(archive[0])
      ? listed.flatMap((member): PackedTuple[] =>
          looseMember(member.name) && member.crc32 !== undefined && member.size > 0 ? [[`${archive[0]}/${member.name}`, member.size, member.crc32]] : [],
        )
      : [];
    for (const member of loose) packed.push(member);
    const inside = archivesOf(listed.map((member) => ({ name: `${archive[0]}/${member.name}`, size: member.size })));
    if (inside.archives.length === 0) {
      out.push(archive);
      if (loose.length > 0) entry.packs = (entry.packs ?? 0) + 1;
      continue;
    }
    for (const member of inside.archives) out.push(member);
    skipped.zip += inside.skipped.zip;
    skipped.sevenZip += inside.skipped.sevenZip;
    skipped.rar += inside.skipped.rar;
    skipped.other += inside.skipped.other;
    entry.packs = (entry.packs ?? 0) + 1;
  }
  return { archives: out, packed };
}

/** Whether a pack platform's set is one of packs, each holding many games, rather than of games (ADR-0041). */
function readInside(id: string, archives: readonly ArchiveTuple[]): boolean {
  // This edition names no pack: a few dozen archives of 20 MB each, on a machine of small games, are packs too.
  // @marketplace if (archives.length <= 24 && archives.reduce((sum, [, size]) => sum + (size ?? 0), 0) >= archives.length * 20_000_000) return true;
  return archives.length <= PACK_ARCHIVES_PER_SET || PACK_SETS.has(id);
}

/**
 * Read one set and store its part. Mutates `entry`.
 *
 * `packs` is `"open"` to read a small set's archives inside (ADR-0041), `"later"` when this call has
 * too little time left for a listing: a set that turns out to be a pack is then left unread, and
 * `"later"` returned, so the next call reads it first.
 */
async function readSet(
  entry: SetEntry,
  provider: SetSource,
  blobs: BlobStore,
  slug: string,
  inline: Map<string, ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>>,
  packs: "no" | "open" | "later" = "no",
  library?: LibrarySource,
  listed?: readonly PackMember[],
): Promise<ArchiveTuple[] | "later"> {
  if (entry.id === libraryId(slug)) return await readLibrary(entry, blobs, slug, library);
  if (entry.zip !== undefined) return await readDatZip(entry, provider, blobs, slug, packs, listed);
  let files: ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>;
  try {
    files = inline.get(entry.id) ?? (await provider.files(entry.id));
  } catch (caught) {
    entry.failed = caught instanceof Error ? caught.message.slice(0, 200) : String(caught).slice(0, 200);
    return [];
  }
  // An item of several systems (a TOSEC-ISO item) is read for this platform's folder alone.
  files = inFolder(files, entry.folder);
  const read = archivesOf(files);
  const skipped = read.skipped;
  let archives = read.archives;
  let packed: PackedTuple[] = [];
  if (packs !== "no" && provider.members !== undefined && archives.length > 0 && readInside(entry.id, archives)) {
    if (packs === "later") return "later";
    ({ archives, packed } = await openPacks(entry, archives, skipped, provider.members.bind(provider)));
  }
  const loose = loosesOf(files, slug);
  entry.skipped = skipped;
  entry.archives = archives.length;
  entry.ref =
    archives.length === 0 && loose.length === 0 && packed.length === 0
      ? ""
      : await blobs.putText(
          `collections-${slug}-set.json`,
          JSON.stringify({ archives, ...(loose.length === 0 ? {} : { loose }), ...(packed.length === 0 ? {} : { packed }) } satisfies PartBlob),
        );
  return archives;
}

/**
 * Read one DAT ZIP of a multi-system item as a pack (ADR-0108), from its own directory: no listing by
 * archive.org first, since a loose member needs the CRC-32 only the directory gives. Mutates `entry`.
 */
async function readDatZip(
  entry: SetEntry,
  provider: SetSource,
  blobs: BlobStore,
  slug: string,
  packs: "no" | "open" | "later",
  /** Its members when they were read with other ZIPs' (`SetSource.directories`). */
  listed?: readonly PackMember[],
): Promise<ArchiveTuple[] | "later"> {
  const read = archivesOf([{ name: entry.zip!, size: entry.zipSize ?? null }]);
  let archives = read.archives;
  let packed: PackedTuple[] = [];
  const directory = listed !== undefined ? async () => listed : (provider.directory ?? provider.members)?.bind(provider);
  if (packs !== "no" && directory !== undefined && archives.length > 0) {
    if (packs === "later") return "later";
    ({ archives, packed } = await openPacks(entry, archives, read.skipped, directory));
    // A ZIP that could not be listed matches no game as itself: it is not kept.
    if (entry.packs === undefined) archives = [];
  }
  entry.skipped = read.skipped;
  entry.archives = archives.length;
  entry.ref =
    archives.length === 0 && packed.length === 0
      ? ""
      : await blobs.putText(`collections-${slug}-set.json`, JSON.stringify({ archives, ...(packed.length === 0 ? {} : { packed }) } satisfies PartBlob));
  return archives;
}

/** The set list's entry for a platform's Software Library: not an archive.org identifier. */
function libraryId(slug: string): string {
  // @full-only
  return `softwarelibrary:${slug}`;
  // @end-full
  // @marketplace return `library:${slug}`;
}

/** Read a platform's Software Library files into a part of their own. Mutates `entry`. */
async function readLibrary(entry: SetEntry, blobs: BlobStore, slug: string, library: LibrarySource | undefined): Promise<ArchiveTuple[]> {
  let items: LibraryFile[] | null = null;
  try {
    items = library === undefined ? null : await library.files(slug);
  } catch (caught) {
    entry.failed = caught instanceof Error ? caught.message.slice(0, 200) : String(caught).slice(0, 200);
    return [];
  }
  entry.skipped = { zip: 0, sevenZip: 0, rar: 0, other: 0 };
  entry.archives = 0;
  entry.library = items?.length ?? 0;
  entry.ref = items === null || items.length === 0 ? "" : await blobs.putText(`collections-${slug}-library.json`, JSON.stringify({ archives: [], items } satisfies PartBlob));
  return [];
}

/** A Software Library part as the sets it is: one per item, undated, each holding its loose files. */
function libraryParts(items: readonly LibraryFile[]): SetPart[] {
  const byItem = new Map<string, LooseTuple[]>();
  for (const [identifier, name, size, sha1] of items) {
    const loose = byItem.get(identifier) ?? [];
    loose.push([name, size, sha1]);
    byItem.set(identifier, loose);
  }
  return [...byItem].map(([identifier, loose]) => ({ identifier, published: "", archives: [], skipped: { zip: 0, sevenZip: 0, rar: 0, other: 0 }, loose }));
}

/** Every read set's part, loaded. A part whose blob is gone is un-read in `record`, and `null` returned. */
async function loadParts(record: BuildRecord, blobs: BlobStore): Promise<SetPart[] | null> {
  const parts: SetPart[] = [];
  let lost = false;
  for (const entry of record.sets) {
    if (entry.ref === undefined) continue;
    let archives: ArchiveTuple[] = [];
    let loose: LooseTuple[] = [];
    let packed: PackedTuple[] = [];
    let items: LibraryFile[] = [];
    if (entry.ref !== "") {
      try {
        const part = JSON.parse(utf8Decode(await blobs.read(entry.ref))) as PartBlob;
        archives = part.archives;
        if (!Array.isArray(archives)) throw new Error("not a part");
        loose = Array.isArray(part.loose) ? part.loose : [];
        packed = Array.isArray(part.packed) ? part.packed : [];
        items = Array.isArray(part.items) ? part.items : [];
      } catch {
        // Evicted from the blob cache between calls: read the set again.
        delete entry.ref;
        delete entry.archives;
        delete entry.skipped;
        delete entry.library;
        lost = true;
        continue;
      }
    }
    if (items.length > 0) {
      for (const part of libraryParts(items)) parts.push(part);
      continue;
    }
    parts.push({
      identifier: entry.id,
      published: setDate(entry.id, entry.date === "" ? null : entry.date),
      archives,
      skipped: entry.skipped ?? { zip: 0, sevenZip: 0, rar: 0, other: 0 },
      loose,
      ...(packed.length === 0 ? {} : { packed }),
    });
  }
  return lost ? null : parts;
}

/**
 * Read sets of `slug`'s index until the deadline, a wanted title, or the end; publish accordingly.
 *
 * Resumes a build in progress. With `want`, a set holding one of those keys ends the call with a
 * partial index published from every set read so far — unless the platform already has a complete
 * index (a rebuild), which stays in place until the rebuild finishes.
 */
export async function advanceSetIndex(host: Host, slug: string, options: AdvanceOptions): Promise<IndexAdvance> {
  const now = options.now ?? Date.now;
  const kv = host.kv;
  const inline = new Map<string, ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }>>();
  const indexer = new CollectionIndexer(kv, { blobs: options.blobs });

  let record = readRecord(await kv.get(buildKey(slug)));
  if (record !== null && now() - record.startedAt > BUILD_STALE_MS) record = null;
  if (record === null) {
    const account = (DAT_PACKS[slug] ?? []).some((pack) => pack.account === true) ? await accountConfigured(host).catch(() => false) : false;
    const found = await discover(options.provider, slug, options.label, options.curated, options.library, inline, account);
    if (found === null) {
      return { state: "failed", summary: "the set search failed and no curated list answered, so nothing was built" };
    }
    record = { v: 1, startedAt: now(), origin: found.origin, capped: found.capped, sets: found.sets, without: found.without };
    await kv.put(buildKey(slug), JSON.stringify(record));
  }

  /** The DAT ZIPs' members read ahead, by `entryKey`. */
  const listed = new Map<string, readonly PackMember[]>();
  /** Those asked for: one the batch could not read is left to `readSet`, which asks for it alone. */
  const askedFor = new Set<string>();
  const wantKeys = new Set(options.want?.keys ?? []);
  const wantNames = options.want?.names ?? [];
  let read = 0;
  let found = false;
  let late = false;
  for (const entry of record.sets) {
    if (settled(entry)) continue;
    // What was read ahead is kept past the deadline: storing it takes milliseconds, reading it again seconds.
    late ||= read > 0 && now() >= options.deadlineAt;
    if (late && !listed.has(entryKey(entry))) continue;
    // **The next sets' file lists together** (`http.fetchMany`, ether#703): read one at a time they
    // were each a 175–700 ms wait. A set the batch could not read is left to `readSet`, which records why.
    if (entry.zip === undefined && !inline.has(entry.id) && entry.id !== libraryId(slug) && options.provider.filesMany !== undefined) {
      const next = record.sets
        .filter((other) => !settled(other) && other.zip === undefined && !inline.has(other.id) && other.id !== libraryId(slug))
        .slice(0, SET_BATCH)
        .map((other) => other.id);
      try {
        for (const [id, files] of await options.provider.filesMany(next)) if (!(files instanceof Error)) inline.set(id, files);
      } catch {
        // Each set is read on its own below.
      }
    }
    // **An item's next DAT ZIPs together**: C64 has 405, each a wait of about a second on its own.
    if (entry.zip !== undefined && !askedFor.has(entryKey(entry)) && options.provider.directories !== undefined) {
      // As long a host call as a pack's listing, so it starts by the same rule.
      if (read > 0 && now() + PACK_LISTING_MS > options.deadlineAt) {
        late = true;
        continue;
      }
      const next = record.sets.filter((other) => !settled(other) && other.id === entry.id && other.zip !== undefined && !askedFor.has(entryKey(other))).slice(0, DAT_ZIP_BATCH);
      for (const other of next) askedFor.add(entryKey(other));
      const answers = await options.provider.directories(entry.id, next.map((other) => other.zip!)).catch(() => []);
      answers.forEach((members, at) => members !== null && listed.set(entryKey(next[at]!), members));
    }
    // A pack's listing is a host call of up to `PACK_LISTING_MS`, so it starts only with that much of
    // the slice left, or as the call's first read, which has the whole slice.
    // A pack platform's sets, and a named pack set on any platform (`PACK_SETS`), may be opened; a pack
    // another holds nearly all of is not (`UNOPENED_PACKS`).
    // A multi-system item's DAT ZIP is always opened (ADR-0108).
    const packs = UNOPENED_PACKS.has(entry.id) || (entry.zip === undefined && !PACK_PLATFORMS.has(slug) && !PACK_SETS.has(entry.id)) ? "no" : read === 0 || listed.has(entryKey(entry)) || now() + PACK_LISTING_MS <= options.deadlineAt ? "open" : "later";
    const archives = await readSet(entry, options.provider, options.blobs, slug, inline, packs, options.library, listed.get(entryKey(entry)));
    if (archives === "later") {
      late = true;
      continue;
    }
    read += 1;
    record = await saveRecord(kv, slug, record, false);
    await options.onSet?.();
    if (wantKeys.size > 0 && archives.some((archive) => wantKeys.has(archive[2]) && likelyCopy(wantNames, archive[0]))) {
      found = true;
      break;
    }
  }

  const total = record.sets.length;
  const done = record.sets.filter(settled).length;
  const builtAt = new Date(now()).toISOString();
  if (done === total) {
    const parts = await loadParts(record, options.blobs);
    if (parts === null) {
      await kv.put(buildKey(slug), JSON.stringify(record));
      return { state: "partial", read: record.sets.filter(settled).length, total, summary: "a set's stored part was evicted; it is read again next" };
    }
    const index = await indexer.publish(slug, parts, { builtAt, without: record.without ?? [] });
    await kv.delete(buildKey(slug));
    return { state: "complete", archives: index.archives.length, sets: total, summary: completeSummary(record, index.archives.length, index.skipped) };
  }

  if (found && (await indexer.readiness(slug)) !== "complete") {
    const parts = await loadParts(record, options.blobs);
    if (parts !== null) {
      const index = await indexer.publish(slug, parts, { builtAt, partial: true });
      return {
        state: "found",
        read: done,
        total,
        summary: `found in set ${done} of ${total}; ${index.archives.length} archives indexed so far, the rest follow`,
      };
    }
    await kv.put(buildKey(slug), JSON.stringify(record));
  }
  return { state: found ? "found" : "partial", read: done, total, summary: `${done} of ${total} sets read` };
}

/** The progress line of a finished build, in the words `buildPlatformIndex` always used. */
function completeSummary(record: BuildRecord, archives: number, skipped: SkipCensus): string {
  const failed = record.sets.filter((entry) => entry.failed !== undefined).length;
  let summary = `${archives} archives from ${record.sets.length} set(s) [${record.origin}]`;
  if (failed > 0) summary += `, ${failed} set(s) unreachable`;
  const packs = record.sets.reduce((sum, entry) => sum + (entry.packs ?? 0), 0);
  if (packs > 0) summary += `, ${packs} pack(s) read member by member`;
  const library = record.sets.reduce((sum, entry) => sum + (entry.library ?? 0), 0);
  if (library > 0) summary += `, ${library} Software Library file(s)`;
  if (record.capped > 0) summary += `, ${record.capped} curated set(s) over the cap`;
  if (skipped.sevenZip + skipped.rar + skipped.other > 0) {
    // Named rather than hidden: these are the files the feature cannot reach yet.
    summary += `, unreadable ${skipped.sevenZip} 7z + ${skipped.rar} rar`;
    if (skipped.other > 0) summary += ` + ${skipped.other} unsupported`;
  }
  return summary;
}
