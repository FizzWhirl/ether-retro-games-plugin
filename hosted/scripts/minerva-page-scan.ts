// Read Minerva's file pages for the SHA-1 of each loose file of the sets `MINERVA_PAGE_SETS` names,
// resuming from what the last run read (`src/sources/minerva-digests.ts`).
//
// A scan is kept per set in one file, `minerva-pages.json.gz`: each listed row's page id, name, the
// listing's rounded size, and the exact size and SHA-1 its page names. A row read before is read again
// only when its id, name or listed size changed; a row the listing no longer holds is dropped. Pages are
// read one at a time, at most one a {@link PAGE_SPACING_MS}, waiting out a 429 as its `Retry-After`
// says: Minerva is one small host, and answers a quick second request 429. Reading stops at a deadline
// and the next build carries on.
//
//   node scripts/minerva-page-scan.ts <scan-dir> <minutes> [slug...]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { DEFAULT_BASE, parseListing } from "../src/providers/minerva.ts";
import { romPageDigests } from "../src/sources/minerva-page.ts";
import { MINERVA_PAGE_SETS } from "../src/sources/minerva-digests.ts";
import { zipGames } from "../src/providers/collections.ts";

/** One read row: its name, the listing's rounded size, and the page's exact size and SHA-1. */
export type ScanRow = [name: string, listed: number | null, size: number, sha1: string];

/** What the scan holds (`build-catalogue.ts` reads the same shape), by set path, then page id. */
export interface PageScan {
  sets: Record<string, { listedAt: string; rows: Record<string, ScanRow> }>;
}

export const PAGE_SCAN_NAME = "minerva-pages.json.gz";

/** The least time between two requests to Minerva. Measured 2026-12-18: a page answers in about 1.2 s. */
const PAGE_SPACING_MS = 1_500;

export function readPageScan(dir: string): PageScan {
  const path = join(dir, PAGE_SCAN_NAME);
  if (!existsSync(path)) return { sets: {} };
  return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as PageScan;
}

function writePageScan(dir: string, scan: PageScan): void {
  writeFileSync(join(dir, PAGE_SCAN_NAME), gzipSync(JSON.stringify(scan)));
}

let lastRequest = 0;

/** One polite GET of Minerva: spaced, a 429 waited out, a 5xx or a dropped connection tried again. */
async function minervaText(url: string): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const wait = lastRequest + PAGE_SPACING_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastRequest = Date.now();
    let retryMs = 2_000 * 2 ** attempt;
    try {
      const response = await fetch(url, { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(180_000) });
      if (response.ok) return await response.text();
      const after = Number(response.headers.get("retry-after"));
      if (Number.isFinite(after) && after > 0) retryMs = Math.max(retryMs, after * 1000);
      if (response.status !== 429 && response.status < 500) throw new Error(`HTTP ${response.status} (final)`);
      throw new Error(`HTTP ${response.status}`);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      if (attempt >= 5 || message.endsWith("(final)")) throw new Error(`${url}: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, Math.min(retryMs, 120_000)));
    }
  }
}

/** A set's listing URL, its segments encoded and its parentheses kept, as the provider builds it. */
function listingUrl(path: string): string {
  return DEFAULT_BASE + path.split("/").map(encodeURIComponent).join("/").replace(/%28/g, "(").replace(/%29/g, ")");
}

const ARCHIVE = /\.(zip|7z|rar)$/i;

/** Read what is new or changed in one set until `deadline`; how many rows are still unread. */
export async function scanSet(scan: PageScan, path: string, deadline: number, save: () => void, log = console.log): Promise<number> {
  const listing = parseListing(await minervaText(listingUrl(path)));
  // On a platform whose games are ZIPs (`zipGames`: arcade's sets), a ZIP is the catalogue's file.
  const zips = Object.entries(MINERVA_PAGE_SETS).some(([slug, sets]) => sets.includes(path) && zipGames(slug));
  const loose = listing.files.filter((file) => file.id !== undefined && (zips ? !/\.(7z|rar)$/i.test(file.name) : !ARCHIVE.test(file.name)));
  if (loose.length === 0) throw new Error(`${path} lists no loose file`);
  const held = scan.sets[path]?.rows ?? {};
  const rows: Record<string, ScanRow> = {};
  const unread: typeof loose = [];
  for (const file of loose) {
    const row = held[String(file.id)];
    if (row !== undefined && row[0] === file.name && row[1] === file.size) rows[String(file.id)] = row;
    else unread.push(file);
  }
  scan.sets[path] = { listedAt: new Date().toISOString(), rows };
  // **In bulk where archive.org still answers for the mirrored item**: one `/metadata` call names every
  // file's size and SHA-1, the same bytes the mirror's torrent holds. A dark item answers none, and its
  // rows are read page by page.
  const mirrored = await mirroredFiles(path);
  let bulk = 0;
  for (const file of unread) {
    const known = mirrored.get(file.name);
    if (known === undefined) continue;
    rows[String(file.id)] = [file.name, file.size, known.size, known.sha1];
    bulk += 1;
  }
  let read = 0;
  let failed = 0;
  let lastSave = Date.now();
  for (const file of unread) {
    if (rows[String(file.id)] !== undefined) continue;
    if (Date.now() >= deadline) break;
    try {
      const digests = romPageDigests(await minervaText(`${DEFAULT_BASE.replace(/\/browse\/$/, "")}/rom?id=${file.id}`));
      // A page naming another file is not this row's: left unread, and asked again next time.
      if (digests !== null && digests.name === file.name) {
        rows[String(file.id)] = [file.name, file.size, digests.size, digests.sha1];
        read += 1;
      } else failed += 1;
    } catch {
      failed += 1;
    }
    if (Date.now() - lastSave > 60_000) {
      lastSave = Date.now();
      save();
    }
  }
  save();
  const left = loose.length - Object.keys(rows).length;
  log(`${path}: ${loose.length} loose files, ${bulk} from archive.org's item, ${read} pages read now, ${left} left${failed > 0 ? `, ${failed} unanswered` : ""}`);
  return left;
}

/**
 * The files of the archive.org item an `Internet Archive/<uploader>/<item>/…` set mirrors, by their name
 * in the set (the item's path below the set's folder), each with its size and SHA-1. Empty for another
 * library, a dark item (measured 2026-12-18: the European GameCube one is, the Asian one is not), or an
 * item that cannot be read.
 */
export async function mirroredFiles(path: string): Promise<Map<string, { size: number; sha1: string }>> {
  const found = new Map<string, { size: number; sha1: string }>();
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments[0] !== "Internet Archive" || segments.length < 3) return found;
  const below = segments.slice(3).map((segment) => `${segment}/`).join("");
  try {
    const response = await fetch(`https://archive.org/metadata/${encodeURIComponent(segments[2]!)}/files`, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) return found;
    const answer = (await response.json()) as { result?: Array<{ name?: unknown; size?: unknown; sha1?: unknown }> };
    for (const file of answer.result ?? []) {
      if (typeof file.name !== "string" || !file.name.startsWith(below)) continue;
      const size = Number(file.size);
      const sha1 = typeof file.sha1 === "string" ? file.sha1.toLowerCase() : "";
      if (Number.isSafeInteger(size) && size > 0 && /^[0-9a-f]{40}$/.test(sha1)) found.set(file.name.slice(below.length), { size, sha1 });
    }
  } catch {
    // Read page by page instead.
  }
  return found;
}

// Run, not imported (a test imports `scanSet`).
if (process.argv[1]?.endsWith("minerva-page-scan.ts")) {
  const [dir, minutes, ...named] = process.argv.slice(2);
  if (dir === undefined || minutes === undefined) {
    console.error("usage: node scripts/minerva-page-scan.ts <scan-dir> <minutes> [slug...]");
    process.exit(2);
  }
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + Number(minutes) * 60_000;
  const scan = readPageScan(dir);
  const slugs = named.length > 0 ? named : Object.keys(MINERVA_PAGE_SETS);
  const wanted = new Set(slugs.flatMap((slug) => MINERVA_PAGE_SETS[slug] ?? []));
  // A set no longer named is dropped, as a row no longer listed is.
  if (named.length === 0) for (const path of Object.keys(scan.sets)) if (!wanted.has(path)) delete scan.sets[path];
  for (const path of wanted) {
    if (Date.now() >= deadline) break;
    try {
      await scanSet(scan, path, deadline, () => writePageScan(dir, scan));
    } catch (caught) {
      // A set that cannot be listed today keeps what was read of it.
      console.log(`${path}: not read (${caught instanceof Error ? caught.message : String(caught)})`);
    }
  }
}
