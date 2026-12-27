// RetroAchievements' achievement list for a game a client opens, with the owner's own web API key
// from the RetroAchievements card on Settings › Integrations (ADR-0081 amendment, 2026-12-14).
//
// **Only with a key, only on the card's switch, only for an opened game.** Argosy shows a RomM game's
// achievements only from the detail's `merged_ra_metadata.achievements`, which it asks for when the
// game's page opens (`AchievementDelegate.kt`), so the list is fetched then and not built into the
// catalogue: RetroAchievements has no bulk listing, and the lists would multiply the catalogue's size.
// The game's RetroAchievements id is the one Hasheous matched by checksum and the build shipped
// (`catalogue-metadata.ts`); a game without one is never looked up.
//
// **The key stays Ether's, but travels in the URL.** RetroAchievements documents its web API key only as
// the `y` query parameter (api-docs.retroachievements.org, "Getting Started", read 2026-12-14). It is
// read with `secret.get` for each request, never stored, logged or put in an answer, and no error text
// here carries the URL. Ether's own log does not record a plugin's fetch URLs (seen on the test
// instance, v0.4.1-beta.4, 2026-12-14).
//
// **Cached per game** (`opened-cache.ts`, `ra:v1`), an empty answer included, and asked again after
// {@link FRESH_FOR_MS}: sets are revised. A stale answer is served when asking again fails; a failure
// with nothing cached answers no achievements, and the next open asks again.
//
// **Gently, across the install** (`request-gate.ts`, `ra-gate:v1`): RetroAchievements documents no rate
// limit, so a turn every {@link TURN_INTERVAL_MS}, never waited for longer than {@link MAX_TURN_WAIT_MS}.
//
// The card's badge (`integration-status.ts`): `error` when RetroAchievements refuses the key, `ok` with
// the time of the last answer otherwise.

import { spinWait, type Host, type HostFetchResponse } from "../host.ts";
import { encodeComponent } from "../qs.ts";
import { readSettings } from "../settings.ts";
import { base64Decode, utf8Decode } from "./bytes.ts";
import { RA_INTEGRATION, writeStatus } from "./integration-status.ts";
import { OpenedCache } from "./opened-cache.ts";
import { playersNamed } from "./ra-players.ts";
import { RequestGate } from "./request-gate.ts";

/** The endpoint that lists a game's achievements (`i` the game, `y` the key). */
export const GAME_EXTENDED_URL = "https://retroachievements.org/API/API_GetGameExtended.php";
/** The endpoint that lists the games a player has played (`u` the player, `c` a page, `o` its offset). */
export const COMPLETION_URL = "https://retroachievements.org/API/API_GetUserCompletionProgress.php";
/** Where RetroAchievements serves badges: `<BadgeName>.png`, and `<BadgeName>_lock.png` greyed. */
const BADGE_BASE = "https://media.retroachievements.org/Badge";

/** The card's one field, an Ether secret of this name. */
export const RA_KEY = "raApiKey";

export const TURN_INTERVAL_MS = 500;
export const MAX_TURN_WAIT_MS = 1_000;
/** Each request's own timeout: a client's detail waits on it. */
const REQUEST_TIMEOUT_MS = 3_000;
/** How long a cached list is used before the game is asked again. */
export const FRESH_FOR_MS = 30 * 24 * 60 * 60 * 1000;
/** The game the card's test asks for: game 1, which every key may read. */
const TEST_GAME = 1;
/** What the requests name themselves; RetroAchievements refuses Go's default. */
export const USER_AGENT = "ether-retro-games-plugin";

/** One achievement, as the cache keeps it. */
export interface RaAchievement {
  id: number;
  title: string;
  description: string;
  points: number;
  /** The badge's name, a number as text, `00000` when it has none. */
  badge: string;
  order: number;
  /** RetroAchievements' kind (`progression`, `win_condition`, `missable`), when it has one. */
  type: string | null;
  awarded: number;
  awardedHardcore: number;
}

interface Cached {
  fetchedAt: number;
  achievements: RaAchievement[];
}

const gate = new RequestGate("ra-gate:v1", TURN_INTERVAL_MS, MAX_TURN_WAIT_MS);
const cache = new OpenedCache<Cached>(
  "ra:v1",
  "ra",
  (value): value is Cached => {
    const cached = value as Cached | null;
    return cached !== null && typeof cached === "object" && typeof cached.fetchedAt === "number" && Array.isArray(cached.achievements);
  },
);

/** The badge this instance last wrote, so an unchanged one is not written on every lookup. */
let badge: "ok" | "error" | null = null;

/** Forget the turns and the badge: a test's fresh install. */
export function clearRaState(): void {
  gate.reset();
  badge = null;
}

/**
 * A game's achievements, from the cache or from RetroAchievements; `undefined` without a key, or when
 * nothing is cached and RetroAchievements failed or no turn came in time. The caller asks only while
 * the card is on (`MetadataServices.retroachievements`).
 */
export async function raAchievements(host: Host, raGameId: number): Promise<RaAchievement[] | undefined> {
  if (!Number.isSafeInteger(raGameId) || raGameId <= 0) return undefined;
  const key = await keyOf(host);
  if (key === null) return undefined;
  const cached = await cache.read(host, raGameId);
  if (cached !== undefined && Date.now() - cached.fetchedAt < FRESH_FOR_MS) return cached.achievements;
  const answer = await gameExtended(host, key, raGameId);
  if (answer.kind !== "ok") return cached?.achievements;
  const achievements = achievementsOf(answer.body);
  await cache.write(host, raGameId, { fetchedAt: Date.now(), achievements }).catch(() => undefined);
  return achievements;
}

/**
 * The card's Test connection (`/ether/v1/setup/retroachievements-test`): does RetroAchievements answer
 * with the saved key? Ether passes on only the verdict; the guided setup shows the detail.
 */
export async function testRetroAchievements(host: Host): Promise<{ ok: boolean; detail: string }> {
  const key = await keyOf(host);
  if (key === null) return { ok: false, detail: "Enter the web API key from your RetroAchievements settings page." };
  const answer = await gameExtended(host, key, TEST_GAME);
  if (answer.kind === "ok") {
    const players = playersNamed(await readSettings(host));
    const unknown = await unknownPlayer(host, players);
    if (unknown !== null) return { ok: false, detail: `RetroAchievements answered with your key, but has no player named ${unknown}. Check the username.` };
    return { ok: true, detail: `RetroAchievements answered with your key. Opened games now list their achievements${players.length > 0 ? "" : ", but not which are earned: add a username for that"}.` };
  }
  if (answer.kind === "refused") return { ok: false, detail: "RetroAchievements refused this key. Copy the web API key from your settings page again." };
  return { ok: false, detail: "RetroAchievements did not answer. Try again in a minute." };
}

/** The first of the players named RetroAchievements does not know, or null. */
async function unknownPlayer(host: Host, players: readonly string[]): Promise<string | null> {
  for (const player of players) {
    const answer = await askRa(host, `${COMPLETION_URL}?u=${encodeComponent(player)}&c=1&o=0`);
    if (answer.kind === "ok" && typeof (answer.body as { Total?: unknown } | null)?.Total !== "number") return player;
  }
  return null;
}

/** A badge's URL, unlocked or greyed. */
export function badgeUrl(badgeName: string, locked: boolean): string {
  return `${BADGE_BASE}/${badgeName}${locked ? "_lock" : ""}.png`;
}

/** The owner's key, or null when none is saved. */
async function keyOf(host: Host): Promise<string | null> {
  if (host.secret === undefined) return null;
  try {
    const key = String((await host.secret.get(RA_KEY)) ?? "").trim();
    return key === "" ? null : key;
  } catch {
    // Ether throws for a secret never saved (`host.go` `SecretGet`).
    return null;
  }
}

export type Answer = { kind: "ok"; body: unknown } | { kind: "refused" } | { kind: "failed" };

async function gameExtended(host: Host, key: string, raGameId: number): Promise<Answer> {
  return await ask(host, key, `${GAME_EXTENDED_URL}?i=${raGameId}`);
}

/** One question to RetroAchievements with the owner's key, in its turn; `url` has its other parameters. */
export async function askRa(host: Host, url: string): Promise<Answer> {
  const key = await keyOf(host);
  return key === null ? { kind: "refused" } : await ask(host, key, url);
}

async function ask(host: Host, key: string, url: string): Promise<Answer> {
  const turn = await gate.claim(host.kv);
  if (turn === null) return { kind: "failed" };
  // The guest has no timers: waited out as `igdb.ts` waits its turn.
  spinWait(turn - Date.now());
  let response: HostFetchResponse;
  try {
    response = await host.http.fetch({
      method: "GET",
      url: `${url}&y=${encodeComponent(key)}`,
      // Ether sends Go's default User-Agent unless the plugin names one (`host.go` `HTTPFetch`), and
      // RetroAchievements answers that with 403: measured 2026-12-14, the same key 200 under any other.
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  } catch {
    return { kind: "failed" };
  }
  if (response.status === 401 || response.status === 403) return finish(host, { kind: "refused" });
  // A game or player RetroAchievements does not know: an empty list, kept like any other answer.
  if (response.status === 404) return finish(host, { kind: "ok", body: {} });
  if (response.status !== 200) return { kind: "failed" };
  try {
    return finish(host, { kind: "ok", body: JSON.parse(textOf(response)) });
  } catch {
    return { kind: "failed" };
  }
}

/** Write the badge an answer means, when it changed; a failure that is not the key's changes nothing. */
async function finish(host: Host, answer: Answer): Promise<Answer> {
  if (answer.kind === "failed") return answer;
  const health = answer.kind === "ok" ? "ok" : "error";
  if (badge !== health) {
    badge = health;
    await writeStatus(host.kv, RA_INTEGRATION, { health, lastSync: Date.now() });
  }
  return answer;
}

/** The game's official achievements, in RetroAchievements' display order. */
export function achievementsOf(body: unknown): RaAchievement[] {
  const listed = (body as { Achievements?: unknown } | null)?.Achievements;
  const entries = listed !== null && typeof listed === "object" ? Object.values(listed as Record<string, unknown>) : [];
  const out: RaAchievement[] = [];
  for (const entry of entries as Array<Record<string, unknown> | null>) {
    const id = Number(entry?.ID);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const text = (value: unknown): string => (typeof value === "string" ? value : "");
    const number = (value: unknown): number => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const badgeName = text(entry?.BadgeName);
    out.push({
      id,
      title: text(entry?.Title),
      description: text(entry?.Description),
      points: number(entry?.Points),
      badge: /^[0-9A-Za-z_-]+$/.test(badgeName) ? badgeName : "00000",
      order: number(entry?.DisplayOrder),
      type: typeof entry?.type === "string" && entry.type !== "" ? entry.type : null,
      awarded: number(entry?.NumAwarded),
      awardedHardcore: number(entry?.NumAwardedHardcore),
    });
  }
  return out.sort((a, b) => a.order - b.order || a.id - b.id);
}

function textOf(response: HostFetchResponse): string {
  return response.bodyBase64 ? utf8Decode(base64Decode(response.bodyBase64)) : response.body;
}
