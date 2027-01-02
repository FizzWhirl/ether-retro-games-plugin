// The Marketplace edition's BIOS files (ADR-0128). It names none itself: a source plugin with a `bios` lookup lists
// those it can get, and hands over the one a device asks for. In place of `romm/firmware.ts`.

import type { FetchCacheRequest, Host } from "../host.ts";
import { error, json, type Response } from "../http.ts";
import { indexerChoice } from "../intake/play.ts";
import { releaseFiles, searchSources, sourcePluginIds } from "../intake/source-plugins.ts";
import { LIBRARY_KEY } from "../library.ts";
import { platformId } from "../romm/payload.ts";
import { guardedCacheWrite } from "../sources/blob.ts";
import { toBytes } from "../sources/bytes.ts";
import { FirmwareStore, type FirmwarePayload, type Manifest } from "../sources/firmware.ts";

/** The list as last read, and the source plugins it was read from. */
const LIST_KEY = "firmware-list:v1";
/** Where a fetched file's blob is remembered, by SHA-1. */
const FILE_KEY = "firmware-file:v1:";
const LIST_FRESH_MS = 24 * 60 * 60_000;
/** An empty list is asked for again sooner: the source plugin may have been busy. */
const EMPTY_FRESH_MS = 10 * 60_000;
const LOOKUP = "bios";
const SEARCH_MS = 6_000;
/** A device waits 30 s for a file. */
const FETCH_MS = 20_000;

interface Listed {
  at: number;
  plugins: string;
  /** `<platform>|<file name>|<crc32>|<md5>|<sha1>`, and the size. */
  rows: Array<[row: string, size: number]>;
}

type Offer = Parameters<typeof releaseFiles>[1];

/** The source plugins' answers to a search for the file with this SHA-1, or for their lists with none. */
async function offersOf(host: Host, sha1: string): Promise<Offer[]> {
  const { skip } = await indexerChoice(host);
  const { candidates = [] } = await searchSources(host, "BIOS files", { type: LOOKUP, fields: sha1 === "" ? { list: "all" } : { file: sha1 } }, skip, SEARCH_MS);
  return candidates.filter(({ pluginRelease }) => pluginRelease !== undefined);
}

async function listOf(host: Host): Promise<Array<{ path: string; size?: number }> | null> {
  for (const offer of await offersOf(host, "")) {
    const files = await releaseFiles(host, offer);
    if (files !== "preparing" && files.length > 0) return files;
  }
  return null;
}

let read: { text: string; store: FirmwareStore } | null = null;

/** The files source plugins list, asked for again once a day and when a source plugin is added or removed. */
async function store(host: Host): Promise<FirmwareStore> {
  const plugins = (await sourcePluginIds(host, (await indexerChoice(host)).skip).catch(() => [])).join(",");
  let text = await host.kv.get(LIST_KEY);
  const kept = text === null ? null : (JSON.parse(text) as Listed);
  const age = kept === null ? Infinity : Date.now() - kept.at;
  if (plugins === "") return new FirmwareStore(new Map());
  if (kept === null || kept.plugins !== plugins || age >= (kept.rows.length > 0 ? LIST_FRESH_MS : EMPTY_FRESH_MS)) {
    const found = await listOf(host).catch((caught: unknown) => {
      console.log(`[firmware] not listed: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
      return null;
    });
    // What was listed before stands when nobody answers now.
    const rows = found?.map(({ path, size }): [string, number] => [path, size ?? 0]) ?? (kept?.plugins === plugins ? kept.rows : []);
    text = JSON.stringify({ at: Date.now(), plugins, rows } satisfies Listed);
    await host.kv.put(LIST_KEY, text);
  }
  if (read?.text !== text) {
    const manifest: Manifest = new Map();
    for (const [row, size] of (JSON.parse(text!) as Listed).rows) {
      const [slug, name, crc = "", md5 = "", sha1 = ""] = row.split("|");
      if (slug && name && sha1) manifest.set(`${slug}:${name}`, { size: String(size), crc, md5, sha1 });
    }
    read = { text: text!, store: new FirmwareStore(manifest) };
  }
  return read.store;
}

export async function firmwareByPlatform(host: Host): Promise<Map<string, FirmwarePayload[]>> {
  const files = await store(host);
  return new Map(
    files.platforms().map((slug) => [
      slug,
      files.forPlatform(slug).map(({ name, entry }) => {
        const row = files.payload(slug, name, entry);
        return { ...row, platform_id: platformId(slug), missing_from_fs: false, full_path: row.file_path };
      }),
    ]),
  );
}

export async function firmware(host: Host, platformIdParam: string | null): Promise<Response> {
  const rows = [...(await firmwareByPlatform(host)).values()].flat();
  const wanted = Number.parseInt(platformIdParam ?? "", 10) || 0;
  return json(200, wanted === 0 ? rows : rows.filter((row) => row.platform_id === wanted));
}

export async function firmwareIdentifiers(host: Host): Promise<Response> {
  const ids = [...(await firmwareByPlatform(host)).values()].flat().map(({ id }) => id);
  return json(200, ids.sort((a, b) => a - b));
}

/** The file with this SHA-1 in the cache, fetched from the source plugin when it is not there; or why not. */
async function fileOf(host: Host, name: string, sha1: string): Promise<{ ref: string } | { reason: string }> {
  const held = await host.kv.get(`${FILE_KEY}${sha1}`);
  if (held !== null) {
    try {
      if (toBytes(await host.cache.read(held, { offset: 0, length: 1 })).length > 0) return { ref: held };
    } catch {
      // Evicted: fetched again below.
    }
  }
  let reason = "No source plugin has it now.";
  try {
    for (const offer of await offersOf(host, sha1)) {
      const files = await releaseFiles(host, offer);
      if (files === "preparing" || files.length === 0) continue;
      const request = { release: offer.pluginRelease, file: files[0]!.path, libraryKey: LIBRARY_KEY, name, timeoutMs: FETCH_MS } as unknown as FetchCacheRequest;
      const got = await guardedCacheWrite(host, async () => await host.http.fetchToCache(request));
      if (got.sha1.toLowerCase() === sha1) {
        await host.kv.put(`${FILE_KEY}${sha1}`, got.blob);
        return { ref: got.blob };
      }
      await host.cache.delete(got.blob);
      reason = "The source plugin's file has another checksum, so it was not served.";
    }
  } catch (caught) {
    reason = `It could not be fetched: ${String((caught as { message?: unknown })?.message ?? caught)}`;
  }
  return { reason };
}

export async function firmwareContent(host: Host, id: number, filename: string): Promise<Response> {
  const found = (await store(host)).identify(id);
  if (found === null) return error(404, `no firmware with id ${id}`);
  if (filename !== "" && filename.toLowerCase() !== found.name.toLowerCase()) return error(404, `firmware ${id} is ${found.name}, not ${filename}`);
  const file = await fileOf(host, found.name, found.entry.sha1.toLowerCase());
  if ("ref" in file) return { status: 200, body: "", blob: { libraryKey: LIBRARY_KEY, ref: file.ref } };
  return json(503, { detail: `${found.name}: ${file.reason}`, firmware_id: id, file_name: found.name, platforms: [found.slug] });
}
