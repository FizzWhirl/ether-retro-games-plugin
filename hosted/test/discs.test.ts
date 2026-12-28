// A multi-disc game as Argosy needs it (ADR-0062): one entry a disc, linked as siblings, each
// disc's download its own trusted ZIP. Grout keeps the one ZIP.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { archiveUrl } from "../src/providers/collections.ts";
import { gameHints } from "../src/intake/items.ts";
import { heldWhole, refusedWhole } from "../src/sources/whole-archive.ts";
import { asDisc, discPlanKey, discRomId, discsOf, splitRomId, wantsDiscEntries } from "../src/romm/discs.ts";
import { itemPayload } from "../src/romm/payload.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import type { Game } from "../src/catalogue.ts";
import { bodyOf } from "./body.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { noteRestriction, restrictedItems } from "../src/sources/restricted.ts";


const TITLE = "Gundam 0079 (Japan)";
const disc = (n: number) => `${TITLE} (Disc ${n})`;
const PARTS = [1, 2].flatMap((n) => [
  { romName: `${disc(n)}.cue`, size: 120, crc32: "11111111", md5: "", sha1: `${n}`.repeat(40) },
  { romName: `${disc(n)} (Track 1).bin`, size: 3000 + n, crc32: "22222222", md5: "", sha1: `${n + 4}`.repeat(40) },
]);
const GAME = { ...FIXTURE_GAMES[0]!, id: 835680863, platformSlug: "psx", title: TITLE, fsName: TITLE, parts: PARTS } as Game;
const ARGOSY = { "User-Agent": "okhttp/4.12.0" };
const GROUT = { "User-Agent": "Go-http-client/1.1" };

async function setup(options: { discs?: number[] } = {}) {
  const zips = new Map<number, Uint8Array>();
  const network: Record<string, { bytes: Uint8Array }> = {};
  const files: Array<{ name: string; size: number }> = [];
  for (const n of options.discs ?? [1, 2]) {
    const zip = zipBuild([
      { name: `${disc(n)}.cue`, data: utf8Encode("FILE one\r\n".padEnd(120, " ")) },
      { name: `${disc(n)} (Track 1).bin`, data: new Uint8Array(3000 + n).fill(n) },
    ]);
    zips.set(n, zip);
    files.push({ name: `${disc(n)}.zip`, size: zip.length });
    network[archiveUrl({ identifier: "example_playstation_part2", name: `${disc(n)}.zip`, size: zip.length } as Parameters<typeof archiveUrl>[0])] = { bytes: zip };
  }
  const host = new MemoryHost({ network });
  await indexSets(host, "psx", [{ identifier: "example_playstation_part2", files }]);
  await trustSets(host, [{ slug: "psx", id: "example_playstation_part2" }]);
  configure({ host, catalogue: new InMemoryCatalogue([GAME]) });
  return { host, zips };
}

const get = async (path: string, headers: Record<string, string>) => await dispatch({ method: "GET", path, headers });

describe("disc ids", () => {
  it("are the game's id for disc 1 and a reversible id above every game id for the rest", () => {
    assert.equal(discRomId(835680863, 1), 835680863);
    const second = discRomId(835680863, 2);
    assert.ok(second > 2 ** 32 && Number.isSafeInteger(second));
    assert.deepEqual(splitRomId(second), { gameId: 835680863, disc: 2 });
    assert.deepEqual(splitRomId(835680863), { gameId: 835680863, disc: 0 });
  });

  it("are offered to Argosy's client, not Grout's", () => {
    assert.equal(wantsDiscEntries(ARGOSY), true);
    assert.equal(wantsDiscEntries(GROUT), false);
    assert.equal(wantsDiscEntries(undefined), false);
  });
});

describe("an identified multi-disc game", () => {
  it("names each disc and its siblings by the game's own name, so Argosy joins them", () => {
    const payload = itemPayload(GAME, { metadata: { ids: { IGDB: "1234" } } });
    const discs = [1, 2].map((n) => ({ disc: n, title: disc(n), roms: [`${disc(n)}.cue`], size: 10 }));
    const second = asDisc(payload, GAME, discs, 2);
    assert.equal(second.name, "Gundam 0079");
    assert.equal(second.fs_name_no_tags, "Gundam 0079");
    assert.deepEqual((second.siblings as Array<Record<string, unknown>>).map((sibling) => [sibling.name, sibling.fs_name_no_tags, sibling.fs_name_no_ext]), [["Gundam 0079", "Gundam 0079", disc(1)]]);
  });
});

describe("a multi-disc game whose every disc a trusted set holds", () => {
  it("is listed to Argosy as its first disc: a one-file zip tagged Disc 1, the others its siblings", async () => {
    const { zips } = await setup();
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", ARGOSY)) as { items: Array<Record<string, any>> };
    const row = listed.items.find((item) => item.name === TITLE)!;
    assert.equal(row.id, GAME.id, "the game keeps its id, so saves and ratings stay with it");
    assert.equal(row.fs_name, `${disc(1)}.zip`);
    assert.equal(row.has_multiple_files, false, "a folder with a disc-tagged file is Argosy's other model, which fetches the cue alone");
    assert.ok(row.tags.includes("Disc 1"));
    assert.equal(row.fs_size_bytes, zips.get(1)!.length, "the size of what is served: Argosy refuses a zip smaller than declared");
    assert.deepEqual(row.files.map((file: any) => file.file_name), [`${disc(1)}.zip`]);
    assert.deepEqual(row.siblings.map((sibling: any) => [sibling.id, sibling.name, sibling.fs_name_no_ext]), [[discRomId(GAME.id, 2), TITLE, disc(2)]]);
    assert.deepEqual(row.sibling_roms, row.siblings);
  });

  it("answers a later disc by its own id, which Argosy asks for when joining the discs", async () => {
    const { zips } = await setup();
    const second = bodyOf(await get(`/api/roms/${discRomId(GAME.id, 2)}`, ARGOSY)) as Record<string, any>;
    assert.equal(second.id, discRomId(GAME.id, 2));
    assert.equal(second.name, TITLE, "the same name: Argosy joins siblings whose names agree");
    assert.equal(second.fs_name, `${disc(2)}.zip`);
    assert.ok(second.tags.includes("Disc 2") && !second.tags.includes("Disc 1"));
    assert.equal(second.fs_size_bytes, zips.get(2)!.length);
    assert.deepEqual(second.siblings.map((sibling: any) => sibling.id), [GAME.id]);
    assert.equal((await get(`/api/roms/${discRomId(GAME.id, 3)}`, ARGOSY)).status, 404);
  });

  it("serves each disc as its own trusted archive, by a ticket scoped to that disc", async () => {
    const { host, zips } = await setup();
    const first = await get(`/api/roms/${GAME.id}/content/${encodeURIComponent(`${disc(1)}.zip`)}`, ARGOSY);
    assert.equal(first.status, 302, String(first.body));
    assert.equal(host.tickets.slice(-1)[0]?.source, "archive:1");
    const second = await get(`/api/roms/${discRomId(GAME.id, 2)}/content/${encodeURIComponent(`${disc(2)}.zip`)}`, ARGOSY);
    assert.equal(second.status, 302, String(second.body));
    assert.equal(host.tickets.slice(-1)[0]?.source, "archive:2");
    assert.equal((await get(`/api/roms/${discRomId(GAME.id, 2)}/content/${encodeURIComponent(`${disc(1)}.zip`)}`, ARGOSY)).status, 404);

    const hints = gameHints("psx", { title: TITLE, parts: PARTS.map((part) => ({ rom: part.romName, sha1: part.sha1, crc32: part.crc32, size: part.size })) } as unknown as Parameters<typeof gameHints>[1]);
    const request = JSON.stringify({ libraryKey: "lib", item: { title: TITLE, hints }, partIndex: 0, source: "archive:2" });
    const before = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request })) as { pending?: boolean; sources: unknown[] };
    assert.equal(before.pending, true, JSON.stringify(before));
    const job = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request })) as { done?: boolean; progress: string };
    assert.match(job.progress, /Disc 2\)\.zip: 2 files/, job.progress);
    const after = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request })) as { sources: Array<{ id: string; size: number; blobRef: string }> };
    assert.equal(after.sources.length, 1, JSON.stringify(after));
    assert.equal(after.sources[0]!.id, "archive:2", "Ether opens only the source with the ticket's id");
    assert.equal(after.sources[0]!.size, zips.get(2)!.length);
    assert.equal((await heldWhole(host, "psx", disc(2)))?.blob, after.sources[0]!.blobRef);
  });

  const scoped = (source: string) => {
    const hints = gameHints("psx", { title: TITLE, parts: PARTS.map((part) => ({ rom: part.romName, sha1: part.sha1, crc32: part.crc32, size: part.size })) } as unknown as Parameters<typeof gameHints>[1]);
    return JSON.stringify({ libraryKey: "lib", item: { id: `game.psx.${GAME.id}`, title: TITLE, hints }, partIndex: 0, source });
  };

  it("tries a disc's fetch again after it fails: a disc has no built ZIP to fall back on", async () => {
    const { host } = await setup();
    const real = host.http.fetchToCache;
    host.http.fetchToCache = async () => {
      throw new Error("archive.org answered 503");
    };
    const failed = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: scoped("archive:2") })) as { progress: string };
    assert.match(failed.progress, /archive\.org answered 503/);
    assert.equal(await refusedWhole(host, "psx", disc(2)), null, "not remembered: one failure must not cost the disc six hours");
    host.http.fetchToCache = real;
    const again = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: scoped("archive:2") })) as { pending?: boolean };
    assert.equal(again.pending, true, JSON.stringify(again));
  });

  it("does not serve a disc's archive of another size than its entry declared", async () => {
    // Argosy checks a disc's download against the listed size, which is the index's.
    const { host } = await setup();
    const other = zipBuild([{ name: `${disc(2)}.cue`, data: utf8Encode("FILE x BINARY") }, { name: "more.bin", data: new Uint8Array(9_000) }]);
    host.http.fetchToCache = async (request) => {
      host.cached.push(request);
      return { blob: host.putBlob(other), size: other.length, crc32: "", md5: "", sha1: "", status: 200 };
    };
    const ran = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: scoped("archive:2") })) as { progress: string };
    assert.match(ran.progress, /bytes, not the \d+ the index lists/);
    const answer = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: scoped("archive:2") })) as { sources: unknown[]; pending?: boolean };
    assert.deepEqual([answer.sources.length, answer.pending], [0, undefined]);
  });

  it("forgets the game's disc entries when a disc's archive is refused, so it is listed as one ZIP again", async () => {
    const { host } = await setup();
    await get("/api/roms?platform_id=0&limit=10", ARGOSY);
    assert.notEqual(await host.kv.get(discPlanKey(GAME)), null);
    // The archive for disc 2 turns out to hold no sheet.
    const bad = zipBuild([{ name: "readme.txt", data: utf8Encode("not a disc") }]);
    host.http.fetchToCache = async (request) => {
      host.cached.push(request);
      return { blob: host.putBlob(bad), size: bad.length, crc32: "", md5: "", sha1: "", status: 200 };
    };
    await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: scoped("archive:2") });
    assert.notEqual(await refusedWhole(host, "psx", disc(2)), null);
    assert.equal(await host.kv.get(discPlanKey(GAME)), null);
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", ARGOSY)) as { items: Array<Record<string, any>> };
    assert.equal(listed.items.find((item) => item.name === TITLE)!.has_multiple_files, true);
    assert.equal((await get(`/api/roms/${discRomId(GAME.id, 2)}/content/${encodeURIComponent(`${disc(2)}.zip`)}`, ARGOSY)).status, 404);
  });

  // Seen on a clean install, 2026-12-19: a three-disc game's discs were listed as
  // `example_playstation_part2`'s ZIPs, which only signed-in users may download. With no account saved
  // each disc's job answered 401, was "simply tried again", and Argosy waited out its download wait.
  it("is not planned as its discs' archives when they are in an item that needs an account and none is saved", async () => {
    const { host } = await setup();
    await noteRestriction(host.kv, "example_playstation_part2", true);
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", ARGOSY)) as { items: Array<Record<string, any>> };
    assert.equal(listed.items.find((item) => item.name === TITLE)!.has_multiple_files, true, "one ZIP, as with no trusted archive");
  });

  it("learns from a disc's 401 that its item needs an account, and plans the game again without it", async () => {
    const { host } = await setup();
    await get("/api/roms?platform_id=0&limit=10", ARGOSY);
    host.http.fetchToCache = async () => {
      throw new Error("plugins: fetchToCache HTTP 401");
    };
    await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: scoped("archive:2") });
    assert.equal((await restrictedItems(host.kv)).has("example_playstation_part2"), true);
    assert.equal(await host.kv.get(discPlanKey(GAME)), null, "the disc entries are forgotten");
    const again = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: scoped("archive:2") })) as { pending?: boolean };
    assert.equal(again.pending, undefined, JSON.stringify(again));
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", ARGOSY)) as { items: Array<Record<string, any>> };
    assert.equal(listed.items.find((item) => item.name === TITLE)!.has_multiple_files, true);
  });

  it("answers a disc's listed file by the file route too, whose id is the disc's", async () => {
    const { host } = await setup();
    const response = await get(`/api/roms/${discRomId(GAME.id, 2)}/files/content/${encodeURIComponent(`${disc(2)}.zip`)}`, ARGOSY);
    assert.equal(response.status, 302, String(response.body));
    assert.equal(host.tickets.slice(-1)[0]?.source, "archive:2");
  });

  it("is still one ZIP to Grout, which unpacks a multi-file game", async () => {
    await setup();
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", GROUT)) as { items: Array<Record<string, any>> };
    const row = listed.items.find((item) => item.name === TITLE)!;
    assert.equal(row.has_multiple_files, true);
    assert.equal(row.fs_name, TITLE);
    assert.equal(row.siblings, undefined);
    assert.deepEqual(row.files.map((file: any) => file.file_name), [`${TITLE}.zip`]);
  });
});

describe("a bonus disc filed with the game", () => {
  it("is left out of the disc entries, which are the numbered discs", () => {
    const withBonus = { ...GAME, parts: [...PARTS, { romName: `${TITLE} (Interactive Sampler CD).cue`, size: 1, crc32: "", md5: "", sha1: "" }, { romName: `${TITLE} (Interactive Sampler CD).bin`, size: 9, crc32: "", md5: "", sha1: "" }] } as Game;
    assert.deepEqual(discsOf(withBonus)?.map((entry) => entry.disc), [1, 2]);
    assert.equal(discsOf({ ...GAME, parts: PARTS.slice(0, 2) } as Game), null, "one disc is not a multi-disc game");
  });

  it("and a second pressing of a disc are both left out: the plain sheet's files are the disc", () => {
    const rev = [1, 2].flatMap((n) => [`${disc(n)} (Rev 1).cue`, `${disc(n)} (Rev 1).bin`]).map((romName) => ({ romName, size: 1, crc32: "", md5: "", sha1: "" }));
    const found = discsOf({ ...GAME, parts: [...rev, ...PARTS] } as Game)!;
    assert.deepEqual(found.map((entry) => entry.title), [disc(1), disc(2)]);
    assert.deepEqual(found[0]!.roms, [`${disc(1)}.cue`, `${disc(1)} (Track 1).bin`]);
  });
});

describe("a multi-disc game whose discs are its own CHDs (En-ROMs)", () => {
  // En-ROMs files a disc game as one CHD a disc, each with its own size and checksums (ADR-0091), so
  // each disc entry is that file of the game, served as its part of the published item.
  const OWN = "Aconcagua (Japan) [T-En by Hilltop v1.0]";
  const own = (n: number) => `Aconcagua (Japan) (Disc ${n}) [T-En by Hilltop v1.0]`;
  const CHDS = [1, 2].map((n) => ({ romName: `${own(n)}.chd`, size: 5000 + n, crc32: `${n}`.repeat(8), md5: "", sha1: `${n + 6}`.repeat(40) }));
  const OWN_GAME = { ...FIXTURE_GAMES[0]!, id: 835680864, platformSlug: "psx", title: OWN, fsName: OWN, parts: CHDS } as Game;

  function ownSetup(): MemoryHost {
    const host = new MemoryHost({});
    configure({ host, catalogue: new InMemoryCatalogue([OWN_GAME]) });
    return host;
  }

  it("is listed to Argosy as RomM lists it: one game, a folder of a CHD a disc", async () => {
    ownSetup();
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", ARGOSY)) as { items: Array<Record<string, any>> };
    const row = listed.items.find((item) => item.name === OWN)!;
    assert.equal(row.id, OWN_GAME.id);
    // Argosy 3.13.0 saves a bare disc beside the games' folders and then makes a folder named after disc 1's
    // file, so discs listed as games of their own all failed: the folder's name must be no disc's file name.
    assert.equal(row.fs_name, OWN);
    assert.equal(row.has_multiple_files, true);
    assert.equal(row.fs_size_bytes, 10003);
    assert.deepEqual(row.files.map((file: any) => [file.id, file.rom_id, file.file_name, file.file_size_bytes, file.category]), [1, 2].map((n) => [discRomId(OWN_GAME.id, n), OWN_GAME.id, `${own(n)}.chd`, 5000 + n, "game"]));
    assert.ok(!row.tags.some((tag: string) => /^Disc/.test(tag)), "the game is not one of its discs");
    assert.equal(row.siblings, undefined, "a sibling would be joined a second time");
    const page = bodyOf(await get(`/api/roms/${OWN_GAME.id}`, ARGOSY)) as Record<string, any>;
    assert.deepEqual(page.files.map((file: any) => file.file_name), row.files.map((file: any) => file.file_name), "the page's list is final to Argosy, so it is the listing's");
    // A device that joined the discs as siblings before still asks for a later one by its id.
    const second = bodyOf(await get(`/api/roms/${discRomId(OWN_GAME.id, 2)}`, ARGOSY)) as Record<string, any>;
    assert.equal(second.fs_name, `${own(2)}.chd`);
    assert.equal(second.fs_size_bytes, 5002);
  });

  it("serves each disc as its file's part of the item, unscoped, so the file's own resolve answers it", async () => {
    const host = ownSetup();
    const parts = (gameHints("psx", { id: OWN_GAME.id, title: OWN, parts: CHDS.map((part) => ({ rom: part.romName, size: part.size, sha1: part.sha1, crc32: part.crc32, region: "", revision: "" })) }).parts as Array<{ rom?: string }>);
    const second = await get(`/api/roms/${discRomId(OWN_GAME.id, 2)}/content/${encodeURIComponent(`${own(2)}.chd`)}`, ARGOSY);
    assert.equal(second.status, 302, String(second.body));
    assert.equal(host.tickets.slice(-1)[0]?.source, undefined);
    assert.equal(host.tickets.slice(-1)[0]?.partIndex, parts.findIndex((part) => part.rom === `${own(2)}.chd`));
    const first = await get(`/api/roms/${OWN_GAME.id}/content/${encodeURIComponent(`${own(1)}.chd`)}`, ARGOSY);
    assert.equal(first.status, 302, String(first.body));
    assert.equal(host.tickets.slice(-1)[0]?.partIndex, parts.findIndex((part) => part.rom === `${own(1)}.chd`));
    // As Argosy asks for a file of a folder: by the file's id.
    for (const n of [1, 2]) {
      const response = await get(`/api/roms/${discRomId(OWN_GAME.id, n)}/files/content/${encodeURIComponent(`${own(n)}.chd`)}`, ARGOSY);
      assert.equal(response.status, 302, String(response.body));
      assert.equal(host.tickets.slice(-1)[0]?.partIndex, parts.findIndex((part) => part.rom === `${own(n)}.chd`));
    }
    assert.equal((await get(`/api/roms/${OWN_GAME.id}/files/content/${encodeURIComponent(`${own(2)}.chd`)}`, ARGOSY)).status, 404, "disc 2's name is not disc 1's file");
  });

  it("is still one ZIP of its CHDs and their playlist for Grout", async () => {
    ownSetup();
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", GROUT)) as { items: Array<Record<string, any>> };
    const row = listed.items.find((item) => item.name === OWN)!;
    assert.equal(row.has_multiple_files, true);
    assert.equal(row.fs_name, OWN);
  });
});

describe("a multi-disc game with a disc no trusted set holds", () => {
  it("stays one ZIP for Argosy too: a disc's own ZIP cannot be built", async () => {
    await setup({ discs: [1] });
    const listed = bodyOf(await get("/api/roms?platform_id=0&limit=10", ARGOSY)) as { items: Array<Record<string, any>> };
    const row = listed.items.find((item) => item.name === TITLE)!;
    assert.equal(row.has_multiple_files, true);
    assert.equal(row.fs_name, TITLE);
    assert.equal((await get(`/api/roms/${discRomId(GAME.id, 2)}`, ARGOSY)).status, 404);
  });
});
