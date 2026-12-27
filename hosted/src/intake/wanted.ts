// Platforms someone tried to use while their index was lost, so maintenance restores them first.
//
// A lost platform answers 503 (`CatalogueUnavailable`, ADR-0028) until phase 0 of a maintenance tick
// imports it again, and phase 0 used to take lost platforms in the sources' fixed order: measured live
// after an eviction, 69 platforms came back about one a minute, and a player asking for a PlayStation
// game waited behind sixty others. The 503 path records the platform here (one small KV write, safe on
// a viewer call), and phase 0 takes recorded platforms before the rest.

import type { KvService } from "../host.ts";

/** One small record: slug → when it was last asked for, epoch ms. */
export const WANTED_KEY = "maintain:v1:wanted";

/** A request older than this no longer jumps the queue. */
export const WANTED_FOR_MS = 60 * 60 * 1000;

async function read(kv: KvService, key = WANTED_KEY): Promise<Record<string, number>> {
  try {
    const raw = await kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [slug, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof at === "number" && Number.isFinite(at)) out[slug] = at;
    }
    return out;
  } catch {
    return {};
  }
}

/** Record that someone wanted these platforms now. Never throws: a 503 must still be answered. */
export async function noteWanted(kv: KvService, slugs: readonly string[], now = Date.now()): Promise<void> {
  if (slugs.length === 0) return;
  try {
    const record = await read(kv);
    for (const slug of slugs) record[slug] = now;
    for (const [slug, at] of Object.entries(record)) if (now - at > WANTED_FOR_MS) delete record[slug];
    await kv.put(WANTED_KEY, JSON.stringify(record));
  } catch {
    // Ordering only; the platform is still restored in its turn.
  }
}

/** The platforms asked for within the hour, most recent first. */
export async function wantedSlugs(kv: KvService, now = Date.now()): Promise<string[]> {
  const record = await read(kv);
  return Object.entries(record)
    .filter(([, at]) => now - at <= WANTED_FOR_MS)
    .sort((a, b) => b[1] - a[1])
    .map(([slug]) => slug);
}

/**
 * Platforms a client downloaded a game of: slug → when, epoch ms. The set index is rebuilt for these
 * first when many fall due together (`indexOrder` in `maintain.ts`): after an update made every index
 * due, Xbox, which the owner plays, came last, behind platforms nobody had opened.
 */
export const PLAYED_KEY = "maintain:v1:played";

/** A platform last played longer ago than this no longer goes first. */
export const PLAYED_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** How often one platform's time is written again: a download is one read, and a write an hour at most. */
const PLAYED_EVERY_MS = 60 * 60 * 1000;

/** Record that a client downloaded a game of this platform. Never throws: the download is answered regardless. */
export async function notePlayed(kv: KvService, slug: string, now = Date.now()): Promise<void> {
  try {
    const record = await read(kv, PLAYED_KEY);
    if (now - (record[slug] ?? 0) < PLAYED_EVERY_MS) return;
    record[slug] = now;
    for (const [other, at] of Object.entries(record)) if (now - at > PLAYED_FOR_MS) delete record[other];
    await kv.put(PLAYED_KEY, JSON.stringify(record));
  } catch {
    // Ordering only.
  }
}

/** The platforms played within `PLAYED_FOR_MS`, most recent first. */
export async function playedSlugs(kv: KvService, now = Date.now()): Promise<string[]> {
  const record = await read(kv, PLAYED_KEY);
  return Object.entries(record)
    .filter(([, at]) => now - at <= PLAYED_FOR_MS)
    .sort((a, b) => b[1] - a[1])
    .map(([slug]) => slug);
}
