// A disc platform's game served whole from Minerva's debrid copy (ADR-0071): the trusted archive
// archive.org also holds, when Minerva's file has its name and exactly its size; or a game only Minerva
// holds, listed at the size its set's torrent gives to the byte. The rule ADR-0070 set stands: a client
// is served exactly the name and size its listing gave it, or refused.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { configure } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { crc32, sha1, zipBuild } from "../src/testing/digest.ts";
import { DIGEST_BUCKETS, LOOKUP_BUCKETS, archiveUrl } from "../src/providers/collections.ts";
import { SHARDS } from "../src/sources/remote-streams.ts";
import { MinervaProvider, TORRENT_FETCH_MS, clearStoredIndexes, minervaKey, torrentKey, type MinervaFile, type MinervaIndex } from "../src/providers/minerva.ts";
import { decideCopy, listedArchives } from "../src/intake/listed-copy.ts";
import { QUICKER_SOURCE } from "../src/sources/ticket-scope.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { toBytes, utf8Encode } from "../src/sources/bytes.ts";
import { clearReleaseFilesMemo } from "../src/sources/release-files.ts";
import { DEBRID_OFFERS_KEY } from "../src/sources/debrid-offers.ts";
import { TORRENT_READ_CHUNK, readTorrentFiles } from "../src/sources/torrent.ts";
import type { Game } from "../src/catalogue.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { rommClient, type ResolveAnswer } from "../src/testing/romm-client.ts";
import { bencode } from "./bencode.ts";
import { quickClock } from "./clock.ts";

quickClock();

const SET_PATH = "Redump/Nintendo - GameCube - NKit RVZ [zstd-19-128k]/";
const HASH = "3123456789abcdef0123456789abcdef01234567";
const ROM_ID = 9100100;
const TORRENT_PATH = "Minerva_Myrient_v0.3/Minerva_Myrient - Redump - Nintendo - GameCube - NKit RVZ [zstd-19-128k].torrent";
const TORRENT_URL = `https://minerva-archive.org/assets/${TORRENT_PATH.split("/").map(encodeURIComponent).join("/")}`;

/** A set torrent as Minerva publishes it: the files, then piece hashes making up nearly all of it. */
function setTorrent(files: Array<{ name: string; length: number; folders?: string[] }>, piecesBytes = 4096): Uint8Array {
  return bencode({
    announce: "udp://tracker.example:1337/announce",
    "created by": "test",
    info: {
      files: files.map((file) => ({ length: file.length, path: [...(file.folders ?? ["Redump", "Nintendo - GameCube - NKit RVZ [zstd-19-128k]"]), file.name] })),
      name: "Minerva_Myrient",
      "piece length": 16_777_216,
      pieces: new Uint8Array(piecesBytes),
    },
  });
}

/** A set listing in the measured shape, sizes rounded as the page prints them. */
function listing(files: Array<{ name: string; shown: string }>): string {
  return `<html><body>${files
    .map(
      (file, n) => `<div class="entry" data-name="${file.name.toLowerCase()}">
    <a href="/rom?id=${ROM_ID + n}" draggable="false">${file.name}</a>
    <span>${file.shown}</span>
    <a href="javascript:void(0)" onclick="downloadMagnet('magnet:?xt=urn:btih:${HASH}&amp;dn=Minerva_Myrient')">&#129522;</a>
</div>`,
    )
    .join("\n")}</body></html>`;
}

/** A file page, carrying the set's torrent path in its `rom-data` JSON. */
const ROM_PAGE = `<html><body><script id="rom-data" type="application/json">${JSON.stringify({
  id: ROM_ID,
  torrents: TORRENT_PATH,
  magnet: `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient`,
})}</script></body></html>`;

describe("a set torrent's file list", () => {
  it("is read from the front and stops at its end, within the guest's read limit", async () => {
    // Real size: Minerva's Wii set torrent lists 3,847 files in about 500 KB ahead of 7,847,220
    // bytes of piece hashes (measured 2026-12-01). Here 4,000 files and 8 MB of hashes.
    const files = Array.from({ length: 4_000 }, (_, n) => ({ name: `Game ${String(n).padStart(4, "0")} - A Long Subtitle Like Redump's (USA) (En,Fr,De,Es,It).zip`, length: 3_000_000_000 + n * 7 }));
    const torrent = setTorrent(files, 8_000_000);
    const reads: number[] = [];
    const ceiling = 8 << 20;
    const listed = await readTorrentFiles(async (range) => {
      assert.ok(range.length <= ceiling, `a read of ${range.length} bytes is over the host's ceiling`);
      reads.push(range.length);
      return torrent.subarray(range.offset, range.offset + range.length);
    }, torrent.length, ceiling);
    assert.equal(listed.length, files.length);
    assert.equal(listed[3_999]!.length, files[3_999]!.length, "each length exact");
    assert.equal(listed[17]!.path.slice(-1)[0], files[17]!.name);
    const read = reads.reduce((sum, length) => sum + length, 0);
    assert.ok(read <= TORRENT_READ_CHUNK, `${read} bytes read of ${torrent.length}: the piece hashes are never read`);
  });

  it("reads on in chunks when the list is longer than one, and a smaller ceiling holds", async () => {
    const files = Array.from({ length: 1_500 }, (_, n) => ({ name: `Game ${n} (Japan).zip`, length: n + 1 }));
    const torrent = setTorrent(files, 100_000);
    let calls = 0;
    const listed = await readTorrentFiles(async (range) => {
      calls += 1;
      assert.ok(range.length <= 4096);
      return torrent.subarray(range.offset, range.offset + range.length);
    }, torrent.length, 4096);
    assert.equal(listed.length, 1_500);
    assert.ok(calls < torrent.length / 4096, "stops before the hashes");
  });

  it("refuses a one-file torrent and a file that is not bencode", async () => {
    const one = bencode({ info: { length: 5, name: "x.zip", "piece length": 16384, pieces: new Uint8Array(20) } });
    await assert.rejects(readTorrentFiles(async (r) => one.subarray(r.offset, r.offset + r.length), one.length, 1 << 20), /one file/);
    const html = utf8Encode("<html>not a torrent</html>");
    await assert.rejects(readTorrentFiles(async (r) => html.subarray(r.offset, r.offset + r.length), html.length, 1 << 20), /not a torrent/);
  });
});

describe("a disc platform's Minerva set is indexed at its torrent's exact sizes (ADR-0071)", () => {
  const FILES = [
    { name: "Legend of Zelda, The - The Wind Waker (USA).zip", shown: "823.46 MB", length: 863_455_489 },
    { name: "Gun (USA).zip", shown: "1.07 GB", length: 1_152_328_265 },
  ];

  function host(): MemoryHost {
    return new MemoryHost({
      network: {
        [`https://minerva-archive.org/browse/${SET_PATH.split("/").map(encodeURIComponent).join("/").replace(/%28/g, "(").replace(/%29/g, ")")}`]: { bytes: utf8Encode(listing(FILES)), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${ROM_ID}`]: { bytes: utf8Encode(ROM_PAGE), contentType: "text/html" },
        [TORRENT_URL]: { bytes: setTorrent(FILES), contentType: "application/x-bittorrent" },
      },
    });
  }

  it("reads the torrent once, keeps each file's length by infohash, and marks the size exact", async () => {
    const memory = host();
    const minerva = new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } });
    const built = await minerva.ensureIndex("ngc");
    const index: MinervaIndex | null = built.index;
    assert.ok(index !== null);
    for (const file of FILES) {
      const indexed: MinervaFile | undefined = index.files.find((entry) => entry.name === file.name);
      assert.equal(indexed?.size, file.length, `${file.name}: the torrent's length, not the listing's ${file.shown}`);
      assert.equal(indexed?.exact, true);
    }
    assert.ok((await memory.kv.get(torrentKey(HASH, SET_PATH))) !== null, "kept by infohash and set");
    assert.equal(memory.cached.filter((request) => request.url === TORRENT_URL).length, 1);
    // The torrent is a temporary: read and deleted.
    // A rebuild (a day on) reads the listing again and the torrent not at all.
    const again = new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } }, { ttlMs: 0 });
    await memory.kv.delete(minervaKey("ngc"));
    const rebuilt = await again.ensureIndex("ngc");
    assert.equal(rebuilt.index?.files.find((entry) => entry.name === FILES[0]!.name)?.size, FILES[0]!.length);
    assert.equal(memory.cached.filter((request) => request.url === TORRENT_URL).length, 1, "fetched once per infohash");
  });

  it("reads the set's magnet from the first file's page when the listing carries none (2026-12-13)", async () => {
    // Since 2026-12-13 a listing's buttons fetch the magnet when pressed, so the page holds none, and
    // every Minerva set was left unreadable: "the listing links no magnet". The file page still has it.
    const bare = listing(FILES).replace(/onclick="downloadMagnet\('[^']*'\)"/g, 'onclick="downloadFile(1)"');
    assert.doesNotMatch(bare, /magnet:/);
    const base = host();
    const network = (base as unknown as { network: Record<string, { bytes: Uint8Array; contentType: string }> }).network;
    for (const url of Object.keys(network)) if (url.includes("/browse/")) network[url] = { bytes: utf8Encode(bare), contentType: "text/html" };
    const memory = new MemoryHost({ network });
    const { index } = await new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } }).ensureIndex("ngc");
    assert.ok(index !== null);
    assert.equal(index.files.length, FILES.length);
    assert.equal(index.files[0]?.exact, true, "the torrent was read, so the magnet was found");
  });

  it("waits out Minerva's 429 on the file page and asks again (seen on 0.60.20)", async () => {
    // Seen live: the file page asked right after the set's listing answered 429, `Retry-After: 1`,
    // and the set was indexed at its rounded sizes for a day.
    const base = host();
    let refused = 0;
    const memory = new MemoryHost({
      network: (base as unknown as { network: Record<string, never> }).network,
      respond: (request) => {
        if (!request.url.includes("/rom?id=") || refused > 0) return undefined;
        refused += 1;
        return { status: 429, body: "slow down", headers: { "retry-after": "1" } };
      },
    });
    const { index } = await new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } }).ensureIndex("ngc");
    assert.equal(refused, 1);
    assert.equal(index?.files[0]?.exact, true);
  });

  it("leaves a set whose torrent there is no time for to the next call, not as unreadable", async () => {
    // Seen on 0.60.19: a play's job reached the index with too little of its slice left for the torrent,
    // and the GameCube set was reported "no set for ngc could be read", with no continuation.
    const memory = host();
    const minerva = new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } });
    const short = await minerva.ensureIndex("ngc", { deadlineAt: Date.now() + TORRENT_FETCH_MS - 1_000 });
    assert.equal(short.needsFetch, true, JSON.stringify(short.reasons));
    assert.doesNotMatch(short.reasons.join(" "), /could be read/);
    assert.deepEqual(memory.cached.filter((request) => !request.url.includes("/browse/")), []);
    const later = await minerva.ensureIndex("ngc");
    assert.equal(later.index?.files[0]?.exact, true);
  });

  it("keeps the lengths of every set a shared torrent holds, so it is read once", async () => {
    const memory = host();
    const network = (memory as unknown as { network: Record<string, { bytes: Uint8Array; contentType?: string }> }).network;
    const other = { name: "Panzer (USA).chd", shown: "400 MB", length: 412_345_678 };
    network[TORRENT_URL] = { bytes: setTorrent([...FILES, { ...other, folders: ["Uploader", "Saturn"] }, { name: "x.txt", length: 5, folders: ["Uploader", "Notes"] }]) };
    network["https://minerva-archive.org/browse/Uploader/Saturn/"] = { bytes: utf8Encode(listing([other])), contentType: "text/html" };
    const minerva = new MinervaProvider(memory, { platformSets: { ngc: SET_PATH, saturn: "Uploader/Saturn/" } });
    await minerva.ensureIndex("ngc");
    assert.equal(await memory.kv.get(torrentKey(HASH, "Uploader/Notes/")), null, "no platform's set");
    const { index } = await minerva.ensureIndex("saturn");
    assert.deepEqual([index?.files[0]?.size, index?.files[0]?.exact], [other.length, true]);
    assert.equal(memory.cached.filter((request) => request.url === TORRENT_URL).length, 1);
  });

  it("fetches one torrent a call for maintenance, however little time the stored listings leave (0.60.214)", async () => {
    // PlayStation 3's fourteen stored listings used up the torrent's reserve on every call, so maintenance
    // read them again every 15 minutes, indexed nothing and never reached the platforms after it.
    const memory = host();
    const minerva = new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } });
    const short = () => ({ deadlineAt: Date.now() + TORRENT_FETCH_MS - 1_000 });
    assert.equal((await minerva.ensureIndex("ngc", short())).needsFetch, true, "the listing is stored, the torrent is not");
    const stuck = await minerva.ensureIndex("ngc", short());
    assert.deepEqual([stuck.needsFetch, stuck.advanced], [true, 0]);
    const moved = await minerva.ensureIndex("ngc", { ...short(), mustAdvance: true });
    assert.equal(moved.needsFetch, undefined);
    assert.equal(moved.index?.files[0]?.exact, true);
  });

  it("keeps the listing's rounding, unlisted, when the torrent cannot be read, and says why", async () => {
    const memory = host();
    delete (memory as unknown as { network: Record<string, unknown> }).network[TORRENT_URL];
    const minerva = new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } });
    const { index, reasons } = await minerva.ensureIndex("ngc");
    assert.equal(index?.files[0]?.exact, undefined);
    assert.match(reasons.join(" "), /its torrent could not be read/);
  });

  it("does not read a cartridge platform's torrent", async () => {
    const memory = new MemoryHost({
      network: {
        "https://minerva-archive.org/browse/No-Intro/Nintendo%20-%20Virtual%20Boy/": { bytes: utf8Encode(listing([{ name: "Red Alarm (Japan).zip", shown: "1.00 MB" }])), contentType: "text/html" },
      },
    });
    const minerva = new MinervaProvider(memory, { platformSets: { virtualboy: "No-Intro/Nintendo - Virtual Boy/" } });
    await minerva.ensureIndex("virtualboy");
    assert.equal(memory.requests.some((request) => request.url.includes("/rom?id=")), false);
    assert.deepEqual(memory.cached.filter((request) => !request.url.includes("/browse/")), []);
  });
});

describe("a GameCube game served from Minerva's debrid (ADR-0071)", () => {
  const RVZ = utf8Encode("RVZ\u0001 a compressed image, not the catalogue's ISO");
  const BOTH = "Duel Masters - Nettou! Battle Arena (Japan)";
  const ONLY = "Gun (USA)";
  const AO_SET = "example-gamecube-set";
  const ONLY_SIZE = 1_152_328_265;

  function game(id: number, title: string): { game: Game; part: { rom: string; sha1: string; crc32: string; size: number } } {
    const iso = utf8Encode(`${title} iso `.repeat(40));
    const part = { rom: `${title}.iso`, sha1: sha1(iso), crc32: crc32(iso), size: 1_459_978_240 };
    return {
      game: { id, platformSlug: "ngc", title, fsName: part.rom, region: "", revision: "", parts: [{ romName: part.rom, size: part.size, crc32: part.crc32, md5: "", sha1: part.sha1 }] } as Game,
      part,
    };
  }
  const A = { id: 5101, ...game(5101, BOTH) };
  const B = { id: 5102, ...game(5102, ONLY) };

  /**
   * A test instance: archive.org's trusted set holds BOTH's zip (no proven ISO for either game);
   * Minerva's set holds BOTH's zip at `minervaSize` and ONLY's; the debrid holds the set when `held`.
   */
  async function instance(options: { minervaSize?: (zip: Uint8Array) => number; held?: boolean } = {}) {
    const zip = zipBuild([{ name: `${BOTH}.rvz`, data: RVZ }]);
    const aoUrl = archiveUrl({ identifier: AO_SET, name: `${BOTH}.zip`, size: zip.length } as Parameters<typeof archiveUrl>[0]);
    const minervaFiles = [
      { name: `${BOTH}.zip`, shown: "1.00 KB", length: options.minervaSize?.(zip) ?? zip.length },
      { name: `${ONLY}.zip`, shown: "1.07 GB", length: ONLY_SIZE },
    ];
    const listingUrl = `https://minerva-archive.org/browse/${SET_PATH.split("/").map(encodeURIComponent).join("/").replace(/%28/g, "(").replace(/%29/g, ")")}`;
    const memory = new MemoryHost({
      network: {
        [aoUrl]: { bytes: zip },
        [listingUrl]: { bytes: utf8Encode(listing(minervaFiles)), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${ROM_ID}`]: { bytes: utf8Encode(ROM_PAGE), contentType: "text/html" },
        [TORRENT_URL]: { bytes: setTorrent(minervaFiles) },
      },
    });
    const releaseFiles: unknown[] = [];
    (memory as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string }) => {
        releaseFiles.push(query);
        if (query.kind !== "release_files") return {};
        return {
          candidates: [
            options.held === false
              ? { infoHash: HASH.toUpperCase() }
              : { infoHash: HASH.toUpperCase(), cached: true, files: minervaFiles.map((file, index) => ({ index, path: `Minerva_Myrient/${SET_PATH}${file.name}` })) },
          ],
        };
      },
    };
    await indexSets(memory, "ngc", [{ identifier: AO_SET, files: [{ name: `${BOTH}.zip`, size: zip.length }] }]);
    await trustSets(memory, [
      { slug: "ngc", id: AO_SET },
      { slug: "ngc", host: "minerva", id: SET_PATH },
    ]);
    await new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } }).ensureIndex("ngc");
    configure({ host: memory, catalogue: new InMemoryCatalogue([A.game, B.game]) });
    return { memory, zip, releaseFiles, aoUrl };
  }

  // A RomM client and Ether around these games (`src/testing/romm-client.ts`).
  const client = rommClient("ngc");
  const asClient = (g: typeof A) => ({ id: g.id, title: g.game.title, part: g.part });
  const get = client.get;
  const listed = async (id: number) => await client.listed({ id });
  type Answer = ResolveAnswer;
  const resolve = async (g: typeof A, scoped: object): Promise<Answer> => await client.resolve(asClient(g), scoped);
  const job = async (g: typeof A, scoped: object) => await client.job(asClient(g), scoped);
  /** The ticket a client's download of the listed name mints, then Ether's resolve of it. */
  async function ticket(memory: MemoryHost, g: typeof A, name: string): Promise<{ scoped: object; answer: Answer }> {
    const minted = await client.ticket(memory, asClient(g), name);
    assert.equal(minted.status, 302);
    return { scoped: minted.scoped, answer: minted.answer };
  }

  beforeEach(() => {
    mock.method(console, "log", () => undefined);
    clearReleaseFilesMemo();
    clearStoredIndexes();
  });
  afterEach(() => mock.restoreAll());

  it("lists a game archive.org also has as the archive, and serves the debrid's same file first", async () => {
    const { memory, zip } = await instance();
    const entry = await listed(A.id);
    assert.equal(entry.fs_name, `${BOTH}.zip`, "the listing stays as ADR-0070 made it");
    assert.equal(entry.fs_size_bytes, zip.length);
    const { scoped, answer } = await ticket(memory, A, entry.fs_name);
    // The ticket says the size the listing did, so a copy of another size cannot answer it.
    const source = `${QUICKER_SOURCE}:${zip.length}`;
    assert.equal(memory.tickets.slice(-1)[0]?.source, source);
    const [debrid] = answer.sources;
    assert.equal(debrid?.id, source, JSON.stringify(answer));
    assert.equal(debrid?.pattern, "release");
    assert.equal(debrid?.mime, "application/zip", "the archive whole: no member opened");
    assert.equal(debrid?.size, entry.fs_size_bytes);
    assert.equal(debrid?.release?.file, entry.fs_name);
    assert.equal(debrid?.release?.cachedOnly, true, "a set torrent is never queued at the debrid");
    assert.equal((debrid as unknown as Record<string, unknown>).container, undefined);
    assert.equal(answer.pending, true, "archive.org's copy is the job behind it");
    assert.equal(memory.cached.some((request) => request.url.includes(AO_SET)), false, "nothing fetched from archive.org yet");

    // The debrid's copy failed to open: Ether asks again (it keeps a source that opened). archive.org's.
    const retry = await resolve(A, scoped);
    assert.equal(retry.sources.length, 0, JSON.stringify(retry));
    assert.equal(retry.pending, true);
    assert.match(retry.reasons?.join(" ") ?? "", /passed by/);
    assert.equal((await job(A, scoped)).done, true);
    const served = await resolve(A, scoped);
    assert.equal(served.sources[0]?.id, source);
    assert.equal(served.sources[0]?.pattern, "download");
    assert.deepEqual(toBytes(await memory.cache.open(served.sources[0]!.blobRef!)), zip, "archive.org's bytes, as listed");
    assert.ok((await memory.kv.get(DEBRID_OFFERS_KEY))?.includes("failed"), "the failure is remembered, and lapses");
  });

  it("serves archive.org's copy when Minerva's is another size, or the debrid does not hold it", async () => {
    for (const shape of [
      { name: "another size", options: { minervaSize: (zip: Uint8Array) => zip.length + 1 } },
      { name: "not held", options: { held: false } },
    ]) {
      const { memory, zip } = await instance(shape.options);
      const entry = await listed(A.id);
      assert.equal(entry.fs_size_bytes, zip.length, shape.name);
      const { scoped, answer } = await ticket(memory, A, entry.fs_name);
      assert.equal(answer.sources.length, 0, `${shape.name}: ${JSON.stringify(answer)}`);
      assert.equal(answer.pending, true);
      assert.equal((await job(A, scoped)).done, true);
      const served = await resolve(A, scoped);
      assert.deepEqual(toBytes(await memory.cache.open(served.sources[0]!.blobRef!)), zip, shape.name);
    }
  });

  it("lists a game only Minerva holds at its torrent's exact size, and serves exactly that file", async () => {
    const { memory } = await instance();
    const entry = await listed(B.id);
    assert.equal(entry.fs_name, `${ONLY}.zip`);
    assert.equal(entry.fs_size_bytes, ONLY_SIZE, "the torrent's length, not the listing's 1.07 GB");
    assert.equal(entry.files[0].file_size_bytes, ONLY_SIZE);
    assert.equal(entry.files[0].sha1_hash, null);
    assert.equal((await get(`/api/roms/${B.id}/content/${encodeURIComponent(B.part.rom)}`)).status, 404, "the ISO's name is not this listing's");
    const { scoped, answer } = await ticket(memory, B, entry.fs_name);
    assert.equal(answer.pending, undefined, "nothing else to fall back on");
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
    const [source] = answer.sources;
    assert.equal(source!.id, `${QUICKER_SOURCE}:${ONLY_SIZE}`);
    assert.equal(source!.release?.file, entry.fs_name);
    assert.equal(source!.release?.infoHash, HASH.toUpperCase());
    assert.equal(source!.size, entry.fs_size_bytes);
    assert.equal(source!.mime, "application/zip");
    const fetchedBefore = memory.cached.length;
    assert.match((await job(B, scoped)).progress ?? "", /debrid alone/);
    assert.equal(memory.cached.length, fetchedBefore, "the job fetches nothing in its place");
  });

  it("refuses a game only Minerva holds when the debrid does not hold it, with the reason", async () => {
    const { memory } = await instance({ held: false });
    const entry = await listed(B.id);
    assert.equal(entry.fs_size_bytes, ONLY_SIZE, "listed all the same: the listing asks no debrid");
    const { answer } = await ticket(memory, B, entry.fs_name);
    assert.equal(answer.sources.length, 0);
    assert.equal(answer.pending, undefined);
    assert.match(answer.reasons?.join(" ") ?? "", /only a torrent holds this game, and the operator's debrid does not hold its torrent/);
  });

  it("offers Ether's own player the same file first, beside archive.org's job", async () => {
    const { memory } = await instance();
    const answer = await resolve(A, {});
    assert.equal(answer.sources[0]?.release?.file, `${BOTH}.zip`, JSON.stringify(answer));
    assert.equal(answer.sources[0]?.mime, "application/zip");
    assert.equal(answer.pending, true);
    const only = await resolve(B, {});
    assert.equal(only.sources[0]?.release?.file, `${ONLY}.zip`, JSON.stringify(only));
    assert.equal(only.sources[0]?.size, ONLY_SIZE);
    void memory;
  });

  it("costs a listing no host call per game: 120 games only Minerva holds", async () => {
    const titles = Array.from({ length: 120 }, (_, n) => `Only Game ${String(n).padStart(3, "0")} (Japan)`);
    const files = titles.map((title, n) => ({ name: `${title}.zip`, shown: "1.00 GB", length: 1_000_000_000 + n }));
    const listingUrl = `https://minerva-archive.org/browse/${SET_PATH.split("/").map(encodeURIComponent).join("/").replace(/%28/g, "(").replace(/%29/g, ")")}`;
    const memory = new MemoryHost({
      network: {
        [listingUrl]: { bytes: utf8Encode(listing(files)), contentType: "text/html" },
        [`https://minerva-archive.org/rom?id=${ROM_ID}`]: { bytes: utf8Encode(ROM_PAGE), contentType: "text/html" },
        [TORRENT_URL]: { bytes: setTorrent(files) },
      },
    });
    await indexSets(memory, "ngc", [{ identifier: "example-gamecube-set", files: [{ name: "Something Else (USA).zip", size: 10 }] }]);
    await trustSets(memory, [{ slug: "ngc", host: "minerva", id: SET_PATH }]);
    await new MinervaProvider(memory, { platformSets: { ngc: SET_PATH } }).ensureIndex("ngc");
    clearStoredIndexes();
    const games = titles.map((title, n) => ({ id: 7000 + n, platformSlug: "ngc", title, parts: [{ romName: `${title}.iso`, sha1: sha1(utf8Encode(title)), size: 1_459_978_240 }] }));
    const reads = { kv: 0, cache: 0 };
    const kvGet = memory.kv.get.bind(memory.kv);
    const cacheOpen = memory.cache.open.bind(memory.cache);
    mock.method(memory.kv, "get", (key: string) => (reads.kv++, kvGet(key)));
    mock.method(memory.cache, "open", (ref: string) => (reads.cache++, cacheOpen(ref)));
    const listedNow = await listedArchives(memory, games);
    assert.equal(listedNow.size, games.length, "every game is listed as Minerva's file");
    assert.equal(listedNow.get(7005)?.size, 1_000_000_005);
    // Bounded by the platform, as ADR-0070's: Minerva adds its index pointer and one blob.
    assert.ok(reads.kv <= 3 + SHARDS, `${reads.kv} KV reads for ${games.length} games`);
    assert.ok(reads.cache <= DIGEST_BUCKETS + LOOKUP_BUCKETS + 2, `${reads.cache} blob reads for ${games.length} games`);
  });

  it("is one decision: the listing, the ticket and the player agree on name and size", async () => {
    for (const shape of [{}, { held: false }, { minervaSize: (zip: Uint8Array) => zip.length + 9 }]) {
      const { memory } = await instance(shape);
      const decided = await listedArchives(memory, [A.game, B.game]);
      for (const g of [A, B]) {
        const entry = await listed(g.id);
        const said = decided.get(g.id);
        assert.equal(entry.fs_name, said?.name);
        assert.equal(entry.fs_size_bytes, said?.size);
        const decision = await decideCopy(memory, { platformSlug: "ngc", title: g.game.title, part: g.part });
        assert.ok(decision.kind === "quicker" || decision.kind === "debrid", decision.kind);
        for (const scoped of [{ source: QUICKER_SOURCE }, {}]) {
          const answer = await resolve(g, scoped);
          for (const source of answer.sources) {
            // Ether's own player may also be offered the catalogue's file under its checksum, which
            // Ether checks the bytes against: never another file. A client's download is scoped.
            if (!("source" in scoped) && (source.sha1s ?? []).includes(g.part.sha1)) continue;
            assert.equal(source.size, entry.fs_size_bytes, `${g.game.title} ${JSON.stringify(scoped)}: ${source.id} is the listed size`);
            if (source.release !== undefined) assert.equal(source.release.file, entry.fs_name, `${source.id} is the listed name`);
          }
        }
        clearReleaseFilesMemo();
        await memory.kv.delete(DEBRID_OFFERS_KEY);
      }
    }
  });
});
