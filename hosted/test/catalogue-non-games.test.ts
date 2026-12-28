// A computer's dump holds disk magazines, music and hobbyists' disks among its games, many with no category
// (`scripts/catalogue-non-games.ts`, ADR-0125). Judged here by the kinds it answers, and through a whole build.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { nonGames } from "../scripts/catalogue-non-games.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { zipBuild } from "../src/testing/digest.ts";

const sha1Of = (at: number): string => at.toString(16).padStart(40, "0");

/** One dumped file: its name, its category (null for none) and who names it. */
type Row = [name: string, categories: string[] | null, source?: string, sha1?: string];

function members(rows: Row[]): unknown[] {
  return rows.map(([name, categories, source = "TOSEC", sha1], at) => ({
    Name: name.split(" (")[0],
    Attributes: [
      {
        attributeName: "ROMs",
        Value: [{ Name: name, Size: 1000 + at, Crc: (at + 1).toString(16).padStart(8, "0"), Sha1: sha1 ?? sha1Of(at + 1), SignatureSource: source, Attributes: categories === null ? {} : { categories } }],
      },
    ],
  }));
}

/** Each file's kind by name, for the files judged not to be games. */
function judged(rows: Row[], known: string[] = []): Record<string, string> {
  const out = nonGames(members(rows), (titles) => new Set(titles.filter((title) => known.includes(title))));
  return Object.fromEntries(rows.flatMap(([name, , , sha1], at) => (out.has(sha1 ?? sha1Of(at + 1)) ? [[name, out.get(sha1 ?? sha1Of(at + 1))!]] : [])));
}

describe("files a dump does not mark as anything but games", () => {
  it("leaves out an uncategorised copy of what TOSEC calls a magazine, and keeps one of a game", () => {
    assert.deepEqual(
      judged([
        ["Paper Moon (1990)(Someone).d64", ["Diskmags", "Scene"]],
        ["Paper Moon (1990)(Someone)[a].d64", null],
        ["Star Miner (1984)(Acme).d64", ["Games", "Arcade"]],
        ["Star Miner (1984)(Acme)[a].d64", null],
      ]),
      { "Paper Moon (1990)(Someone)[a].d64": "demo" },
    );
  });

  it("judges a file by every record of it: a category answers for a copy filed without one", () => {
    const same = sha1Of(99);
    assert.deepEqual(judged([["Loud Tune (19xx)(Someone).d64", null, "TOSEC", same], ["Loud Tune (19xx)(Someone Else).d64", ["Music"], "TOSEC", same]]), {
      "Loud Tune (19xx)(Someone).d64": "demo",
      "Loud Tune (19xx)(Someone Else).d64": "demo",
    });
  });

  it("leaves out numbered issues, unless TOSEC files the series as games", () => {
    assert.deepEqual(
      judged([
        ["Crewname #07 (19xx)(Crewname).prg", null],
        ["Cave Dash #01 (1990)(Someone).d64", ["Games", "Boulder Dash"]],
        ["Cave Dash #02 (1990)(Someone).d64", null],
      ]),
      { "Crewname #07 (19xx)(Crewname).prg": "demo" },
    );
  });

  it("marks a hobbyist's numbered disks of copied games as pirate copies, and leaves a shop's compilation", () => {
    assert.deepEqual(
      judged([
        ["Jo's Collection - Disk 001 (19xx)(-).d64", ["Compilations", "Games"]],
        ["Jo's Collection - Disk 002 (19xx)(-).d64", null],
        ["Ten Great Hits (1986)(Acme).tap", ["Compilations", "Games"]],
      ]),
      { "Jo's Collection - Disk 001 (19xx)(-).d64": "pirate", "Jo's Collection - Disk 002 (19xx)(-).d64": "pirate" },
    );
  });

  it("goes by a publisher that makes no games, but not against another database's game of that title", () => {
    const rows: Row[] = [
      ["One (1988)(Crew).d64", ["Demos"]],
      ["Two (1988)(Crew).d64", ["Music"]],
      ["Three (1988)(Crew).d64", ["Demos"]],
      ["Four (1988)(Crew).d64", null],
      ["Star Miner (1988)(Crew).d64", null],
    ];
    assert.deepEqual(judged(rows, ["Star Miner"]), { "Four (1988)(Crew).d64": "demo" });
  });

  it("keeps a file with nothing said of it, one in a mixed collection, and one No-Intro names", () => {
    const same = sha1Of(98);
    assert.deepEqual(
      judged([
        ["Quiet Valley (1985)(Nobody).d64", null],
        ["Deep Cave (1985)(Nobody).d64", ["Collections", "Someone"]],
        ["Paint Shop (1985)(Nobody).d64", ["Applications"], "TOSEC", same],
        ["Paint Shop (Europe).d64", null, "NoIntros", same],
      ]),
      {},
    );
  });
});

describe("a build of the Commodore 64", () => {
  it("lists the game and keeps the magazine as a demo", async () => {
    const c64 = PINNED_PLATFORMS.find((platform) => platform.slug === "c64")!;
    const rows: Row[] = [
      ["Paper Moon (1990)(Someone).d64", ["Diskmags", "Scene"]],
      ["Paper Moon (1990)(Someone)[a].d64", null],
      ["Star Miner (1984)(Acme).d64", null],
    ];
    const build = new CatalogueBuild("2026-12-29T00:00:00Z");
    build.network[c64.url!] = { bytes: zipBuild(members(rows).map((member, at) => ({ name: `${at}.json`, data: utf8Encode(JSON.stringify(member)) }))) };
    for (const source of c64.also ?? []) {
      const empty = source.format === "xml" ? '<?xml version="1.0"?><softwarelist name="c64_cart"></softwarelist>' : 'clrmamepro (\n\tname "Commodore - 64"\n)\n';
      build.network[source.url] = { bytes: utf8Encode(empty) };
    }
    await build.platform("c64");
    const games = await build.store.games("c64", 0, 10);
    assert.deepEqual(games.map((game) => [game.title.split(" (")[0], game.kind ?? null]).sort(), [["Paper Moon", "demo"], ["Star Miner", null]]);
  });
});
