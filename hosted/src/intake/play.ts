// The play: which copy answers Ether's own resolve of a game, and in what order (ADR-0034, ADR-0047,
// ADR-0050, ADR-0053, ADR-0067, ADR-0071). Everything a playback request may do inside its five
// seconds: a set's state and its ZIP's own bytes, a verified blob, the debrid's copy first, the listed
// copy's debrid answer, the local tiers (`intake/resolve.ts`), the owner's indexers, then Minerva's
// releases. Anything that needs a job's time is *pending*, and the job (`prepare-item`) does it.
//
// `routes/kinds.ts` reads Ether's request, answers a source-scoped ticket itself, and turns a
// `PlayAnswer` into Ether's reply: the retry each wait means, the job's path, and each source without
// its `origin`, which is the plugin's own.

import { NO_SOURCE_PLUGIN, anySourcePlugin } from "../sources/source-plugins.ts";
import { discArchive } from "../sources/whole-archive.ts";
import { mayBePatched } from "./patched.ts";
import { LISTING } from "../edition.ts";
import { setReadiness } from "../sources/source-plugins.ts";
import { sourcePluginSources } from "./source-copies.ts";
import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { appendAll } from "../guest-limits.ts";
import { indexerSkip } from "../settings.ts";
import { allowsUncachedTorrents, indexerSources, isUncachedTorrent, type IndexerChoice } from "../providers/indexers.ts";
import { isMinerva, type MinervaProvider } from "../providers/minerva.ts";
import { loadProviders, orderProviders } from "../providers/registry.ts";
import { BlobStore } from "../sources/blob.ts";
import { STREAM_VERIFIED_ABOVE, cachedHashes, magnetInfoHash } from "../sources/debrid.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
import { releaseHolds } from "../sources/release-files.ts";
import { waitWords } from "../sources/retry-wait.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { zipBytes } from "../sources/zip-layout.ts";
import type { ChdSetRequest } from "./chd-set.ts";
import { debridAnswer, decideCopy, decisionFor, listedCopySource, readRecordsOnce } from "./listed-copy.ts";
import { noSourceKey, noSourceVerdict, sourcesPrint } from "./no-source.ts";
import { noteFailure } from "../sources/health-log.ts";
import { providerOptions } from "./provider-options.ts";
import {
  INDEX_RESERVE_MS,
  VIEWER_FETCH_MS,
  VIEWER_INDEX_READ_MS,
  answerFromLocal,
  answerFromVerified,
  checkVerified,
  proofKey,
  type Part,
  type ResolveResponse,
} from "./resolve.ts";
import { absentTracks, readSetMark, setPreparedKey, setState } from "./set-state.ts";
import { refusedAsExecutable } from "../sources/executable.ts";
import { jobFetches } from "../limits.ts";

/** The parts and title an item's hints carry, narrowed to the part Ether asked for. */
export interface PlayHints {
  platformSlug: string;
  /** The files to resolve: the one named by `partIndex`, or every file when none was named. */
  parts: Part[];
  /** How many parts the item has, whatever `parts` was narrowed to. */
  partCount: number;
  /** The part Ether asked for (`KindResolveRequest.partIndex`, ether#576), when it named one. */
  partIndex?: number;
  /** Set when the requested part is a run of the set's ZIP bytes rather than a file. */
  zipRun?: number;
  /** The set's name, for its playlist, when the item is published as a ZIP. */
  zipName?: string;
  /** The ZIP holds the set's files and no playlist: a set kept zipped (`setArchive`, ADR-0058). */
  zipFlat?: boolean;
  /** Every file of the item, in order, for recomputing its ZIP. */
  files: Part[];
  /**
   * A game published as its discs' CHDs (`intake/chd-set.ts`): the requested part as that ZIP's, and
   * what it is laid out from. `files` is then the catalogue's, which a disc's own ticket names its disc by.
   */
  chdSet?: Omit<ChdSetRequest, "title">;
}


/** A play of one game, as Ether's request names it. */
export interface PlayRequest {
  hints: PlayHints;
  /** The game's title by the one rule (`requestTitle`, `intake/request.ts`); empty when it has none. */
  title: string;
}

/**
 * How soon Ether should ask again while the job works ({@link PENDING_RETRY_MS}): `index` when the
 * answer is the set index or a check the job finishes in moments, `download` when it is a download.
 */
export type PendingWait = "index" | "download";

/** The retry each wait asks of Ether (`retryInMs`; Ether clamps it to 250–5000 ms and retries within 25 s). */
export const PENDING_RETRY_MS: Record<PendingWait, number> = {
  // Long enough that the index has a chance, short enough not to waste the attempt's 25 s.
  index: 1_500,
  // A set's discs, an archive or a Minerva listing is being downloaded: asking sooner finds nothing new.
  download: 5_000,
};

/**
 * What a play answers: the sources, in Ether's order (none, with the reasons, is a refusal), or
 * *pending* while `prepare-item` works, with any sources Ether may try meanwhile.
 */
export type PlayAnswer =
  | { kind: "settled"; sources: PlayableSource[]; reasons: string[] }
  | { kind: "pending"; wait: PendingWait; sources: PlayableSource[]; platformSlug: string; item: string; reasons: string[]; elsewhere?: true };

/**
 * Ether's own resolve of a game, inside `deadlineAt`. A source-scoped ticket never comes here: its
 * scope answers it (`scopedAnswer`, `routes/kinds.ts`).
 */
export async function play(through: Host, request: PlayRequest, deadlineAt: number): Promise<PlayAnswer> {
  const host = readRecordsOnce(through);
  const answer = await chooseSources(host, request, deadlineAt);
  if (!answer.sources.some(refusedAsExecutable)) return answer;
  const part = request.hints.parts.length === 1 ? request.hints.parts[0]! : null;
  return withoutExecutables(answer, request, part !== null && (await jobFetches(host, part.size)));
}

/**
 * A play's answer without the sources Ether refuses as executables (`sources/executable.ts`): a DOS or
 * Windows game's `.exe`, a J2ME `.jar`, offered by range, as a member or as a release. Ether opens such
 * a game only from the plugin's verified blob, so an answer left with nothing waits for the job's
 * download (`jobDownloads`), or is refused when the file is over what the job may download.
 */
export function withoutExecutables(answer: PlayAnswer, request: PlayRequest, jobDownloads: boolean): PlayAnswer {
  const sources = answer.sources.filter((source) => !refusedAsExecutable(source));
  if (sources.length === answer.sources.length) return answer;
  if (answer.kind === "pending" || sources.length > 0) return { ...answer, sources };
  const why = "Ether opens a file with an executable name only from the plugin's own verified download";
  if (!jobDownloads) return { kind: "settled", sources, reasons: [...answer.reasons, `${why}, and this one is over the owner's download limit`] };
  const item = request.title || request.hints.parts[0]?.rom || "";
  return { kind: "pending", wait: "download", sources, platformSlug: request.hints.platformSlug, item, reasons: [...answer.reasons, `${why}, which a job makes`] };
}

/** Which copies answer a play, before {@link play} drops the ones Ether would refuse. */
async function chooseSources(host: Host, request: PlayRequest, deadlineAt: number): Promise<PlayAnswer> {
  const { hints, title } = request;
  const settled = (reply: { sources: PlayableSource[]; reasons: string[] }): PlayAnswer => ({ kind: "settled", sources: reply.sources, reasons: reply.reasons });
  // **A game a job looked for and found nothing for is refused, not held** (`intake/no-source.ts`,
  // #3). Every pending answer goes through this: with a fresh verdict recorded under the same
  // sources, the job already ran and would find nothing again, while Ether held the download and ran
  // it every half minute for the whole of its wait. Sources still answer as before, so a copy found
  // since (a verified blob, a release a job checked, the debrid's) plays despite it. A one-file game's
  // verdict only (ADR-0053): a set's has none.
  const verdictKey = hints.zipName === undefined && hints.parts.length === 1 ? noSourceKey(hints.platformSlug, hints.parts[0]!) : null;
  const pending = async (wait: PendingWait, reply: { sources: PlayableSource[]; platformSlug: string; item: string; reasons: string[] }): Promise<PlayAnswer> => {
    const refused = verdictKey === null ? null : await noSourceVerdict(host, verdictKey, await currentSources(host));
    if (refused === null) return { kind: "pending", wait, ...reply };
    // A play the verdict refuses counts on the health page under the job's own note.
    await noteFailure(host.kv, { platform: hints.platformSlug, source: "every source", reason: "no playable source", sample: title });
    return { kind: "settled", sources: reply.sources, reasons: [...reply.reasons, refused] };
  };

  if (LISTING && hints.zipRun === 0) {
    const own = await setState(host, hints);
    if (own === "ready") return await zipRunAnswer(host, hints);
    const state = await setReadiness(host, hints.platformSlug, title, hints.zipName ?? title, hints.files, deadlineAt - 1_000);
    if (state === "ready") return await zipRunAnswer(host, hints);
    if (state === "started") return { kind: "pending", wait: "download", elsewhere: true, sources: [], platformSlug: hints.platformSlug, item: hints.zipName ?? title, reasons: ["a source plugin is getting the set's files"] };
    // A disc whose catalogue record lacks tracks: this plugin's job takes them from the disc's own archive (ADR-0060).
    let completing = false;
    for (const { rom } of own === "prepare" ? hints.files.filter((file) => /\.cue$/i.test(file.rom)) : []) completing ||= (await discArchive(host, { platformSlug: hints.platformSlug, title, sheet: rom })) !== null;
    if (completing) {
      return await pending("download", { sources: [], platformSlug: hints.platformSlug, item: hints.zipName ?? title, reasons: ["the set's files are being completed from the disc's own archive"] });
    }
    return settled({ sources: [], reasons: [(await anySourcePlugin(host)) ? "no installed source has every file of this set" : NO_SOURCE_PLUGIN] });
  }
  if (LISTING && hints.platformSlug !== "tic-80" && hints.parts.length === 1 && (await checkVerified(host, proofKey(hints.parts[0]!))).blob === null) {
    // The copy the listing names, first (ADR-0070): a set's own archive or image, whole.
    if (hints.zipName === undefined) {
      const game = { platformSlug: hints.platformSlug, title, part: hints.parts[0]! };
      const listed = await decideCopy(host, game);
      if (listed.kind === "quicker" || listed.kind === "debrid") {
        const named = (await listedCopySource(host, game, null, deadlineAt)) as { sources: PlayableSource[]; reasons: string[]; pending?: true };
        if (named.pending === true) return { kind: "pending", wait: "download", elsewhere: true, sources: named.sources, platformSlug: hints.platformSlug, item: hints.parts[0]!.rom, reasons: named.reasons };
        if (named.sources.length > 0) return settled(named);
      }
    }
    const found = await sourcePluginSources(host, { title, platformSlug: hints.platformSlug, part: hints.parts[0]!, ...(hints.zipName === undefined ? {} : { set: { name: hints.zipName, of: hints.files.length } }) }, deadlineAt - 1_000);
    if (found.sources.length > 0 && !found.started) return settled(found);
    if (found.started) return { kind: "pending", wait: "download", elsewhere: true, sources: found.sources, platformSlug: hints.platformSlug, item: hints.parts[0]!.rom, reasons: found.reasons };
  }

  // A set's discs the debrid holds stream from it, so the set need not wait for archive.org's copies.
  const debrid = await debridFor(host, deadlineAt);
  if (hints.zipRun !== undefined) {
    const held = debrid === null ? undefined : async (part: Part) => (await debrid({ platformSlug: hints.platformSlug, parts: [part] }, hints.zipName ?? "")) !== null;
    const state = hints.zipRun === 0 ? await setState(host, hints, Date.now, held) : "ready";
    if (state === "incomplete" || state === "unprovable") {
      // A play the set's mark refuses counts on the health page under the job's own note of the mark.
      await noteFailure(host.kv, {
        platform: hints.platformSlug,
        source: "zipped set",
        reason: state === "incomplete" ? "disc incomplete" : "failed-prepare mark",
        sample: hints.zipName ?? title,
      });
    }
    if (state === "incomplete") {
      const mark = readSetMark(await host.kv.get(setPreparedKey(hints.platformSlug, hints.zipName ?? "")));
      const absent = mark === null ? [] : absentTracks(mark, hints.files);
      return settled({
        sources: [],
        reasons: [
          `${hints.zipName ?? "this set"}: its cue sheet names ${absent.length} file${absent.length === 1 ? "" : "s"} the catalogue does not hold for this disc ` +
            `(${absent.slice(0, 3).join(", ")}${absent.length > 3 ? ", …" : ""}), so it would not play and is not served`,
        ],
      });
    }
    if (state === "unprovable") {
      const mark = readSetMark(await host.kv.get(setPreparedKey(hints.platformSlug, hints.zipName ?? "")));
      return settled({
        sources: [],
        reasons: [
          `${hints.zipName ?? "this set"}: no source gave a verified copy of every disc, so the archive is not streamed ` +
            `(a missing disc would end the download part-way)${mark === null || mark.until <= Date.now() ? "" : `; it is tried again in ${waitWords(mark.until - Date.now())}`}`,
        ],
      });
    }
    if (state === "prepare") {
      // The pending reply Ether acts on: it starts `prepare-item` with this request — part 0 — as its
      // payload, and that job prepares every disc of the set.
      return await pending("download", {
        sources: [],
        platformSlug: hints.platformSlug,
        item: hints.zipName ?? hints.platformSlug,
        reasons: [`${hints.zipName ?? "this set"}: its discs are being downloaded and verified before the archive is streamed`],
      });
    }
    return await zipRunAnswer(host, hints);
  }
  if (hints.partCount === 0) {
    // Published without parts because its files would not fit an item's hints (`itemParts`).
    return settled({ sources: [], reasons: ["this set has too many files to describe on one Ether item, so it cannot be played here"] });
  }
  if (hints.partIndex !== undefined && hints.parts.length === 0) {
    return settled({
      sources: [],
      reasons: [`part ${hints.partIndex} was asked for, and this item has ${hints.partCount} part${hints.partCount === 1 ? "" : "s"}`],
    });
  }

  // **A file of a zipped set is never fetched during playback.** Its stream is opened part by part,
  // usually long after part 0 was found ready; a file with no live verification by then (its blob
  // evicted from the cache, say) used to fall through to the index tier inside a five-second
  // playback call, which downloads. Measured live on v0.3.16: every such call ran out its deadline,
  // and five of them disabled the plugin. It is pending instead, and `prepare-item` proves the file.
  const setFile = hints.zipName !== undefined && hints.parts.length === 1 ? hints.parts[0]! : null;
  if (setFile !== null && proofKey(setFile) !== "" && (await checkVerified(host, proofKey(setFile))).blob === null) {
    const fromDebrid = debrid === null ? null : await debrid({ platformSlug: hints.platformSlug, parts: [setFile] }, hints.zipName ?? "");
    if (fromDebrid !== null) return settled(fromDebrid);
    return await pending("download", {
      sources: [],
      platformSlug: hints.platformSlug,
      item: setFile.rom,
      reasons: [`${setFile.rom}: this file of ${hints.zipName} is being downloaded and verified again`],
    });
  }

  const blobs = new BlobStore(host, LIBRARY_KEY);

  // Which providers are on is the owner's choice, and one that fails to build is reported rather than
  // silently absent: an owner who turned one on and got nothing could not tell "no matches" from "it
  // never loaded".
  const options = await providerOptions(host);
  const loaded = loadProviders(host, options);
  // Ordered: a direct source before a wrapper.
  const providers = orderProviders(loaded.providers);
  const searchable = providers.filter(
    (candidate) => candidate.candidates !== undefined || candidate.verified !== undefined || candidate.wrappers !== undefined,
  );
  // Minerva answers only as a `release`, so it is not in the resolver's tiers; it is found
  // here and asked after them. Naming it by key rather than by position is deliberate:
  // ordering is a preference, and this is the one provider whose answer needs its own
  // shape handled below.
  const minerva = providers.find(isMinerva);
  if (searchable.length === 0 && minerva === undefined) {
    return settled({
      sources: [],
      reasons: [
        "no enabled provider can search for a file, so nothing could resolve",
        ...loaded.errors,
      ],
    });
  }

  // A disc platform gets the optical formats first; the catalogue's own region is not
  // a search input because it is not in the title.
  const optical = isDiscPlatform(hints.platformSlug);

  // **One listed-copy decision for the whole play** (ADR-0070), shared by the debrid answer and every
  // local tier, and bounded by the play's deadline: out of time, the play answers pending.
  const listed =
    hints.parts.length === 1
      ? decisionFor(host, { platformSlug: hints.platformSlug, title: title || hints.platformSlug, part: hints.parts[0]! }, () => Date.now() + VIEWER_INDEX_READ_MS < deadlineAt - INDEX_RESERVE_MS)
      : undefined;
  const localRequest = { title: title || hints.platformSlug, parts: hints.parts, optical, platformSlug: hints.platformSlug, ...(listed === undefined ? {} : { listed }) };
  // **The set index and remembered streams are archive.org's**, so they answer only while that
  // source is on. Measured: with it off, NoPayStation alone kept `searchable` non-empty and a Virtual
  // Boy game was still streamed out of an archive.org 7z. With it off, a verified file still plays,
  // and another enabled provider gets the job (`prepare-item`, which skips the index too).
  const archiveOn = searchable.some(isArchiveOrgProvider);
  // Deferred to the job only for a platform one of them covers; otherwise only a release source
  // can answer, and the Minerva step below asks for one (a pending answer would stop it).
  const jobCanSearch = hints.platformSlug !== "" && searchable.some((candidate) => candidate.covers?.(hints.platformSlug) ?? true);
  // **A small file the debrid already holds plays from it first** (ADR-0034). Measured on Ether
  // v0.3.17 with a debrid, the same small games: 1.3–2.2 s to the whole file through the debrid
  // against 6.5–11.7 s out of archive.org's archives. Ether checks the catalogue's digests either
  // way. Only where it was measured: a file of at most `STREAM_VERIFIED_ABOVE` (Ether reads a
  // digest-declared release whole inside a 30 s open, and a debrid's rate on large files is not
  // measured), and only when `release_files` says the debrid holds the torrent and lists the file.
  // archive.org's own answer follows as the fallback, from local data in a bounded time.
  // A file this plugin already verified is a blob read, faster than either, so it is checked first.
  const nothingHeld = archiveOn && minerva !== undefined && (await answerFromVerified(host, localRequest)) === null;
  // **A one-file game whose listed archive the debrid holds, or that only Minerva holds** (ADR-0071):
  // with no copy held, the debrid's copy of the listed file, at the listed size, before archive.org's.
  const onePart = hints.zipName === undefined && hints.parts.length === 1 ? hints.parts[0]! : null;
  if (nothingHeld && onePart !== null) {
    const fromDebrid = (await debridAnswer(host, { platformSlug: hints.platformSlug, title: title || hints.platformSlug, part: onePart }, localRequest.listed!)) as
      | { sources: PlayableSource[]; reasons: string[]; pending?: true; platformSlug?: string; item?: string }
      | null;
    if (fromDebrid !== null) {
      return fromDebrid.pending === true
        ? await pending("download", { sources: fromDebrid.sources, platformSlug: fromDebrid.platformSlug ?? hints.platformSlug, item: fromDebrid.item ?? onePart.rom, reasons: fromDebrid.reasons })
        : settled(fromDebrid);
    }
  }
  const preferred = nothingHeld ? await debridFirst(host, minerva!, hints, title, deadlineAt) : null;
  if (preferred !== null) {
    const local = await answerFromLocal(host, blobs, localRequest, {
      budgetMs: Math.min(DEBRID_FIRST_FALLBACK_MS, Math.max(0, deadlineAt - Date.now() - VIEWER_FETCH_MS)),
    }).catch(() => null);
    return settled({
      sources: sameTier([...preferred.sources, ...(local?.sources ?? [])], hints.parts[0]?.sha1 ?? ""),
      reasons: [...preferred.reasons, ...(local?.reasons ?? []), ...loaded.errors],
    });
  }
  const answer: ResolveResponse =
    !archiveOn
      ? // A file already verified is still served (`answerFromVerified`); a false "could not
        // resolve" reason here would be worse than none.
        ((await answerFromVerified(host, localRequest)) ??
        (jobCanSearch
          ? { sources: [], reasons: ["the Internet Archive source is off, so another enabled source is asked by a job"], pending: { platformSlug: hints.platformSlug } }
          : { sources: [], reasons: [] }))
      : // **Local tiers only.** A viewer budget (five seconds) cannot reliably hold a search plus a
        // download; before v0.3.15 it was one second, and trying one died with `governance budget
        // exceeded` and the client saw a bare 503. `answerFromLocal` takes no provider, so it cannot search, and
        // anything needing more time comes back `pending` for `/ether/job/prepare-item`. The
        // providers still gate whether it runs at all: the index is a provider's data.
        await answerFromLocal(
          host,
          blobs,
          localRequest,
          { budgetMs: Math.max(0, deadlineAt - Date.now()) },
        );

  // **A RetroAchievements or Romhacking.net hack or translation is made by the job** (ADR-0101,
  // ADR-0105): no source holds the patched file, so it is pending until the job patches its base, and
  // refused by `pending` once the job could not.
  if (onePart !== null && answer.sources.length === 0 && answer.pending === undefined && mayBePatched(hints.platformSlug, onePart)) {
    return await pending("download", {
      sources: [],
      platformSlug: hints.platformSlug,
      item: title || onePart.rom,
      reasons: [...answer.reasons, ...loaded.errors, `${onePart.rom}: made by patching its base, which a job does`],
    });
  }

  // **A file a source is known to hold only in an archive is fetched by the job** (ADR-0091): an
  // En-ROMs translation sits in a per-game ZIP that no set index lists and a play cannot download.
  // Without this, the play started the job only when something else was still pending (Minerva's
  // listings), and a cold play once those were fetched answered 409 `no_source`.
  // `pending` gives the refusal once the job has found nothing (`noSourceVerdict`), so it cannot loop.
  if (
    archiveOn &&
    onePart !== null &&
    answer.sources.length === 0 &&
    answer.pending === undefined &&
    searchable.some((candidate) => candidate.holds?.(hints.platformSlug, onePart) === true)
  ) {
    return await pending("download", {
      sources: [],
      platformSlug: hints.platformSlug,
      item: title || onePart.rom,
      reasons: [...answer.reasons, ...loaded.errors, `${onePart.rom}: held in an archive a job downloads and verifies`],
    });
  }

  // Provider build errors belong on every answer, not only on the one where nothing could
  // search. An operator who enabled a provider and got nothing has no way to tell "no
  // matches" from "it never loaded", and that ambiguity is the whole reason the registry
  // reports instead of dropping.
  const reasons = [...answer.reasons, ...loaded.errors];

  // **The owner's indexers, beside the other sources** (ADR-0044, ADR-0047). A release that holds a
  // file of the catalogue's exact size, checked by the job (a Usenet release complete on the provider,
  // a torrent the debrid holds), is offered in one tier with every other copy of the same SHA-1, so
  // Ether races them and proves whichever it serves; not a fallback. Asked while a fetch's worth of
  // time is left; a release found but not yet checked makes a retry worthwhile.
  const part = hints.parts[0];
  const indexers = hints.parts.length === 1 && part !== undefined ? await indexerChoice(host) : null;
  if (indexers !== null && part !== undefined) {
    const found = await indexerSources(
      host,
      { title: title || part.rom, platformSlug: hints.platformSlug, part },
      // **The search stops early enough for the release source to be asked after it.** It is given
      // its time limit and a slow indexer uses all of it; when that limit was the release source's
      // own deadline, the source was never asked.
      deadlineAt - VIEWER_FETCH_MS - (minerva !== undefined && answer.pending === undefined ? RELEASE_STEP_MS : 0),
      // **Searched only when nothing else can answer** (ADR-0067). A play with a copy ready is not
      // slowed by a search, and neither is one whose answer is `pending`: the job searches anyway,
      // Ether starts it only once this reply is sent, and a slow indexer took all of the viewer's
      // indexer wait (7.8 s, measured) before it did. Both still get what a job found.
      { indexers, search: answer.sources.length === 0 && answer.pending === undefined },
    ).catch(() => null);
    if (found !== null) {
      appendAll(reasons, found.reasons);
      // **Also while archive.org's copy is being prepared** (ADR-0047). The job that checked these
      // releases is the one downloading that copy, so answering with them does not stop it, and a
      // 25-minute wait for a 1 GB archive.org download (measured, GameCube) becomes a play from the
      // debrid or Usenet now.
      //
      // **Ready copies race; an uncached torrent comes last** (ADR-0051): it is opened only when every
      // ready copy failed, and then the debrid fetches it, which can take minutes.
      //
      // **`pending` beside the sources only when every one is a torrent** (Ether v0.3.23, ether#853).
      // Ether then tries the sources and starts the preparation only if each failed as a torrent the
      // debrid may not fetch (`tryPendingFallback`); any other failure, a Usenet one among them, ends
      // the play without it. So a reply with a Usenet copy stays sources alone, as before.
      if (found.sources.length > 0) {
        const ready = found.sources.filter((source) => !isUncachedTorrent(source));
        const later = found.sources.filter(isUncachedTorrent);
        const sources = [...sameTier([...answer.sources, ...ready], part.sha1), ...later];
        const torrentsOnly = answer.sources.length === 0 && found.sources.every((source) => source.origin === "torrent");
        if (answer.pending !== undefined && torrentsOnly) {
          return await pending("index", {
            sources,
            platformSlug: answer.pending.platformSlug,
            item: title || hints.platformSlug,
            reasons: [...reasons, "archive.org's copy is prepared if no torrent can be played"],
          });
        }
        return settled({ sources, reasons });
      }
      if (found.unlisted > 0 && answer.sources.length === 0 && answer.pending === undefined) {
        return await pending("index", {
          sources: [],
          platformSlug: hints.platformSlug,
          item: title || hints.platformSlug,
          reasons: [...reasons, `${found.unlisted} indexer release(s) name this game and are being checked`],
        });
      }
    }
  }

  // Minerva, last: its entries are torrent members that Ether's debrid streams, so the plugin
  // never holds these bytes and nothing here is verified by it, so they come after
  // every verified copy; Ether checks the declared digest. Asked through `release` rather than the
  // resolver tiers, because a `release` source is not one of them. Its sets come from the r-Roms
  // index, so it answers nothing when r-Roms is turned off.
  //
  // **Not while a verified answer is pending.** "Pending" also has no sources, and asking Minerva
  // then handed out a torrent while the verified copy was minutes from ready. Found on
  // the first live v0.3.15 install: a 3DO game whose index was still building was answered with
  // three Minerva releases, which on an install without a debrid service failed at once as
  // `source_unavailable` — and with one would have streamed an unchecked file. The job runs, the
  // retry answers verified, and Minerva is asked only once that path has come up empty.
  // **Only with a fetch's worth of time left** (`VIEWER_FETCH_MS`). The provider checks its
  // deadline between listing fetches, so it is handed one that stops a fetch from *starting* without
  // that much left; a fetch started late runs past Ether's deadline, and the resolve answers nothing.
  const minervaDeadlineAt = deadlineAt - VIEWER_FETCH_MS;
  if (answer.sources.length === 0 && answer.pending === undefined && minerva !== undefined && Date.now() < minervaDeadlineAt) {
    const release = await minerva.release(
      {
        title: title || hints.platformSlug,
        wanted: hints.parts[0]?.rom ?? "",
        platformSlug: hints.platformSlug,
        // The catalogue's digests, which Minerva compares with each file's DAT entry and declares on
        // every source it offers, so Ether checks the served member (`sources/declared.ts`).
        expected: hints.parts[0],
      },
      // What is left of this call's budget — the same one the resolver had, not the advertised
      // deadline, which governance would cut short. The provider still answers from an index it
      // already holds — a KV read — but declines to fetch a listing it could not finish.
      // `fetch: false`: an index or listing it would have to download is a job's work (below).
      { deadlineAt: minervaDeadlineAt, fetch: false },
    );
    if (release.pending === true) {
      return await pending("download", {
        sources: [],
        platformSlug: hints.platformSlug,
        item: title || hints.platformSlug,
        reasons: [...reasons, ...release.reasons],
      });
    }
    // **Never a release the debrid holds without the file** (#3). Ether opens it, finds the file
    // missing from the debrid's copy and refuses the source as contradicting this answer, which ends
    // the play in 409 with nothing else tried: measured on a DS game, offered alone from a large
    // torrent the debrid holds without it, two seconds after `debridFirst` logged it as
    // "held, file not listed". The verdict is usually that one, kept per torrent; with none kept and
    // no time to ask, the release goes out as before.
    const listed = await withoutUnlisted(host, release.sources, deadlineAt);
    appendAll(reasons, release.reasons);
    appendAll(reasons, listed.reasons);
    if (listed.sources.length > 0) {
      // Asking the debrid is a network round trip too; without the time for one the releases go
      // out in the order the index gave them, which is a worse order, not a wrong answer.
      if (Date.now() + VIEWER_FETCH_MS >= deadlineAt) {
        return settled({
          sources: listed.sources,
          reasons: [...reasons, "there was no time left to ask the operator's debrid which of these it already holds"],
        });
      }
      const ranked = await rankByDebridCache(host, listed.sources);
      return settled({ sources: ranked.sources, reasons: [...reasons, ...ranked.reasons] });
    }
    if (release.sources.length > 0 && jobCanSearch) {
      // Every release was one of those. Its job searches archive.org live and downloads what it
      // finds, which the local answer above could not, so the retry can play; an empty answer here
      // was the 409. Once that job has found nothing, the refusal is the answer (`pending`):
      // pending again held that game for the whole of Ether's wait, the job rerun every half minute.
      return await pending("index", {
        sources: [],
        platformSlug: hints.platformSlug,
        item: title || hints.platformSlug,
        reasons,
      });
    }
  } else if (answer.sources.length === 0 && answer.pending === undefined && minerva !== undefined) {
    // **Out of time is not "no source"** (ADR-0053). The release source was never asked, so an empty
    // list would reach the client as Ether's `no_source` (409), which Argosy treats as final and
    // stops retrying. Pending says what is true: the job asks, and the retry gets its answer.
    return await pending("index", {
      sources: [],
      platformSlug: hints.platformSlug,
      item: title || hints.platformSlug,
      reasons: [...reasons, "there was no time left to ask the release source, so the item is being prepared"],
    });
  }

  // **"Not ready yet" is an answer, and Ether knows how to act on it.** A platform with no
  // collection index is buildable, so replying with an empty source list would be a lie: it says
  // "this item has no source" when the truth is "no one has looked yet". The pending reply makes
  // the host name a job, run it through the continuation machinery, and call this route again —
  // within one Play attempt (25 s), without counting any of it as a plugin failure.
  //
  // That is the difference between working and not: the alternative was a background sweep over
  // every item in the catalogue, which is both slow and unrelated to what anybody asked for.
  if (answer.pending !== undefined) {
    return await pending("index", {
      // An empty list, because `sources` is part of the reply shape. `pending: true` is what the
      // host acts on, and a client reading only `sources` sees the same empty answer it did before.
      sources: [],
      // **The job is handed this response body**, so the platform travels with the reply. Without
      // it the job would have to re-derive the item from a request it never sees.
      platformSlug: answer.pending.platformSlug,
      item: title || hints.platformSlug,
      reasons,
    });
  }

  return settled({ sources: answer.sources, reasons });
}

/**
 * A run of a set's ZIP bytes — a header, or the tail with the playlist and directory — answered as a
 * small blob this plugin writes. The bytes are recomputed from the files, exactly as they were laid
 * out when the item was published, so the size matches the part Ether was told about.
 */
async function zipRunAnswer(host: Host, hints: PlayHints): Promise<PlayAnswer> {
  const name = hints.zipName ?? "";
  const files = hints.files.map((part) => ({ rom: part.rom, sha1: part.sha1, crc32: part.crc32, size: part.size ?? 0 }));
  const bytes = name === "" ? null : zipBytes(name, files, hints.zipRun!, hints.zipFlat !== true);
  if (bytes === null) {
    return { kind: "settled", sources: [], reasons: [`part ${hints.partIndex} is part of this set's ZIP, which its files no longer describe`] };
  }
  const blobRef = await new BlobStore(host, LIBRARY_KEY).put(`zip-run:${name}:${hints.zipRun}`, bytes);
  return {
    kind: "settled",
    sources: [{ id: `zip:${hints.zipRun}`, origin: "structure", pattern: "download", mime: "application/zip", size: bytes.length, blobRef, label: "ZIP structure" }],
    reasons: [],
  };
}


/** Whether a provider is the Internet Archive one, whose sets the collection index holds. */
export function isArchiveOrgProvider(provider: { key?: string }): boolean {
  return provider.key === "archive_org";
}


/**
 * What the indexer search leaves the release source in a playback resolve. Asked with `fetch: false`
 * it answers from an index it already holds, a KV read, so a second is ample.
 */
const RELEASE_STEP_MS = 1_000;


/** Which of the owner's indexers to search: every one Ether has but those the owner left out. */
export async function indexerChoice(host: Host): Promise<IndexerChoice> {
  let all: Record<string, unknown> = {};
  try {
    const raw: unknown = await host.settings?.get();
    all = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  } catch {
    all = {};
  }
  return { skip: indexerSkip(all), uncached: await allowsUncachedTorrents(host) };
}

/** The owner's sources as a "no source" verdict is recorded under (`sourcesPrint`). */
export async function currentSources(host: Host): Promise<string> {
  return sourcesPrint((await providerOptions(host)).enabled, await indexerChoice(host));
}

/**
 * Release sources reordered so the ones the operator's debrid already holds come first.
 *
 * The difference is "plays now" versus "waits for the debrid to download it". Ether answers that
 * through `debrid_check` (`sources.resolve`, which needs `permissions.sources: "search"`); sorted
 * rather than filtered, because an uncached release may still acquire. A denial or outage is said
 * as "could not check", never as "nothing cached", and a torrent answered without `cached` as "not known
 * to be cached": Real-Debrid, AllDebrid and Debrid-Link cannot say (`Availability.cached`).
 */
export async function rankByDebridCache(
  host: Host,
  sources: PlayableSource[],
): Promise<{ sources: PlayableSource[]; reasons: string[] }> {
  const hashOf = (source: PlayableSource): string =>
    (source.release?.infoHash ?? magnetInfoHash(source.release?.magnet ?? "")).toUpperCase();
  const availability = await cachedHashes(host, sources.map(hashOf));
  if (!availability.checked) return { sources, reasons: [availability.reason] };
  // **What the debrid holds first, then the rest.** Ether follows the owner's "cached torrents only"
  // (ether#708): with it on an uncached torrent is skipped at once, with it off Ether queues one when
  // every other source has failed and tells the viewer "preparing", and since v0.3.19 it follows a
  // download TorBox queues (ether#746). So an uncached release is worth offering, last.
  const held = sources.filter((source) => availability.cached.has(hashOf(source)));
  const uncached = sources.filter((source) => !availability.cached.has(hashOf(source)));
  return {
    sources: [...held, ...uncached],
    reasons: [
      held.length === 0
        ? `${sources.length === 1 ? "this torrent is not" : `none of these ${sources.length} torrents is`} known to be cached by the operator's debrid; Ether tries at play`
        : `${held.length} of ${sources.length} are known to be cached by the operator's debrid and come first`,
    ],
  };
}

/**
 * Release sources less those whose torrent the debrid holds and whose copy lists neither the file
 * nor only its own zip (`releaseHolds`): Ether refuses such a source as contradicting the answer,
 * and the play ends there (#3). A torrent the debrid does not hold, or could not be asked about, is
 * kept; one not yet asked is asked only while a fetch's worth of time is left.
 */
async function withoutUnlisted(
  host: Host,
  sources: PlayableSource[],
  deadlineAt: number,
): Promise<{ sources: PlayableSource[]; reasons: string[] }> {
  const kept: PlayableSource[] = [];
  const dropped: string[] = [];
  for (const source of sources) {
    const named = source.release;
    if (named === undefined || !named.infoHash || !named.file || Date.now() + VIEWER_FETCH_MS >= deadlineAt) {
      kept.push(source);
      continue;
    }
    const check = await releaseHolds(host, { infoHash: named.infoHash, magnet: named.magnet, file: named.file, ...(named.fileCount !== undefined ? { fileCount: named.fileCount } : {}) });
    if (check.checked && check.cached && !check.listed && !check.zipped) dropped.push(named.file);
    else kept.push(source);
  }
  return {
    sources: kept,
    reasons:
      dropped.length === 0
        ? []
        : [`${dropped.join(", ")}: the operator's debrid holds the torrent, and its copy does not list ${dropped.length === 1 ? "this file" : "these files"}, so not offered`],
  };
}


/**
 * Every copy the owner accepts for the game in one tier, ahead of the rest in their own order: those
 * that declare the catalogue's `sha1`, and those served from a trusted set by name (ADR-0049).
 *
 * Interchangeable copies (the debrid's and archive.org's of one SHA-1, which Ether checks; a trusted
 * set's copy, which the owner accepts as the game) may be raced, and Ether orders a tier by what it
 * measures: its routing (usenet, debrid, measured startup), each release's delivery rate over the last
 * two minutes (`resolver.ObserveSourceDelivery`, `RoutePlayableTier`), two opens in flight and a
 * backup overtaking a lead that stalls (ether#734, #736). The plugin cannot read those measurements,
 * so this is how it uses them: the quickest copy wins, whichever kind it is (ADR-0050). Without a
 * tier Ether keeps the plugin's exact order, which is a guess made before any play.
 */
export function sameTier(sources: PlayableSource[], sha1: string): PlayableSource[] {
  const digest = sha1.toLowerCase();
  if (digest === "") return sources;
  const same = sources.filter((source) => (source.sha1s ?? []).includes(digest) || source.origin === "trusted");
  if (same.length < 2) return sources;
  const rest = sources.filter((source) => !same.includes(source));
  return [...same.map((source) => ({ ...source, tier: 0 })), ...rest];
}

/** The most a debrid-first answer spends on archive.org's fallback: local data only, no download. */
export const DEBRID_FIRST_FALLBACK_MS = 1_000;

/** The "not first" lines this instance has logged. */
const debridLogged = new Set<string>();

/**
 * `debridFirst` bound to this call's Minerva provider and deadline, or null when Minerva is off.
 * Reads no listing (`fetch: false`) and asks the debrid at most once per torrent in six hours.
 */
export async function debridFor(
  host: Host,
  deadlineAt: number,
): Promise<((hints: { platformSlug: string; parts: Part[] }, title: string) => Promise<{ sources: PlayableSource[]; reasons: string[] } | null>) | null> {
  const minerva = loadProviders(host, await providerOptions(host)).providers.find(isMinerva);
  if (minerva === undefined) return null;
  return async (hints, title) => await debridFirst(host, minerva, hints, title, deadlineAt);
}

/**
 * Minerva's release for the item, when it is the faster way to play (ADR-0034): the catalogue's file
 * has a known size, Minerva's stored index names it (no fetch), and the debrid holds
 * the torrent and lists the file. Null otherwise, and the usual order stands.
 */
async function debridFirst(
  host: Host,
  minerva: MinervaProvider,
  hints: { platformSlug: string; parts: Array<{ rom?: string; sha1?: string; crc32?: string; size?: number | null; alt?: readonly string[] }> },
  title: string,
  deadlineAt: number,
): Promise<{ sources: PlayableSource[]; reasons: string[] } | null> {
  const part = hints.parts[0];
  if (part === undefined || typeof part.size !== "number" || part.size <= 0) return null;
  if (hints.platformSlug === "" || Date.now() + VIEWER_FETCH_MS >= deadlineAt) return null;
  const release = await minerva
    .release(
      {
        title: title || hints.platformSlug,
        wanted: part.rom ?? "",
        platformSlug: hints.platformSlug,
        expected: part,
      },
      { deadlineAt: deadlineAt - VIEWER_FETCH_MS, fetch: false },
    )
    .catch(() => null);
  const held: PlayableSource[] = [];
  const verdicts: string[] = [];
  for (const source of release?.sources ?? []) {
    const named = source.release;
    if (named === undefined || !named.infoHash || !named.file) continue;
    if (Date.now() + VIEWER_FETCH_MS >= deadlineAt) break;
    const check = await releaseHolds(host, { infoHash: named.infoHash, magnet: named.magnet, file: named.file, ...(named.fileCount !== undefined ? { fileCount: named.fileCount } : {}) });
    verdicts.push(!check.checked ? "unchecked" : !check.cached ? "not held" : check.listed ? "held" : check.zipped ? "held, inside the debrid's zip" : "held, file not listed");
    // A torrent the debrid holds only as its own zip lists no game, and Ether v0.3.18 opens the named
    // file inside that zip (#709): worth trying first, with archive.org behind it and the digest checked.
    if (check.checked && check.cached && (check.listed || check.zipped)) {
      // Not for a member of an archive: Ether extracts a compressed member whole and refuses one larger
      // than `maxBytes` (`ExtractMember`, `ErrSizeLimitExceeded`), so the cap would refuse the file.
      held.push(part.size > STREAM_VERIFIED_ABOVE && source.container === undefined ? { ...source, maxBytes: STREAM_VERIFIED_ABOVE } : source);
    }
  }
  if (held.length === 0) {
    // Why the debrid was passed over, so a slow play can be told from a missing release.
    const why = verdicts.length > 0 ? verdicts.join(", ") : (release?.reasons[0] ?? "no release").slice(0, 160);
    // Once per file and reason in an instance: a set being prepared is resolved every 5 s, and the
    // host keeps only the last 200 log lines.
    const line = `[debrid] ${part.rom ?? title}: not first (${why})`;
    if (!debridLogged.has(line)) {
      if (debridLogged.size >= 500) debridLogged.clear();
      debridLogged.add(line);
      console.log(line);
    }
    return null;
  }
  return {
    sources: held,
    reasons: [
      `${held.length} Minerva release(s) first: the operator's debrid holds the torrent and lists the file, ` +
        "which measured several times faster to play than archive.org (ADR-0034)",
    ],
  };
}
