// NoPayStation's PlayStation 3 catalogue: PSN games as Sony's own packages, with their licences.
//
// **What it serves, and why only that** (ADR-0090). The catalogue lists each PSN game's package on
// Sony's download servers (`*.dl.playstation.net`) and, for a paid game, its licence key. A package is
// Sony's encrypted installer, not a disc image, so it is a game only where the catalogue lists PSN
// games: PlayStation 3, whose import adds them from No-Intro's PSN records (`sources/psn.ts`). There a
// game's file *is* the package, and the package Sony serves is byte for byte No-Intro's (measured
// 2026-12-15: the SHA-1 of a package downloaded from the link equals No-Intro's record). PSP and PS1
// packages are not served: their emulators take disc images, not installers.
//
// **Matched by file name, never by title.** No-Intro names a package by the last part of Sony's link,
// so a catalogue file is found by that name alone and checked by the host's hash against the record.
// The old search by title offered packages for disc games, which could never match.
//
// **A trial's unlock** (`sources/psn.ts`) is an add-on: its package and licence are found the same way
// in the add-ons catalogue, read only when the games catalogue does not name the file.
//
// **A licence is written, not fetched.** The catalogue gives a paid game's `.rap` as 32 hex digits; the
// file is those 16 bytes, and No-Intro's record of it is their SHA-1 (2,631 of 2,653 measured equal).

import type { Host } from "../host.ts";
import type { Candidate } from "./archiveorg.ts";
import {
  CATALOGUE_URL,
  DEFAULT_TTL_MS,
  PS3_ADD_ONS,
  PS3_CATALOGUE,
  PSN_PLATFORM,
  catalogueBody,
  licenceContentId,
  parseCatalogue,
  rapBytes,
  type CatalogueRow,
} from "../sources/psn.ts";

export const KEY = "nopaystation";

export class NoPayStationProvider {
  readonly key = KEY;
  readonly label = "NoPayStation catalogue";

  /** Only PlayStation 3 lists PSN games. */
  covers(platformSlug: string): boolean {
    return platformSlug === PSN_PLATFORM;
  }

  private readonly host: Host;
  private readonly ttl: number;
  private readonly now: () => number;
  private readonly cached = new Map<string, { at: number; rows: CatalogueRow[] }>();

  constructor(host: Host, options: { ttlMs?: number; now?: () => number } = {}) {
    this.host = host;
    this.ttl = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** A PlayStation 3 catalogue's rows (games by default), re-read when stale. */
  async rows(name: string = PS3_CATALOGUE): Promise<CatalogueRow[]> {
    const cached = this.cached.get(name);
    if (cached !== undefined && (this.ttl <= 0 || this.now() - cached.at < this.ttl)) return cached.rows;
    const url = CATALOGUE_URL.replace("{name}", name);
    const rows = parseCatalogue(catalogueBody(await this.host.http.fetch({ method: "GET", url }), url));
    this.cached.set(name, { at: this.now(), rows });
    return rows;
  }

  /** The first row, games then add-ons, that `matches`; the add-ons are read only when the games hold none. */
  private async find(matches: (row: CatalogueRow) => boolean): Promise<CatalogueRow | undefined> {
    return (await this.rows()).find(matches) ?? (await this.rows(PS3_ADD_ONS)).find(matches);
  }

  /**
   * The package a catalogue file names, by its file name: none for any other file.
   *
   * No digest is passed on: the catalogue's SHA-256 (rare on PS3) is not the DAT's vocabulary, so the
   * resolver has the host hash the package and compares the catalogue's SHA-1.
   */
  async candidates(_title: string, wanted: string): Promise<Candidate[]> {
    if (!/\.pkg$/i.test(wanted)) return [];
    const row = await this.find((candidate) => candidate.packageName === wanted);
    if (row === undefined) return [];
    return [{ identifier: `${this.key}:${row.titleId}`, name: row.packageName, url: row.url, size: row.size, sha1: "", md5: "", crc32: "" }];
  }

  /** A licence file's bytes, from the catalogue's key for its content id; null when it has none. */
  async licence(rom: string): Promise<Uint8Array | null> {
    const contentId = licenceContentId(rom);
    if (contentId === null) return null;
    const row = await this.find((candidate) => candidate.contentId.toUpperCase() === contentId && candidate.rap !== null);
    return row === undefined ? null : rapBytes(row.rap!);
  }
}
