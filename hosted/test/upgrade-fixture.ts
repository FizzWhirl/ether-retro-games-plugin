// What an install of one version holds, and what its devices then see: the upgrade fixtures of ADR-0112.
//
// A fixture is a file `fixtures/upgrade/<version>.json`, taken from that version's own code by
// `scripts/take-upgrade-fixture.ts` and never edited or taken again: its settings, its kept records with
// invented values, the bytes they name, and the answers each viewer's device got. `upgrade.test.ts` puts
// it under today's code and asks the same questions.

import { readFileSync } from "node:fs";

import { adapterRequest } from "../src/testing/ether-proxy.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import type { Response } from "../src/http.ts";
import { buildStarted } from "../src/intake/build-run.ts";
import { clearSetupNotes, readProgress } from "../src/intake/guided-setup.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { base64Encode } from "../src/sources/bytes.ts";
import { sha256 } from "../src/testing/digest.ts";
import { raPlayer } from "../src/sources/ra-players.ts";
import {
  aiCallsPerDay,
  aiCollectionSettings,
  archiveUsername,
  downloadWaitSeconds,
  enabledSources,
  indexerSkip,
  leftOutPlatforms,
  listedKinds,
  oneGameOneRomSettings,
  settingsErrors,
  type SettingsDocument,
} from "../src/settings.ts";

export const ALICE = "7";
export const BOB = "9";
export const GAME = FIXTURE_GAMES[0]!;

export interface UpgradeFixture {
  /** The version whose code wrote it. */
  version: string;
  settings: SettingsDocument;
  /** The kept records only (`scripts/kept-keys.txt`): everything else is rebuilt. */
  kv: Record<string, string>;
  /** Durable bytes by SHA-256, base64. */
  durable: Record<string, string>;
  /** What the plugin read from the settings, and what each device was answered, by question. */
  seen: Record<string, unknown>;
}

/** The lines of `kept-keys.txt`: every settings key and kept record prefix a fixture must hold. */
export function keptKeys(): { settings: string[]; kv: string[] } {
  const lines = readFileSync(new URL("../scripts/kept-keys.txt", import.meta.url), "utf8").split("\n").map((line) => line.trim());
  const of = (kind: string): string[] => lines.filter((line) => line.startsWith(`${kind} `)).map((line) => line.split(" ")[1]!);
  return { settings: of("setting"), kv: of("kv") };
}

/** Today's code, over an install that holds this. */
export function installed(settings: SettingsDocument, kv: Record<string, string> = {}, durable: Record<string, string> = {}): MemoryHost {
  const host = new MemoryHost();
  Object.assign(host, { settings: { get: () => settings } });
  for (const [key, value] of Object.entries(kv)) host.kv.put(key, value);
  for (const [sha, bytes] of Object.entries(durable)) host.durable.set(sha, new Uint8Array(Buffer.from(bytes, "base64")));
  clearSetupNotes();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

export async function ask(
  viewer: string,
  method: string,
  path: string,
  extra: { body?: unknown; bodyBase64?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  return dispatch({
    method,
    ...adapterRequest(path),
    headers: {
      "X-Ether-Viewer": viewer,
      "X-Ether-Viewer-Name": viewer === ALICE ? "alice" : "bob",
      ...(extra.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...extra.headers,
    },
    ...(extra.body === undefined ? {} : { body: JSON.stringify(extra.body) }),
    ...(extra.bodyBase64 === undefined ? {} : { bodyBase64: extra.bodyBase64 }),
  });
}

/** Every answer the fixture pins: a JSON body as it is, bytes by their SHA-256. */
export async function whatIsSeen(host: MemoryHost, settings: SettingsDocument): Promise<Record<string, unknown>> {
  const seen: Record<string, unknown> = {
    "settings: problems": settingsErrors(settings),
    "settings: platforms left out": [...leftOutPlatforms(settings)],
    "settings: extra versions": [...listedKinds(settings)],
    "settings: 1G1R": oneGameOneRomSettings(settings),
    "settings: sources": enabledSources(settings),
    "settings: indexers skipped": indexerSkip(settings),
    "settings: download wait": downloadWaitSeconds(settings),
    "settings: archive.org account": archiveUsername(settings),
    "settings: collections": aiCollectionSettings(settings),
    "settings: model calls a day": aiCallsPerDay(settings),
    "settings: RetroAchievements": [raPlayer(settings, ALICE), raPlayer(settings, BOB)],
    "build started": await buildStarted(host.kv),
    "setup progress": await readProgress(host.kv),
  };
  const read = async (viewer: string, path: string, keep?: readonly string[]): Promise<unknown> => {
    const response = await ask(viewer, "GET", path);
    const name = `${viewer === ALICE ? "alice" : "bob"}: ${path}`;
    if (response.status !== 200) seen[name] = { status: response.status };
    else if (response.blob !== undefined && response.blob !== null) seen[name] = { sha256: sha256(new Uint8Array(await host.cache.open(response.blob.ref))) };
    else {
      const body: unknown = typeof response.body === "string" ? JSON.parse(response.body) : response.body;
      seen[name] = keep === undefined ? body : Object.fromEntries(keep.map((key) => [key, (body as Record<string, unknown>)[key]]));
      return body;
    }
    return null;
  };
  for (const viewer of [ALICE, BOB]) {
    for (const [list, content] of [["/api/saves", "/content"], ["/api/states", "/content"]] as const) {
      for (const row of ((await read(viewer, list)) ?? []) as Array<{ id: number }>) await read(viewer, `${list}/${row.id}${content}`);
    }
    for (const path of ["/api/devices", "/api/play-sessions", "/api/collections"]) await read(viewer, path);
    const game = (await read(viewer, `/api/roms/${GAME.id}`, ["rom_user", "user_screenshots", "all_user_screenshots"])) as { user_screenshots: Array<{ id: number }> };
    for (const shot of game.user_screenshots) await read(viewer, `/api/screenshots/${shot.id}/content`);
  }
  // Through JSON, as the file holds it: an absent field and an undefined one are the same.
  return JSON.parse(JSON.stringify(seen)) as Record<string, unknown>;
}

/** What `was` said that `now` does not. A field or a question added since is not a loss. */
export function lost(was: unknown, now: unknown, at = ""): string[] {
  if (Array.isArray(was)) {
    if (!Array.isArray(now) || now.length !== was.length) return [`${at}: was ${was.length} entries, now ${Array.isArray(now) ? now.length : JSON.stringify(now)}`];
    return was.flatMap((entry, i) => lost(entry, now[i], `${at}[${i}]`));
  }
  if (typeof was === "object" && was !== null) {
    if (typeof now !== "object" || now === null || Array.isArray(now)) return [`${at}: was an object, now ${JSON.stringify(now)}`];
    return Object.entries(was).flatMap(([key, value]) => lost(value, (now as Record<string, unknown>)[key], at === "" ? key : `${at} > ${key}`));
  }
  return was === now ? [] : [`${at}: was ${JSON.stringify(was)}, now ${JSON.stringify(now)}`];
}

/** One multipart file part, as a client sends it. */
export function filePart(part: string, fileName: string, bytes: Uint8Array, type: string): { bodyBase64: string; headers: Record<string, string> } {
  const boundary = "upgrade-fixture-boundary";
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="${part}"; filename="${fileName}"\r\nContent-Type: ${type}\r\n\r\n`;
  const body = new Uint8Array(Buffer.concat([Buffer.from(head), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]));
  return { bodyBase64: base64Encode(body), headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` } };
}
