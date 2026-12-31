// The health page's per-platform census: how many games a platform lists, how many of them a source the
// plugin would use holds, which sources those are, and how fresh the indexes it asked are.
//
// **Counted by maintenance from local state, read by the page in one KV read.** A page has two seconds
// (`budget.ts`), and asking every platform's set index there would parse megabytes; so maintenance
// counts one platform at a time ({@link censusStep}) and keeps the answers in one key ({@link CENSUS_KEY}).
// It reads only what the install already holds: the published ids, the set index's buckets
// (`CollectionIndexer.holdings`), the Minerva index and the catalogue. No request leaves for it.
//
// **What "held" means here** is what a play would try first, without asking the network:
// - **archive.org**: a loose file with the part's SHA-1 in the set index, or an archive the name lookup
//   finds and `confidentArchive` accepts as this game, a pack member by its own name (`heldByName`, as
//   1G1R asks it), or a pack's loose member with the part's CRC-32 and size (`exactMatches`, ADR-0100). A copy in a
//   TOSEC set is counted as **TOSEC**, one in the Total DOS Collection as **TDC** (`setFamily`);
// - **Minerva**: a file whose page SHA-1 (harvested by the catalogue build), or whose DAT entry's SHA-1,
//   is the part's; it plays through the owner's debrid, so only an install with one is said to hold it;
// - **NoPayStation**: a PS3 package or licence, which NoPayStation's catalogue names by file name.
// A game counts as playable when every file but a cue sheet (written from its image's name) has one.
// A game whose only copy needs an archive.org account (an item limited to signed-in users) or a debrid
// service (Minerva) the install does not have is not playable. It is counted apart (`login`, `debrid`,
// `locked`), and again when one of them is added or removed.
// The indexers and the debrid's own search are not counted: they are asked only when a game is played.

import type { Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, packedKey, type Holdings, type HoldingsRead, type SetArchive } from "../providers/collections.ts";
// @full-only
import { storedIndex } from "../providers/minerva.ts";
// @end-full
import { accountConfigured } from "../sources/archive-account.ts";
import { BlobStore } from "../sources/blob.ts";
import { INGEST_FORMAT } from "../sources/ingest.ts";
import { prebuiltTag } from "../sources/prebuilt.ts";
import { SOURCE_TOGGLES } from "../settings.ts";
// @full-only
import { minervaOn } from "../settings.ts";
import { PSN_PLATFORM } from "../sources/psn.ts";
// @end-full
// @marketplace import { givenCensus } from "../editions/stock-census.ts";
// @marketplace import { told } from "../editions/stock-record.ts";
import { restrictedItems } from "../sources/restricted.ts";
import { BLOB_GAMES_PER_SHARD, type IndexStore, type StoredGame } from "../sources/store.ts";
import { isFirmware } from "./firmware.ts";
import { gameItemId } from "./items.ts";
import { providerOptions } from "./provider-options.ts";
import { publishKey, publishRevKey } from "./publish.ts";
import { heldByName } from "./sourced.ts";

/**
 * Every platform's census, one key. **A change to how a game is counted needs the next version**: a
 * platform is counted again only when what it is counted from changes ({@link basisOf}), not with time.
 */
export const CENSUS_KEY = "health:v2:census";
/** The platform being counted, and how far: a large one is counted over several slices. */
export const CENSUS_RUN_KEY = "health:v2:census-run";

/** A census that could not read part of what it counts (`unsettled`) is counted again after this. */
export const CENSUS_UNSETTLED_MS = 60 * 60 * 1000;
/**
 * Calls in a row that may end with no game counted. What they read is kept in memory, which another
 * instance does not have, so the call after them runs to its first games however long that takes.
 */
const CENSUS_WAITS = 3;

/** What a platform's count keeps in memory between its calls: its set index and its last shard of games. */
interface CensusMemory {
  slug: string;
  builtAt: string;
  archiveOn: boolean;
  signedIn: boolean;
  debrid: boolean;
  /** The set index being read; `holdings` is undefined until it is whole. */
  reading: HoldingsRead | null;
  holdings: Holdings | null | undefined;
  /** A shard decodes whole however few of its games are asked for: read once, not once a step. */
  shard: { builtAt: string; from: number; games: StoredGame[] } | null;
  /** What reading the last shard took, in ms. */
  shardMs: number;
  /** The game the deadline came in the middle of, and what holds each of its files asked about so far. */
  game: { at: number; each: Set<Held>[] } | null;
}
let memory: CensusMemory | null = null;

/** For tests: forget what a count keeps in memory, as another instance would. */
export function resetCensusCache(): void {
  memory = null;
}

/** The sources a census names, in the order the page lists them. */
// @full-only
export const CENSUS_SOURCES = ["archive.org", "TOSEC", "TDC", "Minerva", "NoPayStation", "TIC-80"] as const;
// @end-full
// @marketplace export const CENSUS_SOURCES = ["archive.org", "TIC-80"] as const;
export type CensusSource = (typeof CENSUS_SOURCES)[number];
/**
 * Where a file is: a source, or behind something the install does not have. `login` is an archive.org
 * item limited to signed-in users with no account, `debrid` a Minerva file with no debrid service.
 */
const HELD = [...CENSUS_SOURCES, "login", "debrid"] as const;
export type Held = (typeof HELD)[number];
/** What a game counts for: where it is, or `both` when it needs an account and a debrid together. */
export type Verdict = Held | "both";

/** What the owner has set up that decides which copies can be downloaded. */
export interface Access {
  /** An archive.org account is saved. */
  signedIn: boolean;
  /** Ether has a debrid service. */
  debrid: boolean;
  /** The sources that are on. */
  enabled: string[];
}

/** What the install has now. Throws when Ether will not say, so no platform is counted on a guess. */
export async function accessOf(host: Host): Promise<Access> {
  const policy = (await host.sources?.resolve({ kind: "debrid" })) as { enabled?: unknown } | null | undefined;
  const enabled = (await providerOptions(host)).enabled ?? SOURCE_TOGGLES.map(({ key }) => key);
  return { signedIn: await accountConfigured(host).catch(() => false), debrid: policy?.enabled === true, enabled };
}

/** Which family an archive.org set is counted under: a TOSEC set, the Total DOS Collection, or the rest. */
export function setFamily(identifier: string): CensusSource {
  // @full-only
  if (/tosec/i.test(identifier)) return "TOSEC";
  if (/total_dos_collection/i.test(identifier)) return "TDC";
  // @end-full
  return "archive.org";
}

/** One platform's census. */
export interface PlatformCensus {
  /** When it was counted (epoch ms). */
  at: number;
  /** Games published for the platform. */
  listed: number;
  /** Of them, games a source holds every file of. */
  playable: number;
  /** Games an archive.org account alone would add. */
  login: number;
  /** Games a debrid service alone would add. */
  debrid: number;
  /** Games an account, a debrid service or the two together would add. */
  locked: number;
  /** Whether an archive.org account was saved when it was counted. */
  signedIn: boolean;
  /** Whether Ether had a debrid service when it was counted. */
  hasDebrid: boolean;
  /** Games each source holds every file of; a game two sources hold counts for both. */
  by: Partial<Record<CensusSource, number>>;
  /** The built catalogue the platform was adopted from (`catalogue-39`), or "" when the install built it. */
  release: string;
  /** When the catalogue the platform was imported from was built. */
  catalogueAt: string;
  /** The set index the census asked: when it was built, whether partial, its archives. Null with none. */
  setIndex: { at: string; partial: boolean; archives: number } | null;
  /** The Minerva index: when built, its sets and files, and the sets it could not read. Null with none. */
  minerva: { at: string; sets: number; files: number; unreadable: number } | null;
  /** The sources that were on when it was counted. */
  enabled: string[];
  /** What it was counted from ({@link basisOf}). */
  basis: string;
  /** Set when part of the set index could not be read, so its games may be held after all. */
  unsettled?: true;
  /** Set when its Minerva lists have been read since ({@link recount}). */
  due?: true;
}

/**
 * What a platform's figures are counted from: its catalogue, its published games and its set index, by
 * when each was made. A set index still being read is written again by every slice, so its time is left out
 * and the platform waits for `unsettled`'s hour, or for the index to be whole. Minerva's lists say so themselves when read ({@link recount}), since a play may
 * store the same lists again under a new time.
 */
async function basisOf(host: Host, store: IndexStore, indexer: CollectionIndexer, slug: string): Promise<string> {
  const [meta, listed, sets] = [await store.platform(slug), await host.kv.get(publishRevKey(slug)), await indexer.summary(slug).catch(() => null)];
  return [meta?.builtAt ?? "", listed ?? "", sets?.partial === true ? "partial" : (sets?.builtAt ?? "")].join("|");
}

interface CensusRun {
  slug: string;
  /** Games read so far, by position. */
  at: number;
  listed: number;
  playable: number;
  login: number;
  debrid: number;
  locked: number;
  signedIn: boolean;
  hasDebrid: boolean;
  by: Partial<Record<CensusSource, number>>;
  startedAt: number;
  /** The sources that are on, and the catalogue its positions are of: a count begun under others starts again. */
  enabled: string[];
  catalogueAt: string;
  /** {@link basisOf} when it began: a change while it counts has the platform counted again after. */
  basis: string;
  unsettled?: true;
  /** Calls since the last counted game ({@link CENSUS_WAITS}). */
  waits: number;
  /**
   * The games a pack may hold, asked of the packs' buckets once every game is read: each file as the
   * places that hold it (bits, by {@link CENSUS_SOURCES}) and its CRC-32 and size (`packedKey`), or "".
   */
  packs?: Array<Array<[held: number, key: string]>>;
  /** The next bucket to ask, and what the ones before it hold: the place, by key. */
  bucket?: number;
  inPacks?: Record<string, number>;
}

/** Every platform's census, by slug. */
export async function readCensus(kv: KvService): Promise<Record<string, PlatformCensus>> {
  try {
    const parsed = JSON.parse((await kv.get(CENSUS_KEY)) ?? "{}") as { p?: unknown } | null;
    const platforms = parsed?.p;
    return platforms !== null && typeof platforms === "object" && !Array.isArray(platforms) ? (platforms as Record<string, PlatformCensus>) : {};
  } catch {
    return {};
  }
}

async function writeCensus(kv: KvService, slug: string, census: PlatformCensus, keep: ReadonlySet<string>): Promise<void> {
  const all = await readCensus(kv);
  all[slug] = census;
  // A platform no longer kept leaves the census, so the page lists what the owner keeps.
  for (const held of Object.keys(all)) if (!keep.has(held)) delete all[held];
  await kv.put(CENSUS_KEY, JSON.stringify({ p: all }));
}

/** Have a platform counted again soon: its Minerva lists have just been read. */
export async function recount(kv: KvService, slug: string): Promise<void> {
  const all = await readCensus(kv);
  if (all[slug] === undefined || all[slug].due === true) return;
  all[slug].due = true;
  await kv.put(CENSUS_KEY, JSON.stringify({ p: all }));
}

/**
 * Whether a platform's census is due: never counted, unsettled and older than an hour, or counted from
 * something that has changed since: what it is counted from (`basis`), an archive.org account or a debrid
 * service added or removed, or a source of its games turned on or off. **Never for its age alone**: all 82
 * counted again each day took 40 minutes and more of it, for figures that had not moved.
 */
export function censusDue(slug: string, census: PlatformCensus | undefined, now: number, access: Access, basis: string): boolean {
  if (census === undefined || census.due === true || census.basis !== basis) return true;
  if (access.signedIn ? !census.signedIn && census.locked > 0 : census.signedIn) return true;
  // @full-only
  // Added too: a game another source holds then counts for Minerva as well.
  if (access.debrid !== census.hasDebrid && census.minerva !== null && minervaOn(census.enabled)) return true;
  if (census.minerva !== null && minervaOn(access.enabled) !== minervaOn(census.enabled)) return true;
  // @end-full
  const own = ["archive_org", ...SOURCE_TOGGLES.filter((toggle) => toggle.platform === slug).map((toggle) => toggle.key)];
  if (own.some((key) => access.enabled.includes(key) !== census.enabled.includes(key))) return true;
  return census.unsettled === true && now - census.at >= CENSUS_UNSETTLED_MS;
}

/** The platform counted next: one being counted, else one never counted, else the oldest due. Null when none is due. */
export function nextCensus(slugs: readonly string[], census: Record<string, PlatformCensus>, running: string | null, now: number, access: Access, bases: ReadonlyMap<string, string>): string | null {
  if (running !== null && slugs.includes(running)) return running;
  const due = slugs.filter((slug) => censusDue(slug, census[slug], now, access, bases.get(slug) ?? ""));
  if (due.length === 0) return null;
  return due.sort((a, b) => (census[a]?.at ?? 0) - (census[b]?.at ?? 0))[0]!;
}

async function readRun(kv: KvService, access: Access): Promise<CensusRun | null> {
  try {
    const parsed = JSON.parse((await kv.get(CENSUS_RUN_KEY)) ?? "null") as CensusRun | null;
    // One begun before an account, a debrid service or a source was added or removed starts again.
    return parsed !== null && String(parsed.enabled) === String(access.enabled) && parsed.signedIn === access.signedIn && parsed.hasDebrid === access.debrid && typeof parsed.slug === "string" && typeof parsed.at === "number" && typeof parsed.basis === "string" && Array.isArray(parsed.packs) ? parsed : null;
  } catch {
    return null;
  }
}

/** What a census asks of one platform's sources, read once per call. */
export interface CensusSources {
  holdings: Holdings | null;
  /** The SHA-1s Minerva's index holds (page SHA-1s and DAT entries'). */
  minerva: ReadonlySet<string>;
  /** Whether NoPayStation is on and the platform is its. */
  nps: boolean;
  /** TIC-80 carts, from the TIC-80 website. */
  tic80?: boolean;
  /** PICO-8 carts, from the PICOwesome collection on archive.org. */
  pico8?: boolean;
  /** Whether packs are asked afterwards, so a file held nowhere else does not settle its game. */
  packs?: boolean;
  /** Whether Ether has a debrid service, which Minerva's files need. */
  debrid?: boolean;
  /** The archive.org items this install cannot read: those for signed-in users, without an account. */
  closed?: ReadonlySet<string>;
}

/**
 * The sources that hold one game's every file; what it needs (`login`, `debrid`, either, `both`) when a
 * file is only behind that; or an empty list. Null once `late`, with what was asked so far left in `each`
 * for the next try. A cue sheet with an image beside it is written from the image's
 * name (`writtenCueSheet`), so it needs no source.
 */
export function gameSources(slug: string, game: StoredGame, sources: CensusSources, each: Set<Held>[] = [], late: () => boolean = () => false): Verdict[] | null {
  const parts = countedParts(game);
  if (parts.length === 0) return [];
  // The clock is looked at before every file: a disc game of 123 tracks took 1.2 s in Ether's QuickJS,
  // ten times that live, in one step.
  const byName: NamedTracks = new Map();
  while (each.length < parts.length) {
    if (late()) return null;
    const held = partSources(slug, game, parts[each.length]!, sources, byName);
    // The first file no source holds settles it, unless a pack may hold it (`askPacks`).
    if (held.size === 0 && (sources.packs !== true || packKey(parts[each.length]!) === "")) return [];
    each.push(held);
  }
  return sharedSources(each);
}

/** The files of a game a source must hold: all but a cue sheet beside an image. */
export function countedParts(game: StoredGame): StoredGame["parts"] {
  return game.parts.length > 1 ? game.parts.filter((part) => !/\.cue$/i.test(part.rom)) : game.parts;
}

/** What a pack's bucket holds a file by, or "" for a file without a CRC-32 or a size. */
export function packKey(part: StoredGame["parts"][number]): string {
  return part.size !== null && part.size > 0 ? packedKey(part.crc32 ?? "", part.size) : "";
}

/** The sources a game with these files' sources counts for: none while a file has none. */
export function sharedSources(each: ReadonlyArray<ReadonlySet<Held>>): Verdict[] {
  if (each.length === 0 || each.some((held) => held.size === 0)) return [];
  const open = (held: ReadonlySet<Held>): boolean => CENSUS_SOURCES.some((source) => held.has(source));
  if (!each.every(open)) {
    // Each is asked whether it is enough by itself, so the two counts say what each would add.
    const enough = (["login", "debrid"] as const).filter((need) => each.every((held) => open(held) || held.has(need)));
    return enough.length > 0 ? enough : ["both"];
  }
  const shared = CENSUS_SOURCES.filter((source) => each.every((held) => held.has(source)));
  // Every file held, but by different sources: playable, and credited to the first file's sources.
  return shared.length > 0 ? shared : CENSUS_SOURCES.filter((source) => each[0]!.has(source));
}

/** The archive found by name for a game's files, by the file's name without its track number: a disc's archive is looked for once. */
type NamedTracks = Map<string, SetArchive | null>;

function partSources(slug: string, game: StoredGame, part: StoredGame["parts"][number], sources: CensusSources, byName: NamedTracks): Set<Held> {
  const held = new Set<Held>();
  const sha1 = part.sha1.trim().toLowerCase();
  if (sources.holdings !== null) {
    const set = /^[0-9a-f]{40}$/.test(sha1) ? sources.holdings.digestSet(sha1) : null;
    if (set !== null) held.add(placeOf(set, sources.closed));
    // A digest only a closed set has may still be a name an open one has.
    if (set === null || held.has("login")) {
      const disc = part.rom.replace(/ ?\(Track \d+\)/i, "");
      let named = byName.get(disc);
      if (named === undefined) {
        named = heldByName(sources.holdings, slug, game, part);
        if (named !== null && sources.closed?.has(named.identifier) === true) named = heldByName(sources.holdings, slug, game, part, sources.closed) ?? named;
        byName.set(disc, named);
      }
      if (named !== null) held.add(placeOf(named.identifier, sources.closed));
    }
  }
  // @full-only
  if (sha1 !== "" && sources.minerva.has(sha1)) held.add(sources.debrid === true ? "Minerva" : "debrid");
  if (sources.nps && /\.(pkg|rap)$/i.test(part.rom)) held.add("NoPayStation");
  // @end-full
  // Two providers no set index knows, which hold every cart their list was made from (`Tic80Provider.holds`,
  // `PicowesomeProvider.holds`); without them 3,891 games that download were counted as having no copy.
  if (sources.tic80 && /\.tic$/i.test(part.rom)) held.add("TIC-80");
  if (sources.pico8 && /\.p8$/i.test(part.rom)) held.add("archive.org");
  return held;
}

/** What a copy in an archive.org item counts for: its family, or `login` when the install cannot read it. */
export function placeOf(identifier: string, closed: ReadonlySet<string> | undefined): Held {
  return closed?.has(identifier) === true ? "login" : setFamily(identifier);
}

/** Places as bits, by their position in {@link HELD}: how a run keeps them. */
export function bits(sources: Iterable<Held>): number {
  let held = 0;
  for (const source of sources) held |= 1 << HELD.indexOf(source);
  return held;
}

export function named(held: number): Set<Held> {
  return new Set(HELD.filter((_, i) => (held & (1 << i)) !== 0));
}

function count(run: CensusRun, held: readonly Verdict[]): void {
  const needs = held.filter((each) => each === "login" || each === "debrid" || each === "both");
  if (needs.length > 0) {
    run.locked += 1;
    if (needs.includes("login")) run.login += 1;
    if (needs.includes("debrid")) run.debrid += 1;
    return;
  }
  if (held.length > 0) run.playable += 1;
  for (const source of held as readonly CensusSource[]) run.by[source] = (run.by[source] ?? 0) + 1;
}

/** Whether packs could change what holds a game: every file read, and one the Internet Archive has nowhere else. */
export function mayBePacked(game: StoredGame, each: ReadonlyArray<ReadonlySet<Held>>): boolean {
  const parts = countedParts(game);
  const archive = (held: ReadonlySet<Held>): boolean => held.has("archive.org") || held.has("TOSEC") || held.has("TDC");
  return parts.length > 0 && each.length === parts.length && parts.some((part, i) => !archive(each[i]!) && packKey(part) !== "");
}

/**
 * Count one platform, or go on counting it, until `stopAt`: "done" when its census is written, "more"
 * when the deadline came first (the next call goes on from {@link CENSUS_RUN_KEY}), "idle" when no
 * platform is due.
 */
export async function censusStep(
  host: Host,
  store: IndexStore,
  slugs: readonly string[],
  stopAt: number,
  now: () => number = Date.now,
  /** The platforms whose figures stay: those that cannot be counted just now keep their last. */
  keep: readonly string[] = slugs,
): Promise<{ outcome: "done" | "more" | "idle"; slug?: string }> {
  // @marketplace const listed = [];
  // @marketplace for (const each of slugs) if (await told(host, each)) listed.push(each);
  // @marketplace const given = await givenCensus(host, store, listed, await accessOf(host), now, keep);
  // @marketplace if (given !== null) return { outcome: "done", slug: given };
  // @marketplace slugs = slugs.filter((each) => !listed.includes(each));
  const census = await readCensus(host.kv);
  const access = await accessOf(host);
  const { signedIn, debrid, enabled } = access;
  const prior = await readRun(host.kv, access);
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const bases = new Map<string, string>();
  // One being counted goes on whatever else is due, so only then is there nothing to ask.
  if (prior === null || !slugs.includes(prior.slug)) for (const each of slugs) bases.set(each, await basisOf(host, store, indexer, each));
  const slug = nextCensus(slugs, census, prior?.slug ?? null, now(), access, bases);
  if (slug === null) return { outcome: "idle" };
  const meta = await store.platform(slug);
  const catalogueAt = meta?.builtAt ?? "";
  const basis = bases.get(slug) ?? (await basisOf(host, store, indexer, slug));
  const run: CensusRun = prior !== null && prior.slug === slug && prior.catalogueAt === catalogueAt ? prior : { slug, enabled, catalogueAt, basis, at: 0, listed: 0, playable: 0, login: 0, debrid: 0, locked: 0, signedIn, hasDebrid: debrid, by: {}, startedAt: now(), waits: 0, packs: [] };

  const summary = await indexer.summary(slug).catch(() => null);
  const archiveOn = enabled.includes("archive_org");
  const closed = signedIn ? new Set<string>() : await restrictedItems(host.kv);
  const builtAt = summary?.builtAt ?? "";
  // Every read below stops at the deadline, but for a run that has waited its calls.
  const insist = run.waits >= CENSUS_WAITS;
  const late = (needMs = 0): boolean => !insist && now() + needMs >= stopAt;
  const goOn = async (): Promise<{ outcome: "more"; slug: string }> => {
    await host.kv.put(CENSUS_RUN_KEY, JSON.stringify(run));
    return { outcome: "more", slug };
  };
  const wait = async (): Promise<{ outcome: "more"; slug: string }> => {
    run.waits += 1;
    return await goOn();
  };
  if (memory === null || memory.slug !== slug || memory.builtAt !== builtAt || memory.archiveOn !== archiveOn || memory.signedIn !== signedIn || memory.debrid !== debrid) {
    const reading = archiveOn ? await indexer.openHoldings(slug, blobs, { closed }).catch(() => null) : null;
    memory = { slug, builtAt, archiveOn, signedIn, debrid, reading, holdings: reading === null ? null : undefined, shard: null, shardMs: 0, game: null };
  }
  const kept = memory;
  // Every game is read, and only packs are left to ask: they need nothing of the rest.
  const packsLeft = run.bucket !== undefined;
  if (kept.holdings === undefined && !packsLeft) {
    const read = await kept.reading!.read(late);
    if (read === false) return await wait();
    kept.holdings = read;
    kept.reading = null;
  }
  const holdings = kept.holdings ?? null;
  // An index that is there and cannot be read whole: a bucket evicted, or only some of its sets.
  if (!packsLeft && archiveOn && summary !== null && holdings === null) run.unsettled = true;
  // @full-only
  const minervaIndex = await storedIndex(host, slug).catch(() => null);
  const minerva = new Set<string>();
  if (minervaOn(enabled) && minervaIndex !== null) {
    for (const file of minervaIndex.files) {
      if (file.sha1 !== undefined) minerva.add(file.sha1.toLowerCase());
      for (const rom of file.dat ?? []) if (rom.sha1 !== "") minerva.add(rom.sha1.toLowerCase());
    }
  }
  // @end-full
  const sources: CensusSources = {
    holdings,
    // @full-only
    minerva,
    nps: enabled.includes("nopaystation") && slug === PSN_PLATFORM,
    // @end-full
    tic80: enabled.includes("tic80") && slug === "tic-80",
    // @full-only
    pico8: archiveOn && slug === "pico-8",
    // @end-full
    packs: archiveOn && (await indexer.hasPacked(slug)),
    debrid,
    closed,
  };

  let published: Set<string>;
  try {
    const record = JSON.parse((await host.kv.get(publishKey(slug))) ?? "null") as { ids?: unknown } | null;
    published = new Set(Array.isArray(record?.ids) ? record.ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    published = new Set();
  }

  const total = meta?.games ?? 0;
  let counted = 0;
  // A run that waited its calls gets past its first game, and keeps to the clock from there.
  const mustStop = (needMs = 0): boolean => (counted > 0 ? now() + needMs >= stopAt : late(needMs));
  while (!packsLeft && run.at < total && published.size > 0) {
    const from = run.at - (run.at % BLOB_GAMES_PER_SHARD);
    if (kept.shard === null || kept.shard.from !== from || kept.shard.builtAt !== meta!.builtAt) {
      if (mustStop(kept.shardMs)) return await (counted > 0 ? goOn() : wait());
      const began = now();
      kept.shard = { builtAt: meta!.builtAt, from, games: await store.games(slug, from, BLOB_GAMES_PER_SHARD) };
      kept.shardMs = now() - began;
    }
    const games = kept.shard.games.slice(run.at - from);
    if (games.length === 0) break;
    for (const game of games) {
      if (mustStop()) return await (counted > 0 ? goOn() : wait());
      if (!isFirmware(game.title) && published.has(gameItemId(slug, game))) {
        if (kept.game?.at !== run.at) kept.game = { at: run.at, each: [] };
        const held = gameSources(slug, game, sources, kept.game.each, mustStop);
        if (held === null) return await (counted > 0 ? goOn() : wait());
        run.listed += 1;
        if (sources.packs === true && mayBePacked(game, kept.game.each)) {
          run.packs!.push(countedParts(game).map((part, i) => [bits(kept.game!.each[i]!), packKey(part)]));
        } else count(run, held);
      }
      run.at += 1;
      run.waits = 0;
      counted += 1;
    }
  }

  // The packs' buckets, each read once for every game that may be in one: C64's hold 558,645 files.
  if (run.packs!.length > 0) {
    const wanted = { sha1: new Set<string>(), packed: new Set(run.packs!.flatMap((parts) => parts.map(([, key]) => key)).filter((key) => key !== "")) };
    run.inPacks ??= {};
    const matches = await indexer.exactMatches(slug, blobs, wanted, run.bucket ?? 0, () => now() >= stopAt);
    if (matches === null) run.unsettled = true;
    matches?.packed.forEach((key, i) => (run.inPacks![key] = (run.inPacks![key] ?? 0) | bits([placeOf(matches.packedIn[i]!, closed)])));
    if (matches !== null && matches.next !== null) {
      run.bucket = matches.next;
      return await goOn();
    }
    for (const parts of run.packs!) count(run, sharedSources(parts.map(([held, key]) => named(held | (run.inPacks![key] ?? 0)))));
  }

  const prebuilt = meta?.source.prebuilt;
  await writeCensus(
    host.kv,
    slug,
    {
      at: now(),
      listed: run.listed,
      playable: run.playable,
      login: run.login,
      debrid: run.debrid,
      locked: run.locked,
      signedIn,
      hasDebrid: debrid,
      by: run.by,
      release: prebuilt !== undefined && prebuilt !== "" ? prebuiltTag(meta?.format ?? INGEST_FORMAT) : "",
      catalogueAt: prebuilt !== undefined && prebuilt !== "" ? prebuilt : (meta?.builtAt ?? ""),
      setIndex: summary === null ? null : { at: summary.builtAt, partial: summary.partial, archives: summary.archives },
      // @full-only
      minerva:
        minervaIndex === null
          ? null
          : { at: minervaIndex.builtAt, sets: minervaIndex.sets.length, files: minervaIndex.files.length, unreadable: minervaIndex.unreadable.length },
      // @end-full
      enabled,
      basis: run.basis,
      ...(run.unsettled === true ? { unsettled: true as const } : {}),
    },
    new Set(keep),
  );
  await Promise.resolve(host.kv.delete(CENSUS_RUN_KEY)).catch(() => undefined);
  memory = null;
  return { outcome: "done", slug };
}
