// An in-memory catalogue and four demo games, for tests and the dev server only.
//
// These used to live in `catalogue.ts` and shipped in the bundle, where they were what a host with
// no KV silently served: the mounted adapter once answered `total: 4` against a library of tens of
// thousands, and every browse check passed against the demo data. Under `src/testing/` the build
// guard keeps them out of `dist/plugin.js`, and a host with no KV is now an error.

import { PackedIndex, packRecords, type PackedRecord } from "../packed.ts";
import type { Catalogue, Game, Page, Part, Platform } from "../catalogue.ts";
import { displayName } from "../sources/platforms.ts";
import { searchWords } from "../sources/titles.ts";

/**
 * A catalogue held in memory: games in an array, hashes indexed by the packed tables.
 *
 * A hosted plugin cannot hold 126k games as objects — that is the memory ceiling
 * #476 is about. This class is therefore a *view* over one platform's games at a
 * time, and `build-index.ts` is written to load, pack and drop a source rather
 * than accumulate. Until that build exists, the fixture uses it directly.
 */
export class InMemoryCatalogue implements Catalogue {
  private readonly games: Game[];
  private readonly partOwners: Array<{ game: Game; part: Part }> = [];
  private readonly shaTable: PackedIndex;
  private readonly crcTable: PackedIndex;
  readonly duplicates: { sha1: number; crc32: number };

  constructor(games: Game[]) {
    this.games = [...games].sort((a, b) => a.id - b.id);
    const records: PackedRecord[] = [];
    for (const game of this.games) {
      for (const part of game.parts) {
        // The packed tables point at *parts*, in this order. `partOwners` is the
        // same list, so a hit's recordId indexes straight into it.
        records.push({ sha1: part.sha1, crc32: part.crc32, size: part.size });
        this.partOwners.push({ game, part });
      }
    }
    const packed = packRecords(records);
    this.shaTable = new PackedIndex(packed.sha1, "sha1");
    this.crcTable = new PackedIndex(packed.crc32, "crc32");
    this.duplicates = { sha1: packed.sha1Duplicates, crc32: packed.crc32Duplicates };
  }

  platformName(slug: string): string | null {
    return this.games.some((game) => game.platformSlug === slug) ? displayName(slug) : null;
  }

  platforms(): Platform[] {
    const counts = new Map<string, number>();
    for (const game of this.games) {
      counts.set(game.platformSlug, (counts.get(game.platformSlug) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([slug, records]) => ({ slug, name: displayName(slug), records }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }

  page(options: {
    platformSlug?: string;
    platformSlugs?: readonly string[];
    search?: string;
    updatedAfter?: number;
    offset: number;
    limit: number;
  }): Page {
    let matches = this.games;
    const after = options.updatedAfter;
    if (after !== undefined) {
      matches = matches.filter((game) => game.updatedAt === undefined || Date.parse(game.updatedAt) > after);
    }
    const wanted = options.platformSlugs ?? (options.platformSlug ? [options.platformSlug] : undefined);
    if (wanted !== undefined) {
      const allowed = new Set(wanted);
      matches = matches.filter((game) => allowed.has(game.platformSlug));
    }
    if (options.search) {
      const needle = options.search.toLowerCase();
      const typed = matches.filter((game) => game.title.toLowerCase().includes(needle));
      const words = searchWords(options.search);
      matches = typed.length > 0 ? typed : matches.filter((game) => words.length > 0 && words.every((word) => game.title.toLowerCase().includes(word)));
    }
    return {
      items: matches.slice(options.offset, options.offset + options.limit),
      total: matches.length,
    };
  }

  item(id: number): Game | null {
    return this.games.find((game) => game.id === id) ?? null;
  }

  bySha1(sha1: string): Game | null {
    const hit = this.shaTable.get(sha1);
    if (!hit) return null;
    return this.partOwners[hit.recordId]?.game ?? null;
  }

  byCrc32(crc32: string, size?: number): Game | null {
    const hit = this.crcTable.getByCrc32(crc32);
    if (!hit) return null;
    // A CRC32 with no size is evidence, not identity, and this route claims
    // identity. With a size, the record must agree: an unknown size on the DAT
    // side cannot corroborate anything either.
    if (size === undefined) return null;
    if (hit.size === null || hit.size !== size) return null;
    return this.partOwners[hit.recordId]?.game ?? null;
  }
}

/**
 * Four games over two platforms, including one two-disc set.
 *
 * The multi-disc set is not decoration: it is the shape that needs a playlist,
 * and a fixture without one cannot exercise the code path that builds it.
 */
export const FIXTURE_GAMES: Game[] = [
  {
    id: 1,
    platformSlug: "gb",
    title: "Tetris (World)",
    fsName: "Tetris (World).gb",
    region: "World",
    revision: "",
    description: "The pack-in that sold the handheld.",
    developer: "Nintendo R&D1",
    publisher: "Nintendo",
    genres: ["Puzzle"],
    players: "1-2",
    rating: 8.7,
    year: 1989,
    parts: [
      {
        romName: "Tetris (World) (Rev 1).gb",
        size: 32768,
        crc32: "d1e0f5c1",
        md5: "000000000000deadbeef000000000000",
        sha1: "1111111111111111111111111111111111111111",
      },
    ],
  },
  {
    id: 2,
    platformSlug: "gb",
    title: "Super Mario Land (World)",
    fsName: "Super Mario Land (World).gb",
    region: "World",
    revision: "",
    developer: "Nintendo R&D1",
    publisher: "Nintendo",
    genres: ["Platform"],
    rating: 8.1,
    year: 1989,
    parts: [
      {
        romName: "Super Mario Land (World).gb",
        size: 65536,
        crc32: "1239a386",
        md5: "111111111111cafebabe111111111111",
        sha1: "2222222222222222222222222222222222222222",
      },
    ],
  },
  {
    id: 3,
    platformSlug: "snes",
    title: "Chrono Trigger (USA)",
    fsName: "Chrono Trigger (USA).sfc",
    region: "USA",
    revision: "",
    developer: "Square",
    publisher: "Square",
    genres: ["Role-Playing"],
    rating: 9.4,
    year: 1995,
    parts: [
      {
        romName: "Chrono Trigger (USA).sfc",
        size: 4194304,
        crc32: "2d206bf7",
        md5: "22222222222211111111111122222222",
        sha1: "3333333333333333333333333333333333333333",
      },
    ],
  },
  {
    id: 4,
    platformSlug: "psx",
    title: "Final Fantasy VII (USA)",
    fsName: "Final Fantasy VII (USA).m3u",
    region: "USA",
    revision: "",
    developer: "Square",
    publisher: "Sony Computer Entertainment",
    genres: ["Role-Playing"],
    rating: 9.2,
    year: 1997,
    parts: [
      {
        romName: "Final Fantasy VII (USA) (Disc 1).bin",
        size: 734003200,
        crc32: "aaaaaaaa",
        md5: "33333333333322222222222233333333",
        sha1: "4444444444444444444444444444444444444444",
        disc: 1,
      },
      {
        romName: "Final Fantasy VII (USA) (Disc 2).bin",
        size: 734003200,
        crc32: "bbbbbbbb",
        md5: "44444444444433333333333344444444",
        sha1: "5555555555555555555555555555555555555555",
        disc: 2,
      },
      {
        romName: "Final Fantasy VII (USA) (Disc 3).bin",
        size: 734003200,
        crc32: "cccccccc",
        md5: "55555555555544444444444455555555",
        sha1: "6666666666666666666666666666666666666666",
        disc: 3,
      },
    ],
  },
];
