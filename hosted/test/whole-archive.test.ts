// A disc's own archive from a trusted set, served whole (ADR-0059): the Redump ZIP of one disc, its
// cue sheet and every track, in place of the ZIP the plugin builds file by file.
//
// Measured case (2026-11-28): a PlayStation disc of 29 tracks, of which the catalogue files 1 under
// this release. The built ZIP is refused as incomplete; the set's own ZIP holds the whole disc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { CollectionIndexer, archiveUrl } from "../src/providers/collections.ts";
import { gameHints } from "../src/intake/items.ts";
import { rememberVerified } from "../src/intake/resolve.ts";
import { heldWhole, rememberRefused, wholeCandidate, wholeSheet, wholeState, zipDirectory } from "../src/sources/whole-archive.ts";
import { WHOLE_SOURCE } from "../src/sources/ticket-scope.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import type { Game } from "../src/catalogue.ts";
import { zipSizeOf } from "../src/romm/payload.ts";
import { bodyOf } from "./body.ts";import { indexSets, trustSets } from "../src/testing/platform-state.ts";


const TITLE = "Dead or Alive (USA)";
const CUE = { rom: `${TITLE}.cue`, sha1: "1".repeat(40), crc32: "11111111", size: 300 };
const TRACK = (n: number) => ({ rom: `${TITLE} (Track ${String(n).padStart(2, "0")}).bin`, sha1: String(n + 1).repeat(40), crc32: "22222222", size: 2000 + n });
// The catalogue holds the sheet and the first track only; the disc has three.
const FILES = [CUE, TRACK(1)];
const TRUSTED = { identifier: "example_playstation_part1", name: `${TITLE}.zip` };

describe("the set one disc's archive can stand for", () => {
  it("is an optical platform's set with one sheet and one disc", () => {
    assert.equal(wholeSheet("psx", [CUE.rom, TRACK(1).rom]), CUE.rom);
    assert.equal(wholeSheet("dc", ["Game (USA).gdi", "Game (USA) (Track 1).bin"]), "Game (USA).gdi");
  });

  it("is a TOSEC disc named by its CloneCD sheet, or by its cue sheet when it has both", () => {
    const ccd = ["Game (1994)(Studio)(US).ccd", "Game (1994)(Studio)(US).img", "Game (1994)(Studio)(US).sub"];
    assert.equal(wholeSheet("3do", ccd), ccd[0]);
    assert.equal(wholeSheet("3do", [...ccd, "Game (1994)(Studio)(US).cue"]), "Game (1994)(Studio)(US).cue");
    assert.equal(wholeSheet("3do", [...ccd, "Other (1994)(Studio)(US).cue"]), null);
  });

  it("is not a multi-disc game, a single file, a set with no sheet, or a cartridge platform", () => {
    assert.equal(wholeSheet("psx", ["Game (USA) (Disc 1).cue", "Game (USA) (Disc 1).bin", "Game (USA) (Disc 2).cue", "Game (USA) (Disc 2).bin"]), null);
    assert.equal(wholeSheet("psx", [CUE.rom]), null);
    assert.equal(wholeSheet("psx", ["Game (USA) (Disc 1).chd", "Game (USA) (Disc 2).chd"]), null);
    assert.equal(wholeSheet("gb", ["Game (USA).cue", "Game (USA).bin"]), null);
  });
});

async function setup(options: { trusted?: boolean; catalogue?: Game[] } = {}) {
  const zip = zipBuild([
    { name: CUE.rom, data: utf8Encode("FILE one\r\nFILE two\r\nFILE three\r\n".padEnd(CUE.size, " ")) },
    ...[1, 2, 3].map((n) => ({ name: TRACK(n).rom, data: new Uint8Array(TRACK(n).size).fill(n) })),
  ]);
  const url = archiveUrl({ ...TRUSTED, size: zip.length } as Parameters<typeof archiveUrl>[0]);
  const host = new MemoryHost({ network: { [url]: { bytes: zip } } });
  const blobs = new BlobStore(host, LIBRARY_KEY);
  await indexSets(host, "psx", [
    { identifier: TRUSTED.identifier, files: [{ name: TRUSTED.name, size: zip.length }, { name: `${TITLE} (Rev 1).zip`, size: zip.length }, { name: "Dead or Alive (Japan).zip", size: zip.length }] },
    { identifier: "some-other-upload", files: [{ name: `${TITLE}.7z`, size: 10 }, { name: `${TITLE}.zip`, size: 11 }] },
  ]);
  if (options.trusted !== false) await trustSets(host, [{ slug: "psx", id: TRUSTED.identifier }]);
  configure({ host, ...(options.catalogue === undefined ? {} : { catalogue: new InMemoryCatalogue(options.catalogue) }) });
  return { host, blobs, zip };
}

const HINTS = gameHints("psx", { title: TITLE, parts: FILES } as unknown as Parameters<typeof gameHints>[1]);
const request = (partIndex = 0) => JSON.stringify({ libraryKey: "lib", item: { title: TITLE, hints: HINTS }, partIndex, source: WHOLE_SOURCE });

describe("the trusted set's archive of a disc", () => {
  it("is the ZIP whose name is confidently this release, in a set r-Roms names", async () => {
    const { host, zip } = await setup();
    const found = await wholeCandidate(host, { platformSlug: "psx", title: TITLE, roms: FILES.map((file) => file.rom) });
    assert.equal(found?.identifier, TRUSTED.identifier);
    assert.equal(found?.name, TRUSTED.name, "not the revision, the other region, or another upload's copy");
    assert.equal(found?.size, zip.length);
  });

  it("is judged by the rule every other path uses: its own name only in the system's set folder", async () => {
    const host = new MemoryHost();
    await indexSets(host, "psx", [
      { identifier: TRUSTED.identifier, files: [{ name: `Sony - PlayStation 2/${TITLE}.zip`, size: 900 }, { name: `Hacks/${TITLE}.zip`, size: 800 }] },
    ]);
    await trustSets(host, [{ slug: "psx", id: TRUSTED.identifier }]);
    const roms = FILES.map((file) => file.rom);
    assert.equal(await wholeCandidate(host, { platformSlug: "psx", title: TITLE, roms }), null, "another system's folder, or an unrelated one");
    await indexSets(host, "psx", [{ identifier: TRUSTED.identifier, files: [{ name: `Sony - PlayStation/${TITLE}.zip`, size: 1_000 }] }]);
    assert.equal((await wholeCandidate(host, { platformSlug: "psx", title: TITLE, roms }))?.name, `Sony - PlayStation/${TITLE}.zip`);
  });

  it("is none when r-Roms does not name the set", async () => {
    const { host } = await setup({ trusted: false });
    assert.equal(await wholeCandidate(host, { platformSlug: "psx", title: TITLE, roms: FILES.map((file) => file.rom) }), null);
  });
});

describe("a set's download by a source-scoped ticket", () => {
  it("is pending until the job has fetched the archive, then is that archive alone", async () => {
    const { host, zip } = await setup();
    const before = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() })) as { sources: unknown[]; pending?: boolean; job?: string; retryInMs?: number };
    assert.equal(before.pending, true, JSON.stringify(before));
    assert.equal(before.retryInMs, 5_000, "a download: asked again no sooner than it can have moved");
    assert.match(String((before as { label?: string }).label), /^Downloading .*'s own archive$/);
    assert.equal(before.job, "/ether/job/prepare-item");
    assert.equal(before.sources.length, 0);

    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request() })) as { done?: boolean; progress: string };
    assert.equal(job.done, true, JSON.stringify(job));
    assert.match(job.progress, /4 files, .*served whole; 2 of the catalogue's 2 files/, job.progress);
    assert.equal(host.cached.length, 1, "one download, and no file of it fetched or checked by itself");

    const after = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() })) as { sources: Array<{ id: string; size: number; mime: string; blobRef: string; sha1s?: string[] }> };
    assert.equal(after.sources.length, 1, JSON.stringify(after));
    assert.equal(after.sources[0]!.id, WHOLE_SOURCE, "Ether opens only the source with the ticket's id");
    assert.equal(after.sources[0]!.size, zip.length);
    assert.equal(after.sources[0]!.mime, "application/zip");
    assert.equal(after.sources[0]!.sha1s, undefined);
    assert.equal((await heldWhole(host, "psx", HINTS.zipName!))?.blob, after.sources[0]!.blobRef);
  });

  it("does not ask Ether to list the archive, which refuses a disc with a very compressible track", async () => {
    // A PlayStation disc, 2026-11-29: fetched in 80 s, then `archive.list` answered "ZIP member exceeds
    // size or compression-ratio limit" and the download never started. The ZIP's own directory is
    // read instead.
    const { host } = await setup();
    host.archive.list = async () => {
      throw new Error("plugins: ZIP member exceeds size or compression-ratio limit");
    };
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request() })) as { progress: string };
    assert.match(job.progress, /4 files, .*served whole; 2 of the catalogue's 2 files/, job.progress);
    assert.notEqual(await heldWhole(host, "psx", HINTS.zipName!), null);
  });

  it("stops answering pending once a fetch has failed twice in a row, so the request is not sent round again", async () => {
    const { host } = await setup();
    host.http.fetchToCache = async () => {
      throw new Error("archive.org answered 503");
    };
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request() })) as { done?: boolean; progress: string };
    assert.equal(job.done, true);
    assert.match(job.progress, /archive\.org answered 503/);
    // One failure is tried again at once (`nextWait`): it used to refuse the archive for six hours.
    const between = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() })) as { pending?: boolean };
    assert.equal(between.pending, true);
    await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request() });
    const after = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() })) as { sources: unknown[]; pending?: boolean; reasons: string[] };
    assert.equal(after.pending, undefined, JSON.stringify(after));
    assert.match(after.reasons[0] ?? "", /its own archive was refused/);
  });

  it("answers no source, with the reason, when the index names no such archive", async () => {
    await setup({ trusted: false });
    const answer = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() })) as { sources: unknown[]; pending?: boolean; reasons: string[] };
    assert.equal(answer.sources.length, 0);
    assert.equal(answer.pending, undefined);
    assert.match(answer.reasons[0] ?? "", /no trusted set's archive/);
  });
});

describe("the content route of a single-disc set", () => {
  const GAME = {
    ...FIXTURE_GAMES[0]!,
    id: 77,
    platformSlug: "psx",
    title: TITLE,
    fsName: TITLE,
    parts: FILES.map((file) => ({ romName: file.rom, size: file.size, crc32: file.crc32, md5: "", sha1: file.sha1 })),
  } as Game;
  const path = `/api/roms/77/content/${encodeURIComponent(`${TITLE}.zip`)}`;

  it("mints the trusted archive when the index names one: one fetch, no file checked", async () => {
    const { host } = await setup({ catalogue: [GAME] });
    const response = await dispatch({ method: "GET", path });
    assert.equal(response.status, 302, response.body);
    assert.equal(host.tickets.slice(-1)[0]?.source, WHOLE_SOURCE);
    assert.equal(host.tickets.slice(-1)[0]?.partIndex, 0);
  });

  it("is listed at the size of the archive it serves, in a page and alone, and at the built ZIP's once refused", async () => {
    const { host, zip } = await setup({ catalogue: [GAME] });
    const listed = async () => {
      const page = bodyOf(await dispatch({ method: "GET", path: "/api/roms?limit=10" })) as { items: Array<Record<string, any>> };
      const row = page.items.find((item) => item.id === 77)!;
      const alone = bodyOf(await dispatch({ method: "GET", path: "/api/roms/77" })) as Record<string, any>;
      assert.equal(alone.fs_size_bytes, row.fs_size_bytes);
      assert.equal(row.files[0].file_size_bytes, row.fs_size_bytes);
      assert.equal(row.has_multiple_files, true, "still a set to unpack, by its own name");
      assert.equal(row.files[0].file_name, `${TITLE}.zip`);
      return row.fs_size_bytes as number;
    };
    assert.equal(await listed(), zip.length);
    await rememberRefused(host, "psx", HINTS.zipName!, "it holds no disc sheet", false);
    assert.equal(await listed(), zipSizeOf(GAME));
  });

  it("mints the built ZIP when the trusted archive was refused lately", async () => {
    const { host } = await setup({ catalogue: [GAME] });
    await rememberRefused(host, "psx", HINTS.zipName!, "it holds no disc sheet", false);
    const response = await dispatch({ method: "GET", path });
    assert.equal(response.status, 302, response.body);
    assert.equal(host.tickets.slice(-1)[0]?.source, undefined);
  });

  it("mints the held archive while a refusal still stands: a held copy first", async () => {
    const { host, zip } = await setup({ catalogue: [GAME] });
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request() })) as { done?: boolean };
    assert.equal(job.done, true, JSON.stringify(job));
    await rememberRefused(host, "psx", HINTS.zipName!, "it holds no disc sheet", false);
    const listed = await wholeState(host, { platformSlug: "psx", setName: HINTS.zipName!, title: TITLE, roms: FILES.map((file) => file.rom) });
    assert.equal(listed.kind, "held");
    const response = await dispatch({ method: "GET", path });
    assert.equal(response.status, 302, response.body);
    assert.equal(host.tickets.slice(-1)[0]?.source, WHOLE_SOURCE, "the listing, the disc plan and the download agree");
    const served = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() })) as { sources: Array<{ size: number }> };
    assert.equal(served.sources[0]?.size, zip.length);
  });

  it("mints the built ZIP when no trusted archive is known", async () => {
    const { host } = await setup({ catalogue: [GAME], trusted: false });
    const response = await dispatch({ method: "GET", path });
    assert.equal(response.status, 302, response.body);
    assert.equal(host.tickets.slice(-1)[0]?.source, undefined);
  });

  it("keeps the built ZIP when every file is already proved and the disc is complete: the proof costs no time", async () => {
    const { host, blobs } = await setup({ catalogue: [GAME] });
    const sheet = utf8Encode(`FILE "${TRACK(1).rom}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n`);
    await rememberVerified(host.kv, CUE.sha1, { blob: await blobs.put("sheet", sheet), size: sheet.length, at: "" });
    await rememberVerified(host.kv, TRACK(1).sha1, { blob: await blobs.put("track", new Uint8Array(8).fill(1)), size: TRACK(1).size, at: "" });
    const response = await dispatch({ method: "GET", path });
    assert.equal(response.status, 302, response.body);
    assert.equal(host.tickets.slice(-1)[0]?.source, undefined);
  });
});

describe("the archive a file of a set is taken from", () => {
  it("is the disc's ZIP before a smaller 7z of the same name, and the smaller for a lone file", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    const disc = "Final Fantasy VII (USA) (Disc 1)";
    await indexer.build("psx", [
      { identifier: "a-7z-set", files: [{ name: `${disc}.7z`, size: 400 }] },
      { identifier: "a-zip-set", files: [{ name: `${disc}.zip`, size: 500 }] },
    ]);
    const [key] = (await import("../src/providers/collections.ts")).wantedKeys(disc, `${disc}.bin`);
    assert.equal((await indexer.lookup("psx", key!, blobs, [disc], true))?.name, `${disc}.zip`);
    assert.equal((await indexer.lookup("psx", key!, blobs, [disc]))?.name, `${disc}.7z`);
  });
});

describe("a multi-disc game whose disc lacks tracks its sheet names (ADR-0060)", () => {
  const GAME_TITLE = "Two Discs (USA)";
  const sheetOf = (disc: number, tracks: number[]) =>
    utf8Encode(tracks.map((n) => `FILE "${GAME_TITLE} (Disc ${disc}) (Track ${n}).bin" BINARY\r\n  TRACK 0${n} ${n === 1 ? "MODE2/2352" : "AUDIO"}\r\n    INDEX 01 00:00:00\r\n`).join(""));
  const track = (disc: number, n: number) => new Uint8Array(100 + disc * 10 + n).fill(disc * 10 + n);

  async function setup() {
    const { sha1Hex } = await import("../src/sources/sha1.ts");
    const { crc32: zlibCrc32 } = await import("node:zlib");
    const { IndexStore } = await import("../src/sources/store.ts");
    const record = (rom: string, data: Uint8Array) => ({ rom, size: data.length, sha1: sha1Hex(data), crc32: zlibCrc32(data).toString(16).padStart(8, "0"), region: "USA", revision: "" });
    // Disc 1 has two tracks and the catalogue files only the first; disc 2 is whole.
    const discs = [
      { name: `${GAME_TITLE} (Disc 1)`, sheet: sheetOf(1, [1, 2]), tracks: [1, 2] },
      { name: `${GAME_TITLE} (Disc 2)`, sheet: sheetOf(2, [1]), tracks: [1] },
    ];
    const network: Record<string, { bytes: Uint8Array }> = {};
    const listing: Array<{ name: string; size: number }> = [];
    discs.forEach((disc, at) => {
      const zip = zipBuild([{ name: `${disc.name}.cue`, data: disc.sheet }, ...disc.tracks.map((n) => ({ name: `${disc.name} (Track ${n}).bin`, data: track(at + 1, n) }))]);
      network[archiveUrl({ identifier: TRUSTED.identifier, name: `${disc.name}.zip`, size: zip.length } as Parameters<typeof archiveUrl>[0])] = { bytes: zip };
      listing.push({ name: `${disc.name}.zip`, size: zip.length });
    });
    const host = new MemoryHost({ network });
    await indexSets(host, "psx", [{ identifier: TRUSTED.identifier, files: listing }]);
    await trustSets(host, [{ slug: "psx", id: TRUSTED.identifier }]);
    const parts = [
      record(`${discs[0]!.name}.cue`, discs[0]!.sheet),
      record(`${discs[0]!.name} (Track 1).bin`, track(1, 1)),
      record(`${discs[1]!.name}.cue`, discs[1]!.sheet),
      record(`${discs[1]!.name} (Track 1).bin`, track(2, 1)),
    ];
    const store = new IndexStore(host.kv, host);
    const { packRecords } = await import("../src/packed.ts");
    const packed = packRecords(parts.map((part) => ({ sha1: part.sha1, crc32: part.crc32, size: part.size })));
    await store.writePlatform(
      { slug: "psx", label: "PSX", games: 1, records: 1, source: { url: "https://example.test/psx.xml", authority: "test", license: "test", header: "psx" }, rejected: 0 },
      packed.sha1,
      packed.crc32,
      [{ id: 4242, title: GAME_TITLE, parts }],
      [4242],
    );
    configure({ host });
    const game = (await store.gameById("psx", 4242))!;
    const item = { id: "game.psx.4242", level: "game", playable: true, title: GAME_TITLE, sortTitle: "two discs (usa)", summary: "kept", fields: { platformSlug: "psx", size: 1 }, hints: gameHints("psx", game) };
    return { host, store, item, missing: record(`${discs[0]!.name} (Track 2).bin`, track(1, 2)) };
  }

  it("takes them from the disc's own trusted ZIP, republishes the game, and then serves it", async () => {
    const { host, store, item, missing } = await setup();
    let body = JSON.stringify({ libraryKey: "lib", item, partIndex: 0 });
    for (let call = 0; call < 12; call += 1) {
      const step = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body })) as { done?: boolean; continuation?: object; progress: string };
      if (step.done === true) break;
      body = JSON.stringify({ libraryKey: "lib", item, partIndex: 0, continuation: step.continuation });
    }
    const game = (await store.gameById("psx", 4242))!;
    assert.equal(game.parts.length, 5, "the stored game holds the added track");
    assert.deepEqual({ rom: game.parts[4]!.rom, sha1: game.parts[4]!.sha1, size: game.parts[4]!.size }, { rom: missing.rom, sha1: missing.sha1, size: missing.size });

    const sent = host.storedItems("platform").find((stored) => stored.id === "game.psx.4242") as unknown as { id: string; summary?: string; sortTitle?: string; hints: ReturnType<typeof gameHints>; fields: { size: number } };
    assert.equal(sent.id, "game.psx.4242");
    assert.equal(sent.summary, "kept", "the item's other fields are sent back as they were");
    assert.deepEqual(sent.hints, gameHints("psx", game), "published exactly as the catalogue now computes it");

    // The waiting download's next retry carries the item as republished, and it is ready.
    const answer = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ libraryKey: "lib", item: { ...item, hints: sent.hints }, partIndex: 0 }) })) as { sources: unknown[]; pending?: boolean; reasons: string[] };
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
  });
});

describe("the test host's archive listing", () => {
  it("refuses a ZIP with a member compressed past 1000:1, as Ether does, while the ZIP's own directory still reads", async () => {
    // A near-silent audio track: two million zero bytes deflate to about two thousand.
    const host = new MemoryHost();
    const zip = zipBuild([
      { name: "Game (USA).cue", data: utf8Encode("FILE one\r\n") },
      { name: "Game (USA) (Track 2).bin", data: new Uint8Array(2_000_000) },
    ]);
    const blob = host.putBlob(zip);
    await assert.rejects(async () => await host.archive.list(blob), /compression-ratio limit/);
    assert.deepEqual((await zipDirectory(host, blob, zip.length))?.map((member) => member.name), ["Game (USA).cue", "Game (USA) (Track 2).bin"]);
  });
});
