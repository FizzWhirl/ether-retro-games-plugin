// A shared turn for requests to a rate-limited service, across every instance of the install
// (`sources/igdb.ts`, `sources/retroachievements.ts`).
//
// Each request takes a turn one interval after the last one handed out, kept in one KV key every
// instance reads, and gives up rather than wait longer than a client's detail is worth. KV has no
// conditional write, so two instances reading the key at the same moment can share a turn; the
// services allow a few open requests, so that rare pair is answered, not refused.

import type { KvService } from "../host.ts";

export class RequestGate {
  /** The next turn this instance knows to be taken, beside the shared key. */
  private nextTurn = 0;
  private readonly key: string;
  private readonly intervalMs: number;
  private readonly maxWaitMs: number;

  constructor(key: string, intervalMs: number, maxWaitMs: number) {
    this.key = key;
    this.intervalMs = intervalMs;
    this.maxWaitMs = maxWaitMs;
  }

  /** Forget this instance's turns: a test's fresh install. */
  reset(): void {
    this.nextTurn = 0;
  }

  /**
   * Claim the next turn and answer when it falls, or null when it is further off than the caller can
   * wait. The turn is claimed before the wait, so concurrent callers queue behind one another.
   */
  async claim(kv: KvService): Promise<number | null> {
    const now = Date.now;
    let shared = 0;
    try {
      shared = Number(await kv.get(this.key)) || 0;
    } catch {
      // The gate is advisory; this instance's own turns still hold.
    }
    // Read, decided and claimed with no wait between, so callers in one instance cannot share a turn.
    const at = Math.max(now(), shared, this.nextTurn);
    if (at - now() > this.maxWaitMs) return null;
    this.nextTurn = at + this.intervalMs;
    await Promise.resolve(kv.put(this.key, String(this.nextTurn))).catch(() => undefined);
    return at;
  }
}
