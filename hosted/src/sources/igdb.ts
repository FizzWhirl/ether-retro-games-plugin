// IGDB's screenshots, artwork and trailer for a game a client opens (ADR-0081), with the owner's own
// Twitch keys from the IGDB card on Settings › Integrations.
//
// **Only with keys, only on the card's switch, only for an opened game.** Without a client id and a
// saved secret, or with the card off, nothing here makes a request. The game's IGDB id is the one
// Hasheous matched by checksum and the catalogue build shipped (`catalogue-metadata.ts`); a game
// without one is never looked up by name.
//
// **The secret stays Ether's.** It is read with `secret.get` for the one request that needs it,
// Twitch's token grant, and goes in that request's form body (never a URL, which logs can keep). It is
// never stored, logged or put in an answer. The access token Twitch answers is kept in this instance's
// memory only, as `archive-account.ts` keeps the archive.org session.
//
// **Cached per game, every game opened** (`opened-cache.ts`, `igdb:v2`): a game opened again makes no
// call. A failure is not kept: the detail is answered without IGDB and the next open asks again.
//
// **Within IGDB's {@link REQUESTS_PER_SECOND} requests a second, across the install** (`request-gate.ts`,
// `igdb-gate:v1`): a turn {@link TURN_INTERVAL_MS} after the last, never waited for longer than
// {@link MAX_TURN_WAIT_MS}. IGDB allows 8 open requests, so two instances sharing a turn are answered.
//
// The card's badge (`integration-status.ts`): `error` when Twitch or IGDB refuses the keys, `ok` with
// the time of the last answer otherwise.

import { spinWait, type Host, type HostFetchResponse } from "../host.ts";
import { encodeComponent } from "../qs.ts";
import { readSettings } from "../settings.ts";
import { base64Decode, utf8Decode } from "./bytes.ts";
import { OpenedCache } from "./opened-cache.ts";
import { RequestGate } from "./request-gate.ts";
import { IGDB_INTEGRATION, writeStatus } from "./integration-status.ts";

/** Twitch's client-credentials grant: `client_id`, `client_secret` and `grant_type` in a form body. */
export const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
/** IGDB's games endpoint, queried by POST with an Apicalypse body. */
export const GAMES_URL = "https://api.igdb.com/v4/games";
const IMAGE_BASE = "https://images.igdb.com/igdb/image/upload";

/** The card's fields: the client id is a plain setting, the secret an Ether secret of this name. */
export const CLIENT_ID_KEY = "igdbClientId";
export const CLIENT_SECRET_KEY = "igdbClientSecret";

/** IGDB's rate limit. */
export const REQUESTS_PER_SECOND = 4;
/** A turn this often keeps to {@link REQUESTS_PER_SECOND}. */
export const TURN_INTERVAL_MS = 1_000 / REQUESTS_PER_SECOND;
/** The longest a detail waits for its turn before answering without IGDB. */
export const MAX_TURN_WAIT_MS = 1_000;
/** Each request's own timeout: a client's detail waits on it. */
const REQUEST_TIMEOUT_MS = 2_000;
/** Renew a token this long before Twitch says it expires. */
const TOKEN_MARGIN_MS = 60_000;

const gate = new RequestGate("igdb-gate:v1", TURN_INTERVAL_MS, MAX_TURN_WAIT_MS);
const cache = new OpenedCache<IgdbExtras>(
  "igdb:v2",
  "igdb",
  (value): value is IgdbExtras => {
    const extras = value as IgdbExtras | null;
    return extras !== null && typeof extras === "object" && Array.isArray(extras.screenshots) && Array.isArray(extras.artworks) && Array.isArray(extras.videos);
  },
);

/** What IGDB holds for one game: image ids and YouTube ids, in IGDB's order. */
export interface IgdbExtras {
  screenshots: string[];
  artworks: string[];
  videos: string[];
}

/** An IGDB image at one of its sizes (`t_720p`, `t_1080p`, …). */
export function imageUrl(size: string, imageId: string): string {
  return `${IMAGE_BASE}/t_${size}/${imageId}.jpg`;
}

interface Keys {
  clientId: string;
  secret: string;
}

/** This instance's Twitch token, by the client id it was granted to. */
let token: { clientId: string; value: string; expiresAt: number } | null = null;
/**
 * When this instance's last {@link REQUESTS_PER_SECOND} requests to IGDB left. A turn is claimed when it is decided and the
 * request leaves a little later, so the window is checked again against the real send times.
 */
let sent: number[] = [];
/** The badge this instance last wrote, so an unchanged one is not written on every lookup. */
let badge: "ok" | "error" | null = null;

/** Forget the token, the turns and the badge: a test's fresh install. */
export function clearIgdbState(): void {
  token = null;
  gate.reset();
  sent = [];
  badge = null;
}

/**
 * IGDB's extras for a game, from the cache or from IGDB; `undefined` without keys, when IGDB failed,
 * or when no turn came in time. The caller asks only while the card is on (`MetadataServices.igdb`).
 */
export async function igdbExtras(host: Host, igdbId: number): Promise<IgdbExtras | undefined> {
  if (!Number.isSafeInteger(igdbId) || igdbId <= 0) return undefined;
  const keys = await keysOf(host);
  if (keys === null) return undefined;
  const cached = await cache.read(host, igdbId);
  if (cached !== undefined) return cached;
  const answer = await query(host, keys, `fields screenshots.image_id, artworks.image_id, videos.video_id; where id = ${igdbId};`);
  if (answer.kind !== "ok") return undefined;
  const extras = extrasOf(answer.rows, igdbId);
  await cache.write(host, igdbId, extras).catch(() => undefined);
  return extras;
}

/**
 * The card's Test connection (`/ether/v1/setup/igdb-test`): do the saved keys get a token, and does
 * IGDB answer with it? The card passes on only the verdict (`content_integrations.go`); the guided
 * setup's IGDB step calls the same route and shows the detail (`SetupTestResult`).
 */
export async function testIgdb(host: Host): Promise<{ ok: boolean; detail: string }> {
  const keys = await keysOf(host);
  if (keys === null) return { ok: false, detail: "Enter both the Client ID and the Client Secret from your Twitch application's page." };
  const answer = await query(host, keys, "fields id; limit 1;");
  if (answer.kind === "ok") return { ok: true, detail: "IGDB answered with your keys. Opened games now get its screenshots, artwork and trailers." };
  if (answer.kind === "refused") return { ok: false, detail: "Twitch or IGDB refused these keys. Check the Client ID and the Client Secret." };
  return { ok: false, detail: "Twitch or IGDB did not answer. Try again in a minute." };
}

/** The owner's keys, or null when either is missing. */
async function keysOf(host: Host): Promise<Keys | null> {
  const document = await readSettings(host);
  const clientId = typeof document[CLIENT_ID_KEY] === "string" ? document[CLIENT_ID_KEY].trim() : "";
  if (clientId === "" || host.secret === undefined) return null;
  let secret: string;
  try {
    secret = String((await host.secret.get(CLIENT_SECRET_KEY)) ?? "").trim();
  } catch {
    // Ether throws for a secret never saved (`host.go` `SecretGet`).
    return null;
  }
  return secret === "" ? null : { clientId, secret };
}

type Answer = { kind: "ok"; rows: unknown } | { kind: "refused" } | { kind: "failed" };

/** One query to IGDB with a valid token, once more with a fresh token if IGDB refuses the old one. */
async function query(host: Host, keys: Keys, body: string): Promise<Answer> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const bearer = await tokenFor(host, keys);
    if (bearer.kind === "failed") return { kind: "failed" };
    if (bearer.kind === "refused") return finish(host, { kind: "refused" });
    const turn = await gate.claim(host.kv);
    if (turn === null) return { kind: "failed" };
    // Waited out and sent with nothing awaited between, so the request leaves at its turn, and never
    // one more than IGDB allows inside a second of this instance's own sends.
    const window = sent.length < REQUESTS_PER_SECOND ? 0 : sent[sent.length - REQUESTS_PER_SECOND]! + 1_001;
    spinWait(Math.max(turn, window) - Date.now());
    sent = [...sent.slice(1 - REQUESTS_PER_SECOND), Date.now()];
    let response: HostFetchResponse;
    try {
      response = await host.http.fetch({
        method: "POST",
        url: GAMES_URL,
        headers: { "Client-ID": keys.clientId, Authorization: `Bearer ${bearer.value}`, Accept: "application/json", "Content-Type": "text/plain" },
        body,
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
    } catch {
      return { kind: "failed" };
    }
    if (response.status === 401 || response.status === 403) {
      // An expired or revoked token: ask Twitch again once. A second refusal is the keys'.
      token = null;
      if (attempt === 0) continue;
      return finish(host, { kind: "refused" });
    }
    if (response.status !== 200) return { kind: "failed" };
    try {
      return finish(host, { kind: "ok", rows: JSON.parse(textOf(response)) });
    } catch {
      return { kind: "failed" };
    }
  }
  return { kind: "failed" };
}

/** Write the badge an answer means, when it changed; a failure that is not the keys' changes nothing. */
async function finish(host: Host, answer: Answer): Promise<Answer> {
  if (answer.kind === "failed") return answer;
  const health = answer.kind === "ok" ? "ok" : "error";
  if (badge !== health) {
    badge = health;
    await writeStatus(host.kv, IGDB_INTEGRATION, { health, lastSync: Date.now() });
  }
  return answer;
}

type Bearer = { kind: "ok"; value: string } | { kind: "refused" } | { kind: "failed" };

/** A Twitch app token for these keys: this instance's, or a new grant. */
async function tokenFor(host: Host, keys: Keys): Promise<Bearer> {
  const now = Date.now();
  if (token !== null && token.clientId === keys.clientId && token.expiresAt > now) return { kind: "ok", value: token.value };
  token = null;
  let response: HostFetchResponse;
  try {
    response = await host.http.fetch({
      method: "POST",
      url: TOKEN_URL,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: `client_id=${encodeComponent(keys.clientId)}&client_secret=${encodeComponent(keys.secret)}&grant_type=client_credentials`,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  } catch {
    return { kind: "failed" };
  }
  // Twitch answers a wrong client id 400 and a wrong secret 403.
  if (response.status === 400 || response.status === 401 || response.status === 403) return { kind: "refused" };
  if (response.status !== 200) return { kind: "failed" };
  try {
    const parsed = JSON.parse(textOf(response)) as { access_token?: unknown; expires_in?: unknown };
    if (typeof parsed.access_token !== "string" || parsed.access_token === "") return { kind: "failed" };
    const lifetime = typeof parsed.expires_in === "number" && parsed.expires_in > 0 ? parsed.expires_in * 1000 : 0;
    token = { clientId: keys.clientId, value: parsed.access_token, expiresAt: now + Math.max(lifetime - TOKEN_MARGIN_MS, 0) };
    return { kind: "ok", value: parsed.access_token };
  } catch {
    return { kind: "failed" };
  }
}

/** The screenshots, artworks and videos of the row for this id. */
function extrasOf(rows: unknown, igdbId: number): IgdbExtras {
  const row = Array.isArray(rows) ? (rows.find((entry) => (entry as { id?: unknown })?.id === igdbId) as Record<string, unknown> | undefined) : undefined;
  const ids = (list: unknown, field: string): string[] =>
    Array.isArray(list)
      ? list.map((entry) => (entry as Record<string, unknown> | null)?.[field]).filter((value): value is string => typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value))
      : [];
  return { screenshots: ids(row?.screenshots, "image_id"), artworks: ids(row?.artworks, "image_id"), videos: ids(row?.videos, "video_id") };
}

function textOf(response: HostFetchResponse): string {
  return response.bodyBase64 ? utf8Decode(base64Decode(response.bodyBase64)) : response.body;
}
