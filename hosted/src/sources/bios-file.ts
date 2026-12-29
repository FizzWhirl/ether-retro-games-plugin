// One BIOS file, fetched when it is asked for (ADR-0061).
//
// The retrobios repository holds every file the manifest names at its own address, and its index
// names each by SHA-1 (`bios_paths.ts`, generated). So a request fetches that one file into the
// library cache (the largest is under 50 MB, most are under 1 MB; measured 0.4 s for a 512 KB one)
// and Ether reports the SHA-1 of what it stored, which is compared with the manifest's before the
// file is served. A wrong BIOS does not fail loudly, so a file that does not match is deleted and
// refused.
//
// This replaces one 447 MB pack kept in the cache. The cache evicts by last open, and a few disc
// ZIPs pushed the pack out (2026-11-29): all 336 files were then listed and none could be served
// until it was downloaded again. A single file that is evicted costs its next request one fetch.
//
// Ether cannot relay the file straight from GitHub: an adapter reply is JSON, a cached blob or a
// redirect on Ether's own origin (`frontendadapter/headers.go`, `copyRedirect`), so the bytes pass
// through the cache on the way.

import { LISTING } from "../edition.ts";
import { fetchFromSources, heldBySources } from "./source-plugins.ts";
import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { guardedCacheWrite } from "./blob.ts";
import { BIOS_PATHS, BIOS_REF } from "./bios_paths.ts";
import { toBytes } from "./bytes.ts";
import type { BiosEntry } from "./firmware.ts";

/** Where a fetched file's blob is remembered, by SHA-1. */
export const BIOS_FILE_KEY = "bios:v2:file:";

/** A fetch runs inside a client's request, which has 30 s in all. */
const FETCH_TIMEOUT_MS = 25_000;

/** Whether the repository holds this manifest entry, so the listing can offer it. */
let held: Map<string, number> = new Map();
export async function loadHeldBios(host: Host): Promise<void> { if (LISTING) held = await heldBySources(host, "bios"); }
export function biosAvailable(entry: BiosEntry): boolean {
  if (LISTING) return held.has(entry.sha1.toLowerCase());
  return BIOS_PATHS[entry.sha1.toLowerCase()] !== undefined;
}

/** The file's address, or null when the repository does not hold it. */
export function biosUrl(entry: BiosEntry): string | null {
  const path = BIOS_PATHS[entry.sha1.toLowerCase()];
  if (path === undefined) return null;
  return `https://raw.githubusercontent.com/Abdess/retrobios/${BIOS_REF}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * The cached blob holding this file, fetched if the cache does not hold it. Null with the reason
 * when it cannot be served: not in the repository, the fetch failed, or the bytes were not the
 * manifest's.
 */
export async function biosBlob(host: Host, fileName: string, entry: BiosEntry): Promise<{ ref: string } | { reason: string }> {
  const sha1 = entry.sha1.toLowerCase();
  const url = biosUrl(entry);
  if (sha1 === "" || (url === null && !LISTING)) return { reason: "The BIOS repository holds no file with the manifest's SHA-1." };
  const key = `${BIOS_FILE_KEY}${sha1}`;
  const held = await host.kv.get(key);
  if (held !== null) {
    try {
      if (toBytes(await host.cache.read(held, { offset: 0, length: 1 })).length > 0) return { ref: held };
    } catch {
      // Evicted: fetched again below.
    }
  }
  if (LISTING) {
    const got = await fetchFromSources(host, { platformSlug: "bios", title: fileName, what: "bios", part: { rom: fileName, sha1, crc32: "", size: Number(entry.size) > 0 ? Number(entry.size) : null } }, Date.now() + FETCH_TIMEOUT_MS).catch((caught: unknown) => ({ reason: String((caught as { message?: unknown })?.message ?? caught) }));
    if ("reason" in got) return got;
    await host.kv.put(key, got.ref);
    return { ref: got.ref };
  }
  if (url === null) return { reason: "The BIOS repository holds no file with the manifest's SHA-1." };
  let result;
  try {
    result = await guardedCacheWrite(host, async () =>
      await host.http.fetchToCache({ url, libraryKey: LIBRARY_KEY, name: fileName, timeoutMs: FETCH_TIMEOUT_MS }),
    );
  } catch (caught) {
    return { reason: `It could not be fetched: ${caught instanceof Error ? caught.message : String(caught)}` };
  }
  if (result.sha1.toLowerCase() !== sha1) {
    try {
      await host.cache.delete(result.blob);
    } catch {
      // The cache evicts it in time; it is never served.
    }
    return { reason: "The file fetched does not have the manifest's SHA-1, so it was not served." };
  }
  await host.kv.put(key, result.blob);
  return { ref: result.blob };
}
