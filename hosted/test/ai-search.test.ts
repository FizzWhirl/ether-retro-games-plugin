// A search that reads like a question, answered with the owner's model (ether#702).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Game } from "../src/catalogue.ts";
import type { AiAnswer, AiRequest } from "../src/host.ts";
import { looksLikeQuestion, questionPage } from "../src/romm/ai-search.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

function game(id: number, title: string, platformSlug: string, region = "USA"): Game {
  return { id, platformSlug, title, fsName: `${title}.bin`, region, revision: "", parts: [] } as unknown as Game;
}

const LIBRARY = [
  game(1, "Super Mario Bros. (World)", "nes", "World"),
  game(2, "The Legend of Zelda (USA)", "nes"),
  game(3, "Pac-Man (USA)", "atari2600"),
  game(4, "Top Gear (USA)", "snes"),
  game(5, "Super Mario Bros. 3 (USA)", "nes"),
];

function hostAnswering(reply: unknown, seen: AiRequest[] = []): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { ai: unknown }).ai = {
    complete: async (request: AiRequest): Promise<AiAnswer> => {
      seen.push(request);
      return { text: typeof reply === "string" ? reply : JSON.stringify(reply) };
    },
  };
  return host;
}

describe("a search that reads like a question", () => {
  it("is told from a title", () => {
    for (const question of ["most popular games of the 80s", "best RPGs on the SNES", "games like Zelda", "top 10 platformers"]) {
      assert.equal(looksLikeQuestion(question), true, question);
    }
    for (const title of ["Mega Man", "Zelda", "Street Fighter II", "Super Mario Bros."]) {
      assert.equal(looksLikeQuestion(title), false, title);
    }
  });

  it("answers with the games the model names that the library holds, in its order, then the ordinary results", async () => {
    const seen: AiRequest[] = [];
    const host = hostAnswering({ games: [
      { title: "Pac-Man", platform: "atari2600" },
      { title: "Super Mario Bros.", platform: "nes" },
      { title: "A Game Nobody Made", platform: "nes" },
      { title: "The Legend of Zelda", platform: "" },
    ] }, seen);
    const page = await questionPage(host, new InMemoryCatalogue(LIBRARY), { viewer: "1", search: "most popular games of the 80s", offset: 0, limit: 10 });
    assert.deepEqual(page?.items.map((item) => item.id).slice(0, 3), [3, 1, 2], "an invented game matches nothing");
    assert.equal(seen[0]!.searchQuery, "most popular games of the 80s", "the viewer's query is passed for Ether's bound and cache");
    assert.equal(seen[0]!.schema, undefined);
  });

  it("never answers one viewer with the games another may see", async () => {
    const host = hostAnswering({ games: [{ title: "Pac-Man", platform: "" }, { title: "Top Gear", platform: "" }] });
    const ask = (viewer: string, library: Game[]) => questionPage(host, new InMemoryCatalogue(library), { viewer, search: "best games of the arcades", offset: 0, limit: 10 });
    assert.deepEqual((await ask("1", LIBRARY))?.items.map((item) => item.id), [3, 4]);
    const limited = LIBRARY.filter((entry) => entry.platformSlug !== "atari2600");
    assert.deepEqual((await ask("2", limited))?.items.map((item) => item.id), [4]);
  });

  it("prefers a release to a prototype, and USA or World to Europe", async () => {
    const library = [
      game(10, "Final Fantasy III (USA, prototype)", "snes"),
      game(11, "Final Fantasy III (USA)", "snes"),
      game(12, "Terranigma (France)", "snes", "France"),
      game(13, "Terranigma (Europe)", "snes", "Europe"),
    ];
    const host = hostAnswering({ games: [{ title: "Final Fantasy III", platform: "snes" }, { title: "Terranigma", platform: "snes" }] });
    const page = await questionPage(host, new InMemoryCatalogue(library), { viewer: "1", search: "best snes rpgs", offset: 0, limit: 2 });
    assert.deepEqual(page?.items.map((item) => item.id), [11, 13]);
  });

  it("picks by the owner's 1G1R order when 1G1R is on", async () => {
    // Different titles, so 1G1R keeps both entries and the search sees both: the tie-break decides.
    const library = [
      game(20, "Street Fighter II (USA)", "snes"),
      game(21, "Street Fighter II (Europe)", "snes", "Europe"),
    ];
    const reply = { games: [{ title: "Street Fighter II", platform: "snes" }] };
    const off = await questionPage(hostAnswering(reply), new InMemoryCatalogue(library), { viewer: "1", search: "best fighting games ever", offset: 0, limit: 1 });
    assert.deepEqual(off?.items.map((item) => item.id), [20], "1G1R off: USA first");
    const host = hostAnswering(reply);
    (host as unknown as { settings: { get(): unknown } }).settings = {
      get: () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["Europe", "USA"] }),
    };
    const on = await questionPage(host, new InMemoryCatalogue(library), { viewer: "1", search: "best fighting games ever", offset: 0, limit: 1 });
    assert.deepEqual(on?.items.map((item) => item.id), [21], "1G1R on with Europe first: the Europe release");
  });

  it("keeps the client's platform filter", async () => {
    const seen: AiRequest[] = [];
    const host = hostAnswering({ games: [{ title: "Pac-Man", platform: "atari2600" }, { title: "Super Mario Bros.", platform: "nes" }] }, seen);
    const page = await questionPage(host, new InMemoryCatalogue(LIBRARY), { viewer: "1", search: "best games of the 80s", platformSlugs: ["nes"], offset: 0, limit: 10 });
    assert.deepEqual(page?.items.map((item) => item.platformSlug), ["nes"]);
    const told = JSON.parse(seen[0]!.messages[1]!.content) as { platforms: Array<{ slug: string }> };
    assert.deepEqual(told.platforms.map((platform) => platform.slug), ["nes"]);
  });

  it("is the ordinary search when the model cannot answer", async () => {
    const host = new MemoryHost();
    (host as unknown as { ai: unknown }).ai = { complete: async () => { throw Object.assign(new Error("timeout"), { code: "timeout" }); } };
    assert.equal(await questionPage(host, new InMemoryCatalogue(LIBRARY), { viewer: "1", search: "best racing games of the 90s", offset: 0, limit: 10 }), null);
    assert.equal(await questionPage(hostAnswering("I am not sure."), new InMemoryCatalogue(LIBRARY), { viewer: "1", search: "best puzzle games ever", offset: 0, limit: 10 }), null);
  });
});
