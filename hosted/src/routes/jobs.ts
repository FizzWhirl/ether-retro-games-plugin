// The background jobs Ether drives: the scheduled heartbeat, the owner's build, the set index,
// descriptions. Split out of `plugin.ts` (architecture review, step 4).

import { anySourcePlugin, readShelf } from "../sources/source-plugins.ts";
import { askedFirst, mirrorEach, mirrorIndex } from "../intake/source-index.ts";
import { LISTING } from "../edition.ts";
import type { Host } from "../host.ts";
import { json, type Response } from "../http.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "../sources/blob.ts";
import { INGEST_FORMAT, Ingest } from "../sources/ingest.ts";
import { prebuiltBase } from "../sources/prebuilt.ts";
import { prebuiltLibrary } from "../sources/software-library.ts";
import { KEY as RROMS_KEY, readyRRoms } from "../sources/rroms.ts";
import { enabledSources, leftOutPlatforms, readSettings } from "../settings.ts";
import { PINNED_PLATFORMS } from "../sources/pinned.ts";
import { bestSellingFirst } from "../sources/platform-order.ts";
import { labelOf } from "../sources/platform-label.ts";
import { Refresher } from "../sources/refresh.ts";
import { IndexStore } from "../sources/store.ts";
import { Publisher, describePublish } from "../intake/publish.ts";
import {
  COLLECTION_REFRESH_MS,
  DUMP_MEMBERS_PER_SLICE,
  MAINTAIN_JOB_BUDGET_MS,
  adoptSource,
  checkedSource,
  maintain,
} from "../intake/maintain.ts";
import { advanceSetIndex, buildInProgress, type IndexAdvance } from "../providers/set-index-build.ts";
import { noteFailure } from "../sources/health-log.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import { budgetFor } from "../intake/budget.ts";
import { ArchiveOrgProvider } from "../providers/archiveorg.ts";
import type { Context } from "../romm/routes.ts";
import {
  BUILD_HOLDER,
  activeRun,
  claimedPlatforms,
  doneInRun,
  indexClaim,
  withPlatformClaim,
  endRun,
  importAndPublish,
  nextRunPlatform,
  touchRun,
  markBuildStarted,
  type PlatformClaim,
} from "../intake/build-run.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { askExtras } from "../sources/extras-index.ts";

/** The catalogue machinery, built from the host services on demand. */
export function catalogueTools(
  host: Host,
  budgetMs?: number,
  call: { callBudgetMs?: number; keepAlive?: (forMs: number) => Promise<void> } = {},
): {
  ingest: Ingest;
  refresher: Refresher;
  publisher: Publisher;
  store: IndexStore;
} {
  const store = new IndexStore(host.kv, host);
  return {
    // The same slice size the heartbeat uses. An owner job has a two-hour deadline, so it *could*
    // read a whole 5,760-member dump in one call — but then a single step sits silent for minutes
    // with progress frozen, which reads as a hung job. Slicing keeps every call short and the
    // progress sentence moving.
    //
    // **`budgetMs` is passed through, not assumed.** The same route reached through a frontend
    // adapter has the adapter's 30 s budget rather than the promoted job deadline, and a slice
    // sized for three minutes was killed mid-read every time — ten failures later the host
    // disabled the plugin and the client lost the whole library.
    ingest: new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      // The Build adopts each platform from the built catalogue when it can be had (ADR-0076).
      prebuilt: { host, base: prebuiltBase(INGEST_FORMAT) },
      store,
      kv: host.kv,
      membersPerSlice: DUMP_MEMBERS_PER_SLICE,
      ...(budgetMs !== undefined ? { budgetMs } : {}),
      ...call,
    }),
    refresher: new Refresher(host),
    publisher: new Publisher(host, store),
    store,
  };
}

/**
 * Sources a clean install can reach: every platform with a pinned URL, but those the owner left out
 * (`leftOutPlatforms`), in the order the Build and maintenance take them (`bestSellingFirst`).
 */
export function ingestable(leftOut: ReadonlySet<string> = new Set()): Array<{ slug: string; url: string; heavy: boolean }> {
  return bestSellingFirst(PINNED_PLATFORMS.filter((platform) => platform.url !== null && !leftOut.has(platform.slug))).map((platform) => ({
    slug: platform.slug,
    url: platform.url!,
    // A pinned `zip` is a Hasheous dump: one member per game, and `archive.open` reads one
    // member per host call. 5,760 of those is minutes, not seconds, so `maintain` refuses to
    // start one unless the caller's deadline can hold it.
    heavy: platform.format === "zip",
  }));
}

/** The job the schedule starts, and the route that runs it. */
export const MAINTAIN_JOB = "/ether/job/maintain";

/** What Ether calls the two jobs in its list; with no `label` it makes a title from the route. */
export const MAINTAIN_TITLE = "Keeping the catalogue up to date";
export const BUILD_TITLE = "Building the catalogue";

/**
 * `/ether/schedule/maintain` — what the 15-minute schedule calls. It starts the maintenance job and
 * returns at once.
 *
 * **Since Ether v0.3.15 a scheduled call can start a background job** (ether#589): a `{job: …}`
 * reply is started the way an owner action's is, at lowered priority, with progress, cancel and
 * `WaitBackground`. The scheduled call itself runs off the scheduler's pass, and Ether starts no
 * second run while this one's job is still going. Before that the schedule called the work
 * directly, synchronously inside the one pass that also runs every plugin's health checks, so a
 * maintenance tick had to be a short slice (four minutes in fifteen) and still stalled every
 * other plugin while it ran.
 *
 * This is a separate route from the job because a job's first call arrives with an empty body,
 * exactly like a scheduled call: the two could not otherwise be told apart.
 */
export function scheduleMaintain(): Response {
  return json(200, { job: MAINTAIN_JOB, label: MAINTAIN_TITLE });
}

/** What the maintenance job carries between calls. */
interface MaintainToken {
  /** Slices run so far by this job, for the progress line. */
  slices: number;
  /** Slices in a row that did no work but ran out of time with work left (`IDLE_SLICES_ALLOWED`). */
  idle?: number;
}

/**
 * How many slices in a row may run out of time without finishing a step before the job ends.
 *
 * A 20-second slice can spend itself on one slow step that then fails (a publish Ether refuses, say)
 * and defer everything after it. Ending there left 31 platforms for the next tick, 15 minutes later;
 * ending never would spin on the same failure. Two more tries is enough for the slow step's next
 * attempt to be skipped or retried later, and bounded if it is not.
 */
const IDLE_SLICES_ALLOWED = 2;

function readMaintainToken(body: string): MaintainToken {
  if (!body) return { slices: 0 };
  try {
    const parsed = JSON.parse(body) as { continuation?: Partial<MaintainToken> };
    const slices = parsed.continuation?.slices;
    const idle = parsed.continuation?.idle;
    return {
      slices: typeof slices === "number" && slices >= 0 ? slices : 0,
      ...(typeof idle === "number" && idle >= 0 ? { idle } : {}),
    };
  } catch {
    return { slices: 0 };
  }
}

/**
 * The continuation for the next maintenance slice, or null when the job should end: it goes on while
 * slices do work, and for up to `IDLE_SLICES_ALLOWED` slices in a row that ran out of time first.
 */
export function nextMaintainSlice(
  summary: Parameters<typeof sliceDidWork>[0] & { deferred?: number },
  token: MaintainToken,
): MaintainToken | null {
  const slices = token.slices + 1;
  if (sliceDidWork(summary)) return { slices };
  const idle = (token.idle ?? 0) + 1;
  return (summary.deferred ?? 0) > 0 && idle <= IDLE_SLICES_ALLOWED ? { slices, idle } : null;
}

/**
 * Whether a maintenance slice did anything, which is what decides whether the job goes on. Each phase
 * decides whether its outcome counts (`intake/maintain-schedule.ts`): a part-read dump or set index
 * does, since its cursor moved (measured 2026-11-23, the job ended on a slice that read 7 of PC-88's 13
 * sets and waited 15 minutes); a language-model call does only while more lists are to fill (ADR-0036).
 */
export function sliceDidWork(summary: { worked: boolean }): boolean {
  return summary.worked;
}

/**
 * `/ether/job/maintain` — maintenance as a continuation job: one slice per call, until a slice
 * finds nothing to do.
 *
 * Each call is a slice of at most `MAINTAIN_JOB_BUDGET_MS`, not the job's whole deadline, so the
 * progress line moves and a cancel takes effect between slices. The job goes on while a slice did
 * work and ends at the first slice that did none: a platform waiting an hour to retry a failed
 * source therefore ends the job instead of spinning it, and the next scheduled tick starts a fresh
 * one. A first install builds continuously instead of one slice in every fifteen minutes.
 */
export async function maintainJob(ctx: Context): Promise<Response> {
  const token = readMaintainToken(ctx.body);
  const callBudgetMs = (await budgetFor(ctx)).ms;
  const budgetMs = Math.min(MAINTAIN_JOB_BUDGET_MS, callBudgetMs);
  try {
    // An owner's Build that is running gets this slice's help with its platforms (ADR-0022).
    const buildRun = await activeRun(ctx.host.kv).catch(() => null);
    const summary = await maintain(ctx.host, {
      buildRun,
      budgetMs,
      callBudgetMs,
      sources: ingestable(leftOutPlatforms(await readSettings(ctx.host))),
      dumps: true,
      ...(ctx.keepAlive !== undefined ? { keepAlive: ctx.keepAlive } : {}),
    });
    console.log(`[maintain] ${summary.detail}`);
    const next = nextMaintainSlice(summary, token);
    return json(200, next === null ? { ...summary, done: true } : { ...summary, done: false, continueInMs: 0, continuation: next });
  } catch (caught) {
    // **A budget fault must not count as a plugin failure.** A call that arrives before the grant is
    // applied gets the host's default unit budget, does real work, overruns and throws; measured on
    // a real install, ten of those in a row and the host **disabled the plugin**. Answering 200 with
    // what happened keeps the health counter clean, and ends this job so the next tick starts again.
    // Only budget faults are absorbed: anything else still propagates, so a genuine bug is not hidden.
    const message = caught instanceof Error ? caught.message : String(caught);
    if (!/governance|exceeded its deadline|budget/i.test(message)) throw caught;
    console.log(`[maintain] deferred: ${message}`);
    return json(200, {
      done: true,
      deferred: true,
      progress: "Not enough time in this run. It is tried again within 15 minutes.",
    });
  }
}

/** Ether fails a whole job whose progress line is longer than this many bytes (`runActionJob`). */
export const JOB_PROGRESS_BYTES = 1024;

/**
 * A progress line that fits Ether's limit, cut at a character boundary with an ellipsis.
 *
 * Over the limit is not truncated by the host: `runActionJob` stops the job with "job progress
 * exceeds 1024 bytes", so a long maintenance summary or a list of failed platforms would turn a
 * working job into a failed one.
 */
export function clampProgress(text: string, maxBytes: number = JOB_PROGRESS_BYTES): string {
  if (utf8Encode(text).length <= maxBytes) return text;
  const ellipsis = "\u2026";
  const room = maxBytes - utf8Encode(ellipsis).length;
  let end = Math.min(text.length, room);
  while (end > 0 && utf8Encode(text.slice(0, end)).length > room) end -= 1;
  // Never split a surrogate pair: half of one is not a character.
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end -= 1;
  return text.slice(0, end) + ellipsis;
}

/** Every job reply, with its progress line inside Ether's limit. */
export function withJobLimits(response: Response): Response {
  if (response.body === "") return response;
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    return response;
  }
  if (parsed === null || typeof parsed !== "object") return response;
  const progress = (parsed as { progress?: unknown }).progress;
  if (typeof progress !== "string") return response;
  const clamped = clampProgress(progress);
  if (clamped === progress) return response;
  return { ...response, body: JSON.stringify({ ...(parsed as object), progress: clamped }) };
}

/** What the collection-index job's continuation token carries. */
interface IndexToken {
  done: string[];
}

function readIndexToken(body: string): IndexToken {
  if (!body) return { done: [] };
  try {
    const parsed = JSON.parse(body) as { continuation?: Partial<IndexToken> };
    const done = parsed.continuation?.done;
    return { done: Array.isArray(done) ? done.filter((slug): slug is string => typeof slug === "string") : [] };
  } catch {
    return { done: [] };
  }
}

/**
 * How long one call spends reading a platform's sets before it hands back a continuation.
 *
 * The same slice as a Build or maintenance step (`MAINTAIN_JOB_BUDGET_MS`): a call holds a seat
 * (`intake/lease.ts`), and a play waits behind at most one slice for it. The build resumes from its
 * record in KV (`set-index-build.ts`), so a platform of a hundred sets takes several calls, not one.
 */
export const INDEX_SLICE_MS = MAINTAIN_JOB_BUDGET_MS;

/**
 * Advance one platform's collection index by a slice.
 *
 * Shared by the Build, the owner's Index action, maintenance and a play's preparation, so they
 * cannot disagree about what "indexed" means. `state` says what happened: `complete` (published
 * whole), `found` (a wanted title is in a set read, and a partial index is published), `partial`
 * (out of time; the next call resumes) or `failed` (nothing to build from; nothing published).
 */
export async function buildPlatformIndex(
  ctx: Context,
  platformSlug: string,
  options: { sliceMs?: number; want?: { keys: readonly string[]; names: readonly string[] }; onSet?: () => Promise<void> } = {},
): Promise<{ summary: string; state: IndexAdvance["state"] | "unpinned" }> {
  const pinned = PINNED_PLATFORMS.find((entry) => entry.slug === platformSlug);
  if (!pinned) return { summary: "not a pinned platform, so there is no set list to read", state: "unpinned" };

  try {
    if (LISTING) {
      const copied = await mirrorIndex(ctx.host, platformSlug);
      return copied === "none" || copied === "reading" ? { summary: "no source plugin has read its sets yet", state: "unpinned" } : { summary: `the source plugin's index is ${copied === "same" ? "unchanged" : "copied"}`, state: "complete" };
    }
    const enabled = enabledSources(await readSettings(ctx.host));
    // The index is the Internet Archive's sets, so it is not read with that source off; "unpinned"
    // tells every caller there is nothing to resume.
    if (!enabled.includes("archive_org")) return { summary: "the Internet Archive source is off, so its sets are not read", state: "unpinned" };
    // The search, then the r-Roms index when the operator has it on; the index is built or
    // refreshed here first, because this is a job and it is the one place that may fetch it.
    const rroms = await readyRRoms(ctx.host, enabled.includes(RROMS_KEY));
    const budget = await budgetFor(ctx);
    const advanced = await advanceSetIndex(ctx.host, platformSlug, {
      provider: new ArchiveOrgProvider(ctx.host),
      blobs: new BlobStore(ctx.host, LIBRARY_KEY),
      label: pinned.label,
      // Whatever is less: the slice, or what the host granted this call.
      deadlineAt: Math.min(budget.deadlineAt, Date.now() + (options.sliceMs ?? INDEX_SLICE_MS)),
      ...(rroms === undefined ? {} : { curated: rroms }),
      library: prebuiltLibrary(ctx.host, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT),
      ...(options.want === undefined ? {} : { want: options.want }),
      ...(options.onSet === undefined ? {} : { onSet: options.onSet }),
    });
    await noteIndexTrouble(ctx, platformSlug, advanced.state, advanced.summary);
    return { summary: advanced.summary, state: advanced.state };
  } catch (caught) {
    const summary = `failed: ${caught instanceof Error ? caught.message : String(caught)}`;
    await noteIndexTrouble(ctx, platformSlug, "failed", summary);
    return { summary, state: "failed" };
  }
}

/** A set index taking longer than this to build is noted on the health page, each slice it goes on. */
export const INDEX_SLOW_MS = 15 * 60 * 1000;

/**
 * A set index build that failed, or has been building for longer than {@link INDEX_SLOW_MS}, noted for
 * the health page (`sources/health-log.ts`). One KV read when a build is left partial; nothing otherwise.
 */
async function noteIndexTrouble(ctx: Context, platformSlug: string, state: IndexAdvance["state"], summary: string): Promise<void> {
  if (state === "failed") {
    await noteFailure(ctx.host.kv, { platform: platformSlug, source: "set index", reason: "build failed", sample: summary });
    return;
  }
  if (state !== "partial") return;
  const running = await buildInProgress(ctx.host.kv, platformSlug).catch(() => null);
  if (running === null || Date.now() - running.startedAt < INDEX_SLOW_MS) return;
  const minutes = Math.round((Date.now() - running.startedAt) / 60_000);
  await noteFailure(ctx.host.kv, {
    platform: platformSlug,
    source: "set index",
    reason: "building over 15 minutes",
    sample: `${minutes} min so far, ${running.read} of ${running.total} sets read`,
  });
}

/**
 * `/ether/job/index-collections` — build the per-platform archive index.
 *
 * One platform per call, because the work is one metadata read per set and a stage that
 * takes a few seconds is honest about its progress. It downloads nothing, so unlike ingest
 * it is cheap to re-run whenever the sets are refreshed.
 *
 * **Two set-finders.** The archive.org search for the platform's collections, then the r-Roms
 * index when the operator has it on (`sources/rroms.ts`): a curated list names sets the query
 * cannot phrase — measured, about 19% of them, including every PlayStation 2 Redump part.
 *
 * **The skip census is the useful output.** Measured: the sets for five platforms hold
 * 28,900 `.zip` files, 4,796 `.7z` and 16,115 `.rar`. Since v0.3.12 the host reads all three;
 * what is still skipped is any other format, and reporting the count per platform is what turns
 * "this platform is not covered" into a reason.
 */
export async function indexStep(ctx: Context): Promise<Response> {
  const tools = catalogueTools(ctx.host);
  const token = readIndexToken(ctx.body);
  const done = new Set(token.done);

  const platforms = await tools.store.platforms();
  const next = platforms.find((platform) => !done.has(platform.slug));
  if (!next) {
    return json(200, { done: true, progress: `Copies looked up for all ${count(done.size)}.` });
  }
  done.add(next.slug);

  const built = await buildPlatformIndex(ctx, next.slug, { onSet: async () => await ctx.keepAlive?.(INDEX_SLICE_MS) });
  // A build that ran out of time must not be retired: the sets it did not read would never be
  // indexed, and a half-indexed platform is indistinguishable from a smaller one. It resumes from
  // its record on the next call.
  if (built.state === "partial" || built.state === "found") done.delete(next.slug);
  console.log(`[index] ${next.slug}: ${built.summary}`);

  return json(200, {
    continueInMs: 0,
    continuation: { done: [...done] },
    progress: `${done.size} of ${count(platforms.length)} done. Finding copies for ${labelOf(next.slug)}.`,
  });
}

interface BuildToken {
  /** Platforms this job has done, in the order it takes them. Maintenance's share is read from KV instead. */
  done: string[];
  /**
   * When this Build began (epoch ms): the run other jobs help with (`intake/build-run.ts`). A token
   * from before runs existed has none, and starts one.
   */
  run?: number;
  /**
   * Platforms whose set index this Build has finished with: built, already fresh, or failed for
   * this run. The rest of the run's imported platforms are indexed before the Build ends (ADR-0023).
   */
  indexed?: string[];
  /** Calls this Build has spent finishing each platform's first publish ({@link FIRST_PUBLISH_CALLS}). */
  adding?: Record<string, number>;
  /**
   * The descriptions step has been offered once in this build.
   *
   * Offered, not succeeded: a download that failed is not retried on every subsequent call, or a
   * host that cannot reach LaunchBox would spend its whole build on the same failure and none on
   * the catalogue. A later build (or the setup step) tries again.
   */
  metadata?: boolean;
}

function readToken(body: string): BuildToken | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { continuation?: Partial<BuildToken> };
    const done = parsed.continuation?.done;
    if (!Array.isArray(done)) return null;
    const run = parsed.continuation?.run;
    return {
      done: done.filter((slug): slug is string => typeof slug === "string"),
      ...(typeof run === "number" && Number.isFinite(run) ? { run } : {}),
      ...(Array.isArray(parsed.continuation?.indexed)
        ? { indexed: parsed.continuation.indexed.filter((slug): slug is string => typeof slug === "string") }
        : {}),
      ...(typeof parsed.continuation?.adding === "object" && parsed.continuation.adding !== null ? { adding: parsed.continuation.adding } : {}),
      ...(parsed.continuation?.metadata === true ? { metadata: true } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The next platform this run imported whose set index is due, and those whose index another job
 * is reading now.
 *
 * Due means imported in this run and with no complete index younger than `COLLECTION_REFRESH_MS`:
 * none at all, a partial one a play published, or a build in progress. One `kv.get` per candidate
 * (the index's small lookup record); a platform found fresh is added to `indexed` so it is not
 * asked about again in this run.
 */
async function indexDueInRun(
  ctx: Context,
  ingest: Ingest,
  slugs: readonly string[],
  run: number,
  indexed: Set<string>,
  beingAdded: readonly string[],
): Promise<{ slug: string | null; waiting: string[]; imported: number }> {
  const status = await ingest.status();
  const indexer = new CollectionIndexer(ctx.host.kv, { blobs: new BlobStore(ctx.host, LIBRARY_KEY) });
  const claims = await claimedPlatforms(ctx.host.kv);
  const waiting: string[] = [];
  let imported = 0;
  let slug: string | null = null;
  for (const candidate of slugs) {
    const progress = status.platforms[candidate];
    if (!doneInRun(progress, run)) continue;
    imported += 1;
    if (indexed.has(candidate) || progress?.state !== "ingested") continue;
    const builtAt = await indexer.builtAt(candidate);
    if (builtAt !== null && Date.now() - builtAt < COLLECTION_REFRESH_MS) {
      indexed.add(candidate);
      continue;
    }
    const by = claims.get(indexClaim(candidate));
    // **Not while maintenance is still adding its games**: the index says which releases have a copy, so a new
    // one changes what 1G1R keeps, and PlayStation's first publish began again at 7,416 of 10,064 (measured).
    if (beingAdded.includes(candidate) || (by !== undefined && by !== BUILD_HOLDER)) {
      waiting.push(candidate);
      continue;
    }
    slug ??= candidate;
  }
  return { slug, waiting, imported };
}

/** The Build's route, and the one whose calls refresh the run record while they wait for a seat. */
export const BUILD_JOB = "/ether/job/build-catalogue";

/** How soon a Build whose remaining platforms are all held by maintenance asks again. */
const BUILD_WAIT_MS = 2_000;

/** The longest one Build call spends publishing a platform before leaving the rest to maintenance. */
export const BUILD_PUBLISH_MS = 60_000;

/** Kept back from the call's own deadline when publishing, for the response and the claim release. */
const BUILD_PUBLISH_RESERVE_MS = 5_000;

/**
 * The most calls a Build spends finishing one platform's first publish. The largest takes about ten; one that
 * gets no further, or that Ether refuses, is left to maintenance, which waits between tries.
 */
export const FIRST_PUBLISH_CALLS = 40;

/** "1 platform", "82 platforms". */
function count(platforms: number): string {
  return `${platforms} platform${platforms === 1 ? "" : "s"}`;
}

/** Platforms by the names the console uses, the first few of many. */
function names(slugs: readonly string[]): string {
  const shown = slugs.slice(0, 3).map(labelOf);
  return slugs.length > shown.length ? `${shown.join(", ")} and ${slugs.length - shown.length} more` : shown.join(", ");
}

/** The platforms imported in this run and never published: on no device until their first publish ends. */
async function firstPublishDue(tools: ReturnType<typeof catalogueTools>, slugs: readonly string[], run: number): Promise<string[]> {
  const { platforms } = await tools.ingest.status();
  const imported = slugs.filter((slug) => platforms[slug]?.state === "ingested" && doneInRun(platforms[slug], run));
  if (imported.length === 0) return [];
  const { listed } = await tools.publisher.status();
  return imported.filter((slug) => listed[slug] === undefined);
}

/**
 * `/ether/job/build-catalogue` — one platform per call: ingest, then publish.
 *
 * The order is deliberate. Publishing an ingested platform is what makes the console
 * show it, and doing both in one call means a job that dies cannot leave a platform
 * published from a half-written index. Ingest and publish are both idempotent.
 *
 * **Shared with maintenance (ADR-0022).** The Build records itself as a run (`build-run.ts`), and the
 * maintenance job takes the run's platforms too, so two platforms import at once in two instances.
 * Each call claims the next platform no one else holds; a platform imported since the run began is
 * done whichever job imported it. When only platforms maintenance holds are left, the call waits.
 *
 * `continueInMs` is always present, so the job keeps going. Progress is a sentence,
 * because that is what the owner reads in the drawer.
 */
export async function buildStep(ctx: Context): Promise<Response> {
  const callStartedAt = Date.now();
  // Whatever this call actually has, which is not always the job deadline: through the frontend
  // adapter it is the adapter's budget, and sizing a slice against a longer one gets it killed.
  const budgetMs = (await budgetFor(ctx)).ms;
  const token = readToken(ctx.body) ?? { done: [] };
  const run = token.run ?? Date.now();
  if (token.run === undefined) {
    // First, since an answer is had in seconds and matched by the maintenance slices that run beside the Build.
    const asked = await askExtras(ctx.host).catch(() => null);
    if (asked !== null && asked.answered.length + asked.unanswered.length > 0) {
      console.log(`[extras] asked the debrid for the owner: ${asked.answered.join(", ") || "nothing"} answered${asked.unanswered.length > 0 ? `, ${asked.unanswered.join(", ")} not` : ""}`);
    }
  }
  await touchRun(ctx.host.kv, run);
  await markBuildStarted(ctx.host.kv);
  let claim: PlatformClaim | null = null;
  // A platform's read is cut to a maintenance-sized slice and resumes from its cursor: a call that
  // read for minutes would hold a seat that long (`intake/lease.ts`). A conversion that cannot be cut
  // holds its seat, its platform claim and the run for as long as it needs.
  const keepAlive = async (forMs: number): Promise<void> => {
    await ctx.keepAlive?.(forMs);
    await claim?.renew(forMs).catch(() => undefined);
    await touchRun(ctx.host.kv, run, forMs).catch(() => undefined);
  };
  const tools = catalogueTools(ctx.host, Math.min(MAINTAIN_JOB_BUDGET_MS, budgetMs), { callBudgetMs: budgetMs, keepAlive });
  const done = new Set(token.done);
  const sources = ingestable(leftOutPlatforms(await readSettings(ctx.host)));
  const indexed = new Set(token.indexed ?? []);
  // "Done", not "ready": a Build of a finished catalogue counts from nothing again, and a platform that
  // failed is done for this run too.
  const sofar = (platforms: number): string => `${platforms} of ${count(sources.length)} done.`;
  const adding = token.adding ?? {};
  const continuation = (): BuildToken => ({ done: [...done], run, indexed: [...indexed], adding });
  // Bounded (ADR-0027): small batches of existing items can take minutes for a large platform on a busy
  // store, and a call holds a seat. What is left resumes from its saved hashes.
  const publishSlice = async (slug: string) =>
    await tools.publisher.publish(slug, {
      deadlineAt: Math.min(callStartedAt + budgetMs - BUILD_PUBLISH_RESERVE_MS, Date.now() + BUILD_PUBLISH_MS),
    });

  // **A platform's first publish is finished before another is imported.** No device shows it until then
  // (`IndexCatalogue.isLost`), and the Build takes the popular ones first: moving on left PlayStation, the
  // fifth, for maintenance, which finished it 33 minutes in (measured on a clean install, 2026-12-27).
  const waitingToAdd: string[] = [];
  const unlisted = await firstPublishDue(tools, sources.map((source) => source.slug), run);
  for (const slug of unlisted) {
    if ((adding[slug] ?? 0) >= FIRST_PUBLISH_CALLS) continue;
    const outcome = await withPlatformClaim(ctx.host.kv, slug, BUILD_HOLDER, async () => {
      adding[slug] = (adding[slug] ?? 0) + 1;
      try {
        return describePublish(await publishSlice(slug));
      } catch (caught) {
        adding[slug] = FIRST_PUBLISH_CALLS;
        return `publish failed: ${caught instanceof Error ? caught.message : String(caught)}`;
      }
    });
    if (outcome === "claimed") {
      // Maintenance is writing it now.
      waitingToAdd.push(slug);
      continue;
    }
    console.log(`[build] ${slug} added: ${outcome}`);
    const imported = await tools.ingest.status();
    const counted = sources.filter((source) => done.has(source.slug) || doneInRun(imported.platforms[source.slug], run)).length;
    return json(200, { continueInMs: 0, continuation: continuation(), progress: `${sofar(counted)} Adding the games of ${labelOf(slug)}.` });
  }

  // **Every platform is listed before any set index is built** (ADR-0023, amended 2026-12-25). An index
  // takes minutes on a large platform (C64's, 14 of them), and every platform after it waited to be
  // listed at all. A play on a platform with no index yet builds what it needs of one while it is prepared.
  const pick = await nextRunPlatform(tools.ingest, ctx.host.kv, sources.map((source) => source.slug), run, BUILD_HOLDER, done);

  // **The source plugins' index of every listed platform, copied** (`source-index.ts`): a Build ends once the
  // source plugin has read its sets, as it ends once this plugin has read its own in the full package.
  if (LISTING && "finished" in pick && (await anySourcePlugin(ctx.host))) {
    const imported = (await tools.ingest.status()).platforms;
    const listed = sources.map((source) => source.slug).filter((slug) => imported[slug]?.state === "ingested");
    const wanting = await askedFirst(ctx.host, listed.filter((slug) => !indexed.has(slug)));
    if (wanting.length > 0) {
      const until = Date.now() + 25_000;
      const { reading, left } = await mirrorEach(ctx.host, wanting, () => Date.now() < until, (note) => console.log(`[build] ${note}`));
      for (const slug of wanting.slice(0, wanting.length - left)) if ((await readShelf(ctx.host, slug))?.reading !== true) indexed.add(slug);
      if (left > 0 || reading > 0) {
        return json(200, { continueInMs: left > 0 ? 0 : 10_000, continuation: continuation(), progress: `${sofar(listed.length)} Finding copies: ${indexed.size} of ${listed.length} platforms.` });
      }
    }
  }

  const due = LISTING || "claim" in pick ? null : await indexDueInRun(ctx, tools.ingest, sources.map((source) => source.slug), run, indexed, waitingToAdd);
  if (due !== null && due.slug !== null) {
    // One slice per call, resumed from the build's record, so a hundred-set platform is several calls and
    // a play waits behind at most one of them for a seat. Also while maintenance imports the last platforms.
    const slug = due.slug;
    const outcome = await withPlatformClaim(ctx.host.kv, indexClaim(slug), BUILD_HOLDER, async (indexClaimHeld) => {
      claim = indexClaimHeld;
      return await buildPlatformIndex(ctx, slug, { onSet: async () => await keepAlive(INDEX_SLICE_MS) });
    });
    claim = null;
    if (outcome !== "claimed") {
      if (outcome.state !== "partial" && outcome.state !== "found") indexed.add(slug);
      console.log(`[build] ${slug} index: ${outcome.summary}`);
      return json(200, {
        continueInMs: 0,
        continuation: continuation(),
        progress: `${sofar(due.imported)} Finding copies for ${labelOf(slug)}.`,
      });
    }
    // Maintenance took this platform's sets first: ask again.
  }

  if ("waitingOn" in pick) {
    return json(200, {
      continueInMs: BUILD_WAIT_MS,
      continuation: continuation(),
      progress: `${sofar(pick.done)} Importing ${names(pick.waitingOn)}.`,
    });
  }

  if ("finished" in pick && due?.slug == null && waitingToAdd.length > 0) {
    return json(200, {
      continueInMs: BUILD_WAIT_MS,
      continuation: continuation(),
      progress: `${sofar(pick.done)} Adding the games of ${names(waitingToAdd)}.`,
    });
  }

  if ("finished" in pick && due !== null && (due.waiting.length > 0 || due.slug !== null)) {
    // Imported, but an index is still being read — by maintenance, under its claim. The Build is not
    // finished until every platform it imported can be played without building one.
    return json(200, {
      continueInMs: BUILD_WAIT_MS,
      continuation: continuation(),
      progress: `${sofar(pick.done)} Finding copies for ${names([...due.waiting, ...(due.slug === null ? [] : [due.slug])])}.`,
    });
  }

  if ("finished" in pick) {
    // Every platform is done: maintenance stops taking this Build's work, and the shared index record
    // is checked once more against each platform's own, in case two platforms finished together.
    await endRun(ctx.host.kv, run);
    await tools.store.reconcile(PINNED_PLATFORMS.map((platform) => platform.slug));
    const platforms = (await tools.ingest.status()).platforms;
    const failed = sources.map((source) => source.slug).filter((slug) => platforms[slug]?.state === "failed");
    // Left to maintenance after a refusal: imported, and on no device yet.
    const left = unlisted.length === 0 ? "" : ` ${names(unlisted)} ${unlisted.length === 1 ? "is" : "are"} still being added, and ${unlisted.length === 1 ? "follows" : "follow"} by ${unlisted.length === 1 ? "itself" : "themselves"}.`;
    const ready = pick.done - failed.length - unlisted.length;
    return json(200, {
      done: true,
      progress:
        failed.length === 0 && unlisted.length === 0
          ? `All ${count(pick.done)} ${pick.done === 1 ? "is" : "are"} ready.`
          : `${ready} of ${count(sources.length)} are ready.${left}${failed.length === 0 ? "" : ` ${names(failed)} could not be imported; the Game catalogue page says why.`}`,
    });
  }

  claim = pick.claim;
  const slug = claim.slug;
  let outcome: Awaited<ReturnType<typeof importAndPublish>>;
  let cut = false;
  try {
    outcome = await importAndPublish(tools.ingest, async (target) => {
      // **Adopted as maintenance adopts its own imports**, once the import is done and before the
      // publish: the source's fingerprint, and checked now. Without it the first freshness check finds
      // no fingerprint, reads that as "changed", and re-imports and republishes every platform this
      // Build just imported. A publish cut short or that throws is maintenance phase 1's to finish
      // (the import's `builtAt` is not the published one), not a reason to import again.
      const source = sources.find((entry) => entry.slug === target);
      if (source !== undefined) await adoptSource(ctx.host.kv, tools.refresher, await checkedSource(tools.store, source, prebuiltBase(INGEST_FORMAT)), null, Date.now());
      const result = await publishSlice(target);
      cut = result.partial;
      return describePublish(result);
    }, slug);
  } finally {
    await claim.release().catch(() => undefined);
  }
  const { step, published } = outcome;

  console.log(`[build] ${slug} ${step.state}: ${step.detail ?? ""} (${published})`);
  if (step.state === "partial") {
    // **Not in `done`.** The read resumes from its cursor on the next call — this job's or
    // maintenance's, whichever claims it first; the cursor is in KV, so either continues it.
    return json(200, {
      continueInMs: 0,
      continuation: continuation(),
      progress: `${sofar(pick.done)} Importing ${labelOf(slug)}.`,
    });
  }

  done.add(slug);
  return json(200, {
    continueInMs: 0,
    continuation: continuation(),
    progress: `${sofar(pick.done + 1)} ${labelOf(slug)} ${step.state !== "ingested" ? "could not be imported" : published.startsWith("publish failed") ? "is imported, and adding it to the library is tried again by itself" : cut ? "is imported, and its games are being added" : "is ready"}.`,
  });
}
