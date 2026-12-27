// Reading a Hasheous dump: the byte-level shortcut, and the read kept for the next import (ADR-0021).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest, PROGRESS_KEY } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { signaturesIn, signaturesInLayout, signaturesInMember } from "../src/sources/hasheous.ts";
import { DUMP_READ_FORMAT, keptReadKey, pileTexts } from "../src/sources/dump-pile.ts";
import { utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { LIBRARY_KEY } from "../src/library.ts";

interface Rom {
  name: string;
  sha1?: string;
  crc?: string;
  size?: number;
  source?: string;
  country?: Record<string, string>;
}

/** A member shaped like Hasheous's: metadata around the attribute list, the name near the end. */
function member(name: string, roms: Rom[], extra: Record<string, unknown> = {}) {
  return {
    Id: 1,
    ObjectType: "Game",
    SignatureDataObjects: [{ SignatureId: "9", Name: name, Platform: "Test [bracketed]" }],
    Metadata: [{ Source: "None", Link: "x]y[z" }],
    Attributes: [
      { attributeType: "LongString", attributeName: "AIDescription", Value: "A game with [brackets] in it.\n" },
      { attributeType: "ObjectRelationship", attributeName: "Platform", Value: { Name: "Thing", Aliases: ["a", "b"] } },
      {
        attributeType: "EmbeddedList",
        attributeName: "ROMs",
        attributeRelationType: "ROM",
        Value: roms.map((rom) => ({
          Score: 1,
          Name: rom.name,
          Size: rom.size ?? 1024,
          Crc: rom.crc ?? "0b4a9d45",
          Md5: "c11877894baf875548b73a6b30c94928",
          Sha1: rom.sha1 ?? "599f5d7ee7b57bcb12501f16b19b45e725437912",
          Sha256: "",
          Country: rom.country ?? { US: "United States" },
          Attributes: { serial: "X-1" },
          MediaDetail: {},
          SignatureSource: rom.source ?? "Redump",
        })),
      },
      { attributeType: "EmbeddedList", attributeName: "Tags", Value: [] },
    ],
    CreatedDate: "2025-01-01",
    Name: name,
    IsBlockedFromMatching: false,
    ...extra,
  };
}

const pretty = (value: unknown): string => JSON.stringify(value, null, 2);

function full(text: string) {
  return signaturesIn(JSON.parse(text));
}

describe("signaturesInMember", () => {
  it("reads an indented member from its bytes exactly as the whole parse does", () => {
    const text = pretty(
      member("Ōkami (Japan) [b]", [
        { name: "Ōkami (Japan).bin", country: { JP: "Japan", US: "United States" } },
        { name: "Ōkami (Japan).cue", sha1: "9793f83daf58cf6871eef530aa8878b88a9534e5", size: 128 },
        { name: "Ōkami (Japan).chd", source: "MAMERedump", size: 0 },
      ]),
    );
    const bytes = utf8Encode(text);
    assert.notEqual(signaturesInLayout(bytes), null, "the shortcut must answer an indented member");
    assert.deepEqual(signaturesInMember(bytes), full(text));
    assert.equal(signaturesInMember(bytes).length, 2, "the CHD hash is still left out");
  });

  it("reads every attribute's list, and a member with Windows line ends", () => {
    const doc = member("Two Lists", [{ name: "a.bin" }]);
    (doc.Attributes as unknown[]).push({ attributeName: "MoreROMs", Value: [{ Name: "b.bin", Crc: "12345678", SignatureSource: "TOSEC" }] });
    const text = pretty(doc).replace(/\n/g, "\r\n");
    const bytes = utf8Encode(text);
    assert.notEqual(signaturesInLayout(bytes), null);
    assert.deepEqual(signaturesInMember(bytes), full(text));
    assert.equal(signaturesInMember(bytes).length, 2);
  });

  it("takes the last of a repeated name, as JSON.parse does", () => {
    const text = pretty(member("First", [{ name: "a.bin" }])).replace('\n  "Id": 1,', '\n  "Id": 1,\n  "Name": "Earlier",');
    const bytes = utf8Encode(text);
    assert.deepEqual(signaturesInMember(bytes), full(text));
    assert.equal(signaturesInMember(bytes)[0]!.gameName, "First");
  });

  it("finds the name before the attribute list when it is not after it", () => {
    const doc = member("Before", [{ name: "a.bin" }]);
    const { Name, ...rest } = doc;
    const text = pretty({ Name, ...rest });
    const bytes = utf8Encode(text);
    assert.notEqual(signaturesInLayout(bytes), null);
    assert.deepEqual(signaturesInMember(bytes), full(text));
  });

  it("falls back to the whole parse for anything not laid out for the shortcut", () => {
    const doc = member("Compact", [{ name: "a.bin" }]);
    const compact = JSON.stringify(doc);
    assert.equal(signaturesInLayout(utf8Encode(compact)), null);
    assert.deepEqual(signaturesInMember(utf8Encode(compact)), full(compact));

    // A later `Attributes` replaces the list, as JSON.parse reads it: the shortcut must not answer.
    const replaced = pretty({ ...doc, Attributes: doc.Attributes, Later: 1 }).replace(
      '\n  "Later": 1',
      '\n  "Later": 1,\n  "Attributes": null',
    );
    assert.equal(signaturesInLayout(utf8Encode(replaced)), null);
    assert.deepEqual(signaturesInMember(utf8Encode(replaced)), []);
    assert.deepEqual(full(replaced), []);
  });

  it("rejects a truncated member, as the whole parse does", () => {
    const text = pretty(member("Cut", [{ name: "a.bin" }]));
    const cut = utf8Encode(text.slice(0, Math.floor(text.length * 0.9)));
    assert.equal(signaturesInLayout(cut), null);
    assert.throws(() => signaturesInMember(cut));
  });

  it("answers an empty attribute list with nothing", () => {
    const text = pretty({ ...member("Empty", []), Attributes: [] });
    assert.deepEqual(signaturesInLayout(utf8Encode(text)), []);
    assert.deepEqual(full(text), []);
  });
});

describe("the dump pile", () => {
  it("stores pieces as text the host keeps as UTF-8, each a JSON array of the signatures", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const signatures = full(pretty(member("Ünïcode", [{ name: "a.bin" }, { name: "b.bin", sha1: "1".repeat(40) }])));
    const pieces = pileTexts(signatures, 200);
    assert.equal(pieces.length, 2, "a small limit splits the pile, one signature at least per piece");
    const ref = await blobs.putText("pile", pieces[0]!);
    assert.equal(utf8Decode(host.blob(ref)!), pieces[0]);
    assert.deepEqual(
      pieces.flatMap((piece) => JSON.parse(piece)),
      JSON.parse(JSON.stringify(signatures)),
    );
  });
});

describe("a re-import of an unchanged dump", () => {
  const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy")!;

  function dumpBytes(names: string[]) {
    return zipBuild([
      ...names.map((name, at) => ({
        name: `${name} (${at}).json`,
        data: utf8Encode(pretty(member(name, [{ name: `${name}.hex`, sha1: String(at % 10).repeat(40), crc: `${at % 10}`.repeat(8) }]))),
      })),
      { name: "Broken (99).json", data: utf8Encode("{not json") },
    ]);
  }

  function setup(bytes: Uint8Array, membersPerSlice = 0) {
    const network: Record<string, { bytes: Uint8Array; contentType: string }> = {
      [target.url!]: { bytes, contentType: "application/zip" },
    };
    const host = new MemoryHost({ network, readBytes: 8 * 1024 * 1024 });
    const store = new IndexStore(host.kv, host);
    const make = (options: { budgetMs?: number } = {}) =>
      new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, membersPerSlice, ...options });
    return { host, network, store, make };
  }

  /** The stored index, which a re-import must reproduce exactly. */
  function index(host: MemoryHost): Record<string, string> {
    const out: Record<string, string> = {};
    for (const key of host.kv.list("idx") as string[]) {
      out[key] = String(host.kv.get(key)).replace(/"builtAt":"[^"]*"/g, '"builtAt":""');
    }
    return out;
  }

  const memberReads = (host: MemoryHost) => host.archiveCalls.filter((call) => call === "read" || call === "open").length;

  async function finish(ingest: Ingest) {
    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 20 && step.state === "partial"; guard += 1) step = await ingest.platform("arduboy");
    return step;
  }

  it("converts the pile its last read kept, without reading a member, to the same index", async () => {
    const { host, make } = setup(dumpBytes(["Alpha", "Beta", "Gamma"]), 2);
    const first = await finish(make());
    assert.equal(first.state, "ingested", first.detail);
    const before = index(host);
    const kept = JSON.parse(String(host.kv.get(keptReadKey("arduboy"))));
    assert.equal(kept.readFormat, DUMP_READ_FORMAT);
    assert.equal(kept.members, 4);
    assert.equal(kept.unreadable, 1);
    assert.match(kept.dump, /^blob:[0-9a-f]{64}$/);
    assert.equal(host.kv.get(`${PROGRESS_KEY}:dump:arduboy`), null, "the cursor still goes");

    const reads = memberReads(host);
    const again = await make().platform("arduboy");
    assert.equal(again.state, "ingested", again.detail);
    assert.equal(memberReads(host), reads, "no member is read again");
    assert.deepEqual(index(host), before);
    assert.equal(JSON.parse(String(host.kv.get(`${PROGRESS_KEY}`))).platforms.arduboy.rejected, 0);
  });

  it("reads again when the dump's bytes changed", async () => {
    const { host, network, make } = setup(dumpBytes(["Alpha", "Beta"]));
    await finish(make());
    network[target.url!] = { bytes: dumpBytes(["Alpha", "Beta", "Delta"]), contentType: "application/zip" };
    const reads = memberReads(host);
    const step = await finish(make());
    assert.equal(step.state, "ingested", step.detail);
    assert.ok(memberReads(host) > reads, "a changed dump is read");
    assert.equal(step.games, 3);
  });

  it("sizes a re-read's first slice by what the last read measured, not by the guess", async () => {
    // NES measured 86 ms a member; its first slice after a re-read was sized at the 20 ms guess and
    // ran 43 s of a 20 s slice (docs/audits/2026-12-05-maintenance-overruns.md).
    const names = Array.from({ length: 200 }, (_, at) => `Game ${at}`);
    const { host, network, make } = setup(dumpBytes(names), 600);
    await finish(make());
    const kept = JSON.parse(String(host.kv.get(keptReadKey("arduboy"))));
    host.kv.put(keptReadKey("arduboy"), JSON.stringify({ ...kept, msPerMember: 100 }));
    network[target.url!] = { bytes: dumpBytes([...names, "Delta"]), contentType: "application/zip" };
    // A 2 s budget aims at 1 s: 10 members at the measured 100 ms, where the 20 ms guess read 50.
    const step = await make({ budgetMs: 2_000 }).platform("arduboy");
    assert.match(step.detail ?? "", /read 10 of 202 members/);
  });

  it("stores every kind, each game marked, whatever the owner lists (ADR-0076)", async () => {
    const { host, store, make } = setup(dumpBytes(["Alpha", "Beta (Hack)", "Gamma (Demo)"]));
    const first = await finish(make());
    assert.equal(first.games, 3, "the publish, not the import, leaves out what the owner does not list");
    const kept = JSON.parse(String(host.kv.get(keptReadKey("arduboy"))));
    assert.equal(kept.signatures, 3);
    assert.equal(kept.listed, undefined, "a read records no choice of kinds");
    const games = await store.games("arduboy", 0, 3);
    assert.deepEqual(games.map((game) => [game.title, game.kind ?? null]), [
      ["Alpha (USA)", null],
      ["Beta (Hack) (USA)", "hack"],
      ["Gamma (Demo) (USA)", "demo"],
    ]);
  });

  it("reads again when the read format changed", async () => {
    const { host, make } = setup(dumpBytes(["Alpha", "Beta"]));
    await finish(make());
    const kept = JSON.parse(String(host.kv.get(keptReadKey("arduboy"))));
    host.kv.put(keptReadKey("arduboy"), JSON.stringify({ ...kept, readFormat: DUMP_READ_FORMAT - 1 }));
    const reads = memberReads(host);
    const step = await finish(make());
    assert.equal(step.state, "ingested", step.detail);
    assert.ok(memberReads(host) > reads);
    assert.equal(JSON.parse(String(host.kv.get(keptReadKey("arduboy")))).readFormat, DUMP_READ_FORMAT);
  });

  it("reads again, in the same call, when the cache evicted the list of pieces", async () => {
    const { host, make } = setup(dumpBytes(["Alpha", "Beta"]));
    await finish(make());
    const before = index(host);
    const kept = JSON.parse(String(host.kv.get(keptReadKey("arduboy"))));
    host.evict((ref) => ref !== kept.pieces);
    const reads = memberReads(host);
    const step = await make().platform("arduboy");
    assert.equal(step.state, "ingested", step.detail);
    assert.ok(memberReads(host) > reads);
    assert.deepEqual(index(host), before);
  });

  it("starts the read over when the cache evicted the pile itself", async () => {
    const { host, make } = setup(dumpBytes(["Alpha", "Beta"]));
    await finish(make());
    const before = index(host);
    const kept = JSON.parse(String(host.kv.get(keptReadKey("arduboy"))));
    const pieces = JSON.parse(utf8Decode(host.blob(kept.pieces)!)) as string[];
    host.evict((ref) => !pieces.includes(ref));

    const evicted = await make().platform("arduboy");
    assert.equal(evicted.state, "partial", "a missing piece is a re-read, not a failure");
    assert.match(evicted.detail ?? "", /no longer in the cache/);
    assert.equal(host.kv.get(keptReadKey("arduboy")), null);

    const step = await finish(make());
    assert.equal(step.state, "ingested", step.detail);
    assert.deepEqual(index(host), before);
  });

  it("estimates a conversion from the signatures, not from how fast the members were read", async () => {
    // Two members carrying 300 signatures each: reading them is two members' work, converting them
    // is 600 signatures'. Estimated from the read, a 1 s call would start this conversion.
    const roms = (prefix: string): Rom[] =>
      Array.from({ length: 300 }, (_, at) => ({ name: `${prefix}${at}.bin`, sha1: (prefix + at).padStart(40, "0").slice(-40).replace(/[^0-9a-f]/g, "a") }));
    const bytes = zipBuild([
      { name: "A (1).json", data: utf8Encode(pretty(member("A", roms("a")))) },
      { name: "B (2).json", data: utf8Encode(pretty(member("B", roms("b")))) },
    ]);
    const { make } = setup(bytes);
    const step = await make({ budgetMs: 1_000 }).platform("arduboy");
    assert.equal(step.state, "partial");
    assert.match(step.detail ?? "", /converting them to records needs about 3 s/);
  });
});
