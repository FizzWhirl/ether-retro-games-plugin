// The operator's Internet Archive account, used on the fetches this plugin makes itself.
//
// ## How the Internet Archive signs a client in (not an Ether fact)
//
// Read from the official client, jjjake/internetarchive at `47ff148` (`config.py`
// `get_auth_config`, `auth.py` `S3Auth`, `session.py` `ArchiveSession.__init__` and
// `rebuild_auth`, `files.py` `File.download`):
//
//   * **Email and password are exchanged once** for keys and cookies:
//     `POST https://archive.org/services/xauthn/?op=login` with the form fields `email` and
//     `password`. Success answers `{"success": true, "values": {"s3": {"access", "secret"},
//     "cookies": {"logged-in-user", "logged-in-sig"}, "screenname", …}}`; failure answers
//     `{"success": false, "values": {"reason": "account_not_found" | "account_bad_password" | …}}`
//     (or a top-level `error`). `account_not_found` was confirmed live with a made-up address.
//   * **`Authorization: LOW <access>:<secret>`** is the IA-S3 scheme. It takes the S3 keys, never
//     the email and password: a `LOW email:password` header is treated as anonymous, which is the
//     bug this module was rewritten for (restricted items answered 401 with a correct password).
//   * **The cookies** are set on the session for the domain `.archive.org`, path `/`, so the client
//     sends `logged-in-user=<v>; logged-in-sig=<v>` to archive.org and every subdomain. A value may
//     carry attributes after a `;` (`parse_dict_cookies`); only the part before it is the value.
//   * **A download sends both**: `File.download` passes `S3Auth` when keys are configured and the
//     session adds its cookies. This module does the same on every archive.org request.
//   * `/download/<id>/<file>` answers 302 to the item's storage server (`ia*.us.archive.org`,
//     `dn*.ca.archive.org`), which is what checks the account. The client keeps both headers across
//     a redirect to any `*archive.org` host and drops them elsewhere.
//
// ## The redirect
//
// Ether keeps a plugin fetch's credentials on a redirect to a strict same-site subdomain (ether#688,
// `docs/upstream/contract.md`, "Data services"), so a signed `/download/…` reaches the storage
// server signed, and a zip's listing (`/download/<id>/<zip>/`, ADR-0041) reaches its
// `view_archive.php` signed. Every request goes to the URL asked for.
//
// ## Where the keys live, and why only in memory
//
// Ether gives a plugin `secret.get` and no way to write a secret (`hosted.go` dispatches
// `secret.get` only), so the keys and cookies the login returns cannot go where the password is.
// KV is plain plugin storage, so the keys would sit at rest outside the secret store and outlive a
// changed password. They are therefore kept **in this instance's memory only**: one login per
// pool instance (at most four, `poolSize`), repeated after a refusal, after a failed login's wait
// ({@link SIGN_IN_BACKOFF_MS}, or {@link REFUSED_RETRY_MS} for a refused password), or when the
// email or password changes. They are never logged, never written, and never part of any route's
// answer; the setup step reports the email and nothing else.
//
// ## When the sign-in is slow or fails
//
// The login POST is given the time the call it runs in can spare ({@link signInTimeoutMs}): up to
// {@link JOB_SIGN_IN_TIMEOUT_MS} from a job or any other non-viewer call, and up to
// {@link VIEWER_SIGN_IN_TIMEOUT_MS} (and half what is left) from a viewer call. A 4 s limit for
// every call was measured to fail live: the login timed out twice while a job had hours left, and
// the ten minutes that failure was then remembered made every job on a restricted item fail with a
// 401. Now a login that did not complete is tried again after seconds, and a job whose item answers
// 401 or 403 while the sign-in is failing signs in again on the spot, waiting seconds between tries
// ({@link SIGN_IN_RETRY_WAITS_MS}), instead of reporting the item. If it still cannot sign in, it
// throws {@link ArchiveSignInError}, which is not a refusal (`refusalInError`), so the item is not
// marked restricted (`sources/restricted.ts`) for what was a sign-in failure.
//
// ## What an account changes
//
// The headers go on every request **this plugin** makes to archive.org: metadata, search, the
// file-list reads, and the downloads it checks (`BlobStore.fetch`, which `archiveForChecking`, set
// preparation and prepare-item go through; BIOS files are on GitHub
// and never signed). So a game set or file
// the plugin downloads to verify can come from an item limited to signed-in users.
//
// ## Sources Ether fetches itself (ADR-0031)
//
// A `range` source, a `download` source with a `url`, and a `container` volume with a `url` are
// fetched by Ether, not by this plugin. Ether's `PlayableSource` and `VolumeRef` carry a `headers`
// map (`internal/core/kinditem.go`), which `kindstream` sets on every request for that source
// (`openRangeSource`, `openDownloadSource`, `openDirectSource`; `openVolumeRef` and
// `ensureVolumeCached` for a volume), so {@link signSource} puts the same two headers there, for
// archive.org URLs only. `kindstream` does not use the plugin fetch's redirect rule above: it keeps
// them on the redirect from `archive.org/download/…` to the storage subdomain and drops them on any
// other host. `{secret:<name>}`
// placeholders cannot stand in: they expand to a saved secret, and the headers need the keys and
// cookies a login derives, never the password.
//
// The price, accepted by the operator: those keys and cookies sit in plain text in Ether's cached
// answers — the in-memory candidate cache and the `plugin_resolutions` row — and each signed source
// carries `expiresAt` ({@link SIGNED_SOURCE_TTL_MS}) so Ether stops using them after that.
// `http.hash` takes the same headers (ether#660) and keeps them on that redirect (#688), so a
// restricted item is hashed signed (`sources/restricted.ts`).
//
// Whether an account raises the anonymous rate limit on downloads is not documented by the
// Internet Archive and has not been measured here, so nothing in the copy promises it.

import type { Host, HostFetchResponse } from "../host.ts";
import { archiveUsername, readSettings } from "../settings.ts";
import { httpParts } from "../qs.ts";
import { base64Decode, utf8Decode } from "./bytes.ts";

/**
 * The secret's name, which **is the settings field's key**: Ether derives secret names from
 * `{"kind": "secret", "key": …}` (`internal/plugins/install.go::secretFieldNames`). Must match
 * `permissions.secrets`.
 */
export const PASSWORD_SECRET = "archiveOrgPassword";

/** Where an email and password are exchanged for keys and cookies. */
export const LOGIN_URL = "https://archive.org/services/xauthn/?op=login";
/**
 * The key check the official client uses (`ArchiveSession.whoami`): `{"success":true,…}` for keys the
 * Internet Archive accepts, `{"success":false,"error":"Unauthorized"}` for keys it refuses, and
 * `"Not logged in"` with none. Measured 2026-11-21. `s3.us.archive.org/?check_limit=1` was used
 * before; it is an upload-limit call whose `accesskey` stayed empty for keys a real login issued, so
 * a working account was reported as anonymous.
 */
export const CHECK_URL = "https://archive.org/services/user.php?op=whoami";

/**
 * How long a refused login (`account_bad_password`, `account_not_found`, ...) is remembered: it will
 * not fix itself, and repeating a wrong password is how an account gets locked.
 */
export const REFUSED_RETRY_MS = 10 * 60_000;
/**
 * How long to wait after a login that did not complete (a timeout, the network, an answer of the
 * wrong shape) before the next request tries again, by how many failed in a row; the last repeats.
 */
export const SIGN_IN_BACKOFF_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000, 120_000];
/**
 * How long to leave it after the Internet Archive answers a login with 429, whoever needs the account: seen 2027-01-01
 * after eight logins in half a minute, and each further try kept the limit up.
 */
export const LIMITED_RETRY_MS = 60_000;
/**
 * The pauses before each sign-in a job makes when its item needs the account and there is no
 * session: the first at once, then after these. Each starts only if it fits before the deadline.
 */
export const SIGN_IN_RETRY_WAITS_MS: readonly number[] = [0, 2_000, 5_000];
/**
 * A session younger than this is not replaced on a refusal. A 401 straight after a login means the
 * account cannot open that item, not that the keys expired, and a re-login per restricted file
 * would be a login storm.
 */
export const RELOGIN_MIN_AGE_MS = 10 * 60_000;
/**
 * The longest a login POST may take from a job or another non-viewer call. The POST is small, but
 * the Internet Archive's sign-in has been measured to take over 4 s; `http.fetch` allows up to 60 s
 * (`maxHostHTTPFetchTimeout`).
 */
export const JOB_SIGN_IN_TIMEOUT_MS = 30_000;
/**
 * The longest from a viewer call, and never more than half what is left of it. Playback never signs
 * in (ADR-0032); this bounds the viewer paths that read archive.org (a search, a listing).
 */
export const VIEWER_SIGN_IN_TIMEOUT_MS = 6_000;
/** Kept free before a call's deadline, so the request the sign-in is for can still run. */
const SIGN_IN_MARGIN_MS = 2_000;
/** Below this a login is not worth starting. */
const MIN_SIGN_IN_TIMEOUT_MS = 1_000;

/**
 * How long a source signed with the session may be used by Ether, in ms: its `expiresAt`.
 *
 * Ether keeps a resolve's sources until `min(expiresAt, now + 15 min)`, both in memory (the
 * candidate cache, `defaultKindCandidateCacheTTL`) and in `plugin_resolutions`
 * (`ResolutionCacheMaxTTL`), and skips an expired one rather than opening it
 * (`filterAndOrderCandidates`, `GetPartResolution`). Five minutes keeps a session that has gone
 * stale from being replayed for long; a stream already open keeps its headers while it runs.
 */
export const SIGNED_SOURCE_TTL_MS = 5 * 60_000;

/**
 * A session older than this is renewed before it is written into a source for Ether.
 *
 * The plugin notices a stale session on its own fetches (a 401 re-logs in, `withArchiveAccount`),
 * but a source Ether opens fails inside Ether, and the plugin never sees that 401. So what goes to
 * Ether is never more than an hour old. The Internet Archive does not document how long its keys or
 * cookies last; this bounds what is handed out and claims nothing about that.
 */
export const SIGNED_SESSION_MAX_AGE_MS = 60 * 60_000;

/** A header map, empty when there is no account. */
export type AuthHeaders = Record<string, string>;

const EMPTY: AuthHeaders = {};

/** What the operator saved. */
export interface Credentials {
  username: string;
  password: string;
}

/** What a login returns. Credentials: kept in memory, never logged or returned. */
export interface ArchiveSession {
  access: string;
  secret: string;
  /** `logged-in-user=<v>; logged-in-sig=<v>`, ready for a `Cookie` header. */
  cookie: string;
  /** When it was obtained, in ms. */
  obtainedAt: number;
}

/** The answer to a login attempt. */
export type LoginResult =
  | { kind: "ok"; session: ArchiveSession }
  /** The Internet Archive said no; `reason` is its code (`account_bad_password`, …). */
  | { kind: "refused"; reason: string }
  /** The request did not complete. */
  | { kind: "unreachable"; detail: string }
  /** It answered, but not in the documented shape. */
  | { kind: "unexpected"; detail: string; limited?: true };

/** True for archive.org and its subdomains, and nothing that merely contains the name. */
export function isArchiveUrl(url: string): boolean {
  // `new URL` is a host API and absent in the guest; `httpParts` is the portable equivalent,
  // and the bundle gate refuses the alternative.
  const parts = httpParts(url);
  if (parts === null) return false;
  const host = parts.hostname.toLowerCase();
  return host === "archive.org" || host.endsWith(".archive.org");
}

/**
 * The headers a signed-in request carries: the S3 keys and the login cookies.
 *
 * Sent only to `archive.org` and its subdomains, because a credential on a request to anywhere
 * else is a leak, and this module is called from code that fetches several hosts.
 */
export function authHeadersFor(url: string, session: ArchiveSession | null): AuthHeaders {
  if (session === null || session.access === "" || session.secret === "") return EMPTY;
  if (!isArchiveUrl(url)) return EMPTY;
  const headers: AuthHeaders = { Authorization: `LOW ${session.access}:${session.secret}` };
  if (session.cookie !== "") headers.Cookie = session.cookie;
  return headers;
}

/**
 * A request that needed the account was refused while the account could not sign in. Not a
 * refusal of the item: its message never matches `refusalInError`, so nothing marks the item
 * restricted, and the job is asked again later. Carries no credential.
 */
export class ArchiveSignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveSignInError";
  }
}

/** The call a host object serves, as far as signing in cares. */
export interface CallContext {
  /** `Date.now()` at which the call's deadline falls. */
  deadlineAt: number;
  /** A viewer call: a short budget, and no waiting between sign-ins. */
  viewer: boolean;
  /** Waits without a timer; absent, a sign-in is retried only at once. */
  pause?: (ms: number) => void;
}

const callByHost = new WeakMap<Host, CallContext>();

/** Tell this module which call a host object serves (`dispatch` does, for every call). */
export function bindCall(host: Host, call: CallContext): void {
  callByHost.set(host, call);
}

/**
 * The timeout for a login made now, or 0 when there is no time for one. A host with no call bound
 * (a test, a script) gets the job's.
 */
export function signInTimeoutMs(host: Host, now: () => number = Date.now): number {
  const call = callByHost.get(host);
  if (call === undefined) return JOB_SIGN_IN_TIMEOUT_MS;
  const left = call.deadlineAt - now() - SIGN_IN_MARGIN_MS;
  const timeout = call.viewer ? Math.min(VIEWER_SIGN_IN_TIMEOUT_MS, Math.floor(left / 2)) : Math.min(JOB_SIGN_IN_TIMEOUT_MS, left);
  return timeout < MIN_SIGN_IN_TIMEOUT_MS ? 0 : timeout;
}

// ---------------------------------------------------------------------------------------------
// Credentials, read once per host object (Ether hands each call its own), and sessions, kept
// per instance and keyed by the credentials so a changed password is a new login.

const credentialsByHost = new WeakMap<Host, Promise<Credentials | null>>();

interface SessionEntry {
  key: string;
  session: ArchiveSession | null;
  /** When the next login may be tried after a failed one, or null when none failed. */
  retryAt: number | null;
  /** Logins that did not complete in a row, which picks the wait in {@link SIGN_IN_BACKOFF_MS}. */
  failures: number;
  /** Whether the last failure was a refusal of the email or password. */
  refused: boolean;
  /** Whether it was of so many logins, which one more would only prolong. */
  limited: boolean;
  /** The last failure in words, without a credential. */
  why: string | null;
  pending: Promise<ArchiveSession | null> | null;
}

/** One account is configured at a time, so one entry: a new key replaces the old one. */
let entry: SessionEntry | null = null;

/** The last time a signed-in request was refused and retried without the account. */
let lastNote: { at: number; text: string } | null = null;

/** Forget every session and note. For tests; a real instance forgets by ending. */
export function forgetArchiveSessions(): void {
  entry = null;
  lastNote = null;
}

/** The last refusal this instance worked around, in words, or null. Contains no credential. */
export function accountNote(): string | null {
  return lastNote?.text ?? null;
}

/** Whether this instance knows the saved email and password were refused. No request is made to find out. */
export async function accountRefused(host: Host): Promise<boolean> {
  const credentials = await readCredentials(host).catch(() => null);
  return credentials !== null && entry !== null && entry.key === keyOf(credentials) && entry.refused;
}

function keyOf(credentials: Credentials): string {
  return `${credentials.username}\n${credentials.password}`;
}

function entryFor(credentials: Credentials): SessionEntry {
  const key = keyOf(credentials);
  if (entry === null || entry.key !== key) {
    entry = { key, session: null, retryAt: null, failures: 0, refused: false, limited: false, why: null, pending: null };
  }
  return entry;
}

/** Read the account out of settings, tolerating every way it can be absent. */
async function readCredentials(host: Host): Promise<Credentials | null> {
  const username = archiveUsername(await readSettings(host));
  if (username === "") return null;
  const password = ((await readSecret(host, PASSWORD_SECRET)) ?? "").trim();
  if (password === "") return null;
  return { username, password };
}

async function credentialsOf(host: Host): Promise<Credentials | null> {
  // Ether marks a plugin that asks for a secret it doesn't declare as needing attention.
  if (elsewhere !== null) return null;
  let pending = credentialsByHost.get(host);
  if (pending === undefined) {
    pending = readCredentials(host).catch(() => null);
    credentialsByHost.set(host, pending);
  }
  return await pending;
}

/**
 * A declared secret, or null when it is not saved — the state every install starts in, and not an
 * error: anonymous downloads work.
 */
async function readSecret(host: Host, name: string): Promise<string | null> {
  try {
    const value = await host.secret?.get(name);
    return typeof value === "string" && value.trim() !== "" ? value : null;
  } catch {
    // Declared but not saved, or the host denied it.
    return null;
  }
}

/** A response body as text, whichever field the host used. */
function bodyText(response: HostFetchResponse): string {
  return response.bodyBase64 ? utf8Decode(base64Decode(response.bodyBase64)) : response.body;
}

/** A cookie value without the attributes the login may append (`; path=/; domain=…`). */
function cookieValue(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.split(";")[0]!.trim();
}

/** A reason code, kept to the characters a code has, so nothing else reaches a message. */
function reasonCode(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const cleaned = raw.replace(/[^A-Za-z0-9_ -]/g, "").slice(0, 60).trim();
  return cleaned === "" ? "unknown" : cleaned;
}

/**
 * Exchange an email and password for keys and cookies. One POST; never throws.
 *
 * Bypasses the cache: the setup step uses it to prove the password as saved now.
 */
export async function logIn(host: Host, credentials: Credentials, now: () => number = Date.now): Promise<LoginResult> {
  if (host.http === undefined) return { kind: "unreachable", detail: "this host has no network service" };
  const timeoutMs = signInTimeoutMs(host, now);
  if (timeoutMs === 0) return { kind: "unreachable", detail: "no time was left in this call to sign in" };
  let response: HostFetchResponse;
  try {
    response = await host.http.fetch({
      method: "POST",
      url: LOGIN_URL,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: `email=${encodeURIComponent(credentials.username)}&password=${encodeURIComponent(credentials.password)}`,
      timeoutMs,
    });
  } catch (caught) {
    // The host's error names the URL, never the body, so the password cannot be in it.
    return { kind: "unreachable", detail: caught instanceof Error ? caught.message : String(caught) };
  }

  if (response.status === 429) return { kind: "unexpected", detail: "it answered 429: too many sign-ins", limited: true };
  let answer: unknown;
  try {
    answer = JSON.parse(bodyText(response));
  } catch {
    return { kind: "unexpected", detail: `it answered ${response.status} without the expected reply` };
  }
  if (typeof answer !== "object" || answer === null) {
    return { kind: "unexpected", detail: `it answered ${response.status} without the expected reply` };
  }
  const reply = answer as { success?: unknown; values?: Record<string, unknown>; error?: unknown };
  if (reply.success !== true) {
    return { kind: "refused", reason: reasonCode(reply.values?.reason ?? reply.error) };
  }
  const s3 = (reply.values?.s3 ?? {}) as Record<string, unknown>;
  const cookies = (reply.values?.cookies ?? {}) as Record<string, unknown>;
  const access = typeof s3.access === "string" ? s3.access : "";
  const secret = typeof s3.secret === "string" ? s3.secret : "";
  if (access === "" || secret === "") {
    return { kind: "unexpected", detail: "it accepted the sign-in but returned no access keys" };
  }
  const user = cookieValue(cookies["logged-in-user"]);
  const sig = cookieValue(cookies["logged-in-sig"]);
  const cookie = user !== "" && sig !== "" ? `logged-in-user=${user}; logged-in-sig=${sig}` : "";
  return { kind: "ok", session: { access, secret, cookie, obtainedAt: now() } };
}

/** Run a login for this entry, deduplicated, recording the outcome. */
async function loginInto(host: Host, credentials: Credentials, target: SessionEntry, now: () => number): Promise<ArchiveSession | null> {
  if (target.pending !== null) return await target.pending;
  const pending = (async () => {
    const result = await logIn(host, credentials, now);
    if (result.kind === "ok") {
      adopt(target, result.session);
      return result.session;
    }
    target.session = null;
    const why = result.kind === "refused" ? `refused (${result.reason})` : result.detail;
    target.refused = result.kind === "refused";
    target.limited = result.kind === "unexpected" && result.limited === true;
    target.why = why;
    let wait = target.limited ? LIMITED_RETRY_MS : REFUSED_RETRY_MS;
    if (!target.refused && !target.limited) {
      wait = SIGN_IN_BACKOFF_MS[Math.min(target.failures, SIGN_IN_BACKOFF_MS.length - 1)]!;
      target.failures += 1;
    }
    target.retryAt = now() + wait;
    // The email and password never appear: only the outcome.
    console.log(
      `[archive] sign-in to the Internet Archive failed: ${why}; tried again in ${Math.round(wait / 1000)} s, or sooner by a job whose item needs the account`,
    );
    lastNote = { at: now(), text: `The Internet Archive sign-in failed: ${why}.` };
    return null;
  })();
  target.pending = pending;
  try {
    return await pending;
  } finally {
    target.pending = null;
  }
}

/** Record a session that a login just obtained. */
function adopt(target: SessionEntry, session: ArchiveSession): void {
  target.session = session;
  target.retryAt = null;
  target.failures = 0;
  target.refused = false;
  target.limited = false;
  target.why = null;
}

/** Whether a failed login's wait is still running. */
function backingOff(target: SessionEntry, now: () => number): boolean {
  return target.retryAt !== null && now() < target.retryAt;
}

/** The session for these credentials, logging in when there is none and a retry is due. */
async function sessionFor(host: Host, credentials: Credentials, now: () => number): Promise<ArchiveSession | null> {
  const target = entryFor(credentials);
  if (target.session !== null) return target.session;
  if (backingOff(target, now)) return null;
  return await loginInto(host, credentials, target, now);
}

/**
 * A session for something that **needs** the account, now: signs in even while a failed login's
 * wait runs, and, from a call that may wait, tries again after each of {@link SIGN_IN_RETRY_WAITS_MS}
 * while the deadline leaves room. A refused password is not retried: it will not fix itself, nor is a login refused for being one too many.
 */
async function insistentSession(host: Host, credentials: Credentials, now: () => number): Promise<ArchiveSession | null> {
  const target = entryFor(credentials);
  const call = callByHost.get(host);
  for (let attempt = 0; attempt < SIGN_IN_RETRY_WAITS_MS.length; attempt += 1) {
    if (target.session !== null) return target.session;
    if ((target.refused || target.limited) && backingOff(target, now)) return null;
    const wait = SIGN_IN_RETRY_WAITS_MS[attempt]!;
    if (wait > 0) {
      // A viewer call never waits, and a call with no way to wait tries only once.
      if (call === undefined || call.viewer || call.pause === undefined) return null;
      if (call.deadlineAt - now() - wait - SIGN_IN_MARGIN_MS < MIN_SIGN_IN_TIMEOUT_MS) return null;
      call.pause(wait);
    }
    if (signInTimeoutMs(host, now) === 0) return target.session;
    const session = await loginInto(host, credentials, target, now);
    if (session !== null) return session;
  }
  return target.session;
}

/**
 * The headers to add on a fetch of `url`, signing in on first use.
 *
 * Always resolves: a fetch that cannot sign in is a fetch made anonymously, never a failed one.
 * Nothing is read, and no login made, for a URL that is not archive.org's.
 */
export async function archiveAuthHeaders(host: Host, url: string, now: () => number = Date.now): Promise<AuthHeaders> {
  if (!isArchiveUrl(url)) return EMPTY;
  const credentials = await credentialsOf(host);
  if (credentials === null) return EMPTY;
  return authHeadersFor(url, await sessionFor(host, credentials, now));
}

let elsewhere: ((host: Host) => Promise<boolean>) | null = null;

/** The source plugin has what needs an account got by the library, with the library's (`editions/members.ts`). */
export function accountElsewhere(has: (host: Host) => Promise<boolean>): void {
  elsewhere = has;
}

/** Whether an email and a password are saved. Reads settings and the secret; never signs in. */
export async function accountConfigured(host: Host): Promise<boolean> {
  return elsewhere === null ? (await credentialsOf(host)) !== null : await elsewhere(host);
}

/** Whether the account can be used now: signs in when there is no session ({@link sessionForSources}). */
export async function accountUsable(host: Host): Promise<boolean> {
  return elsewhere === null ? (await sessionForSources(host, Date.now, { insist: true })) !== null : await elsewhere(host);
}

/**
 * The session to write into sources for Ether, signing in when there is none and renewing one older
 * than {@link SIGNED_SESSION_MAX_AGE_MS}. Null without an account or when signing in fails.
 *
 * A failed renewal keeps the old session (it may still be good) and is not retried until its wait
 * ({@link SIGN_IN_BACKOFF_MS}) is over, so a sign-in outage is not a login per resolve. `insist`
 * is for an item that needs the account: it signs in through a failed login's wait, retrying as
 * {@link insistentSession} does.
 */
export async function sessionForSources(
  host: Host,
  now: () => number = Date.now,
  options: { insist?: boolean } = {},
): Promise<ArchiveSession | null> {
  const credentials = await credentialsOf(host);
  if (credentials === null) return null;
  const current = options.insist === true ? await insistentSession(host, credentials, now) : await sessionFor(host, credentials, now);
  if (current === null || now() - current.obtainedAt < SIGNED_SESSION_MAX_AGE_MS) return current;
  const target = entryFor(credentials);
  if (backingOff(target, now)) return current;
  if (target.session === current) target.session = null;
  const fresh = target.session ?? (await loginInto(host, credentials, target, now));
  if (fresh !== null) return fresh;
  target.session = current;
  return current;
}

/** The parts of a playable source that name a URL Ether fetches itself. */
export interface SignableSource {
  url?: string;
  headers?: Record<string, string>;
  /** Unix **seconds**, as Ether's `PlayableSource.ExpiresAt` reads it. */
  expiresAt?: number;
  container?: { volumes: Array<{ url?: string; blobRef?: string; size: number; headers?: Record<string, string> }> };
}

/**
 * Whether a header value is safe to hand Ether.
 *
 * Two things in Ether would turn a good value into a failed answer: `kindstream.ExpandHeaders`
 * substitutes anything shaped `{secret:<name>}` (and fails on a malformed one), and
 * `validateNoRawSecretsInHeaders` (`adapters/kindresolver.go`) refuses the **whole** answer when a
 * source header contains the raw value of a declared secret — the password, here. Keys and cookies
 * the Internet Archive issues contain neither, short of a password that happens to occur inside
 * one; the check keeps one odd password from making every signed answer unplayable.
 */
function safeHeaderValue(value: string, password: string | null): boolean {
  if (value.includes("{secret:")) return false;
  if (password !== null && password !== "" && value.includes(password)) return false;
  return true;
}

function signedHeaders(url: string, session: ArchiveSession, password: string | null): AuthHeaders | null {
  const headers = authHeadersFor(url, session);
  if (Object.keys(headers).length === 0) return null;
  return Object.values(headers).every((value) => safeHeaderValue(value, password)) ? headers : null;
}

/**
 * The source with the account's headers on every archive.org URL in it — the source's own `url`
 * and each container volume's — and an `expiresAt` when any were added. A URL on any other host, a
 * `blobRef`, and every source when `session` is null are left exactly as they were.
 *
 * `password` is the saved password, used only to make sure no header contains it.
 */
export function signSource<T extends SignableSource>(
  source: T,
  session: ArchiveSession | null,
  options: { now?: () => number; password?: string | null } = {},
): T {
  if (session === null) return source;
  const password = options.password ?? null;
  let signed = false;
  let out: T = source;
  if (typeof source.url === "string" && source.url !== "") {
    const headers = signedHeaders(source.url, session, password);
    if (headers !== null) {
      out = { ...out, headers: { ...(source.headers ?? {}), ...headers } };
      signed = true;
    }
  }
  if (source.container !== undefined) {
    let changed = false;
    const volumes = source.container.volumes.map((volume) => {
      if (typeof volume.url !== "string" || volume.url === "") return volume;
      const headers = signedHeaders(volume.url, session, password);
      if (headers === null) return volume;
      changed = true;
      return { ...volume, headers: { ...(volume.headers ?? {}), ...headers } };
    });
    if (changed) {
      out = { ...out, container: { ...source.container, volumes } };
      signed = true;
    }
  }
  if (!signed) return source;
  const expiresAt = Math.floor(((options.now ?? Date.now)() + SIGNED_SOURCE_TTL_MS) / 1000);
  return { ...out, expiresAt: source.expiresAt === undefined ? expiresAt : Math.min(source.expiresAt, expiresAt) };
}

/** Whether a source names an archive.org URL Ether would fetch itself. */
export function namesArchiveUrl(source: SignableSource): boolean {
  if (typeof source.url === "string" && isArchiveUrl(source.url)) return true;
  return source.container?.volumes.some((volume) => typeof volume.url === "string" && isArchiveUrl(volume.url)) ?? false;
}

/**
 * Sign every source in an answer that Ether will fetch from archive.org. Signs in only when one
 * does and an account is saved; never throws.
 */
export async function signSources<T extends SignableSource>(host: Host, sources: readonly T[], now: () => number = Date.now): Promise<T[]> {
  if (!sources.some(namesArchiveUrl)) return [...sources];
  try {
    const session = await sessionForSources(host, now);
    if (session === null) return [...sources];
    const password = (await credentialsOf(host))?.password ?? null;
    return sources.map((source) => signSource(source, session, { now, password }));
  } catch {
    return [...sources];
  }
}

function heldSession(credentials: Credentials | null, now: () => number): ArchiveSession | null {
  const held = credentials !== null && entry !== null && entry.key === keyOf(credentials) ? entry.session : null;
  return held === null || now() - held.obtainedAt >= SIGNED_SESSION_MAX_AGE_MS ? null : held;
}

/** Whether this instance is signed in now, so that a request needs no login first. */
export async function sessionHeld(host: Host, now: () => number = Date.now): Promise<boolean> {
  return heldSession(await credentialsOf(host), now) !== null;
}

/**
 * Sign sources with a session this instance **already holds**, never signing in (ADR-0032).
 *
 * For a playback call, which has no time for a login: `null` when there is no account, no session in
 * memory, or one older than {@link SIGNED_SESSION_MAX_AGE_MS} (which {@link sessionForSources} would
 * renew with a login). The caller decides what an unsigned answer is worth: nothing, for an item only
 * signed-in users may download.
 */
export async function signWithHeldSession<T extends SignableSource>(host: Host, sources: readonly T[], now: () => number = Date.now): Promise<T[] | null> {
  try {
    const credentials = await credentialsOf(host);
    const held = heldSession(credentials, now);
    if (credentials === null || held === null) return null;
    return sources.map((source) => signSource(source, held, { now, password: credentials.password }));
  } catch {
    return null;
  }
}

/** The status a thrown fetch error names, for `fetchToCache`, which throws on a non-2xx. */
export function refusalInError(caught: unknown): number | null {
  const message = caught instanceof Error ? caught.message : String(caught);
  const found = /HTTP (401|403)\b/.exec(message);
  return found === null ? null : Number(found[1]);
}

type Outcome<T> = { value: T } | { error: unknown };

async function settle<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { value: await run() };
  } catch (error) {
    return { error };
  }
}

function unwrap<T>(outcome: Outcome<T>): T {
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

/**
 * Run one archive.org request with the account, recovering from a refusal.
 *
 * `attempt` makes the request with the headers it is given (merged into its own); `refused` says
 * which status an answer was refused with (401 or 403), or null. A thrown error is checked with
 * `refusalInError`. On a refusal while signed in:
 *
 *   1. a session older than `RELOGIN_MIN_AGE_MS` is replaced by one fresh login and the request
 *      is retried with it — keys and cookies can be revoked or expire;
 *   2. if that is refused too (or the session was fresh), the request is made once more without the
 *      account, and the refusal is recorded (`accountNote`), so a header archive.org rejects can
 *      never make a public file unreachable.
 *
 * No account, or a URL that is not archive.org's, is one plain attempt. Every attempt is at `url`.
 */
export async function withArchiveAccount<T>(
  host: Host,
  url: string,
  attempt: (headers: AuthHeaders) => Promise<T>,
  refused: (value: T) => number | null = () => null,
  now: () => number = Date.now,
): Promise<T> {
  if (!isArchiveUrl(url)) return await attempt(EMPTY);
  const credentials = await credentialsOf(host);
  if (credentials === null) return await attempt(EMPTY);

  const signed = async (held: ArchiveSession): Promise<T> => await attempt(authHeadersFor(url, held));

  const statusOf = (outcome: Outcome<T>): number | null =>
    "error" in outcome ? refusalInError(outcome.error) : refused(outcome.value);

  let session = await sessionFor(host, credentials, now);
  if (session === null) {
    // No session: a public file needs none, so ask without one first.
    const anonymous = await settle(() => attempt(EMPTY));
    const anonymousStatus = statusOf(anonymous);
    if (anonymousStatus === null) return unwrap(anonymous);
    // Refused: this item needs the account. Sign in for it now rather than report the refusal.
    session = await insistentSession(host, credentials, now);
    if (session === null) {
      const place = url.split(/[?#]/)[0];
      // Kept from reading as the item's own refusal (`refusalInError`), whatever the host said.
      const why = (entryFor(credentials).why ?? "it did not complete").replace(/HTTP (\d)/g, "status $1");
      throw new ArchiveSignInError(
        `the Internet Archive answered ${anonymousStatus} without the account and the account's sign-in failed (${why}), ` +
          `so ${place} could not be fetched signed in; the next attempt signs in again`,
      );
    }
  }

  const first = await settle(() => signed(session));
  let status = statusOf(first);
  if (status === null) return unwrap(first);

  let relogged = false;
  if (now() - session.obtainedAt >= RELOGIN_MIN_AGE_MS) {
    const target = entryFor(credentials);
    if (target.session === session) target.session = null;
    const fresh = target.session ?? (await loginInto(host, credentials, target, now));
    if (fresh !== null) {
      relogged = true;
      const second = await settle(() => signed(fresh));
      status = statusOf(second);
      if (status === null) return unwrap(second);
    }
  }

  // The URL without its query: an item path, never a credential (those travel in headers).
  const place = url.split(/[?#]/)[0];
  const text =
    `The Internet Archive refused a signed-in request (${status})${relogged ? " after a fresh sign-in" : ""}, ` +
    `so it was retried without the account: ${place}`;
  console.log(`[archive] ${text}`);
  lastNote = { at: now(), text: `${text}.` };
  return await attempt(EMPTY);
}

/** Whether an account is configured, for the Test button. Never returns the values. */
export async function accountState(host: Host): Promise<{ username: boolean; password: boolean }> {
  const username = archiveUsername(await readSettings(host)) !== "";
  const value = await readSecret(host, PASSWORD_SECRET);
  return { username, password: value !== null };
}

/** Said after a sign-in that worked when the check of its access keys gave no answer either way. */
const UNCONFIRMED = "The Internet Archive did not confirm access to downloads for members, so the first one will show whether it works.";

/** The setup step's answer: `signedIn` is true only when a login succeeded just now. */
export interface AccountVerdict {
  ok: boolean;
  signedIn: boolean;
  detail: string;
}

/**
 * Sign in with the saved email and password, and say what happened in words an owner can act on.
 *
 * A fresh login every time, so a changed password is tested as saved; a success also becomes this
 * instance's session. The answer names the email and never a password, key or cookie.
 */
export async function verifyAccount(host: Host, now: () => number = Date.now): Promise<AccountVerdict> {
  const credentials = await readCredentials(host).catch(() => null);
  if (credentials === null) {
    return {
      ok: true,
      signedIn: false,
      detail:
        "No account saved. Public items download without one; items the Internet Archive limits " +
        "to signed-in users can't be reached.",
    };
  }
  if (host.http === undefined) {
    return { signedIn: false, ok: true, detail: "Account saved. This host can't check it, so the first download will." };
  }
  const email = credentials.username;

  const result = await logIn(host, credentials, now);
  if (result.kind === "refused") {
    if (result.reason === "account_not_found") {
      return { signedIn: false, ok: false, detail: `There is no Internet Archive account for ${email}. Check the email address.` };
    }
    if (result.reason === "account_bad_password") {
      return { signedIn: false, ok: false, detail: `Wrong password for ${email}.` };
    }
    return { signedIn: false, ok: false, detail: `The Internet Archive refused the sign-in for ${email} (${result.reason}).` };
  }
  if (result.kind === "unreachable") {
    return { signedIn: false, ok: false, detail: `Couldn't reach the Internet Archive to sign in (${result.detail}).` };
  }
  if (result.kind === "unexpected") {
    return { signedIn: false, ok: false, detail: `The Internet Archive's sign-in didn't work: ${result.detail}.` };
  }

  // Signed in. Keep the session for this instance, then prove the keys with one signed request.
  adopt(entryFor(credentials), result.session);
  try {
    // The keys alone, as the official client checks them: the cookies would pass for bad keys.
    const headers = { Authorization: authHeadersFor(CHECK_URL, result.session).Authorization ?? "", Accept: "application/json" };
    let answer = await askWhoami(host, headers);
    // The official client waits two seconds after logging in before using the keys; one retry
    // after the same wait covers keys the Internet Archive has not yet propagated.
    if (answer.kind === "refused") {
      pauseMs(2_000);
      answer = await askWhoami(host, headers);
    }
    if (answer.kind === "refused") {
      return {
        ok: false,
        signedIn: false,
        detail:
          `Signed in as ${email}, but the Internet Archive refused the access keys it issued. ` +
          "Try again in a few minutes. Until then, games for members only may not download.",
      };
    }
    if (answer.kind === "accepted") return { ok: true, signedIn: true, detail: `Signed in as ${email}.` };
    return { ok: true, signedIn: true, detail: `Signed in as ${email}. ${UNCONFIRMED}` };
  } catch {
    return { ok: true, signedIn: true, detail: `Signed in as ${email}. ${UNCONFIRMED}` };
  }
}

/** One `whoami` call: accepted, refused, or something that says neither. */
async function askWhoami(host: Host, headers: Record<string, string>): Promise<{ kind: "accepted" | "refused" | "unknown"; detail: string }> {
  const response = await host.http!.fetch({ url: CHECK_URL, headers });
  if (response.status !== 200) return { kind: "unknown", detail: String(response.status) };
  let parsed: { success?: unknown; error?: unknown } = {};
  try {
    parsed = JSON.parse(bodyText(response)) as { success?: unknown; error?: unknown };
  } catch {
    return { kind: "unknown", detail: "an unreadable body" };
  }
  if (parsed.success === true) return { kind: "accepted", detail: "" };
  return { kind: "refused", detail: typeof parsed.error === "string" ? parsed.error : "no reason" };
}

/** The guest has no timers; a short wait on the clock, used once and only in the setup step. */
function pauseMs(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // spin
  }
}
