// What a source plugin holds of each platform's games, as it tells the library (ADR-0128): the library decides what to
// list and download from it as the full plugin does from its own indexes. Types and names both plugins share.
//
// One `stock` lookup answers one lazy release, `stock.<revision>`, whose files are one text a platform,
// `<slug>.<revision>.txt`, and for a platform with updates or DLC `<slug>.<revision>.extras.json`. A revision is of the
// content, so an unchanged file keeps its name. The text's first line is a {@link StockHead}; every other is a key, a
// tab and a value in JSON:
//
// - `g:<sha1>`   a one-file game: {@link StockGame}. The catalogue may list one file under several titles, which a
//   source finds by name under one and not another: `g:<sha1>|<title>` is a title whose answer differs from that row's
// - `c:<stem>`   a trusted CHD, by its lower-case name without `.chd`: {@link StockChd}
// - `z:<sheet>`  a disc's own ZIP, by the lower-case name of its sheet: {@link StockDisc}
// - `n`          every game with a copy, by its id: {@link StockCensus}

export const STOCK_LOOKUP = "stock";
export const STOCK_PREFIX = "stock.";
/** The lookup's fields: the platforms the library lists, joined by commas, over as many fields as they need. */
export const STOCK_FIELDS = ["platforms0", "platforms1", "platforms2", "platforms3", "platforms4", "platforms5"] as const;

/** A set's file as the library addresses it, `copy:<set>/<path>`; the source plugin's release of it is `copy.<set>/<path>`. */
export const COPY_URL = "copy:";
export const COPY_RELEASE = "copy.";
/**
 * The source plugin downloads such a file itself first, on several connections, so its release is *pending* until it is
 * there. One that could not be had lists a file of this name with the reason after it.
 */
export const NOT_HAD = "not-had:";
/** The release whose one file is named by the SHA-1 the torrent site gives for a file: `sum.<id>`. */
export const SUM_RELEASE = "sum.";

export const copyUrl = (identifier: string, path: string): string => `${COPY_URL}${identifier}/${path}`;

export const namedKey = (key: string, title: string): string => `${key}|${title}`;

export interface StockHead {
  v: 1;
  slug: string;
  /** Whether the source plugin is signed in: without, the games only an account can download are left out. */
  signedIn: boolean;
  /** The sources' names, in the order of {@link StockCensus}'s bits. */
  sources: string[];
  /** Where the sets' files are downloaded from, and where the torrents are listed, as History names them. */
  from?: { copies: string; torrents: string };
  /** Archives in the platform's sets. */
  archives: number;
  torrents: Array<[infoHash: string, magnet: string, files: number]>;
}

/** A file of a torrent: `[torrent, name, size, set, path in the torrent, id for {@link SUM_RELEASE} or 0]`. */
export type StockTorrentFile = [torrent: number, name: string, size: number, set: string, file: string, id: number];

/** `held`: 0 no copy, 1 by checksum, 2 by name. `copy`: what the game is listed as, `null` for its own unproven file, 1 for its proven one. */
export type StockGame = [held: 0 | 1 | 2, copy: null | 1 | StockQuicker | { torrent: StockTorrentFile }];

export interface StockQuicker {
  kind: "zip" | "xiso";
  identifier: string;
  name: string;
  size: number;
  imageSha1?: string;
  proven: { identifier: string; name: string; size: number } | null;
  debrid: StockTorrentFile | null;
}

export type StockChd = [identifier: string, name: string, size: number, crc32: string, published: string];
export type StockDisc = [archive: [identifier: string, name: string, size: number] | null, torrent: StockTorrentFile | null];

/** By game id, the bits of the sources holding its every file, with a debrid service and without one (`with + without * 512`). */
export type StockCensus = Record<string, number>;
/** After the sources' bits: what the game needs before it can be downloaded. */
export const NEEDS_LOGIN = 1 << 6;
export const NEEDS_DEBRID = 1 << 7;
export const NEEDS_BOTH = 1 << 8;
export const WITHOUT_DEBRID = 512;

/** The `extras.json` file: every file of the platform's update and DLC sets, `[set, name, size]`. */
export interface StockExtras {
  sets: Array<{ path: string; infoHash: string; files: number }>;
  files: Array<[set: number, name: string, size: number]>;
}

/**
 * Where a copy came from, before the name of a release's file: `<origin>¦<path>`, with `≈` before the bar when it was
 * matched by name and not by the catalogue's checksum, so the library declares none for it.
 */
export function withOrigin(origin: string, path: string, byName = false): string {
  return `${origin}${byName ? "≈" : ""}¦${path}`;
}

export function originOf(path: string): { origin: string | null; byName: boolean; path: string } {
  const at = /^([^¦/›]{1,40}?)(≈)?¦(.+)$/su.exec(path);
  return at === null ? { origin: null, byName: false, path } : { origin: at[1]!, byName: at[2] !== undefined, path: at[3]! };
}
