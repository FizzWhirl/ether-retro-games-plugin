// Copies from the source plugins the owner installed (ADR-0128).
//
// This plugin names no source. It asks Ether for one file by its catalogue checksums, through Ether's category
// search with a `rom` lookup (`contributes.source.search`), and Ether asks every installed plugin that declares it.
// An answer is a lazy release holding the file, or a torrent the owner's debrid serves; Ether opens either, and
// checks the bytes against the digests declared here before the device gets them. A release may be *pending* while the
// source plugin gets its file.
//
// A file of a game of several is copied into this plugin's own cache by `prepare-item` and checked there, since the
// device gets them as one ZIP.

import type { FetchCacheRequest, Host } from "../host.ts";
import { originOf, placeIn, type Place } from "../editions/stock.ts";
import { LIBRARY_KEY, PLUGIN_ID } from "../library.ts";
import { UNPACKED_IN_TIME_BYTES } from "../limits.ts";
import { providerOptions } from "./provider-options.ts";
import { romMime, type Part, type ResolveResponse } from "./resolve.ts";
import { BlobStore, guardedCacheWrite } from "../sources/blob.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { containerFormat } from "../sources/containers.ts";
import { STREAM_VERIFIED_ABOVE } from "../sources/debrid.ts";
import { debridPassedBy, noteDebridOffered } from "../sources/debrid-offers.ts";
import { declaredDigests } from "../sources/declared.ts";
import { noteRestriction } from "../sources/restricted.ts";
import { releaseHolds } from "../sources/release-files.ts";
import type { PlayableSource } from "../sources/verify.ts";

/** The Newznab category of console games, and the lookup a source plugin declares beside it. */
export const ROM_CATEGORY = "1000";
export const ROM_LOOKUP = "rom";
/** Copies offered to Ether for one file: it tries them in turn. */
const MAX_COPIES = 6;
/** Ether's own limit on a category search is ten seconds. */
const SEARCH_MS = 9_000;
/** The most indexers Ether takes in one search's `onlyIndexers`. */
const MAX_FILTERS = 256;
/** A resolve has to answer in time: with less than this left, the copies read so far are the answer. */
const LAST_READ_MS = 1_500;

/** One file of the catalogue, as a source plugin is asked for it. */
export interface WantedFile {
  platformSlug: string;
  title: string;
  part: Part;
  /** The names of all the game's files, when only the file itself will do and not an archive of it. */
  set?: readonly string[];
}

/** Thrown by a job's look for a file while a source plugin is still getting it (`started`), or has yet to answer: the job asks again soon. */
export class StillPreparing extends Error {
  readonly started: boolean;
  constructor(file: string, started: boolean) {
    super(file);
    this.started = started;
  }
}

/** A file's offers as `debridPassedBy` keeps them: asked for again soon after one, the copy did not open. */
const offerKey = ({ platformSlug, part }: WantedFile): string => `plugin:${platformSlug}:${part.sha1 || part.crc32}`;

/**
 * The file as a source plugin is asked for it now. Its copies that open where they are come first; when one offered a
 * moment ago did not open, or was another file, the source plugin gets the file itself instead.
 */
export async function wantedNow(host: Host, wanted: WantedFile): Promise<WantedFile> {
  const passed = await debridPassedBy(host, offerKey(wanted), Date.now(), { platform: wanted.platformSlug, sample: wanted.title, source: "a source plugin" });
  return passed === null ? wanted : { ...wanted, set: [wanted.part.rom] };
}

export async function noteOffer(host: Host, wanted: WantedFile): Promise<void> {
  if (wanted.set === undefined) await noteDebridOffered(host, offerKey(wanted));
}

interface Candidate {
  title?: string;
  size?: number;
  infoHash?: string;
  magnet?: string;
  indexer?: string;
  pluginRelease?: { plugin: string; id: string };
}

interface Found {
  candidates?: Candidate[];
  /** `status`: `answered`, `pending`, `timed_out`, `skipped` or `error`. */
  indexers?: Array<{ indexerId?: string; status?: string }>;
  /** Those still searching when the first results came. */
  pending?: unknown[];
}

interface Listed {
  /** The source plugin is still getting the release. */
  started?: boolean;
  candidates?: Array<{ files?: Array<{ path?: string; size?: number }> }>;
}

/** Ether accepts at most 256 bytes in a lookup field. */
export function lookupField(text: string): string {
  let out = text;
  while (utf8Encode(out).length > 250) out = out.slice(0, -1);
  return out;
}

/** Ether takes eight fields in a lookup, and four of them may hold names. */
const MAX_NAME_FIELDS = 4;
const MAX_FIELDS = 8;

/** The names of a game's files as fields: what they all begin with, then the rest of each, between bars. Those that do not fit are left out. */
function nameFields(names: readonly string[], room: number): Record<string, string> {
  let start = names[0] ?? "";
  while (!names.every((name) => name.startsWith(start))) start = start.slice(0, -1);
  start = lookupField(start).slice(0, 120);
  const fields: string[] = [];
  for (const name of names) {
    const rest = `|${name.slice(start.length)}`;
    const last = fields[fields.length - 1];
    if (last !== undefined && utf8Encode(last + rest).length <= 250) fields[fields.length - 1] = last + rest;
    else if (fields.length < room && utf8Encode(start + rest).length <= 250) fields.push(start + rest);
  }
  return Object.fromEntries(fields.map((field, at) => [`with${at}`, field]));
}

/** The checksums a file is asked for by: its own, then those of its other good copies. */
export const sha1sOf = (part: Pick<Part, "sha1" | "alt">): string[] => [part.sha1, ...(part.alt ?? [])].filter(Boolean).slice(0, 5);

/** The lookup's fields: `check` is `<size>:<crc32>:<sha1>[,<sha1>…]`, whatever the catalogue has of it. */
export function lookupFields({ platformSlug, title, part, set }: WantedFile): Record<string, string> {
  const sha1s = sha1sOf(part).join(",");
  const fields = {
    platform: platformSlug,
    title: lookupField(title),
    file: lookupField(part.rom),
    check: `${part.size ?? ""}:${part.crc32}:${sha1s}`,
    ...(part.kind ? { kind: part.kind } : {}),
    ...(part.sets?.length ? { sets: lookupField(part.sets.join(",")) } : {}),
  };
  return set === undefined ? fields : { ...fields, ...nameFields(set, Math.min(MAX_NAME_FIELDS, MAX_FIELDS - Object.keys(fields).length)) };
}

/** `Game.zip/Game.sfc` as the archive and its member; `Game.zip/*` as an archive of one file; a plain path as itself. */
export function memberOf(path: string): Pick<PlayableSource, "container"> & { file: string } {
  const at = /^(.*?\.(?:zip|7z|rar))\/(.+)$/i.exec(path);
  if (at === null) return { file: path };
  const [, file = "", member = ""] = at;
  return { file, container: { format: containerFormat(file) ?? "", volumes: [], ...(member === "*" ? { memberIndex: 0 } : { member }) } } as Pick<PlayableSource, "container"> & { file: string };
}

/** Files nothing was found for lately, by checksum: a play that waits for something else asks several times a second. */
const none = new Map<string, number>();
const NONE_FOR_MS = 20_000;
const fileKey = ({ platformSlug, part }: WantedFile): string => `${platformSlug}:${part.sha1 || part.crc32}`;
export const foundNoneLately = (wanted: WantedFile): boolean => Date.now() - (none.get(fileKey(wanted)) ?? 0) < NONE_FOR_MS;

/** Files asked for ahead of their turn lately, by checksum. */
const ahead = new Map<string, number>();
const AHEAD_FOR_MS = 60_000;

export function forgetSourcePlugins(): void {
  none.clear();
  ahead.clear();
  streamed.clear();
}

export const askSources = async <T>(host: Host, query: Record<string, unknown>): Promise<T> => (await (host.sources!.resolve as (query: Record<string, unknown>) => unknown)(query)) as T;

/** Whether a candidate is one this plugin can open: a lazy release, or a torrent whose name is a path in it. */
const answers = (each: Candidate): boolean => each.pluginRelease !== undefined || (each.infoHash !== undefined && each.title?.includes("›") === true);

/**
 * The installed source plugins, which Ether lists among the indexers under their own ids, but for those in `skip` and this
 * plugin, which is one for Retro Games Sources alone (`editions/members.ts`).
 */
export async function sourcePluginIds(host: Host, skip: readonly string[] = []): Promise<string[]> {
  if (host.sources === undefined) return [];
  const { indexers = [] } = (await askSources<Found | null>(host, { kind: "indexers" })) ?? {};
  return indexers.map((each) => each.indexerId ?? "").filter((id) => id.startsWith("plugin:") && id !== `plugin:${PLUGIN_ID}` && !skip.includes(id)).slice(0, MAX_FILTERS);
}

/** What the source plugins answer to one lookup; an install with none has nobody to ask. */
export async function searchSources(host: Host, query: string, lookup: { type: string; fields: Record<string, string> }, skip: readonly string[], timeoutMs: number): Promise<Found> {
  return await searchPlugins(host, query, lookup, await sourcePluginIds(host, skip), timeoutMs);
}

/** What these of them answer. */
export async function searchPlugins(host: Host, query: string, lookup: { type: string; fields: Record<string, string> }, onlyIndexers: readonly string[], timeoutMs: number): Promise<Found> {
  if (onlyIndexers.length === 0) return {};
  return (await askSources<Found | null>(host, { kind: "indexer_search", query, category: ROM_CATEGORY, firstResults: true, timeoutMs, lookup, onlyIndexers })) ?? {};
}

/** What the source plugins answer about one file. */
export interface Copies {
  /** Where the file is kept, for this plugin to get it from itself. */
  places: Place[];
  /** Torrents, and releases that a source plugin opens. */
  candidates: Candidate[];
  /** A source plugin has not answered yet, or could not this time: it may have the file. */
  waiting: boolean;
}

export async function searchCopies(host: Host, wanted: WantedFile, skip: readonly string[], timeoutMs: number): Promise<Copies> {
  const query = `${wanted.title || wanted.part.rom} ${wanted.platformSlug}`;
  const found = await searchSources(host, query, { type: ROM_LOOKUP, fields: lookupFields(wanted) }, skip, timeoutMs);
  const all = found.candidates ?? [];
  const placeOf = ({ pluginRelease, size = 0 }: Candidate): Place | null => (pluginRelease === undefined ? null : placeIn(pluginRelease.id, size));
  // With the Internet Archive off here, a source plugin gets the file itself.
  const { enabled } = await providerOptions(host);
  const places = enabled !== undefined && !enabled.includes("archive_org") ? [] : all.flatMap((each) => placeOf(each) ?? []);
  // This plugin has read nothing about these sets: what it opens of a members' one has to be signed.
  for (const { closed, identifier } of places) if (closed === true) await noteRestriction(host.kv, identifier, true);
  return {
    places,
    candidates: all.filter((each) => answers(each) && placeOf(each) === null).slice(0, MAX_COPIES),
    waiting: (found.pending ?? []).length > 0 || (found.indexers ?? []).some(({ status }) => status === "timed_out" || status === "error"),
  };
}

/**
 * Ether runs four jobs of a plugin at a time. It means to refuse a release's fifth with `jobs_busy`, but says only that
 * the service is unavailable (v0.4.3-beta.3, `pluginSourceError`), which it says of no other failure to list a release.
 */
const NO_PLACE = /jobs_busy|host service unavailable(?!:)/;

/** The files of a source plugin's release, or `preparing` while it is still getting them. */
export async function releaseFiles(host: Host, candidate: Candidate): Promise<Array<{ path: string; size?: number }> | "preparing"> {
  const listed = await askSources<Listed | null>(host, { kind: "release_files", candidate }).catch((caught: unknown) => {
    if (NO_PLACE.test(`${(caught as { code?: unknown })?.code ?? ""} ${wordsOf(caught)}`)) return { started: true } as Listed;
    throw caught;
  });
  if (listed?.started === true) return "preparing";
  return (listed?.candidates?.[0]?.files ?? []).flatMap(({ path, ...rest }) => (path === undefined ? [] : [{ path, ...rest }]));
}

/** A copy matched by its name alone has no checksum of the catalogue's to be held to: Ether would refuse it for one. */
const UNCHECKED = { sha1s: undefined, crc32s: undefined, size: undefined } as const;

/**
 * How long Ether may open a copy again without asking for it afresh, where it would for fifteen minutes. A source plugin
 * is only heard when asked: by then it may have the file itself, or have been refused the copy.
 */
const LISTED_FOR_S = 30;

/** A release's file is opened by the path its list gives, which may begin with where the copy came from ({@link originOf}). */
async function lazySource(host: Host, candidate: Candidate): Promise<Partial<PlayableSource> | "preparing" | null> {
  const files = await releaseFiles(host, candidate);
  if (files === "preparing") return files;
  const [{ path, size } = {}] = files;
  if (path === undefined) return null;
  const place = originOf(path);
  const { file, ...inside } = memberOf(place.path);
  const prefix = path.slice(0, path.length - place.path.length);
  // Another good copy may have another size than the catalogue's own.
  return { ...(place.byName ? UNCHECKED : {}), ...(size === undefined || inside.container !== undefined ? {} : { size }), origin: "plugin", id: `plugin:${candidate.pluginRelease!.id}`, label: candidate.indexer ?? "Source plugin", release: { candidate: candidate as never, file: `${prefix}${file}` }, expiresAt: Math.floor(Date.now() / 1000) + LISTED_FOR_S, ...inside };
}

/** A torrent's release name is the file's path in it, its slashes written `›`: Ether keeps only a name's last segment. */
async function torrentSource(host: Host, candidate: Candidate, sure = false): Promise<Partial<PlayableSource> | null> {
  const { magnet, indexer } = candidate;
  const infoHash = candidate.infoHash!;
  const place = originOf(candidate.title!);
  const { file, ...inside } = memberOf(place.path.replace(/›/g, "/").replace(/^\.\//, ""));
  const holds = await releaseHolds(host, { infoHash, file, ...(magnet ? { magnet } : {}) });
  if (sure && !holds.checked) return null;
  if (holds.checked && (!holds.cached || (!holds.listed && !holds.zipped))) return null;
  return {
    ...(place.byName ? UNCHECKED : {}),
    origin: "torrent",
    id: `torrent:${infoHash}:${file.slice(-60)}`,
    label: `${indexer ?? "Source plugin"} via debrid`,
    release: { infoHash, ...(magnet ? { magnet } : {}), file, cachedOnly: true, candidate: candidate as never },
    ...inside,
  };
}

const wordsOf = (caught: unknown): string => String((caught as { message?: unknown })?.message ?? caught).slice(0, 200);

/** Ether asks once more as its wait for a job runs out, with no time left to look: that is no answer. */
export const yetToAnswer = ({ platformSlug }: WantedFile): ResolveResponse & { unanswered: true } => ({ sources: [], reasons: ["A source plugin has yet to answer"], pending: { platformSlug }, unanswered: true });

/**
 * The copies the installed source plugins offer of one file, but for those the owner has indexer search `skip`; null when
 * there is none. *Pending* when none opens yet and a source plugin is getting one.
 */
export async function fromSourcePlugins(host: Host, wanted: WantedFile, skip: readonly string[], deadlineAt: number, found?: Copies): Promise<(ResolveResponse & { unanswered?: true }) | null> {
  const { part } = wanted;
  const left = deadlineAt - Date.now();
  if (host.sources === undefined || (!part.sha1 && !part.crc32)) return null;
  if (foundNoneLately(wanted)) return null;
  const unanswered = yetToAnswer(wanted);
  if (left < LAST_READ_MS) return unanswered;
  const { candidates, waiting } = found ?? (await searchCopies(host, wanted, skip, Math.max(1_000, Math.min(SEARCH_MS, left - 500))));
  const about = {
    pattern: "release",
    mime: romMime(part.rom),
    ...(part.size === null ? {} : { size: part.size }),
    ...declaredDigests({ sha1: part.sha1, crc32: part.crc32, alt: part.alt ?? [] }),
  };
  const sources: PlayableSource[] = [];
  const failed: string[] = [];
  let preparing = false;
  let unread = waiting;
  for (const candidate of candidates) {
    if (deadlineAt - Date.now() < LAST_READ_MS) {
      unread = true;
      break;
    }
    // One plugin that fails is no reason to pass by another's copy.
    const read = candidate.pluginRelease !== undefined ? lazySource : candidate.infoHash !== undefined ? torrentSource : null;
    const copy = await read?.(host, candidate).catch((caught: unknown) => {
      console.log(`[source-plugins] ${part.rom}: ${wordsOf(caught)}`);
      failed.push(wordsOf(caught));
      return null;
    });
    if (copy === "preparing") {
      preparing = true;
      continue;
    }
    // Ether reads a file of up to `maxBytes` whole before it serves a byte, and streams a larger one. An archive's member
    // cannot be streamed.
    if (copy) sources.push({ ...about, maxBytes: copy.container === undefined ? STREAM_VERIFIED_ABOVE : UNPACKED_IN_TIME_BYTES, ...copy } as PlayableSource);
  }
  console.log(`[source-plugins] ${part.rom}: ${candidates.length} answers, ${sources.length} usable${preparing ? ", one on its way" : ""}`);
  if (sources.length > 0) return { sources, reasons: [] };
  if (preparing) return { sources, reasons: ["A source plugin is getting this file"], pending: { platformSlug: wanted.platformSlug } };
  if (failed.length > 0) return { sources, reasons: failed };
  if (unread) return unanswered;
  // A place it named is still to be got.
  if ((found?.places.length ?? 0) > 0) return null;
  if (none.size > 200) none.clear();
  none.set(fileKey(wanted), Date.now());
  return null;
}

/** A file of a game of several that the debrid service holds, by checksum, and when that was asked. */
const streamed = new Map<string, { at: number; source: PlayableSource | null }>();
const STREAMED_FOR_MS = 60_000;

/**
 * A file of a game of several from the debrid service's copy of a torrent a source plugin names, so that it streams from
 * there and nothing is downloaded first; null when the service does not list it. A disc's tracks are not asked after:
 * torrents hold those in one archive a disc, which is offered whole.
 */
export async function debridCopy(host: Host, wanted: WantedFile, skip: readonly string[], deadlineAt: number): Promise<PlayableSource | null> {
  const { part } = wanted;
  const key = `${wanted.platformSlug}:${part.sha1 || part.crc32}`;
  if (host.sources === undefined || !(part.size !== null && part.size > 0) || (!part.sha1 && !part.crc32) || /\.(?:cue|gdi|ccd|toc|bin|raw|img|sub|wav)$/i.test(part.rom)) return null;
  const known = streamed.get(key);
  if (known !== undefined && Date.now() - known.at < STREAMED_FOR_MS) return known.source;
  const left = deadlineAt - Date.now();
  if (left < LAST_READ_MS) return null;
  const { candidates, waiting } = await searchCopies(host, wanted, skip, Math.max(1_000, Math.min(SEARCH_MS, left - 500)));
  let source: PlayableSource | null = null;
  for (const candidate of candidates.filter(({ infoHash }) => infoHash !== undefined)) {
    const copy = await torrentSource(host, candidate, true).catch(() => null);
    if (copy === null) continue;
    // Its size and checksums stand for one matched by name too: the ZIP it goes into is written for the catalogue's own file.
    source = {
      ...copy, pattern: "release", mime: romMime(part.rom), size: part.size, ...declaredDigests({ sha1: part.sha1, crc32: part.crc32, alt: part.alt ?? [] }),
      ...(copy.container === undefined && part.size > STREAM_VERIFIED_ABOVE ? { maxBytes: STREAM_VERIFIED_ABOVE } : {}),
    } as PlayableSource;
    break;
  }
  if (source !== null || !waiting) {
    if (streamed.size > 200) streamed.clear();
    streamed.set(key, { at: Date.now(), source });
  }
  return source;
}

/** Ether runs three jobs of a plugin at once: the file waited for, and the next two. */
const AHEAD_FILES = 2;

/** Have the source plugins start on the next files of a set while one is waited for, so the set takes the time of its slowest. */
export async function askAhead(host: Host, wanted: Omit<WantedFile, "part">, next: readonly Part[], skip: readonly string[]): Promise<void> {
  for (const part of next.slice(0, AHEAD_FILES)) {
    const digest = part.sha1 || part.crc32;
    if (!digest || Date.now() - (ahead.get(digest) ?? 0) < AHEAD_FOR_MS) continue;
    if (ahead.size > 200) ahead.clear();
    ahead.set(digest, Date.now());
    try {
      const { candidates } = await searchCopies(host, { ...wanted, part }, skip, JOB_SEARCH_MS);
      for (const candidate of candidates) if (candidate.pluginRelease !== undefined && (await releaseFiles(host, candidate)) === "preparing") break;
    } catch (caught) {
      console.log(`[source-plugins] ${part.rom}: ${wordsOf(caught)}`);
    }
  }
}

/** The time a job allows one search. */
export const JOB_SEARCH_MS = 9_000;

/**
 * One file of a game of several, from a source plugin into this plugin's cache, for a job. The first copy with the
 * catalogue's checksum is kept and answered; without one, why not. Throws {@link StillPreparing} while a source plugin
 * is getting it. `limit` is the owner's, in bytes.
 */
export async function fetchFromSourcePlugins(host: Host, wanted: WantedFile, skip: readonly string[], limit: number, found?: Copies): Promise<{ blob: string; size: number; from: string } | { reason: string }> {
  const { part } = wanted;
  const { candidates, waiting } = found ?? (await searchCopies(host, wanted, skip, JOB_SEARCH_MS));
  const digests = [part.sha1, ...(part.alt ?? [])].filter(Boolean).map((sha1) => sha1.toLowerCase());
  const reasons: string[] = [];
  let preparing = false;
  for (const candidate of candidates) {
    if (candidate.pluginRelease === undefined) continue;
    try {
      const files = await releaseFiles(host, candidate);
      if (files === "preparing") preparing = true;
      const [file] = files === "preparing" ? [] : files;
      // An archive's member is no file to copy: only a play has Ether open one.
      // One matched by name is not known to be the file, and nothing here could say.
      if (file === undefined) continue;
      const place = originOf(file.path);
      if (place.byName || memberOf(place.path).container !== undefined) continue;
      if ((file.size ?? 0) > limit) {
        reasons.push("The copy is above your download limit");
        continue;
      }
      const request = { release: candidate.pluginRelease, file: file.path, libraryKey: LIBRARY_KEY, name: part.rom } as unknown as FetchCacheRequest;
      const got = await guardedCacheWrite(host, async () => await host.http.fetchToCache(request));
      const same = digests.length > 0 ? digests.includes(got.sha1.toLowerCase()) : got.crc32.toLowerCase() === part.crc32.toLowerCase() && got.size === part.size;
      if (same) return { blob: got.blob, size: got.size, from: place.origin ?? candidate.indexer ?? "Source plugin" };
      reasons.push("A source plugin's copy has another checksum");
      await new BlobStore(host, LIBRARY_KEY).discard([got.blob], "a source plugin's copy with another checksum");
    } catch (caught) {
      reasons.push(wordsOf(caught));
    }
  }
  if (preparing || (waiting && reasons.length === 0)) throw new StillPreparing(part.rom, preparing);
  return { reason: reasons[0] ?? "No source plugin has it" };
}
