// A Hasheous dump's signature pile, and the read kept after an import (ADR-0021).
//
// Reading a dump is the expensive half of importing it: one JSON member per game, ~133,000
// members over the pinned dumps. What a read extracts from a member (its ROM signatures) and
// what an import makes of them (games) change for different reasons, so they are versioned apart:
//
// - `DUMP_READ_FORMAT` is what a read **extracts**. Bump it when `signaturesInMember` or the pile's
//   shape changes, and every dump is read again.
// - `INGEST_FORMAT` (`ingest.ts`) is what an import **produces**. Bumping it alone re-imports
//   every platform, but a dump whose bytes have not changed is converted again from the pile its
//   last read left, without reading a member.
//
// The pile lives in the blob cache, in pieces; KV holds one small record per dump (`KEPT_READ_PREFIX`)
// naming the dump it came from and a cache blob listing the pieces. The cache can evict either, so
// a kept read is an optimisation, never a dependency: anything missing means reading the dump again.

import type { RomSignature } from "./hasheous.ts";
import { grouped } from "../numbers.ts";

/**
 * The version of what a dump read **extracts** from a member.
 *
 * | Format | Change |
 * | --- | --- |
 * | 1 | each member's usable ROM signatures (`signaturesInMember`), stored without md5 or sha256 |
 * | 2 | also the members Ether flags by name, and those with a colon, which an over-strict copy of Ether's rule dropped |
 * | 3 | junk left out (`sources/junk.ts`: bad dumps, hacks, pirate copies, cracks, trainers, BIOS, programs, demos, by name and by the record's flags and categories), and a record from a source that names nothing (ScreenScraper and the like) kept only beside a trusted record of the same file (DAT study, 2026-12-09) |
 * | 4 | nothing left out for its kind: each record carries its kind (`sources/release-kinds.ts`), and conversion keeps the kinds the owner lists, so a change of choice converts the kept pile again rather than reading the dump |
 * | 5 | only the kinds the owner lists are kept, and the read records which (`listed`): a pile is converted again for a choice it covers, and a choice that adds a kind reads the dump again. Measured on NES: 51,766 signatures kept every kind, 33,526 of them plain games |
 * | 6 | a record's kind from its flags and names together and, for a Hasheous record, its game's name too (`releaseKind`, 0.60.48): format 5 piles kept bad dumps of translations and BIOS sets named by the game |
 * | 7 | every kind kept whatever the owner lists (ADR-0076): the owner's choice acts at publish, so a read no longer records one |
 */
export const DUMP_READ_FORMAT = 7;

/** KV prefix of the kept-read records, one per dump platform. */
export const KEPT_READ_PREFIX = "ingest:v1:read:";

export function keptReadKey(slug: string): string {
  return `${KEPT_READ_PREFIX}${slug}`;
}

/** What one complete read of a dump left behind, for the next import of the same bytes. */
export interface KeptRead {
  /** `DUMP_READ_FORMAT` of the read; another format means reading again. */
  readFormat: number;
  /** The dump's cache ref, `blob:<sha256>` of its bytes: the content hash a re-import compares. */
  dump: string;
  size: number;
  /** `.json` members the read covered, and how many of them could not be read. */
  members: number;
  unreadable: number;
  /** Signatures in the pile, for the conversion estimate. */
  signatures: number;
  chunkBytes: number;
  /** A cache blob holding the pile's piece refs as a JSON array, so the KV record stays small. */
  pieces: string;
  /** The read's measured cost per member. */
  msPerMember?: number;
  /** How long converting this pile took the last time, which is the best estimate of the next. */
  convertMs?: number;
}

/** A kept read from its KV text, or null when it is absent or not one. */
export function parseKeptRead(raw: string | null | undefined): KeptRead | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<KeptRead>;
    if (
      typeof value.readFormat !== "number" ||
      typeof value.dump !== "string" ||
      typeof value.pieces !== "string" ||
      typeof value.members !== "number"
    ) {
      return null;
    }
    const kept: KeptRead = {
      readFormat: value.readFormat,
      dump: value.dump,
      size: typeof value.size === "number" ? value.size : 0,
      members: value.members,
      unreadable: typeof value.unreadable === "number" ? value.unreadable : 0,
      signatures: typeof value.signatures === "number" ? value.signatures : 0,
      chunkBytes: typeof value.chunkBytes === "number" ? value.chunkBytes : 0,
      pieces: value.pieces,
    };
    if (typeof value.msPerMember === "number") kept.msPerMember = value.msPerMember;
    if (typeof value.convertMs === "number") kept.convertMs = value.convertMs;
    return kept;
  } catch {
    return null;
  }
}

/** One cache piece's worth of signatures. Bounded so no single put or read is large. */
export const PILE_PIECE_BYTES = 256 * 1024;

/**
 * One slice's signatures as the text of size-bounded pieces, each a JSON array.
 *
 * **Each signature is stringified once.** The pieces used to be sized by stringifying every
 * signature and then stringifying each piece again, and the result was then encoded twice more in
 * guest loops on its way to the cache. A piece is at least one signature, even when that one
 * exceeds the limit: dropping it would lose a game silently.
 */
export function pileTexts(signatures: readonly RomSignature[], limit = PILE_PIECE_BYTES): string[] {
  const pieces: string[] = [];
  let current: string[] = [];
  let bytes = 0;
  for (const signature of signatures) {
    const text = JSON.stringify(signature);
    if (current.length > 0 && bytes + text.length + 1 > limit) {
      pieces.push(`[${current.join(",")}]`);
      current = [];
      bytes = 0;
    }
    current.push(text);
    bytes += text.length + 1;
  }
  if (current.length > 0) pieces.push(`[${current.join(",")}]`);
  return pieces;
}

/**
 * The pile's estimated conversion time, in milliseconds, when nothing was measured for it.
 *
 * Measured live before the read got cheaper: 3DO's 5,259 signatures took ~26 s to convert, 3DS's
 * 84,196 ~170 s. The larger rate is used on purpose: an estimate that is too low lets a call start
 * a conversion it cannot finish, and a killed call counts towards Ether disabling the plugin.
 */
export const CONVERT_MS_PER_SIGNATURE = 5;

/** What a platform's status says about the members a read lost, or undefined when it lost none. */
export function unreadableNote(kept: Pick<KeptRead, "members" | "unreadable">): { count: number; reason: string } | undefined {
  if (!(kept.unreadable > 0)) return undefined;
  const of = `${grouped(kept.unreadable)} of ${grouped(kept.members)} members could not be read`;
  return { count: kept.unreadable, reason: `${of} (not valid JSON, or the host failed to return them)` };
}
