// Building the items Ether's console reads.
//
// The properties worth pinning are the ones Ether validates or that make a rebuild
// behave: ids stable across ingests, a container before its children, only declared
// field keys, and a batch split by serialised size rather than count.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ITEM_FIELDS,
  MAX_UPSERT_ITEMS,
  batches,
  gameItem,
  gameItemId,
  platformItems,
  itemMetadata,
  unshadowedIgdb,
} from "../src/intake/items.ts";
import { GAME_LEVEL } from "../src/library.ts";
import type { PlatformMeta, StoredGame } from "../src/sources/store.ts";

const META: PlatformMeta = {
  blob: undefined as never, // a fake store's record: no blob is read
  slug: "gb",
  label: "Game Boy",
  games: 2,
  records: 2,
  shaShards: 1,
  crcShards: 1,
  gameShards: 1,
  idBuckets: [0],
  source: { url: "https://example.test/gb.xml", authority: "mame", license: "BSD-3-Clause", header: "MAME" },
  builtAt: "2026-11-15T00:00:00Z",
  rejected: 0,
};

function game(id: number, title: string, parts: Array<{ region?: string; size?: number }>): StoredGame {
  return {
    id,
    title,
    parts: parts.map((part, index) => ({
      rom: `${title.toLowerCase().replace(/\W+/g, "_")}_${index}.bin`,
      size: part.size ?? 1024,
      sha1: "a".repeat(39) + String(index),
      crc32: "11111111",
      region: part.region ?? "",
      revision: "",
    })),
  };
}

describe("ids", () => {
  it("are stable for the same platform and record", () => {
    const one = gameItemId("gb", game(7, "Tetris", [{}]));
    const two = gameItemId("gb", game(7, "Tetris", [{}]));
    assert.equal(one, two, "a rebuild must not look like delete plus insert");
  });

  it("differ between platforms, so two catalogues cannot collide", () => {
    assert.notEqual(gameItemId("gb", game(7, "Tetris", [{}])), gameItemId("gbc", game(7, "Tetris", [{}])));
  });
});

describe("the shape of a published platform", () => {
  it("is games only, with no container above them", () => {
    // The kind declares a single playable level, so the library's front page lists games and the
    // platform is a field. It used to be a container level, which made the front page a list of
    // consoles with every game one click down.
    const items = platformItems(META, [game(1, "A", [{}]), game(2, "B", [{}])]);
    assert.equal(items.length, 2, "no container item");
    for (const item of items) {
      assert.equal(item.level, GAME_LEVEL, `${item.id} is not at the playable level`);
      assert.equal(item.parentId, undefined, `${item.id} has a parent in a flat kind`);
    }
  });

  it("carries the platform as a field, which is what a facet reads", () => {
    const [item] = platformItems(META, [game(1, "A", [{}])]);
    assert.equal(item?.fields?.platformSlug, "gb");
  });
});

describe("a game item", () => {
  const stored = game(3, "Tetris (World)", [{ region: "World", size: 65536 }]);

  it("carries the declared fields, and no parent", () => {
    const item = gameItem("gb", stored, 3);
    assert.equal(item.level, GAME_LEVEL);
    assert.equal(item.parentId, undefined);
    assert.equal(item.index, 3);
    // `platform` is the readable name and `format` the extension, both added so the console can
    // filter by something a person can read. The slug stays for exact matching.
    assert.deepEqual(item.fields, {
      platform: "Game Boy",
      platformSlug: "gb",
      region: "World",
      // The fixture's part is `game.bin`; the format is the file's extension, not the console's.
      format: "bin",
      size: 65536,
    });
  });

  it("declares no field the manifest does not", () => {
    // An undeclared key is a validation error in Ether, and the six the manifest
    // declares are the whole vocabulary available to facets.
    const declared = new Set([
      "platform",
      "platformSlug",
      "region",
      "format",
      "language",
      "genre",
      "size",
    ]);
    for (const key of Object.keys(gameItem("gb", stored, 0).fields ?? {})) {
      assert.ok(declared.has(key), `undeclared field ${key}`);
    }
  });

  it("names every key it can emit, in fields or on the envelope", () => {    // `ITEM_SHAPE` is the fingerprint a publish compares, so a key missing from it is a key that
    // reaches no existing install: the record looks current and the new facet stays empty. Built
    // from every shape the mapper branches on here, so adding something to `gameItem` without
    // adding it to the constant fails this instead of failing silently.
    const shapes = [
      gameItem("gb", stored, 0),
      // Every field a metadata source can add, so the declared set has to name them or the
      // fingerprint matches and the facets reach no existing install.
      gameItem("gb", stored, 0, { year: 1991, released: 662688000, rating: 8, genres: ["Platform"], languages: ["en"], developer: "Nintendo", publisher: "Nintendo", players: 2, series: ["Tetris"], modes: ["Single player"], themes: ["Puzzle"], perspectives: ["Side view"], contentRating: "G", achievements: 30 }),
      gameItem("gb", game(5, "Sparse", [{ region: "" }]), 0),
      // A name with no extension: `format` is left out rather than guessed.
      gameItem("gb", { ...game(6, "NoExt", [{ region: "" }]), parts: [{ rom: "noext", size: 1, sha1: "c".repeat(40), crc32: "33333333", region: "", revision: "" }] }, 0),
      // **A cover is the one contributor that lives on the envelope.** It has to be in the
      // fingerprint for the same reason as a field: ids, `builtAt` and the selection are all
      // unchanged when artwork becomes resolvable, so an install published before art was wired
      // would keep its coverless items for ever.
      gameItem("gb", stored, 0, {}, "https://raw.githubusercontent.com/libretro-thumbnails/Nintendo_-_Game_Boy/HEAD/Named_Boxarts/Tetris%20%28World%29.png"),
      // A description is the other envelope contributor, for the same reason: the catalogue had no
      // text and the console showed none, so a republish is what makes existing installs describe
      // themselves once the LaunchBox step has run.
      gameItem("gb", stored, 0, {}, undefined, "A puzzle game about falling blocks."),
      // A multi-file set is published as its stored ZIP, which changes the hints every install
      // resolves from, so a set published before the layout must be republished.
      gameItem("gb", game(7, "Set (Disc 1)", [{ region: "USA", size: 2 }, { region: "USA", size: 3 }]), 0),
    ];
    const seen = new Set<string>();
    for (const item of shapes) {
      for (const key of Object.keys(item.fields ?? {})) seen.add(key);
      if (item.art !== undefined) seen.add("art");
      if (item.summary !== undefined) seen.add("summary");
      // `playable` is on the envelope, not in `fields`: it is Ether's own item flag rather than
      // one of our facets. It belongs in the fingerprint for the usual reason — an install
      // published before it was sent would keep unplayable items for ever.
      if (item.playable !== undefined) seen.add("playable");
      if ((item.hints as { zipName?: string } | undefined)?.zipName !== undefined) seen.add("zip");
    }
    assert.deepEqual([...seen].sort(), ITEM_FIELDS.split(","));
  });

  it("takes the region most of its parts agree on", () => {
    const mixed = game(4, "Beta", [{ region: "Europe" }, { region: "Europe" }, { region: "USA" }]);
    assert.equal(gameItem("gb", mixed, 0).fields?.region, "Europe");
  });

  it("omits the region rather than inventing one", () => {
    const unknown = game(5, "Gamma", [{}]);
    assert.equal(gameItem("gb", unknown, 0).fields?.region, undefined);
  });

  it("treats a published 'Unknown' as no region at all", () => {
    // Measured live: Hasheous answers `Country: Unknown` for records nobody has attributed, and
    // passing it through produced a Region facet reading "unknown" with 88 games behind it. That
    // is not a filter an operator can act on, and it reads like a bug in the library rather than a
    // gap in the source.
    for (const text of ["Unknown", "unknown", " UNKNOWN "]) {
      const item = gameItem("gb", game(7, "Delta", [{ region: text }]), 0);
      assert.equal(item.fields?.region, undefined, `${JSON.stringify(text)} became a facet value`);
    }
  });

  it("keeps a real region even when the same game also says Unknown", () => {
    const mixed = game(8, "Epsilon", [{ region: "Unknown" }, { region: "Japan" }]);
    assert.equal(gameItem("gb", mixed, 0).fields?.region, "Japan");
  });

  it("carries a single file's part as hints, because that is what the resolver needs", () => {
    const one = game(6, "Beta", [{ region: "Europe", size: 2 }]);
    const item = gameItem("gb", one, 0);
    const hints = item.hints as { platformSlug: string; parts: Array<{ rom: string; size: number }>; zipName?: string };
    assert.equal(hints.platformSlug, "gb");
    assert.equal(hints.parts.length, 1);
    assert.equal(hints.parts[0]?.size, 2);
    assert.equal(hints.zipName, undefined);
  });

  it("publishes a multi-file set as its stored ZIP: a header before each file, then the tail", () => {
    const multi = game(6, "Beta (Disc 1)", [{ region: "Europe", size: 2 }, { region: "Europe", size: 3 }]);
    const item = gameItem("gb", multi, 0);
    const hints = item.hints as { parts: Array<{ rom?: string; size: number; zip?: number }>; zipName?: string };
    assert.equal(hints.zipName, multi.title, "the playlist is named after the set");
    assert.deepEqual(
      hints.parts.map((part) => (part.zip !== undefined ? `zip${part.zip}` : "file")),
      ["zip0", "file", "zip1", "file", "zip2"],
    );
    assert.equal(hints.parts[1]?.size, 2);
    assert.equal(item.fields?.size, 5, "the field is the total across the files, not the archive");
  });

  it("keeps a set's files alone when one has no checksum to put in a header", () => {
    const multi = game(6, "Beta", [{ region: "Europe", size: 2 }, { region: "Europe", size: 3 }]);
    multi.parts[1]!.crc32 = "";
    const hints = gameItem("gb", multi, 0).hints as { parts: unknown[]; zipName?: string };
    assert.equal(hints.parts.length, 2);
    assert.equal(hints.zipName, undefined);
  });

  it("declares itself playable, because Ether needs both halves of that pair", () => {
    // **A previous version of this test asserted the opposite and was wrong.** It said "the
    // resolver decides that", and the resolver does decide whether bytes can be *found* — but
    // `KindResolver.OpenKind` (`internal/plugins/adapters/kindresolver.go`) gates the byte path on
    // `lv.Playable && item.Playable`: the manifest level's flag AND the item's. An item without
    // it is treated as a container, Ether looks for playable children, finds none, and answers
    // "no playable source".
    //
    // Measured on a live install: all 42,621 items had `plugin_items.playable = 0`, every content
    // request 404'd at the media route, no resolve was ever attempted, and the browser UI looked
    // completely correct throughout. Nothing drove the byte path in the suite, so the assertion
    // above it never had a chance to be wrong out loud.
    assert.equal((gameItem("gb", stored, 0) as { playable?: boolean }).playable, true);
  });
});

describe("the external ids Ether will accept", () => {
  /**
   * Ether's rule, copied from `internal/plugins/host_kinds.go`:
   * `^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$` — spec §2.2, no `:` and no `/`.
   *
   * This is a validator, not an assertion about our format, because the format is not the
   * contract. A colon was, and on a real install every platform's publish was refused with
   * `id must start with a letter or digit and use letters, digits, dot, dash, underscore or
   * tilde` while 21 platforms sat ingested and the library stayed empty.
   */
  const ETHER_ID = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;

  it("builds a game id the host accepts for every slug shape", () => {
    // Two levels meant two id formats. One level means every id is a game id, and the slugs are
    // still the awkward part: dashes, digits and a name that contains the word "slug".
    for (const slug of ["gb", "snes", "atari2600", "ps-vita", "ngc"]) {
      const id = gameItemId(slug, game(1, "Tetris", [{}]));
      assert.match(id, ETHER_ID, `${id} would be refused`);
    }
  });

  it("builds a game id the host accepts", () => {
    const item = gameItemId("gb", game(1752639789, "Tetris (World, rev 1)", [{}]));
    assert.match(item, ETHER_ID, `${item} would be refused`);
  });

  it("keeps two platforms' ids distinct", () => {
    assert.notEqual(
      gameItemId("gb", game(1, "Tetris", [{}])),
      gameItemId("gbc", game(1, "Tetris", [{}])),
    );
  });
});

describe("batching", () => {
  it("splits by serialised size, not by count", () => {
    const items = platformItems(META, Array.from({ length: 50 }, (_, i) => game(i, `Game ${i}`, [{}])));
    const parts = batches(items, 2048);
    assert.ok(parts.length > 1, "a small bound must split");
    assert.equal(parts.flat().length, items.length, "nothing is dropped");
  });

  it("keeps a single oversized item in a batch of its own instead of looping", () => {
    // There is no container now, so the interesting case is one item larger than the whole byte
    // budget: it must still be emitted exactly once rather than making the loop spin.
    const items = platformItems(META, [game(1, "Huge", [{}])]);
    const parts = batches(items, 1);
    assert.equal(parts.length, 1);
    assert.equal(parts.flat().length, 1);
  });

  it("never exceeds the host's per-call item cap", () => {
    // Ether refuses a batch over `MaxKindUpsertItems` (1000) with
    // `plugins: kind upsert batch larger than 1000 items`, and the failure is the whole platform:
    // measured on a real install, every platform's publish failed that way and the library stayed
    // empty while the ingest succeeded. The byte bound alone did not catch it — a catalogue of
    // short titles fits thousands of items inside 512 KiB.
    const items = platformItems(
      META,
      Array.from({ length: 2500 }, (_, i) => game(i, `G${i}`, [{}])),
    );
    // A generous byte bound, so only the count limit can split.
    const parts = batches(items, 64 * 1024 * 1024);
    assert.ok(parts.length >= 3, `expected 3+ batches, got ${parts.length}`);
    for (const part of parts) {
      assert.ok(part.length <= MAX_UPSERT_ITEMS, `a batch carried ${part.length} items`);
    }
    assert.equal(parts.flat().length, items.length, "nothing is dropped");
  });

  it("preserves order across batches, so a container still precedes its children", () => {
    const items = platformItems(META, [game(1, "A", [{}]), game(2, "B", [{}])]);
    const flat = batches(items, 512).flat();
    assert.deepEqual(flat.map((item) => item.id), items.map((item) => item.id));
  });
});

describe("a game's metadata from every source", () => {
  it("takes each value from the first source that has it", async () => {
    const { itemMetadata } = await import("../src/intake/items.ts");
    assert.deepEqual(itemMetadata({ openvgdb: { year: 1990, genres: ["Puzzle"] }, launchbox: { releaseYear: 1991, genres: ["Action"] } }).year, 1990);
    const lb = itemMetadata({ launchbox: { releaseDate: "1987-06-01", genres: ["Shooter"], developer: "Konami", publisher: "Ultra", players: 2, cooperative: true, rating: 4.25, esrb: "E10+ - Everyone 10+" }, franchises: ["Gradius"] });
    assert.equal(lb.year, 1987);
    assert.equal(lb.released, Date.UTC(1987, 5, 1) / 1000);
    assert.deepEqual(lb.genres, ["Shooter"]);
    assert.equal(lb.rating, 8.5);
    assert.equal(lb.developer, "Konami");
    assert.equal(lb.players, 2);
    assert.deepEqual(lb.modes, ["Single player", "Multiplayer", "Co-operative"]);
    assert.deepEqual(lb.series, ["Gradius"]);
    assert.equal(lb.contentRating, "PG");
    const igdb = itemMetadata({ igdb: { gameModes: ["Single player"], themes: ["Horror"], ageRatings: ["18", "M"], releaseDate: Date.UTC(2001, 0, 31) / 1000, rating: 81.4, developers: ["Konami"] } });
    assert.equal(igdb.year, 2001);
    assert.equal(igdb.rating, 8.1);
    assert.equal(igdb.contentRating, "R", "IGDB's ESRB entry, past a PEGI number");
    assert.deepEqual(igdb.themes, ["Horror"]);
    assert.equal(itemMetadata({ retroachievements: { achievements: 42 } }).achievements, 42);
    assert.equal(itemMetadata({ retroachievements: { achievements: 0 } }).achievements, undefined);
    assert.deepEqual(itemMetadata(undefined), {});
  });
});

describe("IGDB's record as the build keeps it", () => {
  const igdb = { summary: "IGDB text", genres: ["Racing"], developers: ["Dev"], publishers: ["Pub"], rating: 77, releaseDate: 631152000, perspectives: ["Side view"] };

  it("drops only what LaunchBox already answers", () => {
    const kept = unshadowedIgdb(igdb, { launchbox: { summary: "LaunchBox text", genres: ["Action"], developer: "LB Dev", rating: 4, releaseDate: "1990-01-01" } });
    assert.deepEqual(kept, { publishers: ["Pub"], perspectives: ["Side view"] });
  });

  it("keeps IGDB's values where LaunchBox has none, or only a year, and behind OpenVGDB's genres", () => {
    assert.deepEqual(unshadowedIgdb(igdb, { openvgdb: { genres: ["Sports"] }, launchbox: { summary: " ", releaseDate: "1990", rating: 0 } }), igdb);
    assert.deepEqual(unshadowedIgdb(igdb, undefined), igdb);
  });

  it("leaves the items the same as from the whole record", () => {
    const found = { launchbox: { summary: "LaunchBox text", developer: "LB Dev", releaseDate: "1990-01-01" }, igdb };
    assert.deepEqual(itemMetadata({ ...found, igdb: unshadowedIgdb(igdb, found) }), itemMetadata(found));
  });
});

