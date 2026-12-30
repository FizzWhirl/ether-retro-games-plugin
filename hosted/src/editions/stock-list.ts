// What a source plugin holds of each game, read from the lists it gives (`stock.ts`, ADR-0128). The Marketplace edition
// has these answers in place of the full edition's own indexes: `intake/listed-decision.ts`, `intake/indexed-copies.ts`,
// `intake/sourced.ts` and `sources/disc-archive.ts`. The lists are fetched by `stock-refresh.ts`.

import type { Host } from "../host.ts";
import type { ChdsByStem, IndexedChd } from "../intake/indexed-copies.ts";
import type { ListedCopy, OneFileGame, QuickerArchive } from "../intake/listed-copy.ts";
import type { NamedSoFar } from "../intake/sourced.ts";
import type { SourcedGame } from "../intake/sourced-game.ts";
import { jobFetches } from "../limits.ts";
import { RememberedUpTo } from "../remembered.ts";
import { toBytes, utf8Decode } from "../sources/bytes.ts";
import { debridWholeSource, type DebridCopy } from "../sources/debrid-whole.ts";
import type { WholeCandidate } from "../sources/disc-archive.ts";
import { passedBy } from "../sources/remote-streams.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { copyUrl, namedKey, type StockCensus, type StockChd, type StockDisc, type StockExtras, type StockGame, type StockHead, type StockQuicker, type StockTorrentFile } from "./stock.ts";
import { stockRecord, type PlatformStock } from "./stock-record.ts";

export { sourcedGame } from "../intake/sourced-game.ts";
export { copyUrl as itemFileUrl } from "./stock.ts";

const isText = (value: unknown): boolean => typeof value === "string";
const isSize = (value: unknown): boolean => typeof value === "number" && value >= 0;
const isSetFile = (value: unknown): boolean => Array.isArray(value) && isText(value[0]) && isText(value[1]) && isSize(value[2]);
const isTorrentFile = (value: unknown): boolean => Array.isArray(value) && isSize(value[0]) && isText(value[1]) && isSize(value[2]) && isText(value[3]) && isText(value[4]);
const isQuicker = (value: Partial<StockQuicker>): boolean =>
  (value.kind === "zip" || value.kind === "xiso") && isSetFile([value.identifier, value.name, value.size]) && (!value.proven || isSetFile([value.proven.identifier, value.proven.name, value.proven.size])) && (!value.debrid || isTorrentFile(value.debrid));

/** Whether a row's value has the shape its key says ({@link StockGame}, {@link StockChd}, {@link StockDisc}). */
const ROWS: Partial<Record<string, (value: unknown) => boolean>> = {
  "g:": (value) => {
    if (!Array.isArray(value) || ![0, 1, 2].includes(value[0])) return false;
    const copy: unknown = value[1];
    if (copy === null || copy === 1) return true;
    return typeof copy === "object" && ("torrent" in copy! ? isTorrentFile(copy.torrent) : isQuicker(copy as Partial<StockQuicker>));
  },
  "c:": (value) => isSetFile(value) && isText((value as unknown[])[3]) && isText((value as unknown[])[4]),
  "z:": (value) => Array.isArray(value) && (value[0] === null || isSetFile(value[0])) && (value[1] === null || isTorrentFile(value[1])),
};

/**
 * One platform's list. Its rows are looked up in the text itself, which the source plugin sorts by their keys, so one
 * of 30,000 rows is held as one string and only the rows asked for are parsed.
 */
export class Stock {
  readonly head: StockHead;
  private readonly text: string;
  /** Where the sorted rows begin: after the head and the census. */
  private readonly rows: number;
  private readonly censusRow: string;
  private stems: ChdsByStem | null = null;

  constructor(text: string) {
    const end = text.indexOf("\n");
    this.head = JSON.parse(end < 0 ? text : text.slice(0, end)) as StockHead;
    if (this.head.v !== 1 || !Array.isArray(this.head.sources) || !Array.isArray(this.head.torrents)) throw new Error("not a list this version reads");
    const census = text.startsWith("n\t", end + 1) && end >= 0 ? text.indexOf("\n", end + 1) : end;
    this.censusRow = census === end ? "{}" : text.slice(end + 3, census < 0 ? undefined : census);
    this.text = text;
    this.rows = end < 0 || census < 0 ? text.length : census + 1;
  }

  /**
   * Throws unless every row is what this version reads: any source plugin may have written the list, and one bad row
   * would stop its platform from being published.
   */
  check(): void {
    const bad = (what: string): never => {
      throw new Error(`a list with ${what}`);
    };
    if (!Object.values(this.census()).every((bits) => Number.isInteger(bits))) bad("a wrong count");
    if (!this.head.torrents.every((each) => Array.isArray(each) && typeof each[0] === "string" && typeof each[1] === "string")) bad("a wrong torrent");
    let before = "";
    for (let at = this.rows; at < this.text.length; ) {
      const end = this.text.indexOf("\n", at);
      const [key = "", value = ""] = this.text.slice(at, end < 0 ? undefined : end).split("\t");
      if (key <= before) bad("rows out of order");
      const wrong = ROWS[key.slice(0, 2)]?.(JSON.parse(value)) === false;
      if (wrong) bad("a wrong row");
      before = key;
      at = end < 0 ? this.text.length : end + 1;
    }
  }

  /** The first row whose key is `key` or after it, as a position in the text. */
  private seek(key: string): number {
    let [low, high] = [this.rows, this.text.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      const start = Math.max(low, this.text.lastIndexOf("\n", middle - 1) + 1);
      if (this.text.slice(start, this.text.indexOf("\t", start)) < key) {
        const next = this.text.indexOf("\n", start);
        low = next < 0 ? this.text.length : next + 1;
      } else high = start;
    }
    return low;
  }

  private row<T>(key: string): T | null {
    const start = this.seek(key);
    if (!this.text.startsWith(`${key}\t`, start)) return null;
    const end = this.text.indexOf("\n", start);
    return JSON.parse(this.text.slice(start + key.length + 1, end < 0 ? undefined : end)) as T;
  }

  game(sha1: string, title: string): StockGame | null {
    const key = `g:${sha1.trim().toLowerCase()}`;
    let found: StockGame | null = null;
    // A file's rows are beside each other, its first title's before the others.
    for (let at = this.seek(key); this.text.startsWith(key, at); ) {
      const [tab, end] = [this.text.indexOf("\t", at), this.text.indexOf("\n", at)];
      const named = this.text.slice(at, tab);
      if (named === key || named === namedKey(key, title)) found = JSON.parse(this.text.slice(tab + 1, end < 0 ? undefined : end)) as StockGame;
      if (end < 0) break;
      at = end + 1;
    }
    return found;
  }

  chd(stem: string): IndexedChd | null {
    return chdOf(this.row<StockChd>(`c:${stem.toLowerCase()}`));
  }

  disc(sheet: string): StockDisc | null {
    return this.row(`z:${sheet.toLowerCase()}`);
  }

  census(): StockCensus {
    return JSON.parse(this.censusRow) as StockCensus;
  }

  /** Every CHD by its name, as a publish asks for them: made once. */
  chds(): ChdsByStem {
    if (this.stems !== null) return this.stems;
    const stems = new Map<string, IndexedChd[]>();
    const last = this.seek("c;");
    for (const line of this.text.slice(this.seek("c:"), last).split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      stems.set(line.slice(2, tab), [chdOf(JSON.parse(line.slice(tab + 1)) as StockChd)!]);
    }
    return (this.stems = stems);
  }

  /** A torrent's file as the full edition's own index gives one. */
  copy(file: StockTorrentFile | null): DebridCopy | null {
    if (file === null) return null;
    const [at, name, size, set, path, id] = file;
    const torrent = this.head.torrents[at];
    if (torrent === undefined) return null;
    const [infoHash, magnet, fileCount] = torrent;
    return { set, name, size, infoHash, magnet, fileCount, file: path, ...(id > 0 ? { id } : {}) };
  }
}

function chdOf(row: StockChd | null): IndexedChd | null {
  if (row === null) return null;
  const [identifier, name, size, crc32, published] = row;
  return { identifier, name, size, crc32, published };
}

/** The lists read last, by their blob: a page asks about one platform's games, a play about one game. */
const read = new RememberedUpTo<Stock>(12 * 1024 * 1024);

export function forgetStock(): void {
  read.clear();
}

/** A list's text; null when the cache no longer has it, and the next refresh fetches it again. */
async function open(host: Host, ref: string): Promise<string | null> {
  try {
    return utf8Decode(toBytes(await host.cache.open(ref)));
  } catch {
    return null;
  }
}

async function held(host: Host, slug: string): Promise<PlatformStock | null> {
  return (await stockRecord(host))?.platforms[slug] ?? null;
}

export async function stockOf(host: Host, slug: string): Promise<Stock | null> {
  const entry = await held(host, slug);
  if (entry === null) return null;
  const known = read.get(entry.ref);
  if (known !== undefined) return known;
  const text = await open(host, entry.ref);
  if (text === null) return null;
  try {
    const stock = new Stock(text);
    read.set(entry.ref, stock, text.length);
    return stock;
  } catch (caught) {
    console.log(`[stock] ${slug}: ${caught instanceof Error ? caught.message : String(caught)}`);
    return null;
  }
}

/** The updates and DLC a source plugin lists for a platform, and which list it is; null with none. */
export async function stockExtras(host: Host, slug: string): Promise<StockExtras | null> {
  const extras = (await held(host, slug))?.extras;
  const text = extras === undefined ? null : await open(host, extras.ref);
  return text === null ? null : (JSON.parse(text) as StockExtras);
}

export async function stockExtrasFile(host: Host, slug: string): Promise<string | null> {
  return (await held(host, slug))?.extras?.file ?? null;
}

// ---------------------------------------------------------------------------------------------------
// `intake/listed-decision.ts`

/** What a one-file game is listed as: the source plugin's answer, but for a copy this install passes by or may not download. */
export async function decide(host: Host, game: OneFileGame, mayRead: () => boolean): Promise<ListedCopy | "out-of-time"> {
  const sha1 = game.part.sha1.trim().toLowerCase();
  if (game.platformSlug === "" || !/^[0-9a-f]{40}$/.test(sha1)) return { kind: "unproven" };
  if (!mayRead()) return "out-of-time";
  const stock = await stockOf(host, game.platformSlug);
  const copy = stock?.game(sha1, game.title)?.[1] ?? null;
  if (stock === null || copy === null) return { kind: "unproven" };
  if (copy === 1) return { kind: "proven" };
  if ("torrent" in copy) {
    const torrent = stock.copy(copy.torrent);
    return torrent === null ? { kind: "unproven" } : { kind: "debrid", copy: torrent };
  }
  const otherwise: { kind: "unproven" | "proven" } = { kind: copy.proven === null ? "unproven" : "proven" };
  const { kind, identifier, name, size, proven, imageSha1 } = copy;
  const url = copyUrl(identifier, name);
  const passed = await passedBy(host.kv, sha1, url);
  if (passed !== null) return { ...otherwise, passed: `${identifier}/${name}: ${passed}` };
  // The owner's limit is this plugin's own. A checked file too large for a job is streamed, and nothing is quicker.
  if (!(await jobFetches(host, size)) || (kind === "zip" && proven !== null && !(await jobFetches(host, proven.size)))) return otherwise;
  const about = { identifier, name, url, size, proven, debrid: stock.copy(copy.debrid) };
  const archive: QuickerArchive | null = kind === "zip" ? { kind, ...about } : imageSha1 === undefined ? null : { kind, ...about, imageSha1 };
  return archive === null ? otherwise : { kind: "quicker", archive };
}

// ---------------------------------------------------------------------------------------------------
// `intake/indexed-copies.ts` and `sources/disc-archive.ts`

export async function setsOn(host: Host): Promise<boolean> {
  return (await stockRecord(host)) !== null;
}

/** Which list is held, as a number: a platform is published and planned again when it is another. */
export async function indexBuiltAt(host: Host, slug: string): Promise<number | null> {
  const { file = "", again = 0 } = (await held(host, slug)) ?? {};
  const revision = /\.([0-9a-f]{12})\.txt$/.exec(file)?.[1];
  return revision === undefined ? null : Number.parseInt(revision, 16) + (again % 16) * 2 ** 48;
}

export async function indexedChd(host: Host, disc: { platformSlug: string; stem: string }): Promise<IndexedChd | null> {
  return (await stockOf(host, disc.platformSlug))?.chd(disc.stem) ?? null;
}

/** Every CHD a source plugin lists is from a set it trusts. */
export async function indexedChds(host: Host, slug: string): Promise<{ byStem: ChdsByStem; trusted: { has(identifier: string): boolean } }> {
  return { byStem: (await stockOf(host, slug))?.chds() ?? new Map(), trusted: { has: () => true } };
}

export async function debridDisc(host: Host, disc: { sheet: string; platformSlug: string }): Promise<PlayableSource | null> {
  const stock = await stockOf(host, disc.platformSlug);
  const copy = stock?.copy(stock.disc(disc.sheet)?.[1] ?? null) ?? null;
  if (copy === null) return null;
  const { size, ...source } = debridWholeSource(copy, `debrid:${copy.infoHash}:${copy.name}`, `${copy.name}: the disc's own archive, matched by name`);
  return copy.size > 0 ? { ...source, size } : source;
}

export async function discArchive(host: Host, disc: { platformSlug: string; sheet: string }): Promise<WholeCandidate | null> {
  const archive = (await stockOf(host, disc.platformSlug))?.disc(disc.sheet)?.[0] ?? null;
  if (archive === null) return null;
  const [identifier, name, size] = archive;
  return { identifier, name, size, url: copyUrl(identifier, name) };
}

// ---------------------------------------------------------------------------------------------------
// `intake/sourced.ts`

export { indexBuiltAt as sourcesBuiltAt };

export async function heldExactly<K>(host: Host, slug: string, games: ReadonlyMap<K, SourcedGame>): Promise<{ next: null; held: K[] } | null> {
  const stock = await stockOf(host, slug);
  if (stock === null) return null;
  return { next: null, held: [...games].filter(([, { title, parts: [part] }]) => stock.game(part.sha1, title)?.[0] === 1).map(([key]) => key) };
}

export async function heldNamed<K>(host: Host, slug: string, games: ReadonlyMap<K, SourcedGame>, found: NamedSoFar<K>): Promise<{ next: null } | null> {
  const stock = await stockOf(host, slug);
  if (stock === null) return null;
  for (const [key, { title, parts: [part] }] of games) if (stock.game(part.sha1, title)?.[0] === 2) found.set(key, { place: 0, held: true });
  return { next: null };
}

