// A multi-disc game's CHDs zipped for Grout (ADR-0070, amended 2026-12-19).
//
// Since 2026-12-17 Argosy is listed a multi-disc PlayStation game whose every disc a trusted Redump CHD
// set holds as one CHD a disc. Grout unpacks one ZIP of a multi-file game and launches the playlist in
// it, and was still listed the ZIP of every disc's cue sheet and tracks: one three-disc game is
// 2,881,609,472 bytes that way, and 482,492,749 + 465,431,282 + 420,211,722 as its CHDs. Here the game
// is published as the stored ZIP of its CHDs and `<title>.m3u`, and Grout is listed and served it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { CollectionIndexer, itemFileUrl } from "../src/providers/collections.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { toBytes, utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { platformId } from "../src/romm/payload.ts";
import { Publisher, publishedSelection } from "../src/intake/publish.ts";
import { chdSetKey, chdSetPlan, chdSetSource, chdSetsToken, noteChdSetAbsent } from "../src/intake/chd-set.ts";
import { GIVEN_UP_TRIES } from "../src/sources/remote-streams.ts";
import { RETRY_WAITS_MS } from "../src/sources/retry-wait.ts";
import { CHD_SOURCE } from "../src/sources/ticket-scope.ts";
import type { KindItemInput } from "../src/host.ts";
import type { IndexStore, PlatformMeta, StoredGame } from "../src/sources/store.ts";
import type { Game } from "../src/catalogue.ts";

const TITLE = "Final Fantasy VII (USA)";
const DISC = (n: number) => `${TITLE} (Disc ${n})`;
const CHD_SET = "example_psx_chd";
const pathOf = (n: number) => `CHD-USA/${DISC(n)}.chd`;
const urlOf = (n: number) => itemFileUrl(CHD_SET, pathOf(n));
/** A CHD as a test holds it: the format's tag first, then the disc's own bytes. */
const chdOf = (n: number) => new Uint8Array([...utf8Encode("MComprHD"), 0, 0, 0, 124, 0, 0, 0, 5, ...utf8Encode("cdlzcdzlcdfl"), ...new Array(4_000 + n).fill(n)]);
const CRC = (n: number) => crc32(chdOf(n)).toString(16).padStart(8, "0");
const GAME_ID = 5501;

const discFiles = (discs: number[]) =>
  discs.flatMap((disc) => [
    { rom: `${DISC(disc)}.cue`, sha1: String(disc).repeat(40), crc32: "11111111", size: 100 },
    { rom: `${DISC(disc)}.bin`, sha1: String(disc + 4).repeat(40), crc32: "22222222", size: 1_000_000 + disc },
  ]);
const FILES = discFiles([1, 2, 3]);

function storedOf(files: ReadonlyArray<(typeof FILES)[number]> = FILES): StoredGame {
  return { id: GAME_ID, title: TITLE, parts: files.map((file) => ({ ...file, region: "USA", revision: "" })) } as StoredGame;
}

function gameOf(files: ReadonlyArray<(typeof FILES)[number]> = FILES): Game {
  return {
    id: GAME_ID,
    platformSlug: "psx",
    title: TITLE,
    fsName: TITLE,
    region: "USA",
    revision: "",
    parts: files.map((file) => ({ romName: file.rom, size: file.size, crc32: file.crc32, md5: "", sha1: file.sha1 })),
  } as Game;
}

const META: PlatformMeta = {
  blob: undefined as never,
  slug: "psx",
  label: "PlayStation",
  games: 1,
  records: 1,
  shaShards: 1,
  crcShards: 1,
  gameShards: 1,
  idBuckets: [0],
  source: { url: "https://example.test/psx.dat", authority: "redump", license: "", header: "Redump" },
  builtAt: "2026-12-19T00:00:00Z",
  rejected: 0,
};

function storeOf(games: StoredGame[]): IndexStore {
  return {
    writeSearch: async () => undefined,
    platform: async () => ({ ...META, games: games.length, records: games.length }),
    games: async (_slug: string, offset: number, limit: number) => games.slice(offset, offset + limit),
    platforms: async () => [META],
  } as unknown as IndexStore;
}

/** The index of the CHD set (each CHD with the CRC-32 archive.org publishes), trusted, the game published. */
async function setup(options: { chds?: readonly number[]; files?: ReadonlyArray<(typeof FILES)[number]>; crc?: boolean } = {}) {
  const chds = options.chds ?? [1, 2, 3];
  const files = options.files ?? FILES;
  const host = new MemoryHost({ network: Object.fromEntries(chds.map((n) => [urlOf(n), { bytes: chdOf(n) }])) });
  await indexSets(host, "psx", [
    {
      identifier: CHD_SET,
      files: chds.map((n) => ({ name: pathOf(n), size: chdOf(n).length, sha1: String(n).repeat(39) + "c", ...(options.crc === false ? {} : { crc32: CRC(n) }) })),
    },
  ]);
  await trustSets(host, [{ slug: "psx", id: CHD_SET }]);
  const items: KindItemInput[] = [];
  const upsert = host.kinds.upsert;
  host.kinds.upsert = (kind: string, batch: KindItemInput[]) => {
    items.push(...batch);
    return upsert(kind, batch);
  };
  await new Publisher(host, storeOf([storedOf(files)])).publish("psx");
  configure({ host, catalogue: new InMemoryCatalogue([gameOf(files)]) });
  return { host, item: items.find((item) => item.id === `game.psx.${GAME_ID}`)! };
}

const ARGOSY = { "User-Agent": "okhttp/4.12.0" };
const GROUT = { "User-Agent": "Go-http-client/1.1" };
const get = async (path: string, headers: Record<string, string>) => await dispatch({ method: "GET", path, headers });
const bodyOf = (response: { body: unknown }): any => (typeof response.body === "string" ? JSON.parse(response.body) : response.body);
const listed = async (headers: Record<string, string>) =>
  (bodyOf(await get(`/api/roms?platform_ids=${platformId("psx")}&limit=10`, headers)).items as Array<Record<string, any>>).find((entry) => entry.id === GAME_ID)!;

const request = (item: KindItemInput, partIndex: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ libraryKey: "lib", item: { id: item.id, title: TITLE, hints: item.hints }, partIndex, ...extra });
const resolve = async (item: KindItemInput, partIndex: number, extra: Record<string, unknown> = {}) =>
  bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request(item, partIndex, extra) }));
const job = async (item: KindItemInput, partIndex: number, extra: Record<string, unknown> = {}) =>
  bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request(item, partIndex, extra) }));

beforeEach(() => mock.method(console, "log", () => undefined));
afterEach(() => mock.restoreAll());

describe("a platform's index of its sets' CHDs", () => {
  it("keeps each CHD's CRC-32 as archive.org publishes it", async () => {
    const { host } = await setup();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const images = await new CollectionIndexer(host.kv, { blobs }).allDiscImages("psx", blobs);
    assert.deepEqual(images.map((image) => image.crc32).sort(), [1, 2, 3].map(CRC).sort());
  });
});

describe("a multi-disc PlayStation game whose every disc a trusted CHD set holds, for Grout", () => {
  it("is published as the stored ZIP of its CHDs and its playlist, its cue sheets and tracks beside them", async () => {
    const { item } = await setup();
    const hints = item.hints as { parts: Array<{ rom?: string; size: number; crc32?: string }>; zipName: string; catalogue: unknown[]; chdSet: unknown[] };
    assert.deepEqual(hints.parts.filter((part) => part.rom !== undefined).map((part) => [part.rom, part.size, part.crc32]), [1, 2, 3].map((n) => [`${DISC(n)}.chd`, chdOf(n).length, CRC(n)]));
    assert.equal(hints.parts.length, 7, "a header before each CHD, and the playlist and directory last");
    assert.equal(hints.zipName, TITLE);
    assert.equal(hints.catalogue.length, FILES.length);
    assert.equal(hints.chdSet.length, 3);
  });

  it("is listed to Grout as the folder set it was, at the size of that ZIP, and downloaded as the item itself", async () => {
    const { host, item } = await setup();
    const size = (item.hints as { parts: Array<{ size: number }> }).parts.reduce((sum, part) => sum + part.size, 0);
    const entry = await listed(GROUT);
    assert.equal(entry.has_multiple_files, true, "Grout unpacks it");
    assert.equal(entry.fs_name, TITLE);
    assert.equal(entry.fs_name_no_ext, TITLE, "Grout's folder, and its playlist's name");
    assert.equal(entry.fs_size_bytes, size);
    assert.equal(entry.files.length, 1);
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
    assert.ok(size < 3 * 1_000_000, "the CHDs, not the tracks");
    for (const name of [TITLE, `${TITLE}.zip`]) {
      const response = await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(name)}`, GROUT);
      assert.equal(response.status, 302, String(response.body));
      assert.equal(host.tickets.slice(-1)[0]?.source, undefined, "the whole item, unscoped");
      assert.equal(host.tickets.slice(-1)[0]?.partIndex, undefined);
    }
  });

  it("streams as a ZIP holding the three CHDs and an .m3u naming them, once the job has fetched each disc", async () => {
    const { host, item } = await setup();
    const first = await resolve(item, 0);
    assert.equal(first.pending, true, JSON.stringify(first));
    assert.equal(first.job, "/ether/job/prepare-item");

    let ran = await job(item, 0);
    const fetched: string[] = [];
    for (let calls = 0; ran.continuation !== undefined && calls < 5; calls += 1) {
      fetched.push(ran.progress);
      ran = await job(item, 0, { continuation: ran.continuation });
    }
    fetched.push(ran.progress);
    assert.equal(ran.done, true, JSON.stringify(ran));
    assert.equal(fetched.length, 3, `one disc a call: ${fetched.join(" | ")}`);
    assert.deepEqual(host.cached.map((each) => each.url), [1, 2, 3].map(urlOf), "each CHD fetched once, no track");

    const parts = (item.hints as { parts: unknown[] }).parts;
    const chunks: Uint8Array[] = [];
    for (let at = 0; at < parts.length; at += 1) {
      const answer = await resolve(item, at);
      assert.equal(answer.sources.length, 1, `part ${at}: ${JSON.stringify(answer)}`);
      assert.equal(answer.sources[0].size, (parts[at] as { size: number }).size, `part ${at} is the size the item says`);
      chunks.push(toBytes(await host.cache.open(answer.sources[0].blobRef)));
    }
    const zip = concat(chunks);
    const entries = centralNames(zip);
    assert.deepEqual(entries.map((entry) => entry.name), [1, 2, 3].map((n) => `${DISC(n)}.chd`).concat(`${TITLE}.m3u`));
    for (const n of [1, 2, 3]) {
      const entry = entries[n - 1]!;
      assert.equal(entry.crc, CRC(n));
      assert.deepEqual(zip.subarray(entry.dataAt, entry.dataAt + entry.size), chdOf(n));
    }
    const m3u = entries[3]!;
    assert.equal(utf8Decode(zip.subarray(m3u.dataAt, m3u.dataAt + m3u.size)), [1, 2, 3].map((n) => `${DISC(n)}.chd`).join("\n"));
  });

  it("still gives Argosy a file a disc, each downloaded by its own CHD ticket from the published item", async () => {
    const { host, item } = await setup();
    const game = await listed(ARGOSY);
    assert.deepEqual(game.files.map((file: { file_name: string }) => file.file_name), [1, 2, 3].map((n) => `${DISC(n)}.chd`));
    // Each disc asked for as Argosy asks for a folder's file, and as a device that joined the discs as siblings does:
    // until 1.0.3 the first answered 404, its game being listed to Grout as one ZIP.
    for (const [at, file] of game.files.entries()) {
      for (const route of ["files/content", "content"]) {
        const response = await get(`/api/roms/${file.id}/${route}/${encodeURIComponent(file.file_name)}`, ARGOSY);
        assert.equal(response.status, 302, `${route} ${file.file_name}: ${String(response.body)}`);
        assert.equal(host.tickets.slice(-1)[0]?.source, `${CHD_SOURCE}:${at + 1}`);
      }
    }
    const source = `${CHD_SOURCE}:2`;
    await job(item, 0, { source });
    const served = await resolve(item, 0, { source });
    assert.equal(served.sources.length, 1, JSON.stringify(served));
    assert.equal(served.sources[0].size, chdOf(2).length);
  });
});

describe("a disc's CHD that cannot be had", () => {
  const runs = async (item: KindItemInput) => {
    let ran = await job(item, 0);
    for (let calls = 0; ran.continuation !== undefined && calls < 5; calls += 1) ran = await job(item, 0, { continuation: ran.continuation });
    return ran;
  };

  it("found not to be the listed one is fetched once and counted once, however often the game is asked for", async () => {
    // Each job read it again and moved the platform's publish token, so the platform was republished.
    const { host, item } = await setup();
    const real = host.http.fetchToCache;
    let fetched = 0;
    host.http.fetchToCache = async (asked) => {
      if (asked.url !== urlOf(2)) return await real(asked);
      fetched += 1;
      const bad = chdOf(2).subarray(0, chdOf(2).length - 1);
      return { blob: host.putBlob(bad), size: bad.length, crc32: "", md5: "", sha1: "", status: 200 };
    };
    await runs(item);
    const token = await chdSetsToken(host, "psx");
    for (let again = 0; again < 3; again += 1) {
      await runs(item);
      const answer = await resolve(item, 0);
      assert.equal(answer.pending, undefined, JSON.stringify(answer));
      assert.match(answer.reasons[0], /Disc 2\)\.chd: it was read and is not this game/);
    }
    assert.equal(fetched, 1);
    assert.equal(await chdSetsToken(host, "psx"), token);
  });

  // The set was refused each time its wait ended, and never published as its cue sheets and tracks.
  it(`that keeps failing is published as its other copy from the ${GIVEN_UP_TRIES}rd failure, for a day`, async (t) => {
    const { host, item } = await setup();
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const real = host.http.fetchToCache;
    host.http.fetchToCache = async (asked) => {
      if (asked.url === urlOf(2)) throw new Error("plugins: fetchToCache HTTP 503");
      return await real(asked);
    };
    const token = await chdSetsToken(host, "psx");
    const planned = async () => await chdSetPlan((await chdSetSource(host, "psx"))!, { title: TITLE, parts: FILES });
    for (let failure = 1; failure < GIVEN_UP_TRIES; failure += 1) {
      await runs(item);
      assert.notEqual(await planned(), null);
      t.mock.timers.tick(RETRY_WAITS_MS[failure - 1]!);
    }
    assert.equal(await chdSetsToken(host, "psx"), token);
    await runs(item);
    assert.notEqual(await chdSetsToken(host, "psx"), token, "so the platform is published again");
    assert.equal(await planned(), null);
    t.mock.timers.tick(2 * 24 * 60 * 60 * 1000);
    assert.notEqual(await planned(), null, "and as its CHDs again by a publish after that");
  });

  it("over the owner's download limit, or with archive.org off, is refused before anything is fetched", async () => {
    for (const [why, change] of [
      ["over the owner's download limit", (host: MemoryHost) => {
        const limits = host.runtime.limits!;
        host.runtime.limits = () => ({ ...(limits() as object), fetchBytes: 3_000 }) as ReturnType<typeof limits>;
      }],
      ["the source that holds these CHDs is turned off", (host: MemoryHost) => {
        host.settings.get = () => ({ sourceArchiveOrg: false });
      }],
    ] as const) {
      const token = await chdSetsToken((await setup()).host, "psx");
      const { host, item } = await setup();
      change(host);
      assert.ok((await runs(item)).progress.includes(why), why);
      const answer = await resolve(item, 0);
      assert.equal(answer.pending, undefined, JSON.stringify(answer));
      assert.ok(answer.reasons[0].includes(why), answer.reasons[0]);
      assert.deepEqual(host.cached, []);
      // Another host object, as the next call has: the limits are read once a call.
      const limitOf = (text: string | null) => text?.split("/")[2];
      if (why.startsWith("over")) assert.notEqual(limitOf(await chdSetsToken(Object.create(host) as MemoryHost, "psx")), limitOf(token), "a new limit publishes the platform again");
    }
  });
});

describe("a multi-disc game that keeps its cue sheets and tracks", () => {
  for (const [why, options] of [
    ["a disc no CHD set holds", { chds: [1, 2] }],
    ["a CHD whose set publishes no CRC-32", { crc: false }],
    ["a bonus disc filed with the game", { files: [...FILES, { rom: `${TITLE} (Interactive Sampler CD).cue`, sha1: "9".repeat(40), crc32: "33333333", size: 100 }, { rom: `${TITLE} (Interactive Sampler CD).bin`, sha1: "8".repeat(40), crc32: "44444444", size: 5_000 }] }],
  ] as const) {
    it(`with ${why}`, async () => {
      const { host, item } = await setup(options);
      const roms = (item.hints as { parts: Array<{ rom?: string }> }).parts.flatMap((part) => (part.rom === undefined ? [] : [part.rom]));
      assert.ok(roms.some((rom) => rom.endsWith(".bin")), roms.join(", "));
      assert.equal(await host.kv.get(chdSetKey("psx", GAME_ID)), null);
      const entry = await listed(GROUT);
      assert.equal(entry.has_multiple_files, true);
      assert.ok(entry.fs_size_bytes > 3_000_000, "the ZIP of its tracks");
    });
  }
});

describe("what republishes a platform's CHD ZIPs", () => {
  it("is part of its publish fingerprint: a new index, or a CHD found not to be one", async () => {
    const { host } = await setup();
    const before = await chdSetsToken(host, "psx");
    assert.notEqual(before, null);
    await noteChdSetAbsent(host, "psx");
    const after = await chdSetsToken(host, "psx");
    assert.notEqual(publishedSelection("off", false, null, before), publishedSelection("off", false, null, after));
    assert.equal(await chdSetsToken(host, "gb"), null, "nothing on a platform with no CHD sets");
    assert.equal(publishedSelection("off", false), "off", "and its fingerprint unchanged");
  });
});

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The ZIP's entries from its central directory, each with where its data begins (stored, no ZIP64). */
function centralNames(zip: Uint8Array): Array<{ name: string; crc: string; size: number; dataAt: number }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, "an end record");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out: Array<{ name: string; crc: string; size: number; dataAt: number }> = [];
  for (let n = 0; n < count; n += 1) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const crc = view.getUint32(at + 16, true).toString(16).padStart(8, "0");
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = utf8Decode(zip.subarray(at + 46, at + 46 + nameLength));
    const dataAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    out.push({ name, crc, size, dataAt });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
