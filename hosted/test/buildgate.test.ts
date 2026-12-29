// The staleness gate is a mechanism, so it gets a test that fails when it stops being one.
//
// Why this file exists. `npm run check` runs `scripts/build.mjs --check`, and every doc in this
// repository says a stale bundle is "a plugin that installs and then runs last week's code".
// The check was nevertheless incapable of failing: `esbuild` writes `outfile` as part of
// building, so `--check` compared the artifact against the copy it had just written. Confirmed
// by changing a string that ships in the bundle — `--check` still reported "current". A second
// symptom hid the first: `npm run check` was silently *rebuilding* `dist/plugin.js`, so a
// working tree that had not been rebuilt looked clean afterwards.
//
// Two things are asserted, and they cover different halves of that:
//
//   1. `bundle()` builds with `write: false`, so checking cannot write.
//   2. `--check` really fails when a shipped string changes, which is the behaviour, not the
//      implementation. This runs the real script, because the defect was in the real script.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SCRIPT = resolve(ROOT, "scripts/build.mjs");
const ARTIFACT = resolve(ROOT, "dist/plugin.js");

/** Run the real build script and report its exit code and output. */
function runBuild(args: readonly string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: ROOT }, (error, stdout, stderr) => {
      done({ code: error === null ? 0 : 1, out: `${stdout}${stderr}` });
    });
  });
}

describe("the bundle staleness gate", () => {
  // A copy: the artifact itself is packed, checked and read while this runs.
  let dir = "";
  let copy = "";

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "buildgate-"));
    copy = join(dir, "plugin.js");
    await copyFile(ARTIFACT, copy);
  });

  after(async () => await rm(dir, { recursive: true, force: true }));

  it("passes when the artifact matches the sources", async () => {
    for (const args of [["--check"], ["--check", copy]]) {
      const { code, out } = await runBuild(args);
      assert.equal(code, 0, out);
      assert.match(out, /is current/);
    }
  });

  it("fails when the artifact does not match the sources, and leaves it as it was", async () => {
    // A single added line: it differs from what the sources produce and still parses, so the failure
    // is the staleness check's and not a syntax error's. Without `write: false` the check would mend it.
    const stale = `${await readFile(ARTIFACT, "utf8")}\n// touched by test/buildgate.test.ts\n`;
    await writeFile(copy, stale, "utf8");
    const { code, out } = await runBuild(["--check", copy]);
    assert.equal(code, 1, `the gate accepted a stale artifact:\n${out}`);
    assert.match(out, /is stale/);
    assert.equal(await readFile(copy, "utf8"), stale);
  });
});
