// The Marketplace edition's record of a source plugin's lists (`stock.ts`, ADR-0128), and how a file of one is fetched.

import type { FetchCacheRequest, Host } from "../host.ts";
import { RememberedParse } from "../remembered.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { releaseFiles, StillPreparing } from "../intake/source-plugins.ts";
import { COPY_RELEASE, COPY_URL, NOT_HAD, type StockHead } from "./stock.ts";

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
  /** The source plugin the lists are from, which its copies are asked of. */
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

/** Every blob the record names, for what the cache keeps (`keep.ts`). */
export function stockRefs({ platforms }: StockRecord): string[] {
  return Object.values(platforms).flatMap(({ ref, extras }) => (extras === undefined ? [ref] : [ref, extras.ref]));
}

/** Whether the source plugin can get the games only a signed-in account may, as its newest list says. */
export async function signedIn(host: Pick<Host, "kv">): Promise<boolean> {
  const all = Object.values((await stockRecord(host))?.platforms ?? {});
  return all.length > 0 && all.reduce((newest, each) => (each.at > newest.at ? each : newest)).signedIn;
}

const MAX_RELEASE_BYTES = 512;

/**
 * The request that has Ether copy `copy:<set>/<path>` from the source plugin, which holds the file by then. It takes these
 * fields and no others. Throws {@link StillPreparing} while the source plugin downloads it, and its reason when it could not.
 */
export async function copyRequest(host: Host, url: string, libraryKey: string, name: string, timeoutMs: number): Promise<FetchCacheRequest> {
  const plugin = (await stockRecord(host))?.plugin;
  if (plugin === undefined) throw new Error("No source plugin has this copy now");
  const place = url.slice(COPY_URL.length);
  const id = `${COPY_RELEASE}${place}`;
  // Ether refuses a longer release id.
  if (utf8Encode(id).length > MAX_RELEASE_BYTES) throw new Error(`${name}: its place in the set is too long to ask for`);
  const files = await releaseFiles(host, { pluginRelease: { plugin, id } });
  if (files === "preparing") throw new StillPreparing(name, true);
  const [{ path } = {}] = files;
  if (path === undefined || path.startsWith(NOT_HAD)) throw new Error(path?.slice(NOT_HAD.length) ?? `${name}: the source plugin does not have it`);
  return { release: { plugin, id }, file: place.slice(place.lastIndexOf("/") + 1), libraryKey, name, timeoutMs } as unknown as FetchCacheRequest;
}
