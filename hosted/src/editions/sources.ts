// The source plugin's entry: Retro Games' finding of copies, without its library (ADR-0128).
//
// Ether asks it when another plugin searches category 1000 with a `rom` lookup. A search answers with the torrents
// the owner's debrid serves and a lazy release for each other copy; opening one gives the copy's address. The one job reads where every platform's games are kept, so an answer needs no fetch.

import { etherHost, withWriteRetry, spinWait, type Host } from "../host.ts";
import { pageResponse, type Response } from "../http.ts";
import { deadlineMsFor } from "../intake/budget.ts";
import { offered, type Ask, type Copy } from "../intake/offered.ts";
import { warmMinervaListing } from "../intake/minerva-warm.ts";
import { safeJson } from "../intake/request.ts";
import type { Part } from "../intake/resolve.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import type { Context } from "../romm/routes.ts";
import { headerMap, splitPath, type RawRequest } from "../routes/envelope.ts";
import { buildPlatformIndex, ingestable } from "../routes/jobs.ts";
import { setupAccountTest } from "../routes/owner.ts";
import { accountConfigured, accountRefused, bindCall, signSources, type SignableSource } from "../sources/archive-account.ts";
import { BlobStore } from "../sources/blob.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { baseOf } from "../sources/names.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
import { sha1Hex } from "../sources/sha1.ts";

const NAME = "Retro Games Sources";
/** The copies offered of one file, under the day they were, so that old ones are deleted by their key alone. */
const OFFERS = "offers:v1:";
const OFFER_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
/** A platform's sets are read again after this long. */
const INDEX_FRESH_MS = 7 * DAY_MS;
/** The platforms asked for lately, read before the others. */
const WANTED = "wanted:v1:platforms";
const WANTED_MAX = 20;
const INDEX_JOB = "/ether/job/index";
/** Ether waits ten seconds for a search and as long for a listing. */
const ANSWER_MS = 8_000;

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

/** The file a lookup names, or null when it is not one: `check` is `<size>:<crc32>:<sha1>[,<sha1>…]`. */
export function askOf(get: (key: string) => string): Ask | null {
  const [size = "", crc32 = "", digests = ""] = get("lookup.check").split(":");
  const [sha1 = "", ...alt] = digests.split(",").filter(Boolean);
  const [platform, rom, kind, sets] = ["platform", "file", "kind", "sets"].map((field) => get(`lookup.${field}`));
  if (!platform || !rom || (sha1 === "" && crc32 === "")) return null;
  const part = {
    rom, sha1, crc32,
    size: Number(size) > 0 ? Number(size) : null,
    ...(alt.length > 0 ? { alt } : {}), ...(kind ? { kind } : {}), ...(sets ? { sets: sets.split(",") } : {}),
  } as Part;
  return { platform, title: get("lookup.title"), part };
}

async function want(host: Host, platform: string): Promise<void> {
  const known = (await stored<string[]>(host, WANTED)) ?? [];
  if (known[0] !== platform) await host.kv.put(WANTED, JSON.stringify([platform, ...known.filter((each) => each !== platform)].slice(0, WANTED_MAX)));
}

async function search(host: Host, get: (key: string) => string, until: number): Promise<Response> {
  const ask = get("lookup") === "rom" ? askOf(get) : null;
  if (ask === null) return answer(200, { streams: [] });
  await want(host, ask.platform);
  const { torrents, copies } = await offered(host, ask, until);
  const { rom, size } = ask.part;
  const about = size === null ? {} : { size };
  const streams: object[] = torrents.map(({ infoHash, path }) => {
    // Ether keeps the last segment of a release name, so the path in the torrent crosses with its slashes swapped.
    const file = path.includes("/") ? path : `./${path}`;
    return { name: NAME, infoHash, behaviorHints: { filename: baseOf(path) }, ether: { releaseName: file.replace(/\//g, "›"), ...about } };
  });
  if (copies.length > 0) {
    // One release a copy: Ether goes on to the next when one does not open, and drops a second of one name.
    const key = `${today()}.${sha1Hex(utf8Encode(JSON.stringify(ask))).slice(0, 24)}`;
    await host.kv.put(`${OFFERS}${key}`, JSON.stringify(copies));
    for (const at of copies.keys()) streams.push({ name: NAME, ether: { lazy: true, id: `${key}.${at}`, releaseName: `${rom.replace(/\//g, "›")}${at === 0 ? "" : ` (copy ${at + 1})`}`, ...about } });
  }
  console.log(`[search] ${ask.platform} ${rom}: ${torrents.length} torrents, ${copies.length} copies`);
  return answer(200, { streams });
}

/** The copy a lazy release stands for, or null once it is no longer kept. */
async function copyOf(host: Host, id: string): Promise<Copy | null> {
  const at = id.lastIndexOf(".");
  return (await stored<Copy[]>(host, `${OFFERS}${id.slice(0, at)}`))?.[Number(id.slice(at + 1))] ?? null;
}

async function files(host: Host, id: string): Promise<Response> {
  const copy = await copyOf(host, id);
  return answer(200, { files: copy === null ? [] : [{ path: copy.path, ...(copy.size === undefined ? {} : { size: copy.size }) }] });
}

async function open(host: Host, id: string): Promise<Response> {
  const copy = await copyOf(host, id);
  if (copy === null) return answer(404, { error: { code: "not_offered", message: "This copy is no longer offered" } });
  const [signed] = await signSources<SignableSource>(host, [{ url: copy.url }]);
  return answer(200, { url: signed!.url, ...(signed!.headers === undefined ? {} : { headers: signed!.headers }) });
}

/** One step of the job: a platform's sets, the platforms asked for lately first and disc platforms last, then the torrent sets' listings. */
async function readStep(ctx: Context, body: string): Promise<Response> {
  const { host } = ctx;
  // Platforms whose sets could not be read this time: the next run of the job tries them again.
  const failed = (safeJson(body) as { continuation?: { failed?: string[] } } | null)?.continuation?.failed ?? [];
  const next = (progress: string): Response => answer(200, { continueInMs: 0, continuation: { failed }, progress: progress.slice(0, 900) });
  // Disc platforms last: few of their games open where they are, and their lists are the longest.
  const known = ingestable().map(({ slug }) => slug).sort((a, b) => Number(isDiscPlatform(a)) - Number(isDiscPlatform(b)));
  const wanted = ((await stored<string[]>(host, WANTED)) ?? []).filter((slug) => known.includes(slug));
  const slugs = [...new Set([...wanted, ...known])];
  for (const [at, slug] of slugs.entries()) {
    const builtAt = await indexOf(host).builtAt(slug);
    if (failed.includes(slug) || (builtAt !== null && Date.now() - builtAt < INDEX_FRESH_MS)) continue;
    const built = await buildPlatformIndex(ctx, slug);
    if (built.state === "failed") failed.push(slug);
    if (built.state !== "unpinned") return next(`Platform ${at + 1} of ${slugs.length}, ${slug}: ${built.summary}`);
  }
  const listing = await warmMinervaListing(host, slugs, Date.now() + 40_000).catch(() => null);
  if (listing?.progressed) return next(listing.note);
  for (const key of await host.kv.list(OFFERS)) if (Number(key.slice(OFFERS.length).split(".")[0]) < today() - OFFER_DAYS) await host.kv.delete(key);
  return answer(200, { done: true, progress: failed.length === 0 ? "Up to date." : `Could not read ${failed.length} of ${slugs.length} platforms. They are tried again within 15 minutes.` });
}

/** How much of the reading is done, for the setup step and the Test button. */
async function readSoFar(host: Host): Promise<string | null> {
  const slugs = ingestable().map(({ slug }) => slug);
  const read = (await Promise.all(slugs.map(async (slug) => (await indexOf(host).builtAt(slug)) !== null))).filter(Boolean).length;
  return read === 0 ? null : `${read} of ${slugs.length} platforms read.`;
}

async function test(host: Host): Promise<Response> {
  const read = await readSoFar(host);
  if (read === null) return answer(200, { ok: true, message: "Working. Nothing is read yet: that starts by itself within 15 minutes of installing." });
  const refused = (await accountRefused(host)) ? " The Internet Archive refused your sign-in: check the email and password." : "";
  return answer(200, { ok: true, message: `Working. ${read}${refused}` });
}

async function indexStep(host: Host): Promise<Response> {
  const read = await readSoFar(host);
  return answer(200, { ok: read !== null, detail: read === null ? "Nothing is read yet. Press Start." : `${read} You can download their games now.` });
}

export async function handle(request: RawRequest): Promise<Response> {
  const { route, query } = splitPath(request.path ?? "/");
  const headers = headerMap(request.headers);
  const deadlineAt = Date.now() + deadlineMsFor(route, headers);
  const job = route === INDEX_JOB;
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
    if (route.startsWith("/ether/open/")) return await open(host, decodeURIComponent(route.slice(12)));
    if (route === "/ether/schedule/index") return answer(200, { job: INDEX_JOB, title: "Finding where games are kept" });
    if (route === "/ether/action/index") return answer(200, { ok: true, job: INDEX_JOB, label: "Finding where games are kept" });
    if (job) return await readStep(ctx, typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {}));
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
