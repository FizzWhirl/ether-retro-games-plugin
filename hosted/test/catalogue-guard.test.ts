// The catalogue's regression guard (scripts/catalogue-guard.ts): what it counts in one build, and which
// falls between two builds stop a publish.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, mock } from "node:test";

import { acceptanceErrors, addCarriedOver, census, compare, headerCounts, holdPlatforms, isRegression, isRise, main, parseAcceptance, report, type Census } from "../scripts/catalogue-guard.ts";
import { packGames } from "../src/sources/games-codec.ts";
import type { StoredGame } from "../src/sources/store.ts";

const game = (id: number, title: string, sha1: string): StoredGame => ({
  id,
  title,
  parts: [{ rom: `${title}.bin`, size: 1, sha1, crc32: "00000000", region: "", revision: "" }],
});

/** A build of one platform on disk, as `build-catalogue.ts` writes it, with the files the census reads. */
function build(slug: string, games: StoredGame[], options: { header?: string; url?: string; library?: string[]; minerva?: string[] } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "guard-"));
  const shard = packGames(games);
  writeFileSync(join(dir, `${slug}.idx`), shard);
  writeFileSync(
    join(dir, `${slug}.meta.json`),
    JSON.stringify({
      meta: {
        slug,
        source: { url: options.url ?? "https://example.org/dump.zip", authority: "hasheous", license: "", header: options.header ?? "" },
        blob: { games: [[0, shard.length]], gamesPerShard: 256 },
      },
      ids: "",
    }),
  );
  const entry: Record<string, unknown> = { sha256: "", bytes: shard.length, games: games.length, records: games.length, metadata: { sha256: "", bytes: 0, games: games.length - 1 } };
  if (options.library !== undefined) {
    writeFileSync(join(dir, `${slug}.library.json`), JSON.stringify(options.library.map((sha1) => ["item", "file", 1, sha1])));
    entry.library = { sha256: "", bytes: 0, files: options.library.length };
  }
  if (options.minerva !== undefined) {
    writeFileSync(join(dir, `${slug}.minerva.json`), JSON.stringify(options.minerva.map((sha1) => ["No-Intro/set/", "file", 1, sha1])));
    entry.minerva = { sha256: "", bytes: 0, files: options.minerva.length };
  }
  writeFileSync(join(dir, "catalogue.json"), JSON.stringify({ version: 2, ingestFormat: 1, builtAt: "now", platforms: { [slug]: entry } }));
  return dir;
}

describe("the census of one build", () => {
  it("reads each DAT group's records from the source header, the source's own and those added", () => {
    assert.deepEqual(headerCounts("Hasheous - NoIntros 5322 + 7269 games from TOSEC 6488, En-ROMs 653, No-Intro 128, 1755 more good copies"), {
      "No-Intro": 5450,
      TOSEC: 6488,
      "En-ROMs": 653,
    });
    assert.deepEqual(headerCounts("SNK Neo-Geo cartridges"), {});
  });

  it("counts the games with a copy the catalogue names, by SHA-1, and the PSN packages", () => {
    const dir = build(
      "ps3",
      [game(1, "A", "a".repeat(40)), game(2, "B", "b".repeat(40)), game(3, "C (USA) (PSN)", "c".repeat(40)), game(4, "D", "d".repeat(40))],
      { header: "Hasheous - Redump 3", library: ["A".repeat(40)], minerva: ["b".repeat(40), "b".repeat(40)] },
    );
    const row = census(dir)!.ps3!;
    assert.equal(row.games, 4);
    assert.equal(row["with a named copy"], 3);
    assert.equal(row["Software Library"], 1);
    assert.equal(row["Minerva page SHA-1s"], 2);
    assert.equal(row.NoPayStation, 1);
    assert.equal(row.Redump, 3);
    assert.equal(row.metadata, 3);
  });

  it("counts every game of the Total DOS Collection's file list as TDC's", () => {
    const dir = build("dos", [game(1, "A", "a".repeat(40)), game(2, "B", "b".repeat(40))], {
      url: "https://archive.org/download/Total_DOS_Collection_Release_16_March_2019/x_files.xml",
    });
    assert.equal(census(dir)!.dos!.TDC, 2);
    assert.equal(census(dir)!.dos!["with a named copy"], 2);
  });

  it("answers null for a directory with no catalogue.json", () => {
    assert.equal(census(mkdtempSync(join(tmpdir(), "guard-"))), null);
  });
});

describe("a fall between two builds", () => {
  it("is a regression past 5% and 5 games, or past 50 games whatever its share", () => {
    assert.equal(isRegression(100, 95), false, "5 games is under the floor");
    assert.equal(isRegression(100, 94), true, "6 games, 6%");
    assert.equal(isRegression(1000, 951), false, "49 games, 4.9%");
    assert.equal(isRegression(100_000, 99_949), true, "51 games of a large platform");
    assert.equal(isRegression(3, 0), false, "a tiny platform losing 3");
    assert.equal(isRegression(10, 20), false, "a rise");
  });

  const before: Record<string, Census> = {
    gba: { games: 4900, "Minerva page SHA-1s": 4000, metadata: 4500 },
    ngc: { games: 2900, metadata: 2800 },
    sg1000: { games: 3 },
  };

  it("names the platform and the field that fell, and a platform gone", () => {
    const after: Record<string, Census> = { gba: { games: 4901, metadata: 4500 }, ngc: { games: 2899, metadata: 2700 } };
    const { failed, markdown } = report(compare(before, after), [], "catalogue-38");
    assert.deepEqual(
      failed.map((change) => `${change.slug} ${change.field}`),
      ["gba Minerva page SHA-1s", "ngc metadata", "sg1000 platform"],
    );
    assert.match(markdown, /\| gba \| Minerva page SHA-1s \| 4000 \| 0 \| -4000 \(-100\.0%\) \| \*\*drop\*\* \|/);
    assert.match(markdown, /\| sg1000 \| platform \| 3 \| {2}\| {2}\| \*\*gone\*\* \|/);
  });

  it("lets --accept-drop accept one field, or every drop of a platform", () => {
    const after: Record<string, Census> = { gba: { games: 4901, metadata: 4500 }, ngc: { games: 2000, metadata: 1900 } };
    const accepted = ["gba:Minerva page SHA-1s", "ngc", "sg1000"].map(parseAcceptance);
    const { failed, markdown } = report(compare(before, after, accepted), accepted, "catalogue-38");
    assert.deepEqual(failed, []);
    assert.match(markdown, /Accepted for this build: `gba:Minerva page SHA-1s`, `ngc`, `sg1000`/);
    assert.match(markdown, /\| ngc \| games \| 2900 \| 2000 \| -900 \(-31\.0%\) \| drop accepted \|/);
  });

  it("does not let one field's acceptance pass another field's drop", () => {
    const after: Record<string, Census> = { ...before, gba: { games: 4000, "Minerva page SHA-1s": 4000, metadata: 4500 } };
    const { failed } = report(compare(before, after, [parseAcceptance("gba:metadata")]), [], "catalogue-38");
    assert.deepEqual(failed.map((change) => `${change.slug} ${change.field}`), ["gba games"]);
  });

  it("shows a count it could not read without judging it", () => {
    const after: Record<string, Census> = { ...before, ngc: { games: 2900, metadata: 2800, "with a named copy": null } };
    const before2: Record<string, Census> = { ...before, ngc: { games: 2900, metadata: 2800, "with a named copy": 900 } };
    const changes = compare(before2, after);
    assert.deepEqual(changes.map((change) => [change.slug, change.field, change.regression]), [["ngc", "with a named copy", false]]);
  });
});

describe("a rise between two builds", () => {
  it("is judged for games, and for names that should not grow", () => {
    assert.equal(isRise(200, 260, "games"), true, "60 games, 30%");
    assert.equal(isRise(60_000, 60_900, "games"), false, "900 of a large platform");
    assert.equal(isRise(60_000, 61_100, "games"), true, "1,100 whatever the share");
    assert.equal(isRise(3, 672, "games under one name"), true);
    assert.equal(isRise(20, 21, "games under one name"), false);
    assert.equal(isRise(10, 20, "labels missing"), true);
    assert.equal(isRise(10, 200, "No-Intro"), false, "a source growing");
  });

  it("is counted from the titles, and not judged for a new platform", () => {
    const old = Array.from({ length: 40 }, (_, n) => game(n + 1, `Example ${n} (USA)`, String(n).padStart(40, "0")));
    const junk = Array.from({ length: 41 }, (_, n) => ({ ...game(100 + n, "Example", String(500 + n).padStart(40, "0")), parts: [{ ...game(1, "Example (Beta)", String(500 + n).padStart(40, "0")).parts[0]! }] }));
    const files = Array.from({ length: 10 }, (_, n) => game(200 + n, `example_disk1_0${n}.0`, String(600 + n).padStart(40, "0")));
    const [before, after] = [census(build("amiga", old))!, census(build("amiga", [...old, ...junk, ...files]))!];
    assert.deepEqual([after.amiga!["games under one name"], after.amiga!["labels missing"], after.amiga!["titles like file names"]], [41, 41, 10]);
    assert.deepEqual(compare(before, after).filter((change) => change.regression).map((change) => change.field), ["games", "games under one name", "labels missing", "titles like file names"]);
    assert.match(report(compare(before, after), [], "x").markdown, /\*\*rise\*\*/);
    assert.equal(compare({}, after).some((change) => change.regression), false);
  });
});

describe("a source that names its files another way", () => {
  const sha = (n: number) => String(n).padStart(40, "0");
  const old = Array.from({ length: 100 }, (_, n) => game(n + 1, `Example ${n} (USA)`, sha(n)));

  it("is caught by its files and regions carried over, though no game count moved", () => {
    const now = old.map((entry, n) => (n < 10 ? { ...entry, title: `Example ${n}` } : entry));
    // Ten more files joined into one entry as its other copies, and ten new ones listed beside them.
    now.splice(80, 10, ...Array.from({ length: 10 }, (_, n) => game(500 + n, `New ${n} (USA)`, sha(500 + n))));
    now[0]!.parts[0]!.altSha1 = Array.from({ length: 10 }, (_, n) => sha(80 + n));
    const [previous, next] = [build("gba", old), build("gba", now)];
    const [before, after] = [census(previous)!, census(next)!];
    addCarriedOver(previous, next, before, after);
    assert.deepEqual([after.gba!["files carried over"], after.gba!["regions carried over"]], [90, 80]);
    assert.deepEqual(compare(before, after).filter((change) => change.regression).map((change) => change.field), ["files carried over", "regions carried over"]);
  });

  it("is let through once those two drops are accepted by name", () => {
    const now = old.map((entry, n) => (n < 10 ? game(500 + n, `New ${n}`, sha(500 + n)) : entry));
    const dirs = [build("gba", old), build("gba", now)];
    for (const how of ["log", "error"] as const) mock.method(console, how, () => undefined);
    try {
      assert.equal(main(dirs), 1);
      assert.equal(main([...dirs, "--accept-drop", "gba:files carried over", "--accept-drop", "gba:regions carried over"]), 0);
    } finally {
      mock.restoreAll();
    }
  });

  it("does not mind a file joined as another copy of the same title", () => {
    const now = old.slice(0, 90).map((entry, n) => (n === 0 ? { ...entry, title: "Example 0 (USA)", parts: [{ ...entry.parts[0]!, altSha1: [sha(99)] }] } : entry));
    const was = old.map((entry, n) => (n === 99 ? { ...entry, title: "Example 0 (USA)" } : entry));
    const [previous, next] = [build("gba", was), build("gba", now)];
    const [before, after] = [census(previous)!, census(next)!];
    addCarriedOver(previous, next, before, after);
    assert.equal(after.gba!["files carried over"], 91);
  });

  it("does not mind a corrected checksum under the same file name", () => {
    const [previous, next] = [build("gba", old), build("gba", old.map((entry, n) => (n < 10 ? { ...entry, parts: [{ ...entry.parts[0]!, sha1: sha(700 + n) }] } : entry)))];
    const [before, after] = [census(previous)!, census(next)!];
    addCarriedOver(previous, next, before, after);
    assert.deepEqual([after.gba!["files carried over"], after.gba!["regions carried over"]], [100, 100]);
  });

  it("is held at its last build, files and entry", () => {
    const [previous, next] = [build("gba", old), build("gba", old.slice(0, 50), { library: [sha(1)] })];
    assert.deepEqual(holdPlatforms(previous, next, ["gba"]), { held: ["gba"], refused: [] });
    assert.equal(census(next)!.gba!.games, 100);
    assert.equal(readFileSync(join(next, "gba.idx"), "utf8"), readFileSync(join(previous, "gba.idx"), "utf8"));
    assert.equal(census(next)!.gba!["Software Library"], undefined);
  });

  it("is held with the platform that took one of its ids", () => {
    const both = (gb: number[], gba: number[]): string => {
      const dir = build("gb", old);
      const index = JSON.parse(readFileSync(join(dir, "catalogue.json"), "utf8"));
      for (const [slug, ids] of [["gb", gb], ["gba", gba], ["nes", [9]]] as const) {
        writeFileSync(join(dir, `${slug}.meta.json`), JSON.stringify({ meta: { slug }, ids: Buffer.from(new Uint32Array(ids).buffer).toString("base64") }));
        index.platforms[slug] = { ...index.platforms.gb };
      }
      writeFileSync(join(dir, "catalogue.json"), JSON.stringify(index));
      return dir;
    };
    const [previous, next] = [both([1], [2, 3]), both([1, 3], [2])];
    assert.deepEqual(holdPlatforms(previous, next, ["gba"]), { held: ["gba", "gb"], refused: [] });
    assert.equal(readFileSync(join(next, "gb.meta.json"), "utf8"), readFileSync(join(previous, "gb.meta.json"), "utf8"));
  });

  it("cannot be held at a build of another import format", () => {
    const [previous, next] = [build("gba", old), build("gba", old.slice(0, 50))];
    const index = JSON.parse(readFileSync(join(next, "catalogue.json"), "utf8"));
    writeFileSync(join(next, "catalogue.json"), JSON.stringify({ ...index, ingestFormat: 2 }));
    assert.deepEqual(holdPlatforms(previous, next, ["gba"]), { held: [], refused: ["gba"] });
  });
});

describe("an --accept-drop that names nothing", () => {
  const before: Record<string, Census> = { dc: { games: 1500, Redump: 1400, metadata: 1300 }, gba: { games: 4900, metadata: 4500 } };
  const after: Record<string, Census> = { dc: { games: 1400, Redump: 1300, metadata: 1300 } };

  it("passes a slug of the build or the baseline, and a field the guard reports for it", () => {
    const accepted = ["dc", "dc:Redump", "gba", "gba:platform", "gba:metadata"].map(parseAcceptance);
    assert.deepEqual(acceptanceErrors(accepted, before, after), []);
    assert.deepEqual(acceptanceErrors([parseAcceptance("dc")], null, after), [], "no baseline: the build's slugs alone");
  });

  it("refuses a slug no platform has, naming the slug the name or alias resolves to", () => {
    const [error] = acceptanceErrors([parseAcceptance("dreamcast")], before, after);
    assert.match(error!, /`dreamcast` is not a platform of this build or the baseline/);
    assert.match(error!, /did you mean `dc`/);
  });

  it("suggests slugs a typo away", () => {
    const [error] = acceptanceErrors([parseAcceptance("gbaa")], before, after);
    assert.match(error!, /did you mean `gba`/);
  });

  it("refuses a field the guard does not report for that platform, listing the ones it does", () => {
    const errors = acceptanceErrors(["dc:redump", "dc:NoPayStation", "gba:Minerva"].map(parseAcceptance), before, after);
    assert.equal(errors.length, 3);
    assert.match(errors[0]!, /`dc:redump`: `redump` is not a field the guard reports for dc; did you mean `Redump`/);
    assert.match(errors[1]!, /fields: games, Redump, metadata, platform/);
    assert.match(errors[2]!, /fields: games, metadata, platform/);
  });
});
