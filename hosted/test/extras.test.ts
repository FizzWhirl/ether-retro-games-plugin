// Updates and DLC matched to their game (ADR-0042). Names are copied from Minerva's listings of
// No-Intro's extras sets on 2026-11-24.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { distinctExtras, extraOrder, ownersOf, parseExtra, titleIndexOf, type ExtraFile, type MatchedExtra } from "../src/sources/extras.ts";

/** Each game's extras in download order, matched as `buildExtrasStep` does. */
function matchExtras(slug: string, files: readonly ExtraFile[], games: ReadonlyArray<{ id: number; title: string }>): Map<number, MatchedExtra[]> {
  const titles = titleIndexOf(games);
  const out = new Map<number, MatchedExtra[]>();
  for (const file of files) {
    const found = ownersOf(slug, file.name, titles);
    for (const id of found?.ids ?? []) out.set(id, [...(out.get(id) ?? []), { ...file, ...found!.parsed }].sort(extraOrder));
  }
  return out;
}

const file = (name: string, set = "No-Intro/x/"): ExtraFile => ({ name, set, size: 1 });

describe("an extras name", () => {
  it("says what kind of extra it is, its base, region, disc and version", () => {
    assert.deepEqual(parseExtra("007 - Quantum of Solace (Europe) (En,Fr,De,Es,It) (v1.20) (Collector's Edition) (Disc) (Update).zip"), {
      kind: "update",
      base: "007 - Quantum of Solace",
      regions: ["Europe"],
      disc: true,
      version: "1.20",
    });
    assert.deepEqual(parseExtra("Shovel Knight - Treasure Trove (Europe, Australia) (v4.1, v6240) (Update).zip"), {
      kind: "update",
      base: "Shovel Knight - Treasure Trove",
      regions: ["Europe", "Australia"],
      disc: false,
      version: "4.1",
    });
    assert.equal(parseExtra("Agarest Senki II - Chara Gallery Kaihou (Japan) (DLC).zip")?.kind, "dlc");
    assert.equal(parseExtra("Akatsuki no Goei Trinity (Japan) (v1.02) (Disc 1) (Update).zip")?.disc, true, "a PSP game's first UMD");
    assert.equal(parseExtra("Shovel Knight - Treasure Trove (eShop version) (USA) (v4.0A, v7280) (Embedded Update).zip")?.kind, "update");
  });

  it("is not an extra when it is a game, a system update or a theme", () => {
    assert.equal(parseExtra("[BIOS] PS3 System Software Update (World) (v0.90) (Tool) (Update).zip"), null);
    assert.equal(parseExtra("Echochrome (Europe) (Demo).zip"), null);
    assert.equal(parseExtra("LittleBigPlanet - Theme (Europe) (Theme).zip"), null);
  });
});

describe("matching extras to their game", () => {
  const games = [
    { id: 1, title: "Uncharted 3 - Drake's Deception (Europe) (En,Fr,De,Es,It)" },
    { id: 2, title: "Uncharted 3 - Drake's Deception (USA)" },
    { id: 3, title: "Uncharted 3 (Japan)" },
    { id: 4, title: "Guitar Hero 5 (USA)" },
    { id: 5, title: "Guitar Hero 5 (Europe)" },
    { id: 6, title: "007 - Quantum of Solace (Europe) (En,Fr,De,Es,It)" },
  ];

  it("takes the longest title the extra's name begins with, in a region it names", () => {
    const matched = matchExtras("ps3", [file("Uncharted 3 - Drake's Deception - Fortune Hunter Pack (Europe) (DLC).zip")], games);
    assert.deepEqual([...matched.keys()], [1], "the European release, not the US one nor `Uncharted 3`");
  });

  it("gives every release in the region the extra, and none outside it", () => {
    const matched = matchExtras("wii", [file("Guitar Hero 5 - The Go-Go's - We Got the Beat (USA) (GH 5).zip".replace("(GH 5)", "(DLC)"))], games);
    assert.deepEqual([...matched.keys()], [4]);
  });

  it("gives a disc release only an update for the disc", () => {
    const matched = matchExtras("ps3", [
      file("007 - Quantum of Solace (Europe) (En,Fr,De,Es,It) (v1.20) (Disc) (Update).zip"),
      file("007 - Quantum of Solace (Europe) (v1.10) (Update).zip"),
    ], games);
    assert.deepEqual(matched.get(6)?.map((extra) => extra.version), ["1.20"]);
  });

  it("orders a game's extras as its installer wants: updates oldest first, then DLC", () => {
    const matched = matchExtras("3ds", [
      file("Shovel Knight - Treasure Trove (USA) (v4.1, v5200) (Update).zip"),
      file("Shovel Knight - Treasure Trove - Pack 2 (USA) (DLC).zip"),
      file("Shovel Knight - Treasure Trove (USA) (v4.0A, v4160) (Update).zip"),
      file("Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip"),
    ], [{ id: 9, title: "Shovel Knight - Treasure Trove (USA)" }]);
    assert.deepEqual(matched.get(9)?.map((extra) => extra.name), [
      "Shovel Knight - Treasure Trove (USA) (v4.0A, v4160) (Update).zip",
      "Shovel Knight - Treasure Trove (USA) (v4.1, v5200) (Update).zip",
      "Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip",
      "Shovel Knight - Treasure Trove - Pack 2 (USA) (DLC).zip",
    ]);
  });

  it("leaves out an extra whose game the catalogue lacks", () => {
    assert.equal(matchExtras("ps3", [file("Some Other Game - Pack (USA) (DLC).zip")], games).size, 0);
  });
});

describe("a game's extras", () => {
  it("list an update once when No-Intro names the same file twice, and every DLC pack", () => {
    const sized = (name: string, size: number): ExtraFile => ({ name, set: "0", size });
    const matched = matchExtras(
      "ps3",
      [
        // The same 9,419,121 bytes (same SHA-1 on Minerva's file pages), once per language tag set.
        sized("Folklore (USA) (En,Fr,De,Es,It) (v1.10) (Disc) (Update).zip", 9_419_121),
        sized("Folklore (USA) (v1.10) (Disc) (Update).zip", 9_419_121),
        sized("Folklore - Pack A (USA) (DLC).zip", 2_400),
        sized("Folklore - Pack B (USA) (DLC).zip", 2_400),
      ],
      [{ id: 1, title: "Folklore (USA)" }],
    );
    const names = distinctExtras(matched.get(1)!).map((extra) => extra.name);
    assert.deepEqual(names, [
      "Folklore (USA) (En,Fr,De,Es,It) (v1.10) (Disc) (Update).zip",
      "Folklore - Pack A (USA) (DLC).zip",
      "Folklore - Pack B (USA) (DLC).zip",
    ]);
  });
});
