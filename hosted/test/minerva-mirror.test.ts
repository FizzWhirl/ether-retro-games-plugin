// Minerva's `Internet Archive/<uploader>/<item>/` mirrors, and the Wii U WUA set the r-Roms megathread
// links there (measured 2026-12-18; owner's decision on Wii U the same day). The listing is a saved
// page (`fixtures/minerva-wiiu-wua-listing.html`: its head, script and five of its rows, with invented
// names, ids and hashes).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { configure } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import {
  MinervaProvider,
  clearStoredIndexes,
  confidentLoose,
  wbfsName,
  wiiRegion,
  parseListing,
  wholeArchiveFor,
} from "../src/providers/minerva.ts";
import { debridWholeSource, torrentFile, withFileDigest, type DebridCopy } from "../src/sources/debrid-whole.ts";
import { romPageDigests } from "../src/sources/minerva-page.ts";
import { QUICKER_SOURCE } from "../src/sources/ticket-scope.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { clearReleaseFilesMemo } from "../src/sources/release-files.ts";
import type { Game } from "../src/catalogue.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { rommClient } from "../src/testing/romm-client.ts";
import { bencode } from "./bencode.ts";

const PAGE = readFileSync(new URL("./fixtures/minerva-wiiu-wua-listing.html", import.meta.url), "utf8");
const CDN = "No-Intro/Nintendo - Wii U (Digital) (CDN)/";
const SET = "Internet Archive/teamgt19/nintendo-wii-u-usa-full-set-wua-format-embedded-dlc-updates/";
const HASH = "1123456789abcdef0123456789abcdef01234567";
const LEGENDS = { name: "Example Legends (USA).wua", id: 9000012, length: 9_000_000_000, so: 1234, sha1: "a1b2c3d4e5a1b2c3d4e5a1b2c3d4e5a1b2c3d4e5" };
const TIME = { name: "Example Quest Explore the Cavern Because I Don't Know! (USA) (DLC) (v16).wua", id: 9000013, length: 975_000_000 };
const ZUMBA = { name: "Sample Fitness World Party (USA) (v16).wua", id: 9000015, length: 12_900_000_000 };
const THUMB_ID = 9000011;
const TORRENT_PATH = "Minerva_Myrient_v0.3/Minerva_Myrient - Internet Archive - teamgt19.torrent";

/** A file page's `rom-data`, with the fields measured on a live one (its description left out). */
function romPage(fields: Record<string, unknown>): string {
  return `<html><head><script id="rom-data" type="application/json">${JSON.stringify(fields)}</script></head><body></body></html>`;
}
const LEGENDS_PAGE = romPage({
  id: LEGENDS.id,
  full_path: `./${SET}${LEGENDS.name}`,
  file_name: LEGENDS.name,
  size: LEGENDS.length,
  md5: "0123456789abcdef0123456789abcdef",
  sha1: LEGENDS.sha1,
  crc32: "0badf00d",
  torrents: TORRENT_PATH,
  so_id: LEGENDS.so,
  magnet: `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient`,
});

describe("an Internet Archive mirror's listing (the Wii U WUA set, saved 2026-12-18)", () => {
  it("names each file as its link spells it, the torrent's case, not the lower-cased data-name", () => {
    const names = parseListing(PAGE).files.map((file) => file.name);
    assert.deepEqual(names, [LEGENDS.name, TIME.name, ZUMBA.name]);
  });

  it("leaves out the item's own files and its folders", () => {
    // `__ia_thumb.jpg` and `<item>_files.xml` are archive.org's housekeeping; `Europe/` is a folder.
    const names = parseListing(PAGE).files.map((file) => file.name);
    assert.ok(!names.some((name) => /__ia_thumb|_files\.xml|Europe/.test(name)));
  });

  it("keeps each file's page id, and finds the set's magnet on the folder's button", () => {
    const parsed = parseListing(PAGE);
    assert.deepEqual(parsed.files.map((file) => file.id), [LEGENDS.id, TIME.id, ZUMBA.id]);
    assert.deepEqual(parsed.infoHashes, [HASH.toUpperCase()]);
    assert.equal(parsed.romId, THUMB_ID, "the first file page, which names the torrent");
  });

  it("refuses a mirror that lists only the item's own files, as an empty listing", async () => {
    const empty = PAGE.replace(/<div class="entry" data-name="(?:example|sample)[\s\S]*?<\/div>/g, "");
    assert.equal(parseListing(empty).files.length, 0);
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 200, headers: {}, body: empty });
    const built = await new MinervaProvider(host, { platformSets: { wiiu: SET } }).build("wiiu", [SET]);
    assert.equal(built.index.files.length, 0);
    assert.match(built.reasons.join(" "), /listed no files/);
  });
});

describe("a Minerva file page's own digests", () => {
  it("reads the file's exact size, SHA-1 and torrent index", () => {
    assert.deepEqual(romPageDigests(LEGENDS_PAGE), { name: LEGENDS.name, size: LEGENDS.length, sha1: LEGENDS.sha1, crc32: "0badf00d", index: LEGENDS.so });
  });

  it("is null for a page that names no SHA-1", () => {
    assert.equal(romPageDigests(romPage({ file_name: "x.wua", size: 10 })), null);
    assert.equal(romPageDigests("<html></html>"), null);
  });
});

describe("selecting a mirror's file in the uploader's torrent", () => {
  it("names the file by its path, since the torrent holds every item of the uploader", () => {
    assert.equal(torrentFile({ set: SET, name: LEGENDS.name }), `${SET}${LEGENDS.name}`);
    assert.equal(torrentFile({ set: "No-Intro/Nintendo - Virtual Boy/", name: "a.zip" }), "a.zip", "a DAT set as before");
  });
});

describe("a WUA confidently the catalogue's game", () => {
  const usa = (title: string, rom = `${title}.iso`) => ({ title, rom, platformSlug: "wiiu" });

  it("ignores what the WUA bundles: its DLC and its update's version", () => {
    assert.equal(confidentLoose(usa("Example Legends (USA)"), LEGENDS.name), null);
    assert.equal(confidentLoose(usa("Example Quest - Explore the Cavern Because I Don't Know! (USA)"), TIME.name), null);
    assert.equal(confidentLoose(usa("Kirby and the Rainbow Curse (USA)", "Kirby and the Rainbow Curse (USA) (En,Fr,Es).iso"), "Kirby and the Rainbow Curse (USA).wua"), null);
  });

  it("folds the title's case and punctuation, and takes every disc revision: the WUA carries the newest update", () => {
    assert.equal(confidentLoose(usa("Super Mario 3D World (USA) (En,Fr,Es) (Rev 2)"), "SUPER MARIO 3D WORLD (USA).wua"), null);
    assert.equal(confidentLoose(usa("Transformers - Rise of the Dark Spark (USA)"), "TRANSFORMERS Rise of the Dark Spark (USA).wua"), null);
    assert.equal(confidentLoose(usa("Pikmin 3 (USA)", "Pikmin 3 (USA) (Rev 1).iso"), "PIKMIN 3 (USA) (DLC) (v96).wua"), null);
  });

  it("finds a WUA under the catalogue's title alone, which names languages the WUA does not", () => {
    const file = { set: SET, name: "SUPER MARIO 3D WORLD (USA).wua", size: 1_900_000_000, exact: true as const, key: "", id: 1 };
    const index = { platformSlug: "wiiu", sets: [{ path: SET, magnet: "m", infoHashes: [HASH], files: 1 }], files: [file], unreadable: [], attempted: [SET], builtAt: "" };
    const found = wholeArchiveFor(index, { title: "Super Mario 3D World (USA) (En,Fr,Es)", rom: "Super Mario 3D World (USA) (En,Fr,Es).iso", platformSlug: "wiiu" }, new Set([SET]));
    assert.equal(found?.name, file.name);
  });

  it("puts Redump's trailing article first, as the set names the title", () => {
    const rom = "Legend of Zelda, The - The Wind Waker HD (USA, Asia) (En,Fr,Es).iso";
    assert.equal(confidentLoose(usa("Legend of Zelda, The - The Wind Waker HD (USA)", rom), "The Legend of Zelda - The Wind Waker HD (USA).wua"), null);
  });

  it("takes the WUA over the catalogue's own No-Intro ZIP when only a loose file will do", () => {
    const wua = { set: SET, name: "The Legend of Zelda - The Wind Waker HD (USA).wua", size: 1_489_764_491, exact: true as const, key: "the legend of zelda the wind waker hd wua", id: 1 };
    const zip = { set: CDN, name: "Legend of Zelda, The - The Wind Waker HD (USA) (En,Fr,Es).zip", size: 1_850_125_845, exact: true as const, key: "legend of zelda the the wind waker hd en fr es", id: 2 };
    const index = { platformSlug: "wiiu", sets: [SET, CDN].map((path) => ({ path, magnet: "m", infoHashes: [HASH], files: 1 })), files: [wua, zip], unreadable: [], attempted: [SET, CDN], builtAt: "" };
    const game = { title: "The Legend of Zelda: The Wind Waker HD (USA)", rom: `${zip.name}`, platformSlug: "wiiu" };
    assert.equal(wholeArchiveFor(index, game, new Set([SET, CDN]))?.name, zip.name);
    assert.equal(wholeArchiveFor(index, game, new Set([SET, CDN]), { looseOnly: true })?.name, wua.name);
  });

  it("refuses another region, another game and another kind of release", () => {
    assert.notEqual(confidentLoose(usa("Example Legends (Europe)"), LEGENDS.name), null);
    assert.notEqual(confidentLoose(usa("Sample Fitness World Party (USA)"), LEGENDS.name), null);
    assert.notEqual(confidentLoose(usa("Example Legends (USA)"), "Example Legends (USA) (Beta).wua"), null);
  });
});

describe("the debrid's copy of a WUA", () => {
  const copy: DebridCopy = { set: SET, name: LEGENDS.name, size: LEGENDS.length, infoHash: HASH.toUpperCase(), magnet: `magnet:?xt=urn:btih:${HASH}`, fileCount: 3, id: LEGENDS.id };

  it("is served loose, by its path, cached-only, with its size and Minerva's SHA-1 declared", () => {
    const source = debridWholeSource({ ...copy, sha1: LEGENDS.sha1 }, "x", "label");
    assert.equal(source.mime, "application/octet-stream", "a WUA is no archive Ether should open");
    assert.equal(source.size, LEGENDS.length);
    assert.deepEqual(source.sha1s, [LEGENDS.sha1]);
    assert.equal(source.release?.file, `${SET}${LEGENDS.name}`);
    assert.equal(source.release?.cachedOnly, true);
    assert.equal((source as unknown as Record<string, unknown>).container, undefined);
  });

  it("takes Minerva's SHA-1 from the file's page, and refuses a page naming another size", async () => {
    const host = new MemoryHost({ network: { [`https://minerva-archive.org/rom?id=${LEGENDS.id}`]: { bytes: utf8Encode(LEGENDS_PAGE), contentType: "text/html" } } });
    assert.equal((await withFileDigest(host, copy))?.sha1, LEGENDS.sha1);
    assert.equal(await withFileDigest(host, { ...copy, size: copy.size - 1 }), null, "truncated or substituted: not the listed file");
    const unread = new MemoryHost();
    assert.deepEqual(await withFileDigest(unread, copy), copy, "unread: its size alone is declared, as before");
  });
});

describe("a loose file served on the SHA-1 its Minerva page names", () => {
  // The measured shape: Ghostware's European GameCube ISOs are Redump's dumps, often named without a region.
  const GC_SET = "Internet Archive/kodi_amp_spmc_canada/EuropeanGamecubeCollectionByGhostware/";
  const ISO = { name: "Evolution Skateboarding.iso", id: 2252001, size: 1_459_978_240, sha1: "a177e4d1918a7e9cb54f008459cb4fa02a988788" };
  const row = `<div class="entry" data-name="${ISO.name.toLowerCase()}"><a href="/rom?id=${ISO.id}" draggable="false">${ISO.name}</a><span>1.36 GB</span>
<a href="javascript:void(0)" class="magnet-link-btn" data-magnet="magnet:?xt=urn:btih:${"a".repeat(40)}&amp;dn=Minerva_Myrient">x</a></div>`;
  const expected = (sha1: string) => ({ sha1, size: ISO.size });
  const request = (sha1: string) => ({ title: "Evolution Skateboarding (Europe)", wanted: "Evolution Skateboarding (Europe) (En,Fr,De).iso", platformSlug: "ngc", expected: expected(sha1) });

  function provider(pageSha1: string): { minerva: MinervaProvider; host: MemoryHost } {
    const host = new MemoryHost({
      network: {
        [`https://minerva-archive.org/browse/${GC_SET.split("/").map(encodeURIComponent).join("/")}`]: { bytes: utf8Encode(`<html>${row}</html>`), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${ISO.id}`]: { bytes: utf8Encode(romPage({ file_name: ISO.name, size: ISO.size, sha1: pageSha1, crc32: "00000000" })), contentType: "text/html" },
      },
    });
    return { minerva: new MinervaProvider(host, { platformSets: { ngc: GC_SET } }), host };
  }

  it("serves a file named without its region when its page names the catalogue's SHA-1, declaring it", async () => {
    const { minerva } = provider(ISO.sha1);
    const answer = await minerva.release(request(ISO.sha1));
    assert.equal(answer.sources.length, 1, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]?.release?.file, `${GC_SET}${ISO.name}`);
    assert.deepEqual(answer.sources[0]?.sha1s, [ISO.sha1]);
    assert.match(answer.reasons.join(" "), /own SHA-1 on Minerva's file page is the catalogue's/);
  });

  it("does not, when the page names another SHA-1: the trusted match still refuses a name with no region", async () => {
    const { minerva } = provider("0".repeat(40));
    const answer = await minerva.release(request(ISO.sha1));
    assert.ok(!answer.reasons.some((reason) => /file page is the catalogue's/.test(reason)), answer.reasons.join(" | "));
    assert.ok(answer.sources.every((source) => (source.sha1s ?? []).includes(ISO.sha1)), "anything offered still declares the catalogue's SHA-1");
  });
});

describe("a Wii U game listed as its WUA for Argosy (owner's decision 2026-12-18)", () => {
  const files = [LEGENDS, TIME, ZUMBA];
  function game(id: number, title: string): Game {
    return {
      id,
      platformSlug: "wiiu",
      title,
      fsName: `${title}.iso`,
      region: "",
      revision: "",
      parts: [{ romName: `${title}.iso`, size: 25_025_314_816, crc32: "0badcafe", md5: "", sha1: "b1c2d3e4f5b1c2d3e4f5b1c2d3e4f5b1c2d3e4f5" }],
    } as Game;
  }
  const LEGENDS_GAME = game(6101, "Example Legends (USA)");
  const EUROPE_GAME = game(6102, "Example Legends (Europe)");

  async function instance(held = true, nus = false) {
    const listingUrl = `https://minerva-archive.org/browse/${SET.split("/").map(encodeURIComponent).join("/")}`;
    const torrent = bencode({
      info: {
        files: files.map((file) => ({ length: file.length, path: [...SET.split("/").filter(Boolean), file.name] })),
        name: "Minerva_Myrient",
        "piece length": 16_777_216,
        pieces: new Uint8Array(2048),
      },
    });
    const memory = new MemoryHost({
      network: {
        [listingUrl]: { bytes: utf8Encode(PAGE), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${THUMB_ID}`]: { bytes: utf8Encode(romPage({ id: THUMB_ID, torrents: TORRENT_PATH, magnet: `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient` })), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${LEGENDS.id}`]: { bytes: utf8Encode(LEGENDS_PAGE), contentType: "text/html" },
        [`https://minerva-archive.org/assets/${TORRENT_PATH.split("/").map(encodeURIComponent).join("/")}`]: { bytes: torrent },
      },
    });
    (memory as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string }) =>
        query.kind !== "release_files"
          ? {}
          : {
              candidates: [
                held
                  ? { infoHash: HASH.toUpperCase(), cached: true, files: files.map((file, index) => ({ index, path: `Minerva_Myrient/${SET}${file.name}` })) }
                  : { infoHash: HASH.toUpperCase() },
              ],
            },
    };
    // A trusted archive.org set's ZIP of the game's encrypted NUS content, which Argosy cannot launch.
    await indexSets(memory, "wiiu", nus ? [{ identifier: "wii-u-nus-example", files: [{ name: "Example Legends (USA).zip", size: 900_000_000 }] }] : []);
    await trustSets(memory, [{ slug: "wiiu", host: "minerva", id: SET }, ...(nus ? [{ slug: "wiiu", id: "wii-u-nus-example" }] : [])]);
    await new MinervaProvider(memory, { platformSets: { wiiu: SET } }).ensureIndex("wiiu");
    configure({ host: memory, catalogue: new InMemoryCatalogue([LEGENDS_GAME, EUROPE_GAME]) });
    return memory;
  }

  const client = rommClient("wiiu");
  const asClient = (g: Game) => ({ id: g.id, title: g.title, part: { rom: g.parts[0]!.romName, sha1: g.parts[0]!.sha1, crc32: g.parts[0]!.crc32, size: g.parts[0]!.size } });

  beforeEach(() => {
    mock.method(console, "log", () => undefined);
    clearReleaseFilesMemo();
    clearStoredIndexes();
  });
  afterEach(() => mock.restoreAll());

  it("indexes the WUAs at their torrent's exact sizes, with their page ids", async () => {
    const memory = await instance();
    const { index } = await new MinervaProvider(memory, { platformSets: { wiiu: SET } }).ensureIndex("wiiu");
    const legends = index?.files.find((file) => file.name === LEGENDS.name);
    assert.equal(legends?.size, LEGENDS.length);
    assert.equal(legends?.exact, true);
    assert.equal(legends?.id, LEGENDS.id);
    const stored = wholeArchiveFor(index!, { title: "Example Legends (USA)", rom: "Example Legends (USA).iso", platformSlug: "wiiu" }, new Set([SET]));
    assert.equal(stored?.name, LEGENDS.name);
  });

  it("lists the WUA at its exact size and serves exactly it through the debrid, checked by Minerva's SHA-1", async () => {
    const memory = await instance();
    const entry = await client.listed({ id: LEGENDS_GAME.id });
    assert.equal(entry.fs_name, LEGENDS.name);
    assert.equal(entry.fs_size_bytes, LEGENDS.length);
    const minted = await client.ticket(memory, asClient(LEGENDS_GAME), entry.fs_name);
    assert.equal(minted.status, 302);
    const [source] = minted.answer.sources;
    assert.equal(source?.id, `${QUICKER_SOURCE}:${entry.fs_size_bytes}`, JSON.stringify(minted.answer));
    assert.equal(source?.pattern, "release");
    assert.equal(source?.mime, "application/octet-stream");
    assert.equal(source?.size, LEGENDS.length);
    assert.equal(source?.release?.file, `${SET}${LEGENDS.name}`);
    assert.deepEqual((source as unknown as { sha1s?: string[] }).sha1s, [LEGENDS.sha1]);
    assert.match(minted.answer.reasons?.join(" ") ?? "", /the torrent site's SHA-1 of it and its size checked/);
  });

  it("lists the WUA before a trusted archive.org ZIP of the game, which Argosy cannot launch", async () => {
    await instance(true, true);
    const entry = await client.listed({ id: LEGENDS_GAME.id });
    assert.equal(entry.fs_name, LEGENDS.name);
    assert.equal(entry.fs_size_bytes, LEGENDS.length);
  });

  it("lists another region's game as its own file: the USA set holds no Europe WUA", async () => {
    await instance();
    const entry = await client.listed({ id: EUROPE_GAME.id });
    assert.equal(entry.fs_name, "Example Legends (Europe).iso");
  });

  it("refuses with the reason when the debrid does not hold the torrent", async () => {
    const memory = await instance(false);
    const entry = await client.listed({ id: LEGENDS_GAME.id });
    const minted = await client.ticket(memory, asClient(LEGENDS_GAME), entry.fs_name);
    assert.equal(minted.answer.sources.length, 0);
    assert.match(minted.answer.reasons?.join(" ") ?? "", /only a torrent holds this game, and the operator's debrid does not hold its torrent/);
  });
});

describe("a WBFS confidently the catalogue's Wii game", () => {
  const wii = (title: string, rom = `${title}.iso`) => ({ title, rom, platformSlug: "wii" });

  it("reads the title and the disc ID from the name, however the set spells them", () => {
    assert.deepEqual(wbfsName("007 Quantum of Solace [RJ2E52].wbfs"), { title: "007 Quantum of Solace", id: "RJ2E52" });
    assert.deepEqual(wbfsName("Boogie_[RBOE69].wbfs"), { title: "Boogie", id: "RBOE69" });
    assert.deepEqual(wbfsName("Madden NFL 13 {S2ME69}.wbfs"), { title: "Madden NFL 13", id: "S2ME69" });
    assert.deepEqual(wbfsName("ATV Quad Kings R47E20.wbfs"), { title: "ATV Quad Kings", id: "R47E20" });
    assert.deepEqual(wbfsName("New Carnival Games(R) [S2CE54].wbfs"), { title: "New Carnival Games", id: "S2CE54" });
    assert.deepEqual(wbfsName("Wipeout Create and Crash (U)[S2YE52].wbfs"), { title: "Wipeout Create and Crash", id: "S2YE52" });
    assert.equal(wbfsName("LEGO LOTR .wbfs"), null);
  });

  it("takes the region from the disc ID, and none from a code of no one region", () => {
    assert.equal(wiiRegion("RJ2E52"), "USA");
    assert.equal(wiiRegion("RJ2P52"), "Europe");
    assert.equal(wiiRegion("RUHX52"), null);
  });

  it("matches the catalogue's game of the disc ID's region, folding the title and any revision", () => {
    assert.equal(confidentLoose(wii("Okami (USA)"), "Okami [ROWE08].wbfs"), null);
    assert.equal(confidentLoose(wii("007: Quantum of Solace (USA)", "007 - Quantum of Solace (USA) (En,Fr).iso"), "007 Quantum of Solace [RJ2E52].wbfs"), null);
    assert.equal(confidentLoose(wii("Kidz Sports: Basketball (USA)", "Kidz Sports - Basketball (USA).iso"), "Kidz Sports- Basketball [RKSENR].wbfs"), null);
    assert.equal(confidentLoose(wii("Carnival Games (USA)", "Carnival Games (USA) (Rev 2).iso"), "Carnival Games [RCGE54].wbfs"), null);
  });

  it("refuses another region, a code of no one region, a name with no disc ID and another kind of release", () => {
    assert.match(confidentLoose(wii("Okami (Europe)", "Okami (Europe, Australia) (En,Fr,De).iso"), "Okami [ROWE08].wbfs") ?? "", /USA/);
    assert.match(confidentLoose(wii("Bakugan Battle Brawlers (USA)"), "Bakugan Battle Brawlers [RUHX52].wbfs") ?? "", /no disc ID of one region/);
    assert.match(confidentLoose(wii("LEGO LOTR (USA)"), "LEGO LOTR .wbfs") ?? "", /no disc ID/);
    assert.notEqual(confidentLoose(wii("Okami (USA) (Beta)"), "Okami [ROWE08].wbfs"), null);
  });
});

describe("a Wii game listed as its WBFS only where archive.org holds no archive of it", () => {
  const WII_SET = "Internet Archive/example-uploader/example-wii-wbfs-part2/";
  const WII_HASH = "4123456789abcdef0123456789abcdef01234567";
  const WII_TORRENT = "Minerva_Myrient_v0.3/Minerva_Myrient - Internet Archive - example-uploader.torrent";
  // Page ids and lengths are made up.
  const OKAMI = { name: "Okami [ROWE08].wbfs", id: 9100001, length: 3_800_000_000 };
  const BOND = { name: "007 Quantum of Solace [RJ2E52].wbfs", id: 9100002, length: 2_800_000_000 };
  const STUB = { name: "Zack & Wiki - Quest for Barbaros' Treasure [RTZE08].wbfs", id: 9100003, length: 4096 };
  const files = [OKAMI, BOND, STUB];
  const row = (file: { name: string; id: number }) =>
    `<div class="entry" data-name="${file.name.toLowerCase()}"><a href="/rom?id=${file.id}" draggable="false">${file.name}</a><span>1 GB</span></div>`;
  function game(id: number, title: string, rom = `${title}.iso`): Game {
    return {
      id,
      platformSlug: "wii",
      title,
      fsName: rom,
      region: "",
      revision: "",
      parts: [{ romName: rom, size: 4_699_979_776, crc32: "0badf00d", md5: "", sha1: `${id}`.padStart(40, "a") }],
    } as Game;
  }
  const OKAMI_GAME = game(7101, "Okami (USA)");
  const BOND_GAME = game(7102, "007: Quantum of Solace (USA)", "007 - Quantum of Solace (USA) (En,Fr).iso");
  const STUB_GAME = game(7103, "Zack & Wiki: Quest for Barbaros' Treasure (USA)", "Zack & Wiki - Quest for Barbaros' Treasure (USA).iso");
  const BOND_ZIP = { identifier: "Example-Wii-Redump-Part1", name: "007 - Quantum of Solace (USA) (En,Fr).zip", size: 2_700_000_000 };

  async function instance(untrusted = false) {
    const torrent = bencode({
      info: {
        files: files.map((file) => ({ length: file.length, path: [...WII_SET.split("/").filter(Boolean), file.name] })),
        name: "Minerva_Myrient",
        "piece length": 16_777_216,
        pieces: new Uint8Array(2048),
      },
    });
    const memory = new MemoryHost({
      network: {
        [`https://minerva-archive.org/browse/${WII_SET.split("/").map(encodeURIComponent).join("/")}`]: { bytes: utf8Encode(`<html>${files.map(row).join("\n")}</html>`), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${OKAMI.id}`]: { bytes: utf8Encode(romPage({ id: OKAMI.id, torrents: WII_TORRENT, magnet: `magnet:?xt=urn:btih:${WII_HASH}&dn=Minerva_Myrient` })), contentType: "text/html" },
        [`https://minerva-archive.org/assets/${WII_TORRENT.split("/").map(encodeURIComponent).join("/")}`]: { bytes: torrent },
      },
    });
    (memory as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string }) =>
        query.kind !== "release_files"
          ? {}
          : { candidates: [{ infoHash: WII_HASH.toUpperCase(), cached: true, files: files.map((file, index) => ({ index, path: `Minerva_Myrient/${WII_SET}${file.name}` })) }] },
    };
    await indexSets(memory, "wii", [
      { identifier: BOND_ZIP.identifier, files: [{ name: BOND_ZIP.name, size: BOND_ZIP.size }] },
      // An untrusted set's archive of Okami: a play can still check its member by the catalogue's SHA-1.
      ...(untrusted ? [{ identifier: "wii-untrusted-example", files: [{ name: "Okami (USA).zip", size: 3_000_000_000 }] }] : []),
    ]);
    await trustSets(memory, [{ slug: "wii", host: "minerva", id: WII_SET }, { slug: "wii", id: BOND_ZIP.identifier }]);
    await new MinervaProvider(memory, { platformSets: { wii: WII_SET } }).ensureIndex("wii");
    configure({ host: memory, catalogue: new InMemoryCatalogue([OKAMI_GAME, BOND_GAME, STUB_GAME]) });
    return memory;
  }

  const client = rommClient("wii");
  const asClient = (g: Game) => ({ id: g.id, title: g.title, part: { rom: g.parts[0]!.romName, sha1: g.parts[0]!.sha1, crc32: g.parts[0]!.crc32, size: g.parts[0]!.size } });

  beforeEach(() => {
    mock.method(console, "log", () => undefined);
    clearReleaseFilesMemo();
    clearStoredIndexes();
  });
  afterEach(() => mock.restoreAll());

  it("lists a game archive.org does not hold as its WBFS, served loose through the debrid at its exact size", async () => {
    const memory = await instance();
    const entry = await client.listed({ id: OKAMI_GAME.id });
    assert.equal(entry.fs_name, OKAMI.name);
    assert.equal(entry.fs_size_bytes, OKAMI.length);
    const minted = await client.ticket(memory, asClient(OKAMI_GAME), entry.fs_name);
    const [source] = minted.answer.sources;
    assert.equal(source?.id, `${QUICKER_SOURCE}:${entry.fs_size_bytes}`, JSON.stringify(minted.answer));
    assert.equal(source?.pattern, "release");
    assert.equal(source?.mime, "application/octet-stream");
    assert.equal(source?.size, OKAMI.length);
    assert.equal(source?.release?.file, `${WII_SET}${OKAMI.name}`);
    assert.equal(source?.release?.cachedOnly, true);
  });

  it("lists a game archive.org holds as its trusted ZIP, not the WBFS: no debrid plan holds the uploader's 5.3 TB torrent", async () => {
    await instance();
    const entry = await client.listed({ id: BOND_GAME.id });
    assert.equal(entry.fs_name, BOND_ZIP.name);
    assert.equal(entry.fs_size_bytes, BOND_ZIP.size);
  });

  it("lists a game an untrusted archive.org set holds as the catalogue's file, not the WBFS", async () => {
    await instance(true);
    const entry = await client.listed({ id: OKAMI_GAME.id });
    assert.equal(entry.fs_name, OKAMI_GAME.fsName);
  });

  it("does not list a WBFS smaller than any Wii disc's", async () => {
    await instance();
    const entry = await client.listed({ id: STUB_GAME.id });
    assert.equal(entry.fs_name, STUB_GAME.fsName);
  });
});
