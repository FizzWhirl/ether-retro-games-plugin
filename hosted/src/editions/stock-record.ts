// The Marketplace edition's record of a source plugin's lists (`stock.ts`, ADR-0128).

import type { Host } from "../host.ts";
import { indexerChoice } from "../intake/play.ts";
import { sourcePluginIds } from "../intake/source-plugins.ts";
import { PLUGIN_ID } from "../library.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import { RememberedParse } from "../remembered.ts";
import type { StockHead } from "./stock.ts";

/** One key: the lists held, by platform. Rebuilt from the source plugin whenever it is missing. */
export const STOCK_KEY = "stock:v1";

/** A list as the release names it, and where it is kept. */
export interface HeldFile {
  file: string;
  ref: string;
}

export interface PlatformStock extends HeldFile {
  extras?: HeldFile;
  signedIn: boolean;
  /** When this list was first fetched. */
  at: number;
  /** Times the cache had let go of it: what was published meanwhile did without it, and is published again. */
  again?: number;
}

export interface StockRecord {
  /** The source plugin the lists are from, which its torrents' checksums are asked of. */
  plugin: string;
  /** Where its copies and torrents come from, as the newest list says ({@link StockHead}). */
  from?: StockHead["from"];
  platforms: Record<string, PlatformStock>;
}

const records = new RememberedParse<StockRecord | null>((raw) => {
  try {
    const parsed = JSON.parse(raw) as Partial<StockRecord> | null;
    return typeof parsed?.plugin === "string" && parsed.platforms !== null && typeof parsed.platforms === "object" ? (parsed as StockRecord) : null;
  } catch {
    return null;
  }
});

/** What is held, or null with no source plugin's lists. Shared: a caller must not change it. */
export async function stockRecord(host: Pick<Host, "kv">): Promise<StockRecord | null> {
  const raw = await host.kv.get(STOCK_KEY);
  return raw === null ? null : records.of(STOCK_KEY, raw);
}

/** Whether the owner has a source plugin that gives lists, or its first are on their way. */
export async function given(host: Host): Promise<boolean> {
  if ((await stockRecord(host)) !== null) return true;
  if (asked === null || asked.of !== host.kv || Date.now() - asked.at > ASKED_FOR_MS) {
    const ids = await sourcePluginIds(host, (await indexerChoice(host)).skip).catch((): string[] => []);
    asked = { of: host.kv, at: Date.now(), given: ids.includes(`plugin:${PLUGIN_ID}-sources`) };
  }
  return asked.given;
}

/** What Ether last said of the source plugin, since a page of games asks for each of them. */
let asked: { of: unknown; at: number; given: boolean } | null = null;
const ASKED_FOR_MS = 3_000;

/**
 * Whether a platform's copies are the ones a source plugin gives. Until its list has come, a whole index of this
 * plugin's own still answers, so that installing a source plugin takes nothing off a list.
 */
export async function told(host: Host, slug: string): Promise<boolean> {
  if ((await stockRecord(host))?.platforms[slug] !== undefined) return true;
  return (await new CollectionIndexer(host.kv).readiness(slug)) !== "complete" && (await given(host));
}

/** Every blob the record names, for what the cache keeps (`keep.ts`). */
export function stockRefs({ platforms }: StockRecord): string[] {
  return Object.values(platforms).flatMap(({ ref, extras }) => (extras === undefined ? [ref] : [ref, extras.ref]));
}
