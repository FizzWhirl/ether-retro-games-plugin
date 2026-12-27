// The r-Roms indexer: the generator's extraction rules, run in the plugin.
//
// Each rule below was measured when `scripts/emit_community.py` produced the bundled snapshot this
// replaced, and the port was checked live against that snapshot (309 sets; none lost). These tests
// pin the rules offline, so a change to one fails here instead of silently dropping sets.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PAGES,
  RRomsIndexer,
  extractPage,
  mapLabel,
  minervaSet,
  normalise,
  platformKeys,
  readyRRoms,
  repairRRoms,
  rromsSelfCheck,
} from "../src/sources/rroms.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { trustedSets } from "../src/sources/trusted.ts";

const row = (label: string, ...links: string[]) =>
  `<TableRow><TableCell>${label}</TableCell><TableCell>${links.map((href) => `<a href="${href}">x</a>`).join(" ")}</TableCell></TableRow>`;

const KEYS = platformKeys();

describe("the hand-written tables", () => {
  it("name only real platforms", () => {
    // The generator refused to run on a typo; the port fails the suite instead.
    assert.deepEqual(rromsSelfCheck(), []);
  });
});

describe("attributing a set to a platform", () => {
  it("puts every row of a dedicated page under that page's console", () => {
    const sets = extractPage("Sony/sony-playstation-2", row("Anything at all", "https://archive.org/details/ps2-redump-example-1"), KEYS, new Set());
    assert.deepEqual(sets.map((set) => [set.slug, set.host, set.id]), [["ps2", "archive_org", "ps2-redump-example-1"]]);
  });

  it("attributes a mixed page's row by its name, including the measured aliases", () => {
    const page = [
      row("Panasonic - 3DO Interactive Multiplayer", "https://archive.org/details/example_3do"),
      row("NEC - PC-FX & PC-FXGA", "https://archive.org/details/example_pc-fx"),
      row("Something nobody makes", "https://archive.org/details/mystery"),
    ].join("\n");
    const sets = extractPage("Retro & Arcade/retro-games", page, KEYS, new Set());
    assert.deepEqual(sets.map((set) => set.slug), ["3do", "pc-fx"], "an unnameable row is skipped, not guessed");
  });

  it("never files an Xbox 360 set under the original Xbox", () => {
    assert.equal(mapLabel("Microsoft - Xbox 360", KEYS), null);
  });

  it("strips the authority and packaging words two spellings disagree on", () => {
    assert.equal(normalise("Redump - Nintendo - GameCube (America)"), normalise("Nintendo - GameCube - NKit RVZ [zstd-19-128k]"));
  });

  it("gives one archive.org item to every platform whose row names it", () => {
    // `example-ni-roms` holds a No-Intro folder per console. The generator's global dedupe gave it to the
    // first page only, which lost 9 platform links when measured.
    const seen = new Set<string>();
    const page = [
      row("Atari - 2600", "https://archive.org/details/example-ni-roms"),
      row("Sega - Game Gear", "https://archive.org/details/example-ni-roms"),
    ].join("\n");
    const sets = extractPage("Retro & Arcade/retro-games", page, KEYS, seen);
    assert.deepEqual(sets.map((set) => set.slug).sort(), ["atari2600", "gamegear"]);
  });

  it("gives a TOSEC-ISO item to each platform it holds a folder of, each set reading that folder alone", () => {
    const page = [
      row("[TOSEC-ISO] Sega Part 1", "https://archive.org/download/example-tosec-iso-sega"),
      row("[TOSEC-ISO] Sega Part 2", "https://archive.org/download/example-tosec-iso-sega-part2"),
      row("[TOSEC-ISO] NEC", "https://archive.org/download/example-tosec-iso-nec"),
      row("[TOSEC-ISO] 3DO", "https://archive.org/download/example-tosec-iso-3do"),
      row("[TOSEC-ISO] Sinclair", "https://archive.org/download/example-tosec-iso-sinclair"),
    ].join("\n");
    const sets = extractPage("Miscellaneous/rom-sets", page, KEYS, new Set());
    assert.deepEqual(
      sets.map((set) => [set.id, set.slug, set.folder ?? null]),
      [
        ["example-tosec-iso-sega", "segacd", "Mega-CD & Sega CD/"],
        ["example-tosec-iso-sega", "saturn", "Saturn/"],
        ["example-tosec-iso-sega", "dc", "Dreamcast/"],
        ["example-tosec-iso-sega-part2", "segacd", "Mega-CD & Sega CD/"],
        ["example-tosec-iso-sega-part2", "saturn", "Saturn/"],
        ["example-tosec-iso-sega-part2", "dc", "Dreamcast/"],
        ["example-tosec-iso-nec", "turbografx-cd", "PC-Engine CD & TurboGrafx-16 CD/"],
        ["example-tosec-iso-nec", "pc-fx", "PC-FX/"],
        ["example-tosec-iso-3do", "3do", null],
      ],
      "a row that names its system is read whole; a maker with no folder here is skipped",
    );
  });

  it("names a franchise row's platform from its parenthesised tag", () => {
    const page = [
      row("Persona 5 (PS3) (USA)", "https://archive.org/download/example_playstation3_part1/Persona%205%20%28USA%29.iso"),
      row("Pokemon Red (GB) (USA)", "https://archive.org/download/example_collection/pkmn%20collection/GB/Pokemon.zip"),
      row("Persona 2: Innocent Sin (USA/Japan)", "https://archive.org/download/example_playstation_part4/x.zip"),
    ].join("\n");
    const sets = extractPage("Populars/persona", page, KEYS, new Set());
    assert.deepEqual(sets.map((set) => [set.id, set.slug]), [["example_playstation3_part1", "ps3"], ["example_collection", "gb"]]);
    assert.deepEqual(extractPage("Retro & Arcade/retro-games", row("Persona 5 (PS3) (USA)", "https://archive.org/download/x"), KEYS, new Set()), [], "only on a franchise page");
  });

  it("matches the aliases whose spelling normalising changes", () => {
    for (const [label, slug] of [
      ["pcecd-chd-zstd", "turbografx-cd"],
      ["ngcd-chd-zstd", "neo-geo-cd"],
      ["3do-chd-zstd", "3do"],
      ["Sega Model 3 ROMs", "arcade"],
    ]) assert.equal(mapLabel(label!, KEYS), slug, label);
  });
});

describe("minerva set paths", () => {
  it("decodes the HTML entity before the percent escapes", () => {
    // Taking only the percent decoding produced `NEC - PC-FX &amp; PC-FXGA`, which answers 404.
    assert.equal(
      minervaSet("Redump/NEC%20-%20PC-FX%20&amp;%20PC-FXGA/"),
      "Redump/NEC - PC-FX & PC-FXGA/",
    );
  });

  it("reduces a link to a file inside a set to the set", () => {
    assert.equal(minervaSet("Redump/Sony%20-%20PlayStation%203/Persona%205%20(USA).zip"), "Redump/Sony - PlayStation 3/");
  });

  it("applies the measured renames where the megathread's path 404s", () => {
    assert.equal(minervaSet("No-Intro/Atari%20-%202600/"), "No-Intro/Atari - Atari 2600/");
  });

  it("keeps an Internet Archive mirror as the folder the link names", () => {
    // Measured 2026-12-18: these list their files now (the Wii U WUA set, whose archive.org item is dark).
    assert.equal(
      minervaSet("Internet%20Archive/teamgt19/nintendo-wii-u-usa-full-set-wua-format-embedded-dlc-updates/"),
      "Internet Archive/teamgt19/nintendo-wii-u-usa-full-set-wua-format-embedded-dlc-updates/",
    );
    // A folder inside the item is the set: the item's own listing holds only that folder.
    assert.equal(minervaSet("Internet%20Archive/uploader/chd_segacd_example/CHD-NTSC"), "Internet Archive/uploader/chd_segacd_example/CHD-NTSC/");
    // A link to one file names its folder.
    assert.equal(minervaSet("Internet%20Archive/uploader/collection/3DS/Game%20(USA).7z"), "Internet Archive/uploader/collection/3DS/");
  });

  it("refuses a mirror path that names no item", () => {
    assert.equal(minervaSet("Internet%20Archive/uploader/"), null);
    assert.equal(minervaSet("Internet%20Archive/uploader/file.7z"), null);
  });

  it("files a mirror on a mixed page by its item, not its uploader", () => {
    const page = row("Sony - PlayStation", "https://minerva-archive.org/browse/Internet%20Archive/uploader/example_psx_chd/CHD-USA");
    const sets = extractPage("Retro & Arcade/retro-games", page, KEYS, new Set());
    // `example_psx_chd` names no platform by itself and `uploader` is not one; the row's label does.
    assert.deepEqual(sets.map((set) => [set.slug, set.id]), [["psx", "Internet Archive/uploader/example_psx_chd/CHD-USA/"]]);
  });

  it("names the platform from the set's own folder, not the row's game title", () => {
    const page = row("Persona 3 PorTable (PSP) (USA)", "https://minerva-archive.org/browse/Redump/Sony%20-%20PlayStation%20Portable/x.zip");
    const sets = extractPage("Populars/persona", page, KEYS, new Set());
    assert.deepEqual(sets.map((set) => [set.slug, set.id]), [["psp", "Redump/Sony - PlayStation Portable/"]]);
  });
});

describe("the stored index", () => {
  /** A host serving one r-Roms page, with every other page answering `status`. */
  function hostServing(page: string, body: string, status = 404): MemoryHost {
    const host = new MemoryHost();
    host.http.fetch = async (request) =>
      request.url.includes(encodeURIComponent(page.split("/")[1]!))
        ? { status: 200, headers: {}, body }
        : { status, headers: {}, body: "" };
    return host;
  }

  it("is built from every page and answered per platform with no network", async () => {
    const host = hostServing("Sony/sony-playstation-2", row("PS2", "https://archive.org/details/ps2-example-1"));
    const built = await new RRomsIndexer(host).build();
    assert.equal(built.sets, 1);
    assert.equal(built.pages + built.unreadable.length, PAGES.length);

    host.http.fetch = async () => {
      throw new Error("no network on the lookup path");
    };
    const fresh = new RRomsIndexer(host);
    assert.deepEqual((await fresh.setsFor("ps2")).map((set) => set.id), ["ps2-example-1"]);
    assert.deepEqual(await fresh.setsFor("ps2", "minerva"), []);
  });

  it("never names an encrypted 3DS set, which Azahar refuses, so the decrypted one is the trusted set (#45)", async () => {
    const page =
      row("3DS-Main - Encrypted (Part 1)", "https://archive.org/details/3ds-example-encrypted") +
      row("3DS No-Intro Individual Games", "https://archive.org/details/3ds-example-decrypted") +
      row("Nintendo - Nintendo 3DS (Encrypted)", "https://minerva-archive.org/browse/No-Intro/Nintendo%20-%20Nintendo%203DS%20(Encrypted)/") +
      row("Nintendo - Nintendo 3DS (Decrypted)", "https://minerva-archive.org/browse/No-Intro/Nintendo%20-%20Nintendo%203DS%20(Decrypted)/");
    const host = hostServing("Nintendo/nintendo-3ds", page);
    await new RRomsIndexer(host).build();
    assert.deepEqual((await new RRomsIndexer(host).setsFor("3ds")).map((set) => set.id), [
      "3ds-example-decrypted",
      "No-Intro/Nintendo - Nintendo 3DS (Decrypted)/",
    ]);
    assert.deepEqual([...(await trustedSets(host, "3ds"))], ["3ds-example-decrypted", "No-Intro/Nintendo - Nintendo 3DS (Decrypted)/"]);
  });

  it("keeps a page's previous entries when that page cannot be read", async () => {
    const host = hostServing("Sony/sony-playstation-2", row("PS2", "https://archive.org/details/ps2-example-1"));
    await new RRomsIndexer(host).build();
    host.http.fetch = async () => ({ status: 503, headers: {}, body: "" });
    const rebuilt = await new RRomsIndexer(host).build();
    assert.equal(rebuilt.pages, 0);
    assert.deepEqual((await new RRomsIndexer(host).setsFor("ps2")).map((set) => set.id), ["ps2-example-1"]);
  });

  it("rebuilds only when missing or a week old", async () => {
    const host = hostServing("Sony/sony-playstation-2", row("PS2", "https://archive.org/details/ps2-example-1"));
    let now = 1_000_000;
    assert.notEqual(await new RRomsIndexer(host, { now: () => now }).ensure(), null, "missing, so built");
    assert.equal(await new RRomsIndexer(host, { now: () => now }).ensure(), null, "fresh, so left alone");
    now += 8 * 24 * 60 * 60 * 1000;
    assert.notEqual(await new RRomsIndexer(host, { now: () => now }).ensure(), null, "a week old, so rebuilt");
  });

  it("is rebuilt by maintenance when the stored one was evicted, so Minerva finds sets again", async () => {
    const host = hostServing("Sony/sony-playstation-2", row("PS2", "https://archive.org/details/ps2-example-1"));
    await new RRomsIndexer(host).build();
    assert.equal(await repairRRoms(host, true), null, "readable: left alone");
    // Evicted: the pointer names a blob the cache no longer holds.
    await host.kv.put("rroms:v2:index", "blob:" + "0".repeat(64));
    assert.match((await repairRRoms(host, true)) ?? "", /could not be read/);
    assert.deepEqual((await new RRomsIndexer(host).setsFor("ps2")).map((set) => set.id), ["ps2-example-1"]);
    assert.equal(await repairRRoms(new MemoryHost(), true), null, "never built: left to the first set index");
  });

  it("is not used at all when the operator turned r-Roms off", async () => {
    assert.equal(await readyRRoms(new MemoryHost(), false), undefined);
  });
});
