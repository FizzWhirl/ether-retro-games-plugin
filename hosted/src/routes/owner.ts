// The owner-facing routes: settings validation, the Test button, the setup steps, the catalogue
// page and its actions. Split out of `plugin.ts` (architecture review, step 4).

import { error, etherJson, pageResponse, type Response } from "../http.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "../sources/blob.ts";
import { Ingest } from "../sources/ingest.ts";
import { grouped } from "../numbers.ts";
import { PINNED_PLATFORMS } from "../sources/pinned.ts";
import { labelOf } from "../sources/platform-label.ts";
import { IndexStore } from "../sources/store.ts";
// @full-only
import { accountNote, accountRefused, accountState, verifyAccount } from "../sources/archive-account.ts";
// @end-full
import { testIgdb } from "../sources/igdb.ts";
import { testRetroAchievements } from "../sources/retroachievements.ts";
import { aiCollectionSettings, enabledSources, idleSources, leftOutPlatforms, readSettings, settingsErrors, type SettingsDocument } from "../settings.ts";
import { cataloguePage, emptyPage, pageTab, type PageData, type Phase } from "../page.ts";
import type { Context } from "../romm/routes.ts";
import { BUILD_TITLE, catalogueTools, ingestable } from "./jobs.ts";
import { activeRun, buildStarted } from "../intake/build-run.ts";
import { adviceRows, censusTotals, etherSources, healthRecords, platformRows, plural, problemRows, sourceRows, statusItems } from "../intake/health-view.ts";
import { SETUP_BUILD_JOB, catalogueStep, gameStep, indexerOptions, readProgress, sourcePluginStep, sourcesStep } from "../intake/guided-setup.ts";

/**
 * `POST /ether/configure` — validate proposed settings.
 *
 * Ether sends the settings the owner has typed and expects `{errors: {}}` when they are
 * acceptable, or a field-keyed message per problem. Validation is limited on purpose to what
 * this plugin can check cheaply and locally: a wrong type here would otherwise surface much
 * later as a provider that silently never loads.
 */
export function configureRoute(body: string): Response {
  let proposed: unknown;
  try {
    proposed = body === "" ? {} : JSON.parse(body);
  } catch {
    return etherJson({ errors: { "": "settings must be a JSON object" } });
  }
  if (typeof proposed !== "object" || proposed === null || Array.isArray(proposed)) {
    return etherJson({ errors: { "": "settings must be a JSON object" } });
  }
  // The flat keys `settings.schema.json` declares — the shape the settings page saves. This used to
  // validate an older nested shape (`sources`, `archiveOrg`, `bios`) that the page no longer sends,
  // so the fields an operator actually edits were never checked.
  const errors = settingsErrors(proposed as Record<string, unknown>);
  return etherJson({ errors });
}

/**
 * `POST /ether/test` — the console's Test button.
 *
 * Answers Ether's `{ok, message, details}` shape (`internal/plugins/install.go::TestResult`).
 *
 * **The answer is all in `message`**: the console draws nothing else (`PluginSetup.tsx`). `details` is
 * for whoever calls the route itself. `ok` is false only when no game can be downloaded at all; a
 * catalogue not built yet, a refused account and a platform that failed are said in the message.
 *
 * Until this existed the button answered "Something went wrong. Details are in the server log.",
 * because an unimplemented route is a 404 and `Manager.Test` turns a non-2xx into an error.
 */
export async function testRoute(ctx: Context): Promise<Response> {
  // **No network work here.** This route has no promoted deadline, so a real archive.org round trip
  // is what turned the Test button into a 500 — the same trap `maintainJob` documents. The account
  // is reported as last seen, and the setup step (`/ether/v1/setup/account/test`, which Ether gives
  // 20 s) is where sign-in is actually proved.
  const settings = await readSettings(ctx.host);
  const enabled = enabledSources(settings);
  const details = [enabled.length > 0 ? `Sources on: ${enabled.join(", ")}.` : "Every source is turned off."];
  // @full-only
  const note = accountNote();
  // @end-full
  // @marketplace const note = null;
  if (note !== null) details.push(note);
  const answer = (ok: boolean, message: string): Response => etherJson({ ok, message, details });

  // @full-only
  if (enabled.length === 0) return answer(false, "Every source is turned off, so no game can be downloaded. Turn one on under Sources.");
  // @end-full
  let standing: Standing;
  try {
    standing = await catalogueStanding(ctx, settings);
  } catch (caught) {
    details.push(caught instanceof Error ? caught.message : String(caught));
    return answer(false, "The catalogue could not be read. Try again in a minute.");
  }
  const { phase, failed, imported, kept, games } = standing;
  if (phase === "new") return answer(true, "Working. The catalogue is not built yet: press Build the catalogue on the Game catalogue page.");
  // @full-only
  if (await accountRefused(ctx.host)) return answer(true, "Working, but the Internet Archive refused your sign-in. Check the email and password.");
  // @end-full
  if (failed[0] !== undefined) return answer(true, `Working, but ${labelOf(failed[0])} could not be imported. The Game catalogue page says why.`);
  return answer(true, `Working. ${plural(games, "game")} on ${phase === "building" ? `${imported.length} of ${plural(kept.length, "platform")} so far` : plural(imported.length, "platform")}.`);
}

/** How the catalogue stands: the platforms the owner keeps, those imported or failed, and what is under way. */
interface Standing {
  phase: Phase;
  kept: string[];
  imported: string[];
  failed: string[];
  /** Why the first failed platform failed. */
  reason: string;
  /** Games listed on devices. */
  games: number;
  /** The same, by platform. */
  listed: Record<string, number>;
  /** A Build is running, whichever button started it. */
  running: boolean;
}

async function catalogueStanding(ctx: Context, settings: SettingsDocument, now: number = Date.now()): Promise<Standing> {
  const tools = catalogueTools(ctx.host);
  const ingest = await tools.ingest.status();
  // The denominator is what the owner keeps and a clean install can build, not the pinned table: the
  // platforms without a list of their own would be a target nobody can hit.
  const kept = ingestable(leftOutPlatforms(settings)).map((source) => source.slug);
  const failed = kept.filter((slug) => ingest.platforms[slug]?.state === "failed");
  const { games, listed } = await tools.publisher.status();
  const read = kept.filter((slug) => ingest.platforms[slug]?.state === "ingested");
  // Imported and on the devices: one still being written to Ether is on none of them yet (`IndexCatalogue.isLost`).
  const imported = read.filter((slug) => listed[slug] !== undefined);
  const running = (await activeRun(ctx.host.kv, now)) !== null;
  // **Nothing is built until the owner presses Build** (owner, 2026-12-14): they choose the platforms and
  // what else to list first. After that the schedule keeps the catalogue up to date unasked.
  const fresh = read.length === 0 && failed.length === 0 && !(await buildStarted(ctx.host.kv));
  const phase = fresh ? "new" : failed.length > 0 ? "failed" : imported.length < kept.length ? "building" : running ? "updating" : "ready";
  return {
    phase,
    kept,
    imported,
    failed,
    reason: failed[0] === undefined ? "" : (ingest.platforms[failed[0]]?.detail ?? "No reason was recorded"),
    games,
    listed,
    running,
  };
}

/**
 * `/ether/v1/setup/catalogue/test` — has the catalogue started? It builds nothing.
 *
 * `Manager.TestSetupStep` allows **20 s** and a hosted guest is destroyed when the call returns, so
 * there is nothing to leave running. Both attempts to do a bounded chunk of the build here were
 * killed on a real install (a 12 s and an 18 s target), because a slice budget decides which unit
 * starts, not how long one download takes. So the step reads status; the step's action starts the
 * Build job, and the scheduled `/ether/job/maintain` starts the work on its own anyway.
 */
export async function setupTest(ctx: Context): Promise<Response> {
  // **No network work here, and that is a measurement rather than a preference**: an 18 s slice and
  // a 12 s slice were both killed at Ether's 20 s cap ("The plugin did not answer"), because one slow
  // `fetchToCache` alone can exceed it. The step waits (`waitFor`) instead, and is not required, so
  // its waiting hides nothing (`SetupBlockers`).
  const store = new IndexStore(ctx.host.kv, ctx.host);
  const status = await new Ingest({
    blobs: new BlobStore(ctx.host, LIBRARY_KEY),
    store,
    kv: ctx.host.kv,
  }).status();
  // Counted in the platforms the owner keeps and the catalogue can build, not the pinned table.
  const kept = new Set(ingestable(leftOutPlatforms(await readSettings(ctx.host))).map((source) => source.slug));
  const done = (await store.platforms()).filter((meta) => kept.has(meta.slug)).length;
  // The games the devices list, as the Game catalogue page says: `status.games` counts every version read.
  const { games } = await catalogueTools(ctx.host).publisher.status();
  const counted = { ...status, games, done, total: kept.size };
  return etherJson({ ...(await catalogueStep(ctx.host, counted)), done, total: kept.size, games });
}

/** `POST /ether/action/setup-catalogue` — the step's **Build the catalogue**: the page's Build job. */
export function setupCatalogueAction(): Response {
  return etherJson({ ok: true, detail: "Building the catalogue. It carries on after you close this.", job: SETUP_BUILD_JOB, label: BUILD_TITLE });
}

/** `/ether/v1/setup/sources/test` — does Ether have an indexer or a debrid service? */
export async function setupSourcesTest(ctx: Context): Promise<Response> {
  return etherJson(await sourcesStep(ctx.host));
}

/** `/ether/v1/setup/sourcePlugin/test`, in the Marketplace version: is Retro Games Sources installed? */
export async function setupSourcePluginTest(ctx: Context): Promise<Response> {
  return etherJson(await sourcePluginStep(ctx.host));
}

/** Every platform the catalogue can import, by slug, named as the console names it, in name order. */
export function platformOptions(): Array<{ value: string; label: string }> {
  return PINNED_PLATFORMS.filter((platform) => platform.url !== null)
    .map((platform) => ({ value: platform.slug, label: platform.label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** `/ether/options/platformsLeftOut` — the platforms the settings and setup offer to leave out. */
export function platformOptionsRoute(): Response {
  return etherJson(platformOptions());
}

/**
 * `/ether/options/aiCollectionsEssentialPlatforms` — the platforms to pick an Essential collection for.
 * One left out has no games to fill it; one already picked stays, or the console would show its slug.
 */
export async function essentialPlatformOptions(ctx: Context): Promise<Response> {
  const settings = await readSettings(ctx.host);
  const leftOut = leftOutPlatforms(settings);
  const picked = new Set(aiCollectionSettings(settings).essentialPlatforms);
  return etherJson(platformOptions().filter(({ value }) => !leftOut.has(value) || picked.has(value)));
}

/** `/ether/options/indexerSkip` — the indexers the settings and setup offer to leave out. */
export async function indexerSkipOptions(ctx: Context): Promise<Response> {
  return etherJson(await indexerOptions(ctx.host));
}

/** `/ether/v1/setup/game/test` — has a device downloaded or played a game? */
export async function setupGameTest(ctx: Context): Promise<Response> {
  return etherJson(await gameStep(ctx.host));
}

/**
 * What signing in changes, said once the account has signed in. Exactly as far as it goes: the
 * login travels on the requests this plugin makes (metadata, and every download it checks), and in
 * the `headers` of a source Ether streams from archive.org itself (ADR-0031, `archive-account.ts`,
 * "Sources Ether fetches itself"), which is also where the trade-off is.
 */
// @full-only
export const SIGNED_IN_REACH =
  "Games limited to signed-in users now work. To stream from the Internet Archive, Ether gets your " +
  "account's sign-in cookies (never your password) and keeps a copy in its database.";

/**
 * `/ether/v1/setup/account/test` — does the configured Internet Archive account actually sign in?
 *
 * Signs in through `verifyAccount` (the Internet Archive's own login, then one signed request), so
 * a wrong email and a wrong password are told apart and a working account is named.
 */
export async function setupAccountTest(ctx: Context): Promise<Response> {
  // **This used to send the email and password as `LOW` credentials**, which the Internet Archive
  // reads as anonymous, so restricted items answered 401 and a correct password was called wrong.
  const verdict = await verifyAccount(ctx.host);
  return etherJson({
    ok: verdict.ok,
    detail: verdict.signedIn ? `${verdict.detail} ${SIGNED_IN_REACH}` : verdict.detail,
  });
}

// @end-full
/**
 * `/ether/v1/setup/igdb-test` — the IGDB card's Test connection (ADR-0081). Ether calls it by POST
 * with no body and passes on only `ok` (`content_integrations.go`), so the answer is the verdict alone:
 * the saved keys got a Twitch token and IGDB answered a query with it. The badge follows (`igdb.ts`).
 */
export async function setupIgdbTest(ctx: Context): Promise<Response> {
  return etherJson(await testIgdb(ctx.host));
}

/**
 * `/ether/v1/setup/retroachievements-test` — the RetroAchievements card's Test connection: the saved key
 * read a game's achievements. As the IGDB test, Ether passes on only `ok`; the badge follows.
 */
export async function setupRetroAchievementsTest(ctx: Context): Promise<Response> {
  return etherJson(await testRetroAchievements(ctx.host));
}

async function readSecretTrimmed(ctx: Context, name: string): Promise<string> {
  if (ctx.host.secret === undefined) return "";
  try {
    return String((await ctx.host.secret.get(name)) ?? "").trim();
  } catch {
    return "";
  }
}

/**
 * `/ether/v1/setup/extras/test` — combined test for the guided setup's IGDB and RetroAchievements
 * step: checks whichever service(s) the owner entered keys for, leaving the individual card test
 * routes unchanged.
 */
export async function setupExtrasTest(ctx: Context): Promise<Response> {
  const settings = await readSettings(ctx.host);
  const clientId = typeof settings.igdbClientId === "string" ? settings.igdbClientId.trim() : "";
  const clientSecret = await readSecretTrimmed(ctx, "igdbClientSecret");
  const raApiKey = await readSecretTrimmed(ctx, "raApiKey");
  const hasIgdb = clientId !== "" || clientSecret !== "";
  const hasRa = raApiKey !== "";
  if (!hasIgdb && !hasRa) {
    return etherJson({ ok: false, detail: "Enter IGDB keys, a RetroAchievements key, or both, or skip this step." });
  }
  if (hasIgdb && !hasRa) return etherJson(await testIgdb(ctx.host));
  if (!hasIgdb && hasRa) return etherJson(await testRetroAchievements(ctx.host));
  const igdb = await testIgdb(ctx.host);
  const ra = await testRetroAchievements(ctx.host);
  return etherJson({ ok: igdb.ok && ra.ok, detail: `${igdb.detail} ${ra.detail}` });
}

/**
 * `GET /ether/view/catalogue` — the owner's page.
 *
 * Read-only, and cheap: a handful of KV reads and two local questions to Ether, so the page tells the
 * truth the moment it is opened. Everything expensive is behind the button: a page that built would time
 * out. The query is the page's own state, sent back by Ether: the tab, the search and the sort.
 */
export async function catalogueView(ctx: Context): Promise<Response> {
  // **A page must never fail the install.** Ether runs its conformance kit over every declared
  // page *before* the plugin is installed (`install.go` calls `CheckPackage` on the preview), so a
  // route that throws does not produce a broken page: it produces a refused install.
  try {
    return pageResponse(cataloguePage(await catalogueData(ctx)));
  } catch (caught) {
    const detail = caught instanceof Error ? caught.message : String(caught);
    return pageResponse(cataloguePage({ ...emptyPage(), phase: "building", games: "Unknown", copies: "Unknown", platforms: "Unknown", stateTitle: "This page could not be read", state: `Reload it in a minute. The reason given was: ${detail}` }));
  }
}

async function catalogueData(ctx: Context, now: number = Date.now()): Promise<PageData> {
  const asked = (key: string): string | undefined => ctx.query.get(key) ?? undefined;
  const tab = pageTab(asked("tab"));
  const settings = await readSettings(ctx.host);
  const standing = await catalogueStanding(ctx, settings, now);
  const { phase, kept, imported } = standing;
  const { census, failures } = await healthRecords(ctx.host.kv, now);
  // Asked again by itself while something on it moves, and before the first build too: Ether does not
  // refresh a page whose button started a job, so the page has to be asking already.
  const moving = phase === "new" || imported.length < kept.length || standing.running;
  const page: PageData = { ...emptyPage(tab), phase, ...(moving ? { nextRefreshSec: PAGE_REFRESH_SEC } : {}) };

  if (tab === "platforms") {
    const ether = await etherSources(ctx.host);
    const { rows, sort, dir, note } = platformRows(census, imported, standing.listed, { q: asked("q"), sort: asked("sort"), dir: asked("dir") }, ether?.indexers ?? null);
    return { ...page, platformRows: rows, sort, dir, platformsNote: note, searching: (asked("q") ?? "").trim() !== "", locked: censusTotals(census, imported).locked > 0 };
  }
  if (tab === "problems") {
    const ether = failures.length > 0 ? await etherSources(ctx.host) : null;
    const { rows, note } = problemRows(failures, now, ether?.indexers ?? null);
    return { ...page, problems: rows, problemsNote: note };
  }

  const totals = censusTotals(census, kept);
  // @full-only
  const account = await accountState(ctx.host);
  // @end-full
  // @marketplace const account = { username: false, password: false };
  const install = {
    enabled: enabledSources(settings),
    ether: await etherSources(ctx.host),
    account: account.username && account.password,
    // @full-only
    refused: await accountRefused(ctx.host),
    // @end-full
    // @marketplace refused: false,
    device: (await readProgress(ctx.host.kv)).deviceAt !== undefined,
  };
  const copies = `${grouped(totals.copies)} game${totals.copies === 1 ? "" : "s"}`;
  return {
    ...page,
    status: statusItems(phase, install, failures, now),
    ...stateWords(standing),
    games: grouped(standing.games),
    gamesSub: standing.games > 0 ? "On your devices" : "None yet",
    copies: totals.listed > 0 ? `${totals.percent}%` : "Checking",
    copiesSub: totals.listed === 0 ? "" : totals.waiting > 0 ? `${copies} so far, ${plural(totals.waiting, "platform")} still to check` : copies,
    platforms: imported.length === kept.length ? grouped(kept.length) : `${imported.length} of ${kept.length}`,
    platformsSub: { new: "", building: "Building", failed: `${standing.failed.length} could not be imported`, ready: "Up to date", updating: "Checking for updates" }[phase],
    advice: adviceRows(install, totals),
    sources: sourceRows(install, totals, idleSources(settings)),
  };
}

/** How often an open page asks again while the catalogue moves. Ether allows 5 to 60 seconds. */
const PAGE_REFRESH_SEC = 15;

/** The panel over the counts while the catalogue is not finished; no words once it is. */
function stateWords({ phase, kept, imported, failed, reason }: Standing): { stateTitle: string; state: string } {
  if (phase === "new") {
    return { stateTitle: "Build your catalogue", state: `This lists the games of ${plural(kept.length, "platform")}. It takes one to two hours in the background. To leave platforms out, choose them in the plugin's settings first.` };
  }
  const ready = `${imported.length} of ${plural(kept.length, "platform")} ${kept.length === 1 ? "is" : "are"} ready.`;
  if (phase === "building") return { stateTitle: "Building your catalogue", state: `${ready} Games appear on your devices as each one finishes, and you can leave this page.` };
  if (phase === "failed") {
    // **Name the platform and quote the reason.** A failure an operator cannot read is one they cannot fix.
    const more = failed.length > 1 ? ` ${plural(failed.length - 1, "more platform")} failed too.` : "";
    return { stateTitle: `${labelOf(failed[0]!)} could not be imported`, state: `${reason.replace(/\.$/, "")}.${more} It retries by itself. ${ready}` };
  }
  return { stateTitle: "", state: "" };
}

/**
 * `POST /ether/action/<name>` — the buttons on that page.
 *
 * The reply shape is Ether's: `{job: "<route>"}` makes it call
 * `/ether/job/<route>` repeatedly until the job reports `done`, giving the owner
 * progress and a cancel control. Returning the work inline instead would mean a
 * request that runs for an hour with no way to see or stop it.
 *
 * An unknown action is a 404 rather than a silent success, because a button that
 * appears to work and does nothing is the worse failure.
 */
export function actionRoute(route: string): Response {
  const action = route.slice("/ether/action/".length);
  if (action === "build") {
    return pageResponse({
      job: "build-catalogue",
      label: BUILD_TITLE,
      toast: "Building the catalogue. This page shows progress.",
      refresh: true,
    });
  }
  // The same job on a finished catalogue: it reads what changed, in the background.
  if (action === "update") {
    return pageResponse({ job: "build-catalogue", label: "Checking the catalogue for updates", toast: "Checking for updates in the background.", refresh: true });
  }
  if (action === "index") {
    return pageResponse({
      job: "index-collections",
      toast: "Indexing trusted ROM sets. Progress is in the plugin drawer.",
      refresh: true,
    });
  }
  if (action === "indexer-recent") {
    return pageResponse({ job: "indexer-recent", toast: "Reading the newest releases per console category. Results are in the plugin log.", refresh: false });
  }
  if (action === "indexer-survey") {
    return pageResponse({ job: "indexer-survey", toast: "Surveying the indexers. Results are in the plugin log.", refresh: false });
  }
  return error(404, `no action named ${action}`);
}

/** What we last asked Ether to do, for the page's own labels. */
export const ACTIONS = {
  build: "build-catalogue",
  update: "build-catalogue",
  index: "index-collections",
} as const;
