// Each platform's updates and DLC, matched to its games (ADR-0042).
//
// Built by maintenance a set a slice: the set's torrent (every file's exact length) and the set's magnet
// (from the head of its listing). With every set read, the owner's debrid is asked which files its copy
// of each set lists, and only those are matched to the catalogue's games (`ownersOf`), so an extra that
// could not be fetched is never listed: a "cached" set can be the one file someone fetched. Each game
// keeps at most `MAX_EXTRAS`, updates first.
//
// Served one file at a time (the addendum to ADR-0042): Argosy downloads an extra by its file id and
// unpacks the zip, so an extra never enters the game's own download.

import { LISTING } from "../edition.ts";
import { heldRows } from "./source-plugins.ts";
import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { utf8Decode } from "./bytes.ts";
import { releaseListsNames } from "./release-files.ts";
import { EXTRAS_SETS, distinctExtras, extraOrder, ownersOf, titleIndexOf, type ExtraKind, type TitleIndex } from "./extras.ts";
import { MINERVA_SITE, setListingUrl, setTorrentUrl, torrentFiles } from "./extras-sources.ts";
import { readFilePage } from "./minerva-page.ts";

/** At most this many extras a game: RomM file ids run to 255 a game, and a list of 2,500 songs helps nobody. */
export const MAX_EXTRAS = 200;
/** A platform's extras are read again after this long. */
export const EXTRAS_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;

export interface ExtraSet {
  path: string;
  infoHash: string;
  /** How many files the set's torrent holds: Ether's hint for a zip-only debrid copy (#709). */
  files: number;
}

/** One extra of a game: `[set index, file name, exact size, kind]`. */
export type ExtraEntry = [number, string, number, ExtraKind];

interface ExtrasIndex {
  built: string;
  sets: ExtraSet[];
  games: Record<string, ExtraEntry[]>;
}

interface ExtrasRecord {
  built: string;
  at: number;
  ref: string;
  /** The debrid gave no answer about a set: asked again after {@link EXTRAS_UNASKED_RETRY_MS}, and by the owner ({@link askExtras}). */
  unasked?: boolean;
  /** When the owner's question was last answered: that stands for {@link EXTRAS_REFRESH_MS}, so it is not asked hourly. */
  asked?: number;
}

/**
 * How long extras the debrid could not be asked about wait before it is asked again. Measured on a
 * fresh install (2026-12-13): the extras ran before the Owner had added TorBox, and were kept empty
 * until the catalogue's next rebuild. The set files stay stored, so a retry is the debrid's question
 * alone.
 */
export const EXTRAS_UNASKED_RETRY_MS = 60 * 60_000;
/** How long a platform waits after a step that failed; it was tried again in every slice. */
export const EXTRAS_FAILED_RETRY_MS = 6 * 60 * 60_000;

interface Progress {
  built: string;
  /** No step before this (epoch ms): the last one failed ({@link postponeExtras}). */
  waitUntil?: number;
  sets: ExtraSet[];
  /** The next set's torrent, fetched by a step with no time left to parse it. */
  fetched?: { infoHash: string; blob: string };
  /** The files read so far, a blob of `[set index, name, size][]`. */
  ref: string;
  /** The match so far, a blob of {@link Matching}, once every set is read. */
  matching?: string;
}

/**
 * The debrid's files matched to games, resumed where the last step stopped. Asked first, since it holds
 * almost none: on 2026-12-23, matching all of PS3's 38,816 files before asking held a 20 s slice for 190 s,
 * about 4 ms a file, to keep one. A set the debrid holds whole is still matched in pieces.
 */
interface Matching {
  /** The files to match, by their place in the files read, and the next of them. */
  files: number[];
  next: number;
  /** The platform's games by title; null until a step reads them. */
  titles: TitleIndex | null;
  /** Each matched file: its place in the files read, its kind and version, and the games it belongs to. */
  hits: Array<[file: number, kind: ExtraKind, version: string, ids: number[]]>;
  /** What each set's question answered, for the log. */
  notes: string[];
  /** A set's debrid could not be asked. */
  unasked: boolean;
}

/** What parsing a set's torrent takes: 9.8 s for PS3's 23,433 files, live on 2026-12-23. */
const PARSE_MS = 10_000;

/** Files matched between two looks at the clock. */
const MATCH_BATCH = 50;

export function extrasRecordKey(slug: string): string {
  return `extras:v4:${slug}`;
}

function progressKey(slug: string): string {
  return `extras:progress:v5:${slug}`;
}

async function readJson<T>(host: Host, key: string): Promise<T | null> {
  try {
    const raw = await host.kv.get(key);
    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

/** How long a source plugin is given to read a platform's sets before it is asked again. */
const SOURCE_READING_MS = 2 * 60_000;

/** Whether a platform's extras are missing, built from an older catalogue, or a week old, and no failed step is waited on. */
export async function extrasStale(host: Host, slug: string, built: string, now: number = Date.now()): Promise<boolean> {
  if (EXTRAS_SETS[slug] === undefined) return false;
  const record = await readJson<ExtrasRecord>(host, extrasRecordKey(slug));
  if (record === null || record.built !== built || now - record.at >= EXTRAS_REFRESH_MS) {
    const progress = await readJson<Progress>(host, progressKey(slug));
    return progress === null || progress.built !== built || now >= (progress.waitUntil ?? 0) || (LISTING && progress.waitUntil! > now + SOURCE_READING_MS);
  }
  return record.unasked === true && !askedLately(record, now) && now - record.at >= EXTRAS_UNASKED_RETRY_MS;
}

/** Have a platform wait {@link EXTRAS_FAILED_RETRY_MS} after a failed step, keeping what was read. */
export async function postponeExtras(host: Host, slug: string, built: string, now: number): Promise<void> {
  const stored = await readJson<Progress>(host, progressKey(slug));
  const progress: Progress = stored !== null && stored.built === built ? stored : { built, sets: [], ref: "" };
  progress.waitUntil = now + (LISTING ? SOURCE_READING_MS : EXTRAS_FAILED_RETRY_MS);
  await host.kv.put(progressKey(slug), JSON.stringify(progress));
}

const MAGNET = /magnet:\?xt=urn:btih:([0-9A-Fa-f]{40})/;

/** One set's files and info hash, for the plugin that asks for them. */
export async function readExtrasSet(host: Host, slug: string, at: number): Promise<{ infoHash: string; files: Array<{ path: string; size: number }> }> {
  const path = EXTRAS_SETS[slug]![at]!;
  const head = await host.http.fetch({ url: setListingUrl(path), headers: { Range: "bytes=0-65535" }, timeoutMs: 15_000 });
  let infoHash = MAGNET.exec(head.body)?.[1]?.toLowerCase() ?? "";
  const romId = /href="\/rom\?id=(\d+)"/.exec(head.body)?.[1];
  if (infoHash === "" && romId !== undefined) infoHash = MAGNET.exec((await readFilePage(host, MINERVA_SITE, Number(romId))).magnet)?.[1]?.toLowerCase() ?? "";
  if (infoHash === "") throw new Error("the set's listing names no magnet");
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const fetched = await blobs.fetch(setTorrentUrl(path), `ask-extras-${slug}-${at}.torrent`, { temporary: true });
  return { infoHash, files: torrentFiles(await blobs.read(fetched.blob)) };
}

/**
 * One step of a platform's extras: a set fetched, then parsed; the debrid asked; the games read and the
 * files matched, a piece at a time; the index written. "skip" when a fetch failed, or answered no whole torrent (the caller
 * waits, {@link postponeExtras}). A step goes on to the next of these while `stopAt` is ahead, and always does one.
 */
export async function buildExtrasStep(
  host: Host,
  slug: string,
  built: string,
  games: () => Promise<Array<{ id: number; title: string }>>,
  now: () => number = Date.now,
  stopAt: number = Number.POSITIVE_INFINITY,
): Promise<"done" | "more" | "skip"> {
  const paths = EXTRAS_SETS[slug];
  if (paths === undefined) return "done";
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const stored = await readJson<Progress>(host, progressKey(slug));
  const progress: Progress = stored !== null && stored.built === built ? stored : { built, sets: [], ref: "" };
  let files: Array<[number, string, number]> = [];
  if (progress.ref !== "") {
    try {
      files = JSON.parse(utf8Decode(await blobs.read(progress.ref))) as Array<[number, string, number]>;
    } catch {
      progress.sets = [];
      delete progress.matching;
      files = [];
    }
  }

  if (LISTING && progress.sets.length === 0) {
    // The sets' files come from a source plugin: `<set>|<info hash>|<files in the set>|<name>`.
    const rows = await heldRows(host, "extras", slug);
    if (rows === null) return "skip";
    for (const { path, size } of rows) {
      const [set = "", infoHash = "", count = "", ...name] = path.split("|");
      progress.sets[Number(set)] ??= { path: "source plugin", infoHash, files: Number(count) };
      files.push([Number(set), name.join("|"), size ?? 0]);
    }
    if (progress.sets.length === 0) return "done";
    progress.sets = Array.from(progress.sets, (set) => set ?? { path: "", infoHash: "", files: 0 });
    progress.ref = await blobs.putText(`extras-${slug}-files.json`, JSON.stringify(files));
    await host.kv.put(progressKey(slug), JSON.stringify(progress));
    return "more";
  }
  const next = LISTING ? paths.length : progress.sets.length;
  if (next < paths.length) {
    const path = paths[next]!;
    let torrent: Uint8Array;
    let infoHash = progress.fetched?.infoHash ?? "";
    const began = now();
    let fetchedMs = 0;
    const kept = progress.fetched === undefined ? null : await blobs.read(progress.fetched.blob).catch(() => null);
    delete progress.fetched;
    if (kept !== null) torrent = kept;
    else try {
      // The set's magnet is on every row of its listing, so the first 64 KB of a page that runs to
      // 17 MB holds it: a ranged request, not the page (the whole page cost most of a slice, live).
      const head = await host.http.fetch({ url: setListingUrl(path), headers: { Range: "bytes=0-65535" }, timeoutMs: 15_000 });
      if (head.status !== 200 && head.status !== 206) throw new Error(`listing answered ${head.status}`);
      infoHash = MAGNET.exec(head.body)?.[1]?.toLowerCase() ?? "";
      // Since 2026-12-13 the listing no longer carries the magnet; its first file's page does.
      const romId = /href="\/rom\?id=(\d+)"/.exec(head.body)?.[1];
      if (infoHash === "" && romId !== undefined) {
        const named = await readFilePage(host, MINERVA_SITE, Number(romId));
        infoHash = MAGNET.exec(named.magnet)?.[1]?.toLowerCase() ?? "";
      }
      if (infoHash === "") throw new Error("neither the listing nor its first file's page names the set's magnet");
      const fetched = await blobs.fetch(setTorrentUrl(path), `extras-${slug}-${next}.torrent`, { temporary: true });
      torrent = await blobs.read(fetched.blob);
      fetchedMs = now() - began;
      if (now() + PARSE_MS > stopAt) {
        progress.fetched = { infoHash, blob: fetched.blob };
        await host.kv.put(progressKey(slug), JSON.stringify(progress));
        console.log(`[extras] ${slug}: set ${next + 1} of ${paths.length} fetched in ${fetchedMs} ms, parsed next`);
        return "more";
      }
    } catch (caught) {
      console.log(`[extras] ${slug}: set ${next + 1} of ${paths.length} could not be read, tried again later: ${caught instanceof Error ? caught.message : String(caught)}`);
      return "skip";
    }
    const parsing = now();
    let listed: ReturnType<typeof torrentFiles>;
    try {
      listed = torrentFiles(torrent);
    } catch (caught) {
      // **No whole torrent is a failed fetch, not a set with no files**: the list held stands. The copy
      // kept for the next step was dropped above, so the next try fetches it again.
      await host.kv.put(progressKey(slug), JSON.stringify(progress));
      console.log(`[extras] ${slug}: set ${next + 1} of ${paths.length} answered no whole torrent, tried again later: ${caught instanceof Error ? caught.message : String(caught)}`);
      return "skip";
    }
    console.log(`[extras] ${slug}: set ${next + 1} of ${paths.length} read, ${listed.length} files (${kept === null ? `fetched in ${fetchedMs} ms, ` : ""}parsed in ${now() - parsing} ms)`);
    for (const file of listed) files.push([next, file.path.slice(file.path.lastIndexOf("/") + 1), file.size]);
    progress.sets.push({ path, infoHash, files: listed.length });
    progress.ref = await blobs.putText(`extras-${slug}-files.json`, JSON.stringify(files));
    await host.kv.put(progressKey(slug), JSON.stringify(progress));
    return "more";
  }

  // Every set read: ask the debrid which files it lists, then match those, a piece at a time.
  const began = now();
  let matching: Matching | null = null;
  const later = async (state: Matching): Promise<"more"> => {
    progress.matching = await blobs.putText(`extras-${slug}-matching.json`, JSON.stringify(state));
    await host.kv.put(progressKey(slug), JSON.stringify(progress));
    console.log(`[extras] ${slug}: ${state.next} of ${state.files.length} files matched, this step ${now() - began} ms`);
    return "more";
  };
  if (progress.matching !== undefined) {
    matching = await blobs.read(progress.matching).then((bytes) => JSON.parse(utf8Decode(bytes)) as Matching, () => null);
  }
  if (matching === null) {
    const earlier = await extrasIndex(host, slug);
    const listed: Array<Set<string>> = [];
    const notes: string[] = [];
    let unasked = false;
    for (const [index, set] of progress.sets.entries()) {
      const names = files.filter(([of]) => of === index).map(([, name]) => name);
      const asking = now();
      const held = await releaseListsNames(host, { infoHash: set.infoHash, fileCount: set.files }, names, asking);
      if (held === null) unasked = true;
      // **A debrid that does not answer takes nothing away**: what it listed of the same torrent last time
      // stands until it is asked again. An outage emptied every platform's list (seen 2026-12-23).
      listed.push(held ?? listedEarlier(earlier, set.infoHash));
      notes.push(`set ${index + 1}: ${held === null ? "no answer from the debrid in the background, a Build asks again" : `${held.size} of ${names.length} files held`} (${now() - asking} ms)`);
    }
    const wanted = files.flatMap(([set, name], at) => (listed[set]!.has(name) ? [at] : []));
    matching = { files: wanted, next: 0, titles: null, hits: [], notes, unasked };
    if (wanted.length > 0 && now() >= stopAt) return await later(matching);
  }
  if (matching.titles === null && matching.files.length > 0) {
    const reading = now();
    matching.titles = titleIndexOf(await games());
    matching.notes.push(`games read in ${now() - reading} ms`);
  }
  while (matching.next < matching.files.length) {
    const end = Math.min(matching.files.length, matching.next + MATCH_BATCH);
    for (const at of matching.files.slice(matching.next, end)) {
      const found = ownersOf(slug, files[at]![1], matching.titles!);
      if (found !== null) matching.hits.push([at, found.parsed.kind, found.parsed.version, found.ids]);
    }
    matching.next = end;
    if (end < matching.files.length && now() >= stopAt) return await later(matching);
  }

  const { notes, unasked } = matching;
  const byGame = new Map<number, Array<{ set: number; name: string; size: number; kind: ExtraKind; version: string }>>();
  for (const [at, kind, version, ids] of matching.hits) {
    const [set, name, size] = files[at]!;
    for (const id of ids) {
      const list = byGame.get(id) ?? [];
      list.push({ set, name, size, kind, version });
      byGame.set(id, list);
    }
  }
  const out: Record<string, ExtraEntry[]> = {};
  for (const [id, extras] of byGame) {
    out[String(id)] = distinctExtras(extras.sort(extraOrder)).slice(0, MAX_EXTRAS).map((extra) => [extra.set, extra.name, extra.size, extra.kind]);
  }
  const index: ExtrasIndex = { built, sets: progress.sets, games: out };
  const ref = await blobs.putText(`extras-${slug}.json`, JSON.stringify(index));
  const asked = (await readJson<ExtrasRecord>(host, extrasRecordKey(slug)))?.asked;
  await host.kv.put(extrasRecordKey(slug), JSON.stringify({ built, at: now(), ref, ...(unasked ? { unasked } : {}), ...(asked === undefined ? {} : { asked }) } satisfies ExtrasRecord));
  // The sets read are kept while the debrid is still to be asked, so the retry reads none again.
  if (!unasked) await host.kv.delete(progressKey(slug));
  else if (progress.matching !== undefined) {
    delete progress.matching;
    await host.kv.put(progressKey(slug), JSON.stringify(progress));
  }
  console.log(`[extras] ${slug}: ${Object.keys(out).length} games with extras the debrid holds (${notes.join("; ")}), this step ${now() - began} ms`);
  return "done";
}

/**
 * Ask the debrid what maintenance could not (the owner's **Build**, ADR-0115). Ether learns whether
 * TorBox holds a set, or what its copy lists, only by adding the torrent to the account "if cached", and
 * never does that for a background call (`errBackgroundUndecided`, answered as "host service
 * unavailable"). A job the owner started is a foreground call. The answers are kept six hours
 * (`release-files.ts`), and the platform is due at once, so the next maintenance matches its games.
 */
export async function askExtras(host: Host, now: number = Date.now()): Promise<{ answered: string[]; unanswered: string[] }> {
  const answered: string[] = [];
  const unanswered: string[] = [];
  for (const slug of Object.keys(EXTRAS_SETS)) {
    const record = await readJson<ExtrasRecord>(host, extrasRecordKey(slug));
    // An answer had lately stands (`askedLately`).
    if (record?.unasked !== true || askedLately(record, now)) continue;
    const progress = await readJson<Progress>(host, progressKey(slug));
    if (progress === null) continue;
    let all = true;
    for (const set of progress.sets) {
      if ((await releaseListsNames(host, { infoHash: set.infoHash, fileCount: set.files }, [], now)) === null) all = false;
    }
    (all ? answered : unanswered).push(slug);
    if (all) await host.kv.put(extrasRecordKey(slug), JSON.stringify({ ...record, at: 0, asked: now } satisfies ExtrasRecord));
  }
  return { answered, unanswered };
}

function askedLately(record: ExtrasRecord, now: number): boolean {
  return record.asked !== undefined && now - record.asked < EXTRAS_REFRESH_MS;
}

/** The file names an index listed of one torrent. */
function listedEarlier(index: ExtrasIndex | null, infoHash: string): Set<string> {
  const names = new Set<string>();
  for (const entries of Object.values(index?.games ?? {})) {
    for (const [set, name] of entries) if (index!.sets[set]?.infoHash === infoHash) names.add(name);
  }
  return names;
}

const loaded = new Map<string, { ref: string; index: ExtrasIndex }>();

/** A platform's extras index, read once per instance until it is rebuilt; null when there is none. */
export async function extrasIndex(host: Host, slug: string): Promise<ExtrasIndex | null> {
  if (EXTRAS_SETS[slug] === undefined) return null;
  const record = await readJson<ExtrasRecord>(host, extrasRecordKey(slug));
  if (record === null || record.ref === "") return null;
  const held = loaded.get(slug);
  if (held !== undefined && held.ref === record.ref) return held.index;
  try {
    const index = JSON.parse(utf8Decode(await new BlobStore(host, LIBRARY_KEY).read(record.ref))) as ExtrasIndex;
    loaded.set(slug, { ref: record.ref, index });
    return index;
  } catch {
    return null;
  }
}

/** One game's extras, with each one's set, in the order they are listed. */
export async function extrasOf(host: Host, slug: string, gameId: number): Promise<Array<{ name: string; size: number; kind: ExtraKind; set: ExtraSet }>> {
  const index = await extrasIndex(host, slug);
  if (index === null) return [];
  const out: Array<{ name: string; size: number; kind: ExtraKind; set: ExtraSet }> = [];
  for (const [set, name, size, kind] of index.games[String(gameId)] ?? []) {
    const owner = index.sets[set];
    if (owner !== undefined) out.push({ name, size, kind, set: owner });
  }
  return out;
}
