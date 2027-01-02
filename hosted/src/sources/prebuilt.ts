// The built catalogue: every platform's index, built once in CI and downloaded by each install
// (ADR-0076).
//
// An install used to build its catalogue itself: 141 source files, 1.1 GB, parsed in the guest for
// about six hours. Nothing it stored depended on the install, so a scheduled workflow
// (`scripts/build-catalogue.ts`) runs the same import in Node and publishes the result as release
// assets, one release per import format:
//
//   catalogue.json        what the build holds: its format and, per platform, the index blob's SHA-256
//   <slug>.meta.json      the platform's meta (`PlatformMeta`) and its id list (`IndexStore.idText`)
//   <slug>.idx            the index blob, byte for byte what `writePlatform` would have stored
//   <slug>.metadata.json  the platform's metadata: each game's ids elsewhere, and what later sources
//                         add (`catalogue-metadata.ts`, ADR-0081)
//   <slug>.library.json   the platform's Software Library copies, where it has one (ADR-0077)
//   <slug>.minerva.json   the Minerva files whose page SHA-1 its catalogue holds, where the build reads
//                         its Minerva pages (`minerva-digests.ts`)
//   <slug>.rapatches.json how to make each of RetroAchievements' patched games the platform lists
//                         (`rapatches.ts`, ADR-0101)
//   <slug>.romhacking.json how to make each of Romhacking.net's patched games the platform lists
//                         (`romhacking.ts`, ADR-0105)
//
// In the release every file but `catalogue.json` and `<slug>.meta.json` is a ZIP of that one file,
// `<name>.zip` (`scripts/catalogue-release.sh`): 471 MB of files are 176 MB to download. The host takes
// the file out, so what an install keeps, and every hash and size in `catalogue.json`, is the file's.
//
// The catalogue holds every kind of release, so one build serves every owner's choice: the choice acts
// at publish. An install adopts a platform from it before reading any source, and reads the sources
// itself only when the build cannot be had (no release for this format, a platform it lacks, a file
// whose hash is wrong, ids another platform already holds): the import the build runs is this one.

import type { Host } from "../host.ts";
// @marketplace import { catalogueIndex, catalogueMetadata } from "../editions/marketplace.ts";
import { LIBRARY_KEY } from "../library.ts";
import { intoTemporary, normaliseRef } from "./blob.ts";
import { utf8Decode, base64Decode } from "./bytes.ts";
import { IndexStore, type PlatformMeta } from "./store.ts";
import { metadataFileName } from "./catalogue-metadata.ts";
import { keepCloneListRef } from "./clonelists.ts";
import { keepFormerIds, type FormerId } from "./former-ids.ts";
import { compare, fingerprintOf, type Fingerprint } from "./refresh.ts";

/** The repository whose releases hold the built catalogue. */
export const PREBUILT_REPO = "https://github.com/FizzWhirl/ether-retro-games-plugin";

/** The release holding the catalogue of one import format (`INGEST_FORMAT`). */
export function prebuiltTag(format: number): string {
  return `catalogue-${format}`;
}

/** Where the catalogue of one import format is downloaded from. */
export function prebuiltBase(format: number): string {
  return `${PREBUILT_REPO}/releases/download/${prebuiltTag(format)}/`;
}

/** The version of the catalogue's own files; a change is a new layout an older plugin cannot read. */
export const PREBUILT_VERSION = 3;

/** `catalogue.json`. */
export interface PrebuiltIndex {
  version: number;
  /** `INGEST_FORMAT` of the import that built it; only a plugin of the same format adopts it. */
  ingestFormat: number;
  builtAt: string;
  platforms: Record<string, PrebuiltEntry>;
  /** The ids games had in earlier builds (`former-ids.ts`), absent from a build older than the list. */
  former?: readonly FormerId[];
  /** The commit of retool's lists to group releases by (`keepCloneListRef`), and when a build moved to it. */
  cloneLists?: { ref: string; since: string };
}

export interface PrebuiltEntry {
  /** SHA-256 of `<slug>.idx`, the blob's content address. */
  sha256: string;
  bytes: number;
  games: number;
  records: number;
  /** `<slug>.metadata.json` (`catalogue-metadata.ts`): adopted with the index, checked the same way. */
  metadata: { sha256: string; bytes: number; games: number };
  /** `<slug>.library.json` (`software-library.ts`), for a platform with a Software Library. */
  library?: { sha256: string; bytes: number; files: number };
  /** `<slug>.minerva.json` (`minerva-digests.ts`), for a platform whose Minerva pages the build reads. */
  minerva?: { sha256: string; bytes: number; files: number };
  /** `<slug>.rapatches.json` (`rapatches.ts`), for a platform with RetroAchievements' patched games. */
  rapatches?: { sha256: string; bytes: number; files: number };
  /** `<slug>.romhacking.json` (`romhacking.ts`), for a platform with Romhacking.net's patched games. */
  romhacking?: { sha256: string; bytes: number; files: number };
}

/** `<slug>.meta.json`. */
export interface PrebuiltPlatform {
  meta: PlatformMeta;
  ids: string;
}

export function prebuiltIndexName(): string {
  return "catalogue.json";
}

export function prebuiltMetaName(slug: string): string {
  return `${slug}.meta.json`;
}

export function prebuiltBlobName(slug: string): string {
  return `${slug}.idx`;
}

/** What the release calls one of a platform's files. */
export function prebuiltZipName(name: string): string {
  return `${name}.zip`;
}

/** Why a platform was not adopted, said in the log; the install then builds it itself. */
export class NotPrebuilt extends Error {}

/** One instance's copy of `catalogue.json`, for ten minutes: a slice adopts platform after platform. */
const indexes = new Map<string, { at: number; index: PrebuiltIndex; print: Fingerprint | null }>();
const INDEX_FOR_MS = 10 * 60 * 1000;

/** Forget the read `catalogue.json`, for tests. */
export function clearPrebuiltIndex(): void {
  indexes.clear();
}

/**
 * What `url`'s server said of the `catalogue.json` this instance's imports adopt from, or null when it said
 * too little to compare later. Asked again after an import, the server may already have a newer release, and
 * the platform would be recorded as holding it.
 */
export function prebuiltPrint(url: string): Fingerprint | null {
  for (const [base, held] of indexes) if (base + prebuiltIndexName() === url) return held.print;
  return null;
}

/**
 * Drop the read `catalogue.json` when the server's is another now (`print`). An instance that read one in the
 * last ten minutes otherwise adopted the build before from it, over the new one another instance had adopted.
 */
export function dropOldPrebuiltIndex(url: string, print: Fingerprint): void {
  for (const [base, held] of indexes) if (base + prebuiltIndexName() === url && held.print !== null && compare(held.print, print) === "changed") indexes.delete(base);
}

async function fetchText(host: Host, url: string): Promise<{ text: string; print: Fingerprint | null }> {
  const answer = await host.http.fetch({ url, timeoutMs: 60_000 });
  if (answer.status < 200 || answer.status >= 300) throw new NotPrebuilt(`${url} answered ${answer.status}`);
  const print = fingerprintOf(answer.headers ?? {});
  return {
    text: answer.bodyBase64 !== undefined && answer.bodyBase64 !== "" ? utf8Decode(base64Decode(answer.bodyBase64)) : answer.body,
    print: print.etag !== "" || (print.lastModified !== "" && print.size !== null) ? print : null,
  };
}

/** `catalogue.json` at `base`, checked to be one an import of `format` can adopt from. */
export async function prebuiltIndex(host: Host, base: string, format: number, now = Date.now()): Promise<PrebuiltIndex> {
  const held = indexes.get(base);
  if (held !== undefined && now - held.at < INDEX_FOR_MS) return held.index;
  const { text, print } = await fetchText(host, base + prebuiltIndexName());
  // @full-only
  const index = JSON.parse(text) as PrebuiltIndex;
  // @end-full
  // @marketplace const index = catalogueIndex(JSON.parse(text));
  if (index.version !== PREBUILT_VERSION) throw new NotPrebuilt(`the built catalogue is version ${index.version}, and this plugin reads ${PREBUILT_VERSION}`);
  if (index.ingestFormat !== format) throw new NotPrebuilt(`the built catalogue is import format ${index.ingestFormat}, and this plugin's is ${format}`);
  indexes.set(base, { at: now, index, print });
  return index;
}

/**
 * One of a platform's files, downloaded and taken out of its ZIP into the library cache as `cacheName`,
 * and checked to be the one `catalogue.json` names. Answers its blob, which the caller deletes when it
 * is read once.
 */
export async function prebuiltFile(host: Host, base: string, name: string, entry: { sha256: string; bytes: number }, cacheName: string): Promise<string> {
  const zip = await intoTemporary(async (libraryKey) => await host.http.fetchToCache({ url: base + prebuiltZipName(name), libraryKey, name: `${cacheName}.zip` }));
  try {
    const file = await host.archive.extract(zip.blob, 0, { libraryKey: LIBRARY_KEY, name: cacheName });
    const ref = normaliseRef(file.ref);
    if (ref !== `blob:${entry.sha256}` || file.size !== entry.bytes) {
      await Promise.resolve(host.cache.delete(ref)).catch(() => undefined);
      throw new NotPrebuilt(`${name} downloaded as ${ref} (${file.size} bytes), not blob:${entry.sha256} (${entry.bytes} bytes)`);
    }
    return ref;
  } finally {
    await Promise.resolve(host.cache.delete(normaliseRef(zip.blob))).catch(() => undefined);
  }
}

/**
 * Adopt one platform from the built catalogue at `base`: its blob and its metadata file downloaded
 * into the cache, each checked by its hash, and its records written as an import writes them.
 *
 * Answers the platform's meta, or throws `NotPrebuilt` saying why it was not adopted. A platform
 * already holding this build's blob is answered as it is, with nothing written: its `builtAt` is the
 * build's, so it is not published again.
 *
 * **Ids are global, and the build's win.** The build chose them across its own platforms, so its
 * platforms never share one; but an id is a hash, and where two platforms' games hash alike the
 * one imported first keeps it. A platform this install built itself can therefore hold an id the
 * build gave to another (measured: a locally built Genesis held one of the build's Amiga ids, and
 * MSX one of 3DO's), and a blob's ids cannot change without building it again. Such a platform is
 * adopted from the build too, first, which leaves the two as the build has them. Only a holder the
 * build does not have, or cannot give, keeps the platform from being adopted.
 */
export async function adoptPrebuilt(host: Host, store: IndexStore, base: string, format: number, slug: string): Promise<PlatformMeta> {
  return adoptWithHolders(host, store, base, format, slug, new Set());
}

async function adoptWithHolders(
  host: Host,
  store: IndexStore,
  base: string,
  format: number,
  slug: string,
  /** Platforms being adopted further up this call: their ids are about to be the build's. */
  adopting: Set<string>,
): Promise<PlatformMeta> {
  const index = await prebuiltIndex(host, base, format);
  const entry = index.platforms[slug];
  if (entry === undefined) throw new NotPrebuilt(`the built catalogue has no ${slug}`);
  // Before the platform's ids move, so a record filed under an old one is never out of sight.
  await keepFormerIds(host.kv, index.builtAt, index.former);
  await keepCloneListRef(host.kv, index.cloneLists?.ref);
  const ref = `blob:${entry.sha256}`;
  const metadataRef = `blob:${entry.metadata.sha256}`;
  const installed = await store.platform(slug);
  if (
    installed !== null &&
    installed.format === format &&
    // @marketplace // A catalogue the full plugin left names where its lists came from, and would be imported again for ever.
    // @marketplace installed.source.url === "" &&
    installed.blob?.ref === ref &&
    installed.metadata?.ref === metadataRef &&
    (await store.probe(slug, installed))
  ) {
    return installed;
  }

  const platform = JSON.parse((await fetchText(host, base + prebuiltMetaName(slug))).text) as PrebuiltPlatform;
  // @full-only
  const meta = platform.meta;
  // @end-full
  // @marketplace const meta = catalogueMetadata(platform.meta);
  if (meta.slug !== slug || meta.format !== format || meta.blob?.ref !== ref) {
    throw new NotPrebuilt(`${prebuiltMetaName(slug)} does not describe ${prebuiltBlobName(slug)}`);
  }

  // Downloaded and checked before any holder is replaced, so a bad file changes nothing.
  await prebuiltFile(host, base, prebuiltBlobName(slug), entry, `index-${slug}.txt`);
  await prebuiltFile(host, base, metadataFileName(slug), entry.metadata, `metadata-${slug}.json`);

  adopting.add(slug);
  const holders = (await store.holdersOf(slug, idsOf(platform.ids))).filter((holder) => !adopting.has(holder));
  for (const holder of holders) {
    if (index.platforms[holder] === undefined) {
      throw new NotPrebuilt(`an id of ${slug} is held by ${holder}, which this install built itself and the built catalogue does not have`);
    }
    try {
      await adoptWithHolders(host, store, base, format, holder, adopting);
    } catch (caught) {
      throw new NotPrebuilt(`an id of ${slug} is held by ${holder}, which could not be adopted (${caught instanceof Error ? caught.message : String(caught)})`);
    }
    console.log(`[prebuilt] ${holder}: adopted from the built catalogue too, as it held an id the build gave ${slug}`);
  }
  // Marked as the build's, so the daily check asks the build, not the sources, whether it moved.
  return store.adoptPlatform(
    { ...meta, source: { ...meta.source, prebuilt: index.builtAt }, metadata: { ref: metadataRef, bytes: entry.metadata.bytes, games: entry.metadata.games } },
    platform.ids,
  );
}

/** A platform's ids, from the list its meta file carries (`IndexStore.idText`). */
export function idsOf(text: string): number[] {
  const bytes = base64Decode(text);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];
  for (let at = 0; at + 4 <= bytes.length; at += 4) out.push(view.getUint32(at, true));
  return out;
}
