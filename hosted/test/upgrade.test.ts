// An upgrade keeps settings and what viewers stored (ADR-0112): every fixture of an earlier version, put
// under today's code, answers each question a device or the settings asked as that version did.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, it, mock } from "node:test";

import { installed, keptKeys, lost, whatIsSeen, type UpgradeFixture } from "./upgrade-fixture.ts";

const folder = new URL("./fixtures/upgrade/", import.meta.url);
const fixtures = readdirSync(folder)
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as UpgradeFixture);

afterEach(() => mock.timers.reset());

describe("an upgrade from an earlier version", () => {
  it("has a version to come from", () => assert.ok(fixtures.length > 0));

  for (const fixture of fixtures) {
    it(`${fixture.version}: nothing an owner or a viewer had is lost or reads differently`, async () => {
      const host = installed(fixture.settings, fixture.kv, fixture.durable);
      assert.deepEqual(lost(fixture.seen, await whatIsSeen(host, fixture.settings)), []);
      // Asked again, once a read may have converted what it found.
      assert.deepEqual(lost(fixture.seen, await whatIsSeen(host, fixture.settings)), []);
    });
  }

  it("is checked for every settings key and every kept record", () => {
    const kept = keptKeys();
    const settings = new Set(fixtures.flatMap((fixture) => Object.keys(fixture.settings)));
    const keys = fixtures.flatMap((fixture) => Object.keys(fixture.kv));
    assert.deepEqual(kept.settings.filter((key) => !settings.has(key)), []);
    assert.deepEqual(kept.kv.filter((prefix) => !keys.some((key) => key === prefix || key.startsWith(`${prefix}:`))), []);
  });

  it("notices a lost record, a changed value and lost bytes", async () => {
    const fixture = fixtures[0]!;
    const without = async (kv: Record<string, string>, durable = fixture.durable): Promise<string[]> =>
      lost(fixture.seen, await whatIsSeen(installed(fixture.settings, kv, durable), fixture.settings));
    for (const prefix of keptKeys().kv) {
      const kv = Object.fromEntries(Object.entries(fixture.kv).filter(([key]) => !key.startsWith(prefix)));
      assert.notDeepEqual(await without(kv), [], `${prefix} is gone and no answer shows it`);
    }
    assert.notDeepEqual(await without(fixture.kv, {}).catch((caught: unknown) => [String(caught)]), []);
    const settings = { ...fixture.settings, downloadWaitMinutes: 5 };
    assert.notDeepEqual(lost(fixture.seen, await whatIsSeen(installed(settings, fixture.kv, fixture.durable), settings)), []);
  });
});
