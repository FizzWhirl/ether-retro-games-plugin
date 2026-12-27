// RomM's collections API as Argosy uses it: favourites, user collections, and smart lists.
//
// Argosy decodes these with Moshi codegen (`RomMModels.kt`, v3.0.0-beta.10). Codegen throws on a
// missing key for a non-null field without a default, and on an explicit `null` for any non-null
// field, defaults or not — and one bad entry fails the whole list. So the decode check below is a
// table of the model's fields, and every answer is held to it.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure } from "../src/plugin.ts";
import { VIEWER, dispatch } from "./signed-in.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { MAX_ROM_IDS } from "../src/intake/user-collections.ts";
import {
  SMART_KEY,
  TOP_PER_PLATFORM,
  buildSmartPiece,
  mergeTop,
  readSmartLists,
  smartProgressKey,
  smartStale,
} from "../src/intake/smart-collections.ts";
import type { LaunchBoxGame } from "../src/sources/launchbox.ts";
import { clearOpenedMetadata, metadataFileText, type MetadataBlob } from "../src/sources/catalogue-metadata.ts";
import { BlobStore } from "../src/sources/blob.ts";
import type { PlatformMeta } from "../src/sources/store.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { clearPublishedMemo, publishKey, publishRevKey } from "../src/intake/publish.ts";
import { sliceDidWork } from "../src/routes/jobs.ts";
import { bodyOf } from "./body.ts";
import { AI_COLLECTIONS_KEY, themesFor } from "../src/intake/ai-collections.ts";
import { aiCollectionId } from "../src/romm/collections.ts";

/** The keys of two ready-made collections. */
const [COOP, HORROR] = [themesFor([])[0]!.key, themesFor([]).find((theme) => theme.name === "Scary games")!.key];

// -- Argosy's models, as declared ------------------------------------------------------------

type Kind = "long" | "string" | "boolean" | "longList";
/** `[json name, kind, nullable, has default]`, from `RomMModels.kt`. */
type Field = [string, Kind, boolean, boolean];

const ROMM_COLLECTION: Field[] = [
  ["id", "long", false, false],
  ["name", "string", false, false],
  ["description", "string", true, true],
  ["rom_ids", "longList", false, true],
  ["is_favorite", "boolean", false, true],
  ["is_public", "boolean", false, true],
  ["created_at", "string", true, true],
  ["updated_at", "string", true, true],
];

const ROMM_AUTO_COLLECTION: Field[] = [
  ["name", "string", false, false],
  ["description", "string", true, true],
  ["rom_ids", "longList", false, true],
];

/** What Moshi codegen would do with this object: the reason it throws, or null when it decodes. */
function moshiRejects(value: unknown, fields: Field[]): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "not an object";
  const object = value as Record<string, unknown>;
  for (const [name, kind, nullable, hasDefault] of fields) {
    if (!(name in object)) {
      if (!hasDefault) return `required ${name} missing`;
      continue;
    }
    const field = object[name];
    if (field === null) {
      if (!nullable) return `non-null ${name} was null`;
      continue;
    }
    const ok =
      kind === "long" ? Number.isSafeInteger(field)
      : kind === "string" ? typeof field === "string"
      : kind === "boolean" ? typeof field === "boolean"
      : Array.isArray(field) && field.every((entry) => Number.isSafeInteger(entry));
    if (!ok) return `${name} is not a ${kind}`;
  }
  return null;
}

function assertDecodes(list: unknown, fields: Field[]): void {
  assert.ok(Array.isArray(list), "a bare list");
  for (const entry of list as unknown[]) assert.equal(moshiRejects(entry, fields), null, JSON.stringify(entry));
}

// -- Argosy's requests, as OkHttp frames them ------------------------------------------------

/** Retrofit `@Multipart` with `@Part("x") RequestBody` parts: no file name, the part's own type. */
function okhttpForm(parts: Array<[string, string, string]>, boundary = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d") {
  let text = "";
  for (const [name, value, type] of parts) {
    const bytes = utf8Encode(value);
    text += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\nContent-Type: ${type}\r\nContent-Length: ${bytes.length}\r\n\r\n${value}\r\n`;
  }
  text += `--${boundary}--\r\n`;
  const contentType = `multipart/form-data; boundary=${boundary}`;
  return { headers: { "Content-Type": contentType }, bodyBase64: base64Encode(utf8Encode(text)), contentType };
}

async function argosyCreate(name: string, isFavorite: boolean, description?: string) {
  const parts: Array<[string, string, string]> = [["name", name, "text/plain; charset=utf-8"]];
  if (description !== undefined) parts.push(["description", description, "text/plain; charset=utf-8"]);
  return dispatch({ method: "POST", path: "/api/collections", query: { is_favorite: String(isFavorite) }, ...okhttpForm(parts) });
}

async function argosyUpdate(id: number, romIds: number[]) {
  return dispatch({
    method: "PUT",
    path: `/api/collections/${id}`,
    ...okhttpForm([["rom_ids", `[${romIds.join(",")}]`, "application/json; charset=utf-8"]]),
  });
}

async function list(isFavorite?: boolean) {
  const response = await dispatch({
    method: "GET",
    path: "/api/collections",
    ...(isFavorite === undefined ? {} : { query: { is_favorite: String(isFavorite) } }),
  });
  assert.equal(response.status, 200);
  const body = bodyOf(response) as Array<Record<string, unknown>>;
  assertDecodes(body, ROMM_COLLECTION);
  return body;
}

let host: MemoryHost;
beforeEach(() => {
  host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
});

describe("favourites, the way Argosy syncs them", () => {
  it("round-trips: none, created on demand, toggled on, toggled off", async () => {
    // `getOrCreateFavoritesCollection`: ask for favourites, create when there are none.
    assert.deepEqual(await list(true), []);
    const created = await argosyCreate("Favorites", true);
    assert.equal(created.status, 200);
    const favourite = bodyOf(created) as Record<string, unknown>;
    assert.equal(moshiRejects(favourite, ROMM_COLLECTION), null);
    assert.equal(favourite.is_favorite, true);
    assert.deepEqual(favourite.rom_ids, []);

    // `syncFavorite(rommId, true)`: the whole list, written back.
    const on = await argosyUpdate(favourite.id as number, [1, 2]);
    assert.equal(on.status, 200);
    const afterOn = bodyOf(on) as Record<string, unknown>;
    assert.deepEqual(afterOn.rom_ids, [1, 2]);
    assert.ok(Date.parse(afterOn.updated_at as string) > Date.parse(favourite.updated_at as string), "updated_at moves, or Argosy never merges again");

    const again = await list(true);
    assert.equal(again.length, 1);
    assert.equal(again[0]!.id, favourite.id);
    assert.deepEqual(again[0]!.rom_ids, [1, 2]);

    const off = bodyOf(await argosyUpdate(favourite.id as number, [2])) as Record<string, unknown>;
    assert.deepEqual(off.rom_ids, [2]);
    assert.equal(off.name, "Favorites", "a PUT without a name keeps it");
    assert.deepEqual((await list(true))[0]!.rom_ids, [2]);
  });

  it("answers a second favourites create with the first, so there is never two", async () => {
    const first = bodyOf(await argosyCreate("Favorites", true)) as { id: number };
    const second = await argosyCreate("Favorites", true);
    assert.equal(second.status, 200);
    assert.equal((bodyOf(second) as { id: number }).id, first.id);
    assert.equal((await list(true)).length, 1);
  });

  it("keeps favourites out of is_favorite=false, and both in an unfiltered list", async () => {
    await argosyCreate("Favorites", true);
    await argosyCreate("Couch co-op", false);
    const users = await list(false);
    assert.deepEqual(users.map((entry) => entry.name), ["Couch co-op"]);
    assert.equal((await list()).length, 2);
  });
});

describe("user collections", () => {
  it("are created by name with a description, filled, listed and deleted", async () => {
    const created = await argosyCreate("RPGs", false, "Long ones");
    const record = bodyOf(created) as Record<string, unknown>;
    assert.equal(record.description, "Long ones");
    assert.equal(record.is_favorite, false);
    assert.equal(record.user_id, Number(VIEWER), "the signed-in viewer's RomM user");

    await argosyUpdate(record.id as number, [3, 1, 3]);
    const fetched = bodyOf(await dispatch({ method: "GET", path: `/api/collections/${record.id}` })) as Record<string, unknown>;
    assert.deepEqual(fetched.rom_ids, [3, 1], "duplicates dropped, order kept");
    assert.equal(fetched.rom_count, 2);

    const deleted = await dispatch({ method: "DELETE", path: `/api/collections/${record.id}` });
    assert.equal(deleted.status, 200);
    assert.deepEqual(await list(), []);
    assert.equal((await dispatch({ method: "DELETE", path: `/api/collections/${record.id}` })).status, 404);
  });

  it("refuses a name already taken, as RomM does", async () => {
    await argosyCreate("RPGs", false);
    assert.equal((await argosyCreate("RPGs", false)).status, 409);
  });

  it("reads a JSON body too", async () => {
    const created = await dispatch({ method: "POST", path: "/api/collections", body: { name: "Shmups", rom_ids: [2] } });
    assert.equal(created.status, 200);
    assert.deepEqual((bodyOf(created) as { rom_ids: number[] }).rom_ids, [2]);
    const updated = await dispatch({ method: "PUT", path: `/api/collections/${(bodyOf(created) as { id: number }).id}`, body: { rom_ids: "[1]", name: "Shooters" } });
    assert.equal((bodyOf(updated) as { name: string }).name, "Shooters");
  });

  it("refuses a rom list that is not a JSON array of ids, or is over the cap, and changes nothing", async () => {
    const id = (bodyOf(await argosyCreate("Big", false)) as { id: number }).id;
    await argosyUpdate(id, [1]);
    const bad = await dispatch({ method: "PUT", path: `/api/collections/${id}`, ...okhttpForm([["rom_ids", "1,2", "application/json"]]) });
    assert.equal(bad.status, 422);
    const missing = await dispatch({ method: "PUT", path: `/api/collections/${id}`, body: { name: "x" } });
    assert.equal(missing.status, 422);
    const tooMany = await argosyUpdate(id, Array.from({ length: MAX_ROM_IDS + 1 }, (_, at) => at + 1));
    assert.equal(tooMany.status, 422);
    assert.match((bodyOf(tooMany) as { detail: string }).detail, new RegExp(String(MAX_ROM_IDS)));
    assert.deepEqual((await list())[0]!.rom_ids, [1]);
  });

  it("answers 404 for a collection that does not exist", async () => {
    assert.equal((await argosyUpdate(99, [1])).status, 404);
    assert.equal((await dispatch({ method: "GET", path: "/api/collections/99" })).status, 404);
  });

  it("keeps every collection in its own small KV record", async () => {
    const id = (bodyOf(await argosyCreate("Mine", false)) as { id: number }).id;
    await argosyUpdate(id, Array.from({ length: MAX_ROM_IDS }, (_, at) => 100_000 + at));
    const raw = await host.kv.get(`collection:v2:record:${VIEWER}:${id}`);
    assert.ok(raw !== null && raw.length < 64 * 1024, `a full collection is ${raw?.length} bytes`);
  });
});

describe("the virtual route", () => {
  it("is the series route, not taken for a collection id", async () => {
    // Served by `romm/series.ts`: a list of series, empty before maintenance built any, and empty for
    // every type but `collection`.
    for (const type of ["collection", "genre"]) {
      const response = await dispatch({ method: "GET", path: "/api/collections/virtual", query: { type } });
      assert.equal(response.status, 200);
      assert.deepEqual(bodyOf(response), []);
    }
  });
});

// -- smart collections -----------------------------------------------------------------------

describe("smart collections on request", () => {
  it("answer [] before maintenance built any", async () => {
    const response = await dispatch({ method: "GET", path: "/api/collections/smart" });
    assert.equal(response.status, 200);
    assert.deepEqual(bodyOf(response), []);
  });

  it("serve the model's themed lists first, and leave out an empty one", async () => {
    const at = "2026-11-23T10:00:00.000Z";
    await host.kv.put(
      AI_COLLECTIONS_KEY,
      JSON.stringify({ lists: {
        [COOP]: { name: "Couch co-op classics", ids: [1, 2, 3, 4], at, selection: "off" },
        [HORROR]: { name: "Scary games", ids: [], at, selection: "off" },
      } }),
    );
    const body = bodyOf(await dispatch({ method: "GET", path: "/api/collections/smart" })) as Array<Record<string, unknown>>;
    assertDecodes(body, ROMM_AUTO_COLLECTION);
    assert.deepEqual(body.map((entry) => entry.name), ["Couch co-op classics"]);
    assert.deepEqual(body[0]!.rom_ids, [1, 2, 3, 4]);
    assert.equal(body[0]!.id, aiCollectionId(COOP));
  });

  it("leave out a themed list whose theme is no longer configured", async () => {
    await host.kv.put(AI_COLLECTIONS_KEY, JSON.stringify({ lists: { "theme:deadbeef": { name: "Removed", ids: [1, 2, 3, 4], at: "2026-11-23T10:00:00.000Z", selection: "off" } } }));
    const body = bodyOf(await dispatch({ method: "GET", path: "/api/collections/smart" })) as Array<Record<string, unknown>>;
    assert.equal(body.some((entry) => entry.name === "Removed"), false);
  });

  it("use the current configured name when a theme is renamed without changing its request", async () => {
    const ask = "acclaimed games";
    const key = themesFor([], { collections: [{ name: "New name", ask }], essentials: "none" })[0]!.key;
    host.settings.get = () => ({ aiCollections: [{ name: "New name", ask }] });
    await host.kv.put(AI_COLLECTIONS_KEY, JSON.stringify({ lists: { [key]: { name: "Old name", ids: [1, 2, 3, 4], at: "2026-11-23T10:00:00.000Z", selection: "off" } } }));
    const body = bodyOf(await dispatch({ method: "GET", path: "/api/collections/smart" })) as Array<Record<string, unknown>>;
    assert.equal(body.some((entry) => entry.name === "New name"), true);
    assert.equal(body.some((entry) => entry.name === "Old name"), false);
  });

  it("serve only the overall Top rated list, with no per-platform lists, every entry decodable", async () => {
    const stamp = "1|x|y|z";
    const at = "2026-11-23T10:00:00.000Z";
    await host.kv.put(
      SMART_KEY,
      JSON.stringify({
        platforms: {
          gb: { stamp, at, top: [[1, 4.5], [2, 4.0]] },
          psx: { stamp, at, top: [[3, 4.8]] },
          gone: { stamp, at, top: [[9, 5]] },
        },
      }),
    );
    const body = bodyOf(await dispatch({ method: "GET", path: "/api/collections/smart" })) as Array<Record<string, unknown>>;
    assertDecodes(body, ROMM_AUTO_COLLECTION);
    const names = body.map((entry) => entry.name as string);
    assert.deepEqual(names, ["Top rated"]);
    assert.deepEqual(body[0]!.rom_ids, [3, 1, 2], "best first, across platforms");
    assert.ok(!body.some((entry) => (entry.name as string).startsWith("Top rated on ")), "no per-platform lists");
    assert.ok(!body.some((entry) => (entry.rom_ids as number[]).includes(9)), "a platform the catalogue does not list contributes nothing");
    assert.equal(body.every((entry) => entry.is_smart === true), true);
  });
});

/** The platform's metadata file, adopted into `target`'s cache: these games' LaunchBox records. */
async function adoptMetadata(target: MemoryHost, records: Record<number, LaunchBoxGame>): Promise<MetadataBlob> {
  const games = new Map(Object.entries(records).map(([id, launchbox]) => [Number(id), { launchbox }]));
  const text = metadataFileText({}, games);
  const bytes = utf8Encode(text);
  const ref = await new BlobStore(target, LIBRARY_KEY).putText("metadata-gb.json", text);
  return { ref, bytes: bytes.length, games: games.size };
}

/** A store whose platform has `metadata`, and these games. */
function storeOf(titles: Array<{ id: number; title: string }>, metadata?: MetadataBlob): Parameters<typeof buildSmartPiece>[1] {
  return {
    searchTitles: async () => titles,
    platform: async () => (metadata === undefined ? null : ({ metadata } as PlatformMeta)),
  } as Parameters<typeof buildSmartPiece>[1];
}

async function publish(target: MemoryHost, slug: string, ids: number[], rev: string): Promise<void> {
  await target.kv.put(publishKey(slug), JSON.stringify({ ids: ids.map((id) => `game.${slug}.${id}`) }));
  await target.kv.put(publishRevKey(slug), rev);
}

describe("building the smart lists", () => {
  beforeEach(() => {
    clearOpenedMetadata();
    clearPublishedMemo();
  });

  const titles = [
    { id: 11, title: "tetris (world)" },
    { id: 12, title: "tetris (japan)" },
    { id: 13, title: "super mario land (world)" },
    { id: 14, title: "kirby's dream land (usa)" },
    { id: 15, title: "unrated game (usa)" },
    { id: 16, title: "pokemon red (usa)" },
  ];
  // Both Tetris releases are one LaunchBox game.
  const records: Record<number, LaunchBoxGame> = {
    11: { id: "1", rating: 4.5 },
    12: { id: "1", rating: 4.5 },
    13: { id: "2", rating: 3.9 },
    14: { id: "3", rating: 4.1 },
    15: { id: "4" },
    16: { id: "5", rating: 4.7 },
  };

  it("ranks published games by LaunchBox rating, once per game, leaving out the unrated", async () => {
    const store = storeOf(titles, await adoptMetadata(host, records));
    await publish(host, "gb", [11, 12, 13, 14, 15], "r1");
    assert.equal(await smartStale(host, store, "gb", "built-1"), true);
    assert.equal(await buildSmartPiece(host, store, "gb", "built-1", Date.now() + 10_000), "done");
    const list = (await readSmartLists(host)).platforms.gb!;
    // Pokémon is not published (1G1R or otherwise): it is not a candidate however well it rates.
    // The Japanese Tetris is the same LaunchBox game as the World one, so it is counted once.
    assert.deepEqual(list.top, [[11, 4.5], [14, 4.1], [13, 3.9]]);
    assert.equal(await smartStale(host, store, "gb", "built-1"), false);
  });

  it("is stale again when the published set moves, as it does when 1G1R is switched", async () => {
    const store = storeOf(titles, await adoptMetadata(host, records));
    await publish(host, "gb", [11, 13], "r1");
    await buildSmartPiece(host, store, "gb", "built-1", Date.now() + 10_000);
    await publish(host, "gb", [11, 13, 16], "r2");
    clearPublishedMemo();
    assert.equal(await smartStale(host, store, "gb", "built-1"), true);
    await buildSmartPiece(host, store, "gb", "built-1", Date.now() + 10_000);
    assert.deepEqual((await readSmartLists(host)).platforms.gb!.top.map(([id]) => id), [16, 11, 13]);
  });

  it("skips a platform with no metadata file: one the install built itself", async () => {
    const store = storeOf(titles);
    await publish(host, "gb", [11], "r1");
    assert.equal(await smartStale(host, store, "gb", "built-1"), false);
    assert.equal(await buildSmartPiece(host, store, "gb", "built-1", Date.now() + 10_000), "skip");
  });

  it("resumes from its cursor when a slice runs out of time", async () => {
    const many = Array.from({ length: 1200 }, (_, at) => ({ id: 1000 + at, title: at === 1100 ? "pokemon red (usa)" : `filler ${at}` }));
    const big = storeOf(many, await adoptMetadata(host, { 2100: { id: "5", rating: 4.7 } }));
    // A deadline already passed: one piece runs, and the cursor is saved.
    assert.equal(await buildSmartPiece(host, big, "gb", "built-1", 0), "more");
    assert.equal(JSON.parse((await host.kv.get(smartProgressKey("gb")))!).at, 500);
    assert.equal(await buildSmartPiece(host, big, "gb", "built-1", 0), "more");
    assert.equal(await buildSmartPiece(host, big, "gb", "built-1", 0), "done");
    assert.deepEqual((await readSmartLists(host)).platforms.gb!.top, [[2100, 4.7]]);
    assert.equal(await host.kv.get(smartProgressKey("gb")), null);
  });
});

describe("the best-first merge", () => {
  it("keeps the limit, ties in arrival order, one entry per LaunchBox game", () => {
    const top: Array<[number, number, number]> = [];
    mergeTop(top, 1, 4, 10, 3);
    mergeTop(top, 2, 5, 20, 3);
    mergeTop(top, 3, 4, 30, 3);
    mergeTop(top, 4, 4, 40, 3); // a tie with the last: not better, so not in
    mergeTop(top, 5, 5, 20, 3); // the same game as 2
    mergeTop(top, 6, 0, 60, 3); // unrated
    assert.deepEqual(top.map(([id]) => id), [2, 1, 3]);
    mergeTop(top, 7, 4.5, 70, 3);
    assert.deepEqual(top.map(([id]) => id), [2, 7, 1]);
    assert.equal(TOP_PER_PLATFORM, 25);
  });
});

describe("the maintenance job", () => {
  it("runs another slice when a phase did work, as the slice's phases decide it", () => {
    // Smart lists count as work while they are being built: `maintain`'s smart-collections phase moves
    // the slice's tally on a piece that finishes or one that has more to read.
    assert.equal(sliceDidWork({ worked: false }), false);
    assert.equal(sliceDidWork({ worked: true }), true);
  });
});
