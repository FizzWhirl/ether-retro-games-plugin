// Retrying a plugin write Ether refused as locked (ADR-0027).
//
// Measured live on v0.3.16: while a long `kinds.upsert` held Ether's writer, plugin `kv.put` calls
// queued for 10 s and failed `database is locked`, and the Build and prepare jobs failed with HTTP
// 500. `withWriteRetry` is the one place that retries, and it must never make a call overrun its
// deadline or make a viewer wait.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LOCKED, MemoryHost } from "../src/testing/memory-host.ts";
import {
  HOST_WRITE_WAIT_MS,
  LOCKED_RETRY_DELAYS_MS,
  isWriteContention,
  withWriteRetry,
  type WriteRetryPolicy,
} from "../src/host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";

/** A policy on a fake clock, recording its pauses: the clock moves only when it sleeps. */
function fakeTime(remainingMs: number, retry = true): { policy: WriteRetryPolicy; slept: number[] } {
  let clock = 1_000_000;
  const slept: number[] = [];
  return {
    slept,
    policy: {
      deadlineAt: clock + remainingMs,
      retry,
      now: () => clock,
      sleep: (ms) => {
        slept.push(ms);
        clock += ms;
      },
    },
  };
}

const JOB_SIZED = 2 * 60 * 60 * 1000;

describe("a write Ether refused as locked", () => {
  it("is recognised by Ether's own words, and nothing else is", () => {
    assert.ok(isWriteContention(new Error(LOCKED)));
    assert.ok(isWriteContention(new Error("host_error: database is locked (5) (SQLITE_BUSY)")));
    assert.equal(isWriteContention(new Error("plugins: storage quota exceeded")), false);
    assert.equal(isWriteContention(new Error("timeout: host call timed out")), false);
  });

  it("is retried after a short pause on a background call, and then lands", async () => {
    const memory = new MemoryHost();
    memory.writeFaults.kv.push(LOCKED, LOCKED);
    const { policy, slept } = fakeTime(JOB_SIZED);
    const host = withWriteRetry(memory, policy);

    await host.kv.put("build:v1:run", "1");
    assert.equal(await memory.kv.get("build:v1:run"), "1");
    assert.equal(memory.writeAttempts.kv, 3, "two refusals, then the write");
    assert.deepEqual(slept, LOCKED_RETRY_DELAYS_MS.slice(0, 2));
  });

  it("covers kv.delete and cache.put at the same choke point", async () => {
    const memory = new MemoryHost();
    const { policy } = fakeTime(JOB_SIZED);
    const host = withWriteRetry(memory, policy);
    await memory.kv.put("k", "v");

    memory.writeFaults.kv.push(LOCKED);
    await host.kv.delete("k");
    assert.equal(await memory.kv.get("k"), null);

    memory.writeFaults.cache.push(LOCKED);
    const ref = await new BlobStore(host, LIBRARY_KEY).putText("x.json", "{}");
    assert.match(ref, /^blob:/);
    assert.equal(memory.writeAttempts.cache, 2);
  });

  it("gives up after its last retry with Ether's error", async () => {
    const memory = new MemoryHost();
    for (let at = 0; at <= LOCKED_RETRY_DELAYS_MS.length; at += 1) memory.writeFaults.kv.push(LOCKED);
    const { policy, slept } = fakeTime(JOB_SIZED);
    await assert.rejects(async () => await withWriteRetry(memory, policy).kv.put("k", "v"), /database is locked/);
    assert.equal(memory.writeAttempts.kv, LOCKED_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(slept, [...LOCKED_RETRY_DELAYS_MS]);
  });

  it("is not retried when another attempt could outlast the call's deadline", async () => {
    // A retried attempt can itself queue for Ether's whole write wait before failing, so it is
    // only started with the pause plus that wait still in hand.
    const memory = new MemoryHost();
    memory.writeFaults.kv.push(LOCKED);
    const { policy, slept } = fakeTime(HOST_WRITE_WAIT_MS + LOCKED_RETRY_DELAYS_MS[0]! - 1);
    await assert.rejects(async () => await withWriteRetry(memory, policy).kv.put("k", "v"), /database is locked/);
    assert.deepEqual(slept, [], "no pause was spent on a retry that could not finish");
    assert.equal(memory.writeAttempts.kv, 1);
  });

  it("is never retried on a viewer path, whatever its deadline says", async () => {
    const memory = new MemoryHost();
    memory.writeFaults.kv.push(LOCKED);
    const { policy, slept } = fakeTime(JOB_SIZED, false);
    await assert.rejects(async () => await withWriteRetry(memory, policy).kv.put("k", "v"), /database is locked/);
    assert.deepEqual(slept, []);
  });

  it("is not retried for any other failure", async () => {
    const memory = new MemoryHost();
    memory.writeFaults.kv.push("quota_exceeded: plugins: storage quota exceeded");
    const { policy, slept } = fakeTime(JOB_SIZED);
    await assert.rejects(async () => await withWriteRetry(memory, policy).kv.put("k", "v"), /quota exceeded/);
    assert.deepEqual(slept, []);
    assert.equal(memory.writeAttempts.kv, 1);
  });
});

describe("dispatch", () => {
  /** How many plugin KV writes one call makes on a fresh host, with these faults queued. */
  async function kvWrites(path: string, faults: string[]): Promise<{ attempts: number; left: number }> {
    const memory = new MemoryHost();
    configure({ host: memory });
    memory.writeFaults.kv.push(...faults);
    await dispatch({ method: "POST", path, body: "{}" });
    return { attempts: memory.writeAttempts.kv, left: memory.writeFaults.kv.length };
  }

  it("retries a locked write on a job call", async () => {
    // A job has the granted deadline, so its first write (the lease) is tried again after a pause.
    const clean = await kvWrites("/ether/job/indexer-recent", []);
    const locked = await kvWrites("/ether/job/indexer-recent", [LOCKED]);
    assert.ok(clean.attempts > 0);
    assert.equal(locked.left, 0);
    assert.equal(locked.attempts, clean.attempts + 1, "the refused write was made again, and the call went on as before");
  });

  it("does not retry a write on a call whose deadline is shorter than one attempt", async () => {
    // `/ether/configure` has five seconds, less than one attempt can queue: a locked write fails as
    // it did, rather than waiting. The route swallows its own write failures, so the count shows it.
    const clean = await kvWrites("/ether/configure", []);
    assert.ok(clean.attempts > 0);
    const locked = await kvWrites("/ether/configure", [LOCKED]);
    assert.equal(locked.left, 0, "the refusal was met");
    assert.ok(locked.attempts <= clean.attempts, "and the refused write was not made again");
  });
});
