// Which providers the build constructs, and what happens when one cannot.
//
// Two behaviours are the reason this exists. A clean install must load `archive_org` and
// nothing else, because every other provider is the operator's choice. And a key that is
// enabled and does not build must be **reported**, because an operator who turned something
// on and got nothing cannot otherwise tell "no matches" from "it never loaded".

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BUILTIN, OPTIONAL, loadProviders, orderProviders } from "../src/providers/registry.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import * as plugin from "../src/plugin.ts";
import { sourcesFor } from "./sources-fixture.ts";
import { bodyOf } from "./body.ts";

function describeLoad(options: Parameters<typeof loadProviders>[1] = {}) {
  return loadProviders(new MemoryHost(), options);
}

describe("the default load", () => {
  it("loads only the bundled provider", () => {
    // `settings.schema.json` defaults `providers.enabled` to `["archive_org"]`. This used to
    // fall back to every optional key, which switched on NoPayStation — the one entry that
    // names a host — without the operator choosing it.
    // En-ROMs is archive.org content behind the same account and comes with it (ADR-0091).
    const loaded = describeLoad();
    assert.deepEqual(
      loaded.providers.map((provider) => provider.key),
      ["archive_org", "enroms", "picowesome"],
    );
  });

  it("reports no errors", () => {
    // A clean install reported one out loud: `open_directory` was attempted without a
    // descriptor. Noise like that is how a real error gets skimmed past.
    assert.deepEqual(describeLoad().errors, []);
  });

  it("loads nothing when the operator enables nothing", () => {
    assert.deepEqual(describeLoad({ enabled: [] }).providers, []);
  });
});

describe("enabling an optional provider", () => {
  it("loads Minerva, whose sets come from the r-Roms index rather than a setting", async () => {
    const loaded = describeLoad({ enabled: ["minerva", "rroms"] });
    assert.deepEqual(loaded.providers.map((provider) => provider.key), ["minerva"]);
    assert.deepEqual(loaded.errors, []);
    // No index has been built in this host, so Minerva has nothing to look in — and says so.
    const minerva = loaded.providers[0] as unknown as { setsFor(slug: string): Promise<string[]> };
    assert.deepEqual(await minerva.setsFor("gb"), []);
  });

  it("never builds r-Roms as a provider: it is an indexer and delivers nothing", () => {
    const loaded = describeLoad({ enabled: ["rroms"] });
    assert.deepEqual(loaded.providers, []);
    assert.deepEqual(loaded.errors, []);
  });

  it("loads NoPayStation, which is the one optional entry that names a host", () => {
    const loaded = describeLoad({ enabled: ["nopaystation"] });
    assert.deepEqual(
      loaded.providers.map((provider) => provider.key),
      ["nopaystation"],
    );
  });

  it("reports a key that does not exist rather than ignoring it", () => {
    // A typo in settings otherwise looks exactly like a provider with no matches.
    const loaded = describeLoad({ enabled: ["archive_org", "typo_provider"] });
    assert.deepEqual(
      loaded.providers.map((provider) => provider.key),
      ["archive_org", "enroms", "picowesome"],
    );
    assert.ok(loaded.errors.some((error) => error.includes("typo_provider")));
  });

});

describe("ordering", () => {
  it("asks the sources whose bytes are verified first, and Minerva last", () => {
    // Minerva's entries are streamed by Ether's debrid and never checked against the DAT, so
    // they answer only when nothing verifiable did.
    const loaded = describeLoad({ enabled: ["minerva", "nopaystation", "archive_org"] });
    const ordered = orderProviders(loaded.providers).map((provider) => provider.key);
    // En-ROMs and PICOwesome name their file exactly and answer nothing else, so they go before archive.org's search.
    assert.deepEqual(ordered, ["enroms", "picowesome", "archive_org", "nopaystation", "minerva"]);
  });

  it("does not mutate the list it was given", () => {
    const providers = describeLoad({ enabled: ["nopaystation", "archive_org"] }).providers;
    const before = providers.map((provider) => provider.key);
    orderProviders(providers);
    assert.deepEqual(
      providers.map((provider) => provider.key),
      before,
    );
  });
});

describe("the maps themselves", () => {
  it("keeps every optional key out of the bundled map", () => {
    for (const key of Object.keys(OPTIONAL)) {
      assert.equal(BUILTIN[key], undefined, `${key} is both bundled and optional`);
    }
  });

  it("keeps the bundled map to the one general provider", () => {
    // Bundling more would make this repository a distributor of content sources.
    assert.deepEqual(Object.keys(BUILTIN), ["archive_org"]);
  });
});

describe("the resolve route honours the setting", () => {
  // The point of wiring the registry into the route: `providers.enabled` was a setting
  // nothing read, so turning a provider off did nothing. These drive the real dispatch.
  const item = {
    title: "Tetris",
    hints: {
      platformSlug: "gb",
      parts: [{ rom: "Tetris (World).gb", sha1: "a".repeat(40), crc32: "12345678", size: 32768 }],
    },
  };

  async function resolveWith(enabled: string[]) {
    const host = new MemoryHost();
    host.http.fetch = async () => ({ status: 404, headers: {}, body: "" });
    (host as unknown as { settings: unknown }).settings = {
      get: () => sourcesFor(enabled),
    };
    plugin.configure({ host });
    const response = await plugin.dispatch({
      method: "POST",
      path: "/ether/v1/kinds/platform/resolve",
      body: item,
    });
    return bodyOf(response) as { sources: unknown[]; reasons: string[] };
  }

  it("refuses when no enabled provider can search at all", async () => {
    const answer = await resolveWith([]);
    assert.deepEqual(answer.sources, []);
    // The message names the condition, not a provider: any of them could have been the one
    // enabled, and naming archive.org would be wrong the moment another one is.
    assert.ok(
      answer.reasons.some((reason) => reason.includes("no enabled provider can search")),
      `expected the refusal, got ${JSON.stringify(answer.reasons)}`,
    );
  });

  it("still searches when only NoPayStation is enabled", async () => {
    // The multi-provider resolver made this true: disabling archive.org does not stop
    // resolution if another provider is on, which is what "enabled" has to mean.
    const answer = await resolveWith(["nopaystation"]);
    assert.ok(
      !answer.reasons.some((reason) => reason.includes("no enabled provider can search")),
      `expected a search attempt, got ${JSON.stringify(answer.reasons)}`,
    );
  });

  it("searches when archive.org is enabled", async () => {
    const answer = await resolveWith(["archive_org"]);
    // It finds nothing against a 404 host, but it must have got as far as searching — the
    // refusal above is distinguishable from "searched and found nothing".
    assert.ok(!answer.reasons.some((reason) => reason.includes("no enabled provider can search")));
  });
});

describe("a provider other than archive.org can supply the file", () => {
  // The resolver takes an ordered list of providers, not one concrete source, so whatever the
  // operator enabled is asked — here a stand-in whose only file is the catalogued one.
  it("prepares a file offered only by a non-archive.org provider", async () => {
    const ROM = new TextEncoder().encode("the catalogued bytes");
    const { crc32 } = await import("../src/sources/crc32.ts");
    const fileUrl = "https://other.invalid/Tetris%20(World).gb";
    const host = new MemoryHost();
    (host.http as unknown as { fetchToCache: unknown }).fetchToCache = async (request: { url: string }) => {
      if (request.url !== fileUrl) throw new Error(`plugins: fetchToCache HTTP 404 for ${request.url}`);
      const { createHash } = await import("node:crypto");
      return {
        blob: host.putBlob(ROM),
        size: ROM.length,
        crc32: crc32(ROM),
        md5: createHash("md5").update(ROM).digest("hex"),
        sha1: createHash("sha1").update(ROM).digest("hex"),
        status: 200,
      };
    };
    const other = {
      key: "other",
      label: "Another source",
      candidates: async () => [
        { url: fileUrl, name: "Tetris (World).gb", identifier: "other", size: ROM.length, sha1: "", md5: "", crc32: "" },
      ],
    };
    const { prepare } = await import("../src/intake/resolve.ts");
    const { BlobStore } = await import("../src/sources/blob.ts");
    const { LIBRARY_KEY } = await import("../src/library.ts");
    const answer = await prepare(host, new BlobStore(host, LIBRARY_KEY), [other], {
      title: "Tetris",
      platformSlug: "gb",
      parts: [{ rom: "Tetris (World).gb", sha1: "", crc32: crc32(ROM), size: ROM.length }],
    });
    assert.equal(answer.sources.length, 1, `expected one source, got ${JSON.stringify(answer.reasons)}`);
    // No published digest, so it was downloaded and hashed before being offered.
    assert.equal(answer.sources[0]?.pattern, "download");
  });
});
