// The state and screenshot limits are the plugin's, shared by every viewer (ADR-0056, ADR-0085), so
// a refusal says the shared limit is reached and nothing more: a figure in it (how many states the
// plugin holds, how many bytes are used) would tell one viewer how much the others keep.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { screenshotStore, stateStore } from "../src/intake/keepsakes.ts";
import { shareNow, type Share } from "../src/intake/durable.ts";
import { MAX_STATES, STATE_BUDGET_BYTES } from "../src/intake/states.ts";
import { MAX_SCREENSHOTS, SCREENSHOT_BUDGET_BYTES, MAX_SCREENSHOT_BYTES } from "../src/intake/screenshots.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { signedInAs } from "./signed-in.ts";

const ALICE = signedInAs("7");
const BOB = signedInAs("9");

function bytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (seed * 31 + i * 7) & 0xff;
  return out;
}

/** The refusal's message, which must hold no figure. */
async function refusal(attempt: () => Promise<unknown>): Promise<string> {
  try {
    await attempt();
  } catch (caught) {
    assert.equal((caught as { status?: number }).status, 507);
    return (caught as Error).message;
  }
  assert.fail("expected a 507");
}

function saysOnlyTheSharedLimit(message: string): void {
  assert.match(message, /shared/);
  assert.doesNotMatch(message, /\d/, `"${message}" names a figure`);
}

const states: Share = { bytes: STATE_BUDGET_BYTES, count: MAX_STATES, ofFiles: 0.3, most: 2000 };
const screenshots: Share = { bytes: SCREENSHOT_BUDGET_BYTES, count: MAX_SCREENSHOTS, ofFiles: 0.15, most: 1000 };

describe("the state and screenshot limits (ADR-0114)", () => {
  const GiB = 1024 ** 3;

  it("are the defaults at Ether's default quota, or when Ether cannot say", async () => {
    const host = new MemoryHost();
    assert.deepEqual(await shareNow(host, states), { bytes: STATE_BUDGET_BYTES, count: MAX_STATES, held: 0 });
    host.cache.usage = () => { throw new Error("no usage"); };
    assert.deepEqual(await shareNow(host, states), { bytes: STATE_BUDGET_BYTES, count: MAX_STATES, held: Number.POSITIVE_INFINITY });
  });

  it("grow and shrink with the quota the owner sets, leaving saves files of their own", async () => {
    const host = new MemoryHost();
    host.durableQuotaBytes = 10 * GiB;
    assert.deepEqual(await shareNow(host, states), { bytes: 10 * STATE_BUDGET_BYTES, count: 2000, held: 0 }, "no more than leaves the plugin's other KV keys room");
    host.durableQuotaFiles = 5_000;
    assert.equal((await shareNow(host, states)).count, 1500, "3 in 10 of the owner's files");
    host.durableQuotaFiles = 100_000;
    host.durableQuotaBytes = GiB / 2;
    assert.deepEqual(await shareNow(host, states), { bytes: STATE_BUDGET_BYTES / 2, count: MAX_STATES, held: 0 });
  });

  it("take an upload the default would refuse once the owner has raised the quota", async () => {
    const host = new MemoryHost();
    const fit = Math.floor(SCREENSHOT_BUDGET_BYTES / MAX_SCREENSHOT_BYTES);
    const shot = (i: number) =>
      screenshotStore(host, ALICE).put({ romId: 1, platformSlug: "gb", fileName: `s${i}.png`, staged: host.stage(bytes(64, i), { size: MAX_SCREENSHOT_BYTES }) });
    for (let i = 0; i < fit; i += 1) await shot(i);
    await refusal(() => shot(fit));
    const each = Math.floor(STATE_BUDGET_BYTES / 2) - 1024;
    const state = (i: number) => stateStore(host, ALICE).add({ romId: 1, platformSlug: "gb", fileName: `s${i}.state`, staged: host.stage(bytes(64, i), { size: each }) });
    await state(1);
    await state(2);
    await refusal(() => state(3));
    host.durableQuotaBytes = 2 * GiB;
    await shot(fit);
    await state(3);
  });
});

describe("a state refused for the shared limit", () => {
  it("does not say how many states the others keep", async () => {
    const host = new MemoryHost();
    host.durableQuotaFiles = 100;
    const alice = stateStore(host, ALICE);
    const { count } = await shareNow(host, states);
    assert.ok(count < MAX_STATES, "a small quota, so that few states fill it");
    for (let i = 0; i < count; i += 1) {
      await alice.add({ romId: 1, platformSlug: "gb", fileName: `s${i}.state`, staged: host.stage(bytes(8, i), { size: 8 }) });
    }
    saysOnlyTheSharedLimit(
      await refusal(() => stateStore(host, BOB).add({ romId: 1, platformSlug: "gb", fileName: "b.state", staged: host.stage(bytes(8, -1), { size: 8 }) })),
    );
  });

  it("does not say how many bytes the others use", async () => {
    const host = new MemoryHost();
    const each = Math.floor(STATE_BUDGET_BYTES / 2) - 1024;
    for (const [i, name] of ["a.state", "b.state"].entries()) {
      await stateStore(host, ALICE).add({ romId: 1, platformSlug: "gb", fileName: name, staged: host.stage(bytes(64, i), { size: each }) });
    }
    saysOnlyTheSharedLimit(
      await refusal(() => stateStore(host, BOB).add({ romId: 1, platformSlug: "gb", fileName: "c.state", staged: host.stage(bytes(64, 9), { size: each }) })),
    );
  });
});

describe("a screenshot refused for the shared limit", () => {
  it("does not say how many screenshots the others keep", async () => {
    const host = new MemoryHost();
    host.durableQuotaFiles = 100;
    const alice = screenshotStore(host, ALICE);
    const { count } = await shareNow(host, screenshots);
    assert.ok(count < MAX_SCREENSHOTS, "a small quota, so that few screenshots fill it");
    for (let i = 0; i < count; i += 1) {
      await alice.put({ romId: 1, platformSlug: "gb", fileName: `s${i}.png`, bytes: bytes(8, i) });
    }
    saysOnlyTheSharedLimit(await refusal(() => screenshotStore(host, BOB).put({ romId: 1, platformSlug: "gb", fileName: "b.png", bytes: bytes(8, 1) })));
  });

  it("does not say how many bytes the others use", async () => {
    const host = new MemoryHost();
    const alice = screenshotStore(host, ALICE);
    const fit = Math.floor(SCREENSHOT_BUDGET_BYTES / MAX_SCREENSHOT_BYTES);
    for (let i = 0; i < fit; i += 1) {
      await alice.put({ romId: 1, platformSlug: "gb", fileName: `s${i}.png`, staged: host.stage(bytes(64, i), { size: MAX_SCREENSHOT_BYTES }) });
    }
    saysOnlyTheSharedLimit(
      await refusal(() => screenshotStore(host, BOB).put({ romId: 1, platformSlug: "gb", fileName: "b.png", staged: host.stage(bytes(64, 99), { size: MAX_SCREENSHOT_BYTES }) })),
    );
  });

  it("does not say how full the plugin's store is", async () => {
    const host = new MemoryHost();
    host.durableQuotaBytes = 1024;
    const message = await refusal(() => screenshotStore(host, BOB).put({ romId: 1, platformSlug: "gb", fileName: "b.png", bytes: bytes(4096, 1) }));
    assert.doesNotMatch(message, /\d/, `"${message}" names a figure`);
  });
});
