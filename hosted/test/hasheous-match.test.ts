// Which Hasheous members a game takes its ids from (`scripts/hasheous-match.ts`): the ones that hold the
// game itself, not a track other discs hold too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { idsByGame, type IdMember } from "../scripts/hasheous-match.ts";
import type { StoredGame } from "../src/sources/store.ts";

const sha = (name: string): string => Buffer.from(name.padEnd(20, "_").slice(0, 20)).toString("hex");

let nextId = 1;
/** A game of the files named, each with its size. */
function game(title: string, files: Record<string, number>, kind?: StoredGame["kind"]): StoredGame {
  const parts = Object.entries(files).map(([name, size]) => ({ rom: name, size, sha1: sha(name), crc32: "", region: "", revision: "" }));
  return { id: nextId++, title, parts, ...(kind === undefined ? {} : { kind }) } as StoredGame;
}

function member(name: string, ids: Record<string, string>, files: string[]): IdMember {
  return { name, ids, sha1s: new Set(files.map(sha)) };
}

/** Each game's ids by its title. */
function matched(games: StoredGame[], members: IdMember[]): Record<string, Record<string, string> | undefined> {
  const ids = idsByGame(games, members);
  return Object.fromEntries(games.map((each) => [each.title, ids.get(each.id)]));
}

describe("the Hasheous members a game takes its ids from", () => {
  it("gives discs that share a track their own ids", () => {
    const games = [
      game("Blue Runner 2 (USA)", { "blue2 data": 900, shared: 2 }),
      game("Blue Runner (USA)", { "blue data": 900, shared: 2 }),
      game("Lake Fishing (USA)", { "lake data": 900, shared: 2 }),
      game("Unknown Disc (USA)", { "unknown data": 900, shared: 2 }),
    ];
    const members = [
      member("Blue Runner 2", { IGDB: "2" }, ["blue2 data", "shared"]),
      member("Blue Runner", { IGDB: "1" }, ["blue data", "shared"]),
      member("Lake Fishing", { IGDB: "3" }, ["lake data", "shared"]),
    ];
    assert.deepEqual(matched(games, members), {
      "Blue Runner 2 (USA)": { IGDB: "2" },
      "Blue Runner (USA)": { IGDB: "1" },
      "Lake Fishing (USA)": { IGDB: "3" },
      "Unknown Disc (USA)": undefined,
    });
  });

  it("does not take the ids of a member many games were joined in, but for the game it names", () => {
    const names = ["Alpine Ski", "Brick Wall", "Castle Keep", "Desert Run", "Eagle Nest", "Forest Walk"];
    const games = names.map((name) => game(`${name} (Europe)`, { [name]: 900 }));
    const ids = matched(games, [member("Castle Keep", { IGDB: "9" }, names)]);
    assert.deepEqual(ids["Castle Keep (Europe)"], { IGDB: "9" });
    assert.equal(ids["Alpine Ski (Europe)"], undefined);
    assert.equal(ids["Forest Walk (Europe)"], undefined);
  });

  it("gives a game's other regional name the ids of the member that holds both", () => {
    const games = [game("Haunted Manor (USA)", { usa: 900 }), game("Yakata no Kaiki (Japan)", { japan: 900 })];
    assert.deepEqual(matched(games, [member("Haunted Manor", { IGDB: "4" }, ["usa", "japan"])]), {
      "Haunted Manor (USA)": { IGDB: "4" },
      "Yakata no Kaiki (Japan)": { IGDB: "4" },
    });
  });

  it("does not count a game's hacks as other titles its member holds", () => {
    const hacks = ["Avocado", "Bicycle", "Cardigan", "Dungaree", "Envelope"].map((name) => game(name, { [name]: 900 }, "hack"));
    const games = [game("Night Patrol (USA)", { patrol: 900 }), game("Yakei Keibi (Japan)", { keibi: 900 }), ...hacks];
    const members = [member("Night Patrol", { IGDB: "5" }, ["patrol", "keibi", ...hacks.map((hack) => hack.title)])];
    assert.deepEqual(matched(games, members)["Yakei Keibi (Japan)"], { IGDB: "5" });
  });

  it("takes the member that names the game first, and fills what it lacks from another holding the same file", () => {
    const games = [game("Star Courier (USA)", { courier: 900 })];
    const members = [
      member("Courier of the Stars", { IGDB: "70", RetroAchievements: "71" }, ["courier"]),
      member("Star Courier", { IGDB: "60" }, ["courier"]),
    ];
    assert.deepEqual(matched(games, members), { "Star Courier (USA)": { IGDB: "60", RetroAchievements: "71" } });
  });

  it("does not take a one-word title for the start of a longer one", () => {
    const names = ["Dolphin Bay", "Apple Pie", "Balloon", "Candle", "Echo Park", "Falcon"];
    const games = names.map((name) => game(`${name} (USA)`, { [name]: 900 }));
    assert.equal(matched(games, [member("D", { IGDB: "8" }, names)])["Dolphin Bay (USA)"], undefined);
  });
});
