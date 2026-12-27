// The metadata services as Ether's enrichment integrations (ADR-0079): a switch turned off means the
// service is not fetched and nothing it supplied is shown, and each card's status is written where
// Ether reads it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { ART_SOURCE } from "../src/sources/artwork.ts";
import { withMetadata } from "./covers.ts";
import { ALL_SERVICES, decoration, enabledKey, servicesOf } from "../src/sources/integrations.ts";
import { Publisher } from "../src/intake/publish.ts";
import { KIND_KEY } from "../src/library.ts";
import type { IndexStore, PlatformMeta, StoredGame } from "../src/sources/store.ts";

const off = (key: string): Record<string, unknown> => ({ [enabledKey(key)]: false });

describe("the switches", () => {
  it("are on unless Ether answers false", () => {
    assert.deepEqual(servicesOf({}), ALL_SERVICES);
    assert.deepEqual(servicesOf({ [enabledKey("launchbox")]: true }), ALL_SERVICES);
    assert.deepEqual(servicesOf({ ...off("launchbox"), ...off("libretro-art") }), { launchbox: false, art: false, igdb: true, retroachievements: true });
  });

  it("leave the fingerprint of an install that never touches them as it was", () => {
    assert.equal(decoration(ALL_SERVICES), ART_SOURCE);
    assert.notEqual(decoration({ ...ALL_SERVICES, art: false }), ART_SOURCE);
    // LaunchBox's text ships in the catalogue and items carry none of its images (ADR-0081).
    assert.equal(decoration({ ...ALL_SERVICES, launchbox: false }), ART_SOURCE);
  });
});

const META: PlatformMeta = {
  blob: undefined as never,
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

function stored(id: number, title: string, crc32: string): StoredGame {
  return { id, title, parts: [{ rom: `${title}.bin`, size: 1024, sha1: "a".repeat(39) + id, crc32, region: "USA", revision: "" }] };
}

function fakeStore(games: StoredGame[], meta: PlatformMeta = META): IndexStore {
  return {
    writeSearch: async () => undefined,
    platform: async () => meta,
    games: async (_slug: string, offset: number, limit: number) => games.slice(offset, offset + limit),
    platforms: async () => [META],
  } as unknown as IndexStore;
}

describe("publishing with a service turned off", () => {
  // Alpha has a cover and OpenVGDB's year and genre, from the catalogue; Beta has neither, so no switch changes it.
  const games = [stored(1, "Alpha", "11111111"), stored(2, "Beta", "22222222")];

  async function host(): Promise<MemoryHost> {
    return new MemoryHost();
  }

  function upserts(made: MemoryHost): string[] {
    const ids: string[] = [];
    const upsert = made.kinds!.upsert.bind(made.kinds);
    made.kinds!.upsert = (kind, items) => {
      ids.push(...items.map((item) => item.id));
      return upsert(kind, items);
    };
    return ids;
  }

  it("takes the covers off the items that had them, and only those, and keeps the catalogue's year and genre", async () => {
    const made = await host();
    const meta = await withMetadata(made, META, { 1: { art: "Alpha.png", openvgdb: { year: 1991, genres: ["Platform"] } } });
    const publisher = new Publisher(made, fakeStore(games, meta));
    await publisher.publish("gb");
    const before = made.storedItems(KIND_KEY).find((item) => item.id === "game.gb.1");
    assert.ok(before?.art, "a cover while box art is on");
    assert.equal(before?.year, 1991);

    made.settings.get = () => ({ ...off("libretro-art"), ...off("openvgdb") });
    const written = upserts(made);
    const result = await publisher.publish("gb");
    assert.equal(result.unchanged, false, "the switches moved, so the platform is published again");
    assert.deepEqual(written, ["game.gb.1"], "Beta had no cover");
    const after = made.storedItems(KIND_KEY).find((item) => item.id === "game.gb.1");
    assert.equal(after?.art, undefined);
    // OpenVGDB has no card any more (ADR-0081): a stale switch left in the settings changes nothing.
    assert.equal(after?.year, 1991);
    assert.deepEqual(after?.fields?.genre, ["Platform"]);
    assert.equal((await publisher.publish("gb")).unchanged, true, "and then it settles");

    made.settings.get = () => ({});
    await publisher.publish("gb");
    const back = made.storedItems(KIND_KEY).find((item) => item.id === "game.gb.1");
    assert.ok(back?.art, "turned on again, the cover is back from what was kept");
    assert.equal(back?.year, 1991);
  });
});

describe("the cards", () => {
  it("exist only for the services an install contacts: Libretro's and LaunchBox's images, and IGDB and RetroAchievements for opened games", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")) as {
      ether: { contributes: { integrations: Array<{ key: string }> } };
    };
    assert.deepEqual(manifest.ether.contributes.integrations.map((entry) => entry.key).sort(), ["igdb", "launchbox", "libretro-art", "retroachievements"]);
  });
});
