// The source plugin's side of `stock.ts` (ADR-0128): what its sources hold of each platform's games, worked out by the
// full plugin's own decisions over the built catalogue, a slice of a job at a time, and kept as one text a platform.

import type { Host } from "../host.ts";
import { isFirmware } from "../intake/firmware.ts";
import { bits, countedParts, mayBePacked, named, packKey, placeOf, sharedSources, CENSUS_SOURCES, gameSources, type CensusSources, type Held } from "../intake/health-census.ts";
import { indexedChds, type IndexedChd } from "../intake/indexed-copies.ts";
import { decideCopy, readOnce, type ListedCopy } from "../intake/listed-copy.ts";
import { providerOptions } from "../intake/provider-options.ts";
import { heldByName } from "../intake/sourced.ts";
import { XISO_REFUSED_KEY } from "../intake/xiso-checks.ts";
import { safeJson } from "../intake/request.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, blobGone, type Holdings } from "../providers/collections.ts";
import { isMinerva, minervaKey, storedIndex, type MinervaIndex } from "../providers/minerva.ts";
import { loadProviders } from "../providers/registry.ts";
import { minervaOn } from "../settings.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { BlobStore } from "../sources/blob.ts";
import { utf8Decode, utf8Encode } from "../sources/bytes.ts";
import type { DebridCopy } from "../sources/debrid-whole.ts";
import { torrentFile } from "../sources/debrid-whole.ts";
import { discArchive } from "../sources/disc-archive.ts";
import { SHEET, sheetStem } from "../sources/disc-files.ts";
import { EXTRAS_SETS } from "../sources/extras.ts";
import { buildExtrasStep, progressKey } from "../sources/extras-index.ts";
import { INGEST_FORMAT } from "../sources/ingest.ts";
import { baseOf } from "../sources/names.ts";
import { adoptPrebuilt, prebuiltBase, prebuiltIndex } from "../sources/prebuilt.ts";
import { PSN_PLATFORM } from "../sources/psn.ts";
import { beyondAccount, restrictedItems } from "../sources/restricted.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { BLOB_GAMES_PER_SHARD, IndexStore, type StoredGame } from "../sources/store.ts";
import { numberedDiscs, wholeSheet } from "../sources/whole-archive.ts";
import { NEEDS_BOTH, NEEDS_DEBRID, NEEDS_LOGIN, STOCK_PREFIX, WITHOUT_DEBRID, namedKey, type StockCensus, type StockChd, type StockDisc, type StockExtras, type StockGame, type StockHead, type StockTorrentFile } from "./stock.ts";

/** One platform's texts, by its slug. */
export const STOCK = "stock:v1:";
/** The platform being worked out, and how far. */
export const RUN = "stock-run:v1:";
/** How much sooner a platform games were asked of comes: as if it had this many times fewer games. */
const ASKED_FIRST = 10;
/** The sets a stock names, whose files the library may ask for. */
const SETS = "stock-sets:v1";
/** The platforms the library lists. */
const LISTED = "stock-listed:v1";
/** **A change to what a row says needs the next number**, which works every platform out again. */
const FORMAT = 1;
const WEEK_MS = 7 * 24 * 60 * 60_000;

/** The sources by the names the health page gives them (a TOSEC set is on the Internet Archive too), in the order of `CENSUS_SOURCES`. */
const SOURCE_NAMES: Record<(typeof CENSUS_SOURCES)[number], string> = {
  "archive.org": "Internet Archive", TOSEC: "Internet Archive", TDC: "Internet Archive", Minerva: "Minerva", NoPayStation: "NoPayStation", "TIC-80": "TIC-80",
};

interface Text {
  rev: string;
  ref: string;
  size: number;
}

const OPENED_FOR = 6;
const LONGEST_SLICE_MS = 8 * 60_000;

interface Kept extends Text {
  basis: string;
  sets: string[];
  /** Those of `sets` known to need an account when this was worked out. */
  closed?: string[];
  extras?: Text & { week: number };
}

interface Run {
  basis: string;
  /** The next game, by its position. */
  at: number;
  /** The rows so far, a blob a slice. */
  refs: string[];
  torrents: StockHead["torrents"];
  /** The next bucket of packs to ask, and what those before it hold. */
  bucket: number;
  inPacks: Record<string, number>;
}

async function stored<T>(host: Host, key: string): Promise<T | null> {
  return safeJson((await host.kv.get(key)) ?? "null") as T | null;
}

/** The platforms the library asked about, which are worked out and no others. */
export async function noteListed(host: Host, slugs: readonly string[]): Promise<void> {
  const text = JSON.stringify(slugs);
  if (slugs.length > 0 && (await host.kv.get(LISTED)) !== text) await host.kv.put(LISTED, text);
}

/** The platforms the library lists, as it last said. */
export const platformsListed = async (host: Host): Promise<string[]> => (await stored<string[]>(host, LISTED)) ?? [];

/** What a platform's stock is worked out from: any change works it out again. */
async function basisOf(host: Host, slug: string, sets: string, catalogue: string): Promise<string> {
  const { enabled = [] } = await providerOptions(host);
  const parts = [FORMAT, sets, catalogue, (await host.kv.get(minervaKey(slug))) ?? "", await accountConfigured(host), enabled, slug === "xbox" ? await host.kv.get(XISO_REFUSED_KEY) : ""];
  return sha1Hex(utf8Encode(JSON.stringify(parts))).slice(0, 16);
}

/** The platforms a run of the job need not look at again. */
export interface Passed {
  failed: string[];
  settled: string[];
}

/**
 * Work on the first platform of `slugs` that needs it until `stopAt`; null when every one is up to date. The platforms in
 * `first` come before the others, and one with fewer games before one with more: Commodore 64 has nearly as many as all the rest.
 * One that fails is added to `passed.failed` and passed by, so that it holds up no other; one up to date is added to
 * `passed.settled`, since asking it of every platform takes as long as some hundreds of games.
 */
export async function stockStep(host: Host, slugs: readonly string[], stopAt: number, first: ReadonlySet<string> = new Set(), most = Number.POSITIVE_INFINITY, passed: Passed = { failed: [], settled: [] }): Promise<string | null> {
  const listed = await platformsListed(host);
  const base = prebuiltBase(INGEST_FORMAT);
  const catalogue = await prebuiltIndex(host, base, INGEST_FORMAT);
  const indexer = new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
  const archiveOn = ((await providerOptions(host)).enabled ?? []).includes("archive_org");
  // The largest takes hours and most take seconds, so one that was asked for does not hold up every other. Asked again
  // each step, and each platform keeps its own place: one just asked for comes before the one being worked out.
  const turn = (slug: string): number => catalogue.platforms[slug]!.games / (first.has(slug) ? ASKED_FIRST : 1);
  const order = slugs.filter((slug) => listed.includes(slug) && catalogue.platforms[slug] !== undefined && turn(slug) <= most && !passed.failed.includes(slug) && !passed.settled.includes(slug))
    .sort((a, b) => turn(a) - turn(b));
  for (const slug of order) {
    try {
      const note = await platformStep(host, slug, catalogue.platforms[slug]!.sha256, indexer, archiveOn, stopAt);
      if (note !== null) return note;
      passed.settled.push(slug);
    } catch (caught) {
      passed.failed.push(slug);
      const reason = `${slug}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`;
      console.log(`[stock] ${reason}`);
      if (Date.now() >= stopAt) return reason;
    }
  }
  return null;
}

/** The next step of one platform; null when it is up to date, or cannot be worked out yet. */
async function platformStep(host: Host, slug: string, catalogue: string, indexer: CollectionIndexer, archiveOn: boolean, stopAt: number): Promise<string | null> {
  // No sets are read with the Internet Archive off: the other sources' part is worked out alone.
  if (archiveOn && (await indexer.builtAt(slug)) === null) return null;
  const kept = await stored<Kept>(host, `${STOCK}${slug}`);
  const basis = await basisOf(host, slug, archiveOn ? await indexer.contents(slug) : "", catalogue);
  if (kept?.basis !== basis || !(await stands(host, kept))) {
    try {
      const run = await stored<Run>(host, `${RUN}${slug}`);
      return await gamesStep(host, slug, basis, run?.basis === basis ? run : null, kept, indexer, stopAt);
    } catch (caught) {
      if (!blobGone(caught)) throw caught;
      // The cache let go of what the slices before this one worked out.
      await host.kv.delete(`${RUN}${slug}`);
      return `${slug}: starting again`;
    }
  }
  const week = Math.floor(Date.now() / WEEK_MS);
  if (EXTRAS_SETS[slug] !== undefined && kept.extras?.week !== week) {
    return await extrasStep(host, slug, kept, week, stopAt);
  }
  return null;
}

/** Whether a stock can still be handed over as it is: the cache holds it, and none of its sets has since turned out to need an account. */
async function stands(host: Host, kept: Kept): Promise<boolean> {
  try {
    await new BlobStore(host, LIBRARY_KEY).touch(kept.ref);
  } catch (caught) {
    if (blobGone(caught)) return false;
  }
  if (await accountConfigured(host)) return true;
  const closed = await restrictedItems(host.kv);
  return kept.sets.every((set) => !closed.has(set) || kept.closed?.includes(set) === true);
}

/**
 * How long a slice goes on that took from `began` until now to open what it works on: several times as long. Commodore
 * 64's sets and rows take a minute each, and the next slice may have to open them again.
 */
function worthOpening(began: number, stopAt: number): number {
  return Math.max(stopAt, Math.min(Date.now() + OPENED_FOR * (Date.now() - began), began + LONGEST_SLICE_MS));
}

async function gamesStep(host: Host, slug: string, basis: string, prior: Run | null, kept: Kept | null, indexer: CollectionIndexer, stopAt: number): Promise<string> {
  const began = Date.now();
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const run: Run = prior ?? { basis, at: 0, refs: [], torrents: [], bucket: 0, inPacks: {} };
  const store = new IndexStore(host.kv, host);
  const meta = await adoptPrebuilt(host, store, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT, slug);
  const closed = (await accountConfigured(host)) ? new Set<string>() : await restrictedItems(host.kv);
  const save = async (rows: readonly string[]): Promise<string> => {
    if (rows.length > 0) run.refs.push(await blobs.putText(`stock-${slug}-part-${run.refs.length}.txt`, rows.join("\n"), { temporary: true }));
    await host.kv.put(`${RUN}${slug}`, JSON.stringify(run));
    return `${slug}: ${run.at} of ${meta.games} games looked up`;
  };
  if (run.at < meta.games) {
    const rows: string[] = [];
    const work = await worker(host, slug, run, indexer, blobs, closed);
    const until = worthOpening(began, stopAt);
    // A slice always gets past one shard of games.
    do {
      for (const game of await store.games(slug, run.at, BLOB_GAMES_PER_SHARD)) {
        if (!isFirmware(game.title)) appendRows(rows, await work(game));
        run.at += 1;
      }
    } while (run.at < meta.games && Date.now() < until);
    const note = await save(rows);
    console.log(`[stock] ${note}, this step ${Date.now() - began} ms`);
    if (run.at < meta.games || Date.now() >= stopAt) return note;
  }
  const rows = (await Promise.all(run.refs.map(async (ref) => utf8Decode(await blobs.read(ref))))).join("\n").split("\n");
  const pending = new Map<string, Array<[held: number, key: string]>>();
  const games = new Map<string, StockGame>();
  /** The rows of a file's other titles, by its first row's key. */
  const twins = new Map<string, string[]>();
  /** One-file games a pack may hold, by the pack's key. */
  const packed = new Map<string, string[]>();
  const out = new Map<string, string>();
  for (const row of rows) {
    const [key = "", value = "", title = ""] = row.split("\t");
    if (key.startsWith("n:")) pending.set(key.slice(2), JSON.parse(value) as Array<[number, string]>);
    else if (key.startsWith("p:")) packed.set(key.slice(2), [...(packed.get(key.slice(2)) ?? []), value]);
    else if (key.startsWith("g:")) {
      const first = games.get(key);
      if (first === undefined) games.set(key, JSON.parse(value) as StockGame);
      else if (JSON.stringify(first) !== value) {
        games.set(namedKey(key, title), JSON.parse(value) as StockGame);
        twins.set(key, [...(twins.get(key) ?? []), namedKey(key, title)]);
      }
    }
    else if (key !== "" && !out.has(key)) out.set(key, value);
  }
  const wanted = new Set([...packed.keys(), ...[...pending.values()].flat().map(([, key]) => key).filter(Boolean)]);
  const until = worthOpening(began, stopAt);
  while (wanted.size > 0 && run.bucket >= 0 && (await indexer.hasPacked(slug))) {
    const matches = await indexer.exactMatches(slug, blobs, { sha1: new Set(), packed: wanted }, run.bucket, () => Date.now() >= until);
    if (matches === null) return await unreadable(slug, indexer, blobs);
    matches.packed.forEach((key, at) => (run.inPacks[key] = (run.inPacks[key] ?? 0) | bits([placeOf(matches.packedIn[at]!, closed)])));
    run.bucket = matches.next ?? -1;
    if (run.bucket >= 0 && Date.now() >= until) return await save([]);
  }
  for (const [key, sha1s] of packed) if (run.inPacks[key] !== undefined) for (const sha1 of sha1s) for (const each of [`g:${sha1}`, ...(twins.get(`g:${sha1}`) ?? [])]) games.set(each, [1, games.get(each)?.[1] ?? null]);
  const census: StockCensus = {};
  for (const [id, parts] of pending) {
    const held = maskOf(parts.map(([mask, key]) => named(mask | (run.inPacks[key] ?? 0))));
    if (held > 0) census[id] = held;
  }
  for (const [key, game] of games) if (game[0] > 0 || game[1] !== null || key.includes("|")) out.set(key, JSON.stringify(game));
  const head: StockHead = {
    v: 1, slug, signedIn: await accountConfigured(host), sources: CENSUS_SOURCES.map((source) => SOURCE_NAMES[source]),
    from: { copies: SOURCE_NAMES["archive.org"], torrents: SOURCE_NAMES.Minerva },
    archives: await indexer.archiveCount(slug), torrents: run.torrents,
  };
  // In one order, so a stock worked out again from the same facts is the same text.
  const lines = [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${key}\t${value}`);
  const text = await keep(blobs, `stock-${slug}.txt`, [JSON.stringify(head), `n\t${JSON.stringify(census)}`, ...lines].join("\n"));
  const sets = setsIn(out, games);
  await host.kv.put(`${STOCK}${slug}`, JSON.stringify({ ...text, basis, sets, closed: sets.filter((set) => closed.has(set)), ...(kept?.extras === undefined ? {} : { extras: kept.extras }) } satisfies Kept));
  await noteSets(host);
  await host.kv.delete(`${RUN}${slug}`);
  opened = null;
  await blobs.discard([...run.refs, ...(kept === null || kept.ref === text.ref ? [] : [kept.ref])], "texts of a stock now whole", [`${RUN}${slug}`, `${STOCK}${slug}`]);
  console.log(`[stock] ${slug}: ${games.size} one-file games, ${Object.keys(census).length} games with a copy, ${out.size} rows, ${text.size} bytes`);
  return `${slug}: ${Object.keys(census).length} of ${meta.games} games can be downloaded`;
}

async function unreadable(slug: string, indexer: CollectionIndexer, blobs: BlobStore): Promise<never> {
  await indexer.dropPartlyEvicted(slug, blobs);
  throw new Error(`${slug}: its index could not be read`);
}

async function keep(blobs: BlobStore, name: string, body: string): Promise<Text> {
  const ref = await blobs.putText(name, body, { temporary: true });
  return { rev: ref.replace(/^blob:/, "").slice(0, 12), ref, size: utf8Encode(body).length };
}

function appendRows(rows: string[], more: readonly string[]): void {
  for (const row of more) rows.push(row);
}

/** The sources a game counts for with a debrid service, and without one (`StockCensus`). */
function maskOf(each: ReadonlyArray<ReadonlySet<Held>>): number {
  const mask = (held: ReadonlyArray<ReadonlySet<Held>>): number =>
    sharedSources(held).reduce((all, verdict) => all | (verdict === "login" ? NEEDS_LOGIN : verdict === "debrid" ? NEEDS_DEBRID : verdict === "both" ? NEEDS_BOTH : 1 << CENSUS_SOURCES.indexOf(verdict)), 0);
  const without = each.map((held) => new Set([...held].map((source) => (source === "Minerva" ? ("debrid" as const) : source))));
  return mask(each) + mask(without) * WITHOUT_DEBRID;
}

/** The platform's indexes as this instance last opened them: the next slice asks the same. */
let opened: { basis: string; holdings: Holdings | null; index: MinervaIndex | null; sha1s: ReadonlySet<string> | null } | null = null;

/** What works out one game's rows: its state is the slice's, and the torrents it meets are the run's. */
async function worker(host: Host, slug: string, run: Run, indexer: CollectionIndexer, blobs: BlobStore, closed: ReadonlySet<string>): Promise<(game: StoredGame) => Promise<string[]>> {
  const { enabled = [] } = await providerOptions(host);
  const archiveOn = enabled.includes("archive_org");
  if (opened?.basis !== run.basis) {
    const holdings = archiveOn ? (await (await indexer.openHoldings(slug, blobs, { closed }))?.read(() => false)) || null : null;
    // A piece the cache evicted: the index is read again first, rather than every game taken for one no set holds.
    if (archiveOn && holdings === null) await unreadable(slug, indexer, blobs);
    const index = minervaOn(enabled) ? await storedIndex(host, slug) : null;
    const sha1s = (index?.files ?? []).flatMap((file) => [file.sha1 ?? "", ...(file.dat ?? []).map((rom) => rom.sha1)]).filter(Boolean);
    opened = { basis: run.basis, holdings, index, sha1s: index === null ? null : new Set(sha1s.map((sha1) => sha1.toLowerCase())) };
  }
  const { holdings } = opened;
  const sha1s = opened.sha1s ?? new Set<string>();
  const packs = archiveOn && (await indexer.hasPacked(slug));
  const sources: CensusSources = { holdings, minerva: sha1s, nps: enabled.includes("nopaystation") && slug === PSN_PLATFORM, pico8: archiveOn && slug === "pico-8", packs, debrid: true, closed };
  const minerva = opened.sha1s === null ? undefined : loadProviders(host, await providerOptions(host)).providers.find(isMinerva);
  const chds = archiveOn ? await indexedChds(host, slug) : null;
  const view = readOnce(host);

  const torrentAt = (infoHash: string, magnet: string, files: number): number => {
    const known = run.torrents.findIndex(([hash]) => hash === infoHash);
    return known >= 0 ? known : run.torrents.push([infoHash, magnet, files]) - 1;
  };
  const debridFile = (copy: DebridCopy | null): StockTorrentFile | null =>
    copy === null ? null : [torrentAt(copy.infoHash, copy.magnet, copy.fileCount), copy.name, copy.size, copy.set, torrentFile(copy), copy.id ?? 0];

  const chdOf = async (stem: string): Promise<IndexedChd | null> => {
    let chosen: IndexedChd | null = null;
    for (const image of chds?.byStem.get(stem.toLowerCase()) ?? []) {
      if (!(image.size > 0) || !chds!.trusted.has(image.identifier) || (await beyondAccount(view, image.identifier))) continue;
      if (chosen === null || image.published > chosen.published) chosen = image;
    }
    return chosen;
  };
  const discRows = async (title: string, roms: readonly string[]): Promise<string[]> => {
    const rows: string[] = [];
    const sheet = wholeSheet(slug, roms);
    const names = new Set(roms.filter((rom) => SHEET.test(rom) || /\.iso$/i.test(rom)).map((rom) => sheetStem(rom).replace(/\.iso$/i, "")));
    for (const stem of names) {
      const chd = await chdOf(stem);
      if (chd !== null) rows.push(`c:${stem.toLowerCase()}\t${JSON.stringify([chd.identifier, chd.name, chd.size, chd.crc32 ?? "", chd.published] satisfies StockChd)}`);
    }
    if (sheet === null) return rows;
    const archive = archiveOn ? await discArchive(view, { platformSlug: slug, title, sheet }) : null;
    const { release, size } = (await minerva?.discArchive({ title, sheet, platformSlug: slug }, { index: opened!.index }).catch(() => null)) ?? {};
    const torrent: StockTorrentFile | null = release?.infoHash === undefined || release.file === undefined ? null
      : [torrentAt(release.infoHash, release.magnet ?? "", release.fileCount ?? 0), baseOf(release.file), size ?? 0, "", release.file, 0];
    if (archive !== null || torrent !== null) rows.push(`z:${sheet.toLowerCase()}\t${JSON.stringify([archive === null ? null : [archive.identifier, archive.name, archive.size], torrent] satisfies StockDisc)}`);
    return rows;
  };

  return async (game) => {
    const rows: string[] = [];
    const each: Set<Held>[] = [];
    gameSources(slug, game, sources, each);
    const counted = countedParts(game);
    if (each.length === counted.length && each.length > 0) {
      const ask = packs && mayBePacked(game, each);
      const parts = each.map((held, at) => [bits(held), ask ? packKey(counted[at]!) : ""]);
      if (ask || each.every((held) => held.size > 0)) rows.push(`n:${game.id}\t${JSON.stringify(parts)}`);
    }
    const roms = game.parts.map(({ rom }) => rom);
    if (roms.length > 1) {
      for (const { title, files } of numberedDiscs(game.parts)) if (title !== null) appendRows(rows, await discRows(title, files.map(({ rom }) => rom)));
      appendRows(rows, await discRows(game.title, roms));
      return rows;
    }
    const [part] = game.parts;
    const sha1 = part?.sha1.trim().toLowerCase() ?? "";
    if (part === undefined || !/^[0-9a-f]{40}$/.test(sha1)) return rows;
    appendRows(rows, await discRows(game.title, roms));
    const exact = holdings?.digestSet(sha1) != null || sha1s.has(sha1);
    const held = exact ? 1 : holdings !== null && heldByName(holdings, slug, game, part) !== null ? 2 : 0;
    const copy = archiveOn ? copyOf(await decideCopy(view, { platformSlug: slug, title: game.title, part }), debridFile) : null;
    rows.push(`g:${sha1}\t${JSON.stringify([held, copy] satisfies StockGame)}\t${game.title}`);
    if (!exact && packs && packKey(part) !== "") rows.push(`p:${packKey(part)}\t${sha1}`);
    return rows;
  };
}

function copyOf(listed: ListedCopy, debridFile: (copy: DebridCopy | null) => StockTorrentFile | null): StockGame[1] {
  if (listed.kind === "proven") return 1;
  if (listed.kind === "debrid") return { torrent: debridFile(listed.copy)! };
  if (listed.kind !== "quicker") return null;
  const { kind = "zip", identifier, name, size, proven, debrid } = listed.archive;
  return { kind, identifier, name, size, ...("imageSha1" in listed.archive ? { imageSha1: listed.archive.imageSha1 } : {}), proven: proven === null ? null : { identifier: proven.identifier, name: proven.name, size: proven.size }, debrid: debridFile(debrid) };
}

/** The sets whose files a stock names. */
function setsIn(rows: ReadonlyMap<string, string>, games: ReadonlyMap<string, StockGame>): string[] {
  const sets = new Set<string>();
  for (const [, copy] of games.values()) if (copy !== null && typeof copy === "object" && "identifier" in copy) sets.add(copy.identifier);
  for (const [key, value] of rows) {
    if (key.startsWith("c:")) sets.add((JSON.parse(value) as StockChd)[0]);
    if (key.startsWith("z:")) sets.add((JSON.parse(value) as StockDisc)[0]?.[0] ?? "");
  }
  sets.delete("");
  return [...sets].sort();
}

async function noteSets(host: Host): Promise<void> {
  const all = await Promise.all((await host.kv.list(STOCK)).map(async (key) => (await stored<Kept>(host, key))?.sets ?? []));
  await host.kv.put(SETS, JSON.stringify([...new Set(all.flat())]));
}

/** Whether a set's file is one the library was told of. */
export async function isStocked(host: Host, identifier: string): Promise<boolean> {
  return ((await stored<string[]>(host, SETS)) ?? []).includes(identifier);
}

/** A platform's update and DLC sets, every file of them, read once a week; null when they could not be read now. */
async function extrasStep(host: Host, slug: string, kept: Kept, week: number, stopAt: number): Promise<string | null> {
  const progress = await stored<{ built?: string; sets?: StockExtras["sets"]; ref?: string }>(host, progressKey(slug));
  if (progress?.built !== `week-${week}` || !progress.ref || (progress.sets?.length ?? 0) < EXTRAS_SETS[slug]!.length) {
    const outcome = await buildExtrasStep(host, slug, `week-${week}`, async () => [], Date.now, stopAt).catch(() => "skip" as const);
    return outcome === "more" ? `${slug}: reading its updates and DLC` : null;
  }
  // Every set is read. Asking the debrid what it holds, and matching that to games, is the library's.
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const read = await blobs.read(progress.ref).catch(() => null);
  await host.kv.delete(progressKey(slug));
  if (read === null) return `${slug}: reading its updates and DLC again`;
  const files = JSON.parse(utf8Decode(read)) as StockExtras["files"];
  const text = await keep(blobs, `stock-${slug}-extras.json`, JSON.stringify({ sets: progress.sets!, files } satisfies StockExtras));
  await host.kv.put(`${STOCK}${slug}`, JSON.stringify({ ...kept, extras: { ...text, week } } satisfies Kept));
  return `${slug}: ${files.length} updates and DLC files read`;
}

/** Every platform's texts by the names the release lists them under. */
async function texts(host: Host): Promise<Map<string, Text>> {
  const out = new Map<string, Text>();
  for (const key of await host.kv.list(STOCK)) {
    const kept = await stored<Kept>(host, key);
    if (kept === null) continue;
    const slug = key.slice(STOCK.length);
    out.set(`${slug}.${kept.rev}.txt`, kept);
    if (kept.extras !== undefined) out.set(`${slug}.${kept.extras.rev}.extras.json`, kept.extras);
  }
  return out;
}

export async function stockStreams(host: Host, name: string): Promise<object[]> {
  const names = [...(await texts(host)).keys()].sort();
  if (names.length === 0) return [];
  return [{ name, ether: { lazy: true, id: `${STOCK_PREFIX}${sha1Hex(utf8Encode(names.join("\n"))).slice(0, 12)}`, releaseName: "What the sources hold" } }];
}

export async function stockFiles(host: Host): Promise<Array<{ path: string; size: number }>> {
  return [...(await texts(host))].map(([path, { size }]) => ({ path, size }));
}

export async function stockRef(host: Host, file: string): Promise<string | null> {
  return (await texts(host)).get(file)?.ref ?? null;
}
