// Whether the debrid holds a release and lists the file (ADR-0034), from Ether's `release_files`.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { RELEASE_FILES_TTL_MS, clearReleaseFilesMemo, releaseFilesKey, releaseHolds } from "../src/sources/release-files.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const HASH = "0123456789abcdef0123456789abcdef01234567";
const SET = "Minerva_Myrient/No-Intro/Nintendo - Virtual Boy";

/** A host whose `release_files` answers as Ether v0.3.17 does, counting the calls. */
function hostWith(files: string[], cached = true): { host: MemoryHost; calls: () => number } {
  const host = new MemoryHost();
  let calls = 0;
  (host as unknown as { sources: unknown }).sources = {
    resolve: async (query: { kind: string }) => {
      assert.equal(query.kind, "release_files");
      calls += 1;
      return { candidates: [{ infoHash: HASH, cached, files: files.map((path, index) => ({ index, path })) }] };
    },
  };
  return { host, calls: () => calls };
}

describe("release files", () => {
  beforeEach(() => clearReleaseFilesMemo());

  it("finds a file by base name, in any case", async () => {
    const { host } = hostWith([`${SET}/Red Alarm (Japan).zip`, `${SET}/Vertical Force (Japan).zip`]);
    const found = await releaseHolds(host, { infoHash: HASH, file: "red alarm (japan).zip" });
    assert.deepEqual(found, { checked: true, cached: true, listed: true, zipped: false });
  });

  it("says when the debrid's copy does not list the file", async () => {
    // Measured: a listing named a zip the torrent did not hold.
    const { host } = hostWith([`${SET}/Red Alarm (Japan).zip`]);
    assert.equal((await releaseHolds(host, { infoHash: HASH, file: "T&E Virtual Golf (Japan).zip" })).listed, false);
  });

  it("does not list a file inside a torrent the debrid zipped whole (#667), but says it is inside", async () => {
    // Ether v0.3.18 opens a named file inside the debrid's own zip (#709), and its `release_files`
    // still lists only the zip, so "held, inside the zip" is what lets such a torrent go first.
    const { host } = hostWith(["Minerva_Myrient.zip"]);
    const found = await releaseHolds(host, { infoHash: HASH, file: "Red Alarm (Japan).zip" });
    assert.equal(found.listed, false);
    assert.equal(found.zipped, true);
  });

  it("does not read a torrent that lists its own games as zipped whole", async () => {
    const { host } = hostWith([`${SET}/Red Alarm (Japan).zip`, `${SET}/Vertical Force (Japan).zip`, `${SET}/Wario Land (Japan).zip`]);
    assert.equal((await releaseHolds(host, { infoHash: HASH, file: "Other (Japan).zip" })).zipped, false);
  });

  it("reads a candidate with no fields as an uncached torrent, since Ether omits empty ones", async () => {
    // `core` tags `cached` and `files` omitempty, so a torrent the debrid does not hold answers as
    // `{infoHash, magnet}` alone (measured live, 2026-11-23). That is an answer, not "unchecked".
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = { resolve: async () => ({ candidates: [{ infoHash: HASH, magnet: "magnet:?xt=urn:btih:" + HASH }] }) };
    assert.deepEqual(await releaseHolds(host, { infoHash: HASH, file: "Red Alarm (Japan).zip" }), { checked: true, cached: false, listed: false, zipped: false });
  });

  it("reports an uncached torrent", async () => {
    const { host } = hostWith([`${SET}/Red Alarm (Japan).zip`], false);
    assert.equal((await releaseHolds(host, { infoHash: HASH, file: "Red Alarm (Japan).zip" })).cached, false);
  });

  it("asks once per torrent, then answers from KV in another instance until it is stale", async () => {
    const { host, calls } = hostWith([`${SET}/Red Alarm (Japan).zip`]);
    const now = 1_000_000;
    await releaseHolds(host, { infoHash: HASH, file: "Red Alarm (Japan).zip" }, now);
    clearReleaseFilesMemo(); // another instance
    assert.equal((await releaseHolds(host, { infoHash: HASH, file: "Red Alarm (Japan).zip" }, now + 1)).listed, true);
    assert.equal(calls(), 1);
    assert.ok((await host.kv.get(releaseFilesKey(HASH)))!.length < 300, "names are kept as CRC-32s, and the paths only when there are three or fewer");
    clearReleaseFilesMemo();
    await releaseHolds(host, { infoHash: HASH, file: "Red Alarm (Japan).zip" }, now + RELEASE_FILES_TTL_MS);
    assert.equal(calls(), 2);
  });

  it("is unchecked, not negative, when the host cannot answer", async () => {
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async () => {
        throw new Error("permission denied: sources");
      },
    };
    assert.deepEqual(await releaseHolds(host, { infoHash: HASH, file: "x.zip" }), { checked: false, cached: false, listed: false, zipped: false });
    assert.equal(await host.kv.get(releaseFilesKey(HASH)), null, "nothing is remembered from a failure");
  });
});
