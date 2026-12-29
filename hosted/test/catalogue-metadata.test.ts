// Each platform's metadata file in the built catalogue (`sources/catalogue-metadata.ts`), at its one
// seam: built in Node from fixture sources as `scripts/build-catalogue.ts` builds it, adopted on an
// in-memory install, and read back through the RomM API a client calls.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, it } from "node:test";

import { asReleased } from "../src/testing/prebuilt-release.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { INGEST_FORMAT, Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { KIND_KEY, LIBRARY_KEY } from "../src/library.ts";
import { artUrl, systemFor } from "../src/sources/artwork.ts";
import { listingUrl } from "../scripts/box-art.ts";
import { enabledKey } from "../src/sources/integrations.ts";
import { clearPrebuiltIndex, prebuiltBase } from "../src/sources/prebuilt.ts";
import { clearOpenedMetadata, metadataFileName } from "../src/sources/catalogue-metadata.ts";
import { Publisher } from "../src/intake/publish.ts";
import { GAME_LIST_URL } from "../scripts/catalogue-retroachievements.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { platformId } from "../src/romm/payload.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { DB_URL, MEMBER } from "../scripts/launchbox-xml.ts";
import { decoration, readServices } from "../src/sources/integrations.ts";
import { VGDB_URL } from "../scripts/catalogue-openvgdb.ts";
import { franchiseUrl } from "../scripts/catalogue-franchises.ts";
import { igdbKeys } from "../scripts/catalogue-igdb.ts";
import { bodyOf } from "./body.ts";
import { dispatch as signedIn } from "./signed-in.ts";
import { quickClock } from "./clock.ts";

const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy")!;
const BASE = prebuiltBase(INGEST_FORMAT);

type Metadata = Array<{ Source: string; Id: string; Status: string; MatchMethod?: string }>;

/** One member of a Hasheous dump, in the shape the real dump uses: its ROMs, and its ids elsewhere. */
function member(name: string, sha1: string, crc: string, metadata: Metadata) {
  return {
    name: `${name}.json`,
    data: utf8Encode(
      JSON.stringify({
        Name: name,
        Attributes: [
          {
            attributeName: "ROMs",
            Value: [{ Name: `${name}.hex`, Size: 4096, Crc: crc, Sha1: sha1, SignatureSource: "NoIntros", Country: { US: "United States" } }],
          },
        ],
        Metadata: metadata,
      }),
    ),
  };
}

// `Metadata[]` entries as a real dump writes them (the 64DD dump, read 2026-12-12): `Status` is
// `Mapped` or `NotMapped`, and how the match was made is `MatchMethod` (`Automatic`, `ManualByAdmin`,
// `NoMatch`), which does not decide whether it counts.
const DUMP = zipBuild([
  member("Alpha", "1".repeat(40), "11111111", [
    { Source: "IGDB", Id: "7746", Status: "Mapped", MatchMethod: "Automatic" },
    { Source: "RetroAchievements", Id: "3623", Status: "Mapped", MatchMethod: "Automatic" },
    { Source: "TheGamesDb", Id: "18277", Status: "Mapped", MatchMethod: "ManualByAdmin" },
  ]),
  // Matched at IGDB only, and named at RetroAchievements without a match: no `ra_id`.
  member("Beta", "2".repeat(40), "22222222", [
    { Source: "IGDB", Id: "1020", Status: "Mapped", MatchMethod: "Automatic" },
    { Source: "RetroAchievements", Id: "99", Status: "NotMapped", MatchMethod: "NoMatch" },
  ]),
  member("Gamma", "3".repeat(40), "33333333", []),
]);

const SYSTEM = systemFor(target.slug)!;

/** The libretro thumbnail listing for the platform, as GitHub's tree call answers it. */
const LISTING = utf8Encode(JSON.stringify({ tree: [{ path: "Alpha (USA).png", type: "blob" }, { path: "Beta (USA).png", type: "blob" }], truncated: false }));


/**
 * LaunchBox's `Metadata.xml`, in the order the real one writes it: games, then alternate names, then
 * images. Alpha is described, with another name and two images; Beta has a record with no text; a
 * Game Boy game named Gamma must not describe this platform's Gamma.
 */
const LAUNCHBOX = [
  '<?xml version="1.0" standalone="yes"?>',
  "<LaunchBox>",
  "  <Game>",
  "    <Name>Alpha</Name>",
  "    <ReleaseYear>2017</ReleaseYear>",
  "    <Overview>A game about the first letter.</Overview>",
  "    <MaxPlayers>2</MaxPlayers>",
  "    <Cooperative>true</Cooperative>",
  "    <DatabaseID>501</DatabaseID>",
  "    <CommunityRating>4.5</CommunityRating>",
  "    <Platform>Arduboy</Platform>",
  "    <ESRB>E - Everyone</ESRB>",
  "    <Genres>Puzzle; Action</Genres>",
  "    <Developer>Letter Works</Developer>",
  "    <Publisher>Alphabet Press</Publisher>",
  "  </Game>",
  "  <Game>",
  "    <Name>Beta</Name>",
  "    <DatabaseID>502</DatabaseID>",
  "    <Platform>Arduboy</Platform>",
  "  </Game>",
  "  <Game>",
  "    <Name>Gamma</Name>",
  "    <Overview>Not this platform's.</Overview>",
  "    <DatabaseID>503</DatabaseID>",
  "    <Platform>Nintendo Game Boy</Platform>",
  "  </Game>",
  "  <GameAlternateName>",
  "    <AlternateName>Alfa Quest</AlternateName>",
  "    <DatabaseID>501</DatabaseID>",
  "    <Region>Europe</Region>",
  "  </GameAlternateName>",
  "  <GameImage>",
  "    <DatabaseID>501</DatabaseID>",
  "    <FileName>alpha-shot.png</FileName>",
  "    <Type>Screenshot - Gameplay</Type>",
  "  </GameImage>",
  "  <GameImage>",
  "    <DatabaseID>501</DatabaseID>",
  "    <FileName>alpha-fanart.jpg</FileName>",
  "    <Type>Fanart - Background</Type>",
  "  </GameImage>",
  "</LaunchBox>",
].join("\r\n");

const LAUNCHBOX_ZIP = zipBuild([{ name: MEMBER, data: utf8Encode(LAUNCHBOX) }]);

/**
 * OpenVGDB's release ZIP, a real SQLite database with the release's tables. Alpha's year and genre are
 * on two release rows of one ROM, Beta's CRC is stored lower case with a full release date, and Gamma
 * has no release row.
 */
const OPENVGDB = (() => {
  const dir = mkdtempSync(join(tmpdir(), "ether-vgdb-"));
  try {
    const db = new DatabaseSync(join(dir, "openvgdb.sqlite"));
    db.exec("CREATE TABLE ROMs (romID INTEGER PRIMARY KEY AUTOINCREMENT, systemID INTEGER, romHashCRC TEXT, romFileName TEXT)");
    db.exec(
      "CREATE TABLE RELEASES (releaseID INTEGER PRIMARY KEY AUTOINCREMENT, romID INTEGER, releaseTitleName TEXT, " +
        "releaseGenre TEXT, releaseDate TEXT, releaseDeveloper TEXT, releasePublisher TEXT, releaseCoverFront TEXT)",
    );
    const rom = db.prepare("INSERT INTO ROMs (romID, systemID, romHashCRC, romFileName) VALUES (?, ?, ?, ?)");
    rom.run(1, 1, "11111111", "Alpha.hex");
    rom.run(2, 1, "22222222".toLowerCase(), "Beta.hex");
    rom.run(3, 1, "33333333", "Gamma.hex");
    const release = db.prepare("INSERT INTO RELEASES (romID, releaseTitleName, releaseGenre, releaseDate) VALUES (?, ?, ?, ?)");
    release.run(1, "Alpha", null, "1991");
    release.run(1, null, "Platform,Action", null);
    release.run(2, "Beta", "", "1989-05-01");
    db.close();
    // The v29.0 release also holds macOS's resource fork of the database, which sorts first by name.
    return zipBuild([
      { name: "openvgdb.sqlite", data: readFileSync(join(dir, "openvgdb.sqlite")) },
      { name: "__MACOSX/._openvgdb.sqlite", data: utf8Encode("Mac OS X resource fork") },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

/**
 * libretro's franchise list for the platform: Alpha and Beta are one series (Beta by its entry's second
 * CRC), Gamma is a series of one, and a game the catalogue lacks names a series of its own.
 */
const FRANCHISES = utf8Encode(
  [
    'clrmamepro (\n\tname "Arduboy Inc - Arduboy"\n)',
    'game (\n\tcomment "Alpha"\n\tfranchise "Letters"\n\trom ( crc 11111111 )\n)',
    'game (\n\tcomment "Beta"\n\tfranchise "Letters"\n\trom ( crc 99999999 )\n\trom ( crc 22222222 )\n)',
    'game (\n\tcomment "Gamma"\n\tfranchise "Solo"\n\trom ( crc 33333333 )\n)',
    'game (\n\tcomment "Delta"\n\tfranchise "Elsewhere"\n\trom ( crc 44444444 )\n)',
  ].join("\n\n") + "\n",
);

const sources = () => ({
  [target.url!]: { bytes: DUMP, contentType: "application/zip" },
  [listingUrl(SYSTEM)]: { bytes: LISTING, contentType: "application/json" },
  [DB_URL]: { bytes: LAUNCHBOX_ZIP, contentType: "application/zip" },
  [VGDB_URL]: { bytes: OPENVGDB, contentType: "application/zip" },
  [franchiseUrl(target.slug)!]: { bytes: FRANCHISES, contentType: "text/plain" },
  ...Object.fromEntries((target.also ?? []).map((further) => [further.url, { bytes: utf8Encode(""), contentType: "text/plain" }])),
});

/** What the build publishes for the platform, keyed by its URL under the release. */
async function published(): Promise<Record<string, { bytes: Uint8Array }>> {
  const build = new CatalogueBuild("2026-12-12T00:00:00Z");
  Object.assign(build.network, sources());
  const files = await build.platform(target.slug);
  const out: Record<string, { bytes: Uint8Array }> = {};
  Object.assign(out, asReleased(BASE, { ...files, ...build.indexFile() }));
  return out;
}

/** An install over `network`, its platform imported (adopted, where the build can be had) and published. */
async function install(network: Record<string, { bytes: Uint8Array }>) {
  const host = new MemoryHost({ network });
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, prebuilt: { host, base: BASE } });
  assert.equal((await ingest.platform(target.slug)).state, "ingested");
  await new Publisher(host, store).publish(target.slug);
  configure({ host });
  return { host, store };
}

/** Each listed game's name and its ids, as `/api/roms` answers them. */
async function listed(): Promise<Record<string, { ra_id: unknown; igdb_id: unknown; id: number; url_cover: unknown }>> {
  const response = await dispatch({ method: "GET", path: "/api/roms", query: { platform_ids: String(platformId(target.slug)), limit: "50" } });
  assert.equal(response.status, 200);
  const items = bodyOf(response).items as Array<{ name: string; id: number; ra_id: unknown; igdb_id: unknown; url_cover: unknown }>;
  return Object.fromEntries(
    items.map((item) => [item.name.replace(/ \(.*$/, ""), { id: item.id, ra_id: item.ra_id, igdb_id: item.igdb_id, url_cover: item.url_cover }]),
  );
}

/** Each published item's title and its cover, as Ether's console reads them. */
function publishedCovers(host: MemoryHost): Record<string, string | undefined> {
  return Object.fromEntries(
    host.storedItems(KIND_KEY).map((item) => [String(item.title).replace(/ \(.*$/, ""), (item.art as Array<{ url: string }> | undefined)?.[0]?.url]),
  );
}

/** Requests the install made for libretro's thumbnail listing. */
function listingRequests(host: MemoryHost): number {
  return host.requests.filter((request) => request.url.startsWith("https://api.github.com/") || request.url.includes("thumbnails.libretro.com")).length;
}

describe("a platform's metadata in the built catalogue", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
  });

  it("answers each game's RetroAchievements and IGDB ids, as Hasheous matched them", async () => {
    await install({ ...sources(), ...(await published()) });
    const games = await listed();
    assert.deepEqual(
      Object.fromEntries(Object.entries(games).map(([name, game]) => [name, [game.ra_id, game.igdb_id]])),
      { Alpha: [3623, 7746], Beta: [null, 1020], Gamma: [null, null] },
    );
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Alpha!.id}` }));
    assert.equal(detail.ra_id, 3623);
    assert.equal(detail.igdb_id, 7746);
  });

  it("answers the platform's own ids at IGDB and RetroAchievements, as RomM does", async () => {
    await install({ ...sources(), ...(await published()) });
    const platforms = bodyOf(await dispatch({ method: "GET", path: "/api/platforms" })) as Array<{ slug: string; igdb_id: unknown; ra_id: unknown }>;
    const arduboy = platforms.find((platform) => platform.slug === target.slug)!;
    // IGDB's platform 438 and RetroAchievements' console 71 are Arduboy at each.
    assert.deepEqual([arduboy.igdb_id, arduboy.ra_id], [438, 71]);
    const one = bodyOf(await dispatch({ method: "GET", path: `/api/platforms/${platformId(target.slug)}` }));
    assert.deepEqual([one.igdb_id, one.ra_id], [438, 71]);
  });

  it("answers no ids for a platform the install imported itself", async () => {
    const { store } = await install(sources());
    assert.equal((await store.platform(target.slug))?.source.prebuilt, undefined, "built here");
    const games = await listed();
    assert.deepEqual(Object.values(games).map((game) => [game.ra_id, game.igdb_id]), [[null, null], [null, null], [null, null]]);
    assert.deepEqual(Object.values(games).map((game) => game.url_cover), ["", "", ""], "and no covers: the install asks for no listing");
  });

  it("is not adopted when its metadata file's hash is not the one the catalogue names", async () => {
    const built = await published();
    Object.assign(built, asReleased(BASE, { [metadataFileName(target.slug)]: utf8Encode('{"version":1,"games":0,"platform":{},"shards":[[0,2]]}\n{}\n') }));
    const { store } = await install({ ...sources(), ...built });
    assert.equal((await store.platform(target.slug))?.source.prebuilt, undefined, "built here from its source");
    assert.deepEqual(Object.values(await listed()).map((game) => game.ra_id), [null, null, null]);
  });

  it("is adopted again with the index when the cache loses it", async () => {
    const { host, store } = await install({ ...sources(), ...(await published()) });
    const adopted = (await store.platform(target.slug))!;
    host.cache.delete(adopted.metadata!.ref);
    clearOpenedMetadata();
    assert.equal(await store.probe(target.slug), false, "noticed by the maintenance probe");
    const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, prebuilt: { host, base: BASE } });
    assert.equal((await ingest.platform(target.slug)).state, "ingested");
    assert.equal((await listed()).Alpha?.ra_id, 3623);
  });

  it("covers each game the libretro listing has box art for, with no listing asked by the install", async () => {
    const { host } = await install({ ...sources(), ...(await published()) });
    const covers = { Alpha: artUrl(SYSTEM, "Alpha (USA).png"), Beta: artUrl(SYSTEM, "Beta (USA).png") };
    assert.deepEqual(publishedCovers(host), { ...covers, Gamma: undefined });
    const games = await listed();
    assert.deepEqual(
      Object.fromEntries(Object.entries(games).map(([name, game]) => [name, game.url_cover])),
      { ...covers, Gamma: "" },
    );
    assert.equal(bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Alpha!.id}` })).url_cover, covers.Alpha);
    assert.equal(listingRequests(host), 0);
  });

  it("hides the covers while Libretro is off, and shows them again without a listing when it is on", async () => {
    const { host, store } = await install({ ...sources(), ...(await published()) });
    host.settings.get = () => ({ [enabledKey("libretro-art")]: false });
    await new Publisher(host, store).publish(target.slug);
    assert.deepEqual(publishedCovers(host), { Alpha: undefined, Beta: undefined, Gamma: undefined });
    assert.deepEqual(Object.values(await listed()).map((game) => game.url_cover), ["", "", ""]);

    host.settings.get = () => ({});
    await new Publisher(host, store).publish(target.slug);
    assert.equal(publishedCovers(host).Alpha, artUrl(SYSTEM, "Alpha (USA).png"));
    assert.equal((await listed()).Alpha?.url_cover, artUrl(SYSTEM, "Alpha (USA).png"));
    assert.equal(listingRequests(host), 0);
  });
});

describe("LaunchBox's text and images in the built catalogue", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
  });

  const off = { "integration.launchbox.enabled": false };

  /** A game's RomM replies: its row in the listing, its detail, and the game found by its SHA-1, which must agree. */
  async function replies(name: string): Promise<Array<Record<string, any>>> {
    const response = await dispatch({ method: "GET", path: "/api/roms", query: { platform_ids: String(platformId(target.slug)), limit: "50" } });
    const row = (bodyOf(response).items as Array<Record<string, any>>).find((item) => String(item.name).startsWith(name))!;
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${row.id}` }));
    const byHash = bodyOf(await dispatch({ method: "GET", path: "/api/roms/by-hash", query: { sha1_hash: String(detail.sha1_hash) } }));
    return [row, detail, byHash];
  }

  it("describes each game from the catalogue, in the listing and the detail", async () => {
    await install({ ...sources(), ...(await published()) });
    for (const reply of await replies("Alpha")) {
      assert.equal(reply.summary, "A game about the first letter.");
      assert.deepEqual(reply.metadatum.genres, ["Puzzle", "Action"]);
      assert.deepEqual(reply.metadatum.companies, ["Letter Works", "Alphabet Press"]);
      assert.deepEqual(reply.metadatum.game_modes, ["Single player", "Multiplayer", "Co-operative"]);
      assert.equal(reply.metadatum.player_count, "1-2");
      assert.deepEqual(reply.metadatum.age_ratings, ["E - Everyone"]);
      assert.equal(reply.metadatum.average_rating, 90);
      assert.equal(reply.metadatum.first_release_date, Date.UTC(2017, 0, 1));
      assert.equal(reply.ss_metadata.screenshot_url, "https://images.launchbox-app.com/alpha-shot.png");
      assert.equal(reply.ss_metadata.fanart_url, "https://images.launchbox-app.com/alpha-fanart.jpg");
    }
    for (const reply of await replies("Gamma")) {
      assert.equal(reply.summary, "", "another platform's game of the same name describes nothing");
    }
  });

  it("puts the description on the published item", async () => {
    const { host } = await install({ ...sources(), ...(await published()) });
    const alpha = host.storedItems("platform").find((item) => String(item.title).startsWith("Alpha"));
    assert.equal(alpha?.summary, "A game about the first letter.");
  });

  it("asks LaunchBox for no archive: the install fetches only its images", async () => {
    const { host } = await install({ ...sources(), ...(await published()) });
    await replies("Alpha");
    await dispatch({ method: "POST", path: "/ether/job/maintain", body: "{}" });
    const asked = [...host.requests, ...host.cached].map((request) => request.url);
    assert.deepEqual(asked.filter((url) => url === DB_URL), []);
  });

  it("finds a game by LaunchBox's other name for it", async () => {
    await install({ ...sources(), ...(await published()) });
    const response = await dispatch({ method: "GET", path: "/api/roms", query: { platform_ids: String(platformId(target.slug)), search_term: "alfa quest" } });
    assert.deepEqual((bodyOf(response).items as Array<{ name: string }>).map((item) => item.name.replace(/ \(.*$/, "")), ["Alpha"]);
  });

  it("turned off, hides LaunchBox's images, keeps its text and republishes nothing", async () => {
    const { host, store } = await install({ ...sources(), ...(await published()) });
    const before = decoration(await readServices(host));
    host.settings.get = () => off;
    assert.equal(decoration(await readServices(host)), before, "the switch is not part of the publish fingerprint");
    assert.equal((await new Publisher(host, store).publish(target.slug)).unchanged, true);
    for (const reply of await replies("Alpha")) {
      assert.equal(reply.summary, "A game about the first letter.");
      assert.equal(reply.ss_metadata?.screenshot_url, undefined);
      assert.equal(reply.launchbox_metadata, undefined);
    }
  });

  it("counts the games LaunchBox described, for the build's log", async () => {
    const build = new CatalogueBuild("2026-12-12T00:00:00Z");
    Object.assign(build.network, sources());
    await build.platform(target.slug);
    assert.equal(build.described[target.slug]?.LaunchBox, 2);
  });
});

describe("OpenVGDB and libretro's franchise lists in the built catalogue", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
  });

  /** Each published item's year and genre, by title. */
  function facts(host: MemoryHost): Record<string, [unknown, unknown]> {
    return Object.fromEntries(
      host.storedItems(KIND_KEY).map((item) => [String(item.title).replace(/ \(.*$/, ""), [item.year, item.fields?.genre]]),
    );
  }

  async function series(): Promise<unknown> {
    const response = await dispatch({ method: "GET", path: "/api/collections/virtual", query: { type: "collection" } });
    assert.equal(response.status, 200);
    return bodyOf(response);
  }

  it("puts OpenVGDB's year and genre on the published items, matched by CRC", async () => {
    const { host } = await install({ ...sources(), ...(await published()) });
    assert.deepEqual(facts(host), { Alpha: [1991, ["Platform", "Action"]], Beta: [1989, undefined], Gamma: [undefined, undefined] });
  });

  it("keeps LaunchBox's genres and date in the RomM replies where both have them", async () => {
    await install({ ...sources(), ...(await published()) });
    const games = await listed();
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Alpha!.id}` })) as Record<string, any>;
    assert.deepEqual(detail.metadatum.genres, ["Puzzle", "Action"]);
    assert.equal(detail.metadatum.first_release_date, Date.UTC(2017, 0, 1));
  });

  it("answers the platform's series as Argosy's automatic collections, leaving out a series of one", async () => {
    await install({ ...sources(), ...(await published()) });
    const games = await listed();
    const [letters, ...others] = (await series()) as Array<Record<string, unknown>>;
    assert.deepEqual(others, []);
    assert.deepEqual([letters!.name, letters!.rom_ids, letters!.rom_count], ["Letters", [games.Alpha!.id, games.Beta!.id], 2]);
    // RomM's id: the name and type as JSON, in URL-safe base64. Grout keys each series on it.
    assert.equal(Buffer.from(String(letters!.id), "base64url").toString(), '{"name": "Letters", "type": "collection"}');
    assert.deepEqual([letters!.type, letters!.is_virtual], ["collection", true]);
    assert.ok(Number.isFinite(Date.parse(String(letters!.updated_at))));
    assert.deepEqual(bodyOf(await dispatch({ method: "GET", path: "/api/collections/virtual", query: { type: "genre" } })), []);
  });

  it("counts and names in a series only the games this viewer is shown", async () => {
    const { host } = await install({ ...sources(), ...(await published()) });
    const games = await listed();
    const shelves = async (viewer: string) =>
      (bodyOf(await signedIn({ method: "GET", path: "/api/collections/virtual", query: { type: "collection" }, headers: { "X-Ether-Viewer": viewer } })) as Array<{ rom_count: number }>).map((shelf) => shelf.rom_count);
    assert.deepEqual(await shelves("1"), [2]);
    // A Rule hides Beta from the second viewer: a shelf of one is not a series.
    const every = host.kinds.visible!.bind(host.kinds);
    host.kinds.visible = async (kind, ids) => (await every(kind, ids)).filter((id) => !id.endsWith(`.${games.Beta!.id}`));
    assert.deepEqual(await shelves("2"), []);
    assert.deepEqual(await shelves("1"), [2], "what one viewer is shown is not kept for another");
  });

  it("asks OpenVGDB and libretro's franchise lists for nothing", async () => {
    const { host } = await install({ ...sources(), ...(await published()) });
    await series();
    await dispatch({ method: "POST", path: "/ether/job/maintain", body: "{}" });
    await dispatch({ method: "POST", path: "/ether/job/build-catalogue", body: "{}" });
    const asked = [...host.requests, ...host.cached].map((request) => request.url);
    assert.deepEqual(asked.filter((url) => url === VGDB_URL || url.includes("/metadat/franchise/")), []);
  });

  it("has no year, genre or series on a platform the install imported itself", async () => {
    const { host } = await install(sources());
    assert.deepEqual(facts(host), { Alpha: [undefined, undefined], Beta: [undefined, undefined], Gamma: [undefined, undefined] });
    assert.deepEqual(await series(), []);
    assert.deepEqual(host.requests.filter((request) => request.url === VGDB_URL || request.url.includes("/metadat/franchise/")), []);
  });

  it("counts the games OpenVGDB described, for the build's log", async () => {
    const build = new CatalogueBuild("2026-12-12T00:00:00Z");
    Object.assign(build.network, sources());
    await build.platform(target.slug);
    assert.equal(build.described[target.slug]?.OpenVGDB, 2);
  });
});

describe("RetroAchievements' counts in the built catalogue", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
  });

  /** RetroAchievements' game list for Arduboy (console 71): Alpha's game 3623 has 20 achievements. */
  function gameList(status = 200): { fetch: typeof fetch; asked: string[] } {
    const asked: string[] = [];
    const stub = async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      asked.push(url);
      if (!url.startsWith(GAME_LIST_URL)) return new Response("not stubbed", { status: 404 });
      if (status !== 200) return new Response("no", { status });
      return Response.json([
        { Title: "Alpha", ID: 3623, ConsoleID: 71, NumAchievements: 20, Points: 250 },
        { Title: "Elsewhere", ID: 5000, ConsoleID: 71, NumAchievements: 5, Points: 50 },
      ]);
    };
    return { fetch: stub as typeof fetch, asked };
  }

  async function builtWith(ra: { fetch: typeof fetch } | null): Promise<Record<string, { bytes: Uint8Array }>> {
    const build = new CatalogueBuild("2026-12-12T00:00:00Z");
    if (ra !== null) build.useRetroAchievements("ra-key", ra.fetch);
    Object.assign(build.network, sources());
    const files = await build.platform(target.slug);
    const out: Record<string, { bytes: Uint8Array }> = {};
    Object.assign(out, asReleased(BASE, { ...files, ...build.indexFile() }));
    return out;
  }

  /** Each published item's achievement count, as Ether's Rules and sorts read it. */
  function counts(host: MemoryHost): Record<string, unknown> {
    return Object.fromEntries(
      host.storedItems(KIND_KEY).map((item) => [String(item.title).replace(/ \(.*$/, ""), (item.fields as Record<string, unknown> | undefined)?.achievements]),
    );
  }

  it("gives each game RetroAchievements matched its count, from one request for the console", async () => {
    const ra = gameList();
    const { host } = await install({ ...sources(), ...(await builtWith(ra)) });
    assert.deepEqual(counts(host), { Alpha: 20, Beta: undefined, Gamma: undefined });
    assert.equal(ra.asked.length, 1);
    assert.match(ra.asked[0]!, /[?&]i=71&f=1&y=ra-key$/);
  });

  it("builds without counts when RetroAchievements refuses, or with no key", async () => {
    const { host } = await install({ ...sources(), ...(await builtWith(gameList(401))) });
    assert.deepEqual(counts(host), { Alpha: undefined, Beta: undefined, Gamma: undefined });
    const without = await install({ ...sources(), ...(await builtWith(null)) });
    assert.deepEqual(counts(without.host), { Alpha: undefined, Beta: undefined, Gamma: undefined });
  });
});

describe("IGDB's game fields in the built catalogue", () => {
  quickClock();

  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
  });

  const KEYS = { clientId: "test-client", clientSecret: "test-secret" };

  /**
   * IGDB's answers for the games Hasheous linked: Alpha (7746) and Beta (1020), in the expanded shape
   * a `fields game_modes.name,…` query answers. Alpha's modes and rating are LaunchBox's too.
   */
  const IGDB_GAMES: Record<number, Record<string, unknown>> = {
    7746: {
      id: 7746,
      slug: "alpha-quest",
      game_modes: [{ id: 1, name: "Single player" }, { id: 4, name: "Split screen" }],
      franchise: { id: 9, name: "Alphabet" },
      franchises: [{ id: 9, name: "Alphabet" }],
      themes: [{ id: 17, name: "Fantasy" }],
      age_ratings: [{ id: 5, organization: { id: 2, name: "PEGI" }, rating_category: { id: 9, rating: "7" } }],
      alternative_names: [{ id: 3, name: "Alpha: The Quest" }, { id: 4, name: "Alfa" }],
    },
    1020: {
      id: 1020,
      slug: "beta-racer",
      game_modes: [{ id: 2, name: "Multiplayer" }],
      franchises: [{ id: 9, name: "Alphabet" }, { id: 10, name: "Letters" }],
      age_ratings: [{ id: 6, organization: { id: 1, name: "ESRB" }, rating_category: { id: 3, rating: "E" } }],
      first_release_date: 631152000,
      genres: [{ id: 10, name: "Racing" }],
      total_rating: 77.25,
      collections: [{ id: 3, name: "Beta Series" }],
      videos: [{ id: 8, video_id: "dQw4w9WgXcQ" }],
      screenshots: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: n, image_id: `sc${n}` })),
      artworks: [{ id: 1, image_id: "ar1" }, { id: 2, image_id: "ar2" }],
      involved_companies: [
        { id: 1, company: { id: 5, name: "Beta Works" }, developer: true, publisher: false },
        { id: 2, company: { id: 6, name: "Beta Press" }, developer: false, publisher: true },
      ],
    },
  };

  type Asked = { url: string; method: string; headers: Record<string, string>; body: string };

  /**
   * Twitch's token grant and IGDB's games endpoint, stubbed; `failing` answers IGDB with that status,
   * and `dropped` requests to IGDB fail on the network first (undici's "fetch failed").
   */
  function twitchAndIgdb(failing?: number, dropped = 0, timesFailing?: number): { fetch: typeof fetch; asked: Asked[] } {
    const asked: Asked[] = [];
    const stub = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const body = String(init.body ?? "");
      asked.push({ url, method: init.method ?? "GET", headers, body });
      if (url.startsWith("https://id.twitch.tv/oauth2/token")) {
        return Response.json({ access_token: "token-1", expires_in: 3600, token_type: "bearer" });
      }
      if (url === "https://api.igdb.com/v4/games") {
        if (failing !== undefined) return new Response("no", { status: failing });
        if (dropped > 0) {
          dropped -= 1;
          throw new TypeError("fetch failed");
        }
        const ids = (/where id = \(([\d,\s]+)\)/.exec(body)?.[1] ?? "").split(",").map((id) => Number(id.trim()));
        return Response.json(ids.flatMap((id) => (IGDB_GAMES[id] === undefined ? [] : [IGDB_GAMES[id]])));
      }
      if (url === "https://api.igdb.com/v4/game_time_to_beats") {
        if (timesFailing !== undefined) return new Response("no", { status: timesFailing });
        // Beta's times; Alpha has none. IGDB leaves out a time nobody reported.
        return Response.json(/1020/.test(body) ? [{ id: 305, game_id: 1020, hastily: 30300, normally: 46800 }] : []);
      }
      return new Response("not stubbed", { status: 404 });
    };
    return { fetch: stub as typeof fetch, asked };
  }

  /** What the build publishes for the platform with IGDB's stage given `fetch`, or skipped without one. */
  async function publishedWith(igdb: { fetch: typeof fetch } | null): Promise<{ files: Record<string, { bytes: Uint8Array }>; build: CatalogueBuild }> {
    const build = new CatalogueBuild("2026-12-12T00:00:00Z");
    if (igdb !== null) build.useIgdb(KEYS, igdb.fetch);
    Object.assign(build.network, sources());
    const built = await build.platform(target.slug);
    const files: Record<string, { bytes: Uint8Array }> = {};
    Object.assign(files, asReleased(BASE, { ...built, ...build.indexFile() }));
    return { files, build };
  }

  /** Each game's IGDB-filled fields in its listing row and its detail, which must agree. */
  async function fields(): Promise<Record<string, Record<string, unknown>>> {
    const response = await dispatch({ method: "GET", path: "/api/roms", query: { platform_ids: String(platformId(target.slug)), limit: "50" } });
    const out: Record<string, Record<string, unknown>> = {};
    for (const row of bodyOf(response).items as Array<Record<string, any>>) {
      const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${row.id}` })) as Record<string, any>;
      const picked = (reply: Record<string, any>) => ({
        slug: reply.slug,
        game_modes: reply.metadatum.game_modes,
        age_ratings: reply.metadatum.age_ratings,
        franchises: reply.metadatum.franchises,
        alternative_names: reply.alternative_names,
        themes: reply.igdb_metadata?.themes,
      });
      assert.deepEqual(picked(row), picked(detail), `${row.name}: the listing and the detail agree`);
      out[String(row.name).replace(/ \(.*$/, "")] = picked(detail);
    }
    return out;
  }

  it("answers IGDB's modes, ratings, franchises, other names, themes and slug, LaunchBox winning where both have one", async () => {
    const { files } = await publishedWith(twitchAndIgdb());
    await install({ ...sources(), ...files });
    const games = await fields();
    assert.deepEqual(games.Alpha, {
      slug: "alpha-quest",
      // LaunchBox's modes and ESRB rating, not IGDB's.
      game_modes: ["Single player", "Multiplayer", "Co-operative"],
      age_ratings: ["E - Everyone"],
      // libretro's series and IGDB's franchises together.
      franchises: ["Alphabet", "Letters"],
      // Sorted, as RomM sorts them.
      alternative_names: ["Alfa", "Alpha: The Quest"],
      themes: ["Fantasy"],
    });
    // LaunchBox's record of Beta has no players or rating, so IGDB's fill them.
    assert.deepEqual(games.Beta, {
      slug: "beta-racer",
      game_modes: ["Multiplayer"],
      age_ratings: ["E"],
      franchises: ["Alphabet", "Letters"],
      alternative_names: [],
      themes: [],
    });
    // Gamma has no IGDB id: RomM's empty fields, libretro's series alone, and the slug of its own name.
    assert.match(String(games.Gamma?.slug), /^gamma/);
    assert.deepEqual(
      { ...games.Gamma, slug: null },
      { slug: null, game_modes: [], age_ratings: [], franchises: ["Solo"], alternative_names: [], themes: undefined },
    );
  });

  it("answers IGDB's genres, companies, rating, series and trailer", async () => {
    const { files } = await publishedWith(twitchAndIgdb());
    await install({ ...sources(), ...files });
    const games = await listed();
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Beta!.id}` })) as Record<string, any>;
    assert.deepEqual(detail.igdb_metadata.genres, ["Racing"]);
    assert.deepEqual(detail.igdb_metadata.companies, ["Beta Works", "Beta Press"]);
    assert.equal(detail.igdb_metadata.total_rating, "77.3");
    assert.deepEqual(detail.metadatum.collections, ["Beta Series"]);
    // The build's trailer when the owner has no IGDB card.
    assert.equal(detail.youtube_video_id, "dQw4w9WgXcQ");
  });

  it("answers IGDB's screenshots, artwork and times to beat from the build", async () => {
    const { files } = await publishedWith(twitchAndIgdb());
    await install({ ...sources(), ...files });
    const games = await listed();
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Beta!.id}` })) as Record<string, any>;
    const shot = (id: string) => `https://images.igdb.com/igdb/image/upload/t_720p/${id}.jpg`;
    // Grout's one screenshot and background, as URLs it reads as they are.
    assert.equal(detail.ss_metadata.screenshot_url, shot("sc1"));
    assert.equal(detail.ss_metadata.fanart_url, "https://images.igdb.com/igdb/image/upload/t_1080p/ar1.jpg");
    // Argosy's gallery: the first six screenshots, never in `merged_screenshots`, which Grout joins onto the host.
    const listedShots = (detail.launchbox_metadata.images as Array<{ url: string; type: string }>).filter((image) => image.type === "Screenshot - Gameplay");
    assert.deepEqual(listedShots.map((image) => image.url), ["sc1", "sc2", "sc3", "sc4", "sc5", "sc6"].map(shot));
    assert.deepEqual(detail.merged_screenshots ?? [], []);
    // IGDB's times in RomM's HowLongToBeat names, in seconds; completionist unreported.
    assert.deepEqual(detail.hltb_metadata, { main_story: 30300, main_plus_extra: 46800, completionist: null });
    const alpha = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Alpha!.id}` })) as Record<string, any>;
    assert.equal(alpha.hltb_metadata, undefined, "no times, no field");
  });

  it("keeps IGDB's other fields when its times to beat are refused", async () => {
    const { files } = await publishedWith(twitchAndIgdb(undefined, 0, 400));
    await install({ ...sources(), ...files });
    const games = await listed();
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${games.Beta!.id}` })) as Record<string, any>;
    assert.deepEqual(detail.igdb_metadata.genres, ["Racing"]);
    assert.equal(detail.hltb_metadata, undefined);
  });

  it("adds IGDB's franchises to the platform's series", async () => {
    const { files } = await publishedWith(twitchAndIgdb());
    await install({ ...sources(), ...files });
    const games = await listed();
    const response = await dispatch({ method: "GET", path: "/api/collections/virtual", query: { type: "collection" } });
    const shelves = bodyOf(response) as Array<{ id: string; name: string; rom_ids: number[] }>;
    const both = [games.Alpha!.id, games.Beta!.id];
    assert.deepEqual(shelves.map((entry) => [entry.name, entry.rom_ids]), [["Alphabet", both], ["Letters", both]]);
    assert.equal(new Set(shelves.map((entry) => entry.id)).size, 2);
  });

  it("asks Twitch for a token once and IGDB for every linked game in one request, with the token", async () => {
    const igdb = twitchAndIgdb();
    const { build } = await publishedWith(igdb);
    const token = igdb.asked.filter((request) => request.url.startsWith("https://id.twitch.tv/"));
    assert.equal(token.length, 1);
    assert.equal(token[0]!.method, "POST");
    assert.deepEqual(
      Object.fromEntries(new URLSearchParams(token[0]!.body)),
      { client_id: "test-client", client_secret: "test-secret", grant_type: "client_credentials" },
      "the secret in the form body, never the URL",
    );
    assert.equal(token[0]!.url.includes("test-secret"), false);
    const games = igdb.asked.filter((request) => request.url === "https://api.igdb.com/v4/games");
    assert.equal(games.length, 1);
    assert.equal(games[0]!.method, "POST");
    assert.equal(games[0]!.headers["client-id"], "test-client");
    assert.equal(games[0]!.headers.authorization, "Bearer token-1");
    assert.match(games[0]!.body, /where id = \(1020,7746\);/);
    assert.match(games[0]!.body, /limit 500;/);
    const times = igdb.asked.filter((request) => request.url === "https://api.igdb.com/v4/game_time_to_beats");
    assert.equal(times.length, 1, "the times of the same games in one request");
    assert.match(times[0]!.body, /where game_id = \(1020,7746\);/);
    assert.equal(times[0]!.headers.authorization, "Bearer token-1");
    assert.equal(build.described[target.slug]?.IGDB, 2, "how many games IGDB described, for the build's log");
  });

  it("without keys, makes no request, and the catalogue is adopted with the fields empty", async () => {
    const { files, build } = await publishedWith(null);
    const { store } = await install({ ...sources(), ...files });
    assert.ok((await store.platform(target.slug))?.source.prebuilt, "adopted from the build");
    const games = await fields();
    assert.deepEqual(games.Alpha?.franchises, ["Letters"], "libretro's series alone");
    assert.deepEqual(games.Alpha?.alternative_names, []);
    assert.deepEqual(games.Beta?.age_ratings, []);
    assert.equal(games.Alpha?.themes, undefined);
    assert.equal(build.described[target.slug]?.IGDB, undefined);
  });

  it("tries a request again when the network drops it", async () => {
    const { files, build } = await publishedWith(twitchAndIgdb(undefined, 1));
    await install({ ...sources(), ...files });
    assert.equal(build.described[target.slug]?.IGDB, 2);
    assert.notDeepEqual((await fields()).Beta?.game_modes, []);
  });

  it("builds the platform without IGDB when IGDB refuses", async () => {
    const { files, build } = await publishedWith(twitchAndIgdb(401));
    await install({ ...sources(), ...files });
    const games = await fields();
    assert.deepEqual(games.Beta?.game_modes, []);
    assert.equal(build.described[target.slug]?.IGDB, 0);
  });

  it("reads the keys from the build's environment only when both are set", () => {
    assert.deepEqual(igdbKeys({ IGDB_CLIENT_ID: "a", IGDB_CLIENT_SECRET: "b" }), { clientId: "a", clientSecret: "b" });
    assert.equal(igdbKeys({ IGDB_CLIENT_ID: "a", IGDB_CLIENT_SECRET: "" }), null);
    assert.equal(igdbKeys({}), null);
  });
});

describe("a fan translation's metadata, borrowed from its original game", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
  });

  // Tetris and Puzzle are each in the catalogue once, translated under En-ROMs' and GoodTools' tags;
  // GoodTools writes Puzzle's region `(J)`. Lonely's original is not in the catalogue; Twin's translation
  // names a title two games carry.
  const dump = zipBuild([
    member("Tetris (Japan)", "a".repeat(40), "aaaaaaaa", [{ Source: "IGDB", Id: "600", Status: "Mapped" }]),
    member("Tetris (Japan) [T-En by Someone v1.0]", "b".repeat(40), "bbbbbbbb", []),
    member("Puzzle (Japan)", "c".repeat(40), "cccccccc", []),
    member("Puzzle (J) [T+Eng1.0_Someone]", "d".repeat(40), "dddddddd", []),
    member("Lonely (Japan) [T-En by Nobody]", "e".repeat(40), "eeeeeeee", []),
    member("Twin (Japan)", "f".repeat(40), "ffffffff", []),
    member("Twin (USA)", "0".repeat(40), "00000000", []),
    member("Twin (J) [T+Eng]", "9".repeat(40), "99999999", []),
  ]);
  const listing = utf8Encode(
    JSON.stringify({ tree: ["Tetris (Japan).png", "Puzzle (Japan).png", "Twin (Japan).png"].map((path) => ({ path, type: "blob" })), truncated: false }),
  );
  const launchbox = [
    '<?xml version="1.0" standalone="yes"?>',
    "<LaunchBox>",
    ...[
      ["Tetris", "Falling blocks.", "601"],
      ["Puzzle", "A puzzle.", "602"],
      ["Lonely", "Alone.", "603"],
      ["Twin", "Two of them.", "604"],
    ].map(
      ([name, overview, id]) =>
        `  <Game>\n    <Name>${name}</Name>\n    <Overview>${overview}</Overview>\n    <DatabaseID>${id}</DatabaseID>\n    <Platform>Arduboy</Platform>\n  </Game>`,
    ),
    "</LaunchBox>",
  ].join("\r\n");
  const translated = () => ({
    ...sources(),
    [target.url!]: { bytes: dump, contentType: "application/zip" },
    [listingUrl(SYSTEM)]: { bytes: listing, contentType: "application/json" },
    [DB_URL]: { bytes: zipBuild([{ name: MEMBER, data: utf8Encode(launchbox) }]), contentType: "application/zip" },
  });

  async function built(): Promise<{ files: Record<string, { bytes: Uint8Array }>; build: CatalogueBuild }> {
    const build = new CatalogueBuild("2026-12-12T00:00:00Z");
    Object.assign(build.network, translated());
    const out: Record<string, { bytes: Uint8Array }> = {};
    Object.assign(out, asReleased(BASE, { ...(await build.platform(target.slug)), ...build.indexFile() }));
    return { files: out, build };
  }

  /** Each listed game, by its file name (an identified game's `name` is the bare game): its cover, description, IGDB id and SHA-1. */
  async function games(): Promise<Record<string, { url_cover: unknown; summary: unknown; igdb_id: unknown; sha1_hash: unknown }>> {
    const response = await dispatch({ method: "GET", path: "/api/roms", query: { platform_ids: String(platformId(target.slug)), limit: "50" } });
    const items = bodyOf(response).items as Array<Record<string, any>>;
    const out: Record<string, { url_cover: unknown; summary: unknown; igdb_id: unknown; sha1_hash: unknown }> = {};
    for (const item of items) {
      const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${item.id}` }));
      out[String(item.fs_name_no_ext)] = { url_cover: item.url_cover, summary: detail.summary, igdb_id: item.igdb_id, sha1_hash: detail.sha1_hash };
    }
    return out;
  }

  it("shows a translation with its original's cover and description, under its own name and files", async () => {
    await install({ ...translated(), ...(await built()).files });
    const listed = await games();
    assert.deepEqual(listed["Tetris (Japan) [T-En by Someone v1.0]"], {
      url_cover: artUrl(SYSTEM, "Tetris (Japan).png"),
      summary: "Falling blocks.",
      igdb_id: 600,
      sha1_hash: "b".repeat(40),
    });
    assert.deepEqual(listed["Puzzle (J) [T+Eng1.0_Someone]"], {
      url_cover: artUrl(SYSTEM, "Puzzle (Japan).png"),
      summary: "A puzzle.",
      igdb_id: null,
      sha1_hash: "d".repeat(40),
    });
  });

  it("leaves a translation as it is when its original is not in the catalogue, or is two games", async () => {
    await install({ ...translated(), ...(await built()).files });
    const listed = await games();
    assert.deepEqual(listed["Lonely (Japan) [T-En by Nobody]"], { url_cover: "", summary: "", igdb_id: null, sha1_hash: "e".repeat(40) });
    assert.equal(listed["Twin (J) [T+Eng]"]?.summary, "");
  });

  it("counts the translations that borrowed, for the build's log", async () => {
    assert.equal((await built()).build.described[target.slug]?.translations, 2);
  });
});
