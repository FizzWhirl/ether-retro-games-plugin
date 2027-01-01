// A failure that may pass is tried again soon, and never condemns a good copy (ADR-0119): the waits,
// and the places that remember one, each through the job and the resolve a client's download goes by.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { MemoryHost, type FakeAnswer, type NetworkResource } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { indexSets } from "../src/testing/platform-state.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { downloadUrl } from "../src/providers/archiveorg.ts";
import { itemFileUrl } from "../src/providers/collections.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { ABSENT_HOLD_MS, UNREAD_TRIES, knownAbsent, noteUnread } from "../src/sources/remote-streams.ts";
import { RETRY_MEMORY_MS, RETRY_WAITS_MS, RewordedError, archiveFailure, isGone, mayPass, nextWait, waitWords, type RetryWait } from "../src/sources/retry-wait.ts";
import { currentSources } from "../src/intake/play.ts";
import { NO_SOURCE_MS, noSourceKey, noSourceVerdict } from "../src/intake/no-source.ts";
import { SET_PREPARED_MS, readSetMark, setPreparedKey } from "../src/intake/set-state.ts";

const T0 = Date.parse("2026-12-24T00:00:00Z");
const bodyOf = (response: { body: unknown }): any => (typeof response.body === "string" ? JSON.parse(response.body) : response.body);
const fileOf = (rom: string, text: string) => {
  const bytes = utf8Encode(text.repeat(300));
  return { bytes, part: { rom, sha1: sha1Hex(bytes), crc32: crc32(bytes), size: bytes.length } };
};

beforeEach(() => {
  mock.method(console, "log", () => undefined);
  mock.timers.enable({ apis: ["Date"], now: T0 });
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe("how long a failure that may pass is left alone", () => {
  it("is not at all the first time, then longer each time in a row, up to the last wait", () => {
    let held: RetryWait | null = null;
    let now = T0;
    const waits: number[] = [];
    for (let each = 0; each < RETRY_WAITS_MS.length + 1; each += 1) {
      held = nextWait(held, now);
      waits.push(held.until - now);
      now = held.until;
    }
    assert.deepEqual(waits, [...RETRY_WAITS_MS, RETRY_WAITS_MS[RETRY_WAITS_MS.length - 1]]);
  });

  it("starts again once the last failure is long past", () => {
    const long = nextWait({ tries: 3, until: T0 }, T0 + RETRY_MEMORY_MS);
    assert.deepEqual(long, { tries: 1, until: T0 + RETRY_MEMORY_MS });
  });

  it("is never longer than the caller's own verdict", () => {
    assert.equal(nextWait({ tries: 9, until: T0 }, T0, NO_SOURCE_MS).until, T0 + NO_SOURCE_MS);
  });

  // Ether's texts, as `docs/upstream/contract.md` lists them ("The errors a plugin is handed").
  it("tells a failure that may pass from a verdict about the file, by Ether's own words", () => {
    for (const words of [
      "plugins: fetchToCache HTTP 503",
      "plugins: fetchToCache HTTP 429",
      "plugins: request failed: archive.org: network error",
      "plugins: request failed: archive.org: canceled",
      "plugins: request failed: archive.org: context deadline exceeded",
      "plugins: rate limit exceeded",
      "plugins: plugin is busy",
      "plugins: host service unavailable",
      "plugins: storage quota exceeded",
      "plugins: storage quota exceeded: blobcache: quota reached",
      "blobcache: blob exceeds quota: namespace quota 2147483648 bytes reached",
      "blobcache: blob not found",
      "plugins: could not verify the file range",
      "plugins: permission denied: sources: the server owner has not allowed copying another source plugin's files",
      "database is locked (waited 10s for this process's other writer)",
      "host call timed out",
      "unexpected EOF",
      "read tcp 192.0.2.1:50000->192.0.2.2:443: read: connection reset by peer",
      "stream error: stream ID 5; INTERNAL_ERROR; received from peer",
      "http2: server sent GOAWAY and closed the connection; LastStreamID=1999",
      "a-set/Game (USA).zip: EOF",
      `Game (USA).nes: a-set/Game (USA).zip: __ETHER_FAULT__{"code":"host_error","message":"EOF"}`,
      "https://archive.org/advancedsearch.php?q=x answered 503",
    ]) assert.equal(mayPass(words), true, words);
    for (const words of [
      "plugins: fetchToCache HTTP 404",
      "plugins: fetchToCache HTTP 401",
      "plugins: storage quota exceeded: fetch size 9000000000 exceeds library cache quota 8589934592",
      "plugins: storage quota exceeded: archive member (9000000000 bytes) exceeds library cache quota (8589934592 bytes)",
      "plugins: storage quota exceeded: blobcache: blob exceeds quota: size 9000000000 exceeds limit 8589934592",
      "plugins: data exceeds size limit",
      "plugins: host service unavailable: secret archive_key is not saved",
      "sha1 differs",
      "Time Out (USA).nes: nothing in the nes index is named like it",
      "Quotation (USA).zip: sha1 differs",
      "Game (500 HTTP 200).zip: sha1 differs",
      "The Phone Answered 500 (USA): sha1 differs",
    ]) assert.equal(mayPass(words), false, words);
  });

  it("tells an archive that is damaged or over the owner's limits from one Ether could not read now", () => {
    const said = (words: string) => archiveFailure(new Error(words));
    for (const words of ["zip: checksum error", "flate: corrupt input before offset 1024", "unexpected EOF", "plugins: ZIP directory not found", "plugins: inconsistent RAR member"]) assert.equal(said(words), "damaged", words);
    for (const words of ["plugins: archive member exceeds size grant", "plugins: storage quota exceeded: archive member (9 bytes) exceeds library cache quota (8 bytes)"]) assert.equal(said(words), "limit", words);
    for (const words of ["blobcache: blob not found", "plugins: storage quota exceeded", "context canceled", "database is locked"]) assert.equal(said(words), "passing", words);
    assert.equal(said("blobcache: write temp: input/output error"), "unknown");
    assert.equal(archiveFailure(new RewordedError("the archive holds 9 files, over the 8 allowed", new Error("plugins: archive member exceeds size grant"))), "limit");
  });

  it("knows a file gone from its address", () => {
    assert.equal(isGone(new Error("https://minerva-archive.org/browse/x/ answered 404")), true);
    assert.equal(isGone(new Error("plugins: fetchToCache HTTP 404")), true);
    assert.equal(isGone(new Error("plugins: fetchToCache HTTP 503")), false);
    assert.deepEqual([1, 120_000, 6 * 3_600_000].map(waitWords), ["1 minute", "2 minutes", "6 hours"]);
  });
});

describe("a one-file game whose archive could not be read", () => {
  const GAME = fileOf("Solar Jet (USA).nes", "GAME ");
  const ZIP = zipBuild([{ name: GAME.part.rom, data: GAME.bytes }]);
  const URL = itemFileUrl("good-set", "Solar Jet (USA).zip");
  const bodyFor = (part: Record<string, unknown>) => JSON.stringify({ item: { id: "game.nes.1", title: "Solar Jet (USA)", hints: { platformSlug: "nes", parts: [part] } }, partIndex: 0 });
  let body = "";
  // With no SHA-1 published, Ether is offered no stream out of the archive, so a play waits for the job.
  const withoutSha1 = bodyFor({ ...GAME.part, sha1: "" });
  beforeEach(() => {
    body = bodyFor(GAME.part);
  });
  const job = async () => bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body }));
  const resolve = async () => bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body }));

  async function setup(respond?: (request: { url: string }) => FakeAnswer | undefined) {
    const host = new MemoryHost({ network: { [URL]: { bytes: ZIP } }, ...(respond === undefined ? {} : { respond }) });
    await indexSets(host, "nes", [{ identifier: "good-set", files: [{ name: "Solar Jet (USA).zip", size: ZIP.length }] }]);
    configure({ host });
    return host;
  }

  // The archive was said to hold no copy of the game for a week, on a locked database.
  for (const failure of ["host_error: database is locked (waited 10s for this process's other writer)", "plugins: storage quota exceeded"]) {
    it(`is not said to lack it, and is read again by the next job: ${failure.slice(0, 40)}`, async () => {
      const host = await setup();
      const extract = host.archive.extract;
      let calls = 0;
      host.archive.extract = (...args) => {
        calls += 1;
        if (calls === 1) throw new Error(failure);
        return extract(...args);
      };
      assert.match((await job()).progress, /could not be read, so it was not checked/);
      assert.equal(await knownAbsent(host.kv, GAME.part.sha1, URL), false);
      assert.match((await job()).progress, /verified from/);
      assert.equal((await resolve()).sources.length, 1);
    });
  }

  // Every tap downloaded it again, 24 times a day.
  for (const failure of ["zip: checksum error", "unexpected EOF", "plugins: archive member exceeds size grant", "plugins: storage quota exceeded: archive member (9 bytes) exceeds library cache quota (8 bytes)"]) {
    it(`is passed by once it is known to be damaged or over a limit: ${failure.slice(0, 40)}`, async () => {
      const host = await setup();
      host.archive.extract = () => {
        throw new Error(failure);
      };
      const { progress } = await job();
      assert.equal(mayPass(progress), false, progress);
      assert.equal(await knownAbsent(host.kv, GAME.part.sha1, URL), true);
      for (let day = 0; day < 6; day += 1) {
        mock.timers.tick(ABSENT_HOLD_MS / 7);
        await job();
      }
      assert.equal(host.cached.filter((asked) => asked.url === URL).length, 1);
    });
  }

  // An error nobody has listed, and a server's page answered as the archive, are read again a few times only.
  for (const [what, break_] of [
    ["an unlisted error", (host: MemoryHost) => {
      host.archive.extract = () => {
        throw new Error("blobcache: write temp: input/output error");
      };
    }],
    ["a list of files that cannot be read", (host: MemoryHost) => {
      host.archive.list = () => {
        throw new Error("plugins: ZIP directory not found");
      };
    }],
  ] as const) {
    it(`is fetched at most ${UNREAD_TRIES} times for ${what}`, async () => {
      const host = await setup();
      break_(host);
      for (let tap = 0; tap < 6 * 24; tap += 1) {
        await job();
        mock.timers.tick(3_600_000);
      }
      assert.equal(host.cached.filter((asked) => asked.url === URL).length, UNREAD_TRIES);
      assert.equal(await knownAbsent(host.kv, GAME.part.sha1, URL), true);
    });
  }

  it("does not count failures that may pass towards giving an archive up", async () => {
    const host = await setup();
    const note = (why: string) => noteUnread(host.kv, GAME.part.sha1, URL, why, T0);
    for (const why of ["plugins: fetchToCache HTTP 503", "database is locked", "blobcache: write temp: no space left on device", "an unlisted error"]) await note(why);
    assert.equal(await knownAbsent(host.kv, GAME.part.sha1, URL, T0), false);
    for (const why of ["an unlisted error", "plugins: fetchToCache HTTP 503"]) await note(why);
    assert.equal(await knownAbsent(host.kv, GAME.part.sha1, URL, T0), false);
    await note("an unlisted error");
    assert.equal(await knownAbsent(host.kv, GAME.part.sha1, URL, T0), true);
  });

  it("is refused for a wait that grows while the server stays down, and served once it answers", async () => {
    let down = true;
    body = withoutSha1;
    await setup((request) => (down && request.url === URL ? { status: 503, body: "busy" } : undefined));
    const first = await job();
    assert.match(first.progress, /HTTP 503/, "the note names the failed request, which the health page counts");
    assert.equal((await resolve()).pending, true);
    await job();
    const refused = await resolve();
    assert.equal(refused.pending, undefined, JSON.stringify(refused));
    assert.match(refused.reasons.join(" "), /looked for again in 2 minutes/);
    mock.timers.tick(RETRY_WAITS_MS[1]!);
    assert.equal((await resolve()).pending, true, "asked again once the wait is over");
    await job();
    assert.match((await resolve()).reasons.join(" "), /looked for again in 10 minutes/, "a third failure waits longer");
    down = false;
    mock.timers.tick(RETRY_WAITS_MS[2]!);
    await job();
    assert.equal((await resolve()).sources.length, 1);
  });

  it("keeps the whole verdict when the search ran and what it found is not the game", async () => {
    const other = zipBuild([{ name: GAME.part.rom, data: utf8Encode("another dump") }]);
    const host = await setup((request) => (request.url === URL ? { status: 200, body: other } : undefined));
    const { progress } = await job();
    assert.equal(mayPass(progress), false, progress);
    const key = noSourceKey("nes", GAME.part as unknown as Parameters<typeof noSourceKey>[1]);
    const sources = await currentSources(host);
    assert.notEqual(await noSourceVerdict(host, key, sources, T0 + NO_SOURCE_MS - 1), null);
    assert.equal(await noSourceVerdict(host, key, sources, T0 + NO_SOURCE_MS), null);
  });
});

describe("a set one of whose discs could not be fetched", () => {
  const TITLE = "Pair Tale (Europe)";
  const FILES = [1, 2].map((n) => fileOf(`${TITLE} (Disk ${n}).adf`, `Disk ${n} `));
  const parts = [{ size: 30, zip: 0 }, ...FILES.map((file) => file.part)];
  const request = (continuation?: unknown) => JSON.stringify({ item: { title: TITLE, hints: { platformSlug: "amiga", zipName: TITLE, parts } }, partIndex: 0, ...(continuation === undefined ? {} : { continuation }) });
  const zipOf = (n: number) => `${TITLE} (Disk ${n}).zip`;

  async function setup(answer: (request: { url: string }) => FakeAnswer | undefined, held = [1, 2]) {
    const network: Record<string, NetworkResource> = {};
    const files = held.map((n) => {
      const bytes = zipBuild([{ name: FILES[n - 1]!.part.rom, data: FILES[n - 1]!.bytes }]);
      network[itemFileUrl("amiga-set", zipOf(n))] = { bytes };
      return { name: zipOf(n), size: bytes.length };
    });
    const host = new MemoryHost({ network, respond: answer });
    await indexSets(host, "amiga", [{ identifier: "amiga-set", files }]);
    configure({ host });
    return host;
  }
  async function prepare() {
    let ran = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request() }));
    for (let calls = 0; ran.done !== true && calls < 6; calls += 1) {
      ran = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request(ran.continuation) }));
    }
    return ran;
  }
  const resolve = async () => bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: request() }));
  const markOf = async (host: MemoryHost) => readSetMark(await host.kv.get(setPreparedKey("amiga", TITLE)));

  // One 503 for one disc refused the whole set for six hours.
  for (const status of [503, 429]) {
    it(`is prepared again after one ${status}, and streams`, async () => {
      let left = 1;
      await setup((asked) => (asked.url === itemFileUrl("amiga-set", zipOf(2)) && left-- > 0 ? { status, body: "busy" } : undefined));
      assert.match((await prepare()).progress, new RegExp(`HTTP ${status}`));
      assert.equal((await resolve()).pending, true);
      await prepare();
      assert.equal((await resolve()).sources.length, 1);
    });
  }

  it("is refused for a growing wait while the server stays down, and says how long", async () => {
    await setup((asked) => (asked.url === itemFileUrl("amiga-set", zipOf(2)) ? { status: 503, body: "busy" } : undefined));
    await prepare();
    await resolve();
    await prepare();
    const refused = await resolve();
    assert.equal(refused.pending, undefined, JSON.stringify(refused));
    assert.match(refused.reasons[0], /tried again in 2 minutes/);
    mock.timers.tick(RETRY_WAITS_MS[1]!);
    assert.equal((await resolve()).pending, true);
    await prepare();
    assert.match((await resolve()).reasons[0], /tried again in 10 minutes/);
  });

  it("is refused for the whole time when no source holds the disc", async () => {
    const host = await setup(() => undefined, [1]);
    await prepare();
    const mark = await markOf(host);
    assert.deepEqual([mark?.tries, mark!.until - T0], [0, SET_PREPARED_MS]);
    assert.equal((await resolve()).pending, undefined);
  });
});

describe("a file the name search finds after the digest search failed", () => {
  // archive.org's search answered 503 twice, and the name search that then found the file refused it
  // for publishing a checksum, without comparing it.
  it("is served when its published digest is the catalogue's", async () => {
    const { bytes, part } = fileOf("Lone Star (USA).nes", "ROM ");
    let left = 2;
    const host = new MemoryHost({
      network: { [downloadUrl("lone-star", part.rom)]: { bytes } },
      respond: (request) => {
        if (request.url.includes("advancedsearch")) {
          return left-- > 0 ? { status: 503, body: "busy" } : { status: 200, body: JSON.stringify({ response: { docs: [{ identifier: "lone-star", title: "Lone Star" }] } }) };
        }
        if (request.url.includes("/metadata/lone-star")) {
          return { status: 200, body: JSON.stringify({ files: [{ name: part.rom, size: String(bytes.length), sha1: part.sha1, crc32: part.crc32 }] }) };
        }
        return undefined;
      },
    });
    await indexSets(host, "nes", [{ identifier: "x", files: [{ name: "Other (USA).zip", size: 9 }] }]);
    configure({ host });
    const ran = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: JSON.stringify({ item: { id: "game.nes.1", title: "Lone Star (USA)", hints: { platformSlug: "nes", parts: [part] } }, partIndex: 0 }) }));
    assert.match(ran.progress, /verified from lone-star/, ran.progress);
  });
});
