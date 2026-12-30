// The kind routes Ether calls for playback — resolve and the job a pending resolve names. Split out of `plugin.ts` (architecture review, step 4).

import type { Host } from "../host.ts";
import { json, pageResponse, type Response } from "../http.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "../sources/blob.ts";
import { isZipBytesPart } from "../sources/zip-layout.ts";
import { CollectionIndexer, wantedKeys } from "../providers/collections.ts";
import {
  prepare,
  checkVerified,
  fromUrl,
  proofKey,
  rememberVerified,
  type ArchiveOrigin,
  type Part,
  type ResolveResponse,
} from "../intake/resolve.ts";
import { budgetFor } from "../intake/budget.ts";
import { noteResolved } from "../intake/guided-setup.ts";
// @full-only
import { isMinerva } from "../providers/minerva.ts";
// @end-full
import { loadProviders, orderProviders } from "../providers/registry.ts";
import { wireSource } from "../sources/source-label.ts";
import { verifyInArchive, type PlayableSource } from "../sources/verify.ts";
import { writtenCueSheet } from "../sources/cue-sheet.ts";
import { sha1Hex } from "../sources/sha1.ts";
// @full-only
import { NoPayStationProvider } from "../providers/nopaystation.ts";
// @end-full
import type { Context } from "../romm/routes.ts";
import { appendAll } from "../guest-limits.ts";
import { INDEX_SLICE_MS, buildPlatformIndex } from "./jobs.ts";
import { indexerSources } from "../providers/indexers.ts";
import { extrasOf } from "../sources/extras-index.ts";
import { discOfSet, discPlanKeyOf } from "../sources/whole-archive.ts";
import { readScope, scopeSource, type TicketScope } from "../sources/ticket-scope.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
// @full-only
import { completeDisc, prepareWhole, wholeSource } from "../intake/whole.ts";
// @end-full
import { accessOf } from "../intake/health-census.ts";
import { jobLine } from "../intake/job-line.ts";
// @full-only
import { listedCopySource, prepareListedCopy } from "../intake/listed-copy.ts";
import { chdSource, prepareChd } from "../intake/disc-chd.ts";
import { chdSetAnswer, prepareChdSet, type ChdSetHint } from "../intake/chd-set.ts";
// @end-full
import { setMark, setPreparedKey, sheetAbsent, type SetPreparedMark } from "../intake/set-state.ts";
import { gameIdOf, itemIdOf, jobLabel, requestTitle, safeJson } from "../intake/request.ts";
// @marketplace import { askForNext, isWaiting, waitForSource } from "../editions/marketplace.ts";
import { PENDING_RETRY_MS, currentSources, debridFor, indexerChoice, isArchiveOrgProvider, play, type PlayAnswer, type PlayHints } from "../intake/play.ts";
import { providerOptions } from "../intake/provider-options.ts";
import { forgetNoSource, noSourceKey, rememberNoSource } from "../intake/no-source.ts";
import { httpFailuresIn, noteFailure, noteFailures } from "../sources/health-log.ts";
import { mayPass } from "../sources/retry-wait.ts";
import { readAdded } from "../sources/store.ts";
import { EVERY_KIND } from "../sources/release-kinds.ts";
// @full-only
import { preparePackSet } from "../intake/pack-set.ts";
import { preparePatched } from "../intake/patched.ts";
// @end-full

export function toPart(part: unknown): Part {
  const p = part as Partial<Part> | null;
  return {
    rom: String(p?.rom ?? ""),
    sha1: String(p?.sha1 ?? ""),
    crc32: String(p?.crc32 ?? ""),
    // **Zero is "unknown", not a size.** The publisher writes `size ?? 0` because Ether reads a
    // part's size from the hints, so a DAT with no sizes publishes 0. Read back as a real size, it
    // made every archive member fail the size filter: measured live, one 3DO game found
    // its own USA archive and reported no member matching, having compared none.
    size: typeof p?.size === "number" && p.size > 0 ? p.size : null,
    // Other trusted sources' SHA-1s for the same file (`SetFile.alt`), when the item carries any.
    ...(Array.isArray(p?.alt) && p.alt.length > 0 ? { alt: p.alt.filter((sha1): sha1 is string => typeof sha1 === "string" && /^[0-9a-f]{40}$/i.test(sha1)).map((sha1) => sha1.toLowerCase()) } : {}),
    // The game's kind of release (`SetFile.kind`), when the item carries one Ether passed back intact.
    ...(typeof p?.kind === "string" && EVERY_KIND.has(p.kind) ? { kind: p.kind } : {}),
    // The game's MAME short names (`SetFile.sets`), when the item carries them (ADR-0108).
    ...(Array.isArray(p?.sets) && p.sets.length > 0 ? { sets: p.sets.filter((name): name is string => typeof name === "string" && /^[a-z0-9_]+$/i.test(name)) } : {}),
  };
}

/**
 * The item's hints from a resolve request, narrowed to the requested part.
 *
 * **Since Ether v0.3.15 a multi-part item is resolved one part at a time** (ether#576): Ether reads
 * `hints.parts` (it accepts `rom` as a part's name and reads `size`), and calls this route once per
 * part with a zero-based `partIndex`. A single-part item is asked for `partIndex: 0`. Narrowing
 * here is what makes every reader agree on the part — the resolver, the Minerva lookup, and the
 * prepare job, whose payload is this same request body.
 *
 * A multi-file set is published as its stored ZIP (`gameHints`), so a part may be a run of ZIP
 * bytes (`{size, zip}`) rather than a file; that is reported as `zipRun` with no files to resolve.
 *
 * A request with no `partIndex` (not Ether's: a direct call) keeps every file, and the resolver
 * refuses more than one: a set as a whole, which no single source can answer. A `partIndex`
 * outside the item answers no parts, so the resolver says so instead of guessing.
 */
function readHints(body: unknown): PlayHints | null {
  // **The hints are nested: `core.KindResolveRequest` is `{libraryKey, item, partIndex, client}`.**
  // Reading `body.hints` therefore always found nothing and every resolve answered "the item
  // carries no file hints" — measured live as a 503 `source_unavailable` on a title whose stored
  // item clearly had hints. The flat shape is still accepted so an older probe keeps working.
  const parsed = body as { hints?: { parts?: unknown; platformSlug?: unknown; zipName?: unknown }; item?: { hints?: { parts?: unknown; platformSlug?: unknown; zipName?: unknown } }; partIndex?: unknown } | null;
  const hints = parsed?.item?.hints ?? parsed?.hints;
  if (!hints || !Array.isArray(hints.parts)) return null;
  const raw: unknown[] = hints.parts;
  const files = raw.filter((part) => !isZipBytesPart(part)).map(toPart).filter((part) => part.rom !== "");
  const partIndex = parsed?.partIndex;
  // **A game published as its discs' CHDs** (`intake/chd-set.ts`): its parts are the ZIP of the CHDs,
  // and its catalogue files ride beside them, which every scoped ticket still reads.
  // @full-only
  const chd = hints as { chdSet?: unknown; catalogue?: unknown };
  if (Array.isArray(chd.chdSet) && Array.isArray(chd.catalogue) && typeof hints.zipName === "string") {
    const discs = chd.chdSet as ChdSetHint[];
    const chds = files.map((file) => ({ rom: file.rom, size: file.size ?? 0, crc32: file.crc32 }));
    const at = typeof partIndex === "number" && Number.isInteger(partIndex) && partIndex >= 0 ? partIndex : 0;
    const chosen = raw[at];
    const part = isZipBytesPart(chosen) ? { zipRun: chosen.zip } : { disc: raw.slice(0, at).filter((each) => !isZipBytesPart(each)).length };
    return {
      platformSlug: String(hints.platformSlug ?? ""),
      partCount: raw.length,
      files: (chd.catalogue as unknown[]).map(toPart).filter((file) => file.rom !== ""),
      parts: [],
      zipName: hints.zipName,
      ...(typeof partIndex === "number" ? { partIndex } : {}),
      chdSet: { platformSlug: String(hints.platformSlug ?? ""), zipName: hints.zipName, discs, chds, part },
    };
  }
  // @end-full
  // @marketplace if (Array.isArray((hints as { chdSet?: unknown }).chdSet)) return null;
  const base = {
    platformSlug: String(hints.platformSlug ?? ""),
    partCount: raw.length,
    files,
    ...(typeof hints.zipName === "string" ? { zipName: hints.zipName } : {}),
    ...((hints as { zipFlat?: unknown }).zipFlat === true ? { zipFlat: true } : {}),
  };
  if (typeof partIndex === "number" && Number.isInteger(partIndex) && partIndex >= 0) {
    const chosen = raw[partIndex];
    if (isZipBytesPart(chosen)) return { ...base, parts: [], partIndex, zipRun: chosen.zip };
    const part = chosen === undefined ? undefined : toPart(chosen);
    return { ...base, parts: part !== undefined && part.rom !== "" ? [part] : [], partIndex };
  }
  return { ...base, parts: files };
}

/**
 * One file made resolvable with a job's time: every tier, no download limit. What matters is the
 * verified blob it leaves behind for the retried resolve; the answer says what happened, and which
 * archive the file was found in, for the set's next file.
 */
async function prepareFile(
  ctx: Context,
  part: Part,
  title: string,
  platformSlug: string,
  hint?: ArchiveOrigin,
  /** Whether a stream may answer (`resolveItem`'s `streams`): a lone file, never a zipped set's. */
  prepareOptions: { streams?: boolean } = {},
  /** The catalogue's names for all the item's parts, so a renamed disc's track sheet can be repaired. */
  siblings: readonly string[] = [],
): Promise<{ note: string; found: boolean; archive?: ArchiveOrigin }> {
  // **Hold the seat for as long as the file can take.** A download may run for as long as this call
  // has, and a lease left at its 10 minutes would count a 1 GB disc still downloading as abandoned,
  // so two more jobs could start beside it. Renewed for the file's size at a slow
  // `PREPARE_ASSUMED_BPS`, within the call's own deadline (the owner's, ADR-0065).
  await ctx.keepAlive?.(prepareLeaseMs(part.size, (await budgetFor(ctx)).ms));
  // **A one-track cue sheet is written, not fetched** (`sources/cue-sheet.ts`): extracting it from a
  // solid 7z took as long as the disc's image. Only bytes with the catalogue's SHA-1 are kept.
  const sheet = writtenCueSheet(part.rom, siblings, { sha1: part.sha1, size: part.size });
  if (sheet !== null && part.sha1) {
    const blob = await new BlobStore(ctx.host, LIBRARY_KEY).put(`sheet:${part.sha1}`, sheet);
    await rememberVerified(ctx.host.kv, part.sha1, { blob, size: sheet.length, at: new Date().toISOString() });
    return { note: `${part.rom}: written from its image's name, checksum matched`, found: true, ...(hint === undefined ? {} : { archive: hint }) };
  }
  // **A PSN licence is written from NoPayStation's key** (ADR-0090): the catalogue lists its 16 bytes'
  // SHA-1, and no set holds it.
  // @full-only
  if (part.sha1 && /\.rap$/i.test(part.rom)) return await prepareLicence(ctx, part);
  // @end-full
  // **A RetroAchievements or Romhacking.net hack or translation is made from its base** (ADR-0101,
  // ADR-0105): the base fetched as this job fetches any file, then patched. Null when the catalogue says
  // no patch makes this file.
  // @full-only
  const patched = await preparePatched(ctx.host, part, platformSlug, async (base, baseTitle) => await prepareFile(ctx, base, baseTitle, platformSlug));
  if (patched !== null) return patched;
  // @end-full
  // **The set's archive first.** A set's files usually sit in one archive, and finding it is the
  // expensive part: archive.org searches through every provider tier, about 22 s a file, measured
  // live on a 14-file Neo Geo set whose name the set index does not know. Checking the archive the
  // previous file was found in is one host extract against a cached copy.
  // @full-only
  if (hint !== undefined) {
    const verdict = await verifyInArchive(
      new BlobStore(ctx.host, LIBRARY_KEY),
      part,
      hint.url,
      { name: hint.name, label: hint.label, member: part.rom, siblings },
    );
    if (verdict.ok) {
      if (proofKey(part)) await rememberVerified(ctx.host.kv, proofKey(part), { blob: verdict.blob, size: verdict.size, at: new Date().toISOString(), ...fromUrl(hint.url) });
      return { note: `${part.rom}: verified`, found: true, archive: hint };
    }
  }
  // @end-full
  const options = await providerOptions(ctx.host);
  const providers = orderProviders(loadProviders(ctx.host, options).providers).filter(
    (candidate) => candidate.candidates !== undefined || candidate.verified !== undefined || candidate.wrappers !== undefined,
  );
  const answer = await prepare(ctx.host, new BlobStore(ctx.host, LIBRARY_KEY), providers, {
    title,
    parts: [part],
    optical: isDiscPlatform(platformSlug),
    platformSlug,
    siblings,
  }, { streams: prepareOptions.streams === true, index: providers.some(isArchiveOrgProvider) });
  // Named by what actually happened: a `blobRef` means the bytes were downloaded and hashed; a
  // `range` whose id says `verified`/`stream` was matched by a published digest (or a host hash) and
  // remembered, so the next play streams it (ADR-0032); anything else was only offered for streaming.
  // Saying "verified" for the last would be a lie about the one property this job exists to establish.
  const source = answer.sources[0];
  // @full-only
  const matched = source !== undefined && source.blobRef === undefined && /^(verified|stream):/.test(source.id);
  // @end-full
  // @marketplace const matched = source !== undefined && source.blobRef === undefined;
  const note =
    source === undefined
      ? `${part.rom}: ${missedBecause(answer.reasons)}`
      : source.blobRef !== undefined
        ? // Named by where it came from, so the owner can tell which source served the bytes.
          `${part.rom}: verified${source.label ? ` from ${source.label}` : ""}`
        : matched
          // @full-only
          ? `${part.rom}: matched by its published digest; remembered for streaming from archive.org`
          // @end-full
          // @marketplace ? `${part.rom}: from ${source.label ?? "a source plugin"}`
          : `${part.rom}: offered for streaming, not verified`;
  const found = source !== undefined && (source.blobRef !== undefined || matched);
  return { note, found, ...(answer.archive === undefined ? (hint === undefined ? {} : { archive: hint }) : { archive: answer.archive }) };
}

/** The most failed requests a missed file's note names beside its first reason. */
const FAILURES_NAMED = 2;

/**
 * Why nothing verified a file, for the job's note: the first reason, and any request that failed for a
 * cause that may pass. The note is what the health page reads HTTP failures from (`httpFailuresIn`)
 * and what says whether the file is tried again soon (`mayPass`), and the first reason is often only
 * that the index has no such name.
 */
function missedBecause(reasons: readonly string[]): string {
  const failed = reasons.slice(1).filter(mayPass).slice(0, FAILURES_NAMED);
  return [reasons[0] ?? "nothing could be verified", ...failed].join(" · ");
}

/** A PSN game's licence, from NoPayStation's catalogue, kept as a verified file when its SHA-1 is the listed one. */
// @full-only
async function prepareLicence(ctx: Context, part: Part): Promise<{ note: string; found: boolean }> {
  const loaded = loadProviders(ctx.host, await providerOptions(ctx.host)).providers;
  const nps = loaded.find((candidate): candidate is NoPayStationProvider => candidate instanceof NoPayStationProvider);
  if (nps === undefined) return { note: `${part.rom}: only NoPayStation holds a PSN licence, and it is off`, found: false };
  const bytes = await nps.licence(part.rom).catch(() => null);
  if (bytes === null) return { note: `${part.rom}: NoPayStation's catalogue has no key for it`, found: false };
  if (sha1Hex(bytes) !== part.sha1.toLowerCase()) return { note: `${part.rom}: NoPayStation's key is not the listed licence`, found: false };
  const blob = await new BlobStore(ctx.host, LIBRARY_KEY).put(`rap:${part.sha1}`, bytes);
  await rememberVerified(ctx.host.kv, part.sha1, { blob, size: bytes.length, at: new Date().toISOString() });
  return { note: `${part.rom}: written from NoPayStation's key, checksum matched`, found: true };
}

// @end-full
/** The slowest a play's download is expected to run, for how long it holds its lease: 1 MB/s. */
const PREPARE_ASSUMED_BPS = 1_000_000;

/** How long a download of `size` bytes holds its lease: its time at {@link PREPARE_ASSUMED_BPS}, within what the call has left. */
export function prepareLeaseMs(size: number | null | undefined, callBudgetMs: number): number {
  return Math.min(callBudgetMs, Math.ceil(((size ?? 0) / PREPARE_ASSUMED_BPS) * 1000));
}

/**
 * The largest file the job downloads before searching the owner's indexers, rather than after.
 *
 * Measured 2026-12-01 (ADR-0067, "Measured"): the indexer search the job ran first cost about 20 s,
 * and a 32 MiB download after it 12 to 21 s, so the search cost more than the download; archive.org
 * fetched 64 MiB in 17 to 47 s. A download that fails is rare, so fetching first ends sooner nearly
 * every time, and no release the search found could have played sooner: one is offered only at the
 * resolve after the search and its check. Above it, archive.org's copy may take minutes, and the
 * indexers' releases are searched first so the debrid or Usenet can play it meanwhile (ADR-0044,
 * ADR-0047).
 */
export const DOWNLOAD_BEFORE_SEARCH_BYTES = 64 * 1024 * 1024;

/** Whether the job fetches a file of `size` before searching the indexers ({@link DOWNLOAD_BEFORE_SEARCH_BYTES}); an unknown size is searched first. */
export function downloadsBeforeSearch(size: number | null | undefined): boolean {
  return typeof size === "number" && size > 0 && size <= DOWNLOAD_BEFORE_SEARCH_BYTES;
}

/**
 * `/ether/job/prepare-item` — make one item resolvable, with a job's time.
 *
 * Nothing is fetched before somebody asks for it. A resolve replies
 * `{pending: true, job: "/ether/job/prepare-item"}`, Ether runs this once, and calls the resolve
 * again; the second call answers from what this left behind. Nothing sweeps the catalogue, and
 * nothing is prepared that nobody asked for.
 *
 * It does **both** halves in one job, deliberately. Ether only starts the *first* pending job
 * within a Play (`pending.go`: `if !started && strings.HasPrefix(pending.Job, …)`), so a second
 * pending reply naming a second job would never run. One job therefore does whatever is missing:
 *
 *  1. **the platform's index**, when the platform has none — that is what turns a lookup into one
 *     bucket read instead of a whole-index scan;
 *  2. **the verification**, with a job's budget rather than a viewer's, so a 93 KB archive that
 *     cannot be fetched inside a second is fetched here and its verdict remembered.
 */
export async function prepareItemStep(ctx: Context): Promise<Response> {
  // @full-only
  const reply = await prepareItemCall(ctx);
  // @end-full
  // @marketplace const reply = await prepareItemCall(ctx).catch((caught: unknown) => waitForSource(caught, ctx.body));
  // **The HTTP refusals the call met, for the health page** (`sources/health-log.ts`): each provider
  // names a refused request as `<url> answered <status>` in the notes this progress line joins, so one
  // read of the line notes them all, by source and status, with the game as the sample.
  const progress = (safeJson(reply.body) as { progress?: unknown } | null)?.progress;
  if (typeof progress === "string") {
    const refused = httpFailuresIn(progress);
    if (refused.length > 0) {
      const platform = readPlatformSlug(ctx.body);
      const title = requestTitle(safeJson(ctx.body)) || platform;
      await noteFailures(ctx.host.kv, refused.map((failure) => ({ platform, ...failure, sample: title })));
    }
  }
  return reply;
}

async function prepareItemCall(ctx: Context): Promise<Response> {
  const platformSlug = readPlatformSlug(ctx.body);
  const notes: string[] = [];

  // The verification half, run exactly as a job: no viewer budget, no deferral (this *is* the
  // deferral), and the answer is discarded because the point is what it stores.
  const hints = readHints(ctx.body ? safeJson(ctx.body) : {});
  // The title by the resolve's own rule (`requestTitle`), so the job decides the listed copy as the play did.
  const title = requestTitle(safeJson(ctx.body)) || platformSlug;

  // **The owner's indexers first** (ADR-0044, ADR-0047): checking the releases that name this game
  // takes seconds, and once checked the next resolve offers the ones that can be the dump, so a game
  // archive.org must download for minutes may play from the debrid or Usenet meanwhile.
  //
  // **A file of at most `DOWNLOAD_BEFORE_SEARCH_BYTES` is prepared first, and the indexers searched
  // only if it could not be** (ADR-0067): it is proved and downloaded in about the time the search
  // alone takes, so searching first only delayed it.
  // **A quicker-archive ticket's job fetches that archive and nothing else** (ADR-0070): the download
  // it serves was listed as the archive, so no indexer's release or proven file can answer it.
  // **A scoped ticket's job prepares that one copy** (`sources/ticket-scope.ts`), each at its own point
  // of this job. Every scope is named here, and the compiler holds the switch to all of them, so a new
  // scope cannot be minted and its job then fall through to the game's.
  const scope = readScope((safeJson(ctx.body) as { source?: unknown } | null)?.source);
  let wholeScope: { disc: number | null } | null = null;
  switch (scope.kind) {
    // An update or DLC is the debrid's release (ADR-0042): nothing to prepare.
    // @full-only
    case "extra":
      return json(200, { done: true, progress: jobLine("ready", "An update or DLC comes from the debrid service.") });
    // A listed archive is fetched at once: no indexer's release or proven file answers its ticket (ADR-0070).
    case "quicker":
      if (hints !== null && hints.zipName === undefined && hints.parts.length === 1) {
        const copy = await prepareListedCopy(ctx.host, { platformSlug, title, part: hints.parts[0]! });
        return json(200, { done: true, progress: jobLine(copy.ready ? "ready" : "unusable", copy.note) });
      }
      break;
    // A disc's listed CHD is fetched at once: the listing named it, so the index names it (ADR-0070).
    case "chd": {
      if (hints === null) return json(200, { done: true, progress: jobLine("unusable", "the item carries no file hints") });
      const disc = chdDisc(scope.disc, title, hints.files);
      if (disc === null) return json(200, { done: true, progress: jobLine("unusable", `${title}: no disc ${scope.disc} with one sheet`) });
      const { note, ready, passed } = await prepareChd(ctx.host, { platformSlug, ...disc });
      // A disc's CHD passed by now: its game's disc entries are planned again without it, as its ZIP's are.
      const gameId = gameIdOf(safeJson(ctx.body));
      if (scope.disc !== null && gameId !== null && passed) await ctx.host.kv.delete(discPlanKeyOf(platformSlug, gameId));
      return json(200, { done: true, progress: jobLine(ready ? "ready" : "unusable", note) });
    }
    // A whole archive once the set index below can name it (ADR-0059, ADR-0062).
    case "whole":
      wholeScope = scope;
      break;
    // @end-full
    // @marketplace case "extra":
    // @marketplace case "quicker":
    // @marketplace case "chd":
    // @marketplace case "whole":
    // @marketplace   return json(200, { done: true, progress: jobLine("unusable", "No copy is available for this download") });
    // The game itself: every step below, or its discs' CHDs when it is published as them.
    case "game":
      // @full-only
      if (hints?.chdSet !== undefined) {
        const next = Number((safeJson(ctx.body) as { continuation?: { next?: unknown } } | null)?.continuation?.next ?? 0);
        return json(200, await prepareChdSet(ctx.host, { ...hints.chdSet, title: title || hints.chdSet.zipName }, Number.isInteger(next) ? next : 0));
      }
      // @end-full
      break;
    default: {
      const unread: never = scope;
      return json(200, { done: true, progress: `a scope this job does not prepare: ${JSON.stringify(unread)}` });
    }
  }
  const indexerPart = hints !== null && hints.parts.length === 1 ? hints.parts[0] : undefined;
  const indexers = indexerPart === undefined ? null : await indexerChoice(ctx.host);
  /** Something this job does not fetch may still serve the download: an indexer's release, or Minerva. */
  let others = false;
  const searchIndexers = async (): Promise<void> => {
    if (indexerPart === undefined || indexers === null) return;
    // @marketplace if (isWaiting(ctx.body)) return;
    const listed = await indexerSources(
      ctx.host,
      { title, platformSlug, part: indexerPart },
      Date.now() + 25_000,
      { list: true, indexers },
    ).catch(() => null);
    if (listed !== null) appendAll(notes, listed.reasons);
    if (listed !== null && listed.sources.length > 0) others = true;
    await ctx.keepAlive?.();
  };
  // Only where this job then prepares that one file (the single-part branch below).
  const downloadFirst = indexerPart !== undefined && wholeScope === null && downloadsBeforeSearch(indexerPart.size);
  if (!downloadFirst) await searchIndexers();

  // @full-only
  if (platformSlug !== "") {
    const indexer = new CollectionIndexer(ctx.host.kv, { blobs: new BlobStore(ctx.host, LIBRARY_KEY) });
    if ((await indexer.readiness(platformSlug)) !== "complete") {
      // **Read sets only until one holds this item** (ADR-0023). The index is keyed by name, so a set
      // either holds the title or does not the moment it is read; the build publishes what it has
      // read as a partial index and stops, and the Build or maintenance finishes the rest later. A
      // whole index here measured about 15 minutes on `arcade` while the viewer waited.
      //
      // A partial index that does not hold this item is no answer either: the resolver says
      // "pending" on a miss in one (`lookupIndex`), and this job reads on from where it stopped.
      const want = new Set<string>(wantedKeys(title, ""));
      for (const part of hints === null ? [] : hints.parts.length > 0 ? hints.parts : hints.files) {
        for (const key of wantedKeys(title, part.rom)) want.add(key);
      }
      const built = await buildPlatformIndex(ctx, platformSlug, {
        // Scored against the title alone: a part's file name is often a short MAME name with no tags.
        want: { keys: [...want], names: [title] },
        onSet: async () => await ctx.keepAlive?.(INDEX_SLICE_MS),
      });
      notes.push(`${platformSlug}: ${built.summary}`);
      if (built.state === "partial") {
        // Out of time with sets left and the item not yet seen: come back and read on. The
        // continuation is the original request again, which is what this job reads.
        return json(200, { continueInMs: 0, continuation: {}, progress: jobLine("looking", notes.join(" · ")) });
      }
    }
  }
  if (hints !== null && wholeScope !== null) {
    const whole = await prepareWhole(ctx, wholeScope, { platformSlug, title, ...(hints.zipName === undefined ? {} : { zipName: hints.zipName }), files: hints.files });
    return json(200, { done: true, progress: jobLine(whole.ready ? "ready" : "unusable", whole.note) });
  }
  // @end-full
  let verdict: Parameters<typeof jobLine>[0] = "nothing";
  if (hints !== null && hints.zipRun === 0) {
    // **The first part of a zipped set stands for the whole download**, so every disc not yet proved
    // is prepared before Ether streams a byte (`setState`). **One disc per call**: a call holds one
    // of the plugin's two instances for as long as it runs (`intake/lease.ts`), and a set of six
    // discs in one call held it for minutes. Ether sends every call the original request plus the
    // reply's `continuation` (`action_jobs.go`), so the next disc to look at rides there. The set is
    // marked prepared when the last one is done, whatever the outcome, so a disc no source holds
    // cannot keep the download "preparing" for ever.
    // @full-only
    const { next: start, archive: hint } = readSetProgress(ctx.body);
    // @end-full
    // @marketplace const { next: start } = readSetProgress(ctx.body);
    // @marketplace const hint = undefined;
    // The mark names only a file that was tried and missed. The files after it were never tried, and
    // naming them refused a later set that held only those (`setState`).
    const missing: string[] = [];
    // Whether what stopped the set may pass (`mayPass`): it is then prepared again soon (`setMark`).
    let passing = false;
    const sheets: SetPreparedMark["sheets"] = [];
    // **Cue sheets first.** A sheet says what its disc is made of, and a disc the catalogue holds
    // only part of is refused (ADR-0058): finding that out after every image was downloaded would be
    // the whole cost for nothing. `next` counts along this order.
    const order = [...hints.files.filter((file) => /\.cue$/i.test(file.rom)), ...hints.files.filter((file) => !/\.cue$/i.test(file.rom))];
    // The set's files with any it gained in an earlier call (`completeDisc`): this request still
    // carries the item as it was when the download began.
    // @full-only
    const gameId = gameIdOf(safeJson(ctx.body));
    let files: Part[] = hints.files;
    if (gameId !== null) {
      const have = new Set(files.map((file) => file.rom.toLowerCase()));
      const added = (await readAdded(ctx.host.kv, platformSlug))[String(gameId)] ?? [];
      files = [...files, ...added.filter((part) => !have.has(part.rom.toLowerCase())).map(toPart)];
    }
    // **The files a pack holds, together** (ADR-0111), before any is fetched alone.
    if (start === 0) {
      const together = await preparePackSet(ctx.host, platformSlug, hints.files);
      if (together > 0) notes.push(`${together} of ${hints.files.length} files read together from their pack`);
      await ctx.keepAlive?.();
    }
    // @end-full
    // @marketplace const files = hints.files;
    for (let index = start; index < order.length; index += 1) {
      const part = order[index]!;
      const proved = proofKey(part) !== "" && (await checkVerified(ctx.host, proofKey(part))).blob !== null;
      // @marketplace if (!proved) await askForNext(ctx.host, ctx.body, platformSlug, title, order.slice(index + 1), hints.files.map((file) => file.rom));
      const prepared = proved ? null : await prepareFile(ctx, part, title, platformSlug, hint, {}, hints.files.map((file) => file.rom));
      let absent = await sheetAbsent(ctx.host, part, files);
      // @full-only
      if (absent.length > 0 && gameId !== null) {
        // **The disc's missing tracks from its own archive in a trusted set** (ADR-0060).
        const completed = await completeDisc(ctx, { platformSlug, title, gameId, sheet: part.rom, absent, files }).catch(
          (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
        );
        if (typeof completed === "string") {
          notes.push(`${part.rom}: not completed: ${completed}`);
          passing = mayPass(completed);
        } else {
          files = [...files, ...completed.parts.map(toPart)];
          notes.push(completed.note);
          console.log(`[complete] ${title}: ${completed.note}`);
          absent = [];
        }
        await ctx.keepAlive?.();
      }
      // @end-full
      if (absent.length > 0) {
        notes.push(`stopped: ${part.rom} names ${absent.length} file${absent.length === 1 ? "" : "s"} the catalogue does not hold for this disc (${absent[0]}${absent.length > 1 ? ", …" : ""})`);
        sheets.push({ sha1: part.sha1, absent });
        break;
      }
      if (prepared === null) continue;
      notes.push(prepared.note);
      // **The first disc no source holds settles the set.** It is served whole or not at all, so
      // trying the rest only holds the download lease: an 81-file set went on for eighty more calls
      // while two other games waited behind it. A disc the debrid holds needs no copy and is no miss.
      if (proofKey(part) && (await checkVerified(ctx.host, proofKey(part))).blob === null && !(await heldByDebrid(ctx.host, hints, part))) {
        notes.push(`stopped: the set cannot be whole without ${part.rom}`);
        missing.push(proofKey(part));
        passing = mayPass(prepared.note);
        break;
      }
      if (index + 1 < order.length) {
        return json(200, {
          continueInMs: 0,
          continuation: { next: index + 1, ...(prepared.archive === undefined ? {} : { archive: prepared.archive }) },
          progress: `Preparing file ${index + 2} of ${order.length}. ${notes.join(" · ")}`,
        });
      }
    }
    const mark = await setMark(ctx.host, setPreparedKey(platformSlug, hints.zipName ?? title), { missing, sheets }, passing);
    verdict = missing.length > 0 || sheets.length > 0 ? "incomplete" : "ready";
    // A disc no source holds, or a sheet naming files the set lacks, marks the set unplayable until
    // the mark lapses: the health page shows it, and when the set is tried again. Not one tried again at once.
    if ((missing.length > 0 || sheets.length > 0) && mark.until > Date.now()) {
      await noteFailure(ctx.host.kv, {
        platform: platformSlug,
        source: "zipped set",
        reason: sheets.length > 0 ? "disc incomplete" : "failed-prepare mark",
        sample: hints.zipName ?? title,
        until: mark.until,
      });
    }
  } else if (hints !== null && hints.parts.length === 1) {
    const part = hints.parts[0]!;
    // A continuation that says `minerva` already ran the verification half; only the index is left.
    // @full-only
    const resumingMinerva = (safeJson(ctx.body) as { continuation?: { minerva?: unknown } } | null)?.continuation?.minerva === true;
    // @end-full
    // Whether this job proved or matched a copy; a continuation's earlier call is not known, so only
    // the verified blob below speaks for it.
    let found = false;
    // @full-only
    if (!resumingMinerva) {
    // @end-full
    // @marketplace {
      const prepared = await prepareFile(ctx, part, title, platformSlug, undefined, { streams: hints.zipName === undefined }, hints.files.map((file) => file.rom));
      notes.push(prepared.note);
      found = prepared.found;
      if (downloadFirst && !prepared.found) await searchIndexers();
    }
    // **Minerva's index, when no verified file came of that.** The resolve asks Minerva only after
    // the verified tiers find nothing, and replies pending when its listings were never fetched: a
    // listing can be 8 MB and take a minute to download, which a playback call cannot hold.
    const verified = proofKey(part) !== "" && (await checkVerified(ctx.host, proofKey(part))).blob !== null;
    // @full-only
    if (!verified && hints.zipName === undefined && platformSlug !== "") {
      const step = await prepareMinervaIndex(ctx, platformSlug);
      if (step !== null) {
        notes.push(step.note);
        if (step.files > 0 && (await accessOf(ctx.host).catch(() => null))?.debrid === true) others = true;
        if (step.more) {
          return json(200, { continueInMs: 0, continuation: { minerva: true }, progress: jobLine("looking", notes.join(" · ")) });
        }
      }
    }
    // @end-full
    verdict = verified || found ? "ready" : others ? "others" : "none";
    // **The job's verdict, once it has finished** (`intake/no-source.ts`, #3). The resolve answered
    // pending so this job could look; with nothing proved it would answer pending again, and Ether
    // would hold the download and run this job over and over until its wait ran out. A source this job
    // saved (an indexer release, a Minerva index) still answers first: only the pending is refused.
    if (hints.zipName === undefined) {
      const key = noSourceKey(platformSlug, part);
      if (verified || found) await forgetNoSource(ctx.host, key);
      else {
        const note = notes.join(" · ");
        const until = await rememberNoSource(ctx.host, key, await currentSources(ctx.host), note, mayPass(note));
        if (until > Date.now()) await noteFailure(ctx.host.kv, { platform: platformSlug, source: "every source", reason: "no playable source", sample: title, until });
      }
    }
  }

  return json(200, {
    done: true,
    progress: jobLine(verdict, notes.join(" · ")),
  });
}

/** What a job allows for asking the debrid about one file. */
const HELD_CHECK_MS = 30_000;

/** Whether the operator's debrid holds one disc of a set, so it streams from there unprepared. */
async function heldByDebrid(host: Host, hints: { platformSlug: string; zipName?: string }, part: Part): Promise<boolean> {
  // Well over the 2.5 s a lookup keeps back twice (`VIEWER_FETCH_MS`): given that alone, every one was over before it began.
  const debrid = await debridFor(host, Date.now() + HELD_CHECK_MS);
  return debrid !== null && (await debrid({ platformSlug: hints.platformSlug, parts: [part] }, hints.zipName ?? "")) !== null;
}

/**
 * Build (or continue) Minerva's index for one platform, with a job's time. Null when Minerva is off.
 *
 * `more` when sets are left: the build checks its deadline between listing fetches, and stops with
 * one fetch's worth (`MINERVA_FETCH_MS`) to spare, so the next call reads on from the listings it
 * stored.
 */
// @full-only
async function prepareMinervaIndex(ctx: Context, platformSlug: string): Promise<{ note: string; files: number; more: boolean } | null> {
  const minerva = loadProviders(ctx.host, await providerOptions(ctx.host)).providers.find(isMinerva);
  if (minerva === undefined) return null;
  const budget = await budgetFor(ctx);
  await ctx.keepAlive?.(INDEX_SLICE_MS);
  const deadlineAt = Math.min(budget.deadlineAt, Date.now() + INDEX_SLICE_MS) - MINERVA_FETCH_MS;
  const { index, reasons, needsFetch } = await minerva.ensureIndex(platformSlug, { deadlineAt });
  const files = index === null ? 0 : index.files.length;
  const sets = index === null ? 0 : index.sets.length;
  const note = `minerva ${platformSlug}: ${files} file(s) from ${sets} set(s)${reasons.length > 0 ? ` (${reasons.join("; ")})` : ""}`;
  // A platform Minerva has no set for failed at nothing.
  if (index === null && needsFetch !== true && reasons.length > 0 && (await minerva.setsFor(platformSlug).catch(() => [])).length > 0) {
    await noteFailure(ctx.host.kv, { platform: platformSlug, source: "Minerva index", reason: "not built", sample: reasons[reasons.length - 1]!.replace(/^minerva: /, "") });
  }
  return { note, files, more: needsFetch === true && Date.now() < budget.deadlineAt - MINERVA_FETCH_MS };
}

// @end-full
/**
 * What a build keeps back before it starts another listing. A large one takes up to a minute
 * (`listingPage`), so a call can pass its slice by that much; its seat outlasts it.
 */
const MINERVA_FETCH_MS = 6_000;

/**
 * Where a set's preparation resumes, from the continuation Ether sends back: the `next` file, and the
 * archive the last file was found in.
 */
function readSetProgress(body: string): { next: number; archive?: ArchiveOrigin } {
  const continuation = (safeJson(body) as { continuation?: { next?: unknown; archive?: Partial<ArchiveOrigin> } } | null)?.continuation;
  const next = continuation?.next;
  const archive = continuation?.archive;
  return {
    next: typeof next === "number" && Number.isInteger(next) && next >= 0 ? next : 0,
    ...(typeof archive?.url === "string" && typeof archive.name === "string"
      ? { archive: { url: archive.url, name: archive.name, label: typeof archive.label === "string" ? archive.label : archive.name } }
      : {}),
  };
}

/**
 * The platform a pending resolve's job should prepare.
 *
 * **The job is called with the original resolve request, not with the reply** — Ether reads the job
 * name from the response and then passes `req.Body` as the payload (`action_jobs.go`,
 * `startResolverJob`). Measured: a job that read a top-level `platformSlug` answered "no platform
 * named" in 7 ms, so the platform has to come from the same place the resolve found it.
 *
 * The reply's own `platformSlug` is accepted as a fallback, because that is the documented shape
 * and a future host may hand the reply over instead.
 */
function readPlatformSlug(body: string): string {
  const hints = readHints(body ? safeJson(body) : {});
  if (hints !== null && hints.platformSlug !== "") return hints.platformSlug;
  if (!body) return "";
  try {
    const parsed = JSON.parse(body) as { platformSlug?: unknown };
    return typeof parsed.platformSlug === "string" ? parsed.platformSlug : "";
  } catch {
    return "";
  }
}
/**
 * `POST /ether/v1/kinds/{kind}/resolve` — Ether asking for bytes.
 *
 * A viewer path with a 5 s deadline, and since v0.3.15 a unit budget to match (ether#572). This
 * route still only answers from local state — a remembered verified blob, or the platform's
 * collection index — and replies `pending` with `/ether/job/prepare-item` when the work needs a
 * job's time, because five seconds cannot hold a search plus a download either. A multi-part item
 * is asked for one part at a time (`partIndex`, ether#576), and answers for that part.
 */
export async function resolveKindsItem(ctx: Context, rawBody: unknown): Promise<Response> {
  // How much this call may use is what Ether allows: the deadline, or a smaller unit budget an owner
  // ceiling imposes (`intake/budget.ts`). Taken **first**, so every host call below is counted
  // against it — one budget for the whole call, so no step can plan against more time than is left.
  const budget = await budgetFor(ctx);
  const body = typeof rawBody === "string" ? safeJson(rawBody) : rawBody;
  const hints = readHints(body);
  // **A source-scoped ticket answers its one copy and nothing else** (`sources/ticket-scope.ts`): Ether
  // passes the ticket's `source` and opens only the source with that id.
  const scope = readScope((body as { source?: unknown } | null)?.source);
  if (scope.kind !== "game") {
    const answer = await scopedAnswer(ctx.host, scope, body, hints, budget.deadlineAt);
    await noteSources(ctx, body, answer);
    return await wireReply(ctx.host, answer);
  }
  if (!hints) return await wireReply(ctx.host, { sources: [], reasons: ["the item carries no file hints"] });
  // @full-only
  if (hints.chdSet !== undefined) {
    const answer = await chdSetAnswer(ctx.host, { ...hints.chdSet, title: requestTitle(body) || hints.chdSet.zipName });
    await noteSources(ctx, body, answer);
    return await wireReply(ctx.host, answer);
  }
  // @end-full
  const answer = await play(ctx.host, { hints, title: requestTitle(body) }, budget.deadlineAt);
  await noteSources(ctx, body, answer);
  return await playReply(ctx.host, answer);
}

/**
 * What the guided setup's last step waits for: a source answered for a game a device asked to
 * download (`noteResolved`). A failed note never fails the resolve.
 */
async function noteSources(ctx: Context, body: unknown, answer: object): Promise<void> {
  const sources = (answer as { sources?: unknown }).sources;
  await noteResolved(ctx.host.kv, itemIdOf(body), Array.isArray(sources) ? sources.length : 0).catch(() => undefined);
}

/**
 * Ether's reply for a play: the sources, or *pending* with the retry its wait asks and the job that
 * prepares the item. **The job is handed this reply**, so the platform and the item travel with it.
 */
async function playReply(host: Host, answer: PlayAnswer): Promise<Response> {
  if (answer.kind === "settled") return await wireReply(host, { sources: answer.sources, reasons: answer.reasons });
  return await wireReply(host, {
    // An empty list when nothing is ready: `sources` is part of the reply shape, and `pending: true`
    // is what Ether acts on. Beside `pending`, only torrents (Ether v0.3.23, ether#853).
    sources: answer.sources,
    pending: true,
    retryInMs: PENDING_RETRY_MS[answer.wait],
    job: "/ether/job/prepare-item",
    label: jobLabel(answer.wait === "download" ? `Downloading ${answer.item} to play` : `Finding a copy of ${answer.item} to play`),
    platformSlug: answer.platformSlug,
    item: answer.item,
    reasons: answer.reasons,
  });
}

/**
 * A resolve reply as Ether reads it: each source without its `origin` and `from`, which are the
 * plugin's own, and named for Ether's History (`wireSource`).
 *
 * **`allowStereo`**: Ether reads "3D" or "TAB" after a year in a name as 3D video (`releaseparse.StereoName`:
 * a game by "3D Realms" or "Tab Books") and leaves that copy out of a play unless the reply allows it.
 */
async function wireReply(host: Host, reply: object): Promise<Response> {
  const sources = (reply as { sources?: unknown }).sources;
  if (!Array.isArray(sources)) return pageResponse(reply);
  const wired: object[] = [];
  for (const source of sources as PlayableSource[]) wired.push(await wireSource(host, source));
  return pageResponse({ ...reply, allowStereo: true, sources: wired });
}

/** What the source toggles resolve to: one boolean per provider key. */
export type ProviderToggleSettings = Record<string, boolean>;

/**
 * The answer for a source-scoped ticket, by its scope. Every scope a ticket can carry is answered here;
 * the compiler holds the switch to all of them, so a new one cannot be minted and then go unread.
 */
// @full-only
async function scopedAnswer(
  host: Host,
  scope: Exclude<TicketScope, { kind: "game" }>,
  body: unknown,
  hints: ReturnType<typeof readHints>,
  deadlineAt: number,
): Promise<object> {
  switch (scope.kind) {
    // **One update or DLC of the game** (ADR-0042), leaving the game's own resolve and cache alone.
    case "extra":
      return await extraSource(host, body, scope.at);
    // **A one-file game's listed archive, whole, as the RomM listing named it** (ADR-0070).
    case "quicker": {
      const part = hints !== null && hints.zipName === undefined && hints.parts.length === 1 ? hints.parts[0]! : null;
      if (hints === null) return { sources: [], reasons: ["the item carries no file hints"] };
      if (part === null) return { sources: [], reasons: ["only a one-file game is served as a trusted set's archive"] };
      return await listedCopySource(host, { platformSlug: hints.platformSlug, title: requestTitle(body), part }, scope.size);
    }
    // **A disc game's listed CHD, whole, as the RomM listing named it** (ADR-0070, amended 2026-12-17).
    case "chd": {
      if (hints === null) return { sources: [], reasons: ["the item carries no file hints"] };
      const disc = chdDisc(scope.disc, requestTitle(body), hints.files);
      if (disc === null) return { sources: [], reasons: [`this game has no disc ${scope.disc} with one sheet`] };
      return await chdSource(host, { platformSlug: hints.platformSlug, ...disc }, scopeSource(scope));
    }
    // **The set's own trusted archive, or one disc's** (`archive`, `archive:<disc>`; ADR-0059, ADR-0062).
    case "whole": {
      if (hints === null) return { sources: [], reasons: ["the item carries no file hints"] };
      if (scope.disc === null) return await wholeSource(host, body, hints, deadlineAt);
      const discSet = discOfSet(hints.files, scope.disc);
      if (discSet === null) return { sources: [], reasons: [`this game has no disc ${scope.disc} with one sheet`] };
      return await wholeSource(host, body, { platformSlug: hints.platformSlug, zipName: discSet.title, files: discSet.files }, deadlineAt, discSet.title);
    }
  }
}

// @end-full
// @marketplace async function scopedAnswer() { return { sources: [], reasons: ["No copy is available for this download"] }; }
/** The game, or one disc of it, a CHD ticket names: the disc's own title and files. */
function chdDisc<T extends { rom: string }>(disc: number | null, title: string, files: T[]): { title: string; files: T[] } | null {
  if (disc === null) return { title, files };
  return discOfSet(files, disc);
}

/**
 * The `extra:N` source of a game: its N-th update or DLC, a file of a Minerva set's torrent that the
 * debrid held when the extras were indexed. The exact length from the torrent is declared, so Ether
 * refuses anything else; the zip is served as it is, and Argosy unpacks it.
 */
// @full-only
export async function extraSource(host: Host, body: unknown, at: number | null): Promise<ResolveResponse> {
  const source = scopeSource({ kind: "extra", at });
  const itemId = itemIdOf(body);
  const match = /^game\.([^.]+)\.(\d+)$/.exec(itemId);
  if (match === null || at === null) return { sources: [], reasons: [`${source}: not an extra of a game`] };
  const extra = (await extrasOf(host, match[1]!, Number(match[2])))[at];
  if (extra === undefined) return { sources: [], reasons: [`${source}: the game has no such extra now`] };
  return {
    sources: [
      {
        id: source,
        origin: "extra",
        pattern: "release",
        mime: "application/zip",
        size: extra.size,
        label: `${extra.kind === "update" ? "update" : "DLC"} from Minerva's ${extra.set.path.replace(/\/$/, "")}`,
        release: {
          magnet: `magnet:?xt=urn:btih:${extra.set.infoHash}&dn=Minerva_Myrient`,
          infoHash: extra.set.infoHash,
          file: extra.name,
          ...(extra.set.files > 0 ? { fileCount: extra.set.files } : {}),
        },
      },
    ],
    reasons: [],
  };
}
// @end-full

