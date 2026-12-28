import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { cartridgesOnly, foldBuilds, isTosecName, mergedHeader, mergeProviders, oneFormPerFile, releaseKey, tosecToNoIntro, withoutOthers, type ProviderRecords } from "../src/sources/merge.ts";
import type { DatRecord } from "../src/sources/dat.ts";

const record = (gameName: string, romName: string, sha1: string, size = 1024): DatRecord => ({
  gameName,
  romName,
  size,
  crc32: "",
  md5: "",
  sha1,
  status: "",
  acceptable: true,
});
const sha = (digit: string): string => digit.repeat(40);

describe("a TOSEC name in No-Intro's shape", () => {
  const cases: Array<[string, string, string]> = [
    ["Turrican v1.1 (1990)(Rainbow Arts)(DE)(Disk 1 of 2)[a][cr Fairlight]", "Turrican (Germany) (v1.1) [cr Fairlight]", "(Disk 1 of 2)"],
    ["Pooyan (1985-09-20)(Hudson)(JP)", "Pooyan (Japan)", ""],
    ["Super Mario Bros. (1985-09-13)(Nintendo)(JP-US)[tr pl]", "Super Mario Bros. (Japan, USA) [tr pl]", ""],
    ["Elite (1985)(Firebird)(PAL)", "Elite (Europe)", ""],
    ["Duck Tales 2 (1993)(Capcom)(EU)(proto)", "Duck Tales 2 (Europe) (Proto)", ""],
    ["RoboCop 2 Rev PRG1 (1991-04)(Data East)(US)", "RoboCop 2 (USA) (Rev 1)", ""],
    ["Kid Niki - Radical Ninja Rev PRG0 (1987-11)(Data East)(US)", "Kid Niki - Radical Ninja (USA)", ""],
    ["Froggy (2002)(rob)(PD)", "Froggy", ""],
  ];
  for (const [tosec, nointro, media] of cases) {
    it(`${tosec} is ${nointro}`, () => assert.deepEqual(tosecToNoIntro(tosec), { name: nointro, media }));
  }

  it("is told from a No-Intro name by its date", () => {
    assert.equal(isTosecName("Pooyan (1985-09-20)(Hudson)(JP)"), true);
    assert.equal(isTosecName("Saturn Smash (-)(FG Software)"), true);
    assert.equal(isTosecName("Pooyan (Japan) (En)"), false);
  });
});

describe("a release", () => {
  it("is the same whatever order its regions are in, and whatever its language tags say", () => {
    assert.equal(releaseKey("Game (USA, Europe)"), releaseKey("Game (Europe, USA)"));
    assert.equal(releaseKey("Pooyan (Japan) (En)"), releaseKey("Pooyan (1985-09-20)(Hudson)(JP)"));
    assert.equal(releaseKey("Robodemons (USA) (Unl)"), releaseKey("Robodemons (1990)(Color Dreams)(US)"));
    assert.equal(releaseKey("Game (USA) [a2]"), releaseKey("Game (USA)"));
  });

  it("is told apart by a revision, a status or a flag", () => {
    assert.notEqual(releaseKey("Game (USA)"), releaseKey("Game (USA) (Rev 1)"));
    assert.notEqual(releaseKey("Game (USA)"), releaseKey("Game (USA) (Beta)"));
    assert.notEqual(releaseKey("Game (Japan)"), releaseKey("Game (Japan) [T+Eng]"));
    assert.notEqual(releaseKey("Game (USA)"), releaseKey("Game (Europe)"));
  });
});

describe("merging providers", () => {
  const primary: ProviderRecords = {
    authority: "mame",
    records: [record("Pitfall", "pitfall.a26", sha("1")), record("River Raid", "riverraid.a26", sha("2"))],
  };

  it("adds nothing for a dump already listed, and lets a better authority name it", () => {
    const { records, report } = mergeProviders(primary, [
      { authority: "nointro", records: [record("Pitfall! (USA)", "Pitfall! (USA).a26", sha("1"))] },
    ]);
    assert.deepEqual(records.map((entry) => entry.gameName), ["Pitfall! (USA)", "River Raid"]);
    assert.equal(records[0]!.romName, "Pitfall! (USA).a26");
    assert.equal(report.renamed, 1);
  });

  it("lets a better authority name a game that holds its dump only as a copy, whichever listed it first", () => {
    // C64's `Back to Reality`: Hasheous lists TOSEC's `[a]` tape beside the tape, and No-Intro's
    // `(Europe)` is that `[a]` dump.
    const tosec = [
      record("Back to Reality (1986)(Mastertronic)", "Back to Reality (1986)(Mastertronic).tap", sha("1")),
      record("Back to Reality (1986)(Mastertronic)", "Back to Reality (1986)(Mastertronic)[a].tap", sha("2")),
    ];
    const { records, report } = mergeProviders(
      { authority: "tosec", records: tosec },
      [{ authority: "nointro", records: [record("Back to Reality (Europe)", "Back to Reality (Europe).tap", sha("2"))] }],
    );
    assert.deepEqual(records.map((entry) => [entry.gameName, entry.romName, entry.sha1, entry.altSha1]), [["Back to Reality (Europe)", "Back to Reality (Europe).tap", sha("2"), [sha("1")]]]);
    assert.equal(report.renamed, 1);
  });

  it("keeps a new dump of a listed release as another good copy, not another game", () => {
    const { records, report } = mergeProviders(
      { authority: "nointro", records: [record("Pooyan (Japan) (En)", "Pooyan (Japan) (En).nes", sha("1"))] },
      [{ authority: "tosec", records: [record("Pooyan (1985-09-20)(Hudson)(JP)", "Pooyan (1985-09-20)(Hudson)(JP).nes", sha("2"))] }],
    );
    assert.equal(records.length, 1);
    assert.deepEqual(records[0]!.altSha1, [sha("2")]);
    assert.equal(report.alternates, 1);
  });

  it("does not take a copy of another size as the same file", () => {
    const { records } = mergeProviders(
      { authority: "nointro", records: [record("Pooyan (Japan)", "Pooyan (Japan).nes", sha("1"), 1024)] },
      [{ authority: "tosec", records: [record("Pooyan (1985)(Hudson)(JP)", "Pooyan (1985)(Hudson)(JP).nes", sha("2"), 2048)] }],
    );
    assert.equal(records.length, 1);
    assert.equal(records[0]!.altSha1, undefined);
  });

  it("adds a release no one else lists, in No-Intro's shape, with its TOSEC alternates as copies", () => {
    const { records, report } = mergeProviders(primary, [
      {
        authority: "tosec",
        records: [
          record("Froggy", "Froggy (2002)(rob)(PD).a26", sha("3")),
          record("Froggy", "Froggy (2002)(rob)(PD)[a].a26", sha("4")),
        ],
      },
    ]);
    const froggy = records.find((entry) => entry.gameName === "Froggy");
    assert.ok(froggy);
    assert.equal(froggy.romName, "Froggy (2002)(rob)(PD).a26", "a file keeps its own name");
    assert.deepEqual(froggy.altSha1, [sha("4")]);
    assert.deepEqual([...report.games], [["tosec", 1]]);
  });

  it("takes a multi-disk set whole, and leaves out one whose release is listed", () => {
    const disks = (name: string, digits: [string, string]): DatRecord[] => [
      record(name, `${name} (1990)(Pub)(DE)(Disk 1 of 2).st`, sha(digits[0])),
      record(name, `${name} (1990)(Pub)(DE)(Disk 2 of 2).st`, sha(digits[1])),
    ];
    const { records } = mergeProviders({ authority: "tosec", records: disks("Turrican", ["5", "6"]) }, [
      { authority: "tosec", records: [...disks("Turrican", ["7", "8"]), ...disks("Xenon", ["9", "a"])] },
    ]);
    assert.deepEqual(
      records.map((entry) => `${entry.gameName} ${entry.sha1.slice(0, 1)}`),
      ["Turrican 5", "Turrican 6", "Xenon 9", "Xenon a"],
    );
  });

  it("keeps a TOSEC disc's sheet and its image as two files, not one file and another copy of it", () => {
    // PC-FX's `Cutey Honey FX` in Hasheous's dump: a `.ccd`, its `.img` and its `.sub`, one stem.
    const disc = "Cutey Honey FX (1995)(NEC Home Electronics)(JP)[FXNHE511]";
    const { records } = mergeProviders({ authority: "tosec", records: [] }, [
      {
        authority: "tosec",
        records: [
          record(disc, `${disc}.ccd`, sha("1"), 931),
          record(disc, `${disc}.img`, sha("2"), 666_356_880),
          record(disc, `${disc}.sub`, sha("3"), 27_198_240),
        ],
      },
    ]);
    assert.deepEqual(
      records.map((entry) => [entry.romName.slice(disc.length), entry.altSha1 ?? []]),
      [[".ccd", []], [".img", []], [".sub", []]],
    );
  });

  it("lists no game of sheets alone, which holds none of its disc's data", () => {
    // Hasheous files many TOSEC GDIs under one unrelated game (`Deep Fighter`), their `trackNN` files
    // beside them, and which track is whose cannot be told: the sheets came to the merge alone.
    const name = "Alone in the Dark - The New Nightmare v1.000 (2001)(Infogrames)(US)";
    const { records, report } = mergeProviders(primary, [
      {
        authority: "tosec",
        records: [
          record("Alone in the Dark - The New Nightmare v1.000 (2001)(Infogrames)(US)(Disc 1 of 2)[!]", `${name}(Disc 1 of 2)[!].gdi`, sha("3"), 149),
          record("Alone in the Dark - The New Nightmare v1.000 (2001)(Infogrames)(US)(Disc 2 of 2)[!]", `${name}(Disc 2 of 2)[!].gdi`, sha("4"), 147),
        ],
      },
    ]);
    assert.deepEqual(records.map((entry) => entry.gameName), ["Pitfall", "River Raid"]);
    assert.equal(report.games.size, 0);
  });

  it("keeps one name in several forms with no sheet as one file and its copies", () => {
    const name = "Klax (1990)(Domark)";
    const { records } = mergeProviders({ authority: "tosec", records: [] }, [
      { authority: "tosec", records: [record(name, `${name}.bin`, sha("1")), record(name, `${name}.cpr`, sha("2")), record(name, `${name}.dsk`, sha("3"))] },
    ]);
    assert.deepEqual(
      records.map((entry) => [entry.romName.slice(name.length), entry.altSha1 ?? []]),
      [[".bin", [sha("2"), sha("3")]]],
    );
  });

  it("says what it added", () => {
    assert.equal(
      mergedHeader("Hasheous - NoIntros 5322", { games: new Map([["tosec", 2339], ["nointro", 52]]), alternates: 1681, renamed: 0 }),
      "Hasheous - NoIntros 5322 + 2391 games from TOSEC 2339, No-Intro 52, 1681 more good copies",
    );
  });
});

describe("a homebrew's development builds", () => {
  const names = (...gameNames: string[]) => gameNames.map((name, at) => record(name, `${name}.nes`, sha(String(at + 1))));
  const kept = (...gameNames: string[]) => foldBuilds(names(...gameNames)).records.map((entry) => entry.gameName);

  it("are one entry: the release over any build, the newest version, number or date", () => {
    assert.deepEqual(kept("Void, The (World) (Aftermarket) (Unl)", "Void, The (World) (v1.1) (Aftermarket) (Unl)"), ["Void, The (World) (v1.1) (Aftermarket) (Unl)"]);
    assert.deepEqual(
      kept("Black Box Challenge (World) (Beta 1) (Aftermarket) (Unl)", "Black Box Challenge (World) (Beta 7) (Aftermarket) (Unl)", "Black Box Challenge (World) (Beta 2) (Aftermarket) (Unl)"),
      ["Black Box Challenge (World) (Beta 7) (Aftermarket) (Unl)"],
    );
    assert.deepEqual(
      kept("Double Dream (World) (v0.2.1) (Proto) (2025-07-11) (Aftermarket) (Unl)", "Double Dream (World) (Aftermarket) (Unl)"),
      ["Double Dream (World) (Aftermarket) (Unl)"],
    );
    assert.deepEqual(
      kept("Game (World) (Proto) (2024-01-02) (Aftermarket)", "Game (World) (Proto) (2025-03-04) (Aftermarket)"),
      ["Game (World) (Proto) (2025-03-04) (Aftermarket)"],
    );
  });

  it("keeps apart what is not a homebrew build: another language, or a commercial game's prototype", () => {
    assert.equal(kept("Super Tilt Bro. (World) (En) (Aftermarket) (Unl)", "Super Tilt Bro. (World) (Fr) (Aftermarket) (Unl)").length, 2);
    assert.equal(kept("Mega Man 3 (USA)", "Mega Man 3 (USA) (Beta)").length, 2);
  });
});

describe("a cartridge a DAT lists in several forms", () => {
  const forms = ["j64", "jag", "rom", "abs", "bin"];
  const files = (records: DatRecord[]) => oneFormPerFile(records, forms).map((entry) => entry.romName);

  it("is the one form the platform ranks first", () => {
    const zoop = "Zoop (USA, Europe)";
    assert.deepEqual(files([record(zoop, `${zoop}.rom`, sha("1")), record(zoop, `${zoop}.j64`, sha("2"))]), [`${zoop}.j64`]);
  });

  it("leaves a game's other files alone: a disc's tracks, dated builds, a form the platform does not name", () => {
    const tracks = [record("Myst (USA)", "Myst (USA) (Track 01).bin", sha("1")), record("Myst (USA)", "Myst (USA) (Track 02).bin", sha("2"))];
    assert.equal(files(tracks).length, 2);
    const builds = ["(1995-03-22)", "(1995-09-07)"].map((date, at) => record("Fight for Life (Beta)", `Fight for Life (Beta) ${date}.j64`, sha(String(at + 3))));
    assert.equal(files(builds).length, 2);
    assert.deepEqual(files([record("Odd", "Odd.xyz", sha("5"))]), ["Odd.xyz"]);
  });

  it("keeps the same name apart in another game", () => {
    assert.equal(files([record("A", "Same.rom", sha("6")), record("B", "Same.j64", sha("7"))]).length, 2);
  });

  it("is one file when a dump names it twice in different case, the other dump a good copy of it", () => {
    // catalogue-32 listed SNES Rock n' Roll Racing (USA) as a set of both files, which no play made whole.
    const kept = oneFormPerFile(
      [record("Rock n' Roll Racing (USA)", "Rock n' Roll Racing (USA).sfc", sha("a")), record("Rock N' Roll Racing (USA)", "Rock N' Roll Racing (USA).sfc", sha("b"))],
      ["sfc"],
    );
    assert.deepEqual(kept.map((entry) => [entry.romName, entry.altSha1]), [["Rock n' Roll Racing (USA).sfc", [sha("b")]]]);
  });
});

describe("a cartridge platform's games", () => {
  it("leave out a disc and a file larger than any cartridge", () => {
    const kept = cartridgesOnly([
      record("Sonic (USA)", "Sonic (USA).md", sha("1")),
      record("Soundtrack (USA)", "Soundtrack (USA) (Track 1).bin", sha("2")),
      record("Soundtrack (USA)", "Soundtrack (USA) (Track 2).bin", sha("3")),
      record("Karaoke (Japan)", "Karaoke (Japan).bin", sha("4"), 347_853_744),
      record("852-in-1 (China)", "852-in-1 (China).nes", sha("5"), 128 * 1024 * 1024),
    ]);
    assert.deepEqual(kept.map((entry) => entry.gameName), ["Sonic (USA)", "852-in-1 (China)"]);
  });
});

describe("a platform whose source lists another platform's games", () => {
  it("leaves out each game a file of which the other platform's sources hold", () => {
    const kept = withoutOthers(
      [record("Speedway (Europe)", "speedway.bin", sha("1")), record("Backgammon (Europe)", "backgam.bin", sha("2"))],
      [record("Speedway! (USA, Europe)", "Speedway! (USA, Europe).bin", sha("1"))],
    );
    assert.deepEqual(kept.map((entry) => entry.gameName), ["Backgammon (Europe)"]);
  });
});
