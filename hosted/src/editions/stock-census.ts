// The Marketplace edition's side of the health page's census (`intake/health-census.ts`, ADR-0128): how many of a
// platform's games can be downloaded and from where, counted from the list a source plugin gives (`stock.ts`) and from
// the TIC-80 website, which is this plugin's own.

import type { Host, KvService } from "../host.ts";
import type { Access, CensusSource, PlatformCensus } from "../intake/health-census.ts";
import { gameExternalId } from "../intake/items.ts";
import { indexerChoice } from "../intake/play.ts";
import { providerOptions } from "../intake/provider-options.ts";
import { publishKey, publishRevKey } from "../intake/publish.ts";
import { sourcePluginIds } from "../intake/source-plugins.ts";
import { safeJson } from "../intake/request.ts";
import { SOURCE_TOGGLES } from "../settings.ts";
import { INGEST_FORMAT } from "../sources/ingest.ts";
import { prebuiltTag } from "../sources/prebuilt.ts";
import type { IndexStore } from "../sources/store.ts";
import { NEEDS_BOTH, NEEDS_DEBRID, NEEDS_LOGIN, WITHOUT_DEBRID } from "./stock.ts";
import { stockOf } from "./stock-list.ts";
import { signedIn, stockRecord } from "./stock-record.ts";

/** The full edition's key: the page reads one shape. */
const CENSUS_KEY = "health:v2:census";

const TIC80 = "TIC-80";
/** The source this plugin has itself; the others are named by the list they are in. */
export const CENSUS_SOURCES: readonly CensusSource[] = [TIC80];

export async function readCensus(kv: KvService): Promise<Record<string, PlatformCensus>> {
  try {
    return (JSON.parse((await kv.get(CENSUS_KEY)) ?? "{}") as { p?: Record<string, PlatformCensus> } | null)?.p ?? {};
  } catch {
    return {};
  }
}

/** What the install has now. Throws when Ether will not say, so no platform is counted on a guess. */
export async function accessOf(host: Host): Promise<Access> {
  const policy = (await host.sources?.resolve({ kind: "debrid" })) as { enabled?: unknown } | null | undefined;
  const enabled = (await providerOptions(host)).enabled ?? SOURCE_TOGGLES.map(({ key }) => key);
  return { signedIn: await signedIn(host), debrid: policy?.enabled === true, enabled };
}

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
 * Count the first platform of `slugs` whose list, games or access changed since it was counted. One a call, and each
 * is whole: the source plugin has done the looking up. **Not one whose list has yet to come**, which would count as
 * having no copies; with no source plugin at all, that is what it has.
 */
export async function censusStep(
  host: Host,
  store: IndexStore,
  slugs: readonly string[],
  _stopAt: number,
  now: () => number = Date.now,
  keep: readonly string[] = slugs,
): Promise<{ outcome: "done" | "more" | "idle"; slug?: string }> {
  const census = await readCensus(host.kv);
  const access = await accessOf(host);
  const record = await stockRecord(host);
  const alone = record === null && (await sourcePluginIds(host, (await indexerChoice(host)).skip)).length === 0;
  for (const slug of slugs) {
    const own = slug === "tic-80";
    const entry = record?.platforms[slug];
    if (!own && !alone && entry === undefined) continue;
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
    return { outcome: "done", slug };
  }
  return { outcome: "idle" };
}
