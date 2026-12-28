// Retool's clone lists: the parser, the lookup, and the platform map.
//
// These lists carry the grouping our MAME softlists do not: they are hand-curated, so a wrong
// mapping merges two different games and deletes one of them. The fixtures are the real files from
// the upstream repository, so the schema is pinned against data rather than prose.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CLONE_LISTS,
  CLONE_LIST_SOURCE,
  MORE_CLONE_LISTS,
  joinCloneLists,
  cloneListKey,
  cloneListUrl,
  cloneMatcher,
  groupingKey,
  cloneListRef,
  keepCloneListRef,
  loadCloneGroups,
  parseCloneList,
  parseSupported,
  shortName,
  saveCloneList,
} from "../src/sources/clonelists.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";

const FIXTURES = new URL("./fixtures/clonelists/", import.meta.url);
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")) as unknown;

const ATARI = parseCloneList(fixture("atari-atari-2600-no-intro.json"));
const AMIGA = parseCloneList(fixture("commodore-amiga-no-intro.json"));

describe("reading a clone list", () => {
  it("reads the real Atari 2600 list", () => {
    assert.equal(ATARI.name, "Atari - Atari 2600 (No-Intro)");
    assert.ok(ATARI.groups.length > 50, `${ATARI.groups.length} groups`);
    const raiders = ATARI.groups.find((group) => group.group === "Air Raiders");
    assert.ok(raiders, "a curated rename group");
    assert.deepEqual(
      raiders.titles.map((title) => title.term),
      ["Air Raiders", "Bogey Blaster", "Top Gun"],
    );
  });

  it("keeps the curator's priority where the file states one", () => {
    const tron = ATARI.groups.find((group) => group.group === "Adventures of TRON");
    assert.ok(tron);
    assert.equal(tron.titles[0]?.priority, null, "the first has none");
    // The real file marks one with a priority; keep it rather than inventing an order.
    const marked = ATARI.groups.flatMap((group) => group.titles).filter((title) => title.priority !== null);
    assert.ok(marked.length > 0, "the fixture does contain priorities");
  });

  it("drops a group of one that says nothing more", () => {
    // It would add a mapping to itself and inflate every count.
    for (const group of [...ATARI.groups, ...AMIGA.groups]) {
      assert.ok(group.titles.length > 1 || group.editions !== undefined || group.titles[0]!.rules !== undefined, `${group.group} has ${group.titles.length}`);
    }
    assert.ok(ATARI.groups.some((group) => group.titles.length === 1), "one with a complete edition is kept");
  });

  it("refuses a document it does not recognise instead of returning nothing", () => {
    // A silent empty list would quietly disable grouping for a platform and look like success.
    assert.throws(() => parseCloneList(null), /must be an object/);
    assert.throws(() => parseCloneList({}), /variants/);
    assert.throws(() => parseCloneList({ variants: "nope" }), /variants/);
  });
});

describe("the grouping lookup", () => {
  it("maps every variant of a group to the group's own name", () => {
    const match = cloneMatcher(ATARI);
    const key = groupingKey("Air Raiders");
    assert.equal(match("Bogey Blaster (USA)"), key);
    assert.equal(match("Top Gun (USA)"), key);
    // The canonical name maps to itself, or it would key differently from its own variants and
    // nothing would merge.
    assert.equal(match("Air Raiders (USA)"), key);
    // And a title in no group matches nothing.
    assert.equal(match("Some Unrelated Game (USA)"), null);
  });

  it("folds case and punctuation, so one spelling cannot miss", () => {
    assert.equal(groupingKey("Air-Sea Battle ~ Target Fun"), "air sea battle target fun");
    assert.equal(groupingKey("Air Raiders"), "air raiders");
    const match = cloneMatcher(ATARI);
    assert.equal(match("Air-Sea Battle (USA)"), groupingKey("Air-Sea Battle ~ Target Fun"));
  });

  it("does not fold a region tag away", () => {
    // The caller strips qualifiers before asking; folding them here would put `Tetris (World)` and
    // `Tetris 2` in one group.
    assert.notEqual(groupingKey("Tetris (World)"), groupingKey("Tetris 2"));
  });

  it("reports the real Amiga list as offering nothing, because it does", () => {
    // The file has two entries and **both are single-title groups**, so neither states a merge and
    // both are dropped. That is the honest coverage for a set that has no regional variants — and
    // it is why a fetched list must never be assumed to have content.
    assert.equal(AMIGA.name, "Commodore - Amiga (No-Intro)");
    assert.equal(AMIGA.groups.length, 0, "two entries, no multi-title groups");
    assert.equal(cloneMatcher(AMIGA)("Anything (USA)"), null);
  });
});

describe("what a list says beside its groups", () => {
  const variant = (group: string, titles: unknown[], more: object = {}) => ({ group, titles, ...more });
  const matcherOf = (variants: unknown[], extra: object = {}) => cloneMatcher({ ...parseCloneList({ variants }), ...extra });

  it("reads the filters that move a release, and drops those with a condition it does not know", () => {
    const filters = [
      { conditions: { matchRegions: ["Japan"] }, results: { group: "Two" } },
      { conditions: { matchRegions: ["Japan"], regionOrder: { higherRegions: ["Japan"], lowerRegions: ["USA"] } }, results: { group: "Three" } },
      { conditions: { matchString: "Beta" }, results: { categories: ["Preproduction"] } },
      { conditions: {}, results: { group: "Everything" } },
    ];
    const list = parseCloneList({ variants: [variant("One", [{ searchTerm: "One", filters }])] });
    assert.deepEqual(list.groups, [{ group: "One", titles: [{ term: "One", priority: null, nameType: "short", rules: [{ regions: ["Japan"], group: "Two" }] }] }]);
  });

  it("moves a release only when every condition is met", () => {
    const filters = [{ conditions: { matchRegions: ["Europe"], matchLanguages: ["De", "En"], matchString: "\\(Beta" }, results: { group: "Other Game" } }];
    const match = matcherOf([variant("Game", [{ searchTerm: "Game", filters }])], { languages: { "Game (Europe) (Beta)": "En,De" } });
    assert.deepEqual(match.movedTo!("Game (Europe) (En,De) (Beta 1)"), { group: "other game", name: "Other Game" });
    assert.deepEqual(match.movedTo!("Game (Europe) (Beta)"), { group: "other game", name: "Other Game" }, "languages from the metadata");
    assert.equal(match.movedTo!("Game (USA) (En,De) (Beta 1)"), null);
    assert.equal(match.movedTo!("Game (Europe) (En) (Beta 1)"), null, "all of the languages, as retool reads it");
    assert.equal(match.movedTo!("Game (Europe) (En,De)"), null);
    assert.equal(match.movedTo!("Another (Europe) (En,De) (Beta 1)"), null);
  });

  it("moves a translation with the release it is of, and keeps a tagged group a game of its own", () => {
    const filters = [{ conditions: { matchRegions: ["Japan"] }, results: { group: "King's Field (Japan)" } }];
    const match = matcherOf([variant("King's Field", [{ searchTerm: "King's Field", filters }])]);
    const alone = { group: "king s field japan", name: null };
    assert.deepEqual(match.movedTo!("King's Field (Japan)"), alone);
    for (const tag of ["[T-En by Somebody v1.0]", "[T+Eng1.0_Somebody] [bug fix]", "[tr en]", "[Undub]"]) assert.deepEqual(match.movedTo!(`King's Field (Japan) ${tag}`), alone, tag);
  });

  it("knows a complete edition, and by its tag where only that tells it apart", () => {
    const match = matcherOf([
      variant("Toy", [{ searchTerm: "Toy" }], { supersets: [{ searchTerm: "Toy (Special Edition)" }, { searchTerm: "Toy Deluxe (Disc 1)", priority: 2 }] }),
      variant("Toy Two", [], { supersets: [{ searchTerm: "Toy Deluxe" }] }),
    ]);
    assert.equal(match.completes!("Toy (USA)"), null);
    assert.deepEqual(match.completes!("Toy (USA) (Special Edition)"), { groups: ["toy"], names: ["Toy Deluxe (Disc 1)"] });
    assert.deepEqual(match.completes!("Toy Deluxe (Europe)"), { groups: ["toy", "toy two"], names: [] });
    assert.equal(match("Toy Two (USA)"), "toy two", "a variant that names no title is the game it is named for");
    const marked = matcherOf([
      variant("Race", [{ searchTerm: "Race", filters: [{ conditions: { matchRegions: ["Japan"] }, results: { superset: true } }] }]),
      variant("Kart", [], { supersets: [{ searchTerm: "Kart (?:GOTY|Gold)", nameType: "regex" }] }),
    ]);
    assert.deepEqual(marked.completes!("Race (Japan)"), { groups: [], names: [] }, "one its own title marks");
    assert.equal(marked.completes!("Race (USA)"), null);
    assert.deepEqual(marked.completes!("Kart GOTY")?.groups, ["kart"], "a pattern");
  });

  it("knows a supported release by its file, or by its name without the disc", () => {
    const supported = parseSupported({ retroachievements: [{ name: "Cart (USA)", sha1: "A".repeat(40) }, { name: "Discs (USA) (Disc 1)", sha1: "" }, null] });
    const match = matcherOf([], { supported });
    assert.ok(match.supports!([], ["a".repeat(40)]));
    assert.ok(match.supports!(["Discs (USA)"], []));
    assert.ok(match.supports!(["Discs (USA) (Disc 2)"], []));
    assert.ok(!match.supports!(["Cart (Europe)"], ["b".repeat(40)]));
    assert.deepEqual(parseSupported(null), []);
  });
});

describe("the commit the lists are read from", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";

  it("is this plugin's own until a catalogue names one", async () => {
    const { kv } = new MemoryHost();
    assert.match(CLONE_LIST_SOURCE.ref, /^[0-9a-f]{40}$/, "a commit, not a branch");
    assert.equal(await cloneListRef(kv), CLONE_LIST_SOURCE.ref);
    await keepCloneListRef(kv, commit);
    assert.equal(await cloneListRef(kv), commit);
    await keepCloneListRef(kv, undefined);
    assert.equal(await cloneListRef(kv), commit, "an older build, which names none, changes nothing");
  });

  it("is only ever a commit", async () => {
    const { kv } = new MemoryHost();
    for (const bad of ["main", `${commit}/../..`, "", 7, null]) await keepCloneListRef(kv, bad);
    assert.equal(await cloneListRef(kv), CLONE_LIST_SOURCE.ref);
  });
});

describe("where the lists live", () => {
  it("builds a raw URL that needs no session", () => {
    // The whole point of this source: one GET, no CSRF, no rate ceiling to trip, no ZIP to open.
    assert.equal(
      cloneListUrl({ folder: "clonelists", name: "Commodore - Amiga (No-Intro)" }, CLONE_LIST_SOURCE.ref),
      `https://raw.githubusercontent.com/${CLONE_LIST_SOURCE.repo}/${CLONE_LIST_SOURCE.ref}/clonelists/Commodore%20-%20Amiga%20(No-Intro).json`,
    );
  });

  it("records the licence, because the data is redistributed by reference", () => {
    assert.equal(CLONE_LIST_SOURCE.licence, "BSD-3-Clause");
  });

  it("maps only platforms whose list exists", () => {
    // A mapping to a name the repository does not have would 404 on every fetch and read as
    // "this platform has no clones" — a silent regression that looks like a data gap.
    assert.ok(Object.is(CLONE_LISTS.amiga, "Commodore - Amiga (No-Intro)"));
    assert.ok(Object.is(CLONE_LISTS.ps2, "Sony - PlayStation 2 (Redump)"));
    assert.equal(CLONE_LISTS["atari-st"], undefined, "no such file upstream");
    assert.equal(CLONE_LISTS.acpc, undefined, "no such file upstream");
    const upstream = new Set((JSON.parse(readFileSync(new URL("./fixtures/retool-clonelists.json", import.meta.url), "utf8")) as { lists: string[] }).lists);
    for (const name of [...Object.values(CLONE_LISTS), ...Object.values(MORE_CLONE_LISTS).flat()]) {
      assert.ok(upstream.has(name), `${name} is one of retool's lists`);
    }
    for (const slug of Object.keys(MORE_CLONE_LISTS)) assert.ok(CLONE_LISTS[slug], `${slug} has a list of its own first`);
  });

  it("joins a platform's lists into one", () => {
    const one = { name: "A", lastUpdated: "2026-01-01", groups: [{ group: "X", titles: [] }] };
    const two = { name: "B", lastUpdated: "2026-02-01", groups: [{ group: "Y", titles: [] }] };
    const joined = joinCloneLists([one, two]);
    assert.deepEqual(joined.groups.map((group) => group.group), ["X", "Y"]);
    assert.equal(joined.lastUpdated, "2026-02-01");
  });
});

describe("caching a list", () => {
  it("round-trips through the blob cache with only a reference in KV", async () => {
    // KV was measured at 49.26 MiB of a 50 MiB budget, so an 11 KiB list does not belong there —
    // the reference does.
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "clonelist-test");
    await saveCloneList(host.kv, blobs, "atari2600", ATARI);

    const stored = await host.kv.get(cloneListKey("atari2600"));
    assert.ok(stored);
    assert.match(stored, /^blob:[0-9a-f]{64}$/, `KV must hold a reference, got ${stored?.slice(0, 40)}`);

    const groups = await loadCloneGroups(host.kv, blobs, "atari2600");
    assert.ok(groups);
    assert.equal(groups("Bogey Blaster (USA)"), groupingKey("Air Raiders"));
  });

  it("reports a missing list as null, not as an empty grouping", async () => {
    // The two mean different things to a caller deciding whether to retry, and conflating them turns
    // a broken fetch into "this platform has no clones" permanently.
    const host = new MemoryHost();
    assert.equal(await loadCloneGroups(host.kv, new BlobStore(host, "clonelist-test"), "gb"), null);
  });

  it("reports a reference with no readable blob as null", async () => {
    const host = new MemoryHost();
    await host.kv.put(cloneListKey("gb"), `blob:${"0".repeat(64)}`);
    assert.equal(await loadCloneGroups(host.kv, new BlobStore(host, "clonelist-test"), "gb"), null);
  });

  it("reports a corrupt list as null rather than throwing at publish time", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "clonelist-test");
    const ref = await blobs.put("bad.json", new TextEncoder().encode("{not json"));
    await host.kv.put(cloneListKey("gb"), ref);
    assert.equal(await loadCloneGroups(host.kv, blobs, "gb"), null);
  });
});

describe("the four name types", () => {
  // Measured across eight real lists: 10,198 `short`, 6 `regex`, 3 `regionFree`, 0 `full`. Rare is
  // not harmless — comparing a `regex` term as a literal matches nothing, and the group silently
  // loses a member.
  function listWith(titles: Array<{ searchTerm: string; nameType?: string }>, group = "Group Name") {
    return cloneMatcher(
      parseCloneList({
        description: { name: "fixture" },
        variants: [{ group, titles }],
      }),
    );
  }

  it("matches `short` by stripping every parenthetical", () => {
    // The catalogue says `Bogey Blaster (USA)`; the list says `Bogey Blaster`.
    const match = listWith([{ searchTerm: "Group Name" }, { searchTerm: "Bogey Blaster" }]);
    assert.equal(match("Bogey Blaster (USA)"), shortName("Group Name"));
    assert.equal(match("Bogey Blaster (Europe) (En,Fr)"), shortName("Group Name"));
  });

  it("matches `full` exactly, and case-sensitively", () => {
    const match = listWith([
      { searchTerm: "Group Name" },
      { searchTerm: "Exact Title (USA)", nameType: "full" },
    ]);
    assert.equal(match("Exact Title (USA)"), shortName("Group Name"));
    assert.equal(match("Exact Title (Europe)"), null);
    assert.equal(match("exact title (usa)"), null, "case matters for a literal");
  });

  it("matches `regex` as a whole string, not a substring", () => {
    const match = listWith([
      { searchTerm: "Group Name" },
      { searchTerm: "Foo \\(Vol\\. [0-9]+\\)", nameType: "regex" },
    ]);
    assert.equal(match("Foo (Vol. 2)"), shortName("Group Name"));
    assert.equal(match("Foo (Vol. 22) (USA)"), null, "the pattern must match the whole name");
    assert.equal(match("Bar (Vol. 2)"), null);
  });

  it("matches `regionFree` by dropping only region and language groups", () => {
    const match = listWith([
      { searchTerm: "Group Name" },
      { searchTerm: "Same Game (Rev 1)", nameType: "regionFree" },
    ]);
    // Region and language go; revision stays, because that is a different pressing.
    assert.equal(match("Same Game (USA) (Rev 1)"), shortName("Group Name"));
    assert.equal(match("Same Game (Europe) (En,Fr) (Rev 1)"), shortName("Group Name"));
    assert.equal(match("Same Game (Rev 2)"), null, "a revision is kept by region-free");
  });

  it("treats an unknown nameType as `short`, never as an exact match", () => {
    // A typo must not silently become the strictest comparison.
    const match = listWith([{ searchTerm: "Group Name" }, { searchTerm: "Some Game (USA)", nameType: "bogus" }]);
    assert.equal(match("Some Game (Europe)"), shortName("Group Name"));
  });

  it("survives a malformed regex rather than throwing at publish time", () => {
    const match = listWith([{ searchTerm: "Group Name" }, { searchTerm: "Foo (", nameType: "regex" }]);
    assert.equal(match("Foo ("), null);
  });

  it("prefers the more specific match when several could fire", () => {
    // `short` folds distinct names together, so a literal or regex that also matches must win.
    const match = cloneMatcher(
      parseCloneList({
        description: { name: "fixture" },
        variants: [
          { group: "Loose Group", titles: [{ searchTerm: "Loose Group" }, { searchTerm: "Forest" }] },
          {
            group: "Precise Group",
            titles: [{ searchTerm: "Precise Group" }, { searchTerm: "Forest (One Player)", nameType: "full" }],
          },
        ],
      }),
    );
    // Both could match through `short`; the exact literal is the more specific claim.
    assert.equal(match("Forest (One Player)"), shortName("Precise Group"));
    // And a name only the loose group covers still matches it.
    assert.equal(match("Forest (Two Player)"), shortName("Loose Group"));
  });
});
