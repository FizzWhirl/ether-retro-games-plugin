// Argosy's library sync filters, run against the payloads the plugin serves.
//
// Argosy decides per rom whether a sync keeps it (`data/remote/romm/RomMSyncFilter.kt`,
// `shouldSyncRom`, read at Argosy 3.8.0 `68d5883ed`), and classes a kept rom as a hack or a
// translation (`RomMSiblingIdentity.kt`). The rules below say in this repository's words what those
// files do; no Argosy code is here (it is GPL-3). `docs/client-landscape.md`, "Argosy's sync
// filters", lists each filter and what the plugin's payload gives it.
//
// What each rule reads, all lower-cased:
//
//   * a release keyword (`beta`; `proto` or `debug`; `demo` or `sample`; `pirate`, `unl` or
//     `aftermarket`): in `revision`, as the start of a tag, or as `(<keyword>` in `name` or `fs_name`;
//   * a hack: `hack` in `revision` or in a tag, or in `name` alone `[h…]` (letters, digits, spaces),
//     `[…hack…]` or `(…hack…)` with `hack` a word;
//   * a bad dump, always on: `[b]`, `[o]` or `[p]` with digits, in `name` or `fs_name`;
//   * regions: with none chosen, or a rom naming none, it passes; otherwise any of its `regions`
//     equal to a chosen one (case aside) includes it in include mode and excludes it in exclude mode;
//   * a working file, always on: the extension of `fs_name` among RomM's excluded ones or a save.
//
// Argosy's defaults exclude betas, prototypes and demos, and keep hacks and unlicensed games.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Game } from "../src/catalogue.ts";
import { clientFileName, setFileName } from "../src/index-catalogue.ts";
import { itemPayload } from "../src/romm/payload.ts";
import type { GameMetadata } from "../src/sources/catalogue-metadata.ts";
import type { ReleaseKind } from "../src/sources/release-kinds.ts";

interface Filters {
  regions: string[];
  mode: "include" | "exclude";
  beta: boolean;
  proto: boolean;
  demo: boolean;
  hack: boolean;
  unlicensed: boolean;
}

const DEFAULTS: Filters = { regions: [], mode: "exclude", beta: true, proto: true, demo: true, hack: false, unlicensed: false };
const NONE: Filters = { ...DEFAULTS, beta: false, proto: false, demo: false };

interface Rom {
  name: string;
  fs_name: string;
  revision: string | null;
  tags: string[];
  regions: string[];
}

function lower(rom: Rom): { name: string; file: string; revision: string; tags: string[] } {
  return { name: rom.name.toLowerCase(), file: rom.fs_name.toLowerCase(), revision: (rom.revision ?? "").toLowerCase(), tags: rom.tags.map((tag) => tag.toLowerCase()) };
}

function names(rom: Rom, ...keywords: string[]): boolean {
  const { name, file, revision, tags } = lower(rom);
  return keywords.some((keyword) => revision.includes(keyword) || tags.some((tag) => tag.startsWith(keyword)) || `${name} ${file}`.includes(`(${keyword}`));
}

function hacked(rom: Rom): boolean {
  const { name, revision, tags } = lower(rom);
  return (
    revision.includes("hack") ||
    tags.some((tag) => tag.includes("hack")) ||
    /\[h[0-9a-z ]*\]/.test(name) ||
    /\[.*\bhack\b.*\]/.test(name) ||
    /\(.*\bhack\b.*\)/.test(name)
  );
}

/** Whether Argosy's sync keeps the rom, and the first rule that drops it when it does not. */
function argosy(rom: Rom, filters: Filters): "kept" | string {
  const extension = /\.([a-z0-9]{1,10})$/i.exec(rom.fs_name)?.[1]?.toLowerCase();
  if (extension !== undefined && (["db", "ini", "tmp", "bak", "lock", "log", "cache", "crdownload", "srm", "sav", "state"].includes(extension) || /^state\d+$/.test(extension))) return "working file";
  const { name, file } = lower(rom);
  if (/\[[bop][0-9]*\]/.test(name) || /\[[bop][0-9]*\]/.test(file)) return "bad dump";
  if (filters.regions.length > 0 && rom.regions.length > 0) {
    const chosen = rom.regions.some((region) => filters.regions.some((wanted) => wanted.toLowerCase() === region.toLowerCase()));
    if (chosen !== (filters.mode === "include")) return "region";
  }
  if (filters.beta && names(rom, "beta")) return "beta";
  if (filters.proto && names(rom, "proto", "debug")) return "prototype";
  if (filters.demo && names(rom, "demo", "sample")) return "demo";
  if (filters.hack && hacked(rom)) return "hack";
  if (filters.unlicensed && names(rom, "pirate", "unl", "aftermarket")) return "unlicensed";
  return "kept";
}

/** How Argosy files a kept rom among its siblings: a translation first, then a hack. */
function variant(rom: Rom): "translation" | "hack" | "game" {
  if (rom.tags.some((tag) => tag.toLowerCase() === "translation")) return "translation";
  if (rom.tags.some((tag) => tag.toLowerCase() === "hack" || tag.toLowerCase().startsWith("patched-"))) return "hack";
  return "game";
}

let nextId = 1;
interface Serving {
  /** The build's metadata of the game: its IGDB id makes it identified. */
  metadata?: GameMetadata;
  /** Files of a set, which is then named as the catalogue names a set (`setFileName`). */
  parts?: string[];
  /** Grout's listing, which keeps the full title as `name`. */
  fullTitle?: boolean;
}
function served(platformSlug: string, title: string, rom: string, kind?: ReleaseKind, serving: Serving = {}): Rom {
  const files = serving.parts ?? [rom];
  const game: Game = {
    id: nextId++,
    platformSlug,
    title,
    fsName: files.length > 1 ? setFileName(title) : clientFileName(platformSlug, title, rom),
    region: "",
    revision: "",
    parts: files.map((romName) => ({ romName, size: 1024, crc32: "00000000", md5: "", sha1: "" })),
    ...(kind === undefined ? {} : { kind }),
  };
  return itemPayload(game, { ...(serving.metadata === undefined ? {} : { metadata: serving.metadata }), ...(serving.fullTitle === true ? { fullTitle: true } : {}) }) as unknown as Rom;
}
const IGDB = (id: number): GameMetadata => ({ ids: { IGDB: String(id) } });

// Representative games, each as the catalogue titles it (real titles where one was at hand).
const RA_HACK = served("snes", "SMW - World's Hardest Hack (Sweetdude)", "SMW - World's Hardest Hack (Sweetdude).sfc", "hack");
const RA_HACK_UNNAMED = served("snes", "Super Metroid - Super Duper Metroid (v2.1) (Metaquarius)", "Super Metroid - Super Duper Metroid (v2.1) (Metaquarius).sfc", "hack");
const RA_HACK_BETA = served("gba", "Pokemon FireRed - Orange Islands (Beta) (v5.7) (kalarie)", "Pokemon FireRed - Orange Islands (Beta) (v5.7) (kalarie).gba", "hack");
const RA_TRANSLATION = served("gba", "Mother 3 (Japan) (En) (v1.3) (Chewy-Jeffman-Tomato)", "Mother 3 (Japan) (En) (v1.3) (Chewy-Jeffman-Tomato).gba", "translation");
const TOSEC_HACK = served("amiga", "Sherman M4 v1.1 (1989)(Loriciel)[h FLT - Zombie Boys]", "Sherman M4 v1.1 (1989)(Loriciel)[h FLT - Zombie Boys].adf", "hack");
const FAN_TRANSLATION = served("snes", "Fire Emblem - Thracia 776 (Japan) [T-En by Project Naga v1.0]", "Fire Emblem - Thracia 776 (Japan) [T-En by Project Naga v1.0].sfc", "translation");
const BETA = served("gb", "Vegas Stakes (USA) (Beta)", "Vegas Stakes (USA) (Beta).gb");
const PROTO = served("genesis", "Pit Fighter (USA) (Proto)", "Pit Fighter (USA) (Proto).md");
const PROTO_IN_A_GROUP = served("atari2600", "Asterix (NTSC, prototype)", "Asterix (NTSC, prototype).a26");
const DEMO = served("psx", "Crash Bandicoot (USA) (Demo)", "Crash Bandicoot (USA) (Demo).chd", "demo");
const KIOSK = served("nds", "Mario Kart DS (USA) (Kiosk)", "Mario Kart DS (USA) (Kiosk).nds", "demo");
const DEMO_IN_A_GROUP = served("atari2600", "Stay Frosty 2 (NTSC, demo)", "Stay Frosty 2 (NTSC, demo).a26");
const UNLICENSED = served("atari2600", "Halo 2600 (World) (Aftermarket) (Unl)", "Halo 2600 (World) (Aftermarket) (Unl).a26");
const PIRATE_IN_A_GROUP = served("atari800", "Mega Cartridge 01 (Chile, pirate)", "Mega Cartridge 01 (Chile, pirate).car");
const PIRATE = served("amiga", "Kick Off 2 - KOA Competition v0.75 (2005)(Anco)[p Camber, Steve]", "Kick Off 2 - KOA Competition v0.75 (2005)(Anco)[p Camber, Steve].adf", "pirate");
const HOMEBREW = served("gba", "Apotris (World) (v4.1.0) (Aftermarket) (Unl)", "Apotris (World) (v4.1.0) (Aftermarket) (Unl).gba");
const MULTI_REGION = served("genesis", "Sonic The Hedgehog (USA, Europe)", "Sonic The Hedgehog (USA, Europe).md");
const POLAND = served("amiga", "Amiga Computer Studio Cover CD 6-98 (Poland)", "Amiga Computer Studio Cover CD 6-98 (Poland).adf");
const SCANDINAVIA = served("ps2", "Buzz! The Pop Quiz (Scandinavia) (Sv,No,Da)", "Buzz! The Pop Quiz (Scandinavia) (Sv,No,Da).chd");
const DOS = served("dos", "Commander Keen 1 v1.31 (1990)(Apogee Software)", "Commander Keen 1 v1.31 (1990)(Apogee Software).zip");
const ARCADE = served("arcade", "Dungeons & Dragons: Tower of Doom (Europe 940412)", "ddtod.zip");
const ARCADE_BETA = served("arcade", "Violent Vengeance (beta 3.28)", "violentv.zip");
const PLAIN = served("snes", "Super Mario World (USA)", "Super Mario World (USA).sfc");
// Titles whose text Argosy's name rules misread, and releases they miss.
const AMIGA_HD = served("amiga", "Movie Maker 2 [HD]", "Movie Maker 2 (1995)(Psycho Software)[HD].adf");
const HOMECOMPUTER = served("vic-20", "Mister Jump [Homecomputer] [type-in]", "Mister Jump (1985-04)(Tronic Verlag)(de)[Homecomputer][type-in].d64");
const PIRATE_SOFTWARE = served("zxs", "Apache Raid!! (Pirate Software Ltd)", "Apache Raid.tzx");
const PIRATE_SOFTWARE_SET = served("zxs", "Call Me Psycho (Pirate Software Ltd)", "", undefined, { parts: ["Call Me Psycho.tzx", "Call Me Psycho (System 4).tzx"] });
const UNLIMITED = served("amiga", "Rick Dangerous (Unlimited Lives) (Europe)", "Rick Dangerous (Unlimited Lives) (Europe).adf");
const BOOTLEG = served("arcade", "The King of Fighters '97 Chongchu Jianghu Plus 2003 (bootleg)", "kof97cjp.zip", "pirate");
const BOOTLEG_PROTO = served("arcade", "Choutetsu Brikin'ger / Iron Clad (prototype, bootleg)", "ironclad.zip", "pirate");
const HACK_IN_BRACKETS = served("atari800", "Laser Strike (USA) [Space Invaders hack]", "Laser Strike (19xx)(Stedek Software)(US)[Space Invaders hack].xex");
const HACK_IN_BRACKETS_IDENTIFIED = served("atari800", "Sperm Invaders [Space Invaders hack]", "Sperm Invaders (1983)(Schmidlap)(PD)[Space Invaders hack].xex", undefined, { metadata: IGDB(7) });
// An identified game is named as RomM names it, without the title's tags.
const IDENTIFIED = served("snes", "Super Mario World (USA)", "Super Mario World (USA).sfc", undefined, { metadata: IGDB(1070) });
const IDENTIFIED_BETA = served("gb", "Vegas Stakes (USA) (Beta)", "Vegas Stakes (USA) (Beta).gb", undefined, { metadata: IGDB(5) });
const IDENTIFIED_TRANSLATION = served("snes", "Fire Emblem - Thracia 776 (Japan) [T-En by Project Naga v1.0]", "Fire Emblem - Thracia 776 (Japan) [T-En by Project Naga v1.0].sfc", "translation", { metadata: IGDB(3) });
const IDENTIFIED_FOR_GROUT = served("snes", "Super Mario World (USA)", "Super Mario World (USA).sfc", undefined, { metadata: IGDB(1070), fullTitle: true });

describe("Argosy's sync filters on what the plugin serves", () => {
  it("keeps every game with every filter off, but a bad dump", () => {
    for (const rom of [RA_HACK, RA_TRANSLATION, TOSEC_HACK, BETA, PROTO, DEMO, KIOSK, UNLICENSED, HOMEBREW, MULTI_REGION, POLAND, DOS, ARCADE, PLAIN]) {
      assert.equal(argosy(rom, NONE), "kept", rom.name);
    }
    // A bad-dump tag Argosy reads as one (`[p]`, `[b1]`) is dropped whatever the filters say;
    // `[p Camber, Steve]` is not one, so the pirate kind's tag is what the unlicensed filter reads.
    assert.equal(argosy(PIRATE, NONE), "kept");
  });

  it("drops betas, prototypes and demos by default, wherever the title says so", () => {
    assert.equal(argosy(BETA, DEFAULTS), "beta");
    assert.equal(argosy(ARCADE_BETA, DEFAULTS), "beta");
    assert.equal(argosy(PROTO, DEFAULTS), "prototype");
    assert.equal(argosy(PROTO_IN_A_GROUP, DEFAULTS), "prototype");
    assert.equal(argosy(DEMO, DEFAULTS), "demo");
    assert.equal(argosy(DEMO_IN_A_GROUP, DEFAULTS), "demo");
    for (const rom of [PLAIN, MULTI_REGION, DOS, ARCADE, RA_TRANSLATION, FAN_TRANSLATION, RA_HACK, UNLICENSED, HOMEBREW]) {
      assert.equal(argosy(rom, DEFAULTS), "kept", rom.name);
    }
  });

  it("drops a release the catalogue classes as a demo, kiosk builds among them", () => {
    assert.ok(KIOSK.tags.includes("Demo"), `${KIOSK.name}: ${KIOSK.tags.join(", ")}`);
    assert.equal(argosy(KIOSK, DEFAULTS), "demo");
  });

  it("drops a hack with Exclude ROM Hacks, however it is named", () => {
    const filters = { ...NONE, hack: true };
    for (const rom of [RA_HACK, RA_HACK_UNNAMED, RA_HACK_BETA, TOSEC_HACK]) {
      assert.equal(argosy(rom, filters), "hack", `${rom.name}: ${rom.tags.join(", ")}`);
      assert.equal(variant(rom), "hack", rom.name);
    }
    for (const rom of [RA_TRANSLATION, FAN_TRANSLATION, PLAIN, HOMEBREW]) assert.equal(argosy(rom, filters), "kept", rom.name);
  });

  it("files a translation as a translation, and keeps it with Exclude ROM Hacks", () => {
    for (const rom of [RA_TRANSLATION, FAN_TRANSLATION]) {
      assert.equal(variant(rom), "translation", `${rom.name}: ${rom.tags.join(", ")}`);
      assert.equal(argosy(rom, { ...NONE, hack: true }), "kept", rom.name);
    }
    assert.equal(variant(PLAIN), "game");
    assert.deepEqual(RA_TRANSLATION.regions, ["Japan"]);
  });

  it("drops pirate, unlicensed and aftermarket releases with Exclude Unlicensed", () => {
    const filters = { ...NONE, unlicensed: true };
    for (const rom of [UNLICENSED, HOMEBREW, PIRATE, PIRATE_IN_A_GROUP]) assert.equal(argosy(rom, filters), "unlicensed", `${rom.name}: ${rom.tags.join(", ")}`);
    for (const rom of [PLAIN, DOS, ARCADE, RA_TRANSLATION]) assert.equal(argosy(rom, filters), "kept", rom.name);
  });

  it("includes and excludes by every region a title names", () => {
    assert.deepEqual(MULTI_REGION.regions, ["USA", "Europe"]);
    assert.equal(argosy(MULTI_REGION, { ...NONE, regions: ["Europe"], mode: "include" }), "kept");
    assert.equal(argosy(MULTI_REGION, { ...NONE, regions: ["USA"], mode: "exclude" }), "region");
    assert.equal(argosy(PLAIN, { ...NONE, regions: ["Japan"], mode: "include" }), "region");
  });

  it("names the regions beyond Argosy's list, so an include list leaves them out", () => {
    // A rom naming no region passes any region filter: a Polish release read as region-less was
    // kept by "include USA".
    assert.deepEqual(POLAND.regions, ["Poland"]);
    assert.deepEqual(SCANDINAVIA.regions, ["Scandinavia"]);
    assert.deepEqual(PIRATE_IN_A_GROUP.regions, ["Chile"]);
    for (const rom of [POLAND, SCANDINAVIA, PIRATE_IN_A_GROUP]) assert.equal(argosy(rom, { ...NONE, regions: ["USA"], mode: "include" }), "region", rom.name);
  });

  it("reads an arcade set's region from FinalBurn Neo's dated tag", () => {
    assert.deepEqual(ARCADE.regions, ["Europe"]);
    assert.equal(argosy(ARCADE, { ...NONE, regions: ["Europe"], mode: "include" }), "kept");
    assert.equal(argosy(ARCADE, { ...NONE, regions: ["USA"], mode: "include" }), "region");
  });

  it("lets a game naming no region through any region filter", () => {
    for (const rom of [DOS, RA_HACK]) {
      assert.deepEqual(rom.regions, [], rom.name);
      assert.equal(argosy(rom, { ...NONE, regions: ["USA"], mode: "include" }), "kept", rom.name);
    }
  });

  it("never serves a working file", () => {
    for (const rom of [DOS, ARCADE, PLAIN, RA_HACK]) assert.notEqual(argosy(rom, NONE), "working file", rom.fs_name);
  });
});

describe("a game's release tags", () => {
  it("are each part of a group, as RomM splits them", () => {
    assert.deepEqual(PROTO_IN_A_GROUP.tags, ["NTSC", "prototype"]);
    assert.deepEqual(PIRATE_IN_A_GROUP.tags, ["pirate"]);
  });

  it("hold the square-bracketed groups too, as RomM's do, a fan translation's as Translation", () => {
    assert.deepEqual(HACK_IN_BRACKETS.tags, ["Space Invaders hack"]);
    assert.deepEqual(TOSEC_HACK.tags, ["1989", "Loriciel", "h FLT - Zombie Boys", "Hack"]);
    assert.deepEqual(FAN_TRANSLATION.tags, ["Translation"]);
  });

  it("leave out a credit or a phrase that only starts like a release tag", () => {
    assert.deepEqual(PIRATE_SOFTWARE.tags, []);
    assert.deepEqual(UNLIMITED.tags, []);
  });

  it("call a bootleg a pirate copy", () => {
    assert.deepEqual(BOOTLEG.tags, ["bootleg", "Pirate"]);
    assert.deepEqual(BOOTLEG_PROTO.tags, ["prototype", "bootleg", "Pirate"]);
  });

  it("say the catalogue's kind of release where Argosy has a filter or a class for it", () => {
    assert.deepEqual(RA_HACK.tags, ["Sweetdude", "Hack"]);
    assert.deepEqual(RA_TRANSLATION.tags, ["Chewy-Jeffman-Tomato", "Translation"]);
    assert.deepEqual(DEMO.tags, ["Demo"], "a title that says it already is not told twice");
    assert.deepEqual(PIRATE.tags, ["2005", "Anco", "p Camber", "Steve", "Pirate"]);
    assert.deepEqual(PLAIN.tags, []);
  });
});

describe("a game's name", () => {
  it("is RomM's for an identified game: the title without its trailing tags", () => {
    assert.equal(IDENTIFIED.name, "Super Mario World");
    assert.equal(IDENTIFIED_BETA.name, "Vegas Stakes");
    assert.equal(IDENTIFIED_TRANSLATION.name, "Fire Emblem - Thracia 776");
    // Every tag is still served elsewhere.
    assert.equal(IDENTIFIED.fs_name, "Super Mario World (USA).sfc");
    assert.deepEqual(IDENTIFIED.regions, ["USA"]);
    assert.deepEqual(IDENTIFIED_BETA.tags, ["Beta"]);
    assert.deepEqual(IDENTIFIED_TRANSLATION.tags, ["Translation"]);
    assert.equal((IDENTIFIED as unknown as { fs_name_no_tags: string }).fs_name_no_tags, "Super Mario World");
  });

  it("keeps the title for a game no metadata identifies, so its releases stay apart in a list", () => {
    // Argosy groups releases by their ids; with none, each is its own row, shown by name alone.
    assert.equal(PLAIN.name, "Super Mario World (USA)");
    assert.equal(RA_HACK.name, "SMW - World's Hardest Hack (Sweetdude)");
    assert.equal((PLAIN as unknown as { fs_name_no_tags: string }).fs_name_no_tags, "Super Mario World");
  });

  it("is the full title for Grout, which keys downloads by it and shows it without regions", () => {
    assert.equal(IDENTIFIED_FOR_GROUT.name, "Super Mario World (USA)");
  });

  it("keeps a group Argosy misreads out of the form its rule reads", () => {
    assert.equal(AMIGA_HD.name, "Movie Maker 2 (HD)");
    assert.equal(HOMECOMPUTER.name, "Mister Jump (Homecomputer) [type-in]");
    assert.equal(PIRATE_SOFTWARE.name, "Apache Raid!! [Pirate Software Ltd]");
    assert.equal(PIRATE_SOFTWARE_SET.fs_name, "Call Me Psycho [Pirate Software Ltd]");
    assert.equal(HACK_IN_BRACKETS.name, "Laser Strike (USA) [Space Invaders hack]", "a hack named in brackets stays one");
  });
});

describe("Argosy's name rules on what the plugin serves", () => {
  it("keeps a game whose title only looks like a hack or a pirate copy", () => {
    for (const rom of [AMIGA_HD, HOMECOMPUTER]) assert.equal(argosy(rom, { ...NONE, hack: true }), "kept", `${rom.name}: ${rom.tags.join(", ")}`);
    for (const rom of [PIRATE_SOFTWARE, PIRATE_SOFTWARE_SET, UNLIMITED]) assert.equal(argosy(rom, { ...NONE, unlicensed: true }), "kept", `${rom.name} / ${rom.fs_name}: ${rom.tags.join(", ")}`);
  });

  it("drops a bootleg with Exclude Unlicensed", () => {
    for (const rom of [BOOTLEG, BOOTLEG_PROTO]) assert.equal(argosy(rom, { ...NONE, unlicensed: true }), "unlicensed", rom.name);
  });

  it("still drops a hack its title names in brackets, named or not", () => {
    for (const rom of [HACK_IN_BRACKETS, HACK_IN_BRACKETS_IDENTIFIED]) assert.equal(argosy(rom, { ...NONE, hack: true }), "hack", `${rom.name}: ${rom.tags.join(", ")}`);
  });

  it("still drops an identified beta, and files an identified translation", () => {
    assert.equal(argosy(IDENTIFIED_BETA, DEFAULTS), "beta");
    assert.equal(variant(IDENTIFIED_TRANSLATION), "translation");
  });
});
