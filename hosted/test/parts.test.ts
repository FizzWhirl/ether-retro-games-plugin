// Multi-part items, resolved one part at a time (Ether v0.3.15, ether#576).
//
// Ether reads an item's `hints.parts` and calls resolve once per part with a zero-based `partIndex`;
// a client fetches one file through `streamURL(itemRef, partIndex)`. These pin the plugin's half:
// the resolver answers the part it was asked for, and the RomM content route mints that part.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { checkVerified, recallVerified, rememberVerified } from "../src/intake/resolve.ts";
import { downloadNames } from "../src/romm/payload.ts";
import type { Game } from "../src/catalogue.ts";
import { gameHints } from "../src/intake/items.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { setLayout } from "../src/sources/zip-layout.ts";
import { crc32 as zlibCrc32 } from "node:zlib";
import { toPart } from "../src/routes/kinds.ts";
import { SET_PREPARED_MS, setPreparedKey, setState } from "../src/intake/set-state.ts";
import { play, type PlayHints } from "../src/intake/play.ts";
import { bodyOf } from "./body.ts";
import { zipBuild } from "../src/testing/digest.ts";

const DISC = (n: number) => ({
  rom: `Final Fantasy VII (USA) (Disc ${n}).bin`,
  sha1: String(n + 3).repeat(40),
  crc32: "aaaaaaaa",
  size: 1000 + n,
});

function resolveBody(partIndex?: number): string {
  return JSON.stringify({
    libraryKey: "lib",
    item: { title: "Final Fantasy VII (USA)", hints: { platformSlug: "psx", parts: [DISC(1), DISC(2), DISC(3)] } },
    ...(partIndex === undefined ? {} : { partIndex }),
  });
}

async function resolve(host: MemoryHost, partIndex?: number) {
  configure({ host });
  const response = await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: resolveBody(partIndex) });
  return bodyOf(response) as { sources: Array<{ blobRef?: string; label?: string }>; reasons: string[] };
}

describe("resolving one part of a multi-part item", () => {
  it("answers the part Ether asked for, not the first", async () => {
    const host = new MemoryHost();
    // Disc 2 is already proved, and its blob is in the cache; discs 1 and 3 are not.
    const blob = await new BlobStore(host, LIBRARY_KEY).put("disc-2", new Uint8Array(16).fill(2));
    await rememberVerified(host.kv, DISC(2).sha1, { blob, size: DISC(2).size, at: "" });

    const answer = await resolve(host, 1);
    assert.equal(answer.sources[0]?.blobRef, blob, JSON.stringify(answer));
    assert.ok(!answer.reasons.some((reason) => /part set/.test(reason)), "a single part is never refused as a set");
  });

  it("waits for a job when a zipped set's file has left the cache, also one listed by CRC-32 alone", async () => {
    for (const files of [[DISC(1), DISC(2)], [DISC(1), { ...DISC(2), sha1: "" }]]) {
      const host = new MemoryHost();
      const fetched: string[] = [];
      host.http.fetch = (request) => (fetched.push(request.url), { status: 503, headers: {}, body: "" });
      const answer = await play(host, { title: "Set", hints: { platformSlug: "psx", zipName: "Set.zip", parts: [toPart(files[1])], partCount: 2, partIndex: 1, files: files.map(toPart) } as unknown as PlayHints }, Date.now() + 5_000);
      assert.equal(answer.kind, "pending", JSON.stringify(answer));
      assert.match(answer.reasons.join(), /downloaded and verified again/);
      assert.deepEqual(fetched, []);
    }
  });

  it("says so when the part does not exist", async () => {
    const answer = await resolve(new MemoryHost(), 3);
    assert.equal(answer.sources.length, 0);
    assert.match(answer.reasons[0] ?? "", /part 3 was asked for, and this item has 3 parts/);
  });

  it("refuses the set as a whole, rather than handing over disc 1", async () => {
    const host = new MemoryHost();
    await rememberVerified(host.kv, DISC(1).sha1, { blob: "blob-disc-1", size: DISC(1).size, at: "" });
    const answer = await resolve(host);
    assert.equal(answer.sources.length, 0, "disc 1 alone is not the game");
    assert.match(answer.reasons.join(" "), /3-part set was asked for as a whole/);
  });
});

describe("downloading a multi-file game", () => {
  function useFixture(): void {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  }

  it("serves no disc, track or chip by itself: a set has one download (ADR-0058)", async () => {
    useFixture();
    const response = await dispatch({ method: "GET", path: "/api/roms/4/content/Final%20Fantasy%20VII%20(USA)%20(Disc%202).bin" });
    assert.equal(response.status, 404, response.body);
  });

  it("serves the whole set by its fs_name as the item, which Ether streams as the ZIP", async () => {
    useFixture();
    const response = await dispatch({ method: "GET", path: "/api/roms/4/content/Final%20Fantasy%20VII%20(USA).m3u" });
    assert.equal(response.status, 302, response.body);
    assert.doesNotMatch(response.headers?.Location ?? "", /\?part=/);
  });

  it("mints a single-file game as the whole item", async () => {
    useFixture();
    const response = await dispatch({ method: "GET", path: "/api/roms/1/content/Tetris%20(World)%20(Rev%201).gb" });
    assert.equal(response.status, 302);
    assert.doesNotMatch(response.headers?.Location ?? "", /\?part=/);
  });
});

describe("a set the layout cannot describe", () => {
  const dotted = FIXTURE_GAMES.find((game) => game.id === 4)!;
  const unzippable = { ...dotted, id: 40, title: "Dr. Set (USA)", fsName: "Dr. Set (USA)", parts: dotted.parts.map((part, i) => (i === 1 ? { ...part, crc32: "" } : part)) };

  it("lists its one file all the same, and refuses the download with the reason", async () => {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue([...FIXTURE_GAMES, unzippable]) });
    const detail = bodyOf(await dispatch({ method: "GET", path: "/api/roms/40" })) as { files: Array<{ id: number; file_name: string; file_size_bytes: number }> };
    assert.deepEqual(
      detail.files.map((file) => file.file_name),
      ["Dr. Set (USA).zip"],
    );
    assert.equal(detail.files[0]!.file_size_bytes, unzippable.parts.reduce((sum, part) => sum + part.size, 0));
    const file = await dispatch({ method: "GET", path: `/api/roms/40/content/${encodeURIComponent(dotted.parts[1]!.romName)}` });
    assert.equal(file.status, 404, "its files are not offered one by one");
    for (const path of [
      `/api/roms/40/content/${encodeURIComponent("Dr. Set (USA)")}`,
      `/api/roms/40/content/${encodeURIComponent("Dr. Set (USA).zip")}`,
      `/api/roms/${detail.files[0]!.id}/files/content/${encodeURIComponent("Dr. Set (USA).zip")}`,
    ]) {
      const whole = await dispatch({ method: "GET", path });
      assert.equal(whole.status, 501, path);
      assert.match((bodyOf(whole) as { detail: string }).detail, /cannot be served as one archive/);
    }
  });

  it("keeps a dotted set name whole in fs_name_no_ext, since a set's name has no extension", async () => {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue([...FIXTURE_GAMES, unzippable]) });
    const detail = bodyOf(await dispatch({ method: "GET", path: "/api/roms/40" })) as { fs_name_no_ext: string };
    assert.equal(detail.fs_name_no_ext, "Dr. Set (USA)");
  });
});

describe("a zipped set, resolved part by part as Ether does", () => {
  it("joins into exactly the stored ZIP of its files", async () => {
    const host = new MemoryHost();
    configure({ host });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const discs = [1, 2].map((n) => new Uint8Array(3000 + n).fill(n));
    const parts = [];
    for (const [i, bytes] of discs.entries()) {
      const sha1 = sha1Hex(bytes);
      // Both discs already proved, so each file part answers from the verified blob.
      await rememberVerified(host.kv, sha1, { blob: await blobs.put(`disc${i}`, bytes), size: bytes.length, at: "" });
      parts.push({ rom: `Set (Disc ${i + 1}).chd`, size: bytes.length, sha1, crc32: zlibCrc32(bytes).toString(16).padStart(8, "0"), region: "", revision: "" });
    }
    const hints = gameHints("psx", { id: 9, title: "Set", parts });
    assert.equal(hints.zipName, "Set");

    const joined: number[] = [];
    for (let partIndex = 0; partIndex < hints.parts.length; partIndex += 1) {
      const reply = await dispatch({
        method: "POST",
        path: "/ether/v1/kinds/platform/resolve",
        body: JSON.stringify({ item: { title: "Set", hints }, partIndex }),
      });
      const answer = bodyOf(reply) as { sources: Array<{ blobRef?: string; size?: number }>; reasons: string[] };
      const source = answer.sources[0];
      assert.ok(source?.blobRef, `part ${partIndex}: ${JSON.stringify(answer)}`);
      const bytes = await host.cache.open(source.blobRef);
      assert.equal(bytes.length, (hints.parts[partIndex] as { size: number }).size, `part ${partIndex} is the size Ether was told`);
      joined.push(...bytes);
    }

    const layout = setLayout("Set", parts.map((part) => ({ name: part.rom, size: part.size, crc32: part.crc32 })))!;
    const expected: number[] = [];
    for (const segment of layout.segments) expected.push(...(segment.kind === "bytes" ? segment.bytes : discs[segment.index]!));
    assert.equal(joined.length, layout.size);
    assert.deepEqual(new Uint8Array(joined), new Uint8Array(expected));
  });
});

describe("a zipped set whose discs are not all proved", () => {
  // Ether opens part 0 before it writes a byte, and the other parts only as the stream reaches them.
  // So part 0 is where "not ready" has to be said: as Ether's 503 *preparing*, before the download
  // starts, rather than half-way through it.
  async function setUp(verifyBoth: boolean, count = 2) {
    const host = new MemoryHost();
    configure({ host });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const discs = Array.from({ length: count }, (_, i) => new Uint8Array(2001 + i).fill(i + 1));
    const parts = [];
    for (const [i, bytes] of discs.entries()) {
      const sha1 = sha1Hex(bytes);
      if (verifyBoth || i === 0) {
        await rememberVerified(host.kv, sha1, { blob: await blobs.put(`disc${i}`, bytes), size: bytes.length, at: "" });
      }
      parts.push({ rom: `Set (Disc ${i + 1}).chd`, size: bytes.length, sha1, crc32: zlibCrc32(bytes).toString(16).padStart(8, "0"), region: "", revision: "" });
    }
    const hints = gameHints("psx", { id: 9, title: "Set", parts });
    const resolve = async (partIndex: number) =>
      bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ item: { title: "Set", hints }, partIndex }) })) as {
        sources: Array<{ blobRef?: string }>;
        pending?: boolean;
        job?: string;
        reasons: string[];
      };
    return { host, hints, parts, resolve };
  }

  it("answers part 0 with pending, naming the job that prepares the set", async () => {
    const { resolve } = await setUp(false);
    const answer = await resolve(0);
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(answer.sources.length, 0);
  });

  it("answers a later header without waiting: only part 0 decides", async () => {
    const { resolve } = await setUp(false);
    const answer = await resolve(2); // the header before disc 2
    assert.ok(answer.sources[0]?.blobRef, JSON.stringify(answer));
  });

  it("is ready when the debrid holds each disc it has no verified copy of", async () => {
    // A 700 MB disc out of archive.org is minutes of download before the set may stream (measured:
    // 3DO, past the host's 10-minute fetch). A disc the debrid holds streams from it at once instead.
    const { host, hints, parts } = await setUp(false);
    const asked: string[] = [];
    const held = async (part: { sha1?: string }) => {
      asked.push(part.sha1 ?? "");
      return true;
    };
    const files = parts.map((part) => toPart(part));
    assert.equal(await setState(host, { files, platformSlug: "psx", zipName: hints.zipName }, Date.now, held), "ready");
    assert.deepEqual(asked, [parts[1]!.sha1], "only the disc with no verified copy is asked about");
    assert.equal(await setState(host, { files, platformSlug: "psx", zipName: hints.zipName }, Date.now, async () => false), "prepare");
  });

  it("refuses, before a byte, a set with a disc that has no checksum to prove it by", async () => {
    // Measured 2026-11-23 on Atari ST: two-disk sets whose `.ipf` files carry no SHA-1 counted as
    // ready, Ether began the 200 response with the ZIP's header, and the download ended at the first
    // disk with no source: 79 bytes saved as the game.
    const { host, hints, parts } = await setUp(true);
    const files = parts.map((part, i) => toPart(i === 1 ? { ...part, sha1: "", crc32: "" } : part));
    assert.equal(await setState(host, { files, platformSlug: "psx", zipName: hints.zipName }), "unprovable");
  });

  it("streams once every disc is proved", async () => {
    const { resolve } = await setUp(true);
    assert.ok((await resolve(0)).sources[0]?.blobRef);
  });

  it("refuses a set prepared with a disc no source could prove, before a byte is streamed", async () => {
    // That disc answers pending when the stream reaches it, so streaming the set sent a 200 that
    // stopped after the first header: 70 bytes of a 332 MB set, measured live.
    const { host, parts, resolve } = await setUp(false);
    const missing = [parts[1]!.sha1]; // disc 1 is proved, disc 2 is not
    await host.kv.put(setPreparedKey("psx", "Set"), JSON.stringify({ until: Date.now() + SET_PREPARED_MS, tries: 0, missing, sheets: [] }));
    const answer = await resolve(0);
    assert.equal(answer.pending, undefined, "the mark stops the set preparing for ever");
    assert.equal(answer.sources.length, 0, "and the set is not streamed with a hole in it");
    assert.match(answer.reasons[0] ?? "", /verified copy of every disc/);
    assert.notEqual(await host.kv.get(setPreparedKey("psx", "Set")), null, "the mark stays, so it is not prepared again at once");
  });

  it("asks the debrid about the missed file alone, whatever else is untried", async () => {
    const { host, hints, parts } = await setUp(false);
    const files = [...["a", "b"].map((name) => ({ ...toPart(parts[1]!), rom: `${name}.bin`, sha1: name.repeat(40) })), toPart(parts[1]!)];
    await host.kv.put(setPreparedKey("psx", "Set"), JSON.stringify({ until: Date.now() + SET_PREPARED_MS, tries: 0, missing: [parts[1]!.sha1], sheets: [] }));
    const asked: string[] = [];
    const held = async (part: { sha1?: string }) => {
      asked.push(part.sha1 ?? "");
      return false;
    };
    assert.equal(await setState(host, { files, platformSlug: "psx", zipName: hints.zipName }, Date.now, held), "unprovable");
    assert.deepEqual(asked, [parts[1]!.sha1]);
  });

  it("prepares only the discs not yet proved, and marks the set", async () => {
    const { host, hints } = await setUp(false);
    const job = await dispatch({
      method: "POST",
      path: "/ether/job/prepare-item",
      body: JSON.stringify({ item: { title: "Set", hints }, partIndex: 0 }),
    });
    const progress = (bodyOf(job) as { progress: string }).progress;
    assert.match(progress, /Set \(Disc 2\)\.chd/, progress);
    assert.doesNotMatch(progress, /Set \(Disc 1\)\.chd/, "disc 1 was already proved");
    assert.notEqual(await host.kv.get(setPreparedKey("psx", "Set")), null);
  });

  it("writes a one-track cue sheet itself, asking no source for it", async () => {
    // Measured live, 2026-11-28: the 98-byte sheet of a disc in a solid 7z took 375 s to extract, as
    // long as the 747 MB image beside it (`sources/cue-sheet.ts`).
    const host = new MemoryHost();
    configure({ host });
    const image = new Uint8Array(2352).fill(7);
    const sheet = new TextEncoder().encode('FILE "Set.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n');
    const crc = (bytes: Uint8Array) => zlibCrc32(bytes).toString(16).padStart(8, "0");
    const parts = [
      { rom: "Set.bin", size: image.length, sha1: sha1Hex(image), crc32: crc(image), region: "", revision: "" },
      { rom: "Set.cue", size: sheet.length, sha1: sha1Hex(sheet), crc32: crc(sheet), region: "", revision: "" },
    ];
    await rememberVerified(host.kv, parts[0]!.sha1, { blob: await new BlobStore(host, LIBRARY_KEY).put("image", image), size: image.length, at: "" });
    const hints = gameHints("psx", { id: 9, title: "Set", parts });
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: JSON.stringify({ item: { title: "Set", hints }, partIndex: 0 }) })) as { progress: string };
    assert.match(job.progress, /Set\.cue: written from its image's name/, job.progress);
    const kept = await checkVerified(host, parts[1]!.sha1);
    assert.notEqual(kept.blob, null);
    assert.deepEqual(new Uint8Array(await host.cache.open(kept.blob!.blob)), sheet);
  });

  it("refuses a disc whose sheet names a track the set lacks, before any image is fetched", async () => {
    // Measured live, 2026-11-28: a game was Track 01 and the sheet of a 29-track disc.
    // Both were proved, the ZIP downloaded, and it could not play (ADR-0058).
    const host = new MemoryHost();
    configure({ host });
    const track = new Uint8Array(2352).fill(3);
    const sheet = new TextEncoder().encode(
      ['FILE "Set (Track 01).bin" BINARY', "  TRACK 01 MODE2/2352", "    INDEX 01 00:00:00", 'FILE "Set (Track 02).bin" BINARY', "  TRACK 02 AUDIO", "    INDEX 01 00:02:00", ""].join("\r\n"),
    );
    const crc = (bytes: Uint8Array) => zlibCrc32(bytes).toString(16).padStart(8, "0");
    const parts = [
      { rom: "Set (Track 01).bin", size: track.length, sha1: sha1Hex(track), crc32: crc(track), region: "", revision: "" },
      { rom: "Set.cue", size: sheet.length, sha1: sha1Hex(sheet), crc32: crc(sheet), region: "", revision: "" },
    ];
    // Only the sheet is held: the image has no copy anywhere, and must not be asked for.
    await rememberVerified(host.kv, parts[1]!.sha1, { blob: await new BlobStore(host, LIBRARY_KEY).put("sheet", sheet), size: sheet.length, at: "" });
    const hints = gameHints("psx", { id: 9, title: "Set", parts });
    const body = JSON.stringify({ item: { title: "Set", hints }, partIndex: 0 });
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body })) as { done?: boolean; progress: string };
    assert.equal(job.done, true, JSON.stringify(job));
    assert.match(job.progress, /Set\.cue names 1 file the catalogue does not hold for this disc \(Set \(Track 02\)\.bin\)/);
    assert.doesNotMatch(job.progress, /Track 01\)\.bin:/, "the image was not tried");

    const answer = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body })) as { sources: unknown[]; pending?: boolean; reasons: string[] };
    assert.equal(answer.sources.length, 0);
    assert.notEqual(answer.pending, true, "refused, not prepared again");
    assert.match(answer.reasons[0] ?? "", /names 1 file the catalogue does not hold .*Set \(Track 02\)\.bin.*not served/);

    // With its one image proved as well, and no mark: the sheet is read at the resolve itself.
    await host.kv.delete(setPreparedKey("psx", "Set"));
    await rememberVerified(host.kv, parts[0]!.sha1, { blob: await new BlobStore(host, LIBRARY_KEY).put("track", track), size: track.length, at: "" });
    // The job is asked first, since it may complete the disc from a trusted set (ADR-0060); with none
    // it records why, and the set is refused.
    const proved = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body })) as { sources: unknown[]; pending?: boolean; reasons: string[] };
    assert.equal(proved.sources.length, 0, "every file proved is not the disc complete");
    assert.equal(proved.pending, true);
    await dispatch({ method: "POST", path: "/ether/job/prepare-item", body });
    const refused = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body })) as { sources: unknown[]; pending?: boolean; reasons: string[] };
    assert.notEqual(refused.pending, true);
    assert.match(refused.reasons[0] ?? "", /does not hold/);

    // The same name with the track restored (a re-import) is prepared, not refused by the old mark.
    const whole = gameHints("psx", { id: 9, title: "Set", parts: [...parts, { ...parts[0]!, rom: "Set (Track 02).bin", sha1: "9".repeat(40) }] });
    const again = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ item: { title: "Set", hints: whole }, partIndex: 0 }) })) as { pending?: boolean };
    assert.equal(again.pending, true);
  });

  it("stops at the first disc no source holds, instead of trying the rest of a set that cannot be whole", async () => {
    // Measured live, 2026-11-28: an 81-file set whose first file no archive held went on through the
    // other eighty, a call each, holding the one download lease while two other games waited behind
    // it. A set is served whole or not at all, so the first miss settles it.
    const { host, hints, parts } = await setUp(false, 3);
    const request = { item: { title: "Set", hints }, partIndex: 0 };
    const first = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: JSON.stringify(request) })) as {
      done?: boolean;
      continuation?: { next: number };
      progress: string;
    };
    assert.equal(first.done, true, JSON.stringify(first));
    assert.equal(first.continuation, undefined);
    assert.match(first.progress, /Disc 2/);
    assert.match(first.progress, /^No complete copy found\. .*stopped/);
    assert.doesNotMatch(first.progress, /Disc 3\)\.chd:/, "disc 3 was not tried");
    const mark = JSON.parse((await host.kv.get(setPreparedKey("psx", "Set")))!) as { missing: string[] };
    assert.deepEqual(mark.missing, [parts[1]!.sha1], "the mark names the disc that was tried and missed, not the one never tried");
  });

  it("prepares a set whose files were never tried, under a mark another set of the same name left", async () => {
    // Measured live, 2026-11-28: a game was an 81-file merged set whose preparation
    // stopped at its first file and marked all 81 unproved. A re-import then split it down to its own
    // cue and track, both among the 79 never tried, and the mark refused it (Ether's 409) with no
    // source ever asked for either file.
    const { host, hints, parts } = await setUp(false, 3);
    await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: JSON.stringify({ item: { title: "Set", hints }, partIndex: 0 }) });
    const split = gameHints("psx", { id: 9, title: "Set", parts: [parts[0]!, parts[2]!] });
    const answer = bodyOf(
      await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ item: { title: "Set", hints: split }, partIndex: 0 }) }),
    ) as { pending?: boolean; job?: string; reasons: string[] };
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(await host.kv.get(setPreparedKey("psx", "Set")), null, "the mark that did not describe this set is cleared");
  });
});

describe("an item's parts always fit Ether's hints", () => {
  // One item over 16 KiB fails the whole platform's publish; measured live on a Commodore PET title.
  const file = (i: number) => ({
    rom: `A rather long program file name number ${String(i).padStart(4, "0")}.prg`,
    sha1: sha1Hex(new Uint8Array([i & 255, i >> 8])),
    crc32: "0badf00d",
    size: 4096 + i,
  });
  const hintsBytes = (hints: unknown) => new TextEncoder().encode(JSON.stringify(hints)).length;

  it("keeps every tier under the limit, dropping detail before dropping files", () => {
    let sawSlim = false;
    let sawNone = false;
    for (const count of [2, 40, 90, 100, 110, 120, 400]) {
      const hints = gameHints("cpet", { id: count, title: "Set", parts: Array.from({ length: count }, (_, i) => ({ ...file(i), region: "", revision: "" })) });
      assert.ok(hintsBytes(hints) <= 16 * 1024, `${count} files: ${hintsBytes(hints)} bytes`);
      const parts = hints.parts as Array<{ crc32?: string }>;
      if (parts.length > 0 && hints.zipName === undefined && parts.every((part) => part.crc32 === undefined)) sawSlim = true;
      if (parts.length === 0) sawNone = true;
    }
    assert.ok(sawSlim, "some size publishes files without CRC-32 rather than nothing");
    assert.ok(sawNone, "a set too large for any tier publishes no parts");
  });

  it("answers a set with no published parts with a reason, not a crash", async () => {
    const host = new MemoryHost();
    configure({ host });
    const answer = bodyOf(
      await dispatch({
        method: "POST",
        path: "/ether/v1/kinds/platform/resolve",
        body: JSON.stringify({ item: { title: "Set", hints: { platformSlug: "cpet", parts: [] } }, partIndex: 0 }),
      }),
    ) as { sources: unknown[]; reasons: string[] };
    assert.equal(answer.sources.length, 0);
    assert.match(answer.reasons.join(" "), /too many files/);
  });
});

describe("preparing a set's next file from the archive the last one was in", () => {
  // Finding the archive is the expensive part: about 22 s a file of archive.org searches, measured
  // live on a 14-file Neo Geo set. The continuation carries the archive, and the next file is one
  // host extract against the cached copy.
  it("verifies the next file there, and passes the archive on", async () => {
    const discs = [1, 2, 3].map((n) => new Uint8Array(3000 + n).fill(n));
    const names = discs.map((_, i) => `Set (Disc ${i + 1}).chd`);
    const url = "https://archive.org/download/some-set/set.zip";
    const host = new MemoryHost({ network: { [url]: { bytes: zipBuild(discs.map((data, i) => ({ name: names[i]!, data }))) } } });
    configure({ host });
    const parts = discs.map((bytes, i) => ({
      rom: names[i]!,
      size: bytes.length,
      sha1: sha1Hex(bytes),
      crc32: zlibCrc32(bytes).toString(16).padStart(8, "0"),
      region: "",
      revision: "",
    }));
    const hints = gameHints("psx", { id: 9, title: "Set", parts });
    const archive = { url, name: "set.zip", label: "some-set/set.zip" };
    const reply = bodyOf(
      await dispatch({
        method: "POST",
        path: "/ether/job/prepare-item",
        body: JSON.stringify({ item: { title: "Set", hints }, partIndex: 0, continuation: { next: 1, archive } }),
      }),
    ) as { continuation?: { next: number; archive?: unknown }; progress: string };
    assert.match(reply.progress, /Disc 2\)\.chd: verified/, reply.progress);
    assert.deepEqual(reply.continuation, { next: 2, archive });
    assert.notEqual(await recallVerified(host.kv, parts[1]!.sha1), null, "remembered for the retried resolve");
    assert.equal(host.cached.length, 1, "one download, no search");
  });
});

describe("a part published with no size", () => {
  // The publisher writes `size ?? 0`; read back as a size, it filtered out every archive member.
  it("reads size 0 as unknown, so the digest decides", () => {
    assert.equal(toPart({ rom: "Game (USA).iso", sha1: "ab", crc32: "", size: 0 }).size, null);
    assert.equal(toPart({ rom: "Game (USA).iso", sha1: "ab", crc32: "", size: 2048 }).size, 2048);
  });
});

describe("a verified file whose blob the cache evicted", () => {
  // Ether's library cache evicts; the KV record does not. Measured live: 39 of 41 verified records
  // pointed at evicted blobs, and a prepared set streamed 39 bytes and stopped.
  async function setUp() {
    const host = new MemoryHost();
    configure({ host });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const discs = [1, 2].map((n) => new Uint8Array(2000 + n).fill(n));
    const parts = [];
    for (const [i, bytes] of discs.entries()) {
      const sha1 = sha1Hex(bytes);
      await rememberVerified(host.kv, sha1, { blob: await blobs.put(`disc${i}`, bytes), size: bytes.length, at: "" });
      parts.push({ rom: `Set (Disc ${i + 1}).chd`, size: bytes.length, sha1, crc32: zlibCrc32(bytes).toString(16).padStart(8, "0"), region: "", revision: "" });
    }
    const hints = gameHints("psx", { id: 9, title: "Set", parts });
    const resolve = async (partIndex: number) =>
      bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ item: { title: "Set", hints }, partIndex }) })) as {
        sources: Array<{ blobRef?: string }>;
        pending?: boolean;
      };
    const evict = async (sha1: string) => {
      const record = await recallVerified(host.kv, sha1);
      host.evict((ref) => ref !== record!.blob);
    };
    return { host, parts, resolve, evict };
  }

  it("is not served, and its record is dropped so the file is verified again", async () => {
    const { host, parts, evict } = await setUp();
    await evict(parts[1]!.sha1);
    const check = await checkVerified(host, parts[1]!.sha1);
    assert.deepEqual(check, { blob: null, evicted: true });
    assert.equal(await recallVerified(host.kv, parts[1]!.sha1), null);
    const alive = await checkVerified(host, parts[0]!.sha1);
    assert.equal(alive.evicted, false);
    assert.notEqual(alive.blob, null);
  });

  it("makes a prepared set prepare again instead of streaming a hole", async () => {
    const { host, parts, resolve, evict } = await setUp();
    await host.kv.put(setPreparedKey("psx", "Set"), JSON.stringify({ until: Date.now() + SET_PREPARED_MS, tries: 0, missing: [], sheets: [] }));
    assert.ok((await resolve(0)).sources[0]?.blobRef, "ready while every disc is in the cache");
    await evict(parts[1]!.sha1);
    const answer = await resolve(0);
    assert.equal(answer.pending, true, "an evicted disc sends the set back to preparing");
    assert.equal(await host.kv.get(setPreparedKey("psx", "Set")), null, "and clears the mark that hid it");
  });

  it("is not excused by a set mark when the eviction was noticed on another part first", async () => {
    // Resolving part 1 drops the dead record; part 0's next check then sees no record at all, which
    // is what a disc no source holds looks like. The mark names those, and this disc is not one.
    const { host, parts, resolve, evict } = await setUp();
    await host.kv.put(setPreparedKey("psx", "Set"), JSON.stringify({ until: Date.now() + SET_PREPARED_MS, tries: 0, missing: [], sheets: [] }));
    await evict(parts[1]!.sha1);
    await checkVerified(host, parts[1]!.sha1); // as a part-1 resolve would
    assert.equal(await recallVerified(host.kv, parts[1]!.sha1), null);
    assert.equal((await resolve(0)).pending, true);
  });

  it("refuses, rather than streams, a set with a disc the preparation could not prove", async () => {
    const { host, parts, resolve } = await setUp();
    await host.kv.delete(`verified:v2:${parts[1]!.sha1}`);
    await host.kv.put(setPreparedKey("psx", "Set"), JSON.stringify({ until: Date.now() + SET_PREPARED_MS, tries: 0, missing: [parts[1]!.sha1], sheets: [] }));
    const answer = await resolve(0);
    assert.equal(answer.pending, undefined);
    assert.equal(answer.sources.length, 0, "that disc would answer pending mid-stream (resolve(3) below)");
  });

  it("answers a later file of the set pending at once, rather than fetching it inside a playback call", async () => {
    // Measured live on v0.3.16: falling through to the index tier ran every such call to its five
    // second deadline, and five of those disabled the plugin.
    const { parts, resolve, evict } = await setUp();
    await evict(parts[1]!.sha1);
    const answer = await resolve(3); // parts: header 0, disc 1, header 1, disc 2, tail
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.sources.length, 0);
  });
});

describe("a 3DS cartridge asked for by its other name", () => {
  const cartridge = (platformSlug: string, romName: string): Game =>
    ({ platformSlug, fsName: romName, title: "Alpha", parts: [{ romName, size: 1, crc32: "", md5: "", sha1: "" }] }) as unknown as Game;

  it("answers to .cci and .3ds alike, the listed name first, on the 3DS alone", () => {
    assert.deepEqual(downloadNames(cartridge("3ds", "Alpha (USA).3ds")), ["Alpha (USA).3ds", "Alpha (USA).cci"]);
    assert.deepEqual(downloadNames(cartridge("3ds", "Alpha (USA).zcci")), ["Alpha (USA).zcci", "Alpha (USA).z3ds"]);
    assert.deepEqual(downloadNames(cartridge("3ds", "Alpha (USA).cia")), ["Alpha (USA).cia"]);
    assert.deepEqual(downloadNames(cartridge("gb", "Alpha (USA).3ds")), ["Alpha (USA).3ds"]);
  });
});
