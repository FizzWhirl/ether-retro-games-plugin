// When a debrid copy offered under a scoped ticket counts as failed (`sources/debrid-offers.ts`,
// ADR-0059, ADR-0071): an ask soon after the offer, in the runtime that made it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { OFFER_FAILED_MS, OFFER_RETRY_MS, RUNTIME_OPENED_KEY, debridPassedBy, noteDebridOffered, noteRuntimeOpened } from "../src/sources/debrid-offers.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const KEY = "quicker:" + "a".repeat(40);
const MINUTE = 60_000;

describe("a debrid copy offered under a scoped ticket", () => {
  it("is passed by when asked for again soon in the same runtime: Ether keeps a source that opened", async () => {
    const host = new MemoryHost();
    const t = 1_000_000_000;
    await noteRuntimeOpened(host, t - 60 * MINUTE);
    await noteDebridOffered(host, KEY, t);
    assert.match((await debridPassedBy(host, KEY, t + 4 * MINUTE)) ?? "", /its open failed/);
    assert.match((await debridPassedBy(host, KEY, t + 5 * MINUTE)) ?? "", /failed to open/, "and stays passed by");
    assert.equal(await debridPassedBy(host, KEY, t + 4 * MINUTE + OFFER_FAILED_MS), null, "until the failure lapses");
  });

  it("is offered again when Ether opened a new runtime since the offer, which forgot every source (seen 2026-12-02)", async () => {
    const host = new MemoryHost();
    const t = 1_000_000_000;
    await noteDebridOffered(host, KEY, t);
    await noteRuntimeOpened(host, t + 2 * MINUTE); // an install, an update or a restart
    assert.equal(await debridPassedBy(host, KEY, t + 4 * MINUTE), null);
    // Offered again in the new runtime, a second ask soon after is a failure as before.
    await noteDebridOffered(host, KEY, t + 4 * MINUTE);
    assert.match((await debridPassedBy(host, KEY, t + 6 * MINUTE)) ?? "", /its open failed/);
  });

  it("is offered again once the retry window has passed", async () => {
    const host = new MemoryHost();
    const t = 1_000_000_000;
    await noteDebridOffered(host, KEY, t);
    assert.equal(await debridPassedBy(host, KEY, t + OFFER_RETRY_MS), null);
  });

  it("notes the new runtime when Ether delivers the settings to it", async () => {
    const host = new MemoryHost();
    configure({ host });
    const before = Date.now();
    const response = await dispatch({ method: "POST", path: "/ether/configure", body: JSON.stringify({}) });
    assert.equal(response.status, 200, String(response.body));
    assert.ok(Number(await host.kv.get(RUNTIME_OPENED_KEY)) >= before);
    // A GET reads the configuration and opens nothing.
    await host.kv.delete(RUNTIME_OPENED_KEY);
    await dispatch({ method: "GET", path: "/ether/configure" });
    assert.equal(await host.kv.get(RUNTIME_OPENED_KEY), null);
  });
});
