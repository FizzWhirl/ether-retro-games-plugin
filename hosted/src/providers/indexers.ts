// The owner's indexers, Usenet and torrent, as a source beside the others (ADR-0044, ADR-0047).
//
// Since Ether v0.3.19 a plugin's sources open two at a time and copies in one tier are raced by
// measured speed, so an indexer's release is offered **beside** archive.org's and Minerva's copies, not
// after them; and Ether checks the catalogue's SHA-1 against the bytes it serves, so a release that is
// not the catalogue's dump is refused by Ether, never played (proven-only, the owner's rule).
//
// What the plugin decides: which releases name the game, and which file inside one to serve. Every
// platform is searched, on every indexer the owner configured or the ones the plugin's settings name:
//
//   * **A Usenet release** (`nzbRef`) must pass `usenet_check` (complete on the owner's provider, and
//     no earlier play of it failed), and its listing (`release_files`) must hold a **stored** member of
//     the catalogue's exact size: only a stored member streams (Ether hands a compressed one over as
//     raw RAR volumes, which neither client unpacks).
//   * **A torrent** (`infoHash`, `magnet` or `torrentRef`) must list a plain file of the catalogue's
//     exact size (`release_files`: the debrid's listing when it holds the torrent, else the `.torrent`'s
//     own). One the debrid holds is offered `cachedOnly`, so a torrent it dropped since is skipped rather
//     than fetched from peers. One it does not hold is offered only when the owner allows uncached
//     downloads (`uncached`, the owner's debrid policy since Ether v0.3.23, ether#853), last, and not
//     `cachedOnly`, so Ether has the debrid fetch it when nothing ready played (ADR-0051).
//
// A search is the catalogue title, in the platform's Newznab category where one exists, else with the
// platform's commonest release tag added (`Gun NGC`) in the console or PC family; and a release must
// carry one of the platform's tags or come from its own category: indexers file loosely.

import type { Host } from "../host.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { extrasKey, titleBeforeTags } from "../sources/extras.ts";
import { resolvePlatform } from "../sources/platforms.ts";
import { STREAM_VERIFIED_ABOVE } from "../sources/debrid.ts";
import { declaredDigests } from "../sources/declared.ts";
import { crc32 } from "../sources/crc32.ts";
import { utf8Encode } from "../sources/bytes.ts";

/** Newznab console categories, where a platform has its own (Torznab uses the same numbers). */
export const INDEXER_CATEGORIES: Readonly<Record<string, string>> = {
  nds: "1010",
  psp: "1020",
  wii: "1030",
  xbox: "1040",
  ps3: "1080",
  "3ds": "1110",
  wiiu: "1130",
};

/**
 * The tags release names use for a platform, the first being the one added to a search. A platform
 * not listed uses its slug, name and aliases.
 */
export const RELEASE_TAGS: Readonly<Record<string, readonly string[]>> = {
  ngc: ["NGC", "GameCube", "GCN", "GC"],
  wii: ["Wii"],
  wiiu: ["WiiU", "Wii U"],
  psx: ["PSX", "PS1", "PlayStation"],
  ps2: ["PS2", "PlayStation 2"],
  ps3: ["PS3"],
  psp: ["PSP"],
  nds: ["NDS"],
  "3ds": ["3DS"],
  xbox: ["XBOX"],
  dc: ["Dreamcast", "DC"],
  saturn: ["Saturn"],
  segacd: ["SegaCD", "Sega CD", "Mega CD", "MegaCD"],
  n64: ["N64", "Nintendo 64"],
  snes: ["SNES", "SFC", "Super Nintendo"],
  nes: ["NES", "Famicom"],
  gba: ["GBA", "Game Boy Advance"],
  gbc: ["GBC", "Game Boy Color"],
  gb: ["GB", "Game Boy"],
  genesis: ["Genesis", "Mega Drive", "MegaDrive"],
  "3do": ["3DO"],
  "pc-fx": ["PC-FX", "PCFX"],
  "turbografx-cd": ["PCECD", "TurboGrafx CD", "PC Engine CD"],
  "neo-geo-cd": ["NeoGeo CD", "Neo Geo CD"],
  "philips-cd-i": ["CDi", "CD-i"],
  jaguar: ["Jaguar"],
};

/** Releases looked at for one game, at most: each costs a check and a listing. */
const LISTED = 4;
/** What a search or listing found, remembered so the next play asks nothing. */
const MEMO_MS = 6 * 60 * 60 * 1000;
/** Time a listing needs to be worth starting, in a job. */
const LISTING_MS = 2_000;
/** A file the debrid or an NZB serves whole, never an archive of it: an archive is other bytes. */
const ARCHIVE = /\.(zip|7z|rar|r\d\d|\d{3}|gz|tar|ecm)$/i;

/** One `indexer_search` result, as Ether answers it (`core.SourceCandidate`). */
export interface IndexerCandidate {
  title?: string;
  size?: number;
  /** Ether's reference to a Usenet release's NZB (v0.3.22), fetched through its vault. */
  nzbRef?: string;
  infoHash?: string;
  magnet?: string;
  /** Ether's reference to a torrent file, for an indexer that gives no hash or magnet. */
  torrentRef?: string;
  seeders?: number;
  indexer?: string;
  indexerId?: string;
  category?: number;
}

interface Listing {
  cached?: boolean;
  files?: Array<{ path?: string; size?: number; members?: Array<{ path?: string; size?: number; stored?: boolean }> }>;
}

interface Memo {
  at: number;
  sources: PlayableSource[];
  /** Releases already looked at and found wanting, by their key. */
  refused: string[];
}

export interface IndexerAnswer {
  sources: PlayableSource[];
  /** Releases name the game but were not checked in time: a retry can check them. */
  unlisted: number;
  reasons: string[];
}

/** One indexer's part in a search (`core.IndexerSearchStatus`). */
interface IndexerStatus {
  indexerId?: string;
  indexer?: string;
  status?: string;
  results?: number;
  ms?: number;
  reason?: string;
  error?: string;
}

/** Which of the owner's indexers to leave out: by id or name, as Ether matches them. Empty is none. */
export interface IndexerChoice {
  skip: string[];
  /** The owner lets the debrid fetch a torrent it does not hold (debrid on, "Cached torrents only" off). */
  uncached: boolean;
}

/** Whether a source is a torrent the debrid does not hold yet, which it fetches when opened. */
export function isUncachedTorrent(source: PlayableSource): boolean {
  return source.release?.cachedOnly === false;
}

/**
 * The owner's debrid policy (`sources.resolve({kind: "debrid"})`, Ether v0.3.23, ether#853): whether
 * the debrid may fetch a torrent it does not hold. Anything but a clear yes is no, as before the policy
 * could be read.
 */
export async function allowsUncachedTorrents(host: Host): Promise<boolean> {
  const resolve = (host.sources as unknown as { resolve: Resolve } | undefined)?.resolve.bind(host.sources);
  if (resolve === undefined) return false;
  try {
    const policy = (await resolve({ kind: "debrid" })) as { enabled?: unknown; cachedOnly?: unknown } | null;
    return policy?.enabled === true && policy.cachedOnly === false;
  } catch {
    return false;
  }
}

type Resolve = (query: Record<string, unknown>) => unknown;

/** Whether a release's name carries every word of the game's title (apostrophes dropped). */
export function namesTitle(release: string, title: string): boolean {
  const fold = (text: string) => extrasKey(text.replace(/['’]/g, ""));
  const want = fold(titleBeforeTags(title)).split(" ").filter((word) => word.length > 0);
  const have = new Set(fold(release).split(" "));
  return want.length > 0 && want.every((word) => have.has(word));
}

/** Words a release name carries besides the game's: regions, formats, and how it was made. */
const NOISE = new Set(
  (
    "usa us ntsc ntscu ntscj pal eur europe jpn jap japan uk ger fra spa ita world multi iso gcm wbfs ciso rvz nkit " +
    "scrubbed full proper repack retail rip ripped dvd dvd5 dvd9 cd disc game games nintendo sony sega microsoft " +
    "console rom roms eng en"
  ).split(" "),
);
/** A run of two-letter language codes, as No-Intro and scene names pack them (`EnFrDeEsIt`). */
const LANGUAGES = /^(?:en|fr|de|es|it|ja|nl|pt|sv|no|da|fi|ko|zh|ru|pl)+$/;

/**
 * Whether a release names **only** this game: once its brackets, its group (`-GROUP`), its tags,
 * regions, languages and years are set aside, every word left is a word of the title. Without it a
 * sequel or a collection carrying the whole title passed (measured: `Metroid Prime 2 Echoes` for
 * Metroid Prime), and each one costs a listing call.
 */
export function onlyTitle(release: string, title: string, platformSlug: string): boolean {
  const stripped = release
    .replace(/\[[^\]]*\]|\{[^}]*\}|\([^)]*\)/g, " ")
    .replace(/-[A-Za-z0-9]+$/, " ")
    .replace(/\*\S+/g, " ");
  const fold = (text: string) => extrasKey(text.replace(/['’]/g, "")).split(" ").filter((word) => word !== "");
  const own = new Set(fold(titleBeforeTags(title)));
  const tags = new Set(platformTags(platformSlug).flatMap(fold));
  return fold(stripped).every(
    (word) => own.has(word) || tags.has(word) || NOISE.has(word) || LANGUAGES.test(word) || /^(?:19|20)\d\d$/.test(word) || /^v\d+$/.test(word),
  );
}

/** Whether a release's region tags fit the catalogue title's region. */
export function regionFits(release: string, title: string): boolean {
  const pal = /\b(PAL|EUR|EUROPE|UK|GER|FRA|SPA|ITA)\b/i.test(spaced(release));
  const ntscU = /\b(NTSC|USA|US)\b/i.test(spaced(release)) && !/NTSC-?J/i.test(release);
  const japan = /\b(JPN|JAP|JAPAN|NTSC-?J)\b/i.test(spaced(release));
  const tagged = pal || ntscU || japan;
  if (!tagged) return true;
  if (/\((?:[^)]*\b)?(Europe|Australia|UK|Germany|France|Spain|Italy)\b/.test(title)) return pal;
  if (/\((?:[^)]*\b)?USA\b/.test(title)) return ntscU;
  if (/\((?:[^)]*\b)?Japan\b/.test(title)) return japan;
  return true;
}

/** A release name with its separators as spaces: `\b` treats `_` as part of a word (`Gun_USA_NGC`). */
function spaced(release: string): string {
  return release.replace(/[._\-[\]()]+/g, " ");
}

/** A platform's release tags: the table's, else its slug, name and aliases. */
export function platformTags(platformSlug: string): string[] {
  const listed = RELEASE_TAGS[platformSlug];
  if (listed !== undefined) return [...listed];
  const platform = resolvePlatform(platformSlug);
  return [platformSlug, ...(platform === null ? [] : [platform.name, ...(platform.aliases ?? [])])];
}

/** Whether a release names the platform by one of its tags, as a whole word. */
export function namesPlatform(release: string, platformSlug: string): boolean {
  const words = ` ${extrasKey(release)} `;
  return platformTags(platformSlug).some((tag) => {
    const key = extrasKey(tag);
    return key !== "" && words.includes(` ${key} `);
  });
}

const RAR_VOLUME = /\.(rar|r\d\d|\d{3})$/i;

/** A RAR set's volumes in order (`.rar` first, then `.r00`…, or `.001`…), and their total size. */
export function rarVolumes(listing: Listing): { first: string; total: number } | null {
  const volumes = (listing.files ?? []).filter((file) => file.path && RAR_VOLUME.test(file.path));
  if (volumes.length === 0) return null;
  const order = (path: string) => (/\.rar$/i.test(path) ? -1 : Number(/(\d+)$/.exec(path)?.[1] ?? 0));
  volumes.sort((a, b) => order(a.path!) - order(b.path!));
  return { first: volumes[0]!.path!, total: volumes.reduce((sum, file) => sum + (file.size ?? 0), 0) };
}

/**
 * The stored member of exactly `size` bytes in an NZB's listing, with the volume it starts in.
 *
 * **When Ether could not read the set's directory** (no `members`; measured on a release with a
 * corrupt article), the set's own size says whether it can hold the dump stored: a stored disc image
 * makes volumes of its size plus headers and recovery records, while compression shrinks a disc image
 * far below it (Wii discs are mostly padding). Then the first volume is named and Ether picks the file
 * inside; the declared SHA-1 still decides.
 */
export function storedMember(listing: Listing, size: number): { volume: string; member: string } | null {
  let membersListed = false;
  for (const file of listing.files ?? []) {
    for (const member of file.members ?? []) {
      membersListed = true;
      if (member.size === size && member.stored === true && file.path && member.path) return { volume: file.path, member: member.path };
    }
    if (file.size === size && file.path && !ARCHIVE.test(file.path)) return { volume: file.path, member: "" };
  }
  if (membersListed) return null;
  const set = rarVolumes(listing);
  if (set !== null && set.total >= size && set.total <= size * 1.03) return { volume: set.first, member: "" };
  return null;
}

/** The plain file of exactly `size` bytes in a torrent's listing, or null. */
export function torrentFile(listing: Listing, size: number): string | null {
  return (listing.files ?? []).find((file) => file.size === size && file.path && !ARCHIVE.test(file.path))?.path ?? null;
}

/** What a listing held nearest the catalogue's size, for a refusal's log line. */
export function listingSummary(listing: Listing, size: number): string {
  const all: string[] = [];
  let nearest: { text: string; gap: number } | null = null;
  for (const file of listing.files ?? []) {
    for (const member of file.members ?? []) {
      const gap = Math.abs((member.size ?? 0) - size);
      const text = `member ${member.path} ${member.size}${member.stored ? " stored" : " compressed"} in ${file.path}`;
      if (nearest === null || gap < nearest.gap) nearest = { text, gap };
    }
    if (file.members === undefined || file.members.length === 0) {
      const gap = Math.abs((file.size ?? 0) - size);
      if (nearest === null || gap < nearest.gap) nearest = { text: `${file.path} ${file.size}`, gap };
    }
    all.push(file.path ?? "?");
  }
  const set = rarVolumes(listing);
  return `${all.length} files, ${nearest === null ? "nothing listed" : `nearest ${nearest.text} vs ${size}`}${set ? `; RAR volumes total ${set.total}` : ""}`;
}

/** What a release is known by: its NZB reference, info hash or torrent reference. */
function releaseKey(candidate: IndexerCandidate): string {
  return candidate.nzbRef || candidate.infoHash?.toUpperCase() || candidate.torrentRef || candidate.magnet || "";
}

function isTorrent(candidate: IndexerCandidate): boolean {
  return !candidate.nzbRef && Boolean(candidate.infoHash || candidate.magnet || candidate.torrentRef);
}

function memoKey(sha1: string): string {
  return `indexers:v2:${sha1.toLowerCase()}`;
}

/** Platforms whose games indexers file as PC software (Newznab 4000), not console games. */
const PC_PLATFORMS = new Set(["dos", "windows", "mac", "scummvm", "amiga", "c64", "msx", "atari-st", "acpc", "zxs"]);

/**
 * The search for a game: its title in the platform's own category where it has one, else its title and
 * commonest tag in the console (1000) or PC (4000) family.
 *
 * **Always with a category.** Ether's Cardigann indexers read a search without one as a film search
 * and keep only film categories (`cardigann/search.go`, `attempts`: `wanted = movieCats`, else 2000),
 * so a torrent indexer answered nothing for a GameCube title while its own site lists seven (measured
 * 2026-11-27). A family code keeps its subcategories even when matched exactly (`w%1000 == 0`).
 */
export function searchFor(title: string, platformSlug: string): { query: string; category: string } {
  const base = titleBeforeTags(title);
  const category = INDEXER_CATEGORIES[platformSlug];
  if (category !== undefined) return { query: base, category };
  const tag = platformTags(platformSlug)[0];
  return { query: tag === undefined ? base : `${base} ${tag}`, category: PC_PLATFORMS.has(platformSlug) ? "4000" : "1000" };
}

/**
 * Release sources from the owner's indexers for one game, or none. Searches within `deadlineAt`
 * (Ether caps an indexer search to the call's deadline and caches it) and remembers the outcome for
 * `MEMO_MS`.
 *
 * **Checks and lists only when `list` is set, which only a job does.** An NZB's listing has Ether read
 * its archive directory from Usenet articles, which no deadline of the plugin's bounds: measured live
 * (2026-11-24, a Wii release with a corrupt article), a resolve that listed one ran past its 5 s and
 * the viewer was told the source was unavailable. So a viewer's resolve offers what a job listed, and
 * reports releases still to check (`unlisted`) for the job to do. With `search: false` it only reads
 * what a job remembered.
 */
export async function indexerSources(
  host: Host,
  request: { title: string; platformSlug: string; part: { rom: string; sha1: string; size: number | null; alt?: readonly string[] } },
  deadlineAt: number,
  options: { list?: boolean; search?: boolean; now?: () => number; indexers?: IndexerChoice } = {},
): Promise<IndexerAnswer> {
  const now = options.now ?? Date.now;
  const { sha1, size } = request.part;
  const none: IndexerAnswer = { sources: [], unlisted: 0, reasons: [] };
  if (request.platformSlug === "" || !sha1 || !size) return none;
  const resolve = (host.sources as unknown as { resolve: Resolve } | undefined)?.resolve.bind(host.sources);
  if (resolve === undefined) return none;

  let memo: Memo | null = null;
  try {
    const raw = await host.kv.get(memoKey(sha1));
    memo = raw === null ? null : (JSON.parse(raw) as Memo);
  } catch {
    memo = null;
  }
  // A remembered uncached torrent is offered only while the owner still allows the debrid to fetch one.
  const allowed = (sources: PlayableSource[]) => (options.indexers?.uncached === true ? sources : sources.filter((source) => !isUncachedTorrent(source)));
  if (memo !== null && now() - memo.at < MEMO_MS && allowed(memo.sources).length > 0) return { sources: allowed(memo.sources), unlisted: 0, reasons: [] };
  const refused = new Set(memo !== null && now() - memo.at < MEMO_MS ? memo.refused : []);
  // `search: false`: what a job already found, or nothing. A play that has a copy ready does not wait
  // on the indexers for a second one.
  if (options.search === false) return none;

  const left = deadlineAt - now();
  if (left < 1_000) return none;
  const search = searchFor(request.title, request.platformSlug);
  const choice = options.indexers;
  let found: { candidates?: IndexerCandidate[]; indexers?: IndexerStatus[] } = {};
  try {
    found = (await resolve({
      kind: "indexer_search",
      query: search.query,
      category: search.category,
      ...(choice !== undefined && choice.skip.length > 0 ? { skipIndexers: choice.skip } : {}),
      timeoutMs: left,
    })) as typeof found;
  } catch (caught) {
    return { ...none, reasons: [`the owner's indexers could not be searched (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 80)})`] };
  }
  const category = INDEXER_CATEGORIES[request.platformSlug] === undefined ? null : Number(search.category);
  const named = (found.candidates ?? []).filter((candidate) => {
    const name = candidate.title ?? "";
    const key = releaseKey(candidate);
    return (
      key !== "" &&
      !refused.has(key) &&
      (namesPlatform(name, request.platformSlug) || (category !== null && candidate.category === category)) &&
      namesTitle(name, request.title) &&
      onlyTitle(name, request.title, request.platformSlug) &&
      regionFits(name, request.title)
    );
  });
  logSearch(request.title, search.query, found.candidates ?? [], named.length, found.indexers ?? []);
  // A torrent with seeders before one without: the debrid can only hold what someone seeded.
  named.sort((a, b) => Number(isTorrent(b) && (b.seeders ?? 0) > 0) - Number(isTorrent(a) && (a.seeders ?? 0) > 0));

  const sources: PlayableSource[] = [];
  let unlisted = 0;
  for (const candidate of named.slice(0, LISTED)) {
    if (options.list !== true || deadlineAt - now() < LISTING_MS) {
      unlisted += 1;
      continue;
    }
    const ask = askOnce(host, resolve, candidate, now);
    const checked = isTorrent(candidate) ? await torrentSource(ask, candidate, size, choice?.uncached === true) : await usenetSource(ask, candidate, size);
    if (checked === "retry") {
      unlisted += 1; // A refused or rate-limited call is asked again later, not counted against the release.
      continue;
    }
    if (typeof checked === "string") {
      refused.add(releaseKey(candidate));
      console.log(`[indexers] ${request.title}: "${(candidate.title ?? "").slice(0, 70)}" refused: ${checked}`);
      continue;
    }
    // Every good dump of the file: a release of the catalogue's size may hold any of them (ADR-0006).
    sources.push({ ...checked, ...declaredDigests({ sha1, alt: request.part.alt ?? [] }) });
  }
  // Only a job's outcome is kept: a viewer's search returns what arrived before its deadline, with
  // slower indexers still running (measured: an empty answer remembered while a Usenet indexer was pending).
  if (options.list === true && unlisted === 0) await host.kv.put(memoKey(sha1), JSON.stringify({ at: now(), sources, refused: [...refused] } satisfies Memo));
  return {
    sources,
    unlisted,
    reasons:
      sources.length > 0
        ? [`${sources.length} indexer release(s) hold a file of the catalogue's exact size`]
        : named.length > 0 && unlisted === 0
          ? [`${named.length} indexer release(s) name this game, none holds a usable file of the catalogue's size`]
          : [],
  };
}

/** The searches this instance has logged: a game being prepared is resolved every 1.5 s. */
const searchesLogged = new Set<string>();

/** What a search answered, once per query in an instance: the count, a few names, and how many fit. */
function logSearch(title: string, query: string, candidates: IndexerCandidate[], fit: number, indexers: IndexerStatus[]): void {
  const asked = indexers.map((entry) => `${entry.indexer ?? entry.indexerId ?? "?"} ${entry.status ?? "?"}${entry.results !== undefined ? ` ${entry.results}` : ""}${entry.reason || entry.error ? ` (${(entry.reason || entry.error || "").slice(0, 60)})` : ""}`).join(", ");
  const line = `[indexers] ${title}: "${query}" found ${candidates.length}, ${fit} name the game` +
    (asked !== "" ? ` [${asked.slice(0, 300)}]` : "") +
    (candidates.length > 0 ? `: ${candidates.slice(0, 5).map((candidate) => `${candidate.title ?? "?"} (${candidate.indexer ?? "?"}${candidate.nzbRef ? ", usenet" : ", torrent"})`).join("; ").slice(0, 300)}` : "");
  const key = `${title}\u0000${query}\u0000${candidates.length}\u0000${asked}`;
  if (searchesLogged.has(key)) return;
  if (searchesLogged.size >= 500) searchesLogged.clear();
  searchesLogged.add(key);
  console.log(line);
}

/** One release's `usenet_check` or `release_files`, from the cache when a recent answer is kept. */
type Ask = (kind: "usenet_check" | "release_files") => Promise<unknown>;

/** How long a release's check and listing are trusted, as Ether keeps a torrent's (six hours). */
const RELEASE_FACT_MS = 6 * 60 * 60 * 1000;
/** A listing kept only up to this size: a set of thousands of files is asked again rather than stored. */
const MAX_KEPT_FACT_CHARS = 200_000;

function factKey(kind: string, candidate: IndexerCandidate): string {
  const key = releaseKey(candidate);
  return `indexers:v1:fact:${kind}:${crc32(utf8Encode(key))}${key.length.toString(16)}`;
}

/**
 * Each release is checked and listed once, not once per file of a game. A game of several files (a
 * CD's tracks) is resolved file by file, every file searches the same releases, and Ether allows 20
 * listings a minute and a daily allowance of Usenet checks: a 30-track game asked each release 30
 * times. A failed call is not kept, so it is asked again.
 */
function askOnce(host: Host, resolve: Resolve, candidate: IndexerCandidate, now: () => number): Ask {
  return async (kind) => {
    const key = factKey(kind, candidate);
    const wanted = releaseKey(candidate);
    try {
      const raw = await host.kv.get(key);
      if (raw !== null) {
        const kept = JSON.parse(raw) as { at?: number; release?: string; answer?: unknown };
        if (kept.release === wanted && typeof kept.at === "number" && now() - kept.at < RELEASE_FACT_MS) return kept.answer;
      }
    } catch {
      // Unreadable: asked again below.
    }
    const answer = await resolve({ kind, candidate });
    const text = JSON.stringify({ at: now(), release: wanted, answer });
    if (text.length <= MAX_KEPT_FACT_CHARS) {
      try {
        await host.kv.put(key, text);
      } catch {
        // Not kept: the next file asks again.
      }
    }
    return answer;
  };
}

/** The search's candidate as Ether takes it back, so it knows which indexer the release came from. */
function candidateHint(candidate: IndexerCandidate): NonNullable<NonNullable<PlayableSource["release"]>["candidate"]> {
  return {
    ...(candidate.nzbRef ? { nzbRef: candidate.nzbRef } : {}),
    ...(candidate.infoHash ? { infoHash: candidate.infoHash } : {}),
    ...(candidate.magnet ? { magnet: candidate.magnet } : {}),
    ...(candidate.torrentRef ? { torrentRef: candidate.torrentRef } : {}),
    ...(candidate.title ? { title: candidate.title } : {}),
    ...(candidate.indexer ? { indexer: candidate.indexer } : {}),
    ...(candidate.indexerId ? { indexerId: candidate.indexerId } : {}),
    ...(candidate.size ? { size: candidate.size } : {}),
    ...(candidate.category ? { category: candidate.category } : {}),
  };
}

/**
 * A Usenet release: complete on the owner's provider first (`usenet_check`, `permissions.sources:
 * "search+check"`), a sampled article check whose verdict also carries an earlier play's failure. Then
 * its listing. Measured live (2026-11-24): both Wii releases tried were missing articles, and Ether
 * refused them at open; checked here, neither is offered.
 */
async function usenetSource(ask: Ask, candidate: IndexerCandidate, size: number): Promise<PlayableSource | string | "retry"> {
  let check: { available?: boolean; missing?: number; reason?: string } | undefined;
  try {
    const checked = (await ask("usenet_check")) as { candidates?: Array<{ usenetCheck?: typeof check }> };
    check = checked.candidates?.[0]?.usenetCheck;
  } catch {
    return "retry";
  }
  if (check?.available !== true) return `incomplete on the provider (${check?.missing ?? "?"} missing${check?.reason ? `, ${check.reason}` : ""})`;
  let listing: Listing = {};
  try {
    const answer = (await ask("release_files")) as { candidates?: Listing[] };
    listing = answer.candidates?.[0] ?? {};
  } catch {
    return "retry";
  }
  const hit = storedMember(listing, size);
  if (hit === null) return listingSummary(listing, size);
  return {
    id: `usenet:${candidate.nzbRef}`,
    origin: "usenet",
    pattern: "release",
    mime: "application/octet-stream",
    size,
    label: `${candidate.indexer ?? "Usenet"}: ${(candidate.title ?? "").slice(0, 80)}; checked by the catalogue's SHA-1`,
    release: {
      nzbRef: candidate.nzbRef!,
      candidate: candidateHint(candidate),
      file: hit.volume,
      ...(hit.member ? { fileHint: hit.member } : {}),
    },
  };
}

/**
 * A torrent: the owner's debrid must hold it and list a plain file of the catalogue's size. Offered
 * `cachedOnly`, and with `maxBytes` of 16 MiB when larger, as a Minerva release is (ADR-0034), so Ether
 * streams it behind its digest check rather than reading it whole inside one open.
 */
async function torrentSource(ask: Ask, candidate: IndexerCandidate, size: number, uncached: boolean): Promise<PlayableSource | string | "retry"> {
  let listing: Listing = {};
  try {
    const answer = (await ask("release_files")) as { candidates?: Array<Listing & { infoHash?: string }> };
    listing = answer.candidates?.[0] ?? {};
  } catch {
    return "retry";
  }
  const held = listing.cached === true;
  if (!held && !uncached) return `the debrid does not hold it and the owner allows only cached torrents (${candidate.seeders ?? "?"} seeders)`;
  if (!held && (candidate.seeders ?? 0) <= 0) return "the debrid does not hold it and no one seeds it";
  const file = torrentFile(listing, size);
  if (file === null) return listingSummary(listing, size);
  const infoHash = candidate.infoHash ?? (listing as { infoHash?: string }).infoHash;
  return {
    id: `torrent:${(infoHash ?? releaseKey(candidate)).toUpperCase()}:${file}`,
    origin: "torrent",
    pattern: "release",
    mime: "application/octet-stream",
    size,
    ...(size > STREAM_VERIFIED_ABOVE ? { maxBytes: STREAM_VERIFIED_ABOVE } : {}),
    label: `${candidate.indexer ?? "Torrent"}: ${(candidate.title ?? "").slice(0, 80)}; ${held ? "held by the debrid" : "fetched by the debrid when nothing ready plays"}, checked by the catalogue's SHA-1`,
    release: {
      ...(infoHash ? { infoHash } : {}),
      ...(candidate.magnet ? { magnet: candidate.magnet } : {}),
      ...(candidate.torrentRef ? { torrentRef: candidate.torrentRef } : {}),
      candidate: candidateHint(candidate),
      file,
      cachedOnly: held,
    },
  };
}
