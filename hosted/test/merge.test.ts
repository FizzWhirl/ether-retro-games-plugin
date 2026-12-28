import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { cartridgesOnly, foldBuilds, isTosecName, mergedHeader, mergeProviders, oneFormPerFile, releaseKey, samePublisher, tosecPublisher, tosecToNoIntro, withoutOthers, type ProviderRecords } from "../src/sources/merge.ts";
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

describe("a home computer's releases", () => {
  const forms = ["d64", "t64", "prg", "crt", "tap"];
  const merge = (primary: readonly DatRecord[], ...others: ProviderRecords[]) => mergeProviders({ authority: "tosec", records: primary }, others, { forms });
  const file = (romName: string, digit: string, size?: number): DatRecord => record(romName.replace(/\.\w+$/, ""), romName, sha(digit), size);
  const nointro = (...records: DatRecord[]): ProviderRecords => ({ authority: "nointro", records });
  const shown = (records: readonly DatRecord[]) => records.map((entry) => [entry.gameName, entry.romName, ...(entry.altSha1 ?? [])]);

  it("reads a TOSEC name's publisher, and none from a copyright mark or an unknown one", () => {
    assert.deepEqual(tosecPublisher("Battle (1984)(Cascade Games)(Side A)"), { date: "1984", publisher: "Cascade Games" });
    assert.equal(tosecPublisher("Battle (19xx)(-)"), null);
    assert.equal(tosecPublisher("Battle (1998)(PD)"), null);
    assert.equal(tosecPublisher("Battle (Europe)"), null);
  });

  it("takes two spellings of one company for one publisher", () => {
    assert.equal(samePublisher("Hewson", "Hewson Consultants"), true);
    assert.equal(samePublisher("U.S. Gold", "US Gold"), true);
    assert.equal(samePublisher("Imagine Software", "Imagine - Konami"), true);
    assert.equal(samePublisher("Elite", "CRL"), false);
  });

  it("lists one title by two publishers as two games, the first released under the plain name, in any order", () => {
    const files = [file("Battle (1984)(Cascade Games).d64", "1"), file("Battle (1986)(Elwood).d64", "2"), file("Battle (1984)(Cascade).tap", "3"), file("Battle (19xx)(-).d64", "4")];
    const expected = [["Battle", "Battle (1984)(Cascade Games).d64", sha("3"), sha("4")], ["Battle (Elwood)", "Battle (1986)(Elwood).d64"]];
    const sorted = (list: readonly DatRecord[]) => shown(merge(list).records).map(([name, rom, ...copies]) => [name, rom, ...copies.sort()]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
    assert.deepEqual(sorted(files), expected);
    assert.deepEqual(sorted([...files].reverse()), expected);
  });

  it("leaves a console's publishers joined, as they were", () => {
    const { records } = mergeProviders({ authority: "tosec", records: [file("Battle (1984)(Cascade).d64", "1"), file("Battle (1986)(Elwood).d64", "2")] }, []);
    assert.deepEqual(shown(records), [["Battle", "Battle (1984)(Cascade).d64", sha("2")]]);
  });

  it("takes a better authority's name and file for a game that holds that file only as a copy", () => {
    const { records, report } = merge([file("Back (1986)(Mastertronic).tap", "1"), file("Back (1986)(Mastertronic)[a].tap", "2")], nointro(file("Back (Europe).tap", "2")));
    assert.deepEqual(shown(records), [["Back (Europe)", "Back (Europe).tap", sha("1")]]);
    assert.equal(report.renamed, 1);
  });

  it("takes only its name when its file is a worse form", () => {
    const { records } = merge([file("Back (1986)(Mastertronic).d64", "1"), file("Back (1986)(Mastertronic).tap", "2")], nointro(file("Back (Europe).tap", "2")));
    assert.deepEqual(shown(records), [["Back (Europe)", "Back (1986)(Mastertronic).d64", sha("2")]]);
  });

  it("takes neither when the name says more than a region, or another game has it", () => {
    const tosec = [file("Back (1986)(Mastertronic).tap", "1"), file("Back (1986)(Mastertronic)[a].tap", "2")];
    assert.equal(merge(tosec, nointro(file("Back (Europe) (Budget).tap", "2"))).records[0]!.gameName, "Back");
    const { records } = merge(tosec, nointro(file("Back (Europe).crt", "3"), record("Back (Europe) ", "Back (Europe).tap", sha("2"))));
    assert.deepEqual(records.map((entry) => entry.gameName).sort(), ["Back", "Back (Europe)"]);
  });

  it("gives a game of several files the region of the authority that lists one of them, and keeps its files", () => {
    const { records } = merge(
      [file("Soccer (1989)(Activision)(Side A).tap", "1"), file("Soccer (1989)(Activision)(Side B).tap", "2")],
      nointro(record("Soccer (Europe)", "Soccer (Europe) (Side 2).tap", sha("2"))),
    );
    assert.deepEqual(shown(records), [["Soccer (Europe)", "Soccer (1989)(Activision)(Side A).tap"], ["Soccer (Europe)", "Soccer (1989)(Activision)(Side B).tap"]]);
  });

  it("never makes one side of a set a whole game", () => {
    const { records } = merge([file("Back (1986)(Mastertronic).tap", "1"), file("Back (1986)(Mastertronic)[a].tap", "2")], nointro(record("Back (Europe)", "Back (Europe) (Side 2).tap", sha("2"))));
    assert.deepEqual(shown(records), [["Back (Europe)", "Back (1986)(Mastertronic).tap", sha("2")]]);
  });

  it("lists a file in a form the platform names over one that is not, and keeps the other as a copy", () => {
    const primary = { authority: "nointro" as const, records: [file("Karnov (Europe).nib", "1", 336128)] };
    const { records } = mergeProviders(primary, [nointro(file("Karnov (Europe).tap", "2", 500000))], { forms });
    assert.deepEqual(shown(records), [["Karnov (Europe)", "Karnov (Europe).tap", sha("1")]]);
  });

  it("joins a new disk to the game whose tape it holds as a copy, in either order", () => {
    const expected = [["Mag (Europe)", "Mag (1988)(Firm).d64", sha("1")]];
    const tosec: ProviderRecords = { authority: "tosec", records: [file("Mag (1988)(Firm).tap", "1"), file("Mag (1988)(Firm).d64", "2")] };
    const tape = nointro(file("Mag (Europe).tap", "1"));
    assert.deepEqual(shown(mergeProviders(tape, [tosec], { forms }).records), expected);
    assert.deepEqual(shown(mergeProviders(tosec, [tape], { forms }).records), expected);
  });

  it("tells publishers apart where two titles differ only in case", () => {
    const { records } = merge([file("Wargames (1983)(Coleco).d64", "1"), file("WarGames (1984)(Sparks).tap", "2")], nointro(file("Other (Europe).tap", "9")));
    assert.deepEqual(records.map((entry) => entry.gameName), ["Wargames", "WarGames (Sparks)", "Other (Europe)"]);
  });

  it("lists a set of disks beside a tape that another source lists", () => {
    const tosec: ProviderRecords = { authority: "tosec", records: [file("Games (1988)(Firm)(Side A).d64", "1"), file("Games (1988)(Firm)(Side B).d64", "2"), file("Games (1988)(Firm).tap", "3")] };
    const { records } = mergeProviders(nointro(file("Games (Europe).tap", "3")), [tosec], { forms });
    assert.deepEqual(records.map((entry) => entry.romName), ["Games (Europe).tap", "Games (1988)(Firm)(Side A).d64", "Games (1988)(Firm)(Side B).d64"]);
  });

  it("lists an alternate disk over a tape, and an alternate only behind a file of its own form", () => {
    assert.deepEqual(shown(merge([file("Back (1986)(Firm).t64", "1"), file("Back (1986)(Firm)[a].d64", "2")]).records), [["Back", "Back (1986)(Firm)[a].d64", sha("1")]]);
    assert.deepEqual(shown(merge([file("Back (1985)(Firm)[a].d64", "1"), file("Back (1986)(Firm).d64", "2")]).records)[0]![1], "Back (1986)(Firm).d64");
  });

  it("does not give a game a name another has, even for the same file", () => {
    const { records } = merge([file("Soccer (1982)(Firm)(GB).d64", "1"), record("Soccer", "Soccer.d64", sha("2"))], { authority: "mame", records: [record("Soccer", "soccer.d64", sha("1"))] });
    assert.deepEqual(records.map((entry) => entry.gameName), ["Soccer (UK)", "Soccer"]);
  });

  it("does not rename a set to a name a lone disk already has", () => {
    const disks = [record("Foo (Europe) (Disk 1)", "Foo (Europe) (Disk 1).d64", sha("1")), record("Foo (Europe) (Disk 2)", "Foo (Europe) (Disk 2).d64", sha("3"))];
    for (const order of [disks, [...disks].reverse()]) {
      const { records } = merge([file("Foo (1988)(Firm)(Disk 1 of 2).d64", "1"), file("Foo (1988)(Firm)(Disk 2 of 2).d64", "2")], nointro(...order));
      assert.deepEqual(records.map((entry) => entry.gameName), ["Foo", "Foo", "Foo (Europe) (Disk 2)"]);
    }
  });

  it("takes no copy from another publisher's chip, and no publisher from Unknown", () => {
    const { records } = merge([file("Battle (1984)(Firm).d64", "1")], { authority: "mame", records: [record("Battle", "battle (1986)(ocean).80", sha("2"))] });
    assert.deepEqual(shown(records), [["Battle", "Battle (1984)(Firm).d64"]]);
    assert.equal(tosecPublisher("Battle (19xx)(Unknown)"), null);
  });
});
