// A Minerva set whose games are in folders, DOS's by year: its first page lists no file, so each folder is
// read as a set of its own, in the shape measured on the live pages.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { MinervaProvider, clearStoredIndexes, foldersKey, gamesFolder, parseFolders } from "../src/providers/minerva.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ITEM = "Internet Archive/sketch_the_cow/Total_DOS_Collection_Release_16_March_2019/";
const ROOT = `${ITEM}Games/Files/`;
const HASH = "3123456789abcdef0123456789abcdef01234567";
const SHA1 = "a".repeat(40);
const url = (path: string): string => `https://minerva-archive.org/browse/${path.split("/").map(encodeURIComponent).join("/")}`;
const page = (rows: string): string => `<div class="entry search_back"><a href="/browse/up/">../</a></div>${rows}`;
const folder = (name: string): string =>
  `<div class="file-row" data-file="${name}"><a href="/browse/${encodeURI(ROOT)}${encodeURIComponent(name)}/" draggable="false"><strong>${name}/</strong></a><span>1 MB</span></div>`;
const file = (id: number, name: string): string => `<div class="file-row" data-file="${name.toLowerCase()}"><a href="/rom?id=${id}" draggable="false">${name}</a><span>1.12 MB</span></div>`;
const romPage = (name: string, sha1: string): string =>
  `<script id="rom-data" type="application/json">${JSON.stringify({ file_name: name, size: 1000, sha1, magnet: `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient`, torrents: "x.torrent" })}</script>`;

const GAME = "Example Quest (1990)(Example Soft) [Adventure].zip";
const pages: Record<string, string> = {
  [url(ROOT)]: page(folder("1990") + folder("199x")),
  [url(`${ROOT}1990/`)]: page(file(11, GAME)),
  [url(`${ROOT}199x/`)]: page(file(12, "Other Game (199x)(Nobody) [Puzzle].zip")),
  "https://minerva-archive.org/rom?id=11": romPage(GAME, SHA1),
  "https://minerva-archive.org/rom?id=12": romPage("Other Game (199x)(Nobody) [Puzzle].zip", "b".repeat(40)),
};

function host(): MemoryHost {
  const made = new MemoryHost();
  made.http.fetch = async (request) => ({ status: pages[request.url] === undefined ? 404 : 200, headers: {}, body: pages[request.url] ?? "" });
  return made;
}
const wanted = { title: "Example Quest (1990)(Example Soft)", wanted: GAME, platformSlug: "dos", expected: { sha1: SHA1, size: 1000 } };

describe("a Minerva set whose games are in folders", () => {
  beforeEach(() => clearStoredIndexes());

  it("is the item the platform's catalogue lists, at its prefix, and no other set", () => {
    assert.equal(gamesFolder("dos", ITEM), ROOT);
    assert.equal(gamesFolder("dos", "Internet Archive/someone/Another DOS Set/"), null);
    assert.equal(gamesFolder("nes", ITEM), null);
  });

  it("names its folders, not the way back or its files", () => {
    assert.deepEqual(parseFolders(page(folder("1990") + folder("Source Code") + file(1, "readme.zip"))), ["1990", "Source Code"]);
  });

  it("reads each folder, and serves a game's ZIP whole on its page's SHA-1", async () => {
    const minerva = new MinervaProvider(host(), async () => [ITEM]);
    const { index } = await minerva.ensureIndex("dos");
    assert.deepEqual(index?.sets.map((set) => set.path), [`${ROOT}1990/`, `${ROOT}199x/`]);

    const { sources, reasons } = await minerva.release(wanted);
    assert.equal(sources.length, 1);
    assert.equal(sources[0]!.release?.file, `${ROOT}1990/${GAME}`, "the path in the uploader's torrent");
    assert.equal(sources[0]!.container, undefined);
    assert.equal(sources[0]!.mime, "application/zip");
    assert.match(reasons.join(), /SHA-1 on Minerva's file page is the catalogue's/);
  });

  it("waits for a job when a play asks first, and answers from an old folder list", async () => {
    const made = host();
    const early = await new MinervaProvider(made, async () => [ITEM]).release(wanted, { fetch: false });
    assert.equal(early.pending, true);

    await new MinervaProvider(made, async () => [ITEM]).ensureIndex("dos");
    const later = new MinervaProvider(made, async () => [ITEM], { now: () => Date.now() + 90 * 86_400_000 });
    assert.equal((await later.release(wanted, { fetch: false })).sources.length, 1);
  });

  it("keeps the folders it knew when they cannot be read again, and says so when it knew none", async () => {
    const made = host();
    await made.kv.put(foldersKey(ROOT), JSON.stringify({ fetchedAt: 0, folders: ["1990"] }));
    const { [url(ROOT)]: root } = pages;
    delete pages[url(ROOT)];
    try {
      const { index } = await new MinervaProvider(made, async () => [ITEM]).ensureIndex("dos");
      assert.equal(index?.files.length, 1);
      const none = await new MinervaProvider(host(), async () => [ITEM]).ensureIndex("nes");
      assert.equal(none.index, null, "another platform reads the set as it is");
      clearStoredIndexes();
      const failed = await new MinervaProvider(host(), async () => [ITEM]).ensureIndex("dos");
      assert.equal(failed.index, null);
      assert.match(failed.reasons.join(), /404/);
    } finally {
      pages[url(ROOT)] = root!;
    }
  });
});
