// Which sources this build may use, and how an operator turns them on.
//
// ## Two roles
//
// - An **indexer** answers "which sets exist for this platform". Internet Archive search, the
//   r-Roms megathread (`sources/rroms.ts`), NoPayStation's catalogue and Minerva's listings are
//   indexers.
// - A **provider** delivers bytes for an indexed entry. Internet Archive and NoPayStation serve
//   HTTP downloads this plugin hashes and checks against the DAT. Minerva's entries are torrent
//   members, delivered by Ether's own debrid as a `release` source, which this plugin never holds
//   and so cannot verify.
//
// The r-Roms megathread is an indexer only: it names Internet Archive items and Minerva sets and
// delivers nothing itself, so it is a toggle here but never a `PlaybackProvider`. Its toggle
// decides whether Internet Archive discovery reads it and whether Minerva has any sets at all.
//
// A key that does not build is **reported**, never silently dropped. An operator who enabled a
// source and got nothing has no way to tell "no matches" from "it never loaded".

import type { Host } from "../host.ts";
import type { Candidate } from "./archiveorg.ts";
import { ArchiveOrgProvider } from "./archiveorg.ts";
import { Tic80Provider } from "./tic80.ts";
// @full-only
import { EnRomsProvider } from "./enroms.ts";
import { MinervaProvider } from "./minerva.ts";
import { NoPayStationProvider } from "./nopaystation.ts";
import { PicowesomeProvider } from "./picowesome.ts";
import { KEY as RROMS_KEY, RRomsIndexer } from "../sources/rroms.ts";
import { prebuiltMinervaDigests } from "../sources/minerva-digests.ts";
import { prebuiltBase } from "../sources/prebuilt.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
import { INGEST_FORMAT } from "../sources/ingest.ts";
// @end-full

/**
 * What a provider must offer to be searched for a file.
 *
 * The three methods are optional because providers genuinely differ in what they can
 * attest, and the resolver skips a tier a provider cannot answer rather than asking and
 * getting nothing:
 *
 * - **`verified`** — the provider publishes digests for its files, so a match needs no
 *   download. Only archive.org does.
 * - **`candidates`** — files offered by name, to download and hash. A catalogue row and a
 *   directory listing both fit this, and neither can do better.
 * - **`wrappers`** — archives that may *contain* the file. Only a provider that lists
 *   archives can answer.
 *
 * `Candidate` is the low common shape — a URL, a name, a size and whatever digests the
 * provider has, possibly none — which is what lets one resolver consume all three.
 */
export interface PlaybackProvider {
  readonly key: string;
  readonly label: string;
  verified?(
    title: string,
    /** `alt`: other trusted sources' SHA-1s for the same file, any of which verifies (`Expected.alt`). */
    expected: { sha1: string; crc32: string; size: number | null; alt?: readonly string[] },
    /** `deadlineAt` bounds the provider's metadata reads against a viewer-path deadline. */
    options: { optical?: boolean; wanted?: string; deadlineAt?: number },
  ): Promise<Candidate | null | undefined>;
  candidates?(
    title: string,
    wanted: string,
    options: { optical?: boolean; limit?: number; deadlineAt?: number },
  ): Promise<Candidate[]>;
  /** `wanted` is the file asked for and `platformSlug` its platform, for a provider that names its archive from them (En-ROMs). */
  wrappers?(
    title: string,
    options: { optical?: boolean; deadlineAt?: number; wanted?: string; platformSlug?: string },
  ): Promise<Candidate[]>;
  /** Whether it can hold a platform at all. Absent means it might. */
  covers?(platformSlug: string): boolean;
  /**
   * Whether it is known to hold this file, which only a job's download reaches (an archive the file
   * is in). A play answers such a file pending, so the job fetches it, rather than "no source".
   */
  holds?(platformSlug: string, part: { rom: string; crc32: string; kind?: string }): boolean;
}

/** One provider the build can construct. */
export type ProviderFactory = (host: Host, settings: Record<string, unknown>) => PlaybackProvider;

/** The bundled provider: always loadable, needs no configuration. */
export const BUILTIN: Record<string, ProviderFactory> = {
  archive_org: (host) => new ArchiveOrgProvider(host),
};

/**
 * Providers that are optional. NoPayStation reads a published catalogue, the TIC-80 website the DAT
 * the catalogue was built from; Minerva answers from the
 * sets the r-Roms index names (passed in by `loadProviders`, empty when r-Roms is off).
 */
export const OPTIONAL: Record<string, ProviderFactory> = {
  // @full-only
  nopaystation: (host) => new NoPayStationProvider(host),
  // @end-full
  tic80: (host) => new Tic80Provider(host),
  // @full-only
  minerva: (host, settings) =>
    new MinervaProvider(host, settings.rroms === false ? async () => [] : minervaSetsFromRRoms(host), {
      // The catalogue build's harvested page SHA-1s (`minerva-digests.ts`), read when an index is built.
      digests: prebuiltMinervaDigests(host, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT),
      discSets: async () =>
        settings.rroms === false
          ? []
          : ((await new RRomsIndexer(host).load())?.sets ?? []).filter((set) => set.host === "minerva" && isDiscPlatform(set.slug)).map((set) => set.id),
    }),
  // @end-full
};

// @full-only
/** Minerva's set paths for a platform, from the stored r-Roms index. No network: a job builds the index. */
function minervaSetsFromRRoms(host: Host): (platformSlug: string) => Promise<string[]> {
  const indexer = new RRomsIndexer(host);
  return async (platformSlug) => {
    const sets = await indexer.setsFor(platformSlug, "minerva");
    // An index that could not be read is not "no sets": say why, so the resolve's reason does.
    if (sets.length === 0 && indexer.problem !== null) throw new Error(indexer.problem);
    return sets.map((set) => set.id);
  };
}

// @end-full
/** What a load produced, and what it could not. */
export interface LoadedProviders {
  providers: PlaybackProvider[];
  /** One message per provider that was enabled and did not build. */
  errors: string[];
}

/**
 * Build the providers an operator enabled.
 *
 * `enabled` unset means `archive_org` alone. The settings path always passes an explicit list
 * built from the toggles; this default only answers a caller that passes none.
 */
export function loadProviders(
  host: Host,
  options: {
    enabled?: string[] | null;
    settings?: Record<string, unknown> | null;
  } = {},
): LoadedProviders {
  const enabled = options.enabled ?? null;
  const all = options.settings ?? {};
  // A null `enabled` means the caller wants the bundled provider alone. The settings path
  // always passes an explicit list, built from the toggles.
  const wanted = enabled === null ? ["archive_org"] : enabled;

  const providers: PlaybackProvider[] = [];
  const errors: string[] = [];

  for (const key of wanted) {
    // @full-only
    // An indexer, not a provider: its toggle is read below, it delivers nothing.
    if (key === RROMS_KEY) continue;
    // @end-full
    const factory = BUILTIN[key] ?? OPTIONAL[key];
    if (factory === undefined) {
      // Named but unknown. Reported rather than skipped: a typo in settings otherwise
      // looks exactly like a provider with no matches.
      errors.push(`no provider named ${key}`);
      continue;
    }
    const configured = all[key];
    const settings: Record<string, unknown> = {
      ...(typeof configured === "object" && configured !== null ? (configured as Record<string, unknown>) : {}),
      // @full-only
      rroms: enabled === null || enabled.includes(RROMS_KEY),
      // @end-full
    };
    try {
      providers.push(factory(host, settings));
      // En-ROMs is an archive.org item behind the same account, so it comes with Internet Archive
      // and has no toggle of its own (ADR-0091); so is PICOwesome's PICO-8 collection (ADR-0094).
      // @full-only
      if (key === "archive_org") providers.push(new EnRomsProvider(), new PicowesomeProvider(host));
      // @end-full
    } catch (caught) {
      errors.push(`${key}: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
  }

  return { providers, errors };
}

/**
 * Providers in the order they should be asked: the ones whose bytes this plugin downloads and
 * verifies first, Minerva — streamed by Ether's debrid, never checked against the DAT — last.
 */
export function orderProviders(providers: readonly PlaybackProvider[]): PlaybackProvider[] {
  const rank = (key: string): number => {
    // @full-only
    // Names its file exactly from the DAT and answers nothing else, so it is asked before a search
    // whose archives could fill the resolver's candidate limit.
    if (key === "enroms" || key === "picowesome") return -1;
    // @end-full
    if (key === "archive_org") return 0;
    // @full-only
    if (key === "nopaystation") return 1;
    if (key === "minerva") return 8;
    // @end-full
    return 5;
  };
  return [...providers].sort((a, b) => rank(a.key) - rank(b.key));
}
