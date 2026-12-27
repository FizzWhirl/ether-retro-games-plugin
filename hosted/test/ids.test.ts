// Item ids: the one thing a client remembers, so two games must never share one.
//
// This file exists because a real install did. `/api/roms` listed 1,739 Game Boy games and 1,727
// distinct ids, and all 12 collisions were sequels:
//
//   330  Donkey Kong Land (Japan)              base 376492425  -> 376492425
//   331  Donkey Kong Land (Australia, …)       base 376492425  -> 119484653  (suffixed)
//   332  Donkey Kong Land 2 (Europe, USA)      base 119484653  -> 119484653  (collides)
//
// `assignIds` tracked the bases it had seen but not the ids it had issued, so the suffixed id of
// one title could be exactly the base id of another. What follows is that sequence, plus the
// properties that have to hold for every platform: the ids are unique, they do not depend on the
// order the games arrive in, and adding a release moves no other game's id.
//
// The order property is the second live failure: ids once hashed the title without its region,
// so `Captain Quazar (USA)` and `Captain Quazar (Japan)` shared a base and whichever the DAT listed
// first took it. Repinning 3DO from MAME to Hasheous changed the order, and the two traded ids.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { assignIds, gameDigest, stableId, type IdSubject } from "../src/sources/ids.ts";

/** Subjects with a digest made from the title, as though each game had one distinct file. */
function subjects(titles: string[]): IdSubject[] {
  return titles.map((title, index) => ({ title, digest: `${index}:${title}` }));
}

/** The id each title received, keyed by title and digest so lists in any order compare. */
function byGame(slug: string, games: IdSubject[], reserved?: Set<number>): Map<string, number> {
  const ids = assignIds(slug, games, reserved);
  return new Map(games.map((game, index) => [`${game.title}|${game.digest}`, ids[index]!]));
}

describe("assignIds", () => {
  it("gives two regional releases of one title different ids", () => {
    const ids = assignIds("gb", subjects([
      "Donkey Kong Land (Japan)",
      "Donkey Kong Land (Australia, Europe, USA)",
    ]));
    assert.equal(new Set(ids).size, 2, `${ids.join(",")} should be distinct`);
  });

  it("keeps the sequel's own id when an earlier suffix lands on it", () => {
    // The exact three-title sequence from the real install. The middle title's *suffix* hashes to
    // the third title's *base*, which is the collision this fix is for.
    const titles = [
      "Donkey Kong Land (Japan)",
      "Donkey Kong Land (Australia, Europe, USA)",
      "Donkey Kong Land 2 (Europe, USA)",
    ];
    const ids = assignIds("gb", subjects(titles));
    assert.equal(new Set(ids).size, 3, ids.join(","));
    // The third title is the first to claim its base, so it keeps it.
    assert.equal(ids[2], stableId("gb", titles[2]!));
  });

  it("does not shift an id because of where a collision happened to land", () => {
    // Determinism is the property a re-ingest depends on: same list in, same ids out.
    const titles = [
      "Donkey Kong Land (Japan)",
      "Donkey Kong Land (Australia, Europe, USA)",
      "Donkey Kong Land 2 (Europe, USA)",
      "Donkey Kong Land III (Europe, USA)",
    ];
    assert.deepEqual(assignIds("gb", subjects(titles)), assignIds("gb", subjects(titles)));
  });

  it("produces unique ids for a whole platform's worth of titles", () => {
    // The case that would have caught it with no knowledge of which titles collide: a large
    // synthetic list, checked as a set. 31 bits over a few thousand titles is a handful of
    // birthday collisions, and every one of them must be resolved.
    const titles = Array.from({ length: 5000 }, (_, index) => `Game ${index} (USA)`);
    // Two of each, so the suffix path runs a thousand times.
    // Same titles, different files: alternate dumps, which must be told apart by their content.
    const doubled = [...subjects(titles), ...titles.map((title) => ({ title, digest: `alt:${title}` }))];
    const ids = assignIds("gb", doubled);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("never returns a non-positive id", () => {
    // RomM treats the id as a positive integer in a path segment; a 0 or negative would parse as
    // "not an id" on some clients.
    for (const id of assignIds("gb", subjects(["Tetris (World)", "Tetris (Japan)", "Tetris 2 (USA)"]))) {
      assert.ok(id > 0, String(id));
    }
  });
});

describe("ids are the game's own", () => {
  const quazar = [
    { title: "Captain Quazar (USA)", digest: gameDigest([{ sha1: "a".repeat(40), crc32: "", size: 1 }]) },
    { title: "Captain Quazar (Japan)", digest: gameDigest([{ sha1: "b".repeat(40), crc32: "", size: 1 }]) },
  ];

  it("gives each regional release the hash of its own full title", () => {
    const ids = assignIds("3do", quazar);
    assert.equal(ids[0], stableId("3do", "Captain Quazar (USA)"));
    assert.equal(ids[1], stableId("3do", "Captain Quazar (Japan)"));
    assert.notEqual(ids[0], ids[1]);
  });

  it("keeps two regional releases' ids whatever order they are imported in", () => {
    assert.deepEqual(byGame("3do", quazar), byGame("3do", [...quazar].reverse()));
  });

  it("settles a shared title by content, not by order", () => {
    // Two dumps of one title hash to one base. Which keeps it must not depend on arrival order.
    const dumps = [
      { title: "Alpha (USA)", digest: gameDigest([{ sha1: "f".repeat(40), crc32: "", size: 1 }]) },
      { title: "Alpha (USA)", digest: gameDigest([{ sha1: "1".repeat(40), crc32: "", size: 1 }]) },
    ];
    const forward = byGame("gb", dumps);
    assert.deepEqual(forward, byGame("gb", [...dumps].reverse()));
    assert.equal(new Set(forward.values()).size, 2);
    assert.equal(forward.get(`Alpha (USA)|${"1".repeat(40)}`), stableId("gb", "Alpha (USA)"), "lower digest keeps the base");
  });

  it("gives a large platform the same ids in any order", () => {
    const games = Array.from({ length: 3000 }, (_, index) => ({
      title: `Game ${index % 1000} (${["USA", "Europe", "Japan"][index % 3]})`,
      digest: String(index),
    }));
    const shuffled = [...games].sort((a, b) => scramble(a.digest) - scramble(b.digest));
    assert.deepEqual(byGame("gb", games), byGame("gb", shuffled));
  });

  it("changes no existing id when a re-import adds a release", () => {
    const before = byGame("3do", quazar);
    const added = [...quazar, { title: "Captain Quazar (Europe)", digest: "c".repeat(40) }];
    const after = byGame("3do", added);
    for (const [game, id] of before) assert.equal(after.get(game), id, game);
    assert.equal(new Set(after.values()).size, 3);
  });

  it("does not move an id because a source punctuates the title differently", () => {
    assert.equal(stableId("gb", "Alien-3 (USA)"), stableId("gb", "Alien 3 (USA)"));
    assert.notEqual(stableId("gb", "Alien 3 (USA)"), stableId("gb", "Alien 3 (USA) (Rev 1)"));
  });
});

/** A cheap order-scrambling key. */
function scramble(text: string): number {
  return stableId("shuffle", text);
}

describe("ids across platforms", () => {
  it("does not issue an id another platform already holds", () => {
    // RomM ids are looked up globally (`IndexStore.locate`), but a hash is only made unique within
    // one platform. An id already held elsewhere must count as taken, or the second game is
    // unreachable by id and its download serves the first game's bytes.
    const title = "Tetris (World)";
    const held = stableId("gb", title);
    const [id] = assignIds("gb", subjects([title]), new Set([held]));
    assert.notEqual(id, held);
    assert.deepEqual(assignIds("gb", subjects([title]), new Set([held])), [id], "still deterministic");
  });

  it("leaves every id that does not collide exactly where it was", () => {
    const titles = ["Alpha (USA)", "Beta (USA)", "Gamma (USA)"];
    const before = assignIds("gb", subjects(titles));
    const after = assignIds("gb", subjects(titles), new Set([before[1]!]));
    assert.equal(after[0], before[0]);
    assert.notEqual(after[1], before[1]);
    assert.equal(after[2], before[2]);
  });
});

