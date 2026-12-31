// Fetching a source plugin's lists of what it holds (`stock.ts`, ADR-0128) for the platforms this plugin lists, a slice
// of maintenance at a time. Only a list whose name changed is fetched again.

import type { FetchCacheRequest, Host } from "../host.ts";
import { indexerChoice } from "../intake/play.ts";
import { releaseFiles, searchSources, sourcePluginIds } from "../intake/source-plugins.ts";
import { LIBRARY_KEY, PLUGIN_ID } from "../library.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { BlobStore, guardedCacheWrite } from "../sources/blob.ts";
import { toBytes, utf8Decode, utf8Encode } from "../sources/bytes.ts";
import type { DebridCopy } from "../sources/debrid-whole.ts";
import { noteKept } from "../sources/discard.ts";
import { STOCK_FIELDS, STOCK_LOOKUP, STOCK_PREFIX, SUM_RELEASE } from "./stock.ts";
import { Stock } from "./stock-list.ts";
import { STOCK_KEY, stockRecord, stockRefs, type HeldFile, type PlatformStock, type StockRecord } from "./stock-record.ts";

const SEARCH_MS = 9_000;
/** One list: the longest, PlayStation's, is a few megabytes. */
const FETCH_MS = 60_000;
/** A longer list is not taken: Commodore 64's, the longest there is, is a tenth of it. */
const MAX_LIST_BYTES = 64 * 1024 * 1024;
/** Ether's own limit on a lookup's field is 256 bytes. */
const FIELD_BYTES = 250;

export interface Refreshed {
  /** The platforms whose list is another now. */
  changed: string[];
  /** Lists still to fetch: the deadline came first. */
  left: number;
}

/** The platforms as the lookup names them, and whether this plugin signs in to the Internet Archive. */
export function platformFields(slugs: readonly string[], account = false): Record<string, string> {
  const fields: string[] = [];
  for (const slug of slugs) {
    const last = fields[fields.length - 1];
    if (last !== undefined && utf8Encode(`${last},${slug}`).length <= FIELD_BYTES) fields[fields.length - 1] = `${last},${slug}`;
    else fields.push(slug);
  }
  return { ...Object.fromEntries(fields.slice(0, STOCK_FIELDS.length).map((field, at) => [STOCK_FIELDS[at]!, field])), ...(account ? { account: "yes" } : {}) };
}

interface Release {
  plugin: string;
  id: string;
}

/**
 * The lists a source plugin has now, by platform; null when it did not answer. The one asked last time, `known`, is asked
 * as long as it is on: another that answers sooner does not take its place.
 */
async function listing(host: Host, slugs: readonly string[], skip: readonly string[], known: string | undefined): Promise<{ release: Release; files: Map<string, { text?: string; extras?: string }> } | null> {
  const { candidates = [] } = await searchSources(host, "Games the sources hold", { type: STOCK_LOOKUP, fields: platformFields(slugs, await accountConfigured(host).catch(() => false)) }, skip, SEARCH_MS);
  const releases = candidates.flatMap(({ pluginRelease }) => (pluginRelease?.id.startsWith(STOCK_PREFIX) ? [pluginRelease] : []));
  const release = known !== undefined ? releases.find(({ plugin }) => plugin === known) : (releases.find(({ plugin }) => plugin === `${PLUGIN_ID}-sources`) ?? releases[0]);
  if (release === undefined) return null;
  const listed = await releaseFiles(host, { pluginRelease: release });
  if (listed === "preparing" || listed.length === 0) return null;
  const files = new Map<string, { text?: string; extras?: string }>();
  for (const { path, size = 0 } of listed) {
    if (size > MAX_LIST_BYTES) continue;
    const [, slug = "", kind] = /^([a-z0-9-]+)\.[0-9a-f]{12}\.(txt|extras\.json)$/.exec(path) ?? [];
    if (slug !== "") files.set(slug, { ...files.get(slug), [kind === "txt" ? "text" : "extras"]: path });
  }
  return { release, files };
}

async function readable(host: Host, ref: string): Promise<boolean> {
  try {
    return toBytes(await host.cache.read(ref, { offset: 0, length: 1 })).length > 0;
  } catch {
    return false;
  }
}

async function fetchList(host: Host, release: Release, file: string): Promise<HeldFile> {
  const request = { release, file, libraryKey: LIBRARY_KEY, name: file, timeoutMs: FETCH_MS } as unknown as FetchCacheRequest;
  const { blob } = await guardedCacheWrite(host, async () => await host.http.fetchToCache(request));
  noteKept(blob);
  return { file, ref: blob };
}

/**
 * Bring the lists of `slugs` up to date until `stopAt`. With no source plugin on, what was held is dropped, so the
 * library lists and downloads nothing by it; with one that does not answer now, it stands.
 */
export async function refreshStock(host: Host, slugs: readonly string[], stopAt: number): Promise<Refreshed> {
  const before = await stockRecord(host);
  const { skip } = await indexerChoice(host);
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const plugins = await sourcePluginIds(host, skip);
  if (plugins.length === 0) {
    if (before === null) return { changed: [], left: 0 };
    await host.kv.delete(STOCK_KEY);
    await blobs.discard(stockRefs(before), "the lists of a source plugin no longer on", [STOCK_KEY]);
    return { changed: Object.keys(before.platforms), left: 0 };
  }
  const found = slugs.length === 0 ? null : await listing(host, slugs, skip, plugins.includes(`plugin:${before?.plugin}`) ? before!.plugin : undefined);
  if (found === null) return { changed: [], left: 0 };
  const same = before?.plugin === found.release.plugin;
  let record: StockRecord = { plugin: found.release.plugin, ...(same && before.from !== undefined ? { from: before.from } : {}), platforms: same ? { ...before.platforms } : {} };
  const changed: string[] = [];
  let left = 0;
  for (const slug of slugs) {
    const { text, extras } = found.files.get(slug) ?? {};
    // A list being worked out again is not in the release for a while; the one held stands.
    if (text === undefined) continue;
    const had: PlatformStock | undefined = record.platforms[slug];
    const newText = had?.file !== text || !(await readable(host, had.ref));
    const newExtras = extras !== undefined && (had?.extras?.file !== extras || !(await readable(host, had.extras.ref)));
    if (!newText && !newExtras) continue;
    if (Date.now() >= stopAt) {
      left += 1;
      continue;
    }
    try {
      const list = newText ? await fetchList(host, found.release, text) : { file: had!.file, ref: had!.ref };
      // Read once here: a list this version cannot read is never put in the place of one it can.
      const stock = newText ? new Stock(utf8Decode(await blobs.read(list.ref))) : null;
      stock?.check();
      const head = stock?.head ?? null;
      const more = newExtras ? await fetchList(host, found.release, extras) : had?.extras;
      const anew = had?.file !== text;
      const entry: PlatformStock = { ...list, ...(more === undefined ? {} : { extras: more }), signedIn: head?.signedIn ?? had!.signedIn, at: anew ? Date.now() : had.at };
      if (!anew && (newText || had.again !== undefined)) entry.again = (had.again ?? 0) + (newText ? 1 : 0);
      record = { ...record, ...(head?.from === undefined ? {} : { from: head.from }), platforms: { ...record.platforms, [slug]: entry } };
      await host.kv.put(STOCK_KEY, JSON.stringify(record));
      changed.push(slug);
      const now = new Set(stockRefs(record));
      // The first list of another source plugin takes the place of all the lists of the one before.
      const old = !same && changed.length === 1 && before !== null ? stockRefs(before) : had === undefined ? [] : [had.ref, had.extras?.ref ?? ""];
      const replaced = old.filter((ref) => ref !== "" && !now.has(ref));
      await blobs.discard(replaced, "a source plugin's list now replaced", [STOCK_KEY]);
    } catch (caught) {
      const reason = String((caught as { message?: unknown })?.message ?? caught);
      console.log(`[stock] ${slug}: ${reason.slice(0, 200)}`);
      // Ether asks the owner by itself, once; until they allow it every list is refused alike.
      if (/not allowed copying/.test(reason)) break;
    }
  }
  return { changed, left };
}

/**
 * A torrent's file with the SHA-1 its site gives for it, which the source plugin reads: what the served bytes are then
 * checked against. The copy as it was when nobody says; null when the site names another size, which is another file.
 */
export async function withFileDigest(host: Host, copy: DebridCopy, _timeoutMs?: number): Promise<DebridCopy | null> {
  const plugin = (await stockRecord(host))?.plugin;
  if (copy.id === undefined || copy.sha1 !== undefined || plugin === undefined) return copy;
  const files = await releaseFiles(host, { pluginRelease: { plugin, id: `${SUM_RELEASE}${copy.id}` } }).catch(() => []);
  const { path: sha1, size } = files === "preparing" ? {} : (files[0] ?? {});
  if (sha1 === undefined || !/^[0-9a-f]{40}$/i.test(sha1)) return copy;
  if (size !== undefined && size !== copy.size) return null;
  return { ...copy, sha1: sha1.toLowerCase() };
}
