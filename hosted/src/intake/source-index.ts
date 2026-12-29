// PROTOTYPE. The source plugins' index of a platform, copied into this plugin (listing package only).
//
// A listing names what a download will be: a set's own archive, a disc's CHD, a ZIP of CHDs. That is
// decided a page at a time from the set index, so the index has to be here, not one question a game away.
// The source plugin offers its index as one release of small files, each named with its content's ref. Only
// files that changed are copied. The decisions then run on them exactly as they do in the full plugin.

import type { Host } from "../host.ts";
import { ownerLimits } from "../limits.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, lookupRefsKey } from "../providers/collections.ts";
import { minervaKey } from "../providers/minerva.ts";
import { BlobStore } from "../sources/blob.ts";
import { beyondAccount } from "../sources/restricted.ts";
import { RRomsIndexer } from "../sources/rroms.ts";
import { trustedSets } from "../sources/trusted.ts";
import { utf8Decode } from "../sources/bytes.ts";
import { noteKept } from "../sources/discard.ts";
import { wantedSlugs } from "./wanted.ts";
import { heldRelease, readShelf, writeShelf } from "../sources/source-plugins.ts";

/** How long a copied index stands before the source plugin is asked for a newer one; and one still being read. */
const COPIED_FOR_MS = 30 * 60_000;
const READING_FOR_MS = 2 * 60_000;

/** The lookup record's lists of refs, by the letter its files are named with. */
const LISTS = { b: "refs", d: "digests", i: "images", p: "packed", n: "packedNames" } as const;

/** This plugin's stored index of a platform, as files named with their content's ref for a library to copy. */
export async function indexFiles(host: Host, platform: string): Promise<Array<{ path: string; size?: number }>> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const raw = await host.kv.get(lookupRefsKey(platform));
  if (raw === null || (await new CollectionIndexer(host.kv, { blobs }).readiness(platform)) !== "complete") return [];
  const record = JSON.parse(raw) as Record<string, string[]>;
  const reachable: string[] = [];
  for (const id of await trustedSets(host, platform)) if (!(await beyondAccount(host, id))) reachable.push(id);
  const minerva = (await new RRomsIndexer(host).setsFor(platform, "minerva").catch(() => [])).map((set) => set.id);
  const files = [
    { path: `lookup.json|${await blobs.putText(`held-lookup-${platform}.json`, raw)}` },
    { path: `sets.json|${await blobs.putText(`held-sets-${platform}.json`, JSON.stringify({ trusted: reachable.sort(), minerva: [...minerva].sort(), download: (await ownerLimits(host)).download }))}` },
  ];
  for (const [letter, list] of Object.entries(LISTS)) {
    for (const [at, ref] of (record[list] ?? []).entries()) if (ref !== "") files.push({ path: `${letter}${at}|${ref}` });
  }
  const named = await host.kv.get(minervaKey(platform));
  if (named?.startsWith("blob:")) files.push({ path: `minerva.json|${named}` });
  return files;
}

export async function mirrorDue(host: Host, slug: string, now: number = Date.now()): Promise<boolean> {
  const shelf = await readShelf(host, slug);
  const held = shelf !== null && Object.keys(shelf.files).length > 0;
  return shelf === null || now - shelf.at > (held && shelf.reading !== true ? COPIED_FOR_MS : READING_FOR_MS);
}

/** These platforms, those a client asked for first. */
export async function askedFirst(host: Host, slugs: readonly string[]): Promise<string[]> {
  const asked = await wantedSlugs(host.kv);
  return [...asked.filter((slug) => slugs.includes(slug)), ...slugs.filter((slug) => !asked.includes(slug))];
}

/** Copy the index of each of these platforms, in order, while there is time: how many were copied, are still being read, and were not reached. */
export async function mirrorEach(host: Host, slugs: readonly string[], mayStart: () => boolean, failed: (note: string) => void): Promise<{ copied: string[]; reading: number; left: number }> {
  const copied: string[] = [];
  let reading = 0;
  for (const [at, slug] of slugs.entries()) {
    if (!mayStart()) return { copied, reading, left: slugs.length - at };
    const outcome = await mirrorIndex(host, slug).catch((caught: unknown) => {
      failed(`${slug}: the source plugin's index could not be copied (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)})`);
      return "none" as const;
    });
    if (outcome === "copied") copied.push(slug);
    if (outcome === "reading") reading += 1;
  }
  return { copied, reading, left: 0 };
}

/** Copy the platform's index from the source plugins: `copied`, `same`, `reading` while the source plugin reads it, or `none`. */
export async function mirrorIndex(host: Host, slug: string): Promise<"copied" | "same" | "reading" | "none"> {
  const before = await readShelf(host, slug);
  const release = await heldRelease(host, "index", slug);
  if (release === null || release === "reading" || release.files.length === 0) {
    const reading = release === "reading";
    await writeShelf(host, slug, { ...(before ?? { trusted: [], minerva: [], files: {} }), reading, at: Date.now() });
    return reading ? "reading" : "none";
  }
  // An index evicted here is copied whole again.
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const known = (await new CollectionIndexer(host.kv, { blobs }).builtAt(slug)) === null ? {} : (before?.files ?? {});
  const files: Record<string, string> = {};
  for (const { path } of release.files) {
    const held = known[path];
    if (held !== undefined) {
      files[path] = held;
      continue;
    }
    const kept = await host.http.fetchToCache({ release: release.candidate.pluginRelease, file: path, libraryKey: LIBRARY_KEY, name: `source-index-${slug}-${path.split("|")[0]}`, timeoutMs: 20_000 } as never);
    files[path] = kept.blob;
    noteKept(kept.blob);
  }
  if (before !== null && Object.keys(files).length === Object.keys(before.files).length && Object.keys(files).every((path) => before.files[path] === files[path])) {
    await writeShelf(host, slug, { ...before, reading: false, at: Date.now() });
    return "same";
  }
  const byName = new Map(Object.entries(files).map(([path, ref]) => [path.split("|")[0]!, ref]));
  const read = async (name: string): Promise<Record<string, unknown>> => JSON.parse(utf8Decode(await blobs.read(byName.get(name)!))) as Record<string, unknown>;
  const record = await read("lookup.json");
  for (const [letter, list] of Object.entries(LISTS)) {
    record[list] = ((record[list] as string[] | undefined) ?? []).map((ref, at) => (ref === "" ? "" : (byName.get(`${letter}${at}`) ?? "")));
  }
  const sets = (await read("sets.json")) as { trusted: string[]; minerva: string[]; download: number };
  const minerva = byName.get("minerva.json");
  if (minerva === undefined) await host.kv.delete(minervaKey(slug));
  else await host.kv.put(minervaKey(slug), minerva);
  await writeShelf(host, slug, { at: Date.now(), trusted: sets.trusted, minerva: sets.minerva, download: sets.download, files });
  await host.kv.put(lookupRefsKey(slug), JSON.stringify(record));
  // Disc entries planned on the index before this one.
  for (const key of await host.kv.list(`discs:v2:${slug}:`)) await host.kv.delete(key);
  return "copied";
}
