// The catalogue's accepted digests, declared on a source whose bytes this plugin never hashes, so the
// host can check them.
//
// **Ether checks them** (ether#642, lists since v0.4.0, ether#1331): `core.PlayableSource` has
// `sha1s`, `crc32s` and `sha256s`, at most {@link MAX_DIGESTS} each, and `kindstream/digest.go` (`digestsOf`,
// `checkHashes`) passes a copy when each kind declared matches one of its values, and `size`, against
// the bytes actually served — a `release`'s selected file or its container member included. A
// mismatch is an ordinary open failure (`ErrPluginAnswer`), so Ether moves on to the next source and
// does not save the fallback as the item's resolution. See `docs/upstream/contract.md`, "Accepted-digest
// lists on a playable source".
//
// **A kind is declared only when every accepted dump has one** (ADR-0006, "Every accepted dump"):
// Ether checks kinds independently, so a dump listed with a SHA-1 but no CRC32 fails whenever any CRC32
// is declared. The catalogue keeps another good dump (`Part.alt`) as its SHA-1 alone, so a file with
// one declares no CRC32 and no `size`, which is one value and would refuse a dump of another size.
//
// **Malformed digests are left out, never sent.** Ether lower-cases and trims each, and parses the
// CRC32 as hex; a value it cannot parse fails the open, which would refuse the right file. So only 40
// hex digits of SHA-1 and 1–8 of CRC32 (padded to 8) are declared. The catalogue holds no SHA-256.
//
// **No `maxBytes`, deliberately**, except on a streamed `range` ({@link streamedRange}). Its default is
// the library cache quota (`kindstream.effectiveDownloadMaxBytes`; 2 GiB unless the owner changed it),
// and everything at or under it is read into the cache and checked before a byte is served. A smaller
// value would not stream sooner where it matters: a compressed archive member larger than `maxBytes`
// is refused outright (`ErrSizeLimitExceeded`, `kindstream/container.go`), and every Minerva file is a
// deflated torrentzip. A larger one fails the cache write for anything between the quota and it.

import type { PlayableSource } from "./verify.ts";
import { STREAM_VERIFIED_ABOVE } from "./debrid.ts";

/** The most digests of one kind Ether takes on a source (`digestSet`, `kindstream/digest.go`). */
export const MAX_DIGESTS = 64;

/** What a catalogue part can say about its file. */
export interface CatalogueDigests {
  sha1?: string | null;
  crc32?: string | null;
  size?: number | null;
  /** Other good dumps' SHA-1s (`Part.alt`), whose CRC32 and size the catalogue does not keep. */
  alt?: readonly string[];
}

/** The digest lists a source declares. */
export type Declared = Pick<PlayableSource, "sha1s" | "crc32s">;

function cleanSha1(value: string | null | undefined): string | null {
  const sha1 = (value ?? "").trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(sha1) ? sha1 : null;
}

function cleanCrc32(value: string | null | undefined): string | null {
  const crc32 = (value ?? "").trim().toLowerCase().replace(/^0x/, "");
  return /^[0-9a-f]{1,8}$/.test(crc32) ? crc32.padStart(8, "0") : null;
}

/**
 * The SHA-1s a file is accepted under: the record's own dump first, then every other good dump
 * (`Part.alt`), lower-case hex, well-formed and each once; empty for none. Every reader of a file's
 * accepted dumps asks this: what a source declares ({@link declaredDigests}), which DAT rom is the
 * catalogue's file (`datMatch`, `providers/minerva.ts`), and whether a copy verifies
 * (`sources/verify.ts`).
 */
export function acceptedSha1s(expected: Pick<CatalogueDigests, "sha1" | "alt"> | undefined): string[] {
  const accepted: string[] = [];
  for (const sha1 of [expected?.sha1, ...(expected?.alt ?? [])].map(cleanSha1)) {
    if (sha1 !== null && !accepted.includes(sha1)) accepted.push(sha1);
  }
  return accepted;
}

/**
 * The SHA-1s a source declares: every accepted dump's, but only beside the record's own. With no
 * SHA-1 of its own the record's CRC32 is declared, which another dump does not share.
 */
function declaredSha1s(expected: CatalogueDigests | undefined): string[] {
  return cleanSha1(expected?.sha1) === null ? [] : acceptedSha1s(expected);
}

/** Whether the catalogue knows more than one good dump of this file. */
function hasAlternates(expected: CatalogueDigests | undefined): boolean {
  return declaredSha1s(expected).length > 1;
}

/**
 * Every accepted dump's digests for a source, lower-case hex, each kind only when every dump has a
 * well-formed one, at most {@link MAX_DIGESTS} a kind with the record's own dump first. Empty when
 * nothing is.
 */
export function declaredDigests(expected: CatalogueDigests | undefined): Declared {
  const sha1s = declaredSha1s(expected).slice(0, MAX_DIGESTS);
  const crc32 = hasAlternates(expected) ? null : cleanCrc32(expected?.crc32);
  return {
    ...(sha1s.length > 0 ? { sha1s } : {}),
    ...(crc32 !== null ? { crc32s: [crc32] } : {}),
  };
}

/**
 * The digests to declare for a source whose file matched `matchedSha1`: the record's own dump when
 * that is the record's SHA-1, the matched SHA-1 alone when it is another dump's, and every accepted
 * dump when the copy's own digest is not known. Another dump's CRC-32 is not the record's, so
 * declaring the record's would make Ether refuse the right file.
 */
export function matchedDigests(expected: CatalogueDigests & { sha1: string }, matchedSha1: string | undefined): Declared {
  const matched = cleanSha1(matchedSha1);
  if (matched === null) return declaredDigests(expected);
  if (matched === cleanSha1(expected.sha1)) return declaredDigests({ sha1: expected.sha1, crc32: expected.crc32 ?? null });
  return declaredDigests({ sha1: matched });
}

/**
 * What a `range` source that declares digests adds, so Ether streams it rather than reading it whole
 * inside the open.
 *
 * Since v0.3.34 (`ce3093713`) Ether checks a `range` source's declared digests on every read
 * (`openRangeSource` → `applyDigests`), not only when it is demoted to a download. With no `maxBytes`
 * that means a file up to the library's download limit (2 GiB by default) is read whole into the cache
 * and checked before a byte is served, all inside the candidate's 30 s open: at archive.org's 1 to
 * 2.6 MB/s anything past about 30 MB would fail every time. With `maxBytes` of `STREAM_VERIFIED_ABOVE` a larger file
 * streams at once behind the verifying reader, which fails the read that completes the file on a
 * mismatch; a smaller one is still read whole and checked first, in a few seconds.
 */
export function streamedRange(): Pick<PlayableSource, "maxBytes"> {
  return { maxBytes: STREAM_VERIFIED_ABOVE };
}

/**
 * The largest file one remote hash (`http.hash`) is asked for: 768 MiB.
 *
 * Ether bounds `http.hash` at ten minutes, whatever the job's grant (ADR-0033). archive.org served
 * 1.0–2.6 MB/s from here, so ten minutes is 600 MB at the slowest and 1.5 GB at the fastest; a file
 * over the bound is read for ten minutes and thrown away. 768 MiB still takes a CD image when the
 * link does at least 1.35 MB/s.
 */
export const ONE_HASH_BYTES = 768 * 1024 * 1024;

/**
 * How long a download may run: as long as its call has. Ether holds a job's download to the time
 * the call has left (`fetchToCacheTimeout`, `min(requested, remaining)`) and a viewer path's to ten
 * minutes, so a year is asked, the most an owner's deadline may be (`applyRuntimeCeilings`), and
 * the owner's deadline is what binds (ADR-0065). A dropped connection resumes (`resume`, ether#730).
 */
export const FETCH_TIMEOUT_MS = 365 * 24 * 60 * 60 * 1000;

/** Whether a source declares a digest a verifying host would check. */
export function declaresDigest(source: Declared): boolean {
  return (source.sha1s?.length ?? 0) > 0 || (source.crc32s?.length ?? 0) > 0;
}

/**
 * A reason's closing clause for a `container` or `release` source, which Ether checks in full.
 * Empty when nothing is declared, so a reason never says a check happens that cannot.
 */
export function hostCheck(source: Declared): string {
  return declaresDigest(source)
    ? "; it declares the catalogue's digest, which Ether checks before serving, refusing a different file"
    : "";
}

/**
 * The catalogue's digests **and size** for a source with no size of its own.
 *
 * No size for a file with more than one good dump: `size` is one value, an exact one refuses every
 * dump of another size, and the catalogue does not keep another dump's (ADR-0006).
 *
 * The size only where the source does not already carry one: on a `range` source Ether uses `size`
 * as the remote file's known length, and on a container the plugin's own member size is already the
 * served length, so neither is overwritten with the catalogue's. A `release` has no size of its own.
 */
export function declaredFor(expected: CatalogueDigests | undefined, source: Pick<PlayableSource, "size">): Declared & Pick<PlayableSource, "size"> {
  const digests = declaredDigests(expected);
  const size = expected?.size;
  return {
    ...digests,
    ...(source.size === undefined && !hasAlternates(expected) && typeof size === "number" && Number.isInteger(size) && size > 0 ? { size } : {}),
  };
}
