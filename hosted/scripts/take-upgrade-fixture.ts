// Take this version's upgrade fixture (ADR-0112): node scripts/take-upgrade-fixture.ts
//
// Writes test/fixtures/upgrade/<manifest version>.json from an install made by this version's own routes,
// with invented settings and records. Run once per release that changed a kept format, before the change:
// a fixture stands for what that version really wrote, so one that exists is never written over.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mock } from "node:test";

import { ALICE, BOB, GAME, ask, filePart, installed, keptKeys, whatIsSeen, type UpgradeFixture } from "../test/upgrade-fixture.ts";
import { bodyOf } from "../test/body.ts";
import { markBuildStarted } from "../src/intake/build-run.ts";
import { SETUP_KEY } from "../src/intake/guided-setup.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import type { SettingsDocument } from "../src/settings.ts";

const version = (JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")) as { version: string }).version;
const folder = new URL("../test/fixtures/upgrade/", import.meta.url);
const file = new URL(`${version}.json`, folder);
if (existsSync(file)) {
  console.error(`${version} has a fixture already; it is what that version wrote, so it is not taken again`);
  process.exit(1);
}

/** Every setting away from its default, so one that stops being read shows. */
const SETTINGS: SettingsDocument = {
  platformsLeftOut: ["tic-80", "psx"],
  listedKinds: ["translation", "hack"],
  oneGameOneRomEnabled: true,
  oneGameOneRomRegionOrder: ["Japan", "Europe", "USA"],
  oneGameOneRomLanguages: ["Ja", "Fr"],
  oneGameOneRomReadableOnly: true,
  oneGameOneRomPreferOfficial: false,
  oneGameOneRomPreferComplete: true,
  sourceArchiveOrg: true,
  sourceRRoms: true,
  sourceNoPayStation: false,
  sourceTic80: true,
  sourceMinerva: false,
  indexerSkip: ["Example indexer"],
  downloadWaitMinutes: 12,
  archiveOrgUsername: "someone@example.test",
  archiveOrgPassword: "invented",
  igdbClientId: "invented",
  igdbClientSecret: "invented",
  raApiKey: "0".repeat(32),
  raUsername: "ExampleOwner",
  raPlayers: [{ viewer: ALICE, player: "ExampleAlice" }],
  aiCallsPerDay: 7,
  aiCollections: [{ name: "Rainy days", ask: "slow, cosy games" }],
  aiCollectionsEssentials: "custom",
  aiCollectionsEssentialPlatforms: ["snes"],
};

mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 2, 3, 4, 5) });
const host = installed(SETTINGS);
const ok = async (...args: Parameters<typeof ask>): Promise<Record<string, unknown>> => {
  mock.timers.tick(60_000);
  const response = await ask(...args);
  assert.ok(response.status >= 200 && response.status < 300, `${args[1]} ${args[2]}: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body === "" || response.body === null || response.body === undefined ? {} : bodyOf(response);
};

for (const [viewer, name] of [[ALICE, "alice"], [BOB, "bob"]] as const) {
  const device = (await ok(viewer, "POST", "/api/devices", { body: { name: `${name}'s handheld`, platform: "android", client: "argosy" } })).device_id as string;
  const save = (fileName: string, text: string, query = ""): Promise<Record<string, unknown>> =>
    ok(viewer, "POST", `/api/saves?rom_id=${GAME.id}&emulator=example&device_id=${encodeURIComponent(device)}${query}`, filePart("saveFile", fileName, utf8Encode(text), "application/octet-stream"));
  await save("game.srm", `${name}'s battery save`);
  await save("game.srm", `${name}'s slot, first`, "&slot=autosave");
  await save("game.srm", `${name}'s slot, second`, "&slot=autosave");
  await ok(viewer, "POST", `/api/states?rom_id=${GAME.id}&emulator=example`, filePart("stateFile", "game.state1", utf8Encode(`${name}'s state`), "application/octet-stream"));
  await ok(viewer, "POST", `/api/screenshots?rom_id=${GAME.id}`, filePart("screenshotFile", "shot.png", utf8Encode(`${name}'s picture`), "image/png"));
  await ok(viewer, "PUT", `/api/roms/${GAME.id}/props`, { body: { rating: viewer === ALICE ? 8 : 3, status: "finished" } });
  await ok(viewer, "POST", "/api/play-sessions", {
    body: { device_id: device, sessions: [{ rom_id: GAME.id, start_time: "2026-01-01T08:00:00Z", end_time: "2026-01-01T08:30:00Z", duration_ms: 1_800_000 }] },
  });
  await ok(viewer, "POST", "/api/collections?is_favorite=true", { body: { name: "Favourites", rom_ids: [GAME.id] } });
  await ok(viewer, "POST", "/api/collections", { body: { name: `${name}'s picks`, description: "Invented", rom_ids: [GAME.id, 2] } });
}
await markBuildStarted(host.kv);
// Plays put the setup's progress there; a finished one holds each of its fields.
await host.kv.put(SETUP_KEY, JSON.stringify({ deviceAt: Date.now(), client: "argosy", gameAt: Date.now(), ready: { item: `game.gb.${GAME.id}`, file: "Example.gb", client: "argosy" } }));

const kept = keptKeys().kv;
const kv: Record<string, string> = {};
for (const key of [...(await host.kv.list(""))].sort()) {
  if (kept.some((prefix) => key === prefix || key.startsWith(`${prefix}:`))) kv[key] = (await host.kv.get(key))!;
}
const durable = Object.fromEntries([...host.durable].map(([sha, bytes]) => [sha, base64Encode(bytes)]));
const fixture: UpgradeFixture = { version, settings: SETTINGS, kv, durable, seen: await whatIsSeen(installed(SETTINGS, kv, durable), SETTINGS) };
mkdirSync(folder, { recursive: true });
writeFileSync(file, `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`${version}: ${Object.keys(kv).length} records, ${Object.keys(fixture.seen).length} answers`);
