// PROTOTYPE. The source plugin: Retro Games' own finding, checking, patching and downloading, answering
// another plugin's lookups instead of its own library's plays. Global `handle`, as entry.ts.
//
// A lookup names one file by its catalogue checksums. The answer is a lazy release (and any torrent the
// owner's debrid holds). Listing or opening that release runs the same resolve a play here would: a kept
// copy opens at once, and anything needing a download answers pending with the same job.

import { indexFiles } from "./intake/source-index.ts";
import { etherHost, type Host } from "./host.ts";
import { headerMap, splitPath } from "./routes/envelope.ts";
import { BlobStore } from "./sources/blob.ts";
import { LIBRARY_KEY } from "./library.ts";
import { CollectionIndexer } from "./providers/collections.ts";
import { warmMinervaListing } from "./intake/minerva-warm.ts";
import { buildPlatformIndex } from "./routes/jobs.ts";
import { bindCall, signSources } from "./sources/archive-account.ts";
import { deadlineMsFor } from "./intake/budget.ts";
import { sha1Hex } from "./sources/sha1.ts";
import { baseOf } from "./sources/names.ts";
import { EXTRAS_SETS } from "./sources/extras.ts";
import { EXTRAS_REFRESH_MS, readExtrasSet } from "./sources/extras-index.ts";
import { biosBlob } from "./sources/bios-file.ts";
import { BIOS_PATHS } from "./sources/bios_paths.ts";
import { WHOLE_SOURCE, scopeSource } from "./sources/ticket-scope.ts";
import type { Part } from "./intake/resolve.ts";
import type { PlayableSource } from "./sources/verify.ts";
import { toBytes, utf8Decode, utf8Encode } from "./sources/bytes.ts";
import { dispatch } from "./plugin.ts";

/** One lookup, kept so that its release's routes and job can read it back. */
interface Ask { what: "rom" | "chd" | "quicker" | "whole" | "bios"; size?: number; platform: string; title: string; part: Part; set?: string; of?: number }
/** Where a ready file is: this plugin's own blob, or an address opened by range. */
interface Offer { path: string; size?: number; blob?: string; url?: string }

const ASK = "ask:v1:";
const SET = "askset:v1:";
const OFFER = "offer:v1:";
const EXTRAS = "extrasheld:v1:";
/** While this release's job works, so that asking again costs nothing. */
const BUSY = "busy:v1:";
const BUSY_FOR_MS = 4 * 60_000;
/** A patched game whose job found nothing is not tried again for this long. */
const FAILED_FOR_MS = 10 * 60_000;
const PAGE = 2_000;
const JOB = "/ether/job/prepare-release";
const answer = (status: number, body: unknown) => ({ status, headers: { "content-type": "application/json" }, body });
const pendingReply = (label: string, retryInMs = 2_000) => ({ pending: true, retryInMs, job: JOB, label: label.slice(0, 200) });
async function stored<T>(host: Host, key: string): Promise<T | null> { try { return JSON.parse((await host.kv.get(key)) ?? "null") as T | null; } catch { return null; } }
const setKey = (ask: Ask): string => `${SET}${ask.platform}:${ask.set}`;
const isJson = (value: unknown): unknown => (typeof value === "string" ? JSON.parse(value) : value);

/** The resolve request a play of this file would be here: the whole set when `whole`. */
async function requestFor(host: Host, id: string, ask: Ask, whole: boolean): Promise<Record<string, unknown> | null> {
  const item = (hints: unknown, key = id) => ({ id: `ask.${key}`, title: ask.title, hints });
  if (ask.what === "quicker") return { item: item({ platformSlug: ask.platform, parts: [ask.part] }), partIndex: 0, source: scopeSource({ kind: "quicker", size: ask.size ?? null }) };
  if (ask.what === "chd" || ask.what === "whole") {
    // A cue sheet stands for a disc only beside a track, and only the sheet is asked for.
    const track = /\.iso$/i.test(ask.part.rom) ? [] : [{ rom: `${ask.part.rom.replace(/\.[a-z0-9]+$/i, "")}.bin`, sha1: "", crc32: "", size: null }];
    return { item: item({ platformSlug: ask.platform, parts: [ask.part, ...track] }), partIndex: 0, source: ask.what === "chd" ? "chd" : WHOLE_SOURCE };
  }
  if (ask.set === undefined) return { item: item({ platformSlug: ask.platform, parts: [ask.part] }), partIndex: 0 };
  const files = Object.values((await stored<Record<string, Part>>(host, setKey(ask))) ?? {});
  if (files.length < (ask.of ?? 1)) return null;
  const at = files.findIndex((file) => file.rom === ask.part.rom);
  return { item: item({ platformSlug: ask.platform, zipName: ask.set, parts: [{ size: 1, zip: 0 }, ...files] }, sha1Hex(utf8Encode(setKey(ask))).slice(0, 24)), partIndex: whole ? 0 : at + 1 };
}

type Settled = { state: "ready"; offer: Offer; torrents: PlayableSource[] } | { state: "pending" | "none"; torrents: PlayableSource[]; reasons: string[] };

/** What this plugin's own resolve says of the lookup now. */
async function settle(host: Host, id: string, ask: Ask, until: number): Promise<Settled> {
  const at = { "x-ether-deadline": new Date(until).toISOString() };
  const call = async (whole: boolean) => {
    const body = await requestFor(host, id, ask, whole);
    if (body === null) return { sources: [] as PlayableSource[], pending: false, reasons: ["not every file of the set was asked for"] };
    const reply = await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", headers: at, body } as never);
    const got = isJson(reply.body) as { sources?: PlayableSource[]; pending?: boolean; reasons?: string[]; error?: { message?: string } };
    if (got.error !== undefined) throw new Error(got.error.message ?? "the resolve failed");
    return { sources: got.sources ?? [], pending: got.pending === true, reasons: got.reasons ?? [] };
  };
  const torrentsOf = (sources: PlayableSource[]) => sources.filter((source) => source.release?.infoHash !== undefined && source.release.file !== undefined);
  if (ask.set !== undefined) {
    // The whole set first: a set with a file nobody has is refused before any of it is streamed.
    const set = await call(true);
    if (set.sources.length === 0) return { state: set.pending ? "pending" : "none", torrents: [], reasons: set.reasons };
  }
  const got = await call(false);
  const torrents = torrentsOf(got.sources);
  for (const source of got.sources) {
    const size = source.size === undefined ? {} : { size: source.size };
    const name = baseOf(ask.part.rom);
    if (source.blobRef !== undefined) return { state: "ready", offer: { path: ask.what === "rom" ? name : ask.what === "chd" ? name.replace(/\.[a-z0-9]+$/i, ".chd") : `whole-${name}`, blob: source.blobRef, ...size }, torrents };
    if (source.url !== undefined) return { state: "ready", offer: { path: name, url: source.url, ...size }, torrents };
    const volume = source.container?.volumes?.length === 1 ? source.container.volumes[0]! : null;
    if (volume !== null && source.container?.member !== undefined) {
      const zip = volume.url === undefined ? "copy" : baseOf(decodeURIComponent(volume.url));
      const kind = source.container.format || (/\.(zip|7z|rar)$/i.exec(zip)?.[1] ?? "zip").toLowerCase();
      return { state: "ready", offer: { path: `${zip.replace(/\.(zip|7z|rar)$/i, "")}.${kind}/${source.container.member}`, ...(volume.blobRef === undefined ? { url: volume.url! } : { blob: volume.blobRef }), size: volume.size }, torrents };
    }
  }
  // A patched game is never a torrent's file as it is, and a play that only a torrent answers has no copy here yet.
  const patched = ask.part.kind === "hack" || ask.part.kind === "translation";
  const failed = patched ? await stored<{ failed?: number }>(host, `${BUSY}${id}`) : null;
  const gaveUp = Date.now() - (failed?.failed ?? 0) < FAILED_FOR_MS;
  return { state: !gaveUp && (got.pending || (torrents.length > 0 && patched)) ? "pending" : "none", torrents: patched ? [] : torrents, reasons: got.reasons };
}

async function blobHeld(host: Host, ref: string): Promise<boolean> {
  try { return toBytes(await host.cache.read(ref, { offset: 0, length: 1 })).length > 0; } catch (caught) { console.log(`[blob] ${ref.slice(0, 20)}: ${String((caught as { message?: unknown })?.message ?? caught)}`); return false; }
}

const WANTED = "ask:wanted";
async function wanted(host: Host): Promise<string[]> { return (await stored<string[]>(host, WANTED)) ?? []; }
async function want(host: Host, platform: string, first = false): Promise<void> {
  const known = await wanted(host);
  if (!platform || (first ? known[0] === platform : known.includes(platform))) return;
  await host.kv.put(WANTED, JSON.stringify(first ? [platform, ...known.filter((each) => each !== platform)] : [...known, platform]));
}
/** A download of a listed file whole is decided from the platform's index: until that is read, "none" says nothing. */
async function awaitsIndex(host: Host, ask: Ask): Promise<boolean> {
  return ask.what !== "rom" && ask.what !== "bios" && (await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).readiness(ask.platform)) !== "complete";
}
/** One job reads every platform asked for; the others wait for it. */
async function readingReply(host: Host, platform: string): Promise<object> {
  const label = `Reading the sets of ${platform}`;
  return Date.now() - Number((await host.kv.get(READING)) ?? "0") < READING_FOR_MS ? { pending: true, retryInMs: 30_000, label } : pendingReply(label, 30_000);
}
/** When the job that reads the wanted platforms' sets last did something. */
const READING = "index:reading";
const READING_FOR_MS = 3 * 60_000;
/** A platform's sets are read again after this long. */
const INDEX_FRESH_MS = 7 * 24 * 60 * 60_000;

/** What this plugin holds of a kind, for a library to list by: BIOS files by SHA-1, its index of a platform. */
async function held(host: Host, what: string, platform: string): Promise<Array<{ path: string; size?: number }>> {
  if (what === "bios") return Object.keys(BIOS_PATHS).sort().map((sha1) => ({ path: sha1 }));
  if (what !== "index") return [];
  return await indexFiles(host, platform);
}

/** Files of a set, named before any is asked for: `name|size|crc32|sha1`, several to a field. */
async function nameSet(host: Host, platform: string, get: (key: string) => string): Promise<object> {
  const [of = "", kind = "", sets = ""] = get("lookup.of").split("|");
  const shared = { ...(kind ? { kind } : {}), ...(sets ? { sets: sets.split(",") } : {}) };
  const parts = [0, 1, 2, 3].flatMap((at) => get(`lookup.f${at}`).split("||").filter(Boolean)).map((text) => {
    const [rom = "", size = "", crc32 = "", sha1 = ""] = text.split("|");
    return { rom, sha1, crc32, size: Number(size) > 0 ? Number(size) : null, ...shared } as unknown as Part;
  });
  const set = { what: "rom" as const, platform, title: get("lookup.title"), set: get("lookup.set"), of: Number(of) };
  const key = setKey({ ...set, part: parts[0]! });
  const files = { ...((await stored<Record<string, Part>>(host, key)) ?? {}), ...Object.fromEntries(parts.map((part) => [part.rom, part])) };
  await host.kv.put(key, JSON.stringify(files));
  const text = JSON.stringify({ ...set, part: Object.values(files)[0]! } satisfies Ask);
  const id = sha1Hex(utf8Encode(key)).slice(0, 24);
  await host.kv.put(`${ASK}${id}`, text);
  return { name: "Retro Games Sources", ether: { lazy: true, id, releaseName: set.set.replace(/\//g, "›") } };
}

/** One step of reading the sets of every platform asked for: a job's whole work. */
async function readIndexes(host: Host, headers: Record<string, string>, deadlineAt: number): Promise<unknown> {
  await host.kv.put(READING, String(Date.now()));
  bindCall(host, { deadlineAt, viewer: false } as never);
  const ctx = { path: "/ether/job/index", headers, host, method: "POST", query: {}, body: "" } as never;
  const platforms = await wanted(host);
  for (const slug of platforms) {
    const builtAt = await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).builtAt(slug);
    if (builtAt !== null && Date.now() - builtAt < INDEX_FRESH_MS) continue;
    const built = await buildPlatformIndex(ctx, slug);
    if (built.state === "failed" || built.state === "unpinned") continue;
    await host.kv.put(READING, String(Date.now()));
    return answer(200, { continueInMs: 0, continuation: {}, progress: `${slug}: ${built.summary}`.slice(0, 900) });
  }
  const warmed = await warmMinervaListing(host, platforms, Date.now() + 40_000).catch(() => null);
  if (warmed?.progressed) return answer(200, { continueInMs: 0, continuation: {}, progress: warmed.note.slice(0, 900) });
  await host.kv.delete(READING);
  return answer(200, { done: true, progress: warmed?.note.slice(0, 900) ?? "Up to date." });
}

async function route(request: { method?: string; path?: string; headers?: never; query?: Record<string, unknown>; body?: unknown }): Promise<unknown> {
  const { route: path, query: inPath } = splitPath(request.path ?? "/");
  const headers = headerMap(request.headers);
  const host = etherHost();
  const deadlineAt = Date.now() + deadlineMsFor(path, headers);
  const get = (key: string): string => { const value = request.query?.[key] ?? (inPath as unknown as Record<string, unknown> | undefined)?.[key]; return String(Array.isArray(value) ? value[0] : value ?? ""); };
  const started = Date.now();

  if (path === "/ether/action/index") return answer(200, { ok: true, job: "/ether/job/index", label: "Finding where games are kept" });
  if (path === "/ether/schedule/index") return answer(200, { job: "/ether/job/index", title: "Finding where games are kept" });
  if (path === "/ether/job/index") return await readIndexes(host, headers, deadlineAt);

  if (path === "/ether/search") {
    const what = get("lookup");
    const platform = get("lookup.platform");
    if (what === "held" && get("lookup.what") === "index") await want(host, platform);
    if (what === "held") return answer(200, { streams: [{ name: "Held", ether: { lazy: true, id: `held.${get("lookup.what")}.${platform || "all"}.${get("lookup.page") || "0"}`, releaseName: `${get("lookup.what")} ${platform}` } }] });
    if (what === "set") return answer(200, { streams: [await nameSet(host, platform, get)] });
    if (what !== "rom" && what !== "chd" && what !== "quicker" && what !== "whole" && what !== "bios") return answer(200, { streams: [] });
    const [size = "", crc32 = "", ...digests] = get("lookup.check").split(":");
    const [sha1 = "", ...alt] = (digests[0] ?? "").split(",").filter(Boolean);
    const [set, of] = [get("lookup.set"), Number(get("lookup.of"))];
    const part = { rom: get("lookup.file"), sha1, crc32, size: Number(size) > 0 ? Number(size) : null, ...(alt.length ? { alt } : {}), ...(get("lookup.kind") ? { kind: get("lookup.kind") } : {}), ...(get("lookup.sets") ? { sets: get("lookup.sets").split(",") } : {}) } as unknown as Part;
    const ask: Ask = { what, platform, title: get("lookup.title"), part, ...(set ? { set, of } : of > 0 ? { size: of } : {}) };
    const text = JSON.stringify(ask);
    const id = sha1Hex(utf8Encode(text)).slice(0, 24);
    await host.kv.put(`${ASK}${id}`, text);
    if (set) await host.kv.put(setKey(ask), JSON.stringify({ ...((await stored<Record<string, Part>>(host, setKey(ask))) ?? {}), [part.rom]: part }));
    // A game someone asks for: its platform's sets are read before the rest.
    if (what !== "bios") await want(host, platform, true);
    const lazy = { name: "Retro Games Sources", ether: { lazy: true, id, releaseName: part.rom.replace(/\//g, "›"), ...(part.size === null ? {} : { size: part.size }) } };
    if (what === "chd" || what === "bios" || set) return answer(200, { streams: [lazy] });
    const got = await settle(host, id, ask, Math.min(deadlineAt - 1_000, started + 6_000)).catch((caught: unknown): Settled => ({ state: "pending", torrents: [], reasons: [String(caught)] }));
    console.log(`[search] ${part.rom}: ${got.state}, ${got.torrents.length} torrents in ${Date.now() - started} ms ${"reasons" in got ? got.reasons.join("; ").slice(0, 300) : ""}`);
    return answer(200, {
      streams: [
        ...(got.state === "none" && !(await awaitsIndex(host, ask)) ? [] : [lazy]),
        ...got.torrents.map((source) => {
          const member = source.container === undefined ? "" : `/${source.container.member ?? "*"}`;
          const file = `${source.release!.file!.includes("/") ? "" : "./"}${source.release!.file}${member}`;
          return { name: "Debrid", infoHash: source.release!.infoHash, behaviorHints: { filename: baseOf(file) }, ether: { releaseName: file.replace(/\//g, "›"), ...(part.size === null ? {} : { size: part.size }) } };
        }),
      ],
    });
  }

  if (path.startsWith("/ether/files/")) {
    const id = decodeURIComponent(path.slice(13));
    if (id.startsWith("held.")) {
      const [, what = "", platform = "", page = "0"] = id.split(".");
      if (what === "extras") {
        const kept = await stored<{ at: number; ref: string }>(host, `${EXTRAS}${platform}`);
        if (EXTRAS_SETS[platform] === undefined) return answer(200, { files: [] });
        if (kept === null || Date.now() - kept.at > EXTRAS_REFRESH_MS || !(await blobHeld(host, kept.ref))) return answer(200, pendingReply(`Reading the ${platform} updates and DLC`));
        const rows = JSON.parse(utf8Decode(await new BlobStore(host, LIBRARY_KEY).read(kept.ref))) as Array<{ path: string; size: number }>;
        return answer(200, { files: rows.slice(Number(page) * PAGE, (Number(page) + 1) * PAGE) });
      }
      const all = await held(host, what, platform);
      if (what === "index" && all.length === 0) return answer(200, await readingReply(host, platform));
      return answer(200, { files: all.slice(Number(page) * PAGE, (Number(page) + 1) * PAGE) });
    }
    const ask = await stored<Ask>(host, `${ASK}${id}`);
    if (ask === null) return answer(200, { files: [], reason: "asked too long ago" });
    const busy = await stored<{ at?: number }>(host, `${BUSY}${id}`);
    if (Date.now() - (busy?.at ?? 0) < BUSY_FOR_MS) return answer(200, pendingReply(`Getting ${ask.set ?? ask.part.rom}`));
    const ready = await stored<Offer>(host, `${OFFER}${id}`);
    if (ask.set === undefined && ready?.blob !== undefined && (await blobHeld(host, ready.blob))) return answer(200, { files: [{ path: ready.path, ...(ready.size === undefined ? {} : { size: ready.size }) }] });
    let offer: Offer;
    if (ask.what === "bios") {
      const got = await biosBlob(host, ask.part.rom, { sha1: ask.part.sha1, size: ask.part.size ?? 0 } as never);
      if ("reason" in got) return answer(200, { files: [], reason: got.reason });
      offer = { path: ask.part.rom, blob: got.ref, ...(ask.part.size === null ? {} : { size: ask.part.size }) };
    } else {
      // Before the platform's sets are read, another copy than the listed one could be chosen, or none.
      if (await awaitsIndex(host, ask)) {
        await want(host, ask.platform, true);
        return answer(200, await readingReply(host, ask.platform));
      }
      const got = await settle(host, id, ask, deadlineAt - 1_000);
      console.log(`[files] ${ask.part.rom}: ${got.state} in ${Date.now() - started} ms ${"reasons" in got ? got.reasons.join("; ").slice(0, 400) : JSON.stringify(got.offer).slice(0, 200)}`);
      if (got.state === "ready") offer = got.offer;
      else if (got.state === "pending") return answer(200, pendingReply(`Getting ${ask.set ?? ask.part.rom}`));
      else if (got.torrents.length > 0) return answer(200, pendingReply(`Getting ${ask.part.rom}`));
      else return answer(200, { files: [], reason: got.reasons.join("; ").slice(0, 300) });
    }
    await host.kv.put(`${OFFER}${id}`, JSON.stringify(offer));
    return answer(200, { files: [{ path: offer.path, ...(offer.size === undefined ? {} : { size: offer.size }) }] });
  }

  if (path.startsWith("/ether/open/")) {
    const id = decodeURIComponent(path.slice(12));
    if (id.startsWith("held.index.")) {
      const ref = get("file").split("|")[1] ?? "";
      return ref !== "" && (await blobHeld(host, ref)) ? answer(200, { blobRef: ref }) : answer(404, { error: "not held" });
    }
    const offer = await stored<Offer>(host, `${OFFER}${id}`);
    if (offer === null || (offer.blob !== undefined && !(await blobHeld(host, offer.blob)))) return answer(200, pendingReply("Getting the file again"));
    if (offer.blob !== undefined) return answer(200, { blobRef: offer.blob });
    bindCall(host, { deadlineAt, viewer: true } as never);
    const [signed] = await signSources(host, [{ id: "x", origin: "stream", pattern: "range", mime: "application/octet-stream", url: offer.url } as never]);
    const { url, headers: auth } = signed as unknown as { url: string; headers?: Record<string, string> };
    return answer(200, { url, ...(auth === undefined ? {} : { headers: auth }) });
  }

  if (path === JOB) {
    const body = (isJson(request.body) ?? {}) as { release?: string; continuation?: unknown };
    if (body.release?.startsWith("held.index.")) return await readIndexes(host, headers, deadlineAt);
    if (body.release?.startsWith("held.extras.")) {
      const slug = body.release.split(".")[2]!;
      const blobs = new BlobStore(host, LIBRARY_KEY);
      const { at = 0, ref = "" } = (body.continuation ?? {}) as { at?: number; ref?: string };
      const rows = ref === "" ? [] : (JSON.parse(utf8Decode(await blobs.read(ref))) as Array<{ path: string; size: number }>);
      const set = await readExtrasSet(host, slug, at);
      for (const file of set.files) rows.push({ path: [at, set.infoHash, set.files.length, baseOf(file.path)].join("|"), size: file.size });
      const kept = await blobs.putText(`extras-held-${slug}.json`, JSON.stringify(rows));
      if (at + 1 < EXTRAS_SETS[slug]!.length) return answer(200, { continueInMs: 0, continuation: { at: at + 1, ref: kept }, progress: `${slug}: ${at + 1} of ${EXTRAS_SETS[slug]!.length} sets read` });
      await host.kv.put(`${EXTRAS}${slug}`, JSON.stringify({ at: Date.now(), ref: kept }));
      return answer(200, { done: true, progress: `${slug}: ${rows.length} updates and DLC files listed` });
    }
    const ask = await stored<Ask>(host, `${ASK}${body.release}`);
    if (ask !== null && (await awaitsIndex(host, ask))) return await readIndexes(host, headers, deadlineAt);
    const wantedBody = ask === null ? null : await requestFor(host, body.release!, ask, true);
    if (wantedBody === null) return answer(200, { done: true, progress: "Nothing to get." });
    await host.kv.put(`${BUSY}${body.release}`, JSON.stringify({ at: Date.now() }));
    const reply = await dispatch({ method: "POST", path: "/ether/job/prepare-item", headers: request.headers, body: { ...wantedBody, ...(body.continuation === undefined ? {} : { continuation: body.continuation }) } } as never);
    console.log(`[job] ${ask!.part.rom}: ${JSON.stringify(reply.body).slice(0, 600)}`);
    const done = isJson(reply.body) as { continueInMs?: number; progress?: string } | null;
    if (done?.continueInMs === undefined) {
      if (/^No copy/.test(done?.progress ?? "")) await host.kv.put(`${BUSY}${body.release}`, JSON.stringify({ failed: Date.now() }));
      else await host.kv.delete(`${BUSY}${body.release}`);
    }
    return reply;
  }
  return await dispatch(request as never);
}

(globalThis as unknown as { handle: unknown }).handle = async (request: never) => {
  try { return await route(request); } catch (caught) {
    console.log(`[error] ${String((caught as { stack?: unknown })?.stack ?? caught).slice(0, 600)}`);
    return answer(500, { error: { code: "internal_error", message: String((caught as { message?: unknown })?.message ?? caught) } });
  }
};
