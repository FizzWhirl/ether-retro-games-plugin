// Copies from the source plugins the owner installed (ADR-0128).
//
// This plugin names no source. It asks Ether for one file by its catalogue checksums, through Ether's category
// search with a `rom` lookup (`contributes.source.search`), and Ether asks every installed plugin that declares it.
// An answer is a lazy release holding the file, or a torrent the owner's debrid serves; Ether opens either, and
// checks the bytes against the digests declared here before the device gets them.

import type { Host } from "../host.ts";
import { UNPACKED_IN_TIME_BYTES } from "../limits.ts";
import { romMime, type Part, type ResolveResponse } from "./resolve.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { containerFormat } from "../sources/containers.ts";
import { STREAM_VERIFIED_ABOVE } from "../sources/debrid.ts";
import { declaredDigests } from "../sources/declared.ts";
import { releaseHolds } from "../sources/release-files.ts";
import type { PlayableSource } from "../sources/verify.ts";

/** The Newznab category of console games, and the lookup a source plugin declares beside it. */
export const ROM_CATEGORY = "1000";
export const ROM_LOOKUP = "rom";
/** Copies offered to Ether for one file: it tries them in turn. */
const MAX_COPIES = 6;
/** Ether's own limit on a category search is ten seconds. */
const SEARCH_MS = 9_000;
/** The most indexers Ether takes in one search's `skipIndexers`. */
const MAX_FILTERS = 256;
/** A resolve has to answer in time: with less than this left, the copies read so far are the answer. */
const LAST_READ_MS = 1_500;

/** One file of the catalogue, as a source plugin is asked for it. */
export interface WantedFile {
  platformSlug: string;
  title: string;
  part: Part;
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
  indexers?: Array<{ indexerId?: string }>;
  /** Those still searching when the first results came. */
  pending?: Array<{ indexerId?: string }>;
}

interface Listed {
  candidates?: Array<{ files?: Array<{ path?: string; size?: number }> }>;
}

/** Ether accepts at most 256 bytes in a lookup field. */
export function lookupField(text: string): string {
  let out = text;
  while (utf8Encode(out).length > 250) out = out.slice(0, -1);
  return out;
}

/** The lookup's fields: `check` is `<size>:<crc32>:<sha1>[,<sha1>…]`, whatever the catalogue has of it. */
export function lookupFields({ platformSlug, title, part }: WantedFile): Record<string, string> {
  const sha1s = [part.sha1, ...(part.alt ?? [])].filter(Boolean).slice(0, 5).join(",");
  return {
    platform: platformSlug,
    title: lookupField(title),
    file: lookupField(part.rom),
    check: `${part.size ?? ""}:${part.crc32}:${sha1s}`,
    ...(part.kind ? { kind: part.kind } : {}),
    ...(part.sets?.length ? { sets: lookupField(part.sets.join(",")) } : {}),
  };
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

export function forgetSourcePlugins(): void {
  none.clear();
}

const ask = async <T>(host: Host, query: Record<string, unknown>): Promise<T> => (await (host.sources!.resolve as (query: Record<string, unknown>) => unknown)(query)) as T;

/** Whether a candidate is a source plugin's answer: the owner's indexers match a name, and hold anything called like it. */
const answers = (each: Candidate): boolean => each.pluginRelease !== undefined || (each.infoHash !== undefined && each.title?.includes("›") === true);

async function search(host: Host, wanted: WantedFile, skip: readonly string[], timeoutMs: number): Promise<{ candidates: Candidate[]; asked: boolean; waiting: boolean }> {
  // Ether lists the owner's own indexers and not the source plugins: with those left out, the plugins alone are asked,
  // and an install with none gets its answer at once.
  const own = ((await ask<Found | null>(host, { kind: "indexers" }))?.indexers ?? []).map((each) => each.indexerId ?? "").filter(Boolean);
  const skipIndexers = [...new Set([...own, ...skip])].slice(0, MAX_FILTERS);
  const found = await ask<Found | null>(host, {
    kind: "indexer_search",
    query: `${wanted.title || wanted.part.rom} ${wanted.platformSlug}`,
    category: ROM_CATEGORY,
    firstResults: true,
    timeoutMs,
    lookup: { type: ROM_LOOKUP, fields: lookupFields(wanted) },
    ...(skipIndexers.length > 0 ? { skipIndexers } : {}),
  });
  const waiting = (found?.pending ?? []).length > 0;
  const asked = [...(found?.indexers ?? []), ...(found?.pending ?? [])].some((each) => each.indexerId?.startsWith("plugin:") === true);
  return { candidates: (found?.candidates ?? []).filter(answers).slice(0, MAX_COPIES), asked, waiting };
}

/** Whether the owner has a source plugin that answers, for the setup's step: Ether has no list of them. */
export async function sourcePluginInstalled(host: Host): Promise<boolean> {
  const nothing = { rom: "setup check", sha1: "0".repeat(40), crc32: "", size: null } as Part;
  return await search(host, { platformSlug: "setup", title: "Setup check", part: nothing }, [], 3_000).then(({ asked }) => asked, () => false);
}

async function lazySource(host: Host, candidate: Candidate): Promise<Partial<PlayableSource> | null> {
  const listed = await ask<Listed | null>(host, { kind: "release_files", candidate });
  const path = listed?.candidates?.[0]?.files?.[0]?.path;
  if (path === undefined) return null;
  const { file, ...inside } = memberOf(path);
  return { origin: "plugin", id: `plugin:${candidate.pluginRelease!.id}`, label: candidate.indexer ?? "Source plugin", release: { candidate: candidate as never, file }, ...inside };
}

/** A torrent's release name is the file's path in it, its slashes written `›`: Ether keeps only a name's last segment. */
async function torrentSource(host: Host, candidate: Candidate): Promise<Partial<PlayableSource> | null> {
  const { magnet, indexer } = candidate;
  const infoHash = candidate.infoHash!;
  const { file, ...inside } = memberOf(candidate.title!.replace(/›/g, "/").replace(/^\.\//, ""));
  const holds = await releaseHolds(host, { infoHash, file, ...(magnet ? { magnet } : {}) });
  if (holds.checked && (!holds.cached || (!holds.listed && !holds.zipped))) return null;
  return {
    origin: "torrent",
    id: `torrent:${infoHash}:${file.slice(-60)}`,
    label: `${indexer ?? "Source plugin"} via debrid`,
    release: { infoHash, ...(magnet ? { magnet } : {}), file, cachedOnly: true, candidate: candidate as never },
    ...inside,
  };
}

/** The copies the installed source plugins offer of one file, but for those the owner has indexer search `skip`; null when there is none. */
export async function fromSourcePlugins(host: Host, wanted: WantedFile, skip: readonly string[], deadlineAt: number): Promise<ResolveResponse | null> {
  const { part } = wanted;
  const left = deadlineAt - Date.now();
  if (host.sources === undefined || (!part.sha1 && !part.crc32) || left < LAST_READ_MS) return null;
  const file = `${wanted.platformSlug}:${part.sha1 || part.crc32}`;
  if (Date.now() - (none.get(file) ?? 0) < NONE_FOR_MS) return null;
  const { candidates, waiting } = await search(host, wanted, skip, Math.max(1_000, Math.min(SEARCH_MS, left - 500)));
  const about = {
    pattern: "release",
    mime: romMime(part.rom),
    ...(part.size === null ? {} : { size: part.size }),
    ...declaredDigests({ sha1: part.sha1, crc32: part.crc32, alt: part.alt ?? [] }),
  };
  const sources: PlayableSource[] = [];
  for (const candidate of candidates) {
    if (deadlineAt - Date.now() < LAST_READ_MS) break;
    // One plugin that fails is no reason to pass by another's copy.
    const read = candidate.pluginRelease !== undefined ? lazySource : candidate.infoHash !== undefined ? torrentSource : null;
    const copy = await read?.(host, candidate).catch((caught: unknown) => {
      console.log(`[source-plugins] ${part.rom}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
      return null;
    });
    // Ether reads a file of up to `maxBytes` whole before it serves a byte, and streams a larger one. An archive's member
    // cannot be streamed.
    if (copy) sources.push({ ...about, maxBytes: copy.container === undefined ? STREAM_VERIFIED_ABOVE : UNPACKED_IN_TIME_BYTES, ...copy } as PlayableSource);
  }
  console.log(`[source-plugins] ${part.rom}: ${candidates.length} answers, ${sources.length} usable`);
  if (sources.length > 0) return { sources, reasons: [] };
  if (waiting) return null;
  if (none.size > 200) none.clear();
  none.set(file, Date.now());
  return null;
}
