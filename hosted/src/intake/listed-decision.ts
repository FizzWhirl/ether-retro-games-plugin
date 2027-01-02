// The listed copy's decision for a one-file game (ADR-0050, ADR-0070, ADR-0071), from the set indexes this install
// keeps. `listed-copy.ts` asks it and says what it means; the Marketplace version answers the same question from a
// source plugin's list (`editions/stock-list.ts`).

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { jobFetches } from "../limits.ts";
import { CollectionIndexer, archiveUrl, indexedArchive, isZip, itemFileUrl, wantedKeys, zipGames, type DiscImage, type SetArchive } from "../providers/collections.ts";
// @full-only
import { KEY as MINERVA_KEY, LOOSE_FIRST, cleanSetPath, looseWhole, sameArchiveIn, storedIndex, wholeArchiveFor, type MinervaIndex } from "../providers/minerva.ts";
// @end-full
import { BlobStore } from "../sources/blob.ts";
import type { DebridCopy } from "../sources/debrid-whole.ts";
import { baseOf } from "../sources/names.ts";
import { isDiscPlatform } from "../sources/platforms.ts";
import { knownAbsent, passedBy } from "../sources/remote-streams.ts";
import { beyondAccount } from "../sources/restricted.ts";
// @full-only
import { KEY as RROMS_KEY, RRomsIndexer } from "../sources/rroms.ts";
// @end-full
import { archiveOrigin, trustedArchive, trustedMatch, trustedSets, xisoSets } from "../sources/trusted.ts";
import { xisoStem } from "../sources/xiso.ts";
// @marketplace import { stockDecide } from "../editions/stock-list.ts";
// @marketplace import { told } from "../editions/stock-record.ts";
import type { ListedCopy, OneFileGame, QuickerXiso } from "./listed-copy.ts";
import { providerOptions } from "./provider-options.ts";
import { refusedXisos } from "./xiso-checks.ts";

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
export async function decide(host: Host, game: OneFileGame, mayRead: () => boolean): Promise<ListedCopy | "out-of-time"> {
  const { platformSlug, title, part } = game;
  // @marketplace if (await told(host, platformSlug)) return await stockDecide(host, game, mayRead);
  if (platformSlug === "" || !/^[0-9a-f]{40}$/i.test(part.sha1.trim())) return { kind: "unproven" };
  // The set index is archive.org's: with that source off it is not consulted at all.
  const { enabled } = await providerOptions(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return { kind: "unproven" };
  if (!mayRead()) return "out-of-time";
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const proven = await new CollectionIndexer(host.kv, { blobs }).lookupDigest(platformSlug, part.sha1, blobs).catch(() => null);
  const otherwise: ListedCopy = proven === null ? { kind: "unproven" } : { kind: "proven" };
  // @full-only
  // **A format the platform's emulator opens loose, first** (`LOOSE_FIRST`, owner's decision
  // 2026-12-18): Argosy launches a Wii U game from a WUA and not from the catalogue's disc image, nor
  // from a trusted set's ZIP of encrypted NUS content, so a WUA confidently the game is what it is
  // listed as, whatever else archive.org holds.
  if (LOOSE_FIRST.has(platformSlug)) {
    if (!mayRead()) return "out-of-time";
    const loose = await minervaWhole(host, platformSlug, (index, sets) => wholeArchiveFor(index, { title, rom: part.rom, platformSlug }, sets, { looseOnly: true }));
    if (loose !== null) return { kind: "debrid", copy: loose };
  }
  // @end-full
  // **A game that is a ZIP is listed as itself** (`zipGames`, DOS: ADR-0096): its catalogue file is the
  // item's ZIP, which DOSBox Pure mounts as it is. Another archive listed in its place would reach Grout
  // as a folder set it unpacks, and Grout launches the folder's first file.
  if (zipGames(platformSlug)) return otherwise;
  // Neither a trusted set's archive nor Minerva's: either would be served packed (`NEVER_WHOLE_ARCHIVE`).
  // An XISO of the owner's sets is a loose image, and is (`xisoCopy`).
  if (NEVER_WHOLE_ARCHIVE.has(platformSlug)) {
    if ((await xisoSets(host, platformSlug)).length === 0) return otherwise;
    if (!mayRead()) return "out-of-time";
    const xiso = await xisoCopy(host, game, proven);
    if (xiso !== null && "why" in xiso) return { ...otherwise, passed: xiso.why };
    return xiso === null ? otherwise : { kind: "quicker", archive: xiso };
  }
  if (proven === null) {
    // A cartridge platform's set archive holds the listed file by checksum almost always (above).
    if (!isDiscPlatform(platformSlug)) return otherwise;
  } else if (!(await jobFetches(host, proven.size))) {
    // Streamed rather than fetched by a job: the proven file is served, and nothing is quicker.
    return otherwise;
  }
  // @full-only
  // **No trusted archive on archive.org for a game with no proven file** (ADR-0071): a Minerva set's
  // archive confidently the game, at its torrent's exact size, served by the debrid. Not where
  // archive.org's archive is the game's but passed by (noted absent, over the owner's limit): Minerva's
  // file of the same name would be the same archive.
  //
  // **A Wii WBFS only where archive.org holds no archive of the game at all** (`archived`): its
  // uploader's torrent is 5.3 TB, which no debrid plan holds whole, so listing it over an archive.org
  // archive a play can still check by its member's checksum would trade a slow copy for none.
  const orTorrent = async (archived: boolean): Promise<ListedCopy | "out-of-time"> => {
    if (proven !== null) return otherwise;
    if (!mayRead()) return "out-of-time";
    const copy = await minervaWhole(host, platformSlug, (index, sets) => wholeArchiveFor(index, { title, rom: part.rom, platformSlug }, sets));
    if (copy === null) return otherwise;
    // A ZIP, or a format the platform's emulator opens loose (`LOOSE_WHOLE`: a Wii U WUA, a Wii WBFS).
    if (isZip(copy.name)) return { kind: "debrid", copy };
    if (!looseWhole(platformSlug, copy.name) || (archived && !LOOSE_FIRST.has(platformSlug))) return otherwise;
    return { kind: "debrid", copy };
  };
  // @end-full
  // @marketplace const orTorrent = async (_archived) => otherwise;
  // **Check trusted sets before reading name buckets**: a checksum-proven file can only be beaten by a
  // quicker archive from a set r-Roms names (`orTorrent` returns `otherwise` when `proven !== null`), so
  // reading name buckets on a platform with no trusted sets discards every byte read.
  const trusted = await trustedSets(host, platformSlug);
  if (!mayRead()) return "out-of-time";
  if (proven !== null && trusted.size === 0) return otherwise;
  const named = await indexedArchive(host, platformSlug, title, part.rom, mayRead, false, part.kind ?? null).catch(() => null);
  if (named === "out-of-time") return "out-of-time";
  if (named === null) return await orTorrent(false);
  // **A trusted set's archive of the game before the name lookup's own choice**, which weighs names and
  // sizes but not trust: on PlayStation 2, 8,657 of the 8,727 one-file games a trusted Redump set holds
  // under their exact name were looked up to an untrusted set's archive, often of the same size, and
  // so listed as the catalogue's file rather than the trusted archive (audit, 2026-12-18).
  const candidate = trusted.has(named.identifier) ? named : ((await trustedArchiveOf(host, game, trusted)) ?? named);
  // Only a ZIP is served whole; a loose file in the index is matched by its checksum or not at all.
  // **Not a 7z or RAR** (2026-12-18): Grout unpacks only a ZIP (`asFolderFor`), so a 7z would reach it
  // packed. Its file is taken out by checksum instead, as it was before; 57 games in `catalogue-30`.
  if (!isZip(candidate.name)) return await orTorrent(true);
  if (proven !== null) {
    if (candidate.identifier === proven.identifier && candidate.name === proven.name) return otherwise;
    if (!(candidate.size > 0 && candidate.size <= proven.size * QUICKER_TRUSTED_RATIO)) return otherwise;
  } else if (!(candidate.size > 0 && (await jobFetches(host, candidate.size)))) {
    // Over the owner's download limit the index tier refuses it (`overOwnerLimits`): not served.
    return otherwise;
  }
  if (trustedArchive({ title, rom: part.rom, platformSlug }, candidate.name) !== null) return await orTorrent(false);
  if (!trusted.has(candidate.identifier)) return await orTorrent(true);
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
  // @full-only
  const debrid = await minervaWhole(host, platformSlug, (index, sets) => sameArchiveIn(index, name, candidate.size, sets));
  // @end-full
  // @marketplace const debrid = null;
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
  const sets = new Set(await xisoSets(host, platformSlug));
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
    if (proven !== null ? !(image.size <= proven.size * QUICKER_TRUSTED_RATIO) : !(await jobFetches(host, image.size))) continue;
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

// @full-only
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
  const { enabled } = await providerOptions(host);
  if (enabled === undefined || !enabled.includes(MINERVA_KEY) || !enabled.includes(RROMS_KEY)) return null;
  const index = await storedIndex(host, platformSlug).catch(() => null);
  if (index === null) return null;
  const named = await new RRomsIndexer(host).setsFor(platformSlug, "minerva").catch(() => []);
  let sets = minervaPaths.get(named);
  if (sets === undefined) {
    sets = new Set(named.map((set) => cleanSetPath(set.id)).filter((path): path is string => path !== null));
    minervaPaths.set(named, sets);
  }
  return sets.size === 0 ? null : pick(index, sets);
}
// @end-full
