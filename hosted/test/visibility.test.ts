// The owner's library Rules reach the RomM API (ADR-0025).
//
// Before Ether v0.3.16 a Rule hid a game in the console and nowhere else: Grout listed, opened and
// downloaded it as before. These drive `dispatch` with a real index in a `MemoryHost` whose
// `kinds.visible` behaves as Ether's does (`internal/plugins/host_kinds.go`, `KindVisible`, and
// `pluginitems.FilterVisibleIDs`): refused without a viewer, 500 ids a call, and an id the item
// store does not hold is never visible.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { IndexStore, type StoredGame } from "../src/sources/store.ts";
import { gameExternalId } from "../src/intake/items.ts";
import { publishKey } from "../src/intake/publish.ts";
import { KIND_KEY } from "../src/library.ts";
import { platformId } from "../src/romm/payload.ts";
import { IndexCatalogue } from "../src/index-catalogue.ts";
import { MAX_VISIBLE_IDS, SHARED_HIDDEN_MAX, VISIBILITY_MEMO_MS, Visibility, forgetVisibility, visibilityKey } from "../src/visibility.ts";
import type { KindItemInput } from "../src/host.ts";
import { bodyOf } from "./body.ts";

const VIEWER = { "X-Ether-Viewer": "7" };

function game(id: number, title: string, region: string): StoredGame {
  return { id, title, parts: [{ rom: `${title}.bin`, size: 1024, sha1: "", crc32: "", region, revision: "" }] };
}

/** Three platforms: `gb` and `nes` published, `snes` ingested but never published. */
const PLATFORMS: Record<string, StoredGame[]> = {
  gb: [
    game(1, "Alpha (USA)", "USA"),
    game(2, "Alpha (Japan)", "Japan"),
    game(3, "Beta (USA)", "USA"),
    game(4, "Beta (Japan)", "Japan"),
    game(5, "Gamma (USA)", "USA"),
    // In the index, left out of the published set on purpose (a 1G1R variant).
    game(6, "Gamma (Europe)", "Europe"),
  ],
  nes: [game(11, "Delta (USA)", "USA"), game(12, "Epsilon (Japan)", "Japan")],
  snes: [game(21, "Zeta (Japan)", "Japan")],
};
const UNPUBLISHED = new Set([gameExternalId("gb", 6)]);

async function seed(host: MemoryHost, platforms: Record<string, StoredGame[]> = PLATFORMS): Promise<void> {
  const store = new IndexStore(host.kv, host);
  for (const [slug, games] of Object.entries(platforms)) {
    await store.writePlatform(
      {
        slug,
        label: slug.toUpperCase(),
        games: games.length,
        records: games.length,
        source: { url: `https://example.test/${slug}.xml`, authority: "mame", license: "BSD-3-Clause", header: slug },
        rejected: 0,
      },
      new Uint8Array(0),
      new Uint8Array(0),
      games,
      games.map((g) => g.id),
    );
    if (slug === "snes") continue; // never published: no items in Ether, no record
    const items: KindItemInput[] = games
      .map((g) => ({
        id: gameExternalId(slug, g.id),
        level: "game",
        playable: true,
        title: g.title,
        fields: { platformSlug: slug, region: g.parts[0]!.region },
      }))
      .filter((item) => !UNPUBLISHED.has(item.id));
    await host.kinds.upsert(KIND_KEY, items);
    await host.kv.put(publishKey(slug), JSON.stringify({ ids: items.map((item) => item.id), games: items.length, builtAt: "x", at: "x" }));
  }
}

const hidesJapan = (item: KindItemInput) => (item.fields as { region?: string }).region === "Japan";
const hidesNes = (item: KindItemInput) => (item.fields as { platformSlug?: string }).platformSlug === "nes";

async function host(rules?: (item: KindItemInput) => boolean): Promise<MemoryHost> {
  const h = new MemoryHost(rules === undefined ? {} : { rules });
  await seed(h);
  configure({ host: h });
  return h;
}

/** The platform never published left out in the settings, so the whole library is published. */
function configureWithoutSnes(h: MemoryHost): void {
  h.settings.get = () => ({ platformsLeftOut: ["snes"] });
  configure({ host: h });
}

async function get(path: string, headers: Record<string, string> = VIEWER) {
  const response = await dispatch({ method: "GET", path, headers });
  return { status: response.status, body: bodyOf(response) as any };
}

const titles = (body: { items: Array<{ name: string }> }) => body.items.map((item) => item.name);

beforeEach(() => forgetVisibility());

describe("a Rule the owner set", () => {
  it("takes its games out of a listing, and the total counts only what is left", async () => {
    await host(hidesJapan);
    const { body } = await get(`/api/roms?platform_ids=${platformId("gb")}&limit=50`);
    assert.deepEqual(titles(body), ["Alpha (USA)", "Beta (USA)", "Gamma (USA)"]);
    assert.equal(body.total, 3);
  });

  it("pages over what is left, so no page comes back short before the end", async () => {
    // Grout stops at a short page and advances by what it got (`cache/populate.go`), so a page
    // that shrank after filtering would end its sync early.
    await host(hidesJapan);
    const seen: string[] = [];
    for (let offset = 0; ; ) {
      const { body } = await get(`/api/roms?platform_ids=${platformId("gb")}&limit=2&offset=${offset}`);
      seen.push(...titles(body));
      if (body.items.length < 2) break;
      offset += body.items.length;
    }
    assert.deepEqual(seen, ["Alpha (USA)", "Beta (USA)", "Gamma (USA)"]);
  });

  it("applies to a search", async () => {
    await host(hidesJapan);
    const { body } = await get("/api/roms?search_term=alpha");
    assert.deepEqual(titles(body), ["Alpha (USA)"]);
    assert.equal(body.total, 1);
  });

  it("answers 404 for a hidden game by id, and for its content", async () => {
    await host(hidesJapan);
    assert.equal((await get("/api/roms/2")).status, 404);
    assert.equal((await get("/api/roms/2/content/Alpha%20(Japan).bin")).status, 404);
    assert.equal((await get("/api/roms/1")).status, 200);
  });

  it("leaves hidden games out of the identifiers, so Grout purges them from the device", async () => {
    configureWithoutSnes(await host(hidesJapan));
    const { body } = await get("/api/roms/identifiers");
    assert.deepEqual(body, [1, 3, 5, 11]);
  });

  it("removes a platform whose every game it hides, from the list and the identifiers", async () => {
    await host(hidesNes);
    const platforms = (await get("/api/platforms")).body as Array<{ slug: string; rom_count: number }>;
    assert.deepEqual(platforms.map((p) => p.slug), ["gb"]);
    const ids = (await get("/api/platforms/identifiers")).body as number[];
    assert.ok(!ids.includes(platformId("nes")));
    const page = (await get(`/api/roms?platform_ids=${platformId("nes")}`)).body;
    assert.equal(page.total, 0);
    assert.deepEqual(page.items, []);
  });

  it("counts a platform's games after the Rule", async () => {
    await host(hidesJapan);
    const platforms = (await get("/api/platforms")).body as Array<{ slug: string; rom_count: number }>;
    assert.deepEqual(
      platforms.map((p) => [p.slug, p.rom_count]),
      [["gb", 3], ["nes", 1]],
    );
  });
});

describe("what a Rule cannot reach", () => {
  it("shows nothing of a platform never published, since Ether holds none of its games to ask about", async () => {
    await host();
    const listed = (await get("/api/platforms")).body as Array<{ slug: string }>;
    assert.deepEqual(listed.map((entry) => entry.slug), ["gb", "nes"]);
    assert.equal((await get(`/api/roms?platform_ids=${platformId("snes")}`)).status, 503);
    assert.equal((await get("/api/roms/identifiers")).status, 503, "the delete list waits: a device may hold its games");
  });

  it("keeps a 1G1R variant resolvable by id: absent from Ether is not hidden", async () => {
    await host(hidesJapan);
    assert.equal((await get("/api/roms/6")).status, 200);
  });

  it("answers a 1G1R variant's download 404 with its reason, minting no ticket Ether cannot serve", async () => {
    // Opened by id, the variant has no Ether item behind it: a minted ticket answered 500 "not found".
    const h = await host();
    const detail = (await get("/api/roms/6")).body;
    for (const path of [`/api/roms/6/content/${encodeURIComponent(detail.fs_name)}`, `/api/roms/${detail.files[0].id}/files/content/${encodeURIComponent(detail.files[0].file_name)}`]) {
      const response = await dispatch({ method: "GET", path, headers: VIEWER });
      assert.equal(response.status, 404, path);
      assert.match(JSON.stringify(response.body), /no longer listed\. Sync your library/, path);
    }
    assert.deepEqual(h.tickets, []);
    const kept = (await get("/api/roms/5")).body;
    const download = await dispatch({ method: "GET", path: `/api/roms/5/content/${encodeURIComponent(kept.fs_name)}`, headers: VIEWER });
    assert.equal(download.status, 302, "a published game still downloads");
  });
});

describe("when Ether cannot be asked, the routes answer as before", () => {
  it("a request with no viewer asks nothing and hides nothing", async () => {
    const h = await host(hidesJapan);
    const { body } = await get(`/api/roms?platform_ids=${platformId("gb")}`, {});
    assert.equal(body.total, 5);
    assert.equal((await get("/api/roms/2", {})).status, 200);
    assert.equal(h.calls.visible, 0);
  });

  it("a host without kinds.visible (before v0.3.16)", async () => {
    await host();
    const { body } = await get(`/api/roms?platform_ids=${platformId("gb")}`);
    assert.equal(body.total, 5);
  });

  it("a call Ether refuses is asked once, and the request answers unfiltered", async () => {
    const h = await host(hidesJapan);
    h.refuseVisible = "kinds.visible requires an authenticated frontend adapter viewer";
    const { body } = await get("/api/roms");
    assert.equal(body.total, 7);
    assert.equal(h.calls.visible, 1);
  });
});

describe("cost", () => {
  it("asks in batches of at most 500, and a second request reuses the answer", async () => {
    const many = Array.from({ length: 1200 }, (_, at) => game(1000 + at, `Game ${at} (${at % 3 === 0 ? "Japan" : "USA"})`, at % 3 === 0 ? "Japan" : "USA"));
    const h = new MemoryHost({ rules: hidesJapan });
    await seed(h, { gb: many });
    configure({ host: h });

    const first = (await get(`/api/roms?platform_ids=${platformId("gb")}&limit=10`)).body;
    assert.equal(first.total, 800);
    assert.equal(h.calls.visible, Math.ceil(1200 / MAX_VISIBLE_IDS));

    const second = (await get(`/api/roms?platform_ids=${platformId("gb")}&limit=10&offset=10`)).body;
    assert.equal(second.total, 800);
    assert.equal(h.calls.visible, 3, "the pass is remembered across requests");

    // Another viewer's limits are their own.
    await get(`/api/roms?platform_ids=${platformId("gb")}&limit=10`, { "X-Ether-Viewer": "8" });
    assert.equal(h.calls.visible, 6);
  });

  it("shares a finished pass with the pool's other instances, which do not ask again", async () => {
    const many = Array.from({ length: 1200 }, (_, at) => game(1000 + at, `Game ${at} (${at % 3 === 0 ? "Japan" : "USA"})`, at % 3 === 0 ? "Japan" : "USA"));
    const h = new MemoryHost({ rules: hidesJapan });
    await seed(h, { gb: many });
    configure({ host: h });
    await get(`/api/roms?platform_ids=${platformId("gb")}&limit=10`);
    assert.equal(h.calls.visible, 3);
    assert.ok((await h.kv.get(visibilityKey("7"))) !== null, "the finished pass is written for other instances");

    // Another instance: no module memory, the same KV.
    forgetVisibility();
    const other = (await get(`/api/roms?platform_ids=${platformId("gb")}&limit=10&offset=10`)).body;
    assert.equal(other.total, 800);
    assert.equal(h.calls.visible, 3, "the shared pass answers without asking");
  });

  it("does not reuse a shared pass that is stale, taken over another published set, or too big to share", async () => {
    let clock = 1_000_000;
    const store = new Map<string, string>();
    const kv = { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) };
    const ids = Array.from({ length: 600 }, (_, at) => `game.gb.${at}`);
    let calls = 0;
    const check = async (batch: string[]) => (calls++, batch.filter((id) => !id.endsWith("7")));
    const fresh = () => new Visibility("7", check, Infinity, () => clock, kv);

    const first = fresh();
    assert.equal((await first.hiddenAmong("gb", ids)).size, 60);
    await first.share(Infinity);
    assert.equal(calls, 2);

    forgetVisibility();
    assert.equal((await fresh().hiddenAmong("gb", ids)).size, 60);
    assert.equal(calls, 2, "fresh and same set: reused");

    forgetVisibility();
    await fresh().hiddenAmong("gb", ids.slice(0, 599));
    assert.equal(calls, 4, "another published set: asked again");

    forgetVisibility();
    clock += VISIBILITY_MEMO_MS + 1;
    await fresh().hiddenAmong("gb", ids);
    assert.equal(calls, 6, "stale: asked again");

    // A pass that hides more than the cap is not written.
    forgetVisibility();
    store.clear();
    const big = Array.from({ length: SHARED_HIDDEN_MAX + 10 }, (_, at) => `game.nes.${at}`);
    const hidesAll = new Visibility("7", async () => [], Infinity, () => clock, kv);
    assert.equal((await hidesAll.hiddenAmong("nes", big)).size, big.length);
    await hidesAll.share(Infinity);
    assert.equal(JSON.parse(store.get(visibilityKey("7")) ?? "{}").nes, undefined);
  });

  it("does not write when the request has too little time left", async () => {
    const store = new Map<string, string>();
    const kv = { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) };
    const visibility = new Visibility("7", async (batch) => batch, Infinity, () => 0, kv);
    await visibility.hiddenAmong("gb", ["game.gb.1"]);
    await visibility.share(5_000);
    assert.equal(store.size, 0);
  });

  it("stops asking when the budget is spent, and the unchecked rest stays visible", async () => {
    let clock = 0;
    const asked: number[] = [];
    const visibility = new Visibility(
      "7",
      async (ids) => {
        asked.push(ids.length);
        clock += 10;
        return ids.filter((id) => !id.endsWith("0"));
      },
      15,
      () => clock,
    );
    const ids = Array.from({ length: 1500 }, (_, at) => `game.gb.${at}`);
    const hidden = await visibility.hiddenAmong("gb", ids);
    assert.deepEqual(asked, [500, 500], "a call is not started past the deadline");
    assert.equal(hidden.size, 100);
  });
});

describe("by hash", () => {
  it("does not identify a hidden game", async () => {
    const gb = PLATFORMS.gb!;
    const store = {
      platforms: async () => [{ slug: "gb", label: "GB", games: gb.length }],
      // A lookup reads its platform's metadata for the game's times (ADR-0074); this one has none.
      platform: async () => null,
      bySha1: async () => ({ slug: "gb", gameId: 1 }),
      byCrc32: async () => ({ slug: "gb", gameId: 0 }),
      game: async (_slug: string, index: number) => gb[index] ?? null,
    } as unknown as IndexStore;
    const published = gb.map((g) => gameExternalId("gb", g.id)).filter((id) => !UNPUBLISHED.has(id));
    const hiddenIds = new Set([gameExternalId("gb", 2)]);
    const visibility = new Visibility("7", async (ids) => ids.filter((id) => published.includes(id) && !hiddenIds.has(id)), Infinity);
    const catalogue = new IndexCatalogue(store, async () => ({ ids: published, at: "" }), visibility);
    assert.equal(await catalogue.bySha1("x"), null);
    assert.equal((await catalogue.byCrc32("x"))?.id, 1);
  });
});
