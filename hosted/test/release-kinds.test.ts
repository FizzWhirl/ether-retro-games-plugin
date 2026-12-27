import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_LISTED, LISTED_KINDS, isListed, listedFingerprint, originalTitle, releaseKind } from "../src/sources/release-kinds.ts";
import { signaturesIn, type RomSignature } from "../src/sources/hasheous.ts";
import { listedKinds } from "../src/settings.ts";
import { convertKinds, playedForms } from "../src/sources/ingest.ts";
import type { DatRecord } from "../src/sources/dat.ts";

describe("the kind of a release", () => {
  const cases: Array<[string, ReturnType<typeof releaseKind>]> = [
    ["Super Mario Bros. (World).nes", null],
    ["Pac-Man (1983)(Atarisoft)[b].bin", "bad"],
    ["Pac-Man (1983)(Atarisoft)[b2 corrupt].bin", "bad"],
    ["Zelda (2003)(Pittman, Kyle)(NTSC)[h][Adventure].bin", "hack"],
    ["Super Mario World (USA) (Hack)", "hack"],
    ["Commando (1985)(Elite)[cr Triad].d64", "crack"],
    ["Contra (Asia) (Pirate).nes", "pirate"],
    ["Elite (1985)(Firebird)[t +2 Hokuto Force].d64", "trainer"],
    ["Sonic (Europe)[t1].sms", "trainer"],
    ["Galaga (1983)(Namco)[o].bin", "overdump"],
    ["Defender (1981)(Atari)[m].bin", "modified"],
    ["[BIOS] Nintendo 64 - PIF (USA).bin", "bios"],
    ["Sega CD BIOS (USA) (BIOS).bin", "bios"],
    ["Controller Test (USA) (Program).nes", "program"],
    ["Sonic the Hedgehog (USA) (Demo).md", "demo"],
    ["Ridge Racer (Japan) (Kiosk).bin", "demo"],
  ];
  for (const [name, expected] of cases) {
    it(`${name} is ${expected ?? "a game"}`, () => assert.equal(releaseKind([name]), expected));
  }

  it("calls an arcade bootleg a pirate copy, as the Pirate copies switch says, but not a game named so", () => {
    for (const name of [
      "The King of Fighters '97 Chongchu Jianghu Plus 2003 (bootleg)",
      "1942 (Revision A, bootleg)",
      "Street Fighter II: The World Warrior (Chinese bootleg)",
      "Defence Command (bootleg of Defender)",
      "Super Pang (bootleg?)",
      "Ginga Fukei Densetsu Sapphire (Japan) [bootleg]",
    ]) {
      assert.equal(releaseKind([name]), "pirate", name);
    }
    for (const name of ["Bootleg Sampler (Europe) (Made in USA)", "Sega Saturn Bootleg II - On the Road (USA)", "Bootleg Bandits", "SGDK Crappy Bootleg", "Apple Catcher (1990)(Bootleg Software)(PD)[inc. source code, AMOS].adf"]) {
      assert.equal(releaseKind([name]), null, name);
    }
  });

  it("calls a set any of whose tags says hack a hack, but not a publisher named so", () => {
    for (const name of [
      "Cadillacs and Dinosaurs Readjusted (Hack, v1.4)",
      "Captain Commando (Playable Boss, Hack)",
      "Blazing Star (Stage Select Hack)",
      "Cake Fighter (hack of Twinkle Star Sprites)",
      "1943: Midway Kaisen (Japan, no protection hack)",
      "Ambush (hack?)",
      "Terranigma (Europe) (Font Hack) (v1.0) (MopoZ)",
      // A hacked bootleg is a hack, as a hacked translation is.
      "1943: Battle of Midway (bootleg, hack of Japan set, set 1)",
    ]) {
      assert.equal(releaseKind([name]), "hack", name);
    }
    for (const name of [
      "Hacker (1985)(Activision)",
      "Goa Brudbilder 1 (2004-08-01)(Hack 'n' Trade).d64",
      "Oso (2012-02-11)(Hack n' Trade).d64",
      "Stag - The Next Generation (1997)(Hack'n'Trade)(Disk 2 of 2).adf",
      "Hunter Killer & Twylyte (1990)(Hack & Slash Co).adf",
    ]) {
      assert.equal(releaseKind([name]), null, name);
    }
  });

  it("tells fixes and translations apart, and a trainer's [t] from a translation's [T+]", () => {
    assert.equal(releaseKind(["Mother (Japan)[T+Eng1.0_DemiForce].nes"]), "translation");
    assert.equal(releaseKind(["Seiken Densetsu 3 (Japan)[T-Ger].sfc"]), "translation");
    assert.equal(releaseKind(["Elite (1985)(Firebird)[tr fr].d64"]), "translation");
    assert.equal(releaseKind(["Elite (1985)(Firebird)[f NTSC].d64"]), "fix");
    assert.equal(releaseKind(["x.d64"], { source: "TOSEC", flags: ["tr"], categories: ["Games"] }), "translation");
    assert.equal(releaseKind(["x.d64"], { source: "TOSEC", flags: ["f"], categories: ["Games"] }), "fix");
  });

  it("names the game a translation was made from, without its tag and the tags after it", () => {
    const cases: Array<[string, string | null]> = [
      ["Tetris (Japan) [T-En by Someone v1.0]", "Tetris (Japan)"],
      ["Tetris (Japan) (Rev 1) [T-En by Someone v1.0] [n]", "Tetris (Japan) (Rev 1)"],
      ["Mother (J) [T+Eng1.0_DemiForce][h]", "Mother (J)"],
      ["Elite (1985)(Firebird)(JP)[tr en]", "Elite (1985)(Firebird)(JP)"],
      ["Elite (1985)(Firebird)[tr]", "Elite (1985)(Firebird)"],
      ["Ys (Japan) (T-En by Group v2]", "Ys (Japan)"],
      ["Elite (1985)(Firebird)[t +2 Hokuto Force]", null],
      ["Super Mario Bros. (World)", null],
      ["[T+Eng]", null],
    ];
    for (const [title, original] of cases) assert.equal(originalTitle(title), original, title);
    assert.equal(releaseKind(["Ys (Japan) (T-En by Group v2]"]), "translation", "the tag that names an original is a translation's");
  });

  it("keeps betas, prototypes, unlicensed and homebrew games", () => {
    for (const name of ["Star Fox 2 (Japan) (Beta)", "Cave In (2008)(Homebrew)", "Action 52 (USA) (Unl)", "Mega Man (USA) (Proto)"]) {
      assert.equal(releaseKind([name]), null, name);
    }
  });

  it("reads the flags and categories a Hasheous record carries", () => {
    assert.equal(releaseKind(["x.d64"], { source: "TOSEC", flags: ["cr"] }), "crack");
    assert.equal(releaseKind(["x.nes"], { source: "NoIntros", bad: true }), "bad");
    assert.equal(releaseKind(["x.d64"], { source: "TOSEC", flags: [], categories: ["Applications"] }), "program");
    assert.equal(releaseKind(["x.d64"], { source: "TOSEC", flags: [], categories: ["Demos"] }), "demo");
    assert.equal(releaseKind(["x.st"], { source: "TOSEC", flags: [], categories: ["Operating Systems"] }), "bios");
    assert.equal(releaseKind(["x.d64"], { source: "TOSEC", flags: [], categories: ["Games", "Compilations"] }), null);
  });

  it("leaves a TOSEC record with no category to its name, because on consoles those are games", () => {
    // Famicom Disk System: 329 of 991 TOSEC records carry no category, Donkey Kong among them.
    assert.equal(releaseKind(["Donkey Kong (1981)(Nintendo).fds"], { source: "TOSEC", flags: [], categories: [] }), null);
  });
});

describe("a dump read marks each record's kind and leaves out sources that name nothing", () => {
  const rom = (name: string, source: string, sha1: string, extra: Record<string, unknown> = {}) => ({
    Name: name,
    Size: 1024,
    Crc: "00000000",
    Md5: "",
    Sha1: sha1,
    Sha256: "",
    SignatureSource: source,
    Country: {},
    ...extra,
  });
  const game = (roms: unknown[]) => ({ Name: "Game", Attributes: [{ attributeName: "ROMs", Value: roms }] });

  it("keeps a ScreenScraper record only beside a trusted record of the same file", () => {
    const records = signaturesIn(
      game([
        rom("Game (USA).nes", "NoIntros", "a".repeat(40)),
        rom("Game (USA, Europe).nes", "ScreenScraper", "a".repeat(40)),
        rom("Game (Hacked).nes", "ScreenScraper", "b".repeat(40)),
      ]),
    );
    assert.deepEqual(
      records.map((record) => `${record.source} ${record.romName}`),
      ["NoIntros Game (USA).nes", "ScreenScraper Game (USA, Europe).nes"],
    );
  });

  it("marks a record its own fields name as another kind, and keeps it for conversion to decide", () => {
    const records = signaturesIn(
      game([
        rom("Game (1985)(Pub).d64", "TOSEC", "c".repeat(40), { Attributes: { categories: ["Games"] } }),
        rom("Game (1985)(Pub)[a].d64", "TOSEC", "d".repeat(40), { Attributes: { a: "", cr: "Triad", categories: ["Games"] } }),
        rom("Game Editor (1985)(Pub).d64", "TOSEC", "e".repeat(40), { Attributes: { categories: ["Applications"] } }),
        rom("Game (USA).nes", "NoIntros", "f".repeat(40), { Attributes: { "file.bad": "" } }),
      ]),
    );
    assert.deepEqual(
      records.map((record) => `${record.romName} ${record.kind ?? "game"}`),
      ["Game (1985)(Pub).d64 game", "Game (1985)(Pub)[a].d64 crack", "Game Editor (1985)(Pub).d64 program", "Game (USA).nes bad"],
    );
  });
  it("reads the game's name too, which alone may say BIOS", () => {
    const records = signaturesIn({ Name: "[BIOS] Kickstart", Attributes: [{ attributeName: "ROMs", Value: [rom("Kickstart (A500).rom", "NoIntros", "a".repeat(40))] }] });
    assert.equal(records[0]?.kind, "bios");
  });
});

describe("the forms of a game a platform plays", () => {
  const record = (gameName: string, romName: string): DatRecord => ({
    gameName,
    romName,
    size: 1,
    crc32: "",
    md5: "",
    sha1: "",
    status: "",
    acceptable: true,
  });

  it("drops a form the platform does not play where the DAT lists one it does", () => {
    // No-Intro's Famicom Disk System DAT lists most disks as `.fds` and `.qd` under one name.
    const kept = playedForms(
      [record("Adian no Tsue (Japan)", "Adian no Tsue (Japan).fds"), record("Adian no Tsue (Japan)", "Adian no Tsue (Japan).qd")],
      ["fds"],
    );
    assert.deepEqual(kept.map((entry) => entry.romName), ["Adian no Tsue (Japan).fds"]);
  });

  it("keeps a game whose only form is another, and reads extensions in any case", () => {
    const kept = playedForms([record("Only QD (Japan)", "Only QD (Japan).qd"), record("Elite", "ELITE.TZX")], ["fds", "tzx"]);
    assert.deepEqual(kept.map((entry) => entry.romName), ["Only QD (Japan).qd", "ELITE.TZX"]);
  });
});

describe("the kinds the owner lists", () => {
  const signature = (game: string, romName: string, sha1: string, kind?: RomSignature["kind"]): RomSignature => ({
    gameName: game,
    romName,
    size: 1024,
    crc32: "00000000",
    md5: "",
    sha1,
    sha256: "",
    source: "NoIntros",
    region: "",
    ...(kind !== undefined ? { kind } : {}),
  });
  const pile = [
    signature("Mother", "Mother (Japan).nes", "1".repeat(40)),
    signature("Mother T+Eng", "Mother (Japan)[T+Eng].nes", "2".repeat(40), "translation"),
    signature("Contra Pirate", "Contra (Asia) (Pirate).nes", "3".repeat(40), "pirate"),
    signature("Demo", "Demo (USA) (Demo).nes", "4".repeat(40), "demo"),
  ];

  it("lists games, fixes and translations by default, as the drawer's switches do", () => {
    assert.deepEqual([...DEFAULT_LISTED].sort(), ["fix", "translation"]);
  });

  it("imports every kind, each marked, and no BIOS file (ADR-0076)", () => {
    const records = convertKinds([...pile, signature("PIF", "[BIOS] PIF (World).nes", "5".repeat(40), "bios")], {}).records;
    assert.deepEqual(
      records.map((record) => [record.romName, record.kind ?? null]),
      [
        // The default kinds convert together, as before ADR-0076; each other kind after, on its own.
        ["Mother (Japan).nes", null],
        ["Mother (Japan)[T+Eng].nes", "translation"],
        ["Contra (Asia) (Pirate).nes", "pirate"],
        ["Demo (USA) (Demo).nes", "demo"],
      ],
    );
  });

  it("converts each kind on its own, so a bad dump never decides a plain game's source", () => {
    // One Hasheous game holding a TOSEC bad dump and a No-Intro dump: converted together, No-Intro
    // would win for both; apart, each kind keeps its own record.
    const bad = { ...signature("Mother", "Mother (1989)(Nintendo)(JP)[b1].nes", "6".repeat(40), "bad"), source: "TOSEC" };
    const records = convertKinds([pile[0]!, bad], {}).records;
    assert.deepEqual(records.map((record) => [record.romName, record.kind ?? null]), [
      ["Mother (Japan).nes", null],
      ["Mother (1989)(Nintendo)(JP)[b1].nes", "bad"],
    ]);
  });

  it("never lists BIOS files or programs, whatever is passed", () => {
    assert.equal(isListed("bios", new Set(["bios", "program"] as const)), false);
    assert.equal(isListed("program", new Set(["bios", "program"] as const)), false);
  });

  it("always lists a plain game", () => {
    assert.equal(isListed(null, new Set()), true);
    assert.equal(isListed(undefined, new Set()), true);
  });

  it("reads the owner's picks, the defaults when absent, and gives one fingerprint per choice", () => {
    assert.deepEqual(listedKinds({}), new Set(DEFAULT_LISTED));
    assert.deepEqual(listedKinds({ listedKinds: ["hack", "fix"] }), new Set(["hack", "fix"]));
    assert.deepEqual(listedKinds({ listedKinds: [] }), new Set(), "every pick removed lists plain games only");
    assert.deepEqual(listedKinds({ listedKinds: ["bios", "nonsense"] }), new Set(), "never a choice");
    assert.equal(listedFingerprint(listedKinds({ listedKinds: ["translation", "hack", "fix"] })), "hack,fix,translation");
    assert.notEqual(listedFingerprint(listedKinds({})), listedFingerprint(listedKinds({ listedKinds: ["hack", "fix", "translation"] })));
    assert.equal(LISTED_KINDS.length, 10);
    assert.ok(!LISTED_KINDS.some((entry) => entry.kind === "bios" || entry.kind === "program"), "never a choice");
  });
});

describe("names the kind rules once missed (library audit, 2026-12-10)", () => {
  it("reads a BIOS updater as a program, and a translation's version as no virus", () => {
    assert.equal(releaseKind(["Harmony Bios Updater"]), "program");
    assert.equal(releaseKind(["Yuu Yuu Hakusho - Makyou Toitsusen (Japan) [tr en M.I.J.E.T.] [v071113]"]), "translation");
    assert.equal(releaseKind(["Game (1990)(Pub)[v]"]), "modified");
    assert.equal(releaseKind(["Metal Gear (1988-06)(Ultra Soft)(US)[tr fr Baron Galf][v1].nes"]), "translation");
    assert.equal(releaseKind(["3.15 IDU Firmware Update (USA).iso"]), "program");
  });
});

describe("a record's flags and its name", () => {
  it("answer together, the worse kind winning", () => {
    const name = "Final Fantasy III (1990-04-27)(Square)(JP)[tr en][b2].nes";
    assert.equal(releaseKind([name], { flags: ["tr"], source: "TOSEC" }), "bad");
    assert.equal(releaseKind(["Battle City (19xx)(-)(JP)[p2][tr ru Bishop][v1.1].nes"], { flags: ["tr"] }), "pirate");
    assert.equal(releaseKind(["Game (JP)[tr en].nes"], { flags: ["tr"] }), "translation");
    assert.equal(releaseKind(["Game (JP)[tr en].nes"], { flags: ["h"] }), "hack");
  });
});
