// The Marketplace edition's side of the health page's census (`intake/health-census.ts`, ADR-0128) where a source plugin
// gives a platform's copies (`told`): how many of its games can be downloaded and from where, counted from its list
// (`stock.ts`), and from the TIC-80 website, which is this plugin's own.

import type { Host } from "../host.ts";
import { CENSUS_KEY, readCensus, type Access, type PlatformCensus } from "../intake/health-census.ts";
import { gameExternalId } from "../intake/items.ts";
import { publishKey, publishRevKey } from "../intake/publish.ts";
import { safeJson } from "../intake/request.ts";
import { INGEST_FORMAT } from "../sources/ingest.ts";
import { prebuiltTag } from "../sources/prebuilt.ts";
import type { IndexStore } from "../sources/store.ts";
import { NEEDS_BOTH, NEEDS_DEBRID, NEEDS_LOGIN, WITHOUT_DEBRID } from "./stock.ts";
import { stockOf } from "./stock-list.ts";
import { stockRecord } from "./stock-record.ts";

/** The one source a list never speaks of: this plugin's own. */
const TIC80 = "TIC-80";

/** The ids of the games the platform lists on devices. */
async function publishedIds(host: Host, slug: string): Promise<Set<string>> {
  const record = safeJson((await host.kv.get(publishKey(slug))) ?? "null") as { ids?: unknown } | null;
  return new Set(Array.isArray(record?.ids) ? record.ids.filter((id): id is string => typeof id === "string") : []);
}

type Counts = Pick<PlatformCensus, "listed" | "playable" | "login" | "debrid" | "locked"> & { by: Record<string, number> };

/** `held` is each game's bits, by its id as published; `sources` names them in their order. */
export function countGames(listed: number, held: Iterable<number>, sources: readonly string[]): Counts {
  const out: Counts = { listed, playable: 0, login: 0, debrid: 0, locked: 0, by: {} };
  for (const bits of held) {
    if (bits === 0) continue;
    if ((bits & (NEEDS_LOGIN | NEEDS_DEBRID | NEEDS_BOTH)) !== 0) {
      out.locked += 1;
      if ((bits & NEEDS_LOGIN) !== 0) out.login += 1;
      if ((bits & NEEDS_DEBRID) !== 0) out.debrid += 1;
      continue;
    }
    out.playable += 1;
    sources.forEach((source, at) => {
      if ((bits & (1 << at)) !== 0) out.by[source] = (out.by[source] ?? 0) + 1;
    });
  }
  return out;
}

/**
 * Count the first platform of `slugs`, those a source plugin gives the copies of, whose list, games or access changed
 * since it was counted: its slug, or null with none to count. One a call, and each is whole: the source plugin has done
 * the looking up. **Not one whose list has yet to come**, which would count as having no copies.
 */
export async function givenCensus(host: Host, store: IndexStore, slugs: readonly string[], access: Access, now: () => number, keep: readonly string[]): Promise<string | null> {
  const census = await readCensus(host.kv);
  const record = await stockRecord(host);
  for (const slug of slugs) {
    const own = slug === "tic-80";
    const entry = record?.platforms[slug];
    if (!own && entry === undefined) continue;
    const meta = await store.platform(slug);
    const on = own && access.enabled.includes("tic80");
    const basis = [meta?.builtAt ?? "", (await host.kv.get(publishRevKey(slug))) ?? "", entry?.file ?? "", access.debrid ? "debrid" : "", on ? "own" : ""].join("|");
    if (census[slug]?.basis === basis) continue;
    const published = await publishedIds(host, slug);
    const stock = own || entry === undefined ? null : await stockOf(host, slug);
    // Evicted: the next refresh fetches it again, and it is counted then.
    if (!own && entry !== undefined && stock === null) continue;
    const held = Object.entries(stock?.census() ?? {})
      .filter(([id]) => published.has(gameExternalId(slug, Number(id))))
      .map(([, bits]) => (access.debrid ? bits % WITHOUT_DEBRID : Math.floor(bits / WITHOUT_DEBRID)));
    const counts = on ? { ...countGames(published.size, [], []), playable: published.size, by: { [TIC80]: published.size } } : countGames(published.size, held, stock?.head.sources ?? []);
    const prebuilt = meta?.source.prebuilt ?? "";
    census[slug] = {
      ...counts,
      at: now(),
      signedIn: access.signedIn,
      hasDebrid: access.debrid,
      release: prebuilt === "" ? "" : prebuiltTag(meta?.format ?? INGEST_FORMAT),
      catalogueAt: prebuilt === "" ? (meta?.builtAt ?? "") : prebuilt,
      setIndex: stock === null || entry === undefined ? null : { at: new Date(entry.at).toISOString(), partial: false, archives: stock.head.archives },
      enabled: access.enabled,
      basis,
      // Without the torrent index of the full edition's own, which nothing here reads.
    } as unknown as PlatformCensus;
    for (const each of Object.keys(census)) if (!keep.includes(each)) delete census[each];
    await host.kv.put(CENSUS_KEY, JSON.stringify({ p: census }));
    return slug;
  }
  return null;
}
