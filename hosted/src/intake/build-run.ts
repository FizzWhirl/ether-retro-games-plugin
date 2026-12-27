// A Build's platforms, shared by every job that can work on them (ADR-0022).
//
// **Why two jobs, not two calls of one.** Ether drives a job as one chain of calls, one at a time,
// keyed by its route (`startResolverJob`, `action_jobs.go`): the Build job can never have two calls in
// flight. A job's reply cannot start another job either; only an owner's action, a schedule or a
// pending resolve can. What can run beside the Build is the one other owner or scheduled job Ether
// allows (`ActionJobConcurrency` is 2): the maintenance job the schedule starts every 15 minutes. So
// while a Build is running it records itself here, and maintenance takes the Build's platforms too.
//
// **No platform is imported twice at once.** Before importing or publishing a platform a job claims
// it. KV has no compare-and-swap, so a claim is a key per job (`claim:v1:platform:<slug>:<job>`) that
// nobody else writes, followed by a listing: a job that finds anyone else's live claim on the same
// platform deletes its own and moves on. Of two jobs that both write, the later write's listing sees
// the earlier claim, so they can both back off but never both proceed.

import type { KvService } from "../host.ts";
import type { Ingest, IngestStep, PlatformProgress } from "../sources/ingest.ts";

export const PLATFORM_CLAIM_PREFIX = "claim:v1:platform:";
export const BUILD_RUN_KEY = "build:v1:run";

/** The claim holders: one per job that imports platforms. */
export const BUILD_HOLDER = "build";
export const MAINTAIN_HOLDER = "maintain";

/**
 * How long a claim stands without renewal. Longer than any slice; a conversion that runs longer renews
 * it first, as it renews its lease seat (`Context.keepAlive`).
 */
export const PLATFORM_CLAIM_TTL_MS = 10 * 60_000;

/**
 * How long a Build counts as running after its last call. Each Build call refreshes it, including one
 * that is waiting for a seat. Short, because maintenance keeps working on a Build's platforms only
 * while the Build is: an owner who cancels the Build stops maintenance helping within this long.
 */
export const BUILD_RUN_ALIVE_MS = 5 * 60_000;

interface ClaimRecord {
  holder: string;
  token: string;
  until: number;
}

function readClaim(raw: string | null): ClaimRecord | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ClaimRecord>;
    if (typeof parsed.holder !== "string" || typeof parsed.token !== "string" || typeof parsed.until !== "number") return null;
    return { holder: parsed.holder, token: parsed.token, until: parsed.until };
  } catch {
    return null;
  }
}

/**
 * The claim name for building `slug`'s set index (ADR-0023), apart from the claim on importing it,
 * so maintenance can import one platform while the Build indexes another — or the same one, once it
 * is imported. No colon, which separates the name from the holder in a claim key.
 */
export function indexClaim(slug: string): string {
  return `${slug}#index`;
}

function claimKey(slug: string, holder: string): string {
  return `${PLATFORM_CLAIM_PREFIX}${slug}:${holder}`;
}

/** Live claims on one platform, other than `holder`'s own. */
async function othersOn(kv: KvService, slug: string, holder: string, now: number): Promise<ClaimRecord[]> {
  const out: ClaimRecord[] = [];
  for (const key of await kv.list(`${PLATFORM_CLAIM_PREFIX}${slug}:`)) {
    if (key === claimKey(slug, holder)) continue;
    const claim = readClaim(await kv.get(key));
    if (claim !== null && claim.until > now) out.push(claim);
  }
  return out;
}

export interface PlatformClaim {
  slug: string;
  release: () => Promise<void>;
  renew: (forMs?: number) => Promise<void>;
}

/**
 * Claim `slug` for `holder`, or `null` when another job has it.
 *
 * A holder may take its own claim again: a job's next call after one that was killed.
 */
export async function claimPlatform(
  kv: KvService,
  slug: string,
  holder: string,
  options: { ttlMs?: number; now?: () => number } = {},
): Promise<PlatformClaim | null> {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? PLATFORM_CLAIM_TTL_MS;
  if ((await othersOn(kv, slug, holder, now())).length > 0) return null;
  const key = claimKey(slug, holder);
  const mine: ClaimRecord = { holder, token: `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, until: now() + ttlMs };
  await kv.put(key, JSON.stringify(mine));
  // The listing after the write is what makes this exclusive (see the head of this file).
  if ((await othersOn(kv, slug, holder, now())).length > 0) {
    const held = readClaim(await kv.get(key));
    if (held !== null && held.token === mine.token) await kv.delete(key);
    return null;
  }
  return {
    slug,
    release: async () => {
      const held = readClaim(await kv.get(key));
      if (held !== null && held.token === mine.token) await kv.delete(key);
    },
    renew: async (forMs?: number) => {
      const held = readClaim(await kv.get(key));
      if (held === null || held.token !== mine.token) return;
      await kv.put(key, JSON.stringify({ ...mine, until: now() + Math.max(ttlMs, forMs ?? 0) } satisfies ClaimRecord));
    },
  };
}

/** Which job holds each claimed platform, live claims only. */
export async function claimedPlatforms(kv: KvService, now: number = Date.now()): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const key of await kv.list(PLATFORM_CLAIM_PREFIX)) {
    const rest = key.slice(PLATFORM_CLAIM_PREFIX.length);
    const colon = rest.indexOf(":");
    if (colon <= 0) continue;
    const claim = readClaim(await kv.get(key));
    if (claim === null) continue;
    if (claim.until > now) out.set(rest.slice(0, colon), claim.holder);
    // Long dead: swept, so a killed call's claims do not accumulate.
    else if (now - claim.until > PLATFORM_CLAIM_TTL_MS) await kv.delete(key);
  }
  return out;
}

/**
 * Run `work` holding the claim on `slug`, or answer `"claimed"` without running it.
 *
 * `work` is handed the claim while it is held, so a long step can renew it.
 */
export async function withPlatformClaim<T>(
  kv: KvService,
  slug: string,
  holder: string,
  work: (claim: PlatformClaim) => Promise<T>,
): Promise<T | "claimed"> {
  let claim: PlatformClaim | null;
  try {
    claim = await claimPlatform(kv, slug, holder);
  } catch {
    // Advisory, like the lease: a KV fault here runs the work as it ran before claims existed.
    return await work({ slug, release: async () => undefined, renew: async () => undefined });
  }
  if (claim === null) return "claimed";
  try {
    return await work(claim);
  } finally {
    await claim.release().catch(() => undefined);
  }
}

/** What a running Build records for the other jobs. */
export interface BuildRun {
  /** When the Build began: a platform imported since then is done for this Build. */
  startedAt: number;
  /** After this the Build counts as gone (cancelled, or its runtime closed). */
  aliveUntil: number;
}

/**
 * **The catalogue is built only once the owner has said to** (owner, 2026-12-14): an install lists
 * nothing until its owner has chosen the platforms and what else to include, then pressed Build the
 * catalogue (in setup or on the plugin's page). Set by the first Build call, never cleared.
 */
export const BUILD_STARTED_KEY = "build:v1:started";

/** Whether the owner has started a build, ever, so maintenance may build and keep the catalogue. */
export async function buildStarted(kv: KvService): Promise<boolean> {
  return (await kv.get(BUILD_STARTED_KEY)) != null;
}

/** Records that the owner has started a build (the Build job's first call). */
export async function markBuildStarted(kv: KvService, now: number = Date.now()): Promise<void> {
  if (!(await buildStarted(kv))) await kv.put(BUILD_STARTED_KEY, String(now));
}

/** Record or refresh the Build that began at `startedAt`; `forMs` covers a long step about to start. */
export async function touchRun(kv: KvService, startedAt: number, forMs = 0, now: number = Date.now()): Promise<void> {
  await kv.put(BUILD_RUN_KEY, JSON.stringify({ startedAt, aliveUntil: now + Math.max(BUILD_RUN_ALIVE_MS, forMs) } satisfies BuildRun));
}

/** The Build that is running, if one is. */
export async function activeRun(kv: KvService, now: number = Date.now()): Promise<BuildRun | null> {
  const raw = await kv.get(BUILD_RUN_KEY);
  if (raw === null) return null;
  try {
    const run = JSON.parse(raw) as Partial<BuildRun>;
    if (typeof run.startedAt !== "number" || typeof run.aliveUntil !== "number") return null;
    return run.aliveUntil > now ? { startedAt: run.startedAt, aliveUntil: run.aliveUntil } : null;
  } catch {
    return null;
  }
}

/** The Build that began at `startedAt` has no platforms left: other jobs stop taking its work. */
export async function endRun(kv: KvService, startedAt: number): Promise<void> {
  const raw = await kv.get(BUILD_RUN_KEY);
  if (raw === null) return;
  try {
    if ((JSON.parse(raw) as Partial<BuildRun>).startedAt !== startedAt) return;
  } catch {
    // Unreadable: drop it.
  }
  await kv.delete(BUILD_RUN_KEY);
}

/** Whether a platform's progress says it was imported (or failed for good) since `startedAt`. */
export function doneInRun(progress: PlatformProgress | undefined, startedAt: number): boolean {
  if (progress === undefined || progress.state === "pending" || progress.state === "partial") return false;
  const at = progress.at === undefined ? Number.NaN : Date.parse(progress.at);
  return Number.isFinite(at) && at >= startedAt;
}

export type RunPick =
  | { claim: PlatformClaim; done: number }
  | { waitingOn: string[]; done: number }
  | { finished: true; done: number };

/**
 * The next platform of a Build, claimed for `holder`.
 *
 * In the order given (`platform-order.ts`), skipping what is done in this run, what `skip` names, and what another job holds.
 * `waitingOn` when only claimed platforms are left, `finished` when none are.
 */
export async function nextRunPlatform(
  ingest: Ingest,
  kv: KvService,
  slugs: readonly string[],
  startedAt: number,
  holder: string,
  skip: ReadonlySet<string> = new Set(),
): Promise<RunPick> {
  const status = await ingest.status();
  const claims = await claimedPlatforms(kv);
  const waitingOn: string[] = [];
  let done = 0;
  let candidate: PlatformClaim | null = null;
  for (const slug of slugs) {
    if (skip.has(slug) || doneInRun(status.platforms[slug], startedAt)) {
      done += 1;
      continue;
    }
    if (candidate !== null) continue;
    const by = claims.get(slug);
    if (by !== undefined && by !== holder) {
      waitingOn.push(slug);
      continue;
    }
    // The shared record may lag one import behind; the platform's own record is the truth.
    if (doneInRun(await ingest.platformProgress(slug), startedAt)) {
      done += 1;
      continue;
    }
    candidate = await claimPlatform(kv, slug, holder);
    if (candidate === null) waitingOn.push(slug);
  }
  if (candidate !== null) return { claim: candidate, done };
  if (waitingOn.length > 0) return { waitingOn, done };
  return { finished: true, done };
}

/** One platform of a Build: import it, and publish it when the import finished. */
export async function importAndPublish(
  ingest: Ingest,
  publish: (slug: string) => Promise<string>,
  slug: string,
): Promise<{ step: IngestStep; published: string }> {
  const step = await ingest.platform(slug);
  // Publish only what ingested cleanly; a failed platform keeps its previous items rather than being
  // emptied by a transient download error. A partial dump publishes nothing until it is whole.
  if (step.state !== "ingested") return { step, published: "not published" };
  try {
    return { step, published: await publish(slug) };
  } catch (caught) {
    return { step, published: `publish failed: ${caught instanceof Error ? caught.message : String(caught)}` };
  }
}
