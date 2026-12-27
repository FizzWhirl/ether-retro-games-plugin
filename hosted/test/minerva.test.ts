// The minerva provider: a set listing in, a release source with a named member out.
//
// Three properties are pinned here because each one is a measured trap rather than a
// preference:
//
// - a set URL without its trailing slash answers a ~208-byte redirect page, which parses
//   as an empty listing and would hide a whole platform;
// - the magnet is per **collection**, so storing it per row both duplicates one string
//   across every file and invites the belief that it identifies a file;
// - the magnet is HTML-escaped, and an `&amp;` left in place produces a different URI.
//
// And one wire-shape rule, the same one `magnet.test.ts` pins: a `release` source carries
// its magnet in `release`, never in `url`, because Ether reads only the hint.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DAT_BASE,
  datKey,
  mergeIndexes,
  datSourceFor,
  datUrlFor,
  memberOf,
  romsFor,
  DEFAULT_BASE,
  KEY,
  FETCH_WINDOW,
  MAX_SETS_PER_PLATFORM,
  MinervaProvider,
  cleanSetPath,
  isMinerva,
  listingKey,
  minervaKey,
  parseListing,
  readDescriptor,
  LISTING_TTL_MS,
  UNREAD_RETRY_MS,
} from "../src/providers/minerva.ts";
import { loadProviders } from "../src/providers/registry.ts";
import { noteFailure, readFailures } from "../src/sources/health-log.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import * as cluster from "../src/plugin.ts";
import { RRomsIndexer } from "../src/sources/rroms.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { CollectionIndexer, nameKey } from "../src/providers/collections.ts";
import { rememberVerified } from "../src/intake/resolve.ts";
import { NO_SOURCE_MS, noSourceKey } from "../src/intake/no-source.ts";
import { LIBRARY_KEY } from "../src/library.ts";

/** The r-Roms row that names n64's minerva set, on the mixed Nintendo page. */
const RROMS_PAGE = `<TableRow><TableCell>Nintendo - Nintendo 64 (BigEndian)</TableCell><TableCell>
<a href="https://minerva-archive.org/browse/No-Intro/Nintendo%20-%20Nintendo%2064%20(BigEndian)/">minerva</a></TableCell></TableRow>`;

/**
 * A host whose r-Roms index names n64's set, built the way a job builds it: every r-Roms page is
 * fetched, the Nintendo one carries the row above, and minerva answers `listing`.
 */
async function hostWithRRoms(listing: string): Promise<MemoryHost> {
  const host = new MemoryHost();
  host.http.fetch = async (request) => {
    if (request.url.includes("raw.githubusercontent.com")) {
      return request.url.includes("nintendo-games")
        ? { status: 200, headers: {}, body: RROMS_PAGE }
        : { status: 404, headers: {}, body: "" };
    }
    return { status: 200, headers: {}, body: listing };
  };
  await new RRomsIndexer(host).build();
  return host;
}
import { sourcesFor } from "./sources-fixture.ts";
import type { PlayableSource } from "../src/sources/verify.ts";
import { bodyOf } from "./body.ts";
import { clearReleaseFilesMemo } from "../src/sources/release-files.ts";
import { gameHints } from "../src/intake/items.ts";

/** The one infohash every row of the measured set carries. */
const HASH = "2123456789abcdef0123456789abcdef01234567";

const ROW = (name: string, id: number, size: string): string => `
<div class="file-row" data-file="${name}">
    <a href="/rom?id=${id}" draggable="false">${name}</a>
    <span>${size}</span>
    <a href="javascript:void(0)" onclick="downloadMagnet('magnet:?xt=urn:btih:${HASH}&amp;dn=Minerva_Myrient')" data-m="0" title="Download Magnet">&#129522;</a>
</div>`;

// The exact shape measured on `/browse/No-Intro/Nintendo - Nintendo 64 (BigEndian)/`,
// plus the navigation the layout also wraps in anchors.
const LISTING = `<html><body>
<nav><div class="file-row"><a href="/">Home</a></div><div class="file-row"><a href="/browse/">Browse</a></div></nav>
${ROW("Tetris (World).zip", 2804024, "32.00 KB")}
${ROW("Mario &amp; Yoshi (World).zip", 2804025, "1.40 KB")}
${ROW("Tetris (World).zip", 2804026, "32.00 KB")}
</body></html>`;

/** The redirect page the host answers when the trailing slash is missing. */
const REDIRECT = `<html><head><title>Redirecting</title></head><body>Redirecting…</body></html>`;

const DESCRIPTOR = {
  platformSets: { n64: "No-Intro/Nintendo - Nintendo 64 (BigEndian)/" },
};

function provider(options: { body?: string; descriptor?: unknown } = {}): MinervaProvider {
  const host = new MemoryHost();
  host.http.fetch = async () => ({ status: 200, headers: {}, body: options.body ?? LISTING });
  return new MinervaProvider(host, options.descriptor ?? DESCRIPTOR);
}

describe("reading a set listing", () => {
  it("takes the file rows and skips navigation", () => {
    // A `class="file-row"` block with no `/rom?id=` link is chrome, not content.
    const names = parseListing(LISTING).files.map((entry) => entry.name);
    assert.deepEqual(names, ["Tetris (World).zip", "Mario & Yoshi (World).zip"]);
  });

  it("keeps one row per name", () => {
    // Measured pages repeat nothing, but a duplicated row is cheap to fold and expensive
    // to serve twice: two identical candidates cost two debrid selects.
    assert.equal(parseListing(LISTING).files.length, 2);
  });

  it("unescapes entities in the name, which the attribute carries", () => {
    assert.ok(parseListing(LISTING).files.some((entry) => entry.name === "Mario & Yoshi (World).zip"));
  });

  it("reads the size the row prints and the file page id, and invents no checksum", () => {
    const [first] = parseListing(LISTING).files;
    assert.equal(first?.size, 32 * 1024);
    assert.deepEqual(Object.keys(first ?? {}).sort(), ["id", "name", "size"]);
    assert.equal(first?.id, 2804024);
  });

  it("unescapes the magnet's ampersands", () => {
    // Left as `&amp;`, the URI names a release whose `dn` is `amp;Minerva_Myrient`.
    const parsed = parseListing(LISTING);
    assert.equal(parsed.magnet, `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient`);
    assert.ok(!parsed.magnet?.includes("&amp;"));
  });

  it("surfaces the collection magnet once, not once per row", () => {
    // Measured: 1,193 rows, 1,193 `/rom?id=` values, exactly one infohash.
    const parsed = parseListing(LISTING);
    assert.equal(parsed.files.length, 2);
    assert.deepEqual(parsed.infoHashes, [HASH.toUpperCase()]);
    assert.equal(typeof parsed.magnet, "string");
  });

  it("reports every distinct infohash when a page carries more than one", () => {
    // Not a shape seen on a real set, but the one that would silently stream the wrong
    // torrent if the first hash were assumed to cover every row.
    const mixed = `${ROW("a.zip", 1, "1 KB")}
<div class="file-row" data-file="b.zip">
  <a href="/rom?id=2">b.zip</a>
  <a onclick="downloadMagnet('magnet:?xt=urn:btih:${"2".repeat(40)}&amp;dn=Other')">x</a>
</div>`;
    assert.equal(parseListing(mixed).infoHashes.length, 2);
  });
});

describe("validating a descriptor", () => {
  it("has no bundled default: a descriptor naming no sets names none", () => {
    // The sets come from the r-Roms index at runtime; nothing is shipped in the build.
    assert.deepEqual(readDescriptor({}).platformSets, {});
    assert.equal(readDescriptor({}).baseUrl, DEFAULT_BASE);
  });

  it("keeps a static mapping exactly as given", () => {
    assert.deepEqual(readDescriptor({ platformSets: {} }).platformSets, {});
    assert.deepEqual(readDescriptor({ platformSets: { gb: "No-Intro/Mine/" } }).platformSets, {
      gb: ["No-Intro/Mine/"],
    });
  });

  it("adds the trailing slash a set path must have", () => {
    // The measured trap: without it the host answers a redirect page, not a listing.
    assert.equal(cleanSetPath("No-Intro/Nintendo - Game Boy"), "No-Intro/Nintendo - Game Boy/");
    assert.equal(cleanSetPath("/No-Intro//Nintendo - Game Boy/"), "No-Intro/Nintendo - Game Boy/");
  });

  it("refuses a path that could traverse or address a second host", () => {
    for (const path of ["../etc/", "http://other.invalid/x", ""]) {
      assert.throws(
        () => readDescriptor({ platformSets: { gb: path } }),
        /not a relative set path/,
      );
    }
  });

  it("refuses a base URL that is not absolute and slash-terminated", () => {
    for (const baseUrl of ["h.invalid/", "ftp://h.invalid/", "https://h.invalid"]) {
      assert.throws(() => readDescriptor({ baseUrl }), /baseUrl/);
    }
  });

  it("refuses a descriptor version it cannot read", () => {
    assert.throws(() => readDescriptor({ version: 2 }), /version 2/);
  });

  it("accepts a single set path as well as a list", () => {
    // One set per platform is the common case, and requiring a one-element array for it
    // reads as ceremony.
    assert.deepEqual(readDescriptor(DESCRIPTOR).platformSets["n64"], [
      "No-Intro/Nintendo - Nintendo 64 (BigEndian)/",
    ]);
  });
});

describe("building the index", () => {
  it("stores the magnet on the set and the name on the file", async () => {
    const built = await provider().build("n64", [
      "No-Intro/Nintendo - Nintendo 64 (BigEndian)/",
    ]);
    assert.equal(built.index.sets.length, 1);
    assert.equal(built.index.sets[0]?.magnet, `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient`);
    assert.equal(built.index.files.length, 2);
    for (const file of built.index.files) {
      // A magnet on a file would be the per-file belief this source does not have.
      assert.deepEqual(Object.keys(file).sort(), ["id", "key", "name", "set", "size"]);
      assert.equal(file.set, "No-Intro/Nintendo - Nintendo 64 (BigEndian)/");
    }
  });

  it("refuses a listing that is a redirect page, and names the cause", async () => {
    // A set path without its trailing slash parses as zero rows, and caching that would
    // hide the platform for the whole TTL.
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 200, headers: {}, body: REDIRECT });
    const instance = new MinervaProvider(host, DESCRIPTOR);
    const built = await instance.build("n64", ["No-Intro/Nintendo - Nintendo 64 (BigEndian)/"]);
    assert.equal(built.index.files.length, 0);
    assert.ok(built.reasons.some((reason) => reason.includes("trailing '/'")));
    assert.equal(await host.kv.get(listingKey("No-Intro/Nintendo - Nintendo 64 (BigEndian)/")), null);
  });

  it("keeps reading one set when another will not load", async () => {
    const host = new MemoryHost();
    host.http.fetch = async (request) =>
      request.url.includes("Broken")
        ? { status: 500, headers: {}, body: "" }
        : { status: 200, headers: {}, body: LISTING };
    const instance = new MinervaProvider(host, {
      platformSets: { n64: ["No-Intro/Broken/", "No-Intro/Nintendo - Nintendo 64 (BigEndian)/"] },
    });
    const built = await instance.build("n64", [
      "No-Intro/Broken/",
      "No-Intro/Nintendo - Nintendo 64 (BigEndian)/",
    ]);
    assert.equal(built.index.sets.length, 1);
    assert.equal(built.index.unreadable.length, 1);
    assert.ok(built.reasons.some((reason) => reason.includes("answered 500")));
  });

  it("bounds how many sets one call reads", async () => {
    // A resolve has 5 s and a descriptor can name 213 sets. This cap, not politeness, is
    // what protects the host and the budget.
    const host = new MemoryHost();
    let fetches = 0;
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      fetches += 1;
      return { status: 200, headers: {}, body: LISTING };
    };
    const paths: string[] = [];
    for (let i = 0; i < MAX_SETS_PER_PLATFORM + 3; i += 1) paths.push(`No-Intro/Set ${i}/`);
    const instance = new MinervaProvider(host, { platformSets: { n64: paths } });
    const built = await instance.build("n64", paths);
    assert.ok(fetches <= MAX_SETS_PER_PLATFORM, `read ${fetches} sets`);
    assert.ok(built.reasons.some((reason) => reason.includes("read") && reason.includes("of")));
  });

  it("caches a listing, so a second answer costs no fetch", async () => {
    const host = new MemoryHost();
    let fetches = 0;
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      fetches += 1;
      return { status: 200, headers: {}, body: LISTING };
    };
    const instance = new MinervaProvider(host, DESCRIPTOR);
    await instance.release({ title: "Tetris", platformSlug: "n64" });
    await instance.release({ title: "Tetris", platformSlug: "n64" });
    assert.equal(fetches, 1);
  });

  it("rebuilds when the operator names a set the index did not read", async () => {
    // Not a TTL question: a set added a minute after a build must answer immediately, or
    // the operator's only evidence is that nothing changed.
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 200, headers: {}, body: LISTING });
    await new MinervaProvider(host, DESCRIPTOR).release({ title: "Tetris", platformSlug: "n64" });
    const wider = new MinervaProvider(host, {
      platformSets: { n64: ["No-Intro/Nintendo - Nintendo 64 (BigEndian)/", "No-Intro/Another/"] },
    });
    let fetches = 0;
    host.http.fetch = async () => {
      fetches += 1;
      return { status: 200, headers: {}, body: LISTING };
    };
    await wider.release({ title: "Tetris", platformSlug: "n64" });
    assert.ok(fetches > 0, "a set the index did not cover must trigger a rebuild");
  });

  it("advances across calls when a platform names more sets than one call may fetch", async () => {
    // Counting cache hits against the cap capped progress for ever: the rebuild restarted
    // at set 1, hit the cap on the same cached sets, and never reached set 9. Counting
    // *fetches* is what makes the build converge.
    const host = new MemoryHost();
    const fetched = new Set<string>();
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      fetched.add(request.url);
      return { status: 200, headers: {}, body: LISTING };
    };
    const paths = Array.from(
      { length: MAX_SETS_PER_PLATFORM + 4 },
      (_, index) => `No-Intro/Set ${index}/`,
    );
    const descriptor = { platformSets: { n64: paths } };

    await new MinervaProvider(host, descriptor).release({ title: "Tetris", platformSlug: "n64" });
    assert.equal((await new MinervaProvider(host, descriptor).load("n64"))?.attempted.length, MAX_SETS_PER_PLATFORM);

    // A second instance has no in-memory listings, so this is the cross-call case.
    const next = new MinervaProvider(host, descriptor);
    await next.release({ title: "Tetris", platformSlug: "n64" });
    assert.equal((await next.load("n64"))?.attempted.length, paths.length);
    // Every set was fetched exactly once, and no set twice.
    assert.equal(fetched.size, paths.length);
  });

  it("fetches a window of sets' DATs together, not one after another", async () => {
    // Measured live: one at a time, a slice spent 35–43 s on one platform's sets.
    const host = new MemoryHost();
    const together: string[][] = [];
    const alone: string[] = [];
    host.http.fetch = async (request) => {
      alone.push(request.url);
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      return { status: 200, headers: {}, body: LISTING };
    };
    const many = host.http.fetchMany.bind(host.http);
    host.http.fetchMany = async (requests, options) => {
      together.push(requests.map((request) => request.url));
      const before = alone.length;
      const answers = await many(requests, options);
      alone.length = before; // The double answers through `fetch`; these were not separate calls.
      return answers;
    };
    const paths = Array.from({ length: FETCH_WINDOW + 2 }, (_, index) => `No-Intro/Set ${index}/`);
    const built = await new MinervaProvider(host, { platformSets: { n64: paths } }).build("n64", paths);
    assert.equal(built.index.sets.length, paths.length);
    assert.equal(together.length, 2, "one request batch per window");
    assert.ok(together[0]!.length <= FETCH_WINDOW, "a window holds at most its DATs");
    for (const url of alone) assert.ok(!url.startsWith(DAT_BASE), `${url} was fetched on its own`);
  });

  it("fetches a DAT on its own when the batch it was in ran past Ether's size limit", async () => {
    // Measured live, 2026-11-28: PS3's PSN Content and Updates listings are a few MiB each, a window
    // of them passed the 10 MiB one batch may answer, and Ether failed each with "fetchMany batch
    // response larger than 10485760 bytes". That was kept as the set's own failure, so the platform's
    // updates and DLC were never listed, though each listing fits a fetch of its own.
    const host = new MemoryHost();
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      return { status: 200, headers: {}, body: LISTING };
    };
    host.http.fetchMany = async (requests) =>
      requests.map(() => ({ error: { code: "fetch_failed", message: "plugins: fetchMany batch response larger than 10485760 bytes" } }));
    const paths = ["No-Intro/Set 0/", "No-Intro/Set 1/", "No-Intro/Set 2/"];
    const built = await new MinervaProvider(host, { platformSets: { n64: paths } }).build("n64", paths);
    assert.equal(built.index.sets.length, paths.length, JSON.stringify(built.index.unreadable));
  });

  it("fetches nothing together in a call that may not fetch", async () => {
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 200, headers: {}, body: LISTING });
    const paths = ["No-Intro/Set 0/", "No-Intro/Set 1/"];
    await new MinervaProvider(host, { platformSets: { n64: paths } }).build("n64", paths, { fetch: false });
    assert.equal(host.fetchManyCalls, 0);
  });

  it("does not retry a set that could never be read on every answer", async () => {
    // Matching on the *readable* sets made an index that could never match its descriptor,
    // so a mistyped path was re-fetched on every resolve — a failing request inside a 5 s
    // viewer budget, for as long as the typo stayed.
    const host = new MemoryHost();
    let brokenFetches = 0;
    host.http.fetch = async (request) => {
      // Its listing; its DAT is a separate request, fetched beside the listing in one window.
      if (request.url.includes("Broken") && !request.url.startsWith(DAT_BASE)) {
        brokenFetches += 1;
        return { status: 500, headers: {}, body: "" };
      }
      return { status: 200, headers: {}, body: LISTING };
    };
    const instance = new MinervaProvider(host, {
      platformSets: { n64: ["No-Intro/Broken/", "No-Intro/Nintendo - Nintendo 64 (BigEndian)/"] },
    });
    const first = await instance.release({ title: "Tetris", platformSlug: "n64" });
    assert.equal(first.sources.length, 1);
    assert.ok(first.reasons.some((reason) => reason.includes("answered 500")));

    const second = await instance.release({ title: "Tetris", platformSlug: "n64" });
    assert.equal(second.sources.length, 1);
    assert.equal(brokenFetches, 1, "the unreadable set was attempted twice");
  });
});

describe("an index built while a server was failing", () => {
  const PATH = "No-Intro/Nintendo - Nintendo 64 (BigEndian)/";
  const HOUR = 60 * 60 * 1000;

  // One 503 for a set's DAT left its files without checksums, and one for a listing left the platform
  // without the set, for a day.
  it("is built again after half an hour, and one built whole after a day", async () => {
    const host = new MemoryHost();
    let down = true;
    let dats = 0;
    host.http.fetch = async (request) => {
      if (!request.url.startsWith(DAT_BASE)) return { status: 200, headers: {}, body: LISTING };
      dats += 1;
      return down ? { status: 503, headers: {}, body: "" } : { status: 404, headers: {}, body: "" };
    };
    let clock = 1_800_000_000_000;
    const ensure = async () => await new MinervaProvider(host, { platformSets: { n64: [PATH] } }, { now: () => clock }).ensureIndex("n64");
    await ensure();
    clock += UNREAD_RETRY_MS - 1;
    await ensure();
    assert.equal(dats, 1, "answered from the stored index meanwhile");
    down = false;
    clock += 1;
    await ensure();
    assert.equal(dats, 2);
    const whole = (await ensure()).index!;
    assert.equal(whole.unread, undefined);
    clock += 23 * HOUR;
    assert.equal((await ensure()).index!.builtAt, whole.builtAt);
  });

  it("keeps a set's files when its expired list cannot be read again", async () => {
    const host = new MemoryHost();
    let down = false;
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      return down ? { status: 503, headers: {}, body: "" } : { status: 200, headers: {}, body: LISTING };
    };
    let clock = 1_800_000_000_000;
    const ensure = async () => await new MinervaProvider(host, { platformSets: { n64: [PATH, "No-Intro/Another/"] } }, { now: () => clock }).ensureIndex("n64");
    const files = (await ensure()).index!.files.length;
    assert.ok(files > 0);
    down = true;
    clock += LISTING_TTL_MS;
    const again = await ensure();
    assert.equal(again.index!.files.length, files);
    assert.ok(again.reasons.some((reason) => /the last one is used: .*answered 503/.test(reason)), again.reasons.join(" | "));
    assert.equal(again.index!.unread, true, "and is asked for again soon");
  });

  it("drops a set whose page is gone from its address, rather than keep its old list for ever", async () => {
    const host = new MemoryHost();
    const GONE = "No-Intro/Another/";
    let gone = false;
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) return { status: 404, headers: {}, body: "" };
      return gone && request.url.includes("Another") ? { status: 404, headers: {}, body: "" } : { status: 200, headers: {}, body: LISTING };
    };
    let clock = 1_800_000_000_000;
    const ensure = async () => await new MinervaProvider(host, { platformSets: { n64: [PATH, GONE] } }, { now: () => clock }).ensureIndex("n64");
    assert.deepEqual((await ensure()).index!.sets.map((set) => set.path), [PATH, GONE]);
    gone = true;
    clock += LISTING_TTL_MS;
    const { index } = await ensure();
    assert.deepEqual(index!.sets.map((set) => set.path), [PATH]);
    assert.deepEqual(index!.unreadable.map((set) => set.set), [GONE]);
    assert.equal(index!.unread, undefined, "an answer, not a failure to ask again about");
  });
});

describe("the release source", () => {
  async function firstSource(): Promise<PlayableSource> {
    const answer = await provider().release({
      title: "Tetris",
      wanted: "Tetris (World).zip",
      platformSlug: "n64",
    });
    assert.equal(answer.sources.length, 1, JSON.stringify(answer.reasons));
    return answer.sources[0]!;
  }

  it("puts the magnet in release, not in url", async () => {
    const source = await firstSource();
    assert.equal(source.pattern, "release");
    // The whole point: `url` is not read for a release source, so a magnet there is
    // dropped and the engine answers ErrSourceUnavailable.
    assert.equal(source.url, undefined);
    assert.match(source.release?.magnet ?? "", /^magnet:\?xt=urn:btih:/);
  });

  it("names the member inside the torrent", async () => {
    // `release.file` is what makes a non-video member selectable (ether#479); without it
    // Ether picks "the largest video" and every ROM torrent fails with errNoVideo.
    const source = await firstSource();
    assert.equal(source.release?.file, "Tetris (World).zip");
  });

  it("names the member inside the set's zip, and never sets fileHint", async () => {
    // At v0.3.16 a selected zip is unwrapped only with a `container` (or `fileHint`, which is the
    // member name). Without either, Ether served the torrentzip itself: measured live on Virtual Boy.
    // `fileHint` equal to the zip's own name looked for the zip inside itself and failed.
    const source = await firstSource();
    assert.deepEqual(Object.keys(source.release ?? {}).sort(), ["file", "fileCount", "infoHash", "magnet"]);
    assert.equal(source.pattern, "release");
    assert.deepEqual(source.container, { format: "", volumes: [], memberIndex: 0 });
    assert.equal(source.mime, "application/octet-stream");
  });

  it("names a disc's track when the catalogue's file is inside the set's zip", () => {
    assert.deepEqual(memberOf("Game (USA).zip", "Game (USA) (Track 1).bin").container?.member, "Game (USA) (Track 1).bin");
    assert.equal(memberOf("Game (USA).zip", "game (u).bin").container?.memberIndex, 0);
    assert.deepEqual(memberOf("Game (USA).iso", "Game (USA).iso"), {});
  });

  it("names no member that might differ in case or extension from the one inside", () => {
    // Live: asking for such a name inside a zip that holds a .vb failed the open.
    assert.equal(memberOf("Red Alarm (Japan).zip", "red alarm (japan).bin").container?.memberIndex, 0);
    assert.equal(memberOf("Red Alarm (Japan).zip", "Red Alarm (Japan).bin").container?.memberIndex, 0);
    assert.equal(memberOf("Red Alarm (Japan).zip", "Red Alarm (Japan).vb").container?.memberIndex, 0);
    assert.equal(memberOf("Game (USA).zip", "game (usa) (track 1).bin").container?.memberIndex, 0);
  });

  it("carries the unescaped magnet", async () => {
    const source = await firstSource();
    assert.ok(!(source.release?.magnet ?? "").includes("&amp;"));
    assert.equal(source.release?.magnet, `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient`);
  });

  it("uses one magnet for every file of the set", async () => {
    // Two rows, one torrent: the member is what differs.
    const instance = provider();
    const first = await instance.release({ title: "Tetris", platformSlug: "n64" });
    const second = await instance.release({ title: "Mario & Yoshi", platformSlug: "n64" });
    assert.equal(first.sources[0]?.release?.magnet, second.sources[0]?.release?.magnet);
    assert.notEqual(first.sources[0]?.release?.file, second.sources[0]?.release?.file);
  });

  it("invents no size, because a rounded listing figure is not the member's length", async () => {
    assert.equal((await firstSource()).size, undefined);
  });

  it("says the answer is not verified, rather than implying parity", async () => {
    const answer = await provider().release({ title: "Tetris", platformSlug: "n64" });
    assert.ok(answer.reasons.some((reason) => reason.includes("NOT verified")));
  });
});

describe("the reasons, which are the point", () => {
  it("says a missing title is missing rather than answering nothing", async () => {
    // A confident empty answer is the failure mode: a viewer must be able to tell "not on
    // minerva" from "this plugin cannot serve that".
    const answer = await provider().release({ title: "Zelda", platformSlug: "n64" });
    assert.deepEqual(answer.sources, []);
    assert.ok(answer.reasons.some((reason) => reason.includes("no file named Zelda")));
  });

  it("says which platform has no set configured", async () => {
    const answer = await provider().release({ title: "Tetris", platformSlug: "snes" });
    assert.deepEqual(answer.sources, []);
    assert.ok(answer.reasons.some((reason) => reason.includes("names no minerva set for snes")));
  });

  it("says an unreadable set could not be read", async () => {
    const instance = provider({ body: REDIRECT });
    const answer = await instance.release({ title: "Tetris", platformSlug: "n64" });
    assert.deepEqual(answer.sources, []);
    assert.ok(answer.reasons.some((reason) => reason.includes("trailing '/'")));
    assert.ok(answer.reasons.some((reason) => reason.includes("no set for n64 could be read")));
  });

  it("answers from a stale index when the refresh cannot run", async () => {
    // A file name inside a torrent does not move often, and Ether's debrid refuses a
    // selector that is gone rather than serving the wrong member.
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 200, headers: {}, body: LISTING });
    await new MinervaProvider(host, DESCRIPTOR).release({ title: "Tetris", platformSlug: "n64" });
    // Clock far past the TTL, network now broken.
    host.http.fetch = async () => ({ status: 500, headers: {}, body: "" });
    const stale = new MinervaProvider(host, DESCRIPTOR, { now: () => Date.now() + 400 * 24 * 3600 * 1000 });
    const answer = await stale.release({ title: "Tetris", platformSlug: "n64" });
    assert.equal(answer.sources.length, 1);
    // Each set's last list stands in for the one that could not be read, so the index is built from them.
    assert.ok(answer.reasons.some((reason) => reason.includes("so the last one is used")), answer.reasons.join(" | "));
  });
});

describe("provider identity and the opt-in", () => {
  it("has a stable key and is recognisable for the route", () => {
    assert.equal(provider().key, KEY);
    assert.ok(isMinerva(provider()));
    assert.ok(!isMinerva({ key: "archive_org" }));
  });

  it("is not loaded by default", () => {
    const loaded = loadProviders(new MemoryHost());
    assert.deepEqual(
      loaded.providers.map((candidate) => candidate.key),
      ["archive_org", "enroms", "picowesome"],
    );
  });

  it("takes its sets from the r-Roms index, and has none when r-Roms is off", async () => {
    const host = await hostWithRRoms(LISTING);
    const on = loadProviders(host, { enabled: ["minerva", "rroms"] });
    assert.deepEqual(on.errors, []);
    const minerva = on.providers[0];
    assert.ok(minerva && isMinerva(minerva));
    assert.deepEqual(await minerva.setsFor("n64"), ["No-Intro/Nintendo - Nintendo 64 (BigEndian)/"]);

    const off = loadProviders(host, { enabled: ["minerva"] }).providers[0];
    assert.ok(off && isMinerva(off));
    assert.deepEqual(await off.setsFor("n64"), []);
  });
});

describe("finding a file by title", () => {
  it("matches the core title when the tags and extension name no No-Intro release", () => {
    // Measured live on Virtual Boy: the catalogue's title and file name share no tag with any entry.
    const file = (name: string) => ({ set: "s/", name, size: 1, key: nameKey(name) });
    const index = {
      platformSlug: "virtualboy",
      sets: [],
      files: [file("3-D Tetris (USA).zip"), file("Bound High (World) (Proto 1) [b].zip"), file("Bound High (Japan) (En) (Proto).zip"), file("Bound High (World) (Proto 2).zip")],
      unreadable: [],
      attempted: [],
      builtAt: "",
    };
    const found = provider().find(index, "Bound High! (Japan, USA, prototype)", "bound high (ju).bin");
    assert.equal(found.length, 3);
    assert.equal(found.slice(-1)[0]!.name, "Bound High (World) (Proto 1) [b].zip", "a bad dump goes last");
    assert.deepEqual(provider().find(index, "Some Game", "game\\sprites\\r.png"), [], "a letter is not looked for inside a word");
    assert.equal(provider().find(index, "Bou Nd Hi").length, 3, "a longer word, and those beside it, may be part of one");
  });
});

describe("the resolve route", () => {
  // The route is where this either works or is dead code, and it is the only place the
  // `release` shape actually reaches Ether.
  const item = {
    title: "Tetris",
    hints: {
      platformSlug: "n64",
      parts: [{ rom: "Tetris (World).zip", sha1: "a".repeat(40), crc32: "12345678", size: 32768 }],
    },
  };

  async function call(
    settings: Record<string, unknown> | undefined,
    given?: MemoryHost,
    path = "/ether/v1/kinds/platform/resolve",
  ): Promise<{
    sources: PlayableSource[];
    reasons: string[];
    pending?: boolean;
    job?: string;
  }> {
    const host = given ?? (await hostWithRRoms(LISTING));
    (host as unknown as { settings: unknown }).settings = { get: () => settings };
    cluster.configure({ host });
    const response = await cluster.dispatch({ method: "POST", path, body: item });
    return bodyOf(response) as { sources: PlayableSource[]; reasons: string[] };
  }

  const configured = sourcesFor(["minerva", "rroms"]);

  it("never fetches a listing in a playback call: it answers pending, and the job fetches", async () => {
    // Measured live: the Game Boy Advance listing is 2.6 MB and took 4 s to download, so a resolve
    // that fetched it overran its 5 s deadline, which Ether counts as a crash.
    const host = await hostWithRRoms(LISTING);
    const fetched: string[] = [];
    const inner = host.http.fetch;
    host.http.fetch = async (request) => {
      fetched.push(request.url);
      return await inner(request);
    };
    const first = await call(configured, host);
    assert.deepEqual(fetched, [], "the playback call fetched");
    assert.equal(first.pending, true, JSON.stringify(first));
    assert.equal(first.job, "/ether/job/prepare-item");

    const job = bodyOf(await (async () => {
      cluster.configure({ host });
      return await cluster.dispatch({ method: "POST", path: "/ether/job/prepare-item", body: item });
    })()) as { done?: boolean; progress?: string };
    assert.equal(job.done, true, JSON.stringify(job));
    assert.ok((fetched as string[]).some((url) => url.includes("minerva")), "the job did not fetch the listing");
  });

  it("holds its lease seat for as long as a large file can take to download", async () => {
    // A 3 GB disc at the assumed 1 MB/s is 50 minutes: past the 10-minute lease, after which the seat
    // would count as abandoned and two more jobs could start beside the download.
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => configured };
    const held: number[] = [];
    const put = host.kv.put.bind(host.kv);
    host.kv.put = async (key: string, value: string) => {
      if (key.startsWith("lease:v2:held:/ether/job/prepare-item")) held.push((JSON.parse(value) as { until: number }).until - Date.now());
      return await put(key, value);
    };
    const large = { ...item, hints: { ...item.hints, parts: [{ ...item.hints.parts[0]!, size: 3_000_000_000 }] } };
    cluster.configure({ host });
    await cluster.dispatch({ method: "POST", path: "/ether/job/prepare-item", body: large });
    assert.ok(held.some((ms) => ms > 45 * 60_000), `seat held for ${JSON.stringify(held)} ms`);
  });

  it("serves a file already verified even when no searching source is on, instead of looping on pending", async () => {
    // Measured live: archive.org off, r-Roms and Minerva on. The job verified the file from an
    // r-Roms set; the retried resolve skipped the verified blob, asked Minerva, got pending, and
    // every Play looped job → pending until it gave up.
    const host = await hostWithRRoms(LISTING);
    const bytes = new TextEncoder().encode("verified bytes");
    const blob = await new BlobStore(host, LIBRARY_KEY).put("tetris.zip", bytes);
    await rememberVerified(host.kv, item.hints.parts[0]!.sha1, { blob, size: bytes.length, at: "2026-11-20T00:00:00.000Z" });
    const answer = await call(configured, host);
    assert.notEqual(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
    assert.notEqual(answer.sources[0]!.pattern, "release");
  });

  it("offers a release source carrying the magnet and the member", async () => {
    const host = await hostWithRRoms(LISTING);
    await call(configured, host);
    await call(configured, host, "/ether/job/prepare-item");
    const answer = await call(configured, host);
    const release = answer.sources.find((source) => source.pattern === "release");
    assert.ok(release, `expected a release source, got ${JSON.stringify(answer.sources)}`);
    assert.match(release.release?.magnet ?? "", /^magnet:\?xt=urn:btih:/);
    // Ether's debrid needs the hash itself; it does not parse the magnet.
    assert.match(release.release?.infoHash ?? "", /^[0-9a-f]{40}$/i);
    assert.equal(release.release?.file, "Tetris (World).zip");
    // Never `url`: that is the mistake this pins.
    assert.equal(release.url, undefined);
    // No DAT entry has the catalogue's checksum, so it is a trusted set's name match (ADR-0049): no
    // checksum declared, which Ether would refuse it by.
    assert.equal(release.sha1s, undefined);
    assert.match(release.label ?? "", /matched by name/);
  });

  it("waits for the verified answer instead of offering a torrent while it is pending", async () => {
    // Minerva's sources come after every verified one. With Internet Archive on and the
    // platform's index not built yet, the verified answer is *pending*, not absent. Found on the
    // first live v0.3.15 install: Minerva's releases were returned instead, and failed at once on
    // an install with no debrid service.
    const answer = (await call(sourcesFor(["archive_org", "minerva", "rroms"]))) as {
      sources: PlayableSource[];
      reasons: string[];
      pending?: boolean;
      job?: string;
    };
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(answer.sources.filter((source) => source.pattern === "release").length, 0);
  });

  describe("before archive.org, for a small file the debrid holds (ADR-0034)", () => {
    const both = sourcesFor(["archive_org", "minerva", "rroms"]);

    async function withIndexAndDebrid(files: (hash: string) => string[], cached = true): Promise<{ host: MemoryHost; asked: string[] }> {
      clearReleaseFilesMemo();
      const host = await hostWithRRoms(LISTING);
      await call(configured, host);
      await call(configured, host, "/ether/job/prepare-item");
      const asked: string[] = [];
      (host as unknown as { sources: unknown }).sources = {
        resolve: async (query: { kind: string; infoHash: string }) => {
          asked.push(query.kind);
          return { candidates: [{ infoHash: query.infoHash, cached, files: files(query.infoHash).map((path, index) => ({ index, path })) }] };
        },
      };
      return { host, asked };
    }

    it("offers the release first when the debrid holds the torrent and lists the file", async () => {
      const { host, asked } = await withIndexAndDebrid(() => ["Minerva_Myrient/No-Intro/Nintendo 64/Tetris (World).zip"]);
      const answer = await call(both, host);
      assert.equal(answer.sources[0]?.pattern, "release", JSON.stringify(answer));
      assert.notEqual(answer.pending, true);
      assert.deepEqual(asked, ["release_files"]);
      await call(both, host);
      assert.deepEqual(asked, ["release_files"], "the verdict is kept for the next play");
    });

    it("offers a large file from the debrid too, with no cap on a member Ether extracts", async () => {
      // A 700 MB disc out of archive.org is a whole download before a byte is served (a compressed
      // member is extracted whole); a torrent's file is a plain file Ether can stream. `maxBytes`
      // under the size is what makes Ether stream it behind its digest check rather than read it
      // whole inside one 30 s open (`kindstream.applyDigests`, v0.3.18).
      const { host } = await withIndexAndDebrid(() => ["Minerva_Myrient/No-Intro/Nintendo 64/Tetris (World).zip"]);
      const big = { ...item, hints: { ...item.hints, parts: [{ ...item.hints.parts[0]!, size: 700 * 1024 * 1024 }] } };
      (host as unknown as { settings: unknown }).settings = { get: () => both };
      cluster.configure({ host });
      const answer = bodyOf(await cluster.dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: big })) as { sources: PlayableSource[] };
      const release = answer.sources[0];
      assert.equal(release?.pattern, "release", JSON.stringify(answer));
      // Minerva's file is a member of a torrentzip, which Ether extracts whole: a cap would refuse it.
      assert.ok(release?.container !== undefined);
      assert.equal(release?.maxBytes, undefined);
    });

    it("tells Ether how many files the torrent holds, on the check and on the release (#709)", async () => {
      // TorBox's cache check cannot see a torrent it holds only as a zip; Ether v0.3.18 tries a
      // cached-only add instead when it knows the torrent has 100+ files.
      clearReleaseFilesMemo();
      const host = await hostWithRRoms(LISTING);
      await call(configured, host);
      await call(configured, host, "/ether/job/prepare-item");
      const queries: Array<Record<string, unknown>> = [];
      (host as unknown as { sources: unknown }).sources = {
        resolve: async (query: Record<string, unknown>) => {
          queries.push(query);
          return { candidates: [{ infoHash: query.infoHash, cached: true, files: [{ index: 0, path: "Minerva_Myrient/No-Intro/Nintendo 64/Tetris (World).zip" }] }] };
        },
      };
      const answer = await call(both, host);
      const release = answer.sources[0]?.release as { fileCount?: number } | undefined;
      assert.ok((release?.fileCount ?? 0) > 0, JSON.stringify(answer.sources[0]));
      assert.equal(queries[0]?.fileCount, release?.fileCount);
    });

    it("offers the release first when the debrid holds the torrent only as its own zip (#709)", async () => {
      const { host } = await withIndexAndDebrid(() => ["Minerva_Myrient.zip"]);
      const answer = await call(both, host);
      assert.equal(answer.sources[0]?.pattern, "release", JSON.stringify(answer));
    });

    it("keeps archive.org first when the debrid's copy lists other files and not this one", async () => {
      const { host } = await withIndexAndDebrid(() => ["Minerva_Myrient/No-Intro/Nintendo 64/A.zip", "Minerva_Myrient/No-Intro/Nintendo 64/B.zip", "Minerva_Myrient/No-Intro/Nintendo 64/C.zip"]);
      const answer = await call(both, host);
      assert.equal(answer.sources.filter((source) => source.pattern === "release").length, 0, JSON.stringify(answer));
    });

    it("keeps archive.org first when the debrid would have to fetch the torrent", async () => {
      const { host } = await withIndexAndDebrid(() => ["Minerva_Myrient/No-Intro/Nintendo 64/Tetris (World).zip"], false);
      const answer = await call(both, host);
      assert.equal(answer.sources.filter((source) => source.pattern === "release").length, 0, JSON.stringify(answer));
    });
  });

  it("offers nothing when the provider is not enabled", async () => {
    const answer = await call(sourcesFor(["archive_org"]));
    assert.equal(answer.sources.filter((source) => source.pattern === "release").length, 0);
  });

  it("offers nothing when r-Roms is off, and says why", async () => {
    // Minerva's sets come only from the r-Roms index, so turning r-Roms off leaves it nothing.
    const answer = await call(sourcesFor(["minerva"]));
    assert.equal(answer.sources.filter((source) => source.pattern === "release").length, 0);
    assert.ok(answer.reasons.some((reason) => reason.includes("r-Roms source is turned off")));
  });

  it("reports a platform the r-Roms index names no set for", async () => {
    const providerWithout = new MinervaProvider(new MemoryHost(), {});
    const answer = await providerWithout.release({ title: "Doom", platformSlug: "windows" });
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.reasons.some((reason) => reason.includes("names no minerva set for windows")));
  });

  it("keeps the index in the blob cache, behind a versioned, per-platform KV key", async () => {
    // Not in KV itself: a listing is ~280 KB parsed, and KV's quota is 50 MiB for everything.
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 200, headers: {}, body: LISTING });
    await new MinervaProvider(host, DESCRIPTOR).release({ title: "Tetris", platformSlug: "n64" });
    const stored = await host.kv.get(minervaKey("n64"));
    assert.ok(typeof stored === "string" && stored.startsWith("blob:"), String(stored));
    const text = new TextDecoder().decode(await new BlobStore(host, LIBRARY_KEY).read(stored));
    assert.ok(text.includes("No-Intro/Nintendo - Nintendo 64"));
  });

});

describe("telling dumps apart by the set's DAT", () => {
  const VB = "No-Intro/Nintendo - Virtual Boy/";
  // Measured: libretro-database v1.22.1 `metadat/no-intro/Nintendo - Virtual Boy.dat`.
  const DAT = `clrmamepro (
	name "Nintendo - Virtual Boy"
)
game (
	name "Bound High (World) (Proto 2)"
	rom ( name "Bound High (World) (Proto 2).vb" size 2097152 crc E365DDD3 sha1 C9D4181ED56E2520AE42A74AFAEAFF9902180F86 )
)
game (
	name "Red Alarm (Japan)"
	rom ( name "Red Alarm (Japan).vb" size 1048576 crc 7E85C45D sha1 F5057FA9BFD9D60B9DCFC004CFDD12AA8EB1CB4A )
)
game (
	name "Red Alarm (USA)"
	rom ( name "Red Alarm (USA).vb" size 1048576 crc AA10A7B4 sha1 494FA60CB8997880B4E8CD3270B21D6C2768A48A )
)
`;
  const VB_LISTING = `<html><body>
${ROW("Bound High (Japan) (En) (Proto).zip", 1, "300 KB")}
${ROW("Bound High (World) (Proto 1) [b].zip", 2, "300 KB")}
${ROW("Bound High (World) (Proto 2).zip", 3, "300 KB")}
${ROW("Red Alarm (Japan).zip", 4, "500 KB")}
${ROW("Red Alarm (USA).zip", 5, "500 KB")}
</body></html>`;

  function vbHost(dat: { status: number; body: string } = { status: 200, body: DAT }): { host: MemoryHost; urls: string[] } {
    const host = new MemoryHost();
    const urls: string[] = [];
    host.http.fetch = async (request) => {
      urls.push(request.url);
      if (request.url.startsWith(DAT_BASE)) return { status: dat.status, headers: {}, body: dat.body };
      return { status: 200, headers: {}, body: VB_LISTING };
    };
    return { host, urls };
  }
  const vb = (host: MemoryHost): MinervaProvider => new MinervaProvider(host, { platformSets: { virtualboy: VB } });

  it("reads a No-Intro or Redump set's DAT from the pinned libretro-database, and nothing else's", () => {
    assert.equal(datUrlFor(VB), `${DAT_BASE}no-intro/Nintendo%20-%20Virtual%20Boy.dat`);
    assert.equal(datUrlFor("Redump/Sony - PlayStation/"), `${DAT_BASE}redump/Sony%20-%20PlayStation.dat`);
    assert.equal(datUrlFor("TOSEC/Something/"), null);
  });

  it("offers the file whose DAT entry has the catalogue's SHA-1, taking a No-Intro zip's one ROM", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Red Alarm (Japan)",
      wanted: "red alarm (japan).bin",
      platformSlug: "virtualboy",
      expected: { sha1: "f5057fa9bfd9d60b9dcfc004cfdd12aa8eb1cb4a" },
    });
    assert.deepEqual(answer.sources.map((source) => source.release?.file), ["Red Alarm (Japan).zip"]);
    // No-Intro: the first member, since libretro's extension is not always No-Intro's.
    assert.equal(answer.sources[0]?.container?.memberIndex, 0);
    assert.ok(answer.reasons.some((reason) => reason.includes("DAT entry has the catalogue's digest")));
  });

  it("offers a file whose DAT entry is another good dump the catalogue accepts", async () => {
    const { host } = vbHost();
    const proto2 = "c9d4181ed56e2520ae42a74afaeaff9902180f86";
    const answer = await vb(host).release({
      title: "Bound High! (Japan, USA, prototype)",
      wanted: "bound high (ju).bin",
      platformSlug: "virtualboy",
      expected: { sha1: "1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01", alt: [proto2] },
    });
    const offered = answer.sources.find((source) => source.release?.file === "Bound High (World) (Proto 2).zip");
    assert.ok(offered, JSON.stringify(answer.sources.map((source) => source.release?.file)));
    assert.deepEqual(offered.sha1s, ["1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01", proto2]);
  });

  it("finds the catalogue's dump by digest when no title would match it", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Some Other Name",
      platformSlug: "virtualboy",
      expected: { crc32: "7E85C45D", size: 1048576 },
    });
    assert.equal(answer.sources[0]?.release?.file, "Red Alarm (Japan).zip");
  });

  it("never offers a file the DAT says is another dump, and keeps an unlisted one as a last resort", async () => {
    // The catalogue's Bound High is TOSEC's JP-US prototype, which No-Intro does not list.
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Bound High! (Japan, USA, prototype)",
      wanted: "bound high (ju).bin",
      platformSlug: "virtualboy",
      expected: { sha1: "1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01" },
    });
    const files = answer.sources.map((source) => source.release?.file);
    assert.ok(!files.includes("Bound High (World) (Proto 2).zip"), files.join());
    assert.ok(files.includes("Bound High (Japan) (En) (Proto).zip"), files.join());
    assert.ok(answer.reasons.some((reason) => reason.includes("Proto 2).zip is a different dump")));
    assert.ok(answer.reasons.some((reason) => reason.includes("NOT verified")));
  });

  it("declares the catalogue's digests and size on a matched source, for a host that checks them", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Red Alarm (Japan)",
      platformSlug: "virtualboy",
      expected: { sha1: "F5057FA9BFD9D60B9DCFC004CFDD12AA8EB1CB4A", crc32: "7E85C45D", size: 1048576 },
    });
    const source = answer.sources[0]!;
    // Lower-case hex, the catalogue's values: Ether v0.3.17 checks them against the served member.
    assert.deepEqual(source.sha1s, ["f5057fa9bfd9d60b9dcfc004cfdd12aa8eb1cb4a"]);
    assert.deepEqual(source.crc32s, ["7e85c45d"]);
    assert.equal(source.size, 1048576);
    // No `maxBytes`: the host's default is its cache quota, and a smaller one refuses a deflated member.
    assert.equal((source as { maxBytes?: number }).maxBytes, undefined);
    const said = answer.reasons.join(" ");
    assert.match(said, /which Ether checks against the served file/);
  });

  it("declares the catalogue's digest on an unknown last-resort file, so a verifying host can refuse it", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Bound High! (Japan, USA, prototype)",
      wanted: "bound high (ju).bin",
      platformSlug: "virtualboy",
      expected: { sha1: "1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01", crc32: "ABC", size: 2097152 },
    });
    const unknown = answer.sources.find((source) => source.release?.file === "Bound High (Japan) (En) (Proto).zip");
    assert.ok(unknown, JSON.stringify(answer.sources));
    assert.deepEqual(unknown.sha1s, ["1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01"]);
    // A short CRC32 is padded, as Ether parses it as a number.
    assert.deepEqual(unknown.crc32s, ["00000abc"]);
    assert.equal(unknown.size, 2097152);
    // Still never the file the DAT names as another dump, whatever the host checks.
    assert.ok(!answer.sources.some((source) => source.release?.file === "Bound High (World) (Proto 2).zip"));
    const said = answer.reasons.join(" ");
    assert.match(said, /NOT verified/);
    assert.match(said, /which Ether checks against the served file/);
  });

  it("declares every good dump of a file with several, and no CRC32 or size, which only one is known for", async () => {
    const { host } = vbHost();
    const other = "0123456789abcdef0123456789abcdef01234567";
    const answer = await vb(host).release({
      title: "Bound High! (Japan, USA, prototype)",
      wanted: "bound high (ju).bin",
      platformSlug: "virtualboy",
      expected: { sha1: "1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01", crc32: "ABC", size: 2097152, alt: [other.toUpperCase()] },
    });
    const unknown = answer.sources.find((source) => source.release?.file === "Bound High (Japan) (En) (Proto).zip");
    assert.ok(unknown, JSON.stringify(answer.sources));
    // Ether accepts a copy matching any one (ether#1331).
    assert.deepEqual(unknown.sha1s, ["1196ef8b9a96a0ff2f3634f8eb1c4865c0fb6b01", other]);
    // Another dump's CRC32 and size are not kept: declaring the record's would refuse that dump.
    assert.equal(unknown.crc32s, undefined);
    assert.equal(unknown.size, undefined);
  });

  it("keeps the matched file alone when one exists, since the plugin cannot tell a verifying host", async () => {
    // On v0.3.16 an unknown file after the matched one would stream unchecked whenever the matched
    // one failed to open.
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Red Alarm",
      platformSlug: "virtualboy",
      expected: { sha1: "f5057fa9bfd9d60b9dcfc004cfdd12aa8eb1cb4a" },
    });
    assert.deepEqual(answer.sources.map((source) => source.release?.file), ["Red Alarm (Japan).zip"]);
  });

  it("adds no field to Ether's source but the digest lists the catalogue has", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Red Alarm (Japan)",
      platformSlug: "virtualboy",
      expected: { crc32: "7E85C45D" },
    });
    const source = answer.sources[0]!;
    // `core.PlayableSource`'s fields before digests, which the lists of v0.4.0 join (ether#1331).
    const known = new Set(["path", "id", "label", "pattern", "mime", "size", "durationSec", "url", "headers", "blobRef", "sha256", "maxBytes", "expiresAt", "container", "release"]);
    // `origin` is the plugin's own and the resolve route drops it before Ether reads the reply.
    assert.equal(source.origin, "release");
    const extra = Object.keys(source).filter((key) => !known.has(key) && key !== "origin");
    assert.deepEqual(extra.sort(), ["crc32s"]);
    assert.equal(source.sha1s, undefined);
    assert.deepEqual(source.crc32s, ["7e85c45d"]);
    // No catalogue size, so none is invented.
    assert.equal(source.size, undefined);
    assert.equal(source.release?.file, "Red Alarm (Japan).zip");
    assert.equal(source.container?.memberIndex, 0);
  });

  it("offers a confident name match without a checksum when none is known to match (ADR-0049)", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({ title: "Red Alarm (Japan)", platformSlug: "virtualboy" });
    assert.equal(answer.sources[0]?.sha1s, undefined);
    assert.equal(answer.sources[0]?.crc32s, undefined);
    assert.match(answer.sources[0]?.label ?? "", /trusted r-Roms set, matched by name/);
    assert.equal(answer.sources[0]?.container?.memberIndex, 0, "a cartridge's file is served from inside its zip");
    assert.match(answer.reasons.join(" "), /matched by name in a set r-Roms names/);
  });

  it("does not offer a disc platform's zip, which would be served whole under the catalogue's file name (#5)", async () => {
    // Changed by #5. A disc platform's trusted zip was offered whole (an RVZ inside, say), while the
    // RomM listing named the catalogue's ISO and its size: Argosy refuses the smaller file and Grout
    // saves the zip under the ISO's name. A release is found by a search at play time, which the
    // listing cannot know, so it is not served under a listing that does not describe it (ADR-0070).
    const { host } = vbHost();
    const minerva = vb(host);
    const index = (await minerva.ensureIndex("virtualboy", {})).index!;
    const file = index.files.find((entry) => entry.name === "Red Alarm (Japan).zip")!;
    assert.equal(minerva.trustedSource(index, file, "Red Alarm (Japan).iso", "ngc"), null);
    assert.equal(minerva.trustedSource(index, { ...file, name: "Red Alarm (Japan).rvz" }, "Red Alarm (Japan).iso", "ngc"), null, "nor a loose file of another format");
    assert.ok(minerva.trustedSource(index, file, "", "virtualboy"), "a cartridge's file is still served from inside its zip");
  });

  it("offers nothing when every file for the title is another dump", async () => {
    const { host } = vbHost();
    const answer = await vb(host).release({
      title: "Red Alarm",
      platformSlug: "virtualboy",
      expected: { sha1: "0000000000000000000000000000000000000000" },
    });
    assert.deepEqual(answer.sources, []);
    assert.ok(answer.reasons.some((reason) => reason.includes("is the catalogue's dump")));
  });

  it("stores a missing DAT as missing, and does not ask again", async () => {
    const { host, urls } = vbHost({ status: 404, body: "" });
    await vb(host).ensureIndex("virtualboy");
    assert.ok(await host.kv.get(datKey(VB)));
    const before = urls.length;
    await vb(host).build("virtualboy", [VB]);
    assert.equal(urls.filter((url) => url.startsWith(DAT_BASE)).length, 1);
    assert.equal(urls.length, before);
  });

  it("waits for the job when a playback call would have to fetch the DAT", async () => {
    // The listing is stored, the DAT is not: answering would offer files unchecked for a day.
    const { host, urls } = vbHost();
    const listingOnly = vb(host);
    host.http.fetch = async (request) => {
      urls.push(request.url);
      if (request.url.startsWith(DAT_BASE)) return { status: 503, headers: {}, body: "" };
      return { status: 200, headers: {}, body: VB_LISTING };
    };
    await listingOnly.build("virtualboy", [VB]);
    const answer = await vb(host).release({ title: "Red Alarm (Japan)", platformSlug: "virtualboy" }, { fetch: false });
    assert.equal(answer.pending, true);
  });
});

describe("which roms of a DAT game a set's file holds", () => {
  const n64 = [
    { name: "Super Mario 64 (USA).z64", size: 8388608, crc32: "3ce60709", sha1: "9bef1128717f958171a4afac3ed78ee2bb4e86ce" },
    { name: "Super Mario 64 (USA).v64", size: 8388608, crc32: "42c43204", sha1: "1002dd7b56aa0a59a9103f1fb3d57d6b161f8da7" },
  ];

  it("maps a set libretro names differently, with the variant it holds", () => {
    // Measured at the tag: libretro merges a game's variants, Minerva keeps one per set.
    const big = datSourceFor("No-Intro/Nintendo - Nintendo 64 (BigEndian)/");
    assert.equal(big?.url, `${DAT_BASE}no-intro/Nintendo%20-%20Nintendo%2064.dat`);
    assert.deepEqual(big?.exts, ["z64"]);
    assert.equal(datUrlFor("Redump/Sega - Mega CD & Sega CD/"), `${DAT_BASE}redump/Sega%20-%20Mega-CD%20-%20Sega%20CD.dat`);
  });

  it("keeps only the variant the set holds, so a byte-swapped file never matches the big-endian digest", () => {
    assert.deepEqual(romsFor("No-Intro/Nintendo - Nintendo 64 (ByteSwapped)/", n64, ["v64"])?.map((rom) => rom.name), ["Super Mario 64 (USA).v64"]);
  });

  it("calls a merged No-Intro game unknown when the set's name does not say which variant it holds", () => {
    assert.equal(romsFor("No-Intro/Nintendo - Nintendo 64/", n64, null), undefined);
  });

  it("keeps a Redump disc whole, whose .cue and .bin share a stem", () => {
    const disc = [
      { name: "Game (USA).cue", size: 80, crc32: "", sha1: "aa" },
      { name: "Game (USA).bin", size: 1000, crc32: "", sha1: "bb" },
    ];
    assert.equal(romsFor("Redump/Sega - Saturn/", disc, null)?.length, 2);
  });

  it("names a Redump track exactly, since a disc's zip holds several files", async () => {
    const host = new MemoryHost();
    const path = "Redump/Sega - Saturn/";
    host.http.fetch = async (request) => {
      if (request.url.startsWith(DAT_BASE)) {
        return {
          status: 200,
          headers: {},
          body: `clrmamepro (\n\tname "Sega - Saturn"\n)\ngame (\n\tname "Game (USA)"\n\trom ( name "Game (USA).cue" size 80 crc 00000001 sha1 1111111111111111111111111111111111111111 )\n\trom ( name "Game (USA) (Track 1).bin" size 1000 crc 00000002 sha1 2222222222222222222222222222222222222222 )\n)\n`,
        };
      }
      return { status: 200, headers: {}, body: `<html><body>${ROW("Game (USA).zip", 1, "1 MB")}</body></html>` };
    };
    const answer = await new MinervaProvider(host, { platformSets: { saturn: path } }).release({
      title: "Game (USA)",
      wanted: "game (usa) (track 1).bin",
      platformSlug: "saturn",
      expected: { sha1: "2222222222222222222222222222222222222222" },
    });
    assert.equal(answer.sources[0]?.container?.member, "Game (USA) (Track 1).bin");
  });
});

describe("a Minerva index built over several calls", () => {
  // Measured live on 3DS: eleven sets, the first nine of which took a whole job slice to read from
  // their stored listings, so each call stopped before the tenth and the job looped.
  const set = (path: string) => ({ path, magnet: `magnet:?xt=urn:btih:${path.length}`, infoHashes: [], files: 1 });
  const file = (path: string, name: string) => ({ set: path, name, size: 1, key: name });
  const index = (paths: string[], builtAt: string) => ({
    platformSlug: "3ds",
    sets: paths.map(set),
    files: paths.map((path) => file(path, `${path}game`)),
    unreadable: [],
    attempted: paths,
    builtAt,
  });

  it("keeps what earlier calls read and adds the rest, in the descriptor's order", () => {
    const paths = ["A/", "B/", "C/"];
    const merged = mergeIndexes(index(["A/", "C/"], "2026-11-20T00:00:00Z"), index(["B/"], "2026-11-21T00:00:00Z"), paths);
    assert.deepEqual(merged.attempted, paths);
    assert.deepEqual(merged.sets.map((entry) => entry.path), paths);
    assert.deepEqual(merged.files.map((entry) => entry.set), paths);
    assert.equal(merged.builtAt, "2026-11-20T00:00:00Z", "the oldest part decides when it is rebuilt");
  });
});

describe("Minerva listings fetched by maintenance", () => {
  it("fetches the first missing listing, then leaves a stored one alone", async () => {
    const { warmMinervaListing } = await import("../src/intake/minerva-warm.ts");
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["minerva", "rroms"]) };
    assert.equal(await host.kv.get(minervaKey("n64")), null);
    const first = await warmMinervaListing(host, ["n64"], Date.now() + 30_000);
    assert.equal(first?.slug, "n64", JSON.stringify(first));
    assert.notEqual(await host.kv.get(minervaKey("n64")), null, "stored, so a play can answer from it");
    assert.equal(await warmMinervaListing(host, ["n64"], Date.now() + 30_000), null, "nothing left to fetch");
  });

  it("reads a list Minerva takes a minute to send, which no fetch could wait for", async () => {
    // Measured 2026-12-24: NES's 7.4 MB page took 63 s and Game Boy Advance's 3.8 MB 37 s; Ether ends
    // `http.fetch` at 60 s at most, so those platforms never had an index.
    const { warmMinervaListing } = await import("../src/intake/minerva-warm.ts");
    const { LISTING_TIMEOUT_MS } = await import("../src/providers/minerva.ts");
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["minerva", "rroms"]) };
    const network = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => {
      if (request.url.includes("/browse/")) throw new Error("plugins: http.fetch: context deadline exceeded");
      return await network(request);
    };
    host.respond = (request) => (request.url.includes("/browse/") ? { status: 200, body: LISTING } : undefined);
    const warmed = await warmMinervaListing(host, ["n64"], Date.now() + 30_000);
    assert.equal(warmed?.done, true, JSON.stringify(warmed));
    assert.notEqual(await host.kv.get(minervaKey("n64")), null);
    const listing = host.cached.find((request) => request.url.includes("/browse/"));
    assert.equal(listing?.timeoutMs, LISTING_TIMEOUT_MS);
    assert.ok(host.deleted.length > 0, "the page is not kept");
  });

  it("reads a platform's sets again after a month, and keeps the old index if it cannot", async () => {
    const { warmMinervaListing, MINERVA_RETRY_MS } = await import("../src/intake/minerva-warm.ts");
    const { LISTING_TTL_MS } = await import("../src/providers/minerva.ts");
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["minerva", "rroms"]) };
    const real = Date.now;
    const start = real();
    let clock = start;
    Date.now = () => clock;
    try {
      const warm = async () => await warmMinervaListing(host, ["n64"], clock + 30_000);
      await noteFailure(host.kv, { platform: "n64", source: "Minerva index", reason: "not built", sample: "" });
      assert.equal((await warm())?.done, true);
      assert.deepEqual(await readFailures(host.kv), [], "an old failure is dropped once it is read");
      const pages = () => host.cached.filter((request) => request.url.includes("/browse/")).length;
      const before = pages();
      clock = start + LISTING_TTL_MS - 60_000;
      assert.equal(await warm(), null);
      clock = start + LISTING_TTL_MS + 60_000;
      assert.equal((await warm())?.progressed, true);
      assert.ok(pages() > before, "read again");

      const files = async () => (await new MinervaProvider(host, DESCRIPTOR).load("n64"))!.files;
      const held = await files();
      host.respond = (request) => (request.url.includes("/browse/") ? { status: 500, body: "" } : undefined);
      clock += LISTING_TTL_MS + 60_000;
      await warm();
      assert.deepEqual(await files(), held, "the old lists still answer");
      assert.equal((await readFailures(host.kv))[0]?.source, "Minerva index");
      assert.equal(await warm(), null, "not again at once");
      clock += MINERVA_RETRY_MS;
      host.respond = undefined;
      assert.equal((await warm())?.done, true);
      assert.deepEqual(await readFailures(host.kv), []);
    } finally {
      Date.now = real;
    }
  });

  it("reports nothing for a platform Minerva has no set for", async () => {
    const { warmMinervaListing } = await import("../src/intake/minerva-warm.ts");
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["minerva", "rroms"]) };
    await noteFailure(host.kv, { platform: "x68000", source: "Minerva index", reason: "not built", sample: "" });
    assert.equal(await warmMinervaListing(host, ["x68000"], Date.now() + 30_000), null);
    assert.deepEqual(await readFailures(host.kv), []);
  });

  it("sets a platform that got nowhere aside, so the ones after it are reached", async () => {
    const { warmMinervaListing, minervaDueKey } = await import("../src/intake/minerva-warm.ts");
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["minerva", "rroms"]) };
    // The provider finds its time already gone; the warm's own clock runs behind it.
    const late = () => Date.now() - 60_000;
    const stuck = await warmMinervaListing(host, ["n64"], Date.now() - 1_000, late);
    assert.deepEqual([stuck?.done, stuck?.progressed], [false, false]);
    assert.deepEqual(await readFailures(host.kv), [], "out of time is no failure");
    assert.notEqual(await host.kv.get(minervaDueKey("n64")), null);
    assert.equal(await warmMinervaListing(host, ["n64"], Date.now() + 30_000), null);
  });

  it("has the time to fetch a disc set's torrent, and stores the set", async () => {
    // Measured on the test instance (0.60.38, 2026-12-05): the warm had 8 s and a torrent is fetched
    // only with 8 s left, so Wii's set stopped before its torrent every slice and stored nothing.
    const { MINERVA_WARM_MS } = await import("../src/intake/minerva-warm.ts");
    const path = "Redump/Sony - PlayStation/";
    const host = new MemoryHost();
    const asked: string[] = [];
    host.http.fetch = async (request) => {
      asked.push(request.url);
      if (request.url.includes("/browse/")) return { status: 200, headers: {}, body: LISTING };
      return { status: 404, headers: {}, body: "" };
    };
    const minerva = new MinervaProvider(host, { platformSets: { psx: path } });
    const { index } = await minerva.ensureIndex("psx", { deadlineAt: Date.now() + MINERVA_WARM_MS });
    assert.ok(asked.some((url) => url.includes("/rom?id=")), `the torrent's page was asked: ${asked.join(", ")}`);
    assert.ok((index?.files.length ?? 0) > 0, "the set is indexed, with its listing's sizes");
    assert.notEqual(await host.kv.get(minervaKey("psx")), null, "stored, so the next slice moves on");
  });

  it("does nothing with Minerva off", async () => {
    const { warmMinervaListing } = await import("../src/intake/minerva-warm.ts");
    const host = await hostWithRRoms(LISTING);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["archive_org"]) };
    assert.equal(await warmMinervaListing(host, ["n64"], Date.now() + 30_000), null);
  });
});

describe("a play answered from Minerva's set (#2, #3)", () => {
  // Measured 2026-12-01, Nintendo DS: Minerva's No-Intro set holds the USA, Europe and Japan releases
  // of a game, and no DAT entry for any of them.
  const NDS_SET = "No-Intro/Nintendo - Nintendo DS (Decrypted)/";
  const NDS_PAGE = `<TableRow><TableCell>Nintendo - Nintendo DS (Decrypted)</TableCell><TableCell>
<a href="https://minerva-archive.org/browse/No-Intro/Nintendo%20-%20Nintendo%20DS%20(Decrypted)/">minerva</a></TableCell></TableRow>`;
  const KH = {
    title: "Kingdom Hearts - Re-coded (USA)",
    hints: {
      platformSlug: "nds",
      parts: [{ rom: "Kingdom Hearts - Re-coded (USA) (En,Fr,Es).nds", sha1: "b".repeat(40), crc32: "87654321", size: 268_435_456 }],
    },
  };

  /** A host whose r-Roms index names the DS set, its Minerva index built by a job from `rows`. */
  async function ndsHost(rows: string[], item: unknown = KH): Promise<MemoryHost> {
    const host = new MemoryHost();
    const listing = `<html><body>${rows.map((name, at) => ROW(name, at + 1, "200 MB")).join("")}</body></html>`;
    host.http.fetch = async (request) => {
      if (request.url.includes("raw.githubusercontent.com")) {
        return request.url.includes("/nintendo-ds/") ? { status: 200, headers: {}, body: NDS_PAGE } : { status: 404, headers: {}, body: "" };
      }
      return { status: 200, headers: {}, body: listing };
    };
    await new RRomsIndexer(host).build();
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["minerva", "rroms"]) };
    cluster.configure({ host });
    await cluster.dispatch({ method: "POST", path: "/ether/job/prepare-item", body: item });
    return host;
  }

  async function play(host: MemoryHost, item: unknown = KH): Promise<{ sources: PlayableSource[]; reasons: string[]; pending?: boolean; job?: string }> {
    cluster.configure({ host });
    return bodyOf(await cluster.dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: { item } })) as {
      sources: PlayableSource[];
      reasons: string[];
      pending?: boolean;
      job?: string;
    };
  }

  it("answers a USA entry with the USA release, never the Japanese one (#2)", async () => {
    const host = await ndsHost([
      "Kingdom Hearts - Re-coded (Europe) (En,Fr,De,Es,It).zip",
      "Kingdom Hearts - Re-coded (Japan).zip",
      "Kingdom Hearts - Re-coded (USA) (En,Fr,Es).zip",
    ]);
    assert.deepEqual(await new MinervaProvider(host, { platformSets: { nds: NDS_SET } }).setsFor("nds"), [NDS_SET], "the fixture names the DS set");
    const answer = await play(host);
    const files = answer.sources.map((source) => source.release?.file);
    assert.deepEqual(files, ["Kingdom Hearts - Re-coded (USA) (En,Fr,Es).zip"], JSON.stringify(answer));
  });

  it("offers no release of another region when the set has none of the catalogue's (#2)", async () => {
    // A `(USA)` game was answered with the set's `(Korea).zip`, which names no
    // language and so had the title's own key; Ether's digest check refused it, and the play got 503.
    const host = await ndsHost(["Kingdom Hearts - Re-coded (Europe) (En,Fr,De,Es,It).zip", "Kingdom Hearts - Re-coded (Japan).zip"]);
    const answer = await play(host);
    assert.deepEqual(answer.sources.map((source) => source.release?.file), [], JSON.stringify(answer));
    assert.match(answer.reasons.join(" | "), /Japan\)\.zip.*another region/);
  });

  const YS = {
    title: "Example Quest - Books I & II (USA)",
    hints: { platformSlug: "nds", parts: [{ rom: "Example Quest - Books I & II (USA).nds", sha1: "c".repeat(40), crc32: "11223344", size: 134_217_728 }] },
  };

  /**
   * A DS game as measured: its one Minerva release is in a torrent the debrid holds without
   * the file, and archive.org's built index has no entry for it. Minerva's index is built by a job
   * run with archive.org off, so that job's verdict was recorded under other sources.
   */
  async function ysHost(): Promise<MemoryHost> {
    clearReleaseFilesMemo();
    const host = await ndsHost(["Example Quest - Books I & II (USA).zip"], YS);
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string; infoHash?: string }) =>
        query.kind === "release_files"
          ? { candidates: [{ infoHash: query.infoHash, cached: true, files: ["Pokemon - Edicion Plata SoulSilver (Spain).zip", "A.zip", "B.zip"].map((path, index) => ({ index, path })) }] }
          : { candidates: [{ infoHash: HASH.toUpperCase(), cached: true }] },
    };
    // archive.org's index for the platform is built and has no entry for the game, so its local answer
    // is empty rather than pending, and the release source is asked.
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("nds", [
      { identifier: "some-nds-set", files: [{ name: "Another Game (USA).zip", size: 1_000_000 }] },
    ]);
    (host as unknown as { settings: unknown }).settings = { get: () => sourcesFor(["archive_org", "minerva", "rroms"]) };
    return host;
  }

  it("does not call a set incomplete for a file the debrid holds", async () => {
    // The question was given no more time than a lookup keeps back, so it was over before it was asked.
    clearReleaseFilesMemo();
    const file = "Example Quest - Books I & II (USA).zip";
    const second = { rom: "notes.txt", sha1: "d".repeat(40), crc32: "55667788", size: 10 };
    const hints = gameHints("nds", { id: 9, title: YS.title, parts: [...YS.hints.parts, second].map((part) => ({ ...part, region: "", revision: "" })) });
    const prepare = async (held: boolean): Promise<string> => {
      const host = await ndsHost([file], YS);
      (host as unknown as { sources: unknown }).sources = {
        resolve: async (query: { infoHash?: string }) => ({ candidates: [{ infoHash: query.infoHash, cached: held, ...(held ? { files: [{ index: 0, path: file }] } : {}) }] }),
      };
      cluster.configure({ host });
      return (bodyOf(await cluster.dispatch({ method: "POST", path: "/ether/job/prepare-item", body: { item: { title: YS.title, hints }, partIndex: 0 } })) as { progress: string }).progress;
    };
    assert.match(await prepare(true), /^Preparing file 2 of 2/);
    clearReleaseFilesMemo();
    assert.match(await prepare(false), /cannot be whole without Example Quest/);
  });

  /** The job Ether starts for a pending play, with the play's request as its payload. */
  async function job(host: MemoryHost): Promise<{ done?: boolean; progress?: string }> {
    cluster.configure({ host });
    return bodyOf(await cluster.dispatch({ method: "POST", path: "/ether/job/prepare-item", body: { item: YS } })) as { done?: boolean; progress?: string };
  }

  it("never offers a release whose debrid copy does not list the file, and leaves the play to the job (#3)", async () => {
    // Measured: a DS game was answered with this one release, in a torrent the debrid holds with many
    // files and not this one. The plugin had logged "not first (held, file not listed)"; Ether
    // refused the source as contradicting the answer, and the client got 409.
    // The job that built Minerva's index ran with archive.org off, so its "no source" verdict does not
    // hold now that it is on: this is still the game's first play under these sources.
    const host = await ysHost();
    const answer = await play(host, YS);
    assert.deepEqual(answer.sources.map((source) => source.release?.file), [], JSON.stringify(answer));
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.match(answer.reasons.join(" | "), /does not list/);
  });

  it("refuses the plays after a job that found nothing, rather than holding them pending (#3)", async () => {
    // Measured 2026-12-01 on 0.60.14: after the job found nothing, every resolve answered pending again,
    // Ether reran the job about every half minute, and the client's download sent nothing for ten
    // minutes, where it had been a 409 in 37 s.
    const host = await ysHost();
    const first = await play(host, YS);
    assert.equal(first.pending, true, JSON.stringify(first));
    const ran = await job(host);
    assert.equal(ran.done, true, JSON.stringify(ran));

    const next = await play(host, YS);
    assert.notEqual(next.pending, true, JSON.stringify(next));
    assert.equal(next.job, undefined);
    assert.deepEqual(next.sources, []);
    assert.match(next.reasons.join(" | "), /a job looked for this game .* and found no source/);
    assert.match(next.reasons.join(" | "), /does not list/, "the reasons still say why the release was not offered");
  });

  it("goes to the job again once the verdict lapses", async () => {
    const host = await ysHost();
    await play(host, YS);
    await job(host);
    const key = noSourceKey("nds", YS.hints.parts[0]!);
    const record = JSON.parse((await host.kv.get(key))!) as { at: string };
    await host.kv.put(key, JSON.stringify({ ...record, at: new Date(Date.now() - NO_SOURCE_MS - 1_000).toISOString() }));
    const again = await play(host, YS);
    assert.equal(again.pending, true, JSON.stringify(again));
    assert.equal(again.job, "/ether/job/prepare-item");
    assert.equal(await host.kv.get(key), null, "the lapsed verdict is forgotten");
  });

  it("goes to the job again when the owner changes the sources", async () => {
    const host = await ysHost();
    await play(host, YS);
    await job(host);
    // An indexer left out: another set of sources than the job looked with.
    const settings = { ...(sourcesFor(["archive_org", "minerva", "rroms"]) as Record<string, unknown>), indexerSkip: ["slow-one"] };
    (host as unknown as { settings: unknown }).settings = { get: () => settings };
    const again = await play(host, YS);
    assert.equal(again.pending, true, JSON.stringify(again));
  });

  it("plays a copy that appeared after the verdict", async () => {
    const host = await ysHost();
    await play(host, YS);
    await job(host);
    const bytes = new TextEncoder().encode("legacy of ys");
    const blob = await new BlobStore(host, LIBRARY_KEY).put("ys.nds", bytes);
    await rememberVerified(host.kv, YS.hints.parts[0]!.sha1, { blob, size: bytes.length, at: new Date().toISOString() });
    const answer = await play(host, YS);
    assert.notEqual(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
    assert.ok(answer.sources[0]!.blobRef, JSON.stringify(answer));
  });

  it("forgets the verdict when a later job proves a copy", async () => {
    const host = await ysHost();
    await play(host, YS);
    await job(host);
    const key = noSourceKey("nds", YS.hints.parts[0]!);
    assert.notEqual(await host.kv.get(key), null, "the job recorded its verdict");
    const bytes = new TextEncoder().encode("legacy of ys");
    const blob = await new BlobStore(host, LIBRARY_KEY).put("ys.nds", bytes);
    await rememberVerified(host.kv, YS.hints.parts[0]!.sha1, { blob, size: bytes.length, at: new Date().toISOString() });
    await job(host);
    assert.equal(await host.kv.get(key), null);
  });
});
