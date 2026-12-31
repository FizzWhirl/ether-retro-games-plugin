// The operator's Internet Archive account: signing in, and the boundary the credentials must not
// cross.
//
// The Internet Archive's `LOW` header takes IA-S3 keys, not an email and password; sending the
// password there was treated as anonymous, so restricted items answered 401 with a correct
// password. These tests run against a fake archive.org that behaves as the official client
// (jjjake/internetarchive) describes it: `POST /services/xauthn/?op=login` with the form fields
// `email` and `password` answers keys and cookies, and a restricted file needs both.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { MemoryHost, type FakeAnswer } from "../src/testing/memory-host.ts";
import type { HostFetchRequest } from "../src/host.ts";
import {
  CHECK_URL,
  LOGIN_URL,
  PASSWORD_SECRET,
  LIMITED_RETRY_MS,
  REFUSED_RETRY_MS,
  accountRefused,
  RELOGIN_MIN_AGE_MS,
  SIGN_IN_BACKOFF_MS,
  accountNote,
  accountState,
  archiveAuthHeaders,
  authHeadersFor,
  bindCall,
  forgetArchiveSessions,
  refusalInError,
  sessionForSources,
  verifyAccount,
  type ArchiveSession,
} from "../src/sources/archive-account.ts";
import { markBuildStarted } from "../src/intake/build-run.ts";
import { ArchiveOrgProvider, gameQuery, searchUrl } from "../src/providers/archiveorg.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { noteRefusal, restrictedItems } from "../src/sources/restricted.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { bodyOf } from "./body.ts";
import { quickClock } from "./clock.ts";

const EMAIL = "collector@example.test";
const PASSWORD = "correct horse";
const RESTRICTED = "https://archive.org/download/members-only/Game (USA).zip";
const PUBLIC = "https://archive.org/download/open-item/Game (Europe).zip";
const ELSEWHERE = "https://gamesdb.launchbox-app.com/Metadata.zip";

/** A fake archive.org: issues keys on login, honours only keys it issued and has not revoked. */
class FakeArchive {
  logins = 0;
  loginThrows = false;
  /** The next this many logins fail as unreachable, then they work again. */
  loginFailures = 0;
  /** How long the login takes to answer; the memory host fails a fetch whose timeout is shorter. */
  loginTakesMs = 0;
  /** The login answers this reason instead of checking the password. */
  loginReason: string | null = null;
  checkEchoesKey = true;
  private issued = new Set<string>();
  private cookies = new Set<string>();
  /** URLs the account may not open even when signed in. */
  forbidden = new Set<string>();

  revokeAll(): void {
    this.issued.clear();
    this.cookies.clear();
  }

  answer = (request: HostFetchRequest): FakeAnswer | undefined => {
    if (request.url === LOGIN_URL) {
      if (this.loginThrows) throw new Error(`Post "${LOGIN_URL}": dial tcp: i/o timeout`);
      if (this.loginFailures > 0) {
        this.loginFailures -= 1;
        throw new Error(`Post "${LOGIN_URL}": dial tcp: i/o timeout`);
      }
      if (this.loginTakesMs > 0 && (request.timeoutMs ?? 30_000) < this.loginTakesMs) {
        return { status: 200, body: "", takesMs: this.loginTakesMs };
      }
      this.logins += 1;
      const form = new URLSearchParams(request.body ?? "");
      const reason =
        this.loginReason ??
        (form.get("email") !== EMAIL ? "account_not_found" : form.get("password") !== PASSWORD ? "account_bad_password" : null);
      if (reason !== null) return { status: 200, body: JSON.stringify({ success: false, values: { reason } }) };
      const n = this.logins;
      this.issued.add(`AK${n}:SK${n}`);
      this.cookies.add(`SIG${n}`);
      return {
        status: 200,
        body: JSON.stringify({
          success: true,
          values: {
            s3: { access: `AK${n}`, secret: `SK${n}` },
            cookies: {
              "logged-in-user": `collector%40example.test; expires=Fri, 01 Jan 2100 00:00:00 GMT; path=/; domain=.archive.org`,
              "logged-in-sig": `SIG${n}; expires=Fri, 01 Jan 2100 00:00:00 GMT; path=/; domain=.archive.org`,
            },
            screenname: "collector",
          },
        }),
      };
    }
    const authorization = request.headers?.Authorization ?? "";
    const keys = authorization.startsWith("LOW ") ? authorization.slice(4) : "";
    const signed = this.issued.has(keys);
    if (request.url === CHECK_URL) {
      if (!authorization) return { status: 200, body: JSON.stringify({ success: false, error: "Not logged in" }) };
      return {
        status: 200,
        body: JSON.stringify(signed && this.checkEchoesKey ? { success: true, value: { username: "@collector" } } : { success: false, error: "Unauthorized" }),
      };
    }
    if (request.url === RESTRICTED) {
      const cookie = request.headers?.Cookie ?? "";
      const sig = /logged-in-sig=([^;]+)/.exec(cookie)?.[1] ?? "";
      if (!signed || !this.cookies.has(sig) || this.forbidden.has(request.url)) return { status: 401, body: "unauthorized" };
      return { status: 200, body: new Uint8Array([1, 2, 3, 4]) };
    }
    if (request.url === PUBLIC || request.url === ELSEWHERE) return { status: 200, body: new Uint8Array([5, 6, 7]) };
    if (request.url.startsWith("https://archive.org/advancedsearch.php")) {
      return { status: 200, body: JSON.stringify({ response: { numFound: 0, docs: [] } }) };
    }
    return undefined;
  };
}

function hostWith(archive: FakeArchive, account: { email?: string; password?: string } = { email: EMAIL, password: PASSWORD }): MemoryHost {
  const host = new MemoryHost({ respond: archive.answer });
  host.settings.get = () => (account.email === undefined ? {} : { archiveOrgUsername: account.email });
  if (account.password !== undefined) host.secrets.set(PASSWORD_SECRET, account.password);
  return host;
}

/** Every request and cache download the host saw, in one list, for header assertions. */
function everything(host: MemoryHost): HostFetchRequest[] {
  return [...host.requests, ...host.cached];
}

const SESSION: ArchiveSession = { access: "AK", secret: "SK", cookie: "logged-in-user=u; logged-in-sig=s", obtainedAt: 0 };

let logged: string[] = [];

beforeEach(() => {
  forgetArchiveSessions();
  logged = [];
  mock.method(console, "log", (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "));
  });
});

afterEach(() => {
  mock.restoreAll();
  // Nothing this module logged may carry a credential, in any test.
  for (const line of logged) {
    for (const secret of [PASSWORD, "AK1", "SK1", "SIG1", "AK2", "SK2", "SIG2"]) {
      assert.ok(!line.includes(secret), `a log line carries a credential: ${line}`);
    }
  }
});

describe("the Internet Archive headers", () => {
  it("are the S3 keys and the login cookies, and only for archive.org", () => {
    const signed = { Authorization: "LOW AK:SK", Cookie: "logged-in-user=u; logged-in-sig=s" };
    assert.deepEqual(authHeadersFor("https://archive.org/metadata/x", SESSION), signed);
    assert.deepEqual(authHeadersFor("https://ia800.us.archive.org/1/items/x", SESSION), signed);
    assert.deepEqual(authHeadersFor("https://s3.us.archive.org/?check_limit=1", SESSION) /* any archive.org subdomain */, signed);
    assert.deepEqual(authHeadersFor(ELSEWHERE, SESSION), {});
    assert.deepEqual(authHeadersFor("https://raw.githubusercontent.com/x/dats/main/a.xml", SESSION), {});
    // `archive.org.example.test` is not archive.org, and a suffix test that forgot the dot would
    // send the keys to whoever registered it.
    assert.deepEqual(authHeadersFor("https://archive.org.example.test/x", SESSION), {});
    assert.deepEqual(authHeadersFor("https://notarchive.org/x", SESSION), {});
    assert.deepEqual(authHeadersFor("not a url", SESSION), {});
    assert.deepEqual(authHeadersFor("https://archive.org/x", null), {});
  });
});

describe("signing in", () => {
  it("sends nothing and signs in to nothing without an account, or with half of one", async () => {
    for (const account of [{}, { email: "" }, { email: EMAIL }, { password: PASSWORD }]) {
      forgetArchiveSessions();
      const archive = new FakeArchive();
      const host = hostWith(archive, account);
      assert.deepEqual(await archiveAuthHeaders(host, "https://archive.org/x"), {});
      await new ArchiveOrgProvider(host).search("Alpha").catch(() => undefined);
      assert.equal(archive.logins, 0);
      for (const request of everything(host)) {
        assert.equal(request.headers?.Authorization, undefined);
        assert.equal(request.headers?.Cookie, undefined);
      }
    }
  });

  it("exchanges the email and password once, then signs every archive.org read with keys and cookies", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    const provider = new ArchiveOrgProvider(host);
    await provider.search("Alpha");
    await provider.search("Beta");

    assert.equal(archive.logins, 1, "one login per instance, not one per request");
    const login = host.requests.find((request) => request.url === LOGIN_URL)!;
    assert.equal(login.method, "POST");
    assert.equal(login.headers?.["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(login.body, "email=collector%40example.test&password=correct%20horse");

    const reads = host.requests.filter((request) => request.url.startsWith("https://archive.org/advancedsearch.php"));
    assert.ok(reads.length >= 2);
    for (const read of reads) {
      assert.equal(read.headers?.Authorization, "LOW AK1:SK1");
      // The value before the first `;`: the login appends cookie attributes, which are not sent.
      assert.equal(read.headers?.Cookie, "logged-in-user=collector%40example.test; logged-in-sig=SIG1");
    }
    // The password goes in the login's body and nowhere else.
    for (const request of everything(host)) {
      if (request.url === LOGIN_URL) continue;
      assert.ok(!JSON.stringify(request).includes(PASSWORD), `${request.url} carried the password`);
    }
  });

  it("downloads a restricted file the plugin checks, which needs the keys and the cookies", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    const result = await new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "game.zip");
    assert.equal(result.size, 4);
    assert.equal(host.cached[0]!.headers?.Authorization, "LOW AK1:SK1");
  });

  it("never signs a request to another host, and does not sign in for one", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    assert.deepEqual(await archiveAuthHeaders(host, ELSEWHERE), {});
    await new BlobStore(host, LIBRARY_KEY).fetch(ELSEWHERE, "metadata.zip");
    assert.equal(archive.logins, 0, "a LaunchBox download must not cost a login");
    assert.equal(host.cached[0]!.headers, undefined);
  });

  it("signs in again once when a stale session is refused, and uses the new keys", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    let clock = 1_000_000;
    mock.method(Date, "now", () => clock);
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await blobs.fetch(RESTRICTED, "a.zip");
    assert.equal(archive.logins, 1);

    // The Internet Archive revokes the keys; the session is old enough to be worth replacing.
    archive.revokeAll();
    clock += RELOGIN_MIN_AGE_MS + 1;
    const again = await blobs.fetch(RESTRICTED, "b.zip");
    assert.equal(again.size, 4);
    assert.equal(archive.logins, 2);
    assert.equal(host.cached.slice(-1)[0]!.headers?.Authorization, "LOW AK2:SK2");
    assert.equal(accountNote(), null, "a recovered refusal is not worth reporting");
  });

  it("goes without the account, and says why, when a fresh session is refused", async () => {
    // A 401 straight after a login means this account cannot open the item; signing in again for
    // every such file would be a login storm, so it retries once without the account.
    const archive = new FakeArchive();
    archive.forbidden.add(RESTRICTED);
    const host = hostWith(archive);
    await assert.rejects(new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "a.zip"), /HTTP 401/);
    assert.equal(archive.logins, 1);
    const last = host.cached.slice(-1)[0]!;
    assert.equal(last.headers?.Authorization, undefined, "the last attempt goes without the account");
    assert.match(accountNote() ?? "", /refused a signed-in request \(401\).*without the account/);
    assert.ok(logged.some((line) => line.includes("refused a signed-in request")));
  });

  it("also recovers on the metadata path, where a refusal is an answer rather than an error", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    let clock = 5_000_000;
    mock.method(Date, "now", () => clock);
    const url = searchUrl(gameQuery("Alpha"), 10);
    const provider = new ArchiveOrgProvider(host);
    await provider.search("Alpha");
    archive.revokeAll();
    // The search endpoint now refuses the revoked keys.
    const original = archive.answer;
    archive.answer = (request) =>
      request.url === url && request.headers?.Authorization === "LOW AK1:SK1" ? { status: 403, body: "no" } : original(request);
    const host2 = new MemoryHost({ respond: (request) => archive.answer(request) });
    host2.settings.get = () => ({ archiveOrgUsername: EMAIL });
    host2.secrets.set(PASSWORD_SECRET, PASSWORD);
    clock += RELOGIN_MIN_AGE_MS + 1;
    await new ArchiveOrgProvider(host2).search("Alpha");
    assert.equal(archive.logins, 2);
    const searches = host2.requests.filter((request) => request.url === url);
    assert.deepEqual(
      searches.map((request) => request.headers?.Authorization),
      ["LOW AK1:SK1", "LOW AK2:SK2"],
    );
  });

  it("goes without the account when the login cannot be reached, and tries again later", async () => {
    const archive = new FakeArchive();
    archive.loginThrows = true;
    const host = hostWith(archive);
    let clock = 9_000_000;
    mock.method(Date, "now", () => clock);
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await blobs.fetch(PUBLIC, "a.zip");
    await blobs.fetch(PUBLIC, "b.zip");
    const loginAttempts = () => host.requests.filter((request) => request.url === LOGIN_URL).length;
    assert.equal(loginAttempts(), 1, "a failed login is remembered, not retried per request");
    for (const request of host.cached) assert.equal(request.headers?.Authorization, undefined);

    archive.loginThrows = false;
    clock += SIGN_IN_BACKOFF_MS[0]! + 1;
    await blobs.fetch(PUBLIC, "c.zip");
    assert.equal(loginAttempts(), 2);
    assert.equal(host.cached.slice(-1)[0]!.headers?.Authorization, "LOW AK1:SK1");
  });

  it("signs in again after the password changes", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    await new BlobStore(host, LIBRARY_KEY).fetch(PUBLIC, "a.zip");
    const changed = hostWith(archive, { email: EMAIL, password: "a new one" });
    await new BlobStore(changed, LIBRARY_KEY).fetch(PUBLIC, "b.zip");
    assert.equal(archive.logins, 2);
    assert.equal(changed.cached[0]!.headers?.Authorization, undefined, "the new password is wrong at the fake");
  });

  it("reports whether an account is recorded, and never its value", async () => {
    const archive = new FakeArchive();
    assert.deepEqual(await accountState(hostWith(archive, {})), { username: false, password: false });
    assert.deepEqual(await accountState(hostWith(archive)), { username: true, password: true });
    assert.deepEqual(await accountState(hostWith(archive, { password: PASSWORD })), { username: false, password: true });
  });
});

describe("a sign-in that is slow or fails", () => {
  /** A job's call: its deadline, and a pause that moves the test clock instead of spinning. */
  function asJob(host: MemoryHost, clock: { now: number }, deadlineMs = 60 * 60_000): void {
    bindCall(host, { deadlineAt: clock.now + deadlineMs, viewer: false, pause: (ms) => void (clock.now += ms) });
  }
  const loginRequests = (host: MemoryHost) => host.requests.filter((request) => request.url === LOGIN_URL);

  it("gives a job's sign-in the time a slow Internet Archive needs", async () => {
    // Live: the login timed out twice against a 4 s limit while a job had hours left.
    const archive = new FakeArchive();
    archive.loginTakesMs = 6_000;
    const host = hostWith(archive);
    const clock = { now: 20_000_000 };
    mock.method(Date, "now", () => clock.now);
    asJob(host, clock);
    const result = await new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "game.zip");
    assert.equal(result.size, 4);
    assert.equal(archive.logins, 1);
    assert.ok((loginRequests(host)[0]!.timeoutMs ?? 0) >= 20_000);
  });

  it("keeps a viewer call's sign-in inside its deadline", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    const clock = { now: 21_000_000 };
    mock.method(Date, "now", () => clock.now);
    bindCall(host, { deadlineAt: clock.now + 12_000, viewer: true });
    await archiveAuthHeaders(host, PUBLIC);
    const timeout = loginRequests(host)[0]!.timeoutMs ?? 0;
    assert.ok(timeout > 0 && timeout <= 6_000, `a viewer sign-in asked for ${timeout} ms`);
  });

  it("tries a sign-in that did not complete again after seconds, not ten minutes", async () => {
    const archive = new FakeArchive();
    archive.loginFailures = 1;
    const host = hostWith(archive);
    const clock = { now: 22_000_000 };
    mock.method(Date, "now", () => clock.now);
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await blobs.fetch(PUBLIC, "a.zip");
    await blobs.fetch(PUBLIC, "b.zip");
    assert.equal(loginRequests(host).length, 1, "not one login per request while it backs off");
    clock.now += SIGN_IN_BACKOFF_MS[0]! + 1;
    await blobs.fetch(PUBLIC, "c.zip");
    assert.ok(SIGN_IN_BACKOFF_MS[0]! <= 10_000);
    assert.equal(host.cached.slice(-1)[0]!.headers?.Authorization, "LOW AK1:SK1");
  });

  it("waits longer after each failure in a row, and resets after a success", async () => {
    const archive = new FakeArchive();
    archive.loginThrows = true;
    const host = hostWith(archive);
    const clock = { now: 23_000_000 };
    mock.method(Date, "now", () => clock.now);
    await archiveAuthHeaders(host, PUBLIC);
    clock.now += SIGN_IN_BACKOFF_MS[0]! + 1;
    await archiveAuthHeaders(host, PUBLIC);
    assert.equal(loginRequests(host).length, 2);
    clock.now += SIGN_IN_BACKOFF_MS[0]! + 1;
    await archiveAuthHeaders(host, PUBLIC);
    assert.equal(loginRequests(host).length, 2, "the second wait is longer than the first");
    clock.now += SIGN_IN_BACKOFF_MS[1]!;
    archive.loginThrows = false;
    assert.equal((await archiveAuthHeaders(host, PUBLIC)).Authorization, "LOW AK1:SK1");
  });

  it("remembers a refused password for ten minutes, since it will not fix itself", async () => {
    const host = hostWith(new FakeArchive(), { email: EMAIL, password: "wrong" });
    const clock = { now: 24_000_000 };
    mock.method(Date, "now", () => clock.now);
    await archiveAuthHeaders(host, PUBLIC);
    clock.now += SIGN_IN_BACKOFF_MS[SIGN_IN_BACKOFF_MS.length - 1]! + 1;
    await archiveAuthHeaders(host, PUBLIC);
    assert.equal(loginRequests(host).length, 1);
    clock.now += REFUSED_RETRY_MS;
    await archiveAuthHeaders(host, PUBLIC);
    assert.equal(loginRequests(host).length, 2);
  });

  it("says on the Test button that the password was refused, and forgets it once another is saved", async () => {
    const host = hostWith(new FakeArchive(), { email: EMAIL, password: "wrong" });
    configure({ host });
    await markBuildStarted(host.kv);
    const pressed = async (): Promise<string> => bodyOf(await dispatch({ method: "POST", path: "/ether/test", body: {} })).message;
    assert.doesNotMatch(await pressed(), /refused/, "nothing is known before a sign-in was tried");
    await archiveAuthHeaders(host, PUBLIC);
    assert.equal(await pressed(), "Working, but the Internet Archive refused your sign-in. Check the email and password.");
    host.secrets.set("archiveOrgPassword", PASSWORD);
    assert.doesNotMatch(await pressed(), /refused/);
  });

  it("signs in again, waiting seconds, when a job's item needs the account", async () => {
    const archive = new FakeArchive();
    archive.loginFailures = 2;
    const host = hostWith(archive);
    const clock = { now: 25_000_000 };
    mock.method(Date, "now", () => clock.now);
    asJob(host, clock);
    const result = await new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "game.zip");
    assert.equal(result.size, 4);
    assert.equal(loginRequests(host).length, 3);
    assert.equal(host.cached.slice(-1)[0]!.headers?.Authorization, "LOW AK1:SK1");
  });

  it("signs in again for a job's restricted item even inside the backoff", async () => {
    const archive = new FakeArchive();
    archive.loginFailures = 1;
    const host = hostWith(archive);
    const clock = { now: 26_000_000 };
    mock.method(Date, "now", () => clock.now);
    await archiveAuthHeaders(host, PUBLIC); // fails, and backs off
    asJob(host, clock);
    const result = await new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "game.zip");
    assert.equal(result.size, 4);
  });

  it("does not take a refusal while the sign-in is failing as the item being restricted", async () => {
    const archive = new FakeArchive();
    archive.loginThrows = true;
    const host = hostWith(archive);
    const clock = { now: 27_000_000 };
    mock.method(Date, "now", () => clock.now);
    asJob(host, clock, 60_000);
    const caught = await new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "game.zip").then(
      () => null,
      (error: unknown) => error,
    );
    assert.ok(caught instanceof Error);
    assert.equal(refusalInError(caught), null, "not a 401 the item answered");
    assert.match(caught.message, /sign-in/);
    assert.ok(!caught.message.includes(PASSWORD));
    await noteRefusal(host.kv, RESTRICTED, caught);
    assert.ok(!(await restrictedItems(host.kv)).has("members-only"));
    assert.ok(loginRequests(host).length >= 2, "the job tried to sign in again");
    assert.ok(clock.now <= 27_000_000 + 60_000, "and stayed inside its deadline");
  });

  it("gives a job's restricted stream a session after a retry", async () => {
    const archive = new FakeArchive();
    archive.loginFailures = 1;
    const host = hostWith(archive);
    const clock = { now: 28_000_000 };
    mock.method(Date, "now", () => clock.now);
    asJob(host, clock);
    assert.equal(await sessionForSources(host), null, "an ordinary call does not insist");
    assert.equal((await sessionForSources(host, Date.now, { insist: true }))?.access, "AK1");
  });

  it("leaves it for a minute after a login refused for being one too many, which is no wrong password", async () => {
    let limited = true;
    const archive = new FakeArchive();
    const host = new MemoryHost({ respond: (request) => (request.url === LOGIN_URL && limited ? { status: 429, body: "<html>" } : archive.answer(request)) });
    host.settings.get = () => ({ archiveOrgUsername: EMAIL });
    host.secrets.set(PASSWORD_SECRET, PASSWORD);
    const clock = { now: 29_000_000 };
    mock.method(Date, "now", () => clock.now);
    asJob(host, clock);
    for (let times = 0; times < 3; times += 1) assert.equal(await sessionForSources(host, Date.now, { insist: true }), null);
    assert.equal(loginRequests(host).length, 1);
    assert.equal(await accountRefused(host), false);
    limited = false;
    clock.now += LIMITED_RETRY_MS;
    assert.equal((await sessionForSources(host, Date.now, { insist: true }))?.access, "AK1");
  });
});

describe("the account setup step", () => {
  quickClock();

  async function setupDetail(host: MemoryHost): Promise<{ ok: boolean; detail: string }> {
    configure({ host });
    const response = await dispatch({ method: "POST", path: "/ether/v1/setup/account/test", body: {} });
    const body = bodyOf(response) as { ok: boolean; detail: string };
    for (const secret of [PASSWORD, "AK1", "SK1", "SIG1"]) {
      assert.ok(!JSON.stringify(body).includes(secret), "the setup step must not return a credential");
    }
    return body;
  }

  it("names the account when it signs in, and says what that reaches", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    const verdict = await setupDetail(host);
    assert.equal(verdict.ok, true);
    assert.match(verdict.detail, /^Signed in as collector@example\.test\./);
    assert.match(verdict.detail, /limited to signed-in users now work/);
    assert.match(verdict.detail, /To stream from the Internet Archive, Ether gets your account's sign-in cookies/);
    assert.match(verdict.detail, /never your password/);
    assert.match(verdict.detail, /keeps a copy in its database/);
    // The check used the keys the login issued, not the password.
    const check = host.requests.find((request) => request.url === CHECK_URL)!;
    assert.equal(check.headers?.Authorization, "LOW AK1:SK1");
    // And the session is kept: the next download needs no second login.
    await new BlobStore(host, LIBRARY_KEY).fetch(RESTRICTED, "a.zip");
    assert.equal(archive.logins, 1);
  });

  it("says the password is wrong", async () => {
    const verdict = await setupDetail(hostWith(new FakeArchive(), { email: EMAIL, password: "nope" }));
    assert.deepEqual(verdict, { ok: false, detail: "Wrong password for collector@example.test." });
  });

  it("says there is no account for that email", async () => {
    const verdict = await setupDetail(hostWith(new FakeArchive(), { email: "someone@example.test", password: PASSWORD }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail, /no Internet Archive account for someone@example\.test/);
  });

  it("passes on another refusal reason without inventing one", async () => {
    const archive = new FakeArchive();
    archive.loginReason = "account_locked";
    const verdict = await setupDetail(hostWith(archive));
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail, /refused the sign-in for collector@example\.test \(account_locked\)/);
  });

  it("says it couldn't reach the Internet Archive", async () => {
    const archive = new FakeArchive();
    archive.loginThrows = true;
    const verdict = await setupDetail(hostWith(archive));
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail, /^Couldn't reach the Internet Archive/);
  });

  it("fails when whoami refuses the issued keys twice, two seconds apart", async () => {
    const archive = new FakeArchive();
    archive.checkEchoesKey = false;
    const host = hostWith(archive);
    const verdict = await setupDetail(host);
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail, /refused the access keys it issued/);
    assert.equal(host.requests.filter((request) => request.url === CHECK_URL).length, 2, "one retry");
  });

  it("checks the keys alone, without the session cookie", async () => {
    const host = hostWith(new FakeArchive());
    await setupDetail(host);
    const check = host.requests.find((request) => request.url === CHECK_URL)!;
    assert.equal(check.headers?.Cookie, undefined);
  });

  it("passes with no account, and says what that leaves out", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive, {});
    const verdict = await setupDetail(host);
    assert.equal(verdict.ok, true);
    assert.match(verdict.detail, /^No account saved\. Public items download without one/);
    assert.equal(host.requests.length, 0);
  });

  it("is verified by the verdict function too, which the Test button never calls", async () => {
    // `/ether/test` has no promoted deadline, so it reports the account as configured only.
    const archive = new FakeArchive();
    const host = hostWith(archive);
    configure({ host });
    await dispatch({ method: "POST", path: "/ether/test", body: {} });
    assert.equal(archive.logins, 0);
    assert.equal((await verifyAccount(host)).signedIn, true);
  });
});
