// A pack's loose member served on the first play, on its pack's own evidence (ADR-0107).
//
// A pack's loose member is indexed by the CRC-32 and size its ZIP's central directory gives it
// (ADR-0100), and a play used to wait for a job to read it out by range and hash it. When that evidence
// is the catalogue file's own and the member's name is confidently the game's (`confidentMatch`, judged
// on `memberBase`), the play is answered at once with a
// `container` source over the pack ZIP that names the member by its exact path and declares the
// catalogue's SHA-1, CRC-32 and size. Ether refuses a member of another size before a byte is read
// and, for a member up to its download limit, reads it whole into its cache and checks every declared
// digest before serving a byte (`kindstream/container.go` `checkMemberSize`, `openResolvedMember` →
// `digest.go` `applyDigests`; `docs/upstream/contract.md`). So a wrong file is refused, never served:
// that check is the guarantee, so the pack need not be one r-Roms names (owner's decision, 2026-12-20).
//
// Behind it the job's own check stays: a stream that fails holds streams back for the file
// (`streamGate`), the next play is pending, and the job reads the member and hashes it. A member whose
// bytes the job compared and found not to be the file is remembered (`packbad:v1:<sha1>`) and never
// offered again, early or by the job.

import type { KvService } from "../host.ts";
import { itemFileUrl, type PackedEntry } from "../providers/collections.ts";
import { memberBase, packZipMember } from "../providers/packs.ts";
import { matchedDigests } from "../sources/declared.ts";
import { executableFile } from "../sources/executable.ts";
import { confidentMatch } from "../sources/trusted.ts";
import type { PlayableSource } from "../sources/verify.ts";
import type { Part } from "./resolve.ts";

/**
 * The largest member served early: what Ether reads whole and checks inside one candidate's open, as
 * a `container` member (`STREAM_MEMBER_BYTES`, ADR-0032 part C: a 16 MiB member measured 27.5 s of a
 * 30 s open). Well under Ether's download limit, so every byte is checked before one is served.
 */
export const EARLY_PACK_MAX_BYTES = 8 * 1024 * 1024;

/** Where the pack members found not to be a catalogue file are remembered, by that file's SHA-1. */
export function badPackKey(sha1: string): string {
  return `packbad:v1:${sha1.trim().toLowerCase()}`;
}

/** A pack member's origin: its set and its path, pack ZIP and folders included. */
export function packOrigin(entry: { identifier: string; name: string }): string {
  return `${entry.identifier}/${entry.name}`;
}

/** The pack members found not to be this file: none when nothing is remembered or the record is unreadable. */
export async function badPackMembers(kv: KvService, proof: string): Promise<Set<string>> {
  if (proof.trim() === "") return new Set();
  try {
    const raw = await kv.get(badPackKey(proof));
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === "string") : []);
  } catch {
    return new Set();
  }
}

/** Remember that a pack member's bytes were compared and are not this file, for good. */
export async function rememberBadPackMember(kv: KvService, proof: string, origin: string): Promise<void> {
  if (proof.trim() === "") return;
  const bad = await badPackMembers(kv, proof);
  if (bad.has(origin)) return;
  bad.add(origin);
  await kv.put(badPackKey(proof), JSON.stringify([...bad]));
}

/** The catalogue's identity of a file, or null when it lacks a SHA-1, a CRC-32 or a size. */
function identityOf(part: Pick<Part, "sha1" | "crc32" | "size">): { sha1: string; crc32: string; size: number } | null {
  const sha1 = part.sha1.trim().toLowerCase();
  const crc32 = part.crc32.trim().toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(sha1) || !/^[0-9a-f]{1,8}$/.test(crc32)) return null;
  if (part.size === null || !Number.isInteger(part.size) || part.size <= 0) return null;
  return { sha1, crc32: crc32.padStart(8, "0"), size: part.size };
}

/** A pack member chosen for a file: its index entry, its pack ZIP and its exact path inside. */
export interface PackChoice {
  entry: PackedEntry;
  zip: string;
  member: string;
}

/**
 * The pack member a file may be served from at once, or why none: the first entry whose directory
 * CRC-32 and size are the catalogue's, in a ZIP pack, not remembered bad, not an
 * executable name, and confidently the game by its own name. `entries` are the index's members with
 * the file's CRC-32 and size (`lookupPackedAll`), compared again here: this is the one place the rule
 * lives.
 */
export function choosePackMember(
  catalogue: { title: string; platformSlug: string },
  part: Pick<Part, "rom" | "sha1" | "crc32" | "size">,
  entries: readonly PackedEntry[],
  facts: { bad: ReadonlySet<string> },
): PackChoice | { refused: string } {
  const identity = identityOf(part);
  if (identity === null) return { refused: `${part.rom}: the catalogue gives no SHA-1, CRC-32 and size to hold a pack member to` };
  if (identity.size > EARLY_PACK_MAX_BYTES) return { refused: `${part.rom}: ${identity.size} bytes, more than Ether checks inside a play's open` };
  if (executableFile(part.rom)) return { refused: `${part.rom}: an executable name, which Ether refuses` };
  const why: string[] = [];
  for (const entry of entries) {
    const origin = packOrigin(entry);
    const crc32 = entry.crc32.trim().toLowerCase().padStart(8, "0");
    if (crc32 !== identity.crc32 || entry.size !== identity.size) {
      why.push(`${origin}: its directory gives another CRC-32 or size`);
      continue;
    }
    const pack = packZipMember(entry.name);
    if (pack === null) {
      why.push(`${origin}: not a member of a ZIP pack`);
      continue;
    }
    if (facts.bad.has(origin)) {
      why.push(`${origin}: read before and found not to be ${part.rom}`);
      continue;
    }
    const base = memberBase(entry.name);
    if (executableFile(base)) {
      why.push(`${origin}: an executable name, which Ether refuses`);
      continue;
    }
    const mismatch = confidentMatch({ title: catalogue.title, rom: part.rom, platformSlug: catalogue.platformSlug }, base);
    if (mismatch !== null) {
      why.push(`${origin}: ${mismatch}`);
      continue;
    }
    return { entry, zip: pack.zip, member: pack.member };
  }
  return { refused: why.length === 0 ? `${part.rom}: no pack member has its CRC-32 and size` : why.slice(0, 3).join("; ") };
}

/**
 * A pack member for every file of a game, or why not: a set is served early only when each of its
 * files is (`choosePackMember`), never some of them.
 */
export function choosePackSet(
  catalogue: { title: string; platformSlug: string },
  parts: ReadonlyArray<Pick<Part, "rom" | "sha1" | "crc32" | "size">>,
  entriesFor: (part: Pick<Part, "rom" | "sha1" | "crc32" | "size">) => readonly PackedEntry[],
  factsFor: (part: Pick<Part, "rom" | "sha1" | "crc32" | "size">) => { bad: ReadonlySet<string> },
): PackChoice[] | { refused: string } {
  if (parts.length === 0) return { refused: "the game lists no files" };
  const chosen: PackChoice[] = [];
  for (const part of parts) {
    const choice = choosePackMember(catalogue, part, entriesFor(part), factsFor(part));
    if ("refused" in choice) return { refused: `not every file is held: ${choice.refused}` };
    chosen.push(choice);
  }
  return chosen;
}

/**
 * The chosen member as a `container` source over its pack ZIP: named by its exact path, so Ether takes
 * that directory entry and no other of the same base name, with the catalogue's own SHA-1, CRC-32 and
 * size declared (the directory's CRC-32 and size are the record's own dump, so another dump's SHA-1 is
 * not declared). No `maxBytes`: the member is read whole and checked before a byte is served.
 */
export function earlyPackSource(part: Pick<Part, "rom" | "sha1" | "crc32" | "size">, choice: PackChoice, mime: string): PlayableSource {
  const identity = identityOf(part)!;
  return {
    id: `pack:${identity.sha1}`,
    origin: "stream",
    pattern: "container",
    mime,
    container: { format: "zip", volumes: [{ url: itemFileUrl(choice.entry.identifier, choice.zip), size: 0 }], member: choice.member },
    ...matchedDigests({ sha1: identity.sha1, crc32: identity.crc32 }, identity.sha1),
    size: identity.size,
    label:
      `from a pack, ${choice.entry.identifier}/${choice.zip}: its directory's CRC-32 and size are the catalogue's, ` +
      "and Ether checks the catalogue's SHA-1, CRC-32 and size before serving it",
  };
}
