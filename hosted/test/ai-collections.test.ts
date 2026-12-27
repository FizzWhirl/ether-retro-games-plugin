// Collections picked by the owner's language model (`intake/ai-collections.ts`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Game } from "../src/catalogue.ts";
import type { AiAnswer, AiRequest } from "../src/host.ts";
import { AI_COLLECTION_REFRESH_MS, nextAiCollection, readAiCollections, themesFor } from "../src/intake/ai-collections.ts";
import { AI_WAIT_KEY, aiBudget, aiCallsToday, countedHost } from "../src/intake/ai.ts";
import { askForGames } from "../src/romm/ai-search.ts";
import { DEFAULT_AI_COLLECTIONS, MAIN_ESSENTIAL_PLATFORMS } from "../src/settings.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";

/** The first ready-made collection's key, "Couch co-op classics". */
const COOP_KEY = themesFor([])[0]!.key;
import { bodyOf } from "./body.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

function game(id: number, title: string, platformSlug: string): Game {
  return { id, platformSlug, title, fsName: `${title}.bin`, region: "USA", revision: "", parts: [] } as unknown as Game;
}

const LIBRARY = [
  game(1, "Contra (USA)", "nes"),
  game(2, "Double Dragon II (USA)", "nes"),
  game(3, "Bubble Bobble (USA)", "nes"),
  game(4, "Battletoads & Double Dragon (USA)", "nes"),
  game(5, "Chip 'n Dale - Rescue Rangers (USA)", "nes"),
];

function hostAnswering(reply: (request: AiRequest) => unknown, seen: AiRequest[] = []): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { ai: unknown }).ai = {
    complete: async (request: AiRequest): Promise<AiAnswer> => {
      seen.push(request);
      return { text: JSON.stringify(reply(request)) };
    },
  };
  return host;
}

const COOP = { games: [
  { title: "Contra", platform: "nes" },
  { title: "Double Dragon II", platform: "nes" },
  { title: "Bubble Bobble", platform: "nes" },
  { title: "Battletoads & Double Dragon", platform: "nes" },
  { title: "A Game The Library Lacks", platform: "nes" },
] };

describe("themed collections", () => {
  it("builds essentials for main or custom platforms, and none by default", () => {
    const platforms = [
      { slug: "c64", name: "Commodore 64", records: 12000 },
      { slug: "snes", name: "Super Nintendo", records: 2000 },
      { slug: "nes", name: "NES", records: 3000 },
      { slug: "gba", name: "Game Boy Advance", records: 1500 },
      { slug: "tvc", name: "Videoton TVC", records: 13 },
    ];
    assert.deepEqual(themesFor(platforms).filter((theme) => theme.key.startsWith("essential:")), []);
    const main = themesFor(platforms, { collections: [], essentials: "main" });
    assert.deepEqual(main.map((theme) => theme.name), ["Essential Game Boy Advance", "Essential NES", "Essential Super Nintendo"], "best-selling first");
    assert.deepEqual(main[0]!.scope, ["gba"]);
    const custom = themesFor(platforms, { collections: [], essentials: "custom", essentialPlatforms: ["snes", "gba", "missing", "snes"] });
    assert.deepEqual(custom.map((theme) => theme.name), ["Essential Super Nintendo", "Essential Game Boy Advance"]);
  });

  it("keeps only the games the library holds, and asks no search-route question from a job", async () => {
    const seen: AiRequest[] = [];
    const host = hostAnswering(() => COOP, seen);
    const outcome = await nextAiCollection(host, new InMemoryCatalogue(LIBRARY));
    assert.equal(outcome?.called, `collection ${COOP_KEY}`);
    const lists = await readAiCollections(host);
    assert.deepEqual(lists[COOP_KEY]?.ids, [1, 2, 3, 4], "the invented game matched nothing");
    assert.equal(lists[COOP_KEY]?.name, "Couch co-op classics");
    assert.equal((seen[0] as { searchQuery?: string }).searchQuery, undefined, "searchQuery is for search routes only");
  });

  it("moves to the next theme, and asks a theme again only once its list is old", async () => {
    let clock = Date.parse("2026-11-23T00:00:00Z");
    const now = () => clock;
    const asked: string[] = [];
    const host = hostAnswering((request) => {
      asked.push(JSON.parse(request.messages[1]!.content).request);
      return COOP;
    });
    const catalogue = new InMemoryCatalogue(LIBRARY);
    await nextAiCollection(host, catalogue, now);
    await nextAiCollection(host, catalogue, now);
    assert.equal(asked.length, 2);
    assert.notEqual(asked[0], asked[1]);
    for (let i = 0; i < 20; i += 1) await nextAiCollection(host, catalogue, now);
    assert.equal(await nextAiCollection(host, catalogue, now), null, "every theme answered: nothing due");
    clock += AI_COLLECTION_REFRESH_MS;
    assert.notEqual(await nextAiCollection(host, catalogue, now), null, "a month on, asked again");
  });

  it("keeps a theme with too few matches empty, and waits after no answer", async () => {
    const host = hostAnswering(() => ({ games: [{ title: "Contra", platform: "nes" }] }));
    await nextAiCollection(host, new InMemoryCatalogue(LIBRARY), () => 1_000);
    assert.deepEqual((await readAiCollections(host))[COOP_KEY]?.ids, []);

    const silent = new MemoryHost();
    (silent as unknown as { ai: unknown }).ai = { complete: async () => { throw Object.assign(new Error("timeout"), { code: "timeout" }); } };
    const outcome = await nextAiCollection(silent, new InMemoryCatalogue(LIBRARY), () => 1_000);
    assert.match(outcome?.note ?? "", /15 minutes/);
    assert.ok(Number(await silent.kv.get(AI_WAIT_KEY)) > 1_000);
    assert.equal(await nextAiCollection(silent, new InMemoryCatalogue(LIBRARY), () => 2_000), null, "waits");
  });
});

describe("themed collections tailored to the owner's 1G1R choice", () => {
  it("tells the model the owner's regions and languages, and leaves out a release that suits neither", async () => {
    const seen: AiRequest[] = [];
    const host = hostAnswering(() => ({ games: [{ title: "Contra", platform: "nes" }, { title: "Akumajou Densetsu", platform: "nes" }, { title: "Double Dragon II", platform: "nes" }, { title: "Bubble Bobble", platform: "nes" }, { title: "Battletoads & Double Dragon", platform: "nes" }, { title: "Chip 'n Dale - Rescue Rangers", platform: "nes" }] }), seen);
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["Europe", "USA"], oneGameOneRomLanguages: ["En"] });
    const library = [...LIBRARY, game(6, "Akumajou Densetsu (Japan)", "nes")];
    await nextAiCollection(host, new InMemoryCatalogue(library));
    const asked = JSON.parse(seen[0]!.messages[1]!.content) as { regions?: string[]; languages?: string[] };
    assert.deepEqual(asked.regions, ["Europe", "USA", "World", "UK", "Australia", "Canada"], "the regions in a language the owner reads, in their order");
    assert.deepEqual(asked.languages, ["En"]);
    assert.match(seen[0]!.messages[0]!.content, /in the languages given, and failing that from the regions given/);
    assert.deepEqual((await readAiCollections(host))[COOP_KEY]?.ids, [1, 2, 3, 4, 5], "the Japan-only release is left off");
  });

  it("says nothing of regions with 1G1R off, and keeps every release", async () => {
    const seen: AiRequest[] = [];
    const host = hostAnswering(() => ({ games: [{ title: "Akumajou Densetsu", platform: "nes" }, ...COOP.games] }), seen);
    await nextAiCollection(host, new InMemoryCatalogue([...LIBRARY, game(6, "Akumajou Densetsu (Japan)", "nes")]));
    assert.equal(JSON.parse(seen[0]!.messages[1]!.content).regions, undefined);
    assert.doesNotMatch(seen[0]!.messages[0]!.content, /languages given/);
    assert.ok((await readAiCollections(host))[COOP_KEY]?.ids.includes(6));
  });
});

describe("the owner's own AI collections", () => {
  it("rejects demos, bonus discs, soundtracks, guides, and fan edits while keeping exact retail titles", async () => {
    const library = [
      game(10, "Gran Turismo 2 - Music at the Speed of Sound - The Album (USA)", "psx"),
      game(11, "Gran Turismo 2 (USA)", "psx"),
      game(12, "Resident Evil 4 Bonus Disc (USA)", "ngc"),
      game(13, "Resident Evil 4 (USA)", "ngc"),
      game(14, "The Last of Us - Survival Guide (USA) (PSN)", "ps3"),
      game(15, "Ridge Racer Type 4 Collectors Demo (USA)", "psx"),
      game(16, "Final Fantasy IV - Easy Type (Japan) (En) (vAlpha 1) (RHDN 550)", "snes"),
      game(17, "Chrono Trigger (USA)", "snes"),
      game(18, "Super Metroid (USA)", "snes"),
    ];
    const seen: AiRequest[] = [];
    const host = hostAnswering(
      () => ({
        games: [
          { title: "Gran Turismo 2", platform: "psx" },
          { title: "Resident Evil 4", platform: "ngc" },
          { title: "The Last of Us", platform: "ps3" },
          { title: "Ridge Racer Type 4", platform: "psx" },
          { title: "Final Fantasy IV", platform: "snes" },
          { title: "Chrono Trigger", platform: "snes" },
          { title: "Super Metroid", platform: "snes" },
        ],
      }),
      seen,
    );
    await nextAiCollection(host, new InMemoryCatalogue(library));
    const lists = await readAiCollections(host);
    assert.deepEqual(lists[COOP_KEY]?.ids, [11, 13, 17, 18], "only exact full retail titles match");
    const system = seen[0]!.messages[0]!.content;
    assert.match(system, /full retail games/);
    assert.match(system, /no demos, bonus discs, soundtracks, strategy guides/);
    assert.match(system, /multiple platforms/);
  });

  it("finds a game whose name the library writes its own way", async () => {
    const library = [
      game(20, "God of War - Chains of Olympus (USA) (En,Fr,Es) (v2.00)", "psp"),
      game(21, "Shin Megami Tensei - Persona 3 Portable (USA)", "psp"),
      game(22, "Lumines (USA) (v1.01)", "psp"),
      game(23, "Legend of Heroes, The - Trails in the Sky (USA) (Disc 1)", "psp"),
      game(24, "Ratchet & Clank - Size Matters (USA)", "psp"),
      game(25, "Pokemon - Red Version (USA, Europe) (SGB Enhanced)", "gb"),
      game(26, "Patapon 2 (USA) (En,Fr,Es)", "psp"),
      game(27, "Final Fantasy Tactics - The War of the Lions (USA)", "psp"),
    ];
    const named = ["God of War: Chains of Olympus", "Persona 3 Portable", "The Legend of Heroes: Trails in the Sky", "Ratchet and Clank: Size Matters", "Pokémon Red Version", "Patapon", "Tactics"];
    const host = hostAnswering(() => ({ games: named.map((title) => ({ title, platform: title.startsWith("Pok") ? "gb" : "psp" })) }), []);
    await nextAiCollection(host, new InMemoryCatalogue(library));
    assert.deepEqual((await readAiCollections(host))[COOP_KEY]?.ids, [20, 21, 23, 24, 25], "and not a sequel, or a word of another name");
  });

  it("are asked in the owner's order, under the owner's wording", async () => {
    const asked: string[] = [];
    const host = hostAnswering((request) => {
      asked.push(JSON.parse(request.messages[1]!.content).request);
      return COOP;
    });
    (host as unknown as { settings: unknown }).settings = {
      get: () => ({ aiCollections: [{ name: "games like Double Dragon", ask: "" }, { name: "Best of 1988", ask: "the best games released in 1988" }, ...DEFAULT_AI_COLLECTIONS] }),
    };
    const catalogue = new InMemoryCatalogue(LIBRARY);
    await nextAiCollection(host, catalogue);
    await nextAiCollection(host, catalogue);
    await nextAiCollection(host, catalogue);
    assert.deepEqual(asked, ["games like Double Dragon", "the best games released in 1988", DEFAULT_AI_COLLECTIONS[0]!.ask]);
    const names = Object.values(await readAiCollections(host)).map((list) => list.name);
    assert.ok(names.includes("Games like Double Dragon"));
  });

  it("are the only ones built when the essentials are none", () => {
    const own = { collections: [{ name: "Best of 1988", ask: "best of 1988" }], essentials: "none" as const };
    assert.deepEqual(themesFor([{ slug: "nes", name: "NES", records: 7000 }], own).map((theme) => theme.name), ["Best of 1988"]);
    assert.deepEqual(themesFor([{ slug: "nes", name: "NES", records: 7000 }], { ...own, essentials: "main" }).map((theme) => theme.name), ["Best of 1988", "Essential NES"]);
  });

  it("are read once each, in order, and checked on save", async () => {
    const { configure, dispatch } = await import("../src/plugin.ts");
    configure({ host: new MemoryHost() });
    const { aiCollectionSettings, settingsErrors, MAX_AI_THEMES } = await import("../src/settings.ts");
    const rows = (...names: string[]) => names.map((name) => ({ name, ask: "" }));
    assert.deepEqual(
      aiCollectionSettings({ aiCollections: [...rows("games like Zelda", "Games Like Zelda", "best of 1994"), { name: "", ask: "" }] }).collections.map((row) => row.name),
      ["Games like Zelda", "Best of 1994"],
    );
    assert.deepEqual(aiCollectionSettings({}).collections, DEFAULT_AI_COLLECTIONS, "absent is the ready-made list");
    assert.deepEqual(aiCollectionSettings({ aiCollections: [] }).collections, [], "an emptied list builds none");
    assert.equal(aiCollectionSettings({}).essentials, "none");
    assert.equal(aiCollectionSettings({ aiCollectionsEssentials: "main" }).essentials, "main");
    assert.equal(aiCollectionSettings({ aiCollectionsEssentials: "custom", aiCollectionsEssentialPlatforms: ["SNES", "gba", "snes"] }).essentials, "custom");
    assert.deepEqual(aiCollectionSettings({ aiCollectionsEssentials: "custom", aiCollectionsEssentialPlatforms: ["SNES", "gba", "snes"] }).essentialPlatforms, ["snes", "gba"]);
    assert.match(settingsErrors({ aiCollectionsEssentials: "bogus" }).aiCollectionsEssentials ?? "", /^Choose None, Main platforms/);
    assert.match(settingsErrors({ aiCollectionsEssentialPlatforms: 123 }).aiCollectionsEssentialPlatforms ?? "", /^Choose platforms/);
    assert.equal(settingsErrors({ aiCollectionsEssentials: "custom", aiCollectionsEssentialPlatforms: ["snes"] }).aiCollectionsEssentials, undefined);
    assert.match(settingsErrors({ aiCollections: rows(...Array.from({ length: MAX_AI_THEMES + 1 }, (_, i) => `theme ${i}`)) }).aiCollections ?? "", /^Keep to/);
    assert.match(settingsErrors({ aiCollections: [{ name: "x", ask: "x".repeat(200) }] }).aiCollections ?? "", /characters/);
    assert.match(settingsErrors({ aiCollections: "games like Zelda" }).aiCollections ?? "", /list of collections/);
    assert.equal(settingsErrors({ aiCollections: rows("games like Zelda") }).aiCollections, undefined);
    const optionsResp = await dispatch({ method: "GET", path: "/ether/options/aiCollectionsEssentialPlatforms" });
    assert.equal(optionsResp.status, 200);
    const options = bodyOf(optionsResp) as Array<{ value: string; label: string }>;
    assert.ok(options.some((opt) => opt.value === "snes"), "platform options include snes");

    const host = new MemoryHost();
    host.settings.get = () => ({ platformsLeftOut: ["snes", "nes"], aiCollectionsEssentialPlatforms: ["nes"] });
    configure({ host });
    const offered = (bodyOf(await dispatch({ method: "GET", path: "/ether/options/aiCollectionsEssentialPlatforms" })) as Array<{ value: string }>).map((opt) => opt.value);
    assert.deepEqual([offered.includes("snes"), offered.includes("nes"), offered.includes("gb")], [false, true, true], "one left out is offered only while it is picked");
  });

  it("have every main platform in the catalogue", () => {
    const pinned = new Set(PINNED_PLATFORMS.filter((platform) => platform.url !== null).map((platform) => platform.slug));
    assert.deepEqual(MAIN_ESSENTIAL_PLATFORMS.filter((slug) => !pinned.has(slug)), []);
  });
});

describe("an Ether with no language model", () => {
  /** What Ether's bridge throws for `ErrNotConfigured` (`internal/plugins/hosted.go`): no model, or it is off. */
  function hostWithoutModel(asked: { count: number }): MemoryHost {
    const host = new MemoryHost();
    (host as unknown as { ai: unknown }).ai = {
      complete: async () => {
        asked.count += 1;
        throw Object.assign(new Error("language model is not configured"), { code: "not_configured" });
      },
    };
    return host;
  }

  it("reports nothing, counts nothing against the day, and looks again every quarter hour", async () => {
    const asked = { count: 0 };
    const host = hostWithoutModel(asked);
    const catalogue = new InMemoryCatalogue(LIBRARY);
    const quarter = 15 * 60_000;
    const start = Date.UTC(2026, 11, 27, 1);
    for (let turn = 0; turn < 60; turn += 1) {
      const now = () => start + turn * quarter;
      assert.equal(await aiBudget(host, 50, now()), "open", `turn ${turn}: never backed off or used up`);
      assert.equal(await nextAiCollection(countedHost(host, now), catalogue, now), null, "nothing for the job to say");
      assert.equal(await aiBudget(host, 50, now()), "closed", "and not asked again until then");
    }
    assert.equal(asked.count, 60);
    assert.equal(await aiCallsToday(host, start), 0);
    assert.deepEqual(await readAiCollections(host), {});
  });

  it("fills the shelves on the first look after a model is added", async () => {
    const asked = { count: 0 };
    const host = hostWithoutModel(asked);
    const catalogue = new InMemoryCatalogue(LIBRARY);
    await nextAiCollection(host, catalogue, () => 0);
    (host as unknown as { ai: unknown }).ai = { complete: async () => ({ text: JSON.stringify(COOP) }) };
    assert.equal((await nextAiCollection(host, catalogue, () => 15 * 60_000))?.called, `collection ${COOP_KEY}`);
  });

  it("answers a search that asks a question as an ordinary search", async () => {
    const host = hostWithoutModel({ count: 0 });
    assert.equal(await askForGames(host, new InMemoryCatalogue(LIBRARY), "games like contra", undefined), null);
  });
});
