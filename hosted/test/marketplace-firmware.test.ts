// The Marketplace edition's BIOS files (`editions/marketplace-firmware.ts`), listed and fetched from the source plugin
// (`editions/bios-shelf.ts`) through Ether's searches, which `linked` stands in for.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { firmware, firmwareContent } from "../src/editions/marketplace-firmware.ts";
import { handle } from "../src/editions/sources.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

interface Row {
  id: number;
  platform_id: number;
  file_name: string;
  file_size_bytes: number;
  sha1_hash: string;
}

/** A library whose searches are answered by the source plugin; `plugins` are those installed. */
function linked(plugins: string[], asked: string[] = []): MemoryHost {
  const [library, source] = [new MemoryHost(), new MemoryHost()];
  const call = async (path: string, query: Record<string, string> = {}) => {
    (globalThis as unknown as { ether: unknown }).ether = source;
    return (await handle({ method: "GET", path, query } as never)).body as unknown as { streams: Array<{ ether: { id: string; releaseName: string } }>; files: unknown[] };
  };
  const resolve = async ({ kind, lookup, candidate }: { kind: string; lookup?: { type: string; fields: Record<string, string> }; candidate?: { pluginRelease: { id: string } } }) => {
    asked.push(kind);
    if (kind === "indexers") return { indexers: plugins.map((indexerId) => ({ indexerId })) };
    if (kind === "release_files") return { candidates: [{ files: (await call(`/ether/files/${candidate!.pluginRelease.id}`)).files }] };
    const fields = Object.fromEntries(Object.entries(lookup!.fields).map(([key, value]) => [`lookup.${key}`, value]));
    const { streams } = await call("/ether/search", { query: "x", category: "1000", lookup: lookup!.type, ...fields });
    return { candidates: streams.map(({ ether }) => ({ title: ether.releaseName, pluginRelease: { plugin: "other.sources", id: ether.id } })) };
  };
  (library as unknown as { sources: unknown }).sources = { resolve };
  return library;
}

const rowsOf = async (host: MemoryHost): Promise<Row[]> => {
  const { body } = await firmware(host, null);
  return (typeof body === "string" ? JSON.parse(body) : body) as Row[];
};

describe("the Marketplace edition's BIOS files", () => {
  it("lists none by itself", async () => {
    assert.deepEqual(await rowsOf(linked([])), []);
  });

  it("lists what the source plugin has, and asks for the list once", async () => {
    const asked: string[] = [];
    const host = linked(["plugin:other.sources"], asked);
    const rows = await rowsOf(host);
    assert.ok(rows.length > 100 && rows.every(({ file_name, sha1_hash }) => file_name !== "" && sha1_hash.length === 40));
    await rowsOf(host);
    assert.equal(asked.filter((kind) => kind === "indexer_search").length, 1);
  });

  it("serves a file only when its checksum is the one listed, and keeps it", async () => {
    const host = linked(["plugin:other.sources"]);
    const [row] = await rowsOf(host);
    let fetches = 0;
    let sha1 = sha1Hex(new Uint8Array([9]));
    (host.http as unknown as { fetchToCache: unknown }).fetchToCache = async () => {
      fetches += 1;
      return { blob: host.putBlob(new Uint8Array([1, 2, 3])), size: 3, sha1, md5: "", crc32: "" };
    };
    assert.equal((await firmwareContent(host, row!.id, row!.file_name)).status, 503);
    sha1 = row!.sha1_hash.toUpperCase();
    for (let times = 0; times < 2; times++) assert.equal((await firmwareContent(host, row!.id, row!.file_name)).status, 200);
    assert.equal(fetches, 2);
    assert.equal((await firmwareContent(host, row!.id, "other.bin")).status, 404);
  });

  it("asks the next source plugin when the first has another file", async () => {
    const host = linked(["plugin:other.sources"]);
    const [row] = await rowsOf(host);
    const { resolve } = (host as unknown as { sources: unknown }).sources as { resolve: (query: { kind: string }) => Promise<{ candidates?: object[] }> };
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string }) => {
        const answer = await resolve(query);
        return query.kind === "indexer_search" ? { candidates: [...answer.candidates!, ...answer.candidates!] } : answer;
      },
    };
    const sums = [sha1Hex(new Uint8Array([9])), row!.sha1_hash];
    (host.http as unknown as { fetchToCache: unknown }).fetchToCache = async () => ({ blob: host.putBlob(new Uint8Array([sums.length])), size: 1, sha1: sums.shift(), md5: "", crc32: "" });
    assert.equal((await firmwareContent(host, row!.id, row!.file_name)).status, 200);
  });
});
