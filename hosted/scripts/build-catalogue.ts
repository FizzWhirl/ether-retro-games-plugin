// Build the whole catalogue in Node, as an install would, and write the files an install downloads
// (ADR-0076, `src/sources/prebuilt.ts`).
//
//   node scripts/build-catalogue.ts <out-dir> [slug...]   build every pinned platform, or those named
//                                                          (with PREVIOUS, the rest kept from it)
//   node scripts/build-catalogue.ts --tag                 print the release tag of this import format
//
// With LIBRARY_SCANS naming the directory `software-library-scan.ts` keeps its scans in, a platform
// with a Software Library (ADR-0077) also gets `<slug>.library.json`: the scanned files whose SHA-1 its
// catalogue holds.
//
// With MINERVA_PAGES naming the directory `minerva-page-scan.ts` keeps its scan in, a platform whose
// Minerva pages are read (`MINERVA_PAGE_SETS`) also gets `<slug>.minerva.json`: the loose files whose
// page SHA-1 its catalogue holds, which an install serves on that checksum (`minerva-digests.ts`).
//
// With RA_PATCHES naming the directory `rapatches-scan.ts` keeps its scan in, a platform of
// `RA_PATCH_PLATFORMS` lists RetroAchievements' hacks and translations whose base it holds, and gets
// `<slug>.rapatches.json`: how to make each (ADR-0101).
//
// With ROMHACKING naming the directory `romhacking-scan.ts` keeps its scan in, a platform lists each
// Romhacking.net hack and translation the scan made from a base it holds, and gets
// `<slug>.romhacking.json`: how to make each (ADR-0105). The scan is read as it is: never run here.
//
// Each platform's libretro box-art listing is asked of GitHub's API with the platform's sources, so its
// metadata file names each game's cover (ADR-0081). With GITHUB_TOKEN set (CI) the calls are
// authenticated; without it GitHub allows 60 an hour, fewer than there are platforms, and a platform
// whose listing cannot be had is built without covers.
//
// LaunchBox's games database and OpenVGDB are downloaded once; each platform's libretro franchise list
// is downloaded with its sources, and a platform libretro has no list for has no series.
//
// With IGDB_CLIENT_ID and IGDB_CLIENT_SECRET set (CI's build step only), each game Hasheous linked to
// an IGDB id gets IGDB's modes, franchises, themes, age ratings, other names and slug; without them
// that stage is skipped and logged. Each platform's line says how many games IGDB described.
//
// With PREVIOUS naming a directory holding the last published build, a platform that fails today keeps
// that build: an install adopts it rather than building the platform, and some (C64) it cannot build.
// With platforms named as well, every other platform keeps that build, so the output is still the whole
// catalogue and can replace the release: a fix to a few platforms is published without building the
// rest. One whose last build cannot be kept (missing, another import format) is built instead. Without
// PREVIOUS only the named platforms are built.
//
// Each platform is built by `catalogue-build.ts`, the plugin's own import on the in-memory host the
// tests use, with every source downloaded first by Node. Nothing is adopted: this is the build
// adoption reads.
import { hasheousIdDumps } from "./hasheous-ids.ts";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { INGEST_FORMAT } from "../src/sources/ingest.ts";
import { PINNED_PLATFORMS, type PinnedSource } from "../src/sources/pinned.ts";
import { SOFTWARE_LIBRARY, prebuiltLibraryName, type LibraryFile } from "../src/sources/software-library.ts";
import { MINERVA_PAGE_SETS, prebuiltMinervaName, type MinervaDigest } from "../src/sources/minerva-digests.ts";
import { readPageScan } from "./minerva-page-scan.ts";
import { raPatchesFromScan, readRaScan } from "./rapatches-scan.ts";
import { prebuiltRaPatchesName } from "../src/sources/rapatches.ts";
import { readRhdnScan, rhdnPatchesFromScan } from "./romhacking-scan.ts";
import { RHDN_ZIP, prebuiltRomhackingName } from "../src/sources/romhacking.ts";
import { metadataFileName } from "../src/sources/catalogue-metadata.ts";
import { DB_URL as LAUNCHBOX_URL } from "./launchbox-xml.ts";
import { systemFor } from "../src/sources/artwork.ts";
import { listingUrl } from "./box-art.ts";
import { VGDB_URL } from "./catalogue-openvgdb.ts";
import { franchiseUrl } from "./catalogue-franchises.ts";
import { igdbKeys } from "./catalogue-igdb.ts";
import { raKey } from "./catalogue-retroachievements.ts";
import { prebuiltBlobName, prebuiltIndexName, prebuiltMetaName, prebuiltTag, idsOf, type PrebuiltIndex, type PrebuiltPlatform } from "../src/sources/prebuilt.ts";
import { CatalogueBuild } from "./catalogue-build.ts";
import { CATALOGUE_URL, PS3_ADD_ONS, PS3_CATALOGUE, PSN_PLATFORM } from "../src/sources/psn.ts";
import { enRomsDatUrl, enRomsOf } from "../src/sources/enroms.ts";
import { archiveOrgKeys, signedDownload } from "./catalogue-enroms.ts";

if (process.argv[2] === "--tag") {
  console.log(prebuiltTag(INGEST_FORMAT));
  process.exit(0);
}
const out = process.argv[2];
if (out === undefined) {
  console.error("usage: node scripts/build-catalogue.ts <out-dir> [slug...] | --tag");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const wanted = new Set(process.argv.slice(3));
const buildable = PINNED_PLATFORMS.filter((platform) => platform.url !== null && platform.format !== "none");
const unknown = [...wanted].filter((slug) => !buildable.some((platform) => platform.slug === slug));
if (unknown.length > 0) {
  console.error(`not a platform the catalogue builds: ${unknown.join(", ")}`);
  process.exit(2);
}
/** Whether this run builds the platform; the rest are kept from PREVIOUS, or left out without it. */
const rebuilds = (slug: string): boolean => wanted.size === 0 || wanted.has(slug);
// In the pinned order whatever is kept, so a rebuilt platform settles an id collision against the same
// platforms a full build would.
const platforms = buildable.filter((platform) => rebuilds(platform.slug) || process.env.PREVIOUS !== undefined);

const urlsOf = (platform: PinnedSource): string[] => [platform.url!, ...[...(platform.also ?? []), ...(platform.except ?? []), ...(platform.titles === undefined ? [] : [platform.titles]), ...(platform.alternates === undefined ? [] : [platform.alternates])].map((further) => further.url)];

/** GitHub's API refuses a request with no User-Agent; a token lifts its budget past the platforms. */
const GITHUB_HEADERS: Record<string, string> = {
  Accept: "application/vnd.github+json",
  "User-Agent": "ether-retro-games-plugin-catalogue",
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

/** The platform's box-art listing into `network`; a listing that cannot be had leaves the platform without covers. */
async function boxArtListing(slug: string): Promise<string> {
  const system = systemFor(slug);
  if (system === null) return "";
  try {
    network[listingUrl(system)] = { bytes: await download(listingUrl(system), GITHUB_HEADERS, 3) };
    return "";
  } catch (caught) {
    return `, no box-art listing (${caught instanceof Error ? caught.message : String(caught)})`;
  }
}

async function download(url: string, headers: Record<string, string> = {}, attempts = 6): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt += 1) {
    let wait = 2_000 * 2 ** attempt;
    try {
      const response = await fetch(url, { headers });
      if (!response.ok) {
        // A host that is limiting us says how long to wait; a busy one is given longer between tries.
        const after = Number(response.headers.get("retry-after"));
        if (Number.isFinite(after) && after > 0) wait = Math.max(wait, after * 1000);
        else if (response.status === 429) wait *= 4;
        throw new Error(`HTTP ${response.status}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    } catch (caught) {
      if (attempt >= attempts) throw new Error(`${url}: ${caught instanceof Error ? caught.message : String(caught)}`);
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 300_000)));
    }
  }
}

// One platform's sources at a time: a dump is up to 170 MB, and the host keeps what it is handed.
const build = new CatalogueBuild(new Date().toISOString(), { readBytes: 64 * 1024 * 1024 });
const { network, store, index } = build;
const failed: string[] = [];
const kept: string[] = [];
const began = Date.now();
const scans = process.env.LIBRARY_SCANS;
const pageScans = process.env.MINERVA_PAGES;

// LaunchBox's games database, read once for every platform (`catalogue-launchbox.ts`). A build without
// it would ship a catalogue with no descriptions, so a failed download fails the build.
{
  const started = Date.now();
  build.useLaunchBox(await download(LAUNCHBOX_URL));
  console.log(`LaunchBox: read in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

// OpenVGDB's year and genre by CRC-32 (`catalogue-openvgdb.ts`), read once; a failed download fails the
// build for the same reason.
{
  const started = Date.now();
  await build.useOpenVgdb(await download(VGDB_URL));
  console.log(`OpenVGDB: read in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

// RetroAchievements' achievement counts (`catalogue-retroachievements.ts`), with a web API key; without
// one the stage is skipped and items carry no count.
{
  const key = raKey(process.env);
  if (key === null) console.log("RetroAchievements: skipped, RA_API_KEY is not set");
  else {
    build.useRetroAchievements(key);
    console.log("RetroAchievements: achievement counts fetched for every platform it has a console for");
  }
}

// RetroAchievements' patched games (`rapatches.ts`, ADR-0101), from the scan `rapatches-scan.ts` keeps.
{
  const dir = process.env.RA_PATCHES;
  const scan = dir === undefined ? null : readRaScan(dir);
  if (scan === null || scan.commit === "") console.log("RAPatches: skipped, no scan (RA_PATCHES)");
  else {
    const patches = raPatchesFromScan(scan);
    build.useRaPatches(scan.commit, patches);
    console.log(`RAPatches: ${Object.entries(patches).map(([slug, list]) => `${slug} ${list.length}`).join(", ")} patches at ${scan.commit.slice(0, 12)}`);
  }
}

// Romhacking.net's patched games (`romhacking.ts`, ADR-0105), from the scan `romhacking-scan.ts` keeps.
{
  const dir = process.env.ROMHACKING;
  const scan = dir === undefined ? null : readRhdnScan(dir);
  if (scan === null || scan.zipSha1 === "") console.log("Romhacking.net: skipped, no scan (ROMHACKING)");
  else {
    const patches = rhdnPatchesFromScan(scan);
    build.useRomhacking(RHDN_ZIP, scan.zipSha1, patches);
    console.log(`Romhacking.net: ${Object.entries(patches).map(([slug, list]) => `${slug} ${list.length}`).join(", ")} patched games made by the scan`);
  }
}

// IGDB's game fields (`catalogue-igdb.ts`), with the project's keys from the repository's Actions
// secrets. Without them (a fork's pull request, a local build) the stage is skipped and the fields
// answer empty; the build still succeeds.
{
  const keys = igdbKeys(process.env);
  if (keys === null) console.log("IGDB: skipped, IGDB_CLIENT_ID and IGDB_CLIENT_SECRET are not both set");
  else {
    build.useIgdb(keys);
    console.log("IGDB: game fields fetched for every platform");
  }
}

// En-ROMs' fan translations (`src/sources/enroms.ts`, ADR-0091), with the owner's archive.org keys.
// Without them each platform is built without En-ROMs, and `build-catalogue-local.sh --publish` refuses.
const archiveKeys = archiveOrgKeys(process.env);
if (archiveKeys === null) console.log("En-ROMs: skipped, IA_ACCESS and IA_SECRET are not both set");
else {
  build.useArchiveAccount();
  console.log("En-ROMs: DATs read with the archive.org keys");
}

/**
 * The platform's En-ROMs DATs into `network`, signed. One that fails fails the platform, so the build
 * keeps its last one or reports it failed: a catalogue built without its translations is never published.
 */
async function enRomsDat(slug: string): Promise<string> {
  if (archiveKeys === null) return "";
  for (const entry of enRomsOf(slug)) {
    try {
      network[enRomsDatUrl(entry)] = { bytes: await signedDownload(enRomsDatUrl(entry), archiveKeys) };
    } catch (caught) {
      throw new Error(`En-ROMs' ${entry.dat} was not downloaded (${caught instanceof Error ? caught.message : String(caught)})`);
    }
  }
  return "";
}

/** The Hasheous dumps read for this platform's ids alone (`hasheous-ids.ts`); one that fails is left out. */
async function idDumps(slug: string): Promise<string> {
  const missing: string[] = [];
  for (const url of hasheousIdDumps(slug)) {
    try {
      network[url] = { bytes: await download(url) };
    } catch (caught) {
      missing.push(`${decodeURIComponent(url.split("/").pop()!)} (${caught instanceof Error ? caught.message : String(caught)})`);
    }
  }
  return missing.length === 0 ? "" : `, no Hasheous ids from ${missing.join(", ")}`;
}

/** NoPayStation's PS3 games and add-ons catalogues into `network`, for the PSN games (`psn.ts`, ADR-0090). */
async function psnCatalogue(slug: string): Promise<string> {
  if (slug !== PSN_PLATFORM) return "";
  let missing = "";
  for (const name of [PS3_CATALOGUE, PS3_ADD_ONS]) {
    const url = CATALOGUE_URL.replace("{name}", name);
    try {
      network[url] = { bytes: await download(url) };
    } catch (caught) {
      missing += `, no ${name} (${caught instanceof Error ? caught.message : String(caught)})`;
    }
  }
  return missing;
}

/** The platform's libretro franchise list into `network`; libretro has none for some platforms. */
async function franchiseList(slug: string): Promise<string> {
  const url = franchiseUrl(slug);
  if (url === null) return "";
  try {
    const response = await fetch(url);
    if (response.status === 404) return "";
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    network[url] = { bytes: new Uint8Array(await response.arrayBuffer()) };
    return "";
  } catch (caught) {
    return `, no franchise list (${caught instanceof Error ? caught.message : String(caught)})`;
  }
}

/**
 * The platform's Software Library files whose SHA-1 its catalogue holds, any kind of release, from the
 * scans `software-library-scan.ts` keeps; null with no scan to read.
 */
async function libraryFor(slug: string, games: number): Promise<LibraryFile[] | null> {
  const collections = SOFTWARE_LIBRARY[slug];
  if (collections === undefined || scans === undefined) return null;
  const wanted = new Set<string>();
  for (const game of await store.games(slug, 0, games)) {
    for (const part of game.parts) for (const sha1 of [part.sha1, ...(part.altSha1 ?? [])]) wanted.add(sha1.toLowerCase());
  }
  const files: LibraryFile[] = [];
  let read = false;
  for (const collection of collections) {
    const path = join(scans, `${collection}.scan.json.gz`);
    if (!existsSync(path)) continue;
    read = true;
    const scan = JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as { items: Record<string, Array<[string, number, string]>> };
    for (const [identifier, loose] of Object.entries(scan.items)) {
      for (const [name, size, sha1] of loose) if (wanted.has(sha1)) files.push([identifier, name, size, sha1]);
    }
  }
  return read ? files.sort((a, b) => a[3].localeCompare(b[3]) || a[0].localeCompare(b[0])) : null;
}

/**
 * The platform's Minerva files whose page SHA-1 its catalogue holds, any kind of release
 * (`minerva-digests.ts`), from the scan `minerva-page-scan.ts` keeps; null with no scan of its sets, or
 * for a platform whose pages are not read.
 */
async function minervaFor(slug: string, games: number): Promise<MinervaDigest[] | null> {
  const sets = MINERVA_PAGE_SETS[slug];
  if (sets === undefined || pageScans === undefined) return null;
  const scan = readPageScan(pageScans);
  if (!sets.some((path) => scan.sets[path] !== undefined)) return null;
  const wanted = new Set<string>();
  for (const game of await store.games(slug, 0, games)) {
    for (const part of game.parts) for (const sha1 of [part.sha1, ...(part.altSha1 ?? [])]) if (sha1 !== "") wanted.add(sha1.toLowerCase());
  }
  const files: MinervaDigest[] = [];
  for (const path of sets) {
    for (const [name, , size, sha1] of Object.values(scan.sets[path]?.rows ?? {})) if (wanted.has(sha1)) files.push([path, name, size, sha1]);
  }
  return files.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
}

const previous = process.env.PREVIOUS;
const previousIndex: PrebuiltIndex | null =
  previous !== undefined && existsSync(join(previous, prebuiltIndexName()))
    ? (JSON.parse(readFileSync(join(previous, prebuiltIndexName()), "utf8")) as PrebuiltIndex)
    : null;

/**
 * Keep the last published build of a platform that failed today: its files, checked against the
 * hashes its list names, and its ids, taken in this build so no later platform issues them. False
 * when there is none, it is from another import format, a file is missing or wrong, or another
 * platform of this build already holds one of its ids.
 */
async function keepPrevious(slug: string): Promise<boolean> {
  if (previous === undefined || previousIndex === null || previousIndex.ingestFormat !== INGEST_FORMAT) return false;
  const entry = previousIndex.platforms[slug];
  if (entry === undefined) return false;
  const sha256 = (path: string): string | null => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null);
  if (sha256(join(previous, prebuiltBlobName(slug))) !== entry.sha256) return false;
  if (entry.library !== undefined && sha256(join(previous, prebuiltLibraryName(slug))) !== entry.library.sha256) return false;
  if (entry.minerva !== undefined && sha256(join(previous, prebuiltMinervaName(slug))) !== entry.minerva.sha256) return false;
  if (entry.rapatches !== undefined && sha256(join(previous, prebuiltRaPatchesName(slug))) !== entry.rapatches.sha256) return false;
  if (entry.romhacking !== undefined && sha256(join(previous, prebuiltRomhackingName(slug))) !== entry.romhacking.sha256) return false;
  if (sha256(join(previous, metadataFileName(slug))) !== entry.metadata.sha256) return false;
  const metaPath = join(previous, prebuiltMetaName(slug));
  if (!existsSync(metaPath)) return false;
  const file = JSON.parse(readFileSync(metaPath, "utf8")) as PrebuiltPlatform;
  const held = await store.idsHeldElsewhere(slug);
  if (idsOf(file.ids).some((id) => held.has(id))) return false;
  await store.adoptPlatform(file.meta, file.ids);
  for (const name of [
    prebuiltBlobName(slug),
    prebuiltMetaName(slug),
    metadataFileName(slug),
    ...(entry.library === undefined ? [] : [prebuiltLibraryName(slug)]),
    ...(entry.minerva === undefined ? [] : [prebuiltMinervaName(slug)]),
    ...(entry.rapatches === undefined ? [] : [prebuiltRaPatchesName(slug)]),
    ...(entry.romhacking === undefined ? [] : [prebuiltRomhackingName(slug)]),
  ]) {
    copyFileSync(join(previous, name), join(out!, name));
  }
  index.platforms[slug] = entry;
  return true;
}

const log = console.log;
// The import's per-slice dump lines are for an install's log, not this one.
console.log = (...args: unknown[]) => {
  if (!String(args[0]).startsWith("[dump]")) log(...args);
};

for (const platform of platforms) {
  if (!rebuilds(platform.slug)) {
    if (await keepPrevious(platform.slug)) {
      kept.push(platform.slug);
      continue;
    }
    log(`${platform.slug}: not named, but its last build cannot be kept, so it is built`);
  }
  const started = Date.now();
  for (const url of Object.keys(network)) delete network[url];
  try {
    for (const url of urlsOf(platform)) network[url] = { bytes: await download(url) };
    const art = (await boxArtListing(platform.slug)) + (await franchiseList(platform.slug)) + (await idDumps(platform.slug)) + (await psnCatalogue(platform.slug)) + (await enRomsDat(platform.slug));
    const files = await build.platform(platform.slug);
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(out, name), bytes);
    const entry = index.platforms[platform.slug]!;
    const library = await libraryFor(platform.slug, entry.games);
    if (library !== null) {
      const text = JSON.stringify(library);
      writeFileSync(join(out, prebuiltLibraryName(platform.slug)), text);
      index.platforms[platform.slug]!.library = { sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text), files: library.length };
    }
    const minerva = await minervaFor(platform.slug, entry.games);
    if (minerva !== null) {
      const text = JSON.stringify(minerva);
      writeFileSync(join(out, prebuiltMinervaName(platform.slug)), text);
      index.platforms[platform.slug]!.minerva = { sha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text), files: minerva.length };
    }
    // How many games each source described, so a source whose coverage falls is seen in the log.
    const described = Object.entries(build.described[platform.slug] ?? {}).map(([source, games]) => `${source} ${games}`).join(", ");
    log(
      `${platform.slug}: ${entry.games} games, ${(entry.bytes / 1e6).toFixed(2)} MB, ` +
        `metadata for ${entry.metadata.games} (${described}; ${(entry.metadata.bytes / 1e6).toFixed(2)} MB)${art}, ${((Date.now() - started) / 1000).toFixed(1)} s` +
        (library === null ? "" : `, ${library.length} Software Library files`) +
        (minerva === null ? "" : `, ${minerva.length} Minerva files by their page's SHA-1`) +
        (entry.rapatches === undefined ? "" : `, ${entry.rapatches.files} RetroAchievements patched games`) +
        (entry.romhacking === undefined ? "" : `, ${entry.romhacking.files} Romhacking.net patched games`),
    );
  } catch (caught) {
    // An install builds a platform the build lacks itself, so one failure does not stop the others.
    failed.push(platform.slug);
    log(`${platform.slug}: FAILED (${caught instanceof Error ? caught.message : String(caught)})`);
    if (await keepPrevious(platform.slug)) {
      kept.push(platform.slug);
      log(`${platform.slug}: kept the last build, of ${previousIndex!.builtAt}`);
    }
  }
}

writeFileSync(join(out, prebuiltIndexName()), JSON.stringify(index));
const built = Object.values(index.platforms);
log(
  `${built.length} of ${platforms.length} platforms, ${built.reduce((sum, entry) => sum + entry.games, 0)} games, ` +
    `${(built.reduce((sum, entry) => sum + entry.bytes, 0) / 1e6).toFixed(0)} MB, in ${((Date.now() - began) / 1000).toFixed(0)} s` +
    (failed.length > 0 ? `; failed: ${failed.join(", ")}` : "") +
    (kept.length > 0 ? `; kept from the last build: ${kept.join(", ")}` : ""),
);
// More than a few failures is a broken build, not a source that is down today.
process.exit(failed.length > 5 ? 1 : 0);
