// One failed read or an empty answer is not kept as the finished list.
import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { nextAiCollection, readAiCollections, themesFor } from "../src/intake/ai-collections.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { buildSmartPiece, readSmartLists, smartStale } from "../src/intake/smart-collections.ts";
import { clearOpenedMetadata, metadataFileText } from "../src/sources/catalogue-metadata.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

it("ai: a theme the model has no games for does not hold the others back", async () => {
  const host: any = new MemoryHost(); const first = themesFor([])[0]!.ask; const asked: string[] = [];
  const names = ["Contra", "Bubble Bobble", "Gradius", "Metroid", "Tetris"];
  host.ai = { complete: async (r: any) => { const q = JSON.parse(r.messages[1].content).request; asked.push(q); return { text: JSON.stringify({ games: q === first ? [] : names.map((title) => ({ title, platform: "nes" })) }) }; } };
  const cat = new InMemoryCatalogue(names.map((n, i) => ({ id: i + 1, platformSlug: "nes", title: `${n} (USA)`, fsName: n, region: "USA", revision: "", parts: [] })) as any);
  let clock = Date.parse("2026-12-01T00:00:00Z");
  for (let i = 0; i < 20; i++) { await nextAiCollection(host, cat, () => clock); clock += 7 * 3600_000; }
  assert.equal(new Set(asked).size, themesFor([]).length);
  assert.equal(Object.keys(await readAiCollections(host)).length, themesFor([]).length);
});
it("smart: one failed read of the metadata file is not a finished empty list", async () => {
  clearOpenedMetadata(); const host: any = new MemoryHost();
  const text = metadataFileText({}, new Map([[11, { launchbox: { id: "1", rating: 4.5 } }]]) as any);
  const ref = await new BlobStore(host, LIBRARY_KEY).putText("metadata-gb.json", text);
  const store: any = { searchTitles: async () => [{ id: 11, title: "tetris" }], platform: async () => ({ metadata: { ref, bytes: utf8Encode(text).length, games: 1 } }) };
  const read = host.cache.read; host.cache.read = () => { throw new Error("database is locked"); };
  await assert.rejects(buildSmartPiece(host, store, "gb", "b1", Date.now() + 1000));
  host.cache.read = read; clearOpenedMetadata();
  assert.deepEqual((await readSmartLists(host)).platforms, {});
  assert.equal(await smartStale(host, store, "gb", "b1"), true);
});

it("ai: a theme that never gets an answer waits for the others", async () => {
  const host: any = new MemoryHost(); const asked: string[] = []; const themes = themesFor([]);
  host.ai = { complete: async (r: any) => { const q = JSON.parse(r.messages[1].content).request; asked.push(q); return { text: q === themes[0]!.ask ? "I would rather not." : JSON.stringify({ games: [] }) }; } };
  let clock = Date.parse("2026-12-01T00:00:00Z");
  for (let i = 0; i < themes.length + 1; i++) { await nextAiCollection(host, new InMemoryCatalogue([] as any), () => clock); clock += 25 * 3600_000; }
  assert.deepEqual(asked, [...themes.map((theme) => theme.ask), themes[0]!.ask]);
});

it("ai: titles alone are a list, and rows without one are no answer", async () => {
  const games = ["Contra", "Metroid", "Tetris", "Gradius"];
  const cat = new InMemoryCatalogue(games.map((n, i) => ({ id: i + 1, platformSlug: "nes", title: `${n} (USA)`, fsName: n, region: "USA", revision: "", parts: [] })) as any);
  for (const [rows, kept] of [[games, 4], [games.map((name) => ({ name })), null]] as const) {
    const host: any = new MemoryHost();
    host.ai = { complete: async () => ({ text: JSON.stringify({ games: rows }) }) };
    await nextAiCollection(host, cat, () => 1e12);
    assert.equal(Object.values(await readAiCollections(host))[0]?.ids.length ?? null, kept);
  }
});
