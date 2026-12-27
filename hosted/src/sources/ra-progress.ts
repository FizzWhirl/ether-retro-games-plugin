// A person's own RetroAchievements progress, as RomM's `ra_progression` on `GET /api/users/me`, which
// Argosy reads for the achievements earned in each game (`RomMAchievementService.kt`).
//
// Argosy asks `POST /api/users/{id}/ra/refresh` once each time it comes back to the front, then reads
// the user again. RomM asks RetroAchievements about every game played, one request a game; here a
// refresh asks two things instead, so it fits in the request:
//
// - **the games** (`API_GetUserCompletionProgress`, 500 a page): what is possible and earned in each;
// - **the unlocks since the last refresh** (`API_GetAchievementsEarnedBetween`), oldest first and at
//   most 500 an answer (RAWeb's `getAchievementsEarnedBetween`), so a long history is read forward from
//   its start, and what one refresh has no time for the next one continues.
//
// An unlock reset on the site stays until everything is read again, after {@link REREAD_AFTER_MS}.
//
// **Whose progress** is the owner's to say (`ra-players.ts`): RetroAchievements answers for any player by name
// with the owner's one key. One username serves a server one person uses; a table names each person's, so a
// household does not see one person's achievements as their own.
//
// Kept per person in the library cache (`opened-cache.ts`): it can always be asked for again.

import type { Host } from "../host.ts";
import { encodeComponent } from "../qs.ts";
import { OpenedCache } from "./opened-cache.ts";
import { askRa, COMPLETION_URL } from "./retroachievements.ts";

export const EARNED_BETWEEN_URL = "https://retroachievements.org/API/API_GetAchievementsEarnedBetween.php";

/** The most games, and unlocks, RetroAchievements answers at once. */
export const PAGE = 500;
/** How long one refresh asks for: Argosy waits on it. */
const REFRESH_MS = 10_000;
/** When a history is read again from its start. */
export const REREAD_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
interface Game {
  possible: number;
  awarded: number;
  hardcore: number;
  latest: string | null;
  award: string | null;
}

/** An unlock: its game, its badge (RomM's id for it), when, and whether in hardcore. */
type Unlock = [game: number, badge: string, date: string, hardcore: 0 | 1];

interface Progress {
  player: string;
  /** When the history was first read from its start. */
  startedAt: number;
  /** The last unlock read, in seconds: the next refresh asks from here. */
  through: number;
  games: Record<string, Game>;
  /** By achievement id. */
  unlocks: Record<string, Unlock>;
}

const cache = new OpenedCache<Progress>("ra-player:v1", "ra-player", (value): value is Progress => {
  const kept = value as Progress | null;
  return kept !== null && typeof kept === "object" && typeof kept.player === "string" && typeof kept.through === "number" && typeof kept.unlocks === "object" && typeof kept.games === "object";
});

/** RomM's `ra_progression` for a person, from what the last refresh kept; null before the first. */
export async function raProgression(host: Host, userId: number, player: string): Promise<Record<string, unknown> | null> {
  const kept = await cache.read(host, userId);
  if (kept === undefined || kept.player !== player) return null;
  const earned = new Map<string, Array<Record<string, string>>>();
  for (const [game, badge, date, hardcore] of Object.values(kept.unlocks)) {
    const list = earned.get(String(game)) ?? [];
    list.push({ id: badge, date, ...(hardcore === 1 ? { date_hardcore: date } : {}) });
    earned.set(String(game), list);
  }
  const results = Object.entries(kept.games).map(([id, game]) => ({
    rom_ra_id: Number(id),
    max_possible: game.possible,
    num_awarded: game.awarded,
    num_awarded_hardcore: game.hardcore,
    most_recent_awarded_date: game.latest,
    highest_award_kind: game.award,
    earned_achievements: earned.get(id) ?? [],
  }));
  return { total: results.length, results };
}

/** Bring a person's progress up to date, as far as {@link REFRESH_MS} allows. False when nothing could be read. */
export async function refreshRaProgress(host: Host, userId: number, player: string): Promise<boolean> {
  const started = Date.now();
  const kept = await cache.read(host, userId);
  const usable = kept !== undefined && kept.player === player && started - kept.startedAt < REREAD_AFTER_MS;
  const progress: Progress = usable ? kept : { player, startedAt: started, through: 0, games: {}, unlocks: {} };
  const inTime = (): boolean => Date.now() - started < REFRESH_MS;

  const games: Record<string, Game> = {};
  for (let offset = 0; ; offset += PAGE) {
    const answer = await askRa(host, `${COMPLETION_URL}?u=${encodeComponent(player)}&c=${PAGE}&o=${offset}`);
    if (answer.kind !== "ok") return false;
    const page = answer.body as { Total?: unknown; Results?: unknown } | null;
    const rows = Array.isArray(page?.Results) ? (page.Results as Array<Record<string, unknown> | null>) : [];
    for (const row of rows) {
      const id = Number(row?.GameID);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      games[String(id)] = {
        possible: count(row?.MaxPossible),
        awarded: count(row?.NumAwarded),
        hardcore: count(row?.NumAwardedHardcore),
        latest: textOrNull(row?.MostRecentAwardedDate),
        award: textOrNull(row?.HighestAwardKind),
      };
    }
    if (rows.length === 0 || offset + rows.length >= count(page?.Total) || !inTime()) break;
  }
  // A list cut short adds to what is known rather than replacing it.
  progress.games = { ...progress.games, ...games };

  while (inTime()) {
    const until = Math.floor(Date.now() / 1000) + 60;
    const answer = await askRa(host, `${EARNED_BETWEEN_URL}?u=${encodeComponent(player)}&f=${progress.through}&t=${until}`);
    if (answer.kind !== "ok") break;
    const rows = Array.isArray(answer.body) ? (answer.body as Array<Record<string, unknown> | null>) : [];
    const from = progress.through;
    for (const row of rows) {
      const id = Number(row?.AchievementID);
      const game = Number(row?.GameID);
      const date = textOrNull(row?.Date);
      const badge = textOrNull(row?.BadgeName);
      const at = date === null ? Number.NaN : Date.parse(`${date.replace(" ", "T")}Z`) / 1000;
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(game) || date === null || badge === null || !Number.isFinite(at)) continue;
      progress.unlocks[String(id)] = [game, badge, date, Number(row?.HardcoreMode) === 1 ? 1 : 0];
      progress.through = Math.max(progress.through, at);
    }
    if (rows.length < PAGE) break;
    // A whole answer from one second would be asked for again for ever.
    if (progress.through === from) progress.through += 1;
  }
  await cache.write(host, userId, progress);
  return true;
}

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
