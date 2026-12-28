// Fetching a platform's curated clone list (`sources/clonelists.ts`), from the commit the catalogue names.
import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "../sources/blob.ts";
import {
  CLONE_LISTS,
  cloneListDueKey,
  cloneListFetchedKey,
  cloneListKey,
  cloneListRef,
  cloneListUrl,
  cloneListVersion,
  FORMER_CLONE_LISTS,
  readCloneLists,
  saveCloneList,
} from "../sources/clonelists.ts";

/** How long a list that could not be fetched waits before it is asked for again. */
export const CLONELIST_RETRY_MS = 6 * 60 * 60 * 1000;

/** Whether a stored blob is still in the cache, by reading one byte of it. */
async function blobExists(host: Host, ref: string): Promise<boolean> {
  try {
    return (await host.cache.read(ref, { offset: 0, length: 1 })).byteLength !== 0;
  } catch {
    return false;
  }
}

/**
 * Fetch one platform's clone list, unless what is stored is of the same commit. A platform with no list
 * upstream costs nothing. Until six hours after a failure it answers `waiting`.
 */
export async function refreshCloneList(host: Host, slug: string, now: () => number): Promise<"fetched" | "fresh" | "none" | "waiting" | "failed"> {
  if (CLONE_LISTS[slug] === undefined) return "none";
  const commit = await cloneListRef(host.kv);
  const version = cloneListVersion(slug, commit);
  const ref = await host.kv.get(cloneListKey(slug));
  // **What it was made from, then one byte.** This runs in every slice for each platform with a list, and
  // loaded and parsed the whole stored list just to learn it was still there: measured live, 6.4–7.0 s
  // of every 20 s slice.
  if (ref !== null && ref !== "" && (await host.kv.get(cloneListFetchedKey(slug))) === version && (await blobExists(host, ref))) return "fresh";
  if (now() < Number((await host.kv.get(cloneListDueKey(slug))) ?? "0")) return "waiting";
  try {
    const list = await readCloneLists(slug, async (folder, name) => {
      const url = cloneListUrl(folder, name, commit);
      const response = await host.http.fetch({ url, headers: { accept: "application/json" } });
      if (response.status === 404) return null;
      // Any other answer is a failed fetch: stored as "no such file" it would never be asked for again.
      if (response.status !== 200) throw new Error(`${url} answered ${response.status}`);
      return JSON.parse(response.body) as unknown;
    });
    await saveCloneList(host.kv, new BlobStore(host, LIBRARY_KEY), slug, list);
    await host.kv.put(cloneListFetchedKey(slug), version);
    for (const key of await host.kv.list(FORMER_CLONE_LISTS)) await host.kv.delete(key);
    return "fetched";
  } catch {
    await host.kv.put(cloneListDueKey(slug), String(now() + CLONELIST_RETRY_MS));
    return "failed";
  }
}
