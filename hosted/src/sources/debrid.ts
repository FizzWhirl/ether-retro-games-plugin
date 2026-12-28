// Debrid availability, asked rather than assumed.
//
// A `release` source is a magnet: this plugin never holds those bytes, Ether streams them through
// whatever the operator has configured — a debrid account, or a local torrent client. A Minerva
// result therefore raises a question the plugin could not otherwise answer: **is that
// torrent already cached?** A cached release starts playing; an uncached one waits for the debrid
// to fetch it, and a release nobody seeds never plays at all.
//
// Ether answers it, and the answer is already signed: `host.sources.resolve({kind:
// "debrid_check"})` runs `debrid.CheckCached` over the hashes and returns `SourceCandidate.cached`
// per hash. Verified against the pinned release (`internal/plugins/wasm/js.go` exposes
// `sources.resolve`; `internal/plugins/host_kinds.go` requires `permissions.sources: "search"` and
// the `kind_resolver` capability, which this plugin has).
//
// ## Why the failure modes all mean "not checked" rather than an error
//
// The check is an enhancement to an answer that already works. A host too old to expose the
// service, an operator who has not granted `sources`, and a debrid that is down all have the same
// consequence for the client: we do not know, so we must not claim either way. Every one of them
// returns "not checked" with the reason, and the caller says so out loud instead of silently
// ranking on nothing.

import type { Host } from "../host.ts";

/**
 * The `maxBytes` a debrid release above this size carries, so Ether streams it at once and checks
 * its digest as the bytes pass, rather than reading the whole file into its cache inside one 30 s
 * open (`kindstream.applyDigests`, v0.3.18 `140d366`: a source larger than its `maxBytes` streams
 * behind `verifyingByteSource`). A file of this size or less is still read whole and checked first.
 * The debrid's own figure: it serves a small file in 1 to 2 s (ADR-0034), far quicker than
 * archive.org's rate.
 */
export const STREAM_VERIFIED_ABOVE = 16 * 1024 * 1024;

/** One candidate, as Ether's `core.SourceCandidate` serialises it. */
export interface SourceCandidate {
  infoHash?: string;
  magnet?: string;
  nzbRef?: string;
  fileIndex?: number;
  title?: string;
  size?: number;
  seeders?: number;
  /** Settled by the operator's debrid: the bytes are already held. */
  cached?: boolean;
}

/** What the check could establish. */
export interface Availability {
  /** False when nothing could be asked, so a caller must not read {@link cached} as "none". */
  checked: boolean;
  /**
   * Upper-cased hashes the debrid is known to hold already. **One left out is not known to be uncached**:
   * Real-Debrid, AllDebrid and Debrid-Link have no such check (`CheckCached` is `ErrUnsupported`,
   * Ether v0.4.2), and Ether answers their torrents, and a throttled service's, as it answers an uncached one.
   */
  cached: Set<string>;
  /** Why the check could not run, for the answer's `reasons`. Empty when it ran. */
  reason: string;
}

/** How many hashes one check will ask about; a resolve offers three candidates. */
const MAX_HASHES = 20;

/**
 * Which of these info hashes the operator's debrid already holds.
 *
 * `host.sources` is read defensively because `Host` is this plugin's view of an object Ether
 * builds: the service is always in the guest prelude, so its presence proves nothing about the
 * permission, and only the call itself can.
 */
export async function cachedHashes(host: Host, hashes: string[]): Promise<Availability> {
  const wanted = [...new Set(hashes.map((hash) => hash.trim().toUpperCase()).filter((hash) => hash !== ""))];
  if (wanted.length === 0) {
    return { checked: false, cached: new Set(), reason: "no info hash was offered, so nothing could be checked" };
  }
  const service = host.sources;
  if (service === undefined || typeof service.resolve !== "function") {
    return {
      checked: false,
      cached: new Set(),
      reason: "this host cannot check debrid availability, so it is unknown rather than assumed",
    };
  }

  let candidates: SourceCandidate[];
  try {
    // `unknown` on the `Host` type, because Ether serialises `core.SourceCandidate` through and
    // this module only reads `infoHash` and `cached`. Coerced here rather than trusted.
    const answer: unknown = await service.resolve({
      kind: "debrid_check",
      infoHashes: wanted.slice(0, MAX_HASHES),
    });
    // Ether answers `{candidates: [...]}` (`core.SourceResolveResult`, `plugins/hosted.go`); read as a
    // bare list, every check had come back "none held".
    const listed = (answer as { candidates?: unknown } | null)?.candidates;
    candidates = Array.isArray(listed) ? (listed as SourceCandidate[]) : [];
  } catch (caught) {
    // A denial reads exactly like a debrid outage here, and both mean "not checked". The message is
    // carried through because "the operator has not granted sources" and "the debrid is down" need
    // different fixes, and the operator is the one reading it.
    return {
      checked: false,
      cached: new Set(),
      reason: `the debrid could not be asked (${caught instanceof Error ? caught.message : String(caught)})`,
    };
  }

  const cached = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.cached !== true) continue;
    const hash = (candidate.infoHash ?? "").trim().toUpperCase();
    if (hash !== "") cached.add(hash);
  }
  return { checked: true, cached, reason: "" };
}

/**
 * The hash a magnet names, upper-cased, or `""`.
 *
 * `magnet:?xt=urn:btih:<hash>` is the only form Minerva publishes, and the hash may be
 * base32 or hex — but both sides (`ReleaseHint.infoHash` and the debrid's own answer) are hex, so
 * this reads the one field rather than guessing at encodings.
 */
export function magnetInfoHash(magnet: string): string {
  const match = /[?&]xt=urn:btih:([A-Za-z0-9]+)/i.exec(magnet);
  return (match?.[1] ?? "").toUpperCase();
}
