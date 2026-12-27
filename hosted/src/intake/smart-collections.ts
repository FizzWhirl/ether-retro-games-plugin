// Ready-made "smart" collections, worked out in maintenance and read whole on request.
//
// RomM's smart collections are a user's saved filters; Argosy reads `GET /api/collections/smart`
// only for their names and rom ids (`RomMAutoCollection`) and shows each as a shelf. This adapter
// has no saved filters, so it offers lists built from what it already knows:
//
//   * **Top rated on <platform>**: the platform's {@link TOP_PER_PLATFORM} published games with the
//     highest LaunchBox community rating (the `average_rating` the routes serve, `toMetadatum`), from
//     the platform's metadata file in the built catalogue (`catalogue-metadata.ts`).
//   * **Top rated**: the {@link TOP_OVERALL} highest of those across every platform.
//
// **Published games only, so 1G1R holds.** A platform's candidates are the ids in its publish record
// (`publishedRecord`), which is what the listing and `roms/identifiers` serve; with 1G1R on, a
// regional variant the operator hid is not a candidate. Variants that are still published and
// resolve to one LaunchBox game are counted once, the first in catalogue order.
//
// **Never on a request.** Rating a platform means reading every shard of its metadata file: the whole
// file on a large platform. So a maintenance slice does it in pieces of {@link PIECE} games,
// resumable from a cursor in KV, and the request reads one KV
// record ({@link SMART_KEY}) holding every platform's short list (25 ids and ratings each, well
// under 100 KB for the whole library). A platform is redone only when what its list was made from
// moves: its catalogue build, its publish record (which moves with the 1G1R setting) or its
// metadata file ({@link smartStamp}).
//
// **What it cannot know.** LaunchBox's rating has no vote count (the build does not keep
// `CommunityRatingCount`), so a game rated 5.0 by a handful of voters ranks with a classic rated
// by thousands. Ties keep catalogue order.

import type { Host } from "../host.ts";
import { gameMetadata } from "../sources/catalogue-metadata.ts";
import type { IndexStore } from "../sources/store.ts";
import { publishRevKey, publishedRecord } from "./publish.ts";

/** Bump when the lists are computed differently, so every platform is redone once. */
export const SMART_VERSION = "2";
export const TOP_PER_PLATFORM = 25;
export const TOP_OVERALL = 50;
/** Games rated per step of a piece: one `gameMetadata`, so each shard is read once. */
export const PIECE = 500;

/** Every platform's finished list, in one record so a request is one KV read. */
export const SMART_KEY = "smartcol:v1:lists";

export function smartProgressKey(slug: string): string {
  return `smartcol:v1:progress:${slug}`;
}

/** One platform's list: `[gameId, rating]`, best first. Ratings are LaunchBox's 0–5. */
export interface SmartList {
  stamp: string;
  /** When the list was finished, ISO: RomM's `updated_at`. */
  at: string;
  top: Array<[number, number]>;
}

export interface SmartLists {
  platforms: Record<string, SmartList>;
}

interface Progress {
  stamp: string;
  at: number;
  /** `[gameId, rating, LaunchBox DatabaseID]`, best first. */
  top: Array<[number, number, number]>;
}

/** The finished lists, or none. Never throws: an unreadable record is an empty one. */
export async function readSmartLists(host: Pick<Host, "kv">): Promise<SmartLists> {
  try {
    const parsed = JSON.parse((await host.kv.get(SMART_KEY)) ?? "null") as SmartLists | null;
    if (parsed !== null && typeof parsed === "object" && parsed.platforms !== null && typeof parsed.platforms === "object") return parsed;
  } catch {
    // Rebuilt by the next maintenance slices.
  }
  return { platforms: {} };
}

/** The store a list is made from: the platform's meta, and its games' ids and titles. */
type SmartStore = Pick<IndexStore, "platform" | "searchTitles">;

/**
 * What a platform's list is made from, or null when it cannot be made (the platform has no metadata
 * file: the install built it itself).
 */
export async function smartStamp(host: Host, store: SmartStore, slug: string, builtAt: string): Promise<string | null> {
  const metadata = (await store.platform(slug))?.metadata?.ref;
  if (metadata === undefined) return null;
  const published = (await host.kv.get(publishRevKey(slug))) ?? "";
  return [SMART_VERSION, builtAt, published, metadata].join("|");
}

/** Whether a platform's list is missing or made from something that has since moved. */
export async function smartStale(host: Host, store: SmartStore, slug: string, builtAt: string, lists?: SmartLists): Promise<boolean> {
  const stamp = await smartStamp(host, store, slug, builtAt);
  if (stamp === null) return false;
  const held = (lists ?? (await readSmartLists(host))).platforms[slug];
  return held?.stamp !== stamp;
}

/**
 * Put a candidate into a best-first list of at most `limit`, once per LaunchBox game.
 *
 * Exact without remembering every game seen: a variant whose LaunchBox entry is already listed is a
 * duplicate, and one whose entry fell out of the list has the same rating as the one that fell out,
 * which is below the cut, so it cannot get back in.
 */
export function mergeTop(top: Array<[number, number, number]>, id: number, rating: number, entry: number, limit: number): void {
  if (!(rating > 0)) return;
  if (top.some((held) => held[2] === entry)) return;
  if (top.length >= limit && rating <= top[top.length - 1]![1]) return;
  let at = top.length;
  while (at > 0 && top[at - 1]![1] < rating) at -= 1;
  top.splice(at, 0, [id, rating, entry]);
  if (top.length > limit) top.length = limit;
}

/**
 * Work on one platform's list until it is finished or `stopAt` passes; at least one piece runs.
 *
 * `"skip"` when the platform cannot have one (no LaunchBox data, or no readable search lines), `"more"` when time ran out with the cursor saved, `"done"` when the list is written.
 */
export async function buildSmartPiece(
  host: Host,
  store: SmartStore,
  slug: string,
  builtAt: string,
  stopAt: number,
): Promise<"done" | "more" | "skip"> {
  const stamp = await smartStamp(host, store, slug, builtAt);
  if (stamp === null) return "skip";
  const titles = await store.searchTitles(slug);
  if (titles === null) return "skip";
  const published = await publishedRecord(host, slug);
  // A platform that never published shows its whole index (`romIdentifiers`), so all of it is eligible.
  const eligible = published === null ? null : new Set(published.map((id) => Number.parseInt(id.slice(id.lastIndexOf(".") + 1), 10)));

  let progress: Progress = { stamp, at: 0, top: [] };
  try {
    const held = JSON.parse((await host.kv.get(smartProgressKey(slug))) ?? "null") as Progress | null;
    if (held !== null && held.stamp === stamp && typeof held.at === "number" && Array.isArray(held.top)) progress = held;
  } catch {
    // Started again.
  }

  do {
    const piece = titles.slice(progress.at, progress.at + PIECE).filter((game) => eligible === null || eligible.has(game.id));
    if (piece.length > 0) {
      const rated = await gameMetadata(host, store as IndexStore, piece.map((game) => ({ id: game.id, platformSlug: slug })), { strict: true }).catch(async (caught: unknown) => {
        // The pieces before it are kept; the next run reads this one again.
        await host.kv.put(smartProgressKey(slug), JSON.stringify(progress));
        throw caught;
      });
      for (const game of piece) {
        const record = rated.get(game.id)?.launchbox;
        if (record?.rating !== undefined) mergeTop(progress.top, game.id, record.rating, Number(record.id) || -game.id, TOP_PER_PLATFORM);
      }
    }
    progress.at = Math.min(titles.length, progress.at + PIECE);
  } while (progress.at < titles.length && Date.now() < stopAt);

  if (progress.at < titles.length) {
    await host.kv.put(smartProgressKey(slug), JSON.stringify(progress));
    return "more";
  }
  const lists = await readSmartLists(host);
  lists.platforms[slug] = { stamp, at: new Date().toISOString(), top: progress.top.map(([id, rating]) => [id, rating]) };
  await host.kv.put(SMART_KEY, JSON.stringify(lists));
  await host.kv.delete(smartProgressKey(slug));
  return "done";
}

/** Drop the lists of platforms no longer served, so a removed source leaves no shelf behind. */
export async function pruneSmartLists(host: Host, keep: ReadonlySet<string>): Promise<void> {
  const lists = await readSmartLists(host);
  const gone = Object.keys(lists.platforms).filter((slug) => !keep.has(slug));
  if (gone.length === 0) return;
  for (const slug of gone) delete lists.platforms[slug];
  await host.kv.put(SMART_KEY, JSON.stringify(lists));
}
