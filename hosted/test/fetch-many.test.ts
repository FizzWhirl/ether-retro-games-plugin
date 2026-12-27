// Reading archive.org file lists together where the host runs requests in parallel (ether#703).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ArchiveOrgProvider, METADATA_BATCH } from "../src/providers/archiveorg.ts";
import type { HostFetchRequest, HostFetchResponse } from "../src/host.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const METADATA = (id: string) => `https://archive.org/metadata/${id}`;
const listing = (names: string[]): string =>
  JSON.stringify({ files: names.map((name, index) => ({ name, size: String(1024 + index), sha1: "a".repeat(40), crc32: "12345678" })) });

/** A host whose `http.fetchMany` answers from `bodies`, recording each batch and each single fetch. */
function batchingHost(bodies: Record<string, { status: number; body: string }>): { host: MemoryHost; batches: string[][]; singles: string[] } {
  const host = new MemoryHost();
  const batches: string[][] = [];
  const singles: string[] = [];
  const answer = (url: string): HostFetchResponse => {
    const found = bodies[url];
    return { status: found?.status ?? 404, headers: {}, body: found?.body ?? "" };
  };
  host.http.fetch = async (request: HostFetchRequest) => {
    singles.push(request.url);
    return answer(request.url);
  };
  (host.http as { fetchMany?: unknown }).fetchMany = async (requests: HostFetchRequest[]) => {
    batches.push(requests.map((request) => request.url));
    return requests.map((request) => answer(request.url));
  };
  return { host, batches, singles };
}

describe("file lists read together", () => {
  it("read a search's items in batches of the per-origin limit, one call each", async () => {
    const ids = Array.from({ length: METADATA_BATCH + 2 }, (_, i) => `item-${i}`);
    const { host, batches, singles } = batchingHost(Object.fromEntries(ids.map((id) => [METADATA(id), { status: 200, body: listing([`${id}.gb`]) }])));
    const read = await new ArchiveOrgProvider(host).filesMany(ids);
    assert.equal(batches.length, 2);
    assert.equal(batches[0]!.length, METADATA_BATCH);
    assert.deepEqual(singles, []);
    assert.deepEqual((read.get("item-7") as Array<{ name: string }>).map((file) => file.name), ["item-7.gb"]);
    // A second read is answered from the files cache, with no request at all.
    await new ArchiveOrgProvider(host).filesMany(ids);
    assert.equal(batches.length, 2);
  });

  it("send a refused item through the single read, which signs in again and retries", async () => {
    const { host, batches, singles } = batchingHost({
      [METADATA("open")]: { status: 200, body: listing(["a.gb"]) },
      [METADATA("busy")]: { status: 503, body: "" },
    });
    const read = await new ArchiveOrgProvider(host).filesMany(["open", "busy"]);
    assert.equal(batches.length, 1);
    assert.ok(singles.includes(METADATA("busy")), "the busy item was read on its own");
    assert.ok(Array.isArray(read.get("open")));
    assert.ok(read.get("busy") instanceof Error);
  });

});
