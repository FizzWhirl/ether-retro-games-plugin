/**
 * The runtime grant this plugin asks Ether for, and how each number was chosen.
 *
 * **A cap is not a reservation.** `fetchBytes`, `archiveMemberBytes`,
 * `archiveExpandedBytes` and `archiveMembers` bound what the host will hand over; a large number
 * costs nothing at run time. `memoryBytes` is meant as the guest's heap (Ether v0.3.16 does not
 * enforce it; see the field), so that one is sized to measured use rather than to what might one
 * day be needed. That is why the three byte limits are left to the owner, `archiveMembers` is asked
 * at the most the host accepts, and `memoryBytes` alone is a measured figure.
 *
 * **The host's rule is `granted = min(ceiling, request)`** — `plugins/runtime_limits.go`,
 * `grantedRuntimeLimits`. A request can only ever *lower* what an operator allows, never
 * raise it. So a request that sits below the ceiling is a ceiling of our own making: an
 * operator who raises the limit in the console would see no change, and nothing would say
 * why. `archiveMembers` is therefore asked for at the maximum the host accepts, so the
 * operator's setting is the only thing that decides it.
 *
 * What was measured is in `docs/limits.md`; the figures below are the ones that matter for a
 * future reader:
 *
 * | limit                    | measured worst case              | asked      |
 * | ------------------------ | -------------------------------- | ---------- |
 * | `fetchBytes`             | 173 MiB, the Amiga dump          | not asked  |
 * | `archiveMemberBytes`     | 496.4 MiB, LaunchBox `Metadata.xml` | not asked |
 * | `archiveExpandedBytes`   | 1.52 GiB, the Amiga dump expanded | not asked  |
 * | `archiveMembers`         | 42,919, the Amiga dump           | 1,000,000  |
 *
 * **The three byte limits are not asked** (ADR-0065). A limit left out of the manifest takes the
 * owner's ceiling (`grantedRuntimeLimits`): 8 GiB a download, 8 GiB a file inside an archive and
 * 32 GiB an archive by default, each of which the owner may raise under the plugin's Limits. Asking
 * 8 GiB, as the manifest did, held a game to 8 GiB whatever the owner allowed.
 */
import type { Host } from "./host.ts";
import { grouped, sizeWords } from "./numbers.ts";

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

export const DECLARED_LIMITS = {
  /**
   * The guest heap. Measured use is a catalogue index plus a slice buffer.
   *
   * **On Ether this caps nothing** (`docs/upstream/contract.md`, Runtime): the JS runtime's
   * linear memory has no page limit and QuickJS does not enforce the value, so an import that
   * outgrows it does not trap. It still sets the read ceiling, `memoryBytes / 4` = 96 MiB a call.
   * Kept at the measured figure so the plugin stays within it if Ether starts enforcing it: the
   * offline import of every source under a 384 MiB QuickJS limit completes.
   */
  memoryBytes: 384 * MiB,
  // **No `deadline`** (ADR-0065): a job runs to the owner's ceiling, 12 h by default. Asking 2 h
  // ended a 14.3 GiB download at 98.8% (archive.org averaged 2.1 MB/s over the two hours).
  /** Room for a full 73-platform build inside one owner job. */
  unitBudget: 4_000_000_000,
  /**
   * The most the host will accept as a request (`ArchiveMembers > 1000000` is refused).
   * Asking lower would silently override an operator who raised the ceiling.
   */
  archiveMembers: 1_000_000,
  /**
   * Instances in the plugin's pool (Ether v0.3.16, #620): the most the host accepts, so an owner's
   * ceiling is what binds. Built on demand, so four cost memory only while four calls run at once;
   * background calls hold at most three, which leaves one for a viewer however busy the jobs are.
   */
  poolSize: 4,
} as const;

/**
 * Ether's default ceilings: `plugins/runtime_limits.go`, `defaultRuntimeCeilings`.
 *
 * Recorded here because a refusal message has to be able to say which number was binding,
 * because a test asserts our request does not sit under them by accident, and because they are
 * what {@link ownerLimits} answers for a figure the host does not report.
 */
export const HOST_DEFAULT_CEILINGS = {
  memoryBytes: 2 * GiB,
  deadline: "12h",
  unitBudget: 2 ** 60,
  fetchBytes: 8 * GiB,
  archiveMemberBytes: 8 * GiB,
  archiveExpandedBytes: 32 * GiB,
  archiveMembers: 65_535,
} as const;

/**
 * The members a default install is granted: the request clamped to Ether's default ceiling.
 *
 * Only a default. An owner may raise "Files per archive", so a message quotes the grant the host
 * reports (`runtime.limits().archiveMembers`); this is what the recorded dump table was measured
 * against and what is quoted when the host reports none.
 */
export const DEFAULT_GRANTED_MEMBERS = Math.min(
  DECLARED_LIMITS.archiveMembers,
  HOST_DEFAULT_CEILINGS.archiveMembers,
);

/**
 * What to say when the host refuses a dump as too big.
 *
 * **Both halves of this sentence exist because of a real failure.** A clean install reported
 * "1 platform failed to ingest; the reason is in the plugin log" and the log said
 * `plugins: ZIP directory exceeds owner limits or has unsupported layout` — a message that
 * names no file, no number, and no remedy. The platform was the Amiga dump, the reason was
 * 42,919 members against a grant of 32,768, and an operator had no way to see that.
 *
 * The count is measured from the archive itself (its end-of-directory record), so the message
 * can state the fact rather than the symptom. `members` is `null` when it could not be read,
 * which is not worth failing over: the remedy sentence still applies.
 */
export function explainArchiveRefusal(
  url: string,
  members: number | null,
  /** The members this install grants an archive: `runtime.limits().archiveMembers`. */
  allowed: number,
  sizeBytes?: number,
): string {
  const what = url.split("/").pop() ?? url;
  const size = sizeBytes !== undefined && sizeBytes > 0
    ? ` (${(sizeBytes / MiB).toFixed(0)} MiB downloaded)`
    : "";

  // **Two different failures wear the same message**, so say which one this is rather than
  // guessing. Over the allowance is a count problem; under it, the archive's directory
  // tables or its compression ratio are what the host refused.
  const basis = members === null
    ? "the archive is larger than this plugin can read"
    : members > allowed
      ? `it holds ${grouped(members)} files and this install allows ` +
        `${grouped(allowed)} per archive`
      : `it holds ${grouped(members)} files, inside the allowance of ` +
        `${grouped(allowed)}, so the archive's own ` +
        `directory tables are what Ether refused`;

  return (
    `${what}${size}: ${basis}. This build asks for ` +
    `${grouped(DECLARED_LIMITS.archiveMembers)} and Ether grants the lower ` +
    `of that and its own ceiling. Raise "Files per archive" under Limits on this plugin ` +
    `page, then build again, or use a dump that is split into smaller archives.`
  );
}

/** What the owner allows this plugin, as `runtime.limits()` reports the grant (ADR-0065). */
export interface OwnerLimits {
  /** One download, `fetchBytes`: "Download" under the plugin's Limits. */
  download: number;
  /**
   * The largest file an archive may hold and still be opened: the smaller of `archiveMemberBytes`
   * and `archiveExpandedBytes` ("File inside an archive", "Archive total"). Ether refuses the whole
   * archive when any member is over the first or all its members together are over the second
   * (`host_archive.go`, `host_data.go`), so a file over either can never be taken out.
   */
  member: number;
  /** The files one archive may hold, `archiveMembers`: "Files per archive". */
  members: number;
}

/** {@link OwnerLimits} on an install whose owner has changed nothing, or whose host reports none. */
export const DEFAULT_OWNER_LIMITS: OwnerLimits = ownerLimitsFrom({});

function ownerLimitsFrom(reported: { fetchBytes?: number; archiveMemberBytes?: number; archiveExpandedBytes?: number; archiveMembers?: number }): OwnerLimits {
  const or = (granted: number | undefined, otherwise: number): number => (typeof granted === "number" && granted > 0 ? granted : otherwise);
  return {
    download: or(reported.fetchBytes, HOST_DEFAULT_CEILINGS.fetchBytes),
    member: Math.min(
      or(reported.archiveMemberBytes, HOST_DEFAULT_CEILINGS.archiveMemberBytes),
      or(reported.archiveExpandedBytes, HOST_DEFAULT_CEILINGS.archiveExpandedBytes),
    ),
    members: or(reported.archiveMembers, DEFAULT_GRANTED_MEMBERS),
  };
}

const reportedLimits = new WeakMap<object, Promise<OwnerLimits>>();

/**
 * The owner's limits, from `runtime.limits()`, which reports the grant on every path
 * (`grantedRuntimeLimits`). The manifest asks no byte limit, so those are the owner's (ADR-0065); a
 * figure the host does not report is Ether's default. Read once a call, since a host object lasts
 * one call (`withWriteRetry`); a read that fails answers the defaults and is not remembered.
 */
export function ownerLimits(host: Pick<Host, "runtime">): Promise<OwnerLimits> {
  const known = reportedLimits.get(host);
  if (known !== undefined) return known;
  const reading = Promise.resolve()
    .then(() => host.runtime.limits())
    .then(ownerLimitsFrom, () => {
      reportedLimits.delete(host);
      return DEFAULT_OWNER_LIMITS;
    });
  reportedLimits.set(host, reading);
  return reading;
}

/**
 * Why a job cannot prepare a game from an archive, naming the owner's setting that would allow it
 * (ADR-0065, decision 3), or null when nothing known beforehand stops it. The archive is one
 * download. `memberSize` is the size of the file wanted from it when that is known for certain;
 * null when it is not (a trusted set's copy may be a smaller format than the catalogue's file).
 * An archive whose files together pass "Archive total" is only found on opening it
 * ({@link explainArchiveSizeRefusal}).
 */
export function overOwnerLimits(label: string, archiveSize: number, memberSize: number | null, limits: OwnerLimits): string | null {
  if (archiveSize > limits.download) {
    return `${label} is ${sizeWords(archiveSize)}, more than a job may download (${sizeWords(limits.download)}; "Download" under this plugin's Limits in Ether), so this copy cannot be prepared`;
  }
  if (memberSize !== null && memberSize > limits.member) {
    return `${label} holds a file of ${sizeWords(memberSize)}, more than a job may take out of an archive (${sizeWords(limits.member)}; "File inside an archive" and "Archive total" under this plugin's Limits in Ether), so this copy cannot be prepared`;
  }
  return null;
}

/** Ether's words when an archive's files are over the owner's archive limits (`host_archive.go`, `host_data.go`). */
export const ARCHIVE_SIZE_REFUSAL = /member size exceeds grant|ZIP member exceeds size|ZIP expanded size exceeds limit/i;

/**
 * What to say when Ether will not open a downloaded archive because of its files' sizes. Ether's
 * message names no number and no setting, and one of the three is shared with its compression-ratio
 * check, so the sentence gives both limits and both remedies.
 */
export function explainArchiveSizeRefusal(url: string, limits: OwnerLimits, reason: string): string {
  const what = url.split("/").pop() ?? url;
  return (
    `${what}: Ether will not open this archive (${reason.replace(/^plugins: /, "")}). One file in it is larger than ` +
    `"File inside an archive", or its files together are larger than "Archive total"; the smaller of the two ` +
    `is ${sizeWords(limits.member)} on this install. Raise them under Limits on this plugin page. If both are ` +
    `already larger than the archive's files, a member compresses more than Ether allows and this copy cannot be used.`
  );
}

/**
 * Whether a remote file is one the job downloads and verifies instead of streaming it by range: any
 * file of known size up to `limit`, the owner's download limit ({@link ownerLimits}). None is streamed
 * because it is small (ADR-0067, "Measured"): the clients wait for the whole file before they play,
 * and measured 2026-12-01 the job's download beat Ether's range stream at every size tried (4 MiB
 * streamed in 7.7 s, 16 MiB fetched in 6.5 to 16 s), then answers every repeat from Ether's cache. A
 * file over the limit, or one the job tried and could not download (`streamOnly`), is still streamed.
 */
export function fetchedByJob(size: number | null | undefined, limit: number): boolean {
  return typeof size === "number" && size <= limit;
}

/**
 * {@link fetchedByJob} against this install's download limit. A file over it is left to a `range`
 * stream: about half a job's download (ADR-0067, measured again in ADR-0072), but the only way it plays. One file may fill the cache: an evicted game
 * is fetched again when asked for, a refused one never arrives, and the index is kept warm apart
 * from games (`sources/blob.ts`).
 */
export async function jobFetches(host: Host, size: number | null | undefined): Promise<boolean> {
  return fetchedByJob(size, (await ownerLimits(host)).download);
}

/**
 * The largest file a source plugin's archive is opened for. Ether unpacks the member whole and checks it
 * before a play starts, inside the 30 s an open has.
 */
export const UNPACKED_IN_TIME_BYTES = 128 * 1024 * 1024;
