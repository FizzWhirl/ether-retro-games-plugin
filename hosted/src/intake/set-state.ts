// Whether a zipped set can stream end to end, and the mark its preparation leaves.
//
// Read by the resolve and the job (`routes/kinds.ts`) and by the RomM content route, which keeps a
// proved set's built ZIP in preference to its trusted archive (`romm/routes.ts`).

import type { Host } from "../host.ts";
import { toBytes, utf8Decode } from "../sources/bytes.ts";
import { absentFromSet } from "../sources/cue-sheet.ts";
import { nextWait } from "../sources/retry-wait.ts";
import { checkVerified, proofKey, type Part } from "./resolve.ts";
import { safeJson } from "./request.ts";

/** When a zipped set was last prepared as a whole: the mark that stops "preparing" repeating. */
export function setPreparedKey(platformSlug: string, setName: string): string {
  return `setprep:v5:${platformSlug}:${setName}`;
}

/**
 * How long a set counts as prepared, so a disc no source holds is tried again eventually. A disc missed
 * for a failure that may pass is tried again sooner (`nextWait`, ADR-0119).
 */
// @full-only
export const SET_PREPARED_MS = 6 * 60 * 60 * 1000;
// @end-full
// A source plugin remembers what it could not get itself, so asking it again costs little.
// @marketplace export const SET_PREPARED_MS = 10 * 60 * 1000;

/**
 * Whether a zipped set can stream end to end now: `ready` when every disc is proved (a verified
 * blob), `prepare` when a disc still needs the job, and `unprovable` when the set was prepared
 * recently and a disc came out of it with no verified copy.
 *
 * **Why the first part decides.** Ether opens part 0 — the first ZIP header — before it writes any
 * response (`openPlayableItemByteSource`), and resolves the other parts only as the stream reaches
 * them. A disc that needs a job then answers *preparing* half-way through a download the client has
 * already started, which it sees as a broken file. Saying *preparing* at part 0 instead reaches the
 * client as Ether's 503 with `Retry-After` before a byte is sent, and the retry streams through.
 *
 * **An unprovable disc refuses the set at part 0, rather than excusing it.** A file of a zipped set
 * with no verified blob always answers *pending* when the stream reaches it (`resolveKindsItem`), so
 * excusing one streamed a `200` whose `Content-Length` was the whole archive and whose body stopped
 * after the first local header: measured live on v0.3.16, 70 bytes of a 332 MB PlayStation game and 86
 * of a 472 MB one, both with every disc unproved. Refusing
 * reaches the client as Ether's `no_source` before a byte is sent. The mark still lasts
 * until its `until`, so the set is not prepared again on every request, and is tried again after.
 *
 * A disc is ready only with a verified blob, because a disc image is always larger than a playback
 * request may download (`lookupIndex` defers it).
 *
 * **The mark refuses only a set holding a file it names.** It is kept under the set's name, and a
 * re-import can put different files under that name: measured live, an 81-file merged set stopped at
 * its first file, was split down to a cue and one track, and the old mark answered `no_source` for
 * two files no source had been asked for. A file with no verified copy that the mark does not name
 * was never tried, or was proved and then evicted, so the set is prepared again.
 */
export async function setState(
  host: Host,
  hints: { files: Part[]; platformSlug: string; zipName?: string },
  now: () => number = Date.now,
  /** Whether the operator's debrid holds a file, so it streams from there with no preparation. */
  held?: (part: Part) => Promise<boolean>,
): Promise<"ready" | "prepare" | "unprovable" | "incomplete"> {
  const markKey = setPreparedKey(hints.platformSlug, hints.zipName ?? "");
  const mark = readSetMark(await host.kv.get(markKey));
  const fresh = mark !== null && now() < mark.until;
  // **A disc whose sheet names files the set lacks is not served** (ADR-0058): every file it has may
  // be proved and it still would not play. Known only once the sheet has been read (`prepare-item`).
  if (fresh && absentTracks(mark, hints.files).length > 0) return "incomplete";
  const missing = fresh ? mark.missing : [];
  const served = async (part: Part): Promise<boolean> =>
    (await checkVerified(host, proofKey(part))).blob !== null || (held !== undefined && (await held(part)));
  // **One file a preparation missed settles the set**, so those are asked about first and alone: asking the
  // debrid about each file before them adds a lookup a file to an answer already known.
  for (const part of hints.files) {
    if (missing.includes(proofKey(part)) && !(await served(part))) return "unprovable";
  }
  let untried = false;
  for (const part of hints.files) {
    // **A file with nothing to prove it by cannot be proved**, so the set cannot promise a whole
    // download: Ether would send the 200 and the ZIP's header, then end at that file (measured: 79
    // bytes, Atari ST). A set's parts are proved by SHA-1, or by CRC-32 and size for a file listed
    // with no SHA-1 (`proofKey`); a playlist the plugin writes has neither, but is not a `files` entry.
    if (!proofKey(part)) return "unprovable";
    // One file still to be tried sends the set to the job, whatever the rest are: a 99-file disc's first
    // tap read every file's record for an answer the first had given.
    if (!untried && !(await served(part))) untried = true;
  }
  if (!untried) {
    // **Every file proved is not the disc complete.** A set whose files were all proved before, or
    // by other games sharing them, never reaches the job that reads its sheets, so they are read
    // here: a few hundred bytes each from the cache. Measured live (2026-11-28): a 29-track disc,
    // already proved, downloaded as before with the check only in the job.
    // A sheet naming files the set lacks sends the set to the job, which takes them from the disc's
    // own archive in a trusted set (ADR-0060) or records why it could not; that record is the fresh
    // mark refused above, so the job is not started again while it stands.
    for (const part of hints.files) {
      if ((await sheetAbsent(host, part, hints.files)).length > 0) return "prepare";
    }
    return "ready";
  }
  // A lapsed mark that counts failures in a row is kept for the next one to follow (`setMark`).
  if (mark !== null && (fresh || mark.tries === 0)) await host.kv.delete(markKey);
  return "prepare";
}

/**
 * What preparing a set records: until when it stands and after how many failures in a row that may pass
 * (0 for a verdict), the files it tried that no source could prove, and each cue
 * sheet (by SHA-1) that names files the set does not hold.
 */
export interface SetPreparedMark {
  until: number;
  tries: number;
  missing: string[];
  sheets: Array<{ sha1: string; absent: string[] }>;
}

/**
 * The mark a preparation leaves. `passing` when what stopped it may pass (a busy server, a full cache):
 * the set is then prepared again at once, and after more failures in a row once a growing wait is over.
 */
export async function setMark(host: Host, key: string, left: Pick<SetPreparedMark, "missing" | "sheets">, passing: boolean, now: number = Date.now()): Promise<SetPreparedMark> {
  const before = passing ? readSetMark(await host.kv.get(key)) : null;
  const wait = passing ? nextWait(before, now, SET_PREPARED_MS) : { until: now + SET_PREPARED_MS, tries: 0 };
  const mark = { ...wait, ...left };
  await host.kv.put(key, JSON.stringify(mark));
  return mark;
}

export function readSetMark(raw: string | null): SetPreparedMark | null {
  const parsed = raw === null ? null : (safeJson(raw) as Partial<SetPreparedMark> | null);
  if (parsed === null || typeof parsed.until !== "number" || typeof parsed.tries !== "number" || !Array.isArray(parsed.missing) || !Array.isArray(parsed.sheets)) return null;
  return {
    until: parsed.until,
    tries: parsed.tries,
    missing: parsed.missing.filter((sha1): sha1 is string => typeof sha1 === "string"),
    sheets: parsed.sheets.filter((sheet) => typeof sheet?.sha1 === "string" && Array.isArray(sheet.absent)),
  };
}

/**
 * The files a set's sheets name that the set does not hold, by the mark. Only a sheet the set still
 * holds counts, and only a name it still lacks: the mark is kept under the set's name, and a
 * re-import can put other files there.
 */
export function absentTracks(mark: { sheets: SetPreparedMark["sheets"] }, files: readonly Part[]): string[] {
  const names = new Set(files.map((file) => file.rom.toLowerCase()));
  const absent: string[] = [];
  for (const sheet of mark.sheets) {
    if (!files.some((file) => file.sha1 === sheet.sha1)) continue;
    for (const name of sheet.absent) if (!names.has(name.toLowerCase())) absent.push(name);
  }
  return absent;
}

const MAX_SHEET_READ_BYTES = 256 * 1024;

/** A verified cue sheet's missing files: read from its blob, which is a few hundred bytes. */
export async function sheetAbsent(host: Host, part: Part, files: readonly Part[]): Promise<string[]> {
  if (!/\.cue$/i.test(part.rom) || !part.sha1) return [];
  const kept = (await checkVerified(host, part.sha1)).blob;
  // A sheet is text of a few kilobytes at most; anything else under that name is not read as one.
  if (kept === null || kept.size > MAX_SHEET_READ_BYTES) return [];
  try {
    // A ranged read: the cache's binary path, as every other reader of a kept blob uses.
    const text = utf8Decode(toBytes(await host.cache.read(kept.blob, { offset: 0, length: kept.size })));
    return absentFromSet(text, files.map((file) => file.rom));
  } catch (caught) {
    // A sheet that cannot be read back is not evidence the disc is incomplete. It is logged: the
    // first build of this check read it another way, failed here silently and served the set.
    console.log(`[sheet] ${part.rom}: not read (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)})`);
    return [];
  }
}

