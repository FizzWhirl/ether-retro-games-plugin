// The IGDB card (ADR-0081): with the owner's Twitch keys, opening a game fetches its screenshots,
// artwork and trailer from IGDB by the IGDB id the catalogue carries, caches the answer, and keeps the
// install within IGDB's 4 requests a second. Tested through the RomM route with IGDB's HTTP stubbed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
import { clearIgdbState, GAMES_URL, TOKEN_URL } from "../src/sources/igdb.ts";
import { Publisher } from "../src/intake/publish.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { platformId } from "../src/romm/payload.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { bodyOf } from "./body.ts";
import { quickClock } from "./clock.ts";

quickClock();

const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy")!;
const BASE = prebuiltBase(INGEST_FORMAT);

/** A Hasheous dump member: one ROM, and its id at IGDB when it has one. */
function member(name: string, n: number, igdb?: string) {
  const hex = (width: number) => n.toString(16).padStart(width, "0");
  return {
    name: `${name}.json`,
    data: utf8Encode(
      JSON.stringify({
        Name: name,
        Attributes: [{ attributeName: "ROMs", Value: [{ Name: `${name}.hex`, Size: 4096, Crc: hex(8), Sha1: hex(40), SignatureSource: "NoIntros" }] }],
        Metadata: igdb === undefined ? [] : [{ Source: "IGDB", Id: igdb, Status: "Mapped" }],
      }),
    ),
  };
}

/** Six games matched at IGDB (ids 101–106) and one, Gamma, that is not. */
const NAMES = ["Alpha", "Beta", "Delta", "Epsilon", "Zeta", "Eta"];
const DUMP = zipBuild([...NAMES.map((name, at) => member(name, at + 1, String(101 + at))), member("Gamma", 9)]);

async function published(dump = DUMP): Promise<Record<string, { bytes: Uint8Array }>> {
  const build = new CatalogueBuild("2026-12-12T00:00:00Z");
  Object.assign(build.network, {
    [target.url!]: { bytes: dump },
    ...Object.fromEntries((target.also ?? []).map((further) => [further.url, { bytes: utf8Encode("") }])),
  });
  const files = await build.platform(target.slug);
  const out: Record<string, { bytes: Uint8Array }> = {};
  Object.assign(out, asReleased(BASE, { ...files, ...build.indexFile() }));
  return out;
}

const CLIENT_ID = "test-client-id";
const CLIENT_SECRET = "test-client-secret";
const TOKEN = "test-access-token";

/** IGDB's games endpoint for the ids it knows, and the times each request reached it. */
class FakeIgdb {
  readonly hits: number[] = [];
  readonly tokens: string[] = [];
  /** Set to answer every games request with this status. */
  failWith: number | null = null;
  /** Set to refuse the keys at Twitch. */
  refuseKeys = false;

  answer(request: HostFetchRequest): FakeAnswer | undefined {
    if (request.url === TOKEN_URL) {
      this.tokens.push(request.body ?? "");
      const form = new URLSearchParams(request.body ?? "");
      const ok = !this.refuseKeys && form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET && form.get("grant_type") === "client_credentials";
      return ok
        ? { status: 200, body: JSON.stringify({ access_token: TOKEN, expires_in: 5_000_000, token_type: "bearer" }) }
        : { status: 403, body: JSON.stringify({ status: 403, message: "invalid client secret" }) };
    }
    if (request.url !== GAMES_URL) return undefined;
    this.hits.push(Date.now());
    if (this.failWith !== null) return { status: this.failWith, body: "" };
    if (request.headers?.["Client-ID"] !== CLIENT_ID || request.headers?.Authorization !== `Bearer ${TOKEN}`) return { status: 401, body: "" };
    const id = Number(/where id = (\d+);/.exec(request.body ?? "")?.[1]);
    if (!Number.isFinite(id)) return { status: 200, body: JSON.stringify([{ id: 1 }]) };
    return {
      status: 200,
      body: JSON.stringify([
        {
          id,
          screenshots: [{ id: 1, image_id: `shot${id}a` }, { id: 2, image_id: `shot${id}b` }],
          artworks: [{ id: 3, image_id: `art${id}` }],
          videos: [{ id: 4, video_id: `yt${id}` }],
        },
      ]),
    };
  }
}

async function install(igdb: FakeIgdb, settings: Record<string, unknown>, secret: string | null, dump = DUMP) {
  const host = new MemoryHost({ network: await published(dump), respond: (request) => igdb.answer(request) });
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, prebuilt: { host, base: BASE } });
  assert.equal((await ingest.platform(target.slug)).state, "ingested");
  await new Publisher(host, store).publish(target.slug);
  host.settings.get = () => settings;
  if (secret !== null) host.secrets.set("igdbClientSecret", secret);
  configure({ host });
  return host;
}

const WITH_KEYS = { igdbClientId: CLIENT_ID, [enabledKey("igdb")]: true };

/** Each listed game's id by name. */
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

const image = (size: string, id: string) => `https://images.igdb.com/igdb/image/upload/t_${size}/${id}.jpg`;

describe("IGDB's extras on an opened game", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
    clearIgdbState();
  });

  it("carries IGDB's screenshots, artwork and trailer, and asks IGDB only once", async () => {
    const igdb = new FakeIgdb();
    await install(igdb, WITH_KEYS, CLIENT_SECRET);
    const games = await ids();

    const first = await detail(games.Alpha!);
    assert.equal(first.youtube_video_id, "yt101");
    // Argosy's gallery and backgrounds read `launchbox_metadata.images`; Grout reads `ss_metadata`'s URLs.
    assert.deepEqual(first.launchbox_metadata.images, [
      { url: image("720p", "shot101a"), type: "Screenshot - Gameplay" },
      { url: image("720p", "shot101b"), type: "Screenshot - Gameplay" },
      { url: image("1080p", "art101"), type: "Fanart - Background" },
    ]);
    assert.equal(first.ss_metadata.screenshot_url, image("720p", "shot101a"));
    assert.equal(first.ss_metadata.fanart_url, image("1080p", "art101"));
    assert.equal(igdb.hits.length, 1);

    const again = await detail(games.Alpha!);
    assert.equal(again.youtube_video_id, "yt101");
    assert.equal(igdb.hits.length, 1, "the second open is answered from the cache");
    assert.equal(igdb.tokens.length, 1);
    assert.equal(igdb.tokens[0]!.includes(CLIENT_SECRET), true, "the secret goes in Twitch's form body");
  });

  it("keeps every opened game's answer, however many share a key", async () => {
    // Thirty-three games whose IGDB ids are 64 apart, so any fixed number of keys puts them together.
    const many = Array.from({ length: 33 }, (_, at) => ({ name: `Game ${String(at).padStart(2, "0")}`, igdb: 101 + 64 * at }));
    const igdb = new FakeIgdb();
    await install(igdb, WITH_KEYS, CLIENT_SECRET, zipBuild(many.map((game, at) => member(game.name, at + 1, String(game.igdb)))));
    const games = await ids();
    for (const game of many) assert.equal((await detail(games[game.name]!)).youtube_video_id, `yt${game.igdb}`);
    assert.equal(igdb.hits.length, many.length);
    for (const game of many) assert.equal((await detail(games[game.name]!)).youtube_video_id, `yt${game.igdb}`);
    assert.equal(igdb.hits.length, many.length, "every second open is answered from the cache");
  });

  it("asks IGDB again for a game whose cached answer Ether evicted", async () => {
    const igdb = new FakeIgdb();
    const host = await install(igdb, WITH_KEYS, CLIENT_SECRET);
    const games = await ids();
    const before = new Set(host.refsIn(LIBRARY_KEY));
    assert.equal((await detail(games.Alpha!)).youtube_video_id, "yt101");
    assert.ok(host.evict((ref) => before.has(ref)) > 0, "the answer is kept in the cache");
    assert.equal((await detail(games.Alpha!)).youtube_video_id, "yt101");
    assert.equal(igdb.hits.length, 2);
  });

  it("answers the detail as it was without IGDB when IGDB fails, and asks again on the next open", async () => {
    const igdb = new FakeIgdb();
    await install(igdb, WITH_KEYS, CLIENT_SECRET);
    const games = await ids();
    igdb.failWith = 500;
    const failed = await detail(games.Alpha!);
    assert.equal(failed.youtube_video_id, undefined);
    assert.equal(failed.launchbox_metadata, undefined);
    assert.equal(failed.ss_metadata, undefined);
    assert.equal(failed.name, "Alpha");

    igdb.failWith = null;
    assert.equal((await detail(games.Alpha!)).youtube_video_id, "yt101", "a failure is not cached");
    assert.equal(igdb.hits.length, 2);
  });

  for (const [why, settings, secret] of [
    ["no keys", { [enabledKey("igdb")]: false }, null],
    ["a client id and no secret", { igdbClientId: CLIENT_ID, [enabledKey("igdb")]: true }, null],
    ["the card off", { igdbClientId: CLIENT_ID, [enabledKey("igdb")]: false }, CLIENT_SECRET],
  ] as const) {
    it(`makes no IGDB request with ${why}`, async () => {
      const igdb = new FakeIgdb();
      const host = await install(igdb, settings, secret);
      const games = await ids();
      const answered = await detail(games.Alpha!);
      assert.equal(answered.youtube_video_id, undefined);
      assert.deepEqual(
        host.requests.filter((request) => request.url.includes("twitch.tv") || request.url.includes("igdb.com")),
        [],
      );
    });
  }

  it("never looks up a game the catalogue has no IGDB id for", async () => {
    const igdb = new FakeIgdb();
    await install(igdb, WITH_KEYS, CLIENT_SECRET);
    const games = await ids();
    assert.equal((await detail(games.Gamma!)).youtube_video_id, undefined);
    assert.equal(igdb.hits.length, 0);
  });

  it("keeps to 4 requests a second across concurrent details", async () => {
    const igdb = new FakeIgdb();
    await install(igdb, WITH_KEYS, CLIENT_SECRET);
    const games = await ids();
    const answers = await Promise.all(NAMES.map((name) => detail(games[name]!)));
    assert.equal(answers.length, NAMES.length);
    assert.ok(igdb.hits.length >= 4, `IGDB was asked ${igdb.hits.length} times`);
    for (let at = 4; at < igdb.hits.length; at += 1) {
      assert.ok(igdb.hits[at]! - igdb.hits[at - 4]! >= 1000, `requests ${at - 4} and ${at} were ${igdb.hits[at]! - igdb.hits[at - 4]!} ms apart`);
    }
  });
});

describe("the IGDB card", () => {
  beforeEach(() => {
    clearPrebuiltIndex();
    clearOpenedMetadata();
    clearIgdbState();
  });

  async function test(): Promise<unknown> {
    const response = await dispatch({ method: "POST", path: "/ether/v1/setup/igdb-test", body: "" });
    assert.equal(response.status, 200);
    return bodyOf(response).ok;
  }

  it("passes its test with keys Twitch and IGDB accept, and its badge reads ok", async () => {
    const igdb = new FakeIgdb();
    const host = await install(igdb, WITH_KEYS, CLIENT_SECRET);
    assert.equal(await test(), true);
    assert.equal(JSON.parse(host.kv.get(statusKey("igdb")) as string).health, "ok");
  });

  it("fails its test, and its badge reads error, when Twitch refuses the keys", async () => {
    const igdb = new FakeIgdb();
    igdb.refuseKeys = true;
    const host = await install(igdb, WITH_KEYS, CLIENT_SECRET);
    assert.equal(await test(), false);
    assert.equal(JSON.parse(host.kv.get(statusKey("igdb")) as string).health, "error");
    // An opened game is answered all the same.
    const games = await ids();
    assert.equal((await detail(games.Alpha!)).name, "Alpha");
  });

  it("fails its test with no keys, without asking anyone", async () => {
    const igdb = new FakeIgdb();
    const host = await install(igdb, {}, null);
    assert.equal(await test(), false);
    assert.equal(host.requests.filter((request) => request.url.includes("twitch.tv")).length, 0);
  });

  it("is declared with its two fields, the secret among the plugin's secrets, and its test route", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")) as {
      ether: {
        contributes: { integrations: Array<Record<string, unknown>> };
        permissions: { secrets: string[]; network: string[] };
      };
    };
    const card = manifest.ether.contributes.integrations.find((entry) => entry.key === "igdb");
    assert.deepEqual(card?.requiredFields, ["igdbClientId", "igdbClientSecret"]);
    assert.equal(card?.testRoute, "/ether/v1/setup/igdb-test");
    assert.equal(card?.defaultEnabled, undefined, "Ether refuses defaultEnabled beside required fields");
    assert.ok(manifest.ether.permissions.secrets.includes("igdbClientSecret"));
    for (const host of ["id.twitch.tv", "api.igdb.com"]) assert.ok(manifest.ether.permissions.network.includes(host), host);
  });
});
