// The pinned table must be generated, not maintained.
//
// A hand-copied source list drifts the day someone adds a platform, and the
// failure looks like "this build does not know about that console" rather than a
// bug. So the test regenerates it with the repository's own emitter and insists
// the result is byte-identical.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { PINNED_PLATFORMS, bySlug } from "../src/sources/pinned.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");

describe("generated table", () => {
  it("matches what the emitter produces now", () => {
    // Throws with a non-zero exit if the file is stale.
    execFileSync("python3", ["hosted/scripts/emit_pinned.py", "--check"], {
      cwd: repo,
      stdio: "pipe",
    });
    assert.ok(readFileSync(path.join(here, "../src/sources/pinned.ts"), "utf8").length > 0);
  });
});

describe("the table itself", () => {
  it("has a row per platform, with a label and a slug", () => {
    assert.ok(PINNED_PLATFORMS.length > 90, `only ${PINNED_PLATFORMS.length} platforms`);
    const slugs = new Set<string>();
    for (const platform of PINNED_PLATFORMS) {
      assert.match(platform.slug, /^[a-z0-9][a-z0-9-]*$/, platform.slug);
      assert.ok(platform.label.length > 0, `${platform.slug} has no label`);
      assert.ok(!slugs.has(platform.slug), `duplicate ${platform.slug}`);
      slugs.add(platform.slug);
    }
  });

  it("uses https for every source", () => {
    for (const platform of PINNED_PLATFORMS) {
      if (platform.url === null) {
        assert.equal(platform.format, "none", `${platform.slug} has a format but no url`);
        continue;
      }
      assert.ok(platform.url.startsWith("https://"), `${platform.slug}: ${platform.url}`);
      assert.notEqual(platform.format, "none", `${platform.slug} has a url but no format`);
    }
  });

  it("says why a platform has no source of its own", () => {
    for (const platform of PINNED_PLATFORMS) if (platform.url === null) assert.match(platform.reason ?? "", /listed under|no game list|after v1|left out/, platform.slug);
  });

  it("knows the cartridge platforms by name", () => {
    const gb = bySlug("gb");
    assert.ok(gb);
    assert.match(gb.label, /Game Boy/);
    // No-Intro from Hasheous, one file to a game (`ONE_FILE_PER_GAME`): MAME's chip-level lists left
    // most cartridge games unplayable. Atari 2600 keeps MAME's list, which holds more games.
    assert.match(gb.url ?? "", /hasheous\.org/);
    assert.equal(gb.format, "zip");
    assert.match(bySlug("atari2600")?.url ?? "", /mamedev\/mame/);
    assert.equal(bySlug("not-a-platform"), null);
  });

  it("records which platforms arrive as a Hasheous ZIP dump", () => {
    const ps2 = bySlug("ps2");
    assert.ok(ps2);
    assert.equal(ps2.format, "zip");
    assert.match(ps2.url ?? "", /hasheous\.org/);
  });
});
