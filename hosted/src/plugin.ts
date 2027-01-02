// The entry point Ether calls: configuration, and one route table.
//
// A hosted plugin is a module whose `handle(request)` returns `{status, headers, body}`; `entry.ts`
// assigns it to the global Ether probes for. Each route family lives in `routes/`:
//
//   routes/romm.ts      RomM's `/api/…` surface, reached through Ether's frontend-adapter proxy
//   routes/kinds.ts     `/ether/v1/kinds/…/resolve` and the job a pending resolve names
//   routes/jobs.ts      the background jobs: the scheduled heartbeat, the build, the set index,
//                       descriptions
//   routes/owner.ts     settings validation, the Test button, setup steps, the page and its actions
//   routes/envelope.ts  request parsing and response shaping, which every route passes through
//
// Request shape: `{method, path, query?, headers?, body?}`. A path arrives either as
// `/ether/v1/frontend/romm/api/roms` (Ether calling the module directly) or `/api/roms` (already
// stripped); `splitPath` accepts both.

import { leftOutPlatforms, readSettings } from "./settings.ts";
import { accountConfigured, bindCall } from "./sources/archive-account.ts";
import { HostServiceMissing, etherHost, hasEtherHost, spinWait, withWriteRetry, type Host } from "./host.ts";
import { CatalogueUnavailable, type Catalogue } from "./catalogue.ts";
import { noteWanted } from "./intake/wanted.ts";
import { NoViewer, Viewer } from "./intake/viewer.ts";

/**
 * When a client is told to ask again about a platform whose index is being rebuilt: one
 * maintenance tick, which re-imports every lost platform its budget reaches (ADR-0028).
 */
const CATALOGUE_RETRY_SECONDS = 900;
import { error, json, pluginError, type Response } from "./http.ts";
import { IndexStore } from "./sources/store.ts";
import { recentStep, surveyStep } from "./intake/indexer-survey.ts";
import { IndexCatalogue, rememberedRecords } from "./index-catalogue.ts";
import { publishKey, publishRevKey } from "./intake/publish.ts";
import { Visibility } from "./visibility.ts";
import { deadlineMsFor, isViewerPath } from "./intake/budget.ts";
import type { Context } from "./romm/routes.ts";
import { isStagedUpload, readUpload, type ReadUpload } from "./intake/durable.ts";
import { utf8Decode } from "./sources/bytes.ts";
import {
  ADAPTER_KEY,
  PATH_PREFIX,
  forEther,
  headerMap,
  mergeQuery,
  requestBody,
  splitPath,
  withoutBodyWhenBlob,
  type MaybePromise,
  type RawRequest,
} from "./routes/envelope.ts";
import { BUILD_JOB, buildStep, indexStep, maintainJob, scheduleMaintain, withJobLimits } from "./routes/jobs.ts";
import { PRIORITY, acquireLease, clearLease } from "./intake/lease.ts";
import { BUILD_RUN_KEY, touchRun } from "./intake/build-run.ts";
import { prepareItemStep, resolveKindsItem, type ProviderToggleSettings } from "./routes/kinds.ts";
import {
  ACTIONS,
  actionRoute,
  catalogueView,
  configureRoute,
  essentialPlatformOptions,
  indexerSkipOptions,
  platformOptionsRoute,
  setupAccountTest,
  setupCatalogueAction,
  setupExtrasTest,
  setupGameTest,
  setupIgdbTest,
  setupRetroAchievementsTest,
  setupSourcesTest,
  // @marketplace setupSourcePluginTest,
  setupTest,
  testRoute,
} from "./routes/owner.ts";
import { rommRoute } from "./routes/romm.ts";
import { setCacheWriteGuard } from "./sources/blob.ts";
// @marketplace import { membersRoute } from "./editions/members-library.ts";
import { keepVerifiedGuard, keptRefs } from "./intake/keep.ts";
import { setKeptRefs } from "./sources/discard.ts";
import { noteRuntimeOpened } from "./sources/debrid-offers.ts";


// The public surface tests, the dev server and `entry.ts` use. Each lives with the route family it
// belongs to; this file keeps configuration and dispatch.
export { ACTIONS, ADAPTER_KEY, PATH_PREFIX, splitPath, withoutBodyWhenBlob };
export type { MaybePromise, ProviderToggleSettings, RawRequest };

/** How the catalogue and host are supplied; the defaults suit both runtimes. */
// **Every large cache write first refreshes the verified ROMs** (`intake/keep.ts`), because Ether
// evicts least-recently-opened first and a plugin cannot delete: without this, each download is
// newer than every ROM and the sweep takes the ROMs before the temporaries.
setCacheWriteGuard(keepVerifiedGuard);
// **Large temporaries are deleted once used** (`cache.delete`, ether#631; `sources/discard.ts`, ADR-0030), and only when no record the plugin keeps names the same
// bytes: this is what says which refs those are. The guard above stays as the safety net.
setKeptRefs(keptRefs);

export interface PluginOptions {
  catalogue?: Catalogue;
  host?: Host;
}

let catalogueOverride: Catalogue | undefined;
let hostOverride: Host | undefined;

/** Test and dev-server entry: inject what the Ether runtime would provide. */
export function configure(options: PluginOptions): void {
  catalogueOverride = options.catalogue;
  hostOverride = options.host;
}

export function catalogueInUse(host: Host = hostInUse(), visibility: Visibility | null = null): Catalogue {
  if (catalogueOverride) return catalogueOverride;
  // **The real catalogue, never a fixture.** This once returned four demo games unconditionally, so
  // the mounted RomM adapter answered `total: 4` while the index held tens of thousands; every
  // browse check passed against fake data and every download failed. The fixtures now live in
  // `src/testing/` and never ship, and a host with no KV is an error rather than a demo.
  //
  // **The catalogue is told what the library holds.** Publishing is where 1G1R is applied, and the
  // index keeps every record so a hidden variant stays resolvable by id; a browse that ignored the
  // published set answered with the whole index — measured live, `/api/roms` said 37,898 while the
  // library held 37,601 with 1G1R on. See `IndexCatalogue`'s constructor.
  if (!host.kv) {
    throw new HostServiceMissing("kv", "Ether's hosted runtime", "the catalogue index lives in the plugin's KV store");
  }
  //
  // **And the viewer's Rules, when Ether can be asked** (ADR-0025): the catalogue takes their games
  // out of the published set, so every route that reads it agrees with the console. Without an
  // archive.org account, so do the games only En-ROMs supplies (ADR-0091).
  return new IndexCatalogue(
    new IndexStore(host.kv, host),
    rememberedRecords(host.kv, publishKey, publishRevKey),
    visibility,
    async () => leftOutPlatforms(await readSettings(host)),
    async () => await accountConfigured(host),
  );
}

function hostInUse(): Host {
  if (hostOverride) return hostOverride;
  if (hasEtherHost()) return etherHost();
  // Deliberately not a test double. This used to fall back to `MemoryHost`, which kept a
  // misconfigured dev run working — and dragged `node:crypto` and `node:zlib` into the
  // shipped bundle, because `plugin.ts` is the entry point Ether loads. The build refuses a
  // bundle containing Node built-ins, which is how that was found. A wrong host should be a
  // loud error in the one place it can happen, and `dev-server.ts` passes its own host
  // explicitly so nothing depends on a silent fallback.
  throw new Error(
    "no host: the plugin is not running inside Ether. A test or the dev server must call " +
      "configure({host}) first.",
  );
}

/** The Ether route for a request; RomM's routes are tried first, in `routes/romm.ts`. */
async function etherRoute(ctx: Context, route: string, method: string, rawBody: unknown): Promise<Response | undefined> {
  if (route === "/ether/health") return json(200, { status: "ok", reason: "" });

  // What Retro Games Sources asks for.
  // @marketplace const members = await membersRoute(ctx.host, route, ctx.body);
  // @marketplace if (members !== null) return members;

  // The console's Test button. A missing route answered "Something went wrong" (`Manager.Test`
  // treats a non-2xx as an error), and an operator read that as the plugin being broken.
  if (route === "/ether/test") return await testRoute(ctx);

  // Proposed settings, answered `{errors: {}}` when acceptable. The install check treats a 404 here
  // as a failure, so this route must exist even though validation is light.
  if (route === "/ether/configure" && (method === "POST" || method === "GET")) {
    // A new runtime: whatever held a seat was cancelled with the old one, and so was a running Build,
    // which maintenance must stop helping. A Build still running (a settings save also lands here)
    // records its run again on its next call, from its continuation.
    if (method === "POST") {
      await clearLease(ctx.host.kv).catch(() => undefined);
      await Promise.resolve(ctx.host.kv.delete(BUILD_RUN_KEY)).catch(() => undefined);
      // Ether forgot every source it held for the plugin (`sources/debrid-offers.ts`).
      await noteRuntimeOpened(ctx.host).catch(() => undefined);
    }
    return configureRoute(ctx.body);
  }

  // The choices a settings field offers when they are not fixed (`settings.schema.json`).
  if (route === "/ether/options/indexerSkip" && method === "GET") return await indexerSkipOptions(ctx);
  if (route === "/ether/options/platformsLeftOut" && method === "GET") return platformOptionsRoute();
  if (route === "/ether/options/aiCollectionsEssentialPlatforms" && method === "GET") return await essentialPlatformOptions(ctx);

  // The guided setup's steps (`intake/guided-setup.ts`). Each only **reads**: `Manager.TestSetupStep`
  // caps a step at 20 s, and a real install killed every attempt to do build work inside one. The
  // catalogue step's action starts the Build job instead.
  if (route === "/ether/v1/setup/catalogue/test") return await setupTest(ctx);
  if (route === "/ether/action/setup-catalogue" && method === "POST") return setupCatalogueAction();
  if (route === "/ether/v1/setup/sources/test") return await setupSourcesTest(ctx);
  // @marketplace if (route === "/ether/v1/setup/sourcePlugin/test") return await setupSourcePluginTest(ctx);
  if (route === "/ether/v1/setup/account/test") return await setupAccountTest(ctx);
  if (route === "/ether/v1/setup/extras/test") return await setupExtrasTest(ctx);
  if (route === "/ether/v1/setup/game/test") return await setupGameTest(ctx);
  // The IGDB card's Test connection, declared as the integration's `testRoute`.
  if (route === "/ether/v1/setup/igdb-test") return await setupIgdbTest(ctx);
  if (route === "/ether/v1/setup/retroachievements-test") return await setupRetroAchievementsTest(ctx);

  // The schedule (every 15 min). It only starts the maintenance job: since v0.3.15 a scheduled
  // `{job}` reply runs as a background job, off the scheduler's pass (ether#589).
  if (route === "/ether/schedule/maintain") return scheduleMaintain();

  // Background jobs. Every `/ether/job/…` call gets the plugin's **granted** deadline (the owner's, 12 h by default),
  // not a viewer budget; each step still bounds itself so progress is visible and a cancel takes
  // effect between calls. Every reply passes `withJobLimits`, because Ether fails a whole job whose
  // progress line is over 1,024 bytes.
  if (route.startsWith("/ether/job/")) {
    const reply = await leasedJob(ctx, route);
    return reply === undefined ? undefined : withJobLimits(reply);
  }

  // Playback. Resolve answers an ordered list of sources, or "pending" with the job above.
  if (/^\/ether\/v1\/kinds\/[^/]+\/resolve$/.test(route) && method === "POST") {
    return await resolveKindsItem(ctx, rawBody);
  }

  // The owner's page and its actions. An action answering `{job: …}` is what makes Ether drive the
  // work as a continuation job with progress and a cancel button.
  if (route === "/ether/view/catalogue" && method === "GET") return await catalogueView(ctx);
  if (route.startsWith("/ether/action/") && method === "POST") return actionRoute(route);

  return undefined;
}

/**
 * How long each job may hold the long-work lease before it counts as abandoned. A maintenance or
 * build slice is short; the rest are single long units (a download and its index).
 */
const LEASE_TTL_MS: Record<string, number> = {
  "/ether/job/maintain": 6 * 60_000,
  "/ether/job/build-catalogue": 20 * 60_000,
  "/ether/job/index-collections": 10 * 60_000,
  "/ether/job/indexer-survey": 2 * 60_000, // one search and two listings a call
  "/ether/job/indexer-recent": 2 * 60_000,
  // One file per call, so usually seconds; a large disc image can take longer, and then another job
  // may start beside it rather than wait.
  "/ether/job/prepare-item": 10 * 60_000,
};

/**
 * A job call, run only while it holds a seat (`intake/lease.ts`).
 *
 * Up to two owner or maintenance calls run at once, and a play's preparation may take the third of
 * Ether's three job slots, so it never waits behind them (ADR-0022). A call that finds no seat
 * answers at once — the same continuation, a retry delay, and a progress line naming what it waits
 * for — and Ether calls it again.
 */
async function leasedJob(ctx: Context, route: string): Promise<Response | undefined> {
  const ttl = LEASE_TTL_MS[route];
  if (ttl === undefined) return await jobRoute(ctx, route);
  let lease: Awaited<ReturnType<typeof acquireLease>>;
  try {
    lease = await acquireLease(ctx.host.kv, leaseHolder(route, ctx.body), ttl, {
      priority: route === "/ether/job/prepare-item" ? PRIORITY.play : route === "/ether/job/maintain" ? PRIORITY.background : PRIORITY.owner,
    });
  } catch {
    // The lease is advisory. A KV fault here (a budget fault before the grant applies, say) runs
    // the job as it would have run without one, so the route's own handling of that fault applies.
    return await jobRoute(ctx, route);
  }
  if (!lease.ok) {
    const continuation = (safeParse(ctx.body) as { continuation?: unknown } | null)?.continuation;
    // A Build waiting for a seat is still running: keep its run alive, or maintenance would stop
    // helping with it exactly when a play has the Build waiting.
    const run = (continuation as { run?: unknown } | undefined)?.run;
    if (route === BUILD_JOB && typeof run === "number") await touchRun(ctx.host.kv, run).catch(() => undefined);
    return json(200, {
      continueInMs: lease.retryInMs,
      continuation: continuation ?? {},
      progress: "Waiting for another task to finish.",
    });
  }
  try {
    const renew = lease.renew;
    // Set on this request's own context, not a spread copy: a copy would read every getter on it,
    // `viewer` included, which refuses a request with none.
    ctx.keepAlive = (forMs?: number) => renew(forMs).catch(() => undefined);
    return await jobRoute(ctx, route);
  } finally {
    // A failed release only leaves the lease to expire; it must not replace the job's own answer.
    await lease.release().catch(() => undefined);
  }
}

/** Who holds the lease: the job, and for a play's preparation the item, so two plays never share one. */
function leaseHolder(route: string, body: string): string {
  if (route !== "/ether/job/prepare-item") return route;
  const item = (safeParse(body) as { item?: { id?: unknown; title?: unknown } } | null)?.item;
  const name = typeof item?.id === "string" ? item.id : typeof item?.title === "string" ? item.title : "";
  return `${route}:${name}`;
}

function safeParse(body: string): unknown {
  if (!body) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** The background job a `/ether/job/…` route names. */
async function jobRoute(ctx: Context, route: string): Promise<Response | undefined> {
  if (route === "/ether/job/maintain") return await maintainJob(ctx); // started by the schedule
  if (route === "/ether/job/build-catalogue") return await buildStep(ctx); // the owner's Build
  if (route === "/ether/job/index-collections") return await indexStep(ctx); // set index, per platform
  if (route === "/ether/job/indexer-recent") {
    const step = await recentStep(ctx.host);
    return json(200, step.done ? step : { ...step, continueInMs: 0, continuation: { recent: true } });
  }
  if (route === "/ether/job/indexer-survey") {
    // What the owner's indexers hold for later platforms (ADR-0044): measured, never offered.
    const store = new IndexStore(ctx.host.kv, ctx.host);
    const step = await surveyStep(ctx.host, ctx.catalogue, (slug) => store.searchTitles(slug));
    // Ether calls a job again only for a `continuation` (`action_jobs.go`); the state is in KV.
    return json(200, step.done ? step : { ...step, continueInMs: 0, continuation: { survey: true } });
  }
  // The job a pending resolve names. Ether calls it with the **original resolve request** as its
  // payload (`startResolverJob`, `action_jobs.go`), so it reads the item — and the part — from there.
  if (route === "/ether/job/prepare-item") return await prepareItemStep(ctx);
  return undefined;
}

/** Dispatch one request through the route table, with the envelope its caller expects. */
export async function dispatch(request: RawRequest): Promise<Response> {
  const method = (request.method ?? "GET").toUpperCase();
  const { route, query, viaAdapter } = splitPath(request.path ?? "/");
  const headers = headerMap(request.headers);
  // Ether's envelope only for Ether's own calls: a client that came through the adapter speaks RomM,
  // whatever path it named.
  const forEtherItself = !viaAdapter && route.startsWith("/ether/");
  // **Every write this call makes goes through one retry for Ether's `database is locked`**
  // (ADR-0027), bounded by this call's deadline and never on a viewer path.
  const deadlineAt = Date.now() + deadlineMsFor(route, headers);
  const viewer = isViewerPath(route);
  const host = withWriteRetry(hostInUse(), { deadlineAt, retry: !viewer });
  // **The Internet Archive sign-in is sized to this call** (`signInTimeoutMs`): a job's may take
  // seconds and be retried after a pause; a viewer call's stays short and never waits.
  bindCall(host, { deadlineAt, viewer, pause: spinWait });
  // The catalogue is built on first use, inside the `try` below, so a host that cannot provide one
  // fails the routes that need it with a 503 envelope — and `/ether/health` still answers.
  let catalogue: Catalogue | undefined;
  /** This request's Rules check, when its catalogue was built, so finished passes can be shared after. */
  let visibility: Visibility | null = null;
  let visibilityDeadlineAt = 0;
  const body = requestBody(request, headers);
  // **A staged upload is read in before routing** (Ether v0.3.23, `uploadPaths`): multipart files stay
  // staged with Ether's digests (ether#870) for the store to promote, and a small non-multipart body
  // (JSON) is read so the routes see the text they always did.
  let staged: ReadUpload | null = null;
  if (isStagedUpload(request.upload)) {
    try {
      staged = await readUpload(host, request.upload);
    } catch (caught) {
      return forEther(route, error(503, `the upload Ether staged could not be read: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 120)}`));
    }
  }
  const stagedBody = staged !== null && "body" in staged ? staged : null;
  const stagedBytes = stagedBody?.bytes ?? (stagedBody !== null ? new Uint8Array(0) : null);
  let stagedText: string | undefined;
  // **The viewer is resolved once**, here; every route and store takes it from the context.
  const signedIn = Viewer.of(headers);
  const ctx: Context = {
    method,
    path: route,
    query: mergeQuery(request.query, query),
    headers,
    signedIn,
    get viewer(): Viewer {
      if (signedIn === null) throw new NoViewer(route);
      return signedIn;
    },
    get body(): string {
      if (stagedBytes !== null) return (stagedText ??= utf8Decode(stagedBytes));
      return body.text;
    },
    get bodyBytes(): Uint8Array {
      return stagedBytes ?? body.bytes;
    },
    ...(staged !== null && "parts" in staged ? { uploadParts: staged.parts } : {}),
    ...(stagedBody !== null ? { bodyStaged: stagedBody.body } : {}),
    ...(typeof (request.upload as { contentType?: unknown } | undefined)?.contentType === "string"
      ? { contentType: (request.upload as { contentType: string }).contentType }
      : body.contentType === undefined
        ? {}
        : { contentType: body.contentType }),
    host,
    get catalogue(): Catalogue {
      if (catalogue === undefined) {
        const deadlineMs = deadlineMsFor(route, ctx.headers);
        visibilityDeadlineAt = Date.now() + deadlineMs;
        visibility = Visibility.forRequest(host, ctx.headers, deadlineMs);
        catalogue = catalogueInUse(host, visibility);
      }
      return catalogue;
    },
  };

  try {
    // **Awaited, because `return promise` inside `try` does not catch the promise's rejection.**
    // Every async route once answered an unhandled rejection instead of an error response when it
    // threw — measured by making `kv.get` throw: `/api/roms` escaped `dispatch` entirely.
    //
    // **A request through the adapter never reaches Ether's routes.** The proxy relays any sub-path
    // with a viewer's headers, so without this a viewer could POST `…/romm/ether/configure` (dropping
    // the Build's lease) or start the catalogue build; deciding it here rather than per route keeps
    // every owner route added later out of a client's reach too.
    const response =
      (await rommRoute(ctx, route, method)) ??
      (viaAdapter ? undefined : await etherRoute(ctx, route, method, request.body)) ??
      // Two 404 shapes, chosen by which API the caller speaks. `/api/…` is RomM's `{"detail"}`;
      // `/ether/…` is Ether's own, and SPEC §5.1.2 requires `{"error":{"code","message"}}` — the
      // install check fails a `/ether/` probe answered in the RomM shape.
      (forEtherItself
        ? pluginError(404, "no_route", `no route for ${method} ${route}`)
        : error(404, `no route for ${method} ${route}`));
    // Passes this request finished, for the pool's other instances (`Visibility.share`).
    await (visibility as Visibility | null)?.share(visibilityDeadlineAt).catch(() => undefined);
    return forEther(route, withoutBodyWhenBlob(response));
  } catch (caught) {
    // **Error answers go through `forEther` too.** They are built with `json()` like any other, and
    // skipped it: measured live, the 503 for a platform being rebuilt reached clients as a quoted
    // JSON string (`"{\"detail\":…}"`), which Grout and Argosy cannot decode.
    return forEther(route, await errorResponse(forEtherItself, caught, host));
  }
}

async function errorResponse(forEtherItself: boolean, caught: unknown, host: Host): Promise<Response> {
  {
    // A route that keeps something for a viewer was asked with none (`Context.viewer`).
    if (caught instanceof NoViewer) {
      return forEtherItself ? pluginError(401, "no_viewer", caught.message) : error(401, caught.message);
    }
    if (caught instanceof HostServiceMissing) {
      // Same split as the 404: the envelope depends on who is asking.
      if (forEtherItself) {
        return pluginError(503, "host_service_missing", `${caught.message} [needs ${caught.requirement}]`);
      }
      return json(503, {
        detail: caught.message,
        service: caught.service,
        requirement: caught.requirement,
      });
    }
    if (caught instanceof CatalogueUnavailable) {
      // Someone wants these platforms now: maintenance restores them before the other lost ones.
      await noteWanted(host.kv, caught.slugs);
      // **503, not 404 or a short list** (ADR-0028): a platform's index was evicted and is being
      // imported again. Ether's adapter proxy relays the status and body but not a `Retry-After`
      // (`frontendadapter.forwardedResponseHeaders`), so the body says when, for a person reading it.
      if (forEtherItself) return pluginError(503, "catalogue_unavailable", caught.message);
      return json(503, { detail: caught.message, platforms: caught.slugs, retry_after_seconds: CATALOGUE_RETRY_SECONDS });
    }
    const detail = caught instanceof Error ? caught.message : String(caught);
    // 500 is deliberately rare: the only way here is a bug, and a client should be able to tell a
    // defect apart from "not in the library".
    //
    // **The envelope still depends on who is asking.** Ether's conformance checker
    // (`internal/plugins/kit/check.go`) requires `{"error":{"code","message"}}` on any `/ether/…`
    // response of 400 or above, and its complaint ("error response must use shape …") reads like a
    // malformed page document — which sent a whole afternoon into `viewspec.ValidatePlugin` when
    // the route had simply thrown.
    if (forEtherItself) {
      return pluginError(500, "internal_error", detail);
    }
    return error(500, detail);
  }
}

/** The Ether entry point. */
export function handle(request: RawRequest): MaybePromise<Response> {
  return dispatch(request);
}
