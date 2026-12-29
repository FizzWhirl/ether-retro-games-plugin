// Minerva's page SHA-1s harvested by the catalogue build (`minerva-digests.ts`): read into a platform's
// Minerva index, served on the catalogue's checksum with no page read, and counted by 1G1R as held.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { asReleased } from "../src/testing/prebuilt-release.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { MinervaProvider, clearStoredIndexes, minervaKey, parseListingSize } from "../src/providers/minerva.ts";
import { MINERVA_PAGE_SETS, minervaDigests, prebuiltMinervaDigests, prebuiltMinervaName, type MinervaDigest } from "../src/sources/minerva-digests.ts";
import { PREBUILT_VERSION, clearPrebuiltIndex, prebuiltBase } from "../src/sources/prebuilt.ts";
import { INGEST_FORMAT } from "../src/sources/ingest.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { heldInIndex } from "../src/testing/held.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { indexSets } from "../src/testing/platform-state.ts";
import { scanSet, type PageScan } from "../scripts/minerva-page-scan.ts";
import { createHash } from "node:crypto";
import { quickClock } from "./clock.ts";

quickClock();

// Measured 2026-12-18: Ghostware's European GameCube ISOs are Redump's dumps, often named without a region.
const GC_SET = "Internet Archive/kodi_amp_spmc_canada/EuropeanGamecubeCollectionByGhostware/";
const ISO = { name: "Evolution Skateboarding.iso", id: 2252001, size: 1_459_978_240, sha1: "a177e4d1918a7e9cb54f008459cb4fa02a988788" };
const OTHER = { name: "Something Else.iso", id: 2252002, size: 1_459_978_240, sha1: "b".repeat(40) };
const MAGNET = `magnet:?xt=urn:btih:${"a".repeat(40)}&amp;dn=Minerva_Myrient`;
const row = (file: { name: string; id: number }) =>
  `<div class="entry" data-name="${file.name.toLowerCase()}"><a href="/rom?id=${file.id}" draggable="false">${file.name}</a><span>1.36 GB</span>
<a href="javascript:void(0)" class="magnet-link-btn" data-magnet="${MAGNET}">x</a></div>`;
const LISTING_URL = `https://minerva-archive.org/browse/${GC_SET.split("/").map(encodeURIComponent).join("/")}`;
const LISTED = parseListingSize("1.36 GB");
const pageUrl = (id: number) => `https://minerva-archive.org/rom?id=${id}`;
const romPage = (fields: Record<string, unknown>) => `<html><head><script id="rom-data" type="application/json">${JSON.stringify(fields)}</script></head></html>`;

/** A `catalogue.json` and `ngc.minerva.json` as the build publishes them. */
function published(digests: MinervaDigest[]): Record<string, { bytes: Uint8Array }> {
  const text = JSON.stringify(digests);
  const sha256 = createHash("sha256").update(text).digest("hex");
  const index = { version: PREBUILT_VERSION, ingestFormat: INGEST_FORMAT, builtAt: "", platforms: { ngc: { sha256: "", bytes: 0, games: 0, records: 0, metadata: { sha256: "", bytes: 0, games: 0 }, minerva: { sha256, bytes: text.length, files: digests.length } } } };
  const base = prebuiltBase(INGEST_FORMAT);
  return asReleased(base, { "catalogue.json": utf8Encode(JSON.stringify(index)), [prebuiltMinervaName("ngc")]: utf8Encode(text) });
}

function provider(network: Record<string, { bytes: Uint8Array }>): { minerva: MinervaProvider; host: MemoryHost } {
  const host = new MemoryHost({
    network: {
      [LISTING_URL]: { bytes: utf8Encode(`<html>${row(ISO)}${row(OTHER)}</html>`) },
      ...network,
    },
  });
  const digests = prebuiltMinervaDigests(host, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT);
  return { minerva: new MinervaProvider(host, { platformSets: { ngc: [GC_SET] } }, { digests }), host };
}

afterEach(() => {
  clearPrebuiltIndex();
  clearStoredIndexes();
});

describe("a Minerva digest file", () => {
  it("keeps each well-formed [set, name, size, sha1] and drops the rest", () => {
    const good: MinervaDigest = [GC_SET, ISO.name, ISO.size, ISO.sha1];
    const text = JSON.stringify([good, [GC_SET, "x.iso", 0, ISO.sha1], [GC_SET, "y.iso", 1, "nope"], "z"]);
    assert.deepEqual(minervaDigests(text), [good]);
  });

  it("reads only the platforms whose pages the build reads", async () => {
    assert.ok(MINERVA_PAGE_SETS.ngc?.includes(GC_SET));
    const host = new MemoryHost();
    assert.equal(await prebuiltMinervaDigests(host, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT).digests("gb"), null);
  });
});

describe("a loose file served on the SHA-1 the catalogue build read from its page", () => {
  // The catalogue's file under a name no lookup of the title finds: only its checksum says it is the game.
  const request = { title: "Some Other Title (Europe)", wanted: "Some Other Title (Europe) (En,Fr,De).iso", platformSlug: "ngc", expected: { sha1: ISO.sha1, size: ISO.size } };

  it("is the catalogue's file whatever it is called, and no page is read for it", async () => {
    const { minerva, host } = provider(published([[GC_SET, ISO.name, ISO.size, ISO.sha1]]));
    await minerva.ensureIndex("ngc");
    const indexed = host.requests.length;
    const stored = await minerva.load("ngc");
    assert.equal(stored?.files.find((file) => file.name === ISO.name)?.sha1, ISO.sha1, "the index carries the harvested SHA-1");
    assert.equal(stored?.files.find((file) => file.name === OTHER.name)?.sha1, undefined, "a file the build did not keep has none");
    const answer = await minerva.release(request, { fetch: false });
    assert.equal(answer.sources.length, 1, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]?.release?.file, `${GC_SET}${ISO.name}`);
    assert.deepEqual(answer.sources[0]?.sha1s, [ISO.sha1], "the catalogue's SHA-1 is declared, which Ether checks again");
    assert.match(answer.reasons.join(" "), /read from Minerva's file page by the catalogue build/);
    assert.ok(!host.requests.slice(indexed).some((asked) => asked.url.startsWith("https://minerva-archive.org/rom?")), "a play read no file page");
  });

  it("is not offered for another SHA-1", async () => {
    const { minerva } = provider(published([[GC_SET, ISO.name, ISO.size, ISO.sha1]]));
    await minerva.ensureIndex("ngc");
    const answer = await minerva.release({ ...request, expected: { sha1: "c".repeat(40), size: ISO.size } }, { fetch: false });
    assert.equal(answer.sources.length, 0, answer.reasons.join(" | "));
  });

  it("builds the index without them, saying why, when the catalogue's file cannot be had", async () => {
    const { minerva } = provider({});
    const built = await minerva.ensureIndex("ngc");
    assert.equal(built.index?.files.length, 2);
    assert.ok(built.index?.files.every((file) => file.sha1 === undefined));
    assert.match(built.reasons.join(" "), /page SHA-1s for ngc could not be read/);
  });
});

describe("1G1R's question of the set index", () => {
  it("counts a Minerva file whose harvested SHA-1 is the game's as held", async () => {
    const { minerva, host } = provider(published([[GC_SET, ISO.name, ISO.size, ISO.sha1]]));
    await indexSets(host, "ngc", [{ identifier: "some-set", files: [{ name: "Another (USA).iso", size: 10, sha1: "d".repeat(40) }] }]);
    const held = async (sha1: string) => await heldInIndex(host, "ngc", { id: 1, title: "Unlisted (USA)", parts: [{ rom: "Unlisted (USA).iso", size: 1, crc32: "", md5: "", sha1 }] } as unknown as StoredGame);
    assert.equal(await held(ISO.sha1), false, "no Minerva index yet");
    await minerva.ensureIndex("ngc");
    assert.ok(await host.kv.get(minervaKey("ngc")));
    assert.equal(await held(ISO.sha1), true);
    assert.equal(await held("d".repeat(40)), true, "archive.org's loose files still count");
    assert.equal(await held("e".repeat(40)), false);
  });
});

describe("the page scan", () => {
  /** Runs `scanSet` against these answers by URL; every other URL answers 404. */
  async function scanWith(scan: PageScan, answers: Record<string, string>): Promise<{ left: number; asked: string[] }> {
    const asked: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      asked.push(url);
      return answers[url] === undefined ? new Response("", { status: 404 }) : new Response(answers[url]);
    }) as typeof fetch;
    try {
      return { left: await scanSet(scan, GC_SET, Date.now() + 60_000, () => undefined, () => undefined), asked };
    } finally {
      globalThis.fetch = real;
    }
  }
  const ITEM_URL = "https://archive.org/metadata/EuropeanGamecubeCollectionByGhostware/files";

  it("reads only the rows that are new or changed, and drops those no longer listed", async () => {
    const scan: PageScan = { sets: { [GC_SET]: { listedAt: "", rows: { [String(ISO.id)]: [ISO.name, LISTED, ISO.size, ISO.sha1], "999": ["Gone.iso", 5, 5, "f".repeat(40)] } } } };
    const { left, asked } = await scanWith(scan, {
      [LISTING_URL]: `<html>${row(ISO)}${row(OTHER)}</html>`,
      [pageUrl(OTHER.id)]: romPage({ file_name: OTHER.name, size: OTHER.size, sha1: OTHER.sha1 }),
    });
    assert.equal(left, 0);
    assert.deepEqual(asked, [LISTING_URL, ITEM_URL, pageUrl(OTHER.id)], "the row read before is not read again; a dark item answers nothing");
    assert.deepEqual(Object.keys(scan.sets[GC_SET]!.rows).sort(), [String(ISO.id), String(OTHER.id)]);
    assert.deepEqual(scan.sets[GC_SET]!.rows[String(OTHER.id)], [OTHER.name, LISTED, OTHER.size, OTHER.sha1]);
  });

  it("takes every row archive.org's item names in one call, and reads a page only for the rest", async () => {
    const scan: PageScan = { sets: {} };
    const item = { result: [{ name: ISO.name, size: String(ISO.size), sha1: ISO.sha1 }, { name: "EuropeanGamecubeCollectionByGhostware_files.xml", size: "10" }] };
    const { left, asked } = await scanWith(scan, {
      [LISTING_URL]: `<html>${row(ISO)}${row(OTHER)}</html>`,
      [ITEM_URL]: JSON.stringify(item),
      [pageUrl(OTHER.id)]: romPage({ file_name: OTHER.name, size: OTHER.size, sha1: OTHER.sha1 }),
    });
    assert.equal(left, 0);
    assert.deepEqual(asked, [LISTING_URL, ITEM_URL, pageUrl(OTHER.id)], "no page for the file the item names");
    assert.deepEqual(scan.sets[GC_SET]!.rows[String(ISO.id)], [ISO.name, LISTED, ISO.size, ISO.sha1]);
  });
});
