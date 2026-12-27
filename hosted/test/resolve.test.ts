// A job's resolve: every tier, cheapest first, with no clock.
//
// The tests below pin the order: a cached blob is served with no bytes moving, a file is verified by
// downloading it, and one over the caller's limit is declined with a reason.
//
// The provider is a stub here on purpose — search quality is not what this module
// decides. Its job is to make "found something" and "served something" two different
// events, and the digest is the gate between them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { sha1, sha256, zipBuild } from "../src/testing/digest.ts";
import { crc32 as crc32Of } from "../src/sources/crc32.ts";
import { BlobStore } from "../src/sources/blob.ts";
import {
  recallVerified,
  rememberVerified,
  resolveItem,
  verifiedKey,
} from "../src/intake/resolve.ts";
import type { ArchiveOrgProvider, Candidate } from "../src/providers/archiveorg.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const ROM = utf8Encode("a ROM with stable bytes");
const ROM_URL = "https://archive.org/download/item-1/game.bin";
/** A download limit the tests' large files are over, as an owner may set one. */
const LIMIT = { downloadLimit: 32 * 1024 * 1024 };

/**
 * A provider stub with every entry point.
 *
 * `byDigest` models tier 1 — a file the provider proved is ours — and defaults to null,
 * which is the case that has to fall back to names and downloading. `inWrappers` models
 * the archives a file might be inside.
 */
function provider(
  candidates: Candidate[],
  byDigest: Candidate | null = null,
  inWrappers: Candidate[] = [],
): ArchiveOrgProvider {
  return {
    candidates: async () => candidates,
    verified: async () => byDigest,
    wrappers: async () => inWrappers,
  } as unknown as ArchiveOrgProvider;
}

/**
 * A candidate that publishes **no** digest, which is the case that has to fall back
 * to downloading. Most archive.org data files do publish one, so this models the
 * less common shape deliberately.
 */
function plain(url: string, identifier = "item-1"): Candidate {
  return { url, name: "game.bin", identifier, size: null, sha1: "", md5: "", crc32: "" };
}

/** A candidate that publishes a digest — what makes tier 1 possible. */
function published(url: string, digests: { sha1?: string; crc32?: string; size?: number | null }, identifier = "item-1"): Candidate {
  return {
    url,
    name: "game.bin",
    identifier,
    size: digests.size ?? null,
    sha1: digests.sha1 ?? "",
    md5: "",
    crc32: digests.crc32 ?? "",
  };
}

function store(network: Record<string, { bytes: Uint8Array }> = {}) {
  const host = new MemoryHost({ network });
  return { host, blobs: new BlobStore(host, LIBRARY_KEY) };
}

const PART = { rom: "game.bin", sha1: sha1(ROM), crc32: "00000000", size: ROM.length };

describe("a verified blob in the cache", () => {
  it("is served without downloading anything", async () => {
    const { host, blobs } = store({ [ROM_URL]: { bytes: ROM } });
    const ref = host.putBlob(ROM);
    await rememberVerified(host.kv, PART.sha1, { blob: ref, size: ROM.length, at: "2026-11-15T00:00:00Z" });

    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [PART],
    });

    assert.equal(answer.sources.length, 1);
    assert.equal(answer.sources[0]?.blobRef, ref);
    assert.equal(host.cached.length, 0, "a cache hit must not download");
  });

  it("round-trips through KV by digest", async () => {
    const { host } = store();
    assert.equal(await recallVerified(host.kv, PART.sha1), null);
    await rememberVerified(host.kv, PART.sha1, { blob: "blob:abc", size: 3, at: "" });
    assert.deepEqual(await recallVerified(host.kv, PART.sha1.toUpperCase()), { blob: "blob:abc", size: 3, at: "" });
    assert.equal(verifiedKey("ABC"), "verified:v2:abc");
  });

  it("ignores a v1 record, because a v1 record names the wrong blob", async () => {
    // A `v1` entry carried the *archive's* blob beside the *member's* size, so replaying it built a
    // download source Ether refused. The prefix is what keeps those entries unreachable instead of
    // serving a ZIP as a game.
    const { host } = store();
    await host.kv.put(`verified:v1:${PART.sha1.toLowerCase()}`, JSON.stringify({ blob: "blob:zip", size: 3, at: "" }));
    assert.equal(await recallVerified(host.kv, PART.sha1), null);
  });

  it("ignores a corrupt record rather than serving an unproven blob", async () => {
    const { host } = store();
    await host.kv.put(verifiedKey(PART.sha1), "{not json");
    assert.equal(await recallVerified(host.kv, PART.sha1), null);
  });
});

describe("a job's resolve", () => {
  it("has no clock, and gives none to the searches it makes", async () => {
    const { host, blobs } = store();
    const given: string[] = [];
    const asked = async (_title: string, ...rest: unknown[]): Promise<never[]> => {
      given.push(...Object.keys(rest[rest.length - 1] as object));
      return [];
    };
    const source = { verified: async (...args: [string]) => (await asked(...args), null), candidates: asked, wrappers: asked };
    await resolveItem(host, blobs, source as unknown as ArchiveOrgProvider, { title: "Game", parts: [PART] });
    assert.ok(given.includes("wanted"), "the searches ran");
    assert.ok(!given.includes("deadlineAt"), "a search was given a deadline");
  });

  it("refuses no file for its size unless its caller sets a limit", async () => {
    const { host, blobs } = store();
    const large = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: 64 * 1024 * 1024 };
    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), { title: "Game", parts: [large] });
    assert.ok(!answer.reasons.some((reason) => /Download setting/.test(reason)), answer.reasons.join("; "));
  });
});

describe("a small file with no cached copy", () => {
  it("is downloaded, verified, served, and remembered for next time", async () => {
    const { host, blobs } = store({ [ROM_URL]: { bytes: ROM } });
    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [PART],
    });

    assert.equal(answer.sources.length, 1);
    assert.equal(answer.sources[0]?.blobRef, `blob:${sha256(ROM)}`);
    // Remembered, so the second request is instant instead of downloading again.
    assert.ok(await recallVerified(host.kv, PART.sha1));
  });

  it("rejects a candidate whose bytes are not the catalogued file, and says so", async () => {
    const { host, blobs } = store({ [ROM_URL]: { bytes: utf8Encode("the wrong file") } });
    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [PART],
    });

    assert.deepEqual(answer.sources, []);
    assert.match(answer.reasons[0] ?? "", /not the catalogued file/);
    assert.equal(await recallVerified(host.kv, PART.sha1), null, "a rejection is not remembered as verified");
  });

  it("tries every candidate before giving up", async () => {
    const { host, blobs } = store({
      "https://archive.org/download/bad/game.bin": { bytes: utf8Encode("wrong") },
      [ROM_URL]: { bytes: ROM },
    });
    const answer = await resolveItem(
      host,
      blobs,
      provider([
        plain("https://archive.org/download/bad/game.bin", "bad"),
        plain(ROM_URL),
      ]),
      { title: "Game", parts: [PART] },
    );

    assert.equal(answer.sources.length, 1);
    assert.equal(answer.reasons.length, 1, "the failure is kept, not discarded");
  });
});

describe("a provider that publishes its own digest", () => {
  it("verifies a disc image without downloading a byte", async () => {
    const { host, blobs } = store();
    // 4 GB: over the download limit, and it resolves
    // anyway because the check is a string comparison.
    const huge = { rom: "game.iso", sha1: sha1(ROM), crc32: "", size: 4 * 1024 * 1024 * 1024 };
    const answer = await resolveItem(
      host,
      blobs,
      provider([], published(ROM_URL, { sha1: sha1(ROM), size: huge.size })),
      { title: "Game", parts: [huge] },
      LIMIT,
    );

    assert.equal(answer.sources.length, 1, answer.reasons.join("; "));
    const source = answer.sources[0]!;
    // A range source is what lets Ether stream the bytes, and it is the shape a
    // streaming-capable client needs.
    assert.equal(source.pattern, "range");
    assert.equal(source.url, ROM_URL);
    assert.equal(source.blobRef, undefined, "nothing was downloaded, so there is no blob");
    assert.equal(host.cached.length, 0, "verification by digest must not fetch");
    // Ether checks the digest as it streams, so the source must stream rather than be read whole
    // inside the 30 s open (v0.3.34, `applyDigests` on a range).
    assert.equal(source.maxBytes, 16 * 1024 * 1024);
  });

  it("accepts a crc32 only when the size agrees, exactly as an inline check does", async () => {
    // The provider decides this with `digestMatches`, which the provider tests cover;
    // here the stub either returns a match or does not.
    const { host, blobs } = store();
    const part = { rom: "game.bin", sha1: "", crc32: "11111111", size: 4096 };

    const good = await resolveItem(
      host,
      blobs,
      provider([], published(ROM_URL, { crc32: "11111111", size: 4096 })),
      { title: "Game", parts: [part] },
    );
    // The range stream alone: a small file is no longer also offered whole, which made the first
    // play wait for every byte to cache a repeat that is rare (ADR-0067).
    assert.deepEqual(good.sources.map((source) => source.pattern), ["range"]);

    // No digest match and no name match: nothing to serve.
    const none = await resolveItem(host, blobs, provider([], null), { title: "Game", parts: [part] });
    assert.deepEqual(none.sources, []);
  });

  it("does not download a candidate whose published digest is wrong", async () => {
    const { host, blobs } = store({ [ROM_URL]: { bytes: ROM } });
    const answer = await resolveItem(
      host,
      blobs,
      // Tier 1 found nothing; the by-name candidate publishes a different digest.
      provider([published(ROM_URL, { sha1: "b".repeat(40), size: PART.size })], null),
      { title: "Game", parts: [PART] },
    );

    assert.deepEqual(answer.sources, []);
    assert.match(answer.reasons[0] ?? "", /published digest is not the catalogued file/);
    // The point of refusing here is the bandwidth: a 4 GB wrong file is expensive to
    // fetch just to discover it was wrong.
    assert.equal(host.cached.length, 0);
  });

  it("falls back to downloading when the provider proves nothing", async () => {
    const { host, blobs } = store({ [ROM_URL]: { bytes: ROM } });
    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)], null), {
      title: "Game",
      parts: [PART],
    });

    assert.equal(answer.sources.length, 1);
    assert.equal(answer.sources[0]?.blobRef, `blob:${sha256(ROM)}`, "the digest-less path still verifies by download");
  });

  it("downloads a small file a published digest proved, as it does any file a job may download", async () => {
    const { host, blobs } = store({ [ROM_URL]: { bytes: ROM } });
    const answer = await resolveItem(
      host,
      blobs,
      provider([], published(ROM_URL, { sha1: sha1(ROM), size: PART.size })),
      { title: "Game", parts: [PART] },
    );

    // Changed by ADR-0067 ("Measured"): a small proved file was answered as its range stream with
    // nothing downloaded. Measured 2026-12-01 the job's download beat the stream at every size, since
    // the clients wait for the whole file, and it leaves the file cached, so it is downloaded now.
    assert.equal(answer.sources.length, 1, answer.reasons.join("; "));
    assert.equal(answer.sources[0]?.blobRef, `blob:${sha256(ROM)}`);
  });
});

describe("a large file with no published digest", () => {
  it("is not offered on its name alone", async () => {
    const { host, blobs } = store();
    const huge = { rom: "game.iso", sha1: sha1(ROM), crc32: "", size: 700 * 1024 * 1024 };
    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), { title: "Game", parts: [huge] }, LIMIT);

    assert.equal(host.cached.length, 0, "it must not start a download it cannot finish");
    assert.deepEqual(answer.sources, [], "a name is not proof of the file (ADR-0121)");
    assert.match(answer.reasons[0] ?? "", /publishes no digest/);
    assert.match(answer.reasons[0] ?? "", /Download setting/);
  });
  it("refuses a candidate whose published digest was checked and rejected", async () => {
    // The distinction the decision rests on: a file that publishes a digest we matched and
    // rejected is *known* wrong, so it must never reach the unverified tier.
    const { host, blobs } = store();
    const wrong = { ...plain(ROM_URL), sha1: "f".repeat(40) };
    const part = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: ROM.length };
    const answer = await resolveItem(host, blobs, provider([wrong]), { title: "Game", parts: [part] });

    assert.deepEqual(answer.sources, [], "a rejected digest is never streamed");
    assert.ok(answer.reasons.some((reason) => /published digest is not the catalogued file/.test(reason)));
  });
});

describe("the host can hash the remote file, so nothing is downloaded", () => {
  // ether#534 / v0.3.13. `http.hash` streams the URL on the **host**, so a 4 GB image costs one
  // host-side read instead of a guest download that cannot fit five seconds. The service is
  // absent on v0.3.12, which is why every case below also has to behave when it is missing.
  const addHash = (host: MemoryHost, digest: string | null, size: number) => {
    host.http.hash = async () => ({
      size,
      ...(digest === null ? { pending: true } : { sha1: digest }),
    });
  };

  it("serves a range source when the host's digest matches and the file is more than this call may download", async () => {
    const { host, blobs } = store();
    addHash(host, sha1(ROM).toUpperCase(), ROM.length);
    const part = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: ROM.length };

    // Changed by ADR-0067 ("Measured"): a small file matched here was streamed whatever the call's
    // limit. Now any file a job may download is downloaded when the call can, so this case gives the
    // call no room for one (`downloadLimit` below the file's size) to show the stream it still offers.
    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [part],
    }, { downloadLimit: ROM.length - 1 });

    assert.deepEqual(answer.sources.map((source) => source.pattern), ["range"], JSON.stringify(answer.reasons));
    const served = answer.sources[0]!;
    assert.equal(served.url, ROM_URL);
    assert.match(served.label ?? "", /verified by hashing the remote file/);
    // **Nothing was downloaded.** That is the entire point of the tier.
    assert.equal(host.cached.length, 0, "the file must not enter the guest");
  });

  it("verifies a file far larger than this call could download", async () => {
    // The host reads the file, so the call's download limit does not apply; one hash's own does
    // (`ONE_HASH_BYTES`), which a CD image is under.
    const { host, blobs } = store();
    const huge = 700 * 1024 * 1024;
    addHash(host, sha1(ROM), huge);
    const part = { rom: "game.iso", sha1: sha1(ROM), crc32: "", size: huge };

    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [part],
    }, LIMIT);

    assert.equal(answer.sources.length, 1, JSON.stringify(answer.reasons));
    assert.equal(answer.sources[0]?.pattern, "range");
    assert.equal(answer.sources[0]?.origin, "verified");
    assert.equal(host.cached.length, 0);
  });

  it("refuses a file whose host digest differs", async () => {
    const { host, blobs } = store();
    addHash(host, "f".repeat(40), ROM.length);
    const part = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: ROM.length };

    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [part],
    });

    assert.deepEqual(answer.sources, [], "a known-wrong file is never served");
    assert.ok(
      answer.reasons.some((reason) => /not the catalogued one/.test(reason)),
      JSON.stringify(answer.reasons),
    );
  });

  it("falls through to the older tiers while the digest is still computing", async () => {
    // A `pending` answer must not fail the resolve or block it: the host finishes the hash in the
    // background and caches it, so the next Play gets the cheap tier. Meanwhile the ladder does
    // what it did before — here, download and verify, which is the last resort for a small file.
    const { host, blobs } = store({ [ROM_URL]: { bytes: ROM } });
    addHash(host, null, ROM.length);
    const part = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: ROM.length };

    const answer = await resolveItem(host, blobs, provider([plain(ROM_URL)]), {
      title: "Game",
      parts: [part],
    });
    assert.equal(answer.sources.length, 1, JSON.stringify(answer.reasons));
    // The download tier answered, not the hash tier: a `range` source would mean we served a URL
    // we could not actually confirm.
    assert.notEqual(answer.sources[0]?.pattern, "range");
  });

});

describe("a wrapper whose member is not the catalogued file", () => {
  it("is not offered, whatever its names say", async () => {
    const WRAP = "https://archive.org/download/set/Super Mario Land (World).zip";
    const { host, blobs } = store({ [WRAP]: { bytes: zipBuild([{ name: "Super Mario Land (World).gb", data: ROM }]) } });
    // A CRC32 that matches nothing: the member carries the right name and other bytes.
    const part = { rom: "Super Mario Land (World).gb", sha1: "", crc32: "00000000", size: ROM.length + 1 };
    const wrapper = { ...plain(WRAP, "set"), name: "Super Mario Land (World).zip" };

    const answer = await resolveItem(host, blobs, provider([], null, [wrapper]), { title: "Super Mario Land (World)", parts: [part] });
    assert.deepEqual(answer.sources, []);
    assert.ok(answer.reasons.some((reason) => reason.startsWith("set/Super Mario Land (World).zip: ")), JSON.stringify(answer.reasons));
  });
});

describe("a file inside the provider's ZIP", () => {
  const ZIP_URL = "https://archive.org/download/collection/game.zip";
  const zipped = () => zipBuild([{ name: "nested/game.bin", data: ROM }]);

  it("is found and verified by CRC32, which the guest can compute", async () => {
    const { host, blobs } = store({ [ZIP_URL]: { bytes: zipped() } });
    // A CRC32 and a size, and no SHA-1: this is what a No-Intro record looks like
    // when the guest has to check a member itself.
    const part = { rom: "game.bin", sha1: "", crc32: crc32Of(ROM), size: ROM.length };
    const wrapper = { ...plain(ZIP_URL, "collection"), name: "game.zip" };

    const answer = await resolveItem(host, blobs, provider([], null, [wrapper]), { title: "Game", parts: [part] });

    assert.equal(answer.sources.length, 1, answer.reasons.join("; "));
    const source = answer.sources[0]!;
    // **A `download` of the member's own blob.** This asserted a `container` pointing at the
    // cached ZIP, which is right for a ZIP and wrong for everything else: Ether's
    // `kindstream.ExtractMember` refuses a non-ZIP container, so a verified member of a 7z or RAR
    // archive published and then failed at play time. A blob is the file itself, so the format
    // never reaches the client.
    assert.equal(source.pattern, "download");
    assert.equal(source.container, undefined);
    assert.ok(source.blobRef?.startsWith("blob:"), "the source names the member's blob");
    assert.equal(source.size, ROM.length, "the member's length, not the archive's");
  });

  it("is attempted when the record publishes only a SHA-1, because the host can check it", async () => {
    // **This test used to assert the opposite**, and ether#548 changed the fact rather than the
    // test: `archive.extract` hashes a member host-side, so a SHA-1-only record is verifiable and
    // worth the download. A disc-platform DAT publishes SHA-1 and often no CRC32 at all, so the old
    // behaviour meant those platforms could not be served from an archive at all.
    const { host, blobs } = store({ [ZIP_URL]: { bytes: zipped() } });
    const part = { rom: "game.bin", sha1: sha1(ROM), crc32: "", size: ROM.length };
    const wrapper = { ...plain(ZIP_URL, "collection"), name: "game.zip" };

    const answer = await resolveItem(host, blobs, provider([], null, [wrapper]), { title: "Game", parts: [part] });

    assert.equal(answer.sources.length, 1, answer.reasons.join("; "));
    assert.equal(host.extracted.length, 1, "checked by extracting, not by reading the member out");
  });

  it("is not attempted when the record has neither digest to check it with", async () => {
    // Nothing to compare means nothing to learn from a download, so it is refused before paying
    // for one.
    const { host, blobs } = store({ [ZIP_URL]: { bytes: zipped() } });
    const part = { rom: "game.bin", sha1: "", crc32: "", size: ROM.length };
    const wrapper = { ...plain(ZIP_URL, "collection"), name: "game.zip" };

    const answer = await resolveItem(host, blobs, provider([], null, [wrapper]), { title: "Game", parts: [part] });

    assert.deepEqual(answer.sources, []);
    assert.equal(host.cached.length, 0, "it must not download an archive it cannot verify inside");
  });

  it("skips an archive larger than the download limit", async () => {
    const { host, blobs } = store();
    const part = { rom: "game.bin", sha1: "", crc32: crc32Of(ROM), size: ROM.length };
    const wrapper = { ...plain(ZIP_URL, "collection"), name: "huge.zip", size: 200 * 1024 * 1024 };

    const answer = await resolveItem(host, blobs, provider([], null, [wrapper]), { title: "Game", parts: [part] }, LIMIT);

    assert.deepEqual(answer.sources, []);
    assert.match(answer.reasons.join(" "), /archive itself is above the inline limit/);
  });
});

describe("refusals that keep the route inside its budget", () => {
  it("declines a multi-part set rather than serving disc 1 to someone who asked for the set", async () => {
    const { host, blobs } = store();
    const answer = await resolveItem(host, blobs, provider([]), {
      title: "Game",
      parts: [PART, { ...PART, rom: "game (disc 2).bin" }],
    });
    assert.deepEqual(answer.sources, []);
    assert.match(answer.reasons[0] ?? "", /2-part set/);
  });

  it("declines a record with no digest, because nothing could verify a download", async () => {
    const { host, blobs } = store();
    const answer = await resolveItem(host, blobs, provider([]), {
      title: "Game",
      parts: [{ rom: "game.bin", sha1: "", crc32: "", size: 10 }],
    });
    assert.match(answer.reasons[0] ?? "", /no digest/);
  });

  it("reports a search failure as a reason rather than an error", async () => {
    const { host, blobs } = store();
    const broken = {
      candidates: async () => {
        throw new Error("archive.org answered 503");
      },
      verified: async () => {
        throw new Error("archive.org answered 503");
      },
    } as unknown as ArchiveOrgProvider;
    const answer = await resolveItem(host, blobs, broken, { title: "Game", parts: [PART] });
    assert.match(answer.reasons[0] ?? "", /search failed: .*503/);
  });

  it("reports finding nothing, which is an ordinary outcome", async () => {
    const { host, blobs } = store();
    const answer = await resolveItem(host, blobs, provider([]), { title: "Game", parts: [PART] });
    // Names it both ways round, because either could be why nothing was served.
    assert.match(answer.reasons[0] ?? "", /publishes a digest matching game\.bin/);
    assert.match(answer.reasons[0] ?? "", /holds a file of that name/);
  });
});
