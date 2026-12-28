import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fromUrl, rememberVerified } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { clearReleaseFilesMemo, releaseHolds } from "../src/sources/release-files.ts";
import { placeOf, sourceLabel, wireSource } from "../src/sources/source-label.ts";
import type { PlayableSource } from "../src/sources/verify.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

const source = (over: Partial<PlayableSource>): PlayableSource => ({
  id: "x", origin: "verified", pattern: "download", mime: "application/octet-stream", label: "some-set/Some Game (USA).zip (long form)", ...over,
});
const SHA1 = "a".repeat(40);
const release = { infoHash: "b".repeat(40), magnet: "magnet:?xt=urn:btih:b", file: "Some Game (USA).zip" };

describe("the name Ether's History shows for a source", () => {
  for (const [what, over, debrid, wanted] of [
    ["a kept copy", { blobRef: "blob:1", from: "Internet Archive" }, null, "Internet Archive · checksum verified"],
    ["a copy kept before its place was recorded", { blobRef: "blob:1" }, null, "Saved copy · checksum verified"],
    ["a set's own ZIP", { origin: "listed", blobRef: "blob:1" }, null, "Internet Archive · matched by name"],
    ["one disc as a CHD", { id: "chd:2", origin: "listed", blobRef: "blob:1" }, null, "Internet Archive · disc 2 · matched by name"],
    ["a stream", { origin: "stream", pattern: "range", url: "https://archive.org/download/a/b.iso", sha1s: [SHA1] }, null, "Internet Archive · checksum matched"],
    ["a mirror's stream", { origin: "stream", pattern: "range", url: "https://ia800.us.archive.org/1/b.iso", sha1s: [SHA1] }, null, "Internet Archive · checksum matched"],
    ["a file in a remote pack", { origin: "stream", pattern: "container", container: { volumes: [{ url: "https://archive.org/download/a/b.zip", size: 0 }] } }, null, "Internet Archive · matched by name"],
    ["a set's torrent", { origin: "release", pattern: "release", release, sha1s: [SHA1] }, "TorBox", "Minerva via TorBox · checksum matched"],
    ["a set's archive by its own checksum", { origin: "listed", pattern: "release", release, sha1s: [SHA1] }, null, "Minerva via debrid · matched by name"],
    ["an indexer's torrent", { origin: "torrent", pattern: "release", release: { ...release, candidate: { title: "t", indexer: "Some Indexer" } }, sha1s: [SHA1] }, "TorBox", "Some Indexer via TorBox · checksum matched"],
    ["an indexer's NZB", { origin: "usenet", pattern: "release", release: { nzbRef: "n", candidate: { title: "t", indexer: "Some Indexer" } }, sha1s: [SHA1] }, null, "Some Indexer (Usenet) · checksum matched"],
    ["an update", { id: "extra:0", origin: "extra", pattern: "release", release, label: "update from Minerva's Some Set" }, "TorBox", "Update · Minerva via TorBox"],
  ] as Array<[string, Partial<PlayableSource>, string | null, string]>) {
    it(`is where it came from and how it was checked: ${what}`, () => assert.equal(sourceLabel(source(over), debrid), wanted));
  }

  it("names a host it does not know by the host, and never a signed-in URL's credentials", () => {
    assert.equal(placeOf("https://name:secret@files.example.test/a.zip"), "files.example.test");
    assert.equal(placeOf("https://notarchive.org/a.zip"), "notarchive.org");
    assert.equal(placeOf("blob:1"), undefined);
  });
});

describe("a source as Ether is sent it", () => {
  it("names the debrid that holds a torrent, in the release's title too, which is what History shows", async () => {
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async () => ({ candidates: [{ infoHash: release.infoHash, cached: true, cachedBy: [{ id: "1", name: "TorBox" }], files: [{ path: release.file }] }] }),
    };
    await releaseHolds(host, release);
    for (const instance of ["the one that asked", "another, from the stored answer"]) {
      const wire = await wireSource(host, source({ origin: "release", pattern: "release", release, sha1s: [SHA1] }));
      assert.equal(wire.label, "Minerva via TorBox · checksum matched", instance);
      assert.deepEqual(wire.release, { ...release, candidate: { title: wire.label } }, instance);
      assert.ok(!("origin" in wire) && !("from" in wire));
      clearReleaseFilesMemo();
    }
  });

  it("leaves an indexer's release the title it was found by", async () => {
    const found = { ...release, candidate: { title: "Some.Game-GROUP", indexer: "Some Indexer" } };
    const wire = await wireSource(new MemoryHost(), source({ origin: "torrent", pattern: "release", release: found, sha1s: [SHA1] }));
    assert.deepEqual(wire.release, found);
  });

  it("names a kept copy by where it was downloaded from", async () => {
    const host = new MemoryHost();
    const ref = await new BlobStore(host, LIBRARY_KEY).put("Game (USA).gba", new Uint8Array(8));
    await rememberVerified(host.kv, SHA1, { blob: ref, size: 8, at: "2026-12-28T00:00:00Z", ...fromUrl("https://archive.org/download/a/Game%20(USA).gba") });
    configure({ host });
    const body = { item: { title: "Game (USA)", hints: { platformSlug: "gba", parts: [{ rom: "Game (USA).gba", sha1: SHA1, crc32: "89abcdef", size: 8 }] } }, partIndex: 0 };
    const answer = bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body })) as { sources: Array<Record<string, unknown>> };
    assert.equal(answer.sources[0]?.label, "Internet Archive · checksum verified", JSON.stringify(answer));
    assert.ok(!("from" in answer.sources[0]!));
  });
});
