// The listed copy: the copy a one-file game's RomM listing names and its download serves (GLOSSARY.md).
//
// One decision (ADR-0050, ADR-0070, ADR-0071), made from local state only, never the debrid: the
// checksum-proven file, a trusted set's archive that loads sooner or that stands in for a proven file
// the index lacks (#5), or Minerva's archive for a game only Minerva holds. Everything that needs it
// asks this module: the RomM listing (`listedArchives`), the archive's own ticket and its job
// (`listedCopySource`, `prepareListedCopy`), and Ether's own player, whose tiers take the decision as
// their input (`intake/resolve.ts`) and serve a remembered copy or an archive whole only where the
// decision does (`servesCopy`, `servesWhole`). So a client is never told one file and sent another.
//
// Obtaining the listed archive is here too: a copy already held, else the debrid's copy of the same
// file at the same size, else archive.org's, fetched by the job and kept only when it holds this game.
//
// **Decided once a call, never stored** (ADR-0070, "Cost"): the answer depends on absent records and the
// r-Roms list, which change apart from it. A listing page reads each shared record once
// (`readOnce`); a resolve asks one memoised decision (`decisionFor`). A play bounds it by the viewer's
// deadline and answers pending when it runs out; a listing never does, so it always names the right file.

import { listedFromSources } from "./source-copies.ts";
import { readShelf } from "../sources/source-plugins.ts";
import { LISTING } from "../edition.ts";
import type { CacheService, Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, archiveUrl, indexedArchive, isZip, itemFileUrl, wantedKeys, zipGames, type DiscImage, type SetArchive } from "../providers/collections.ts";
import {
  KEY as MINERVA_KEY,
  cleanSetPath,
  debridWholeSource,
  LOOSE_FIRST,
  looseWhole,
  sameArchiveIn,
  storedIndex,
  wholeArchiveFor,
  withFileDigest,
  type DebridCopy,
  type MinervaIndex,
} from "../providers/minerva.ts";
import { BlobStore } from "../sources/blob.ts";
import { toBytes } from "../sources/bytes.ts";
import { debridPassedBy, noteDebridOffered } from "../sources/debrid-offers.ts";
import { noteKept } from "../sources/discard.ts";
import { isDiscPlatform, setArchive } from "../sources/platforms.ts";
import { releaseHolds } from "../sources/release-files.ts";
import { forgetUnfetched, knownAbsent, noteAbsent, noteUnfetched, passedBy } from "../sources/remote-streams.ts";
import { KEY as RROMS_KEY, RRomsIndexer } from "../sources/rroms.ts";
import { beyondAccount, noteRefusal } from "../sources/restricted.ts";
import { scopeSource } from "../sources/ticket-scope.ts";
import { checkTrusted, trustedArchive, trustedKey, trustedMatch, trustedSets, type TrustedCopy } from "../sources/trusted.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { REFUSED_PREFIX, refusedKey, refusedWhole, wholeCandidate, wholeSheet, zipDirectory } from "../sources/whole-archive.ts";
import { readRange } from "../sources/ranged-zip.ts";
import { XISO_SETS, checkXiso, startsAsXiso, xisoStem, XISO_DESCRIPTOR } from "../sources/xiso.ts";
import { IMAGE_CHD_PLATFORMS, discChd, listedChd } from "./disc-chd.ts";
import { publishedChdSet } from "./chd-set.ts";
import { decidingFetches, decidingSources } from "./provider-options.ts";
import { jobLabel } from "./request.ts";
import { refusedXisos } from "./xiso-checks.ts";
import type { Part } from "./resolve.ts";
import { baseOf, extensionOf } from "../sources/names.ts";

/**
 * How much smaller a trusted archive must be than a checksum-proven file on the same host before it is
 * chosen instead: a fifth less, so a near tie keeps the proof.
 */
export const QUICKER_TRUSTED_RATIO = 0.8;

/**
 * Platforms whose games are never listed as an archive served whole, however much sooner it loads.
 *
 * **Xbox:** Argosy hands an Xbox game to hakuX, an external app, as the file it saved, and keeps a ZIP
 * of one file as it is there: it unpacks one only on the platforms it lists as never playing a ZIP,
 * which Xbox is not among, or when the game lists more than one file (`ALWAYS_EXTRACT_ZIP_PLATFORMS`
 * in `data/download/ZipExtractor.kt`, `needsServerBuiltZipExtraction` in `RomMModels.kt`, 3.8.0). Its
 * built-in player unpacks at launch, an external app is not given that (`extractArchiveIfNeeded`,
 * `GameLauncher.kt`). hakuX opens an XISO or a full disc image and nothing else (`nc_disc_open`,
 * `native/core/xdvdfs.c`). So the trusted sets' ZIP of a Redump image would not boot: the game is
 * listed as its image, which the job takes out of that ZIP by its checksum, or as the XISO one of the
 * owner's XISO sets holds (`xisoCopy`, ADR-0070 amended 2026-12-18), which loads sooner and boots.
 */
const NEVER_WHOLE_ARCHIVE: ReadonlySet<string> = new Set(["xbox"]);

/** A one-file game as the decision reads it: its platform, its title and its one catalogued file. */
export interface OneFileGame {
  platformSlug: string;
  title: string;
  part: Pick<Part, "rom" | "sha1" | "kind">;
}

/**
 * A trusted set's file a one-file game is listed and served as, whole (ADR-0050, ADR-0070): because
 * it loads sooner than the checksum-proven file, or because there is no proven file at all (#5).
 * A ZIP (`kind` "zip", or absent), whose members are checked after the fetch, or a loose XISO.
 */
export type QuickerArchive = QuickerZip | QuickerXiso;

/** A trusted set's ZIP, served whole; after the fetch one member must be confidently the game. */
export interface QuickerZip extends QuickerFile {
  kind?: "zip";
}

/** An XISO of the owner's XISO sets (`xisoCopy`): a loose image, read by range before the fetch. */
export interface QuickerXiso extends QuickerFile {
  kind: "xiso";
  /** Its own SHA-1 as its set publishes it, which the fetched file must have. */
  imageSha1: string;
}

interface QuickerFile {
  identifier: string;
  /** The file's path in its set, as the index holds it. */
  name: string;
  url: string;
  /** The file's size as the index holds it: what the listing declares. */
  size: number;
  /** The checksum-proven file it stands in for, or null when the index holds none (#5). */
  proven: { identifier: string; name: string; size: number } | null;
  /**
   * The same archive in a Minerva set, by name and its torrent's exact size, which the debrid may
   * serve before archive.org's is fetched (ADR-0071); null when Minerva holds no such file or is off.
   */
  debrid: DebridCopy | null;
}

/**
 * What a one-file game is listed and downloaded as (ADR-0070, ADR-0071):
 *
 * - **`quicker`**: a trusted set's archive, whole, with or without a proven file; served from a held
 *   copy, else the debrid's copy of the same file at the same size, else archive.org's;
 * - **`debrid`**: on a disc platform with neither a proven file nor a trusted archive on archive.org, a
 *   Minerva set's archive confidently this game, whole, at its torrent's exact size: served by the
 *   debrid alone, or refused with the reason;
 * - **`proven`**: the catalogue's file, checksum-proven on archive.org, under its own name and size;
 * - **`unproven`**: no checksum-proven file to serve and no trusted archive chosen (or the archive.org
 *   source is off), so the game is listed as the catalogue's file and served only as a copy in its
 *   format: a trusted set's archive is not served whole under that listing (#5).
 */
export type ListedCopy =
  | { kind: "quicker"; archive: QuickerArchive }
  | { kind: "debrid"; copy: DebridCopy }
  /** `passed`: why the archive that would be listed instead is passed by now (`passedBy`). */
  | { kind: "proven"; passed?: string }
  | { kind: "unproven"; passed?: string };

/**
 * One call's decision for one game: worked out on the first ask and remembered for the rest of the
 * call, never stored. `"out-of-time"` only when it was given a deadline and reached it.
 */
export type ListedDecision = () => Promise<ListedCopy | "out-of-time">;

/**
 * The decision for a game, made at most once however many tiers of one call ask it. `mayRead` is asked
 * before each read that could overrun a play's deadline; without it the decision always finishes.
 */
export function decisionFor(host: Host, game: OneFileGame, mayRead?: () => boolean): ListedDecision {
  let made: Promise<ListedCopy | "out-of-time"> | undefined;
  return () => (made ??= decide(host, game, mayRead ?? (() => true)));
}

/** The decision with no deadline: what a listing, a ticket and a job ask. */
export async function decideCopy(host: Host, game: OneFileGame): Promise<ListedCopy> {
  const listed = await decide(host, game, () => true);
  // Unreachable without a deadline; read as the catalogue's file, which serves nothing whole.
  return listed === "out-of-time" ? { kind: "unproven" } : listed;
}

/**
 * **The one decision** (ADR-0050, ADR-0070, ADR-0071).
 *
 * A trusted archive is an archive in the platform's index that r-Roms names the set of, confidently
 * this game by name, on archive.org, not one already read without the game (`knownAbsent`), and either
 *
 * - beside a checksum-proven loose file the job would download, at most {@link QUICKER_TRUSTED_RATIO}
 *   of its size: same host, same rate, so the smaller loads sooner; or
 * - **with no checksum-proven file at all, on a disc platform** (#5), when the job may download it:
 *   ADR-0049 would serve its copy, and on a disc platform that copy is routinely another format (an
 *   RVZ for an ISO), served whole. On a cartridge platform the set's archive holds the catalogue's
 *   file by checksum almost always, which is served as the listed file, so the game stays `unproven`.
 *
 * With no trusted archive and no proven file on a disc platform, Minerva's archive confidently the
 * game at its torrent's exact size is the `debrid` copy.
 *
 * Reads only local state: the index's digest and name buckets, the r-Roms index, the absent record, the
 * Minerva index and the owner's settings and limits.
 */
async function decide(host: Host, game: OneFileGame, mayRead: () => boolean): Promise<ListedCopy | "out-of-time"> {
  const { platformSlug, title, part } = game;
  if (platformSlug === "" || !/^[0-9a-f]{40}$/i.test(part.sha1.trim())) return { kind: "unproven" };
  // The set index is archive.org's: with that source off it is not consulted at all.
  const enabled = await decidingSources(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return { kind: "unproven" };
  if (!mayRead()) return "out-of-time";
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const proven = await new CollectionIndexer(host.kv, { blobs }).lookupDigest(platformSlug, part.sha1, blobs).catch(() => null);
  const otherwise: ListedCopy = proven === null ? { kind: "unproven" } : { kind: "proven" };
  // **A format the platform's emulator opens loose, first** (`LOOSE_FIRST`, owner's decision
  // 2026-12-18): Argosy launches a Wii U game from a WUA and not from the catalogue's disc image, nor
  // from a trusted set's ZIP of encrypted NUS content, so a WUA confidently the game is what it is
  // listed as, whatever else archive.org holds.
  if (LOOSE_FIRST.has(platformSlug)) {
    if (!mayRead()) return "out-of-time";
    const loose = await minervaWhole(host, platformSlug, (index, sets) => wholeArchiveFor(index, { title, rom: part.rom, platformSlug }, sets, { looseOnly: true }));
    if (loose !== null) return { kind: "debrid", copy: loose };
  }
  // **A game that is a ZIP is listed as itself** (`zipGames`, DOS: ADR-0096): its catalogue file is the
  // item's ZIP, which DOSBox Pure mounts as it is. Another archive listed in its place would reach Grout
  // as a folder set it unpacks, and Grout launches the folder's first file.
  if (zipGames(platformSlug)) return otherwise;
  // Neither a trusted set's archive nor Minerva's: either would be served packed (`NEVER_WHOLE_ARCHIVE`).
  // An XISO of the owner's sets is a loose image, and is (`xisoCopy`).
  if (NEVER_WHOLE_ARCHIVE.has(platformSlug)) {
    if (!(XISO_SETS[platformSlug]?.length)) return otherwise;
    if (!mayRead()) return "out-of-time";
    const xiso = await xisoCopy(host, game, proven);
    if (xiso !== null && "why" in xiso) return { ...otherwise, passed: xiso.why };
    return xiso === null ? otherwise : { kind: "quicker", archive: xiso };
  }
  if (proven === null) {
    // A cartridge platform's set archive holds the listed file by checksum almost always (above).
    if (!isDiscPlatform(platformSlug)) return otherwise;
  } else if (!(await decidingFetches(host, platformSlug, proven.size))) {
    // Streamed rather than fetched by a job: the proven file is served, and nothing is quicker.
    return otherwise;
  }
  // **No trusted archive on archive.org for a game with no proven file** (ADR-0071): a Minerva set's
  // archive confidently the game, at its torrent's exact size, served by the debrid. Not where
  // archive.org's archive is the game's but passed by (noted absent, over the owner's limit): Minerva's
  // file of the same name would be the same archive.
  //
  // **A Wii WBFS only where archive.org holds no archive of the game at all** (`archived`): its
  // uploader's torrent is 5.3 TB, which no debrid plan holds whole, so listing it over an archive.org
  // archive a play can still check by its member's checksum would trade a slow copy for none.
  const orMinerva = async (archived: boolean): Promise<ListedCopy | "out-of-time"> => {
    if (proven !== null) return otherwise;
    if (!mayRead()) return "out-of-time";
    const copy = await minervaWhole(host, platformSlug, (index, sets) => wholeArchiveFor(index, { title, rom: part.rom, platformSlug }, sets));
    if (copy === null) return otherwise;
    // A ZIP, or a format the platform's emulator opens loose (`LOOSE_WHOLE`: a Wii U WUA, a Wii WBFS).
    if (isZip(copy.name)) return { kind: "debrid", copy };
    if (!looseWhole(platformSlug, copy.name) || (archived && !LOOSE_FIRST.has(platformSlug))) return otherwise;
    return { kind: "debrid", copy };
  };
  // **Check trusted sets before reading name buckets**: a checksum-proven file can only be beaten by a
  // quicker archive from a set r-Roms names (`orMinerva` returns `otherwise` when `proven !== null`), so
  // reading name buckets on a platform with no trusted sets discards every byte read.
  const trusted = await trustedSets(host, platformSlug);
  if (!mayRead()) return "out-of-time";
  if (proven !== null && trusted.size === 0) return otherwise;
  const named = await indexedArchive(host, platformSlug, title, part.rom, mayRead, false, part.kind ?? null).catch(() => null);
  if (named === "out-of-time") return "out-of-time";
  if (named === null) return await orMinerva(false);
  // **A trusted set's archive of the game before the name lookup's own choice**, which weighs names and
  // sizes but not trust: on PlayStation 2, 8,657 of the 8,727 one-file games a trusted Redump set holds
  // under their exact name were looked up to an untrusted set's archive, often of the same size, and
  // so listed as the catalogue's file rather than the trusted archive (audit, 2026-12-18).
  const candidate = trusted.has(named.identifier) ? named : ((await trustedArchiveOf(host, game, trusted)) ?? named);
  // Only a ZIP is served whole; a loose file in the index is matched by its checksum or not at all.
  // **Not a 7z or RAR** (2026-12-18): Grout unpacks only a ZIP (`asFolderFor`), so a 7z would reach it
  // packed. Its file is taken out by checksum instead, as it was before; 57 games in `catalogue-30`.
  if (!isZip(candidate.name)) return await orMinerva(true);
  if (proven !== null) {
    if (candidate.identifier === proven.identifier && candidate.name === proven.name) return otherwise;
    if (!(candidate.size > 0 && candidate.size <= proven.size * QUICKER_TRUSTED_RATIO)) return otherwise;
  } else if (!(candidate.size > 0 && (await decidingFetches(host, platformSlug, candidate.size)))) {
    // Over the owner's download limit the index tier refuses it (`overOwnerLimits`): not served.
    return otherwise;
  }
  if (trustedArchive({ title, rom: part.rom, platformSlug }, candidate.name) !== null) return await orMinerva(false);
  if (!trusted.has(candidate.identifier)) return await orMinerva(true);
  // **Read and found not to hold the game** (`noteAbsent`): it stops being chosen, and the game is
  // listed and served as the proven file again, or as the catalogue's file with none. Holding no
  // member with the catalogue's checksum is not that: a trusted copy in another format never does
  // (`lookupIndex`). One gone from its address, or waiting after failed fetches, is passed by the same way:
  // the listing then names what is served meanwhile (ADR-0119).
  const passed = await passedBy(host.kv, part.sha1, candidate.url);
  if (passed !== null) return { ...otherwise, passed: `${archiveOrigin(candidate)}: ${passed}` };
  // **An item only signed-in users may download, with no account saved** (`sources/restricted.ts`):
  // the job's fetch would end in a 401 on every retry while the device waits.
  if (await beyondAccount(host, candidate.identifier)) return otherwise;
  const provenFile = proven === null ? null : { identifier: proven.identifier, name: proven.name, size: proven.size };
  const name = baseOf(candidate.name);
  if (!mayRead()) return "out-of-time";
  const debrid = await minervaWhole(host, platformSlug, (index, sets) => sameArchiveIn(index, name, candidate.size, sets));
  return { kind: "quicker", archive: { kind: "zip", ...candidate, proven: provenFile, debrid } };
}

/**
 * The smallest archive a trusted set holds under one of the game's lookup keys and confidently the
 * game by name, or null: the quicker load among the trusted copies (ADR-0070).
 */
async function trustedArchiveOf(host: Host, game: OneFileGame, trusted: ReadonlySet<string>): Promise<{ identifier: string; name: string; url: string; size: number } | null> {
  if (trusted.size === 0) return null;
  const names = { title: game.title, rom: game.part.rom, platformSlug: game.platformSlug };
  let chosen: SetArchive | null = null;
  for (const archive of await underGameKeys(host, game, (indexer, key, blobs) => indexer.candidates(game.platformSlug, key, blobs))) {
    if (!trusted.has(archive.identifier) || !isZip(archive.name) || !(archive.size > 0)) continue;
    if (trustedArchive(names, archive.name) !== null) continue;
    if (chosen === null || archive.size < chosen.size) chosen = archive;
  }
  return chosen === null ? null : { identifier: chosen.identifier, name: chosen.name, url: archiveUrl(chosen), size: chosen.size };
}

/**
 * **The XISO an Xbox game is listed and served as** (ADR-0070, amended 2026-12-18): an image of one of
 * the owner's XISO sets (`XISO_SETS`) the index files under the game's name, confidently this release
 * by name (`trustedMatch`: title, region, revision, disc and special tags), not one fetched or read
 * by range and found not to be it (`knownAbsent`), that a job may fetch, and, beside a checksum-proven
 * file, at most {@link QUICKER_TRUSTED_RATIO} of its size. Its name exactly the catalogue's first, then
 * the newest set's. Local state only, like the rest of the decision.
 */
async function xisoCopy(
  host: Host,
  game: OneFileGame,
  proven: { identifier: string; name: string; size: number } | null,
): Promise<QuickerXiso | { why: string } | null> {
  const { platformSlug, title, part } = game;
  const sets = new Set(XISO_SETS[platformSlug] ?? []);
  const stem = part.rom.replace(/\.[^.]+$/, "").toLowerCase();
  const fits: Array<DiscImage & { sha1: string }> = [];
  for (const image of await underGameKeys(host, game, (indexer, key, blobs) => indexer.discImages(platformSlug, key, blobs))) {
    if (!sets.has(image.identifier) || !(image.size > 0) || typeof image.sha1 !== "string") continue;
    if (trustedMatch({ title, rom: part.rom, platformSlug }, `${xisoStem(baseOf(image.name))}.iso`) === null) fits.push({ ...image, sha1: image.sha1 });
  }
  const exact = (image: DiscImage): number => (xisoStem(baseOf(image.name)).toLowerCase() === stem ? 1 : 0);
  fits.sort((a, b) => exact(b) - exact(a) || b.published.localeCompare(a.published));
  // An image maintenance read and found no Xbox game in (`xiso-checks.ts`) is never listed.
  const refused = fits.length > 0 ? await refusedXisos(host.kv) : new Set<string>();
  for (const image of fits) {
    const url = itemFileUrl(image.identifier, image.name);
    if (refused.has(image.sha1.toLowerCase()) || (await knownAbsent(host.kv, part.sha1, url)) || (await beyondAccount(host, image.identifier))) continue;
    if (proven !== null ? !(image.size <= proven.size * QUICKER_TRUSTED_RATIO) : !(await decidingFetches(host, platformSlug, image.size))) continue;
    // Waiting after failed fetches: the game's own file meanwhile, not a lesser XISO for so short a time.
    const waiting = await passedBy(host.kv, part.sha1, url);
    if (waiting !== null) return { why: `${archiveOrigin(image)}: ${waiting}` };
    return { kind: "xiso", identifier: image.identifier, name: image.name, url, size: image.size, imageSha1: image.sha1, proven, debrid: null };
  }
  return null;
}

/**
 * Every entry the platform's index files under one of the game's lookup keys (`wantedKeys`), each once
 * (by its origin), in the keys' order: what `read` answers for each key, an unreadable bucket as none.
 */
async function underGameKeys<T extends { identifier: string; name: string }>(
  host: Host,
  game: OneFileGame,
  read: (indexer: CollectionIndexer, key: string, blobs: BlobStore) => Promise<readonly T[]>,
): Promise<T[]> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const seen = new Set<string>();
  const out: T[] = [];
  for (const key of wantedKeys(game.title, game.part.rom)) {
    for (const entry of await read(indexer, key, blobs).catch((): readonly T[] => [])) {
      const origin = archiveOrigin(entry);
      if (seen.has(origin)) continue;
      seen.add(origin);
      out.push(entry);
    }
  }
  return out;
}

/** The set paths of a list of r-Roms sets, for as long as the list is held (`RRomsIndexer.setsFor`). */
const minervaPaths = new WeakMap<readonly { id: string }[], ReadonlySet<string>>();

/**
 * A file of Minerva's stored index for a platform, as `pick` chooses it among the sets r-Roms names
 * for Minerva (ADR-0071); null when Minerva or r-Roms is off, or no index is stored. Local state only:
 * the owner's settings, the r-Roms index and the Minerva index, each the platform's, never a fetch.
 */
async function minervaWhole(
  host: Host,
  platformSlug: string,
  pick: (index: MinervaIndex, sets: ReadonlySet<string>) => DebridCopy | null,
): Promise<DebridCopy | null> {
  const enabled = await decidingSources(host);
  if (enabled === undefined || !enabled.includes(MINERVA_KEY) || !enabled.includes(RROMS_KEY)) return null;
  const index = await storedIndex(host, platformSlug).catch(() => null);
  if (index === null) return null;
  const shelf = LISTING ? await readShelf(host, platformSlug) : null;
  const named = shelf !== null && Object.keys(shelf.files).length > 0 ? shelf.minerva.map((id) => ({ id })) : await new RRomsIndexer(host).setsFor(platformSlug, "minerva").catch(() => []);
  let sets = minervaPaths.get(named);
  if (sets === undefined) {
    sets = new Set(named.map((set) => cleanSetPath(set.id)).filter((path): path is string => path !== null));
    minervaPaths.set(named, sets);
  }
  return sets.size === 0 ? null : pick(index, sets);
}

/**
 * **Whether a remembered trusted copy may answer the game's own resolve** (ADR-0070): only where the
 * decision serves it. A game listed as its proven file is served as that file, so a copy remembered
 * before (its archive since read without the game, or no longer the quicker load) is passed by rather
 * than served under the proven file's name and size. A game listed as the catalogue's file with no
 * proven one is served a copy in that file's format only: one served whole, in another format, is
 * another name and size than the listing's (#5). Not forgotten: the decision may choose its archive again.
 */
export function servesCopy(listed: ListedCopy, copy: TrustedCopy, rom: string): boolean {
  if (listed.kind === "quicker") return copiedFrom(copy, listed.archive);
  if (listed.kind === "proven") return false;
  return extensionOf(copy.name) === extensionOf(rom);
}

/**
 * Whether a trusted set's archive may be served **whole** to a one-file game's own resolve: only when
 * the decision lists the game as that archive (ADR-0070, #5). Otherwise the listing names the
 * catalogue's file, and the archive is another name and size, so it is refused with the reason and the
 * play falls to the next source.
 */
export function servesWhole(listed: ListedCopy, archive: { identifier: string; name: string }): boolean {
  return listed.kind === "quicker" && archiveOrigin(listed.archive) === archiveOrigin(archive);
}

/** What a chosen archive stands in for, in words for a log line or a reason. */
export function provenWords(archive: QuickerArchive): string {
  return archive.proven === null
    ? "as the only copy: the index holds no checksum-proven file (#5)"
    : `before ${archive.proven.identifier}/${archive.proven.name} (${archive.proven.size} bytes, checksum-proven): same host, smaller download`;
}

/** The `<identifier>/<path>` a trusted copy's origin starts with, for an archive in the index. */
export function archiveOrigin(archive: { identifier: string; name: string }): string {
  return `${archive.identifier}/${archive.name}`;
}

/** Whether a remembered trusted copy was taken from this archive: as the archive whole, or a member of it. */
export function copiedFrom(copy: TrustedCopy, archive: { identifier: string; name: string }): boolean {
  const origin = archiveOrigin(archive);
  return copy.origin === origin || copy.origin.startsWith(`${origin} (`);
}

/** The MIME type an archive is served whole under; a loose image (an XISO) is plain bytes. */
export function archiveMime(name: string): string {
  const extension = extensionOf(name);
  return extension === "7z"
    ? "application/x-7z-compressed"
    : extension === "rar"
      ? "application/vnd.rar"
      : extension === "zip"
        ? "application/zip"
        : "application/octet-stream";
}

// ---------------------------------------------------------------------------------------------------
// The listing

/** What a client is told a game's one file is when it is served as the archive. */
export interface ListedArchive {
  /** The archive's own file name, without its set's folders: what the client saves and asks for. */
  name: string;
  size: number;
  /**
   * Listed as a folder set to unpack, not one file (`asFolderFor`): a client that keeps a one-file ZIP
   * packed is shown the archive as a game of several files, which it always unpacks.
   */
  folder?: boolean;
  /** A trusted set's CHD (`listedChd`), served by a `chd` ticket whatever the game's number of files. */
  chd?: boolean;
  /**
   * A multi-disc game published as the ZIP of its discs' CHDs (`intake/chd-set.ts`): a folder set, its
   * size the published item's, served as the item itself.
   */
  chdSet?: boolean;
}

/**
 * **A trusted ZIP is listed to Grout as a folder set** (ADR-0070, amended 2026-12-18). Grout keeps a
 * one-file game's `.zip` packed unless its `UnzipDownloads` setting is on (off by default,
 * `ui/download.go`), and no firmware's disc emulator it names opens a packed ZIP of a cue sheet and
 * its tracks, nor Dolphin a ZIP of an RVZ. A game with `has_multiple_files` it always unpacks into a
 * folder and launches from there (`download/extract.go`, `ExtractMultiFile`). Argosy is listed the
 * archive as one file: it unpacks one on every platform a trusted archive is listed for
 * (`ALWAYS_EXTRACT_ZIP_PLATFORMS`, or a ZIP of several files anywhere, `ZipExtractor.shouldExtractArchive`).
 * A CHD stays one file for both.
 */
export function asFolderFor(argosy: boolean, archive: ListedArchive | undefined): ListedArchive | undefined {
  if (archive === undefined || argosy || !isZip(archive.name)) return archive;
  return { ...archive, folder: true };
}

/** The archive as the listing names it, or null when the decision lists the catalogue's own file. */
export function listedAs(listed: ListedCopy): ListedArchive | null {
  if (listed.kind === "quicker") return { name: baseOf(listed.archive.name), size: listed.archive.size };
  if (listed.kind === "debrid") return { name: listed.copy.name, size: listed.copy.size };
  return null;
}

/**
 * The games on a page that are listed as an archive, by game id: a one-file game's listed copy, and a
 * disc game listed as one CHD from a trusted set (`intake/disc-chd.ts`, ADR-0070 amended 2026-12-17).
 *
 * **No host call per game** (ADR-0070, "Cost"): every read the decision makes is of something a whole
 * platform shares (the index's lookup record, its `DIGEST_BUCKETS` and `LOOKUP_BUCKETS`, the r-Roms
 * index, the absent records' `SHARDS`, the owner's settings), so the page reads each once
 * ({@link readOnce}) however many games it holds. A platform whose sets publish no loose file with a
 * checksum (most cartridge platforms) stops at the lookup record. Never bounded by a deadline: what a
 * page names is what its download serves.
 */
export async function listedArchives(
  host: Host,
  games: ReadonlyArray<{ id: number; platformSlug: string; title: string; fsName?: string; parts: ReadonlyArray<{ romName: string; sha1: string }> }>,
  /** `argosy`: the listing is Argosy's (`wantsDiscEntries`), which a one-image game's CHD is listed to. */
  options: { argosy?: boolean } = {},
): Promise<Map<number, ListedArchive>> {
  const out = new Map<number, ListedArchive>();
  const view = readOnce(host);
  for (const game of games) {
    if (game.parts.length > 1) {
      const files = game.parts.map((part) => ({ rom: part.romName, sha1: part.sha1 }));
      const chd = await discChd(view, { platformSlug: game.platformSlug, title: game.title, files }).catch(() => null);
      if (chd !== null) {
        out.set(game.id, listedChd(chd));
        continue;
      }
      // **A multi-disc game published as its CHDs' ZIP** (`intake/chd-set.ts`): listed as the folder set
      // it was, at the size of the ZIP its published item is, as the publish recorded it.
      const set = await publishedChdSet(view, game.platformSlug, game.id).catch(() => null);
      if (set !== null) out.set(game.id, { name: `${game.fsName ?? game.title}.zip`, size: set.size, folder: true, chdSet: true });
      continue;
    }
    if (game.parts.length !== 1) continue;
    const part = game.parts[0]!;
    // **A one-image disc game as its CHD, to Argosy alone** (`IMAGE_CHD_PLATFORMS`: PSP, ADR-0070 amended
    // 2026-12-18). Smaller than the Redump ZIP and nothing to unpack; Grout keeps the shape it had.
    if (options.argosy === true && IMAGE_CHD_PLATFORMS.has(game.platformSlug)) {
      const chd = await discChd(view, { platformSlug: game.platformSlug, title: game.title, files: [{ rom: part.romName, sha1: part.sha1 }] }).catch(() => null);
      if (chd !== null) {
        out.set(game.id, listedChd(chd));
        continue;
      }
    }
    const listed = await decideCopy(view, { platformSlug: game.platformSlug, title: game.title, part: { rom: part.romName, sha1: part.sha1 } }).catch(() => null);
    const archive = listed === null ? null : listedAs(listed);
    if (archive !== null) out.set(game.id, archive);
  }
  return out;
}

/**
 * The size of each disc set served as its trusted set's own archive (ADR-0059), by game id, for the games
 * not already in `served`: the archive's, not the ZIP the plugin would build. 771,409,791 bytes was
 * listed for a 594,780,093-byte download (a 3DO game, 2026-12-19).
 *
 * No host call per game, as `listedArchives`: the index's buckets are the page's, and one key listing says
 * which sets are refused. So what `servedWhole` learns by asking about one game is not seen here: a built
 * ZIP that is ready this moment, a copy held past a refusal, or the debrid's copy of another size. Neither client checks a folder set's size.
 */
export async function wholeSizes(
  host: Host,
  games: ReadonlyArray<{ id: number; platformSlug: string; title: string; setName?: string; parts: ReadonlyArray<{ romName: string }> }>,
  served: ReadonlyMap<number, ListedArchive>,
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  const view = readOnce(host);
  let refused: Promise<Set<string>> | undefined;
  for (const game of games) {
    const roms = game.parts.map((part) => part.romName);
    if (served.has(game.id) || wholeSheet(game.platformSlug, roms) === null) continue;
    const candidate = await wholeCandidate(view, { platformSlug: game.platformSlug, title: game.title, roms }).catch(() => null);
    if (candidate === null) continue;
    const setName = setArchive(game.platformSlug, game.title, game.setName).name;
    refused ??= Promise.resolve(host.kv.list(REFUSED_PREFIX)).then((keys) => new Set(keys), () => new Set<string>());
    if ((await refused).has(refusedKey(game.platformSlug, setName)) && (await refusedWhole(view, game.platformSlug, setName)) !== null) continue;
    out.set(game.id, candidate.size);
  }
  return out;
}

/**
 * The host with its reads remembered for one listing: `kv.get` and the settings
 * ({@link readRecordsOnce}), and `cache.open`, each asked once per key.
 */
export function readOnce(host: Host): Host {
  const opens = new Map<string, Promise<Uint8Array>>();
  const cache: CacheService = Object.assign(Object.create(host.cache) as CacheService, {
    open: (blobRef: string) => {
      let opened = opens.get(blobRef);
      if (opened === undefined) {
        opened = Promise.resolve(host.cache.open(blobRef));
        opens.set(blobRef, opened);
      }
      return opened;
    },
  });
  return Object.assign(readRecordsOnce(host), { cache });
}

/**
 * The host with each KV record and the settings read once, for one call: a play asked for the same few
 * records (a platform's index pointer, the file's own records) up to five times. A key this call writes
 * is read again after it.
 */
export function readRecordsOnce(host: Host): Host {
  const gets = new Map<string, Promise<string | null>>();
  let settings: Promise<Record<string, unknown>> | undefined;
  const kv: KvService = Object.assign(Object.create(host.kv) as KvService, {
    get: (key: string) => {
      let got = gets.get(key);
      if (got === undefined) {
        got = Promise.resolve(host.kv.get(key));
        gets.set(key, got);
      }
      return got;
    },
    put: async (key: string, value: string) => {
      gets.delete(key);
      await host.kv.put(key, value);
      gets.delete(key);
    },
    delete: async (key: string) => {
      gets.delete(key);
      await host.kv.delete(key);
      gets.delete(key);
    },
  });
  const view = Object.assign(Object.create(host) as Host, { kv });
  if (host.settings !== undefined) {
    const read = host.settings;
    view.settings = { get: () => (settings ??= Promise.resolve(read.get())) };
  }
  return view;
}

// ---------------------------------------------------------------------------------------------------
// Obtaining the listed archive

/** Where a game's listed archive is remembered once fetched: under the trusted prefix, so it is kept (`keptRefs`). */
export function quickerKey(sha1: string): string {
  return `${trustedKey("")}quick:${sha1.trim().toLowerCase()}`;
}

/**
 * The remembered archive when it is still the one chosen, read one byte before it is believed: its own
 * record, or the game's trusted copy (`trusted:v1:<sha1>`) when that is the same archive, whole, which
 * the game's own resolve keeps after reading it (ADR-0049), so a download after a play fetches nothing.
 */
export async function heldQuicker(host: Host, sha1: string, chosen: QuickerArchive): Promise<TrustedCopy | null> {
  return (await ownRecord(host, sha1, chosen)) ?? (await wholeTrustedCopy(host, sha1, chosen));
}

async function wholeTrustedCopy(host: Host, sha1: string, chosen: QuickerArchive): Promise<TrustedCopy | null> {
  const copy = await checkTrusted(host, sha1);
  if (copy === null || !copiedFrom(copy, chosen)) return null;
  // A member taken out of it is another name and size than the listing's.
  return copy.name === baseOf(chosen.name) && copy.size === chosen.size ? copy : null;
}

async function ownRecord(host: Host, sha1: string, chosen: QuickerArchive): Promise<TrustedCopy | null> {
  let copy: TrustedCopy | null = null;
  try {
    const raw = await host.kv.get(quickerKey(sha1));
    copy = raw === null ? null : (JSON.parse(raw) as TrustedCopy);
  } catch {
    copy = null;
  }
  if (copy === null || typeof copy.blob !== "string" || typeof copy.size !== "number") return null;
  // Another archive chosen since (the index or the trusted sets changed): fetched anew.
  if (copy.origin !== archiveOrigin(chosen) || copy.size !== chosen.size) return null;
  try {
    if (toBytes(await host.cache.read(copy.blob, { offset: 0, length: 1 })).length > 0) return copy;
  } catch {
    // Evicted: forgotten below, and fetched again by the job.
  }
  await host.kv.delete(quickerKey(sha1));
  return null;
}

/**
 * The answer for a listed-archive ticket: the archive whole, at the size the listing declared. Ether
 * opens only the source with the ticket's id, so no other copy (the proven file, an extracted member)
 * can answer it. In order (ADR-0071): a copy already held; the debrid's copy of the same file, beside
 * the pending job that fetches archive.org's should it not open; archive.org's, pending while
 * `prepare-item` fetches it. A game only Minerva holds is the debrid's copy, or refused with the reason.
 */
export async function listedCopySource(
  host: Host,
  game: { platformSlug: string; title: string; part: Part },
  /** The size of the copy the ticket was minted for, when it says (`TicketScope`). */
  size: number | null = null,
  deadlineAt: number = Date.now() + 5_000,
): Promise<object> {
  const id = scopeSource({ kind: "quicker", size });
  const listed = await decideCopy(host, game);
  const refuse = (why: string): object => ({ sources: [], reasons: [`${game.part.rom}: ${why}; sync the library to download it`] });
  if (listed.kind !== "quicker" && listed.kind !== "debrid") {
    return refuse(`${listed.passed ?? "no trusted archive is the quicker copy of this game now"}, so it is listed as its own file again`);
  }
  // **Another copy chosen since the ticket was minted** (the first was found wrong, or the index was
  // rebuilt) is another size than the client was told, so this download is refused and the next names it.
  const now = listedAs(listed)!;
  if (size !== null && now.size !== size) return refuse(`it is listed as ${now.name} (${now.size} bytes) now, not the ${size} bytes this download was told`);
  if (LISTING) {
    const gone = async (why: string): Promise<unknown> => (listed.kind === "quicker" ? await noteUnfetched(host.kv, game.part.sha1, listed.archive.url, why) : undefined);
    return await listedFromSources(host, { ...game, what: "quicker", size: now.size }, id, now.name, deadlineAt, gone);
  }
  if (listed.kind === "debrid") return await debridOnly(host, game, listed.copy, id);
  const chosen = listed.archive;
  const held = await heldQuicker(host, game.part.sha1, chosen);
  if (held !== null) {
    return {
      sources: [
        {
          id,
          origin: "listed",
          pattern: "download",
          mime: held.mime,
          size: held.size,
          blobRef: held.blob,
          label:
            chosen.kind !== "xiso"
              ? `from a trusted r-Roms set, ${held.origin}, whole: the quicker load, matched by name, not by the catalogue's checksum`
              : `from the owner's XISO set, ${held.origin}: the quicker load, matched by name and its header, not by the catalogue's checksum`,
        },
      ],
      reasons: [`${held.origin} is served whole as listed, ${provenWords(chosen)} (ADR-0070)`],
    };
  }
  const offer = await debridOffer(host, game, chosen.debrid, id);
  return pendingFetch(game, chosen, offer);
}

/**
 * The unscoped resolve's answer for a one-file game the decision serves from the debrid (ADR-0071):
 * Ether's own player, which the RomM listing's download never is (its ticket is scoped). The same
 * order as the ticket's after a copy already held, which the caller has looked for: the debrid's copy
 * beside the pending job, or the debrid's alone for a game only Minerva holds. Null when the debrid
 * has nothing to offer, or the play's decision ran out of time, and the resolve goes on as before.
 */
export async function debridAnswer(host: Host, game: { platformSlug: string; title: string; part: Part }, decided: ListedDecision): Promise<object | null> {
  const listed = await decided().catch(() => null);
  if (listed === null || listed === "out-of-time") return null;
  if (listed.kind === "debrid") {
    const answer = await debridOnly(host, game, listed.copy, wholeId(listed.copy));
    return answer.sources.length > 0 ? answer : null;
  }
  if (listed.kind !== "quicker" || listed.archive.debrid === null) return null;
  if ((await heldQuicker(host, game.part.sha1, listed.archive)) !== null) return null;
  const offer = await debridOffer(host, game, listed.archive.debrid, wholeId(listed.archive.debrid));
  return offer.source === null ? null : pendingFetch(game, listed.archive, offer);
}

/** The id of a debrid copy served whole outside a scoped ticket. */
function wholeId(copy: DebridCopy): string {
  return `minerva:${copy.infoHash}:${copy.name}:whole`;
}

/** Pending while the job fetches archive.org's archive, with the debrid's copy beside it when offered. */
function pendingFetch(game: { platformSlug: string; title: string; part: Part }, chosen: QuickerArchive, offer: { source: PlayableSource | null; reasons: string[] }): object {
  const fetch = `${archiveOrigin(chosen)} (${chosen.size} bytes)`;
  return {
    // **Beside `pending`, only a torrent** (ether#853): Ether tries it, and starts the job only when
    // the debrid turns out not to hold it (cached-only); any other failure ends this request, and the
    // next is read as that failure (`debridPassedBy`) and answered by archive.org's copy.
    sources: offer.source === null ? [] : [offer.source],
    pending: true,
    retryInMs: 5_000,
    job: "/ether/job/prepare-item",
    label: jobLabel(`Downloading ${baseOf(chosen.name)}, the listed copy of ${game.title}`),
    platformSlug: game.platformSlug,
    item: game.part.rom,
    reasons: [...offer.reasons, offer.source === null ? `${fetch} is being fetched to serve whole` : `${fetch} is fetched to serve whole if the debrid's copy does not open`],
  };
}

/** Lines this instance has logged, once each: a held download asks every few seconds. */
const logged = new Set<string>();
function logOnce(line: string): void {
  if (logged.has(line)) return;
  if (logged.size >= 500) logged.clear();
  logged.add(line);
  console.log(line);
}

/** Why the debrid cannot serve a copy now, or null when its copy of the torrent lists the file. */
async function debridLacks(host: Host, copy: DebridCopy): Promise<string | null> {
  const check = await releaseHolds(host, { infoHash: copy.infoHash, magnet: copy.magnet, file: copy.name, fileCount: copy.fileCount });
  if (check.checked && check.cached && check.listed) return null;
  return !check.checked
    ? "the operator's debrid could not be asked whether it holds it"
    : !check.cached
      ? "the operator's debrid does not hold its torrent"
      : "the operator's debrid holds its torrent without this file";
}

/**
 * The debrid's copy of a listed archive (ADR-0071): offered when the debrid holds the torrent and
 * lists the file under the listed name, which is already at the listed size (`sameArchiveIn`), and
 * not passed by after a failed open (`debridPassedBy`), since archive.org's copy is the fallback.
 */
async function debridOffer(
  host: Host,
  game: { platformSlug: string; title: string; part: Part },
  copy: DebridCopy | null,
  id: string,
): Promise<{ source: PlayableSource | null; reasons: string[] }> {
  if (copy === null) return { source: null, reasons: [] };
  const key = `quicker:${game.part.sha1.toLowerCase()}`;
  const passed = await debridPassedBy(host, key, Date.now(), { platform: game.platformSlug, sample: game.title });
  const lacks = passed === null ? await debridLacks(host, copy) : null;
  const why = passed ?? lacks;
  if (why !== null) {
    logOnce(`[quickest] ${game.title}: Minerva's ${copy.name} not offered (${why})`);
    return { source: null, reasons: [`Minerva's ${copy.name}: ${why}`] };
  }
  await noteDebridOffered(host, key);
  logOnce(`[quickest] ${game.title}: Minerva's ${copy.name} (${copy.size} bytes) offered from the debrid before archive.org's`);
  return {
    source: debridWholeSource(copy, id, `${copy.name} from Minerva's ${copy.set.replace(/\/$/, "")}, whole, through the operator's debrid: the listed archive, by name and size`),
    reasons: [`Minerva's ${copy.name} is the listed archive at its listed ${copy.size} bytes, and the operator's debrid holds it (ADR-0071)`],
  };
}

/**
 * A game only Minerva holds (ADR-0071): its file through the debrid, or a refusal with the reason. No
 * failed open is remembered: there is no other copy to fall back on, so each ask offers it again.
 */
async function debridOnly(host: Host, game: { title: string; part: Part }, listedCopy: DebridCopy, id: string): Promise<{ sources: PlayableSource[]; reasons: string[] }> {
  const lacks = await debridLacks(host, listedCopy);
  if (lacks !== null) {
    logOnce(`[quickest] ${game.title}: Minerva's ${listedCopy.name} is the only copy and is not served (${lacks})`);
    return { sources: [], reasons: [`${listedCopy.name}: only Minerva holds this game, and ${lacks}, so it cannot be served (ADR-0071)`] };
  }
  // **Minerva's own SHA-1 of the file, declared** with its exact size, so Ether refuses a truncated or
  // substituted file (one page read, `withFileDigest`). Unread, the size alone is declared, as before.
  const copy = await withFileDigest(host, listedCopy, DIGEST_READ_MS);
  if (copy === null) {
    logOnce(`[quickest] ${game.title}: Minerva's page for ${listedCopy.name} names another file or size, so it is not served`);
    return { sources: [], reasons: [`${listedCopy.name}: Minerva's own page names another file or size than its listing, so it is not served`] };
  }
  const checked = copy.sha1 === undefined ? "its size checked" : copy.sha1 === game.part.sha1.toLowerCase() ? "the catalogue's SHA-1 checked" : "Minerva's SHA-1 of it and its size checked";
  return {
    sources: [debridWholeSource(copy, id, `${copy.name} from Minerva's ${copy.set.replace(/\/$/, "")}, whole, through the operator's debrid: the only copy`)],
    reasons: [`${copy.name} is served whole from Minerva through the operator's debrid, as listed, ${checked}: no copy is on archive.org (ADR-0071)`],
  };
}

/** How long a play waits for a Minerva file page's SHA-1 (measured 2026-12-01: a page in 1.2 s). */
const DIGEST_READ_MS = 3_000;

/** What a `prepare-item` job came to for one copy: whether a download can start, and what was done. */
export interface Prepared {
  ready: boolean;
  note: string;
}

/**
 * `prepare-item` for a listed-archive ticket: fetch the archive and keep it when it holds this game,
 * by the confident-name rule a trusted copy is chosen by (`trustedMatch`, exactly one member). One
 * that does not, or whose size is not the index's, is noted absent, so the decision passes it by and
 * the game is listed and served as the proven file from the next listing.
 */
export async function prepareListedCopy(host: Host, game: { platformSlug: string; title: string; part: Part }): Promise<Prepared> {
  const listed = await decideCopy(host, game);
  if (listed.kind === "debrid") return { ready: true, note: `${listed.copy.name}: served by the debrid alone, so nothing is fetched` };
  if (listed.kind !== "quicker") return { ready: false, note: `${game.part.rom}: ${listed.passed ?? "no trusted archive is the quicker copy now"}` };
  const chosen = listed.archive;
  const origin = archiveOrigin(chosen);
  if ((await heldQuicker(host, game.part.sha1, chosen)) !== null) return { ready: true, note: `${origin}: already held` };
  const blobs = new BlobStore(host, LIBRARY_KEY);
  // **A copy that could not be read is not one found wrong** (`noteUnfetched`): it is tried again at once,
  // then passed by for a wait that grows, while the game is listed and served as its other copy.
  const unfetched = async (caught: unknown): Promise<Prepared> => {
    // A refusal teaches that the item needs an account, so with none the next decision passes it by.
    await noteRefusal(host.kv, chosen.url, caught);
    await noteUnfetched(host.kv, game.part.sha1, chosen.url, caught);
    const note = `${origin}: ${caught instanceof Error ? caught.message : String(caught)}`;
    console.log(`[quickest] ${game.title}: ${note}`);
    return { ready: false, note };
  };
  // **An XISO is read by range before it is downloaded** (`checkXiso`): a few KiB of its header say
  // whether it is an Xbox image of this release, so a wrong one costs no 2 GB download.
  if (chosen.kind === "xiso") {
    const header = await checkXiso((offset, length) => readRange(host, chosen.url, offset, length), { title: game.title, rom: game.part.rom, size: game.part.size ?? null }, chosen.size).catch(
      (caught: unknown) => ({ ok: "unread" as const, why: caught instanceof Error ? caught.message : String(caught) }),
    );
    // Not read (archive.org unreachable, the account refused) is not a verdict.
    if (header.ok === "unread") return await unfetched(`its header could not be read by range (${header.why})`);
    if (!header.ok) {
      await noteAbsent(host.kv, game.part.sha1, chosen.url);
      const note = `${origin}: ${header.why}; noted absent, so ${game.part.rom} is listed as its own image again`;
      console.log(`[quickest] ${game.title}: ${note}`);
      return { ready: false, note };
    }
    console.log(`[quickest] ${game.title}: ${origin}'s header is an XISO of "${header.facts.titleName}" (${header.facts.titleId}), fetching ${chosen.size} bytes`);
  }
  let fetched: Awaited<ReturnType<BlobStore["fetch"]>>;
  let why: string | null;
  try {
    fetched = await blobs.fetch(chosen.url, baseOf(chosen.name));
    why = chosen.kind === "xiso" ? await notThisImage(host, fetched, chosen) : await notThisGame(host, fetched, chosen, game);
  } catch (caught) {
    return await unfetched(caught);
  }
  if (why !== null) {
    await noteAbsent(host.kv, game.part.sha1, chosen.url);
    await blobs.discard([fetched.blob], "a quicker archive that is not this game").catch(() => []);
    const instead = chosen.proven === null ? `listed as ${game.part.rom} again, with no proven file to serve` : `listed and served as ${chosen.proven.identifier}/${chosen.proven.name}`;
    const note = `${origin}: ${why}; noted absent, so ${game.part.rom} is ${instead}`;
    console.log(`[quickest] ${game.title}: ${note}`);
    return { ready: false, note };
  }
  const copy: TrustedCopy = { blob: fetched.blob, size: fetched.size, name: baseOf(chosen.name), mime: archiveMime(chosen.name), origin, at: new Date().toISOString() };
  await host.kv.put(quickerKey(game.part.sha1), JSON.stringify(copy));
  await forgetUnfetched(host.kv, game.part.sha1, chosen.url);
  noteKept(copy.blob);
  const note = `${origin}: ${fetched.size} bytes, served whole as listed`;
  console.log(`[quickest] ${game.title}: ${note}`);
  return { ready: true, note };
}

/** Why a fetched XISO is not the file its set lists, or null: its size, its SHA-1, and its descriptor. Throws when it cannot be read. */
async function notThisImage(host: Host, fetched: { blob: string; size: number; sha1?: string }, chosen: QuickerXiso): Promise<string | null> {
  if (fetched.size !== chosen.size) return `its ${fetched.size} bytes are not the ${chosen.size} the index lists`;
  if (typeof fetched.sha1 === "string" && fetched.sha1 !== "" && fetched.sha1.toLowerCase() !== chosen.imageSha1.toLowerCase()) {
    return `its SHA-1 ${fetched.sha1} is not the ${chosen.imageSha1} its set publishes`;
  }
  const descriptor = toBytes(await host.cache.read(fetched.blob, { offset: XISO_DESCRIPTOR, length: 32 }));
  return startsAsXiso(descriptor) ? null : "it has no Xbox volume descriptor";
}

/** Why the fetched archive is not this game's, or null. A directory that cannot be read here is not a refusal. */
async function notThisGame(
  host: Host,
  fetched: { blob: string; size: number },
  chosen: QuickerZip,
  game: { platformSlug: string; title: string; part: Part },
): Promise<string | null> {
  if (fetched.size !== chosen.size) return `its ${fetched.size} bytes are not the ${chosen.size} the index lists`;
  const members = await membersOf(host, fetched, chosen.name);
  if (members === null) return null;
  const catalogue = { title: game.title, rom: game.part.rom, platformSlug: game.platformSlug };
  const fits = members.filter((member) => member.size > 0 && trustedMatch(catalogue, baseOf(member.name)) === null);
  if (fits.length === 1) return null;
  return fits.length === 0 ? "no member is confidently this game" : `${fits.length} members match by name, so none is this game`;
}

/** The archive's member names and sizes: a ZIP from its own directory, anything else from Ether's listing. */
async function membersOf(host: Host, fetched: { blob: string; size: number }, name: string): Promise<Array<{ name: string; size: number }> | null> {
  if (isZip(name)) {
    const listed = await zipDirectory(host, fetched.blob, fetched.size).catch(() => null);
    if (listed !== null) return listed;
  }
  try {
    return (await host.archive.list(fetched.blob)).map((member) => ({ name: member.name, size: member.size }));
  } catch {
    return null;
  }
}
