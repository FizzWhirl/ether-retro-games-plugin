// The title tiers, computed together.
//
// `titleForms` exists so the LaunchBox ingest can key each of its ~104,000 stored games once, at
// ingest, instead of every browse re-keying a whole platform. It is only correct if it is exactly
// the four tier functions a lookup uses, so that is what this pins — on the forms that exercise
// each fast path: no parenthesis, ASCII and not, a hash tail, a version tail, a qualifier-only name.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { bareTitle, isRegionTag, languageNamed, looseTitle, nameRegions, parseQualifiers, regionsIn, squashedTitle, titleForms, tokenTitle, tosecName, withoutExtension } from "../src/sources/titles.ts";

const NAMES = [
  "Tetris",
  "Tetris (World) (Rev 1).gb",
  "Super Mario Bros.",
  "Dr. Mario",
  "Alien³ (USA)",
  "Pokémon Red (Japan) (Rev A)",
  "Foo [0123abcd]",
  "Game v1.03",
  "Buddy System 128 v10",
  "Some Game version 3 (Set 1)",
  "A Mind Forever Voyaging (R77)",
  "007 - GoldenEye (USA)",
  "(USA)",
  "  Spaced   Out  ",
  "constructor",
  "",
];

describe("titleForms", () => {
  it("is the four tier functions, computed from one bare title", () => {
    for (const name of NAMES) {
      assert.deepEqual(
        titleForms(name),
        { bare: bareTitle(name), loose: looseTitle(name), squashed: squashedTitle(name), token: tokenTitle(name).join(" ") },
        JSON.stringify(name),
      );
    }
  });

  it("keeps the qualifier rules the fast paths skip past", () => {
    assert.equal(bareTitle("Alien³ (USA)"), "alien3");
    assert.equal(squashedTitle("Buddy System 128 v10"), "buddysystem128");
    assert.equal(squashedTitle("A Mind Forever Voyaging (R77)"), "amindforevervoyaging");
    assert.equal(tokenTitle("007 - GoldenEye (USA)").join(" "), tokenTitle("GoldenEye 007").join(" "));
    // A title with no parenthesis is only squeezed; one that is all qualifier keeps itself.
    assert.deepEqual(parseQualifiers("  Spaced   Out  "), { base: "Spaced Out", region: "", revision: "" });
    assert.equal(parseQualifiers("(USA)").base, "(USA)");
  });
});

describe("a dot in a title", () => {
  // `bareTitle` cut every name at its last dot: `Dr. Mario (USA)` keyed as `dr`, `Super Mario Bros. 3`
  // as the first game's key, and `Advance Wars (USA, rev. 1)` as `advance wars (usa, rev`.
  it("is not taken for a file extension", () => {
    assert.equal(bareTitle("Dr. Mario (USA)"), "dr. mario");
    assert.equal(bareTitle("Super Mario Bros. 3 (USA)"), "super mario bros. 3");
    assert.notEqual(bareTitle("Super Mario Bros. 3 (USA)"), bareTitle("Super Mario Bros. (USA)"));
    assert.equal(bareTitle("Advance Wars (USA, rev. 1)"), "advance wars");
    assert.equal(bareTitle("Game v1.1 (USA)"), "game v1.1");
  });

  it("still strips a real extension", () => {
    assert.equal(bareTitle("Tetris (World).zip"), "tetris");
    assert.equal(bareTitle("Sonic (Japan).chd"), "sonic");
    assert.equal(withoutExtension("agb-awre-1.u1"), "agb-awre-1");
    assert.equal(withoutExtension("Game.7z"), "Game");
    assert.equal(withoutExtension("Dr. Mario"), "Dr. Mario");
  });
});

describe("an arcade set's region", () => {
  // FinalBurn Neo and MAME date a set's region (`USA 940125`) and write some regions short (`US`,
  // `Euro`, `Hispanic`): read as no region, the owner's region order did nothing for arcade, and 1G1R
  // kept Tower of Doom's Japan set over its USA ones.
  it("is read with its date and in its short forms, by the region's own name", () => {
    const cases: Array<[string, string[]]> = [
      ["Dungeons & Dragons: Tower of Doom (USA 940125)", ["USA"]],
      ["Dungeons & Dragons: Tower of Doom (Euro 940412)", ["Europe"]],
      ["Dungeons & Dragons: Tower of Doom (Japan 940113)", ["Japan"]],
      ["Dungeons & Dragons: Tower of Doom (Asia 940113)", ["Asia"]],
      ["Alien vs. Predator (Hispanic 940520)", ["Latin America"]],
      ["Dungeons & Dragons: Tower of Doom (Brazil 940412)", ["Brazil"]],
      ["The Punisher (World 930422)", ["World"]],
      ["Street Fighter II: The World Warrior (US)", ["USA"]],
      ["Final Fight (Euro)", ["Europe"]],
      ["Sonic The Hedgehog (USA, Europe)", ["USA", "Europe"]],
    ];
    for (const [title, regions] of cases) assert.deepEqual(regionsIn(title), regions, title);
  });

  it("is read when more words follow it, as MAME and FinalBurn Neo write a set", () => {
    const cases: Array<[string, string[]]> = [
      ["Street Fighter II: The World Warrior (US set 1)", ["USA"]],
      ["Street Fighter II: The World Warrior (Japan set 2)", ["Japan"]],
      ["Street Fighter Alpha 2 (Asia TW 960227)", ["Asia"]],
      ["Bomb Jack (World?)", ["World"]],
      ["Double Dragon (US 4 Players)", ["USA"]],
      ["Street Fighter (Japan ver 1.05)", ["Japan"]],
      ["Rampart (World/US)", ["World", "USA"]],
      ["Galaga (US / Japan)", ["USA", "Japan"]],
      ["Gauntlet (Europe / USA / Japan / Asia)", ["Europe", "USA", "Japan", "Asia"]],
      ["Gunforce (USA and Canada)", ["USA"]],
      ["Hong Kong 97 (Hong Kong version)", ["Hong Kong"]],
    ];
    for (const [title, regions] of cases) assert.deepEqual(regionsIn(title), regions, title);
  });

  it("is not read from a set number, a version or a word that only begins with a region", () => {
    for (const title of ["1943 (bootleg, set 1)", "Puzzle Bobble (ver. 100)", "Galaxian (Midway set 2)", "Bootleg Sampler (Made in USA)", "F-15 (USAF)", "Pisco (Chilean bootleg)", "Gauntlet (1986)(US Gold)", "Hawkeye (1988)(World Wide Expressive)", "Joe (Euro-Byte)", "Pele (World Cup)"]) {
      assert.deepEqual(regionsIn(title), [], title);
    }
  });

  it("is a tag of its own only when nothing but a set's date follows it", () => {
    assert.equal(isRegionTag("USA 940125"), true);
    assert.equal(isRegionTag("Euro"), true);
    assert.equal(isRegionTag("US set 1"), false, "the set is still worth telling a client");
  });
});

describe("languageNamed", () => {
  it("reads a translation tag in any brackets, or none", () => {
    assert.equal(languageNamed("Magic Madness (Magician) (Unl T+Fr)"), "Fr");
    assert.equal(languageNamed("Magic Madness (Magician) (Unl T+Eng)"), "En");
    assert.equal(languageNamed("Faxanadu (J) Retranslation (NES) (T-Eng) v1.04"), "En");
    assert.equal(languageNamed("Jetsons, The - Cogswell's Caper! (U) [T+ESP]"), "Es");
    assert.equal(languageNamed("Ganbare Goemon [T+Ger_1.00_Poe]_GER"), "De");
    assert.equal(languageNamed("Neugier (J) [T+Eng2.00_Haeleth&RPGOne]"), "En");
  });

  it("reads a language's name, a three-letter code standing alone, or a language list", () => {
    assert.equal(languageNamed("Super Mario Bros. 3 - The Forgotten Worlds (French)"), "Fr");
    assert.equal(languageNamed("Dr Robotnik's Mean Bean Machine - Español Latino"), "Es");
    assert.equal(languageNamed("Pokemon FireRed Deutsch Patch v025"), "De");
    assert.equal(languageNamed("CMW TMC (Portugues Brasileiro)"), "Pt");
    assert.equal(languageNamed("FOTNS_ENG_V1_1"), "En");
    assert.equal(languageNamed("[GER 1.2.2 GlostU] EarthBound"), "De");
    assert.equal(languageNamed("Streets of Rage 2 (Fr) mod par Chronoss"), "Fr");
  });

  it("is null when the name names none, or several and no translation tag", () => {
    assert.equal(languageNamed("SMB2J Simplification (C)"), null);
    assert.equal(languageNamed("FF6 T-Edition 2.9.0"), null);
    assert.equal(languageNamed("akimw_it_patch_hamburger"), null);
    assert.equal(languageNamed("sd3_eng_ita_v100_beta"), null);
    assert.equal(languageNamed("Magical-Popn-ENG-AGTP_ESP"), null);
    assert.equal(languageNamed("Rom Hack Deluxe"), null);
    // A language of the voices or the sprites, not of the text.
    assert.equal(languageNamed("TT1 - Patch 006 (Japanese Voice)"), null);
    assert.equal(languageNamed("Kenseiden - Korean Sprite HACK v1"), null);
  });
});

describe("a TOSEC name", () => {
  it("is split at its date into the title and the publisher after it", () => {
    assert.deepEqual(tosecName("10th Frame (1986)(U.S. Gold)[a].tzx"), { title: "10th Frame", publisher: "U.S. Gold", rest: "[a].tzx" });
    assert.equal(tosecName("Tetris v1.1 (19xx)(-)(US).nes")?.title, "Tetris v1.1");
    assert.equal(tosecName("Game (demo) (1986-05-12)(Pub).d64")?.title, "Game (demo)");
  });

  it("is not a No-Intro or libretro name, nor a title ending in a year", () => {
    assert.equal(tosecName("Tetris (USA).nes"), null);
    assert.equal(tosecName("10th Frame (US Gold Ltd)"), null);
    assert.equal(tosecName("Ys (1987).dsk"), null);
  });

  it("gives its country codes as regions, which a name of another convention does not have", () => {
    assert.deepEqual(nameRegions("Bomber Man Special (1986)(Hudson Soft)(JP)"), ["Japan"]);
    assert.deepEqual(nameRegions("Alien Planet (1990)(The Guild)(GB)(en)"), ["UK"]);
    assert.deepEqual(nameRegions("Game (1990)(Pub)(EU-US)"), ["Europe", "USA"]);
    // A copyright status (`PD`) or a TOSEC country unread as a region is none; outside a TOSEC name nothing new is read.
    assert.deepEqual(nameRegions("Game (1990)(Pub)(PD)"), []);
    assert.deepEqual(nameRegions("Game (DE)"), regionsIn("Game (DE)"));
  });
});
