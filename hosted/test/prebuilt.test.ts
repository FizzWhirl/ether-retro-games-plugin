// The built catalogue (ADR-0076): a platform an install adopts is the platform it would have built,
// and anything wrong with the build sends the install back to its sources.
import { cloneListRef } from "../src/sources/clonelists.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, describe, it } from "node:test";

import { asReleased } from "../src/testing/prebuilt-release.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { INGEST_FORMAT, Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import {
  PREBUILT_VERSION,
  clearPrebuiltIndex,
  idsOf,
  prebuiltBase,
  prebuiltBlobName,
  prebuiltIndexName,
  prebuiltMetaName,
  type PrebuiltIndex,
} from "../src/sources/prebuilt.ts";
import { prebuiltLibrary, prebuiltLibraryName } from "../src/sources/software-library.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";

const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600")!;
const BASE = prebuiltBase(INGEST_FORMAT);

const LIST = `<softwarelist name="x" description="Test List">
<software name="alpha"><description>Alpha (USA)</description><part name="cart"><dataarea name="rom"><rom name="alpha.bin" size="1024" crc="11111111" sha1="${"a".repeat(40)}"/></dataarea></part></software>
<software name="beta"><description>Beta (Europe) [h1]</description><part name="cart"><dataarea name="rom"><rom name="beta.bin" size="2048" crc="22222222" sha1="${"b".repeat(40)}"/></dataarea></part></software>
</softwarelist>`;

const sources = () => ({
  [target.url!]: { bytes: utf8Encode(LIST), contentType: "application/xml" },
  ...Object.fromEntries((target.also ?? []).map((further) => [further.url, { bytes: utf8Encode(LIST), contentType: "application/xml" }])),
});

/** What the build publishes for these platforms, built by the build's own code on another host. */
async function published(network: Record<string, { bytes: Uint8Array }>, slugs: readonly string[]): Promise<Record<string, { bytes: Uint8Array }>> {
  const catalogue = new CatalogueBuild("2026-12-10T00:00:00Z");
  Object.assign(catalogue.network, network);
  const out: Record<string, { bytes: Uint8Array }> = {};
  for (const slug of slugs) Object.assign(out, asReleased(BASE, await catalogue.platform(slug)));
  Object.assign(out, asReleased(BASE, catalogue.indexFile()));
  return out;
}

const build = () => published(sources(), [target.slug]);

function install(network: Record<string, { bytes: Uint8Array }>) {
  const host = new MemoryHost({ network });
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, prebuilt: { host, base: BASE } });
  const sourceReads = () => host.cached.filter((request) => request.url === target.url).length;
  return { host, store, ingest, sourceReads };
}

describe("the built catalogue", () => {
  beforeEach(() => clearPrebuiltIndex());

  it("is adopted without reading a source, and holds what the import would have built", async () => {
    const built = await build();
    const { store, ingest, sourceReads } = install({ ...sources(), ...built });
    const step = await ingest.platform(target.slug);
    assert.equal(step.state, "ingested");
    assert.equal(sourceReads(), 0, "no source was downloaded");
    const games = await store.games(target.slug, 0, 10);
    assert.deepEqual(games.map((game) => [game.title, game.kind ?? null]), [
      ["Alpha (USA)", null],
      ["Beta (Europe) [h1]", "hack"],
    ]);
    assert.equal((await store.platform(target.slug))?.source.prebuilt, "2026-12-10T00:00:00Z");
    assert.equal((await store.bySha1("a".repeat(40)))?.part.rom, "alpha.bin", "and its hashes answer");
  });

  it("answers a game under an id it had in an earlier build (ADR-0112)", async () => {
    const built = await build();
    const index = JSON.parse(new TextDecoder().decode(built[BASE + prebuiltIndexName()]!.bytes)) as PrebuiltIndex;
    const id = idsOf((JSON.parse(new TextDecoder().decode(built[BASE + prebuiltMetaName(target.slug)]!.bytes)) as { ids: string }).ids)[0]!;
    built[BASE + prebuiltIndexName()] = { bytes: utf8Encode(JSON.stringify({ ...index, former: [[12345, id]] })) };
    const { store, ingest } = install({ ...sources(), ...built });
    await ingest.platform(target.slug);
    assert.deepEqual(await store.locate(12345), await store.locate(id));
    assert.notEqual(await store.locate(12345), null);
    assert.equal(await store.locate(12346), null);
  });

  it("keeps the commit of the clone lists a build names", async () => {
    const built = await build();
    const index = JSON.parse(new TextDecoder().decode(built[BASE + prebuiltIndexName()]!.bytes)) as PrebuiltIndex;
    const ref = "0123456789abcdef0123456789abcdef01234567";
    built[BASE + prebuiltIndexName()] = { bytes: utf8Encode(JSON.stringify({ ...index, cloneLists: { ref, since: index.builtAt } })) };
    const { host, ingest } = install({ ...sources(), ...built });
    await ingest.platform(target.slug);
    assert.equal(await cloneListRef(host.kv), ref);
  });

  it("keeps the plain files and deletes the ZIPs they came in", async () => {
    const built = await build();
    const { host, ingest } = install({ ...sources(), ...built });
    await ingest.platform(target.slug);
    const zips = Object.entries(built).filter(([url]) => url.endsWith(".zip")).map(([, { bytes }]) => `blob:${createHash("sha256").update(bytes).digest("hex")}`);
    assert.equal(zips.length, 2, "the index and its metadata");
    for (const zip of zips) assert.ok(host.deleted.includes(zip));
    assert.ok(host.extracted.every(({ blobRef }) => zips.includes(blobRef)));
  });

  it("is not downloaded again while the install holds it", async () => {
    const { host, ingest } = install({ ...sources(), ...(await build()) });
    await ingest.platform(target.slug);
    const builtAt = (await new IndexStore(host.kv, host).platform(target.slug))?.builtAt;
    const fetched = host.cached.length;
    await ingest.platform(target.slug);
    assert.equal(host.cached.length, fetched, "nothing downloaded");
    assert.equal((await new IndexStore(host.kv, host).platform(target.slug))?.builtAt, builtAt, "so nothing is published again");
  });

  it("sends the install back to its sources when a file's hash is wrong", async () => {
    const built = await build();
    Object.assign(built, asReleased(BASE, { [prebuiltBlobName(target.slug)]: utf8Encode("not the index") }));
    const { host, ingest, sourceReads } = install({ ...sources(), ...built });
    const step = await ingest.platform(target.slug);
    assert.equal(step.state, "ingested");
    assert.equal(sourceReads(), 1, "built here from its source");
    assert.equal((await new IndexStore(host.kv, host).platform(target.slug))?.source.prebuilt, undefined);
  });

  it("is not adopted from a build of another import format", async () => {
    const built = await build();
    const index = JSON.parse(new TextDecoder().decode(built[BASE + prebuiltIndexName()]!.bytes)) as PrebuiltIndex;
    built[BASE + prebuiltIndexName()] = { bytes: utf8Encode(JSON.stringify({ ...index, ingestFormat: INGEST_FORMAT - 1 })) };
    const { ingest, sourceReads } = install({ ...sources(), ...built });
    assert.equal((await ingest.platform(target.slug)).state, "ingested");
    assert.equal(sourceReads(), 1);
  });

  describe("when a platform this install built holds one of the build's ids", () => {
    const other = PINNED_PLATFORMS.find((platform) => platform.slug === "c16")!;
    /** `list` for `other`: the install's sources have moved on since the build, so its blob is its own. */
    const both = (list = LIST) => ({
      ...sources(),
      [other.url!]: { bytes: utf8Encode(list), contentType: "application/xml" },
      ...Object.fromEntries((other.also ?? []).map((further) => [further.url, { bytes: utf8Encode(list), contentType: "application/xml" }])),
    });
    const MOVED = LIST.replace("</softwarelist>", `<software name="gamma"><description>Gamma (USA)</description><part name="cart"><dataarea name="rom"><rom name="gamma.bin" size="512" crc="33333333" sha1="${"c".repeat(40)}"/></dataarea></part></software>\n</softwarelist>`);

    /** The build of both platforms; `withOther` false publishes only the target. */
    async function buildBoth(withOther: boolean): Promise<Record<string, { bytes: Uint8Array }>> {
      return await published(both(), withOther ? [target.slug, other.slug] : [target.slug]);
    }

    /** An install that built `other` from its sources, then given one of the build's target ids: a chance clash. */
    async function clashing(built: Record<string, { bytes: Uint8Array }>) {
      const local = install({ ...both(MOVED), ...built });
      await new Ingest({ blobs: new BlobStore(local.host, LIBRARY_KEY), store: local.store, kv: local.host.kv }).platform(other.slug);
      const builtIds = JSON.parse(new TextDecoder().decode(built[BASE + prebuiltMetaName(target.slug)]!.bytes)) as { ids: string };
      const taken = JSON.parse((await local.host.kv.get("idx:v1:taken"))!) as { platforms: Record<string, { ids: string }> };
      taken.platforms[other.slug]!.ids = IndexStore.idText([...(await local.store.ids(other.slug)), idsOf(builtIds.ids)[0]!]);
      await local.host.kv.put("idx:v1:taken", JSON.stringify(taken));
      return { store: new IndexStore(local.host.kv, local.host), ingest: local.ingest };
    }

    it("adopts that platform from the build too, and no id is held twice", async () => {
      const built = await buildBoth(true);
      const { store, ingest } = await clashing(built);
      assert.equal((await ingest.platform(target.slug)).state, "ingested");
      assert.equal((await store.platform(target.slug))?.source.prebuilt, "2026-12-10T00:00:00Z");
      assert.equal((await store.platform(other.slug))?.source.prebuilt, "2026-12-10T00:00:00Z", "the holder is the build's now");
      assert.deepEqual(await store.holdersOf(target.slug, await store.ids(target.slug)), []);
    });

    it("builds the platform itself when the build does not have the holder", async () => {
      const built = await buildBoth(false);
      const { store, ingest } = await clashing(built);
      assert.equal((await ingest.platform(target.slug)).state, "ingested");
      assert.equal((await store.platform(target.slug))?.source.prebuilt, undefined);
      assert.equal((await store.platform(other.slug))?.source.prebuilt, undefined);
    });
  });

  it("builds a platform itself when there is no build at all", async () => {
    const { ingest, sourceReads } = install(sources());
    assert.equal((await ingest.platform(target.slug)).state, "ingested");
    assert.equal(sourceReads(), 1);
  });
});

describe("a platform's Software Library from the built catalogue (ADR-0077)", () => {
  beforeEach(() => clearPrebuiltIndex());

  const FILES = [["Alpha_1985", "Alpha (1985).d64", 174848, "c".repeat(40)]];
  const published = (text: string, sha256 = createHash("sha256").update(text).digest("hex")) => {
    const index: PrebuiltIndex = {
      version: PREBUILT_VERSION,
      ingestFormat: INGEST_FORMAT,
      builtAt: "2026-12-11T00:00:00Z",
      platforms: { c64: { sha256: "0".repeat(64), bytes: 1, games: 1, records: 1, metadata: { sha256: "0".repeat(64), bytes: 1, games: 0 }, library: { sha256, bytes: text.length, files: 1 } } },
    };
    return new MemoryHost({
      network: {
        ...asReleased(BASE, { [prebuiltIndexName()]: utf8Encode(JSON.stringify(index)), [prebuiltLibraryName("c64")]: utf8Encode(text) }),
      },
    });
  };

  it("reads the files the build published", async () => {
    const host = published(JSON.stringify(FILES));
    assert.deepEqual(await prebuiltLibrary(host, BASE, INGEST_FORMAT).files("c64"), FILES);
  });

  it("refuses a file whose hash is not the one the catalogue names", async () => {
    const host = published(JSON.stringify(FILES), "1".repeat(64));
    await assert.rejects(prebuiltLibrary(host, BASE, INGEST_FORMAT).files("c64"), /not blob:1{64}/);
  });

  it("has nothing for a platform without a library", async () => {
    const host = published(JSON.stringify(FILES));
    assert.equal(await prebuiltLibrary(host, BASE, INGEST_FORMAT).files("nes"), null);
  });
});
