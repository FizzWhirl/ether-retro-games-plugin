// How many achievements each game has at RetroAchievements, fetched by the catalogue build: one
// `API_GetGameList` request per console, games with achievements only (`f=1`), matched to the
// catalogue's games by the RetroAchievements id Hasheous matched by checksum. The count reaches an
// item as its `achievements` field, so Ether can filter and sort on it; the list itself is the card's,
// fetched when a game is opened (`src/sources/retroachievements.ts`).
//
// **The key is a RetroAchievements web API key**, `RA_API_KEY` in the build's environment (an Actions
// secret, or `~/.ether-test/keys/retroachievements.env` for `build-catalogue-local.sh`). Without it the
// stage is skipped and the build still succeeds. RetroAchievements takes the key only as the `y` query
// parameter (api-docs.retroachievements.org, read 2026-12-14), so no URL here is ever logged.
//
// One request a second, each console's answer kept for the rest of the build: the docs ask callers to
// cache this endpoint, whose answers are large.

/** RetroAchievements' list of a console's games. */
export const GAME_LIST_URL = "https://retroachievements.org/API/API_GetGameList.php";

const RETRIES = 4;
const REQUEST_TIMEOUT_MS = 60_000;
const RETRY_BACKOFF_MS = 1_000;
const INTERVAL_MS = 1_000;

/** What the build keeps of a game with achievements. */
export interface RaCounts {
  achievements: number;
}

/** The key from the build's environment, or null when it is not set. */
export function raKey(env: Record<string, string | undefined>): string | null {
  const key = env.RA_API_KEY?.trim() ?? "";
  return key === "" ? null : key;
}

/** A console's games with achievements, by RetroAchievements game id. */
export function countsOf(body: unknown): Map<number, RaCounts> {
  const out = new Map<number, RaCounts>();
  for (const game of (Array.isArray(body) ? body : []) as Array<Record<string, unknown> | null>) {
    const id = Number(game?.ID);
    const achievements = Number(game?.NumAchievements);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(achievements) || achievements <= 0) continue;
    out.set(id, { achievements });
  }
  return out;
}

export class RaGameLists {
  private readonly key: string;
  private readonly fetchFn: typeof fetch;
  private readonly lists = new Map<number, Promise<Map<number, RaCounts>>>();
  private next = 0;

  constructor(key: string, fetchFn: typeof fetch = fetch) {
    this.key = key;
    this.fetchFn = fetchFn;
  }

  /** The console's games with achievements; asked once a build. Throws when RetroAchievements refuses. */
  counts(consoleId: number): Promise<Map<number, RaCounts>> {
    let list = this.lists.get(consoleId);
    if (list === undefined) {
      list = this.ask(consoleId);
      this.lists.set(consoleId, list);
      // A failure is not kept: a later platform of the same console asks again.
      list.catch(() => this.lists.delete(consoleId));
    }
    return list;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async ask(consoleId: number): Promise<Map<number, RaCounts>> {
    const url = `${GAME_LIST_URL}?i=${consoleId}&f=1&y=${encodeURIComponent(this.key)}`;
    for (let attempt = 0; ; attempt += 1) {
      const wait = this.next - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.next = Math.max(Date.now(), this.next) + INTERVAL_MS;
      let response: Response;
      try {
        response = await this.fetchFn(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      } catch {
        // Never the caught error's text: undici's carries the URL, and with it the key.
        if (attempt < RETRIES) {
          await this.sleep(RETRY_BACKOFF_MS * 2 ** attempt);
          continue;
        }
        throw new Error("RetroAchievements did not answer");
      }
      if ((response.status === 429 || response.status >= 500) && attempt < RETRIES) {
        await this.sleep(RETRY_BACKOFF_MS * 2 ** attempt);
        continue;
      }
      if (!response.ok) throw new Error(`RetroAchievements answered HTTP ${response.status}`);
      return countsOf(await response.json());
    }
  }
}
