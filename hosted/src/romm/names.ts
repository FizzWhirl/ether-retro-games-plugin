// A game's names as a RomM client is given them: RomM's own `name`, and the title's groups written so
// that Argosy's name rules read only what the release is (docs/client-landscape.md, "Argosy's sync
// filters"; ADR-0103).

import type { ReleaseKind } from "../sources/release-kinds.ts";

/**
 * Whether the asking client is Grout, which is given the full title as `name` (`nameOf` in
 * `payload.ts`): its RomM client is Go's (`Go-http-client/1.1`; docs/client-landscape.md, "Telling them
 * apart").
 */
export function wantsFullTitles(headers: Record<string, string> | undefined): boolean {
  const agent = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "user-agent")?.[1] ?? "";
  return /go-http-client|grout/i.test(agent);
}

/** RomM's `TAG_GROUP_REGEX` (`models/base.py`, 5.5.2): the `(…)` and `[…]` groups at the end of a name. */
const TRAILING_GROUPS = /(?:\s*(?:\([^)]*\)|\[[^\]]*\]))+\s*$/;

/**
 * A name without its trailing tag groups, as RomM 5.5.2 computes `fs_name_no_tags` and names a game no
 * provider named (`compute_file_name_no_tags`): only the groups at the end go, so a title with a group
 * in the middle keeps it. `extension` strips a file's extension first. The name itself when nothing
 * would be left.
 */
export function withoutTags(name: string, extension = false): string {
  const stem = extension ? name.replace(/\.(([a-z]+\.)*\w+)$/i, "").trim() : name;
  return stem.replace(TRAILING_GROUPS, "").trim() || stem;
}

/** The words Argosy's release filters look for at the start of a tag or after `(` (`RomMSyncFilter`). */
const ARGOSY_KEYWORDS = ["beta", "proto", "debug", "demo", "sample", "pirate", "unl", "aftermarket"];

/** First words that do mean the release those keywords name. */
const MARKERS = new Set([
  "beta", "proto", "prototype", "debug", "debugged", "demo", "demonstration", "sample", "sampler",
  "pirate", "unl", "unlicensed", "aftermarket",
]);

/** A credit: a publisher or developer, as TOSEC and World of Spectrum name one in a title. */
const COMPANY = /\b(?:Ltd|Limited|Inc|Corp|Co|GmbH|plc|Software|Soft|Games|Publishing|Entertainment)\.?$/i;

/**
 * Whether Argosy would read a tag (one comma-separated part of a group) as a beta, prototype, demo or
 * unlicensed release it is not: a phrase that only starts like one (`Unlimited Lives`, `Unlocked`) or a
 * credit (`Pirate Software Ltd`).
 */
export function misreadAsRelease(tag: string): boolean {
  const lower = tag.trim().toLowerCase();
  if (!ARGOSY_KEYWORDS.some((keyword) => lower.startsWith(keyword))) return false;
  const first = /^[a-z]+/.exec(lower)?.[0] ?? "";
  return !MARKERS.has(first) || COMPANY.test(tag.trim());
}

/**
 * Whether Argosy's hack rule (`[h` and letters, digits or spaces, read in `name`) would take a bracketed
 * group for a hack it is not: `[HD]`, `[Homecomputer]`, `[hires]`. A hack's own tag as the dump groups
 * write it (`[h1]`, `[h Group]`) is one; so is any group of a game the catalogue says is a hack.
 */
export function misreadAsHack(group: string, kind: ReleaseKind | undefined): boolean {
  if (kind === "hack") return false;
  const lower = group.trim().toLowerCase();
  return /^h[0-9a-z ]*$/.test(lower) && !/^h\d*(?:\s.*)?$/.test(lower);
}

/**
 * A name with each group Argosy would misread written in the other brackets, so its text is kept and
 * the rule that misreads it does not fire: a `(…)` group holding a tag {@link misreadAsRelease} as
 * `[…]`, and with `hacks`, a `[…]` group {@link misreadAsHack} as `(…)`. Argosy reads the release
 * keywords in `name` and `fs_name`, the hack form in `name` alone.
 */
export function argosySafe(name: string, kind: ReleaseKind | undefined, hacks: boolean): string {
  return name.replace(/\(([^()]*)\)|\[([^[\]]*)\]/g, (whole, paren: string | undefined, bracket: string | undefined) => {
    if (paren !== undefined) return paren.split(",").some(misreadAsRelease) ? `[${paren}]` : whole;
    return hacks && bracket !== undefined && misreadAsHack(bracket, kind) ? `(${bracket})` : whole;
  });
}

/**
 * A name as a device can save it, which is also the name Argosy asks a download by. Argosy drops
 * `\ : * ? " < > | /`, runs of spaces and a trailing dot from the listed name, and puts what is left in
 * the download's address (`FileNames.sanitize`, 3.13.0); Grout saves under the listed name as it is,
 * which a memory card refuses. A `%` goes too: Argosy sends it bare, and a server answers 400. RomM's
 * names come from a disk, so they have none of the first.
 */
export function fileSafe(name: string): string {
  const safe = name
    .replace(/\s*:\s+/g, " - ")
    .replace(/[:/\\|]+/g, "-")
    .replace(/[*?"<>%\x00-\x1f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/, "")
    .trim();
  return safe === "" ? "file" : safe;
}

/**
 * Whether a client's file name is the listed one, by its letters and digits. RomM reads no name at all in
 * a download's address; here it still tells a game's file from its discs' and from a file listed before,
 * which differ by a word, a number or an extension, never by punctuation a client changed.
 */
export function sameFileName(asked: string, listed: string): boolean {
  if (asked === listed) return true;
  const key = nameKey(asked);
  return key !== "" && key === nameKey(listed);
}

function nameKey(name: string): string {
  return name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}
