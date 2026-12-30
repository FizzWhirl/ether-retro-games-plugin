// Which sources the owner has enabled, as the provider registry takes them.

import { LISTING } from "../edition.ts";
import type { Host } from "../host.ts";
import { fetchedByJob, jobFetches } from "../limits.ts";
import { readShelf } from "../sources/source-plugins.ts";
import { enabledSources } from "../settings.ts";

/** Whether a job may download a file of this size: in the listing package, by the source plugin's limit. */
export async function decidingFetches(host: Host, platformSlug: string, size: number | null | undefined): Promise<boolean> {
  const limit = LISTING ? (await readShelf(host, platformSlug))?.download : undefined;
  return limit === undefined ? await jobFetches(host, size) : fetchedByJob(size, limit);
}

/**
 * The sources whose stored index a listing decides from. In the listing package that index is the source
 * plugins' (`source-index.ts`), whichever sources they read.
 */
export async function decidingSources(host: Host): Promise<string[] | undefined> {
  return LISTING ? ["archive_org", "minerva", "rroms"] : (await providerOptions(host)).enabled;
}

export async function providerOptions(host: Host): Promise<{
  enabled?: string[];
  settings: Record<string, unknown>;
}> {
  if (host.settings === undefined) return { settings: {} };
  let all: Record<string, unknown>;
  try {
    const raw: unknown = await host.settings.get();
    // A host may answer `undefined` for "nothing configured", which is not an error.
    all = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  } catch {
    return { settings: {} };
  }
  // Reading the toggles lives in `settings.ts`, which knows both the flat keys the schema declares
  // today and the nested ones it used to declare — see that file for why the shape changed.
  return { enabled: enabledSources(all), settings: {} };
}
