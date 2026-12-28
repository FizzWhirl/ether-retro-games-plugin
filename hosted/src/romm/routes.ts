// The RomM routes Grout calls, in the order the adapter dispatches them.
//
// This is the connection and catalogue half of `docs/romm-api-surface.md`: the
// P0 surface. Saves, devices and firmware are deliberately absent — they need
// durable per-viewer storage that a hosted plugin has as `kv`, and mixing them
// into the first port would hide whether the core works.
//
// Every handler returns a `Response`; none of them throws for a client error.
// The router turns a thrown `HostServiceMissing` into a 503 with the ticket
// number, because "the host cannot do this yet" is not "the thing does not exist".

import { looksLikeQuestion, questionPage } from "./ai-search.ts";
import { error, instantParam, intParam, json, unavailable, type Response } from "../http.ts";
import type { Host, StagedFile, StreamTicketOptions } from "../host.ts";
import { CatalogueUnavailable, type Catalogue, type Game } from "../catalogue.ts";
import { answersTo, channelFields, downloadNames, fileOwnerCandidates, itemPayload, platformId, zipSizeOf } from "./payload.ts";
import { clientOf, noteDownloadAsked } from "../intake/guided-setup.ts";
import { RomUserStore, type RomUser } from "../intake/rom-user.ts";
import { viewerNameOf, type NoViewer, type Viewer } from "../intake/viewer.ts";
import { screenshotStore } from "../intake/keepsakes.ts";
import { romScreenshotFields } from "../intake/screenshots.ts";
import { enrichDetail, enrichList } from "./enrich.ts";
import { readServices, servicesOf } from "../sources/integrations.ts";
import { KIND_KEY, PLUGIN_ID } from "../library.ts";
import { gameExternalId } from "../intake/items.ts";
import { publishedIds } from "../intake/publish.ts";
import type { Query } from "../qs.ts";
import type { UploadPart } from "../intake/durable.ts";
import { extrasOf } from "../sources/extras-index.ts";
import { downloadWaitSeconds, readSettings } from "../settings.ts";
import { firmwareByPlatform } from "./firmware.ts";
import { wholeState } from "../sources/whole-archive.ts";
import { scopeSource } from "../sources/ticket-scope.ts";
import { asDisc, asDiscGame, discFileName, discPlan, splitRomId, wantsDiscEntries } from "./discs.ts";
import { sameFileName, wantsFullTitles } from "./names.ts";
import { platformTaxonomy, resolvePlatform, retroAchievementsId, rommSlug, setArchive } from "../sources/platforms.ts";
import { gameMetadata, numericId } from "../sources/catalogue-metadata.ts";
import { igdbExtras } from "../sources/igdb.ts";
import { raPlayer } from "../sources/ra-players.ts";
import { raProgression, refreshRaProgress } from "../sources/ra-progress.ts";
import { raAchievements } from "../sources/retroachievements.ts";
import { IndexStore } from "../sources/store.ts";
import { setState } from "../intake/set-state.ts";
import { notePlayed } from "../intake/wanted.ts";
import { asFolderFor, listedArchives, wholeSizes, type ListedArchive } from "../intake/listed-copy.ts";

export interface Context {
  method: string;
  /** Path with the adapter prefix and query stripped, e.g. `/api/roms`. */
  path: string;
  query: Query;
  headers: Record<string, string>;
  /**
   * The request's signed-in viewer, or null: for what answers anyone, such as the library, and marks
   * a viewer's own things in it when there is one.
   */
  signedIn: Viewer | null;
  /**
   * The request's signed-in viewer, for what is kept for one (ADR-0085). **Reading it is the one rule
   * that refuses a request with none**: it throws {@link NoViewer}, which `dispatch` answers 401, so
   * a route that files anything under a viewer cannot forget to ask for one.
   */
  readonly viewer: Viewer;
  /** The body as text: JSON routes parse this. */
  body: string;
  /** The body's exact bytes (`bodyBase64`, ether#645); empty for an empty body. */
  bodyBytes: Uint8Array;
  /** The client's `Content-Type` for the body, when known. */
  contentType?: string;
  /** A staged multipart upload's parts, files still staged; set only on an upload route. */
  uploadParts?: UploadPart[];
  /**
   * A staged non-multipart body, which a store promotes instead of writing `bodyBytes`. `bodyBytes`
   * is empty when the body was too large to read (`MAX_READ_BODY_BYTES`).
   */
  bodyStaged?: StagedFile;
  host: Host;
  catalogue: Catalogue;
  /**
   * Set on a job call that holds the long-work lease: a long step calls it as it goes, so the
   * lease does not expire under it (`intake/lease.ts`).
   */
  keepAlive?: (forMs?: number) => Promise<void>;
}

/** What Grout reports and gates on. Read from the client, not chosen for effect. */
export const ROMM_VERSION = "5.5.2";

const MAX_PAGE = 1000;
const DEFAULT_PAGE = 50;

/**
 * `GET /api/heartbeat`. `ROM_PATCHER` lists the patch formats RomM applies on its server (5.5.0); this
 * applies none, so the list is empty.
 *
 * **No `SAVE_SYNC`.** RomM 5.5 sends it for its save channels and snapshots, and Argosy (3.12.0) turns
 * snapshot sync on whenever it is present at all (`RomMHeartbeatResponse.snapshotsEnabled`), leaving
 * the negotiated sync this serves for `/api/channels` and `/api/snapshots`, which it does not.
 */
export function heartbeat(): Response {
  return json(200, { SYSTEM: { VERSION: ROMM_VERSION }, ROM_PATCHER: { SUPPORTED_EXTENSIONS: [] } });
}

/** `GET /api/config`: Grout reads `PLATFORMS_BINDING`. No EmulatorJS is served, so nothing of it is cached. */
export function config(): Response {
  return json(200, { PLATFORMS_BINDING: {}, EJS_CACHE_ENABLED: false });
}

/**
 * `GET /api/users/me` — the account a client thinks it is signed in as.
 *
 * **`{username}` alone is not a user.** Argosy's `RomMUser` declares `id`, `enabled` and `role`
 * as non-null and uses Moshi codegen, so a missing field decodes to `0`/`null` and fails where
 * the app *reads* it rather than at parse time — a crash somewhere unrelated, with no clue that
 * this route was the cause. `docs/client-landscape.md` records the gap; the repo's own
 * `RomMModelToleranceTest` only proves that keys *with defaults* may be absent.
 *
 * **The id is the viewer's** (`intake/viewer.ts`, ADR-0085): Ether's viewer id, the `user_id` every
 * save, state and collection of theirs carries. Argosy keys an account on it (`RomMAccountRepository`),
 * so two people signed in on one device stay two accounts; Grout reads only the username, which is the
 * name Ether gives the viewer. `role: "admin"` is truthful — `permissions/me` already answers
 * `is_admin: true`, and withholding it here would make the two routes disagree.
 */
export async function me(ctx: Context): Promise<Response> {
  const player = await raPlayerOf(ctx);
  const progression = player === null || ctx.signedIn === null ? null : await raProgression(ctx.host, ctx.signedIn.userId, player).catch(() => null);
  return json(200, {
    id: ctx.signedIn?.userId ?? 0,
    username: viewerNameOf(ctx.headers) || "ether",
    enabled: true,
    role: "admin",
    // RomM 5.5's: the viewer signs in through Ether and device pairing, with no password of RomM's and
    // no OIDC account here.
    has_password: false,
    email_managed_by_oidc: false,
    // The person's RetroAchievements progress (`sources/ra-progress.ts`), when the owner named their player.
    ...(player === null ? {} : { ra_username: player, ra_progression: progression }),
  });
}

/** The RetroAchievements player the signed-in viewer is, while the card is on. */
async function raPlayerOf(ctx: Context): Promise<string | null> {
  const settings = await readSettings(ctx.host);
  return ctx.signedIn !== null && servicesOf(settings).retroachievements ? raPlayer(settings, ctx.signedIn.id) : null;
}

/**
 * `POST /api/users/{id}/ra/refresh`: bring the viewer's own RetroAchievements progress up to date.
 * RomM queues the work; here it is done before the answer, since Argosy reads the user straight after.
 */
export async function refreshAchievements(ctx: Context, id: number): Promise<Response> {
  if (ctx.signedIn === null || ctx.signedIn.userId !== id) return error(404, "User not found");
  const player = await raPlayerOf(ctx);
  if (player === null) return error(404, "User does not have a RetroAchievements username set");
  if (!(await refreshRaProgress(ctx.host, id, player))) return error(503, "RetroAchievements did not answer, try again later");
  return json(200, null);
}

/**
 * `GET /api/permissions/me` — what this client may see, and whether it may delete.
 *
 * **Argosy treats an absent answer as "withhold every deletion"**, deliberately: its
 * `RomMVisibilityService` falls back to `Unavailable` and refuses to remove a local title,
 * because an empty hidden set would read as "nothing is hidden" and would license deleting a
 * library that was merely unreachable. That is the right default for a server it cannot ask.
 *
 * It also means a 404 here silently defeats 1G1R on the device: the server stops publishing the
 * hidden regional variants and the client never removes them. So this route answers honestly —
 * nothing is hidden from the owner, and deletion is allowed, because the library this adapter
 * serves *is* the truth. `is_admin` is true because the single-user design mints an owner token
 * and never distinguishes roles.
 */
export function permissions(): Response {
  return json(200, { is_admin: true, hidden: { platforms: [], roms: [] } });
}

/** `GET /api/platforms/identifiers` — the platform ids this adapter serves, sorted. */
export async function platformIdentifiers(ctx: Context): Promise<Response> {
  const catalogued = await ctx.catalogue.platforms();
  return json(200, catalogued.map((platform) => platformId(platform.slug)).sort((a, b) => a - b));
}

/**
 * `GET /api/roms/identifiers` — the rom ids the client should hold, sorted.
 *
 * Read from the **published records**, not from the catalogue, because the two differ once 1G1R
 * is on: a variant the server stopped publishing must be absent here or the client keeps it for
 * ever. One KV read per platform, where paging the catalogue would be a request per 500 games.
 *
 * The external id is `game.<slug>.<n>`, so the numeric id is its last segment. A malformed id is
 * skipped rather than coerced: a wrong id in this list tells the client to delete a title it
 * should keep, and that is the one direction that loses data.
 */
export async function romIdentifiers(ctx: Context): Promise<Response> {
  // **No list at all while any platform is lost** (ADR-0073). Its games cannot be listed, so its ids
  // may not be here, and a list without them tells Argosy to remove every one of them: the rows it
  // has not downloaded, and the downloaded ones cut from their save sync. A 503 makes Argosy withhold
  // every deletion until the platform is imported again.
  const lost = (await ctx.catalogue.unavailable?.()) ?? [];
  if (lost.length > 0) throw new CatalogueUnavailable(lost);
  const catalogued = await ctx.catalogue.platforms();
  const ids = new Set<number>();
  for (const platform of catalogued) {
    // **The catalogue decides, when it is the published view**: `IndexCatalogue` answers from the
    // same place `page` does and the two cannot disagree. The fixture has no such notion, so it
    // falls through to the records, which is what the tests seed. A platform whose ids cannot be
    // stated (its index evicted, no published record) throws, and the whole list answers 503:
    // a client that cannot read the delete list deletes nothing (ADR-0028).
    const external =
      ctx.catalogue.externalIds === undefined
        ? await publishedIds(ctx.host, platform.slug)
        : await ctx.catalogue.externalIds(platform.slug);
    for (const id of external) {
      const tail = id.slice(id.lastIndexOf(".") + 1);
      const parsed = Number.parseInt(tail, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) ids.add(parsed);
    }
  }
  // A typed array sorts numbers natively, where a comparator is called about two million times a library.
  return json(200, Array.from(Float64Array.from(ids).sort()));
}

/**
 * `GET /api/platforms/{id}`: one platform, in the listing's shape.
 *
 * Argosy asks for it when it syncs one platform (`doSyncPlatform`) and before it imports a single
 * game whose platform it has not seen (`ensurePlatformRow`); a 404 here fails both. Answered from
 * the listing so the name is disambiguated exactly as it is there.
 */
export async function platform(ctx: Context, id: number): Promise<Response> {
  const listed = JSON.parse((await platforms(ctx)).body) as Array<{ id: number }>;
  const found = listed.find((entry) => entry.id === id);
  if (!found) {
    // A lost platform is not listed, but it is not gone: 503, as for its games (ADR-0073).
    const lost = ((await ctx.catalogue.unavailable?.()) ?? []).filter((slug) => platformId(slug) === id);
    if (lost.length > 0) throw new CatalogueUnavailable(lost);
    return error(404, `no platform with id ${id}`);
  }
  return json(200, found);
}

/**
 * IGDB's category, generation and family, which Grout's platform-mapping filters read and hide when
 * empty. A platform IGDB does not list answers them empty, as RomM's does: "" and a null generation.
 */
function taxonomyOf(slug: string) {
  const taxonomy = platformTaxonomy(slug);
  return {
    category: taxonomy?.category ?? "",
    generation: taxonomy?.generation ?? null,
    family_name: taxonomy?.familyName ?? "",
    family_slug: taxonomy?.familySlug ?? "",
  };
}

export async function platforms(ctx: Context): Promise<Response> {
  const catalogued = await ctx.catalogue.platforms();
  // **`firmware` is how Argosy learns a platform's BIOS files** (`syncPlatformMetadata`): without it
  // the device offers none from this server and asks the player to supply them.
  const bios = await firmwareByPlatform(ctx.host);
  const entries = catalogued.map((platform) => ({
    id: platformId(platform.slug),
    slug: rommSlug(platform.slug),
    fs_slug: platform.slug,
    name: platform.name,
    // The platform's ids at IGDB and RetroAchievements, as RomM keeps them; null where it has none.
    igdb_id: resolvePlatform(platform.slug)?.igdbId ?? null,
    ra_id: retroAchievementsId(platform.slug),
    ...taxonomyOf(platform.slug),
    rom_count: platform.records,
    firmware: bios.get(platform.slug) ?? [],
    // Grout offers a platform's BIOS files only when this is above 0 (`catalog/games.go`).
    firmware_count: (bios.get(platform.slug) ?? []).length,
  }));
  // Two entries must never share a label, or a picker shows one name twice and
  // the viewer cannot tell them apart. The slug is unique, so it disambiguates.
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  for (const entry of entries) {
    if ((counts.get(entry.name) ?? 0) > 1) entry.name = `${entry.name} (${entry.slug})`;
  }
  // RomM's `display_name` is the custom name when the owner set one, else the name; there is none.
  return json(200, entries.map((entry) => ({ ...entry, display_name: entry.name })));
}

/** RomM's metadata providers (`METADATA_SOURCE_FACET_COLUMNS`, 5.5.2): the names `metadata_providers` takes. */
const METADATA_PROVIDERS = new Set([
  "igdb", "ss", "moby", "launchbox", "ra", "hasheous", "tgdb", "flashpoint", "hltb", "demozoo", "pouet", "csdb", "steam", "gamelist",
  "libretro",
]);
/** The providers a game here can carry an id of (`igdb_id`, `ra_id`, as Hasheous matched them). */
const PROVIDERS_SERVED = new Set(["igdb", "ra"]);

/**
 * Whether a `metadata_providers` filter can match no game here: it names providers RomM knows and asks
 * for games that matched any of them (the default), none being one a game here has an id of, or all of
 * them, one not being. RomM ignores a name it does not know.
 *
 * **Argosy 3.8.0 asks `metadata_providers=steam` on every library sync** (`RomMSteamLibrarySync`, its
 * Steam records, no longer with `physical=true`) and pages to the end; ignored, the filter paged the
 * whole library to find none. A filter naming IGDB or RetroAchievements is not applied.
 */
export function matchesNoProviderServed(values: readonly string[], logic: string | null): boolean {
  if (logic === "none") return false;
  const named = values.flatMap((value) => value.split(",")).map((value) => value.trim().toLowerCase()).filter((value) => METADATA_PROVIDERS.has(value));
  const unserved = (value: string) => !PROVIDERS_SERVED.has(value);
  return named.length > 0 && (logic === "all" ? named.some(unserved) : named.every(unserved));
}

export async function roms(ctx: Context): Promise<Response> {
  const limit = Math.min(MAX_PAGE, Math.max(1, intParam(ctx.query.get("limit") ?? undefined, DEFAULT_PAGE)));
  const offset = Math.max(0, intParam(ctx.query.get("offset") ?? undefined, 0));
  /**
   * **Physical games are games without files** (RomM 5.3), and every game here has files. Argosy 3.6
   * asks for them (`physical=true&metadata_providers=steam`, every platform) on each library sync and
   * keeps those marked `is_physical`; ignored, the filter paged the whole library to find none:
   * 1,073 requests at 107,243 games.
   */
  if (/^(true|1)$/i.test(ctx.query.get("physical") ?? "")) return json(200, { items: [], total: 0, limit, offset });
  if (matchesNoProviderServed(ctx.query.getAll("metadata_providers"), ctx.query.get("metadata_providers_logic"))) {
    return json(200, { items: [], total: 0, limit, offset });
  }
  const search = ctx.query.get("search_term") ?? ctx.query.get("q") ?? undefined;

  /**
   * The platforms this page is limited to.
   *
   * **`platform_ids` is the form real clients send and it was ignored.** Every RomM client except
   * Grout filters by it, and honouring only the singular `platform_id` meant a client that asked
   * for one platform paged the whole library: measured live,
   * `/api/roms?platform_ids=<snes>` answered `total: 46932` with `3do` items in it. A client
   * paging 100 at a time then needs ~470 requests per platform, and the filter it set looks like
   * it does nothing.
   *
   * Both shapes arrive: repeated (`platform_ids=1&platform_ids=2`) and comma-separated
   * (`platform_ids=1,2`). `all` and blanks are ignored rather than treated as an id, because a
   * client sends `platform_ids=all` to mean "no filter".
   */
  // Not from the viewer's platform list: a platform the owner's Rules hide resolves and then pages as
  // empty (`total: 0`), and resolving an id must not cost a Rules pass over every platform (ADR-0025).
  const slugOf = async (id: number): Promise<string | null> =>
    ctx.catalogue.slugOf !== undefined
      ? await ctx.catalogue.slugOf(id)
      : ((await ctx.catalogue.platforms()).find((platform) => platformId(platform.slug) === id)?.slug ?? null);

  let platformSlugs: string[] | undefined;
  // RomM takes `platform_ids` repeated (`?platform_ids=1&platform_ids=2`) or comma-separated.
  const wantedIds = ctx.query
    .getAll("platform_ids")
    .join(",")
    .split(/[,\s]+/)
    .filter((part) => part !== "" && !/^all$/i.test(part));
  if (wantedIds.length > 0) {
    const slugs: string[] = [];
    for (const raw of wantedIds) {
      const id = intParam(raw, 0);
      const slug = id ? await slugOf(id) : null;
      if (slug === null) return error(404, `unknown platform_id ${raw}`);
      slugs.push(slug);
    }
    platformSlugs = slugs;
  }

  // A client sends back the slug it was served (`rommSlug`), which may not be the plugin's own.
  const askedSlug = ctx.query.get("platform_slug") || undefined;
  let platformSlug = askedSlug === undefined ? undefined : (resolvePlatform(askedSlug)?.slug ?? askedSlug);
  if (platformSlugs === undefined && !platformSlug) {
    const wanted = intParam(ctx.query.get("platform_id") ?? undefined, 0);
    if (wanted) {
      platformSlug = (await slugOf(wanted)) ?? undefined;
      if (!platformSlug) return error(404, `unknown platform_id ${wanted}`);
    }
  }

  /**
   * **Argosy's changes pass asks for what changed since its last sync** (`updated_after`, ADR-0074)
   * across every platform at once. Ignored, it paged the whole library: about 1,100 requests at
   * 110,000 games. A game changes when its platform is imported or published (`Game.updatedAt`).
   * A value that is not a time is refused (400) rather than read as no filter, so a client is never
   * told a filtered page is the whole library; Argosy runs a full pass when its changes pass fails.
   */
  const updatedAfterText = ctx.query.get("updated_after") ?? undefined;
  let updatedAfter: number | undefined;
  if (updatedAfterText !== undefined && updatedAfterText !== "") {
    const parsed = instantParam(updatedAfterText);
    if (parsed === null) return error(400, `updated_after is not an ISO 8601 time: ${updatedAfterText}`);
    updatedAfter = parsed;
  }

  // **A search that reads like a question is asked of the owner's model** (`romm/ai-search.ts`, ether#702);
  // anything that goes wrong there is the ordinary search below. Not for a changes pass, which the
  // model cannot filter by time.
  const asked =
    search !== undefined && updatedAfter === undefined && ctx.host.ai !== undefined && looksLikeQuestion(search)
      ? await questionPage(ctx.host, ctx.catalogue, { viewer: ctx.signedIn?.id ?? "", search, ...(platformSlug ? { platformSlug } : {}), ...(platformSlugs ? { platformSlugs } : {}), offset, limit }).catch(() => null)
      : null;
  const page = asked ?? (await ctx.catalogue.page({ platformSlug, platformSlugs, search, ...(updatedAfter === undefined ? {} : { updatedAfter }), offset, limit }));
  // Box art is decoration: `enrichList` never throws, and a page that loses its covers is still
  // a correct page. That is why artwork is fetched here rather than being a reason to fail.
  const services = await readServices(ctx.host);
  // The metadata file's shards for this page: the build's covers, and LaunchBox's text and images
  // (`itemPayload`'s `launchboxOf`). A row without them answered `summary: ""` while the console showed the prose.
  const metadata = await gameMetadata(ctx.host, indexStore(ctx), page.items);
  const enriched = await enrichList(metadata, page.items, services);
  // Each game's updates and DLC (ADR-0042): one index read a platform, held by the instance.
  const discEntries = wantsDiscEntries(ctx.headers);
  const extras = new Map<number, Awaited<ReturnType<typeof extrasOf>>>();
  for (const game of page.items) {
    const listed = await listedExtras(ctx, game);
    if (listed.length > 0) extras.set(game.id, listed);
  }
  // The user's ratings and statuses for the games on this page: one key listing when there are none.
  const romUsers = ctx.signedIn === null ? new Map() : await new RomUserStore(ctx.host.kv, ctx.signedIn).many(page.items.map((game) => game.id));
  // A one-file game served as its quicker trusted archive is listed as that archive (ADR-0070).
  // **Argosy is shown a multi-disc game disc by disc** (ADR-0062).
  const served = await listedArchives(ctx.host, page.items, { argosy: discEntries });
  const sizes = await wholeSizes(ctx.host, page.items, served);
  const items: Array<Record<string, unknown>> = [];
  const names = await platformNamesOf(ctx, page.items);
  for (const game of page.items) {
    const payload = itemPayload(game, {
      platformName: names.get(game.platformSlug),
      metadata: metadata.get(game.id),
      services,
      ...enriched.get(game.id),
      ...(extras.has(game.id) ? { extras: extras.get(game.id)! } : {}),
      romUser: romUsers.get(game.id) ?? null,
      userId: ctx.signedIn?.userId ?? 0,
      fullTitle: wantsFullTitles(ctx.headers),
      ...(served.has(game.id) ? { served: asFolderFor(discEntries, served.get(game.id))! } : {}),
      ...(sizes.has(game.id) ? { wholeSize: sizes.get(game.id)! } : {}),
    });
    const discs = discEntries && game.parts.length > 1 ? await discPlan(ctx.host, game).catch(() => null) : null;
    items.push(discs === null ? payload : asDiscGame(payload, game, discs));
  }
  return json(200, {
    items,
    total: page.total,
    limit,
    offset,
  });
}

/**
 * The updates and DLC a client is shown beside a game (ADR-0042, amended 2026-12-23): **none for Argosy**.
 * It asks for a game with more than one file as a server-built ZIP of them, which the plugin does not
 * build, and checks for one only after the last byte, so the game itself could not be downloaded. It takes
 * a game page's file list as final and drops what is missing, so the list and the page must agree.
 */
async function listedExtras(ctx: Context, game: Game): ReturnType<typeof extrasOf> {
  if (wantsDiscEntries(ctx.headers)) return [];
  return await extrasOf(ctx.host, game.platformSlug, game.id).catch(() => []);
}

export async function rom(ctx: Context, id: number): Promise<Response> {
  // A later disc's id is derived from its game's (`romm/discs.ts`): Argosy asks for a sibling by id.
  const { gameId, disc } = splitRomId(id);
  const game = await ctx.catalogue.item(gameId);
  if (!game) return error(404, `no rom with id ${id}`);
  const discs = disc > 0 || (wantsDiscEntries(ctx.headers) && game.parts.length > 1) ? await discPlan(ctx.host, game).catch(() => null) : null;
  if (disc > 0 && (discs === null || !discs.some((entry) => entry.disc === disc))) return error(404, `no rom with id ${id}`);
  const services = await readServices(ctx.host);
  const metadata = (await gameMetadata(ctx.host, indexStore(ctx), [game])).get(game.id);
  const enrichment = await enrichDetail(metadata, game, services);
  // RomM's detail carries the viewer's gallery screenshots, which Argosy's gallery reads from here.
  const extras = await listedExtras(ctx, game);
  // IGDB's screenshots, artwork and trailer, with the owner's keys; a failure answers without them.
  const igdbId = numericId(metadata, "IGDB");
  const igdb = services.igdb && igdbId !== null ? await igdbExtras(ctx.host, igdbId).catch(() => undefined) : undefined;
  // RetroAchievements' list, with the owner's key; a failure answers without it.
  const raId = numericId(metadata, "RetroAchievements");
  const achievements = services.retroachievements && raId !== null ? await raAchievements(ctx.host, raId).catch(() => undefined) : undefined;
  const payload = itemPayload(game, {
    platformName: (await platformNamesOf(ctx, [game])).get(game.platformSlug),
    metadata,
    services,
    ...enrichment,
    ...(extras.length > 0 ? { extras } : {}),
    ...(igdb === undefined ? {} : { igdb }),
    ...(achievements === undefined ? {} : { achievements }),
    romUser: await romUserOf(ctx, game.id),
    userId: ctx.signedIn?.userId ?? 0,
    fullTitle: wantsFullTitles(ctx.headers),
    ...(await listedShape(ctx, game)),
  });
  const answered = discs === null ? payload : disc > 0 ? asDisc(payload, game, discs, disc) : asDiscGame(payload, game, discs);
  return json(200, {
    ...answered,
    ...channelFields(answered.files as Array<Record<string, unknown>>),
    ...(await romScreenshotFields(ctx.signedIn === null ? null : screenshotStore(ctx.host, ctx.signedIn), ctx.signedIn, game.id)),
  });
}

/** The signed-in viewer's rating and status for a game; none for a request with no viewer. */
async function romUserOf(ctx: Context, romId: number): Promise<RomUser | null> {
  return ctx.signedIn === null ? null : await new RomUserStore(ctx.host.kv, ctx.signedIn).get(romId);
}

/** The index the built catalogue's metadata files are named by (`sources/catalogue-metadata.ts`). */
function indexStore(ctx: Context): IndexStore {
  return new IndexStore(ctx.host.kv, ctx.host);
}

/** Each platform's name among these games, as the platform listing gives it (`Catalogue.platformName`). */
async function platformNamesOf(ctx: Context, games: readonly Game[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const slug of new Set(games.map((game) => game.platformSlug))) {
    const name = await ctx.catalogue.platformName?.(slug);
    if (name) names.set(slug, name);
  }
  return names;
}

/** The archive a one-file game, or the CHD a disc game, is listed and served as (ADR-0070), as `itemPayload` takes it. */
async function servedOf(ctx: Context, game: Game): Promise<{ served?: ListedArchive }> {
  const argosy = wantsDiscEntries(ctx.headers);
  const served = asFolderFor(argosy, (await listedArchives(ctx.host, [game], { argosy })).get(game.id));
  return served === undefined ? {} : { served };
}

/** {@link servedOf}, with the size of a disc set served as its own archive (`wholeSizes`): what `itemPayload` lists. */
async function listedShape(ctx: Context, game: Game): Promise<{ served?: ListedArchive; wholeSize?: number }> {
  const shape = await servedOf(ctx, game);
  if (shape.served !== undefined) return shape;
  const size = (await wholeSizes(ctx.host, [game], new Map())).get(game.id);
  return size === undefined ? {} : { wholeSize: size };
}

/** A game found by checksum, in the shape this client is listed it in (`romm/discs.ts`). */
async function hashPayload(ctx: Context, game: Game): Promise<Record<string, unknown>> {
  const payload = itemPayload(game, {
    platformName: (await platformNamesOf(ctx, [game])).get(game.platformSlug),
    metadata: (await gameMetadata(ctx.host, indexStore(ctx), [game])).get(game.id),
    services: await readServices(ctx.host),
    romUser: await romUserOf(ctx, game.id),
    userId: ctx.signedIn?.userId ?? 0,
    fullTitle: wantsFullTitles(ctx.headers),
    ...(await listedShape(ctx, game)),
  });
  const discs = wantsDiscEntries(ctx.headers) && game.parts.length > 1 ? await discPlan(ctx.host, game).catch(() => null) : null;
  return discs === null ? payload : asDiscGame(payload, game, discs);
}

/**
 * Identity by checksum: the stable lookup, and the one a client uses when it has
 * a file and wants to know what it is.
 *
 * A 404 is the right answer for an unknown hash, not an empty list: this is a
 * lookup by identity, and "no record claims this hash" is a fact.
 */
export async function byHash(ctx: Context): Promise<Response> {
  const sha1 = ctx.query.get("sha1_hash") ?? undefined;
  const md5 = ctx.query.get("md5_hash") ?? undefined;
  const crc = ctx.query.get("crc_hash") ?? undefined;
  if (!sha1 && !md5 && !crc) return error(400, "one of crc_hash, md5_hash or sha1_hash is required");

  if (sha1) {
    const game = await ctx.catalogue.bySha1(sha1);
    if (game) return json(200, await hashPayload(ctx, game));
  }
  if (crc) {
    const size = intParam(ctx.query.get("size") ?? undefined, 0) || undefined;
    const game = await ctx.catalogue.byCrc32(crc, size);
    if (game) return json(200, await hashPayload(ctx, game));
  }
  // MD5 is not in the packed table: the two hashes that pay for themselves are
  // SHA-1 (identity) and CRC32 (fast, size-corroborated). Reporting that clearly
  // beats accepting an MD5 and answering 404 as though it had been searched.
  if (md5 && !sha1 && !crc) {
    return unavailable("this build indexes SHA-1 and CRC32, not MD5");
  }
  return error(404, "no record claims that hash");
}

/**
 * Content: a redirect to Ether's own media route, minted for this item or one of its files.
 *
 * A hosted plugin cannot return the bytes — the guest result cap is 4 MiB and the adapter proxy's is
 * 10 MiB — and should not: Ether mints a scoped, ticketed URL and serves them itself, with ranges,
 * which keeps the bytes out of the plugin. Ether forwards an adapter's `Location` since v0.3.13.
 *
 * A multi-file game is the item itself: it is published as its stored ZIP, so Ether's stream of its
 * parts is the archive a RomM client expects. It has no other download (ADR-0058): a disc, track or
 * chip is not served by itself.
 */
export async function content(ctx: Context, id: number, filename: string): Promise<Response> {
  const { gameId, disc } = splitRomId(id);
  const game = await ctx.catalogue.item(gameId);
  if (!game) return error(404, `no rom with id ${id}`);
  // **One file picked out of the game's** (Argosy's file picker, `file_ids`): an update or DLC, which a
  // device may still hold from an earlier sync, is served as itself, as RomM does.
  const picked = Number(ctx.query.get("file_ids") ?? "");
  if (disc === 0 && Number.isSafeInteger(picked) && fileOwnerCandidates(picked).some((owner) => owner.gameId === game.id && owner.index >= game.parts.length)) {
    return await fileContent(ctx, picked, filename);
  }
  // **A game listed as its quicker trusted archive, or as one CHD, answers to that file's name alone**
  // (ADR-0070).
  const { served } = disc > 0 ? {} : await servedOf(ctx, game);
  // **One disc's own ZIP** (ADR-0062): a later disc by its id, the first by the name it is listed
  // under, which no whole-game download has, however the whole game is served (`listedArchives` answers
  // a ZIP of the discs' CHDs for a game Argosy is listed disc by disc). Its bytes are that disc's trusted archive.
  if (disc > 0 || (game.parts.length > 1 && !answersTo(game, served, filename))) {
    const discs = await discPlan(ctx.host, game).catch(() => null);
    const entry = discs?.find((candidate) => (disc > 0 ? candidate.disc === disc : candidate.disc === 1) && sameFileName(filename, discFileName(candidate)));
    if (entry === undefined) return error(404, `rom ${id} has no file named ${filename}`);
    // A disc that is the game's own CHD (En-ROMs, ADR-0091) is its part of the item, resolved as that file.
    if (entry.part !== undefined) return await streamRedirect(ctx, game, filename, { partIndex: entry.part });
    // A disc listed as its CHD (ADR-0070, amended 2026-12-17) is that CHD; otherwise its trusted ZIP.
    const scope = entry.chd ? ({ kind: "chd", disc: entry.disc } as const) : ({ kind: "whole", disc: entry.disc } as const);
    return await streamRedirect(ctx, game, filename, { partIndex: 0, source: scopeSource(scope) });
  }
  // **The `fs_name` we advertise counts as one of this item's names.** A client reads `fs_name`
  // from the listing and asks for exactly that; comparing only against the DAT's spelling
  // (`Tetris (World).gb` against `Tetris (World) (Rev 1).gb`) 404d every download. Found by driving
  // Grout's own client at the mounted adapter.
  //
  // **A multi-file game answers to two names**: its `fs_name`, which Grout asks for, and
  // `<fs_name>.zip`, the one file it lists and what Argosy asks for (`DownloadGameUseCase` adds
  // `.zip` to a folder name). Both are the whole set. `file_ids` naming the game's own file
  // changes nothing: it has one.
  //
  // Compared by letters and digits (`sameFileName`): Argosy asks for the name it can save.
  const named = answersTo(game, served, filename);
  // A client asking for a file this item does not list is a client error, not a reason to hand back
  // the game anyway.
  if (!named) return error(404, `rom ${id} has no file named ${filename}`);
  return await serveContent(ctx, game, filename, served);
}

/**
 * `GET /api/roms/{fileId}/files/content/{fileName}`: a listed file, named by its own id.
 *
 * RomM 5 serves a single file this way and Argosy downloads through it (`downloadRomFileCall`). The
 * id is a file id (`files[].id`), not a game id, so the game is found from it (`fileOwnerCandidates`),
 * and the name must agree with that file: a mismatch is the one sign the id led to the wrong game.
 * A game lists one file (its own, or a set's ZIP), then its updates and DLC.
 */
export async function fileContent(ctx: Context, fileId: number, filename: string): Promise<Response> {
  // A later disc's file has the disc's own id (`asDisc`, `asDiscFolder`), which is not a file id.
  if (splitRomId(fileId).disc > 0) return await content(ctx, fileId, filename);
  for (const { gameId, index } of fileOwnerCandidates(fileId)) {
    const game = await ctx.catalogue.item(gameId);
    if (!game) continue;
    if (index >= game.parts.length) {
      // An update or DLC (ADR-0042): a source-scoped ticket for the game, whose resolve answers that
      // extra alone (`extraSource` in `routes/kinds.ts`), so the game's own resolve is left alone.
      const at = index - game.parts.length;
      const extra = (await extrasOf(ctx.host, game.platformSlug, game.id).catch(() => []))[at];
      if (extra === undefined || !sameFileName(filename, extra.name)) continue;
      return await streamRedirect(ctx, game, filename, { partIndex: 0, source: scopeSource({ kind: "extra", at }) });
    }
    if (index !== 0) continue;
    // A set's listed file is its first name; a one-file game answers to either of its two, and a
    // game listed as an archive or a CHD to that file's alone.
    const { served } = await servedOf(ctx, game);
    if (!(game.parts.length > 1 ? sameFileName(filename, downloadNames(game, served)[0]!) : answersTo(game, served, filename))) {
      // The first disc's file has the game's own id.
      const first = game.parts.length > 1 ? await content(ctx, game.id, filename) : null;
      if (first === null || first.status === 404) continue;
      return first;
    }
    return await serveContent(ctx, game, filename, served);
  }
  return error(404, `no file with id ${fileId} named ${filename}`);
}

/**
 * The item a game's stream ticket names. **The reference has a required shape**,
 * `pk:<pluginID>:<kindKey>:<externalID>` (`core.ParseItemRef`): anything else parses as invalid and
 * surfaces as `host_error: not found` on every download while browse works.
 */
function itemRefOf(game: Game): string {
  return `pk:${PLUGIN_ID}:${KIND_KEY}:${gameExternalId(game.platformSlug, game.id)}`;
}

/** The `wait` a download ticket carries, from the owner's setting; nothing when the wait is off. */
async function downloadWait(host: Host): Promise<{ wait?: { maxSeconds: number } }> {
  const maxSeconds = downloadWaitSeconds(await readSettings(host));
  return maxSeconds > 0 ? { wait: { maxSeconds } } : {};
}

/**
 * A device's download of `file`: a 302 to Ether's stream of the game, on a ticket that asks Ether to
 * wait (`downloadWait`), noted for the guided setup's last step (`noteDownloadAsked`), which a failed
 * note never fails.
 *
 * **A redirect, and that is new.** Ether v0.3.13 forwards `Location` from an adapter
 * (`frontendadapter.copyRedirect`), so the client follows this to the host's own media route and Ether
 * streams the bytes itself. No bytes enter the guest, so the 4 MiB host-result cap and the 10 MiB
 * response cap are both irrelevant — they were what made this a 501 for the whole life of the adapter.
 * The URL must stay root-relative with no credential-ish query key, which is exactly what `streamURL`
 * mints; anything else is dropped by the host and the client sees a 302 with no target.
 *
 * **A game publish left out is a 404 here**, before a ticket: it opens by id, but has no Ether item,
 * and a ticket for it failed at the media route as a 500 that names nothing.
 */
async function streamRedirect(ctx: Context, game: Game, file: string, ticket: StreamTicketOptions = {}): Promise<Response> {
  if ((await ctx.catalogue.isPublished?.(game)) === false) {
    return error(404, "This version is no longer listed. Sync your library and choose another.");
  }
  const minted = await ctx.host.frontend.streamURL(itemRefOf(game), { ...ticket, ...(await downloadWait(ctx.host)) });
  const client = clientOf(ctx.headers);
  await noteDownloadAsked(ctx.host.kv, { item: gameExternalId(game.platformSlug, game.id), file, ...(client === undefined ? {} : { client }) }).catch(() => undefined);
  // Its platform's set index is rebuilt ahead of those nobody plays (`notePlayed`).
  if (ctx.method !== "HEAD") await notePlayed(ctx.host.kv, game.platformSlug);
  return { status: 302, headers: { Location: minted.url }, body: "" };
}

/** A set small enough that asking whether its built ZIP is ready costs little: a read or two a file. */
const READY_CHECK_FILES = 8;

/**
 * Whether a set's download is its disc's own archive from a trusted set rather than the built ZIP
 * (ADR-0059). Speed first: the archive when one is held or the index names one, since it needs one
 * fetch and no check of each file. The built, checksum-proven ZIP is still served when it is ready
 * this moment, which is the proof at no cost in time; that is asked only of a small set.
 */
async function servedWhole(host: Host, game: Game): Promise<boolean> {
  const setName = setArchive(game.platformSlug, game.title, game.setName).name;
  const roms = game.parts.map((part) => part.romName);
  // Held first, then refused lately (no sheet inside, or the fetch failed: the built ZIP instead).
  const state = await wholeState(host, { platformSlug: game.platformSlug, setName, title: game.title, roms }).catch(() => null);
  if (state === null || state.kind === "refused" || state.kind === "none") return false;
  if (game.parts.length > READY_CHECK_FILES) return true;
  const files = game.parts.map((part) => ({ rom: part.romName, sha1: part.sha1, crc32: part.crc32, size: part.size > 0 ? part.size : null }));
  const built = await setState(host, { files, platformSlug: game.platformSlug, zipName: setName }).catch(() => "prepare" as const);
  return built !== "ready";
}

/**
 * The redirect for one game: the whole of it, its one file or its set's ZIP.
 */
async function serveContent(ctx: Context, game: Game, file: string, served?: ListedArchive): Promise<Response> {
  const id = game.id;
  // **A multi-disc game published as its CHDs' ZIP** (`intake/chd-set.ts`): the item's stream is that
  // ZIP, so the item itself, unscoped, as any set's ZIP is.
  if (served?.chdSet === true) return await streamRedirect(ctx, game, file);
  // **The archive the listing named, whole** (ADR-0070): a source-scoped ticket, whose resolve answers
  // that archive alone (`quickerSource` in `routes/kinds.ts`), so no other copy of the game, with
  // another name and size, can answer the download.
  if (game.parts.length === 1 && served !== undefined && served.chd !== true) {
    return await streamRedirect(ctx, game, file, { partIndex: 0, source: scopeSource({ kind: "quicker", size: served.size }) });
  }
  // **A disc game listed as one CHD, whole** (ADR-0070, amended 2026-12-17): a source-scoped ticket,
  // whose resolve answers that CHD alone (`chdSource`), never the set's ZIP; a PSP game's (one ISO,
  // amended 2026-12-18) never the ISO.
  if (served !== undefined) {
    return await streamRedirect(ctx, game, file, { partIndex: 0, source: scopeSource({ kind: "chd", disc: null }) });
  }
  // **A multi-file set is published as its stored ZIP** (`gameHints`, `sources/zip-layout.ts`), so
  // the item's stream is the archive: Grout unpacks it (`download/plan.go`, `romItem`), and real RomM
  // serves the same thing through nginx `mod_zip`.
  if (game.parts.length > 1 && zipSizeOf(game) !== null && (await servedWhole(ctx.host, game))) {
    // The disc's own archive from a trusted set (ADR-0059): a source-scoped ticket, whose resolve
    // answers that archive alone (`wholeSource` in `routes/kinds.ts`).
    return await streamRedirect(ctx, game, file, { partIndex: 0, source: scopeSource({ kind: "whole", disc: null }) });
  }
  if (game.parts.length > 1 && zipSizeOf(game) === null) {
    // Ether's stream of this item would be its files joined end to end, or nothing at all, and its
    // files are not offered one by one (ADR-0058).
    return error(
      501,
      `rom ${id} is a ${game.parts.length}-file set that cannot be served as one archive: a file lacks a ` +
        "size or checksum, or the set has too many files for Ether to hold as one item.",
    );
  }
  // A single-file game, or a set asked for whole, is minted as the item: Ether resolves a single
  // file as part 0, and streams a zipped set's parts in order — which is the ZIP.
  // **Every download ticket asks Ether to wait** (ether#887, ADR-0054): the media route holds the
  // request while the file is prepared, where it answered 503 after 18 s, which Grout shows as a
  // failed download and never retries. A failure still arrives as a status, before any byte.
  return await streamRedirect(ctx, game, file);
}
