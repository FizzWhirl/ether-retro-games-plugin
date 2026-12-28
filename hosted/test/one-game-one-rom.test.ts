// 1G1R: one game, one ROM.
//
// The properties worth pinning are the ones that decide a library: a group collapses to exactly
// one entry, the region the operator ranked first wins, a group with no ranked region keeps one
// member rather than vanishing, and an unchanged input always produces the same winner.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_REGIONS,
  chooseOneGameOneRom,
  fanLanguage,
  groupKeysOf,
  oneGameOneRom,
  oneGameOneRomFacts,
  preferEditions,
  preferSourced,
  rankOf,
  revisionNumber,
  selectionFingerprint,
  translationLanguage,
  selectionFrom,
  suitsSelection,
  type OneGameOneRom,
  type OneGameOneRomCandidate,
} from "../src/intake/one-game-one-rom.ts";
import { HASHEOUS_GROUP } from "../src/sources/hasheous.ts";
import { languagesIn } from "../src/sources/titles.ts";
import { cloneMatcher, parseCloneList, parseSupported, type CloneMatcher } from "../src/sources/clonelists.ts";

const ON = { enabled: true, regions: DEFAULT_REGIONS, languages: [] };

function game(id: number, title: string): OneGameOneRomCandidate {
  return { id, title };
}

describe("the 1G1R setting", () => {
  it("is off unless the operator explicitly turned it on", () => {
    // The default has to be off: turning it on deletes items, and an update that silently
    // shrank someone's library would be indefensible.
    assert.equal(selectionFrom(undefined).enabled, false);
    assert.equal(selectionFrom({}).enabled, false);
    assert.equal(selectionFrom({ oneGameOneRom: {} }).enabled, false);
    assert.equal(selectionFrom({ oneGameOneRom: { enabled: "true" } }).enabled, false);
    assert.equal(selectionFrom({ oneGameOneRom: { enabled: false } }).enabled, false);
    assert.equal(selectionFrom({ oneGameOneRom: { enabled: true } }).enabled, true);
  });

  it("falls back to the default order when the list is empty or malformed", () => {
    assert.deepEqual(selectionFrom({ oneGameOneRom: { enabled: true } }).regions, DEFAULT_REGIONS);
    assert.deepEqual(
      selectionFrom({ oneGameOneRom: { enabled: true, regions: [] } }).regions,
      DEFAULT_REGIONS,
    );
    assert.deepEqual(
      selectionFrom({ oneGameOneRom: { enabled: true, regions: [1, null, "  "] } }).regions,
      DEFAULT_REGIONS,
    );
  });

  it("de-duplicates regions case-insensitively, keeping the operator's order", () => {
    // `usa` and `USA` are one preference; keeping both would leave the second unreachable.
    const selection = selectionFrom({
      oneGameOneRom: { enabled: true, regions: ["Japan", "usa", "USA", "Europe"], languages: [] },
    });
    assert.deepEqual(selection.regions.slice(0, 4), ["Japan", "usa", "Europe", "World"], "the rest follow in the default order");
    assert.equal(selection.regions.length, DEFAULT_REGIONS.length);
  });

  it("fingerprints the selection so a toggle cannot be skipped as unchanged", () => {
    assert.equal(selectionFingerprint({ enabled: false, regions: DEFAULT_REGIONS, languages: [] }), "off:fw1:kinds=fix,translation");
    assert.equal(
      selectionFingerprint({ enabled: true, regions: ["USA", "Japan"], languages: [] }),
      "on:r30:usa|japan:lang::fw1:kinds=fix,translation",
    );
    // The kinds of release listed are part of it, with 1G1R on or off (ADR-0076).
    assert.equal(
      selectionFingerprint({ enabled: false, regions: DEFAULT_REGIONS, languages: [], listed: new Set(["hack"] as const) }),
      "off:fw1:kinds=hack",
    );
    // Case is not a difference the operator made.
    assert.equal(
      selectionFingerprint({ enabled: true, regions: ["usa", "Japan"], languages: [] }),
      selectionFingerprint({ enabled: true, regions: ["USA", "Japan"], languages: [] }),
    );
  });
});

describe("reading a DAT's language tags", () => {
  it("reads a language list and nothing else", () => {
    // The tag is the only language information a DAT publishes.
    assert.deepEqual(languagesIn("Virtuoso (Europe) (En,Fr,De)"), ["En", "Fr", "De"]);
    assert.deepEqual(languagesIn("Tetris (World) (En)"), ["En"]);
    assert.deepEqual(languagesIn("Tetris (World)"), []);
    // A region list is not a language list, even though both are comma-separated.
    assert.deepEqual(languagesIn("Tetris (Europe, USA)"), []);
    // `UK` is a *region* in Acorn and Amiga sets, not Ukrainian. Matching two-letter codes by
    // shape would have ranked British releases as foreign.
    assert.deepEqual(languagesIn("Elite (UK)"), []);
    assert.deepEqual(languagesIn("Elite (Europe) (En,Fr) (Rev 1)"), ["En", "Fr"]);
  });
});

describe("language preference", () => {
  const EN = { enabled: true, regions: DEFAULT_REGIONS, languages: ["En"] };

  it("never outranks region: the region order decides first (owner, 2026-12-14)", () => {
    const games = [game(1, "Virtuoso (USA)"), game(2, "Virtuoso (Europe) (En,Fr,De)")];
    assert.equal(oneGameOneRom(games, EN)[0]?.id, 1);
  });

  it("breaks a tie within a region for the release in a language the owner reads", () => {
    const games = [game(1, "Virtuoso (Europe) (Fr,De)"), game(2, "Virtuoso (Europe) (En,Fr)")];
    assert.equal(oneGameOneRom(games, EN)[0]?.id, 2);
  });

  it("lets region decide when both have the preferred language", () => {
    // Both carry En, so the language rank ties and the next rank is the one that matters — this is
    // what stops a preference from overriding the region list the operator already set.
    const games = [game(1, "Virtuoso (Japan) (En)"), game(2, "Virtuoso (USA) (En)")];
    assert.equal(oneGameOneRom(games, EN)[0]?.id, 2);
  });

  it("keeps the region winner when no language is preferred", () => {
    // Empty by default, and it must not reorder an existing library: with no preference the
    // tagged Europe release does not beat the USA one.
    const games = [game(1, "Virtuoso (USA)"), game(2, "Virtuoso (Europe) (En,Fr,De)")];
    assert.equal(oneGameOneRom(games, ON)[0]?.id, 1);
  });

  it("still keeps one member when a group has no preferred language at all", () => {
    const games = [game(1, "Virtuoso (Japan) (Ja)"), game(2, "Virtuoso (Germany) (De)")];
    assert.equal(oneGameOneRom(games, EN).length, 1);
  });

  it("is part of the fingerprint, so changing it republishes", () => {
    // A setting the publisher does not see is a setting that does nothing.
    assert.notEqual(
      selectionFingerprint({ enabled: true, regions: DEFAULT_REGIONS, languages: [] }),
      selectionFingerprint(EN),
    );
    assert.equal(
      selectionFingerprint({ enabled: true, regions: DEFAULT_REGIONS, languages: ["en"] }),
      selectionFingerprint(EN),
    );
  });

  it("normalises what an operator types", () => {
    const parsed = selectionFrom({
      oneGameOneRom: { enabled: true, languages: ["en", "FR", " ", "En"] },
    });
    assert.deepEqual(parsed.languages, ["En", "Fr"]);
  });
});

describe("a curated clone list", () => {
  // Built through the real producer, not hand-written, so the contract that a group's own name maps
  // to itself is exercised rather than restated — hand-building it hid that bug once already.
  const raiders = cloneMatcher(
    parseCloneList({
      description: { name: "fixture" },
      variants: [
        {
          group: "Air Raiders",
          titles: [{ searchTerm: "Air Raiders" }, { searchTerm: "Bogey Blaster" }, { searchTerm: "Top Gun" }],
        },
      ],
    }),
  );

  it("merges names no title parsing could connect", () => {
    // The measured case from the real Atari 2600 list: `Bogey Blaster` and `Top Gun` are one game.
    const groups = raiders;
    const games = [game(1, "Air Raiders (USA)"), game(2, "Bogey Blaster (USA)"), game(3, "Top Gun (USA)")];
    const kept = oneGameOneRom(games, ON, groups);
    assert.equal(kept.length, 1, JSON.stringify(kept.map((only) => only.title)));
    assert.equal(kept[0]?.id, 1, "and the group's own name wins on region rank, then id");
  });

  it("puts a release the list makes an exception of with the game it is", () => {
    const exception = (group: string, region: string, moved: string) => ({
      group,
      titles: [{ searchTerm: group, filters: [{ conditions: { matchRegions: [region] }, results: { group: moved } }] }],
    });
    const list = cloneMatcher(
      parseCloneList({
        variants: [
          exception("Adventures of Lolo", "Japan", "Adventures of Lolo 2"),
          exception("King's Field", "Japan", "King's Field (Japan)"),
          exception("King's Field II", "Japan", "King's Field"),
          exception("Donkey Kong Land", "Japan", "Donkey Kong Land 2"),
          exception("Gadget Racers", "Europe", "Shifting Gears - Road Trip"),
        ],
      }),
    );
    const groupsOf = (...titles: string[]): string[][] => {
      const games = titles.map((title, at) => game(at + 1, title));
      const groups = new Map<number, number[]>();
      const kept = chooseOneGameOneRom(games.map((one) => groupKeysOf(one, list)), () => null, (at) => rankOf(games[at]!, ON), undefined, undefined, groups);
      return kept.map((at) => (groups.get(at) ?? [at]).map((member) => titles[member]!).sort());
    };
    assert.deepEqual(groupsOf("Adventures of Lolo (USA)", "Adventures of Lolo (Japan) (En)", "Adventures of Lolo 2 (USA)"), [
      ["Adventures of Lolo (USA)"],
      ["Adventures of Lolo (Japan) (En)", "Adventures of Lolo 2 (USA)"],
    ]);
    assert.deepEqual(groupsOf("King's Field (USA)", "King's Field (Japan)", "King's Field II (Japan)", "King's Field II (USA)"), [
      ["King's Field (USA)", "King's Field II (Japan)"],
      ["King's Field (Japan)"],
      ["King's Field II (USA)"],
    ]);
    assert.deepEqual(groupsOf("Donkey Kong Land (USA, Europe)", "Donkey Kong Land (Japan)"), [["Donkey Kong Land (USA, Europe)"], ["Donkey Kong Land (Japan)"]]);
    assert.deepEqual(groupsOf("Gadget Racers (USA)", "Gadget Racers (Europe)"), [["Gadget Racers (USA)"], ["Gadget Racers (Europe)"]]);
    // Nothing that went by the name joins it back: a set filed under it, or its own file's name.
    const filed = { ...game(9, "Donkey Kong Land (Japan)"), setName: `${HASHEOUS_GROUP}Donkey Kong Land`, parts: [{ rom: "Donkey Kong Land (Japan).gb", size: 1 }] };
    assert.deepEqual(groupKeysOf(filed, list), groupKeysOf(game(9, "Donkey Kong Land (Japan)"), list));
    assert.deepEqual(groupKeysOf({ ...filed, title: "Donkey Kong Land" }, list), groupKeysOf(filed, list), "its file says the region its title does not");
  });

  it("reads an exception's languages from the file's name when the title leaves them out", () => {
    const filters = [{ conditions: { matchLanguages: ["Fr", "Nl"] }, results: { group: "Trainer - Math Edition" } }];
    const list = cloneMatcher(parseCloneList({ variants: [{ group: "Trainer", titles: [{ searchTerm: "Trainer", filters }] }] }));
    const release = (file: string) => groupKeysOf({ ...game(1, "Trainer (Europe)"), parts: [{ rom: file, size: 1 }] }, list)[0];
    assert.equal(release("Trainer (Europe) (Fr,Nl,Sv).nds"), "group:trainer math edition");
    assert.notEqual(release("Trainer (Europe) (En,De).nds"), "group:trainer math edition");
  });

  it("knows a supported release by a file's checksum, or by its file's name", () => {
    const sha1 = "ab".repeat(20);
    const list = cloneMatcher({ ...parseCloneList({ variants: [] }), supported: parseSupported({ retroachievements: [{ name: "x", sha1 }, { name: "Discs (USA) (Rev 1) (Disc 1)", sha1: "" }] }) });
    const kept = (...parts: Array<{ rom: string; sha1?: string }>) =>
      oneGameOneRom(parts.map((part, at) => ({ ...game(at + 1, "Game (USA)"), parts: [{ size: 1, ...part }] })), ON, list).map((one) => one.id);
    assert.deepEqual(kept({ rom: "a.gb" }, { rom: "b.gb", sha1 }), [2]);
    assert.deepEqual(kept({ rom: "Discs (USA) (Disc 1).cue" }, { rom: "Discs (USA) (Rev 1) (Disc 1).cue" }), [2]);
  });

  it("prefers the release RetroAchievements supports, but never over language or region", () => {
    const list = cloneMatcher({ ...parseCloneList({ variants: [] }), supported: ["Game (USA)", "Other (Japan)", "Third (Europe)"] });
    const keptOf = (...titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), ON, list).map((one) => one.title);
    assert.deepEqual(keptOf("Game (USA) (Rev 2)", "Game (USA)"), ["Game (USA)"], "not the newest revision");
    assert.deepEqual(keptOf("Other (USA)", "Other (Japan)"), ["Other (USA)"]);
    assert.deepEqual(keptOf("Third (USA)", "Third (Europe)"), ["Third (USA)"]);
  });

  describe("a complete edition", () => {
    const list = cloneMatcher(
      parseCloneList({
        variants: [
          { group: "Sun", titles: [{ searchTerm: "Sun" }], supersets: [{ searchTerm: "Ultra Sun" }] },
          { group: "Moon", titles: [{ searchTerm: "Moon" }], supersets: [{ searchTerm: "Ultra Sun" }] },
          { group: "Toy", titles: [{ searchTerm: "Toy" }], supersets: [{ searchTerm: "Toy (Special Edition)" }] },
          { group: "Quest", titles: [{ searchTerm: "Quest" }], supersets: [{ searchTerm: "Quest Gold" }, { searchTerm: "Quest Silver", priority: 2 }] },
          // Two that hold each other, which no list should say.
          { group: "Yin", titles: [{ searchTerm: "Yin" }], supersets: [{ searchTerm: "Yang" }] },
          { group: "Yang", titles: [{ searchTerm: "Yang" }], supersets: [{ searchTerm: "Yin" }] },
        ],
      }),
    );
    const complete = selectionFrom({ oneGameOneRom: { enabled: true, languages: ["En"], preferComplete: true } });
    const keptOf = (selection: OneGameOneRom, ...titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), selection, list).map((one) => one.title);

    it("is another game unless the owner prefers it", () => {
      const off = selectionFrom({ oneGameOneRom: { enabled: true, languages: ["En"] } });
      assert.deepEqual(keptOf(off, "Sun (USA)", "Moon (USA)", "Ultra Sun (USA)"), ["Sun (USA)", "Moon (USA)", "Ultra Sun (USA)"]);
      assert.deepEqual(keptOf(off, "Toy (USA)", "Toy (USA) (Special Edition)"), ["Toy (USA)"]);
      assert.notEqual(selectionFingerprint(off), selectionFingerprint(complete), "so a change republishes");
    });

    it("stands for every game it holds", () => {
      assert.deepEqual(keptOf(complete, "Sun (USA)", "Moon (USA)", "Ultra Sun (USA)", "Star (USA)"), ["Ultra Sun (USA)", "Star (USA)"]);
      assert.deepEqual(keptOf(complete, "Toy (USA)", "Toy (USA) (Special Edition)"), ["Toy (USA) (Special Edition)"]);
      assert.deepEqual(keptOf(complete, "Quest (USA)", "Quest Gold (Europe)", "Quest Silver (USA)"), ["Quest Gold (Europe)"], "the curator's first choice, from any region");
    });

    it("never costs the owner a game they can read, nor both of a pair", () => {
      assert.deepEqual(keptOf(complete, "Sun (USA)", "Moon (USA)", "Ultra Sun (Japan)"), ["Sun (USA)", "Moon (USA)", "Ultra Sun (Japan)"]);
      assert.deepEqual(keptOf(complete, "Sun (USA)", "Ultra Sun (USA) (Beta)"), ["Sun (USA)", "Ultra Sun (USA) (Beta)"]);
      assert.equal(keptOf(complete, "Yin (USA)", "Yang (USA)").length, 1);
    });

    it("is compared in each thing by itself: an edition nobody can read never stands for a prototype they can", () => {
      const readable = selectionFrom({ oneGameOneRom: { enabled: true, languages: ["En"], preferComplete: true, readableOnly: true } });
      assert.deepEqual(keptOf(readable, "Sun (USA) (Proto)", "Ultra Sun (Japan)"), ["Sun (USA) (Proto)"]);
    });

    it("replaces nothing when no source holds it, or when only the game is known to be held", () => {
      const facts = ["Sun (USA)", "Ultra Sun (USA)"].map((title, at) => oneGameOneRomFacts(game(at + 1, title), complete, list));
      assert.deepEqual(preferEditions([0, 1], new Map(), (at) => facts[at]!, () => true), [1]);
      assert.deepEqual(preferEditions([0, 1], new Map(), (at) => facts[at]!, () => false), [0, 1]);
      assert.deepEqual(preferEditions([0, 1], new Map(), (at) => facts[at]!, () => null), [1], "not known to be missing");
      assert.deepEqual(preferEditions([0, 1], new Map(), (at) => facts[at]!, (at) => (at === 0 ? true : null)), [0, 1]);
    });
  });

  it("loses to the DAT's own parent field", () => {
    // A DAT that publishes `cloneof` is the authority; a curated list is a supplement for the
    // platforms that publish none.
    const groups = () => "other";
    const games = [
      { id: 1, title: "The Addams Family (Europe)", setName: "addfam" },
      { id: 2, title: "The Addams Family (USA)", setName: "addfamu", cloneOf: "addfam" },
    ];
    const kept = oneGameOneRom(games, ON, groups);
    assert.equal(kept.length, 1, "cloneOf grouped them, not the list");
    assert.equal(kept[0]?.id, 2);
  });

  it("changes nothing when no list is supplied", () => {
    const games = [game(1, "Air Raiders (USA)"), game(2, "Bogey Blaster (USA)")];
    assert.equal(oneGameOneRom(games, ON).length, 2);
    assert.equal(oneGameOneRom(games, ON, () => null).length, 2, "an empty list merges nothing");
  });

  it("still keeps one member when a group is named only by the list", () => {
    const groups = raiders;
    // None of these carry a region, so the region rank ties and the id decides — but exactly one
    // entry survives, which is the whole point.
    const games = [game(5, "Air Raiders"), game(6, "Bogey Blaster"), game(7, "Top Gun")];
    assert.equal(oneGameOneRom(games, ON, groups).length, 1);
  });
});

describe("dump quality", () => {
  function marked(id: number, title: string, status: string): OneGameOneRomCandidate {
    return { id, title, status };
  }

  it("prefers a verified dump over an unknown one in the same region", () => {
    // ADR-0012 specified this tie-break and the code ignored it, so a baddump could win.
    const games = [marked(1, "Tetris (USA)", "baddump"), marked(2, "Tetris (USA)", "verified")];
    assert.equal(oneGameOneRom(games, ON)[0]?.id, 2);
  });

  it("prefers a verified dump over a good one", () => {
    const games = [marked(1, "Tetris (USA)", "good"), marked(2, "Tetris (USA)", "verified")];
    assert.equal(oneGameOneRom(games, ON)[0]?.id, 2);
  });

  it("treats a record with no status as sound, not suspect", () => {
    // Most No-Intro records carry no status at all. Ranking silence as bad would reorder almost
    // every catalogue on an update the operator did not ask for.
    const games = [game(1, "Tetris (USA)"), marked(2, "Tetris (USA)", "good")];
    assert.equal(oneGameOneRom(games, ON)[0]?.id, 1, "an exact tie is broken by the lower id");
    const only = oneGameOneRom([game(1, "Tetris (USA)"), marked(2, "Tetris (USA)", "verified")], ON);
    assert.equal(only[0]?.id, 2, "but verified still wins");
  });

  it("never lets status beat the operator's region order", () => {
    // The one promise this setting must not break: a verified Japan dump does not displace the USA
    // release they asked for.
    const games = [marked(1, "Tetris (USA)", "baddump"), marked(2, "Tetris (Japan)", "verified")];
    assert.equal(oneGameOneRom(games, ON)[0]?.id, 1);
  });
});

describe("a disc the catalogue lacks tracks of", () => {
  const disc = (id: number, title: string, roms: string[]): OneGameOneRomCandidate => ({ id, title, parts: roms.map((rom) => ({ rom, size: 1 })) });
  const short = disc(1, "Game (USA) (v1.001)", ["Game v1.001 (1996)(Maker)(US)(Track 01 of 03)[!].iso", "Game v1.001 (1996)(Maker)(US)[!].cue"]);

  it("never stands for a whole one, though its version is newer or its region preferred", () => {
    const whole = disc(2, "Game (Japan)", ["Game (Japan) (Track 1).bin", "Game (Japan) (Track 2).bin", "Game (Japan).cue"]);
    assert.deepEqual(oneGameOneRom([short, whole], ON).map(({ id }) => id), [2]);
  });

  it("is kept when the game has nothing else", () => {
    assert.deepEqual(oneGameOneRom([short], ON).map(({ id }) => id), [1]);
  });

  it("is not a disc whose every track is there, each disc counted apart", () => {
    const tracks = [1, 2].flatMap((number) => [1, 2].map((track) => `Game v1.001 (1996)(Maker)(US)(Disc ${number} of 2)(Track ${track} of 2)[!].bin`));
    const plain = disc(4, "Game (USA)", ["Game (USA) (Track 1).bin"]);
    assert.deepEqual(oneGameOneRom([disc(3, "Game (USA) (v1.001)", tracks), plain], ON).map(({ id }) => id), [3]);
    assert.deepEqual(oneGameOneRom([disc(3, "Game (USA) (v1.001)", tracks.slice(0, 3)), plain], ON).map(({ id }) => id), [4]);
  });
});

describe("choosing one game per title", () => {
  it("passes everything through when the setting is off", () => {
    const games = [game(1, "Sonic (USA)"), game(2, "Sonic (Japan)")];
    assert.equal(oneGameOneRom(games, { enabled: false, regions: DEFAULT_REGIONS, languages: [] }).length, 2);
  });

  it("keeps the region the operator ranked first", () => {
    const games = [game(1, "Sonic (Japan)"), game(2, "Sonic (USA)"), game(3, "Sonic (Europe)")];
    const kept = oneGameOneRom(games, ON);
    assert.deepEqual(kept.map((entry) => entry.id), [2]);
  });

  it("honours a custom order", () => {
    const games = [game(1, "Sonic (USA)"), game(2, "Sonic (Japan)")];
    const kept = oneGameOneRom(games, { enabled: true, regions: ["Japan", "USA"], languages: [] });
    assert.deepEqual(kept.map((entry) => entry.id), [2]);
  });

  it("prefers the newest revision of the same region", () => {
    // The owner's choice (2026-11-24), as retool's: a revision usually fixes the release before it.
    const games = [game(1, "Sonic (USA) (Rev 1)"), game(2, "Sonic (USA)"), game(3, "Sonic (USA) (Rev 2)")];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [3]);
  });

  it("reads lettered and versioned revisions in order", () => {
    assert.equal(revisionNumber(""), 0);
    assert.ok(revisionNumber("Rev B") > revisionNumber("Rev A"));
    assert.ok(revisionNumber("Rev 10") > revisionNumber("Rev 9"));
    assert.ok(revisionNumber("v1.10") > revisionNumber("v1.2"));
    assert.ok(revisionNumber("v2.0") > revisionNumber("v1.99"));
  });

  it("still prefers the preferred region over a newer revision", () => {
    const games = [game(1, "Sonic (Japan) (Rev 3)"), game(2, "Sonic (USA)")];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [2]);
  });

  it("prefers a release over a prototype when the region ties", () => {
    // A `(Proto)` is a different product, not a different pressing, and picking it over the
    // retail release would give a library a game that was never sold.
    const games = [game(1, "Sonic (USA) (Proto)"), game(2, "Sonic (USA)")];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [2]);
  });

  it("keeps one member when no member names a ranked region", () => {
    // The group must not vanish: dropping it deletes games over a region nobody thought about,
    // which is worse than keeping a variant the operator did not ask for.
    const games = [game(1, "Sonic (Korea)"), game(2, "Sonic (Brazil)")];
    const kept = oneGameOneRom(games, ON);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.id, 1, "and the choice is stable, not arbitrary");
  });

  it("keeps distinct games apart while collapsing their regions", () => {
    const games = [
      game(1, "Sonic (USA)"),
      game(2, "Sonic 2 (USA)"),
      game(3, "Sonic 2 (Japan)"),
      game(4, "Sonic 3 (Japan)"),
    ];
    const kept = oneGameOneRom(games, ON);
    assert.deepEqual(kept.map((entry) => entry.title), ["Sonic (USA)", "Sonic 2 (USA)", "Sonic 3 (Japan)"]);
  });

  it("groups on the DAT's own parent when it publishes one", () => {
    // Measured on `gameboy.xml` at `mame0289`: `addfamj` (Japan) and `addfamu` (USA) are both
    // `cloneof="addfam"`, so the DAT already knows these are one game. That beats parsing the
    // title, because it is what the DAT decided rather than what a parser guessed.
    // As the real data reads: the parent has its own set name and no `cloneOf`; each clone names
    // the parent's set and carries its own.
    const games = [
      { id: 1, title: "The Addams Family (Japan)", setName: "addfamj", cloneOf: "addfam" },
      { id: 2, title: "The Addams Family (USA)", setName: "addfamu", cloneOf: "addfam" },
      { id: 3, title: "The Addams Family (Europe)", setName: "addfam" },
    ];
    const kept = oneGameOneRom(games, ON);
    assert.equal(kept.length, 1, `the DAT groups these, so one survives: ${JSON.stringify(kept)}`);
    assert.equal(kept[0]?.id, 2, "and the USA release wins on region rank");
  });

  it("lets a clone join a parent whose title it does not resemble", () => {
    // The case a title parser cannot do at all: `babytrex`/`agrosoar` are one game in the DAT
    // and nothing in their titles says so.
    const games = [
      { id: 1, title: "Agro Soar (Australia)", setName: "agrosoar" },
      { id: 2, title: "Baby T-Rex (USA)", setName: "babytrex", cloneOf: "agrosoar" },
    ];
    const kept = oneGameOneRom(games, ON);
    assert.equal(kept.length, 1, "the DAT's grouping is what counts");
    // Region rank still decides *within* the group — the DAT says these are one game, the
    // operator's list says which release they want — so the USA clone beats the Australian
    // parent. That ordering is ADR-0012's, and this pins that grouping did not reorder it.
    assert.equal(kept[0]?.id, 2, "USA outranks Australia, even though the other row is the parent");
  });

  it("treats an unqualified title as its own group", () => {
    const games = [game(1, "Sonic"), game(2, "Sonic 2")];
    assert.equal(oneGameOneRom(games, ON).length, 2);
  });

  it("ranks a multi-region title by the best region it names", () => {
    // `(USA, Europe)` should beat a `(Japan)` release, because USA is ranked first.
    const games = [game(1, "Sonic (Japan)"), game(2, "Sonic (USA, Europe)")];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [2]);
  });

  it("is deterministic regardless of input order", () => {
    // The published ids have to be stable or every rebuild rewrites the platform: two orders of
    // the same set must pick the same winner.
    const forward = [game(7, "Sonic (Japan)"), game(3, "Sonic (USA)")];
    const backward = [game(3, "Sonic (USA)"), game(7, "Sonic (Japan)")];
    assert.deepEqual(
      oneGameOneRom(forward, ON).map((entry) => entry.id),
      oneGameOneRom(backward, ON).map((entry) => entry.id),
    );
  });

  it("preserves the order of the winners, so a publish does not churn", () => {
    const games = [game(1, "Alpha (USA)"), game(2, "Beta (Japan)"), game(3, "Beta (USA)")];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [1, 3]);
  });
});

describe("a release that covers several regions at once", () => {
  it("counts every region in the tag, not just the first", () => {
    // **Measured on real SNES data, and it changed the answer three times.** `parseQualifiers`
    // reports one region, and for a combined tag it reports the first: `(Japan, USA)` came back as
    // `Japan`, so a release that also contains the preferred region ranked as Japan-only.
    //
    // With `USA, Europe, Japan, World` that put Europe ahead of it in three groups — `Mario
    // Paint`, `Super Metroid`, `X Zone` — so an operator asking for USA was served a European
    // copy while a USA one sat in the same group. Of 531 groups where a USA copy existed, 3 were
    // lost this way.
    const games = [
      game(1, "Mario Paint (Europe)"),
      game(2, "Mario Paint (Japan, USA)"),
    ];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [2]);
  });

  it("still lets an earlier preference win a genuinely better tag", () => {
    // The fix must not make a combined tag beat a straight one: `(USA)` is a cleaner answer than
    // `(Japan, USA)` when both satisfy the top preference, because they tie on rank and the
    // original order decides.
    const games = [game(1, "Alpha (Japan, USA)"), game(2, "Alpha (USA)")];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [1]);
  });

  it("cannot rank a region its parser does not know, and says so by behaviour", () => {
    // **A limitation, pinned rather than claimed away.** Both `parseQualifiers` and `regionsIn`
    // match an allowlist of the names No-Intro and Redump actually publish, so `(Poland)` is not a
    // region as far as either is concerned: it stays in the base title and contributes no rank.
    // A release is therefore never *hidden* for it, but an operator who lists Poland first does
    // not get it preferred either.
    //
    // Measured against our own data: the allowlist covers every region present on SNES (Asia,
    // Australia, Brazil, Canada, China, Europe, France, Germany, Hong Kong, Italy, Japan, Korea,
    // Netherlands, Spain, Sweden, Taiwan, USA, World), so this bites only on a platform that
    // publishes something new. Adding a token is the fix when it does.
    const selection = { enabled: true, regions: ["Poland", "Germany", "USA"], languages: [] };
    // Since ranking revision 6 the group key drops every tag, so the two are one game, and the
    // release with a region the parser knows wins: one copy, the operator's next preference.
    const games = [game(1, "Beta (Poland)"), game(2, "Beta (Germany)")];
    assert.deepEqual(oneGameOneRom(games, selection).map((entry) => entry.id), [2]);
    // The recognised one still groups normally when it competes with another recognised region.
    const known = [game(1, "Gamma (Germany)"), game(2, "Gamma (USA)")];
    assert.deepEqual(oneGameOneRom(known, selection).map((entry) => entry.id), [1]);
  });
});

describe("an arcade game's dated sets", () => {
  // FinalBurn Neo's sets of one game, each clone naming its parent; the region carries the set's date.
  const ddtod = [
    { id: 1, title: "Dungeons & Dragons: Tower of Doom (Euro 940412)", setName: "ddtod" },
    { id: 2, title: "Dungeons & Dragons: Tower of Doom (Japan 940113)", setName: "ddtodj", cloneOf: "ddtod" },
    { id: 3, title: "Dungeons & Dragons: Tower of Doom (USA 940125)", setName: "ddtodu", cloneOf: "ddtod" },
    { id: 4, title: "Dungeons & Dragons: Tower of Doom (Hispanic 940412)", setName: "ddtodh", cloneOf: "ddtod" },
  ];
  const first = (region: string) => ({ ...ON, regions: [region, ...DEFAULT_REGIONS.filter((other) => other !== region)] });

  it("keeps the set of the owner's first region", () => {
    assert.equal(oneGameOneRom(ddtod, ON)[0]?.title, "Dungeons & Dragons: Tower of Doom (USA 940125)");
    assert.equal(oneGameOneRom(ddtod, first("Europe"))[0]?.title, "Dungeons & Dragons: Tower of Doom (Euro 940412)");
    assert.equal(oneGameOneRom(ddtod, first("Japan"))[0]?.title, "Dungeons & Dragons: Tower of Doom (Japan 940113)");
  });

  it("reads MAME's short US as the USA", () => {
    const sf2 = [
      { id: 1, title: "Street Fighter II: The World Warrior (Japan 911210)", setName: "sf2j" },
      { id: 2, title: "Street Fighter II: The World Warrior (US)", setName: "sf2u", cloneOf: "sf2j" },
    ];
    assert.equal(oneGameOneRom(sf2, ON)[0]?.title, "Street Fighter II: The World Warrior (US)");
  });
});

describe("a World release", () => {
  // Measured live 2026-11-23 on Game Boy: with the default order (USA, Europe, Japan, World) 1G1R kept
  // `Tetris (Japan)` over `Tetris (World)`, because World was ranked last whatever else was offered.
  it("is chosen over a release for one other region", () => {
    assert.deepEqual(oneGameOneRom([game(1, "Tetris (Japan)"), game(2, "Tetris (World)")], ON).map((entry) => entry.id), [2]);
    assert.deepEqual(oneGameOneRom([game(1, "Kirby (Europe)"), game(2, "Kirby (World)")], ON).map((entry) => entry.id), [2]);
  });

  it("still gives way to the first preference, the same game under a more familiar label", () => {
    assert.deepEqual(oneGameOneRom([game(1, "Tetris (World)"), game(2, "Tetris (USA)")], ON).map((entry) => entry.id), [2]);
  });
});

describe("releases of one game under different titles", () => {
  it("are one group when the source files them together, and the preferred region wins", () => {
    const group = "hasheous:tetris";
    const games = [
      { ...game(1, "Tetris (Japan) (En)"), cloneOf: group },
      { ...game(2, "Tetris DX-less Edition (USA, Europe)"), cloneOf: group },
    ];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [2]);
  });

  it("are one group when the curated list joins them, though Hasheous files them as two games", () => {
    // Measured live: Hasheous keeps "6 Golden Coins" and "6-tsu no Kinka" apart (ids 235104,
    // 239990); retool's Game Boy list joins them. Ranking Hasheous first had split them.
    const list = cloneMatcher(
      parseCloneList({
        variants: [
          {
            group: "Super Mario Land 2 - 6 Golden Coins",
            titles: [{ searchTerm: "Super Mario Land 2 - 6 Golden Coins" }, { searchTerm: "Super Mario Land 2 - 6-tsu no Kinka" }],
          },
        ],
      }),
    );
    const games = [
      { ...game(1, "Super Mario Land 2 - 6-tsu no Kinka (Japan)"), cloneOf: "hasheous:super mario land 2 - 6 tsu no kinka" },
      { ...game(2, "Super Mario Land 2 - 6 Golden Coins (USA, Europe)"), cloneOf: "hasheous:super mario land 2 - 6 golden coins" },
    ];
    assert.deepEqual(oneGameOneRom(games, ON, list).map((entry) => entry.id), [2]);
  });

  it("are one group when the titles fold together, though Hasheous names them differently", () => {
    const games = [
      { ...game(1, "Tetris (Japan)"), cloneOf: "hasheous:tetris (japan)" },
      { ...game(2, "Tetris (World)"), cloneOf: "hasheous:tetris" },
    ];
    assert.deepEqual(oneGameOneRom(games, ON).map((entry) => entry.id), [2]);
  });

  it("keeps a revised retail release over a prototype the list groups with it", () => {
    // Measured live: the DX prototype (no revision) beat the retail `(Rev 2)`.
    const list = cloneMatcher(
      parseCloneList({
        variants: [
          {
            group: "Legend of Zelda, The - Link's Awakening",
            titles: [{ searchTerm: "Legend of Zelda, The - Link's Awakening" }, { searchTerm: "Legend of Zelda, The - Link's Awakening DX", priority: 2 }],
          },
        ],
      }),
    );
    const games = [
      game(1, "Legend of Zelda, The - Link's Awakening DX (USA, Europe) (Proto) (1998-11-08)"),
      game(2, "Legend of Zelda, The - Link's Awakening (USA, Europe) (Rev 2)"),
    ];
    assert.deepEqual(oneGameOneRom(games, ON, list).map((entry) => entry.id), [2]);
  });

  it("joins two sets of a DAT whose titles are one game", () => {
    // Measured live (2026-11-26): MAME's softlists file one game as two parent sets, so `Othello (Japan,
    // Pony Canyon)` beside `Othello (Japan, Sony, alt)` and `C-64 Diagnostic` beside `C64 Diagnostic`
    // were each listed twice while the set link was the only grouping.
    const games = [
      { ...game(1, "Street Fighter II (World)"), setName: "sf2" },
      { ...game(2, "Street Fighter II (USA)"), setName: "sf2u" },
      { ...game(3, "Street Fighter II' - Champion Edition (World)"), setName: "sf2ce" },
    ];
    assert.deepEqual(oneGameOneRom(games, ON).map((only) => only.id), [2, 3]);
  });
});

describe("one version per game, whatever the naming group adds (ranking revision 6)", () => {
  const ids = (titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), ON).map((entry) => entry.id);

  it("keeps a TOSEC game's sound dump over its alternates, cracks, hacks and trainers", () => {
    // Measured live: Amstrad CPC listed Klax three times, Amiga Little Wizards four.
    assert.deepEqual(ids(["Klax (1990)(Domark)[a]", "Klax (1990)(Domark)", "Klax (1990)(Domark)[cr Two Mag][t Two Mag]"]), [2]);
    assert.deepEqual(ids(["Little Wizards v1.0 (1991)(Demonware)[h QTX - Atomic]", "Little Wizards v1.0 (1991)(Demonware)[a]"]), [2]);
    assert.deepEqual(ids(["Coron (1984)(ASCII)", "Coron (1984)(ASCII)[!]"]), [2], "a verified dump first");
    assert.deepEqual(ids(["Turrican v1.0 (1990)(Rainbow Arts)", "Turrican v1.2 (1990)(Rainbow Arts)"]), [2], "the newest version");
  });

  it("keeps the plain release over its editions", () => {
    assert.deepEqual(ids(["Shirogane no Torikago (Japan) (Genteiban)", "Shirogane no Torikago (Japan)"]), [2]);
    assert.deepEqual(ids(["NBA 2K11 (USA) (En,Ja,Fr,De,Es,It) (3D Compatible)", "NBA 2K11 (USA, Asia) (En,Ja,Fr,De,Es,It)"]), [2]);
  });

  it("joins spellings that differ only in punctuation", () => {
    assert.equal(ids(["Panzer Dragoon II - Zwei (Japan)", "Panzer Dragoon II Zwei (USA)"]).length, 1);
    assert.equal(ids(["Game No Kanzume Vol.1 (Japan)", "Game no Kanzume Vol. 1 (Japan)"]).length, 1);
  });

  it("never folds the parts of one game into versions of it", () => {
    assert.equal(ids(["Wingman (1985-11)(Enix)(JP)(Tape 1 of 4)", "Wingman (1985-11)(Enix)(JP)(Tape 2 of 4)"]).length, 2);
    assert.equal(ids(["Final Fantasy VII (USA) (Disc 1)", "Final Fantasy VII (USA) (Disc 2)"]).length, 2);
  });
});

describe("one version per game across naming groups (ranking revisions 7 and 8)", () => {
  const ids = (titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), ON).map((entry) => entry.id);
  const disc = (id: number, title: string, rom: string, size: number) => ({ id, title, parts: [{ rom, size }] });

  it("groups a game by its file's name as well as its title", () => {
    // Measured live on PSP: a record titled `Rockman Dash 2` whose file is the No-Intro name of the
    // disc Redump calls `Rockman Dash 2 - Episode 2 - Ooinaru Isan (Japan, Asia)`.
    const games = [
      disc(1, "Rockman Dash 2 - Episode 2 - Ooinaru Isan (Japan)", "Rockman Dash 2 - Episode 2 - Ooinaru Isan (Japan, Asia).iso", 349503488),
      disc(2, "Rockman Dash 2", "RockMan Dash 2 - Episode 2 Ooinaru Isan (Japan).iso", 349503488),
    ];
    assert.equal(oneGameOneRom(games, ON).length, 1);
  });

  it("joins one disc that two dump lists name apart, by its size", () => {
    // Measured live on PSP: No-Intro's `Need for Speed - Carbon (USA)` and Redump's `Need for Speed -
    // Carbon - Own the City (USA)` are the same 894,173,184-byte disc.
    const games = [
      disc(1, "Need for Speed Carbon Own the City (USA)", "Need for Speed - Carbon - Own the City (USA).iso", 894173184),
      disc(2, "Need for Speed - Carbon", "Need for Speed - Carbon (USA).iso", 894173184),
    ];
    assert.equal(oneGameOneRom(games, ON).length, 1);
  });

  it("never joins a sequel that happens to be the same size", () => {
    // Measured on PSP: PC Engine ports are padded to one size, so `PC Genjin` 1, 2 and 3 all match.
    const games = [
      disc(1, "PC Genjin (Japan)", "PC Genjin (Japan) (PCE).iso", 110985216),
      disc(2, "PC Genjin 2 (Japan)", "PC Genjin 2 (Japan) (PCE).iso", 110985216),
      disc(3, "PC Genjin III (Japan)", "PC Genjin III (Japan) (PCE).iso", 110985216),
    ];
    assert.equal(oneGameOneRom(games, ON).length, 3);
  });

  it("keeps the release named as its own file when nothing else separates them", () => {
    const games = [
      disc(1, "Call of Duty - Le Jour de Gloire (USA)", "Call of Duty - Finest Hour (USA).iso", 1),
      disc(2, "Call of Duty - Finest Hour (USA)", "Call of Duty - Finest Hour (USA).iso", 1),
    ];
    assert.deepEqual(oneGameOneRom(games, ON).map((only) => only.id), [2]);
  });

  it("ignores a size every disc of a format shares", () => {
    // GameCube images are all 1,459,978,240 bytes.
    const size = 1_459_978_240;
    const games = [
      disc(1, "Resident Evil (USA)", "Resident Evil (USA).iso", size),
      disc(2, "Resident Evil - Code - Veronica X (USA)", "Resident Evil - Code - Veronica X (USA).iso", size),
      disc(3, "Metroid Prime (USA)", "Metroid Prime (USA).iso", size),
    ];
    assert.equal(oneGameOneRom(games, ON).length, 3);
  });

  it("never joins two discs of one game that happen to be the same size", () => {
    const games = [
      disc(1, "Metal Gear Solid (USA) (Disc 1)", "Metal Gear Solid (USA) (Disc 1).bin", 700_000_000),
      disc(2, "Metal Gear Solid (USA) (Disc 2)", "Metal Gear Solid (USA) (Disc 2).bin", 700_000_000),
    ];
    assert.equal(oneGameOneRom(games, ON).length, 2);
  });

  it("does not join games by size alone, or small cartridges that share a size", () => {
    assert.equal(oneGameOneRom([disc(1, "Ridge Racer (USA)", "Ridge Racer (USA).iso", 500_000_000), disc(2, "Tekken (USA)", "Tekken (USA).iso", 500_000_000)], ON).length, 2);
    assert.equal(oneGameOneRom([disc(1, "Super Mario Land (World)", "a.gb", 65536), disc(2, "Super Mario Land 2 (World)", "b.gb", 65536)], ON).length, 2);
  });

  it("reads an ampersand as the word it stands for", () => {
    assert.equal(ids(["Slotter Mania P - SanSan HanaHana & SanSan Oasis (Japan)", "Slotter Mania P - Sansan Hanahana And Sansan Oasis (Japan)"]).length, 1);
  });

  it("keeps a plus sign, which names a different program", () => {
    assert.equal(ids(["Turbo C", "Turbo C++ (v1.01)"]).length, 2);
    assert.equal(ids(["Adventure", "Adventure +"]).length, 2);
  });

  it("reads a TOSEC title whose bracket was never closed", () => {
    assert.equal(ids(["K-razy Antiks (1982)(CBS)(PAL][6000][multipart]", "K-razy Antiks (1982)(CBS)[6000][for sd-cart]"]).length, 1);
  });
});

describe("one version per game, however its name is written (ranking revision 10)", () => {
  const count = (titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), ON).length;

  it("reads past articles, numerals, possessives, brands and spellings of versus", () => {
    // Each pair measured live, listed twice before this revision.
    assert.equal(count(["Eye of Typhoon", "Eye of Typhoon, The"]), 1);
    assert.equal(count(["A Long Hard Day on the Ranch", "Long Hard Day on the Ranch, A (USA)"]), 1);
    assert.equal(count(["Sims 2 - Pets, The (USA)", "Sims 2, The - Pets (USA)"]), 1);
    assert.equal(count(["A Visit To Sesame Street - Numbers (USA)", "Visit to Sesame Street, A - Numbers (USA)"]), 1);
    assert.equal(count(["Moonbase - A Lunar Colony Simulator (USA)", "Moonbase - Lunar Colony Simulator (Europe)"]), 1);
    assert.equal(count(["Picross a (World)", "Picross (World)"]), 2, "a letter that names a game stays");
    assert.equal(count(["Mega Man 2 (USA)", "Mega Man II (UK)"]), 1);
    assert.equal(count(["Carol Vorderman's Sudoku (USA)", "Carol Vorderman Sudoku (USA)"]), 1);
    assert.equal(count(["Nickelodeon Teenage Mutant Ninja Turtles (USA)", "Teenage Mutant Ninja Turtles (USA)"]), 1);
    assert.equal(count(["Buzz Lightyear of Star Command (USA)", "Disney/pixar's Buzz Lightyear of Star Command (USA)"]), 1);
    assert.equal(count(["Aliens vs. Predator - Requiem (USA)", "Aliens Versus Predator - Requiem (USA)"]), 1);
    assert.equal(count(["Idolmaster SP, The - Wandering Star (Japan)", "Idolm@ster SP, The - Wandering Star (Japan)"]), 1);
  });

  it("keeps the numbers that name a different game", () => {
    assert.equal(count(["Mega Man X (USA)", "Mega Man 10 (USA)"]), 2);
    assert.equal(count(["Last V8, The (1986)(Mastertronic)", "Last (1986)(Mastertronic)"]), 2, "V8 is a name, not a version");
  });

  it("reads more ways of writing a version into a name", () => {
    assert.equal(count(["Octet Night (World)", "Octet Night v1.0r1"]), 1);
    assert.equal(count(["Sparta DOS X v4.39rc", "Sparta DOS X v4.47"]), 1);
    assert.equal(count(["C128 Diagnostic rev 1.1", "C128 Diagnostic rev 1.4"]), 1);
  });

  it("joins a DAT's sets by a file name only together with its size", () => {
    const set = (id: number, title: string, rom: string, size: number) => ({ id, title, setName: `s${id}`, parts: [{ rom, size }] });
    assert.equal(oneGameOneRom([set(1, "Zanac A.I. (Japan)", "zanac (japan).rom", 32768), set(2, "Zanac A.I. - 2nd Version (Japan, alt)", "zanac (japan) (v2) (alt 1).rom", 32768)], ON).length, 1);
    assert.equal(oneGameOneRom([set(1, "Picture Puzzle (Japan)", "picture puzzle (japan).rom", 8192), set(2, "Picture Painter (Japan)", "picture puzzle (japan).rom", 32768)], ON).length, 2);
    assert.equal(oneGameOneRom([set(1, "Speed-Tape (Germany)", "rex9510.bin", 8192), set(2, "Turbo-Disk", "rex9510.bin", 8192)], ON).length, 2, "a chip name says nothing");
  });
});

describe("one version per game, however its name is written (ranking revision 13)", () => {
  const kept = (titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), ON).map((entry) => entry.title);

  it("reads a possessive with or without its apostrophe", () => {
    assert.equal(kept(["Zhadnost - The Peoples Party (Europe)", "Zhadnost - The People's Party (USA, Europe)"]).length, 1);
    assert.equal(kept(["Brian Clough's Football Fortunes (1987)(CDS)", "Brian Cloughs Football Fortunes (1987)(CDS)"]).length, 1);
    assert.equal(kept(["Carol Vorderman's Sudoku (USA)", "Carol Vorderman Sudoku (USA)"]).length, 1);
  });

  it("reads every version in a name", () => {
    assert.equal(kept(["Quarterback v5.12 & Quarterback Tools v2.0.0 (1993)(CCS)", "Quarterback v5.12 & Quarterback Tools v2.0.6 (1993)(CCS)"]).length, 1);
  });

  it("keeps the plain release over an edition written as the name's last part", () => {
    assert.deepEqual(kept(["Dragon Ball Z - Budokai 3 - Collector's Edition (USA)", "Dragon Ball Z - Budokai 3 (USA)"]), ["Dragon Ball Z - Budokai 3 (USA)"]);
    assert.deepEqual(kept(["NBA 2K12 - Game of the Year Edition (USA)", "NBA 2K12 (USA)"]), ["NBA 2K12 (USA)"]);
    assert.deepEqual(kept(["Ace Attorney Investigations - Miles Edgeworth - Trial Edition (USA)", "Ace Attorney Investigations - Miles Edgeworth"]), ["Ace Attorney Investigations - Miles Edgeworth"], "a trial is a demo");
    assert.equal(kept(["Who Wants to Be a Millionaire - 2nd Edition (Europe)", "Who Wants to Be a Millionaire - Party Edition (Europe)"]).length, 2, "a different game");
  });
});

describe("one version per game, however its name is written (ranking revision 14)", () => {
  it("reads past a person the name leads with, and a short file name", () => {
    const count = (games: OneGameOneRomCandidate[]) => oneGameOneRom(games, ON).length;
    assert.equal(count([game(1, "Civilization (Europe)"), game(2, "Sid Meier's Civilization (UK)")]), 1);
    assert.equal(count([game(1, "Tom Clancy's Rainbow Six (USA)"), game(2, "Rainbow Six (Europe)")]), 1);
    assert.equal(count([{ id: 1, title: "Là-haut (USA)", parts: [{ rom: "Disney-Pixar Up (USA).iso", size: 1 }] }, { id: 2, title: "Disney-Pixar Up (USA)", parts: [{ rom: "Disney-Pixar Up (USA).iso", size: 1 }] }]), 1);
  });
});

describe("one version per game, however its name is written (ranking revision 15)", () => {
  const count = (titles: string[]) => oneGameOneRom(titles.map((title, at) => game(at + 1, title)), ON).length;

  it("reads Ver. and a bare version ending an untagged name", () => {
    assert.equal(count(["God Eater - Extra Mission Ver. 1.1", "God Eater - Extra Mission Ver. 1.6"]), 1);
    assert.equal(count(["Hothelp 3.1", "Hothelp 3.3"]), 1);
    assert.equal(count(["MS-DOS 5.0", "MS-DOS 5.0A", "MS-DOS 5.5"]), 1);
  });

  it("keeps a numbered game a dump list names", () => {
    assert.equal(count(["Tantei Opera Milky Holmes (Japan)", "Tantei Opera Milky Holmes 1.5 (Japan)"]), 2);
    assert.equal(count(["Ichitaro Ver.4", "Ichitaro Ver.5"]), 2);
  });
});

describe("a kept release no source holds", () => {
  const selection = selectionFrom({ oneGameOneRom: { enabled: true } });
  const choose = async (titles: string[], held: (title: string) => boolean | null) => {
    const games = titles.map((title, id) => ({ id: id + 1, title }));
    const groups = new Map<number, number[]>();
    const rankAt = (at: number) => rankOf(games[at]!, selection);
    const kept = chooseOneGameOneRom(games.map(() => ["one"]), () => null, rankAt, undefined, undefined, groups);
    const chosen = await preferSourced(kept, groups, rankAt, async (at) => held(games[at]!.title));
    return chosen.map((at) => games[at]!.title);
  };

  it("gives way to its best sibling the set index holds", async () => {
    assert.deepEqual(await choose(["Popeye (USA)", "Popeye (Europe)", "Popeye (Japan)"], (title) => title !== "Popeye (USA)"), ["Popeye (Europe)"]);
    assert.deepEqual(await choose(["VS Puyo Puyo Sun (Europe)", "VS Puyo Puyo Sun (USA, Europe) (Mega Drive Mini 2)"], (title) => title.includes("Mini")), [
      "VS Puyo Puyo Sun (USA, Europe) (Mega Drive Mini 2)",
    ]);
  });

  it("stays when it is held, when no sibling is, or when nothing can be said", async () => {
    assert.deepEqual(await choose(["Popeye (USA)", "Popeye (Japan)"], () => true), ["Popeye (USA)"]);
    assert.deepEqual(await choose(["Popeye (USA)", "Popeye (Japan)"], () => false), ["Popeye (USA)"]);
    assert.deepEqual(await choose(["Popeye (USA)", "Popeye (Japan)"], (title) => (title === "Popeye (USA)" ? null : true)), ["Popeye (USA)"]);
  });

  it("does not give way to a prototype", async () => {
    assert.deepEqual(await choose(["Bard's Tale (Japan)", "Bard's Tale (USA) (Beta 1)"], (title) => title.includes("Beta")), ["Bard's Tale (Japan)"]);
  });
});

describe("a re-release", () => {
  const selection = selectionFrom({ oneGameOneRom: { enabled: true } });
  const game = (id: number, title: string): OneGameOneRomCandidate => ({ id, title });

  it("loses to the original in a language the owner reads, though the original is from a later region", () => {
    const kept = oneGameOneRom([game(1, "Galaxian (World) (Rev 1) (Evercade)"), game(2, "Galaxian (Japan) (En) (Rev 1)")], selection);
    assert.deepEqual(kept.map((each) => each.title), ["Galaxian (Japan) (En) (Rev 1)"]);
    const mini = oneGameOneRom([game(1, "Soccer Kid (World) (En,Fr,De,Es,It) (Evercade)"), game(2, "Soccer Kid (Europe) (En,Fr,De,Es,It)")], selection);
    assert.deepEqual(mini.map((each) => each.title), ["Soccer Kid (Europe) (En,Fr,De,Es,It)"]);
  });

  it("still wins over a release the owner cannot read, and is kept when it is all there is", () => {
    const kept = oneGameOneRom([game(1, "Mappy Kids (World) (Evercade)"), game(2, "Mappy Kids (Japan)")], selection);
    assert.deepEqual(kept.map((each) => each.title), ["Mappy Kids (World) (Evercade)"]);
    assert.equal(oneGameOneRom([game(1, "Debtor (World) (Evercade)")], selection).length, 1);
  });

  it("is not a publisher whose name holds a service's word", () => {
    const kept = oneGameOneRom([game(1, "King's Quest (USA) (Sierra Online)"), game(2, "King's Quest (Europe)")], selection);
    assert.deepEqual(kept.map((each) => each.title), ["King's Quest (USA) (Sierra Online)"]);
  });
});

describe("whether a release suits the owner's choice (themed collections)", () => {
  const owner = { enabled: true, regions: ["Europe", "USA"], languages: ["En"] };

  it("takes a release tagged in the first region's language when the owner listed none", () => {
    assert.equal(suitsSelection("Galaxian (Japan) (En)", { ...owner, languages: [] }), true);
    assert.equal(suitsSelection("Galaxian (Japan)", { ...owner, languages: [] }), false);
  });

  it("keeps an English translation over a release tagged only in other languages, when the owner listed no language", () => {
    const usaFirst = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["Europe", "USA"] } });
    const kept = oneGameOneRom([game(1, "Foo (Europe) (Fr,De)"), game(2, "Foo (Japan) [T+Eng]")], usaFirst);
    assert.deepEqual(kept.map((each) => each.title), ["Foo (Japan) [T+Eng]"]);
  });

  it("lets language decide over region, as the ranking does", () => {
    assert.equal(suitsSelection("Game (Europe) (Fr,De)", owner), false, "a preferred region does not rescue a language the owner did not choose");
    assert.equal(suitsSelection("Game (Japan) (En,Ja)", owner), true, "a preferred language suits whatever the region");
  });

  it("judges by region when the release or the owner names no language", () => {
    assert.equal(suitsSelection("Game (USA)", owner), true);
    assert.equal(suitsSelection("Game (Japan)", owner), false);
    assert.equal(suitsSelection("Game (World)", owner), true);
    assert.equal(suitsSelection("Game (Europe) (Fr,De)", { ...owner, languages: [] }), false, "its tags, not its region, say it is not in English");
    assert.equal(suitsSelection("Game (Europe) (En,Fr,De)", { ...owner, languages: [] }), true);
    assert.equal(suitsSelection("Game (Taiwan)", owner), false, "a region outside the known list still counts");
  });

  it("keeps a title that names no region, and every release with 1G1R off", () => {
    assert.equal(suitsSelection("Game (1992)(Publisher)", owner), true);
    assert.equal(suitsSelection("Game (Japan)", { ...owner, enabled: false }), true);
  });
});

describe("1G1R from stored facts (a publish's plan in pieces)", () => {
  it("chooses exactly what oneGameOneRom chooses, the same-disc join and the clone list included", () => {
    const cd = (id: number, title: string, rom: string, size: number): OneGameOneRomCandidate => ({ id, title, parts: [{ rom, size }] });
    const games: OneGameOneRomCandidate[] = [
      game(1, "Sonic (Japan)"),
      game(2, "Sonic (USA)"),
      game(3, "Sonic (Europe) (Proto)"),
      game(4, "Tetris (World) (Rev 1)"),
      game(5, "Tetris (World)"),
      game(6, "Baby T-Rex (Europe)"),
      game(7, "Agro Soar (Australia)"),
      cd(8, "Need for Speed Carbon Own the City (USA)", "Need for Speed - Carbon - Own the City (USA).iso", 894173184),
      cd(9, "Need for Speed - Carbon", "Need for Speed - Carbon (USA).iso", 894173184),
      cd(10, "Ridge Racer (Japan)", "Ridge Racer (Japan).iso", 700000000),
      game(11, "Alone (USA)"),
    ];
    const clones = cloneMatcher(parseCloneList({ variants: [{ group: "Agro Soar", titles: [{ searchTerm: "Agro Soar" }, { searchTerm: "Baby T-Rex" }] }] }));
    for (const selection of [ON, { ...ON, regions: ["Japan"] }]) {
      const facts = games.map((candidate) => oneGameOneRomFacts(candidate, selection, clones));
      const chosen = chooseOneGameOneRom(facts.map((fact) => fact.keys), (at) => facts[at]!.disc, (at) => facts[at]!.rank);
      assert.deepEqual(chosen.map((at) => games[at]!.id), oneGameOneRom(games, selection, clones).map((candidate) => candidate.id));
    }
  });
});

describe("a fan translation", () => {
  const games = (...titles: string[]) => titles.map((title, id) => ({ id, title }));
  const kept = (selection: ReturnType<typeof selectionFrom>, titles: string[], groups?: CloneMatcher) =>
    oneGameOneRom(games(...titles), selection, groups).map((game) => game.title);
  const usaEurope = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["USA", "Europe"] } });

  it("stands for a game with no release in a preferred region", () => {
    assert.deepEqual(kept(usaEurope, ["Mother (Japan)", "Mother (Japan) [T+Eng1.3_Tomato]"]), ["Mother (Japan) [T+Eng1.3_Tomato]"]);
    assert.deepEqual(kept(usaEurope, ["Mother (Japan)", "Mother (Japan) [tr en Tomato]"]), ["Mother (Japan) [tr en Tomato]"]);
  });

  it("never stands for a game with one, nor when the translation is into another language", () => {
    assert.deepEqual(kept(usaEurope, ["Mega Man 3 (USA)", "Mega Man 3 (USA) [T+Fre]"]), ["Mega Man 3 (USA)"]);
    assert.deepEqual(kept(usaEurope, ["Dragon Quest (Japan)", "Dragon Quest (Japan) [T+Ger]"]), ["Dragon Quest (Japan)"]);
  });

  it("does not stand for a release the metadata says is already in the owner's language", () => {
    const english = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["USA"], languages: ["En"] } });
    const groups: CloneMatcher = Object.assign(() => null, {
      languagesOf: (title: string) => (title === "Pooyan (Japan)" ? ["En"] : title === "Mother (Japan)" ? ["Ja"] : []),
    });
    assert.deepEqual(kept(english, ["Pooyan (Japan)", "Pooyan (Japan) [T+Eng]"], groups), ["Pooyan (Japan)"]);
    assert.deepEqual(kept(english, ["Mother (Japan)", "Mother (Japan) [T+Eng]"], groups), ["Mother (Japan) [T+Eng]"]);
  });

  it("stands beside an official release of fewer discs, the best of its translations", () => {
    // Ace Combat 3 (USA) is one disc with the story cut; the translated Japanese release is two. The
    // AppenDisc is a game of its own, so it stood alone, and the full translation was hidden.
    const discs = (title: string, count: number) => ({
      title,
      parts: Array.from({ length: count }, (_, at) => ({ rom: count === 1 ? `${title}.chd` : `${title.replace(" (Japan, Asia)", ` (Japan, Asia) (Disc ${at + 1})`)}.chd`, size: 400_000_000 + title.length * 10 + at })),
    });
    const ace = [
      discs("Ace Combat 3 - Electrosphere (USA)", 1),
      discs("Ace Combat 3 - Electrosphere (Japan, Asia) (Rev 1)", 2),
      discs("Ace Combat 3 - Electrosphere (Japan, Asia) (Rev 1) [T-En by Team NEMO v0.9b1]", 2),
      discs("Ace Combat 3 - Electrosphere (Japan, Asia) (Rev 1) [T-En by Load Word Team v1.1]", 2),
      discs("Ace Combat 3 - Electrosphere - Direct Audio with AppenDisc (Japan) [T-En by Load Word Team v1.1]", 1),
    ].map((candidate, id) => ({ id, ...candidate }));
    const titles = oneGameOneRom(ace, usaEurope).map((candidate) => candidate.title);
    assert.equal(titles.length, 3, titles.join(" | "));
    assert.ok(titles.includes("Ace Combat 3 - Electrosphere (USA)"));
    assert.ok(titles.some((title) => /\(Japan, Asia\) \(Rev 1\) \[T-En/.test(title)), "the two-disc translation stands beside it");
    assert.ok(titles.includes("Ace Combat 3 - Electrosphere - Direct Audio with AppenDisc (Japan) [T-En by Load Word Team v1.1]"));
    // As a publish chooses, from its stored facts.
    const facts = ace.map((candidate) => oneGameOneRomFacts(candidate, usaEurope));
    const chosen = chooseOneGameOneRom(facts.map((fact) => fact.keys), (at) => facts[at]!.disc, (at) => facts[at]!.rank, (at) => facts[at]!.discs, (at) => facts[at]!.fan === true);
    assert.deepEqual(chosen.map((at) => ace[at]!.title), titles);
    // A translation of as many discs as the release kept still yields to it.
    assert.deepEqual(oneGameOneRom(ace.slice(1, 3), usaEurope).length, 1);
    const sameDiscs = [discs("Game (USA)", 1), discs("Game (Japan) [T-En by Someone]", 1)].map((candidate, id) => ({ id, ...candidate }));
    assert.deepEqual(oneGameOneRom(sameDiscs, usaEurope).map((candidate) => candidate.title), ["Game (USA)"]);
  });

  it("stands for a game whose official release is in a language the owner does not read, its title naming no region", () => {
    // Monster Hunter XX's official release is titled bare by another list, its file named for Japan.
    const english = selectionFrom({ oneGameOneRom: { enabled: true, regions: DEFAULT_REGIONS, languages: ["En"] } });
    const bare = [
      { id: 0, title: "Monster Hunter XX - Double Cross", parts: [{ rom: "Monster Hunter XX - Double Cross (Japan).3ds", size: 1 }] },
      { id: 1, title: "Monster Hunter XX - Double Cross (Japan) [T-En by Dasding v5]", parts: [{ rom: "Monster Hunter XX - Double Cross (Japan).3ds", size: 2 }] },
    ];
    assert.deepEqual(oneGameOneRom(bare, english).map((game) => game.id), [1]);
    // A Japan release in the owner's region order is still not in a language they read.
    assert.deepEqual(kept(english, ["Mother (Japan)", "Mother (Japan) [T+Eng]"]), ["Mother (Japan) [T+Eng]"]);
  });

  it("yields to an official release in a language the owner reads, or wins when they prefer fan work", () => {
    const official = selectionFrom({ oneGameOneRom: { enabled: true, regions: DEFAULT_REGIONS, languages: ["En"] } });
    const fan = selectionFrom({ oneGameOneRom: { enabled: true, regions: DEFAULT_REGIONS, languages: ["En"], preferOfficial: false } });
    assert.equal(official.preferOfficial, true, "on unless turned off");
    assert.notEqual(selectionFingerprint(official), selectionFingerprint(fan));
    const stories = ["Monster Hunter Stories (Europe) (En,Fr,De,Es,It,Nl)", "Monster Hunter Stories (Japan) [T-En by Dasding v1.3] [i]"];
    assert.deepEqual(kept(official, stories), ["Monster Hunter Stories (Europe) (En,Fr,De,Es,It,Nl)"]);
    assert.deepEqual(kept(fan, stories), ["Monster Hunter Stories (Japan) [T-En by Dasding v1.3] [i]"]);
    // An undub is a fan work in English.
    const undub = ["Lost Dimension (USA)", "Lost Dimension (USA) [Undub by Canzah]"];
    assert.deepEqual(kept(official, undub), ["Lost Dimension (USA)"]);
    assert.deepEqual(kept(fan, undub), ["Lost Dimension (USA) [Undub by Canzah]"]);
    assert.equal(fanLanguage("Lost Dimension (USA) [Undub by Canzah]"), "En");
    // Language first either way: an official release the owner cannot read never beats one they can.
    assert.deepEqual(kept(official, ["Mother (Japan)", "Mother (Japan) [T+Eng]"]), ["Mother (Japan) [T+Eng]"]);
    assert.deepEqual(kept(fan, ["Mega Man 3 (USA)", "Mega Man 3 (USA) [T+Fre]"]), ["Mega Man 3 (USA)"]);
  });

  it("reads its language however a DAT writes it", () => {
    assert.equal(translationLanguage("Game (Japan) [T+Eng1.0_Author]"), "En");
    assert.equal(translationLanguage("Game (Japan) [T-Spa]"), "Es");
    assert.equal(translationLanguage("Game (Japan) [tr pt BR Games]"), "Pt");
    assert.equal(translationLanguage("Game (Japan)"), null);
  });
});

describe("only games the owner can read", () => {
  const titles = (...names: string[]) => names.map((title, id) => ({ id, title }));
  const readableOnly = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["USA", "Europe"], readableOnly: true } });
  const kept = (selection: ReturnType<typeof selectionFrom>, names: string[], groups?: CloneMatcher) =>
    oneGameOneRom(titles(...names), selection, groups).map((game) => game.title);

  it("leaves out a game with no release or translation in the owner's regions or languages", () => {
    assert.deepEqual(kept(readableOnly, ["Dragon Quest (Japan)", "Dragon Quest (Japan) [T+Ger]", "Contra (USA)", "Contra (Japan)"]), ["Contra (USA)"]);
  });

  it("keeps a game a translation makes readable, and one whose language nothing states", () => {
    assert.deepEqual(kept(readableOnly, ["Mother (Japan)", "Mother (Japan) [T+Eng]", "Froggy"]), ["Mother (Japan) [T+Eng]", "Froggy"]);
  });

  it("keeps a release the metadata says is in the owner's language", () => {
    const groups: CloneMatcher = Object.assign(() => null, { languagesOf: (title: string) => (title === "Pooyan (Japan)" ? ["En"] : []) });
    assert.deepEqual(kept(readableOnly, ["Pooyan (Japan)"], groups), ["Pooyan (Japan)"]);
  });

  it("is off unless asked for, and part of the fingerprint", () => {
    const usual = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["USA", "Europe"] } });
    assert.deepEqual(kept(usual, ["Dragon Quest (Japan)"]), ["Dragon Quest (Japan)"]);
    assert.notEqual(selectionFingerprint(usual), selectionFingerprint(readableOnly));
  });
});

describe("a kiosk rewrite", () => {
  it("is a version of the game, not a part of it", () => {
    const selection = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["Japan"] } });
    const kept = oneGameOneRom([{ id: 0, title: "Esper Dream (Japan)" }, { id: 1, title: "Esper Dream (Japan) (Rev 1) (Disk Writer)" }], selection);
    assert.equal(kept.length, 1);
    const disks = oneGameOneRom([{ id: 0, title: "Zork (Disk 1 of 2)" }, { id: 1, title: "Zork (Disk 2 of 2)" }], selection);
    assert.equal(disks.length, 2, "the disks of one game are never versions of it");
  });
});

describe("a region order the owner left partly filled", () => {
  it("ranks the regions they left out in the default order, so English Europe beats Japan for a USA-only list", async () => {
    const { rankOf, better } = await import("../src/intake/one-game-one-rom.ts");
    const selection = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["USA"] } });
    for (const [first, second] of [[1, 2], [2, 1]]) {
      const japan = rankOf({ id: first!, title: "Game (Japan)" }, selection);
      const europe = rankOf({ id: second!, title: "Game (Europe)" }, selection);
      assert.ok(better(europe, japan), `whatever the ids (${first}, ${second})`);
    }
  });

  it("reads what the owner can read from the top of the order", () => {
    const english = selectionFrom({ oneGameOneRom: { enabled: true } });
    assert.equal(suitsSelection("Game (Europe)", english), true);
    assert.equal(suitsSelection("Game (Japan)", english), false, "every region is listed, but Japanese is not read");
    assert.equal(suitsSelection("Game (World)", english), true);
    const japanese = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["Japan"] } });
    assert.equal(suitsSelection("Game (Japan)", japanese), true);
    assert.equal(suitsSelection("Game (USA)", japanese), false);
  });
});

describe("a language the owner reads over a region that is not in it", () => {
  const sel = selectionFrom({ oneGameOneRom: { enabled: true, regions: ["Japan", "Europe", "USA"], languages: ["En"] } });
  it("skips a higher region whose release is not in a language read", () => {
    assert.equal(oneGameOneRom([game(1, "Virtuoso (Japan)"), game(2, "Virtuoso (USA)")], sel)[0]?.id, 2);
    assert.equal(oneGameOneRom([game(1, "Virtuoso (Europe) (Fr,De)"), game(2, "Virtuoso (USA)")], sel)[0]?.id, 2);
  });
  it("keeps the region order among releases in a language read", () => {
    assert.equal(oneGameOneRom([game(1, "Virtuoso (USA)"), game(2, "Virtuoso (Europe) (En,Fr)")], sel)[0]?.id, 2);
  });
  it("falls back to the region order when no release is in a language read", () => {
    assert.equal(oneGameOneRom([game(1, "Virtuoso (Europe) (Fr,De)"), game(2, "Virtuoso (Japan)")], sel)[0]?.id, 2);
  });
});
