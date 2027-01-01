// What automation may merge without the owner, and when it asks for a release (ADR-0127).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { acceptable, heldCounts, isAutomatic, ownersPaths, ownersReasons, readVerdict, type Change, type ChangedFile } from "../scripts/auto-merge.ts";
import { isDue, nextVersion, released, unreleased } from "../scripts/release-pr.ts";

const file = (path: string, patch = "+x", more: Partial<ChangedFile> = {}): ChangedFile => ({ path, additions: 1, deletions: 0, patch, ...more });
const change = (files: ChangedFile[], json: Change["json"] = {}, dependabot = false): Change => ({ files, json, dependabot });
const reasons = (...files: ChangedFile[]): string[] => ownersReasons(change(files));

describe("what a second reader's yes is enough for", () => {
  it("is a catalogue fix with its test, notes and bundle", () => {
    assert.deepEqual(reasons(
      file("hosted/src/sources/merge.ts", "+const a = 1;\n+// see https://example.org"),
      file("hosted/test/merge.test.ts", "+  it(\"holds\", () => {"),
      file("hosted/scripts/catalogue-former-ids.ts"),
      file("CHANGELOG.md"),
      file("docs/adr/0126-x.md"),
      { path: "hosted/dist/plugin.js", additions: 9000, deletions: 9000 },
    ), []);
  });

  it("is a client's new release, and Ether's with the oldest one supported", () => {
    const was = { version: "1.0.4", minEther: "0.4.2" };
    const manifest = (after: object): Change["json"] => ({ "manifest.json": { before: was, after } });
    const files = [file("compat/clients.json"), file(".github/ether-release"), file("schemas/plugin-manifest.v1.json"), file("manifest.json")];
    assert.deepEqual(ownersReasons(change(files, manifest({ ...was, minEther: "0.4.3" }))), []);
    assert.equal(ownersReasons(change(files, manifest({ ...was, version: "1.0.5" }))).length, 1);
    assert.equal(ownersReasons(change(files, manifest({ ...was, ether: { permissions: { network: ["example.org"] } } }))).length, 1);
  });

  for (const path of [".github/workflows/ci.yml", "scripts/pack.sh", "hosted/scripts/catalogue-guard.ts", "hosted/scripts/auto-merge.ts", "hosted/scripts/kept-keys.txt", "hosted/package.json", "hosted/test/fixtures/upgrade/1.0.0.json", "hosted/test/upgrade.test.ts",
    "settings.schema.json", "dat-sources.json", "AGENTS.md", "docs/CLAUDE.md", "hosted/src/CLAUDE.md", ".claude/settings.json", "compat/.mcp.json", ".gitattributes", "hosted/.npmrc", "hosted/dist/other.js"]) {
    it(`is not a change to ${path}`, () => {
      assert.ok(reasons(file(path)).length > 0);
      assert.deepEqual(ownersPaths([{ path }], true), path === "hosted/package.json" ? [] : [path]);
      assert.equal(reasons(file("docs/moved.md", "", { from: path })).length, 1);
    });
  }

  it("is not new reach for the code: an address, the environment, code that is run", () => {
    for (const line of ['fetch("https://example.org")', "process.env.KEY", 'import { x } from "node:child_process"', "eval(text)", "await import(name)", 'process["env"]', "const { env } = process;", "/* */ eval(text)"]) {
      assert.equal(reasons(file("hosted/src/sources/a.ts", `+${line}`)).length, 1, line);
      assert.deepEqual(reasons(file("hosted/src/sources/a.ts", `-${line}`)), [], line);
    }
  });

  it("is a test that loads the plugin's own files, and no others", () => {
    const own = '    const { a } = await import("../src/sources/a.ts");';
    assert.deepEqual(reasons(file("hosted/test/a.test.ts", `+${own}`)), []);
    assert.equal(reasons(file("hosted/src/sources/a.ts", `+${own}`)).length, 1);
    for (const line of ["await import(name)", "await import(`../src/${name}.ts`)", 'await import("node:fs")', 'await import("../scripts/auto-merge.ts")', 'await import("../src/../scripts/auto-merge.ts")', 'await import("../src/a.ts" + name)', `${own} await import(name)`, `${own} eval(text)`]) {
      assert.equal(reasons(file("hosted/test/a.test.ts", `+${line}`)).length, 1, line);
    }
  });

  it("is the versions README names, and not its words", () => {
    assert.deepEqual(reasons(file("README.md", "-Tested with Argosy v3.13.0\n+Tested with Argosy v3.14.1")), []);
    const moved = (from: string, to: string) => reasons(file("README.md", `-Tested with Argosy ${from} and Grout v5.4.1.0\n+Tested with Argosy ${to} and Grout v5.4.1.0`));
    for (const [from, to] of [["v3.16.2", "v3.17.0-beta.2"], ["v3.17.0-beta.2", "v3.17.0-beta.3"], ["v3.17.0-rc.1", "v3.17.0"]] as const) assert.deepEqual(moved(from, to), [], to);
    for (const to of ["v3.17.0-beta.2 only", "v3.17.0-betas", "v3.17.0-best"]) assert.deepEqual(moved("v3.16.2", to), ["it changes the README's words"], to);
    assert.deepEqual(reasons(file("README.md", "+A new claim")), ["it changes the README's words"]);
  });

  it("is not nothing at all", () => {
    assert.deepEqual(reasons(), ["it changes nothing"]);
  });

  it("is not fewer tests, a skipped one, a diff left out, or a very large change", () => {
    assert.deepEqual(reasons(file("hosted/test/a.test.ts", '-  it("a", () => {\n+  // gone')), ["it removes tests"]);
    assert.equal(reasons(file("hosted/test/a.test.ts", '+  it.skip("a", () => {')).length, 1);
    assert.deepEqual(reasons(file("hosted/test/a.test.ts", "-    assert.equal(a, 1);\n+    a();")), ["it removes tests"]);
    for (const additions of [0, 5]) assert.equal(reasons({ path: "hosted/src/a.ts", additions, deletions: 0 }).length, 1);
    assert.deepEqual(reasons({ path: "hosted/src/b.ts", from: "hosted/src/a.ts", additions: 0, deletions: 0 }), []);
    assert.equal(reasons(file("hosted/src/a.ts", "+x", { additions: 2000 })).length, 1);
  });
});

describe("a tool update", () => {
  const update = (range: string, entry: object = {}): string[] => ownersReasons(change([file("hosted/package.json"), file("hosted/package-lock.json")], {
    "hosted/package.json": { before: { name: "x", devDependencies: { esbuild: "^0.28.2", typescript: "^7.1.2" } }, after: { name: "x", devDependencies: { esbuild: "^0.28.2", typescript: range } } },
    "hosted/package-lock.json": { before: { packages: {} }, after: { packages: { "node_modules/typescript": { resolved: "https://registry.npmjs.org/typescript.tgz", ...entry } } } },
  }, true));

  it("is merged within a major version, from npm, with no new install script", () => {
    assert.deepEqual(update("^7.2.0"), []);
    assert.equal(update("^8.0.0").length, 1);
    assert.equal(update("^7.2.0", { resolved: "https://example.org/typescript.tgz" }).length, 1);
    assert.equal(update("^7.2.0", { hasInstallScript: true }).length, 1);
  });
});

describe("whose pull request it is", () => {
  const pr = { headRefName: "client/argosy-v3", author: { login: "app/github-actions" }, isCrossRepository: false, labels: [] };
  it("is only a bot's, on its own kind of branch here, not handed over yet", () => {
    assert.equal(isAutomatic(pr), true);
    assert.equal(isAutomatic({ ...pr, author: { login: "someone" } }), false);
    assert.equal(isAutomatic({ ...pr, isCrossRepository: true }), false);
    assert.equal(isAutomatic({ ...pr, headRefName: "release/next" }), false);
    assert.equal(isAutomatic({ ...pr, labels: [{ name: "ready-for-human" }] }), false);
  });
});

describe("a review's answer", () => {
  it("is read from its first two lines, and is the owner's when it cannot be", () => {
    assert.deepEqual(readVerdict("merge: it holds\nurgent: yes\nText"), { do: "merge", why: "it holds", urgent: true });
    assert.deepEqual(readVerdict("`fix: a test`\nurgent: no"), { do: "fix", why: "a test", urgent: false });
    assert.equal(readVerdict("").do, "owner");
    assert.equal(readVerdict("I think we can merge: yes").do, "owner");
  });
});

describe("held counts a review found right", () => {
  const table = [
    "| Platform | Field | Before | After | Change | |",
    "| c64 | games | 228913 | 231487 | +2574 (1.1%) | **rise** |",
    "| nes | TOSEC | 1000 | 600 | -400 (-40.0%) | **drop** |",
    "| gba | games | 500 | 0 | -500 (-100.0%) | **gone** |",
  ].join("\n");
  it("are taken up to a quarter, and only when held", () => {
    assert.equal(heldCounts(table).length, 3);
    assert.deepEqual(acceptable(table, "c64:games"), { accept: ["c64:games"] });
    assert.deepEqual(acceptable(table, "c64"), { accept: ["c64:games"] });
    for (const wanted of ["nes:TOSEC", "gba", "snes", "c64:TOSEC", "c64, nes", ""]) assert.ok("why" in acceptable(table, wanted), wanted);
  });
});

describe("asking for a release", () => {
  const log = "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- **A.** b\n\n## [1.0.4] - 2026-12-28\n\n### Added\n\n- c\n";
  it("moves the unreleased notes under the next version", () => {
    assert.equal(unreleased(log), "### Fixed\n\n- **A.** b");
    assert.equal(nextVersion("1.0.4", unreleased(log)), "1.0.5");
    assert.equal(nextVersion("1.0.4", "### Added\n\n- c"), "1.1.0");
    const next = released(log, "1.0.5", "2027-01-11");
    assert.equal(unreleased(next), "");
    assert.match(next, /## \[Unreleased\]\n\n## \[1\.0\.5\] - 2027-01-11\n\n### Fixed\n\n- \*\*A/);
  });

  it("happens a week after the last release or refusal, or at once for an urgent fix", () => {
    const day = 86_400_000;
    const state = { now: 100 * day, releasedAt: 95 * day, closedAt: 0, open: false, urgentAt: 0 };
    assert.equal(isDue(state), false);
    assert.equal(isDue({ ...state, releasedAt: 93 * day }), true);
    assert.equal(isDue({ ...state, releasedAt: 93.1 * day }), true);
    assert.equal(isDue({ ...state, releasedAt: 94 * day }), false);
    assert.equal(isDue({ ...state, releasedAt: 80 * day, closedAt: 95 * day }), false);
    assert.equal(isDue({ ...state, urgentAt: 96 * day }), true);
    assert.equal(isDue({ ...state, urgentAt: 94 * day }), false);
    assert.equal(isDue({ ...state, open: true }), true);
  });
});

// GitHub starts few scheduled runs, so a pull request would wait hours for each reading.
describe("the next reading", () => {
  const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

  it("is started when a branch's checks end, and after each reading", () => {
    const ci = read(".github/workflows/ci.yml");
    const vouch = ci.slice(ci.indexOf("\n  vouch:\n"), ci.indexOf("\n  node-24:\n"));
    assert.match(vouch, /^ {6}actions: write\b/m);
    assert.match(vouch, /^ {8}if: vars\.AUTO_MERGE == 'on' && github\.ref != 'refs\/heads\/main'$/m);
    assert.match(vouch, /gh workflow run auto-merge\.yml --ref main /);
    assert.match(read("hosted/scripts/auto-merge.ts"), /if \(on\(\)\) gh\("workflow", "run", "auto-merge\.yml", "--ref", "main"\);/);
    // Those runs are the bot's, whom Claude Code's action refuses unless it is named.
    assert.match(read(".github/workflows/auto-merge.yml"), /^ {10}allowed_bots: "github-actions\[bot\]"$/m);
  });
});
