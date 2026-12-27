// Sources Ether fetches itself, and items only signed-in users may download (ADR-0031).
//
// A `range` URL or a container volume's URL is fetched by Ether, not by this plugin, so the
// account's keys and cookies have to travel in the source's `headers` — for archive.org only, and
// only when the operator signed in. `http.hash` cannot carry them at all, so an item the Internet
// Archive limits to signed-in users is downloaded through the plugin instead; with no account it is
// passed over with a reason that says so.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { MemoryHost, type FakeAnswer } from "../src/testing/memory-host.ts";
import type { HostFetchRequest } from "../src/host.ts";
import {
  LOGIN_URL,
  PASSWORD_SECRET,
  SIGNED_SESSION_MAX_AGE_MS,
  SIGNED_SOURCE_TTL_MS,
  forgetArchiveSessions,
  sessionForSources,
  signSource,
  type ArchiveSession,
} from "../src/sources/archive-account.ts";
import {
  RESTRICTED_KEY,
  identifierOf,
  isRestrictedMetadata,
  noteRestriction,
  restrictedItems,
} from "../src/sources/restricted.ts";
import { answerFromLocal, resolveItem } from "../src/intake/resolve.ts";
import { ArchiveOrgProvider, type Candidate } from "../src/providers/archiveorg.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { sha1 } from "../src/testing/digest.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import type { PlayableSource } from "../src/sources/verify.ts";

const EMAIL = "collector@example.test";
const PASSWORD = "correct horse";
const ROM = utf8Encode("a restricted disc image, in miniature");
const PART = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: ROM.length };
const OPEN_URL = "https://archive.org/download/open-item/game.bin";
const MEMBERS_URL = "https://archive.org/download/members-only/game.bin";
const ELSEWHERE_URL = "https://files.example.test/roms/game.bin";
const SESSION: ArchiveSession = { access: "AK", secret: "SK", cookie: "logged-in-user=u; logged-in-sig=s", obtainedAt: 0 };
const SIGNED = { Authorization: "LOW AK:SK", Cookie: "logged-in-user=u; logged-in-sig=s" };

/** A fake archive.org: one login per call, a members-only file that needs the keys it issued. */
class FakeArchive {
  logins = 0;
  loginFails = false;
  answer = (request: HostFetchRequest): FakeAnswer | undefined => {
    if (request.url === LOGIN_URL) {
      this.logins += 1;
      if (this.loginFails) return { status: 200, body: JSON.stringify({ success: false, values: { reason: "account_bad_password" } }) };
      const n = this.logins;
      return {
        status: 200,
        body: JSON.stringify({
          success: true,
          values: { s3: { access: `AK${n}`, secret: `SK${n}` }, cookies: { "logged-in-user": "collector", "logged-in-sig": `SIG${n}` } },
        }),
      };
    }
    if (request.url === MEMBERS_URL) {
      const signed = (request.headers?.Authorization ?? "").startsWith("LOW AK");
      return signed ? { status: 200, body: ROM } : { status: 401, body: "unauthorized" };
    }
    if (request.url === OPEN_URL || request.url === ELSEWHERE_URL) return { status: 200, body: ROM };
    return undefined;
  };
}

function hostWith(archive: FakeArchive, signedIn = true): MemoryHost {
  const host = new MemoryHost({ respond: archive.answer });
  if (signedIn) {
    host.settings.get = () => ({ archiveOrgUsername: EMAIL });
    host.secrets.set(PASSWORD_SECRET, PASSWORD);
  }
  return host;
}

function candidate(url: string, identifier: string, digests: { sha1?: string; size?: number | null } = {}): Candidate {
  return { url, name: "game.bin", identifier, size: digests.size ?? null, sha1: digests.sha1 ?? "", md5: "", crc32: "" };
}

function provider(candidates: Candidate[], byDigest: Candidate | null = null): ArchiveOrgProvider {
  return {
    candidates: async () => candidates,
    verified: async () => byDigest,
    wrappers: async () => [],
  } as unknown as ArchiveOrgProvider;
}

/** Count `http.hash` calls, answering a match, so a test can tell whether the tier ran. */
function countHashes(host: MemoryHost, answer: (request: { url: string; headers?: Record<string, string> }) => { size: number; sha1: string } | null = () => ({ size: ROM.length, sha1: sha1(ROM) })): { calls: string[]; headers: Array<Record<string, string> | undefined> } {
  const seen = { calls: [] as string[], headers: [] as Array<Record<string, string> | undefined> };
  host.http.hash = async (request) => {
    seen.calls.push(request.url);
    seen.headers.push(request.headers);
    const found = answer(request);
    if (found === null) throw new Error("http.hash: HTTP 401");
    return found;
  };
  return seen;
}

beforeEach(() => {
  forgetArchiveSessions();
  mock.method(console, "log", () => undefined);
});

afterEach(() => {
  mock.restoreAll();
});

describe("a source Ether fetches itself", () => {
  const range: PlayableSource = { id: "r", origin: "stream", pattern: "range", mime: "application/octet-stream", url: MEMBERS_URL };

  it("carries the keys and cookies on an archive.org URL, with an expiry", () => {
    const now = 1_700_000_000_000;
    const signed = signSource(range, SESSION, { now: () => now });
    assert.deepEqual(signed.headers, SIGNED);
    assert.equal(signed.expiresAt, Math.floor((now + SIGNED_SOURCE_TTL_MS) / 1000));
    // A subdomain is archive.org's too: the download redirects there.
    assert.deepEqual(signSource({ ...range, url: "https://ia800.us.archive.org/1/items/x/game.bin" }, SESSION).headers, SIGNED);
    assert.equal(range.headers, undefined, "the source passed in is not changed");
  });

  it("carries nothing to any other host, nor without a session", () => {
    for (const url of [ELSEWHERE_URL, "https://archive.org.example.test/download/x/game.bin", "https://notarchive.org/x"]) {
      const out = signSource({ ...range, url }, SESSION);
      assert.equal(out.headers, undefined, url);
      assert.equal(out.expiresAt, undefined, url);
    }
    assert.deepEqual(signSource(range, null), range);
    const blob: PlayableSource = { id: "b", origin: "verified", pattern: "download", mime: "x", blobRef: "blob:abc", size: 3 };
    assert.deepEqual(signSource(blob, SESSION), blob);
  });

  it("signs each container volume on archive.org, which Ether reads instead of the source's headers", () => {
    const container: PlayableSource = {
      id: "c",
      origin: "stream",
      pattern: "container",
      mime: "x",
      container: {
        format: "",
        volumes: [
          { url: "https://archive.org/download/members-only/set.zip", size: 10 },
          { url: ELSEWHERE_URL, size: 10 },
          { blobRef: "blob:abc", size: 10 },
        ],
      },
    };
    const signed = signSource(container, SESSION);
    assert.deepEqual(signed.container?.volumes[0]?.headers, SIGNED);
    assert.equal(signed.container?.volumes[1]?.headers, undefined);
    assert.equal(signed.container?.volumes[2]?.headers, undefined);
    assert.equal(signed.headers, undefined, "a container has no URL of its own");
    assert.ok(signed.expiresAt !== undefined);
  });

  it("is left unsigned rather than carry the password, or anything Ether would expand as a secret", () => {
    // Ether refuses a whole answer whose header contains a declared secret's raw value
    // (`validateNoRawSecretsInHeaders`), and expands `{secret:…}` in any header value.
    assert.equal(signSource(range, { ...SESSION, secret: "xxhunter2xx" }, { password: "hunter2" }).headers, undefined);
    assert.equal(signSource(range, { ...SESSION, cookie: "logged-in-sig={secret:x}" }).headers, undefined);
  });
});

describe("resolving with an account", () => {
  it("hands Ether a signed range source for an archive.org file it streams", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    const huge = { ...PART, size: 4 * 1024 ** 3 };
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([], candidate(OPEN_URL, "open-item", { sha1: PART.sha1, size: huge.size })), {
      title: "Game",
      parts: [huge],
    }, { downloadLimit: 32 * 1024 * 1024 });
    const source = answer.sources[0]!;
    assert.equal(source.pattern, "range", answer.reasons.join(" | "));
    assert.equal(source.headers?.Authorization, "LOW AK1:SK1");
    assert.equal(source.headers?.Cookie, "logged-in-user=collector; logged-in-sig=SIG1");
    assert.ok(source.expiresAt !== undefined && source.expiresAt * 1000 <= Date.now() + SIGNED_SOURCE_TTL_MS);
  });

  it("signs nothing for another host, and nothing at all without an account", async () => {
    const elsewhere = await resolveItem(
      hostWith(new FakeArchive()),
      new BlobStore(new MemoryHost(), LIBRARY_KEY),
      provider([], candidate(ELSEWHERE_URL, "mirror", { sha1: PART.sha1, size: 4 * 1024 ** 3 })),
      { title: "Game", parts: [{ ...PART, size: 4 * 1024 ** 3 }] },
    );
    assert.equal(elsewhere.sources[0]?.url, ELSEWHERE_URL);
    assert.equal(elsewhere.sources[0]?.headers, undefined);

    forgetArchiveSessions();
    const archive = new FakeArchive();
    const host = hostWith(archive, false);
    const anonymous = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([], candidate(OPEN_URL, "open-item", { sha1: PART.sha1, size: 4 * 1024 ** 3 })), {
      title: "Game",
      parts: [{ ...PART, size: 4 * 1024 ** 3 }],
    });
    assert.equal(anonymous.sources[0]?.headers, undefined);
    assert.equal(anonymous.sources[0]?.expiresAt, undefined);
    assert.equal(archive.logins, 0);
  });
});

describe("an item only signed-in users may download", () => {
  it("is learnt from the metadata the provider already reads, and forgotten when it changes", async () => {
    assert.equal(isRestrictedMetadata({ metadata: { "access-restricted-item": "true" } }), true);
    assert.equal(isRestrictedMetadata({ metadata: { collection: ["redump", "loggedin"] } }), true);
    assert.equal(isRestrictedMetadata({ metadata: { collection: "loggedin" } }), true);
    assert.equal(isRestrictedMetadata({ metadata: { collection: ["redump"] } }), false);
    assert.equal(isRestrictedMetadata(null), false);

    let restricted = true;
    const host = new MemoryHost({
      respond: (request) =>
        request.url.startsWith("https://archive.org/metadata/rr-example-playstation-j")
          ? { status: 200, body: JSON.stringify({ metadata: restricted ? { "access-restricted-item": "true", collection: ["loggedin"] } : {}, files: [] }) }
          : undefined,
    });
    await new ArchiveOrgProvider(host).files("rr-example-playstation-j");
    assert.ok((await restrictedItems(host.kv)).has("rr-example-playstation-j"));
    restricted = false;
    await noteRestriction(host.kv, "rr-example-playstation-j", false);
    assert.equal((await restrictedItems(host.kv)).has("rr-example-playstation-j"), false);
    assert.equal(identifierOf("https://archive.org/download/rr-example-playstation-j/Game%20(Japan).zip"), "rr-example-playstation-j");
    assert.equal(identifierOf(ELSEWHERE_URL), null);
  });

  it("is hashed by the host with the account's headers (v0.3.17's http.hash headers, ether#660/#688)", async () => {
    const host = hostWith(new FakeArchive());
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["members-only"]));
    const hashes = countHashes(host);
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([candidate(MEMBERS_URL, "members-only")]), {
      title: "Game",
      parts: [PART],
    });
    assert.equal(hashes.calls.length, 1, answer.reasons.join(" | "));
    assert.equal(hashes.headers[0]?.Authorization, "LOW AK1:SK1", "signed with the account");
    assert.ok(answer.sources.length > 0, answer.reasons.join(" | "));
  });

  it("is downloaded through the plugin with the account when the signed hash is refused", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["members-only"]));
    // A host that drops the headers (v0.3.16) reads a 401: the hash is unavailable, not a mismatch.
    const hashes = countHashes(host, () => null);

    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([candidate(MEMBERS_URL, "members-only")]), {
      title: "Game",
      parts: [PART],
    });

    assert.ok(hashes.calls.length >= 1, "the signed hash was tried first");
    const source = answer.sources[0]!;
    assert.equal(source.pattern, "download", answer.reasons.join(" | "));
    assert.ok(source.blobRef !== undefined, "verified by downloading it");
    const download = host.cached.find((request) => request.url === MEMBERS_URL)!;
    assert.equal(download.headers?.Authorization, "LOW AK1:SK1");
  });

  it("is still hashed by the host when it is not restricted", async () => {
    const host = hostWith(new FakeArchive());
    const hashes = countHashes(host);
    await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([candidate(OPEN_URL, "open-item")]), { title: "Game", parts: [PART] });
    assert.deepEqual(hashes.calls, [OPEN_URL]);
  });

  it("is downloaded, not streamed, when the provider's digest matches and it fits", async () => {
    const host = hostWith(new FakeArchive());
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["members-only"]));
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([], candidate(MEMBERS_URL, "members-only", { sha1: PART.sha1, size: ROM.length })), {
      title: "Game",
      parts: [PART],
    });
    assert.equal(answer.sources[0]?.pattern, "download", answer.reasons.join(" | "));
    assert.ok(answer.sources[0]?.blobRef !== undefined);
  });

  it("says it needs an Internet Archive account when none is saved, and fetches nothing", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive, false);
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["members-only"]));
    const hashes = countHashes(host);

    const answer = await resolveItem(
      host,
      new BlobStore(host, LIBRARY_KEY),
      provider([candidate(MEMBERS_URL, "members-only")], candidate(MEMBERS_URL, "members-only", { sha1: PART.sha1, size: 4 * 1024 ** 3 })),
      { title: "Game", parts: [PART] },
    );

    assert.equal(answer.sources.length, 0);
    assert.deepEqual(hashes.calls, []);
    assert.equal(host.cached.length, 0, "nothing downloaded into a 401");
    assert.ok(
      answer.reasons.some((reason) => /members-only\/game\.bin: the Internet Archive limits this item to signed-in users, and no Internet Archive account is saved/.test(reason)),
      answer.reasons.join(" | "),
    );
  });

  it("says the sign-in failed when the saved account cannot sign in", async () => {
    const archive = new FakeArchive();
    archive.loginFails = true;
    const host = hostWith(archive);
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["members-only"]));
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider([candidate(MEMBERS_URL, "members-only")]), { title: "Game", parts: [PART] });
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.reasons.some((reason) => /the saved account could not sign in \(.*account_bad_password/.test(reason)), answer.reasons.join(" | "));
  });

  it("answers a playback request with the reason instead of a job that could only fail", async () => {
    const request = { title: "Game (Japan)", parts: [PART], platformSlug: "psx" };
    /** A host whose psx index holds one 64 MiB archive: more than a playback call may check. */
    const indexedHost = async (options: { restricted: boolean; account: boolean }): Promise<MemoryHost> => {
      const host = hostWith(new FakeArchive(), options.account);
      await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("psx", [
        { identifier: "members-only", files: [{ name: "Game (Japan).zip", size: 64 * 1024 * 1024 }] },
      ]);
      if (options.restricted) await host.kv.put(RESTRICTED_KEY, JSON.stringify(["members-only"]));
      return host;
    };
    const ask = async (host: MemoryHost) => await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), request, { budgetMs: 5_000 });

    // An open item's member is streamed out of the archive for Ether to check (ADR-0032), so the
    // archive's size does not make it a job's work.
    const open = await ask(await indexedHost({ restricted: false, account: false }));
    assert.equal(open.pending, undefined);
    assert.equal(open.sources[0]?.pattern, "container", open.reasons.join(" | "));

    const refused = await ask(await indexedHost({ restricted: true, account: false }));
    assert.equal(refused.pending, undefined);
    assert.match(refused.reasons[0] ?? "", /limits this item to signed-in users, and no Internet Archive account is saved/);

    // With an account saved, it is the job's again: the job signs in to download it. The playback
    // call itself does not sign in.
    const withAccount = await indexedHost({ restricted: true, account: true });
    const deferred = await ask(withAccount);
    assert.ok(deferred.pending !== undefined, deferred.reasons.join(" | "));
    assert.equal(withAccount.requests.filter((request) => request.url === LOGIN_URL).length, 0);
  });
});

describe("a session handed to Ether", () => {
  it("is renewed once it is an hour old, so a stale one is not written into sources", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    let clock = 1_000_000;
    const now = () => clock;
    const first = await sessionForSources(host, now);
    assert.equal(first?.access, "AK1");
    clock += SIGNED_SESSION_MAX_AGE_MS - 1;
    assert.equal((await sessionForSources(host, now))?.access, "AK1");
    clock += 1;
    assert.equal((await sessionForSources(host, now))?.access, "AK2");
    assert.equal(archive.logins, 2);
  });

  it("keeps the old session when renewing fails, and does not retry at once", async () => {
    const archive = new FakeArchive();
    const host = hostWith(archive);
    let clock = 1_000_000;
    const now = () => clock;
    await sessionForSources(host, now);
    archive.loginFails = true;
    clock += SIGNED_SESSION_MAX_AGE_MS;
    assert.equal((await sessionForSources(host, now))?.access, "AK1");
    assert.equal((await sessionForSources(host, now))?.access, "AK1");
    assert.equal(archive.logins, 2, "one failed renewal, not one per resolve");
  });
});
