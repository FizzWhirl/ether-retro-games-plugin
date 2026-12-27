// Seats for long background work: two for owner and maintenance work, three in all, and a play first
// (ADR-0017, ADR-0022).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { acquireLease, CLAIM_KEY, heldSeats, PRIORITY, SEAT_PREFIX, SEATS, WORK_SEATS } from "../src/intake/lease.ts";
import { interleaved } from "./interleaved-kv.ts";
import { bodyOf } from "./body.ts";

async function holders(host: MemoryHost): Promise<string[]> {
  return (await heldSeats(host.kv)).map((seat) => seat.holder).sort();
}

describe("the seats", () => {
  it("matches Ether's job slots: three in all, two for work", () => {
    // poolSize 4 in the manifest; Ether keeps one instance for viewers (`jobSlots` = poolSize − 1).
    assert.equal(SEATS, 3);
    assert.equal(WORK_SEATS, 2);
  });

  it("admits two work calls, refuses a third, and frees a seat on release", async () => {
    const host = new MemoryHost();
    const first = await acquireLease(host.kv, "a", 60_000);
    const second = await acquireLease(host.kv, "b", 60_000, { priority: PRIORITY.owner });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true, "a Build runs beside maintenance");
    const third = await acquireLease(host.kv, "c", 60_000);
    assert.equal(third.ok, false);
    if (!third.ok) {
      assert.match(third.holder, /a, b/);
      assert.ok(third.retryInMs >= 1_000 && third.retryInMs <= 15_000);
    }
    if (first.ok) await first.release();
    assert.deepEqual(await holders(host), ["b"]);
    assert.equal((await acquireLease(host.kv, "c", 60_000)).ok, true);
  });

  it("is ADR-0017's single lease with one work seat", async () => {
    const host = new MemoryHost();
    assert.equal((await acquireLease(host.kv, "a", 60_000, { workSeats: 1 })).ok, true);
    assert.equal((await acquireLease(host.kv, "b", 60_000, { workSeats: 1 })).ok, false);
  });

  it("lets a holder take its own seat again, and anyone take an expired one", async () => {
    const host = new MemoryHost();
    let clock = 0;
    const now = () => clock;
    assert.equal((await acquireLease(host.kv, "a", 1_000, { now })).ok, true);
    assert.equal((await acquireLease(host.kv, "b", 1_000, { now })).ok, true);
    assert.equal((await acquireLease(host.kv, "a", 1_000, { now })).ok, true, "a killed call never blocks its own job");
    assert.equal((await acquireLease(host.kv, "c", 1_000, { now })).ok, false);
    clock = 2_000;
    assert.equal((await acquireLease(host.kv, "c", 1_000, { now })).ok, true, "an abandoned seat is taken over");
  });

  it("lets a long call renew its seat, so it does not expire under it", async () => {
    // Seen live: a 21-minute pass lost its 20-minute lease, another job started beside it, and a
    // health check that found no instance got the pass cancelled.
    const host = new MemoryHost();
    let clock = 0;
    const now = () => clock;
    const long = await acquireLease(host.kv, "long", 1_000, { now, workSeats: 1 });
    assert.equal(long.ok, true);
    clock = 900;
    if (long.ok) await long.renew();
    clock = 1_500;
    assert.equal((await acquireLease(host.kv, "other", 1_000, { now, workSeats: 1 })).ok, false, "still held after its first expiry");
    clock = 2_000;
    assert.equal((await acquireLease(host.kv, "other", 1_000, { now, workSeats: 1 })).ok, true, "and free once the renewal runs out");
  });

  it("a stale release does not drop someone else's seat", async () => {
    const host = new MemoryHost();
    let clock = 0;
    const now = () => clock;
    const old = await acquireLease(host.kv, "a", 1_000, { now });
    clock = 2_000;
    assert.equal((await acquireLease(host.kv, "a", 60_000, { now })).ok, true, "the job's next call");
    if (old.ok) await old.release();
    assert.notEqual(await host.kv.get(`${SEAT_PREFIX}a`), null);
  });

  it("never admits more than the seats allow when calls race", async () => {
    // KV has no compare-and-swap. Each call writes its own key and then counts; a call that finds the
    // seats over-filled counting itself backs off. Interleaved at every KV call, many times over.
    for (let trial = 0; trial < 200; trial += 1) {
      const host = new MemoryHost();
      const kv = interleaved(host.kv, trial);
      const results = await Promise.all(
        ["w1", "w2", "w3", "w4"].map((holder) => acquireLease(kv, holder, 60_000, { priority: PRIORITY.owner })),
      );
      const admitted = results.filter((result) => result.ok).length;
      assert.ok(admitted <= WORK_SEATS, `trial ${trial}: ${admitted} work calls admitted`);
      assert.ok((await heldSeats(host.kv)).length <= WORK_SEATS);
    }
  });
});

describe("who goes next", () => {
  it("admits a play at once beside two work calls", async () => {
    // The point of the third seat: work can fill only two, so a play never waits behind a Build.
    const host = new MemoryHost();
    assert.equal((await acquireLease(host.kv, "maintain", 60_000)).ok, true);
    assert.equal((await acquireLease(host.kv, "build", 60_000, { priority: PRIORITY.owner })).ok, true);
    assert.equal((await acquireLease(host.kv, "play", 60_000, { priority: PRIORITY.play })).ok, true);
  });

  it("puts a waiting play ahead of work for the next free seat", async () => {
    const host = new MemoryHost();
    const maintain = await acquireLease(host.kv, "maintain", 60_000);
    await acquireLease(host.kv, "build", 60_000, { priority: PRIORITY.owner });
    await acquireLease(host.kv, "first play", 60_000, { priority: PRIORITY.play });
    const play = await acquireLease(host.kv, "second play", 60_000, { priority: PRIORITY.play });
    assert.equal(play.ok, false, "three seats are full");
    if (!play.ok) assert.ok(play.retryInMs <= 2_000, "an urgent waiter asks again soon");
    if (maintain.ok) await maintain.release();

    // Maintenance comes straight back for its next slice and finds the play's claim.
    const again = await acquireLease(host.kv, "maintain", 60_000);
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.holder, "second play");

    assert.equal((await acquireLease(host.kv, "second play", 60_000, { priority: PRIORITY.play })).ok, true);
    assert.equal(await host.kv.get(CLAIM_KEY), null, "the claim is spent once the play has a seat");
  });

  it("puts an owner's job ahead of maintenance, and a play ahead of both", async () => {
    // Seen live: an owner's Build waited nine minutes behind maintenance, which retook the lease
    // the moment each slice released it.
    const host = new MemoryHost();
    const maintain = await acquireLease(host.kv, "maintain", 60_000);
    await acquireLease(host.kv, "index", 60_000, { priority: PRIORITY.owner });
    assert.equal((await acquireLease(host.kv, "build", 60_000, { priority: PRIORITY.owner })).ok, false, "the work seats are full");
    if (maintain.ok) await maintain.release();
    assert.equal((await acquireLease(host.kv, "maintain", 60_000)).ok, false, "maintenance yields to the owner's claim");
    // A play arriving now goes ahead of the owner's job, into the seat work cannot take.
    assert.equal((await acquireLease(host.kv, "play", 60_000, { priority: PRIORITY.play })).ok, true);
    assert.equal((await acquireLease(host.kv, "build", 60_000, { priority: PRIORITY.owner })).ok, true);
  });

  it("keeps the first waiter's place against one of the same priority", async () => {
    const host = new MemoryHost();
    await acquireLease(host.kv, "w1", 60_000);
    await acquireLease(host.kv, "w2", 60_000);
    await acquireLease(host.kv, "p0", 60_000, { priority: PRIORITY.play });
    await acquireLease(host.kv, "first play", 60_000, { priority: PRIORITY.play });
    await acquireLease(host.kv, "second play", 60_000, { priority: PRIORITY.play });
    const claim = JSON.parse((await host.kv.get(CLAIM_KEY)) ?? "{}") as { holder?: string };
    assert.equal(claim.holder, "first play");
  });
});

describe("a new runtime", () => {
  it("clears seats left by calls that were cancelled with the old one", async () => {
    // Seen live: a reinstall cancelled a preparation mid-call, and every job then waited twenty
    // minutes for its lease to expire.
    const host = new MemoryHost();
    configure({ host });
    await acquireLease(host.kv, "/ether/job/prepare-item:game.arcade.1", 600_000, { priority: PRIORITY.play });
    await acquireLease(host.kv, "/ether/job/maintain", 600_000);
    await acquireLease(host.kv, "/ether/job/build-catalogue", 600_000, { priority: PRIORITY.owner });
    await acquireLease(host.kv, "/ether/job/prepare-item:game.arcade.2", 600_000, { priority: PRIORITY.play });
    const reply = await dispatch({ method: "POST", path: "/ether/configure", body: "{}" });
    assert.equal(reply.status, 200);
    assert.deepEqual(await holders(host), []);
    assert.equal(await host.kv.get(CLAIM_KEY), null);
  });
});

describe("a job call that finds no seat", () => {
  it("answers waiting at once, keeping its continuation", async () => {
    const host = new MemoryHost();
    configure({ host });
    await acquireLease(host.kv, "/ether/job/indexer-recent", 60_000, { priority: PRIORITY.owner });
    await acquireLease(host.kv, "/ether/job/index-collections", 60_000, { priority: PRIORITY.owner });
    const reply = bodyOf(
      await dispatch({ method: "POST", path: "/ether/job/build-catalogue", body: JSON.stringify({ continuation: { done: ["gb"] } }) }),
    ) as { done?: boolean; continueInMs: number; continuation: unknown; progress: string };
    assert.notEqual(reply.done, true);
    assert.ok(reply.continueInMs >= 1_000);
    assert.deepEqual(reply.continuation, { done: ["gb"] });
    assert.match(reply.progress, /^Waiting for another task to finish\.$/);
  });
});
