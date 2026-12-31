// Trusted sets: a copy from a set the r-Roms megathread names is served on a confident name match,
// without the catalogue's checksum (ADR-0049).
//
// The catalogue's checksum is the strongest proof and stays first: a member whose SHA-1 matches is
// served as verified, as before. But the sets the community keeps are often a different form of the
// same dump. Measured 2026-11-27: every GameCube set archive.org and Minerva hold is RVZ (Dolphin's
// lossless compressed image), so no GameCube game could match the catalogue's ISO SHA-1, and each play
// downloaded about 1 GB to find nothing. The owner's rule: a copy from a set r-Roms names is trusted,
// so it needs only the best match, and the match must be confident enough never to serve the wrong
// release.
//
// **Confident** means the names agree on everything a release differs by: the title, the region
// (the copy names no region the catalogue does not), the revision, the disc, and any pre-release or
// special tag (Beta, Proto, Demo, …). The format must be one the platform plays. Languages are not
// compared: they are a list of what one release contains, not a different release.
//
// **Confident is not always servable unchecked**: a TOSEC-named copy of a game the catalogue names
// another way counts as a source, but is served only on its checksum (`trustedMatch`, ADR-0049 amended
// 2026-12-20).

import type { Host } from "../host.ts";
import { latelyMany } from "../remembered.ts";
import { toBytes } from "./bytes.ts";
import { resolvePlatform } from "./platforms.ts";
import { LANGUAGE_TOKENS, bareTitle, discNumber, foldUnicode, languagesIn, looseOfBare, nameRegions as regionsNamed, parentheticals, parseQualifiers, regionsIn, tosecName } from "./titles.ts";
// @full-only
import { RRomsIndexer, TOSEC_ISO_FOLDERS } from "./rroms.ts";
// @end-full
// @full-only
import { XISO_SETS } from "./xiso.ts";
// @end-full
// @marketplace import { CollectionIndexer } from "../providers/collections.ts";
import { releaseKind } from "./release-kinds.ts";
import { noteKept } from "./discard.ts";
import { extensionOf } from "./names.ts";

/** Tags that make a release a different thing from the retail game: one side having it is a mismatch. */
const SPECIAL = /^(?:beta|proto|prototype|demo|sample|kiosk|preview|promo|unl|pirate|hack|alt|aftermarket|bonus disc|test program|debug)(?:\s+\d+)?$/i;

/** Formats a disc image may come in besides the catalogue's own, read by the platforms' emulators. */
const COMPRESSED_IMAGES = new Set(["rvz", "wia", "gcz", "ciso", "wbfs", "chd", "cso", "zso", "pbp"]);

/** NKit's inner extension, before the image's own (`.nkit.iso`, `.nkit.rvz`). */
const NKIT = /\.nkit\.(?=[a-z0-9]+$)/i;

const specialTags = latelyMany((name: string): ReadonlySet<string> => {
  const out = new Set<string>();
  for (const group of parentheticals(name)) {
    for (const raw of group.split(",")) {
      const token = raw.trim().toLowerCase().replace(/\s+\d+$/, "");
      if (SPECIAL.test(raw.trim())) out.add(token);
    }
  }
  return out;
});

const nameRegions: (name: string) => readonly string[] = latelyMany(regionsNamed);

/** How a refusal names a kind of release. */
const KIND_WORDS: Record<string, string> = {
  bad: "bad dump", overdump: "overdump", hack: "hack", pirate: "pirate copy", crack: "crack", trainer: "trainer",
  modified: "modified copy", bios: "BIOS file", program: "program", demo: "demo", fix: "fixed copy", translation: "fan translation",
};

/** The title alone: no extension, region, revision, disc or special tag, which are compared on their own. */
const titleOnly = latelyMany((name: string): string => {
  // A language list is compared on its own too (`confidentMatch`): No-Intro has since added `(En)` to
  // names a set still holds without it, `Galaxian (Japan) (En)` beside `Galaxian (Japan).zip`.
  const stripped = parentheticals(name)
    .filter(
      (group) =>
        /^\s*(?:disc|disk)\s*\S+\s*$/i.test(group) ||
        group.split(",").every((token) => SPECIAL.test(token.trim())) ||
        group.split(",").every((token) => LANGUAGE_TOKENS.has(token.trim())),
    )
    .reduce((text, group) => text.replace(`(${group})`, ""), name)
    // A verified (`[!]`) or alternate (`[a]`) dump is the same release; every other flag is a kind of
    // release `confidentMatch` has already compared.
    .replace(/\s*\[(?:!|a\d*)\]/gi, "");
  return bareTitle(stripped);
});

/** A name's title (`titleOnly`) split into the words before its first group and what the groups say. */
function titledGroups(name: string): { base: string; groups: string } {
  const bare = titleOnly(name);
  const open = bare.indexOf("(");
  if (open < 0) return { base: bare, groups: "" };
  return { base: bare.slice(0, open).trim(), groups: parentheticals(bare).join(", ").trim() };
}

/** Words a company's name may carry or drop (`US Gold Ltd`, `U.S. Gold`), which say nothing about which company. */
const CORPORATE = new Set(["ltd", "limited", "software", "inc", "plc", "co", "corp", "corporation", "gmbh", "srl", "sa", "the"]);

function publisherWords(name: string): string[] {
  return foldUnicode(name)
    .toLowerCase()
    .replace(/[.']/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "" && !CORPORATE.has(word));
}

/**
 * Whether a catalogue's publisher and TOSEC's are the same company: the shorter's words begin the longer's
 * (`Incentive Software Ltd` and `Incentive`, `Mastertronic Added Dimension` and `Mastertronic`). TOSEC
 * names two publishers `A - B`, either of which may be the one; `-` is TOSEC's unknown, which refuses nothing.
 */
function samePublisher(catalogue: string, tosec: string): boolean {
  if (tosec === "-" || tosec === "") return true;
  const wanted = publisherWords(catalogue);
  return tosec.split(/\s+-\s+/).some((one) => {
    const theirs = publisherWords(one);
    const [shorter, longer] = theirs.length <= wanted.length ? [theirs, wanted] : [wanted, theirs];
    return shorter.length > 0 && shorter.every((word, at) => longer[at] === word);
  });
}

/**
 * **A TOSEC name against a catalogue of another convention**: null when it is the same title, a reason
 * when only the publisher differs, undefined when the rule does not apply or the titles differ.
 *
 * TOSEC writes `Title (Year)(Publisher)…` where No-Intro writes `Title (Region)` and libretro's ZX Spectrum
 * DAT `Title (Publisher)` with the tape as `Title.tzx`. Read whole, the year and publisher made every TOSEC
 * copy "not the same title", so no ZX Spectrum game was ever held by name. The titles are compared without
 * them, letters and digits only (`3D Tanx`, `3D-Tanx`), and the publisher the catalogue names must be
 * TOSEC's: two games share a title often enough (`180` by CCS and by Mikro-Gen). The file's own publisher
 * decides when it names one, as a re-release's tape does (`1994 (Currys).tzx`), else the game's. The
 * game's title counts only where the file's is it or an abbreviation of it (`1985.tzx` for `1985 - The Day
 * After`), never a variant the file names apart (`2088 Master Tape.tzx`). Region, revision, disc and kind
 * are compared afterwards as for any name. A catalogue that is itself TOSEC-named compares whole names.
 */
function tosecAgainstOther(catalogue: { title: string; rom: string }, candidate: string): string | null | undefined {
  if (tosecName(catalogue.title) !== null || tosecName(catalogue.rom) !== null) return undefined;
  const tosec = tosecName(candidate);
  if (tosec === null) return undefined;
  const title = looseOfBare(titleOnly(tosec.title));
  if (title === "") return undefined;
  const rom = titledGroups(catalogue.rom);
  const game = titledGroups(catalogue.title);
  const abbreviates = rom.base !== "" && (game.base === rom.base || game.base.startsWith(`${rom.base} `) || looseOfBare(game.base) === looseOfBare(rom.base));
  if (looseOfBare(rom.base) !== title && !(abbreviates && looseOfBare(game.base) === title)) return undefined;
  const publisher = rom.groups !== "" ? rom.groups : game.groups;
  if (publisher === "" || samePublisher(publisher, tosec.publisher)) return null;
  return `"${candidate}" is published by ${tosec.publisher}, not ${publisher}`;
}

/**
 * Whether `candidate` is confidently the catalogued file, by name: null when it is, else why not.
 *
 * `catalogue.title` is the game's name, `catalogue.rom` its file's; a region either names counts,
 * because a DAT names one game `(USA)` and its file `(USA, Canada)`.
 */
export function confidentMatch(catalogue: { title: string; rom: string; platformSlug: string }, given: string): string | null {
  // **An NKit image is the release in another packing** (`Ikaruga (Europe).nkit.iso`, `.nkit.rvz`):
  // Dolphin boots one, and Minerva's NKit sets name every disc so. `.nkit` read as part of the title,
  // so every such copy was "not the same title"; the format is still the last extension's.
  const candidate = given.replace(NKIT, ".");
  // **A copy of another kind is another release** (DAT study, owner's decision 5): a bad dump, hack,
  // trainer or pirate copy of the game, or its fan translation, is refused by name, so a set that holds
  // `Game (USA) [b]` beside `Game (USA)` cannot serve the first for the second, which is unchecked.
  const theirKind = releaseKind([candidate]);
  if (theirKind !== null && theirKind !== (releaseKind([catalogue.title]) ?? releaseKind([catalogue.rom]))) {
    return `"${candidate}" is a ${KIND_WORDS[theirKind] ?? theirKind}`;
  }

  const wanted = titleOnly(catalogue.title);
  const have = titleOnly(candidate);
  if (have === "" || (have !== wanted && have !== titleOnly(catalogue.rom))) {
    const across = tosecAgainstOther(catalogue, candidate);
    if (across === undefined) return `"${candidate}" is not the same title`;
    if (across !== null) return across;
  }

  // **A copy naming no region is refused only for a main region** of the catalogue's (`REGION_TOKENS`,
  // which `parseQualifiers` reads), as before the wider rule (`regionOf`) read `(Scandinavia)`, TOSEC's
  // `(US)` or an arcade set's `(USA 940125)`: reading those refused 15 copies the test instance's set
  // indexes held (`Buzz! The Hollywood Quiz.7z` for its Scandinavian release). When both name one, the
  // copy names none the catalogue does not. A TOSEC copy's country code (`nameRegions`) is a region for
  // both, but refuses nothing where the catalogue names none: libretro's ZX Spectrum DAT names no game's
  // region, and Spain's games are TOSEC's `(ES)`: reading it there refused 40 of them (measured 2026-12-20).
  const theirs = nameRegions(candidate);
  const named = nameRegions(catalogue.title).length + nameRegions(catalogue.rom).length > 0;
  const main = parseQualifiers(catalogue.title).region !== "" || parseQualifiers(catalogue.rom).region !== "";
  if (theirs.length === 0 && main) return `"${candidate}" names no region`;
  const foreign = named ? foreignRegions(catalogue, candidate) : regionsIn(candidate);
  if (foreign.length > 0) return `"${candidate}" is for ${foreign.join(", ")}`;

  const revision = (name: string) => parseQualifiers(name).revision.toLowerCase();
  const wantedRevision = revision(catalogue.title) || revision(catalogue.rom);
  if (revision(candidate) !== wantedRevision) return `"${candidate}" is ${revision(candidate) || "the first release"}, not ${wantedRevision || "the first release"}`;

  // Languages differ only when both name theirs: a name without them is an older spelling of the same
  // release, but `(En,Fr,De)` and `(Fr,De)` are two releases.
  const wantedLanguages = languagesIn(catalogue.title).length > 0 ? languagesIn(catalogue.title) : languagesIn(catalogue.rom);
  const theirLanguages = languagesIn(candidate);
  if (wantedLanguages.length > 0 && theirLanguages.length > 0 && [...wantedLanguages].sort().join(",") !== [...theirLanguages].sort().join(",")) {
    return `"${candidate}" is in ${theirLanguages.join(", ")}, not ${wantedLanguages.join(", ")}`;
  }

  const wantedDisc = discNumber(catalogue.rom) ?? discNumber(catalogue.title);
  if (discNumber(candidate) !== wantedDisc) return `"${candidate}" is another disc`;

  const special = new Set([...specialTags(catalogue.title), ...specialTags(catalogue.rom)]);
  const theirSpecial = specialTags(candidate);
  for (const tag of theirSpecial) if (!special.has(tag)) return `"${candidate}" is a ${tag} release`;
  for (const tag of special) if (!theirSpecial.has(tag)) return `"${candidate}" is not the ${tag} release`;

  const extension = extensionOf(candidate);
  if (!playableFormat(catalogue.platformSlug, extensionOf(catalogue.rom), extension)) return `"${candidate}" is a .${extension} file this platform does not play`;
  return null;
}

/**
 * The regions `candidate` names that neither the catalogue's title nor its file does, when either names
 * one: another release of the game, whatever else agrees. The one place this rule lives. A copy
 * matched by its digest needs no name; a match by name refuses a file with any such region (Minerva's
 * last resort too, #2), and a trusted copy, served unchecked, also refuses a region where the
 * catalogue names none (`confidentMatch`).
 */
export function foreignRegions(catalogue: { title: string; rom: string }, candidate: string): string[] {
  const regions = new Set([...nameRegions(catalogue.title), ...nameRegions(catalogue.rom)].map((region) => region.toLowerCase()));
  if (regions.size === 0) return [];
  return nameRegions(candidate).filter((region) => !regions.has(region.toLowerCase()));
}

/**
 * **An archive's own name**: its file name when its folders are a set folder of this platform, else its
 * whole path (ADR-0049, amended 2026-12-20). The one place this rule lives; every archive-level check
 * (`confidentArchive`, `trustedArchive`, and through them the job, the listed copy, a disc's whole archive
 * and Minerva's) reads an archive by it.
 *
 * A set index keeps an archive under its path, and read whole the path is part of its title, so a set
 * that files its games in folders was never trusted by name. Its file name is read alone only where the
 * folders are known to say nothing the name does not, from the sets' own data:
 *
 * - **the platform's folder of a TOSEC-ISO item** (`TOSEC_ISO_FOLDERS`, the folder `RRomsSet.folder` reads
 *   such an item by: `Saturn/Games/[ISO]/…`), when the name is TOSEC's, whose name says everything its
 *   folders do (format aside);
 * - **the folder No-Intro and Redump name the system's set by** (the platform's `libretroName`,
 *   `Sega - Saturn/`), once or nested (`Sega - Saturn/Sega - Saturn/`), and nothing else in the path.
 *
 * Any other folder keeps the path: another system's folder (`Sega - Dreamcast/`, `Sony - PlayStation/`
 * on PSP), a look-alike (`Sega - Saturn (Hacks)/`, `Not Sega - Saturn/`), a folder below the set's
 * (`Sega - Saturn/Hacks/`) or above it, and a non-TOSEC name in a TOSEC-ISO folder, whose words may be
 * what tells it from the game.
 */
export function ownName(platformSlug: string, archiveName: string): string {
  const slash = archiveName.lastIndexOf("/");
  if (slash < 0) return archiveName;
  const folder = archiveName.slice(0, slash + 1);
  const own = archiveName.slice(slash + 1);
  // @full-only
  for (const folders of Object.values(TOSEC_ISO_FOLDERS)) {
    for (const [tosecFolder, slug] of Object.entries(folders)) {
      if (slug === platformSlug && folder.startsWith(tosecFolder)) return tosecName(own) === null ? archiveName : own;
    }
  }
  // @end-full
  const setFolder = resolvePlatform(platformSlug)?.libretroName ?? "";
  return setFolder !== "" && folder.slice(0, -1).split("/").every((segment) => segment === setFolder) ? own : archiveName;
}

/**
 * Whether an archive's name is confidently the catalogued game's: `confidentMatch` without the format,
 * which its members carry. An archive in a set folder is judged by its own name ({@link ownName}).
 */
export function confidentArchive(catalogue: { title: string; rom: string; platformSlug: string }, archiveName: string): string | null {
  const stem = ownName(catalogue.platformSlug, archiveName).replace(/\.(zip|7z|rar)$/i, "");
  const why = confidentMatch({ ...catalogue, platformSlug: "" }, `${stem}.${extensionOf(catalogue.rom) || "bin"}`);
  return why === null || / does not play$/.test(why) ? null : why;
}

/**
 * **Whether a copy confident by name may be served without the catalogue's checksum** (ADR-0049, amended
 * 2026-12-20): null when it may, else why not. The one place this rule lives; everything that serves a
 * trusted copy unchecked asks it, and everything that only counts a source (holdings, 1G1R, the health
 * census, the job's choice of what to download) asks {@link confidentMatch}.
 *
 * A TOSEC-named copy of a game the catalogue names another way (a No-Intro game, libretro's ZX Spectrum
 * DAT) is the same game by title, publisher and country, but TOSEC and No-Intro dump some games
 * differently: such a copy is served only when its checksum is the catalogue's, which the job checks
 * and Ether checks where a source declares it. A TOSEC copy of a TOSEC-named game, and every other
 * copy, is served on its name as before.
 */
export function trustedMatch(catalogue: { title: string; rom: string; platformSlug: string }, candidate: string): string | null {
  return confidentMatch(catalogue, candidate) ?? acrossConventions(catalogue, candidate);
}

/** {@link trustedMatch} for an archive's name: {@link confidentArchive}, and the same rule. */
export function trustedArchive(catalogue: { title: string; rom: string; platformSlug: string }, archiveName: string): string | null {
  return confidentArchive(catalogue, archiveName) ?? acrossConventions(catalogue, ownName(catalogue.platformSlug, archiveName));
}

function acrossConventions(catalogue: { title: string; rom: string }, candidate: string): string | null {
  if (tosecName(candidate) === null || tosecName(catalogue.title) !== null || tosecName(catalogue.rom) !== null) return null;
  return `"${candidate}" is named the TOSEC way and the catalogue's game is not, so it is served only when its checksum is the catalogue's`;
}

/** Whether a file of `extension` stands for the catalogue's `.wanted` file on this platform. */
export function playableFormat(platformSlug: string, wanted: string, extension: string): boolean {
  if (extension === "") return false;
  if (extension === wanted) return true;
  const platform = resolvePlatform(platformSlug);
  if (platform === null) return false;
  return platform.extensions.includes(extension) || (platform.media === "optical" && COMPRESSED_IMAGES.has(extension));
}

/** The archive.org identifiers and Minerva set paths r-Roms names for a platform. */
// @full-only
export async function trustedSets(host: Host, platformSlug: string): Promise<ReadonlySet<string>> {
  try {
    return await new RRomsIndexer(host).idsFor(platformSlug);
  } catch {
    return new Set();
  }
}
// @end-full
// This edition names no set, so one is trusted by what it holds (`namesAsDumped`), found when the platform's index was built.
// @marketplace export async function trustedSets(host, platformSlug) { return await new CollectionIndexer(host.kv).trusted(platformSlug); }

/** The sets whose XISOs may be a platform's games: the owner's (`XISO_SETS`). */
// @full-only
export async function xisoSets(_host: Host, platformSlug: string): Promise<readonly string[]> {
  return XISO_SETS[platformSlug] ?? [];
}
// @end-full
// @marketplace export async function xisoSets(host, platformSlug) { return platformSlug === "xbox" ? [...(await trustedSets(host, platformSlug))] : []; }

/** A trusted copy served for one catalogue file, remembered by the catalogue's SHA-1. */
export interface TrustedCopy {
  blob: string;
  size: number;
  /** The served file's own name: the archive's when it is served whole, else the member's. */
  name: string;
  mime: string;
  /** Where it came from: `<identifier>/<archive>` and the member chosen. */
  origin: string;
  at: string;
}

export function trustedKey(sha1: string): string {
  return `trusted:v1:${sha1.toLowerCase()}`;
}

export async function rememberTrusted(host: Host, sha1: string, copy: TrustedCopy): Promise<void> {
  await host.kv.put(trustedKey(sha1), JSON.stringify(copy));
  noteKept(copy.blob);
}

/** The remembered copy, read one byte before it is believed: the cache evicts, KV does not. */
export async function checkTrusted(host: Host, sha1: string): Promise<TrustedCopy | null> {
  if (!sha1) return null;
  let copy: TrustedCopy | null = null;
  try {
    const raw = await host.kv.get(trustedKey(sha1));
    copy = raw === null ? null : (JSON.parse(raw) as TrustedCopy);
  } catch {
    copy = null;
  }
  if (copy === null || typeof copy.blob !== "string" || typeof copy.size !== "number") return null;
  try {
    if (toBytes(await host.cache.read(copy.blob, { offset: 0, length: 1 })).length > 0) return copy;
  } catch {
    // Evicted: forgotten below, and found again by a job.
  }
  await host.kv.delete(trustedKey(sha1));
  return null;
}

/** The `<identifier>/<path>` a trusted copy's origin starts with, for an archive in the index. */
export function archiveOrigin(archive: { identifier: string; name: string }): string {
  return `${archive.identifier}/${archive.name}`;
}
