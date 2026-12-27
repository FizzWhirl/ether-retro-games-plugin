// The grant this plugin asks for, and what an operator is told when it is the binding term.
//
// Both halves matter. The numbers are sized from measurements so a future pack does not walk
// into a cliff, and the message names the file count and the remedy so the failure is
// readable when it does happen. A cap that fails silently is the bug this file exists to stop.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  DECLARED_LIMITS,
  DEFAULT_GRANTED_MEMBERS,
  HOST_DEFAULT_CEILINGS,
  explainArchiveRefusal,
} from "../src/limits.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

const manifest = JSON.parse(
  readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"),
) as { ether: { runtime: { limits?: Record<string, unknown> } } };

/**
 * The largest thing seen across the 15 real dumps cached by two live installs.
 *
 * Measured with Python's `zipfile` against the cached blobs, not taken from a wiki: the Amiga
 * dump is the widest (42,919 members), the deepest (1.52 GiB expanded) and the largest
 * download; LaunchBox holds the largest single member.
 */
const MEASURED = {
  members: 42_919, // Commodore Amiga.zip
  expandedBytes: 1.52e0 * GiB, // the same dump, expanded
  memberBytes: 496.4 * MiB, // LaunchBox Metadata.xml
  fetchBytes: 173 * MiB, // Commodore Amiga.zip
};

describe("the grant this plugin asks for", () => {
  it("is the same in the manifest and in the constants", () => {
    // Two copies on purpose: the manifest is what the host reads, and the constants are what
    // the copy and the refusal message quote. Drift would mean a message that states an
    // allowance the plugin never asked for, so it is a gate failure rather than a comment.
    assert.deepEqual(manifest.ether.runtime.limits, DECLARED_LIMITS);
  });

  it("clears every measured worst case with room to grow", () => {
    // Room, not a rounding error: the previous 512 MiB member cap sat 3% above LaunchBox's
    // 496.4 MiB XML, which grows every month. That is a cliff with a date on it.
    // The three byte limits are not asked (ADR-0065), so Ether's own defaults are what must clear them.
    assert.ok(
      HOST_DEFAULT_CEILINGS.fetchBytes >= 10 * MEASURED.fetchBytes,
      "a dump ten times the largest one seen still fits",
    );
    assert.ok(
      HOST_DEFAULT_CEILINGS.archiveMemberBytes >= 3 * MEASURED.memberBytes,
      "the LaunchBox XML triples before it meets the member cap",
    );
    assert.ok(
      HOST_DEFAULT_CEILINGS.archiveExpandedBytes >= 4 * MEASURED.expandedBytes,
      "an archive four times the widest one seen still expands",
    );
    assert.ok(
      DEFAULT_GRANTED_MEMBERS >= 1.5 * MEASURED.members,
      "the member allowance clears the widest dump by half again",
    );
  });

  it("asks for the most the host will accept, so an operator's ceiling is the one that binds", () => {
    // `granted = min(ceiling, request)` (`plugins/runtime_limits.go`). Asking below the
    // ceiling would silently override an operator who raised it: they would set 200,000, see
    // no change, and have nothing to read. Asking at the request maximum makes the host's
    // ceiling the only term that decides.
    assert.equal(DECLARED_LIMITS.archiveMembers, 1_000_000, "the host refuses more than this");
    assert.equal(DEFAULT_GRANTED_MEMBERS, HOST_DEFAULT_CEILINGS.archiveMembers);
  });

  it("keeps the heap a reservation, not an aspiration", () => {
    // `memoryBytes` is the one number that is actually allocated. The archive caps are free
    // to be generous; this one is sized to what the guest uses, and the directory cap it
    // scales (memory/8) is still far above the 3.24 MiB the widest dump needs.
    assert.ok(DECLARED_LIMITS.memoryBytes <= HOST_DEFAULT_CEILINGS.memoryBytes);
    assert.ok(DECLARED_LIMITS.memoryBytes >= 128 * MiB, "the default 32 MiB does not fit a catalogue");
    assert.ok(DECLARED_LIMITS.memoryBytes / 8 > 5 * MiB, "the scaled directory cap clears 3.24 MiB");
  });
});

describe("what an operator reads when the host refuses a dump", () => {
  it("names the file count, the allowance and the remedy when the count is the problem", () => {
    const message = explainArchiveRefusal("https://x.test/Commodore%20Amiga.zip", 71_204, DEFAULT_GRANTED_MEMBERS, 173 * MiB);
    assert.match(message, /Commodore%20Amiga\.zip/);
    assert.match(message, /71,204 files/, "the measured count is the fact, not a symptom");
    assert.match(message, /65,535 per archive/, "the allowance is the host ceiling");
    assert.match(message, /Files per archive/, "the remedy has to name the setting");
    assert.match(message, /173 MiB downloaded/);
  });

  it("says so when the count is inside the allowance, because the message is shared", () => {
    // The host answers "ZIP directory exceeds owner limits or has unsupported layout" for the
    // count, the directory bytes, the compression ratio and a malformed record alike. Guessing
    // wrong would send an operator to raise a limit that was never the binding one.
    const message = explainArchiveRefusal("https://x.test/small.zip", 900, DEFAULT_GRANTED_MEMBERS);
    assert.match(message, /directory tables/);
    assert.doesNotMatch(message, /900 files is more/);
  });

  it("quotes the members this install grants, not Ether's default", () => {
    // An owner who raised "Files per archive" to 100,000 was still told the allowance was 65,535.
    const message = explainArchiveRefusal("https://x.test/dump.zip", 120_000, 100_000);
    assert.match(message, /holds 120,000 files and this install allows 100,000 per archive/);
  });

  it("stays actionable when the count could not be read", () => {
    const message = explainArchiveRefusal("https://x.test/dump.zip", null, DEFAULT_GRANTED_MEMBERS);
    assert.doesNotMatch(message, /null|undefined/, "a missing measurement is not a value");
    assert.match(message, /Files per archive/);
  });

  it("carries no em dash and no exclamation mark", () => {
    // The console's copy linter rejects both, and a rendered plugin page is where this lands.
    for (const message of [
      explainArchiveRefusal("https://x.test/a.zip", 71_204, DEFAULT_GRANTED_MEMBERS, 173 * MiB),
      explainArchiveRefusal("https://x.test/a.zip", 10, DEFAULT_GRANTED_MEMBERS),
      explainArchiveRefusal("https://x.test/a.zip", null, DEFAULT_GRANTED_MEMBERS),
    ]) {
      assert.doesNotMatch(message, /[—–!]/);
    }
  });
});

describe("no pinned dump is near the one limit we cannot widen", () => {
  // `archiveMembers` is the only cap with no headroom to buy: Ether refuses a request above one
  // million but grants 65,535 by default, so a dump past that cannot be read on a default install
  // at any value we can declare. Nothing in the code can fix that, so the guard has to be at build
  // time, where adding such a dump is a decision rather than a discovery.
  //
  // The table is measured by `scripts/probe_dump_members.py` (a 64 KiB range request per dump,
  // read from each archive's own end-of-directory record) and recorded here so the gate stays
  // offline. Refresh it with `--write`; `--check` fails if any dump has grown past the allowance.
  const recorded = JSON.parse(
    readFileSync(new URL("./fixtures/dump-members.json", import.meta.url), "utf8"),
  ) as { allowance: number; platforms: Record<string, { members: number | null; note?: string }> };

  it("records every platform pinned to a ZIP, so a new bulk dump cannot be added unmeasured", () => {
    const zipSlugs = PINNED_PLATFORMS.filter((platform) => platform.format === "zip").map(
      (platform) => platform.slug,
    );
    assert.ok(zipSlugs.length > 0, "there are ZIP sources to check");
    const missing = zipSlugs.filter((slug) => !(slug in recorded.platforms));
    assert.deepEqual(
      missing,
      [],
      "run `python3 scripts/probe_dump_members.py --write` after pinning a new dump",
    );
  });

  /**
   * Dumps past the allowance that an install adopts from the built catalogue (ADR-0076) and builds
   * itself only when that cannot be had, where the refusal names the owner's "Files per archive".
   * Node reads them with no member limit. Each is a decision, recorded with its count.
   */
  const BUILT_ONLY: Record<string, string> = {
    // 163,414 files (2026-12-11): every TOSEC disk and tape (ADR-0077).
    c64: "the Commodore 64 dump",
  };
  const measured = () => Object.entries(recorded.platforms).filter(([slug]) => BUILT_ONLY[slug] === undefined);

  it("keeps every measured dump inside the allowance", () => {
    assert.equal(recorded.allowance, DEFAULT_GRANTED_MEMBERS, "the table was made against a different grant");
    const over = measured()
      .filter(([, entry]) => typeof entry.members === "number" && entry.members > DEFAULT_GRANTED_MEMBERS)
      .map(([slug, entry]) => `${slug}=${entry.members}`);
    assert.deepEqual(
      over,
      [],
      "a dump this wide cannot be read on a default install; it needs a split source or an " +
        "operator override, and `docs/limits.md` records which",
    );
  });

  it("says which platform is closest to the wall, so the next review has a starting point", () => {
    const ranked = measured()
      .filter(([, entry]) => typeof entry.members === "number")
      .sort(([, a], [, b]) => (b.members ?? 0) - (a.members ?? 0));
    const [widest, second] = ranked;
    assert.ok(widest !== undefined && second !== undefined, "at least two dumps are recorded");
    // Measured 2026-11-17: the Amiga dump is 42,919 (65% of the allowance) and PS3 is 26,102
    // (40%). Recorded as an assertion rather than a comment so a jump is visible in a diff.
    assert.ok(
      (widest[1].members ?? 0) / DEFAULT_GRANTED_MEMBERS < 0.7,
      `${widest[0]} is at ${Math.round(((widest[1].members ?? 0) / DEFAULT_GRANTED_MEMBERS) * 100)}% of ` +
        "the allowance, which is close enough that the allowance itself needs revisiting",
    );
  });
});

describe("the refusal path end to end", () => {
  it("quotes the members the owner granted, read from the host", async () => {
    const host = new MemoryHost({ limits: { archiveMembers: 100_000 } });
    const store = new BlobStore(host, "platform");
    const bytes = zipBuild([{ name: "one.json", data: new TextEncoder().encode("{}") }]);
    const ref = await store.put("dump.zip", bytes);
    host.archive!.list = () => {
      throw new Error("plugins: ZIP directory exceeds owner limits or has unsupported layout");
    };
    await assert.rejects(() => store.reopen(ref, bytes.length, "https://x.test/dump.zip"), /allowance of 100,000/);
  });

  it("names both archive settings when Ether refuses an archive for its files' sizes (ADR-0065)", async () => {
    const data = new TextEncoder().encode("0123456789".repeat(200));
    const bytes = zipBuild([{ name: "a.bin", data }, { name: "b.bin", data }]);
    const url = "https://x.test/set.zip";
    for (const [limits, hostWords] of [
      [{ archiveMemberBytes: 1_000 }, /ZIP member exceeds size/],
      [{ archiveExpandedBytes: 3_000 }, /ZIP expanded size exceeds limit/],
    ] as const) {
      const host = new MemoryHost({ limits });
      const store = new BlobStore(host, "platform");
      const ref = await store.put("set.zip", bytes);
      await assert.rejects(
        () => store.reopen(ref, bytes.length, url),
        (error: Error) => {
          assert.match(error.message, /^set\.zip: Ether will not open this archive/);
          assert.match(error.message, hostWords, "Ether's own reason is kept");
          assert.match(error.message, /"File inside an archive"/);
          assert.match(error.message, /"Archive total"/);
          assert.doesNotMatch(error.message, /[—–!]/);
          return true;
        },
      );
    }
  });

  it("counts the real archive and reports it instead of the host's message", async () => {
    const host = new MemoryHost();
    const store = new BlobStore(host, "platform");
    const bytes = zipBuild([
      { name: "one.json", data: new TextEncoder().encode("{}") },
      { name: "two.json", data: new TextEncoder().encode("{}") },
      { name: "three.json", data: new TextEncoder().encode("{}") },
    ]);
    const ref = await store.put("dump.zip", bytes);

    // The host's own words, reproduced: this is the string a live install put in the
    // platform's progress record and nowhere else.
    host.archive!.list = () => {
      throw new Error("plugins: ZIP directory exceeds owner limits or has unsupported layout");
    };

    await assert.rejects(
      () => store.reopen(ref, bytes.length, "https://hasheous.org/api/v1/Dumps/platforms/Amiga.zip"),
      (error: Error) => {
        assert.match(error.message, /Amiga\.zip/, "the dump is named");
        assert.match(error.message, /3 files/, "read from the archive's own directory record");
        assert.match(error.message, /Files per archive/, "and the remedy is quoted");
        assert.doesNotMatch(error.message, /exceeds owner limits/, "not the host's wording");
        return true;
      },
    );
  });

  it("leaves a refusal that is not about size alone", async () => {
    const host = new MemoryHost();
    const store = new BlobStore(host, "platform");
    const bytes = zipBuild([{ name: "a.json", data: new TextEncoder().encode("{}") }]);
    const ref = await store.put("dump.zip", bytes);
    host.archive!.list = () => {
      throw new Error("plugins: split ZIP archives are unsupported");
    };

    await assert.rejects(
      () => store.reopen(ref, bytes.length, "https://x.test/a.zip"),
      /split ZIP archives are unsupported/,
    );
  });
});
