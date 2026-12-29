// The RetroAchievements card: with the owner's web API key, opening a game lists its achievements from
// RetroAchievements by the id the catalogue carries, as RomM's `merged_ra_metadata`, which Argosy shows.
// Cached per game. Tested through the RomM route with RetroAchievements' HTTP stubbed.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { asReleased } from "../src/testing/prebuilt-release.ts";
import { MemoryHost, type FakeAnswer } from "../src/testing/memory-host.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { INGEST_FORMAT, Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { clearPrebuiltIndex, prebuiltBase } from "../src/sources/prebuilt.ts";
import { clearOpenedMetadata } from "../src/sources/catalogue-metadata.ts";
import { enabledKey, statusKey } from "../src/sources/integrations.ts";
import { EARNED_BETWEEN_URL, PAGE } from "../src/sources/ra-progress.ts";
import { raPlayer, raPlayersProblem, raUsernameProblem } from "../src/sources/ra-players.ts";
import { achievementsOf, clearRaState, COMPLETION_URL, testRetroAchievements, FRESH_FOR_MS, GAME_EXTENDED_URL } from "../src/sources/retroachievements.ts";
import { Publisher } from "../src/intake/publish.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { platformId } from "../src/romm/payload.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { bodyOf } from "./body.ts";
import { quickClock } from "./clock.ts";

quickClock();

const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy")!;
const BASE = prebuiltBase(INGEST_FORMAT);
const KEY = "test-ra-key";

/** A Hasheous dump member: one ROM, and its RetroAchievements id when it has one. */
function member(name: string, n: number, ra?: string) {
  const hex = (width: number) => n.toString(16).padStart(width, "0");
  return {
    name: `${name}.json`,
    data: utf8Encode(
      JSON.stringify({
        Name: name,
        Attributes: [{ attributeName: "ROMs", Value: [{ Name: `${name}.hex`, Size: 4096, Crc: hex(8), Sha1: hex(40), SignatureSource: "NoIntros" }] }],
        Metadata: ra === undefined ? [] : [{ Source: "RetroAchievements", Id: ra, Status: "Mapped" }],
      }),
    ),
  };
}

/** Alpha has a set at RetroAchievements (game 501), Beta's id is unknown there (502), Gamma has none. */
const DUMP = zipBuild([member("Alpha", 1, "501"), member("Beta", 2, "502"), member("Gamma", 3)]);

async function published(): Promise<Record<string, { bytes: Uint8Array }>> {
  const build = new CatalogueBuild("2026-12-12T00:00:00Z");
  Object.assign(build.network, {
    [target.url!]: { bytes: DUMP },
    ...Object.fromEntries((target.also ?? []).map((further) => [further.url, { bytes: utf8Encode("") }])),
  });
  const files = await build.platform(target.slug);
  const out: Record<string, { bytes: Uint8Array }> = {};
  Object.assign(out, asReleased(BASE, { ...files, ...build.indexFile() }));
  return out;
}

/** RetroAchievements' Game Extended endpoint, keyed objects as it answers them. */
class FakeRa {
  readonly asked: string[] = [];
  failWith: number | null = null;

  /** A player's unlocks: achievement id, game, badge, date and hardcore, as RetroAchievements orders them. */
  unlocks: Array<[number, number, string, string, 0 | 1]> = [];

  /** The two player endpoints, for the one player `SamPlays`. */
  private player(query: URLSearchParams, completion: boolean): FakeAnswer {
    const known = query.get("u") === "SamPlays";
    if (completion) {
      if (!known) return { status: 404, body: "[]" };
      const games = [...new Set(this.unlocks.map((unlock) => unlock[1]))];
      const rows = games.map((game) => ({ GameID: game, MaxPossible: 9, NumAwarded: this.unlocks.filter((unlock) => unlock[1] === game).length, NumAwardedHardcore: 0, MostRecentAwardedDate: "2026-12-01T00:00:00+00:00", HighestAwardKind: null }));
      const offset = Number(query.get("o"));
      return { status: 200, body: JSON.stringify({ Count: rows.length, Total: rows.length, Results: rows.slice(offset, offset + Number(query.get("c"))) }) };
    }
    const at = (date: string) => Date.parse(`${date.replace(" ", "T")}Z`) / 1000;
    const rows = this.unlocks.filter((unlock) => at(unlock[3]) >= Number(query.get("f")) && at(unlock[3]) <= Number(query.get("t")));
    return { status: 200, body: JSON.stringify(rows.slice(0, PAGE).map(([id, game, badge, date, hard]) => ({ AchievementID: id, GameID: game, BadgeName: badge, Date: date, HardcoreMode: hard }))) };
  }

  answer(request: HostFetchRequest): FakeAnswer | undefined {
    if (request.url.startsWith(COMPLETION_URL) || request.url.startsWith(EARNED_BETWEEN_URL)) {
      this.asked.push(request.url);
      if (this.failWith !== null) return { status: this.failWith, body: "" };
      return this.player(new URL(request.url).searchParams, request.url.startsWith(COMPLETION_URL));
    }
    if (!request.url.startsWith(GAME_EXTENDED_URL)) return undefined;
    this.asked.push(request.url);
    if (this.failWith !== null) return { status: this.failWith, body: "" };
    // RetroAchievements refuses Go's default User-Agent, which Ether sends when a plugin names none
    // (measured 2026-12-14): a 403 a valid key cannot get past.
    const agent = Object.entries(request.headers ?? {}).find(([name]) => name.toLowerCase() === "user-agent")?.[1] ?? "Go-http-client/1.1";
    if (agent.startsWith("Go-http-client")) return { status: 403, body: "" };
    const query = new URL(request.url).searchParams;
    if (query.get("y") !== KEY) return { status: 401, body: JSON.stringify({ message: "Unauthenticated." }) };
    const game = Number(query.get("i"));
    if (game !== 501 && game !== 1) return { status: 404, body: JSON.stringify({ message: "Not found" }) };
    return {
      status: 200,
      body: JSON.stringify({
        ID: game,
        Title: "Alpha",
        Achievements: {
          "9": { ID: 9, Title: "Finish", Description: "Beat the game", Points: 25, BadgeName: "250336", DisplayOrder: 2, NumAwarded: 10, NumAwardedHardcore: 4, type: "win_condition" },
          "8": { ID: 8, Title: "Start", Description: "Press start", Points: 5, BadgeName: "85541", DisplayOrder: 1, NumAwarded: 99, NumAwardedHardcore: 50, type: null },
        },
      }),
    };
  }
}

async function install(ra: FakeRa, settings: Record<string, unknown>, key: string | null) {
  const host = new MemoryHost({ network: await published(), respond: (request) => ra.answer(request) });
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, prebuilt: { host, base: BASE } });
  assert.equal((await ingest.platform(target.slug)).state, "ingested");
  await new Publisher(host, store).publish(target.slug);
  host.settings.get = () => settings;
  if (key !== null) host.secrets.set("raApiKey", key);
  configure({ host });
  return host;
}

const ON = { [enabledKey("retroachievements")]: true };

async function ids(): Promise<Record<string, number>> {
  const response = await dispatch({ method: "GET", path: "/api/roms", query: { platform_ids: String(platformId(target.slug)), limit: "50" } });
  const items = bodyOf(response).items as Array<{ name: string; id: number }>;
  return Object.fromEntries(items.map((item) => [item.name.replace(/ \(.*$/, ""), item.id]));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function detail(id: number): Promise<Record<string, any>> {
  const response = await dispatch({ method: "GET", path: `/api/roms/${id}` });
  assert.equal(response.status, 200);
  return bodyOf(response);
}

describe("RetroAchievements' list on an opened game", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
    clearRaState();
  });

  it("lists the achievements in display order, as Argosy reads them, and asks only once", async () => {
    const ra = new FakeRa();
    await install(ra, ON, KEY);
    const games = await ids();
    const first = await detail(games.Alpha!);
    assert.deepEqual(first.merged_ra_metadata.achievements, [
      {
        ra_id: 8, title: "Start", description: "Press start", points: 5, num_awarded: 99, num_awarded_hardcore: 50,
        badge_id: "85541", badge_url: "https://media.retroachievements.org/Badge/85541.png",
        badge_url_lock: "https://media.retroachievements.org/Badge/85541_lock.png", badge_path: null, badge_path_lock: null,
        display_order: 1, type: null,
      },
      {
        ra_id: 9, title: "Finish", description: "Beat the game", points: 25, num_awarded: 10, num_awarded_hardcore: 4,
        badge_id: "250336", badge_url: "https://media.retroachievements.org/Badge/250336.png",
        badge_url_lock: "https://media.retroachievements.org/Badge/250336_lock.png", badge_path: null, badge_path_lock: null,
        display_order: 2, type: "win_condition",
      },
    ]);
    assert.equal(ra.asked.length, 1);
    assert.match(ra.asked[0]!, /\?i=501&y=test-ra-key$/);
    await detail(games.Alpha!);
    assert.equal(ra.asked.length, 1, "the second open is answered from the cache");
  });

  it("keeps an unknown game's empty answer, and never asks for a game without an id", async () => {
    const ra = new FakeRa();
    await install(ra, ON, KEY);
    const games = await ids();
    assert.equal((await detail(games.Beta!)).merged_ra_metadata, undefined);
    await detail(games.Beta!);
    assert.equal(ra.asked.length, 1, "the empty answer is cached");
    assert.equal((await detail(games.Gamma!)).merged_ra_metadata, undefined);
    assert.equal(ra.asked.length, 1);
  });

  it("asks nothing without a key or with the card off", async () => {
    const ra = new FakeRa();
    await install(ra, ON, null);
    assert.equal((await detail((await ids()).Alpha!)).merged_ra_metadata, undefined);
    clearPrebuiltIndex();
    clearOpenedMetadata();
    await install(ra, { [enabledKey("retroachievements")]: false }, KEY);
    assert.equal((await detail((await ids()).Alpha!)).merged_ra_metadata, undefined);
    assert.equal(ra.asked.length, 0);
  });

  it("answers the detail without achievements when RetroAchievements fails, and asks again next time", async () => {
    const ra = new FakeRa();
    await install(ra, ON, KEY);
    const games = await ids();
    ra.failWith = 503;
    assert.equal((await detail(games.Alpha!)).merged_ra_metadata, undefined);
    ra.failWith = null;
    assert.equal((await detail(games.Alpha!)).merged_ra_metadata.achievements.length, 2);
  });

  it("serves a stale list when asking again fails", async () => {
    const ra = new FakeRa();
    await install(ra, ON, KEY);
    const games = await ids();
    await detail(games.Alpha!);
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + FRESH_FOR_MS + 1;
      ra.failWith = 503;
      assert.equal((await detail(games.Alpha!)).merged_ra_metadata.achievements.length, 2);
      assert.equal(ra.asked.length, 2, "asked again once stale");
    } finally {
      Date.now = realNow;
    }
  });

  it("marks the card's badge error when the key is refused, and its test says so", async () => {
    const ra = new FakeRa();
    const host = await install(ra, ON, "wrong-key");
    await detail((await ids()).Alpha!);
    assert.equal(JSON.parse(String(await host.kv.get(statusKey("retroachievements")))).health, "error");
    const answer = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/setup/retroachievements-test" }));
    assert.equal(answer.ok, false);
    host.secrets.set("raApiKey", KEY);
    assert.equal(bodyOf(await dispatch({ method: "POST", path: "/ether/v1/setup/retroachievements-test" })).ok, true);
    assert.equal(JSON.parse(String(await host.kv.get(statusKey("retroachievements")))).health, "ok");
  });

  it("drops entries without an id and badges that are not names", () => {
    const list = achievementsOf({ Achievements: { a: { Title: "no id" }, "3": { ID: 3, BadgeName: "../x", Points: "7" } } });
    assert.deepEqual(list.map((entry) => [entry.id, entry.badge, entry.points]), [[3, "00000", 7]]);
    assert.deepEqual(achievementsOf(null), []);
  });
});

describe("a person's own progress, as Argosy's RomMAchievementService reads it", () => {
  beforeEach(clearRaState);

  function host(ra: FakeRa, settings: Record<string, unknown>): MemoryHost {
    const made = new MemoryHost({ respond: (request) => ra.answer(request) });
    made.settings.get = () => settings;
    made.secrets.set("raApiKey", KEY);
    configure({ host: made });
    return made;
  }
  const as = (name: string, viewer: string, method: string, path: string) =>
    dispatch({ method, path, headers: { "X-Ether-Viewer": viewer, "X-Ether-Viewer-Name": name } });

  it("refreshes, then answers each game's unlocks by badge, asking only for what is new", async () => {
    const ra = new FakeRa();
    ra.unlocks = [[8, 501, "85541", "2026-11-01 10:00:00", 0], [9, 501, "250336", "2026-11-02 10:00:00", 1]];
    host(ra, { ...ON, raUsername: "SamPlays" });
    const before = bodyOf(await as("Sam", "3", "GET", "/api/users/me"));
    assert.equal(before.ra_username, "SamPlays", "without a name Argosy never asks for a refresh");
    assert.equal(before.ra_progression, null);
    assert.equal((await as("Sam", "3", "POST", "/api/users/3/ra/refresh")).status, 200);
    const me = bodyOf(await as("Sam", "3", "GET", "/api/users/me"));
    assert.deepEqual(me.ra_progression, {
      total: 1,
      results: [{
        rom_ra_id: 501, max_possible: 9, num_awarded: 2, num_awarded_hardcore: 0, most_recent_awarded_date: "2026-12-01T00:00:00+00:00", highest_award_kind: null,
        earned_achievements: [{ id: "85541", date: "2026-11-01 10:00:00" }, { id: "250336", date: "2026-11-02 10:00:00", date_hardcore: "2026-11-02 10:00:00" }],
      }],
    });
    ra.unlocks.push([10, 501, "777", "2026-11-03 10:00:00", 0]);
    ra.asked.length = 0;
    await as("Sam", "3", "POST", "/api/users/3/ra/refresh");
    assert.equal(ra.asked.length, 2, "the games, and the unlocks since the last");
    assert.match(ra.asked[1]!, new RegExp(`&f=${Date.parse("2026-11-02T10:00:00Z") / 1000}&`));
    assert.equal(bodyOf(await as("Sam", "3", "GET", "/api/users/me")).ra_progression.results[0].earned_achievements.length, 3);
  });

  it("reads a history longer than one answer to its end", async () => {
    const ra = new FakeRa();
    const start = Date.parse("2026-01-01T00:00:00Z");
    ra.unlocks = Array.from({ length: PAGE + 20 }, (_, i) => [i + 1, 501, String(i), new Date(start + i * 60_000).toISOString().slice(0, 19).replace("T", " "), 0]);
    host(ra, { ...ON, raUsername: "SamPlays" });
    await as("Sam", "3", "POST", "/api/users/3/ra/refresh");
    assert.equal(bodyOf(await as("Sam", "3", "GET", "/api/users/me")).ra_progression.results[0].earned_achievements.length, PAGE + 20);
  });

  it("shows nobody another person's progress", async () => {
    const ra = new FakeRa();
    host(ra, { ...ON, raUsername: "SamPlays", raPlayers: [{ viewer: 3, player: "SamPlays" }] });
    assert.equal((await as("Alex", "4", "POST", "/api/users/4/ra/refresh")).status, 404);
    assert.equal((await as("Alex", "4", "POST", "/api/users/3/ra/refresh")).status, 404);
    assert.equal("ra_username" in bodyOf(await as("Alex", "4", "GET", "/api/users/me")), false);
    assert.equal(ra.asked.length, 0);
    assert.equal(bodyOf(await as("Samuel", "3", "GET", "/api/users/me")).ra_username, "SamPlays", "a person renamed in Ether stays theirs");
  });

  it("keeps what it has when RetroAchievements fails", async () => {
    const ra = new FakeRa();
    ra.unlocks = [[8, 501, "85541", "2026-11-01 10:00:00", 0]];
    host(ra, { ...ON, raUsername: "SamPlays" });
    await as("Sam", "3", "POST", "/api/users/3/ra/refresh");
    ra.failWith = 500;
    assert.equal((await as("Sam", "3", "POST", "/api/users/3/ra/refresh")).status, 503);
    assert.equal(bodyOf(await as("Sam", "3", "GET", "/api/users/me")).ra_progression.total, 1);
  });

  it("reads one username, or a table of people that replaces it, and refuses anything else", async () => {
    assert.equal(raPlayer({ raUsername: "SamPlays" }, "4"), "SamPlays");
    assert.equal(raPlayer({ raUsername: "SamPlays", raPlayers: [{}] }, "4"), "SamPlays", "a row left blank names nobody");
    const both = { raUsername: "SamPlays", raPlayers: [{ viewer: 3, player: "SamPlays" }, { viewer: "4", player: " AlexRA " }] };
    assert.equal(raPlayer(both, "4"), "AlexRA");
    assert.equal(raPlayer(both, "5"), null, "nobody left out is shown the card's player");
    assert.equal(raPlayersProblem(both.raPlayers), null);
    assert.equal(raPlayersProblem(undefined), null);
    assert.match(raPlayersProblem([{ player: "SamPlays" }]) ?? "", /^Choose a person/);
    assert.match(raPlayersProblem([{ viewer: 3 }]) ?? "", /^Enter a RetroAchievements username/);
    assert.match(raPlayersProblem([{ viewer: 3, player: "sam@example.com" }]) ?? "", /not a RetroAchievements username/);
    assert.match(raPlayersProblem([{ viewer: 3, player: "SamPlays" }, { viewer: 3, player: "AlexRA" }]) ?? "", /once/);
    assert.match(raUsernameProblem("Sam = SamPlays, Alex = AlexRA") ?? "", /For several people/);
    assert.equal(raUsernameProblem(""), null);
    assert.match(raUsernameProblem("sam@example.com") ?? "", /username/);
    const ra = new FakeRa();
    const verdict = await testRetroAchievements(host(ra, { ...ON, raUsername: "Nobody" }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail, /no player named Nobody/);
    const table = await testRetroAchievements(host(ra, { ...ON, raPlayers: [{ viewer: 3, player: "SamPlays" }, { viewer: 4, player: "Nobody" }] }));
    assert.match(table.detail, /no player named Nobody/);
    assert.match((await testRetroAchievements(host(ra, ON))).detail, /add a username/);
  });
});
