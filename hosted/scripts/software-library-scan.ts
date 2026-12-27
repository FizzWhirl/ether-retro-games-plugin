// Read the Internet Archive's Software Library collections, one `/metadata` call per item, resuming
// from what the last run read (ADR-0077, `src/sources/software-library.ts`).
//
// A scan is kept per collection as `<collection>.scan.json.gz`: each item's loose files with their
// SHA-1, as `loosesOf` keeps them for a set. An item already read is not read again; one the
// collection no longer lists is dropped. The first read of C64's 102,322 items takes longer than one
// build allows, so reading stops at a deadline and the next build carries on.
//
//   node scripts/software-library-scan.ts <scan-dir> <minutes> [collection...]
//                                       read (or go on reading) the collections, every one by default
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { loosesOf, type LooseTuple } from "../src/providers/collections.ts";
import { SOFTWARE_LIBRARY } from "../src/sources/software-library.ts";

/** What a scan holds (`build-catalogue.ts` reads the same shape): every item the collection lists, and the files of each read so far. */
interface Scan {
  collection: string;
  /** Read items' loose files; an item not yet read is absent. */
  items: Record<string, LooseTuple[]>;
  /** When the collection's list was last read. */
  listedAt: string;
}

function scanName(collection: string): string {
  return `${collection}.scan.json.gz`;
}

function readScan(dir: string, collection: string): Scan {
  const path = join(dir, scanName(collection));
  if (!existsSync(path)) return { collection, items: {}, listedAt: "" };
  return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as Scan;
}

function writeScan(dir: string, scan: Scan): void {
  writeFileSync(join(dir, scanName(scan.collection)), gzipSync(JSON.stringify(scan)));
}

/**
 * Items read at once. Measured 2026-12-11: sixteen read about ten items a second, and thirty-two no
 * more, with answers slowing and retried: archive.org paces one client. C64's 102,322 items are
 * about three hours, so the first scan spans several builds.
 */
const READERS = 16;

async function getJson(url: string): Promise<unknown> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.status === 429 || response.status >= 500) throw new Error(`HTTP ${response.status}`);
      if (!response.ok) throw new Error(`HTTP ${response.status} (final)`);
      return await response.json();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      if (attempt >= 5 || message.endsWith("(final)")) throw new Error(`${url}: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** attempt));
    }
  }
}

/** Every item the collection holds, through archive.org's scrape API (no paging limit). */
async function listItems(collection: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({ q: `collection:${collection}`, fields: "identifier", count: "10000" });
    if (cursor !== undefined) query.set("cursor", cursor);
    const page = (await getJson(`https://archive.org/services/search/v1/scrape?${query}`)) as { items?: Array<{ identifier?: string }>; cursor?: string };
    for (const item of page.items ?? []) if (typeof item.identifier === "string") ids.push(item.identifier);
    cursor = page.cursor;
  } while (cursor !== undefined);
  return ids;
}

/** An item's loose files with a SHA-1; `null` for an item archive.org no longer answers for. */
async function itemFiles(identifier: string): Promise<LooseTuple[] | null> {
  const answer = (await getJson(`https://archive.org/metadata/${encodeURIComponent(identifier)}/files`)) as {
    result?: Array<{ name?: string; size?: string; sha1?: string; source?: string }>;
  };
  if (!Array.isArray(answer.result)) return null;
  // The item's own files: archive.org's derivatives (thumbnails, conversions) are never a dump.
  const files = answer.result
    .filter((file) => typeof file.name === "string" && file.source === "original")
    .map((file) => ({ name: file.name!, size: Number(file.size ?? 0) || null, sha1: file.sha1 ?? "" }));
  return loosesOf(files);
}

/** Read what is left of one collection until `deadline`; how many items are still unread. */
async function scanCollection(dir: string, collection: string, deadline: number, log = console.log): Promise<number> {
  const scan = readScan(dir, collection);
  const listed = await listItems(collection);
  if (listed.length === 0) throw new Error(`${collection} lists no items`);
  const keep = new Set(listed);
  for (const id of Object.keys(scan.items)) if (!keep.has(id)) delete scan.items[id];
  scan.listedAt = new Date().toISOString();
  const unread = listed.filter((id) => scan.items[id] === undefined);
  const before = unread.length;
  let failed = 0;
  let next = 0;
  let lastSave = Date.now();
  // Sixteen at a time: archive.org answers `/metadata` in about half a second.
  const worker = async (): Promise<void> => {
    while (next < unread.length && Date.now() < deadline) {
      const id = unread[next++]!;
      try {
        const files = await itemFiles(id);
        if (files !== null) scan.items[id] = files;
      } catch {
        failed += 1;
      }
      if (Date.now() - lastSave > 60_000) {
        lastSave = Date.now();
        writeScan(dir, scan);
      }
    }
  };
  await Promise.all(Array.from({ length: READERS }, worker));
  writeScan(dir, scan);
  const left = listed.filter((id) => scan.items[id] === undefined).length;
  log(`${collection}: ${listed.length} items, ${before - left} read now, ${left} left${failed > 0 ? `, ${failed} unanswered` : ""}`);
  return left;
}

{
  const [dir, minutes, ...named] = process.argv.slice(2);
  if (dir === undefined || minutes === undefined) {
    console.error("usage: node scripts/software-library-scan.ts <scan-dir> <minutes> [collection...]");
    process.exit(2);
  }
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + Number(minutes) * 60_000;
  const collections = named.length > 0 ? named : [...new Set(Object.values(SOFTWARE_LIBRARY).flat())];
  for (const collection of collections) await scanCollection(dir, collection, deadline);
}
