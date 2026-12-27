// Tests for the hosted adapter's RomM surface and its index format.
//
// Two deliberate choices:
//
//   * Every test calls `dispatch()` the way Ether does — a request object in, a
//     response object out — rather than reaching into handlers, so routing and
//     the prefix stripping are covered by the same assertions as the payloads.
//   * Nothing here needs a network, a DAT, or Ether. The fixture is four games
//     and the packed index is built in-process, which is the same code path a
//     real build uses.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { ADAPTER_KEY, configure, dispatch, splitPath } from "../src/plugin.ts";
import { matchesNoProviderServed } from "../src/romm/routes.ts";
import type { Game } from "../src/catalogue.ts";
import { gameHints } from "../src/intake/items.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { PackedIndex, packRecords } from "../src/packed.ts";
import { channelFields, fileOwnerCandidates, platformId, regionsIn, revisionAndVersion, romFileId, zipSizeOf } from "../src/romm/payload.ts";
import { bodyOf } from "./body.ts";

function useFixture(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

async function get(path: string, query?: Record<string, string | string[]>) {
  return dispatch({ method: "GET", path, query });
}

// -- routing ---------------------------------------------------------------

test("the adapter prefix is stripped, so the same routes work under Ether and in tests", () => {
  const under = splitPath(`/ether/v1/frontend/${ADAPTER_KEY}/api/roms`);
  const direct = splitPath("/api/roms?limit=10");
  assert.equal(under.route, "/api/roms");
  assert.equal(direct.route, "/api/roms");
  assert.equal(direct.query.get("limit"), "10");
});

test("query passed as a map is merged when the path carries none", async () => {
  useFixture();
  const response = await dispatch({ method: "GET", path: "/api/roms", query: { limit: "2" } });
  const body = bodyOf(response);
  assert.equal(body.limit, 2);
  assert.equal(body.items.length, 2);
});

// -- connection surface ----------------------------------------------------

test("heartbeat reports the RomM version Grout gates device auth on", async () => {
  useFixture();
  const response = await get("/api/heartbeat");
  assert.equal(response.status, 200);
  assert.deepEqual(bodyOf(response), { SYSTEM: { VERSION: "5.5.2" }, ROM_PATCHER: { SUPPORTED_EXTENSIONS: [] } });
});

test("heartbeat has no SAVE_SYNC, which turns on Argosy's snapshot sync whatever it holds", async () => {
  useFixture();
  assert.equal("SAVE_SYNC" in (bodyOf(await get("/api/heartbeat")) as object), false);
});

// -- catalogue -------------------------------------------------------------

test("platforms carry a stable id, a curated name and a count", async () => {
  useFixture();
  const response = await get("/api/platforms");
  const platforms = bodyOf(response);
  assert.equal(response.status, 200);
  const gb = platforms.find((entry: { slug: string }) => entry.slug === "gb");
  assert.equal(gb.id, platformId("gb"));
  assert.equal(gb.name, "Game Boy");
  assert.equal(gb.rom_count, 2);
});

test("platforms carry the firmware count Grout offers BIOS files by, and RomM's display name", async () => {
  // Grout shows a platform's BIOS download only when `firmware_count` is above 0 (`catalog/games.go`).
  useFixture();
  const gb = (bodyOf(await get("/api/platforms")) as Array<Record<string, unknown>>).find((entry) => entry.slug === "gb")!;
  assert.equal(gb.firmware_count, (gb.firmware as unknown[]).length);
  assert.equal(gb.display_name, gb.name);
});

test("platforms carry IGDB's category, generation and family, which Grout's platform-mapping filters read", async () => {
  // Expected values are IGDB's, as RomM 5.4.1 records them for IGDB platforms 33 and 7. OpenBOR has
  // no IGDB platform, so it answers them empty, as a RomM platform IGDB does not know does.
  const host = new MemoryHost();
  const openbor: Game = { id: 9001, platformSlug: "openbor", title: "Game", fsName: "Game.zip", region: "", revision: "", parts: [] };
  configure({ host, catalogue: new InMemoryCatalogue([...FIXTURE_GAMES, openbor]) });
  const listed = bodyOf(await get("/api/platforms")) as Array<Record<string, unknown>>;
  const taxonomy = (slug: string) => {
    const entry = listed.find((platform) => platform.slug === slug)!;
    return { category: entry.category, generation: entry.generation, family_name: entry.family_name, family_slug: entry.family_slug };
  };
  assert.deepEqual(taxonomy("gb"), { category: "Portable Console", generation: 4, family_name: "Nintendo", family_slug: "nintendo" });
  assert.deepEqual(taxonomy("psx"), { category: "Console", generation: 5, family_name: "Sony", family_slug: "sony" });
  assert.deepEqual(taxonomy("openbor"), { category: "", generation: null, family_name: "", family_slug: "" });
  const gb = listed.find((platform) => platform.slug === "gb")!;
  assert.deepEqual(bodyOf(await get(`/api/platforms/${gb.id}`)), gb);
});

test("a game names its platform the way Grout files it", async () => {
  // Grout keys a game's ROM folder, artwork, collection grouping and save sync on `platform_fs_slug`,
  // and shows `platform_display_name`; both were absent, so a game seen in a collection had no folder.
  useFixture();
  const listed = bodyOf(await get("/api/roms", { platform_ids: String(platformId("gb")) })).items[0] as Record<string, unknown>;
  const detail = bodyOf(await get(`/api/roms/${listed.id}`)) as Record<string, unknown>;
  for (const game of [listed, detail]) {
    assert.equal(game.platform_fs_slug, "gb");
    assert.equal(game.platform_display_name, "Game Boy");
  }
});

test("a one-file game carries its file's checksums, so a client can match a copy it already holds", async () => {
  // Argosy matches the games already on a device to the server's by the game's SHA-1, MD5 or CRC
  // (`LocalGameMatcher`), and RomM states them on the game as well as on its file.
  useFixture();
  const tetris = bodyOf(await get("/api/roms/1")) as Record<string, unknown>;
  assert.equal(tetris.sha1_hash, "1111111111111111111111111111111111111111");
  assert.equal(tetris.md5_hash, "000000000000deadbeef000000000000");
  assert.equal(tetris.crc_hash, "d1e0f5c1");
  assert.equal(tetris.is_identified, true);
  assert.equal(tetris.is_unidentified, false);
  assert.equal(tetris.has_simple_single_file, true);
  assert.equal(tetris.has_nested_single_file, false);
  // A set is listed as one archive whose checksums nobody published: none is claimed.
  const set = bodyOf(await get("/api/roms/4")) as Record<string, unknown>;
  assert.equal(set.has_multiple_files, true);
  assert.equal(set.has_simple_single_file, false);
  assert.equal(set.sha1_hash, null);
});

test("permissions/me allows deletion, so a hidden variant can leave the device", async () => {
  // Argosy withholds every deletion when this route 404s, on purpose: it cannot tell "nothing is
  // hidden" from "the server did not answer". A 404 therefore defeats 1G1R on the device even
  // though the server stopped publishing those variants, so answering is load-bearing.
  useFixture();
  const response = await get("/api/permissions/me");
  assert.equal(response.status, 200);
  assert.deepEqual(bodyOf(response), {
    is_admin: true,
    hidden: { platforms: [], roms: [] },
  });
});

test("users/me carries the fields a client declares non-null", async () => {
  // **`{username}` alone is not a user.** Argosy's `RomMUser` declares `id`, `enabled` and `role`
  // as non-null with no defaults, and Moshi decodes an absent key to `0`/`null` — so the failure
  // surfaces where the app reads the field, not at parse time, with nothing pointing here.
  // The id is the signed-in viewer's (ADR-0085), so the request carries one, as Ether's proxy sends it.
  useFixture();
  const me = bodyOf(await dispatch({ method: "GET", path: "/api/users/me", headers: { "X-Ether-Viewer": "3", "X-Ether-Viewer-Name": "Sam" } })) as Record<string, unknown>;
  assert.equal(typeof me.id, "number", "id must be present and non-zero, not defaulted");
  assert.equal(me.id, 3);
  assert.equal(me.username, "Sam");
  assert.equal(typeof me.enabled, "boolean");
  assert.equal(typeof me.role, "string");
  assert.equal(typeof me.username, "string");
  // RomM 5.5's: no password of RomM's and no OIDC account behind the viewer.
  assert.equal(me.has_password, false);
  assert.equal(me.email_managed_by_oidc, false);
});

test("config says no EmulatorJS cache, as no EmulatorJS is served", async () => {
  useFixture();
  assert.deepEqual(bodyOf(await get("/api/config")), { PLATFORMS_BINDING: {}, EJS_CACHE_ENABLED: false });
});

test("platform identifiers are the ids the platform listing uses, sorted", async () => {
  useFixture();
  const identifiers = bodyOf(await get("/api/platforms/identifiers")) as number[];
  const listed = bodyOf(await get("/api/platforms")) as Array<{ id: number }>;
  assert.deepEqual(
    identifiers,
    listed.map((entry) => entry.id).sort((a, b) => a - b),
  );
});

test("rom identifiers are what was published, not what the store holds", async () => {
  // Read from the published records so 1G1R is reflected: a variant the server stopped publishing
  // must be absent here or the client keeps it for ever. This test seeds the records directly,
  // which is also the only way to make the two disagree in a fixture.
  const host = useFixture();
  await host.kv.put(
    "publish:v1:gb",
    JSON.stringify({ ids: ["game.gb.7", "game.gb.11", "not-a-number", "game.gb.7"] }),
  );
  const ids = bodyOf(await get("/api/roms/identifiers")) as number[];
  assert.deepEqual(ids, [7, 11], "de-duplicated, sorted, and malformed ids skipped");
});

test("platform_ids filters the page, because that is what real clients send", async () => {
  // **Every RomM client except Grout filters with the plural.** Honouring only `platform_id`
  // meant a client asking for one platform paged the whole library: measured live,
  // `/api/roms?platform_ids=<snes>` answered `total: 46932` with `3do` items in it, so a client
  // paging 100 at a time needed ~470 requests per platform and its filter did nothing.
  useFixture();
  const platforms = bodyOf(await get("/api/platforms")) as Array<{ id: number; slug: string }>;
  const gb = platforms.find((entry) => entry.slug === "gb");
  assert.ok(gb, "the fixture must have a Game Boy platform");

  const page = bodyOf(await get("/api/roms", { platform_ids: String(gb!.id), limit: "50" })) as {
    items: Array<{ platform_slug: string }>;
    total: number;
  };
  const expected = FIXTURE_GAMES.filter((game) => game.platformSlug === "gb").length;
  assert.equal(page.total, expected, "the total must count only the requested platform");
  assert.deepEqual(
    [...new Set(page.items.map((item) => item.platform_slug))],
    ["gb"],
    "no other platform may leak into a filtered page",
  );
});

test("platform_ids accepts a comma-separated list and ignores 'all'", async () => {
  // Clients send both shapes: repeated keys and one comma-separated value. `all` means "no
  // filter", so treating it as an id would 404 a request that is asking for everything.
  useFixture();
  const platforms = bodyOf(await get("/api/platforms")) as Array<{ id: number; slug: string }>;
  const ids = ["gb", "snes"].map((slug) => platforms.find((entry) => entry.slug === slug)!.id);

  const page = bodyOf(await get("/api/roms", { platform_ids: ids.join(","), limit: "50" })) as {
    items: Array<{ platform_slug: string }>;
    total: number;
  };
  const expected = FIXTURE_GAMES.filter((game) => game.platformSlug === "gb" || game.platformSlug === "snes");
  assert.equal(page.total, expected.length);
  assert.deepEqual(
    [...new Set(page.items.map((item) => item.platform_slug))].sort(),
    ["gb", "snes"],
  );

  const all = bodyOf(await get("/api/roms", { platform_ids: "all", limit: "50" })) as { total: number };
  assert.equal(all.total, FIXTURE_GAMES.length, "'all' means no filter, not an unknown id");
});

test("platform_ids repeated reads every value, as Ether hands a hosted adapter a repeated key", async () => {
  // Ether after v0.3.20 passes `?platform_ids=1&platform_ids=2` as an array of both values; read as
  // its first value, the page held one platform's games.
  useFixture();
  const platforms = bodyOf(await get("/api/platforms")) as Array<{ id: number; slug: string }>;
  const ids = ["gb", "snes"].map((slug) => String(platforms.find((entry) => entry.slug === slug)!.id));
  const page = bodyOf(await get("/api/roms", { platform_ids: ids, limit: "50" })) as { items: Array<{ platform_slug: string }> };
  assert.deepEqual([...new Set(page.items.map((item) => item.platform_slug))].sort(), ["gb", "snes"]);
});

test("an unknown id in platform_ids is a 404, not a silent full page", async () => {
  // Answering the whole library for a filter that matched nothing is the failure mode that makes
  // a client look broken; a 404 says which request was wrong.
  useFixture();
  const response = await get("/api/roms", { platform_ids: "999999999", limit: "5" });
  assert.equal(response.status, 404);
});

test("a page reports the true total, and paging neither repeats nor skips", async () => {
  useFixture();
  const first = bodyOf(await get("/api/roms", { limit: "2", offset: "0" })) as {
    items: Array<{ id: number; platform_slug: string }>;
    total: number;
  };
  const second = bodyOf(await get("/api/roms", { limit: "2", offset: "2" })) as {
    items: Array<{ id: number; platform_slug: string }>;
    total: number;
  };
  assert.equal(first.total, FIXTURE_GAMES.length);
  const ids = [...first.items, ...second.items].map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "a page boundary must not repeat an item");
  assert.deepEqual([...ids].sort((a, b) => a - b), FIXTURE_GAMES.map((game) => game.id).sort((a, b) => a - b));
});

test("platform_id filters the listing, and an unknown id is a 404", async () => {
  useFixture();
  const filtered = bodyOf(
    await get("/api/roms", { platform_id: String(platformId("snes")) }),
  ) as { items: Array<{ id: number; platform_slug: string }>; total: number };
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items[0]?.platform_slug, "snes");

  const missing = await get("/api/roms", { platform_id: "12345" });
  assert.equal(missing.status, 404);
});

test("the payload carries the keys Grout actually reads", async () => {
  useFixture();
  const detail = bodyOf(await get("/api/roms/1")) as Record<string, any>;
  // `fs_size_bytes` is the key Grout maps; sending only `size` left the row blank.
  assert.equal(detail.fs_size_bytes, 32768);
  assert.equal(detail.has_multiple_files, false);
  assert.equal(detail.platform_slug, "gb");
  assert.ok(detail.metadatum, "grout reads genre and rating from metadatum");
  assert.equal(detail.files.length, 1);
  assert.equal(detail.files[0].sha1_hash.length, 40);
});

test("a game carries RomM 5.5's fields: files on disk, no js-dos bundle, and no save channels", async () => {
  useFixture();
  const detail = bodyOf(await get("/api/roms/1")) as Record<string, any>;
  assert.equal(detail.files[0].missing_from_fs, false);
  assert.equal(detail.has_jsdos_bundle, false);
  assert.deepEqual(detail.user_channels, []);
  assert.deepEqual(detail.snapshot_save_ids, []);
  assert.equal(detail.channel_file_id, detail.files[0].id, "the one file is the one a channel keys to");
  const listed = (bodyOf(await get("/api/roms", { limit: "50" })) as { items: Array<Record<string, any>> }).items;
  assert.ok(listed.every((item) => item.has_jsdos_bundle === false && item.files.every((file: any) => file.missing_from_fs === false)));
});

test("a channel keys to a disc set's sheet before its tracks, else the first file by name, never an extra", () => {
  const files = [
    { id: 3, file_name: "Game (Track 1).bin" },
    { id: 2, file_name: "Game.CUE" },
    { id: 1, file_name: "Game (Track 2).bin" },
  ];
  assert.equal(channelFields(files).channel_file_id, 2);
  assert.equal(channelFields([{ id: 5, file_name: "b.gb" }, { id: 4, file_name: "A.gb" }]).channel_file_id, 4);
  assert.equal(channelFields([{ id: 6, file_name: "patch.ips", category: "patch" }]).channel_file_id, null);
  assert.equal(channelFields([]).channel_file_id, null);
});

test("Argosy 3.8.0's Steam records pass, metadata_providers=steam, answers an empty page, not the library", async () => {
  useFixture();
  const page = bodyOf(await get("/api/roms", { metadata_providers: "steam", limit: "100", offset: "0" })) as { items: unknown[]; total: number };
  assert.deepEqual([page.items.length, page.total], [0, 0]);
  assert.ok((bodyOf(await get("/api/roms", { metadata_providers: "steam", metadata_providers_logic: "none" })) as { total: number }).total > 0);
  assert.equal(matchesNoProviderServed(["igdb", "steam"], null), false, "any: a game may have an IGDB id");
  assert.equal(matchesNoProviderServed(["igdb", "steam"], "all"), true, "all: no game has a Steam id");
  assert.equal(matchesNoProviderServed(["nonsense"], null), false, "RomM ignores a name it does not know");
  assert.equal(matchesNoProviderServed([], null), false);
});

test("revision and version are read as RomM 5.5 reads them, null when the name has none", () => {
  assert.deepEqual(revisionAndVersion("Tetris (World) (Rev 1)"), { revision: "1", version: null });
  assert.deepEqual(revisionAndVersion("Game (USA) (v1.1)"), { revision: null, version: "1.1" });
  assert.deepEqual(revisionAndVersion("Game (Japan) (REV01) [Ver 2]"), { revision: "01", version: "2" });
  assert.deepEqual(revisionAndVersion("Game (Europe) (Virtual Console)"), { revision: null, version: null });
  assert.deepEqual(revisionAndVersion("Plain"), { revision: null, version: null });
});

test("a multi-part set lists one file, its ZIP, sized as the archive (ADR-0058)", async () => {
  // Argosy shows a file picker for any game listing two files, and a set's discs, tracks or chips
  // are not a choice: the game is the whole set.
  useFixture();
  const set = FIXTURE_GAMES.find((game) => game.id === 4)!;
  const detail = bodyOf(await get("/api/roms/4")) as Record<string, any>;
  assert.equal(detail.has_multiple_files, true);
  assert.equal(detail.fs_name, set.fsName);
  assert.equal(detail.files.length, 1);
  assert.equal(detail.files[0].file_name, `${set.fsName}.zip`);
  assert.equal(detail.files[0].sha1_hash, null, "the archive's own checksum is not known");
  const zipBytes = zipSizeOf(set)!;
  assert.ok(zipBytes > 734003200 * 3, "the files, plus the ZIP's headers and playlist");
  assert.equal(detail.files[0].file_size_bytes, zipBytes);
  assert.equal(detail.fs_size_bytes, zipBytes);
});

test("an arcade set is a one-file game named by its short name, which no client unpacks", async () => {
  // An emulator opens `sengoku2.zip` as the archive: under its title, or unpacked into chips, it
  // downloads and does not launch (ADR-0058).
  const chips = [1, 2].map((n) => ({ romName: `040-p${n}.p${n}`, size: 1048576, crc32: `0000000${n}`, md5: "", sha1: String(n).repeat(40) }));
  const set: Game = { id: 77, platformSlug: "arcade", title: "Sengoku 2 / Sengoku Denshou 2", fsName: "Sengoku 2 / Sengoku Denshou 2", setName: "sengoku2", region: "", revision: "", parts: chips };
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue([...FIXTURE_GAMES, set]) });
  const detail = bodyOf(await get("/api/roms/77")) as Record<string, any>;
  assert.equal(detail.name, set.title);
  assert.equal(detail.has_multiple_files, false);
  assert.equal(detail.fs_name, "sengoku2.zip");
  assert.equal(detail.fs_name_no_ext, "sengoku2");
  assert.deepEqual(
    detail.files.map((file: any) => [file.file_name, file.file_path, file.file_size_bytes]),
    [["sengoku2.zip", "roms/arcade", zipSizeOf(set)]],
  );
  // The published item is the same ZIP: no playlist in it.
  const hints = gameHints("arcade", { id: 77, title: set.title, setName: "sengoku2", parts: chips.map((chip) => ({ rom: chip.romName, size: chip.size, crc32: chip.crc32, sha1: chip.sha1, region: "", revision: "" })) });
  assert.equal(hints.zipName, "sengoku2");
  assert.equal(hints.zipFlat, true);
  assert.equal((hints.parts as Array<{ size: number }>).reduce((sum, part) => sum + part.size, 0), zipSizeOf(set));

  assert.equal((await get("/api/roms/77/content/sengoku2.zip")).status, 302);
  assert.equal((await get(`/api/roms/${detail.files[0].id}/files/content/sengoku2.zip`)).status, 302);
  assert.equal((await get(`/api/roms/77/content/${encodeURIComponent(set.title)}`)).status, 404, "it is not a folder set");
});

test("a non-numeric id says the URL is wrong rather than that the game is missing", async () => {
  useFixture();
  const response = await get("/api/roms/by-name");
  assert.equal(response.status, 400);
  assert.match(bodyOf(response).detail, /integer/);
});

// -- identity --------------------------------------------------------------

test("by-hash finds a game by SHA-1 and 404s an unknown hash", async () => {
  useFixture();
  const hit = await get("/api/roms/by-hash", {
    sha1_hash: "3333333333333333333333333333333333333333",
  });
  assert.equal((bodyOf(hit) as { name: string }).name, "Chrono Trigger (USA)");

  const miss = await get("/api/roms/by-hash", { sha1_hash: "f".repeat(40) });
  assert.equal(miss.status, 404);
});

test("a CRC hit needs the size to agree, because a CRC alone is weak", async () => {
  useFixture();
  const agreeing = await get("/api/roms/by-hash", { crc_hash: "1239a386", size: "65536" });
  assert.equal((bodyOf(agreeing) as { name: string }).name, "Super Mario Land (World)");

  const disagreeing = await get("/api/roms/by-hash", { crc_hash: "1239a386", size: "1" });
  assert.equal(disagreeing.status, 404);
});

test("asking only for MD5 is answered honestly, not as a miss", async () => {
  useFixture();
  const response = await get("/api/roms/by-hash", { md5_hash: "0".repeat(32) });
  assert.equal(response.status, 503);
  assert.match(bodyOf(response).detail, /SHA-1 and CRC32/);
});

test("no hash at all is a client error", async () => {
  useFixture();
  const response = await get("/api/roms/by-hash");
  assert.equal(response.status, 400);
});

// -- content ---------------------------------------------------------------

test("content redirects to the host's media route, which v0.3.13 now forwards", async () => {
  // **A 302 is the fix, not a compromise.** Ether v0.3.13 forwards `Location` from an adapter
  // (`frontendadapter.copyRedirect`), so the client follows this to Ether's own media route and
  // the host streams the bytes. Nothing passes through the guest, so the 4 MiB host-result cap
  // and the 10 MiB response cap — which made this a 501 for the adapter's whole life — do not
  // apply.
  useFixture();
  const response = await get("/api/roms/1/content/Tetris%20(World)%20(Rev%201).gb");
  assert.equal(response.status, 302);
  const location = response.headers?.Location ?? "";
  assert.match(location, /^\/romm\/\.ether-media\//, "root-relative, or the host drops it");
  assert.match(location, /\.ether-media/, "and it is the host's own media route, under the adapter's mount");
  assert.equal(response.body, "", "a redirect carries no body");
});

test("content accepts the fs_name the listing advertises, which is what a client asks for", async () => {
  // **This is the name a real client uses.** The listing says `fs_name: "Tetris (World).gb"`, so
  // Grout asks for exactly that — while the DAT spelling is `Tetris (World) (Rev 1).gb`. Comparing
  // only against the DAT spelling 404d every download through the adapter, and this test did not
  // exist because it only ever used the DAT spelling.
  useFixture();
  const list = bodyOf(await get("/api/roms")) as { items: Array<{ id: number; fs_name: string }> };
  const item = list.items[0]!;
  const response = await get(
    `/api/roms/${item.id}/content/${encodeURIComponent(item.fs_name)}`,
  );
  assert.equal(response.status, 302, `fs_name ${item.fs_name} must reach the mint, not a 404`);
});

test("the redirect carries an item reference Ether can parse", async () => {
  // `core.ParseItemRef` requires `pk:<pluginID>:<kindKey>:<externalID>`; `romm:<id>` parsed as
  // invalid and surfaced as `host_error: not found` on every download while browse worked.
  useFixture();
  const response = await get("/api/roms/1/content/Tetris%20(World)%20(Rev%201).gb");
  assert.equal(response.status, 302);
  const location = decodeURIComponent(response.headers?.Location ?? "");
  assert.match(
    location,
    /pk:community\.fizzwhirl\.retro-games:platform:game\.gb\.1/,
    `the ref must be pk:<plugin>:<kind>:<externalID>, got ${location}`,
  );
});

test("a filename the item does not list is a 404, not the first part", async () => {
  useFixture();
  const response = await get("/api/roms/1/content/not-a-real-file.gb");
  assert.equal(response.status, 404);
});

test("content for an unknown game is a 404", async () => {
  useFixture();
  const response = await get("/api/roms/99/content/x.gb");
  assert.equal(response.status, 404);
});

// -- Argosy ----------------------------------------------------------------
//
// Argosy (v3.0.0-beta.10) decodes with Moshi codegen, which throws on a missing non-null key, so
// these pin every field its models declare required, and the routes it calls that Grout does not.

test("every file carries the keys Argosy's RomMRomFile requires, with a library-unique id", async () => {
  // `id`, `rom_id`, `file_name`, `file_path`, `file_size_bytes` and `full_path` are non-null with
  // no default. One file missing `rom_id` failed the whole page, so a sync imported nothing.
  useFixture();
  const page = bodyOf(await get("/api/roms", { limit: "50" })) as { items: Array<Record<string, any>> };
  const ids = new Set<number>();
  for (const item of page.items) {
    for (const [index, file] of (item.files as Array<Record<string, any>>).entries()) {
      for (const key of ["id", "rom_id", "file_name", "file_path", "file_size_bytes", "full_path"]) {
        assert.ok(file[key] !== undefined && file[key] !== null, `${item.name} file ${index} lacks ${key}`);
      }
      assert.equal(file.rom_id, item.id);
      assert.equal(file.full_path, `${file.file_path}/${file.file_name}`);
      assert.ok(file.id > 0 && file.id < 2 ** 31, "positive and inside a 32-bit int, for Grout's 386 build");
      assert.ok(!ids.has(file.id), `file id ${file.id} is used twice`);
      ids.add(file.id);
    }
    const paths = new Set((item.files as Array<{ file_path: string }>).map((file) => file.file_path));
    assert.equal(paths.size, 1, "one path per game, so Argosy reads no file as a nested extra");
  }
  const single = page.items.find((item) => item.id === 1)!;
  assert.equal(single.files[0].id, 1, "a single-file game's file has the game's id");
});

test("a file id leads back to its game", () => {
  for (const gameId of [1, 4, 2 ** 31 - 1]) {
    for (const index of [0, 1, 7]) {
      const fileId = romFileId(gameId, index);
      assert.ok(fileId >= 1 && fileId <= 2 ** 31 - 1);
      assert.ok(
        fileOwnerCandidates(fileId).some((candidate) => candidate.gameId === gameId && candidate.index === index),
        `${gameId}/${index}`,
      );
    }
  }
});

test("a download ticket asks Ether to wait for the file, thirty minutes unless the owner says otherwise", async () => {
  // Grout fails on the first 503 and never retries; with `wait` on the ticket Ether holds the request
  // until the file is prepared (ether#887, ADR-0054). The figure is the owner's, so it can sit under a
  // reverse proxy's timeout, and 0 turns the wait off.
  const host = useFixture();
  await get("/api/roms/1/content/Tetris%20(World)%20(Rev%201).gb");
  assert.deepEqual(host.tickets.slice(-1)[0]?.wait, { maxSeconds: 1800 });

  const detail = bodyOf(await get("/api/roms/4")) as { files: Array<{ id: number; file_name: string }> };
  const zip = detail.files[0]!;
  const tickets = host.tickets.length;
  await get(`/api/roms/${zip.id}/files/content/${encodeURIComponent(zip.file_name)}`);
  assert.equal(host.tickets.length, tickets + 1);
  assert.deepEqual(host.tickets.slice(-1)[0]?.wait, { maxSeconds: 1800 }, "a set's ZIP waits too");

  (host.settings as { get(): Record<string, unknown> }).get = () => ({ downloadWaitMinutes: 1 });
  await get("/api/roms/1/content/Tetris%20(World)%20(Rev%201).gb");
  assert.deepEqual(host.tickets.slice(-1)[0]?.wait, { maxSeconds: 60 });

  (host.settings as { get(): Record<string, unknown> }).get = () => ({ downloadWaitMinutes: 0 });
  await get("/api/roms/1/content/Tetris%20(World)%20(Rev%201).gb");
  assert.equal(host.tickets.slice(-1)[0]?.wait, undefined, "off: Ether's ordinary 18 s");
});

test("the per-file content route serves a set's one file, its ZIP, by its own id", async () => {
  // Argosy downloads a listed file through `/api/roms/{fileId}/files/content/{name}`.
  const host = useFixture();
  const set = FIXTURE_GAMES.find((game) => game.id === 4)!;
  const detail = bodyOf(await get("/api/roms/4")) as { files: Array<{ id: number; file_name: string }> };
  const zip = detail.files[0]!;
  const response = await get(`/api/roms/${zip.id}/files/content/${encodeURIComponent(zip.file_name)}`);
  assert.equal(response.status, 302, response.body);
  assert.match(response.headers?.Location ?? "", /^\/romm\/\.ether-media\//);
  assert.equal(host.tickets.slice(-1)[0]?.partIndex, undefined, "the whole item, which Ether streams as the ZIP");

  const wrongName = await get(`/api/roms/${zip.id}/files/content/other.bin`);
  assert.equal(wrongName.status, 404, "a name that disagrees with the id is not served");
  const disc = await get(`/api/roms/${zip.id}/files/content/${encodeURIComponent(set.parts[0]!.romName)}`);
  assert.equal(disc.status, 404, "a disc is not served by itself");
});

test("a set asked for as <fs_name>.zip is the set, as Argosy names a server-built archive", async () => {
  useFixture();
  const set = FIXTURE_GAMES.find((game) => game.id === 4)!;
  const asZip = await get(`/api/roms/4/content/${encodeURIComponent(`${set.fsName}.zip`)}`);
  const asName = await get(`/api/roms/4/content/${encodeURIComponent(set.fsName)}`);
  assert.equal(asZip.status, asName.status);
  const single = await get(`/api/roms/1/content/${encodeURIComponent("Tetris (World).gb.zip")}`);
  assert.equal(single.status, 404, "only a set has a server-built archive");
});

test("file_ids does not pick among a set's files: the set is the download", async () => {
  const host = useFixture();
  const set = FIXTURE_GAMES.find((game) => game.id === 4)!;
  const detail = bodyOf(await get("/api/roms/4")) as { files: Array<{ id: number }> };
  const response = await get(`/api/roms/4/content/${encodeURIComponent(`${set.fsName}.zip`)}`, {
    file_ids: String(detail.files[0]!.id),
  });
  assert.equal(response.status, 302);
  assert.equal(host.tickets.slice(-1)[0]?.partIndex, undefined);
});

test("one platform answers by id, in the listing's shape", async () => {
  // Argosy fetches it to sync one platform and before importing a single game.
  useFixture();
  const listed = bodyOf(await get("/api/platforms")) as Array<{ id: number; slug: string }>;
  const gb = listed.find((entry) => entry.slug === "gb")!;
  const response = await get(`/api/platforms/${gb.id}`);
  assert.equal(response.status, 200);
  assert.deepEqual(bodyOf(response), gb);
  assert.equal((await get("/api/platforms/12345")).status, 404);
});

// -- errors ----------------------------------------------------------------

test("an unknown route is a 404, so a client can tell it is the wrong URL", async () => {
  useFixture();
  const response = await get("/api/nope");
  assert.equal(response.status, 404);
  assert.ok(bodyOf(response).detail);
});

// -- the index format ------------------------------------------------------

test("the packed tables round-trip every record and answer a miss", () => {
  const records = [
    { sha1: "a".repeat(40), crc32: "00000001", size: 1024 },
    { sha1: "b".repeat(40), crc32: "fffffffe", size: 2048 },
    { sha1: "0123456789abcdef0123456789abcdef01234567", crc32: "12345678", size: null },
  ];
  const packed = packRecords(records);
  const sha = new PackedIndex(packed.sha1, "sha1");
  const crc = new PackedIndex(packed.crc32, "crc32");

  assert.equal(sha.length, records.length);
  const last = sha.get(records[2]!.sha1);
  assert.ok(last, "every record must be findable");
  assert.equal(last.recordId, 2);
  assert.equal(last.size, null, "an unknown size stays unknown rather than becoming 0");

  const byCrc = crc.getByCrc32("12345678");
  assert.equal(byCrc?.recordId, 2);
  assert.equal(sha.get("f".repeat(40)), null);
  assert.equal(crc.getByCrc32("00000000"), null);
});

test("the table is sorted as bytes, so search can rely on one comparator", () => {
  // 0x0f sorts before 0x10, which a hex *string* comparison also gets right only
  // because both keys are the same width. This pins that assumption.
  const records = [
    { sha1: "10".repeat(20), size: 1 },
    { sha1: "0f".repeat(20), size: 2 },
  ];
  const packed = packRecords(records);
  const index = new PackedIndex(packed.sha1, "sha1");
  assert.equal(index.get("0f".repeat(20))?.recordId, 1);
  assert.equal(index.get("10".repeat(20))?.recordId, 0);
});

test("a table whose width does not divide evenly is refused, not read wrongly", () => {
  assert.throws(() => new PackedIndex(new Uint8Array(27), "sha1"), /not a multiple/);
});

test("duplicate hashes are counted rather than silently merged", () => {
  const records = [
    { sha1: "a".repeat(40), size: 1 },
    { sha1: "a".repeat(40), size: 2 },
  ];
  assert.equal(packRecords(records).sha1Duplicates, 1);
});

// -- helpers ---------------------------------------------------------------

test("every region a title names is reported, not just the first", () => {
  assert.deepEqual(regionsIn("Pokemon (USA, Europe) (Rev 1)"), ["USA", "Europe"]);
  assert.deepEqual(regionsIn("Tetris (World)"), ["World"]);
  // An unknown qualifier is not a region and must not become one.
  assert.deepEqual(regionsIn("Some Game (Set 1)"), []);
});

// -- the catalogue the adapter reads ---------------------------------------

test("serves the index, not the four-game fixture", async () => {
  // **This is the assertion that would have caught the worst defect in the adapter.** `dispatch`
  // used to answer from `InMemoryCatalogue(FIXTURE_GAMES)`, so the live instance reported
  // `total: 4` against a 49,955-item index, every browse check passed against fake data, and every
  // download failed because those ids were never published. Found only by driving Grout's own
  // client at the mounted adapter.
  const host = new MemoryHost();
  configure({ host });
  // A host with KV but no ingested platforms is the honest empty state: the answer must be empty,
  // and specifically must not be the fixture.
  const empty = bodyOf(await dispatch({ method: "GET", path: "/api/roms" })) as {
    total: number;
    items: Array<{ name: string }>;
  };
  assert.equal(empty.total, 0, "an empty index must not fall back to the fixture");
  assert.deepEqual(empty.items, []);

  const platforms = bodyOf(await dispatch({ method: "GET", path: "/api/platforms" })) as unknown[];
  assert.deepEqual(platforms, []);
});

test("a host with no KV is an error on catalogue routes, not four demo games", async () => {
  // The plugin used to fall back to a fixture catalogue here, and once served `total: 4` from a
  // live install. The fixtures now live in `src/testing/` and never ship.
  const real = new MemoryHost();
  const host = new Proxy(real, { get: (target, key) => (key === "kv" ? undefined : Reflect.get(target, key)) });
  configure({ host });
  const roms = await dispatch({ method: "GET", path: "/api/roms" });
  assert.equal(roms.status, 503);
  assert.match(JSON.stringify(bodyOf(roms)), /kv is not available/);
  const health = await dispatch({ method: "GET", path: "/ether/health" });
  assert.equal(health.status, 200, "a route that needs no catalogue still answers");
  useFixture();
});

test("a one-file game named by a chip is given a name with the platform's extension", async () => {
  const { clientFileName } = await import("../src/index-catalogue.ts");
  assert.equal(clientFileName("gb", "The New Chessmaster (Europe, USA)", "dmg-n5e-0.u1"), "The New Chessmaster (Europe, USA).gb");
  assert.equal(clientFileName("gb", "Foreman for Real (Japan)", "foreman for real (japan).bin"), "Foreman for Real (Japan).gb");
  assert.equal(clientFileName("gb", "Tetris (World)", "Tetris (World).gb"), "Tetris (World).gb", "a usable name is kept");
  assert.equal(clientFileName("snes", "Whirlo (Europe)", "whirlo (europe).sfc"), "whirlo (europe).sfc");
});

test("a PICO-8 cart, a PNG image the DAT names `.p8`, is given its own `.p8.png` name", async () => {
  const { clientFileName } = await import("../src/index-catalogue.ts");
  assert.equal(clientFileName("pico-8", "Celeste (v1.0)", "Celeste (v1.0).p8"), "Celeste (v1.0).p8.png");
  assert.equal(clientFileName("pico-8", "Celeste", "Celeste.p8.png"), "Celeste.p8.png", "already the cart's name");
  assert.equal(clientFileName("tic-80", "Tetris", "Tetris.tic"), "Tetris.tic", "no other platform");
});
