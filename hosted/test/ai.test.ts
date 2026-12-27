// The owner's language model in maintenance: the daily budget and the back-off (ADR-0036).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AI_FAILS_KEY, AI_WAIT_KEY, aiAnswered, aiBackOff, aiBudget, aiCallsToday, countedHost } from "../src/intake/ai.ts";
import type { AiAnswer, AiRequest } from "../src/host.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

describe("the owner's language model in maintenance", () => {
  it("counts routine calls a day, and spreads them across it", async () => {
    const host = new MemoryHost();
    let calls = 0;
    (host as unknown as { ai: unknown }).ai = { complete: async (): Promise<AiAnswer> => { calls += 1; return { text: "{}" }; } };
    const hour = 60 * 60_000;
    const day = Date.parse("2026-11-30T00:00:00Z");
    let clock = day;
    const counted = countedHost(host, () => clock);
    assert.equal(await aiBudget(host, 24, clock), "open");
    assert.equal(await aiBudget(host, 0, clock), "closed", "0 turns routine calls off");
    await counted.ai!.complete({ messages: [] } as unknown as AiRequest);
    assert.equal(calls, 1);
    assert.equal(await aiCallsToday(host, clock), 1);
    assert.equal(await aiBudget(host, 24, clock + hour - 1), "spaced", "one an hour at 24 a day");
    assert.equal(await aiBudget(host, 24, clock + hour), "open");
    clock += hour;
    await counted.ai!.complete({ messages: [] } as unknown as AiRequest);
    assert.equal(await aiBudget(host, 2, clock + 23 * hour - 1), "closed", "two used of two");
    assert.equal(await aiCallsToday(host, day + 24 * hour), 0, "a new day starts again");
    assert.equal(await aiBudget(host, 2, day + 24 * hour), "open");
  });

  it("waits a quarter hour after a failure, doubling to six hours, and starts again after an answer", async () => {
    const host = new MemoryHost();
    assert.equal(await aiBackOff(host, 0), 15 * 60_000);
    assert.equal(await aiBudget(host, 500, 15 * 60_000 - 1), "closed", "waiting");
    assert.equal(await aiBackOff(host, 0), 30 * 60_000);
    for (let i = 0; i < 6; i += 1) await aiBackOff(host, 0);
    assert.equal(await host.kv.get(AI_WAIT_KEY), String(6 * 60 * 60_000), "at most six hours");
    await aiAnswered(host);
    assert.equal(await host.kv.get(AI_FAILS_KEY), null);
    assert.equal(await aiBackOff(host, 0), 15 * 60_000);
  });
});
