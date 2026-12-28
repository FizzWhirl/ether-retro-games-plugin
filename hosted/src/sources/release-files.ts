// Whether the operator's debrid holds a release and lists the file a source names (ADR-0034).
//
// A Minerva source names one file inside a set's torrent. It plays fast only when the debrid already
// holds the torrent (measured: a link in 0.3–0.8 s, against 13.4 s for the first file of a torrent
// it had to fetch) and when the debrid's copy holds that file under that name. Two ways it does not:
// TorBox holds a torrent of 100 files or more it cached earlier only as one zip (#667), and a set
// listing can name a file the torrent does not hold (measured: one name matched
// no file, every play). Ether's `release_files` (#644) answers both in one call: the debrid's file
// list and whether it is cached.
//
// The call costs 0.3–0.7 s (measured), so its answer is kept per torrent, in KV and in the instance,
// for {@link RELEASE_FILES_TTL_MS}. What is kept is a CRC-32 of each file's lower-cased base name,
// not the names: a 3,688-file set is about 33 KB that way rather than about 250 KB to read back.

import type { Host } from "../host.ts";
import { utf8Encode } from "./bytes.ts";
import { crc32 } from "./crc32.ts";
import { baseOf } from "./names.ts";

/** How long a torrent's file list and cache state are trusted: six hours. */
export const RELEASE_FILES_TTL_MS = 6 * 60 * 60 * 1000;

const PREFIX = "release-files:v6:";

export function releaseFilesKey(infoHash: string): string {
  return `${PREFIX}${infoHash.trim().toUpperCase()}`;
}

interface Stored {
  at: number;
  cached: boolean;
  /** CRC-32s of the lower-cased base names, eight hex digits each, concatenated. */
  names: string;
  /** The lower-cased base names themselves, when they are at most {@link FEW_FILES}. */
  few?: string[];
  /** The debrid lists the torrent as one or two archives of its own: it zipped it whole (#667). */
  zipped?: boolean;
  /** The debrid service Ether would open it from, by the name the owner gave it (`cachedBy`). */
  by?: string;
}

export interface ReleaseHolds {
  /** False when the host or debrid could not answer: nothing is known either way. */
  checked: boolean;
  /** The debrid holds the torrent already, so opening it does not wait for a download. */
  cached: boolean;
  /** The debrid's copy lists a file with this base name. */
  listed: boolean;
  /**
   * The debrid holds the torrent only as its own zip, so it lists no game: Ether v0.3.18 opens a named
   * file inside that zip (#709), so the file may well be there, and the declared digest decides.
   */
  zipped: boolean;
}

const memo = new Map<string, Stored>();

/**
 * A list this short is kept by name as well, so a whole set is checked against it without a CRC-32 a
 * file: hashing PS3's 15,383 update names to find the one held took 12 s live (2026-12-23).
 */
const FEW_FILES = 50;

const nameOf = (path: string): string => baseOf(path).toLowerCase();

function nameCode(path: string): string {
  return crc32(utf8Encode(nameOf(path)));
}

function parse(raw: string | null | undefined): Stored | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<Stored>;
    if (typeof value.at !== "number" || typeof value.cached !== "boolean" || typeof value.names !== "string") return null;
    return { at: value.at, cached: value.cached, names: value.names, ...(Array.isArray(value.few) ? { few: value.few } : {}), ...(value.zipped === true ? { zipped: true } : {}), ...(typeof value.by === "string" ? { by: value.by } : {}) };
  } catch {
    return null;
  }
}

/** Read Ether's `release_files` answer: `{candidates: [{infoHash, cached, files: [{path}]}]}`. */
function fromAnswer(answer: unknown, infoHash: string, now: number): Stored | null {
  const candidates = (answer as { candidates?: unknown } | null)?.candidates;
  if (!Array.isArray(candidates)) return null;
  const wanted = infoHash.trim().toUpperCase();
  const candidate = (candidates as Array<{ infoHash?: unknown; cached?: unknown; files?: unknown; cachedBy?: unknown }>).find(
    (entry) => typeof entry?.infoHash === "string" && entry.infoHash.toUpperCase() === wanted,
  ) ?? (candidates.length === 1 ? (candidates[0] as { cached?: unknown; files?: unknown; cachedBy?: unknown }) : undefined);
  if (candidate === undefined || (candidate.files !== undefined && !Array.isArray(candidate.files))) return null;
  // `cached` and `files` are omitted when empty (`omitempty` in Ether's `core`): a bare candidate is
  // a torrent the debrid does not hold, with no files listed.
  const codes = new Set<string>();
  for (const file of (candidate.files ?? []) as Array<{ path?: unknown; name?: unknown }>) {
    const path = typeof file?.path === "string" ? file.path : typeof file?.name === "string" ? file.name : "";
    if (path !== "") codes.add(nameCode(path));
  }
  const paths = ((candidate.files ?? []) as Array<{ path?: unknown; name?: unknown }>).map((file) => String(file?.path ?? file?.name ?? ""));
  // One or two `.zip` files for a set of hundreds is the debrid's own archive (TorBox names it after the
  // torrent: `Minerva_Myrient.zip`, measured), not the set's games.
  // A short list for a set of hundreds is the debrid's own packing; its names say how (logged once,
  // since the answer is kept six hours).
  if (paths.length > 0 && paths.length <= 3) console.log(`[debrid] ${wanted.slice(0, 12)} lists only ${JSON.stringify(paths).slice(0, 300)}`);
  const zipped = paths.length > 0 && paths.length <= 2 && paths.every((path) => /\.zip$/i.test(path));
  const by = Array.isArray(candidate.cachedBy) ? (candidate.cachedBy[0] as { name?: unknown } | undefined)?.name : undefined;
  return { at: now, cached: candidate.cached === true, names: [...codes].sort().join(""), ...(paths.length <= FEW_FILES ? { few: paths.map(nameOf) } : {}), ...(zipped ? { zipped } : {}), ...(typeof by === "string" && by !== "" ? { by } : {}) };
}

function holds(stored: Stored, file: string): ReleaseHolds {
  const code = nameCode(file);
  let listed = false;
  for (let at = 0; at + 8 <= stored.names.length; at += 8) {
    if (stored.names.slice(at, at + 8) === code) {
      listed = true;
      break;
    }
  }
  return { checked: true, cached: stored.cached, listed, zipped: !listed && stored.zipped === true };
}

/**
 * Whether the debrid holds this torrent and lists `file`, from the instance, KV, or one
 * `release_files` call. Never throws: a host without the call, a denied permission or a debrid
 * outage is `checked: false`, and the caller keeps its usual order.
 */
export async function releaseHolds(
  host: Host,
  release: { infoHash: string; magnet?: string; file: string; fileCount?: number },
  now: number = Date.now(),
): Promise<ReleaseHolds> {
  const stored = await releaseRecord(host, release, now);
  return stored === null ? { checked: false, cached: false, listed: false, zipped: false } : holds(stored, release.file);
}

/**
 * Which of `names` the debrid's copy of a torrent lists, for many names at once: every one when it
 * holds the torrent only as its own zip (Ether opens a file inside it, #709), none when it does not
 * hold it, and otherwise the listed ones, since a "cached" torrent can be a part of the set someone
 * fetched (measured: PS3's 15,383-file updates set, cached with 1 file). Null when nothing could be asked.
 */
export async function releaseListsNames(
  host: Host,
  release: { infoHash: string; magnet?: string; fileCount?: number },
  names: readonly string[],
  now: number = Date.now(),
): Promise<Set<string> | null> {
  const stored = await releaseRecord(host, release, now);
  if (stored === null) return null;
  if (stored.zipped === true) return new Set(names);
  if (!stored.cached) return new Set();
  if (stored.few !== undefined) {
    const few = new Set(stored.few);
    return new Set(few.size === 0 ? [] : names.filter((name) => few.has(nameOf(name))));
  }
  const codes = new Set(stored.names.match(/.{8}/g) ?? []);
  return new Set(names.filter((name) => codes.has(nameCode(name))));
}

/** The debrid service a torrent opens from, as last read; null when unknown. Asks the debrid nothing. */
export async function debridOf(host: Host, infoHash: string | undefined): Promise<string | null> {
  if (infoHash === undefined) return null;
  const key = releaseFilesKey(infoHash);
  const held = memo.get(key);
  if (held !== undefined) return held.by ?? null;
  try {
    return parse(await host.kv.get(key))?.by ?? null;
  } catch {
    return null;
  }
}

async function releaseRecord(
  host: Host,
  release: { infoHash: string; magnet?: string; fileCount?: number },
  now: number,
): Promise<Stored | null> {
  const key = releaseFilesKey(release.infoHash);
  const fresh = (stored: Stored | null | undefined): stored is Stored => stored != null && now - stored.at < RELEASE_FILES_TTL_MS;

  const held = memo.get(key);
  if (fresh(held)) return held;
  let stored: Stored | null = null;
  try {
    stored = parse(await host.kv.get(key));
  } catch {
    stored = null;
  }
  if (fresh(stored)) {
    memo.set(key, stored);
    return stored;
  }

  const service = host.sources as { resolve?: (query: unknown) => unknown } | undefined;
  if (service === undefined || typeof service.resolve !== "function") return null;
  let answer: unknown;
  try {
    answer = await service.resolve({
      kind: "release_files",
      infoHash: release.infoHash,
      ...(release.magnet === undefined ? {} : { magnet: release.magnet }),
      // Lets Ether look past a cache check that cannot see a zip-only torrent (`SourceQuery.FileCount`).
      ...(release.fileCount !== undefined && release.fileCount > 0 ? { fileCount: release.fileCount } : {}),
    });
  } catch (caught) {
    console.log(`[debrid] release_files for ${release.infoHash.slice(0, 12)} failed: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
    return null;
  }
  const read = fromAnswer(answer, release.infoHash, now);
  if (read === null) {
    console.log(`[debrid] release_files for ${release.infoHash.slice(0, 12)} answered nothing usable: ${JSON.stringify(answer).slice(0, 200)}`);
    return null;
  }
  memo.set(key, read);
  try {
    await host.kv.put(key, JSON.stringify(read));
  } catch {
    // A refused write (quota) costs the next instance one call, never a wrong answer.
  }
  return read;
}

/** For tests: forget what this instance read. */
export function clearReleaseFilesMemo(): void {
  memo.clear();
}
