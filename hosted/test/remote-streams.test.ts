// Streams proved without a download (ADR-0032): what a job proved by archive.org's published digest
// is remembered and answered by playback; loose files of indexed sets answer by digest; an archive
// member is streamed with its declared digests, which Ether checks, instead of the archive being
// downloaded; and a stream that fails to open is not offered again.

import assert from "node:assert/strict";
import { zipBuild } from "../src/testing/digest.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { MemoryHost, type FakeAnswer } from "../src/testing/memory-host.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { LOGIN_URL, PASSWORD_SECRET, forgetArchiveSessions, sessionForSources } from "../src/sources/archive-account.ts";
import { RESTRICTED_KEY } from "../src/sources/restricted.ts";
import { ONE_GAME_SLACK_BYTES, STREAM_MEMBER_BYTES, oneGameArchive, answerFromLocal, prepare, resolveItem, type ResolveRequest } from "../src/intake/resolve.ts";
import { fetchedByJob } from "../src/limits.ts";
import type { ArchiveOrgProvider, Candidate } from "../src/providers/archiveorg.ts";
import { CollectionIndexer, loosesOf } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { FETCH_TIMEOUT_MS, ONE_HASH_BYTES } from "../src/sources/declared.ts";
import { DEFAULT_OWNER_LIMITS, HOST_DEFAULT_CEILINGS, overOwnerLimits, ownerLimits } from "../src/limits.ts";
import { prepareLeaseMs, toPart } from "../src/routes/kinds.ts";
import { gameHints } from "../src/intake/items.ts";
import {
  FAILED_HOLD_MS,
  OFFER_WINDOW_MS,
  REMOTE_TTL_MS,
  SHARD_ENTRIES,
  failedStreamUrl,
  forgetUnfetched,
  knownAbsent,
  noteAbsent,
  noteOffered,
  noteUnfetched,
  passedBy,
  rememberRemote,
  shardKey,
  shardOfSha1,
  streamGate,
  type RemoteRecord,
} from "../src/sources/remote-streams.ts";
import { RETRY_WAITS_MS } from "../src/sources/retry-wait.ts";
import type { PlaybackProvider } from "../src/providers/registry.ts";

const SHA1 = "0123456789abcdef0123456789abcdef01234567";
const BIG = 9 * 1024 ** 3;
const PART = { rom: "Game (USA).iso", sha1: SHA1, crc32: "89abcdef", size: BIG };
const URL_A = "https://archive.org/download/loose-isos/Game%20(USA).iso";
const URL_B = "https://archive.org/download/other-isos/Game%20(USA).iso";
const T0 = Date.parse("2026-11-21T00:00:00Z");
const REQUEST = { title: "Game (USA)", parts: [PART], platformSlug: "gamecube" };

function record(overrides: Partial<RemoteRecord> = {}): RemoteRecord {
  return { url: URL_A, size: BIG, identifier: "loose-isos", name: "Game (USA).iso", how: "sha1", at: T0, ...overrides };
}

async function play(host: MemoryHost, at: number, request: ResolveRequest = REQUEST) {
  return await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), request, { budgetMs: 5_000, now: () => new Date(at) });
}

/** A provider whose digest search finds `byDigest`, for the job's tier 3. */
function provider(byDigest: Candidate | null): ArchiveOrgProvider {
  return { candidates: async () => [], verified: async () => byDigest, wrappers: async () => [] } as unknown as ArchiveOrgProvider;
}

function candidate(url: string, identifier: string): Candidate {
  return { url, name: "Game (USA).iso", identifier, size: BIG, sha1: SHA1, md5: "", crc32: "" };
}

/** A fake archive.org login, so a session can be held. */
function loginAnswer(request: HostFetchRequest): FakeAnswer | undefined {
  if (request.url !== LOGIN_URL) return undefined;
  return {
    status: 200,
    body: JSON.stringify({ success: true, values: { s3: { access: "AK1", secret: "SK1" }, cookies: { "logged-in-user": "u", "logged-in-sig": "s" } } }),
  };
}

function accountHost(): MemoryHost {
  const host = new MemoryHost({ respond: loginAnswer });
  host.settings.get = () => ({ archiveOrgUsername: "collector@example.test" });
  host.secrets.set(PASSWORD_SECRET, "correct horse");
  return host;
}

beforeEach(() => {
  forgetArchiveSessions();
  mock.method(console, "log", () => undefined);
});
afterEach(() => mock.restoreAll());

describe("a file the job proved by a published digest (part A)", () => {
  it("is remembered by the job and answered by the next play as a range, with nothing downloaded", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const job = await prepare(host, blobs, [provider(candidate(URL_A, "loose-isos")) as unknown as PlaybackProvider], REQUEST, {
      now: () => new Date(T0),
      streams: true,
    });
    assert.equal(job.sources[0]?.pattern, "range", job.reasons.join(" | "));
    assert.equal(job.sources[0]?.connections, 6, "read over as many connections as Ether takes (ether#896, #946)");

    const answer = await play(host, T0 + 20 * 60_000);
    const source = answer.sources[0]!;
    assert.equal(answer.pending, undefined, answer.reasons.join(" | "));
    assert.equal(source.pattern, "range");
    assert.equal(source.url, URL_A);
    assert.equal(source.size, BIG);
    assert.deepEqual(source.sha1s, [SHA1]);
    assert.deepEqual(source.crc32s, ["89abcdef"]);
    assert.equal(source.maxBytes, 16 * 1024 * 1024, "streamed, its digests checked as it goes");
    assert.equal(source.blobRef, undefined);
    assert.match(source.label ?? "", /archive\.org's published sha1; streamed from archive\.org, not downloaded/);
    assert.match(answer.reasons[0] ?? "", /does not hash it/, "the reason credits the digest, not the host");
    assert.equal(host.requests.length, 0, "a playback call fetches nothing");
  });

  it("is not asked of a host hash that cannot finish (tier 2b, ADR-0033)", async () => {
    // Ether stops `http.hash` after ten minutes (unchanged by ether#730): a 4 GiB file would be read for ten minutes
    // and thrown away on every job, so the tier is passed over and nothing is remembered.
    const host = new MemoryHost();
    let hashes = 0;
    host.http.hash = async () => {
      hashes += 1;
      return { size: BIG, sha1: SHA1 };
    };
    const named: Candidate = { ...candidate(URL_B, "other-isos"), sha1: "" };
    const p = { candidates: async () => [named], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;
    await resolveItem(host, new BlobStore(host, LIBRARY_KEY), p, REQUEST, { now: () => new Date(T0), downloadLimit: Number.POSITIVE_INFINITY });
    assert.ok(BIG > ONE_HASH_BYTES);
    assert.equal(hashes, 0);
    const answer = await play(host, T0 + 60 * 60_000);
    assert.notEqual(answer.sources[0]?.url, URL_B);
  });

  it("comes after a verified blob", async () => {
    const host = new MemoryHost();
    await rememberRemote(host.kv, SHA1, record());
    await host.kv.put(`verified:v2:${SHA1}`, JSON.stringify({ blob: "blob:" + "a".repeat(64), size: 3, at: "" }));
    // The memory host has `cache.read`, so an unknown blob reads as evicted; trust it by stubbing.
    host.cache.read = async () => new Uint8Array([1]);
    const answer = await play(host, T0 + 60_000);
    assert.equal(answer.sources[0]?.pattern, "download");
  });

  it("is ignored once older than its TTL, so the job searches again", async () => {
    const host = new MemoryHost();
    await rememberRemote(host.kv, SHA1, record());
    const answer = await play(host, T0 + REMOTE_TTL_MS + 1);
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.pending !== undefined, "with no index yet, the job is named");
  });
});

describe("a stream that failed to open", () => {
  it("is read from Ether asking again within the window, and held back", async () => {
    const host = new MemoryHost();
    await rememberRemote(host.kv, SHA1, record());
    const first = await play(host, T0 + 60_000);
    assert.equal(first.sources[0]?.url, URL_A);

    // Ether keeps a successful resolution for 15 minutes; asked again after one, the open failed.
    const second = await play(host, T0 + 60_000 + OFFER_WINDOW_MS - 1);
    assert.equal(second.sources.length, 0);
    assert.ok(second.pending !== undefined);
    assert.match(second.reasons[0] ?? "", /did not open/);
    assert.equal(await failedStreamUrl(host.kv, SHA1, T0 + 2 * 60_000), URL_A);

    // Still held later, inside the hold.
    const later = await play(host, T0 + 60 * 60_000);
    assert.equal(later.sources.length, 0);
  });

  it("is not asked about when the resolution was simply reused and expired", async () => {
    const host = new MemoryHost();
    await rememberRemote(host.kv, SHA1, record());
    await play(host, T0 + 60_000);
    const after = await play(host, T0 + 60_000 + 16 * 60_000);
    assert.equal(after.sources[0]?.url, URL_A);
  });

  it("is not remembered again by the job, which skips that URL for the hold", async () => {
    const host = new MemoryHost();
    await rememberRemote(host.kv, SHA1, record());
    await play(host, T0 + 60_000);
    await play(host, T0 + 90_000);
    assert.equal(await rememberRemote(host.kv, SHA1, record({ at: T0 + 100_000 })), false);

    const job = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), provider(candidate(URL_A, "loose-isos")), REQUEST, {
      now: () => new Date(T0 + 120_000),
      downloadLimit: Number.POSITIVE_INFINITY,
    });
    assert.equal(job.sources.length, 0);
    assert.ok(job.reasons.some((reason) => /streaming it failed moments ago/.test(reason)), job.reasons.join(" | "));

    // A different URL is a different copy, and is remembered.
    assert.equal(await rememberRemote(host.kv, SHA1, record({ url: URL_B, at: T0 + 130_000 })), true);
    // And the hold ends.
    assert.equal(await failedStreamUrl(host.kv, SHA1, T0 + 90_000 + FAILED_HOLD_MS), null);
  });
});

describe("an item only signed-in users may download", () => {
  it("is not offered from playback without a session in memory, and playback never signs in", async () => {
    const host = accountHost();
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["loose-isos"]));
    await rememberRemote(host.kv, SHA1, record());
    const answer = await play(host, T0 + 60_000);
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.reasons.some((reason) => /holds no archive\.org session/.test(reason)), answer.reasons.join(" | "));
    assert.equal(host.requests.filter((request) => request.url === LOGIN_URL).length, 0);
    // Handed to the job, which can sign in. Measured: after Ether restarted, a restricted file
    // answered 409 on every play because this said "prepared instead" and nothing was.
    assert.deepEqual(answer.pending, { platformSlug: "gamecube" });
  });

  it("says no account is saved, rather than promising the job will sign in", async () => {
    const host = new MemoryHost();
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["loose-isos"]));
    await rememberRemote(host.kv, SHA1, record());
    const answer = await play(host, T0 + 60_000);
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.reasons.some((reason) => /no archive\.org account is saved/.test(reason)), answer.reasons.join(" | "));
  });

  it("found by digest, makes the job sign in so the next play is signed", async () => {
    const host = accountHost();
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["loose-isos"]));
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "loose-isos", files: [{ name: "Game (USA).iso", size: BIG, sha1: SHA1 }] },
    ]);
    const before = await play(host, T0 + 60_000);
    assert.deepEqual(before.pending, { platformSlug: "gamecube" }, before.reasons.join(" | "));

    await prepare(host, new BlobStore(host, LIBRARY_KEY), [], REQUEST, { streams: true });
    assert.equal(host.requests.filter((request) => request.url === LOGIN_URL).length, 1, "the job signed in");

    const after = await play(host, T0 + 60_000);
    assert.equal(after.sources[0]?.headers?.Authorization, "LOW AK1:SK1", after.reasons.join(" | "));
  });

  it("is offered signed when this instance already holds a session", async () => {
    const host = accountHost();
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["loose-isos"]));
    await rememberRemote(host.kv, SHA1, record());
    assert.ok((await sessionForSources(host)) !== null);
    const logins = host.requests.length;
    const answer = await play(host, T0 + 60_000);
    const source = answer.sources[0]!;
    assert.equal(source.url, URL_A);
    assert.equal(source.headers?.Authorization, "LOW AK1:SK1");
    assert.ok(source.expiresAt !== undefined);
    assert.equal(host.requests.length, logins, "no further login");
  });
});

describe("the copies a file passes by", () => {
  const PROVEN = "https://archive.org/download/loose/x.iso";

  // Streaming the proven copy once forgot which archives were known to hold another dump, and only
  // the last one found was ever remembered.
  it("are kept when its stream is offered, remembered or found to have failed, and for more than one", async () => {
    for (const write of [
      async (host: MemoryHost) => await noteOffered(host.kv, SHA1, T0, PROVEN),
      async (host: MemoryHost) => void (await rememberRemote(host.kv, SHA1, record())),
      async (host: MemoryHost) => {
        await noteOffered(host.kv, SHA1, T0, PROVEN);
        assert.equal((await streamGate(host.kv, SHA1, T0 + 60_000)).kind, "held");
      },
    ]) {
      const host = new MemoryHost();
      await noteAbsent(host.kv, SHA1, URL_A, T0);
      await noteAbsent(host.kv, SHA1, URL_B, T0);
      await write(host);
      assert.deepEqual([await knownAbsent(host.kv, SHA1, URL_A, T0), await knownAbsent(host.kv, SHA1, URL_B, T0)], [true, true]);
    }
  });

  it("include one that could not be fetched, for a wait that grows, and never as a verdict", async () => {
    const { kv } = new MemoryHost();
    const busy = new Error("plugins: fetchToCache HTTP 503");
    assert.equal(await noteUnfetched(kv, SHA1, URL_A, busy, T0), false);
    assert.equal(await passedBy(kv, SHA1, URL_A, T0), null, "tried again at once after the first");
    await noteUnfetched(kv, SHA1, URL_A, busy, T0);
    assert.match((await passedBy(kv, SHA1, URL_A, T0)) ?? "", /failed 2 times in a row, the last with fetchToCache HTTP 503; it is tried again in 2 minutes/);
    assert.equal(await knownAbsent(kv, SHA1, URL_A, T0), false);
    assert.equal(await passedBy(kv, SHA1, URL_A, T0 + RETRY_WAITS_MS[1]!), null);
    await forgetUnfetched(kv, SHA1, URL_A);
    await noteUnfetched(kv, SHA1, URL_A, busy, T0);
    assert.equal(await passedBy(kv, SHA1, URL_A, T0), null, "a fetch that worked starts the count again");
  });

  it("include one gone from its address, as a verdict", async () => {
    const { kv } = new MemoryHost();
    assert.equal(await noteUnfetched(kv, SHA1, URL_A, new Error("plugins: fetchToCache HTTP 404"), T0), true);
    assert.equal(await knownAbsent(kv, SHA1, URL_A, T0), true);
  });
});

describe("a loose file in an indexed set, found by digest (part B)", () => {
  async function indexed(host: MemoryHost): Promise<void> {
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      {
        identifier: "loose-isos",
        files: [
          { name: "Some Other Name.iso", size: BIG, sha1: SHA1.toUpperCase() },
          { name: "loose-isos_meta.xml", size: 900, sha1: "f".repeat(40) },
          { name: "Bravo (USA).zip", size: 1234, sha1: "e".repeat(40) },
        ],
      },
    ]);
  }

  it("answers a range at once, by any name, and notes the offer", async () => {
    const host = new MemoryHost();
    await indexed(host);
    const answer = await play(host, T0);
    const source = answer.sources[0]!;
    assert.equal(answer.pending, undefined, answer.reasons.join(" | "));
    assert.equal(source.pattern, "range");
    assert.equal(source.url, "https://archive.org/download/loose-isos/Some%20Other%20Name.iso");
    assert.deepEqual(source.sha1s, [SHA1]);
    const gate = await streamGate(host.kv, SHA1, T0 + 16 * 60_000);
    assert.equal(gate.kind, "open");
    assert.equal(gate.kind === "open" ? gate.record?.url : null, source.url, "the offer keeps the record for next time");
  });

  it("keeps only loose, non-derived files with a SHA-1", () => {
    assert.deepEqual(
      loosesOf([
        { name: "a.iso", size: 10, sha1: SHA1 },
        { name: "b.zip", size: 10, sha1: "e".repeat(40) },
        { name: "item_meta.xml", size: 10, sha1: "f".repeat(40) },
        { name: "c.bin", size: 10 },
        { name: "d.bin", size: null, sha1: "d".repeat(40) },
      ]),
      [["a.iso", 10, SHA1]],
    );
  });

  it("is built by the resumable set index, from the listing's digests", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const files = [{ name: "Game.iso", size: BIG, sha1: SHA1 }];
    await advanceSetIndex(host, "gamecube", {
      provider: {
        files: async () => files,
        sets: async () => [{ identifier: "loose-isos", files }],
        setIds: async () => [{ identifier: "loose-isos", publicDate: "2026-01-01" }],
      },
      blobs,
      label: "Nintendo - GameCube",
      deadlineAt: Date.now() + 60_000,
    });
    const found = await new CollectionIndexer(host.kv, { blobs }).lookupDigest("gamecube", SHA1, blobs);
    assert.equal(found?.identifier, "loose-isos");
    assert.equal(found?.name, "Game.iso");
  });

  it("is remembered by a job preparing a lone file, and not by one preparing a set's file", async () => {
    const host = new MemoryHost();
    await indexed(host);
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const forSet = await prepare(host, blobs, [provider(null) as unknown as PlaybackProvider], REQUEST, { now: () => new Date(T0) });
    assert.notEqual(forSet.sources[0]?.pattern, "range");
    assert.deepEqual(await streamGate(host.kv, SHA1, T0), { kind: "open", record: null });
    const lone = await prepare(host, blobs, [provider(null) as unknown as PlaybackProvider], REQUEST, { now: () => new Date(T0), streams: true });
    assert.equal(lone.sources[0]?.pattern, "range", lone.reasons.join(" | "));
    const gate = await streamGate(host.kv, SHA1, T0 + 60_000);
    assert.ok(gate.kind === "open" && gate.record !== null);
  });
});

describe("an archive member, with its declared digests (part C)", () => {
  const MEMBER = { rom: "Game (USA).bin", sha1: SHA1, crc32: "89abcdef", size: 3 * 1024 * 1024 };
  const MEMBER_REQUEST = { title: "Game (USA)", parts: [MEMBER], platformSlug: "psx" };
  const ARCHIVE_URL = "https://archive.org/download/psx-set/Game%20(USA).zip";

  async function indexedHost(options: { account?: boolean; archive?: string; size?: number } = {}): Promise<MemoryHost> {
    const host = options.account === true ? accountHost() : new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("psx", [
      { identifier: "psx-set", files: [{ name: options.archive ?? "Game (USA).zip", size: options.size ?? 40 * 1024 * 1024 }] },
    ]);
    return host;
  }

  it("streams the member out of the remote archive with the catalogue's digests and size declared", async () => {
    const host = await indexedHost();
    const answer = await play(host, T0, MEMBER_REQUEST);
    assert.equal(answer.pending, undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources.length, 2);
    const [named, first] = answer.sources;
    for (const source of [named!, first!]) {
      assert.equal(source.pattern, "container");
      assert.equal(source.container?.volumes[0]?.url, ARCHIVE_URL);
      assert.equal(source.container?.format, "zip");
      assert.deepEqual(source.sha1s, [SHA1]);
      assert.deepEqual(source.crc32s, ["89abcdef"]);
      assert.equal(source.size, MEMBER.size);
      assert.match(source.label ?? "", /Ether checks it against the catalogue's digests/);
    }
    assert.equal(named!.container?.member, MEMBER.rom);
    assert.equal(first!.container?.member, undefined);
    assert.match(answer.reasons[0] ?? "", /Ether checks it against the catalogue's sha1\/crc32 and size/);
    assert.equal(host.requests.length, 0, "nothing downloaded");
  });

  it("offers the first file first from an archive too small to hold another game", async () => {
    // Measured on v0.3.17: the catalogue's name (a software list's) missed the No-Intro member on
    // every Virtual Boy play, a failed open of 1.5–4.4 s before the first file opened.
    const host = await indexedHost({ size: MEMBER.size - 200_000 });
    const answer = await play(host, T0, MEMBER_REQUEST);
    assert.deepEqual(answer.sources.map((source) => source.container?.member), [undefined, MEMBER.rom]);
    assert.equal(oneGameArchive(MEMBER.size + ONE_GAME_SLACK_BYTES, MEMBER.size), true);
    assert.equal(oneGameArchive(MEMBER.size + ONE_GAME_SLACK_BYTES + 1, MEMBER.size), false);
    assert.equal(oneGameArchive(1, null), false);
  });

  it("is not offered for a member larger than an Ether open can fetch and check", async () => {
    const host = await indexedHost({ size: 900 * 1024 * 1024 });
    const big = { ...MEMBER, size: STREAM_MEMBER_BYTES + 1 };
    const answer = await play(host, T0, { ...MEMBER_REQUEST, parts: [big] });
    assert.ok(answer.pending !== undefined);
  });

  it("is not offered from a 7z larger than the cap, which may be solid and fetched whole", async () => {
    const host = await indexedHost({ archive: "Game (USA).7z", size: STREAM_MEMBER_BYTES + 1 });
    const answer = await play(host, T0, MEMBER_REQUEST);
    assert.ok(answer.pending !== undefined);
  });

  it("signs each volume from a held session when the item is restricted, and defers without one", async () => {
    const host = await indexedHost({ account: true });
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["psx-set"]));
    const withoutSession = await play(host, Date.now(), MEMBER_REQUEST);
    assert.ok(withoutSession.pending !== undefined, withoutSession.reasons.join(" | "));
    assert.equal(host.requests.filter((request) => request.url === LOGIN_URL).length, 0);

    assert.ok((await sessionForSources(host)) !== null);
    // A fresh file: the deferral above noted no offer, so this is not read as a re-ask.
    const signed = await play(host, Date.now(), MEMBER_REQUEST);
    assert.equal(signed.sources[0]?.container?.volumes[0]?.headers?.Authorization, "LOW AK1:SK1");
  });

  it("falls back to the job when Ether asks again straight after", async () => {
    const host = await indexedHost();
    await play(host, T0, MEMBER_REQUEST);
    const again = await play(host, T0 + 30_000, MEMBER_REQUEST);
    assert.equal(again.sources.length, 0);
    assert.ok(again.pending !== undefined);
  });

  it("is never another kind's or region's archive for a translation whose name carries no tag (ADR-0091)", async () => {
    // Measured live on 0.60.117: this En-ROMs entry is stored as a translation, and its play was offered
    // No-Intro's untranslated Japan archive, which Ether refused (SHA-1 mismatch).
    const title = "Final Fantasy IV (USA) (Rev 1) [Namingway Edition by Rodimus Primal v1.99] [n]";
    const rom = `${title}.sfc`;
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("snes", [
      { identifier: "nointro-snes", files: [{ name: "Final Fantasy IV (Japan) (Rev 1).rar", size: 649_452 }] },
    ]);
    const stored = { id: 7, title, kind: "translation" as const, parts: [{ rom, sha1: SHA1, crc32: "081bcbb3", size: 1_048_576, region: "USA", revision: "Rev 1" }] };
    const parts = gameHints("snes", stored).parts.map(toPart);
    const answer = await play(host, T0, { title, parts, platformSlug: "snes" });
    assert.equal(answer.sources.length, 0, answer.reasons.join(" | "));
    assert.ok(!answer.reasons.some((reason) => /Japan/.test(reason)), answer.reasons.join(" | "));
  });
});

describe("the record store", () => {
  it("is bounded: a fixed number of keys, a fixed number of entries each", async () => {
    const host = new MemoryHost();
    const shard = shardOfSha1(SHA1);
    // Every SHA-1 here shares the first four digits, so the same shard.
    for (let i = 0; i < SHARD_ENTRIES + 10; i += 1) {
      const sha1 = SHA1.slice(0, 4) + i.toString(16).padStart(36, "0");
      await noteOffered(host.kv, sha1, T0 + i, `https://archive.org/download/x/${i}`);
    }
    const stored = JSON.parse((await host.kv.get(shardKey(shard))) ?? "{}") as Record<string, unknown>;
    assert.equal(Object.keys(stored).length, SHARD_ENTRIES);
    assert.ok(!(SHA1.slice(0, 4) + "0".padStart(36, "0") in stored), "the oldest goes first");
  });

  it("declares no cache size, so the owner's media cache budget decides (ADR-0063)", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")) as {
      ether: { contributes: { mediaKinds: { key: string; cache?: unknown }[] } };
    };
    for (const kind of manifest.ether.contributes.mediaKinds) assert.equal(kind.cache, undefined, kind.key);
  });
});

describe("an index the cache evicted under a play", () => {
  it("defers to the job instead of answering that the game is not there", async () => {
    // Measured on v0.3.16: the miss reached Ether as a 409, which it cached for a minute, for a
    // game the index held; only the next play found no index and deferred.
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "isos", files: [{ name: "Game (USA).zip", size: BIG }] },
    ]);
    host.evict();
    const answer = await play(host, T0);
    assert.deepEqual(answer.pending, { platformSlug: "gamecube" }, answer.reasons.join(" | "));
    assert.ok(answer.reasons.some((reason) => /evicted from the cache/.test(reason)), answer.reasons.join(" | "));
  });
});

describe("a proved remote file too large to fetch whole and small enough to cache", () => {
  // Measured on the v0.3.17 preview: a whole-file client read a range source at 40 KB/s
  // (ether#666), while the job downloaded and verified a 134 MB file in 34 s.
  const MID = 100 * 1024 * 1024;

  const DEFAULT = HOST_DEFAULT_CEILINGS.fetchBytes;

  it("is any file up to the most one download may be", () => {
    // Changed by ADR-0067 ("Measured"): a file of 8 MiB or less was streamed by range because it was
    // small. Measured 2026-12-01 the job's download beat the stream at every size, since the clients
    // wait for the whole file, so no file streams for being small.
    assert.equal(fetchedByJob(1, DEFAULT), true);
    assert.equal(fetchedByJob(2 * 1024 * 1024, DEFAULT), true);
    assert.equal(fetchedByJob(null, DEFAULT), false, "an unknown size is not one the job can plan");
    assert.equal(fetchedByJob(DEFAULT, DEFAULT), true);
    assert.equal(fetchedByJob(DEFAULT + 1, DEFAULT), false);
    assert.equal(fetchedByJob(BIG, DEFAULT), false, "a 9 GiB disc still streams by range");
    assert.equal(fetchedByJob(BIG, 20 * 1024 ** 3), true, "until the owner's limit covers it (ADR-0065)");
  });

  it("is not downloaded by a job when it is bigger than a job's share of the cache (ADR-0033)", async () => {
    // A 9 GiB archive whose member the catalogue proves: over the 8 GiB Ether lets one download be
    // (`fetchBytes`), which is what stops a job's download now (ADR-0057).
    const host = new MemoryHost();
    const PART_GB = { ...PART, size: 64 * 1024 * 1024 };
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "big-set", files: [{ name: "Game (USA).zip", size: 9 * 1024 ** 3 }] },
    ]);
    await prepare(host, new BlobStore(host, LIBRARY_KEY), [], { ...REQUEST, parts: [PART_GB] }, {});
    assert.ok(9 * 1024 ** 3 > (await ownerLimits(host)).download);
    assert.equal(host.cached.filter((request) => request.url.includes("big-set")).length, 0);
  });

  it("is downloaded by a job once the owner's download limit covers it (ADR-0065)", async () => {
    const host = new MemoryHost({ limits: { fetchBytes: 20 * 1024 ** 3 } });
    assert.equal((await ownerLimits(host)).download, 20 * 1024 ** 3);
    const PART_GB = { ...PART, size: 64 * 1024 * 1024 };
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "big-set", files: [{ name: "Game (USA).zip", size: 9 * 1024 ** 3 }] },
    ]);
    await prepare(host, new BlobStore(host, LIBRARY_KEY), [], { ...REQUEST, parts: [PART_GB] }, {});
    assert.ok(host.cached.filter((request) => request.url.includes("big-set")).length > 0, "the 9 GiB archive is asked for");
  });

  it("reads the owner's limits once a call, and falls back to Ether's defaults without remembering a failure", async () => {
    let reads = 0;
    const reporting = (limits: () => object) => ({ runtime: { limits: () => (reads++, limits()) } }) as unknown as MemoryHost;
    const GiB = 1024 ** 3;

    const owner = reporting(() => ({ fetchBytes: 64 * GiB, archiveMemberBytes: 64 * GiB, archiveExpandedBytes: 48 * GiB }));
    assert.deepEqual(await ownerLimits(owner), { download: 64 * GiB, member: 48 * GiB, members: 65_535 }, "a file is held to the smaller archive limit");
    await ownerLimits(owner);
    assert.equal(reads, 1, "one host call however often a resolve asks");

    assert.deepEqual(await ownerLimits(reporting(() => ({}))), DEFAULT_OWNER_LIMITS, "Ether's defaults when the host reports none");
    assert.deepEqual(DEFAULT_OWNER_LIMITS, { download: 8 * GiB, member: 8 * GiB, members: 65_535 });
    assert.equal((await ownerLimits(reporting(() => ({ archiveMembers: 100_000 })))).members, 100_000);

    let failing = true;
    const flaky = reporting(() => {
      if (failing) throw new Error("host_error: busy");
      return { fetchBytes: 64 * GiB };
    });
    assert.equal((await ownerLimits(flaky)).download, 8 * GiB);
    failing = false;
    assert.equal((await ownerLimits(flaky)).download, 64 * GiB, "a failed read is not remembered");
  });

  it("names the owner's setting when an archive or its file is over a limit (ADR-0065, decision 3)", () => {
    const GiB = 1024 ** 3;
    const limits = { download: 20 * GiB, member: 8 * GiB, members: 65_535 };
    assert.equal(overOwnerLimits("set/Game.zip", 9 * GiB, 5 * GiB, limits), null);
    assert.equal(overOwnerLimits("set/Game.zip", 9 * GiB, null, limits), null, "an unknown file size is left to Ether");
    const tooBig = overOwnerLimits("set/Game.zip", 21 * GiB, 5 * GiB, limits) ?? "";
    assert.match(tooBig, /set\/Game\.zip is 21\.00 GiB, more than a job may download \(20\.00 GiB; "Download" under this plugin's Limits in Ether\)/);
    // Downloaded whole and then refused at extraction, with no setting named, before this check.
    const member = overOwnerLimits("set/Game.zip", 9 * GiB, 14 * GiB, limits) ?? "";
    assert.match(member, /holds a file of 14\.00 GiB, more than a job may take out of an archive \(8\.00 GiB; "File inside an archive" and "Archive total"/);
  });

  it("refuses an archive whose file is over the archive limits before downloading it, for a play and for a job", async () => {
    // The catalogue's file is 9 GiB in a 5 GiB zip, and a file out of an archive may be 8 GiB by
    // default. It was downloaded whole and then refused by Ether with no setting named.
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "big-set", files: [{ name: "Game (USA).zip", size: 5 * 1024 ** 3 }] },
    ]);
    const played = await play(host, T0);
    assert.equal(played.pending, undefined, played.reasons.join(" | "));
    assert.match(played.reasons.join(" | "), /big-set\/Game \(USA\)\.zip holds a file of 9\.00 GiB, more than a job may take out of an archive \(8\.00 GiB; "File inside an archive"/);

    const job = await prepare(host, new BlobStore(host, LIBRARY_KEY), [], REQUEST, {});
    assert.match(job.reasons.join(" | "), /holds a file of 9\.00 GiB/);
    assert.equal(host.cached.filter((request) => request.url.includes("big-set")).length, 0, "nothing is downloaded");

    const raised = new MemoryHost({ limits: { archiveMemberBytes: 16 * 1024 ** 3 } });
    await new CollectionIndexer(raised.kv, { blobs: new BlobStore(raised, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "big-set", files: [{ name: "Game (USA).zip", size: 5 * 1024 ** 3 }] },
    ]);
    assert.deepEqual((await play(raised, T0)).pending, { platformSlug: "gamecube" }, "once the owner allows it, a job is asked");
  });

  it("holds a download's lease for its size at 1 MB/s, within what the call has left (ADR-0065)", () => {
    const HOUR = 60 * 60 * 1000;
    assert.equal(prepareLeaseMs(1_000_000_000, 12 * HOUR), 1_000_000, "a 1 GB disc: about 17 minutes");
    assert.equal(prepareLeaseMs(64 * 1024 ** 3, 12 * HOUR), 12 * HOUR, "never past the call's own deadline");
    assert.equal(prepareLeaseMs(64 * 1024 ** 3, 24 * HOUR), Math.ceil((64 * 1024 ** 3) / 1000), "an owner's longer deadline is used");
    assert.equal(prepareLeaseMs(null, 12 * HOUR), 0);
  });

  it("asks for a download that runs to the job's deadline and resumes (ether#730)", async () => {
    const host = new MemoryHost();
    await new BlobStore(host, LIBRARY_KEY).fetch("https://archive.org/download/x/Game.iso", "Game.iso").catch(() => null);
    const asked = host.cached.find((request) => request.url.includes("Game.iso"));
    assert.equal(asked?.resume, true);
    assert.equal(asked?.timeoutMs, FETCH_TIMEOUT_MS);
    assert.ok(FETCH_TIMEOUT_MS >= 365 * 24 * 60 * 60 * 1000, "the most Ether takes as a deadline, so the owner's is what binds (ADR-0065)");
    assert.equal(asked?.connections, 6, "parallel ranges past a per-connection limit (ether#851)");
  });

  it("fits Ether's bounds: a 30 s open, a ten-minute hash and a job's share of the cache (ADR-0033)", () => {
    // At the slowest rate measured from archive.org for a member: 1.0 MB/s. No play fetches a
    // remote file whole any more (ADR-0067), so the whole-fetch bound that stood here went with it.
    const seconds = (bytes: number, rate = 1_000_000) => bytes / rate;
    assert.ok(seconds(STREAM_MEMBER_BYTES) < 15, "a member read whole inside the open");
    assert.ok(HOST_DEFAULT_CEILINGS.fetchBytes >= 5 * 1024 ** 3, "a single-layer DVD image, Wii or PS2, zipped or not (ADR-0057)");
    assert.ok(ONE_HASH_BYTES >= 700 * 1_000_000, "a hash still takes a CD image");
  });

  it("is handed to the job by playback, not offered as a range", async () => {
    const host = new MemoryHost();
    await rememberRemote(host.kv, SHA1, record({ size: MID }));
    const answer = await play(host, T0 + 60_000);
    assert.deepEqual(answer.sources, []);
    assert.deepEqual(answer.pending, { platformSlug: "gamecube" }, answer.reasons.join(" | "));
    assert.match(answer.reasons[0] ?? "", /downloaded and verified by a job/);
  });

  it("is downloaded by the job when the digest index names it, and streamed only if that fails", async () => {
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "loose-isos", files: [{ name: "Game (USA).iso", size: MID, sha1: SHA1 }] },
    ]);
    const viewer = await play(host, T0);
    assert.deepEqual(viewer.pending, { platformSlug: "gamecube" }, viewer.reasons.join(" | "));

    // The fake host has no such file, so the download fails without bytes: the stream still stands.
    const job = await prepare(host, new BlobStore(host, LIBRARY_KEY), [], REQUEST, { streams: true });
    assert.ok(host.cached.some((request) => request.url.includes("loose-isos")), "the job tried to download it");
    assert.equal(job.sources.slice(-1)[0]?.pattern, "range", job.reasons.join(" | "));

    // And the next play streams it, rather than deferring to a job that would fail the same way.
    const again = await play(host, T0 + 30 * 60_000);
    assert.equal(again.pending, undefined, again.reasons.join(" | "));
    assert.equal(again.sources.slice(-1)[0]?.pattern, "range");
  });
});

describe("an indexed archive that turns out not to hold the file", () => {
  // Measured live: a 3DS set held another dump of the game, and every retry of the play downloaded
  // the same 48 MB archive again, twenty times in twenty minutes, while Minerva was never asked.
  it("is not downloaded again: the next play answers that it is not there", async () => {
    const wrong = zipBuild([{ name: "Game (USA).iso", data: utf8Encode("another dump of the game") }]);
    const url = "https://archive.org/download/isos/Game%20(USA).zip";
    // The catalogue's file is 9 GiB, so the owner allows a file that size out of an archive (ADR-0065).
    const host = new MemoryHost({ network: { [url]: { bytes: wrong } }, limits: { archiveMemberBytes: 16 * 1024 ** 3 } });
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gamecube", [
      { identifier: "isos", files: [{ name: "Game (USA).zip", size: 50 * 1024 * 1024 }] },
    ]);
    assert.deepEqual((await play(host, T0)).pending, { platformSlug: "gamecube" });

    await prepare(host, new BlobStore(host, LIBRARY_KEY), [], REQUEST);
    const downloads = host.cached.length;
    assert.ok(downloads > 0, "the job read the archive");

    const again = await play(host, T0 + 60_000);
    assert.equal(again.pending, undefined, again.reasons.join(" | "));
    assert.ok(again.reasons.some((reason) => /read in full and holds no member/.test(reason)), again.reasons.join(" | "));
    await prepare(host, new BlobStore(host, LIBRARY_KEY), [], REQUEST);
    assert.equal(host.cached.length, downloads, "nor does a later job download it again");
  });
});
