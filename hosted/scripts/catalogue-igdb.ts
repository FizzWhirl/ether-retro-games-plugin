// IGDB's game fields, fetched by the catalogue build with the project's keys (spec #11, ADR-0081):
// each game's modes, franchises, themes, age ratings, other names, slug, screenshots, artwork and times
// to beat, by the IGDB id Hasheous matched. An install never calls IGDB for these; they ship in the platform's metadata file.
//
// **The keys are the repository's Actions secrets** `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET`, handed
// to the build step only. Without both the stage is skipped and the build still succeeds (a fork's pull
// request, a local build): the fields answer empty, as RomM answers an unmatched game. The secret goes
// only in the form body of Twitch's client-credentials grant, never a URL or a log line.
//
// **Within IGDB's limits** (<https://api-docs.igdb.com/>, read 2026-12-12): {@link REQUESTS_PER_SECOND}
// requests a second, one at a time here, each asking for up to {@link GAMES_PER_REQUEST} games.
import { GAMES_URL, REQUESTS_PER_SECOND, TOKEN_URL } from "../src/sources/igdb.ts";
import { IGDB_ARTWORKS, IGDB_SCREENSHOTS, type IgdbGame, type IgdbTimeToBeat } from "../src/sources/catalogue-metadata.ts";

/** IGDB's times to beat, a separate endpoint of the same API, asked by game id. */
export const TIME_TO_BEAT_URL = GAMES_URL.replace(/games$/, "game_time_to_beats");

/** The most results IGDB answers one request with. */
export const GAMES_PER_REQUEST = 500;
/**
 * How often a request is tried again after the rate limit, a server error or a dropped connection.
 * The first full build lost two platforms' fields to one dropped request each (run 48903639119).
 */
const RETRIES = 4;
/** How long one request may take before it is given up and tried again (undici's own limit is 300 s). */
const REQUEST_TIMEOUT_MS = 30_000;
/** The wait before the first retry, doubled for each one after. */
const RETRY_BACKOFF_MS = 1_000;
/** Renew a token this long before Twitch says it expires, so no request carries one that expires on the way. */
const TOKEN_MARGIN_MS = 60_000;

/** The project's Twitch app keys. */
export interface IgdbKeys {
  clientId: string;
  clientSecret: string;
}

/** The keys from the build's environment, or null unless both are set. */
export function igdbKeys(env: Record<string, string | undefined>): IgdbKeys | null {
  const clientId = env.IGDB_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.IGDB_CLIENT_SECRET?.trim() ?? "";
  return clientId === "" || clientSecret === "" ? null : { clientId, clientSecret };
}

/** What IGDB has for one game: its record, and its franchises (the main one first). */
export interface IgdbDescribed {
  game: IgdbGame;
  franchises: string[];
}

const FIELDS = [
  "slug",
  "game_modes.name",
  "franchise.name",
  "franchises.name",
  "themes.name",
  "age_ratings.rating_category.rating",
  "alternative_names.name",
  // Everything else IGDB knows that an item or the RomM API can carry (owner, 2026-12-14: connect
  // every source): a fallback where LaunchBox and OpenVGDB have nothing.
  "first_release_date",
  "genres.name",
  "summary",
  "total_rating",
  "involved_companies.company.name",
  "involved_companies.developer",
  "involved_companies.publisher",
  "player_perspectives.name",
  "collections.name",
  "videos.video_id",
  "screenshots.image_id",
  "artworks.image_id",
].join(",");

const TIME_FIELDS = "game_id,hastily,normally,completely";

/** The distinct image ids of expanded image records, in IGDB's order, at most `limit`. */
function imagesOf(list: unknown, limit: number): string[] {
  const out: string[] = [];
  for (const item of (Array.isArray(list) ? list : []) as Array<{ image_id?: unknown } | null>) {
    const id = item?.image_id;
    if (typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id) && !out.includes(id)) out.push(id);
    if (out.length === limit) break;
  }
  return out;
}

/** One record of IGDB's `game_time_to_beats`, its positive times kept, or null when it has none. */
export function timeToBeatOf(raw: Record<string, unknown>): IgdbTimeToBeat | null {
  const out: IgdbTimeToBeat = {};
  for (const key of ["hastily", "normally", "completely"] as const) {
    const seconds = raw[key];
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) out[key] = Math.round(seconds);
  }
  return Object.keys(out).length > 0 ? out : null;
}

type Named = { name?: unknown } | null | undefined;

/** The distinct non-empty names of expanded records, in IGDB's order. */
function namesOf(...lists: unknown[]): string[] {
  const out: string[] = [];
  for (const list of lists) {
    for (const item of (Array.isArray(list) ? list : [list]) as Named[]) {
      const name = typeof item?.name === "string" ? item.name.trim() : "";
      if (name !== "" && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** One game of IGDB's answer, as the metadata file keeps it. */
export function describedOf(raw: Record<string, unknown>): IgdbDescribed {
  const game: IgdbGame = {};
  if (typeof raw.slug === "string" && raw.slug !== "") game.slug = raw.slug;
  const modes = namesOf(raw.game_modes);
  if (modes.length > 0) game.gameModes = modes;
  const themes = namesOf(raw.themes);
  if (themes.length > 0) game.themes = themes;
  const ratings: string[] = [];
  for (const rating of (Array.isArray(raw.age_ratings) ? raw.age_ratings : []) as Array<{ rating_category?: { rating?: unknown } }>) {
    const text = rating?.rating_category?.rating;
    if (typeof text === "string" && text !== "" && !ratings.includes(text)) ratings.push(text);
  }
  if (ratings.length > 0) game.ageRatings = ratings;
  const names = namesOf(raw.alternative_names);
  if (names.length > 0) game.alternativeNames = names;
  if (typeof raw.first_release_date === "number" && raw.first_release_date > 0) game.releaseDate = raw.first_release_date;
  const genres = namesOf(raw.genres);
  if (genres.length > 0) game.genres = genres;
  if (typeof raw.summary === "string" && raw.summary.trim() !== "") game.summary = raw.summary.trim();
  if (typeof raw.total_rating === "number" && raw.total_rating > 0) game.rating = Math.round(raw.total_rating * 10) / 10;
  const companies = (Array.isArray(raw.involved_companies) ? raw.involved_companies : []) as Array<{ company?: Named; developer?: unknown; publisher?: unknown }>;
  const developers = namesOf(companies.filter((entry) => entry?.developer === true).map((entry) => entry.company));
  if (developers.length > 0) game.developers = developers;
  const publishers = namesOf(companies.filter((entry) => entry?.publisher === true).map((entry) => entry.company));
  if (publishers.length > 0) game.publishers = publishers;
  const perspectives = namesOf(raw.player_perspectives);
  if (perspectives.length > 0) game.perspectives = perspectives;
  const collections = namesOf(raw.collections);
  if (collections.length > 0) game.collections = collections;
  const video = (Array.isArray(raw.videos) ? raw.videos : []).map((entry: { video_id?: unknown }) => entry?.video_id).find((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id));
  if (video !== undefined) game.video = video;
  const screenshots = imagesOf(raw.screenshots, IGDB_SCREENSHOTS);
  if (screenshots.length > 0) game.screenshots = screenshots;
  const artworks = imagesOf(raw.artworks, IGDB_ARTWORKS);
  if (artworks.length > 0) game.artworks = artworks;
  return { game, franchises: namesOf(raw.franchise, raw.franchises) };
}

/** IGDB's games endpoint for the build: a token, kept until it expires, and requests taken in turn. */
export class IgdbGames {
  private token: { value: string; expires: number } | null = null;
  /** When the next request to IGDB may start. */
  private next = 0;

  private readonly keys: IgdbKeys;
  private readonly fetchFn: typeof fetch;

  constructor(keys: IgdbKeys, fetchFn: typeof fetch = fetch) {
    this.keys = keys;
    this.fetchFn = fetchFn;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** What IGDB has for these game ids, by id; a game IGDB does not answer is left out. Throws when IGDB or Twitch refuses. */
  async describe(ids: readonly number[]): Promise<Map<number, IgdbDescribed>> {
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    const out = new Map<number, IgdbDescribed>();
    for (let at = 0; at < sorted.length; at += GAMES_PER_REQUEST) {
      const batch = sorted.slice(at, at + GAMES_PER_REQUEST);
      const answer = await this.ask(GAMES_URL, `fields ${FIELDS}; where id = (${batch.join(",")}); limit ${GAMES_PER_REQUEST};`);
      for (const raw of answer) {
        if (typeof raw?.id === "number") out.set(raw.id, describedOf(raw));
      }
      // The times are a nicety: a refusal leaves them out and keeps the games' other fields.
      let times: Array<Record<string, unknown>>;
      try {
        times = await this.ask(TIME_TO_BEAT_URL, `fields ${TIME_FIELDS}; where game_id = (${batch.join(",")}); limit ${GAMES_PER_REQUEST};`);
      } catch (caught) {
        console.log(`IGDB: times to beat skipped for ${batch.length} games (${caught instanceof Error ? caught.message : String(caught)})`);
        continue;
      }
      for (const raw of times) {
        const described = typeof raw?.game_id === "number" ? out.get(raw.game_id) : undefined;
        const time = described === undefined ? null : timeToBeatOf(raw);
        if (described !== undefined && time !== null) described.game.timeToBeat = time;
      }
    }
    return out;
  }

  private async ask(url: string, query: string): Promise<Array<Record<string, unknown>>> {
    const token = await this.accessToken();
    for (let attempt = 0; ; attempt += 1) {
      const wait = this.next - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.next = Math.max(Date.now(), this.next) + 1_000 / REQUESTS_PER_SECOND;
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method: "POST",
          headers: { "Client-ID": this.keys.clientId, Authorization: `Bearer ${token}`, Accept: "application/json" },
          body: query,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (caught) {
        if (attempt < RETRIES) {
          await this.sleep(RETRY_BACKOFF_MS * 2 ** attempt);
          continue;
        }
        throw caught;
      }
      if ((response.status === 429 || response.status >= 500) && attempt < RETRIES) {
        await this.sleep(RETRY_BACKOFF_MS * 2 ** attempt);
        continue;
      }
      if (!response.ok) throw new Error(`IGDB answered HTTP ${response.status}`);
      const body = (await response.json()) as unknown;
      if (!Array.isArray(body)) throw new Error("IGDB answered something other than a list");
      return body as Array<Record<string, unknown>>;
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token !== null && Date.now() < this.token.expires) return this.token.value;
    const response = await this.fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.keys.clientId, client_secret: this.keys.clientSecret, grant_type: "client_credentials" }).toString(),
    });
    if (!response.ok) throw new Error(`Twitch refused the token grant (HTTP ${response.status})`);
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string" || body.access_token === "") throw new Error("Twitch answered no access token");
    const lifetime = typeof body.expires_in === "number" ? body.expires_in * 1000 : 3_600_000;
    this.token = { value: body.access_token, expires: Date.now() + lifetime - TOKEN_MARGIN_MS };
    return this.token.value;
  }
}
