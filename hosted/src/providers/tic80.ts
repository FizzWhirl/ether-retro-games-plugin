// TIC-80's carts, from the TIC-80 website (ADR-0093).
//
// **No set holds them.** The catalogue's TIC-80 games come from libretro's TIC-80 DAT, which is a
// list of the carts on tic80.com: each game names its cart's download, `https://tic80.com/cart/<md5>/
// cart.tic`, beside the rom's name, size, MD5 and CRC-32 (no SHA-1). archive.org holds no TIC-80 set,
// so every TIC-80 game had no source.
//
// **Found by the catalogue's checksum.** The cart's address is its MD5, so the website serves the bytes
// the DAT describes or nothing. The provider reads the same pinned DAT the catalogue was built from,
// finds the cart whose CRC-32 and size are the catalogue file's, and offers its download with those
// digests; the resolver downloads it and checks it like any other source. Measured 2026-12-18: of 20
// carts sampled from the 1,122, 16 answered with the DAT's CRC-32 and size, three were gone (404),
// and one answered other bytes. A cart that is gone or different fails, as any source does.

import type { Host } from "../host.ts";
import type { Candidate } from "./archiveorg.ts";
import { catalogueBody } from "../sources/psn.ts";
import { ListingCache, type ListingCacheOptions } from "./listing-cache.ts";
import { PINNED_PLATFORMS } from "../sources/pinned.ts";

export const KEY = "tic80";

const SLUG = "tic-80";

/** One cart the DAT lists. */
export interface Cart {
  name: string;
  size: number;
  crc32: string;
  md5: string;
  url: string;
}

/** The DAT the catalogue's TIC-80 games come from. */
export function tic80DatUrl(): string {
  const pinned = PINNED_PLATFORMS.find((platform) => platform.slug === SLUG);
  if (pinned === undefined || pinned.url === null) throw new Error("no TIC-80 DAT is pinned");
  return pinned.url;
}

const GAME = /\bgame \(([\s\S]*?)\n\)/g;
const DOWNLOAD = /\bdownload "([^"]+)"/;
const ROM = /\brom \( name "([^"]+)" size "(\d+)"(?: md5 "([0-9a-fA-F]{32})")?(?: crc "([0-9a-fA-F]{8})")?/;

/** The carts of a TIC-80 DAT that name a download on tic80.com. */
export function parseCarts(dat: string): Cart[] {
  const carts: Cart[] = [];
  for (const [, block] of dat.matchAll(GAME)) {
    const url = DOWNLOAD.exec(block ?? "")?.[1];
    const rom = ROM.exec(block ?? "");
    if (url === undefined || rom === null || !/^https:\/\/tic80\.com\//.test(url)) continue;
    carts.push({ name: rom[1]!, size: Number(rom[2]), md5: (rom[3] ?? "").toLowerCase(), crc32: (rom[4] ?? "").toLowerCase(), url });
  }
  return carts;
}

export class Tic80Provider {
  readonly key = KEY;
  readonly label = "TIC-80 website";

  private readonly host: Host;
  private readonly listing: ListingCache<Cart[]>;

  constructor(host: Host, options: ListingCacheOptions = {}) {
    this.host = host;
    this.listing = new ListingCache(options);
  }

  covers(platformSlug: string): boolean {
    return platformSlug === SLUG;
  }

  /**
   * **Every TIC-80 cart, which only a job reaches**: the DAT is read and the cart downloaded there, so a
   * play answers pending rather than 409 `no_source` (as PICOwesome's did, measured live). A cart the
   * website lacks is found missing by the job, which then gives the refusal.
   */
  holds(platformSlug: string, part: { rom: string }): boolean {
    return platformSlug === SLUG && /\.tic$/i.test(part.rom);
  }

  /** The DAT's carts, read when first asked and again when stale. */
  async carts(): Promise<Cart[]> {
    return await this.listing.get(async () => {
      const url = tic80DatUrl();
      return parseCarts(catalogueBody(await this.host.http.fetch({ method: "GET", url }), url));
    });
  }

  /**
   * The cart of a `.tic` file, by the catalogue's CRC-32 and size: its download, with the DAT's digests.
   * Any other file asks nothing, so no other platform's play reads the DAT.
   */
  async verified(_title: string, expected: { crc32: string; size: number | null }, options: { wanted?: string } = {}): Promise<Candidate | null> {
    const crc32 = expected.crc32.trim().toLowerCase();
    if (!/\.tic$/i.test(options.wanted ?? "") || crc32 === "") return null;
    const cart = (await this.carts()).find((each) => each.crc32 === crc32 && (expected.size === null || each.size === expected.size));
    if (cart === undefined) return null;
    return { identifier: `${KEY}:${cart.md5}`, name: cart.name, url: cart.url, size: cart.size, sha1: "", md5: cart.md5, crc32: cart.crc32 };
  }
}
