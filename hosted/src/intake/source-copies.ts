// PROTOTYPE. The copies the source plugins offer of one file (`sources/source-plugins.ts`), as a play's sources.

import type { Host } from "../host.ts";
import { noteWanted } from "./wanted.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { rememberVerified, romMime, proofKey, type Part } from "./resolve.ts";
import { archiveMime } from "./listed-copy.ts";
import { declaredDigests } from "../sources/declared.ts";
import { containerFormat } from "../sources/containers.ts";
import { releaseHolds } from "../sources/release-files.ts";
import { NO_SOURCE_PLUGIN, anySourcePlugin, candidatesOf, fetchFromSources, listed, readShelf, resolver, splitMember, writeShelf, type Asked, type Candidate } from "../sources/source-plugins.ts";

/** Digests are checked before a byte is served up to this size, and as the stream passes above it. */
const CHECK_FIRST_BYTES = 64 * 1024 * 1024;

export async function sourcePluginSources(host: Host, game: Asked, deadlineAt: number, id?: string, name = game.part.rom): Promise<{ sources: PlayableSource[]; reasons: string[]; started: boolean }> {
  const { part } = game;
  const nothing = { sources: [], reasons: ["no installed source has it"], started: false };
  if (resolver(host) === undefined || (!part.sha1 && !part.crc32)) return nothing;
  const begun = Date.now();
  let candidates: Candidate[];
  try {
    candidates = await candidatesOf(host, game, Math.max(1_000, deadlineAt - Date.now()));
  } catch (caught) {
    return { sources: [], started: false, reasons: [`source plugins could not be asked: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 160)}`] };
  }
  let started = false;
  const sources: PlayableSource[] = [];
  const whole = game.what !== undefined && game.what !== "rom";
  const digests = whole ? {} : { ...declaredDigests({ sha1: part.sha1, crc32: part.crc32, alt: part.alt ?? [] }), maxBytes: CHECK_FIRST_BYTES };
  const wanted = game.size;
  // An archive served whole says it is one: Ether opens an archive that comes as a disc image, and serves its member.
  const base = { origin: "usenet" as const, pattern: "release" as const, mime: whole ? archiveMime(name) : romMime(part.rom), ...(whole ? (wanted ? { size: wanted } : {}) : part.size === null ? {} : { size: part.size }), ...digests };
  for (const candidate of candidates.slice(0, 6)) {
    if (candidate.pluginRelease !== undefined) {
      const got = await listed(host, candidate);
      if (got.started) started = true;
      if (got.file === null) continue;
      // Another file than the listing named, chosen since: its size is not what the client was told.
      if (wanted && got.file.size && got.file.size !== wanted) continue;
      const { file, member } = whole ? { file: got.file.path, member: undefined } : splitMember(got.file.path);
      const inside = member === undefined ? {} : { container: { format: containerFormat(file) ?? "", volumes: [], member } };
      sources.push({ ...base, ...(whole && got.file.size ? { size: got.file.size } : {}), id: id ?? `plugin:${candidate.pluginRelease.id}`, label: candidate.indexer ?? "source plugin", release: { candidate: candidate as never, file }, ...inside } as PlayableSource);
    } else if (candidate.infoHash !== undefined && (candidate.title ?? "").includes("›")) {
      // Ether keeps only the last segment of a release name, so the path crosses with its slashes swapped.
      const { file, member } = whole ? { file: candidate.title!.replace(/›/g, "/").replace(/^\.\//, ""), member: undefined } : splitMember(candidate.title!.replace(/›/g, "/").replace(/^\.\//, ""));
      const held = await releaseHolds(host, { infoHash: candidate.infoHash, magnet: candidate.magnet, file });
      if (held.checked && (!held.cached || (!held.listed && !held.zipped))) continue;
      const inside = member === undefined ? {} : { container: { format: "", volumes: [], ...(member === "*" ? { memberIndex: 0 } : { member }) } };
      sources.push({ ...base, id: id ?? `torrent:${candidate.infoHash}:${file.slice(-60)}`, label: `${candidate.indexer ?? "source plugin"} via debrid`, release: { infoHash: candidate.infoHash, ...(candidate.magnet ? { magnet: candidate.magnet } : {}), file, cachedOnly: true, candidate: candidate as never }, ...inside } as PlayableSource);
    }
  }
  console.log(`[source-plugins] ${part.rom}: ${candidates.length} answers, ${sources.length} usable${started ? ", one being got" : ""}, ${Date.now() - begun} ms`);
  return sources.length === 0 && !started ? nothing : { sources, started, reasons: [sources.length > 0 ? `${sources.length} from source plugins` : "a source plugin is getting it"] };
}

/**
 * The answer for a ticket that names one listed file whole (an archive, a CHD): the source plugins' copy of it,
 * or pending with no job of this plugin's. When they have none, `gone` notes it, so the next listing names
 * the game's other copy; not when no source plugin is installed, which says nothing about the copy.
 */
export async function listedFromSources(host: Host, asked: Asked & { what: "chd" | "quicker" | "whole" }, id: string, name: string, deadlineAt: number, gone: (why: string) => Promise<unknown>): Promise<object> {
  if (!(await anySourcePlugin(host))) return { sources: [], reasons: [NO_SOURCE_PLUGIN] };
  const got = await sourcePluginSources(host, asked, deadlineAt - 1_000, id, name);
  if (got.started) return { sources: got.sources.filter((source) => source.release?.infoHash !== undefined), pending: true, retryInMs: 3_000, label: `Downloading ${name}`.slice(0, 200), platformSlug: asked.platformSlug, item: name, reasons: got.reasons };
  if (got.sources.length === 0) {
    await gone(got.reasons.join("; "));
    // What was listed is not to be had: the platform's index is copied again and the platform listed anew, first.
    const shelf = await readShelf(host, asked.platformSlug);
    if (shelf !== null) await writeShelf(host, asked.platformSlug, { ...shelf, at: 0 });
    await noteWanted(host.kv, [asked.platformSlug]);
  }
  return { sources: got.sources, reasons: got.reasons };
}

/** The job's own copy, for a file Ether opens only from this plugin's cache (an executable name). */
export async function prepareFromSources(host: Host, platformSlug: string, title: string, part: Part, until: number): Promise<{ note: string; found: boolean }> {
  const got = await fetchFromSources(host, { platformSlug, title, part }, until);
  if ("reason" in got) return { note: `${part.rom}: ${got.reason}`, found: false };
  await rememberVerified(host.kv, proofKey(part), { blob: got.ref, size: got.size, at: new Date().toISOString(), from: "source plugin" });
  return { note: `${part.rom}: from a source plugin, checksum matched`, found: true };
}
