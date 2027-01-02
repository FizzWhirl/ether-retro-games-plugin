// PICO-8's carts, from the PICOwesome collection on archive.org (ADR-0094).
//
// **Where the catalogue's games come from.** libretro's PICO-8 DAT (`sources/pinned.ts`) is "sourced
// from PICOwesome v1.5": its 3,073 games are that collection's carts, each a `.p8.png` (a cart image)
// listed under its name with `.png` cut off. archive.org holds the collection as one 3.9 GB ZIP,
// `picowesome-v-1.5-apr-12-2024`, whose carts sit in genre folders (`pico8/[Puzzle]/Wordguess.p8.png`)
// beside manuals and screenshots. No set index reads it: its members are carts, not archives.
//
// **Found by name, checked by the catalogue's checksum.** The provider lists the ZIP (archive.org's
// listing, about 6,700 members) once and again after `LISTING_TTL_MS`, and offers the member named as the
// catalogue's file with `.png` added, from archive.org's extraction of it. The resolver downloads it
// (tens of KB) and checks it against the catalogue. Measured 2026-12-18: every one of the DAT's 2,315
// games read by a first pass had a member of its exact size, and 10 of 10 fetched had its CRC-32.
//
// Loaded with Internet Archive, as En-ROMs is: the same host and switch.

import type { Host } from "../host.ts";
import { ArchiveOrgProvider, downloadUrl, type Candidate } from "./archiveorg.ts";
import type { PackMember } from "./packs.ts";
import { LISTING_TTL_MS, ListingCache, type ListingCacheOptions } from "./listing-cache.ts";

export const KEY = "picowesome";
export const PICOWESOME_ITEM = "picowesome-v-1.5-apr-12-2024";
export const PICOWESOME_ZIP = "PICOwesome v1.5 (apr-12-2024).zip";

/** The carts as last listed. */
const CARTS_KEY = "picowesome:v1:carts";
interface KeptCarts {
  at: number;
  members: Array<{ name: string; size: number }>;
}

/** A cart's member, by the catalogue's name for it (`X.p8` for the member `…/X.p8.png`); the first listed wins. */
export function cartsByName(members: readonly PackMember[]): Map<string, PackMember> {
  const out = new Map<string, PackMember>();
  for (const member of members) {
    const base = member.name.slice(member.name.lastIndexOf("/") + 1);
    if (!/\.p8\.png$/i.test(base)) continue;
    const name = base.slice(0, -".png".length);
    if (!out.has(name)) out.set(name, member);
  }
  return out;
}

export class PicowesomeProvider {
  readonly key = KEY;
  readonly label = "PICOwesome (archive.org)";

  private readonly host: Host;
  private readonly listing: ListingCache<Map<string, PackMember>>;

  constructor(host: Host, options: ListingCacheOptions = {}) {
    this.host = host;
    this.listing = new ListingCache(options);
  }

  covers(platformSlug: string): boolean {
    return platformSlug === "pico-8";
  }

  /**
   * **Every PICO-8 cart, which only a job's download reaches.** No set index lists the collection's
   * carts and a play cannot download, so a play answers pending and the job fetches the cart; measured
   * live without this, a play of such a cart answered 409 `no_source`. A cart the collection lacks is
   * found missing by the job, which then gives the refusal (`noSourceVerdict`).
   */
  holds(platformSlug: string, part: { rom: string }): boolean {
    return platformSlug === "pico-8" && /\.p8$/i.test(part.rom);
  }

  /**
   * The collection's carts by the catalogue's name, listed when first asked and again when stale. Kept for every
   * instance of the plugin: archive.org's listing is 1.8 MB and took a search 4 to 10 s of the 10 it has.
   */
  async carts(): Promise<Map<string, PackMember>> {
    return await this.listing.get(async () => {
      const kept = await this.kept();
      if (kept !== null && Date.now() - kept.at < LISTING_TTL_MS) return cartsByName(kept.members);
      // Its few loose files are no carts: the 3.9 GB ZIP's own directory is not read for their checksums.
      const listed = cartsByName(await new ArchiveOrgProvider(this.host).members(PICOWESOME_ITEM, PICOWESOME_ZIP, { checksums: false }));
      if (listed.size > 0) await this.host.kv.put(CARTS_KEY, JSON.stringify({ at: Date.now(), members: [...listed.values()].map(({ name, size }) => ({ name, size })) } satisfies KeptCarts));
      return listed;
    });
  }

  private async kept(): Promise<KeptCarts | null> {
    try {
      const kept = JSON.parse((await this.host.kv.get(CARTS_KEY)) ?? "null") as KeptCarts | null;
      return Array.isArray(kept?.members) ? kept : null;
    } catch {
      return null;
    }
  }

  /** The cart of a `.p8` file, by name: none for any other file, so no other platform's play lists the ZIP. */
  async candidates(_title: string, wanted: string): Promise<Candidate[]> {
    if (!/\.p8$/i.test(wanted)) return [];
    const member = (await this.carts()).get(wanted);
    if (member === undefined) return [];
    const url = downloadUrl(PICOWESOME_ITEM, `${PICOWESOME_ZIP}/${member.name}`);
    return [{ identifier: PICOWESOME_ITEM, name: member.name, url, size: member.size, sha1: "", md5: "", crc32: "" }];
  }
}
