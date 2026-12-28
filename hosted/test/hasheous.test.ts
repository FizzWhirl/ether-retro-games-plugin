// The Hasheous dump converter.
//
// Four rules decide whether a dump becomes a truthful catalogue, and each was a
// real defect once, so each gets a test that would have caught it: one source per
// dump, dedupe by identity, disambiguate same-named games, normalise the region.
//
// The JSON shape here is copied from a live Arduboy dump rather than invented:
// games carry ROM signatures under `Attributes[].Value[]`, each with its own
// `SignatureSource`, and `Country` is an object of `{code: fullName}`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  bestSource,
  convertDump,
  dedupe,
  disambiguate,
  dumpHeader,
  dumpRecords,
  HasheousError,
  isDigitalOnly,
  isSpotPass,
  isTitleContent,
  regionToken,
  releaseStem,
  signaturesIn,
  type RomSignature,
  sourcesIn,
} from "../src/sources/hasheous.ts";
import { groupGames } from "../src/sources/ingest.ts";
import { mergeProviders } from "../src/sources/merge.ts";

interface RomInput {
  name: string;
  size?: number;
  crc?: string;
  sha1?: string;
  source?: string;
  country?: Record<string, string>;
  sha256?: string;
}

/** One game document, in the shape a dump actually uses. */
function game(name: string, roms: RomInput[]): unknown {
  return {
    Name: name,
    Attributes: [
      { attributeName: "Platform", Value: { Id: "1" } },
      {
        attributeName: "ROMs",
        Value: roms.map((rom) => ({
          Name: rom.name,
          Size: rom.size ?? 1024,
          Crc: rom.crc ?? "00000000",
          Md5: "",
          Sha1: rom.sha1 ?? "",
          Sha256: rom.sha256 ?? "",
          SignatureSource: rom.source ?? "NoIntros",
          Country: rom.country ?? {},
        })),
      },
    ],
  };
}

/**
 * One signature as a read would give it, built directly: a read now leaves out a source that names
 * nothing (`trustedOnly`), and the conversion tests feed such records on purpose.
 */
function sig(name: string, rom: RomInput): RomSignature {
  const regions = Object.values(rom.country ?? {}).filter((value): value is string => typeof value === "string" && value !== "").sort();
  return {
    gameName: name,
    romName: rom.name,
    size: rom.size ?? 1024,
    crc32: rom.crc ?? "00000000",
    md5: "",
    sha1: rom.sha1 ?? "",
    sha256: rom.sha256 ?? "",
    source: rom.source ?? "NoIntros",
    region: regions[0] ?? "",
  };
}

describe("signature extraction", () => {
  it("reads the fields the dump nests under Attributes", () => {
    const [record] = signaturesIn(
      game("Pico Racers", [
        {
          name: "Pico Racers.hex",
          size: 35052,
          crc: "119d3c47",
          sha1: "2".repeat(40),
          country: { World: "Worldwide" },
        },
      ]),
    );
    assert.ok(record);
    assert.equal(record.gameName, "Pico Racers");
    assert.equal(record.romName, "Pico Racers.hex");
    assert.equal(record.size, 35052);
    assert.equal(record.region, "Worldwide");
    assert.equal(record.source, "NoIntros");
  });

  it("drops a signature with no hash at all, because it identifies nothing", () => {
    const records = signaturesIn(game("Nameless", [{ name: "x.hex", crc: "", sha1: "" }]));
    assert.equal(records.length, 0);
  });

  it("rejects a malformed hash rather than storing half of one", () => {
    const [record] = signaturesIn(game("Short", [{ name: "x.hex", sha1: "abc" }]));
    assert.equal(record?.sha1, "");
  });

  it("survives a document that is not a game", () => {
    assert.deepEqual(signaturesIn(null), []);
    assert.deepEqual(signaturesIn({ Name: "no attributes" }), []);
  });
});

describe("choosing a signature source", () => {
  it("prefers No-Intro, then Redump, then the rest", () => {
    const mixed = [
      sig("a", { name: "a.bin", source: "NoIntros" }),
      sig("b", { name: "b.bin", source: "Redump" }),
      sig("c", { name: "c.bin", source: "TOSEC" }),
    ];
    assert.equal(bestSource(mixed), "NoIntros");
    assert.equal(bestSource(mixed.slice(1)), "Redump");
    assert.equal(bestSource(mixed.slice(2)), "TOSEC");
  });

  it("prefers Redump on a disc platform, where every copy to fetch is Redump's dump", () => {
    // Soulcalibur - Broken Destiny (USA), one size, two checksums (Hasheous, 2026-11-25): the
    // r-roms copy is Redump's, and was refused against No-Intro's.
    const umd = [
      sig("Soulcalibur - Broken Destiny", { name: "Soulcalibur - Broken Destiny (USA) (En,Ja,Fr,De,Es,It,Ru).iso", sha1: "dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a", source: "NoIntros" }),
      sig("Soulcalibur - Broken Destiny", { name: "Soulcalibur - Broken Destiny (USA) (En,Ja,Fr,De,Es,It,Ru).iso", sha1: "77273152a9b3b63e9255e478c796b852b1b0a5f7", source: "Redump" }),
    ];
    assert.equal(bestSource(umd, true), "Redump");
    assert.equal(bestSource(umd), "NoIntros", "a cartridge platform keeps No-Intro first");
    assert.equal(bestSource(umd.slice(0, 1), true), "NoIntros", "a disc only No-Intro lists is kept");
  });

  it("takes Redump alone when that is all a dump has, as with discs", () => {
    assert.equal(bestSource([sig("a", { name: "a.iso", source: "Redump" })]), "Redump");
  });

  it("counts what is present, most frequent first", () => {
    const counts = sourcesIn([
      sig("a", { name: "a.bin", source: "Redump" }),
      sig("b", { name: "b.bin", source: "NoIntros" }),
      sig("c", { name: "c.bin", source: "NoIntros" }),
    ]);
    assert.deepEqual([...counts], [["NoIntros", 2], ["Redump", 1]]);
  });

  it("refuses a dump with no trusted source instead of inventing one", () => {
    assert.equal(bestSource([sig("a", { name: "a.bin", source: "SomebodyElse" })]), null);
    assert.throws(
      () => dumpRecords([sig("a", { name: "a.bin", source: "SomebodyElse" })]),
      HasheousError,
    );
  });
});

describe("a floppy's raw flux", () => {
  it("is not read as games, a track each", () => {
    const track = (name: string) => ({ Name: name, Size: 10, Sha1: "a".repeat(40), SignatureSource: "NoIntros" });
    const records = signaturesIn({ Name: "Example", Attributes: [{ Value: [track("disk1\\example_disk1_00.0.raw"), track("disk1\\example_disk1_83.1.raw"), track("Example (Disk 1) (Sweden).raw")] }] });
    assert.deepEqual(records.map((record) => record.romName), ["Example (Disk 1) (Sweden).raw"]);
  });
});

describe("one record per file", () => {
  it("collapses the same bytes under two names, which is one file not two parts", () => {
    const records = [
      sig("Tetris", { name: "Tetris (USA).gb", sha1: "a".repeat(40) }),
      sig("Tetris", { name: "tetris.gb", sha1: "a".repeat(40) }),
    ];
    assert.equal(dedupe(records).length, 1);
  });

  it("names it by the fullest name, whatever order the dump lists them in", () => {
    const names = ["Example (1994-12-21).32x", "Example.32x", "Example (Japan, USA) (En) (Beta 1).32x"].map((name) => sig("Example", { name, sha1: "a".repeat(40) }));
    for (const order of [names, [...names].reverse()]) assert.deepEqual(dedupe(order).map((record) => record.romName), ["Example (Japan, USA) (En) (Beta 1).32x"]);
    const regions = [{ ...sig("Example", { name: "Example.ipf", sha1: "b".repeat(40) }), region: "" }, { ...sig("Example", { name: "Example.ipf", sha1: "b".repeat(40) }), region: "Europe" }];
    for (const order of [regions, [...regions].reverse()]) assert.deepEqual(dedupe(order).map((record) => record.region), ["Europe"]);
    // The country is in one listing, the full name in the other.
    const split = [{ ...sig("Example", { name: "Example.iso", sha1: "c".repeat(40) }), region: "United States" }, { ...sig("Example", { name: "Example (USA, Korea).iso", sha1: "c".repeat(40) }), region: "" }];
    for (const order of [split, [...split].reverse()]) assert.deepEqual(dedupe(order).map((record) => [record.romName, record.region]), [["Example (USA, Korea).iso", "United States"]]);
    assert.equal(dedupe([{ ...sig("Example", { name: "Example (Korea).iso", sha1: "d".repeat(40) }), region: "", source: "Redump" }])[0]!.region, "Korea");
  });

  it("keeps two files apart when only the name tells them apart", () => {
    const records = [
      sig("Tetris", { name: "tetris-eu.gb", crc: "11111111" }),
      sig("Tetris", { name: "tetris-us.gb", crc: "11111111" }),
    ];
    assert.equal(dedupe(records).length, 2);
  });
});

describe("names that identify one record", () => {
  it("adds the region the dump knows and the title does not", () => {
    const named = disambiguate([
      sig("Tetris", { name: "Tetris (No region).gb", sha1: "a".repeat(40), country: { US: "United States" } }),
    ]);
    assert.equal(named[0]?.name, "Tetris (USA)");
  });

  it("leaves a title that already names its region alone", () => {
    const named = disambiguate([
      sig("Tetris (Japan)", { name: "t.gb", sha1: "a".repeat(40), country: { JP: "Japan" } }),
    ]);
    assert.equal(named[0]?.name, "Tetris (Japan)");
  });

  it("leaves a disc on its own, because a disc is not a regional variant", () => {
    const named = disambiguate([
      sig("Beta (Disc 2)", { name: "b.bin", sha1: "b".repeat(40), country: { EU: "Europe" } }),
    ]);
    assert.equal(named[0]?.name, "Beta (Disc 2)");
  });

  it("keeps the status of two dumps of one prototype", () => {
    const { records } = convertDump(["1", "2"].map((n) => sig("Example", { name: "Example (USA) (Proto) (1996-01-30).bin", sha1: n.repeat(40), source: "Redump", country: { US: "United States" } })), { disc: true });
    assert.deepEqual(records.map((record) => record.gameName), ["1", "2"].map((n) => `Example (USA) (Proto) (1996-01-30) [${n.repeat(8)}]`));
  });

  it("gives colliding alternates a hash tail rather than merging them into a set", () => {
    // The defect this prevents: two versions under one name become one item with two
    // parts, which the resolver refuses to play. Same file name, so a tail is the only
    // thing that tells them apart.
    const named = disambiguate([
      sig("Tetris", { name: "Tetris.gb", sha1: "a".repeat(40) }),
      sig("Tetris", { name: "Tetris.gb", sha1: "b".repeat(40) }),
    ]);
    assert.notEqual(named[0]?.name, named[1]?.name);
    assert.equal(named[0]?.name, `Tetris [${"a".repeat(8)}]`);
  });

  it("leaves a set's pieces under one name when their files do not read as versions", () => {
    // Arduboy FX titles ship the program with its data file, filed under one game.
    const named = disambiguate([
      sig("ArduGolf", { name: "ArduGolf.hex", sha1: "a".repeat(40) }),
      sig("ArduGolf", { name: "fxdata.bin", sha1: "b".repeat(40) }),
    ]);
    assert.deepEqual(named.map((entry) => entry.name), ["ArduGolf", "ArduGolf"]);
  });

  it("leaves discs filed under one game together, because they are pieces", () => {
    const named = disambiguate([
      sig("Resident Evil - Code Veronica X", { name: "Resident Evil - Code Veronica X (Disc 1).rvz", sha1: "a".repeat(40) }),
      sig("Resident Evil - Code Veronica X", { name: "Resident Evil - Code Veronica X (Disc 2).rvz", sha1: "b".repeat(40) }),
    ]);
    assert.equal(named[0]?.name, named[1]?.name);
  });

  describe("a game of several releases", () => {
    const names = (records: RomSignature[], options = {}): string[][] => {
      const games = new Map<string, string[]>();
      for (const { name, record } of disambiguate(records, options)) games.set(name, [...(games.get(name) ?? []), record.romName]);
      return [...games].map(([name, roms]) => [name, ...roms]);
    };

    it("splits a disc game's regions Hasheous files under a name none carries", () => {
      // Xbox's `Gunvalkyrie` (catalogue-30): three regions' whole images, listed as one 23 GB set.
      const gunvalkyrie = [
        sig("Gunvalkyrie", { name: "Gun Valkyrie (Europe) (En,Fr,De,Es,It).iso", sha1: "a".repeat(40), source: "Redump" }),
        sig("Gunvalkyrie", { name: "Gun Valkyrie (Japan) (En,Ja).iso", sha1: "b".repeat(40), source: "Redump" }),
        sig("Gunvalkyrie", { name: "Gun Valkyrie (USA) (En,Ja).iso", sha1: "c".repeat(40), source: "Redump" }),
      ];
      assert.deepEqual(names(gunvalkyrie, { disc: true }).map(([name]) => name), [
        "Gun Valkyrie (Europe) (En,Fr,De,Es,It)",
        "Gun Valkyrie (Japan) (En,Ja)",
        "Gun Valkyrie (USA) (En,Ja)",
      ]);
      assert.ok(disambiguate(gunvalkyrie, { disc: true }).every((entry) => entry.split), "marked, for the dump to keep apart");
    });

    it("reads a game filed under a numbered name as the title after the number", () => {
      // 3DS's `x040 - Legend of Zelda, The - Majora's Mask 3D`: the release and its Rev 1, each in two
      // dumps, were one game of two 1 GiB files, the number keeping them from reading as alternates
      // of the game's title. Named as the same game filed under its title names them.
      const game = "Legend of Zelda, The - Majora's Mask 3D";
      const usa = { US: "United States" };
      const files = (owner: string): RomSignature[] => [
        sig(owner, { name: `${game} (USA) (En,Fr,Es) (Rev 1).3ds`, sha1: "1".repeat(40), country: usa }),
        sig(owner, { name: `${game} (USA) (En,Fr,Es).3ds`, sha1: "2".repeat(40), country: usa }),
        sig(owner, { name: `${game} (USA) (En,Fr,Es) (Rev 1).3ds`, sha1: "3".repeat(40), country: usa }),
        sig(owner, { name: `${game} (USA) (En,Fr,Es).3ds`, sha1: "4".repeat(40), country: usa }),
      ];
      const numbered = names(files(`x040 - ${game}`));
      assert.deepEqual(numbered, names(files(game)));
      assert.equal(numbered.length, 4, "each dump of each release a game of one file");
      // Its demos, converted apart (`convertKinds`): one file named with the number is one title, and
      // two dumps of one file, one with a region and one without, are two games, not one of both.
      const demo = `${game} (Europe) (En,Fr,De,Es,It) (Demo) (Kiosk).3ds`;
      const numberedDemo = [sig(`x040 - ${game}`, { name: `x040 - ${game} (USA) (Demo) (Kiosk).3ds`, sha1: "7".repeat(40), country: usa })];
      assert.ok(names(numberedDemo).every((entry) => entry.length === 2));
      const demos = names([
        sig(`x040 - ${game}`, { name: demo, sha1: "5".repeat(40), country: { EU: "Europe" } }),
        sig(`x040 - ${game}`, { name: `${game} (USA) (Demo) (Kiosk).3ds`, sha1: "6".repeat(40), country: usa }),
        sig(`x040 - ${game}`, { name: demo, sha1: "7".repeat(40), country: { EU: "Europe" } }),
        sig(`x040 - ${game}`, { name: `${game} (USA) (Demo) (Kiosk).3ds`, sha1: "8".repeat(40) }),
      ]);
      assert.equal(demos.length, 4);
      assert.ok(demos.every((entry) => entry.length === 2), "one file a game");
    });

    it("keeps each release's pieces together", () => {
      // Amiga's `Fatman - The Caped Consumer`: the AGA and ECS releases, three disks each.
      const fatman = ["AGA", "ECS"].flatMap((chipset) =>
        [1, 2, 3].map((disk) => sig("Fatman", { name: `Fatman - The Caped Consumer (Europe) (${chipset}) (Disk ${disk}).ipf`, sha1: `${chipset}${disk}`.padEnd(40, "0"), source: "TOSEC" })),
      );
      assert.deepEqual(names(fatman).map((game) => game.length - 1), [3, 3]);
      assert.deepEqual(names(fatman).map(([name]) => name), ["Fatman - The Caped Consumer (Europe) (AGA)", "Fatman - The Caped Consumer (Europe) (ECS)"]);
      // TOSEC labels a disk after its number; the labels go with the number.
      const simant = [
        sig("SimAnt", { name: "SimAnt v1.0 (1992-01-15)(Ocean)(ES)(Disk 1 of 3)(Install)[h SKN].adf", sha1: "1".repeat(40), source: "TOSEC" }),
        sig("SimAnt", { name: "SimAnt v1.0 (1992-01-15)(Ocean)(ES)(Disk 2 of 3)(High-Res Data)[h SKN].adf", sha1: "2".repeat(40), source: "TOSEC" }),
        sig("SimAnt", { name: "SimAnt v1.0 (1992-01-15)(Ocean)(ES)(Disk 3 of 3)(Low-Res Data)[h SKN].adf", sha1: "3".repeat(40), source: "TOSEC" }),
      ];
      assert.equal(names(simant).length, 1, "one release of three disks");
      // TOSEC flags one disk alone: a release not whole by its count stays with the rest.
      const asterix = [
        sig("Asterix", { name: "Asterix chez Rahazade (1987)(Infogrames)(FR)(Disk 1 of 2)[don't work with TOS 1.06 or later].stx", sha1: "1".repeat(40), source: "TOSEC" }),
        sig("Asterix", { name: "Asterix chez Rahazade (1987)(Infogrames)(FR)(Disk 2 of 2).stx", sha1: "2".repeat(40), source: "TOSEC" }),
      ];
      assert.equal(names(asterix).length, 1);
      const dgeneration = [
        sig("D-Generation", { name: "D-Generation (1991)(Mindscape)(Disk 1 of 2)[cr Elite].st", sha1: "1".repeat(40), source: "TOSEC" }),
        sig("D-Generation", { name: "D-Generation (1991)(Mindscape)(Disk 2 of 2)[cr Elite].st", sha1: "2".repeat(40), source: "TOSEC" }),
        sig("D-Generation", { name: "D-Generation (1991)(Mindscape)(Disk 1 of 2)[cr Elite][a].st", sha1: "3".repeat(40), source: "TOSEC" }),
      ];
      assert.deepEqual(names(dgeneration).map((game) => game.length - 1), [2, 1], "the whole crack split out, the lone disk left");
      assert.equal(releaseStem("Game (1990)(Pub)(Disk 1 of 2)(Data)[cr X]"), "Game (1990)(Pub)[cr X]");
      assert.equal(releaseStem("Game (USA) (Disc 2) (Rev 1)"), "Game (USA) (Rev 1)");
    });

    it("splits a program's cracks, and keeps one form of each", () => {
      const twin = [
        sig("Twin Terrors", { name: "Twin Terrors (1995)(CP Verlag)[cr ONS].d64", sha1: "1".repeat(40), source: "TOSEC" }),
        sig("Twin Terrors", { name: "Twin Terrors (1995)(CP Verlag)[cr ONS].t64", sha1: "2".repeat(40), source: "TOSEC" }),
        sig("Twin Terrors", { name: "Twin Terrors (1995)(CP Verlag)[cr GP].prg", sha1: "3".repeat(40), source: "TOSEC" }),
      ];
      assert.deepEqual(names(twin, { forms: ["d64", "t64", "prg"] }), [
        ["Twin Terrors (1995)(CP Verlag)[cr ONS]", "Twin Terrors (1995)(CP Verlag)[cr ONS].d64"],
        ["Twin Terrors (1995)(CP Verlag)[cr GP]", "Twin Terrors (1995)(CP Verlag)[cr GP].prg"],
      ]);
      // A form the platform does not rank (a `.p00`, a zipcode's `1!` to `4!` pieces) goes beside one it does.
      const chips = [
        sig("Chip's Challenge", { name: "1!Chip's Challenge (1990)(Epyx)[cr NEI].z64", sha1: "1".repeat(40), source: "TOSEC" }),
        sig("Chip's Challenge", { name: "2!Chip's Challenge (1990)(Epyx)[cr NEI].z64", sha1: "2".repeat(40), source: "TOSEC" }),
        sig("Chip's Challenge", { name: "Chip's Challenge (1990)(Epyx)[cr NEI].d64", sha1: "3".repeat(40), source: "TOSEC" }),
        sig("Chip's Challenge", { name: "1!Chip's Challenge (1990)(Epyx)[cr L+T].z64", sha1: "4".repeat(40), source: "TOSEC" }),
        sig("Chip's Challenge", { name: "2!Chip's Challenge (1990)(Epyx)[cr L+T].z64", sha1: "5".repeat(40), source: "TOSEC" }),
      ];
      assert.deepEqual(names(chips, { forms: ["d64", "t64", "prg"] }), [
        ["Chip's Challenge (1990)(Epyx)[cr NEI]", "Chip's Challenge (1990)(Epyx)[cr NEI].d64"],
        ["Chip's Challenge (1990)(Epyx)[cr L+T]", "1!Chip's Challenge (1990)(Epyx)[cr L+T].z64", "2!Chip's Challenge (1990)(Epyx)[cr L+T].z64"],
      ]);
      // A disc's `.bin` and `.cue` are one disc, not two forms.
      const disc = [
        sig("Game", { name: "Game (USA).bin", sha1: "1".repeat(40), source: "Redump" }),
        sig("Game", { name: "Game (USA).cue", sha1: "2".repeat(40), source: "Redump" }),
      ];
      assert.equal(disambiguate(disc, { disc: true, forms: ["cue", "bin"] }).length, 2);
    });

    it("leaves a floppy's unmarked pieces as one game", () => {
      // PC-98's `Mercury II`: a system disk and two data disks, named by the publisher's own scheme.
      const mercury = ["mrcry2sy", "mrcry2da", "mrcry2de"].map((stem, at) => sig("Mercury II", { name: `${stem}.d88`, sha1: String(at + 1).repeat(40), source: "TOSEC" }));
      assert.equal(names(mercury).length, 1);
      assert.equal(names(mercury, { disc: true }).length, 1, "nor on a disc platform, the names being no release's");
    });

    it("splits a disc platform's unrelated discs, each named in full", () => {
      // PlayStation's `Galaxy Fight - Universal Warriors (Japan)` held three other games' discs.
      const titles = [
        sig("Arcade Pack", { name: "Alpha (USA).iso", sha1: "a".repeat(40), source: "Redump" }),
        sig("Arcade Pack", { name: "Beta (USA).iso", sha1: "b".repeat(40), source: "Redump" }),
      ];
      assert.equal(names(titles, { disc: true }).length, 2);
      assert.equal(names(titles).length, 1, "elsewhere two titles stay as they were");
      const discs = [
        sig("Shenmue II", { name: "Shenmue II (Europe) (Disc 1).cdi", sha1: "a".repeat(40), source: "Redump" }),
        sig("Shenmue II", { name: "Shenmue II (Europe) (Disc 2).cdi", sha1: "b".repeat(40), source: "Redump" }),
      ];
      assert.equal(names(discs, { disc: true }).length, 1, "a game's discs stay together");
      // Sega CD's `Sega Classics Arcade Collection` game holds the console's BIOS files, each `Mega-CD.md`.
      const bios = [
        sig("Arcade Collection", { name: "Mega-CD.md", sha1: "a".repeat(40), source: "Redump" }),
        sig("Arcade Collection", { name: "Mega-CD.md", sha1: "b".repeat(40), source: "Redump" }),
      ];
      assert.deepEqual(disambiguate(bios, { disc: true }).map((entry) => entry.split), [undefined, undefined]);
    });

    it("names a prototype by its file, not the release it is filed as", () => {
      // Saturn: Hasheous files `Bedlam (USA) (Proto) (1997-08-11)` as `Bedlam (USA)`, the retail disc's name.
      const bedlam = [
        sig("Bedlam (USA)", { name: "Bedlam (USA) (Proto) (1997-08-11) (Track 1).bin", sha1: "1".repeat(40), source: "Redump" }),
        sig("Bedlam (USA)", { name: "Bedlam (USA) (Proto) (1997-08-11).cue", sha1: "2".repeat(40), source: "Redump" }),
      ];
      assert.deepEqual(names(bedlam, { disc: true }).map(([name]) => name), ["Bedlam (USA) (Proto) (1997-08-11)"]);
      const one = [sig("Bedlam (USA)", { name: "Bedlam (USA) (Proto).iso", sha1: "1".repeat(40), source: "Redump" })];
      assert.deepEqual(names(one, { disc: true }).map(([name]) => name), ["Bedlam (USA) (Proto)"]);
      const named = [sig("Sonic Demo", { name: "Sonic Demo (Japan) (Demo).iso", sha1: "1".repeat(40), source: "Redump" })];
      assert.deepEqual(names(named, { disc: true }).map(([name]) => name), ["Sonic Demo"], "a name that says so already");
    });

    it("lists a file two games name alike once, not as a game of it twice", () => {
      // 3DS: Majora's Mask 3D's two dumps of its European kiosk demo, filed under the game and again
      // under `x040 - ` the game, came out of both as `… (Europe) (En,Fr,De,Es,It) (Demo) (Kiosk) [hash]`: one game of one file twice.
      const game = "Legend of Zelda, The - Majora's Mask 3D";
      const demo = `${game} (Europe) (En,Fr,De,Es,It) (Demo) (Kiosk).3ds`;
      const files = (owner: string): RomSignature[] => [
        sig(owner, { name: demo, sha1: "1".repeat(40), country: { EU: "Europe" } }),
        sig(owner, { name: demo, sha1: "2".repeat(40), country: { EU: "Europe" } }),
      ];
      const { records } = convertDump([...files(game), ...files(`x040 - ${game}`)]);
      assert.deepEqual(
        records.map((record) => `${record.gameName} ${record.sha1.slice(0, 1)}`),
        [`${game} (Europe) (En,Fr,De,Es,It) (Demo) (Kiosk) [11111111] 1`, `${game} (Europe) (En,Fr,De,Es,It) (Demo) (Kiosk) [22222222] 2`],
      );
    });

    it("keeps a split release out of another game's of the same name", () => {
      // PSP: Redump's `Cube (Europe) (En,Fr,De,Es,It).iso` filed as `Cube (Europe)`, and another dump
      // named `Cube (Europe).iso` beside `Cube (Europe) (Rev 1).iso` in a game of its own.
      const { records } = convertDump(
        [
          sig("Cube (Europe)", { name: "Cube (Europe) (En,Fr,De,Es,It).iso", sha1: "1".repeat(40), source: "Redump" }),
          sig("Cube - 3d Puzzle Mayhem", { name: "Cube (Europe).iso", sha1: "2".repeat(40), source: "Redump" }),
          sig("Cube - 3d Puzzle Mayhem", { name: "Cube (Europe) (Rev 1).iso", sha1: "3".repeat(40), source: "Redump" }),
        ],
        { disc: true },
      );
      const games = new Map<string, string[]>();
      for (const record of records) games.set(record.gameName, [...(games.get(record.gameName) ?? []), record.romName]);
      assert.deepEqual([...games.values()].map((roms) => roms.length), [1, 1, 1], JSON.stringify([...games]));
      assert.ok(games.has(`Cube (Europe) [${"2".repeat(8)}]`), "the split dump takes its hash tail");
      assert.ok(games.has("Cube (Europe)"), "the game that is its own name keeps it");
    });
  });

  it("maps the region names a DAT would use", () => {
    assert.equal(regionToken("Worldwide"), "World");
    assert.equal(regionToken("United States"), "USA");
    assert.equal(regionToken("United Kingdom"), "UK");
    assert.equal(regionToken("Europe"), "Europe");
    assert.equal(regionToken(""), "");
  });
});

describe("a whole dump", () => {
  const records = [
    sig("Alpha", { name: "alpha.bin", sha1: "1".repeat(40), crc: "11111111", country: { US: "United States" } }),
    sig("Alpha", { name: "alpha-eu.bin", sha1: "2".repeat(40), crc: "22222222", country: { EU: "Europe" } }),
    // Same title, same region: the alternating-dump case that needs a tail.
    sig("Beta", { name: "beta-a.bin", sha1: "3".repeat(40) }),
    sig("Beta", { name: "beta-b.bin", sha1: "4".repeat(40) }),
    // Redump evidence for the same platform, which must not be mixed in.
    sig("Gamma", { name: "gamma.iso", sha1: "5".repeat(40), source: "Redump" }),
  ];

  it("keeps a game that only one source carries", () => {
    const dat = dumpRecords(records);
    // **Not 4.** Choosing one source for the whole dump used to drop `Gamma`, which is the only
    // record for its game and carries Redump evidence. Discarding a whole game to keep one source
    // is the failure mode that emptied a real platform (the Commodore PET case below), so the
    // source is now chosen per game and this record survives. Within a game, one source still wins.
    assert.equal(dat.length, 5);
    assert.equal(dat.some((record) => record.gameName === "Gamma"), true);
  });

  it("carries the digests through unchanged, so a lookup can hit them", () => {
    const dat = dumpRecords(records);
    const alpha = dat.find((record) => record.romName === "alpha.bin");
    assert.equal(alpha?.sha1, "1".repeat(40));
    assert.equal(alpha?.crc32, "11111111");
    assert.equal(alpha?.size, 1024);
  });

  it("says what a dump has when the asked-for source is absent", () => {
    assert.throws(() => dumpRecords(records, { source: "TOSEC" }), /asks for TOSEC records but this dump has none; available: NoIntros, Redump/);
  });

  it("does not let one record carrying a pile discard every other game", () => {
    // **Measured on the real Commodore PET dump, and it emptied the platform.** One member
    // (`Cross Chase`) carries 2,561 signatures for other systems tagged `NoIntros`; the other 244
    // members carry 390 `TOSEC` signatures forming 239 games. Choosing the source for the whole
    // dump picked `NoIntros` on the strength of that pile and threw the 239 games away: 1,261
    // records, 1 game, every real PET title gone.
    const petLike = [
      sig("Pile", { name: "a.vag", sha1: "a".repeat(40), source: "NoIntros" }),
      sig("Pile", { name: "b.vag", sha1: "b".repeat(40), source: "NoIntros" }),
      sig("Real One", { name: "one.d64", sha1: "1".repeat(40), source: "TOSEC" }),
      sig("Real Two", { name: "two.d64", sha1: "2".repeat(40), source: "TOSEC" }),
    ];
    const dat = dumpRecords(petLike);
    // Every record survives, including both pile records: the point is that the other two games
    // are no longer discarded. (The pile's own two records disambiguate to `Pile [aaa…]` and
    // `Pile [bbb…]`, which `groupGames` then folds back into one game because it strips brackets.)
    assert.equal(dat.length, 4);
    const roms = dat.map((record) => record.romName).sort();
    assert.deepEqual(roms, ["a.vag", "b.vag", "one.d64", "two.d64"]);
  });

  it("still keeps one source per game when both sources carry it", () => {
    // The reason the filtering exists at all: two identities for one title would put two digests
    // for the same file into one index.
    const both = [
      sig("Tetris", { name: "a.gb", sha1: "a".repeat(40), source: "TOSEC" }),
      sig("Tetris", { name: "b.gb", sha1: "b".repeat(40), source: "NoIntros" }),
    ];
    const dat = dumpRecords(both);
    assert.equal(dat.length, 1);
    assert.equal(dat[0]?.romName, "b.gb");
  });
});

// A dump never names two pieces of one game the same: discs carry `(Disc N)` and are separate
// games in the dump. So a same-named collision is an alternate dump, and it must reach the
// catalogue as its own item. Measured on six live dumps (Arduboy, Commodore PET, 64DD, GameCube,
// Supervision): every multi-part game the pipeline produced — 355 of 2,490 — was alternates
// merged back together, and every one was refused at play time as a multi-part set.
describe("from a dump to games", () => {
  it("keeps alternate dumps with the same file name as separate one-file games", () => {
    const games = groupGames(
      dumpRecords([
        sig("ArduSaver", { name: "ArduSaver.hex", size: 37597, sha1: "a".repeat(40), country: { World: "Worldwide" } }),
        sig("ArduSaver", { name: "ArduSaver.hex", size: 36760, sha1: "b".repeat(40), country: { World: "Worldwide" } }),
      ]),
    );
    assert.equal(games.length, 2);
    assert.deepEqual(games.map((game) => game.parts.length), [1, 1]);
    // The hash tail is for keeping them apart, not for reading.
    assert.deepEqual(games.map((game) => game.title), ["ArduSaver (World)", "ArduSaver (World)"]);
  });

  it("names an alternate after its own file when that says what it is", () => {
    const games = groupGames(
      dumpRecords([
        sig("Spider-Man (Europe)", { name: "Spider-Man (Europe).iso", size: 1459978240, sha1: "a".repeat(40) }),
        sig("Spider-Man (Europe)", { name: "Spider-Man (Europe) (Rev 1).iso", size: 1459978240, sha1: "b".repeat(40) }),
      ]),
    );
    assert.deepEqual(games.map((game) => game.title).sort(), ["Spider-Man (Europe)", "Spider-Man (Europe) (Rev 1)"]);
    assert.deepEqual(games.map((game) => game.parts.length), [1, 1]);
  });

  it("adds the region to a file-derived name, as it would to the game's", () => {
    const games = groupGames(
      dumpRecords([
        sig("Pico Racers", { name: "Pico Racers.hex", sha1: "a".repeat(40), country: { World: "Worldwide" } }),
        sig("Pico Racers", { name: "Pico Racers (No QR Code).hex", sha1: "b".repeat(40), country: { World: "Worldwide" } }),
      ]),
    );
    assert.deepEqual(games.map((game) => game.title).sort(), ["Pico Racers (No QR Code) (World)", "Pico Racers (World)"]);
  });

  it("still joins the discs of one game, which the dump names differently", () => {
    const games = groupGames(
      dumpRecords([
        sig("Beta (Europe) (Disc 1)", { name: "Beta (Europe) (Disc 1).iso", sha1: "a".repeat(40) }),
        sig("Beta (Europe) (Disc 2)", { name: "Beta (Europe) (Disc 2).iso", sha1: "b".repeat(40) }),
      ]),
    );
    assert.equal(games.length, 1);
    assert.equal(games[0]?.parts.length, 2);
  });
});

describe("a disc game's CHD record", () => {
  // The Captain Quazar (USA) record, as the 3DO dump carries it: Redump's `.bin` and `.cue`, which are
  // the files archive.org serves, and MAMERedump's `.chd` with MAME's hash of the CHD's contents.
  const quazar = game("Captain Quazar", [
    { name: "Captain Quazar (USA).bin", size: 776870304, crc: "6d632812", sha1: "9c2a3c94a205fa0e24c1a5446bac0e7048ff7aff", source: "Redump" },
    { name: "Captain Quazar (USA).chd", size: 0, crc: "", sha1: "89614a3d92d839e50d2f49586a500a7e87550870", source: "MAMERedump" },
    { name: "Captain Quazar (USA).cue", size: 109, crc: "32bbf8c2", sha1: "164aab8e370b814494f9ad7f3232b88130830500", source: "Redump" },
  ]);

  it("is not a signature, because no file has that hash", () => {
    const sources = signaturesIn(quazar).map((record) => `${record.source}:${record.romName}`);
    assert.deepEqual(sources, ["Redump:Captain Quazar (USA).bin", "Redump:Captain Quazar (USA).cue"]);
  });

  it("leaves a game with nothing else out, rather than giving it a hash nothing matches", () => {
    const only = game("Only A CHD", [{ name: "Only A CHD (Japan).chd", size: 0, crc: "", sha1: "a".repeat(40), source: "MAMERedump" }]);
    assert.deepEqual(signaturesIn(only), []);
  });
});

describe("a disc dump's files", () => {
  it("keeps a .bin and its .cue together as one game", () => {
    // Counting files made every disc two versions of itself, and each file became a game.
    const games = groupGames(
      dumpRecords([
        sig("Quazar", { name: "Quazar (USA).bin", size: 776870304, sha1: "a".repeat(40), source: "Redump", country: { us: "United States" } }),
        sig("Quazar", { name: "Quazar (USA).cue", size: 109, sha1: "b".repeat(40), source: "Redump", country: { us: "United States" } }),
        sig("Quazar", { name: "Quazar (Europe).bin", size: 776867952, sha1: "c".repeat(40), source: "Redump", country: { eu: "Europe" } }),
        sig("Quazar", { name: "Quazar (Europe).cue", size: 112, sha1: "d".repeat(40), source: "Redump", country: { eu: "Europe" } }),
      ]),
    );
    assert.deepEqual(
      games.map((game) => [game.title, game.parts.map((part) => part.rom)]).sort(),
      [
        ["Quazar (Europe)", ["Quazar (Europe).bin", "Quazar (Europe).cue"]],
        ["Quazar (USA)", ["Quazar (USA).bin", "Quazar (USA).cue"]],
      ],
    );
  });

  it("keeps the releases of a multi-track disc apart, each with its own sheet and tracks", () => {
    // Measured live, 2026-11-28: a PlayStation title was one game of 81 files, the
    // retail disc with a trade demo's and a beta's tracks. A track marker made every file "a piece",
    // so the releases were never told apart; the set was too large to serve, its preparation failed
    // on the first demo track, and it held the one download slot while other games waited.
    const us = { us: "United States" };
    const games = groupGames(
      dumpRecords([
        sig("Dead or Alive", { name: "Dead or Alive (USA) (Track 1).bin", size: 500, sha1: "a".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA) (Track 2).bin", size: 400, sha1: "b".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA).cue", size: 90, sha1: "c".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA) (En,Ja) (Trade Demo) (Track 01).bin", size: 300, sha1: "d".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA) (En,Ja) (Trade Demo) (Track 02).bin", size: 200, sha1: "e".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA) (En,Ja) (Trade Demo).cue", size: 91, sha1: "f".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA) (Beta) (1998-02-20) (Track 1).bin", size: 100, sha1: "1".repeat(40), source: "Redump", country: us }),
        sig("Dead or Alive", { name: "Dead or Alive (USA) (Beta) (1998-02-20).cue", size: 92, sha1: "2".repeat(40), source: "Redump", country: us }),
      ]),
    );
    assert.deepEqual(
      games.map((game) => `${game.title}: ${game.parts.length}`).sort(),
      ["Dead or Alive (USA) (Beta) (1998-02-20): 2", "Dead or Alive (USA) (En,Ja) (Trade Demo): 3", "Dead or Alive (USA): 3"],
    );
  });

  it("still keeps the discs of one game together when each disc has tracks", () => {
    const games = groupGames(
      dumpRecords([
        sig("Saga", { name: "Saga (USA) (Disc 1) (Track 1).bin", size: 500, sha1: "a".repeat(40), source: "Redump" }),
        sig("Saga", { name: "Saga (USA) (Disc 1) (Track 2).bin", size: 400, sha1: "b".repeat(40), source: "Redump" }),
        sig("Saga", { name: "Saga (USA) (Disc 1).cue", size: 90, sha1: "c".repeat(40), source: "Redump" }),
        sig("Saga", { name: "Saga (USA) (Disc 2) (Track 1).bin", size: 300, sha1: "d".repeat(40), source: "Redump" }),
        sig("Saga", { name: "Saga (USA) (Disc 2).cue", size: 91, sha1: "e".repeat(40), source: "Redump" }),
      ]),
    );
    assert.deepEqual(games.map((game) => game.parts.length), [5]);
  });

  it("keeps a Redump record that a ScreenScraper copy of the same file came before", () => {
    // Measured on the 3DO dump: duplicates were removed across sources first, so ScreenScraper's
    // copy won, the Redump filter then dropped it, and Captain Quazar (USA)'s disc vanished.
    const records = dumpRecords([
      sig("Quazar", { name: "Quazar (USA).bin", size: 776870304, sha1: "a".repeat(40), source: "ScreenScraper" }),
      sig("Quazar", { name: "Quazar (USA).bin", size: 776870304, sha1: "a".repeat(40), source: "Redump" }),
    ]);
    assert.deepEqual(records.map((record) => record.sha1), ["a".repeat(40)]);
  });

  it("keeps one disc with two cue sheets as one game, not a game per sheet", () => {
    // Redump lists some discs with two `.cue` files of one name; the second made a cue-only game.
    const games = groupGames(
      dumpRecords([
        sig("Tesoro", { name: "Tesoro (Italy).bin", size: 600000000, sha1: "a".repeat(40), source: "Redump", country: { it: "Italy" } }),
        sig("Tesoro", { name: "Tesoro (Italy).cue", size: 80, sha1: "b".repeat(40), source: "Redump", country: { it: "Italy" } }),
        sig("Tesoro", { name: "Tesoro (Italy).cue", size: 82, sha1: "c".repeat(40), source: "Redump", country: { it: "Italy" } }),
      ]),
    );
    assert.deepEqual(games.map((game) => game.parts.map((part) => part.rom)), [["Tesoro (Italy).bin", "Tesoro (Italy).cue"]]);
  });

  it("leaves out a game that is only a cue sheet, because it holds none of the disc", () => {
    const records = dumpRecords([
      sig("Sheet Only", { name: "Sheet Only (Japan)[b].cue", size: 90, sha1: "a".repeat(40), source: "TOSEC" }),
      sig("Real", { name: "Real (Japan).bin", size: 1000, sha1: "b".repeat(40), source: "TOSEC" }),
    ]);
    assert.deepEqual(records.map((record) => record.romName), ["Real (Japan).bin"]);
  });
});

describe("store downloads on a disc platform", () => {
  // Measured on the PlayStation dump: 962 games chose No-Intro, and every one was a PSN `.pkg`, most
  // with a `.rap`. 694 of them also carried Redump's `.bin` and `.cue`, which were discarded.
  const psn = [
    sig("Crash", { name: "Crash (USA) (PSN).pkg", size: 300000000, sha1: "a".repeat(40), source: "NoIntros" }),
    sig("Crash", { name: "Crash (USA) (PSN).rap", size: 16, sha1: "b".repeat(40), source: "NoIntros" }),
    sig("Crash", { name: "Crash (USA).bin", size: 600000000, sha1: "c".repeat(40), source: "Redump" }),
    sig("Crash", { name: "Crash (USA).cue", size: 80, sha1: "d".repeat(40), source: "Redump" }),
    sig("Store Only", { name: "Store Only (Europe).pkg", size: 1000, sha1: "e".repeat(40), source: "NoIntros" }),
    sig("Store Only", { name: "Store Only (Europe).rap", size: 16, sha1: "f".repeat(40), source: "NoIntros" }),
    sig("Homebrew", { name: "Homebrew.exe", size: 2048, sha1: "9".repeat(40), source: "TOSEC" }),
  ];

  it("gives a game with a disc its disc, not the package", () => {
    const games = groupGames(dumpRecords(psn, { disc: true }));
    const crash = games.find((game) => game.title.startsWith("Crash"));
    assert.deepEqual(crash?.parts.map((part) => part.rom), ["Crash (USA).bin", "Crash (USA).cue"]);
  });

  it("leaves out a game that is only a store download", () => {
    const records = dumpRecords(psn, { disc: true });
    assert.equal(records.some((record) => record.romName.startsWith("Store Only")), false);
    assert.equal(records.some((record) => isDigitalOnly({ ...psn[0]!, romName: record.romName })), false);
    assert.equal(records.some((record) => record.romName === "Homebrew.exe"), true, "other files are untouched");
  });

  it("keeps packages on a platform that is not disc-based", () => {
    // PS3, PSP and Vita dumps hold PSN packages as their games; the filter is for disc platforms.
    const records = dumpRecords(psn);
    assert.equal(records.some((record) => record.romName === "Store Only (Europe).pkg"), true);
    assert.equal(records.some((record) => record.romName === "Crash (USA).bin"), false, "No-Intro still wins per game");
  });

  it("knows the store formats", () => {
    for (const name of ["a.pkg", "a.RAP", "UCES01451\\x.tex.edat", "EBOOT.PBP"]) {
      assert.equal(isDigitalOnly({ ...psn[0]!, romName: name }), true, name);
    }
    for (const name of ["a.bin", "a.cue", "a.iso", "a.img", "a.chd"]) {
      assert.equal(isDigitalOnly({ ...psn[0]!, romName: name }), false, name);
    }
  });
});

describe("title downloads on a disc platform", () => {
  // Measured on the Wii U dump: No-Intro's NUS sets (numbered contents, `.h3` hash trees, `tmd.N`
  // and `cetk`) for every version, update and DLC of a title, ~94 records a game, outranking
  // Redump's disc image. 2,380 of 2,607 games were such a folder.
  const wiiu = [
    sig("Kirby", { name: "00000000", size: 32768, sha1: "1".repeat(40), source: "NoIntros" }),
    sig("Kirby", { name: "00000003.h3", size: 20, sha1: "2".repeat(40), source: "NoIntros" }),
    sig("Kirby", { name: "tmd.16", size: 2836, sha1: "3".repeat(40), source: "NoIntros" }),
    sig("Kirby", { name: "cetk.16", size: 2560, sha1: "4".repeat(40), source: "NoIntros" }),
    sig("Kirby", { name: "Kirby (Europe) (En,Fr,De).iso", size: 25025314816, sha1: "5".repeat(40), source: "Redump" }),
    sig("Tengami", { name: "00000001.app", size: 65536, sha1: "6".repeat(40), source: "NoIntros" }),
    sig("Tengami", { name: "title.tmd", size: 2836, sha1: "7".repeat(40), source: "NoIntros" }),
    sig("WiiWare", { name: "titleKey.bin", size: 16, sha1: "8".repeat(40), source: "NoIntros" }),
    sig("WiiWare", { name: "titlePass.txt", size: 8, sha1: "9".repeat(40), source: "NoIntros" }),
    sig("WiiWare", { name: "WiiWare (USA).wad", size: 4096, sha1: "a".repeat(40), source: "ScreenScraper" }),
  ];

  it("gives a game with a disc its disc, not its download", () => {
    const games = groupGames(dumpRecords(wiiu, { disc: true }));
    assert.deepEqual(games.map((game) => game.parts.map((part) => part.rom)), [["Kirby (Europe) (En,Fr,De).iso"]]);
  });

  it("leaves out a title that is only a download, and its keys", () => {
    const records = dumpRecords(wiiu, { disc: true });
    assert.equal(records.some((record) => isTitleContent({ ...wiiu[0]!, romName: record.romName })), false);
  });

  it("keeps a game filed under a disc game when the misfiled title is all it loses", () => {
    // Hasheous filed one Wii U title's 9,042 contents under PS3's Army of Two, beside Redump's discs.
    const records = dumpRecords(
      [
        sig("Army of Two", { name: "00000000", sha1: "1".repeat(40), source: "NoIntros" }),
        sig("Army of Two", { name: "Army of Two (USA).iso", sha1: "2".repeat(40), source: "Redump" }),
      ],
      { disc: true },
    );
    assert.deepEqual(records.map((record) => record.romName), ["Army of Two (USA).iso"]);
  });

  it("leaves them out on a cartridge platform too, where they are eShop folders no emulator runs", () => {
    // Measured 2026-11-24: 3,474 of the 3DS library's 5,502 published games were CDN folders.
    const threeDs = [
      sig("Inazuma Eleven Go - Galaxy", { name: "00000000", sha1: "1".repeat(40), source: "NoIntros" }),
      sig("Inazuma Eleven Go - Galaxy", { name: "tmd.0", sha1: "2".repeat(40), source: "NoIntros" }),
      sig("Code of Princess", { name: "Code of Princess (USA).3ds", sha1: "3".repeat(40), source: "NoIntros" }),
    ];
    assert.deepEqual(dumpRecords(threeDs).map((record) => record.romName), ["Code of Princess (USA).3ds"]);
  });

  it("knows the download files by name alone", () => {
    for (const name of ["00000000", "0000000A.app", "00000003.h3", "tmd", "tmd.0", "TMD.4", "cetk", "cetk.3904",
      "title.tmd", "title.tik", "title.cert", "titleKey.bin", "titlePass.txt", "0005000010101D00\\00000002.app"]) {
      assert.equal(isTitleContent({ ...wiiu[0]!, romName: name }), true, name);
    }
    for (const name of ["Game (USA).iso", "Game.wbfs", "Game.wux", "Game.wud", "code/Game.rpx", "000000000",
      "0000000g", "00000000.bin", "tmd.x", "title.bin", "boot.dol", "sa2_00.0.raw", "Game (USA).wad", "1999.iso"]) {
      assert.equal(isTitleContent({ ...wiiu[0]!, romName: name }), false, name);
    }
  });
});

describe("SpotPass downloads", () => {
  // Data a 3DS fetches for a game it has, named with a 16-character ID that made each pack a title.
  it("are left out, by either of No-Intro's names", () => {
    const records = dumpRecords([
      sig("Inazuma Eleven 3", { name: "Inazuma Eleven 3 - Bomb Blast (Europe) (4r5wpBYnaf6rQ1xZ).zip", sha1: "1".repeat(40), source: "NoIntros" }),
      sig("gycVtTzCouZmukZ6", { name: "gycVtTzCouZmukZ6.zip", sha1: "2".repeat(40), source: "NoIntros" }),
      sig("Inazuma Eleven 3", { name: "Inazuma Eleven 3 - Bomb Blast (Europe) (En,Es,It).3ds", sha1: "3".repeat(40), source: "NoIntros" }),
    ]);
    assert.deepEqual(records.map((record) => record.romName), ["Inazuma Eleven 3 - Bomb Blast (Europe) (En,Es,It).3ds"]);
  });

  it("are told by name, not by any zip", () => {
    for (const [name, spot] of [["Crashmo (USA) (G4uDyFA9Yc06kV8m).zip", true], ["bieC9ACJlisFg5xS.zip", true], ["Game (USA).zip", false], ["Game (USA) (G4uDyFA9Yc06kV8m).3ds", false], ["Game (Rev 1).zip", false]] as const) {
      assert.equal(isSpotPass({ gameName: "x", romName: name, size: 1, crc32: "", md5: "", sha1: "1".repeat(40), sha256: "", source: "NoIntros", region: "" }), spot, name);
    }
  });
});

describe("3DS install packages", () => {
  // No client launches a CIA (Azahar boots none), so as a game it is a Play button that fails.
  it("are left out, while a cartridge image stays", () => {
    const records = dumpRecords([
      sig("3D After Burner II", { name: "3D After Burner II (USA) (eShop).cia", sha1: "1".repeat(40), source: "NoIntros" }),
      sig("Pokemon Y", { name: "Pokemon Y - Update 1.3 (World) (En,Ja,Fr,De,Es,It,Ko).cia", sha1: "2".repeat(40), source: "NoIntros" }),
      sig("Code of Princess", { name: "Code of Princess (USA).3ds", sha1: "3".repeat(40), source: "NoIntros" }),
    ]);
    assert.deepEqual(records.map((record) => record.romName), ["Code of Princess (USA).3ds"]);
  });
});

describe("a PlayStation download in another platform's dump", () => {
  // Measured 2026-12-11: the Commodore 64 and PET dumps filed a PSN game's files under `Rastan`.
  const records = [
    sig("Rastan", { name: "Rastan (1987)(Imagine Software).d64", sha1: "1".repeat(40), source: "TOSEC" }),
    sig("Rastan", { name: "NPUG80293\\00018.EnglishUS.00001.VAG.EDAT", sha1: "2".repeat(40), source: "TOSEC" }),
    sig("Rastan", { name: "UCES01290/PARAM.PBP", sha1: "3".repeat(40), source: "TOSEC" }),
  ];
  it("is left out of a platform that is not a PlayStation", () => {
    assert.deepEqual(convertDump(records, { notPlayStation: true }).records.map((record) => record.romName), ["Rastan (1987)(Imagine Software).d64"]);
  });
  it("is kept on a PlayStation platform, where it is the game", () => {
    assert.equal(convertDump(records).records.length, 3);
  });
});

describe("a DS Download Play beacon", () => {
  // No emulator loads the 856-byte beacon; alone it was a game of nothing, beside its `.nds` a set.
  it("is no game, and leaves the game it announces one file", () => {
    const records = dumpRecords([
      sig("FloWooooT", { name: "FloWooooT (Japan) (Nintendo Game Seminar 2010).bcn", sha1: "1".repeat(40), source: "NoIntros" }),
      sig("Sonic Rush", { name: "Sonic Rush (DS Broadcast).bcn", sha1: "2".repeat(40), source: "NoIntros" }),
      sig("Sonic Rush", { name: "Sonic Rush (DS Broadcast).nds", sha1: "3".repeat(40), source: "NoIntros" }),
    ]);
    assert.deepEqual(records.map((record) => record.romName), ["Sonic Rush (DS Broadcast).nds"]);
  });
});

describe("the import header", () => {
  it("names the sources the games came from, most games first", () => {
    // 3DO read "Hasheous - NoIntros" while 821 of its 823 games came from Redump and TOSEC.
    const records = [
      sig("A", { name: "A (USA).bin", sha1: "1".repeat(40), source: "Redump" }),
      sig("B", { name: "B (USA).bin", sha1: "2".repeat(40), source: "Redump" }),
      sig("C", { name: "C (1994).bin", sha1: "3".repeat(40), source: "TOSEC" }),
      sig("BIOS", { name: "bios.bin", sha1: "4".repeat(40), source: "NoIntros" }),
    ];
    const converted = convertDump(records);
    assert.equal(converted.header.name, "Hasheous - Redump 2, NoIntros 1, TOSEC 1");
    assert.deepEqual([...converted.gamesBySource], [["Redump", 2], ["NoIntros", 1], ["TOSEC", 1]]);
  });

  it("keeps another trusted source's checksum for the same file, so a copy of either dump verifies", () => {
    const name = "Soulcalibur - Broken Destiny (USA) (En,Ja,Fr,De,Es,It,Ru).iso";
    const converted = convertDump(
      [
        sig("Soulcalibur - Broken Destiny", { name, size: 900923392, sha1: "dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a", source: "NoIntros" }),
        sig("Soulcalibur - Broken Destiny", { name, size: 900923392, sha1: "77273152a9b3b63e9255e478c796b852b1b0a5f7", source: "Redump" }),
        // Untrusted, and another size: neither is an alternate.
        sig("Soulcalibur - Broken Destiny", { name, size: 900923392, sha1: "1".repeat(40), source: "ScreenScraper" }),
        sig("Soulcalibur - Broken Destiny", { name, size: 557023232, sha1: "2".repeat(40), source: "NoIntros" }),
      ],
      { disc: true },
    );
    assert.equal(converted.records.length, 1);
    assert.equal(converted.records[0]!.sha1, "77273152a9b3b63e9255e478c796b852b1b0a5f7");
    assert.deepEqual(converted.records[0]!.altSha1, ["dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a"]);
  });

  it("does not name a source whose records the disc filter left out", () => {
    const converted = convertDump(
      [
        sig("Crash", { name: "Crash.pkg", sha1: "1".repeat(40), source: "NoIntros" }),
        sig("Crash", { name: "Crash.bin", sha1: "2".repeat(40), source: "Redump" }),
      ],
      { disc: true },
    );
    assert.equal(converted.header.name, "Hasheous - Redump 1");
  });

  it("keeps a TOSEC GDI's tracks as its own game, every form its sheet names, beside the chosen source", () => {
    // Shutokou Battle in Hasheous's Dreamcast dump: TOSEC names the tracks `track01.bin`, `track02.raw`.
    const gdi = "Shutokou Battle v1.007 (1999)(Genki)(JP)[!]";
    const converted = convertDump(
      [
        sig("Shutokou Battle", { name: "Shutokou Battle (Japan).cue", sha1: "1".repeat(40), source: "Redump" }),
        sig("Shutokou Battle", { name: "Shutokou Battle (Japan) (Track 01).bin", sha1: "2".repeat(40), source: "Redump" }),
        sig("Shutokou Battle", { name: `${gdi}.gdi`, sha1: "3".repeat(40), source: "TOSEC" }),
        sig("Shutokou Battle", { name: "track01.bin", sha1: "4".repeat(40), source: "TOSEC" }),
        sig("Shutokou Battle", { name: "track02.raw", sha1: "5".repeat(40), source: "TOSEC" }),
      ],
      { disc: true, played: ["gdi", "cdi", "chd", "cue", "bin", "dat", "iso"] },
    );
    assert.deepEqual(
      converted.others.flatMap((provider) => provider.records.map((record) => `${record.gameName} | ${record.romName}`)),
      [`${gdi} | ${gdi}.gdi`, `${gdi} | track01.bin`, `${gdi} | track02.raw`],
    );
  });

  it("says unknown when there is nothing to name", () => {
    assert.equal(dumpHeader(new Map()).name, "Hasheous - unknown");
  });
});

describe("a cartridge platform converted one file to a game (NES)", () => {
  const options = { extensions: ["nes"], oneFilePerGame: true, source: "NoIntros" };

  it("gives each release its own game, keeps the headered file, and leaves out TOSEC", () => {
    const records = [
      ...signaturesIn(game("McDonaldland", [
        { name: "M.C. Kids (USA).nes", sha1: "1".repeat(40), crc: "11111111" },
        { name: "M.C. Kids (USA).unh", sha1: "2".repeat(40), crc: "22222222" },
        { name: "McDonaldland (Europe).nes", sha1: "3".repeat(40), crc: "33333333" },
      ])),
      ...signaturesIn(game("Hack", [{ name: "Hack (JP)[h].nes", sha1: "4".repeat(40), source: "TOSEC" }])),
      ...signaturesIn(game("Only headerless", [{ name: "Thing (Japan).unh", sha1: "5".repeat(40) }])),
    ];
    const out = dumpRecords(records, options);
    assert.deepEqual(out.map((record) => [record.gameName, record.romName]), [
      ["M.C. Kids (USA)", "M.C. Kids (USA).nes"],
      ["McDonaldland (Europe)", "McDonaldland (Europe).nes"],
    ]);
  });

  it("names two different files of one name apart by CRC, and keeps one copy of the same file", () => {
    const records = [
      ...signaturesIn(game("A", [{ name: "Star Wars (USA).nes", sha1: "6".repeat(40), crc: "66666666" }])),
      ...signaturesIn(game("B", [
        { name: "Star Wars (USA).nes", sha1: "7".repeat(40), crc: "77777777" },
        { name: "Star Wars (USA).nes", sha1: "6".repeat(40), crc: "66666666" },
      ])),
    ];
    assert.deepEqual(dumpRecords(records, options).map((record) => record.gameName), ["Star Wars (USA)", "Star Wars (USA) [77777777]"]);
  });
});

describe("two forms of one cartridge", () => {
  it("keep the first form the platform prefers (.lnx over .lyx)", () => {
    const records = signaturesIn(game("Toki", [
      { name: "Toki (Europe, USA).lyx", sha1: "8".repeat(40), crc: "88888888" },
      { name: "Toki (Europe, USA).lnx", sha1: "9".repeat(40), crc: "99999999" },
    ]));
    const out = dumpRecords(records, { extensions: ["lnx", "lyx", "o"], oneFilePerGame: true, source: "NoIntros" });
    assert.deepEqual(out.map((record) => record.romName), ["Toki (Europe, USA).lnx"]);
  });

  it("name an untagged file by its region, so three dumps of one name stay apart", () => {
    const records = signaturesIn(game("Tetris 2", [
      { name: "Tetris 2.gb", sha1: "c".repeat(40), crc: "cccccccc", country: { US: "United States" } },
      { name: "Tetris 2.gb", sha1: "d".repeat(40), crc: "dddddddd", country: { JP: "Japan" } },
    ]));
    const out = dumpRecords(records, { extensions: ["gb"], oneFilePerGame: true, source: "NoIntros" });
    assert.deepEqual(out.map((record) => record.gameName), ["Tetris 2 (USA)", "Tetris 2 (Japan)"]);
    // The file in the archive carries the tag Hasheous dropped; Ether opens the member by this name.
    assert.deepEqual(out.map((record) => record.romName), ["Tetris 2 (USA).gb", "Tetris 2 (Japan).gb"]);
  });

  it("name an untagged file from another source's name for the same dump, revision and regions included", () => {
    // Measured 2026-11-23: Game Boy's No-Intro records name three dumps `Super Mario Land 2 - 6 Golden
    // Coins.gb`, which became three identical "(Europe)" games; ScreenScraper's records in the same
    // game name each dump No-Intro's way, by the same SHA-1.
    const rev2 = "d".repeat(40);
    const rev0 = "b".repeat(40);
    const records = signaturesIn(game("Super Mario Land 2", [
      { name: "Super Mario Land 2 - 6 Golden Coins.gb", sha1: rev0, crc: "bbbbbbbb", country: { US: "United States", EU: "Europe" } },
      { name: "Super Mario Land 2 - 6 Golden Coins.gb", sha1: rev2, crc: "dddddddd", country: { US: "United States", EU: "Europe" } },
      { name: "Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2).gb", sha1: rev2, source: "ScreenScraper" },
      { name: "Super Mario Land 2 - 6 Golden Coins (USA, Europe).gb", sha1: rev0, source: "ScreenScraper" },
      // Not a No-Intro-shaped name: GoodTools tags and TOSEC's year and publisher are passed over.
      { name: "Super Mario Land 2 - 6 Golden Coins (UE) (V1.2) [!].gb", sha1: rev2, source: "ScreenScraper" },
      { name: "Super Mario Land 2 - 6 Golden Coins Rev 2 (1992)(Nintendo).gb", sha1: rev2, source: "TOSEC" },
    ]));
    const out = dumpRecords(records, { extensions: ["gb"], oneFilePerGame: true, source: "NoIntros" });
    assert.deepEqual(out.map((record) => record.gameName).sort(), [
      "Super Mario Land 2 - 6 Golden Coins (USA, Europe)",
      "Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2)",
    ]);
    assert.ok(out.some((record) => record.romName === "Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2).gb"));
  });

  it("keep the dumps Hasheous files under one game in one clone group, whatever their titles", () => {
    // Hasheous's game `Super Mario Land 2 - 6 Golden Coins` holds the Japanese release under its own
    // title, `6-tsu no Kinka`; read one file to a game, the two were two games 1G1R could not join.
    const records = signaturesIn(game("Super Mario Land 2 - 6 Golden Coins", [
      { name: "Super Mario Land 2 - 6 Golden Coins (USA, Europe).gb", sha1: "a".repeat(40), crc: "aaaaaaaa" },
      { name: "Super Mario Land 2 - 6-tsu no Kinka (Japan).gb", sha1: "b".repeat(40), crc: "bbbbbbbb" },
    ]));
    const out = dumpRecords(records, { extensions: ["gb"], oneFilePerGame: true, source: "NoIntros" });
    assert.equal(out.length, 2);
    assert.ok(out[0]!.cloneOf, "a group key");
    assert.equal(out[0]!.cloneOf, out[1]!.cloneOf);
    const other = dumpRecords(signaturesIn(game("Tetris", [{ name: "Tetris (World).gb", sha1: "c".repeat(40), crc: "cccccccc" }])), { extensions: ["gb"], oneFilePerGame: true, source: "NoIntros" });
    assert.notEqual(other[0]!.cloneOf, out[0]!.cloneOf, "another game, another group");
  });

  it("leave out a BIOS, which is not a game", () => {
    const records = signaturesIn(game("PIF", [
      { name: "[BIOS] Nintendo 64 - PIF (USA).z64", sha1: "a".repeat(40) },
      { name: "Super Mario 64 (USA).z64", sha1: "b".repeat(40) },
    ]));
    const out = dumpRecords(records, { extensions: ["z64"], oneFilePerGame: true, source: "NoIntros" });
    assert.deepEqual(out.map((record) => record.romName), ["Super Mario 64 (USA).z64"]);
  });
});

describe("a floppy game's TOSEC files kept beside another source's", () => {
  // C64's `Cyborg (1986)(CRL)`: No-Intro's `Cyborg` chooses the source, so TOSEC's files go to the merge,
  // which takes one name in several forms for one file. The dump listed the `.tap` ahead of the `.d64`
  // in one build and after it in the next, and the game was whichever came first.
  const forms = ["d64", "t64", "prg", "crt", "tap"];
  const tosec = (name: string, sha1: string): RomSignature => sig("Cyborg", { name, sha1, source: "TOSEC" });
  const nointro = sig("Cyborg", { name: "Cyborg (USA, Europe).nib", sha1: "9".repeat(40), source: "NoIntros" });
  const files = [tosec("Cyborg (1986)(CRL).d64", "1".repeat(40)), tosec("Cyborg (1986)(CRL).tap", "2".repeat(40)), tosec("Cyborg (1986)(CRL).prg", "3".repeat(40))];

  for (const [order, listed] of [["d64 first", files], ["tap first", [...files].reverse()]] as const) {
    it(`names the game by the form the platform ranks first, with the dump ${order}`, () => {
      const converted = convertDump([nointro, ...listed], { forms, played: forms });
      const merged = mergeProviders({ authority: "nointro", records: [] }, converted.others, { forms });
      assert.deepEqual(merged.records.map((record) => record.romName), ["Cyborg (1986)(CRL).d64"]);
    });
  }
});
