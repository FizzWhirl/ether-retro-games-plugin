// Fetching a platform's curated clone list (`sources/clonelists.ts`), from the commit the catalogue names.
import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "../sources/blob.ts";
import {
  CLONE_LISTS,
  cloneListDueKey,
  cloneListFiles,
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
export const CLONELIST_RETRY_MS = 60 * 60 * 1000;
/** How long one file may take: a few MB at most, and a publish waits for them. */
const FILE_TIMEOUT_MS = 10_000;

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
 * upstream costs nothing. Until an hour after a failure it answers `waiting`. A list the cache evicted is
 * forgotten, so that whatever was chosen while it was gone is chosen again when it is back.
 */
export async function refreshCloneList(host: Host, slug: string, now: () => number): Promise<"fetched" | "fresh" | "none" | "waiting" | "failed"> {
  if (CLONE_LISTS[slug] === undefined) return "none";
  const commit = await cloneListRef(host.kv);
  const version = cloneListVersion(slug, commit);
  const ref = await host.kv.get(cloneListKey(slug));
  // **What it was made from, then one byte.** This runs in every slice for each platform with a list, and
  // loaded and parsed the whole stored list just to learn it was still there: measured live, 6.4–7.0 s
  // of every 20 s slice.
  if (ref !== null && ref !== "") {
    if (!(await blobExists(host, ref))) await host.kv.delete(cloneListKey(slug));
    else if ((await host.kv.get(cloneListFetchedKey(slug))) === version) return "fresh";
  }
  if (now() < Number((await host.kv.get(cloneListDueKey(slug))) ?? "0")) return "waiting";
  try {
    const urls = cloneListFiles(slug).map((file) => cloneListUrl(file, commit));
    const answers = await host.http.fetchMany(urls.map((url) => ({ url, headers: { accept: "application/json" }, timeoutMs: FILE_TIMEOUT_MS })));
    const list = readCloneLists(slug, (file) => {
      const url = cloneListUrl(file, commit);
      const answer = answers[urls.indexOf(url)]!;
      if ("error" in answer) throw new Error(`${url}: ${answer.error.message}`);
      if (answer.status === 404) return null;
      // Any other answer is a failed fetch: stored as "no such file" it would never be asked for again.
      if (answer.status !== 200) throw new Error(`${url} answered ${answer.status}`);
      return JSON.parse(answer.body) as unknown;
    });
    await saveCloneList(host.kv, new BlobStore(host, LIBRARY_KEY), slug, list);
    await host.kv.put(cloneListFetchedKey(slug), version);
    for (const key of await host.kv.list(FORMER_CLONE_LISTS)) await host.kv.delete(key);
    return "fetched";
  } catch (caught) {
    console.log(`[clone-list] ${slug}: not fetched: ${caught instanceof Error ? caught.message : String(caught)}`);
    await host.kv.put(cloneListDueKey(slug), String(now() + CLONELIST_RETRY_MS));
    return "failed";
  }
}
