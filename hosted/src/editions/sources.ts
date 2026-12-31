// The source plugin's entry: Retro Games' finding of copies, without its library (ADR-0128).
//
// Ether asks it when another plugin searches category 1000 with a `rom` lookup. A search answers with the torrents
// the owner's debrid serves and a lazy release for each other copy; opening one gives the copy's address. A file with
// no such copy is one release more, which a job gets (`prepared.ts`). Another job reads where every platform's games
// are kept, so an answer needs no fetch. The `bios` lookup lists the BIOS files it can get (`bios-shelf.ts`).

import { etherHost, withWriteRetry, spinWait, type Host } from "../host.ts";
import { pageResponse, type Response } from "../http.ts";
import { deadlineMsFor } from "../intake/budget.ts";
import { alsoKeep, keepVerifiedGuard, keptRefs } from "../intake/keep.ts";
import { offered, type Ask, type Copy } from "../intake/offered.ts";
import { warmMinervaListing } from "../intake/minerva-warm.ts";
import { safeJson } from "../intake/request.ts";
import { proofKey, type Part } from "../intake/resolve.ts";
import { memberOf } from "../intake/source-plugins.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import type { Context } from "../romm/routes.ts";
import { headerMap, splitPath, type RawRequest } from "../routes/envelope.ts";
import { buildPlatformIndex, ingestable } from "../routes/jobs.ts";
import { setupAccountTest } from "../routes/owner.ts";
import { accountConfigured, accountRefused, bindCall, signSources, signWithHeldSession, type SignableSource } from "../sources/archive-account.ts";
import { BlobStore, setCacheWriteGuard } from "../sources/blob.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { setKeptRefs } from "../sources/discard.ts";
import { baseOf } from "../sources/names.ts";
import { checkIndexedXisos } from "../intake/xiso-checks.ts";
import { itemFileUrl } from "../providers/collections.ts";
import { readFileDigests } from "../sources/minerva-page.ts";
import { MINERVA_SITE } from "../sources/extras-sources.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
import { repairRRoms } from "../sources/rroms.ts";
import { identifierOf, restrictedItems } from "../sources/restricted.ts";
import { placeOf } from "../sources/source-label.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { biosStreams, biosFiles, biosUrlOf, isBiosRelease } from "./bios-shelf.ts";
import { COPIES, OUTCOMES, PREPARE_JOB, copyFiles, copyStep, dropCopies, heldCopy, heldFile, prepareStep, preparedCopy, preparedFiles } from "./prepared.ts";
import { COPY_RELEASE, STOCK_FIELDS, STOCK_LOOKUP, STOCK_PREFIX, SUM_RELEASE, withOrigin } from "./stock.ts";
import { RUN, STOCK, isStocked, noteListed, platformsListed, stockFiles, stockRef, stockStep, stockStreams } from "./stock-build.ts";

const NAME = "Retro Games Sources";
/** One file asked for and the copies offered of it, under the day they were, so that old ones are deleted by their key alone. */
const OFFERS = "offers:v2:";
const OFFER_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
/** A platform's sets are read again after this long. */
const INDEX_FRESH_MS = 7 * DAY_MS;
/** The most games of a platform worked out before the next platform is read. */
const LARGE_STOCK = 20_000;
/** The platforms asked for lately, read before the others. */
const WANTED = "wanted:v1:platforms";
const WANTED_MAX = 20;
const INDEX_JOB = "/ether/job/index";
/** The last part of the id of the release a job gets the file for, where a copy has its number. */
const PREPARED = "p";
/** How long one call of the job works on a platform's stock. */
const STOCK_SLICE_MS = 45_000;
const SETTLED_FOR_MS = 15 * 60_000;
/** Ether waits ten seconds for a search and as long for a listing. */
const ANSWER_MS = 8_000;

// As the full plugin's `plugin.ts`: what is still named is opened before a large download, so the cache lets go of
// other files first, and what nothing names is deleted.
alsoKeep({ warm: [STOCK], held: [RUN, COPIES] });
setCacheWriteGuard(keepVerifiedGuard);
setKeptRefs(keptRefs);

/** An answer Ether reads itself, whose body it takes as an object and never as text. */
const answer = (status: number, body: object): Response => ({ ...pageResponse(body), status });

async function stored<T>(host: Host, key: string): Promise<T | null> {
  try {
    return JSON.parse((await host.kv.get(key)) ?? "null") as T | null;
  } catch {
    return null;
  }
}

const today = (): number => Math.floor(Date.now() / DAY_MS);
const indexOf = (host: Host): CollectionIndexer => new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });

/** The names a `with` field holds: what they all begin with, then the rest of each, between bars. */
function namesIn(field: string): string[] {
  const [start = "", ...rest] = field.split("|");
  return rest.map((name) => `${start}${name}`);
}

/** The file a lookup names, or null when it is not one: `check` is `<size>:<crc32>:<sha1>[,<sha1>…]`. */
export function askOf(get: (key: string) => string): Ask | null {
  const [size = "", crc32 = "", digests = ""] = get("lookup.check").split(":");
  const [sha1 = "", ...alt] = digests.split(",").filter(Boolean);
  const [platform, rom, kind, sets] = ["platform", "file", "kind", "sets"].map((field) => get(`lookup.${field}`));
  const names = [0, 1, 2, 3].flatMap((at) => namesIn(get(`lookup.with${at}`)));
  if (!platform || !rom || (sha1 === "" && crc32 === "")) return null;
  const part = {
    rom, sha1, crc32,
    size: Number(size) > 0 ? Number(size) : null,
    ...(alt.length > 0 ? { alt } : {}), ...(kind ? { kind } : {}), ...(sets ? { sets: sets.split(",") } : {}),
  } as Part;
  return { platform, title: get("lookup.title"), part, ...(names.length > 0 ? { set: names } : {}) };
}

async function want(host: Host, platform: string): Promise<void> {
  const known = (await stored<string[]>(host, WANTED)) ?? [];
  if (known[0] !== platform) await host.kv.put(WANTED, JSON.stringify([platform, ...known.filter((each) => each !== platform)].slice(0, WANTED_MAX)));
}

async function search(host: Host, get: (key: string) => string, until: number): Promise<Response> {
  if (get("lookup") === "bios") return answer(200, { streams: biosStreams(NAME, get("lookup.file")) });
  if (get("lookup") === STOCK_LOOKUP) {
    await noteListed(host, STOCK_FIELDS.flatMap((field) => get(`lookup.${field}`).split(",")).filter(Boolean));
    return answer(200, { streams: await stockStreams(host, NAME) });
  }
  const ask = get("lookup") === "rom" ? askOf(get) : null;
  if (ask === null) return answer(200, { streams: [] });
  await want(host, ask.platform);
  const held = (await heldFile(host, ask)) !== null;
  const { torrents, copies, preparable } = held ? { torrents: [], copies: [], preparable: true } : await offered(host, ask, until);
  const { rom, size } = ask.part;
  const about = size === null ? {} : { size };
  const streams: object[] = torrents.map(({ infoHash, path, byName }) => {
    // Ether keeps the last segment of a release name, so the path in the torrent crosses with its slashes swapped.
    const file = path.includes("/") ? path : `./${path}`;
    return { name: NAME, infoHash, behaviorHints: { filename: baseOf(path) }, ether: { releaseName: withOrigin("Minerva", file.replace(/\//g, "›"), byName), ...about } };
  });
  const prepares = preparable && proofKey(ask.part) !== "";
  if (copies.length > 0 || prepares) {
    // One release a copy: Ether goes on to the next when one does not open, and drops a second of one name.
    const key = `${today()}.${sha1Hex(utf8Encode(JSON.stringify(ask))).slice(0, 24)}`;
    await host.kv.put(`${OFFERS}${key}`, JSON.stringify({ ask, copies } satisfies Offer));
    const ids = [...copies.keys(), ...(prepares ? [PREPARED] : [])];
    for (const [at, id] of ids.entries()) streams.push({ name: NAME, ether: { lazy: true, id: `${key}.${id}`, releaseName: `${rom.replace(/\//g, "›")}${at === 0 ? "" : ` (copy ${at + 1})`}`, ...about } });
  }
  console.log(`[search] ${ask.platform} ${rom}: ${torrents.length} torrents, ${copies.length} copies${held ? ", held" : prepares ? ", or a job" : ""}`);
  return answer(200, { streams });
}

/** What was offered of one file. */
interface Offer {
  ask: Ask;
  copies: Copy[];
  /** When each copy was last opened, by its place. */
  opened?: Record<string, number>;
}

/**
 * Ether gives a copy 30 seconds to open and keeps offering it, so one asked for again this long after may have failed.
 * Sooner is the same download going on.
 */
const FAILED_AFTER_MS = 25_000;
const FAILED_WITHIN_MS = 4 * 60_000;

async function noteOpened(host: Host, id: string): Promise<void> {
  const at = id.lastIndexOf(".");
  const [key, place] = [`${OFFERS}${id.slice(0, at)}`, id.slice(at + 1)];
  const offer = await stored<Offer>(host, key);
  if (offer === null || Date.now() - (offer.opened?.[place] ?? 0) < FAILED_AFTER_MS) return;
  await host.kv.put(key, JSON.stringify({ ...offer, opened: { ...offer.opened, [place]: Date.now() } } satisfies Offer));
}

interface OfferedCopy {
  copy: Copy;
  ask: Ask;
  openedAt: number;
}

/** What a lazy release stands for, a copy or the file a job gets, or null once it is no longer kept. */
async function offerOf(host: Host, id: string): Promise<OfferedCopy | { ask: Ask } | null> {
  const at = id.lastIndexOf(".");
  const offer = await stored<Offer>(host, `${OFFERS}${id.slice(0, at)}`);
  if (offer === null) return null;
  if (id.slice(at + 1) === PREPARED) return { ask: offer.ask };
  const copy = offer.copies[Number(id.slice(at + 1))];
  return copy === undefined ? null : { copy, ask: offer.ask, openedAt: offer.opened?.[id.slice(at + 1)] ?? 0 };
}

/**
 * What Ether is told of a copy that it cannot open, or could not a moment ago: *pending*, while a job signs in and gets
 * the file, or the file once it is here. Null for a copy to open as it is. A job that found nothing leaves the copy.
 *
 * An opening has three seconds, too few to sign in, and Ether goes on opening a copy it was refused.
 */
async function jobInstead(host: Host, { copy, ask, openedAt }: OfferedCopy): Promise<object | null> {
  if (proofKey(ask.part) === "") return null;
  const since = Date.now() - openedAt;
  const failed = since >= FAILED_AFTER_MS && since < FAILED_WITHIN_MS;
  const item = identifierOf(copy.url);
  const closed = item !== null && (await restrictedItems(host.kv)).has(item) && (await signWithHeldSession(host, [{ url: copy.url }])) === null;
  if (!failed && !closed) return null;
  const got = await preparedFiles(host, ask);
  return "files" in got && (await heldFile(host, ask)) === null ? null : got;
}

async function files(host: Host, id: string): Promise<Response> {
  if (isBiosRelease(id)) return answer(200, { files: biosFiles(id) });
  if (id.startsWith(STOCK_PREFIX)) return answer(200, { files: await stockFiles(host) });
  if (id.startsWith(COPY_RELEASE)) {
    const copy = await stockedCopy(host, id);
    return copy === null ? answer(200, { files: [] }) : answer(200, await copyFiles(host, id, copy));
  }
  if (id.startsWith(SUM_RELEASE)) {
    const { sha1, size } = await readFileDigests(host, MINERVA_SITE, Number(id.slice(SUM_RELEASE.length)), 3_000);
    return answer(200, { files: [{ path: sha1, size }] });
  }
  const offer = await offerOf(host, id);
  if (offer !== null && !("copy" in offer)) return answer(200, await preparedFiles(host, offer.ask));
  const instead = offer === null ? null : await jobInstead(host, offer);
  if (instead !== null) return answer(200, instead);
  const copy = offer?.copy ?? null;
  return answer(200, { files: copy === null ? [] : [{ path: withOrigin(placeOf(copy.url) ?? NAME, copy.path, copy.byName), ...(copy.size === undefined ? {} : { size: copy.size }) }] });
}

/** A file of a set that a stock names, by its place there. */
async function stockedCopy(host: Host, id: string): Promise<Copy | null> {
  const place = id.slice(COPY_RELEASE.length);
  const cut = place.indexOf("/");
  const [set, path] = [place.slice(0, cut), place.slice(cut + 1)];
  // No step up out of the set: the address is opened with the owner's account.
  return cut > 0 && path.split("/").every((step) => !["", ".", ".."].includes(step)) && (await isStocked(host, set)) ? { path: baseOf(path), url: itemFileUrl(set, path) } : null;
}

/**
 * The file a job has got, which is quicker than any copy of it, or else the copy the release stands for, or *pending*.
 * Ether opens an archive for the member it was told of, so where the file itself is to come instead it has to ask again.
 */
async function offeredCopy(host: Host, id: string): Promise<{ blob: string } | Copy | { pending: true } | null> {
  const offer = await offerOf(host, id);
  if (offer === null) return null;
  if (!("copy" in offer)) return await preparedCopy(host, offer.ask);
  const held = await heldFile(host, offer.ask);
  const packed = memberOf(offer.copy.path).container !== undefined;
  if (held !== null) return packed ? null : held;
  const instead = await jobInstead(host, offer);
  if (instead !== null && packed) return null;
  if (instead !== null && "pending" in instead) return instead as { pending: true };
  await noteOpened(host, id);
  return offer.copy;
}

async function open(host: Host, id: string, file: string): Promise<Response> {
  if (id.startsWith(STOCK_PREFIX)) {
    const ref = await stockRef(host, file);
    return ref === null ? answer(404, { error: { code: "not_offered", message: "This list has been replaced" } }) : answer(200, { blobRef: ref });
  }
  if (id.startsWith(COPY_RELEASE)) {
    const blob = (await stockedCopy(host, id)) === null ? undefined : (await heldCopy(host, id))?.blob;
    return blob === undefined ? answer(404, { error: { code: "not_offered", message: "This copy is no longer held" } }) : answer(200, { blobRef: blob });
  }
  const copy = isBiosRelease(id) ? biosUrlOf(id) : await offeredCopy(host, id);
  if (copy !== null && "blob" in copy) return answer(200, { blobRef: copy.blob });
  if (copy === null) return answer(404, { error: { code: "not_offered", message: "This copy is no longer offered" } });
  if ("pending" in copy) return answer(200, copy);
  const [signed] = await signSources<SignableSource>(host, [{ url: copy.url }]);
  return answer(200, { url: signed!.url, ...(signed!.headers === undefined ? {} : { headers: signed!.headers }) });
}

/** One step of the job Ether runs for a release whose listing said *pending*: it names the release in the call. */
async function prepare(ctx: Context, body: string): Promise<Response> {
  const { release = "", continuation } = (safeJson(body) as { release?: string; continuation?: unknown } | null) ?? {};
  if (release.startsWith(COPY_RELEASE)) {
    const copy = await stockedCopy(ctx.host, release);
    if (copy !== null) return answer(200, await copyStep(ctx.host, release, copy));
  }
  const offer = await offerOf(ctx.host, release);
  return answer(200, offer !== null ? await prepareStep(ctx, offer.ask, continuation) : { done: true, progress: "This file is no longer asked for." });
}

interface ReadContinuation {
  failed?: string[];
  notWorkedOut?: string[];
  settled?: string[];
  settledAt?: number;
}

/** One step of the job: a platform's sets, the platforms asked for lately first, then those the library lists, and disc platforms last of each, then the torrent sets' listings. */
async function readStep(ctx: Context, body: string): Promise<Response> {
  const { host } = ctx;
  // Platforms whose sets could not be read, or whose list could not be worked out, this time: the next run of the job tries them again.
  const { failed = [], notWorkedOut = [], ...before } = (safeJson(body) as { continuation?: ReadContinuation } | null)?.continuation ?? {};
  // Those whose list was up to date a moment ago are not asked about in every step, but the owner may change a setting meanwhile.
  const { settled = [], settledAt = Date.now() } = Date.now() - (before.settledAt ?? 0) < SETTLED_FOR_MS ? before : {};
  const next = (progress: string): Response => answer(200, { continueInMs: 0, continuation: { failed, notWorkedOut, settled, settledAt } satisfies ReadContinuation, progress: progress.slice(0, 900) });
  // Disc platforms last: few of their games open where they are, and their lists are the longest.
  const known = ingestable().map(({ slug }) => slug).sort((a, b) => Number(isDiscPlatform(a)) - Number(isDiscPlatform(b)));
  const wanted = ((await stored<string[]>(host, WANTED)) ?? []).filter((slug) => known.includes(slug));
  const listed = await platformsListed(host);
  const slugs = [...new Set([...wanted, ...known.filter((slug) => listed.includes(slug)), ...known])];
  const workOut = async (most?: number): Promise<string | null> =>
    await stockStep(host, slugs, Date.now() + STOCK_SLICE_MS, new Set(wanted), most, { failed: notWorkedOut, settled }).catch((caught: unknown) => {
      console.log(`[stock] ${caught instanceof Error ? caught.message : String((caught as { message?: unknown })?.message ?? caught)}`);
      return null;
    });
  // What is read already is of use to the library at once, so it is worked out before the next platform is read, but
  // for the few that take an hour or more: those wait until every platform is read.
  const stock = await workOut(LARGE_STOCK);
  if (stock !== null) return next(stock);
  for (const [at, slug] of slugs.entries()) {
    const builtAt = await indexOf(host).agedFrom(slug, async () => await accountConfigured(host));
    if (failed.includes(slug) || (builtAt !== null && Date.now() - builtAt < INDEX_FRESH_MS)) continue;
    const built = await buildPlatformIndex(ctx, slug);
    if (settled.includes(slug)) settled.splice(settled.indexOf(slug), 1);
    if (built.state === "failed") failed.push(slug);
    if (built.state !== "unpinned") return next(`Platform ${at + 1} of ${slugs.length}, ${slug}: ${built.summary}`);
  }
  const large = await workOut();
  if (large !== null) return next(large);
  const listing = await warmMinervaListing(host, slugs, Date.now() + 40_000).catch(() => null);
  if (listing?.progressed) return next(listing.note);
  await repairRRoms(host, true).catch(() => null);
  const headers = await checkIndexedXisos(host, Date.now() + STOCK_SLICE_MS, Date.now).catch(() => null);
  if ((headers?.checked ?? 0) > 0) return next(`Checked ${headers!.checked} Xbox images, ${headers!.left} left`);
  for (const key of await host.kv.list(OFFERS)) if (Number(key.slice(OFFERS.length).split(".")[0]) < today() - OFFER_DAYS) await host.kv.delete(key);
  for (const key of await host.kv.list(OUTCOMES)) if (((await stored<{ until: number }>(host, key))?.until ?? 0) < Date.now() - DAY_MS) await host.kv.delete(key);
  await dropCopies(host);
  return answer(200, { done: true, progress: failed.length === 0 ? "Up to date." : `Could not read ${failed.length} of ${slugs.length} platforms. They are tried again within 15 minutes.` });
}

/** How much of the reading is done, for the setup step and the Test button. */
async function readSoFar(host: Host): Promise<string | null> {
  const slugs = ingestable().map(({ slug }) => slug);
  const read = (await Promise.all(slugs.map(async (slug) => (await indexOf(host).builtAt(slug)) !== null))).filter(Boolean).length;
  return read === 0 ? null : `${read} of ${slugs.length} platforms ready.`;
}

async function test(host: Host): Promise<Response> {
  const read = await readSoFar(host);
  if (read === null) return answer(200, { ok: true, message: "Working. The first list is still being read." });
  const refused = (await accountRefused(host)) ? " The Internet Archive refused your sign-in: check the email and password." : "";
  return answer(200, { ok: true, message: `Working. ${read}${refused}` });
}

/** Passes at once: Ether starts the reading itself within seconds of installing, and nobody has to wait for it here. */
async function indexStep(host: Host): Promise<Response> {
  const read = await readSoFar(host);
  return answer(200, { ok: true, detail: read === null ? "Started." : read });
}

export async function handle(request: RawRequest): Promise<Response> {
  const { route, query } = splitPath(request.path ?? "/");
  const headers = headerMap(request.headers);
  const deadlineAt = Date.now() + deadlineMsFor(route, headers);
  const job = route.startsWith("/ether/job/");
  const host = withWriteRetry(etherHost(), { deadlineAt, retry: job });
  bindCall(host, { deadlineAt, viewer: !job, pause: spinWait });
  const asked = { ...(query as unknown as Record<string, unknown>), ...((request.query ?? {}) as Record<string, unknown>) };
  const get = (key: string): string => {
    const value = asked[key];
    return String((Array.isArray(value) ? value[0] : value) ?? "");
  };
  const until = Math.min(deadlineAt - 1_000, Date.now() + ANSWER_MS);
  const ctx = { path: route, headers, host, method: request.method ?? "GET", query: {}, body: "" } as unknown as Context;
  try {
    if (route === "/ether/search") return await search(host, get, until);
    if (route.startsWith("/ether/files/")) return await files(host, decodeURIComponent(route.slice(13)));
    if (route.startsWith("/ether/open/")) return await open(host, decodeURIComponent(route.slice(12)), get("file"));
    if (route === "/ether/schedule/index") return answer(200, { job: INDEX_JOB, title: "Finding where games are kept" });
    const body = typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {});
    if (route === INDEX_JOB) return await readStep(ctx, body);
    if (route === PREPARE_JOB) return await prepare(ctx, body);
    if (route === "/ether/health") return answer(200, { status: "ok", reason: "" });
    if (route === "/ether/configure") return answer(200, { errors: {} });
    if (route === "/ether/test") return await test(host);
    if (route === "/ether/v1/setup/index/test") return await indexStep(host);
    if (route === "/ether/v1/setup/account/test") {
      return (await accountConfigured(host)) ? await setupAccountTest(ctx) : answer(200, { ok: false, detail: "Enter your email address and password first." });
    }
    return answer(404, { error: { code: "not_found", message: `No route ${route}` } });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String((caught as { message?: unknown })?.message ?? caught);
    console.log(`[error] ${route}: ${message.slice(0, 400)}`);
    return answer(500, { error: { code: "internal_error", message } });
  }
}

(globalThis as unknown as { handle: typeof handle }).handle = handle;
