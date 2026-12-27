// One game, one ROM as `settings.schema.json` actually declares it.
//
// The schema declares **flat** keys, and those are what Ether stores, so these drive publish through
// exactly the document a real install hands over.
//
// Verified on a live install before writing these: `/api/plugins/<id>/settings` stored
// `oneGameOneRomEnabled: true`, and publish had to hide 1,783 of 3,677 SNES games.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { Publisher } from "../src/intake/publish.ts";
import { KIND_KEY } from "../src/library.ts";
import { PASSWORD_SECRET } from "../src/sources/archive-account.ts";
import type { IndexStore, PlatformMeta, StoredGame } from "../src/sources/store.ts";

const META: PlatformMeta = {
  blob: undefined as never, // a fake store's record: no blob is read
  slug: "gb",
  label: "Game Boy",
  games: 0,
  records: 0,
  shaShards: 1,
  crcShards: 1,
  gameShards: 1,
  idBuckets: [0],
  source: { url: "https://example.test/gb.xml", authority: "mame", license: "BSD-3-Clause", header: "MAME" },
  builtAt: "2026-11-15T00:00:00Z",
  rejected: 0,
};

function stored(id: number, title: string): StoredGame {
  return {
    id,
    title,
    parts: [{ rom: `${title}.bin`, size: 1024, sha1: "a".repeat(39) + id, crc32: "11111111", region: "USA", revision: "" }],
  };
}

/**
 * A store holding `games`, with `meta.games` matching it.
 *
 * **The count has to match.** `Publisher.publish` reads `this.store.games(slug, 0, meta.games)`, so
 * a fixture larger than its meta has its tail silently dropped — which looks exactly like the
 * setting having hidden it.
 */
function fakeStore(games: StoredGame[], more: Partial<PlatformMeta> = {}): IndexStore {
  const meta = { ...META, ...more, games: games.length, records: games.length };
  const wroteSearch = new Set<string>();
  return {
    // Publish writes the search index from the games it already holds, and refuses the
    // "unchanged" shortcut when one is missing — so the double has to record that it wrote.
    writeSearch: async () => {
      wroteSearch.add(String(0));
    },
    platform: async () => meta,
    games: async (_slug: string, offset: number, limit: number) => games.slice(offset, offset + limit),
    platforms: async () => [meta],
  } as unknown as IndexStore;
}

/** A host whose settings are the flat keys the schema declares. */
function hostWithFlatSettings(flat: Record<string, unknown>): MemoryHost {
  const host = new MemoryHost();
  host.settings.get = () => flat;
  return host;
}

const GAMES = [
  stored(1, "Sonic (USA)"),
  stored(2, "Sonic (Japan)"),
  stored(3, "Sonic (Europe)"),
  stored(4, "Sonic 2 (USA)"),
];

describe("one game, one ROM through the flat schema keys", () => {
  it("is off unless the flat toggle says otherwise", async () => {
    // A region list on its own must not start hiding games: the toggle is the only thing that
    // consents to items leaving the library.
    const host = hostWithFlatSettings({ oneGameOneRomRegionOrder: "USA, Europe" });
    const result = await new Publisher(host, fakeStore(GAMES)).publish("gb");
    assert.equal(result.items, 4, "regions alone must not hide anything");
  });

  it("collapses a title when the flat toggle is on", async () => {
    const host = hostWithFlatSettings({
      oneGameOneRomEnabled: true,
      oneGameOneRomRegionOrder: "USA, Europe, Japan, World",
    });
    const result = await new Publisher(host, fakeStore(GAMES)).publish("gb");
    assert.equal(result.items, 2, "Sonic collapses; Sonic 2 is a different game");
    const titles = host.storedItems(KIND_KEY).map((item) => item.title);
    assert.ok(titles.includes("Sonic (USA)"), `kept the wrong variant: ${titles.join(", ")}`);
  });

  it("follows the flat region order, so a different preference keeps a different release", async () => {
    const host = hostWithFlatSettings({
      oneGameOneRomEnabled: true,
      oneGameOneRomRegionOrder: "Japan, USA, Europe",
    });
    await new Publisher(host, fakeStore(GAMES)).publish("gb");
    const titles = host.storedItems(KIND_KEY).map((item) => item.title);
    assert.ok(titles.includes("Sonic (Japan)"), `the region order was ignored: ${titles.join(", ")}`);
    assert.ok(!titles.includes("Sonic (USA)"));
  });

  it("lets the language read break a tie within a region, never override it", async () => {
    // The language field is one comma-separated text box, so this also covers parsing text into
    // codes — the shape the page actually sends.
    const games = [stored(1, "Sonic (Europe) (Fr,De)"), stored(2, "Sonic (Europe) (En,Fr,De)"), stored(3, "Sonic (Japan)")];
    const host = hostWithFlatSettings({
      oneGameOneRomEnabled: true,
      oneGameOneRomRegionOrder: "USA, Europe",
      oneGameOneRomLanguages: "en",
    });
    await new Publisher(host, fakeStore(games)).publish("gb");
    const titles = host.storedItems(KIND_KEY).map((item) => item.title);
    assert.equal(titles.length, 1);
    assert.ok(
      titles.includes("Sonic (Europe) (En,Fr,De)"),
      `the Europe release in a language read: ${titles.join(", ")}`,
    );
  });

  it("restores every release when the flat toggle goes back off", async () => {
    // Nothing is deleted at ingest, so this is the promise the setting makes: turning it off brings
    // the hidden variants back on the next publish.
    const host = hostWithFlatSettings({ oneGameOneRomEnabled: true });
    const publisher = new Publisher(host, fakeStore(GAMES));
    const on = await publisher.publish("gb");
    assert.equal(on.items, 2);

    host.settings.get = () => ({ oneGameOneRomEnabled: false });
    const off = await publisher.publish("gb");
    assert.equal(off.unchanged, false, "turning it off must take effect");
    assert.equal(off.items, 4);
  });

  it("does not republish when neither the toggle nor its inputs moved", async () => {
    // The fingerprint covers the toggle, the regions and the languages; if it were constant, a
    // change to either list would be skipped as "unchanged".
    const host = hostWithFlatSettings({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: "USA, Europe" });
    const publisher = new Publisher(host, fakeStore(GAMES));
    await publisher.publish("gb");
    const again = await publisher.publish("gb");
    assert.equal(again.unchanged, true, "nothing changed, so nothing should be rewritten");

    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: "Europe, USA" });
    const reordered = await publisher.publish("gb");
    assert.equal(reordered.unchanged, false, "a changed region order must republish");
  });
});

describe("the kinds of release the owner lists (ADR-0076)", () => {
  const hack: StoredGame = { ...stored(5, "Sonic (USA) [h1]"), kind: "hack" };
  const translation: StoredGame = { ...stored(6, "Sonic (Japan) [T+Eng]"), kind: "translation" };
  const all = [...GAMES, hack, translation];

  it("publishes no kind the owner does not list, with 1G1R off", async () => {
    const result = await new Publisher(hostWithFlatSettings({}), fakeStore(all)).publish("gb");
    assert.equal(result.items, 5, "the hack is left out; the translation is listed by default");
  });

  it("publishes it once the owner lists it, from the same catalogue", async () => {
    const result = await new Publisher(hostWithFlatSettings({ listedKinds: ["hack", "fix"] }), fakeStore(all)).publish("gb");
    assert.equal(result.items, 5, "the hack in, the translation out");
  });

  it("leaves it out before 1G1R chooses", async () => {
    const host = hostWithFlatSettings({ oneGameOneRomEnabled: true });
    const result = await new Publisher(host, fakeStore([stored(4, "Sonic 2 (USA)"), { ...stored(7, "Sonic 2 (USA) [b1]"), kind: "bad" }])).publish("gb");
    assert.equal(result.items, 1);
  });
});

describe("games only En-ROMs supplies (#56)", () => {
  const enRomsOnly: StoredGame = { ...stored(8, "Beta (Japan) [T-En by Someone v1.0]"), kind: "translation" };
  const alsoElsewhere: StoredGame = { ...stored(9, "Gamma (Japan) [T+Eng]"), kind: "translation" };
  const all = [...GAMES, enRomsOnly, alsoElsewhere];
  /** The store as an import that read En-ROMs writes it: the En-ROMs-only game's id in the meta. */
  const store = (): IndexStore => fakeStore(all, { accountOnly: [enRomsOnly.id] });
  /** An install's flat settings, with an archive.org account saved or not. */
  const install = (account: boolean, flat: Record<string, unknown> = {}): MemoryHost => {
    const host = hostWithFlatSettings(account ? { ...flat, archiveOrgUsername: "owner@example.test" } : flat);
    if (account) host.secrets.set(PASSWORD_SECRET, "password");
    return host;
  };
  const titles = (host: MemoryHost): string[] => host.storedItems(KIND_KEY).map((item) => item.title);

  for (const oneGameOneRom of [false, true]) {
    const flat = { oneGameOneRomEnabled: oneGameOneRom };
    it(`leaves it out without an account, and keeps a game another source lists (1G1R ${oneGameOneRom ? "on" : "off"})`, async () => {
      const host = install(false, flat);
      await new Publisher(host, store()).publish("gb");
      assert.ok(!titles(host).includes(enRomsOnly.title), titles(host).join(", "));
      assert.ok(titles(host).includes(alsoElsewhere.title), titles(host).join(", "));
    });

    it(`publishes it with an account (1G1R ${oneGameOneRom ? "on" : "off"})`, async () => {
      const host = install(true, flat);
      await new Publisher(host, store()).publish("gb");
      assert.ok(titles(host).includes(enRomsOnly.title), titles(host).join(", "));
      assert.ok(titles(host).includes(alsoElsewhere.title), titles(host).join(", "));
    });
  }

  it("brings it back at the next publish once an account is added, from the same catalogue", async () => {
    const host = install(false);
    const catalogue = store();
    // Ether hands each call its own host object, and the account is read once per host: a call is
    // the same state behind a new object.
    const call = (): Publisher => new Publisher(Object.create(host) as MemoryHost, catalogue);
    await call().publish("gb");
    assert.equal((await call().publish("gb")).unchanged, true);
    host.settings.get = () => ({ archiveOrgUsername: "owner@example.test" });
    host.secrets.set(PASSWORD_SECRET, "password");
    assert.equal((await call().publish("gb")).unchanged, false, "an added account must republish");
    assert.ok(titles(host).includes(enRomsOnly.title), titles(host).join(", "));
  });
});
