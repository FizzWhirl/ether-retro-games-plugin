// A disc game listed and served as one CHD from a trusted Redump CHD set (ADR-0070, amended
// 2026-12-17): PlayStation, then Saturn, Dreamcast, PC Engine CD, Neo Geo CD and 3DO; a single disc whose cue sheet and tracks the catalogue holds as
// several files, served as the set's one `.chd` instead of a ZIP of them.
//
// Measured 2026-12-17 on archive.org: one single-disc game is 324,574,199 bytes in `example_psx_chd` and
// 504,126,499 bytes as `example_playstation_part4`'s ZIP of its cue sheet and tracks.

import assert from "node:assert/strict";
import { RETRY_WAITS_MS } from "../src/sources/retry-wait.ts";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { CollectionIndexer, clearParsedBuckets, itemFileUrl, setQueryRevision } from "../src/providers/collections.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { toBytes, utf8Encode } from "../src/sources/bytes.ts";
import { platformId } from "../src/romm/payload.ts";
import { gameHints } from "../src/intake/items.ts";
import { knownAbsent } from "../src/sources/remote-streams.ts";
import { CHD_SOURCE } from "../src/sources/ticket-scope.ts";
import { noteRestriction, restrictedItems } from "../src/sources/restricted.ts";
import { PASSWORD_SECRET } from "../src/sources/archive-account.ts";
import type { Game } from "../src/catalogue.ts";

const TITLE = "Rayman (USA)";
const CUE = { rom: `${TITLE}.cue`, sha1: "1".repeat(40), crc32: "11111111", size: 1_200 };
const TRACK = (n: number) => ({ rom: `${TITLE} (Track ${String(n).padStart(2, "0")}).bin`, sha1: String(n + 1).repeat(40), crc32: "22222222", size: 40_000 + n });
const FILES = [CUE, TRACK(1), TRACK(2), TRACK(3)];
const CHD_SET = "example_psx_chd";
const CHD_PATH = `CHD-USA/${TITLE}.chd`;
const CHD_NAME = `${TITLE}.chd`;
/** A CHD as a test holds it: the format's tag first, as every CHD begins. */
const CHD = new Uint8Array([...utf8Encode("MComprHD"), 0, 0, 0, 124, 0, 0, 0, 5, ...utf8Encode("cdlzcdzlcdfl"), ...new Array(5_000).fill(7)]);
const CHD_URL = itemFileUrl(CHD_SET, CHD_PATH);
const GAME_ID = 4401;

function gameOf(platformSlug = "psx", files = FILES, id = GAME_ID, title = TITLE): Game {
  return {
    id,
    platformSlug,
    title,
    fsName: title,
    region: "USA",
    revision: "",
    parts: files.map((file) => ({ romName: file.rom, size: file.size, crc32: file.crc32, md5: "", sha1: file.sha1 })),
  } as Game;
}

async function setup(options: { trusted?: boolean; platformSlug?: string; chdBytes?: Uint8Array; games?: Game[]; chdFiles?: Array<{ name: string; size: number }>; network?: Record<string, { bytes: Uint8Array; status?: number }> } = {}) {
  const platformSlug = options.platformSlug ?? "psx";
  const bytes = options.chdBytes ?? CHD;
  const host = new MemoryHost({ network: { [CHD_URL]: { bytes }, ...options.network } });
  await indexSets(host, platformSlug, [
    {
      identifier: CHD_SET,
      files: options.chdFiles?.map((file, at) => ({ ...file, sha1: String(at).repeat(40) })) ?? [
        // archive.org publishes a CHD's own SHA-1, which is no catalogue file's.
        { name: CHD_PATH, size: CHD.length, sha1: "c".repeat(40) },
        { name: "CHD-USA/Rayman (USA) (Playable Game Preview).chd", size: 900, sha1: "d".repeat(40) },
        { name: "CHD-Improvements/Rayman (Un-Worked Design).chd", size: 800, sha1: "e".repeat(40) },
      ],
    },
    { identifier: "an-untrusted-chd-upload", files: [{ name: `${TITLE}.chd`, size: 10, sha1: "f".repeat(40) }] },
  ]);
  if (options.trusted !== false) await trustSets(host, [{ slug: platformSlug, id: CHD_SET }]);
  configure({ host, catalogue: new InMemoryCatalogue(options.games ?? [gameOf(platformSlug)]) });
  return { host };
}

const ARGOSY = { "User-Agent": "okhttp/4.12.0" };
const GROUT = { "User-Agent": "Go-http-client/1.1" };
const get = async (path: string, headers: Record<string, string> = ARGOSY) => await dispatch({ method: "GET", path, headers });
const bodyOf = (response: { body: unknown }): any => (typeof response.body === "string" ? JSON.parse(response.body) : response.body);
const listed = async (headers: Record<string, string> = ARGOSY, platformSlug = "psx", id = GAME_ID) =>
  (bodyOf(await get(`/api/roms?platform_ids=${platformId(platformSlug)}&limit=10`, headers)).items as Array<Record<string, any>>).find((item) => item.id === id)!;

const request = (source: string | undefined, platformSlug = "psx", files: ReadonlyArray<{ rom: string }> = FILES) =>
  JSON.stringify({
    libraryKey: "lib",
    item: { id: `game.${platformSlug}.${GAME_ID}`, title: TITLE, hints: gameHints(platformSlug, { title: TITLE, parts: files } as unknown as Parameters<typeof gameHints>[1]) },
    partIndex: 0,
    ...(source === undefined ? {} : { source }),
  });
const resolve = async (source: string | undefined) => bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request(source) }));
const job = async (source: string | undefined) => bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request(source) }));

beforeEach(() => mock.method(console, "log", () => undefined));
afterEach(() => mock.restoreAll());

describe("a platform's index of its sets' CHDs", () => {
  it("files each loose CHD under its name (a preview or a hack under its own), which the archive lookup never answers with", async () => {
    const { host } = await setup();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    const images = await indexer.discImages("psx", "rayman", blobs);
    assert.deepEqual(
      images.map((image) => `${image.identifier}/${image.name}`).sort(),
      [
        `${CHD_SET}/${CHD_PATH}`,
        `an-untrusted-chd-upload/${TITLE}.chd`,
      ].sort(),
    );
    assert.equal(images.find((image) => image.name === CHD_PATH)?.size, CHD.length);
    assert.equal(await indexer.lookup("psx", "rayman", blobs, [TITLE]), null, "a CHD is not an archive to read a member of");
  });

  it("drops the platform's lookup record when a CHD bucket was evicted, so maintenance builds the index again", async () => {
    // Seen on the test instance, 2026-12-17: two CHD downloads filled the cache, the PlayStation
    // index's buckets were evicted, and the games were listed as ZIPs again with nothing to rebuild them.
    const { host } = await setup();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const indexer = new CollectionIndexer(host.kv, { blobs });
    assert.equal(await indexer.readiness("psx"), "complete");
    clearParsedBuckets();
    host.evict();
    assert.deepEqual(await indexer.discImages("psx", "rayman", blobs), []);
    assert.equal(await indexer.readiness("psx"), "none", "no index, so the next maintenance tick builds one");
    // Whichever read finds the bucket gone.
    for (const read of [
      async (index: CollectionIndexer) => await index.allDiscImages("psx", blobs),
      async (index: CollectionIndexer) => await index.candidates("psx", "rayman", blobs),
      async (index: CollectionIndexer) => await index.lookupLoose("psx", "rayman", blobs),
    ]) {
      const again = (await setup()).host;
      const index = new CollectionIndexer(again.kv, { blobs: new BlobStore(again, LIBRARY_KEY) });
      clearParsedBuckets();
      again.evict();
      await read(index);
      assert.equal(await index.readiness("psx"), "none");
    }
  });
});

describe("the listing of a single-disc PlayStation game a trusted CHD set holds", () => {
  for (const [client, headers] of [["Argosy", ARGOSY], ["Grout", GROUT]] as const) {
    it(`names the CHD to ${client}: one file, its name and size, no checksum, nothing to unpack`, async () => {
      await setup();
      const entry = await listed(headers);
      assert.equal(entry.fs_name, CHD_NAME);
      assert.equal(entry.fs_name_no_ext, TITLE);
      assert.equal(entry.fs_size_bytes, CHD.length);
      assert.equal(entry.size, CHD.length);
      assert.equal(entry.has_multiple_files, false, "neither client unpacks it");
      assert.equal(entry.has_simple_single_file, true);
      assert.equal(entry.files.length, 1);
      assert.equal(entry.files[0].file_name, CHD_NAME);
      assert.equal(entry.files[0].full_path, `roms/psx/${CHD_NAME}`);
      assert.equal(entry.files[0].file_size_bytes, CHD.length);
      assert.equal(entry.files[0].sha1_hash, null, "the catalogue's checksums are the tracks', not the CHD's");
      assert.equal(entry.sha1_hash, null);
      const detail = bodyOf(await get(`/api/roms/${GAME_ID}`, headers));
      assert.equal(detail.fs_name, CHD_NAME, "the detail route lists the same");
      assert.equal(detail.fs_size_bytes, CHD.length);
    });
  }

  it("is the set's ZIP as before when r-Roms does not name the CHD set", async () => {
    await setup({ trusted: false });
    const entry = await listed();
    assert.equal(entry.fs_name, TITLE);
    assert.equal(entry.has_multiple_files, true);
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
  });

  it("is the set's ZIP on a disc platform whose clients' cores are not yet checked to read the set's CHD", async () => {
    await setup({ platformSlug: "segacd" });
    const entry = await listed(ARGOSY, "segacd");
    assert.equal(entry.has_multiple_files, true);
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
  });

  it("names the CHD on every platform whose cores were checked: Saturn, Dreamcast's GDI, PC Engine CD, Neo Geo CD, 3DO", async () => {
    // Dreamcast's sheet is a GDI, and its set names the CHD as the GDI is named.
    const gdiFiles = [{ ...CUE, rom: `${TITLE}.gdi` }, TRACK(1), TRACK(2), TRACK(3)];
    for (const platformSlug of ["saturn", "dc", "turbografx-cd", "neo-geo-cd", "3do"]) {
      await setup({ platformSlug, games: [gameOf(platformSlug, platformSlug === "dc" ? gdiFiles : FILES)] });
      const entry = await listed(ARGOSY, platformSlug);
      assert.equal(entry.fs_name, CHD_NAME, platformSlug);
      assert.equal(entry.has_multiple_files, false, platformSlug);
      assert.ok(setQueryRevision(platformSlug) >= 8, `${platformSlug}'s index is rebuilt to file its CHDs`);
    }
  });

  it("names only a CHD of exactly the release's name, not a preview or a hack of the same title", async () => {
    await setup({ chdFiles: [{ name: "CHD-USA/Rayman (USA) (Playable Game Preview).chd", size: 900 }, { name: "CHD-Improvements/Rayman (Un-Worked Design).chd", size: 800 }] });
    assert.equal((await listed()).has_multiple_files, true);
  });

  it("leaves a multi-disc game one ZIP for Grout: one CHD is one disc", async () => {
    const discs = [1, 2].flatMap((disc) => [
      { rom: `${TITLE} (Disc ${disc}).cue`, sha1: String(disc).repeat(40), crc32: "11111111", size: 100 },
      { rom: `${TITLE} (Disc ${disc}).bin`, sha1: String(disc + 4).repeat(40), crc32: "22222222", size: 1000 },
    ]);
    await setup({ games: [gameOf("psx", discs)], chdFiles: [{ name: `CHD-USA/${TITLE} (Disc 1).chd`, size: 500 }] });
    const entry = await listed(GROUT);
    assert.equal(entry.has_multiple_files, true);
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
  });
});

describe("the download of a game listed as its CHD", () => {
  it("answers to the CHD's name alone, by a CHD ticket, on both download routes", async () => {
    const { host } = await setup();
    const response = await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(CHD_NAME)}`);
    assert.equal(response.status, 302, String(response.body));
    assert.equal(host.tickets.slice(-1)[0]?.source, CHD_SOURCE);
    assert.equal(host.tickets.slice(-1)[0]?.partIndex, 0);
    for (const old of [`${TITLE}.zip`, TITLE]) {
      assert.equal((await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(old)}`)).status, 404, `${old} is not this listing's download`);
    }
    const entry = await listed(GROUT);
    const byFile = await get(`/api/roms/${entry.files[0].id}/files/content/${encodeURIComponent(CHD_NAME)}`, GROUT);
    assert.equal(byFile.status, 302, String(byFile.body));
    assert.equal(host.tickets.slice(-1)[0]?.source, CHD_SOURCE);
  });

  it("is pending until the job has fetched the CHD, then is exactly its bytes at the listed size", async () => {
    const { host } = await setup();
    const before = await resolve(CHD_SOURCE);
    assert.equal(before.pending, true, JSON.stringify(before));
    assert.equal(before.sources.length, 0);
    assert.equal(before.job, "/ether/job/prepare-item");

    const ran = await job(CHD_SOURCE);
    assert.equal(ran.done, true, JSON.stringify(ran));
    assert.match(ran.progress, /a CHD \(v5, cdlz, cdzl, cdfl\), served whole as listed/, ran.progress);
    assert.deepEqual(host.cached.map((request) => request.url), [CHD_URL], "one download: no track fetched or checked");

    const after = await resolve(CHD_SOURCE);
    assert.equal(after.sources.length, 1, JSON.stringify(after));
    assert.equal(after.sources[0].id, CHD_SOURCE, "Ether opens only the ticket's source");
    assert.equal(after.sources[0].size, (await listed()).fs_size_bytes);
    assert.equal(after.sources[0].sha1s, undefined, "the catalogue's checksums are not the CHD's");
    assert.deepEqual(toBytes(await host.cache.open(after.sources[0].blobRef)), CHD);

    assert.equal((await job(CHD_SOURCE)).progress, `Ready to download. ${CHD_SET}/${CHD_PATH}: already held`, "fetched once");
  });

  it("notes a fetched file that is not a CHD absent, and lists the game as its ZIP again", async () => {
    const notChd = new Uint8Array(CHD.length).fill(1);
    const { host } = await setup({ chdBytes: notChd });
    assert.equal((await listed()).fs_name, CHD_NAME, "listed as the CHD before it is read");
    const ran = await job(CHD_SOURCE);
    assert.match(ran.progress, /^That copy could not be used\. .*does not begin with a CHD's tag; noted absent/, ran.progress);
    assert.equal(await knownAbsent(host.kv, CUE.sha1, CHD_URL), true);

    const stale = await resolve(CHD_SOURCE);
    assert.equal(stale.sources.length, 0);
    assert.equal(stale.pending, undefined);
    assert.match(stale.reasons.join(" "), /listed as its files again/);
    const entry = await listed();
    assert.equal(entry.has_multiple_files, true);
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
    assert.equal((await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(CHD_NAME)}`)).status, 404, "the CHD's name is gone with it");
  });
});

describe("a listed CHD that cannot be fetched", () => {
  // Each resolve answered pending and each job fetched it again, for as long as the client waited, and
  // the listing went on offering it.
  it("is passed by at once when it is gone from its address: one fetch, then no source, and the game's files listed", async () => {
    const { host } = await setup({ network: { [CHD_URL]: { bytes: CHD, status: 404 } } });
    assert.equal((await listed()).fs_name, CHD_NAME);
    await job(CHD_SOURCE);
    const answer = await resolve(CHD_SOURCE);
    assert.equal(answer.pending, undefined, JSON.stringify(answer));
    assert.match(answer.reasons.join(" "), /no longer at its address/);
    await job(CHD_SOURCE);
    assert.equal(host.cached.filter((each) => each.url === CHD_URL).length, 1, "a second job asks for nothing");
    assert.equal(await knownAbsent(host.kv, CUE.sha1, CHD_URL), true);
    assert.equal((await listed()).files[0].file_name, `${TITLE}.zip`);
  });

  it("is tried again at once after one failure that may pass, then left for a while and listed again", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.now() });
    try {
      const { host } = await setup();
      let fetches = 0;
      const real = host.http.fetchToCache;
      host.http.fetchToCache = async () => {
        fetches += 1;
        throw new Error("plugins: fetchToCache HTTP 503");
      };
      await job(CHD_SOURCE);
      assert.equal((await resolve(CHD_SOURCE)).pending, true, "one bad answer does not fail the download being held");
      await job(CHD_SOURCE);
      const answer = await resolve(CHD_SOURCE);
      assert.equal(answer.pending, undefined, JSON.stringify(answer));
      assert.match(answer.reasons.join(" "), /failed 2 times in a row.*tried again in 2 minutes/);
      await job(CHD_SOURCE);
      assert.equal(fetches, 2, "a job asked meanwhile fetches nothing");
      assert.equal(await knownAbsent(host.kv, CUE.sha1, CHD_URL), false, "not a verdict about the copy");
      assert.equal((await listed()).files[0].file_name, `${TITLE}.zip`);

      mock.timers.tick(RETRY_WAITS_MS[1]!);
      host.http.fetchToCache = real;
      assert.equal((await listed()).fs_name, CHD_NAME, "listed as the CHD again once the wait is over");
      await job(CHD_SOURCE);
      assert.equal((await resolve(CHD_SOURCE)).sources.length, 1);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("a CHD set the Internet Archive limits to signed-in users", () => {
  // Seen on a clean install, 2026-12-19: `example-3do-chd-zstd` is restricted, no account is saved on a
  // fresh install, and every 3DO game was listed as its CHD. Each download's job answered 401, Ether
  // asked again every 5 s, and the device waited out its whole download wait for nothing.
  it("is not listed with no account saved: the game keeps its files, and a CHD ticket answers no source, not pending", async () => {
    const { host } = await setup();
    await noteRestriction(host.kv, CHD_SET, true);
    const entry = await listed();
    assert.equal(entry.has_multiple_files, true, JSON.stringify(entry.files));
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
    const answer = await resolve(CHD_SOURCE);
    assert.equal(answer.pending, undefined, JSON.stringify(answer));
    assert.equal(answer.sources.length, 0);
    assert.deepEqual(host.cached, [], "nothing is fetched into a 401");
  });

  it("is listed as the CHD once an account is saved, which the job's fetch signs with", async () => {
    const { host } = await setup();
    await noteRestriction(host.kv, CHD_SET, true);
    host.settings.get = () => ({ archiveOrgUsername: "collector@example.test" });
    host.secrets.set(PASSWORD_SECRET, "a test password");
    assert.equal((await listed()).fs_name, CHD_NAME);
  });

  it("is learnt from a job's refusal when no metadata read said so, so the next answer is no source, not pending", async () => {
    const { host } = await setup({ network: { [CHD_URL]: { bytes: CHD, status: 401 } } });
    assert.equal((await resolve(CHD_SOURCE)).pending, true, "not known to be restricted yet");
    await job(CHD_SOURCE).catch(() => undefined);
    assert.equal((await restrictedItems(host.kv)).has(CHD_SET), true);
    const answer = await resolve(CHD_SOURCE);
    assert.equal(answer.pending, undefined, JSON.stringify(answer));
    assert.equal((await listed()).has_multiple_files, true, "listed as its files again");
  });
});

describe("a multi-disc PlayStation game whose every disc a trusted CHD set holds", () => {
  const DISC = (n: number) => `${TITLE} (Disc ${n})`;
  const DISC_FILES = [1, 2].flatMap((disc) => [
    { rom: `${DISC(disc)}.cue`, sha1: String(disc).repeat(40), crc32: "11111111", size: 100 },
    { rom: `${DISC(disc)} (Track 1).bin`, sha1: String(disc + 4).repeat(40), crc32: "22222222", size: 1000 },
    { rom: `${DISC(disc)} (Track 2).bin`, sha1: String(disc + 6).repeat(40), crc32: "33333333", size: 900 },
  ]);
  const chdOf = (disc: number) => new Uint8Array([...CHD.subarray(0, 32), ...new Array(3_000 + disc).fill(disc)]);
  const urlOf = (disc: number) => itemFileUrl(CHD_SET, `CHD-USA/${DISC(disc)}.chd`);
  const DISC_2_ID = 2 * 4294967296 + GAME_ID;

  async function discSetup(discs: number[] = [1, 2]) {
    return await setup({
      games: [gameOf("psx", DISC_FILES)],
      chdFiles: discs.map((disc) => ({ name: `CHD-USA/${DISC(disc)}.chd`, size: chdOf(disc).length })),
      network: Object.fromEntries(discs.map((disc) => [urlOf(disc), { bytes: chdOf(disc) }])),
    });
  }
  const discRequest = (source: string) => request(source, "psx", DISC_FILES);

  it("is shown to Argosy as one entry a disc, each its disc's CHD, linked as siblings", async () => {
    await discSetup();
    const first = await listed(ARGOSY);
    assert.equal(first.fs_name, `${DISC(1)}.chd`);
    assert.equal(first.fs_extension, "chd");
    assert.equal(first.fs_size_bytes, chdOf(1).length);
    assert.equal(first.has_multiple_files, false);
    assert.equal(first.files[0].file_name, `${DISC(1)}.chd`);
    assert.deepEqual(first.tags.filter((tag: string) => /^Disc/.test(tag)), ["Disc 1"]);
    assert.deepEqual(first.siblings.map((sibling: { id: number }) => sibling.id), [DISC_2_ID]);
    const second = bodyOf(await get(`/api/roms/${DISC_2_ID}`));
    assert.equal(second.fs_name, `${DISC(2)}.chd`);
    assert.equal(second.fs_size_bytes, chdOf(2).length);
  });

  it("downloads each disc as its own CHD by a ticket scoped to that disc", async () => {
    const { host } = await discSetup();
    const response = await get(`/api/roms/${DISC_2_ID}/content/${encodeURIComponent(`${DISC(2)}.chd`)}`);
    assert.equal(response.status, 302, String(response.body));
    const source = host.tickets.slice(-1)[0]?.source;
    assert.equal(source, `${CHD_SOURCE}:2`);
    assert.equal((await get(`/api/roms/${GAME_ID}/content/${encodeURIComponent(`${DISC(1)}.zip`)}`)).status, 404, "a disc's ZIP name is not this listing's");

    const pending = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: discRequest(source!) }));
    assert.equal(pending.pending, true, JSON.stringify(pending));
    const ran = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: discRequest(source!) }));
    assert.match(ran.progress, /Disc 2\)\.chd: \d+ bytes, a CHD/, ran.progress);
    const served = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: discRequest(source!) }));
    assert.equal(served.sources.length, 1, JSON.stringify(served));
    assert.equal(served.sources[0].id, source, "Ether opens only the ticket's source");
    assert.deepEqual(toBytes(await host.cache.open(served.sources[0].blobRef)), chdOf(2));
  });

  it("keeps its current shape when a disc has no CHD", async () => {
    await discSetup([1]);
    const entry = await listed(ARGOSY);
    assert.equal(entry.fs_name, TITLE, "one ZIP, as with no trusted disc archive");
    assert.equal(entry.has_multiple_files, true);
  });

  it("is one ZIP of every disc's files to Grout until a publish records it as its CHDs' ZIP (chd-set.test.ts)", async () => {
    await discSetup();
    const entry = await listed(GROUT);
    assert.equal(entry.has_multiple_files, true);
    assert.equal(entry.files[0].file_name, `${TITLE}.zip`);
  });
});

describe("a PSP game of one ISO a trusted CHD set holds (ADR-0070, amended 2026-12-18)", () => {
  // r-Roms names `example-psp-chd-zstd-part1` and `part2`: 2,856 CHDs made with `chdman createdvd`, each
  // named exactly as the Redump ISO, zstd, about 7% under the Redump ZIP. PPSSPP reads them.
  const PSP_TITLE = "Lumines - Puzzle Fusion (USA)";
  const ISO = { rom: `${PSP_TITLE}.iso`, sha1: "a".repeat(40), crc32: "aaaaaaaa", size: 200_000 };
  const PSP_SET = "example-psp-chd-zstd-part1";
  const PSP_URL = itemFileUrl(PSP_SET, `${PSP_TITLE}.chd`);
  const PSP_ID = 4501;
  const pspRequest = (source: string) =>
    JSON.stringify({
      libraryKey: "lib",
      item: { id: `game.psp.${PSP_ID}`, title: PSP_TITLE, hints: gameHints("psp", { title: PSP_TITLE, parts: [ISO] } as unknown as Parameters<typeof gameHints>[1]) },
      partIndex: 0,
      source,
    });

  async function pspSetup(trusted = true) {
    const host = new MemoryHost({ network: { [PSP_URL]: { bytes: CHD } } });
    await indexSets(host, "psp", [{ identifier: PSP_SET, files: [{ name: `${PSP_TITLE}.chd`, size: CHD.length, sha1: "c".repeat(40) }] }]);
    if (trusted) await trustSets(host, [{ slug: "psp", id: PSP_SET }]);
    configure({ host, catalogue: new InMemoryCatalogue([gameOf("psp", [ISO], PSP_ID, PSP_TITLE)]) });
    return { host };
  }

  it("is listed to Argosy as the CHD, one file", async () => {
    await pspSetup();
    const entry = await listed(ARGOSY, "psp", PSP_ID);
    assert.equal(entry.fs_name, `${PSP_TITLE}.chd`);
    assert.equal(entry.fs_size_bytes, CHD.length);
    assert.equal(entry.has_multiple_files, false);
  });

  it("is listed to Grout as before: which PPSSPP its firmware ships is not known", async () => {
    await pspSetup();
    assert.equal((await listed(GROUT, "psp", PSP_ID)).fs_size_bytes, ISO.size, "the catalogue's ISO");
  });

  it("is the ISO when r-Roms does not name the CHD set", async () => {
    await pspSetup(false);
    assert.equal((await listed(ARGOSY, "psp", PSP_ID)).fs_size_bytes, ISO.size, "the catalogue's ISO");
  });

  it("downloads as the CHD by a CHD ticket, fetched by the job and remembered by the ISO's SHA-1", async () => {
    const { host } = await pspSetup();
    const response = await get(`/api/roms/${PSP_ID}/content/${encodeURIComponent(`${PSP_TITLE}.chd`)}`);
    assert.equal(response.status, 302, String(response.body));
    const source = host.tickets.slice(-1)[0]?.source;
    assert.equal(source, CHD_SOURCE, "never the quicker-archive ticket a one-file game's ZIP takes");
    const ran = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: pspRequest(source!) }));
    assert.match(ran.progress, /\.chd: \d+ bytes, a CHD/, ran.progress);
    const served = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: pspRequest(source!) }));
    assert.equal(served.sources.length, 1, JSON.stringify(served));
    assert.deepEqual(toBytes(await host.cache.open(served.sources[0].blobRef)), CHD);
  });
});
