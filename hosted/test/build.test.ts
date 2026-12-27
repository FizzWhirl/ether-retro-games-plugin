// The owner's build job.
//
// This is the path an owner actually uses on a fresh install: a page action starts a
// continuation job, Ether calls it repeatedly, and each call ingests one platform and
// publishes it. The properties worth pinning are the ones a job driver depends on and
// a test can catch:
//
//   * `continueInMs` is present on every step that has work left, so the job is not
//     mistaken for finished after the first platform. (`continueInMs: 0` means
//     "immediately", not "done" — only `done: true` or an omitted field ends a job.)
//   * the continuation token is the only resume state, and a call given a token does
//     not redo the platforms it names.
//   * a platform that failed to ingest is not published, so a transient download
//     error does not empty a library that was working.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { labelOf } from "../src/sources/platform-label.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { KIND_KEY } from "../src/library.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { bestSellingFirst } from "../src/sources/platform-order.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { markBuildStarted } from "../src/intake/build-run.ts";
import { checkedKey, maintain } from "../src/intake/maintain.ts";
import { fingerprintKey } from "../src/sources/refresh.ts";

/** The platforms in the order a Build takes them. */
const ALL = bestSellingFirst(PINNED_PLATFORMS.filter((platform) => platform.url !== null));
const SERVED = ALL.slice(0, 2);

const SOFTLIST = `<softwarelist name="x" description="Test">
<software name="Alpha (USA)"><description>Alpha</description><part name="cart"><dataarea name="rom">
<rom name="alpha.bin" size="1024" crc="11111111" sha1="${"a".repeat(40)}"/>
</dataarea></part></software>
</softwarelist>`;

/** A Hasheous-shaped dump: one game document per member. */
function dumpZip(): Uint8Array {
  const game = {
    Name: "Alpha",
    Attributes: [
      {
        attributeName: "ROMs",
        Value: [{ Name: "alpha.bin", Size: 1024, Crc: "11111111", Sha1: "b".repeat(40), SignatureSource: "NoIntros" }],
      },
    ],
  };
  return zipBuild([{ name: "Alpha (1).json", data: utf8Encode(JSON.stringify(game)) }]);
}

/** Every platform answers with a body its own format can actually be read as. */
function host(): MemoryHost {
  const network: Record<string, { bytes: Uint8Array; contentType?: string }> = {};
  for (const target of SERVED) {
    network[target.url!] =
      target.format === "zip"
        ? { bytes: dumpZip(), contentType: "application/zip" }
        : { bytes: utf8Encode(SOFTLIST), contentType: "application/xml" };
  }
  return new MemoryHost({ network });
}

interface Step {
  done?: boolean;
  continueInMs?: number;
  progress?: string;
  continuation?: { done: string[] };
}

async function step(body: unknown = {}): Promise<Step> {
  const response = await dispatch({ method: "POST", path: "/ether/job/build-catalogue", body });
  assert.equal(response.status, 200);
  // An object body: the action-job runner unmarshals it into a struct and does not unwrap a JSON
  // string, so a stringified job response is `invalid job response`.
  assert.equal(typeof response.body, "object", "a job body must not be stringified");
  return response.body as unknown as Step;
}

/** A platform's console name, as a pattern: some hold brackets. */
const escaped = (slug: string): string => labelOf(slug).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("the build job", () => {
  it("ingests and publishes one platform, then asks to continue", async () => {
    const h = host();
    configure({ host: h });

    const first = await step();
    assert.equal(first.done, undefined, "a step with work left must not report done");
    assert.equal(first.continueInMs, 0);
    assert.deepEqual(first.continuation?.done, [SERVED[0]!.slug]);
    assert.match(first.progress ?? "", new RegExp(`^1 of ${ALL.length} platforms done\\. ${escaped(SERVED[0]!.slug)} is ready\\.$`));
    // The publish is what makes the console show anything.
    assert.ok(
      h.storedItems(KIND_KEY).some((item) => item.fields?.platformSlug === SERVED[0]!.slug),
      "the platform is a field on its games",
    );
  });

  it("imports on a new install with no settings at all", async () => {
    const h = host();
    h.settings.get = () => ({});
    configure({ host: h });
    await step();
    assert.ok(h.storedItems(KIND_KEY).length > 0);
  });

  it("handles a ZIP platform as readily as an XML one", async () => {
    const h = host();
    configure({ host: h });
    const zipped = SERVED.find((platform) => platform.format === "zip");
    assert.ok(zipped, "the first two pinned sources include a dump");

    const out = await step({ continuation: { done: SERVED.filter((p) => p.slug !== zipped.slug).map((p) => p.slug) } });
    assert.match(out.progress ?? "", new RegExp(`${escaped(zipped.slug)} is ready`));
    // Flat kind: the games point at their platform through the field, not a parent id.
    assert.ok(
      h.storedItems(KIND_KEY).some(
        (item) => item.fields?.platformSlug === zipped.slug && item.parentId === undefined,
      ),
    );
  });

  it("does not redo the platforms its token names", async () => {
    const h = host();
    configure({ host: h });
    const first = await step();
    const second = await step({ continuation: first.continuation });

    assert.deepEqual(second.continuation?.done, [SERVED[0]!.slug, SERVED[1]!.slug]);
    assert.match(second.progress ?? "", new RegExp(escaped(SERVED[1]!.slug)));
  });

  it("finishes once every platform is in the token", async () => {
    const h = host();
    configure({ host: h });
    const final = await step({ continuation: { done: ALL.map((platform) => platform.slug) } });

    assert.equal(final.done, true);
    assert.equal(final.continueInMs, undefined, "a finished job carries no continuation");
    assert.match(final.progress ?? "", new RegExp(`^All ${ALL.length} platforms are ready\\.$`));
  });

  it("does not publish a platform whose ingest failed", async () => {
    const h = host();
    configure({ host: h });
    // The first served source answers a page that is not a DAT.
    const download = h.http.fetchToCache!.bind(h.http);
    h.http.fetchToCache = (request) => {
      if (request.url === SERVED[0]!.url) throw new Error("plugins: fetchToCache HTTP 500");
      return download(request);
    };

    const first = await step();
    assert.match(first.progress ?? "", /could not be imported\.$/);
    assert.equal(h.storedItems(KIND_KEY).length, 0, "a failed platform publishes nothing");
    // It still advances: a platform that cannot be fetched must not wedge the job.
    assert.deepEqual(first.continuation?.done, [SERVED[0]!.slug]);
  });

  it("reports a publish failure without failing the whole step", async () => {
    const h = host();
    configure({ host: h });
    h.kinds!.upsert = () => {
      throw new Error("the item store refused the batch");
    };

    const first = await step();
    assert.match(first.progress ?? "", /adding it to the library is tried again by itself/);
    assert.equal(first.continueInMs, 0, "the ingest succeeded, so the job continues");
  });

  it("finishes a platform's first publish before it imports another", async () => {
    // Until it ends no device shows the platform, and the popular ones come first (ADR-0073).
    const h = host();
    configure({ host: h });
    const upsert = h.kinds!.upsert.bind(h.kinds!);
    h.kinds!.upsert = () => {
      throw new Error("the item store is busy");
    };
    const first = await step();
    h.kinds!.upsert = upsert;

    const second = await step({ continuation: first.continuation });
    assert.equal(second.progress, `1 of ${ALL.length} platforms done. Adding the games of ${labelOf(SERVED[0]!.slug)}.`);
    assert.deepEqual(second.continuation?.done, [SERVED[0]!.slug], "nothing else was imported");
    assert.ok(h.storedItems(KIND_KEY).some((item) => item.fields?.platformSlug === SERVED[0]!.slug));

    const third = await step({ continuation: second.continuation });
    assert.deepEqual(third.continuation?.done, [SERVED[0]!.slug, SERVED[1]!.slug]);
  });

  it("moves on from a platform Ether refuses, and does not call it ready at the end", async () => {
    const h = host();
    configure({ host: h });
    h.kinds!.upsert = () => {
      throw new Error("the item store refused the batch");
    };
    const first = await step();
    const second = await step({ continuation: first.continuation });
    assert.match(second.progress ?? "", /Adding the games of/);
    const third = await step({ continuation: second.continuation });
    assert.equal(third.continuation?.done.length, 2, "tried once more, then left to maintenance");

    const fourth = await step({ continuation: third.continuation });
    let final = await step({ continuation: { ...fourth.continuation, done: ALL.map((platform) => platform.slug) } });
    // The copies of the two are looked for first.
    for (let calls = 0; final.done !== true && calls < 50; calls += 1) final = await step({ continuation: final.continuation });
    assert.equal(final.done, true);
    const left = SERVED.map(({ slug }) => escaped(slug)).join(", ");
    assert.match(final.progress ?? "", new RegExp(`^${ALL.length - 2} of ${ALL.length} platforms are ready\\. ${left} are still being added, and follow by themselves\\.$`));
  });
});

/** `host()`, answering HEAD with an ETag for every served source, as archive.org and Hasheous do. */
function hostWithValidators(): MemoryHost {
  const h = host();
  const original = h.http.fetch.bind(h.http);
  h.http.fetch = (request) => {
    if ((request.method ?? "GET").toUpperCase() === "HEAD") {
      return { status: 200, headers: { etag: `"${request.url.length}"` }, body: "" };
    }
    return original(request);
  };
  return h;
}

describe("a platform the build imported", () => {
  it("records its source fingerprint and when it was checked", async () => {
    const h = hostWithValidators();
    configure({ host: h });

    await step();
    const slug = SERVED[0]!.slug;
    assert.match((await h.kv.get(fingerprintKey(slug))) ?? "", /etag/, "the source's validator is remembered");
    assert.ok(await h.kv.get(checkedKey(slug)), "and it counts as checked now");
  });

  it("is not re-imported by the next maintenance check", async () => {
    // Measured live: with no fingerprint recorded, the first check after a Build read every platform
    // as changed and re-imported and republished each one — about 300 s for 3ds alone.
    const h = hostWithValidators();
    configure({ host: h });
    const first = await step();
    await step({ continuation: first.continuation });
    // A day passes: the check is due, and the source has not moved.
    for (const platform of SERVED) await h.kv.delete(checkedKey(platform.slug));

    const summary = await maintain(h, { sources: SERVED.map((p) => ({ slug: p.slug, url: p.url! })), buildIndex: false });
    assert.equal(summary.refreshed, 0, "an unmoved source is not re-imported");
    assert.equal(summary.ingested, 0);
  });

  it("is not re-imported when maintenance imported it for the Build", async () => {
    const h = hostWithValidators();
    configure({ host: h });
    await markBuildStarted(h.kv);
    const sources = [{ slug: SERVED[0]!.slug, url: SERVED[0]!.url! }];
    const now = Date.now();
    const helped = await maintain(h, { sources, prebuilt: null, buildIndex: false, buildRun: { startedAt: now - 1_000, aliveUntil: now + 600_000 } });
    assert.equal(helped.ingested, 1, helped.detail);
    assert.ok(await h.kv.get(checkedKey(sources[0]!.slug)), "it counts as checked now");
    assert.match((await h.kv.get(fingerprintKey(sources[0]!.slug))) ?? "", /etag/);
    const next = await maintain(h, { sources, prebuilt: null, buildIndex: false });
    assert.equal(next.refreshed, 0, "an unmoved source is not re-imported");
  });

  it("is adopted when its publish failed, and maintenance publishes it without importing it again", async () => {
    // The fingerprint is the source the import read, recorded before the publish; a publish that
    // threw is maintenance phase 1's to finish (the import's `builtAt` is not the published one).
    const h = hostWithValidators();
    configure({ host: h });
    const upsert = h.kinds!.upsert;
    h.kinds!.upsert = () => {
      throw new Error("the item store refused the batch");
    };

    const first = await step();
    assert.match(first.progress ?? "", /adding it to the library is tried again by itself/);
    const slug = SERVED[0]!.slug;
    assert.match((await h.kv.get(fingerprintKey(slug))) ?? "", /etag/, "the import is current, published or not");

    // A day on, past any wait after the failure: published, and not imported again.
    h.kinds!.upsert = upsert;
    const later = Date.now() + 25 * 60 * 60_000;
    for (const platform of SERVED) await h.kv.delete(checkedKey(platform.slug));
    const summary = await maintain(h, { sources: [{ slug, url: SERVED[0]!.url! }], buildIndex: false, now: () => later });
    assert.equal(summary.refreshed, 0, "not re-imported");
    assert.equal(summary.ingested, 0);
    assert.ok(summary.published >= 1, summary.progress);
  });
});
