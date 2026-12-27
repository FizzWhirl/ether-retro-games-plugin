// What the upstream drift check (scripts/upstream-drift.ts) reads off a Minerva page, pinned on the
// saved pages it compares the live ones with: these shapes are what the plugin's Minerva code assumes.
// A change to one of them is a change to what the plugin depends on, so it is made here on purpose,
// with the fixture saved again from the live page.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  LISTINGS,
  ROM_JSON_FIXTURE,
  ROM_PAGE_FIXTURE,
  apiLines,
  differences,
  driftMark,
  listingShape,
  outline,
  romJsonShape,
  romPageShape,
} from "../scripts/upstream-drift.ts";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const LISTING = {
  "entries parse": "yes",
  "entry markup": "div class,data-file; link draggable,href",
  "data-file": "the link text lower-cased",
  "link text": "the file name",
  "parsed names": "the link text, case kept",
  "size spelling": "N <unit>",
  "sizes parse": "every entry",
  "file page ids": "every entry",
};

describe("the saved Minerva pages", () => {
  it("are listings the parser reads: names from the link text, case kept, and sizes and page ids", () => {
    const magnet = {
      "No-Intro listing": "not on the listing (read from a file page)",
      "Redump listing": "not on the listing (read from a file page)",
      // A mirror's rows still carry the uploader's magnet.
      "Internet Archive mirror": "on the listing",
    };
    for (const listing of LISTINGS) {
      assert.deepEqual(listingShape(fixture(listing.fixture)), { ...LISTING, magnet: magnet[listing.name] }, listing.name);
    }
  });

  it("is a file page naming its digests, its torrent and the so= that selects it", () => {
    assert.deepEqual(romPageShape(fixture(ROM_PAGE_FIXTURE)), {
      "rom-data": "JSON",
      "rom-data fields":
        "id: number, file_name: string, full_path: string, size: number, sha1: string, crc32: string, so_id: number, torrents: string, magnet: string",
      digests: "name, size, SHA-1, CRC-32, torrent index",
      torrent: "Minerva_Myrient_v0.3/<Minerva_Myrient - set>.torrent",
      magnet: 'btih of 40 hex, dn "Minerva_Myrient"',
      "magnet link so=": "the file's so_id",
    });
  });

  it("is the same file's JSON, naming the page's torrent, so= and size", () => {
    assert.deepEqual(romJsonShape(fixture(ROM_JSON_FIXTURE), fixture(ROM_PAGE_FIXTURE)), {
      json: "JSON",
      fields: "id: number, name: string, fullPath: string, size: number, magnet: string",
      magnet: 'btih of 40 hex, dn "Minerva_Myrient"',
      torrent: "the file page's",
      "so=": "the file page's so_id",
      size: "the file page's",
    });
  });
});

describe("a changed Minerva page", () => {
  const listing = fixture(LISTINGS[0].fixture);
  const saved = listingShape(listing);
  const fields = (changed: string): string[] => differences(saved, listingShape(changed)).map((diff) => diff.field);

  it("names data-file when it stops being the lower-cased name", () => {
    const kept = listing.replace(/data-file="([^"]*)"([\s\S]*?draggable="false">)([^<]*)</g, (_, _name, between: string, text: string) => `data-file="${text}"${between}${text}<`);
    assert.deepEqual(fields(kept), ["data-file"]);
  });

  it("names the link text when a row's link holds an icon instead of the name", () => {
    const icons = listing.replace(/(<a href="\/rom\?id=\d+" draggable="false">)[^<]*</g, "$1&#128190;<");
    assert.ok(fields(icons).includes("link text"));
    assert.ok(fields(icons).includes("data-file"));
  });

  it("names the size spelling and sizes when sizes are no longer readable", () => {
    const sizes = listing.replace(/<span>[\d.]+ [KMG]B<\/span>/g, "<span>about a floppy</span>");
    assert.deepEqual(fields(sizes), ["size spelling", "sizes parse"]);
  });

  it("names entries when no row parses", () => {
    assert.ok(fields(listing.replace(/class="file-row"/g, 'class="row"')).includes("entries parse"));
  });

  it("names the digests when a file page stops carrying its SHA-1", () => {
    const page = fixture(ROM_PAGE_FIXTURE);
    const changed = page.replace(/"sha1":"[0-9a-f]+",/, "");
    assert.deepEqual(
      differences(romPageShape(page), romPageShape(changed)).map((diff) => diff.field),
      // The so= is compared with the digests' torrent index, which is no longer read either.
      ["rom-data fields", "digests", "magnet link so="],
    );
  });

  it("names so= when the JSON's magnet selects another file", () => {
    const page = fixture(ROM_PAGE_FIXTURE);
    const json = fixture(ROM_JSON_FIXTURE);
    assert.deepEqual(
      differences(romJsonShape(json, page), romJsonShape(json.replace("&so=1&", "&so=7&"), page)),
      [{ field: "so=", expected: "the file page's so_id", live: "7, not the file page's so_id" }],
    );
  });
});

describe("a page's outline", () => {
  it("shows the tags a parser keys on, and nothing the page says", () => {
    const listing = outline(fixture(LISTINGS[0].fixture));
    assert.ok(listing.some((line) => /^\d+ x <div class="file-row" data-file="…">$/.test(line)), listing.join("\n"));
    assert.ok(listing.some((line) => /^\d+ x <a href="\/rom\?id=…" draggable="false">$/.test(line)), listing.join("\n"));
    assert.ok(!listing.join("\n").toLowerCase().includes("virtual boy"));
    const page = outline(fixture(ROM_PAGE_FIXTURE));
    assert.match(page[page.length - 1]!, /^rom-data: .*sha1: string/);
    assert.ok(!page.join("\n").includes("btih"));
  });
});

describe("the mark that says which drift a report is about", () => {
  const check = (field: string, live: string) => ({ section: "r-Roms", name: "megathread", expected: { [field]: "at least 188" }, live: { [field]: live } });

  it("is the same while the same field differs, and another when another does", () => {
    assert.equal(driftMark([check("archive.org sets", "12")]), driftMark([check("archive.org sets", "40")]));
    assert.notEqual(driftMark([check("archive.org sets", "12")]), driftMark([check("pages", "not read: nes")]));
  });
});

describe("a release's API lines", () => {
  it("reads a reformatted route as unchanged, and a new field or route as new", () => {
    const patch = [
      "@@ -1,3 +1,6 @@",
      '-@router.get("/roms/{id}")',
      "+@router.get(",
      '+    "/roms/{id}",',
      "+    request: Request,",
      '+@router.get("/roms/{id}/notes")',
      "-    name: str",
      "+    name: str | None",
      "+    is_metadata_only: bool = False",
    ].join("\n");
    assert.deepEqual(apiLines(patch, /^[+-](?:\s*@router\.\w+|\s*"\/[^"]*"|\s{4}[a-z_][a-z0-9_]*\s*:\s*\S)/), [
      '+ route "/roms/{id}/notes"',
      "- name: str",
      "+ name: str | None",
      "+ is_metadata_only: bool = False",
    ]);
  });
});
