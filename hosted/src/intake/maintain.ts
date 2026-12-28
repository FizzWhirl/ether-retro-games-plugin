// The maintenance slice: one bounded, resumable bite of the catalogue's upkeep.
//
// Three things were true at once when this was written, and they decided the shape:
//
// 1. **A plugin cannot leave work running.** A hosted guest is destroyed when the
//    call returns, so there is no goroutine to fall back on and no timer that
//    outlives the response.
// 2. **The setup test has a hard 20 s cap.** `Manager.TestSetupStep` wraps the setup
//    route in `context.WithTimeout(ctx, 20*time.Second)` (`internal/plugins/setup.go:257`
//    at the v0.3.11 tag). A first ingest of dozens of sources does not fit in that,
//    so the setup step can only ever start the work.
// 3. **`ether.schedule` is the only button-free periodic mechanism.** It POSTs the
//    declared route on a Go duration, minimum 15 m (`internal/plugins/events.go`).
//
// So automatic maintenance is a sequence of ordinary calls, each doing as much as
// it can honestly finish and recording enough state that the next one resumes rather
// than restarts. That is this module: ingest what has never been ingested, re-ingest
// what moved (a HEAD check, at most once a day per platform), and publish what the
// console cannot see yet.
//
// Everything it records lives in `host.kv`, beside the index it already uses:
//
//   maintain:v1:checked:<slug>   ISO time of the last successful source check
//   refresh:v1:print:<slug>      the validator of the version we ingested
//   publish:v1:<slug>            what was last written to the item store
//
// There is deliberately no new storage layer. The 24 h window is one timestamp per
// platform, and the other two keys already existed for the same reasons.

import { keptBytes } from "./keepsakes.ts";
import { aiBudget, aiCallsToday, countedHost } from "./ai.ts";
import type { Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import {
  CLONE_LISTS,
  cloneListsFor,
  joinCloneLists,
  metadataUrl,
  parseLanguageMetadata,
  cloneListDueKey,
  cloneListFetchedKey,
  cloneListKey,
  cloneListUrl,
  parseCloneList,
  saveCloneList,
} from "../sources/clonelists.ts";
import { BlobStore } from "../sources/blob.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import { MINERVA_WARM_MS, warmMinervaListing } from "./minerva-warm.ts";
import { AI_COLLECTION_MIN_MS, listsToFill, nextAiCollection } from "./ai-collections.ts";
import { IndexCatalogue, rememberedRecords } from "../index-catalogue.ts";
import { INGEST_FORMAT, Ingest, pinnedSignature, type IngestStatus } from "../sources/ingest.ts";
import { dropOldPrebuiltIndex, prebuiltBase, prebuiltIndexName, prebuiltPrint } from "../sources/prebuilt.ts";
import { prebuiltLibrary } from "../sources/software-library.ts";
import { PINNED_PLATFORMS } from "../sources/pinned.ts";
import { compare, Refresher, recalled, remember, type Fingerprint } from "../sources/refresh.ts";
import { advanceSetIndex } from "../providers/set-index-build.ts";
import { ArchiveOrgProvider } from "../providers/archiveorg.ts";
import { KEY as RROMS_KEY, RRomsIndexer, readyRRoms, repairRRoms } from "../sources/rroms.ts";
import { XISO_SETS } from "../sources/xiso.ts";
import { CHD_PLATFORMS } from "./disc-chd.ts";
import { IndexStore } from "../sources/store.ts";
import { Publisher, publishedRecord, publishKey, publishRevKey, type UpsertCounts } from "./publish.ts";
import { ITEM_SHAPE } from "./items.ts";
import { decoration, servicesOf } from "../sources/integrations.ts";
import { MAINTAIN_HOLDER, buildStarted, doneInRun, indexClaim, nextRunPlatform, withPlatformClaim, type BuildRun, type PlatformClaim } from "./build-run.ts";
import {
  checkWork,
  checkedKey,
  importWork,
  indexWork,
  publishWork,
  readPlatformState,
  reimportWork,
  type PlatformState,
  type Wanted,
} from "./platform-state.ts";
import { selectionFingerprint, selectionFrom } from "./one-game-one-rom.ts";
import { playedSlugs, wantedSlugs } from "./wanted.ts";
import { checkIndexedXisos } from "./xiso-checks.ts";
import { buildSmartPiece, pruneSmartLists, readSmartLists, smartStale } from "./smart-collections.ts";
import { censusStep } from "./health-census.ts";
import { aiCallsPerDay, enabledSources, leftOutPlatforms, oneGameOneRomSettings, readSettings } from "../settings.ts";
import { buildExtrasStep, extrasStale, postponeExtras } from "../sources/extras-index.ts";
import { EXTRAS_SETS } from "../sources/extras.ts";
import { runPhases, type Phase, type PhaseBudget } from "./maintain-schedule.ts";

/**
 * What a `/ether/job/maintain` slice aims to finish, and the slice size for every resumable job.
 *
 * `Manager.Call` promotes `/ether/job/` to the plugin's **granted runtime deadline** — the owner's, 12 h
 * by default — so this is a self-imposed cap, not the host's.
 *
 * **Short, because a job call holds an instance and the long-work lease while it runs.** On Ether
 * v0.3.15, measured on the first live install, four-minute slices beside a play's preparation left
 * no instance for the player, and the crash policy then cancelled every job. v0.3.16 keeps an
 * instance for viewers itself (#620), but a waiting play still needs the lease, and a short slice is
 * what lets it take the lease within seconds rather than minutes (`intake/lease.ts`).
 *
 * Twenty seconds still starts every step: the largest step estimate is 10 s, and an ingest resumes
 * from its cursor, so a slow dump spreads over more slices rather than failing. A step already
 * started may run past it; this only decides whether the next one starts.
 */
export const MAINTAIN_JOB_BUDGET_MS = 20_000;

/** Whether the next tick builds the set index before publishing: alternates, "1" or "0". */
export const INDEX_FIRST_KEY = "maintain:v1:index-first";

/** How long a successfully checked source is left alone. */
export const FRESHNESS_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A failed platform is not retried on every tick.
 *
 * A DAT that is permanently malformed would otherwise sit at the head of the
 * never-ingested queue forever and starve every platform behind it, fifteen minutes at
 * a time. An hour is short enough to recover from a network blip and long enough that
 * a bad source costs four attempts a day rather than ninety-six.
 */
const FAILED_RETRY_MS = 60 * 60 * 1000;

/** When a platform's set index may be tried again after its build failed. */
export function indexDueKey(slug: string): string {
  return `maintain:v1:index-due:${slug}`;
}

/** When a platform's publish last failed, so the next tries wait `FAILED_RETRY_MS`. */
export function publishFailedKey(slug: string): string {
  return `maintain:v1:publish-failed:${slug}`;
}

/**
 * How long a platform's collection index is trusted before it is rebuilt.
 *
 * The index is what maps a game to the archive.org item that holds it. Every entry is a
 * **link**, and links rot: an item is republished under a new identifier, a set is
 * de-magnetised, a better copy appears. A stale index does not fail loudly — it answers
 * "not found" or points at a dead item, which is indistinguishable from "we do not have
 * this game".
 *
 * Nothing rebuilt it on a schedule before this; only the owner's button did, so an install
 * that was never pressed had the index it happened to build on day one. Seven days is
 * chosen to be long enough that maintenance does not spend itself on indexing
 * and short enough that a moved set is noticed within a week.
 */
export const COLLECTION_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long a fetched clone list is trusted before it is re-checked.
 *
 * Retool rewrites these files when a DAT rebuilds, which is monthly-ish, and each is a single small
 * JSON on `raw.githubusercontent.com` — so a week is generous without being wasteful, and the
 * request is cheap enough that staleness is the only thing to worry about.
 */
export const CLONELIST_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a list that could not be fetched waits; it was asked for again in every slice. */
export const CLONELIST_RETRY_MS = 6 * 60 * 60 * 1000;

/** Whether a cached blob is still there: one byte, read as bytes. */
async function blobExists(host: Host, ref: string): Promise<boolean> {
  try {
    const bytes = await host.cache.read(ref, { offset: 0, length: 1 });
    return (bytes as { length?: number; byteLength?: number }).length !== 0 && (bytes as { byteLength?: number }).byteLength !== 0;
  } catch {
    return false;
  }
}

/**
 * Fetch one platform's curated clone list, if it is due.
 *
 * **One per slice, like the set index**, and for the same reason: it is network work inside a
 * budgeted tick. The list is small, so the cost is the round trip rather than the bytes.
 *
 * A platform with no list upstream (`CLONE_LISTS`) is skipped before any fetch, so it costs no 404.
 */
async function refreshCloneList(host: Host, slug: string, now: () => number): Promise<"fetched" | "fresh" | "none" | "waiting" | "failed"> {
  const names = cloneListsFor(slug);
  if (names.length === 0) return "none";
  const blobs = new BlobStore(host, LIBRARY_KEY);

  const ref = await Promise.resolve(host.kv.get(cloneListKey(slug)));
  if (ref !== null && ref !== "") {
    // **The date first, then one byte.** This runs in every slice for each platform with a list, and
    // loaded and parsed the whole stored list just to learn it was still there: measured live, 6.4–7.0 s
    // of every 20 s slice. A fresh list only needs to exist.
    const at = await Promise.resolve(host.kv.get(cloneListFetchedKey(slug)));
    const fetchedAt = at === null ? Number.NaN : Number.parseInt(at, 10);
    // The lists read are recorded with the time, so a platform that gains one fetches again at once.
    const sameLists = (at ?? "").slice(String(fetchedAt).length + 1) === names.join("|");
    if (Number.isFinite(fetchedAt) && sameLists && now() - fetchedAt < CLONELIST_REFRESH_MS && (await blobExists(host, ref))) return "fresh";
  }

  if (now() < Number((await host.kv.get(cloneListDueKey(slug))) ?? "0")) return "waiting";
  const failed = async (): Promise<"failed"> => {
    await host.kv.put(cloneListDueKey(slug), String(now() + CLONELIST_RETRY_MS));
    return "failed";
  };
  try {
    const lists = [];
    for (const name of names) {
      const response = await host.http.fetch({ url: cloneListUrl(name), headers: { accept: "application/json" } });
      if (response.status !== 200) return await failed();
      const list = parseCloneList(JSON.parse(response.body) as unknown);
      // The languages are an addition: a list without metadata upstream is still a list.
      const metadata = await host.http.fetch({ url: metadataUrl(name), headers: { accept: "application/json" } });
      lists.push(metadata.status === 200 ? { ...list, languages: parseLanguageMetadata(JSON.parse(metadata.body) as unknown) } : list);
    }
    await saveCloneList(host.kv, blobs, slug, joinCloneLists(lists));
    await Promise.resolve(host.kv.put(cloneListFetchedKey(slug), `${now()} ${names.join("|")}`));
    return "fetched";
  } catch {
    return await failed();
  }
}

/** What one index rebuild costs, for the budget guard. A search plus a few metadata reads. */
const INDEX_ESTIMATE_MS = 10_000;

/**
 * Cost estimates, used only to decide whether to *start* a unit.
 *
 * Measured: a DAT ingest is about 3.5 s and the freshness sweep over the whole pin
 * is about 3.8 s at eight-way concurrency. These are deliberately generous — the
 * failure they prevent is starting a download with two seconds left and being killed
 * after paying for it.
 */
const INGEST_ESTIMATE_MS = 6_000;

/**
 * How many JSON members of a Hasheous dump one call reads.
 *
 * The dump is the only ingest that cannot be interrupted by a timer: `archive.open` reads one
 * member per host call inside a single `Ingest.platform` call, and the 3DS dump is 5,760 members.
 * Reading in slices fixes it at the source: the cursor lives in KV, so a slice does bounded
 * reversible work.
 *
 * **Recalibrated from a real install, because the first value was wrong by an order of
 * magnitude.** 600 was chosen against a local measurement of 1.48 ms/member, extrapolated to
 * ~9 s through the guest. Measured on the 3DS dump, a 600-member slice took **516 s** — 0.86 s
 * per member, not 0.009 s. Every `archive.open` re-parses the whole archive
 * (`internal/plugins/host_data.go` runs `openDataArchive` before each member), so the cost is
 * per member *and* proportional to the archive's size; the local figure came from a
 * three-member test archive and could never have predicted it.
 *
 * This is now only a ceiling: `Ingest.sliceSize` sizes each slice from the measured cost per member
 * and half the caller's budget (`MAINTAIN_JOB_BUDGET_MS`), so a short slice reads fewer. It is
 * deliberately conservative: a slice that outlives its deadline is killed with no report, and the
 * resume point is lost.
 *
 * **600, raised from 240 once reads were batched.** Measured live on v0.3.18 (Amiga's 181 MB dump,
 * 2026-11-23): 8.8 ms per member, so 240 took about 2 s of a 20 s slice and the 58,800-member dump
 * needed about 245 slices. 600 is about 5 s, a quarter of the slice, still under the half the
 * measured-cost sizing allows, and the same in a frontend adapter's 30 s call.
 */
export const DUMP_MEMBERS_PER_SLICE = 600;
const PUBLISH_ESTIMATE_MS = 3_000;

/**
 * What a slice keeps back from publishing for the steps after it (the index check, clone lists, the
 * status): measured live at about 1.5 s once clone lists stopped reading every list in every slice.
 */
const PUBLISH_TAIL_MS = 2_000;

/** What a publish call's first window costs (it always runs one): 8–14 s measured on large platforms. */
const PUBLISH_WINDOW_MS = 8_000;

/** What one piece of a platform's smart lists is assumed to cost: 500 games' metadata, a few shards. */
const SMART_ESTIMATE_MS = 4_000;
/** A piece of the health page's census (`health-census.ts`): a large platform's set index parsed, then games counted. */
const CENSUS_ESTIMATE_MS = 3_000;

const CHECK_ESTIMATE_MS = 5_000;

/** One platform with a source the plugin may fetch. */
export interface MaintainSource {
  slug: string;
  url: string;
  /**
   * True for a dump of many members rather than one document.
   *
   * The cost of a unit is the number of `archive.open` calls it makes, so this
   * cannot be predicted from the URL and is declared by the caller that knows
   * the pinned format.
   */
  heavy?: boolean;
}

export interface MaintainOptions {
  /**
   * The built catalogue's release (`prebuiltBase`), or null to build every platform here from its
   * sources. Defaults to the release of this build's import format (ADR-0076).
   */
  prebuilt?: string | null;
  /** Wall-clock budget for this slice. Defaults to `MAINTAIN_JOB_BUDGET_MS`. */
  budgetMs?: number;
  /** What the whole call has, which an unsplittable conversion is measured against (`IngestOptions`). */
  callBudgetMs?: number;
  /** Holds the long-work lease through an unsplittable step (`IngestOptions.keepAlive`). */
  keepAlive?: (forMs: number) => Promise<void>;
  /**
   * Injected clock, for a test that needs the budget guard to be deterministic.
   * Production always uses `Date.now`.
   */
  now?: () => number;
  /** The platform list to work on; the route passes `ingestable()` from `plugin.ts`. */
  sources?: ReadonlyArray<MaintainSource>;
  /**
   * Whether this slice may start a dump it has never read.
   *
   * Off for the 15-minute heartbeat and on for `/ether/job/maintain` and the owner's
   * build. A dump slice is bounded by member count, not by time, and one dump measured
   * 216 s to advance 600 of 5,760 members — so on a heartbeat with a 12 s budget it
   * either overshoots by minutes or never finishes at all. Splitting the two is what
   * makes the heartbeat's budget honest and lets the long path use a deadline that
   * can absorb it.
   */
  dumps?: boolean;
  /**
   * Whether this slice may fetch a curated clone list.
   *
   * On by default, because a list is one small GET and the feature is worthless if it needs a
   * switch — it only ever *improves* grouping, never removes a game that would otherwise be there.
   * Off for a caller that must not touch the network at all.
   */
  cloneLists?: boolean;
  /**
   * Whether this slice may build or rebuild a platform's set index. Off for the setup step,
   * which has seconds and should not start a search.
   */
  buildIndex?: boolean;
  /** Dump members read per slice; `DUMP_MEMBERS_PER_SLICE` unless a test asks for fewer. */
  membersPerSlice?: number;
  /**
   * An owner's Build that is running (`build-run.ts`). This slice then imports the Build's platforms
   * as well, beside the Build's own job, before its routine work (ADR-0022).
   */
  buildRun?: BuildRun | null;
}

/** The shape `/ether/job/maintain` answers with, and what the setup step reads. */
export interface MaintainSummary {
  ok: true;
  /** What the Owner sees on the job: how far the catalogue has got, in a sentence or two. */
  progress: string;
  /** Everything this run did and left, for the plugin's log. */
  detail: string;
  /** Platforms ingested for the first time by this call. */
  ingested: number;
  /** Platforms re-ingested because their source moved. */
  refreshed: number;
  /** Platforms whose items were written to Ether's store by this call. */
  published: number;
  /** Platforms whose collection index was rebuilt because it had gone stale. */
  reindexed: number;
  /**
   * Platforms whose curated clone list was fetched by this call.
   *
   * Present only when something was fetched, so "nothing due" and "fetched nothing" stay
   * distinguishable — the same reasons `staleIndexes` is reported separately.
   */
  cloneLists?: string[];
  /** Ingestable platforms that are still not ingested, after this call. */
  pending: number;
  /** Steps this call did not start because its slice ran out. */
  deferred?: number;
  /** Dumps this call read part of; each read moves its cursor on, so it is progress. */
  partial?: number;
  /** Set indexes this call read part of, not all: work done, and the next slice resumes it. */
  indexing?: number;
  /** Platforms whose smart collections this call built (`intake/smart-collections.ts`). */
  smartCollections?: number;
  /**
   * Whether a phase did work, which runs the next slice at once (ADR-0036 amendment): each phase
   * decides for itself whether its outcome counts (`intake/maintain-schedule.ts`). The counts above
   * are for the log, and say what was finished, not what was advanced.
   */
  worked: boolean;
}

// The key is defined with the reader that uses it (`platform-state.ts`); re-exported for callers.
export { checkedKey };

async function markChecked(kv: KvService, slug: string, at: number): Promise<void> {
  await kv.put(checkedKey(slug), new Date(at).toISOString());
}

/**
 * Record a source's fingerprint and that it was checked `at`, once an import from it is done.
 *
 * **Before the publish, not after it**: the fingerprint says which source the catalogue was imported
 * from, and an imported platform the console does not show yet is the publish phase's to publish
 * (`publishWork`). Recorded only after a publish, a break between the two sent a finished import to be
 * done again (an install during a 42,996-member dump's last slice, measured 2026-12-02).
 *
 * **Every path that imports and publishes a platform calls this**, the owner's Build included. A
 * platform imported without it has no fingerprint, and `compare` reads "no fingerprint" as
 * "changed": the first freshness check after a Build re-imported every platform it had just
 * imported and republished it — measured live, 3ds alone cost about 300 s.
 *
 * `print` is the fingerprint a check already fetched; null spends one HEAD to learn it, but for the built
 * catalogue, whose own answer to this import says what was adopted ({@link prebuiltPrint}). A HEAD that
 * fails records no fingerprint, so the next check re-imports rather than trusting a guess.
 */
export async function adoptSource(
  kv: KvService,
  refresher: Pick<Refresher, "print">,
  source: { slug: string; url: string },
  print: { etag: string; lastModified: string; size: number | null } | null,
  at: number,
): Promise<void> {
  const known = prebuiltPrint(source.url) ?? print;
  if (known) {
    await remember(kv, source.slug, known);
  } else {
    const answer = await refresher.print(source.url);
    if (!("detail" in answer)) await remember(kv, source.slug, answer.print);
  }
  // Checked now by construction: the bytes were just read.
  await markChecked(kv, source.slug, at);
}

/**
 * The source whose fingerprint says whether an imported platform moved: the built catalogue's own list
 * when the platform came from it (ADR-0076), else the platform's pinned source. What an import records
 * ({@link adoptSource}) and what the daily check asks both come from here: they once differed, and the
 * first check after an install found every platform changed.
 */
export async function checkedSource(store: Pick<IndexStore, "platform">, source: { slug: string; url: string }, prebuilt: string | null): Promise<{ slug: string; url: string }> {
  const meta = prebuilt === null ? null : await store.platform(source.slug);
  return meta?.source?.prebuilt ? { ...source, url: prebuilt + prebuiltIndexName() } : source;
}

/** Where the built catalogue every platform from it holds is remembered, beside the platforms' own fingerprints. */
const RELEASE_PRINT = "built-catalogue";

/**
 * The fingerprint of the built catalogue at `base` when it is not the one every platform from it is
 * known to hold, else null. One that does not answer is null too: the daily check says so.
 */
async function newRelease(kv: KvService, refresher: Pick<Refresher, "print">, base: string | null): Promise<Fingerprint | null> {
  if (base === null) return null;
  const answer = await refresher.print(base + prebuiltIndexName());
  if ("detail" in answer) return null;
  return compare(await recalled(kv, RELEASE_PRINT), answer.print) === "changed" ? answer.print : null;
}

/** The least slice left to take a platform the owner left out out of the library. */
const LEFT_OUT_MIN_MS = 5_000;

/** The platforms a clean install can fetch. Kept here so this module works alone in a test. */
function pinnedSources(): MaintainSource[] {
  return PINNED_PLATFORMS.filter((platform) => platform.url !== null).map((platform) => ({
    slug: platform.slug,
    url: platform.url!,
  }));
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** Cumulative counts the summary reports, kept separate from this call's work. */
function countIngested(status: IngestStatus, sources: ReadonlyArray<MaintainSource>): number {
  let done = 0;
  for (const source of sources) {
    if (status.platforms[source.slug]?.state === "ingested") done += 1;
  }
  return done;
}

/**
 * Do one bounded slice of maintenance.
 *
 * The order is the order the catalogue needs: something browsable first, then keep it
 * current, then make sure what is indexed is visible. Each phase re-checks the budget
 * before every unit and records the reason it stopped, so a short call is a halted
 * slice rather than a silent failure.
 */
export async function maintain(host: Host, options: MaintainOptions = {}): Promise<MaintainSummary> {
  const now = options.now ?? (() => Date.now());
  const budgetMs = Math.max(0, options.budgetMs ?? MAINTAIN_JOB_BUDGET_MS);
  const startedAt = now();
  /**
   * The wall clock, not the injected one: compared with the times imports record. Taken before any
   * platform's state is read: a platform the Build finished in between was imported a second time.
   */
  const sliceBegan = Date.now();
  const remaining = (): number => budgetMs - (now() - startedAt);
  /** Where the slice's time went, phase by phase; logged when it overran (`reportOverrun`). */
  const laps: Array<[string, number, string[]]> = [];
  let lapAt = startedAt;
  /** The platforms the running phase worked on, for its lap: which platform an overrun was spent on. */
  let phaseSlugs: string[] = [];
  const workOn = (slug: string): void => {
    if (!phaseSlugs.includes(slug)) phaseSlugs.push(slug);
  };
  /** What a platform's time in the running phase went on, shown beside its name in the lap. */
  const notes = new Map<string, string>();
  const lap = (name: string): void => {
    const t = now();
    laps.push([name, t - lapAt, phaseSlugs.map((slug) => (notes.has(slug) ? `${slug}: ${notes.get(slug)}` : slug))]);
    lapAt = t;
    phaseSlugs = [];
    notes.clear();
  };
  /**
   * Every unit now costs about the same, because a dump is read a slice at a time.
   *
   * `heavy` still matters — it decides `membersPerSlice` — but it no longer decides whether a
   * unit is startable, which is what made a dump un-ingestable for ever.
   */
  const estimateFor = (_source: MaintainSource): number => INGEST_ESTIMATE_MS;

  // Before the first Build too: saves are kept from the moment a device is paired.
  await keptBytes(host)
    .sweep()
    .catch((caught: unknown) => console.log(`[maintain] unused save bytes were not cleared: ${messageOf(caught)}`));

  const dumps = options.dumps ?? true;
  /** Where the built catalogue is downloaded from; null when every platform is built here. */
  const prebuilt = options.prebuilt === null ? null : (options.prebuilt ?? prebuiltBase(INGEST_FORMAT));
  /** The platform claim this slice holds right now, renewed by `keepAlive` (see `Ingest` below). */
  let heldClaim: PlatformClaim | null = null;
  const store = new IndexStore(host.kv, host);
  const settings = await readSettings(host);
  /** The platforms the owner left out (`leftOutPlatforms`); one is not imported or published. */
  const leftOut = leftOutPlatforms(settings);
  const sources = (options.sources ?? pinnedSources()).filter((source) => !leftOut.has(source.slug));
  /** The metadata services the owner has on (ADR-0079): one turned off is not fetched or built from. */
  const services = servicesOf(settings);
  // Nothing is built until the owner has chosen what the catalogue lists and pressed Build
  // (`buildStarted`): an install must not import platforms its owner may not want.
  if (!(await buildStarted(host.kv))) {
    const waiting = "The catalogue is not built yet. Press Build the catalogue on the Game catalogue page.";
    return { ok: true, progress: waiting, detail: waiting, ingested: 0, refreshed: 0, published: 0, reindexed: 0, pending: sources.length, worked: false };
  }
  const ingest = new Ingest({
    blobs: new BlobStore(host, LIBRARY_KEY),
    // Each platform from the built catalogue when it can be had (ADR-0076).
    prebuilt: prebuilt === null ? undefined : { host, base: prebuilt },
    store,
    kv: host.kv,
    // **The budget has to be wired or the calibration is dead code.** `sliceTarget()` shortens the
    // slice to half of `budgetMs`, but this call site never passed it, so every maintain tick fell
    // back to the fixed `SLICE_TARGET_MS` — the exact "fixed slice target is a bug" the comment in
    // `ingest.ts` describes. Maintenance passes its slice cap, an owner's build whatever its
    // call has (`budgetFor`), and the slice must follow whichever one it is actually running under.
    budgetMs,
    ...(options.callBudgetMs !== undefined ? { callBudgetMs: options.callBudgetMs } : {}),
    // A conversion that cannot be cut holds this call's seat and its platform claim for as long as it
    // needs; the claim's renewal is what stops the Build taking the platform from under it.
    keepAlive: async (forMs: number) => {
      await options.keepAlive?.(forMs);
      await heldClaim?.renew(forMs).catch(() => undefined);
    },
    // A dump reads this many members per call and resumes next time. Sized so one platform cannot
    // eat the slice: measured locally at 1.48 ms/member, and roughly ten times that through the
    // guest's round trip, so 600 members is about nine seconds there.
    membersPerSlice: options.membersPerSlice ?? DUMP_MEMBERS_PER_SLICE,
    // En-ROMs is read only with the owner's archive.org account, which signs the fetch (`enroms.ts`).
    archiveAccount: async () => await accountConfigured(host),
  });
  const refresher = new Refresher(host);
  const publisher = new Publisher(host, store, { now });

  // A platform the owner took out leaves Ether's library before anything else is done: its items are
  // deleted, and its index is kept, so putting it back republishes it without importing it again.
  // A removal that ran out of time is work, so the job goes on with it rather than the next schedule.
  // One there was no time to begin on is only put off, which the job's count of idle slices bounds.
  let removing = false;
  let unbegun = 0;
  if (leftOut.size > 0) {
    for (const slug of Object.keys((await store.meta()).platforms)) {
      if (!leftOut.has(slug) || !(await publisher.mayHoldGames(slug))) continue;
      if (remaining() < LEFT_OUT_MIN_MS) {
        unbegun += 1;
        continue;
      }
      // Not while the Build publishes it: what it wrote after the removal would be in no record.
      const removed = await withPlatformClaim(host.kv, slug, MAINTAIN_HOLDER, () => publisher.removePlatform(slug, now() + remaining())).catch((caught: unknown) => {
        console.log(`[maintain] ${slug}: could not be taken out (${caught instanceof Error ? caught.message : String(caught)}); the next run goes on`);
        return 0;
      });
      if (removed !== "claimed" && removed > 0) console.log(`[maintain] ${slug}: taken out in the settings; ${removed} games left the library`);
      if (removed !== "claimed" && removed > 0 && (await publisher.mayHoldGames(slug))) removing = true;
    }
  }

  const before = await ingest.status();

  /**
   * Each platform's state, read once (`platform-state.ts`), and what this build wants it to match.
   * The phases below ask the pure `*Work` functions what a platform needs and keep only budgets,
   * caps and counting for themselves. Read from `before`, so a platform imported in this tick is
   * not also re-imported, checked or republished by a later phase of the same tick.
   */
  const wanted: Wanted = {
    now: now(),
    shape: ITEM_SHAPE,
    selection: selectionFingerprint(selectionFrom({ oneGameOneRom: oneGameOneRomSettings(settings) })),
    archiveAccount: await accountConfigured(host),
    art: decoration(services),
    format: INGEST_FORMAT,
    dumps,
    failedRetryMs: FAILED_RETRY_MS,
    freshnessMs: FRESHNESS_WINDOW_MS,
    indexRefreshMs: COLLECTION_REFRESH_MS,
  };
  /** `wanted` as of this moment: a tick is minutes long, and the windows are compared against now. */
  const at = (): Wanted => ({ ...wanted, now: now() });
  const states = new Map<string, PlatformState>();
  for (const source of sources) states.set(source.slug, await readPlatformState(host, store, before, source));
  const stateFor = (slug: string): PlatformState => states.get(slug)!;
  lap("setup");

  let ingested = 0;
  let refreshed = 0;
  let published = 0;
  /** Publishes this slice's deadline cut off; phase 1 of a later tick resumes them. */
  let publishing = 0;
  /**
   * What Ether reported doing with the items this call's publishes sent, summed (ether#646); `null`
   * while no publish has reported.
   */
  let stored = null as UpsertCounts | null;
  /** Platforms waiting on a field set that moved, and whether this slice took one. */
  let drifted = 0;
  /**
   * How many shape repairs this slice may do.
   *
   * The rule was **one**, to stop an upgrade spending a whole tick rewriting 73 platforms. That
   * is too slow to be useful: measured, a publish is a couple of seconds per platform, so 57
   * platforms is one tick's work, while one-per-tick is ~14 hours — indistinguishable from the
   * upgrade having done nothing, which is exactly how a missing `playable` flag looked.
   *
   * Bounded rather than unlimited because a slice still has to ingest: the budget guard below
   * stops the loop, this just keeps a large library from consuming the entire tick in one go.
   */
  const SHAPE_SWEEP_PER_SLICE = 16;
  let shapeSwept = 0;
  let deferred = 0;
  /** Dumps advanced by this call but not finished; the next tick continues them. */
  let partial = 0;
  let waitingRetry = 0;
  let checkedRecently = 0;
  /** Platforms whose set index was rebuilt by this call. */
  let reindexed = 0;
  let indexAdvanced = 0;
  /** Platforms whose index is past `COLLECTION_REFRESH_MS` and was not rebuilt now. */
  let staleIndexes = 0;
  /** A set index this call advanced without finishing, as a progress note. */
  let indexing = "";
  /** Which index is next and why it did not advance this slice, so a waiting queue says what holds it. */
  let indexWaits = "";
  const fetchedLists: string[] = [];
  /** Publish attempts, so the last phase does not immediately repeat a failed one. */
  const publishTried = new Set<string>();
  /**
   * Reasons an expected condition stopped work, named rather than swallowed.
   *
   * Bounded, because a fresh install against a bad network can fail dozens of
   * platforms in one slice and `progress` is a sentence, not a log file. Five is enough
   * to show a pattern; the count says how many more there were.
   */
  const failures: string[] = [];
  let failureCount = 0;
  const recordFailure = (reason: string): void => {
    failureCount += 1;
    if (failures.length < 5) failures.push(reason);
  };

  /**
   * Publish one platform and count it.
   *
   * Called as part of an ingest unit, because an index the console cannot see is not
   * progress. A publish failure leaves the fingerprint unrecorded, which is what makes
   * the next tick retry the platform instead of marking a version current that was
   * never surfaced.
   */
  const surface = async (slug: string, budget: PhaseBudget): Promise<boolean> => {
    publishTried.add(slug);
    try {
      // **Bounded by this slice.** A publish of existing items can cost a quarter of a second per item
      // on a busy store (ADR-0027), so a platform written in full may not fit; it stops at the
      // deadline with what it wrote recorded, and phase 1 of a later tick resumes it. Never less than
      // one publish estimate, so a slice that started it lets it make progress.
      workOn(slug);
      const result = await publisher.publish(slug, { deadlineAt: now() + Math.max(budget.remaining() - PUBLISH_TAIL_MS, PUBLISH_ESTIMATE_MS) });
      if (!result.unchanged) published += 1;
      if (result.partial) publishing += 1;
      if (result.reported !== undefined) {
        const sum: UpsertCounts = stored ?? { added: 0, updated: 0, unchanged: 0 };
        stored = {
          added: sum.added + result.reported.added,
          updated: sum.updated + result.reported.updated,
          unchanged: sum.unchanged + result.reported.unchanged,
        };
      }
      if ((await host.kv.get(publishFailedKey(slug))) !== null) await host.kv.delete(publishFailedKey(slug));
      return true;
    } catch (caught) {
      recordFailure(`${slug}: publish failed (${messageOf(caught)})`);
      await host.kv.put(publishFailedKey(slug), String(now()));
      return false;
    }
  };

  /**
   * Record the source's validator and that it is current, after an ingest that we
   * also published.
   *
   * `fetchToCache` reports digests but not the HTTP validators, so a first ingest has
   * to spend one HEAD to learn the ETag. Without it the first daily check would see
   * "no previous fingerprint", re-download the whole DAT, and do that every day —
   * exactly the cost the 24 h window is meant to avoid. A refresh already carries the
   * fingerprint that triggered it, so it passes `checked` and spends nothing extra.
   */
  const adopt = async (
    source: MaintainSource,
    checked: { url: string; print: { etag: string; lastModified: string; size: number | null } } | null,
  ): Promise<void> => {
    const from = await checkedSource(store, source, prebuilt);
    // A platform that moved to or from the built catalogue is checked at another address than was asked.
    await adoptSource(host.kv, refresher, from, checked?.url === from.url ? checked.print : null, now());
  };

  /** Platforms skipped because another job (the owner's Build) held them. */
  let heldElsewhere = 0;
  /**
   * Run `work` on `slug` holding its platform claim, so the Build never imports or publishes the same
   * platform at the same moment (ADR-0022). `"claimed"` when the Build has it; `"fresh"` when another
   * job imported it since this slice began, because the states above were read before that.
   */
  const claimed = async <T>(slug: string, work: () => Promise<T>, skipIfFresh = true): Promise<T | "claimed" | "fresh"> => {
    const outcome = await withPlatformClaim(host.kv, slug, MAINTAIN_HOLDER, async (claim) => {
      if (skipIfFresh && doneInRun(await ingest.platformProgress(slug), sliceBegan)) return "fresh" as const;
      heldClaim = claim;
      try {
        return await work();
      } finally {
        heldClaim = null;
      }
    });
    if (outcome === "claimed") heldElsewhere += 1;
    return outcome;
  };

  // Archive copies a prepare fetched to check a member, past their hour: deleted when the host can
  // (Ether v0.3.17, ADR-0030), so the last prepare of the day does not leave a 1.2 GB set behind
  // until the next one. A no-op, and no KV read, on a host without `cache.delete`.
  try {
    // The wall clock, as `archiveForChecking` stamps the copies with.
    await new BlobStore(host, LIBRARY_KEY).pruneRecentArchives();
  } catch {
    // Left for the next tick, or for the sweep.
  }

  /**
   * Whether the owner's Build still has platforms to import. A dump being read over many calls does not
   * count: it is being imported, and may take hours.
   */
  const importsLeft = (status: IngestStatus): boolean => {
    const run = options.buildRun ?? null;
    return run !== null && sources.some((source) => status.platforms[source.slug]?.state !== "partial" && !doneInRun(status.platforms[source.slug], run.startedAt));
  };
  /** Platforms whose set index failed within the hour, which wait for it. */
  const indexRetries = new Set<string>();
  /** Platforms whose publish failed within the hour, which wait for it. */
  const publishWaits = new Set<string>();
  /** Whether games are still to be listed: platforms to import for a Build, or to publish. */
  const listingLeft = async (): Promise<boolean> =>
    publishing > 0 ||
    sources.some(({ slug }) => !publishTried.has(slug) && !publishWaits.has(slug) && stateFor(slug).meta?.lost !== true && publishWork(stateFor(slug), at()) !== null) ||
    importsLeft(await ingest.status());

  /** Phase 5 runs once a tick, early on alternate ticks (`INDEX_FIRST_KEY`). */
  let indexTried = false;
  let reimported = 0;
  let restored = 0;
  let outdated = 0;
  const reimport = async (source: MaintainSource, lost: boolean, budget: PhaseBudget): Promise<"partial" | "done"> => {
    let state: "partial" | "done" = "done";
    await claimed(source.slug, async () => {
      workOn(source.slug);
      const began = now();
      const step = await ingest.platform(source.slug);
      const imported = now();
      // **The overrun line says which half took the time** (`3ds: import 4.1 s, publish 12.2 s`): a
      // re-import is an import and a publish, and the log otherwise names only the platform.
      const note = (published: number | null) =>
        notes.set(source.slug, `import ${((imported - began) / 1000).toFixed(1)} s${published === null ? "" : `, publish ${((published - imported) / 1000).toFixed(1)} s`}`);
      note(null);
      if (step.state === "partial") {
        // A dump re-read resumes from its cursor on the next tick, like a first import.
        partial += 1;
        state = "partial";
        return;
      }
      if (step.state !== "ingested") {
        recordFailure(`${source.slug}: re-import ${step.state}${step.detail ? ` (${step.detail})` : ""}`);
        return;
      }
      await adopt(source, null);
      refreshed += 1;
      if (lost) restored += 1;
      else reimported += 1;
      await surface(source.slug, budget);
      note(now());
    });
    return state;
  };
  let aiCalled: string | null = null;
  let aiNote = "";
  /** A list still to fill that this slice had no time to ask for: work deferred, like a platform's. */
  let listDeferred = 0;
  const aiLimit = aiCallsPerDay(settings);
  let helped = 0;
  // **Not with the Internet Archive source off**: the index is that source's sets, read from
  // archive.org, and nothing answers from it then (`routes/kinds.ts`).
  /** Builds the next due index, or a slice of it; true when an index was built or read further. */
  async function buildDueIndex(budget: PhaseBudget, shareMs: number): Promise<boolean> {
    const advancedBefore = reindexed + indexAdvanced;
    // Done once a build was due and tried; an early run that found nothing due leaves the phase for
    // the end of the tick, when a platform published in between may be due.
    if (indexTried) return false;
    if (options.buildIndex === false || !enabledSources(await readSettings(host)).includes("archive_org")) return false;
    // Re-read with this tick's imports and publishes included: a platform imported and published
    // above is browsable now, so its index is due in this same tick. The index age is a blob read,
    // so it is loaded only for platforms that are imported.
    const status = await ingest.status();
    // **While a Build has platforms to import, only one a client asked for**: the rest are listed sooner
    // for the time an index takes, minutes on a large platform (ADR-0023, amended 2026-12-25).
    const importing = importsLeft(status);
    const played = [...(await wantedSlugs(host.kv)), ...(await playedSlugs(host.kv))];
    let due: string[] = [];
    let held = 0;
    for (const source of sources) {
      if (status.platforms[source.slug]?.state !== "ingested") continue;
      const state = await readPlatformState(host, store, status, source, { withIndex: true });
      if (indexWork(state, at()) === null) continue;
      if (importing && !played.includes(source.slug)) held += 1;
      // **A build that failed waits its hour**: archive.org refusing one platform's search kept every
      // other platform's index from being built for as long as it did.
      else if (now() < Number((await host.kv.get(indexDueKey(source.slug))) ?? "0")) indexRetries.add(source.slug);
      else due.push(source.slug);
    }
    staleIndexes = due.length + held;
    // **Played platforms first, then those whose listing the index decides, each emptiest first**
    // (`indexOrder`). When many fall due together (an update, a new set search), emptiest-first alone put
    // Xbox last: the platform the owner plays, and one whose games are listed as the XISO the index finds.
    if (due.length > 1) {
      const indexer = new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
      const counts = new Map<string, number>();
      for (const slug of due) counts.set(slug, await indexer.archiveCount(slug));
      due = indexOrder(due, counts, played, await listedByIndex(host));
    }

    if (due.length > 0) indexTried = true;
    const began = now();
    for (const slug of due) {
      const shareLeft = shareMs - (now() - began);
      // One per slice, and any whose search is refused on the way to it: each is a search plus a metadata read per set, and a platform can
      // have seventy. The rest are reported so a waiting platform is visible.
      if (!budget.canStart(INDEX_ESTIMATE_MS) || shareLeft < INDEX_ESTIMATE_MS) {
        deferred += 1;
        indexWaits = `${slug} next, waiting for time`;
        break;
      }
      // **A slice of the build, resumed next tick** (ADR-0023): the sets are read a few per call
      // and the build's record is in KV, so a platform of a hundred sets no longer has to fit one
      // tick — or hold a seat for a minute of `/metadata` reads. Under a claim of its own
      // (`indexClaim`), so the Build and maintenance never read the same platform's sets at once.
      const outcome = await withPlatformClaim(host.kv, indexClaim(slug), MAINTAIN_HOLDER, async (claim) => {
        const pinned = PINNED_PLATFORMS.find((entry) => entry.slug === slug);
        const rroms = await readyRRoms(host, enabledSources(await readSettings(host)).includes(RROMS_KEY));
        return await advanceSetIndex(host, slug, {
          provider: new ArchiveOrgProvider(host),
          blobs: new BlobStore(host, LIBRARY_KEY),
          label: pinned?.label ?? slug,
          // The same deadline the ingest path uses: a job is a background path, but the
          // guest still has one, and stopping early is better than being killed.
          deadlineAt: now() + Math.min(budget.remaining(), shareLeft),
          ...(rroms === undefined ? {} : { curated: rroms }),
          ...(prebuilt === null ? {} : { library: prebuiltLibrary(host, prebuilt, INGEST_FORMAT) }),
          onSet: async () => await claim.renew().catch(() => undefined),
        });
      }).catch((caught: unknown) => ({ state: "failed" as const, summary: messageOf(caught) }));
      if (outcome === "claimed") {
        // The Build is reading it: the next platform's turn.
        indexWaits = `${slug} next, held by another job`;
        continue;
      }
      indexWaits = "";
      if (outcome.state === "complete") {
        reindexed += 1;
        staleIndexes -= 1;
        if (outcome.archives === 0) recordFailure(`${slug}: the set index found no readable archive`);
      } else if (outcome.state === "failed") {
        staleIndexes -= 1;
        await host.kv.put(indexDueKey(slug), String(now() + FAILED_RETRY_MS));
        recordFailure(`${slug}: index build failed (${outcome.summary})`);
        // The next platform's turn: with one failure a slice, four refused searches took every slice of the hour.
        continue;
      } else {
        // Read some sets, not all: still due, and named so the waiting is visible.
        indexing = `${slug} set index: ${outcome.summary}`;
        indexAdvanced += 1;
      }
      break;
    }
    return reindexed + indexAdvanced > advancedBefore;
  }
  let minervaNote = "";
  let xisoNote = "";
  let censusNote = "";
  let extrasNote = "";
  let smartBuilt = 0;
  let smartWorked = false;
  let smartDue = 0;


  /** Whether a publish of this platform failed within the hour. */
  const publishFailedLately = async (slug: string): Promise<boolean> => {
    const failedAt = Number((await host.kv.get(publishFailedKey(slug))) ?? NaN);
    return Number.isFinite(failedAt) && now() - failedAt < FAILED_RETRY_MS;
  };
  /** Whether an imported platform is still to be listed for the first time, by a publish that may run now. */
  const firstListingDue = async (): Promise<boolean> => {
    for (const { slug } of sources) {
      const state = stateFor(slug);
      if (state.publish === null && publishWork(state, at()) !== null && state.meta?.lost !== true && !(await publishFailedLately(slug))) return true;
    }
    return false;
  };

  // Alternate slices build the set index first ("early index" below), once every platform is listed: a
  // first setup's slices went half to indexes while games were not in the library at all.
  const indexTurn = (await host.kv.get(INDEX_FIRST_KEY)) === "1";
  await Promise.resolve(host.kv.put(INDEX_FIRST_KEY, indexTurn ? "0" : "1")).catch(() => undefined);
  const indexFirst = indexTurn && !(await firstListingDue());

  // ---------------------------------------------------------------------------
  // The slice, in order (`intake/maintain-schedule.ts`). Each phase gets the time the phases after it
  // need kept free: publishing's first window while publishing is still ahead (`holdsMs`), and the
  // slice's tail (`PUBLISH_TAIL_MS`) always.
  // ---------------------------------------------------------------------------
  const phases: Phase[] = [
    {
      name: "restore",
      run: async (budget) => {
        const before = refreshed + partial;
        // ---------------------------------------------------------------------------
        // 0. Restore every lost index first. A platform whose index blob the cache evicted lists nothing
        //    and resolves nothing, which is worse than any other state below, and nothing else can help
        //    it: phase 1 has no index to publish from. Measured live after an upgrade: phase 1 spent every
        //    slice resuming one platform's full republish, `9 deferred for time`, and 67 lost platforms
        //    waited behind it for half an hour with no progress (ADR-0028).
        // ---------------------------------------------------------------------------
        // **Wanted first**: a platform a request hit while it was lost jumps the queue (`intake/wanted.ts`).
        const askedFor = await wantedSlugs(host.kv);
        const rank = (slug: string): number => {
          const i = askedFor.indexOf(slug);
          return i < 0 ? askedFor.length : i;
        };
        const lostInOrder = sources
          .filter((source) => stateFor(source.slug).meta?.lost === true)
          .sort((a, b) => rank(a.slug) - rank(b.slug));
        // **One part-read restore a tick.** A dump's slice takes half the tick by design, so three lost
        // dumps restoring at once took all of it: measured on a copy whose cache had evicted 67 indexes,
        // publishing got one 25-item batch a tick and no set index was built for hours, while Amiga's
        // 58,761-entry dump was re-read 240 entries at a time. A restore that finishes in one go (a DAT)
        // does not count; the next tick continues the dump, wanted platforms still first.
        let restoreSliced = false;
        for (const source of lostInOrder) {
          // **A lost platform whose restore failed** (ADR-0028) (ENOSPC, 2026-12-05) is still a restore, after
          // the failure's hour, not an import behind every other phase.
          const state = stateFor(source.slug);
          const work =
            state.ingest.state === "ingested"
              ? reimportWork(state, at(), source.url, pinnedSignature(source.slug))
              : importWork(state, at()) === "import"
                ? ("reimport" as const)
                : null;
          if (work === null) continue;
          if (restoreSliced || work === "defer" || !budget.canStart(estimateFor(source))) {
            outdated += 1;
            continue;
          }
          if ((await reimport(source, true, budget)) === "partial") restoreSliced = true;
        }
        // Work: a lost platform re-imported, or part of its dump read.
        return refreshed + partial > before;
      },
    },
    {
      name: "early index",
      // **On alternate ticks the set index goes before publishing** (phase 5, run here with half of the
      // slice). Publishing first in every tick meant a publish backlog — a cover-source sweep of 186,000
      // items, say — took every remaining second and no index was built behind it. **Ahead of
      // publishing's hold**, too (`aheadOfHolds`): keeping its window free left the index under its
      // estimate in every slice, and with half of what was left (9.5 s of a slice after its setup) it
      // never had its 10 s either. Measured 2026-12-18 on 0.60.143: 26 set indexes, Dreamcast's and
      // Xbox's among them, waited for hours while Amiga's publish and re-import took every slice.
      share: 1 / 2,
      aheadOfHolds: () => indexFirst,
      // Work: an index built or read further (`buildDueIndex`).
      run: async (budget) => indexFirst && (await buildDueIndex(budget, budget.shareMs)),
    },
    // ---------------------------------------------------------------------------
    // 0d. The owner's language model (`intake/ai.ts`, ADR-0036): at most one themed list a slice
    //     (`ai-collections.ts`), only on a host that offers it, only with a call's worth of slice left,
    //     and only within the owner's daily limit (`aiCallsPerDay`). **A list still to fill is asked for at
    //     once, slice after slice:** at one an hour a new install had its last shelf a day and a half after
    //     its games. Asking an old list again is spread across the day and does not run another slice.
    // ---------------------------------------------------------------------------
    {
      name: "ai",
      // Work: a list filled with more still to fill (ADR-0036).
      run: async (budget) => {
        // **After every game is listed:** a list is matched against the library once a month, so one asked for
        // while platforms were still to come would lack their games until then. Nor while a platform waits to be
        // re-imported: that runs later in the slice, and a model call left it no time (measured live, a build that
        // moved 23 platforms re-imported none of them while every slice asked the model). Gated on what the slice
        // has left, not on `canStart`, which keeps the reserve: a call may use the tail (ADR-0036).
        const importPending = sources.some(({ slug, url }) => {
          const state = stateFor(slug);
          return importWork(state, at()) === "import" || reimportWork(state, at(), url, pinnedSignature(slug)) !== null;
        });
        if (host.ai === undefined || importPending || (await listingLeft())) return false;
        const open = await aiBudget(host, aiLimit, now());
        if (open === "closed") return false;
        const catalogue = new IndexCatalogue(store, rememberedRecords(host.kv, publishKey, publishRevKey), null);
        if (budget.remaining() < AI_COLLECTION_MIN_MS + 1_000) {
          // **The job goes on for it**: one slow slice ended the job with shelves still to fill, and they
          // waited for the next, 15 minutes later (measured live 2026-12-27, twice while filling 24).
          if (await listsToFill(host, catalogue).catch(() => false)) {
            listDeferred = 1;
            console.log(`[ai] a collection waits for the next slice: ${(budget.remaining() / 1000).toFixed(1)} s of this one left`);
          }
          return false;
        }
        // An old list waits for the set indexes too; one still to fill does not, since a new install has them to
        // build for longer than its owner should wait.
        const refresh = open === "open" && !(await indexesDue(host));
        // The call is given what the slice has left, a second kept for the rest of the step.
        const listed = await nextAiCollection(countedHost(host, now), catalogue, now, budget.remaining() - 1_000, refresh).catch((caught: unknown) => {
          console.log(`[ai] the next collection could not be asked for: ${messageOf(caught)}`);
          return null;
        });
        if (listed === null) return false;
        aiCalled = listed.called;
        aiNote = listed.note;
        return listed.more;
      },
    },
    {
      name: "publish",
      // **Held only while something is due to publish**: a hold for nothing kept 8 s from every
      // phase before it once `canStart` honoured the reserve.
      holdsMs: () => (sources.some((source) => stateFor(source.slug).meta?.lost !== true && publishWork(stateFor(source.slug), at()) !== null) ? PUBLISH_WINDOW_MS : 0),
      run: async (budget) => {
        const before = published;
        // ---------------------------------------------------------------------------
        // 1. Make already-indexed work visible. This is also how a platform whose publish was cut
        //    off by a previous budget resumes: the index is already there, only the item
        //    store write is missing.
        // ---------------------------------------------------------------------------
        // A platform listed for the first time goes before one only written again.
        const unlisted = (source: MaintainSource): number => (stateFor(source.slug).publish === null ? 0 : 1);
        for (const source of [...sources].sort((left, right) => unlisted(left) - unlisted(right))) {
          if (publishTried.has(source.slug)) continue;
          // A lost platform has no index to publish from; phase 0 restores it, or a later tick does.
          if (stateFor(source.slug).meta?.lost === true) continue;
          const work = publishWork(stateFor(source.slug), at());
          if (work === null) continue;
          // **A publish that failed waits before it is tried again**, like a failed import. Phase 1 runs
          // first in every slice, so a publish Ether refuses every time (an item it will not take) spent
          // each 20-second slice and deferred everything behind it. Measured live on a Commodore PET title.
          if (await publishFailedLately(source.slug)) {
            publishWaits.add(source.slug);
            waitingRetry += 1;
            continue;
          }
          // **A shape sweep is capped per slice; a selection sweep is not.** A shape change is a plugin
          // upgrade and rare; a selection change is an operator toggling a setting and expecting to see
          // it — capping that took ~14 hours on a 57-platform library, indistinguishable from the setting
          // being broken, which is what the operator reported. The budget check still bounds the slice.
          //
          // **A cover-source sweep shares the shape cap**: it is the same kind of event, a plugin upgrade
          // or a switch moved, and republishes every platform.
          const sweep = (work.shape || work.art) && !work.selection && !work.rebuilt;
          if (sweep && shapeSwept >= SHAPE_SWEEP_PER_SLICE) {
            drifted += 1;
            continue;
          }
          // **A window's worth, not a guess.** A publish call always runs its first window, measured at 8–14 s
          // live, so a platform started with 3 s left ran the slice to 32 s.
          // The tail is in the reserve `canStart` keeps.
          if (!budget.canStart(PUBLISH_WINDOW_MS)) {
            deferred += 1;
            continue;
          }
          drifted += 1;
          if (sweep) shapeSwept += 1;
          await claimed(source.slug, () => surface(source.slug, budget), false);
        }
        // Work: a platform's items written to Ether's store.
        return published > before;
      },
    },
    {
      name: "build",
      run: async (budget) => {
        const before = ingested + partial;
        // ---------------------------------------------------------------------------
        // 2. An owner's Build, when one is running. Its own job imports one platform at a time; this
        //    takes the next platform no one holds, so two import at once in two instances (ADR-0022). The
        //    claim covers the import and the publish; a dump part-read here is continued by whichever job
        //    claims it next, from the cursor in KV.
        // ---------------------------------------------------------------------------
        if (options.buildRun) {
          const slugs = sources.map((source) => source.slug);
          const finished = new Set<string>();
          while (budget.canStart(INGEST_ESTIMATE_MS)) {
            const pick = await nextRunPlatform(ingest, host.kv, slugs, options.buildRun.startedAt, MAINTAIN_HOLDER, finished);
            if (!("claim" in pick)) break;
            const slug = pick.claim.slug;
            heldClaim = pick.claim;
            try {
              workOn(slug);
              const step = await ingest.platform(slug);
              if (step.state === "partial") {
                partial += 1;
                continue;
              }
              finished.add(slug);
              if (step.state !== "ingested") {
                recordFailure(`${slug}: ${step.state}${step.detail ? ` (${step.detail})` : ""}`);
                continue;
              }
              ingested += 1;
              helped += 1;
              await adopt(sources.find((source) => source.slug === slug)!, null);
              await surface(slug, budget);
            } finally {
              heldClaim = null;
              await pick.claim.release().catch(() => undefined);
            }
          }
        }
        // Work: a platform of the owner's Build imported, or part of its dump read.
        return ingested + partial > before;
      },
    },
    {
      name: "import",
      run: async (budget) => {
        const before = ingested + partial;
        // ---------------------------------------------------------------------------
        // 3. Something browsable. A fresh install has no catalogue at all, so this is the
        //    only phase that turns a failed setup step into a working library.
        // ---------------------------------------------------------------------------
        for (const source of sources) {
          const work = importWork(stateFor(source.slug), at());
          if (work === null) continue;
          if (work === "wait") {
            waitingRetry += 1;
            continue;
          }
          // **A dump is read a slice at a time, not skipped.** `archive.open` costs one host call per
          // member and a Hasheous dump has thousands of them, so the read is resumable: `Ingest` reads
          // `DUMP_MEMBERS_PER_SLICE` members, records the cursor in KV, and reports `partial`. The next
          // tick continues. Measured on a real install before this existed: the 3DS dump (5,760 members)
          // ran three minutes past a four-minute slice and had to be abandoned entirely.
          //
          // The estimate is therefore the *slice*, not the whole dump, which is why a heavy source is no
          // longer treated differently — it just reads less per call.
          // A dump the heartbeat may not start is a deferral, not a skip: the job reads it.
          if (work === "defer") {
            deferred += 1;
            continue;
          }
          if (!budget.canStart(estimateFor(source))) {
            deferred += 1;
            continue;
          }
          const outcome = await claimed(source.slug, async () => {
            workOn(source.slug);
            const step = await ingest.platform(source.slug);
            if (step.state === "partial") {
              // Not a failure and not a deferral: real work happened, and the next tick continues.
              partial += 1;
              return;
            }
            if (step.state !== "ingested") {
              recordFailure(
                `${source.slug}: ${step.state}${step.detail ? ` (${step.detail})` : ""}`,
              );
              return;
            }
            ingested += 1;
            // The source's fingerprint once the import is done, publish or not (see the check below).
            await adopt(source, null);
            await surface(source.slug, budget);
          });
          if (outcome === "claimed" || outcome === "fresh") continue;
        }
        // Work: a platform imported, or part of its dump read.
        return ingested + partial > before;
      },
    },
    {
      name: "re-import",
      run: async (budget) => {
        const before = refreshed + partial;
        // ---------------------------------------------------------------------------
        // 3b. Re-import what an older build imported. A source that has not moved still needs a new
        //     import when this build stores it differently (`INGEST_FORMAT`). One platform per slice,
        //     like the shape sweep: an upgrade must not spend a whole tick re-reading dumps, and the
        //     rest are named so the sweep is visibly in progress rather than silently slow. The old
        //     tables stay live until the new import replaces them (`writePlatform` swaps atomically).
        // ---------------------------------------------------------------------------
        //
        //     **A lost index is not capped to one** (ADR-0028). A platform whose index blob the cache
        //     evicted lists nothing and resolves nothing until it is imported again, so every lost one is
        //     re-imported as far as this slice's budget goes, ahead of any format re-import. Measured
        //     live: 69 of 73 lost at once; one per 15-minute tick would have been 17 hours of empty pages.
        //     Lost indexes were restored in phase 0; what is left here is format re-imports, one per slice.
        let reimportStarted = false;
        for (const source of sources) {
          if (stateFor(source.slug).meta?.lost === true) continue;
          const work = reimportWork(stateFor(source.slug), at(), source.url, pinnedSignature(source.slug));
          if (work === null) continue;
          if (reimportStarted || work === "defer" || !budget.canStart(estimateFor(source))) {
            outdated += 1;
            continue;
          }
          reimportStarted = true;
          await reimport(source, false, budget);
        }
        // Work: a platform re-imported for the new format, or part of its dump read.
        return refreshed + partial > before;
      },
    },
    {
      name: "check",
      run: async (budget) => {
        const before = refreshed + partial;
        // ---------------------------------------------------------------------------
        // 4. Keep the catalogue current. The check is a HEAD, not a download, and the
        //    24 h window is what turns a 15-minute heartbeat into a daily refresh: without
        //    it every tick would re-check every source, and the first unchanged answer
        //    would still cost 73 requests.
        //
        //    **The built catalogue is asked at every tick**, as one HEAD answers for every platform
        //    from it: a correction published there starts on its way within the heartbeat, not a day
        //    later. Its list is uploaded last (`scripts/catalogue-release.sh`), so what a new list names
        //    is there to download.
        // ---------------------------------------------------------------------------
        const built = (slug: string): boolean => stateFor(slug).meta?.prebuilt === true;
        const released = await newRelease(host.kv, refresher, prebuilt !== null && sources.some(({ slug }) => built(slug)) && budget.canStart(CHECK_ESTIMATE_MS) ? prebuilt : null);
        const due: MaintainSource[] = [];
        for (const source of sources) {
          const work = checkWork(stateFor(source.slug), at());
          if (work === null) continue;
          if (work === "fresh" && !(released !== null && built(source.slug))) {
            checkedRecently += 1;
            continue;
          }
          // A platform from the built catalogue moves when the build does (`checkedSource`); the import
          // then adopts it again, or builds it here.
          due.push(await checkedSource(store, source, prebuilt));
        }

        if (due.length > 0) {
          if (!budget.canStart(CHECK_ESTIMATE_MS)) {
            // The sweep is concurrent and costs seconds even when nothing moved. Starting it
            // with less than its estimate left is how a call is killed mid-check, having paid
            // for every request and recorded none of them.
            deferred += due.length;
          } else {
            const checks = await refresher.changed(due, (slug) => recalled(host.kv, slug));
            // Kept once every platform from it holds it, so one this slice does not reach is still due.
            if (released !== null && checks.every((check) => !built(check.slug) || check.freshness === "unchanged")) await remember(host.kv, RELEASE_PRINT, released);
            for (const check of checks) {
              if (check.detail) {
                // A source we could not check is not a source that did not change. Leave it
                // due; the next tick tries again rather than hiding it for a day.
                recordFailure(`${check.slug}: could not check (${check.detail})`);
                continue;
              }
              if (check.freshness === "unchanged") {
                await markChecked(host.kv, check.slug, now());
                continue;
              }
              const source = sources.find((entry) => entry.slug === check.slug);
              if (!source) continue;
              if (!budget.canStart(INGEST_ESTIMATE_MS)) {
                // Deliberately not marked checked. This platform is known to have moved; the
                // 24 h window must not be allowed to postpone the ingest that fixes it.
                deferred += 1;
                continue;
              }
              dropOldPrebuiltIndex(due.find((entry) => entry.slug === check.slug)!.url, check.current);
              await claimed(check.slug, async () => {
                workOn(check.slug);
                const step = await ingest.platform(check.slug);
                if (step.state === "partial") {
                  // **A part-read dump is progress, not a failure**, as in every other import phase:
                  // its cursor moved, and the job runs the next slice for the rest. Read as a failure,
                  // it ended the job after one slice, so a moved 43,000-member Amiga dump advanced 600
                  // members every 15-minute tick (measured 2026-12-02). Not marked checked: the next
                  // slice finds it moved again and reads on from the cursor.
                  partial += 1;
                  return;
                }
                if (step.state !== "ingested") {
                  recordFailure(
                    `${check.slug}: re-ingest ${step.state}${step.detail ? ` (${step.detail})` : ""}`,
                  );
                  return;
                }
                refreshed += 1;
                // **The fingerprint is the source the catalogue was imported from**, so it is
                // recorded once the import is done, before the publish. An imported platform the
                // console does not show yet is the publish phase's own work (`publishWork`: the
                // import's `builtAt` is not the published one), retried after a failure like any
                // other. Recorded only after a publish (as before 0.60.29), anything between the
                // import and its publish (an install, a restart, a publish that failed) left the
                // old fingerprint, and the next check threw the finished import away: measured
                // 2026-12-02, an install during Amiga's last slice sent its 42,996-member dump to
                // be downloaded and read again.
                await adopt(source, { url: due.find((entry) => entry.slug === check.slug)!.url, print: check.current });
                await surface(check.slug, budget);
              });
            }
          }
        }
        // Work: a moved platform re-imported, or part of its dump read.
        return refreshed + partial > before;
      },
    },
    {
      name: "index",
      run: async (budget) => {
        // ---------------------------------------------------------------------------
        // 5. Build or refresh the set index. It is the map from a game to the archive.org item
        //    that holds it, and it is what makes `resolve` a KV read instead of a live search.
        //
        //    **Lazy, not a sweep.** Building every platform's index up front costs 38 searches plus
        //    a metadata read per set — arcade alone has 45 sets — for consoles nobody has opened.
        //    So a platform's index is built when its catalogue has been published, which is the
        //    moment a game on it becomes browsable, and one platform per slice after that.
        //
        //    A platform with no index is therefore *created* here, not skipped: "publish means
        //    playable" is the promise, and without an index a published game resolves to nothing.
        //    What stops that becoming an unbounded sweep is the one-per-slice rule plus the budget
        //    guard below, which is why the earlier "refresh, do not create" rule could be lifted —
        //    it existed because creation was unlimited.
        // ---------------------------------------------------------------------------

        // Work: an index built or read further (`buildDueIndex`).
        return await buildDueIndex(budget, Number.POSITIVE_INFINITY);
      },
    },
    {
      name: "minerva",
      run: async (budget) => {
        const before = indexAdvanced;
        await noteIndexesDue(host, staleIndexes);

        // 5b. One platform's Minerva listing, so its first plays can go to the debrid (`minerva-warm.ts`).
        //     After the set indexes: an index is what makes a game playable at all.
        if (staleIndexes === 0 && options.buildIndex !== false && budget.canStart(MINERVA_WARM_MS)) {
          const ingestedSlugs = sources.filter((source) => stateFor(source.slug).ingest.state === "ingested").map((source) => source.slug);
          const warmed = await warmMinervaListing(host, ingestedSlugs, now() + Math.min(budget.remaining(), MINERVA_WARM_MS)).catch(() => null);
          if (warmed !== null) {
            if (warmed.progressed) indexAdvanced += 1;
            minervaNote = warmed.note;
          }
        }
        // Work: a platform's Minerva listing fetched, or part of it indexed.
        return indexAdvanced > before;
      },
    },
    {
      name: "rroms",
      // Rebuilding the r-Roms index repairs a read; it is not progress to continue for.
      run: async (budget) => {
        // 5b'. The r-Roms index, when it is missing or unreadable. Minerva finds a game's set through it on
        //      every play, and it was rebuilt only beside a platform's set index: evicted from the cache in
        //      between, every Minerva lookup answered "the stored r-Roms index could not be read" until some
        //      platform's index happened to rebuild (measured live, 2026-11-26).
        if (budget.canStart(RROMS_REBUILD_MS)) {
          const why = await repairRRoms(host, enabledSources(await readSettings(host)).includes(RROMS_KEY)).catch(() => null);
          if (why !== null) console.log(`[rroms] rebuilt the r-Roms index: ${why}`);
        }
        return false;
      },
    },
    {
      name: "xiso checks",
      run: async (budget) => {
        // 5c. Indexed XISOs read by range, a few a slice, so a listing never names one that is no Xbox game
        //     (`xiso-checks.ts`). After the set indexes, which list them; once each, by its SHA-1.
        if (staleIndexes > 0 || options.buildIndex === false || !budget.canStart(XISO_CHECK_MS)) return false;
        const run = await checkIndexedXisos(host, now() + Math.min(budget.remaining(), XISO_CHECK_MS), now).catch(() => null);
        if (run === null) return false;
        for (const refused of run.refused) console.log(`[xiso] refused ${refused}`);
        xisoNote = `checked ${count(run.checked, "XISO header")}${run.refused.length > 0 ? `, ${run.refused.length} no Xbox game` : ""}, ${run.left} left`;
        // Work while headers are read, so the job goes on to the next slice for the rest.
        return run.checked > 0;
      },
    },
    {
      name: "extras",
      run: async (budget) => {
        const before = indexAdvanced;
        // 5e. One platform's updates and DLC (`sources/extras-index.ts`, ADR-0042): a set's torrent a slice,
        //     then the match. After everything that makes a game playable.
        if (staleIndexes === 0 && budget.canStart(EXTRAS_ESTIMATE_MS)) {
          for (const source of sources) {
            if (EXTRAS_SETS[source.slug] === undefined) continue;
            const meta = stateFor(source.slug).meta;
            if (meta === null || meta === undefined || stateFor(source.slug).ingest.state !== "ingested") continue;
            if (!(await extrasStale(host, source.slug, meta.builtAt, now()).catch(() => false))) continue;
            workOn(source.slug);
            const outcome = await buildExtrasStep(host, source.slug, meta.builtAt, async () => {
              const stored = await store.platform(source.slug);
              return stored === null ? [] : (await store.games(source.slug, 0, stored.games)).map((game) => ({ id: game.id, title: game.title }));
            }, now, budget.pieceStopAt(0)).catch((caught: unknown) => {
              console.log(`[extras] ${source.slug}: not built: ${messageOf(caught)}`);
              return "skip" as const;
            });
            if (outcome === "skip") await postponeExtras(host, source.slug, meta.builtAt, now());
            else {
              indexAdvanced += 1;
              extrasNote = outcome === "done" ? `extras for ${source.slug}` : `extras for ${source.slug} part-read`;
            }
            break;
          }
        }
        // Work: a platform's updates and DLC built or read further.
        return indexAdvanced > before;
      },
    },
    {
      name: "smart collections",
      share: 1 / 2,
      run: async (budget) => {
        // ---------------------------------------------------------------------------
        // 5d. Smart collections (`intake/smart-collections.ts`): each platform's top-rated published games,
        //     so `GET /api/collections/smart` is one KV read. After everything that makes a game playable,
        //     in resumable pieces, and more platforms while under half the slice, as media maps.
        // ---------------------------------------------------------------------------
        //
        //     **After every game is listed**: a platform's lists are made again when it is imported or
        //     published again, and until then the slice's time is worth more to the publish (measured
        //     on a new install: up to 27 s of a 20 s slice).
        if (!(await listingLeft())) {
          await pruneSmartLists(host, new Set(sources.map((source) => source.slug))).catch(() => undefined);
          // Read once for every platform's staleness test; a list finished below changes only its own entry.
          const smartLists = await readSmartLists(host);
          // Ranked by LaunchBox's ratings, which ship in the catalogue: built whatever the switch (ADR-0081).
          for (const source of sources) {
            const meta = stateFor(source.slug).meta;
            if (meta === null || meta === undefined || meta.lost === true) continue;
            if (stateFor(source.slug).ingest.state !== "ingested") continue;
            let stale = false;
            try {
              stale = await smartStale(host, store, source.slug, meta.builtAt, smartLists);
            } catch {
              stale = false;
            }
            if (!stale) continue;
            if (!budget.canStart(SMART_ESTIMATE_MS) || (smartBuilt > 0 && budget.overShare())) {
              smartDue += 1;
              continue;
            }
            try {
              workOn(source.slug);
              const stopAt = budget.phaseStopAt(SMART_ESTIMATE_MS);
              const outcome = await buildSmartPiece(host, store, source.slug, meta.builtAt, stopAt);
              if (outcome === "done") smartBuilt += 1;
              if (outcome === "more") {
                smartDue += 1;
                smartWorked = true;
                break;
              }
            } catch (caught) {
              recordFailure(`${source.slug}: smart collections not built (${messageOf(caught)})`);
            }
          }
        }
        // Work: a platform's lists finished, or one advanced that has more to read.
        return smartBuilt > 0 || smartWorked;
      },
    },
    {
      name: "clone lists",
      run: async () => {
        const before = fetchedLists.length;
        // ---------------------------------------------------------------------------
        // 6. One curated clone list, when one is due.
        //
        //    Grouping consults the DAT's own `cloneOf` first and this second, so it only changes an
        //    outcome on the platforms that publish no parent field. One per slice for the same reason the
        //    set index is one per slice: it is network work inside a budgeted tick.
        // ---------------------------------------------------------------------------
        //    With 1G1R off nothing reads a list, so it waits until every game is listed.
        if (options.cloneLists !== false && (!wanted.selection.startsWith("off:") || !(await listingLeft()))) {
          for (const source of sources) {
            if (CLONE_LISTS[source.slug] === undefined) continue;
            const outcome = await refreshCloneList(host, source.slug, now);
            if (outcome === "fetched") {
              fetchedLists.push(source.slug);
              break;
            }
            if (outcome === "failed") {
              recordFailure(`${source.slug}: the clone list could not be fetched`);
              break;
            }
          }
        }
        // Work: a curated clone list fetched.
        return fetchedLists.length > before;
      },
    },
    {
      name: "health census",
      run: async (budget) => {
        // 7. The health page's census (`health-census.ts`): one platform's games against the sources the
        //    install holds, from local state only. Last: it makes nothing playable, it only says what is.
        //    **Only when every game is listed and every set index built**, since it reads both: a platform
        //    counted before them stood at no games, or none with a copy, until every other had its turn.
        //    Then to the end of the slice, one platform after another: nothing else is waiting for it, and
        //    what a platform's count reads first is kept by the one instance, so many short turns read it
        //    again and again.
        if (!budget.canStart(CENSUS_ESTIMATE_MS) || staleIndexes > 0 || (await listingLeft())) return false;
        const indexer = enabledSources(await readSettings(host)).includes("archive_org") ? new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }) : null;
        const counted: string[] = [];
        for (const { slug } of sources) {
          const state = stateFor(slug);
          if (state.ingest.state !== "ingested" || state.publish === null || state.meta?.lost === true) continue;
          // Put back after a removal cut off part-way, and not listed again yet: it would count as empty.
          if ((await publishedRecord(host, slug)) === null) continue;
          if (indexer !== null && (await indexer.builtAt(slug)) === null) continue;
          counted.push(slug);
        }
        const notes: string[] = [];
        while (budget.canStart(CENSUS_ESTIMATE_MS)) {
          const step = await censusStep(host, store, counted, now() + budget.remaining() - budget.reserveMs, now, sources.map(({ slug }) => slug)).catch((caught: unknown) => {
            recordFailure(`the health census failed (${messageOf(caught)})`);
            return null;
          });
          if (step === null || step.outcome === "idle") break;
          notes.push(`${step.slug} ${step.outcome === "done" ? "counted" : "part-counted"}`);
          if (step.outcome === "more") break;
        }
        censusNote = notes.join(", ");
        // Work: a platform counted, or one being counted, so the job goes on to the next.
        return notes.length > 0;
      },
    },
  ];
  const worked = await runPhases(phases, { remaining, sliceMs: budgetMs, tailMs: PUBLISH_TAIL_MS, onPhaseEnd: lap });
  const finalStatus = await ingest.status();
  const ingestedTotal = countIngested(finalStatus, sources);
  const pending = Math.max(0, sources.length - ingestedTotal);
  const { published: publishedTotal, listed } = await publisher.status();
  // On the devices: imported and written to Ether at least once.
  const readyTotal = sources.filter(({ slug }) => finalStatus.platforms[slug]?.state === "ingested" && listed[slug] !== undefined).length;

  // A platform with no catalogue of its own (an alias of another, or one no game list exists for)
  // is never worked on. It is expected, not an error; counting them is more useful than silently
  // leaving them out of every count.
  const noSource = PINNED_PLATFORMS.filter((platform) => platform.url === null).length;
  // The summary is read by the Owner in the job's progress and the plugin's log, so it is sentences
  // in three groups: what this run did, what is still to do (it finishes on its own over the next
  // runs), and what was not needed. A reader who sees only "skipped" cannot tell waiting from done.
  const done: string[] = [];
  const todo: string[] = [];
  const notNeeded: string[] = [];
  if (checkedRecently > 0) notNeeded.push(`${checkedRecently} checked in the last 24 hours`);
  if (noSource > 0) notNeeded.push(`${count(noSource, "platform")} with no catalogue of their own`);
  // Named apart from the platforms waiting their turn: those wait for time, this one is the Build's to
  // import and never resolves itself here, so a reader told only "waiting" would wait for nothing.
  if (heldElsewhere > 0) todo.push(`${count(heldElsewhere, "platform")} left to the Build`);
  // Work that happened and continues, not work that was put off.
  if (partial > 0) todo.push(`${count(partial, "dump")} part-read, continued next run`);
  if (reindexed > 0) done.push(`Rebuilt ${count(reindexed, "set index", "set indexes")}.`);
  // Named so an operator can watch regional grouping improve: each list that lands merges names no
  // title comparison can connect.
  if (fetchedLists.length > 0) done.push(`Fetched the clone list for ${fetchedLists.join(", ")}.`);
  if (indexing !== "") done.push(`Building the ${indexing}.`);
  if (staleIndexes > 0) todo.push(`${count(staleIndexes, "set index", "set indexes")} to build${indexWaits === "" ? "" : ` (${indexWaits})`}`);
  // Named for the same reason as the indexes: this finishes on its own over the next few runs, and
  // a reader who is not told will wonder why a current library is being rewritten.
  if (drifted > 0) todo.push(`${count(drifted, "platform")} to rewrite for new fields or covers`);
  if (outdated > 0) todo.push(`${count(outdated, "platform")} to import again for a newer import format`);
  if (deferred > 0) todo.push(`${count(deferred, "platform")} waiting their turn`);
  if (waitingRetry + indexRetries.size > 0) todo.push(`${count(waitingRetry + indexRetries.size, "platform")} waiting to retry`);
  let problems = "";
  if (failureCount > 0) {
    const shown = failures.join("; ");
    problems = `Problems: ${failureCount > failures.length ? `${shown}; ${failureCount - failures.length} more` : shown}.`;
  }

  lap("rest");
  // **A slice that ran well past its budget says where the time went.** Measured on a copy whose
  // cache had evicted most indexes: 20 s slices took 4 to 5 minutes, and nothing else said which phase.
  const took = now() - startedAt;
  // Every overrun is logged, not only a large one: slices that ran 27 s of 20 were silent.
  if (took > budgetMs) {
    const line = `slice took ${Math.round(took / 1000)} s of a ${Math.round(budgetMs / 1000)} s budget: ${laps.filter(([, ms]) => ms >= 500).map(([name, ms, slugs]) => `${name} ${(ms / 1000).toFixed(1)} s${slugs.length > 0 ? ` (${slugs.join(", ")})` : ""}`).join(", ")}`;
    console.log(`[maintain] ${line}`);
    await noteOverrun(host, line, now());
  }
  const sentences = [
    `${ingestedTotal} of ${count(sources.length, "platform")} imported, ${publishedTotal} in the library, ${pending} to go.`,
  ];
  if (restored > 0) sentences.push(`Imported ${count(restored, "platform")} again because Ether's cache dropped their index.`);
  if (reimported > 0) sentences.push(`Imported ${count(reimported, "platform")} again for a newer import format.`);
  if (helped > 0) sentences.push(`Imported ${count(helped, "platform")} for the Build.`);
  if (publishing > 0) sentences.push(`Adding ${count(publishing, "platform")} to the library, carried on next run.`);
  if (stored !== null) {
    sentences.push(`Ether saved ${count(stored.added + stored.updated, "game")}; ${stored.unchanged} were already up to date.`);
  }
  if (aiCalled !== null) sentences.push(`Asked the language model about ${aiCalled} (${await aiCallsToday(host, now())} of ${aiLimit} calls today).`);
  if (aiNote !== "") sentences.push(`Language model: ${aiNote}.`);
  if (smartBuilt > 0) sentences.push(`Built smart collections for ${count(smartBuilt, "platform")}.`);
  if (minervaNote !== "") sentences.push(`Warmed ${minervaNote}.`);
  if (xisoNote !== "") sentences.push(`Xbox XISOs: ${xisoNote}.`);
  if (censusNote !== "") sentences.push(`Health census: ${censusNote}.`);
  if (extrasNote !== "") sentences.push(`Built ${extrasNote}.`);
  if (smartDue > 0) todo.push(`smart collections for ${count(smartDue, "platform")}`);
  for (const sentence of done) sentences.push(sentence);
  if (todo.length > 0) sentences.push(`Still to do: ${todo.join(", ")}.`);
  if (notNeeded.length > 0) sentences.push(`Not needed: ${notNeeded.join(", ")}.`);
  if (problems !== "") sentences.push(problems);
  const detail = sentences.join(" ");
  // The job's progress stays short and plain: the Owner wants to know how far it has got and
  // whether anything needs them, not which phase ran. The detail goes to the log.
  const short = [readyTotal === sources.length ? `All ${count(sources.length, "platform")} ${sources.length === 1 ? "is" : "are"} ready.` : `${readyTotal} of ${count(sources.length, "platform")} ready.`];
  if (failureCount > 0) short.push("Some had a problem and are tried again later.");
  else if (pending > 0 || publishing > 0 || todo.length > 0) short.push(readyTotal < sources.length ? "The rest follow by themselves." : "Checking for updates carries on by itself.");
  const progress = short.join(" ");

  return {
    ok: true,
    progress,
    detail,
    reindexed,
    ingested,
    refreshed,
    published,
    pending,
    // A platform left to re-import is work deferred for time: the job goes on to the next slice for it
    // rather than ending and leaving it to the next 15-minute tick. So is a list still to fill.
    ...(deferred + outdated + unbegun + listDeferred > 0 ? { deferred: deferred + outdated + unbegun + listDeferred } : {}),
    ...(partial > 0 ? { partial } : {}),
    ...(indexAdvanced > 0 ? { indexing: indexAdvanced } : {}),
    ...(fetchedLists.length > 0 ? { cloneLists: fetchedLists } : {}),
    ...(smartBuilt > 0 ? { smartCollections: smartBuilt } : {}),
    worked: worked || removing,
  };
}

/** "1 platform", "3 platforms": a count with its noun, for the Owner-facing summary. */
function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/**
 * The order due set indexes are rebuilt in: platforms played (most recent first), then platforms whose
 * listing the index decides (`listedByIndex`), then the rest; within each, the fewest archives first,
 * since a platform whose index holds nothing plays nothing until its turn (measured 2026-11-23: 23
 * platforms held 0–10 archives). An unknown count goes last in its group; ties keep catalogue order.
 */
export function indexOrder(
  slugs: readonly string[],
  counts: ReadonlyMap<string, number>,
  played: readonly string[] = [],
  listed: ReadonlySet<string> = new Set(),
): string[] {
  const group = (slug: string): number => {
    const recent = played.indexOf(slug);
    if (recent >= 0) return recent;
    return played.length + (listed.has(slug) ? 0 : 1);
  };
  const rank = (slug: string): number => {
    const count = counts.get(slug) ?? -1;
    return count < 0 ? Number.MAX_SAFE_INTEGER : count;
  };
  return slugs
    .map((slug, at) => ({ slug, at }))
    .sort((a, b) => group(a.slug) - group(b.slug) || rank(a.slug) - rank(b.slug) || a.at - b.at)
    .map((entry) => entry.slug);
}

/**
 * Platforms whose games the set index may list as another file than the catalogue's: an XISO from the
 * owner's XISO sets, a CHD from a trusted Redump CHD set, or a trusted r-Roms set's quicker archive
 * (ADR-0070). Until the index is rebuilt their listings name the slower file. One read of the r-Roms index.
 */
async function listedByIndex(host: Host): Promise<Set<string>> {
  const out = new Set<string>([...Object.keys(XISO_SETS), ...CHD_PLATFORMS]);
  const index = await new RRomsIndexer(host).load().catch(() => null);
  for (const set of index?.sets ?? []) if (set.host === "archive_org") out.add(set.slug);
  return out;
}

/** One extras set: a torrent of up to 6 MB and the head of its listing, then a parse (ADR-0042). */
const EXTRAS_ESTIMATE_MS = 12_000;

/** The newest overrun lines, which outlive the plugin log's 200 rows (`db.sh overruns`). */
export const OVERRUNS_KEY = "maintain:v1:overruns";
const OVERRUNS_KEPT = 30;

/** Remember an overrun. A record that cannot be read or written costs the slice nothing. */
async function noteOverrun(host: Host, line: string, at: number): Promise<void> {
  try {
    const kept: unknown = JSON.parse((await host.kv.get(OVERRUNS_KEY)) ?? "[]");
    const entries = [{ at: new Date(at).toISOString(), line }, ...(Array.isArray(kept) ? kept : [])];
    await host.kv.put(OVERRUNS_KEY, JSON.stringify(entries.slice(0, OVERRUNS_KEPT)));
  } catch {
    // The log line stands.
  }
}
/** The r-Roms index from its GitHub pages: a few dozen small reads. */
const RROMS_REBUILD_MS = 8_000;
/** A few XISO headers: three or four ranged reads of a few KiB each. */
const XISO_CHECK_MS = 8_000;

/**
 * How many set indexes the last slice left due, for the next slice's model step: asking an old list again
 * waits while any are. The index phase runs after it, and a model call took 15 s of a 20 s slice every time, measured
 * 2026-11-23 with all 73 indexes due for a new set search: none was rebuilt.
 */
export const INDEXES_DUE_KEY = "maintain:v1:indexes-due";

export async function indexesDue(host: Host): Promise<boolean> {
  return Number((await host.kv.get(INDEXES_DUE_KEY)) ?? "0") > 0;
}

async function noteIndexesDue(host: Host, count: number): Promise<void> {
  const value = String(Math.max(0, count));
  if (((await host.kv.get(INDEXES_DUE_KEY)) ?? "0") !== value) await host.kv.put(INDEXES_DUE_KEY, value);
}
