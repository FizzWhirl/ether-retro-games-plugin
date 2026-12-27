// Argosy's changes pass (ADR-0074): `GET /api/roms?updated_after=<time>` across every platform at
// once, paged by offset. A game's `updated_at` is its platform's last import or publish, so the
// filter answers only the platforms that changed, and every item it answers carries a time after it.
//
// Driven through `dispatch` with a real index and the real publisher in a `MemoryHost`, the clock
// moved by hand so "before" and "after" are not a race.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { forgetPublishedRecords } from "../src/index-catalogue.ts";
import { Publisher, clearPublishedMemo } from "../src/intake/publish.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { platformId } from "../src/romm/payload.ts";
import { IndexStore, type StoredGame } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

/** Argosy's own client agent, so the listing is Argosy's shape. */
const ARGOSY = { "User-Agent": "okhttp/4.12.0" };
const START = Date.UTC(2026, 11, 1, 9, 0, 0);
const HOUR = 3_600_000;

function game(id: number, title: string, region: string): StoredGame {
  return { id, title, parts: [{ rom: `${title}.gb`, size: 1024 + id, sha1: "", crc32: "", region, revision: "" }] };
}

/** Three platforms; gb has two regional pairs, which 1G1R narrows to one of each. */
const PLATFORMS: Record<string, StoredGame[]> = {
  gb: [game(1, "Alpha (USA)", "USA"), game(2, "Alpha (Japan)", "Japan"), game(3, "Beta (USA)", "USA"), game(4, "Beta (Japan)", "Japan")],
  nes: Array.from({ length: 7 }, (_, n) => game(11 + n, `Nes ${n} (USA)`, "USA")),
  snes: Array.from({ length: 5 }, (_, n) => game(31 + n, `Snes ${n} (USA)`, "USA")),
};

/** Import a platform as an import writes it: `builtAt` is the clock's time. */
async function importPlatform(host: MemoryHost, slug: string): Promise<void> {
  const games = PLATFORMS[slug]!;
  await new IndexStore(host.kv, host).writePlatform(
    {
      slug,
      label: slug.toUpperCase(),
      games: games.length,
      records: games.length,
      source: { url: `https://example.test/${slug}.xml`, authority: "test", license: "test", header: slug },
      rejected: 0,
    },
    new Uint8Array(0),
    new Uint8Array(0),
    games,
    games.map((g) => g.id),
  );
}

async function publish(host: MemoryHost, slug: string): Promise<void> {
  await new Publisher(host, new IndexStore(host.kv, host)).publish(slug);
}

/** Every platform imported and published at {@link START}, then the clock moved on an hour. */
async function library(): Promise<MemoryHost> {
  const host = new MemoryHost();
  for (const slug of Object.keys(PLATFORMS)) {
    await importPlatform(host, slug);
    await publish(host, slug);
  }
  configure({ host });
  mock.timers.tick(HOUR);
  return host;
}

interface Listed {
  status: number;
  total: number;
  items: Array<{ id: number; platform_slug: string; created_at?: string; updated_at?: string }>;
}

async function list(query: string): Promise<Listed> {
  const response = await dispatch({ method: "GET", path: `/api/roms?${query}`, headers: ARGOSY });
  const body = bodyOf(response) as Partial<Listed>;
  return { status: response.status, total: body.total ?? -1, items: body.items ?? [] };
}

/** Argosy's changes-pass query (`RomMApiClient.buildRomsQueryParams`), at one offset. */
function changesQuery(since: number, offset: number, limit = 100): string {
  return `updated_after=${new Date(since).toISOString()}&order_by=id&order_dir=asc&limit=${limit}&offset=${offset}&with_char_index=false&with_filter_values=false&with_files=true`;
}

/** Page as Argosy does: until an empty or short page, or `total` items. */
async function pageAll(since: number, limit: number): Promise<Listed["items"]> {
  const out: Listed["items"] = [];
  for (let offset = 0; ; offset += limit) {
    const page = await list(changesQuery(since, offset, limit));
    assert.equal(page.status, 200);
    out.push(...page.items);
    if (page.items.length < limit || out.length >= page.total) return out;
  }
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: START });
  forgetPublishedRecords();
  clearPublishedMemo();
});

afterEach(() => mock.timers.reset());

describe("updated_after on /api/roms", () => {
  it("without it, lists every game, each with the times its platform was imported and published", async () => {
    await library();
    const all = await list("limit=100&offset=0");
    assert.equal(all.total, 16);
    assert.equal(all.items.length, 16);
    for (const item of all.items) {
      assert.equal(item.created_at, new Date(START).toISOString(), `${item.id}: imported at the start`);
      assert.equal(item.updated_at, new Date(START).toISOString(), `${item.id}: published in the same instant`);
    }
  });

  it("after the last change, lists nothing, and says so in total", async () => {
    await library();
    const none = await list(changesQuery(START, 0));
    assert.deepEqual({ status: none.status, total: none.total, items: none.items }, { status: 200, total: 0, items: [] });
    const future = await list(changesQuery(START + 365 * 24 * HOUR, 0));
    assert.equal(future.total, 0);
  });

  it("before it, lists everything", async () => {
    await library();
    const all = await list(changesQuery(START - 1, 0));
    assert.equal(all.total, 16);
  });

  it("lists a platform imported and published again after the time, and only that platform", async () => {
    const host = await library();
    const since = Date.now();
    mock.timers.tick(60_000);
    await importPlatform(host, "nes");
    await publish(host, "nes");
    const changed = await list(changesQuery(since, 0));
    assert.equal(changed.total, 7);
    assert.deepEqual(new Set(changed.items.map((item) => item.platform_slug)), new Set(["nes"]));
    for (const item of changed.items) {
      assert.ok(Date.parse(item.updated_at!) > since, `${item.id}'s updated_at agrees with the filter`);
    }
  });

  it("lists a platform whose publish alone changed what a client is shown (1G1R turned on)", async () => {
    const host = await library();
    const since = Date.now();
    mock.timers.tick(60_000);
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA"] });
    await publish(host, "gb");
    const changed = await list(changesQuery(since, 0));
    assert.deepEqual(changed.items.map((item) => item.id).sort((a, b) => a - b), [1, 3], "gb's kept games, nothing else");
    assert.equal(changed.total, 2);
    for (const item of changed.items) {
      assert.equal(item.created_at, new Date(START).toISOString(), "not imported again");
      assert.equal(item.updated_at, new Date(since + 60_000).toISOString(), "the publish's time");
    }
  });

  it("gives the detail route the same times as the listing", async () => {
    const host = await library();
    mock.timers.tick(60_000);
    await importPlatform(host, "snes");
    await publish(host, "snes");
    const listed = (await list(changesQuery(START, 0))).items.find((item) => item.id === 31)!;
    const detail = bodyOf(await dispatch({ method: "GET", path: "/api/roms/31", headers: ARGOSY })) as Listed["items"][number];
    assert.equal(detail.updated_at, listed.updated_at);
    assert.equal(detail.created_at, listed.created_at);
  });

  it("pages a filtered set by offset without a gap or a repeat, across platforms", async () => {
    const host = await library();
    const since = Date.now();
    mock.timers.tick(60_000);
    for (const slug of ["gb", "snes"]) {
      await importPlatform(host, slug);
      await publish(host, slug);
    }
    const whole = (await list(changesQuery(since, 0))).items.map((item) => item.id);
    assert.equal(whole.length, 9, "gb's 4 and snes's 5");
    for (const limit of [1, 2, 4]) {
      const paged = (await pageAll(since, limit)).map((item) => item.id);
      assert.deepEqual(paged, whole, `pages of ${limit} make the same list`);
    }
  });

  it("is refused when it is not a time, rather than read as no filter", async () => {
    await library();
    assert.equal((await list("updated_after=yesterday")).status, 400);
  });

  it("reads the client's form: Java's Instant, with up to nine fractional digits", async () => {
    await library();
    const at = new Date(START).toISOString().replace(".000Z", ".000000001Z");
    assert.equal((await list(`updated_after=${at}`)).total, 0, "the start, to the nanosecond, is not after it");
    const before = new Date(START - 1).toISOString().replace("Z", "999Z");
    assert.equal((await list(`updated_after=${before}`)).total, 16);
  });

  it("still limits to platform_ids when both are sent", async () => {
    const host = await library();
    const since = Date.now();
    mock.timers.tick(60_000);
    for (const slug of ["gb", "nes"]) {
      await importPlatform(host, slug);
      await publish(host, slug);
    }
    const page = await list(`platform_ids=${platformId("nes")}&${changesQuery(since, 0)}`);
    assert.equal(page.total, 7);
    assert.ok(page.items.every((item) => item.platform_slug === "nes"));
  });
});

// Argosy 3.6's Steam pass (`RomMSteamLibrarySync`, `RomMSteamRecords`): physical games, which have no
// files, and a lookup by Steam app id. This library has neither, and says so in one request each.
describe("Argosy's physical games", () => {
  it("answers an empty page for physical=true, without paging the library", async () => {
    await library();
    const page = await list("limit=100&offset=0&order_by=id&order_dir=asc&physical=true&metadata_providers=steam");
    assert.equal(page.status, 200);
    assert.equal(page.total, 0);
    assert.deepEqual(page.items, []);
    assert.equal((await list("limit=100&offset=0&physical=false")).total, 16, "physical=false is every game");
  });

  it("answers a Steam app id lookup as not found", async () => {
    await library();
    const response = await dispatch({ method: "GET", path: "/api/roms/by-metadata-provider?steam_id=440", headers: ARGOSY });
    assert.equal(response.status, 404);
  });
});
