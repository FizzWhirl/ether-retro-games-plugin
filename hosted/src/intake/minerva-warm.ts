// Minerva's listings, fetched by maintenance before a play needs them.
//
// **Why.** A play answers from Minerva only with the platform's listing already stored: a playback
// resolve never fetches one (`ensureIndex({fetch: false})`, a listing is up to 8 MB and a minute), so the first
// plays of a platform went to archive.org and its `prepare-item` job, and only that job fetched the
// listing. Measured 2026-11-23 on Ether v0.3.18: listings stored for 17 of 73 platforms, and a
// PlayStation disc set skipped the debrid ("the listings for psx are fetched by a job") and was still
// preparing from archive.org after five minutes, where large N64 games the debrid held played in 4–8 s.
//
// One platform per maintenance slice, as the set index is: it is network work inside a budgeted tick.

import type { Host } from "../host.ts";
import { mayPass } from "../sources/retry-wait.ts";
import { DEFAULT_TTL_MS, isMinerva, LISTING_TTL_MS, TORRENT_FETCH_MS } from "../providers/minerva.ts";
import { recount } from "./health-census.ts";
import { loadProviders } from "../providers/registry.ts";
import { enabledSources, readSettings } from "../settings.ts";
import { clearFailure, noteFailure } from "../sources/health-log.ts";

/**
 * How long a slice goes on starting fetches. A listing takes 1 to 60 s, and what it leaves for no time (its
 * DAT, its torrent) the next slice reads, the listing being stored. A disc set whose DAT names no files
 * needs its torrent too, which is fetched only with `TORRENT_FETCH_MS` left. At 8 s, the same as that
 * reserve, a disc set's torrent was never fetched: on the test
 * instance (0.60.38, 2026-12-05) every slice read Wii's listing, stopped before its torrent, stored
 * nothing and counted that as work, so maintenance ran a slice every three seconds.
 */
export const MINERVA_WARM_MS = TORRENT_FETCH_MS + 4_000;

/** How long a platform whose fetch stored nothing waits before it is tried again. */
export const MINERVA_RETRY_MS = 6 * 60 * 60 * 1000;

/** When a platform's sets are read next (epoch ms); absent while they are due or being read. */
export function minervaDueKey(slug: string): string {
  return `minerva:due:v1:${slug}`;
}

/**
 * Read the sets of the first platform due: one never read, or read {@link LISTING_TTL_MS} ago. Returns
 * the platform worked on, whether its sets are all read and whether the call got anywhere (`progressed`),
 * or null when there was nothing to do. A call that got nowhere is not work for maintenance to continue
 * for, and its platform waits {@link MINERVA_RETRY_MS} so the next tick goes on to another.
 *
 * One listing may take a minute (`listingPage`), so a call can pass `deadlineAt` by that much; it starts
 * nothing after it.
 */
export async function warmMinervaListing(
  host: Host,
  slugs: readonly string[],
  deadlineAt: number,
  now: () => number = Date.now,
): Promise<{ slug: string; done: boolean; progressed: boolean; note: string } | null> {
  const enabled = enabledSources(await readSettings(host));
  const minerva = loadProviders(host, { enabled, settings: {} }).providers.find(isMinerva);
  if (minerva === undefined) return null;
  for (const slug of slugs) {
    if (now() >= deadlineAt) return null;
    const due = Number((await host.kv.get(minervaDueKey(slug))) ?? NaN);
    // A time further off than one refresh is no time this wrote (a clock set back).
    if (Number.isFinite(due) && now() < due && due - now() <= LISTING_TTL_MS) continue;
    let paths: string[];
    try {
      paths = await minerva.setsFor(slug);
    } catch {
      continue;
    }
    if (paths.length === 0) {
      await host.kv.put(minervaDueKey(slug), String(now() + MINERVA_RETRY_MS));
      // Most platforms have none (computers, arcades): nothing failed.
      await clearFailure(host.kv, slug, "Minerva index");
      continue;
    }
    const { index, reasons, needsFetch, advanced } = await minerva.ensureIndex(slug, { deadlineAt, mustAdvance: true });
    const done = needsFetch !== true;
    const files = index?.files.length ?? 0;
    if (done) {
      // Whether the sets were read: an old index is answered when none could be.
      const recent = index !== null && now() - Date.parse(index.builtAt) < DEFAULT_TTL_MS;
      // One built while a server was failing (`unread`) lacks what it did not answer, and is tried again sooner.
      const read = recent && index.unread !== true;
      const wait = !read ? MINERVA_RETRY_MS : index.unreadable.length > 0 ? DEFAULT_TTL_MS : LISTING_TTL_MS;
      await host.kv.put(minervaDueKey(slug), String(now() + wait));
      if (read) {
        await clearFailure(host.kv, slug, "Minerva index");
      } else {
        await noteFailure(host.kv, {
          platform: slug,
          source: "Minerva index",
          reason: "not built",
          sample: (reasons.find(mayPass) ?? reasons[0] ?? "").replace(/^minerva: /, ""),
          until: now() + MINERVA_RETRY_MS,
        });
      }
      if (recent) {
        // An index already up to date is no work: on to the next platform.
        if (advanced === undefined) continue;
        await recount(host.kv, slug);
      }
    }
    const progressed = done || (advanced ?? 0) > 0;
    // **A platform that got nowhere steps aside**, or every platform after it waits for ever.
    if (!progressed) await host.kv.put(minervaDueKey(slug), String(now() + MINERVA_RETRY_MS));
    return { slug, done, progressed, note: `minerva ${slug}: ${files} file(s)${reasons.length > 0 ? ` (${reasons[0]!.slice(0, 120)})` : ""}` };
  }
  return null;
}
