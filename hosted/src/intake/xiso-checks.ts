// Every indexed XISO read by range once, before a listing names it (ADR-0070, amended 2026-12-18).
//
// A game is listed as its XISO from the set index's name alone, and the header was read only when the
// game was downloaded (`prepareListedCopy`). So an image that is no Xbox game was listed until someone
// tried it: live, one was a 61 MB `.iso` whose root holds a
// dashboard update and no `default.xbe`. Maintenance now reads each indexed XISO's header (`readXiso`:
// the volume descriptor, `default.xbe`, its certificate; three or four ranged reads of a few KiB) a few
// a slice, and the listing passes by one refused. The same read judges the certificate's game regions
// against the regions the image's own name carries (`wrongRegion`): `Blinx - The Time Sweeper (USA)` in
// `007-from-russia-with-love-usa` is a PAL build, and a listing matches an image to a release by that
// name. The download judges it again against the game. A verdict is kept by the image's SHA-1, which
// names its bytes, so an image is read once whatever set or index build lists it.

import type { Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, itemFileUrl } from "../providers/collections.ts";
import { BlobStore } from "../sources/blob.ts";
import { noteFailures, type FailureNote } from "../sources/health-log.ts";
import { readRange } from "../sources/ranged-zip.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { restrictedItems } from "../sources/restricted.ts";
import { xisoSets } from "../sources/trusted.ts";
import { readXiso, wrongRegion, xisoStem } from "../sources/xiso.ts";

/**
 * Verdicts by image SHA-1: 1 an Xbox disc of its name's regions, 0 refused. About 1,100 images, 50 KB;
 * maintenance's alone. v2: v1's verdicts judged no region.
 */
export const XISO_CHECKED_KEY = "xiso:v2:checked";
/** The refused images' SHA-1s alone, which a listing reads: a few, not the 50 KB of verdicts. */
export const XISO_REFUSED_KEY = "xiso:v2:refused";

/** When headers are next read (epoch ms), after a call that could read none. */
export const XISO_DUE_KEY = "xiso:v2:due";
/** How long after such a call: each took 8 s of every 15 s maintenance slice, for ever. */
export const XISO_RETRY_MS = 6 * 60 * 60 * 1000;

async function verdicts(kv: KvService): Promise<Record<string, 0 | 1>> {
  try {
    const parsed: unknown = JSON.parse((await kv.get(XISO_CHECKED_KEY)) ?? "{}");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, 0 | 1>) : {};
  } catch {
    return {};
  }
}

/** The images maintenance read and found no Xbox game in, by SHA-1. Unread is not refused. */
export async function refusedXisos(kv: KvService): Promise<Set<string>> {
  try {
    const parsed: unknown = JSON.parse((await kv.get(XISO_REFUSED_KEY)) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((sha1): sha1 is string => typeof sha1 === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * One indexed image's verdict: an Xbox disc (`readXiso`) whose certificate fits the regions its own
 * name carries (`wrongRegion`), or why not.
 */
export async function xisoVerdict(
  read: Parameters<typeof readXiso>[0],
  image: { name: string; size: number },
): Promise<{ ok: true } | { ok: false; why: string }> {
  const disc = await readXiso(read, image.size);
  if (!disc.ok) return disc;
  const base = image.name.slice(image.name.lastIndexOf("/") + 1);
  const why = wrongRegion(disc.facts, { title: xisoStem(base), rom: base });
  return why === null ? { ok: true } : { ok: false, why };
}

export interface XisoCheckRun {
  /** Headers read in this call. */
  checked: number;
  /** Of them, refused, with why: `<set>/<name>: <why>`. */
  refused: string[];
  /** Indexed XISOs still unread. */
  left: number;
}

/**
 * Read unread XISO headers until `deadlineAt`, one at least. Null when no platform's complete index
 * files an XISO, or every one is read. A header that cannot be read (archive.org unreachable) is left
 * for a later call, not refused; when none can be read, that call waits {@link XISO_RETRY_MS}. **An item only
 * signed-in users may read is passed by without an account** (`restrictedItems`), and read once one is saved.
 */
export async function checkIndexedXisos(host: Host, deadlineAt: number, now: () => number = Date.now): Promise<XisoCheckRun | null> {
  if (now() < Number((await host.kv.get(XISO_DUE_KEY)) ?? "0")) return null;
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const known = await verdicts(host.kv);
  const unread = [];
  for (const slug of ["xbox"]) {
    const sets: string[] = [];
    const [restricted, signedIn] = [await restrictedItems(host.kv), await accountConfigured(host).catch(() => false)];
    for (const set of await xisoSets(host, slug)) if (signedIn || !restricted.has(set)) sets.push(set);
    if (sets.length === 0) continue;
    for (const image of await indexer.allDiscImages(slug, blobs)) {
      if (!sets.includes(image.identifier) || typeof image.sha1 !== "string" || image.sha1 === "") continue;
      if (known[image.sha1.toLowerCase()] === undefined) unread.push({ ...image, slug });
    }
  }
  if (unread.length === 0) return null;
  const run: XisoCheckRun = { checked: 0, refused: [], left: unread.length };
  let slowest = 0;
  let tried = 0;
  // The refused images, for the health page: a header check that refuses an image keeps it unlisted.
  const notes: FailureNote[] = [];
  for (const image of unread) {
    if (tried > 0 && now() + slowest > deadlineAt) break;
    tried += 1;
    const began = now();
    const url = itemFileUrl(image.identifier, image.name);
    const verdict = await xisoVerdict((offset, length) => readRange(host, url, offset, length), image).catch(() => null);
    slowest = Math.max(slowest, now() - began);
    if (verdict === null) continue;
    known[image.sha1!.toLowerCase()] = verdict.ok ? 1 : 0;
    run.checked += 1;
    run.left -= 1;
    if (!verdict.ok) {
      run.refused.push(`${image.identifier}/${image.name}: ${verdict.why}`);
      notes.push({ platform: image.slug, source: "archive.org sets", reason: "header check refused", sample: image.name.slice(image.name.lastIndexOf("/") + 1) });
    }
  }
  if (run.checked === 0) await host.kv.put(XISO_DUE_KEY, String(now() + XISO_RETRY_MS));
  else {
    await host.kv.put(XISO_CHECKED_KEY, JSON.stringify(known));
    const refused = Object.keys(known).filter((sha1) => known[sha1] === 0);
    await host.kv.put(XISO_REFUSED_KEY, JSON.stringify(refused));
  }
  await noteFailures(host.kv, notes);
  return run;
}
